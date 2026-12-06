// A static mock of geumul with the conversation first: Mycelium's rooms down
// the left, the talk about what's open beside them, the model in the middle.
// It answers "where is the conversation about this model, and where does a
// new message go?" with three rules:
//
//   1. The model is the address. Open a model and the pane gathers every
//      message about it, from the room's chat and from each task about it,
//      in one stream. Each says where it lives; a task folds in as a card.
//   2. The composer always says where a message goes, and picks for you: a
//      reply goes to its thread; otherwise the open task about this model;
//      otherwise the room's chat. Asking an agent for work offers a new task.
//   3. Asking for work makes a task, tied to the model. "New model" is that
//      ask with no model yet.
//
// Four screens at /prototype/panes?screen=model|where|follow|new. The studio
// in the middle is a picture (public/mock/prototype-studio.jpg); nothing
// talks to a server and nothing links here. A picture for the discussion.

import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import {
  ArrowLeft, AtSign, Laptop, MessageSquare, Settings,  Box, Camera, Check, ChevronDown, Circle, Crosshair, Eye, Hash, ListTodo, Paperclip, Plus, Send, Sparkles, SquareKanban, Wrench,
} from "lucide-react";
import { Wordmark } from "@/components/brand";
import { WorkingDot } from "@/components/composer-hints";
import { Button } from "@/components/ui/button";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { cn } from "@/lib/utils";

const SHOT = "/mock/prototype-studio.jpg";
const SCREENS = [
  { id: "setup", label: "1 · First launch" },
  { id: "new", label: "2 · A project" },
  { id: "model", label: "3 · A model" },
  { id: "where", label: "4 · Where it goes" },
  { id: "follow", label: "5 · Following" },
  { id: "settings", label: "6 · Settings" },
] as const;
type Screen = (typeof SCREENS)[number]["id"];

// ── small pieces ────────────────────────────────────────────────────────────

/** The studio picture's viewport, scaled to fill a box. */
function Viewport({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div
      className={cn("relative min-w-0 flex-1 overflow-hidden bg-[#13161b]", className)}
      style={{ backgroundImage: `url(${SHOT})`, backgroundSize: "2016px 1260px", backgroundPosition: "-650px -150px" }}
    >
      {children}
    </div>
  );
}

/** A piece of the studio picture around the chair: what someone was looking at. */
function ViewThumb({ w = 88, h = 54 }: { w?: number; h?: number }) {
  const span = 3.4;
  return (
    <span
      aria-hidden
      className="block flex-none rounded-md border border-border bg-viewport-bg"
      style={{
        width: w,
        height: h,
        backgroundImage: `url(${SHOT})`,
        backgroundSize: `${1440 / span}px auto`,
        backgroundPosition: `${-(818 - (w * span) / 2) / span}px ${-(395 - (h * span) / 2) / span}px`,
      }}
    />
  );
}

function Avatar({ who, small }: { who: string; small?: boolean }) {
  return <RoomAvatar name={who} className={cn("rounded-md", small ? "size-5 text-[8px]" : "size-7 text-[9px]")} />;
}

function Mention({ children }: { children: ReactNode }) {
  return <span className="rounded bg-accent-soft px-0.5 text-accent">{children}</span>;
}

/** Where a message lives, when the stream gathers it from somewhere else. */
function Where({ children, task }: { children: ReactNode; task?: boolean }) {
  return (
    <span className="inline-flex items-center gap-0.5 rounded border border-border px-1 text-[10.5px] text-muted-foreground">
      {task ? <ListTodo className="size-2.5" /> : <Hash className="size-2.5" />}
      {children}
    </span>
  );
}

