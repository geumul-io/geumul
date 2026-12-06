// install.sh, `geumul update`, `install` and `uninstall`, against fake
// releases served the way GitHub serves them (scripts/serve-release.mjs), in a
// scratch HOME: nothing here touches the real ~/.geumul, ~/.bashrc or ~/.claude.
//
// A fake release is a tarball like package.sh's, whose geumul is a few lines
// of sh: --version prints VERSION, doctor --json prints JSON (or, in a
// "broken" release, fails), anything else echoes.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { compareVersions } from "../src/install/layout.ts";
import { hostTarget } from "../src/install/release.ts";
import { updateNotice } from "../src/install/update.ts";
import { setAsk } from "../src/install/install-command.ts";
import { SKILL_DIR } from "../src/paths.ts";
// @ts-expect-error: a plain .mjs script, without types
import { serveReleases } from "../scripts/serve-release.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const TARGET = hostTarget();
const ASSET = `geumul-${TARGET}.tar.gz`;

const LAUNCHER = `#!/bin/sh
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$1" in
  --version) cat "$here/VERSION" ;;
  doctor) [ -f "$here/BROKEN" ] && { echo "boom" >&2; exit 3; }; echo '{"ok":true,"checks":[]}' ;;
  *) echo "fake geumul $*" ;;
esac
`;

let releases: string;
/** A port nothing listens on: taken, then let go. */
let UNUSED_PORT: number;
let server: { url: string; close: () => Promise<void> };

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Publishes a fake release v<version> into the served folder. */
function publish(version: string, opts: { broken?: boolean; badChecksum?: boolean; noEntry?: boolean } = {}) {
  const work = mkdtempSync(path.join(tmpdir(), "geumul-fake-"));
  const g = path.join(work, "geumul");
  mkdirSync(path.join(g, "bin"), { recursive: true });
  mkdirSync(path.join(g, "skills", "geumul"), { recursive: true });
  writeFileSync(path.join(g, "bin", "geumul"), LAUNCHER);
  chmodSync(path.join(g, "bin", "geumul"), 0o755);
  writeFileSync(path.join(g, "VERSION"), version + "\n");
  writeFileSync(path.join(g, "skills", "geumul", "SKILL.md"), `# geumul ${version}\n`);
  if (opts.broken) writeFileSync(path.join(g, "BROKEN"), "");
  const dir = path.join(releases, `v${version}`);
  mkdirSync(dir, { recursive: true });
  const tarball = path.join(dir, ASSET);
  expect(spawnSync("tar", ["-czf", tarball, "-C", work, "geumul"]).status).toBe(0);
  rmSync(work, { recursive: true });
  const sum = opts.badChecksum ? "0".repeat(64) : sha(tarball);
  writeFileSync(path.join(dir, "checksums.txt"), opts.noEntry ? `${"1".repeat(64)}  geumul-other.tar.gz\n` : `${sum}  ${ASSET}\n`);
}

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

/** A scratch HOME, with GEUMUL_HOME inside it, for one test. */
let home: string;
let ghome: string;
const saved = { HOME: process.env.HOME, GEUMUL_HOME: process.env.GEUMUL_HOME, GEUMUL_DOWNLOAD_BASE: process.env.GEUMUL_DOWNLOAD_BASE, PATH: process.env.PATH, GEUMUL_PORT: process.env.GEUMUL_PORT };

beforeAll(async () => {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  UNUSED_PORT = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  releases = mkdtempSync(path.join(tmpdir(), "geumul-releases-"));
  server = await serveReleases(releases);
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  rmSync(releases, { recursive: true, force: true });
  mkdirSync(releases);
  home = mkdtempSync(path.join(tmpdir(), "geumul-userhome-"));
  ghome = path.join(home, ".geumul");
  process.env.HOME = home;
  process.env.GEUMUL_HOME = ghome;
  process.env.GEUMUL_DOWNLOAD_BASE = server.url;
  // uninstall stops the geumul server on this port: never the default one, which may be someone's.
  process.env.GEUMUL_PORT = String(UNUSED_PORT);
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setAsk(async () => null);
});

/** Runs install.sh as a user would, with nothing of this machine's in its environment. */
function installSh(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [path.join(REPO, "install.sh"), ...args], {
      env: { HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin", SHELL: "/bin/bash", GEUMUL_DOWNLOAD_BASE: server.url },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
  });
}

