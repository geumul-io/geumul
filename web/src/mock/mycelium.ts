// Mycelium, as the sample data has it: three rooms, the threads that mention
// the sample's assets, and posting, kept in memory so a post's thread counts
// it. Replaced by the mock server's /api/mycelium routes when they land.

import type { MyceliumRoom, PostBody, Posted, Thread } from "@/lib/mycelium";

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60000).toISOString();
const MYC = "http://localhost:3000";

const ROOMS: MyceliumRoom[] = [
  {
    room: "geumul",
    members: [
      { handle: "julia", kind: "person" },
      { handle: "lead", kind: "agent", working: true },
      { handle: "design", kind: "agent" },
      { handle: "coder", kind: "agent", working: true },
      { handle: "research", kind: "agent" },
    ],
    last_activity: ago(2),
    url: `${MYC}/rooms/geumul`,
  },
  {
    room: "furniture-kit",
    members: [
      { handle: "julia", kind: "person" },
      { handle: "design", kind: "agent" },
      { handle: "coder", kind: "agent" },
    ],
    last_activity: ago(12),
    url: `${MYC}/rooms/furniture-kit`,
  },
  {
    room: "factory-sim",
    members: [
      { handle: "julia", kind: "person" },
      { handle: "research", kind: "agent", working: true },
    ],
    last_activity: ago(240),
    url: `${MYC}/rooms/factory-sim`,
  },
];

/** What's been posted here, by thread ("room|thread"), so counts move. */
const posted = new Map<string, number>();
let seq = 0;

export function mockRooms(): MyceliumRoom[] {
  return ROOMS;
}

/** The asset a token names: "geumul:chair@v3" → "chair". */
const assetOf = (ref: string) => ref.replace(/^geumul:/, "").replace(/@v\d+$/, "");

/** Every room's channel, then the tasks and board items that mention the asset. */
export function mockThreads(ref: string): Thread[] {
  const id = assetOf(ref);
  const name = id.split("/").pop() ?? id;
  const channel = (r: MyceliumRoom, mentions: number): Thread => ({
    room: r.room, thread_id: null, kind: "channel", title: `#${r.room}`, last_activity: r.last_activity, mentions, url: r.url,
  });
  const t = (room: string, thread_id: string, kind: Thread["kind"], title: string, minutes: number, mentions: number): Thread => ({
    room, thread_id, kind, title, last_activity: ago(minutes), mentions, url: `${MYC}/rooms/${room}/board/${thread_id}`,
  });
  // the chair is the much-discussed one; anything else gets one task, for the shape
  const threads: Thread[] =
    id === "chair"
      ? [
          channel(ROOMS[0], 2),
          channel(ROOMS[1], 3),
          channel(ROOMS[2], 0),
          t("furniture-kit", "t_chair", "task", "Chair: a back that reads at a glance", 9, 6),
          t("geumul", "b_showroom", "board", "Showroom scene: which chair?", 31, 2),
          t("furniture-kit", "t_felt", "task", "Felt colours across the kit", 380, 1),
        ]
      : [
          ...ROOMS.map((r) => channel(r, 0)),
          t("geumul", `t_${name}`, "task", `Look over ${name}`, 95, 1),
        ];
  return threads.map((x) => ({ ...x, mentions: x.mentions + (posted.get(`${x.room}|${x.thread_id ?? ""}`) ?? 0) }));
}

export async function mockPost(body: PostBody): Promise<Posted> {
  await new Promise((r) => setTimeout(r, 250));
  const key = `${body.room}|${body.thread ?? ""}`;
  posted.set(key, (posted.get(key) ?? 0) + 1);
  const message_id = `m_${(++seq).toString(36).padStart(6, "0")}`;
  const room = ROOMS.find((r) => r.room === body.room);
  return { room: body.room, thread: body.thread ?? null, message_id, url: `${room?.url ?? MYC}${body.thread ? `/board/${body.thread}` : ""}#${message_id}` };
}
