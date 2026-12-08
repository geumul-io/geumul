// A project's activity, as its home page shows it: every change is an event,
// and events become cards the way GitHub's feed merges pushes. The same person
// changing the same thing within a stretch of time is one card ("@coder added
// 14 versions to chair.glb"), with the versions listed inside; new assets in
// one folder are one card with a small gallery; a scene's edits are one card
// with the change list; a rename, move, removal, tag or restore is a line.
//
// The events are what GET /api/projects/:p/activity returns (the asset log's
// lines, and the scene change log's), newest first, a page at a time:
// useActivity reads them, for one project or for all of them.

import { useCallback, useEffect, useMemo, useState } from "react";
import { isAgentWho, type Who } from "@/scene/changes.ts";

export type AssetOp = "add" | "version" | "tag" | "untag" | "rename" | "move" | "remove";

export type ActivityEvent =
  | {
      kind: "asset";
      op: AssetOp;
      /** The project it's in (its place). */
      project: string;
      /** The asset's id. */
      id: string;
      /** Epoch ms. */
      at: number;
      /** A person's name, or an agent's handle. */
      by: string;
      agent: boolean;
      /** The asset's path now (for a rename or move, the new one). */
      path: string;
      /** A rename's or move's old path. */
      was?: string;
      v?: number;
      /** Where a version came from: "disk", or "v3" for a restore. */
      from?: string;
      note?: string;
      tag?: string;
      /** This version's still. */
      thumb?: string | null;
      bytes?: number;
    }
  | {
      kind: "scene";
      project: string;
      scene: string;
      at: number;
      by: string;
      agent: boolean;
      /** What changed, by path: "objects.net.at". */
      path: string;
      from: unknown;
      to: unknown;
      /** The version (save) it was part of. */
      v?: number;
      /** "disk": changed outside Geumul and seen afterwards; nobody in Geumul made it, whatever `by` says. */
      via?: string;
    }
  | {
      /** A scene made, or changed on disk without geumul: nobody's recorded as doing it. */
      kind: "scene-file";
      project: string;
      scene: string;
      at: number;
      /** It has no changes yet: it's new. */
      made: boolean;
      by: "";
      agent: false;
    }
  | {
      /** A whole move (geumul mv, the Library): one line, whatever it moved. */
      kind: "move";
      project: string;
      /** The move's id. */
      id: string;
      at: number;
      by: string;
      agent: boolean;
      /** What moved on disk, from the project's top. */
      moved: { from: string; path: string }[];
      /** How many files moved, those in folders counted. */
      files: number;
      /** The move this one undid. */
      undoes?: string;
    };

export type AssetEvent = Extract<ActivityEvent, { kind: "asset" }>;
export type SceneEvent = Extract<ActivityEvent, { kind: "scene" }>;
export type MoveEvent = Extract<ActivityEvent, { kind: "move" }>;
export type SceneFileEvent = Extract<ActivityEvent, { kind: "scene-file" }>;

/** What a card is about, for the "what" filter. */
export type CardKind = "versions" | "added" | "scene" | "line";

export type Card =
  /** One asset's new versions, by one person. */
  | { kind: "versions"; key: string; by: string; agent: boolean; id: string; path: string; events: AssetEvent[] }
  /** New assets in one folder, by one person. */
  | { kind: "added"; key: string; by: string; agent: boolean; folder: string; events: AssetEvent[] }
  /** One scene's edits, by one person. */
  | { kind: "scene"; key: string; by: string; agent: boolean; scene: string; events: SceneEvent[] }
  /** One asset's tags put on or taken off, by one person: one line. */
  | { kind: "tags"; key: string; by: string; agent: boolean; id: string; path: string; events: AssetEvent[] }
  /** A rename, move, removal or restore: one line. */
  | { kind: "line"; key: string; by: string; agent: boolean; events: [AssetEvent | MoveEvent] }
  /** A scene made, or changed on disk: one line, by nobody recorded. */
  | { kind: "scene-file"; key: string; by: ""; agent: false; scene: string; events: [SceneFileEvent] };

/** Changes this far apart, or more, start a new card. */
export const BURST_GAP_MS = 2 * 60 * 60 * 1000;

export const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A version made from an older one: `from` names it ("v3"). */
export const isRestore = (e: AssetEvent) => e.op === "version" && /^v\d+$/.test(e.from ?? "");

/** The "what" filter's kind for a card: a scene made or changed on disk is a scene's. */
export const cardKind = (c: Card): CardKind => (c.kind === "scene-file" ? "scene" : c.kind === "tags" ? "line" : c.kind);

