// `geumul render`: one line in, a PNG path out.
//
// The picture is made by the geumul server (the one `geumul app` runs), which
// holds a headless browser on the studio's own scene code, so an agent's PNG
// and Julia's viewport come from the same code. If no server is running, this
// starts one in the background; it goes away after 15 quiet minutes. If the
// server there runs other code and isn't one of these background servers
// (Julia's `geumul app` from another worktree), renders go to a private
// background server on a free port instead. The
// first render pays for the browser to start ("cold"); later ones don't.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, parsePort } from "./args.ts";
import { EXIT, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import { projectFor } from "./scene-commands.ts";
import { geumulHome } from "../registry.ts";
import { parseView, type RenderOptions, type ViewSpec } from "../render/jobs.ts";
import type { Theme } from "../scene/render-types.ts";
import { DEFAULT_PORT, findRunningServer, HOST } from "../server/app-server.ts";
import { sourceStamp } from "../server/stamp.ts";

const BIN = fileURLToPath(new URL("../../bin/geumul.mjs", import.meta.url));

export const RENDER_USAGE = `geumul render <scene|model.glb> [options]
  --view front|back|left|right|top|iso|3/4|<az>,<el>   repeatable; default iso
  --fit 0.85               how much of the frame the scene fills
  --camera scene|studio    studio: the camera Julia has open in the studio
  --size 1600x1200         or one number for a square
  --background transparent|#hex   laid under the picture after tone mapping
  --theme dark|light       the working render's colours
  --sheet [light+dark|light|dark]   front, right, top and iso on one image
  --variant <name>         render one variant;  --variants [A,C]  a lineup of them
  --turntable [24] [--swing 35] [--gif]
  --clean                  no grid, triad, scale bar or caption
  --unique                 a timestamp in the file name, so nothing is overwritten
  --json`;

export interface RenderReply {
  paths: string[];
  cold: boolean;
  startMs: number;
  ms: number;
  size: [number, number];
  what: string;
  warnings: string[];
  browser?: string;
}

export function renderOptions(flags: Map<string, string | true>, lists: Map<string, string[]>): RenderOptions {
  const str = (name: string) => (typeof flags.get(name) === "string" ? (flags.get(name) as string) : undefined);
  const views: ViewSpec[] = (lists.get("view") ?? []).map((v) => {
    try {
      return parseView(v);
    } catch (e) {
      throw new UsageError(`--view ${(e as Error).message}`);
    }
  });

  let fit: number | undefined;
  if (str("fit") !== undefined) {
    fit = Number(str("fit"));
    if (!(fit > 0 && fit <= 1)) throw new UsageError(`--fit must be more than 0 and at most 1, not "${str("fit")}"`);
  }

  let size: [number, number] | undefined;
  if (str("size") !== undefined) {
    const m = /^(\d+)(?:x(\d+))?$/i.exec(str("size")!);
    const [w, h] = m ? [Number(m[1]), Number(m[2] ?? m[1])] : [0, 0];
    if (!m || w < 16 || h < 16 || w > 8192 || h > 8192) throw new UsageError(`--size must be WxH or one number, 16 to 8192 pixels, not "${str("size")}"`);
    size = [w, h];
  }

  const background = str("background") ?? "theme";
  if (!/^(theme|transparent|#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8})$/i.test(background)) {
    throw new UsageError(`--background must be transparent or a colour such as #ffffff, not "${background}"`);
  }

  const theme = (str("theme") ?? "dark") as Theme;
  if (theme !== "dark" && theme !== "light") throw new UsageError(`--theme must be dark or light, not "${theme}"`);

  const camera = str("camera") ?? "scene";
  if (camera !== "scene" && camera !== "studio") throw new UsageError(`--camera must be scene or studio, not "${camera}"`);

  let sheet: Theme[] | undefined;
  if (flags.has("sheet")) {
    const v = flags.get("sheet") === true ? "light+dark" : (flags.get("sheet") as string);
    const themes = v.split("+");
    if (!themes.every((t) => t === "light" || t === "dark")) throw new UsageError(`--sheet takes light, dark or light+dark, not "${v}"`);
    sheet = themes as Theme[];
  }

  let variants: string[] | undefined;
  if (flags.has("variants")) variants = flags.get("variants") === true ? [] : (flags.get("variants") as string).split(",").filter(Boolean);
  const variant = str("variant");
  if (variant && variants) throw new UsageError("--variant renders one variant and --variants a lineup; give one of them");

  let turntable: RenderOptions["turntable"];
  if (flags.has("turntable")) {
    const frames = flags.get("turntable") === true ? 24 : Number(flags.get("turntable"));
    if (!Number.isInteger(frames) || frames < 2 || frames > 360) throw new UsageError(`--turntable takes 2 to 360 frames, not "${flags.get("turntable")}"`);
    let swing: number | undefined;
    if (str("swing") !== undefined) {
      swing = Number(str("swing"));
      if (!(swing > 0 && swing <= 180)) throw new UsageError(`--swing must be more than 0 and at most 180 degrees, not "${str("swing")}"`);
    }
    turntable = { frames, swing, gif: flags.has("gif") };
  } else if (flags.has("swing") || flags.has("gif")) {
    throw new UsageError(`--${flags.has("swing") ? "swing" : "gif"} goes with --turntable`);
  }

  const kinds = [sheet && !variants ? "--sheet" : "", variants ? "--variants" : "", turntable ? "--turntable" : ""].filter(Boolean);
  if (kinds.length > 1) throw new UsageError(`${kinds.join(" and ")} make different pictures; ask for one at a time`);
  if (camera === "studio" && kinds.length) throw new UsageError(`--camera studio renders one view, not ${kinds[0]}`);
  if (camera === "studio" && views.length) throw new UsageError("--camera studio and --view both say where the camera is; give one");

  return { views, variant, variants, sheet, turntable, camera, fit, size, background, theme, clean: flags.has("clean"), unique: flags.has("unique") };
}

export async function render(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags, lists } = parseArgs(argv, {
    valued: ["view", "fit", "camera", "size", "background", "theme", "variant", "swing", "port", "project"],
    bare: ["json", "gif", "clean", "unique"],
    optional: { sheet: /^(light|dark)(\+(light|dark))?$/, variants: /^[\w-]+(,[\w-]+)*$/, turntable: /^\d+$/ },
    repeat: ["view"],
  });
  const [target, extra] = args;
  if (!target) throw new UsageError(`render needs a scene or a model.\n${RENDER_USAGE}`);
  if (extra) throw new UsageError(`render takes one scene or model, got "${extra}" as well`);
  const options = renderOptions(flags, lists);
  const root = projectFor(cwd, typeof flags.get("project") === "string" ? (flags.get("project") as string) : undefined);
  const port = flags.has("port") ? parsePort(flags.get("port") as string) : process.env.GEUMUL_PORT ? parsePort(process.env.GEUMUL_PORT) : DEFAULT_PORT;

  const server = await chooseServer(port, io, options.camera === "studio");
  const note = () => server.note && io.err(`[geumul] note: ${server.note}`);
  let res: Response;
  try {
    res = await fetch(`http://${HOST}:${server.port}/api/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root, target, cwd, options }),
    });
  } catch (e) {
    note();
    io.err(`[geumul] error: the geumul server on port ${server.port} stopped answering: ${(e as Error).message}`);
    return EXIT.engine;
  }
  const body = (await res.json().catch(() => ({}))) as Partial<RenderReply> & { error?: string; errors?: string[] };
  if (!res.ok) {
    note();
    if (res.status === 404) {
      io.err(`[geumul] error: the geumul server on port ${server.port} is older than \`geumul render\`; stop it and run this again`);
      return EXIT.engine;
    }
    const lines = body.errors ?? [body.error ?? `the server answered ${res.status}`];
    for (const line of lines) io.err(`[geumul] error: ${line}`);
    return res.status >= 500 ? EXIT.engine : EXIT.usage;
  }
  const reply = body as RenderReply;
  const cold = server.started || reply.cold;
  if (flags.has("json")) {
    io.out(JSON.stringify({ ...reply, cold, serverStarted: server.started, ms: Math.round(performance.now() - t0) }));
  } else {
    for (const p of reply.paths) io.out(p);
  }
  timing(io, "render", performance.now() - t0, cold ? "cold" : "warm", "preview", `${reply.size[0]}x${reply.size[1]}`, reply.what, path.basename(target));
  note();
  for (const w of reply.warnings) warn(io, w);
  return EXIT.ok;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where a private render server is noted, so the next render finds it warm. */
const privateServerFile = () => path.join(geumulHome(), "render-server.json");

/**
 * Which geumul server renders. The one on `port` if it runs this code; a
 * background server there if none is running (or the one there is ours and
 * out of date, which is replaced). A server someone started with `geumul app`
 * that runs other code (another worktree, an older build) is never stopped:
 * the render goes to a private background server on a free port instead, and
 * says so. Only `--camera studio` needs the server Julia has open.
 */
async function chooseServer(port: number, io: Io, studio: boolean): Promise<{ port: number; started: boolean; note?: string }> {
  const stamp = sourceStamp();
  const running = await findRunningServer(port);
  if (running?.stamp === stamp) return { port, started: false };
  if (running && studio) {
    if (running.stamp === null) {
      throw new UsageError(
        `--camera studio renders from the studio open on port ${port}, and that server is older than \`geumul render\`, so it can't; restart \`geumul app\` there, or render without --camera studio`,
      );
    }
    warn(io, `the geumul server on port ${port} runs other code than this geumul; rendering the studio's camera with it anyway`);
    return { port, started: false };
  }
  if (running?.background) {
    await stop(port);
    if (await startServer(port)) return { port, started: true };
  } else if (!running) {
    if (await startServer(port)) return { port, started: true };
  }
  if (studio) throw new UsageError(`--camera studio needs the studio's geumul server on port ${port}, and none is running there; open the scene in \`geumul app\``);

  // Not ours to replace, or the port is taken: a private server.
  const why = running ? `the geumul server on port ${port} runs other code (another worktree or an older build)` : `port ${port} is taken`;
  const noted = readNote();
  if (noted) {
    const there = await findRunningServer(noted);
    if (there?.background && there.stamp === stamp) {
      return { port: noted, started: false, note: `${why}; rendered with a private server on port ${noted}` };
    }
    if (there?.background) await stop(noted);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const free = await freePort();
    if (await startServer(free)) {
      mkdirSync(geumulHome(), { recursive: true });
      writeFileSync(privateServerFile(), JSON.stringify({ port: free }) + "\n");
      return { port: free, started: true, note: `${why}; started a private server for renders on port ${free}` };
    }
  }
  throw new UsageError(`couldn't start a geumul server for renders; run \`geumul app --port ${port}\` to see why`);
}

function readNote(): number | null {
  try {
    const { port } = JSON.parse(readFileSync(privateServerFile(), "utf8")) as { port?: unknown };
    return Number.isInteger(port) && (port as number) > 0 ? (port as number) : null;
  } catch {
    return null;
  }
}

/** Asks a background server to stop (only those stop on request) and waits for it to go. */
async function stop(port: number): Promise<void> {
  await fetch(`http://${HOST}:${port}/api/stop`, { method: "POST" }).catch(() => {});
  const gone = Date.now() + 5_000;
  while ((await findRunningServer(port, 300)) && Date.now() < gone) await pause(100);
}

/** Starts a background server on `port`; false if it can't listen there. */
async function startServer(port: number): Promise<boolean> {
  const child = spawn(process.execPath, [BIN, "app", "--background", "--port", String(port)], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    await pause(100);
    if ((await findRunningServer(port, 300))?.background) return true;
    if (child.exitCode !== null) return false;
  }
  return false;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}
