// The studio: one scene, and no modes. A shot can be opened (?shot=push-in):
// its timeline takes the log's place, and the viewport shows the scene as the
// shot has it at the playhead, through the shot's camera (studio/shots.tsx).
// It takes the whole workspace and nests its own panels in it, as Mycelium's
// room page nests its main and inspector panels:
//
//   outliner | centre (viewport over log) | properties
//
// Each side panel and the log is shown or hidden from its dock toggle in the
// status bar. A hidden side panel folds to its icon (lib/side-columns.tsx):
// the outliner's on a strip at the studio's left, Properties and History on
// the window's right-hand strip, with the threads (Julia, 0b3308fa). Under
// 900 px of workspace they hide themselves, and open as sheets over the
// viewport, so it keeps its width.
//
// The scene is live: useScene holds what the server last pushed, and every
// panel draws from it. Selection is a key ("objects.net", "lights.key",
// "camera") shared by the viewport, the outliner and properties.
//
// Its versions are in History, beside Properties (studio/history.tsx). An older
// one opens with ?v=6: every panel draws it instead, nothing writes, and a bar
// over the viewport offers Restore to here.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { refOf } from "@/lib/context-line";
import { useProvideScreenContext, type ScreenContext } from "@/lib/room-context";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { fromParam, parseFrom, readReceipt, sceneName, studioPathOf } from "@/lib/receipt";
import { History, ListTree, ScrollText, SlidersHorizontal, X } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { DockToggle } from "@/components/app-shell";
import { useDocumentTitle } from "@/components/brand";
import { EmptyNote } from "@/components/empty-state";
import { RailSheet } from "@/components/rail-sheet";
import { HideColumnButton, RailStrip } from "@/components/rail-strip";
import { useSideColumn } from "@/lib/side-columns";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { FileCrumb } from "@/components/file-crumb";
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
import { OldVersionBar, SceneHistory, useSceneVersions } from "@/studio/history";
import { fetchSceneAt, restoreScene } from "@/lib/api";
import type { ScenePush } from "@/scene/live";
import { Viewport } from "@/studio/viewport";
import { FeedBar } from "@/studio/feed-bar";
import { useFeed, type FeedState } from "@/studio/use-feed";
import { handleEdit } from "@/studio/handles";
import { useKeyAction, useKeyScope } from "@/components/keymap-provider";
import { renderShot } from "@/lib/api";
import { ShotCameraBar, ShotDock, ShotsSection, keyedEdit, newShot, newShotName, renamedShots, shotCamera, shownAt, useShotClock, viewKeyed, type ShotClock } from "@/studio/shots";
import type { Path } from "@/scene/paths.ts";
import type { Scene } from "@/scene/types.ts";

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

