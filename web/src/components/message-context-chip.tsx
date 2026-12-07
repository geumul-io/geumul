// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// From Mycelium's mycelium-frontend/src/components/messages/message-context-chip.tsx
// (Apache-2.0, Mycelium Contributors). Changed for geumul: a geumul: block's ↗ opens
// the place in this app, in the accent; another tool's block's url is drawn quiet,
// since anyone in the room could have written it. Mycelium's [links] and its desktop
// app's "Use this address" aren't geumul's, so they're left out.

/**
 * A message's context (`lib/context-line` splitContext), as one chip under the
 * message that's plainly not part of what was written: `{ }`, the tool, the place.
 * The chip opens the block as it was sent, with Copy.
 */

import { useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, Braces, Check, ChevronRight, Copy } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import type { MessageContext } from "@/lib/context-line";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The block as sent, in mono, with Copy. */
function RawBlock({ block }: { block: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <span className="text-micro font-medium text-text">Sent with this message</span>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard?.writeText(block).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
          className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-micro text-muted-foreground transition-colors hover:bg-hairline hover:text-text"
        >
          {copied ? <Check className="size-3 text-accent" /> : <Copy className="size-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="m-0 max-h-72 overflow-auto bg-transparent px-3 py-2 font-mono text-micro leading-relaxed whitespace-pre-wrap break-all text-muted-foreground">
        {block}
      </pre>
    </div>
  );
}

const GO = "grid size-5 shrink-0 place-items-center rounded-full border-l border-border transition-colors hover:bg-hairline";

export function MessageContextChip({ block, context }: { block: string; context: MessageContext }) {
  const here = context.scheme === "geumul";
  return (
    <span data-testid="message-context" className="mt-1.5 inline-flex max-w-full items-center rounded-full border border-border bg-surface text-micro">
      <Popover>
        <PopoverTrigger
          aria-label="Show the context sent with this message"
          className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors hover:bg-hairline data-[popup-open]:bg-hairline"
        >
          <Braces className="size-3 shrink-0 text-faint" aria-hidden />
          <span className="shrink-0 text-muted-foreground">{context.scheme}</span>
          <ChevronRight className="size-3 shrink-0 text-faint" aria-hidden />
          <span className="truncate text-text">{context.label}</span>
        </PopoverTrigger>
        <PopoverContent side="bottom" align="start" className="w-[28rem] max-w-[calc(100vw-2rem)] p-0">
          <RawBlock block={block} />
        </PopoverContent>
      </Popover>
      {here ? (
        <Tooltip content="Open it here">
          <Link to={`/a/${context.id}`} aria-label={`Go to ${context.label}`} className={`${GO} text-accent`}>
            <ArrowUpRight className="size-3" />
          </Link>
        </Tooltip>
      ) : (
        context.url && (
          <Tooltip content={hostOf(context.url)}>
            <a href={context.url} target="_blank" rel="noreferrer noopener" aria-label={`Go to ${context.label}`} className={`${GO} text-faint hover:text-text`}>
              <ArrowUpRight className="size-3" />
            </a>
          </Tooltip>
        )
      )}
    </span>
  );
}
