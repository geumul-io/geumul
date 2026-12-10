// Reads a scene file's text into a Scene, with one Problem per thing wrong.
// No Node imports: the page runs this too, to preview an edit before it's
// written. File checks (does `parts/seat.glb` exist?) come in as a callback.

import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { formatPath, parsePath, setAt, type Path } from "./paths.ts";
import type { Camera, Key, Layout, Light, Material, Primitive, Problem, Scene, SceneObject, Shot, Vec3, View } from "./types.ts";
import { isLengthUnit, toMetres, type LengthUnit } from "./units.ts";

/** The environments built in: the studio's room light, three HDRIs shipped with the app (web/public/hdri/, Poly Haven, CC0; see NOTICE) and none. */
export const BUILT_IN_HDRIS = ["studio", "overcast", "sunset", "warehouse", "none"] as const;
/** A project's own environment file. */
export const HDRI_KINDS = [".hdr", ".exr"];

export interface ReadOptions {
  /** Says whether a file the scene names exists; leave out to skip the check. */
  exists?: (file: string) => boolean;
}

export interface ReadResult {
  /** The file as JSON, before defaults and units; undefined if it doesn't parse. */
  raw: unknown;
  /** Undefined when there is any error. */
  scene?: Scene;
  problems: Problem[];
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const VIEWS = ["front", "back", "left", "right", "top", "iso"] as const;
const PRIMITIVES = ["box", "sphere", "cylinder", "cone", "torus", "plane"] as const;
/** An object's source: a model, or a robot (its joints are checked against the file by the server, geumul-cli's scene/robot.py). */
export const ROBOT_KINDS = [".urdf", ".xml"];
/** A USD file: the studio shows it through the USDZ the server flattens it into (`?as=usdz`), or Blender's GLB when three.js can't read that. */
export const USD_KINDS = [".usd", ".usda", ".usdc", ".usdz"];
const SOURCE_KINDS = [".glb", ".gltf", ...USD_KINDS, ...ROBOT_KINDS];
const TOP_LEVEL = new Set(["geumul", "units", "up", "objects", "materials", "lights", "environment", "look", "camera", "shots", "variants", "checks", "layouts", "$schema"]);
/** A layout's fields, by its kind (`layouts` in a scene). */
export const LAYOUT_FIELDS: Record<Layout["kind"], string[]> = {
  rows: ["kind", "of", "at", "facing", "rows", "seats", "rowPitch", "seatPitch", "aisles", "aisleWidth", "gap", "count", "names", "group"],
  arc: ["kind", "of", "at", "facing", "radius", "rows", "seats", "rowPitch", "seatPitch", "aisles", "aisleWidth", "gap", "count", "names", "group"],
  grid: ["kind", "of", "at", "facing", "rows", "columns", "rowPitch", "columnPitch", "aisles", "aisleWidth", "gap", "count", "names", "group"],
  "along-path": ["kind", "of", "path", "pitch", "facing", "gap", "count", "names", "group"],
  scatter: ["kind", "of", "at", "area", "copies", "spacing", "seed", "facing", "gap", "count", "names", "group"],
};
/** What each kind of layout needs. */
const LAYOUT_NEEDS: Record<Layout["kind"], string[]> = {
  rows: ["of", "at", "rows", "seats", "rowPitch", "seatPitch", "facing"],
  arc: ["of", "at", "rows", "seats", "rowPitch", "seatPitch", "facing"],
  grid: ["of", "at", "rows", "columns", "rowPitch", "columnPitch"],
  "along-path": ["of", "path", "pitch"],
  scatter: ["of", "at", "area", "copies", "spacing"],
};
/** The most one layout places. */
export const MAX_PLACED = 10000;

/** What a shot's track can key: the whole field, by its owner. Not what changes what's loaded (a source, a build) or the frame's size. */
export const KEYABLE = {
  camera: ["at", "target", "fov", "background"],
  objects: ["at", "rotate", "scale", "visible", "material"],
  lights: ["color", "intensity", "at", "direction", "target", "angle"],
  materials: ["baseColor", "roughness", "metallic", "emissive", "emissiveStrength", "opacity"],
  environment: ["intensity", "rotate"],
  look: ["exposure"],
} as const satisfies Record<string, readonly string[]>;
type Owner = keyof typeof KEYABLE;
/** Owners keyed by name: objects.<name>.at. */
const NAMED: readonly string[] = ["objects", "lights", "materials"];
const OWNER_WORDS: Record<Owner, string> = { camera: "the camera's", objects: "an object's", lights: "a light's", materials: "a material's", environment: "the environment's", look: "the look's" };
/** geumul shot's own words, which no shot can be called. */
export const SHOT_WORDS = ["add", "ls", "rm", "key", "unkey"];
/** A shot's name: as a scene's, since it goes in links and file names. */
export const SHOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const DEFAULT_MATERIAL: Material = {
  baseColor: "#cccccc",
  roughness: 0.5,
  metallic: 0,
  emissive: "#000000",
  emissiveStrength: 1,
  opacity: 1,
};

/** ".glb or .gltf"; ".glb, .gltf or .urdf". */
function either(kinds: string[]): string {
  return kinds.length < 3 ? kinds.join(" or ") : `${kinds.slice(0, -1).join(", ")} or ${kinds[kinds.length - 1]}`;
}

export function readScene(text: string, opts: ReadOptions = {}): ReadResult {
  const errors: ParseError[] = [];
  const raw: unknown = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length) {
    return {
      raw: undefined,
      problems: errors.map((e) => ({ path: "", level: "error", message: `${position(text, e.offset)}: ${parseMessage(e)}` })),
    };
  }
  return checkScene(raw, opts);
}

