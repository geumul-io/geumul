// The Viewer: one asset, no scene, no modes. Any GLB in a project opens here
// (/view/:project?file=<path>), and so does a Library asset
// (/view/:project?asset=<id>), at a version with &v=<n>. The path is a query because the server serves
// anything ending in an extension as a file, not as the app.
//
// Orbit, four view styles, a measure tool, and the inspect panel. Along the
// bottom is the asset's version strip: click a version to view it, or
// compare two side by side with their cameras linked. The project's Mycelium
// threads sit beside it, in the shell's thread panel (components/thread-panel.tsx).
//
// The models, their stats, the measure and the versions are the server's; the
// actions are placeholders.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { Check, Columns2, History, Info, TriangleAlert, X } from "lucide-react";
import { useDocumentTitle } from "@/components/brand";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { FileCrumb } from "@/components/file-crumb";
import { VersionRow, VersionTag } from "@/components/version-row";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import { HideColumnButton } from "@/components/rail-strip";
import { RailSheet } from "@/components/rail-sheet";
import { inspectFoldWidth } from "@/lib/panel-layout";
import { useHideWhenNarrow, useSideColumn, useSideColumns } from "@/lib/side-columns";
import { useStoredState } from "@/lib/stored-state";
import { useSheetLayout } from "@/lib/use-viewport";
import { ago, bytes, clock, findAsset, isImage, isVideo, latest, tokenOf, useAssets, useVersions, type Asset, type Version } from "@/lib/asset-model";
import type { PaletteCommand } from "@/lib/commands";
import { usePaletteCommands } from "@/lib/palette";
import { useHeldKeys, useKeyAction, useKeyScope } from "@/components/keymap-provider";
import { ViewerRail } from "@/viewer/viewer-rail";
import { StatsReadout } from "@/viewer/stats-readout";
import { Action, useModelActions } from "@/viewer/model-actions";
import { OPPOSITE_ANGLES, VIEW_ANGLES } from "@/viewer/camera-rig";
import { backdropProps, useBackdrop, type Backdrop } from "@/viewer/backdrop";
import { ModelView, type Measure, type ModelStats, type ViewStyle } from "@/viewer/model-view";
import { CONVERTED_FORMATS, folderUrl, shownSrc } from "@/lib/model-formats";
import { isRobot } from "@/scene/robot";
import { formatOf } from "@/viewer/load-model";
import { modelLighting, type Lighting } from "@/scene/light-rig";
import { LightingFlyout, useLightingEdits } from "@/viewer/lighting-panel";
import { LoadingCard, type LoadPhase } from "@/components/model-loading";
import { LoadError } from "@/lib/fetch-progress";
import { useProvideScreenContext, type ScreenContext } from "@/lib/room-context";

const NO_ENVIRONMENTS: string[] = [];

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
  // ?tab=versions opens on the Versions list (the library's versions line); ?compare=2 beside the version (the activity feed's)
  const against = Number(search.get("compare"));
  const compare = against >= 1 && against <= a.count && against !== start ? against : undefined;
  return (
    <AssetViewer key={`${a.slug}/${a.id}`} asset={a} start={start} clip={search.get("clip") ?? undefined}
      startTab={search.get("tab") === "versions" ? "versions" : undefined} startCompare={compare}
      environments={assets.filter((x) => x.slug === a.slug && /\.(hdr|exr)$/i.test(x.path)).map((x) => x.path).sort()} />
  );
}

/**
 * One asset, live: the page at /view, and the Library's preview window
 * (`embedded`), where the window draws the header and the shell's crumb and
 * status bar are left alone. Until the model has loaded, its still shows.
 */
