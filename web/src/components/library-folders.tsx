// A project's Library with its folders: the project's real directories in a
// column beside the gallery (lib/library-folders.ts). Picking one shows its
// own folders, then the assets directly in it; a search searches everything
// below it. Folders and cards drag onto a folder to move there; a selection
// moves with Move to…; a folder's menu (right-click, or …) makes a folder in
// it, renames it, moves it, or deletes it when it's empty. Each is a write on
// the routes `geumul mv` uses, so the files move on disk and scenes follow.

import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ChevronDown, ChevronRight, Folder, FolderInput, FolderOpen, FolderPlus, MoreHorizontal, Pencil, Trash2, X } from "lucide-react";
import { ASSET_PATHS, AssetGallery, NoAssets } from "@/components/asset-gallery";
import { EmptyState } from "@/components/empty-state";
import { NameField } from "@/components/projects-sidebar";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger, itemClass } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { iconButtonClass } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Asset } from "@/lib/asset-model";
import {
  deleteFolder,
  dirOf,
  findDir,
  flatten,
  folderTree,
  makeFolder,
  moveInto,
  moveSaying,
  moveTo,
  undoMove,
  under,
  type MoveResult,
  useFolders,
  type Dir,
} from "@/lib/library-folders";
import type { Place } from "@/lib/places";
import { cn } from "@/lib/utils";
import { HideColumnButton, RailStrip } from "@/components/rail-strip";
import { RailSheet } from "@/components/rail-sheet";
import { foldersFoldWidth } from "@/lib/panel-layout";
import { useHideWhenNarrow, useSideColumn, useSideColumns } from "@/lib/side-columns";
import { useStoredState } from "@/lib/stored-state";
import { useSheetLayout } from "@/lib/use-viewport";

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** The folder a Library link opens: `?in=models/furniture`; the top is no `in`. */
export function folderLink(path: string): string {
  return path ? `?in=${encodeURIComponent(path)}` : "?";
}

interface Props {
  place: Place;
  assets: Asset[];
  places: Place[];
  loading: boolean;
  errors: string[];
}

