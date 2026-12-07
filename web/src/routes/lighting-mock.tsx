// A static mock of the viewer rail's Lighting panel, for @research's lighting
// task (part b): how it sits beside the rail, and what's in it. Two states:
// the default setup, and a model with its own lighting, a light opened. Lives
// outside geumul's shell at /prototype/lighting; nothing links to it.

import type { ReactNode } from "react";
import { ChevronDown, ChevronRight, Eye, Focus, Footprints, Maximize, RotateCcw, Sun, SunDim, Video } from "lucide-react";
import { cn } from "@/lib/utils";

const shell = "border border-border bg-bg/90 shadow-md backdrop-blur";

function RailIcon({ icon: I, on, mark }: { icon: typeof Sun; on?: boolean; mark?: boolean }) {
  return (
    <span className={cn("relative flex size-8 items-center justify-center rounded-lg text-muted-foreground", on && "bg-accent-soft text-accent")}>
      <I className="size-4" />
      {mark && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent ring-2 ring-bg" />}
    </span>
  );
}

function Rail({ own }: { own?: boolean }) {
  return (
    <div className={cn("flex flex-col items-center gap-0.5 rounded-xl p-1", shell)}>
      <RailIcon icon={Focus} />
      <RailIcon icon={Maximize} />
      <RailIcon icon={Footprints} />
      <div className="my-0.5 w-6 border-t border-border" />
      <RailIcon icon={Video} />
      <RailIcon icon={Eye} />
      <RailIcon icon={Sun} on mark={own} />
    </div>
  );
}

/** A label, a slider and its number, as the studio's fields are. */
function Slider({ label, value, unit, at }: { label: string; value: string; unit?: string; at: number }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr_3.25rem] items-center gap-2 px-3 py-1">
      <span className="text-micro text-muted-foreground">{label}</span>
      <span className="relative h-1 rounded-full bg-hairline">
        <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${at * 100}%` }} />
        <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-border bg-bg shadow-sm" style={{ left: `${at * 100}%` }} />
      </span>
      <span className="rounded border border-border bg-surface px-1 py-0.5 text-right font-mono text-micro text-text tabular-nums">{value}{unit && <span className="text-faint">{unit}</span>}</span>
    </div>
  );
}

function Group({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-t border-border py-1.5">
      <div className="flex items-center px-3 pb-0.5 text-micro font-medium text-faint">
        <span className="flex-1">{title}</span>
        {right}
      </div>
      {children}
    </div>
  );
}

function Light({ name, kind, color, strength, shadow, open }: { name: string; kind: string; color: string; strength: string; shadow?: boolean; open?: boolean }) {
  return (
    <div className={cn(open && "bg-surface/60 pb-1")}>
      <div className="flex items-center gap-2 px-3 py-1">
        {open ? <ChevronDown className="size-3 text-faint" /> : <ChevronRight className="size-3 text-faint" />}
        <span className="size-3 rounded-full border border-border" style={{ background: color }} />
        <span className="text-label text-text">{name}</span>
        <span className="text-micro text-faint">{kind}</span>
        <span className="ml-auto font-mono text-micro text-muted-foreground tabular-nums">{strength}</span>
        <span title="Casts a shadow" className={cn("grid size-5 place-items-center rounded", shadow ? "bg-accent-soft text-accent" : "text-faint")}><SunDim className="size-3.5" /></span>
      </div>
      {open && (
        <>
          <Slider label="Strength" value="3.2" at={0.64} />
          <div className="grid grid-cols-[4.5rem_1fr] items-center gap-2 px-3 py-1">
            <span className="text-micro text-muted-foreground">Direction</span>
            <span className="flex items-center gap-2">
              {/* from above: drag the dot round for the bearing; the ring's distance from the middle is the height */}
              <span className="relative size-12 rounded-full border border-border bg-surface">
                <span className="absolute top-1/2 left-1/2 size-1 -translate-1/2 rounded-full bg-faint" />
                <span className="absolute size-2.5 rounded-full bg-accent ring-2 ring-bg" style={{ left: "22%", top: "24%" }} />
              </span>
              <span className="font-mono text-micro text-muted-foreground tabular-nums">from 315°<br />45° up</span>
            </span>
          </div>
          <div className="grid grid-cols-[4.5rem_1fr] items-center gap-2 px-3 py-1">
            <span className="text-micro text-muted-foreground">Color</span>
            <span className="flex items-center gap-2"><span className="size-4 rounded border border-border" style={{ background: color }} /><span className="font-mono text-micro text-text">#fff4e0</span></span>
          </div>
          <label className="flex items-center gap-2 px-3 py-1 text-micro text-muted-foreground">
            <span className="grid size-3.5 place-items-center rounded-sm bg-accent text-[9px] text-bg">✓</span>Casts a shadow
          </label>
        </>
      )}
    </div>
  );
}

function Panel({ own }: { own?: boolean }) {
  return (
    <div className={cn("w-80 rounded-lg pb-1", shell)}>
      <div className="flex items-center gap-2 px-3 py-2">
        <Sun className="size-3.5 text-muted-foreground" />
        <span className="text-label font-medium text-text">Lighting</span>
        <span className={cn("rounded px-1.5 py-0.5 text-[11px]", own ? "bg-accent-soft text-accent" : "bg-hairline text-muted-foreground")}>{own ? "This model's own" : "Default"}</span>
        {own && <span className="ml-auto flex items-center gap-1 text-micro text-muted-foreground"><RotateCcw className="size-3" />Reset to default</span>}
      </div>

      <Group title="Environment">
        <div className="px-3 py-1">
          <span className="flex h-7 items-center justify-between rounded-md border border-border bg-bg px-2 text-label text-text">{own ? "Sunset" : "Studio"}<ChevronDown className="size-3.5 text-faint" /></span>
        </div>
        <Slider label="Strength" value={own ? "1.2" : "0.8"} at={own ? 0.6 : 0.4} />
        <Slider label="Turn" value={own ? "90" : "0"} unit="°" at={own ? 0.25 : 0} />
      </Group>

      <Group title="Lights">
        <Light name="key" kind="directional" color="#fff4e0" strength={own ? "3.2" : "2.5"} shadow open={own} />
        <Light name="rim" kind="directional" color="#cfe0ff" strength="1.0" />
      </Group>

      <Group title="Camera">
        <Slider label="Exposure" value={own ? "+0.5" : "0"} at={own ? 0.6 : 0.5} />
      </Group>

      <p className="px-3 pt-1 text-micro text-faint">{own ? "Saved to this model a moment ago" : "Changes save to this model"}</p>
    </div>
  );
}

function State({ title, own }: { title: string; own?: boolean }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-label font-medium text-text">{title}</h2>
      <div className="flex items-start gap-2 rounded-xl bg-viewport-bg p-4">
        <Rail own={own} />
        <Panel own={own} />
      </div>
    </section>
  );
}

export function LightingMockPage() {
  return (
    <main className="min-h-screen bg-surface p-8 text-text">
      <h1 className="mb-1 text-[18px] font-medium">The viewer rail's Lighting panel</h1>
      <p className="mb-6 max-w-[720px] text-label text-muted-foreground">
        It opens to the side of the rail as Views and Look do. Left: a model on the default. Right: a model with its own lighting, the key light opened.
      </p>
      <div className="flex flex-wrap gap-8">
        <State title="Default" />
        <State title="This model's own" own />
      </div>
    </main>
  );
}
