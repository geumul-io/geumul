// Settings in TOML: the project's .geumul/config.toml over ~/.geumul/config.toml
// over defaults, with the environment first for who the CLI writes as.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { loadConfig, projectConfigPath, userConfigPath } from "../src/config.ts";
import { AssetStore } from "../src/assets/store.ts";
import { logPath } from "../src/assets/log.ts";

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-config-"));
  execFileSync("git", ["init", "-q", root]);
  return root;
}

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeEach(() => {
  process.env.GEUMUL_HOME = mkdtempSync(path.join(tmpdir(), "geumul-home-"));
});
afterEach(() => {
  process.env.GEUMUL_AGENT = "tester";
});

describe("settings", () => {
  it("come from the project, then the user, then the defaults, and say where from", () => {
    const root = project();
    write(userConfigPath(), '[user]\nname = "julia"\n\n[server]\npublic_url = "http://studio.local:5180/"\n');
    write(projectConfigPath(root), '[server]\npublic_url = "https://geumul.example"\n');
    const c = loadConfig(root);
    expect(c.get("user.name")).toEqual({ value: "julia", source: `user ${userConfigPath()}` });
    expect(c.get("server.public_url")).toEqual({ value: "https://geumul.example", source: `project ${projectConfigPath(root)}` });
    expect(loadConfig().get("server.public_url").value).toBe("http://studio.local:5180"); // trailing slash dropped
    expect(c.get("mycelium.enabled")).toEqual({ value: false, source: "default" });
    expect(c.get("mycelium.room")).toEqual({ value: undefined, source: "default" });
    expect(c.problems).toEqual([]);
  });

  it("write as the agent from the environment first, else as user.name", () => {
    const root = project();
    write(projectConfigPath(root), '[user]\nname = "julia"\n');
    process.env.GEUMUL_AGENT = "coder";
    expect(loadConfig(root).writesAs()).toEqual({ value: "agent:coder", source: "env GEUMUL_AGENT" });
    delete process.env.GEUMUL_AGENT;
    expect(loadConfig(root).writesAs()).toEqual({ value: "julia", source: `project ${projectConfigPath(root)}` });
  });

  it("skip what doesn't read, and say so", () => {
    const root = project();
    write(userConfigPath(), '[user]\nnam = "x"\nname = "Has Spaces"\n[mycelium]\nenabled = "yes"\n');
    write(projectConfigPath(root), "[server\n");
    const c = loadConfig(root);
    expect(c.get("user.name").source).toMatch(/^default/);
    expect(c.problems).toEqual([
      expect.stringMatching(/config\.toml: /),
      expect.stringContaining("unknown setting user.nam"),
      expect.stringContaining("user.name is a short name"),
      expect.stringContaining("mycelium.enabled is true or false"),
    ]);
  });
});

describe("geumul config", () => {
  it("lists, gets and sets, checking each value", async () => {
    const root = project();
    const run = async (...argv: string[]) => {
      const io = capture();
      const code = await main(argv, { io, cwd: root });
      return { code, out: io.stdout, err: io.stderr };
    };
    expect((await run("config", "set", "user.name", "julia")).out).toEqual([userConfigPath()]);
    const set = await run("config", "set", "server.public_url", "https://geumul.example", "--scope", "project");
    expect(set.out).toEqual([projectConfigPath(root)]);
    expect(set.err[0]).toMatch(/^\[geumul\] config set · \d+ms · server\.public_url = "https:\/\/geumul\.example" · project$/);
    await run("config", "set", "mycelium.backlinks", "true", "--scope", "project");
    expect(readFileSync(projectConfigPath(root), "utf8")).toBe('[server]\npublic_url = "https://geumul.example"\n\n[mycelium]\nbacklinks = true\n');

    expect((await run("config", "get", "user.name")).out).toEqual(["julia"]);
    expect((await run("config", "get", "server.public_url", "--sources")).out).toEqual([`https://geumul.example   # project ${projectConfigPath(root)}`]);
    const all = await run("config", "--sources");
    expect(all.out).toContain(`user.name = "julia"   # user ${userConfigPath()}`);
    expect(all.out.at(-1)).toBe("# the CLI writes as agent:tester (env GEUMUL_AGENT)");
    const json = JSON.parse((await run("config", "--json")).out[0]);
    expect(json.settings["mycelium.backlinks"]).toEqual({ value: true, source: `project ${projectConfigPath(root)}` });

    for (const bad of [["config", "set", "mycelium.enabled", "yes"], ["config", "set", "server.public_url", "ftp://x"], ["config", "set", "user.nickname", "j"], ["config", "get", "nope.x"], ["config", "set", "user.name", "j", "--scope", "everywhere"], ["config", "frob"]]) {
      const r = await run(...bad);
      expect(r.code, bad.join(" ")).toBe(2);
      expect(r.err.at(-1)).toMatch(/^\[geumul\] error: /);
    }
  });

  it("the project's config.toml is committed; the bytes aren't", async () => {
    const root = project();
    write(path.join(root, "a.glb"), "a");
    await new AssetStore(root).add([path.join(root, "a.glb")], { by: "julia" });
    write(projectConfigPath(root), '[user]\nname = "julia"\n');
    const ignored = (rel: string) => {
      try {
        execFileSync("git", ["-C", root, "check-ignore", "-q", rel]);
        return true;
      } catch {
        return false;
      }
    };
    expect(ignored(".geumul/config.toml")).toBe(false);
    expect(ignored(".geumul/assets.jsonl")).toBe(false);
    expect(ignored(".geumul/objects/ab/abcd")).toBe(true);
    expect(ignored(".geumul/thumbs/x.webp")).toBe(true);
  });

  it("names the person in the asset log, and the link base for geumul ref --url", async () => {
    const root = project();
    write(projectConfigPath(root), '[user]\nname = "julia"\n[server]\npublic_url = "https://geumul.example"\n');
    write(path.join(root, "a.glb"), "a");
    delete process.env.GEUMUL_AGENT;
    const io = capture();
    expect(await main(["add", "a.glb"], { io, cwd: root })).toBe(0);
    expect(JSON.parse(readFileSync(logPath(root), "utf8").split("\n")[0]).by).toBe("julia");
    const id = io.stdout[0].split(/\s+/)[0];
    const r = capture();
    expect(await main(["ref", "a.glb", "--url"], { io: r, cwd: root })).toBe(0);
    expect(r.stdout[0]).toMatch(new RegExp(`^https://geumul\\.example/api/projects/[^/]+/assets/${id}/v/1$`));
  });
});
