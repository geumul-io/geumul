// The asset routes. The server is the one writer of each project's
// .geumul/assets.jsonl and objects/: the CLI sends its writes here.
//
//   GET  /api/projects/:slug/assets?q=&tag=&format=&animated=1|0
//                                                     { assets: Row[] }, each with disk status, stats (clips too) and a thumb URL;
//                                                     q matches the path or a clip's name
//   GET  /api/projects/:slug/assets/:id/versions      { asset, versions: [{ v, hash, size, at, by, from?, note?, present, url, stats }] }
//   GET  /api/projects/:slug/assets/:id/v/:v          that version's bytes (byte ranges too)
//   GET  /api/projects/:slug/objects/:hash            an object's bytes, if a version names it (the render page reads these)
//   GET  /api/projects/:slug/thumbs/:hash.webp        a model version's thumbnail, rendered the first time it's asked for
//   GET  /api/projects/:slug/thumbs/:hash.strip.webp  an animated model's hover strip (the row's `strip` says which clip), the same way
//   POST /api/projects/:slug/assets/<op>              add, restore, tag, untag, mv, rm, gc: JSON, from the CLI or the app
//   WS   { type: "watch-assets", project } → { type: "assets", project, ids } whenever the log changes;
//        { type: "watch-assets", projects: [...] | "*" } watches several, or all of them
//                                           (ids: the assets that changed, or null when it was read afresh)
//
// Each project's log is folded when the server starts (or when first asked
// for), then read again from where it stopped once a second, so an append
// from outside (git pull, another worktree's server, a hand edit) is seen.

import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { WHO, person } from "../identity.ts";
import { LockedError } from "../lock.ts";
import { readRegistry } from "../registry.ts";
import { hasStats, MODEL, modelStats, stripClip, stripPath, THUMB_REV, thumbPath, writeDerived } from "../assets/derived.ts";

/** Images a browser draws: their preview is their own bytes. */
const IMAGE = /\.(png|jpe?g|webp|gif|avif)$/i;
import { logPath, type Asset } from "../assets/log.ts";
import { ID_SOURCE } from "../assets/ref.ts";
import { HASH, hasObject, objectPath } from "../assets/objects.ts";
import { BadOp, perform } from "../assets/ops.ts";
import { AssetError, AssetStore } from "../assets/store.ts";
import { NoBrowserError } from "../render/browser.ts";
import type { RenderEngine } from "../render/engine.ts";
import { renderStrip, renderThumb } from "../render/jobs.ts";
import { BadRequest, isJson, json, readBody, send, sendFile, TYPES } from "./http.ts";

/** Asset writes carry file lists: bigger than a scene edit. */
const MAX_BODY = 8 * 1024 * 1024;
const POLL_MS = Number(process.env.GEUMUL_ASSETS_POLL_MS ?? 1000);
/** With a page watching "*", look for projects with a new log every this many polls. */
const DISCOVER_EVERY = 5;
const THUMB_PX = 256;
/** A strip's frames: square, smaller than the still (a card is ~200 px), 24 across one loop of the clip. */
const STRIP_PX = 192;
const STRIP_FRAMES = 24;
/** The pause between two files the stats warm-up reads: it yields to requests. */
const WARM_STEP_MS = 10;

export interface AssetPush {
  type: "assets";
  project: string;
  ids: string[] | null;
}

export interface AssetRoutesOptions {
  /** Whether a request comes from the app's own page or the CLI. */
  localOk(req: IncomingMessage): boolean;
  /** Whether it comes from the CLI: no Origin, nothing a browser sends. */
  cliOk(req: IncomingMessage): boolean;
  /** The render engine, started when a thumbnail is first needed. */
  engine(): RenderEngine;
  /** The server's own base URL, for the render page to fetch objects from. */
  baseUrl(): string;
}

