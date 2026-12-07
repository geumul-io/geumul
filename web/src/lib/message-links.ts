// Links in a thread's messages: a file path or file name that names an asset
// or a scene in the room's project becomes a link to it. Agents write paths
// as they are on disk ("models/tag.glb", in backticks or not), so the panel
// reads them the way a person would: a full path, the end of one, or a bare
// file name, when it names exactly one thing.

/** Something a message can name. `to` is where its link goes. */
export interface Named {
  /** Its path in the project: "models/tag.glb", "scenes/office.scene.usda". */
  path: string;
  to: string;
}

/** What the room's project holds, ready to look names up in. */
export interface LinkIndex {
  byPath: Map<string, string>;
  /** Every path, for "the end of a path". */
  paths: Named[];
  /** A file name to where each thing with that name goes. */
  byName: Map<string, string[]>;
  /** A scene's name to its studio. */
  scenes: Map<string, string>;
}

/** A scene's file endings: USD, and JSON (read through 0.1.4). */
export const SCENE_SUFFIXES = [".scene.usda", ".scene.json"];

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function linkIndex(assets: Named[], scenes: { name: string; to: string }[]): LinkIndex {
  const byName = new Map<string, string[]>();
  for (const a of assets) {
    const n = baseName(a.path);
    byName.set(n, [...(byName.get(n) ?? []), a.to]);
  }
  return { byPath: new Map(assets.map((a) => [a.path, a.to])), paths: assets, byName, scenes: new Map(scenes.map((s) => [s.name, s.to])) };
}

/**
 * Where a path or file name in a message goes, or null when it names nothing
 * here, or more than one thing. A scene's file ("office.scene.usda" or .scene.json, in any
 * folder) goes to the scene of that name.
 */
export function resolveName(token: string, index: LinkIndex): string | null {
  const path = token.replace(/^\.\//, "");
  const suffix = SCENE_SUFFIXES.find((x) => path.endsWith(x));
  if (suffix) return index.scenes.get(baseName(path).slice(0, -suffix.length)) ?? null;
  const exact = index.byPath.get(path);
  if (exact) return exact;
  if (path.includes("/")) {
    // the end of a path: "floor-2/desk.glb" for "models/floor-2/desk.glb"
    const ends = index.paths.filter((a) => a.path.endsWith(`/${path}`));
    return ends.length === 1 ? ends[0].to : null;
  }
  const named = index.byName.get(path);
  return named?.length === 1 ? named[0] : null;
}

/**
 * Something shaped like a file: a name with an extension, maybe in folders.
 * Not the end of a URL or of a geumul: link (nothing straight after a `/`,
 * `:` or `@`), and not counting a full stop that ends the sentence.
 */
const FILE_IN_TEXT = /(?<![\w./:@-])(?:\.\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[A-Za-z0-9]+(?![\w/-])/g;

export type Piece = string | { text: string; to: string };

/** The text in pieces: plain runs, and the names that link. */
export function linkPieces(text: string, index: LinkIndex | null): Piece[] {
  if (!index) return [text];
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(FILE_IN_TEXT)) {
    const to = resolveName(m[0], index);
    if (!to) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ text: m[0], to });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
