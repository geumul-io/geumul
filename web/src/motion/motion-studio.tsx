// Motion mode, a prototype with mock data. It shows the shape of the motion
// studio from ideas/motion-toolkit: a shot's timeline of keyed tracks, the
// pass graph with params moving over time, a curve editor and the camera rig,
// around a preview that scrubs with the playhead. The preview is the
// trailer the motion spike rendered (PR #9); nothing here reads or writes
// a scene file.

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Background, Handle, Position, ReactFlow, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Box, Camera, ChevronDown, Clapperboard, Diamond, Film, Flag, KeyRound, Layers, Lightbulb, Pause, Play, Plus,
  SkipBack, SkipForward, Spline, Waypoints,
} from "lucide-react";
import { useHotkey } from "@/lib/hotkeys";
import { cn } from "@/lib/utils";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import {
  CAMERA_KEYS, EASES, EDGES, MARKERS, NODES, OWNERS, PREVIEW, SHOT,
  fmt, isNumeric, rigAt, timecode, valueAt, type Ease, type GraphNode, type Owner, type Track,
} from "@/motion/data";

const X = (t: number) => `${(t / SHOT.duration) * 100}%`;
const OWNER_ICON = { camera: Camera, object: Box, node: Layers, light: Lightbulb } as const;
const RIGS = ["dolly", "orbit", "crane", "handheld"] as const;

export function MotionStudio() {
  const [t, setT] = useState(3.2);
  const [playing, setPlaying] = useState(false);
  const [owners, setOwners] = useState<Owner[]>(OWNERS);
  const [sel, setSel] = useState("post.coc.aperture");
  const [rig, setRig] = useState<(typeof RIGS)[number]>("dolly");
  const tracks = useMemo(() => owners.flatMap((o) => o.tracks.map((tr) => ({ ...tr, owner: o }))), [owners]);
  const track = tracks.find((tr) => tr.path === sel);
  const video = useRef<HTMLVideoElement>(null);

  // the preview follows the playhead; playing, the playhead follows the preview
  useEffect(() => {
    const v = video.current;
    if (v && !playing && Math.abs(v.currentTime - t) > 0.01) v.currentTime = t;
  }, [t, playing]);
  useEffect(() => {
    const v = video.current;
    if (!playing || !v) return;
    if (v.currentTime >= SHOT.duration - 0.05) v.currentTime = 0;
    void v.play();
    let id = 0;
    const tick = () => {
      setT(v.currentTime);
      if (v.ended) setPlaying(false);
      else id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(id);
      v.pause();
    };
  }, [playing]);
  const scrub = (x: number) => {
    setPlaying(false);
    setT(Math.min(SHOT.duration - 1 / SHOT.fps, Math.max(0, Math.round(x * SHOT.fps) / SHOT.fps)));
  };
  useHotkey(" ", () => setPlaying((p) => !p));
  useHotkey("ArrowRight", () => scrub(t + 1 / SHOT.fps));
  useHotkey("ArrowLeft", () => scrub(t - 1 / SHOT.fps));

  const setKeyValue = (path: string, i: number, v: number) =>
    setOwners((os) => os.map((o) => ({ ...o, tracks: o.tracks.map((tr) => (tr.path !== path ? tr : { ...tr, keys: tr.keys.map((k, j) => (j === i ? { ...k, v } : k)) })) })));

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-studio-area="motion">
      <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
        <ResizablePanel id="motion-upper" minSize="35%" className="flex min-h-0">
          <ResizablePanelGroup className="min-h-0 flex-1">
            <ResizablePanel id="motion-outliner" defaultSize="220px" minSize="160px" maxSize="320px" groupResizeBehavior="preserve-pixel-size" className="flex flex-col">
              <Shots owners={owners} sel={sel} onSelect={setSel} />
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="motion-centre" minSize="30%" className="flex min-w-0 flex-col">
              <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
                <ResizablePanel id="motion-stage" minSize="25%" className="flex min-h-0">
                  <Preview t={t} video={video} playing={playing} />
                  <div className="flex w-[300px] flex-shrink-0 flex-col border-l border-border">
                    <RigPanel t={t} rig={rig} setRig={setRig} tracks={tracks} onSelect={setSel} />
                  </div>
                </ResizablePanel>
                <ResizableHandle withHandle />
                <ResizablePanel id="motion-graph" defaultSize="42%" minSize="20%" className="flex min-h-0 flex-col">
                  <PanelFrame title="Graph" right={<span className="flex items-center gap-1.5 font-mono text-micro text-faint"><KeyRound className="size-3 text-yellow" />keyed params move with the playhead</span>}>
                    <PassGraph t={t} tracks={tracks} sel={sel} onSelect={setSel} />
                  </PanelFrame>
                </ResizablePanel>
              </ResizablePanelGroup>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="motion-properties" defaultSize="280px" minSize="230px" maxSize="400px" groupResizeBehavior="preserve-pixel-size" className="flex flex-col">
              <Properties t={t} track={track} />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="motion-timeline" defaultSize="38%" minSize="22%" className="flex min-h-0 flex-col">
          <TimelineBar t={t} playing={playing} toggle={() => setPlaying((p) => !p)} scrub={scrub} />
          <ResizablePanelGroup className="min-h-0 flex-1">
            <ResizablePanel id="motion-dopesheet" minSize="40%" className="flex min-w-0 flex-col">
              <DopeSheet t={t} owners={owners} sel={sel} onSelect={setSel} scrub={scrub} />
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="motion-curves" defaultSize="36%" minSize="22%" className="flex min-w-0 flex-col">
              <CurveEditor t={t} track={track} scrub={scrub} onKeyValue={setKeyValue} />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

// ---------- frames ----------

function PanelFrame({ title, right, children, className }: { title: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("flex min-h-0 flex-1 flex-col bg-bg", className)}>
      <header className="flex h-8 flex-shrink-0 items-center gap-2 border-b border-border bg-surface px-3 text-label text-muted-foreground">
        <span>{title}</span>
        <span className="flex-1" />
        {right}
      </header>
      <div className="relative min-h-0 flex-1 overflow-y-auto">{children}</div>
    </section>
  );
}

