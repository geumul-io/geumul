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

/**
 * Writes values into a scene file, as Julia's. Rejects with the server's
 * reason, one line per problem, when the scene would no longer read.
 */
export async function setSceneValues(project: string, scene: string, edits: { path: string; value: unknown }[]): Promise<void> {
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

/** An ask in Julia's inbox, as src/inbox.ts writes it (with its project's slug). */
export interface InboxItem {
  id: string;
  project: string;
  scene: string;
  file: string;
  mode: "pick";
  ask: string;
  who: string;
  askedAt: string;
  round: number;
  variants: string[];
  state: "waiting" | "answered" | "withdrawn" | "replaced";
  answer?: { verdict: Verdict; variant?: string; note?: string; at: string };
  closedAt?: string;
}

export type Verdict = "picked" | "changes" | "rejected";

export async function fetchInbox(): Promise<InboxItem[]> {
  const res = await fetch("/api/inbox");
  if (!res.ok) throw new Error(`inbox: ${res.status}`);
  return ((await res.json()) as { items: InboxItem[] }).items;
}

/** Julia's answer to an ask. Rejects with the server's reason. */
export async function answerInbox(project: string, id: string, answer: { verdict: Verdict; variant?: string; note?: string }): Promise<void> {
  const res = await fetch(`/api/inbox/${encodeURIComponent(project)}/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(answer),
  });
  if (res.ok) return;
  let reason = `the answer wasn't saved (${res.status})`;
  try {
    reason = ((await res.json()) as { error?: string }).error ?? reason;
  } catch {
    // keep the status line
  }
  throw new Error(reason);
}

/**
 * A clean picture of a scene (or one variant), drawn by the server's render
 * engine. `v` changes the URL when the scene does, so the image follows it.
 */
export function tileUrl(project: string, scene: string, { variant, theme, size, v }: { variant?: string; theme: "light" | "dark"; size: 64 | 256 | 512; v?: string | number }): string {
  const q = new URLSearchParams({ theme, size: String(size) });
  if (variant) q.set("variant", variant);
  if (v !== undefined) q.set("v", String(v));
  return `/api/projects/${encodeURIComponent(project)}/scenes/${encodeURIComponent(scene)}/tile?${q}`;
}