/** Checks parsed JSON; used on its own for a variant merged over its base. */
export function checkScene(raw: unknown, opts: ReadOptions = {}): ReadResult {
  const c = new Checker(opts);
  const scene = c.scene(raw);
  return { raw, scene: c.problems.some((p) => p.level === "error") ? undefined : scene, problems: c.problems };
}

/**
 * A variant as a scene of its own: its overrides laid over the base file, and
 * read like any scene. Undefined when the base has no such variant.
 */
export function variantScene(raw: unknown, name: string, opts: ReadOptions = {}): ReadResult | undefined {
  const overrides = isObj(raw) && isObj(raw.variants) ? raw.variants[name] : undefined;
  if (!isObj(overrides)) return undefined;
  let merged: unknown = raw;
  for (const [p, value] of leaves(overrides)) merged = setAt(merged, p, value);
  return checkScene({ ...(merged as Obj), variants: undefined }, opts);
}

function position(text: string, offset: number): string {
  const before = text.slice(0, offset).split("\n");
  return `line ${before.length}, column ${before[before.length - 1].length + 1}`;
}

function parseMessage(e: ParseError): string {
  const code = printParseErrorCode(e.error);
  const plain: Record<string, string> = {
    ValueExpected: "expected a value",
    ColonExpected: "expected a colon",
    PropertyNameExpected: "expected a property name in quotes",
    CommaExpected: "expected a comma",
    CloseBraceExpected: "expected a }",
    CloseBracketExpected: "expected a ]",
    EndOfFileExpected: "expected the end of the file",
    UnexpectedEndOfComment: "a comment isn't closed",
    UnexpectedEndOfString: "a string isn't closed",
    InvalidSymbol: "unexpected character",
  };
  return plain[code] ?? code;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

class Checker {
  problems: Problem[] = [];
  units: LengthUnit = "m";
  private opts: ReadOptions;

  constructor(opts: ReadOptions) {
    this.opts = opts;
  }

  error(path: Path, message: string) {
    this.problems.push({ path: formatPath(path), message, level: "error" });
  }
  warn(path: Path, message: string) {
    this.problems.push({ path: formatPath(path), message, level: "warn" });
  }

  scene(raw: unknown): Scene | undefined {
    if (!isObj(raw)) {
      this.error([], "the scene must be a JSON object");
      return undefined;
    }
    if (raw.geumul !== 1) this.error(["geumul"], raw.geumul === undefined ? 'missing; the first line should be "geumul": 1' : "must be 1, the only version so far");
    if (raw.units !== undefined) {
      if (isLengthUnit(raw.units)) this.units = raw.units;
      else this.error(["units"], `must be one of mm, cm, m, km, in, ft`);
    }
    if (raw.up !== undefined && raw.up !== "+y") this.error(["up"], 'must be "+y", glTF\'s convention; Geumul converts imports to it');
    for (const key of Object.keys(raw)) if (!TOP_LEVEL.has(key)) this.warn([key], "isn't a scene field; Geumul ignores it");

    const materials = this.record(raw, "materials", (v, p) => this.material(v, p));
    const objects = this.record(raw, "objects", (v, p) => this.object(v, p));
    const lights = this.record(raw, "lights", (v, p) => this.light(v, p));

    for (const [name, o] of Object.entries(objects)) {
      if (o.material && !materials[o.material]) this.error(["objects", name, "material"], `no material named "${o.material}" in materials`);
    }
    for (const [name, l] of Object.entries(lights)) {
      if (typeof l.target === "string" && !objects[l.target]) this.error(["lights", name, "target"], `no object named "${l.target}"`);
    }
    if (!Object.keys(lights).length && raw.environment === undefined) this.warn(["lights"], "the scene has no lights and no environment, so it will render dark");
    const layouts = this.record(raw, "layouts", (v, p) => this.layout(v, p, objects));

    const scene: Scene = {
      geumul: 1,
      units: this.units,
      up: "+y",
      objects,
      materials,
      lights,
      environment: this.environment(raw.environment, ["environment"]),
      look: this.look(raw.look, ["look"]),
      camera: this.camera(raw.camera, ["camera"]),
      shots: {},
      variants: {},
      checks: isObj(raw.checks) ? raw.checks : {},
      layouts,
    };
    if (raw.checks !== undefined && !isObj(raw.checks)) this.error(["checks"], "must be an object");
    scene.shots = this.shots(raw, scene);
    scene.variants = this.variants(raw, scene);
    return scene;
  }

  private record<T>(raw: Obj, key: string, read: (v: unknown, p: Path) => T | undefined): Record<string, T> {
    const out: Record<string, T> = {};
    const value = raw[key];
    if (value === undefined) return out;
    if (!isObj(value)) {
      this.error([key], "must be an object keyed by name");
      return out;
    }
    for (const [name, v] of Object.entries(value)) {
      const read1 = read(v, [key, name]);
      if (read1) out[name] = read1;
    }
    return out;
  }

  private fields(v: unknown, path: Path, known: string[]): v is Obj {
    if (!isObj(v)) {
      this.error(path, "must be an object");
      return false;
    }
    for (const key of Object.keys(v)) if (!known.includes(key)) this.warn([...path, key], `isn't a field here; expected one of ${known.join(", ")}`);
    return true;
  }

  private length(v: unknown, path: Path, { positive = false } = {}): number | undefined {
    const m = toMetres(v, this.units);
    if (typeof m === "string") return void this.error(path, m);
    if (positive && m <= 0) return void this.error(path, "must be more than 0");
    return m;
  }

  private number(v: unknown, path: Path, min = -Infinity, max = Infinity): number | undefined {
    if (typeof v !== "number" || !Number.isFinite(v)) return void this.error(path, "must be a number");
    if (v < min || v > max) {
      // Number.MIN_VALUE stands for the schema's exclusiveMinimum 0
      const words = max !== Infinity ? `must be between ${min} and ${max}` : min === Number.MIN_VALUE ? "must be more than 0" : `must be at least ${min}`;
      return void this.error(path, words);
    }
    return v;
  }

  private vec3(v: unknown, path: Path, each: (x: unknown, p: Path) => number | undefined): Vec3 | undefined {
    if (!Array.isArray(v) || v.length !== 3) return void this.error(path, "must be a list of three: [x, y, z]");
    const out = v.map((x, i) => each(x, [...path, i]));
    return out.every((x) => x !== undefined) ? (out as Vec3) : undefined;
  }

  private color(v: unknown, path: Path): string | undefined {
    if (typeof v !== "string" || !HEX.test(v)) return void this.error(path, 'must be a hex color such as "#d9d9d9"');
    return v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`.toLowerCase() : v.toLowerCase();
  }

  private file(v: unknown, path: Path, kinds: string[]): string | undefined {
    if (typeof v !== "string" || !v) return void this.error(path, "must be a file path");
    if (v.startsWith("/") || /^[a-z]+:/i.test(v)) return void this.error(path, "must be a path inside the project, not an absolute path or URL");
    if (!kinds.some((k) => v.toLowerCase().endsWith(k))) return void this.error(path, `must be a ${either(kinds)} file`);
    if (this.opts.exists && !this.opts.exists(v)) return void this.error(path, `no such file ${v}`);
    return v;
  }

  private object(v: unknown, path: Path): SceneObject | undefined {
    if (!this.fields(v, path, ["source", "build", "at", "rotate", "scale", "material", "visible", "group", "joints", "meta"])) return undefined;
    const o: SceneObject = { at: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], visible: true };
    if (v.source !== undefined && v.build !== undefined) this.error(path, "has both source and build; give it one");
    else if (v.source === undefined && v.build === undefined) this.error(path, 'needs a source (a .glb file) or a build (such as { "primitive": "box" })');
    if (v.source !== undefined) o.source = this.file(v.source, [...path, "source"], SOURCE_KINDS);
    if (v.build !== undefined) o.build = this.build(v.build, [...path, "build"]);
    if (v.at !== undefined) o.at = this.vec3(v.at, [...path, "at"], (x, p) => this.length(x, p)) ?? o.at;
    if (v.rotate !== undefined) o.rotate = this.vec3(v.rotate, [...path, "rotate"], (x, p) => this.number(x, p)) ?? o.rotate;
    if (v.scale !== undefined) {
      if (typeof v.scale === "number") o.scale = this.number(v.scale, [...path, "scale"], Number.MIN_VALUE) !== undefined ? [v.scale, v.scale, v.scale] : o.scale;
      else o.scale = this.vec3(v.scale, [...path, "scale"], (x, p) => this.number(x, p, Number.MIN_VALUE)) ?? o.scale;
    }
    if (v.material !== undefined) {
      if (typeof v.material === "string") o.material = v.material;
      else this.error([...path, "material"], "must be the name of a material");
    }
    if (v.visible !== undefined) {
      if (typeof v.visible === "boolean") o.visible = v.visible;
      else this.error([...path, "visible"], "must be true or false");
    }
    if (v.group !== undefined) {
      if (typeof v.group === "string" && v.group.split("/").every((s) => s.trim() !== "")) o.group = v.group;
      else this.error([...path, "group"], 'must be a path like "Floor 2/Kitchen", with no empty part');
    }
    if (v.meta !== undefined) {
      const meta = this.meta(v.meta, [...path, "meta"]);
      if (meta) o.meta = meta;
    }
    if (v.joints !== undefined) o.joints = this.joints(v.joints, [...path, "joints"], v.source);
    return o;
  }

  /** An object's own data, kept as written: in USD its prim's customData (geumul-cli's scene/usd.py),
   *  so only what that holds: text, numbers, true/false, objects of those, and lists of only text or only numbers. */
  private meta(v: unknown, path: Path): Record<string, unknown> | undefined {
    if (!isObj(v)) return void this.error(path, "must be an object of your own keys and values");
    if ("geumul" in v && path[path.length - 1] === "meta") return void this.error([...path, "geumul"], "is Geumul's own key; give it another name");
    let ok = true;
    for (const key of Object.keys(v)) {
      const x = v[key];
      if (isObj(x)) ok = this.meta(x, [...path, key]) !== undefined && ok;
      else if (Array.isArray(x)) {
        if (!(x.every((y) => typeof y === "string") || x.every((y) => typeof y === "number"))) {
          this.error([...path, key], "must be a list of only text or only numbers");
          ok = false;
        }
      } else if (!(typeof x === "string" || typeof x === "boolean" || typeof x === "number")) {
        this.error([...path, key], "must be text, a number, true or false, an object or a list");
        ok = false;
      }
    }
    return ok ? { ...v } : undefined;
  }

  /** A robot's joint values, as written: degrees or "0.4rad" for a turning joint, a length for a sliding one. */
  private joints(v: unknown, path: Path, written: unknown): Record<string, number | string> | undefined {
    if (!isObj(v)) return void this.error(path, 'must be an object of joint values, such as { "shoulder": 40 }');
    if (typeof written === "string" && !ROBOT_KINDS.some((k) => written.toLowerCase().endsWith(k))) return void this.error(path, "only a robot has joints: its source must be a .urdf or a MuJoCo .xml file");
    const out: Record<string, number | string> = {};
    for (const name of Object.keys(v)) {
      const x = v[name];
      if (Number.isFinite(x) || typeof x === "string") out[name] = x as number | string;
      else this.error([...path, name], 'must be a number, or a string such as "0.4rad" or "5cm"');
    }
    return out;
  }

  private build(v: unknown, path: Path): Primitive | undefined {
    if (!isObj(v)) return void this.error(path, "must be an object");
    if (v.script !== undefined) return void this.warn([...path, "script"], "scripts run in Blender, which v0 doesn't drive yet; this object is left out");
    const p = v.primitive;
    if (!PRIMITIVES.includes(p as (typeof PRIMITIVES)[number])) return void this.error([...path, "primitive"], `must be one of ${PRIMITIVES.join(", ")}`);
    const len = (key: string, dflt: number) => (v[key] === undefined ? dflt : this.length(v[key], [...path, key], { positive: true }));
    const known: Record<string, string[]> = {
      box: ["size"],
      sphere: ["radius"],
      cylinder: ["radius", "height"],
      cone: ["radius", "height"],
      torus: ["radius", "tube"],
      plane: ["size"],
    };
    for (const key of Object.keys(v)) if (key !== "primitive" && !known[p as string].includes(key)) this.warn([...path, key], `isn't a ${p as string} field; expected ${known[p as string].join(", ")}`);
    switch (p) {
      case "box": {
        const size = v.size === undefined ? ([1, 1, 1] as Vec3) : typeof v.size !== "object" ? len("size", 1) : this.vec3(v.size, [...path, "size"], (x, q) => this.length(x, q, { positive: true }));
        if (size === undefined) return undefined;
        return { primitive: "box", size: typeof size === "number" ? [size, size, size] : size };
      }
      case "sphere": {
        const radius = len("radius", 0.5);
        return radius === undefined ? undefined : { primitive: "sphere", radius };
      }
      case "cylinder":
      case "cone": {
        const radius = len("radius", 0.5);
        const height = len("height", 1);
        return radius === undefined || height === undefined ? undefined : { primitive: p, radius, height };
      }
      case "torus": {
        const radius = len("radius", 0.5);
        const tube = len("tube", 0.15);
        return radius === undefined || tube === undefined ? undefined : { primitive: "torus", radius, tube };
      }
      case "plane": {
        if (v.size === undefined) return { primitive: "plane", size: [1, 1] };
        if (!Array.isArray(v.size) || v.size.length !== 2) return void this.error([...path, "size"], "must be [width, depth]");
        const w = this.length(v.size[0], [...path, "size", 0], { positive: true });
        const d = this.length(v.size[1], [...path, "size", 1], { positive: true });
        return w === undefined || d === undefined ? undefined : { primitive: "plane", size: [w, d] };
      }
    }
    return undefined;
  }

  private material(v: unknown, path: Path): Material | undefined {
    if (!this.fields(v, path, ["baseColor", "roughness", "metallic", "emissive", "emissiveStrength", "opacity", "baseColorTexture"])) return undefined;
    const m: Material = { ...DEFAULT_MATERIAL };
    if (v.baseColor !== undefined) m.baseColor = this.color(v.baseColor, [...path, "baseColor"]) ?? m.baseColor;
    if (v.roughness !== undefined) m.roughness = this.number(v.roughness, [...path, "roughness"], 0, 1) ?? m.roughness;
    if (v.metallic !== undefined) {
      m.metallic = this.number(v.metallic, [...path, "metallic"], 0, 1) ?? m.metallic;
      if (m.metallic > 0.1 && m.metallic < 0.9) this.warn([...path, "metallic"], "is between 0.1 and 0.9; real materials are metal (1) or not (0)");
    }
    if (v.emissive !== undefined) m.emissive = this.color(v.emissive, [...path, "emissive"]) ?? m.emissive;
    if (v.emissiveStrength !== undefined) m.emissiveStrength = this.number(v.emissiveStrength, [...path, "emissiveStrength"], 0) ?? m.emissiveStrength;
    if (v.opacity !== undefined) m.opacity = this.number(v.opacity, [...path, "opacity"], 0, 1) ?? m.opacity;
    if (v.baseColorTexture !== undefined) m.baseColorTexture = this.file(v.baseColorTexture, [...path, "baseColorTexture"], [".png", ".jpg", ".jpeg", ".webp"]);
    return m;
  }

  private light(v: unknown, path: Path): Light | undefined {
    if (!this.fields(v, path, ["type", "color", "intensity", "at", "direction", "target", "angle", "shadow"])) return undefined;
    if (v.type !== "point" && v.type !== "spot" && v.type !== "directional") {
      return void this.error([...path, "type"], 'must be "point", "spot" or "directional" (glTF\'s light types)');
    }
    const l: Light = {
      type: v.type,
      color: "#ffffff",
      intensity: v.type === "directional" ? 3 : 100,
      at: [0, 2, 0],
      direction: [-0.4, -1, -0.3],
      angle: 30,
      shadow: false,
    };
    if (v.color !== undefined) l.color = this.color(v.color, [...path, "color"]) ?? l.color;
    if (v.intensity !== undefined) l.intensity = this.number(v.intensity, [...path, "intensity"], 0) ?? l.intensity;
    if (v.at !== undefined) {
      if (l.type === "directional") this.warn([...path, "at"], "a directional light has no position; use direction");
      l.at = this.vec3(v.at, [...path, "at"], (x, p) => this.length(x, p)) ?? l.at;
    }
    if (v.direction !== undefined) {
      if (l.type !== "directional") this.warn([...path, "direction"], "only directional lights take a direction; aim a spot light with target");
      const d = this.vec3(v.direction, [...path, "direction"], (x, p) => this.number(x, p));
      if (d && d.every((x) => x === 0)) this.error([...path, "direction"], "can't be [0, 0, 0]");
      else if (d) l.direction = d;
    }
    if (v.target !== undefined) {
      if (typeof v.target === "string") l.target = v.target;
      else l.target = this.vec3(v.target, [...path, "target"], (x, p) => this.length(x, p));
    }
    if (v.angle !== undefined) l.angle = this.number(v.angle, [...path, "angle"], 0.1, 90) ?? l.angle;
    if (v.shadow !== undefined) {
      if (typeof v.shadow === "boolean") l.shadow = v.shadow;
      else this.error([...path, "shadow"], "must be true or false");
    }
    return l;
  }

  /** A rule that places copies of one thing: in rows, a grid or an arc. */
  private layout(v: unknown, path: Path, objects: Record<string, SceneObject>): Layout | undefined {
    if (!isObj(v)) return void this.error(path, "must be an object");
    const kind = v.kind;
    if (typeof kind !== "string" || !Object.hasOwn(LAYOUT_FIELDS, kind)) return void this.error([...path, "kind"], 'must be "rows", "grid", "arc", "along-path" or "scatter"');
    const k = kind as Layout["kind"];
    this.fields(v, path, LAYOUT_FIELDS[k]);
    const across = k === "grid" ? "columns" : "seats";
    const one = across.slice(0, -1);
    const pitch = k === "grid" ? "columnPitch" : "seatPitch";
    const seated = k === "rows" || k === "arc" || k === "grid";
    const an = "aeiou".includes(k[0]) ? "an" : "a";
    for (const key of LAYOUT_NEEDS[k]) {
      if (v[key] === undefined) this.error([...path, key], `missing; ${an} ${k} layout needs it`);
    }
    const out: Record<string, unknown> = { kind: k };
    const put = (key: string, value: unknown) => {
      if (value !== undefined) out[key] = value;
    };
    if (v.of !== undefined) {
      if (typeof v.of === "string" && objects[v.of]) out.of = v.of;
      else if (typeof v.of === "string" && !SOURCE_KINDS.some((x) => (v.of as string).toLowerCase().endsWith(x))) this.error([...path, "of"], `no object named "${v.of}", and not a model file`);
      else put("of", this.file(v.of, [...path, "of"], SOURCE_KINDS));
    }
    if (k !== "along-path" && v.at !== undefined) put("at", this.vec3(v.at, [...path, "at"], (x, p) => this.length(x, p)));
    if (v.facing !== undefined) {
      if (typeof v.facing === "string") {
        if (objects[v.facing]) out.facing = v.facing;
        else this.error([...path, "facing"], `no object named "${v.facing}"`);
      } else put("facing", this.vec3(v.facing, [...path, "facing"], (x, p) => this.length(x, p)));
    }
    if (!seated) this.loose(v, path, k, out);
    for (const key of seated ? ["rows", across] : []) if (v[key] !== undefined) put(key, this.count(v[key], [...path, key]));
    const rows = out.rows as number | undefined;
    const last = out[across] as number | undefined;
    if (rows !== undefined && last !== undefined && rows * last > MAX_PLACED) this.error(path, `places ${rows * last} objects; at most ${MAX_PLACED}`);
    for (const key of seated ? ["rowPitch", pitch, "aisleWidth", ...(k === "arc" ? ["radius"] : [])] : []) {
      if (v[key] !== undefined) put(key, this.length(v[key], [...path, key], { positive: true }));
    }
    const aisles = seated ? v.aisles : undefined;
    if (aisles !== undefined) {
      if (!Array.isArray(aisles) || !aisles.every((x) => Number.isInteger(x))) this.error([...path, "aisles"], `must be a list of ${one} numbers, such as [10]`);
      else {
        const bad = aisles.findIndex((x: number, i) => x < 1 || (last !== undefined && x >= last) || (i > 0 && x <= aisles[i - 1]));
        if (bad >= 0) this.error([...path, "aisles", bad], `must be from 1 to ${last ? last - 1 : "the last but one"}, each more than the one before`);
        else out.aisles = aisles;
        if (aisles.length && v.aisleWidth === undefined) this.error([...path, "aisleWidth"], "missing; aisles need a width");
      }
    }
    if (v.gap !== undefined) {
      put("gap", this.length(v.gap, [...path, "gap"]));
      if (((out.gap as number | undefined) ?? 0) < 0) {
        this.error([...path, "gap"], "can't be less than 0");
        delete out.gap;
      }
    }
    if (v.count !== undefined) put("count", this.count(v.count, [...path, "count"]));
    const names = v.names !== undefined ? v.names : seated ? `{of}-{row}{${one}}` : "{of}-{n}";
    const words = typeof names === "string" ? [...names.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]) : [];
    const stray = words.find((w) => !(seated ? ["of", "row", one, "n"] : ["of", "n"]).includes(w));
    if (!seated) {
      if (typeof names !== "string" || !names.includes("{n}")) this.error([...path, "names"], "must be a name with {n} in it");
      else if (stray !== undefined) this.error([...path, "names"], `has {${stray}}; ${an} ${k} layout's names take {of} and {n}`);
      else out.names = names;
    } else if (typeof names !== "string" || !names) this.error([...path, "names"], `must be a name with {row}, {${one}} or {n} in it`);
    else if (stray !== undefined) this.error([...path, "names"], `has {${stray}}; ${an} ${k} layout's names take {of}, {row}, {${one}} and {n}`);
    else if (!names.includes("{n}") && !(names.includes("{row}") && names.includes(`{${one}}`))) this.error([...path, "names"], `must name each one apart: use {n}, or both {row} and {${one}}`);
    else out.names = names;
    const group = v.group !== undefined ? v.group : path[path.length - 1];
    if (typeof group === "string" && group.split("/").every((p) => p.trim())) out.group = group;
    else this.error([...path, "group"], 'must be a path like "Floor 2/Kitchen", with no empty part');
    return out as unknown as Layout;
  }

  /** An along-path or scatter layout's own fields, into `out`. */
  private loose(v: Record<string, unknown>, path: Path, k: Layout["kind"], out: Record<string, unknown>): void {
    const put = (key: string, value: unknown) => {
      if (value !== undefined) out[key] = value;
    };
    if (k === "along-path") {
      const points = v.path;
      if (points !== undefined) {
        if (!Array.isArray(points) || points.length < 2) this.error([...path, "path"], "must be a list of two or more points, such as [[0, 0, 0], [10, 0, 0]]");
        else {
          const got = points.map((p, i) => this.vec3(p, [...path, "path", i], (x, q) => this.length(x, q)));
          if (got.every((g) => g !== undefined)) out.path = got;
        }
      }
      if (v.pitch !== undefined) put("pitch", this.length(v.pitch, [...path, "pitch"], { positive: true }));
      const pts = out.path as Vec3[] | undefined;
      const step = out.pitch as number | undefined;
      if (pts && step !== undefined) {
        let total = 0;
        for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
        const n = Math.floor(total / step + 1e-9) + 1;
        if (n > MAX_PLACED) this.error(path, `places ${n} objects; at most ${MAX_PLACED}`);
      }
      return;
    }
    const area = v.area;
    if (area !== undefined) {
      if (!Array.isArray(area) || area.length !== 2) this.error([...path, "area"], 'must be a width and a depth, such as ["8m", "5m"]');
      else {
        const got = area.map((x, i) => this.length(x, [...path, "area", i], { positive: true }));
        if (got.every((g) => g !== undefined)) out.area = got;
      }
    }
    if (v.copies !== undefined) {
      put("copies", this.count(v.copies, [...path, "copies"]));
      if (((out.copies as number | undefined) ?? 0) > MAX_PLACED) {
        this.error([...path, "copies"], `at most ${MAX_PLACED}`);
        delete out.copies;
      }
    }
    if (v.spacing !== undefined) put("spacing", this.length(v.spacing, [...path, "spacing"], { positive: true }));
    const seed = v.seed;
    if (seed === undefined) out.seed = 0;
    else if (Number.isInteger(seed) && (seed as number) >= 0) out.seed = seed;
    else this.error([...path, "seed"], "must be a whole number, 0 or more");
  }

  private count(v: unknown, path: Path): number | undefined {
    if (!Number.isInteger(v) || (v as number) < 1) return void this.error(path, "must be a whole number, at least 1");
    return v as number;
  }

  private environment(v: unknown, path: Path): Scene["environment"] {
    const env = { hdri: "studio", intensity: 1, rotate: 0 };
    if (v === undefined) return env;
    if (!this.fields(v, path, ["hdri", "intensity", "rotate"])) return env;
    if (v.hdri !== undefined) {
      if (typeof v.hdri === "string" && (BUILT_IN_HDRIS as readonly string[]).includes(v.hdri)) env.hdri = v.hdri;
      else env.hdri = this.file(v.hdri, [...path, "hdri"], HDRI_KINDS) ?? env.hdri;
    }
    if (v.intensity !== undefined) env.intensity = this.number(v.intensity, [...path, "intensity"], 0) ?? env.intensity;
    if (v.rotate !== undefined) env.rotate = this.number(v.rotate, [...path, "rotate"]) ?? env.rotate;
    return env;
  }

  private look(v: unknown, path: Path): Scene["look"] {
    const look: Scene["look"] = { toneMapping: "pbr-neutral", exposure: 0 };
    if (v === undefined) return look;
    if (!this.fields(v, path, ["toneMapping", "exposure"])) return look;
    if (v.toneMapping !== undefined) {
      if (v.toneMapping === "pbr-neutral" || v.toneMapping === "none") look.toneMapping = v.toneMapping;
      else this.error([...path, "toneMapping"], 'must be "pbr-neutral" (Khronos PBR Neutral, on both renderers) or "none"');
    }
    if (v.exposure !== undefined) look.exposure = this.number(v.exposure, [...path, "exposure"], -10, 10) ?? look.exposure;
    return look;
  }

  private camera(v: unknown, path: Path): Camera {
    const cam: Camera = { view: "iso", fit: 0.8, fov: 35, size: [1600, 1200], background: "transparent" };
    if (v === undefined) return cam;
    if (!this.fields(v, path, ["view", "fit", "fov", "size", "background", "at", "target"])) return cam;
    if (v.view !== undefined) {
      if (VIEWS.includes(v.view as (typeof VIEWS)[number])) cam.view = v.view as View;
      else if (Array.isArray(v.view) && v.view.length === 2 && v.view.every((x) => typeof x === "number")) cam.view = v.view as [number, number];
      else this.error([...path, "view"], `must be one of ${VIEWS.join(", ")}, or [azimuth, elevation] in degrees`);
    }
    if (v.fit !== undefined) cam.fit = this.number(v.fit, [...path, "fit"], 0.05, 1) ?? cam.fit;
    if (v.fov !== undefined) cam.fov = this.number(v.fov, [...path, "fov"], 1, 170) ?? cam.fov;
    if (v.size !== undefined) {
      if (Array.isArray(v.size) && v.size.length === 2 && v.size.every((x) => Number.isInteger(x) && x > 0 && x <= 8192)) cam.size = v.size as [number, number];
      else this.error([...path, "size"], "must be [width, height] in pixels, up to 8192");
    }
    if (v.background !== undefined) {
      if (v.background === "transparent") cam.background = "transparent";
      else cam.background = this.color(v.background, [...path, "background"]) ?? cam.background;
    }
    // where it stands and what it looks at: a render stands there; view and fit
    // still frame what's rendered by angle (--view, a sheet, a turntable)
    if (v.at !== undefined) {
      const at = this.vec3(v.at, [...path, "at"], (x, p) => this.length(x, p));
      if (at) cam.at = at;
    }
    if (v.target !== undefined) {
      const target = this.vec3(v.target, [...path, "target"], (x, p) => this.length(x, p));
      if (target) cam.target = target;
      if (v.at === undefined) this.warn([...path, "target"], "does nothing without camera.at");
    }
    return cam;
  }

  /** Each shot: its length, its frame rate, its markers, and keys on fields the scene has. */
  private shots(raw: Obj, base: Scene): Record<string, Shot> {
    const v = raw.shots;
    const out: Record<string, Shot> = {};
    if (v === undefined) return out;
    if (!isObj(v)) {
      this.error(["shots"], "must be an object keyed by shot name");
      return out;
    }
    for (const [name, shot] of Object.entries(v)) {
      const path: Path = ["shots", name];
      if (!SHOT_NAME.test(name)) this.error(path, "isn't a shot name: letters, digits, - and _, starting with a letter or digit");
      else if (SHOT_WORDS.includes(name)) this.error(path, `is one of geumul shot's own words (${SHOT_WORDS.join(", ")}); call the shot something else`);
      else {
        const read = this.shot(shot, path, raw, base);
        if (read) out[name] = read;
      }
    }
    return out;
  }

  private shot(v: unknown, path: Path, raw: Obj, base: Scene): Shot | undefined {
    if (!this.fields(v, path, ["duration", "fps", "markers", "tracks"])) return undefined;
    const shot: Shot = { duration: 0, fps: 24, markers: [], tracks: {} };
    let duration: number | undefined;
    if (v.duration === undefined) this.error([...path, "duration"], "missing; how long the shot is, in seconds");
    else if (typeof v.duration !== "number" || !Number.isFinite(v.duration) || !(v.duration > 0 && v.duration <= 3600)) this.error([...path, "duration"], "must be a number of seconds, more than 0 and up to 3600");
    else duration = shot.duration = v.duration;
    if (v.fps !== undefined) {
      if (Number.isInteger(v.fps) && (v.fps as number) >= 1 && (v.fps as number) <= 120) shot.fps = v.fps as number;
      else this.error([...path, "fps"], "must be a whole number of frames a second, from 1 to 120");
    }
    if (v.markers !== undefined) {
      if (!Array.isArray(v.markers)) this.error([...path, "markers"], 'must be a list, such as [{ "t": 0.8, "label": "lands" }]');
      else
        v.markers.forEach((m: unknown, i: number) => {
          const mp: Path = [...path, "markers", i];
          if (!this.fields(m, mp, ["t", "label"])) return;
          const t = this.time(m.t, [...mp, "t"], duration);
          if (typeof m.label !== "string" || !m.label.trim()) this.error([...mp, "label"], "must be a few words");
          else if (t !== undefined) shot.markers.push({ t, label: m.label });
        });
    }
    if (v.tracks !== undefined) {
      if (!isObj(v.tracks)) this.error([...path, "tracks"], 'must be an object keyed by path, such as { "camera.at": [...] }');
      else
        for (const [key, keys] of Object.entries(v.tracks)) {
          const track = this.track(key, keys, [...path, "tracks", key], duration, raw, base);
          if (track) shot.tracks[key] = track;
        }
    }
    return shot;
  }

  /** A moment in a shot, in seconds from its start; past its end only warns. */
  private time(t: unknown, path: Path, duration: number | undefined): number | undefined {
    if (t === undefined) return void this.error(path, "missing; when, in seconds from the shot's start");
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0) return void this.error(path, "must be a number of seconds, 0 or more");
    if (duration !== undefined && t > duration) this.warn(path, `is past the shot's end (${duration} s), so the shot never reaches it`);
    return t;
  }

  /** Whether a track's path names a field a shot can key, on something the scene has. */
  private keyable(field: Path, path: Path, base: Scene): field is [Owner, ...(string | number)[]] {
    const owner = field[0];
    const fields: readonly string[] | undefined = typeof owner === "string" && Object.hasOwn(KEYABLE, owner) ? KEYABLE[owner as Owner] : undefined;
    const size = NAMED.includes(owner as string) ? 3 : 2;
    const last = field.at(-1);
    if (!fields || field.length !== size || typeof last !== "string" || !fields.includes(last)) {
      const said = (Object.entries(KEYABLE) as [Owner, readonly string[]][]).map(([o, f]) => `${OWNER_WORDS[o]} ${either([...f])}`).join("; ");
      this.error(path, `can't be keyed. A shot keys ${said}`);
      return false;
    }
    if (NAMED.includes(owner as string) && !Object.hasOwn(base[owner as "objects" | "lights" | "materials"], String(field[1]))) {
      this.error(path, `no ${String(owner).replace(/s$/, "")} named "${field[1]}" in the scene`);
      return false;
    }
    return true;
  }

  private track(key: string, keys: unknown, path: Path, duration: number | undefined, raw: Obj, base: Scene): Key[] | undefined {
    let field: Path;
    try {
      field = parsePath(key);
    } catch {
      return void this.error(path, "isn't a path, such as camera.at or objects.chair.rotate");
    }
    if (!this.keyable(field, path, base)) return undefined;
    if (!Array.isArray(keys) || !keys.length) return void this.error(path, 'must be a list of keys, such as [{ "t": 0, "value": [0, 1, 3] }]');
    const out: Key[] = [];
    let last: number | undefined;
    keys.forEach((k: unknown, i: number) => {
      const kp: Path = [...path, i];
      if (!this.fields(k, kp, ["t", "value"])) return;
      let t = this.time(k.t, [...kp, "t"], duration);
      if (t !== undefined && last !== undefined && t <= last) {
        this.error([...kp, "t"], `must be after the key before it, at ${last} s`);
        t = undefined;
      } else if (t !== undefined) last = t;
      if (!Object.hasOwn(k, "value")) return void this.error([...kp, "value"], "missing; what the field is at this moment");
      const value = this.keyValue(raw, base, field, k.value, [...kp, "value"]);
      if (t !== undefined && value !== undefined) out.push({ t, value });
    });
    return out;
  }

  /** A key's value, read as its field is: put in place, its owner checked again. */
  private keyValue(raw: Obj, base: Scene, field: Path, value: unknown, path: Path): unknown {
    const ownerPath = field.slice(0, -1);
    const name = String(field.at(-1));
    let written: unknown = raw;
    for (const seg of ownerPath) written = isObj(written) ? written[String(seg)] : undefined;
    const owner = isObj(written) ? { ...written, [name]: value } : { [name]: value };
    const check = new Checker({});
    check.units = this.units;
    const kind = field[0] as Owner;
    const got: unknown =
      kind === "camera" ? check.camera(owner, ownerPath)
      : kind === "objects" ? check.object(owner, ownerPath)
      : kind === "lights" ? check.light(owner, ownerPath)
      : kind === "materials" ? check.material(owner, ownerPath)
      : kind === "environment" ? check.environment(owner, ownerPath)
      : check.look(owner, ownerPath);
    const here = formatPath(field);
    const before = this.problems.length;
    for (const problem of check.problems) {
      const at = problem.path;
      if (problem.level === "error" && (at === here || at.startsWith(`${here}.`) || at.startsWith(`${here}[`))) this.problems.push({ ...problem, path: formatPath(path) + at.slice(here.length) });
    }
    if (this.problems.length > before || !isObj(got) || !(name in got)) return undefined;
    const out = got[name];
    if (kind === "objects" && name === "material" && !Object.hasOwn(base.materials, out as string)) return void this.error(path, `no material named "${out}" in materials`);
    if (kind === "lights" && name === "target" && typeof out === "string" && !Object.hasOwn(base.objects, out)) return void this.error(path, `no object named "${out}"`);
    return out;
  }

  /** Each variant names only what differs from the base, and can't add anything. */
  private variants(raw: Obj, base: Scene): Record<string, unknown> {
    const v = raw.variants;
    if (v === undefined) return {};
    if (!isObj(v)) {
      this.error(["variants"], "must be an object keyed by variant name");
      return {};
    }
    for (const [name, overrides] of Object.entries(v)) {
      const path: Path = ["variants", name];
      if (!isObj(overrides)) {
        this.error(path, "must be an object of overrides");
        continue;
      }
      let merged: unknown = raw;
      if (overrides.shots !== undefined) this.error([...path, "shots"], "a variant can't hold shots");
      for (const [p, value] of leaves(overrides)) {
        if (p[0] === "variants") {
          this.error([...path, ...p], "a variant can't hold variants");
          continue;
        }
        if (p[0] === "shots") continue;
        if ((p[0] === "objects" || p[0] === "lights" || p[0] === "materials") && p.length >= 2) {
          const group = base[p[0] as "objects" | "lights" | "materials"];
          if (!Object.hasOwn(group, p[1] as string)) {
            this.error([...path, ...p.slice(0, 2)], `the base scene has no ${String(p[0]).replace(/s$/, "")} named "${p[1]}"; a variant can only change what's there`);
            continue;
          }
        }
        merged = setAt(merged, p, value);
      }
      const check = new Checker(this.opts);
      // the base's shots are checked once, above
      check.scene({ ...(merged as Obj), variants: undefined, shots: undefined });
      for (const problem of check.problems) {
        if (problem.level === "error") this.problems.push({ ...problem, path: `${formatPath(path)} → ${problem.path}`, message: problem.message });
      }
    }
    return v;
  }
}

/** Every leaf of an override object, as [path, value]. Arrays are leaves. */
function leaves(o: Obj, prefix: Path = []): [Path, unknown][] {
  const out: [Path, unknown][] = [];
  for (const [k, v] of Object.entries(o)) {
    if (isObj(v)) out.push(...leaves(v, [...prefix, k]));
    else out.push([[...prefix, k], v]);
  }
  return out;
}
