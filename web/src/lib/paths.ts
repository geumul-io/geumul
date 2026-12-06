// Where things live in the app.

export const studioPath = (project: string, scene: string) =>
  `/studio/${encodeURIComponent(project)}/${encodeURIComponent(scene)}`;

/** A project's views, under its row in the rail. */
export type ProjectView = "library" | "scenes" | "shots" | "history";
export const PROJECT_VIEWS: ProjectView[] = ["library", "scenes", "shots", "history"];

/** A project's view: its Library is the project's own page. */
export const projectPath = (place: string, view: ProjectView = "library") =>
  `/p/${encodeURIComponent(place)}${view === "library" ? "" : `/${view}`}`;
