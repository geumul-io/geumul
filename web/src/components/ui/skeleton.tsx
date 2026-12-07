// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/ui/skeleton.tsx, as it is.

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The one loading placeholder for the whole app: a pulsing block on the
 *  surface token. Size and compose into row/card shapes at the call site. */
export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return <div aria-hidden className={cn("animate-pulse rounded-md bg-surface", className)} {...props} />;
}
