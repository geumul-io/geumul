// Which files are models, and how each is shown. Kept apart from the loaders
// (viewer/load-model.ts), so a page that only lists assets doesn't load three.js.

/** Model formats the server shows through a GLB made in Blender (`…/v/:v?as=glb`). */
export const CONVERTED_FORMATS = new Set(["fbx", "usd", "usda", "usdc", "usdz"]);
/** Every model format geumul shows: in the viewer, its thumbnail, `geumul render` and `geumul inspect`. */
export const MODEL_FORMATS = new Set(["glb", "gltf", "stl", "obj", ...CONVERTED_FORMATS]);

/** Where the viewer fetches a version to show it: the bytes, or for an FBX or USD the GLB the server makes of them. */
export function shownSrc(src: string, format: string): string {
  if (!CONVERTED_FORMATS.has(format.toLowerCase())) return src;
  return `${src}${src.includes("?") ? "&" : "?"}as=glb`;
}
