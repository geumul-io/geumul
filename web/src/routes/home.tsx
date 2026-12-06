// Home: what waits for Julia (the inbox), then the projects and their scenes.

import { Box } from "lucide-react";
import { Link } from "react-router";
import { EmptyNote, EmptyState } from "@/components/empty-state";
import { studioPath, WaitingDot } from "@/components/nav-rail";
import { useInbox } from "@/lib/inbox";
import { Crumb } from "@/components/title-bar";
import { ShellSlot } from "@/components/shell-slots";
import { InboxList } from "@/components/inbox-list";
import { CopyField } from "@/components/ui/copy-field";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { sceneCount, useProjects } from "@/lib/projects";
import { cn } from "@/lib/utils";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function HomePage() {
  const { projects } = useProjects();
  const { waiting, waitingFor } = useInbox();
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>Home</Crumb>
      </ShellSlot>
      {projects && (
        <ShellSlot name="statusRight">
          <span className="tabular">
            {waiting.length > 0 && `${waiting.length} waiting · `}
            {plural(projects.length, "project")} · {plural(sceneCount(projects), "scene")}
          </span>
        </ShellSlot>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-8">
          <section aria-labelledby="waiting">
            <h2 id="waiting" className="mb-2 text-ui font-medium text-text">
              Waiting for you
            </h2>
            <InboxList />
          </section>

          <section aria-labelledby="projects">
            <h2 id="projects" className="mb-2 text-ui font-medium text-text">
              Projects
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
                            <Link key={s} to={studioPath(p.slug, s)} className="flex items-center gap-1 text-label text-accent hover:underline">
                              {s}
                              {waitingFor(p.slug, s) && <WaitingDot />}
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
