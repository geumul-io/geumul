// SKETCH, for Julia to pick from: three layouts of a small floating toolbar
// over the 3D model viewer, chosen with ?toolbar=a|b|c. Every button does what
// its key does (the same calls the viewer's key actions make) and shows that
// key, from the keymap. Each folds down to one button. Once one is picked it's
// built properly and the other two go.
//
//   a, "hotbar":  one row along the bottom, keys printed under the icons.
//   b, "rail":    a column down the left edge; the views open to the side.
//   c, "menus":   four small menus in the top right (Camera, View, Look, Tools).

import {
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Eye,
  Focus,
  Footprints,
  Grid3x3,
  Info,
  Maximize,
  Ruler,
  SlidersHorizontal,
  Video,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { KbdChord } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { VIEW_ANGLES } from "@/viewer/camera-rig";
import type { ModelView, ViewStyle } from "@/viewer/model-view";

export type ToolbarLayout = "a" | "b" | "c";
export const isToolbarLayout = (s: string | null): s is ToolbarLayout => s === "a" || s === "b" || s === "c";

export interface ToolbarApi {
  view: () => ModelView | null;
  style: ViewStyle;
  styles: { id: ViewStyle; label: string }[];
  setStyle: (s: ViewStyle) => void;
  measuring: boolean;
  setMeasuring: (on: boolean) => void;
  /** Measuring is off while comparing. */
  canMeasure: boolean;
  inspect: () => void;
}

interface Tool {
  id: string;
  /** The keymap action, for its key. */
  action: string;
  /** For a key shared by several (1–4): which one. */
  chord?: string;
  label: string;
  icon: LucideIcon | string;
  on?: boolean;
  disabled?: boolean;
  run: () => void;
}

/** The toolbar's buttons, in its groups; the same in every layout. */
function useTools(api: ToolbarApi): { groups: { name: string; tools: Tool[] }[]; nextStyle: () => void } {
  // The model view isn't React state: redraw after a click to show what changed (ortho, grid).
  const [, redraw] = useState(0);
  const m = api.view;
  const did = (f: () => void) => () => {
    f();
    redraw((n) => n + 1);
  };
  const nextStyle = () => api.setStyle(api.styles[(api.styles.findIndex((s) => s.id === api.style) + 1) % api.styles.length].id);
  const views = ["Front", "Right", "Top", "Iso"].map(
    (label, i): Tool => ({ id: `view${i + 1}`, action: "camera.view", chord: String(i + 1), label, icon: label === "Iso" ? "3D" : label[0], run: () => m()?.rig.view(VIEW_ANGLES[i]) }),
  );
  return {
    nextStyle,
    groups: [
      {
        name: "Camera",
        tools: [
          { id: "frame", action: "camera.frame", label: "Frame the model", icon: Focus, run: () => m()?.frame() },
          { id: "frameAll", action: "camera.frameAll", label: "Frame everything", icon: Maximize, run: () => m()?.frameAll(true) },
          { id: "walk", action: "camera.walk", label: "Walk: look with the mouse, WASD to move (Esc stops)", icon: Footprints, run: () => m()?.walk() },
        ],
      },
      {
        name: "View",
        tools: [...views, { id: "ortho", action: "camera.ortho", label: "Flat (orthographic)", icon: Box, on: !!m()?.rig.ortho, run: did(() => m()?.rig.toggleOrtho()) }],
      },
      {
        name: "Look",
        tools: [
          { id: "style", action: "look.style", label: `Look: ${api.styles.find((s) => s.id === api.style)?.label} (next: ${api.styles[(api.styles.findIndex((s) => s.id === api.style) + 1) % api.styles.length].label})`, icon: Eye, on: api.style !== "shaded", run: nextStyle },
          { id: "grid", action: "look.grid", label: "Grid", icon: Grid3x3, on: !!m()?.gridShown, run: did(() => m()?.setGrid(!m()!.gridShown)) },
        ],
      },
      {
        name: "Tools",
        tools: [
          { id: "measure", action: "tool.measure", label: "Measure: click two points", icon: Ruler, on: api.measuring, disabled: !api.canMeasure, run: () => api.setMeasuring(!api.measuring) },
          { id: "inspect", action: "panel.inspect", label: "Inspect", icon: Info, run: api.inspect },
        ],
      },
    ],
  };
}

function Glyph({ icon, className }: { icon: Tool["icon"]; className?: string }) {
  if (typeof icon === "string") return <span className={cn("font-mono text-[11px] leading-none font-semibold", className)}>{icon}</span>;
  const I = icon;
  return <I className={cn("size-4", className)} />;
}

const Key = ({ tool, className }: { tool: Tool; className?: string }) => <KbdChord size="xs" tone="default" action={tool.chord ? undefined : tool.action} chord={tool.chord} className={className} />;

/** Folded, every layout is this one button. */
function Folded({ onOpen, className }: { onOpen: () => void; className?: string }) {
  return (
    <Tooltip content="Show the toolbar" side="top">
      <button
        type="button"
        aria-label="Show the toolbar"
        onClick={onOpen}
        className={cn("flex size-9 items-center justify-center rounded-full border border-border bg-bg/90 text-muted-foreground shadow-md backdrop-blur hover:text-text", className)}
      >
        <SlidersHorizontal className="size-4" />
      </button>
    </Tooltip>
  );
}

const shell = "border border-border bg-bg/90 shadow-md backdrop-blur";
const pressed = "bg-accent-soft text-accent";

export function ViewerToolbar({ layout, api }: { layout: ToolbarLayout; api: ToolbarApi }) {
  const [open, setOpen] = useState(true);
  const { groups } = useTools(api);
  if (layout === "a") return <Hotbar groups={groups} open={open} setOpen={setOpen} />;
  if (layout === "b") return <Rail groups={groups} open={open} setOpen={setOpen} />;
  return <Menus groups={groups} open={open} setOpen={setOpen} />;
}

type LayoutProps = { groups: { name: string; tools: Tool[] }[]; open: boolean; setOpen: (o: boolean) => void };

// ---------- a: the hotbar ----------

function Hotbar({ groups, open, setOpen }: LayoutProps) {
  if (!open) return <Folded onOpen={() => setOpen(true)} className="absolute bottom-3 left-1/2 -translate-x-1/2" />;
  return (
    <div role="toolbar" aria-label="Viewer" className={cn("absolute bottom-3 left-1/2 flex -translate-x-1/2 items-stretch gap-0.5 rounded-xl p-1", shell)}>
      {groups.map((g, gi) => (
        <div key={g.name} className={cn("flex items-stretch gap-0.5", gi > 0 && "border-l border-border pl-1 ml-0.5")}>
          {g.tools.map((t) => (
            <Tooltip key={t.id} content={t.label} side="top">
              <button
                type="button"
                aria-label={t.label}
                aria-pressed={t.on}
                disabled={t.disabled}
                onClick={t.run}
                className={cn("flex w-9 flex-col items-center gap-1 rounded-lg pt-1.5 pb-1 text-muted-foreground hover:bg-surface hover:text-text disabled:opacity-40", t.on && pressed)}
              >
                <span className="flex h-4 items-center">
                  <Glyph icon={t.icon} />
                </span>
                <Key tool={t} className="h-3.5 min-w-3.5 px-0.5 text-[9px]" />
              </button>
            </Tooltip>
          ))}
        </div>
      ))}
      <button type="button" aria-label="Fold the toolbar" onClick={() => setOpen(false)} className="ml-0.5 flex w-6 items-center justify-center rounded-lg border-l border-border text-faint hover:text-text">
        <ChevronDown className="size-3.5" />
      </button>
    </div>
  );
}

// ---------- b: the rail ----------

function Rail({ groups, open, setOpen }: LayoutProps) {
  const [views, setViews] = useState(false);
  if (!open) return <Folded onOpen={() => setOpen(true)} className="absolute top-3 left-3" />;
  const view = groups.find((g) => g.name === "View")!;
  return (
    <div role="toolbar" aria-label="Viewer" aria-orientation="vertical" className={cn("absolute top-3 left-3 flex flex-col items-center gap-0.5 rounded-xl p-1", shell)}>
      <button type="button" aria-label="Fold the toolbar" onClick={() => setOpen(false)} className="flex h-5 w-8 items-center justify-center text-faint hover:text-text">
        <ChevronUp className="size-3.5" />
      </button>
      {groups.map((g) => (
        <div key={g.name} className="flex flex-col items-center gap-0.5 border-t border-border pt-1">
          {g === view ? (
            <Flyout open={views} setOpen={setViews} side="right" button={<RailButton tool={{ id: "views", action: "camera.view", chord: "1", label: "Views: front, right, top, iso", icon: Video, on: views, run: () => setViews(!views) }} hideKey />}>
              <div className="grid grid-cols-5 gap-1 p-1">
                {g.tools.map((t) => (
                  <button key={t.id} type="button" aria-label={t.label} aria-pressed={t.on} onClick={t.run}
                    className={cn("flex w-11 flex-col items-center gap-1 rounded-md py-1.5 text-micro text-muted-foreground hover:bg-surface hover:text-text", t.on && pressed)}>
                    <Glyph icon={t.icon} />
                    <span>{t.id === "ortho" ? "Flat" : t.label}</span>
                    <Key tool={t} />
                  </button>
                ))}
              </div>
            </Flyout>
          ) : (
            g.tools.map((t) => <RailButton key={t.id} tool={t} />)
          )}
        </div>
      ))}
    </div>
  );
}

function RailButton({ tool: t, hideKey }: { tool: Tool; hideKey?: boolean }) {
  return (
    <Tooltip content={<span className="flex items-center gap-2">{t.label}{!hideKey && <Key tool={t} />}</span>} side="right">
      <button type="button" aria-label={t.label} aria-pressed={t.on} disabled={t.disabled} onClick={t.run}
        className={cn("relative flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface hover:text-text disabled:opacity-40", t.on && pressed)}>
        <Glyph icon={t.icon} />
        {!hideKey && <Key tool={t} className="absolute right-0 bottom-0 h-3 min-w-3 border-0 bg-transparent px-0.5 text-[8px] text-faint" />}
      </button>
    </Tooltip>
  );
}

// ---------- c: the menus ----------

const MENU_ICON: Record<string, LucideIcon> = { Camera: Video, View: Box, Look: Eye, Tools: Wrench };

function Menus({ groups, open, setOpen }: LayoutProps) {
  const [shown, setShown] = useState<string>();
  if (!open) return <Folded onOpen={() => setOpen(true)} className="absolute top-3 right-3" />;
  return (
    <div role="toolbar" aria-label="Viewer" className={cn("absolute top-3 right-3 flex items-center gap-0.5 rounded-lg p-0.5", shell)}>
      {groups.map((g) => {
        const I = MENU_ICON[g.name];
        return (
          <Flyout key={g.name} open={shown === g.name} setOpen={(o) => setShown(o ? g.name : undefined)} side="below"
            button={
              <button type="button" aria-expanded={shown === g.name} onClick={() => setShown(shown === g.name ? undefined : g.name)}
                className={cn("flex h-7 items-center gap-1 rounded-md px-2 text-label text-muted-foreground hover:bg-surface hover:text-text", shown === g.name && "bg-surface text-text")}>
                <I className="size-3.5" />
                {g.name}
                <ChevronDown className="size-3 text-faint" />
              </button>
            }>
            <ul className="flex min-w-52 flex-col py-1">
              {g.tools.map((t) => (
                <li key={t.id}>
                  <button type="button" aria-pressed={t.on} disabled={t.disabled} onClick={() => { t.run(); if (!t.on) setShown(undefined); }}
                    className={cn("flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left text-label text-text hover:bg-surface disabled:opacity-40", t.on && "text-accent")}>
                    <span className="flex w-4 justify-center text-muted-foreground">{typeof t.icon !== "string" && <Glyph icon={t.icon} className={cn(t.on && "text-accent")} />}</span>
                    <span className="min-w-0 flex-1 truncate">{t.id.startsWith("view") ? t.label : t.label.split(":")[0]}</span>
                    <Key tool={t} />
                  </button>
                </li>
              ))}
            </ul>
          </Flyout>
        );
      })}
      <button type="button" aria-label="Fold the toolbar" onClick={() => setOpen(false)} className="flex h-7 w-6 items-center justify-center rounded-md text-faint hover:text-text">
        <ChevronLeft className="size-3.5 rotate-180" />
      </button>
    </div>
  );
}

// ---------- a flyout: open on click, closed by a click elsewhere or Esc ----------

function Flyout({ open, setOpen, side, button, children }: { open: boolean; setOpen: (o: boolean) => void; side: "right" | "below"; button: ReactNode; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!el.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open, setOpen]);
  return (
    <div ref={el} className="relative">
      {button}
      {open && (
        <div role="menu" className={cn("absolute z-20 w-max rounded-lg", shell, side === "right" ? "top-0 left-full ml-2" : "top-full right-0 mt-1.5")}>
          {children}
        </div>
      )}
    </div>
  );
}