/** A PNG among what's being dragged: the studio takes it (a render's picture opens from its camera). */
function pngIn(t: DataTransfer): boolean {
  return [...t.items].some((i) => i.kind === "file" && i.type === "image/png");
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
  // Going narrow (or arriving narrow), the side panels hide rather than open as sheets over the
  // viewport; widening leaves them hidden, as Mycelium's rails (lib/side-columns.tsx).
  const [wasNarrow, setWasNarrow] = useState(false);
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow);
    if (narrow && (docks.outliner || docks.properties)) setDocks((d) => ({ ...d, outliner: false, properties: false }));
  }

  const current = useScene(project, scene);
  const [search, setSearch] = useSearchParams();
  // Each push may be a new version: History reads them again.
  const history = useSceneVersions(project, scene, current.push?.version);
  const newest = history.versions?.at(-1)?.v;
  // An older version (?v=6), while it's older than the newest; the newest is the live scene.
  const askedV = Number(search.get("v"));
  const openV = Number.isInteger(askedV) && askedV >= 1 && (newest === undefined || askedV < newest) ? askedV : undefined;
  const old = useSceneAt(project, scene, openV);
  const setParam = useCallback(
    (key: "shot" | "v" | "from", value: string | undefined) =>
      setSearch((s) => {
        const next = new URLSearchParams(s);
        if (value === undefined) next.delete(key);
        else next.set(key, value);
        return next;
      }, { replace: true }),
    [setSearch],
  );
  const openVersion = useCallback((v: number | undefined) => setParam("v", v === undefined ? undefined : String(v)), [setParam]);
  // An older version draws everywhere the scene does, and nothing writes to it.
  const live: SceneState = useMemo(() => (openV === undefined ? current : readOnly(current, old)), [openV, current, old]);
  const readonly = openV !== undefined;
  const [restoring, setRestoring] = useState<{ v: number; error?: string }>();
  // said once by a write, a set's or a restore's: a JSON scene's first change made it USD
  const [restoredNote, setRestoredNote] = useState<string>();
  const [hiddenNote, setHiddenNote] = useState<string>();
  const converted = current.converted ?? restoredNote;
  const restore = useCallback(() => {
    if (openV === undefined) return;
    setRestoring({ v: openV });
    restoreScene(project, scene, openV).then(
      ({ note }) => {
        if (note) setRestoredNote(note);
        setRestoring(undefined);
        openVersion(undefined);
      },
      (e: unknown) => setRestoring({ v: openV, error: e instanceof Error ? e.message : String(e) }),
    );
  }, [project, scene, openV, openVersion]);
  // [ and ] step through the versions, as in the viewer; past the newest is the live scene
  useKeyAction("version.prev", () => newest && openVersion(Math.max(1, (openV ?? newest) - 1)), { enabled: !!newest && (openV ?? newest) > 1 });
  useKeyAction("version.next", () => newest && openVersion(openV && openV + 1 < newest ? openV + 1 : undefined), { enabled: openV !== undefined });
  const [side, setSide] = useState<"properties" | "history">("properties");
  // The side panels, each folding to its icon: History is Properties' other tab, so its icon
  // shows the panel on that tab, and is lit only while that's the tab shown. Either way the
  // panel is open, so the right-hand strip, the folded state, isn't there (lead, dec094c3).
  const showSide = (tab: "properties" | "history") => (open: boolean) => {
    if (open) {
      setSide(tab);
      setDocks((d) => ({ ...d, properties: true }));
    } else if (side === tab) setDocks((d) => ({ ...d, properties: false }));
  };
  useSideColumn({ id: "outliner", side: "left", label: "Outliner", icon: ListTree, open: docks.outliner, setOpen: (open) => setDocks((d) => ({ ...d, outliner: open })) });
  useSideColumn({ id: "properties", side: "right", label: "Properties", icon: SlidersHorizontal, open: docks.properties, lit: docks.properties && side === "properties", setOpen: showSide("properties"), order: 0 });
  useSideColumn({ id: "history", side: "right", label: "History", icon: History, open: docks.properties, lit: docks.properties && side === "history", setOpen: showSide("history"), order: 1 });
  const feed = useFeed(project, scene, live.data?.units);
  // A shot is open when the path names one the scene has (?shot=push-in).
  const asked = search.get("shot") ?? undefined;
  const shotName = asked && live.data && Object.hasOwn(live.data.shots, asked) ? asked : undefined;
  const shot = shotName ? live.data!.shots[shotName] : undefined;
  const openShot = useCallback((name: string | undefined) => setParam("shot", name), [setParam]);
  const clock = useShotClock(shotName, shot);
  // The scene as the shot has it at the playhead: what the viewport draws.
  const shown = useMemo(() => (live.data ? shownAt(live.data, shotName, clock.t) : undefined), [live.data, shotName, clock.t]);
  const driven = shown && shotName ? shotCamera(shown) : null;
  // A dropped picture's camera (?from=…, by its receipt) holds the view until the camera is moved by hand.
  const fromRaw = search.get("from");
  const fromView = useMemo(() => parseFrom(fromRaw), [fromRaw]);
  const navigate = useNavigate();
  const [dropNote, setDropNote] = useState<string>();
  const onDrop = useCallback(
    async (file: File) => {
      const r = readReceipt(await file.arrayBuffer());
      if (!r) return setDropNote(`${file.name} carries no receipt: Geumul didn't render it, or rendered it before pictures carried one`);
      const to = studioPathOf(r);
      if (!to) return setDropNote(`${file.name} is a picture of a model, not of a scene; open the model from the library`);
      setDropNote(undefined);
      if (r.project === project && sceneName(r.file) === scene) {
        openShot(undefined);
        if (r.camera) setParam("from", fromParam(r.camera));
      } else navigate(to);
    },
    [project, scene, navigate, setParam, openShot],
  );
  // Orbiting by hand leaves the shot's camera, until Back to shot camera or Key this view.
  const [freeIn, setFreeIn] = useState<string>();
  const free = !!shotName && freeIn === shotName;
  const [selected, setSelected] = useState<SelectKey>();
  useKeyScope("studio");
  // Esc lets go of what's picked in the scene
  useKeyAction("selection.clear", () => setSelected(undefined), { enabled: selected !== undefined });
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
  useKeyAction("view.hide", () => live.data && shownSelection && setLookHidden(toggleHidden(live.data, lookHidden, shownSelection)), { enabled: hideable });
  // what a message from the thread panel is about: this scene, what's selected, and the camera where it last stopped
  const camera = useRef<{ position: number[]; target: number[]; fov: number }>(undefined);
  // (with a shot open: which, the playhead, and the shot's camera unless the view's been moved)
  const held = free ? null : driven;
  const screen = useCallback((): ScreenContext => {
    const seen = held ? { position: held.position, target: held.target ?? camera.current?.target ?? [0, 0, 0], fov: held.fov } : camera.current;
    return {
      token: openV === undefined ? refOf(project, { scene }) : `${refOf(project, { scene })}@v${openV}`,
      label: scene,
      ...(seen ? { camera: seen } : {}),
      ...(shownSelection ? { selection: [shownSelection] } : {}),
      ...(shotName ? { shot: { name: shotName, time: Math.round(clock.t * 1000) / 1000 } } : {}),
    };
  }, [project, scene, openV, shownSelection, held, shotName, clock.t]);
  useProvideScreenContext(screen);
  const { preview, commit, remove } = live;
  const units = live.data?.units ?? "m";
  // With a shot open, an edit to a field the shot keys sets its key at the playhead.
  const write = useCallback(
    (p: Path, v: unknown) => {
      const k = shot && shotName && shown ? keyedEdit(shot, shown, units, p, v, clock.t) : null;
      void (k ? commit(["shots", shotName!, "tracks", k.track], k.keys) : commit(p, v));
    },
    [shot, shotName, shown, units, clock.t, commit],
  );
  const io = useMemo(() => ({ preview, commit: write }), [preview, write]);
  const onTrack = useCallback(
    (track: string, keys: unknown[] | null) => {
      if (!shotName) return;
      const path: Path = ["shots", shotName, "tracks", track];
      void (keys ? commit(path, keys) : remove(path));
    },
    [shotName, commit, remove],
  );
  const onDuration = useCallback((seconds: number) => shotName && void commit(["shots", shotName, "duration"], seconds), [shotName, commit]);
  const onNewShot = useCallback(() => {
    if (!live.data) return;
    const name = newShotName(live.data.shots);
    void commit(["shots", name], newShot()).then(() => openShot(name));
  }, [live.data, commit, openShot]);
  const rawShots = (live.push?.raw as { shots?: Record<string, { tracks?: Record<string, unknown> }> } | undefined)?.shots;
  // a rename is the whole section, in one change, so the shot keeps its place in the file
  const onRenameShot = useCallback(
    (old: string, name: string) => {
      if (!rawShots) return;
      void commit(["shots"], renamedShots(rawShots, old, name)).then(() => shotName === old && openShot(name));
    },
    [rawShots, commit, shotName, openShot],
  );
  const onDeleteShot = useCallback(
    (name: string) => {
      if (shotName === name) openShot(undefined);
      void remove(["shots", name]);
    },
    [shotName, openShot, remove],
  );
  const onMarkers = useCallback((markers: unknown[]) => shotName && void commit(["shots", shotName, "markers"], markers), [shotName, commit]);
  // the view where it is, keyed at the playhead; the shot's camera takes it from there
  const onKeyView = useCallback(() => {
    const view = camera.current;
    if (!shotName || !view) return;
    void commit(["shots", shotName, "tracks"], viewKeyed(rawShots?.[shotName]?.tracks, view, units, clock.t));
    setFreeIn(undefined);
  }, [shotName, commit, rawShots, units, clock.t]);

  // `/` filters the outliner
  const filterRef = useRef<HTMLInputElement>(null);
  useKeyAction("search.focus", () => filterRef.current?.focus());

  if (live.missing) return <NotFoundPage />;

  const outliner = (
    <Panel title="Outliner" action={<HideColumnButton side="left" label="Outliner" onClick={() => toggle("outliner")} />}>
      {live.data ? <OutlinerList data={live.data} selected={shownSelection} onSelect={setSelected} hidden={lookHidden} onHidden={setLookHidden} filterRef={filterRef} /> : <EmptyNote>Loading the scene…</EmptyNote>}
      {live.data && <ShotsSection shots={live.data.shots} open={shotName} onOpen={openShot} {...(readonly ? {} : { onNew: onNewShot, onRename: onRenameShot, onDelete: onDeleteShot })} />}
    </Panel>
  );
  const properties = (
    <section aria-label={side === "history" ? "History" : "Properties"} className="flex min-h-0 flex-1 flex-col bg-bg">
      <header role="tablist" className="flex h-8 flex-shrink-0 items-stretch gap-3 border-b border-border bg-surface px-3 text-label">
        {(["properties", "history"] as const).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={side === id} onClick={() => setSide(id)}
            className={cn("-mb-px flex items-center gap-1.5 border-b-2", side === id ? "border-accent text-text" : "border-transparent text-muted-foreground hover:text-text")}>
            {id === "properties" ? "Properties" : <>History{newest !== undefined && <span className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{newest}</span>}</>}
          </button>
        ))}
        <span className="-mr-2 ml-auto flex items-center">
          <HideColumnButton side="right" label={side === "history" ? "History" : "Properties"} onClick={() => toggle("properties")} />
        </span>
      </header>
      {converted && converted !== hiddenNote && (
        <p role="status" className="mx-3 mt-2 flex items-start gap-2 rounded-md border border-border px-2 py-1 text-micro text-muted-foreground">
          <span className="min-w-0 flex-1 break-words">{converted}</span>
          <button type="button" aria-label="Hide" onClick={() => setHiddenNote(converted)} className="flex size-4 flex-shrink-0 items-center justify-center rounded text-faint hover:bg-hairline hover:text-text">
            <X className="size-3" />
          </button>
        </p>
      )}
      {side === "history" ? (
        <SceneHistory versions={history.versions} error={history.error} open={openV} onOpen={openVersion} />
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto">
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
        // an older version's fields show its values, and none can be changed
        <fieldset disabled={readonly} className="contents">
          <PropertiesFor data={shown ?? live.data} raw={live.push?.raw} selected={shownSelection} io={io} robots={robots} />
        </fieldset>
      ) : (
        <div className="px-3 py-2">
          <EmptyNote>{readonly && old.error ? old.error : "Loading the scene…"}</EmptyNote>
        </div>
      )}
      </div>
      )}
    </section>
  );
  const dock = shot && shotName && shown ? (
    <ShotDock name={shotName} shot={shot} clock={clock} shown={shown} units={units} selected={shownSelection}
      onTrack={onTrack} onDuration={onDuration} onMarkers={onMarkers} onClose={() => openShot(undefined)}
      onRender={(draft, heard) => renderShot(project, scene, shotName, draft, heard).then((made) => ({ ...made, to: `/view/${encodeURIComponent(project)}?asset=${encodeURIComponent(made.id)}` }))} />
  ) : undefined;
  const cameraBar = openV !== undefined && newest !== undefined ? (
    <OldVersionBar v={openV} count={newest} restoring={restoring?.v === openV && !restoring.error} error={restoring?.v === openV ? restoring.error : undefined}
      onRestore={restore} onNewest={() => openVersion(undefined)} />
  ) : shotName ? (
    <ShotCameraBar name={shotName} free={free} hasCamera={!!driven} onKeyView={onKeyView} onBack={() => setFreeIn(undefined)} />
  ) : undefined;
  const centre = (
    <Centre log={docks.log} readonly={readonly} live={live} shown={shown} write={write} feed={feed} cameraRef={camera} selected={shownSelection} onSelect={setSelected} lookHidden={lookHidden}
      onRobots={(r) => setRobotsIn({ scene, robots: r })} dock={dock} cameraBar={cameraBar} drive={free ? null : (driven ?? (shotName ? null : fromView))} onLeaveDrive={() => (shotName ? setFreeIn(shotName) : setParam("from", undefined))} clock={shotName ? clock : undefined} />
  );

  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>
          <span className="truncate text-muted-foreground">{project}</span>
          <span aria-hidden className="text-faint">
            ›
          </span>
          <FileCrumb name={scene} project={project} rel={live.push?.file} />
        </Crumb>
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
        </span>
      </ShellSlot>

      <div
        ref={box}
        className="relative flex min-h-0 flex-1"
        onDragOver={(e) => {
          if (pngIn(e.dataTransfer)) e.preventDefault();
        }}
        onDrop={(e) => {
          const file = [...e.dataTransfer.files].find((f) => f.type === "image/png" || f.name.toLowerCase().endsWith(".png"));
          if (!file) return;
          e.preventDefault();
          void onDrop(file);
        }}
      >
        {dropNote && (
          <p role="status" className="absolute top-3 left-1/2 z-10 flex max-w-md -translate-x-1/2 items-start gap-2 rounded-md border border-border bg-background px-2 py-1 text-micro text-muted-foreground shadow-sm">
            <span className="min-w-0 flex-1 break-words">{dropNote}</span>
            <button type="button" aria-label="Hide" onClick={() => setDropNote(undefined)} className="flex size-4 flex-shrink-0 items-center justify-center rounded text-faint hover:bg-hairline hover:text-text">
              <X className="size-3" />
            </button>
          </p>
        )}
        {!docks.outliner || narrow ? (
          <RailStrip side="left" label="Outliner" items={[{ id: "outliner", label: "Outliner", icon: ListTree, open: docks.outliner, onClick: () => toggle("outliner") }]} onShowAll={() => setDocks((d) => ({ ...d, outliner: true }))} />
        ) : null}
        {narrow ? (
          <>
            {centre}
            <RailSheet open={docks.outliner} onClose={() => toggle("outliner")} side="left" label="Outliner" strips={2}>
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

/** The viewport area over the log; with a shot open, over the shot's timeline. */
function Centre({
  log,
  readonly,
  live,
  shown,
  write,
  feed,
  cameraRef,
  selected,
  onSelect,
  lookHidden,
  onRobots,
  dock,
  cameraBar,
  drive,
  onLeaveDrive,
  clock,
}: {
  log: boolean;
  /** An older version: drawn, never written. */
  readonly: boolean;
  live: SceneState;
  /** The scene to draw: with a shot open, as the shot has it at the playhead. */
  shown?: Scene;
  /** Writes a value as the studio does (a key, when a shot keys that field). */
  write: (path: Path, value: unknown) => void;
  feed: FeedState;
  /** Kept up to date with the camera, where it last stopped. */
  cameraRef: { current: { position: number[]; target: number[]; fov: number } | undefined };
  selected?: SelectKey;
  onSelect: (key: SelectKey | undefined) => void;
  lookHidden: ReadonlySet<string>;
  /** Each robot's joints, as the viewport reports them. */
  onRobots: (robots: Record<string, JointDef[]>) => void;
  /** An open shot's timeline: it takes the log's place. */
  dock?: ReactNode;
  /** Over the viewport while a shot is open. */
  cameraBar?: ReactNode;
  drive: ReturnType<typeof shotCamera>;
  onLeaveDrive: () => void;
  clock?: ShotClock;
}) {
  const { defaultLayout, onLayoutChange, onLayoutChanged } = useDefaultLayout({
    id: STUDIO_CENTRE_GROUP_ID,
    storage: layoutStorage,
    panelIds: CENTRE_PANEL_IDS,
  });
  const below = dock ?? (log ? <Panel title="Log"><LogList entries={live.log} /></Panel> : null);
  return (
    <ResizablePanelGroup
      orientation="vertical"
      className="min-h-0 flex-1"
      defaultLayout={defaultLayout}
      onLayoutChange={below && !dock ? onLayoutChange : undefined}
      onLayoutChanged={below && !dock ? onLayoutChanged : undefined}
    >
      <ResizablePanel id={PANEL_VIEWPORT} minSize={VIEWPORT_PANEL.min} className="flex min-h-0 flex-col">
        <div className="relative min-h-0 flex-1">
          <SceneErrors errors={live.push?.errors ?? []} kept={!!live.push?.data} />
          {cameraBar}
          <Viewport data={shown ?? live.data} files={live.push?.files} pose={clock?.playing ? null : feed.pose} selected={selected} onSelect={onSelect} lookHidden={lookHidden}
            drive={drive} onLeaveDrive={onLeaveDrive}
            onTransform={readonly ? undefined : (name, tool, now, before) => {
              const e = live.data && handleEdit(live.push?.raw, live.data.units, name, tool, now, before);
              if (e) write(e.path, e.value);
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
      {below && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel
            id={dock ? "shot-dock" : PANEL_LOG}
            defaultSize={dock ? "34%" : LOG_PANEL.default}
            minSize={dock ? "120px" : LOG_PANEL.min}
            maxSize={dock ? undefined : LOG_PANEL.max}
            groupResizeBehavior="preserve-pixel-size"
            className="flex flex-col"
          >
            {below}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}

/** A studio panel: Mycelium's panel header, then its body. */
function Panel({ title, children, flush, action }: { title: string; children: ReactNode; flush?: boolean; action?: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col bg-bg">
      <header className={cn("flex h-8 flex-shrink-0 items-center border-b border-border bg-surface text-label text-muted-foreground", action ? "pr-1 pl-3" : "px-3")}>
        {title}
        {action && <span className="ml-auto">{action}</span>}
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

/** The scene as it was after version `v`, read once a version is asked for. */
function useSceneAt(project: string, scene: string, v: number | undefined): { push?: ScenePush; error?: string } {
  const [got, setGot] = useState<{ key: string; push?: ScenePush; error?: string }>();
  const key = `${project}/${scene}@${v}`;
  useEffect(() => {
    if (v === undefined) return;
    let live = true;
    fetchSceneAt(project, scene, v).then(
      (push) => live && setGot({ key, push }),
      (e: unknown) => live && setGot({ key, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [project, scene, v, key]);
  return got?.key === key ? got : {};
}

const nothing = async () => {};

/** The scene state, drawing an older version: its data, and writes that do nothing. */
function readOnly(current: SceneState, old: { push?: ScenePush }): SceneState {
  return {
    ...current,
    push: old.push,
    data: old.push?.data,
    writeError: undefined,
    undoNote: undefined,
    preview: () => {},
    commit: nothing,
    remove: nothing,
    undo: () => {},
    redo: () => {},
    canUndo: false,
    canRedo: false,
  };
}
