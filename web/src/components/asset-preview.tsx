// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/uploads/upload-preview.tsx
// (mycelium-io/mycelium 3b7a7013), its UploadPreviewDialog read for assets:
// the asset at a readable size, with what it is and a way into the viewer.
// Given the set it was opened from (the Library as it's filtered), its arrows
// and ← → step through them, wrapping at the ends.
// Changed for geumul: an animated model plays its clip strip and a video
// plays; a model is drawn by its still (the viewer is where it turns). Left
// out: zoom, the filmstrip, copying images, text and PDF previews.

import { useState } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { AssetThumb } from "@/components/asset-thumb";
import { buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { ago, bytes, type Asset } from "@/lib/asset-model";
import { posterOf, versionsLabel } from "@/lib/asset-files";

/** The next (or previous) asset of `set` from `current`, wrapping at the ends. */
export function stepThrough(set: Asset[], current: Asset | null, step: 1 | -1): Asset | null {
  if (!current || set.length === 0) return null;
  const at = set.findIndex((a) => a.id === current.id && a.slug === current.slug);
  if (at < 0) return set[0];
  return set[(at + step + set.length) % set.length];
}

export function AssetPreviewDialog({
  asset,
  onClose,
  set = [],
  onShow,
}: {
  asset: Asset | null;
  onClose: () => void;
  /** The assets it was opened among, in order. */
  set?: Asset[];
  /** Show another asset of `set`; without it the window can't step. */
  onShow?: (asset: Asset) => void;
}) {
  // Keep the last asset drawn while the window animates closed.
  const [shown, setShown] = useState(asset);
  if (asset && asset !== shown) setShown(asset);

  const stepping = Boolean(onShow) && set.length > 1;
  const at = shown ? set.findIndex((a) => a.id === shown.id && a.slug === shown.slug) : -1;
  const go = (step: 1 | -1) => {
    const next = stepThrough(set, shown, step);
    if (next && onShow) onShow(next);
  };

  return (
    <Dialog open={asset !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] flex-col gap-0 p-0 sm:h-[calc(100dvh-4rem)] sm:max-w-[calc(100vw-4rem)]"
        onKeyDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "VIDEO") return;
          if (e.metaKey || e.ctrlKey || e.altKey || !stepping) return;
          if (e.key === "ArrowRight") {
            e.preventDefault();
            go(1);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            go(-1);
          }
        }}
      >
        {shown && (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5 pr-12 pl-4">
              <div className="min-w-0 flex-1">
                <DialogTitle className="truncate text-label text-text">{shown.name}</DialogTitle>
                <DialogDescription className="truncate tabular text-micro text-muted-foreground">
                  {shown.project} · {shown.path} · {versionsLabel(shown)} · {posterOf(shown)} · {ago(shown.head.at)} · {bytes(shown.head.bytes)}
                </DialogDescription>
              </div>
              {shown.head.src && (
                <a href={shown.head.src} download={shown.path.split("/").pop()} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                  <Download className="size-3.5" /> Download
                </a>
              )}
              <Link to={shown.to} onClick={onClose} className={buttonVariants({ size: "sm" })}>
                Open in the viewer
              </Link>
            </div>
            <div className="relative min-h-0 flex-1 bg-viewport-bg p-2">
              {/* Keyed by asset, so each one starts from its first frame. */}
              <AssetThumb key={`${shown.slug}/${shown.id}`} a={shown} autoplay />
            </div>
            {stepping && onShow && (
              <div className="flex items-center gap-2 border-t border-border px-3 py-1.5">
                <span aria-hidden className="w-16 flex-shrink-0" />
                <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
                  <IconButton label="Previous asset" side="top" onClick={() => go(-1)}>
                    <ChevronLeft />
                  </IconButton>
                  <span className="min-w-0 truncate px-2 text-label text-muted-foreground">{shown.name}</span>
                  <IconButton label="Next asset" side="top" onClick={() => go(1)}>
                    <ChevronRight />
                  </IconButton>
                </div>
                <span className="w-16 flex-shrink-0 text-right tabular text-micro text-muted-foreground">
                  {at + 1} of {set.length}
                </span>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
