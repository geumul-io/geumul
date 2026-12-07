// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/pending-messages.ts. Changed for geumul: a
// send is geumul's post (lib/mycelium.ts postToMycelium), which carries the
// view and a picture, so an entry keeps the whole body and Try again sends
// exactly that; the page doesn't know the person's handle, so an entry has no
// sender; and the server adds the ↳ line under the text, so a read message
// matches on what comes before it.

/**
 * Messages you sent that the thread has not shown back yet.
 *
 * The thread shows a message only after its next read. So the composer draws
 * the message here at once and goes back to being a box to type in, and the
 * thread draws what is still pending for it below what it has read. An entry
 * goes once the read has it; one Mycelium refused stays, with its text, until
 * it is sent again or let go.
 *
 * This is page state, so it lives beside the thread's cache rather than in
 * it, and it is gone on reload.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { postToMycelium, type PostBody } from "@/lib/mycelium";

export type PendingState = "sending" | "sent" | "failed";

export interface PendingMessage {
  /** Made here, so a row has a key before Mycelium has given it an id. */
  id: string;
  room: string;
  /** The thread it was sent into; null for the room's channel. */
  thread: string | null;
  /** What was sent: the text, the view and any picture, sent as it is again on Try again. */
  body: PostBody;
  /** When it was drawn (ms since the epoch). */
  at: number;
  state: PendingState;
  /** Why it wasn't sent, for a failed one. */
  error: string | null;
  /** The stored message's id, once the post has answered with it. */
  messageId: string | null;
}

/** A message a thread has read, as far as matching one up needs. */
export interface Landed {
  id: string | null;
  kind: "person" | "agent";
  /** Its text as stored: what was typed, then the ↳ line. */
  text: string;
  /** Its stamp, when it has one. */
  at: string | null;
}

/** How long a sent message may go unseen before it stops being drawn. The read
 *  normally has it within a poll; this only keeps a message the read never
 *  matches from sitting there for good. */
const SENT_TTL_MS = 2 * 60_000;

/** How far Mycelium's clock may be behind this one and a message still count as
 *  the one just sent rather than an older one with the same words. */
const CLOCK_SLACK_MS = 30_000;

let entries: PendingMessage[] = [];
const listeners = new Set<() => void>();
let counter = 0;

function emit(next: PendingMessage[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

function patch(id: string, change: Partial<PendingMessage>): void {
  if (!entries.some((e) => e.id === id)) return;
  emit(entries.map((e) => (e.id === id ? { ...e, ...change } : e)));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): PendingMessage[] {
  return entries;
}

async function post(entry: PendingMessage): Promise<string | false> {
  try {
    const posted = await postToMycelium(entry.body);
    patch(entry.id, { state: "sent", messageId: posted.message_id || null });
    setTimeout(() => forget(entry.id), SENT_TTL_MS);
    return posted.message_id ?? "";
  } catch (err) {
    patch(entry.id, { state: "failed", error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Draw a message and send it. Resolves to the stored message's id once
 * Mycelium has it (empty when it named none), false when it was refused;
 * either way the entry says so, so the caller has nothing to show.
 */
export function sendPending(body: PostBody): Promise<string | false> {
  counter += 1;
  const entry: PendingMessage = {
    id: `pending-${Date.now().toString(36)}-${counter}`,
    room: body.room,
    thread: body.thread ?? null,
    body,
    at: Date.now(),
    state: "sending",
    error: null,
    messageId: null,
  };
  emit([...entries, entry]);
  return post(entry);
}

/** Send a failed one again, where it is. */
export function retryPending(id: string): Promise<string | false> {
  const entry = entries.find((e) => e.id === id);
  if (!entry || entry.state !== "failed") return Promise.resolve(false);
  const again = { ...entry, state: "sending" as const, error: null };
  patch(id, again);
  return post(again);
}

/** Let one go: a failed message you no longer want, or one the read now has. */
export function forget(id: string): void {
  if (!entries.some((e) => e.id === id)) return;
  emit(entries.filter((e) => e.id !== id));
}

/** Everything pending now, in every thread. For tests. */
export function pendingNow(): readonly PendingMessage[] {
  return entries;
}

/** Empty the store. For tests. */
export function resetPending(): void {
  emit([]);
}

/** What was typed, from a stored message: the text above its ↳ line. */
function typed(text: string): string {
  const at = text.search(/^↳ geumul:/m);
  return (at === -1 ? text : text.slice(0, at)).trim();
}

/**
 * Which of `pending` the read already has, by id. Each read message stands for
 * at most one pending one, matched by the id the post returned, else by a
 * person's message with the same text no older than the send.
 */
export function matchLanded(pending: readonly PendingMessage[], landed: readonly Landed[]): Set<string> {
  const matched = new Set<string>();
  const used = new Set<number>();
  for (const entry of pending) {
    if (entry.state === "failed") continue;
    let found = entry.messageId ? landed.findIndex((m, i) => !used.has(i) && m.id === entry.messageId) : -1;
    if (found === -1) {
      found = landed.findIndex((m, i) => {
        if (used.has(i) || m.kind !== "person" || typed(m.text) !== entry.body.text.trim()) return false;
        const at = m.at ? Date.parse(m.at) : NaN;
        return Number.isNaN(at) || at >= entry.at - CLOCK_SLACK_MS;
      });
    }
    if (found === -1) continue;
    used.add(found);
    matched.add(entry.id);
  }
  return matched;
}

/**
 * What is still pending in one thread (`thread` null for the channel), in the
 * order it was sent. Whatever `landed` already has is dropped from the store,
 * so a later read that pages it out never brings the pending copy back.
 */
export function usePendingMessages(room: string, thread: string | null, landed: readonly Landed[]): PendingMessage[] {
  const all = useSyncExternalStore(subscribe, snapshot, snapshot);
  const here = useMemo(() => all.filter((e) => e.room === room && e.thread === thread), [all, room, thread]);
  const matched = useMemo(() => matchLanded(here, landed), [here, landed]);
  useEffect(() => {
    for (const id of matched) forget(id);
  }, [matched]);
  return useMemo(() => here.filter((e) => !matched.has(e.id)), [here, matched]);
}
