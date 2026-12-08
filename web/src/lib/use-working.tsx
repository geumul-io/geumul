// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// Who is working in a room, for the thread panel's "is working" line: the
// relay's activity frames over the live socket ({ type: "watch-room", room },
// server/room_activity.py), folded with the room's members' working status,
// read every 10 s, as Mycelium's channel folds the hub's frames with herdr's
// (lib/working.ts). A Mycelium too old to send frames leaves the status alone,
// and nothing says so.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLive } from "@/lib/live";
import type { RoomMember } from "@/lib/mycelium";
import { usePoll } from "@/lib/threads";
import {
  applyActivity,
  expireActivity,
  isActivityFrame,
  isSaidFrame,
  noteMembers,
  noteTurnThread,
  settleActivity,
  withMemberState,
  type MemberState,
  type Responding,
} from "@/lib/working";

export interface Working {
  /** The room it's about. */
  room: string | null;
  responding: Responding[];
  /** The room's members as last read; undefined until then. */
  members: RoomMember[] | undefined;
}

const NONE: Working = { room: null, responding: [], members: undefined };
const WorkingContext = createContext<Working>(NONE);

/** The shell's: the threads' room, read once (useWorking) for the panel and the folded strip's icon. */
export function WorkingProvider({ value, children }: { value: Working; children: ReactNode }) {
  return <WorkingContext.Provider value={value}>{children}</WorkingContext.Provider>;
}

/** "@design is working", "@design and @coder are working", "@a, @b and 2 others are working", as the line names them. */
export function workingSentence(responding: Responding[]): string | undefined {
  if (!responding.length) return undefined;
  const named = responding.slice(0, responding.length > 2 ? 2 : responding.length).map((r) => `@${r.handle}`);
  const more = responding.length - named.length;
  const who = more > 0 ? `${named.join(", ")} and ${more} ${more === 1 ? "other" : "others"}` : named.join(" and ");
  return `${who} ${responding.length === 1 ? "is" : "are"} working`;
}

/** Who's working in the threads' room, from the shell's WorkingProvider. */
export function useRoomWorking(): Working {
  return useContext(WorkingContext);
}

type Turns = ReadonlyMap<string, { thread: string | null; title?: string }>;

/** Who's responding in `room` now, and its members as last read. */
export function useWorking(room: string | null): Working {
  const { status, send, subscribe } = useLive();
  const [entries, setEntries] = useState<Responding[]>([]);
  const [turns, setTurns] = useState<Turns>(() => new Map());
  const [states, setStates] = useState<ReadonlyMap<string, MemberState>>(() => new Map());
  const [members, setMembers] = useState<{ room: string; list: RoomMember[] }>();
  // A new room starts from nothing: what was heard in the last isn't this one's.
  const [was, setWas] = useState(room);
  if (room !== was) {
    setWas(room);
    setEntries([]);
    setTurns(new Map());
    setStates(new Map());
  }

  useEffect(() => {
    if (!room) return;
    return subscribe((m) => {
      if (m.room !== room) return;
      if (isActivityFrame(m)) {
        setEntries((prev) => applyActivity(prev, m, Date.now()));
        setTurns((prev) => noteTurnThread(prev, m));
      } else if (isSaidFrame(m)) setEntries((prev) => settleActivity(prev, m.handle));
    });
  }, [room, subscribe]);

  useEffect(() => {
    if (!room || status !== "live") return;
    send({ type: "watch-room", room });
    return () => void send({ type: "unwatch-room" });
  }, [room, status, send]);

  useEffect(() => {
    const tick = setInterval(() => setEntries((prev) => expireActivity(prev, Date.now())), 1_000);
    return () => clearInterval(tick);
  }, []);

  usePoll(
    async (signal) => {
      if (!room) return;
      const r = await fetch(`/api/mycelium/rooms/${encodeURIComponent(room)}/members`, { signal });
      if (!r.ok) return;
      const list = (await r.json()) as RoomMember[];
      setMembers({ room, list });
      // an agent's status decides for it; a person has none that says whether they're mid-turn
      const agents = list.filter((m) => m.kind === "agent").map((m) => ({ handle: m.handle, status: m.working ? "working" : "idle" }));
      setStates((prev) => noteMembers(prev, agents, Date.now()));
    },
    [room],
  );

  const responding = useMemo(() => withMemberState(entries, states, turns), [entries, states, turns]);
  const list = members?.room === room ? members.list : undefined;
  return useMemo(() => ({ room, responding, members: list }), [room, responding, list]);
}
