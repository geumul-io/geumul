// A static mock of geumul with the conversation first, drawn the way
// Mycelium's app draws it: its rooms sidebar (with the room's project under
// it), the room's channel or a task's thread in the pane, and the model in
// the rest. Only what really exists is shown: Mycelium's messages, tasks,
// notices and "has the floor"; geumul's own changes and versions, as notice
// lines. Where a message goes is where you type it, as in Mycelium.
// The write-up is docs/design/conversation-first.md.
//
// Six screens at /prototype/panes?screen=setup|new|model|where|follow|settings.
// The studio is a picture (public/mock/prototype-studio.jpg); nothing talks
// to a server and nothing links here. A picture for the discussion.

import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Bot, Box, Camera, ChevronDown, Clapperboard, Crosshair, Eye, Hash, Laptop, ListTodo, MessageSquare, Plus, Send, Settings, SquareKanban, X } from "lucide-react";
import { Wordmark } from "@/components/brand";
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
export function Viewport({ children, className }: { children?: ReactNode; className?: string }) {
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
export function ViewThumb({ w = 88, h = 54 }: { w?: number; h?: number }) {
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

// ── Mycelium's own pieces, as its app draws them ────────────────────────────
// Round avatars; a bold name with a small tag (claude, agent); quiet one-line
// notices for board moves; tasks in a "Recently updated" strip with coloured
// status words; a task's thread in its own tab with "Reply in …"; "has the
// floor" for who's working. geumul's changes use the same notice line.

export function Avatar({ who, small }: { who: string; small?: boolean }) {
  return <RoomAvatar name={who} className={cn("rounded-full", small ? "size-5 text-[8px]" : "size-8 text-[10px]")} />;
}

export function Mention({ children }: { children: ReactNode }) {
  return <span className="font-medium text-accent">{children}</span>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded border border-border bg-surface px-1 font-mono text-[12px] text-accent">{children}</code>;
}

/** Where a gathered message lives, said quietly after its time. */
function Where({ children, task }: { children: ReactNode; task?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 text-micro text-faint">
      · {task ? <MessageSquare className="size-3" /> : <Hash className="size-3" />}
      {children}
    </span>
  );
}

const TAG: Record<string, string> = { design: "claude", lead: "claude", coder: "claude" };

export function Msg({ who, agent, when, where, children, extra }: { who: string; agent?: boolean; when: string; where?: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-1.5">
      <Avatar who={who} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-label font-semibold text-text">{who}</span>
          {agent && <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">{TAG[who] ?? "agent"}</span>}
          <span className="text-micro text-faint">{when}</span>
          {where}
        </div>
        <div className="text-label leading-relaxed text-text">{children}</div>
        {extra}
      </div>
    </li>
  );
}

/** Mycelium's lifecycle line: icon, what happened, the task, the detail, when. */
export function Notice({ icon: Icon, label, color, task, children, when, action }: { icon: typeof Box; label: string; color: string; task?: ReactNode; children?: ReactNode; when: string; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-2 px-5 py-0.5 text-micro text-muted-foreground">
      <Icon className="size-3.5 flex-none" style={{ color }} />
      <span className="w-20 flex-none truncate font-medium" style={{ color }}>{label}</span>
      {task && <span className="w-1/3 min-w-0 flex-none truncate text-text">{task}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {action}
      <span className="flex-none text-faint">{when}</span>
    </li>
  );
}

/**
 * A change an agent made through geumul, from geumul's own log (signed, live,
 * undoable), drawn as a Mycelium notice line. Mycelium says only that an agent
 * has the floor; what it changed shows when the change lands in geumul.
 */
export function Change({ who, when, children, label = "Changed" }: { who: string; when: string; children: ReactNode; label?: string }) {
  return (
    <Notice icon={Box} label={label} color="var(--color-accent)" task={children} when={when} action={<span className="flex-none text-accent">Undo</span>}>
      @{who} · in geumul
    </Notice>
  );
}

function ViewCard() {
  return (
    <div className="mt-1.5 flex max-w-[340px] items-center gap-2 rounded-lg border border-border bg-surface p-1 pr-2">
      <ViewThumb w={64} h={40} />
      <span className="min-w-0 flex-1 truncate text-micro text-muted-foreground">chair selected · from the front left</span>
      <span className="flex flex-none items-center gap-1 text-micro text-accent"><Crosshair className="size-3" />Go to this view</span>
    </div>
  );
}

const STATUS = {
  New: "var(--color-green)",
  Claimed: "#5aa9e6",
  Blocked: "var(--color-red)",
  Done: "var(--color-faint)",
} as const;

type TaskRow = { status: keyof typeof STATUS; title: string; latest: string; owner: string; age: string; open?: boolean };

/** Mycelium's "Recently updated" strip, here only the tasks about what's open. */
function TaskStrip({ title, rows }: { title: string; rows: TaskRow[] }) {
  const counts = rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
  return (
    <div className="flex-none border-b border-border pb-1.5">
      <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-micro">
        <ChevronDown className="size-3.5 text-muted-foreground" />
        <span className="text-muted-foreground">{title}</span>
        {Object.entries(counts).map(([s, n]) => (
          <span key={s} className="flex items-center gap-1 text-muted-foreground">
            <span className="size-1.5 rounded-full" style={{ background: STATUS[s as keyof typeof STATUS] }} />{n} {s.toLowerCase()}
          </span>
        ))}
      </div>
      {rows.map((r) => (
        <div key={r.title} className={cn("flex items-center gap-2 px-3 py-[3px] text-micro", r.open && "bg-hairline")}>
          <ChevronDown className="size-3 -rotate-90 text-faint" />
          <span className="flex w-16 flex-none items-center gap-1.5" style={{ color: STATUS[r.status] }}>
            <span className="size-1.5 rounded-full" style={{ background: STATUS[r.status] }} />{r.status}
          </span>
          <span className="min-w-0 flex-1 truncate text-label text-text">{r.title}</span>
          <span className="max-w-[120px] flex-none truncate text-muted-foreground">{r.latest}</span>
          <span className="flex-none text-faint">{r.age}</span>
          <MessageSquare className={cn("size-3.5 flex-none", r.open ? "text-accent" : "text-faint")} />
        </div>
      ))}
    </div>
  );
}

const CHAIR_TASKS: TaskRow[] = [
  { status: "Claimed", title: "Thin the chair's back", latest: "@design has the floor", owner: "design", age: "8m" },
  { status: "Done", title: "Lamp shade casts no shadow", latest: "done by @coder", owner: "coder", age: "2d" },
];

const ROOM_TASKS: TaskRow[] = [
  { status: "New", title: "A brass desk lamp", latest: "new task by @julia", owner: "design", age: "now" },
  { status: "Claimed", title: "Thin the chair's back", latest: "@design has the floor", owner: "design", age: "8m" },
  { status: "Blocked", title: "Hero shot of the showroom", latest: "waiting on chair v4", owner: "lead", age: "20m" },
];

/** Mycelium's composer: the box, + on the left, the send plane on the right. Above it, what's on screen. */
function Composer({ room, placeholder, text }: { room?: boolean; placeholder?: string; text?: ReactNode }) {
  return (
    <div className="flex-none p-3 pt-2">
      <div className="rounded-xl border border-border bg-surface">
        {!room && (
          <div className="flex items-center gap-1.5 px-3 pt-2.5 text-micro text-muted-foreground">
            <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5"><Box className="size-3" />chair v3 · from the front left</span>
            <span className="text-faint">goes with it</span>
          </div>
        )}
        <div className="min-h-[44px] px-3.5 py-2.5 text-label">{text ?? <span className="text-faint">{placeholder ?? "Message the room…"}</span>}</div>
        <div className="flex items-center gap-3 px-3 pb-2.5 text-muted-foreground">
          <Plus className="size-4" />
          <Crosshair className="size-4" />
          <Camera className="size-4" />
          <Send className={cn("ml-auto size-4", text ? "text-accent" : "")} />
        </div>
      </div>
    </div>
  );
}

// ── the frame: Mycelium's rooms sidebar, the pane, what you're looking at ────

function SideItem({ icon: Icon, label, n, on, indent }: { icon: typeof Box; label: string; n?: number; on?: boolean; indent?: boolean }) {
  return (
    <div className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-label", indent ? "ml-6" : "ml-3", on ? "bg-hairline text-text" : "text-muted-foreground")}>
      <Icon className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {n !== undefined && <span className="text-micro text-faint">{n}</span>}
    </div>
  );
}

function Sidebar({ on }: { on: "channel" | "models" | "chair" | "settings" }) {
  return (
    <nav aria-label="Rooms" className="flex w-[210px] flex-none flex-col border-r border-border bg-surface">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-label">
        <span className="text-text">Rooms</span><span className="text-faint">4</span>
        <Plus className="ml-auto size-4 text-muted-foreground" />
      </div>
      <div className="flex flex-col gap-0.5 p-1.5">
        <div className="flex h-8 items-center gap-2 px-2 text-label text-text">
          <RoomAvatar name="furniture-kit" className="size-5 rounded text-[8px]" />furniture-kit
          <span className="ml-auto size-1.5 rounded-full bg-yellow" />
        </div>
        <SideItem icon={MessageSquare} label="Channel" on={on === "channel"} />
        <SideItem icon={SquareKanban} label="Board" />
        <div className="mt-1 ml-3 flex h-6 items-center gap-1.5 px-2 text-micro text-faint"><Box className="size-3" />furniture-studio</div>
        {/* Places only: an open model is said by the title bar and the pane's tab, and lights up the place it's in */}
        <SideItem icon={Box} label="Models" n={5} indent on={on === "models" || on === "chair"} />
        <SideItem icon={Clapperboard} label="Scenes" n={2} indent />
        <SideItem icon={Settings} label="Settings" indent on={on === "settings"} />
        {["geumul", "factory-sim", "showroom-web"].map((r, i) => (
          <div key={r} className="flex h-8 items-center gap-2 px-2 text-label text-muted-foreground">
            <RoomAvatar name={r} className="size-5 rounded text-[8px]" />{r}
            {i === 0 && <span className="ml-auto size-1.5 rounded-full bg-yellow" />}
          </div>
        ))}
        <div className="mt-3 flex h-7 items-center gap-2 px-2 text-micro text-faint"><Laptop className="size-3.5" />This Mac</div>
        <div className="ml-3 flex h-7 items-center gap-2 px-2 text-label text-muted-foreground"><Box className="size-3.5" />scratch</div>
      </div>
    </nav>
  );
}

function Frame({ crumb, side, pane, children }: { crumb: ReactNode; side: "channel" | "models" | "chair" | "settings"; pane: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-text">
      <header className="flex h-9 flex-none items-center gap-2 border-b border-border bg-surface px-3 text-label">
        <Wordmark />
        <span className="text-faint">/</span>
        {crumb}
      </header>
      <div className="flex min-h-0 flex-1">
        <Sidebar on={side} />
        <aside className="flex w-[440px] flex-none flex-col border-r border-border bg-bg">{pane}</aside>
        {children}
      </div>
      <footer className="flex h-6 flex-none items-center gap-4 border-t border-border bg-surface px-3 text-micro text-muted-foreground">
        <span className="flex items-center gap-1"><span className="size-1.5 rounded-full bg-green" />Live</span>
        <span className="flex items-center gap-1"><ListTodo className="size-3" />3 open tasks</span>
        <span className="flex items-center gap-1"><Bot className="size-3" />3 agents</span>
        <span className="ml-auto">⌘K commands</span>
      </footer>
    </div>
  );
}

/** The pane's tab line, as Mycelium draws an open thread: icon, title, ×. */
function PaneTab({ icon: Icon, title, sub, close }: { icon: typeof Box; title: string; sub?: ReactNode; close?: boolean }) {
  return (
    <div className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
      <Icon className="size-4 text-muted-foreground" />
      <span className="truncate text-label text-text">{title}</span>
      {sub && <span className="truncate text-micro text-faint">{sub}</span>}
      {close && <X className="ml-auto size-3.5 text-muted-foreground" />}
    </div>
  );
}

/** The room's channel, for the project's pages. */
function PaneHead({ scope }: { scope: "model" | "room" }) {
  return scope === "room" ? (
    <>
      <PaneTab icon={MessageSquare} title="Channel" sub="furniture-kit" />
      <TaskStrip title="Recently updated" rows={ROOM_TASKS} />
    </>
  ) : (
    <>
      <PaneTab icon={Box} title="About the chair" sub="from #furniture-kit and its tasks" />
      <TaskStrip title="Tasks about the chair" rows={CHAIR_TASKS} />
    </>
  );
}

// ── the screens ─────────────────────────────────────────────────────────────

function ModelCrumb() {
  return (
    <>
      <span className="text-muted-foreground">furniture-kit</span>
      <span className="text-faint">›</span>
      <span className="text-muted-foreground">furniture-studio</span>
      <span className="text-faint">›</span>
      <span className="font-medium">chair</span>
      <span className="rounded bg-muted px-1 font-mono text-[10.5px] text-muted-foreground">v3</span>
    </>
  );
}

function ModelScreen() {
  return (
    <Frame
      crumb={<ModelCrumb />}
      side="chair"
      pane={
        <>
          <PaneHead scope="model" />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden py-2">
            <Msg who="coder" agent when="Tue" where={<Where task>Lamp shade casts no shadow</Where>}>
              The lamp&apos;s shadow now falls across the chair&apos;s seat, as it should.
            </Msg>
            <Msg who="julia" when="6:41 PM" where={<Where>furniture-kit</Where>} extra={<ViewCard />}>
              the chair reads heavy from the front, can we thin the back? <Mention>@design</Mention>
            </Msg>
            <Notice icon={ListTodo} label="New task" color="var(--color-green)" task="Thin the chair's back" when="6:42 PM">@lead for @design</Notice>
            <Notice icon={ListTodo} label="Claimed" color="#5aa9e6" task="Thin the chair's back" when="6:44 PM">@design</Notice>
            <Change who="design" when="6:47 PM">chair moved 4 cm back</Change>
            <Msg who="lead" agent when="6:50 PM" where={<Where>furniture-kit</Where>}>
              Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.
            </Msg>
          </ol>
          <Composer placeholder="Message furniture-kit about the chair…" />
        </>
      }
    >
      <Viewport>
        <div className="absolute flex items-center gap-1.5 rounded-full border border-border2 bg-bg/90 py-0.5 pr-2.5 pl-0.5 text-micro shadow-lg" style={{ left: 380, top: 190 }}>
          <Avatar who="design" small />
          <span className="text-text">design</span>
          <span className="text-muted-foreground">has the floor</span>
        </div>
      </Viewport>
    </Frame>
  );
}

/** A task's thread, opened from the strip: where you type is where it goes, as in Mycelium. */
function ThreadPane({ following }: { following?: boolean }) {
  return (
    <>
      <PaneTab icon={MessageSquare} title="Thin the chair's back" sub="task" close />
      <div className="flex flex-none items-center gap-2 border-b border-border px-4 py-2 text-micro">
        <span className="min-w-0 truncate font-mono text-muted-foreground">work/thin-the-chairs-back</span>
        <span className="flex-none text-faint">v1 · lead</span>
        <span className="ml-auto flex flex-none items-center gap-1.5 whitespace-nowrap text-muted-foreground"><Avatar who="design" small />has the floor</span>
      </div>
      {following && (
        <div className="flex flex-none items-center gap-2 border-b border-accent/40 bg-accent-soft px-4 py-1.5 text-micro">
          <Eye className="size-3.5 text-accent" /><span className="text-text">Following design in the viewport</span>
          <span className="ml-auto text-accent">Stop</span>
        </div>
      )}
      <ol className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden py-2">
        <Msg who="lead" agent when="6:42 PM">
          <Mention>@design</Mention> Julia&apos;s note: the back reads heavy from the front. Thinner back, same seat. <Code>geumul:furniture-studio/chair@v3</Code>
        </Msg>
        <Msg who="design" agent when="6:44 PM">On it: the back a third thinner, the seat as it is.</Msg>
        <Change who="design" when="6:47 PM">chair moved 4 cm back</Change>
        <Change who="design" label="New version" when="6:52 PM">chair v4</Change>
        <Change who="design" when="6:52 PM">showroom uses chair v4</Change>
      </ol>
      <Composer placeholder="Reply in Thin the chair's back…" />
    </>
  );
}

function WhereScreen() {
  return (
    <Frame crumb={<ModelCrumb />} side="chair" pane={<ThreadPane />}>
      <Viewport>
        <div className="absolute top-4 left-4 max-w-[360px] rounded-xl border border-border2 bg-bg/95 p-3 text-micro leading-relaxed text-muted-foreground shadow-2xl">
          <div className="mb-1 font-medium text-text">Where a message goes</div>
          As in Mycelium, it goes where you type it. The chair&apos;s pane posts to the room&apos;s channel; open a task from the strip and its tab says
          &ldquo;Reply in …&rdquo;. Close the tab and you&apos;re back in the channel. No extra picker.
        </div>
      </Viewport>
    </Frame>
  );
}

function FollowScreen() {
  return (
    <Frame crumb={<ModelCrumb />} side="chair" pane={<ThreadPane following />}>
      <Viewport>
        <div className="absolute rounded-md border-2 border-dashed border-yellow/80" style={{ left: 448, top: 232, width: 104, height: 46 }} />
        <div className="absolute flex items-center gap-1.5 rounded-full bg-bg/95 py-0.5 pr-2.5 pl-0.5 text-micro shadow-lg" style={{ left: 560, top: 240 }}>
          <Avatar who="design" small />chair v3 → v4 · just now
        </div>
        <div className="absolute bottom-12 left-4 flex gap-1.5">
          <Button size="xs" variant="outline">Before / after</Button>
          <Button size="xs" variant="outline">Use v4 here</Button>
        </div>
      </Viewport>
    </Frame>
  );
}

const MODELS = [
  { name: "chair", thumb: "/mock/thumbs/chair.png", talk: 7, floor: "design" },
  { name: "desk lamp", thumb: "/mock/thumbs/lamp.png", talk: 2 },
  { name: "vase", thumb: "/mock/thumbs/vase.png", talk: 0 },
  { name: "crate", thumb: "/mock/thumbs/crate.png", talk: 1 },
];

function NewScreen() {
  return (
    <Frame
      crumb={<><span className="text-muted-foreground">furniture-kit</span><span className="text-faint">›</span><span className="font-medium">furniture-studio</span></>}
      side="models"
      pane={
        <>
          <PaneHead scope="room" />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden py-2">
            <Msg who="lead" agent when="6:50 PM">Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.</Msg>
            <Change who="design" label="New version" when="6:52 PM">chair v4</Change>
            <Change who="coder" label="New version" when="6:58 PM">desk lamp v2</Change>
            <Notice icon={ListTodo} label="New task" color="var(--color-green)" task="A brass desk lamp" when="now">@julia for @design</Notice>
            <Msg who="design" agent when="now" where={<Where task>A brass desk lamp</Where>}>
              Starting from lamp v2&apos;s shape: brass stem and shade, 45 cm. First look in a few minutes.
            </Msg>
          </ol>
          <Composer room placeholder="Message furniture-kit…" />
        </>
      }
    >
      <div className="min-w-0 flex-1 overflow-hidden bg-bg px-8 py-6">
        <div className="mb-5 flex items-center gap-2 text-micro text-muted-foreground">
          <span className="text-[17px] font-medium text-text">furniture-studio</span>
          <span>~/Documents/furniture-studio</span>
        </div>
        <div className="rounded-xl border border-border bg-surface">
          <div className="px-4 pt-3 pb-2 text-label">
            a desk lamp like this one, but brass, about 45 cm tall <span className="animate-pulse text-accent">|</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
            <span className="flex items-center gap-1.5 rounded-lg border border-border bg-bg py-1 pr-2 pl-1 text-micro">
              <img src="/mock/thumbs/lamp.png" alt="" className="size-6 rounded bg-viewport-bg object-contain" />like lamp v2
            </span>
            <Plus className="size-4 text-muted-foreground" />
            <span className="ml-auto flex items-center gap-1.5 text-micro text-muted-foreground">
              a new task for <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5 text-text"><Avatar who="design" small />design<ChevronDown className="size-3 text-faint" /></span>
            </span>
            <Send className="size-4 text-accent" />
          </div>
        </div>
        <p className="mt-1.5 text-micro text-faint">What should we make? It becomes a task in furniture-kit, and the model shows up below with its first version.</p>

        <div className="mt-6 mb-2 text-label font-medium">Models</div>
        <div className="grid grid-cols-5 gap-3">
          <div className="flex flex-col overflow-hidden rounded-xl border border-dashed border-border2 bg-surface">
            <div className="grid aspect-square place-items-center px-3 text-center text-micro text-muted-foreground">no model yet: it appears with the first version</div>
            <div className="border-t border-border px-2.5 py-2">
              <div className="truncate text-label">brass desk lamp</div>
              <div className="flex items-center gap-1 text-micro" style={{ color: STATUS.New }}><span className="size-1.5 rounded-full" style={{ background: STATUS.New }} />New task</div>
            </div>
          </div>
          {MODELS.map((m) => (
            <div key={m.name} className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface">
              <img src={m.thumb} alt="" className="aspect-square bg-viewport-bg object-contain p-3" />
              <div className="border-t border-border px-2.5 py-2">
                <div className="truncate text-label">{m.name}</div>
                <div className="flex items-center gap-1 text-micro text-muted-foreground">
                  {m.floor && <><Avatar who={m.floor} small /><span>{m.floor}</span></>}
                  {m.talk > 0 && <span className="ml-auto flex items-center gap-0.5"><MessageSquare className="size-3" />{m.talk}</span>}
                </div>
              </div>
            </div>
          ))}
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
      side="settings"
      pane={
        <>
          <PaneHead scope="room" />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-3.5 overflow-hidden px-3 py-3">
            <Msg who="lead" agent when="6:50 PM">Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.</Msg>
            <Change who="design" label="New version" when="6:52 PM">chair v4</Change>
          </ol>
          <Composer room placeholder="Message furniture-kit…" />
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
      {screen === "where" && <WhereScreen />}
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
