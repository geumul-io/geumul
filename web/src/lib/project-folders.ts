// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/room-folders.ts (mycelium-io/mycelium
// 3b7a7013), with rooms read as projects (filed by slug). geumul keeps the
// layout in this browser (useProjectFolders, below), not on a hub.

/**
 * A person's folders for their projects list. Theirs alone: kept in this browser, and
 * a project knows nothing about the folders it is filed in. These are the pure operations on a layout; the sidebar
 * draws `groupProjects` and saves what the operations return.
 */

import { useCallback } from "react";
import type { Project } from "@/lib/api";
import { useStoredState } from "@/lib/stored-state";

export interface ProjectFolder {
  id: string;
  name: string;
  projects: string[];
  collapsed?: boolean;
}

export interface ProjectFolders {
  folders: ProjectFolder[];
}

export const EMPTY_LAYOUT: ProjectFolders = { folders: [] };

/** A folder's id: unique within one person's layout, which is all it needs. */
export function newFolderId(): string {
  return `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The folder a project is filed in, if any. */
export function folderOf(layout: ProjectFolders, project: string): ProjectFolder | undefined {
  return layout.folders.find((f) => f.projects.includes(project));
}

export interface FolderGroup<T = Project> {
  folder: ProjectFolder;
  /** The folder's projects that are on the list, in the list's order. */
  projects: T[];
}

/**
 * The projects list split into the person's folders, in their order, and the
 * projects filed nowhere. `projects` arrives already filtered and ordered; a folder
 * keeps that order, and a name that no longer names a project is left out.
 */
export function groupProjects<T extends Pick<Project, "slug">>(projects: T[], layout: ProjectFolders): { groups: FolderGroup<T>[]; loose: T[] } {
  const filed = new Map<string, string>();
  for (const folder of layout.folders) for (const project of folder.projects) if (!filed.has(project)) filed.set(project, folder.id);
  const byFolder = new Map<string, T[]>(layout.folders.map((f) => [f.id, []]));
  const loose: T[] = [];
  for (const project of projects) {
    const id = filed.get(project.slug);
    if (id) byFolder.get(id)?.push(project);
    else loose.push(project);
  }
  return { groups: layout.folders.map((folder) => ({ folder, projects: byFolder.get(folder.id) ?? [] })), loose };
}

export function addFolder(layout: ProjectFolders, name: string, id = newFolderId()): ProjectFolders {
  return { folders: [...layout.folders, { id, name: name.trim() || "Folder", projects: [] }] };
}

export function renameFolder(layout: ProjectFolders, id: string, name: string): ProjectFolders {
  const clean = name.trim();
  if (!clean) return layout;
  return { folders: layout.folders.map((f) => (f.id === id ? { ...f, name: clean } : f)) };
}

/** Delete a folder. Its projects stay, back in the list filed nowhere. */
export function deleteFolder(layout: ProjectFolders, id: string): ProjectFolders {
  return { folders: layout.folders.filter((f) => f.id !== id) };
}

export function toggleFolder(layout: ProjectFolders, id: string): ProjectFolders {
  return { folders: layout.folders.map((f) => (f.id === id ? { ...f, collapsed: !f.collapsed } : f)) };
}

/** File a project in a folder, out of whichever held it; `null` files it nowhere. */
export function moveProject(layout: ProjectFolders, project: string, to: string | null): ProjectFolders {
  return {
    folders: layout.folders.map((f) => {
      const rest = f.projects.filter((r) => r !== project);
      return f.id === to ? { ...f, projects: [...rest, project] } : rest.length === f.projects.length ? f : { ...f, projects: rest };
    }),
  };
}

/** Move a folder up (-1) or down (+1) the list. */
export function moveFolder(layout: ProjectFolders, id: string, delta: -1 | 1): ProjectFolders {
  const at = layout.folders.findIndex((f) => f.id === id);
  const to = at + delta;
  if (at < 0 || to < 0 || to >= layout.folders.length) return layout;
  const folders = [...layout.folders];
  [folders[at], folders[to]] = [folders[to], folders[at]];
  return { folders };
}

/** Your folders, kept in this browser. */
export function useProjectFolders() {
  const [layout, setLayout] = useStoredState<ProjectFolders>("geumul:project-folders", EMPTY_LAYOUT);
  const safe = layout && Array.isArray(layout.folders) ? layout : EMPTY_LAYOUT;
  const update = useCallback((change: (layout: ProjectFolders) => ProjectFolders) => setLayout((l) => change(l && Array.isArray(l.folders) ? l : EMPTY_LAYOUT)), [setLayout]);
  return { layout: safe, update };
}