export function ProjectLibrary({ place, assets, places, loading, errors }: Props) {
  const slug = place.project.slug;
  const [params] = useSearchParams();
  const own = useMemo(() => assets.filter((a) => a.place === place.place), [assets, place.place]);
  const changed = useMemo(() => own.map((a) => a.path).sort().join("\n"), [own]);
  const { folders, reload } = useFolders(slug, changed);
  const tree = useMemo(() => folderTree(place.name, folders ?? [], own), [place.name, folders, own]);
  const dir = findDir(tree, params.get("in") ?? "") ?? tree;
  const [error, setError] = useState<string | null>(null);
  // the last move, said, with its Undo (an undo's own line has none)
  const [moved, setMoved] = useState<{ text: string; move?: string } | null>(null);
  const [moving, setMoving] = useState<{ paths: string[]; done?: () => void } | null>(null);
  // Folders folds to its icon, as every side column does (lib/side-columns.tsx); remembered for every project.
  const [foldersOpen, setFoldersOpen] = useStoredState("geumul:folders-open", true);
  const threadsOpen = useSideColumns("right").some((c) => c.id === "threads" && c.open);
  useHideWhenNarrow(foldersFoldWidth(threadsOpen), foldersOpen, setFoldersOpen);
  useSideColumn({ id: "folders", side: "left", label: "Folders", icon: Folder, open: foldersOpen, setOpen: setFoldersOpen });
  const sheet = useSheetLayout();

  // Each write: the server's own sentence when it refuses, and the folders read again either way.
  const run = async (write: Promise<unknown>, done?: () => void) => {
    setError(null);
    setMoved(null);
    try {
      const got = await write;
      if (got && typeof got === "object" && "move" in got) {
        const r = got as MoveResult;
        setMoved({ text: moveSaying(r, place.name), move: r.undoes ? undefined : r.move });
      }
      done?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      reload();
    }
  };

  const tiles =
    dir.dirs.length > 0 ? (
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3" aria-label="Folders in it">
        {dir.dirs.map((d) => (
          <li key={d.path}>
            <DropTarget onDropPaths={(paths) => void run(moveInto(slug, paths, d.path))} into={d.path}>
              {(over) => (
                <Link
                  to={folderLink(d.path)}
                  draggable
                  onDragStart={(e) => dragPaths(e, [d.path])}
                  className={cn("flex items-center gap-2 rounded-lg border bg-surface px-2.5 py-2 hover:border-border2", over ? "border-accent ring-1 ring-accent" : "border-border")}
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-label text-text">{d.name}</span>
                  <span className="ml-auto tabular text-micro text-faint">{d.count || ""}</span>
                </Link>
              )}
            </DropTarget>
          </li>
        ))}
      </ul>
    ) : null;

  const empty =
    own.length === 0 && dir.path === "" ? (
      <NoAssets errors={errors} where={place.name} />
    ) : dir.dirs.length > 0 ? null : (
      <EmptyState icon={FolderOpen} title="No assets yet" size="sm" />
    );

  const column = (
    <FolderColumn slug={slug} tree={tree} at={dir.path} run={run} onMove={(path) => setMoving({ paths: [path] })} onHide={() => setFoldersOpen(false)} sheet={sheet} />
  );
  return (
    <div className="flex h-full min-h-0 bg-bg">
      {foldersOpen && !sheet ? (
        column
      ) : (
        <RailStrip side="left" label="Folders" items={[{ id: "folders", label: "Folders", icon: Folder, open: foldersOpen, onClick: () => setFoldersOpen(!foldersOpen) }]} onShowAll={() => setFoldersOpen(true)} />
      )}
      <RailSheet open={sheet && foldersOpen} onClose={() => setFoldersOpen(false)} side="left" label="Folders" strips={2}>
        {column}
      </RailSheet>
      <div className="flex min-w-0 flex-1 flex-col">
        {error && (
          <p role="alert" className="flex items-center gap-2 border-b border-border bg-red/5 px-3 py-1.5 text-label text-red">
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setError(null)} className={iconButtonClass("sm")}>
              <X className="size-3.5" />
            </button>
          </p>
        )}
        {moved && (
          <p role="status" className="flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-label text-text">
            <span className="min-w-0 flex-1 truncate">{moved.text}</span>
            {moved.move && (
              <Button variant="outline" size="xs" onClick={() => void run(undoMove(slug, moved.move!))}>
                Undo
              </Button>
            )}
            <button type="button" aria-label="Dismiss" onClick={() => setMoved(null)} className={iconButtonClass("sm")}>
              <X className="size-3.5" />
            </button>
          </p>
        )}
        <div className="min-h-0 flex-1">
          <AssetGallery
            key={dir.path}
            assets={assets}
            places={places}
            where={{ project: place.place }}
            loading={loading}
            dir={dir.path}
            before={tiles}
            empty={empty}
            draggable
            actions={(chosen, clear) => (
              <Button variant="outline" size="xs" onClick={() => setMoving({ paths: chosen.map((a) => a.path), done: clear })}>
                <FolderInput className="size-3.5" /> Move to…
              </Button>
            )}
          />
        </div>
      </div>
      {moving && (
        <MoveDialog
          tree={tree}
          paths={moving.paths}
          onClose={() => setMoving(null)}
          onPick={(to) => {
            const { paths, done } = moving;
            setMoving(null);
            void run(moveInto(slug, paths, to), done);
          }}
        />
      )}
    </div>
  );
}

function dragPaths(e: React.DragEvent, paths: string[]) {
  e.dataTransfer.setData(ASSET_PATHS, JSON.stringify(paths));
  e.dataTransfer.effectAllowed = "move";
}

/** Where dragged cards or folders can land: a folder. What's already there, or the folder itself, isn't taken. */
function DropTarget({ into, onDropPaths, children }: { into: string; onDropPaths: (paths: string[]) => void; children: (over: boolean) => React.ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(ASSET_PATHS)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData(ASSET_PATHS);
        if (!raw) return;
        e.preventDefault();
        const paths = (JSON.parse(raw) as string[]).filter((p) => dirOf(p) !== into && !under(into, p));
        if (paths.length > 0) onDropPaths(paths);
      }}
    >
      {children(over)}
    </div>
  );
}

