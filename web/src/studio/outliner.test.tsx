import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { groupTree, membersOf } from "@/studio/groups";
import { OutlinerList, PropertiesFor } from "@/studio/panels";
import type { SelectKey } from "@/studio/scene-view";

const box = { build: { primitive: "box" } };
const { scene } = checkScene({
  geumul: 1,
  objects: {
    slab: box,
    "desk-1": { ...box, group: "Floor 1/Open office" },
    "chair-1": { ...box, group: "Floor 1 / Open office" },
    fridge: { ...box, group: "Floor 1/Kitchen" },
    "desk-2": { ...box, group: "Floor 2/Open office" },
  },
});
const data = scene!;

function Outliner({ start }: { start?: SelectKey }) {
  const [selected, setSelected] = useState<SelectKey | undefined>(start);
  return (
    <>
      <OutlinerList data={data} selected={selected} onSelect={setSelected} />
      <PropertiesFor data={data} raw={{}} selected={selected} io={{ preview: () => {}, commit: () => {} }} />
    </>
  );
}

describe("groups", () => {
  it("files objects in a tree of their groups, in file order, spaces round a / ignored", () => {
    const tree = groupTree(data)!;
    const names = tree.items.map((i) => ("object" in i ? i.object : `${i.group.name}/ (${i.group.count})`));
    expect(names).toEqual(["slab", "Floor 1/ (3)", "Floor 2/ (1)"]);
    expect(membersOf(data, "group:Floor 1/Open office")).toEqual(["desk-1", "chair-1"]);
    expect(membersOf(data, "group:Floor 1")).toEqual(["desk-1", "chair-1", "fridge"]);
  });

  it("has no tree when no object has a group", () => {
    expect(groupTree(checkScene({ geumul: 1, objects: { a: box } }).scene!)).toBeNull();
  });
});

describe("the outliner's groups", () => {
  it("folds a group, and selecting it selects what's in it", async () => {
    render(<Outliner />);
    const nav = screen.getByRole("navigation", { name: "Scene contents" });
    // closed at first: the objects in groups are out of sight
    expect(within(nav).queryByRole("button", { name: /desk-1/ })).toBeNull();
    await userEvent.click(within(nav).getByRole("button", { name: "Open Floor 1" }));
    await userEvent.click(within(nav).getByRole("button", { name: "Open Open office" }));
    expect(within(nav).getByRole("button", { name: /desk-1/ })).toBeInTheDocument();
    // selecting the group marks it and its objects, and the properties say what it holds
    await userEvent.click(within(nav).getByRole("button", { name: /^Open office/ }));
    expect(within(nav).getByRole("button", { name: /^Open office/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(nav).getByRole("button", { name: /desk-1/ }).className).toMatch(/bg-accent-soft/);
    expect(screen.getByText(/Floor 1\/Open office holds 2 objects/)).toBeInTheDocument();
    // and it folds away again
    await userEvent.click(within(nav).getByRole("button", { name: "Close Floor 1" }));
    expect(within(nav).queryByRole("button", { name: /desk-1/ })).toBeNull();
  });

  it("opens the groups round a selected object, so it shows", () => {
    render(<Outliner start="objects.desk-2" />);
    const nav = screen.getByRole("navigation", { name: "Scene contents" });
    expect(within(nav).getByRole("button", { name: /desk-2/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(nav).getByRole("button", { name: "Close Floor 2" })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: "Open Floor 1" })).toBeInTheDocument();
  });
});
