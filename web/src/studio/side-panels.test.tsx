// The studio's side panels fold to their icons (lib/side-columns.tsx): the
// outliner to a strip at the studio's left, Properties and History to the
// window's right-hand strip, beside the threads.

import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

const SHOWROOM = "/studio/furniture-studio/showroom";
const strip = (side: string) => document.querySelector<HTMLElement>(`[data-rail-strip="${side}"]`);

describe("the studio's side panels", { timeout: 15_000 }, () => {
  it("hide to their icons and come back, History on its own tab", async () => {
    localStorage.clear();
    renderApp(SHOWROOM, { mock: true });
    const outliner = await screen.findByRole("region", { name: "Outliner" }, { timeout: 5000 });
    await userEvent.click(within(outliner).getByRole("button", { name: "Hide outliner" }));
    expect(screen.queryByRole("region", { name: "Outliner" })).toBeNull();
    await userEvent.click(within(strip("left")!).getByRole("button", { name: "Outliner" }));
    expect(await screen.findByRole("region", { name: "Outliner" })).toBeInTheDocument();

    const properties = screen.getByRole("region", { name: "Properties" });
    await userEvent.click(within(properties).getByRole("button", { name: "Hide properties" }));
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull();
    // one strip on the right: the studio's panels, then the threads
    const pressed = () => Object.fromEntries([...strip("right")!.querySelectorAll("button[aria-pressed]")].map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]));
    expect(pressed()).toEqual({ Properties: "false", History: "false", Threads: "true" });
    expect(Object.keys(pressed())).toEqual(["Properties", "History", "Threads"]);
    // History's icon shows the panel on its tab; then nothing on the right is hidden, and the strip,
    // the folded state, is gone
    await userEvent.click(within(strip("right")!).getByRole("button", { name: "History" }));
    expect(await screen.findByRole("tab", { name: /History/, selected: true })).toBeInTheDocument();
    expect(strip("right")).toBeNull();
    // with the threads hidden, the strip's back: the panel's tab lit, and the other tab's icon switches to it
    await userEvent.click(within(screen.getByRole("region", { name: "Threads" })).getByRole("button", { name: "Hide threads" }));
    expect(pressed()).toEqual({ Properties: "false", History: "true", Threads: "false" });
    await userEvent.click(within(strip("right")!).getByRole("button", { name: "Properties" }));
    expect(await screen.findByRole("tab", { name: "Properties", selected: true })).toBeInTheDocument();
    expect(pressed()).toEqual({ Properties: "true", History: "false", Threads: "false" });
  });

  it("\\ hides every side panel, the threads too, and brings them back", async () => {
    localStorage.clear();
    renderApp(SHOWROOM, { mock: true });
    await screen.findByRole("region", { name: "Outliner" }, { timeout: 5000 });
    await userEvent.keyboard("\\");
    expect(screen.queryByRole("region", { name: "Outliner" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull();
    expect([...strip("right")!.querySelectorAll("button[aria-pressed]")].map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
    await userEvent.keyboard("\\");
    expect(await screen.findByRole("region", { name: "Outliner" })).toBeInTheDocument();
    // back on the tab it was on, not its other tab
    expect(screen.getByRole("tab", { name: "Properties", selected: true })).toBeInTheDocument();
    expect(strip("right")).toBeNull();
  });
});
