// The 3D tokens (geumul.css) as colours three.js can use. three.js can't read
// CSS variables, and a token like --grid-minor is a color-mix() that only the
// browser can resolve, so each one is painted onto a 1×1 canvas and read back
// as bytes. Read at mount and again whenever the theme on <html> changes.

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0–1 */
  a: number;
}

export const VIEWPORT_TOKENS = ["viewport-bg", "grid-minor", "grid-major", "axis-x", "axis-y", "axis-z", "selection"] as const;
export type ViewportToken = (typeof VIEWPORT_TOKENS)[number];
export type ViewportColors = Record<ViewportToken, Rgba>;

/** Resolves every 3D token as it applies inside `host`. */
export function readViewportColors(host: HTMLElement): ViewportColors {
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.appendChild(probe);
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  try {
    const out = {} as ViewportColors;
    for (const token of VIEWPORT_TOKENS) {
      probe.style.color = `var(--${token})`;
      out[token] = toRgba(getComputedStyle(probe).color, ctx);
    }
    return out;
  } finally {
    probe.remove();
  }
}

function toRgba(css: string, ctx: CanvasRenderingContext2D | null): Rgba {
  if (!ctx) return { r: 128, g: 128, b: 128, a: 1 };
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000";
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  // The canvas stores colour premultiplied-then-unpremultiplied; undo the
  // rounding drift on a fully transparent pixel.
  return a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : { r, g, b, a: a / 255 };
}

/** Calls `onChange` whenever the theme on <html> changes (its class or inline colours). */
export function watchTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  return () => observer.disconnect();
}