export function AssetViewer({ asset, start = asset.head.v, clip, embedded = false, header, startTab = "inspect", startCompare: compareFirst, environments = NO_ENVIRONMENTS }: {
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
  /** The project's .hdr and .exr assets, for the Lighting panel's environments. */
  environments?: string[];
}) {
  const [v, setV] = useState(start);
  const [compare, setCompare] = useState<number | undefined>(compareFirst);
  const [style, setStyle] = useState<ViewStyle>("shaded");
  const [measuring, setMeasuring] = useState(false);
  const [xray, setXrayOn] = useState(false);
  const [backdrop, cycleBackdrop] = useBackdrop();
  const [loadedStats, setStats] = useState<ModelStats>();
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
  // Inspect and Versions fold to their icons on the window's right-hand strip, as the studio's
  // Properties and History do (lib/side-columns.tsx): the panel's open whichever tab shows.
  const [inspectOpen, setInspectOpen] = useStoredState("geumul:viewer-inspect-open", true);
  const threadsOpen = useSideColumns("right").some((c) => c.id === "threads" && c.open);
  useHideWhenNarrow(inspectFoldWidth(threadsOpen), inspectOpen, setInspectOpen);
  const sheet = useSheetLayout();
  const showTab = (t: "inspect" | "versions") => (open: boolean) => {
    if (open) {
      setTab(t);
      setInspectOpen(true);
    } else if (tab === t) setInspectOpen(false);
  };
  // the I key and the version badges, outside the panel, show it on their tab
  const openTab = (t: "inspect" | "versions") => showTab(t)(true);
  useSideColumn({ id: "inspect", side: "right", label: "Inspect", icon: Info, open: inspectOpen, lit: inspectOpen && tab === "inspect", setOpen: showTab("inspect"), order: 0 });
  useSideColumn({ id: "versions", side: "right", label: "Versions", icon: History, open: inspectOpen, lit: inspectOpen && tab === "versions", setOpen: showTab("versions"), order: 1 });
  const count = asset.count;
  const history = useVersions(asset);
  // until the history arrives, the head is all there is
  const versions = useMemo(() => history.versions ?? [asset.head], [history.versions, asset.head]);
  // lit as its pictures are: its own lighting, or the default
  // lit as its pictures are: its own lighting, or the default; changed from the rail's Lighting
  const lighting = useLightingEdits(asset.slug, asset.id, asset.lighting);
  // a robot (.urdf, or a MuJoCo .xml) is drawn from its file in the project, where its meshes are
  const robotFile = isRobot(asset.path) ? `${folderUrl(asset.slug, asset.path)}${encodeURIComponent(asset.path.split("/").pop()!)}` : undefined;
  // and only as it is now: an older version would be drawn as the current one, under its label
  const robotUnshown = (ver: Version) => (robotFile && ver.hash !== asset.head.hash
    ? `Only the current robot (v${asset.head.v}) can be shown: its meshes are the files beside it, and their older versions aren't kept.`
    : undefined);
  const lit = useMemo(() => modelLighting(lighting.raw ?? undefined, `/api/projects/${encodeURIComponent(asset.slug)}/files/`), [lighting.raw, asset.slug]);
  // a bare file on disk has no asset to save lighting to
  const canLight = asset.id.startsWith("a_");
  const leader = useRef<ModelView>(null);
  const held = useHeldKeys();
  const setLeader = useCallback((m: ModelView) => {
    leader.current = m;
    m.rig.held = held;
  }, [held]);
  const getLeader = useCallback(() => leader.current, []);
  const getFrameStats = useCallback(() => leader.current?.frameStats, []);
  const getScene = useCallback(() => leader.current?.scene, []);
  const version = versions.find((x) => x.v === v) ?? asset.head;
  // A version that lands while the asset is open is offered, never shown on its own.
  // `seen` is the newest version when the person last chose what to look at.
  const [seen, setSeen] = useState(asset.head.hash);
  const [chosen, setChosen] = useState(v);
  if (chosen !== v) {
    setChosen(v);
    setSeen(asset.head.hash);
  }
  const landed = asset.head.hash !== seen && version.hash !== asset.head.hash ? asset.head : undefined;
  const modelName = asset.path.split("/").pop() ?? asset.path;
  const other = compare ? versions.find((x) => x.v === compare) : undefined;
  // a robot's older version isn't drawn (robotUnshown), so the current one's numbers aren't its
  const stats = robotUnshown(version) ? undefined : loadedStats;

  // Render a sheet, Export… and Make a scene from it: the CLI's commands, each in its window
  const actions = useModelActions(asset, v);
  const startCompare = () => {
    setMeasuring(false);
    setCompare(v > 1 ? v - 1 : count > 1 ? 2 : undefined);
  };

  const frameModel = useCallback(() => leader.current?.frame(), []);
  useViewerKeys({ leader, model: !image, setV, count, compare, startCompare, endCompare: () => setCompare(undefined), setMeasuring, setTab: openTab, setStyle, setXray: setXrayOn, cycleBackdrop });
  // the link to the version showing: by its hash, as links name a version
  const shown = tokenOf(asset, versions.find((x) => x.v === v)?.hash);
  // what a message from the thread panel is about: this asset at this version, as the camera and clip are when it asks
  const screen = useCallback((): ScreenContext => {
    const view = leader.current;
    const clipName = view?.clipName;
    return {
      token: shown,
      label: `${asset.name} v${v}`,
      ...(view && !image ? { camera: view.cameraState() } : {}),
      ...(view && clipName ? { clip: { name: clipName, time: Math.round(view.clipTime * 100) / 100 } } : {}),
      ...(view && !image ? { snapshot: () => view.snapshot() } : {}),
      versions: versions.map((x) => ({ hash: x.hash, v: x.v })),
    };
  }, [asset, v, image, shown, versions]);
  useProvideScreenContext(screen);
  // ⌘K, while this asset is open: its versions, and what the toolbar does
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
      id: "viewer:copy-token", title: `Copy ${shown}`, group: here, hint: "Link for a Mycelium message", keywords: ["link", "share", "reference"],
      run: () => {
        void navigator.clipboard?.writeText(shown);
        setNote(`Copied ${shown}`);
        window.setTimeout(() => setNote(undefined), 2400);
      },
    }];
  }, [versions, asset, v, count, compare, image, measuring, shown, frameModel]);
  usePaletteCommands(commands);

  const inspectPanel = (
    <section aria-label="Inspect" className="flex min-h-0 flex-1 flex-col bg-bg">
      <header role="tablist" className="flex h-8 flex-shrink-0 items-stretch gap-3 border-b border-border bg-surface px-3 text-label">
        {(["inspect", "versions"] as const).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={cn("-mb-px flex items-center gap-1.5 border-b-2", tab === id ? "border-accent text-text" : "border-transparent text-muted-foreground hover:text-text")}>
            {id === "inspect" ? "Inspect" : <>Versions<span className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{count}</span></>}
          </button>
        ))}
        <span className="-mr-2 ml-auto flex items-center">
          <HideColumnButton side="right" label={tab === "versions" ? "Versions" : "Inspect"} onClick={() => setInspectOpen(false)} />
        </span>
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
            {stats ? <Inspect stats={stats} /> : <p className="px-3 py-2 text-label text-faint">{robotUnshown(version) ? "Only the current robot can be shown." : "Loading…"}</p>}
          </>
        )}
        <Section title="Actions">
          <div className="flex flex-col gap-1 px-2 pb-3">
            {!image && actions.sheet}
            {!image && asset.id.startsWith("a_") && actions.export}
            <Action icon={<Columns2 className="size-3.5" />} label="Compare versions" hint={media === "video" ? "side by side, played together" : image ? "side by side" : "side by side, cameras linked"} onClick={() => { startCompare(); setTab("versions"); }} />
            {!image && actions.scene}
          </div>
        </Section>
      </div>
      )}
    </section>
  );

  return (
    <>
      {header?.({ v, version, count, showVersions: () => openTab("versions") })}
      {actions.windows}
      {!embedded && <>
      <ShellSlot name="crumb">
        <Crumb>
          <span className="truncate text-muted-foreground">{asset.project}</span>
          <span aria-hidden className="text-faint">›</span>
          <FileCrumb name={asset.name} project={asset.slug} rel={asset.path} />
          <button type="button" onClick={() => openTab("versions")} className="ml-1 rounded bg-muted px-1 font-mono text-micro text-muted-foreground hover:text-text">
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
                <Stage key={`c${other.v}`} src={other.src} name={`${modelName} v${other.v}`} bytes={other.bytes} format={asset.format} beside={folderUrl(asset.slug, asset.path)} robotFile={robotFile} unshown={robotUnshown(other)} lighting={lit} style={style} xray={xray} backdrop={backdrop} label={<VersionLabel ver={other} />} follow={getLeader} />
                <div className="w-px bg-border" />
                <Stage key={`m${v}`} src={version.src} name={`${modelName} v${version.v}`} bytes={version.bytes} format={asset.format} beside={folderUrl(asset.slug, asset.path)} robotFile={robotFile} unshown={robotUnshown(version)} lighting={lit} style={style} xray={xray} backdrop={backdrop} label={<VersionLabel ver={version} />} onView={setLeader} onStats={setStats} />
              </>
            ) : (
              <Stage key={`m${v}`} src={version.src} name={modelName} bytes={version.bytes} format={asset.format} beside={folderUrl(asset.slug, asset.path)} robotFile={robotFile} unshown={robotUnshown(version)} lighting={lit} style={style} xray={xray} backdrop={backdrop} measuring={measuring} onStats={setStats} onView={setLeader}
                poster={v === asset.head.v ? asset.thumb ?? undefined : undefined} />
            )}
            {!image && (
              <ViewerRail view={getLeader} style={style} styles={STYLES} setStyle={setStyle} measuring={measuring} canMeasure={!other} xray={xray} backdrop={backdrop}
                clips={stats?.animation?.clips} firstClip={clip} key={`${v}:${compare}`}
                lighting={canLight ? <LightingFlyout {...lighting} environments={environments} /> : undefined} />
            )}
            {!image && (
              <StatsReadout stats={getFrameStats} scene={getScene} />
            )}
            {other && (
              <button type="button" onClick={() => setCompare(undefined)} className="absolute top-3 right-3 flex h-8 items-center gap-1.5 rounded-md border border-accent bg-bg/90 px-2.5 text-label shadow-sm backdrop-blur">
                <X className="size-3.5" />End compare
              </button>
            )}
            {landed && <NewVersion ver={landed} onShow={() => setV(landed.v)} onClose={() => setSeen(landed.hash)} />}
            {note && <div role="status" className="absolute bottom-3 left-3 max-w-md rounded-md border border-border bg-bg px-3 py-2 text-label shadow-md">{note}</div>}
          </div>
        </ResizablePanel>
        {inspectOpen && !sheet && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel id="viewer-inspect" defaultSize="290px" minSize="240px" maxSize="420px" groupResizeBehavior="preserve-pixel-size" className="flex flex-col">
              {inspectPanel}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      <RailSheet open={sheet && inspectOpen} onClose={() => setInspectOpen(false)} side="right" label="Inspect">
        {inspectPanel}
      </RailSheet>
    </>
  );
}

