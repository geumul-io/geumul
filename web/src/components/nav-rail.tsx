// The rail down the left of every page, in the place and manner of
// Mycelium's rooms rail: the three pages, then each project and its scenes.
// Folded, it is a strip of page icons and a monogram per project.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { ChevronDown, ChevronRight, History, Home, Library, MoreHorizontal, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { EmptyNote } from "@/components/empty-state";
import { IconButton, iconButtonClass } from "@/components/ui/icon-button";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { Tooltip } from "@/components/ui/tooltip";
import type { Project } from "@/lib/api";
import { useInbox } from "@/lib/inbox";
import { useProjects } from "@/lib/projects";
import { useStoredState } from "@/lib/stored-state";
import { cn } from "@/lib/utils";

const PAGES = [
  { to: "/", label: "Home", icon: Home, v1: false },
  { to: "/library", label: "Library", icon: Library, v1: true },
  { to: "/history", label: "History", icon: History, v1: true },
] as const;

const ROW = "flex h-7 w-full min-w-0 items-center gap-2 rounded px-1.5 text-label transition-colors";
const rowState = (active: boolean) =>
  active ? "bg-hairline font-medium text-text" : "text-muted-foreground hover:bg-hairline hover:text-text";

export const studioPath = (project: string, scene: string) =>
  `/studio/${encodeURIComponent(project)}/${encodeURIComponent(scene)}`;

interface Props {
  /** Fold to the strip, or open from it. */
  onCollapsedChange: (collapsed: boolean) => void;
  collapsed?: boolean;
}

/** The dot that marks something waiting for Julia. */
export function WaitingDot({ className }: { className?: string }) {
  return <span aria-hidden className={cn("size-1.5 flex-shrink-0 rounded-full bg-accent", className)} />;
}

export function NavRail({ collapsed = false, onCollapsedChange }: Props) {
  const { projects } = useProjects();
  const { waiting } = useInbox();
  if (collapsed) return <RailStrip projects={projects ?? []} onExpand={() => onCollapsedChange(false)} />;

  return (
    <aside aria-label="Navigation" className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface/50">
      <nav aria-label="Pages" className="flex flex-col gap-px px-2 pt-2 pb-1">
        {PAGES.map(({ to, label, icon: Icon, v1 }) => (
          <NavLink key={to} to={to} end className={({ isActive }) => cn(ROW, rowState(isActive))}>
            <Icon className="size-3.5 flex-shrink-0" />
            <span className="truncate">{label}</span>
            {v1 && <span className="ml-auto text-micro text-faint">v1</span>}
            {to === "/" && waiting.length > 0 && (
              <span className="ml-auto text-micro font-medium text-accent tabular" aria-label={`${waiting.length} waiting`}>
                {waiting.length}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="mx-3 my-1 h-px bg-border" />
      <div className="flex h-8 flex-shrink-0 items-center gap-2 px-3">
        <span className="text-micro font-medium text-muted-foreground">Projects</span>
        {projects && <span className="text-micro tabular text-muted-foreground">{projects.length}</span>}
        <IconButton label="Fold the rail" keys="[" className="ml-auto" onClick={() => onCollapsedChange(true)}>
          <PanelLeftClose />
        </IconButton>
      </div>
      <nav aria-label="Projects" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {projects && projects.length === 0 && <EmptyNote className="px-1.5 py-1">No projects yet.</EmptyNote>}
        {projects?.map((p) => <ProjectRows key={p.slug} project={p} />)}
      </nav>
    </aside>
  );
}

function ProjectRows({ project }: { project: Project }) {
  const [folded, setFolded] = useStoredState<string[]>("geumul:rail-folded", []);
  const open = !folded.includes(project.slug);
  const toggle = () =>
    setFolded((f) => (open ? [...f, project.slug] : f.filter((s) => s !== project.slug)));
  const { pathname } = useLocation();
  const { waitingFor } = useInbox();

  if (project.missing) return <MissingProject project={project} />;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div>
      <button type="button" onClick={toggle} aria-expanded={open} className={cn(ROW, rowState(false))}>
        <Chevron className="size-3.5 flex-shrink-0" />
        <span className="truncate text-text">{project.name}</span>
      </button>
      {open && (
        <ul>
          {project.scenes.map((scene) => {
            const to = studioPath(project.slug, scene);
            const active = pathname === to || pathname.startsWith(to + "/");
            return (
              <li key={scene}>
                <Link to={to} aria-current={active ? "page" : undefined} className={cn(ROW, "pl-7", rowState(active))}>
                  <span className="truncate">{scene}</span>
                  {waitingFor(project.slug, scene) && (
                    <span className="ml-auto flex items-center" title="Waiting for you">
                      <WaitingDot />
                      <span className="sr-only">waiting for you</span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** A project whose folder is gone: greyed, with Forget in its menu. */
function MissingProject({ project }: { project: Project }) {
  const { forget } = useProjects();
  const [menu, setMenu] = useState(false);
  return (
    <div
      className="group relative"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu(true);
      }}
    >
      <Tooltip content={`${project.path} is gone`}>
        <div className={cn(ROW, "pl-7 text-faint")}>
          <span className="truncate">{project.name}</span>
          <span className="flex-shrink-0 text-micro">(missing)</span>
        </div>
      </Tooltip>
      <button
        type="button"
        aria-label={`More for ${project.name}`}
        onClick={() => setMenu((m) => !m)}
        className={iconButtonClass("sm", "absolute top-0.5 right-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
      >
        <MoreHorizontal />
      </button>
      {menu && (
        <Menu onClose={() => setMenu(false)}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              void forget(project.slug);
            }}
            className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-label text-text hover:bg-hairline"
          >
            Forget
          </button>
        </Menu>
      )}
    </div>
  );
}

function Menu({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="menu"
      className="absolute top-full right-0 z-30 mt-0.5 w-36 rounded-lg border border-border bg-elevated p-1 shadow-xl"
    >
      {children}
    </div>
  );
}

/** The folded rail: page icons, then a monogram per project. */
function RailStrip({ projects, onExpand }: { projects: Project[]; onExpand: () => void }) {
  const { waiting } = useInbox();
  return (
    <aside aria-label="Navigation" className="flex w-full flex-col items-center gap-1 overflow-y-auto bg-surface/50 py-2">
      <IconButton label="Open the rail" keys="[" onClick={onExpand}>
        <PanelLeftOpen />
      </IconButton>
      {PAGES.map(({ to, label, icon: Icon }) => (
        <Tooltip key={to} content={label} side="right">
          <NavLink
            to={to}
            end
            aria-label={label}
            className={({ isActive }) => iconButtonClass("md", isActive ? "bg-hairline text-text" : "")}
          >
            <Icon />
          </NavLink>
        </Tooltip>
      ))}
      {projects.length > 0 && <div className="my-1 h-px w-6 bg-border" />}
      {projects.map((p) => (
        <Tooltip key={p.slug} content={p.missing ? `${p.name} (missing)` : p.name} side="right">
          <button type="button" aria-label={p.name} onClick={onExpand} className={cn("relative rounded-md", p.missing && "opacity-40")}>
            <RoomAvatar name={p.name} className="size-7 rounded-md" />
            {waiting.some((i) => i.project === p.slug) && <WaitingDot className="absolute -top-0.5 -right-0.5 size-2 ring-2 ring-surface" />}
          </button>
        </Tooltip>
      ))}
    </aside>
  );
}
