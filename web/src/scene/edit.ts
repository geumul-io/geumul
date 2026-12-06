// The writer for scene files, as the mock uses it; `geumul set` has the same
// one in Python (geumul-cli's scene/edit.py, held to the same cases). An
// edit changes only the text of the value it names, so comments, key order and
// formatting everywhere else stay as they were. A value that isn't in the file
// yet is inserted, indented as the file is.

import { applyEdits, findNodeAtLocation, modify, parseTree, type FormattingOptions } from "jsonc-parser";
import { formatPath, getAt, parsePath, type Path } from "./paths.ts";

export interface Edit {
  path: Path;
  value: unknown;
  /** Take the key out of the file instead (the studio's undo of a value that wasn't written before). */
  remove?: boolean;
}

/** The text with every edit applied, in order. Throws if the text isn't JSON. */
export function applySceneEdits(text: string, edits: Edit[]): string {
  let out = text;
  for (const edit of edits) out = applyOne(out, edit);
  return out;
}

function applyOne(text: string, { path, value, remove }: Edit): string {
  const root = parseTree(text);
  if (!root) throw new Error("the scene file isn't JSON");
  const node = findNodeAtLocation(root, path);
  if (remove) return removeKey(text, node, path);
  if (node && isInline(value)) {
    return text.slice(0, node.offset) + inline(value) + text.slice(node.offset + node.length);
  }
  // A new key goes in by hand, so nothing else in the object moves: modify()
  // re-flows the whole parent object. On one line, it joins that line; over
  // many, it gets a line of its own, indented like its neighbours, and keeps
  // a comment at the end of the line before it where it was.
  const parent = path.length > 1 ? findNodeAtLocation(root, path.slice(0, -1)) : undefined;
  const key = path[path.length - 1];
  const written = node ? undefined : oneLine(value);
  if (!node && parent?.type === "object" && typeof key === "string" && written) {
    const own = text.slice(parent.offset, parent.offset + parent.length);
    const member = `${JSON.stringify(key)}: ${written}`;
    const last = parent.children?.[parent.children.length - 1];
    if (!own.includes("\n")) {
      const close = parent.offset + parent.length - 1; // the "}"
      if (last) {
        const end = last.offset + last.length;
        return text.slice(0, end) + `, ${member}` + text.slice(end);
      }
      return text.slice(0, parent.offset) + `{ ${member} }` + text.slice(close + 1);
    }
    if (last) {
      const end = last.offset + last.length;
      const lineStart = text.lastIndexOf("\n", last.offset) + 1;
      const indent = text.slice(lineStart, last.offset);
      const lineEnd = text.indexOf("\n", end);
      // The rest of that line, without a CR (a "." doesn't match one).
      const cr = lineEnd > 0 && text[lineEnd - 1] === "\r";
      const rest = lineEnd < 0 ? "" : text.slice(end, cr ? lineEnd - 1 : lineEnd);
      if (/^\s*$/.test(indent) && lineEnd >= 0 && /^\s*(\/\/.*)?$/.test(rest)) {
        const nl = cr ? "\r\n" : "\n";
        const lineBreak = cr ? lineEnd - 1 : lineEnd;
        return text.slice(0, end) + "," + rest + nl + indent + member + text.slice(lineBreak);
      }
    }
  }
  // modify() makes missing objects on the way, but it can't make a list: an
  // index into something that isn't there is a mistake, not a request.
  for (let i = 1; i < path.length; i++) {
    const parent = path.slice(0, i);
    if (typeof path[i] === "number" && !findNodeAtLocation(root, parent)) {
      throw new Error(`there's no ${formatPath(parent)} in the file to put ${formatPath(path)} in`);
    }
  }
  return applyEdits(text, modify(text, path, value, { formattingOptions: formatting(text) }));
}

/** Short values are written on one line: a scalar, or a list of scalars. */
function isInline(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  return Array.isArray(value) && value.every((v) => v === null || typeof v !== "object");
}

/** The value on one line, as a person would write it, or undefined if that's too long to read. */
function oneLine(value: unknown): string | undefined {
  const write = (v: unknown): string =>
    Array.isArray(v)
      ? `[${v.map(write).join(", ")}]`
      : v !== null && typeof v === "object"
        ? Object.keys(v).length
          ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${write(x)}`).join(", ")} }`
          : "{}"
        : JSON.stringify(v);
  const out = write(value);
  return out.length <= 100 ? out : undefined;
}

function inline(value: unknown): string {
  return Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(", ")}]` : JSON.stringify(value);
}

function formatting(text: string): FormattingOptions {
  const indented = /^([ \t]+)\S/m.exec(text);
  const indent = indented?.[1] ?? "  ";
  return indent.startsWith("\t")
    ? { insertSpaces: false, tabSize: 1, eol: eol(text) }
    : { insertSpaces: true, tabSize: indent.length, eol: eol(text) };
}

const eol = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/**
 * Reads `path=value` as `geumul set` takes it. The value is JSON when it parses
 * as JSON (`0.2`, `true`, `[0, 1, 0]`, `"text"`), and a plain string otherwise
 * (`#fff4e8`, `44cm`), so most values need no quoting in a shell.
 */
export function parseAssignment(arg: string): Edit {
  const eq = arg.indexOf("=");
  if (eq <= 0) throw new Error(`"${arg}" should be path=value, such as materials.wire.roughness=0.2`);
  const path = parsePath(arg.slice(0, eq));
  const text = arg.slice(eq + 1);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = text;
  }
  return { path, value };
}

/** What `path` holds in a parsed file, for "from" in the change log. */
export const valueAt = getAt;

/**
 * The text without the key `path` names, cut out by hand so nothing else moves:
 * with the comma and space before it, or, for the first key, up to the next
 * one; an object left empty is `{}`. Not there already: the text as it is.
 */
function removeKey(text: string, node: ReturnType<typeof findNodeAtLocation>, path: Path): string {
  if (!node) return text;
  const property = node.parent;
  const object = property?.parent;
  if (property?.type !== "property" || object?.type !== "object" || !object.children) {
    throw new Error(`${formatPath(path)} isn't a key of an object, so it can't be taken out`);
  }
  const kids = object.children;
  const i = kids.indexOf(property);
  if (i > 0) {
    const prev = kids[i - 1];
    return text.slice(0, prev.offset + prev.length) + text.slice(property.offset + property.length);
  }
  if (kids.length > 1) return text.slice(0, property.offset) + text.slice(kids[1].offset);
  return text.slice(0, object.offset) + "{}" + text.slice(object.offset + object.length);
}
