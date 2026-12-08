// A project's home: what's been going on in it, as a feed of records, newest
// first by day (GitHub's front page, read for assets). Each card says who did
// what to which thing, then the detail: the versions made, each with its
// number, still and note, after a before → after pair; the new assets, as a
// small gallery; a scene's edits, as its change list. A rename, move, removal,
// tag or restore is one line. Everything opens the model's full page, and a
// version opens it comparing with the version before; Space opens the quick
// look on the one under the pointer or focused.

import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight, Box, Clapperboard, History as HistoryIcon, SearchX } from "lucide-react";
import { assetPage, useQuickLook, type QuickLookTarget } from "@/components/asset-preview";
import { AssetThumb } from "@/components/asset-thumb";
import { EmptyState } from "@/components/empty-state";
import { SearchBox, useUrlQuery } from "@/components/search-box";
import { Button } from "@/components/ui/button";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { Select } from "@/components/ui/select";
import { cardAt, cardKind, cardStart, cardWho, folderOf, groupActivity, isRestore, tagsOf, type ActivityEvent, type AssetEvent, type Card, type CardKind, type MoveEvent } from "@/lib/activity";
import { dayLabel, localDay } from "@/lib/asset-files";
import type { Asset } from "@/lib/asset-model";
import { studioPath } from "@/lib/paths";
import { eventMatches, wordsOf } from "@/lib/search";
import { cn } from "@/lib/utils";
import { undoRow, type UndoRow } from "@/lib/api";

const WHAT: { kind: CardKind | "all"; label: string }[] = [
  { kind: "all", label: "All changes" },
  { kind: "versions", label: "Versions" },
  { kind: "added", label: "New assets" },
  { kind: "scene", label: "Scenes" },
  { kind: "line", label: "Other changes" },
];

const PAGE = 40;
/** A card lists this many versions or edits before "+N more". */
const SHOWN = 3;

