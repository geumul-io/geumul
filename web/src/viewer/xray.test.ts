import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { nextBackdrop } from "@/viewer/backdrop";
import { isXray, setXray, XRAY_OPACITY } from "@/viewer/xray";

function scene() {
  const red = new THREE.MeshStandardMaterial({ color: 0xff0000 });
  const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const root = new THREE.Group();
  const a = new THREE.Mesh(new THREE.BoxGeometry(), red);
  const b = new THREE.Mesh(new THREE.BoxGeometry(), [red, glass]);
  const marker = new THREE.Mesh(new THREE.BoxGeometry(), red);
  marker.userData.marker = true;
  root.add(a, b, marker);
  return { root, a, b, marker, red, glass };
}

describe("x-ray", () => {
  it("draws every surface see-through, and puts the very same materials back", () => {
    const { root, a, b, marker, red, glass } = scene();
    setXray(root, true);
    const seen = a.material as THREE.Material;
    expect(isXray(seen)).toBe(true);
    expect(seen.transparent).toBe(true);
    expect(seen.depthWrite).toBe(false);
    expect(seen.opacity).toBeCloseTo(XRAY_OPACITY);
    // glass already half see-through is fainter still
    expect((b.material as THREE.Material[])[1].opacity).toBeCloseTo(XRAY_OPACITY * 0.5);
    // a light's or a camera's marker stays as it is
    expect(marker.material).toBe(red);
    setXray(root, false);
    expect(a.material).toBe(red);
    expect(b.material).toEqual([red, glass]);
    expect(red.transparent).toBe(false);
  });

  it("draws without the stripes: no depth written, front faces only, no shadows cast or taken, and puts the shadows back", () => {
    const { root, a, b } = scene();
    for (const m of [...(b.material as THREE.Material[]), a.material as THREE.Material]) m.side = THREE.DoubleSide;
    a.castShadow = a.receiveShadow = true;
    b.castShadow = true;
    setXray(root, true);
    const all: THREE.Material[] = [];
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && !o.userData.marker) all.push(...(Array.isArray(o.material) ? o.material : [o.material]));
    });
    expect(all.length).toBe(3);
    for (const m of all) {
      expect(isXray(m)).toBe(true);
      expect(m.depthWrite).toBe(false);
      expect(m.transparent).toBe(true);
      expect(m.side).toBe(THREE.FrontSide);
    }
    expect([a.castShadow, a.receiveShadow, b.castShadow, b.receiveShadow]).toEqual([false, false, false, false]);
    // run again (the studio does, after every change): the flags it kept are still the originals
    setXray(root, true);
    setXray(root, false);
    expect([a.castShadow, a.receiveShadow, b.castShadow, b.receiveShadow]).toEqual([true, true, true, false]);
    expect((a.material as THREE.Material).side).toBe(THREE.DoubleSide);
  });

  it("is run again after the studio puts its own materials back, without piling up copies", () => {
    const { root, a, red } = scene();
    setXray(root, true);
    const first = a.material;
    setXray(root, true);
    expect(a.material).toBe(first);
    // the scene changed and reassigned the material; an edit to it shows through
    a.material = red;
    red.color.set(0x00ff00);
    setXray(root, true);
    expect(a.material).toBe(first);
    expect((a.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x00ff00);
  });
});

describe("the background", () => {
  it("goes from the theme's to light to dark, and back", () => {
    expect(nextBackdrop("theme")).toBe("light");
    expect(nextBackdrop("light")).toBe("dark");
    expect(nextBackdrop("dark")).toBe("theme");
  });
});
