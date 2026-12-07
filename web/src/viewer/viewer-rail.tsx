// The 3D toolbar: a rail down the left edge of the model or the scene (Julia's
// pick of three sketches, #61). Every button runs the keymap's own action, so
// it does exactly what its key does, and shows that key. The views, the look
// and the animation open to the side. It folds down to one round button;
// folded, it stays mounted, so a playing clip and the keys go on working.
//
// `Rail` is what the viewer and the studio share: the camera, the views and
// the look. Each adds its own sections: the viewer's measure, inspect and
// animation (`ViewerRail`), the studio's handles and threads.

import {
  ArrowDownToLine,
  ArrowUpToLine,
  Clapperboard,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  Contrast,
  Eye,
  Film,
  Focus,
  Footprints,
  Gauge,
  Grid3x3,
  Info,
  Maximize,
  Pause,
  Play,
  Repeat,
  Ruler,
  ScanEye,
  SlidersHorizontal,
  Video,
  type LucideIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useKeyAction, useKeymapVersion, useRunAction } from "@/components/keymap-provider";
import { keysOf } from "@/lib/keymap";
import { useStatsShown } from "@/viewer/stats-readout";
import { KbdChord } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { BACKDROPS, type Backdrop } from "@/viewer/backdrop";
import type { CameraRig } from "@/viewer/camera-rig";
import type { ModelView, ViewStyle } from "@/viewer/model-view";

export interface ViewerRailProps {
  view: () => ModelView | null;
  style: ViewStyle;
  styles: readonly { id: ViewStyle; label: string }[];
  setStyle: (s: ViewStyle) => void;
  measuring: boolean;
  /** Measuring is off while two versions are compared. */
  canMeasure: boolean;
  xray: boolean;
  backdrop: Backdrop;
  /** The model's clips, when it has any. `first` plays first (?clip=). */
  clips?: { name: string; duration: number }[];
  firstClip?: string;
  /** The Lighting button and its panel, under Look. */
  lighting?: ReactNode;
}

const BACKDROP_LABEL: Record<Backdrop, string> = { theme: "As the theme", light: "Light", dark: "Dark" };
const VIEWS = [
  { chord: "1", label: "Front", glyph: "F" },
  { chord: "2", label: "Right", glyph: "R" },
  { chord: "3", label: "Top", glyph: "T" },
  { chord: "4", label: "Iso", glyph: "3D" },
];
const SPEEDS = [0.25, 0.5, 1, 2];

const shell = "border border-border bg-bg/90 shadow-md backdrop-blur";
const on = "bg-accent-soft text-accent";

export interface RailProps {
  /** The toolbar's name: "Viewer", "Studio". */
  label: string;
  rig: () => CameraRig | null | undefined;
  /** What F frames: "Frame the model", "Frame the selection". */
  frame: string;
  /** The studio's: 0 looks through the scene's own camera. */
  sceneCamera?: boolean;
  look: {
    /** The viewer's shadings (Z), and its grid (G); the studio has neither. */
    styles?: readonly { id: ViewStyle; label: string }[];
    style?: ViewStyle;
    setStyle?: (s: ViewStyle) => void;
    grid?: () => boolean;
    xray: boolean;
    backdrop: Backdrop;
  };
  /** The page's own buttons under Look, in its section: the viewer's Lighting. */
  afterLook?: ReactNode;
  /** The page's own sections, after the camera, the views and the look. */
  children?: ReactNode;
}

type FlyoutName = "views" | "look" | "clip" | "lighting";
/** One flyout open at a time, the page's own included. */
const Flyouts = createContext<{ shown?: FlyoutName; setShown: (f?: FlyoutName) => void; redraw: () => void }>({ setShown: () => {}, redraw: () => {} });

/** Open and close a flyout of the rail's, closing whichever else was open. */
export function useFlyout(name: FlyoutName) {
  const { shown, setShown } = useContext(Flyouts);
  return { open: shown === name, setOpen: (o: boolean) => setShown(o ? name : undefined) };
}

/** Runs a keymap action from a button, then draws the rail again (the grid and the lens live in the 3D view, not in React). */
export function useRailAction() {
  const run = useRunAction();
  const { redraw } = useContext(Flyouts);
  return (id: string, chord?: string) => () => {
    run(id, chord);
    redraw();
  };
}