const current = () => readlinkSync(path.join(ghome, "current"));
const installJson = () => JSON.parse(readFileSync(path.join(ghome, "install.json"), "utf8"));
const shim = (...args: string[]) => spawnSync(path.join(ghome, "bin", "geumul"), args, { encoding: "utf8" }).stdout.trim();
const pathLines = () => readFileSync(path.join(home, ".bashrc"), "utf8").split("\n").filter((l) => l.endsWith("# geumul"));

describe("install.sh", () => {
  it("installs the latest release: versions/<v>, current, the shim, install.json, one PATH line", async () => {
    publish("0.1.0");
    const r = await installSh("--yes");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("Checksum verified");
    expect(current()).toBe("versions/0.1.0");
    expect(shim("--version")).toBe("0.1.0");
    expect(installJson()).toEqual({ method: "standalone", version: "0.1.0", channel: "stable" });
    expect(pathLines()).toEqual([`export PATH="${ghome}/bin:$PATH" # geumul`]);
    // It went on to run `geumul install --yes`.
    expect(r.out).toContain("fake geumul install --yes");
  });

  it("is the upgrade when run again: the new version current, the old kept for rollback, PATH untouched", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    expect((await installSh("--no-setup")).code).toBe(0); // the same version again changes nothing
    expect(pathLines()).toHaveLength(1);
    publish("0.2.0");
    const r = await installSh("--no-setup");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("geumul 0.1.0 → 0.2.0");
    expect(current()).toBe("versions/0.2.0");
    expect(installJson()).toMatchObject({ version: "0.2.0", previous: "0.1.0" });
    expect(readdirSync(path.join(ghome, "versions")).sort()).toEqual(["0.1.0", "0.2.0"]);
    expect(pathLines()).toHaveLength(1);
    expect(r.out).not.toContain("fake geumul install");
  });

  it("keeps two versions: a third upgrade removes the oldest", async () => {
    for (const v of ["0.1.0", "0.2.0", "0.3.0"]) {
      publish(v);
      expect((await installSh("--no-setup")).code).toBe(0);
    }
    expect(readdirSync(path.join(ghome, "versions")).sort()).toEqual(["0.2.0", "0.3.0"]);
  });

  it("a pinned version installs that one, older than the latest or not", async () => {
    publish("0.1.0");
    publish("0.2.0");
    expect((await installSh("--no-setup", "--version", "0.1.0")).code).toBe(0);
    expect(current()).toBe("versions/0.1.0");
  });

  it("refuses a tarball whose checksum doesn't match, with nothing installed", async () => {
    publish("0.1.0", { badChecksum: true });
    const r = await installSh("--no-setup");
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/checksum mismatch for geumul-.*\.tar\.gz .*Nothing was installed/);
    expect(existsSync(path.join(ghome, "current"))).toBe(false);
    expect(existsSync(path.join(home, ".bashrc"))).toBe(false);
  });

  it("refuses a release whose checksums.txt doesn't name the tarball, and leaves the installed one alone", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    publish("0.2.0", { noEntry: true });
    const r = await installSh("--no-setup");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(`checksums.txt for v0.2.0 has no entry for ${ASSET}`);
    expect(current()).toBe("versions/0.1.0");
  });

  it("refuses a release that doesn't run here", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    // A tarball that says it is 0.2.0 but whose geumul prints nothing.
    publish("0.2.0");
    const dir = path.join(releases, "v0.2.0");
    const work = mkdtempSync(path.join(tmpdir(), "geumul-fake-"));
    spawnSync("tar", ["-xzf", path.join(dir, ASSET), "-C", work]);
    writeFileSync(path.join(work, "geumul", "bin", "geumul"), "#!/bin/sh\nexit 1\n");
    spawnSync("tar", ["-czf", path.join(dir, ASSET), "-C", work, "geumul"]);
    writeFileSync(path.join(dir, "checksums.txt"), `${sha(path.join(dir, ASSET))}  ${ASSET}\n`);
    const r = await installSh("--no-setup");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("didn't start here");
    expect(current()).toBe("versions/0.1.0");
  });
});

