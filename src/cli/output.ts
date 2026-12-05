// How every geumul command talks, following shotkit's conventions:
//
//   stdout  the result and nothing else: a path, a URL, or the text that is
//           the result. With --json, one JSON object.
//   stderr  one timing line, `[geumul] app · 42ms · …`, then any warnings, one
//           per line. A failure is one line, last.
//
// Exit codes: 0 ok, 1 a check failed, 2 usage or input error, 3 engine error.

export const EXIT = { ok: 0, check: 1, usage: 2, engine: 3 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

export const processIo: Io = {
  out: (line) => process.stdout.write(line + "\n"),
  err: (line) => process.stderr.write(line + "\n"),
};

/** The timing line: the command, how long it took, then what it made. */
export function timing(io: Io, command: string, ms: number, ...parts: string[]): void {
  io.err(["[geumul] " + command, `${Math.round(ms)}ms`, ...parts].join(" · "));
}

export function warn(io: Io, message: string): void {
  io.err(`[geumul] warn: ${message}`);
}

/** Reports a failure as one line and returns the exit code to use. */
export function fail(io: Io, code: ExitCode, message: string): ExitCode {
  io.err(`[geumul] error: ${message}`);
  return code;
}

/** A usage or input mistake the caller can fix. */
export class UsageError extends Error {}
