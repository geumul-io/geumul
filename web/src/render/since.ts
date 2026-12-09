// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

/** The strip's second line (#215): what changed since the picture this one replaces, by its receipt. */

import type { ViewJob, ViewResult } from "@/scene/render-types.ts";
import { LENGTH_UNITS } from "@/scene/units.ts";

type RenderChange = NonNullable<ViewResult["change"]>;

/** Closer than this, in metres, two sizes are the same size. */
const SAME = 0.0005;

/** What changed since `before` (a scene's facts, whatever the camera did); null when nothing did. */
export function changeSince(before: NonNullable<ViewJob["before"]>, size: [number, number, number], triangles: number): RenderChange | null {
  const grew = size.map((m, i) => m - (before.facts.size[i] ?? m)).map((d) => (Math.abs(d) < SAME ? 0 : d)) as [number, number, number];
  const more = triangles - before.facts.triangles;
  return more === 0 && grew.every((d) => d === 0) ? null : { triangles: more, size: grew };
}

/** "since the last render: +120 tris · height +2 cm" */
export function sinceText(change: RenderChange, units: string): string {
  const signed = (n: number, text: string) => `${n < 0 ? "−" : "+"}${text}`;
  const bits: string[] = [];
  if (change.triangles) bits.push(`${signed(change.triangles, Math.abs(change.triangles).toLocaleString("en"))} tris`);
  ["width", "height", "depth"].forEach((axis, i) => {
    const d = change.size[i];
    if (d) bits.push(`${axis} ${signed(d, fmtDelta(Math.abs(d), units))} ${units}`);
  });
  return `since the last render: ${bits.join(" · ")}`;
}

/** A small length in the scene's units, as the strip's sizes are, without trailing zeros: 2 cm, 0.8 cm, 1.25 m. */
function fmtDelta(metres: number, units: string): string {
  const v = metres / (LENGTH_UNITS[units as keyof typeof LENGTH_UNITS] ?? 1);
  return String(Number(v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)));
}
