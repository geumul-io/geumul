// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/agent-screen-window.tsx
// (mycelium-io/mycelium 93221371): a window over the app that you drag by its
// header and resize from any edge or corner. Nothing behind it dims and a
// click elsewhere doesn't close it, since you look at the model while you
// write. It opens where you last left it, put back on screen if the window
// has shrunk (lib/floating-window.ts). Esc or × closes it. Down its left
// side is a list that folds to a strip of avatars, and stays as it was left.
//
// Changed for geumul: the list is Mycelium's rooms, not a room's agents, and
// the pane is not a terminal. geumul writes and Mycelium renders, so the pane
// lists the places the open asset is discussed in the room (its channel, and
// each task or board thread whose messages mention it), each opening in
// Mycelium, and under it a composer that posts there with what's on screen:
// the asset and version, the camera, the clip and time, the selection, and a
// picture if you want one. The context can be pinned, so it stays while you
// look at something else. With no Mycelium, there's no composer.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Camera, ExternalLink, Hash, ListTodo, MessagesSquare, PanelLeftClose, PanelLeftOpen, Pin, PinOff, SquareKanban, X } from "lucide-react";
import { CandidateList, WorkingDot, type Candidate } from "@/components/composer-hints";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { useAssets, ago } from "@/lib/asset-model";
import { clampRect, defaultRect, resizeRect, saveRect, savedRect, type Edge, type WindowRect } from "@/lib/floating-window";
import { IS_MAC } from "@/lib/hotkeys";
import { postToMycelium, useMyceliumRooms, useThreads, type MyceliumRoom, type Posted, type Thread } from "@/lib/mycelium";
import { describeContext, readScreenContext, useScreenContextVersion, type ScreenContext } from "@/lib/room-context";
import { cn } from "@/lib/utils";

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
const WINDOW_KEY = "rooms";

/** Where each edge and corner can be grabbed, and the cursor it shows. The
 *  corners sit over the edges' ends, so a corner wins there. */
const EDGES: { edge: Edge; className: string }[] = [
  { edge: "n", className: "inset-x-0 top-0 h-1.5 cursor-ns-resize" },
  { edge: "s", className: "inset-x-0 bottom-0 h-1.5 cursor-ns-resize" },
  { edge: "w", className: "inset-y-0 left-0 w-1.5 cursor-ew-resize" },
  { edge: "e", className: "inset-y-0 right-0 w-1.5 cursor-ew-resize" },
  { edge: "nw", className: "left-0 top-0 size-3 cursor-nwse-resize" },
  { edge: "se", className: "bottom-0 right-0 size-3 cursor-nwse-resize" },
  { edge: "ne", className: "right-0 top-0 size-3 cursor-nesw-resize" },
  { edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
];

/** Whether the rooms list is folded to avatars, and the room last open. */
const FOLD_KEY = "geumul:rooms-folded";
const ROOM_KEY = "geumul:rooms-room";

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A browser refusing storage just forgets it.
  }
}

/** The token without its version: every version's mentions count. */
const baseToken = (token: string) => token.replace(/@v\d+$/, "");

const KIND_ICON = { channel: Hash, task: ListTodo, board: SquareKanban } as const;

/**
 * Mycelium's rooms down the window's left side: each one's avatar and name,
 * a dot when an agent in it is working, the one shown marked. Folded, only
 * the avatars and their dots, with the name on hover.
 */
