// `geumul new`, `set` and `changes`: the scene file from the command line.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "./args.ts";
import { EXIT, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import { projectRoot, registerProject } from "../registry.ts";
import { LockedError } from "../lock.ts";
import { call, chooseServer, portFrom, writeLocally } from "./server-client.ts";
import { describeChange, whoName, type Change, type LogEntry } from "../scene/changes.ts";
import { parseAssignment } from "../scene/edit.ts";
import { inside, readLog, resolveScene, SCENE_SUFFIX, SceneError, problemLine, writeScene, type SceneRef } from "../scene/files.ts";

/** The project a command works on: --project, GEUMUL_PROJECT, or the git top-level. */
export function projectFor(cwd: string, flag?: string): string {
  const given = flag ?? process.env.GEUMUL_PROJECT;
  if (given) {
    const root = path.resolve(cwd, given);
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`no such project folder ${given}`);
    return root;
  }
  return projectRoot(cwd) ?? cwd;
}

function sceneArg(root: string, name: string | undefined, cwd: string, command: string): SceneRef {
  if (!name) throw new UsageError(`${command} needs a scene: its name, or a path to its ${SCENE_SUFFIX} file`);
  const ref = resolveScene(root, name, cwd);
  if (!ref) throw new UsageError(`no scene "${name}" in ${root}; \`geumul new ${name.replace(SCENE_SUFFIX, "")}\` starts one`);
  return ref;
}

const NAME = /^[a-z0-9][a-z0-9_-]*$/i;

function template(name: string, from?: { object: string; source: string }): string {
  const object = from
    ? `    "${from.object}": { "source": "${from.source}" }`
    : `    "cube": { "build": { "primitive": "box", "size": "20cm" }, "at": [0, "10cm", 0], "material": "clay" }`;
  return `// ${name}: a geumul scene. Bare lengths are in "units"; others say theirs ("44cm").
// Edit it by hand, with \`geumul set\`, or in the studio (\`geumul app\`).
{
  "geumul": 1,
  "units": "m",
  "up": "+y",
  "objects": {
${object}
  },
  "materials": {
    "clay": { "baseColor": "#d9d9d9", "roughness": 0.6 }
  },
  "lights": {
    "key": { "type": "directional", "intensity": 3, "direction": [-0.4, -1, -0.3], "shadow": true }
  },
  "environment": { "hdri": "studio", "intensity": 1 },
  "look": { "toneMapping": "pbr-neutral", "exposure": 0 },
  "camera": { "view": "iso", "fit": 0.8, "fov": 35 }
}
`;
}

export function newScene(argv: string[], io: Io, cwd: string): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["from", "project"], bare: ["json"] });
  const [name, extra] = args;
  if (!name) throw new UsageError("new needs a name: `geumul new logo`");
  if (extra) throw new UsageError(`new takes one name, got "${extra}" as well`);
  if (!NAME.test(name)) throw new UsageError(`"${name}" isn't a scene name; use letters, digits, - and _`);
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const file = path.join(root, "scenes", `${name}${SCENE_SUFFIX}`);
  if (existsSync(file)) throw new UsageError(`${path.relative(root, file)} already exists`);

  let from: { object: string; source: string } | undefined;
  if (flags.has("from")) {
    const model = path.resolve(cwd, flags.get("from") as string);
    if (!existsSync(model)) throw new UsageError(`no such file ${flags.get("from")}`);
    if (!/\.(glb|gltf)$/i.test(model)) throw new UsageError("--from takes a .glb or .gltf file");
    if (!inside(root, model)) throw new UsageError(`${flags.get("from")} is outside the project; copy it in first`);
    const object = path.basename(model).replace(/\.(glb|gltf)$/i, "").replace(/[^\w-]/g, "_") || "model";
    from = { object, source: path.relative(root, model).split(path.sep).join("/") };
  }

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, template(name, from), { flag: "wx" });
  if (flags.has("json")) io.out(JSON.stringify({ path: file, name }));
  else io.out(file);
  timing(io, "new", performance.now() - t0, path.relative(root, file));
  return EXIT.ok;
}

/**
 * `geumul set`: the edits go to the geumul server, the one writer of scene
 * files, so an agent's edit and Julia's in the studio can't overwrite each
 * other. With no server to be had (GEUMUL_WRITER=local, or the web app isn't
 * built), it writes here, under the project's scenes lock.
 */
