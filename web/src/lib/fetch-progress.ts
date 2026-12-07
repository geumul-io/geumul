// A fetch that says how far along it is, for a model's loading state: bytes
// in, and the whole when the server or the caller knows it.

export interface Progress {
  loaded: number;
  /** The whole, in bytes; undefined when neither the server nor the caller says. */
  total?: number;
}

/** Why a load failed, in words a person can act on. */
export class LoadError extends Error {}

/**
 * The bytes at `url`, reporting progress as they arrive. `size` stands in for
 * the whole when the response doesn't say (a compressed or chunked one).
 */
export async function fetchWithProgress(url: string, onProgress: (p: Progress) => void, { signal, size }: { signal?: AbortSignal; size?: number } = {}): Promise<ArrayBuffer> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new LoadError("the server didn't answer");
  }
  if (!res.ok) {
    if (res.status === 404) throw new LoadError("the file isn't there any more");
    // the server says why in { error } (an FBX shown without Blender: how to get it)
    const said = await res.json().then((b: { error?: unknown }) => (typeof b?.error === "string" ? b.error : ""), () => "");
    throw new LoadError(said || `the server said ${res.status} ${res.statusText}`.trim());
  }
  const header = Number(res.headers.get("content-length"));
  const total = header > 0 && !res.headers.get("content-encoding") ? header : size && size > 0 ? size : undefined;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress({ loaded: buf.byteLength, total: buf.byteLength });
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  onProgress({ loaded, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress({ loaded, total });
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out.buffer;
}

/** "4.2 of 7.9 MB", "380 KB of 1.2 MB", or "4.2 MB" when the whole isn't known. */
export function progressText({ loaded, total }: Progress): string {
  const unit = (n: number) => (n >= 1e6 ? "MB" : "KB");
  const num = (n: number, u: string) => (u === "MB" ? (n / 1e6).toFixed(1) : String(Math.max(1, Math.round(n / 1e3))));
  if (!total) return `${num(loaded, unit(loaded))} ${unit(loaded)}`;
  const u = unit(total);
  return unit(loaded) === u ? `${num(loaded, u)} of ${num(total, u)} ${u}` : `${num(loaded, unit(loaded))} ${unit(loaded)} of ${num(total, u)} ${u}`;
}
