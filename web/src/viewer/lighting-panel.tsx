// The viewer rail's Lighting: how a model on its own is lit, changed where you
// look at it (@design's drawing, the lighting task's part b). Every change shows
// at once and is saved to the model after a short pause, as its own lighting
// (.geumul/lighting/<asset id>.json, geumul-cli's assets/lighting.py), which its
// thumbnail and `geumul render` use too. Reset to default deletes it.

import { ChevronDown, ChevronRight, RotateCcw, Sun, SunDim } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DEFAULT_LIGHTING_RAW, readLighting, type Lighting, type LightingRaw } from "@/scene/light-rig";
import type { Light } from "@/scene/types";
import { Flyout, RailButton, useFlyout } from "@/viewer/viewer-rail";

/** Saves this long after the last change. */
export const SAVE_AFTER_MS = 600;
/** "Saved to this model a moment ago" for this long. */
const MOMENT_MS = 60_000;

/** The built-in environments, as the dropdown names them. */
export const ENVIRONMENTS: { id: string; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "overcast", label: "Overcast" },
  { id: "sunset", label: "Sunset" },
  { id: "warehouse", label: "Warehouse" },
  { id: "none", label: "None" },
];

type Saving = { kind: "idle" } | { kind: "saved" } | { kind: "failed"; why: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** `raw` with the value at `path` set; a copy. */
export function setIn(raw: LightingRaw, path: string[], value: unknown): LightingRaw {
  const out = clone(raw) as Record<string, unknown>;
  let at = out;
  for (const p of path.slice(0, -1)) {
    const next = at[p];
    at = at[p] = next && typeof next === "object" && !Array.isArray(next) ? (next as Record<string, unknown>) : {};
  }
  at[path[path.length - 1]] = value;
  return out as LightingRaw;
}

/**
 * A model's lighting as the page shows it, and changing it: `raw` is its own
 * (null for the default), with what you changed on top until the server's
 * row says otherwise. Changes are saved SAVE_AFTER_MS after the last one.
 */
export function useLightingEdits(slug: string, id: string, saved: LightingRaw | undefined) {
  const [edit, setEdit] = useState<{ raw: LightingRaw | null; base: string }>();
  const [saving, setSaving] = useState<Saving>({ kind: "idle" });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const moment = useRef<ReturnType<typeof setTimeout>>(undefined);
  const waiting = useRef<LightingRaw | null | undefined>(undefined);
  const server = JSON.stringify(saved ?? null);
  // what you changed, until someone else changes it (the CLI, another page): theirs shows then
  const raw = edit && (server === edit.base || same(saved, edit.raw)) ? edit.raw : (saved ?? null);

  const send = (lighting: LightingRaw | null) => {
    waiting.current = undefined;
    return fetch(`/api/projects/${encodeURIComponent(slug)}/assets/lighting`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ asset: id, lighting }),
    }).then(
      async (res) => {
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `the server answered ${res.status}`);
        setSaving({ kind: "saved" });
        clearTimeout(moment.current);
        moment.current = setTimeout(() => setSaving((s) => (s.kind === "saved" ? { kind: "idle" } : s)), MOMENT_MS);
      },
      (e: Error) => setSaving({ kind: "failed", why: e.message }),
    ).catch((e: Error) => setSaving({ kind: "failed", why: e.message }));
  };
  const change = (next: LightingRaw | null, now = false) => {
    setEdit({ raw: next, base: server });
    clearTimeout(timer.current);
    waiting.current = next;
    if (now) void send(next);
    else timer.current = setTimeout(() => void send(next), SAVE_AFTER_MS);
  };
  // leaving with a change not yet saved: save it now
  const latest = useRef(send);
  useEffect(() => {
    latest.current = send;
  });
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(moment.current);
      if (waiting.current !== undefined) void latest.current(waiting.current);
    },
    [],
  );

  return { raw, own: raw !== null, saving, set: (next: LightingRaw) => change(next), reset: () => change(null, true) };
}

