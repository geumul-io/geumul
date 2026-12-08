// The local server's API, as the page reads it. The shapes match
// geumul-cli's home.py and server/app.py.

import type { Who } from "@/scene/changes.ts";
import type { FeedFrame } from "@/scene/feed.ts";
import type { ScenePush } from "@/scene/live.ts";
import type { SceneVersion } from "@/scene/versions.ts";

/** When a scene was last edited (GET /api/projects' `edited`). */
export interface SceneEdited {
  /** ISO 8601. */
  at: string;
  who?: Who;
}

export interface Project {
  slug: string;
  name: string;
  path: string;
  addedAt: string;
  missing: boolean;
  scenes: string[];
  /** Each scene's file, by the scene's name, from the project's folder. Optional: an older server leaves it out. */
  sceneFiles?: Record<string, string>;
  /** Each scene's shots, by the scene's name: only scenes that have any. */
  shots: Record<string, { name: string; duration: number }[]>;
  /** When each scene was last edited, by its name: its newest change and who made it, or, with no
   * `who`, its file's time when the file is newer (changed on disk) or it has no changes. */
  edited: Record<string, SceneEdited>;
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

/** Another checkout of a project's repository, off the project list, with scenes in it. */
export interface Checkout {
  /** Absolute. */
  path: string;
  /** Its scenes' files, from its folder. */
  scenes: string[];
}

/** The project's repository's other checkouts that hold scenes: GET /api/projects/:slug/checkouts. */
export async function fetchCheckouts(slug: string): Promise<Checkout[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/checkouts`);
  if (!res.ok) throw new Error(`checkouts: ${res.status}`);
  return ((await res.json()) as { checkouts: Checkout[] }).checkouts;
}

/** Shows a project's file in the file manager, on the machine the server runs on: POST /api/reveal. */
export async function revealFile(path: string): Promise<void> {
  const res = await fetch("/api/reveal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `reveal: ${res.status}`);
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
export async function setSceneValues(project: string, scene: string, edits: { path: string; value?: unknown; remove?: true }[]): Promise<{ note?: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/scenes/${encodeURIComponent(scene)}/set`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ edits }),
  });
  // `note`, said once: the write made a JSON scene USD, and where its JSON went
  if (res.ok) return written(res);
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

/** A shot's video as the render added it: the asset, its new version, and the note. */
export interface RenderedShot {
  id: string;
  path: string;
  v: number;
  result: "added" | "version" | "same";
  note: string;
}

/**
 * Renders a shot as an MP4 and adds it as a version (POST /api/render, as `geumul render <scene>
 * --shot <name> --video [--draft]` does), hearing of each frame as it's drawn. Rejects with the
 * server's reason.
 */
export async function renderShot(project: string, scene: string, shot: string, draft: boolean, heard: (frame: number, of: number) => void): Promise<RenderedShot> {
  const res = await fetch("/api/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project, target: scene, progress: true, options: { shot, video: true, ...(draft ? { draft: true } : {}) } }),
  });
  const answer = (status: number, body: { added?: RenderedShot; error?: string; errors?: string[] }): RenderedShot => {
    if (status === 200 && body.added) return body.added;
    throw new Error(body.errors?.join("\n") ?? body.error ?? `the render failed (${status})`);
  };
  if (!(res.headers.get("content-type") ?? "").includes("ndjson") || !res.body) {
    let body = {};
    try {
      body = await res.json();
    } catch {
      // the status says it
    }
    return answer(res.status, body);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let held = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    held += value;
    let at: number;
    while ((at = held.indexOf("\n")) >= 0) {
      const line = JSON.parse(held.slice(0, at)) as { frame?: number; of?: number; status?: number; body?: Parameters<typeof answer>[1] };
      held = held.slice(at + 1);
      if (line.status !== undefined) return answer(line.status, line.body ?? {});
      if (line.frame !== undefined && line.of !== undefined) heard(line.frame, line.of);
    }
  }
  throw new Error("the geumul server stopped before it answered");
}

// ---------- a scene's versions (0.1.4; @formats's PR 2 is the server's side) ----------

const sceneUrl = (project: string, scene: string) => `/api/projects/${encodeURIComponent(project)}/scenes/${encodeURIComponent(scene)}`;

/** What a refused request said, or `fallback`. */
async function said(res: Response, fallback: string): Promise<string> {
  const b = (await res.json().catch(() => null)) as { error?: string; errors?: string[] } | null;
  return b?.error ?? b?.errors?.join("\n") ?? fallback;
}

/** A scene's versions, oldest first. */
export async function fetchSceneVersions(project: string, scene: string): Promise<SceneVersion[]> {
  const res = await fetch(`${sceneUrl(project, scene)}/versions`);
  if (!res.ok) throw new Error(await said(res, `versions of ${scene}: ${res.status}`));
  return ((await res.json()) as { versions: SceneVersion[] }).versions;
}

/** The scene as it was after version `v`. */
export async function fetchSceneAt(project: string, scene: string, v: number): Promise<ScenePush> {
  const res = await fetch(`${sceneUrl(project, scene)}?v=${v}`);
  if (!res.ok) throw new Error(await said(res, `${scene} at v${v}: ${res.status}`));
  return (await res.json()) as ScenePush;
}

/** Saves version `v` back as the scene's newest version. */
export async function restoreScene(project: string, scene: string, v: number): Promise<{ note?: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/assets/restore`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scene, v }),
  });
  if (!res.ok) throw new Error(await said(res, `restore ${scene} to v${v}: ${res.status}`));
  return written(res);
}

/** A scene write's reply, for its `note`; an older server's empty reply says none. */
async function written(res: Response): Promise<{ note?: string }> {
  const body = (await res.json().catch(() => null)) as { note?: unknown } | null;
  return typeof body?.note === "string" && body.note ? { note: body.note } : {};
}

/** An Activity row to take back: a scene's version, a model's, or a move (its m_… id). */
export type UndoRow = { kind: "scene"; scene: string; v: number } | { kind: "asset"; id: string; v: number } | { kind: "move"; id: string };

/** Takes a row back with a new version. Refused, with the server's sentence to show as it is,
 *  when something changed since. */
export async function undoRow(project: string, row: UndoRow): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/undo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(await said(res, `undo: ${res.status}`));
}
