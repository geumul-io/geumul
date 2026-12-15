// Mycelium's side, for the mock: the rooms on Julia's hub, and the messages in
// them that mention geumul assets, kept so the places an asset is discussed
// (`threads`) can be counted from them, and a post counted in; and each room's
// threads, read a page at a time, and a new task, for the thread panel.
//
// `furniture-kit` is where the furniture studio's chair, piano and ikebana were
// argued over; `showcase` is the sample models' (and where @design posts the
// windmill as it works); `geumul` is the team's own room; `factory-sim`
// mentions none of them.

import type { MyceliumRoom, NewTaskBody, PostBody, Posted, RoomMember, TaskStatus, Thread, ThreadList, ThreadMessage, ThreadPage, ThreadSummary } from "@/lib/mycelium";
import type { WorkedOn } from "@/lib/threads";
import { AGENTS, parseRef, sameThing, TOKEN_IN_TEXT } from "../lib/context-line.ts";
import { IN_PROGRESS, NOW, SHOWCASE, STUDIO } from "./fixtures.ts";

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
  /** The assets and scenes it mentions, without versions. */
  refs: string[];
}

interface Place {
  kind: Thread["kind"];
  title: string;
  status: TaskStatus;
  owner?: string;
  /** When the task itself last changed (made, claimed, resolved). */
  updated: string;
}

export interface MyceliumState {
  rooms: Map<string, MyceliumRoom>;
  /** Each room's tasks and board items, by "room|thread". */
  places: Map<string, Place>;
  messages: Message[];
  next: number;
  /** Asset id → the threads its versions were made in (on the server, build (a)'s record in .geumul). */
  madeIn: Map<string, MadeIn[]>;
}

/** Versions of an asset made in a thread: their numbers, or none to mean every one (a story still adding them). */
interface MadeIn {
  room: string;
  thread: string | null;
  versions: number[];
}

const person = (handle: string): RoomMember => ({ handle, kind: "person" });
const agent = (handle: string, working = false): RoomMember => ({ handle, kind: "agent", ...(working ? { working } : {}) });

