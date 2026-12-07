// The search on a project's Home and Scenes: the words typed, each of which
// must appear somewhere in what a thing says about itself, in any case, as the
// library's search reads them (asset-files.ts, filterAssets).

import type { ActivityEvent } from "@/lib/activity";
import type { Asset } from "@/lib/asset-model";
import type { Scene } from "@/scene/types.ts";

/** The words of a search, lower case; none for an empty one. */
export const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether every word is in one of the texts. */
export function matchesAll(words: string[], texts: (string | undefined | null)[]): boolean {
  if (!words.length) return true;
  const hay = texts.filter(Boolean).join("\n").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * Whether a change on Home matches: by the model's or scene's name and path,
 * the model's tags (as #tag), who made the change (an agent as @handle too),
 * and the version's note. A scene's edit also matches by what it changed
 * ("objects.chair.at").
 */
export function eventMatches(words: string[], e: ActivityEvent, asset?: Asset): boolean {
  if (!words.length) return true;
  const who = e.agent ? [e.by, `@${e.by}`] : [e.by];
  if (e.kind === "scene-file") return matchesAll(words, [e.scene]);
  if (e.kind === "scene") return matchesAll(words, [e.scene, e.path, ...who]);
  if (e.kind === "move") return matchesAll(words, [...e.moved.flatMap((m) => [m.from, m.path]), ...who]);
  return matchesAll(words, [e.path, e.was, e.note, e.tag && `#${e.tag}`, asset?.name, ...(asset?.tags.map((t) => `#${t}`) ?? []), ...who]);
}

/** The models (and robots) a scene uses: each object's source, as the file names it. */
export function sourcesOf(data: Scene | null | undefined): string[] {
  if (!data) return [];
  return [...new Set(Object.values(data.objects).flatMap((o) => (o.source ? [o.source] : [])))];
}

/** Whether a scene matches: by its name, or the models it uses. */
export function sceneMatches(words: string[], name: string, data?: Scene | null): boolean {
  return matchesAll(words, [name, ...sourcesOf(data)]);
}
