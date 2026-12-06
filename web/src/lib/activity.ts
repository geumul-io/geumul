// A project's activity, as its home page shows it: every change is an event,
// and events become cards the way GitHub's feed merges pushes. The same person
// changing the same thing within a stretch of time is one card ("@coder added
// 14 versions to chair.glb"), with the versions listed inside; new assets in
// one folder are one card with a small gallery; a scene's edits are one card
// with the change list; a rename, move, removal, tag or restore is a line.
//
// The events are what GET /api/projects/:p/activity returns (the asset log's
// lines, and the scene change log's), newest first. Until that route exists,
// eventsFromAssets reads them off the assets the Library already has.

import type { Asset } from "@/lib/asset-model";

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
    };

export type AssetEvent = Extract<ActivityEvent, { kind: "asset" }>;
export type SceneEvent = Extract<ActivityEvent, { kind: "scene" }>;

/** What a card is about, for the "what" filter. */
export type CardKind = "versions" | "added" | "scene" | "line";

export type Card =
  /** One asset's new versions, by one person. */
  | { kind: "versions"; key: string; by: string; agent: boolean; id: string; path: string; events: AssetEvent[] }
  /** New assets in one folder, by one person. */
  | { kind: "added"; key: string; by: string; agent: boolean; folder: string; events: AssetEvent[] }
  /** One scene's edits, by one person. */
  | { kind: "scene"; key: string; by: string; agent: boolean; scene: string; events: SceneEvent[] }
  /** A rename, move, removal, tag or restore: one line. */
  | { kind: "line"; key: string; by: string; agent: boolean; events: [AssetEvent] };

/** Changes this far apart, or more, start a new card. */
export const BURST_GAP_MS = 2 * 60 * 60 * 1000;

export const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A version made from an older one: `from` names it ("v3"). */
export const isRestore = (e: AssetEvent) => e.op === "version" && /^v\d+$/.test(e.from ?? "");

function slot(e: ActivityEvent): { kind: CardKind; on: string } {
  if (e.kind === "scene") return { kind: "scene", on: e.scene };
  if (e.op === "add") return { kind: "added", on: folderOf(e.path) };
  if (e.op === "version" && !isRestore(e)) return { kind: "versions", on: e.id };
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
    const card = kind === "line" ? undefined : open.get(join);
    const oldest = card?.events[card.events.length - 1];
    if (card && oldest && oldest.at - e.at <= gap && localDay(oldest.at) === localDay(e.at)) {
      (card.events as ActivityEvent[]).push(e);
      continue;
    }
    const key = `${join}\u0000${e.at}\u0000${cards.length}`;
    let made: Card;
    if (e.kind === "scene") made = { kind: "scene", key, by: e.by, agent: e.agent, scene: e.scene, events: [e] };
    else if (kind === "added") made = { kind: "added", key, by: e.by, agent: e.agent, folder: on, events: [e] };
    else if (kind === "versions") made = { kind: "versions", key, by: e.by, agent: e.agent, id: e.id, path: e.path, events: [e] };
    else made = { kind: "line", key, by: e.by, agent: e.agent, events: [e] };
    cards.push(made);
    if (kind !== "line") open.set(join, made);
  }
  return cards;
}

/** When a card happened: its newest event. */
export const cardAt = (c: Card) => c.events[0].at;
/** Its oldest event, for a burst's span ("10:02–10:40"). */
export const cardStart = (c: Card) => c.events[c.events.length - 1].at;
/** Who made it, as the feed writes them: "@coder" for an agent, a person by name. */
export const cardWho = (c: Card) => `${c.agent ? "@" : ""}${c.by}`;

/**
 * The events the Library's assets already tell: each version an "add" (v1)
 * or a "version". A real asset fetched with only its head gives one event;
 * GET /api/projects/:p/activity will give all of them, and the rest of the log.
 */
export function eventsFromAssets(assets: Asset[]): AssetEvent[] {
  return assets.flatMap((a) =>
    (a.versions ?? [a.head]).map(
      (v): AssetEvent => ({
        kind: "asset",
        op: v.v === 1 ? "add" : "version",
        id: a.id,
        project: a.place,
        at: v.at,
        by: v.by,
        agent: v.agent,
        path: a.path,
        v: v.v,
        note: v.note || undefined,
        thumb: v.thumb ?? (v.v === a.head.v ? a.thumb : undefined),
        bytes: v.bytes,
      }),
    ),
  );
}