function RoomList({ rooms, current, folded, onSwitch }: { rooms: MyceliumRoom[]; current: string; folded: boolean; onSwitch: (room: string) => void }) {
  return (
    <nav
      aria-label="Rooms"
      className={cn("flex flex-none flex-col gap-0.5 overflow-y-auto border-r border-border bg-surface py-2 transition-[width]", folded ? "w-12 items-center" : "w-44 px-2")}
    >
      {rooms.map((r) => {
        const on = r.room === current;
        const working = r.members.some((m) => m.working);
        const row = (
          <button
            key={r.room}
            type="button"
            aria-current={on ? "true" : undefined}
            aria-label={folded ? r.room : undefined}
            onClick={() => onSwitch(r.room)}
            className={cn("flex flex-none items-center rounded-md text-left transition-colors hover:bg-hairline", on && "bg-hairline", folded ? "relative size-8 justify-center" : "h-8 gap-2 px-2")}
          >
            <RoomAvatar name={r.room} className="size-5 rounded text-[9px]" />
            {folded ? (
              working && <span aria-hidden className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-yellow ring-2 ring-surface" />
            ) : (
              <>
                <span className={cn("min-w-0 flex-1 truncate text-label", on ? "text-text" : "text-muted-foreground")}>{r.room}</span>
                {working && <span aria-label="an agent is working" className="size-1.5 flex-none rounded-full bg-yellow" />}
              </>
            )}
          </button>
        );
        return folded ? (
          <Tooltip key={r.room} side="right" content={r.room}>
            {row}
          </Tooltip>
        ) : (
          row
        );
      })}
    </nav>
  );
}

/** One place the asset is discussed: what it is, how many of its messages mention it, and a way there. */
function ThreadRow({ t }: { t: Thread }) {
  const Icon = KIND_ICON[t.kind];
  return (
    <li>
      <a
        href={t.url}
        target="_blank"
        rel="noreferrer"
        className="group flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-hairline"
        title="Open in Mycelium"
      >
        <Icon className="size-3.5 flex-none text-faint" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-label text-text">{t.title}</span>
          <span className="block truncate text-micro text-muted-foreground">
            {t.kind === "channel" ? "the room's channel" : t.kind === "task" ? "a task" : "a board item"} · {ago(Date.parse(t.last_activity))}
          </span>
        </span>
        {t.mentions > 0 && (
          <span className="flex-none rounded bg-accent-soft px-1.5 py-0.5 tabular text-micro text-accent" title={`${t.mentions} of its messages mention this`}>
            {t.mentions}
          </span>
        )}
        <ExternalLink className="size-3.5 flex-none text-faint opacity-0 group-hover:opacity-100" />
      </a>
    </li>
  );
}

/** The `@word` being typed at the caret, if any: where it starts, and what's typed after the @. */
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\w-]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

/**
 * The composer: what the message is about (the context chip, pinned or
 * following the page, and a picture of the screen if asked for), the text with
 * @mentions of the room's members, and where it goes: the room's channel, or
 * one of the threads listed above.
 */
