// The Viewer: one asset, no scene, no modes. Any GLB in a project opens here
// (/view/:project?file=<path>), and so does a Library asset
// (/view/:project?asset=<id>), at a version with &v=<n>. The path is a query because the server serves
// anything ending in an extension as a file, not as the app.
//
// Orbit, four view styles, a measure tool, and the inspect panel. Along the
// bottom is the asset's version strip: click a version to view it, or
// compare two side by side with their cameras linked. When Mycelium is on
// this machine, the panel lists the threads that mention the asset.
//
// The models, their stats, the measure and the versions are the server's. The
// threads come from /api/mycelium/threads (answered by the mock today:
// web/src/mocks); the actions are placeholders.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { Bot, Check, Pause, Play, Repeat, Clapperboard, Columns2, Download, ExternalLink, Focus, Images, MessageSquare, Ruler, TriangleAlert, User, X } from "lucide-react";
import { useDocumentTitle } from "@/components/brand";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, bytes, clock, findAsset, isImage, isVideo, latest, tokenOf, useAssets, useVersions, type Asset, type Version } from "@/lib/asset-model";
import { useThreads, type Thread } from "@/lib/mycelium";
import type { PaletteCommand } from "@/lib/commands";
import { usePaletteCommands } from "@/lib/palette";
import { useHeldKeys, useKeyAction, useKeyScope } from "@/components/keymap-provider";
import { OPPOSITE_ANGLES, VIEW_ANGLES } from "@/viewer/camera-rig";
import { backdropProps, useBackdrop, type Backdrop } from "@/viewer/backdrop";
import { ModelView, type Measure, type ModelStats, type ViewStyle } from "@/viewer/model-view";
import { useProvideScreenContext, type ScreenContext } from "@/lib/room-context";

const STYLES: { id: ViewStyle; label: string }[] = [
  { id: "shaded", label: "Shaded" },
  { id: "wireframe", label: "Wireframe" },
  { id: "normals", label: "Normals" },
  { id: "uv", label: "UV" },
];

export function ViewerPage() {
  const { project = "" } = useParams();
  const [search] = useSearchParams();
  const file = search.get("file") ?? undefined;
  const { assets, loading } = useAssets();
  const asset = findAsset(assets, project, file, search.get("asset") ?? undefined);
  // a file in the project that no asset names: one version, itself, read from the folder
  const bare: Asset | undefined = !asset && file && !loading
    ? (() => {
        const head: Version = { v: 1, hash: "", by: "", agent: false, note: "on disk, not added", at: 0, src: `/api/projects/${encodeURIComponent(project)}/files/${file}`, bytes: 0 };
        const format = file.split(".").pop()?.toLowerCase() ?? "";
        return { id: file, name: file.split("/").pop()!, path: file, project, slug: project, place: project, format, tags: [], to: "", head, count: 1, versions: [head] };
      })()
    : undefined;
  const a = asset ?? bare;
  useDocumentTitle(a?.name);
  if (!a) return <p className="p-6 text-label text-faint">{loading ? "Loading…" : "No such asset."}</p>;
  // ?v=2 opens a version, as a geumul:<id>@v2 link from a thread would
  const asked = Number(search.get("v"));
  const start = asked >= 1 && asked <= a.count ? asked : latest(a).v;
  return <AssetViewer key={`${a.slug}/${a.id}`} asset={a} start={start} clip={search.get("clip") ?? undefined} />;
}

/**
 * One asset, live: the page at /view, and the Library's preview window
 * (`embedded`), where the window draws the header and the shell's crumb and
 * status bar are left alone. Until the model has loaded, its still shows.
 */
