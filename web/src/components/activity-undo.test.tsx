// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// Activity's Undo (#189's route): each version card takes its newest version back with a
// new one, or shows the server's refusal as it is. dev:mock's showroom is v1, the file,
// then seven saves (v2 to v8); the chair has three versions.

import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

describe("Activity's Undo", { timeout: 25_000 }, () => {
  it("takes a scene's version back as a new one, which History names", async () => {
    localStorage.clear();
    const { router } = renderApp("/p/furniture-studio", { mock: true });
    // Julia's chair turn, v8: nothing changed it since
    const undo = await screen.findByRole("button", { name: "Undo v8 of showroom" }, { timeout: 5000 });
    const card = undo.closest("article")!;
    await userEvent.click(undo);
    expect(await within(card).findByText("Undone")).toBeInTheDocument();
    expect(within(card).queryByRole("alert")).toBeNull();
    // the studio's History: v9 undoes v8
    await router.navigate("/studio/furniture-studio/showroom");
    await userEvent.click(await screen.findByRole("tab", { name: /History/ }, { timeout: 5000 }));
    const list = await screen.findByRole("list", { name: "Versions" });
    const newest = within(list).getAllByRole("button").find((b) => /^v9/.test(b.textContent ?? ""));
    expect(newest).toHaveTextContent("undoes v8");
  });

  it("shows the server's refusal under the card, as it is, and changes nothing", async () => {
    localStorage.clear();
    renderApp("/p/furniture-studio", { mock: true });
    // only a model's newest version can be undone: v2 of the chair came before v3
    const undo = await screen.findByRole("button", { name: "Undo v2 of chair.glb" }, { timeout: 5000 });
    const card = undo.closest("article")!;
    await userEvent.click(undo);
    const refusal = await within(card).findByRole("alert");
    expect(refusal.textContent).toMatch(/^models\/chair\.glb changed since, in v3\. Undoing v2 would lose that, so nothing was undone\.$/);
    await waitFor(() => expect(within(card).getByRole("button", { name: "Undo v2 of chair.glb" })).toBeEnabled());
  });

  it("takes a move back, by its id", async () => {
    localStorage.clear();
    // an empty project to wait on: the Library draws ~2,400 rows, which on a slow CI runner
    // took the move's card past its wait (#210's checks)
    const { router } = renderApp("/p/scratch", { mock: true });
    await screen.findByText("No assets in scratch yet", {}, { timeout: 10_000 });
    const mv = await fetch("/api/projects/furniture-studio/assets/mv", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assets: ["models/vase.glb"], to: "renders/" }) });
    expect(mv.ok).toBe(true);
    await router.navigate("/p/furniture-studio");
    const undo = await screen.findByRole("button", { name: "Undo the move of models/vase.glb" }, { timeout: 15_000 });
    expect(undo).toHaveTextContent(/^Undo$/);
    // rows undone earlier this session still say so
    const before = screen.queryAllByText("Undone").length;
    await userEvent.click(undo);
    // a move's undo moves the files back: the feed refetches, and the row still says it's undone
    await waitFor(() => expect(screen.queryAllByText("Undone")).toHaveLength(before + 1), { timeout: 10_000 });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
