// The local server behind `geumul app`. One runs per user, on 127.0.0.1:5180.
// It serves the built web app, a small JSON API, and a WebSocket the page holds
// open to know the server is there (later, to hear about scene changes).
//
//   GET  /api/health                 { ok, name: "geumul", version }
//   GET  /api/projects               { projects: Project[] }
//   POST /api/projects/:slug/forget  removes a project from the registry
//   GET  /api/theme                  ~/.mycelium/theme.json, or 204 if there's none
//   WS   /api/live                   { type: "hello", version } on connect
//
// Any web page can send requests to 127.0.0.1, so the server checks who is
// asking: the Host header must name this server (stops DNS rebinding), and a
// write or a WebSocket must come from the app's own origin.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { forgetProject, listProjects } from "../registry.ts";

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
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".hdr": "image/vnd.radiance",
  ".txt": "text/plain; charset=utf-8",
};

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

  let port = 0; // known once listening; the request checks below read it
  const hostOk = (req: IncomingMessage) => {
    const host = req.headers.host ?? "";
    return host === `${HOST}:${port}` || host === `localhost:${port}`;
  };
  const originOk = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    return origin === `http://${HOST}:${port}` || origin === `http://localhost:${port}`;
  };

  const server = createServer(async (req, res) => {
    if (!hostOk(req)) return send(res, 421, "text", "wrong host\n");
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    if (url.pathname.startsWith("/api/")) return api(req, res, url);
    return serveStatic(req, res, url);
  });

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /api/health") return json(res, 200, { ok: true, name: "geumul", version });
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
    return json(res, 404, { error: `no route ${route}` });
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
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));
    ws.send(JSON.stringify({ type: "hello", version }));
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
  const address = server.address();
  port = typeof address === "object" && address ? address.port : (opts.port ?? DEFAULT_PORT);
  return {
    url: `http://${HOST}:${port}/`,
    port,
    close: async () => {
      clearInterval(pinger);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    },
  };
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
export async function findRunningServer(port: number, timeoutMs = 800): Promise<{ version: string | null } | null> {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.json()) as { name?: string; version?: string | null };
    return res.ok && body.name === "geumul" ? { version: body.version ?? null } : null;
  } catch {
    return null;
  }
}
