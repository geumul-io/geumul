// Settings, in TOML as Mycelium keeps them:
//
//   ~/.geumul/config.toml              the user's (GEUMUL_HOME moves it)
//   <project>/.geumul/config.toml      the project's: committed, and it wins
//
// Each value is looked up in that order, project first, then falls back to a
// default; `geumul config --sources` says where each one came from. Who the
// CLI writes as comes first from the environment: GEUMUL_AGENT, or Mycelium's
// agent handle.
//
//   [user]      name        who you are in the asset log ("julia"); default: the login name
//   [server]    public_url  the base for links geumul prints; default http://127.0.0.1:5180
//   [mycelium]  enabled, cli, room, backlinks: read and checked, not used yet
//   [tools]     blender     the Blender to use; `geumul install` records the one it finds
//   [update]    check       the daily "a newer release is out" line (default true); channel stable|nightly

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { parse, stringify, TomlError } from "smol-toml";
import { geumulHome } from "./registry.ts";

type Kind = "name" | "url" | "bool" | "text" | "channel";

interface KeySpec {
  kind: Kind;
  help: string;
  /** The default, or undefined for none. */
  fallback: () => string | boolean | undefined;
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;

function login(): string | undefined {
  try {
    const n = userInfo().username.toLowerCase();
    return NAME.test(n) ? n : undefined;
  } catch {
    return undefined; // no passwd entry (a container)
  }
}

export const KEYS: Record<string, KeySpec> = {
  "user.name": { kind: "name", help: "who you are in the asset log", fallback: () => login() ?? "someone" },
  "server.public_url": { kind: "url", help: "the base for links geumul prints", fallback: () => "http://127.0.0.1:5180" },
  "mycelium.enabled": { kind: "bool", help: "link assets with Mycelium (not used yet)", fallback: () => false },
  "mycelium.cli": { kind: "text", help: "the mycelium command (not used yet)", fallback: () => "mycelium" },
  "mycelium.room": { kind: "text", help: "the Mycelium room for this project (not used yet)", fallback: () => undefined },
  "tools.blender": { kind: "text", help: "the Blender geumul uses (geumul install finds one)", fallback: () => undefined },
  "update.check": { kind: "bool", help: "say once a day when a newer release is out", fallback: () => true },
  "update.channel": { kind: "channel", help: "which releases geumul update follows: stable or nightly", fallback: () => "stable" },
  "mycelium.backlinks": { kind: "bool", help: "show Mycelium threads that mention an asset (not used yet)", fallback: () => false },
};

export type Value = string | boolean;

export interface Answer {
  value: Value | undefined;
  /** In plain words: "project /p/.geumul/config.toml", "user ~/.geumul/config.toml", "default". */
  source: string;
}

export class ConfigError extends Error {}

export const userConfigPath = () => path.join(geumulHome(), "config.toml");
export const projectConfigPath = (root: string) => path.join(root, ".geumul", "config.toml");

/** Checks one value against its key; the error says what's wanted. */
function check(key: string, v: unknown): Value {
  const spec = KEYS[key];
  switch (spec.kind) {
    case "bool":
      if (typeof v !== "boolean") throw new ConfigError(`${key} is true or false`);
      return v;
    case "name":
      if (typeof v !== "string" || !NAME.test(v)) throw new ConfigError(`${key} is a short name: lower-case letters, digits, . _ -`);
      return v;
    case "url": {
      let u: URL | undefined;
      try {
        u = typeof v === "string" ? new URL(v) : undefined;
      } catch {
        // not a URL
      }
      if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) throw new ConfigError(`${key} is an http(s) URL, such as http://127.0.0.1:5180`);
      return (v as string).replace(/\/+$/, "");
    }
    case "text":
      if (typeof v !== "string" || !v.trim()) throw new ConfigError(`${key} is some text`);
      return v;
    case "channel":
      if (v !== "stable" && v !== "nightly") throw new ConfigError(`${key} is stable or nightly`);
      return v;
  }
}

interface Layer {
  file: string;
  label: string;
  values: Map<string, Value>;
}

function readLayer(file: string, label: string, problems: string[]): Layer {
  const values = new Map<string, Value>();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { file, label, values };
  }
  let doc: Record<string, unknown>;
  try {
    doc = parse(text) as Record<string, unknown>;
  } catch (e) {
    problems.push(`${file}: ${e instanceof TomlError ? e.message.split("\n")[0] : String(e)}`);
    return { file, label, values };
  }
  for (const [section, table] of Object.entries(doc)) {
    if (!table || typeof table !== "object" || Array.isArray(table)) {
      problems.push(`${file}: ${section} isn't a [section] geumul knows`);
      continue;
    }
    for (const [name, v] of Object.entries(table)) {
      const key = `${section}.${name}`;
      if (!KEYS[key]) {
        problems.push(`${file}: unknown setting ${key} (known: ${Object.keys(KEYS).join(", ")})`);
        continue;
      }
      try {
        values.set(key, check(key, v));
      } catch (e) {
        problems.push(`${file}: ${(e as Error).message}; ignored`);
      }
    }
  }
  return { file, label, values };
}

export interface Config {
  get(key: string): Answer;
  /** Who the CLI writes as: the agent from the environment, else user.name. */
  writesAs(): Answer;
  /** Settings that didn't read: a file that isn't TOML, an unknown key, a wrong value. Each was skipped. */
  problems: string[];
}

const short = (file: string) => {
  const home = process.env.HOME;
  return home && file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
};

/** The settings for a project (or for no project), project over user over default. */
export function loadConfig(root?: string): Config {
  const problems: string[] = [];
  const layers = [
    ...(root ? [readLayer(projectConfigPath(root), "project", problems)] : []),
    readLayer(userConfigPath(), "user", problems),
  ];
  const get = (key: string): Answer => {
    if (!KEYS[key]) throw new ConfigError(`unknown setting ${key} (known: ${Object.keys(KEYS).join(", ")})`);
    for (const l of layers) if (l.values.has(key)) return { value: l.values.get(key), source: `${l.label} ${short(l.file)}` };
    const value = KEYS[key].fallback();
    return { value, source: key === "user.name" && value !== "someone" ? "default (the login name)" : "default" };
  };
  return {
    get,
    writesAs() {
      for (const env of ["GEUMUL_AGENT", "MYCELIUM_AGENT_HANDLE"]) {
        const n = process.env[env]?.trim().replace(/^@/, "").toLowerCase();
        if (n && NAME.test(n)) return { value: `agent:${n}`, source: `env ${env}` };
      }
      return get("user.name");
    },
    problems,
  };
}

/** Turns command-line text into a key's value: "true"/"false" for a switch. */
export function parseValue(key: string, text: string): Value {
  if (!KEYS[key]) throw new ConfigError(`unknown setting ${key} (known: ${Object.keys(KEYS).join(", ")})`);
  if (KEYS[key].kind === "bool") {
    if (text !== "true" && text !== "false") throw new ConfigError(`${key} is true or false`);
    return text === "true";
  }
  return check(key, text);
}

/** Sets one key in a config file, keeping the file's other settings. (Comments in it aren't kept.) */
export function setValue(file: string, key: string, text: string): Value {
  const value = parseValue(key, text);
  let doc: Record<string, Record<string, unknown>> = {};
  try {
    doc = parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new ConfigError(`${file} doesn't read as TOML, so it isn't changed: ${(e as Error).message.split("\n")[0]}`);
  }
  const [section, name] = key.split(".");
  doc[section] = { ...(doc[section] ?? {}), [name]: value };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, stringify(doc).trimEnd() + "\n");
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return value;
}
