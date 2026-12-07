import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { STUDIO } from "@/mocks/fixtures";
import { renderApp } from "@/test/render-app";

// dev:mock's furniture studio: the chair, at v3, much discussed in furniture-kit
const CHAIR = "/view/furniture-studio?file=models/chair.glb";
const LAMP = "/view/furniture-studio?file=models/desk-lamp.glb";
/** Its token: read once the world is made (renderApp makes it). */
const chair = () => `geumul:furniture-studio/${STUDIO.chair.slice(2)}`;

/** The viewer has drawn (its canvas; jsdom has no WebGL, so no model). */
// dev:mock finds the asset among 103 projects' assets first: on a loaded runner that's more than waitFor's 1s
const viewer = () => waitFor(() => expect(document.querySelector("[data-viewer-canvas]")).not.toBeNull(), { timeout: 5000 });

const open = () => userEvent.keyboard("{Control>}/{/Control}");

async function rooms() {
  await open();
  return screen.findByRole("region", { name: "Rooms" });
}

describe("the rooms window", () => {
  it("opens with Ctrl+/ on an asset, and lists where it's discussed in the room, each opening in Mycelium", async () => {
    renderApp(CHAIR, { mock: true });
    await viewer();
    const win = await rooms();
    // the rooms down the left; the last one open, or the first
    const list = within(win).getByRole("navigation", { name: "Rooms" });
    expect(within(list).getAllByRole("button").map((b) => b.textContent)).toEqual(["FKfurniture-kit", "GEgeumul", "FSfactory-sim"].map((t) => expect.stringContaining(t.slice(2))) as unknown as string[]);
    expect(await within(win).findByText(/is discussed in furniture-kit/)).toHaveTextContent(`Where ${chair()} is discussed in furniture-kit`);
    const channel = within(win).getByRole("link", { name: /#furniture-kit/ });
    expect(channel).toHaveAttribute("href", "http://localhost:3000/rooms/furniture-kit");
    expect(channel).toHaveAttribute("target", "_blank");
    expect(within(win).getByRole("link", { name: /Chair: a back that reads at a glance/ })).toHaveAttribute("href", "http://localhost:3000/rooms/furniture-kit/board/t_chair");
    // another room, its own places
    await userEvent.click(within(list).getByRole("button", { name: /geumul/ }));
    expect(await within(win).findByRole("link", { name: /Showroom scene: which chair\?/ })).toHaveAttribute("href", "http://localhost:3000/rooms/geumul/board/b_showroom");
    expect(within(win).queryByRole("link", { name: /Chair: a back/ })).toBeNull();
    // the chip says what it's about
    expect(within(win).getByRole("list", { name: "What it's about" })).toHaveTextContent(new RegExp(`chair\\.glb v3 ${chair()}@[0-9a-f]{8}`));
    // Escape closes it; Ctrl+/ again opens it
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Rooms" })).toBeNull();
  });

  it("posts with @mentions to the thread picked, then says where it went", async () => {
    renderApp(CHAIR, { mock: true });
    await viewer();
    const win = await rooms();
    await userEvent.click(within(win).getByRole("button", { name: /furniture-kit/ }));
    const task = await within(win).findByRole("link", { name: /Chair: a back that reads at a glance/ });
    expect(task).toHaveTextContent("6");
    const box = within(win).getByRole("textbox", { name: "Message #furniture-kit" });
    box.focus();
    await userEvent.type(box, "@co", { skipClick: true });
    const mention = within(win).getByLabelText("Mention");
    expect(within(mention).getByRole("button", { name: /@coder/ })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(box).toHaveValue("@coder ");
    // typing goes on after the mention
    await userEvent.type(box, "can the back rail go thinner?", { skipClick: true });
    expect(box).toHaveValue("@coder can the back rail go thinner?");
    await userEvent.selectOptions(within(win).getByLabelText("Post to"), "t_chair");
    await userEvent.click(within(win).getByRole("button", { name: "Send" }));
    const sent = await within(win).findByRole("status");
    expect(sent).toHaveTextContent("Sent to Chair: a back that reads at a glance · open in Mycelium");
    expect(within(sent).getByRole("link", { name: "open in Mycelium" })).toHaveAttribute("href", expect.stringContaining("/rooms/furniture-kit/board/t_chair#m_"));
    expect(box).toHaveValue("");
    // the thread now counts the message
    await waitFor(() => expect(within(win).getByRole("link", { name: /Chair: a back that reads at a glance/ })).toHaveTextContent("7"));
  });

  it("keeps a pinned context while you look at something else", async () => {
    const { router } = renderApp(CHAIR, { mock: true });
    await viewer();
    const win = await rooms();
    await userEvent.click(within(win).getByRole("button", { name: "Pin the context" }));
    await router.navigate(LAMP);
    await waitFor(() => expect(document.title).toMatch(/lamp/i));
    expect(within(win).getByRole("list", { name: "What it's about" })).toHaveTextContent("chair.glb v3");
    await userEvent.click(within(win).getByRole("button", { name: "Unpin the context" }));
    expect(within(win).getByRole("list", { name: "What it's about" })).toHaveTextContent("desk-lamp.glb v3");
  });

  it("says there's no Mycelium, with no composer, when the server has none", async () => {
    renderApp("/library");
    const win = await rooms();
    expect(await within(win).findByText("No Mycelium on this machine")).toBeInTheDocument();
    expect(within(win).queryByRole("textbox")).toBeNull();
  });

  it("doesn't open on Home", async () => {
    renderApp("/");
    await screen.findByText("No projects yet");
    await open();
    expect(screen.queryByRole("region", { name: "Rooms" })).toBeNull();
  });
});
