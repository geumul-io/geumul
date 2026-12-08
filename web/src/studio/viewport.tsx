// The studio's 3D viewport: a live three.js canvas with orbit controls, the
// floor grid (10 cm minor, 1 m major, fading with distance), an axis triad in
// the bottom-left corner, and the scene, built by SceneView.
//
// It renders on demand (when the camera moves, the scene changes, the panel
// resizes or the theme changes), not every frame, so an idle studio costs
// nothing. The camera is Julia's: the scene's own camera frames the first
// view, and after that a reload never moves it. The keys move it too (the
// keymap's Camera and Views, through the same CameraRig as the viewer's).

import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { MessageSquare, Move3d, Rotate3d, Scaling } from "lucide-react";
import { useStoredState } from "@/lib/stored-state";
import { THREADS_OPEN } from "@/lib/threads";
import type { Tool } from "@/studio/handles";
import type { Camera, Scene } from "@/scene/types.ts";
import type { Pose } from "@/scene/feed.ts";
import { fitPoints, placeCamera, viewAngles, viewDirection, worldPoints } from "@/studio/framing";
import { FloorGrid, rgb } from "@/studio/grid";
import { EmptyNote } from "@/components/empty-state";
import { AxisTriad, type AxisTriadHandle } from "@/studio/axis-triad";
import { LoadingCard, type LoadPhase } from "@/components/model-loading";
import { isGroupKey, membersOf } from "@/studio/groups";
import { SceneView, type FileUrls, type SelectKey } from "@/studio/scene-view";
import type { JointDef } from "@/studio/joints";
import { readViewportColors, watchTheme, type ViewportColors } from "@/studio/viewport-colors";
import { useHeldKeys, useKeyAction } from "@/components/keymap-provider";
import { CameraRig, OPPOSITE_ANGLES, VIEW_ANGLES } from "@/viewer/camera-rig";
import { backdropProps, useBackdrop } from "@/viewer/backdrop";
import { setXray } from "@/viewer/xray";
import { FrameStats } from "@/viewer/frame-stats";
import { StatsReadout } from "@/viewer/stats-readout";
import { Rail, RailButton, Section, useRailAction } from "@/viewer/viewer-rail";

const NO_HIDDEN: ReadonlySet<string> = new Set();

/** A press that moves less than this many pixels is a click, not an orbit. */
const CLICK_SLOP = 4;

export interface ViewportProps {
  data?: Scene;
  files?: FileUrls;
  /** A feed's pose, laid over the scene's own places (scene/feed.ts); null or absent: the file's. */
  pose?: Pose | null;
  selected?: SelectKey;
  onSelect?: (key: SelectKey | undefined) => void;
  /** Objects the outliner's eyes hide from this view, by name. */
  lookHidden?: ReadonlySet<string>;
  /** Bumped to frame the scene again from its own camera ("look through"). */
  frameRequest?: number;
  /**
   * A handle let go: the object's new position (metres), rotation (XYZ
   * radians) or scale, and what it was before the drag (metres, degrees, scale).
   */
  onTransform?: (name: string, tool: Tool, now: [number, number, number], before: [number, number, number]) => void;
  /** Julia's camera, each time she stops moving it (and once it's first framed): `geumul render --camera studio` uses it. */
  onCamera?: (camera: { position: [number, number, number]; target: [number, number, number]; fov: number }) => void;
  /** Each robot's joints, by object name, whenever a robot loads or goes. */
  onRobots?: (robots: Record<string, JointDef[]>) => void;
  /**
   * A shot's camera, at the playhead: the view stands there (metres) whenever it
   * changes. Looking at the middle of the scene when it has no target.
   */
  drive?: ShotCamera | null;
  /** The person moved the camera themselves while `drive` held it. */
  onLeaveDrive?: () => void;
}

export interface ShotCamera {
  position: number[];
  target?: number[];
  fov: number;
}

interface Stage {
  view: SceneView;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  rig: CameraRig;
  canvas: HTMLCanvasElement;
  /** The selection's box, round every object selected (a group selects many). */
  outline: THREE.Box3Helper;
  outlined: THREE.Object3D[];
  /** The move, rotate and scale handles, on the selected object. */
  transform: TransformControls;
  request: () => void;
  framed: boolean;
  /** Framed again once every model had loaded (the first framing saw only those that came first). */
  settled: boolean;
  /** The person has moved the camera: it isn't framed again for them. */
  touched: boolean;
  reportCamera: () => void;
  measure: () => void;
  stats: FrameStats;
  applyColors: () => void;
}

