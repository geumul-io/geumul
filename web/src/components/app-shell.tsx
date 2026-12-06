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

import { useEffect, useMemo, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { PanelLeft, Search } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { ProjectsSidebar } from "@/components/projects-sidebar";
import { RoomsWindow } from "@/components/rooms-window";
import { PaletteSources } from "@/components/palette-sources";
import { Kbd } from "@/components/ui/kbd";
import type { PaletteCommand } from "@/lib/commands";
import { PALETTE_KEY, PaletteProvider, usePalette, usePaletteCommands } from "@/lib/palette";
import { OfflineBanner, ServerDot } from "@/components/server-status";
import { ShellSlotsProvider, SlotTarget } from "@/components/shell-slots";
import { ThemeToggle } from "@/components/theme-toggle";
import { TitleBar } from "@/components/title-bar";
import { RailSheet } from "@/components/rail-sheet";
import { IconButton } from "@/components/ui/icon-button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { altKey, IS_MAC, useAltKey } from "@/lib/hotkeys";
import {
  PANEL_RAIL,
  PANEL_WORKSPACE,
  RAIL_FOLD_WIDTH,
  RAIL_PANEL,
  SHELL_GROUP_ID,
  SHELL_PANEL_IDS,
  WORKSPACE_PANEL,
  layoutStorage,
} from "@/lib/panel-layout";
import { useStoredState } from "@/lib/stored-state";
import { useCollapsibleRail } from "@/lib/use-collapsible-rail";
import { useSheetLayout } from "@/lib/use-viewport";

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
      <PaletteProvider>
        <PaletteSources />
        <Frame />
      </PaletteProvider>
    </ShellSlotsProvider>
  );
}

function Frame() {
  const { defaultLayout, onLayoutChange, onLayoutChanged } = useDefaultLayout({
    id: SHELL_GROUP_ID,
    storage: layoutStorage,
    panelIds: SHELL_PANEL_IDS,
  });

  // Remembered, as Mycelium remembers the rooms rail: the studio never folds it on its own.
  const [railOpen, setRailOpen] = useStoredState("geumul:rail-open", true);
  const { panelRef, size, onResize } = useCollapsibleRail({
    foldWidth: RAIL_FOLD_WIDTH,
    defaultWidth: RAIL_PANEL.default,
    open: railOpen,
    onOpenChange: setRailOpen,
  });
  useAltKey("KeyB", () => setRailOpen((open) => !open));
  const railCommand = useMemo<PaletteCommand[]>(
    () => [{ id: "rail:toggle", title: railOpen ? "Hide the rail" : "Show the rail", group: "Preferences", shortcut: altKey("B"), keywords: ["sidebar", "navigation"], run: () => setRailOpen((open) => !open) }],
    [railOpen, setRailOpen],
  );
  usePaletteCommands(railCommand);
  const palette = usePalette();
  const rooms = useRoomsWindow();

  // Too narrow for a split: the rail leaves the group and becomes a sheet over
  // the workspace, and its strip stays put so it is still one tap away.
  const sheetLayout = useSheetLayout();
  const railInPanel = railOpen && !sheetLayout;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg text-text" data-app-shell="ready">
      <TitleBar
        right={
          <>
            <button type="button" onClick={palette.open} aria-label="Search and commands"
              className="mr-1 flex h-6 items-center gap-2 rounded-md border border-border bg-surface pr-1 pl-2 text-label text-muted-foreground hover:text-text">
              <Search className="size-3.5" />
              <span className="hidden sm:inline">Search</span>
              <Kbd size="xs" tone="muted">{PALETTE_KEY}</Kbd>
            </button>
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
            {rooms.open && <RoomsWindow onClose={rooms.close} />}
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      {/* One line, always: it scrolls sideways rather than wrapping. Left: the
          rail's toggle, the server, then what the page shows. Right: the
          page's own items. */}
      <footer className="flex h-6 flex-shrink-0 items-center gap-3 overflow-x-auto border-t border-border bg-surface px-2 text-label whitespace-nowrap text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <DockToggle
          label={railOpen ? "Hide the rail" : "Show the rail"}
          keys={altKey("B")}
          active={railOpen}
          onClick={() => setRailOpen((open) => !open)}
        >
          <PanelLeft className="size-3.5" />
        </DockToggle>
        <ServerDot />
        <SlotTarget name="statusLeft" className="flex items-center gap-3" />
        <SlotTarget name="statusRight" className="ml-auto flex flex-shrink-0 items-center gap-3" />
      </footer>
    </div>
  );
}

/** Where the rooms window opens with ⌘/: the pages with something to talk about. */
const ROOMS_PAGES = /^\/(view|studio|library|p)(\/|$)/;
const ROOMS_KEY = IS_MAC ? "⌘/" : "Ctrl+/";

/**
 * The rooms window: ⌘/ (Ctrl+/) opens and closes it on the viewer, the
 * studio, the Library and a project's pages, and so does the palette.
 */
function useRoomsWindow(): { open: boolean; close: () => void } {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const here = ROOMS_PAGES.test(pathname);
  useEffect(() => {
    if (!here) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || !(IS_MAC ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [here]);
  const commands = useMemo<PaletteCommand[]>(
    () =>
      here
        ? [{ id: "rooms:toggle", title: open ? "Close the rooms" : "Post to a room about this…", group: "Mycelium", shortcut: ROOMS_KEY, keywords: ["mycelium", "message", "discuss", "thread", "chat"], run: () => setOpen((o) => !o) }]
        : [],
    [here, open],
  );
  usePaletteCommands(commands);
  return { open, close: () => setOpen(false) };
}
