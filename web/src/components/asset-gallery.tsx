// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/files/room-files.tsx (mycelium-io/
// mycelium 3b7a7013), read for assets: the Library, across every project or
// in one. Thumbnails newest first, grouped by day, each saying who made its
// newest version, when, its size, and where it stands among its versions.
// Clicking one opens its full page (the viewer, with its versions and
// threads); Space opens the quick look on the card under the pointer or
// focused, whose arrows step through the gallery as it's filtered. Back from a
// full page finds the gallery as it was left: its search, how far it was
// drawn, and where it was scrolled. Several can be selected to act on together.
//
// It draws the newest {@link PAGE} assets and adds the next page as you scroll
// near the end; the filters still search all of them, and the count says how
// many there are. A card off screen skips layout and paint, and a card's
// picture has a fixed height: the two fixes Mycelium's gallery needed in
// WebKit (see FileCard there).
//
// Changed for geumul: the kinds are an asset's; "where" is a project or one
// of your folders, and picking one goes to that project's Library (or the
// folder's); a tag from ?tag= shows as a chip; ?q= fills the search. The
// selection copies tokens or downloads, rather than deleting.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { Box, Check, Copy, Download, Search, SearchX, X } from "lucide-react";
import { AssetPreviewDialog, type Preview } from "@/components/asset-preview";
import { AssetThumb } from "@/components/asset-thumb";
import { useKeyAction, useKeyScope } from "@/components/keymap-provider";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { bytes, tokenOf, type Asset } from "@/lib/asset-model";
import {
  KINDS,
  NO_FILTER,
  filterAssets,
  groupByDay,
  isFiltered,
  posterOf,
  postersIn,
  versionsLabel,
  type AssetFilter,
  type Where,
} from "@/lib/asset-files";
import { projectPath } from "@/lib/paths";
import type { Place } from "@/lib/places";
import { useProjectFolders } from "@/lib/project-folders";
import { cn } from "@/lib/utils";

/** How many assets the gallery draws at first, and adds each time you near its end. */
export const PAGE = 60;

/** `Where` as a select's value, and back. */
function whereValue(where: Where): string {
  if (where === "any") return "any";
  return "project" in where ? `project:${where.project}` : `folder:${where.folder}`;
}
function whereFrom(value: string): Where {
  if (value.startsWith("project:")) return { project: value.slice(8) };
  if (value.startsWith("folder:")) return { folder: value.slice(7) };
  return "any";
}

interface Props {
  assets: Asset[];
  places: Place[];
  /** Fixed by the page: one project (its Library) or one of your folders. */
  where: Where;
  loading?: boolean;
  /** Shown when there are no assets at all (not when a filter leaves none). */
  empty: React.ReactNode;
}

/** Where a gallery was left, by history entry: Back from a model's page returns to it. */
interface Left {
  filter: AssetFilter;
  count: number;
  top: number;
}
const leftKey = (entry: string) => `geumul:library:${entry}`;
function readLeft(entry: string): Left | null {
  try {
    const raw = sessionStorage.getItem(leftKey(entry));
    return raw ? (JSON.parse(raw) as Left) : null;
  } catch {
    return null;
  }
}

