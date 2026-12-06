// The studio's modes. The mode is in the path, so Back, a reload and a
// link from the inbox all land in the same mode:
//   /studio/:project/:scene          Edit
//   /studio/:project/:scene/pick     Pick
//   /studio/:project/:scene/review   Review
//   /studio/:project/:scene/motion   Motion (a prototype on mock data)

export const MODES = [
  { id: "edit", label: "Edit", key: "1", suffix: "" },
  { id: "pick", label: "Pick", key: "2", suffix: "/pick" },
  { id: "review", label: "Review", key: "3", suffix: "/review" },
  { id: "motion", label: "Motion", key: "4", suffix: "/motion" },
] as const;

export type Mode = (typeof MODES)[number]["id"];

export function modePath(project: string, scene: string, mode: Mode): string {
  const base = `/studio/${encodeURIComponent(project)}/${encodeURIComponent(scene)}`;
  return base + MODES.find((m) => m.id === mode)!.suffix;
}

/** The mode a path's last segment names, or null when it names none. */
export function modeFromSegment(segment: string | undefined): Mode | null {
  if (segment === undefined) return "edit";
  return segment === "pick" || segment === "review" || segment === "motion" ? segment : null;
}
