// The local server's API, as the page reads it. The shapes match
// geumul-cli's home.py and server/app.py.

export interface Project {
  slug: string;
  name: string;
  path: string;
  addedAt: string;
  missing: boolean;
  scenes: string[];
}

export async function fetchProjects(): Promise<Project[]> {
  const res = await fetch("/api/projects");
  if (!res.ok) throw new Error(`projects: ${res.status}`);
  return ((await res.json()) as { projects: Project[] }).projects;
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
