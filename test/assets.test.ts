// Assets and versions: the log, the objects, and the order they're written in.

import { execFile, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { AssetLog, eventLine, logPath, type AssetEvent } from "../src/assets/log.ts";
import { hasObject, listObjects, objectPath, storeObject } from "../src/assets/objects.ts";
import { AssetStore } from "../src/assets/store.ts";
import { newId, parseRef, tokenOf } from "../src/assets/ref.ts";
import { assetsLock } from "../src/lock.ts";

const run = promisify(execFile);
const STORE_TS = fileURLToPath(new URL("../src/assets/store.ts", import.meta.url));
const LOGO = fileURLToPath(new URL("../assets/logo/geumul-logo.glb", import.meta.url));
const BY = "agent:tester";

function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-assets-"));
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(root, "models"));
  return root;
}

function file(root: string, rel: string, text: string): string {
  const abs = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  return abs;
}

/** Sets a file's mtime well in the past, out of the racy window. */
function settle(abs: string) {
  const t = new Date(Date.now() - 60_000);
  utimesSync(abs, t, t);
}

const lines = (root: string) =>
  readFileSync(logPath(root), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as AssetEvent);

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

/** Every hash a line names has its object: the rule a crash must never break. */
function everyLineHasItsObject(root: string) {
  if (!existsSync(logPath(root))) return;
  for (const e of lines(root)) if (e.hash) expect(hasObject(root, e.hash), `${e.op} ${e.id} v${e.v}`).toBe(true);
}

describe("adding", () => {
  it("stores each file by hash under a two-letter folder, and logs an add with who and when", async () => {
    const root = project();
    const store = new AssetStore(root);
    const [a] = await store.add([file(root, "models/chair.glb", "chair v1")], { by: BY, note: "first cut", tags: ["hero"] });
    expect(a).toMatchObject({ path: "models/chair.glb", v: 1, result: "added", tagged: ["hero"] });
    expect(a.id).toMatch(/^a_[0-9a-hjkmnp-tv-z]{8}$/);
    expect(objectPath(root, a.hash)).toBe(path.join(root, ".geumul", "objects", a.hash.slice(0, 2), a.hash));
    expect(readFileSync(objectPath(root, a.hash), "utf8")).toBe("chair v1");
    const [add, tag] = lines(root);
    expect(add).toEqual({ id: a.id, op: "add", at: expect.any(String), by: BY, path: "models/chair.glb", v: 1, hash: a.hash, size: 8, note: "first cut" });
    expect(tag).toMatchObject({ id: a.id, op: "tag", tag: "hero", by: BY });
    // Lines are small: no bytes in them, keys sorted.
    expect(readFileSync(logPath(root), "utf8").split("\n")[0]).toBe(eventLine(add).trimEnd());
    // git keeps the history, not the bytes.
    expect(readFileSync(path.join(root, ".geumul", ".gitignore"), "utf8")).toMatch(/^objects\/$/m);
  });

  it("records a changed file as a new version, the same bytes as nothing, and a removed path added again as the same asset", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "v1");
    const [a] = await store.add([chair], { by: BY });
    expect((await store.add([chair], { by: BY }))[0]).toMatchObject({ id: a.id, v: 1, result: "same" });
    writeFileSync(chair, "v2");
    expect((await store.add([chair], { by: BY }))[0]).toMatchObject({ id: a.id, v: 2, result: "version" });
    await store.remove(a.id, { by: BY });
    expect(existsSync(chair)).toBe(true); // the file stays: rm stops tracking it
    expect(store.log.list()).toEqual([]);
    await expect(store.tag(a.id, ["late"], BY)).rejects.toThrow(`models/chair.glb (${a.id}) was removed; \`geumul add\` its file to bring it back`);
    expect(store.versions(a.id).versions).toHaveLength(2); // its history is still there to read
    expect((await store.add([chair], { by: BY }))[0]).toMatchObject({ id: a.id, v: 3, result: "readded" });
    expect(store.versions(a.id).versions.map((v) => v.v)).toEqual([1, 2, 3]);
  });

  it("refuses files outside the project, and geumul's and git's own", async () => {
    const root = project();
    const store = new AssetStore(root);
    const outside = path.join(mkdtempSync(path.join(tmpdir(), "elsewhere-")), "x.glb");
    writeFileSync(outside, "x");
    await expect(store.add([outside], { by: BY })).rejects.toThrow(/outside the project/);
    await expect(store.add([file(root, ".geumul/thing", "x")], { by: BY })).rejects.toThrow(/geumul's or git's own/);
    expect(existsSync(logPath(root))).toBe(false);
  });

  it("adds 500 files with one append to the log", async () => {
    const root = project();
    const files = Array.from({ length: 500 }, (_, i) => file(root, `models/batch/part-${String(i).padStart(3, "0")}.glb`, `part ${i}`));
    const store = new AssetStore(root);
    const t0 = performance.now();
    const added = await store.add(files, { by: BY, tags: ["batch"] });
    const ms = performance.now() - t0;
    expect(added).toHaveLength(500);
    expect(store.log.appends).toBe(1);
    expect(lines(root)).toHaveLength(1000); // an add and a tag each
    expect(listObjects(root)).toHaveLength(500);
    expect(store.log.list()).toHaveLength(500);
    console.log(`[assets] batch add of 500 files: ${Math.round(ms)}ms`);
  });
});

