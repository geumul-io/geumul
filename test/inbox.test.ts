// The inbox: an ask as a file, replaced when asked again, closed by Julia's
// answer; `studio`, `feedback` (and --wait) and `inbox` from the command line;
// and the server's side of it.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { answer, ask, inboxDir, InboxError, latestFor, readItems, withdraw } from "../src/inbox.ts";
import { registerProject } from "../src/registry.ts";
import { resolveScene } from "../src/scene/files.ts";
import { readScene, variantScene } from "../src/scene/validate.ts";
import { HOST, startAppServer, type AppServer } from "../src/server/app-server.ts";

const SCENE = `{
  "geumul": 1, "units": "cm",
  "objects": { "cube": { "build": { "primitive": "box", "size": 20 }, "material": "clay" } },
  "materials": { "clay": { "baseColor": "#d9d9d9" } },
  "variants": {
    "A": { "note": "as it is" },
    "B": { "note": "from the front", "camera": { "view": "front" } },
    "C": { "note": "shinier", "materials": { "clay": { "roughness": 0.1 } } }
  }
}`;

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

function project(scene = SCENE): string {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-inbox-"));
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(root, "scenes"));
  writeFileSync(path.join(root, "scenes", "logo.scene.json"), scene);
  writeFileSync(path.join(root, "scenes", "plain.scene.json"), `{ "geumul": 1, "objects": { "a": { "build": { "primitive": "box" } } } }`);
  return root;
}

const run = async (root: string, ...argv: string[]) => {
  const io = capture();
  // A port nothing listens on, so `studio` warns rather than finding someone's server.
  const code = await main([...argv], { io, cwd: root });
  return { code, ...io };
};

const ref = (root: string) => resolveScene(root, "logo")!;

// A project list of its own for each test: the inbox reads every registered project.
beforeEach(() => {
  process.env.GEUMUL_HOME = mkdtempSync(path.join(tmpdir(), "geumul-home-"));
});

describe("a variant's note", () => {
  it("says what the variant tries, and isn't an override", () => {
    const read = readScene(SCENE);
    const errors = (r: { problems: { level: string }[] }) => r.problems.filter((p) => p.level === "error");
    expect(errors(read)).toEqual([]);
    expect(errors(variantScene(read.raw, "B")!)).toEqual([]);
    expect((variantScene(read.raw, "B")!.raw as { note?: string }).note).toBeUndefined();
    const bad = readScene(SCENE.replace('"note": "as it is"', '"note": 3'));
    expect(bad.problems).toContainEqual(expect.objectContaining({ level: "error", path: "variants.A.note", message: "must be a line of text" }));
  });
});

