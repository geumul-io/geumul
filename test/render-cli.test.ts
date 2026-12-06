// `geumul render`'s flags and `geumul inspect`'s text: everything that doesn't
// need a browser. The renders themselves are in render.test.ts.

import { mkdirSync, mkdtempSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli/args.ts";
import { main } from "../src/cli/main.ts";
import { RENDER_FLAGS, renderOptions } from "../src/cli/render-command.ts";
import { parseView } from "../src/render/jobs.ts";
import { readGltf } from "../src/scene/gltf.ts";

const LOGO_GLB = fileURLToPath(new URL("../assets/logo/geumul-logo.glb", import.meta.url));

const opts = (...argv: string[]) => {
  const { flags, lists } = parseArgs(argv, RENDER_FLAGS);
  return renderOptions(flags, lists);
};

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

describe("render's flags", () => {
  it("reads views by name, as 3/4, or as azimuth,elevation", () => {
    expect(parseView("front")).toBe("front");
    expect(parseView("3/4")).toBe("iso");
    expect(parseView("30,-15")).toEqual([30, -15]);
    expect(() => parseView("sideways")).toThrow(/isn't a view/);
    expect(() => parseView("0,90")).toThrow(/out of range/);
  });

  it("takes --view more than once, and other flags once", () => {
    expect(opts("--view", "front", "--view=top").views).toEqual(["front", "top"]);
    expect(() => opts("--fit", "0.8", "--fit", "0.9")).toThrow(/--fit is given twice/);
  });

  it("reads a flag's optional value only when it looks like one", () => {
    const sheet = parseArgs(["--sheet", "logo"], RENDER_FLAGS);
    expect(sheet.flags.get("sheet")).toBe(true);
    expect(sheet.args).toEqual(["logo"]);
    expect(opts("--sheet").sheet).toEqual(["light", "dark"]);
    expect(opts("--sheet", "dark").sheet).toEqual(["dark"]);
    expect(opts("--sheet=light").sheet).toEqual(["light"]);
    expect(opts("--turntable").turntable).toEqual({ frames: 24, swing: undefined, gif: false });
    expect(opts("--turntable", "8", "--swing", "35", "--gif").turntable).toEqual({ frames: 8, swing: 35, gif: true });
    expect(opts("--variants").variants).toEqual([]);
    expect(opts("--variants", "A,C").variants).toEqual(["A", "C"]);
    // A flag after --variants stays a flag.
    expect(opts("--variants", "--size", "320x180").variants).toEqual([]);
    expect(opts("--variants", "--size", "320x180").size).toEqual([320, 180]);
    expect(opts("--variants", "--clean").clean).toBe(true);
  });

  it("checks sizes, fit, backgrounds and themes", () => {
    expect(opts("--size", "1600x1200").size).toEqual([1600, 1200]);
    expect(opts("--size", "512").size).toEqual([512, 512]);
    expect(() => opts("--size", "8x8")).toThrow(/--size must be/);
    expect(() => opts("--fit", "1.5")).toThrow(/--fit must be/);
    expect(opts("--background", "#fff").background).toBe("#fff");
    expect(() => opts("--background", "red")).toThrow(/--background must be/);
    expect(() => opts("--theme", "blue")).toThrow(/--theme must be/);
  });

  it("refuses pictures that can't go together", () => {
    expect(() => opts("--sheet", "--turntable")).toThrow(/ask for one at a time/);
    expect(() => opts("--camera", "studio", "--sheet")).toThrow(/renders one view/);
    expect(() => opts("--camera", "studio", "--view", "top")).toThrow(/give one/);
    expect(() => opts("--variant", "A", "--variants")).toThrow(/give one of them/);
    expect(() => opts("--gif")).toThrow(/goes with --turntable/);
  });

  it("won't take the studio's camera from a server too old to give it, and says why", async () => {
    // A `geumul app` from before render: a health check with no stamp.
    const old = http.createServer((_q, r) => r.end(JSON.stringify({ ok: true, name: "geumul", version: "0.0.1" }))).listen(0, "127.0.0.1");
    await new Promise((r) => old.once("listening", r));
    const port = (old.address() as { port: number }).port;
    try {
      const c = capture();
      expect(await main(["render", "logo", "--camera", "studio", "--port", String(port)], { io: c.io, cwd: tmpdir() })).toBe(2);
      expect(c.err).toEqual([
        `[geumul] error: --camera studio renders from the studio open on port ${port}, and that server is older than \`geumul render\`, so it can't; restart \`geumul app\` there, or render without --camera studio`,
      ]);
    } finally {
      old.close();
    }
  });

  it("is a usage error, exit 2, from the command line", async () => {
    const c = capture();
    expect(await main(["render", "logo", "--view", "sideways"], { io: c.io, cwd: tmpdir() })).toBe(2);
    expect(c.err).toEqual([expect.stringMatching(/^\[geumul\] error: --view "sideways" isn't a view/)]);
    const help = capture();
    expect(await main(["render", "--help"], { io: help.io })).toBe(0);
    expect(help.out.join("\n")).toMatch(/--turntable/);
  });
});

/** A glTF (JSON only: inspect never reads the buffers) with the given nodes. */
function gltf(dir: string, json: object): string {
  const file = path.join(dir, "model.gltf");
  writeFileSync(file, JSON.stringify({ asset: { version: "2.0" }, ...json }));
  return file;
}

describe("inspect, on a model", () => {
  it("measures the logo GLB: triangles, size and materials from its own data", () => {
    const g = readGltf(LOGO_GLB);
    expect(g.triangles).toBe(19_196);
    expect(g.nodes).toHaveLength(64);
    expect(g.max[0] - g.min[0]).toBeCloseTo(0.2237, 3);
    expect(g.max[1] - g.min[1]).toBeCloseTo(0.161, 3);
    expect(g.materials.map((m) => m.name)).toContain("wire.red");
    // Linear factors come out as the sRGB hex a person would write.
    expect(g.materials.find((m) => m.name === "wire.red")!.baseColor).toBe("#d4553f");
  });

  it("prints it in a unit that fits, with runs of numbered parts on one line", async () => {
    const c = capture();
    expect(await main(["inspect", LOGO_GLB], { io: c.io, cwd: path.dirname(LOGO_GLB) })).toBe(0);
    const text = c.out.join("\n");
    expect(text).toMatch(/^geumul-logo\.glb {2}· glTF 2\.0 · 191 KB · y-up · metres$/m);
    expect(text).toMatch(/^size {7}22\.4 × 16\.1 × 1\.94 cm/m);
    expect(text).toMatch(/^triangles {2}19,196 {3}vertices 12,736 {3}objects 64 {3}materials 8/m);
    expect(text).toMatch(/mul\.wire2\.knot00 … 23 +24 meshes {2}5,376 tris, 224 each/);
    expect(c.err).toEqual([expect.stringMatching(/^\[geumul\] inspect · \d+ms · geumul-logo\.glb$/)]);
  });

  it("puts the warnings first: unnamed materials, mirrored parts, a size that's off by 1000", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "geumul-gltf-"));
    const file = gltf(dir, {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Chair", children: [1, 2] }, { name: "Seat", mesh: 0, translation: [0, 440, 0] }, { name: "Leg", mesh: 0, scale: [-1, 1, 1] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
      accessors: [
        { count: 8, min: [-230, -20, -230], max: [230, 20, 230] },
        { count: 36 },
      ],
      materials: [{ name: "Material.001" }],
    });
    const c = capture();
    return main(["inspect", file], { io: c.io, cwd: dir }).then((code) => {
      expect(code).toBe(0);
      const lines = c.out.join("\n").split("\n");
      expect(lines.slice(4, 7)).toEqual([
        'warn  material "Material.001" is an unnamed default; name it, so a scene can refer to it',
        'warn  object "Leg" is mirrored (negative scale), so its faces point inward in many tools',
        "warn  it is 480 m across: was it saved in millimetres as metres?",
      ]);
      expect(lines).toContain("objects");
      expect(lines.find((l) => l.includes("├─ Seat"))).toMatch(/mesh {2}12 tris +460 × 40 × 460 m +at \(0, 440, 0\)/);
      expect(lines.find((l) => l.includes("Chair"))).toMatch(/^ {2}Chair +group +460 × 480 × 460 m/);
    });
  });

  it("is a usage error for a file that isn't glTF", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "geumul-gltf-"));
    writeFileSync(path.join(dir, "bad.glb"), "not a model");
    const c = capture();
    expect(await main(["inspect", "bad.glb"], { io: c.io, cwd: dir })).toBe(2);
    expect(c.err).toEqual(["[geumul] error: bad.glb is neither a GLB nor glTF JSON"]);
  });
});

