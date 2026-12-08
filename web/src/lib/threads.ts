// The thread panel's side of Mycelium, through the geumul server: a room's
// threads (its channel and every task), reading one, posting into it,
// starting a task, and where an asset was worked on (the threads its versions
// were made in, from .geumul). History, not a binding: nothing here ties an
// asset to a thread except a version made there.
//
//   GET  /api/mycelium/rooms/{room}/threads?q=&status=&before=   → ThreadList
//   GET  /api/mycelium/rooms/{room}/threads/{id|channel}/messages?before= → ThreadPage
//   POST /api/mycelium/post, /api/mycelium/tasks                  (types in lib/mycelium.ts, build b1)
//   GET  /api/projects/{slug}/assets/{id}/worked-on               → WorkedOn[]
//   GET  /api/projects/{slug}/scenes/{name}/worked-on             → WorkedOn[]
//
// Worked-on is spec only: the mock answers it until build (a) records where
// each version was made and the server reads it.

import { useCallback, useEffect, useRef, useState } from "react";
import { parseRef } from "@/lib/context-line";
import type { NewTaskBody, TaskStatus, ThreadList, ThreadMessage, ThreadPage, ThreadSummary } from "@/lib/mycelium";

export type { TaskStatus, ThreadMessage, ThreadSummary };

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
export function usePoll(fn: (signal: AbortSignal) => Promise<void>, deps: unknown[]): void {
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
      const page = await getJson<ThreadList>(params(), signal);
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
        void getJson<ThreadList>(params(cur.next!)).then((page) =>
          setGot((g) => (g?.key === key ? { key, threads: [...g.threads, ...page.threads], next: page.next } : g)),
        );
      }
    : null;
  // while a new search is asked, the last answer in this room stays up, rather than a spinner per key
  const shown = cur ?? (got?.key.startsWith(`${room}|`) ? got : undefined);
  return { threads: shown?.threads, error: shown?.error, more };
}

interface Read {
  key: string;
  messages: ThreadMessage[];
  next: string | null;
  error?: string;
}

/** Each thread's last read, for this page's life: a thread opened again shows at once, then asks. */
const reads = new Map<string, Read>();

/** Forget every thread's last read. For tests. */
export function resetThreadReads(): void {
  reads.clear();
}

/**
 * One thread's messages, oldest first; `older` loads the page before; `again` asks now (after a post).
 * Switching threads clears at once: undefined (loading) until the new one's messages arrive, as a
 * Mycelium thread view reads its own episode; a thread read before shows its own last read at once.
 * Only the open thread's answers are ever shown: a late one for the thread before is never drawn here.
 */
export function useThreadMessages(t: { room: string; thread_id: string | null } | null): {
  messages?: ThreadMessage[];
  error?: string;
  older: (() => void) | null;
  again: () => void;
} {
  const key = t ? threadKey(t) : "";
  const [n, setN] = useState(0);
  const [got, setGotRaw] = useState<Read>();
  const setGot = useCallback((f: (g: Read | undefined) => Read | undefined) => {
    setGotRaw((g) => {
      const next = f(g);
      if (next && !next.error) reads.set(next.key, next);
      return next;
    });
  }, []);
  const url = useCallback(
    (before?: string) =>
      t ? `/api/mycelium/rooms/${encodeURIComponent(t.room)}/threads/${encodeURIComponent(t.thread_id ?? CHANNEL)}/messages${before ? `?before=${encodeURIComponent(before)}` : ""}` : "",
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the thread
    [key],
  );
  usePoll(async (signal) => {
    if (!t) return;
    try {
      const page = await getJson<ThreadPage>(url(), signal);
      // asked for a thread no longer open (or asked again since): its answer isn't this one's
      if (signal.aborted) return;
      setGot((was) => {
        const g = was?.key === key ? was : reads.get(key);
        if (g?.key !== key) return { key, messages: page.messages, next: page.next };
        // keep the older pages already loaded, and take the newest page as it is now
        const first = page.messages[0]?.at ?? "";
        return { key, messages: [...g.messages.filter((m) => m.at < first), ...page.messages], next: g.messages.length > page.messages.length ? g.next : page.next };
      });
    } catch (e) {
      if (!signal.aborted) setGot((g) => ({ key, messages: (g?.key === key ? g : reads.get(key))?.messages ?? [], next: null, error: (e as Error).message }));
    }
  }, [key, n]);
  const cur = got?.key === key ? got : reads.get(key);
  const older = cur?.next
    ? () => {
        void getJson<ThreadPage>(url(cur.next!)).then((page) =>
          setGot((was) => {
            const g = was?.key === key ? was : reads.get(key);
            if (!g) return was;
            const read = { key, messages: [...page.messages, ...g.messages], next: page.next };
            if (was?.key === key) return read;
            // another thread is open now: this one's read is kept for when it opens again, not shown
            reads.set(key, read);
            return was;
          }),
        );
      }
    : null;
  return { messages: cur?.messages, error: cur?.error, older, again: useCallback(() => setN((x) => x + 1), []) };
}

/** The threads an asset or scene was worked on in, newest first; undefined while it asks. A change in `stamp` (its versions) asks again. */
/** Whether the thread panel is shown: one setting for every page, shown at first. */
export const THREADS_OPEN = "geumul:threads-open";
/** The last project the page was in: the panel's room on pages outside any. */
export const THREADS_LAST = "geumul:threads-last-project";

export function useWorkedOn(ref: string | null, stamp = ""): { workedOn?: WorkedOn[]; again: () => void } {
  const [n, setN] = useState(0);
  const [got, setGot] = useState<{ key: string; list: WorkedOn[] }>();
  const key = `${ref}|${n}|${stamp}`;
  useEffect(() => {
    if (!ref) return;
    const abort = new AbortController();
    const r = parseRef(ref);
    if (!r?.project) return;
    const at = r.asset ? `assets/${encodeURIComponent(r.asset)}` : `scenes/${encodeURIComponent(r.scene!)}`;
    getJson<WorkedOn[]>(`/api/projects/${encodeURIComponent(r.project)}/${at}/worked-on`, abort.signal).then(
      (list) => setGot({ key, list }),
      () => !abort.signal.aborted && setGot({ key, list: [] }),
    );
    return () => abort.abort();
  }, [key, ref]);
  // asked again (after a post), the last answer stays up until the new one lands
  const same = got && (got.key === key || got.key.startsWith(`${ref}|`));
  return { workedOn: same ? got.list : undefined, again: useCallback(() => setN((x) => x + 1), []) };
}

export async function newTask(body: NewTaskBody): Promise<ThreadSummary> {
  const r = await fetch("/api/mycelium/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || `new task: ${r.status}`);
  return (await r.json()) as ThreadSummary;
}