describe("the inbox file", () => {
  it("is one file per ask in .geumul/inbox, saying what, who, when and which variants", () => {
    const root = project();
    const now = new Date("2026-12-06T10:00:00Z");
    const { item } = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B", "C"] }, now);
    expect(readdirSync(inboxDir(root))).toEqual([`${item.id}.json`]);
    expect(JSON.parse(readFileSync(path.join(inboxDir(root), `${item.id}.json`), "utf8"))).toEqual({
      geumul: 1,
      id: item.id,
      scene: "logo",
      file: "scenes/logo.scene.json",
      mode: "pick",
      ask: "3 variants, waiting for your pick",
      who: "coder",
      askedAt: "2026-12-06T10:00:00.000Z",
      round: 1,
      variants: ["A", "B", "C"],
      state: "waiting",
    });
  });

  it("is replaced, not stacked, when the agent asks again; a round counts answers", () => {
    const root = project();
    const first = ask(root, ref(root), { mode: "pick", line: "first try", who: "coder", variants: ["A", "B"] }, new Date("2026-12-06T10:00:00Z"));
    const second = ask(root, ref(root), { mode: "pick", line: "second try", who: "coder", variants: ["A", "B", "C"] }, new Date("2026-12-06T10:05:00Z"));
    expect(second.replaced?.id).toBe(first.item.id);
    expect(readItems(root).map((i) => [i.ask, i.state, i.round])).toEqual([
      ["second try", "waiting", 1],
      ["first try", "replaced", 1],
    ]);
    answer(root, second.item.id, { verdict: "picked", variant: "C" }, new Date("2026-12-06T10:10:00Z"));
    const third = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["C1", "C2"] }, new Date("2026-12-06T10:20:00Z"));
    expect(third.replaced).toBeUndefined();
    expect(third.item.round).toBe(2);
  });

  it("is closed by her answer, which must fit what was asked", () => {
    const root = project();
    const { item } = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B", "C"] });
    expect(() => answer(root, item.id, { verdict: "picked", variant: "Z" })).toThrow(new InboxError("pick one of A, B, C"));
    expect(() => answer(root, item.id, { verdict: "changes", variant: "C" })).toThrow(new InboxError("say what to change"));
    expect(() => answer(root, item.id, { verdict: "rejected" })).toThrow(new InboxError("say what to try instead"));
    expect(() => answer(root, item.id, { verdict: "maybe" })).toThrow(/verdict must be/);
    const done = answer(root, item.id, { verdict: "changes", variant: "C", note: " C, but in B's blue " }, new Date("2026-12-06T10:10:00Z"));
    expect(done).toMatchObject({ state: "answered", closedAt: "2026-12-06T10:10:00.000Z", answer: { verdict: "changes", variant: "C", note: "C, but in B's blue" } });
    expect(() => answer(root, item.id, { verdict: "picked", variant: "A" })).toThrow(new InboxError("that ask is already answered"));
    expect(() => withdraw(root, item.id)).toThrow(/already answered/);
  });

  it("skips a file that isn't an item", () => {
    const root = project();
    ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A"] });
    writeFileSync(path.join(inboxDir(root), "deadbeef.json"), "{ half");
    writeFileSync(path.join(inboxDir(root), "notes.json"), "{}");
    expect(readItems(root)).toHaveLength(1);
  });
});

