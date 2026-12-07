// A mock of the studio's joint sliders (#110, part 3), before the studio can
// load a robot: the properties panel for a robot object, its Joints section
// drawn by studio/joints.tsx (the section part 3 will use), with coder's test
// arm (geumul-cli/tests/fixtures/robot/arm_description/urdf/arm.urdf) as its
// joints. Moving one rewrites the scene file shown beside it, as the studio
// would. It lives at /prototype/joints, outside geumul's shell; nothing links to it.

import { useState } from "react";
import { isLengthUnit, toMetres } from "@/scene/units.ts";
import { ReadOnlyField, Section, ToggleField, Vec3Field, type FieldIo } from "@/studio/fields";
import { JointsSection, type JointInfo } from "@/studio/joints";

/** Radians or meters, as coder's robot.ts jointValue reads a value (#116, not on main yet); at rest when unset. */
function jointValueOf(j: Omit<JointInfo, "value" | "raw">, raw: number | string | undefined, units: string): number {
  const rest = Math.min(Math.max(0, j.lower ?? 0), j.upper ?? 0);
  if (raw === undefined) return j.type === "continuous" ? 0 : rest;
  if (j.type === "prismatic") {
    const m = toMetres(raw, isLengthUnit(units) ? units : "m");
    return typeof m === "number" ? m : rest;
  }
  if (typeof raw === "number") return (raw * Math.PI) / 180;
  const m = /^\s*(-?[\d.]+)\s*(deg|°|rad)\s*$/i.exec(raw);
  return !m ? rest : m[2].toLowerCase() === "rad" ? Number(m[1]) : (Number(m[1]) * Math.PI) / 180;
}

const ARM: Omit<JointInfo, "value" | "raw">[] = [
  { name: "shoulder", type: "revolute", lower: -1.5707963, upper: 1.5707963 },
  { name: "elbow", type: "revolute", lower: -2, upper: 2 },
  { name: "slide", type: "prismatic", lower: 0, upper: 0.1 },
  { name: "wrist", type: "continuous" },
  { name: "grip", type: "revolute", lower: 0, upper: 0.5 },
  { name: "grip_mirror", type: "revolute", lower: -0.5, upper: 0, mimic: "grip" },
  { name: "tool_point", type: "fixed" },
];

export function JointsMockPage() {
  const [joints, setJoints] = useState<Record<string, number | string>>({ shoulder: 40, elbow: "-0.6rad", slide: "5cm" });
  const [live, setLive] = useState<Record<string, number | string>>({});
  const units = "m";
  const shown = { ...joints, ...live };
  const io: FieldIo = {
    preview: (path, v) => setLive((l) => ({ ...l, [String(path[3])]: v as number | string })),
    commit: (path, v) => {
      setLive({});
      setJoints((j) => ({ ...j, [String(path[3])]: v as number | string }));
    },
  };
  const info: JointInfo[] = ARM.map((j) => ({ ...j, raw: joints[j.name], value: jointValueOf(j, shown[j.name], units) }));
  const file = { objects: { robot: { source: "arm_description/urdf/arm.urdf", joints } } };
  const none: FieldIo = { preview: () => {}, commit: () => {} };

  return (
    <div className="flex min-h-screen gap-6 bg-bg p-6 text-text">
      <aside className="w-80 shrink-0 overflow-hidden rounded-lg border border-border bg-surface">
        <h2 className="border-b border-border px-3 py-2 text-label text-muted-foreground">Properties</h2>
        <Section title="robot" path="objects.robot">
          <ReadOnlyField label="Source" path={["objects", "robot", "source"]} value="arm_description/urdf/arm.urdf" />
          <ToggleField label="Visible" path={["objects", "robot", "visible"]} value io={none} />
        </Section>
        <Section title="Transform">
          <Vec3Field label="Position" path={["objects", "robot", "at"]} value={[0, 0, 0]} io={none} suffix="m" />
          <Vec3Field label="Rotation" path={["objects", "robot", "rotate"]} value={[0, 0, 0]} io={none} step={1} suffix="°" />
        </Section>
        <JointsSection object="robot" joints={info} units={units} io={io} />
      </aside>
      <pre className="h-fit rounded-lg border border-border bg-surface p-3 font-mono text-micro text-muted-foreground" aria-label="The scene file">
        {JSON.stringify(file, null, 2)}
      </pre>
    </div>
  );
}
