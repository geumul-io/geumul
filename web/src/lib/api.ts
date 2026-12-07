// The local server's API, as the page reads it. The shapes match
// geumul-cli's home.py and server/app.py.

import type { FeedFrame } from "@/scene/feed.ts";

export interface Project {
  slug: string;
  name: string;
  path: string;
  addedAt: string;
  missing: boolean;
  scenes: string[];
  /** Each scene's shots, by the scene's name: only scenes that have any. */
  shots: Record<string, { name: string; duration: number }[]>;
  /** Its Mycelium room: mycelium.room in its own .geumul/config.toml. Null: none yet, so the thread panel asks. */
  room: string | null;
}

/** Sets the project's Mycelium room (null unsets it): POST /api/projects/:slug/room. */
export async function setProjectRoom(slug: string, room: string | null): Promise<Project> {
  const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/room`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ room }),
  });
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || `room: ${res.status}`);
  return (await res.json()) as Project;
}

export async function fetchProjects(): Promise<Project[]> {
  const res = await fetch("/api/projects");
  if (!res.ok) throw new Error(`projects: ${res.status}`);
  return ((await res.json()) as { projects: Project[] }).projects;
}

/** Why adding a project didn't work: the server's sentence, and what kind of failure it was. */
export class AddProjectError extends Error {
  /** `refused`: the folder can't be a project (the message says why). `busy`: a folder picker is
   * already open. `no-picker`: this machine can't show one. `failed`: anything else. */
  constructor(
    readonly kind: "refused" | "busy" | "no-picker" | "failed",
    message: string,
  ) {
    super(message);
  }
}

async function projectReply<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let message = `Adding the folder failed (${res.status}).`;
  try {
    message = ((await res.json()) as { error?: string }).error ?? message;
  } catch {
    // keep the status line
  }
  // a server older than these routes (404, 405) can't show a picker either: the terminal line it is
  const kind = res.status === 400 ? "refused" : res.status === 409 ? "busy" : [404, 405, 501].includes(res.status) ? "no-picker" : "failed";
  throw new AddProjectError(kind, message);
}

/** Adds a folder to the project list (the same folder again answers its project). */
export async function addProject(path: string): Promise<Project> {
  const res = await fetch("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
  return projectReply<Project>(res);
}

/** Shows the machine's folder picker and adds the folder chosen; null when it was cancelled. */
export async function pickProject(): Promise<Project | null> {
  return (await projectReply<{ project: Project | null }>(await fetch("/api/projects/pick", { method: "POST" }))).project;
}

/** Copies geumul's example into ~/geumul-example (once) and adds it. */
export async function exampleProject(): Promise<Project> {
  return projectReply<Project>(await fetch("/api/projects/example", { method: "POST" }));
}

/** Takes a project off the list. Its folder is not touched. */
export async function forgetProject(slug: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/forget`, { method: "POST" });
  if (!res.ok) throw new Error(`forget ${slug}: ${res.status}`);
}

/**
 * Writes values into a scene file, as Julia's (`remove: true` takes a key out). Rejects with the server's
 * reason, one line per problem, when the scene would no longer read.
 */
export async function setSceneValues(project: string, scene: string, edits: { path: string; value?: unknown; remove?: true }[]): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/scenes/${encodeURIComponent(scene)}/set`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ edits }),
  });
  if (res.ok) return;
  let reason = `the write failed (${res.status})`;
  try {
    const body = (await res.json()) as { errors?: string[]; error?: string };
    reason = body.errors?.join("\n") ?? body.error ?? reason;
  } catch {
    // keep the status line
  }
  throw new Error(reason);
}

/** A feed's recorded run, as `geumul runs` lists it (geumul-cli's scene/feeds.py). */
export interface RunSummary {
  run: string;
  started: string | null;
  by: string | null;
  frames: number;
  /** The first and last t, in the feed's seconds. */
  t: [number, number] | null;
  /** Still coming in. */
  recording?: boolean;
}

const runsUrl = (project: string, scene: string) => `/api/projects/${encodeURIComponent(project)}/scenes/${encodeURIComponent(scene)}/runs`;

/** A scene's runs, newest first: GET …/scenes/:scene/runs. */
export async function fetchRuns(project: string, scene: string): Promise<RunSummary[]> {
  const res = await fetch(runsUrl(project, scene));
  if (!res.ok) return [];
  return ((await res.json()) as { runs?: RunSummary[] }).runs ?? [];
}

/** A run's frames, from its JSONL: GET …/runs/:run. */
export async function fetchRun(project: string, scene: string, run: string): Promise<FeedFrame[]> {
  const res = await fetch(`${runsUrl(project, scene)}/${encodeURIComponent(run)}`);
  if (!res.ok) throw new Error(`couldn't read run ${run} (${res.status})`);
  const frames: FeedFrame[] = [];
  for (const line of (await res.text()).split("\n")) {
    if (!line.trim()) continue;
    try {
      frames.push(JSON.parse(line) as FeedFrame);
    } catch {
      // a last line cut short
    }
  }
  return frames;
}
