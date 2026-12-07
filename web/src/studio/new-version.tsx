// A version of one of the scene's models that lands while the studio is open.
// The studio already draws the new file (it reloads a model whose file
// changed), so the notice says which model changed and by whom, and Select
// picks the object that uses it.

import { X } from "lucide-react";
import { useMemo, useState } from "react";
import { useProjectAssets, type ApiAsset } from "@/lib/assets";
import type { FileUrls, SelectKey } from "@/studio/scene-view";
import type { Scene } from "@/scene/types";

/** The project path a scene's file URL serves (`/api/projects/{slug}/files/models/chair.glb` → models/chair.glb). */
export function pathOfUrl(url: string): string | undefined {
  const m = url.match(/^\/api\/projects\/[^/]+\/files\/(.+)$/);
  if (!m) return undefined;
  try {
    return m[1].split("/").map(decodeURIComponent).join("/");
  } catch {
    return undefined;
  }
}

/** Who made a version, as the version list says it: "@design", or "you". */
const whoOf = (by: string) => (by.startsWith("agent:") ? `@${by.slice(6)}` : "you");

export function NewModelVersion({ project, data, files, onSelect }: {
  project?: string;
  data?: Scene;
  files?: FileUrls;
  onSelect: (key: SelectKey) => void;
}) {
  // each model's object in the scene, by its asset path
  const objectOf = useMemo(() => {
    const out = new Map<string, string>();
    for (const [name, o] of Object.entries(data?.objects ?? {})) {
      const file = o.source ? files?.[o.source] : undefined;
      const path = file && pathOfUrl(file.url);
      if (path && !out.has(path)) out.set(path, `objects.${name}`);
    }
    return out;
  }, [data, files]);
  const { bySlug } = useProjectAssets(project ? [project] : []);
  const models = useMemo(() => (bySlug.get(project ?? "") ?? []).filter((a) => objectOf.has(a.path)), [bySlug, project, objectOf]);

  // the newest version of each model when it was first seen here, or when its notice was last answered
  const [seen, setSeen] = useState<ReadonlyMap<string, string>>(new Map());
  const unseen = models.filter((a) => !seen.has(a.id));
  if (unseen.length) setSeen((s) => new Map([...s, ...unseen.map((a) => [a.id, a.head.hash] as const)]));

  const landed = models
    .filter((a) => seen.has(a.id) && seen.get(a.id) !== a.head.hash)
    .sort((a, b) => b.head.at.localeCompare(a.head.at))[0];
  if (!landed) return null;
  const answer = (a: ApiAsset) => setSeen((s) => new Map(s).set(a.id, a.head.hash));
  return (
    <div role="status" className="absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-md border border-accent bg-bg/95 py-1 pr-1 pl-3 text-label shadow-md backdrop-blur">
      <span>
        {landed.name} v{landed.head.v} by {whoOf(landed.head.by)}
      </span>
      <button
        type="button"
        onClick={() => {
          onSelect(objectOf.get(landed.path)!);
          answer(landed);
        }}
        className="h-7 rounded bg-accent px-2.5 font-medium text-accent-foreground hover:opacity-90"
      >
        Select
      </button>
      <button type="button" onClick={() => answer(landed)} aria-label="Close" className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-text">
        <X className="size-3.5" />
      </button>
    </div>
  );
}
