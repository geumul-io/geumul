// A static mock of a light Mycelium thread browser inside geumul: from an
// asset, see the threads it's linked to, browse the project's room (its
// channel and every task) to find the right place, read a thread in place,
// and send into it or start a new task. Sending from an asset is what links
// them, and the link shows both ways: an asset lists its threads, a thread
// lists its assets.
//
// What's real: Mycelium gives the channel, the tasks, their threads, status
// and who has the floor. The links are geumul's own, written down when they
// happen (a task started from an asset, a version made for a task, a message
// sent from an asset), never guessed from text. A project has one room.
//
// Screens at /prototype/threads?screen=asset|browse|read|channel|new. The
// studio is a picture; nothing talks to a server. Pieces come from the panes
// mock (panes-prototype.tsx), drawn the way Mycelium's app draws them.

import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, Box, Camera, ChevronDown, Clapperboard, Crosshair, Hash, Link2, MessageSquare, Plus, Search, Send, X } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { cn } from "@/lib/utils";
import { Avatar, Change, Code, Mention, Msg, Notice, Viewport } from "@/routes/panes-prototype";

const SCREENS = [
  { id: "asset", label: "1 · Threads" },
  { id: "browse", label: "2 · Find thread" },
  { id: "read", label: "3 · Read and send" },
  { id: "channel", label: "4 · Channel" },
  { id: "new", label: "5 · New task" },
] as const;
type Screen = (typeof SCREENS)[number]["id"];

const STATUS = { New: "var(--color-green)", Claimed: "#5aa9e6", Blocked: "var(--color-red)", Done: "var(--color-faint)" } as const;
type Status = keyof typeof STATUS;

type Asset = { name: string; thumb?: string; scene?: boolean };
const A: Record<string, Asset> = {
  chair: { name: "chair", thumb: "/mock/thumbs/chair.png" },
  lamp: { name: "desk lamp", thumb: "/mock/thumbs/lamp.png" },
  vase: { name: "vase", thumb: "/mock/thumbs/vase.png" },
  crate: { name: "crate", thumb: "/mock/thumbs/crate.png" },
  showroom: { name: "showroom", scene: true },
};

type Thread = { status: Status; title: string; latest: string; age: string; assets: (keyof typeof A)[]; why?: string };

const THREADS: Thread[] = [
  { status: "Claimed", title: "Thin the chair's back", latest: "@design has the floor", age: "8m", assets: ["chair"], why: "Started from asset" },
  { status: "New", title: "Licenses for the furniture kit", latest: "Filed by @julia", age: "40m", assets: ["lamp", "vase", "crate"] },
  { status: "Blocked", title: "Hero shot of the showroom", latest: "Waiting on v4", age: "1h", assets: ["showroom", "chair"], why: "Uses v3" },
  { status: "New", title: "A taller vase for the showroom", latest: "Filed by @lead", age: "3h", assets: ["vase", "showroom"] },
  { status: "Done", title: "Lamp shade casts no shadow", latest: "Finished by @coder", age: "2d", assets: ["lamp", "chair"], why: "Made v3" },
  { status: "Done", title: "Asset Tag from the Cisco spec sheet", latest: "Finished by @design", age: "4d", assets: [] },
];
const ON_CHAIR = THREADS.filter((t) => t.assets.includes("chair"));

// ── small pieces ────────────────────────────────────────────────────────────

function StatusWord({ status }: { status: Status }) {
  return (
    <span className="flex w-16 flex-none items-center gap-1.5 text-micro" style={{ color: STATUS[status] }}>
      <span className="size-1.5 rounded-full" style={{ background: STATUS[status] }} />
      {status}
    </span>
  );
}

