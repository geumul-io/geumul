// The Library: every model across projects, as cards. Search by name, filter
// by project, click to view. The list is mock (src/mock/catalog.ts) until
// the server can walk a project's files.

import { useState } from "react";
import { Link } from "react-router";
import { Search } from "lucide-react";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { cn } from "@/lib/utils";
import { bytes, useModels, type ModelEntry } from "@/mock/catalog";

export function LibraryPage() {
  const models = useModels();
  const [q, setQ] = useState("");
  const [project, setProject] = useState<string>();
  const projects = [...new Set(models.map((m) => m.project))];
  const shown = models.filter((m) => (!project || m.project === project) && `${m.name} ${m.file}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <ShellSlot name="crumb"><Crumb>Library</Crumb></ShellSlot>
      <ShellSlot name="headerRight">
        <span className="rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 font-mono text-micro text-yellow">prototype · mock data</span>
      </ShellSlot>
      <ShellSlot name="statusRight"><span className="tabular-nums">{shown.length} of {models.length} models</span></ShellSlot>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl flex-col gap-4 px-6 py-6">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex h-8 w-64 items-center gap-2 rounded-md border border-border bg-bg px-2.5 focus-within:border-accent">
              <Search className="size-3.5 text-muted-foreground" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models" className="min-w-0 flex-1 bg-transparent text-label outline-none placeholder:text-faint" />
            </label>
            <div role="group" aria-label="Project" className="flex flex-wrap gap-1.5">
              {[undefined, ...projects].map((p) => (
                <button key={p ?? "all"} type="button" onClick={() => setProject(p)} aria-pressed={project === p}
                  className={cn("h-7 rounded-full border px-3 text-label transition-colors", project === p ? "border-accent bg-accent-soft text-text" : "border-border text-muted-foreground hover:text-text")}>
                  {p ?? "All projects"}
                </button>
              ))}
            </div>
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4">
            {shown.map((m) => <li key={m.id}><ModelCard m={m} /></li>)}
          </ul>
          {shown.length === 0 && <p className="text-label text-faint">No models match.</p>}
        </div>
      </div>
    </>
  );
}

export function ModelCard({ m, meta = "full" }: { m: ModelEntry; meta?: "full" | "short" }) {
  return (
    <Link to={m.to} className="group block overflow-hidden rounded-lg border border-border bg-bg transition-colors hover:border-accent">
      <div className="aspect-[4/3] bg-viewport-bg">
        <img src={m.thumb} alt="" className="size-full object-contain transition-transform group-hover:scale-[1.03]" />
      </div>
      <div className="border-t border-border px-3 py-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-label font-medium text-text">{m.name}</span>
          <span className="font-mono text-[11px] text-faint">{m.file.split(".").pop()}</span>
        </div>
        {meta === "full" ? (
          <>
            <div className="mt-0.5 truncate text-micro text-muted-foreground">{m.project}</div>
            <div className="mt-0.5 font-mono text-[11px] text-faint tabular-nums">{m.triangles.toLocaleString()} triangles · {bytes(m.bytes)}</div>
          </>
        ) : (
          <div className="mt-0.5 truncate text-micro text-muted-foreground">{m.project}</div>
        )}
      </div>
    </Link>
  );
}
