// The thread panel's side of Mycelium, through the geumul server: a room's
// threads (its channel and every task), reading one, posting into it,
// starting a task, and where an asset was worked on (the threads its versions
// were made in, from .geumul). History, not a binding: nothing here ties an
// asset to a thread except a version made there.
//
//   GET  /api/mycelium/rooms/{room}/threads?q=&status=&before=   → ThreadPage
//   GET  /api/mycelium/rooms/{room}/threads/{id|channel}/messages?before= → MessagePage
//   POST /api/mycelium/post                                       (lib/mycelium.ts)
//   POST /api/mycelium/tasks          NewTask → ThreadSummary
//   GET  /api/mycelium/worked-on?ref=geumul:<project>/<id>        → WorkedOn[]
//
// The shapes are agreed in the b1 task's thread; `npm run dev:mock` answers
// them (web/src/mocks/mycelium.ts) until the server does.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PostContext } from "@/lib/mycelium";

/** Mycelium's own words for where a task is. */
export type TaskStatus = "new" | "claimed" | "blocked" | "done";

export interface ThreadSummary {
  room: string;
  /** Null for the room's channel. */
  thread_id: string | null;
  kind: "channel" | "task";
  /** The task's title; the room's name for the channel. */
  title: string;
  status?: TaskStatus;
  /** Who holds the task. */
  owner?: string;
  /** Who has the floor in it now, if anyone. */
  floor?: string;
  /** The newest message's first line. */
  latest?: { from: string; text: string; at: string };
  /** ISO 8601. */
  last_activity: string;
  /** It, opened in Mycelium. */
  url: string;
}

export interface ThreadPage {
  threads: ThreadSummary[];
  /** Pass as `before` for the next page; null at the end. */
  next: string | null;
}

export interface ThreadMessage {
  id: string;
  from: string;
  kind: "person" | "agent";
  /** ISO 8601. */
  at: string;
  /** Markdown, as written. */
  text: string;
  /** A board move ("New task", "Claimed"), drawn as Mycelium's notice line rather than a message. */
  notice?: { label: string; detail?: string };
}

export interface MessagePage {
  /** Oldest first. */
  messages: ThreadMessage[];
  /** Pass as `before` for older messages; null at the start. */
  next: string | null;
}

/** A thread where versions of an asset were made, newest first. */
export interface WorkedOn {
  room: string;
  thread_id: string | null;
  kind: "channel" | "task";
  title: string;
  status?: TaskStatus;
  /** The versions made there, as content hashes, newest first. */
  versions: string[];
  /** When the newest of them was made. */
  last_at: string;
}

export interface NewTask {
  room: string;
  title: string;
  text: string;
  /** Who it's for. */
  for?: string;
  context: PostContext;
  snapshot?: string;
}

/** The channel's path segment: a thread id is never this. */
export const CHANNEL = "channel";

const threadKey = (t: { room: string; thread_id: string | null }) => `${t.room}|${t.thread_id ?? ""}`;
export const sameThread = (a: { room: string; thread_id: string | null }, b: { room: string; thread_id: string | null }) => threadKey(a) === threadKey(b);

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || `${url}: ${r.status}`);
  return (await r.json()) as T;
}

/** How often an open list or thread asks again: Mycelium doesn't push to geumul. */
const POLL_MS = 10_000;

/** Calls `fn` now, then every POLL_MS while the page is visible; `deps` restart it. */
function usePoll(fn: (signal: AbortSignal) => Promise<void>, deps: unknown[]): void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => {
    const abort = new AbortController();
    const tick = () => {
      if (document.visibilityState === "visible") void latest.current(abort.signal).catch(() => {});
    };
    void latest.current(abort.signal).catch(() => {});
    const id = window.setInterval(tick, POLL_MS);
    return () => {
      abort.abort();
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller says what restarts it
  }, deps);
}