const keyOf = (project: string, id: string) => `${project}/${id}`;
const nameOf = (path: string) => path.split("/").pop() ?? path;
const clockOf = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function ActivityFeed({
  events,
  assets,
  where,
  empty,
  older,
  loadingOlder = false,
}: {
  events: ActivityEvent[];
  /** The assets the events are about, to show and open them. */
  assets: Asset[];
  /** The project's name; absent across every project, where each card says its project. */
  where?: string;
  empty?: ReactNode;
  /** Asks for the next page of older events; absent when there are none. */
  older?: () => void;
  loadingOlder?: boolean;
}) {
  const [who, setWho] = useState("");
  const [what, setWhat] = useState<CardKind | "all">("all");
  const [count, setCount] = useState(PAGE);
  const quick = useQuickLook();

  const [query, setQuery] = useUrlQuery();

  const byKey = useMemo(() => new Map(assets.map((a) => [keyOf(a.place, a.id), a])), [assets]);
  const people = useMemo(() => [...new Set(events.filter((e) => e.by).map((e) => `${e.agent ? "@" : ""}${e.by}`))].sort((a, b) => Number(a.startsWith("@")) - Number(b.startsWith("@")) || a.localeCompare(b)), [events]);
  // The search picks the changes, then they're grouped: a card for a model shows the versions that match.
  const cards = useMemo(() => {
    const words = wordsOf(query);
    return groupActivity(words.length ? events.filter((e) => eventMatches(words, e, e.kind === "asset" ? byKey.get(keyOf(e.project, e.id)) : undefined)) : events);
  }, [events, query, byKey]);
  const shown = useMemo(() => cards.filter((c) => (!who || cardWho(c) === who) && (what === "all" || cardKind(c) === what)), [cards, who, what]);
  const days = useMemo(() => {
    const out: { label: string; cards: Card[] }[] = [];
    for (const c of shown.slice(0, count)) {
      const label = dayLabel(localDay(new Date(cardAt(c))));
      const last = out[out.length - 1];
      if (last?.label === label) last.cards.push(c);
      else out.push({ label, cards: [c] });
    }
    return out;
  }, [shown, count]);

  if (events.length === 0)
    return empty ?? <EmptyState icon={HistoryIcon} className="h-full" title={where ? `No changes in ${where} yet` : "No changes yet"} />;

  // where an event's model opens: its full page at that version (comparing with the one before, or with `compare`), and Space's quick look
  const go = (e: AssetEvent, compare: boolean | number = false): Go | null => {
    const asset = byKey.get(keyOf(e.project, e.id));
    if (!asset) return null;
    const v = e.v ?? asset.head.v;
    const before = typeof compare === "number" ? compare : compare && v > 1 ? v - 1 : undefined;
    return { to: assetPage(asset, { v, compare: before }), ...quick.target({ asset, v, compare: before }) };
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <SearchBox label="Search changes" placeholder="Search names, paths, tags, people, notes" value={query} onChange={setQuery} />
        <Select aria-label="What changed" value={what} onChange={(e) => setWhat(e.target.value as CardKind | "all")} size="xs">
          {WHAT.map((w) => (
            <option key={w.kind} value={w.kind}>
              {w.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Changed by" value={who} onChange={(e) => setWho(e.target.value)} size="xs">
          <option value="">Anyone</option>
          {people.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <span className="ml-auto tabular text-micro text-faint">
          {shown.length.toLocaleString()} {shown.length === 1 ? "change" : "changes"}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-6">
          {days.map((d) => (
            <section key={d.label} aria-label={d.label}>
              <h3 className="mb-2 text-micro font-medium text-muted-foreground">{d.label}</h3>
              <ol className="flex flex-col gap-2.5">
                {d.cards.map((c) => (
                  <li key={c.key}>
                    <CardView card={c} byKey={byKey} across={!where} go={go} />
                  </li>
                ))}
              </ol>
            </section>
          ))}
          {shown.length === 0 && (
            <EmptyState
              icon={SearchX}
              title="No changes match"
              action={
                query ? (
                  <Button variant="outline" size="xs" onClick={() => setQuery("")}>
                    Clear the search
                  </Button>
                ) : undefined
              }
            />
          )}
          {count < shown.length && (
            <Button variant="outline" size="xs" className="self-center" onClick={() => setCount((n) => n + PAGE)}>
              Show {Math.min(PAGE, shown.length - count)} more of {(shown.length - count).toLocaleString()}
            </Button>
          )}
          {count >= shown.length && older && (
            <Button variant="outline" size="xs" className="self-center" disabled={loadingOlder} onClick={older}>
              {loadingOlder ? "Loading…" : "Show older"}
            </Button>
          )}
        </div>
      </div>
      {quick.window}
    </div>
  );
}

/** Where a model in the feed goes on a click, and what Space needs. */
type Go = { to: string } & QuickLookTarget;

/** A link to the model, or (when it's not on the list, say removed since) the same, inert. */
function To({ go, className, title, label, children }: { go: Go | null; className: string; title?: string; label?: string; children: ReactNode }) {
  if (!go) return <span className={className} title={title}>{children}</span>;
  const { to, ...quick } = go;
  return <Link to={to} {...quick} className={className} title={title} aria-label={label}>{children}</Link>;
}

/** Rows undone this session, by project and row: an undo changes the project, the feed
 *  refetches and its cards are drawn again, and they should still say "Undone". */
const undone = new Set<string>();

/** What a card's Undo takes back: its newest version, a model's or a scene's, or a move; null where there's nothing to. */
export function undoOf(c: Card): UndoRow | null {
  if (c.kind === "line" && c.events[0].kind === "move") return { kind: "move", id: c.events[0].id };
  const e = c.events[0];
  if (e.kind === "asset" && (c.kind === "versions" || (c.kind === "line" && e.op === "version"))) {
    return e.v === undefined ? null : { kind: "asset", id: e.id, v: e.v };
  }
  if (c.kind === "scene") {
    const v = c.events.find((e) => e.v !== undefined)?.v;
    return v === undefined ? null : { kind: "scene", scene: c.scene, v };
  }
  return null;
}

function CardView({ card: c, byKey, across, go }: { card: Card; byKey: Map<string, Asset>; across: boolean; go: (e: AssetEvent, compare?: boolean | number) => Go | null }) {
  const who = cardWho(c);
  const project = c.events[0].project;
  // an edit made outside Geumul, seen afterwards: nobody in Geumul made it
  const outside = c.kind === "scene" && c.events.some((e) => e.via === "disk");
  // Undo takes the card's newest version back with a new one; the server refuses, saying why, when something changed since
  // a model's Undo only on its newest version's card: the server refuses the rest, so no button that can only fail
  const found = undoOf(c);
  const newest = found?.kind === "asset" ? byKey.get(keyOf(project, found.id))?.count : undefined;
  const row = found?.kind === "asset" && newest !== found.v ? null : found;
  const rowKey = row && JSON.stringify([project, row]);
  const [undo, setUndo] = useState<{ busy?: boolean; done?: boolean; refused?: string }>(() => (rowKey && undone.has(rowKey) ? { done: true } : {}));
  const takeBack = () => {
    if (!row || !rowKey) return;
    setUndo({ busy: true });
    undoRow(project, row).then(
      () => {
        undone.add(rowKey);
        setUndo({ done: true });
      },
      (e: unknown) => setUndo({ refused: e instanceof Error ? e.message : String(e) }),
    );
  };
  // a version's Undo names it ("Undo v3"); a move's is plain, its line says what moved
  const undoLabel = !row ? "" : row.kind === "move" ? `Undo the move of ${(c.events[0] as MoveEvent).moved[0]?.from ?? "nothing"}` : `Undo v${row.v} of ${row.kind === "scene" ? row.scene : nameOf((c.events[0] as AssetEvent).path)}`;
  const undoButton = row && (
    undo.done ? (
      <span className="flex-shrink-0 text-micro text-faint">Undone</span>
    ) : (
      <button type="button" onClick={takeBack} disabled={undo.busy} aria-label={undoLabel}
        className="flex-shrink-0 rounded px-1.5 text-micro text-muted-foreground hover:bg-hairline hover:text-text disabled:opacity-50">
        {row.kind === "move" ? "Undo" : `Undo v${row.v}`}
      </button>
    )
  );
  const refused = undo.refused && <p role="alert" className="px-3 py-1.5 text-micro text-red">{undo.refused}</p>;
  const time = cardAt(c) - cardStart(c) > 60_000 ? `${clockOf(cardStart(c))}–${clockOf(cardAt(c))}` : clockOf(cardAt(c));
  const head = (verb: ReactNode, body?: ReactNode, line = false) => (
    <article className={cn("flex gap-2.5", line && "items-center")}>
      {outside ? (
        <span className="mt-0.5 flex size-7 flex-shrink-0 items-center justify-center rounded-full border border-border">
          <Clapperboard className="size-3.5 text-faint" />
        </span>
      ) : (
        <RoomAvatar name={c.by || "?"} className={cn("flex-shrink-0 rounded-full", line ? "ml-1.5 size-5 text-[8px]" : "mt-0.5 size-7 text-[10px]")} />
      )}
      <div className={cn("min-w-0 flex-1", !line && "overflow-hidden rounded-lg border border-border bg-surface")}>
        <header className={cn("flex items-baseline gap-2 text-label", !line && "border-b border-border px-3 py-2")}>
          <span className="min-w-0 flex-1 truncate">
            {!outside && <><span className="font-medium text-text">{who}</span> </>}<span className="text-muted-foreground">{verb}</span>
            {across && <span className="text-faint"> · {project}</span>}
          </span>
          {undoButton}
          <time dateTime={new Date(cardAt(c)).toISOString()} title={new Date(cardAt(c)).toLocaleString()} className="flex-shrink-0 tabular text-micro text-faint">
            {time}
          </time>
        </header>
        {line && refused ? <div className="-mx-3">{refused}</div> : null}
        {body}
        {!line && refused}
      </div>
    </article>
  );
  const thing = (path: string) => <code className="font-mono text-[12px] text-text">{nameOf(path)}</code>;

  if (c.kind === "versions") {
    const asset = byKey.get(keyOf(project, c.id));
    const n = c.events.length;
    const newest = c.events[0];
    const oldest = c.events[n - 1];
    const beforeV = (oldest.v ?? 1) - 1;
    const before = beforeV >= 1 ? asset?.versions?.find((v) => v.v === beforeV) : undefined;
    return head(
      <>
        {n === 1 ? <>made v{newest.v} of</> : <>added {n} versions to</>} {thing(c.path)}
      </>,
      <>
        {beforeV >= 1 && (
          <To go={go(newest, beforeV)} title={`Compare v${beforeV} with v${newest.v}`} className="flex w-full items-center gap-3 border-b border-border px-3 py-2.5 text-left hover:bg-hairline">
            <Still src={before?.thumb ?? asset?.thumb} label={`v${beforeV}`} />
            <ArrowRight className="size-4 flex-shrink-0 text-faint" />
            <Still src={newest.thumb ?? asset?.thumb} label={`v${newest.v}`} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              {n === 1 && <span className={cn("truncate text-label", newest.note ? "text-text" : "text-faint")}>{newest.note ?? "no note"}</span>}
              <span className="text-micro text-muted-foreground">Compare v{beforeV} with v{newest.v}</span>
            </span>
          </To>
        )}
        {(n > 1 || beforeV < 1) && <More items={c.events} render={(e) => (
          <To go={go(e, true)} className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-hairline">
            <span className="w-9 flex-shrink-0 font-mono text-micro text-accent">v{e.v}</span>
            <Still src={e.thumb ?? (e.v === asset?.head.v ? asset?.thumb : undefined)} small />
            <span className={cn("min-w-0 flex-1 truncate text-label", e.note ? "text-text" : "text-faint")}>{e.note ?? "no note"}</span>
            <span className="flex-shrink-0 tabular text-micro text-faint">{clockOf(e.at)}</span>
          </To>
        )} />}
      </>,
    );
  }

  if (c.kind === "added") {
    const n = c.events.length;
    return head(
      <>
        added {n === 1 ? thing(c.events[0].path) : `${n} assets`}
        {c.folder && (
          <>
            {" "}to <code className="font-mono text-[12px] text-text">{c.folder}/</code>
          </>
        )}
      </>,
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2 p-2.5">
        {c.events.slice(0, 12).map((e) => {
          const a = byKey.get(keyOf(e.project, e.id));
          return (
            <li key={e.id}>
              <To go={go(e)} label={`Open ${nameOf(e.path)}`} className="group flex w-full flex-col overflow-hidden rounded-md border border-border bg-bg text-left hover:border-border2">
                <span className="relative block aspect-[4/3] bg-viewport-bg">{a ? <AssetThumb a={a} /> : <Box className="m-auto size-5 text-faint" />}</span>
                <span className="truncate px-1.5 py-1 text-micro text-muted-foreground group-hover:text-text">{nameOf(e.path)}</span>
              </To>
            </li>
          );
        })}
        {n > 12 && <li className="flex items-center justify-center text-micro text-muted-foreground">+{n - 12} more</li>}
      </ul>,
    );
  }

  if (c.kind === "scene") {
    const scene = (
      <Link to={studioPath(project, c.scene)} className="font-mono text-[12px] text-text hover:underline">
        {c.scene}
      </Link>
    );
    const count = `${c.events.length} ${c.events.length === 1 ? "change" : "changes"}`;
    return head(
      outside ? (
        <>
          {scene} changed outside Geumul · {count}
        </>
      ) : (
        <>
          changed {scene} · {count}
        </>
      ),
      <More items={c.events} render={(e) => (
        <div className="flex items-center gap-2 px-3 py-1.5 font-mono text-micro">
          <Clapperboard className="size-3 flex-shrink-0 text-faint" />
          <span className="min-w-0 flex-1 truncate text-text">{e.path}</span>
          <span className="truncate text-faint">{show(e.from)}</span>
          <ArrowRight className="size-3 flex-shrink-0 text-faint" />
          <span className="truncate text-text">{show(e.to)}</span>
        </div>
      )} />,
    );
  }

  if (c.kind === "scene-file") {
    // nobody's recorded as doing it: the scene, and what happened to its file
    return (
      <article className="flex items-center gap-2.5">
        <span className="ml-1.5 flex size-5 flex-shrink-0 items-center justify-center">
          <Clapperboard className="size-3.5 text-faint" />
        </span>
        <span className="min-w-0 flex-1 truncate text-label">
          <Link to={studioPath(project, c.scene)} className="font-mono text-[12px] text-text hover:underline">
            {c.scene}
          </Link>{" "}
          <span className="text-muted-foreground">{c.events[0].made ? "added" : "changed on disk"}</span>
          {across && <span className="text-faint"> · {project}</span>}
        </span>
        <time dateTime={new Date(cardAt(c)).toISOString()} title={new Date(cardAt(c)).toLocaleString()} className="flex-shrink-0 tabular text-micro text-faint">
          {time}
        </time>
      </article>
    );
  }

  const e = c.events[0];
  if (e.kind === "move") return head(<MoveLine e={e} />, undefined, true);
  const name = (
    <To go={go(e)} className="font-mono text-[12px] text-text hover:underline">
      {nameOf(e.path)}
    </To>
  );
  if (c.kind === "tags") {
    const { on, off } = tagsOf(c);
    return head(
      <>
        {on.length > 0 && <>tagged {name} {on.join(" ")}</>}
        {on.length > 0 && off.length > 0 && ", and "}
        {off.length > 0 && <>took {off.join(" ")} off {on.length ? "it" : name}</>}
      </>,
      undefined,
      true,
    );
  }
  const verb =
    e.op === "version" && isRestore(e) ? <>restored {name} to {e.from} (as v{e.v})</>
    : e.op === "rename" ? <>renamed <code className="font-mono text-[12px]">{nameOf(e.was ?? "")}</code> to {name}</>
    : e.op === "move" ? <>moved {name} from <code className="font-mono text-[12px]">{folderOf(e.was ?? "") || "the top"}/</code></>
    : e.op === "remove" ? <>removed <code className="font-mono text-[12px] text-text">{nameOf(e.path)}</code></>
    : e.op === "tag" ? <>tagged {name} #{e.tag}</>
    : e.op === "untag" ? <>took #{e.tag} off {name}</>
    : <>changed {name}</>;
  return head(verb, undefined, true);
}

/** A whole move, said as one line: "moved models/props to models/furniture/props (6 files)". */
function MoveLine({ e }: { e: MoveEvent }) {
  const code = (path: string) => <code className="font-mono text-[12px] text-text">{path || "the top"}</code>;
  const first = e.moved[0];
  if (!first) return <>moved nothing</>;
  const files = e.files > 1 ? ` (${e.files} files)` : "";
  // an undo's pairs run from where things were to where they were before: "moved … back to …"
  const back = e.undoes ? " back" : "";
  const where = folderOf(first.path);
  const same = e.moved.every((m) => folderOf(m.path) === where);
  if (e.moved.length === 1) {
    const renamed = !e.undoes && folderOf(first.from) === where;
    return (
      <>
        {renamed ? "renamed" : "moved"} {code(first.from)}
        {back} to {code(first.path)}
        {files}
      </>
    );
  }
  // every one a single file: "2 files"; else what moved, and the files in it
  const loose = e.files === e.moved.length;
  return (
    <>
      moved {e.moved.length} {loose ? "files" : "items"}
      {back} to {same ? code(where) : "several folders"}
      {loose ? "" : files}
    </>
  );
}

/** The first SHOWN of a card's items, then "+N more" to see the rest. */
function More<T>({ items, render }: { items: T[]; render: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  const list = all ? items : items.slice(0, SHOWN);
  return (
    <ol className="py-1">
      {list.map((item, i) => (
        <li key={i}>{render(item)}</li>
      ))}
      {items.length > SHOWN && (
        <li>
          <button type="button" onClick={() => setAll((x) => !x)} className="px-3 py-1 text-micro text-accent hover:underline">
            {all ? "Show fewer" : `+${items.length - SHOWN} more`}
          </button>
        </li>
      )}
    </ol>
  );
}

/** A version's still, framed; a box when there isn't one. */
function Still({ src, label, small = false }: { src?: string | null; label?: string; small?: boolean }) {
  return (
    <span className={cn("relative flex flex-shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-viewport-bg", small ? "h-7 w-9" : "h-16 w-24")}>
      {src ? <img src={src} alt="" loading="lazy" className="size-full object-contain p-0.5" /> : <Box className="size-4 text-faint" />}
      {label && <span className="absolute bottom-0.5 left-0.5 rounded bg-bg/85 px-1 font-mono text-[10px] text-muted-foreground">{label}</span>}
    </span>
  );
}

function show(v: unknown): string {
  if (v === undefined) return "—";
  return typeof v === "string" ? v : JSON.stringify(v);
}
