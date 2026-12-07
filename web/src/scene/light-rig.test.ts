import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { BUILT_IN_HDRI_URL, defaultLighting, LightRig, modelLighting, readLighting } from "./light-rig";

describe("a model's lighting", () => {
  it("is the default until it has its own: a key light with its shadow, a rim light and the studio", () => {
    const d = defaultLighting();
    expect(Object.keys(d.lights)).toEqual(["key", "rim"]);
    expect(d.lights.key).toMatchObject({ type: "directional", intensity: 1.6, shadow: true });
    expect(d.lights.rim).toMatchObject({ type: "directional", intensity: 1, shadow: false });
    expect(d.environment).toEqual({ hdri: "studio", intensity: 0.35, rotate: 0 });
    expect(d.look).toEqual({ toneMapping: "pbr-neutral", exposure: 0 });
  });

  it("is read by the scene's checks, which fill in what isn't said", () => {
    const read = readLighting({ lights: { key: { type: "directional", intensity: 3 } } });
    expect("lighting" in read && read.lighting.lights.key).toMatchObject({ intensity: 3, color: "#ffffff" });
    expect(readLighting({ lights: { key: { type: "directional", intensity: -1 } } })).toEqual({ error: "lights.key.intensity: must be at least 0" });
  });

  it("falls back to the default when its own doesn't read, and serves a project HDRI from the files route", () => {
    expect(modelLighting({ lights: "nope" }, "/f/").lighting).toEqual(defaultLighting());
    expect(modelLighting(undefined, "/f/").files).toEqual({});
    const own = modelLighting({ environment: { hdri: "hdri/old shed.hdr" } }, "/api/projects/p/files/");
    expect(own.files).toEqual({ "hdri/old shed.hdr": { url: "/api/projects/p/files/hdri/old%20shed.hdr", mtime: 0 } });
    // a built-in one is the app's (web/public/hdri/), not the project's
    expect(modelLighting({ environment: { hdri: "sunset" } }, "/f/").files).toEqual({});
    expect(BUILT_IN_HDRI_URL("sunset")).toBe("/hdri/sunset.hdr");
  });
});

describe("LightRig", () => {
  // No WebGL in tests: the rig only sets the renderer's tone mapping, and "none" needs no map made.
  const renderer = {} as THREE.WebGLRenderer;

  it("adds, changes and takes away lights by name, and sets the look", () => {
    const scene = new THREE.Scene();
    const rig = new LightRig(scene, renderer, () => {});
    const base = { ...defaultLighting(), environment: { hdri: "none", intensity: 1, rotate: 0 } };
    rig.apply(base);
    const names = () => rig.group.children.map((c) => c.name);
    expect(names()).toEqual(["key", "rim"]);
    const key = rig.group.children[0].userData.light as THREE.DirectionalLight;
    expect(key.castShadow).toBe(true);

    const own = readLighting({ lights: { key: { type: "point", at: [0, 2, 0], intensity: 5 } }, look: { exposure: 1, toneMapping: "none" } });
    if (!("lighting" in own)) throw new Error(own.error);
    rig.apply({ ...own.lighting, environment: base.environment });
    expect(names()).toEqual(["key"]);
    expect(rig.group.children[0].userData.light).toBeInstanceOf(THREE.PointLight);
    expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
    expect(renderer.toneMappingExposure).toBe(2);
    expect(scene.environment).toBeNull();
    rig.dispose();
    expect(scene.children).not.toContain(rig.group);
  });

  it("fits a directional light's shadow to the model", () => {
    const rig = new LightRig(new THREE.Scene(), renderer, () => {});
    rig.apply({ ...defaultLighting(), environment: { hdri: "none", intensity: 1, rotate: 0 } });
    rig.fitShadows(new THREE.Box3(new THREE.Vector3(-0.2, 0, -0.2), new THREE.Vector3(0.2, 0.8, 0.2)));
    const cam = (rig.group.children[0].userData.light as THREE.DirectionalLight).shadow.camera;
    expect(cam.right - cam.left).toBeLessThan(3);
  });
});
