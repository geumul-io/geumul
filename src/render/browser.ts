// Finding a Chromium to drive, as shotkit does (src/browser.mjs there).
//
// Playwright pins one browser build per release and refuses others. That suits
// a test suite and not a tool that runs on whatever the machine already has,
// so a failed launch falls through to any Chromium that is on disk.
//
// Order: GEUMUL_CHROMIUM, Playwright's own headless shell, Playwright's
// Chromium, then the headless shells and Chromiums in Playwright's cache
// (newest first), then a system install.

import { existsSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";

export const BROWSERS_DIR =
  process.env.PLAYWRIGHT_BROWSERS_PATH ||
  (platform() === "darwin" ? path.join(homedir(), "Library/Caches/ms-playwright") : path.join(homedir(), ".cache/ms-playwright"));

const INNER: Record<string, Partial<Record<NodeJS.Platform, string[]>>> = {
  chromium_headless_shell: {
    linux: ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/headless_shell"],
    darwin: ["chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell", "chrome-mac/headless_shell"],
  },
  chromium: {
    linux: ["chrome-linux64/chrome", "chrome-linux/chrome"],
    darwin: ["chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"],
  },
};

const SYSTEM: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
  linux: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"],
};

function cached(prefix: string): string[] {
  if (!existsSync(BROWSERS_DIR)) return [];
  const inner = INNER[prefix]?.[platform()] ?? [];
  return readdirSync(BROWSERS_DIR)
    .filter((d) => d.startsWith(`${prefix}-`))
    .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
    .flatMap((d) => inner.map((i) => path.join(BROWSERS_DIR, d, i)))
    .filter((p) => existsSync(p));
}

/** Browsers on disk, best first. */
export function candidates(): string[] {
  return [process.env.GEUMUL_CHROMIUM, ...cached("chromium_headless_shell"), ...cached("chromium"), ...(SYSTEM[platform()] ?? [])].filter(
    (p): p is string => !!p && existsSync(p),
  );
}

/**
 * WebGL in a headless browser. On Linux there's usually no GPU to use, so
 * ANGLE runs on SwiftShader, Chromium's software GL; it is what CI has too.
 */
const ARGS = platform() === "darwin" ? [] : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

export class NoBrowserError extends Error {}

export async function launchChromium(): Promise<{ browser: Browser; which: string }> {
  const { chromium } = await import("playwright-core");
  const errors: string[] = [];
  const env = process.env.GEUMUL_CHROMIUM;
  const tries: { which: string; opts: Parameters<typeof chromium.launch>[0] }[] = [
    ...(env ? [{ which: env, opts: { executablePath: env } }] : []),
    { which: "chromium-headless-shell", opts: { channel: "chromium-headless-shell" } },
    { which: "chromium", opts: {} },
    ...candidates()
      .filter((p) => p !== env)
      .map((p) => ({ which: p, opts: { executablePath: p } })),
  ];
  for (const t of tries) {
    try {
      // The server handles signals itself (closing the browser on the way out);
      // Playwright's own handlers would swallow SIGTERM and leave it running.
      const browser = await chromium.launch({ ...t.opts, args: ARGS, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      return { browser, which: t.which };
    } catch (e) {
      errors.push(`${t.which}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  throw new NoBrowserError(
    `no headless browser to render with (tried ${errors.length}); install one with \`npx playwright install chromium-headless-shell\`, or point GEUMUL_CHROMIUM at a Chromium`,
  );
}
