// The local server's API, as the page reads it. The shapes match
// src/registry.ts and src/server/app-server.ts.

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
