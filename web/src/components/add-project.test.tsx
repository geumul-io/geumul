import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMock } from "@/mocks/handlers";
import { renderApp } from "@/test/render-app";

// A first launch on the mock: no project, a folder picker that picks ~/Desktop/chair at once.
const env = (vars: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};
beforeEach(() => env({ GEUMUL_UI_MOCK_WORLD: "fresh", GEUMUL_UI_MOCK_PICK_MS: "0" }));
afterEach(() => {
  env({ GEUMUL_UI_MOCK_WORLD: undefined, GEUMUL_UI_MOCK_PICK_MS: undefined, GEUMUL_UI_MOCK_PICKER: undefined });
  vi.unstubAllGlobals();
  resetMock();
  localStorage.clear();
});

const home = () => screen.findByText("Start with a folder").then((t) => within(t.parentElement!));
const rail = () => within(screen.getByRole("complementary", { name: "Projects" }));

describe("a first launch", () => {
  it("offers a folder, on Home and in the rail, and no example", async () => {
    renderApp("/", { mock: true });
    const h = await home();
    expect(h.getByRole("button", { name: "Add a folder…" })).toBeEnabled();
    expect(rail().getByText("No projects yet")).toBeInTheDocument();
    // the header's + and the empty list's link
    expect(rail().getAllByRole("button", { name: "Add a folder…" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /example/i })).toBeNull();
  });

  it("opens the folder picked, which joins the list", async () => {
    const { router } = renderApp("/", { mock: true });
    await userEvent.click((await home()).getByRole("button", { name: "Add a folder…" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/chair"));
    expect(await rail().findByText("chair")).toBeInTheDocument();
  });

  it("stays put when the picker is cancelled", async () => {
    env({ GEUMUL_UI_MOCK_PICKER: "cancel" });
    const { router } = renderApp("/", { mock: true });
    await userEvent.click((await home()).getByRole("button", { name: "Add a folder…" }));
    await waitFor(() => expect((screen.getAllByRole("button", { name: "Add a folder…" })[0])).toBeEnabled());
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says to wait while the picker is open", async () => {
    env({ GEUMUL_UI_MOCK_PICK_MS: "300" });
    renderApp("/", { mock: true });
    await userEvent.click((await home()).getByRole("button", { name: "Add a folder…" }));
    expect(await screen.findByText("Choose a folder in the window that opened…")).toBeInTheDocument();
    // every button waits, the rail's too
    for (const b of screen.getAllByRole("button", { name: /Add a/ })) expect(b).toBeDisabled();
  });

  it("gives the terminal line when this machine has no folder picker", async () => {
    env({ GEUMUL_UI_MOCK_PICKER: "off" });
    renderApp("/", { mock: true });
    await userEvent.click((await home()).getByRole("button", { name: "Add a folder…" }));
    const h = await home();
    expect(await h.findByDisplayValue("geumul app")).toBeInTheDocument();
    expect(h.queryByRole("button", { name: "Add a folder…" })).toBeNull();
  });
});

describe("the sidebar's +", () => {
  it("opens the folder picker straight away, once there are projects too", async () => {
    env({ GEUMUL_UI_MOCK_WORLD: undefined });
    const { router } = renderApp("/", { mock: true });
    const r = within(await screen.findByRole("complementary", { name: "Projects" }));
    // the +, and no New folder beside it (folders come from a project's menu, or the palette)
    expect(r.queryByRole("button", { name: "New folder" })).toBeNull();
    await userEvent.click(await r.findByRole("button", { name: "Add a folder…" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/chair"));
  });
});
