import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  forgetProject,
  listProjects,
  projectRoot,
  readRegistry,
  registerProject,
  registryPath,
  slugify,
} from "../src/registry.ts";

/** A fake git repository: a folder with a .git directory and a subfolder. */
function repo(parent: string, name: string): string {
  const dir = path.join(parent, name);
  mkdirSync(path.join(dir, ".git"), { recursive: true });
  mkdirSync(path.join(dir, "scenes", "deep"), { recursive: true });
  return dir;
}

let work: string;

beforeEach(() => {
  process.env.GEUMUL_HOME = mkdtempSync(path.join(tmpdir(), "geumul-home-"));
  work = mkdtempSync(path.join(tmpdir(), "geumul-work-"));
});

describe("projectRoot", () => {
  it("finds the git top level from any folder inside it", () => {
    const dir = repo(work, "shelf");
    expect(projectRoot(path.join(dir, "scenes", "deep"))).toBe(dir);
    expect(projectRoot(dir)).toBe(dir);
  });

  it("returns null outside a repository", () => {
    expect(projectRoot(work)).toBeNull();
  });

  it("accepts a .git file, as a worktree has", () => {
    const dir = path.join(work, "wt");
    mkdirSync(dir);
    writeFileSync(path.join(dir, ".git"), "gitdir: /elsewhere\n");
    expect(projectRoot(dir)).toBe(dir);
  });
});

describe("registerProject", () => {
  it("adds a repository once, by its top level, under its folder's name", () => {
    const dir = repo(work, "Shelf Parts");
    const first = registerProject(path.join(dir, "scenes"), new Date("2026-12-05T12:00:00Z"));
    expect(first).toEqual({ slug: "shelf-parts", name: "Shelf Parts", path: dir, addedAt: "2026-12-05T12:00:00.000Z" });
    expect(registerProject(dir)).toEqual(first);
    expect(readRegistry()).toHaveLength(1);
  });

  it("gives a second folder with the same name a -2 slug", () => {
    const a = repo(path.join(work, "a"), "geumul");
    const b = repo(path.join(work, "b"), "geumul");
    expect(registerProject(a)?.slug).toBe("geumul");
    expect(registerProject(b)?.slug).toBe("geumul-2");
  });

  it("registers nothing outside a repository", () => {
    expect(registerProject(work)).toBeNull();
    expect(readRegistry()).toEqual([]);
  });

  it("writes a versioned file in GEUMUL_HOME", () => {
    registerProject(repo(work, "logo"));
    const file = JSON.parse(readFileSync(registryPath(), "utf8"));
    expect(file.version).toBe(1);
    expect(file.projects.map((p: { slug: string }) => p.slug)).toEqual(["logo"]);
  });

  it("says which file is broken rather than overwriting it", () => {
    mkdirSync(path.dirname(registryPath()), { recursive: true });
    writeFileSync(registryPath(), "{ not json");
    expect(() => registerProject(repo(work, "x"))).toThrow(/projects\.json isn't valid JSON/);
    expect(readFileSync(registryPath(), "utf8")).toBe("{ not json");
  });
});

describe("listProjects and forgetProject", () => {
  it("marks a project whose folder is gone as missing", () => {
    const keep = repo(work, "keep");
    const gone = repo(work, "gone");
    registerProject(keep);
    registerProject(gone);
    rmSync(gone, { recursive: true });
    expect(listProjects().map((p) => [p.slug, p.missing, p.scenes])).toEqual([
      ["keep", false, []],
      ["gone", true, []],
    ]);
  });

  it("forgets a project without touching its folder", () => {
    const dir = repo(work, "old-thing");
    registerProject(dir);
    expect(forgetProject("old-thing")).toBe(true);
    expect(forgetProject("old-thing")).toBe(false);
    expect(readRegistry()).toEqual([]);
    expect(projectRoot(dir)).toBe(dir);
  });
});

describe("slugify", () => {
  it("makes a URL-safe name, never an empty one", () => {
    expect(slugify("My Project (v2)")).toBe("my-project-v2");
    expect(slugify("그물")).toBe("project");
  });
});
