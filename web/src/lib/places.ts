// The projects as the rail lists them, and as the Library's "where" offers
// them: the registered projects, and with the sample data on, its made-up
// projects too. Each knows when it last changed (its newest asset version,
// else when it was registered) and what its views hold.

import { useMemo } from "react";
import { useLocation, useSearchParams } from "react-router";
import type { Project } from "@/lib/api";
import { useAssets, type Asset } from "@/lib/asset-model";
import { hasShots } from "@/motion/data";
import { useProjects } from "@/lib/projects";
import type { ProjectView } from "@/lib/paths";

export interface Place {
  /** The project's slug; a sample project's name. */
  place: string;
  name: string;
  project: Project;
  /** Made up, from the sample data. */
  sample: boolean;
  /** Epoch ms of its newest change. */
  recency: number;
  counts: Record<ProjectView, number>;
}

function sampleProject(name: string): Project {
  return { slug: name, name, path: "sample data", addedAt: "", missing: false, scenes: [] };
}

/** Every place, most recently changed first, and the one the page is in. */
export function usePlaces(): { places: Place[]; active: string | null; assets: Asset[]; sample: boolean } {
  const { projects } = useProjects();
  const { assets, sample } = useAssets();
  const places = useMemo(() => {
    const byPlace = new Map<string, Asset[]>();
    for (const a of assets) {
      const list = byPlace.get(a.place);
      if (list) list.push(a);
      else byPlace.set(a.place, [a]);
    }
    const real = projects ?? [];
    const made = [...byPlace.keys()].filter((p) => !real.some((r) => r.slug === p)).map(sampleProject);
    return [...real.map((p) => ({ p, sample: false })), ...made.map((p) => ({ p, sample: true }))]
      .map(({ p, sample }): Place => {
        const own = byPlace.get(p.slug) ?? [];
        const newest = own.reduce((t, a) => Math.max(t, a.head.at), 0);
        return {
          place: p.slug, name: p.name, project: p, sample,
          recency: newest || Date.parse(p.addedAt) || 0,
          counts: {
            // Home counts what's happened: every version of every asset
            home: own.reduce((n, a) => n + a.count, 0),
            library: own.length,
            scenes: p.scenes.length,
            shots: p.scenes.filter(hasShots).length,
          },
        };
      })
      .sort((a, b) => b.recency - a.recency);
  }, [projects, assets]);
  const active = useActivePlace(assets);
  return { places, active, assets, sample };
}

/** The project the page is in: a project's view, a scene in it, or one of its assets open. */
function useActivePlace(assets: Asset[]): string | null {
  const { pathname } = useLocation();
  const [search] = useSearchParams();
  const [, top, slug] = pathname.split("/");
  const id = search.get("asset");
  return useMemo(() => {
    if (!slug) return null;
    const s = decodeURIComponent(slug);
    if (top === "p" || top === "studio") return s;
    if (top !== "view") return null;
    if (s !== "mock") return s;
    return assets.find((a) => a.id === id)?.place ?? null;
  }, [top, slug, id, assets]);
}
