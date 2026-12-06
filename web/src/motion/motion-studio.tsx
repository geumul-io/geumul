// Shots, a prototype on mock data: time as a dock in Edit, not a mode. A
// scene that has shots lists them in the outliner; opening one brings up the
// shot camera's preview and, along the bottom, a timeline of keyed tracks, the
// pass graph with params moving over time, a curve editor and the camera rig.
// A scene without shots never shows any of it. The preview is the
// trailer the motion spike rendered (PR #9); nothing here reads or writes
// a scene file.

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Background, Handle, Position, ReactFlow, type Edge, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Camera, ChevronDown, ChevronRight, Clapperboard, Diamond, Flag, KeyRound, Monitor, Palette, Pause, Play, Plus,
  SkipBack, SkipForward, Spline, Waypoints, X as Close,
} from "lucide-react";
import { useHotkey } from "@/lib/hotkeys";
import { cn } from "@/lib/utils";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import {
  CAMERA_KEYS, EASES, EDGES, GROUPS, MARKERS, NODES, OWNERS, PREVIEW, SHOT,
  fmt, isNumeric, rigAt, timecode, valueAt, type Ease, type GraphNode, type GroupId, type Owner, type Track,
} from "@/motion/data";

const X = (t: number) => `${(t / SHOT.duration) * 100}%`;
const GROUP_ICON = { camera: Camera, screen: Monitor, look: Palette } as const;
type Tracked = Track & { owner: Owner };
const RIGS = ["dolly", "orbit", "crane", "handheld"] as const;

/** Which scenes have shots, in the mock: only the logo, for the trailer. */
export const hasShots = (scene: string) => scene === "logo";

export type Shot = ReturnType<typeof useShot>;

/** A shot's state: the playhead, what's selected, what's open. Keys act only while the shot is open. */
export function useShot(active: boolean) {
  const [t, setT] = useState(3.2);
  const [playing, setPlaying] = useState(false);
  const [owners, setOwners] = useState<Owner[]>(OWNERS);
  const [sel, setSel] = useState<string>();
  const [rig, setRig] = useState<(typeof RIGS)[number]>("dolly");
  const [tab, setTab] = useState<DockTab>("timeline");
  const [open, setOpen] = useState<Record<GroupId, boolean>>({ camera: false, screen: false, look: false });
  const tracks = useMemo<Tracked[]>(() => owners.flatMap((o) => o.tracks.map((tr) => ({ ...tr, owner: o }))), [owners]);
  const track = active ? tracks.find((tr) => tr.path === sel) : undefined;
  const video = useRef<HTMLVideoElement>(null);

  // the preview follows the playhead; playing, the playhead follows the preview
  useEffect(() => {
    const v = video.current;
    if (v && !playing && Math.abs(v.currentTime - t) > 0.01) v.currentTime = t;
  }, [t, playing]);
  // a closed shot doesn't play
  const running = playing && active;
  useEffect(() => {
    const v = video.current;
    if (!running || !v) return;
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
  }, [running]);
  const scrub = (x: number) => {
    setPlaying(false);
    setT(Math.min(SHOT.duration - 1 / SHOT.fps, Math.max(0, Math.round(x * SHOT.fps) / SHOT.fps)));
  };
  useHotkey(" ", () => setPlaying((p) => !p), active);
  useHotkey("ArrowRight", () => scrub(t + 1 / SHOT.fps), active);
  useHotkey("ArrowLeft", () => scrub(t - 1 / SHOT.fps), active);
  useHotkey("Escape", () => setSel(undefined), active && !!sel);

  // selecting a track, from anywhere, opens its group and shows the timeline
  const select = (path: string) => {
    setSel(path);
    setTab("timeline");
    const g = GROUPS.find((g) => (g.owners as readonly string[]).includes(tracks.find((tr) => tr.path === path)?.owner.id ?? ""));
    if (g) setOpen((o) => ({ ...o, [g.id]: true }));
  };
  const setKeyValue = (path: string, i: number, v: number) =>
    setOwners((os) => os.map((o) => ({ ...o, tracks: o.tracks.map((tr) => (tr.path !== path ? tr : { ...tr, keys: tr.keys.map((k, j) => (j === i ? { ...k, v } : k)) })) })));
  // with every group closed the dock is just its rows
  const compact = tab === "timeline" && !Object.values(open).some(Boolean);

  return {
    t, playing: running, toggle: () => setPlaying((p) => !p), scrub, tracks, track, sel, select, clear: () => setSel(undefined),
    rig, setRig, tab, setTab, open, setOpen, setKeyValue, video, compact,
  };
}