const MODES = { move: "translate", rotate: "rotate", scale: "scale" } as const;
const DEG = Math.PI / 180;

export function Viewport({ data, files = {}, pose = null, selected, onSelect, lookHidden, frameRequest = 0, onCamera, onTransform, onRobots, drive = null, onLeaveDrive }: ViewportProps) {
  const host = useRef<HTMLDivElement>(null);
  const triad = useRef<AxisTriadHandle>(null);
  const stage = useRef<Stage | null>(null);
  const onSelectRef = useRef(onSelect);
  const onCameraRef = useRef(onCamera);
  const onTransformRef = useRef(onTransform);
  const onRobotsRef = useRef(onRobots);
  const driveRef = useRef(drive);
  const onLeaveDriveRef = useRef(onLeaveDrive);
  useEffect(() => {
    onRobotsRef.current = onRobots;
    driveRef.current = drive;
    onLeaveDriveRef.current = onLeaveDrive;
  });
  /** The person takes the camera: a shot's camera lets go of it. */
  const leaveDrive = () => {
    if (driveRef.current) onLeaveDriveRef.current?.();
  };
  // reported only when they change: a robot loaded, or went
  const robotsSaid = useRef("{}");
  const reportRobots = (view: SceneView) => {
    const robots = view.robots();
    const said = JSON.stringify(robots);
    if (said === robotsSaid.current) return;
    robotsSaid.current = said;
    onRobotsRef.current?.(robots);
  };
  const [failed, setFailed] = useState(false);
  const [drawn, setDrawn] = useState(0);
  /** How the scene's models are loading, as of the last change. */
  const [loads, setLoads] = useState<ReturnType<SceneView["progress"]>>();
  const held = useHeldKeys();
  const heldRef = useRef(held);
  const dataRef = useRef(data);
  const selectedRef = useRef(selected);
  useEffect(() => {
    dataRef.current = data;
    selectedRef.current = selected;
  });
  useStudioCameraKeys(stage, dataRef, selectedRef, !failed);
  // the rail's Stats reads these; stable, so the readout's timer isn't set again each render
  const statsOf = useCallback(() => stage.current?.stats, []);
  const sceneOf = useCallback(() => stage.current?.view.root.parent, []);
  const redraw = useCallback(() => stage.current?.request(), []);

  // X sees through the scene; B sets the background (viewer/xray.ts, viewer/backdrop.ts)
  const [xray, setXrayOn] = useState(false);
  const xrayRef = useRef(xray);
  const [backdrop, cycleBackdrop] = useBackdrop();
  useKeyAction("look.xray", () => setXrayOn((on) => !on), { enabled: !failed });
  useKeyAction("look.background", cycleBackdrop, { enabled: !failed });
  useEffect(() => {
    xrayRef.current = xray;
    const s = stage.current;
    if (!s) return;
    setXray(s.view.root, xray);
    s.request();
  }, [xray]);
  useEffect(() => stage.current?.applyColors(), [backdrop]);

  useEffect(() => {
    onSelectRef.current = onSelect;
    onCameraRef.current = onCamera;
    onTransformRef.current = onTransform;
  }, [onSelect, onCamera, onTransform]);

  // T, R, Y: the handles on the selected object move, turn or scale it; letting go writes it.
  const [tool, setTool] = useState<Tool>("move");
  // no handles where nothing can be written (an older version)
  const editable = !!onTransform;
  const handled = editable && !failed && !!selected && selected.startsWith("objects.");
  useKeyAction("tool.move", () => setTool("move"), { enabled: handled });
  useKeyAction("tool.rotate", () => setTool("rotate"), { enabled: handled });
  useKeyAction("tool.scale", () => setTool("scale"), { enabled: handled });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      // The answer comes from the browser's GL, an outside system, and only
      // here: there is no way to know it before trying.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = "block size-full outline-none";
    renderer.domElement.dataset.viewport = "canvas";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    camera.position.set(3.2, 2.2, 3.8);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.3, 0);
    controls.maxPolarAngle = Math.PI * 0.495; // stay above the floor
    controls.update();

    // The scene's extent, for the keys' speed and the clip planes: measured again when something new is drawn.
    let bounds: THREE.Sphere | null = null;
    const measure = () => {
      const box = new THREE.Box3().setFromObject(view.root);
      bounds = box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere());
    };
    const rig = new CameraRig(camera, controls, { bounds: () => bounds, minElevation: 90 - (controls.maxPolarAngle * 180) / Math.PI });
    rig.held = heldRef.current;

    const grid = new FloorGrid();
    grid.addTo(scene);

    const outline = new THREE.Box3Helper(new THREE.Box3());
    outline.visible = false;
    (outline.material as THREE.LineBasicMaterial).depthTest = false;
    outline.renderOrder = 10;
    scene.add(outline);

    // The handles. Orbiting stops while one is dragged; a release writes the object's new values, one step.
    const transform = new TransformControls(camera, renderer.domElement);
    scene.add(transform.getHelper());
    transform.addEventListener("change", () => request());
    transform.addEventListener("dragging-changed", (e) => {
      controls.enabled = !e.value;
    });
    let grabbed: { name: string; tool: Tool; before: [number, number, number] } | null = null;
    const toolOf = (mode: string): Tool => (mode === "translate" ? "move" : (mode as Tool));
    transform.addEventListener("mouseDown", () => {
      const o = transform.object;
      if (!o) return;
      const tool = toolOf(transform.mode);
      const before = (tool === "move" ? o.position.toArray() : tool === "rotate" ? [o.rotation.x / DEG, o.rotation.y / DEG, o.rotation.z / DEG] : o.scale.toArray()) as [number, number, number];
      grabbed = { name: o.name, tool, before };
    });
    transform.addEventListener("mouseUp", () => {
      const o = transform.object;
      const g = grabbed;
      grabbed = null;
      if (!o || !g || o.name !== g.name) return;
      const now = (g.tool === "move" ? o.position.toArray() : g.tool === "rotate" ? [o.rotation.x, o.rotation.y, o.rotation.z] : o.scale.toArray()) as [number, number, number];
      onTransformRef.current?.(g.name, g.tool, now, g.before);
      measure();
    });

    const stats = new FrameStats(renderer);
    let frame = 0;
    let drawnCount = 0;
    const render = () => {
      frame = 0;
      const focus = camera.position.distanceTo(controls.target);
      grid.fade(focus);
      if (outline.visible) {
        outline.box.makeEmpty();
        for (const o of stage.current?.outlined ?? []) outline.box.expandByObject(o);
      }
      stats.draw(scene, camera);
      triad.current?.update(camera);
      // Say what's on screen, for tests and timing: the draw count, once nothing is loading.
      if (!view.pending) el.dataset.drawn = String(++drawnCount);
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };
    controls.addEventListener("change", request);
    controls.addEventListener("start", () => {
      if (stage.current) stage.current.touched = true;
      leaveDrive();
    });
    const reportCamera = () =>
      onCameraRef.current?.({
        position: camera.position.toArray() as [number, number, number],
        target: controls.target.toArray() as [number, number, number],
        fov: camera.fov,
      });
    controls.addEventListener("end", reportCamera);

    const view = new SceneView(scene, renderer, () => {
      // something new arrived (a GLB): it goes into x-ray with the rest
      if (xrayRef.current) setXray(view.root, true);
      measure();
      request();
      setDrawn((n) => n + 1);
      setLoads(view.progress());
      reportRobots(view);
    });
    rig.onSettle = reportCamera;
    stage.current = { view, camera, controls, rig, canvas: renderer.domElement, outline, outlined: [], transform, request, framed: false, settled: false, touched: false, reportCamera, measure, stats, applyColors: () => applyColors() };

    // The keys' camera runs on frames only while it moves; an idle studio still draws nothing.
    let last = performance.now();
    let keysFrame = 0;
    const keysLoop = (now: number) => {
      keysFrame = requestAnimationFrame(keysLoop);
      const dt = (now - last) / 1000;
      last = now;
      if (rig.tick(dt)) {
        if (stage.current) stage.current.touched = true;
        leaveDrive();
        controls.update();
        request();
      }
    };
    keysFrame = requestAnimationFrame(keysLoop);

    const applyColors = () => {
      const c: ViewportColors = readViewportColors(el);
      renderer.setClearColor(rgb(c["viewport-bg"]), 1);
      grid.setColors(c);
      (outline.material as THREE.LineBasicMaterial).color.copy(rgb(c.selection));
      request();
    };
    applyColors();
    const unwatch = watchTheme(applyColors);

    const resize = new ResizeObserver(() => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      request();
    });
    resize.observe(el);

    // A drag turns the view about what's under the pointer, or the selection over empty space; a press on a handle is the handle's.
    const rayAt = (e: { clientX: number; clientY: number }) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, camera);
      return ray;
    };
    rig.orbitAbout(renderer.domElement, (e) => {
      if (transform.dragging || transform.axis) return null;
      const under = view.pointAt(rayAt(e));
      if (under) return under;
      const key = selectedRef.current;
      const picked = key && key !== "camera" ? view.objectFor(key) : undefined;
      if (!picked?.visible) return null;
      const box = new THREE.Box3().setFromObject(picked);
      return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
    });

    // A click (not a drag) picks what's under it; a click on nothing clears.
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      // A press on a handle is the handle's, not a pick.
      down = transform.dragging || transform.axis ? null : { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) return;
      down = null;
      onSelectRef.current?.(view.pick(rayAt(e)));
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    // A double-click on an object selects it and glides to frame it, orbiting about it (keymap `camera.focus`).
    const onDoubleClick = (e: MouseEvent) => {
      const key = view.pick(rayAt(e));
      const object = key ? view.objectFor(key) : undefined;
      const s = stage.current;
      if (!key || !object || !s) return;
      onSelectRef.current?.(key);
      const to = fitTo(s, object, camera.position.clone().sub(controls.target).normalize());
      if (to) rig.flyTo(to.position, to.target);
    };
    renderer.domElement.addEventListener("dblclick", onDoubleClick);

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(keysFrame);
      rig.dispose();
      unwatch();
      resize.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("dblclick", onDoubleClick);
      transform.detach();
      transform.dispose();
      controls.dispose();
      view.dispose();
      outline.geometry.dispose();
      (outline.material as THREE.Material).dispose();
      grid.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      stage.current = null;
    };
  }, []);

  // The scene: applied on every push; framed from its camera the first time.
  useEffect(() => {
    const s = stage.current;
    if (!s || !data) return;
    s.view.apply(data, files);
    // the scene puts each object's own material back as it applies: x-ray goes on again over it
    if (xrayRef.current) setXray(s.view.root, true);
    s.measure();
    // its models have started loading: show how far along they are
    setLoads(s.view.progress());
    reportRobots(s.view);
    if (!s.framed) {
      s.framed = frameCamera(s, data.camera);
      if (s.framed) s.reportCamera();
      // nothing to wait for: this framing is the whole scene
      if (s.framed && !s.view.pending) s.settled = true;
    }
  }, [data, files]);

  // A feed's pose, over the scene (after it's applied, so a new object is posed too).
  useEffect(() => {
    stage.current?.view.setPose(pose);
  }, [pose, data]);

  // A scene of GLBs has nothing to frame until they load: try again as they do.
  useEffect(() => {
    const s = stage.current;
    if (s && data && !s.framed) {
      s.framed = frameCamera(s, data.camera);
      if (s.framed) s.reportCamera();
    }
    // A big scene was framed on its first models: once they've all come, frame it whole, unless the camera's been moved.
    if (s && data && s.framed && !s.settled && !s.view.pending) {
      s.settled = true;
      if (!s.touched && frameCamera(s, data.camera)) s.reportCamera();
    }
    // `data` is read, not watched: this runs when something new is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn]);

  useEffect(() => {
    const s = stage.current;
    if (!s || !data || !frameRequest) return;
    frameCamera(s, data.camera);
    // Only on request: data changing must not move Julia's camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameRequest]);

  // A shot's camera holds the view: where it stands at the playhead, each time that changes.
  const driven = drive ? JSON.stringify(drive) : "";
  useEffect(() => {
    const s = stage.current;
    if (!s || !drive) return;
    s.touched = true;
    s.framed = true;
    s.camera.position.fromArray(drive.position);
    s.camera.fov = drive.fov;
    s.rig.setBaseFov(drive.fov);
    s.camera.updateProjectionMatrix();
    if (drive.target) s.controls.target.fromArray(drive.target);
    else new THREE.Box3().setFromPoints(worldPoints(s.view.root)).getCenter(s.controls.target);
    s.camera.lookAt(s.controls.target);
    s.controls.update();
    s.request();
    // `driven` says when it moved; the object itself is new every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driven, drawn]);

  // The outliner's eyes: what's hidden goes from the view (and from picking and framing), not from the file.
  useEffect(() => {
    stage.current?.view.setLookHidden(lookHidden ?? NO_HIDDEN);
  }, [lookHidden]);

  // The selection's outline follows the object, including once a GLB arrives; a hidden one has none.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    const keys = !selected ? [] : isGroupKey(selected) && data ? membersOf(data, selected).map((n) => `objects.${n}`) : [selected];
    s.outlined = keys.map((k) => s.view.objectFor(k)).filter((o): o is THREE.Object3D => !!o && o.visible);
    s.outline.visible = s.outlined.length > 0;
    s.request();
  }, [selected, data, drawn, lookHidden]);

  // The handles sit on one selected object that's in view; not on a group, a light or the camera.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    const o = editable && selected?.startsWith("objects.") ? s.view.objectFor(selected) : undefined;
    if (o && o.visible) {
      if (s.transform.object !== o) s.transform.attach(o);
      s.transform.setMode(MODES[tool]);
      // A move goes along the floor's axes; a turn and a scale along the object's own.
      s.transform.setSpace(tool === "move" ? "world" : "local");
    } else if (s.transform.object) {
      s.transform.detach();
    }
    s.request();
  }, [selected, data, drawn, lookHidden, tool, editable]);

  if (failed) {
    return (
      <div className="flex size-full items-center justify-center bg-viewport-bg p-6">
        <EmptyNote>This browser can't show 3D. Turn on WebGL, or use another browser.</EmptyNote>
      </div>
    );
  }
  return (
    <div {...backdropProps(backdrop)} className={`relative size-full overflow-hidden bg-viewport-bg ${backdropProps(backdrop).className}`}>
      <div ref={host} className="absolute inset-0" data-viewport="host" />
      <AxisTriad ref={triad} className="pointer-events-none absolute bottom-2 left-2" />
      <Rail label="Studio" rig={() => stage.current?.rig} frame="Frame the selection" sceneCamera look={{ xray, backdrop }}>
        {handled && <Handles tool={tool} />}
        <Threads />
      </Rail>
      <StatsReadout stats={statsOf} scene={sceneOf} request={redraw} />
      {loads && <SceneLoading {...loads} onRetry={() => { const v = stage.current?.view; if (!v) return; v.retry(); setLoads(v.progress()); }} />}
    </div>
  );
}

const TOOLS: { tool: Tool; label: string; action: string; Icon: typeof Move3d }[] = [
  { tool: "move", label: "Move", action: "tool.move", Icon: Move3d },
  { tool: "rotate", label: "Rotate", action: "tool.rotate", Icon: Rotate3d },
  { tool: "scale", label: "Scale", action: "tool.scale", Icon: Scaling },
];

/** Which handles the selected object has: move, rotate or scale (T, R, Y). */
function Handles({ tool }: { tool: Tool }) {
  const act = useRailAction();
  return (
    <Section>
      {TOOLS.map(({ tool: t, label, action, Icon }) => (
        <RailButton key={t} icon={Icon} label={label} action={action} pressed={tool === t} onClick={act(action)} />
      ))}
    </Section>
  );
}

/** The scene's threads (⌘/), hidden at first in the studio: here, they're a button away. */
function Threads() {
  const act = useRailAction();
  const [shown] = useStoredState(THREADS_OPEN, true);
  return (
    <Section>
      <RailButton icon={MessageSquare} label={shown ? "Hide threads" : "Show threads"} action="rooms.window" corner={false} pressed={shown} onClick={act("rooms.window")} />
    </Section>
  );
}

/** "12 of 54 loaded" while a scene's models arrive; what didn't load, and why, with Try again. */
function SceneLoading({ done, total, failed, onRetry }: ReturnType<SceneView["progress"]> & { onRetry: () => void }) {
  if (!total) return null;
  const loading = done + failed.length < total;
  if (!loading && !failed.length) return null;
  const state: LoadPhase = loading
    ? { phase: "counting", done, total }
    : { phase: "failed", reason: `${failed.length.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? "model" : "models"} didn't load.` };
  const shown = failed.slice(0, 4);
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
      <LoadingCard name={loading ? "Models" : "Some models are missing"} state={state} onRetry={loading ? undefined : onRetry}
        detail={!loading && (
          <ul className="flex flex-col gap-0.5 text-micro">
            {shown.map((f) => (
              <li key={f.name} className="truncate"><span className="font-mono text-text">{f.name}</span> <span className="text-muted-foreground">({f.file}): {f.reason}</span></li>
            ))}
            {failed.length > shown.length && <li className="text-faint">and {(failed.length - shown.length).toLocaleString()} more</li>}
          </ul>
        )} />
    </div>
  );
}

