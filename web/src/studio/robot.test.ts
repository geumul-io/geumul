import { readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { URDFRobot } from "urdf-loader";
import { jointValue } from "@/scene/robot.ts";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "./scene-view";
import { jointsOf } from "./joints";
import { asUrdf } from "./robot";

afterEach(() => vi.unstubAllGlobals());

// the CLI tests' arm: revolute, prismatic, continuous, a mimic, a fixed tool point, and an STL through package://
const ARM = path.join(__dirname, "../../../geumul-cli/tests/fixtures/robot/arm_description");
const URDF = readFileSync(path.join(ARM, "urdf/arm.urdf"), "utf8");
const STL = readFileSync(path.join(ARM, "meshes/base.stl"));
const MESH = "package://arm_description/meshes/base.stl";

const urlOf = (req: string | Request) => (typeof req === "string" ? req : req.url);

function serve() {
  const fetch = vi.fn(async (req: string | Request) => {
    const url = urlOf(req);
    if (url.startsWith("http://geumul.test/files/arm.urdf")) return new Response(URDF);
    if (url === "http://geumul.test/files/base.stl") return new Response(STL);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function apply(v: SceneView, joints: Record<string, number | string>) {
  const { scene, problems } = checkScene({ geumul: 1, units: "cm", objects: { arm: { source: "arm.urdf", joints } } });
  expect(problems.filter((p) => p.level === "error")).toEqual([]);
  v.apply(scene!, { "arm.urdf": { url: "http://geumul.test/files/arm.urdf", mtime: 1, meshes: { [MESH]: "http://geumul.test/files/base.stl" } } });
}

function view() {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  return v;
}

const settle = () => new Promise((r) => setTimeout(r, 30));
const robotIn = (v: SceneView) => {
  let robot: URDFRobot | undefined;
  v.root.traverse((o) => {
    if ((o as URDFRobot).isURDFRobot) robot = o as URDFRobot;
  });
  return robot!;
};

describe("a robot in a scene", () => {
  it("loads the .urdf and its meshes from the URLs the server found, stood up y", async () => {
    const fetch = serve();
    const v = view();
    apply(v, { shoulder: 45 });
    await settle();
    expect(v.progress()).toEqual({ done: 1, total: 1, failed: [] });
    expect(fetch.mock.calls.map((c) => urlOf(c[0]))).toEqual(["http://geumul.test/files/arm.urdf?v=1", "http://geumul.test/files/base.stl"]);
    const robot = robotIn(v);
    expect(robot.parent!.rotation.x).toBeCloseTo(-Math.PI / 2);
    // the base's STL is drawn under its link
    let stl = 0;
    robot.links.base_link.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry.attributes.position.count === 36) stl++;
    });
    expect(stl).toBe(1);
    // the tool point, as the CLI puts it at rest (0, 0.89, 0); here the shoulder turns it on the spot
    v.root.updateMatrixWorld(true);
    const tcp = new THREE.Vector3().setFromMatrixPosition(robot.links.tcp.matrixWorld);
    expect(tcp.toArray().map((x) => +x.toFixed(4))).toEqual([0, 0.89, 0]);
  });

  it("poses it from the joints, and moves it again without loading it again", async () => {
    const fetch = serve();
    const v = view();
    apply(v, { shoulder: 45, elbow: "0.4rad", slide: 5 });
    await settle();
    const robot = robotIn(v);
    expect(robot.joints.shoulder.angle).toBeCloseTo(Math.PI / 4);
    expect(robot.joints.elbow.angle).toBeCloseTo(0.4);
    expect(robot.joints.slide.angle).toBeCloseTo(0.05);
    const calls = fetch.mock.calls.length;
    apply(v, { shoulder: -30, grip: 20 });
    expect(robot.joints.shoulder.angle).toBeCloseTo(-Math.PI / 6);
    // left out: back to rest
    expect(robot.joints.elbow.angle).toBe(0);
    // a mimic follows its joint
    expect(robot.joints.grip_mirror.angle).toBeCloseTo((-20 * Math.PI) / 180);
    expect(fetch.mock.calls.length).toBe(calls);
  });

  it("says when the .urdf isn't there", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const v = view();
    apply(v, {});
    await settle();
    expect(v.progress().failed.map((f) => f.name)).toEqual(["arm"]);
  });
});

