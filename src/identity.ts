// Who is writing, for the asset log's "by": a person ("julia"), or
// "agent:<name>". Nothing is hard-coded; it all comes from config.ts:
//
//   the CLI   GEUMUL_AGENT, else MYCELIUM_AGENT_HANDLE (set for Mycelium's agents),
//             else [user] name (project's config.toml, then the user's), else the login name
//   the app   [user] name, the same way: a click in the browser is the person's

import { loadConfig } from "./config.ts";

export const WHO = /^(agent:)?[a-z0-9][a-z0-9._-]{0,39}$/;

/** The person at this machine, as the project's config (or the user's) names them. */
export function person(root?: string): string {
  return String(loadConfig(root).get("user.name").value);
}

/** Who the CLI writes as. */
export function cliWho(root?: string): string {
  return String(loadConfig(root).writesAs().value);
}
