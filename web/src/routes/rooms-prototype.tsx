// A static mock of Mycelium inside geumul: what the rooms window (⌘/) could
// grow into. Today it lists where the open scene is discussed and posts to the
// room, and every thread opens in Mycelium. Here the threads read in place,
// each message carries what its writer was looking at (a "Go to this view"
// card), you can point at a spot in the scene, and a reply that comes in while
// the window is shut shows as a note in the corner. Four screens, at
// /prototype/rooms?screen=threads|thread|context|reply. The studio behind is a
// picture (public/mock/prototype-studio.jpg); nothing here talks to a server
// and nothing links to it. A picture for the design discussion.

import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import {
  ArrowLeft,
  AtSign,
  Box,
  Camera,
  Crosshair,
  ExternalLink,
  Eye,
  Hash,
  ListTodo,
  MessageSquare,
  MousePointer2,
  PanelLeftClose,
  Pin,
  SquareKanban,
  X,
} from "lucide-react";
import { WorkingDot } from "@/components/composer-hints";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { cn } from "@/lib/utils";

const SHOT = "/mock/prototype-studio.jpg";
const SCREENS = [
  { id: "threads", label: "1 · Threads about this" },
  { id: "thread", label: "2 · Reading a thread" },
  { id: "context", label: "3 · What goes with a message" },
  { id: "reply", label: "4 · A reply comes in" },
] as const;
type Screen = (typeof SCREENS)[number]["id"];

/** A piece of the studio picture, around the chair: what someone was looking at. */
function ViewThumb({
  w = 132,
  h = 82,
  className,
}: {
  w?: number;
  h?: number;
  className?: string;
}) {
  // the viewport's chair sits near (818, 400) of the 1440×900 picture; show 3× zoomed-out around it
  const span = 3.4;
  return (
    <span
      aria-hidden
      className={cn(
        "block flex-none rounded-md border border-border bg-viewport-bg",
        className,
      )}
      style={{
        width: w,
        height: h,
        backgroundImage: `url(${SHOT})`,
        backgroundSize: `${(1440 * w) / (w * span)}px auto`,
        backgroundPosition: `${-(818 - (w * span) / 2) / span}px ${-(395 - (h * span) / 2) / span}px`,
      }}
    />
  );
}

function Token({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-accent-soft px-1 font-mono text-[11.5px] text-accent">
      {children}
    </code>
  );
}

function Avatar({ who }: { who: string }) {
  return <RoomAvatar name={who} className="size-6 rounded-md text-[9px]" />;
}

/** What someone was looking at when they wrote: the scene, the selection, the camera, and a way back to it. */
function ViewCard({
  what,
  note,
  onScreen,
}: {
  what: string;
  note: string;
  onScreen?: boolean;
}) {
  return (
    <div className="mt-1.5 flex items-center gap-2.5 rounded-lg border border-border bg-surface p-1.5 pr-2">
      <ViewThumb w={96} h={60} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-micro font-medium text-text">{what}</div>
        <div className="truncate text-micro text-muted-foreground">{note}</div>
      </div>
      {onScreen ? (
        <span className="flex flex-none items-center gap-1 text-micro text-faint">
          <Eye className="size-3" />
          on screen
        </span>
      ) : (
        <Button size="xs" variant="outline" className="flex-none">
          <Crosshair />
          Go to this view
        </Button>
      )}
    </div>
  );
}

function VersionCard() {
  return (
    <div className="mt-1.5 flex items-center gap-2.5 rounded-lg border border-border bg-surface p-1.5 pr-2">
      <img
        src="/mock/thumbs/chair.png"
        alt=""
        className="size-[60px] flex-none rounded-md border border-border bg-viewport-bg object-contain"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="text-micro font-medium text-text">chair</span>
          <span className="rounded bg-muted px-1 font-mono text-[10.5px] text-muted-foreground">
            v4
          </span>
          <span className="text-micro text-green">new</span>
        </div>
        <div className="truncate text-micro text-muted-foreground">
          back 30% thinner · 592 → 540 tris
        </div>
      </div>
      <div className="flex flex-none flex-col gap-1">
        <Button size="xs">Use v4 here</Button>
        <Button size="xs" variant="ghost">
          Compare to v3
        </Button>
      </div>
    </div>
  );
}

