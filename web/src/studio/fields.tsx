// The properties panel's inputs. Each shows a value from the scene and its
// path in the file (hover it), previews while it moves, and writes on release:
// a slider when let go, a number on Enter or leaving the field or when a drag
// on it ends, a colour when the picker closes.

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { formatPath, type Path } from "@/scene/paths.ts";
import { cn } from "@/lib/utils";

export interface FieldIo {
  preview: (path: Path, value: unknown) => void;
  commit: (path: Path, value: unknown) => void;
}

export function Section({ title, path, children }: { title: string; path?: string; children: ReactNode }) {
  return (
    <section className="border-b border-border py-2 last:border-b-0">
      <h3 className="mb-1.5 flex items-baseline justify-between gap-2 px-3 text-micro font-medium tracking-wide text-muted-foreground uppercase">
        <span>{title}</span>
        {path && <span className="truncate font-mono normal-case tracking-normal text-faint">{path}</span>}
      </h3>
      <div className="flex flex-col gap-1 px-3">{children}</div>
    </section>
  );
}

function Row({ label, path, children }: { label: string; path: Path; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[5.5rem_1fr] items-center gap-2 text-label" title={formatPath(path)} data-path={formatPath(path)}>
      <span className="truncate text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5">{children}</span>
    </label>
  );
}

const inputClass =
  "h-6 min-w-0 flex-1 rounded-md border border-border bg-bg px-1.5 font-mono text-micro tabular text-text outline-none focus:border-accent " +
  // No spinner arrows: three to a row leaves no room for them, and arrow keys still step.
  "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

/** A number typed in; written on Enter or leaving the field. */
export function NumberField({
  label,
  path,
  value,
  io,
  step = 0.01,
  suffix,
  min,
  max,
}: {
  label: string;
  path: Path;
  value: number;
  io: FieldIo;
  step?: number;
  suffix?: string;
  min?: number;
  max?: number;
}) {
  return (
    <Row label={label} path={path}>
      <NumberInput path={path} value={value} io={io} step={step} min={min} max={max} />
      {suffix && <span className="text-micro text-faint">{suffix}</span>}
    </Row>
  );
}

/** How far the pointer moves for one step of a dragged number. */
export const PIXELS_PER_STEP = 2;
/** How far it moves before a press becomes a drag rather than a click. */
export const DRAG_THRESHOLD = 3;
/**
 * More than this in one event is a glitch, not a hand: Chrome sends the odd
 * huge jump while the pointer is locked (thousands of pixels, then back).
 */
const MAX_JUMP = 250;

/** Shift is coarse (10 steps), Alt fine (a tenth of one). */
const stepScale = (e: { shiftKey: boolean; altKey: boolean }) => (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);

/** A value snapped to the step it was dragged by, so a drag never shows float noise. */
function snap(n: number, step: number): number {
  const digits = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
  return Number((Math.round(n / step) * step).toFixed(digits));
}

/**
 * Drag left or right on a number to change it, Blender and Figma style: the
 * scene follows live, the pointer locks so the drag never runs out of screen,
 * Shift is coarse and Alt fine, Esc puts it back, and it's written once, when
 * let go, so the file (and anyone watching it) sees one change, not sixty. A
 * plain click still types.
 */
