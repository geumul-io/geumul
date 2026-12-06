// Edit · Pick · Review · Motion, as a segmented control in the title bar. Each
// segment is a link, so the mode is the path; keys 1 to 4 switch too.

import { Link, useNavigate } from "react-router";
import { Tooltip } from "@/components/ui/tooltip";
import { useHotkey } from "@/lib/hotkeys";
import { cn } from "@/lib/utils";
import { MODES, modePath, type Mode } from "@/studio/modes";

export function ModeSwitch({ project, scene, mode }: { project: string; scene: string; mode: Mode }) {
  const navigate = useNavigate();
  useHotkey("1", () => navigate(modePath(project, scene, "edit")));
  useHotkey("2", () => navigate(modePath(project, scene, "pick")));
  useHotkey("3", () => navigate(modePath(project, scene, "review")));
  useHotkey("4", () => navigate(modePath(project, scene, "motion")));

  return (
    <nav aria-label="Mode" className="flex h-7 items-center rounded-md border border-border bg-bg p-0.5">
      {MODES.map((m) => (
        <Tooltip key={m.id} content={<span className="flex items-center gap-1.5">{m.label}<kbd className="font-mono text-[11px] text-muted-foreground">{m.key}</kbd></span>} side="bottom">
          <Link
            to={modePath(project, scene, m.id)}
            aria-current={m.id === mode ? "page" : undefined}
            className={cn(
              "flex h-full items-center rounded px-2.5 text-label transition-colors",
              m.id === mode ? "bg-surface font-medium text-text shadow-sm" : "text-muted-foreground hover:text-text",
            )}
          >
            {m.label}
          </Link>
        </Tooltip>
      ))}
    </nav>
  );
}