describe("geumul studio", () => {
  it("asks Julia to pick, and prints the studio's URL in Pick mode", async () => {
    const root = project();
    const slug = registerProject(root)!.slug;
    const r = await run(root, "studio", "logo", "--ask", "Three takes: pick one", "--as", "coder", "--port", "9");
    expect(r.code).toBe(0);
    expect(r.stdout).toEqual([`http://${HOST}:9/studio/${slug}/logo/pick`]);
    expect(r.stderr[0]).toMatch(new RegExp(`^\\[geumul\\] studio · \\d+ms · inbox: waiting for Julia · ${slug} › logo · pick · round 1$`));
    expect(r.stderr).toContain("[geumul] warn: no geumul server on port 9, so Julia can't open it yet; `geumul app` starts one");
    expect(latestFor(root, "logo")).toMatchObject({ ask: "Three takes: pick one", who: "coder", variants: ["A", "B", "C"], state: "waiting" });
  });

  it("says when it replaced the ask that was waiting", async () => {
    const root = project();
    await run(root, "studio", "logo", "--port", "9");
    const again = await run(root, "studio", "logo", "--port", "9", "--json");
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout[0])).toMatchObject({ item: { round: 1, state: "waiting" }, replaced: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(again.stderr.some((l) => /warn: replaced the ask that was waiting/.test(l))).toBe(true);
    expect(readItems(root).filter((i) => i.state === "waiting")).toHaveLength(1);
  });

  it("opens Edit for a scene without variants, and asks nothing", async () => {
    const root = project();
    const r = await run(root, "studio", "plain", "--port", "9");
    expect(r.code).toBe(0);
    expect(r.stdout[0]).toMatch(/\/studio\/[^/]+\/plain$/);
    expect(readItems(root)).toEqual([]);
  });

  it("refuses what it can't do", async () => {
    const root = project();
    const no = (r: { code: number; stderr: string[] }) => [r.code, r.stderr.at(-1)];
    expect(no(await run(root, "studio", "plain", "--mode", "pick"))).toEqual([2, expect.stringMatching(/declares no variants, so there's nothing to pick/)]);
    expect(no(await run(root, "studio", "logo", "--mode", "edit", "--ask", "hi"))).toEqual([2, expect.stringMatching(/--ask goes with --mode pick/)]);
    expect(no(await run(root, "studio", "logo", "--mode", "review"))).toEqual([2, expect.stringMatching(/Review mode isn't built yet/)]);
    expect(no(await run(root, "studio", "nope"))).toEqual([2, expect.stringMatching(/no scene "nope"/)]);
  });
});

describe("geumul feedback", () => {
  it("prints her answer in words, and as JSON", async () => {
    const root = project();
    const { item } = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B", "C"] });
    answer(root, item.id, { verdict: "changes", variant: "C", note: "C, but in B's blue" }, new Date(2026, 11, 5, 15, 2));
    const r = await run(root, "feedback", "logo");
    expect(r.code).toBe(0);
    expect(r.stdout).toEqual(["logo · round 1 · PICKED WITH CHANGES C · Julia · 2026-12-05 15:02", `"C, but in B's blue"`, "not picked: A, B"]);
    expect(r.stderr).toEqual([expect.stringMatching(/^\[geumul\] feedback · \d+ms · changes C · scenes\/logo\.scene\.json$/)]);
    const j = await run(root, "feedback", "logo", "--json");
    expect(JSON.parse(j.stdout[0])).toMatchObject({ state: "answered", verdict: "changes", variant: "C", note: "C, but in B's blue", notPicked: ["A", "B"] });
  });

  it("exits 1 while she hasn't answered, and 2 when nothing was asked", async () => {
    const root = project();
    expect((await run(root, "feedback", "logo")).code).toBe(2);
    ask(root, ref(root), { mode: "pick", line: "pick one", who: "coder", variants: ["A", "B"] });
    const r = await run(root, "feedback", "logo");
    expect(r.code).toBe(1);
    expect(r.stdout[0]).toMatch(/^logo · round 1 · WAITING · asked \d{4}-\d\d-\d\d \d\d:\d\d · "pick one"$/);
  });

  it("--wait returns as soon as she answers", async () => {
    const root = project();
    const { item } = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B", "C"] });
    const waiting = run(root, "feedback", "logo", "--wait", "--timeout", "20s");
    let settled = false;
    void waiting.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false);
    answer(root, item.id, { verdict: "rejected", note: "try a torus" });
    const r = await waiting;
    expect(r.code).toBe(0);
    expect(r.stdout[0]).toMatch(/^logo · round 1 · REJECTED ALL · Julia · /);
    expect(r.stdout[1]).toBe(`"try a torus"`);
  });

  it("--wait follows a new ask, and gives up at --timeout", async () => {
    const root = project();
    ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B"] });
    const waiting = run(root, "feedback", "logo", "--wait", "--timeout", "20s");
    await new Promise((r) => setTimeout(r, 300));
    const { item } = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B", "C"] });
    answer(root, item.id, { verdict: "picked", variant: "C" });
    expect((await waiting).stdout[0]).toMatch(/PICKED C/);

    ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A"] });
    const t0 = Date.now();
    const late = await run(root, "feedback", "logo", "--wait", "--timeout", "0.3s");
    expect(late.code).toBe(1);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(late.stderr.at(-1)).toBe("[geumul] warn: no answer within 0.3s");
  });
});

describe("geumul inbox", () => {
  it("lists what's waiting across projects, and withdraws by id or scene", async () => {
    const a = project();
    const b = project();
    const slugA = registerProject(a)!.slug;
    registerProject(b);
    const first = ask(a, ref(a), { mode: "pick", line: "pick a logo", who: "coder", variants: ["A", "B"] }).item;
    ask(b, ref(b), { mode: "pick", who: "design", variants: ["A"] });
    const list = await run(a, "inbox");
    expect(list.stdout).toHaveLength(2);
    expect(list.stdout).toContainEqual(expect.stringMatching(new RegExp(`^${first.id}  ${slugA} › logo  pick · round 1  just now  "pick a logo"$`)));
    expect(list.stderr[0]).toMatch(/· 2 waiting$/);

    expect((await run(a, "inbox", "--withdraw", first.id)).stdout).toEqual([first.id]);
    const byScene = await run(b, "inbox", "--withdraw", "logo");
    expect(byScene.code).toBe(0);
    expect((await run(a, "inbox")).stdout).toEqual([]);
    expect((await run(a, "inbox", "--all")).stdout.every((l) => l.endsWith("withdrawn"))).toBe(true);
    expect((await run(a, "inbox", "--withdraw", "logo")).code).toBe(2);
  });
});

describe("the server's inbox", () => {
  let server: AppServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });
  const webDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
    writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
    return dir;
  };

  it("lists items, takes her answer from the app only, and tells open pages", async () => {
    const root = project();
    const slug = registerProject(root)!.slug;
    server = await startAppServer({ webDir: webDir(), port: 0, inboxPollMs: 30 });
    const own = server.url.replace(/\/$/, "");
    const ws = new WebSocket(`ws://${HOST}:${server.port}/api/live`, { origin: own });
    const heard: string[] = [];
    ws.on("message", (d) => heard.push(JSON.parse(String(d)).type));
    await new Promise((r) => ws.once("open", r));
    await new Promise((r) => setTimeout(r, 100));
    heard.length = 0;

    const { item } = ask(root, ref(root), { mode: "pick", who: "coder", variants: ["A", "B", "C"] });
    await new Promise((r) => setTimeout(r, 200));
    expect(heard).toContain("inbox");
    const listed = (await (await fetch(new URL("/api/inbox", server.url))).json()) as { items: { id: string; project: string; root?: string }[] };
    expect(listed.items).toEqual([expect.objectContaining({ id: item.id, project: slug })]);
    expect(listed.items[0].root).toBeUndefined();

    const post = (body: unknown, origin?: string) =>
      fetch(new URL(`/api/inbox/${slug}/${item.id}/answer`, server!.url), {
        method: "POST",
        headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
        body: JSON.stringify(body),
      });
    expect((await post({ verdict: "picked", variant: "A" })).status).toBe(403);
    expect((await post({ verdict: "picked", variant: "A" }, "https://evil.example")).status).toBe(403);
    const bad = await post({ verdict: "picked", variant: "Z" }, own);
    expect([bad.status, await bad.json()]).toEqual([422, { error: "pick one of A, B, C" }]);
    heard.length = 0;
    expect((await post({ verdict: "picked", variant: "B", note: "clean" }, own)).status).toBe(200);
    expect(latestFor(root, "logo")).toMatchObject({ state: "answered", answer: { verdict: "picked", variant: "B", note: "clean" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toContain("inbox");
    ws.close();
  });

  it("draws tiles only for its own pages, at the sizes Pick and Home use", async () => {
    const root = project();
    const slug = registerProject(root)!.slug;
    server = await startAppServer({ webDir: webDir(), port: 0 });
    const tile = (q: string, headers: Record<string, string> = {}) => fetch(new URL(`/api/projects/${slug}/scenes/logo/tile?${q}`, server!.url), { headers });
    expect((await tile("size=512&theme=dark", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await tile("size=100&theme=dark")).status).toBe(400);
    expect((await tile("size=64&theme=blue")).status).toBe(400);
    expect((await fetch(new URL(`/api/projects/${slug}/scenes/nope/tile?size=64`, server.url))).status).toBe(404);
  });
});
