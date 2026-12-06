// Where releases come from, and getting one safely: the same rules install.sh
// follows, so the two never disagree.
//
//   GEUMUL_DOWNLOAD_BASE   default https://github.com/geumul-io/geumul/releases
//     <base>/latest                   redirects to <base>/tag/v<newest stable>
//     <base>/download/<tag>/<file>    geumul-<target>.tar.gz and checksums.txt
//
// The nightly channel's tag is `nightly` (phase 3; nothing publishes it yet).
// Every tarball is checked against the release's checksums.txt before it is
// unpacked, and there is no fallback to anywhere else.

import { createHash } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadable } from "node:stream/web";
import type { Channel } from "./layout.ts";

export const DEFAULT_BASE = "https://github.com/geumul-io/geumul/releases";

export const releaseBase = () => (process.env.GEUMUL_DOWNLOAD_BASE || DEFAULT_BASE).replace(/\/+$/, "");

export const TARGETS = ["linux-x64", "linux-arm64", "darwin-arm64"] as const;

export class ReleaseError extends Error {}

/** This machine's release target. On a Mac, the hardware is asked: under Rosetta, Node says x64. */
export function hostTarget(): string {
  const os = process.platform;
  let arch: string = process.arch;
  if (os === "darwin" && arch === "x64") {
    try {
      if (execFileSync("sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" }).trim() === "1") arch = "arm64";
    } catch {
      // an Intel Mac
    }
  }
  const t = `${os}-${arch}`;
  if (!(TARGETS as readonly string[]).includes(t)) throw new ReleaseError(`geumul has no release for ${t} yet (it builds ${TARGETS.join(", ")})`);
  return t;
}

export const tagOf = (version: string) => (version === "nightly" ? "nightly" : `v${version.replace(/^v/, "")}`);
export const assetName = (target: string) => `geumul-${target}.tar.gz`;
export const assetUrl = (tag: string, file: string) => `${releaseBase()}/download/${tag}/${file}`;

const TIMEOUT_MS = Number(process.env.GEUMUL_DOWNLOAD_TIMEOUT_MS ?? 30_000);

/**
 * The newest release on a channel: for stable, the version /latest redirects
 * to (no API token, as install.sh does); for nightly, the tag `nightly`.
 */
export async function latestRelease(channel: Channel = "stable", timeoutMs = TIMEOUT_MS): Promise<string> {
  if (channel === "nightly") return "nightly";
  let res: Response;
  try {
    res = await fetch(`${releaseBase()}/latest`, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new ReleaseError(`couldn't reach ${releaseBase()}: ${(e as Error).message}`);
  }
  const where = res.headers.get("location") ?? "";
  const m = /\/tag\/v?([^/?#]+)$/.exec(where);
  if (res.status < 300 || res.status >= 400 || !m) throw new ReleaseError(`${releaseBase()}/latest named no release (HTTP ${res.status}${where ? `, to ${where}` : ""})`);
  return decodeURIComponent(m[1]);
}

/** Fetches a URL into `file`, returning its SHA-256. A failed or partial download leaves no file. */
export async function download(url: string, file: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(Math.max(TIMEOUT_MS, 600_000)) });
  } catch (e) {
    throw new ReleaseError(`couldn't download ${url}: ${(e as Error).message}`);
  }
  if (!res.ok || !res.body) throw new ReleaseError(`couldn't download ${url}: HTTP ${res.status}`);
  const hash = createHash("sha256");
  const tee = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadable<Uint8Array>), tee, createWriteStream(file));
  } catch (e) {
    rmSync(file, { force: true });
    throw new ReleaseError(`couldn't download ${url}: ${(e as Error).message}`);
  }
  return hash.digest("hex");
}

/** checksums.txt (sha256sum's format) as file name → hash. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line);
    if (m) sums.set(m[2].split("/").pop()!, m[1].toLowerCase());
  }
  return sums;
}

/** Downloads a release's checksums.txt. */
export async function releaseChecksums(tag: string): Promise<Map<string, string>> {
  let res: Response;
  try {
    res = await fetch(assetUrl(tag, "checksums.txt"), { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new ReleaseError(`couldn't download checksums.txt for ${tag}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new ReleaseError(`couldn't download checksums.txt for ${tag} (HTTP ${res.status}), so nothing can be verified; nothing was changed`);
  return parseChecksums(await res.text());
}

/** Downloads a release's tarball for `target` to `file`, checked against its checksums.txt. */
export async function fetchVerified(tag: string, target: string, file: string): Promise<void> {
  const sums = await releaseChecksums(tag);
  const name = assetName(target);
  const expected = sums.get(name);
  if (!expected) throw new ReleaseError(`checksums.txt for ${tag} has no entry for ${name}; nothing was changed`);
  const actual = await download(assetUrl(tag, name), file);
  if (actual !== expected) {
    rmSync(file, { force: true });
    throw new ReleaseError(`checksum mismatch for ${name} (expected ${expected}, got ${actual}); nothing was changed`);
  }
}