export function Rail({ label, rig, frame, sceneCamera, look, afterLook, children }: RailProps) {
  const [open, setOpen] = useState(true);
  const [shown, setShown] = useState<FlyoutName>();
  const run = useRunAction();
  useKeymapVersion();
  // the camera style's down and up: Q/E in 3D, C/Space in Gaming
  const [downKey, upKey] = keysOf("camera.rise");
  const [, setDrawn] = useState(0);
  const redraw = () => setDrawn((n) => n + 1);
  const act = (id: string, chord?: string) => () => {
    run(id, chord);
    redraw();
  };
  // P, or the button: the page draws the readout (viewer/stats-readout.tsx)
  const [stats, toggleStats] = useStatsShown();
  useKeyAction("look.stats", toggleStats);
  const views = flyoutOf(shown, setShown, "views");
  const looks = flyoutOf(shown, setShown, "look");
  const r = rig();

  return (
    <Flyouts.Provider value={{ shown, setShown, redraw }}>
      {!open && (
        <Tooltip content="Show the toolbar" side="right">
          <button type="button" aria-label="Show the toolbar" onClick={() => setOpen(true)}
            className={cn("absolute top-3 left-3 flex size-9 items-center justify-center rounded-full text-muted-foreground hover:text-text", shell)}>
            <SlidersHorizontal className="size-4" />
          </button>
        </Tooltip>
      )}
      <div role="toolbar" aria-label={label} aria-orientation="vertical" hidden={!open}
        className={cn("absolute top-3 left-3 z-10 flex flex-col items-center gap-0.5 rounded-xl p-1", shell, !open && "hidden")}>
        <button type="button" aria-label="Hide the toolbar" onClick={() => { setOpen(false); setShown(undefined); }}
          className="flex h-5 w-8 items-center justify-center text-faint hover:text-text">
          <ChevronUp className="size-3.5" />
        </button>

        <Section>
          <RailButton icon={Focus} label={frame} action="camera.frame" onClick={act("camera.frame")} />
          <RailButton icon={Maximize} label="Frame everything" action="camera.frameAll" onClick={act("camera.frameAll")} />
          {sceneCamera && <RailButton icon={Clapperboard} label="Look through the scene's camera" action="camera.scene" onClick={act("camera.scene")} />}
          <RailButton icon={Footprints} label="Walk" action="camera.walk" onClick={act("camera.walk")} />
          <RailButton icon={ArrowUpToLine} label="Up" chord={upKey} hint="Hold" onHold={(down) => r?.press("camera.rise", upKey, down)} />
          <RailButton icon={ArrowDownToLine} label="Down" chord={downKey} hint="Hold" onHold={(down) => r?.press("camera.rise", downKey, down)} />
        </Section>

        <Section>
          <Flyout {...views} button={(toggle, isOpen) => (
            <RailButton icon={Video} label="Views" chord="1" keyHint="1–5" pressed={isOpen} expanded={isOpen} onClick={toggle} />
          )}>
            <div className="grid grid-cols-5 gap-1 p-1">
              {VIEWS.map((v) => (
                <ViewButton key={v.chord} glyph={v.glyph} label={v.label} chord={v.chord} onClick={act("camera.view", v.chord)} />
              ))}
              <ViewButton glyph="▱" label="Flat" action="camera.ortho" pressed={!!r?.ortho} onClick={act("camera.ortho")} />
            </div>
          </Flyout>
          <Flyout {...looks} button={(toggle, isOpen) => (
            <RailButton icon={Eye} label="Look" action={look.styles ? "look.style" : undefined} pressed={isOpen || (look.style !== undefined && look.style !== "shaded") || look.xray} expanded={isOpen} onClick={toggle} />
          )}>
            <div className="flex w-56 flex-col py-1">
              {look.styles && look.setStyle && (
                <>
                  <MenuHeading action="look.style">Shading</MenuHeading>
                  {look.styles.map((s) => (
                    <MenuItem key={s.id} checked={look.style === s.id} onClick={() => look.setStyle!(s.id)}>{s.label}</MenuItem>
                  ))}
                  <MenuRule />
                </>
              )}
              <MenuItem icon={ScanEye} checked={look.xray} action="look.xray" onClick={act("look.xray")}>X-ray</MenuItem>
              {look.grid && <MenuItem icon={Grid3x3} checked={look.grid()} action="look.grid" onClick={act("look.grid")}>Grid</MenuItem>}
              <MenuRule />
              <MenuHeading action="look.background" icon={Contrast}>Background</MenuHeading>
              {BACKDROPS.map((b) => (
                <MenuItem key={b} checked={look.backdrop === b} onClick={() => {
                  // B steps through them in order: step until it's this one
                  for (let i = 0; i < BACKDROPS.length && BACKDROPS[(BACKDROPS.indexOf(look.backdrop) + i) % BACKDROPS.length] !== b; i++) run("look.background");
                }}>{BACKDROP_LABEL[b]}</MenuItem>
              ))}
            </div>
          </Flyout>
          {afterLook}
          <RailButton icon={Gauge} label="Stats" action="look.stats" pressed={stats} onClick={act("look.stats")} />
        </Section>

        {children}
      </div>
    </Flyouts.Provider>
  );
}

