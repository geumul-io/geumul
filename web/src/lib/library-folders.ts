// A project's folders, for its Library: the real directories on disk, as
// GET …/assets/folders lists them, and the writes that change them, on the
// routes `geumul mv` uses (POST …/assets/mv, mkdir, rmdir). A move changes
// the files, records each asset as moved, and changes every scene naming a
// moved file; the server refuses one that would break something, in a sentence.

import { useEffect, useMemo, useState } from "react";

const project = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`;

export interface FolderEntry {
  /** From the project's top. */
  path: string;
  /** Nothing in it at all. */
  empty: boolean;
}

/** One folder in the tree. The top is path "". */
export interface Dir {
  path: string;
  name: string;
  dirs: Dir[];
  /** Assets at or below it. */
  count: number;
  /** Nothing in it on disk: it can be deleted. */
  empty: boolean;
}

export const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const under = (path: string, dir: string) => dir === "" || path === dir || path.startsWith(`${dir}/`);

/**
 * The tree the Library shows: each folder that holds an asset somewhere below
 * it, and each empty one (just made, say), with the folders above them. A
 * folder of other files only (src/, docs/) stays out.
 */
export function folderTree(name: string, folders: FolderEntry[], assets: { path: string }[]): Dir {
  const empty = new Set(folders.filter((f) => f.empty).map((f) => f.path));
  const shown = new Set<string>();
  const add = (dir: string) => {
    for (let d = dir; d !== "" && !shown.has(d); d = dirOf(d)) shown.add(d);
  };
  for (const a of assets) add(dirOf(a.path));
  for (const d of empty) add(d);
  const root: Dir = { path: "", name, dirs: [], count: assets.length, empty: false };
  const byPath = new Map<string, Dir>([["", root]]);
  for (const path of [...shown].sort()) {
    const d: Dir = { path, name: nameOf(path), dirs: [], count: assets.filter((a) => a.path.startsWith(`${path}/`)).length, empty: empty.has(path) };
    byPath.set(path, d);
    byPath.get(dirOf(path))?.dirs.push(d);
  }
  const sort = (d: Dir) => {
    d.dirs.sort((x, y) => x.name.localeCompare(y.name));
    d.dirs.forEach(sort);
  };
  sort(root);
  return root;
}

/** Every folder in a tree, top first, with its depth: the Move to… list. */
export function flatten(root: Dir): { dir: Dir; depth: number }[] {
  const out: { dir: Dir; depth: number }[] = [];
  const walk = (d: Dir, depth: number) => {
    out.push({ dir: d, depth });
    d.dirs.forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  return out;
}

export function findDir(root: Dir, path: string): Dir | undefined {
  if (root.path === path) return root;
  for (const d of root.dirs) {
    if (under(path, d.path)) return findDir(d, path);
  }
  return undefined;
}

/** A project's folders, fetched again whenever `changed` does (its assets' paths) and on reload(). */
export function useFolders(slug: string, changed: string): { folders: FolderEntry[] | undefined; reload: () => void } {
  const [got, setGot] = useState<{ key: string; folders: FolderEntry[] }>();
  const [tick, setTick] = useState(0);
  const key = `${slug}\n${changed}\n${tick}`;
  useEffect(() => {
    let live = true;
    fetch(`${project(slug)}/assets/folders`)
      .then((r) => (r.ok ? (r.json() as Promise<{ folders: FolderEntry[] }>) : { folders: [] }))
      .then((b) => live && setGot({ key, folders: b.folders }))
      .catch(() => live && setGot({ key, folders: [] }));
    return () => {
      live = false;
    };
  }, [slug, key]);
  // the last list while the next one comes: a tree that blinks out on each move reads as broken
  const folders = useMemo(() => got?.folders, [got]);
  return { folders, reload: () => setTick((t) => t + 1) };
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(b.error ?? `${res.status}`);
  }
  return (await res.json()) as T;
}

/** Moves files and folders (from the top) into a folder ("" is the top), under their own names. */
export function moveInto(slug: string, paths: string[], dir: string): Promise<unknown> {
  return post(`${project(slug)}/assets/mv`, { assets: paths, to: `${dir || "."}/` });
}

/** Renames (or moves) one file or folder to a path from the top. */
export function moveTo(slug: string, path: string, to: string): Promise<unknown> {
  return post(`${project(slug)}/assets/mv`, { assets: [path], to });
}

export function makeFolder(slug: string, path: string): Promise<{ path: string }> {
  return post(`${project(slug)}/assets/mkdir`, { path });
}

export function deleteFolder(slug: string, path: string): Promise<{ path: string }> {
  return post(`${project(slug)}/assets/rmdir`, { path });
}