// A version is its own card, a scene's or a model's: Undo takes back one version, so a card
// holds exactly what its Undo takes back (and Julia reads the stream as it happened).
function slot(e: ActivityEvent): { kind: Card["kind"]; on: string } {
  if (e.kind === "scene-file") return { kind: "scene-file", on: e.scene };
  if (e.kind === "scene") return { kind: "scene", on: `${e.scene}@v${e.v ?? ""}` };
  if (e.kind === "move") return { kind: "line", on: "" };
  if (e.op === "add") return { kind: "added", on: folderOf(e.path) };
  if (e.op === "version" && !isRestore(e)) return { kind: "versions", on: `${e.id}@v${e.v ?? ""}` };
  if (e.op === "tag" || e.op === "untag") return { kind: "tags", on: e.id };
  return { kind: "line", on: "" };
}

const localDay = (ms: number) => new Date(ms).toDateString();

/**
 * Events (any order) as cards, newest first. An event joins the open card of
 * the same person, kind and thing when it's on the same day and within
 * BURST_GAP_MS of that card's oldest event, even if other changes came in
 * between; otherwise it starts a card. A card's events are newest first.
 */
export function groupActivity(events: ActivityEvent[], gap = BURST_GAP_MS): Card[] {
  const sorted = [...events].sort((a, b) => b.at - a.at);
  const cards: Card[] = [];
  const open = new Map<string, Card>();
  for (const e of sorted) {
    const { kind, on } = slot(e);
    const who = `${e.agent ? "@" : ""}${e.by}`;
    const join = `${kind}\u0000${who}\u0000${e.project}\u0000${on}`;
    const card = kind === "line" || kind === "scene-file" ? undefined : open.get(join);
    const oldest = card?.events[card.events.length - 1];
    if (card && oldest && oldest.at - e.at <= gap && localDay(oldest.at) === localDay(e.at)) {
      (card.events as ActivityEvent[]).push(e);
      continue;
    }
    const key = `${join}\u0000${e.at}\u0000${cards.length}`;
    let made: Card;
    if (e.kind === "scene-file") made = { kind: "scene-file", key, by: "", agent: false, scene: e.scene, events: [e] };
    else if (e.kind === "scene") made = { kind: "scene", key, by: e.by, agent: e.agent, scene: e.scene, events: [e] };
    else if (e.kind === "move") made = { kind: "line", key, by: e.by, agent: e.agent, events: [e] };
    else if (kind === "added") made = { kind: "added", key, by: e.by, agent: e.agent, folder: on, events: [e] };
    else if (kind === "versions") made = { kind: "versions", key, by: e.by, agent: e.agent, id: e.id, path: e.path, events: [e] };
    else if (kind === "tags") made = { kind: "tags", key, by: e.by, agent: e.agent, id: e.id, path: e.path, events: [e] };
    else made = { kind: "line", key, by: e.by, agent: e.agent, events: [e] };
    cards.push(made);
    if (kind !== "line" && kind !== "scene-file") open.set(join, made);
  }
  return cards;
}

/** A tags card's tags in the order they changed: those put on, and those taken off. */
export function tagsOf(c: Extract<Card, { kind: "tags" }>): { on: string[]; off: string[] } {
  const done = [...c.events].reverse();
  return { on: done.filter((e) => e.op === "tag").map((e) => `#${e.tag}`), off: done.filter((e) => e.op === "untag").map((e) => `#${e.tag}`) };
}

/** When a card happened: its newest event. */
export const cardAt = (c: Card) => c.events[0].at;
/** Its oldest event, for a burst's span ("10:02–10:40"). */
export const cardStart = (c: Card) => c.events[c.events.length - 1].at;
/** Who made it, as the feed writes them: "@coder" for an agent, a person by name. */
export const cardWho = (c: Card) => `${c.agent ? "@" : ""}${c.by}`;

// ---------- from the server ----------

/** One event as GET /api/projects/:p/activity gives it (schema/openapi.json: AssetActivity, SceneActivity). */
export type ApiEvent =
  | {
      kind: "asset";
      id: string;
      op: AssetOp;
      /** ISO 8601. */
      at: string;
      /** A person's name, or agent:<handle>. */
      by: string;
      path: string;
      was?: string;
      v?: number;
      hash?: string;
      size?: number;
      from?: string;
      note?: string;
      tag?: string;
      thumb: string | null;
    }
  | { kind: "scene"; scene: string; file: string; at: string; who: Who; path: string; from: unknown; to: unknown; v?: number; via?: string }
  | { kind: "move"; id: string; at: string; by: string; moved: { from: string; path: string }[]; files: number; undoes?: string }
  | { kind: "scene-file"; scene: string; file: string; at: string; made: boolean };

export interface ActivityPageBody {
  events: ApiEvent[];
  /** The cursor for the next page; null at the end. */
  before: string | null;
}

