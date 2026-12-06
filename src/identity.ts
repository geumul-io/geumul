// Who is writing, for the asset log's "by": "julia" (a person), or
// "agent:<name>". Nothing is hard-coded:
//
//   an agent     GEUMUL_AGENT, else MYCELIUM_AGENT_HANDLE (set for Mycelium's
//                agents), else "agent" in ~/.geumul/config.json
//   a person     "person" in ~/.geumul/config.json, else the login name
//
// The CLI writes as the agent when there is one, else as the person; the app
// (a click in the browser) always writes as the person.

import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { geumulHome } from "./registry.ts";

const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const WHO = /^(agent:)?[a-z0-9][a-z0-9._-]{0,39}$/;

function clean(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const n = name.trim().replace(/^@/, "").toLowerCase();
  return NAME.test(n) ? n : undefined;
}

function config(): { person?: unknown; agent?: unknown } {
  try {
    return JSON.parse(readFileSync(path.join(geumulHome(), "config.json"), "utf8")) as { person?: unknown; agent?: unknown };
  } catch {
    return {};
  }
}

/** The person at this machine. */
export function person(): string {
  let login: string | undefined;
  try {
    login = userInfo().username;
  } catch {
    // no passwd entry (a container)
  }
  return clean(config().person) ?? clean(login) ?? "someone";
}

/** Who the CLI writes as. */
export function cliWho(): string {
  const agent = clean(process.env.GEUMUL_AGENT) ?? clean(process.env.MYCELIUM_AGENT_HANDLE) ?? clean(config().agent);
  return agent ? `agent:${agent}` : person();
}