const flyoutOf = (shown: FlyoutName | undefined, setShown: (f?: FlyoutName) => void, name: FlyoutName) => ({
  open: shown === name,
  setOpen: (o: boolean) => setShown(o ? name : undefined),
});

/** The model viewer's rail: the shared one, with measure and inspect, and the animation when the model has any. */
export function ViewerRail(props: ViewerRailProps) {
  return (
    <Rail label="Viewer" rig={() => props.view()?.rig} frame="Frame the model"
      look={{ styles: props.styles, style: props.style, setStyle: props.setStyle, grid: () => !!props.view()?.gridShown, xray: props.xray, backdrop: props.backdrop }}
      afterLook={props.lighting}>
      <ViewerTools {...props} />
      {props.clips?.length ? <ClipSection clips={props.clips} first={props.firstClip} view={props.view} /> : null}
    </Rail>
  );
}

function ViewerTools({ measuring, canMeasure }: ViewerRailProps) {
  const act = useRailAction();
  return (
    <Section>
      <RailButton icon={Ruler} label="Measure" action="tool.measure" pressed={measuring} disabled={!canMeasure} onClick={act("tool.measure")} />
      <RailButton icon={Info} label="Inspect" action="panel.inspect" onClick={act("panel.inspect")} />
    </Section>
  );
}

// ---------- the animation: play on the rail, the rest to the side ----------

const secs = (s: number) => `${s.toFixed(2)} s`;

