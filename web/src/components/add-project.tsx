// Adding a project from the app, so a first launch isn't a dead end: the
// machine's own folder picker (the server shows it: the page can't learn a
// folder's path), or geumul's example. Home's empty state carries both; the
// sidebar's header has them under a +, as Mycelium's adds a room (AddMenu).

import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { FolderOpen, Plus, Sparkles, X } from "lucide-react";
import { AddProjectError, type Project } from "@/lib/api";
import { projectPath, studioPath } from "@/lib/paths";
import { useProjects } from "@/lib/projects";
import { Mark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { iconButtonClass } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type AddProblem = { kind: AddProjectError["kind"]; message: string };

/** The picker and the example, and what's happening with them. Each opens the project it added. */
export function useAddProject() {
  const { pick, example, adding } = useProjects();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<"pick" | "example" | null>(null);
  const [problem, setProblem] = useState<AddProblem | null>(null);

  const run = useCallback(
    async (what: "pick" | "example", act: () => Promise<Project | null>, to: (p: Project) => string) => {
      setBusy(what);
      setProblem(null);
      try {
        const p = await act();
        if (p) navigate(to(p));
      } catch (e) {
        setProblem(e instanceof AddProjectError ? { kind: e.kind, message: e.message } : { kind: "failed", message: "The geumul app didn't answer. Is it still running?" });
      } finally {
        setBusy(null);
      }
    },
    [navigate],
  );

  const pickFolder = useCallback(() => run("pick", pick, (p) => projectPath(p.slug)), [run, pick]);
  const tryExample = useCallback(
    () => run("example", example, (p) => (p.scenes.includes("example") ? studioPath(p.slug, "example") : projectPath(p.slug))),
    [run, example],
  );
  // `busy` is this button's own (its note says what's going on); `waiting`, any button's
  return { busy, waiting: adding !== null, problem, pickFolder, tryExample, dismiss: () => setProblem(null) };
}

/** The sidebar's +: a folder of yours, or the example, from a small menu (Julia, 7253e1bc). */
export function AddMenu({ adding }: { adding: ReturnType<typeof useAddProject> }) {
  const [open, setOpen] = useState(false);
  const item = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-label text-text transition-colors hover:bg-hairline disabled:opacity-50";
  const pick = (run: () => Promise<void>) => () => {
    setOpen(false);
    void run();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Add a project">
        <PopoverTrigger
          aria-label="Add a project"
          disabled={adding.waiting}
          className={iconButtonClass("sm", cn("ml-auto data-[popup-open]:bg-hairline data-[popup-open]:text-text", adding.busy && "animate-pulse text-accent"))}
        >
          <Plus />
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-44 p-1">
        <button type="button" onClick={pick(adding.pickFolder)} disabled={adding.waiting} className={item}>
          <FolderOpen className="size-3.5 text-muted-foreground" />
          Add a folder…
        </button>
        <button type="button" onClick={pick(adding.tryExample)} disabled={adding.waiting} className={item}>
          <Sparkles className="size-3.5 text-muted-foreground" />
          Try an example
        </button>
      </PopoverContent>
    </Popover>
  );
}

/** What the picker or the example is doing, or why it didn't work, in a line. */
export function AddProjectNote({ busy, problem, onDismiss, className }: { busy: "pick" | "example" | null; problem: AddProblem | null; onDismiss?: () => void; className?: string }) {
  if (busy) {
    return (
      <p role="status" className={cn("flex items-center gap-1.5 text-micro text-muted-foreground", className)}>
        <span aria-hidden className="size-1.5 flex-none animate-pulse rounded-full bg-accent" />
        {busy === "pick" ? "Choose a folder in the window that opened…" : "Making the example…"}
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
 * Where a first launch lands: a folder of yours, or the example. When the
 * machine has no folder picker, the terminal line takes the picker's place.
 * `sm` is the rail's: quieter, as Home says the same thing beside it.
 */
export function FirstProject({ size = "md", className }: { size?: "sm" | "md"; className?: string }) {
  const { busy, waiting, problem, pickFolder, tryExample } = useAddProject();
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
        <Button size={sm ? "xs" : "lg"} variant={sm ? "link" : "outline"} onClick={() => void tryExample()} disabled={waiting}>
          {!sm && <Sparkles />}
          {busy === "example" ? "Making the example…" : "Try an example"}
        </Button>
      </div>
      {noPicker ? (
        <div className="flex flex-col items-center gap-1.5">
          <p className="max-w-sm text-micro text-muted-foreground">This computer can&apos;t show a folder window. In a terminal, run this in a project&apos;s folder:</p>
          <CopyField value="geumul app" className="w-48" />
        </div>
      ) : (
        <>
          <AddProjectNote busy={busy === "pick" ? busy : null} problem={problem} className="max-w-sm" />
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
