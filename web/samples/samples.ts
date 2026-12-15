// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

/**
 * The mock's sample models, made from their sculta scripts (assets/samples/).
 * Only the scripts are committed, with a line each in samples.json; the models
 * are built here, into .cache/samples/ (gitignored), and the mock serves them
 * from there at /mock/samples/.
 *
 *   npm run samples                   # build each model that's missing or older than its script
 *   npm run samples -- --soft         # the same, but carry on without sculta (dev:mock)
 *   npm run samples -- --write        # a new or changed script: its line's numbers, its still and its render
 *   npm run samples -- --write pavilion
 *   npm run samples -- --check        # fail if a line was measured from another script or sculta (CI)
 *
 * sculta (github.com/wrong-nebula/sculta) is GPL-3.0, so it is only ever run
 * here as a program of its own, never bundled or imported: the one geumul
 * itself runs for `geumul make`, found the same way (GEUMUL_SCULTA, then PATH,
 * then what `geumul install --sculta` downloaded), at the version pinned in
 * geumul-cli/src/geumul/setup/sculta.py.
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "..", "..");
export const SCRIPTS = join(REPO, "assets", "samples");
export const MANIFEST = join(SCRIPTS, "samples.json");
/** Where the models are built: gitignored, served by the mock at /mock/samples/. */
export const BUILT = join(REPO, ".cache", "samples");
/** The committed stills (the server's 256 px thumbnail) and renders. */
const STILLS = join(REPO, "web", "public", "mock", "api");
const RENDERS = join(REPO, "web", "public", "mock", "thumbs");

/** A sample's line in samples.json: what's written by hand, then what `--write` measures. */
export interface Line {
  area: string;
  /** File names the busy machine gives it; the first is its own. */
  names?: string[];
  tags?: string[];
  /** The render's view (`geumul render --view`); 3/4 when there's none. */
  view?: string;
  /** How much of the render's frame the model fills (`geumul render --fit`), for one the default crops. */
  fit?: number;
  /** A tall model: its render is portrait. */
  portrait?: boolean;
  /**
   * The SHA-256 of the script the line was measured from, and the sculta it was
   * built with: a line is out of date when either changed. Not the model's: two
   * builds of the same sculta (a Mac's, Linux's) round their float math's last
   * bit their own way, so the same script makes files that differ in their bytes.
   */
  script?: string;
  sculta?: string;
  bytes?: number;
  triangles?: number;
  vertices?: number;
  size?: [number, number, number];
  materials?: number;
  textures?: number;
  /** The committed render's size, in web/public/mock/thumbs/. */
  renderBytes?: number;
}

export interface Manifest {
  samples: Record<string, Line>;
}

function say(msg: string): void {
  process.stdout.write(`[samples] ${msg}\n`);
}

export async function readManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(MANIFEST, "utf8")) as Manifest;
}

/** The sculta version geumul pins, read from the one place it's written. */
export async function pinnedVersion(): Promise<string> {
  const py = await readFile(join(REPO, "geumul-cli", "src", "geumul", "setup", "sculta.py"), "utf8");
  const m = py.match(/^SCULTA_VERSION = "([^"]+)"/m);
  if (!m) throw new Error("no SCULTA_VERSION in geumul-cli/src/geumul/setup/sculta.py");
  return m[1];
}

function versionOf(binary: string): string | null {
  const r = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 30_000 });
  const m = r.status === 0 ? (r.stdout ?? "").match(/sculta (\d+\.\d+\.\d+)/) : null;
  return m ? m[1] : null;
}

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const file = join(dir, name);
    if (dir && existsSync(file)) return file;
  }
  return null;
}

/** The sculta `geumul make` would run: GEUMUL_SCULTA, then PATH, then geumul's own download. */
export function findSculta(version: string): { path: string; version: string } | null {
  const exe = process.platform === "win32" ? "sculta.exe" : "sculta";
  const home = process.env.GEUMUL_HOME || join(homedir(), ".geumul");
  for (const path of [process.env.GEUMUL_SCULTA, onPath(exe), join(home, "tools", `sculta-${version}`, exe)]) {
    const v = path && existsSync(path) && statSync(path).isFile() ? versionOf(path) : null;
    if (path && v) return { path, version: v };
  }
  return null;
}

export const MISSING = (version: string) =>
  `sculta isn't installed, so the mock's sample models can't be built. Run: geumul install --sculta (or set GEUMUL_SCULTA to a sculta ${version}).`;

/** The scripts in assets/samples/, by sample name. */
function scripts(): Map<string, string> {
  return new Map(
    readdirSync(SCRIPTS)
      .filter((f) => f.endsWith(".sculta"))
      .sort()
      .map((f) => [basename(f, ".sculta"), join(SCRIPTS, f)]),
  );
}

const mtime = (file: string) => (existsSync(file) ? statSync(file).mtimeMs : -1);
/** A script's SHA-256, of its text with Windows line endings read as Unix ones, so a checkout's endings don't matter. */
export const scriptSum = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");

