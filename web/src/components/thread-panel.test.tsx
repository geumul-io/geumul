import { describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "@/test/render-app";
import { STUDIO_FOLD_WIDTH } from "@/lib/panel-layout";

// dev:mock's furniture studio, whose room is furniture-kit: the chair's v1 was
// made in the channel, v2 in "Felt colors across the kit", v3 in "Chair: a
// back that reads at a glance"
const CHAIR = "/view/furniture-studio?file=models/chair.glb";
const LAMP = "/view/furniture-studio?file=models/grand-piano.glb";

/** The viewer has drawn (its canvas; jsdom has no WebGL, so no model). */
// dev:mock finds the asset among 103 projects' assets first: on a loaded runner that's more than waitFor's 1s
const viewer = () => waitFor(() => expect(document.querySelector("[data-viewer-canvas]")).not.toBeNull(), { timeout: 5000 });
const panel = () => screen.findByRole("region", { name: "Threads" });

// Each test renders the whole app on the mock backend: about a second alone, and the first
// also pays for loading its routes. In a busy full run that crossed vitest's 5 s default
// (about 1 run in 5), so the file gets 15 s, as the /library and Home feed tests (#118) do.
describe("the thread panel", { timeout: 15_000 }, () => {
  it("sits beside a model, opens on the latest thread it was worked on in, and its name switches threads", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    // the latest thread, read in place, its name in the header
    expect(await within(p).findByText(/green leather, buttoned, an ottoman/)).toBeInTheDocument();
    expect(within(p).getByRole("textbox", { name: "Message Chair: a back that reads at a glance" })).toBeInTheDocument();
    await userEvent.click(within(p).getByRole("button", { name: "Thread: Chair: a back that reads at a glance. Switch thread" }));
    // the model's threads first, with what was made there; the open one marked
    const filter = await screen.findByRole("textbox", { name: "Filter threads" });
    const list = filter.parentElement!.parentElement!;
    const mine = within(list).getByText("This model").parentElement!.parentElement!;
    const rows = within(list).getAllByRole("button").filter((b) => /Made v/.test(b.textContent ?? ""));
    expect(rows.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Chair: a back that reads at a glanceMade v3"),
      expect.stringContaining("Felt colors across the kitMade v2"),
      expect.stringContaining("#furniture-kitMade v1"),
    ]);
    expect(mine).toBeInTheDocument();
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    // another thread it was worked on in
    await userEvent.click(rows[1]);
    expect(await within(p).findByText(/the felt floor and the chair’s leather should sit together/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Filter threads" })).toBeNull();
  });

  it("draws a message at once, says why one wasn't sent, and Try again sends it", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    await within(p).findByText(/green leather, buttoned, an ottoman/);
    // the post waits until the test answers it: first refused, then taken
    const mock = globalThis.fetch;
    const answers: ((r?: Response) => void)[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      String(url).endsWith("/api/mycelium/post")
        ? new Promise<Response>((done) => answers.push((r) => (r ? done(r) : void mock(url, init).then(done))))
        : mock(url, init),
    );
    const box = within(p).getByRole("textbox", { name: "Message Chair: a back that reads at a glance" });
    await userEvent.type(box, "thinner back rail?{Enter}");
    // there at once, faded, and the box is free again
    const row = await within(p).findByTestId("pending-message");
    expect(row).toHaveAttribute("data-state", "sending");
    // under the name it goes out as, so nothing changes when the thread has it
    expect(row).toHaveTextContent("julia");
    expect(row).toHaveTextContent("thinner back rail?");
    expect(row).toHaveTextContent("Sending…");
    expect(box).toHaveValue("");
    act(() => answers.shift()!(new Response("Mycelium isn't running", { status: 502 })));
    expect(await within(row).findByRole("alert")).toHaveTextContent("Couldn't send: Mycelium isn't running");
    await userEvent.click(within(row).getByRole("button", { name: "Try again" }));
    expect(row).toHaveAttribute("data-state", "sending");
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => answers.shift()!());
    // the read has it: the real message, by name, and no pending copy
    await waitFor(() => expect(within(p).queryByTestId("pending-message")).toBeNull());
    expect(within(p).getByText("thinner back rail?")).toBeInTheDocument();
  });

  it("clears at once on a switch and shows loading; a late answer for the thread before never draws over the new one", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    await within(p).findByText(/green leather, buttoned, an ottoman/);
    const mock = globalThis.fetch;
    // each thread's read waits until the test lets it through, by thread
    const held: { url: string; go: () => void }[] = [];
    let hold = true;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      hold && /\/threads\/[^/]+\/messages/.test(String(url))
        ? new Promise<Response>((done) => held.push({ url: String(url), go: () => void mock(url, init).then(done) }))
        : mock(url, init),
    );
    const release = (thread: RegExp) =>
      act(() => {
        for (const h of held.filter((x) => thread.test(x.url))) {
          held.splice(held.indexOf(h), 1);
          h.go();
        }
      });
    const open = async (name: RegExp) => {
      await userEvent.click(within(p).getByRole("button", { name: /Switch thread/ }));
      const list = (await screen.findByRole("textbox", { name: "Filter threads" })).parentElement!.parentElement!;
      await userEvent.click(within(list).getAllByRole("button").find((b) => name.test(b.textContent ?? ""))!);
    };
    // asked, not answered: the thread before is gone at once, and the rows pulse
    await open(/Felt colors across the kit/);
    await waitFor(() => expect(held.some((h) => /t_felt/.test(h.url))).toBe(true));
    expect(within(p).queryByText(/green leather, buttoned, an ottoman/)).toBeNull();
    expect(within(p).getByLabelText("Loading messages")).toBeInTheDocument();
    // switched again while the felt thread is still asked: the channel, read earlier on this
    // page, shows its own last read at once (never the felt thread's, never the chair's)
    await open(/#furniture-kit/);
    await waitFor(() => expect(held.some((h) => /channel/.test(h.url))).toBe(true));
    expect(within(p).getByText(/is coming in a minute/)).toBeInTheDocument();
    expect(within(p).queryByText(/green leather, buttoned, an ottoman/)).toBeNull();
    // the felt thread's late answer lands while the channel is open: it isn't drawn
    release(/t_felt/);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(within(p).queryByText(/the felt floor and the chair’s leather should sit together/)).toBeNull();
    expect(within(p).getByText(/is coming in a minute/)).toBeInTheDocument();
    // then the channel's own answer
    release(/channel/);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(within(p).getByText(/is coming in a minute/)).toBeInTheDocument();
    expect(within(p).queryByText(/the felt floor and the chair’s leather should sit together/)).toBeNull();
    expect(within(p).queryByLabelText("Loading messages")).toBeNull();
    // back to the first: its own last read at once, before any answer
    await open(/Chair: a back that reads at a glance/);
    expect(within(p).getByText(/green leather, buttoned, an ottoman/)).toBeInTheDocument();
    expect(within(p).queryByText(/is coming in a minute/)).toBeNull();
    hold = false;
    act(() => held.splice(0).forEach((h) => h.go()));
  });

  it("links the project's files that messages name, and folds long messages with Show more", async () => {
    localStorage.clear();
    // jsdom lays nothing out: a long message is a tall one
    const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return (this.textContent?.length ?? 0) > 400 ? 400 : 20;
    });
    try {
      renderApp(CHAIR, { mock: true });
      await viewer();
      const p = await panel();
      const long = (await within(p).findByText(/checked v3 in the showroom/)).closest("li")!;
      // a scene's file, in backticks, opens the studio; a bare file name and a path, the model's page
      expect(await within(long).findByRole("link", { name: "scenes/showroom.scene.json" })).toHaveAttribute("href", "/studio/furniture-studio/showroom");
      // still a code span (backticks were drawn as a mention, and **bold** as code, before)
      expect(within(long).getByRole("link", { name: "scenes/showroom.scene.json" }).closest("code")).not.toBeNull();
      expect(within(long).getByRole("link", { name: "grand-piano.glb" }).getAttribute("href")).toMatch(/^\/view\/furniture-studio\?asset=/);
      expect(within(long).getByRole("link", { name: "models/ikebana.glb" }).getAttribute("href")).toMatch(/^\/view\/furniture-studio\?asset=/);
      // folded, and unfolds in place
      await userEvent.click(within(long).getByRole("button", { name: /Show more/ }));
      expect(within(long).getByRole("button", { name: /Show less/ })).toBeInTheDocument();
      // short ones don't fold
      const short = within(p).getByText(/yes, that’s it/).closest("li")!;
      expect(within(short).queryByRole("button", { name: /Show more/ })).toBeNull();
      // the latest message starts open
      const box = within(p).getByRole("textbox", { name: "Message Chair: a back that reads at a glance" });
      box.focus();
      await userEvent.type(box, `${"the back rail, measured again. ".repeat(16)}{Enter}`, { skipClick: true });
      // the message as the thread has it, once read, in place of the one drawn while sending
      await waitFor(() => expect(within(p).queryByTestId("pending-message")).toBeNull());
      const mine = (await within(p).findAllByText(/the back rail, measured again/)).at(-1)!.closest("li")!;
      expect(within(mine).getByRole("button", { name: /Show less/ })).toBeInTheDocument();
    } finally {
      tall.mockRestore();
    }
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
    // the message as the thread has it, once read
    await waitFor(() => expect(within(p).queryByTestId("pending-message")).toBeNull());
    const sent = within(p).getByText(/can the back rail go thinner\?/).closest("li")!;
    // what was on screen went with it, as Mycelium's block: a chip, never text
    expect(within(sent).getByTestId("message-context")).toHaveTextContent("geumulchair.glb");
    expect(sent).not.toHaveTextContent("mycelium-context");
  });

  it("shows what a message was sent from as Mycelium's chip: the block as sent, and a way there", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    const said = (await within(p).findByText(/round it a touch more/)).closest("li")!;
    expect(said).not.toHaveTextContent("agents:");
    const chip = within(said).getByTestId("message-context");
    expect(chip).toHaveTextContent("geumulshowroom");
    expect(within(chip).getByRole("link", { name: "Go to showroom" })).toHaveAttribute("href", "/a/furniture-studio/scene/showroom");
    await userEvent.click(within(chip).getByRole("button", { name: "Show the context sent with this message" }));
    const raw = await screen.findByText(/ref: geumul:furniture-studio\/scene\/showroom/);
    expect(raw).toHaveTextContent("selected: chair");
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("puts whoever you messaged last first in the @ list, keeps a draft, and recalls what was sent with Up", async () => {
    localStorage.clear();
    const app = renderApp(CHAIR, { mock: true });
    await viewer();
    const p = await panel();
    const box = await within(p).findByRole("textbox", { name: "Message Chair: a back that reads at a glance" });
    box.focus();
    const firstOffered = () => within(within(p).getByLabelText("Mention")).getAllByRole("button")[0];
    // the room's order, before anyone was messaged
    await userEvent.type(box, "@", { skipClick: true });
    expect(firstOffered()).toHaveAccessibleName(/@julia/);
    // a silent mention says what it does, and its pick keeps the ~
    await userEvent.type(box, "~cod", { skipClick: true });
    expect(within(p).getByTestId("mention-mode")).toHaveTextContent("Silent");
    await userEvent.keyboard("{Enter}");
    expect(box).toHaveValue("@~coder ");
    await userEvent.type(box, "thanks{Enter}", { skipClick: true });
    await waitFor(() => expect(box).toHaveValue(""));
    await waitFor(() => expect(within(p).queryByTestId("pending-message")).toBeNull());
    // the last person messaged now heads the list
    await userEvent.type(box, "@", { skipClick: true });
    expect(firstOffered()).toHaveAccessibleName(/@coder/);
    await userEvent.keyboard("{Escape}");
    expect(within(p).queryByLabelText("Mention")).toBeNull();
    // Up at the start steps back to what was sent; Down comes back to what was typed
    await userEvent.keyboard("{Home}{ArrowUp}");
    expect(box).toHaveValue("@~coder thanks");
    await userEvent.keyboard("{ArrowDown}");
    expect(box).toHaveValue("@");
    // what's typed and not sent is still there when the panel comes back
    await userEvent.type(box, "design, a lighter felt?", { skipClick: true });
    app.unmount();
    renderApp(CHAIR, { mock: true });
    await viewer();
    const again = await within(await panel()).findByRole("textbox", { name: "Message Chair: a back that reads at a glance" });
    expect(again).toHaveValue("@design, a lighter felt?");
  });

  it("lists every thread in the room, newest first, filters them, and reads one in place", async () => {
    localStorage.clear();
    renderApp(LAMP, { mock: true });
    await viewer();
    const p = await panel();
    await userEvent.click(await within(p).findByRole("button", { name: /Switch thread$/ }));
    const filter = await screen.findByRole("textbox", { name: "Filter threads" });
    const list = filter.parentElement!.parentElement!;
    expect(await within(list).findByText("Grand piano: brass for the pedals")).toBeInTheDocument();
    await userEvent.type(filter, "felt");
    await waitFor(() => expect(within(list).queryByText("Grand piano: brass for the pedals")).toBeNull());
    await userEvent.click(await within(list).findByRole("button", { name: /Felt colors across the kit/ }));
    expect(await within(p).findByText(/the felt floor and the chair’s leather should sit together/)).toBeInTheDocument();
    expect(within(p).getByRole("textbox", { name: "Message Felt colors across the kit" })).toBeInTheDocument();
    // the box's "To" opens the same list, with New task at its foot
    await userEvent.click(within(p).getByRole("button", { name: /^Felt colors across the kit$/ }));
    const again = (await screen.findByRole("textbox", { name: "Filter threads" })).parentElement!.parentElement!;
    await userEvent.click(within(again).getByRole("button", { name: "New task" }));
    expect(await within(p).findByRole("textbox", { name: "Title" })).toBeInTheDocument();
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
    // made for design, so design holds it
    expect(within(p).getAllByText("Working").length).toBeGreaterThan(0);
  });

  it("hides and shows with Ctrl+/", async () => {
    localStorage.clear();
    renderApp(CHAIR, { mock: true });
    await viewer();
    await panel();
    await userEvent.keyboard("{Control>}/{/Control}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Threads" })).toBeNull());
    await userEvent.keyboard("{Control>}/{/Control}");
    await panel();
  });

  it("is on every page, open at first: the project's channel on its pages, the last project's elsewhere", async () => {
    localStorage.clear();
    const { router } = renderApp("/p/furniture-studio", { mock: true });
    // a project's own page: its room's channel
    const p = await panel();
    expect(await within(p).findByRole("textbox", { name: /^Message #?furniture-kit$/ }, { timeout: 5000 })).toBeInTheDocument();
    // a page outside any project: the room of the last one opened
    await act(() => router.navigate("/library"));
    expect(await within(await panel()).findByRole("textbox", { name: /^Message #?furniture-kit$/ }, { timeout: 5000 })).toBeInTheDocument();
    // hidden once, hidden on every page
    await userEvent.keyboard("{Control>}/{/Control}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Threads" })).toBeNull());
    await act(() => router.navigate("/p/furniture-studio"));
    await screen.findByRole("button", { name: "Show threads" });
    expect(screen.queryByRole("region", { name: "Threads" })).toBeNull();
  });

  it("is open in the studio at first", async () => {
    localStorage.clear();
    renderApp("/studio/furniture-studio/showroom", { mock: true });
    expect(await screen.findByRole("region", { name: "Threads" }, { timeout: 5000 })).toBeInTheDocument();
  });

  it("folds the sidebar in the studio on a narrow window, unless it's opened again there", async () => {
    localStorage.clear();
    // a window under STUDIO_FOLD_WIDTH, and wide enough for everything else
    const wide = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...wide(query), matches: query === `(max-width: ${STUDIO_FOLD_WIDTH - 1}px)` })) as typeof window.matchMedia;
    try {
      const { router } = renderApp("/studio/furniture-studio/showroom", { mock: true });
      expect(await screen.findByRole("region", { name: "Threads" }, { timeout: 5000 })).toBeInTheDocument();
      // folded for the studio, the remembered choice untouched
      const show = await screen.findByRole("button", { name: "Show the sidebar" }, { timeout: 5000 });
      expect(localStorage.getItem("geumul:rail-open")).not.toBe("false");
      // opened again here, it stays open
      await userEvent.click(show);
      await screen.findByRole("button", { name: "Hide the sidebar" }, { timeout: 5000 });
      await act(() => router.navigate("/studio/furniture-studio/gallery"));
      expect(await screen.findByRole("button", { name: "Hide the sidebar" }, { timeout: 5000 })).toBeInTheDocument();
      // out of the studio and back: it folds again
      await act(() => router.navigate("/p/furniture-studio"));
      await screen.findByRole("button", { name: "Hide the sidebar" }, { timeout: 5000 });
      await act(() => router.navigate("/studio/furniture-studio/showroom"));
      await screen.findByRole("button", { name: "Show the sidebar" }, { timeout: 5000 });
      // and with the panel hidden, nothing folds
      await userEvent.keyboard("{Control>}/{/Control}");
      await screen.findByRole("button", { name: "Hide the sidebar" }, { timeout: 5000 });
    } finally {
      window.matchMedia = wide;
    }
  });

  it("asks a project with no room which room is its, once", async () => {
    localStorage.clear();
    const { router } = renderApp("/view/furniture-studio?file=models/chair.glb", { mock: true });
    await viewer();
    await panel();
    // a project of the busy machine's, with no room yet
    const other = ((await (await fetch("/api/projects")).json()) as { projects: { slug: string; room?: string | null; missing?: boolean }[] }).projects.find((x) => !x.room && !x.missing && x.slug !== "scratch")!;
    const assets = (await (await fetch(`/api/projects/${other.slug}/assets`)).json()) as { assets: { path: string }[] };
    await router.navigate(`/view/${other.slug}?file=${encodeURIComponent(assets.assets[0].path)}`);
    const rooms = await screen.findByRole("list", { name: "Which room is this project's?" }, { timeout: 5000 });
    await userEvent.click(within(rooms).getByRole("button", { name: /factory-sim/ }));
    // saved: the panel is the room's now
    expect(await screen.findByRole("textbox", { name: /^Message #?factory-sim$/ }, { timeout: 3000 })).toBeInTheDocument();
    const saved = ((await (await fetch("/api/projects")).json()) as { projects: { slug: string; room?: string }[] }).projects.find((x) => x.slug === other.slug);
    expect(saved?.room).toBe("factory-sim");
  });
});

// Julia, 0.1.4: on a page with no model or scene open, Enter and Send did nothing at all.
// With nothing open, a message is its text alone, with no context block.
describe("sending with nothing open", { timeout: 15_000 }, () => {
  /** Every post's body, as it went out, while the mock still answers it. */
  const watchPosts = () => {
    const mock = globalThis.fetch;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (/\/api\/mycelium\/(post|tasks)$/.test(String(url))) bodies.push(JSON.parse(String(init?.body)));
      return mock(url, init);
    });
    return bodies;
  };

  for (const [page, route] of [["Home", "/p/furniture-studio"], ["the Library", "/library"]] as const) {
    it(`sends from ${page}, with Enter and with Send`, async () => {
      localStorage.clear();
      renderApp(route, { mock: true });
      const p = await screen.findByRole("region", { name: "Threads" }, { timeout: 5000 });
      const box = await within(p).findByRole("textbox", { name: /^Message / }, { timeout: 5000 });
      const bodies = watchPosts();
      try {
        await userEvent.type(box, "lunch at one?{Enter}");
        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(bodies[0]).toMatchObject({ text: "lunch at one?" });
        expect(bodies[0]).not.toHaveProperty("context");
        // it lands as the text alone, and never says it couldn't send
        // (the row drawn at once gives way to the thread's own once the post answers)
        await waitFor(() => expect(within(p).getByText("lunch at one?")).toBeInTheDocument(), { timeout: 5000 });
        await userEvent.type(box, "or two", { skipClick: true });
        await userEvent.click(within(p).getByRole("button", { name: "Send" }));
        await waitFor(() => expect(bodies).toHaveLength(2));
        expect(bodies[1]).toMatchObject({ text: "or two" });
        expect(within(p).queryByRole("alert")).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  }

  it("starts a task from Home, its text alone", async () => {
    localStorage.clear();
    renderApp("/p/furniture-studio", { mock: true });
    const p = await screen.findByRole("region", { name: "Threads" }, { timeout: 5000 });
    const bodies = watchPosts();
    try {
      await userEvent.click(await within(p).findByRole("button", { name: "New task" }, { timeout: 5000 }));
      await userEvent.type(await within(p).findByRole("textbox", { name: "Title" }), "Tidy the props folder");
      await userEvent.click(within(p).getByRole("button", { name: "Create task" }));
      expect(await within(p).findByRole("textbox", { name: "Message Tidy the props folder" }, { timeout: 5000 })).toBeInTheDocument();
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).not.toHaveProperty("context");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
