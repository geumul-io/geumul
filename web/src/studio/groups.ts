// The outliner's groups: an object's `group` ("Floor 2/Kitchen") files it in a
// tree, for finding and selecting things. Organisation only: a group moves
// nothing. Selecting a group ("group:Floor 2/Kitchen") selects what's in it.

import { groupPath, type Scene } from "@/scene/types.ts";
import type { SelectKey } from "@/studio/scene-view";

const PREFIX = "group:";

export const groupKey = (parts: string[]): SelectKey => PREFIX + parts.join("/");
export const isGroupKey = (key: SelectKey) => key.startsWith(PREFIX);
const partsOf = (key: SelectKey) => key.slice(PREFIX.length).split("/");

/** Whether `parts` starts with `prefix`. */
const under = (parts: string[], prefix: string[]) => prefix.length <= parts.length && prefix.every((p, i) => parts[i] === p);

/** The objects a group holds, at any depth, as their names. */
export function membersOf(data: Scene, key: SelectKey): string[] {
  const want = partsOf(key);
  return Object.entries(data.objects)
    .filter(([, o]) => under(groupPath(o.group), want))
    .map(([name]) => name);
}

/** The groups a selection sits in, outermost first: what the outliner opens to show it. */
export function groupsAround(data: Scene, key: SelectKey | undefined): SelectKey[] {
  if (!key) return [];
  const parts = isGroupKey(key) ? partsOf(key).slice(0, -1) : key.startsWith("objects.") ? groupPath(data.objects[key.slice("objects.".length)]?.group) : [];
  return parts.map((_, i) => groupKey(parts.slice(0, i + 1)));
}

export interface GroupNode {
  key: SelectKey;
  name: string;
  /** In file order: an object's name, or a group under this one. */
  items: ({ object: string } | { group: GroupNode })[];
  /** How many objects it holds, at any depth. */
  count: number;
  /** Whether every object in it is hidden. */
  hidden: boolean;
}

/** The objects as a tree of their groups, in file order; null when no object has a group. */
export function groupTree(data: Scene): GroupNode | null {
  const objects = Object.entries(data.objects);
  if (!objects.some(([, o]) => o.group)) return null;
  const root: GroupNode = { key: "", name: "", items: [], count: 0, hidden: true };
  const children = new Map<GroupNode, Map<string, GroupNode>>();
  for (const [name, o] of objects) {
    let node = root;
    const parts = groupPath(o.group);
    parts.forEach((part, i) => {
      let kids = children.get(node);
      if (!kids) children.set(node, (kids = new Map()));
      let next = kids.get(part);
      if (!next) {
        next = { key: groupKey(parts.slice(0, i + 1)), name: part, items: [], count: 0, hidden: true };
        kids.set(part, next);
        node.items.push({ group: next });
      }
      next.count++;
      if (o.visible) next.hidden = false;
      node = next;
    });
    node.items.push({ object: name });
  }
  return root;
}

/** Whether a group key still names a group in the scene. */
export function groupExists(data: Scene, key: SelectKey): boolean {
  return membersOf(data, key).length > 0;
}

// ── Hiding, for looking only ────────────────────────────────────────────────
// Julia (165d8485): hide a floor or a room to see inside. The eye in the
// outliner hides objects from the studio's view and nothing else: the file's
// `visible` (what renders) is untouched, so agents' renders don't change.

/** The objects a key stands for, as their names: an object's own, or a group's. */
export function objectsOf(data: Scene, key: SelectKey): string[] {
  if (isGroupKey(key)) return membersOf(data, key);
  if (key.startsWith("objects.")) {
    const name = key.slice("objects.".length);
    return name in data.objects ? [name] : [];
  }
  return [];
}

/** The eye: hide what `key` holds, or, if all of it is hidden already, show it again. */
export function toggleHidden(data: Scene, hidden: ReadonlySet<string>, key: SelectKey): ReadonlySet<string> {
  const names = objectsOf(data, key);
  if (!names.length) return hidden;
  const next = new Set(hidden);
  const allHidden = names.every((n) => hidden.has(n));
  for (const n of names) {
    if (allHidden) next.delete(n);
    else next.add(n);
  }
  return next;
}

/** Alt-click on the eye: show only what `key` holds; again, show everything. */
export function soloHidden(data: Scene, hidden: ReadonlySet<string>, key: SelectKey): ReadonlySet<string> {
  const keep = new Set(objectsOf(data, key));
  if (!keep.size) return hidden;
  const others = Object.keys(data.objects).filter((n) => !keep.has(n));
  const already = others.length === hidden.size && others.every((n) => hidden.has(n));
  return already ? new Set() : new Set(others);
}

/** Whether anything `key` holds can be seen in the studio: saved as visible, and not hidden here. */
export function shownIn(data: Scene, hidden: ReadonlySet<string>, key: SelectKey): boolean {
  return objectsOf(data, key).some((n) => data.objects[n].visible && !hidden.has(n));
}

/** The hidden names that still name an object (a rename or a removal drops one). */
export function stillHidden(data: Scene, hidden: ReadonlySet<string>): ReadonlySet<string> {
  return [...hidden].every((n) => n in data.objects) ? hidden : new Set([...hidden].filter((n) => n in data.objects));
}
