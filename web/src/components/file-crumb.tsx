// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// Where a scene or a model lives (#163): the crumb's last part, which shows the
// file's full path and offers to copy it or show it in the file manager.

import { useState } from "react";
import { Copy, FolderOpen } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { revealFile } from "@/lib/api";
import { useProjects } from "@/lib/projects";

/** A file in a project: the project's folder and the file from it, joined the way the folder writes paths. */
export function projectFile(projectPath: string, rel: string): string {
  const sep = projectPath.includes("\\") && !projectPath.includes("/") ? "\\" : "/";
  return projectPath.replace(/[\\/]+$/, "") + sep + rel.split("/").join(sep);
}

/** Whether the page is on the machine the server runs on, so showing a file opens a window here. */
export function onThisMachine(hostname: string = globalThis.location?.hostname ?? ""): boolean {
  return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(hostname);
}

/** What the file manager is called here. */
export function revealLabel(userAgent: string = globalThis.navigator?.userAgent ?? ""): string {
  if (/Mac|iPhone|iPad/i.test(userAgent)) return "Show in Finder";
  if (/Windows/i.test(userAgent)) return "Show in Explorer";
  return "Show in Files";
}

/** The crumb's name, which opens the file's path: ``rel`` in the project ``project`` (its slug).
 *  Plain text while the path isn't known. */
export function FileCrumb({ name, project, rel }: { name: string; project: string; rel: string | undefined }) {
  const [said, setSaid] = useState<string | null>(null);
  const folder = useProjects().projects?.find((p) => p.slug === project)?.path;
  const file = folder && rel ? projectFile(folder, rel) : null;
  if (!file) return <span className="truncate font-medium">{name}</span>;
  const copy = () => {
    void navigator.clipboard?.writeText(file).then(() => setSaid("Copied"), () => setSaid("Couldn't copy it"));
  };
  const reveal = () => {
    revealFile(file).then(() => setSaid(null), (e: unknown) => setSaid(e instanceof Error ? e.message : String(e)));
  };
  return (
    <Popover onOpenChange={(open) => !open && setSaid(null)}>
      <PopoverTrigger
        aria-label={`${name}: where it is`}
        title={file}
        className="min-w-0 truncate rounded px-1 font-medium hover:bg-hairline data-[popup-open]:bg-hairline"
      >
        {name}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(32rem,90vw)] p-1.5 text-label">
        <div className="select-text break-all px-2 py-1.5 font-mono text-micro text-muted-foreground">{file}</div>
        <div className="flex flex-col">
          <button type="button" onClick={copy} className="flex h-7 items-center gap-2 rounded px-2 text-left hover:bg-hairline">
            <Copy className="size-3.5 text-muted-foreground" />
            Copy path
          </button>
          {onThisMachine() && (
            <button type="button" onClick={reveal} className="flex h-7 items-center gap-2 rounded px-2 text-left hover:bg-hairline">
              <FolderOpen className="size-3.5 text-muted-foreground" />
              {revealLabel()}
            </button>
          )}
        </div>
        {said && <div role="status" className="px-2 pt-1 pb-0.5 text-micro text-faint">{said}</div>}
      </PopoverContent>
    </Popover>
  );
}
