// The projects as the rail lists them, and as the Library's "where" offers
// them: the registered projects whose folder is still there (#156: a gone one is
// hidden; `geumul project rm --gone` clears them). Each knows when it last changed (its newest asset version,
// else when it was registered) and what its views hold.

import { useMemo } from "react";
import { useLocation } from "react-router";
import type { Project } from "@/lib/api";
import { useAssets, type Asset } from "@/lib/asset-model";
import { useProjects } from "@/lib/projects";
import type { ProjectView } from "@/lib/paths";

export interface Place {
  /** The project's slug. */
  place: string;
  name: string;
  project: Project;
  /** Epoch ms of its newest change. */
  recency: number;
  counts: Record<ProjectView, number>;
}

/** Every place, most recently changed first, and the one the page is in. `loading` while
 *  any project's assets are still coming: until then the order can change as they arrive. */
export function usePlaces(): { places: Place[]; active: string | null; assets: Asset[]; loading: boolean } {
  const { projects } = useProjects();
  const { assets, loading } = useAssets();
  const places = useMemo(() => {
    const byPlace = new Map<string, Asset[]>();
    for (const a of assets) {
      const list = byPlace.get(a.place);
      if (list) list.push(a);
      else byPlace.set(a.place, [a]);
    }
    return (projects ?? [])
      .filter((p) => !p.missing)
      .map((p): Place => {
        const own = byPlace.get(p.slug) ?? [];
        const newest = own.reduce((t, a) => Math.max(t, a.head.at), 0);
        return {
          place: p.slug, name: p.name, project: p,
          recency: newest || Date.parse(p.addedAt) || 0,
          counts: {
            // Home counts what's happened: every version of every asset
            home: own.reduce((n, a) => n + a.count, 0),
            library: own.length,
            scenes: p.scenes.length,
            shots: Object.values(p.shots ?? {}).reduce((n, list) => n + list.length, 0),
          },
        };
      })
      .sort((a, b) => b.recency - a.recency);
  }, [projects, assets]);
  const active = useActivePlace();
  return { places, active, assets, loading };
}

/** The project the page is in: a project's view, a scene in it, or one of its assets open. */
function useActivePlace(): string | null {
  const { pathname } = useLocation();
  const [, top, slug] = pathname.split("/");
  if (!slug || !["p", "studio", "view"].includes(top)) return null;
  return decodeURIComponent(slug);
}
