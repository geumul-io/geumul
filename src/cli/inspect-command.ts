// `geumul inspect <scene|model.glb>`: the scene or model as text, on stdout.

import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "./args.ts";
import { EXIT, timing, UsageError, type ExitCode, type Io } from "./output.ts";
import { projectFor } from "./scene-commands.ts";
import { GltfError } from "../scene/gltf.ts";
import { resolveScene } from "../scene/files.ts";
import { inspectModel, inspectScene } from "../scene/inspect.ts";

export function inspect(argv: string[], io: Io, cwd: string): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["project"], bare: ["json"] });
  const [target, extra] = args;
  if (!target) throw new UsageError("inspect needs a scene (its name or file) or a model (.glb or .gltf)");
  if (extra) throw new UsageError(`inspect takes one scene or model, got "${extra}" as well`);

  let report;
  if (/\.(glb|gltf)$/i.test(target)) {
    const file = path.resolve(cwd, target);
    if (!existsSync(file)) throw new UsageError(`no such file ${target}`);
    try {
      report = inspectModel(file, cwd);
    } catch (e) {
      if (e instanceof GltfError || e instanceof SyntaxError) throw new UsageError(e.message);
      throw e;
    }
  } else {
    const root = projectFor(cwd, typeof flags.get("project") === "string" ? (flags.get("project") as string) : undefined);
    const ref = resolveScene(root, target, cwd);
    if (!ref) throw new UsageError(`no scene "${target}" in ${root}`);
    report = inspectScene(root, ref);
  }
  io.out(flags.has("json") ? JSON.stringify(report.data) : report.text);
  timing(io, "inspect", performance.now() - t0, path.basename(target));
  for (const e of report.errors) io.err(`[geumul] error: ${e}`);
  return report.errors.length ? EXIT.usage : EXIT.ok;
}
