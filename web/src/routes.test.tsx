import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { project, renderApp } from "@/test/render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** The title bar, once the page (a lazy one, for the studio) has drawn it. */
const banner = () => within(document.querySelector<HTMLElement>("[data-title-bar]")!);
const projectsNav = () => screen.findByRole("navigation", { name: "Projects" });

describe("the shell", () => {
  it("says geumul, and nothing of Mycelium", async () => {
    renderApp("/");
    expect(await banner().findByText("geumul")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/mycelium/i);
  });

  it("shows the mark and the name in the title bar", async () => {
    renderApp("/");
    await banner().findByText("geumul");
    expect(document.querySelector('[data-title-bar] [data-brand-mark="small"]')).toBeInTheDocument();
  });

  it("shows the server as live once the socket opens", async () => {
    renderApp("/");
    await waitFor(() => expect(document.querySelector("[data-server-status]")).toHaveAttribute("data-server-status", "live"));
    expect(screen.queryByText(/isn't running/)).not.toBeInTheDocument();
  });

  it("says how to start the server when it is not running", async () => {
    renderApp("/", { online: false });
    expect(await screen.findByText(/geumul isn't running/)).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("[data-server-status]")).toHaveAttribute("data-server-status", "offline"));
  });
});

describe("Home", () => {
  it("has an empty state when no project is registered", async () => {
    renderApp("/");
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
    expect(screen.getByText("Nothing waiting for you.")).toBeInTheDocument();
  });

  it("lists the registered projects, and counts them in the status bar", async () => {
    renderApp("/", { projects: [project("shelf", { scenes: ["logo", "hero"] }), project("lamp")] });
    expect(await screen.findByText("/work/shelf")).toBeInTheDocument();
    expect(screen.getByText("2 projects · 2 scenes")).toBeInTheDocument();
  });
});

describe("the rail", () => {
  it("links each scene to its studio", async () => {
    renderApp("/", { projects: [project("shelf", { scenes: ["logo"] })] });
    const nav = await projectsNav();
    expect(await within(nav).findByRole("link", { name: "logo" })).toHaveAttribute("href", "/studio/shelf/logo");
  });

  it("greys a missing project and offers to forget it", async () => {
    renderApp("/", { projects: [project("gone", { missing: true })] });
    const nav = await projectsNav();
    expect(await within(nav).findByText("(missing)")).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole("button", { name: "More for gone" }));
    expect(await screen.findByRole("menuitem", { name: /forget/i })).toBeInTheDocument();
  });

  it("folds to a strip with [ and remembers it", async () => {
    renderApp("/", { projects: [project("shelf")] });
    await projectsNav();
    await userEvent.keyboard("[[");  // "[[" types one "[": a lone one opens a key descriptor
    expect(localStorage.getItem("geumul:rail-open")).toBe("false");
  });
});

describe("the studio", () => {
  it("shows the scene in the crumb, the mode switch and every panel's empty state", async () => {
    renderApp("/studio/shelf/logo");
    expect(await screen.findByText("No scene loaded yet.")).toBeInTheDocument();
    expect(banner().getByText("logo")).toBeInTheDocument();
    expect(banner().getByRole("link", { name: /edit/i })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("Select something to edit it.")).toBeInTheDocument();
    expect(screen.getByText("Changes from you and the agent will show here.")).toBeInTheDocument();
    expect(screen.getByText("renderer —")).toBeInTheDocument();
    expect(document.title).toBe("logo · geumul");
  });

  it("gives the tab back to geumul on leaving", async () => {
    const { router } = renderApp("/studio/shelf/logo");
    await screen.findByText("No scene loaded yet.");
    await router.navigate("/library");
    await screen.findByText("Library comes in v1");
    expect(document.title).toBe("geumul");
  });

  it("says so when the browser can't draw 3D", async () => {
    // jsdom has no WebGL, which is the case this covers.
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderApp("/studio/shelf/logo");
    expect(await screen.findByText(/can't show 3D here/)).toBeInTheDocument();
  });

  it("switches mode with the number keys", async () => {
    const { router } = renderApp("/studio/shelf/logo");
    await screen.findByText("No scene loaded yet.");
    await userEvent.keyboard("2");
    await waitFor(() => expect(router.state.location.pathname).toBe("/studio/shelf/logo/pick"));
    expect(await screen.findByText(/No variants yet/)).toBeInTheDocument();
    await userEvent.keyboard("3");
    expect(await screen.findAllByText("Nothing to review yet.")).toHaveLength(2);
  });

  it("hides a dock from its toggle", async () => {
    renderApp("/studio/shelf/logo/review");
    await screen.findAllByText("Nothing to review yet.");
    await userEvent.click(screen.getByRole("button", { name: "Hide the log" }));
    expect(screen.queryByText("Changes from you and the agent will show here.")).not.toBeInTheDocument();
  });

  it("is not found under a mode that doesn't exist", async () => {
    renderApp("/studio/shelf/logo/sculpt");
    expect(await screen.findByText(/Nothing at/)).toBeInTheDocument();
  });
});

describe("other pages", () => {
  it.each([
    ["/library", "Library"],
    ["/history", "History"],
  ])("%s says it comes in v1", async (path, name) => {
    renderApp(path);
    expect(await screen.findByText(`${name} comes in v1`)).toBeInTheDocument();
  });

  it("names the path it couldn't find, with a way home", async () => {
    renderApp("/that/path");
    expect(await screen.findByText("Nothing at /that/path")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "geumul (그물)" })).toBeInTheDocument();
    expect(screen.getByText("geumul (그물): a net")).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByRole("link", { name: /home/i })).toHaveAttribute("href", "/");
  });
});
