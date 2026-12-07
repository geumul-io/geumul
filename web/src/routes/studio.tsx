// The studio: one scene, and no modes. A scene with shots can open one
// (?shot=01): its preview takes the viewport and a time dock takes
// the log's place. That part is a prototype on mock data (src/motion). It takes the whole
// workspace and nests its own panels in it, as Mycelium's room page nests its
// main and inspector panels:
//
//   outliner | centre (viewport over log) | properties
//
// Each side panel and the log is shown or hidden from its dock toggle in the
// status bar. Under 900 px of workspace the outliner and properties become
// sheets, so the viewport keeps its width.
//
// The scene is live: useScene holds what the server last pushed, and every
// panel draws from it. Selection is a key ("objects.net", "lights.key",
// "camera") shared by the viewport, the outliner and properties.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { refOf } from "@/lib/context-line";
import { useProvideScreenContext, type ScreenContext } from "@/lib/room-context";
import { useParams, useSearchParams } from "react-router";
import { Clapperboard, ListTree, ScrollText, SlidersHorizontal } from "lucide-react";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { DockToggle } from "@/components/app-shell";
import { useDocumentTitle } from "@/components/brand";
import { EmptyNote } from "@/components/empty-state";
import { RailSheet } from "@/components/rail-sheet";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import {
  CENTRE_PANEL,
  LOG_PANEL,
  OUTLINER_PANEL,
  PANEL_CENTRE,
  PANEL_LOG,
  PANEL_OUTLINER,
  PANEL_PROPERTIES,
  PANEL_VIEWPORT,
  PROPERTIES_PANEL,
  STUDIO_CENTRE_GROUP_ID,
  STUDIO_GROUP_ID,
  STUDIO_SHEET_WIDTH,
  VIEWPORT_PANEL,
  layoutStorage,
} from "@/lib/panel-layout";
import { useStoredState } from "@/lib/stored-state";
import { cn } from "@/lib/utils";
import { groupExists, isGroupKey, objectsOf, stillHidden, toggleHidden } from "@/studio/groups";
import { NotFoundPage } from "@/routes/not-found";
import { NewModelVersion } from "@/studio/new-version";
import { LogList, OutlinerList, PropertiesFor, SceneErrors } from "@/studio/panels";
import type { JointDef } from "@/studio/joints";
import type { SelectKey } from "@/studio/scene-view";
import { useScene, type SceneState } from "@/studio/use-scene";
import { Viewport } from "@/studio/viewport";
import { FeedBar } from "@/studio/feed-bar";
import { useFeed, type FeedState } from "@/studio/use-feed";
import { handleEdit } from "@/studio/handles";
import { useKeyAction, useKeyScope } from "@/components/keymap-provider";
import { COMPACT_DOCK, EmptyShotDock, ShotDock, ShotPreview, ShotsSection, TrackProperties, hasShots, useShot, type Shot } from "@/motion/motion-studio";

const STUDIO_PANEL_IDS = [PANEL_OUTLINER, PANEL_CENTRE, PANEL_PROPERTIES];
const CENTRE_PANEL_IDS = [PANEL_VIEWPORT, PANEL_LOG];

interface Docks {
  outliner: boolean;
  properties: boolean;
  log: boolean;
}

const NO_HIDDEN: ReadonlySet<string> = new Set();
const NO_ROBOTS: Record<string, JointDef[]> = {};

/** A field that types text, whose own undo ⌘Z is (not a checkbox, a slider or a colour). */
function typesText(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)) return true;
  return el instanceof HTMLInputElement && ["text", "number", "search", "email", "url", "tel", "password", ""].includes(el.type);
}

export function StudioPage() {
  const { project = "", scene = "" } = useParams();
  return <Studio project={project} scene={scene} />;
}

