// A scene as geumul uses it once the file is read and checked: every length in
// metres, every angle in degrees, every default filled in. The file itself is
// looser (units on lengths, optional fields); see validate.ts.

export type Vec3 = [number, number, number];

export type Primitive =
  | { primitive: "box"; size: Vec3 }
  | { primitive: "sphere"; radius: number }
  | { primitive: "cylinder"; radius: number; height: number }
  | { primitive: "cone"; radius: number; height: number }
  | { primitive: "torus"; radius: number; tube: number }
  | { primitive: "plane"; size: [number, number] };

export interface SceneObject {
  /** A GLB or a robot (.urdf), relative to the project root (or to the scene file, with ./ or ../). */
  source?: string;
  build?: Primitive;
  at: Vec3;
  /** Degrees, applied X then Y then Z. */
  rotate: Vec3;
  scale: Vec3;
  material?: string;
  visible: boolean;
  /** Where it sits in the outliner: "Floor 2/Kitchen". Organisation only. Read it with groupPath. */
  group?: string;
  /** A robot's joint values, as written: degrees or "0.4rad" for a turning joint, a length for a sliding one. See robot.ts. */
  joints?: Record<string, number | string>;
  /** Its own data, kept as written; in USD, its prim's customData. Geumul reads it and leaves it alone. */
  meta?: Record<string, unknown>;
}

export interface Material {
  baseColor: string;
  roughness: number;
  metallic: number;
  emissive: string;
  emissiveStrength: number;
  opacity: number;
  baseColorTexture?: string;
}

export interface Light {
  type: "point" | "spot" | "directional";
  color: string;
  /** glTF units: candela for point and spot, lux for directional. */
  intensity: number;
  at: Vec3;
  /** For directional lights: which way the light travels. */
  direction: Vec3;
  /** An object's name, or a point, for spot lights. */
  target?: string | Vec3;
  /** Spot cone half-angle, degrees. */
  angle: number;
  shadow: boolean;
}

export type View = "front" | "back" | "left" | "right" | "top" | "iso" | [number, number];

export interface Camera {
  view: View;
  /** How much of the frame the scene fills, 0–1. */
  fit: number;
  /** Vertical, degrees. */
  fov: number;
  size: [number, number];
  background: "transparent" | string;
  /** Where the camera stands for a render; view and fit still frame renders by angle. */
  at?: Vec3;
  /** What it looks at, with at: the middle of the scene when not given. */
  target?: Vec3;
}

/** A moment of a track: the field's value at t seconds, read as the field is (lengths in metres). */
export interface Key {
  t: number;
  value: unknown;
}

/** A camera move, or any change over time: keys on fields the scene has, by their paths ("camera.at"). See shots.ts. */
export interface Shot {
  /** Seconds. */
  duration: number;
  fps: number;
  markers: { t: number; label: string }[];
  /** Keyed by path, as written; each list in time order. */
  tracks: Record<string, Key[]>;
}

export interface Scene {
  geumul: 1;
  units: string;
  up: "+y";
  objects: Record<string, SceneObject>;
  materials: Record<string, Material>;
  lights: Record<string, Light>;
  environment: { hdri: string; intensity: number; rotate: number };
  look: { toneMapping: "pbr-neutral" | "none"; exposure: number };
  camera: Camera;
  shots: Record<string, Shot>;
  /** Overrides of the base scene, kept as written. */
  variants: Record<string, unknown>;
  checks: Record<string, unknown>;
}

export interface Problem {
  /** A path into the file, as formatPath writes it. Empty for the whole file. */
  path: string;
  message: string;
  level: "error" | "warn";
}

/** An object's group as its parts, spaces round each trimmed: "Floor 2 / Kitchen" → ["Floor 2", "Kitchen"]. */
export function groupPath(group: string | undefined): string[] {
  return group ? group.split("/").map((p) => p.trim()) : [];
}
