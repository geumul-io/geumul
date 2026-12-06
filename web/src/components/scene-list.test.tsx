import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SceneList } from "./scene-list";

const NAMES = ["campus-hq-floor-1", "campus-hq-floor-2", "campus-hq", "campus", "office"];

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "not here" }, { status: 404 })));
});
afterEach(() => vi.unstubAllGlobals());

const show = (layout: "list" | "grid") => {
  localStorage.setItem("geumul:scenes-layout", layout);
  return render(
    <MemoryRouter>
      <SceneList project="eai" names={NAMES} />
    </MemoryRouter>,
  );
};
const rows = () => within(screen.getByRole("list", { name: "Scenes" })).getAllByRole("listitem").map((li) => li.querySelector("a")?.getAttribute("href"));

describe("the Scenes list, grouped by name", () => {
  it("nests each scene under the one its name starts with, and folds a group, remembered", async () => {
    const { unmount } = show("list");
    expect(rows()).toEqual(["/studio/eai/campus", "/studio/eai/campus-hq", "/studio/eai/campus-hq-floor-1", "/studio/eai/campus-hq-floor-2", "/studio/eai/office"]);
    await userEvent.click(screen.getByRole("button", { name: "Hide the 2 scenes under campus-hq" }));
    expect(rows()).toEqual(["/studio/eai/campus", "/studio/eai/campus-hq", "/studio/eai/office"]);
    unmount();
    show("list");
    expect(screen.getByRole("button", { name: "Show the 2 scenes under campus-hq" })).toHaveAttribute("aria-expanded", "false");
  });

  it("gives the cards a section per group, headed by its name", () => {
    show("grid");
    const hq = screen.getByRole("region", { name: "campus-hq" });
    expect(within(hq).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/studio/eai/campus-hq", "/studio/eai/campus-hq-floor-1", "/studio/eai/campus-hq-floor-2"]);
    expect(within(hq).getByRole("button", { expanded: true })).toHaveTextContent("campus-hq2 under it");
  });
});
