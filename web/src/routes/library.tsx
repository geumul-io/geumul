// The Library: every asset across projects, built for thousands. A windowed
// grid (only the rows on screen are drawn), search, facets (tags, format,
// project, triangles, size), bulk select with shift-click, and adding many
// at once by dropping files or with `geumul add`. Cards show the latest
// version, a thread count when Mycelium mentions the asset, and a placeholder
// while a thumbnail still renders. The data is mock (src/mock/catalog.ts).

import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Box, Check, FolderInput, Images, MessageSquare, Play, Plus, Search, Tag, Upload, X } from "lucide-react";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { cn } from "@/lib/utils";
import { bytes, clock, isVideo, latest, useAssets, type Asset } from "@/lib/asset-model";
import { useMycelium } from "@/mock/catalog";

const TRI_BUCKETS = [
  { id: "1k", label: "under 1k", test: (n: number) => n < 1_000 },
  { id: "10k", label: "1k–10k", test: (n: number) => n >= 1_000 && n < 10_000 },
  { id: "100k", label: "10k–100k", test: (n: number) => n >= 10_000 && n < 100_000 },
  { id: "big", label: "over 100k", test: (n: number) => n >= 100_000 },
];
const SIZE_BUCKETS = [
  { id: "s", label: "under 100 KB", test: (n: number) => n < 100_000 },
  { id: "m", label: "100 KB–1 MB", test: (n: number) => n >= 100_000 && n < 1_000_000 },
  { id: "l", label: "over 1 MB", test: (n: number) => n >= 1_000_000 },
];
const CLIP_BUCKETS = [
  { id: "1", label: "1 clip", test: (n: number) => n === 1 },
  { id: "2-5", label: "2–5 clips", test: (n: number) => n >= 2 && n <= 5 },
  { id: "6+", label: "6 or more", test: (n: number) => n >= 6 },
];
const SORTS = { recent: "Recent", name: "Name", triangles: "Triangles", size: "Size" } as const;

interface Filters {
  tags: Set<string>;
  formats: Set<string>;
  projects: Set<string>;
  tris?: string;
  size?: string;
  anim?: "animated" | "static";
  clips?: string;
}

function counts<T>(assets: Asset[], values: (a: Asset) => T[]): [T, number][] {
  const m = new Map<T, number>();
  for (const a of assets) for (const v of values(a)) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((x, y) => y[1] - x[1]);
}

