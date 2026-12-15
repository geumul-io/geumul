// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: drawn once as the router's layout, with the page in
// <Outlet/> and its title-bar and status-bar pieces in shell slots. The rail
// is Mycelium's rooms sidebar with projects in the part of rooms
// (projects-sidebar.tsx).
// The title bar keeps the theme; the status bar keeps the rail's
// toggle and gains the server dot. Mycelium's search, settings, install, app
// download, docs, hub, machines, metrics and agent controls are gone.

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { MessageSquare, PanelLeft, Settings } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { ProjectsSidebar } from "@/components/projects-sidebar";
import { RoomAsk, ThreadPanel } from "@/components/thread-panel";
import { PaletteSources } from "@/components/palette-sources";
import type { PaletteCommand } from "@/lib/commands";
import { PaletteProvider, usePalette, usePaletteCommands } from "@/lib/palette";
import { OfflineBanner, ServerDot } from "@/components/server-status";
import { ShellSlotsProvider, SlotTarget } from "@/components/shell-slots";
import { ThemeToggle } from "@/components/theme-toggle";
import { Tooltip } from "@/components/ui/tooltip";
import { TitleBar } from "@/components/title-bar";
import { RailSheet } from "@/components/rail-sheet";
import { IconButton } from "@/components/ui/icon-button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { KeymapHelpButton, KeymapProvider, useKeyAction } from "@/components/keymap-provider";
import { keyLabel } from "@/lib/keymap";
import {
  PANEL_RAIL,
  PANEL_WORKSPACE,
  RAIL_FOLD_WIDTH,
  STUDIO_FOLD_WIDTH,
  THREADS_DOCK,
  RAIL_PANEL,
  SHELL_GROUP_ID,
  SHELL_PANEL_IDS,
  SHEET_LAYOUT_WIDTH,
  WORKSPACE_PANEL,
  layoutStorage,
} from "@/lib/panel-layout";
import { parseRef, refOf } from "@/lib/context-line";
import { usePlaces } from "@/lib/places";
import { useProjects } from "@/lib/projects";
import { THREADS_LAST, THREADS_OPEN } from "@/lib/threads";
import { readScreenContext, useScreenContextVersion } from "@/lib/room-context";
import { useStoredState } from "@/lib/stored-state";
import { updateLink, useDesktopUpdate } from "@/lib/desktop";
import { useCollapsibleRail } from "@/lib/use-collapsible-rail";
import { useNarrowerThan, useSheetLayout } from "@/lib/use-viewport";
import { SideColumnsProvider, useHideWhenNarrow, useSideColumn, useSideColumns } from "@/lib/side-columns";
import { RailStrip } from "@/components/rail-strip";
import { useWorking, workingSentence, WorkingProvider, type Working } from "@/lib/use-working";

/** A status-bar icon that shows or hides a dock, lit while the dock is open. */
export function DockToggle({
  label,
  keys,
  active,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <IconButton label={label} keys={keys} size="xs" side="top" pressed={active} onClick={onClick}>
      {children}
    </IconButton>
  );
}

/** The app frame: title bar, rail, workspace and status bar (editor-style).
 *
 *  The rail is draggable and its width is remembered per browser. Double-
 *  clicking the seam puts it back to the default, and on a window too narrow
 *  to hold the rail and the workspace at once it folds itself to a strip of
 *  project monograms. */
export function AppShell() {
  return (
    <ShellSlotsProvider>
      <KeymapProvider>
        <PaletteProvider>
          <PaletteSources />
          <SideColumnsProvider>
            <Frame />
          </SideColumnsProvider>
        </PaletteProvider>
      </KeymapProvider>
    </ShellSlotsProvider>
  );
}