function Studio({ project, scene }: { project: string; scene: string }) {
  const [docks, setDocks] = useStoredState<Docks>("geumul:studio-docks", { outliner: true, properties: true, log: true });
  const toggle = (dock: keyof Docks) => setDocks((d) => ({ ...d, [dock]: !d[dock] }));
  useDocumentTitle(scene);

  // The studio measures its own width, not the window's: the rail beside it
  // can take a lot of the window.
  const box = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < STUDIO_SHEET_WIDTH));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const live = useScene(project, scene);
  const feed = useFeed(project, scene, live.data?.units);
  // A shot is open when the path says so (?shot=01), in Edit, on a scene that has shots.
  const [search, setSearch] = useSearchParams();
  const shotOpen = hasShots(scene) && search.get("shot") === "01";
  // A scene without shots can still start one: Animate opens an empty dock.
  const animating = !hasShots(scene) && search.get("shot") === "new";
  const openShot = (open: boolean) => setSearch(open ? { shot: "01" } : {}, { replace: true });
  const animate = (open: boolean) => setSearch(open ? { shot: "new" } : {}, { replace: true });
  const shot = useShot(shotOpen);
  const [selected, setSelected] = useState<SelectKey>();
  useKeyScope("studio");
  // Esc lets go of what's picked in the scene (an open shot's Esc is its track's)
  useKeyAction("selection.clear", () => setSelected(undefined), { enabled: selected !== undefined && !shotOpen });
  // A selection whose thing is gone (renamed or removed in the file) clears.
  const shownSelection = selected && live.data && (selected === "camera" || exists(live.data, selected)) ? selected : undefined;
  // What the outliner's eyes hide, in this scene: for looking only, never saved in the file.
  // each loaded robot's joints, as the viewport reports them: for this scene only
  const [robotsIn, setRobotsIn] = useState<{ scene: string; robots: Record<string, JointDef[]> }>({ scene, robots: {} });
  const robots = robotsIn.scene === scene ? robotsIn.robots : NO_ROBOTS;
  const [hiddenIn, setHiddenIn] = useState<{ scene: string; names: ReadonlySet<string> }>({ scene, names: NO_HIDDEN });
  const lookHidden = useMemo(
    () => (hiddenIn.scene === scene && live.data ? stillHidden(live.data, hiddenIn.names) : NO_HIDDEN),
    [hiddenIn, scene, live.data],
  );
  const setLookHidden = useCallback((names: ReadonlySet<string>) => setHiddenIn({ scene, names }), [scene]);
  // ⌘Z / ⇧⌘Z: the file's values, step by step. In a text field they're the field's own.
  useKeyAction("edit.undo", () => (typesText(document.activeElement) ? false : live.undo()), { enabled: live.canUndo });
  useKeyAction("edit.redo", () => (typesText(document.activeElement) ? false : live.redo()), { enabled: live.canRedo });
  // H hides the selection from view; on a hidden one, it shows it again.
  const hideable = !!(shownSelection && live.data && objectsOf(live.data, shownSelection).length);
  useKeyAction("view.hide", () => live.data && shownSelection && setLookHidden(toggleHidden(live.data, lookHidden, shownSelection)), { enabled: hideable && !shotOpen });
  // what a message from the thread panel is about: this scene, what's selected, and the camera where it last stopped
  const camera = useRef<{ position: number[]; target: number[]; fov: number }>(undefined);
  const screen = useCallback(
    (): ScreenContext => ({
      token: refOf(project, { scene }),
      label: scene,
      ...(camera.current ? { camera: camera.current } : {}),
      ...(shownSelection ? { selection: [shownSelection] } : {}),
    }),
    [project, scene, shownSelection],
  );
  useProvideScreenContext(screen);
  const { preview, commit } = live;
  const io = useMemo(() => ({ preview, commit: (p: (string | number)[], v: unknown) => void commit(p, v) }), [preview, commit]);

  // `/` filters the outliner
  const filterRef = useRef<HTMLInputElement>(null);
  useKeyAction("search.focus", () => filterRef.current?.focus());

  if (live.missing) return <NotFoundPage />;

  const outliner = (
    <Panel title="Outliner">
      {live.data ? <OutlinerList data={live.data} selected={shownSelection} onSelect={setSelected} hidden={lookHidden} onHidden={setLookHidden} filterRef={filterRef} /> : <EmptyNote>Loading the scene…</EmptyNote>}
      {live.data && hasShots(scene) && <ShotsSection openShot={shotOpen} onOpen={openShot} />}
    </Panel>
  );
  const properties = shotOpen && shot.track ? (
    <TrackProperties shot={shot} />
  ) : (
    <Panel title="Properties" flush>
      {live.writeError && (
        <p role="alert" className="mx-3 mt-2 rounded-md border border-red/50 px-2 py-1 font-mono text-micro whitespace-pre-wrap text-red">
          {live.writeError}
        </p>
      )}
      {live.undoNote && (
        <p role="status" className={cn("mx-3 mt-2 rounded-md px-2 py-1 text-micro", live.undoNote.startsWith("Can't") ? "border border-yellow/50 text-text" : "text-muted-foreground")}>
          {live.undoNote}
        </p>
      )}
      {live.data ? (
        <PropertiesFor data={live.data} raw={live.push?.raw} selected={shownSelection} io={io} robots={robots} />
      ) : (
        <div className="px-3 py-2">
          <EmptyNote>Loading the scene…</EmptyNote>
        </div>
      )}
    </Panel>
  );
  const centre = <Centre log={docks.log} live={live} feed={feed} cameraRef={camera} selected={shownSelection} onSelect={setSelected} lookHidden={lookHidden} onRobots={(r) => setRobotsIn({ scene, robots: r })} shot={shotOpen ? shot : undefined} animating={animating} onCloseAnimate={() => animate(false)} />;

  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>
          <span className="truncate text-muted-foreground">{project}</span>
          <span aria-hidden className="text-faint">
            ›
          </span>
          <span className="truncate font-medium">{scene}</span>
        </Crumb>
      </ShellSlot>
      <ShellSlot name="headerRight">
        {/* No mode bar: geumul has no modes. */}
        {shotOpen && (
          <span className="rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 font-mono text-micro text-yellow">shots · prototype, mock data</span>
        )}
      </ShellSlot>
      <ShellSlot name="statusLeft">
        <span>renderer —</span>
        <span>Blender —</span>
      </ShellSlot>
      <ShellSlot name="statusRight">
        <span>checks —</span>
        <span aria-hidden className="h-3 w-px bg-border" />
        <span className="flex items-center gap-0.5">
          <DockToggle label={docks.outliner ? "Hide the outliner" : "Show the outliner"} active={docks.outliner} onClick={() => toggle("outliner")}>
            <ListTree className="size-3.5" />
          </DockToggle>
          <DockToggle label={docks.properties ? "Hide properties" : "Show properties"} active={docks.properties} onClick={() => toggle("properties")}>
            <SlidersHorizontal className="size-3.5" />
          </DockToggle>
          <DockToggle label={docks.log ? "Hide the log" : "Show the log"} active={docks.log} onClick={() => toggle("log")}>
            <ScrollText className="size-3.5" />
          </DockToggle>
          {hasShots(scene) && (
            <DockToggle label={shotOpen ? "Close the shot" : "Open shot 01"} active={shotOpen} onClick={() => openShot(!shotOpen)}>
              <Clapperboard className="size-3.5" />
            </DockToggle>
          )}
          {!hasShots(scene) && (
            <button type="button" aria-pressed={animating} onClick={() => animate(!animating)}
              className={cn("ml-1 flex h-5 items-center gap-1 rounded px-1.5 text-micro transition-colors", animating ? "bg-accent-soft text-accent" : "text-muted-foreground hover:bg-hairline hover:text-text")}>
              <Clapperboard className="size-3" />Animate
            </button>
          )}
        </span>
      </ShellSlot>

      <div ref={box} className="flex min-h-0 flex-1">
        {narrow ? (
          <>
            {centre}
            <RailSheet open={docks.outliner} onClose={() => toggle("outliner")} side="left" label="Outliner">
              {outliner}
            </RailSheet>
            <RailSheet open={docks.properties} onClose={() => toggle("properties")} side="right" label="Properties">
              {properties}
            </RailSheet>
          </>
        ) : (
          <WideLayout docks={docks} outliner={outliner} properties={properties} centre={centre} />
        )}
      </div>
    </>
  );
}

