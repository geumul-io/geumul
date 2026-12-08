// The thread panel, beside a model in the viewer and a scene in the studio:
// the project's Mycelium room, drawn the way Mycelium draws it.
//
// It opens on the thread where the asset was last worked on (the thread its
// newest version was made in, from .geumul). The open thread's name, in the
// header, switches threads, as a channel picker does (Julia picked it,
// 546584de): the threads it was worked on in first, then every thread in the
// room, newest first, with a filter. Any thread opens here, to read and to
// send into. New task starts one. History, not a binding: a thread is listed under an asset only
// because a version of it was made there.
//
// What's sent carries the view (the asset, its version, the camera) as a chip
// that can be removed, and a picture when the camera is on.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, Check, Camera, ChevronDown, ChevronUp, Crosshair, ExternalLink, Hash, Loader2, MessageSquare, Plus, Send, X } from "lucide-react";
import { assetPage } from "@/components/asset-preview";
import { MarkdownContent } from "@/components/markdown-content";
import { CandidateList, type Candidate } from "@/components/composer-hints";
import { MentionLayer } from "@/components/mention-layer";
import { GrowTextarea } from "@/components/ui/grow-textarea";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { composerMentions } from "@/lib/composer-mentions";
import { forPeople, splitContext } from "@/lib/context-line";
import { MessageContextChip } from "@/components/message-context-chip";
import { draftKey, loadDraft, loadSent, rememberSent, saveDraft } from "@/lib/drafts";
import { INTERRUPT_MENTION_SIGIL, MENTION_SIGIL, mentionMode, parseInterruptMentions, parseMentions, parseSilentMentions } from "@/lib/mentions";
import { SENT_TO_WORKING_MS, SentToWorking } from "@/components/sent-to-working";
import { WorkingLine } from "@/components/working-line";
import { useRoomWorking, type Working } from "@/lib/use-working";
import type { Responding } from "@/lib/working";
import { mentionRank } from "@/lib/people";
import { RECENT_MENTIONS_CHANGED, readRecentMentions, recordMentions } from "@/lib/recent-mentions";
import { linkIndex, type LinkIndex } from "@/lib/message-links";
import { studioPath } from "@/lib/paths";
import { usePlaces } from "@/lib/places";
import { useMyceliumMe, useMyceliumRooms, type PostContext } from "@/lib/mycelium";
import { HideColumnButton } from "@/components/rail-strip";
import { useProjects } from "@/lib/projects";
import { readScreenContext, type ScreenContext } from "@/lib/room-context";
import { forget, retryPending, sendPending, usePendingMessages, type Landed, type PendingMessage } from "@/lib/pending-messages";
import { Skeleton } from "@/components/ui/skeleton";
import { newTask, sameThread, useRoomThreads, useThreadMessages, useWorkedOn, type TaskStatus, type ThreadMessage, type ThreadSummary, type WorkedOn } from "@/lib/threads";
import { cn } from "@/lib/utils";

/** A thread to open: enough to name it before its summary arrives. */
type Open = Pick<ThreadSummary, "room" | "thread_id" | "kind" | "title" | "status"> & { url?: string };

type Page = { at: "thread"; thread: Open | null } | { at: "new" };

// ── Mycelium's look ─────────────────────────────────────────────────────────

const STATUS: Record<TaskStatus, { word: string; color: string }> = {
  open: { word: "Open", color: "var(--color-green)" },
  working: { word: "Working", color: "var(--color-blue, #5aa9e6)" },
  blocked: { word: "Blocked", color: "var(--color-red)" },
  done: { word: "Done", color: "var(--color-faint)" },
};

function StatusWord({ status }: { status?: TaskStatus }) {
  if (!status) return <Hash className="size-3.5 flex-none text-muted-foreground" />;
  const s = STATUS[status];
  return (
    <span className="flex w-16 flex-none items-center gap-1.5 text-micro" style={{ color: s.color }}>
      <span className="size-1.5 flex-none rounded-full" style={{ background: s.color }} />
      {s.word}
    </span>
  );
}

