// Mock data for the viewer-first shell: the models the Library and Home show. The six sample models are real GLBs
// (web/public/mock/models, made in Blender from primitives) in made-up
// projects. The logo is the real one, from any registered project that has
// a logo scene. None of this is read from a project yet.

import { useMemo } from "react";
import { useProjects } from "@/lib/projects";

export interface ModelEntry {
  id: string;
  name: string;
  file: string;
  project: string;
  /** Where the viewer fetches it, and the app path that views it. */
  src: string;
  to: string;
  thumb: string;
  bytes: number;
  triangles: number;
  /** For "recent": minutes since it last changed. */
  changed: number;
  scenes: string[];
}

const sample = (id: string, name: string, project: string, bytes: number, triangles: number, changed: number, scenes: string[] = []): ModelEntry => ({
  id, name, project, bytes, triangles, changed, scenes,
  file: `${id}.glb`,
  src: `/mock/models/${id}.glb`,
  to: `/view/mock?file=${id}.glb`,
  thumb: `/mock/thumbs/${id}.png`,
});

// sizes and triangle counts as the viewer measures them
const SAMPLES: ModelEntry[] = [
  sample("chair", "Chair", "furniture-kit", 42508, 592, 12, ["showroom"]),
  sample("lamp", "Desk lamp", "furniture-kit", 43804, 632, 38),
  sample("vase", "Vase", "furniture-kit", 25876, 1248, 95, ["showroom"]),
  sample("gear", "Gear", "factory-sim", 49936, 604, 180),
  sample("crate", "Crate", "factory-sim", 7584, 68, 300, ["yard"]),
  sample("rock", "Rock", "terrain", 131840, 1280, 1440),
];

export const LOGO_PATH = "assets/logo/geumul-logo.glb";

/** Every model, newest first: the samples, and the logo if a project has it. */
export function useModels(): ModelEntry[] {
  const { projects } = useProjects();
  return useMemo(() => {
    const p = projects?.find((p) => p.scenes.includes("logo"));
    const logo: ModelEntry[] = p
      ? [{
          id: "geumul-logo", name: "geumul logo", file: "geumul-logo.glb", project: p.name,
          src: `/api/projects/${encodeURIComponent(p.slug)}/files/${LOGO_PATH}`,
          to: `/view/${encodeURIComponent(p.slug)}?file=${LOGO_PATH}`,
          thumb: "/mock/thumbs/geumul-logo.png", bytes: 191308, triangles: 19196, changed: 4, scenes: ["logo"],
        }]
      : [];
    return [...logo, ...SAMPLES].sort((a, b) => a.changed - b.changed);
  }, [projects]);
}

export function ago(minutes: number): string {
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export function bytes(n: number): string {
  if (!n) return "—";
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
