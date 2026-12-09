// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// A render's receipt (#215), read in the browser: the iTXt chunk named "geumul" that
// `geumul render` puts in every PNG it writes (geumul/render/receipt.py). Dropped on the
// studio, a picture opens its scene from the camera it was taken from.

import { studioPath } from "@/lib/paths";

export interface Receipt {
  project: string;
  kind: "scene" | "model";
  /** From the project's folder: scenes/hall.scene.usda. */
  file: string;
  /** Metres, and the vertical field of view in degrees. */
  camera?: { position: [number, number, number]; target: [number, number, number]; fov: number };
  [key: string]: unknown;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The receipt a PNG carries, or null: not a PNG, no receipt, or one compressed (geumul never does). */
export function readReceipt(bytes: ArrayBuffer): Receipt | null {
  const b = new Uint8Array(bytes);
  if (b.length < 8 || SIGNATURE.some((x, i) => b[i] !== x)) return null;
  const view = new DataView(bytes);
  const latin = new TextDecoder("latin1");
  for (let at = 8; at + 12 <= b.length; ) {
    const length = view.getUint32(at);
    const kind = latin.decode(b.subarray(at + 4, at + 8));
    const data = b.subarray(at + 8, at + 8 + length);
    if (kind === "IEND") break;
    if (kind === "iTXt") {
      // keyword \0, compressed flag, method, language \0, translated keyword \0, text
      const nul = data.indexOf(0);
      if (nul > 0 && latin.decode(data.subarray(0, nul)) === "geumul" && data[nul + 1] === 0) {
        const lang = data.indexOf(0, nul + 3);
        const translated = data.indexOf(0, lang + 1);
        try {
          const r = JSON.parse(new TextDecoder().decode(data.subarray(translated + 1)));
          return r && typeof r === "object" && typeof r.file === "string" ? (r as Receipt) : null;
        } catch {
          return null;
        }
      }
    }
    at += 12 + length;
  }
  return null;
}

/** The scene's name, as the studio's path has it: scenes/hall.scene.usda is "hall". */
export function sceneName(file: string): string {
  const base = file.split("/").pop() ?? file;
  const i = base.indexOf(".scene.");
  return i > 0 ? base.slice(0, i) : base;
}

/** The camera as the studio's `?from=` holds it: px,py,pz,tx,ty,tz,fov. */
export function fromParam(camera: NonNullable<Receipt["camera"]>): string {
  return [...camera.position, ...camera.target, camera.fov].map((n) => String(n)).join(",");
}

/** `?from=` read back: the camera to stand at, or null when it isn't seven numbers. */
export function parseFrom(value: string | null): { position: number[]; target: number[]; fov: number } | null {
  if (!value) return null;
  const n = value.split(",").map(Number);
  if (n.length !== 7 || n.some((x) => !Number.isFinite(x)) || n[6] <= 0 || n[6] >= 180) return null;
  return { position: n.slice(0, 3), target: n.slice(3, 6), fov: n[6] };
}

/** Where a dropped picture opens: its scene in the studio, from its camera. */
export function studioPathOf(r: Receipt): string | null {
  if (r.kind !== "scene" || !r.project) return null;
  const path = studioPath(r.project, sceneName(r.file));
  return r.camera ? `${path}?from=${encodeURIComponent(fromParam(r.camera))}` : path;
}
