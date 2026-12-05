import { UsageError } from "./output.ts";

export interface Parsed {
  /** Positional arguments, in order. */
  args: string[];
  /** Flags: `--port 8080` and `--port=8080` give "8080"; a bare `--json` gives true. */
  flags: Map<string, string | true>;
}

/**
 * Splits argv into positionals and flags. `valued` names the flags that take
 * a value, so `--port 80 scene.json` reads as a flag and a positional. A flag
 * not in `known` is a usage error, so a typo never passes silently.
 */
export function parseArgs(argv: string[], known: { valued: string[]; bare: string[] }): Parsed {
  const args: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      args.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("--")) {
      args.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (known.valued.includes(name)) {
      const value = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (value === undefined || value === "") throw new UsageError(`--${name} needs a value`);
      flags.set(name, value);
    } else if (known.bare.includes(name)) {
      if (eq !== -1) throw new UsageError(`--${name} takes no value`);
      flags.set(name, true);
    } else {
      throw new UsageError(`unknown flag --${name}`);
    }
  }
  return { args, flags };
}

/** A port: 0 (any free port) to 65535. */
export function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) throw new UsageError(`--port must be a number from 0 to 65535, not "${value}"`);
  return port;
}
