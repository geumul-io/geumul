// Where things live in the app.

export const studioPath = (project: string, scene: string) =>
  `/studio/${encodeURIComponent(project)}/${encodeURIComponent(scene)}`;

/** A project's views, under its row in the rail. */
export type ProjectView = "home" | "library" | "scenes" | "shots";
export const PROJECT_VIEWS: ProjectView[] = ["home", "library", "scenes", "shots"];

/** A project's view: its Home (what's been going on in it) is the project's own page. */
export const projectPath = (place: string, view: ProjectView = "home") =>
  `/p/${encodeURIComponent(place)}${view === "home" ? "" : `/${view}`}`;
