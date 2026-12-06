import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { findRunningServer, HOST, NotBuiltError, startAppServer, type AppServer } from "../src/server/app-server.ts";
import { readRegistry, registerProject } from "../src/registry.ts";

let webDir: string;
let server: AppServer | undefined;

beforeAll(() => {
  // A stand-in for dist/web: a page, a fingerprinted asset, and a secret next door.
  const parent = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
  webDir = path.join(parent, "web");
  mkdirSync(path.join(webDir, "assets"), { recursive: true });
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>geumul</title>");
  writeFileSync(path.join(webDir, "assets", "app-1234.js"), "console.log(1)");
  writeFileSync(path.join(parent, "secret.txt"), "not for the browser");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
});

const get = (path: string, init?: RequestInit) => fetch(new URL(path, server!.url), init);

describe("startAppServer", () => {
  it("listens on 127.0.0.1 only, on the port asked for", async () => {
    server = await startAppServer({ webDir, port: 0 });
    expect(server.url).toBe(`http://${HOST}:${server.port}/`);
    expect(server.port).toBeGreaterThan(0);
  });

  it("serves the app at /", async () => {
    server = await startAppServer({ webDir, port: 0 });
    const res = await get("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    expect(await res.text()).toContain("<title>geumul</title>");
  });

  it("hands every app route to the app, so the router decides (including not-found)", async () => {
    server = await startAppServer({ webDir, port: 0 });
    for (const route of ["/studio/logo", "/library", "/history", "/no/such/page"]) {
      const res = await get(route);
      expect(res.status, route).toBe(200);
      expect(await res.text()).toContain("<title>geumul</title>");
    }
  });

  it("serves assets with their type and a long cache", async () => {
    server = await startAppServer({ webDir, port: 0 });
    const res = await get("/assets/app-1234.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/javascript/);
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await get("/")).headers.get("cache-control")).toBe("no-cache");
  });

  it("answers a missing asset with 404, not the app", async () => {
    server = await startAppServer({ webDir, port: 0 });
    const res = await get("/assets/missing.js");
    expect(res.status).toBe(404);
  });

  it("never serves a file outside the web app's folder", async () => {
    server = await startAppServer({ webDir, port: 0 });
    // fetch() normalizes "..", so send the raw, encoded form a hostile client would.
    for (const p of ["/..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"]) {
      const res = await get(p);
      expect([403, 404], p).toContain(res.status);
      expect(await res.text(), p).not.toContain("not for the browser");
    }
  });

  it("answers the health check with its name and version", async () => {
    server = await startAppServer({ webDir, port: 0, version: "9.9.9" });
    const res = await get("/api/health");
    // stamp: which build it runs, so `geumul render` can tell old code; background: started by render.
    expect(await res.json()).toEqual({ ok: true, name: "geumul", version: "9.9.9", stamp: expect.any(String), background: false });
  });

  it("refuses to write", async () => {
    server = await startAppServer({ webDir, port: 0 });
    expect((await get("/", { method: "POST" })).status).toBe(405);
  });

  it("refuses a request whose Host isn't this server (DNS rebinding)", async () => {
    server = await startAppServer({ webDir, port: 0 });
    const status = await rawStatus(server.port, "/api/projects", { host: `evil.example:${server.port}` });
    expect(status).toBe(421);
    expect(await rawStatus(server.port, "/api/health", { host: `localhost:${server.port}` })).toBe(200);
  });

  it("says the app isn't built when there is nothing to serve", async () => {
    const empty = mkdtempSync(path.join(tmpdir(), "geumul-empty-"));
    await expect(startAppServer({ webDir: empty, port: 0 })).rejects.toBeInstanceOf(NotBuiltError);
  });

  it("is found by findRunningServer, and nothing else is", async () => {
    server = await startAppServer({ webDir, port: 0, version: "1.2.3" });
    expect(await findRunningServer(server.port)).toEqual({ version: "1.2.3", stamp: expect.any(String), background: false });
    const other = http.createServer((_q, r) => r.end("{}")).listen(0, HOST);
    await new Promise((r) => other.once("listening", r));
    try {
      expect(await findRunningServer((other.address() as { port: number }).port)).toBeNull();
    } finally {
      other.close();
    }
  });

  it("fails with EADDRINUSE on a taken port", async () => {
    server = await startAppServer({ webDir, port: 0 });
    await expect(startAppServer({ webDir, port: server.port })).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});

describe("the API", () => {
  const origin = () => server!.url.replace(/\/$/, "");
  beforeEach(() => {
    process.env.GEUMUL_HOME = mkdtempSync(path.join(tmpdir(), "geumul-home-"));
    process.env.GEUMUL_MYCELIUM_THEME = path.join(process.env.GEUMUL_HOME, "theme.json");
  });

  it("lists registered projects, marking missing ones", async () => {
    const work = mkdtempSync(path.join(tmpdir(), "geumul-api-"));
    mkdirSync(path.join(work, "shelf", ".git"), { recursive: true });
    registerProject(path.join(work, "shelf"));
    server = await startAppServer({ webDir, port: 0 });
    const body = (await (await get("/api/projects")).json()) as { projects: unknown[] };
    expect(body.projects).toEqual([expect.objectContaining({ slug: "shelf", name: "shelf", missing: false, scenes: [] })]);
  });

  it("forgets a project only when the app itself asks", async () => {
    const work = mkdtempSync(path.join(tmpdir(), "geumul-api-"));
    mkdirSync(path.join(work, "old", ".git"), { recursive: true });
    registerProject(path.join(work, "old"));
    server = await startAppServer({ webDir, port: 0 });
    // Another website (or no Origin at all) can't make the change.
    expect((await get("/api/projects/old/forget", { method: "POST", headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await get("/api/projects/old/forget", { method: "POST" })).status).toBe(403);
    expect(readRegistry().map((p) => p.slug)).toContain("old");
    // The app's own page can.
    expect((await get("/api/projects/old/forget", { method: "POST", headers: { origin: origin() } })).status).toBe(200);
    expect(readRegistry().map((p) => p.slug)).not.toContain("old");
    expect((await get("/api/projects/old/forget", { method: "POST", headers: { origin: origin() } })).status).toBe(404);
  });

  it("passes on Mycelium's theme file, or answers 204 when there is none", async () => {
    server = await startAppServer({ webDir, port: 0 });
    expect((await get("/api/theme")).status).toBe(204);
    const theme = { name: "Midnight", mode: "dark", colors: { bg: "#0b1020" } };
    writeFileSync(process.env.GEUMUL_MYCELIUM_THEME!, JSON.stringify(theme));
    const res = await get("/api/theme");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(theme);
  });

  it("answers an unknown API route with 404 JSON", async () => {
    server = await startAppServer({ webDir, port: 0 });
    const res = await get("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no route GET /api/nope" });
  });
});

describe("the live socket", () => {
  const open = (url: string, origin: string) =>
    new Promise<{ ws: WebSocket; first: unknown }>((resolve, reject) => {
      const ws = new WebSocket(url, { origin });
      ws.once("message", (data) => resolve({ ws, first: JSON.parse(String(data)) }));
      ws.once("error", reject);
    });

  it("says hello with the version to the app's own page", async () => {
    server = await startAppServer({ webDir, port: 0, version: "0.0.1" });
    const { ws, first } = await open(`ws://${HOST}:${server.port}/api/live`, server.url.replace(/\/$/, ""));
    expect(first).toEqual({ type: "hello", version: "0.0.1" });
    ws.close();
  });

  it("refuses a socket from another origin, or on another path", async () => {
    server = await startAppServer({ webDir, port: 0 });
    await expect(open(`ws://${HOST}:${server.port}/api/live`, "https://evil.example")).rejects.toThrow(/403/);
    await expect(open(`ws://${HOST}:${server.port}/other`, server.url.replace(/\/$/, ""))).rejects.toThrow(/403/);
  });

  it("keeps a socket that answers pings, and drops one that doesn't", async () => {
    server = await startAppServer({ webDir, port: 0, pingMs: 40 });
    const own = server.url.replace(/\/$/, "");
    const live = await open(`ws://${HOST}:${server.port}/api/live`, own);
    // autoPong off: this one hears the pings and never answers.
    const deaf = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://${HOST}:${server!.port}/api/live`, { origin: own, autoPong: false });
      ws.once("message", () => resolve(ws));
      ws.once("error", reject);
    });
    const deafClosed = new Promise((r) => deaf.once("close", r));
    let liveClosed = false;
    live.ws.once("close", () => (liveClosed = true));
    await new Promise((r) => setTimeout(r, 300)); // several sweeps
    await deafClosed;
    expect(liveClosed).toBe(false);
    live.ws.close();
  });

  it("closes open sockets when the server stops", async () => {
    server = await startAppServer({ webDir, port: 0 });
    const { ws } = await open(`ws://${HOST}:${server.port}/api/live`, server.url.replace(/\/$/, ""));
    const closed = new Promise((r) => ws.once("close", r));
    await server.close();
    server = undefined;
    await closed;
  });
});

/** A request with headers fetch() won't let us set (Host). */
function rawStatus(port: number, p: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: HOST, port, path: p, headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
      .on("error", reject);
  });
}
