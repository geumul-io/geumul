import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";

// dev:mock's furniture studio, whose room is furniture-kit: the chair's v1 was
// made in the channel, v2 in "Felt colors across the kit", v3 in "Chair: a
// back that reads at a glance"
const CHAIR = "/view/furniture-studio?file=models/chair.glb";
const LAMP = "/view/furniture-studio?file=models/desk-lamp.glb";

/** The viewer has drawn (its canvas; jsdom has no WebGL, so no model). */
// dev:mock finds the asset among 103 projects' assets first: on a loaded runner that's more than waitFor's 1s
const viewer = () => waitFor(() => expect(document.querySelector("[data-viewer-canvas]")).not.toBeNull(), { timeout: 5000 });
const panel = () => screen.findByRole("region", { name: "Threads" });

describe("the thread panel", () => {
  it("sits beside a model, lists where it was worked on, and opens on the latest", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    const worked = await within(p).findByText("Worked on in");
    const rows = within(worked.parentElement!.parentElement!).getAllByRole("button");
    expect(rows.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Chair: a back that reads at a glanceMade v3"),
      expect.stringContaining("Felt colors across the kitMade v2"),
      expect.stringContaining("#furniture-kitMade v1"),
    ]);
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    // the latest thread, read in place, with Mycelium's notice line for its start
    expect(await within(p).findByText(/one wide rail, bevelled seat/)).toBeInTheDocument();
    expect(within(p).getByText("New task")).toBeInTheDocument();
    expect(within(p).getByRole("textbox", { name: "Message Chair: a back that reads at a glance" })).toBeInTheDocument();
    // another thread it was worked on in
    await userEvent.click(rows[1]);
    expect(await within(p).findByText(/the chair's felt and the stool's should match/)).toBeInTheDocument();
  });

  it("sends into the open thread with the view, and completes @mentions", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    const box = await within(p).findByRole("textbox", { name: "Message Chair: a back that reads at a glance" });
    expect(within(p).getByRole("button", { name: "Remove the view" })).toBeInTheDocument();
    box.focus();
    await userEvent.type(box, "@co", { skipClick: true });
    expect(within(within(p).getByLabelText("Mention")).getByRole("button", { name: /@coder/ })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(box).toHaveValue("@coder ");
    await userEvent.type(box, "can the back rail go thinner?{Enter}", { skipClick: true });
    await waitFor(() => expect(box).toHaveValue(""));
    expect(await within(p).findByText(/can the back rail go thinner\?/)).toBeInTheDocument();
  });

  it("finds any thread in the room, newest first, and reads it in place", async () => {
    localStorage.clear();
    renderApp(LAMP, { mock: true });
    await viewer();
    const p = await panel();
    await userEvent.click(within(p).getByRole("button", { name: "Find thread" }));
    const search = await within(p).findByRole("textbox", { name: "Find thread" });
    expect(await within(p).findByText("Where the crate came from, and its license")).toBeInTheDocument();
    await userEvent.type(search, "felt");
    await waitFor(() => expect(within(p).queryByText("Where the crate came from, and its license")).toBeNull());
    await userEvent.click(await within(p).findByRole("button", { name: /Felt colors across the kit/ }));
    expect(await within(p).findByText(/the chair's felt and the stool's should match/)).toBeInTheDocument();
    expect(within(p).getByRole("textbox", { name: "Message Felt colors across the kit" })).toBeInTheDocument();
    // back to the search
    await userEvent.click(within(p).getAllByRole("button", { name: "Find thread" })[0]);
    expect(await within(p).findByRole("textbox", { name: "Find thread" })).toBeInTheDocument();
  });

  it("starts a task from the asset, and opens it", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    await userEvent.click(within(p).getByRole("button", { name: "New task" }));
    await userEvent.type(await within(p).findByRole("textbox", { name: "Title" }), "Legs splay too far");
    await userEvent.type(within(p).getByRole("textbox", { name: "Details" }), "pull them in so it sits under the desk");
    await userEvent.selectOptions(within(p).getByLabelText("For"), "design");
    await userEvent.click(within(p).getByRole("button", { name: "Create task" }));
    expect(await within(p).findByRole("textbox", { name: "Message Legs splay too far" })).toBeInTheDocument();
    expect(within(p).getByText("@julia for @design")).toBeInTheDocument();
    expect(within(p).getByText("pull them in so it sits under the desk")).toBeInTheDocument();
  });

  it("hides and shows with Ctrl+/, and isn't there for a project with no room", async () => {
    localStorage.clear();
    const { router } = renderApp(CHAIR, { mock: true });
    await viewer();
    await panel();
    await userEvent.keyboard("{Control>}/{/Control}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Threads" })).toBeNull());
    await userEvent.keyboard("{Control>}/{/Control}");
    await panel();
    await router.navigate("/view/scratch?file=chair.glb");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Threads" })).toBeNull());
  });
});
