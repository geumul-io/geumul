// Talking to the geumul server from the CLI. The server is the one writer of
// a project's scenes and assets, and holds the warm renderer, so commands
// that write or render go through it: the one running on the port if it runs
// this code, else one started in the background (it goes away after 15 quiet
// minutes). A server someone started with `geumul app` that runs other code
// is never stopped; a private background server on a free port is used
// instead, and the command says so.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePort } from "./args.ts";
import { UsageError, warn, type Io } from "./output.ts";
import { geumulHome } from "../registry.ts";
import { DEFAULT_PORT, defaultWebDir, findRunningServer, HOST } from "../server/app-server.ts";
import { sourceStamp } from "../server/stamp.ts";

const BIN = fileURLToPath(new URL("../../bin/geumul.mjs", import.meta.url));

/** --port, GEUMUL_PORT, or 5180. */
export function portFrom(flags: Map<string, string | true>): number {
  if (flags.has("port")) return parsePort(flags.get("port") as string);
  return process.env.GEUMUL_PORT ? parsePort(process.env.GEUMUL_PORT) : DEFAULT_PORT;
}

/**
 * Whether writes should skip the server and write here, under the project's
 * lock: GEUMUL_WRITER=local says so, and so does a web app that isn't built
 * (no server can start without it).
 */
export function writeLocally(): boolean {
  return process.env.GEUMUL_WRITER === "local" || !existsSync(path.join(defaultWebDir(), "index.html"));
}

/** A JSON request to the server, as the CLI (no Origin). Resolves to the status and the parsed body. */
export async function call<T>(port: number, route: string, body: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`http://${HOST}:${port}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where a private server is noted, so the next command finds it warm. */
const privateServerFile = () => path.join(geumulHome(), "render-server.json");

/**
 * Which geumul server to use. The one on `port` if it runs this code; a
 * background server there if none is running (or the one there is ours and
 * out of date, which is replaced). A server someone started with `geumul app`
 * that runs other code (another worktree, an older build) is never stopped:
 * the command goes to a private background server on a free port instead, and
 * says so. Only `--camera studio` needs the server Julia has open.
 */
export async function chooseServer(port: number, io: Io, studio: boolean): Promise<{ port: number; started: boolean; note?: string }> {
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
      return { port: noted, started: false, note: `${why}; used a private server on port ${noted}` };
    }
    if (there?.background) await stop(noted);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const free = await freePort();
    if (await startServer(free)) {
      mkdirSync(geumulHome(), { recursive: true });
      writeFileSync(privateServerFile(), JSON.stringify({ port: free }) + "\n");
      return { port: free, started: true, note: `${why}; started a private server on port ${free}` };
    }
  }
  throw new UsageError(`couldn't start a geumul server; run \`geumul app --port ${port}\` to see why`);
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
  await fetch(`http://${HOST}:${port}/api/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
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
