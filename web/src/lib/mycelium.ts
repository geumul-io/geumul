// What geumul asks of Mycelium, through the geumul server: the rooms, the
// places an asset is discussed, and posting a message with the context it's
// about. geumul writes; Mycelium renders: nothing here reads a message.
//
//   GET  /api/mycelium/rooms              → MyceliumRoom[]
//   GET  /api/mycelium/threads?ref=<tok>  → Thread[]
//   POST /api/mycelium/post               PostBody → Posted
//
// A 404 (or 503) from rooms means there's no Mycelium on this machine, and
// the rooms window says so, without a composer. Until the server has these
// routes, the sample data answers them (src/mock/mycelium.ts).

import { useCallback, useEffect, useState } from "react";
import { mockPost, mockRooms, mockThreads } from "@/mock/mycelium";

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
  /** "geumul:chair@v3", or a scene's "geumul:scene/kitchen". */
  token: string;
  camera?: { position: number[]; target: number[]; fov: number };
  selection?: string[];
  clip?: { name: string; time: number };
  point?: number[];
}

export interface PostBody {
  room: string;
  /** Omitted for the room's channel. */
  thread?: string;
  text: string;
  context: PostContext;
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

async function getJson<T>(url: string): Promise<T | null> {
  const r = await fetch(url);
  if (r.status === 404 || r.status === 503) return null;
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return (await r.json()) as T;
}

/** The rooms; null when there's no Mycelium. Undefined while it asks. */
export function useMyceliumRooms(sample: boolean): { rooms: MyceliumRoom[] | null | undefined; error?: string } {
  const [got, setGot] = useState<{ sample: boolean; rooms: MyceliumRoom[] | null; error?: string }>();
  useEffect(() => {
    let live = true;
    const ask = sample ? Promise.resolve(mockRooms()) : getJson<MyceliumRoom[]>("/api/mycelium/rooms");
    ask.then(
      (rooms) => live && setGot({ sample, rooms }),
      (e: Error) => live && setGot({ sample, rooms: null, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [sample]);
  return got?.sample === sample ? { rooms: got.rooms, error: got.error } : { rooms: undefined };
}

/** Where `ref` is discussed, newest first; `again` asks afresh (after a post). */
export function useThreads(ref: string | null, sample: boolean): { threads?: Thread[]; again: () => void } {
  const [n, setN] = useState(0);
  const [got, setGot] = useState<{ key: string; threads: Thread[] }>();
  const key = `${sample}|${ref}|${n}`;
  useEffect(() => {
    if (!ref) return;
    let live = true;
    const ask = sample ? Promise.resolve(mockThreads(ref)) : getJson<Thread[]>(`/api/mycelium/threads?ref=${encodeURIComponent(ref)}`).then((t) => t ?? []);
    ask.then(
      (threads) => live && setGot({ key, threads: [...threads].sort((a, b) => Date.parse(b.last_activity) - Date.parse(a.last_activity)) }),
      () => live && setGot({ key, threads: [] }),
    );
    return () => {
      live = false;
    };
  }, [key, ref, sample]);
  const again = useCallback(() => setN((x) => x + 1), []);
  return { threads: got?.key === key ? got.threads : undefined, again };
}

export async function postToMycelium(body: PostBody, sample: boolean): Promise<Posted> {
  if (sample) return mockPost(body);
  const r = await fetch("/api/mycelium/post", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || `post: ${r.status}`);
  return (await r.json()) as Posted;
}
