// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/commands.ts (mycelium-io/mycelium 3b7a7013).
// Changed for geumul: its groups (assets, versions, scenes, clips, tags) in
// place of rooms; the at-rest cap is per group rather than for rooms only;
// and with a query, a big group (thousands of assets) is scored here and cut
// to its best few before cmdk mounts it. There's no keymap, so a command
// carries its own shortcut.

/** The palette's command model: what a command is, how the list is ordered, and
 *  where "recent" is kept.
 *
 *  Components register commands for as long as they're mounted, which is what
 *  makes the list context-aware: the viewer's versions and view styles are
 *  there while an asset is open, and leave with it.
 *
 *  Ranking is cmdk's fuzzy score plus a recency bonus small enough that a
 *  clearly better match still wins — recency breaks ties, it doesn't override
 *  what was typed. */

import { defaultFilter } from "cmdk";

export interface PaletteCommand {
  /** Stable across renders — recency is keyed by it, and a keymap-derived
   *  command reuses its binding id so the two can't drift apart. */
  id: string;
  title: string;
  /** Section heading in the palette. */
  group: string;
  /** Extra words the fuzzy match should see (a path, a project, a tag). */
  keywords?: string[];
  /** The key to draw on the row, spelled as shown ("[", "⌘K"). */
  shortcut?: string;
  /** A keymap chord ("alt+b", "f"): the palette spells it for the platform. A
   *  command whose id is a keymap action needs neither: its key is looked up. */
  chord?: string;
  /** A second line, quieter: where an asset lives, what a clip belongs to. */
  hint?: string;
  run: () => void;
}

export interface PaletteSection {
  heading: string;
  commands: PaletteCommand[];
}

/** Ids kept in storage, and how many of them the Recent section shows. */
export const RECENT_LIMIT = 24;
export const RECENT_SHOWN = 5;

/** How many of a group show at rest (the rest wait behind the search), and,
 *  for the groups that can run to thousands, how many matches a query keeps. */
export const SHOWN_AT_REST: Record<string, number> = { Assets: 6, Clips: 4, Tags: 8, Scenes: 6 };
export const MATCHES_KEPT: Record<string, number> = { Assets: 40, Clips: 20, Tags: 20, Scenes: 20 };

export const RECENT_HEADING = "Recent";

/** Ceiling on the recency bonus. cmdk's scores run 0…1, so a fraction this size
 *  reorders near-equal matches and leaves a decisive one alone. */
const RECENCY_BONUS = 0.15;

const RECENT_KEY = "geumul:palette-recent";

export function loadRecent(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveRecent(ids: readonly string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage failures; they don't block the palette.
  }
}

/** `id` to the front, most recent first, one entry per command. */
export function pushRecent(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter(r => r !== id)].slice(0, RECENT_LIMIT);
}

/** Recency bonus (decays across history). */
export function recencyBonus(recent: readonly string[], id: string): number {
  const i = recent.indexOf(id);
  if (i < 0) return 0;
  return (RECENCY_BONUS * (recent.length - i)) / recent.length;
}

/** cmdk's fuzzy filter + recency bonus; zero score always hides. */
export function paletteFilter(recent: readonly string[]) {
  return (value: string, search: string, keywords?: string[]): number => {
    const base = defaultFilter(value, search, keywords);
    return base === 0 ? 0 : base + recencyBonus(recent, value);
  };
}

/** Sections in this order, whoever registered first — the palette opens on the
 *  rooms, not on whichever component's effect happened to run earliest. Groups
 *  not listed here follow, in the order they turned up. */
const GROUP_ORDER = ["Jump", "Go to", "Projects", "This asset", "Assets", "Scenes", "Clips", "Tags", "Preferences"];

function byGroup(commands: readonly PaletteCommand[]): PaletteSection[] {
  const sections = new Map<string, PaletteCommand[]>();
  for (const command of commands) {
    const list = sections.get(command.group) ?? [];
    list.push(command);
    sections.set(command.group, list);
  }
  const rank = (heading: string) => {
    const i = GROUP_ORDER.indexOf(heading);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  return [...sections.entries()]
    .map(([heading, list]) => ({ heading, commands: list }))
    .sort((a, b) => rank(a.heading) - rank(b.heading));
}

/** At rest, each capped group shows only its head; the rest wait behind the search. */
function capAtRest(sections: PaletteSection[]): PaletteSection[] {
  return sections.map((section) => {
    const n = SHOWN_AT_REST[section.heading];
    return n === undefined ? section : { ...section, commands: section.commands.slice(0, n) };
  });
}

/** With a query, a big group keeps its best matches only, scored as cmdk will
 *  score them, so the palette never mounts thousands of rows to hide them. */
function bestMatches(sections: PaletteSection[], query: string): PaletteSection[] {
  return sections.map((section) => {
    const n = MATCHES_KEPT[section.heading];
    if (n === undefined || section.commands.length <= n) return section;
    const scored = section.commands
      .map((c) => ({ c, s: defaultFilter(c.id, query, [c.title, c.group, ...(c.keywords ?? [])]) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s);
    return { ...section, commands: scored.slice(0, n).map((x) => x.c) };
  });
}

/** The palette's sections, in render order.
 *
 *  With nothing typed the list is a standing menu, so the few commands actually
 *  used lead it and the big groups show only their head. Once there's a query
 *  cmdk is sorting by score across the list, and a Recent section would only
 *  duplicate rows out of that order. */
export function paletteSections(
  commands: readonly PaletteCommand[],
  recent: readonly string[],
  query: string,
): PaletteSection[] {
  if (query.trim() !== "") return bestMatches(byGroup(commands), query);

  const byId = new Map(commands.map(c => [c.id, c]));
  const recentCommands = recent
    .map(id => byId.get(id))
    .filter((c): c is PaletteCommand => c !== undefined)
    .slice(0, RECENT_SHOWN);

  if (recentCommands.length === 0) return capAtRest(byGroup(commands));

  const promoted = new Set(recentCommands.map(c => c.id));
  return [
    { heading: RECENT_HEADING, commands: recentCommands },
    ...capAtRest(byGroup(commands.filter(c => !promoted.has(c.id)))),
  ];
}
