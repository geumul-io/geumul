// Paths into a scene file, as an error, a log line or `geumul set` names them:
// `lights.key.intensity`, `objects.seat.at.1`, or `objects["key light"].at`
// for a name that isn't a plain identifier.

export type Path = (string | number)[];

const PLAIN = /^[A-Za-z_$][\w$-]*$/;

export function formatPath(path: Path): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += out ? `.${seg}` : String(seg);
    else if (PLAIN.test(seg)) out += out ? `.${seg}` : seg;
    else out += `[${JSON.stringify(seg)}]`;
  }
  return out;
}

/** The inverse of formatPath. Throws on a malformed path. */
export function parsePath(text: string): Path {
  const path: Path = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "[") {
      const end = findQuoteEnd(text, i + 1);
      if (end < 0 || text[end + 1] !== "]") throw new Error(`can't read the path "${text}"`);
      path.push(JSON.parse(text.slice(i + 1, end + 1)) as string);
      i = end + 2;
      if (text[i] === ".") i++;
      continue;
    }
    let j = i;
    while (j < text.length && text[j] !== "." && text[j] !== "[") j++;
    const seg = text.slice(i, j);
    if (!seg) throw new Error(`can't read the path "${text}"`);
    path.push(/^\d+$/.test(seg) ? Number(seg) : seg);
    i = text[j] === "." ? j + 1 : j;
  }
  if (!path.length) throw new Error("the path is empty");
  return path;
}

function findQuoteEnd(text: string, start: number): number {
  if (text[start] !== '"') return -1;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i;
  }
  return -1;
}

export function getAt(root: unknown, path: Path): unknown {
  let node = root;
  for (const seg of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[seg];
  }
  return node;
}

/** A copy of `root` with `value` at `path`, making objects on the way as needed. */
export function setAt<T>(root: T, path: Path, value: unknown): T {
  if (!path.length) return value as T;
  const [head, ...rest] = path;
  const base = (root !== null && typeof root === "object" ? root : typeof head === "number" ? [] : {}) as Record<string | number, unknown>;
  const copy = (Array.isArray(base) ? [...base] : { ...base }) as Record<string | number, unknown>;
  copy[head] = setAt(base[head], rest, value);
  return copy as T;
}