const SECTION = "px-3 pt-3 pb-1 text-micro font-medium text-muted-foreground";
const ROW = "flex h-7 w-full min-w-0 items-center gap-2 rounded px-1.5 text-label transition-colors";

// ---------- left: shots and what's keyed ----------

function Shots({ owners, sel, onSelect }: { owners: Owner[]; sel: string; onSelect: (p: string) => void }) {
  return (
    <PanelFrame title="Outliner">
      <div className={SECTION}>Shots</div>
      <div className="flex flex-col gap-px px-2">
        <div className={cn(ROW, "bg-hairline font-medium text-text")}><Clapperboard className="size-3.5" />01 push-in<span className="ml-auto font-mono text-micro text-faint">8 s</span></div>
        <div className={cn(ROW, "text-muted-foreground")}><Clapperboard className="size-3.5" />02 orbit the logo<span className="ml-auto font-mono text-micro text-faint">—</span></div>
        <div className={cn(ROW, "text-muted-foreground")}><Clapperboard className="size-3.5" />03 title card<span className="ml-auto font-mono text-micro text-faint">—</span></div>
        <div className={cn(ROW, "text-faint")}><Plus className="size-3.5" />New shot</div>
      </div>
      <div className={SECTION}>Keyed in this shot</div>
      <div className="flex flex-col gap-px px-2 pb-2">
        {owners.map((o) => {
          const Icon = OWNER_ICON[o.kind];
          const on = o.tracks.some((tr) => tr.path === sel);
          return (
            <button key={o.id} type="button" onClick={() => onSelect(o.tracks[0].path)}
              className={cn(ROW, on ? "bg-hairline font-medium text-text" : "text-muted-foreground hover:bg-hairline hover:text-text")}>
              <Icon className="size-3.5 flex-shrink-0" />
              <span className="truncate">{o.label}</span>
              <span className="ml-auto font-mono text-micro text-faint">{o.tracks.length}</span>
            </button>
          );
        })}
      </div>
    </PanelFrame>
  );
}

// ---------- the preview, with the rig as an overlay ----------

/** The trailer as a blob: the app's server sends whole files, without byte ranges, so a plain src can't seek. */
function usePreviewUrl() {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let made: string | undefined, gone = false;
    void fetch(PREVIEW).then((r) => r.blob()).then((b) => {
      if (gone) return;
      made = URL.createObjectURL(new Blob([b], { type: "video/mp4" }));
      setUrl(made);
    });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, []);
  return url;
}