describe("geumul update", () => {
  const update = async (...args: string[]) => {
    const io = capture();
    const code = await main(["update", ...args], { io });
    return { code, io };
  };

  it("updates to the latest: verified, tried, swapped; --check says when there's a newer one", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    expect((await update("--check")).code).toBe(0);
    publish("0.2.0");
    const check = await update("--check");
    expect(check.code).toBe(1);
    expect(check.io.stdout).toEqual(["0.2.0 is out (you have 0.1.0): geumul update"]);

    const { code, io } = await update();
    expect(code, io.stderr.join("\n")).toBe(0);
    expect(io.stdout).toEqual(["0.2.0"]);
    expect(io.stderr[0]).toMatch(/^\[geumul\] update · \d+ms · 0\.1\.0 → 0\.2\.0 · stable$/);
    expect(current()).toBe("versions/0.2.0");
    expect(shim("--version")).toBe("0.2.0");
    expect(installJson()).toMatchObject({ method: "standalone", version: "0.2.0", previous: "0.1.0" });
    // Nothing left behind from the download.
    expect(readdirSync(path.join(ghome, "versions")).sort()).toEqual(["0.1.0", "0.2.0"]);

    expect((await update()).io.stderr[0]).toMatch(/0\.2\.0 is current already/);
    expect((await update("--check")).code).toBe(0);
  });

  it("rolls back on failure: a release that doesn't start is never made current", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    publish("0.2.0", { broken: true });
    const { code, io } = await update();
    expect(code).toBe(3);
    expect(io.stderr.at(-1)).toMatch(/^\[geumul\] error: 0\.2\.0 didn't start, so it isn't installed and 0\.1\.0 stays: .*doctor --json gave no JSON/);
    expect(current()).toBe("versions/0.1.0");
    expect(readdirSync(path.join(ghome, "versions"))).toEqual(["0.1.0"]);
    expect(installJson()).toMatchObject({ version: "0.1.0" });
  });

  it("refuses a download whose checksum doesn't match, changing nothing", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    publish("0.2.0", { badChecksum: true });
    const { code, io } = await update();
    expect(code).toBe(3);
    expect(io.stderr.at(-1)).toMatch(/checksum mismatch for geumul-.*; nothing was changed$/);
    expect(current()).toBe("versions/0.1.0");
    expect(readdirSync(path.join(ghome, "versions"))).toEqual(["0.1.0"]);
  });

  it("--rollback goes back to the version before, and forward again", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    publish("0.2.0");
    expect((await update()).code).toBe(0);
    const back = await update("--rollback");
    expect(back.code).toBe(0);
    expect(back.io.stdout).toEqual(["0.1.0"]);
    expect(current()).toBe("versions/0.1.0");
    expect(shim("--version")).toBe("0.1.0");
    expect(installJson()).toMatchObject({ version: "0.1.0", previous: "0.2.0" });
    expect((await update("--rollback")).io.stdout).toEqual(["0.2.0"]);
  });

  it("--version pins one, and --rollback with nothing before it is a usage error", async () => {
    publish("0.1.0");
    publish("0.2.0");
    expect((await installSh("--no-setup", "--version", "0.2.0")).code).toBe(0);
    const r = await update("--rollback");
    expect(r.code).toBe(2);
    expect(r.io.stderr.at(-1)).toMatch(/no earlier version/);
    expect((await update("--version", "0.1.0")).code).toBe(0);
    expect(current()).toBe("versions/0.1.0");
  });

  it("refuses without an install.sh install, and says what to do instead", async () => {
    const r = await update();
    expect(r.code).toBe(2);
    expect(r.io.stderr.at(-1)).toMatch(/no geumul installed in .*install with install\.sh/);
    mkdirSync(ghome, { recursive: true });
    writeFileSync(path.join(ghome, "install.json"), JSON.stringify({ method: "npm" }));
    expect((await update()).io.stderr.at(-1)).toBe("[geumul] error: this geumul came from npm: npm i -g geumul@latest");
    expect((await update("--channel", "weekly")).code).toBe(2);
  });
});