describe("crashes", () => {
  it("leave objects no line names, which gc sweeps, and never a line naming missing bytes", async () => {
    const root = project();
    const store = new AssetStore(root);
    const [kept] = await store.add([file(root, "models/kept.glb", "kept")], { by: BY });
    // A crash after the object was written and before its line: just an object.
    const orphan = await storeObject(root, file(root, "models/orphan.glb", "orphan"));
    expect(hasObject(root, orphan.hash)).toBe(true);
    expect(new AssetStore(root).log.list().map((a) => a.path)).toEqual(["models/kept.glb"]);
    // A .part left by a crash mid-copy, an hour old.
    const part = path.join(root, ".geumul", "objects", ".deadbeef.part");
    writeFileSync(part, "half");
    utimesSync(part, new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000));

    expect(await store.gc({ dryRun: true })).toEqual({ removed: [orphan.hash], bytes: 6, parts: 1 });
    expect(hasObject(root, orphan.hash)).toBe(true);
    expect(await store.gc()).toEqual({ removed: [orphan.hash], bytes: 6, parts: 1 });
    expect(hasObject(root, orphan.hash)).toBe(false);
    expect(existsSync(part)).toBe(false);
    expect(hasObject(root, kept.hash)).toBe(true);
  });

  it("a batch that fails part way writes no lines at all", async () => {
    if (process.getuid?.() === 0) return; // root reads anything
    const root = project();
    const store = new AssetStore(root);
    const ok = file(root, "models/a.glb", "a");
    const locked = file(root, "models/b.glb", "b");
    chmodSync(locked, 0o000);
    try {
      await expect(store.add([ok, locked], { by: BY })).rejects.toThrow(/EACCES/);
    } finally {
      chmodSync(locked, 0o644);
    }
    expect(existsSync(logPath(root)) ? lines(root) : []).toEqual([]);
    expect(existsSync(assetsLock(root))).toBe(false);
  });

  it("killed at any moment of a 300-file add, every line still has its object", async () => {
    const root = project();
    const files = Array.from({ length: 300 }, (_, i) => file(root, `models/k/${i}.bin`, `bytes of ${i} `.repeat(2000)));
    const script = `
      import { AssetStore } from ${JSON.stringify(STORE_TS)};
      const files = JSON.parse(process.argv[1]);
      const store = new AssetStore(${JSON.stringify(root)});
      for (let round = 0; ; round++) {
        for (const f of files) (await import("node:fs")).appendFileSync(f, String(round));
        await store.add(files, { by: "agent:crasher" });
      }
    `;
    for (const after of [150, 400, 900, 1600]) {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(files)], { stdio: "ignore" });
      await new Promise((r) => setTimeout(r, after));
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
      everyLineHasItsObject(root);
      // The dead writer's lock is stale and taken over.
      await new AssetStore(root).gc();
      everyLineHasItsObject(root);
    }
    const log = new AssetLog(root);
    log.refresh();
    expect(log.skipped).toBe(0);
  }, 60_000);
});

