// Assets as the pages show them, from each project's log (lib/assets.ts, the
// server's asset routes). For design work and screenshots, `npm run dev:mock`
// answers those routes from web/src/mocks instead.
//
// The list gives each asset's head version; the whole history is fetched when
// the viewer opens one (useVersions).

import type { LightingRaw } from "@/scene/light-rig";
import { useEffect, useMemo, useState } from "react";
import type { Project } from "@/lib/api";
import { fetchVersions, useProjectAssets, type ApiAsset, type ApiClip, type ApiVersion, type ApiVersionRow } from "@/lib/assets";
import { useProjects } from "@/lib/projects";
import { refOf } from "@/lib/context-line";

export interface Version {
  v: number;
  hash: string;
  /** A person's name, or an agent's handle. */
  by: string;
  agent: boolean;
  note: string;
  /** Epoch ms. */
  at: number;
  /** Where its bytes are; null when this machine doesn't have them. */
  src: string | null;
  bytes: number;
  /** Known for the head (from the stats), not for older versions. */
  triangles?: number;
  /** This version's own still, when it has one; else the asset's stands in. */
  thumb?: string | null;
}

export type Clip = ApiClip;

export interface Asset {
  id: string;
  name: string;
  path: string;
  /** The project's name, to show. */
  project: string;
  /** The project's slug, for URLs. */
  slug: string;
  /** Which project it's in, as the rail and the Library's "where" name it: the project's slug. */
  place: string;
  /** "glb", lower case, no dot. */
  format: string;
  tags: string[];
  head: Version;
  /** How many versions it has. */
  count: number;
  /** The whole history, when it's at hand (a bare file's one version). Otherwise useVersions fetches it. */
  versions?: Version[];
  /** A thumbnail URL; null when there's no preview for this format; undefined while it renders. */
  thumb?: string | null;
  to: string;
  clips?: Clip[];
  /**
   * A looping strip of a clip, for the card's hover: `frames` frames left to
   * right, `aspect` wide each (square from the server), played over
   * `duration` seconds (else at 12 fps).
   */
  strip?: { src: string; frames: number; clip?: string; duration?: number; aspect?: number };
  /** The file on disk against the head version. */
  disk?: "ok" | "changed" | "missing";
  /** A model's own lighting, as saved; absent when it's lit by the default (light-rig.ts). */
  lighting?: LightingRaw;
}

export const latest = (a: Asset) => a.head;

/** Formats a browser draws as an image, so they preview as themselves. */
export const IMAGE_FORMATS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif"]);
export const isImage = (a: Pick<Asset, "format">) => IMAGE_FORMATS.has(a.format);

/** Video a browser may play (a .mov in a codec it lacks says so when it fails). */
export const VIDEO_FORMATS = new Set(["mp4", "webm", "mov", "m4v"]);
export const isVideo = (a: Pick<Asset, "format">) => VIDEO_FORMATS.has(a.format);

/** "1.6 s" under ten seconds; then "0:42", "1:02:03", floored as players count. */
export function clock(seconds: number): string {
  if (seconds < 10) return `${Math.max(0, seconds).toFixed(1)} s`;
  const s = Math.floor(seconds);
  const [h, m, r] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

const agentOf = (by: string) => (by.startsWith("agent:") ? by.slice(6) : undefined);

export function fromApiVersion(r: ApiVersion & Partial<Pick<ApiVersionRow, "url">>, triangles?: number): Version {
  const agent = agentOf(r.by);
  return {
    v: r.v, hash: r.hash, by: agent ?? r.by, agent: agent !== undefined, note: r.note ?? "",
    at: Date.parse(r.at), src: r.url ?? null, bytes: r.size, triangles,
  };
}

export function fromApi(r: ApiAsset, p: Project): Asset {
  return {
    id: r.id, name: r.name, path: r.path, project: p.name, slug: p.slug, place: p.slug, format: r.format, tags: r.tags,
    head: { ...fromApiVersion(r.head, r.stats?.triangles), src: r.url },
    count: r.versions,
    thumb: r.thumb,
    to: `/view/${encodeURIComponent(p.slug)}?asset=${encodeURIComponent(r.id)}`,
    clips: r.stats?.clips.length ? r.stats.clips : undefined,
    strip: r.strip ? { src: r.strip.src, frames: r.strip.frames, clip: r.strip.clip, duration: r.strip.duration, aspect: 1 } : undefined,
    disk: r.disk,
    ...(r.lighting ? { lighting: r.lighting } : {}),
  };
}

/** Every project's assets, newest first. */
export function useAssets() {
  const { projects } = useProjects();
  const live = useMemo(() => (projects ?? []).filter((p) => !p.missing), [projects]);
  const { bySlug, loading, errors } = useProjectAssets(live.map((p) => p.slug));
  const assets = useMemo(
    () => live.flatMap((p) => (bySlug.get(p.slug) ?? []).filter((r) => !r.removed).map((r) => fromApi(r, p))).sort((a, b) => b.head.at - a.head.at),
    [live, bySlug],
  );
  return { assets, loading: projects == null || loading, errors };
}

/** One asset's whole history, oldest first. */
export function useVersions(a: Asset): { versions?: Version[]; error?: string } {
  const [got, setGot] = useState<{ key: string; versions?: Version[]; error?: string }>();
  const key = `${a.slug}/${a.id}@${a.head.hash}`;
  useEffect(() => {
    if (a.versions) return;
    let live = true;
    fetchVersions(a.slug, a.id).then(
      (rows) => live && setGot({ key, versions: rows.map((r) => fromApiVersion(r, r.v === a.head.v ? a.head.triangles : undefined)) }),
      (e: Error) => live && setGot({ key, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [a, key]);
  if (a.versions) return { versions: a.versions };
  return got?.key === key ? got : {};
}

export function findAsset(assets: Asset[], slug: string, file?: string, id?: string): Asset | undefined {
  if (id) return assets.find((a) => a.id === id && a.slug === slug);
  return assets.find((a) => a.path === file && a.slug === slug);
}

// ---------- formatting ----------

export function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export function bytes(n: number): string {
  if (!n) return "—";
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** The link that names an asset in its project (one version of it, by its hash): "geumul:furniture-studio/7k2p9qxm@3fa9c1d2". */
export function tokenOf(a: Pick<Asset, "id" | "slug">, sha?: string): string {
  return refOf(a.slug, { asset: a.id }, sha);
}