function useScrub({
  value,
  step,
  min,
  max,
  onMove,
  onDone,
  onClick,
}: {
  value: number;
  step: number;
  min?: number;
  max?: number;
  onMove: (n: number) => void;
  /** `n` is what to write, or null to put it back; `from` is the value when pressed (the field's own value has followed the preview since). */
  onDone: (n: number | null, from: number) => void;
  onClick: () => void;
}) {
  const drag = useRef<{ from: number; n: number; shown: number; x: number; moved: number; active: boolean; el: HTMLElement; id: number } | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  // The latest callbacks, for the window listeners a drag adds.
  const cb = useRef({ onMove, onDone, onClick });
  useEffect(() => {
    cb.current = { onMove, onDone, onClick };
  });

  const end = (n: number | null) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.el.releasePointerCapture?.(d.id);
    if (document.pointerLockElement === d.el) document.exitPointerLock?.();
    setScrubbing(false);
    if (d.active) cb.current.onDone(n, d.from);
  };

  useEffect(() => {
    if (!scrubbing) return;
    const d = drag.current;
    // Esc puts the value back. Caught before the keymap, so it doesn't also clear the selection.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(null);
    };
    // With the pointer locked the browser takes Esc itself, and lets go of the lock: that's the same Esc.
    const onLock = () => {
      if (d && document.pointerLockElement !== d.el && drag.current === d) end(null);
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerlockchange", onLock);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerlockchange", onLock);
    };
  }, [scrubbing]);

  return {
    scrubbing,
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      // Once it's being typed in, the pointer selects text as usual.
      if (e.button !== 0 || document.activeElement === e.currentTarget) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      drag.current = { from: value, n: value, shown: value, x: e.clientX, moved: 0, active: false, el: e.currentTarget, id: e.pointerId };
    },
    onPointerMove(e: ReactPointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d) return;
      const locked = document.pointerLockElement === d.el;
      let dx = locked ? e.movementX : e.clientX - d.x;
      d.x = e.clientX;
      if (Math.abs(dx) > MAX_JUMP) return;
      if (!d.active) {
        d.moved += dx;
        if (Math.abs(d.moved) < DRAG_THRESHOLD) return;
        d.active = true;
        dx = d.moved; // the drag counts from where it was pressed
        setScrubbing(true);
        try {
          void (d.el.requestPointerLock?.() as Promise<void> | undefined)?.catch?.(() => {});
        } catch {
          // no lock (an iframe that forbids it): the drag still works, to the edge of the screen
        }
      }
      const by = step * stepScale(e);
      let n = d.n + (dx / PIXELS_PER_STEP) * by;
      if (min !== undefined) n = Math.max(min, n);
      if (max !== undefined) n = Math.min(max, n);
      d.n = n;
      d.shown = snap(n, by);
      cb.current.onMove(d.shown);
    },
    onPointerUp() {
      const d = drag.current;
      if (!d) return;
      if (d.active) return end(d.shown);
      end(null);
      cb.current.onClick();
    },
    onPointerCancel() {
      end(null);
    },
  };
}

