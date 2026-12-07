// Mycelium's side, for the mock: the rooms on Julia's hub, their tasks and
// the messages in them. They answer the mention search (the places an asset is
// mentioned, counted) and the thread panel: a room's threads, newest first,
// one thread's messages, a post, a new task, and where an asset's versions
// were made (`workedOn`, which on the server comes from .geumul).
//
// `furniture-kit` is where the furniture studio's chair, lamp and vase were
// argued over (and where @design posts the pendant lamp as it works);
// `geumul` is the team's own room; `factory-sim` mentions none of them.

import type { MyceliumRoom, PostBody, Posted, RoomMember, Thread } from "@/lib/mycelium";
import type { MessagePage, NewTask, TaskStatus, ThreadMessage, ThreadPage, ThreadSummary, WorkedOn } from "@/lib/threads";
import { sameThing, TOKEN_IN_TEXT } from "../lib/context-line.ts";
import { NOW, PENDANT, STUDIO } from "./fixtures.ts";

const MIN = 60_000;
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN).toISOString();

/** Where the mock says Mycelium is: its web app, which a thread opens in. */
export const HUB = "http://localhost:3000";
const roomUrl = (room: string) => `${HUB}/rooms/${encodeURIComponent(room)}`;
const threadUrl = (room: string, thread: string | null) => (thread ? `${roomUrl(room)}/board/${encodeURIComponent(thread)}` : roomUrl(room));

/** "geumul:shelf/7k2p9qxm@v3" → "geumul:7k2p9qxm": the asset (or scene), whatever the version or the form. */
const base = (token: string) => sameThing(token) ?? token;
const tok = (id: string, v?: number) => `geumul:${id.replace(/^a_/, "")}${v ? `@v${v}` : ""}`;

interface Message {
  id: string;
  room: string;
  /** Null for the room's channel. */
  thread: string | null;
  from: string;
  at: string;
  text: string;
  /** A board move, drawn as a notice line. */
  notice?: { label: string; detail?: string };
  /** The assets and scenes it mentions, without versions. */
  refs: string[];
}

interface Place {
  kind: Thread["kind"];
  title: string;
  status: TaskStatus;
  owner?: string;
  floor?: string;
}

/** Where each asset's versions were made, by version number: on the server, .geumul says. Filled in after the projects. */
export interface MadeIn {
  room: string;
  /** Null for the channel. */
  thread: string | null;
  versions: number[];
}

export interface MyceliumState {
  rooms: Map<string, MyceliumRoom>;
  /** Each room's tasks and board items, by "room|thread". */
  places: Map<string, Place>;
  messages: Message[];
  next: number;
  /** Asset id → the threads its versions were made in. */
  madeIn: Map<string, MadeIn[]>;
}

const person = (handle: string): RoomMember => ({ handle, kind: "person" });
const agent = (handle: string, working = false): RoomMember => ({ handle, kind: "agent", ...(working ? { working } : {}) });

