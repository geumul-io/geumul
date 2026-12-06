// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/rooms-sidebar.tsx (mycelium-io/mycelium
// 3b7a7013), with projects in the part of rooms: most recently changed first,
// a filter that narrows them, your folders to file them in, a monogram each,
// the open project's views under its row (Library, Scenes, Shots, History,
// each with a count and its key), ⌥1..9 and ⌥[ ⌥] to move between them, and
// folded (⌥B) a strip of monograms.
//
// Changed for geumul: a project is registered by running any geumul command
// in it (`geumul app`, say), so the + makes only folders, and a row's menu files, copies or forgets it.
// The filter row offers Yours and Sample once the sample data is on. A
// project whose folder is gone sits under Missing, as private rooms sit under
// Private. Above the projects, one row for the Library across all of them.
// Left out: unread badges, notification levels, room creation and deletion,
// the widgets card.

import { Fragment, useCallback, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Boxes,
  Check,
  ChevronRight,
  Clapperboard,
  Copy,
  Film,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  History,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Search,
  SearchX,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { iconButtonClass } from "@/components/ui/icon-button";
import { Kbd } from "@/components/ui/kbd";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip } from "@/components/ui/tooltip";
import type { PaletteCommand } from "@/lib/commands";
import { altKey, useAltHeld, useAltKey } from "@/lib/hotkeys";
import { usePaletteCommands } from "@/lib/palette";
import { PROJECT_VIEWS, projectPath, type ProjectView } from "@/lib/paths";
import { usePlaces, type Place } from "@/lib/places";
import {
  addFolder,
  deleteFolder,
  folderOf,
  groupProjects,
  moveFolder,
  moveProject,
  newFolderId,
  renameFolder,
  toggleFolder,
  useProjectFolders,
  type ProjectFolder,
} from "@/lib/project-folders";
import { useProjects } from "@/lib/projects";
import { cn } from "@/lib/utils";

/** "Collapse the rail (⌥B)": spelled into the title so the strip says how to get back. */
function railToggleTitle(expanded: boolean): string {
  return `${expanded ? "Collapse" : "Expand"} the rail (${altKey("B")})`;
}

/** Which projects the rail lists, once the sample data gives it a choice. */
type Scope = "all" | "yours" | "sample";

const SCOPES: { scope: Scope; label: string }[] = [
  { scope: "all", label: "All" },
  { scope: "yours", label: "Yours" },
  { scope: "sample", label: "Sample" },
];

export const VIEW_LABELS: Record<ProjectView, string> = { library: "Library", scenes: "Scenes", shots: "Shots", history: "History" };
export const VIEW_ICONS: Record<ProjectView, LucideIcon> = { library: Library, scenes: Clapperboard, shots: Film, history: History };
/** Each view's key, with ⌥, while a project is open. */
export const VIEW_KEYS: Record<ProjectView, string> = { library: "L", scenes: "S", shots: "T", history: "Y" };

interface Props {
  /** Draw the rail as a strip of project monograms rather than a list of names. */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

export function ProjectsSidebar({ collapsed = false, onCollapsedChange }: Props) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const { places, active: activePlace, assets } = usePlaces();
  const { forget } = useProjects();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const altHeld = useAltHeld();

  // The filter only earns its row once there is something to filter by.
  const hasSample = places.some((p) => p.sample);
  const activeScope: Scope = hasSample ? scope : "all";

  // Your folders, yours alone: how you've filed projects, not how the projects are.
  const { layout, update: updateFolders } = useProjectFolders();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const searching = query.trim().length > 0;