function Frame() {
  const { defaultLayout, onLayoutChange, onLayoutChanged } = useDefaultLayout({
    id: SHELL_GROUP_ID,
    storage: layoutStorage,
    panelIds: SHELL_PANEL_IDS,
  });

  const navigate = useNavigate();
  // Remembered, as Mycelium remembers the rooms rail.
  const [railChosen, setRailChosen] = useStoredState("geumul:rail-open", true);
  const threads = useThreadPanel();
  // The studio beside the thread panel on a narrow window folds the rail to its strip,
  // without touching the remembered choice: it's back on leaving. Opened again there, it
  // stays open until the studio is left (lead, adb53ce7).
  const studio = useLocation().pathname.startsWith("/studio/");
  const tight = useNarrowerThan(STUDIO_FOLD_WIDTH);
  const [reopened, setReopened] = useState(false);
  const [wasStudio, setWasStudio] = useState(studio);
  if (studio !== wasStudio) {
    setWasStudio(studio);
    if (!studio) setReopened(false);
  }
  const studioFold = studio && tight && (!!threads.shown || threads.pending) && !reopened;
  const railOpen = railChosen && !studioFold;
  const setRailOpen = useCallback(
    (next: boolean | ((open: boolean) => boolean)) => {
      const open = typeof next === "function" ? next(railOpen) : next;
      if (open && studioFold) setReopened(true);
      else setRailChosen(open);
    },
    [railOpen, studioFold, setRailChosen],
  );
  const { panelRef, size, onResize } = useCollapsibleRail({
    foldWidth: RAIL_FOLD_WIDTH,
    defaultWidth: RAIL_PANEL.default,
    open: railOpen,
    onOpenChange: setRailOpen,
  });
  // a phone-sized window draws the sidebar over the page: arriving at one, it's hidden first, as the
  // threads are, so no sheet covers the page unasked
  useHideWhenNarrow(SHEET_LAYOUT_WIDTH, railChosen, setRailChosen);
  useKeyAction("rail.toggle", () => setRailOpen((open) => !open));
  const railCommand = useMemo<PaletteCommand[]>(
    () => [
      { id: "rail.toggle", title: railOpen ? "Hide the sidebar" : "Show the sidebar", group: "Preferences", keywords: ["sidebar", "navigation"], run: () => setRailOpen((open) => !open) },
      { id: "settings.keys", title: "Settings: Keys", group: "Preferences", keywords: ["keyboard", "shortcuts", "camera style", "gaming", "3d"], run: () => navigate("/settings/keys") },
    ],
    [railOpen, setRailOpen, navigate],
  );
  usePaletteCommands(railCommand);
  const palette = usePalette();

  // Too narrow for a split: the rail leaves the group and becomes a sheet over
  // the workspace, and its strip stays put so it is still one tap away.
  const sheetLayout = useSheetLayout();
  const railInPanel = railOpen && !sheetLayout;

  return (
    <WorkingProvider value={threads.working}>
    <div className="flex h-screen flex-col overflow-hidden bg-bg text-text" data-app-shell="ready">
      <TitleBar
        onSearch={palette.open}
        right={
          <>
            <UpdateAppButton />
            <Tooltip content="Settings">
              <Link to="/settings/keys" aria-label="Settings"
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-surface hover:text-text">
                <Settings className="size-4" />
              </Link>
            </Tooltip>
            <ThemeToggle />
          </>
        }
      />
      <OfflineBanner />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Folded, the rail is a plain strip beside the group rather than a
            panel inside it, so it comes back at the width it left at. */}
        {!railInPanel && (
          <div className="flex w-12 flex-none border-r border-border">
            <ProjectsSidebar collapsed onCollapsedChange={() => setRailOpen((open) => !open)} />
          </div>
        )}
        <RailSheet open={sheetLayout && railOpen} onClose={() => setRailOpen(false)} side="left" label="Navigation">
          <ProjectsSidebar onCollapsedChange={() => setRailOpen(false)} />
        </RailSheet>
        <ResizablePanelGroup
          className="min-h-0 flex-1"
          defaultLayout={defaultLayout}
          // Only while both panels are here: a one-panel layout saved over
          // the split would be the rail's remembered width, gone.
          onLayoutChange={railInPanel ? onLayoutChange : undefined}
          onLayoutChanged={railInPanel ? onLayoutChanged : undefined}
        >
          {railInPanel && (
            <>
              <ResizablePanel
                id={PANEL_RAIL}
                panelRef={panelRef}
                collapsible
                collapsedSize={RAIL_PANEL.collapsed}
                defaultSize={size}
                minSize={RAIL_PANEL.min}
                maxSize={RAIL_PANEL.max}
                groupResizeBehavior="preserve-pixel-size"
                className="flex"
                onResize={onResize}
              >
                <ProjectsSidebar onCollapsedChange={(next) => setRailOpen(!next)} />
              </ResizablePanel>
              <ResizableHandle withHandle />
            </>
          )}
          <ResizablePanel id={PANEL_WORKSPACE} minSize={WORKSPACE_PANEL.min} className="flex min-w-0 flex-col">
            <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <Outlet />
            </main>
          </ResizablePanel>
        </ResizablePanelGroup>
        {threads.shown && !sheetLayout && <ThreadsDock {...threads.shown} onClose={threads.close} />}
        {threads.pending && !sheetLayout && <ThreadsSpace />}
        <RailSheet open={sheetLayout && !!threads.shown} onClose={threads.close} side="right" label="Threads">
          {threads.shown && <ThreadsBody {...threads.shown} onClose={threads.close} />}
        </RailSheet>
        <RightStrip />
      </div>
      {/* One line, always: it scrolls sideways rather than wrapping. Left: the
          rail's toggle, the server, then what the page shows. Right: the
          page's own items. */}
      <footer className="flex h-6 flex-shrink-0 items-center gap-3 overflow-x-auto border-t border-border bg-surface px-2 text-label whitespace-nowrap text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <DockToggle
          label={railOpen ? "Hide the sidebar" : "Show the sidebar"}
          keys={keyLabel("rail.toggle")}
          active={railOpen}
          onClick={() => setRailOpen((open) => !open)}
        >
          <PanelLeft className="size-3.5" />
        </DockToggle>
        <ServerDot />
        <SlotTarget name="statusLeft" className="flex items-center gap-3" />
        <SlotTarget name="statusRight" className="ml-auto flex flex-shrink-0 items-center gap-3" />
        {threads.here && (
          <DockToggle label={threads.shown ? "Hide threads" : "Show threads"} keys={keyLabel("rooms.window")} active={!!threads.shown} onClick={threads.toggle}>
            <MessageSquare className="size-3.5" />
          </DockToggle>
        )}
        <KeymapHelpButton />
      </footer>
    </div>
    </WorkingProvider>
  );
}

