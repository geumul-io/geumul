// When each scene was last edited, for every list of scenes: newest edit first
// unless the person picks name order. GET /api/projects gives the times
// (Project.edited): a scene's newest change, or its file's time when newer.

import type { Project } from "@/lib/api";
import { useStoredState } from "@/lib/stored-state";

export type SceneSort = "edited" | "name";

export const SCENE_SORTS: { sort: SceneSort; label: string }[] = [
  { sort: "edited", label: "Last edited" },
  { sort: "name", label: "Name" },
];

/** A scene's last edit, epoch ms; 0 when it isn't known. */
export function editedAt(project: Pick<Project, "edited">, scene: string): number {
  const at = project.edited?.[scene]?.at;
  return (at && Date.parse(at)) || 0;
}

/** The sort the person picked for scene lists, the same everywhere; last edited at first. */
export function useSceneSort(): [SceneSort, (sort: SceneSort) => void] {
  const [sort, setSort] = useStoredState<SceneSort>("geumul:scenes-sort", "edited");
  return [sort === "name" ? "name" : "edited", setSort];
}

/** Changes when any scene is made or edited, so a feed asks again: useActivity's `again`, with headsOf. */
export function editedKey(projects: Pick<Project, "slug" | "edited">[]): string {
  return projects.map((p) => `${p.slug}:${Object.values(p.edited ?? {}).map((e) => e.at).sort().at(-1) ?? ""}`).join(" ");
}
