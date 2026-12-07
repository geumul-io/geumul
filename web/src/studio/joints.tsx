// A robot's joints in the properties panel (#110, part 3): one row each, a
// slider across the joint's limits and the exact number beside it. Dragging
// either moves the robot; letting go writes objects.<name>.joints.<joint>.
//
// The section knows nothing of urdf-loader: the viewport reports each robot's
// joints as it loads them (studio/robot.ts jointDefs), and their values come
// from the scene file, read as the robot is posed (scene/robot.ts jointValue).
// It shows them in the scene's own units (degrees for a turning joint, the
// file's units for a sliding one), writing back in the form the file used
// ("0.4rad" stays in radians, "5cm" in cm).

import { useRef, useState } from "react";
import type { Path } from "@/scene/paths.ts";
import { jointValue } from "@/scene/robot.ts";
import { isLengthUnit, LENGTH_UNITS } from "@/scene/units.ts";
import { NumberInput, round, Row, Section, type FieldIo } from "@/studio/fields";

export interface JointInfo {
  name: string;
  type: "revolute" | "continuous" | "prismatic" | "fixed" | "floating" | "planar";
  /** Radians for a turning joint, meters for a sliding one; none on a continuous joint. */
  lower?: number;
  upper?: number;
  /** The joint this one follows, for a mimic joint: it can't be set. */
  mimic?: string;
  /** Where it is now, in radians or meters: as written, or at rest (0, or the nearest limit). */
  value: number;
  /** As the scene file writes it; undefined when it isn't written (the joint is at rest). */
  raw?: number | string;
}

/** A joint as the robot defines it: what the viewport reports once a robot has loaded. */
export type JointDef = Omit<JointInfo, "value" | "raw">;

/**
 * The joints with their values, from the scene file's `joints`: as written, or
 * at rest (0, or the nearest limit), as the robot is posed (studio/robot.ts).
 */
export function jointsOf(defs: JointDef[], written: Record<string, number | string> | undefined, units: string): JointInfo[] {
  return defs.map((d) => {
    const raw = written?.[d.name];
    const given = raw === undefined ? undefined : jointValue(d.type, raw, units);
    const rest = d.lower !== undefined && d.upper !== undefined ? Math.min(Math.max(0, d.lower), d.upper) : 0;
    return { ...d, raw, value: given ?? rest };
  });
}

const DEG = 180 / Math.PI;
const turns = (t: JointInfo["type"]) => t === "revolute" || t === "continuous";
const perUnitOf = (units: string) => (isLengthUnit(units) ? LENGTH_UNITS[units] : 1);

/**
 * How a value goes back into the file, in the form the file used: a turning
 * joint in degrees, or radians if it wrote "0.4rad"; a sliding one in the
 * scene's units, or the unit it wrote ("5cm" stays cm). `at` writes a limit
 * itself, rounded inward, so the slider's ends are never past the joint's.
 */
export function jointWriter(j: Pick<JointInfo, "type" | "raw">, units: string) {
  const unit = typeof j.raw === "string" ? /(mm|cm|m|km|in|ft|rad)\s*$/i.exec(j.raw)?.[1].toLowerCase() : undefined;
  const angle = turns(j.type);
  // radians or meters → the number the file holds, and the suffix it carries
  const [k, suffix] = angle
    ? unit === "rad" ? [1, "rad"] : [DEG, ""]
    : unit && unit !== "rad" ? [1 / LENGTH_UNITS[unit as keyof typeof LENGTH_UNITS], unit] : [1 / perUnitOf(units), ""];
  const write = (n: number) => (suffix ? `${n}${suffix}` : n);
  return {
    /** From what the row shows: degrees, or the scene's units. */
    shown: (n: number) => write(round((angle ? n / DEG : n * perUnitOf(units)) * k)),
    /** A limit (radians or meters), rounded toward the inside of the range. */
    at: (v: number, side: "lower" | "upper") => write((side === "lower" ? Math.ceil : Math.floor)(round(v * k * 1e4)) / 1e4),
  };
}

/** A tenth of a degree, or three decimals of a length: enough to set a joint by, and it fits the box. */
const shownOf = (angle: boolean, units: string) => (v: number) => Number((angle ? v * DEG : v / perUnitOf(units)).toFixed(angle ? 1 : 3));