describe("inspect, on a scene", () => {
  function project(scene: string) {
    const root = mkdtempSync(path.join(tmpdir(), "geumul-inspect-"));
    mkdirSync(path.join(root, ".git"));
    mkdirSync(path.join(root, "scenes"));
    mkdirSync(path.join(root, "parts"));
    copyFileSync(LOGO_GLB, path.join(root, "parts", "logo.glb"));
    writeFileSync(path.join(root, "scenes", "shelf.scene.json"), scene);
    return root;
  }

  it("lists objects in the scene's units, with the GLB's parts, materials, lights and camera", async () => {
    const root = project(`{
      "geumul": 1, "units": "cm",
      "objects": {
        "net": { "source": "parts/logo.glb", "at": [-11, 0, 0] },
        "plinth": { "build": { "primitive": "cylinder", "radius": 20, "height": 4 }, "at": [0, -2, 0], "material": "stone" }
      },
      "materials": { "stone": { "baseColor": "#cfc8bd", "roughness": 0.85 }, "wire.red": { "baseColor": "#f2b600" } },
      "lights": { "key": { "type": "directional", "intensity": 3, "direction": [0, -1, -1], "shadow": true } },
      "variants": { "gold": { "materials": { "stone": { "metallic": 1 } } } }
    }`);
    const c = capture();
    expect(await main(["inspect", "shelf"], { io: c.io, cwd: root })).toBe(0);
    const text = c.out.join("\n");
    expect(text).toMatch(/^scenes\/shelf\.scene\.json {2}· geumul scene · cm · 2 objects · 1 lights · variants gold$/m);
    expect(text).toMatch(/^size {7}40 × 19\.9 × 40 cm/m); // the logo dips 2 mm below its origin
    expect(text).toMatch(/^triangles {2}19,388$/m); // the GLB's 19,196 and the cylinder's 192
    expect(text).toMatch(/^ {2}net +parts\/logo\.glb +19,196 tris +22\.4 × 16\.1 × 1\.94 cm +at \(-11, 0, 0\) +mat: 8 in the GLB$/m);
    expect(text).toMatch(/^ {2}plinth +cylinder +192 tris +40 × 4 × 40 cm +at \(0, -2, 0\) +mat: stone$/m);
    expect(text).toMatch(/^ {2}wire\.red +baseColor #f2b600 .*replaces the GLB's$/m);
    expect(text).toMatch(/^ {2}key +directional +3 lx +direction \(0, -1, -1\) +shadow$/m);
    expect(text).toMatch(/^camera {5}iso · fov 35° · fit 0\.8/m);
  });

  it("lists an object built by a script as left out, rather than failing", async () => {
    const root = project(`{ "geumul": 1, "objects": { "a": { "build": { "script": "make.py" } }, "b": { "build": { "primitive": "box" } } } }`);
    const c = capture();
    expect(await main(["inspect", "shelf"], { io: c.io, cwd: root })).toBe(0);
    expect(c.out.join("\n")).toMatch(/^ {2}a +script, left out +0 tris/m);
    expect(c.out.join("\n")).toMatch(/^warn .*Blender/m);
  });

  it("says why a scene doesn't read, and exits 2", async () => {
    const root = project(`{ "geumul": 1, "objects": { "a": { "source": "parts/missing.glb" } } }`);
    const c = capture();
    expect(await main(["inspect", "shelf"], { io: c.io, cwd: root })).toBe(2);
    expect(c.out.join("\n")).toMatch(/doesn't read/);
    expect(c.err.at(-1)).toMatch(/^\[geumul\] error: scenes\/shelf\.scene\.json objects\.a\.source: /);
  });
});