interface ColumnProps {
  slug: string;
  tree: Dir;
  at: string;
  run: (write: Promise<unknown>) => Promise<void>;
  onMove: (path: string) => void;
  onHide: () => void;
  /** Drawn over the page, in a sheet as wide as it is: not the column's own width. */
  sheet?: boolean;
}

function FolderColumn({ slug, tree, at, run, onMove, onHide, sheet = false }: ColumnProps) {
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  const [making, setMaking] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const toggle = (path: string) => setShut((s) => (s.has(path) ? new Set([...s].filter((x) => x !== path)) : new Set([...s, path])));
  const row = {
    slug,
    at,
    shut,
    making,
    renaming,
    toggle,
    onNew: (path: string) => {
      setShut((s) => new Set([...s].filter((x) => x !== path)));
      setMaking(path);
    },
    onMade: (path: string | null) => {
      setMaking(null);
      if (path) void run(makeFolder(slug, path));
    },
    onRename: setRenaming,
    onRenamed: (d: Dir, name: string | null) => {
      setRenaming(null);
      if (name && name !== d.name) void run(moveTo(slug, d.path, join(dirOf(d.path), name)));
    },
    onMove,
    onDelete: (d: Dir) => void run(deleteFolder(slug, d.path)),
    onDropPaths: (paths: string[], into: string) => void run(moveInto(slug, paths, into)),
  };
  return (
    <nav aria-label="Folders" className={cn("flex shrink-0 flex-col bg-surface/50", sheet ? "min-h-0 flex-1" : "w-56 border-r border-border")}>
      <div className="flex items-center gap-0.5 border-b border-border py-2 pr-2 pl-3">
        <span className="flex h-7 items-center text-micro font-medium text-muted-foreground">Folders</span>
        <button type="button" aria-label="New folder" title="New folder" onClick={() => row.onNew(at)} className={iconButtonClass("sm", "ml-auto")}>
          <FolderPlus className="size-3.5" />
        </button>
        <HideColumnButton side="left" label="Folders" onClick={onHide} />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <ul className="flex flex-col py-1">
          <Row d={tree} depth={0} {...row} />
        </ul>
      </ScrollArea>
    </nav>
  );
}

interface RowProps {
  d: Dir;
  depth: number;
  slug: string;
  at: string;
  shut: Set<string>;
  making: string | null;
  renaming: string | null;
  toggle: (path: string) => void;
  onNew: (path: string) => void;
  onMade: (path: string | null) => void;
  onRename: (path: string) => void;
  onRenamed: (d: Dir, name: string | null) => void;
  onMove: (path: string) => void;
  onDelete: (d: Dir) => void;
  onDropPaths: (paths: string[], into: string) => void;
}