/** "6:41 PM" today, "Aug 28" before. */
function when(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** "8m", "3h", "2d": an age in a column. */
function age(iso: string): string {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

/** The room's project, for the paths and file names in its messages. */
const Links = createContext<LinkIndex | null>(null);

/** A message's text, as Mycelium draws it (its markdown, mentions and their colors), with geumul's links. */
function Text({ text }: { text: string }) {
  const files = useContext(Links);
  return <MarkdownContent className="contrast text-label leading-relaxed" files={files}>{text}</MarkdownContent>;
}

/** How tall a message gets before it folds behind "Show more": about eight lines, as in Mycelium (its message-body.tsx). */
const FOLD_PX = 168;
/** The fold fades the last lines out, into whatever the panel sits on. */
const FOLD_MASK = "linear-gradient(to bottom, black calc(100% - 3.5rem), transparent)";

/** A message's text, folded when it runs long; `open` starts it unfolded (a thread's latest message). */
function Folding({ text, open = false }: { text: string; open?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(open);
  // measured at its full height (scrollHeight ignores the fold), again when the panel's width rewraps it
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > FOLD_PX + 24);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [text]);
  const folded = overflows && !expanded;
  return (
    <>
      <div ref={ref} className="relative overflow-hidden" style={folded ? { maxHeight: FOLD_PX, maskImage: FOLD_MASK, WebkitMaskImage: FOLD_MASK } : undefined}>
        <Text text={text} />
        {/* the faded lines belong to Show more: a click there unfolds, rather than opening a half-hidden link */}
        {folded && <div aria-hidden onClick={() => setExpanded(true)} className="absolute inset-x-0 bottom-0 h-14 cursor-pointer" />}
      </div>
      {overflows && (
        <button type="button" onClick={() => setExpanded((v) => !v)} className="mt-1 inline-flex items-center gap-0.5 text-micro font-medium text-muted-foreground transition-colors hover:text-text">
          {expanded ? <>Show less <ChevronUp className="size-3" /></> : <>Show more <ChevronDown className="size-3" /></>}
        </button>
      )}
    </>
  );
}

function MessageRow({ m, latest = false }: { m: ThreadMessage; latest?: boolean }) {
  // what was on screen comes out of the text, as a chip under it, as in Mycelium
  const { prose, block, context } = splitContext(forPeople(m.text));
  return (
    <li className="flex gap-3 px-4 py-1.5">
      <RoomAvatar name={m.from} className="size-8 flex-none rounded-full text-[10px]" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-label font-semibold text-text">{m.from}</span>
          {m.kind === "agent" && <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">agent</span>}
          <span className="text-micro text-faint">{when(m.at)}</span>
        </div>
        <Folding text={prose} open={latest} />
        {block && context && <MessageContextChip block={block} context={context} />}
      </div>
    </li>
  );
}

/**
 * Your messages the thread hasn't shown back yet, drawn the way a message is,
 * under everything read so far: faded while sending, and, when Mycelium
 * refused one, why, with its text kept and a way to send it again. (From
 * Mycelium's pending-message-rows.tsx; geumul's row, and "You", since the page
 * asks the server who it posts as, and says You until it knows.)
 */
function PendingRows({ pending }: { pending: readonly PendingMessage[] }) {
  // the name the post goes out as, so the row doesn't change when the thread has it
  const name = useMyceliumMe() ?? "You";
  return (
    <>
      {pending.map((entry, i) => {
        const grouped = i > 0;
        const failed = entry.state === "failed";
        return (
          <li key={entry.id} data-testid="pending-message" data-state={entry.state} className={cn("flex gap-3 px-4", grouped ? "py-0.5" : "py-1.5")}>
            <div className="w-8 flex-none">{!grouped && <RoomAvatar name={name} className="size-8 rounded-full text-[10px]" />}</div>
            <div className="min-w-0 flex-1">
              {!grouped && <span className="text-label font-semibold text-text">{name}</span>}
              <div className={cn(entry.state === "sending" && "opacity-60", failed && "opacity-70")}>
                <Folding text={entry.body.text} open />
              </div>
              {entry.state === "sending" && <p className="text-micro text-faint">Sending…</p>}
              {failed && (
                <p role="alert" className="flex flex-wrap items-center gap-x-2 text-micro text-red">
                  <span className="min-w-0">Couldn&apos;t send{entry.error ? `: ${entry.error}` : "."}</span>
                  <button type="button" onClick={() => void retryPending(entry.id)} className="font-medium underline-offset-2 hover:underline">
                    Try again
                  </button>
                  <button type="button" onClick={() => forget(entry.id)} className="text-muted-foreground underline-offset-2 hover:underline">
                    Discard
                  </button>
                </p>
              )}
            </div>
          </li>
        );
      })}
    </>
  );
}

/** A thread loading for the first time: message rows, pulsing (Mycelium's room view). */
function MessagesLoading() {
  return (
    <li aria-label="Loading messages" className="flex flex-col gap-5 px-4 py-2">
      {["w-3/5", "w-2/5", "w-1/2"].map((w) => (
        <div key={w} className="flex gap-3">
          <Skeleton className="size-8 flex-none rounded-full" />
          <div className="min-w-0 flex-1 pt-0.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className={`mt-2 h-3 ${w}`} />
          </div>
        </div>
      ))}
    </li>
  );
}

/** The thread list loading for the first time: rows, pulsing. */
function ThreadsLoading() {
  return (
    <div aria-label="Loading threads" className="flex flex-col gap-2.5 px-3 py-1.5">
      {["w-3/5", "w-2/5", "w-1/2"].map((w) => (
        <div key={w} className="flex items-center gap-2">
          <Skeleton className="h-3 w-10" />
          <Skeleton className={`h-3 ${w}`} />
          <Skeleton className="ml-auto h-3 w-6" />
        </div>
      ))}
    </div>
  );
}

/** The project's assets and scenes, to look up what messages name. */
function useLinkIndex(project: string | undefined): LinkIndex | null {
  const { places, assets } = usePlaces();
  const place = project ? places.find((p) => p.place === project) : undefined;
  const own = useMemo(() => assets.filter((a) => a.place === project), [assets, project]);
  const scenes = place?.project.scenes;
  return useMemo(() => {
    if (!project) return null;
    return linkIndex(
      own.map((a) => ({ path: a.path, to: assetPage(a) })),
      (scenes ?? []).map((name) => ({ name, to: studioPath(project, name) })),
    );
  }, [project, own, scenes]);
}

// ── the panel ───────────────────────────────────────────────────────────────

export interface ThreadPanelProps {
  /** The project's room. Key the panel by `subject`: a new subject starts from its own latest thread. */
  room: string;
  /** The project open (its slug): the files its messages name link to its assets and scenes. */
  project?: string;
  /** What's open, without its version: "geumul:furniture-studio/7k2p9qxm" or "…/scene/showroom". None on a page about the project as a whole: the panel opens on the room's channel. */
  subject?: string | null;
  /** A version's number from its hash, for "Made v3". */
  versionOf?: (hash: string) => number | undefined;
  /** The asset's versions as they are now, in any stable form: a new one asks "Worked on in" again. */
  versions?: string;
  onClose: () => void;
}

const NOTHING_WORKED: WorkedOn[] = [];
const NOBODY: Responding[] = [];

export function ThreadPanel({ room, project, subject, versionOf, versions = "", onClose }: ThreadPanelProps) {
  const links = useLinkIndex(project);
  const worked = useWorkedOn(subject ?? null, versions);
  const { again: workedAgain } = worked;
  // with nothing open, nothing was worked on here: the room's channel
  const workedOn = subject ? worked.workedOn : NOTHING_WORKED;
  const [page, setPage] = useState<Page>({ at: "thread", thread: null });
  // the header's thread list, open; the box's "To" opens it too
  const [switching, setSwitching] = useState(false);

  const channel: Open = useMemo(() => ({ room, thread_id: null, kind: "channel", title: room }), [room]);
  const latest = workedOn?.find((w) => w.room === room) ?? null;
  const open: Open | null = page.at === "thread" ? (page.thread ?? (workedOn ? (latest ? fromWorked(latest) : channel) : null)) : null;

  return (
    <Links.Provider value={links}>
      <section aria-label="Threads" className="flex h-full min-h-0 flex-col bg-bg">
        {page.at === "new" ? (
          <NewTaskForm room={room} back={() => setPage({ at: "thread", thread: null })} onMade={(t) => { workedAgain(); setPage({ at: "thread", thread: t }); }} onClose={onClose} />
        ) : (
          <>
            <header className="flex h-10 flex-none items-center gap-1 border-b border-border px-2">
              <ThreadSwitcher room={room} open={open} workedOn={workedOn} versionOf={versionOf} shown={switching} setShown={setSwitching}
                onOpen={(t) => setPage({ at: "thread", thread: t })} onNew={() => setPage({ at: "new" })} />
              <span className="ml-auto flex flex-none items-center gap-1">
                {open?.url && (
                  <Tooltip content="Open in Mycelium">
                    <a href={open.url} target="_blank" rel="noreferrer" aria-label="Open in Mycelium" className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><ExternalLink className="size-3.5" /></a>
                  </Tooltip>
                )}
                <Tooltip content="New task"><button type="button" aria-label="New task" onClick={() => setPage({ at: "new" })} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><Plus className="size-4" /></button></Tooltip>
                <HideColumnButton side="right" label="Threads" onClick={onClose} />
              </span>
            </header>
            {open ? <ThreadView thread={open} onPosted={workedAgain} onSwitch={() => setSwitching(true)}
              onOpenThread={(id, title) => setPage({ at: "thread", thread: id ? { room, thread_id: id, kind: "task", title: title ?? id } : channel })} /> : <ol className="flex min-h-0 flex-1 flex-col justify-end py-2"><MessagesLoading /></ol>}
          </>
        )}
      </section>
    </Links.Provider>
  );
}

/**
 * A project with no room yet: which one is it? Asked once; the answer is the
 * project's setting (mycelium.room in its .geumul/config.toml), so nobody is
 * asked again.
 */
export function RoomAsk({ project, onClose }: { project: string; onClose: () => void }) {
  const { rooms, error } = useMyceliumRooms();
  const { setRoom } = useProjects();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string>();
  const choose = async (room: string) => {
    setBusy(room);
    setFailed(undefined);
    try {
      await setRoom(project, room);
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(null);
    }
  };
  return (
    <section aria-label="Threads" className="flex h-full min-h-0 flex-col bg-bg">
      <header className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
        <MessageSquare className="size-4 text-muted-foreground" />
        <span className="text-label text-text">Threads</span>
        <span className="ml-auto flex items-center gap-1">
          <Tooltip content="Close"><button type="button" aria-label="Close" onClick={onClose} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><X className="size-4" /></button></Tooltip>
        </span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <h2 id="room-ask" className="text-label font-medium text-text">Which room is this project's?</h2>
        {rooms === undefined ? (
          <div className="-mx-3 mt-2"><ThreadsLoading /></div>
        ) : rooms === null ? (
          <p className="mt-2 text-label text-muted-foreground">{error ?? "Mycelium isn't running"}</p>
        ) : rooms.length === 0 ? (
          <p className="mt-2 text-label text-muted-foreground">No rooms yet</p>
        ) : (
          <ul aria-labelledby="room-ask" className="mt-3 flex flex-col gap-0.5">
            {rooms.map((r) => (
              <li key={r.room}>
                <button type="button" disabled={busy !== null} onClick={() => void choose(r.room)}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-hairline disabled:opacity-60">
                  <RoomAvatar name={r.room} className="size-7 flex-none rounded-md text-[10px]" />
                  <span className="min-w-0 flex-1 truncate text-label text-text">{r.room}</span>
                  {busy === r.room ? <Loader2 className="size-3.5 animate-spin text-faint" /> : <span className="text-micro text-faint">{when(r.last_activity)}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {failed && <p role="alert" className="mt-3 text-micro text-red">{failed}</p>}
      </div>
    </section>
  );
}

const fromWorked = (w: WorkedOn): Open => ({ room: w.room, thread_id: w.thread_id, kind: w.kind, title: w.title, status: w.status });


function Heading({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-4 pt-2.5 pb-1 text-micro text-muted-foreground">
      <span className="font-medium">{children}</span>
      {right && <span className="ml-auto">{right}</span>}
    </div>
  );
}

/** "Made v3", "Made v2, v3", "Made 5 versions". */
function made(hashes: string[], versionOf?: (hash: string) => number | undefined): string {
  const ns = hashes.map((h) => versionOf?.(h)).filter((n): n is number => n !== undefined).sort((a, b) => a - b);
  if (!ns.length || ns.length !== hashes.length) return hashes.length === 1 ? "Made a version" : `Made ${hashes.length} versions`;
  return ns.length <= 3 ? `Made ${ns.map((n) => `v${n}`).join(", ")}` : `Made ${ns.length} versions`;
}

/** One thread, read in place, and the box that sends into it. */
function ThreadView({ thread, onPosted, onSwitch, onOpenThread }: {
  thread: Open; onPosted: () => void; onSwitch: () => void;
  /** Opens another thread of the room, or its channel (null). */
  onOpenThread: (thread: string | null, title?: string) => void;
}) {
  const working = useRoomWorking();
  const responding = working.room === thread.room ? working.responding : NOBODY;
  const { messages, error, older, again } = useThreadMessages(thread);
  const landed = useMemo<Landed[]>(() => (!messages ? [] : messages.map((m) => ({ id: m.id, kind: m.kind, text: m.text, at: m.at }))), [messages]);
  const pending = usePendingMessages(thread.room, thread.thread_id, landed);
  // once Mycelium has one (sent now, or on Try again), the thread and where the asset was worked on are asked again
  const sent = pending.filter((e) => e.state === "sent").map((e) => e.id).join(" ");
  useEffect(() => {
    if (!sent) return;
    again();
    onPosted();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once per message sent
  }, [sent]);
  const scroller = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  // another thread opens at its newest message
  const key = `${thread.room}|${thread.thread_id}`;
  useLayoutEffect(() => {
    pinned.current = true;
  }, [key]);
  // stay at the newest message unless the reader has scrolled up
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, pending.length]);
  return (
    <>
      <ol ref={scroller} onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto py-2">
        {older && (
          <li className="px-4 pb-1"><button type="button" onClick={older} className="text-micro text-accent hover:underline">Older messages</button></li>
        )}
        <li className="flex-1" aria-hidden />
        {messages === undefined ? <MessagesLoading />
          : messages.length === 0 && !pending.length ? <li className="px-4 text-micro text-faint">{error ? "Mycelium didn't answer." : "No messages yet"}</li>
          : messages.map((m, i) => <MessageRow key={m.id} m={m} latest={i === messages.length - 1} />)}
        <PendingRows pending={pending} />
      </ol>
      <WorkingLine entries={responding} room={thread.room} thread={thread.thread_id}
        onOpenThread={(id) => onOpenThread(id, responding.find((r) => r.thread === id)?.title)} />
      <Composer
        key={key}
        to={thread}
        working={working.room === thread.room ? working : undefined}
        onSwitch={onSwitch}
        onSent={() => {
          pinned.current = true;
        }}
      />
    </>
  );
}

/** The view to send with a message, read when the box opens and again on sending. */
function useView(): { view: ScreenContext | null; attached: boolean; setAttached: (on: boolean) => void; read: () => PostContext | null } {
  const [view] = useState(() => readScreenContext());
  const [attached, setAttached] = useState(true);
  const read = useCallback((): PostContext | null => {
    const now = readScreenContext();
    if (!now) return null;
    // the asset and its version always; the camera and the rest only with the view
    if (!attached) return { token: now.token };
    const { label: _label, snapshot: _snapshot, ...ctx } = now;
    return ctx;
  }, [attached]);
  return { view, attached, setAttached, read };
}

/** The `@word` being typed at the caret, if any: where it starts, and what's typed after the @. */
/** The `@` word the caret is in, as Mycelium's composer finds it (its detectTrigger and wholeToken, for `@`):
 *  from its sigil (`@`, `@~` or `@!`) through the whole handle, so going back into one to change it filters
 *  by all of it and a pick replaces all of it. */
interface Trigger {
  start: number;
  end: number;
  query: string;
  sigil: string;
}

function mentionAt(text: string, caret: number): Trigger | null {
  const m = /(?:^|\s)(@[~!]?)([a-z0-9._-]*)$/i.exec(text.slice(0, caret));
  if (!m) return null;
  const [, sigil, query] = m;
  const tail = /^[\w-]+/.exec(text.slice(caret))?.[0] ?? "";
  return { start: caret - query.length - sigil.length, end: caret + tail.length, query: (query + tail).toLowerCase(), sigil };
}

/** The box's text metrics, which the layer that colors its mentions must share exactly (Mycelium's COMPOSER_TEXT, at geumul's size). */
const COMPOSER_TEXT = "px-3.5 py-2 text-label leading-relaxed";
/** How tall the box grows before its text scrolls. */
const COMPOSER_MAX_ROWS = 10;

function Composer({ to, onSwitch, onSent, working }: { to: Open; onSwitch: () => void; onSent: () => void; working?: Working }) {
  // What was typed here and not sent is kept per room and thread (lib/drafts.ts); the composer is keyed per thread.
  const key = draftKey(to.room, to.thread_id);
  const [text, setTextNow] = useState(() => loadDraft(key));
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  // Up at the box's start steps back through what was sent in the room: which one, and what was typed before.
  const [recall, setRecall] = useState<{ index: number; draft: string } | null>(null);
  // Escape closes the list for the mention it was open on.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [scrolls, setScrolls] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const setText = (next: string) => {
    setTextNow(next);
    saveDraft(key, next);
  };
  const { rooms } = useMyceliumRooms();
  const me = useMyceliumMe();
  // the room's members as last read for the "is working" line, fresher than the room list read once
  const members = useMemo(() => working?.members ?? rooms?.find((r) => r.room === to.room)?.members ?? [], [working?.members, rooms, to.room]);
  // who's mid-turn: what the frames say, and what members' status does
  const busy = useMemo(() => {
    const set = new Set((working?.responding ?? []).map((r) => r.handle.toLowerCase()));
    for (const m of members) if (m.working) set.add(m.handle.toLowerCase());
    return set;
  }, [working?.responding, members]);
  // After a plain `@` went to someone working: who, and the message, for its Interrupt (Mycelium's).
  const [toWorking, setToWorking] = useState<{ messageId: string; handles: string[] } | null>(null);
  const dismissToWorking = useCallback(() => setToWorking(null), []);
  useEffect(() => {
    if (!toWorking) return;
    const t = setTimeout(dismissToWorking, SENT_TO_WORKING_MS);
    return () => clearTimeout(t);
  }, [toWorking, dismissToWorking]);
  // Who you mentioned last in this room, newest first among equally good matches.
  const [recent, setRecent] = useState(() => readRecentMentions(to.room));
  useEffect(() => {
    const read = () => setRecent(readRecentMentions(to.room));
    read();
    window.addEventListener(RECENT_MENTIONS_CHANGED, read);
    return () => window.removeEventListener(RECENT_MENTIONS_CHANGED, read);
  }, [to.room]);
  const found = mentionAt(text, caret);
  const trigger = found && found.start !== closedAt ? found : null;
  const candidates = useMemo<Candidate[]>(() => {
    if (!trigger) return [];
    // Best match first; among equal matches whoever you mentioned last, then the room's own order.
    const last = (h: string) => recent[h.toLowerCase()] ?? 0;
    return members
      .map((m, i) => ({ m, i, rank: mentionRank(trigger.query, m.handle) }))
      .filter((x): x is typeof x & { rank: number } => x.rank !== null)
      .sort((a, b) => a.rank - b.rank || last(b.m.handle) - last(a.m.handle) || a.i - b.i)
      .slice(0, 8)
      .map(({ m }) => ({
        id: m.handle,
        insert: `${trigger.sigil}${m.handle}`,
        primary: `@${m.handle}`,
        secondary: me && m.handle.toLowerCase() === me.toLowerCase() ? "you" : m.kind,
        working: busy.has(m.handle.toLowerCase()),
        // A plain `@` to a member mid-turn offers the interrupt beside it.
        interrupt: busy.has(m.handle.toLowerCase()) && trigger.sigil === MENTION_SIGIL ? `${INTERRUPT_MENTION_SIGIL}${m.handle}` : undefined,
      }));
  }, [trigger, members, recent, me, busy]);
  const shown = Math.min(highlight, Math.max(0, candidates.length - 1));
  // `@!` and `@~` say what they'll do, over the list and to a screen reader.
  const mode = trigger ? mentionMode(trigger.sigil) : null;
  // The mentions being typed, colored by whether they reach someone in the room.
  const handles = useMemo(() => new Set(members.map((m) => m.handle.toLowerCase())), [members]);
  const typed = useMemo(() => composerMentions(text, handles), [text, handles]);
  useLayoutEffect(() => {
    if (layer.current && input.current) layer.current.scrollTop = input.current.scrollTop;
  });
  // after a pick or a recall, the caret goes where it belongs before the next key lands
  const placeCaret = useRef<number | null>(null);
  const pick = (c: Candidate) => {
    if (!trigger) return;
    const before = text.slice(0, trigger.start);
    const after = text.slice(trigger.end);
    // A mention picked in the middle of the text keeps the space already after it, and adds none before
    // punctuation that ends it.
    const spaced = /^\s/.test(after);
    const insertion = spaced || /^[.,;:!?)\]]/.test(after) ? c.insert : `${c.insert} `;
    const at = before.length + insertion.length + (spaced ? 1 : 0);
    setText(`${before}${insertion}${after}`);
    setCaret(at);
    setHighlight(0);
    placeCaret.current = at;
  };
  useLayoutEffect(() => {
    const at = placeCaret.current;
    if (at === null || !input.current) return;
    placeCaret.current = null;
    input.current.focus();
    input.current.setSelectionRange(at, at);
  }, [text]);
  const [picture, setPicture] = useState(false);
  const { view, attached, setAttached, read } = useView();

  // The message is drawn in the thread at once and the box is free again; the thread
  // asks once the post has answered, and a refused one says why under its row.
  const send = () => {
    const body = text.trim();
    const context = read();
    // nothing open (Home, the Library) sends the text alone, with no context block
    if (!body) return;
    const snapshot = picture && attached ? (readScreenContext()?.snapshot?.() ?? undefined) : undefined;
    setText("");
    setCaret(0);
    rememberSent(to.room, body);
    setRecall(null);
    // Whoever this names goes to the top of the next `@` list.
    recordMentions(to.room, [...parseMentions(body), ...parseSilentMentions(body)]);
    // a plain `@` (not `@!`) to someone mid-turn reaches them when it ends: once sent, say so, with an Interrupt
    const interrupting = new Set(parseInterruptMentions(body).map((h) => h.toLowerCase()));
    const toBusy = parseMentions(body).filter((h) => !interrupting.has(h.toLowerCase()) && busy.has(h.toLowerCase()));
    setToWorking(null);
    void sendPending({ room: to.room, ...(to.thread_id ? { thread: to.thread_id } : {}), text: body, ...(context ? { context } : {}), ...(snapshot ? { snapshot } : {}) }).then((id) => {
      if (id && toBusy.length) setToWorking({ messageId: id, handles: toBusy });
    });
    onSent();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (candidates.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (h + (e.key === "ArrowDown" ? 1 : candidates.length - 1)) % candidates.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        pick(candidates[shown]);
        return;
      }
      if (e.key === "Escape" && trigger) {
        e.preventDefault();
        setClosedAt(trigger.start);
        return;
      }
    }
    // Up at the very start of the box steps back through what you've sent in this room, and Down at its very
    // end steps forward, back to what you'd typed. Anywhere else the arrows move the caret as they always do,
    // and Up on the top line takes it to the start, so pressing Up again recalls (Mycelium's composer).
    const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing;
    if (plain && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const box = e.currentTarget;
      const at = box.selectionStart;
      const collapsed = at === box.selectionEnd;
      const sent = loadSent(to.room);
      // A recalled message you haven't changed is still history: the arrows keep stepping from wherever the caret is.
      const browsing = recall !== null && text === sent[recall.index];
      let next: { index: number; draft: string } | null | undefined;
      if (e.key === "ArrowUp" && collapsed && (browsing || at === 0)) {
        const index = (recall ? recall.index : sent.length) - 1;
        if (index >= 0) next = { index, draft: recall ? recall.draft : text };
      } else if (e.key === "ArrowDown" && recall && collapsed && (browsing || at === box.value.length)) {
        next = recall.index + 1 < sent.length ? { ...recall, index: recall.index + 1 } : null;
      }
      if (next !== undefined) {
        e.preventDefault();
        const recalled = next ? sent[next.index] : (recall?.draft ?? "");
        setRecall(next);
        setText(recalled);
        setCaret(recalled.length);
        placeCaret.current = recalled.length;
        return;
      }
    }
    // An empty box's ⌘↵ is the Interrupt's while the note offers one.
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && toWorking && !text.trim()) return;
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };
  const name = to.kind === "channel" ? `#${to.title}` : to.title;
  return (
    <div className="flex-none border-t border-border p-3 pt-2">
      <div className="mb-1.5 flex items-center gap-1.5 px-1 text-micro text-muted-foreground">
        <span>To</span>
        <button type="button" onClick={onSwitch} className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-text hover:bg-hairline">
          {to.kind === "channel" ? <Hash className="size-3 flex-none" /> : <MessageSquare className="size-3 flex-none" />}
          <span className="truncate">{name}</span>
          <ChevronDown className="size-3 flex-none text-faint" />
        </button>
      </div>
      {/* After a plain `@` went to someone working: its own row over the box, on the right (Mycelium's). */}
      {toWorking && (
        <div className="mb-1.5 flex min-w-0 justify-end px-1">
          <SentToWorking room={to.room} messageId={toWorking.messageId} handles={toWorking.handles} onDone={dismissToWorking} keyLive={!text.trim()} />
        </div>
      )}
      <div className="relative rounded-xl border border-border bg-surface focus-within:border-border2">
        {/* Always here, so a screen reader hears the mention mode the moment `@!` or `@~` turns it on. */}
        <span aria-live="polite" className="sr-only">{mode ? `${mode.label} mention: ${mode.about}` : ""}</span>
        {candidates.length > 0 && (
          <div className="absolute inset-x-0 bottom-full mb-1.5">
            <CandidateList candidates={candidates} highlight={shown} onPick={pick} onHover={setHighlight} label="Mention" mode={mode} />
          </div>
        )}
        {view && attached && (
          <div className="flex items-center gap-1.5 px-3 pt-2.5 text-micro text-muted-foreground">
            <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5">
              <Crosshair className="size-3" />View
              <button type="button" aria-label="Remove the view" onClick={() => setAttached(false)} className="text-faint hover:text-text"><X className="size-3" /></button>
            </span>
          </div>
        )}
        {/* Mentions are colored by a layer under the box, which then draws its own text transparent; with none,
            it draws as usual. */}
        <div className="relative">
          {typed.length > 0 && <MentionLayer ref={layer} text={text} mentions={typed} scrolls={scrolls} className={cn(COMPOSER_TEXT, "text-text")} />}
          <GrowTextarea ref={input} value={text} minRows={2} maxRows={COMPOSER_MAX_ROWS} onScrollsChange={setScrolls}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setClosedAt(null);
            }}
            onScroll={(e) => {
              if (layer.current) layer.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey} placeholder={to.kind === "channel" ? `Message ${name}…` : `Reply in ${name}…`}
            aria-label={`Message ${name}`}
            className={cn("relative block w-full resize-none bg-transparent outline-none placeholder:truncate placeholder:text-faint selection:bg-accent/30 selection:text-text", COMPOSER_TEXT, typed.length > 0 ? "text-transparent caret-text" : "text-text")} />
        </div>
        <div className="flex items-center gap-3 px-3 pb-2.5 text-muted-foreground">
          {view && !attached && (
            <Tooltip content="Add the view"><button type="button" aria-label="Add the view" onClick={() => setAttached(true)} className="hover:text-text"><Crosshair className="size-4" /></button></Tooltip>
          )}
          {view?.snapshot && attached && (
            <Tooltip content={picture ? "No picture" : "Add a picture"}>
              <button type="button" aria-label={picture ? "No picture" : "Add a picture"} aria-pressed={picture} onClick={() => setPicture((p) => !p)} className={cn("hover:text-text", picture && "text-accent")}><Camera className="size-4" /></button>
            </Tooltip>
          )}
          <button type="button" aria-label="Send" onClick={send} disabled={!text.trim()} className={cn("ml-auto", text.trim() ? "text-accent" : "text-faint")}>
            <Send className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

// ── The thread switcher ─────────────────────────────────────────────────────

const threadName = (t: Pick<Open, "kind" | "title">) => (t.kind === "channel" ? `#${t.title}` : t.title);

/**
 * The open thread's name, which opens the list of threads to switch to: the ones the asset was worked on in
 * ("This model", with the versions made there), then the room's others, newest first, then New task. A filter
 * narrows both.
 */
function ThreadSwitcher({ room, open, workedOn, versionOf, shown, setShown, onOpen, onNew }: {
  room: string; open: Open | null; workedOn?: WorkedOn[]; versionOf?: (hash: string) => number | undefined;
  shown: boolean; setShown: (on: boolean) => void; onOpen: (t: Open) => void; onNew: () => void;
}) {
  const pick = (t: Open) => {
    setShown(false);
    onOpen(t);
  };
  return (
    <Popover open={shown} onOpenChange={setShown}>
      <PopoverTrigger aria-label={open ? `Thread: ${threadName(open)}. Switch thread` : "Switch thread"}
        className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-hairline data-[popup-open]:bg-hairline">
        {open ? (
          <>
            {open.status ? <StatusWord status={open.status} /> : <Hash className="size-3.5 flex-none text-muted-foreground" />}
            <span className="min-w-0 truncate text-label font-medium text-text">{threadName(open)}</span>
          </>
        ) : (
          <span className="text-label text-muted-foreground">Threads</span>
        )}
        <ChevronDown className="size-3.5 flex-none text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className="flex max-h-[min(30rem,70vh)] w-[min(22rem,calc(100vw-1rem))] flex-col p-0">
        <SwitcherList room={room} open={open} workedOn={workedOn ?? []} versionOf={versionOf} onOpen={pick} onNew={() => { setShown(false); onNew(); }} />
      </PopoverContent>
    </Popover>
  );
}

function SwitcherList({ room, open, workedOn, versionOf, onOpen, onNew }: {
  room: string; open: Open | null; workedOn: WorkedOn[]; versionOf?: (hash: string) => number | undefined; onOpen: (t: Open) => void; onNew: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  // ask once typing pauses
  useEffect(() => {
    const id = window.setTimeout(() => setQ(typed.trim()), 250);
    return () => window.clearTimeout(id);
  }, [typed]);
  const { threads, error, more } = useRoomThreads(room, q, "all");
  const needle = typed.trim().toLowerCase();
  const mine = workedOn.filter((w) => w.room === room && (!needle || threadName(w).toLowerCase().includes(needle)));
  const others = (threads ?? []).filter((t) => !mine.some((w) => sameThread(w, t)) && !workedOn.some((w) => sameThread(w, t)));
  const row = "flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-hairline";
  return (
    <>
      <div className="flex-none p-2 pb-1">
        <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Filter threads" aria-label="Filter threads"
          className="w-full rounded-md border border-border bg-surface px-2 py-1 text-label text-text outline-none placeholder:text-faint focus:border-border2" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-1">
        {mine.length > 0 && (
          <>
            <Heading>This model</Heading>
            {mine.map((w) => {
              const on = open !== null && sameThread(w, open);
              return (
                <button key={`${w.room}|${w.thread_id}`} type="button" onClick={() => onOpen(fromWorked(w))} aria-current={on || undefined} className={cn(row, on && "bg-hairline")}>
                  <StatusWord status={w.status} />
                  <span className="min-w-0 flex-1 truncate text-label text-text">{threadName(w)}</span>
                  <span className="flex-none text-micro text-accent">{made(w.versions, versionOf)}</span>
                  {on ? <Check className="size-3.5 flex-none text-accent" /> : <span className="w-8 flex-none text-right text-micro text-faint">{age(w.last_at)}</span>}
                </button>
              );
            })}
          </>
        )}
        <Heading>{mine.length ? `Other threads in ${room}` : `Threads in ${room}`}</Heading>
        {threads === undefined ? <ThreadsLoading />
          : error && !threads.length ? <p className="px-3 py-1 text-micro text-faint">Mycelium didn&apos;t answer.</p>
          : others.length === 0 ? <p className="px-3 py-1 text-micro text-faint">{q ? "No threads match" : "No other threads yet"}</p>
          : others.map((t) => {
            const on = open !== null && sameThread(t, open);
            return (
              <button key={`${t.room}|${t.thread_id}`} type="button" onClick={() => onOpen(t)} aria-current={on || undefined} className={cn(row, on && "bg-hairline")}>
                <StatusWord status={t.status} />
                <span className="min-w-0 flex-1 truncate text-label text-text">{threadName(t)}</span>
                {on ? <Check className="size-3.5 flex-none text-accent" /> : <span className="w-8 flex-none text-right text-micro text-faint">{age(t.last_activity)}</span>}
              </button>
            );
          })}
        {more && <button type="button" onClick={more} className="px-3 pt-1 text-micro text-accent hover:underline">More</button>}
      </div>
      <button type="button" onClick={onNew} className="flex flex-none items-center gap-2 border-t border-border px-3 py-2 text-label text-accent hover:bg-hairline">
        <Plus className="size-3.5" />New task
      </button>
    </>
  );
}

// ── New task ────────────────────────────────────────────────────────────────

function NewTaskForm({ room, back, onMade, onClose }: { room: string; back: () => void; onMade: (t: Open) => void; onClose: () => void }) {
  const { rooms } = useMyceliumRooms();
  const agents = rooms?.find((r) => r.room === room)?.members.filter((m) => m.kind === "agent").map((m) => m.handle) ?? [];
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [who, setWho] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { view, attached, setAttached, read } = useView();
  const make = async () => {
    const context = read();
    if (!title.trim() || busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const t = await newTask({ room, title: title.trim(), text: text.trim() || title.trim(), ...(who ? { for: who } : {}), ...(context ? { context } : {}) });
      onMade(t);
    } catch (e) {
      setProblem((e as Error).message || "Mycelium didn't make the task.");
      setBusy(false);
    }
  };
  return (
    <>
      <header className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
        <button type="button" onClick={back} className="flex items-center gap-1 text-micro text-muted-foreground hover:text-text"><ArrowLeft className="size-3.5" />Threads</button>
        <span className="text-faint">/</span>
        <span className="text-label text-text">New task</span>
        <button type="button" aria-label="Close" onClick={onClose} className="ml-auto grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><X className="size-4" /></button>
      </header>
      <div className="flex-1" />
      <div className="flex-none p-3">
        <div className="mb-1.5 flex items-center gap-1.5 px-1 text-micro text-muted-foreground">
          <label htmlFor="new-task-for">For</label>
          <select id="new-task-for" value={who} onChange={(e) => setWho(e.target.value)} className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-text">
            <option value="">Anyone</option>
            {agents.map((a) => <option key={a} value={a}>@{a}</option>)}
          </select>
        </div>
        <div className="rounded-xl border border-border bg-surface focus-within:border-border2">
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Title"
            className="block w-full border-b border-border bg-transparent px-3.5 py-2 text-label font-medium text-text outline-none placeholder:text-faint" />
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="What should happen?" aria-label="Details"
            className="block max-h-48 min-h-[60px] w-full resize-none bg-transparent px-3.5 py-2 text-label text-text outline-none placeholder:text-faint" />
          <div className="flex items-center gap-2 px-3 pb-2.5 text-micro text-muted-foreground">
            {view && (attached ? (
              <span className="flex items-center gap-1 rounded-md border border-border bg-bg px-1.5 py-0.5">
                <Crosshair className="size-3" />View
                <button type="button" aria-label="Remove the view" onClick={() => setAttached(false)} className="text-faint hover:text-text"><X className="size-3" /></button>
              </span>
            ) : (
              <Tooltip content="Add the view"><button type="button" aria-label="Add the view" onClick={() => setAttached(true)} className="hover:text-text"><Crosshair className="size-4" /></button></Tooltip>
            ))}
            <button type="button" onClick={() => void make()} disabled={!title.trim() || busy}
              className={cn("ml-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-label", title.trim() ? "bg-accent text-accent-foreground" : "bg-muted text-faint")}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}Create task
            </button>
          </div>
        </div>
        {problem && <p role="alert" className="mt-1.5 px-1 text-micro text-red">{problem}</p>}
      </div>
    </>
  );
}
