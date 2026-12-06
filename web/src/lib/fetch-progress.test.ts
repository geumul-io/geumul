import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithProgress, LoadError, progressText } from "./fetch-progress";

afterEach(() => vi.unstubAllGlobals());

/** A response that arrives in `chunks`, with a Content-Length when `length` is set. */
function streamed(chunks: number[], length?: number, status = 200) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const n of chunks) c.enqueue(new Uint8Array(n));
      c.close();
    },
  });
  return new Response(status === 200 ? body : null, { status, headers: length ? { "content-length": String(length) } : {} });
}

describe("progressText", () => {
  it("says how far along, in the whole's unit", () => {
    expect(progressText({ loaded: 4_200_000, total: 7_900_000 })).toBe("4.2 of 7.9 MB");
    expect(progressText({ loaded: 380_000, total: 1_200_000 })).toBe("380 KB of 1.2 MB");
    expect(progressText({ loaded: 120_000, total: 300_000 })).toBe("120 of 300 KB");
    expect(progressText({ loaded: 4_200_000 })).toBe("4.2 MB");
  });
});

describe("fetchWithProgress", () => {
  it("reports the bytes as they arrive, against the server's length", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => streamed([1000, 2000, 3000], 6000)));
    const seen: [number, number | undefined][] = [];
    const buf = await fetchWithProgress("/m.glb", (p) => seen.push([p.loaded, p.total]));
    expect(buf.byteLength).toBe(6000);
    expect(seen).toEqual([[0, 6000], [1000, 6000], [3000, 6000], [6000, 6000]]);
  });

  it("takes the caller's size when the server doesn't give one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => streamed([500, 500])));
    const seen: (number | undefined)[] = [];
    await fetchWithProgress("/m.glb", (p) => seen.push(p.total), { size: 1000 });
    expect(seen.at(-1)).toBe(1000);
  });

  it("says why it failed, in words", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => streamed([], undefined, 404)));
    await expect(fetchWithProgress("/gone.glb", () => {})).rejects.toThrow(new LoadError("the file isn't there any more"));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(fetchWithProgress("/m.glb", () => {})).rejects.toThrow("the server didn't answer");
  });
});