/** The rooms and their messages, made after the projects (they name their assets' ids). */
export function makeMycelium(): MyceliumState {
  const state: MyceliumState = { rooms: new Map(), places: new Map(), messages: [], next: 1, madeIn: new Map() };
  const room = (name: string, members: RoomMember[]) => state.rooms.set(name, { room: name, members, last_activity: iso(24 * 60), url: roomUrl(name) });
  room("geumul", [person("julia"), agent("lead", true), agent("design"), agent("coder", true), agent("research")]);
  room("furniture-kit", [person("julia"), agent("design"), agent("coder")]);
  room("factory-sim", [person("julia"), agent("research", true)]);
  const place = (r: string, thread: string, kind: Thread["kind"], title: string, status: TaskStatus, owner?: string, floor?: string, minutesAgo = 1500) => {
    state.places.set(`${r}|${thread}`, { kind, title, status, owner, floor });
    state.messages.push({ id: `m_${(state.next++).toString(36).padStart(6, "0")}`, room: r, thread, from: "lead", at: iso(minutesAgo), text: "", notice: { label: "New task", detail: owner ? `@lead for @${owner}` : undefined }, refs: [] });
  };
  place("furniture-kit", "t_chair", "task", "Chair: a back that reads at a glance", "claimed", "design", undefined, 1460);
  place("furniture-kit", "t_felt", "task", "Felt colors across the kit", "done", "design", undefined, 400);
  place("furniture-kit", "t_lamp", "task", "Desk lamp: a brass stem", "done", "design", undefined, 720);
  place("furniture-kit", "t_pendant", "task", "A pendant lamp for the dining set", "claimed", "design", "design", 46);
  place("furniture-kit", "t_crate", "task", "Where the crate came from, and its license", "new", "research", undefined, 30);
  place("geumul", "b_showroom", "board", "Showroom scene: which chair?", "blocked", "lead", undefined, 50);

  const say = (r: string, from: string, minutesAgo: number, text: string, thread?: string) =>
    post(state, { room: r, thread, text, context: { token: "" } }, from, iso(minutesAgo));

  const { chair, lamp, vase, hero } = STUDIO;
  // the chair is the much-discussed one
  say("furniture-kit", "julia", 1450, `the chair reads heavy from the front, can we thin the back? ${tok(chair, 2)}`, "t_chair");
  say("furniture-kit", "design", 1400, `on it: one wide rail instead of two. ${tok(chair, 2)} is the one I'm changing`, "t_chair");
  say("furniture-kit", "coder", 600, `the seat's bevel is in ${tok(chair, 2)}; the rail is next`, "t_chair");
  say("furniture-kit", "design", 12, `v3 is up: one wide rail, bevelled seat, teal felt. ${tok(chair, 3)}`, "t_chair");
  say("furniture-kit", "julia", 11, `yes, that's it. tagging ${tok(chair, 3)} hero`, "t_chair");
  say("furniture-kit", "coder", 9, `rendered the catalogue shot from it: ${tok(hero, 2)}, ${tok(chair, 3)} in the showroom camera`, "t_chair");
  say("furniture-kit", "design", 380, `the chair's felt and the stool's should match: ${tok(chair, 2)}`, "t_felt");
  say("furniture-kit", "julia", 200, `who has ${tok(chair)}? the catalogue needs it by Friday`);
  say("furniture-kit", "coder", 190, `${tok(chair, 2)} is in the showroom for now`);
  say("furniture-kit", "design", 13, `v3 of ${tok(chair)} is coming in a minute`);
  say("geumul", "lead", 300, `can we use ${tok(chair, 1)} in the showroom demo, or wait for v3?`);
  say("geumul", "coder", 290, `the showroom scene still places ${tok(chair, 1)}, I'll move it when v3 lands`);
  say("geumul", "julia", 45, `${tok(chair, 3)} or the old one for geumul:scene/showroom?`, "b_showroom");
  say("geumul", "design", 31, `${tok(chair, 3)}: it's the one in the catalogue`, "b_showroom");
  say("geumul", "julia", 20, "geumul:scene/showroom reads too dark on the left, more fill?");

  say("furniture-kit", "julia", 700, `the lamp's shade throws light in your eyes, tip it down? ${tok(lamp, 1)}`, "t_lamp");
  say("furniture-kit", "design", 38, `brass for the stem, the shade stays matte: ${tok(lamp, 3)}`, "t_lamp");
  say("furniture-kit", "julia", 95, `thinned the vase's lip by hand, ${tok(vase, 4)}`);

  const pendant = PENDANT.id!;
  say("furniture-kit", "julia", 44, "a pendant to hang over the oak table: brass, something warm. ~30 cm across", "t_pendant");
  say("furniture-kit", "design", 40, `blocked it out: ${tok(pendant, 1)}`, "t_pendant");
  say("furniture-kit", "design", 9, `brass cap and a 1.2 m cord: ${tok(pendant, 3)}. more coming`, "t_pendant");
  say("factory-sim", "research", 240, "the conveyor's timing is off by a frame at 60 fps");

  // where versions were made (geumul's own record, on the server)
  state.madeIn.set(chair, [
    { room: "furniture-kit", thread: null, versions: [1] },
    { room: "furniture-kit", thread: "t_felt", versions: [2] },
    { room: "furniture-kit", thread: "t_chair", versions: [3] },
  ]);
  state.madeIn.set(lamp, [{ room: "furniture-kit", thread: "t_lamp", versions: [1, 2, 3] }]);
  state.madeIn.set(vase, [{ room: "furniture-kit", thread: null, versions: [4] }]);
  state.madeIn.set(pendant, [{ room: "furniture-kit", thread: "t_pendant", versions: [] }]);
  return state;
}

