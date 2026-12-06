// The inbox on Home and in the rail, Pick mode, and Edit on one variant.

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inboxItem, project, renderApp, scenePush } from "@/test/render-app";

/** Types into the note. Focused first: jsdom's idea of what a click lands on isn't a browser's. */
async function note(text: string) {
  const field = screen.getByRole("textbox", { name: "Note" });
  field.focus();
  await userEvent.type(field, text, { skipClick: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const LOGO = `{
  "geumul": 1,
  "units": "cm",
  "objects": { "cube": { "build": { "primitive": "box", "size": 20 }, "material": "clay" } },
  "materials": { "clay": { "baseColor": "#d9d9d9", "roughness": 0.6 } },
  "camera": { "view": "iso" },
  "variants": {
    "A": { "note": "the hero angle" },
    "B": { "note": "straight on", "camera": { "view": "front" } },
    "C": { "materials": { "clay": { "roughness": 0.2 } } }
  }
}`;
const projects = [project("shelf", { scenes: ["logo", "hinge"] })];
const scenes = { "shelf/logo": scenePush("shelf", "logo", LOGO) };
const waiting = inboxItem("shelf", "logo", { ask: "Three takes on the cube: pick one", variants: ["A", "B", "C"] });

describe("the inbox", () => {
  it("lists what's waiting on Home, with the ask, who and when, and Open into Pick", async () => {
    renderApp("/", { projects, inbox: [waiting] });
    const list = within(await screen.findByRole("list", { name: "Waiting for you" }));
    expect(list.getByText("Three takes on the cube: pick one")).toBeInTheDocument();
    expect(list.getByText("4 min ago")).toBeInTheDocument();
    expect(list.getByText("coder · round 1")).toBeInTheDocument();
    expect(list.getByRole("link", { name: "Open shelf › logo" })).toHaveAttribute("href", "/studio/shelf/logo/pick");
    expect(screen.getByText(/1 waiting · 1 project · 2 scenes/)).toBeInTheDocument();
  });

  it("marks the waiting scene in the rail, and counts it on Home and the Inbox button", async () => {
    renderApp("/", { projects, inbox: [waiting] });
    const rail = within(await screen.findByRole("navigation", { name: "Projects" }));
    await waitFor(() => expect(rail.getByRole("link", { name: /logo/ })).toHaveTextContent("waiting for you"));
    expect(rail.getByRole("link", { name: "hinge" })).not.toHaveTextContent("waiting");
    expect(screen.getByLabelText("1 waiting")).toBeInTheDocument();
  });

  it("says when nothing is waiting, and keeps the last answers under it", async () => {
    const answered = inboxItem("shelf", "logo", { state: "answered", closedAt: new Date().toISOString(), answer: { verdict: "changes", variant: "C", note: "C, but in B's blue", at: new Date().toISOString() } });
    renderApp("/", { projects, inbox: [answered] });
    expect(await screen.findByText("Nothing waiting for you.")).toBeInTheDocument();
    const recent = within(await screen.findByRole("list", { name: "Recently answered" }));
    expect(recent.getByText("picked C, with changes · “C, but in B's blue”")).toBeInTheDocument();
  });

  it("follows the server: a new ask shows up when it says the inbox changed", async () => {
    const { server } = renderApp("/", { projects, inbox: [] });
    expect(await screen.findByText("Nothing waiting for you.")).toBeInTheDocument();
    // The next read finds an item.
    const fetch = vi.mocked(globalThis.fetch);
    const before = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) =>
      String(url) === "/api/inbox" ? new Response(JSON.stringify({ items: [waiting] })) : before(url, init),
    );
    server.push({ type: "inbox" });
    expect(await screen.findByText("Three takes on the cube: pick one")).toBeInTheDocument();
  });
});

describe("Pick mode", () => {
  const pick = (inbox = [waiting]) => renderApp("/studio/shelf/logo/pick", { projects, scenes, inbox });

  it("shows each variant at 512 and 64 px, on light and dark, with its note", async () => {
    pick();
    const cards = within(await screen.findByRole("list", { name: "Variants" })).getAllByRole("listitem");
    const a = cards.find((c) => c.dataset.variant === "A")!;
    expect(within(a).getByText("the hero angle")).toBeInTheDocument();
    const srcs = within(a).getAllByRole("img").map((i) => i.getAttribute("src"));
    expect(srcs).toEqual([
      expect.stringMatching(/^\/api\/projects\/shelf\/scenes\/logo\/tile\?theme=light&size=512&variant=A&v=1$/),
      expect.stringMatching(/theme=dark&size=512&variant=A/),
      expect.stringMatching(/theme=light&size=64&variant=A/),
      expect.stringMatching(/theme=dark&size=64&variant=A/),
    ]);
    expect(within(cards.find((c) => c.dataset.variant === "C")!).getByText("No note.")).toBeInTheDocument();
    expect(screen.getByText("Three takes on the cube: pick one")).toBeInTheDocument();
  });

  it("picks one", async () => {
    const { server } = pick();
    const submit = await screen.findByRole("button", { name: "Choose a variant" });
    expect(submit).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Choose B" }));
    await userEvent.click(screen.getByRole("button", { name: "Pick B" }));
    await waitFor(() => expect(server.answers).toHaveLength(1));
    expect(server.answers[0]).toEqual({ url: "/api/inbox/shelf/7f3c2a1b/answer", body: { verdict: "picked", variant: "B" } });
  });

  it("picks one with changes, which needs a note", async () => {
    const { server } = pick();
    await userEvent.click(await screen.findByRole("button", { name: "Choose C" }));
    await userEvent.click(screen.getByRole("radio", { name: "Pick with changes" }));
    const submit = screen.getByRole("button", { name: "Pick C with changes" });
    expect(submit).toBeDisabled();
    await note("C, but in B's blue");
    await userEvent.click(submit);
    await waitFor(() => expect(server.answers).toHaveLength(1));
    expect(server.answers[0].body).toEqual({ verdict: "changes", variant: "C", note: "C, but in B's blue" });
  });

  it("rejects them all, with a note", async () => {
    const { server } = pick();
    await userEvent.click(await screen.findByRole("radio", { name: "Reject all" }));
    await note("try a torus");
    await userEvent.click(screen.getByRole("button", { name: "Reject all" }));
    await waitFor(() => expect(server.answers).toHaveLength(1));
    expect(server.answers[0].body).toEqual({ verdict: "rejected", note: "try a torus" });
  });

  it("asks nothing when no agent is waiting, but still shows the variants", async () => {
    pick([]);
    expect(await screen.findByText(/No agent is waiting on this scene/)).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Your answer" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Variants" })).getAllByRole("listitem")).toHaveLength(3);
  });

  it("opens a variant in Edit, where her edits land in that variant", async () => {
    const { server, router } = pick();
    const b = within(await screen.findByRole("list", { name: "Variants" })).getAllByRole("listitem").find((c) => c.dataset.variant === "B")!;
    await userEvent.click(within(b).getByRole("link", { name: /Open in Edit/ }));
    expect(router.state.location.pathname + router.state.location.search).toBe("/studio/shelf/logo?variant=B");
    expect(await screen.findByText("your edits go into variants.B")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /cube/ }));
    const y = await screen.findByRole("spinbutton", { name: "objects.cube.at.1" });
    y.focus();
    await userEvent.clear(y);
    await userEvent.type(y, "25{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: "variants.B.objects.cube.at.1", value: 25 }] });
  });
});
