// Reads a scene file's text into a Scene, with one Problem per thing wrong.
// No Node imports: the page runs this too, to preview an edit before it's
// written. File checks (does `parts/seat.glb` exist?) come in as a callback.

import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { formatPath, setAt, type Path } from "./paths.ts";
import type { Camera, Light, Material, Primitive, Problem, Scene, SceneObject, Vec3, View } from "./types.ts";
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
const SOURCE_KINDS = [".glb", ".gltf", ...ROBOT_KINDS];
const TOP_LEVEL = new Set(["geumul", "units", "up", "objects", "materials", "lights", "environment", "look", "camera", "variants", "checks", "$schema"]);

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
    if (raw.up !== undefined && raw.up !== "+y") this.error(["up"], 'must be "+y", glTF\'s convention; geumul converts imports to it');
    for (const key of Object.keys(raw)) if (!TOP_LEVEL.has(key)) this.warn([key], "isn't a scene field; geumul ignores it");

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
      variants: {},
      checks: isObj(raw.checks) ? raw.checks : {},
    };
    if (raw.checks !== undefined && !isObj(raw.checks)) this.error(["checks"], "must be an object");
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
    if (v < min || v > max) return void this.error(path, max === Infinity ? `must be at least ${min}` : `must be between ${min} and ${max}`);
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
    if (!this.fields(v, path, ["source", "build", "at", "rotate", "scale", "material", "visible", "group", "joints"])) return undefined;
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
    if (v.joints !== undefined) o.joints = this.joints(v.joints, [...path, "joints"], v.source);
    return o;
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
    if (!this.fields(v, path, ["view", "fit", "fov", "size", "background"])) return cam;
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
    return cam;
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
      for (const [p, value] of leaves(overrides)) {
        if (p[0] === "variants") {
          this.error([...path, ...p], "a variant can't hold variants");
          continue;
        }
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
      check.scene({ ...(merged as Obj), variants: undefined });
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
