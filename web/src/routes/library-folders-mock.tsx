// A static mock for the library's folders (the board task "Library: folders,
// the project's real ones"): a project's Library with its real directories in
// a column beside the gallery. The data is made up; the cards are the real
// AssetCard. It lives at /prototype/library-folders, inside the shell, and
// nothing links to it. ?in= picks a folder, ?move=1 shows moving two selected
// assets, ?menu=1 a folder's menu.

import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ChevronDown, ChevronRight, Folder, FolderInput, FolderOpen, FolderPlus, MoreHorizontal, X } from "lucide-react";
import { AssetCard } from "@/components/asset-gallery";
import { EmptyState } from "@/components/empty-state";
import { SearchBox } from "@/components/search-box";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import type { Asset } from "@/lib/asset-model";
import { cn } from "@/lib/utils";

const PROJECT = "furniture-studio";
const NOW = Date.now();

const FILES: [path: string, thumb: string, by: string, agent: boolean, v: number, kb: number][] = [
  ["models/furniture/armchair.glb", "chair-v2", "design", true, 4, 820],
  ["models/furniture/bench.glb", "chair-v1", "julia", false, 1, 200],
  ["models/furniture/chairs/chair.glb", "chair", "design", true, 3, 610],
  ["models/furniture/chairs/stool.glb", "chair-v1", "julia", false, 1, 240],
  ["models/furniture/chairs/office/task-chair.glb", "chair-v2", "design", true, 2, 1210],
  ["models/furniture/lamps/desk-lamp.glb", "lamp", "design", true, 2, 530],
  ["models/furniture/decor/vase.glb", "vase", "formats", true, 1, 300],
  ["models/props/crate.glb", "crate", "coder", true, 1, 180],
  ["models/props/gear.glb", "gear", "coder", true, 2, 410],
  ["models/props/rock.glb", "rock", "research", true, 1, 2300],
  ["models/robots/robot-arm.urdf", "robot-arm", "formats", true, 5, 96],
];
// Folders with nothing in them yet: made in Geumul, or by an agent.
const EMPTY_DIRS = ["models/furniture/tables", "renders/turntables"];

function asset([path, thumb, by, agent, v, kb]: (typeof FILES)[number], i: number): Asset {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return {
    id: `a${i}`,
    name: name.slice(0, name.lastIndexOf(".")),
    path,
    project: PROJECT,
    slug: PROJECT,
    place: PROJECT,
    format: name.slice(name.lastIndexOf(".") + 1),
    tags: [],
    head: { v, hash: "0", by, agent, note: "", at: NOW - (i + 1) * 47 * 60_000, src: null, bytes: kb * 1024 },
    count: v,
    thumb: `/mock/thumbs/${thumb}.png`,
    to: "#",
  } as Asset;
}
const ASSETS = FILES.map(asset);

interface Dir {
  path: string;
  name: string;
  dirs: Dir[];
}

function tree(): Dir {
  const root: Dir = { path: "", name: PROJECT, dirs: [] };
  const add = (path: string) => {
    let at = root;
    for (const part of path.split("/")) {
      const p = at.path ? `${at.path}/${part}` : part;
      let next = at.dirs.find((d) => d.path === p);
      if (!next) at.dirs.push((next = { path: p, name: part, dirs: [] }));
      at = next;
    }
  };
  for (const a of ASSETS) add(a.path.slice(0, a.path.lastIndexOf("/")));
  for (const d of EMPTY_DIRS) add(d);
  const sort = (d: Dir) => {
    d.dirs.sort((x, y) => x.name.localeCompare(y.name));
    d.dirs.forEach(sort);
  };
  sort(root);
  return root;
}

const dirOf = (a: Asset) => a.path.slice(0, a.path.lastIndexOf("/"));
const below = (dir: string) => ASSETS.filter((a) => !dir || a.path.startsWith(`${dir}/`)).length;

function find(d: Dir, path: string): Dir | undefined {
  if (d.path === path) return d;
  for (const c of d.dirs) {
    const f = find(c, path);
    if (f) return f;
  }
}