const MESSAGES: {
  who: string;
  agent?: boolean;
  when: string;
  body: ReactNode;
  extra?: ReactNode;
}[] = [
  {
    who: "julia",
    when: "6:41 PM",
    body: (
      <>
        the back reads heavy from here, can we thin it? <Token>@design</Token>
      </>
    ),
    extra: (
      <ViewCard
        what="showroom · chair selected"
        note="camera from the front left, a little above"
        onScreen
      />
    ),
  },
  {
    who: "design",
    agent: true,
    when: "6:44 PM",
    body: (
      <>
        Thinning the back by about a third and keeping the seat as it is.
        I&apos;ll post a new version.
      </>
    ),
  },
  {
    who: "design",
    agent: true,
    when: "6:52 PM",
    body: (
      <>
        v4 is up. From your angle the back now lines up with the lamp&apos;s
        stem.
      </>
    ),
    extra: <VersionCard />,
  },
  {
    who: "lead",
    agent: true,
    when: "6:53 PM",
    body: (
      <>
        Looks right. Swap it in the showroom when you&apos;re happy, Julia, and
        I&apos;ll render the hero shot.
      </>
    ),
  },
];

const THREADS = [
  {
    kind: "task",
    title: "Thin the chair's back",
    last: "@design: v4 is up. From your angle the back…",
    when: "2 min",
    unread: 2,
    working: "design",
  },
  {
    kind: "channel",
    title: "#furniture-kit",
    last: "@lead: hero shot of the showroom tonight?",
    when: "9 min",
    unread: 0,
  },
  {
    kind: "board",
    title: "Showroom lighting is too warm",
    last: "@julia: warmer than the catalogue, yes",
    when: "yesterday",
    unread: 0,
  },
  {
    kind: "task",
    title: "Lamp shade casts no shadow",
    last: "@coder: fixed in v2, the shade…",
    when: "2 days",
    unread: 0,
    done: true,
  },
] as const;
const KIND_ICON = {
  channel: Hash,
  task: ListTodo,
  board: SquareKanban,
} as const;

const ROOMS = [
  { room: "furniture-kit", unread: 2, working: true },
  { room: "geumul", unread: 0, working: true },
  { room: "factory-sim", unread: 0, working: false },
];

function RoomList({ folded }: { folded?: boolean }) {
  return (
    <nav
      aria-label="Rooms"
      className={cn(
        "flex flex-none flex-col gap-0.5 border-r border-border bg-surface py-2",
        folded ? "w-12 items-center" : "w-40 px-2",
      )}
    >
      {ROOMS.map((r, i) => (
        <div
          key={r.room}
          className={cn(
            "relative flex flex-none items-center rounded-md",
            i === 0 && "bg-hairline",
            folded ? "size-8 justify-center" : "h-8 gap-2 px-2",
          )}
        >
          <RoomAvatar name={r.room} className="size-5 rounded text-[9px]" />
          {folded ? (
            r.unread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 grid size-3.5 place-items-center rounded-full bg-accent text-[8.5px] font-semibold text-bg">
                {r.unread}
              </span>
            )
          ) : (
            <>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-label",
                  i === 0 ? "text-text" : "text-muted-foreground",
                )}
              >
                {r.room}
              </span>
              {r.unread > 0 ? (
                <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-bg tabular">
                  {r.unread}
                </span>
              ) : (
                r.working && (
                  <span className="size-1.5 rounded-full bg-yellow" />
                )
              )}
            </>
          )}
        </div>
      ))}
    </nav>
  );
}

function WindowFrame({
  children,
  className,
  folded,
}: {
  children: ReactNode;
  className?: string;
  folded?: boolean;
}) {
  return (
    <section
      aria-label="Rooms"
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-xl border border-border2 bg-bg shadow-2xl",
        className,
      )}
    >
      <header className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
        <PanelLeftClose className="-ml-1 size-3.5 text-muted-foreground" />
        <span className="text-label font-medium text-text">Rooms</span>
        <span className="text-micro text-faint">Mycelium</span>
        <span className="ml-auto">
          <Kbd size="xs" tone="muted">
            ⌘/
          </Kbd>
        </span>
        <X className="size-3.5 text-muted-foreground" />
      </header>
      <div className="flex min-h-0 flex-1">
        <RoomList folded={folded} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </section>
  );
}