describe("the daily notice", () => {
  const standalone = (latest: string, checkedAt = Date.now()) => {
    mkdirSync(path.join(ghome, "versions", "0.1.0"), { recursive: true });
    symlinkSync("versions/0.1.0", path.join(ghome, "current"));
    writeFileSync(path.join(ghome, "install.json"), JSON.stringify({ method: "standalone", version: "0.1.0" }));
    writeFileSync(path.join(ghome, "update-check.json"), JSON.stringify({ checkedAt, latest, channel: "stable" }));
  };

  it("says a newer release is out, on a terminal only, never with --json, and not when turned off", () => {
    standalone("0.2.0");
    let refreshed = 0;
    const refresh = () => refreshed++;
    const io = capture();
    updateNotice(io, ["render", "x"], { tty: true, refresh });
    expect(io.stderr).toEqual(["[geumul] note: 0.2.0 is out (you have 0.1.0): geumul update"]);
    expect(refreshed).toBe(0); // checked today already

    for (const [argv, tty] of [[["render", "x", "--json"], true], [["render", "x"], false], [["update"], true]] as const) {
      const quiet = capture();
      updateNotice(quiet, [...argv], { tty, refresh });
      expect(quiet.stderr).toEqual([]);
    }
    process.env.GEUMUL_NO_UPDATE_CHECK = "1";
    try {
      const off = capture();
      updateNotice(off, ["render"], { tty: true, refresh });
      expect(off.stderr).toEqual([]);
    } finally {
      delete process.env.GEUMUL_NO_UPDATE_CHECK;
    }
  });

  it("looks again in the background once a day, and says nothing when it's the newest", () => {
    standalone("0.1.0", Date.now() - 25 * 60 * 60 * 1000);
    let refreshed = 0;
    const io = capture();
    updateNotice(io, ["inspect", "x"], { tty: true, refresh: () => refreshed++ });
    expect(io.stderr).toEqual([]);
    expect(refreshed).toBe(1);
    updateNotice(io, ["inspect", "x"], { tty: true, refresh: () => refreshed++ });
    expect(refreshed).toBe(1); // the attempt is recorded, so not again today
  });

  it("orders versions as releases do", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0-rc.2", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-rc.10", "1.0.0-rc.9")).toBe(1);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
  });
});

