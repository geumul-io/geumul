// The local server behind `geumul app`. One runs per user, on 127.0.0.1:5180.
// It serves the built web app, a small JSON API, and a WebSocket the page holds
// open to know the server is there and to hear about scene changes.
//
//   GET  /api/health                              { ok, name: "geumul", version }
//   GET  /api/projects                            { projects: Project[] }
//   POST /api/projects/:slug/forget               removes a project from the registry
//   GET  /api/projects/:slug/scenes/:scene        the scene as the page gets it (ScenePush)
//   POST /api/projects/:slug/scenes/:scene/set    { edits: [{ path, value }] }, as Julia
//   GET  /api/projects/:slug/files/<path>         a GLB, texture or HDRI from the project
//   GET  /api/theme                               ~/.mycelium/theme.json, or 204 if there's none
//   GET  /api/projects/:slug/scenes/:scene/tile   ?variant=&theme=light|dark&size=64|256|512: a clean PNG
//                                                 of the scene or a variant, from the render engine (cached)
//   GET  /api/inbox                               { items: InboxItem[] } across projects (see inbox.ts)
//   POST /api/inbox/:slug/:id/answer              { verdict, variant?, note? }: Julia's answer
//   POST /api/render                              `geumul render`'s work (see render/jobs.ts)
//   WS   /api/live                                { type: "hello", version } on connect; then
//        send { type: "watch", project, scene } to get ScenePush and LogPush messages, and
//        { type: "camera", project, scene, position, target, fov } as Julia's camera moves.
//        The server sends { type: "inbox" } whenever an inbox item is added or changes.
//
// Any web page can send requests to 127.0.0.1, so the server checks who is
// asking: the Host header must name this server (stops DNS rebinding), and a
// write or a WebSocket must come from the app's own origin.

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
import { render as runRender, renderTile, RenderInputError, type RenderOptions, type RenderTarget } from "../render/jobs.ts";
import { allItems, answer as answerItem, InboxError } from "../inbox.ts";
import { loadScene } from "../scene/files.ts";
import { createHash } from "node:crypto";
import { registerProject } from "../registry.ts";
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

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".bin": "application/octet-stream",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".hdr": "image/vnd.radiance",
  ".txt": "text/plain; charset=utf-8",
};

/** What the page may fetch from a project: what a scene can name, and nothing else. */
const PROJECT_FILE_TYPES = new Set([".glb", ".gltf", ".bin", ".png", ".jpg", ".jpeg", ".webp", ".hdr"]);