type DockTab = "timeline" | "graph" | "log";

/** The dock with its groups closed: the bar, the ruler and three rows. */
export const COMPACT_DOCK = `${36 + 28 + 3 * 32}px`;

/** The shot's preview, through the shot camera, with the rig over it. */
export function ShotPreview({ shot }: { shot: Shot }) {
  return <Preview t={shot.t} video={shot.video} tracks={shot.tracks} rig={shot.rig} setRig={shot.setRig} onSelect={shot.select} />;
}

/** The time dock along the bottom of Edit: Timeline | Graph | Log. */
export function ShotDock({ shot, log }: { shot: Shot; log: ReactNode }) {
  const curves = shot.tab === "timeline" && shot.track && isNumeric(shot.track);
  return (
    <section aria-label="Shot" className="flex min-h-0 flex-1 flex-col bg-bg">
      <TimelineBar t={shot.t} playing={shot.playing} toggle={shot.toggle} scrub={shot.scrub} tab={shot.tab} setTab={shot.setTab} />
      {shot.tab === "log" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">{log}</div>
      ) : shot.tab === "graph" ? (
        <div className="relative min-h-0 flex-1"><PassGraph t={shot.t} tracks={shot.tracks} sel={shot.sel} onSelect={shot.select} /></div>
      ) : (
        <ResizablePanelGroup className="min-h-0 flex-1">
          <ResizablePanel id="shot-dopesheet" minSize="40%" className="flex min-w-0 flex-col">
            <DopeSheet t={shot.t} tracks={shot.tracks} open={shot.open} setOpen={shot.setOpen} sel={shot.sel} onSelect={shot.select} scrub={shot.scrub} />
          </ResizablePanel>
          {curves && (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel id="shot-curves" defaultSize="38%" minSize="22%" className="flex min-w-0 flex-col">
                <CurveEditor t={shot.t} track={shot.track!} scrub={shot.scrub} onKeyValue={shot.setKeyValue} />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      )}
    </section>
  );
}

/** Animate, on a scene without shots: where its timeline would be. */
export function EmptyShotDock({ onClose }: { onClose: () => void }) {
  return (
    <section aria-label="Shot" className="flex min-h-0 flex-1 flex-col bg-bg">
      <div className="flex h-9 flex-shrink-0 items-center gap-2 border-y border-border bg-surface px-3 text-label text-muted-foreground">
        <Clapperboard className="size-3.5" />Timeline
        <span className="flex-1" />
        <button type="button" aria-label="Close" onClick={onClose} className="flex size-6 items-center justify-center rounded hover:bg-hairline hover:text-text"><Close className="size-3.5" /></button>
      </div>
      <div className="flex flex-1 items-center justify-center gap-3 px-4 text-label text-muted-foreground">
        <span>This scene has no shots yet.</span>
        <span className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-text"><Plus className="size-3.5" />New shot</span>
        <span className="text-faint">or have an agent run <code className="font-mono text-micro">geumul shot new</code> (proposed)</span>
      </div>
    </section>
  );
}

/** The outliner's Shots section, for a scene that has them. */
export function ShotsSection({ openShot, onOpen }: { openShot: boolean; onOpen: (open: boolean) => void }) {
  const row = "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-label";
  return (
    <div className="mt-3">
      <h3 className="mb-1 px-2 text-micro font-medium tracking-wide text-muted-foreground uppercase">Shots</h3>
      <ul className="flex flex-col gap-px">
        <li>
          <button type="button" aria-pressed={openShot} onClick={() => onOpen(!openShot)} className={cn(row, "hover:bg-surface", openShot && "bg-accent-soft text-text")}>
            <Clapperboard className="size-3.5 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">01 {SHOT.name}</span>
            <span className="font-mono text-micro text-faint">{SHOT.duration} s</span>
          </button>
        </li>
        <li><span className={cn(row, "text-faint")}><Plus className="size-3.5" />New shot</span></li>
      </ul>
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

function Preview({ t, video, tracks, rig, setRig, onSelect }: {
  t: number; video: React.RefObject<HTMLVideoElement | null>; tracks: Tracked[];
  rig: (typeof RIGS)[number]; setRig: (r: (typeof RIGS)[number]) => void; onSelect: (p: string) => void;
}) {
  const src = usePreviewUrl();
  const lens = valueAt(tracks.find((tr) => tr.path === "camera.lens")!, t) as number;
  return (
    <div className="relative min-w-0 flex-1 overflow-hidden bg-black">
      <video ref={video} src={src} muted playsInline preload="auto"
        onLoadedData={(e) => { e.currentTarget.currentTime = t; }} className="size-full object-contain" />
      <div className="absolute top-2 left-2 flex gap-1.5">
        <Pill>{timecode(t)}</Pill>
        <Pill>{Math.round(lens)} mm</Pill>
      </div>
      <div className="absolute top-2 right-2"><RigOverlay t={t} tracks={tracks} rig={rig} setRig={setRig} onSelect={onSelect} /></div>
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

/** The camera rig, over the preview: the path from above, and on click the rig's settings. */
function RigOverlay({ t, tracks, rig, setRig, onSelect }: { t: number; tracks: Tracked[]; rig: (typeof RIGS)[number]; setRig: (r: (typeof RIGS)[number]) => void; onSelect: (p: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const get = (p: string) => tracks.find((tr) => tr.path === p)!;
  const aperture = valueAt(get("post.coc.aperture"), t) as number;
  const focusD = get("camera.focus.distance");
  return (
    <div className={cn("rounded-md border border-white/10 bg-black/65 text-white backdrop-blur transition-[width]", expanded ? "w-[248px]" : "w-[168px]")}>
      <button type="button" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded}
        className="flex w-full items-center gap-1.5 px-2 pt-1.5 pb-0.5 text-left text-micro text-white/70 hover:text-white">
        {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        <Camera className="size-3" />
        Camera rig
        <span className="ml-auto font-mono text-[10px] text-white/45 capitalize">{rig}</span>
      </button>
      <div className={expanded ? "h-[120px]" : "h-[96px]"}>
        <TopView t={t} width={expanded ? 248 : 168} height={expanded ? 120 : 96} scale={expanded ? 72 : 58} origin={[expanded ? 140 : 96, 10]} />
      </div>
      {expanded && (
        <div className="flex flex-col gap-2 border-t border-white/10 px-2 py-2">
          <div className="flex h-6 items-center rounded border border-white/10 p-0.5">
            {RIGS.map((r) => (
              <button key={r} type="button" onClick={() => setRig(r)} aria-pressed={r === rig}
                className={cn("flex h-full flex-1 items-center justify-center rounded-sm text-[11px] capitalize", r === rig ? "bg-white/15 text-white" : "text-white/55 hover:text-white")}>
                {r}
              </button>
            ))}
          </div>
          <dl className="grid grid-cols-[88px_1fr] items-center gap-x-2 gap-y-1 text-micro">
            <dt className="text-white/55">Focal length</dt>
            <dd className="flex items-center gap-1.5 font-mono tabular-nums"><KeyButton onClick={() => onSelect("camera.lens")} />{Math.round(valueAt(get("camera.lens"), t) as number)} mm</dd>
            <dt className="text-white/55">Aperture</dt>
            <dd className="flex items-center gap-1.5 font-mono tabular-nums"><KeyButton onClick={() => onSelect("post.coc.aperture")} />f/{fmt(1 / (aperture * 40), 1)}</dd>
            <dt className="text-white/55">Focus on</dt>
            <dd className="flex items-center gap-1.5"><KeyButton onClick={() => onSelect("camera.focus.target")} /><Waypoints className="size-3 text-red" />{valueAt(get("camera.focus.target"), t)}</dd>
            <dt className="text-white/55">Focus distance</dt>
            <dd className="flex items-center gap-1.5 font-mono tabular-nums"><KeyButton onClick={() => onSelect("camera.focus.distance")} />{fmt(valueAt(focusD, t) as number, 2)} m</dd>
          </dl>
          <Spark track={focusD} t={t} className="h-7 w-full" />
        </div>
      )}
    </div>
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

type PassData = { node: GraphNode; t: number; tracks: Tracked[]; sel?: string; onSelect: (p: string) => void };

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

function PassGraph({ t, tracks, sel, onSelect }: { t: number; tracks: Tracked[]; sel?: string; onSelect: (p: string) => void }) {
  const [all, setAll] = useState(false);
  const keyed = NODES.filter((n) => tracks.some((tr) => tr.node === n.id));
  const shown = all ? NODES : keyed;
  const nodes = shown.map((n, i) => ({ id: n.id, type: "pass", position: all ? { x: n.x, y: n.y } : { x: i * 240, y: 0 }, data: { node: n, t, tracks, sel, onSelect } }));
  const edges: Edge[] = all
    ? EDGES.map(([a, b]) => ({ id: `${a}-${b}`, source: a, target: b, animated: a === "output" }))
    : keyed.slice(1).map((n, i) => ({ id: `${keyed[i].id}-${n.id}`, source: keyed[i].id, target: n.id, style: { strokeDasharray: "4 4" } }));
  return (
    <div className="motion-graph absolute inset-0">
      <ReactFlow key={String(all)} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15, maxZoom: 1 }} nodesConnectable={false}
        proOptions={{ hideAttribution: true }} zoomOnScroll={false} panOnScroll minZoom={0.3}>
        <Background gap={20} size={1} color="var(--border)" />
      </ReactFlow>
      <div className="absolute bottom-2 left-2 flex items-center gap-2 text-micro text-muted-foreground">
        <button type="button" onClick={() => setAll((a) => !a)} className="rounded-md border border-border bg-bg px-2 py-0.5 hover:bg-hairline hover:text-text">
          {all ? "Keyed nodes only" : `Show all ${NODES.length} nodes`}
        </button>
        {!all && <span className="text-faint">{keyed.length} nodes with keys · dashed lines skip the rest</span>}
      </div>
    </div>
  );
}

// ---------- the timeline ----------

function TimelineBar({ t, playing, toggle, scrub, tab, setTab }: { t: number; playing: boolean; toggle: () => void; scrub: (t: number) => void; tab: DockTab; setTab: (t: DockTab) => void }) {
  return (
    <div className="flex h-9 flex-shrink-0 items-center gap-1 border-y border-border bg-surface px-2 text-label">
      <div className="mr-3 flex h-7 items-center rounded-md border border-border bg-bg p-0.5">
        {(["timeline", "graph", "log"] as const).map((v) => (
          <button key={v} type="button" onClick={() => setTab(v)} aria-pressed={tab === v}
            className={cn("flex h-full items-center rounded px-2.5 text-label capitalize transition-colors", tab === v ? "bg-surface font-medium text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
            {v}
          </button>
        ))}
      </div>
      <button type="button" aria-label="To the start" onClick={() => scrub(0)} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><SkipBack className="size-3.5" /></button>
      <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={toggle} className="btn-accent flex size-7 items-center justify-center rounded-md">{playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</button>
      <button type="button" aria-label="To the end" onClick={() => scrub(SHOT.duration)} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><SkipForward className="size-3.5" /></button>
      <span className="ml-2 font-mono text-label font-semibold tabular-nums">{timecode(t)}</span>
      <span className="ml-2 font-mono text-micro text-faint tabular-nums">{Math.round(t * SHOT.fps)} / {SHOT.duration * SHOT.fps}</span>
      <span className="flex-1" />
      <span className="flex items-center gap-1.5 text-micro text-muted-foreground"><Clapperboard className="size-3" />01 {SHOT.name}</span>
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

function KeyDiamond({ k, label, on, onDown }: { k: { t: number; v: number | string; ease: Ease }; label: string; on: boolean; onDown: () => void }) {
  return (
    <button type="button" aria-label={`${label} key at ${k.t} s`} title={`${k.t} s · ${k.v} · ${k.ease}`}
      onPointerDown={(e) => { e.stopPropagation(); onDown(); }}
      className={cn("absolute top-1/2 z-[1] -mt-[5px] -ml-[5px] size-2.5 rotate-45 border-[1.5px] border-bg", on ? "bg-accent" : "bg-yellow")}
      style={{ left: X(k.t) }} />
  );
}

function DopeSheet({ t, tracks, open, setOpen, sel, onSelect, scrub }: {
  t: number; tracks: Tracked[]; open: Record<GroupId, boolean>; setOpen: (f: (o: Record<GroupId, boolean>) => Record<GroupId, boolean>) => void;
  sel?: string; onSelect: (p: string) => void; scrub: (t: number) => void;
}) {
  const laneRef = useRef<HTMLDivElement>(null);
  const onLaneDown = useScrubber(laneRef, scrub);
  const groups = GROUPS.map((g) => ({ ...g, tracks: tracks.filter((tr) => (g.owners as readonly string[]).includes(tr.owner.id)) }));
  const toggle = (id: GroupId) => setOpen((o) => ({ ...o, [id]: !o[id] }));
  const height = (tr: Track) => (tr.keys[0].thumb ? "h-10" : "h-7");
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto bg-bg">
      <div className="w-[190px] flex-shrink-0 border-r border-border">
        <div className="h-7 border-b border-border" />
        {groups.map((g) => {
          const Icon = GROUP_ICON[g.id];
          return (
            <div key={g.id}>
              <button type="button" onClick={() => toggle(g.id)} aria-expanded={open[g.id]}
                className="flex h-8 w-full items-center gap-1.5 border-b border-hairline px-2 text-label font-medium text-text hover:bg-hairline">
                {open[g.id] ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
                <Icon className="size-3.5 text-muted-foreground" />{g.label}
                <span className="ml-auto font-mono text-micro font-normal text-faint">{g.tracks.length}</span>
              </button>
              {open[g.id] && g.tracks.map((tr) => (
                <button key={tr.path} type="button" onClick={() => onSelect(tr.path)}
                  className={cn("flex w-full items-center justify-between gap-2 pr-2.5 pl-8 text-label", height(tr), tr.path === sel ? "bg-accent-soft text-text" : "text-muted-foreground hover:bg-hairline hover:text-text")}>
                  <span className="truncate">{g.owners.length > 1 && <span className="text-faint">{tr.owner.label} · </span>}{tr.label}</span>
                  <span className={cn("font-mono text-[11px] tabular-nums", tr.path === sel ? "text-accent" : "text-faint")}>{fmt(valueAt(tr, t), 3)}{tr.unit && isNumeric(tr) ? ` ${tr.unit}` : ""}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <div ref={laneRef} onPointerDown={onLaneDown} className="relative min-w-[420px] flex-1 cursor-ew-resize select-none">
        <Ruler />
        {groups.map((g) => {
          // the group's summary row: one diamond per moment anything in it is keyed
          const times = [...new Set(g.tracks.flatMap((tr) => tr.keys.map((k) => k.t)))].sort((a, b) => a - b);
          return (
            <div key={g.id}>
              <div className="relative h-8 border-b border-hairline">
                {times.slice(0, -1).map((s, i) => <span key={s} className="absolute top-1/2 -mt-px h-0.5 bg-border2" style={{ left: X(s), width: `calc(${X(times[i + 1])} - ${X(s)})` }} />)}
                {times.map((s) => (
                  <KeyDiamond key={s} k={{ t: s, v: `${g.tracks.filter((tr) => tr.keys.some((k) => k.t === s)).length} keys`, ease: "smooth" }} label={g.label} on={false}
                    onDown={() => { setOpen((o) => ({ ...o, [g.id]: true })); scrub(s); }} />
                ))}
              </div>
              {open[g.id] && g.tracks.map((tr) => (
                <div key={tr.path} className={cn("relative border-b border-hairline", height(tr), tr.path === sel && "bg-accent-soft")}>
                  {tr.keys.map((k, i) => {
                    const next = tr.keys[i + 1];
                    const held = !isNumeric(tr) || k.ease === "hold";
                    return (
                      <span key={i}>
                        {next && <span className={cn("absolute top-1/2", held ? "border-t-2 border-dotted border-yellow/40" : "-mt-px h-0.5 bg-yellow/35")} style={{ left: X(k.t), width: `calc(${X(next.t)} - ${X(k.t)})` }} />}
                        {k.thumb && <img src={k.thumb} alt="" className="absolute top-1 ml-2.5 h-8 rounded-sm border border-border" style={{ left: X(k.t) }} />}
                        <KeyDiamond k={k} label={tr.label} on={tr.path === sel} onDown={() => { onSelect(tr.path); scrub(k.t); }} />
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          );
        })}
        <Playhead t={t} />
      </div>
    </div>
  );
}

// ---------- the curve editor ----------

function CurveEditor({ t, track, scrub, onKeyValue }: { t: number; track: Tracked; scrub: (t: number) => void; onKeyValue: (path: string, i: number, v: number) => void }) {
  const laneRef = useRef<HTMLDivElement>(null);
  const onLaneDown = useScrubber(laneRef, scrub);
  const svg = useRef<SVGSVGElement>(null);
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

/** Properties for the selected track: its value now, its keys and eases, the file behind a disclosure. */
export function TrackProperties({ shot }: { shot: Shot }) {
  return shot.track ? <Properties t={shot.t} track={shot.track} onClose={shot.clear} /> : null;
}

function Properties({ t, track, onClose }: { t: number; track: Tracked; onClose: () => void }) {
  const v = valueAt(track, t);
  const json = `"${track.path}": [\n${track.keys.map((k) => `  { "t": ${k.t}, "value": ${JSON.stringify(k.v)}, "ease": "${k.ease}" }`).join(",\n")}\n]`;
  return (
    <PanelFrame title="Properties" right={
      <button type="button" aria-label="Close" onClick={onClose} className="-mr-1 flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-hairline hover:text-text"><Close className="size-3.5" /></button>
    }>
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
      <div className="grid grid-cols-5 gap-1 px-3">
        {(Object.keys(EASES) as Ease[]).map((e) => (
          <span key={e} className={cn("flex flex-col items-center gap-0.5 rounded-md border py-1 text-[10px]", track.keys.some((k) => k.ease === e) ? "border-accent text-accent" : "border-border text-faint")}>
            <svg viewBox="0 0 36 22" className="h-5 w-9"><polyline points={EASE_ICON[e]} fill="none" stroke="currentColor" strokeWidth={1.5} /></svg>
            {e}
          </span>
        ))}
      </div>
      <details className="group mx-2 mt-3 mb-2 rounded-md border border-border">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2 py-1.5 text-micro text-muted-foreground hover:text-text">
          <ChevronRight className="size-3 flex-shrink-0 transition-transform group-open:rotate-90" /><span className="whitespace-nowrap">In the scene file</span>
        </summary>
        <pre className="border-t border-border p-2 font-mono text-[10.5px] leading-snug whitespace-pre-wrap text-muted-foreground">{json}</pre>
        <p className="border-t border-border px-2 py-1.5 text-micro text-faint">
          An agent would key it from the shell, e.g.{" "}
          <code className="font-mono text-muted-foreground">geumul set trailer {track.path}@{t.toFixed(2)}s={typeof v === "number" ? fmt(v) : JSON.stringify(v)}</code>
        </p>
      </details>
    </PanelFrame>
  );
}