/**
 * Inside the desktop app, once it has found a newer version it hasn't
 * installed: beside Settings (Julia, 32aa5771), as Mycelium's, since an app
 * left open for days would otherwise only say so on its next launch. Opens the
 * app's own question about updating, never the download itself.
 */
function UpdateAppButton() {
  const version = useDesktopUpdate();
  if (!version) return null;
  return (
    <Tooltip content={`Geumul ${version} is available. It restarts to finish.`}>
      <a href={updateLink()} className="mr-1 flex h-6 items-center gap-1.5 rounded-md px-2 text-label text-muted-foreground hover:bg-surface hover:text-text">
        <span aria-hidden className="inline-block size-1.5 rounded-full bg-accent" />
        <span className="hidden sm:inline">Update available</span>
        <span className="sm:hidden">Update</span>
      </a>
    </Tooltip>
  );
}

/**
 * The thread panel, at the right of every page (Julia, 97f975ed): a model's
 * threads in the viewer, a scene's in the studio, and on any other page the
 * room's channel: the project's when the page is in one, else the last
 * project's you were in (at first, the most recently changed with a room).
 * ⌘/ (Ctrl+/) shows and hides it, and so do the palette and the footer; it
 * starts shown, and the choice is one for every page, remembered.
 */
function useThreadPanel(): {
  /** There's a project to talk in. */
  here: boolean;
  /** Open, but the projects haven't come yet: the panel's room is held, so the
   *  page beside it starts at the width it will keep rather than shrinking. */
  pending: boolean;
  /** room is null until the project has one: the panel asks which. */
  shown: { project: string; room: string | null; subject: string | null; versions: string; versionOf?: (hash: string) => number | undefined } | null;
  toggle: () => void;
  close: () => void;
  /** Who's working in the room, for the panel and the folded icon. */
  working: Working;
} {
  useScreenContextVersion();
  const [open, setOpen] = useStoredState(THREADS_OPEN, true);
  const { places, active, loading } = usePlaces();
  const loaded = useProjects().projects !== null;
  const ctx = readScreenContext();
  const ref = ctx ? parseRef(ctx.token) : null;
  // what the page is about, else the project it's in, else the last one you were in, else the
  // most recently changed one with a room
  const inProject = ref?.project ?? active;
  const [last, setLast] = useStoredState<string | null>(THREADS_LAST, null);
  useEffect(() => {
    if (inProject && inProject !== last) setLast(inProject);
  }, [inProject, last, setLast]);
  const live = (slug: string | null) => (slug ? places.find((p) => p.place === slug && !p.project.missing)?.project : undefined);
  // The most recently changed project is only known once every project's assets are in: chosen
  // before, it could change as they arrive, and the panel would change rooms under someone typing.
  // Once chosen it's kept as the last one, so a later change elsewhere doesn't move it either.
  const deciding = !inProject && !live(last) && loading;
  const newest = inProject || live(last) || loading ? undefined : places.find((p) => !p.project.missing && p.project.room)?.project;
  useEffect(() => {
    if (newest) setLast(newest.slug);
  }, [newest, setLast]);
  const project = inProject ? live(inProject) : (live(last) ?? newest);
  const room = project?.room ?? null;
  const subject = ref?.project && project ? refOf(ref.project, ref.asset ? { asset: ref.asset } : { scene: ref.scene! }) : null;
  // the versions as one string: the context is read afresh each render, so its array is new each time
  const versions = ctx?.versions?.map((x) => `${x.hash}=${x.v}`).join(",") ?? "";
  const versionOf = useMemo(() => {
    if (!versions) return undefined;
    const byHash = new Map(versions.split(",").map((x) => [x.split("=")[0], Number(x.split("=")[1])] as const));
    return (hash: string) => byHash.get(hash);
  }, [versions]);
  const here = !!project;
  const toggle = useCallback(() => setOpen((o) => !o), [setOpen]);
  // a phone-sized window draws the threads over the page: arriving at one, they're hidden first
  useHideWhenNarrow(SHEET_LAYOUT_WIDTH, open, setOpen);
  const working = useWorking(here ? room : null);
  const busy = workingSentence(working.responding);
  useSideColumn(here ? { id: "threads", side: "right", label: "Threads", icon: MessageSquare, open, setOpen, busy, order: 100 } : null);
  useKeyAction("rooms.window", toggle, { enabled: here });
  const commands = useMemo<PaletteCommand[]>(
    () => (here ? [{ id: "rooms.window", title: open ? "Hide threads" : "Show threads", group: "Mycelium", keywords: ["mycelium", "message", "thread", "chat", "task"], run: toggle }] : []),
    [here, open, toggle],
  );
  usePaletteCommands(commands);
  const shown = here && open ? { project: project!.slug, room, subject, versions, versionOf } : null;
  return { here, pending: open && (!loaded || deciding), shown, toggle, close: () => setOpen(false), working };
}

