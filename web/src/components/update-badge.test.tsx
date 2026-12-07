import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "@/test/render-app";

const say = (detail: { version: string } | null) =>
  act(() => {
    (window as { __geumulUpdate?: unknown }).__geumulUpdate = detail;
    window.dispatchEvent(new CustomEvent("geumul:update", { detail }));
  });

afterEach(() => delete (window as { __geumulUpdate?: unknown }).__geumulUpdate);

describe("Update available", () => {
  it("shows beside Settings once the app says a newer version is there, and asks the app", async () => {
    renderApp("/", { mock: true });
    await screen.findByRole("link", { name: "Settings" });
    // a browser, or an app with nothing newer: nothing
    expect(screen.queryByRole("link", { name: /Update/ })).toBeNull();
    await say({ version: "0.2.0" });
    const update = screen.getByRole("link", { name: /Update available/ });
    // Check for Updates…, which asks before it downloads
    expect(update).toHaveAttribute("href", "geumul://update");
    // installed, or found to be the latest after all
    await say(null);
    expect(screen.queryByRole("link", { name: /Update/ })).toBeNull();
  });
});
