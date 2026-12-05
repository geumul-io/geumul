// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: the tooltip shows a key as plain text (`keys`) rather
// than looking one up in Mycelium's keymap.


/**
 * The one icon-only button. Its size comes from where it sits, never from the
 * icon inside it: `xs` in the 24px status bar and inline in rows, `sm` in a
 * panel's or a tab strip's header, `md` in the title bar. Every one is quiet
 * until hovered, shares one hover and one pressed look, and must say what it
 * does: the label is its tooltip and its accessible name, with the key that
 * does the same thing beside it when there is one.
 */

import type { ComponentProps, ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type IconButtonSize = "xs" | "sm" | "md";

const SIZE: Record<IconButtonSize, string> = {
  xs: "size-5 rounded [&_svg]:size-3.5",
  sm: "size-6 rounded-md [&_svg]:size-3.5",
  md: "size-7 rounded-md [&_svg]:size-4",
};

export const ICON_BUTTON =
  "inline-flex flex-shrink-0 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-hairline hover:text-text focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none disabled:opacity-40 aria-pressed:text-text aria-[current=page]:text-text [&_svg]:flex-shrink-0";

export function iconButtonClass(size: IconButtonSize = "sm", className?: string): string {
  return cn(ICON_BUTTON, SIZE[size], className);
}

interface Common {
  /** What it does, as its tooltip and accessible name. */
  label: string;
  size?: IconButtonSize;
  /** The key that does the same thing, shown in the tooltip. */
  keys?: string;
  side?: "top" | "bottom" | "left" | "right";
  /** Lit, for a toggle that is on. */
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}

function tip(label: string, keys: string | undefined): ReactNode {
  if (!keys) return label;
  return (
    <span className="flex items-center gap-1.5">
      {label}
      <kbd className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">{keys}</kbd>
    </span>
  );
}

export function IconButton({
  label,
  size = "sm",
  keys,
  side,
  pressed,
  className,
  children,
  ...rest
}: Common & Omit<ComponentProps<"button">, "children" | "aria-label">) {
  return (
    <Tooltip content={tip(label, keys)} side={side}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        className={iconButtonClass(size, className)}
        {...rest}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** The same button, as a link. */
export function IconLink({
  label,
  size = "sm",
  keys,
  side,
  className,
  children,
  ...rest
}: Omit<Common, "pressed"> & Omit<ComponentProps<"a">, "children" | "aria-label">) {
  return (
    <Tooltip content={tip(label, keys)} side={side}>
      <a aria-label={label} className={iconButtonClass(size, className)} {...rest}>
        {children}
      </a>
    </Tooltip>
  );
}