describe("a MuJoCo robot", () => {
  it("is fetched as the URDF the server writes of it", () => {
    expect(asUrdf("/api/projects/p/files/arm.xml?v=3")).toBe("/api/projects/p/files/arm.xml?v=3&as=urdf");
    expect(asUrdf("/api/projects/p/files/arm.XML")).toBe("/api/projects/p/files/arm.XML?as=urdf");
    expect(asUrdf("/api/projects/p/files/arm.urdf?v=3")).toBe("/api/projects/p/files/arm.urdf?v=3");
  });

  it("draws an ellipsoid as a sphere it makes, stretched", async () => {
    // as geumul-cli's to_urdf writes an MJCF ellipsoid
    const urdf = `<robot name="m"><link name="world"><visual><origin xyz="0 0 0" rpy="0 0 0"/><geometry><mesh filename="geumul:sphere" scale="0.1 0.2 0.3"/></geometry></visual></link></robot>`;
    const fetch = vi.fn(async (_req: string | Request) => new Response(urdf));
    vi.stubGlobal("fetch", fetch);
    const v = view();
    const { scene } = checkScene({ geumul: 1, objects: { m: { source: "m.xml" } } });
    v.apply(scene!, { "m.xml": { url: "http://geumul.test/files/m.xml", mtime: 2, meshes: {} } });
    await settle();
    expect(v.progress()).toEqual({ done: 1, total: 1, failed: [] });
    expect(fetch.mock.calls.map((c) => urlOf(c[0]))).toEqual(["http://geumul.test/files/m.xml?v=2&as=urdf"]);
    v.root.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(robotIn(v)).getSize(new THREE.Vector3());
    // stood up: its z (0.6) is the scene's y; a sphere of 30 segments falls a hair short of its poles
    expect(size.toArray().map((x) => +x.toFixed(2))).toEqual([0.2, 0.6, 0.4]);
  });
});

describe("joint values", () => {
  it("are degrees or radians for a turning joint, lengths for a sliding one", () => {
    expect(jointValue("revolute", 90, "cm")).toBeCloseTo(Math.PI / 2);
    expect(jointValue("continuous", "0.4rad", "cm")).toBeCloseTo(0.4);
    expect(jointValue("revolute", "-30deg", "cm")).toBeCloseTo(-Math.PI / 6);
    expect(jointValue("prismatic", 5, "cm")).toBeCloseTo(0.05);
    expect(jointValue("prismatic", "8mm", "m")).toBeCloseTo(0.008);
    expect(jointValue("revolute", "far", "cm")).toBeUndefined();
    expect(jointValue("fixed", 1, "cm")).toBeUndefined();
  });

  it("are checked for their shape here, and against the robot by the server", () => {
    const errors = (objects: unknown) =>
      checkScene({ geumul: 1, objects })
        .problems.filter((p) => p.level === "error")
        .map((p) => `${p.path}: ${p.message}`);
    expect(errors({ a: { source: "chair.glb", joints: { x: 1 } } })).toEqual(["objects.a.joints: only a robot has joints: its source must be a .urdf or a MuJoCo .xml file"]);
    expect(errors({ a: { source: "arm.xml", joints: { x: 1 } } })).toEqual([]);
    expect(errors({ a: { source: "arm.urdf", joints: { x: true } } })).toEqual(['objects.a.joints.x: must be a number, or a string such as "0.4rad" or "5cm"']);
    expect(errors({ a: { source: "arm.urdf", joints: [1] } })).toEqual(['objects.a.joints: must be an object of joint values, such as { "shoulder": 40 }']);
    expect(errors({ a: { source: "arm.stl" } })).toEqual(["objects.a.source: must be a .glb, .gltf, .usd, .usda, .usdc, .usdz, .urdf or .xml file"]);
    expect(errors({ a: { source: "arm.urdf", joints: { shoulder: 400 } } })).toEqual([]);
  });
});

describe("a robot's joints, for the properties panel", () => {
  it("are listed once it loads: types, limits, the joint a mimic follows; a continuous joint has no limits", async () => {
    serve();
    const v = view();
    expect(v.robots()).toEqual({});
    apply(v, { shoulder: 40 });
    await settle();
    const joints = v.robots().arm;
    expect(joints.map((j) => j.name)).toEqual(["shoulder", "elbow", "slide", "wrist", "grip", "grip_mirror", "tool_point"]);
    expect(joints.find((j) => j.name === "elbow")).toEqual({ name: "elbow", type: "revolute", lower: -2, upper: 2 });
    expect(joints.find((j) => j.name === "slide")).toEqual({ name: "slide", type: "prismatic", lower: 0, upper: 0.1 });
    expect(joints.find((j) => j.name === "wrist")).toEqual({ name: "wrist", type: "continuous" });
    expect(joints.find((j) => j.name === "grip_mirror")?.mimic).toBe("grip");
    // valued from the file, as it's posed: written, else at rest
    const valued = jointsOf(joints, { shoulder: 40, slide: "5cm" }, "cm");
    expect(valued.find((j) => j.name === "shoulder")?.value).toBeCloseTo((40 * Math.PI) / 180);
    expect(valued.find((j) => j.name === "slide")).toMatchObject({ value: 0.05, raw: "5cm" });
    expect(valued.find((j) => j.name === "grip")).toMatchObject({ value: 0, raw: undefined });
  });
});
