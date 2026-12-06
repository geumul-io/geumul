// Home: recent models first, then what changed lately (new versions, by you or
// an agent), then the projects and their scenes. The assets and versions are
// mock (src/mock/catalog.ts) until the server reads .geumul/assets.jsonl.

import { hasShots, SHOT } from "@/motion/data";
import { Bot, Box, Play, User } from "lucide-react";
import { Link } from "react-router";
import { ago, isVideo, useAssets } from "@/lib/asset-model";
import { AssetCard } from "@/routes/library";
import { EmptyNote, EmptyState } from "@/components/empty-state";
import { studioPath } from "@/components/nav-rail";
import { Crumb } from "@/components/title-bar";
import { ShellSlot } from "@/components/shell-slots";
import { CopyField } from "@/components/ui/copy-field";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { sceneCount, useProjects } from "@/lib/projects";
import { cn } from "@/lib/utils";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function HomePage() {
  const { projects } = useProjects();
  const { assets, loading } = useAssets();
  // each asset's newest version, newest first: the list gives heads
  const changes = assets.slice(0, 6).map((a) => ({ a, v: a.head }));
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>Home</Crumb>
      </ShellSlot>
      {projects && (
        <ShellSlot name="statusRight">
          <span className="tabular">
            {plural(projects.length, "project")} · {plural(sceneCount(projects), "scene")}
          </span>
        </ShellSlot>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-8">
          <section aria-labelledby="recent">
            <div className="mb-2 flex items-baseline justify-between">
              <h2 id="recent" className="text-ui font-medium text-text">Recent models</h2>
              <Link to="/library" className="text-label text-accent hover:underline">Library</Link>
            </div>
            {assets.length === 0 ? (
              <EmptyNote>{loading ? "Reading each project's assets…" : <>No assets yet. Add some with <code className="font-mono">geumul add ./models</code>.</>}</EmptyNote>
            ) : (
              <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                {assets.slice(0, 6).map((a) => <li key={`${a.slug}/${a.id}`} className="h-[172px]"><AssetCard a={a} compact /></li>)}
              </ul>
            )}
          </section>

          {changes.length > 0 && <section aria-labelledby="changed">
            <h2 id="changed" className="mb-2 text-ui font-medium text-text">Recently changed</h2>
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {changes.map(({ a, v }) => (
                <li key={`${a.slug}/${a.id}@${v.v}`}>
                  <Link to={a.to} className="flex items-center gap-3 px-3 py-2 hover:bg-hairline">
                    {a.thumb ? <img src={a.thumb} alt="" className="size-9 rounded bg-viewport-bg object-contain" />
                      : isVideo(a) && v.src ? <video src={`${v.src}#t=0.5`} muted playsInline preload="metadata" className="size-9 rounded bg-black object-cover" />
                      : <span className="size-9 rounded bg-muted" />}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2 text-label">
                        <span className="font-medium text-text">{a.name}</span>
                        <span className="font-mono text-micro text-muted-foreground">{v.v > 1 ? `v${v.v - 1} → v${v.v}` : "added · v1"}</span>
                      </span>
                      <span className="block truncate text-micro text-muted-foreground">{v.note}</span>
                    </span>
                    <span className="flex items-center gap-1 text-micro text-muted-foreground">
                      {v.agent ? <Bot className="size-3" /> : <User className="size-3" />}{v.agent ? `@${v.by}` : v.by}
                    </span>
                    <span className="w-20 text-right text-micro text-faint">{ago(v.at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>}

          <section aria-labelledby="projects">
            <h2 id="projects" className="mb-2 text-ui font-medium text-text">
              Scenes
            </h2>
            {projects?.length === 0 && (
              <EmptyState
                icon={Box}
                title="No projects yet"
                description={
                  <>
                    Run any <code className="font-mono text-micro">geumul</code> command in a project folder and it
                    shows up here.
                  </>
                }
                action={<CopyField value="geumul app" className="w-56" />}
                className="rounded-lg border border-border"
              />
            )}
            {projects && projects.length > 0 && (
              <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {projects.map((p) => (
                  <li key={p.slug} className={cn("flex items-start gap-3 px-4 py-3", p.missing && "opacity-60")}>
                    <RoomAvatar name={p.name} className="size-8 rounded-md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="font-medium text-text">{p.name}</span>
                        {p.missing && <span className="text-micro text-faint">missing</span>}
                      </div>
                      <div className="truncate font-mono text-micro text-faint">{p.path}</div>
                      {p.scenes.length === 0 ? (
                        <EmptyNote className="mt-1">No scenes yet.</EmptyNote>
                      ) : (
                        <div className="mt-1 flex flex-wrap gap-2">
                          {p.scenes.map((s) => (
                            <span key={s} className="flex items-center gap-1">
                              <Link to={studioPath(p.slug, s)} className="text-label text-accent hover:underline">{s}</Link>
                              {hasShots(s) && (
                                <Link to={`${studioPath(p.slug, s)}?shot=${SHOT.id}`} title="Open the shot" className="flex items-center gap-0.5 rounded bg-accent-soft px-1 text-[11px] text-accent hover:underline">
                                  <Play className="size-2.5 fill-current" />{SHOT.id} {SHOT.name}
                                </Link>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
