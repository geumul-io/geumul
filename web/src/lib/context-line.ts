// What a message from the app says it's about, read back: the reference, and
// the line under the person's text. geumul-cli/src/geumul/context_line.py
// writes it; schema/context-line.json holds both to the same cases, and
// docs/mycelium-wakes.md says why it's text.
//
//   geumul:furniture-studio/7k2p9qxm@3fa9c1d2   a model, one version of it, by its hash
//   geumul:furniture-studio/scene/kitchen       a scene
//   geumul:7k2p9qxm, geumul:scene/kitchen       the same, from before the project was named
//
// A version is its hash; v1, v2, v3 are labels counted by time. Older links
// name a version by its label (@v3), which still reads as the 3rd by time.
//
// A reader takes the parts it knows and keeps the rest in `other`, so a line
// from a newer geumul still reads.

const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const BODY = "[0-9a-hjkmnp-tv-z]{8}";
const SCENE = "[A-Za-z0-9][A-Za-z0-9_-]*";
/** How much of a version's hash a link carries. */
const PIN = 8;
const VERSION = `@(?:v(\\d+)|([0-9a-f]{${PIN},64}))`;
const TOKEN = new RegExp(`^geumul:(?:scene/(${SCENE})|(?:(${SLUG})/)?(?:(${BODY})|scene/(${SCENE})))(?:${VERSION})?$`);
/** Any reference, in text: the shape the server accepts, found anywhere. */
export const TOKEN_IN_TEXT = new RegExp(`geumul:(?:(?:${SLUG})/)?(?:${BODY}|scene/${SCENE})(?:@(?:v\\d+|[0-9a-f]{${PIN},64}))?`, "g");

export interface Ref {
  /** Null in the older forms. */
  project: string | null;
  /** "a_7k2p9qxm". */
  asset: string | null;
  scene: string | null;
  /** A version by its label, as older links name it. */
  v: number | null;
  /** A version by the start of its hash, as links name it now. */
  sha: string | null;
}

export function parseRef(text: string): Ref | null {
  const m = TOKEN.exec(text.trim());
  if (!m) return null;
  return { project: m[2] ?? null, asset: m[3] ? `a_${m[3]}` : null, scene: m[1] ?? m[4] ?? null, v: m[5] ? Number(m[5]) : null, sha: m[6] ?? null };
}

/** A reference to a model (`asset`, "a_…") or a scene in a project, and to one version of a model by its hash (`sha`); the older form with no project. */
export function refOf(project: string | null, what: { asset: string } | { scene: string }, sha?: string): string {
  const it = "asset" in what ? what.asset.replace(/^a_/, "") : `scene/${what.scene}`;
  return `geumul:${project ? `${project}/` : ""}${it}${sha ? `@${sha.slice(0, PIN)}` : ""}`;
}

/** The same thing, whatever the version and whether the project is named: what two references share when they're about one thing. */
export function sameThing(ref: string): string | null {
  const r = parseRef(ref);
  return r && refOf(null, r.asset ? { asset: r.asset } : { scene: r.scene! });
}

export interface Pin {
  label: string;
  point?: (number | null)[];
}

/** The line, read. Each part is there only when the line has it. */
export interface ContextRead {
  ref: Ref;
  change?: number;
  selection?: string[];
  pins?: Pin[];
  clip?: { name: string; time: number | null };
  /** A scene's shot, and the time in it. */
  shot?: { name: string; time: number | null };
  camera?: { position: (number | null)[]; target: (number | null)[]; fov: number | null };
  point?: (number | null)[];
  /** The parts this reader doesn't know, as written. */
  other: string[];
}

const num = (s: string): number | null => (s === "?" ? null : Number.isFinite(Number(s)) ? Number(s) : null);
const vec = (s: string) => s.split(",").map(num);
const VEC = "([-\\d.?e]+(?:,[-\\d.?e]+)*|\\?)";
const MARK = "(?:[\\u2460-\\u2473]|\\(\\d+\\))";
const markIndex = (m: string) => (m.startsWith("(") ? Number(m.slice(1, -1)) - 1 : m.charCodeAt(0) - 0x2460);

/** The line under a message's text (from "↳ "), read; null when it isn't one. */
export function readContextLine(line: string): ContextRead | null {
  return readParts(line.replace(/^↳ /, "").split(" · "));
}

function readParts(parts: string[]): ContextRead | null {
  const ref = parseRef(parts[0] ?? "");
  if (!ref) return null;
  const out: ContextRead = { ref, other: [] };
  let m: RegExpExecArray | null;
  for (const part of parts.slice(1)) {
    if ((m = /^change (\d+)$/.exec(part))) out.change = Number(m[1]);
    else if ((m = /^selected: (.+)$/.exec(part))) out.selection = m[1].split(", ");
    else if ((m = /^pins: (.+)$/.exec(part)))
      out.pins = m[1].split(", ").map((p) => ({ label: p.replace(new RegExp(`^${MARK} `), "") }));
    else if ((m = /^clip (.+) at (\S+) s$/.exec(part))) out.clip = { name: m[1], time: num(m[2]) };
    else if ((m = /^shot (.+) at (\S+) s$/.exec(part))) out.shot = { name: m[1], time: num(m[2]) };
    else if ((m = new RegExp(`^view from ${VEC} to ${VEC} at (\\S+)°$`).exec(part)))
      out.camera = { position: vec(m[1]), target: vec(m[2]), fov: num(m[3]) };
    else if ((m = new RegExp(`^point ${VEC}$`).exec(part))) out.point = vec(m[1]);
    else if ((m = /^pinned (.+)$/.exec(part)) && out.pins) {
      for (const [, mark, at] of m[1].matchAll(new RegExp(`(${MARK}) ${VEC}`, "g"))) {
        const pin = out.pins[markIndex(mark)];
        if (pin) pin.point = vec(at);
      }
    } else out.other.push(part);
  }
  return out;
}

