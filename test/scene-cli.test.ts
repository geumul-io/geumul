import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { appendLog, findScenes, readLog, resolveScene, unlogged, writeScene } from "../src/scene/files.ts";
import { listProjects } from "../src/registry.ts";

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-scene-"));
  mkdirSync(path.join(root, ".git"));
  return root;
}

const run = async (root: string, ...argv: string[]) => {
  const io = capture();
  const code = await main(argv, { io, cwd: root });
  return { code, ...io };
};

describe("geumul new", () => {
  it("starts a scene that reads cleanly, and prints its path", async () => {
    const root = project();
    const r = await run(root, "new", "logo");
    expect(r.code).toBe(0);
    expect(r.stdout).toEqual([path.join(root, "scenes", "logo.scene.json")]);
    expect(r.stderr[0]).toMatch(/^\[geumul\] new · \d+ms · scenes\/logo\.scene\.json$/);
    const set = await run(root, "set", "logo", "objects.cube.visible=true");
    expect(set.code).toBe(0);
  });

  it("starts one from a model in the project", async () => {
    const root = project();
    mkdirSync(path.join(root, "parts"));
    writeFileSync(path.join(root, "parts", "net.glb"), "glb");
    expect((await run(root, "new", "net", "--from", "parts/net.glb")).code).toBe(0);
    expect(readFileSync(path.join(root, "scenes", "net.scene.json"), "utf8")).toContain('"net": { "source": "parts/net.glb" }');
  });

  it("won't overwrite a scene, or take a bad name", async () => {
    const root = project();
    await run(root, "new", "logo");
    expect((await run(root, "new", "logo")).stderr.at(-1)).toBe("[geumul] error: scenes/logo.scene.json already exists");
    expect((await run(root, "new", "my logo")).code).toBe(2);
  });
});

describe("geumul set", () => {
  it("changes values and logs them as the agent's", async () => {
    const root = project();
    await run(root, "new", "logo");
    const r = await run(root, "set", "logo", "materials.clay.roughness=0.2");
    expect(r.code).toBe(0);
    expect(r.stderr[0]).toMatch(/^\[geumul\] set · \d+ms · materials\.clay\.roughness 0\.6 → 0\.2 · scenes\/logo\.scene\.json$/);
    const log = readLog(root, resolveScene(root, "logo")!);
    expect(log).toEqual([expect.objectContaining({ who: "agent", path: "materials.clay.roughness", from: 0.6, to: 0.2 })]);
  });

  it("refuses a change that breaks the scene, one error line per problem, and writes nothing", async () => {
    const root = project();
    await run(root, "new", "logo");
    const file = path.join(root, "scenes", "logo.scene.json");
    const before = readFileSync(file, "utf8");
    const r = await run(root, "set", "logo", "materials.clay.roughness=2", "objects.cube.material=gold");
    expect(r.code).toBe(2);
    expect(r.stderr).toEqual([
      "[geumul] error: scenes/logo.scene.json materials.clay.roughness: must be between 0 and 1",
      '[geumul] error: scenes/logo.scene.json objects.cube.material: no material named "gold" in materials',
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("takes a scene by its file's path as well as its name", async () => {
    const root = project();
    await run(root, "new", "logo");
    expect((await run(root, "set", "scenes/logo.scene.json", "look.exposure=1")).code).toBe(0);
    expect((await run(root, "set", "nope", "look.exposure=1")).stderr.at(-1)).toMatch(/no scene "nope"/);
  });

  it("warns when it overwrites a value Julia set in the last minute", async () => {
    const root = project();
    await run(root, "new", "logo");
    const ref = resolveScene(root, "logo")!;
    writeScene(root, ref, [{ path: ["lights", "key", "intensity"], value: 5 }], "julia");
    const r = await run(root, "set", "logo", "lights.key.intensity=3");
    expect(r.code).toBe(0);
    expect(r.stderr[1]).toMatch(/^\[geumul\] warn: overwrote Julia's lights\.key\.intensity \(5 → 3\), set \d+s ago$/);
  });
});

describe("geumul changes", () => {
  it("lists changes in words, oldest first, and filters by time", async () => {
    const root = project();
    await run(root, "new", "logo");
    const ref = resolveScene(root, "logo")!;
    const now = new Date();
    appendLog(root, ref, [
      { who: "agent", path: "materials.clay.roughness", from: 0.6, to: 0.2, at: new Date(now.getTime() - 3_600_000).toISOString() },
      { who: "julia", path: "lights.key.intensity", from: 3, to: 5, at: now.toISOString() },
    ]);
    const all = await run(root, "changes", "logo");
    expect(all.stdout).toEqual([
      // An hour ago may be yesterday (run just after midnight), and then it carries the date.
      expect.stringMatching(/^agent {2}(\d{1,2} \w{3} )?\d\d:\d\d {2}materials\.clay\.roughness 0\.6 → 0\.2$/),
      expect.stringMatching(/^Julia {2}\d\d:\d\d {2}lights\.key\.intensity 3 → 5$/),
    ]);
    expect((await run(root, "changes", "logo", "--since", "10m")).stdout).toHaveLength(1);
    expect((await run(root, "changes", "logo", "--since", "last")).stdout).toHaveLength(1);
    expect((await run(root, "changes", "logo", "--since", "soon")).code).toBe(2);
  });
});

describe("scenes in a project", () => {
  it("finds every scene file, skipping hidden folders and dependencies", () => {
    const root = project();
    for (const f of ["scenes/a.scene.json", "deep/er/b.scene.json", "node_modules/x/c.scene.json", ".geumul/d.scene.json"]) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), "{}");
    }
    expect(findScenes(root).map((s) => s.rel)).toEqual(["deep/er/b.scene.json", "scenes/a.scene.json"]);
  });

  it("tells two scenes with the same file name apart by their folder", () => {
    const root = project();
    for (const f of ["a/logo.scene.json", "b/logo.scene.json"]) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), "{}");
    }
    expect(findScenes(root).map((s) => s.name)).toEqual(["a~logo", "b~logo"]);
  });

  it("lists them with the project, for Home and the rail", async () => {
    const root = project();
    await run(root, "new", "logo");
    expect(listProjects().find((p) => p.path === root)?.scenes).toEqual(["logo"]);
  });

  it("doesn't log a change twice when a set is followed by the server seeing it", async () => {
    const root = project();
    await run(root, "new", "logo");
    const ref = resolveScene(root, "logo")!;
    writeScene(root, ref, [{ path: ["look", "exposure"], value: 1 }], "agent");
    const seen = [{ path: "look.exposure", from: 0, to: 1 }, { path: "look.toneMapping", from: "pbr-neutral", to: "none" }];
    expect(unlogged(root, ref, seen, new Date())).toEqual([seen[1]]);
  });
});
