// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: reads geumul's theme provider instead of next-themes;
// the "Yours" group is the theme Mycelium uses on this machine; the command
// palette entries and the link to theme settings are gone (geumul has neither).

import { useEffect, useMemo, useRef, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { IconButton } from "@/components/ui/icon-button";
import { CUSTOM_THEME } from "@/lib/custom-themes";
import { SYSTEM, THEMES, type ThemeMode } from "@/lib/themes";
import { endPreview, previewTheme } from "@/lib/theme-preview";

interface Option {
  /** The theme id, or the custom theme's own id for one of yours. */
  value: string;
  label: string;
  mode: ThemeMode;
  custom?: boolean;
}

/** A theme's icon: a moon for a dark one, a sun for a light one. */
function ModeIcon({ mode }: { mode: ThemeMode }) {
  return mode === "dark" ? <Moon className="size-4" /> : <Sun className="size-4" />;
}

export function ThemeToggle() {
  const { theme, mode, setTheme, custom } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // What you hover is shown (painted, not saved: `lib/theme-preview`); what you
  // click is kept. Closing the menu any way but a click takes the preview off.
  const close = () => {
    endPreview();
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        endPreview();
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      endPreview();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  // Leaving the page with a preview up mustn't leave it painted.
  useEffect(() => endPreview, []);

  const groups = useMemo<[string, Option[]][]>(() => {
    const builtIn = (mode: ThemeMode) =>
      THEMES.filter((t) => t.mode === mode).map((t) => ({ value: t.id, label: t.label, mode }));
    const yours = custom ? [{ value: custom.id, label: custom.name, mode: custom.mode, custom: true }] : [];
    return [
      ["Light", builtIn("light")],
      ["Dark", builtIn("dark")],
      ["Yours", yours],
    ];
  }, [custom]);

  const pick = (option: Option) => setTheme(option.custom ? CUSTOM_THEME : option.value);
  /** Show ``option`` while it's hovered or focused. */
  const preview = (option: Option | typeof SYSTEM) => {
    if (option === SYSTEM || !option.custom) previewTheme(option === SYSTEM ? SYSTEM : option.value);
    else if (custom) previewTheme(custom);
  };
  /** Keep it: the one choice that's saved. */
  const choose = (option: Option | typeof SYSTEM) => {
    endPreview();
    if (option === SYSTEM) setTheme(SYSTEM);
    else pick(option);
    setOpen(false);
  };
  /** Focus leaving the menu ends a preview, as the pointer leaving does. */
  const onBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) endPreview();
  };
  // The menu marks the chosen theme; a preview never changes it.
  const isShowing = (option: Option) => (option.custom ? theme === CUSTOM_THEME : theme === option.value);


  const row = (selected: boolean) =>
    `flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-label transition-colors hover:bg-surface ${
      selected ? "text-accent" : "text-muted-foreground"
    }`;

  return (
    <div ref={ref} className="relative">
      <IconButton
        label="Theme"
        size="md"
        side="bottom"
        pressed={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <ModeIcon mode={mode} />
      </IconButton>
      {open && (
        // Hovering or focusing a theme shows it; leaving the menu puts yours back.
        <div
          onMouseLeave={endPreview}
          onBlur={onBlur}
          className="absolute right-0 top-full z-30 mt-1.5 max-h-[min(32rem,calc(100vh-4rem))] w-56 overflow-y-auto rounded-xl border border-border bg-elevated p-1 shadow-xl"
        >
          <button
            type="button"
            onMouseEnter={() => preview(SYSTEM)}
            onFocus={() => preview(SYSTEM)}
            onClick={() => choose(SYSTEM)}
            className={row(theme === SYSTEM)}
          >
            <Monitor className="size-4" />
            Match this computer
          </button>
          {groups.map(([title, options]) =>
            options.length ? (
              <div key={title} role="group" aria-label={title}>
                <div className="px-2.5 pb-0.5 pt-2 text-micro text-faint">{title}</div>
                {options.map((option) => (
                  <button
                    key={`${title}-${option.value}`}
                    type="button"
                    onMouseEnter={() => preview(option)}
                    onFocus={() => preview(option)}
                    onClick={() => choose(option)}
                    className={row(isShowing(option))}
                  >
                    <ModeIcon mode={option.mode} />
                    <span className="truncate">{option.label}</span>
                  </button>
                ))}
              </div>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}
