// The thread panel, beside a model in the viewer and a scene in the studio:
// the project's Mycelium room, drawn the way Mycelium draws it.
//
// It opens on the thread where the asset was last worked on (the thread its
// newest version was made in, from .geumul), with the other threads it was
// worked on in listed above. Find thread browses every thread in the room,
// newest first; any thread opens here, to read and to send into. New task
// starts one. History, not a binding: a thread is listed under an asset only
// because a version of it was made there.
//
// What's sent carries the view (the asset, its version, the camera) as a chip
// that can be removed, and a picture when the camera is on.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeft, Camera, ChevronDown, ChevronUp, Crosshair, ExternalLink, Hash, Loader2, MessageSquare, Plus, Search, Send, X } from "lucide-react";
import { assetPage } from "@/components/asset-preview";
import { CandidateList, type Candidate } from "@/components/composer-hints";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { TOKEN_IN_TEXT } from "@/lib/context-line";
import { linkIndex, linkPieces, type LinkIndex } from "@/lib/message-links";
import { studioPath } from "@/lib/paths";
import { usePlaces } from "@/lib/places";
import { postToMycelium, useMyceliumRooms, type PostContext } from "@/lib/mycelium";
import { useProjects } from "@/lib/projects";
import { readScreenContext, type ScreenContext } from "@/lib/room-context";
import { newTask, sameThread, useRoomThreads, useThreadMessages, useWorkedOn, type TaskStatus, type ThreadMessage, type ThreadSummary, type WorkedOn } from "@/lib/threads";
import { cn } from "@/lib/utils";

/** A thread to open: enough to name it before its summary arrives. */
type Open = Pick<ThreadSummary, "room" | "thread_id" | "kind" | "title" | "status"> & { url?: string };

type Page = { at: "thread"; thread: Open | null; from?: "find" } | { at: "find" } | { at: "new" };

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

const INLINE = new RegExp(`(${TOKEN_IN_TEXT.source})|(@[a-z0-9_-]+)|\`([^\`]+)\`|\\*\\*([^*]+)\\*\\*`, "gi");

/** The room's project, for the paths and file names in its messages. */
const Links = createContext<LinkIndex | null>(null);

const LINK = "text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent";

/** Text with the paths and file names that name something here as links: models to their page, scenes to the studio. */
function Linked({ text }: { text: string }) {
  const index = useContext(Links);
  return linkPieces(text, index).map((p, i) => (typeof p === "string" ? p : <Link key={i} to={p.to} className={LINK}>{p.text}</Link>));
}