describe("reading the log back", () => {
  it("folds it, then reads only what was appended since, waiting for a line still being written", async () => {
    const root = project();
    const store = new AssetStore(root);
    const [a] = await store.add([file(root, "models/chair.glb", "v1")], { by: BY });
    const reader = new AssetLog(root);
    expect(reader.refresh()).toBe(true);
    expect(reader.folds).toBe(1);
    expect(reader.refresh()).toBe(false);

    // Someone else appends (another worktree's server, a git pull): half a line, then the rest.
    const line = eventLine({ id: a.id, op: "tag", at: new Date().toISOString(), by: "julia", tag: "outside" });
    appendFileSync(logPath(root), line.slice(0, 20));
    expect(reader.refresh()).toBe(false);
    expect(reader.get(a.id)!.tags).toEqual([]);
    appendFileSync(logPath(root), line.slice(20));
    expect(reader.refresh()).toBe(true);
    expect(reader.get(a.id)!.tags).toEqual(["outside"]);
    expect([...reader.touched!]).toEqual([a.id]);
    expect(reader.folds).toBe(1); // read on, not again

    // A line that won't parse is skipped and counted, and doesn't stop the rest.
    appendFileSync(logPath(root), "{not json\n" + eventLine({ id: a.id, op: "untag", at: new Date().toISOString(), by: "julia", tag: "outside" }));
    expect(reader.refresh()).toBe(true);
    expect(reader.skipped).toBe(1);
    expect(reader.get(a.id)!.tags).toEqual([]);
  });

  it("folds afresh when the file was replaced or rewritten", async () => {
    const root = project();
    const store = new AssetStore(root);
    await store.add([file(root, "models/a.glb", "a"), file(root, "models/b.glb", "b")], { by: BY });
    const reader = new AssetLog(root);
    reader.refresh();
    expect(reader.list()).toHaveLength(2);
    // A checkout puts back an older log: a new file, shorter.
    const text = readFileSync(logPath(root), "utf8");
    const tmp = logPath(root) + ".new";
    writeFileSync(tmp, text.split("\n")[0] + "\n");
    renameSync(tmp, logPath(root));
    expect(reader.refresh()).toBe(true);
    expect(reader.touched).toBeNull();
    expect(reader.list().map((x) => x.path)).toEqual(["models/a.glb"]);
    expect(reader.folds).toBe(2);
  });

  it("reads an asset's versions by seeking to its own lines", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "1");
    const [a] = await store.add([chair, file(root, "models/other.glb", "o")], { by: BY });
    for (const n of [2, 3]) {
      writeFileSync(chair, String(n));
      await store.add([chair, file(root, "models/other.glb", `o${n}`)], { by: BY });
    }
    expect(store.log.events(a.id).map((e) => [e.op, e.v])).toEqual([
      ["add", 1],
      ["version", 2],
      ["version", 3],
    ]);
  });

  it(
    "folds a generated log of 10,000 assets quickly",
    () => {
      const root = project();
      mkdirSync(path.join(root, ".geumul"));
      // Each asset: an add, two versions, a tag, and every tenth a rename: about 42,000 lines.
      const at = new Date().toISOString();
      const chunks: string[] = [];
      for (let i = 0; i < 10_000; i++) {
        const id = newId();
        const p = `models/set-${i % 50}/asset-${i}.glb`;
        const h = (n: number) => (i * 4 + n).toString(16).padStart(64, "0");
        chunks.push(eventLine({ id, op: "add", at, by: "agent:gen", path: p, v: 1, hash: h(1), size: 1000 + i }));
        chunks.push(eventLine({ id, op: "version", at, by: "julia", v: 2, hash: h(2), size: 1100 + i, from: "disk", note: "tweak" }));
        chunks.push(eventLine({ id, op: "version", at, by: "julia", v: 3, hash: h(3), size: 1200 + i, from: "disk" }));
        chunks.push(eventLine({ id, op: "tag", at, by: "julia", tag: `set-${i % 7}` }));
        if (i % 10 === 0) chunks.push(eventLine({ id, op: "rename", at, by: "julia", path: p.replace(".glb", "-final.glb"), was: p }));
      }
      writeFileSync(logPath(root), chunks.join(""));
      const mb = statSync(logPath(root)).size / 1e6;
      const times: number[] = [];
      let log!: AssetLog;
      for (let k = 0; k < 3; k++) {
        log = new AssetLog(root);
        const t0 = performance.now();
        log.refresh();
        times.push(performance.now() - t0);
      }
      expect(log.list()).toHaveLength(10_000);
      expect(log.skipped).toBe(0);
      const t1 = performance.now();
      const one = log.versions(log.list()[5_000].id);
      const seekMs = performance.now() - t1;
      expect(one.map((v) => v.v)).toEqual([1, 2, 3]);
      const best = Math.min(...times);
      console.log(`[assets] fold of 10,000 assets (${chunks.length} lines, ${mb.toFixed(1)} MB): ${times.map((t) => Math.round(t)).join(", ")}ms; one asset's versions by seek: ${seekMs.toFixed(2)}ms`);
      expect(best).toBeLessThan(3_000);
    },
    60_000,
  );
});