function ClipSection({ clips, first, view }: { clips: { name: string; duration: number }[]; first?: string; view: () => ModelView | null }) {
  const run = useRunAction();
  const flyout = useFlyout("clip");
  const [clip, setClip] = useState(clips.find((c) => c.name === first)?.name ?? clips[0].name);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(true);
  const [t, setT] = useState(0);
  const length = clips.find((c) => c.name === clip)?.duration ?? 1;
  const scrubbing = useRef(false);

  // one effect per setting: changing the speed mustn't restart the clip
  useEffect(() => {
    const m = view();
    if (!m) return;
    m.setClip(clip);
    m.onEnded = () => setPlaying(false);
  }, [view, clip]);
  useEffect(() => view()?.play(playing), [view, playing]);
  useEffect(() => {
    const m = view();
    if (m) m.speed = speed;
  }, [view, speed]);
  useEffect(() => view()?.setLoop(loop), [view, loop]);
  // the time readout follows the view, a frame at a time, while it's on show
  useEffect(() => {
    if (!flyout.open) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const m = view();
      if (m && !scrubbing.current) setT((old) => (Math.abs(old - m.clipTime) > 1 / 120 ? m.clipTime : old));
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [view, flyout.open]);
  // Space (3D) or K (Gaming) plays and pauses; , and . step a frame (a 30th of a second); J and L change the clip
  useKeyAction("anim.play", () => setPlaying((p) => !p));
  const step = (by: number) => {
    const m = view();
    if (!m) return;
    setPlaying(false);
    const x = Math.max(0, Math.min(length, m.clipTime + by));
    m.setTime(x);
    setT(x);
  };
  useKeyAction("anim.frameBack", () => step(-1 / 30));
  useKeyAction("anim.frameForward", () => step(1 / 30));
  const otherClip = (by: number) => {
    const i = clips.findIndex((c) => c.name === clip);
    setClip(clips[(i + by + clips.length) % clips.length].name);
    setPlaying(true);
  };
  useKeyAction("anim.clipPrev", () => otherClip(-1), { enabled: clips.length > 1 });
  useKeyAction("anim.clipNext", () => otherClip(1), { enabled: clips.length > 1 });

  return (
    <Section>
      <RailButton icon={playing ? Pause : Play} label={playing ? "Pause" : "Play"} action="anim.play" pressed={playing} onClick={() => run("anim.play")} />
      <Flyout {...flyout} button={(toggle, isOpen) => (
        <RailButton icon={Film} label={`Animation: ${clip}`} pressed={isOpen} expanded={isOpen} onClick={toggle} />
      )}>
        <div className="flex w-80 flex-col gap-2 p-2.5" data-clip-bar>
          <div className="flex items-center gap-1.5">
            <select aria-label="Clip" value={clip} onChange={(e) => { setClip(e.target.value); setPlaying(true); }}
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-bg px-1.5 text-label">
              {clips.map((c) => <option key={c.name} value={c.name}>{c.name} · {c.duration.toFixed(1)} s</option>)}
            </select>
            {clips.length > 1 && (
              <span className="flex gap-0.5">
                <KbdChord size="xs" action="anim.clipPrev" />
                <KbdChord size="xs" action="anim.clipNext" />
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <SmallButton label="Previous frame" action="anim.frameBack" onClick={() => run("anim.frameBack")}><ChevronsLeft className="size-3.5" /></SmallButton>
            <SmallButton label={playing ? "Pause" : "Play"} action="anim.play" onClick={() => run("anim.play")}>{playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</SmallButton>
            <SmallButton label="Next frame" action="anim.frameForward" onClick={() => run("anim.frameForward")}><ChevronsRight className="size-3.5" /></SmallButton>
            <input type="range" aria-label="Scrub" min={0} max={length} step={1 / 240} value={Math.min(t, length)} className="min-w-0 flex-1 accent-[var(--accent)]"
              onPointerDown={() => { scrubbing.current = true; setPlaying(false); }}
              onPointerUp={() => { scrubbing.current = false; }}
              onChange={(e) => { const x = Number(e.target.value); setT(x); view()?.setTime(x); }} />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="flex-1 font-mono text-micro text-muted-foreground tabular-nums">{secs(Math.min(t, length))} / {secs(length)}</span>
            <div className="flex h-7 items-center rounded-md border border-border bg-bg p-0.5" role="group" aria-label="Speed">
              {SPEEDS.map((s) => (
                <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)}
                  className={cn("h-full rounded px-1.5 font-mono text-[11px]", speed === s ? "bg-surface text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
                  {s}×
                </button>
              ))}
            </div>
            <button type="button" aria-label="Loop" aria-pressed={loop} title={loop ? "Looping" : "Plays once"} onClick={() => setLoop((l) => !l)}
              className={cn("flex size-7 items-center justify-center rounded-md border", loop ? "border-accent bg-accent-soft text-accent" : "border-border bg-bg text-muted-foreground")}>
              <Repeat className="size-3.5" />
            </button>
          </div>
        </div>
      </Flyout>
    </Section>
  );
}

// ---------- parts ----------

export function Section({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-center gap-0.5 border-t border-border pt-1">{children}</div>;
}

/** The key a button answers to: an action's own, or one of its keys (`chord`), or words for several (`keyHint`). */
function Key({ action, chord, keyHint, className }: { action?: string; chord?: string; keyHint?: string; className?: string }) {
  if (keyHint) return <kbd className={className}>{keyHint}</kbd>;
  return <KbdChord size="xs" action={chord ? undefined : action} chord={chord} className={className} />;
}

/**
 * A button of the rail's, with its key in the corner and in the tooltip. `onHold` makes it one to hold down, as its key
 * is (Up, Down): it hears the press and the let-go, from the pointer or from Space and Enter.
 */
export function RailButton({ icon: I, label, action, chord, keyHint, hint, corner = true, mark, pressed, expanded, disabled, onClick, onHold }: {
  icon: LucideIcon; label: string; action?: string; chord?: string; keyHint?: string; hint?: string;
  /** A small dot in its corner: something here isn't as it starts (the model's own lighting). */
  mark?: boolean;
  /** The key in the corner too; a chord with a modifier (Ctrl+/) is too wide for it, and stays in the tooltip. */
  corner?: boolean;
  pressed?: boolean; expanded?: boolean; disabled?: boolean;
  onClick?: () => void; onHold?: (down: boolean) => void;
}) {
  const hasKey = !!(action || chord || keyHint);
  const holding = useRef(false);
  const hold = (down: boolean) => {
    if (!onHold || holding.current === down) return;
    holding.current = down;
    onHold(down);
  };
  // let go if it goes away held
  const latest = useRef(onHold);
  useEffect(() => {
    latest.current = onHold;
  });
  useEffect(() => () => {
    if (holding.current) latest.current?.(false);
  }, []);
  const holdProps = onHold && {
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      hold(true);
    },
    onPointerUp: () => hold(false),
    onPointerCancel: () => hold(false),
    onLostPointerCapture: () => hold(false),
    onBlur: () => hold(false),
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        hold(true);
      }
    },
    onKeyUp: (e: ReactKeyboardEvent) => {
      if (e.key === " " || e.key === "Enter") hold(false);
    },
  };
  return (
    <Tooltip content={<span className="flex items-center gap-2">{label}{hint && <span className="text-muted-foreground">{hint}</span>}{hasKey && <Key action={action} chord={chord} keyHint={keyHint} className={keyHint ? "font-mono text-micro text-muted-foreground" : undefined} />}</span>} side="right">
      <button type="button" aria-label={label} aria-pressed={expanded === undefined ? pressed : undefined} aria-expanded={expanded} disabled={disabled} onClick={onClick} {...holdProps}
        className={cn("relative flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface hover:text-text disabled:opacity-40", pressed && on)}>
        <I className="size-4" />
        {mark && <span data-mark className="absolute top-1 right-1 size-1.5 rounded-full bg-accent ring-2 ring-bg" />}
        {hasKey && !keyHint && corner && <Key action={action} chord={chord} className="absolute right-0 bottom-0 h-3 min-w-3 border-0 bg-transparent px-0.5 text-[8px] text-faint" />}
      </button>
    </Tooltip>
  );
}

function ViewButton({ glyph, label, action, chord, pressed, onClick }: { glyph: string; label: string; action?: string; chord?: string; pressed?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick}
      className={cn("flex w-12 flex-col items-center gap-1 rounded-md py-1.5 text-micro text-muted-foreground hover:bg-surface hover:text-text", pressed && on)}>
      <span className="font-mono text-[11px] leading-none font-semibold">{glyph}</span>
      <span>{label}</span>
      <Key action={action ?? "camera.view"} chord={chord} />
    </button>
  );
}

function MenuHeading({ action, icon: I, children }: { action?: string; icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-2.5 pt-1 pb-0.5 text-micro font-medium text-faint">
      {I && <I className="size-3" />}
      <span className="flex-1">{children}</span>
      {action && <KbdChord size="xs" action={action} />}
    </div>
  );
}

function MenuItem({ checked, action, icon: I, onClick, children }: { checked?: boolean; action?: string; icon?: LucideIcon; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={!!checked} onClick={onClick}
      className={cn("flex items-center gap-2.5 px-2.5 py-1.5 text-left text-label text-text hover:bg-surface", checked && "text-accent")}>
      <span className={cn("size-1.5 flex-shrink-0 rounded-full", checked ? "bg-accent" : "bg-transparent")} />
      {I && <I className="size-3.5 text-muted-foreground" />}
      <span className="flex-1">{children}</span>
      {action && <KbdChord size="xs" action={action} />}
    </button>
  );
}

const MenuRule = () => <div className="my-1 border-t border-border" />;

function SmallButton({ label, action, onClick, children }: { label: string; action: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip content={<span className="flex items-center gap-2">{label}<KbdChord size="xs" action={action} /></span>} side="top">
      <button type="button" aria-label={label} onClick={onClick} className="flex size-7 items-center justify-center rounded-md border border-border bg-bg hover:bg-hairline">
        {children}
      </button>
    </Tooltip>
  );
}

/** Opens to the right of its button on a click; a click elsewhere or Esc closes it. */
export function Flyout({ open, setOpen, button, children }: { open: boolean; setOpen: (o: boolean) => void; button: (toggle: () => void, open: boolean) => ReactNode; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!el.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open, setOpen]);
  return (
    <div ref={el} className="relative">
      {button(() => setOpen(!open), open)}
      {open && <div role="menu" className={cn("absolute top-0 left-full z-20 ml-2 w-max rounded-lg", shell)}>{children}</div>}
    </div>
  );
}
