// A scene's shots, in the studio: the outliner lists them, and opening one
// puts its timeline in the log's place and its camera in the viewport. It reads
// and writes the scene file's `shots` section (docs/shots.md), and plays it with
// the same sceneAt the CLI and a render use, so every frame agrees.
//
// Each gesture is one scene change, as `geumul shot … key` makes it: a key
// added, moved or deleted writes the track's whole key list; a track's last key
// deleted takes the track out; the length is its own field. The camera is keyed
// from the viewport (Key this view), where it's framed.

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Clapperboard, Diamond, Film, Flag, KeyRound, Loader2, Pause, Pencil, Play, Plus, SkipBack, SkipForward, Trash2, X as Close } from "lucide-react";
import { Link } from "react-router";
import { useKeyAction } from "@/components/keymap-provider";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { KbdChord } from "@/components/ui/kbd";
import { formatPath, getAt, parsePath, type Path } from "@/scene/paths.ts";
import { sceneAt } from "@/scene/shots.ts";
import type { Key, Scene, Shot } from "@/scene/types.ts";
import { isLengthUnit, LENGTH_UNITS } from "@/scene/units.ts";
import { KEYABLE, SHOT_NAME, SHOT_WORDS } from "@/scene/validate.ts";
import type { RenderedShot } from "@/lib/api";
import { cn } from "@/lib/utils";
import { isGroupKey } from "@/studio/groups";
import type { SelectKey } from "@/studio/scene-view";
import type { ShotCamera } from "@/studio/viewport";

/** A new shot's length, in seconds. */
const NEW_LENGTH = 5;
const SAME = 1e-6;

// ── reading a shot ──────────────────────────────────────────────────────────

/** The scene as the shot has it at t; the scene itself when it can't be played. */
export function shownAt(data: Scene, name: string | undefined, t: number): Scene {
  if (!name || !Object.hasOwn(data.shots, name)) return data;
  try {
    return sceneAt(data, name, t);
  } catch {
    return data;
  }
}

/** Where the shot's camera stands in a scene played to some moment: none until the camera has a place. */
export function shotCamera(scene: Scene): ShotCamera | null {
  const c = scene.camera;
  if (!c.at) return null;
  return { position: [...c.at], ...(c.target ? { target: [...c.target] } : {}), fov: c.fov };
}

/** "Camera · at", "chair · rotate", "key · intensity": a track's path, as its row says it. */
export function trackLabel(track: string): { owner: string; field: string } {
  let p: Path;
  try {
    p = parsePath(track);
  } catch {
    return { owner: track, field: "" };
  }
  const field = String(p.at(-1));
  const owner = p.length === 3 ? String(p[1]) : p[0] === "camera" ? "Camera" : p[0] === "look" ? "Look" : p[0] === "environment" ? "Environment" : String(p[0]);
  return { owner, field };
}

/** A value, short: 2.5, "0.4, 1.2, 3", #ff8800, on. */
export function shortValue(v: unknown): string {
  const n = (x: number) => String(Math.round(x * 100) / 100);
  if (typeof v === "number") return n(v);
  if (Array.isArray(v)) return v.map((x) => (typeof x === "number" ? n(x) : String(x))).join(", ");
  if (typeof v === "boolean") return v ? "on" : "off";
  return String(v);
}

/** A value read from the played scene (metres), as it goes into the file: lengths in the file's units. */
function forFile(field: string, value: unknown, units: string): unknown {
  const isLength = field === "at" || field === "target";
  const per = isLengthUnit(units) ? LENGTH_UNITS[units] : 1;
  const round = (x: number) => Math.round(x * 1e4) / 1e4;
  if (isLength && Array.isArray(value)) return value.map((x) => (typeof x === "number" ? round(x / per) : x));
  if (typeof value === "number") return round(value);
  if (Array.isArray(value)) return value.map((x) => (typeof x === "number" ? round(x) : x));
  return value;
}

/** A key list with one more key, or a key replaced where there's one at that time; in time order. */
export function withKey(keys: Key[], t: number, value: unknown): Key[] {
  return [...keys.filter((k) => Math.abs(k.t - t) > SAME), { t, value }].sort((a, b) => a.t - b.t);
}

/** The first free name: shot-1, shot-2… */
export function newShotName(shots: Record<string, Shot>): string {
  let i = 1;
  while (Object.hasOwn(shots, `shot-${i}`)) i++;
  return `shot-${i}`;
}

