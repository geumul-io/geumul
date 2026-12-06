// `geumul render`: one line in, a PNG path out.
//
// The picture is made by the geumul server (the one `geumul app` runs), which
// holds a headless browser on the studio's own scene code, so an agent's PNG
// and Julia's viewport come from the same code. If no server is running, this
// starts one in the background; it goes away after 15 quiet minutes. The
// first render pays for the browser to start ("cold"); later ones don't.

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, parsePort } from "./args.ts";
import { EXIT, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import { projectFor } from "./scene-commands.ts";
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

  const server = await ensureServer(port, io);
  let res: Response;
  try {
    res = await fetch(`http://${HOST}:${port}/api/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root, target, cwd, options }),
    });
  } catch (e) {
    io.err(`[geumul] error: the geumul server on port ${port} stopped answering: ${(e as Error).message}`);
    return EXIT.engine;
  }
  const body = (await res.json().catch(() => ({}))) as Partial<RenderReply> & { error?: string; errors?: string[] };
  if (!res.ok) {
    if (res.status === 404) {
      io.err(`[geumul] error: the geumul server on port ${port} is older than \`geumul render\`; stop it and run this again`);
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
  for (const w of reply.warnings) warn(io, w);
  return EXIT.ok;
}

/**
 * The geumul server on `port`: the running one, or one started now in the
 * background. A background server running older code is replaced; someone's
 * own `geumul app` is left alone, with a warning.
 */
async function ensureServer(port: number, io: Io): Promise<{ started: boolean }> {
  const running = await findRunningServer(port);
  if (running) {
    if (running.stamp === sourceStamp()) return { started: false };
    if (!running.background) {
      warn(io, `the geumul server on port ${port} runs older code than this geumul; restart \`geumul app\` to pick it up`);
      return { started: false };
    }
    await fetch(`http://${HOST}:${port}/api/stop`, { method: "POST" }).catch(() => {});
    const gone = Date.now() + 5_000;
    while ((await findRunningServer(port, 300)) && Date.now() < gone) await new Promise((r) => setTimeout(r, 100));
  }
  const child = spawn(process.execPath, [BIN, "app", "--background", "--port", String(port)], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    if (await findRunningServer(port, 300)) return { started: true };
    if (child.exitCode !== null) break;
  }
  throw new UsageError(`couldn't start the geumul server on port ${port}; run \`geumul app --port ${port}\` to see why`);
}
