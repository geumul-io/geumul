import { execFile } from "node:child_process";
import http from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseArgs, parsePort } from "../src/cli/args.ts";
import { main, VERSION } from "../src/cli/main.ts";
import { EXIT, UsageError, type Io } from "../src/cli/output.ts";
import type { AppServer } from "../src/server/app-server.ts";
import { readRegistry } from "../src/registry.ts";

// The bin as package.json names it, which is what `npm link` and an install use.
const PACKAGE = new URL("../package.json", import.meta.url);
const BIN = fileURLToPath(new URL(JSON.parse(readFileSync(PACKAGE, "utf8")).bin.geumul, PACKAGE));

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

let webDir: string;
let server: AppServer | undefined;

beforeAll(() => {
  webDir = mkdtempSync(path.join(tmpdir(), "geumul-cli-web-"));
  mkdirSync(webDir, { recursive: true });
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>geumul</title>");
  process.env.GEUMUL_WEB_DIR = webDir;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("parseArgs", () => {
  const known = { valued: ["port"], bare: ["json"] };

  it("reads flags in both forms and keeps positionals in order", () => {
    expect(parseArgs(["a", "--port", "80", "b", "--json"], known)).toEqual({
      args: ["a", "b"],
      flags: new Map<string, string | true>([["port", "80"], ["json", true]]),
      lists: new Map([["port", ["80"]]]),
    });
    expect(parseArgs(["--port=81"], known).flags.get("port")).toBe("81");
  });

  it("treats everything after -- as positional", () => {
    expect(parseArgs(["--", "--json"], known).args).toEqual(["--json"]);
  });

  it("rejects unknown flags, missing values, and values on bare flags", () => {
    expect(() => parseArgs(["--prot", "80"], known)).toThrow("unknown flag --prot");
    expect(() => parseArgs(["--port"], known)).toThrow("--port needs a value");
    expect(() => parseArgs(["--json=1"], known)).toThrow("--json takes no value");
  });

  it("checks ports", () => {
    expect(parsePort("0")).toBe(0);
    expect(parsePort("65535")).toBe(65535);
    for (const bad of ["-1", "65536", "80a", "1.5"]) expect(() => parsePort(bad)).toThrow(UsageError);
  });
});

describe("geumul app", () => {
  it("prints only the URL on stdout and one timing line on stderr", async () => {
    const io = capture();
    const code = await main(["app", "--port", "0"], { io, onServer: (s) => (server = s) });
    expect(code).toBe(EXIT.ok);
    expect(io.stdout).toEqual([server!.url]);
    expect(io.stderr).toHaveLength(1);
    expect(io.stderr[0]).toMatch(/^\[geumul\] app · \d+ms · http:\/\/127\.0\.0\.1:\d+\/$/);
    expect((await fetch(server!.url)).status).toBe(200);
  });

  it("prints one JSON object with --json", async () => {
    const io = capture();
    await main(["app", "--port=0", "--json"], { io, onServer: (s) => (server = s) });
    expect(JSON.parse(io.stdout.join("\n"))).toMatchObject({ url: server!.url, port: server!.port });
  });

  it("reuses a geumul server already running on its port, rather than starting a second", async () => {
    await main(["app", "--port", "0"], { io: capture(), onServer: (s) => (server = s) });
    const io = capture();
    let started = false;
    expect(await main(["app", "--port", String(server!.port)], { io, onServer: () => (started = true) })).toBe(EXIT.ok);
    expect(started).toBe(false);
    expect(io.stdout).toEqual([server!.url]);
    expect(io.stderr).toEqual([expect.stringMatching(/^\[geumul\] app · \d+ms · already running · http:\/\/127\.0\.0\.1:\d+\/$/)]);
  });

  it("says how to pick another port when something else holds its port (exit 2)", async () => {
    const other = http.createServer((_q, r) => r.end("hi")).listen(0, "127.0.0.1");
    await new Promise((r) => other.once("listening", r));
    const port = (other.address() as { port: number }).port;
    try {
      const io = capture();
      expect(await main(["app", "--port", String(port)], { io })).toBe(EXIT.usage);
      expect(io.stdout).toEqual([]);
      expect(io.stderr.at(-1)).toBe(
        `[geumul] error: port ${port} is in use by something other than geumul; pass --port <n>, or --port 0 for any free port`,
      );
    } finally {
      other.close();
    }
  });

  it("serves on 127.0.0.1:5180 when no port is given", async () => {
    const io = capture();
    const code = await main(["app"], { io, onServer: (s) => (server = s) });
    // Another geumul on this machine may already hold 5180; either way the URL is the same.
    expect(code).toBe(EXIT.ok);
    expect(io.stdout).toEqual(["http://127.0.0.1:5180/"]);
  });

  it("adds the repository it runs in to the project list", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "geumul-proj-"));
    mkdirSync(path.join(dir, "shelf", ".git"), { recursive: true });
    await main(["doctor"], { io: capture(), cwd: path.join(dir, "shelf") });
    expect(readRegistry().map((p) => p.path)).toContain(path.join(dir, "shelf"));
  });

  it("says to build first when the web app isn't built (exit 2)", async () => {
    process.env.GEUMUL_WEB_DIR = mkdtempSync(path.join(tmpdir(), "geumul-none-"));
    try {
      const io = capture();
      expect(await main(["app", "--port", "0"], { io })).toBe(EXIT.usage);
      expect(io.stderr.at(-1)).toMatch(/^\[geumul\] error: the web app isn't built .*npm run build/);
    } finally {
      process.env.GEUMUL_WEB_DIR = webDir;
    }
  });

  it("rejects a bad port and stray arguments (exit 2)", async () => {
    for (const argv of [["app", "--port", "x"], ["app", "scene.json"], ["app", "--bogus"]]) {
      const io = capture();
      expect(await main(argv, { io }), argv.join(" ")).toBe(EXIT.usage);
      expect(io.stderr).toHaveLength(1);
      expect(io.stderr[0]).toMatch(/^\[geumul\] error: /);
    }
  });
});