/** The rooms and their messages, made after the projects (they name their assets' ids). */
export function makeMycelium(): MyceliumState {
  const state: MyceliumState = { rooms: new Map(), places: new Map(), messages: [], next: 1, madeIn: new Map() };
  const room = (name: string, members: RoomMember[]) => state.rooms.set(name, { room: name, members, last_activity: iso(24 * 60), url: roomUrl(name) });
  room("geumul", [person("julia"), agent("lead", true), agent("design"), agent("coder", true), agent("research")]);
  // both mid-turn, as the socket's frames say (socket.ts, WORKING)
  room("furniture-kit", [person("julia"), agent("design", true), agent("coder", true)]);
  room("factory-sim", [person("julia"), agent("research", true)]);
  room("showcase", [person("julia"), agent("design", true), agent("coder"), agent("research"), agent("lead")]);
  const place = (r: string, thread: string, kind: Thread["kind"], title: string, status: TaskStatus, owner?: string) =>
    state.places.set(`${r}|${thread}`, { kind, title, status, ...(owner ? { owner } : {}), updated: iso(1500) });
  place("furniture-kit", "t_chair", "task", "Chair: a back that reads at a glance", "working", "design");
  place("furniture-kit", "t_felt", "task", "Felt colors across the kit", "open");
  place("furniture-kit", "t_lamp", "task", "Grand piano: brass for the pedals", "done", "design");
  place("furniture-kit", "t_stool", "task", "Footstool: match the chair's leather", "blocked", "coder");
  place("geumul", "b_showroom", "board", "Showroom scene: which chair?", "open");
  place("showcase", "t_garden", "task", "A garden for the samples", "working", "design");
  place("showcase", "t_samples", "task", "Sample models, one per area", "done", "lead");
  place("showcase", "t_windmill", "task", "A windmill for the garden", "working", "design");
  place("showcase", "t_espresso", "task", "Espresso machine: a colour, not steel", "done", "design");

  const say = (r: string, from: string, minutesAgo: number, text: string, thread?: string) =>
    post(state, { room: r, thread, text, context: { token: "" } }, from, iso(minutesAgo));

  const { chair, lamp, vase, hero } = STUDIO;
  // the chair is the much-discussed one
  say("furniture-kit", "julia", 1450, `the chair reads heavy from the front, can we thin the back? ${tok(chair, 2)}`, "t_chair");
  say("furniture-kit", "design", 1400, `on it: a thinner shell, and the cushions buttoned. ${tok(chair, 2)} is the one I'm changing`, "t_chair");
  say("furniture-kit", "coder", 600, `the deeper cushions are in ${tok(chair, 2)}; the leather is next`, "t_chair");
  say("furniture-kit", "design", 12, `v3 is up: green leather, buttoned, an ottoman to match. ${tok(chair, 3)}`, "t_chair");
  say("furniture-kit", "julia", 11, `yes, that's it. tagging ${tok(chair, 3)} hero`, "t_chair");
  // sent from the thread panel, with what was on screen
  post(state, { room: "furniture-kit", thread: "t_chair", text: "the shell's top edge catches the light here, round it a touch more?", context: { token: `geumul:furniture-studio/scene/showroom`, selection: ["chair"] } }, "julia", iso(10.5));
  // a long one, naming the project's files as agents do: paths, bare names, in backticks and not
  say("furniture-kit", "coder", 10, [
    "checked v3 in the showroom before the render:",
    "- `scenes/showroom.scene.json` places the chair at the origin, turned 20°, so the buttoned back faces the camera",
    "- grand-piano.glb stands behind it, lid open; at that distance the brass pedals read past the ottoman, which is what we wanted",
    "- models/ikebana.glb is unchanged",
    "- the cushions catch the key light from the left, so the green leather reads lighter than in the swatch",
    "- the shadow under the seat is soft enough at this light size; no change there",
    "- the shell's top edge has a 2 mm round, which shows at the catalogue size",
    "- nothing in the scene moved, so the showroom camera still frames all three",
    "next: the render, from the showroom camera.",
  ].join("\n"), "t_chair");
  say("furniture-kit", "coder", 9, `rendered the catalogue shot from it: ${tok(hero, 2)}, ${tok(chair, 3)} in the showroom camera`, "t_chair");
  say("furniture-kit", "design", 380, `the felt floor and the chair's leather should sit together: ${tok(chair, 2)}`, "t_felt");
  say("furniture-kit", "julia", 200, `who has ${tok(chair)}? the catalogue needs it by Friday`);
  say("furniture-kit", "coder", 190, `${tok(chair, 2)} is in the showroom for now`);
  say("furniture-kit", "design", 13, `v3 of ${tok(chair)} is coming in a minute`);
  say("geumul", "lead", 300, `can we use ${tok(chair, 1)} in the showroom demo, or wait for v3?`);
  say("geumul", "coder", 290, `the showroom scene still places ${tok(chair, 1)}, I'll move it when v3 lands`);
  say("geumul", "julia", 45, `${tok(chair, 3)} or the old one for geumul:scene/showroom?`, "b_showroom");
  say("geumul", "design", 31, `${tok(chair, 3)}: it's the one in the catalogue`, "b_showroom");
  say("geumul", "julia", 20, "geumul:scene/showroom reads too dark on the left, more fill?");

  say("furniture-kit", "julia", 700, `the piano's lid hides the strings, prop it open? ${tok(lamp, 1)}`, "t_lamp");
  say("furniture-kit", "design", 38, `brass for the pedals, the case stays black: ${tok(lamp, 3)}`, "t_lamp");
  say("furniture-kit", "julia", 95, `thinned the bowl's lip by hand, ${tok(vase, 4)}`);

  const windmill = IN_PROGRESS.id!;
  say("showcase", "julia", 44, "a windmill for the garden, past the pavilion: white sails, a dark green tower", "t_windmill");
  say("showcase", "design", 40, `blocked it out: ${tok(windmill, 1)}`, "t_windmill");
  say("showcase", "design", 9, `a stage round the tower and a door at the foot: ${tok(windmill, 3)}. more coming`, "t_windmill");
  say("factory-sim", "research", 240, "the conveyor's timing is off by a frame at 60 fps");

  // the showcase: the sculpted samples, and a garden scene of three of them
  const sample = (name: keyof typeof SHOWCASE, v?: number) => tok(SHOWCASE[name]!, v);
  say("showcase", "julia", 80, "models from a variety of uses, corporate to science, that just look good. scripts only, no big files", "t_samples");
  say("showcase", "lead", 70, `five, one per area: ${sample("espresso-machine", 2)}, ${sample("pavilion", 2)}, ${sample("floating-island", 2)}, ${sample("knot-sculpture", 2)}, ${sample("dna-helix", 2)}`, "t_samples");
  say("showcase", "julia", 52, "these are lovely. the pavilion's roof!", "t_samples");
  say("showcase", "julia", 45, `can they stand somewhere together? the pavilion with ${sample("sunflower")} around it`, "t_garden");
  say("showcase", "design", 40, `a garden: ${sample("pavilion", 2)} at the back, the knot beside the steps, three sunflowers along the path`, "t_garden");
  post(state, { room: "showcase", thread: "t_garden", text: "the smallest sunflower a bit smaller still?", context: { token: "geumul:showcase/scene/garden", selection: ["sunflower-3"] } }, "julia", iso(26));
  say("showcase", "design", 12, "done, and a warmer sun: geumul:showcase/scene/garden", "t_garden");
  say("showcase", "research", 35, `the DNA model is 0.6 m tall, so its render is portrait: ${sample("dna-helix", 2)}`);
  say("showcase", "coder", 22, `${sample("floating-island", 2)} looks best from low down, the waterfall shows`);
  say("showcase", "julia", 15, `the espresso machine could go on the desk scene with ${sample("dna-helix")}`);
  say("showcase", "design", 8, "it's there: geumul:showcase/scene/desk");
  say("showcase", "julia", 30, `${sample("espresso-machine", 1)} is lovely but all steel. bottle green?`, "t_espresso");
  say("showcase", "design", 6, `v2: a bottle-green body, a walnut handle and knob, two cups warming on top. ${sample("espresso-machine", 2)}`, "t_espresso");
  say("showcase", "julia", 5, "the cups on top! yes", "t_espresso");

  // where each version was made: the thread panel's "Worked on in"
  state.madeIn.set(chair, [
    { room: "furniture-kit", thread: null, versions: [1] },
    { room: "furniture-kit", thread: "t_felt", versions: [2] },
    { room: "furniture-kit", thread: "t_chair", versions: [3] },
  ]);
  state.madeIn.set(lamp, [{ room: "furniture-kit", thread: "t_lamp", versions: [1, 2, 3] }]);
  state.madeIn.set(vase, [{ room: "furniture-kit", thread: null, versions: [4] }]);
  state.madeIn.set(SHOWCASE["espresso-machine"]!, [{ room: "showcase", thread: "t_espresso", versions: [2] }]);
  state.madeIn.set(windmill, [{ room: "showcase", thread: "t_windmill", versions: [] }]);
  return state;
}