/** A room's threads, newest activity first, filtered by `q` and `status`. */
export function useRoomThreads(room: string | null, q: string, status: "all" | "open" | "done"): {
  threads?: ThreadSummary[];
  error?: string;
  more: (() => void) | null;
} {
  const [got, setGot] = useState<{ key: string; threads: ThreadSummary[]; next: string | null; error?: string }>();
  const key = `${room}|${q}|${status}`;
  const params = useCallback(
    (before?: string) => {
      const p = new URLSearchParams();
      if (q) p.set("q", q);
      if (status !== "all") p.set("status", status);
      if (before) p.set("before", before);
      return `/api/mycelium/rooms/${encodeURIComponent(room ?? "")}/threads?${p}`;
    },
    [room, q, status],
  );
  usePoll(async (signal) => {
    if (!room) return;
    try {
      const page = await getJson<ThreadPage>(params(), signal);
      // a poll refreshes the first page and leaves older pages as they were loaded
      setGot((g) => {
        if (g?.key !== key) return { key, threads: page.threads, next: page.next };
        const cut = page.threads.at(-1)?.last_activity ?? "";
        const extra = g.threads.filter((t) => !page.threads.some((p) => sameThread(p, t)) && t.last_activity < cut);
        return { key, threads: [...page.threads, ...extra], next: extra.length ? g.next : page.next };
      });
    } catch (e) {
      if (!signal.aborted) setGot((g) => ({ key, threads: g?.key === key ? g.threads : [], next: null, error: (e as Error).message }));
    }
  }, [key]);
  const cur = got?.key === key ? got : undefined;
  const more = cur?.next
    ? () => {
        void getJson<ThreadPage>(params(cur.next!)).then((page) =>
          setGot((g) => (g?.key === key ? { key, threads: [...g.threads, ...page.threads], next: page.next } : g)),
        );
      }
    : null;
  // while a new search is asked, the last answer in this room stays up, rather than a spinner per key
  const shown = cur ?? (got?.key.startsWith(`${room}|`) ? got : undefined);
  return { threads: shown?.threads, error: shown?.error, more };
}

/** One thread's messages, oldest first; `older` loads the page before; `again` asks now (after a post). */
export function useThreadMessages(t: { room: string; thread_id: string | null } | null): {
  messages?: ThreadMessage[];
  error?: string;
  older: (() => void) | null;
  again: () => void;
} {
  const key = t ? threadKey(t) : "";
  const [n, setN] = useState(0);
  const [got, setGot] = useState<{ key: string; messages: ThreadMessage[]; next: string | null; error?: string }>();
  const url = useCallback(
    (before?: string) =>
      t ? `/api/mycelium/rooms/${encodeURIComponent(t.room)}/threads/${encodeURIComponent(t.thread_id ?? CHANNEL)}/messages${before ? `?before=${encodeURIComponent(before)}` : ""}` : "",
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the thread
    [key],
  );
  usePoll(async (signal) => {
    if (!t) return;
    try {
      const page = await getJson<MessagePage>(url(), signal);
      setGot((g) => {
        if (g?.key !== key) return { key, messages: page.messages, next: page.next };
        // keep the older pages already loaded, and take the newest page as it is now
        const first = page.messages[0]?.at ?? "";
        return { key, messages: [...g.messages.filter((m) => m.at < first), ...page.messages], next: g.messages.length > page.messages.length ? g.next : page.next };
      });
    } catch (e) {
      if (!signal.aborted) setGot((g) => ({ key, messages: g?.key === key ? g.messages : [], next: null, error: (e as Error).message }));
    }
  }, [key, n]);
  const cur = got?.key === key ? got : undefined;
  const older = cur?.next
    ? () => {
        void getJson<MessagePage>(url(cur.next!)).then((page) =>
          setGot((g) => (g?.key === key ? { key, messages: [...page.messages, ...g.messages], next: page.next } : g)),
        );
      }
    : null;
  return { messages: cur?.messages, error: cur?.error, older, again: useCallback(() => setN((x) => x + 1), []) };
}

/** The threads an asset or scene was worked on in, newest first; undefined while it asks. */
export function useWorkedOn(ref: string | null): { workedOn?: WorkedOn[]; again: () => void } {
  const [n, setN] = useState(0);
  const [got, setGot] = useState<{ key: string; list: WorkedOn[] }>();
  const key = `${ref}|${n}`;
  useEffect(() => {
    if (!ref) return;
    const abort = new AbortController();
    getJson<WorkedOn[]>(`/api/mycelium/worked-on?ref=${encodeURIComponent(ref)}`, abort.signal).then(
      (list) => setGot({ key, list }),
      () => !abort.signal.aborted && setGot({ key, list: [] }),
    );
    return () => abort.abort();
  }, [key, ref]);
  // asked again (after a post), the last answer stays up until the new one lands
  const same = got && (got.key === key || got.key.startsWith(`${ref}|`));
  return { workedOn: same ? got.list : undefined, again: useCallback(() => setN((x) => x + 1), []) };
}

export async function newTask(body: NewTask): Promise<ThreadSummary> {
  const r = await fetch("/api/mycelium/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || `new task: ${r.status}`);
  return (await r.json()) as ThreadSummary;
}