describe("history", () => {
  it("rename and move keep the asset's id and every version", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "1");
    const [a] = await store.add([chair], { by: BY });
    writeFileSync(chair, "2");
    await store.add([chair], { by: BY });
    expect(await store.move(chair, path.join(root, "models", "armchair.glb"), BY)).toMatchObject({ id: a.id, op: "rename", path: "models/armchair.glb" });
    expect(await store.move(a.id, path.join(root, "models", "old") + path.sep, BY)).toMatchObject({ id: a.id, op: "move", path: "models/old/armchair.glb" });
    expect(readFileSync(path.join(root, "models", "old", "armchair.glb"), "utf8")).toBe("2");
    expect(existsSync(chair)).toBe(false);
    const { asset, versions } = store.versions(path.join(root, "models", "old", "armchair.glb"));
    expect(asset.id).toBe(a.id);
    expect(versions.map((v) => v.v)).toEqual([1, 2]);
    expect(lines(root).filter((e) => e.op === "rename" || e.op === "move")).toEqual([
      expect.objectContaining({ op: "rename", path: "models/armchair.glb", was: "models/chair.glb" }),
      expect.objectContaining({ op: "move", path: "models/old/armchair.glb", was: "models/armchair.glb" }),
    ]);
    // The old path is free: a new file there is a new asset.
    const [b] = await store.add([file(root, "models/chair.glb", "new")], { by: BY });
    expect(b).toMatchObject({ result: "added", v: 1 });
    expect(b.id).not.toBe(a.id);
    // And a fresh fold agrees.
    const fresh = new AssetStore(root);
    expect(fresh.log.get(a.id)!.path).toBe("models/old/armchair.glb");
  });

  it("restore puts the old bytes back and appends a new version; nothing before it changes", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "one");
    const [a] = await store.add([chair], { by: BY });
    writeFileSync(chair, "two");
    await store.add([chair], { by: BY });
    const before = readFileSync(logPath(root), "utf8");
    const out = await store.restore(a.id, "v1", { by: "julia" });
    expect(out).toMatchObject({ id: a.id, v: 3, hash: a.hash });
    expect(readFileSync(chair, "utf8")).toBe("one");
    const after = readFileSync(logPath(root), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(lines(root).at(-1)).toMatchObject({ op: "version", v: 3, hash: a.hash, from: "v1", by: "julia" });
    expect(store.versions(a.id).versions.map((v) => [v.v, v.hash === a.hash])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ]);
  });

  it("restore and rm won't throw away changes on disk no version holds, unless forced", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "one");
    const [a] = await store.add([chair], { by: BY });
    writeFileSync(chair, "unsaved work");
    await expect(store.restore(a.id, "1", { by: BY })).rejects.toThrow(/changes on disk that no version holds/);
    await expect(store.remove(a.id, { by: BY, deleteFile: true })).rejects.toThrow(/changes on disk that no version holds/);
    expect(readFileSync(chair, "utf8")).toBe("unsaved work");
    await store.restore(a.id, "1", { by: BY, force: true });
    expect(readFileSync(chair, "utf8")).toBe("one");
  });

  it("says when a version's bytes aren't on this machine (a fresh clone)", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "one");
    const [a] = await store.add([chair], { by: BY });
    writeFileSync(chair, "two");
    await store.add([chair], { by: BY });
    rmSync(objectPath(root, a.hash));
    expect(store.versions(a.id).versions.map((v) => v.present)).toEqual([false, true]);
    await expect(store.restore(a.id, "1", { by: BY })).rejects.toThrow("models/chair.glb v1: bytes not on this machine");
    const io = capture();
    expect(await main(["versions", "models/chair.glb"], { io, cwd: root })).toBe(0);
    expect(io.stdout[0]).toMatch(/^v1 .* bytes not on this machine$/);
    expect(io.stdout[1]).not.toMatch(/not on this machine/);
    expect(io.stderr[0]).toMatch(/^\[geumul\] versions · \d+ms · models\/chair\.glb · 2 versions · 1 not on this machine$/);
  });
});

