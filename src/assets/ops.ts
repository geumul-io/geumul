// The asset writes, by name, as the server's POST /api/projects/:slug/assets/<op>
// takes them and as a CLI with no server to be had runs them itself. Either
// way the store does the work under the assets lock.

import type { AssetStore } from "./store.ts";

/** A body that's missing something (400 from the API, a usage error to the CLI). */
export class BadOp extends Error {}

export const OPS = ["add", "restore", "tag", "untag", "mv", "rm", "gc"] as const;
export type OpName = (typeof OPS)[number];

/** Runs one write. `ids` are the assets it changed, for the live push. */
export async function perform(store: AssetStore, op: string, b: Record<string, unknown>, by: string): Promise<{ result: unknown; ids: string[] }> {
  const str = (k: string) => (typeof b[k] === "string" && b[k] !== "" ? (b[k] as string) : undefined);
  const strs = (k: string) => (Array.isArray(b[k]) && (b[k] as unknown[]).every((x) => typeof x === "string") ? (b[k] as string[]) : undefined);
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined || (Array.isArray(v) && !v.length)) throw new BadOp(`send ${what}`);
    return v;
  };
  switch (op) {
    case "add": {
      const out = await store.add(need(strs("files"), "{ files: [absolute paths] }"), { by, note: str("note"), tags: strs("tags") ?? [] });
      return { result: { assets: out }, ids: out.filter((a) => a.result !== "same" || a.tagged.length).map((a) => a.id) };
    }
    case "restore": {
      const out = await store.restore(need(str("asset"), "{ asset, v }"), need(str("v"), "{ asset, v }"), { by, note: str("note"), force: b.force === true });
      return { result: out, ids: [out.id] };
    }
    case "tag":
    case "untag": {
      const out = await store.tag(need(str("asset"), "{ asset, tags }"), need(strs("tags"), "{ asset, tags }"), by, op === "untag");
      return { result: out, ids: out.changed.length ? [out.id] : [] };
    }
    case "mv": {
      const out = await store.move(need(str("asset"), "{ asset, to }"), need(str("to"), "{ asset, to }"), by);
      return { result: out, ids: [out.id] };
    }
    case "rm": {
      const out = await store.remove(need(str("asset"), "{ asset }"), { by, keep: b.keep === true, force: b.force === true });
      return { result: out, ids: [out.id] };
    }
    case "gc":
      return { result: await store.gc({ dryRun: b.dryRun === true }), ids: [] };
    default:
      throw new BadOp(`no asset operation "${op}"`);
  }
}
