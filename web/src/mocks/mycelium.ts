// Mycelium's side, for the mock: the rooms on Julia's hub, and the messages in
// them that mention geumul assets, kept so the places an asset is discussed
// (`threads`) can be counted from them, and a post counted in. geumul writes
// and Mycelium renders: no route here returns a message.
//
// `furniture-kit` is where the furniture studio's chair, lamp and vase were
// argued over (and where @design posts the pendant lamp as it works);
// `geumul` is the team's own room; `factory-sim` mentions none of them.

import type { MyceliumRoom, PostBody, Posted, RoomMember, Thread } from "@/lib/mycelium";
import { NOW, PENDANT, STUDIO } from "./fixtures.ts";

const MIN = 60_000;
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN).toISOString();

/** Where the mock says Mycelium is: its web app, which a thread opens in. */
export const HUB = "http://localhost:3000";
const roomUrl = (room: string) => `${HUB}/rooms/${encodeURIComponent(room)}`;
const threadUrl = (room: string, thread: string | null) => (thread ? `${roomUrl(room)}/board/${encodeURIComponent(thread)}` : roomUrl(room));

/** "geumul:7k2p9qxm@v3" → "geumul:7k2p9qxm": the asset (or scene), whatever the version. */
const base = (token: string) => token.replace(/@v\d+$/, "");
const tok = (id: string, v?: number) => `geumul:${id.replace(/^a_/, "")}${v ? `@v${v}` : ""}`;
/** An asset's token, or a scene's ("geumul:scene/showroom"). */
const TOKEN = /geumul:(?:[0-9a-hjkmnp-tv-z]{8}|scene\/[A-Za-z0-9][A-Za-z0-9_-]*)(?:@v\d+)?/g;

interface Message {
  id: string;
  room: string;
  /** Null for the room's channel. */
  thread: string | null;
  from: string;
  at: string;
  /** The assets and scenes it mentions, without versions. */
  refs: string[];
}

interface Place {
  kind: Thread["kind"];
  title: string;
}

export interface MyceliumState {
  rooms: Map<string, MyceliumRoom>;
  /** Each room's tasks and board items, by "room|thread". */
  places: Map<string, Place>;
  messages: Message[];
  next: number;
}

const person = (handle: string): RoomMember => ({ handle, kind: "person" });
const agent = (handle: string, working = false): RoomMember => ({ handle, kind: "agent", ...(working ? { working } : {}) });

/** The rooms and their messages, made after the projects (they name their assets' ids). */
export function makeMycelium(): MyceliumState {
  const state: MyceliumState = { rooms: new Map(), places: new Map(), messages: [], next: 1 };
  const room = (name: string, members: RoomMember[]) => state.rooms.set(name, { room: name, members, last_activity: iso(24 * 60), url: roomUrl(name) });
  room("geumul", [person("julia"), agent("lead", true), agent("design"), agent("coder", true), agent("research")]);
  room("furniture-kit", [person("julia"), agent("design"), agent("coder")]);
  room("factory-sim", [person("julia"), agent("research", true)]);
  const place = (r: string, thread: string, kind: Thread["kind"], title: string) => state.places.set(`${r}|${thread}`, { kind, title });
  place("furniture-kit", "t_chair", "task", "Chair: a back that reads at a glance");
  place("furniture-kit", "t_felt", "task", "Felt colours across the kit");
  place("furniture-kit", "t_lamp", "task", "Desk lamp: a brass stem");
  place("furniture-kit", "t_pendant", "task", "A pendant lamp for the dining set");
  place("geumul", "b_showroom", "board", "Showroom scene: which chair?");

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
  return state;
}

/** Puts a message in a room, as the hub would. A post counts as mentioning what it's about. */
export function post(state: MyceliumState, body: PostBody, from: string, at = new Date().toISOString()): Posted {
  const room = state.rooms.get(body.room);
  if (!room) throw new Error(`no room "${body.room}"`);
  const thread = body.thread ?? null;
  if (thread && !state.places.has(`${body.room}|${thread}`)) throw new Error(`no thread "${thread}" in ${body.room}`);
  const refs = [...new Set([...(body.text.match(TOKEN) ?? []), ...(body.context.token ? [body.context.token] : [])].map(base))];
  const id = `m_${(state.next++).toString(36).padStart(6, "0")}`;
  state.messages.push({ id, room: body.room, thread, from, at, refs });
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