/** Puts the camera where the scene's own camera says, fitted to what's there. False if there's nothing to frame yet. */
function frameCamera(s: Stage, cam: Camera): boolean {
  const dir = viewDirection(viewAngles(cam.view));
  s.camera.fov = cam.fov;
  s.rig.setBaseFov(cam.fov);
  const f = fitPoints(worldPoints(s.view.root), dir, cam.fov, s.camera.aspect, cam.fit);
  if (!f) return false;
  placeCamera(s.camera, f, dir);
  s.controls.target.copy(f.target);
  s.controls.update();
  s.request();
  return true;
}


/** Where the camera would stand to fit `root` (or the whole scene) looking along `dir`, the target to camera direction. */
function fitTo(s: Stage, root: THREE.Object3D, dir: THREE.Vector3, fov = s.camera.fov, fit = 0.85): { position: THREE.Vector3; target: THREE.Vector3 } | null {
  const f = fitPoints(worldPoints(root), dir, fov, s.camera.aspect, fit);
  if (!f) return null;
  return { position: f.target.clone().addScaledVector(dir.clone().normalize(), f.distance), target: f.target };
}

/** The studio's camera keys (lib/keymap.ts): fly, walk, frame, the scene's camera and the views. */
function useStudioCameraKeys(
  stage: { current: Stage | null },
  data: { current: Scene | undefined },
  selected: { current: SelectKey | undefined },
  enabled: boolean,
) {
  const rig = () => stage.current?.rig;
  const here = () => stage.current!.camera.position.clone().sub(stage.current!.controls.target).normalize();
  const glideTo = (root: THREE.Object3D | undefined, fov?: number) => {
    const s = stage.current;
    if (!s || !root) return false;
    const to = fitTo(s, root, here());
    if (!to) return false;
    s.rig.flyTo(to.position, to.target, fov);
  };
  useKeyAction("camera.move", () => {}, { enabled });
  useKeyAction("camera.rise", () => {}, { enabled });
  useKeyAction("camera.turn", () => {}, { enabled });
  useKeyAction("camera.faster", () => {}, { enabled });
  useKeyAction("camera.walk", () => stage.current && stage.current.rig.toggleWalk(stage.current.canvas), { enabled });
  useKeyAction("camera.frame", () => {
    const s = stage.current;
    const picked = selected.current && selected.current !== "camera" ? s?.view.objectFor(selected.current) : undefined;
    return glideTo(picked ?? s?.view.root);
  }, { enabled });
  useKeyAction("camera.frameAll", () => glideTo(stage.current?.view.root), { enabled });
  // the canvas answers the double-click itself; this says the studio does
  useKeyAction("camera.focus", () => false, { enabled });
  // 0: through the scene's own camera, as the first view is framed
  useKeyAction("camera.scene", () => {
    const s = stage.current;
    const cam = data.current?.camera;
    if (!s || !cam) return false;
    const dir = viewDirection(viewAngles(cam.view));
    const f = fitPoints(worldPoints(s.view.root), dir, cam.fov, s.camera.aspect, cam.fit);
    if (!f) return false;
    s.rig.setBaseFov(cam.fov);
    s.rig.flyTo(f.target.clone().addScaledVector(dir, f.distance), f.target, cam.fov);
  }, { enabled });
  useKeyAction("camera.view", (chord) => rig()?.view(VIEW_ANGLES[Number(chord) - 1]), { enabled });
  useKeyAction("camera.viewOpposite", (chord) => rig()?.view(OPPOSITE_ANGLES[Number(chord.slice(-1)) - 1]), { enabled });
  useKeyAction("camera.ortho", () => rig()?.toggleOrtho(), { enabled });
}