/** The limits as the joint's error line says them: "-90° to 90°", "0 to 0.1 m". */
export function limitsText(j: JointInfo, units: string): string | undefined {
  if (j.lower === undefined || j.upper === undefined) return undefined;
  const shown = shownOf(turns(j.type), units);
  return turns(j.type) ? `${shown(j.lower)}° to ${shown(j.upper)}°` : `${shown(j.lower)} to ${shown(j.upper)} ${units}`;
}

/** The robot's joints: every one that can be set, and the ones that follow another. Fixed joints aren't listed. */
export function JointsSection({ object, joints, units, io }: { object: string; joints: JointInfo[]; units: string; io: FieldIo }) {
  const shown = joints.filter((j) => j.type === "revolute" || j.type === "continuous" || j.type === "prismatic");
  if (!shown.length) return null;
  return (
    <Section title="Joints" path={`objects.${object}.joints`}>
      {shown.map((j) =>
        j.mimic ? (
          <Row key={j.name} label={j.name} path={["objects", object, "joints", j.name]}>
            <span className="truncate text-micro text-faint">follows {j.mimic}</span>
          </Row>
        ) : (
          <JointRow key={j.name} object={object} joint={j} units={units} io={io} />
        ),
      )}
    </Section>
  );
}

function JointRow({ object, joint: j, units, io }: { object: string; joint: JointInfo; units: string; io: FieldIo }) {
  const path: Path = ["objects", object, "joints", j.name];
  const angle = turns(j.type);
  const toShown = shownOf(angle, units);
  const value = toShown(j.value);
  // the slider spans the limits; a continuous joint, a turn either way
  const min = j.lower !== undefined ? toShown(j.lower) : -180;
  const max = j.upper !== undefined ? toShown(j.upper) : 180;
  const writer = jointWriter(j, units);
  const toFile = (n: number) =>
    j.lower !== undefined && n <= min ? writer.at(j.lower, "lower") : j.upper !== undefined && n >= max ? writer.at(j.upper, "upper") : writer.shown(n);
  const step = angle ? 1 : Math.max(Number(((max - min) / 200).toFixed(3)), 0.001);

  // what a drag shows, on the slider and the number alike, until it's let go
  // (held in a ref as well, so a release right after a move sees it before a redraw)
  const [live, setLiveState] = useState<number | null>(null);
  const moved = useRef<number | null>(null);
  // where the drag started: the studio feeds each preview back in as the value
  const from = useRef<number | null>(null);
  const setLive = (n: number | null) => {
    moved.current = n;
    setLiveState(n);
  };
  const now = live ?? value;
  const release = () => {
    const n = moved.current;
    const start = from.current ?? value;
    from.current = null;
    if (n === null) return;
    setLive(null);
    if (round(n) !== start) io.commit(path, toFile(n));
  };
  const numberIo: FieldIo = {
    preview: (p, v) => {
      io.preview(p, v);
      // a drag let go where it started (or cancelled) previews the value it started at
      if (v === toFile(value)) setLive(null);
    },
    commit: (p, v) => {
      setLive(null);
      io.commit(p, v);
    },
  };
  const limits = limitsText(j, units);
  return (
    <Row label={j.name} path={path}>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 pt-2">
        <input
          type="range"
          aria-label={`${j.name}${limits ? `, ${limits}` : ""}`}
          title={limits}
          className="h-1 w-full cursor-pointer accent-[var(--accent)]"
          min={min}
          max={max}
          step={step}
          value={now}
          onChange={(e) => {
            const n = Number(e.target.value);
            from.current ??= value;
            setLive(n);
            io.preview(path, toFile(n));
          }}
          onPointerUp={release}
          onKeyUp={release}
          onBlur={release}
        />
        <span className="flex justify-between font-mono text-[10px] leading-3 tabular text-faint" aria-hidden>
          <span>{min}</span>
          <span>{max}</span>
        </span>
      </span>
      <span className="flex w-[5.25rem] shrink-0 items-center gap-1">
        <NumberInput
          path={path}
          label={`${j.name}, exact`}
          value={now}
          io={numberIo}
          step={step}
          min={j.lower !== undefined ? min : undefined}
          max={j.upper !== undefined ? max : undefined}
          // the number's drag moves the slider too: this sees each value on the way
          toFile={(n) => {
            setLive(n);
            return toFile(n);
          }}
        />
        <span className="w-4 text-micro text-faint">{angle ? "°" : units}</span>
      </span>
    </Row>
  );
}
