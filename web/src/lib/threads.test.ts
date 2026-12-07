import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useWorkedOn } from "@/lib/threads";

afterEach(() => vi.unstubAllGlobals());

describe("useWorkedOn", () => {
  it("asks under the project, and again when a version lands, keeping the last answer up meanwhile", async () => {
    const asked: string[] = [];
    let answer = [{ room: "kit", thread_id: "t_1", kind: "task", title: "One", versions: ["aa"], last_at: "2026-12-06T00:00:00Z" }];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    }));
    const { result, rerender } = renderHook(({ stamp }) => useWorkedOn("geumul:shelf/7k2p9qxm", stamp), { initialProps: { stamp: "aa=1" } });
    await waitFor(() => expect(result.current.workedOn?.map((w) => w.title)).toEqual(["One"]));
    expect(asked).toEqual(["/api/projects/shelf/assets/a_7k2p9qxm/worked-on"]);

    answer = [{ ...answer[0], thread_id: "t_2", title: "Two", versions: ["bb"], last_at: "2026-12-07T00:00:00Z" }, ...answer];
    rerender({ stamp: "aa=1,bb=2" });
    expect(result.current.workedOn?.map((w) => w.title)).toEqual(["One"]);
    await waitFor(() => expect(result.current.workedOn?.map((w) => w.title)).toEqual(["Two", "One"]));
    expect(asked).toHaveLength(2);

    // the same versions: no new question
    rerender({ stamp: "aa=1,bb=2" });
    expect(asked).toHaveLength(2);
  });

  it("asks a scene's under its name", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (asked.push(url), new Response("[]", { headers: { "content-type": "application/json" } }))));
    renderHook(() => useWorkedOn("geumul:shelf/scene/kitchen"));
    await waitFor(() => expect(asked).toEqual(["/api/projects/shelf/scenes/kitchen/worked-on"]));
  });
});
