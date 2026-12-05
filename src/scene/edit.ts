// The one writer for scene files, used by the studio and by `geumul set`. An
// edit changes only the text of the value it names, so comments, key order and
// formatting everywhere else stay as they were. A value that isn't in the file
// yet is inserted, indented as the file is.

import { applyEdits, findNodeAtLocation, modify, parseTree, type FormattingOptions } from "jsonc-parser";
import { formatPath, getAt, parsePath, type Path } from "./paths.ts";

export interface Edit {
  path: Path;
  value: unknown;
}

/** The text with every edit applied, in order. Throws if the text isn't JSON. */
export function applySceneEdits(text: string, edits: Edit[]): string {
  let out = text;
  for (const edit of edits) out = applyOne(out, edit);
  return out;
}

function applyOne(text: string, { path, value }: Edit): string {
  const root = parseTree(text);
  if (!root) throw new Error("the scene file isn't JSON");
  const node = findNodeAtLocation(root, path);
  if (node && isInline(value)) {
    return text.slice(0, node.offset) + inline(value) + text.slice(node.offset + node.length);
  }
  // A new key in an object written on one line goes on that line. modify()
  // would re-flow the whole object over many lines.
  const parent = path.length > 1 ? findNodeAtLocation(root, path.slice(0, -1)) : undefined;
  const key = path[path.length - 1];
  if (!node && parent?.type === "object" && typeof key === "string" && isInline(value)) {
    const own = text.slice(parent.offset, parent.offset + parent.length);
    if (!own.includes("\n")) {
      const close = parent.offset + parent.length - 1; // the "}"
      const member = `${JSON.stringify(key)}: ${inline(value)}`;
      if (parent.children?.length) {
        const last = parent.children[parent.children.length - 1];
        const end = last.offset + last.length;
        return text.slice(0, end) + `, ${member}` + text.slice(end);
      }
      return text.slice(0, parent.offset) + `{ ${member} }` + text.slice(close + 1);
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