/** An event from the server, as the feed takes it. */
export function fromApi(e: ApiEvent, project: string): ActivityEvent {
  const at = Date.parse(e.at);
  if (e.kind === "scene-file") return { kind: "scene-file", project, scene: e.scene, at, made: e.made, by: "", agent: false };
  if (e.kind === "scene") return { kind: "scene", project, scene: e.scene, at, by: e.who.startsWith("agent:") ? e.who.slice(6) : e.who, agent: isAgentWho(e.who), path: e.path, from: e.from, to: e.to, ...(e.v !== undefined ? { v: e.v } : {}), ...(e.via ? { via: e.via } : {}) };
  const agent = e.by.startsWith("agent:");
  if (e.kind === "move") return { kind: "move", project, id: e.id, at, by: agent ? e.by.slice("agent:".length) : e.by, agent, moved: e.moved, files: e.files, undoes: e.undoes };
  return {
    kind: "asset",
    op: e.op,
    project,
    id: e.id,
    at,
    by: agent ? e.by.slice("agent:".length) : e.by,
    agent,
    path: e.path,
    was: e.was,
    v: e.v,
    from: e.from,
    note: e.note || undefined,
    tag: e.tag,
    thumb: e.thumb,
    bytes: e.size,
  };
}

/** Changes when a version comes in, so a feed asks again: useActivity's `again`. */
export function headsOf(assets: { place: string; id: string; path: string; head: { v: number } }[]): string {
  // a move or rename is news too: the path is part of it
  return assets.map((a) => `${a.place}/${a.id}@${a.head.v}:${a.path}`).join(" ");
}

/** How many events a page asks for. */
const PAGE = 100;

interface Loaded {
  events: ActivityEvent[];
  /** The next page's cursor (an ISO time), or null when there's no more. */
  before: string | null;
}

async function fetchPage(project: string, before: string | null): Promise<Loaded> {
  const q = new URLSearchParams({ limit: String(PAGE) });
  if (before) q.set("before", before);
  const r = await fetch(`/api/projects/${encodeURIComponent(project)}/activity?${q}`);
  if (!r.ok) throw new Error(`activity for ${project}: ${r.status}`);
  const body = (await r.json()) as ActivityPageBody;
  return { events: body.events.map((e) => fromApi(e, project)), before: body.before };
}

/**
 * The activity of these projects, newest first, a page at a time. Across
 * projects, only what's newer than every project's loaded part is shown, so
 * an older page from one project never leaves a gap from another. `again`
 * changes ask afresh (a new version came in).
 */
export function useActivity(
  projects: string[],
  again: unknown = null,
): { events: ActivityEvent[] | undefined; error?: string; more?: () => void; loadingMore: boolean } {
  const key = projects.join("\n");
  const [got, setGot] = useState<{ key: string; again: unknown; byProject: Map<string, Loaded>; error?: string }>();
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let live = true;
    const list = key ? key.split("\n") : [];
    // One project failing (a missing folder answers 404) leaves the others' activity.
    const errors: string[] = [];
    const page = (p: string) =>
      fetchPage(p, null).catch((e: Error): Loaded => {
        errors.push(e.message);
        return { events: [], before: null };
      });
    void Promise.all(list.map(async (p) => [p, await page(p)] as const)).then(
      (pages) => live && setGot({ key, again, byProject: new Map(pages), error: errors.length ? errors.join("; ") : undefined }),
    );
    return () => {
      live = false;
    };
  }, [key, again]);

  const current = got?.key === key ? got : undefined;
  const events = useMemo(() => {
    if (!current) return undefined;
    const loaded = [...current.byProject.values()];
    // Everything at or after the newest cursor is complete in every project.
    const horizon = Math.max(-Infinity, ...loaded.filter((l) => l.before).map((l) => Date.parse(l.before as string)));
    return loaded
      .flatMap((l) => l.events)
      .filter((e) => e.at >= horizon)
      .sort((a, b) => b.at - a.at);
  }, [current]);

  const more = useCallback(() => {
    if (!current) return;
    setLoadingMore(true);
    const want = [...current.byProject.entries()].filter(([, l]) => l.before);
    Promise.all(want.map(async ([p, l]) => [p, l, await fetchPage(p, l.before)] as const))
      .then((pages) =>
        setGot((g) => {
          if (!g || g.key !== current.key) return g;
          const byProject = new Map(g.byProject);
          for (const [p, l, next] of pages) byProject.set(p, { events: [...l.events, ...next.events], before: next.before });
          return { ...g, byProject };
        }),
      )
      .catch((e: Error) => setGot((g) => g && { ...g, error: e.message }))
      .finally(() => setLoadingMore(false));
  }, [current]);

  const hasMore = !!current && [...current.byProject.values()].some((l) => l.before);
  return { events, error: current?.error, more: hasMore ? more : undefined, loadingMore };
}