/** The bit at the bottom: what's coming with the message, then the text. */
function Composer({
  to,
  open,
  pointed,
}: {
  to: string;
  open?: boolean;
  pointed?: boolean;
}) {
  return (
    <div className="flex-none border-t border-border">
      {open ? (
        <div className="mx-2.5 mt-2.5 rounded-lg border border-accent/50 bg-surface">
          <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5 text-micro text-muted-foreground">
            Comes with the message
            <span className="ml-auto flex items-center gap-1 text-accent">
              <Pin className="size-3" />
              pinned
            </span>
          </div>
          <ul className="flex flex-col gap-1 p-2 text-micro">
            {[
              { icon: Box, label: "Scene", value: "showroom", on: true },
              {
                icon: MousePointer2,
                label: "Selected",
                value: "chair (v4)",
                on: true,
              },
              {
                icon: Camera,
                label: "Camera",
                value: "front left, a little above",
                on: true,
              },
              {
                icon: Crosshair,
                label: "Pointed at",
                value: "① the top rail of the chair's back",
                on: !!pointed,
                accent: true,
              },
            ].map((r) => (
              <li key={r.label} className="flex items-center gap-2">
                <span
                  className={cn(
                    "grid size-3.5 place-items-center rounded-[3px] border",
                    r.on ? "border-accent bg-accent text-bg" : "border-border2",
                  )}
                >
                  {r.on && "✓"}
                </span>
                <r.icon className="size-3 text-faint" />
                <span className="w-16 text-muted-foreground">{r.label}</span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    r.accent ? "text-accent" : "text-text",
                  )}
                >
                  {r.value}
                </span>
              </li>
            ))}
            <li className="mt-1 flex items-center gap-2">
              <span className="grid size-3.5 place-items-center rounded-[3px] border border-accent bg-accent text-bg">
                ✓
              </span>
              <ViewThumb w={88} h={54} />
              <span className="text-muted-foreground">
                a picture of the screen
              </span>
            </li>
          </ul>
        </div>
      ) : (
        <div className="mx-2.5 mt-2.5 flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-micro">
          <Box className="size-3 text-faint" />
          <span className="text-text">showroom</span>
          <span className="text-muted-foreground">
            · chair selected · camera front left
          </span>
          <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
            <Crosshair className="size-3.5" />
            <Camera className="size-3.5" />
            <Pin className="size-3.5" />
          </span>
        </div>
      )}
      <div className="px-2.5 pt-2">
        <div className="min-h-[58px] rounded-lg border border-border bg-surface px-3 py-2 text-label">
          {open ? (
            <span className="text-text">
              a touch thinner still at the top rail, see ①{" "}
              <span className="animate-pulse text-accent">|</span>
            </span>
          ) : (
            <span className="text-faint">Reply to {to}…</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-2.5 text-micro text-faint">
        <AtSign className="size-3" />
        mention
        <Crosshair className="ml-2 size-3" />
        point at the scene
        <Button size="xs" className="ml-auto" disabled={!open}>
          Send
        </Button>
      </div>
    </div>
  );
}

