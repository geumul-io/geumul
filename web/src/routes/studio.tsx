// The studio: one scene, in Edit, Pick or Review. It takes the whole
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

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ListTree, ScrollText, SlidersHorizontal } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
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
import { NotFoundPage } from "@/routes/not-found";
import { ModeSwitch } from "@/studio/mode-switch";
import { modeFromSegment, modePath, type Mode } from "@/studio/modes";
import { PickArea } from "@/studio/pick";
import { LogList, OutlinerList, PropertiesFor, SceneErrors } from "@/studio/panels";
import type { SelectKey } from "@/studio/scene-view";
import { useScene, type SceneState } from "@/studio/use-scene";
import { Viewport } from "@/studio/viewport";

const STUDIO_PANEL_IDS = [PANEL_OUTLINER, PANEL_CENTRE, PANEL_PROPERTIES];
const CENTRE_PANEL_IDS = [PANEL_VIEWPORT, PANEL_LOG];

interface Docks {
  outliner: boolean;
  properties: boolean;
  log: boolean;
}

export function StudioPage() {
  const { project = "", scene = "", mode: segment } = useParams();
  const mode = modeFromSegment(segment);
  if (!mode) return <NotFoundPage />;
  return <Studio project={project} scene={scene} mode={mode} />;
}

function Studio({ project, scene, mode }: { project: string; scene: string; mode: Mode }) {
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

  // Edit mode may show one variant (?variant=B, from Pick mode); her edits then land in it.
  const [search] = useSearchParams();
  const asked = mode === "edit" ? (search.get("variant") ?? undefined) : undefined;
  const live = useScene(project, scene, asked);
  const variant = asked && live.push?.data && Object.hasOwn(live.push.data.variants, asked) ? asked : undefined;
  const [selected, setSelected] = useState<SelectKey>();
  // A selection whose thing is gone (renamed or removed in the file) clears.
  const shownSelection = selected && live.data && (selected === "camera" || exists(live.data, selected)) ? selected : undefined;
  const { preview, commit } = live;
  const io = useMemo(() => ({ preview, commit: (p: (string | number)[], v: unknown) => void commit(p, v) }), [preview, commit]);

  if (live.missing) return <NotFoundPage />;

  const outliner = (
    <Panel title="Outliner">
      {live.data ? <OutlinerList data={live.data} selected={shownSelection} onSelect={setSelected} /> : <EmptyNote>Loading the scene…</EmptyNote>}
    </Panel>
  );
  const properties = (
    <Panel title="Properties" flush>
      {live.writeError && (
        <p role="alert" className="mx-3 mt-2 rounded-md border border-red/50 px-2 py-1 font-mono text-micro whitespace-pre-wrap text-red">
          {live.writeError}
        </p>
      )}
      {live.data ? (
        <PropertiesFor data={live.data} raw={live.raw} selected={shownSelection} io={io} />
      ) : (
        <div className="px-3 py-2">
          <EmptyNote>Loading the scene…</EmptyNote>
        </div>
      )}
    </Panel>
  );
  const centre = (
    <Centre
      project={project}
      scene={scene}
      mode={mode}
      variant={variant}
      log={docks.log}
      live={live}
      selected={shownSelection}
      onSelect={setSelected}
    />
  );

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
        <ModeSwitch project={project} scene={scene} mode={mode} />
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

      <div ref={box} className="flex min-h-0 flex-1" data-studio-mode={mode}>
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
  project,
  scene,
  mode,
  variant,
  log,
  live,
  selected,
  onSelect,
}: {
  project: string;
  scene: string;
  mode: Mode;
  variant?: string;
  log: boolean;
  live: SceneState;
  selected?: SelectKey;
  onSelect: (key: SelectKey | undefined) => void;
}) {
  const { defaultLayout, onLayoutChange, onLayoutChanged } = useDefaultLayout({
    id: STUDIO_CENTRE_GROUP_ID,
    storage: layoutStorage,
    panelIds: CENTRE_PANEL_IDS,
  });
  return (
    <ResizablePanelGroup
      orientation="vertical"
      className="min-h-0 flex-1"
      defaultLayout={defaultLayout}
      onLayoutChange={log ? onLayoutChange : undefined}
      onLayoutChanged={log ? onLayoutChanged : undefined}
    >
      <ResizablePanel id={PANEL_VIEWPORT} minSize={VIEWPORT_PANEL.min} className="flex min-h-0 flex-col">
        {mode === "edit" && (
          <div className="relative min-h-0 flex-1">
            <SceneErrors errors={live.push?.errors ?? []} kept={!!live.push?.data} />
            {variant && <VariantChip project={project} scene={scene} variant={variant} />}
            <Viewport data={live.data} files={live.push?.files} selected={selected} onSelect={onSelect} onCamera={live.reportCamera} />
          </div>
        )}
        {mode === "pick" && <PickArea project={project} scene={scene} live={live} />}
        {mode === "review" && <ReviewArea />}
      </ResizablePanel>
      {log && (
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
  const i = key.indexOf(".");
  const [kind, name] = [key.slice(0, i), key.slice(i + 1)];
  return kind === "objects" ? name in data.objects : kind === "lights" ? name in data.lights : false;
}

/** Says which variant Edit is showing, and that her edits go into it. */
function VariantChip({ project, scene, variant }: { project: string; scene: string; variant: string }) {
  return (
    <div className="absolute top-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-md border border-border bg-elevated/95 px-2.5 py-1 text-label whitespace-nowrap shadow-sm">
      <span className="text-text">
        Variant <span className="font-medium">{variant}</span>
      </span>
      <span className="text-faint">your edits go into variants.{variant}</span>
      <Link to={modePath(project, scene, "edit")} className="text-accent hover:underline">
        Base
      </Link>
      <Link to={modePath(project, scene, "pick")} className="text-accent hover:underline">
        Back to Pick
      </Link>
    </div>
  );
}

function ReviewArea() {
  return (
    <div className="grid size-full grid-cols-2 divide-x divide-border bg-viewport-bg" data-studio-area="review">
      {["Now", "Before"].map((side) => (
        <div key={side} className="flex flex-col">
          <div className="px-3 py-2 text-label text-muted-foreground">{side}</div>
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyNote>Nothing to review yet.</EmptyNote>
          </div>
        </div>
      ))}
    </div>
  );
}