/** A message's text: mentions, geumul links (opening here), `code` and **bold**, and the project's files named in it; the rest as written. */
function Text({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(<Linked key={`t${last}`} text={text.slice(last, m.index)} />);
    const [whole, link, mention, code, bold] = m;
    const key = m.index;
    if (link) out.push(<Link key={key} to={`/a/${encodeURIComponent(link.slice("geumul:".length))}`} className="rounded border border-border bg-surface px-1 font-mono text-[12px] text-accent hover:underline">{link}</Link>);
    else if (mention) out.push(<span key={key} className="font-medium text-accent">{mention}</span>);
    else if (code) out.push(<code key={key} className="rounded border border-border bg-surface px-1 font-mono text-[12px] text-accent"><Linked text={code} /></code>);
    else if (bold) out.push(<strong key={key} className="font-semibold"><Linked text={bold} /></strong>);
    else out.push(whole);
    last = m.index + whole.length;
  }
  if (last < text.length) out.push(<Linked key={`t${last}`} text={text.slice(last)} />);
  return <div className="text-label leading-relaxed break-words whitespace-pre-wrap text-text">{out}</div>;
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
  return (
    <li className="flex gap-3 px-4 py-1.5">
      <RoomAvatar name={m.from} className="size-8 flex-none rounded-full text-[10px]" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-label font-semibold text-text">{m.from}</span>
          {m.kind === "agent" && <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">agent</span>}
          <span className="text-micro text-faint">{when(m.at)}</span>
        </div>
        <Folding text={m.text} open={latest} />
      </div>
    </li>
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
  /** What's open, without its version: "geumul:furniture-studio/7k2p9qxm" or "…/scene/showroom". */
  subject: string;
  /** A version's number from its hash, for "Made v3". */
  versionOf?: (hash: string) => number | undefined;
  /** The asset's versions as they are now, in any stable form: a new one asks "Worked on in" again. */
  versions?: string;
  onClose: () => void;
}

export function ThreadPanel({ room, project, subject, versionOf, versions = "", onClose }: ThreadPanelProps) {
  const links = useLinkIndex(project);
  const { workedOn, again: workedAgain } = useWorkedOn(subject, versions);
  const [page, setPage] = useState<Page>({ at: "thread", thread: null });

  const channel: Open = useMemo(() => ({ room, thread_id: null, kind: "channel", title: room }), [room]);
  const latest = workedOn?.find((w) => w.room === room) ?? null;
  const open: Open | null = page.at === "thread" ? (page.thread ?? (workedOn ? (latest ? fromWorked(latest) : channel) : null)) : null;

  return (
    <Links.Provider value={links}>
      <section aria-label="Threads" className="flex h-full min-h-0 flex-col bg-bg">
        {page.at === "find" ? (
          <FindThread room={room} back={() => setPage({ at: "thread", thread: null })} onOpen={(t) => setPage({ at: "thread", thread: t, from: "find" })} onClose={onClose} />
        ) : page.at === "new" ? (
          <NewTaskForm room={room} back={() => setPage({ at: "thread", thread: null })} onMade={(t) => { workedAgain(); setPage({ at: "thread", thread: t }); }} onClose={onClose} />
        ) : (
          <>
            <header className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
              {page.from === "find" ? (
                <button type="button" onClick={() => setPage({ at: "find" })} className="flex items-center gap-1 text-micro text-muted-foreground hover:text-text">
                  <ArrowLeft className="size-3.5" />Find thread
                </button>
              ) : (
                <>
                  <MessageSquare className="size-4 text-muted-foreground" />
                  <span className="text-label text-text">Threads</span>
                </>
              )}
              <span className="ml-auto flex items-center gap-1">
                <Tooltip content="Find thread"><button type="button" aria-label="Find thread" onClick={() => setPage({ at: "find" })} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><Search className="size-4" /></button></Tooltip>
                <Tooltip content="New task"><button type="button" aria-label="New task" onClick={() => setPage({ at: "new" })} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><Plus className="size-4" /></button></Tooltip>
                <Tooltip content="Close"><button type="button" aria-label="Close" onClick={onClose} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><X className="size-4" /></button></Tooltip>
              </span>
            </header>
            {page.from !== "find" && workedOn && workedOn.length > 0 && (
              <WorkedOnList list={workedOn} open={open} versionOf={versionOf} onOpen={(t) => setPage({ at: "thread", thread: t })} />
            )}
            {open ? <ThreadView key={`${open.room}|${open.thread_id}`} thread={open} onPosted={workedAgain} onFind={() => setPage({ at: "find" })} /> : <Loading />}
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
          <Loading />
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

function Loading() {
  return <div className="grid flex-1 place-items-center text-faint"><Loader2 className="size-4 animate-spin" /></div>;
}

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

/** The threads its versions were made in, newest first: the open one marked. */
function WorkedOnList({ list, open, versionOf, onOpen }: { list: WorkedOn[]; open: Open | null; versionOf?: (hash: string) => number | undefined; onOpen: (t: Open) => void }) {
  return (
    <div className="flex-none border-b border-border pb-1">
      <Heading>Worked on in</Heading>
      <ul className="max-h-40 overflow-y-auto">
        {list.map((w) => {
          const on = open !== null && sameThread(w, open);
          return (
            <li key={`${w.room}|${w.thread_id}`}>
              <button type="button" onClick={() => onOpen(fromWorked(w))} aria-current={on || undefined}
                className={cn("flex w-full items-center gap-2 px-4 py-1 text-left hover:bg-hairline", on && "bg-hairline")}>
                <StatusWord status={w.status} />
                <span className="min-w-0 flex-1 truncate text-label text-text">{w.kind === "channel" ? `#${w.title}` : w.title}</span>
                <span className="flex-none text-micro text-accent">{made(w.versions, versionOf)}</span>
                <span className="w-8 flex-none text-right text-micro text-faint">{age(w.last_at)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One thread, read in place, and the box that sends into it. */
function ThreadView({ thread, onPosted, onFind }: { thread: Open; onPosted: () => void; onFind: () => void }) {
  const { messages, error, older, again } = useThreadMessages(thread);
  const scroller = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  // stay at the newest message unless the reader has scrolled up
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  return (
    <>
      <div className="flex flex-none items-center gap-2 border-b border-border px-4 py-1.5">
        <StatusWord status={thread.status} />
        <span className="min-w-0 flex-1 truncate text-label font-medium text-text">{thread.kind === "channel" ? `#${thread.title}` : thread.title}</span>
        {thread.url && (
          <Tooltip content="Open in Mycelium">
            <a href={thread.url} target="_blank" rel="noreferrer" aria-label="Open in Mycelium" className="text-muted-foreground hover:text-text"><ExternalLink className="size-3.5" /></a>
          </Tooltip>
        )}
      </div>
      <ol ref={scroller} onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto py-2">
        {older && (
          <li className="px-4 pb-1"><button type="button" onClick={older} className="text-micro text-accent hover:underline">Older messages</button></li>
        )}
        <li className="flex-1" aria-hidden />
        {messages === undefined ? <li><Loading /></li>
          : messages.length === 0 ? <li className="px-4 text-micro text-faint">{error ? "Mycelium didn't answer." : "No messages yet"}</li>
          : messages.map((m, i) => <MessageRow key={m.id} m={m} latest={i === messages.length - 1} />)}
      </ol>
      <Composer
        to={thread}
        onFind={onFind}
        onSent={() => {
          pinned.current = true;
          again();
          onPosted();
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
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\w-]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

function Composer({ to, onFind, onSent }: { to: Open; onFind: () => void; onSent: () => void }) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const { rooms } = useMyceliumRooms();
  const members = useMemo(() => rooms?.find((r) => r.room === to.room)?.members ?? [], [rooms, to.room]);
  const trigger = mentionAt(text, caret);
  const candidates = useMemo<Candidate[]>(
    () =>
      trigger
        ? members
            .filter((m) => m.handle.toLowerCase().startsWith(trigger.query))
            .map((m) => ({ id: m.handle, insert: `@${m.handle}`, primary: `@${m.handle}`, secondary: m.kind, tertiary: m.kind, working: m.working }))
        : [],
    [trigger, members],
  );
  const shown = Math.min(highlight, Math.max(0, candidates.length - 1));
  // after a pick, the caret goes after the mention before the next key lands
  const placeCaret = useRef<number | null>(null);
  const pick = (c: Candidate) => {
    if (!trigger) return;
    const at = trigger.start + c.insert.length + 1;
    setText(`${text.slice(0, trigger.start)}${c.insert} ${text.slice(caret)}`);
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
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { view, attached, setAttached, read } = useView();

  const send = async () => {
    const body = text.trim();
    const context = read();
    if (!body || busy || !context) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const snapshot = picture && attached ? (readScreenContext()?.snapshot?.() ?? undefined) : undefined;
      await postToMycelium({ room: to.room, ...(to.thread_id ? { thread: to.thread_id } : {}), text: body, context, ...(snapshot ? { snapshot } : {}) });
      setText("");
      setCaret(0);
      onSent();
    } catch (e) {
      setProblem((e as Error).message || "Mycelium didn't take the message.");
    } finally {
      setBusy(false);
    }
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
      if (e.key === "Escape") {
        e.preventDefault();
        setCaret(-1);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };
  const name = to.kind === "channel" ? `#${to.title}` : to.title;
  return (
    <div className="flex-none border-t border-border p-3 pt-2">
      <div className="mb-1.5 flex items-center gap-1.5 px-1 text-micro text-muted-foreground">
        <span>To</span>
        <button type="button" onClick={onFind} className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-text hover:bg-hairline">
          {to.kind === "channel" ? <Hash className="size-3 flex-none" /> : <MessageSquare className="size-3 flex-none" />}
          <span className="truncate">{name}</span>
          <ChevronDown className="size-3 flex-none text-faint" />
        </button>
      </div>
      <div className="relative rounded-xl border border-border bg-surface focus-within:border-border2">
        {candidates.length > 0 && (
          <div className="absolute inset-x-0 bottom-full mb-1.5">
            <CandidateList candidates={candidates} highlight={shown} onPick={pick} onHover={setHighlight} label="Mention" />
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
        <textarea ref={input} value={text} onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey} rows={2} placeholder={to.kind === "channel" ? `Message ${name}…` : `Reply in ${name}…`}
          aria-label={`Message ${name}`} className="block max-h-40 min-h-[44px] w-full resize-none bg-transparent px-3.5 py-2 text-label text-text outline-none placeholder:text-faint" />
        <div className="flex items-center gap-3 px-3 pb-2.5 text-muted-foreground">
          {view && !attached && (
            <Tooltip content="Add the view"><button type="button" aria-label="Add the view" onClick={() => setAttached(true)} className="hover:text-text"><Crosshair className="size-4" /></button></Tooltip>
          )}
          {view?.snapshot && attached && (
            <Tooltip content={picture ? "No picture" : "Add a picture"}>
              <button type="button" aria-label={picture ? "No picture" : "Add a picture"} aria-pressed={picture} onClick={() => setPicture((p) => !p)} className={cn("hover:text-text", picture && "text-accent")}><Camera className="size-4" /></button>
            </Tooltip>
          )}
          <button type="button" aria-label="Send" onClick={() => void send()} disabled={!text.trim() || busy} className={cn("ml-auto", text.trim() ? "text-accent" : "text-faint")}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </button>
        </div>
      </div>
      {problem && <p role="alert" className="mt-1.5 px-1 text-micro text-red">{problem}</p>}
    </div>
  );
}

// ── Find thread ─────────────────────────────────────────────────────────────

const FILTERS = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "done", label: "Done" },
] as const;

function FindThread({ room, back, onOpen, onClose }: { room: string; back: () => void; onOpen: (t: Open) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [typed, setTyped] = useState("");
  const [status, setStatus] = useState<"all" | "open" | "done">("all");
  // ask once typing pauses
  useEffect(() => {
    const id = window.setTimeout(() => setQ(typed.trim()), 250);
    return () => window.clearTimeout(id);
  }, [typed]);
  const { threads, error, more } = useRoomThreads(room, q, status);
  const channel = threads?.find((t) => t.kind === "channel");
  const tasks = threads?.filter((t) => t.kind === "task") ?? [];
  return (
    <>
      <header className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
        <button type="button" onClick={back} className="flex items-center gap-1 text-micro text-muted-foreground hover:text-text"><ArrowLeft className="size-3.5" />Threads</button>
        <span className="text-faint">/</span>
        <span className="text-label text-text">Find thread</span>
        <button type="button" aria-label="Close" onClick={onClose} className="ml-auto grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hairline hover:text-text"><X className="size-4" /></button>
      </header>
      <div className="flex-none px-4 pt-3">
        <label className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 focus-within:border-border2">
          <Search className="size-3.5 flex-none text-muted-foreground" />
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Find thread" aria-label="Find thread"
            className="min-w-0 flex-1 bg-transparent text-label text-text outline-none placeholder:text-faint" />
        </label>
        <div role="radiogroup" aria-label="Status" className="mt-2 flex gap-1.5 text-micro">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={status === f.id} onClick={() => setStatus(f.id)}
              className={cn("rounded-full border px-2 py-0.5", status === f.id ? "border-border2 bg-hairline text-text" : "border-border text-muted-foreground hover:text-text")}>{f.label}</button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {threads === undefined ? <Loading />
          : error && !threads.length ? <p className="px-4 pt-3 text-micro text-faint">Mycelium didn&apos;t answer.</p>
          : (
            <>
              {channel && (
                <>
                  <Heading>Channel</Heading>
                  <ThreadRow t={channel} onOpen={onOpen} />
                </>
              )}
              <Heading right={tasks.length || undefined}>Tasks</Heading>
              {tasks.length === 0 ? <p className="px-4 text-micro text-faint">No tasks yet</p> : tasks.map((t) => <ThreadRow key={t.thread_id} t={t} onOpen={onOpen} />)}
              {more && <button type="button" onClick={more} className="px-4 pt-2 text-micro text-accent hover:underline">More</button>}
            </>
          )}
      </div>
    </>
  );
}

function ThreadRow({ t, onOpen }: { t: ThreadSummary; onOpen: (t: Open) => void }) {
  return (
    <button type="button" onClick={() => onOpen(t)} className="flex w-full items-center gap-2 px-4 py-1.5 text-left hover:bg-hairline">
      <StatusWord status={t.status} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-label text-text">{t.kind === "channel" ? `#${t.title}` : t.title}</span>
        <span className="block truncate text-micro text-faint">
          {t.latest ? <><span className="text-muted-foreground">{t.latest.from}</span> {t.latest.text}</> : "No messages yet"}
        </span>
      </span>
      <span className="w-8 flex-none text-right text-micro text-faint">{age(t.last_activity)}</span>
    </button>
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
    if (!title.trim() || busy || !context) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const t = await newTask({ room, title: title.trim(), text: text.trim() || title.trim(), ...(who ? { for: who } : {}), context });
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
