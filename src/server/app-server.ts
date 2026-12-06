// The local server behind `geumul app`. One runs per user, on 127.0.0.1:5180.
// It serves the built web app, a small JSON API, and a WebSocket the page holds
// open to know the server is there and to hear about scene changes.
//
//   GET  /api/health                              { ok, name: "geumul", version, stamp, background }
//   POST /api/stop                                stops a server `geumul render` started in the background
//   GET  /api/projects                            { projects: Project[] }
//   POST /api/projects/:slug/forget               removes a project from the registry
//   GET  /api/projects/:slug/scenes/:scene        the scene as the page gets it (ScenePush)
//   POST /api/projects/:slug/scenes/:scene/set    { edits: [{ path, value }] }: as Julia from the app, as the
//                                                 agent from the CLI (`geumul set`); the server is the one writer
//   GET  /api/projects/:slug/files/<path>         a GLB, texture, HDRI or video from the project
//   …/assets, …/objects, …/thumbs                 a project's assets and versions: see asset-routes.ts
//   GET  /api/theme                               ~/.mycelium/theme.json, or 204 if there's none
//   POST /api/render                              `geumul render`'s work (see render/jobs.ts)
//   WS   /api/live                                { type: "hello", version } on connect; then
//        send { type: "watch", project, scene } to get ScenePush and LogPush messages, and
//        { type: "camera", project, scene, position, target, fov } as Julia's camera moves;
//        { type: "watch-assets", project } to get AssetPush messages as the project's assets change
//        (or projects: [slug, …], or all: true, for a page that spans projects, such as the Library)
//
// Files (the app's and a project's) are sent with Accept-Ranges, and a Range
// request gets 206, so a <video> can seek.
//
// Any web page can send requests to 127.0.0.1, so the server checks who is
// asking: the Host header must name this server (stops DNS rebinding), a
// WebSocket must come from the app's own origin, and a write from that origin
// or from none (the CLI: a browser always sends one).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { forgetProject, listProjects, readRegistry } from "../registry.ts";
import { parsePath } from "../scene/paths.ts";
import { inside, SceneError } from "../scene/files.ts";
import { SceneHub, SceneNotFound, type HubMessage } from "./scene-hub.ts";
import { sourceStamp } from "./stamp.ts";
import { NoBrowserError } from "../render/browser.ts";
import { RenderEngine } from "../render/engine.ts";
import { render as runRender, RenderInputError, type RenderOptions, type RenderTarget } from "../render/jobs.ts";
import { registerProject } from "../registry.ts";
import { BadRequest, isJson, json, readBody, send, sendFile } from "./http.ts";
import { assetRoutes, type AssetPush } from "./asset-routes.ts";

export { parseRange } from "./http.ts";
import { resolveScene as findScene } from "../scene/files.ts";
import type { StudioCamera } from "../scene/render-types.ts";

export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 5180;

/** Where `npm run build` puts the web app. GEUMUL_WEB_DIR overrides it. */
export function defaultWebDir(): string {
  return process.env.GEUMUL_WEB_DIR ?? fileURLToPath(new URL("../../dist/web/", import.meta.url));
}

/** Mycelium's theme file, which geumul follows so the two apps match. */
export function myceliumThemePath(): string {
  return process.env.GEUMUL_MYCELIUM_THEME ?? path.join(homedir(), ".mycelium", "theme.json");
}


/** What the page may fetch from a project: what a scene can name, and nothing else. */
const PROJECT_FILE_TYPES = new Set([".glb", ".gltf", ".bin", ".png", ".jpg", ".jpeg", ".webp", ".hdr", ".gif", ".mp4", ".webm"]);

/** How often the server pings each open page, so a dead socket is noticed. */
const PING_MS = 15_000;

export interface AppServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

export interface AppServerOptions {
  webDir?: string;
  port?: number;
  version?: string;
  /** For tests: how often to ping each page. */
  pingMs?: number;
  /**
   * Calls `onIdle` once no page has been open and no request has come for this
   * long. A server `geumul render` started in the background uses it to go away.
   */
  idleMs?: number;
  onIdle?: () => void;
}

/** Thrown when the web app hasn't been built, so there is nothing to serve. */
export class NotBuiltError extends Error {}

