// A card's picture of an asset: its still (rendered the first time it's asked
// for), an animated model's clip strip played on hover, a video's own frames
// played on hover, an image as itself. Shared by the Library's cards, Home and
// the preview window.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Box, Images, Play } from "lucide-react";
import { clock, isImage, isVideo, type Asset } from "@/lib/asset-model";
import { cn } from "@/lib/utils";
import { CONVERTED_FORMATS, MODEL_FORMATS } from "@/lib/model-formats";

/** The right picture for an asset, filling its box. */
export function AssetThumb({ a, autoplay }: { a: Asset; autoplay?: boolean }) {
  const src = a.head.src;
  if (isVideo(a) && src)
    return autoplay ? (
      <video key={src} src={src} controls autoPlay muted loop playsInline className="size-full bg-black object-contain" />
    ) : (
      <VideoThumb key={src} src={src} format={a.format} />
    );
  if (a.thumb && a.strip)
    return (
      <StripThumb key={a.strip.src} strip={a.strip} autoplay={autoplay}>
        <Thumb key={a.thumb} src={a.thumb} />
      </StripThumb>
    );
  if (a.thumb && autoplay && a.head.src && isImage(a)) return <img src={a.head.src} alt="" draggable={false} className="size-full object-contain" />;
  if (a.thumb) return <Thumb key={a.thumb} src={a.thumb} />;
  // The server pictures models, robots and images. An FBX or USD needs Blender for it, and a
  // version whose bytes are on another machine can't be drawn: the card says so. Anything
  // else (.blend, .bin, an .xml that isn't a robot) is its type alone.
  if (a.thumb === null) {
    const why = CONVERTED_FORMATS.has(a.format) ? "blender" : MODEL_FORMATS.has(a.format) || isImage(a) ? "absent" : "format";
    if (why === "format")
      return (
        <span className="flex size-full items-center justify-center text-micro" data-no-preview={why}>
          <span className="font-medium tracking-wide text-muted-foreground uppercase">{a.format}</span>
        </span>
      );
    return (
      <span className="flex size-full flex-col items-center justify-center gap-1 text-micro text-faint" data-no-preview={why}>
        <Box className="size-5" strokeWidth={1.5} />
        <span className="font-medium tracking-wide text-muted-foreground uppercase">{a.format}</span>
        <span>{why === "blender" ? "needs Blender" : "not on this machine"}</span>
      </span>
    );
  }
  return (
    <span className="flex size-full animate-pulse flex-col items-center justify-center gap-1 bg-muted/60 text-micro text-faint">
      <Images className="size-4" />rendering…
    </span>
  );
}

/**
 * The still, and on hover the clip's strip, played over the clip's length. A
 * real strip is rendered the first time it's asked for (a second or two), so
 * the still stays until it has arrived.
 */
export function StripThumb({ strip, children, autoplay = false }: { strip: NonNullable<Asset["strip"]>; children: ReactNode; /** Play without a pointer on it (the preview window). */ autoplay?: boolean }) {
  const [pointer, setHover] = useState(false);
  const hover = pointer || autoplay;
  const [ready, setReady] = useState(false);
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!hover || ready) return;
    let live = true;
    const img = new Image();
    img.onload = () => live && setReady(true);
    img.src = strip.src;
    return () => {
      live = false;
    };
  }, [hover, ready, strip.src]);
  const step = strip.duration ? (strip.duration * 1000) / strip.frames : 1000 / 12;
  const playing = hover && ready;
  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(() => setFrame((f) => (f + 1) % strip.frames), step);
    return () => window.clearTimeout(id);
  }, [playing, frame, step, strip.frames]);
  return (
    <span className="block size-full" onPointerEnter={() => { setFrame(0); setHover(true); }} onPointerLeave={() => setHover(false)}>
      {!playing ? (
        children
      ) : (
        <span className="flex size-full items-center justify-center">
          {/* square frames fit the card's height (it's wider than tall); the sample's 4:3 fit its width */}
          <span aria-hidden className={cn("block bg-no-repeat", strip.aspect === 1 ? "h-full max-w-full" : "max-h-full w-full")} data-strip title={strip.clip}
            style={{ aspectRatio: String(strip.aspect ?? 4 / 3), backgroundImage: `url(${strip.src})`, backgroundSize: `${strip.frames * 100}% 100%`, backgroundPosition: `${(frame / (strip.frames - 1)) * 100}% 0` }} />
        </span>
      )}
    </span>
  );
}

/** Where a video's card frame is taken from: just past the start, which is often black. */
const POSTER_AT = 0.5;

/**
 * A video as its own preview: a frame from just past its start, played
 * (muted, looping) while the pointer is on it, with its length on a chip.
 * Only its metadata and first frames load until then (bytes come by Range).
 */
export function VideoThumb({ src, format }: { src: string; format: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const [length, setLength] = useState<number>();
  return (
    <span className="relative block size-full bg-black/80"
      onPointerEnter={() => {
        const v = ref.current;
        if (!v || state !== "ok") return;
        v.currentTime = 0;
        void v.play().catch(() => {});
      }}
      onPointerLeave={() => {
        const v = ref.current;
        if (!v) return;
        v.pause();
        v.currentTime = Math.min(POSTER_AT, v.duration || POSTER_AT);
      }}>
      {state !== "ok" && (
        <span className={cn("absolute inset-0 flex flex-col items-center justify-center gap-1 bg-viewport-bg text-micro text-faint", state === "loading" && "animate-pulse")}>
          <Play className="size-4" />{state === "loading" ? "loading…" : `this browser can't play this .${format}`}
        </span>
      )}
      <video ref={ref} src={`${src}#t=${POSTER_AT}`} muted loop playsInline preload="metadata" data-card-video
        onLoadedMetadata={(e) => setLength(e.currentTarget.duration)} onLoadedData={() => setState("ok")} onError={() => setState("failed")}
        className={cn("size-full object-contain", state !== "ok" && "opacity-0")} />
      {length !== undefined && Number.isFinite(length) && (
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-bg/90 px-1.5 font-mono text-[10.5px] text-text tabular-nums shadow-sm">
          <Play className="size-2.5 fill-current" />{clock(length)}
        </span>
      )}
    </span>
  );
}

/** A real thumbnail: the server renders it the first time it's asked for, so it pulses until it arrives. */
export function Thumb({ src }: { src: string }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  return (
    <span className="relative block size-full">
      {state !== "ok" && (
        <span className={cn("absolute inset-0 flex flex-col items-center justify-center gap-1 text-micro text-faint", state === "loading" && "animate-pulse bg-muted/60")}>
          <Images className="size-4" />{state === "loading" ? "rendering…" : "no thumbnail"}
        </span>
      )}
      <img src={src} alt="" loading="lazy" onLoad={() => setState("ok")} onError={() => setState("failed")} className={cn("size-full object-contain", state !== "ok" && "opacity-0")} />
    </span>
  );
}