function ThreadsScreen() {
  return (
    <WindowFrame className="top-[52px] right-3 bottom-12 w-[560px]">
      <div className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
        <RoomAvatar
          name="furniture-kit"
          className="size-5 rounded text-[9px]"
        />
        <span className="text-label font-medium text-text">furniture-kit</span>
        <span className="flex items-center text-micro text-faint">
          <WorkingDot />
          @design
        </span>
        <span className="ml-auto flex items-center gap-1 text-micro text-accent">
          Open in Mycelium <ExternalLink className="size-3" />
        </span>
      </div>
      <div className="flex flex-none gap-1 border-b border-border px-3 py-2 text-micro">
        <span className="rounded-md bg-hairline px-2 py-0.5 text-text">
          About the showroom · 3
        </span>
        <span className="rounded-md px-2 py-0.5 text-muted-foreground">
          Everything in the room
        </span>
      </div>
      <ul className="min-h-0 flex-1 overflow-hidden p-2">
        {THREADS.map((t, i) => {
          const Icon = KIND_ICON[t.kind];
          return (
            <li
              key={t.title}
              className={cn(
                "flex gap-2.5 rounded-md px-2 py-2",
                i === 0 && "bg-hairline",
              )}
            >
              <Icon
                className={cn(
                  "mt-0.5 size-3.5 flex-none",
                  "done" in t ? "text-green" : "text-faint",
                )}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      "truncate text-label",
                      t.unread ? "font-medium text-text" : "text-text",
                    )}
                  >
                    {t.title}
                  </span>
                  {"done" in t && (
                    <span className="text-micro text-green">done</span>
                  )}
                  <span className="ml-auto flex-none text-micro text-faint">
                    {t.when}
                  </span>
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-micro text-muted-foreground">
                  {"working" in t && <WorkingDot />}
                  <span className="truncate">{t.last}</span>
                  {t.unread > 0 && (
                    <span className="ml-auto flex-none rounded-full bg-accent px-1.5 text-[10px] font-semibold text-bg tabular">
                      {t.unread}
                    </span>
                  )}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <Composer to="#furniture-kit" />
    </WindowFrame>
  );
}

function ThreadScreen({
  open,
  pointed,
}: {
  open?: boolean;
  pointed?: boolean;
}) {
  return (
    <WindowFrame className="top-[52px] right-3 bottom-12 w-[560px]" folded>
      <div className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
        <ArrowLeft className="size-3.5 text-muted-foreground" />
        <ListTodo className="size-3.5 text-faint" />
        <span className="truncate text-label font-medium text-text">
          Thin the chair&apos;s back
        </span>
        <span className="text-micro text-faint">task · furniture-kit</span>
        <span className="ml-auto flex items-center gap-1 text-micro text-accent">
          Open in Mycelium <ExternalLink className="size-3" />
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {open && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-12 bg-gradient-to-b from-bg to-transparent"
          />
        )}
        <ol
          className={cn(
            "flex h-full flex-col gap-3.5 overflow-hidden px-3 py-3",
            open && "justify-end",
          )}
        >
          {MESSAGES.map((m, i) => (
            <li key={i} className="flex gap-2.5">
              <Avatar who={m.who} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-label font-medium text-text">
                    @{m.who}
                  </span>
                  {m.agent && (
                    <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                      agent
                    </span>
                  )}
                  <span className="text-micro text-faint">{m.when}</span>
                </div>
                <p className="text-label leading-relaxed text-text">{m.body}</p>
                {m.extra}
              </div>
            </li>
          ))}
          {!open && (
            <li className="flex items-center gap-2 pl-8 text-micro text-muted-foreground">
              <WorkingDot />
              @lead is setting up the hero camera…
            </li>
          )}
        </ol>
      </div>
      <Composer to="Thin the chair's back" open={open} pointed={pointed} />
    </WindowFrame>
  );
}

/** A numbered pin on the chair's back: "point at the scene". */
function PointPin() {
  return (
    <div className="absolute" style={{ left: 818 - 12, top: 282 - 30 }}>
      <div className="grid size-6 place-items-center rounded-full rounded-bl-none bg-accent text-[11px] font-bold text-bg shadow-lg ring-2 ring-bg">
        1
      </div>
      <div className="absolute top-0.5 right-8 whitespace-nowrap rounded bg-bg/90 px-1.5 py-0.5 text-micro text-text shadow">
        the top rail
      </div>
    </div>
  );
}

function ReplyScreen() {
  return (
    <>
      {/* the outliner's chair row: someone's talking about it */}
      <span
        className="absolute flex items-center gap-0.5 rounded-full bg-accent-soft px-1.5 py-px text-[10px] font-medium text-accent"
        style={{ left: 196, top: 144 }}
      >
        <MessageSquare className="size-2.5" />2
      </span>
      {/* the status bar's rooms button, with what's new */}
      <span
        className="absolute flex items-center gap-1 rounded bg-bg px-1.5 py-0.5 text-micro text-text ring-1 ring-accent/50"
        style={{ right: 70, bottom: 3 }}
      >
        <MessageSquare className="size-3 text-accent" />
        Rooms
        <span className="rounded-full bg-accent px-1 text-[9px] font-semibold text-bg">
          2
        </span>
      </span>
      <div className="absolute right-4 bottom-10 w-[380px] rounded-xl border border-border2 bg-bg p-3 shadow-2xl">
        <div className="flex items-start gap-2.5">
          <Avatar who="design" />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-1.5">
              <span className="text-label font-medium text-text">@design</span>
              <span className="truncate text-micro text-faint">
                in Thin the chair&apos;s back · now
              </span>
            </div>
            <p className="text-label text-text">
              v4 is up. From your angle the back now lines up with the
              lamp&apos;s stem.
            </p>
          </div>
          <X className="size-3.5 flex-none text-muted-foreground" />
        </div>
        <div className="mt-2.5 flex gap-1.5 pl-8">
          <Button size="xs">Use v4 here</Button>
          <Button size="xs" variant="outline">
            Open the thread
          </Button>
          <span className="ml-auto self-center">
            <Kbd size="xs" tone="muted">
              ⌘/
            </Kbd>
          </span>
        </div>
      </div>
    </>
  );
}

export function RoomsPrototypePage() {
  const [params] = useSearchParams();
  const screen = (SCREENS.find((s) => s.id === params.get("screen"))?.id ??
    "threads") as Screen;
  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-bg"
      data-mock="rooms"
    >
      <img
        src={SHOT}
        alt=""
        className="absolute inset-0 h-[900px] w-[1440px] max-w-none select-none"
      />
      {screen === "threads" && <ThreadsScreen />}
      {screen === "thread" && <ThreadScreen />}
      {screen === "context" && (
        <>
          <PointPin />
          <ThreadScreen open pointed />
        </>
      )}
      {screen === "reply" && <ReplyScreen />}
      <nav
        aria-label="Screens"
        className="absolute top-1.5 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-yellow/40 bg-bg/95 p-1 text-micro shadow-lg"
      >
        <span className="px-1.5 font-mono text-yellow">mock</span>
        {SCREENS.map((s) => (
          <Link
            key={s.id}
            to={`?screen=${s.id}`}
            className={cn(
              "rounded px-2 py-0.5",
              s.id === screen
                ? "bg-hairline text-text"
                : "text-muted-foreground hover:text-text",
            )}
          >
            {s.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