export async function startAppServer(opts: AppServerOptions = {}): Promise<AppServer> {
  const root = path.resolve(opts.webDir ?? defaultWebDir());
  const index = path.join(root, "index.html");
  try {
    await stat(index);
  } catch {
    throw new NotBuiltError(`the web app isn't built (no ${index}); run \`npm run build\` first`);
  }
  const version = opts.version ?? null;
  const stamp = sourceStamp(root);
  const background = !!opts.onIdle;
  const hub = new SceneHub();
  /** Julia's camera in each scene the studio has open, by "<slug>/<scene>". */
  const cameras = new Map<string, StudioCamera>();
  let engine: RenderEngine | undefined;
  const assets = assetRoutes({
    localOk: (req) => localOk(req),
    cliOk: (req) => cliOk(req),
    engine: () => (engine ??= new RenderEngine(`http://${HOST}:${port}/`)),
    baseUrl: () => `http://${HOST}:${port}/`,
  });

  let port = 0; // known once listening; the request checks below read it
  const hostOk = (req: IncomingMessage) => {
    const host = req.headers.host ?? "";
    return host === `${HOST}:${port}` || host === `localhost:${port}`;
  };
  // The app's own page: its exact origin ("null", from a sandboxed frame or a
  // file, never matches), and, when the browser says, from the same origin.
  const originOk = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    const site = req.headers["sec-fetch-site"];
    return (origin === `http://${HOST}:${port}` || origin === `http://localhost:${port}`) && (site === undefined || site === "same-origin");
  };
  // The CLI: no Origin and no Sec-Fetch-Site (or "none", a typed URL). A browser
  // sends Sec-Fetch-Site on every request and Origin on every POST, so no page
  // (a form, a fetch, a sandboxed iframe) passes as the CLI. What does is a
  // program on this machine, which could run geumul anyway.
  const cliOk = (req: IncomingMessage) => {
    const site = req.headers["sec-fetch-site"];
    return req.headers.origin === undefined && (site === undefined || site === "none");
  };
  const localOk = (req: IncomingMessage) => cliOk(req) || originOk(req);

  // Idle: no page connected and no request for opts.idleMs.
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    if (!opts.idleMs || !opts.onIdle) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => (wss.clients.size ? touch() : opts.onIdle!()), opts.idleMs);
    idleTimer.unref?.();
  };

  const server = createServer(async (req, res) => {
    touch();
    if (!hostOk(req)) return send(res, 421, "text", "wrong host\n");
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    if (url.pathname.startsWith("/api/")) return api(req, res, url);
    return serveStatic(req, res, url);
  });

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /api/health") return json(res, 200, { ok: true, name: "geumul", version, stamp, background });
    // Only a server `geumul render` started in the background stops on request; Julia's own runs until she stops it.
    if (route === "POST /api/stop") {
      if (!localOk(req) || !background) return json(res, 403, { error: "only a background server stops on request" });
      if (!isJson(req)) return json(res, 415, { error: "send JSON" });
      json(res, 200, { ok: true });
      setTimeout(() => opts.onIdle!(), 10);
      return;
    }
    if (route === "GET /api/projects") {
      try {
        return json(res, 200, { projects: listProjects() });
      } catch (e) {
        return json(res, 500, { error: (e as Error).message });
      }
    }
    if (route === "GET /api/theme") {
      try {
        const text = await readFile(myceliumThemePath(), "utf8");
        // Passed on as data; the page checks it (parseCustomTheme) before using it.
        return json(res, 200, JSON.parse(text));
      } catch {
        return send(res, 204);
      }
    }
    const forget = url.pathname.match(/^\/api\/projects\/([^/]+)\/forget$/);
    if (forget && req.method === "POST") {
      if (!originOk(req)) return json(res, 403, { error: "writes come from the geumul app only" });
      return forgetProject(decodeURIComponent(forget[1]))
        ? json(res, 200, { ok: true })
        : json(res, 404, { error: "no such project" });
    }
    if (route === "POST /api/render") {
      if (!localOk(req)) return json(res, 403, { error: "renders are asked for by the geumul CLI only" });
      if (!isJson(req)) return json(res, 415, { error: "send JSON" });
      return renderRoute(req, res);
    }
    const scene = url.pathname.match(/^\/api\/projects\/([^/]+)\/scenes\/([^/]+)(\/set)?$/);
    if (scene) {
      const [slug, name] = [decodeURIComponent(scene[1]), decodeURIComponent(scene[2])];
      try {
        if (!scene[3] && req.method === "GET") return json(res, 200, hub.snapshot(slug, name));
        if (scene[3] && req.method === "POST") {
          // The studio (Julia) or the CLI (an agent's `geumul set`): never another site.
          if (!localOk(req)) return json(res, 403, { error: "writes come from the geumul app or CLI only" });
          if (!isJson(req)) return json(res, 415, { error: "send JSON" });
          const edits = parseEdits(await readBody(req));
          try {
            return json(res, 200, hub.write(slug, name, edits, cliOk(req) ? "agent" : "julia"));
          } catch (e) {
            if (e instanceof SceneError || e instanceof SceneNotFound) throw e;
            // The writer couldn't place an edit (an index into a missing list).
            return json(res, 422, { errors: [(e as Error).message] });
          }
        }
      } catch (e) {
        if (e instanceof SceneNotFound) return json(res, 404, { error: e.message });
        if (e instanceof SceneError) return json(res, 422, { errors: e.message.split("\n") });
        if (e instanceof BadRequest) return json(res, 400, { error: e.message });
        return json(res, 500, { error: (e as Error).message });
      }
    }
    if (await assets.handle(req, res, url)) return;
    const file = url.pathname.match(/^\/api\/projects\/([^/]+)\/files\/(.+)$/);
    if (file && (req.method === "GET" || req.method === "HEAD")) return serveProjectFile(req, res, file[1], file[2]);
    return json(res, 404, { error: `no route ${route}` });
  }

  /**
   * `{ root, target, cwd, options }`: the project's folder, the scene (a name or
   * path) or model to render, the folder `geumul render` ran in, and its flags.
   */
  async function renderRoute(req: IncomingMessage, res: ServerResponse) {
    const t0 = performance.now();
    let body: { root?: unknown; target?: unknown; cwd?: unknown; options?: RenderOptions };
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return json(res, 400, { error: e instanceof BadRequest ? e.message : "the body isn't JSON" });
    }
    const { root, target, cwd, options } = body;
    if (typeof root !== "string" || typeof target !== "string" || typeof cwd !== "string" || !options) {
      return json(res, 400, { error: "send { root, target, cwd, options }" });
    }
    const project = registerProject(root);
    if (!project) return json(res, 422, { error: `${root} isn't in a project (no git repository above it)` });
    let what: RenderTarget;
    if (/\.(glb|gltf)$/i.test(target)) {
      const file = path.resolve(cwd, target);
      if (!inside(project.path, file)) return json(res, 422, { error: `${target} is outside the project; copy it in first` });
      if (!existsSync(file)) return json(res, 422, { error: `no such file ${target}` });
      what = { kind: "model", root: project.path, slug: project.slug, file };
    } else {
      const ref = findScene(project.path, target, cwd);
      if (!ref) return json(res, 422, { error: `no scene "${target}" in ${project.slug}` });
      what = { kind: "scene", root: project.path, slug: project.slug, ref };
    }
    engine ??= new RenderEngine(`http://${HOST}:${port}/`);
    try {
      const studio = what.kind === "scene" ? cameras.get(`${project.slug}/${what.ref.name}`) : undefined;
      const out = await runRender(engine, what, options, studio);
      return json(res, 200, { ...out, ms: Math.round(performance.now() - t0), browser: engine.status().which });
    } catch (e) {
      if (e instanceof SceneError) return json(res, 422, { errors: e.message.split("\n") });
      if (e instanceof RenderInputError) return json(res, 422, { error: e.message });
      if (e instanceof NoBrowserError) return json(res, 503, { error: e.message });
      return json(res, 500, { error: `the renderer failed: ${(e as Error).message.split("\n")[0]}` });
    }
  }

  async function serveProjectFile(req: IncomingMessage, res: ServerResponse, slugPart: string, relPart: string) {
    let slug: string, rel: string;
    try {
      slug = decodeURIComponent(slugPart);
      rel = decodeURIComponent(relPart);
    } catch {
      return send(res, 400);
    }
    const project = readRegistry().find((p) => p.slug === slug);
    if (!project) return json(res, 404, { error: `no project "${slug}"` });
    const segments = rel.split("/");
    // Hidden folders (.git, .env) stay hidden; .geumul is where builds land.
    if (segments.some((s) => s === "" || s === "." || s === ".." || (s.startsWith(".") && s !== ".geumul"))) return send(res, 403);
    const target = path.join(project.path, ...segments);
    if (!PROJECT_FILE_TYPES.has(path.extname(target).toLowerCase()) || !inside(project.path, target)) return send(res, 403);
    // The page asks with ?v=<mtime>, so a changed file is a new URL.
    return sendFile(req, res, target, { "cache-control": "no-cache" });
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" }).end();
      return;
    }
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400);
    }
    const file = path.join(root, rel);
    // Never serve anything outside the web app's folder.
    if (file !== root && !file.startsWith(root + path.sep)) return send(res, 403);

    // A path with no extension is a page in the app (/studio/geumul/logo): hand
    // it the app, and let the router decide, including "not found". A missing
    // file with an extension is a real 404, so a broken asset shows as one.
    const target = path.extname(file) === "" ? index : file;
    // Vite fingerprints everything under assets/; the page itself must not stick.
    return sendFile(req, res, target, { "cache-control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" });
  }

  // The live socket. Today it only says hello and keeps the line alive; the
  // page's "live" dot is this socket being open.
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const { pathname } = new URL(req.url ?? "/", `http://${HOST}`);
    if (pathname !== "/api/live" || !hostOk(req) || !originOk(req)) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    // With noServer, nothing emits "connection" unless this callback does.
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  // A socket that hasn't answered the last ping by the next one is dead.
  const alive = new WeakSet<object>();
  wss.on("connection", (ws) => {
    touch();
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));
    ws.send(JSON.stringify({ type: "hello", version }));
    // One scene per page: a new watch replaces the last.
    let unwatch: (() => void) | undefined;
    let unwatchAssets: (() => void) | undefined;
    const sendJson = (m: HubMessage | AssetPush | Record<string, unknown>) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    };
    ws.on("message", (data) => {
      let msg: { type?: string; project?: unknown; scene?: unknown; position?: unknown; target?: unknown; fov?: unknown };
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type === "watch" && typeof msg.project === "string" && typeof msg.scene === "string") {
        unwatch?.();
        unwatch = undefined;
        try {
          unwatch = hub.subscribe(msg.project, msg.scene, sendJson);
        } catch (e) {
          sendJson({ type: "scene-missing", project: msg.project, scene: msg.scene, error: (e as Error).message });
        }
      } else if (msg.type === "camera" && typeof msg.project === "string" && typeof msg.scene === "string") {
        const cam = parseCamera(msg);
        if (cam) cameras.set(`${msg.project}/${msg.scene}`, cam);
      } else if (msg.type === "unwatch") {
        unwatch?.();
        unwatch = undefined;
      } else if (msg.type === "watch-assets" && watchedProjects(msg)) {
        // One watch per page; a new one replaces it. It may span projects (the Library does).
        unwatchAssets?.();
        unwatchAssets = assets.watch(watchedProjects(msg)!, sendJson);
      } else if (msg.type === "unwatch-assets") {
        unwatchAssets?.();
        unwatchAssets = undefined;
      }
    });
    ws.on("close", () => {
      unwatch?.();
      unwatchAssets?.();
    });
  });
  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, opts.pingMs ?? PING_MS);
  pinger.unref();

  await listen(server, opts.port ?? DEFAULT_PORT);
  touch();
  const address = server.address();
  port = typeof address === "object" && address ? address.port : (opts.port ?? DEFAULT_PORT);
  return {
    url: `http://${HOST}:${port}/`,
    port,
    close: async () => {
      clearInterval(pinger);
      clearTimeout(idleTimer);
      hub.close();
      assets.close();
      await engine?.close();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    },
  };
}