/** The assets a thread is linked to, as small pictures. */
function AssetChips({ ids, max = 3 }: { ids: (keyof typeof A)[]; max?: number }) {
  if (!ids.length) return <span className="text-micro text-faint">No assets</span>;
  return (
    <span className="flex items-center -space-x-1">
      {ids.slice(0, max).map((id) => (
        <span key={id} title={A[id].name} className="grid size-5 place-items-center overflow-hidden rounded border border-border bg-viewport-bg ring-1 ring-bg">
          {A[id].thumb ? <img src={A[id].thumb} alt="" className="size-full object-contain" /> : <Clapperboard className="size-3 text-muted-foreground" />}
        </span>
      ))}
      {ids.length > max && <span className="pl-2 text-micro text-faint">+{ids.length - max}</span>}
    </span>
  );
}

/** A task as a row, as in Mycelium's strip; `linked` says why it's tied to the asset you're on. */
function ThreadRow({ t, linked, open }: { t: Thread; linked?: boolean; open?: boolean }) {
  return (
    <div className={cn("flex items-center gap-2 px-4 py-1.5", open && "bg-hairline")}>
      <StatusWord status={t.status} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-label text-text">{t.title}</div>
        <div className="truncate text-micro text-faint">
          {linked && t.why ? <span className="text-accent"><Link2 className="mr-0.5 inline size-3" />{t.why}</span> : t.latest}
        </div>
      </div>
      <span className="w-8 flex-none text-right text-micro text-faint">{t.age}</span>
      <AssetChips ids={t.assets} />
      <MessageSquare className="size-3.5 flex-none text-faint" />
    </div>
  );
}

function Heading({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-4 pt-3 pb-1 text-micro text-muted-foreground">
      <span className="font-medium">{children}</span>
      {right && <span className="ml-auto">{right}</span>}
    </div>
  );
}

/** Mycelium's composer, with where it goes said above the box and what goes with it inside. */
function Composer({ to, placeholder, note, text }: { to: ReactNode; placeholder: string; note?: ReactNode; text?: ReactNode }) {
  return (
    <div className="flex-none border-t border-border p-3 pt-2">
      <div className="mb-1.5 flex items-center gap-1.5 px-1 text-micro text-muted-foreground">{to}</div>
      <div className="rounded-xl border border-border bg-surface">
        <div className="flex items-center gap-1.5 px-3 pt-2.5 text-micro text-muted-foreground">
          <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5"><Crosshair className="size-3" />View<X className="size-3 text-faint" /></span>
        </div>
        <div className="min-h-[40px] px-3.5 py-2 text-label">{text ?? <span className="text-faint">{placeholder}</span>}</div>
        <div className="flex items-center gap-3 px-3 pb-2.5 text-muted-foreground">
          <Plus className="size-4" />
          <Crosshair className="size-4" />
          <Camera className="size-4" />
          <Send className={cn("ml-auto size-4", text && "text-accent")} />
        </div>
      </div>
      {note && <p className="mt-1.5 px-1 text-micro leading-relaxed text-faint">{note}</p>}
    </div>
  );
}

function To({ icon: Icon = MessageSquare, children }: { icon?: typeof Box; children: ReactNode }) {
  return (
    <>
      <span>To</span>
      <span className="flex items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-text">
        <Icon className="size-3" />{children}<ChevronDown className="size-3 text-faint" />
      </span>
    </>
  );
}

// ── the frame: today's app, an asset open, the talk beside it ─────────────

function Frame({ pane }: { pane: ReactNode }) {
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-text">
      <header className="flex h-9 flex-none items-center gap-2 border-b border-border bg-surface px-3 text-label">
        <Wordmark />
        <span className="text-faint">/</span>
        <span className="text-muted-foreground">furniture-studio</span>
        <span className="text-faint">›</span>
        <span className="font-medium">chair</span>
        <span className="rounded bg-muted px-1 font-mono text-[10.5px] text-muted-foreground">v4</span>
        <span className="ml-3 flex items-center gap-1 text-micro text-faint"><Hash className="size-3" />furniture-kit</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <Viewport />
        <aside className="flex w-[460px] flex-none flex-col border-l border-border bg-bg">{pane}</aside>
      </div>
    </div>
  );
}

