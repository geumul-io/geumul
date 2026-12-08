// What geumul asks of Mycelium, through the geumul server: the rooms, the
// places an asset is discussed, and posting a message with the context it's
// about; and, for the thread panel, a room's threads, one thread a page at a
// time, and a new task.
//
//   GET  /api/mycelium/rooms              → MyceliumRoom[]
//   GET  /api/mycelium/threads?ref=<tok>  → Thread[]
//   POST /api/mycelium/post               PostBody → Posted
//   GET  /api/mycelium/rooms/:room/threads                      → ThreadList
//   GET  /api/mycelium/rooms/:room/threads/:thread|channel/messages → ThreadPage
//   POST /api/mycelium/tasks              NewTaskBody → ThreadSummary
//
// A 404 (or 503) from rooms means there's no Mycelium on this machine, and
// the thread panel says so, without a composer. Until the server has these
// routes, `npm run dev:mock` answers them (web/src/mocks/mycelium.ts), and
// schema/openapi.json holds their shapes.

import { useEffect, useState } from "react";

export interface RoomMember {
  handle: string;
  kind: "agent" | "person";
  /** Mid-turn: a plain @ reaches it when its turn ends. */
  working?: boolean;
}

export interface MyceliumRoom {
  room: string;
  members: RoomMember[];
  /** ISO 8601. */
  last_activity: string;
  /** The room in Mycelium. */
  url: string;
}

/** A place an asset is discussed: a room's channel, a task's thread, a board item's. */
export interface Thread {
  room: string;
  /** Null for the room's channel. */
  thread_id: string | null;
  kind: "channel" | "task" | "board";
  title: string;
  /** ISO 8601. */
  last_activity: string;
  /** How many of its messages mention the asset asked about. */
  mentions: number;
  /** It, opened in Mycelium. */
  url: string;
}

/** What a message carries besides its text: what was on screen. */
export interface PostContext {
  /** "geumul:furniture-studio/7k2p9qxm@v3", or a scene's "geumul:furniture-studio/scene/kitchen" (lib/context-line.ts). */
  token: string;
  camera?: { position: number[]; target: number[]; fov: number };
  selection?: string[];
  clip?: { name: string; time: number };
  /** A scene's shot open, and the playhead in it. */
  shot?: { name: string; time: number };
  point?: number[];
  /** Pins put on the scene, in order: ① is the first. */
  pins?: { label: string; point: number[] }[];
}

export interface PostBody {
  room: string;
  /** Omitted for the room's channel. */
  thread?: string;
  text: string;
  /** What was on screen; left out when nothing was (Home, the Library, a channel by itself). */
  context?: PostContext;
  /** What was on screen, as a PNG data URL. */
  snapshot?: string;
}

export interface Posted {
  room: string;
  thread: string | null;
  message_id: string;
  /** The message, opened in Mycelium. */
  url: string;
}

/** A task's state, in Mycelium's own words (as `mycelium board show` gives it). */
export type TaskStatus = "open" | "working" | "blocked" | "done";

/** A row of a room's thread list (GET /api/mycelium/rooms/:room/threads): its channel, or a task. */
export interface ThreadSummary {
  room: string;
  /** Null for the room's channel. */
  thread_id: string | null;
  kind: "channel" | "task";
  /** The task's title; the room's name for the channel. */
  title: string;
  status?: TaskStatus;
  /** The handle that holds the task. */
  owner?: string;
  /** What was said last: its first line. Missing for a thread quiet a long while. */
  latest?: { from: string; text: string; at: string };
  /** ISO 8601. */
  last_activity: string;
  /** It, opened in Mycelium. */
  url: string;
}

export interface ThreadList {
  threads: ThreadSummary[];
  /** The `before` for the next page; null on the last. */
  next: string | null;
}

/** A message in a thread (GET /api/mycelium/rooms/:room/threads/:thread|channel/messages). */
export interface ThreadMessage {
  id: string;
  /** The sender's handle. */
  from: string;
  kind: "person" | "agent";
  /** ISO 8601. */
  at: string;
  /** Markdown, as written. */
  text: string;
}

export interface ThreadPage {
  /** Oldest first. */
  messages: ThreadMessage[];
  /** The `before` for the page above (older); null at the thread's start. */
  next: string | null;
}

/** POST /api/mycelium/tasks: a new task, as the person. */
export interface NewTaskBody {
  room: string;
  title: string;
  text: string;
  /** Who it's for: a handle, with or without its @. */
  for?: string;
  /** What was on screen; left out when nothing was (Home, the Library, a channel by itself). */
  context?: PostContext;
  /** What was on screen, as a PNG data URL. */
  snapshot?: string;
}

async function getJson<T>(url: string): Promise<T | null> {
  const r = await fetch(url);
  if (r.status === 404 || r.status === 503) return null;
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return (await r.json()) as T;
}

/** The rooms; null when there's no Mycelium. Undefined while it asks. */
export function useMyceliumRooms(): { rooms: MyceliumRoom[] | null | undefined; error?: string } {
  const [got, setGot] = useState<{ rooms: MyceliumRoom[] | null; error?: string }>();
  useEffect(() => {
    let live = true;
    getJson<MyceliumRoom[]>("/api/mycelium/rooms").then(
      (rooms) => live && setGot({ rooms }),
      (e: Error) => live && setGot({ rooms: null, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, []);
  return got ? { rooms: got.rooms, error: got.error } : { rooms: undefined };
}

/** Who a post goes out as, asked once a page: undefined while it asks, null if Mycelium didn't say. */
let me: Promise<string | null> | null = null;

export function useMyceliumMe(): string | null | undefined {
  const [handle, setHandle] = useState<string | null>();
  useEffect(() => {
    let live = true;
    me ??= getJson<{ handle: string }>("/api/mycelium/me").then(
      (r) => r?.handle ?? null,
      () => {
        me = null; // asked again next time
        return null;
      },
    );
    void me.then((h) => live && setHandle(h));
    return () => {
      live = false;
    };
  }, []);
  return handle;
}

/** Forget who posts. For tests. */
export function resetMyceliumMe(): void {
  me = null;
}

/** Stops a working member's turn so it reads a message the person already sent, as `@!` would have. */
export async function interruptMember(room: string, messageId: string, handle: string): Promise<void> {
  const r = await fetch("/api/mycelium/interrupt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ room, message_id: messageId, handle }),
  });
  if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `Couldn't interrupt @${handle}`);
}

export async function postToMycelium(body: PostBody): Promise<Posted> {
  const r = await fetch("/api/mycelium/post", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || `post: ${r.status}`);
  return (await r.json()) as Posted;
}
