import { UsageError } from "./output.ts";

export interface Parsed {
  /** Positional arguments, in order. */
  args: string[];
  /** Flags: `--port 8080` and `--port=8080` give "8080"; a bare `--json` gives true. A repeated flag keeps its last value here. */
  flags: Map<string, string | true>;
  /** Every value of a repeatable flag, in order. */
  lists: Map<string, string[]>;
}

export interface Known {
  /** Flags that take a value. */
  valued: string[];
  /** Flags that take none. */
  bare: string[];
  /**
   * Flags whose value is optional: `--sheet` alone, or `--sheet=dark`, or
   * `--sheet dark` when the next word matches the pattern (so `--sheet logo`
   * still reads logo as the scene).
   */
  optional?: Record<string, RegExp>;
  /** Valued flags that may be given more than once. */
  repeat?: string[];
}

/**
 * Splits argv into positionals and flags. `valued` names the flags that take
 * a value, so `--port 80 scene.json` reads as a flag and a positional. A flag
 * not known is a usage error, so a typo never passes silently.
 */
export function parseArgs(argv: string[], known: Known): Parsed {
  const args: string[] = [];
  const flags = new Map<string, string | true>();
  const lists = new Map<string, string[]>();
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
      if (flags.has(name) && !known.repeat?.includes(name)) throw new UsageError(`--${name} is given twice`);
      flags.set(name, value);
      lists.set(name, [...(lists.get(name) ?? []), value]);
    } else if (known.optional && Object.hasOwn(known.optional, name)) {
      if (eq !== -1) {
        const value = a.slice(eq + 1);
        if (!value) throw new UsageError(`--${name}= needs a value, or leave out the =`);
        flags.set(name, value);
      } else if (i + 1 < argv.length && known.optional[name].test(argv[i + 1])) {
        flags.set(name, argv[++i]);
      } else {
        flags.set(name, true);
      }
    } else if (known.bare.includes(name)) {
      if (eq !== -1) throw new UsageError(`--${name} takes no value`);
      flags.set(name, true);
    } else {
      throw new UsageError(`unknown flag --${name}`);
    }
  }
  return { args, flags, lists };
}

/** A port: 0 (any free port) to 65535. */
export function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) throw new UsageError(`--port must be a number from 0 to 65535, not "${value}"`);
  return port;
}
