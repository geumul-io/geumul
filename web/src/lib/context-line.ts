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
  const parts = line.replace(/^↳ /, "").split(" · ");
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

/** The context line in a message's text, read; null when it has none. */
export function contextOf(text: string): ContextRead | null {
  const line = text.split("\n").find((l) => l.startsWith("↳ geumul:"));
  return line ? readContextLine(line) : null;
}