/** Why a line is out of date (its script or sculta changed since it was measured), or null. */
export function outOfDate(line: Line | undefined, script: string, version: string): string | null {
  if (!line?.script) return "it hasn't been measured";
  if (line.script !== scriptSum(script)) return "its script changed";
  if (line.sculta !== version) return `it was measured with sculta ${line.sculta ?? "of another version"}, not ${version}`;
  return null;
}

/** The lines that are out of date, each with why. */
async function stale(manifest: Manifest, names: string[], version: string): Promise<[string, string][]> {
  const all = scripts();
  const out: [string, string][] = [];
  for (const name of names) {
    const why = all.has(name) ? outOfDate(manifest.samples[name], await readFile(all.get(name)!, "utf8"), version) : null;
    if (why) out.push([name, why]);
  }
  return out;
}

/** Fails when a line is out of date: CI's check that samples.json is what its scripts make. */
export async function checkSamples(): Promise<void> {
  const manifest = await readManifest();
  const version = await pinnedVersion();
  const missing = [...scripts().keys()].filter((n) => !manifest.samples[n]);
  const old = await stale(manifest, Object.keys(manifest.samples), version);
  const problems = [...missing.map((n) => `${n}.sculta has no line in samples.json`), ...old.map(([n, why]) => `${n}: ${why}`)];
  if (problems.length) throw new Error(`samples.json is out of date:\n  ${problems.join("\n  ")}\nRun: npm run samples -- --write ${[...missing, ...old.map(([n]) => n)].join(" ")}`);
  say(`all ${Object.keys(manifest.samples).length} lines match their scripts and sculta ${version}`);
}

function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done, fail) => {
    const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", fail);
    p.on("close", (code) => done({ code: code ?? 1, out, err }));
  });
}

/**
 * Builds every model that's missing or older than its script, into BUILT.
 * Returns what was built; throws when sculta is missing (with `soft`, says so and returns null instead).
 */
export async function buildSamples(opts: { soft?: boolean; only?: string[] } = {}): Promise<string[] | null> {
  const manifest = await readManifest();
  const version = await pinnedVersion();
  const all = scripts();
  for (const name of all.keys()) if (!manifest.samples[name]) say(`${name}.sculta has no line in samples.json, so the mock doesn't show it: add one, then npm run samples -- --write ${name}`);
  const names = [...all.keys()].filter((n) => !opts.only || opts.only.includes(n));
  const toBuild = names.filter((n) => mtime(join(BUILT, `${n}.glb`)) < mtime(all.get(n)!));
  if (toBuild.length) {
    const sculta = findSculta(version);
    if (!sculta) {
      if (opts.soft) {
        say(`${MISSING(version)} The pages work without them; a sample's own viewer won't.`);
        return null;
      }
      throw new Error(MISSING(version));
    }
    if (sculta.version !== version) say(`${sculta.path} is sculta ${sculta.version}, not ${version}: its models may not match samples.json`);
    await mkdir(BUILT, { recursive: true });
    for (const name of toBuild) {
      const out = join(BUILT, `${name}.glb`);
      const tmp = `${out}.${process.pid}.tmp.glb`;
      const r = await run(sculta.path, ["eval", "--scene", "--out", tmp, all.get(name)!]);
      if (r.code !== 0) {
        await rm(tmp, { force: true });
        throw new Error(`sculta couldn't build ${name}.sculta:\n${(r.err || r.out).trim()}`);
      }
      await rename(tmp, out);
    }
    say(`built ${toBuild.join(", ")} into .cache/samples/`);
  }
  for (const [name, why] of await stale(manifest, names.filter((n) => manifest.samples[n]), version))
    say(`${name}'s line in samples.json is out of date (${why}): npm run samples -- --write ${name}`);
  return toBuild;
}

// ---------- --write: a line's numbers, its still and its render ----------

/** The model's stats as the server reads them (geumul-cli's read_gltf, as model_stats does). */
async function statsOf(file: string): Promise<Pick<Line, "triangles" | "vertices" | "size" | "materials" | "textures">> {
  const code = [
    "import json, sys",
    "from geumul.scene.gltf import read_gltf",
    "from geumul.js import fixed",
    "g = read_gltf(sys.argv[1])",
    "print(json.dumps({'triangles': g['triangles'], 'vertices': g['vertices'], 'size': [fixed(g['max'][i] - g['min'][i], 6) for i in range(3)], 'materials': len(g['materials']), 'textures': len(g['textures'])}))",
  ].join("\n");
  const r = await run("uv", ["run", "--quiet", "--project", join(REPO, "geumul-cli"), "python", "-c", code, file]);
  if (r.code !== 0) throw new Error(`couldn't read ${basename(file)}'s stats:\n${r.err.trim()}`);
  return JSON.parse(r.out);
}

