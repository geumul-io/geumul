// Who may write: the app's own page, or the CLI. The CLI sends no Origin and
// no Sec-Fetch-Site, and a browser always sends both on a POST, so no page
// (another site, a form, a sandboxed iframe) can pass as either.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerProject } from "../src/registry.ts";
import { startAppServer, type AppServer } from "../src/server/app-server.ts";

let server: AppServer;
let root: string;
let slug: string;
let own: string;

beforeAll(async () => {
  const webDir = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html>");
  root = mkdtempSync(path.join(tmpdir(), "geumul-checks-"));
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(root, "scenes"));
  writeFileSync(path.join(root, "scenes", "logo.scene.json"), JSON.stringify({ geumul: 1, objects: { o: { build: { primitive: "box" } } } }));
  writeFileSync(path.join(root, "a.glb"), "a");
  slug = registerProject(root)!.slug;
  server = await startAppServer({ webDir, port: 0 });
  own = server.url.replace(/\/$/, "");
});
afterAll(() => server.close());

const routes = () => [
  { name: "a scene edit", path: `/api/projects/${slug}/scenes/logo/set`, body: { edits: [{ path: "objects.o.at", value: [1, 0, 0] }] } },
  { name: "an asset write", path: `/api/projects/${slug}/assets/add`, body: { files: [path.join(root, "a.glb")] } },
  { name: "a render", path: "/api/render", body: {} },
];

const post = (p: string, body: unknown, headers: Record<string, string>) =>
  fetch(new URL(p, server.url), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe.each(["a scene edit", "an asset write", "a render"])("%s", (which) => {
  const route = () => routes().find((r) => r.name === which)!;

  it.each([
    ["Origin: null (a sandboxed iframe, a file)", { origin: "null" }],
    ["another site's Origin", { origin: "https://evil.example" }],
    ["no Origin, Sec-Fetch-Site: cross-site", { "sec-fetch-site": "cross-site" }],
    ["no Origin, Sec-Fetch-Site: same-site", { "sec-fetch-site": "same-site" }],
    ["no Origin, Sec-Fetch-Site: same-origin", { "sec-fetch-site": "same-origin" }],
    ["the app's Origin, but Sec-Fetch-Site: cross-site", { origin: "OWN", "sec-fetch-site": "cross-site" }],
  ])("is refused with %s", async (_, headers: Record<string, string>) => {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, v === "OWN" ? own : v]));
    expect((await post(route().path, route().body, h)).status).toBe(403);
  });

  it.each(["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonp"])("is refused as %s", async (type) => {
    expect((await post(route().path, route().body, { "content-type": type })).status).toBe(415);
  });
});

describe("what passes", () => {
  it("the CLI (no Origin, or Sec-Fetch-Site: none) and the app's own page", async () => {
    const [scene, asset] = routes();
    expect((await post(scene.path, scene.body, {})).status).toBe(200);
    expect((await post(scene.path, { edits: [{ path: "objects.o.at", value: [2, 0, 0] }] }, { "sec-fetch-site": "none" })).status).toBe(200);
    expect((await post(scene.path, { edits: [{ path: "objects.o.at", value: [3, 0, 0] }] }, { origin: own, "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect((await post(asset.path, asset.body, { "content-type": "application/json; charset=utf-8" })).status).toBe(200);
    // The last edit was the app's, so Julia's.
    const log = readFileSync(path.join(root, ".geumul", "studio", "logo.log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(log.map((e) => e.who)).toEqual(["agent", "agent", "julia"]);
  });
});