const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));

/** What a watch-assets message asks for: "all", a list of project slugs, or undefined for neither. */
function watchedProjects(m: { project?: unknown; projects?: unknown; all?: unknown }): string[] | "all" | undefined {
  if (m.all === true) return "all";
  if (typeof m.project === "string") return [m.project];
  if (Array.isArray(m.projects) && m.projects.length <= 1000 && m.projects.every((p) => typeof p === "string")) return m.projects as string[];
  return undefined;
}

function parseCamera(m: { position?: unknown; target?: unknown; fov?: unknown }): StudioCamera | undefined {
  if (!isVec3(m.position) || !isVec3(m.target) || typeof m.fov !== "number" || !(m.fov > 1 && m.fov < 179)) return undefined;
  return { position: m.position, target: m.target, fov: m.fov };
}


/** `{ edits: [{ path: "lights.key.intensity" | [..], value }] }` from the page. */
function parseEdits(body: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new BadRequest("the body isn't JSON");
  }
  const edits = (parsed as { edits?: unknown })?.edits;
  if (!Array.isArray(edits) || !edits.length) throw new BadRequest("send { edits: [{ path, value }] }");
  return edits.map((e: { path?: unknown; value?: unknown }) => {
    if (typeof e?.path === "string") {
      try {
        return { path: parsePath(e.path), value: e.value };
      } catch (err) {
        throw new BadRequest((err as Error).message);
      }
    }
    if (Array.isArray(e?.path) && e.path.every((x) => typeof x === "string" || typeof x === "number")) return { path: e.path as (string | number)[], value: e.value };
    throw new BadRequest("each edit needs a path");
  });
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/**
 * Asks whether a geumul server already answers on `port`. Resolves to its
 * health reply, or null when nothing answers or something else does.
 */
export interface RunningServer {
  version: string | null;
  /** Which build it runs (see stamp.ts); null for a server too old to say. */
  stamp: string | null;
  /** Started by `geumul render`, so it may be restarted on newer code. */
  background: boolean;
}

export async function findRunningServer(port: number, timeoutMs = 800): Promise<RunningServer | null> {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.json()) as { name?: string; version?: string | null; stamp?: string; background?: boolean };
    return res.ok && body.name === "geumul" ? { version: body.version ?? null, stamp: body.stamp ?? null, background: !!body.background } : null;
  } catch {
    return null;
  }
}
