// Adding a project from the app, so a first launch isn't a dead end: the
// machine's own folder picker (the server shows it: the page can't learn a
// folder's path). Home's empty state has it, and so does the sidebar's +,
// which opens the picker straight away: no menu, and no example (Julia,
// ceca81fd).

import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { FolderOpen, Plus, X } from "lucide-react";
import { AddProjectError, type Project } from "@/lib/api";
import { projectPath } from "@/lib/paths";
import { useProjects } from "@/lib/projects";
import { Mark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { iconButtonClass } from "@/components/ui/icon-button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type AddProblem = { kind: AddProjectError["kind"]; message: string };

/** The folder picker, and what's happening with it. It opens the project it added. */
export function useAddProject() {
  const { pick, adding } = useProjects();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<"pick" | null>(null);
  const [problem, setProblem] = useState<AddProblem | null>(null);

  const pickFolder = useCallback(
    async () => {
      setBusy("pick");
      setProblem(null);
      try {
        const p: Project | null = await pick();
        if (p) navigate(projectPath(p.slug));
      } catch (e) {
        setProblem(e instanceof AddProjectError ? { kind: e.kind, message: e.message } : { kind: "failed", message: "The geumul app didn't answer. Is it still running?" });
      } finally {
        setBusy(null);
      }
    },
    [navigate, pick],
  );
  // `busy` is this button's own (its note says what's going on); `waiting`, any button's
  return { busy, waiting: adding !== null, problem, pickFolder, dismiss: () => setProblem(null) };
}

/** The sidebar's +: the folder picker, straight away. */
export function AddButton({ adding }: { adding: ReturnType<typeof useAddProject> }) {
  return (
    <Tooltip content="Add a folder…">
      <button
        type="button"
        aria-label="Add a folder…"
        onClick={() => void adding.pickFolder()}
        disabled={adding.waiting}
        className={iconButtonClass("sm", cn("ml-auto", adding.busy && "animate-pulse text-accent"))}
      >
        <Plus />
      </button>
    </Tooltip>
  );
}

/** What the picker is doing, or why it didn't work, in a line. */
export function AddProjectNote({ busy, problem, onDismiss, className }: { busy: "pick" | null; problem: AddProblem | null; onDismiss?: () => void; className?: string }) {
  if (busy) {
    return (
      <p role="status" className={cn("flex items-center gap-1.5 text-micro text-muted-foreground", className)}>
        <span aria-hidden className="size-1.5 flex-none animate-pulse rounded-full bg-accent" />
        Choose a folder in the window that opened…
      </p>
    );
  }
  if (!problem) return null;
  const text =
    problem.kind === "busy"
      ? "A folder window is already open. Choose there, or close it first."
      : problem.kind === "no-picker"
        ? <>This computer can&apos;t show a folder window. In a terminal, run <code className="font-mono">geumul app</code> in the folder instead.</>
        : problem.message;
  return (
    <p role="alert" className={cn("flex items-start gap-1.5 text-micro", problem.kind === "busy" ? "text-muted-foreground" : "text-red", className)}>
      <span className="min-w-0 flex-1">{text}</span>
      {onDismiss && (
        <button type="button" aria-label="Dismiss" onClick={onDismiss} className="-m-0.5 flex-none rounded p-0.5 text-muted-foreground hover:text-text">
          <X className="size-3" />
        </button>
      )}
    </p>
  );
}

/**
 * Where a first launch lands: a folder of yours. When the
 * machine has no folder picker, the terminal line takes the picker's place.
 * `sm` is the rail's: quieter, as Home says the same thing beside it.
 */
export function FirstProject({ size = "md", className }: { size?: "sm" | "md"; className?: string }) {
  const { busy, waiting, problem, pickFolder } = useAddProject();
  const sm = size === "sm";
  const noPicker = problem?.kind === "no-picker";
  return (
    <div className={cn("flex flex-col items-center text-center", sm ? "gap-1.5 px-4 py-8" : "gap-3 px-8", className)}>
      {!sm && <Mark height={40} className="mb-2" />}
      <div className={cn("font-medium text-text", sm ? "text-label" : "text-[17px]")}>{sm ? "No projects yet" : "Start with a folder"}</div>
      <p className={cn("max-w-sm leading-relaxed text-muted-foreground", sm ? "text-micro" : "text-label")}>
        A project is a folder of 3D models and scenes.
      </p>
      <div className={cn("flex gap-2", sm ? "flex-col items-center gap-0.5" : "mt-1 flex-wrap justify-center")}>
        {!noPicker && (
          <Button size={sm ? "xs" : "lg"} variant={sm ? "link" : "default"} onClick={() => void pickFolder()} disabled={waiting}>
            {!sm && <FolderOpen />}
            Add a folder…
          </Button>
        )}
      </div>
      {noPicker ? (
        <div className="flex flex-col items-center gap-1.5">
          <p className="max-w-sm text-micro text-muted-foreground">This computer can&apos;t show a folder window. In a terminal, run this in a project&apos;s folder:</p>
          <CopyField value="geumul app" className="w-48" />
        </div>
      ) : (
        <>
          <AddProjectNote busy={busy} problem={problem} className="max-w-sm" />
          {!sm && !busy && !problem && (
            <p className="mt-2 text-micro text-faint">
              Or run <code className="font-mono">geumul app</code> in a folder, from a terminal.
            </p>
          )}
        </>
      )}
    </div>
  );
}
