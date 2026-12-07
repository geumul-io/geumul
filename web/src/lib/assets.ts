// A project's assets, as the server's asset routes give them (geumul-cli's
// server/assets.py and assets/store.py). The shapes are copied here because
// the store's types import Node; keep them in step.
//
// Every page shares one cache, keyed by project. A project is fetched the first
// time a page asks for it, and again when the live socket says its log changed
// (the page watches every project: { type: "watch-assets", projects: "*" }) or
// comes back after a drop, when pushes may have been missed.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useLive } from "@/lib/live";

export interface ApiClip {
  name: string;
  /** Seconds. */
  duration: number;
  channels: number;
}

export interface ApiStats {
  clips: ApiClip[];
  triangles: number;
  vertices: number;
  size: [number, number, number];
  materials: number;
  textures: number;
}

/** The thread a version was made in: a Mycelium room, and a task in it (none for the room's channel). */
export interface ApiThread {
  room: string;
  task?: string;
}

export interface ApiVersion {
  /** Its label: its place among the asset's versions, by time. A version is its hash. */
  v: number;
  hash: string;
  size: number;
  /** ISO time. */
  at: string;
  /** A person's name, or "agent:<handle>". */
  by: string;
  /** "disk", or the label of the version a restore came from ("v3"). */
  from?: string;
  note?: string;
  thread?: ApiThread;
}

export interface ApiAsset {
  id: string;
  path: string;
  name: string;
  /** "glb", lower case, no dot. */
  format: string;
  head: ApiVersion;
  versions: number;
  tags: string[];
  removed: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  /** Its metadata now: the newest version's. */
  meta: Record<string, string>;
  disk: "ok" | "changed" | "missing";
  stats: ApiStats | null;
  /** The head version's bytes. */
  url: string;
  /** Null for a format the renderer can't draw, or bytes not on this machine. */
  thumb: string | null;
  /** An animated model's hover strip: one clip, `frames` square frames left to right, rendered when first asked for. */
  strip?: { src: string; frames: number; clip: string; duration: number } | null;
  /** A model's own lighting (`geumul lighting`), as saved; absent when it's lit by the default. */
  lighting?: { lights?: unknown; environment?: unknown; look?: unknown };
  /** What's wrong with its lighting file, when it can't be used: it's lit by the default till that's fixed. */
  lightingError?: string;
}

export interface ApiVersionRow extends ApiVersion {
  /** Its metadata: its parent's, and what it and changes made while it was the newest set. */
  meta: Record<string, string>;
  /** Whether this machine has the bytes. */
  present: boolean;
  url: string | null;
}

const base = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`;

export async function fetchAssets(slug: string): Promise<ApiAsset[]> {
  const res = await fetch(`${base(slug)}/assets`);
  if (!res.ok) throw new Error(`assets in ${slug}: ${res.status}`);
  return ((await res.json()) as { assets: ApiAsset[] }).assets;
}

export async function fetchVersions(slug: string, id: string): Promise<ApiVersionRow[]> {
  const res = await fetch(`${base(slug)}/assets/${encodeURIComponent(id)}/versions`);
  if (!res.ok) throw new Error(`versions of ${id}: ${res.status}`);
  return ((await res.json()) as { versions: ApiVersionRow[] }).versions;
}

// ---------- the shared cache ----------

interface Entry {
  rows?: ApiAsset[];
  error?: string;
  loading: boolean;
  /** When its fetch started (performance.now()). */
  fetched?: number;
}

let cache = new Map<string, Entry>();
let snapshot = 0;
const listeners = new Set<() => void>();
// A hundred projects finishing their fetches together is one change to the
// page, not a hundred: the listeners hear it once per task. (One render per
// project overran React's limit on nested updates on dev:mock's busy machine.)
let notifying = false;
const bump = () => {
  snapshot++;
  if (notifying) return;
  notifying = true;
  setTimeout(() => {
    notifying = false;
    for (const l of listeners) l();
  }, 0);
};

function load(slug: string) {
  const old = cache.get(slug);
  if (old?.loading) return;
  const fetched = performance.now();
  cache.set(slug, { ...old, loading: true, fetched });
  fetchAssets(slug).then(
    (rows) => cache.set(slug, { rows, loading: false, fetched }),
    (e: Error) => cache.set(slug, { ...cache.get(slug), error: e.message, loading: false }),
  ).finally(bump);
}

/** For tests: forget everything fetched. */
export function resetAssetCache() {
  cache = new Map();
  bump();
}

/** The assets of these projects, fetched once and kept fresh by the live socket. */
export function useProjectAssets(slugs: string[]): { bySlug: Map<string, ApiAsset[]>; loading: boolean; errors: string[] } {
  const snap = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => snapshot,
  );
  const key = slugs.join("\n");
  useEffect(() => {
    for (const s of key ? key.split("\n") : []) if (!cache.has(s)) load(s);
  }, [key]);

  const { status, send, subscribe, since } = useLive();
  useEffect(
    () =>
      subscribe((m) => {
        if (m.type === "assets" && typeof m.project === "string" && cache.has(m.project)) load(m.project);
      }),
    [subscribe],
  );
  const watching = key !== "";
  useEffect(() => {
    if (status !== "live" || !watching) return;
    send({ type: "watch-assets", projects: "*" });
    // A list fetched before the socket opened (back after a drop, or loaded before the first
    // connection) may have missed a change: fetch it again, once. Not every list on every
    // mount: each page part that reads assets mounting would fetch every project again.
    for (const [s, e] of cache) if (e.rows && (e.fetched ?? 0) < since) load(s);
    return () => void send({ type: "unwatch-assets" });
  }, [status, send, watching, since]);

  return useMemo(() => {
    void snap;
    const bySlug = new Map<string, ApiAsset[]>();
    const errors: string[] = [];
    let loading = false;
    for (const s of slugs) {
      const e = cache.get(s);
      if (!e || e.loading) loading = loading || !e?.rows;
      if (e?.rows) bySlug.set(s, e.rows);
      if (e?.error) errors.push(e.error);
    }
    return { bySlug, loading, errors };
    // slugs is keyed by `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap, key]);
}
