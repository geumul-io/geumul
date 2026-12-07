// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/uploads/upload-preview.tsx
// (mycelium-io/mycelium 3b7a7013), its UploadPreviewDialog read for assets.
// Given the set it was opened from (the Library as it's filtered), its arrows
// and ← → step through them, wrapping at the ends.
//
// Changed for geumul: the window is the viewer itself, live (viewer-page.tsx's
// AssetViewer): orbit and zoom, clips playing with their picker, the view
// styles and measure, the Versions list with [ ]. The asset's still shows at
// once while the viewer and the model load. One viewer is open at a time: a
// step to the next asset disposes the last one's. Left out: zoom on images,
// the filmstrip, copying images, text and PDF previews.

import { lazy, Suspense, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { Link } from "react-router";
import { AssetThumb } from "@/components/asset-thumb";
import { buttonVariants } from "@/components/ui/button";
import { useKeyAction, useKeyForwarding, useKeyScope } from "@/components/keymap-provider";
import { keyLabel } from "@/lib/keymap";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { ago, bytes, type Asset, type Version } from "@/lib/asset-model";

// three.js loads with the first preview, not with the Library.
const AssetViewer = lazy(() => import("@/viewer/viewer-page").then((m) => ({ default: m.AssetViewer })));

/** An asset's full page (the viewer, with its versions and threads): at a version, comparing with another, or on its Versions. */
export function assetPage(a: Asset, at: { v?: number; compare?: number; tab?: "versions" } = {}): string {
  const base = a.to || `/view/${encodeURIComponent(a.slug)}?asset=${encodeURIComponent(a.id)}`;
  const q = [at.v && `v=${at.v}`, at.compare && `compare=${at.compare}`, at.tab && `tab=${at.tab}`].filter(Boolean).join("&");
  return q ? `${base}${base.includes("?") ? "&" : "?"}${q}` : base;
}

/** What a model on a list spreads on itself so Space can open its quick look: the pointer or the focus on it. */
export interface QuickLookTarget {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onBlur: (e: FocusEvent) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

/**
 * Space opens the quick look, as in Finder, on the model under the pointer or
 * the one focused; a click goes to its full page. `set` is what ← → step
 * through in the window (a list as it's filtered); without it, they don't.
 */
export function useQuickLook(set?: Asset[]): { target: (p: Preview) => QuickLookTarget; window: ReactNode } {
  const [preview, setPreview] = useState<Preview | null>(null);
  const pointed = useRef<Preview | null>(null);
  useKeyScope("library");
  useKeyAction("library.quicklook", () => {
    if (preview || !pointed.current) return false;
    setPreview(pointed.current);
  });
  const target = (p: Preview): QuickLookTarget => {
    const same = () => pointed.current?.asset === p.asset && pointed.current?.v === p.v && pointed.current?.compare === p.compare;
    return {
      onPointerEnter: () => (pointed.current = p),
      onPointerLeave: () => same() && (pointed.current = null),
      onFocus: () => (pointed.current = p),
      onBlur: (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && same() && (pointed.current = null),
      // the keymap leaves Space on a link to the browser: a focused one opens the quick look here
      onKeyDown: (e) => {
        if (e.key !== " " || (e.target as HTMLElement).tagName !== "A") return;
        e.preventDefault();
        setPreview(p);
      },
    };
  };
  const window = (
    <AssetPreviewDialog preview={preview} onClose={() => setPreview(null)} set={set} onShow={set ? (asset) => setPreview({ asset }) : undefined} />
  );
  return { target, window };
}

/** The next (or previous) asset of `set` from `current`, wrapping at the ends. */
export function stepThrough(set: Asset[], current: Asset | null, step: 1 | -1): Asset | null {
  if (!current || set.length === 0) return null;
  const at = set.findIndex((a) => a.id === current.id && a.slug === current.slug);
  if (at < 0) return set[0];
  return set[(at + step + set.length) % set.length];
}

/** What the window opens on: an asset, at a version (its newest if not), maybe compared with another, and the viewer's side panel tab. */
export interface Preview {
  asset: Asset;
  v?: number;
  compare?: number;
  tab?: "inspect" | "versions";
}

/** ← → step through the assets while the window is open; a focused video keeps its own arrows. */
function PreviewKeys({ stepping, go }: { stepping: boolean; go: (step: 1 | -1) => void }) {
  useKeyScope("preview");
  const step = (by: 1 | -1) => (document.activeElement?.tagName === "VIDEO" ? false : go(by));
  useKeyAction("preview.prev", () => step(-1), { enabled: stepping });
  useKeyAction("preview.next", () => step(1), { enabled: stepping });
  return null;
}

export function AssetPreviewDialog({
  preview,
  onClose,
  set = [],
  onShow,
}: {
  preview: Preview | null;
  onClose: () => void;
  /** The assets it was opened among, in order. */
  set?: Asset[];
  /** Show another asset of `set`; without it the window can't step. */
  onShow?: (asset: Asset) => void;
}) {
  // Keep the last asset drawn while the window animates closed.
  const [shown, setShown] = useState(preview);
  if (preview && preview !== shown) setShown(preview);

  const asset = shown?.asset ?? null;
  const stepping = Boolean(onShow) && set.length > 1;
  const at = asset ? set.findIndex((a) => a.id === asset.id && a.slug === asset.slug) : -1;
  const go = (step: 1 | -1) => {
    const next = stepThrough(set, asset, step);
    if (next && onShow) onShow(next);
  };

  const forwarding = useKeyForwarding();

  return (
    <Dialog open={preview !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:h-[calc(100dvh-4rem)] sm:max-w-[calc(100vw-4rem)]"
        // the keys serve the window: the viewer's inside it, and ← → for the next asset (lib/keymap.ts)
        data-key-scope="preview"
        {...forwarding}
      >
        {preview && <PreviewKeys stepping={stepping} go={go} />}
        {asset && (
          <>
            {/* Keyed by asset: stepping disposes the last viewer before the next one starts. */}
            <div key={`${asset.slug}/${asset.id}`} className="flex min-h-0 flex-1 flex-col">
              <Suspense
                fallback={
                  <>
                    <Header asset={asset} version={asset.head} count={asset.count} />
                    <div className="relative min-h-0 flex-1 bg-viewport-bg p-6">
                      <AssetThumb a={asset} />
                    </div>
                  </>
                }
              >
                <AssetViewer
                  asset={asset}
                  embedded
                  start={shown?.v}
                  startCompare={shown?.compare}
                  startTab={shown?.tab}
                  header={({ version, count, showVersions }) => <Header asset={asset} version={version} count={count} onVersions={showVersions} />}
                />
              </Suspense>
            </div>
            {stepping && onShow && (
              <div className="flex flex-shrink-0 items-center gap-2 border-t border-border px-3 py-1.5">
                <span aria-hidden className="w-16 flex-shrink-0" />
                <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
                  <IconButton label="Previous asset" keys={keyLabel("preview.prev")} side="top" onClick={() => go(-1)}>
                    <ChevronLeft />
                  </IconButton>
                  <span className="min-w-0 truncate px-2 text-label text-muted-foreground">{asset.name}</span>
                  <IconButton label="Next asset" keys={keyLabel("preview.next")} side="top" onClick={() => go(1)}>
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

/** The window's title row: the asset, the version on show (a click opens Versions), its full page, and its download. */
function Header({ asset, version, count, onVersions }: { asset: Asset; version: Version; count: number; onVersions?: () => void }): ReactNode {
  const who = version.agent ? `@${version.by}` : version.by;
  return (
    <div className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5 pr-12 pl-4">
      <div className="min-w-0 flex-1">
        <DialogTitle className="flex items-center gap-2 truncate text-label text-text">
          {asset.name}
          <button
            type="button"
            onClick={onVersions}
            disabled={!onVersions}
            title="Versions"
            className="rounded bg-muted px-1 font-mono text-micro text-muted-foreground hover:text-text disabled:hover:text-muted-foreground"
          >
            v{version.v}
            {count > 1 && <span className="text-faint"> of {count}</span>}
          </button>
        </DialogTitle>
        <DialogDescription className="truncate tabular text-micro text-muted-foreground">
          {asset.project} · {asset.path}
          {who && ` · ${who}`} · {ago(version.at)} · {bytes(version.bytes)}
          {version.note && ` · ${version.note}`}
        </DialogDescription>
      </div>
      {asset.id.startsWith("a_") && (
        <Link to={assetPage(asset, { v: version.v })} className={buttonVariants({ variant: "outline", size: "sm" })}>
          Open
        </Link>
      )}
      {version.src && (
        <a href={version.src} download={asset.path.split("/").pop()} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <Download className="size-3.5" /> Download
        </a>
      )}
    </div>
  );
}