/** The rail's Lighting button and its panel. */
export function LightingFlyout({ raw, own, saving, set, reset, environments }: ReturnType<typeof useLightingEdits> & {
  /** The project's own .hdr and .exr assets, by path. */
  environments: string[];
}) {
  const flyout = useFlyout("lighting");
  const label = own ? "Lighting: this model's own" : "Lighting";
  return (
    <Flyout {...flyout} button={(toggle, isOpen) => (
      <RailButton icon={Sun} label={label} pressed={isOpen} expanded={isOpen} mark={own} onClick={toggle} />
    )}>
      <LightingPanel raw={raw} own={own} saving={saving} set={set} reset={reset} environments={environments} />
    </Flyout>
  );
}

export function LightingPanel({ raw, own, saving, set, reset, environments }: {
  raw: LightingRaw | null; own: boolean; saving: Saving;
  set: (next: LightingRaw) => void; reset: () => void; environments: string[];
}) {
  // a file that doesn't read is lit by the default, and changes start from it
  const read = raw ? readLighting(raw) : null;
  const base: LightingRaw = read && "lighting" in read ? raw! : DEFAULT_LIGHTING_RAW;
  const shown: Lighting = (() => {
    const r = readLighting(base);
    if ("error" in r) throw new Error(r.error);
    return r.lighting;
  })();
  const change = (path: string[], value: unknown) => set(setIn(base, path, value));
  const [opened, setOpened] = useState<string>();
  const env = shown.environment;
  const known = ENVIRONMENTS.some((e) => e.id === env.hdri) || environments.includes(env.hdri);

  return (
    <div className="w-80 pb-1" data-lighting-panel>
      <div className="flex items-center gap-2 px-3 py-2">
        <Sun className="size-3.5 text-muted-foreground" />
        <span className="text-label font-medium text-text">Lighting</span>
        <span className={cn("rounded px-1.5 py-0.5 text-[11px]", own ? "bg-accent-soft text-accent" : "bg-hairline text-muted-foreground")}>{own ? "This model's own" : "Default"}</span>
        {own && (
          <button type="button" onClick={reset} className="ml-auto flex items-center gap-1 text-micro text-muted-foreground hover:text-text">
            <RotateCcw className="size-3" />Reset to default
          </button>
        )}
      </div>

      <Group title="Environment">
        <div className="px-3 py-1">
          <select aria-label="Environment" value={env.hdri} onChange={(e) => change(["environment", "hdri"], e.target.value)}
            className="h-7 w-full rounded-md border border-border bg-bg px-1.5 text-label text-text">
            {ENVIRONMENTS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
            {(environments.length > 0 || !known) && (
              <optgroup label="This project">
                {[...environments, ...(known ? [] : [env.hdri])].map((p) => <option key={p} value={p}>{p}</option>)}
              </optgroup>
            )}
          </select>
        </div>
        <Slider label="Strength" value={env.intensity} min={0} max={3} step={0.05} onChange={(v) => change(["environment", "intensity"], v)} />
        <Slider label="Turn" value={env.rotate} min={0} max={360} step={1} unit="°" onChange={(v) => change(["environment", "rotate"], v)} />
      </Group>

      <Group title="Lights">
        {Object.entries(shown.lights).map(([name, light]) => (
          <LightRow key={name} name={name} light={light} open={opened === name} toggle={() => setOpened((o) => (o === name ? undefined : name))}
            change={(field, v) => change(["lights", name, field], v)} />
        ))}
        {Object.keys(shown.lights).length === 0 && <p className="px-3 py-1 text-micro text-faint">No lights yet</p>}
      </Group>

      <Group title="Camera">
        <Slider label="Exposure" value={shown.look.exposure} min={-3} max={3} step={0.1} signed onChange={(v) => change(["look", "exposure"], v)} />
      </Group>

      <p className={cn("px-3 pt-1 text-micro", saving.kind === "failed" ? "text-red" : "text-faint")} aria-live="polite" data-lighting-saved={saving.kind}>
        {saving.kind === "saved" ? "Saved to this model a moment ago" : saving.kind === "failed" ? `Couldn't save: ${saving.why}` : "Changes save to this model"}
      </p>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-border py-1.5" role="group" aria-label={title}>
      <div className="px-3 pb-0.5 text-micro font-medium text-faint">{title}</div>
      {children}
    </div>
  );
}

const STRENGTH_MAX: Record<Light["type"], number> = { directional: 20, point: 200, spot: 200 };

function LightRow({ name, light, open, toggle, change }: {
  name: string; light: Light; open: boolean; toggle: () => void; change: (field: string, value: unknown) => void;
}) {
  return (
    <div className={cn(open && "bg-surface/60 pb-1")} data-light={name}>
      <div className="flex items-center gap-2 px-3 py-1">
        <button type="button" aria-expanded={open} onClick={toggle} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          {open ? <ChevronDown className="size-3 text-faint" /> : <ChevronRight className="size-3 text-faint" />}
          <span className="size-3 flex-shrink-0 rounded-full border border-border" style={{ background: light.color }} />
          <span className="text-label text-text">{name}</span>
          <span className="text-micro text-faint">{light.type}</span>
          <span className="ml-auto font-mono text-micro text-muted-foreground tabular-nums">{number(light.intensity)}</span>
        </button>
        <button type="button" aria-label={`${name}: casts a shadow`} aria-pressed={light.shadow} title="Casts a shadow" onClick={() => change("shadow", !light.shadow)}
          className={cn("grid size-5 place-items-center rounded", light.shadow ? "bg-accent-soft text-accent" : "text-faint hover:text-text")}>
          <SunDim className="size-3.5" />
        </button>
      </div>
      {open && (
        <>
          <Slider label="Strength" value={light.intensity} min={0} max={STRENGTH_MAX[light.type]} step={light.type === "directional" ? 0.1 : 1} onChange={(v) => change("intensity", v)} />
          {light.type === "directional" && <DirectionDial direction={light.direction} onChange={(d) => change("direction", d)} />}
          <div className="grid grid-cols-[4.5rem_1fr] items-center gap-2 px-3 py-1">
            <span className="text-micro text-muted-foreground">Color</span>
            <label className="flex items-center gap-2">
              <input type="color" aria-label={`${name}: color`} value={light.color} onChange={(e) => change("color", e.target.value)}
                className="size-4 cursor-pointer rounded border border-border bg-transparent p-0 [&::-webkit-color-swatch]:rounded-[3px] [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0" />
              <span className="font-mono text-micro text-text">{light.color}</span>
            </label>
          </div>
          <label className="flex items-center gap-2 px-3 py-1 text-micro text-muted-foreground">
            <input type="checkbox" checked={light.shadow} onChange={(e) => change("shadow", e.target.checked)} className="size-3.5 accent-[var(--accent)]" />
            Casts a shadow
          </label>
        </>
      )}
    </div>
  );
}

const number = (v: number, signed = false) => {
  const t = String(Math.round(v * 100) / 100);
  return signed && v > 0 ? `+${t}` : t;
};

/** A label, a slider and its number, which can be typed into (past the slider's ends, too). */
function Slider({ label, value, min, max, step, unit, signed, onChange }: {
  label: string; value: number; min: number; max: number; step: number; unit?: string; signed?: boolean; onChange: (v: number) => void;
}) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr_3.25rem] items-center gap-2 px-3 py-1">
      <span className="text-micro text-muted-foreground">{label}</span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))}
        onChange={(e) => onChange(Number(e.target.value))} className="h-1 min-w-0 accent-[var(--accent)]" />
      <NumberBox key={value} label={label} value={value} unit={unit} signed={signed} min={min < 0 ? undefined : 0} onCommit={onChange} />
    </div>
  );
}