export async function setScene(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["project", "port"], bare: ["json"] });
  const [name, ...assignments] = args;
  if (!assignments.length) throw new UsageError("set needs a scene and at least one path=value, such as `geumul set logo materials.wire.roughness=0.2`");
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const ref = sceneArg(root, name, cwd, "set");
  const edits = assignments.map((a) => {
    try {
      return parseAssignment(a);
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
  });

  let result: { changes: Change[]; warnings: string[] } | undefined;
  let note: string | undefined;
  const project = writeLocally() ? null : registerProject(root);
  if (project) {
    try {
      const server = await chooseServer(portFrom(flags), io, false);
      note = server.note;
      const r = await call<{ changes: Change[]; warnings: string[]; errors?: string[]; error?: string }>(
        server.port,
        `/api/projects/${encodeURIComponent(project.slug)}/scenes/${encodeURIComponent(ref.name)}/set`,
        { edits },
      );
      if (r.status === 422) throw new ScenesProblems(r.body.errors ?? [r.body.error ?? `${ref.rel}: the write was refused`]);
      if (r.status !== 200) throw new Error(`the geumul server answered ${r.status}: ${r.body.error ?? r.body.errors?.join("; ") ?? ""}`);
      result = r.body;
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      // No server could be had: write here instead, under the lock.
      warn(io, `${e.message}; writing ${ref.rel} directly`);
    }
  }
  if (!result) {
    try {
      result = writeScene(root, ref, edits, "agent");
    } catch (e) {
      if (e instanceof SceneError) throw new ScenesProblems(e.problems.map((p) => problemLine(ref, p)));
      if (e instanceof LockedError) throw e;
      throw new UsageError(`${ref.rel}: ${(e as Error).message}`);
    }
  }
  if (flags.has("json")) io.out(JSON.stringify({ path: ref.file, changes: result.changes, warnings: result.warnings }));
  else io.out(ref.file);
  const n = result.changes.length;
  timing(io, "set", performance.now() - t0, n === 0 ? "no change" : n === 1 ? describeChange(result.changes[0]) : `${n} changes`, ref.rel);
  if (note) io.err(`[geumul] note: ${note}`);
  for (const w of result.warnings) warn(io, w);
  return EXIT.ok;
}

/** Problems with a scene: each one is its own error line. */
export class ScenesProblems extends Error {
  readonly lines: string[];
  constructor(lines: string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

export function changes(argv: string[], io: Io, cwd: string, now = new Date()): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["since", "project"], bare: ["json"] });
  const [name, extra] = args;
  if (extra) throw new UsageError(`changes takes one scene, got "${extra}" as well`);
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const ref = sceneArg(root, name, cwd, "changes");
  let log = readLog(root, ref);
  if (flags.has("since")) {
    const since = sinceTime(flags.get("since") as string, log, now);
    log = log.filter((e) => Date.parse(e.at) > since);
  }
  if (flags.has("json")) io.out(JSON.stringify({ path: ref.file, changes: log }));
  else for (const e of log) io.out(changeLine(e, now));
  timing(io, "changes", performance.now() - t0, `${log.length} ${log.length === 1 ? "change" : "changes"}`, ref.rel);
  return EXIT.ok;
}

/** `--since 10m`, `2h`, `1d`, an ISO time, or `last` (since the agent's own last change). */
function sinceTime(value: string, log: LogEntry[], now: Date): number {
  if (value === "last") {
    const mine = log.findLast((e) => e.who === "agent");
    return mine ? Date.parse(mine.at) : 0;
  }
  const rel = /^(\d+)(s|m|h|d)$/.exec(value);
  if (rel) return now.getTime() - Number(rel[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[rel[2] as "s" | "m" | "h" | "d"];
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new UsageError(`--since takes 10m, 2h, 1d, a time such as 2026-12-05T14:00, or last; got "${value}"`);
  return t;
}

/** `Julia  14:03  lights.key.intensity 3 → 5`, with the date when it isn't today. */
export function changeLine(e: LogEntry, now: Date): string {
  const at = new Date(e.at);
  const time = at.toTimeString().slice(0, 5);
  const when = at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
  return `${whoName(e.who).padEnd(5)}  ${when}  ${describeChange(e)}`;
}
