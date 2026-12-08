// Who is working, in the thread panel: dev:mock's socket says furniture-kit's
// @design is mid-turn in "Chair: a back that reads at a glance", the thread the
// chair opens on, and @coder in "A pendant lamp for the dining set" (mocks/socket.ts).

import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

const CHAIR = "/view/furniture-studio?file=models/chair.glb";
/** The viewer has drawn: until then the panel is on the room's channel, as nothing's open. */
const viewer = () => waitFor(() => expect(document.querySelector("[data-viewer-canvas]")).not.toBeNull(), { timeout: 5000 });
const panel = async () => {
  await viewer();
  return screen.findByRole("region", { name: "Threads" }, { timeout: 5000 });
};
const line = async (p: HTMLElement) => within(p).findByTestId("working-line", {}, { timeout: 5000 });

describe("who is working", { timeout: 15_000 }, () => {
  it("is said over the box: here, and in another thread, which opens", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    const p = await panel();
    await within(p).findByRole("textbox", { name: "Message Chair: a back that reads at a glance" }, { timeout: 5000 });
    const said = await line(p);
    await waitFor(() => expect(said).toHaveTextContent("@design is working…"));
    expect(said).toHaveTextContent("@coder is working in");
    await userEvent.click(within(said).getByRole("button", { name: "Open A pendant lamp for the dining set" }));
    expect(await within(p).findByRole("textbox", { name: "Message A pendant lamp for the dining set" })).toBeInTheDocument();
    // there, it's the other way around
    await waitFor(() => expect(within(p).getByTestId("working-line")).toHaveTextContent("@coder is working…"));
    expect(within(within(p).getByTestId("working-line")).getByRole("button", { name: "Open Chair: a back that reads at a glance" })).toBeInTheDocument();
  });

  it("puts a working dot on the threads' icon while they're hidden", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    const p = await panel();
    await within(p).findByRole("textbox", { name: "Message Chair: a back that reads at a glance" }, { timeout: 5000 });
    await line(p);
    await userEvent.click(within(p).getByRole("button", { name: "Hide threads" }));
    const strip = document.querySelector<HTMLElement>('[data-rail-strip="right"]')!;
    const icon = within(strip).getByRole("button", { name: "Threads" });
    expect(within(icon).getByTestId("strip-working")).toBeInTheDocument();
  });

  it("after a plain @ to someone working, offers to interrupt them with it", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    const p = await panel();
    await within(p).findByRole("textbox", { name: "Message Chair: a back that reads at a glance" }, { timeout: 5000 });
    await line(p);
    const mock = globalThis.fetch;
    const asked: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (/\/api\/mycelium\/interrupt$/.test(String(url))) asked.push(JSON.parse(String(init?.body)));
      return mock(url, init);
    });
    try {
      const box = within(p).getByRole("textbox", { name: "Message Chair: a back that reads at a glance" });
      await userEvent.type(box, "@design leave the rail as it was{Enter}");
      const interrupt = await within(p).findByRole("button", { name: /Interrupt/ }, { timeout: 5000 });
      expect(interrupt.closest('[role="status"]')).toHaveTextContent("@design is working");
      await userEvent.click(interrupt);
      expect(await within(p).findByText(/Interrupted @design/)).toBeInTheDocument();
      expect(asked).toEqual([{ room: "furniture-kit", message_id: expect.any(String), handle: "design" }]);
      // an @! interrupts as it's sent: no note
      await userEvent.type(box, "@!coder stop{Enter}");
      await waitFor(() => expect(within(p).queryByRole("button", { name: /Interrupt/ })).toBeNull(), { timeout: 3000 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
