// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// Where a scene lives (#163): the crumb's path, another checkout's scenes, and search
// across projects naming each scene's project and file.

import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";
import { onThisMachine, projectFile, revealLabel } from "@/components/file-crumb";

describe("where a scene lives", () => {
  it("shows the scene's full path from its name in the crumb", async () => {
    renderApp("/studio/furniture-studio/showroom", { mock: true });
    await userEvent.click(await screen.findByRole("button", { name: "showroom: where it is" }, { timeout: 5000 }));
    expect(await screen.findByText("/home/julia/work/furniture-studio/scenes/showroom.scene.json")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy path" })).toBeInTheDocument();
  });

  it("says when another checkout of the repository has scenes, and Add it lists it", async () => {
    renderApp("/p/furniture-studio/scenes", { mock: true });
    const line = await screen.findByText(/2 scenes in another checkout of this repository/, {}, { timeout: 5000 });
    expect(line.parentElement).toHaveTextContent("/home/julia/work/furniture-studio-design");
    await userEvent.click(screen.getByRole("button", { name: "Add it" }));
    expect(await screen.findByRole("link", { name: /furniture-studio-design/ }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText(/in another checkout/)).toBeNull();
  });

  it("hides the line for good with ×", async () => {
    renderApp("/p/furniture-studio/scenes", { mock: true });
    await userEvent.click(await screen.findByRole("button", { name: "Hide /home/julia/work/furniture-studio-design" }, { timeout: 5000 }));
    expect(screen.queryByText(/in another checkout/)).toBeNull();
    expect(localStorage.getItem("geumul:checkouts-hidden")).toContain("furniture-studio-design");
  });

  it("finds a scene in another project, naming the project and the file", async () => {
    renderApp("/library", { mock: true });
    await screen.findByRole("link", { name: /furniture-studio/ }, { timeout: 5000 });
    await userEvent.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await userEvent.keyboard("showroom");
    expect(await within(dialog).findByText("scene · furniture-studio · scenes/showroom.scene.json")).toBeInTheDocument();
  });

  it("joins a file to its project's folder, and offers showing it only on this machine", () => {
    expect(projectFile("/home/julia/work/fs", "scenes/a.scene.json")).toBe("/home/julia/work/fs/scenes/a.scene.json");
    expect(projectFile("C:\\work\\fs", "scenes/a.scene.json")).toBe("C:\\work\\fs\\scenes\\a.scene.json");
    expect(onThisMachine("127.0.0.1")).toBe(true);
    expect(onThisMachine("localhost")).toBe(true);
    expect(onThisMachine("10.8.0.1")).toBe(false);
    expect(revealLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe("Show in Finder");
    expect(revealLabel("Mozilla/5.0 (Windows NT 10.0)")).toBe("Show in Explorer");
    expect(revealLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Show in Files");
  });
});