export function assetRoutes(opts: AssetRoutesOptions) {
  const stores = new Map<string, AssetStore>();
  const watchers = new Map<string, Set<(m: AssetPush) => void>>();
  const thumbs = new Map<string, Promise<boolean>>();

  function projectPath(slug: string): string | undefined {
    return readRegistry().find((p) => p.slug === slug)?.path;
  }

  function storeFor(slug: string): AssetStore | undefined {
    const root = projectPath(slug);
    if (!root || !existsSync(root)) return undefined;
    let store = stores.get(slug);
    if (!store || store.root !== root) {
      store = new AssetStore(root); // folds the whole log
      stores.set(slug, store);
      warm(store, store.log.list());
    }
    return store;
  }

  const push = (slug: string, ids: string[] | null) => {
    for (const fn of [...(watchers.get(slug) ?? []), ...(watchers.get("*") ?? [])]) fn({ type: "assets", project: slug, ids });
  };

  // Stats warm-up: after a fold, and for each new version, every model's stats
  // are read in the background, one file per tick, so the first Library list
  // isn't the one that reads them all. A request wanting stats reads its own
  // at once; this only gets there first, when it can.
  const warmQueue: { store: AssetStore; hash: string; path: string }[] = [];
  let warmTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  function warm(store: AssetStore, assets: Asset[]) {
    for (const a of assets) if (MODEL.test(a.path) && !hasStats(store.root, a.head.hash)) warmQueue.push({ store, hash: a.head.hash, path: a.path });
    if (warmQueue.length && !warmTimer && !closed) pump();
  }
  function pump() {
    warmTimer = setTimeout(() => {
      warmTimer = undefined;
      const next = warmQueue.shift();
      if (!next) return;
      try {
        modelStats(next.store.root, next.hash, next.path);
      } catch {
        // a cache: a file that won't read is tried again when a list asks
      }
      if (warmQueue.length && !closed) pump();
    }, WARM_STEP_MS);
    warmTimer.unref?.();
  }

  // Fold every project that has a log, now, rather than on the first request.
  for (const p of readRegistry()) if (existsSync(logPath(p.path))) storeFor(p.slug);

  // Then read on from where each stopped: a stat, and nothing more, when nothing changed.
  // While a page watches "*", a project whose log first appears (a first
  // `geumul add` made without the server, a git pull) is picked up too, every
  // few polls, and pushed as read afresh.
  let ticks = 0;
  const poll = setInterval(() => {
    if (watchers.get("*")?.size && ++ticks % DISCOVER_EVERY === 0) {
      for (const p of readRegistry()) {
        if (!stores.has(p.slug) && existsSync(logPath(p.path)) && storeFor(p.slug)) push(p.slug, null);
      }
    }
    for (const [slug, store] of stores) {
      try {
        if (store.log.refresh()) {
          const touched = store.log.touched;
          push(slug, touched ? [...touched] : null);
          warm(store, touched ? [...touched].map((id) => store.log.get(id)!).filter((a) => !a.removed) : store.log.list());
        }
      } catch {
        // a log being replaced (a checkout): read it afresh next time
      }
    }
  }, POLL_MS);
  poll.unref();

  /** Who a write is by: the CLI says (an agent, or the person at the machine); the app is the person. */
  function whoOf(req: IncomingMessage, by: unknown, root: string): string {
    if (opts.cliOk(req) && typeof by === "string" && WHO.test(by)) return by;
    return person(root);
  }

  async function write(req: IncomingMessage, res: ServerResponse, slug: string, op: string) {
    if (!opts.localOk(req)) return json(res, 403, { error: "writes come from the geumul app or CLI only" });
    if (!isJson(req)) return json(res, 415, { error: "send JSON" });
    const store = storeFor(slug);
    if (!store) return json(res, 404, { error: `no project "${slug}"` });
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(await readBody(req, MAX_BODY)) as Record<string, unknown>;
      if (!b || typeof b !== "object") throw new BadRequest("send a JSON object");
    } catch (e) {
      return json(res, 400, { error: e instanceof BadRequest ? e.message : "the body isn't JSON" });
    }
    try {
      const { result, ids } = await perform(store, op, b, whoOf(req, b.by, store.root));
      if (ids.length) {
        push(slug, ids);
        warm(store, ids.map((id) => store.log.get(id)!).filter((a) => a && !a.removed));
      }
      return json(res, 200, result);
    } catch (e) {
      if (e instanceof BadOp) return json(res, e.message.startsWith("no asset operation") ? 404 : 400, { error: e.message });
      if (e instanceof AssetError) return json(res, 422, { error: e.message });
      if (e instanceof LockedError) return json(res, 409, { error: e.message });
      return json(res, 500, { error: (e as Error).message });
    }
  }

  /** Renders a model version's strip once, however many ask at the same time; false when it has no clips. */
  function makeStrip(slug: string, store: AssetStore, hash: string, rel: string): Promise<boolean> {
    const key = `${slug}/${hash}.strip`;
    let p = thumbs.get(key);
    if (!p) {
      const clip = stripClip(modelStats(store.root, hash, rel)?.clips ?? []);
      if (!clip) return Promise.resolve(false);
      const url = new URL(`api/projects/${encodeURIComponent(slug)}/objects/${hash}`, opts.baseUrl()).toString();
      p = renderStrip(opts.engine(), { hash, url, size: STRIP_PX, clip: clip.name, frames: STRIP_FRAMES })
        .then(({ webp }) => {
          writeDerived(stripPath(store.root, hash), webp);
          return true;
        })
        .finally(() => thumbs.delete(key));
      thumbs.set(key, p);
    }
    return p;
  }

  /** Renders a model version's thumbnail once, however many ask at the same time. */
  function makeThumb(slug: string, store: AssetStore, hash: string): Promise<boolean> {
    const key = `${slug}/${hash}`;
    let p = thumbs.get(key);
    if (!p) {
      const url = new URL(`api/projects/${encodeURIComponent(slug)}/objects/${hash}`, opts.baseUrl()).toString();
      // An animated model's still is its strip's first frame, framed for every pose, so hovering doesn't jump in scale.
      const rel = store.log.list().find((a) => a.head.hash === hash)?.path;
      const clip = rel && MODEL.test(rel) ? stripClip(modelStats(store.root, hash, rel)?.clips ?? []) : undefined;
      p = (clip
        ? renderStrip(opts.engine(), { hash, url, size: THUMB_PX, clip: clip.name, frames: STRIP_FRAMES, still: true }).then((r) => r.webp)
        : renderThumb(opts.engine(), { hash, url, size: THUMB_PX }))
        .then((webp) => {
          writeDerived(thumbPath(store.root, hash), webp);
          return true;
        })
        .finally(() => thumbs.delete(key));
      thumbs.set(key, p);
    }
    return p;
  }

  /** Handles an asset route; false when the URL isn't one. */
  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const m = url.pathname.match(/^\/api\/projects\/([^/]+)\/(assets|objects|thumbs)(?:\/(.*))?$/);
    if (!m) return false;
    let slug: string, rest: string;
    try {
      slug = decodeURIComponent(m[1]);
      rest = decodeURIComponent(m[3] ?? "");
    } catch {
      send(res, 400);
      return true;
    }
    const get = req.method === "GET" || req.method === "HEAD";
    if (m[2] === "assets" && req.method === "POST" && /^[a-z]+$/.test(rest)) {
      await write(req, res, slug, rest);
      return true;
    }
    if (!get) {
      json(res, 405, { error: `${req.method} isn't allowed here` });
      return true;
    }
    const store = storeFor(slug);
    if (!store) {
      json(res, 404, { error: `no project "${slug}"` });
      return true;
    }
    const base = `/api/projects/${encodeURIComponent(slug)}`;
    try {
      if (m[2] === "assets" && rest === "") {
        const anim = url.searchParams.get("animated");
        if (anim !== null && !["1", "0", "true", "false"].includes(anim)) {
          json(res, 400, { error: "animated is 1 or 0" });
          return true;
        }
        const rows = await store.list({
          query: url.searchParams.get("q") ?? undefined,
          tags: url.searchParams.getAll("tag"),
          format: url.searchParams.get("format") ?? undefined,
          animated: anim === null ? undefined : anim === "1" || anim === "true",
        });
        const assets = rows.map((r) => ({
          ...r,
          url: `${base}/assets/${r.id}/v/${r.head.v}`,
          strip: (() => {
            const clip = MODEL.test(r.path) && hasObject(store.root, r.head.hash) ? stripClip(r.stats?.clips ?? []) : undefined;
            return clip ? { src: `${base}/thumbs/${r.head.hash}.strip.webp?r=${THUMB_REV}`, frames: STRIP_FRAMES, clip: clip.name, duration: clip.duration } : null;
          })(),
          // a model's render; an image (a texture, a GIF) is its own preview
          thumb: !hasObject(store.root, r.head.hash)
            ? null
            : MODEL.test(r.path)
              ? `${base}/thumbs/${r.head.hash}.webp?r=${THUMB_REV}`
              : IMAGE.test(r.path)
                ? `${base}/assets/${r.id}/v/${r.head.v}`
                : null,
        }));
        json(res, 200, { assets, offset: store.log.size });
        return true;
      }
      const versions = rest.match(new RegExp(`^(${ID_SOURCE})/versions$`));
      if (m[2] === "assets" && versions) {
        const { asset, versions: list } = store.versions(versions[1]);
        // Each version's own stats (its clips, size, triangles), from the same cache by hash.
        json(res, 200, {
          asset,
          versions: list.map((v) => ({
            ...v,
            url: v.present ? `${base}/assets/${asset.id}/v/${v.v}` : null,
            stats: v.present && MODEL.test(asset.path) ? modelStats(store.root, v.hash, asset.path) : null,
          })),
        });
        return true;
      }
      const bytes = rest.match(new RegExp(`^(${ID_SOURCE})/v/(\\d+)$`));
      if (m[2] === "assets" && bytes) {
        const { asset, versions: list } = store.versions(bytes[1]);
        const v = list.find((x) => x.v === Number(bytes[2]));
        if (!v) {
          json(res, 404, { error: `${asset.path} has no v${bytes[2]}` });
          return true;
        }
        if (!v.present) {
          json(res, 404, { error: `${asset.path} v${v.v}: bytes not on this machine` });
          return true;
        }
        const name = path.posix.basename(asset.path);
        // A version never changes: cache it for good.
        await sendFile(req, res, objectPath(store.root, v.hash), {
          "content-type": TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream",
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
          "cache-control": "private, max-age=31536000, immutable",
        });
        return true;
      }
      if (m[2] === "objects" && HASH.test(rest)) {
        if (!store.log.referenced().has(rest)) {
          json(res, 404, { error: "no version names that object" });
          return true;
        }
        await sendFile(req, res, objectPath(store.root, rest), { "cache-control": "private, max-age=31536000, immutable" });
        return true;
      }
      const strip = rest.match(/^([0-9a-f]{64})\.strip\.webp$/);
      if (m[2] === "thumbs" && strip) {
        const hash = strip[1];
        const file = stripPath(store.root, hash);
        if (!existsSync(file)) {
          const a = store.log.list().find((x) => x.head.hash === hash) ?? null;
          if (!store.log.referenced().has(hash) || !hasObject(store.root, hash) || !a || !MODEL.test(a.path)) {
            json(res, 404, { error: "no model version with that hash here" });
            return true;
          }
          if (!(await makeStrip(slug, store, hash, a.path))) {
            json(res, 404, { error: `${a.path} has no clips` });
            return true;
          }
        }
        await sendFile(req, res, file, { "cache-control": "private, max-age=31536000, immutable" });
        return true;
      }
      const thumb = rest.match(/^([0-9a-f]{64})\.webp$/);
      if (m[2] === "thumbs" && thumb) {
        const hash = thumb[1];
        const file = thumbPath(store.root, hash);
        if (!existsSync(file)) {
          if (!store.log.referenced().has(hash) || !hasObject(store.root, hash)) {
            json(res, 404, { error: "no version with that hash here" });
            return true;
          }
          await makeThumb(slug, store, hash);
        }
        await sendFile(req, res, file, { "cache-control": "private, max-age=31536000, immutable" });
        return true;
      }
      json(res, 404, { error: `no route ${req.method} ${url.pathname}` });
    } catch (e) {
      if (e instanceof AssetError) json(res, 404, { error: e.message });
      else if (e instanceof NoBrowserError) json(res, 503, { error: e.message });
      else json(res, 500, { error: (e as Error).message.split("\n")[0] });
    }
    return true;
  }

  return {
    handle,
    /** Pushes `{ type: "assets" }` to `fn` whenever the project's log changes. */
    /** Pushes a project's changes to `fn`; "*" for every project's. */
    watch(slug: string, fn: (m: AssetPush) => void): () => void {
      if (slug !== "*") storeFor(slug);
      let set = watchers.get(slug);
      if (!set) watchers.set(slug, (set = new Set()));
      set.add(fn);
      return () => set.delete(fn);
    },
    close() {
      clearInterval(poll);
      closed = true;
      clearTimeout(warmTimer);
    },
  };
}
