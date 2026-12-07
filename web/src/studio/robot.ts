// A robot (.urdf) as three.js objects, posed by a scene's joint values.
// urdf-loader builds the links and joints; their meshes come through
// mesh-files.ts, from the URLs the server found for them (it resolves
// package:// and relative paths inside the project: geumul-cli's
// scene/robot.py). URDF is z-up; the robot is turned -90° about x so it
// stands up the scene's y, as the CLI turns it.

import * as THREE from "three";
import URDFLoader, { type URDFRobot } from "urdf-loader";
import { jointValue } from "@/scene/robot.ts";
import { loadMesh } from "./mesh-files.ts";

export interface LoadedRobot {
  /** The robot, stood up: add this to the scene. */
  object: THREE.Group;
  robot: URDFRobot;
  /** Meshes that didn't load, a line each. */
  problems: string[];
}

/** Loads the robot at `url`; `meshes` maps each mesh as the file writes it to its URL. */
export async function loadRobot(url: string, meshes: Record<string, string>): Promise<LoadedRobot> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const loader = new URDFLoader();
  // hand each mesh path to loadMeshCb as written, to look up in `meshes`
  loader.workingPath = "";
  loader.packages = (pkg: string) => `package://${pkg}`;
  loader.parseCollision = false;
  const problems: string[] = [];
  const waits: Promise<void>[] = [];
  loader.loadMeshCb = (path, _manager, material, done) => {
    const meshUrl = meshes[path];
    if (!meshUrl) {
      problems.push(`${path}: not in the project`);
      return;
    }
    waits.push(
      loadMesh(meshUrl).then(
        (obj) => {
          // a file with no materials of its own (STL) takes the link's
          obj.traverse((o) => {
            if (o instanceof THREE.Mesh && o.userData.noMaterial) o.material = material;
          });
          done(obj);
        },
        (e: Error) => {
          problems.push(`${path}: ${e.message}`);
        },
      ),
    );
  };
  const robot = loader.parse(text);
  if (!robot || !(robot as THREE.Object3D).isObject3D) throw new Error("it isn't a URDF robot");
  await Promise.all(waits);
  robot.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
  });
  const object = new THREE.Group();
  object.rotation.x = -Math.PI / 2;
  object.add(robot);
  return { object, robot, problems };
}

/** Sets the robot's joints from a scene's values; any not given go to rest (0, or the nearest limit). */
export function poseRobot(robot: URDFRobot, joints: Record<string, number | string> | undefined, units: string) {
  for (const [name, joint] of Object.entries(robot.joints)) {
    if (joint.jointType === "fixed" || (joint as { mimicJoint?: string }).mimicJoint) continue;
    const raw = joints?.[name];
    const given = raw === undefined ? undefined : jointValue(joint.jointType, raw, units);
    let v = given ?? 0;
    if (given === undefined && joint.jointType !== "continuous") v = Math.min(Math.max(0, joint.limit.lower), joint.limit.upper);
    joint.setJointValue(v);
  }
}
