// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From Mycelium's components/messages/mention-wakes.tsx (SentToWorking).
// Changed for geumul: the interrupt goes through geumul's relay
// (POST /api/mycelium/interrupt), as the person, and Mycelium's ⚡ beside the
// message's time isn't drawn: geumul's thread shows the message as Mycelium
// sent it back.

/**
 * Turning a sent `@` into an interrupt.
 *
 * A plain `@` reaches a working member only when its turn ends, so a message
 * that changes what it's doing can arrive after it has done it. The composer's
 * `@` list already marks a working member and offers `@!`, so most of the time
 * that's decided before sending. When a plain `@` went to one anyway, the
 * composer says so once, for a few seconds, with an Interrupt button.
 */

import { useState } from "react";
import { Loader2, X, Zap } from "lucide-react";
import { KbdChord } from "@/components/ui/kbd";
import { useKeyAction } from "@/components/keymap-provider";
import { interruptMember } from "@/lib/mycelium";

/** How long the line after sending stays. */
export const SENT_TO_WORKING_MS = 8_000;

/**
 * The line over the composer's right edge after a plain `@` went to a working
 * member: who's working and an Interrupt button, which ⌘↵ also presses while
 * `keyLive` (the box is empty). No box of its own, so it reads as a note on
 * the composer rather than a message.
 */
export function SentToWorking({
  room,
  messageId,
  handles,
  onDone,
  keyLive = false,
}: {
  room: string;
  messageId: string;
  handles: string[];
  onDone: () => void;
  keyLive?: boolean;
}) {
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const interrupt = async () => {
    if (sending || done) return;
    setSending(true);
    setError(null);
    try {
      for (const h of handles) await interruptMember(room, messageId, h);
      setDone(true);
      setTimeout(onDone, 1500);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't interrupt");
    } finally {
      setSending(false);
    }
  };
  useKeyAction("composer.interrupt", () => void interrupt(), { enabled: keyLive && !done });
  const names = handles.map((h) => `@${h}`).join(", ");
  return (
    <div role="status" className="flex min-w-0 items-center justify-end gap-2 text-micro text-muted-foreground">
      {done ? (
        <span className="inline-flex items-center gap-1.5">
          <Zap className="size-3 text-accent" aria-hidden />
          Interrupted {names}
        </span>
      ) : (
        <>
          {error ? (
            <span className="truncate text-red">{error}</span>
          ) : (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span className="truncate">
                <span className="text-text">{names}</span> {handles.length > 1 ? "are" : "is"} working
              </span>
            </span>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void interrupt()}
            disabled={sending}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-accent transition-colors hover:bg-accent-soft"
          >
            {sending ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Zap className="size-3" aria-hidden />}
            Interrupt
            <KbdChord action="composer.interrupt" size="xs" tone="muted" />
          </button>
          <button
            type="button"
            aria-label="Dismiss"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onDone}
            className="flex-shrink-0 rounded text-faint transition-colors hover:text-text"
          >
            <X className="size-3" />
          </button>
        </>
      )}
    </div>
  );
}
