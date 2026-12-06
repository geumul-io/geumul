// Scenes grouped by name: `campus-hq-floor-1` sits under `campus-hq`, which
// sits under `campus`. A scene's parent is the longest other scene's name it
// starts with, followed by "-". Names only: nothing in the scene file says so.

export interface SceneNode {
  name: string;
  /** Its parent's name and the "-" after it; "" at the top. */
  prefix: string;
  depth: number;
  children: SceneNode[];
  /** Every scene under it, at any depth. */
  inside: number;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** The scenes as a tree: each family under its eldest, in name order (floor-2 before floor-10). */
export function sceneTree(names: string[]): SceneNode[] {
  const sorted = [...new Set(names)].sort(byName);
  const nodes = new Map(sorted.map((name) => [name, { name, prefix: "", depth: 0, children: [], inside: 0 } as SceneNode]));
  const roots: SceneNode[] = [];
  for (const name of sorted) {
    let parent: string | undefined;
    for (const other of sorted) {
      if (other !== name && name.startsWith(`${other}-`) && (!parent || other.length > parent.length)) parent = other;
    }
    const node = nodes.get(name)!;
    if (parent) {
      node.prefix = `${parent}-`;
      nodes.get(parent)!.children.push(node);
    } else roots.push(node);
  }
  const place = (node: SceneNode, depth: number): number => {
    node.depth = depth;
    node.inside = node.children.reduce((n, c) => n + 1 + place(c, depth + 1), 0);
    return node.inside;
  };
  for (const r of roots) place(r, 0);
  return roots;
}

/** The tree in reading order, leaving out what's under a folded scene. */
export function sceneRows(tree: SceneNode[], folded: ReadonlySet<string> = new Set()): SceneNode[] {
  const out: SceneNode[] = [];
  const walk = (n: SceneNode) => {
    out.push(n);
    if (!folded.has(n.name)) n.children.forEach(walk);
  };
  tree.forEach(walk);
  return out;
}
