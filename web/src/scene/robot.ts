// A scene's joint values, as a robot takes them. The one rule for what a value
// means (geumul-cli's scene/robot.py says the same): a turning joint (revolute,
// continuous) takes degrees, or a string of degrees or radians ("40deg",
// "0.4rad"); a sliding one (prismatic) takes a length, a number in the scene's
// units or a string with its own ("5cm"). A robot itself is in radians and metres.

import { ROBOT_KINDS } from "./validate.ts";
import { isLengthUnit, toMetres } from "./units.ts";

const ANGLE = /^\s*(-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?)\s*(deg|°|rad)\s*$/i;

export const isRobot = (source: string | undefined): boolean => !!source && ROBOT_KINDS.some((k) => source.toLowerCase().endsWith(k));

/** A joint's value in radians or metres, or undefined when it isn't one (the server says why). */
export function jointValue(type: string, raw: number | string, units: string): number | undefined {
  if (type === "revolute" || type === "continuous") {
    if (typeof raw === "number") return Number.isFinite(raw) ? (raw * Math.PI) / 180 : undefined;
    const m = ANGLE.exec(raw);
    if (!m) return undefined;
    return m[2].toLowerCase() === "rad" ? Number(m[1]) : (Number(m[1]) * Math.PI) / 180;
  }
  if (type === "prismatic") {
    const v = toMetres(raw, isLengthUnit(units) ? units : "m");
    return typeof v === "number" ? v : undefined;
  }
  return undefined;
}