function WideLayout({ docks, outliner, properties, centre }: { docks: Docks; outliner: ReactNode; properties: ReactNode; centre: ReactNode }) {
  const all = docks.outliner && docks.properties;
  const { defaultLayout, onLayoutChange, onLayoutChanged } = useDefaultLayout({
    id: STUDIO_GROUP_ID,
    storage: layoutStorage,
    panelIds: STUDIO_PANEL_IDS,
  });
  return (
    <ResizablePanelGroup
      className="min-h-0 flex-1"
      defaultLayout={defaultLayout}
      // Saved only while every panel is here, as the shell does: a layout
      // without a panel would lose that panel's remembered width.
      onLayoutChange={all ? onLayoutChange : undefined}
      onLayoutChanged={all ? onLayoutChanged : undefined}
    >
      {docks.outliner && (
        <>
          <ResizablePanel
            id={PANEL_OUTLINER}
            defaultSize={OUTLINER_PANEL.default}
            minSize={OUTLINER_PANEL.min}
            maxSize={OUTLINER_PANEL.max}
            groupResizeBehavior="preserve-pixel-size"
            className="flex flex-col"
          >
            {outliner}
          </ResizablePanel>
          <ResizableHandle withHandle />
        </>
      )}
      <ResizablePanel id={PANEL_CENTRE} minSize={CENTRE_PANEL.min} className="flex min-w-0 flex-col">
        {centre}
      </ResizablePanel>
      {docks.properties && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel
            id={PANEL_PROPERTIES}
            defaultSize={PROPERTIES_PANEL.default}
            minSize={PROPERTIES_PANEL.min}
            maxSize={PROPERTIES_PANEL.max}
            groupResizeBehavior="preserve-pixel-size"
            className="flex flex-col"
          >
            {properties}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}

/** The viewport area over the log. Pick and Review swap only the viewport area. */
function Centre({
  log,
  live,
  feed,
  cameraRef,
  selected,
  onSelect,
  lookHidden,
  onRobots,
  shot,
  animating,
  onCloseAnimate,
}: {
  log: boolean;
  live: SceneState;
  feed: FeedState;
  /** Kept up to date with the camera, where it last stopped. */
  cameraRef: { current: { position: number[]; target: number[]; fov: number } | undefined };
  selected?: SelectKey;
  onSelect: (key: SelectKey | undefined) => void;
  lookHidden: ReadonlySet<string>;
  /** Each robot's joints, as the viewport reports them. */
  onRobots: (robots: Record<string, JointDef[]>) => void;
  /** An open shot: the preview takes the viewport, and its dock takes the log's place, with the log as a tab. */
  shot?: Shot;
  /** Animate on a scene without shots: the viewport over an empty dock. */
  animating?: boolean;
  onCloseAnimate?: () => void;
}) {
  const { defaultLayout, onLayoutChange, onLayoutChanged } = useDefaultLayout({
    id: STUDIO_CENTRE_GROUP_ID,
    storage: layoutStorage,
    panelIds: CENTRE_PANEL_IDS,
  });
  if (shot) return <ShotCentre shot={shot} log={<LogList entries={live.log} />} />;
  return (
    <ResizablePanelGroup
      orientation="vertical"
      className="min-h-0 flex-1"
      defaultLayout={defaultLayout}
      onLayoutChange={log ? onLayoutChange : undefined}
      onLayoutChanged={log ? onLayoutChanged : undefined}
    >
      <ResizablePanel id={PANEL_VIEWPORT} minSize={VIEWPORT_PANEL.min} className="flex min-h-0 flex-col">
        <div className="relative min-h-0 flex-1">
          <SceneErrors errors={live.push?.errors ?? []} kept={!!live.push?.data} />
          <Viewport data={live.data} files={live.push?.files} pose={feed.pose} selected={selected} onSelect={onSelect} lookHidden={lookHidden}
            onTransform={(name, tool, now, before) => {
              const e = live.data && handleEdit(live.push?.raw, live.data.units, name, tool, now, before);
              if (e) void live.commit(e.path, e.value);
            }}
            onRobots={onRobots}
            onCamera={(c) => {
            cameraRef.current = c;
            live.reportCamera(c);
          }} />
          <NewModelVersion project={live.push?.project} data={live.data} files={live.push?.files} onSelect={onSelect} />
          <FeedBar feed={feed} />
        </div>
      </ResizablePanel>
      {animating ? (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel id="shot-empty" defaultSize="140px" minSize="100px" className="flex flex-col">
            <EmptyShotDock onClose={onCloseAnimate!} />
          </ResizablePanel>
        </>
      ) : log && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel
            id={PANEL_LOG}
            defaultSize={LOG_PANEL.default}
            minSize={LOG_PANEL.min}
            maxSize={LOG_PANEL.max}
            groupResizeBehavior="preserve-pixel-size"
            className="flex flex-col"
          >
            <Panel title="Log">
              <LogList entries={live.log} />
            </Panel>
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}

/** The centre with a shot open: the shot camera's preview over the time dock. */
function ShotCentre({ shot, log }: { shot: Shot; log: ReactNode }) {
  // With its groups closed the dock is just its rows, and the preview takes
  // the rest; opening a group or another tab gives the height back.
  const dock = usePanelRef();
  const { compact } = shot;
  useEffect(() => {
    dock.current?.resize(compact ? COMPACT_DOCK : "38%");
  }, [compact, dock]);
  return (
    <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
      <ResizablePanel id="shot-preview" minSize="30%" className="flex min-h-0">
        <ShotPreview shot={shot} />
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel id="shot-dock" panelRef={dock} defaultSize={COMPACT_DOCK} minSize="120px" className="flex min-h-0 flex-col">
        <ShotDock shot={shot} log={log} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

/** A studio panel: Mycelium's panel header, then its body. */
function Panel({ title, children, flush }: { title: string; children: ReactNode; flush?: boolean }) {
  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col bg-bg">
      <header className="flex h-8 flex-shrink-0 items-center border-b border-border bg-surface px-3 text-label text-muted-foreground">
        {title}
      </header>
      <div className={flush ? "min-h-0 flex-1 overflow-y-auto" : "min-h-0 flex-1 overflow-y-auto px-3 py-2"}>{children}</div>
    </section>
  );
}

function exists(data: NonNullable<SceneState["data"]>, key: SelectKey): boolean {
  if (isGroupKey(key)) return groupExists(data, key);
  const i = key.indexOf(".");
  const [kind, name] = [key.slice(0, i), key.slice(i + 1)];
  return kind === "objects" ? name in data.objects : kind === "lights" ? name in data.lights : false;
}
