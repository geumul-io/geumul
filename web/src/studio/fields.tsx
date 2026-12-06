// The properties panel's inputs. Each shows a value from the scene and its
// path in the file (hover it), previews while it moves, and writes on release:
// a slider when let go, a number on Enter or leaving the field, a colour when
// the picker closes.

import { useState, type ReactNode } from "react";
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
  const text = draft ?? String(shown);
  const write = () => {
    setDraft(null);
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n)) return;
    if (n !== shown) io.commit(path, toFile(n));
  };
  return (
    <input
      type="number"
      aria-label={label ?? formatPath(path)}
      className={inputClass}
      value={text}
      step={step}
      min={min}
      max={max}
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
}: {
  label: string;
  path: Path;
  value: [number, number, number];
  io: FieldIo;
  step?: number;
  suffix?: string;
  /** How one component is written back (a length keeps the file's unit). */
  toFile?: (n: number, i: number) => unknown;
}) {
  return (
    <Row label={label} path={path}>
      {value.map((v, i) => (
        <NumberInput
          key={i}
          label={`${formatPath(path)}.${i}`}
          path={[...path, i]}
          value={v}
          io={io}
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