function Preview({ t, video, playing }: { t: number; video: React.RefObject<HTMLVideoElement | null>; playing: boolean }) {
  const src = usePreviewUrl();
  return (
    <div className="relative min-w-0 flex-1 overflow-hidden bg-black">
      <video ref={video} src={src} muted playsInline preload="auto"
        onLoadedData={(e) => { e.currentTarget.currentTime = t; }} className="size-full object-contain" />
      <div aria-hidden className="pointer-events-none absolute inset-0">
        {[33.33, 66.66].map((p) => <span key={`v${p}`} className="absolute top-0 bottom-0 w-px bg-white/[0.07]" style={{ left: `${p}%` }} />)}
        {[33.33, 66.66].map((p) => <span key={`h${p}`} className="absolute right-0 left-0 h-px bg-white/[0.07]" style={{ top: `${p}%` }} />)}
      </div>
      <div className="absolute top-2 left-2 flex gap-1.5">
        <Pill>shot 01 · push-in</Pill>
        <Pill>{timecode(t)}</Pill>
      </div>
      <div className="absolute top-2 right-2"><RigInset t={t} /></div>
      <div className="absolute bottom-2 left-2 flex gap-1.5">
        <Pill>{playing ? "playing" : "preview · final pass"}</Pill>
      </div>
    </div>
  );
}

function Pill({ children }: { children: ReactNode }) {
  return <span className="rounded border border-white/10 bg-black/60 px-1.5 py-0.5 font-mono text-micro text-white/75 tabular-nums backdrop-blur">{children}</span>;
}

/** The camera path from above, over the preview: the spline, its keys, the frustum now, the focus. */
function TopView({ t, width, height, scale, origin }: { t: number; width: number; height: number; scale: number; origin: [number, number] }) {
  const P = ([x, , z]: readonly number[]) => [origin[0] + x * scale, origin[1] + z * scale * 0.9] as const;
  const path = useMemo(() => Array.from({ length: 81 }, (_, i) => P(rigAt((i / 80) * SHOT.duration).at).join(",")).join(" "), []); // eslint-disable-line react-hooks/exhaustive-deps
  const r = rigAt(t);
  const [cx, cy] = P(r.at), [lx, ly] = P(r.look), [fx, fy] = P(r.focus);
  const ang = Math.atan2(ly - cy, lx - cx), half = (14 * Math.PI) / 180, L = height * 0.34;
  const f1 = [cx + Math.cos(ang - half) * L, cy + Math.sin(ang - half) * L], f2 = [cx + Math.cos(ang + half) * L, cy + Math.sin(ang + half) * L];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="block size-full">
      <line x1={origin[0] - 0.8 * scale} y1={origin[1]} x2={origin[0] + 0.8 * scale} y2={origin[1]} stroke="currentColor" strokeOpacity={0.55} strokeWidth={3} strokeLinecap="round" />
      <polyline points={path} fill="none" stroke="var(--accent)" strokeWidth={1.2} strokeDasharray="3 3" />
      {CAMERA_KEYS.map((k, i) => {
        const [x, y] = P(k.at);
        return <rect key={i} x={x - 3.5} y={y - 3.5} width={7} height={7} transform={`rotate(45 ${x} ${y})`} fill="var(--yellow)" stroke="var(--bg)" />;
      })}
      <polygon points={`${cx},${cy} ${f1.join(",")} ${f2.join(",")}`} fill="var(--accent)" fillOpacity={0.14} stroke="var(--accent)" strokeOpacity={0.55} />
      <line x1={cx} y1={cy} x2={fx} y2={fy} stroke="var(--red)" strokeDasharray="2 3" />
      <circle cx={fx} cy={fy} r={4} fill="none" stroke="var(--red)" strokeWidth={1.6} />
      <circle cx={cx} cy={cy} r={5} fill="var(--accent)" stroke="var(--bg)" strokeWidth={1.5} />
    </svg>
  );
}

function RigInset({ t }: { t: number }) {
  return (
    <div className="w-[176px] rounded-md border border-white/10 bg-black/60 p-1 text-white backdrop-blur">
      <div className="px-1 font-mono text-[10px] tracking-widest text-white/50">CAMERA PATH · TOP</div>
      <div className="h-[110px]"><TopView t={t} width={176} height={110} scale={66} origin={[96, 10]} /></div>
    </div>
  );
}

