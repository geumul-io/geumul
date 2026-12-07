// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/people.ts: mentionRank, as it is. The rest
// (people's names) is Mycelium's: a room member here is a handle.

/**
 * How well someone matches what was typed after `@`, lower is better, or null
 * for no match. Tries the handle and the name: a handle that starts with it,
 * then any word of the name that does, then either containing it, then its
 * letters in order ("jv" finds Julia Valenti). So `@jul` finds Julia whether
 * her handle is `julia` or `julia@example.com`.
 */
export function mentionRank(query: string, handle: string, name?: string): number | null {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  if (!q) return 0;
  const h = handle.toLowerCase();
  const n = (name ?? "").toLowerCase();
  if (h.startsWith(q)) return 0;
  if (n && n.split(/\s+/).some(w => w.startsWith(q))) return 1;
  if (h.includes(q) || n.includes(q)) return 2;
  const inOrder = (s: string) => {
    let i = 0;
    for (const c of s) if (c === q[i]) i += 1;
    return i === q.length;
  };
  if (inOrder(h) || (n && inOrder(n))) return 3;
  return null;
}