function Tab({ back, icon: Icon, title, sub, close }: { back?: string; icon: typeof Box; title: string; sub?: ReactNode; close?: boolean }) {
  return (
    <div className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
      {back && (
        <span className="flex items-center gap-1 text-micro text-muted-foreground">
          <ArrowLeft className="size-3.5" />{back}<span className="mx-1 text-faint">/</span>
        </span>
      )}
      <Icon className="size-4 text-muted-foreground" />
      <span className="truncate text-label text-text">{title}</span>
      {sub && <span className="truncate text-micro text-faint">{sub}</span>}
      {close && <X className="ml-auto size-3.5 text-muted-foreground" />}
    </div>
  );
}

// ── the screens ─────────────────────────────────────────────────────────────

/** 1: on an asset, the threads it's linked to, and the way into the rest of the room. */
function AssetScreen() {
  return (
    <Frame
      pane={
        <>
          <Tab icon={MessageSquare} title="Threads" sub={ON_CHAIR.length} />
          <Heading right={<span className="flex items-center gap-1 text-accent"><Search className="size-3" />Find thread</span>}>Linked</Heading>
          <div className="flex-none">
            {ON_CHAIR.map((t, i) => <ThreadRow key={t.title} t={t} linked open={i === 0} />)}
          </div>
          <Heading>Thin the chair&apos;s back</Heading>
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden pb-2">
            <Msg who="design" agent when="6:44 PM">On it: the back a third thinner, the seat as it is.</Msg>
            <Change who="design" label="New version" when="6:52 PM">chair v4</Change>
            <Msg who="design" agent when="6:53 PM">v4 is up. The back reads lighter from the front now.</Msg>
          </ol>
          <Composer to={<To>Thin the chair&apos;s back</To>} placeholder="Reply in Thin the chair's back…" />
        </>
      }
    />
  );
}

/** 2: the room, browsable: the channel and every task, each showing what it's linked to. */
function BrowseScreen() {
  return (
    <Frame
      pane={
        <>
          <Tab back="Threads" icon={Search} title="Find thread" close />
          <div className="flex-none px-4 pt-3">
            <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-label">
              <Search className="size-3.5 text-muted-foreground" />
              <span className="text-faint">Find thread</span>
            </div>
            <div className="mt-2 flex gap-1.5 text-micro">
              {["All", "Open", "Done", "Linked"].map((f, i) => (
                <span key={f} className={cn("rounded-full border px-2 py-0.5", i === 0 ? "border-border2 bg-hairline text-text" : "border-border text-muted-foreground")}>{f}</span>
              ))}
            </div>
          </div>
          <Heading>Channel</Heading>
          <div className="flex items-center gap-2 px-4 py-1.5">
            <Hash className="size-4 flex-none text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="flex text-label text-text">furniture-kit<span className="ml-auto text-micro text-faint">12m</span></div>
              <div className="truncate text-micro text-faint"><span className="text-muted-foreground">julia</span> does anyone know where the crate came from?</div>
            </div>
          </div>
          <Heading right="6">Tasks</Heading>
          <div className="min-h-0 flex-1 overflow-hidden">
            {THREADS.map((t) => <ThreadRow key={t.title} t={t} linked open={t.title.startsWith("Licenses")} />)}
          </div>
        </>
      }
    />
  );
}