  // Filter by the query and scope, already in recency order (newest change
  // first). Your folders come first, in your order; the projects filed in
  // none follow, with the missing ones as their own group below. The list is
  // that concatenation, so ⌥1..9 and next/prev follow the screen.
  const { groups, loose, missing } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const scoped = places.filter((p) => (activeScope === "sample" ? p.sample : activeScope === "yours" ? !p.sample : true));
    const base = q ? scoped.filter((p) => p.name.toLowerCase().includes(q)) : scoped;
    const { groups, loose } = groupProjects(base.map((p) => ({ slug: p.place, place: p })), layout);
    const all = groups.map((g) => ({ folder: g.folder, projects: g.projects.map((x) => x.place) }));
    return {
      // While narrowing the list, a folder with nothing to show gets out of the way.
      groups: q || activeScope !== "all" ? all.filter((g) => g.projects.length > 0) : all,
      loose: loose.map((x) => x.place).filter((p) => !p.project.missing),
      missing: loose.map((x) => x.place).filter((p) => p.project.missing),
    };
  }, [places, query, activeScope, layout]);
  // A folded folder hides its projects, except from a search.
  const filtered = useMemo(
    () => [...groups.flatMap((g) => (g.folder.collapsed && !searching ? [] : g.projects)), ...loose, ...missing],
    [groups, loose, missing, searching],
  );
  // The strip has no folds to hide behind, so every project in it is reachable.
  const stripProjects = useMemo(() => [...groups.flatMap((g) => g.projects), ...loose, ...missing], [groups, loose, missing]);
  const onScreen = collapsed ? stripProjects : filtered;
  const indexOf = useMemo(() => new Map(onScreen.map((p, i) => [p.place, i])), [onScreen]);

  // ---- Keyboard navigation -------------------------------------------------
  // The projects on screen are the switchable set, in the order they're
  // listed, so the digits and next/prev agree with what you're looking at.
  const go = useCallback((p: Place | undefined) => p && navigate(projectPath(p.place)), [navigate]);
  const cycle = (delta: number) => {
    const list = onScreen.filter((p) => !p.project.missing);
    if (list.length === 0) return;
    const at = list.findIndex((p) => p.place === activePlace);
    go(list[at < 0 ? (delta > 0 ? 0 : list.length - 1) : (at + delta + list.length) % list.length]);
  };
  useAltKey((c) => /^Digit[1-9]$/.test(c), (c) => go(onScreen[Number(c.slice(5)) - 1]));
  useAltKey("BracketRight", () => cycle(1));
  useAltKey("BracketLeft", () => cycle(-1));
  const openView = (v: ProjectView) => activePlace && navigate(projectPath(activePlace, v));
  useAltKey((c) => PROJECT_VIEWS.some((v) => c === `Key${VIEW_KEYS[v]}`), (c) => {
    const v = PROJECT_VIEWS.find((x) => c === `Key${VIEW_KEYS[x]}`);
    if (v) openView(v);
  }, activePlace !== null);

  // Every project by name, plus what this rail can do. From the full list, not
  // the filtered one: the palette has a query of its own.
  const commands = useMemo<PaletteCommand[]>(
    () => [
      ...places.filter((p) => !p.project.missing).map((p) => ({
        id: `project:${p.place}`,
        title: p.name,
        group: "Projects",
        hint: p.sample ? "sample" : p.project.path,
        keywords: ["project", "switch", "open"],
        run: () => go(p),
      })),
      {
        id: "project.folder",
        title: "Create a folder for projects",
        group: "Projects",
        keywords: ["new", "group", "organize", "sidebar"],
        run: () => {
          onCollapsedChange?.(false);
          setCreatingFolder(true);
        },
      },
    ],
    [places, go, onCollapsedChange],
  );
  usePaletteCommands(commands);

  // What a project row's menu needs to file it, shared by the list and the strip.
  const fileProject = {
    folders: layout.folders,
    onMove: (place: string, to: string | null) => updateFolders((l) => moveProject(l, place, to)),
    onNewFolder: (place: string) => {
      const id = newFolderId();
      updateFolders((l) => moveProject(addFolder(l, "New folder", id), place, id));
      onCollapsedChange?.(false);
      setRenamingFolder(id);
    },
    onForget: (p: Place) => void forget(p.place),
  };

  const viewsNav = activePlace ? places.find((p) => p.place === activePlace) : undefined;
  const view: ProjectView | null = !viewsNav
    ? null
    : pathname === projectPath(viewsNav.place)
      ? "library"
      : (PROJECT_VIEWS.find((v) => pathname === projectPath(viewsNav.place, v)) ?? null);

  /** One project's row in the list; a missing one greyed, saying so. */
  const row = (p: Place) => {
    const active = p.place === activePlace;
    const i = indexOf.get(p.place) ?? -1;
    const gone = p.project.missing;
    return (
      <ProjectContextMenu key={p.place} place={p} onOpen={() => go(p)} {...fileProject}>
        <div className="group/room relative">
          <Link
            to={gone ? "#" : projectPath(p.place)}
            aria-disabled={gone || undefined}
            onClick={gone ? (e) => e.preventDefault() : undefined}
            title={gone ? `${p.project.path} is gone` : undefined}
            // Dragged onto a folder to file it there.
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(PROJECT_DRAG, p.place);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragEnd={() => setDropTarget(null)}
            // With its views under it, the open project's view row is the one
            // marked, so the project's own row isn't marked twice.
            className={cn(
              "group flex h-7 items-center gap-2 rounded px-1.5 transition-colors",
              active && !view ? "bg-hairline" : "hover:bg-hairline",
            )}
          >
            <RoomAvatar name={p.name} className={cn("size-[18px] rounded-[4px] text-[8px]", gone && "opacity-40")}>
              {altHeld && i >= 0 && i < 9 && <DigitBadge n={i + 1} />}
            </RoomAvatar>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-label",
                gone ? "text-faint" : active ? "font-medium text-text" : "text-muted-foreground group-hover:text-text",
              )}
            >
              {p.name}
            </span>
            {gone ? (
              <span className="flex-shrink-0 text-micro text-faint">missing</span>
            ) : (
              <span className="flex-shrink-0 text-micro tabular text-faint">{p.counts.library || ""}</span>
            )}
          </Link>
        </div>
      </ProjectContextMenu>
    );
  };

  /** A project's row, and under the open project its views. */
  const rowWithViews = (p: Place) =>
    p.place === activePlace ? (
      <Fragment key={p.place}>
        {row(p)}
        <ProjectViewsList place={p} view={view} />
      </Fragment>
    ) : (
      row(p)
    );

  // Collapsed: the same rail as a strip of project monograms, every project
  // still one click away, the filter and the names traded for 48px.
  if (collapsed) {
    return (
      <aside aria-label="Projects" className="flex w-full min-w-0 flex-col items-center overflow-hidden bg-surface/50">
        <Tooltip content={railToggleTitle(false)} side="right">
          <button
            onClick={() => onCollapsedChange?.(false)}
            aria-label={railToggleTitle(false)}
            className="relative mt-1 flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-hairline hover:text-text"
          >
            <PanelLeftOpen className="size-3.5" />
          </button>
        </Tooltip>
        <Tooltip content="Library: every project's assets" side="right">
          <Link
            to="/library"
            aria-label="Library"
            className={cn(
              "mt-1 flex size-6 items-center justify-center rounded transition-colors hover:bg-hairline hover:text-text",
              pathname === "/library" ? "bg-hairline text-text" : "text-muted-foreground",
            )}
          >
            <Library className="size-3.5" />
          </Link>
        </Tooltip>
        <div className="mt-1 h-px w-5 bg-border" />

        <ScrollArea className="min-h-0 w-full flex-1">
          <nav className="flex flex-col items-center gap-1 py-2">
            {stripProjects.map((p, i) => {
              const active = p.place === activePlace;
              // A rule where one group of the list ends and the next begins:
              // a folder, the projects filed nowhere, the missing ones.
              const section = (r: Place) => folderOf(layout, r.place)?.id ?? (r.project.missing ? "missing" : "loose");
              const breaks = i > 0 && section(stripProjects[i - 1]) !== section(p);
              return (
                <div key={p.place} className="flex flex-col items-center">
                  {breaks && <div aria-hidden className="mt-1 mb-2 h-px w-5 bg-border" />}
                  <ProjectContextMenu place={p} onOpen={() => go(p)} {...fileProject}>
                    <div className="group/room relative">
                      <Tooltip content={p.project.missing ? `${p.name} (missing)` : p.name} side="right">
                        <Link
                          to={p.project.missing ? "#" : projectPath(p.place)}
                          className={cn("relative flex size-6 flex-shrink-0 items-center justify-center", p.project.missing && "opacity-40")}
                        >
                          {active && (
                            <span aria-hidden className="absolute top-1/2 -left-2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-accent" />
                          )}
                          <RoomAvatar name={p.name} className="size-6 rounded text-[9px] hover:brightness-125" />
                          <span className="sr-only">{p.name}</span>
                          {altHeld && i < 9 && <DigitBadge n={i + 1} />}
                        </Link>
                      </Tooltip>
                    </div>
                  </ProjectContextMenu>
                  {/* Folded, the open project's views are icons under its monogram. */}
                  {active && <ProjectViewIcons place={p} view={view} />}
                </div>
              );
            })}
          </nav>
        </ScrollArea>
      </aside>
    );
  }

  return (
    <aside aria-label="Projects" className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface/50">
      {/* A dock, as an editor draws one: a small header, then the list. */}
      <div className="mb-1 flex h-8 flex-shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <span className="text-micro font-medium text-muted-foreground">Projects</span>
        <span className="text-micro tabular text-muted-foreground">{places.length}</span>
        <Tooltip content="New folder">
          <button type="button" aria-label="New folder" onClick={() => setCreatingFolder(true)} className={iconButtonClass("sm", "ml-auto")}>
            <FolderPlus />
          </button>
        </Tooltip>
        <Tooltip content={railToggleTitle(true)}>
          <button onClick={() => onCollapsedChange?.(true)} aria-label={railToggleTitle(true)} className={iconButtonClass("sm", "relative")}>
            <PanelLeftClose />
          </button>
        </Tooltip>
      </div>
      <div className="px-2 pb-1">
        <div className="flex h-7 items-center gap-2 rounded px-1.5 transition-colors focus-within:bg-bg hover:bg-hairline">
          <Search className="size-3.5 flex-shrink-0 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter projects…"
            aria-label="Filter projects"
            className="w-full bg-transparent text-label text-text placeholder:text-faint focus:outline-none"
          />
        </div>
        {hasSample && (
          <div role="radiogroup" aria-label="Show projects" className="mt-1 flex gap-0.5 px-0.5">
            {SCOPES.map(({ scope: s, label }) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={activeScope === s}
                onClick={() => setScope(s)}
                className={cn(
                  "flex h-5 items-center gap-1 rounded px-1.5 text-micro transition-colors",
                  activeScope === s ? "bg-hairline font-medium text-text" : "text-muted-foreground hover:text-text",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <nav className="px-2 pb-2">
          <Link
            to="/library"
            aria-current={pathname === "/library" ? "page" : undefined}
            className={cn(
              "group mb-1 flex h-7 items-center gap-2 rounded px-1.5 transition-colors",
              pathname === "/library" ? "bg-hairline" : "hover:bg-hairline",
            )}
          >
            <span className="flex size-[18px] flex-shrink-0 items-center justify-center rounded-[4px] bg-hairline text-muted-foreground">
              <Library className="size-3" />
            </span>
            <span className={cn("min-w-0 flex-1 truncate text-label", pathname === "/library" ? "font-medium text-text" : "text-muted-foreground group-hover:text-text")}>
              Library
            </span>
            <span className="text-micro tabular text-faint">{assets.length || ""}</span>
          </Link>
          {creatingFolder && (
            <InlineNewFolder
              onCancel={() => setCreatingFolder(false)}
              onCreate={(name) => {
                setCreatingFolder(false);
                updateFolders((l) => addFolder(l, name));
              }}
            />
          )}
          {groups.map(({ folder, projects: filed }) => {
            const open = !folder.collapsed || searching;
            return (
              <DropZone
                key={folder.id}
                id={folder.id}
                active={dropTarget === folder.id}
                onHover={setDropTarget}
                onDropProject={(place) => updateFolders((l) => moveProject(l, place, folder.id))}
                className="mb-0.5"
              >
                <FolderHeader
                  folder={folder}
                  count={filed.length}
                  open={open}
                  renaming={renamingFolder === folder.id}
                  onToggle={() => updateFolders((l) => toggleFolder(l, folder.id))}
                  onRename={(name) => {
                    setRenamingFolder(null);
                    updateFolders((l) => renameFolder(l, folder.id, name));
                  }}
                  onStartRename={() => setRenamingFolder(folder.id)}
                  onCancelRename={() => setRenamingFolder(null)}
                  onOpenAssets={() => navigate(`/library?in=${encodeURIComponent(folder.id)}`)}
                  onMove={(delta) => updateFolders((l) => moveFolder(l, folder.id, delta))}
                  onDelete={() => updateFolders((l) => deleteFolder(l, folder.id))}
                />
                {open && (
                  <div className="ml-3 border-l border-border pl-1">
                    {filed.map(rowWithViews)}
                    {filed.length === 0 && <p className="flex h-7 items-center px-1.5 text-micro text-faint">Drag projects here</p>}
                  </div>
                )}
              </DropZone>
            );
          })}
          <DropZone
            id=""
            active={dropTarget === "" && layout.folders.length > 0}
            onHover={setDropTarget}
            onDropProject={(place) => updateFolders((l) => moveProject(l, place, null))}
            className={groups.length > 0 ? "mt-1 min-h-7" : ""}
          >
            {filtered.length === 0 && groups.length === 0 ? (
              creatingFolder ? null : places.length === 0 ? (
                <EmptyState
                  size="sm"
                  icon={Boxes}
                  title="No projects yet"
                  description={<>Run <code className="font-mono">geumul app</code> in a project&apos;s folder.</>}
                />
              ) : (
                <EmptyState size="sm" icon={SearchX} title="No matches" />
              )
            ) : (
              <>
                {loose.map(rowWithViews)}
                {missing.length > 0 && (loose.length > 0 || groups.length > 0) && (
                  <div className="mt-2 flex h-6 items-center gap-1.5 px-1.5 text-micro font-medium text-faint">
                    <TriangleAlert className="size-3" />
                    Missing
                  </div>
                )}
                {missing.map(rowWithViews)}
              </>
            )}
          </DropZone>
        </nav>
      </ScrollArea>
    </aside>
  );
}

/** The ⌥ digit a row answers to, over its monogram while ⌥ is held. */
function DigitBadge({ n }: { n: number }) {
  return (
    <span className="absolute -right-1.5 -bottom-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded bg-elevated px-0.5 font-mono text-[9px] leading-none text-text shadow ring-1 ring-border">
      {n}
    </span>
  );
}

/**
 * Under the open project in the rail: its views, one row each, like a
 * folder's contents in a file tree. The one shown is marked; each row says
 * how many it holds, and its key on hover.
 */
export function ProjectViewsList({ place, view }: { place: Place; view: ProjectView | null }) {
  return (
    <nav aria-label={`${place.name} views`} className="mb-1 flex flex-col">
      {PROJECT_VIEWS.map((v) => {
        const Icon = VIEW_ICONS[v];
        const current = v === view;
        return (
          <Link
            key={v}
            to={projectPath(place.place, v)}
            aria-current={current ? "page" : undefined}
            className={cn(
              "group/view relative flex h-6 items-center gap-2 rounded pr-1.5 pl-7 text-left text-label transition-colors",
              current ? "bg-hairline text-text" : "text-muted-foreground hover:bg-hairline hover:text-text",
            )}
          >
            <Icon className="size-3.5 flex-shrink-0 text-faint" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{VIEW_LABELS[v]}</span>
            <span className="text-micro tabular text-faint group-hover/view:hidden">{place.counts[v].toLocaleString()}</span>
            <span className="hidden group-hover/view:inline">
              <Kbd size="xs" tone="muted">{altKey(VIEW_KEYS[v])}</Kbd>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

/** The folded rail's version: every view as an icon under the project's monogram. */
function ProjectViewIcons({ place, view }: { place: Place; view: ProjectView | null }) {
  return (
    <nav aria-label={`${place.name} views`} className="mt-1 flex flex-col items-center gap-0.5">
      {PROJECT_VIEWS.map((v) => {
        const Icon = VIEW_ICONS[v];
        const current = v === view;
        return (
          <Tooltip
            key={v}
            side="right"
            content={
              <span className="flex items-center gap-1.5">
                {VIEW_LABELS[v]} · {place.counts[v].toLocaleString()}
                <Kbd size="xs" tone="muted">{altKey(VIEW_KEYS[v])}</Kbd>
              </span>
            }
          >
            <Link
              to={projectPath(place.place, v)}
              aria-label={VIEW_LABELS[v]}
              aria-current={current ? "page" : undefined}
              className={cn(
                "relative flex size-6 items-center justify-center rounded transition-colors hover:bg-hairline hover:text-text",
                current ? "bg-hairline text-text" : "text-faint",
              )}
            >
              <Icon className="size-3.5" strokeWidth={1.8} />
            </Link>
          </Tooltip>
        );
      })}
    </nav>
  );
}

/** The drag payload a project row carries, so a drop knows it is a project. */
const PROJECT_DRAG = "application/x-geumul-project";

/** A name typed in place: Enter keeps it, Esc (or leaving it empty) doesn't. */
function NameField({
  initial = "",
  placeholder,
  label,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  placeholder: string;
  label: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const submit = () => (name.trim() ? onSubmit(name.trim()) : onCancel());
  return (
    <input
      autoFocus
      value={name}
      onChange={(e) => setName(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") submit();
        if (e.key === "Escape") onCancel();
      }}
      onBlur={submit}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      className="min-w-0 flex-1 bg-transparent text-label text-text placeholder:text-faint focus:outline-none"
    />
  );
}

function InlineNewFolder({ onCreate, onCancel }: { onCreate: (name: string) => void; onCancel: () => void }) {
  return (
    <div className="mb-0.5 flex h-7 items-center gap-2 rounded bg-hairline px-1.5 ring-1 ring-border">
      <Folder className="size-3.5 flex-shrink-0 text-muted-foreground" />
      <NameField placeholder="Folder name" label="New folder name" onSubmit={onCreate} onCancel={onCancel} />
    </div>
  );
}

/**
 * Where a dragged project can land: a folder, to file it there, or the rest
 * of the list, to take it out of its folder. Only a project's drag is accepted.
 */
function DropZone({
  id,
  active,
  onHover,
  onDropProject,
  className = "",
  children,
}: {
  id: string;
  active: boolean;
  onHover: (id: string | null) => void;
  onDropProject: (place: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  const carries = (e: React.DragEvent) => e.dataTransfer.types.includes(PROJECT_DRAG);
  return (
    <div
      onDragOver={(e) => {
        if (!carries(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onHover(id);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onHover(null);
      }}
      onDrop={(e) => {
        const place = e.dataTransfer.getData(PROJECT_DRAG);
        onHover(null);
        if (!place) return;
        e.preventDefault();
        onDropProject(place);
      }}
      className={cn("rounded transition-colors", active && "bg-accent-soft ring-1 ring-accent/40", className)}
    >
      {children}
    </div>
  );
}

/** A folder's row: click to fold it, double-click (or its menu) to rename it. */
function FolderHeader({
  folder,
  count,
  open,
  renaming,
  onToggle,
  onRename,
  onStartRename,
  onCancelRename,
  onOpenAssets,
  onMove,
  onDelete,
}: {
  folder: ProjectFolder;
  count: number;
  open: boolean;
  renaming: boolean;
  onToggle: () => void;
  onRename: (name: string) => void;
  onStartRename: () => void;
  onCancelRename: () => void;
  onOpenAssets: () => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
}) {
  if (renaming) {
    return (
      <div className="flex h-7 items-center gap-1.5 rounded bg-hairline px-1.5 ring-1 ring-border">
        <Folder className="size-3.5 flex-shrink-0 text-muted-foreground" />
        <NameField initial={folder.name} placeholder="Folder name" label="Folder name" onSubmit={onRename} onCancel={onCancelRename} />
      </div>
    );
  }
  const Icon = open ? FolderOpen : Folder;
  return (
    <ContextMenu>
      <ContextMenuTrigger>
        <button
          type="button"
          onClick={onToggle}
          onDoubleClick={onStartRename}
          aria-expanded={open}
          aria-label={`${folder.name} folder, ${count} ${count === 1 ? "project" : "projects"}`}
          className="group flex h-7 w-full items-center gap-1.5 rounded px-1.5 text-left transition-colors hover:bg-hairline"
        >
          <ChevronRight className={cn("size-3 flex-shrink-0 text-faint transition-transform", open && "rotate-90")} />
          <Icon className="size-3.5 flex-shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-label font-medium text-muted-foreground group-hover:text-text">{folder.name}</span>
          <span className="text-micro tabular text-faint">{count}</span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem icon={Library} onClick={onOpenAssets}>
          Assets in this folder
        </ContextMenuItem>
        <ContextMenuItem icon={Pencil} onClick={onStartRename}>
          Rename
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem icon={ArrowUp} onClick={() => onMove(-1)}>
          Move up
        </ContextMenuItem>
        <ContextMenuItem icon={ArrowDown} onClick={() => onMove(1)}>
          Move down
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem icon={FolderMinus} destructive onClick={onDelete}>
          Delete folder (keeps its projects)
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A project's right-click menu: open it, file it in one of your folders, copy its path, or forget it. */
function ProjectContextMenu({
  place,
  onOpen,
  folders,
  onMove,
  onNewFolder,
  onForget,
  children,
}: {
  place: Place;
  onOpen: () => void;
  folders: ProjectFolder[];
  onMove: (place: string, to: string | null) => void;
  onNewFolder: (place: string) => void;
  onForget: (place: Place) => void;
  children: React.ReactElement;
}) {
  const current = folders.find((f) => f.projects.includes(place.place))?.id ?? null;
  return (
    <ContextMenu>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {!place.project.missing && (
          <ContextMenuItem icon={ArrowRight} onClick={onOpen}>
            Open
          </ContextMenuItem>
        )}
        <ContextMenuSub label="Move to folder" icon={FolderInput}>
          {folders.map((f) => (
            <ContextMenuItem key={f.id} icon={f.id === current ? Check : Folder} disabled={f.id === current} onClick={() => onMove(place.place, f.id)}>
              {f.name}
            </ContextMenuItem>
          ))}
          {folders.length > 0 && <ContextMenuSeparator />}
          <ContextMenuItem icon={FolderPlus} onClick={() => onNewFolder(place.place)}>
            New folder…
          </ContextMenuItem>
          {current && (
            <ContextMenuItem icon={FolderMinus} onClick={() => onMove(place.place, null)}>
              Take out of folder
            </ContextMenuItem>
          )}
        </ContextMenuSub>
        {!place.sample && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem icon={Copy} onClick={() => void navigator.clipboard?.writeText(place.project.path)}>
              Copy its folder&apos;s path
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem icon={Trash2} destructive onClick={() => onForget(place)}>
              Forget (keeps its folder)
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