describe("files changed on disk", () => {
  it("shows a changed file as changed until it's added, and doesn't version it by itself", async () => {
    const root = project();
    const store = new AssetStore(root);
    const chair = file(root, "models/chair.glb", "one");
    await store.add([chair], { by: BY });
    writeFileSync(chair, "two");
    expect((await store.list())[0]).toMatchObject({ disk: "changed", versions: 1 });
    expect((await store.list())[0].versions).toBe(1);
    await store.add([chair], { by: BY });
    expect((await store.list())[0]).toMatchObject({ disk: "ok", versions: 2 });
    rmSync(chair);
    expect((await store.list())[0].disk).toBe("missing");
  });

  it("re-hashes only files whose stat changed, and never trusts a stat from the racy window", async () => {
    const root = project();
    const chair = file(root, "models/chair.glb", "one");
    settle(chair);
    const store = new AssetStore(root);
    await store.add([chair], { by: BY });
    const fresh = () => new AssetStore(root); // a new process: the cache comes from disk
    let s = fresh();
    await s.list();
    expect(s.disk.hashed).toBe(0); // add remembered the settled file's hash
    // Same size, new bytes, mtime kept: the inode is the same and nothing would tell, so set
    // a new mtime as any writer does.
    writeFileSync(chair, "two");
    settle(chair);
    utimesSync(chair, new Date(), new Date(Date.now() - 30_000));
    s = fresh();
    expect((await s.list())[0].disk).toBe("changed");
    expect(s.disk.hashed).toBe(1);
    s = fresh();
    await s.list();
    expect(s.disk.hashed).toBe(0);
    // A file written just now is hashed every time until it's 2 s old.
    writeFileSync(chair, "one");
    s = fresh();
    expect((await s.list())[0].disk).toBe("ok");
    s = fresh();
    await s.list();
    expect(s.disk.hashed).toBe(1);
    // A different size is a change without reading the file.
    writeFileSync(chair, "a much longer file");
    s = fresh();
    expect((await s.list())[0].disk).toBe("changed");
    expect(s.disk.hashed).toBe(0);
  });
});

