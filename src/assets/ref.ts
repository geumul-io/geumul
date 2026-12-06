// Naming an asset. An id is fixed-length and opaque: "a_" and 8 lowercase
// Crockford base32 characters (no i, l, o or u), 40 random bits, never made
// from a file name. Being one length, no id is a prefix of another, so a
// token found in text never matches the wrong asset.
//
// The token Mycelium messages carry is geumul:<8 chars>, or with a version,
// geumul:<8 chars>@v3. Anywhere a command names an asset, the id, a token or
// the file's path will do.

import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";
const BODY = "[0-9a-hjkmnp-tv-z]{8}";

export const ID = new RegExp(`^a_${BODY}$`);
/** For route patterns: an id, captured. */
export const ID_SOURCE = `a_${BODY}`;
const REF = new RegExp(`^(?:geumul:|a_)(${BODY})(?:@v(\\d+))?$`);

/** A new id, not one `taken` already has. */
export function newId(taken: (id: string) => boolean = () => false): string {
  for (;;) {
    // 40 bits make 8 characters of 5 bits each.
    let n = BigInt("0x" + randomBytes(5).toString("hex"));
    let body = "";
    for (let i = 0; i < 8; i++) {
      body = CROCKFORD[Number(n & 31n)] + body;
      n >>= 5n;
    }
    const id = `a_${body}`;
    if (!taken(id)) return id;
  }
}

/** An id or a token, as the id and the version it names (if any); null for anything else, such as a path. */
export function parseRef(text: string): { id: string; v?: number } | null {
  const m = REF.exec(text.trim());
  if (!m) return null;
  return { id: `a_${m[1]}`, ...(m[2] ? { v: Number(m[2]) } : {}) };
}

/** The token for an asset, or one version of it. */
export function tokenOf(id: string, v?: number): string {
  return `geumul:${id.slice(2)}${v === undefined ? "" : `@v${v}`}`;
}
