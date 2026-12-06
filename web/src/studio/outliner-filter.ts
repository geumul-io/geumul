// The outliner's filter: words typed over a 685-object scene. An object matches
// when every word is in its name, its group path ("Floor 2/Kitchen") or what
// it's made of (its file's name, or its primitive), case aside. A word matches
// the start of a word there ("chair" finds office-chair, "hair" doesn't); a
// number matches a whole number ("2" isn't in chair-12); and a number goes with
// the word before it, side by side: "floor 2 chair" is the chairs on floor 2,
// "chair 2" is chair-2.

import { groupPath, type Scene } from "@/scene/types.ts";
import type { GroupNode } from "@/studio/groups";

/** Text as its words: lower-cased, split at anything not a letter or digit, and between letters and digits (floor1 is floor 1). */
export function tokens(text: string): string[] {
  return text.toLowerCase().match(/[a-z]+|[0-9]+|[^\sa-z0-9\p{P}\p{S}]+/gu) ?? [];
}

const isNumber = (t: string) => /^[0-9]+$/.test(t);

/** The words of a query, lower-cased; none for a blank one. */
export function queryWords(query: string): string[] {
  return tokens(query);
}

/** The words as terms to find: a number joins the word before it. */
function terms(words: string[]): string[][] {
  const out: string[][] = [];
  for (const w of words) {
    const last = out.at(-1);
    if (isNumber(w) && last && !isNumber(last.at(-1)!)) last.push(w);
    else out.push([w]);
  }
  return out;
}

const tokenMatches = (have: string, want: string) => (isNumber(want) ? have === want : have.startsWith(want));

const matches = (text: string, words: string[]) => {
  const have = tokens(text);
  return terms(words).every((term) => have.some((_, i) => term.every((w, j) => i + j < have.length && tokenMatches(have[i + j], w))));
};

/** The objects the words find, by name, in file order. */
export function filterObjects(data: Scene, words: string[]): string[] {
  return Object.entries(data.objects)
    .filter(([name, o]) => matches([name, groupPath(o.group).join("/"), o.source?.split("/").pop() ?? "", o.build?.primitive ?? ""].join(" "), words))
    .map(([name]) => name);
}

/** The lights the words find: by name or type. */
export function filterLights(data: Scene, words: string[]): string[] {
  return Object.entries(data.lights)
    .filter(([name, l]) => matches(`${name} ${l.type}`, words))
    .map(([name]) => name);
}

/** The group tree cut down to the objects kept; `count` becomes how many it keeps. Null when it keeps none. */
export function pruneTree(node: GroupNode, keep: ReadonlySet<string>): GroupNode | null {
  const items: GroupNode["items"] = [];
  let count = 0;
  for (const it of node.items) {
    if ("object" in it) {
      if (keep.has(it.object)) {
        items.push(it);
        count++;
      }
    } else {
      const g = pruneTree(it.group, keep);
      if (g) {
        items.push({ group: g });
        count += g.count;
      }
    }
  }
  return items.length ? { ...node, items, count } : null;
}

/** `text` in pieces, each saying whether it's part of a word found: for marking matches. */
export function markWords(text: string, words: string[]): { text: string; hit: boolean }[] {
  if (!words.length) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const hit = new Array<boolean>(text.length).fill(false);
  const kind = (c: string | undefined) => (c === undefined ? "" : /[a-z]/.test(c) ? "a" : /[0-9]/.test(c) ? "0" : " ");
  for (const w of words) {
    for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + 1)) {
      // at the start of a word, and a number to its end
      const starts = kind(lower[i - 1]) !== kind(w[0]);
      const ends = !isNumber(w) || kind(lower[i + w.length]) !== "0";
      if (starts && ends) hit.fill(true, i, i + w.length);
    }
  }
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out.at(-1);
    if (last && last.hit === hit[i]) last.text += text[i];
    else out.push({ text: text[i], hit: hit[i] });
  }
  return out;
}
