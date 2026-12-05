// The project list, read from the local server and shared by the rail and
// Home. Read again each time the server comes back, so a project registered
// while the page was open shows up.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { fetchProjects, forgetProject, type Project } from "@/lib/api";
import { useServerStatus } from "@/lib/live";

interface ProjectsState {
  /** null until the first answer. */
  projects: Project[] | null;
  forget: (slug: string) => Promise<void>;
}

const ProjectsContext = createContext<ProjectsState>({ projects: null, forget: async () => {} });

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const status = useServerStatus();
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

  const forget = useCallback(
    async (slug: string) => {
      await forgetProject(slug);
      await load();
    },
    [load],
  );

  return <ProjectsContext.Provider value={{ projects, forget }}>{children}</ProjectsContext.Provider>;
}

export function useProjects(): ProjectsState {
  return useContext(ProjectsContext);
}

export function sceneCount(projects: Project[]): number {
  return projects.reduce((n, p) => n + p.scenes.length, 0);
}