/** The most a request body may be: edits are small. */
const MAX_BODY = 64 * 1024;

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
  /** For tests: how often to look for inbox changes while a page is open. */
  inboxPollMs?: number;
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

  let port = 0; // known once listening; the request checks below read it
  const hostOk = (req: IncomingMessage) => {
    const host = req.headers.host ?? "";
    return host === `${HOST}:${port}` || host === `localhost:${port}`;
  };
  const originOk = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    return origin === `http://${HOST}:${port}` || origin === `http://localhost:${port}`;
  };
  // The CLI sends no Origin; a browser always does on a POST, so a request with
  // none comes from a program on this machine, which could run geumul anyway.
  const localOk = (req: IncomingMessage) => req.headers.origin === undefined || originOk(req);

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
      if (!String(req.headers["content-type"]).startsWith("application/json")) return json(res, 415, { error: "send JSON" });
      return renderRoute(req, res);
    }
    if (route === "GET /api/inbox") return json(res, 200, { items: inboxItems() });
    const answerRoute = url.pathname.match(/^\/api\/inbox\/([^/]+)\/([0-9a-f]{8})\/answer$/);
    if (answerRoute && req.method === "POST") {
      if (!originOk(req)) return json(res, 403, { error: "answers come from the geumul app only" });
      const project = readRegistry().find((p) => p.slug === decodeURIComponent(answerRoute[1]));
      if (!project) return json(res, 404, { error: "no such project" });
      try {
        const item = answerItem(project.path, answerRoute[2], JSON.parse(await readBody(req)) as Record<string, unknown>);
        inboxChanged();
        return json(res, 200, { item });
      } catch (e) {
        if (e instanceof InboxError) return json(res, 422, { error: e.message });
        if (e instanceof SyntaxError) return json(res, 400, { error: "the body isn't JSON" });
        if (e instanceof BadRequest) return json(res, 400, { error: e.message });
        return json(res, 500, { error: (e as Error).message });
      }
    }
    const tile = url.pathname.match(/^\/api\/projects\/([^/]+)\/scenes\/([^/]+)\/tile$/);
    if (tile && req.method === "GET") return tileRoute(req, res, decodeURIComponent(tile[1]), decodeURIComponent(tile[2]), url.searchParams);
    const scene = url.pathname.match(/^\/api\/projects\/([^/]+)\/scenes\/([^/]+)(\/set)?$/);
    if (scene) {
      const [slug, name] = [decodeURIComponent(scene[1]), decodeURIComponent(scene[2])];
      try {
        if (!scene[3] && req.method === "GET") return json(res, 200, hub.snapshot(slug, name));
        if (scene[3] && req.method === "POST") {
          if (!originOk(req)) return json(res, 403, { error: "writes come from the geumul app only" });
          const edits = parseEdits(await readBody(req));
          try {
            return json(res, 200, hub.write(slug, name, edits, "julia"));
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

  /** Rendered tiles, by scene, variant, theme, size and what the scene was when drawn. */
  const tiles = new Map<string, Promise<Buffer>>();
  const TILE_SIZES = new Set([64, 256, 512]);

  async function tileRoute(req: IncomingMessage, res: ServerResponse, slug: string, name: string, q: URLSearchParams) {
    // An <img> on another site may point here; it may not make us render.
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") return send(res, 403);
    const size = Number(q.get("size") ?? 256);
    const theme = q.get("theme") ?? "dark";
    const variant = q.get("variant") || undefined;
    if (!TILE_SIZES.has(size) || (theme !== "light" && theme !== "dark")) return json(res, 400, { error: "size is 64, 256 or 512; theme is light or dark" });
    const project = readRegistry().find((p) => p.slug === slug);
    const ref = project && findScene(project.path, name);
    if (!project || !ref) return json(res, 404, { error: `no scene "${name}" in ${slug}` });
    // What the picture depends on: the file's contents and the files it names.
    let loaded;
    try {
      loaded = loadScene(project.path, ref);
    } catch {
      return json(res, 404, { error: `no scene "${name}" in ${slug}` });
    }
    const print = createHash("sha1").update(JSON.stringify(loaded.raw)).update(loaded.files.map((f) => `${f.file}:${f.mtime}`).join()).digest("hex");
    const key = [slug, name, variant ?? "", theme, size, print].join("|");
    let png = tiles.get(key);
    if (!png) {
      engine ??= new RenderEngine(`http://${HOST}:${port}/`);
      png = renderTile(engine, { kind: "scene", root: project.path, slug, ref }, { variant, theme, size });
      tiles.set(key, png);
      png.catch(() => tiles.delete(key));
      // Keep the newest few hundred.
      if (tiles.size > 300) tiles.delete(tiles.keys().next().value!);
    }
    try {
      const body = await png;
      res.writeHead(200, { "content-type": TYPES[".png"], "cache-control": "no-cache" });
      res.end(body);
    } catch (e) {
      if (e instanceof SceneError || e instanceof RenderInputError) return json(res, 422, { error: e.message.split("\n")[0] });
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
    try {
      const body = await readFile(target);
      res.writeHead(200, {
        "content-type": TYPES[path.extname(target).toLowerCase()] ?? "application/octet-stream",
        // The page asks with ?v=<mtime>, so a changed file is a new URL.
        "cache-control": "no-cache",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      send(res, 404, "text", "not found\n");
    }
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
    try {
      const body = await readFile(target);
      res.writeHead(200, {
        "content-type": TYPES[path.extname(target)] ?? "application/octet-stream",
        // Vite fingerprints everything under assets/; the page itself must not stick.
        "cache-control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      send(res, 404, "text", "not found\n");
    }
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
    const sendJson = (m: HubMessage | Record<string, unknown>) => {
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
      }
    });
    ws.on("close", () => unwatch?.());
  });
  // The inbox: items are files any geumul command may write, so look for
  // changes while a page is open, and tell every page at once.
  let inboxPrint = "";
  const inboxItems = () => allItems().map(({ root: _root, ...item }) => item);
  const inboxChanged = () => {
    const items = inboxItems();
    const print = JSON.stringify(items.map((i) => [i.project, i.id, i.state, i.ask]));
    if (print === inboxPrint) return;
    inboxPrint = print;
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "inbox" }));
  };
  const inboxWatch = setInterval(() => {
    if (!wss.clients.size) return;
    try {
      inboxChanged();
    } catch {
      // a project folder mid-move; next time
    }
  }, opts.inboxPollMs ?? 1000);
  inboxWatch.unref();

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
      clearInterval(inboxWatch);
      clearTimeout(idleTimer);
      hub.close();
      await engine?.close();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    },
  };
}

class BadRequest extends Error {}

const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));

function parseCamera(m: { position?: unknown; target?: unknown; fov?: unknown }): StudioCamera | undefined {
  if (!isVec3(m.position) || !isVec3(m.target) || typeof m.fov !== "number" || !(m.fov > 1 && m.fov < 179)) return undefined;
  return { position: m.position, target: m.target, fov: m.fov };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new BadRequest("the request is too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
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

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": TYPES[".json"], "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function send(res: ServerResponse, status: number, type?: "text", body?: string) {
  res.writeHead(status, type ? { "content-type": TYPES[".txt"] } : {});
  res.end(body);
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
