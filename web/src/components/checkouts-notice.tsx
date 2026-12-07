// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// Scenes in another checkout of the project's repository (#163): an agent's git
// worktree, which no command adds to the project list (#156), so its scenes are
// nowhere in the studio. One quiet line for each, with Add it; × hides it for good.

import { useEffect, useState } from "react";
import { GitBranch, X } from "lucide-react";
import { fetchCheckouts, type Checkout } from "@/lib/api";
import { useProjects } from "@/lib/projects";
import { useStoredState } from "@/lib/stored-state";

const HIDDEN = "geumul:checkouts-hidden";

export function CheckoutsNotice({ project }: { project: string }) {
  const { projects, add } = useProjects();
  const [found, setFound] = useState<{ project: string; checkouts: Checkout[] } | null>(null);
  const [hidden, setHidden] = useStoredState<string[]>(HIDDEN, []);
  const [problem, setProblem] = useState<string | null>(null);
  const listed = projects?.length ?? 0;
  useEffect(() => {
    let current = true;
    fetchCheckouts(project).then(
      (checkouts) => current && setFound({ project, checkouts }),
      () => {}, // an older server, or offline: nothing to say
    );
    return () => {
      current = false;
    };
  }, [project, listed]);
  const shown = (found?.project === project ? found.checkouts : []).filter((c) => !hidden.includes(c.path));
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-none flex-col gap-1 border-b border-border px-3 py-2 text-label text-muted-foreground">
      {shown.map((c) => (
        <div key={c.path} className="flex min-w-0 items-center gap-2">
          <GitBranch className="size-3.5 flex-shrink-0 text-faint" />
          <span className="flex-shrink-0">
            {c.scenes.length === 1 ? "1 scene" : `${c.scenes.length} scenes`} in another checkout of this repository:
          </span>
          <span className="min-w-0 truncate font-mono text-micro" title={[c.path, ...c.scenes].join("\n")}>
            {c.path}
          </span>
          <button
            type="button"
            onClick={() => {
              setProblem(null);
              add(c.path).catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
            }}
            className="ml-auto flex-shrink-0 rounded px-1.5 py-0.5 text-accent hover:bg-hairline"
          >
            Add it
          </button>
          <button
            type="button"
            aria-label={`Hide ${c.path}`}
            onClick={() => setHidden((h) => [...h, c.path])}
            className="flex size-5 flex-shrink-0 items-center justify-center rounded text-faint hover:bg-hairline hover:text-text"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
      {problem && <div role="alert" className="text-micro text-destructive">{problem}</div>}
    </div>
  );
}
