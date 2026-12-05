// geumul's name and mark in the app. The mark is 그물 ("net"): 그 in bojagi
// patchwork, 물 as a wireframe mesh, by @design (design/logo-spec). Its
// colours are its own, not theme tokens; the light or dark file follows the
// theme's mode.

import { useEffect } from "react";
import { useTheme } from "@/components/theme-provider";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import markDark from "@/assets/brand/geumul-mark-dark.svg";
import markLight from "@/assets/brand/geumul-mark-light.svg";
import smallDark from "@/assets/brand/geumul-mark-small-dark.svg";
import smallLight from "@/assets/brand/geumul-mark-small-light.svg";

export const APP_NAME = "geumul";
/** What the name means, wherever the mark is explained. */
export const APP_GLOSS = "geumul (그물): a net";

/**
 * The mark. `small` is 그 alone, for 32 px and under; the full mark is 그물,
 * wide, for 48 px and up. Decorative by default (it sits by the name); give it
 * a `label` where it stands alone.
 */
export function Mark({ small = false, height, label, className }: { small?: boolean; height: number; label?: string; className?: string }) {
  const { mode } = useTheme();
  const src = small ? (mode === "dark" ? smallDark : smallLight) : mode === "dark" ? markDark : markLight;
  return (
    <img
      src={src}
      height={height}
      style={{ height }}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      draggable={false}
      data-brand-mark={small ? "small" : "full"}
      className={cn("w-auto flex-none select-none", className)}
    />
  );
}

/** The title bar's brand: the small mark, then the name as live text. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <Tooltip content={APP_GLOSS} side="bottom">
      <span className={cn("flex items-center gap-1.5", className)}>
        <Mark small height={18} />
        <span className="truncate text-[13px] font-semibold tracking-[-0.01em]">{APP_NAME}</span>
      </span>
    </Tooltip>
  );
}

/** Sets the tab's title: `<page> · geumul`, or `geumul` alone. */
export function useDocumentTitle(page?: string) {
  useEffect(() => {
    document.title = page ? `${page} · ${APP_NAME}` : APP_NAME;
    return () => {
      document.title = APP_NAME;
    };
  }, [page]);
}