const DOCK = THREADS_DOCK;

/** The panel at the window's right edge, as wide as it was left; drag its left edge. */
function ThreadsDock({ onClose, project, room, ...panel }: ThreadsProps) {
  const [width, setWidth] = useStoredState("geumul:threads-width", DOCK.default);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const down = (e: ReactPointerEvent) => {
    drag.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag.current) return;
    setWidth(Math.min(DOCK.max, Math.max(DOCK.min, drag.current.w + drag.current.x - e.clientX)));
  };
  return (
    <aside className="relative flex flex-none border-l border-border" style={{ width }}>
      <div role="separator" aria-orientation="vertical" aria-label="Resize threads" onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => setWidth(DOCK.default)} className="absolute inset-y-0 -left-1 z-10 w-2 cursor-ew-resize" />
      <div className="min-w-0 flex-1">
        <ThreadsBody project={project} room={room} {...panel} onClose={onClose} />
      </div>
    </aside>
  );
}

/** The thread panel's room while the projects load: as wide as the panel, empty. */
function ThreadsSpace() {
  const [width] = useStoredState("geumul:threads-width", DOCK.default);
  return <aside aria-hidden className="flex-none border-l border-border" style={{ width }} />;
}

type ThreadsProps = { project: string; room: string | null; subject: string | null; versions: string; versionOf?: (hash: string) => number | undefined; onClose: () => void };

function ThreadsBody({ onClose, project, room, ...panel }: ThreadsProps) {
  return room ? <ThreadPanel key={panel.subject ?? `${project}|${room}`} room={room} project={project} {...panel} onClose={onClose} /> : <RoomAsk project={project} onClose={onClose} />;
}

/**
 * The window's right edge while a column on the right is hidden: one strip with
 * every right column's icon, the page's first and the threads last (Julia,
 * 0b3308fa: one strip, not one each). An open column's icon is lit, and a click
 * shows or hides it. With every right column open, there's no strip: each has
 * its own Hide button at its top.
 */
function RightStrip() {
  const columns = useSideColumns("right");
  if (!columns.some((c) => !c.open)) return null;
  return (
    <RailStrip
      side="right"
      label="Side panels"
      items={columns.map((c) => {
        const lit = c.lit ?? c.open;
        return { id: c.id, label: c.label, icon: c.icon, open: lit, busy: c.busy, onClick: () => c.setOpen(!lit) };
      })}
      onShowAll={() => columns.forEach((c) => c.setOpen(true))}
    />
  );
}