// ---------- the camera rig ----------

function RigPanel({ t, rig, setRig, tracks, onSelect }: { t: number; rig: string; setRig: (r: (typeof RIGS)[number]) => void; tracks: (Track & { owner: Owner })[]; onSelect: (p: string) => void }) {
  const get = (p: string) => tracks.find((tr) => tr.path === p)!;
  const lens = valueAt(get("camera.lens"), t) as number;
  const aperture = valueAt(get("post.coc.aperture"), t) as number;
  const focusD = get("camera.focus.distance");
  return (
    <PanelFrame title="Camera rig">
      <div className="flex flex-col gap-3 px-3 py-2.5">
        <div className="flex h-7 items-center rounded-md border border-border bg-bg p-0.5">
          {RIGS.map((r) => (
            <button key={r} type="button" onClick={() => setRig(r)} aria-pressed={r === rig}
              className={cn("flex h-full flex-1 items-center justify-center rounded text-micro capitalize transition-colors", r === rig ? "bg-surface font-medium text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
              {r}
            </button>
          ))}
        </div>
        <dl className="grid grid-cols-[96px_1fr] items-center gap-x-2 gap-y-1.5 text-label">
          <dt className="text-muted-foreground">Focal length</dt>
          <dd className="flex items-center gap-1.5 font-mono text-micro tabular-nums"><KeyButton onClick={() => onSelect("camera.lens")} />{Math.round(lens)} mm</dd>
          <dt className="text-muted-foreground">Aperture</dt>
          <dd className="flex items-center gap-1.5 font-mono text-micro tabular-nums"><KeyButton onClick={() => onSelect("post.coc.aperture")} />f/{fmt(1 / (aperture * 40), 1)}</dd>
          <dt className="text-muted-foreground">Focus on</dt>
          <dd className="flex items-center gap-1.5 text-micro"><KeyButton onClick={() => onSelect("camera.focus.target")} /><Waypoints className="size-3 text-red" />{valueAt(get("camera.focus.target"), t)}</dd>
          <dt className="text-muted-foreground">Focus distance</dt>
          <dd className="flex items-center gap-1.5 font-mono text-micro tabular-nums"><KeyButton onClick={() => onSelect("camera.focus.distance")} />{fmt(valueAt(focusD, t) as number, 2)} m</dd>
        </dl>
        <div>
          <div className="mb-1 text-micro text-muted-foreground">Focus distance over the shot</div>
          <Spark track={focusD} t={t} className="h-10 w-full" />
        </div>
        <p className="text-micro text-faint">The path, its keys and the frustum are drawn over the preview.</p>
      </div>
    </PanelFrame>
  );
}

function KeyButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="Show this track" onClick={onClick} className="text-yellow hover:text-accent">
      <Diamond className="size-3 fill-current" />
    </button>
  );
}

