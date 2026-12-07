import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { groupTree, membersOf, soloHidden, toggleHidden } from "@/studio/groups";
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

/** What the eyes last set the hidden objects to. */
const seen = { hidden: new Set<string>() as ReadonlySet<string> };

/** An outliner with eyes. */
function Eyes() {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const onHidden = (next: ReadonlySet<string>) => {
    seen.hidden = next;
    setHidden(next);
  };
  return <OutlinerList data={data} onSelect={() => {}} hidden={hidden} onHidden={onHidden} />;
}

describe("hiding, for looking only", () => {
  it("hides what a group holds, and shows it again once all of it is hidden", () => {
    const one = toggleHidden(data, new Set(), "group:Floor 1");
    expect([...one]).toEqual(["desk-1", "chair-1", "fridge"]);
    // part hidden: the eye hides the rest, rather than showing the part
    expect([...toggleHidden(data, new Set(["fridge"]), "group:Floor 1")].sort()).toEqual(["chair-1", "desk-1", "fridge"]);
    expect([...toggleHidden(data, one, "group:Floor 1")]).toEqual([]);
    expect([...toggleHidden(data, new Set(), "objects.slab")]).toEqual(["slab"]);
    // a light or the camera holds no objects: nothing changes
    expect([...toggleHidden(data, new Set(), "camera")]).toEqual([]);
  });

  it("shows only one group with Alt, and everything again with Alt a second time", () => {
    const only = soloHidden(data, new Set(), "group:Floor 1/Kitchen");
    expect([...only].sort()).toEqual(["chair-1", "desk-1", "desk-2", "slab"]);
    expect([...soloHidden(data, only, "group:Floor 1/Kitchen")]).toEqual([]);
  });

  it("puts an eye on every object and group, and a Show all once something's hidden", async () => {
    render(<Eyes />);
    const nav = screen.getByRole("navigation", { name: "Scene contents" });
    await userEvent.click(within(nav).getByRole("button", { name: /^Hide Floor 1$/ }));
    expect([...seen.hidden]).toEqual(["desk-1", "chair-1", "fridge"]);
    expect(within(nav).getByRole("button", { name: /^Show Floor 1$/ })).toHaveAttribute("aria-pressed", "true");
    // Alt-click: only the slab
    const user = userEvent.setup();
    await user.keyboard("{Alt>}");
    await user.click(within(nav).getByRole("button", { name: /^Hide slab$/ }));
    await user.keyboard("{/Alt}");
    expect([...seen.hidden].sort()).toEqual(["chair-1", "desk-1", "desk-2", "fridge"]);
    await userEvent.click(within(nav).getByRole("button", { name: "4 hidden · Show all" }));
    expect([...seen.hidden]).toEqual([]);
    expect(within(nav).queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("can't show, from the eye, an object the file hides", () => {
    const { scene: off } = checkScene({ geumul: 1, objects: { ghost: { ...box, visible: false } } });
    render(<OutlinerList data={off!} onSelect={() => {}} hidden={new Set()} onHidden={() => {}} />);
    expect(screen.getByRole("button", { name: /ghost is hidden in the scene file/ })).toBeDisabled();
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

describe("filtering", () => {
  const filter = () => screen.getByRole("textbox", { name: "Filter the scene's contents" });

  it("narrows the tree to what every word finds, groups open, with a count", async () => {
    render(<Outliner />);
    await userEvent.type(filter(), "floor 1 desk");
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByText("1 of 5")).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /desk-1/ })).toBeInTheDocument();
    expect(within(nav).queryByRole("button", { name: /desk-2/ })).toBeNull();
    expect(within(nav).queryByRole("button", { name: /fridge/ })).toBeNull();
    // the words found are marked
    expect(within(nav).getAllByText("desk", { selector: "mark" })).toHaveLength(1);
  });

  it("Enter selects the first thing found; Escape clears, then lets go", async () => {
    render(<Outliner />);
    await userEvent.type(filter(), "fridge{Enter}");
    expect(screen.getByRole("button", { name: /fridge/, pressed: true })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(filter()).toHaveValue("");
    expect(screen.getByRole("button", { name: /slab/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(filter()).not.toHaveFocus();
  });

  it("says when nothing matches, and Show only these hides the rest from view", async () => {
    render(<Eyes />);
    await userEvent.type(filter(), "sofa");
    expect(screen.getByText(/Nothing matches/)).toHaveTextContent("Nothing matches “sofa”.");
    await userEvent.clear(filter());
    await userEvent.type(filter(), "desk");
    await userEvent.click(screen.getByRole("button", { name: "Show only these" }));
    expect([...seen.hidden].sort()).toEqual(["chair-1", "fridge", "slab"]);
  });
});

describe("a robot's properties", () => {
  const { scene: arm } = checkScene({ geumul: 1, units: "cm", objects: { arm: { source: "arm.urdf", joints: { elbow: "-0.6rad", slide: "5cm" } } } });
  const robots = {
    arm: [
      { name: "elbow", type: "revolute" as const, lower: -2, upper: 2 },
      { name: "slide", type: "prismatic" as const, lower: 0, upper: 0.1 },
      { name: "tool_point", type: "fixed" as const },
    ],
  };

  it("has its joints under Transform once the viewport has loaded it, in the scene's units", () => {
    const { rerender } = render(<PropertiesFor data={arm!} raw={{}} selected="objects.arm" io={{ preview: () => {}, commit: () => {} }} />);
    expect(screen.queryByText("Joints")).toBeNull();
    rerender(<PropertiesFor data={arm!} raw={{}} selected="objects.arm" io={{ preview: () => {}, commit: () => {} }} robots={robots} />);
    expect(screen.getByText("Joints")).toBeInTheDocument();
    expect(screen.getByLabelText("elbow, exact")).toHaveValue(-34.4);
    expect(screen.getByLabelText("slide, 0 to 10 cm")).toBeInTheDocument();
    expect(screen.getByLabelText("slide, exact")).toHaveValue(5);
    expect(screen.queryByText("tool_point")).toBeNull();
    expect(screen.getByText("The robot's own materials.")).toBeInTheDocument();
  });
});

