import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, parsePort } from "./args.ts";
import { EXIT, fail, processIo, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import {
  DEFAULT_PORT,
  defaultWebDir,
  findRunningServer,
  HOST,
  NotBuiltError,
  startAppServer,
  type AppServer,
} from "../server/app-server.ts";
import { registerProject } from "../registry.ts";
import { changes, newScene, ScenesProblems, setScene } from "./scene-commands.ts";
import { inspect } from "./inspect-command.ts";
import { config, CONFIG_USAGE } from "./config-command.ts";
import { add, ASSET_USAGE, gc, listAssets, move, ref, remove, restore, tag, versions } from "./asset-commands.ts";
import { render, RENDER_USAGE } from "./render-command.ts";
import { candidates, launchChromium } from "../render/browser.ts";

export const VERSION: string = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

const USAGE = `geumul ${VERSION}: a 3D pipeline for coding agents

usage:
  geumul app [--port <n>] [--json]   serve the geumul web app on 127.0.0.1 and print its URL
  geumul doctor [--json]             check this machine has what geumul needs

  geumul new <name> [--from model.glb]          start scenes/<name>.scene.json; prints its path
  geumul set <scene> <path>=<value> …           change values in a scene, keeping its comments;
                                                 e.g. materials.wire.roughness=0.2 lights.key.color=#fff4e8
  geumul changes <scene> [--since 10m|last]     what changed in a scene, and who changed it

  geumul render <scene|model.glb> [--view iso] [--sheet] [--turntable 8 --swing 35 --gif] …
                                                 a PNG of it, from the studio's own renderer; prints its path
                                                 (\`geumul render --help\` lists every option)
  geumul inspect <scene|model.glb>              the scene or model as text: warnings, tree, sizes, materials

${ASSET_USAGE}

${CONFIG_USAGE}

  A <scene> is its name (the file name without .scene.json) or a path to its file.
  --project <dir> works on another project; --json prints one JSON object.
  geumul --version | --help

One geumul server runs per user, on ${HOST}:${DEFAULT_PORT}. \`geumul app\` starts it and
runs until stopped (Ctrl-C), or prints its URL if it is already running.
--port 0 picks any free port.

Any geumul command run inside a git repository adds that repository to the
project list (~/.geumul/projects.json).
`;

export interface RunOptions {
  io?: Io;
  /** The folder the command runs in; its git repository is registered as a project. */
  cwd?: string;
  /** Called with the running server, so a caller (a test) can stop it. */
  onServer?: (server: AppServer) => void;
}

/** Runs one command and returns its exit code. `app` returns once it is serving. */
export async function main(
  argv: string[],
  { io = processIo, onServer, cwd = process.cwd() }: RunOptions = {},
): Promise<ExitCode> {
  const [command, ...rest] = argv;
  try {
    if (command && !command.startsWith("-") && command !== "help") register(cwd, io);
    switch (command) {
      case "app":
        return await app(rest, io, onServer);
      case "doctor":
        return await doctor(rest, io);
      case "new":
        return newScene(rest, io, cwd);
      case "set":
        return await setScene(rest, io, cwd);
      case "changes":
        return changes(rest, io, cwd);
      case "render":
        if (rest.includes("--help") || rest.includes("-h")) {
          io.out(RENDER_USAGE);
          return EXIT.ok;
        }
        return await render(rest, io, cwd);
      case "inspect":
        return inspect(rest, io, cwd);
      case "add":
        return await add(rest, io, cwd);
      case "assets":
        return await listAssets(rest, io, cwd);
      case "versions":
        return versions(rest, io, cwd);
      case "config":
        return config(rest, io, cwd);
      case "ref":
        return ref(rest, io, cwd);
      case "restore":
        return await restore(rest, io, cwd);
      case "tag":
      case "untag":
        return await tag(rest, io, cwd, command === "untag");
      case "mv":
        return await move(rest, io, cwd);
      case "rm":
        return await remove(rest, io, cwd);
      case "gc":
        return await gc(rest, io, cwd);
      case "--version":
      case "-v":
        io.out(VERSION);
        return EXIT.ok;
      case undefined:
      case "--help":
      case "-h":
      case "help":
        io.out(USAGE.trimEnd());
        return EXIT.ok;
      default:
        throw new UsageError(`unknown command "${command}"; run \`geumul --help\``);
    }
  } catch (e) {
    if (e instanceof ScenesProblems) {
      for (const line of e.lines) fail(io, EXIT.usage, line);
      return EXIT.usage;
    }
    if (e instanceof UsageError || e instanceof NotBuiltError) return fail(io, EXIT.usage, e.message);
    if (process.env.GEUMUL_DEBUG) io.err(String((e as Error).stack ?? e));
    return fail(io, EXIT.engine, (e as Error).message ?? String(e));
  }
}

/** Adds the current repository to the project list. Never fails the command. */
function register(cwd: string, io: Io): void {
  try {
    registerProject(cwd);
  } catch (e) {
    warn(io, `couldn't add this project to the project list: ${(e as Error).message}`);
  }
}

async function app(argv: string[], io: Io, onServer?: (s: AppServer) => void): Promise<ExitCode> {
  const t0 = performance.now();
  // --background: started by `geumul render`, so it goes away after 15 quiet minutes (GEUMUL_IDLE_MS).
  const { args, flags } = parseArgs(argv, { valued: ["port"], bare: ["json", "background"] });
  if (args.length) throw new UsageError(`app takes no arguments, got "${args[0]}"`);
  const port = flags.has("port") ? parsePort(flags.get("port") as string) : DEFAULT_PORT;
  const report = (url: string, ms: number, reused: boolean) => {
    if (flags.has("json")) io.out(JSON.stringify({ url, port: Number(new URL(url).port), reused, ms: Math.round(ms) }));
    else io.out(url);
    timing(io, "app", ms, ...(reused ? ["already running"] : []), url);
  };

  // One server per user: if geumul is already up on this port, use it.
  if (port !== 0) {
    const running = await findRunningServer(port);
    if (running) {
      if (running.version && running.version !== VERSION) {
        warn(io, `the running server is geumul ${running.version}, this is ${VERSION}; stop it to start this one`);
      }
      report(`http://${HOST}:${port}/`, performance.now() - t0, true);
      return EXIT.ok;
    }
  }

  let server: AppServer;
  try {
    const background = flags.has("background");
    server = await startAppServer({
      port,
      version: VERSION,
      idleMs: background ? Number(process.env.GEUMUL_IDLE_MS ?? 15 * 60 * 1000) : undefined,
      onIdle: background ? () => void server.close().then(() => process.exit(0)) : undefined,
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw new UsageError(`port ${port} is in use by something other than geumul; pass --port <n>, or --port 0 for any free port`);
    }
    throw e;
  }
  onServer?.(server);
  // Ctrl-C or a kill: close the browser and the server, then go.
  if (!onServer) {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.once(signal, () => {
        const done = () => process.exit(signal === "SIGINT" ? 130 : 0);
        setTimeout(done, 3000).unref();
        void server.close().then(done, done);
      });
    }
  }
  report(server.url, performance.now() - t0, false);
  return EXIT.ok;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** What geumul needs: Node, the built web app, and a headless browser for `render`. Blender comes with `--quality final`. */
async function doctor(argv: string[], io: Io): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: [], bare: ["json"] });
  if (args.length) throw new UsageError(`doctor takes no arguments, got "${args[0]}"`);

  const [major, minor] = process.versions.node.split(".").map(Number);
  const webDir = defaultWebDir();
  const checks: Check[] = [
    {
      name: "node",
      ok: major > 22 || (major === 22 && minor >= 22),
      detail: `v${process.versions.node} (needs 22.22 or later)`,
    },
    {
      name: "web app",
      ok: existsSync(path.join(webDir, "index.html")),
      detail: existsSync(path.join(webDir, "index.html")) ? `built, in ${webDir}` : "not built; run `npm run build`",
    },
  ];
  // The browser: launched, not just found, since a Chromium that can't start is no use.
  const tb = performance.now();
  try {
    const { browser, which } = await launchChromium();
    const version = browser.version();
    await browser.close();
    checks.push({ name: "browser", ok: true, detail: `${which === "chromium-headless-shell" || which === "chromium" ? `Playwright's ${which}` : which} ${version}, starts in ${Math.round(performance.now() - tb)}ms` });
  } catch (e) {
    const found = candidates();
    checks.push({ name: "browser", ok: false, detail: `${found.length ? `found ${found[0]} but it didn't start` : "none found"}; \`npx playwright install chromium-headless-shell\`, or set GEUMUL_CHROMIUM (${(e as Error).message.split("\n")[0].slice(0, 120)})` });
  }
  const failed = checks.filter((c) => !c.ok).length;
  if (flags.has("json")) io.out(JSON.stringify({ ok: failed === 0, checks }));
  else {
    const width = Math.max(...checks.map((c) => c.name.length));
    for (const c of checks) io.out(`${c.ok ? "ok  " : "FAIL"}  ${c.name.padEnd(width)}  ${c.detail}`);
    io.out("not checked yet: Blender (it arrives with render --quality final)");
  }
  timing(io, "doctor", performance.now() - t0, failed ? `${failed} failed` : "all ok");
  return failed ? EXIT.check : EXIT.ok;
}
