// `geumul config`: geumul's settings, where each one comes from, and setting one.

import { parseArgs } from "./args.ts";
import { EXIT, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import { ConfigError, KEYS, loadConfig, projectConfigPath, setValue, userConfigPath, type Answer } from "../config.ts";
import { projectRoot } from "../registry.ts";
import { projectFor } from "./scene-commands.ts";

export const CONFIG_USAGE = `  geumul config [--sources]                     every setting and its value (and where it came from)
  geumul config get <key> [--sources]           one setting's value
  geumul config set <key> <value> [--scope user|project]
                                                 in ~/.geumul/config.toml (user, the default) or the project's
                                                 .geumul/config.toml, which is committed and wins
  Settings: ${Object.keys(KEYS).join(", ")}`;

const show = (v: Answer["value"]) => (v === undefined ? "(not set)" : typeof v === "string" ? JSON.stringify(v) : String(v));

export function config(argv: string[], io: Io, cwd: string): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["project", "scope"], bare: ["json", "sources"] });
  const [verb, key, value, extra] = args;
  const given = flags.get("project") as string | undefined;
  const root = given ? projectFor(cwd, given) : (projectRoot(cwd) ?? undefined);
  const sources = flags.has("sources");
  try {
    if (verb === undefined) {
      if (flags.has("scope")) throw new UsageError("--scope goes with config set");
      const c = loadConfig(root);
      const all = Object.fromEntries(Object.keys(KEYS).map((k) => [k, c.get(k)]));
      if (flags.has("json")) io.out(JSON.stringify({ settings: all, writesAs: c.writesAs(), problems: c.problems }));
      else {
        for (const [k, a] of Object.entries(all)) io.out(`${k} = ${show(a.value)}${sources ? `   # ${a.source}` : ""}`);
        if (sources) {
          const w = c.writesAs();
          io.out(`# the CLI writes as ${w.value} (${w.source})`);
        }
      }
      timing(io, "config", performance.now() - t0, root ? `project ${root}` : "no project");
      for (const p of c.problems) warn(io, p);
      return EXIT.ok;
    }
    if (verb === "get") {
      if (!key || value !== undefined) throw new UsageError("config get takes one setting, such as `geumul config get user.name`");
      const c = loadConfig(root);
      const a = c.get(key);
      if (flags.has("json")) io.out(JSON.stringify({ key, ...a }));
      else io.out(a.value === undefined ? "" : String(a.value) + (sources ? `   # ${a.source}` : ""));
      timing(io, "config get", performance.now() - t0, key, a.source);
      for (const p of c.problems) warn(io, p);
      return EXIT.ok;
    }
    if (verb === "set") {
      if (!key || value === undefined || extra !== undefined) throw new UsageError('config set takes a setting and a value, such as `geumul config set user.name julia`');
      const scope = (flags.get("scope") as string | undefined) ?? "user";
      if (scope !== "user" && scope !== "project") throw new UsageError("--scope is user or project");
      if (scope === "project" && !root) throw new UsageError("--scope project needs a project: run it inside one (a git repository), or give --project");
      const file = scope === "user" ? userConfigPath() : projectConfigPath(root!);
      const v = setValue(file, key, value);
      io.out(flags.has("json") ? JSON.stringify({ key, value: v, file }) : file);
      timing(io, "config set", performance.now() - t0, `${key} = ${show(v)}`, scope);
      return EXIT.ok;
    }
    throw new UsageError(`config takes get or set, not "${verb}"; \`geumul config\` lists the settings`);
  } catch (e) {
    if (e instanceof ConfigError) throw new UsageError(e.message);
    throw e;
  }
}
