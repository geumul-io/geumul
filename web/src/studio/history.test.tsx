// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// A scene's versions (0.1.4, PR 3): History beside Properties, an older version
// read-only with Restore to here, [ and ], and Activity's Undo. dev:mock's showroom
// has seven versions: two agents and Julia, an edit outside Geumul, a restore of v2,
// and one made in a thread (mocks/fixtures.ts).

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
    expect(await screen.findByRole("tab", { name: /^History\s*7$/ }, { timeout: 5000 })).toBeInTheDocument();
    const list = await history();
    const r = rows(list);
    expect(r.map((b) => b.textContent!.match(/^v\d+/)![0])).toEqual(["v7", "v6", "v5", "v4", "v3", "v2", "v1"]);
    expect(r[0]).toHaveAttribute("aria-current", "true");
    expect(r[1]).toHaveTextContent("@coder");
    expect(r[1]).toHaveTextContent("The stool's felt");
    expect(r[1]).toHaveTextContent("in #furniture-kit");
    expect(r[2]).toHaveTextContent("from v2");
    expect(r[3]).toHaveTextContent("Changed outside Geumul");
    expect(r[6]).toHaveTextContent("2 changes");
  });

  it("opens an older one read-only, steps with [ and ], and Restore to here makes it the newest", async () => {
    localStorage.clear();
    const { router } = renderApp(SHOWROOM, { mock: true });
    const list = await history();
    await userEvent.click(rows(list)[4]);
    await waitFor(() => expect(router.state.location.search).toBe("?v=3"));
    const bar = await screen.findByRole("region", { name: "An older version" });
    expect(bar).toHaveTextContent("v3 of 7");
    // nothing on it can be changed
    await userEvent.click(screen.getByRole("tab", { name: /Properties/ }));
    await waitFor(() => expect(document.querySelector("fieldset[disabled]")).not.toBeNull());
    // [ and ] step through them; ] past the last older one is the live scene
    await userEvent.keyboard("[[");
    await waitFor(() => expect(router.state.location.search).toBe("?v=2"));
    await userEvent.keyboard("]");
    await waitFor(() => expect(router.state.location.search).toBe("?v=3"));
    await userEvent.click(await screen.findByRole("button", { name: "Restore to here" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(screen.queryByRole("region", { name: "An older version" })).toBeNull());
    // the restore is v8, from v3
    expect(await screen.findByRole("tab", { name: /^History\s*8$/ }, { timeout: 5000 })).toBeInTheDocument();
    const after = await history();
    expect(rows(after)[0]).toHaveTextContent("from v3");
  });

  it("Back to the newest leaves the older version", async () => {
    localStorage.clear();
    const { router } = renderApp(`${SHOWROOM}?v=4`, { mock: true });
    await userEvent.click(await screen.findByRole("button", { name: "Back to the newest" }, { timeout: 5000 }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });
});

describe("Activity's Undo", { timeout: 15_000 }, () => {
  it("takes a scene's version back, and says plainly when something changed since", async () => {
    localStorage.clear();
    renderApp("/p/furniture-studio", { mock: true });
    // Julia's chair turn, v7: nothing changed it since
    await userEvent.click(await screen.findByRole("button", { name: "Undo v7 of showroom" }, { timeout: 5000 }));
    expect(await screen.findByText("Undone")).toBeInTheDocument();
    // @coder's lighter felt, v3: v5 put the felt back since, so it's refused, and nothing changes
    await userEvent.click(screen.getByRole("button", { name: "Undo v3 of showroom" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("materials.felt.baseColor changed since, in v5. Nothing was undone.");
  });
});