describe("geumul install and uninstall", () => {
  function fakeBlender(version: string) {
    const bin = path.join(home, "opt", `blender-${version}`, "blender");
    mkdirSync(path.dirname(bin), { recursive: true });
    writeFileSync(bin, `#!/bin/sh\necho "Blender ${version}"\necho "  build date: fake"\n`);
    chmodSync(bin, 0o755);
    return bin;
  }

  it("--yes sets up: settings, Blender found and recorded, this project, the skill linked", async () => {
    mkdirSync(path.join(home, ".claude"));
    const old = fakeBlender("4.2.0");
    const newer = fakeBlender("5.2.1");
    const project = mkdtempSync(path.join(tmpdir(), "geumul-instproj-"));
    mkdirSync(path.join(project, ".git"));
    const io = capture();
    const code = await main(["install", "--yes", "--no-browser", "--no-doctor", "--json"], { io, cwd: project });
    const report = JSON.parse(io.stdout.join(""));
    expect(code, JSON.stringify(report.steps)).toBe(0);
    const step = (name: string) => report.steps.find((s: { step: string }) => s.step === name);
    expect(step("settings")).toMatchObject({ status: "done" });
    expect(step("browser")).toMatchObject({ status: "skipped", detail: "--no-browser" });
    // The newest found wins.
    expect(step("Blender")).toMatchObject({ status: "done", detail: expect.stringContaining(`5.2.1 at ${newer}`) });
    expect(readFileSync(path.join(ghome, "config.toml"), "utf8")).toContain(`blender = "${newer}"`);
    expect(old).not.toBe(newer);
    expect(step("project")).toMatchObject({ status: "ok", detail: expect.stringContaining(project) });
    // A checkout links its own skill folder (an install.sh install links current's).
    const link = path.join(home, ".claude", "skills", "geumul");
    expect(step("skill")).toMatchObject({ status: "done" });
    expect(readlinkSync(link)).toBe(SKILL_DIR);
    expect(installJson()).toMatchObject({ method: "dev" });

    // Again: everything is already so.
    const again = capture();
    expect(await main(["install", "--yes", "--no-browser", "--no-doctor", "--json"], { io: again, cwd: project })).toBe(0);
    const steps = JSON.parse(again.stdout.join("")).steps as { step: string; status: string }[];
    expect(steps.filter((s) => s.step !== "browser").map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("asks first without --yes, and with no terminal to ask on, skips", async () => {
    mkdirSync(path.join(home, ".claude"));
    const io = capture();
    setAsk(async () => null);
    expect(await main(["install", "--no-browser", "--no-doctor"], { io, cwd: home })).toBe(0);
    expect(io.stdout.find((l) => l.includes("skill"))).toMatch(/^skipped +skill +no terminal to ask on; rerun with --yes$/);
    expect(existsSync(path.join(home, ".claude", "skills", "geumul"))).toBe(false);
    // Said no: the same.
    setAsk(async () => false);
    const no = capture();
    await main(["install", "--no-browser", "--no-doctor"], { io: no, cwd: home });
    expect(no.stdout.find((l) => l.includes("skill"))).toMatch(/not now$/);
  });

  it("never replaces a real skill folder, and never links outside the home folder", async () => {
    mkdirSync(path.join(home, ".claude", "skills", "geumul"), { recursive: true });
    writeFileSync(path.join(home, ".claude", "skills", "geumul", "SKILL.md"), "mine");
    const io = capture();
    await main(["install", "--yes", "--no-browser", "--no-doctor", "--json"], { io, cwd: home });
    const skill = JSON.parse(io.stdout.join("")).steps.find((s: { step: string }) => s.step === "skill");
    expect(skill).toMatchObject({ status: "skipped", detail: expect.stringContaining("is a real folder, not a link") });
    expect(readFileSync(path.join(home, ".claude", "skills", "geumul", "SKILL.md"), "utf8")).toBe("mine");

    // ~/.claude/skills leading out of the home folder: refused.
    rmSync(path.join(home, ".claude", "skills"), { recursive: true });
    const elsewhere = mkdtempSync(path.join(tmpdir(), "geumul-elsewhere-"));
    symlinkSync(elsewhere, path.join(home, ".claude", "skills"));
    const out = capture();
    await main(["install", "--yes", "--no-browser", "--no-doctor", "--json"], { io: out, cwd: home });
    expect(JSON.parse(out.stdout.join("")).steps.find((s: { step: string }) => s.step === "skill")).toMatchObject({ status: "skipped", detail: expect.stringContaining("leads outside") });
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("uninstall removes the install and its links, and keeps settings, projects and the user's own files", async () => {
    publish("0.1.0");
    expect((await installSh("--no-setup")).code).toBe(0);
    mkdirSync(path.join(home, ".claude", "skills"), { recursive: true });
    symlinkSync(path.join(ghome, "current", "skills", "geumul"), path.join(home, ".claude", "skills", "geumul"));
    writeFileSync(path.join(ghome, "config.toml"), '[user]\nname = "julia"\n');
    writeFileSync(path.join(ghome, "projects.json"), '{"version":1,"projects":[]}');
    writeFileSync(path.join(home, ".bashrc"), `alias ll='ls -l'\n${readFileSync(path.join(home, ".bashrc"), "utf8")}`);

    const refused = capture();
    setAsk(async () => null);
    expect(await main(["uninstall"], { io: refused })).toBe(2);
    expect(existsSync(path.join(ghome, "current"))).toBe(true);

    const io = capture();
    expect(await main(["uninstall", "--yes"], { io })).toBe(0);
    for (const gone of ["current", "versions", "bin", "install.json"]) expect(existsSync(path.join(ghome, gone)), gone).toBe(false);
    expect(() => lstatSync(path.join(home, ".claude", "skills", "geumul"))).toThrow();
    expect(readFileSync(path.join(home, ".bashrc"), "utf8")).not.toContain("# geumul");
    expect(readFileSync(path.join(home, ".bashrc"), "utf8")).toContain("alias ll='ls -l'");
    expect(readFileSync(path.join(ghome, "config.toml"), "utf8")).toContain("julia");
    expect(existsSync(path.join(ghome, "projects.json"))).toBe(true);
    expect(io.stdout).toContainEqual(expect.stringMatching(/^kept +every project's \.geumul\/ folder/));

    expect(await main(["uninstall", "--yes", "--purge"], { io: capture() })).toBe(0);
    expect(existsSync(ghome)).toBe(false);
  });
});
