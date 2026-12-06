// A project's scenes, each saying what it is: a picture of it at its own
// camera, its full name and file, what's in it (objects, lights, variants,
// size), whether it reads cleanly, and the last change to it, by whom and when.
// Cards for a few scenes; a list for many, which is easier to scan.

import { AlertTriangle, CheckCircle2, Clapperboard, LayoutGrid, List, Play, XCircle } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { describeChange, whoName } from "@/scene/changes.ts";
import type { ScenePush } from "@/scene/live.ts";
import { isLengthUnit, LENGTH_UNITS } from "@/scene/units.ts";
import { Button } from "@/components/ui/button";
import { ago } from "@/lib/asset-model";
import { studioPath } from "@/lib/paths";
import { sceneThumb, type SceneThumb } from "@/lib/scene-thumbs";
import { cn } from "@/lib/utils";
import { hasShots } from "@/motion/data";

type Layout = "grid" | "list";
const LAYOUT_KEY = "geumul:scenes-layout";
/** Past this many scenes, a project opens on the list. */
const LIST_FROM = 12;

type Got = { push: ScenePush } | { error: string };

/** Each scene's latest push, fetched once per scene; undefined while it asks. */
function useScenes(project: string, names: string[]): Map<string, Got> {
  const [got, setGot] = useState<{ key: string; map: Map<string, Got> }>();
  const key = `${project}\n${names.join("\n")}`;
  useEffect(() => {
    let live = true;
    const list = names;
    Promise.all(
      list.map(async (name): Promise<[string, Got]> => {
        try {
          const r = await fetch(`/api/projects/${encodeURIComponent(project)}/scenes/${encodeURIComponent(name)}`);
          if (!r.ok) return [name, { error: `${r.status}` }];
          return [name, { push: (await r.json()) as ScenePush }];
        } catch (e) {
          return [name, { error: (e as Error).message }];
        }
      }),
    ).then((pairs) => live && setGot({ key, map: new Map(pairs) }));
    return () => {
      live = false;
    };
    // `names` is in `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, project]);
  return got?.key === key ? got.map : new Map();
}

export function SceneList({ project, names }: { project: string; names: string[] }) {
  const scenes = useScenes(project, names);
  const [layout, setLayout] = useState<Layout>(() => {
    const saved = localStorage.getItem(LAYOUT_KEY);
    return saved === "grid" || saved === "list" ? saved : names.length > LIST_FROM ? "list" : "grid";
  });
  const choose = (l: Layout) => {
    setLayout(l);
    localStorage.setItem(LAYOUT_KEY, l);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <span className="tabular text-micro text-faint">
          {names.length.toLocaleString()} {names.length === 1 ? "scene" : "scenes"}
        </span>
        <div className="ml-auto flex gap-1" role="group" aria-label="Layout">
          <Button variant="outline" size="xs" aria-pressed={layout === "grid"} aria-label="Cards" onClick={() => choose("grid")} className={cn(layout === "grid" && "border-accent bg-accent-soft")}>
            <LayoutGrid className="size-3.5" />
          </Button>
          <Button variant="outline" size="xs" aria-pressed={layout === "list"} aria-label="List" onClick={() => choose("list")} className={cn(layout === "list" && "border-accent bg-accent-soft")}>
            <List className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {layout === "grid" ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
            {names.map((n) => (
              <li key={n}>
                <SceneCard project={project} name={n} got={scenes.get(n)} />
              </li>
            ))}
          </ul>
        ) : (
          <ul className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface">
            {names.map((n) => (
              <li key={n} className="border-b border-border last:border-b-0">
                <SceneRow project={project} name={n} got={scenes.get(n)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- what a scene says about itself ----------

/** "41 × 3.3 × 24.6 m", in the file's own units. */
function sizeText(size: [number, number, number], units: string): string {
  const per = isLengthUnit(units) ? LENGTH_UNITS[units] : 1;
  const n = (m: number) => Number((m / per).toPrecision(3)).toLocaleString();
  return `${size.map(n).join(" × ")} ${isLengthUnit(units) ? units : "m"}`;
}

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** Objects, lights, variants, and the size once it's measured; each part stays on one line. */
function Contents({ push, size }: { push: ScenePush; size?: SceneThumb["size"] }) {
  const d = push.data;
  if (!d) return <span className="text-micro text-muted-foreground">Doesn&apos;t read yet</span>;
  const variants = Object.keys(d.variants ?? {}).length;
  const parts = [plural(Object.keys(d.objects).length, "object"), plural(Object.keys(d.lights).length, "light"), variants ? plural(variants, "variant") : "", size ? sizeText(size, d.units) : ""].filter(Boolean);
  return (
    <span className="flex flex-wrap gap-x-1.5 text-micro text-muted-foreground">
      {parts.map((p, i) => (
        <span key={p} className="whitespace-nowrap">
          {i > 0 && <span className="pr-1.5 text-faint">·</span>}
          {p}
        </span>
      ))}
    </span>
  );
}

function Checks({ push }: { push: ScenePush }) {
  const errors = push.errors.length;
  const warnings = push.warnings.length;
  const title = [...push.errors, ...push.warnings.map((w) => `${w.path ? `${w.path}: ` : ""}${w.message}`)].join("\n") || undefined;
  if (errors)
    return (
      <span title={title} className="inline-flex items-center gap-1 text-micro text-red">
        <XCircle className="size-3" />
        {plural(errors, "problem")}
      </span>
    );
  if (warnings)
    return (
      <span title={title} className="inline-flex items-center gap-1 text-micro text-yellow">
        <AlertTriangle className="size-3" />
        {plural(warnings, "warning")}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 text-micro text-muted-foreground">
      <CheckCircle2 className="size-3" />
      Clean
    </span>
  );
}

function LastEdit({ push }: { push: ScenePush }) {
  const last = push.log.at(-1);
  if (!last) return <span className="text-micro text-faint">No edits logged yet</span>;
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 text-micro">
      <span className={cn("flex-shrink-0", last.who === "julia" ? "text-accent" : "text-muted-foreground")}>{whoName(last.who)}</span>
      <span className="min-w-0 truncate font-mono text-text" title={describeChange(last)}>
        {describeChange(last)}
      </span>
      <span className="flex-shrink-0 tabular text-faint">{ago(Date.parse(last.at))}</span>
    </span>
  );
}

/** The scene's picture, drawn when it comes into view. */
function Thumb({ push, onSize, className }: { push?: ScenePush; onSize?: (s: SceneThumb["size"]) => void; className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<SceneThumb>();
  useEffect(() => {
    if (!push?.data || !el.current) return;
    let live = true;
    const go = () =>
      void sceneThumb(push).then((t) => {
        if (!live) return;
        setThumb(t);
        onSize?.(t.size);
      });
    if (typeof IntersectionObserver === "undefined") {
      go();
      return () => {
        live = false;
      };
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        go();
      }
    });
    io.observe(el.current);
    return () => {
      live = false;
      io.disconnect();
    };
  }, [push, onSize]);
  return (
    <div ref={el} className={cn("flex items-center justify-center overflow-hidden bg-viewport-bg", className)}>
      {thumb?.url ? (
        <img src={thumb.url} alt="" className="size-full object-contain" />
      ) : (
        <Clapperboard className={cn("size-5 text-faint", push?.data && !thumb && "animate-pulse")} strokeWidth={1.6} />
      )}
    </div>
  );
}

function ShotBadge({ name }: { name: string }) {
  if (!hasShots(name)) return null;
  return (
    <span className="flex flex-shrink-0 items-center gap-0.5 rounded bg-accent-soft px-1 text-[11px] text-accent">
      <Play className="size-2.5 fill-current" />1 shot
    </span>
  );
}

function Details({ name, got, size }: { name: string; got?: Got; size?: SceneThumb["size"] }): ReactNode {
  if (!got) return <span className="text-micro text-faint">Reading…</span>;
  if ("error" in got) return <span className="text-micro text-red">Couldn&apos;t read it ({got.error})</span>;
  return (
    <>
      <Contents push={got.push} size={size} />
      <span className="flex items-center gap-2">
        <Checks push={got.push} />
        <ShotBadge name={name} />
      </span>
      <LastEdit push={got.push} />
    </>
  );
}

function SceneCard({ project, name, got }: { project: string; name: string; got?: Got }) {
  const [size, setSize] = useState<SceneThumb["size"]>();
  const push = got && "push" in got ? got.push : undefined;
  return (
    <Link
      to={studioPath(project, name)}
      className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-border2"
    >
      <Thumb push={push} onSize={setSize} className="aspect-[4/3] w-full border-b border-border" />
      <div className="flex min-w-0 flex-col gap-1 px-3 py-2.5">
        <span className="text-label break-words text-text">{name}</span>
        {push && <span className="truncate font-mono text-micro text-faint">{push.file}</span>}
        <Details name={name} got={got} size={size} />
      </div>
    </Link>
  );
}

function SceneRow({ project, name, got }: { project: string; name: string; got?: Got }) {
  const [size, setSize] = useState<SceneThumb["size"]>();
  const push = got && "push" in got ? got.push : undefined;
  return (
    <Link to={studioPath(project, name)} className="flex items-center gap-3 px-3 py-2 transition-colors hover:bg-hairline">
      <Thumb push={push} onSize={setSize} className="h-14 w-[4.5rem] flex-shrink-0 rounded border border-border" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="text-label break-words text-text">{name}</span>
          {push && <span className="hidden truncate font-mono text-micro text-faint md:inline">{push.file}</span>}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <Details name={name} got={got} size={size} />
        </div>
      </div>
    </Link>
  );
}