export function AssetGallery({ assets, places, where, loading, empty }: Props) {
  const navigate = useNavigate();
  // by history entry and page: a tab's first entry is always "default", whichever page it is
  const at = useLocation();
  const entry = `${at.key}|${at.pathname}${at.search}`;
  const [left] = useState(() => readLeft(entry));
  const { layout } = useProjectFolders();
  const [filter, setFilterState] = useState<AssetFilter>(left?.filter ?? NO_FILTER);
  const [count, setCount] = useState(left?.count ?? PAGE);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copied, setCopied] = useState(false);
  // A new filter starts again from the newest page.
  const setFilter = (next: AssetFilter) => {
    setFilterState(next);
    setCount(PAGE);
  };

  // ?tag=hero and ?q=walk (the palette's tags, a shared link) set the filter each time they change.
  const [params] = useSearchParams();
  const asked = `${params.get("tag") ?? ""}\n${params.get("q") ?? ""}`;
  const [applied, setApplied] = useState<string | undefined>(left ? asked : undefined);
  if (applied !== asked) {
    setApplied(asked);
    setFilterState((f) => ({ ...f, tag: params.get("tag") || null, query: params.get("q") ?? f.query }));
    setCount(PAGE);
  }

  const full = useMemo(() => ({ ...filter, where }), [filter, where]);
  // What the page holds before the filters: the count's "of".
  const inScope = useMemo(() => filterAssets(assets, { ...NO_FILTER, where }, layout), [assets, where, layout]);
  const shown = useMemo(() => filterAssets(assets, full, layout), [assets, full, layout]);
  const drawn = useMemo(() => shown.slice(0, count), [shown, count]);
  const groups = useMemo(() => groupByDay(drawn), [drawn]);
  const more = drawn.length < shown.length;
  const end = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || !more || typeof IntersectionObserver === "undefined") return;
    // Well before the end comes into view, so the next page is there when it
    // does. Watched from the gallery's own scroller: a margin only reaches
    // that far past the root it's given, and the window isn't what scrolls.
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setCount((n) => n + PAGE);
      },
      { root: viewport.current, rootMargin: "600px 0px" },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [more, drawn.length]);
  // Remember where it's left, for Back: on each scroll and as it goes. The
  // scroll is read as it happens: by the time the page goes, its scroller is
  // out of the document and reads 0.
  const state = useRef({ filter, count, top: left?.top ?? 0 });
  useEffect(() => {
    state.current = { ...state.current, filter, count };
  }, [filter, count]);
  useEffect(() => {
    const el = viewport.current;
    const save = () => {
      try {
        sessionStorage.setItem(leftKey(entry), JSON.stringify(state.current satisfies Left));
      } catch {
        // storage full or off: Back starts at the top
      }
    };
    const scrolled = () => {
      state.current = { ...state.current, top: el?.scrollTop ?? 0 };
      save();
    };
    el?.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      el?.removeEventListener("scroll", scrolled);
      save();
    };
  }, [entry]);
  // ...and back there once the cards it showed are drawn again (the assets arrive project by project)
  const restored = useRef(!left?.top);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (restored.current || !el || drawn.length === 0) return;
    if (el.scrollHeight - el.clientHeight < left!.top && (loading || drawn.length < left!.count)) return;
    restored.current = true;
    // The page settles for a moment after it comes back (cards not yet drawn
    // count at a guessed height, the asset list refreshes), so hold the place
    // while its size changes, until the person scrolls themselves.
    const top = left!.top;
    const hold = () => {
      el.scrollTop = top;
    };
    const content = el.firstElementChild;
    const sizes = typeof ResizeObserver === "undefined" || !content ? null : new ResizeObserver(hold);
    if (content) sizes?.observe(content);
    const stop = () => {
      sizes?.disconnect();
      for (const ev of ["wheel", "touchstart", "keydown", "pointerdown"]) el.removeEventListener(ev, stop);
    };
    for (const ev of ["wheel", "touchstart", "keydown", "pointerdown"]) el.addEventListener(ev, stop, { passive: true });
    hold();
    window.setTimeout(stop, 2000);
  }, [drawn.length, left, loading]);

  // Space: the quick look, on the card under the pointer, or the one focused
  useKeyScope("library");
  const pointed = useRef<Asset | null>(null);
  useKeyAction("library.quicklook", () => {
    if (preview || !pointed.current) return false;
    setPreview({ asset: pointed.current });
  });

  const posters = useMemo(() => postersIn(inScope), [inScope]);
  const keyOf = (a: Asset) => `${a.slug}/${a.id}`;
  const chosen = shown.filter((a) => selected.has(keyOf(a)));

  const toggle = (key: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const downloadChosen = () => {
    // One link per file; the browser may ask once whether this page can save several files.
    for (const a of chosen) {
      if (!a.head.src) continue;
      const link = document.createElement("a");
      link.href = a.head.src;
      link.download = a.path.split("/").pop() ?? a.name;
      link.click();
    }
  };
  const copyTokens = () => {
    void navigator.clipboard?.writeText(chosen.map((a) => tokenOf(a, a.head.hash)).join("\n"));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  // Picking a project or a folder goes there: the rail follows.
  const goWhere = (w: Where) => {
    if (w === "any") navigate("/library");
    else if ("project" in w) navigate(projectPath(w.project, "library"));
    else navigate(`/library?in=${encodeURIComponent(w.folder)}`);
  };

  // / goes to the search, from anywhere on the page
  const searchRef = useRef<HTMLInputElement>(null);
  useKeyAction("search.focus", () => searchRef.current?.focus());

  if (!loading && inScope.length === 0 && !isFiltered(filter)) return <>{empty}</>;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <label className="flex h-7 min-w-40 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-label focus-within:border-accent">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            ref={searchRef}
            type="search"
            aria-label="Search assets"
            placeholder="Search names, paths, tags, clips"
            value={filter.query}
            onChange={(e) => setFilter({ ...filter, query: e.target.value })}
            className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
          />
        </label>
        {filter.tag && (
          <button
            type="button"
            onClick={() => setFilter({ ...filter, tag: null })}
            aria-label={`Stop filtering by #${filter.tag}`}
            className="flex h-7 items-center gap-1 rounded-md border border-accent bg-accent-soft px-2 text-label text-text"
          >
            #{filter.tag}
            <X className="size-3" />
          </button>
        )}
        <Select aria-label="Kind of asset" value={filter.kind} onChange={(e) => setFilter({ ...filter, kind: e.target.value as AssetFilter["kind"] })} size="xs">
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Made by" value={filter.by ?? ""} onChange={(e) => setFilter({ ...filter, by: e.target.value || null })} size="xs">
          <option value="">Anyone</option>
          {posters.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <Select aria-label="In" value={whereValue(where)} onChange={(e) => goWhere(whereFrom(e.target.value))} size="xs" className="max-w-56">
          <option value="any">Anywhere</option>
          {layout.folders.length > 0 && (
            <optgroup label="Your folders">
              {layout.folders.map((f) => (
                <option key={f.id} value={`folder:${f.id}`}>
                  {f.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Projects">
            {places
              .filter((p) => !p.project.missing)
              .map((p) => (
                <option key={p.place} value={`project:${p.place}`}>
                  {p.name}
                </option>
              ))}
          </optgroup>
        </Select>
        <span className="ml-auto tabular text-micro text-muted-foreground">
          {shown.length === inScope.length ? `${inScope.length.toLocaleString()} assets` : `${shown.length.toLocaleString()} of ${inScope.length.toLocaleString()}`}
        </span>
      </div>

      {selected.size > 0 && (
        <div role="toolbar" aria-label="Selected assets" className="flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
          <span className="text-label text-text">{selected.size} selected</span>
          <Button variant="outline" size="xs" onClick={copyTokens}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy links"}
          </Button>
          <Button variant="outline" size="xs" onClick={downloadChosen}>
            <Download className="size-3.5" /> Download
          </Button>
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setSelected(new Set())}>
            <X className="size-3.5" /> Clear
          </Button>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1" viewportRef={viewport}>
        {shown.length === 0 && !loading ? (
          <EmptyState
            icon={SearchX}
            title="No assets match these filters"
            action={
              <Button variant="outline" size="xs" onClick={() => setFilter(NO_FILTER)}>
                Clear the filters
              </Button>
            }
          />
        ) : shown.length === 0 ? (
          <p className="px-3 py-3 text-label text-faint">Reading each project&apos;s assets…</p>
        ) : (
          <div className="flex flex-col gap-5 px-3 py-3" data-library-grid>
            {groups.map((g) => (
              <section key={g.day} aria-label={g.label}>
                <h3 className="mb-2 text-micro font-medium text-muted-foreground">{g.label}</h3>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
                  {g.assets.map((a) => (
                    <AssetCard
                      key={keyOf(a)}
                      a={a}
                      selected={selected.has(keyOf(a))}
                      selecting={selected.size > 0}
                      onSelect={(on) => toggle(keyOf(a), on)}
                      onPoint={(on) => (pointed.current = on ? a : pointed.current === a ? null : pointed.current)}
                      onQuickLook={() => setPreview({ asset: a })}
                      inProject={where !== "any" && "project" in where}
                    />
                  ))}
                </ul>
              </section>
            ))}
            {more && (
              <div ref={end} className="py-2 text-center text-micro text-faint">
                {(shown.length - drawn.length).toLocaleString()} more
              </div>
            )}
          </div>
        )}
      </ScrollArea>

      <AssetPreviewDialog preview={preview} onClose={() => setPreview(null)} set={shown} onShow={(asset) => setPreview({ asset })} />
    </div>
  );
}

/**
 * One asset's card: its picture (a click opens its full page, or the preview
 * window when given `onOpen`), its name, who made its newest version, when and
 * how big, and a link to its versions that says where it stands among them.
 */
export function AssetCard({
  a,
  selected = false,
  selecting = false,
  onSelect,
  onOpen,
  onPoint,
  onQuickLook,
  inProject = false,
  as: Tag = "li",
}: {
  a: Asset;
  selected?: boolean;
  /** Something is selected, so every card shows its checkbox. */
  selecting?: boolean;
  onSelect?: (on: boolean) => void;
  /** Open the preview window (on its Versions, from the versions line); without it the card links to the viewer's page. */
  onOpen?: (tab?: "versions") => void;
  /** The pointer or the focus came onto the card (true) or left it: the card Space opens. */
  onPoint?: (on: boolean) => void;
  /** Space on the card's links (the keymap leaves Space on a link to the browser). */
  onQuickLook?: () => void;
  /** Drawn in its project's own Library, so it needn't say which. */
  inProject?: boolean;
  as?: "li" | "div";
}) {
  const time = new Date(a.head.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const who = posterOf(a);
  const picture = (
    <>
      <AssetThumb a={a} />
      <span className="pointer-events-none absolute top-1.5 right-1.5 flex gap-1">
        {a.disk && a.disk !== "ok" && (
          <span
            title={a.disk === "changed" ? "Changed since the newest version" : "The file isn't on disk"}
            className={cn("rounded px-1 text-[10.5px] shadow-sm", a.disk === "changed" ? "bg-yellow/15 text-yellow" : "bg-red/15 text-red")}
          >
            {a.disk === "changed" ? "changed on disk" : "missing"}
          </span>
        )}
      </span>
      {a.clips && (
        <span title={a.clips.map((c) => c.name).join(", ")} className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-bg/90 px-1.5 text-[10.5px] text-text shadow-sm">
          {a.clips.length} clip{a.clips.length === 1 ? "" : "s"}
        </span>
      )}
    </>
  );
  // A fixed height, not an aspect ratio: WebKit laid the whole grid out again
  // for each card scrolled into view when its box took its height from its width.
  const pictureClass = "relative flex h-[7.5rem] items-center justify-center overflow-hidden bg-viewport-bg outline-none focus-visible:ring-2 focus-visible:ring-accent/40";
  return (
    <Tag
      onPointerEnter={onPoint && (() => onPoint(true))}
      onPointerLeave={onPoint && (() => onPoint(false))}
      onFocus={onPoint && (() => onPoint(true))}
      onKeyDown={onQuickLook && ((e: React.KeyboardEvent) => {
        if (e.key !== " " || (e.target as HTMLElement).tagName !== "A") return;
        e.preventDefault();
        onQuickLook();
      })}
      onBlur={onPoint && ((e: React.FocusEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && onPoint(false))}
      className={cn(
        // A card off screen skips layout and paint; `auto` keeps each card's
        // last drawn size once it has one.
        "[contain-intrinsic-size:auto_206px] [content-visibility:auto]",
        "group relative flex flex-col overflow-hidden rounded-lg border bg-surface transition-colors",
        selected ? "border-accent ring-1 ring-accent" : "border-border hover:border-border2",
      )}
    >
      {onOpen ? (
        <button type="button" onClick={() => onOpen()} aria-label={`Preview ${a.name}`} className={pictureClass}>
          {picture}
        </button>
      ) : (
        <Link to={pageOf(a)} aria-label={`Open ${a.name}`} className={pictureClass}>
          {picture}
        </Link>
      )}
      {onSelect && (
        <span
          className={cn(
            "absolute top-1.5 left-1.5 rounded bg-bg/80 p-0.5 transition-opacity",
            selected || selecting ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
          )}
        >
          <Checkbox checked={selected} onCheckedChange={(on) => onSelect(Boolean(on))} aria-label={`Select ${a.name}`} />
        </span>
      )}
      <div className="flex min-w-0 flex-col gap-0.5 border-t border-border px-2 py-1.5">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-label text-text" title={a.path}>
            {a.name}
          </span>
          <span className="ml-auto flex-shrink-0 font-mono text-[10.5px] text-faint">.{a.format}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1 tabular text-micro text-muted-foreground">
          <RoomAvatar name={a.head.by || "?"} className="size-3.5 rounded-full text-[6.5px]" />
          <span className="truncate">
            {who} · {time} · {bytes(a.head.bytes)}
          </span>
        </span>
        {onOpen ? (
          <button type="button" onClick={() => onOpen("versions")} title="Versions" className="truncate text-left text-micro text-accent hover:underline">
            {versionsLabel(a)}
            {!inProject && <span className="text-faint"> · {a.project}</span>}
          </button>
        ) : (
          <Link to={versionsTo(a)} title="Versions" className="truncate text-left text-micro text-accent hover:underline">
            {versionsLabel(a)}
            {!inProject && <span className="text-faint"> · {a.project}</span>}
          </Link>
        )}
      </div>
    </Tag>
  );
}

/** An asset's full page, and the same opened on its Versions. */
const pageOf = (a: Asset) => a.to || `/view/${encodeURIComponent(a.slug)}?asset=${encodeURIComponent(a.id)}`;
const versionsTo = (a: Asset) => `${pageOf(a)}${pageOf(a).includes("?") ? "&" : "?"}tab=versions`;

/** No assets yet: how to add some. */
export function NoAssets({ errors = [], where }: { errors?: string[]; where?: string }) {
  return (
    <EmptyState
      icon={Box}
      className="h-full bg-bg"
      title={where ? `No assets in ${where} yet` : "No assets yet"}
      description={
        <>
          Add them with <code className="font-mono text-micro">geumul add ./models</code>
          {errors.length > 0 && <span role="alert" className="mt-2 block text-red">{errors.join(" · ")}</span>}
        </>
      }
    />
  );
}