function NumberInput({
  path,
  value,
  io,
  step,
  min,
  max,
  toFile = (n: number) => n,
  label,
}: {
  path: Path;
  value: number;
  io: FieldIo;
  step: number;
  min?: number;
  max?: number;
  toFile?: (n: number) => unknown;
  label?: string;
}) {
  const shown = round(value);
  // What's being typed; while there's none the field follows the file.
  const [draft, setDraft] = useState<string | null>(null);
  // What a drag shows, until it's let go.
  const [dragged, setDragged] = useState<number | null>(null);
  const text = dragged !== null ? String(round(dragged)) : (draft ?? String(shown));
  const input = useRef<HTMLInputElement>(null);
  const scrub = useScrub({
    value: shown,
    step,
    min,
    max,
    onMove: (n) => {
      setDragged(n);
      io.preview(path, toFile(n));
    },
    onDone: (n, from) => {
      setDragged(null);
      if (n === null) io.preview(path, toFile(from));
      else if (round(n) !== from) io.commit(path, toFile(round(n)));
    },
    onClick: () => {
      input.current?.focus();
      input.current?.select();
    },
  });
  const write = () => {
    setDraft(null);
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n)) return;
    if (n !== shown) io.commit(path, toFile(n));
  };
  return (
    <input
      ref={input}
      type="number"
      aria-label={label ?? formatPath(path)}
      title="Drag to change: Shift for big steps, Alt for small, Esc to put it back"
      className={cn(inputClass, "cursor-ew-resize focus:cursor-text", scrub.scrubbing && "border-accent")}
      value={text}
      step={step}
      min={min}
      max={max}
      onPointerDown={scrub.onPointerDown}
      onPointerMove={scrub.onPointerMove}
      onPointerUp={scrub.onPointerUp}
      onPointerCancel={scrub.onPointerCancel}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={write}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          // Forget the draft first, so the blur writes nothing.
          setDraft(String(shown));
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** Three numbers in one row: a position, a rotation, a scale. */
export function Vec3Field({
  label,
  path,
  value,
  io,
  step = 0.01,
  suffix,
  toFile,
  unit,
}: {
  label: string;
  path: Path;
  value: [number, number, number];
  io: FieldIo;
  step?: number;
  suffix?: string;
  /** How one component is written back (a length keeps the file's unit). */
  toFile?: (n: number, i: number) => unknown;
  /**
   * A direction: only which way it points matters, so a component moves
   * freely while dragged or typed, and the whole vector is written back at
   * length 1. A vector of zeros isn't one, and isn't written.
   */
  unit?: boolean;
}) {
  const ioFor = (i: number): FieldIo =>
    unit
      ? {
          preview: io.preview,
          commit: (_p, v) => {
            const next = value.map((c, j) => (j === i ? Number(v) : c));
            const length = Math.hypot(...next);
            if (!Number.isFinite(length) || length === 0) return io.preview([...path, i], value[i]);
            io.commit(path, next.map((c) => round(c / length)));
          },
        }
      : io;
  return (
    <Row label={label} path={path}>
      {value.map((v, i) => (
        <NumberInput
          key={i}
          label={`${formatPath(path)}.${i}`}
          path={[...path, i]}
          value={v}
          io={ioFor(i)}
          step={step}
          toFile={toFile ? (n) => toFile(n, i) : undefined}
        />
      ))}
      {suffix && <span className="text-micro text-faint">{suffix}</span>}
    </Row>
  );
}

/** A bounded value: previews while dragging, writes when let go. */
export function SliderField({
  label,
  path,
  value,
  io,
  min,
  max,
  step = 0.01,
}: {
  label: string;
  path: Path;
  value: number;
  io: FieldIo;
  min: number;
  max: number;
  step?: number;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? value;
  const commit = () => {
    if (dragging !== null && dragging !== value) io.commit(path, dragging);
    setDragging(null);
  };
  return (
    <Row label={label} path={path}>
      <input
        type="range"
        aria-label={formatPath(path)}
        className="h-1 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
        min={min}
        max={max}
        step={step}
        value={shown}
        onChange={(e) => {
          const n = Number(e.target.value);
          setDragging(n);
          io.preview(path, n);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="w-10 text-right font-mono text-micro tabular text-muted-foreground">{round(shown)}</span>
    </Row>
  );
}

export function ColorField({ label, path, value, io }: { label: string; path: Path; value: string; io: FieldIo }) {
  const [live, setLive] = useState<string | null>(null);
  return (
    <Row label={label} path={path}>
      <input
        type="color"
        aria-label={formatPath(path)}
        className="h-6 w-8 cursor-pointer rounded border border-border bg-bg p-0.5"
        value={live ?? value}
        onInput={(e) => {
          const v = (e.target as HTMLInputElement).value;
          setLive(v);
          io.preview(path, v);
        }}
        // The picker's change fires when it closes: that's the release.
        onChange={(e) => {
          const v = e.target.value;
          setLive(null);
          if (v !== value) io.commit(path, v);
        }}
      />
      <span className="font-mono text-micro text-muted-foreground">{live ?? value}</span>
    </Row>
  );
}

export function ToggleField({ label, path, value, io }: { label: string; path: Path; value: boolean; io: FieldIo }) {
  return (
    <Row label={label} path={path}>
      <input
        type="checkbox"
        aria-label={formatPath(path)}
        className="size-3.5 cursor-pointer accent-[var(--accent)]"
        checked={value}
        onChange={(e) => io.commit(path, e.target.checked)}
      />
    </Row>
  );
}

export function SelectField({
  label,
  path,
  value,
  options,
  io,
}: {
  label: string;
  path: Path;
  value: string;
  options: { value: string; label: string }[];
  io: FieldIo;
}) {
  return (
    <Row label={label} path={path}>
      <select aria-label={formatPath(path)} className={cn(inputClass, "font-sans")} value={value} onChange={(e) => io.commit(path, e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

export function ReadOnlyField({ label, path, value }: { label: string; path: Path; value: string }) {
  return (
    <Row label={label} path={path}>
      <span className="truncate font-mono text-micro text-text">{value}</span>
    </Row>
  );
}

/** Enough digits to edit with, no float noise. */
export const round = (n: number) => Number(n.toFixed(4));