export function LibraryPage() {
  const { assets, loading, errors, sample, setSample } = useAssets();
  const mycelium = useMycelium();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<keyof typeof SORTS>("recent");
  const [f, setF] = useState<Filters>({ tags: new Set(), formats: new Set(), projects: new Set() });
  // ?tag=hero and ?q=walk (the palette's tags, a shared link) set the filter each time they change
  const [params] = useSearchParams();
  const asked = `${params.get("tag") ?? ""}\n${params.get("q") ?? ""}`;
  const [applied, setApplied] = useState<string>();
  if (applied !== asked) {
    setApplied(asked);
    const tag = params.get("tag");
    const query = params.get("q");
    if (tag) setF((o) => ({ ...o, tags: new Set([tag]) }));
    if (query !== null) setQ(query);
  }
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const [adding, setAdding] = useState<number>();

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out = assets.filter((a) => {
      const l = latest(a);
      // clip names count too: "walk" finds models with a Walk clip
      const hay = `${a.name} ${a.path} ${a.tags.join(" ")} ${a.clips?.map((c) => c.name).join(" ") ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w))
        && (!f.tags.size || a.tags.some((t) => f.tags.has(t)))
        && (!f.formats.size || f.formats.has(a.format))
        && (!f.projects.size || f.projects.has(a.project))
        && (!f.tris || l.triangles !== undefined && TRI_BUCKETS.find((b) => b.id === f.tris)!.test(l.triangles))
        && (!f.size || SIZE_BUCKETS.find((b) => b.id === f.size)!.test(l.bytes))
        && (!f.anim || (f.anim === "animated") === !!a.clips)
        && (!f.clips || (!!a.clips && CLIP_BUCKETS.find((b) => b.id === f.clips)!.test(a.clips.length)));
    });
    const by = { recent: (a: Asset) => -latest(a).at, name: (a: Asset) => a.name, triangles: (a: Asset) => -(latest(a).triangles ?? -1), size: (a: Asset) => -latest(a).bytes }[sort];
    return out.sort((a, b) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
  }, [assets, q, f, sort]);

  const tags = useMemo(() => counts(assets, (a) => a.tags).slice(0, 14), [assets]);
  const projects = useMemo(() => counts(assets, (a) => [a.project]), [assets]);
  const formats = useMemo(() => new Map(counts(assets, (a) => [a.format])), [assets]);
  // sample data has thumbnails "still rendering"; real ones render when first asked for
  const rendering = sample ? assets.filter((a) => a.thumb === undefined).length : 0;
  const animated = useMemo(() => assets.filter((a) => a.clips).length, [assets]);
  const clipCounts = useMemo(() => CLIP_BUCKETS.map((b) => assets.filter((a) => a.clips && b.test(a.clips.length)).length), [assets]);

  const toggleIn = (k: "tags" | "formats" | "projects", v: string) =>
    setF((old) => {
      const s = new Set(old[k] as Set<string>);
      if (s.has(v)) s.delete(v);
      else s.add(v);
      return { ...old, [k]: s };
    });
  const select = (i: number, shift: boolean) => {
    const id = shown[i].id;
    setSelected((old) => {
      const s = new Set(old);
      if (shift && anchor !== undefined) {
        const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
        for (let j = a; j <= b; j++) s.add(shown[j].id);
      } else if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });
    setAnchor(i);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    setAdding(e.dataTransfer.files.length || 1);
    window.setTimeout(() => setAdding(undefined), 4000);
  };
  const active = f.tags.size + f.formats.size + f.projects.size + (f.tris ? 1 : 0) + (f.size ? 1 : 0) + (f.anim ? 1 : 0) + (f.clips ? 1 : 0);

  return (
    <>
      <ShellSlot name="crumb"><Crumb>Library</Crumb></ShellSlot>
      <ShellSlot name="headerRight">
        {sample && (
          <span className="rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 font-mono text-micro text-yellow">
            prototype · sample data
          </span>
        )}
        <button type="button" aria-pressed={sample} onClick={() => setSample(!sample)}
          className={cn("h-6 rounded border px-1.5 text-micro", sample ? "border-accent bg-accent-soft text-text" : "border-border text-muted-foreground hover:text-text")}>
          Sample data
        </button>
      </ShellSlot>
      <ShellSlot name="statusLeft">
        <span className="font-mono">.geumul/assets.jsonl</span>
        {rendering > 0 && <span className="flex items-center gap-1"><span className="size-1.5 animate-pulse rounded-full bg-accent" />rendering {rendering} thumbnails</span>}
      </ShellSlot>
      <ShellSlot name="statusRight"><span className="tabular-nums">{shown.length.toLocaleString()} of {assets.length.toLocaleString()} assets</span></ShellSlot>

      <div className="relative flex min-h-0 flex-1" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDrop={onDrop}>
        <aside aria-label="Filters" className="flex w-[220px] flex-shrink-0 flex-col gap-4 overflow-y-auto border-r border-border px-3 py-4">
          <FacetGroup title="Tags">
            <div className="flex flex-wrap gap-1">
              {tags.map(([t, n]) => (
                <button key={t} type="button" onClick={() => toggleIn("tags", t)} aria-pressed={f.tags.has(t)}
                  className={cn("flex h-6 items-center gap-1 rounded-full border px-2 text-micro", f.tags.has(t) ? "border-accent bg-accent-soft text-text" : "border-border text-muted-foreground hover:text-text")}>
                  {t}<span className="text-faint tabular-nums">{n}</span>
                </button>
              ))}
            </div>
          </FacetGroup>
          <FacetGroup title="Animation">
            <CheckRow radio on={f.anim === "animated"} onClick={() => setF((o) => ({ ...o, anim: o.anim === "animated" ? undefined : "animated" }))}
              label={<span className="flex items-center gap-1.5"><Play className="size-3 fill-current" />Animated</span>} n={animated} />
            <CheckRow radio on={f.anim === "static"} onClick={() => setF((o) => ({ ...o, anim: o.anim === "static" ? undefined : "static", clips: undefined }))} label="Static" n={assets.length - animated} />
            {f.anim !== "static" && (
              <div className="mt-1 ml-5 flex flex-col gap-px border-l border-border pl-2">
                {CLIP_BUCKETS.map((b, i) => (
                  <CheckRow key={b.id} radio on={f.clips === b.id} onClick={() => setF((o) => ({ ...o, clips: o.clips === b.id ? undefined : b.id }))} label={b.label} n={clipCounts[i]} />
                ))}
              </div>
            )}
          </FacetGroup>
          <FacetGroup title="Format">
            {[...formats.keys()].map((fm) => <CheckRow key={fm} on={f.formats.has(fm)} onClick={() => toggleIn("formats", fm)} label={<span className="font-mono">.{fm}</span>} n={formats.get(fm) ?? 0} />)}
          </FacetGroup>
          <FacetGroup title="Triangles">
            {TRI_BUCKETS.map((b) => <CheckRow key={b.id} radio on={f.tris === b.id} onClick={() => setF((o) => ({ ...o, tris: o.tris === b.id ? undefined : b.id }))} label={b.label} />)}
          </FacetGroup>
          <FacetGroup title="File size">
            {SIZE_BUCKETS.map((b) => <CheckRow key={b.id} radio on={f.size === b.id} onClick={() => setF((o) => ({ ...o, size: o.size === b.id ? undefined : b.id }))} label={b.label} />)}
          </FacetGroup>
          <FacetGroup title="Project">
            {projects.map(([p, n]) => <CheckRow key={p} on={f.projects.has(p)} onClick={() => toggleIn("projects", p)} label={p} n={n} />)}
          </FacetGroup>
          {active > 0 && (
            <button type="button" onClick={() => setF({ tags: new Set(), formats: new Set(), projects: new Set() })} className="self-start text-label text-accent hover:underline">
              Clear {active} filter{active === 1 ? "" : "s"}
            </button>
          )}
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col">
          <div className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
            <label className="flex h-8 w-72 items-center gap-2 rounded-md border border-border bg-bg px-2.5 focus-within:border-accent">
              <Search className="size-3.5 text-muted-foreground" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search names, paths, tags" className="min-w-0 flex-1 bg-transparent text-label outline-none placeholder:text-faint" />
              {q && <button type="button" aria-label="Clear the search" onClick={() => setQ("")}><X className="size-3.5 text-muted-foreground" /></button>}
            </label>
            <div className="flex h-8 items-center rounded-md border border-border bg-bg p-0.5">
              {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((s) => (
                <button key={s} type="button" onClick={() => setSort(s)} aria-pressed={sort === s}
                  className={cn("flex h-full items-center rounded px-2.5 text-label", sort === s ? "bg-surface font-medium text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
                  {SORTS[s]}
                </button>
              ))}
            </div>
            <span className="flex-1" />
            <span className="hidden text-micro text-faint lg:inline">or <code className="font-mono">geumul add ./models</code></span>
            <button type="button" onClick={() => setDragging(true)} className="btn-accent flex h-8 items-center gap-1.5 rounded-md px-3 text-label font-medium"><Plus className="size-3.5" />Add</button>
          </div>
          {adding && (
            <div role="status" className="flex items-center gap-2 border-b border-border bg-accent-soft px-4 py-1.5 text-label">
              <span className="size-1.5 animate-pulse rounded-full bg-accent" />
              Prototype: adding {adding} file{adding === 1 ? "" : "s"}. Each is hashed into .geumul/objects, gets a line in assets.jsonl, then a thumbnail.
            </div>
          )}
          {!sample && !loading && assets.length === 0 ? (
            <Empty errors={errors} onSample={() => setSample(true)} />
          ) : (
            <Grid assets={shown} selected={selected} onSelect={select} mycelium={mycelium} loading={loading} />
          )}
          {selected.size > 0 && (
            <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-elevated px-2 py-1.5 shadow-xl">
              <span className="px-2 text-label font-medium tabular-nums">{selected.size} selected</span>
              <span className="mx-1 h-5 w-px bg-border" />
              <BulkAction icon={<Tag className="size-3.5" />} label="Tag" />
              <BulkAction icon={<FolderInput className="size-3.5" />} label="Move to project" />
              <BulkAction icon={<Images className="size-3.5" />} label="Render thumbnails" />
              <BulkAction icon={<Upload className="size-3.5" />} label="Export" />
              <span className="mx-1 h-5 w-px bg-border" />
              <button type="button" onClick={() => setSelected(new Set())} className="flex h-7 items-center rounded-md px-2 text-label text-muted-foreground hover:bg-hairline hover:text-text">Clear</button>
            </div>
          )}
        </div>

        {dragging && (
          <div className="absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-accent bg-bg/90 text-center backdrop-blur-sm"
            onClick={() => setDragging(false)} onDragLeave={() => setDragging(false)}>
            <Upload className="size-8 text-accent" />
            <div className="text-ui font-medium">Drop models to add them</div>
            <div className="text-label text-muted-foreground">GLB, glTF, FBX, OBJ, USDZ or STL, one or a thousand. Folders keep their paths.</div>
            <div className="mt-1 text-micro text-faint">From a terminal: <code className="font-mono">geumul add ./models --tag kitbash</code></div>
          </div>
        )}
      </div>
    </>
  );
}

function FacetGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-1.5 text-micro font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      <div className="flex flex-col gap-px">{children}</div>
    </div>
  );
}

function CheckRow({ on, onClick, label, n, radio }: { on: boolean; onClick: () => void; label: ReactNode; n?: number; radio?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className="flex h-7 items-center gap-2 rounded px-1 text-label text-muted-foreground hover:bg-hairline hover:text-text">
      <span className={cn("flex size-3.5 items-center justify-center border", radio ? "rounded-full" : "rounded-sm", on ? "border-accent bg-accent text-accent-fg" : "border-border2")}>
        {on && <Check className="size-2.5" />}
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {n !== undefined && <span className="font-mono text-[11px] text-faint tabular-nums">{n.toLocaleString()}</span>}
    </button>
  );
}

function BulkAction({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <button type="button" className="flex h-7 items-center gap-1.5 rounded-md px-2 text-label text-muted-foreground hover:bg-hairline hover:text-text">
      {icon}{label}
    </button>
  );
}

// ---------- the windowed grid ----------

const CARD_MIN = 184, GAP = 12, ROW = 236, PAD = 16;

function Grid({ assets, selected, onSelect, mycelium, loading }: { assets: Asset[]; selected: Set<string>; onSelect: (i: number, shift: boolean) => void; mycelium: boolean; loading?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [{ width, height, top }, setView] = useState({ width: 900, height: 700, top: 0 });
  useEffect(() => {
    const el = box.current!;
    const measure = () => setView({ width: el.clientWidth, height: el.clientHeight, top: el.scrollTop });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, []);
  const cols = Math.max(1, Math.floor((width - 2 * PAD + GAP) / (CARD_MIN + GAP)));
  const rows = Math.ceil(assets.length / cols);
  const first = Math.max(0, Math.floor((top - PAD) / ROW) - 2);
  const last = Math.min(rows, Math.ceil((top + height) / ROW) + 2);
  const cardW = (width - 2 * PAD - (cols - 1) * GAP) / cols;
  const cells: number[] = [];
  for (let row = first; row < last; row++) for (let c = 0; c < cols; c++) if (row * cols + c < assets.length) cells.push(row * cols + c);
  return (
    <div ref={box} className="relative min-h-0 flex-1 overflow-y-auto" data-library-grid>
      <div style={{ height: rows * ROW + 2 * PAD }} />
      {cells.map((i) => (
        <div key={assets[i].id} className="absolute" style={{ left: PAD + (i % cols) * (cardW + GAP), top: PAD + Math.floor(i / cols) * ROW, width: cardW, height: ROW - GAP }}>
          <AssetCard a={assets[i]} selected={selected.has(assets[i].id)} selecting={selected.size > 0} onSelect={(shift) => onSelect(i, shift)} mycelium={mycelium} />
        </div>
      ))}
      {assets.length === 0 && <p className="absolute top-8 left-6 text-label text-faint">{loading ? "Reading each project's assets…" : "No assets match."}</p>}
    </div>
  );
}

export function AssetCard({ a, selected, selecting, onSelect, mycelium, compact }: {
  a: Asset; selected?: boolean; selecting?: boolean; onSelect?: (shift: boolean) => void; mycelium?: boolean; compact?: boolean;
}) {
  const l = latest(a);
  return (
    <div className={cn("group relative flex h-full flex-col overflow-hidden rounded-lg border bg-bg transition-colors", selected ? "border-accent ring-2 ring-accent-soft" : "border-border hover:border-border2")}>
      <Link to={a.to} className="relative block min-h-0 flex-1 bg-viewport-bg">
        {isVideo(a) && l.src ? (
          <VideoThumb key={l.src} src={l.src} format={a.format} />
        ) : a.thumb && a.strip ? (
          <StripThumb key={a.strip.src} strip={a.strip}>{a.source === "api" ? <Thumb key={a.thumb} src={a.thumb} /> : <img src={a.thumb} alt="" loading="lazy" className="size-full object-contain" />}</StripThumb>
        ) : a.thumb ? (
          <Thumb key={a.thumb} src={a.thumb} />
        ) : a.thumb === null ? (
          <div className="flex size-full flex-col items-center justify-center gap-1 text-micro text-faint">
            <Box className="size-5" />no preview for .{a.format}
          </div>
        ) : (
          <div className="flex size-full animate-pulse flex-col items-center justify-center gap-1 bg-muted/60 text-micro text-faint">
            <Images className="size-4" />rendering…
          </div>
        )}
        <span className="absolute top-1.5 right-1.5 flex gap-1">
          {a.disk && a.disk !== "ok" && (
            <span title={a.disk === "changed" ? "The file differs from its newest version: geumul add records it" : "The file isn't on disk"}
              className={cn("rounded px-1 text-[10.5px] shadow-sm", a.disk === "changed" ? "bg-yellow/15 text-yellow" : "bg-red/15 text-red")}>
              {a.disk === "changed" ? "changed on disk" : "missing"}
            </span>
          )}
          <span className="rounded bg-bg/90 px-1 font-mono text-[10.5px] text-muted-foreground shadow-sm">v{l.v}</span>
        </span>
        {a.clips && (
          <span title={a.clips.map((c) => c.name).join(", ")} className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-bg/90 px-1.5 text-[10.5px] text-text shadow-sm">
            <Play className="size-2.5 fill-current" />{a.clips.length} clip{a.clips.length === 1 ? "" : "s"}
          </span>
        )}
        {mycelium && a.threads > 0 && (
          <span title={`${a.threads} Mycelium thread${a.threads === 1 ? "" : "s"}`} className="absolute right-1.5 bottom-1.5 flex items-center gap-0.5 rounded-full bg-bg/90 px-1.5 text-[10.5px] text-muted-foreground shadow-sm">
            <MessageSquare className="size-2.5" />{a.threads}
          </span>
        )}
      </Link>
      {onSelect && (
        <button type="button" aria-label={selected ? `Deselect ${a.name}` : `Select ${a.name}`} aria-pressed={selected}
          onClick={(e) => onSelect(e.shiftKey)}
          className={cn("absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded border shadow-sm transition-opacity",
            selected ? "border-accent bg-accent text-accent-fg" : "border-border2 bg-bg/90 opacity-0 group-hover:opacity-100", selecting && "opacity-100")}>
          {selected && <Check className="size-3" />}
        </button>
      )}
      <div className="border-t border-border px-2.5 py-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <Link to={a.to} className="truncate text-label font-medium text-text hover:underline">{a.name}</Link>
          <span className="font-mono text-[10.5px] text-faint">.{a.format}</span>
        </div>
        <div className="truncate text-micro text-muted-foreground">{a.project}</div>
        {!compact && <div className="font-mono text-[10.5px] text-faint tabular-nums">{l.triangles !== undefined && `${l.triangles.toLocaleString()} tris · `}{bytes(l.bytes)}</div>}
      </div>
    </div>
  );
}

/** The thumbnail, and on hover a looping strip of the first clip in its place. */
/**
 * The still, and on hover the clip's strip, played over the clip's length. A
 * real strip is rendered the first time it's asked for (a second or two), so
 * the still stays until it has arrived.
 */
function StripThumb({ strip, children }: { strip: NonNullable<Asset["strip"]>; children: ReactNode }) {
  const [hover, setHover] = useState(false);
  const [ready, setReady] = useState(false);
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!hover || ready) return;
    let live = true;
    const img = new Image();
    img.onload = () => live && setReady(true);
    img.src = strip.src;
    return () => {
      live = false;
    };
  }, [hover, ready, strip.src]);
  const step = strip.duration ? (strip.duration * 1000) / strip.frames : 1000 / 12;
  const playing = hover && ready;
  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(() => setFrame((f) => (f + 1) % strip.frames), step);
    return () => window.clearTimeout(id);
  }, [playing, frame, step, strip.frames]);
  return (
    <span className="block size-full" onPointerEnter={() => { setFrame(0); setHover(true); }} onPointerLeave={() => setHover(false)}>
      {!playing ? (
        children
      ) : (
        <span className="flex size-full items-center justify-center">
          {/* square frames fit the card's height (it's wider than tall); the sample's 4:3 fit its width */}
          <span aria-hidden className={cn("block bg-no-repeat", strip.aspect === 1 ? "h-full max-w-full" : "max-h-full w-full")} data-strip title={strip.clip}
            style={{ aspectRatio: String(strip.aspect ?? 4 / 3), backgroundImage: `url(${strip.src})`, backgroundSize: `${strip.frames * 100}% 100%`, backgroundPosition: `${(frame / (strip.frames - 1)) * 100}% 0` }} />
        </span>
      )}
    </span>
  );
}

/** Where a video's card frame is taken from: just past the start, which is often black. */
const POSTER_AT = 0.5;

/**
 * A video as its own preview: a frame from just past its start, played
 * (muted, looping) while the pointer is on it, with its length on a chip.
 * Only its metadata and first frames load until then (bytes come by Range).
 */
function VideoThumb({ src, format }: { src: string; format: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const [length, setLength] = useState<number>();
  return (
    <span className="relative block size-full bg-black/80"
      onPointerEnter={() => {
        const v = ref.current;
        if (!v || state !== "ok") return;
        v.currentTime = 0;
        void v.play().catch(() => {});
      }}
      onPointerLeave={() => {
        const v = ref.current;
        if (!v) return;
        v.pause();
        v.currentTime = Math.min(POSTER_AT, v.duration || POSTER_AT);
      }}>
      {state !== "ok" && (
        <span className={cn("absolute inset-0 flex flex-col items-center justify-center gap-1 bg-viewport-bg text-micro text-faint", state === "loading" && "animate-pulse")}>
          <Play className="size-4" />{state === "loading" ? "loading…" : `this browser can't play this .${format}`}
        </span>
      )}
      <video ref={ref} src={`${src}#t=${POSTER_AT}`} muted loop playsInline preload="metadata" data-card-video
        onLoadedMetadata={(e) => setLength(e.currentTarget.duration)} onLoadedData={() => setState("ok")} onError={() => setState("failed")}
        className={cn("size-full object-contain", state !== "ok" && "opacity-0")} />
      {length !== undefined && Number.isFinite(length) && (
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-bg/90 px-1.5 font-mono text-[10.5px] text-text tabular-nums shadow-sm">
          <Play className="size-2.5 fill-current" />{clock(length)}
        </span>
      )}
    </span>
  );
}

