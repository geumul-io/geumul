// One writer: scene edits from the CLI go through the geumul server, and
// whoever writes holds the project's lock, so edits from several processes at
// once all land.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { LockedError, scenesLock, withLock, withLockSync } from "../src/lock.ts";
import { registerProject } from "../src/registry.ts";
import { readLog, resolveScene } from "../src/scene/files.ts";
import { readScene } from "../src/scene/validate.ts";
import { startAppServer, type AppServer } from "../src/server/app-server.ts";

const run = promisify(execFile);
const LOCK_TS = fileURLToPath(new URL("../src/lock.ts", import.meta.url));
const FILES_TS = fileURLToPath(new URL("../src/scene/files.ts", import.meta.url));

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-writer-"));
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(root, "scenes"));
  const objects = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`o${i}`, { build: { primitive: "box" }, at: [0, 0, 0] }]));
  writeFileSync(path.join(root, "scenes", "logo.scene.json"), JSON.stringify({ geumul: 1, objects }, null, 2) + "\n");
  return root;
}

describe("the lock", () => {
  it("is a file holding the pid while held, and gone after", () => {
    const root = project();
    const file = scenesLock(root);
    withLockSync(file, () => {
      expect(JSON.parse(readFileSync(file, "utf8")).pid).toBe(process.pid);
      // Re-entered by the same process.
      withLockSync(file, () => expect(existsSync(file)).toBe(true));
      expect(existsSync(file)).toBe(true);
    });
    expect(existsSync(file)).toBe(false);
  });

  it("takes over a lock whose process is dead, and waits for a live one", async () => {
    const root = project();
    const file = scenesLock(root);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    expect(withLockSync(file, () => "ran")).toBe("ran");

    // A live holder (this test's parent, which won't let go): wait, then give up.
    writeFileSync(file, JSON.stringify({ pid: process.ppid }));
    expect(() => withLockSync(file, () => "ran", 100)).toThrow(LockedError);
    await expect(withLock(file, async () => "ran", 100)).rejects.toBeInstanceOf(LockedError);
  });

  it("queues async holders in one process", async () => {
    const root = project();
    const order: string[] = [];
    const slow = (name: string) =>
      withLock(scenesLock(root), async () => {
        order.push(`${name} in`);
        await new Promise((r) => setTimeout(r, 30));
        order.push(`${name} out`);
      });
    await Promise.all([slow("a"), slow("b")]);
    expect(order).toEqual(["a in", "a out", "b in", "b out"]);
  });
});

describe("scene writes from several processes at once", () => {
  it("all land: each holds the lock to read, change and write the file", async () => {
    const root = project();
    // Eight processes, each moving its own object, all at once.
    const script = (i: number) => `
      import { resolveScene, writeScene } from ${JSON.stringify(FILES_TS)};
      import ${JSON.stringify(LOCK_TS)};
      const ref = resolveScene(${JSON.stringify(root)}, "logo");
      for (let n = 1; n <= 5; n++) writeScene(${JSON.stringify(root)}, ref, [{ path: ["objects", "o${i}", "at", 1], value: n }], "agent");
    `;
    await Promise.all(Array.from({ length: 8 }, (_, i) => run(process.execPath, ["--input-type=module", "-e", script(i)])));
    const scene = readScene(readFileSync(path.join(root, "scenes", "logo.scene.json"), "utf8")).scene!;
    for (let i = 0; i < 8; i++) expect(scene.objects[`o${i}`].at[1], `o${i}`).toBe(5);
    expect(readLog(root, resolveScene(root, "logo")!)).toHaveLength(40);
    expect(existsSync(scenesLock(root))).toBe(false);
  }, 60_000);
});

describe("geumul set", () => {
  let server: AppServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
    process.env.GEUMUL_WRITER = "local";
  });

  it("goes through the running server, which writes it as the agent's and pushes it", async () => {
    const root = project();
    registerProject(root);
    const webDir = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
    writeFileSync(path.join(webDir, "index.html"), "<!doctype html>");
    process.env.GEUMUL_WEB_DIR = webDir;
    try {
      server = await startAppServer({ webDir, port: 0 });
      delete process.env.GEUMUL_WRITER;
      const io = capture();
      const code = await main(["set", "logo", "objects.o3.at.1=7", "--port", String(server.port)], { io, cwd: root });
      expect(code).toBe(0);
      expect(io.stdout).toEqual([path.join(root, "scenes", "logo.scene.json")]);
      // One line: this server took it (a private one would add a note).
      expect(io.stderr).toEqual([expect.stringMatching(/^\[geumul\] set · \d+ms · objects\.o3\.at \[0, 0, 0\] → \[0, 7, 0\] · scenes\/logo\.scene\.json$/)]);
      expect(readLog(root, resolveScene(root, "logo")!)).toEqual([expect.objectContaining({ who: "agent", path: "objects.o3.at", to: [0, 7, 0] })]);
      // A value the scene can't take is refused by the server, one line per problem.
      const bad = capture();
      expect(await main(["set", "logo", "objects.o3.visible=7", "--port", String(server.port)], { io: bad, cwd: root })).toBe(2);
      expect(bad.stderr.at(-1)).toMatch(/^\[geumul\] error: scenes\/logo\.scene\.json objects\.o3\.visible: /);
    } finally {
      delete process.env.GEUMUL_WEB_DIR;
    }
  });

  it("writes directly, under the lock, when no server can run", async () => {
    const root = project();
    process.env.GEUMUL_WRITER = "local";
    const io = capture();
    expect(await main(["set", "logo", "objects.o1.at.0=2"], { io, cwd: root })).toBe(0);
    expect(readLog(root, resolveScene(root, "logo")!)).toEqual([expect.objectContaining({ who: "agent", to: [2, 0, 0] })]);
  });

  it("is refused by the server from another site, and taken from the CLI only as JSON", async () => {
    const root = project();
    const slug = registerProject(root)!.slug;
    const webDir = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
    writeFileSync(path.join(webDir, "index.html"), "<!doctype html>");
    server = await startAppServer({ webDir, port: 0 });
    const url = new URL(`/api/projects/${slug}/scenes/logo/set`, server.url);
    const body = JSON.stringify({ edits: [{ path: "objects.o1.at.0", value: 1 }] });
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body })).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: { "content-type": "text/plain" }, body })).status).toBe(415);
  });
});