/** Puts a message in a room, as the hub would. A post counts as mentioning what it's about. */
export function post(state: MyceliumState, body: PostBody, from: string, at = new Date().toISOString()): Posted {
  const room = state.rooms.get(body.room);
  if (!room) throw new Error(`no room "${body.room}"`);
  const thread = body.thread ?? null;
  if (thread && !state.places.has(`${body.room}|${thread}`)) throw new Error(`no thread "${thread}" in ${body.room}`);
  const refs = [...new Set([...(body.text.match(TOKEN_IN_TEXT) ?? []), ...(body.context.token ? [body.context.token] : [])].map(base))];
  const id = `m_${(state.next++).toString(36).padStart(6, "0")}`;
  state.messages.push({ id, room: body.room, thread, from, at, text: body.text, refs });
  if (at > room.last_activity) state.rooms.set(body.room, { ...room, last_activity: at });
  return { room: body.room, thread, message_id: id, url: `${threadUrl(body.room, thread)}#${id}` };
}

/** GET /api/mycelium/rooms: most recently active first. */
export function rooms(state: MyceliumState): MyceliumRoom[] {
  return [...state.rooms.values()].sort((a, b) => b.last_activity.localeCompare(a.last_activity));
}

/**
 * GET /api/mycelium/threads?ref=: every room's channel (a place to post, if
 * nothing else), then each task and board item with a message that mentions
 * the asset; newest first.
 */
export function threads(state: MyceliumState, ref: string): Thread[] {
  const asset = base(ref);
  const out = new Map<string, Thread>();
  for (const r of state.rooms.values()) {
    out.set(`${r.room}|`, { room: r.room, thread_id: null, kind: "channel", title: `#${r.room}`, last_activity: r.last_activity, mentions: 0, url: r.url });
  }
  for (const m of state.messages) {
    if (!m.refs.includes(asset)) continue;
    const key = `${m.room}|${m.thread ?? ""}`;
    const place = state.places.get(key);
    const t = out.get(key) ?? {
      room: m.room, thread_id: m.thread, kind: place!.kind, title: place!.title, last_activity: m.at, mentions: 0, url: threadUrl(m.room, m.thread),
    };
    out.set(key, { ...t, mentions: t.mentions + 1, last_activity: m.at > t.last_activity ? m.at : t.last_activity });
  }
  return [...out.values()].sort((a, b) => b.last_activity.localeCompare(a.last_activity));
}

// ---------- the thread panel ----------

const AGENTS = new Set(["lead", "design", "coder", "research", "public"]);
const PAGE = 30;
const firstLine = (text: string) => text.split("\n")[0].slice(0, 200);

function summary(state: MyceliumState, room: string, thread: string | null): ThreadSummary {
  const said = state.messages.filter((m) => m.room === room && m.thread === thread && !m.notice);
  const last = said.at(-1);
  const all = state.messages.filter((m) => m.room === room && m.thread === thread);
  const at = all.at(-1)?.at ?? state.rooms.get(room)!.last_activity;
  const latest = last ? { from: last.from, text: firstLine(last.text), at: last.at } : undefined;
  if (!thread) return { room, thread_id: null, kind: "channel", title: room, latest, last_activity: at, url: threadUrl(room, null) };
  const p = state.places.get(`${room}|${thread}`)!;
  return { room, thread_id: thread, kind: "task", title: p.title, status: p.status, owner: p.owner, floor: p.floor, latest, last_activity: at, url: threadUrl(room, thread) };
}