function Msg({ who, agent, when, where, children, extra }: { who: string; agent?: boolean; when: string; where?: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <Avatar who={who} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="text-label font-medium text-text">@{who}</span>
          {agent && <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">agent</span>}
          <span className="text-micro text-faint">{when}</span>
          {where}
        </div>
        <div className="text-label leading-relaxed text-text">{children}</div>
        {extra}
      </div>
    </li>
  );
}

/**
 * A change an agent made through geumul, from geumul's own log (signed, live,
 * undoable): not a Mycelium message. Mycelium says only that an agent is
 * working; what it changed shows when the change lands in geumul.
 */
function Change({ who, when, children }: { who: string; when: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2 rounded-md border border-dashed border-border px-2 py-1 text-micro text-muted-foreground">
      <Box className="size-3 flex-none text-accent" />
      <span className="min-w-0 flex-1 truncate"><span className="text-text">@{who}</span> {children} <span className="text-faint">· in geumul</span></span>
      <span className="flex-none text-faint">{when}</span>
      <span className="flex-none text-accent">Undo</span>
    </li>
  );
}

function ViewCard() {
  return (
    <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-border bg-surface p-1 pr-2">
      <ViewThumb w={64} h={40} />
      <span className="min-w-0 flex-1 truncate text-micro text-muted-foreground">chair selected · from the front left</span>
      <span className="flex flex-none items-center gap-1 text-micro text-accent"><Crosshair className="size-3" />Go to this view</span>
    </div>
  );
}

// ── the frame: title bar, rooms rail, the pane, the model, status bar ─────────

const ROOMS = [
  { room: "furniture-kit", working: true },
  { room: "geumul", working: true },
  { room: "factory-sim", working: false },
  { room: "showroom-web", working: false },
];

function Frame({ crumb, pane, children }: { crumb: ReactNode; pane: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-text">
      <header className="flex h-9 flex-none items-center gap-2 border-b border-border bg-surface px-3 text-label">
        <Wordmark />
        <span className="text-faint">/</span>
        {crumb}
      </header>
      <div className="flex min-h-0 flex-1">
        {/* Mycelium's rooms rail: each room is a project too */}
        <nav aria-label="Rooms" className="flex w-14 flex-none flex-col items-center gap-1.5 border-r border-border bg-surface py-2.5">
          {ROOMS.map((r, i) => (
            <span key={r.room} className={cn("relative grid size-9 place-items-center rounded-lg", i === 0 && "bg-hairline ring-1 ring-border2")}>
              <RoomAvatar name={r.room} className="size-7 rounded-md text-[10px]" />
              {r.working && <span className="absolute right-0.5 bottom-0.5 size-2 rounded-full bg-yellow ring-2 ring-surface" />}
            </span>
          ))}
          <span className="my-1 h-px w-7 bg-border" />
          <span title="This Mac: projects in no room" className="grid size-9 place-items-center rounded-lg text-muted-foreground"><Laptop className="size-4" /></span>
          <span className="grid size-9 place-items-center rounded-lg text-muted-foreground"><Plus className="size-4" /></span>
        </nav>
        <aside className="flex w-[430px] flex-none flex-col border-r border-border bg-bg">{pane}</aside>
        {children}
      </div>
      <footer className="flex h-6 flex-none items-center gap-3 border-t border-border bg-surface px-3 text-micro text-muted-foreground">
        <span className="flex items-center gap-1"><span className="size-1.5 rounded-full bg-green" />live</span>
        <span>Mycelium · furniture-kit · 4 here</span>
        <span className="ml-auto">⌘K</span>
      </footer>
    </div>
  );
}

/** The pane's top: the room, who's in it, and what the stream is about. */
function PaneHead({ scope }: { scope: "model" | "room" }) {
  const model = scope === "model";
  return (
    <>
      <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-3">
        <RoomAvatar name="furniture-kit" className="size-6 rounded-md text-[9px]" />
        <span className="text-label font-medium">furniture-kit</span>
        <span className="flex items-center -space-x-1.5 pl-1">
          {["julia", "design", "lead", "coder"].map((h) => (
            <span key={h} className="rounded-md ring-2 ring-bg"><Avatar who={h} small /></span>
          ))}
        </span>
        <span className="ml-auto flex items-center gap-2 text-faint">
          <SquareKanban className="size-4" aria-label="Board" />
        </span>
      </div>
      <div className="flex flex-none items-center gap-1 border-b border-border px-3 py-1.5 text-micro">
        {model && (
          <span className="flex items-center gap-1 rounded-md bg-hairline px-2 py-1 text-text">
            <Box className="size-3" />About the chair<span className="text-faint">· 7</span>
          </span>
        )}
        <span className={cn("flex items-center gap-1 rounded-md px-2 py-1", scope === "room" ? "bg-hairline text-text" : "text-muted-foreground")}>
          <Hash className="size-3" />Everything in the room
        </span>
      </div>
    </>
  );
}

/** Who's working on this model right now, with a way to watch. */
function WorkingNow({ following }: { following?: boolean }) {
  return (
    <div className={cn("flex flex-none items-center gap-2 border-b border-border px-3 py-2", following ? "bg-accent-soft" : "bg-surface")}>
      <Avatar who="design" small />
      <span className="min-w-0 flex-1 truncate text-micro">
        <WorkingDot />
        <span className="text-text">@design</span> <span className="text-muted-foreground">is working · 3 min</span>
      </span>
      <Button size="xs" variant={following ? "default" : "outline"}>
        <Eye />
        {following ? "Following" : "Follow"}
      </Button>
    </div>
  );
}

/** A task about this model, folded into the stream: its title, who has it, its latest replies. */
function TaskCard({ open = true, children }: { open?: boolean; children?: ReactNode }) {
  return (
    <li className="rounded-lg border border-border bg-surface">
      <div className="flex items-center gap-2 border-b border-border px-2.5 py-2">
        <ListTodo className="size-3.5 flex-none text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-label font-medium">Thin the chair&apos;s back</span>
          <span className="block text-micro text-muted-foreground">task · filed by @lead for @design · 4 replies</span>
        </span>
        <span className="flex flex-none items-center gap-1 rounded-full bg-yellow/15 px-2 py-0.5 text-micro text-yellow"><WorkingDot />working</span>
      </div>
      {open && <ol className="flex flex-col gap-3 border-l-2 border-accent/40 py-2.5 pr-2.5 pl-3 ml-3">{children}</ol>}
      <div className="flex items-center gap-1 px-2.5 py-1.5 text-micro text-muted-foreground">
        <span>2 earlier replies</span>
        <span className="ml-auto text-accent">Open the task</span>
      </div>
    </li>
  );
}

/** The composer: where it goes (always said), what comes with it, the text. */
function Composer({ text, menu, nudge, room }: { text?: ReactNode; menu?: boolean; nudge?: boolean; room?: boolean }) {
  return (
    <div className="relative flex-none border-t border-border p-2.5">
      {menu && <WhereMenu />}
      <div className="mb-1.5 flex items-center gap-1.5 text-micro">
        <span className="text-faint">To</span>
        <span className={cn("flex items-center gap-1 rounded-md border px-1.5 py-0.5", menu ? "border-accent text-text" : "border-border text-text")}>
          {room ? <><Hash className="size-3 text-accent" />furniture-kit</> : <><ListTodo className="size-3 text-accent" />Thin the chair&apos;s back</>}
          <ChevronDown className="size-3 text-faint" />
        </span>
        <span className="text-faint">{room ? "the room's chat" : "the task about the chair"}</span>
      </div>
      <div className="rounded-lg border border-border bg-surface">
        <div className="min-h-[52px] px-3 py-2 text-label">{text ?? <span className="text-faint">{room ? "Message furniture-kit…" : "Message about the chair…"}</span>}</div>
        <div className="flex items-center gap-2 border-t border-border px-2 py-1.5 text-micro text-muted-foreground">
          {!room && <span className="flex items-center gap-1 rounded bg-hairline px-1.5 py-0.5"><Box className="size-3" />chair v3 · front left</span>}
          <AtSign className="size-3.5" />
          <Crosshair className="size-3.5" />
          <Camera className="size-3.5" />
          <Paperclip className="size-3.5" />
          <Button size="xs" className="ml-auto" disabled={!text}><Send />Send</Button>
        </div>
      </div>
      {nudge && (
        <div className="mt-1.5 flex items-center gap-2 rounded-md border border-yellow/40 bg-yellow/10 px-2 py-1 text-micro">
          <Sparkles className="size-3 text-yellow" />
          <span className="text-text">Asking @coder for work?</span>
          <span className="ml-auto text-accent">Make it a new task</span>
        </div>
      )}
    </div>
  );
}

function WhereMenu() {
  const rows = [
    { icon: ListTodo, title: "Thin the chair's back", tag: "task · @design is on it", say: "For this piece of work. @design reads it next.", on: true },
    { icon: ListTodo, title: "Lamp shade casts no shadow", tag: "task · done · mentions the chair", say: "An older task that mentions the chair." },
    { icon: Hash, title: "#furniture-kit", tag: "the room's chat", say: "Everyone in the room sees it. For anything that isn't one piece of work." },
    { icon: Plus, title: "New task…", tag: "ask an agent", say: "Its own thread, tied to the chair, on the board." },
  ];
  return (
    <div className="absolute inset-x-2.5 bottom-[calc(100%-8px)] z-10 rounded-xl border border-border2 bg-bg p-1.5 shadow-2xl">
      <div className="px-2 pt-1 pb-1.5 text-micro font-medium text-muted-foreground">Send to</div>
      {rows.map((r) => (
        <div key={r.title} className={cn("flex gap-2.5 rounded-lg px-2 py-1.5", r.on && "bg-hairline")}>
          <r.icon className={cn("mt-0.5 size-3.5 flex-none", r.on ? "text-accent" : "text-faint")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-1.5">
              <span className="text-label text-text">{r.title}</span>
              <span className="truncate text-micro text-faint">{r.tag}</span>
            </span>
            <span className="block text-micro text-muted-foreground">{r.say}</span>
          </span>
          {r.on && <Check className="mt-0.5 size-3.5 flex-none text-accent" />}
        </div>
      ))}
      <div className="mt-1 border-t border-border px-2 pt-1.5 pb-0.5 text-micro text-faint">
        geumul picks for you: a reply goes to its thread; otherwise the open task about what you&apos;re looking at; otherwise the room&apos;s chat.
      </div>
    </div>
  );
}

// ── the screens ─────────────────────────────────────────────────────────────

function ModelStream() {
  return (
    <ol className="flex min-h-0 flex-1 flex-col justify-end gap-3.5 overflow-hidden px-3 py-3">
      <Msg who="coder" agent when="Tuesday" where={<Where task>Lamp shade casts no shadow</Where>}>
        The lamp&apos;s shadow now falls across the chair&apos;s seat, as it should.
      </Msg>
      <li className="flex items-center gap-2 text-micro text-faint"><span className="h-px flex-1 bg-border" />Today<span className="h-px flex-1 bg-border" /></li>
      <Msg who="julia" when="6:41 PM" where={<Where>furniture-kit</Where>} extra={<ViewCard />}>
        the chair reads heavy from the front, can we thin the back? <Mention>@design</Mention>
      </Msg>
      <TaskCard>
        <Msg who="design" agent when="6:44 PM">
          On it: the back a third thinner, the seat as it is.
        </Msg>
        <Change who="design" when="6:47 PM">moved the chair 4 cm back</Change>
      </TaskCard>
      <Msg who="lead" agent when="6:50 PM" where={<Where>furniture-kit</Where>}>
        Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.
      </Msg>
    </ol>
  );
}

function ModelCrumb() {
  return (
    <>
      <span className="text-muted-foreground">furniture-kit</span>
      <span className="text-faint">›</span>
      <span className="text-muted-foreground">showroom</span>
      <span className="text-faint">›</span>
      <span className="font-medium">chair</span>
      <span className="rounded bg-muted px-1 font-mono text-[10.5px] text-muted-foreground">v3</span>
    </>
  );
}

function ModelScreen({ where }: { where?: boolean }) {
  return (
    <Frame
      crumb={<ModelCrumb />}
      pane={
        <>
          <PaneHead scope="model" />
          <WorkingNow />
          <ModelStream />
          <Composer
            menu={where}
            nudge={where}
            text={where ? <><Mention>@coder</Mention> can the showroom use v4 once it&apos;s up?</> : undefined}
          />
        </>
      }
    >
      <Viewport>
        {/* the chair says it's being talked about, and by whom */}
        <div className="absolute flex items-center gap-1 rounded-full border border-border2 bg-bg/90 py-0.5 pr-2 pl-0.5 text-micro shadow-lg" style={{ left: 520, top: 190 }}>
          <Avatar who="design" small />
          <WorkingDot />
          <span className="text-text">chair</span>
          <span className="text-muted-foreground">· 7 messages</span>
        </div>
      </Viewport>
    </Frame>
  );
}

function FollowScreen() {
  return (
    <Frame
      crumb={<ModelCrumb />}
      pane={
        <>
          <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-3">
            <ArrowLeft className="size-3.5 text-muted-foreground" />
            <ListTodo className="size-3.5 text-accent" />
            <span className="truncate text-label font-medium">Thin the chair&apos;s back</span>
            <span className="ml-auto flex items-center gap-1 rounded-full bg-yellow/15 px-2 py-0.5 text-micro text-yellow"><WorkingDot />working</span>
          </div>
          <WorkingNow following />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-3.5 overflow-hidden px-3 py-3">
            <Msg who="lead" agent when="6:42 PM">
              <Mention>@design</Mention> Julia&apos;s note: the back reads heavy from the front. Thinner back, same seat.
            </Msg>
            <Msg who="design" agent when="6:44 PM">On it: the back a third thinner, the seat as it is.</Msg>
            <Change who="design" when="6:47 PM">moved the chair 4 cm back</Change>
            <Change who="design" when="6:52 PM">added chair v4</Change>
            <Change who="design" when="6:52 PM">the showroom now uses chair v4</Change>
          </ol>
          <Composer />
        </>
      }
    >
      <Viewport>
        <div className="absolute inset-x-0 top-0 flex items-center gap-2 border-b border-accent/40 bg-accent-soft/90 px-3 py-1.5 text-micro backdrop-blur">
          <Eye className="size-3.5 text-accent" />
          <span className="text-text">Following <span className="font-medium">@design</span>: each change they make in geumul shows as it lands, and the camera goes to it.</span>
          <span className="ml-auto text-accent">Stop following</span>
        </div>
        {/* what they just changed, marked on the model */}
        <div className="absolute rounded-md border-2 border-dashed border-yellow/80" style={{ left: 448, top: 232, width: 104, height: 46 }} />
        <div className="absolute flex items-center gap-1 rounded bg-bg/95 px-1.5 py-0.5 text-micro shadow-lg" style={{ left: 560, top: 244 }}>
          <Wrench className="size-3 text-yellow" />chair v3 → v4 · @design · just now
        </div>
        <div className="absolute bottom-4 left-4 w-72 rounded-xl border border-border2 bg-bg/95 p-3 shadow-2xl">
          <div className="mb-2 flex items-center gap-2 text-micro">
            <Avatar who="design" small />
            <span className="text-text">What @design changed, from geumul&apos;s log</span>
          </div>
          <ul className="flex flex-col gap-1 text-micro">
            {[
              ["6:47", "moved the chair 4 cm back"],
              ["6:52", "added chair v4"],
              ["6:52", "showroom: chair → v4"],
            ].map(([t, what]) => (
              <li key={what} className="flex items-center gap-1.5">
                <Check className="size-3 text-green" />
                <span className="text-text">{what}</span>
                <span className="ml-auto text-faint">{t}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-micro text-faint">Between changes, all we know is that @design is working.</p>
          <div className="mt-2.5 flex gap-1.5">
            <Button size="xs" variant="outline">Before / after</Button>
            <Button size="xs" variant="ghost">Undo theirs</Button>
          </div>
        </div>
      </Viewport>
    </Frame>
  );
}

const MODELS = [
  { name: "chair", thumb: "/mock/thumbs/chair.png", talk: 7, working: "design" },
  { name: "desk lamp", thumb: "/mock/thumbs/lamp.png", talk: 2 },
  { name: "vase", thumb: "/mock/thumbs/vase.png", talk: 0 },
  { name: "crate", thumb: "/mock/thumbs/crate.png", talk: 1 },
];

function NewScreen() {
  return (
    <Frame
      crumb={<><span className="text-muted-foreground">furniture-kit</span><span className="text-faint">›</span><span className="font-medium">furniture-studio</span><ChevronDown className="size-3 text-faint" /></>}
      pane={
        <>
          <PaneHead scope="room" />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-3.5 overflow-hidden px-3 py-3">
            <Msg who="lead" agent when="6:50 PM">Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.</Msg>
            <Change who="design" when="6:52 PM">added chair v4</Change>
            <Msg who="coder" agent when="6:58 PM" where={<Where task>Lamp shade casts no shadow</Where>}>Fixed in lamp v2: the shade casts its shadow now.</Msg>
            <Change who="coder" when="6:58 PM">added desk lamp v2</Change>
            <li className="flex items-center gap-2 rounded-lg border border-accent/40 bg-accent-soft px-2.5 py-2 text-micro">
              <ListTodo className="size-3.5 text-accent" />
              <span className="min-w-0 flex-1 text-text">
                <span className="font-medium">@julia</span> filed a task for <span className="font-medium">@design</span>: <span className="font-medium">A brass desk lamp</span>
              </span>
              <span className="text-faint">now</span>
            </li>
            <Msg who="design" agent when="now" where={<Where task>A brass desk lamp</Where>}>
              Starting from lamp v2&apos;s shape: brass stem and shade, 45 cm. First look in a few minutes.
            </Msg>
          </ol>
          <Composer room />
        </>
      }
    >
      <div className="min-w-0 flex-1 overflow-hidden bg-bg px-10 py-8">
        <div className="mx-auto max-w-[760px]">
          <div className="mb-6 flex items-center gap-2 text-micro text-muted-foreground">
            <span className="text-[17px] font-medium text-text">furniture-studio</span>
            <span className="flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5"><Hash className="size-3" />furniture-kit</span>
            <span>a folder on this Mac · ~/Documents/furniture-studio</span>
            <span className="ml-auto flex items-center gap-1"><Settings className="size-3.5" />Settings</span>
          </div>
          <div className="mb-1 text-[15px] font-medium">What should we make?</div>
          <p className="mb-3 text-label text-muted-foreground">Ask an agent. It gets a task in furniture-kit, and the model shows up here as it takes shape.</p>
          <div className="rounded-xl border border-accent/60 bg-surface shadow-lg">
            <div className="px-4 pt-3 pb-2 text-body">
              a desk lamp like this one, but brass, about 45 cm tall <span className="animate-pulse text-accent">|</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
              <span className="flex items-center gap-1.5 rounded-lg border border-border bg-bg py-1 pr-2 pl-1 text-micro">
                <img src="/mock/thumbs/lamp.png" alt="" className="size-7 rounded bg-viewport-bg object-contain" />like <span className="font-mono">lamp v2</span>
              </span>
              <span className="flex items-center gap-1.5 rounded-lg border border-border bg-bg px-2 py-1.5 text-micro"><Paperclip className="size-3" />brass-ref.jpg</span>
              <span className="ml-auto flex items-center gap-1.5 text-micro text-muted-foreground">
                Ask
                <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5 text-text"><Avatar who="design" small />@design<ChevronDown className="size-3 text-faint" /></span>
              </span>
              <Button size="sm"><Send />Ask</Button>
            </div>
          </div>

          <div className="mt-8 mb-2 flex items-baseline gap-2 text-label">
            <span className="font-medium">Models</span>
            <span className="text-micro text-faint">furniture-studio · 5</span>
          </div>
          <div className="grid grid-cols-5 gap-3">
            <div className="flex flex-col overflow-hidden rounded-xl border border-dashed border-accent/60 bg-accent-soft/40">
              <div className="grid aspect-square place-items-center">
                <span className="flex flex-col items-center gap-1.5 px-3 text-center text-micro text-muted-foreground"><Box className="size-5 text-accent" />no model yet: it appears with the first version</span>
              </div>
              <div className="border-t border-border px-2.5 py-2">
                <div className="truncate text-label">brass desk lamp</div>
                <div className="flex items-center text-micro text-muted-foreground"><WorkingDot />@design · now</div>
              </div>
            </div>
            {MODELS.map((m) => (
              <div key={m.name} className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface">
                <img src={m.thumb} alt="" className="aspect-square bg-viewport-bg object-contain p-3" />
                <div className="border-t border-border px-2.5 py-2">
                  <div className="truncate text-label">{m.name}</div>
                  <div className="flex items-center gap-1 text-micro text-muted-foreground">
                    {m.working ? <><WorkingDot />@{m.working}</> : <Circle className="size-2 text-faint" />}
                    {m.talk > 0 && <span className="ml-auto flex items-center gap-0.5"><MessageSquare className="size-3" />{m.talk}</span>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Frame>
  );
}

/** Mycelium found at first launch: a room for each project, or none. */
function SetupScreen() {
  const rows = [
    { name: "furniture-studio", thumb: "/mock/thumbs/chair.png", room: "furniture-kit", why: "its models are talked about there" },
    { name: "geumul-logo", thumb: "/mock/thumbs/geumul-logo.png", room: "geumul", why: "same name" },
    { name: "3d-playground", thumb: "/mock/thumbs/robot-arm.png", room: "New room “3d-playground”", why: "no room talks about it yet", fresh: true },
    { name: "scratch", thumb: "/mock/thumbs/rock.png", room: "No room: just this Mac", why: "", none: true },
  ];
  return (
    <div className="grid h-screen w-screen place-items-center bg-bg text-text">
      <div className="w-[680px]">
        <Wordmark />
        <div className="mt-6 text-[19px] font-medium">geumul found Mycelium on this Mac</div>
        <p className="mt-1.5 text-label leading-relaxed text-muted-foreground">
          You&apos;re <span className="text-text">@julia</span>, in 4 rooms. Put a project in a room and everyone there can talk about its models next to them, and its
          agents can work on them. The files stay in this Mac&apos;s folders; agents reach them through your link, the way they reach Mycelium.
        </p>
        <div className="mt-5 rounded-xl border border-border bg-surface">
          <div className="flex items-center border-b border-border px-4 py-2 text-micro text-muted-foreground">
            <span className="flex-1">Your projects</span>
            <span className="w-[260px]">Room</span>
          </div>
          {rows.map((r) => (
            <div key={r.name} className="flex items-center gap-3 border-b border-border px-4 py-2.5 last:border-b-0">
              <img src={r.thumb} alt="" className="size-9 rounded-md bg-viewport-bg object-contain" />
              <span className="min-w-0 flex-1">
                <span className="block text-label">{r.name}</span>
                {r.why && <span className="block text-micro text-faint">{r.why}</span>}
              </span>
              <span className={cn("flex w-[260px] items-center gap-2 rounded-md border px-2 py-1.5 text-label", r.none ? "border-border text-muted-foreground" : "border-border2 text-text")}>
                {r.none ? <Laptop className="size-4" /> : r.fresh ? <Plus className="size-4 text-accent" /> : <RoomAvatar name={r.room} className="size-5 rounded text-[8px]" />}
                <span className="min-w-0 flex-1 truncate">{r.room}</span>
                <ChevronDown className="size-3.5 text-faint" />
              </span>
            </div>
          ))}
        </div>
        <div className="mt-5 flex items-center gap-2">
          <Button size="lg">Put them in their rooms</Button>
          <Button size="lg" variant="ghost">Not now: use geumul on its own</Button>
          <span className="ml-auto text-micro text-faint">Change it any time in a project&apos;s settings.</span>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-border py-5">
      <h3 className="mb-2.5 text-label font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** A project's settings: its room, Mycelium, who has changed things. Nothing about keys. */
function SettingsScreen() {
  const who = [
    { h: "julia", n: 31, last: "now", person: true },
    { h: "lead", n: 14, last: "2 min" },
    { h: "design", n: 6, last: "20 min" },
    { h: "coder", n: 2, last: "1 h" },
  ];
  return (
    <Frame
      crumb={<><span className="text-muted-foreground">furniture-kit</span><span className="text-faint">›</span><span className="text-muted-foreground">furniture-studio</span><span className="text-faint">›</span><span className="font-medium">Settings</span></>}
      pane={
        <>
          <PaneHead scope="room" />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-3.5 overflow-hidden px-3 py-3">
            <Msg who="lead" agent when="6:50 PM">Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.</Msg>
            <Change who="design" when="6:52 PM">added chair v4</Change>
          </ol>
          <Composer room />
        </>
      }
    >
      <div className="min-w-0 flex-1 overflow-hidden bg-bg px-10 py-6">
        <div className="max-w-[640px]">
          <div className="text-[17px] font-medium">furniture-studio</div>
          <p className="text-micro text-muted-foreground">~/Documents/furniture-studio · settings kept in its .geumul folder, so they travel with it</p>
          <Section title="Room">
            <div className="flex items-center gap-2">
              <span className="flex w-64 items-center gap-2 rounded-md border border-border2 px-2 py-1.5 text-label"><RoomAvatar name="furniture-kit" className="size-5 rounded text-[8px]" />furniture-kit<ChevronDown className="ml-auto size-3.5 text-faint" /></span>
              <span className="text-micro text-muted-foreground">or <span className="font-mono">geumul room furniture-kit</span> in the folder</span>
            </div>
            <p className="mt-2 text-micro leading-relaxed text-muted-foreground">
              New messages from this project go here, and agents working in its folder know it too. Talk about its models in other rooms still shows next to them.
            </p>
          </Section>
          <Section title="Mycelium">
            <div className="flex items-center gap-2 text-label">
              <span className="size-1.5 rounded-full bg-green" />Connected as <span className="font-medium">@julia</span>
              <span className="text-micro text-faint">read from Mycelium&apos;s own settings</span>
              <Button size="xs" variant="ghost" className="ml-auto">Use this project without Mycelium</Button>
            </div>
            <p className="mt-2 text-micro text-muted-foreground">Mycelium&apos;s app tells you when someone mentions you, so geumul doesn&apos;t.</p>
          </Section>
          <Section title="Who has changed things here">
            <ul className="flex flex-col gap-1.5">
              {who.map((w) => (
                <li key={w.h} className="flex items-center gap-2 text-label">
                  <Avatar who={w.h} small />
                  <span className="w-24">@{w.h}</span>
                  <span className="text-micro text-muted-foreground">{w.n} changes today</span>
                  <span className="ml-auto text-micro text-faint">last {w.last}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2.5 text-micro leading-relaxed text-muted-foreground">
              From the change log. Agents reach this geumul through your own link, the same one that brings them Mycelium, so there are no keys or codes to manage here.
            </p>
          </Section>
        </div>
      </div>
    </Frame>
  );
}

export function PanesPrototypePage() {
  const [params] = useSearchParams();
  const screen = (SCREENS.find((s) => s.id === params.get("screen"))?.id ?? "setup") as Screen;
  return (
    <div className="relative" data-mock="panes">
      {screen === "model" && <ModelScreen />}
      {screen === "where" && <ModelScreen where />}
      {screen === "follow" && <FollowScreen />}
      {screen === "new" && <NewScreen />}
      {screen === "setup" && <SetupScreen />}
      {screen === "settings" && <SettingsScreen />}
      <nav aria-label="Screens" className="absolute top-1 right-3 flex items-center gap-1 rounded-lg border border-yellow/40 bg-bg/95 p-0.5 text-micro shadow-lg">
        <span className="px-1.5 font-mono text-yellow">mock</span>
        {SCREENS.map((s) => (
          <Link key={s.id} to={`?screen=${s.id}`} className={cn("rounded px-2 py-0.5", s.id === screen ? "bg-hairline text-text" : "text-muted-foreground hover:text-text")}>
            {s.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