/** A real thumbnail: the server renders it the first time it's asked for, so it pulses until it arrives. */
function Thumb({ src }: { src: string }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  return (
    <span className="relative block size-full">
      {state !== "ok" && (
        <span className={cn("absolute inset-0 flex flex-col items-center justify-center gap-1 text-micro text-faint", state === "loading" && "animate-pulse bg-muted/60")}>
          <Images className="size-4" />{state === "loading" ? "rendering…" : "no thumbnail"}
        </span>
      )}
      <img src={src} alt="" loading="lazy" onLoad={() => setState("ok")} onError={() => setState("failed")} className={cn("size-full object-contain", state !== "ok" && "opacity-0")} />
    </span>
  );
}

/** No assets in any project yet. */
function Empty({ errors, onSample }: { errors: string[]; onSample: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <Box className="size-6 text-faint" />
      <div>
        <p className="text-ui font-medium">No assets yet</p>
        <p className="mt-1 text-label text-muted-foreground">Add models to a project and they show here, with their versions.</p>
      </div>
      <code className="rounded-md border border-border bg-surface px-3 py-1.5 font-mono text-label">geumul add ./models --note "first pass"</code>
      <button type="button" onClick={onSample} className="text-label text-accent hover:underline">Show sample data instead</button>
      {errors.length > 0 && <p role="alert" className="max-w-md text-micro text-red">{errors.join(" · ")}</p>}
    </div>
  );
}