/** A number box: what's typed is used on Enter or on leaving it, if it's a number; Esc puts the old one back. */
function NumberBox({ label, value, unit, signed, min, onCommit }: { label: string; value: number; unit?: string; signed?: boolean; min?: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(number(value, signed));
  const commit = () => {
    const v = Number(text.replace(/^\+/, ""));
    if (text.trim() !== "" && Number.isFinite(v) && (min === undefined || v >= min) && v !== value) onCommit(v);
    else setText(number(value, signed));
  };
  return (
    <span className="flex items-center rounded border border-border bg-surface px-1 py-0.5">
      <input aria-label={`${label}: number`} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setText(number(value, signed));
        }}
        className="w-full min-w-0 bg-transparent text-right font-mono text-micro text-text tabular-nums outline-none" />
      {unit && <span className="font-mono text-micro text-faint">{unit}</span>}
    </span>
  );
}

// ---------- direction ----------

const DEG = Math.PI / 180;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Where a directional light comes from, as a bearing seen from above (0° is the front, clockwise) and a height (0°
 * level, 90° straight down). A light's `direction` is the way it travels, so it comes from the other way.
 */
export function bearingOf(direction: readonly [number, number, number]): { bearing: number; up: number } {
  const [x, y, z] = direction.map((v) => -v);
  const len = Math.hypot(x, y, z) || 1;
  const up = Math.asin(Math.max(-1, Math.min(1, y / len))) / DEG;
  const bearing = (Math.atan2(x, z) / DEG + 360) % 360;
  return { bearing: Math.round(bearing), up: Math.round(up) };
}