describe("the CLI", () => {
  it("adds folders and globs, lists, tags, moves, removes and collects, with one timing line each", async () => {
    const root = project();
    file(root, "models/a.glb", "a");
    file(root, "models/sub/b.glb", "b");
    file(root, "models/.hidden.glb", "h");
    file(root, "textures/wood.png", "png");
    const io = capture();
    expect(await main(["add", "models", "textures/*.png", "--tag", "set1", "--note", "first"], { io, cwd: root })).toBe(0);
    expect(io.stdout.map((l) => l.replace(/^a_\w+ {2}/, ""))).toEqual(["v1  models/a.glb  added", "v1  models/sub/b.glb  added", "v1  textures/wood.png  added"]);
    expect(io.stderr).toEqual([expect.stringMatching(/^\[geumul\] add · \d+ms · 3 added$/)]);

    const ls = capture();
    expect(await main(["assets", "--format", "glb", "--json"], { io: ls, cwd: root })).toBe(0);
    const rows = JSON.parse(ls.stdout[0]).assets;
    expect(rows.map((r: { path: string }) => r.path)).toEqual(["models/a.glb", "models/sub/b.glb"]);
    expect(rows[0]).toMatchObject({ tags: ["set1"], disk: "ok", format: "glb", head: { v: 1, by: BY, note: "first" } });

    const t = capture();
    expect(await main(["tag", "models/a.glb", "hero", "set1"], { io: t, cwd: root })).toBe(0);
    expect(t.stdout).toEqual(["#hero #set1"]);
    expect(t.stderr[0]).toMatch(/· models\/a\.glb · \+hero$/);

    const mv = capture();
    expect(await main(["mv", "models/sub/b.glb", "models/"], { io: mv, cwd: root })).toBe(0);
    expect(mv.stdout).toEqual([path.join(root, "models", "b.glb")]);

    const rm = capture();
    expect(await main(["rm", "textures/wood.png"], { io: rm, cwd: root })).toBe(0);
    expect(existsSync(path.join(root, "textures", "wood.png"))).toBe(true);
    expect(rm.stderr[0]).toMatch(/· textures\/wood\.png · file kept · history kept$/);

    const q = capture();
    expect(await main(["assets", "B.GLB"], { io: q, cwd: root })).toBe(0);
    expect(q.stdout).toEqual([expect.stringMatching(/^a_\w+ {2}v1 {2}models\/b\.glb {2}1 B {2}#set1$/)]);

    const g = capture();
    expect(await main(["gc", "--json"], { io: g, cwd: root })).toBe(0);
    expect(JSON.parse(g.stdout[0])).toEqual({ removed: [], bytes: 0, parts: 0 }); // the removed asset's bytes stay

    const bad = capture();
    expect(await main(["versions", "models/nope.glb"], { io: bad, cwd: root })).toBe(2);
    expect(bad.stderr.at(-1)).toBe("[geumul] error: no asset at models/nope.glb; `geumul assets` lists them");
    expect(await main(["add"], { io: bad, cwd: root })).toBe(2);
    expect(await main(["restore", "models/a.glb"], { io: bad, cwd: root })).toBe(2);
  });

  it("adds only asset files from folders and globs, says what it skipped, and takes them all with --all", async () => {
    const root = project();
    file(root, "assets/arm/arm.glb", "glb");
    file(root, "assets/arm/build.py", "py");
    file(root, "assets/arm/README.md", "md");
    file(root, "assets/arm/make.sh", "sh");
    file(root, "assets/arm/wood.PNG", "png");
    file(root, "assets/arm/turntable.gif", "gif");
    file(root, "assets/arm/scene.gltf", "{}");
    file(root, "assets/arm/scene.bin", "bin");
    file(root, "notes.txt", "txt");
    const io = capture();
    expect(await main(["add", "assets", "*.txt"], { io, cwd: root })).toBe(0);
    expect(io.stdout.map((l) => l.split("  ")[2]).sort()).toEqual(["assets/arm/arm.glb", "assets/arm/scene.bin", "assets/arm/scene.gltf", "assets/arm/turntable.gif", "assets/arm/wood.PNG"]);
    expect(io.stderr[0]).toBe("[geumul] skipped 4 non-asset files; --all to include");

    // a file named outright is always added
    const one = capture();
    expect(await main(["add", "assets/arm/build.py"], { io: one, cwd: root })).toBe(0);
    expect(one.stdout).toEqual([expect.stringMatching(/ {2}v1 {2}assets\/arm\/build\.py {2}added$/)]);
    expect(one.stderr.some((l) => l.includes("skipped"))).toBe(false);

    const all = capture();
    expect(await main(["add", "assets", "--all"], { io: all, cwd: root })).toBe(0);
    expect(all.stdout.filter((l) => l.endsWith("added")).map((l) => l.split("  ")[2]).sort()).toEqual(["assets/arm/README.md", "assets/arm/make.sh"]);
    expect(all.stderr.some((l) => l.includes("skipped"))).toBe(false);

    // a folder with nothing to add says how to add it anyway
    file(root, "scripts/a.py", "a");
    const none = capture();
    expect(await main(["add", "scripts"], { io: none, cwd: root })).toBe(2);
    expect(none.stderr.at(-1)).toBe("[geumul] error: no asset files in scripts; --all adds the others");
  });

  it("rm keeps the file unless --delete, and --delete keeps changes no version holds unless --force", async () => {
    const root = project();
    const a = file(root, "models/a.glb", "a");
    const b = file(root, "models/b.glb", "b");
    const added = capture();
    expect(await main(["add", "models"], { io: added, cwd: root })).toBe(0);
    const bId = added.stdout.find((l) => l.includes("models/b.glb"))!.split("  ")[0];

    const kept = capture();
    expect(await main(["rm", "models/a.glb"], { io: kept, cwd: root })).toBe(0);
    expect(existsSync(a)).toBe(true);
    expect(kept.stderr[0]).toMatch(/· models\/a\.glb · file kept · history kept$/);
    expect(await main(["rm", "models/a.glb", "--keep"], { io: capture(), cwd: root })).toBe(2); // already removed

    writeFileSync(b, "changed, and in no version");
    const refused = capture();
    expect(await main(["rm", "models/b.glb", "--delete"], { io: refused, cwd: root })).toBe(2);
    expect(existsSync(b)).toBe(true);
    expect(refused.stderr.at(-1)).toMatch(/has changes on disk that no version holds.*--force to delete it/);

    const forced = capture();
    expect(await main(["rm", "models/b.glb", "--delete", "--force"], { io: forced, cwd: root })).toBe(0);
    expect(existsSync(b)).toBe(false);
    expect(forced.stderr[0]).toMatch(/· models\/b\.glb · file deleted · history kept$/);
    // the history is still there, and adding the path again continues it
    const v = capture();
    expect(await main(["versions", bId, "--json"], { io: v, cwd: root })).toBe(0);
    expect(JSON.parse(v.stdout[0]).versions).toHaveLength(1);

    expect(await main(["rm", "models/a.glb", "--delete", "--keep"], { io: capture(), cwd: root })).toBe(2);
  });

  it("takes adds from several processes at once, all of them", async () => {
    const root = project();
    const bin = fileURLToPath(new URL("../bin/geumul.mjs", import.meta.url));
    for (let p = 0; p < 4; p++) for (let i = 0; i < 25; i++) file(root, `models/p${p}/${i}.glb`, `${p}-${i}`);
    await Promise.all(Array.from({ length: 4 }, (_, p) => run(process.execPath, [bin, "add", `models/p${p}`], { cwd: root, env: { ...process.env, GEUMUL_WRITER: "local" } })));
    const store = new AssetStore(root);
    expect(store.log.list()).toHaveLength(100);
    everyLineHasItsObject(root);
  }, 60_000);

  it("writes who it is from the environment", async () => {
    const root = project();
    file(root, "models/a.glb", "a");
    const io = capture();
    process.env.GEUMUL_AGENT = "@Painter";
    try {
      await main(["add", "models/a.glb"], { io, cwd: root });
    } finally {
      process.env.GEUMUL_AGENT = "tester";
    }
    expect(lines(root)[0].by).toBe("agent:painter");
  });
});

it("a model's stats are read once, by hash", async () => {
  const root = project();
  const glb = path.join(root, "models", "logo.glb");
  writeFileSync(glb, readFileSync(LOGO));
  const store = new AssetStore(root);
  const [a] = await store.add([glb], { by: BY });
  const [row] = await store.list();
  expect(row.stats).toMatchObject({ triangles: expect.any(Number), materials: expect.any(Number) });
  expect(row.stats!.triangles).toBeGreaterThan(1000);
  expect(existsSync(path.join(root, ".geumul", "stats", `${a.hash}.json`))).toBe(true);
});

describe("ids and tokens", () => {
  it("are a_ and 8 Crockford base32 characters, random, so no id is a prefix of another", () => {
    const ids = new Set(Array.from({ length: 20_000 }, () => newId()));
    expect(ids.size).toBe(20_000);
    for (const id of ids) expect(id).toMatch(/^a_[0-9a-hjkmnp-tv-z]{8}$/);
    // A clash with an id in use is drawn again.
    let calls = 0;
    expect(newId(() => ++calls < 3)).toMatch(/^a_/);
    expect(calls).toBe(3);
  });

  it("read as geumul:<id> or geumul:<id>@v3, and nothing near them", () => {
    expect(parseRef("geumul:7k2p9qxm")).toEqual({ id: "a_7k2p9qxm" });
    expect(parseRef("geumul:7k2p9qxm@v3")).toEqual({ id: "a_7k2p9qxm", v: 3 });
    expect(parseRef("a_7k2p9qxm")).toEqual({ id: "a_7k2p9qxm" });
    for (const not of ["geumul:7k2p9qx", "geumul:7k2p9qxmm", "geumul:7k2p9qxi", "geumul:chair", "models/a_7k2p9qxm.glb", "geumul:7k2p9qxm@3"]) expect(parseRef(not), not).toBeNull();
    expect(tokenOf("a_7k2p9qxm")).toBe("geumul:7k2p9qxm");
    expect(tokenOf("a_7k2p9qxm", 3)).toBe("geumul:7k2p9qxm@v3");
  });

  it("geumul ref prints the token, and every command takes one", async () => {
    const root = project();
    const chair = file(root, "models/chair.glb", "one");
    const [a] = await new AssetStore(root).add([chair], { by: BY });
    writeFileSync(chair, "two");
    await new AssetStore(root).add([chair], { by: BY });
    const out = async (...argv: string[]) => {
      const io = capture();
      const code = await main(argv, { io, cwd: root });
      return { code, out: io.stdout, err: io.stderr };
    };
    const token = `geumul:${a.id.slice(2)}`;
    expect((await out("ref", "models/chair.glb")).out).toEqual([token]);
    expect((await out("ref", "models/chair.glb", "--version")).out).toEqual([`${token}@v2`]);
    expect((await out("ref", a.id, "--version", "v1")).out).toEqual([`${token}@v1`]);
    expect((await out("ref", `${token}@v1`)).out).toEqual([`${token}@v1`]);
    expect((await out("ref", token, "--version", "9")).code).toBe(2);
    expect((await out("ref", "models/chair.glb", "--json")).out).toEqual([JSON.stringify({ token, id: a.id, path: "models/chair.glb" })]);

    expect((await out("versions", token)).out).toHaveLength(2);
    expect((await out("tag", `${token}@v2`, "hero")).out).toEqual(["#hero"]);
    // A token's version is enough for restore.
    const r = await out("restore", `${token}@v1`, "--force");
    expect(r.code).toBe(0);
    expect(readFileSync(chair, "utf8")).toBe("one");
    expect(r.err[0]).toMatch(/· models\/chair\.glb v1 → v3$/);
    expect((await out("restore", token)).code).toBe(2);
  });
});

/** A small glTF with a box and two clips: walk (1.5 s, two channels) and wave (0.75 s, one). */
const WALKER = JSON.stringify({
  asset: { version: "2.0" },
  scenes: [{ nodes: [0] }],
  nodes: [{ name: "box", mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [
    { count: 3, type: "VEC3", componentType: 5126, min: [0, 0, 0], max: [0.1, 0.1, 0] },
    { count: 2, type: "SCALAR", componentType: 5126, min: [0], max: [1.5] },
    { count: 2, type: "VEC3", componentType: 5126 },
    { count: 2, type: "SCALAR", componentType: 5126, min: [0.25], max: [0.75] },
    { count: 2, type: "VEC4", componentType: 5126 },
  ],
  animations: [
    { name: "walk", samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: "translation" } }, { sampler: 0, target: { node: 0, path: "scale" } }] },
    { name: "Wave", samplers: [{ input: 3, output: 4 }], channels: [{ sampler: 0, target: { node: 0, path: "rotation" } }] },
  ],
});

describe("animation", () => {
  it("a model's stats list its clips, and the list filters and searches by them", async () => {
    const root = project();
    const walker = file(root, "models/walker.gltf", WALKER);
    const logo = path.join(root, "models", "logo.glb");
    writeFileSync(logo, readFileSync(LOGO));
    const store = new AssetStore(root);
    await store.add([walker, logo], { by: BY });
    const [l, w] = await store.list();
    expect(w.stats!.clips).toEqual([
      { name: "walk", duration: 1.5, channels: 2 },
      { name: "Wave", duration: 0.75, channels: 1 },
    ]);
    expect(l.stats!.clips).toEqual([]);
    expect((await store.list({ animated: true })).map((r) => r.path)).toEqual(["models/walker.gltf"]);
    expect((await store.list({ animated: false })).map((r) => r.path)).toEqual(["models/logo.glb"]);
    expect((await store.list({ query: "wave" })).map((r) => r.path)).toEqual(["models/walker.gltf"]);

    const io = capture();
    expect(await main(["assets", "--animated"], { io, cwd: root })).toBe(0);
    expect(io.stdout).toEqual([expect.stringMatching(/ {2}models\/walker\.gltf {2}\d+ (B|KB) {2}2 clips: walk, Wave$/)]);
    expect(await main(["assets", "--animated", "--static"], { io: capture(), cwd: root })).toBe(2);
  });

  it("geumul inspect prints the clips", async () => {
    const root = project();
    file(root, "models/walker.gltf", WALKER);
    const io = capture();
    expect(await main(["inspect", "models/walker.gltf"], { io, cwd: root })).toBe(0);
    expect(io.stdout[0]).toContain("animation  walk 1.50 s (2 channels) · Wave 0.75 s (1 channel)");
    const json = capture();
    await main(["inspect", "models/walker.gltf", "--json"], { io: json, cwd: root });
    expect(JSON.parse(json.stdout[0]).clips).toHaveLength(2);
  });

  it("stats cached by an older geumul (no clips) are read again", async () => {
    const root = project();
    const walker = file(root, "models/walker.gltf", WALKER);
    const [a] = await new AssetStore(root).add([walker], { by: BY });
    const cached = path.join(root, ".geumul", "stats", `${a.hash}.json`);
    mkdirSync(path.dirname(cached), { recursive: true });
    writeFileSync(cached, JSON.stringify({ stats: { triangles: 1, vertices: 3, size: [0, 0, 0], materials: 0, textures: 0 } }));
    expect((await new AssetStore(root).list())[0].stats!.clips).toHaveLength(2);
  });
});
