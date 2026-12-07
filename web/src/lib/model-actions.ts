// The model page's actions, on the routes the CLI uses (schema/openapi.json):
// Render a sheet is `geumul render <model> --sheet`, Export… is `geumul export`,
// and Make a scene from it is `geumul new --from <model>`.

const project = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`;

/** The server's own sentence for a refusal: { error }, or a scene's { errors }. */
async function refusal(res: Response, what: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; errors?: string[] };
  return new Error(body.error ?? body.errors?.join("\n") ?? `${what}: ${res.status}`);
}

async function post<T>(url: string, body: unknown, what: string): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw await refusal(res, what);
  return (await res.json()) as T;
}

export type ExportFormat = "glb" | "usdz" | "stl";
export type UpAxis = "y" | "z";

/** Each format's usual up axis: glTF's is Y, Apple's Quick Look reads USDZ Y up, and slicers and CAD take STL Z up. */
export const UP: Record<ExportFormat, UpAxis> = { glb: "y", usdz: "y", stl: "z" };

export interface Exported {
  /** From the project's top. */
  path: string;
  /** Absolute: what adding it takes. */
  file: string;
  format: ExportFormat;
  scale: number;
  up: UpAxis;
  from: { id: string; path: string; v: number };
  /** Width, height, depth as the file holds them: meters, times the scale. */
  size: [number, number, number] | null;
  triangles: number | null;
  bytes: number;
  blender: string | null;
}

/** POST …/assets/export: the version made in Blender as `format`, written beside the asset (not added). */
export function exportModel(slug: string, body: { asset: string; format: ExportFormat; scale: number; up: UpAxis; v: number; force?: boolean }): Promise<Exported> {
  return post(`${project(slug)}/assets/export`, body, "export");
}

/** A refusal because the file is there already: the page offers to write over it. */
export const isThereAlready = (e: unknown) => e instanceof Error && e.message.endsWith(" is there already.");

/** POST …/assets/add: the exported file as an asset, or the next version of the one at its path. */
export async function addExport(slug: string, made: Exported): Promise<{ id: string; v: number; path: string }> {
  const name = made.from.path.split("/").pop();
  const got = await post<{ assets: { id: string; v: number; path: string }[] }>(
    `${project(slug)}/assets/add`,
    { files: [made.file], note: `Exported from ${name} v${made.from.v}`, tags: [] },
    "add",
  );
  return got.assets[0];
}

/** POST …/render with --sheet: front, right, top and iso, in light and dark. The picture's URL. */
export async function renderSheet(slug: string, path: string): Promise<{ path: string; url: string }> {
  const got = await post<{ paths: string[] }>(`${project(slug)}/render`, { target: path, options: { sheet: ["light", "dark"] } }, "render");
  const rel = got.paths[0];
  return { path: rel, url: `${project(slug)}/files/${rel.split("/").map(encodeURIComponent).join("/")}?v=${Date.now()}` };
}

/** POST …/scenes: scenes/<name>.scene.usda, with the model as its one object. */
export function newScene(slug: string, name: string, from: string): Promise<{ path: string; name: string }> {
  return post(`${project(slug)}/scenes`, { name, from }, "new scene");
}

/** A scene name from a model's file: chair.glb → chair, as `geumul new` takes it; another if that's taken. */
export function sceneName(path: string, taken: string[]): string {
  const stem = (path.split("/").pop() ?? "model").replace(/\.(glb|gltf)$/i, "").replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "") || "model";
  if (!taken.includes(stem)) return stem;
  for (let n = 2; ; n++) if (!taken.includes(`${stem}-${n}`)) return `${stem}-${n}`;
}

/** [0.48, 0.505, 0.48] → "48 × 50.5 × 48 cm", in the unit that reads best; scaled, the file's own numbers. */
export function sizeText(size: [number, number, number] | null, scale = 1): string {
  if (!size) return "";
  const n = (x: number) => String(Math.round(x * 100) / 100);
  if (scale !== 1) return size.map(n).join(" × ");
  const big = Math.max(...size);
  const [unit, k] = big >= 1 ? ["m", 1] : big >= 0.01 ? ["cm", 100] : ["mm", 1000];
  return `${size.map((x) => n(x * k)).join(" × ")} ${unit}`;
}
