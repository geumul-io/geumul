// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { Scene } from "@/scene/types.ts";
import { dimLines, membersOf } from "./annotate";

describe("--annotate", () => {
  it("measures a thing by its id, or a group by its name and every group under it", () => {
    const data = {
      objects: {
        "chair-A01": { group: "Seating / Left / Front" },
        "chair-A02": { group: "Seating / Left" },
        "chair-B01": { group: "Seating / Right" },
        stage: {},
      },
    } as unknown as Scene;
    expect(membersOf(data, "stage")).toEqual(["stage"]);
    expect(membersOf(data, "Seating / Left")).toEqual(["chair-A01", "chair-A02"]);
    expect(membersOf(data, "Seating")).toEqual(["chair-A01", "chair-A02", "chair-B01"]);
    expect(membersOf(data, "Seat")).toEqual([]);
  });

  it("measures a box along edges in the picture, on its outline, each as long as the box that way", () => {
    const camera = new THREE.PerspectiveCamera(30, 4 / 3, 0.01, 100);
    camera.position.set(4, 3, 5);
    camera.lookAt(0, 0.4, 0);
    camera.updateMatrixWorld();
    const box = new THREE.Box3(new THREE.Vector3(-0.9, 0, -0.4), new THREE.Vector3(0.9, 0.75, 0.4));
    const lines = dimLines(box, { camera, w: 800, h: 600 });
    expect(lines.map((l) => [l.axis, Number(l.from.distanceTo(l.to).toFixed(3))])).toEqual([
      ["width", 1.8],
      ["depth", 0.8],
      ["height", 0.75],
    ]);
    for (const l of lines) {
      for (const p of [l.from, l.to]) {
        const v = p.clone().project(camera);
        expect(Math.abs(v.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(v.y)).toBeLessThanOrEqual(1);
      }
    }
    // the height stands at a side of the box's outline, not at its middle corner nearest the camera
    expect([box.min.x, box.max.x].includes(lines[2].from.x) && [box.min.z, box.max.z].includes(lines[2].from.z)).toBe(true);
    expect(lines[2].from.x === box.max.x && lines[2].from.z === box.max.z).toBe(false);
  });
});
