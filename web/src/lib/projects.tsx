// The project list, read from the local server and shared by the rail and
// Home. Read again each time the server comes back, and swapped for the one
// the server pushes whenever it changes: a geumul command run in a folder
// while the page is open adds it, and it shows up here with no reload.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { addProject, exampleProject, fetchProjects, forgetProject, pickProject, setProjectRoom, type Project } from "@/lib/api";
import { useLive } from "@/lib/live";

interface ProjectsState {
  /** null until the first answer. */
  projects: Project[] | null;
  forget: (slug: string) => Promise<void>;
  /** Sets the project's Mycelium room. Throws with the server's reason. */
  setRoom: (slug: string, room: string) => Promise<void>;
  /** Shows the folder picker; the project added, or null when it was cancelled. Throws an AddProjectError. */
  pick: () => Promise<Project | null>;
  /** Adds geumul's example project. Throws an AddProjectError. */
  example: () => Promise<Project>;
  /** Adds the folder at this full path (another checkout the page found). Throws an AddProjectError. */
  add: (path: string) => Promise<Project>;
  /** A pick or the example is under way, from any button: the others wait. */
  adding: "pick" | "example" | null;
}

const ProjectsContext = createContext<ProjectsState>({
  projects: null,
  forget: async () => {},
  setRoom: async () => {},
  pick: async () => null,
  example: () => Promise.reject(new Error("no projects provider")),
  add: () => Promise.reject(new Error("no projects provider")),
  adding: null,
});

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const { status, subscribe } = useLive();
  const [projects, setProjects] = useState<Project[] | null>(null);

  const load = useCallback(async () => {
    try {
      setProjects(await fetchProjects());
    } catch {
      // Offline: keep what's on screen; the banner says why.
    }
  }, []);

  useEffect(() => {
    if (status !== "live") return;
    let current = true;
    fetchProjects().then(
      (list) => current && setProjects(list),
      () => {}, // Offline: keep what's on screen; the banner says why.
    );
    return () => {
      current = false;
    };
  }, [status]);

  useEffect(
    () =>
      subscribe((m) => {
        if (m.type === "projects" && Array.isArray(m.projects)) setProjects(m.projects as Project[]);
      }),
    [subscribe],
  );

  const forget = useCallback(
    async (slug: string) => {
      await forgetProject(slug);
      await load();
    },
    [load],
  );

  const setRoom = useCallback(async (slug: string, room: string) => {
    const p = await setProjectRoom(slug, room);
    setProjects((list) => list?.map((x) => (x.slug === slug ? p : x)) ?? list);
  }, []);

  const [adding, setAdding] = useState<"pick" | "example" | null>(null);
  const pick = useCallback(async () => {
    setAdding("pick");
    try {
      const p = await pickProject();
      if (p) await load();
      return p;
    } finally {
      setAdding(null);
    }
  }, [load]);

  const add = useCallback(
    async (path: string) => {
      const p = await addProject(path);
      await load();
      return p;
    },
    [load],
  );

  const example = useCallback(async () => {
    setAdding("example");
    try {
      const p = await exampleProject();
      await load();
      return p;
    } finally {
      setAdding(null);
    }
  }, [load]);

  return <ProjectsContext.Provider value={{ projects, forget, setRoom, pick, example, add, adding }}>{children}</ProjectsContext.Provider>;
}

export function useProjects(): ProjectsState {
  return useContext(ProjectsContext);
}

export function sceneCount(projects: Project[]): number {
  return projects.reduce((n, p) => n + p.scenes.length, 0);
}