function Row(props: RowProps) {
  const { d, depth, at, shut, making, renaming, toggle, onMade, onRenamed, onDropPaths } = props;
  const top = depth === 0;
  // a folder is open unless closed by hand; the one picked, and those above it, always are
  const open = top || !shut.has(d.path) || (at !== d.path && under(at, d.path));
  const here = d.path === at;
  const pad = { paddingLeft: 6 + depth * 12 };
  return (
    <li>
      <ContextMenu>
        <ContextMenuTrigger>
          <DropTarget into={d.path} onDropPaths={(paths) => onDropPaths(paths, d.path)}>
            {(over) => (
              <div
                className={cn(
                  "group flex h-7 items-center gap-1 pr-1.5 text-label",
                  here ? "bg-accent-soft text-text" : "text-muted-foreground hover:bg-hairline hover:text-text",
                  over && "ring-1 ring-accent ring-inset",
                )}
                style={pad}
              >
                <button
                  type="button"
                  aria-label={open ? `Hide ${d.name}'s folders` : `Show ${d.name}'s folders`}
                  onClick={() => toggle(d.path)}
                  className={cn("rounded p-0.5", (top || d.dirs.length === 0) && "invisible")}
                >
                  {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                </button>
                {open && d.dirs.length > 0 ? <FolderOpen className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
                {renaming === d.path ? (
                  <NameField initial={d.name} placeholder="Folder name" label="Folder name" onSubmit={(n) => onRenamed(d, n)} onCancel={() => onRenamed(d, null)} />
                ) : (
                  <Link
                    to={folderLink(d.path)}
                    draggable={!top}
                    onDragStart={(e) => dragPaths(e, [d.path])}
                    aria-current={here ? "page" : undefined}
                    className="min-w-0 flex-1 truncate"
                  >
                    {d.name}
                  </Link>
                )}
                <span className="tabular text-micro text-faint group-hover:hidden">{d.count || ""}</span>
                <FolderMenuButton {...props} />
              </div>
            )}
          </DropTarget>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {menuItems(props).map((item, i) =>
            item === "-" ? (
              <ContextMenuSeparator key={i} />
            ) : (
              <ContextMenuItem key={item.label} icon={item.icon} destructive={item.destructive} disabled={item.disabled} onClick={item.run}>
                {item.label}
              </ContextMenuItem>
            ),
          )}
        </ContextMenuContent>
      </ContextMenu>
      {open && (d.dirs.length > 0 || making === d.path) && (
        <ul>
          {making === d.path && (
            <li className="flex h-7 items-center gap-1 pr-1.5" style={{ paddingLeft: 6 + (depth + 1) * 12 + 18 }}>
              <Folder className="size-3.5 shrink-0 text-muted-foreground" />
              <NameField placeholder="Folder name" label="New folder name" onSubmit={(n) => onMade(join(d.path, n))} onCancel={() => onMade(null)} />
            </li>
          )}
          {d.dirs.map((c) => (
            <Row key={c.path} {...props} d={c} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

type Item = { label: string; icon: typeof Folder; run: () => void; disabled?: boolean; destructive?: boolean } | "-";

/** A folder's menu: the same from right-click and from its … button. */
function menuItems({ d, depth, onNew, onRename, onMove, onDelete }: RowProps): Item[] {
  const items: Item[] = [{ label: "New folder", icon: FolderPlus, run: () => onNew(d.path) }];
  if (depth === 0) return items;
  return [
    ...items,
    { label: "Rename", icon: Pencil, run: () => onRename(d.path) },
    { label: "Move to…", icon: FolderInput, run: () => onMove(d.path) },
    "-",
    { label: "Delete", icon: Trash2, run: () => onDelete(d), disabled: !d.empty, destructive: true },
  ];
}

function FolderMenuButton(props: RowProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${props.d.name}: more`}
        className={cn("hidden rounded p-0.5 text-muted-foreground hover:text-text group-hover:block", open && "block")}
      >
        <MoreHorizontal className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className="w-44 rounded-lg p-1">
        {menuItems(props).map((item, i) =>
          item === "-" ? (
            <div key={i} className="my-1 h-px bg-border" />
          ) : (
            <button
              key={item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.run();
              }}
              className={cn(itemClass, "hover:bg-hairline disabled:pointer-events-none disabled:opacity-50", item.destructive && "text-red hover:bg-red/10")}
            >
              <item.icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
            </button>
          ),
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Move to…: the project's folders, top first. Where it is now, and a folder into itself, can't be picked. */
function MoveDialog({ tree, paths, onPick, onClose }: { tree: Dir; paths: string[]; onPick: (to: string) => void; onClose: () => void }) {
  const from = new Set(paths.map(dirOf));
  const blocked = (d: Dir) => (from.size === 1 && from.has(d.path)) || paths.some((p) => under(d.path, p));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[70vh] w-80 flex-col gap-0 overflow-hidden p-0">
        <DialogTitle className="border-b border-border px-4 py-3 text-label font-medium text-text">Move to</DialogTitle>
        <ScrollArea className="min-h-0 flex-1">
          <ul className="flex flex-col py-1">
            {flatten(tree).map(({ dir: d, depth }) => (
              <li key={d.path}>
                <button
                  type="button"
                  disabled={blocked(d)}
                  onClick={() => onPick(d.path)}
                  className="flex h-7 w-full items-center gap-1.5 pr-3 text-left text-label text-text hover:bg-hairline disabled:pointer-events-none disabled:text-faint"
                  style={{ paddingLeft: 12 + depth * 12 }}
                >
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{d.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