/** A geumul server of its own (its own GEUMUL_HOME, a port it picks), for the renders. */
async function ownServer(home: string, project: string): Promise<{ env: NodeJS.ProcessEnv; stop: () => void }> {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GEUMUL_")));
  env.GEUMUL_HOME = home;
  const app = spawn(join(REPO, "bin", "geumul"), ["app", "--port", "0", "--json"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const line = await new Promise<string>((done, fail) => {
    let out = "";
    const timer = setTimeout(() => fail(new Error("`geumul app --port 0 --json` said nothing in 60 s")), 60_000);
    app.stdout.on("data", (d) => {
      out += d;
      if (out.includes("\n")) {
        clearTimeout(timer);
        done(out.split("\n")[0]);
      }
    });
    app.on("close", () => fail(new Error("`geumul app` exited before it started")));
  });
  env.GEUMUL_PORT = String(JSON.parse(line).result.port);
  return { env, stop: () => process.kill(-app.pid!, "SIGTERM") };
}

async function render(env: NodeJS.ProcessEnv, project: string, rel: string, args: string[]): Promise<string> {
  const r = await run(join(REPO, "bin", "geumul"), ["render", rel, ...args, "--json"], { cwd: project, env });
  const reply = JSON.parse(r.out || "{}");
  if (!reply.ok) throw new Error(`geumul render ${rel} ${args.join(" ")} failed:\n${(r.out || r.err).trim()}`);
  return reply.result.paths[0];
}

/** samples.json with each sample on a line of its own, so adding one is adding a line. */
export function formatManifest(m: Manifest): string {
  const lines = Object.entries(m.samples).map(([name, line]) => `    ${JSON.stringify(name)}: ${JSON.stringify(line)}`);
  return `{\n  "samples": {\n${lines.join(",\n")}\n  }\n}\n`;
}

export async function writeSamples(only: string[]): Promise<void> {
  const manifest = await readManifest();
  const version = await pinnedVersion();
  const names = only.length ? only : (await stale(manifest, Object.keys(manifest.samples), version)).map(([n]) => n);
  for (const n of names) if (!manifest.samples[n]) throw new Error(`no line for ${n} in samples.json: add { "area": "…" } under "samples" first`);
  await buildSamples({ only: names });
  if (!names.length) return say("every line is up to date");

  const sharp = (await import("sharp")).default;
  const { optimizePng } = await import("../screenshots/optimize.ts");
  const work = await mkdtemp(join(tmpdir(), "geumul-samples-"));
  const project = join(work, "project");
  await mkdir(join(project, "models"), { recursive: true });
  spawnSync("git", ["init", "-q", project]);
  const server = await ownServer(join(work, "home"), project);
  try {
    for (const name of names) {
      const file = join(BUILT, `${name}.glb`);
      const bytes = await readFile(file);
      const line = manifest.samples[name];
      const script = await readFile(join(SCRIPTS, `${name}.sculta`), "utf8");
      Object.assign(line, { script: scriptSum(script), sculta: version, bytes: bytes.byteLength, ...(await statsOf(file)) });
      const rel = `models/${name}.glb`;
      await copyFile(file, join(project, rel));
      // the server's own thumbnail (render/jobs.py's _thumb_job): iso, clean, transparent, 256 px, as WebP,
      // and plain like it: without the mark render puts on what it exports
      const still = await render({ ...server.env, GEUMUL_RENDER_NO_MARK: "1" }, project, rel, ["--view", "iso", "--fit", "0.85", "--size", "256", "--background", "transparent", "--theme", "dark", "--clean"]);
      await writeFile(join(STILLS, `${name}.webp`), await sharp(still).webp({ quality: 90 }).toBuffer());
      // a render kept as an asset: light and clean, from the angle that suits it
      const size = line.portrait ? "419x558" : "558x419";
      const fit = line.fit === undefined ? [] : ["--fit", String(line.fit)];
      const shot = await render(server.env, project, rel, ["--view", line.view ?? "3/4", ...fit, "--size", size, "--theme", "light", "--clean"]);
      const png = await optimizePng(await sharp(shot).png({ compressionLevel: 9, palette: true }).toBuffer());
      await writeFile(join(RENDERS, `${name}.png`), png);
      line.renderBytes = png.byteLength;
      say(`${name}: ${line.triangles?.toLocaleString("en")} triangles, ${bytes.byteLength.toLocaleString("en")} bytes; still and render written`);
    }
  } finally {
    server.stop();
    await rm(work, { recursive: true, force: true });
  }
  await writeFile(MANIFEST, formatManifest(manifest));
  say(`samples.json: ${names.join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const named = argv.filter((a) => !a.startsWith("--"));
  const job = argv.includes("--check") ? checkSamples() : argv.includes("--write") ? writeSamples(named) : buildSamples({ soft: argv.includes("--soft"), only: named.length ? named : undefined });
  job.catch((e: Error) => {
    process.stderr.write(`[samples] ${e.message}\n`);
    process.exit(1);
  });
}
