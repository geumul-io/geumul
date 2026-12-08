// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From Mycelium's lib/activity.test.ts. Changed for geumul: the relay's frames
// (a thread id and its task), members' status for herdr's, and an entry from
// that status alone, whose thread nobody said, shown wherever the panel is.

import { describe, expect, it } from "vitest";
import {
  DEFAULT_TTL_MS,
  applyActivity,
  expireActivity,
  isActivityFrame,
  isSaidFrame,
  noteMembers,
  noteTurnThread,
  settleActivity,
  splitActivity,
  withMemberState,
  type ActivityFrame,
  type MemberState,
  type Responding,
} from "@/lib/working";

const T0 = 1_000_000;
const frame = (handle: string, state: "responding" | "done", extra: Partial<ActivityFrame> = {}): ActivityFrame => ({
  type: "room-activity",
  room: "geumul",
  handle,
  state,
  thread: null,
  ...extra,
});

describe("members' status deciding for agents", () => {
  const read = (statuses: Record<string, string | null>) => Object.entries(statuses).map(([handle, status]) => ({ handle, status }));
  const turn = (handle: string, since: number, thread: string | null = null): Responding => ({ handle, thread, since, until: since + DEFAULT_TTL_MS });
  const none = new Map<string, { thread: string | null; title?: string }>();

  it("keeps when each agent's status last changed, not when it was last read", () => {
    const first = noteMembers(new Map(), read({ Builder: "working", aligner: null }), T0);
    expect([...first]).toEqual([["builder", { status: "working", at: T0 }]]);
    // The same state read again changes nothing.
    expect(noteMembers(first, read({ builder: "working" }), T0 + 30_000)).toBe(first);
    const idle = noteMembers(first, read({ builder: "idle" }), T0 + 60_000);
    expect(idle.get("builder")).toEqual({ status: "idle", at: T0 + 60_000 });
    expect(noteMembers(idle, [], T0 + 90_000).size).toBe(0);
  });

  it("drops an agent whose status went idle after its turn began, though it never posted", () => {
    const members = new Map<string, MemberState>([["builder", { status: "idle", at: T0 + 10_000 }]]);
    expect(withMemberState([turn("builder", T0)], members, none)).toEqual([]);
  });

  it("keeps a turn that began after the status's last reading, which hasn't caught up with it yet", () => {
    const members = new Map<string, MemberState>([["builder", { status: "idle", at: T0 - 60_000 }]]);
    expect(withMemberState([turn("builder", T0)], members, none).map((r) => r.handle)).toEqual(["builder"]);
  });

  it("shows an agent whose status says working past the hub's 90 seconds, where its last turn went", () => {
    const members = new Map<string, MemberState>([["builder", { status: "working", at: T0 }]]);
    const turns = new Map([["builder", { thread: "t_chair", title: "Chair" }]]);
    const shown = withMemberState([], members, turns);
    expect(shown).toEqual([{ handle: "builder", thread: "t_chair", title: "Chair", since: T0, until: Infinity }]);
    expect(expireActivity(shown, T0 + 10 * DEFAULT_TTL_MS)).toBe(shown);
  });

  it("with no frames at all (a Mycelium before --activity), a working member's thread is nobody's to say", () => {
    const members = new Map<string, MemberState>([["builder", { status: "working", at: T0 }]]);
    expect(withMemberState([], members, none)).toEqual([{ handle: "builder", thread: undefined, since: T0, until: Infinity }]);
  });

  it("leaves members it has no status for to the frames", () => {
    const members = new Map<string, MemberState>([["builder", { status: "idle", at: T0 + 10_000 }]]);
    expect(withMemberState([turn("conductor", T0)], members, none).map((r) => r.handle)).toEqual(["conductor"]);
  });

  it("remembers the thread of each handle's latest turn, and its task", () => {
    const one = noteTurnThread(new Map(), frame("@Builder", "responding", { thread: "t1", task: { key: "work/t1", title: "One" } }));
    expect(one.get("builder")).toEqual({ thread: "t1", title: "One" });
    expect(noteTurnThread(one, frame("builder", "done"))).toBe(one);
    expect(noteTurnThread(one, frame("builder", "responding")).get("builder")).toEqual({ thread: null });
  });
});

