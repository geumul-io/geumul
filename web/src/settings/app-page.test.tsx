import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "@/test/render-app";

type Internals = { __TAURI_INTERNALS__?: { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> } };

afterEach(() => delete (globalThis as Internals).__TAURI_INTERNALS__);

describe("Settings: the Geumul app page", () => {
  it("isn't there in a browser", async () => {
    const { router } = renderApp("/settings/app", { mock: true });
    await waitFor(() => expect(router.state.location.pathname).toBe("/settings/keys"));
    expect(screen.queryByRole("link", { name: "Geumul app" })).toBeNull();
  });

  it("in the app, turns Start at Login on and off through the app", async () => {
    let on = false;
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "set_autostart") on = Boolean(args?.on);
      return on;
    });
    (globalThis as Internals).__TAURI_INTERNALS__ = { invoke };
    renderApp("/settings/app", { mock: true });
    const toggle = await screen.findByRole("switch", { name: "Start Geumul when I log in" });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("link", { name: "Geumul app" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(toggle);
    expect(invoke).toHaveBeenCalledWith("set_autostart", { on: true });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  });
});
