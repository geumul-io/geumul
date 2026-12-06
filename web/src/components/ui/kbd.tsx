// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/ui/kbd.tsx (mycelium-io/mycelium
// 3b7a7013). Changed for geumul: `Kbd` only. `KbdChord` reads Mycelium's
// keymap and client settings, which geumul doesn't have; geumul's keys are
// spelled where they're drawn.

import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

/** One keycap language for the whole app. Every surface that names a key —
 *  the cheatsheet, the palettes' shortcut column and their footers, the
 *  composer hint, the status rail — draws it through this, so a key reads
 *  the same wherever it appears.
 *
 *  Monospace rendering, sized by context: `xs` fits the 24px status rail,
 *  `sm` is the default for palettes and hint rows, `md` is for the
 *  cheatsheet's own two-column list. */
const kbdVariants = cva(
  "inline-flex flex-shrink-0 select-none items-center justify-center rounded border font-mono font-medium leading-none",
  {
    variants: {
      size: {
        xs: "h-4 min-w-4 gap-0.5 px-1 text-[10px]",
        sm: "h-5 min-w-5 gap-0.5 px-1.5 text-[11px]",
        md: "h-[22px] min-w-[22px] gap-1 px-1.5 text-micro",
      },
      tone: {
        /** The cap as an object: a raised key on the surface ladder. */
        default: "border-border bg-surface text-text",
        /** A cap inside already-quiet copy — a palette footer, a hint row. */
        muted: "border-border bg-surface text-muted-foreground",
      },
    },
    defaultVariants: { size: "sm", tone: "default" },
  },
);

type KbdProps = ComponentProps<"kbd"> & VariantProps<typeof kbdVariants>;

/** A literal key, spelled by the caller: `<Kbd>Esc</Kbd>`, `<Kbd>↵</Kbd>`. */
export function Kbd({ className, size, tone, ...props }: KbdProps) {
  return <kbd data-slot="kbd" className={cn(kbdVariants({ size, tone }), className)} {...props} />;
}

export { kbdVariants };
