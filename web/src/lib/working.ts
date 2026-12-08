// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From Mycelium's lib/activity.ts. Changed for geumul: the frames come from
// geumul's relay (server/room_activity.py, which reads `mycelium room watch
// --activity`), naming a thread by its id and carrying its task's title; what
// Mycelium reads from herdr is a room member's working status here; and an
// entry from that status alone, whose thread nobody said, has `thread`
// undefined, which every surface counts as its own.

/**
 * Who is responding right now.
 *
 * The hub raises an `agent_activity` frame when a participant starts generating
 * and again when it finishes. It is a presence-style signal, not a message: it
 * never lands in the transcript, so a reload shows none of it.
 *
 * Everything here is pure so the rules can be tested without mounting the
 * panel: a `responding` adds or refreshes one entry per handle, a `done`
 * removes it, a message from the handle settles it (the reply itself is the
 * proof the turn ended, whether or not `done` ever arrives), and an entry
 * nobody has spoken for within its TTL expires, so a turn that died
 * mid-generation cannot leave "@x is working…" standing all afternoon.
 */

/** Fallback when a frame carries no TTL of its own; the hub's is 90s. */
export const DEFAULT_TTL_MS = 90_000;

/** What the relay sends over the live socket for an `agent_activity` frame. */
export interface ActivityFrame {
  type: "room-activity";
  room: string;
  handle: string;
  state: "responding" | "done";
  /** The thread the turn is in, or null for the room's channel. */
  thread: string | null;
  ttl_s?: number;
  task?: { key: string; title: string } | null;
}

/** What it sends for a message said in the room. */
export interface SaidFrame {
  type: "room-said";
  room: string;
  handle: string;
  thread: string | null;
}

export interface Responding {
  handle: string;
  /** The thread the turn is in, null for the room's channel, undefined when only a member's status said so. */
  thread: string | null | undefined;
  /** The thread's task title, when the frame said. */
  title?: string;
  /** When the current `responding` arrived (ms since epoch). */
  since: number;
  /** When it is dropped if nothing has been heard from the handle (ms since epoch). */
  until: number;
}

export function isActivityFrame(msg: Record<string, unknown>): msg is ActivityFrame & Record<string, unknown> {
  return (
    msg.type === "room-activity" &&
    typeof msg.room === "string" &&
    typeof msg.handle === "string" &&
    (msg.state === "responding" || msg.state === "done")
  );
}

export function isSaidFrame(msg: Record<string, unknown>): msg is SaidFrame & Record<string, unknown> {
  return msg.type === "room-said" && typeof msg.room === "string" && typeof msg.handle === "string";
}

const norm = (handle: string): string => handle.replace(/^@/, "").toLowerCase();

/** Fold one frame in: `responding` (re)starts the handle's entry, `done` ends it. */
export function applyActivity(current: Responding[], frame: ActivityFrame, now: number): Responding[] {
  const handle = norm(frame.handle);
  const rest = current.filter((r) => r.handle !== handle);
  if (frame.state === "done") return rest;
  const ttl = typeof frame.ttl_s === "number" && frame.ttl_s > 0 ? frame.ttl_s * 1000 : DEFAULT_TTL_MS;
  return [...rest, { handle, thread: frame.thread ?? null, ...(frame.task ? { title: frame.task.title } : {}), since: now, until: now + ttl }];
}

/** A message from the handle is the turn ending, whatever the frames said. */
export function settleActivity(current: Responding[], sender: string | null | undefined): Responding[] {
  if (!sender) return current;
  const handle = norm(sender);
  return current.some((r) => r.handle === handle) ? current.filter((r) => r.handle !== handle) : current;
}

/** Drop entries past their TTL. Returns the same array when nothing changed, so
 *  a state setter can skip a render. */
export function expireActivity(current: Responding[], now: number): Responding[] {
  return current.some((r) => r.until <= now) ? current.filter((r) => r.until > now) : current;
}

/** What a member's status last said, and when that changed (ms since epoch).
 *  `at` moves only when the status does, so a poll that reads the same state
 *  again says nothing new. */
export interface MemberState {
  status: string;
  at: number;
}

/** Fold one read of the room's members into what their status says, keeping
 *  each unchanged handle's time. Returns the same map when nothing changed. */
export function noteMembers(
  prev: ReadonlyMap<string, MemberState>,
  members: Iterable<{ handle: string; status?: string | null }>,
  now: number,
): ReadonlyMap<string, MemberState> {
  const next = new Map<string, MemberState>();
  let changed = false;
  for (const m of members) {
    if (!m.status) continue;
    const handle = norm(m.handle);
    const was = prev.get(handle);
    if (was?.status === m.status) next.set(handle, was);
    else {
      next.set(handle, { status: m.status, at: now });
      changed = true;
    }
  }
  return changed || next.size !== prev.size ? next : prev;
}

/** Remember which thread each handle's latest turn went to, so a member whose
 *  status says working is shown where it was last asked, after its frame expired. */
export function noteTurnThread(
  prev: ReadonlyMap<string, { thread: string | null; title?: string }>,
  frame: ActivityFrame,
): ReadonlyMap<string, { thread: string | null; title?: string }> {
  if (frame.state !== "responding") return prev;
  const handle = norm(frame.handle);
  const thread = frame.thread ?? null;
  return prev.get(handle)?.thread === thread ? prev : new Map(prev).set(handle, { thread, ...(frame.task ? { title: frame.task.title } : {}) });
}

/**
 * Who is responding, with members' status deciding for those it covers. A
 * member whose status says working is responding however long its turn takes;
 * one it says is idle, away or done is not, even if it finished without a
 * message. The frames still decide for a turn that started after the status's
 * last change, since the status arrives on a poll and may not have caught up
 * with it yet. With no frames at all (a CLI before `--activity`), this is the
 * members' status alone.
 */
export function withMemberState(
  entries: Responding[],
  members: ReadonlyMap<string, MemberState>,
  turnThreads: ReadonlyMap<string, { thread: string | null; title?: string }>,
): Responding[] {
  const shown = entries.filter((r) => {
    const m = members.get(r.handle);
    return !m || m.status === "working" || r.since > m.at;
  });
  for (const [handle, m] of members) {
    if (m.status !== "working" || shown.some((r) => r.handle === handle)) continue;
    const turn = turnThreads.get(handle);
    shown.push({ handle, thread: turn?.thread, ...(turn?.title ? { title: turn.title } : {}), since: m.at, until: Infinity });
  }
  return shown;
}

/** The entries whose turn lands on this surface, and those landing in a thread
 *  it does not show, by thread ("" for the channel). `isHere` says whether a
 *  thread is this surface's own; one nobody said is. */
export function splitActivity(
  entries: Responding[],
  isHere: (thread: string | null) => boolean,
): { here: Responding[]; elsewhere: Map<string, Responding[]> } {
  const here: Responding[] = [];
  const elsewhere = new Map<string, Responding[]>();
  for (const r of entries) {
    if (r.thread === undefined || isHere(r.thread)) {
      here.push(r);
      continue;
    }
    const key = r.thread ?? "";
    const group = elsewhere.get(key);
    if (group) group.push(r);
    else elsewhere.set(key, [r]);
  }
  return { here, elsewhere };
}