/** What a selection can key: its owner's fields, by their track paths. Groups key nothing. */
export function keyableOf(selected: SelectKey | undefined): { track: string; field: string }[] {
  if (!selected || isGroupKey(selected)) return [];
  if (selected === "camera") return [];
  const i = selected.indexOf(".");
  const kind = selected.slice(0, i) as "objects" | "lights";
  const name = selected.slice(i + 1);
  const fields: readonly string[] = KEYABLE[kind] ?? [];
  return fields.map((field) => ({ track: formatPath([kind, name, field]), field }));
}

// ── the clock ───────────────────────────────────────────────────────────────

export type ShotClock = ReturnType<typeof useShotClock>;

/** The playhead, and playing. K (Gaming) or Space (3D) plays; , . and ← → step a frame (lib/keymap.ts). */
export function useShotClock(name: string | undefined, shot: Shot | undefined) {
  const [at, setAt] = useState<{ name?: string; t: number }>({ name, t: 0 });
  const [playing, setPlaying] = useState(false);
  // a shot opened afresh starts at its beginning
  const t = at.name === name ? at.t : 0;
  const duration = shot?.duration ?? 0;
  const fps = shot?.fps ?? 24;
  const scrub = useCallback(
    (to: number) => {
      setPlaying(false);
      setAt({ name, t: Math.min(duration, Math.max(0, Math.round(to * fps) / fps)) });
    },
    [name, duration, fps],
  );
  const running = playing && !!shot;
  useEffect(() => {
    if (!running) return;
    let id = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      let ended = false;
      setAt((a) => {
        const next = (a.name === name ? a.t : 0) + dt;
        ended = next >= duration;
        return { name, t: Math.min(duration, next) };
      });
      if (ended) setPlaying(false);
      else id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [running, name, duration]);
  const toggle = useCallback(() => {
    if (!shot) return;
    // from the end, play starts again from the beginning
    if (!playing && t >= duration - SAME) setAt({ name, t: 0 });
    setPlaying((p) => !p);
  }, [shot, playing, t, duration, name]);
  useKeyAction("anim.play", toggle, { enabled: !!shot });
  useKeyAction("anim.stepForward", () => scrub(t + 1 / fps), { enabled: !!shot });
  useKeyAction("anim.stepBack", () => scrub(t - 1 / fps), { enabled: !!shot });
  return { t, playing, toggle, scrub, duration, fps };
}

// ── the outliner's section ──────────────────────────────────────────────────

/** Why a shot can't be called `name`, or nothing when it can: as the file's checks say. */
export function shotNameProblem(name: string, shots: Record<string, unknown>, was?: string): string | undefined {
  if (!SHOT_NAME.test(name)) return "Letters, digits, - and _, starting with a letter or digit";
  if (SHOT_WORDS.includes(name)) return `${name} is one of geumul shot's own words`;
  if (name !== was && Object.hasOwn(shots, name)) return `There's already a shot called ${name}`;
  return undefined;
}

/** The shots section, as the file has it, with `old` called `name`: in its place, so the file's order holds. */
export function renamedShots(raw: Record<string, unknown>, old: string, name: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k === old ? name : k, v]));
}

