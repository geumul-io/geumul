// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// Activity's Undo (#189's route): each version card takes its newest version back with a
// new one, or shows the server's refusal as it is. dev:mock's showroom is v1, the file,
// then four saves; the chair has three versions.

import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

describe("Activity's Undo", { timeout: 15_000 }, () => {
  it("takes a scene's version back as a new one", async () => {
    localStorage.clear();
    renderApp("/p/furniture-studio", { mock: true });
    // Julia's chair turn, v5: nothing changed it since
    const undo = await screen.findByRole("button", { name: "Undo v5 of showroom" }, { timeout: 5000 });
    const card = undo.closest("article")!;
    await userEvent.click(undo);
    expect(await within(card).findByText("Undone")).toBeInTheDocument();
    expect(within(card).queryByRole("alert")).toBeNull();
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
});
