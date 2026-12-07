// /a/<reference>: where a geumul reference in a Mycelium message opens. Its
// [links] setting turns geumul:furniture-studio/7k2p9qxm@3fa9c1d2 into
// http://127.0.0.1:5180/a/furniture-studio%2F7k2p9qxm%403fa9c1d2, and this page
// sends it on: a model to the viewer, at the version with those bytes (or at
// its label, @v3, from an older link); a scene to the studio. A
// reference from before the project was named is looked for in every project.

import { Compass, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { EmptyState } from "@/components/empty-state";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { buttonVariants } from "@/components/ui/button";
import type { Project } from "@/lib/api";
import { parseRef, type Ref } from "@/lib/context-line";
import { useProjects } from "@/lib/projects";

const q = encodeURIComponent;

/** Where a reference opens, or null when no project here has it. */
export async function placeOf(ref: Ref, projects: Project[]): Promise<string | null> {
  const where = ref.project ? projects.filter((p) => p.slug === ref.project) : projects;
  if (ref.scene) {
    const p = where.find((x) => x.scenes.includes(ref.scene!));
    return p ? `/studio/${q(p.slug)}/${q(ref.scene)}` : null;
  }
  for (const p of where) {
    const r = await fetch(`/api/projects/${q(p.slug)}/assets/${q(ref.asset!)}/versions`);
    if (!r.ok) continue;
    // a version is its hash: which label it has here (the first with those bytes)
    const v = ref.sha ? ((await r.json()) as { versions: { v: number; hash: string }[] }).versions.find((x) => x.hash.startsWith(ref.sha!))?.v : ref.v;
    if (ref.sha && !v) return null;
    return `/view/${q(p.slug)}?asset=${q(ref.asset!)}${v ? `&v=${v}` : ""}`;
  }
  return null;
}

export function RefPage() {
  const { "*": ref = "" } = useParams();
  const { projects } = useProjects();
  const parsed = parseRef(`geumul:${ref.replace(/^geumul:/, "")}`);
  // undefined while it looks; null when it's nowhere here
  const [found, setFound] = useState<{ ref: string; to: string | null }>();

  useEffect(() => {
    if (!parsed || !projects) return;
    let live = true;
    placeOf(parsed, projects).then(
      (to) => live && setFound({ ref, to }),
      () => live && setFound({ ref, to: null }),
    );
    return () => {
      live = false;
    };
    // parsed is made from ref each render: ref is what changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, projects]);

  const token = `geumul:${ref.replace(/^geumul:/, "")}`;
  const to = !parsed ? null : found?.ref === ref ? found.to : undefined;
  if (to) return <Navigate to={to} replace />;
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>{token}</Crumb>
      </ShellSlot>
      <div className="flex h-full items-center justify-center p-6">
        {to === undefined ? (
          <EmptyState icon={Loader2} title={`Finding ${token}…`} />
        ) : (
          <EmptyState
            icon={Compass}
            title={`Nothing here is ${token}`}
            description={
              parsed
                ? undefined
                : "That isn't a geumul link."
            }
            action={
              <Link to="/" className={buttonVariants({ variant: "default", size: "sm" })}>
                Home
              </Link>
            }
          />
        )}
      </div>
    </>
  );
}
