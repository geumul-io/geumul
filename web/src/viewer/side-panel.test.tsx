// The viewer's Inspect column folds to its icons (lib/side-columns.tsx), Inspect
// and Versions on the window's right-hand strip, as the studio's Properties and
// History are.

import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

const CHAIR = "/view/furniture-studio?file=models/chair.glb";
const strip = () => document.querySelector<HTMLElement>('[data-rail-strip="right"]');
const pressed = () => Object.fromEntries([...strip()!.querySelectorAll("button[aria-pressed]")].map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]));

describe("the viewer's Inspect column", { timeout: 15_000 }, () => {
  it("hides to its icons, and Versions opens it on its tab", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    const inspect = await screen.findByRole("region", { name: "Inspect" }, { timeout: 5000 });
    expect(strip()).toBeNull();
    await userEvent.click(within(inspect).getByRole("button", { name: "Hide inspect" }));
    expect(screen.queryByRole("region", { name: "Inspect" })).toBeNull();
    expect(pressed()).toEqual({ Inspect: "false", Versions: "false", Threads: "true" });
    expect(localStorage.getItem("geumul:viewer-inspect-open")).toBe("false");
    await userEvent.click(within(strip()!).getByRole("button", { name: "Versions" }));
    expect(await screen.findByRole("tab", { name: /Versions/, selected: true })).toBeInTheDocument();
    expect(strip()).toBeNull();
  });

  it("comes back on Inspect with the I key", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    const inspect = await screen.findByRole("region", { name: "Inspect" }, { timeout: 5000 });
    await userEvent.click(within(inspect).getByRole("button", { name: "Hide inspect" }));
    await userEvent.keyboard("i");
    expect(await screen.findByRole("tab", { name: "Inspect", selected: true })).toBeInTheDocument();
  });
});
