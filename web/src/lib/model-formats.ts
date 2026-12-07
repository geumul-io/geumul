// Which files are models, and how each is shown. Kept apart from the loaders
// (viewer/load-model.ts), so a page that only lists assets doesn't load three.js.

/** Model formats the browser can't read as they are: the server shows each through a file it makes (`shownSrc`). */
export const CONVERTED_FORMATS = new Set(["fbx", "usd", "usda", "usdc", "usdz"]);
/** Every model format geumul shows: in the viewer, its thumbnail, `geumul render` and `geumul inspect`. */
export const MODEL_FORMATS = new Set(["glb", "gltf", "stl", "obj", ...CONVERTED_FORMATS]);

/** USD formats: the server flattens them into one USDZ that three.js reads (`?as=usdz`), with Blender's GLB as the fallback. */
export const USD_FORMATS = new Set(["usd", "usda", "usdc", "usdz"]);

/** Where the viewer fetches a version to show it: the bytes; for a USD, the USDZ the server flattens it into; for an FBX, the GLB the server makes in Blender. */
export function shownSrc(src: string, format: string): string {
  if (!CONVERTED_FORMATS.has(format.toLowerCase())) return src;
  const as = USD_FORMATS.has(format.toLowerCase()) ? "usdz" : "glb";
  return `${src}${src.includes("?") ? "&" : "?"}as=${as}`;
}

/** An OBJ's folder in the project's files route, where its MTL files and their textures are read from: "/api/projects/shop/files/models/". */
export function folderUrl(slug: string, path: string): string {
  const folder = path.split("/").slice(0, -1);
  return `/api/projects/${encodeURIComponent(slug)}/files/${folder.map((p) => `${encodeURIComponent(p)}/`).join("")}`;
}