describe("geumul doctor", () => {
  it("reports each check as a line, and passes when the app is built", async () => {
    const io = capture();
    expect(await main(["doctor"], { io })).toBe(EXIT.ok);
    expect(io.stdout).toContainEqual(expect.stringMatching(/^ok {4}node +v\d+/));
    expect(io.stdout).toContainEqual(expect.stringMatching(/^ok {4}web app +built/));
    expect(io.stderr).toEqual([expect.stringMatching(/^\[geumul\] doctor · \d+ms · all ok( · \d+ to look at)?$/)]);
  });

  it("fails a check (exit 1) when the web app isn't built, and says the fix", async () => {
    process.env.GEUMUL_WEB_DIR = mkdtempSync(path.join(tmpdir(), "geumul-none-"));
    try {
      const io = capture();
      expect(await main(["doctor", "--json"], { io })).toBe(EXIT.check);
      const report = JSON.parse(io.stdout.join(""));
      expect(report.ok).toBe(false);
      expect(report.checks.find((c: { name: string }) => c.name === "web app")).toMatchObject({
        ok: false,
        detail: "not built; run `npm run build`",
      });
    } finally {
      process.env.GEUMUL_WEB_DIR = webDir;
    }
  });
});

describe("the geumul command", () => {
  it("prints its version and help, and rejects unknown commands", async () => {
    const io = capture();
    expect(await main(["--version"], { io })).toBe(EXIT.ok);
    expect(io.stdout).toEqual([VERSION]);
    const help = capture();
    expect(await main([], { io: help })).toBe(EXIT.ok);
    expect(help.stdout.join("\n")).toContain("geumul app [--port <n>]");
    const bad = capture();
    expect(await main(["rendr"], { io: bad })).toBe(EXIT.usage);
    expect(bad.stderr).toEqual(['[geumul] error: unknown command "rendr"; run `geumul --help`']);
  });

  it("runs as package.json's bin under plain node, with no build step", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [BIN, "--version"]);
    expect(stdout.trim()).toBe(VERSION);
  });
});
