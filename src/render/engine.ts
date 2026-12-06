// The warm half of `geumul render`: a headless Chromium holding the render
// page (web/render.html) open inside the app server. Launching the browser and
// loading the page cost about a second, once; after that a render is a scene
// update and a draw. The browser closes itself after 15 idle minutes and opens
// again on the next render. Jobs run one at a time, on one page.

import type { Browser, Page } from "playwright-core";
import type { ComposeJob, Framed, GifJob, RenderPage, StripJob, StripResult, ViewJob, ViewResult } from "../scene/render-types.ts";
import { launchChromium } from "./browser.ts";

const IDLE_MS = Number(process.env.GEUMUL_RENDER_IDLE_MS ?? 15 * 60 * 1000);

export interface EngineStatus {
  running: boolean;
  /** Which browser, once it has run. */
  which?: string;
  renders: number;
}

/** What a job gets to call: the page's functions, one at a time. */
export type PageCalls = {
  frame(job: ViewJob): Promise<Framed | null>;
  render(job: ViewJob): Promise<ViewResult>;
  compose(job: ComposeJob): Promise<string>;
  gif(job: GifJob): Promise<string>;
  strip(job: StripJob): Promise<StripResult>;
};

export class RenderEngine {
  private baseUrl: string;
  private browser?: Browser;
  private page?: Page;
  private which?: string;
  private queue: Promise<unknown> = Promise.resolve();
  private idle?: ReturnType<typeof setTimeout>;
  private renders = 0;

  /** `baseUrl` is the app server's, where render.html is served. */
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  status(): EngineStatus {
    return { running: !!this.page, which: this.which, renders: this.renders };
  }

  /**
   * Runs `job` with the page, after any job before it. `cold` says whether this
   * call had to start the browser, and `startMs` how long that took.
   */
  run<T>(job: (calls: PageCalls) => Promise<T>): Promise<{ value: T; cold: boolean; startMs: number }> {
    const next = this.queue.then(async () => {
      clearTimeout(this.idle);
      const t0 = performance.now();
      const cold = !this.page || this.page.isClosed() || !this.browser?.isConnected();
      if (cold) await this.start();
      const startMs = cold ? performance.now() - t0 : 0;
      try {
        const value = await job(this.calls(this.page!));
        this.renders++;
        return { value, cold, startMs };
      } finally {
        this.idle = setTimeout(() => void this.close(), IDLE_MS);
        this.idle.unref?.();
      }
    });
    // A failed job doesn't stop the ones after it.
    this.queue = next.catch(() => {});
    return next;
  }

  private async start() {
    await this.close();
    const { browser, which } = await launchChromium();
    this.browser = browser;
    this.which = which;
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(new URL("render.html", this.baseUrl).toString());
    try {
      await page.waitForSelector("body[data-ready]", { state: "attached", timeout: 15_000 });
    } catch {
      throw new Error(`the render page didn't start${errors.length ? `: ${errors[0]}` : ""}`);
    }
    this.page = page;
  }

  private calls(page: Page): PageCalls {
    type Fn = keyof RenderPage;
    // Runs in the page, where `geumul` is on the global object (render/main.ts).
    const call = <A, R>(fn: Fn) => (arg: A) =>
      page.evaluate(([f, a]) => (globalThis as unknown as { geumul: Record<string, (x: unknown) => Promise<unknown>> }).geumul[f](a), [fn, arg] as const) as Promise<R>;
    return {
      frame: call<ViewJob, Framed | null>("frame"),
      render: call<ViewJob, ViewResult>("render"),
      compose: call<ComposeJob, string>("compose"),
      gif: call<GifJob, string>("gif"),
      strip: call<StripJob, StripResult>("strip"),
    };
  }

  async close() {
    clearTimeout(this.idle);
    const b = this.browser;
    this.browser = undefined;
    this.page = undefined;
    await b?.close().catch(() => {});
  }
}