/**
 * The context block the server puts under a message from the page (context_line.py
 * context_block), as far as the mock knows: a scene's name labels it, or the
 * model's file name the caller gives.
 */
export function contextBlock(context: NonNullable<PostBody["context"]>, model?: string, origin = "http://127.0.0.1:5180"): string {
  const id = context.token.replace(/^geumul:/, "");
  const label = parseRef(context.token)?.scene ?? model;
  const rows = [`ref: ${context.token}`, ...(label ? [`label: ${label}`] : []), `url: ${origin}/a/${id}`];
  if (context.selection?.length) rows.push(`selected: ${context.selection.join(", ")}`);
  if (context.shot) rows.push(`shot: ${context.shot.name} at ${context.shot.time} s`);
  rows.push(`agents: ${AGENTS}`);
  return ["```mycelium-context", ...rows, "```"].join("\n");
}

/** Puts a message in a room, as the hub would. A post counts as mentioning what it's about. */
export function post(state: MyceliumState, body: PostBody, from: string, at = new Date().toISOString(), model?: string): Posted {
  const room = state.rooms.get(body.room);
  if (!room) throw new Error(`no room "${body.room}"`);
  const thread = body.thread ?? null;
  if (thread && !state.places.has(`${body.room}|${thread}`)) throw new Error(`no thread "${thread}" in ${body.room}`);
  const refs = [...new Set([...(body.text.match(TOKEN_IN_TEXT) ?? []), ...(body.context?.token ? [body.context.token] : [])].map(base))];
  const id = `m_${(state.next++).toString(36).padStart(6, "0")}`;
  // nothing open on the page: the text alone, with no context block
  const text = body.context?.token ? `${body.text.trimEnd()}\n\n${contextBlock(body.context, model)}` : body.text;
  state.messages.push({ id, room: body.room, thread, from, at, text, refs });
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

const PAGE = 50;

const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim().slice(0, 200) ?? "";

function summary(state: MyceliumState, room: string, thread: string | null): ThreadSummary {
  const said = state.messages.filter((m) => m.room === room && m.thread === thread).sort((a, b) => b.at.localeCompare(a.at));
  const newest = said[0];
  const place = thread ? state.places.get(`${room}|${thread}`) : undefined;
  const updated = place?.updated ?? "1970-01-01T00:00:00.000Z";
  return {
    room,
    thread_id: thread,
    kind: thread ? "task" : "channel",
    title: place?.title ?? room,
    ...(place ? { status: place.status, ...(place.owner ? { owner: place.owner } : {}) } : {}),
    ...(newest ? { latest: { from: newest.from, text: firstLine(newest.text), at: newest.at } } : {}),
    last_activity: newest && newest.at > updated ? newest.at : updated,
    url: threadUrl(room, thread),
  };
}

/** GET /api/mycelium/rooms/:room/threads: the channel (first page only), then every task, newest activity first. */
export function roomThreads(state: MyceliumState, room: string, q: URLSearchParams): ThreadList | { error: string; status: number } {
  if (!state.rooms.has(room)) return { error: `no room "${room}"`, status: 404 };
  const status = q.get("status") ?? "";
  if (!["", "open", "done"].includes(status)) return { error: "status is open or done", status: 400 };
  const limit = Number(q.get("limit") ?? PAGE);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return { error: "limit is 1 to 200", status: 400 };
  const before = q.get("before") ?? "";
  const words = (q.get("q") ?? "").trim().toLowerCase();
  const said = (thread: string | null) => state.messages.some((m) => m.room === room && m.thread === thread && m.text.toLowerCase().includes(words));
  let rows = [...state.places.keys()]
    .filter((k) => k.startsWith(`${room}|`))
    .map((k) => summary(state, room, k.slice(room.length + 1)))
    .filter((r) => !status || (r.status === "done") === (status === "done"))
    .filter((r) => !words || r.title.toLowerCase().includes(words) || said(r.thread_id))
    .sort((a, b) => b.last_activity.localeCompare(a.last_activity));
  if (before) rows = rows.filter((r) => r.last_activity < before);
  const channel = !status && !before && (!words || said(null) || room.includes(words)) ? [summary(state, room, null)] : [];
  const all = [...channel, ...rows];
  const page = all.slice(0, limit);
  const lastTask = [...page].reverse().find((r) => r.kind === "task");
  return { threads: page, next: all.length > limit && lastTask ? lastTask.last_activity : null };
}

/** GET /api/mycelium/rooms/:room/threads/:thread|channel/messages: the newest page, oldest first within it. */
export function threadMessages(state: MyceliumState, room: string, thread: string, q: URLSearchParams): ThreadPage | { error: string; status: number } {
  if (!state.rooms.has(room)) return { error: `no room "${room}"`, status: 404 };
  const id = thread === "channel" ? null : thread;
  if (id && !state.places.has(`${room}|${id}`)) return { error: `no thread "${thread}" in ${room}`, status: 404 };
  const limit = Number(q.get("limit") ?? PAGE);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return { error: "limit is 1 to 200", status: 400 };
  const before = q.get("before") ?? "";
  const kinds = new Map(state.rooms.get(room)!.members.map((m) => [m.handle, m.kind]));
  const said = state.messages
    .filter((m) => m.room === room && m.thread === id && (!before || m.at < before))
    .sort((a, b) => b.at.localeCompare(a.at));
  const page = said.slice(0, limit).reverse();
  const messages: ThreadMessage[] = page.map((m) => ({ id: m.id, from: m.from, kind: kinds.get(m.from) === "person" ? "person" : "agent", at: m.at, text: m.text }));
  return { messages, next: said.length > limit && messages.length ? messages[0].at : null };
}

/** POST /api/mycelium/tasks: a new task in the room, as the person; its body isn't a message. */
export function newTask(state: MyceliumState, body: NewTaskBody, at = new Date().toISOString()): ThreadSummary {
  const id = `t_${(state.next++).toString(36).padStart(6, "0")}`;
  const owner = body.for?.replace(/^@/, "");
  state.places.set(`${body.room}|${id}`, { kind: "task", title: body.title.trim().split("\n")[0], status: owner ? "working" : "open", ...(owner ? { owner } : {}), updated: at });
  return summary(state, body.room, id);
}

/**
 * GET /api/projects/:slug/assets/:id/worked-on: the threads an asset's
 * versions were made in, newest first, from its versions (number, hash, when).
 * Spec only until build (a) records the thread on each version.
 */
export function workedOn(state: MyceliumState, assetId: string, versions: { v: number; hash: string; at: string }[]): WorkedOn[] {
  const out: WorkedOn[] = [];
  for (const m of state.madeIn.get(assetId) ?? []) {
    const vs = versions.filter((v) => (m.versions.length ? m.versions.includes(v.v) : true)).sort((a, b) => b.at.localeCompare(a.at));
    if (!vs.length || !state.rooms.has(m.room)) continue;
    const s = summary(state, m.room, m.thread);
    out.push({ room: m.room, thread_id: m.thread, kind: s.kind, title: s.title, ...(s.status ? { status: s.status } : {}), versions: vs.map((v) => v.hash), last_at: vs[0].at });
  }
  return out.sort((a, b) => b.last_at.localeCompare(a.last_at));
}