export function LibraryFoldersMockPage() {
  const [params] = useSearchParams();
  const root = useMemo(() => tree(), []);
  const at = params.get("in") ?? "models/furniture";
  const dir = find(root, at) ?? root;
  const own = ASSETS.filter((a) => dirOf(a) === dir.path);
  const moving = params.get("move") === "1";
  const [selected, setSelected] = useState<Set<string>>(() => new Set(moving ? ["a0", "a1"] : []));
  const [open, setOpen] = useState<Set<string>>(() => new Set(["models", "models/furniture", "models/furniture/chairs", "renders"]));
  const toggle = (p: string) => setOpen((o) => new Set(o.has(p) ? [...o].filter((x) => x !== p) : [...o, p]));
  const parts = dir.path ? dir.path.split("/") : [];

  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>
          <Link to="?in=" className="hover:underline">
            {PROJECT}
          </Link>
          <span className="text-muted-foreground"> / Library</span>
          {parts.map((p, i) => (
            <span key={i} className="text-muted-foreground">
              {" / "}
              <Link to={`?in=${parts.slice(0, i + 1).join("/")}`} className="hover:underline">
                {p}
              </Link>
            </span>
          ))}
        </Crumb>
      </ShellSlot>
      <div className="flex h-full min-h-0 bg-bg">
        <nav aria-label="Folders" className="flex w-56 shrink-0 flex-col border-r border-border bg-surface">
          <div className="flex h-[45px] items-center border-b border-border px-3">
            <span className="text-micro font-medium text-muted-foreground">Folders</span>
            <button type="button" aria-label="New folder" title="New folder" className="ml-auto rounded p-1 text-muted-foreground hover:bg-surface2 hover:text-text">
              <FolderPlus className="size-3.5" />
            </button>
          </div>
          <ul className="flex flex-col py-1">
            <Row d={root} depth={0} at={dir.path} open={open} toggle={toggle} menu={params.get("menu") === "1"} />
          </ul>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-[45px] items-center gap-2 border-b border-border px-3">
            <SearchBox label="Search assets" placeholder={`Search ${dir.name}`} value="" onChange={() => {}} />
            <span className="ml-auto tabular text-micro text-muted-foreground">{below(dir.path)} assets</span>
          </div>
          {selected.size > 0 && (
            <div role="toolbar" aria-label="Selected assets" className="relative flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
              <span className="text-label text-text">{selected.size} selected</span>
              <Button variant="outline" size="xs" className={cn(moving && "border-accent")}>
                <FolderInput className="size-3.5" /> Move to…
              </Button>
              <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setSelected(new Set())}>
                <X className="size-3.5" /> Clear
              </Button>
              {moving && <MovePicker root={root} />}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
            {dir.dirs.length === 0 && own.length === 0 ? (
              <EmptyState icon={FolderOpen} title="No assets yet" />
            ) : (
              <div className="flex flex-col gap-4">
                {dir.dirs.length > 0 && (
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
                    {dir.dirs.map((d) => (
                      <li key={d.path}>
                        <Link to={`?in=${d.path}`} className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-2 hover:border-border2">
                          <Folder className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate text-label text-text">{d.name}</span>
                          <span className="ml-auto tabular text-micro text-faint">{below(d.path) || ""}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {own.length > 0 && (
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
                    {own.map((a) => (
                      <AssetCard
                        key={a.id}
                        a={a}
                        inProject
                        selected={selected.has(a.id)}
                        selecting={selected.size > 0}
                        onSelect={(on) => setSelected((s) => new Set(on ? [...s, a.id] : [...s].filter((x) => x !== a.id)))}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function Row({ d, depth, at, open, toggle, menu }: { d: Dir; depth: number; at: string; open: Set<string>; toggle: (p: string) => void; menu: boolean }) {
  const isOpen = depth === 0 || open.has(d.path);
  const here = d.path === at;
  return (
    <li className="relative">
      <div
        className={cn("group flex h-7 items-center gap-1 pr-2 text-label", here ? "bg-accent-soft text-text" : "text-muted-foreground hover:bg-surface2 hover:text-text")}
        style={{ paddingLeft: 6 + depth * 12 }}
      >
        <button type="button" aria-label={isOpen ? "Hide" : "Show"} onClick={() => toggle(d.path)} className={cn("rounded p-0.5", (d.dirs.length === 0 || depth === 0) && "invisible")}>
          {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        {isOpen && d.dirs.length > 0 ? <FolderOpen className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
        <Link to={`?in=${d.path}`} className="min-w-0 flex-1 truncate">
          {d.name}
        </Link>
        <span className="tabular text-micro text-faint group-hover:hidden">{below(d.path) || ""}</span>
        <MoreHorizontal className={cn("hidden size-3.5 group-hover:block", menu && d.path === "models/furniture/lamps" && "block")} />
      </div>
      {menu && d.path === "models/furniture/lamps" && <FolderMenu />}
      {isOpen && d.dirs.length > 0 && (
        <ul>
          {d.dirs.map((c) => (
            <Row key={c.path} d={c} depth={depth + 1} at={at} open={open} toggle={toggle} menu={menu} />
          ))}
        </ul>
      )}
    </li>
  );
}

function FolderMenu() {
  return (
    <div role="menu" className="absolute top-7 right-2 z-10 flex w-40 flex-col rounded-md border border-border bg-surface py-1 text-label shadow-lg">
      {["New folder", "Rename", "Move to…"].map((l) => (
        <span key={l} role="menuitem" className="px-3 py-1 text-text hover:bg-surface2">
          {l}
        </span>
      ))}
      <span role="menuitem" aria-disabled className="px-3 py-1 text-faint" title="Only an empty folder">
        Delete
      </span>
    </div>
  );
}

function MovePicker({ root }: { root: Dir }) {
  const rows: { d: Dir; depth: number }[] = [];
  const walk = (d: Dir, depth: number) => {
    rows.push({ d, depth });
    d.dirs.forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  return (
    <div role="dialog" aria-label="Move to" className="absolute top-9 left-24 z-10 flex w-64 flex-col rounded-md border border-border bg-surface py-1 text-label shadow-lg">
      {rows.map(({ d, depth }) => (
        <span
          key={d.path}
          className={cn("flex items-center gap-1.5 py-1 pr-3", d.path === "models/furniture/chairs" ? "bg-accent-soft text-text" : "text-text hover:bg-surface2")}
          style={{ paddingLeft: 12 + depth * 12 }}
        >
          <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          {d.name}
        </span>
      ))}
      <span className="mt-1 flex items-center gap-1.5 border-t border-border px-3 pt-1.5 pb-0.5 text-muted-foreground">
        <FolderPlus className="size-3.5" /> New folder
      </span>
    </div>
  );
}
