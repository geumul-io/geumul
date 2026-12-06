// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/room-files.ts (mycelium-io/mycelium
// 3b7a7013), read for assets: the Library's filters (kind, who, where, a
// tag, words), newest first, grouped by the day each asset last changed.
// Changed for geumul: the kinds are a model's, an image's, a video's and an
// animated model's; who is whoever made the newest version; where is a
// project, or one of your folders of projects.

import { isImage, isVideo, type Asset } from "@/lib/asset-model";
import type { ProjectFolders } from "@/lib/project-folders";

export type Kind = "all" | "models" | "images" | "video" | "animated";

export const KINDS: { kind: Kind; label: string }[] = [
  { kind: "all", label: "All assets" },
  { kind: "models", label: "Models" },
  { kind: "images", label: "Images" },
  { kind: "video", label: "Video" },
  { kind: "animated", label: "Animated" },
];

/** Anywhere, one project (by its place), or one of your folders (by id). */
export type Where = "any" | { project: string } | { folder: string };

export interface AssetFilter {
  kind: Kind;
  /** Who made the newest version: a person's name or "@handle"; null for anyone. */
  by: string | null;
  where: Where;
  /** One tag, without its #; null for any. */
  tag: string | null;
  /** Words in the name, path, tags or clip names, matched without case. */
  query: string;
}

export const NO_FILTER: AssetFilter = { kind: "all", by: null, where: "any", tag: null, query: "" };

export function isFiltered(f: AssetFilter, scoped = false): boolean {
  return f.kind !== "all" || f.by !== null || (!scoped && f.where !== "any") || f.tag !== null || f.query.trim() !== "";
}

/** Who made an asset's newest version: "@coder" for an agent, a person by name. */
export function posterOf(a: Asset): string {
  return a.head.agent ? `@${a.head.by}` : a.head.by;
}

export function kindOf(a: Asset): Exclude<Kind, "all"> {
  if (isImage(a)) return "images";
  if (isVideo(a)) return "video";
  return a.clips ? "animated" : "models";
}

function kindMatches(a: Asset, kind: Kind): boolean {
  if (kind === "all") return true;
  // An animated model is a model too.
  if (kind === "models") return !isImage(a) && !isVideo(a);
  return kindOf(a) === kind;
}

function whereMatches(a: Asset, where: Where, folders: ProjectFolders): boolean {
  if (where === "any") return true;
  if ("project" in where) return a.place === where.project;
  return folders.folders.find((f) => f.id === where.folder)?.projects.includes(a.place) ?? false;
}

/** The assets `f` leaves, newest first. */
export function filterAssets(assets: Asset[], f: AssetFilter, folders: ProjectFolders = { folders: [] }): Asset[] {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  return assets
    .filter((a) => kindMatches(a, f.kind))
    .filter((a) => f.by === null || posterOf(a) === f.by)
    .filter((a) => whereMatches(a, f.where, folders))
    .filter((a) => f.tag === null || a.tags.includes(f.tag))
    .filter((a) => {
      if (!words.length) return true;
      // clip names count too: "walk" finds models with a Walk clip
      const hay = `${a.name} ${a.path} ${a.tags.map((t) => `#${t}`).join(" ")} ${a.clips?.map((c) => c.name).join(" ") ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => b.head.at - a.head.at);
}

/** Everyone who made a newest version, for the "who" filter: people first, then agents, by name. */
export function postersIn(assets: Asset[]): string[] {
  return [...new Set(assets.map(posterOf))].sort((a, b) => Number(a.startsWith("@")) - Number(b.startsWith("@")) || a.localeCompare(b));
}

export interface DayGroup {
  /** The local day, `YYYY-MM-DD`. */
  day: string;
  label: string;
  assets: Asset[];
}

export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** What a day's heading says: Today, Yesterday, or the date (with its year
 *  when it isn't this one). */
export function dayLabel(day: string, now: Date = new Date()): string {
  if (day === localDay(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day === localDay(yesterday)) return "Yesterday";
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(y === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** `assets` (already in order) split by the local day each last changed. */
export function groupByDay(assets: Asset[], now: Date = new Date()): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const a of assets) {
    const day = localDay(new Date(a.head.at));
    const last = groups[groups.length - 1];
    if (last?.day === day) last.assets.push(a);
    else groups.push({ day, label: dayLabel(day, now), assets: [a] });
  }
  return groups;
}

/** A card's link line: where it stands among its versions. */
export function versionsLabel(a: Asset): string {
  return a.count === 1 ? "1 version" : `v${a.head.v} of ${a.count}`;
}