function Composer({ room, threads, context, pinned, onPin, sample, onSent }: {
  room: MyceliumRoom;
  threads: Thread[];
  context: ScreenContext | null;
  pinned: boolean;
  onPin: () => void;
  sample: boolean;
  onSent: (sent: Posted, to: string) => void;
}) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [highlight, setHighlight] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const places = threads.filter((t) => t.thread_id);
  // a thread no longer listed (another room, another asset) falls back to the channel
  const target = places.some((t) => t.thread_id === to) ? to : "";
  const targetTitle = target ? places.find((t) => t.thread_id === target)!.title : `#${room.room}`;

  const trigger = mentionAt(text, caret);
  const candidates = useMemo<Candidate[]>(() => {
    if (!trigger) return [];
    return room.members
      .filter((m) => m.handle.toLowerCase().startsWith(trigger.query))
      .map((m) => ({ id: m.handle, insert: `@${m.handle}`, primary: `@${m.handle}`, secondary: m.kind, tertiary: m.kind === "agent" ? "agent" : "person", working: m.working }));
  }, [trigger, room.members]);
  const shownHighlight = Math.min(highlight, Math.max(0, candidates.length - 1));

  const pick = (c: Candidate) => {
    if (!trigger) return;
    const next = `${text.slice(0, trigger.start)}${c.insert} ${text.slice(caret)}`;
    const at = trigger.start + c.insert.length + 1;
    setText(next);
    setCaret(at);
    setHighlight(0);
    placeCaret.current = at;
  };
  // after a pick, the caret goes after the mention before the next key lands
  const placeCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = placeCaret.current;
    if (at === null || !input.current) return;
    placeCaret.current = null;
    input.current.focus();
    input.current.setSelectionRange(at, at);
  }, [text]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending || !context) return;
    setSending(true);
    setError(undefined);
    try {
      // the context as it is now: where the camera is when you send, not when you opened the window
      const now = pinned ? context : (readScreenContext() ?? context);
      const { label: _label, snapshot: _take, ...ctx } = now;
      const sent = await postToMycelium({ room: room.room, thread: target || undefined, text: body, context: ctx, snapshot: snapshot ?? undefined }, sample);
      setText("");
      setSnapshot(null);
      onSent(sent, targetTitle);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (candidates.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (h + (e.key === "ArrowDown" ? 1 : candidates.length - 1)) % candidates.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        pick(candidates[shownHighlight]);
        return;
      }
      if (e.key === "Escape") {
        // closes the list, not the window
        e.preventDefault();
        e.nativeEvent.stopImmediatePropagation();
        setCaret(-1);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const take = () => {
    const shot = (pinned ? context : readScreenContext())?.snapshot?.();
    if (shot) setSnapshot(shot);
  };

  return (
    <div className="@container flex-none border-t border-border bg-bg">
      {context ? (
        <ul aria-label="What it's about" className="flex flex-wrap gap-2 px-2.5 pt-2.5">
          <li className={cn("relative flex h-12 max-w-full min-w-0 items-center gap-2 rounded-lg border bg-surface pr-14 pl-2.5", pinned ? "border-accent/50" : "border-border")}>
            <span className="min-w-0">
              <span className="block truncate text-label text-text">
                {context.label} <span className="font-mono text-micro text-muted-foreground">{context.token}</span>
              </span>
              <span className="block truncate text-micro text-faint">{describeContext(context) || "what's open"}</span>
            </span>
            <span className="absolute top-1 right-1 flex gap-0.5">
              {context.snapshot && !snapshot && (
                <Tooltip content="Attach a picture of the screen">
                  <button type="button" aria-label="Attach a picture of the screen" onMouseDown={(e) => e.preventDefault()} onClick={take} className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-hairline hover:text-text">
                    <Camera className="size-3.5" />
                  </button>
                </Tooltip>
              )}
              <Tooltip content={pinned ? "Unpin: follow what's open" : "Pin: keep this while you look at something else"}>
                <button type="button" aria-label={pinned ? "Unpin the context" : "Pin the context"} aria-pressed={pinned} onMouseDown={(e) => e.preventDefault()} onClick={onPin}
                  className={cn("grid size-6 place-items-center rounded hover:bg-hairline", pinned ? "text-accent" : "text-muted-foreground hover:text-text")}>
                  {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                </button>
              </Tooltip>
            </span>
          </li>
          {snapshot && (
            <li className="relative flex h-12 items-center gap-2 rounded-lg border border-border bg-surface pr-7 pl-1.5">
              <img src={snapshot} alt="The picture to attach" className="h-9 w-12 shrink-0 rounded bg-viewport-bg object-contain" />
              <span className="text-micro text-muted-foreground">picture</span>
              <button type="button" aria-label="Remove the picture" onMouseDown={(e) => e.preventDefault()} onClick={() => setSnapshot(null)} className="absolute top-1 right-1 grid size-5 place-items-center rounded text-muted-foreground hover:bg-hairline hover:text-text">
                <X className="size-3" />
              </button>
            </li>
          )}
        </ul>
      ) : (
        <p className="px-3 pt-2.5 text-micro text-faint">Open an asset or a scene, and what&apos;s on screen comes with the message.</p>
      )}
      <div className="relative px-2.5 pt-2">
        {candidates.length > 0 && (
          <div className="absolute inset-x-2.5 bottom-full z-10 mb-1">
            <CandidateList candidates={candidates} highlight={shownHighlight} onPick={pick} onHover={setHighlight} label="Mention" />
          </div>
        )}
        <textarea
          ref={input}
          aria-label={`Message ${targetTitle}`}
          placeholder={`Message ${targetTitle}…`}
          value={text}
          rows={3}
          disabled={!context}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setHighlight(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          className="block w-full resize-none rounded-lg border border-border bg-surface px-3 py-2 text-label text-text outline-none placeholder:text-faint focus:border-accent disabled:opacity-60"
        />
      </div>
      {error && <p role="alert" className="px-3 pt-1 text-micro text-red">Couldn&apos;t send it: {error}</p>}
      <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-2.5">
        <span className="flex-none text-micro whitespace-nowrap text-faint">Post to</span>
        <Select aria-label="Post to" value={target} onChange={(e) => setTo(e.target.value)} size="xs" className="max-w-56 min-w-0 flex-1">
          <option value="">#{room.room}</option>
          {places.map((t) => (
            <option key={t.thread_id} value={t.thread_id!}>
              {t.title}
            </option>
          ))}
        </Select>
        <span className="ml-auto hidden flex-none text-micro whitespace-nowrap text-faint @lg:inline">
          <Kbd size="xs" tone="muted">@</Kbd> mention · <Kbd size="xs" tone="muted">⇧+Enter</Kbd> newline
        </span>
        <Button size="xs" className="ml-auto flex-none @lg:ml-0" onClick={() => void send()} disabled={!text.trim() || sending || !context}>
          {sending ? "Sending…" : "Send"}
        </Button>
      </div>
    </div>
  );
}

export function RoomsWindow({ onClose }: { onClose: () => void }) {
  const { sample } = useAssets();
  const { rooms } = useMyceliumRooms(sample);
  const [folded, setFolded] = useState(() => stored(FOLD_KEY) === "1");
  const fold = () =>
    setFolded((f) => {
      store(FOLD_KEY, f ? "0" : "1");
      return !f;
    });
  const [picked, setPicked] = useState(() => stored(ROOM_KEY));
  const room = rooms?.find((r) => r.room === picked) ?? rooms?.[0];
  const switchRoom = (r: string) => {
    setPicked(r);
    store(ROOM_KEY, r);
  };

  // what it's about: read when the page says something new, unless pinned
  const pageVersion = useScreenContextVersion();
  const [pinned, setPinned] = useState<ScreenContext | null>(null);
  const [live, setLive] = useState<{ v: number; ctx: ScreenContext | null }>(() => ({ v: pageVersion, ctx: readScreenContext() }));
  if (live.v !== pageVersion) setLive({ v: pageVersion, ctx: readScreenContext() });
  const context = pinned ?? live.ctx;
  const ref = context ? baseToken(context.token) : null;
  const { threads, again } = useThreads(ref, sample);
  const here = useMemo(() => (threads ?? []).filter((t) => t.room === room?.room), [threads, room]);
  const [sent, setSent] = useState<{ posted: Posted; to: string } | null>(null);
  const onSent = useCallback((posted: Posted, to: string) => {
    setSent({ posted, to });
    again();
  }, [again]);

  // It only ever opens from a key or a click, so the window is there to measure.
  const [rect, setRect] = useState<WindowRect>(() => clampRect(savedRect(WINDOW_KEY) ?? defaultRect(viewport()), viewport()));
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const resizing = useRef<{ edge: Edge; x: number; y: number; from: WindowRect } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A menu or dialog that took the Esc first keeps it.
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // A window that shrinks keeps this one on it.
  useEffect(() => {
    const onResize = () => setRect((r) => clampRect(r, viewport()));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return createPortal(
    <section
      aria-label="Rooms"
      className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-border2 bg-bg shadow-2xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-[0.98]"
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    >
      {EDGES.map(({ edge, className }) => (
        <div
          key={edge}
          aria-hidden
          data-edge={edge}
          className={cn("absolute z-10 touch-none", className)}
          onPointerDown={(e) => {
            resizing.current = { edge, x: e.clientX, y: e.clientY, from: rect };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const r = resizing.current;
            if (!r) return;
            setRect(resizeRect(r.from, r.edge, e.clientX - r.x, e.clientY - r.y, viewport()));
          }}
          onPointerUp={() => {
            if (resizing.current) saveRect(WINDOW_KEY, rect);
            resizing.current = null;
          }}
        />
      ))}
      <header
        className="flex h-10 flex-none cursor-grab touch-none items-center gap-2 border-b border-border px-3 transition-colors select-none hover:bg-surface active:cursor-grabbing"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button, a")) return;
          drag.current = { dx: e.clientX - rect.x, dy: e.clientY - rect.y };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          setRect(clampRect({ ...rect, x: e.clientX - drag.current.dx, y: e.clientY - drag.current.dy }, viewport()));
        }}
        onPointerUp={() => {
          if (drag.current) saveRect(WINDOW_KEY, rect);
          drag.current = null;
        }}
      >
        {rooms && rooms.length > 0 && (
          <Tooltip content={folded ? "Show the rooms" : "Fold the rooms list"}>
            <button
              type="button"
              aria-label={folded ? "Show the rooms" : "Fold the rooms list"}
              aria-pressed={!folded}
              onClick={fold}
              className="-ml-1 grid size-6 flex-none place-items-center rounded text-muted-foreground hover:bg-hairline hover:text-text"
            >
              {folded ? <PanelLeftOpen className="size-3.5" /> : <PanelLeftClose className="size-3.5" />}
            </button>
          </Tooltip>
        )}
        <span className="truncate text-label font-medium text-text">Rooms</span>
        <span className="truncate text-micro text-faint">Mycelium</span>
        <span className="ml-auto flex items-center gap-1.5 text-micro text-faint">
          <Kbd size="xs" tone="muted">{IS_MAC ? "⌘/" : "Ctrl+/"}</Kbd>
        </span>
        <button type="button" aria-label="Close the rooms" onClick={onClose} className="grid size-6 flex-none place-items-center rounded text-muted-foreground hover:bg-hairline hover:text-text">
          <X className="size-3.5" />
        </button>
      </header>
      {rooms === undefined ? (
        <p className="p-4 text-label text-faint">Asking Mycelium…</p>
      ) : rooms === null || !room ? (
        <EmptyState
          icon={MessagesSquare}
          className="flex-1"
          title="No Mycelium on this machine"
          description="With Mycelium running, its rooms show here, and you can post to them about what's open."
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <RoomList rooms={rooms} current={room.room} folded={folded} onSwitch={switchRoom} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex h-10 flex-none items-center gap-2 border-b border-border px-3">
              <RoomAvatar name={room.room} className="size-5 rounded text-[9px]" />
              <span className="truncate text-label font-medium text-text">{room.room}</span>
              <span className="flex min-w-0 items-center gap-1 truncate text-micro text-faint">
                {room.members.filter((m) => m.working).map((m) => (
                  <span key={m.handle} className="flex items-center">
                    <WorkingDot />@{m.handle}
                  </span>
                ))}
              </span>
              <a href={room.url} target="_blank" rel="noreferrer" className="ml-auto flex flex-none items-center gap-1 text-micro text-accent hover:underline">
                Open in Mycelium <ExternalLink className="size-3" />
              </a>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {!context ? (
                <p className="px-2 py-1.5 text-label text-faint">Open an asset or a scene to see where it&apos;s discussed.</p>
              ) : (
                <>
                  <h3 className="px-2 pt-1 pb-1.5 text-micro font-medium text-muted-foreground">
                    Where <span className="font-mono">{ref}</span> is discussed in {room.room}
                  </h3>
                  {threads === undefined ? (
                    <p className="px-2 py-1.5 text-label text-faint">Asking Mycelium…</p>
                  ) : (
                    <ul className="flex flex-col">
                      {here.map((t) => (
                        <ThreadRow key={`${t.room}/${t.thread_id ?? ""}`} t={t} />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
            {sent && (
              <p role="status" className="flex flex-none items-center gap-2 border-t border-border bg-accent-soft px-3 py-1.5 text-micro text-text">
                <span className="min-w-0 truncate">
                  Sent to <span className="font-medium">{sent.to}</span> ·{" "}
                  <a href={sent.posted.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                    open in Mycelium
                  </a>
                </span>
                <button type="button" aria-label="Dismiss" onClick={() => setSent(null)} className="ml-auto grid size-5 place-items-center rounded text-muted-foreground hover:text-text">
                  <X className="size-3" />
                </button>
              </p>
            )}
            <Composer
              key={room.room}
              room={room}
              threads={here}
              context={context}
              pinned={pinned !== null}
              onPin={() => setPinned((p) => (p ? null : live.ctx))}
              sample={sample}
              onSent={onSent}
            />
          </div>
        </div>
      )}
    </section>,
    document.body,
  );
}