/** The `direction` of a light from that bearing and height. */
export function directionOf(bearing: number, up: number): [number, number, number] {
  const b = bearing * DEG;
  const e = up * DEG;
  return [round3(-Math.cos(e) * Math.sin(b)), round3(-Math.sin(e)), round3(-Math.cos(e) * Math.cos(b))];
}

/** The dial: from above, the front at the bottom. Drag the dot round for the bearing; nearer the middle is higher. */
function DirectionDial({ direction, onChange }: { direction: [number, number, number]; onChange: (d: [number, number, number]) => void }) {
  const { bearing, up } = bearingOf(direction);
  const r = (1 - Math.max(0, up) / 90) * 0.42;
  const dot = { left: `${50 + Math.sin(bearing * DEG) * r * 100}%`, top: `${50 + Math.cos(bearing * DEG) * r * 100}%` };
  const dragging = useRef(false);
  const at = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - box.left) / box.width - 0.5;
    const dy = (e.clientY - box.top) / box.height - 0.5;
    const out = Math.min(1, Math.hypot(dx, dy) / 0.42);
    const b = Math.round((Math.atan2(dx, dy) / DEG + 360) % 360);
    // never quite level: a light along the floor lights nothing
    onChange(directionOf(b, Math.max(5, Math.round((1 - out) * 90))));
  };
  const keys = (e: ReactKeyboardEvent) => {
    const by = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key];
    if (!by) return;
    e.preventDefault();
    onChange(directionOf((bearing + by[0] + 360) % 360, Math.max(5, Math.min(90, up + by[1]))));
  };
  return (
    <div className="grid grid-cols-[4.5rem_1fr] items-center gap-2 px-3 py-1">
      <span className="text-micro text-muted-foreground">Direction</span>
      <span className="flex items-center gap-2">
        <div role="slider" tabIndex={0} aria-label="Direction" aria-valuetext={`from ${bearing}°, ${up}° up`} aria-valuenow={bearing} aria-valuemin={0} aria-valuemax={359}
          className="relative size-12 cursor-grab touch-none rounded-full border border-border bg-surface outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onKeyDown={keys}
          onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); at(e); }}
          onPointerMove={(e) => { if (dragging.current) at(e); }}
          onPointerUp={() => { dragging.current = false; }}
          onPointerCancel={() => { dragging.current = false; }}>
          <span className="absolute top-1/2 left-1/2 size-1 -translate-1/2 rounded-full bg-faint" />
          <span className="absolute size-2.5 -translate-1/2 rounded-full bg-accent ring-2 ring-bg" style={dot} />
        </div>
        <span className="font-mono text-micro text-muted-foreground tabular-nums">from {bearing}°<br />{up}° up</span>
      </span>
    </div>
  );
}
