import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { resetAssetCache, useProjectAssets } from "@/lib/assets";
import { LiveProvider } from "@/lib/live";

/** A socket the test opens and drops. */
function sockets() {
  const made: WebSocket[] = [];
  const connect = () => {
    const s = { readyState: 0, send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    made.push(s);
    return s;
  };
  const open = () =>
    act(() => {
      const s = made.at(-1)! as WebSocket & { readyState: number };
      s.readyState = 1;
      s.onopen?.(new Event("open"));
    });
  const drop = () => act(() => made.at(-1)!.onclose?.(new CloseEvent("close")));
  return { connect, open, drop, made };
}

function Lists({ slugs }: { slugs: string[] }) {
  const { bySlug } = useProjectAssets(slugs);
  return <span data-testid="n">{bySlug.size}</span>;
}

/** Readers of the cache that mount one at a time, as the viewer's parts do after the sidebar's. */
function Page({ slugs }: { slugs: string[] }) {
  const [readers, setReaders] = useState(0);
  return (
    <>
      {Array.from({ length: readers }, (_, i) => <Lists key={i} slugs={slugs} />)}
      <button onClick={() => setReaders((n) => n + 1)}>more</button>
    </>
  );
}

describe("the asset cache", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("fetches each project's list once, however many parts of the page read it", async () => {
    resetAssetCache();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ assets: [] })));
    vi.stubGlobal("fetch", fetch);
    const ws = sockets();
    const view = render(
      <LiveProvider connect={ws.connect}>
        <Page slugs={["a", "b"]} />
      </LiveProvider>,
    );
    // the socket is open before the projects are known, as on a page load
    ws.open();
    act(() => view.getByText("more").click());
    await waitFor(() => expect(view.getAllByTestId("n")[0]).toHaveTextContent("2"));
    expect(fetch).toHaveBeenCalledTimes(2);
    // a second reader mounting while the socket is open doesn't fetch every project again
    act(() => view.getByText("more").click());
    await waitFor(() => expect(view.getAllByTestId("n")).toHaveLength(2));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("fetches a list again when the socket comes back, since a change meanwhile wasn't pushed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    resetAssetCache();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ assets: [] })));
    vi.stubGlobal("fetch", fetch);
    const ws = sockets();
    const view = render(
      <LiveProvider connect={ws.connect}>
        <Lists slugs={["a"]} />
      </LiveProvider>,
    );
    ws.open();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(view.getByTestId("n")).toHaveTextContent("1");
    expect(fetch).toHaveBeenCalledTimes(1);
    // dropped, then open again after the first retry's wait
    ws.drop();
    await act(() => vi.advanceTimersByTimeAsync(600));
    ws.open();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
