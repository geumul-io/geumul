// Lengths in a scene file: a bare number in the file's `units`, or a string
// with its unit written on, as "44cm" or "1.2m". Everything inside geumul is in
// metres, glTF's unit.

export const LENGTH_UNITS = { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048 } as const;
export type LengthUnit = keyof typeof LENGTH_UNITS;

export const isLengthUnit = (u: unknown): u is LengthUnit => typeof u === "string" && Object.hasOwn(LENGTH_UNITS, u);

const LENGTH = /^\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(mm|cm|m|km|in|ft)\s*$/i;

/** Metres, or a message saying what is wrong with it. */
export function toMetres(value: unknown, units: LengthUnit): number | string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value * LENGTH_UNITS[units] : "must be a finite number";
  }
  if (typeof value === "string") {
    const m = LENGTH.exec(value);
    if (!m) return `"${value}" isn't a length; write a number, or one with a unit such as "44cm"`;
    return Number(m[1]) * LENGTH_UNITS[m[2].toLowerCase() as LengthUnit];
  }
  return "must be a length: a number, or a string such as \"44cm\"";
}