/** One canvas and its ModelView. `onView` receives the view; `follow` gives the view this one's camera moves with. */
function Stage({ src, name, bytes, format = "glb", beside, robotFile, unshown, lighting, style, xray = false, backdrop = "theme", measuring = false, label, onStats, onView, follow, poster }: {
  /** Null when this machine doesn't have the version's bytes. */
  src: string | null;
  /** What the loading card calls it ("robot-spot.glb"), and its size in bytes when the server doesn't say. */
  name: string;
  bytes?: number;
  /** The asset's format ("stl"): how its bytes are read, and for an FBX or USD, that the server sends a GLB of them. */
  format?: string;
  /** An OBJ's folder in the project's files, for its MTL files. */
  beside?: string;
  /** A robot's file in the project's files: it's drawn from there, as its thumbnail is, since its meshes are the files beside it. */
  robotFile?: string;
  /** Why this version can't be shown (a robot's older version): said in place of the model, and nothing is loaded. */
  unshown?: string;
  /** How it's lit: the model's own lighting or the default, as its pictures are. */
  lighting?: { lighting: Lighting; files: Record<string, { url: string; mtime: number }> };
  style: ViewStyle; xray?: boolean; backdrop?: Backdrop; measuring?: boolean; label?: ReactNode; onStats?: (s: ModelStats) => void;
  onView?: (v: ModelView) => void; follow?: () => ModelView | null;
  /** A still to show until the model has loaded. */
  poster?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ModelView>(null);
  const [load, setLoad] = useState<LoadPhase>({ phase: "fetching", progress: { loaded: 0, total: bytes || undefined } });
  const loaded = load.phase === "ready";
  // Try again: a new attempt loads it afresh
  const [attempt, setAttempt] = useState(0);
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
    if (!src || unshown) return () => v.dispose();
    const abort = new AbortController();
    v.load(robotFile ?? shownSrc(src, format), {
      signal: abort.signal,
      robot: !!robotFile,
      // an FBX or USD's GLB is made on the server, so its size isn't the version's
      bytes: CONVERTED_FORMATS.has(format) ? undefined : bytes,
      format: formatOf(format),
      beside,
      onProgress: (progress) => setLoad({ phase: "fetching", progress }),
      onPreparing: () => setLoad({ phase: "preparing" }),
    }).then(
      // an FBX or USD's file is the version's, not the GLB it was shown by
      (s) => { setLoad({ phase: "ready" }); statsCb.current?.(CONVERTED_FORMATS.has(format) && bytes ? { ...s, bytes } : s); },
      (e: Error) => { if (!abort.signal.aborted) setLoad({ phase: "failed", reason: `Couldn't load it: ${e instanceof LoadError ? e.message : `something went wrong (${e.message})`}.` }); },
    );
    (window as unknown as { __viewer?: ModelView }).__viewer = v;
    return () => { abort.abort(); v.dispose(); };
    // `bytes` only fills in a size the server doesn't give: it doesn't reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, onView, attempt, unshown]);
  useEffect(() => {
    if (follow) view.current?.follow(follow());
  });
  useEffect(() => {
    if (lighting) view.current?.setLighting(lighting.lighting, lighting.files);
  }, [lighting, loaded]);
  useEffect(() => view.current?.setStyle(style), [style, loaded]);
  useEffect(() => view.current?.setXray(xray), [xray, loaded]);
  useEffect(() => view.current?.refreshColors(), [backdrop]);
  useEffect(() => view.current?.setMeasuring(measuring), [measuring]);

  return (
    <div {...backdropProps(backdrop)} className={cn("relative min-w-0 flex-1 bg-viewport-bg", backdropProps(backdrop).className)}>
      <canvas ref={canvas} className="size-full" data-viewer-canvas />
      {poster && !loaded && <img src={poster} alt="" data-viewer-poster className={cn("pointer-events-none absolute inset-0 size-full object-contain p-6", load.phase === "failed" && "opacity-40 grayscale")} />}
      {src && !unshown && !noGl && !loaded && (
        <div className="pointer-events-none absolute inset-x-0 bottom-12 flex justify-center">
          <LoadingCard name={name} state={load} onRetry={() => { setLoad({ phase: "fetching", progress: { loaded: 0, total: bytes || undefined } }); setAttempt((n) => n + 1); }} />
        </div>
      )}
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
      {noGl && <p role="alert" className="absolute inset-x-0 bottom-4 px-4 text-center text-label text-muted-foreground">This browser can&apos;t show 3D. Turn on WebGL, or use another browser.</p>}
      {!src && <p className="absolute inset-x-0 top-1/2 text-center text-label text-muted-foreground">This version's bytes aren't on this machine.</p>}
      {src && unshown && <p data-viewer-unshown className="absolute inset-x-0 top-1/2 mx-auto max-w-sm px-6 text-center text-label text-muted-foreground">{unshown}</p>}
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
      {error && <p role="alert" className="absolute inset-x-0 top-1/2 text-center text-label text-red">{kind === "video" ? "This browser can't play this video." : "Couldn't load it."}</p>}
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
/** A version that landed while the asset was open: "v5 by @design", and Show. */
function NewVersion({ ver, onShow, onClose }: { ver: Version; onShow: () => void; onClose: () => void }) {
  return (
    <div role="status" className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-md border border-accent bg-bg/95 py-1 pr-1 pl-3 text-label shadow-md backdrop-blur">
      <span>
        v{ver.v} by {ver.agent ? `@${ver.by}` : "you"}
      </span>
      <button type="button" onClick={onShow} className="h-7 rounded bg-accent px-2.5 font-medium text-accent-foreground hover:opacity-90">
        Show
      </button>
      <button type="button" onClick={onClose} aria-label="Close" className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-text">
        <X className="size-3.5" />
      </button>
    </div>
  );
}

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
            <VersionRow key={ver.v} v={ver.v} agent={ver.agent} who={ver.agent ? `@${ver.by}` : "you"} at={ver.at} note={ver.note}
              current={isMain} marked={isOther} rail={i < list.length - 1}
              onSelect={() => (compare !== undefined && !isMain ? setCompare(ver.v) : setV(ver.v))}
              tag={isOther ? <VersionTag>left</VersionTag> : isMain && compare !== undefined ? <VersionTag>right</VersionTag> : undefined}
              meta={
                <>
                  <span className="font-mono">{ver.hash.slice(0, 7)}</span>
                  {ver.bytes > 0 && <span className="tabular-nums">{bytes(ver.bytes)}</span>}
                  {!ver.src && <span className="text-yellow">not on this machine</span>}
                  {!isMain && !isOther && (
                    <button type="button" onClick={(e) => { e.stopPropagation(); setCompare(ver.v); }}
                      className="ml-auto hidden items-center gap-1 rounded px-1 text-muted-foreground group-hover:flex hover:text-text">
                      <Columns2 className="size-3" />Compare
                    </button>
                  )}
                </>
              } />
          );
        })}
      </ol>
    </div>
  );
}

// ---------- animation ----------

const secs = (s: number) => `${s.toFixed(2)} s`;

function AnimationSection({ a }: { a: NonNullable<ModelStats["animation"]> }) {
  return (
    <Section title={`Animation · ${a.clips.length} clip${a.clips.length === 1 ? "" : "s"}`}>
      {a.clips.map((c) => <Row key={c.name} k={c.name}>{secs(c.duration)}</Row>)}
      <Row k="Animated nodes">{a.nodes}</Row>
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
    [stats.hasUVs, "UVs", stats.hasUVs ? "on every mesh" : "missing on some"],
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
  useKeyAction("camera.turn", () => {}, { enabled: model });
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
