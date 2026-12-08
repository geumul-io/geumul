// A project's scenes, each saying what it is: a picture of it at its own
// camera, its full name and file, what's in it (objects, lights, variants,
// size), whether it reads cleanly, and the last change to it, by whom and when.
// Cards for a few scenes; a list for many, which is easier to scan. Newest
// edit first, or by name, as the person picks.
// Scenes are grouped by name (lib/scene-groups.ts): campus-hq-floor-1 under
// campus-hq. The list is a tree, each group folds; the cards come in a section
// per family.

import { AlertTriangle, CheckCircle2, ChevronRight, Clapperboard, LayoutGrid, List, Play, SearchX, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { describeChange, isAgentWho, whoName } from "@/scene/changes.ts";
import type { ScenePush } from "@/scene/live.ts";
import { isLengthUnit, LENGTH_UNITS } from "@/scene/units.ts";
import { EmptyState } from "@/components/empty-state";
import { SearchBox, useUrlQuery } from "@/components/search-box";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { Project } from "@/lib/api";
import { ago } from "@/lib/asset-model";
import { studioPath } from "@/lib/paths";
import { SCENE_SORTS, editedAt, useSceneSort, type SceneSort } from "@/lib/scene-edited";
import { sceneRows, sceneTree, type SceneNode } from "@/lib/scene-groups";
import { sceneThumb, type SceneThumb } from "@/lib/scene-thumbs";
import { sceneMatches, wordsOf } from "@/lib/search";
import { useStoredState } from "@/lib/stored-state";
import { cn } from "@/lib/utils";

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

export function SceneList({ project, names, edited }: { project: string; names: string[]; edited?: Project["edited"] }) {
  const scenes = useScenes(project, names);
  const [sort, setSort] = useSceneSort();
  const [layout, setLayout] = useState<Layout>(() => {
    const saved = localStorage.getItem(LAYOUT_KEY);
    return saved === "grid" || saved === "list" ? saved : names.length > LIST_FROM ? "list" : "grid";
  });
  const choose = (l: Layout) => {
    setLayout(l);
    localStorage.setItem(LAYOUT_KEY, l);
  };
  // The search: by a scene's name, or the models it uses (known once the scene is read).
  const [query, setQuery] = useUrlQuery();
  const words = useMemo(() => wordsOf(query), [query]);
  const shown = useMemo(() => {
    if (!words.length) return names;
    return names.filter((n) => {
      const got = scenes.get(n);
      return sceneMatches(words, n, got && "push" in got ? got.push.data : undefined);
    });
  }, [names, scenes, words]);
  const reading = scenes.size < names.length;
  const tree = useMemo(() => sceneTree(shown, sort === "edited" && edited ? (n) => editedAt({ edited }, n) : undefined), [shown, sort, edited]);
  // The groups folded, saved for this project in this browser. A search opens
  // them all, so every match shows; folding during a search lasts until it's cleared.
  const [foldedList, setFolded] = useStoredState<string[]>(`geumul:scenes-folded:${project}`, []);
  const [searchFolded, setSearchFolded] = useState<{ query: string; names: string[] }>();
  const folded = useMemo(() => {
    if (!words.length) return new Set(Array.isArray(foldedList) ? foldedList : []);
    return new Set(searchFolded?.query === query ? searchFolded.names : []);
  }, [words, query, foldedList, searchFolded]);
  const toggled = (was: unknown, name: string) => (Array.isArray(was) && was.includes(name) ? was.filter((n) => n !== name) : [...(Array.isArray(was) ? was : []), name]);
  const fold = (name: string) => {
    if (words.length) setSearchFolded({ query, names: toggled([...folded], name) });
    else setFolded((was) => toggled(was, name));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <SearchBox label="Search scenes" placeholder="Search scene names and the models in them" value={query} onChange={setQuery} />
        <span className="ml-auto tabular text-micro text-faint">
          {shown.length === names.length ? plural(names.length, "scene") : `${shown.length.toLocaleString()} of ${plural(names.length, "scene")}`}
        </span>
        <Select aria-label="Sort scenes" value={sort} onChange={(e) => setSort(e.target.value as SceneSort)} size="xs">
          {SCENE_SORTS.map((s) => (
            <option key={s.sort} value={s.sort}>
              {s.label}
            </option>
          ))}
        </Select>
        <div className="flex gap-1" role="group" aria-label="Layout">
          <Button variant="outline" size="xs" aria-pressed={layout === "grid"} aria-label="Cards" onClick={() => choose("grid")} className={cn(layout === "grid" && "border-accent bg-accent-soft")}>
            <LayoutGrid className="size-3.5" />
          </Button>
          <Button variant="outline" size="xs" aria-pressed={layout === "list"} aria-label="List" onClick={() => choose("list")} className={cn(layout === "list" && "border-accent bg-accent-soft")}>
            <List className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {shown.length === 0 ? (
          reading ? (
            <p className="text-label text-faint">Reading the scenes…</p>
          ) : (
            <EmptyState
              icon={SearchX}
              title="No scenes match"
              action={
                <Button variant="outline" size="xs" onClick={() => setQuery("")}>
                  Clear the search
                </Button>
              }
            />
          )
        ) : layout === "grid" ? (
          <div className="flex flex-col gap-5">
            {sections(sceneRows(tree, folded)).map((family) => (
              <section key={family[0].name} aria-label={family[0].inside ? family[0].name : undefined} className="flex flex-col gap-2">
                {family[0].inside > 0 && <FoldButton node={family[0]} folded={folded.has(family[0].name)} onFold={fold} heading />}
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
                  {family.map((n) => (
                    <li key={n.name}>
                      <SceneCard project={project} node={n} got={scenes.get(n.name)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <ul className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface" aria-label="Scenes">
            {sceneRows(tree, folded).map((n) => (
              <li key={n.name} className="flex items-stretch border-b border-border transition-colors last:border-b-0 hover:bg-hairline" style={{ paddingLeft: `${n.depth * 1.5}rem` }}>
                <div className="flex w-6 flex-shrink-0 items-center justify-center">
                  {n.inside > 0 && <FoldButton node={n} folded={folded.has(n.name)} onFold={fold} />}
                </div>
                <SceneRow project={project} node={n} got={scenes.get(n.name)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * The cards' sections, from the rows in reading order: a scene with others
 * under it heads one, with the scenes directly under it that have none of
 * their own (a building and its floors); scenes on their own at the top, side
 * by side, share one without a heading.
 */
function sections(rows: SceneNode[]): SceneNode[][] {
  const out: SceneNode[][] = [];
  const headed = new Map<string, SceneNode[]>();
  for (const n of rows) {
    const under = n.prefix ? headed.get(n.prefix.slice(0, -1)) : undefined;
    if (n.inside) {
      const section = [n];
      out.push(section);
      headed.set(n.name, section);
    } else if (under) under.push(n);
    else {
      const last = out.at(-1);
      if (last && !last[0].inside) last.push(n);
      else out.push([n]);
    }
  }
  return out;
}

/** Folds or opens the scenes under one: a chevron in the list, the family's heading over the cards. */
function FoldButton({ node, folded, onFold, heading }: { node: SceneNode; folded: boolean; onFold: (name: string) => void; heading?: boolean }) {
  const label = `${folded ? "Show" : "Hide"} the ${plural(node.inside, "scene")} under ${node.name}`;
  return (
    <button
      type="button"
      aria-expanded={!folded}
      aria-label={heading ? undefined : label}
      title={label}
      onClick={() => onFold(node.name)}
      className={cn("inline-flex items-center gap-1.5 rounded text-faint hover:text-text focus-visible:outline-2 focus-visible:outline-accent", heading ? "self-start px-0.5 text-label" : "size-5 justify-center")}
    >
      <ChevronRight className={cn("size-3.5 transition-transform motion-reduce:transition-none", !folded && "rotate-90")} />
      {heading && (
        <>
          <span className="text-text">
            {node.prefix && <span className="text-faint">{node.prefix}</span>}
            {node.name.slice(node.prefix.length)}
          </span>
          <span className="tabular text-micro">{node.inside.toLocaleString()} under it</span>
        </>
      )}
    </button>
  );
}

/** A scene's name, its parent's part faint: campus-hq-<b>floor-1</b>. */
function SceneName({ node }: { node: SceneNode }) {
  return (
    <span className="text-label break-words text-text">
      {node.prefix && <span className="text-faint">{node.prefix}</span>}
      {node.name.slice(node.prefix.length)}
    </span>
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
  if (!last) return <span className="text-micro text-faint">No changes yet</span>;
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 text-micro">
      <span className={cn("flex-shrink-0", !isAgentWho(last.who) ? "text-accent" : "text-muted-foreground")}>{whoName(last.who)}</span>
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

/** How many shots the scene has, when it has any. */
function ShotBadge({ push }: { push: ScenePush }) {
  const n = Object.keys(push.data?.shots ?? {}).length;
  if (!n) return null;
  return (
    <span className="flex flex-shrink-0 items-center gap-0.5 rounded bg-accent-soft px-1 text-[11px] text-accent">
      <Play className="size-2.5 fill-current" />{n === 1 ? "1 shot" : `${n} shots`}
    </span>
  );
}

function Details({ got, size }: { got?: Got; size?: SceneThumb["size"] }): ReactNode {
  if (!got) return <span className="text-micro text-faint">Reading…</span>;
  if ("error" in got) return <span className="text-micro text-red">Couldn&apos;t read it ({got.error})</span>;
  return (
    <>
      <Contents push={got.push} size={size} />
      <span className="flex items-center gap-2">
        <Checks push={got.push} />
        <ShotBadge push={got.push} />
      </span>
      <LastEdit push={got.push} />
    </>
  );
}

function SceneCard({ project, node, got }: { project: string; node: SceneNode; got?: Got }) {
  const name = node.name;
  const [size, setSize] = useState<SceneThumb["size"]>();
  const push = got && "push" in got ? got.push : undefined;
  return (
    <Link
      to={studioPath(project, name)}
      className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-border2"
    >
      <Thumb push={push} onSize={setSize} className="aspect-[4/3] w-full border-b border-border" />
      <div className="flex min-w-0 flex-col gap-1 px-3 py-2.5">
        <SceneName node={node} />
        {push && <span className="truncate font-mono text-micro text-faint">{push.file}</span>}
        <Details got={got} size={size} />
      </div>
    </Link>
  );
}

function SceneRow({ project, node, got }: { project: string; node: SceneNode; got?: Got }) {
  const name = node.name;
  const [size, setSize] = useState<SceneThumb["size"]>();
  const push = got && "push" in got ? got.push : undefined;
  return (
    <Link to={studioPath(project, name)} className="flex min-w-0 flex-1 items-center gap-3 py-2 pr-3">
      <Thumb push={push} onSize={setSize} className="h-14 w-[4.5rem] flex-shrink-0 rounded border border-border" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <SceneName node={node} />
          {push && <span className="hidden truncate font-mono text-micro text-faint md:inline">{push.file}</span>}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <Details got={got} size={size} />
        </div>
      </div>
    </Link>
  );
}