export function AssetViewer({ asset, start = asset.head.v, clip, embedded = false, header, startTab = "inspect", startCompare: compareFirst }: {
  asset: Asset;
  start?: number;
  /** ?clip=Wave: the clip to play first. */
  clip?: string;
  embedded?: boolean;
  /** Drawn above the viewer, told the version on show (the preview window's title row). */
  header?: (shown: { v: number; version: Version; count: number; showVersions: () => void }) => ReactNode;
  /** The side panel's tab to open on. */
  startTab?: "inspect" | "versions";
  /** Open comparing `start` with this version. */
  startCompare?: number;
}) {
  const [v, setV] = useState(start);
  const [compare, setCompare] = useState<number | undefined>(compareFirst);
  const [style, setStyle] = useState<ViewStyle>("shaded");
  const [measuring, setMeasuring] = useState(false);
  const [xray, setXrayOn] = useState(false);
  const [backdrop, cycleBackdrop] = useBackdrop();
  const [stats, setStats] = useState<ModelStats>();
  // images and video show as themselves, flat; everything else is a model
  const media: Media | null = isImage(asset) ? "image" : isVideo(asset) ? "video" : null;
  const image = media !== null;
  // what each version's <img> or <video> says of itself: pixel size, and a video's length
  const [dims, setDims] = useState<Record<number, Measured>>({});
  // comparing two videos: the left one follows the right one's play, pause, seek and speed
  const [videos, setVideos] = useState<{ lead?: HTMLVideoElement; follow?: HTMLVideoElement }>({});
  // stable, as ref callbacks: a new one each render would detach and attach (and set state) forever
  const leadVideo = useCallback((el: HTMLVideoElement | null) => setVideos((x) => (x.lead === (el ?? undefined) ? x : { ...x, lead: el ?? undefined })), []);
  const followVideo = useCallback((el: HTMLVideoElement | null) => setVideos((x) => (x.follow === (el ?? undefined) ? x : { ...x, follow: el ?? undefined })), []);
  useEffect(() => {
    const { lead, follow } = videos;
    if (!lead || !follow) return;
    const sync = () => {
      if (Math.abs(follow.currentTime - lead.currentTime) > 0.05) follow.currentTime = lead.currentTime;
      follow.playbackRate = lead.playbackRate;
    };
    const play = () => {
      sync();
      void follow.play().catch(() => {});
    };
    const pause = () => {
      follow.pause();
      sync();
    };
    const events: [string, () => void][] = [["play", play], ["pause", pause], ["seeked", sync], ["ratechange", sync]];
    for (const [e, f] of events) lead.addEventListener(e, f);
    return () => {
      for (const [e, f] of events) lead.removeEventListener(e, f);
    };
  }, [videos]);
  const [note, setNote] = useState<string>();
  const [tab, setTab] = useState<"inspect" | "versions">(startTab);
  // where it's discussed in Mycelium, the places that mention it; none while Mycelium is off here
  const threads = (useThreads(/^a_/.test(asset.id) ? tokenOf(asset) : null).threads ?? []).filter((t) => t.mentions > 0);
  const count = asset.count;
  const history = useVersions(asset);
  // until the history arrives, the head is all there is
  const versions = useMemo(() => history.versions ?? [asset.head], [history.versions, asset.head]);
  const leader = useRef<ModelView>(null);
  const held = useHeldKeys();
  const setLeader = useCallback((m: ModelView) => {
    leader.current = m;
    m.rig.held = held;
  }, [held]);
  const getLeader = useCallback(() => leader.current, []);
  const version = versions.find((x) => x.v === v) ?? asset.head;
  const other = compare ? versions.find((x) => x.v === compare) : undefined;

  const act = (what: string) => {
    setNote(what);
    window.setTimeout(() => setNote(undefined), 3200);
  };
  const startCompare = () => {
    setMeasuring(false);
    setCompare(v > 1 ? v - 1 : count > 1 ? 2 : undefined);
  };

  const frameModel = useCallback(() => leader.current?.frame(), []);
  useViewerKeys({ leader, model: !image, setV, count, compare, startCompare, endCompare: () => setCompare(undefined), setMeasuring, setTab, setStyle, setXray: setXrayOn, cycleBackdrop });
  // what the rooms window's message is about: this asset at this version, as the camera and clip are when it asks
  const screen = useCallback((): ScreenContext => {
    const view = leader.current;
    const clipName = view?.clipName;
    return {
      token: `${tokenOf(asset)}@v${v}`,
      label: `${asset.name} v${v}`,
      ...(view && !image ? { camera: view.cameraState() } : {}),
      ...(view && clipName ? { clip: { name: clipName, time: Math.round(view.clipTime * 100) / 100 } } : {}),
      ...(view && !image ? { snapshot: () => view.snapshot() } : {}),
    };
  }, [asset, v, image]);
  useProvideScreenContext(screen);
  // ⌘K, while this asset is open: its versions, and what the toolbar does
  const token = tokenOf(asset);
  const commands = useMemo<PaletteCommand[]>(() => {
    const here = "This asset";
    const list: PaletteCommand[] = [...versions].reverse().map((x) => ({
      id: `version:${asset.slug}/${asset.id}/${x.v}`, title: `v${x.v}${x.note ? ` · ${x.note}` : ""}`, group: here,
      hint: `${asset.name} · ${x.agent ? "@" : ""}${x.by || "someone"} · ${ago(x.at)}${x.v === v ? " · showing" : ""}`, keywords: ["version", `v${x.v}`, asset.name],
      run: () => setV(x.v),
    }));
    if (count > 1) {
      list.push(compare
        ? { id: "viewer:end-compare", title: "End compare", group: here, keywords: ["compare", "side by side"], run: () => setCompare(undefined) }
        : { id: "viewer:compare", title: `Compare v${v} with v${v > 1 ? v - 1 : 2}`, group: here, keywords: ["compare", "side by side", "diff"], run: () => { setMeasuring(false); setCompare(v > 1 ? v - 1 : 2); } });
    }
    const model: PaletteCommand[] = image ? [] : [
      ...STYLES.map((s) => ({ id: `viewer:style:${s.id}`, title: `View: ${s.label}`, group: here, keywords: ["shading", "display"], run: () => setStyle(s.id) })),
      { id: "viewer:frame", title: "Frame the model", group: here, keywords: ["fit", "zoom", "camera"], run: frameModel },
      ...(compare ? [] : [{ id: "viewer:measure", title: measuring ? "Stop measuring" : "Measure", group: here, keywords: ["ruler", "distance"], run: () => setMeasuring((m) => !m) }]),
    ];
    return [...list, ...model, {
      id: "viewer:copy-token", title: `Copy ${token}@v${v}`, group: here, hint: "this version's token, for a Mycelium message", keywords: ["link", "share", "reference"],
      run: () => {
        void navigator.clipboard?.writeText(`${token}@v${v}`);
        setNote(`Copied ${token}@v${v}`);
        window.setTimeout(() => setNote(undefined), 2400);
      },
    }];
  }, [versions, asset, v, count, compare, image, measuring, token, frameModel]);
  usePaletteCommands(commands);

  return (
    <>
      {header?.({ v, version, count, showVersions: () => setTab("versions") })}
      {!embedded && <>
      <ShellSlot name="crumb">
        <Crumb>
          <span className="truncate text-muted-foreground">{asset.project}</span>
          <span aria-hidden className="text-faint">›</span>
          <span className="truncate font-medium">{asset.name}</span>
          <button type="button" onClick={() => setTab("versions")} className="ml-1 rounded bg-muted px-1 font-mono text-micro text-muted-foreground hover:text-text">
            v{v}{count > 1 && <span className="text-faint"> of {count}</span>}
          </button>
        </Crumb>
      </ShellSlot>
      <ShellSlot name="statusLeft">
        <span>{media ?? "three.js"}</span>
        <span className="font-mono">{asset.path}</span>
        {version.hash && <span className="font-mono text-faint" title={version.hash}>objects/{version.hash.slice(0, 12)}</span>}
      </ShellSlot>
      <ShellSlot name="statusRight">
        {image
          ? <span className="tabular-nums">{dims[v] && `${dims[v].w} × ${dims[v].h} px · `}{dims[v]?.duration !== undefined && `${clock(dims[v].duration!)} · `}{bytes(version.bytes)}</span>
          : stats && <span className="tabular-nums">{stats.triangles.toLocaleString()} triangles · {bytes(stats.bytes)}</span>}
      </ShellSlot>
      </>}

      <ResizablePanelGroup className="min-h-0 flex-1">
        <ResizablePanel id="viewer-stage" minSize="40%" className="flex min-w-0 flex-col">
          <div className="relative flex min-h-0 flex-1">
            {image ? (
              <>
                {other && <MediaStage key={`c${other.v}`} kind={media!} ver={other} follower label={<VersionLabel ver={other} />} onMeasure={(s) => setDims((d) => ({ ...d, [other.v]: s }))}
                  onVideo={followVideo} />}
                {other && <div className="w-px bg-border" />}
                <MediaStage key={`m${v}`} kind={media!} ver={version} label={other && <VersionLabel ver={version} />} onMeasure={(s) => setDims((d) => ({ ...d, [v]: s }))}
                  onVideo={leadVideo} />
              </>
            ) : other ? (
              <>
                <Stage key={`c${other.v}`} src={other.src} style={style} xray={xray} backdrop={backdrop} label={<VersionLabel ver={other} />} follow={getLeader} />
                <div className="w-px bg-border" />
                <Stage key={`m${v}`} src={version.src} style={style} xray={xray} backdrop={backdrop} label={<VersionLabel ver={version} />} onView={setLeader} onStats={setStats} />
              </>
            ) : (
              <Stage key={`m${v}`} src={version.src} style={style} xray={xray} backdrop={backdrop} measuring={measuring} onStats={setStats} onView={setLeader}
                poster={v === asset.head.v ? asset.thumb ?? undefined : undefined} />
            )}
            {/* view styles */}
            {!image && <div className="absolute top-3 left-3 flex h-8 items-center rounded-md border border-border bg-bg/90 p-0.5 shadow-sm backdrop-blur">
              {STYLES.map((s) => (
                <button key={s.id} type="button" onClick={() => setStyle(s.id)} aria-pressed={style === s.id}
                  className={cn("flex h-full items-center rounded px-2.5 text-label transition-colors", style === s.id ? "bg-surface font-medium text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
                  {s.label}
                </button>
              ))}
            </div>}
            <div className="absolute top-3 right-3 flex gap-1.5">
              {other && (
                <button type="button" onClick={() => setCompare(undefined)} className="flex h-8 items-center gap-1.5 rounded-md border border-accent bg-bg/90 px-2.5 text-label shadow-sm backdrop-blur">
                  <X className="size-3.5" />End compare
                </button>
              )}
              {!other && !image && (
                <Tooltip content="Measure: click two points" side="bottom">
                  <button type="button" aria-pressed={measuring} aria-label="Measure" onClick={() => setMeasuring((m) => !m)}
                    className={cn("flex size-8 items-center justify-center rounded-md border shadow-sm backdrop-blur", measuring ? "border-red/60 bg-red/10 text-red" : "border-border bg-bg/90 text-muted-foreground hover:text-text")}>
                    <Ruler className="size-4" />
                  </button>
                </Tooltip>
              )}
              {!image && (
                <Tooltip content="Frame the model" side="bottom">
                  <button type="button" aria-label="Frame the model" onClick={() => leader.current?.frame()}
                    className="flex size-8 items-center justify-center rounded-md border border-border bg-bg/90 text-muted-foreground shadow-sm backdrop-blur hover:text-text">
                    <Focus className="size-4" />
                  </button>
                </Tooltip>
              )}
            </div>
            {note && <div role="status" className="absolute bottom-3 left-3 max-w-md rounded-md border border-border bg-bg px-3 py-2 text-label shadow-md">{note}</div>}
          </div>
          {stats?.animation && <ClipBar key={`${v}:${compare}:${clip}`} clips={stats.animation.clips} first={clip} view={getLeader} />}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="viewer-inspect" defaultSize="290px" minSize="240px" maxSize="420px" groupResizeBehavior="preserve-pixel-size" className="flex flex-col">
          <section aria-label="Inspect" className="flex min-h-0 flex-1 flex-col bg-bg">
            <header role="tablist" className="flex h-8 flex-shrink-0 items-stretch gap-3 border-b border-border bg-surface px-3 text-label">
              {(["inspect", "versions"] as const).map((id) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                  className={cn("-mb-px flex items-center gap-1.5 border-b-2", tab === id ? "border-accent text-text" : "border-transparent text-muted-foreground hover:text-text")}>
                  {id === "inspect" ? "Inspect" : <>Versions<span className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{count}</span></>}
                </button>
              ))}
            </header>
            {tab === "versions" ? (
              <Versions versions={versions} loading={!history.versions && !history.error} v={v} setV={setV} compare={compare} setCompare={(c) => { setMeasuring(false); setCompare(c); }} />
            ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {image ? (
                <MediaInspect kind={media!} ver={version} format={asset.format} m={dims[v]} />
              ) : (
                <>
                  {stats?.animation && <AnimationSection a={stats.animation} />}
                  {stats ? <Inspect stats={stats} /> : <p className="px-3 py-2 text-label text-faint">Loading…</p>}
                </>
              )}
              {/* only when Mycelium is on this machine; otherwise there's no section at all */}
              {threads.length > 0 && <Threads threads={threads} />}
              <Section title="Actions">
                <div className="flex flex-col gap-1 px-2 pb-3">
                  {!image && <Action icon={<Images className="size-3.5" />} label="Render a sheet" hint="6 angles, light and dark" onClick={() => act(`Prototype: geumul render ${asset.path} --sheet, saved as a new file next to it.`)} />}
                  {!image && <Action icon={<Download className="size-3.5" />} label="Export…" hint="GLB, USDZ, STL" onClick={() => act("Prototype: export this version to GLB, USDZ or STL, with a scale and up-axis.")} />}
                  <Action icon={<Columns2 className="size-3.5" />} label="Compare versions" hint={media === "video" ? "side by side, played together" : image ? "side by side" : "side by side, cameras linked"} onClick={() => { startCompare(); setTab("versions"); }} />
                  {!image && <Action icon={<Clapperboard className="size-3.5" />} label="Make a scene from it" hint="lights, camera, shots" onClick={() => act(`Prototype: geumul new with ${asset.name} as its first object, opened in the studio.`)} />}
                </div>
              </Section>
            </div>
            )}
          </section>
        </ResizablePanel>
      </ResizablePanelGroup>
    </>
  );
}

/** One canvas and its ModelView. `onView` receives the view; `follow` gives the view this one's camera moves with. */
function Stage({ src, style, xray = false, backdrop = "theme", measuring = false, label, onStats, onView, follow, poster }: {
  /** Null when this machine doesn't have the version's bytes. */
  src: string | null; style: ViewStyle; xray?: boolean; backdrop?: Backdrop; measuring?: boolean; label?: ReactNode; onStats?: (s: ModelStats) => void;
  onView?: (v: ModelView) => void; follow?: () => ModelView | null;
  /** A still to show until the model has loaded. */
  poster?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ModelView>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [measure, setMeasure] = useState<Measure>({ points: 0 });
  const statsCb = useRef(onStats);
  useEffect(() => {
    statsCb.current = onStats;
  });

  const [noGl, setNoGl] = useState(false);
  useEffect(() => {
    let v: ModelView;
    try {
      v = new ModelView(canvas.current!);
    } catch {
      // No WebGL (turned off, or a test's DOM): say so here, rather than take the page or the Library with it.
      // Said once the effect is done, as React asks of state set from an effect.
      queueMicrotask(() => setNoGl(true));
      return;
    }
    view.current = v;
    onView?.(v);
    v.onMeasure = setMeasure;
    if (!src) return () => v.dispose();
    v.load(src).then((s) => { setLoaded(true); statsCb.current?.(s); }, (e: Error) => setError(e.message));
    (window as unknown as { __viewer?: ModelView }).__viewer = v;
    return () => v.dispose();
  }, [src, onView]);
  useEffect(() => {
    if (follow) view.current?.follow(follow());
  });
  useEffect(() => view.current?.setStyle(style), [style, loaded]);
  useEffect(() => view.current?.setXray(xray), [xray, loaded]);
  useEffect(() => view.current?.refreshColors(), [backdrop]);
  useEffect(() => view.current?.setMeasuring(measuring), [measuring]);

  return (
    <div {...backdropProps(backdrop)} className={cn("relative min-w-0 flex-1 bg-viewport-bg", backdropProps(backdrop).className)}>
      <canvas ref={canvas} className="size-full" data-viewer-canvas />
      {poster && !loaded && !error && <img src={poster} alt="" data-viewer-poster className="pointer-events-none absolute inset-0 size-full object-contain p-6" />}
      {label && <div className="pointer-events-none absolute bottom-3 left-3">{label}</div>}
      {measuring && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-border bg-bg/90 px-2.5 py-1 text-micro text-muted-foreground shadow-sm">
          {measure.points === 0 ? "Click a point on the model" : measure.points === 1 ? "Click a second point" : "Click again to start over"}
        </div>
      )}
      {measure.label && (
        <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-[140%] rounded bg-red px-1.5 py-0.5 font-mono text-micro text-white tabular-nums shadow"
          style={{ left: measure.label.x, top: measure.label.y }}>
          {length(measure.label.metres)}
        </span>
      )}
      {error && <p role="alert" className="absolute inset-x-0 top-1/2 text-center text-label text-red">Couldn't load it: {error}</p>}
      {noGl && <p role="alert" className="absolute inset-x-0 bottom-4 px-4 text-center text-label text-muted-foreground">This browser can&apos;t show 3D here: WebGL is turned off or unavailable.</p>}
      {!src && <p className="absolute inset-x-0 top-1/2 text-center text-label text-muted-foreground">This version's bytes aren't on this machine.</p>}
    </div>
  );
}

type Media = "image" | "video";
interface Measured {
  w: number;
  h: number;
  /** A video's, seconds. */
  duration?: number;
}

/**
 * An image, a texture, a GIF or a video, as itself, fitted. Images sit on a
 * checkerboard so transparency shows. A video plays with its own controls
 * (bytes come by Range, so seeking doesn't fetch the whole file); when
 * comparing, the `follower` has none and goes where the other goes.
 */
function MediaStage({ kind, ver, label, follower = false, onMeasure, onVideo }: {
  kind: Media; ver: Version; label?: ReactNode; follower?: boolean; onMeasure: (m: Measured) => void; onVideo?: (el: HTMLVideoElement | null) => void;
}) {
  const [error, setError] = useState(false);
  return (
    <div className="relative flex min-w-0 flex-1 items-center justify-center bg-viewport-bg p-6"
      style={kind === "image" ? { backgroundImage: "conic-gradient(var(--color-muted) 25%, transparent 0 50%, var(--color-muted) 0 75%, transparent 0)", backgroundSize: "20px 20px" } : undefined}>
      {ver.src && !error && kind === "image" && (
        <img src={ver.src} alt={`v${ver.v}`} data-viewer-image className="max-h-full max-w-full object-contain shadow-sm [image-rendering:auto]"
          onLoad={(e) => onMeasure({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setError(true)} />
      )}
      {ver.src && !error && kind === "video" && (
        <video ref={onVideo} src={ver.src} aria-label={`v${ver.v}`} data-viewer-video controls={!follower} loop playsInline preload="metadata" muted={follower}
          className="max-h-full max-w-full rounded-sm bg-black shadow-sm"
          onLoadedMetadata={(e) => onMeasure({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight, duration: e.currentTarget.duration })} onError={() => setError(true)} />
      )}
      {label && <div className="pointer-events-none absolute bottom-3 left-3">{label}</div>}
      {error && <p role="alert" className="absolute inset-x-0 top-1/2 text-center text-label text-red">{kind === "video" ? "This browser can't play it (its codec, most likely)." : "Couldn't load it."}</p>}
      {!ver.src && <p className="absolute inset-x-0 top-1/2 text-center text-label text-muted-foreground">This version's bytes aren't on this machine.</p>}
    </div>
  );
}

function MediaInspect({ kind, ver, format, m }: { kind: Media; ver: Version; format: string; m?: Measured }) {
  return (
    <Section title={kind === "video" ? "Video" : "Image"}>
      <Row k="Dimensions">{m ? `${m.w} × ${m.h} px` : "…"}</Row>
      {kind === "video" && <Row k="Length">{m?.duration !== undefined && Number.isFinite(m.duration) ? clock(m.duration) : "…"}</Row>}
      <Row k="File">{bytes(ver.bytes)}</Row>
      <Row k="Format">.{format}</Row>
    </Section>
  );
}

function VersionLabel({ ver }: { ver: Version }) {
  return (
    <span className="flex items-center gap-1.5 rounded-md border border-border bg-bg/90 px-2 py-1 text-label shadow-sm">
      <span className="font-mono font-medium">v{ver.v}</span>
      <span className="text-muted-foreground">{ver.note}</span>
    </span>
  );
}

// ---------- versions ----------

/** Every version, newest first, on a rail: click one to view it, or compare it with the one you're on. */
function Versions({ versions, loading, v, setV, compare, setCompare }: {
  versions: Version[]; loading: boolean; v: number; setV: (v: number) => void; compare?: number; setCompare: (v?: number) => void;
}) {
  const list = [...versions].reverse();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-2">
      <p className="px-3 pb-2 text-micro text-faint">
        {compare ? <>Comparing <b className="font-mono text-muted-foreground">v{compare}</b> with <b className="font-mono text-muted-foreground">v{v}</b>. Pick another to compare against.</> : loading ? <>Reading the history…</> : <>Newest first. <kbd className="font-mono">[</kbd> <kbd className="font-mono">]</kbd> step through them.</>}
      </p>
      <ol>
        {list.map((ver, i) => {
          const isMain = ver.v === v, isOther = ver.v === compare;
          return (
            <li key={ver.v} className="group relative">
              {/* the rail */}
              {i < list.length - 1 && <span aria-hidden className="absolute top-5 bottom-0 left-[19px] w-px bg-border" />}
              <div role="button" tabIndex={0} aria-current={isMain || undefined}
                onClick={() => (compare !== undefined && !isMain ? setCompare(ver.v) : setV(ver.v))}
                onKeyDown={(e) => e.key === "Enter" && setV(ver.v)}
                className={cn("relative mx-1 flex cursor-pointer gap-2.5 rounded-md py-1.5 pr-2 pl-2.5", isMain ? "bg-accent-soft" : isOther ? "bg-muted" : "hover:bg-hairline")}>
                <span className={cn("relative mt-1 size-2.5 flex-shrink-0 rounded-full border-2", isMain ? "border-accent bg-accent" : isOther ? "border-text bg-bg" : "border-border2 bg-bg")} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-label">
                    <span className="font-mono font-semibold">v{ver.v}</span>
                    {ver.agent ? <Bot className="size-3 text-muted-foreground" /> : <User className="size-3 text-muted-foreground" />}
                    <span className="truncate text-muted-foreground">{ver.agent ? `@${ver.by}` : "you"}</span>
                    {isOther && <span className="rounded bg-bg px-1 text-[11px] text-muted-foreground">left</span>}
                    {isMain && compare !== undefined && <span className="rounded bg-bg px-1 text-[11px] text-muted-foreground">right</span>}
                    <span className="ml-auto flex-shrink-0 text-micro text-faint">{ago(ver.at)}</span>
                  </span>
                  <span className="block text-micro text-muted-foreground">{ver.note}</span>
                  <span className="mt-0.5 flex items-center gap-2 text-[11px] text-faint">
                    <span className="font-mono">{ver.hash.slice(0, 7)}</span>
                    {ver.bytes > 0 && <span className="tabular-nums">{bytes(ver.bytes)}</span>}
                    {!ver.src && <span className="text-yellow">not on this machine</span>}
                    {!isMain && !isOther && (
                      <button type="button" onClick={(e) => { e.stopPropagation(); setCompare(ver.v); }}
                        className="ml-auto hidden items-center gap-1 rounded px-1 text-muted-foreground group-hover:flex hover:text-text">
                        <Columns2 className="size-3" />Compare
                      </button>
                    )}
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---------- animation ----------

const SPEEDS = [0.25, 0.5, 1, 2];
const secs = (s: number) => `${s.toFixed(2)} s`;

/** Clip, play/pause, scrub, speed and loop for the model's glTF clips. Space plays and pauses. */
function ClipBar({ clips, first, view }: { clips: { name: string; duration: number }[]; first?: string; view: () => ModelView | null }) {
  const [clip, setClip] = useState(clips.find((c) => c.name === first)?.name ?? clips[0].name);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(true);
  const [t, setT] = useState(0);
  const length = clips.find((c) => c.name === clip)?.duration ?? 1;
  const scrubbing = useRef(false);

  // one effect per setting: changing the speed mustn't restart the clip
  useEffect(() => {
    const m = view();
    if (!m) return;
    m.setClip(clip);
    m.onEnded = () => setPlaying(false);
  }, [view, clip]);
  useEffect(() => view()?.play(playing), [view, playing]);
  useEffect(() => {
    const m = view();
    if (m) m.speed = speed;
  }, [view, speed]);
  useEffect(() => view()?.setLoop(loop), [view, loop]);
  // the time readout follows the view, a frame at a time
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const m = view();
      if (m && !scrubbing.current) setT((old) => (Math.abs(old - m.clipTime) > 1 / 120 ? m.clipTime : old));
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [view]);
  // Space plays and pauses; , and . step a frame (a 30th of a second); J and L change the clip
  useKeyAction("anim.play", () => setPlaying((p) => !p));
  const step = (by: number) => {
    const m = view();
    if (!m) return;
    setPlaying(false);
    const x = Math.max(0, Math.min(length, m.clipTime + by));
    m.setTime(x);
    setT(x);
  };
  useKeyAction("anim.frameBack", () => step(-1 / 30));
  useKeyAction("anim.frameForward", () => step(1 / 30));
  const otherClip = (by: number) => {
    const i = clips.findIndex((c) => c.name === clip);
    setClip(clips[(i + by + clips.length) % clips.length].name);
    setPlaying(true);
  };
  useKeyAction("anim.clipPrev", () => otherClip(-1), { enabled: clips.length > 1 });
  useKeyAction("anim.clipNext", () => otherClip(1), { enabled: clips.length > 1 });

  return (
    <div className="flex h-11 flex-shrink-0 items-center gap-2 border-t border-border bg-surface px-3" data-clip-bar>
      <select aria-label="Clip" value={clip} onChange={(e) => { setClip(e.target.value); setPlaying(true); }}
        className="h-7 rounded-md border border-border bg-bg px-1.5 text-label">
        {clips.map((c) => <option key={c.name} value={c.name}>{c.name} · {c.duration.toFixed(1)} s</option>)}
      </select>
      <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={() => setPlaying((p) => !p)}
        className="flex size-7 items-center justify-center rounded-md border border-border bg-bg hover:bg-hairline">
        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
      </button>
      <input type="range" aria-label="Scrub" min={0} max={length} step={1 / 240} value={Math.min(t, length)} className="min-w-0 flex-1 accent-[var(--accent)]"
        onPointerDown={() => { scrubbing.current = true; setPlaying(false); }}
        onPointerUp={() => { scrubbing.current = false; }}
        onChange={(e) => { const x = Number(e.target.value); setT(x); view()?.setTime(x); }} />
      <span className="w-[108px] text-right font-mono text-micro text-muted-foreground tabular-nums">{secs(Math.min(t, length))} / {secs(length)}</span>
      <div className="flex h-7 items-center rounded-md border border-border bg-bg p-0.5">
        {SPEEDS.map((s) => (
          <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)}
            className={cn("h-full rounded px-1.5 font-mono text-[11px]", speed === s ? "bg-surface text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
            {s}×
          </button>
        ))}
      </div>
      <Tooltip content={loop ? "Looping" : "Plays once"} side="top">
        <button type="button" aria-label="Loop" aria-pressed={loop} onClick={() => setLoop((l) => !l)}
          className={cn("flex size-7 items-center justify-center rounded-md border", loop ? "border-accent bg-accent-soft text-accent" : "border-border bg-bg text-muted-foreground")}>
          <Repeat className="size-3.5" />
        </button>
      </Tooltip>
    </div>
  );
}

function AnimationSection({ a }: { a: NonNullable<ModelStats["animation"]> }) {
  return (
    <Section title={`Animation · ${a.clips.length} clip${a.clips.length === 1 ? "" : "s"}`}>
      {a.clips.map((c) => <Row key={c.name} k={c.name}>{secs(c.duration)}</Row>)}
      <Row k="Animated nodes">{a.nodes}</Row>
    </Section>
  );
}

// ---------- threads ----------

/** Where it's discussed: a room's channel, a task's thread, a board item's, each opening in Mycelium. */
function Threads({ threads }: { threads: Thread[] }) {
  return (
    <Section title={`Threads · ${threads.length}`}>
      <ul className="flex flex-col gap-1 px-2">
        {threads.map((t) => (
          <li key={`${t.room}/${t.thread_id ?? ""}`}>
            <a href={t.url} target="_blank" rel="noreferrer" className="block rounded-md border border-border px-2.5 py-2 hover:bg-hairline">
              <span className="flex items-center gap-1.5 text-micro">
                <MessageSquare className="size-3 text-muted-foreground" />
                <span className="font-medium text-text">#{t.room}</span>
                <span className="text-muted-foreground">{t.kind}</span>
                <span className="ml-auto text-faint">{ago(Date.parse(t.last_activity))}</span>
              </span>
              <span className="mt-1 flex items-center gap-2 text-label">
                <span className="truncate text-text">{t.title}</span>
                <span className="ml-auto flex-none text-micro text-muted-foreground tabular-nums">{t.mentions} mention{t.mentions === 1 ? "" : "s"}</span>
                <ExternalLink className="size-3 flex-none text-accent" />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ---------- inspect ----------

function length(m: number): string {
  return m >= 1 ? `${m.toFixed(2)} m` : m >= 0.01 ? `${(m * 100).toFixed(1)} cm` : `${(m * 1000).toFixed(1)} mm`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="px-3 pt-3 pb-1.5 text-micro font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between px-3 py-0.5 text-label">
      <span className="text-muted-foreground">{k}</span>
      <span className="font-mono text-micro tabular-nums">{children}</span>
    </div>
  );
}

function Inspect({ stats }: { stats: ModelStats }) {
  const [w, h, d] = stats.size;
  const span = Math.max(w, h, d);
  const checks: [boolean, string, string][] = [
    [span > 0.01 && span < 50, "Real-world scale", `${length(span)} at its largest`],
    [stats.triangles < 100_000, "Triangle budget", "under 100k"],
    [stats.hasNormals, "Normals", stats.hasNormals ? "on every mesh" : "missing on some"],
    [stats.hasUVs, "UVs", stats.hasUVs ? "on every mesh" : "missing: textures won't map"],
  ];
  return (
    <>
      <Section title="Size">
        <Row k="Width">{length(w)}</Row>
        <Row k="Height">{length(h)}</Row>
        <Row k="Depth">{length(d)}</Row>
      </Section>
      <Section title="Geometry">
        <Row k="Triangles">{stats.triangles.toLocaleString()}</Row>
        <Row k="Vertices">{stats.vertices.toLocaleString()}</Row>
        <Row k="Meshes">{stats.meshes}</Row>
        <Row k="File">{bytes(stats.bytes)}</Row>
      </Section>
      <Section title={`Materials · ${stats.materials.length}`}>
        <ul className="flex flex-col px-3">
          {stats.materials.map((m) => (
            <li key={m.name} className="flex items-center gap-2 py-0.5 text-label">
              <span className="size-3 rounded-sm border border-border" style={{ background: m.color }} />
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              <span className="font-mono text-[11px] text-faint">{m.metal > 0.5 ? "metal" : "dielectric"} · r {m.rough.toFixed(2)}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Checks">
        <ul className="flex flex-col gap-1 px-3">
          {checks.map(([ok, label, hint]) => (
            <li key={label} className="flex items-start gap-2 text-label">
              {ok ? <Check className="mt-0.5 size-3.5 text-green" /> : <TriangleAlert className="mt-0.5 size-3.5 text-yellow" />}
              <span className="flex-1">{label}<span className="block text-micro text-faint">{hint}</span></span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function Action({ icon, label, hint, onClick }: { icon: ReactNode; label: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-2.5 rounded-md border border-border px-2.5 py-1.5 text-left hover:bg-hairline">
      <span className="text-muted-foreground">{icon}</span>
      <span className="flex-1">
        <span className="block text-label">{label}</span>
        <span className="block text-micro text-faint">{hint}</span>
      </span>
    </button>
  );
}

/** The viewer's keys (lib/keymap.ts): the camera, the look, the versions, the panel. */
function useViewerKeys({ leader, model, setV, count, compare, startCompare, endCompare, setMeasuring, setTab, setStyle, setXray, cycleBackdrop }: {
  leader: { current: ModelView | null }; model: boolean; setV: (f: (v: number) => number) => void; count: number; compare?: number;
  startCompare: () => void; endCompare: () => void; setMeasuring: (f: (m: boolean) => boolean) => void;
  setTab: (t: "inspect" | "versions") => void; setStyle: (f: (s: ViewStyle) => ViewStyle) => void;
  setXray: (f: (on: boolean) => boolean) => void; cycleBackdrop: () => void;
}) {
  useKeyScope("viewer");
  // [ and ] step through versions, as a page flips
  useKeyAction("version.prev", () => setV((x) => Math.max(1, x - 1)));
  useKeyAction("version.next", () => setV((x) => Math.min(count, x + 1)));
  useKeyAction("version.compare", () => (compare ? endCompare() : startCompare()), { enabled: count > 1 });
  useKeyAction("panel.inspect", () => setTab("inspect"));
  useKeyAction("tool.measure", () => setMeasuring((m) => !m), { enabled: model && !compare });
  useKeyAction("look.style", () => setStyle((s) => STYLES[(STYLES.findIndex((x) => x.id === s) + 1) % STYLES.length].id), { enabled: model });
  const m = () => leader.current;
  useKeyAction("look.grid", () => m()?.setGrid(!m()!.gridShown), { enabled: model });
  useKeyAction("look.xray", () => setXray((on) => !on), { enabled: model });
  useKeyAction("look.background", cycleBackdrop, { enabled: model });
  // held: the rig reads which are down each frame; registering says the viewer takes them
  useKeyAction("camera.move", () => {}, { enabled: model });
  useKeyAction("camera.rise", () => {}, { enabled: model });
  useKeyAction("camera.faster", () => {}, { enabled: model });
  useKeyAction("camera.walk", () => m()?.walk(), { enabled: model });
  useKeyAction("camera.frame", () => m()?.frame(), { enabled: model });
  useKeyAction("camera.frameAll", () => m()?.frameAll(true), { enabled: model });
  // the canvas answers the double-click itself (ModelView.focusAt); this says the viewer does
  useKeyAction("camera.focus", () => false, { enabled: model });
  useKeyAction("camera.view", (chord) => m()?.rig.view(VIEW_ANGLES[Number(chord) - 1]), { enabled: model });
  useKeyAction("camera.viewOpposite", (chord) => m()?.rig.view(OPPOSITE_ANGLES[Number(chord.slice(-1)) - 1]), { enabled: model });
  useKeyAction("camera.ortho", () => m()?.rig.toggleOrtho(), { enabled: model });
}