/** A param's whole curve, small, with a dot at the playhead. */
function Spark({ track, t, className }: { track: Track; t: number; className?: string }) {
  const nums = track.keys.map((k) => k.v as number);
  const lo = Math.min(...nums), hi = Math.max(...nums);
  const y = (v: number) => 18 - ((v - lo) / (hi - lo || 1)) * 15;
  const pts = Array.from({ length: 61 }, (_, i) => { const s = (i / 60) * SHOT.duration; return `${(s / SHOT.duration) * 100},${y(valueAt(track, s) as number)}`; }).join(" ");
  return (
    <svg viewBox="0 0 100 20" preserveAspectRatio="none" className={className}>
      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
      <line x1={(t / SHOT.duration) * 100} x2={(t / SHOT.duration) * 100} y1={0} y2={20} stroke="var(--red)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---------- the pass graph ----------

type PassData = { node: GraphNode; t: number; tracks: (Track & { owner: Owner })[]; sel: string; onSelect: (p: string) => void };

function PassNode({ data }: NodeProps & { data: PassData }) {
  const { node, t, tracks, sel, onSelect } = data;
  const keyed = (param: string) => tracks.find((tr) => tr.node === node.id && tr.param === param);
  const hot = tracks.some((tr) => tr.node === node.id && tr.path === sel);
  return (
    <div className={cn("w-[190px] rounded-lg border bg-surface text-label shadow-md", hot ? "border-accent ring-2 ring-accent-soft" : "border-border")}>
      <Handle type="target" position={Position.Left} />
      <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5 font-medium">
        <span className="size-1.5 rounded-full" style={{ background: node.dot }} />
        {node.type}
      </div>
      <div className="flex flex-col gap-0.5 px-1.5 py-1.5">
        {Object.entries(node.params).map(([k, v]) => {
          const tr = keyed(k);
          const value = tr ? (valueAt(tr, t) as number) : v;
          return (
            <div key={k} className={cn("rounded px-1", tr && tr.path === sel && "bg-accent-soft")}>
              <div className="flex h-5 items-center gap-1.5 font-mono text-micro">
                {tr ? (
                  <button type="button" aria-label={`Show ${k}'s track`} onClick={() => onSelect(tr.path)} className="nodrag text-yellow hover:text-accent">
                    <KeyRound className="size-3" />
                  </button>
                ) : (
                  <span className="w-3" />
                )}
                <span className={tr ? "text-text" : "text-muted-foreground"}>{k}</span>
                <span className="ml-auto tabular-nums">{fmt(value)}</span>
              </div>
              {tr && <Spark track={tr} t={t} className="mb-0.5 h-4 w-full" />}
            </div>
          );
        })}
        {Object.keys(node.params).length === 0 && <span className="px-1 font-mono text-micro text-faint">—</span>}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { pass: PassNode };

function PassGraph({ t, tracks, sel, onSelect }: { t: number; tracks: (Track & { owner: Owner })[]; sel: string; onSelect: (p: string) => void }) {
  const nodes = NODES.map((n) => ({ id: n.id, type: "pass", position: { x: n.x, y: n.y }, data: { node: n, t, tracks, sel, onSelect } }));
  const edges = EDGES.map(([a, b]) => ({ id: `${a}-${b}`, source: a, target: b, animated: a === "output" }));
  return (
    <div className="motion-graph absolute inset-0">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.1 }} nodesConnectable={false}
        proOptions={{ hideAttribution: true }} zoomOnScroll={false} panOnScroll minZoom={0.3}>
        <Background gap={20} size={1} color="var(--border)" />
      </ReactFlow>
    </div>
  );
}

// ---------- the timeline ----------

function TimelineBar({ t, playing, toggle, scrub }: { t: number; playing: boolean; toggle: () => void; scrub: (t: number) => void }) {
  return (
    <div className="flex h-9 flex-shrink-0 items-center gap-1 border-y border-border bg-surface px-2 text-label">
      <button type="button" aria-label="To the start" onClick={() => scrub(0)} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><SkipBack className="size-3.5" /></button>
      <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={toggle} className="btn-accent flex size-7 items-center justify-center rounded-md">{playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</button>
      <button type="button" aria-label="To the end" onClick={() => scrub(SHOT.duration)} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><SkipForward className="size-3.5" /></button>
      <span className="ml-2 font-mono text-label font-semibold tabular-nums">{timecode(t)}</span>
      <span className="ml-2 font-mono text-micro text-faint tabular-nums">frame {Math.round(t * SHOT.fps)} / {SHOT.duration * SHOT.fps} · {SHOT.fps} fps</span>
      <span className="flex-1" />
      <span className="mr-1 flex items-center gap-1.5 rounded bg-muted px-2 py-0.5 text-micro text-muted-foreground"><Film className="size-3" />shot 01 · push-in · 8 s</span>
      <span className="flex items-center gap-1.5 text-micro text-muted-foreground"><kbd className="font-mono">space</kbd> play · <kbd className="font-mono">← →</kbd> a frame</span>
    </div>
  );
}

function useScrubber(ref: React.RefObject<HTMLDivElement | null>, scrub: (t: number) => void) {
  const at = (x: number) => {
    const r = ref.current!.getBoundingClientRect();
    scrub(((x - r.left) / r.width) * SHOT.duration);
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    at(e.clientX);
    const move = (ev: PointerEvent) => at(ev.clientX);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return onPointerDown;
}

function Ruler() {
  return (
    <div className="relative h-7 border-b border-border">
      {Array.from({ length: SHOT.duration * 4 + 1 }, (_, i) => (
        <span key={i} className={cn("absolute top-0 border-l", i % 4 === 0 ? "h-7 border-border2 pl-1 font-mono text-[10px] leading-4 text-faint" : "h-1.5 border-border")} style={{ left: X(i / 4) }}>
          {i % 4 === 0 ? `${i / 4}s` : ""}
        </span>
      ))}
      {MARKERS.map((m) => (
        <span key={m.label} className="absolute bottom-0 flex -translate-x-px items-center gap-1 rounded-sm bg-accent-soft px-1 text-[10px] leading-3.5 whitespace-nowrap text-accent" style={{ left: X(m.t) }}>
          <Flag className="size-2.5" />{m.label}
        </span>
      ))}
    </div>
  );
}

function Playhead({ t }: { t: number }) {
  return (
    <div className="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-red" style={{ left: X(t) }}>
      <span className="absolute -top-px -left-[5px] size-[11px] bg-red [clip-path:polygon(0_0,100%_0,50%_100%)]" />
    </div>
  );
}

function DopeSheet({ t, owners, sel, onSelect, scrub }: { t: number; owners: Owner[]; sel: string; onSelect: (p: string) => void; scrub: (t: number) => void }) {
  const laneRef = useRef<HTMLDivElement>(null);
  const onLaneDown = useScrubber(laneRef, scrub);
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto bg-bg">
      <div className="w-[200px] flex-shrink-0 border-r border-border">
        <div className="h-7 border-b border-border px-3 text-micro leading-7 text-muted-foreground">Dope sheet</div>
        {owners.map((o) => {
          const Icon = OWNER_ICON[o.kind];
          return (
            <div key={o.id}>
              <div className="flex h-6 items-center gap-1.5 bg-surface/60 px-2 text-micro font-medium text-muted-foreground">
                <ChevronDown className="size-3" /><Icon className="size-3" />{o.label}
              </div>
              {o.tracks.map((tr) => (
                <button key={tr.path} type="button" onClick={() => onSelect(tr.path)}
                  className={cn("flex w-full items-center justify-between pr-2.5 pl-7 text-label", tr.keys[0].thumb ? "h-10" : "h-6", tr.path === sel ? "bg-accent-soft text-text" : "hover:bg-hairline")}>
                  <span className="truncate">{tr.label}</span>
                  <span className={cn("font-mono text-[11px] tabular-nums", tr.path === sel ? "text-accent" : "text-faint")}>{fmt(valueAt(tr, t), 3)}{tr.unit && isNumeric(tr) ? ` ${tr.unit}` : ""}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <div ref={laneRef} onPointerDown={onLaneDown} className="relative min-w-[420px] flex-1 cursor-ew-resize select-none">
        <Ruler />
        {owners.map((o) => (
          <div key={o.id}>
            <div className="relative h-6 bg-surface/60">
              {o.tracks.flatMap((tr) => tr.keys).map((k, i) => <span key={i} className="absolute top-2 -ml-[3px] size-1.5 rotate-45 bg-faint/70" style={{ left: X(k.t) }} />)}
            </div>
            {o.tracks.map((tr) => (
              <div key={tr.path} className={cn("relative border-b border-hairline", tr.keys[0].thumb ? "h-10" : "h-6", tr.path === sel && "bg-accent-soft")}>
                {tr.keys.map((k, i) => {
                  const next = tr.keys[i + 1];
                  const held = !isNumeric(tr) || k.ease === "hold";
                  return (
                    <span key={i}>
                      {next && <span className={cn("absolute top-1/2", held ? "border-t-2 border-dotted border-yellow/40" : "-mt-px h-0.5 bg-yellow/35")} style={{ left: X(k.t), width: `calc(${X(next.t)} - ${X(k.t)})` }} />}
                      {k.thumb && <img src={k.thumb} alt="" className="absolute top-1 ml-2.5 h-8 rounded-sm border border-border" style={{ left: X(k.t) }} />}
                      <button type="button" aria-label={`${tr.label} key at ${k.t} s`} title={`${k.t} s · ${k.v} · ${k.ease}`}
                        onPointerDown={(e) => { e.stopPropagation(); onSelect(tr.path); scrub(k.t); }}
                        className={cn("absolute top-1/2 z-[1] -mt-[5px] -ml-[5px] size-2.5 rotate-45 border-[1.5px] border-bg", tr.path === sel ? "bg-accent" : "bg-yellow")}
                        style={{ left: X(k.t) }} />
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
        ))}
        <Playhead t={t} />
      </div>
    </div>
  );
}

// ---------- the curve editor ----------

function CurveEditor({ t, track, scrub, onKeyValue }: { t: number; track?: Track & { owner: Owner }; scrub: (t: number) => void; onKeyValue: (path: string, i: number, v: number) => void }) {
  const laneRef = useRef<HTMLDivElement>(null);
  const onLaneDown = useScrubber(laneRef, scrub);
  const svg = useRef<SVGSVGElement>(null);
  if (!track || !isNumeric(track)) {
    return (
      <PanelFrame title="Curves">
        <p className="px-3 py-2 text-label text-faint">{track ? `${track.label} holds values, so it has no curve. Pick a number track.` : "Select a track."}</p>
      </PanelFrame>
    );
  }
  const W = 1000, H = 200, pad = 18;
  const nums = track.keys.map((k) => k.v as number);
  const span = Math.max(...nums) - Math.min(...nums) || 1;
  const lo = Math.min(...nums) - span * 0.15, hi = Math.max(...nums) + span * 0.15;
  const x = (s: number) => (s / SHOT.duration) * W;
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (H - 2 * pad);
  const pts = Array.from({ length: 241 }, (_, i) => { const s = (i / 240) * SHOT.duration; return `${x(s)},${y(valueAt(track, s) as number)}`; }).join(" ");
  // bezier handles, drawn from each key's ease: flat for smooth, along the curve's slope otherwise
  const handle = (i: number, side: -1 | 1) => {
    const k = track.keys[i], nb = track.keys[i + side];
    if (!nb) return null;
    const dt = (nb.t - k.t) / 3;
    const ease = side === 1 ? k.ease : nb.ease;
    const slope = ease === "linear" ? ((nb.v as number) - (k.v as number)) / (nb.t - k.t) : ease === "out" && side === 1 ? (3 * ((nb.v as number) - (k.v as number))) / (nb.t - k.t) : 0;
    return [x(k.t + dt), y((k.v as number) + slope * dt)] as const;
  };
  const drag = (i: number) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    const move = (ev: PointerEvent) => {
      const r = svg.current!.getBoundingClientRect();
      const f = (ev.clientY - r.top) / r.height;
      const v = lo + (1 - (f * H - pad) / (H - 2 * pad)) * (hi - lo);
      onKeyValue(track.path, i, Number(v.toFixed(3)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <PanelFrame title="Curves" right={<span className="flex items-center gap-1.5 font-mono text-micro text-accent"><Spline className="size-3" />{track.owner.label} · {track.label}</span>}>
      <div className="flex h-full flex-col">
        <div ref={laneRef} onPointerDown={onLaneDown} className="relative cursor-ew-resize"><Ruler /></div>
        <div className="relative min-h-0 flex-1">
          <svg ref={svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full">
            {[0.25, 0.5, 0.75].map((f) => <line key={f} x1={0} x2={W} y1={pad + f * (H - 2 * pad)} y2={pad + f * (H - 2 * pad)} stroke="var(--border)" vectorEffect="non-scaling-stroke" />)}
            {Array.from({ length: SHOT.duration + 1 }, (_, s) => <line key={s} x1={x(s)} x2={x(s)} y1={0} y2={H} stroke="var(--hairline)" vectorEffect="non-scaling-stroke" />)}
            <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
            {track.keys.map((k, i) => (
              <g key={i}>
                {([-1, 1] as const).map((side) => {
                  const h = handle(i, side);
                  return h && <g key={side}><line x1={x(k.t)} y1={y(k.v as number)} x2={h[0]} y2={h[1]} stroke="var(--muted-foreground)" strokeOpacity={0.6} vectorEffect="non-scaling-stroke" /></g>;
                })}
              </g>
            ))}
          </svg>
          {/* points as HTML, so they stay round while the curve stretches */}
          {track.keys.map((k, i) => (
            <span key={i}>
              {([-1, 1] as const).map((side) => {
                const h = handle(i, side);
                return h && <span key={side} className="pointer-events-none absolute -mt-[3px] -ml-[3px] size-1.5 rounded-full border border-muted-foreground bg-bg" style={{ left: `${(h[0] / W) * 100}%`, top: `${(h[1] / H) * 100}%` }} />;
              })}
              <button type="button" aria-label={`Drag ${track.label} at ${k.t} s`} onPointerDown={drag(i)}
                className="absolute z-[1] -mt-[5px] -ml-[5px] size-2.5 rotate-45 cursor-ns-resize border-[1.5px] border-bg bg-yellow hover:bg-accent"
                style={{ left: `${(x(k.t) / W) * 100}%`, top: `${(y(k.v as number) / H) * 100}%` }} />
            </span>
          ))}
          <Playhead t={t} />
          <span className="absolute top-1 left-1.5 font-mono text-[10px] text-faint">{fmt(hi, 3)}</span>
          <span className="absolute bottom-1 left-1.5 font-mono text-[10px] text-faint">{fmt(lo, 3)}</span>
        </div>
      </div>
    </PanelFrame>
  );
}

// ---------- properties ----------

const EASE_ICON: Record<Ease, string> = Object.fromEntries(
  (Object.keys(EASES) as Ease[]).map((e) => [e, e === "hold" ? "2,18 26,18 26,4 34,4" : Array.from({ length: 11 }, (_, i) => `${2 + i * 3.2},${18 - EASES[e](i / 10) * 14}`).join(" ")]),
) as Record<Ease, string>;

function Properties({ t, track }: { t: number; track?: Track & { owner: Owner } }) {
  if (!track) return <PanelFrame title="Properties"><p className="px-3 py-2 text-label text-faint">Select a track, a key or a keyed param.</p></PanelFrame>;
  const v = valueAt(track, t);
  const json = `"${track.path}": [\n${track.keys.map((k) => `  { "t": ${k.t}, "value": ${JSON.stringify(k.v)}, "ease": "${k.ease}" }`).join(",\n")}\n]`;
  return (
    <PanelFrame title="Properties" right={<span className="truncate font-mono text-micro text-faint">{track.path}</span>}>
      <div className={SECTION}>{track.owner.label}</div>
      <div className="flex items-baseline justify-between px-3 py-1">
        <span className="text-label font-medium">{track.label}</span>
        <span className="font-mono text-body text-accent tabular-nums">{fmt(v)}{track.unit && isNumeric(track) ? ` ${track.unit}` : ""}</span>
      </div>
      <div className="flex justify-between px-3 text-micro text-muted-foreground"><span>at</span><span className="font-mono tabular-nums">{timecode(t)}</span></div>
      <div className={SECTION}>Keys</div>
      <table className="mx-2 w-[calc(100%-16px)] font-mono text-micro">
        <tbody>
          {track.keys.map((k, i) => (
            <tr key={i} className={cn("border-t border-hairline", Math.abs(k.t - t) < 0.5 / SHOT.fps && "bg-accent-soft")}>
              <td className="py-1 pl-1"><Diamond className="mr-1 inline size-2.5 fill-yellow text-yellow" />{k.t.toFixed(2)} s</td>
              <td className="tabular-nums">{fmt(k.v)}</td>
              <td className="pr-1 text-right"><span className="rounded bg-muted px-1.5 py-px text-muted-foreground">{k.ease}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={SECTION}>Ease</div>
      <div className="flex flex-wrap gap-1.5 px-3">
        {(Object.keys(EASES) as Ease[]).map((e) => (
          <span key={e} className={cn("flex w-[44px] flex-col items-center gap-0.5 rounded-md border py-1 text-[10px]", track.keys.some((k) => k.ease === e) ? "border-accent text-accent" : "border-border text-faint")}>
            <svg viewBox="0 0 36 22" className="h-5 w-9"><polyline points={EASE_ICON[e]} fill="none" stroke="currentColor" strokeWidth={1.5} /></svg>
            {e}
          </span>
        ))}
      </div>
      <div className={SECTION}>In the scene file</div>
      <pre className="mx-2 rounded-md bg-surface p-2 font-mono text-[10.5px] leading-snug whitespace-pre-wrap text-muted-foreground">{json}</pre>
      <p className="px-3 py-2 text-micro text-faint">
        An agent would key it from the shell, e.g.{" "}
        <code className="font-mono text-muted-foreground">geumul set trailer {track.path}@{t.toFixed(2)}s={typeof v === "number" ? fmt(v) : JSON.stringify(v)}</code>
      </p>
    </PanelFrame>
  );
}

