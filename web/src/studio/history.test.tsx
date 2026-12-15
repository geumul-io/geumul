// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// A scene's versions (0.1.4, PR 3): History beside Properties, an older version
// read-only with Restore to here, [ and ]. dev:mock's showroom
// has eight versions: the file before Geumul's first change, then two agents and Julia,
// an edit outside Geumul, a restore of v3, and one made in a thread (mocks/fixtures.ts).

import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

const SHOWROOM = "/studio/furniture-studio/showroom";
const history = async () => {
  await userEvent.click(await screen.findByRole("tab", { name: /History/ }, { timeout: 5000 }));
  return screen.findByRole("list", { name: "Versions" });
};
const rows = (list: HTMLElement) => within(list).getAllByRole("button").filter((b) => /^v\d/.test(b.textContent ?? ""));

describe("a scene's versions in the studio", { timeout: 15_000 }, () => {
  it("lists them newest first, as a model's: who, its note, a restore, an edit outside Geumul, its thread", async () => {
    localStorage.clear();
    renderApp(SHOWROOM, { mock: true });
    expect(await screen.findByRole("tab", { name: /^History\s*8$/ }, { timeout: 5000 })).toBeInTheDocument();
    const list = await history();
    const r = rows(list);
    expect(r.map((b) => b.textContent!.match(/^v\d+/)![0])).toEqual(["v8", "v7", "v6", "v5", "v4", "v3", "v2", "v1"]);
    expect(r[0]).toHaveAttribute("aria-current", "true");
    expect(r[1]).toHaveTextContent("@coder");
    expect(r[1]).toHaveTextContent("The footstool's felt");
    expect(r[1]).toHaveTextContent("in #furniture-kit");
    expect(r[2]).toHaveTextContent("from v3");
    expect(r[3]).toHaveTextContent("Changed outside Geumul");
    expect(r[6]).toHaveTextContent("2 changes");
    // a scene Geumul didn't make: v1 is its file before the first change, with no time or signer
    expect(r[7]).toHaveTextContent("Original file");
    expect(r[7]).toHaveTextContent("The file before its first change in Geumul");
    expect(r[7]).not.toHaveTextContent(/\d changes?|ago/);
  });

  it("opens an older one read-only, steps with [ and ], and Restore to here makes it the newest", async () => {
    localStorage.clear();
    const { router } = renderApp(SHOWROOM, { mock: true });
    const list = await history();
    await userEvent.click(rows(list)[4]);
    await waitFor(() => expect(router.state.location.search).toBe("?v=4"));
    const bar = await screen.findByRole("region", { name: "An older version" });
    expect(bar).toHaveTextContent("v4 of 8");
    // nothing on it can be changed
    await userEvent.click(screen.getByRole("tab", { name: /Properties/ }));
    await waitFor(() => expect(document.querySelector("fieldset[disabled]")).not.toBeNull());
    // [ and ] step through them; ] past the last older one is the live scene
    await userEvent.keyboard("[[");
    await waitFor(() => expect(router.state.location.search).toBe("?v=3"));
    await userEvent.keyboard("]");
    await waitFor(() => expect(router.state.location.search).toBe("?v=4"));
    await userEvent.click(await screen.findByRole("button", { name: "Restore to here" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(screen.queryByRole("region", { name: "An older version" })).toBeNull());
    // the restore is v9, from v4
    expect(await screen.findByRole("tab", { name: /^History\s*9$/ }, { timeout: 5000 })).toBeInTheDocument();
    const after = await history();
    expect(rows(after)[0]).toHaveTextContent("from v4");
    // the showroom was JSON: its first write made it USD, and that's said once
    const said = screen.getByText("showroom is now scenes/showroom.scene.usda; its JSON moved to .geumul/studio/showroom.scene.json");
    await userEvent.click(within(said.parentElement!).getByRole("button", { name: "Hide" }));
    expect(screen.queryByText(/showroom is now/)).toBeNull();
  });

  it("says once when a JSON scene's first edit made it USD", async () => {
    localStorage.clear();
    renderApp(SHOWROOM, { mock: true });
    await userEvent.click(await screen.findByRole("button", { name: /^warm/ }, { timeout: 5000 }));
    const field = await screen.findByLabelText("lights.warm.intensity", {}, { timeout: 5000 });
    await userEvent.clear(field);
    await userEvent.type(field, "55{Enter}");
    // found by its words: the threads' "is working" line is a status too
    expect(await screen.findByText("showroom is now scenes/showroom.scene.usda; its JSON moved to .geumul/studio/showroom.scene.json", {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it("Back to the newest leaves the older version", async () => {
    localStorage.clear();
    const { router } = renderApp(`${SHOWROOM}?v=4`, { mock: true });
    await userEvent.click(await screen.findByRole("button", { name: "Back to the newest" }, { timeout: 5000 }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });
});