/**
 * The line under the ↳ line, the same in every message, for the agents a message wakes
 * (context_line.py HELPERS; schema/context-line.json "helpers"). Readers pass it by.
 */
export const HELPERS = "(agents: run geumul ref or geumul render on the line above)";

/** A message's text as people read it: without the line for agents. */
export function forPeople(text: string): string {
  return text
    .split("\n")
    .filter((l) => l.trim() !== HELPERS)
    .join("\n");
}

// ── Mycelium's context block (mycelium#1765) ──────────────────────────────────
// From Mycelium's mycelium-frontend/src/lib/message-context.ts (Apache-2.0), as is:
// the app now sends what was on screen as this block, one `key: value` a line
// (context_line.py context_block). schema/context-line.json's `mycelium` cases are
// Mycelium's own, so both sides split a message the same way.

export const CONTEXT_FENCE = "mycelium-context";
/** The keys Mycelium reads. Every other key is the tool's own. */
export const RESERVED = ["ref", "label", "url", "agents"] as const;
/** The block's hint for agents (context_line.py AGENTS; schema/context-line.json "agents"). */
export const AGENTS = "run geumul ref on this ref, or on this message's id, to open the same view";

export interface MessageContext {
  ref: string;
  scheme: string;
  id: string;
  /** The place's name: the tool's `label`, or the last part of the id. */
  label: string;
  /** The place's address, http or https only. */
  url: string | null;
  /** A hint for agents, shown to people only in the raw block. */
  agents: string | null;
  /** The tool's own keys, in the order written. */
  fields: { key: string; value: string }[];
}

export interface SplitMessage {
  /** The text people read, the block taken out. */
  prose: string;
  /** The block as it was written, fences included. */
  block: string | null;
  context: MessageContext | null;
}

const OPEN = /^(`{3,}|~{3,})(.*)$/;
const ROW = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/;
const SCHEME_ID = /^([A-Za-z][\w-]*):(\S+)$/;
const WEB = /^https?:\/\/\S+$/i;

/** The block's context, or null when it has no `ref` that's a `scheme:id`. */
export function parseContext(body: string): MessageContext | null {
  const values: Record<string, string> = {};
  const fields: { key: string; value: string }[] = [];
  for (const raw of body.split("\n")) {
    const m = ROW.exec(raw.trim());
    if (!m || !m[2].trim()) continue;
    const key = m[1];
    const value = m[2].trim();
    const lower = key.toLowerCase();
    if ((RESERVED as readonly string[]).includes(lower)) values[lower] ??= value;
    else fields.push({ key, value });
  }
  const ref = values.ref;
  const r = ref ? SCHEME_ID.exec(ref) : null;
  if (!ref || !r) return null;
  const id = r[2];
  const last = id.split("/").filter(Boolean);
  return {
    ref,
    scheme: r[1],
    id,
    label: values.label ?? last.at(-1) ?? id,
    url: values.url && WEB.test(values.url) ? values.url : null,
    agents: values.agents ?? null,
    fields,
  };
}

/** `text` with its first top-level context block taken out. A block quoted
 *  inside another fence is code, and one without a valid `ref` isn't context:
 *  either way the text comes back as it was. */
export function splitContext(text: string): SplitMessage {
  const lines = text.split("\n");
  let outer: { tick: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = OPEN.exec(lines[i]);
    if (!m) continue;
    const mark = m[1];
    const info = m[2].trim();
    if (outer) {
      if (mark[0] === outer.tick && mark.length >= outer.len && !info) outer = null;
      continue;
    }
    if (info !== CONTEXT_FENCE) {
      outer = { tick: mark[0], len: mark.length };
      continue;
    }
    // A context fence at the top level: read to its close.
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const c = OPEN.exec(lines[j]);
      if (c && c[1][0] === mark[0] && c[1].length >= mark.length && !c[2].trim()) {
        end = j;
        break;
      }
    }
    if (end < 0) break;
    const context = parseContext(lines.slice(i + 1, end).join("\n"));
    if (!context) break;
    const prose = [...lines.slice(0, i), ...lines.slice(end + 1)]
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return { prose, block: lines.slice(i, end + 1).join("\n"), context };
  }
  return { prose: text, block: null, context: null };
}

/** The block's keys geumul writes, each one of the line's parts; these two read "key: value" there. */
const PARTS = ["change", "selected", "pins", "clip", "shot", "view", "point", "pinned"];
const COLON = ["selected", "pins"];

/** A block, read as the line reads: null when its ref isn't geumul's. */
export function readBlock(context: MessageContext): ContextRead | null {
  if (context.scheme !== "geumul") return null;
  const parts = context.fields.map(({ key, value }) => {
    const k = key.toLowerCase();
    return PARTS.includes(k) ? `${k}${COLON.includes(k) ? ":" : ""} ${value}` : `${key}: ${value}`;
  });
  return readParts([context.ref, ...parts]);
}

/** What a message's text is about: its context block, read, or its context line
 *  (from before the block); null when it has neither. */
export function contextOf(text: string): ContextRead | null {
  const { context } = splitContext(text);
  const fromBlock = context ? readBlock(context) : null;
  if (fromBlock) return fromBlock;
  const line = text.split("\n").find((l) => l.startsWith("↳ geumul:"));
  return line ? readContextLine(line) : null;
}