export function ShotsSection({ shots, open, onOpen, onNew, onRename, onDelete }: {
  shots: Record<string, Shot>;
  open?: string;
  onOpen: (name: string | undefined) => void;
  /** Without these (an older version), the list only opens shots. */
  onNew?: () => void;
  onRename?: (old: string, name: string) => void;
  onDelete?: (name: string) => void;
}) {
  const row = "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-label";
  const [renaming, setRenaming] = useState<string>();
  return (
    <div className="mt-3">
      <h3 className="mb-1 px-2 text-micro font-medium tracking-wide text-muted-foreground uppercase">Shots</h3>
      <ul aria-label="Shots" className="flex flex-col gap-px">
        {Object.entries(shots).map(([name, s]) => (
          <li key={name}>
            {renaming === name ? (
              <NameEdit initial={name} label={`Rename ${name}`} problem={(next) => shotNameProblem(next, shots, name)}
                onDone={(next) => { setRenaming(undefined); if (next && next !== name) onRename?.(name, next); }}
                icon={<Clapperboard className="size-3.5 flex-shrink-0 text-muted-foreground" />} />
            ) : !onRename || !onDelete ? (
              <button type="button" aria-pressed={open === name} onClick={() => onOpen(name)} className={cn(row, "hover:bg-surface", open === name && "bg-accent-soft text-text")}>
                <Clapperboard className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="font-mono text-micro text-faint">{s.duration} s</span>
              </button>
            ) : (
              <ContextMenu>
                <ContextMenuTrigger>
                  <button type="button" aria-pressed={open === name} onClick={() => onOpen(name)} onDoubleClick={() => setRenaming(name)}
                    className={cn(row, "hover:bg-surface", open === name && "bg-accent-soft text-text")}>
                    <Clapperboard className="size-3.5 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span className="font-mono text-micro text-faint">{s.duration} s</span>
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem icon={Pencil} onClick={() => setRenaming(name)}>Rename</ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem icon={Trash2} destructive onClick={() => onDelete(name)}>Delete shot</ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            )}
          </li>
        ))}
        {onNew && (
          <li>
            <button type="button" onClick={onNew} className={cn(row, "text-muted-foreground hover:bg-surface hover:text-text")}>
              <Plus className="size-3.5" />New shot
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

/**
 * A name typed in place: Enter or leaving the field takes it, Escape doesn't.
 * A name the file would refuse stays in the field, with why under it.
 * onDone gets undefined when nothing is taken.
 */
function NameEdit({ initial, label, problem, onDone, icon, className }: {
  initial: string; label: string; problem?: (name: string) => string | undefined; onDone: (name: string | undefined) => void; icon?: React.ReactNode; className?: string;
}) {
  const [text, setText] = useState(initial);
  const [why, setWhy] = useState<string>();
  const take = () => {
    const name = text.trim();
    if (!name || name === initial) return onDone(undefined);
    const bad = problem?.(name);
    if (bad) setWhy(bad);
    else onDone(name);
  };
  return (
    <div className={className}>
      <div className="flex h-7 items-center gap-2 rounded-md bg-hairline px-2 ring-1 ring-border">
        {icon}
        <input autoFocus value={text} aria-label={label} aria-invalid={!!why} spellCheck={false}
          onChange={(e) => { setText(e.target.value); setWhy(undefined); }} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") take(); if (e.key === "Escape") onDone(undefined); }}
          onBlur={() => (why ? onDone(undefined) : take())}
          className="min-w-0 flex-1 bg-transparent text-label text-text focus:outline-none" />
      </div>
      {why && <p role="alert" className="px-2 pt-0.5 text-micro text-red">{why}</p>}
    </div>
  );
}

// ── the viewport's camera bar ───────────────────────────────────────────────

/** Over the viewport while a shot is open: whose camera it is, and how to key a view or go back. */
export function ShotCameraBar({ name, free, hasCamera, onKeyView, onBack }: { name: string; free: boolean; hasCamera: boolean; onKeyView: () => void; onBack: () => void }) {
  const button = "flex h-6 items-center gap-1 rounded-md px-2 text-micro transition-colors";
  return (
    <div role="status" className="pointer-events-auto absolute top-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-bg/90 p-1 shadow-md backdrop-blur">
      {!hasCamera ? (
        <span className="px-1.5 text-micro text-muted-foreground">{name} has no camera keys yet</span>
      ) : free ? (
        <span className="px-1.5 text-micro font-medium text-yellow">Free view</span>
      ) : (
        <span className="flex items-center gap-1 px-1.5 text-micro text-muted-foreground"><Clapperboard className="size-3" />Shot camera · {name}</span>
      )}
      {(free || !hasCamera) && (
        <button type="button" onClick={onKeyView} className={cn(button, "btn-accent")}><KeyRound className="size-3" />Key this view</button>
      )}
      {free && hasCamera && (
        <button type="button" onClick={onBack} className={cn(button, "text-muted-foreground hover:bg-hairline hover:text-text")}>Back to shot camera</button>
      )}
    </div>
  );
}

type Marker = Shot["markers"][number];

/** A marker to name at t: the one already there (one per moment, as keys are), else a new one. */
function markerAt(shot: Shot, t: number): { index: number | null; t: number } {
  const i = shot.markers.findIndex((m) => Math.abs(m.t - t) < SAME);
  return i >= 0 ? { index: i, t: shot.markers[i].t } : { index: null, t };
}

// ── the dock ────────────────────────────────────────────────────────────────

export interface ShotDockProps {
  name: string;
  shot: Shot;
  clock: ShotClock;
  /** The scene as the shot has it at the playhead: the rows' values. */
  shown: Scene;
  /** The file's units, for keyed lengths. */
  units: string;
  /** What's selected in the scene: Key offers its fields. */
  selected?: SelectKey;
  /** A track's keys, in time order, written; null takes the track out. */
  onTrack: (track: string, keys: Key[] | null) => void;
  onDuration: (seconds: number) => void;
  /** The shot's markers, in time order, written. */
  onMarkers: (markers: Marker[]) => void;
  onClose: () => void;
  /** Renders the shot as a video and adds it as a version; with none, no Render button. */
  onRender?: ShotRender;
}

/** Renders the shot (a draft at half size, or full size), hearing of each frame: the version made, and a link to it. */
export type ShotRender = (draft: boolean, heard: (frame: number, of: number) => void) => Promise<RenderedShot & { to: string }>;

export function ShotDock({ name, shot, clock, shown, units, selected, onTrack, onDuration, onMarkers, onClose, onRender }: ShotDockProps) {
  // a marker being named: one that's there (its index), or a new one at t
  const [naming, setNaming] = useState<{ index: number | null; t: number }>();
  const [picked, setPicked] = useState<{ track: string; t: number }>();
  const tracks = Object.entries(shot.tracks);
  // a key that's gone (moved, deleted, or the shot changed) isn't picked
  const pick = picked && shot.tracks[picked.track]?.some((k) => Math.abs(k.t - picked.t) < SAME) ? picked : undefined;
  const deleteKey = () => {
    if (!pick) return;
    const left = shot.tracks[pick.track].filter((k) => Math.abs(k.t - pick.t) > SAME);
    onTrack(pick.track, left.length ? left : null);
    setPicked(undefined);
  };
  useKeyAction("anim.deleteKey", deleteKey, { enabled: !!pick });
  useKeyAction("selection.clear", () => setPicked(undefined), { enabled: !!pick });

  const keyField = (track: string, field: string) => {
    const value = forFile(field, getAt(shown, parsePath(track)), units);
    onTrack(track, withKey(shot.tracks[track] ?? [], clock.t, value));
    setPicked({ track, t: clock.t });
  };

  return (
    <section aria-label="Shot" className="@container flex min-h-0 flex-1 flex-col bg-bg">
      {/* one line at any width: the name shortens, and a narrow dock drops the frame count and two buttons' words */}
      <div className="flex h-9 min-w-0 flex-shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap border-y border-border bg-surface px-2 text-label [&>*:not(:first-child)]:flex-shrink-0">
        <span className="mr-2 flex min-w-12 items-center gap-1.5 text-label font-medium text-text" title={name}><Clapperboard className="size-3.5 flex-shrink-0 text-muted-foreground" /><span className="truncate">{name}</span></span>
        <button type="button" aria-label="To the start" onClick={() => clock.scrub(0)} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><SkipBack className="size-3.5" /></button>
        <Tooltip content={<span className="flex items-center gap-1.5">{clock.playing ? "Pause" : "Play"}<KbdChord size="xs" tone="muted" action="anim.play" /></span>}>
          <button type="button" aria-label={clock.playing ? "Pause" : "Play"} onClick={clock.toggle} className="btn-accent flex size-7 items-center justify-center rounded-md">{clock.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</button>
        </Tooltip>
        <button type="button" aria-label="To the end" onClick={() => clock.scrub(shot.duration)} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><SkipForward className="size-3.5" /></button>
        <span className="ml-2 font-mono text-label font-semibold tabular-nums" aria-label="Playhead">{clock.t.toFixed(2)} s</span>
        <span className="ml-1 hidden font-mono text-micro text-faint tabular-nums @2xl:inline">frame {Math.round(clock.t * shot.fps)} of {Math.round(shot.duration * shot.fps)}</span>
        <span className="flex-1" />
        {pick && (
          <button type="button" onClick={deleteKey} className="flex h-7 items-center gap-1 rounded-md px-2 text-micro text-muted-foreground hover:bg-hairline hover:text-text"><Trash2 className="size-3.5" />Delete key</button>
        )}
        <Tooltip content="Add a marker at the playhead (or double-click the ruler)">
          <button type="button" aria-label="Marker" onClick={() => setNaming(markerAt(shot, clock.t))} className="flex h-7 items-center gap-1 rounded-md px-2 text-micro text-text hover:bg-hairline"><Flag className="size-3.5" /><span className="hidden @2xl:inline">Marker</span></button>
        </Tooltip>
        <KeyMenu selected={selected} onKey={keyField} />
        <Length seconds={shot.duration} onChange={onDuration} />
        {onRender && <RenderMenu key={name} onRender={onRender} />}
        <Tooltip content="Close the shot">
          <button type="button" aria-label="Close the shot" onClick={onClose} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><Close className="size-3.5" /></button>
        </Tooltip>
      </div>
      <DopeSheet shot={shot} t={clock.t} shown={shown} picked={pick} onPick={setPicked} scrub={clock.scrub} onTrack={onTrack}
        onMarkers={onMarkers} naming={naming} onNaming={setNaming} />
      {tracks.length === 0 && (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 px-4 text-center text-label text-muted-foreground">
          <span>No keys yet.</span>
          <span className="text-micro text-faint">Frame a view and use Key this view, or select something and Key one of its fields.</span>
        </div>
      )}
    </section>
  );
}

/** Key: the selected thing's fields, each keyed at the playhead with the value it has there. */
type RenderState = { at: "idle" } | { at: "rendering"; frame: number; of: number } | { at: "done"; made: RenderedShot & { to: string } } | { at: "failed"; why: string };

/**
 * Render: the shot as an MP4, added as a version (`geumul render <scene> --shot <name> --video`).
 * A draft, at half size, unless Full size is picked. While it runs it says which frame it's on;
 * then the version, with a link to it.
 */
function RenderMenu({ onRender }: { onRender: ShotRender }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<RenderState>({ at: "idle" });
  const go = (draft: boolean) => {
    setOpen(false);
    setState({ at: "rendering", frame: 0, of: 0 });
    onRender(draft, (frame, of) => setState({ at: "rendering", frame, of })).then(
      (made) => setState({ at: "done", made }),
      (e: unknown) => setState({ at: "failed", why: e instanceof Error ? e.message : String(e) }),
    );
  };
  if (state.at === "rendering")
    return (
      <span role="status" aria-label={state.of ? `Rendering ${state.frame} of ${state.of}` : "Rendering…"} className="flex h-7 items-center gap-1 whitespace-nowrap px-1 font-mono text-micro text-muted-foreground tabular-nums">
        <Loader2 className="size-3.5 animate-spin" />
        {state.of ? (
          <>
            <span className="hidden @2xl:inline">Rendering {state.frame} of {state.of}</span>
            <span className="@2xl:hidden" aria-hidden>{state.frame}/{state.of}</span>
          </>
        ) : (
          <span className="hidden @2xl:inline">Rendering…</span>
        )}
      </span>
    );
  return (
    <>
      {state.at === "done" && (
        <Link to={state.made.to} aria-label={`Open v${state.made.v}`} className="flex h-7 items-center whitespace-nowrap rounded-md px-2 text-micro text-accent hover:bg-hairline" title={`${state.made.path}: ${state.made.note}`}>
          <span className="hidden @2xl:inline">Open&nbsp;</span>v{state.made.v}
        </Link>
      )}
      {state.at === "failed" && (
        <Tooltip content={state.why}>
          <span role="alert" className="max-w-56 truncate px-2 text-micro text-red">Couldn't render: {state.why}</span>
        </Tooltip>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger aria-label="Render" className="flex h-7 items-center gap-1 rounded-md px-2 text-micro text-text hover:bg-hairline data-[popup-open]:bg-hairline">
          <Film className="size-3.5" /><span className="hidden @2xl:inline">Render</span>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-52 p-1">
          <p className="px-2 py-1 text-micro text-faint">An MP4, added as a version</p>
          <button type="button" onClick={() => go(true)} className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-label text-text hover:bg-hairline">
            Draft<span className="text-micro text-faint">half size</span>
          </button>
          <button type="button" onClick={() => go(false)} className="flex w-full items-center rounded-md px-2 py-1 text-left text-label text-text hover:bg-hairline">
            Full size
          </button>
        </PopoverContent>
      </Popover>
    </>
  );
}

function KeyMenu({ selected, onKey }: { selected?: SelectKey; onKey: (track: string, field: string) => void }) {
  const [open, setOpen] = useState(false);
  const fields = keyableOf(selected);
  const why = !selected ? "Select an object or a light to key it" : fields.length === 0 ? (selected === "camera" ? "Key the camera with Key this view, over the viewport" : "A group can't be keyed; select one of its objects") : undefined;
  if (why)
    return (
      <Tooltip content={why}>
        <span><button type="button" disabled className="flex h-7 items-center gap-1 rounded-md px-2 text-micro text-faint"><Diamond className="size-3.5" />Key</button></span>
      </Tooltip>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className="flex h-7 items-center gap-1 rounded-md px-2 text-micro text-text hover:bg-hairline data-[popup-open]:bg-hairline">
        <Diamond className="size-3.5" />Key
      </PopoverTrigger>
      <PopoverContent align="end" className="w-44 p-1">
        <p className="px-2 py-1 text-micro text-faint">Key {selected!.slice(selected!.indexOf(".") + 1)} at the playhead</p>
        {fields.map((f) => (
          <button key={f.track} type="button" onClick={() => { setOpen(false); onKey(f.track, f.field); }}
            className="flex w-full items-center rounded-md px-2 py-1 text-left text-label text-text hover:bg-hairline">
            {f.field}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** The shot's length, in seconds: written when the field is left or Enter is pressed. */
function Length({ seconds, onChange }: { seconds: number; onChange: (s: number) => void }) {
  const [text, setText] = useState<string>();
  const done = () => {
    const n = Number(text);
    if (text !== undefined && Number.isFinite(n) && n > 0 && n <= 3600 && n !== seconds) onChange(n);
    setText(undefined);
  };
  return (
    <label className="ml-1 flex items-center gap-1 text-micro text-muted-foreground">
      <span className="hidden @2xl:inline">Length</span>
      <input aria-label="Length, seconds" inputMode="decimal" value={text ?? String(seconds)} onChange={(e) => setText(e.target.value)} onBlur={done}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setText(undefined); (e.target as HTMLInputElement).blur(); } }}
        className="h-6 w-12 rounded border border-border bg-bg px-1 text-right font-mono text-micro text-text tabular-nums outline-none focus:border-border2" />
      s
    </label>
  );
}

function DopeSheet({ shot, t, shown, picked, onPick, scrub, onTrack, onMarkers, naming, onNaming }: {
  shot: Shot; t: number; shown: Scene; picked?: { track: string; t: number };
  onPick: (p: { track: string; t: number } | undefined) => void; scrub: (t: number) => void; onTrack: (track: string, keys: Key[] | null) => void;
  onMarkers: (markers: Marker[]) => void; naming?: { index: number | null; t: number }; onNaming: (n: { index: number | null; t: number } | undefined) => void;
}) {
  const lanes = useRef<HTMLDivElement>(null);
  const X = (s: number) => `${(s / shot.duration) * 100}%`;
  const timeAt = (x: number) => {
    const r = lanes.current!.getBoundingClientRect();
    // a frame's moment, to four places: 5.1667, not 5.166666666666667 (still frame 124 at 24 fps)
    const frame = Math.round(((x - r.left) / r.width) * shot.duration * shot.fps);
    return Math.min(shot.duration, Math.max(0, Math.round((frame / shot.fps) * 1e4) / 1e4));
  };
  // a key being dragged: where it's shown until it's let go
  const [drag, setDrag] = useState<{ track: string; from: number; to: number }>();

  const onLanesDown = (e: ReactPointerEvent) => {
    onPick(undefined);
    scrub(timeAt(e.clientX));
    const move = (ev: PointerEvent) => scrub(timeAt(ev.clientX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onKeyDown = (e: ReactPointerEvent, track: string, k: Key) => {
    e.stopPropagation();
    onPick({ track, t: k.t });
    scrub(k.t);
    let to = k.t;
    const move = (ev: PointerEvent) => {
      to = timeAt(ev.clientX);
      setDrag({ track, from: k.t, to });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(undefined);
      const keys = shot.tracks[track];
      // onto another key's moment: it stays where it was
      if (Math.abs(to - k.t) < SAME || keys.some((o) => o !== k && Math.abs(o.t - to) < SAME)) return;
      onTrack(track, keys.map((o) => (o === k ? { t: to, value: o.value } : o)).sort((a, b) => a.t - b.t));
      onPick({ track, t: to });
      scrub(to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // a marker being dragged: where it's shown until it's let go
  const [markerDrag, setMarkerDrag] = useState<{ index: number; to: number }>();
  const writeMarkers = (list: Marker[]) => onMarkers([...list].sort((a, b) => a.t - b.t));
  const onMarkerDown = (e: ReactPointerEvent, index: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const m = shot.markers[index];
    scrub(m.t);
    let to = m.t;
    const move = (ev: PointerEvent) => {
      to = timeAt(ev.clientX);
      setMarkerDrag({ index, to });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setMarkerDrag(undefined);
      // onto another marker's moment: it stays where it was
      if (Math.abs(to - m.t) < SAME || shot.markers.some((o, j) => j !== index && Math.abs(o.t - to) < SAME)) return;
      writeMarkers(shot.markers.map((o, i) => (i === index ? { t: to, label: o.label } : o)));
      scrub(to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const named = (label: string | undefined) => {
    const n = naming;
    onNaming(undefined);
    if (!n || !label) return;
    writeMarkers(n.index === null ? [...shot.markers, { t: n.t, label }] : shot.markers.map((o, i) => (i === n.index ? { t: o.t, label } : o)));
  };

  const ticks = Math.min(Math.ceil(shot.duration), 120);
  const hasTracks = Object.keys(shot.tracks).length > 0;
  return (
    <div className={cn("flex min-h-0 overflow-y-auto bg-bg", hasTracks && "flex-1")}>
      <div className="w-[240px] flex-shrink-0 border-r border-border">
        <div className="h-7 border-b border-border" />
        {Object.keys(shot.tracks).map((track) => {
          const { owner, field } = trackLabel(track);
          let now: unknown;
          try {
            now = getAt(shown, parsePath(track));
          } catch {
            now = undefined;
          }
          return (
            <div key={track} className={cn("flex h-7 items-center justify-between gap-2 border-b border-hairline px-2.5 text-label", picked?.track === track ? "bg-accent-soft text-text" : "text-muted-foreground")}>
              <span className="flex-none whitespace-nowrap"><span className="text-faint">{owner} · </span>{field}</span>
              <span className="min-w-0 truncate font-mono text-[11px] text-faint tabular-nums" title={shortValue(now)}>{shortValue(now)}</span>
            </div>
          );
        })}
      </div>
      <div ref={lanes} onPointerDown={onLanesDown} className="relative min-w-[420px] flex-1 cursor-ew-resize select-none" data-testid="shot-lanes">
        <div className="relative h-7 border-b border-border" data-testid="shot-ruler" onDoubleClick={(e) => onNaming(markerAt(shot, timeAt(e.clientX)))}>
          {Array.from({ length: ticks + 1 }, (_, i) => i).filter((i) => i <= shot.duration).map((i) => (
            <span key={i} className="absolute top-0 h-7 border-l border-border2 pl-1 font-mono text-[10px] leading-4 text-faint" style={{ left: X(i) }}>{i}s</span>
          ))}
          {shot.markers.map((m, i) => (naming?.index === i ? null : (
            <ContextMenu key={`${i}-${m.t}-${m.label}`}>
              <ContextMenuTrigger>
                <button type="button" aria-label={`Marker ${m.label} at ${m.t} s`} title={`${m.label} · ${m.t} s: drag to move, double-click to rename`}
                  onPointerDown={(e) => onMarkerDown(e, i)} onDoubleClick={(e) => { e.stopPropagation(); onNaming({ index: i, t: m.t }); }}
                  // past two thirds of the way, the label sits before its moment, so the lane's end doesn't cut it
                  className={cn("absolute bottom-0 z-[2] flex cursor-grab items-center gap-1 rounded-sm bg-accent-soft px-1 text-[10px] leading-3.5 whitespace-nowrap text-accent hover:ring-1 hover:ring-accent",
                    (markerDrag?.index === i ? markerDrag.to : m.t) > (shot.duration * 2) / 3 ? "-translate-x-full flex-row-reverse" : "-translate-x-px")}
                  style={{ left: X(markerDrag?.index === i ? markerDrag.to : m.t) }}>
                  <Flag className="size-2.5" />{m.label}
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem icon={Pencil} onClick={() => onNaming({ index: i, t: m.t })}>Rename</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem icon={Trash2} destructive onClick={() => writeMarkers(shot.markers.filter((_, j) => j !== i))}>Delete marker</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          )))}
          {naming && (
            <div className="absolute bottom-0 z-[3] w-40" style={{ left: `min(${X(naming.t)}, calc(100% - 10rem))` }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <NameEdit initial={naming.index === null ? "" : shot.markers[naming.index]?.label ?? ""} label={naming.index === null ? `New marker at ${naming.t} s` : "Rename the marker"}
                onDone={named} icon={<Flag className="size-3 flex-shrink-0 text-accent" />} />
            </div>
          )}
        </div>
        {Object.entries(shot.tracks).map(([track, keys]) => {
          const { owner, field } = trackLabel(track);
          const at = (k: Key) => (drag && drag.track === track && Math.abs(drag.from - k.t) < SAME ? drag.to : k.t);
          const times = keys.map(at).sort((a, b) => a - b);
          return (
            <div key={track} className={cn("relative h-7 border-b border-hairline", picked?.track === track && "bg-accent-soft")}>
              {times.length > 1 && <span className="absolute top-1/2 -mt-px h-0.5 bg-yellow/35" style={{ left: X(times[0]), width: `calc(${X(times.at(-1)!)} - ${X(times[0])})` }} />}
              {keys.map((k) => {
                const on = picked?.track === track && Math.abs(picked.t - k.t) < SAME;
                return (
                  <button key={k.t} type="button" aria-label={`${owner} ${field} key at ${k.t} s`} aria-pressed={on} title={`${k.t} s · ${shortValue(k.value)}`}
                    onPointerDown={(e) => onKeyDown(e, track, k)}
                    className={cn("absolute top-1/2 z-[1] -mt-[5px] -ml-[5px] size-2.5 rotate-45 cursor-grab border-[1.5px] border-bg", on ? "bg-accent" : "bg-yellow")}
                    style={{ left: X(at(k)) }} />
                );
              })}
            </div>
          );
        })}
        <div className="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-red" style={{ left: X(t) }}>
          <span className="absolute -top-px -left-[5px] size-[11px] bg-red [clip-path:polygon(0_0,100%_0,50%_100%)]" />
        </div>
      </div>
    </div>
  );
}

/**
 * An edit made while a shot is open, to a field the shot keys: the track's keys
 * with this value at the playhead, in place of a change to the scene's own
 * value (which the shot would hide). Null when the shot doesn't key that field.
 * `value` is as the file has it; a part of a vector (objects.chair.at.1) keys
 * the whole field.
 */
export function keyedEdit(shot: Shot, shown: Scene, units: string, path: Path, value: unknown, t: number): { track: string; keys: Key[] } | null {
  for (const [track, keys] of Object.entries(shot.tracks)) {
    let tp: Path;
    try {
      tp = parsePath(track);
    } catch {
      continue;
    }
    if (path.length < tp.length || tp.some((seg, i) => seg !== path[i])) continue;
    const field = String(tp.at(-1));
    let whole = value;
    if (path.length > tp.length) {
      const now = forFile(field, getAt(shown, tp), units);
      if (!Array.isArray(now)) return null;
      whole = now.map((x, i) => (i === path[tp.length] ? value : x));
    }
    return { track, keys: withKey(keys, t, whole) };
  }
  return null;
}

/** The view's camera keyed at t, as the file has it: camera.at, camera.target and camera.fov. */
export function viewKeyed(rawTracks: Record<string, unknown> | undefined, view: { position: number[]; target: number[]; fov: number }, units: string, t: number): Record<string, unknown> {
  const tracks: Record<string, unknown> = { ...(rawTracks ?? {}) };
  const keysOf = (track: string) => (Array.isArray(tracks[track]) ? (tracks[track] as Key[]) : []);
  tracks["camera.at"] = withKey(keysOf("camera.at"), t, forFile("at", view.position, units));
  tracks["camera.target"] = withKey(keysOf("camera.target"), t, forFile("target", view.target, units));
  tracks["camera.fov"] = withKey(keysOf("camera.fov"), t, Math.round(view.fov * 100) / 100);
  return tracks;
}

export const newShot = (): Shot => ({ duration: NEW_LENGTH, fps: 24, markers: [], tracks: {} });