/** GET /api/mycelium/rooms/:room/threads: the channel first, then every task by newest activity. */
export function roomThreads(state: MyceliumState, room: string, q: { q?: string; status?: string; before?: string }): ThreadPage {
  if (!state.rooms.has(room)) throw new Error(`no room "${room}"`);
  const words = (q.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (t: ThreadSummary) =>
    words.length === 0 ||
    words.every((w) => t.title.toLowerCase().includes(w) || state.messages.some((m) => m.room === room && m.thread === t.thread_id && m.text.toLowerCase().includes(w)));
  const tasks = [...state.places.keys()].filter((k) => k.startsWith(`${room}|`)).map((k) => summary(state, room, k.split("|")[1]));
  const wanted = tasks
    .filter((t) => (q.status === "open" ? t.status !== "done" : q.status === "done" ? t.status === "done" : true))
    .filter(matches)
    .sort((a, b) => b.last_activity.localeCompare(a.last_activity))
    .filter((t) => !q.before || t.last_activity < q.before);
  const channel = summary(state, room, null);
  const page = wanted.slice(0, PAGE);
  const withChannel = !q.before && q.status !== "done" && q.status !== "open" && matches(channel) ? [channel, ...page] : page;
  return { threads: withChannel, next: wanted.length > PAGE ? page.at(-1)!.last_activity : null };
}

/** GET /api/mycelium/rooms/:room/threads/:thread/messages: oldest first, PAGE at a time, newest page first. */
export function threadMessages(state: MyceliumState, room: string, thread: string | null, before?: string): MessagePage {
  if (!state.rooms.has(room)) throw new Error(`no room "${room}"`);
  if (thread && !state.places.has(`${room}|${thread}`)) throw new Error(`no thread "${thread}" in ${room}`);
  const all = state.messages
    .filter((m) => m.room === room && m.thread === thread && (!before || m.at < before))
    .sort((a, b) => a.at.localeCompare(b.at));
  const page = all.slice(-PAGE);
  const messages: ThreadMessage[] = page.map((m) => ({ id: m.id, from: m.from, kind: AGENTS.has(m.from) ? "agent" : "person", at: m.at, text: m.text, ...(m.notice ? { notice: m.notice } : {}) }));
  return { messages, next: all.length > PAGE ? page[0].at : null };
}

/** POST /api/mycelium/tasks: a task in the room, its first message the text, with the view's line. */
export function addTask(state: MyceliumState, body: NewTask, from: string): ThreadSummary {
  if (!state.rooms.has(body.room)) throw new Error(`no room "${body.room}"`);
  const id = `t_${(state.next++).toString(36)}`;
  const at = new Date().toISOString();
  state.places.set(`${body.room}|${id}`, { kind: "task", title: body.title, status: "new", owner: body.for });
  state.messages.push({ id: `m_${(state.next++).toString(36).padStart(6, "0")}`, room: body.room, thread: null, from, at, text: "", notice: { label: "New task", detail: body.title }, refs: [] });
  state.messages.push({ id: `m_${(state.next++).toString(36).padStart(6, "0")}`, room: body.room, thread: id, from, at, text: "", notice: { label: "New task", detail: body.for ? `@${from} for @${body.for}` : `@${from}` }, refs: [] });
  post(state, { room: body.room, thread: id, text: body.text, context: body.context }, from, at);
  return summary(state, body.room, id);
}

/**
 * GET /api/mycelium/worked-on?ref=: the threads an asset's versions were made
 * in, newest first. `versions` are the asset's versions as the store has them
 * (number, hash, when); a version with no thread recorded isn't counted.
 */
export function workedOn(state: MyceliumState, assetId: string, versions: { v: number; hash: string; at: string }[]): WorkedOn[] {
  const made = state.madeIn.get(assetId) ?? [];
  const out: WorkedOn[] = [];
  for (const m of made) {
    // the pendant's story adds versions as it plays: all of them are made in its task
    const vs = versions.filter((v) => (m.versions.length ? m.versions.includes(v.v) : true)).sort((a, b) => b.at.localeCompare(a.at));
    if (!vs.length || !state.rooms.has(m.room)) continue;
    const s = summary(state, m.room, m.thread);
    out.push({ room: m.room, thread_id: m.thread, kind: s.kind, title: s.title, ...(s.status ? { status: s.status } : {}), versions: vs.map((v) => v.hash), last_at: vs[0].at });
  }
  return out.sort((a, b) => b.last_at.localeCompare(a.last_at));
}
