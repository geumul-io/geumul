// Home: recent models first, then the projects and their scenes. The models
// are mock (src/mock/catalog.ts) until the server can walk a project's files.

import { Box } from "lucide-react";
import { Link } from "react-router";
import { useModels } from "@/mock/catalog";
import { ModelCard } from "@/routes/library";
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
  const models = useModels();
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
            <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {models.slice(0, 6).map((m) => <li key={m.id}><ModelCard m={m} meta="short" /></li>)}
            </ul>
          </section>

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
                            <Link key={s} to={studioPath(p.slug, s)} className="text-label text-accent hover:underline">
                              {s}
                            </Link>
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