/** 3: a thread read in place, its assets at the top; sending from the chair links the chair to it. */
function ReadScreen() {
  return (
    <Frame
      pane={
        <>
          <Tab back="Find thread" icon={MessageSquare} title="Licenses for the furniture kit" close />
          <div className="flex-none border-b border-border px-4 py-2">
            <div className="flex items-center gap-2 text-micro">
              <StatusWord status="New" />
              <span className="min-w-0 truncate font-mono text-muted-foreground">work/licenses-for-the-furniture-kit</span>
              <span className="ml-auto flex-none text-faint">Filed by @julia</span>
            </div>
          </div>
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden py-2">
            <Msg who="julia" when="5:58 PM">
              <Mention>@design</Mention> can you write down where each of these came from and what license it&apos;s under? I&apos;d like it on each model.
            </Msg>
            <Msg who="design" agent when="6:05 PM">
              Lamp and vase are ours (made here, no license needed). The crate is from a free pack: <Code>CC-BY 4.0</Code>, credit to the author. I&apos;ve put both on the models.
            </Msg>
            <Notice icon={Box} label="License set" color="var(--color-accent)" task="crate" when="6:05 PM">CC-BY 4.0 by @design</Notice>
          </ol>
          <Composer
            to={<To>Licenses for the furniture kit</To>}
            placeholder="Reply in Licenses for the furniture kit…"
            text={<>the chair too please <Mention>@design</Mention></>}
          />
        </>
      }
    />
  );
}

/** 4: the channel, read in place: fine for general talk, but only your own message carries the link. */
function ChannelScreen() {
  return (
    <Frame
      pane={
        <>
          <Tab back="Find thread" icon={Hash} title="Channel" close />
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden py-2">
            <Notice icon={MessageSquare} label="New task" color="var(--color-green)" task="Licenses for the furniture kit" when="5:58 PM">@julia for @design</Notice>
            <Msg who="lead" agent when="6:50 PM">Once the chair&apos;s in, I&apos;ll render the showroom&apos;s hero shot.</Msg>
            <Msg who="julia" when="7:02 PM">does anyone know where the crate came from?</Msg>
            <Msg who="coder" agent when="7:03 PM">It came in with the starter scene; @design wrote its license down this afternoon.</Msg>
          </ol>
          <Composer
            to={<To icon={Hash}>Channel</To>}
            placeholder="Message furniture-kit…"
          />
        </>
      }
    />
  );
}

/** 5: a new task from the asset: tied to the chair from the start. */
function NewScreen() {
  return (
    <Frame
      pane={
        <>
          <Tab icon={MessageSquare} title="Threads" sub={ON_CHAIR.length} />
          <Heading right={<span className="flex items-center gap-1 text-accent"><Search className="size-3" />Find thread</span>}>Linked</Heading>
          <div className="min-h-0 flex-1 overflow-hidden">
            {ON_CHAIR.map((t) => <ThreadRow key={t.title} t={t} linked />)}
          </div>
          <div className="flex-none border-t border-border p-3">
            <div className="mb-1.5 flex items-center gap-1.5 px-1 text-micro text-muted-foreground">
              <span>New task for</span>
              <span className="flex items-center gap-1 rounded-md border border-border bg-surface py-0.5 pr-1.5 pl-0.5 text-text"><Avatar who="design" small />design<ChevronDown className="size-3 text-faint" /></span>
            </div>
            <div className="rounded-xl border border-accent/50 bg-surface">
              <div className="border-b border-border px-3.5 py-2 text-label font-medium">The chair&apos;s legs splay too far</div>
              <div className="min-h-[52px] px-3.5 py-2 text-label">
                from the side they stick out past the seat; pull them in so it sits under the desk <span className="animate-pulse text-accent">|</span>
              </div>
              <div className="flex items-center gap-2 px-3 pb-2.5 text-micro text-muted-foreground">
                <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5"><Crosshair className="size-3" />View<X className="size-3 text-faint" /></span>
                <Plus className="size-4" />
                <Send className="ml-auto size-4 text-accent" />
              </div>
            </div>
          </div>
        </>
      }
    />
  );
}

export function ThreadsPrototypePage() {
  const [params] = useSearchParams();
  const screen = (SCREENS.find((s) => s.id === params.get("screen"))?.id ?? "asset") as Screen;
  return (
    <div className="relative" data-mock="threads">
      {screen === "asset" && <AssetScreen />}
      {screen === "browse" && <BrowseScreen />}
      {screen === "read" && <ReadScreen />}
      {screen === "channel" && <ChannelScreen />}
      {screen === "new" && <NewScreen />}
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