describe("recognising the relay's frames", () => {
  it("an activity frame, and a message said", () => {
    expect(isActivityFrame({ ...frame("conductor", "responding") })).toBe(true);
    expect(isSaidFrame({ type: "room-said", room: "geumul", handle: "x", thread: null })).toBe(true);
  });

  it("refuses anything else, and an activity frame with no handle or room, or an unknown state", () => {
    expect(isActivityFrame({ type: "room-said", room: "geumul", handle: "x", thread: null })).toBe(false);
    expect(isActivityFrame({ type: "room-activity", room: "geumul", state: "responding" })).toBe(false);
    expect(isActivityFrame({ type: "room-activity", handle: "x", state: "responding" })).toBe(false);
    expect(isActivityFrame({ type: "room-activity", room: "geumul", handle: "x", state: "thinking" })).toBe(false);
  });
});

describe("folding frames", () => {
  it("a responding adds one entry per handle, with the frame's TTL and its task's title", () => {
    const next = applyActivity([], frame("conductor", "responding", { ttl_s: 30, thread: "t1", task: { key: "work/t1", title: "One" } }), T0);
    expect(next).toEqual<Responding[]>([{ handle: "conductor", thread: "t1", title: "One", since: T0, until: T0 + 30_000 }]);
  });

  it("a second responding for the same handle refreshes rather than duplicates", () => {
    let s = applyActivity([], frame("conductor", "responding"), T0);
    s = applyActivity(s, frame("@Conductor", "responding"), T0 + 5_000);
    expect(s).toHaveLength(1);
    expect(s[0].since).toBe(T0 + 5_000);
    expect(s[0].until).toBe(T0 + 5_000 + DEFAULT_TTL_MS);
  });

  it("done removes the handle and leaves the others", () => {
    let s = applyActivity([], frame("conductor", "responding"), T0);
    s = applyActivity(s, frame("growth", "responding"), T0);
    s = applyActivity(s, frame("conductor", "done"), T0 + 1);
    expect(s.map((r) => r.handle)).toEqual(["growth"]);
  });

  it("done for a handle that was never responding is a no-op", () => {
    expect(applyActivity([], frame("ghost", "done"), T0)).toEqual([]);
  });
});

describe("settling and expiring", () => {
  it("a message from the handle ends its turn", () => {
    const s = applyActivity([], frame("growth", "responding"), T0);
    expect(settleActivity(s, "growth")).toEqual([]);
    expect(settleActivity(s, "@GROWTH")).toEqual([]);
  });

  it("a message from someone else leaves it standing, and returns the same array", () => {
    const s = applyActivity([], frame("growth", "responding"), T0);
    expect(settleActivity(s, "finance")).toBe(s);
    expect(settleActivity(s, null)).toBe(s);
  });

  it("an entry past its TTL is dropped; an untouched list is the same array", () => {
    const s = applyActivity([], frame("growth", "responding", { ttl_s: 10 }), T0);
    expect(expireActivity(s, T0 + 9_999)).toBe(s);
    expect(expireActivity(s, T0 + 10_000)).toEqual([]);
  });
});

describe("splitting by where the turn lands", () => {
  const entry = (handle: string, thread: string | null | undefined): Responding => ({ handle, thread, since: T0, until: T0 + 1 });

  it("in the channel, the channel's turns are here and thread turns are grouped by their thread", () => {
    const { here, elsewhere } = splitActivity(
      [entry("growth", null), entry("conductor", "t1"), entry("risk", "t1"), entry("ops", "t2")],
      (thread) => thread === null,
    );
    expect(here.map((r) => r.handle)).toEqual(["growth"]);
    expect([...elsewhere.keys()]).toEqual(["t1", "t2"]);
    expect(elsewhere.get("t1")?.map((r) => r.handle)).toEqual(["conductor", "risk"]);
  });

  it("inside a thread, only that thread's turns are here, and the channel's are under \"\"", () => {
    const { here, elsewhere } = splitActivity([entry("growth", null), entry("conductor", "t1")], (thread) => thread === "t1");
    expect(here.map((r) => r.handle)).toEqual(["conductor"]);
    expect(elsewhere.get("")?.map((r) => r.handle)).toEqual(["growth"]);
  });

  it("a turn whose thread nobody said is here, wherever that is", () => {
    const { here, elsewhere } = splitActivity([entry("growth", undefined)], (thread) => thread === "t1");
    expect(here.map((r) => r.handle)).toEqual(["growth"]);
    expect(elsewhere.size).toBe(0);
  });
});
