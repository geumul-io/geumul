import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { poseAt, poseOf, quaternionOf, tracks, type FeedFrame } from "./feed.ts";

const deg = (q: THREE.Quaternion) => new THREE.Euler().setFromQuaternion(q, "XYZ").toArray().slice(0, 3).map((r) => Math.round(((r as number) * 180) / Math.PI) + 0);

describe("poseAt", () => {
  const frames: FeedFrame[] = [
    { t: 0, objects: { cart: { at: [0, 0, 0] }, arm: { rot: [0, 0, 0] } } },
    { t: 2, objects: { cart: { at: [200, 0, 0] } } },
    { t: 4, objects: { cart: { at: [200, 100, 0] }, arm: { rot: [0, 90, 0] } } },
  ];
  const tr = tracks(frames, "cm");

  it("moves straight between the samples around t, in metres", () => {
    expect(poseAt(tr, 1).cart.at!.toArray()).toEqual([1, 0, 0]);
    expect(poseAt(tr, 3).cart.at!.toArray()).toEqual([2, 0.5, 0]);
    expect(tr.span).toEqual([0, 4]);
  });

  it("holds each object before its first sample and after its last", () => {
    expect(poseAt(tr, -5).cart.at!.toArray()).toEqual([0, 0, 0]);
    expect(poseAt(tr, 99).cart.at!.toArray()).toEqual([2, 1, 0]);
    expect(deg(poseAt(tr, 99).arm.rot!)).toEqual([0, 90, 0]);
  });

  it("turns between rotations, each object on its own samples", () => {
    // arm has samples at 0 and 4 only: at 2 it is halfway
    expect(deg(poseAt(tr, 2).arm.rot!)).toEqual([0, 45, 0]);
    // an object that only turns has no `at`: the scene's own place stays
    expect(poseAt(tr, 2).arm.at).toBeUndefined();
  });

  it("turns the shortest way, from 350° to 10° through 0°", () => {
    const short = tracks([{ t: 0, objects: { a: { rot: [0, 350, 0] } } }, { t: 1, objects: { a: { rot: [0, 10, 0] } } }], "m");
    expect(deg(poseAt(short, 0.5).a.rot!)).toEqual([0, 0, 0]);
  });

  it("reads frames in time order, though they came out of order", () => {
    const shuffled = tracks([frames[2], frames[0], frames[1]], "cm");
    expect(poseAt(shuffled, 1).cart.at!.toArray()).toEqual([1, 0, 0]);
  });

  it("gives nothing for an empty run", () => {
    expect(poseAt(tracks([], "m"), 3)).toEqual({});
  });
});

describe("a robot's joints", () => {
  it("blend between samples, each joint on its own", () => {
    const tr = tracks([
      { t: 0, objects: { arm: { joints: { shoulder: 0, elbow: 0 } } } },
      { t: 1, objects: { arm: { joints: { shoulder: 10 } } } },
      { t: 2, objects: { arm: { joints: { shoulder: 20, elbow: 40 } } } },
    ], "m");
    expect(poseAt(tr, 1.5).arm.joints).toEqual({ shoulder: 15, elbow: 30 });
    expect(poseAt(tr, 9).arm.joints).toEqual({ shoulder: 20, elbow: 40 });
    expect(poseAt(tr, 1.5).arm.at).toBeUndefined();
  });
});

describe("a feed's rot", () => {
  it("is degrees XYZ as the scene's rotate, or a quaternion [x, y, z, w]", () => {
    const fromDeg = quaternionOf([0, 90, 0]);
    const fromQuat = quaternionOf([0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    expect(fromDeg.angleTo(fromQuat)).toBeLessThan(1e-9);
    expect(quaternionOf([0, 0, 0, 2]).toArray()).toEqual([0, 0, 0, 1]);
  });

  it("matches the studio's own rotate for the same degrees", () => {
    const rotate: [number, number, number] = [30, -45, 10];
    const studio = new THREE.Object3D();
    studio.rotation.set(...(rotate.map((d) => (d * Math.PI) / 180) as [number, number, number]), "XYZ");
    expect(quaternionOf(rotate).angleTo(studio.quaternion)).toBeLessThan(1e-9);
  });
});

describe("poseOf", () => {
  it("is a live frame's pose, in metres", () => {
    expect(poseOf({ objects: { cart: { at: [1, 2, 3] } } }, "mm").cart.at!.toArray()).toEqual([0.001, 0.002, 0.003]);
  });
});
