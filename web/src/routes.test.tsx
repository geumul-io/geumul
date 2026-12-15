import type { ApiAsset } from "@/lib/assets";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { project, renderApp, scenePush } from "@/test/render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** The title bar, once the page (a lazy one, for the studio) has drawn it. */
function apiAsset(id: string, path: string, o: { at?: string; versions?: number; by?: string; note?: string; thumb?: string | null; disk?: ApiAsset["disk"]; strip?: ApiAsset["strip"]; tags?: string[]; clips?: ApiAsset["stats"] extends infer S ? S extends { clips: infer C } ? C : never : never } = {}): ApiAsset {
  const v = o.versions ?? 1;
  const head = { v, hash: id.slice(2).replace(/[^0-9a-f]/g, "f").padEnd(64, "0"), size: 40960, at: o.at ?? "2026-12-06T09:00:00Z", by: o.by ?? "julia", note: o.note };
  return {
    id, path, name: path.split("/").pop()!, format: path.split(".").pop()!, head, versions: v, tags: o.tags ?? [], removed: false,
    createdAt: head.at, updatedAt: head.at, updatedBy: head.by, meta: {}, disk: o.disk ?? "ok",
    stats: { clips: o.clips ?? [], triangles: 1200, vertices: 800, size: [1, 1, 1], materials: 1, textures: 0 },
    url: `/api/projects/shelf/assets/${id}/v/${v}`, thumb: o.thumb === undefined ? `/api/projects/shelf/thumbs/${head.hash}.webp` : o.thumb,
    strip: o.strip ?? null,
  };
}

const banner = () => within(document.querySelector<HTMLElement>("[data-title-bar]")!);
const projectsNav = () => screen.findByRole("complementary", { name: "Projects" });

describe("the shell", () => {
  it("says geumul, and nothing of Mycelium", async () => {
    renderApp("/");
    expect(await banner().findByText("Geumul")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/mycelium/i);
  });

  it("shows the mark and the name in the title bar", async () => {
    renderApp("/");
    await banner().findByText("Geumul");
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
    expect(await screen.findByText("Start with a folder")).toBeInTheDocument();
    // no inbox: Pick and asks belong to Mycelium, not geumul
    expect(screen.queryByText(/waiting for you/i)).not.toBeInTheDocument();
    // a first launch is only where to start: no empty lists of models and scenes
    expect(screen.queryByText("Recent models")).not.toBeInTheDocument();
  });

  it("lists every scene, newest edit first, and counts them in the status bar", async () => {
    const edited = { logo: { at: "2026-12-06T09:00:00Z", who: "agent:coder" as const }, hero: { at: "2026-12-07T09:00:00Z" } };
    renderApp("/", { projects: [project("shelf", { scenes: ["hero", "logo"], edited }), project("lamp", { scenes: ["arc"], edited: { arc: { at: "2026-12-05T09:00:00Z", who: "julia" } } })] });
    const list = await screen.findByRole("list", { name: "Scenes" });
    const names = () => within(list).getAllByRole("link").map((a) => a.textContent);
    await waitFor(() => expect(names()).toEqual(["hero", "logo", "arc"]));
    expect(within(list).getByText("@coder")).toBeInTheDocument();
    expect(screen.getByText("2 projects · 3 scenes")).toBeInTheDocument();
    // by name, chosen once for every scene list
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort scenes" }), "name");
    expect(names()).toEqual(["arc", "hero", "logo"]);
    expect(localStorage.getItem("geumul:scenes-sort")).toBe('"name"');
    localStorage.removeItem("geumul:scenes-sort");
  });

  it("streams scene work with the library's: changes by one person in a row, a scene made, one changed on disk (dev:mock)", async () => {
    renderApp("/", { mock: true });
    const changed = await screen.findByRole("region", { name: "Recently changed" }, { timeout: 5000 });
    const rows = await waitFor(() => {
      const found = within(changed).getAllByRole("listitem").map((li) => li.textContent ?? "");
      expect(found.some((t) => t.includes("music-corner") && t.includes("added"))).toBe(true);
      return found;
    }, { timeout: 5000 });
    expect(rows.some((t) => t.includes("windmill") && t.includes("changed on disk"))).toBe(true);
    // newest first: the scene made 2 minutes ago, then the windmill written 3 minutes ago
    const at = (name: string, what: string) => rows.findIndex((t) => t.includes(name) && t.includes(what));
    expect(at("music-corner", "added")).toBeLessThan(at("windmill", "changed on disk"));
    expect(within(changed).getByRole("link", { name: /music-corner/ })).toHaveAttribute("href", "/studio/furniture-studio/music-corner");
  }, 15_000);

  it("Home says a whole move as one row, which opens the folder it went to (dev:mock)", async () => {
    renderApp("/", { mock: true });
    const changed = await screen.findByRole("region", { name: "Recently changed" }, { timeout: 5000 });
    // as the Library does it: two assets into renders/, on the mock's server
    const mv = await fetch("/api/projects/furniture-studio/assets/mv", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assets: ["models/chair.glb", "models/ikebana.glb"], to: "renders/" }) });
    expect(mv.status).toBe(200);
    const row = (await within(changed).findByText("moved to renders/", {}, { timeout: 5000 })).closest("a")!;
    expect(row).toHaveTextContent("2 files");
    expect(row).toHaveAttribute("href", "/p/furniture-studio/library?in=renders");
  }, 15_000);

  it("shows a project a command added while the page was open, with no reload", async () => {
    const { server } = renderApp("/");
    expect(await screen.findByText("Start with a folder")).toBeInTheDocument();
    // `geumul app` run in a folder in another terminal: the server pushes the new list
    act(() => server.push({ type: "projects", projects: [project("3d-playground", { scenes: ["desk"] })] }));
    expect(await screen.findByRole("link", { name: "desk" })).toHaveAttribute("href", "/studio/3d-playground/desk");
    expect(screen.getByText("1 project · 1 scene")).toBeInTheDocument();
    expect(screen.queryByText("Start with a folder")).not.toBeInTheDocument();
  });
});

describe("the rail", () => {
  const assets = {
    older: [apiAsset("a_0000000o", "models/old.glb", { at: "2026-12-01T09:00:00Z" })],
    shelf: [apiAsset("a_00000001", "models/chair.glb", { at: "2026-12-06T09:00:00Z", versions: 3 }), apiAsset("a_00000002", "models/lamp.glb", { at: "2026-12-06T08:00:00Z", versions: 2 })],
  };
  const projects = [project("older"), project("shelf", { scenes: ["logo", "desk"], shots: { logo: [{ name: "push-in", duration: 8 }] } })];

  it("lists projects most recently changed first, each a link to its Library", async () => {
    renderApp("/", { projects, assets });
    const nav = await projectsNav();
    await waitFor(() => expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/library", "/p/shelf", "/p/older"]));
    expect(within(nav).getByRole("link", { name: /shelf/ })).toHaveAttribute("href", "/p/shelf");
  });

  it("draws the open project's views under its row, with counts, and its scenes link to the studio", async () => {
    renderApp("/p/shelf", { projects, assets });
    const views = await screen.findByRole("navigation", { name: "shelf views" });
    const row = (name: string) => within(views).getByRole("link", { name: new RegExp(`^${name}`) });
    await waitFor(() => expect(row("Library")).toHaveTextContent("2"));
    // a project opens on its Home, which counts what's happened: every version
    expect(row("Home")).toHaveAttribute("aria-current", "page");
    expect(row("Home")).toHaveTextContent("5");
    expect(row("Scenes")).toHaveTextContent("2");
    expect(row("Shots")).toHaveTextContent("1");
    expect(within(views).queryByRole("link", { name: /^History/ })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "older views" })).toBeNull();
    await userEvent.click(row("Scenes"));
    expect(await within(screen.getByRole("main")).findByRole("link", { name: /^logo/ })).toHaveAttribute("href", "/studio/shelf/logo");
  });

  it("narrows to what the filter names", async () => {
    renderApp("/", { projects, assets });
    const nav = await projectsNav();
    await within(nav).findByRole("link", { name: /older/ });
    const input = screen.getByLabelText("Filter projects");
    input.focus(); // jsdom has no layout: a click would land on the rail's resize handle
    await userEvent.type(input, "shel", { skipClick: true });
    expect(within(nav).queryByRole("link", { name: /older/ })).toBeNull();
    expect(within(nav).getByRole("link", { name: /shelf/ })).toBeInTheDocument();
  });

  it("goes to a project with ⌥ and its digit, and between views with ⌥ and their letters", async () => {
    const { router } = renderApp("/", { projects, assets });
    const nav = await projectsNav();
    await within(nav).findByRole("link", { name: /older/ });
    await userEvent.keyboard("{Alt>}2{/Alt}");
    expect(router.state.location.pathname).toBe("/p/older");
    await userEvent.keyboard("{Alt>}l{/Alt}");
    expect(router.state.location.pathname).toBe("/p/older/library");
    await userEvent.keyboard("{Alt>}h{/Alt}");
    expect(router.state.location.pathname).toBe("/p/older");
    await userEvent.keyboard("{Alt>}[[{/Alt}"); // "[[" types one "["
    expect(router.state.location.pathname).toBe("/p/shelf");
  });

  it("leaves out a project whose folder is gone, in the sidebar and on Home (#156)", async () => {
    renderApp("/", { projects: [project("shelf"), project("gone", { missing: true })] });
    const nav = await projectsNav();
    expect(await within(nav).findByRole("link", { name: /shelf/ })).toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: /gone/ })).toBeNull();
    expect(screen.queryByText("Missing")).toBeNull();
    expect(screen.getByText("1 project · 0 scenes")).toBeInTheDocument();
  });

  it("files a project in a new folder from its menu, and keeps it there", async () => {
    renderApp("/", { projects, assets });
    const nav = await projectsNav();
    await userEvent.pointer({ keys: "[MouseRight]", target: await within(nav).findByRole("link", { name: /older/ }) });
    await userEvent.hover(await screen.findByRole("menuitem", { name: "Move to group" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /New group/ }));
    expect(await screen.findByLabelText("Group name")).toHaveFocus();
    await userEvent.keyboard("Clients{Enter}");
    expect(await within(nav).findByRole("button", { name: "Clients folder, 1 project" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("geumul:project-folders")!).folders[0]).toMatchObject({ name: "Clients", projects: ["older"] });
  });

  it("folds to a strip of monograms with ⌥B and remembers it", async () => {
    renderApp("/", { projects: [project("shelf")] });
    await projectsNav();
    await userEvent.keyboard("{Alt>}b{/Alt}");
    expect(localStorage.getItem("geumul:rail-open")).toBe("false");
    expect(await screen.findByRole("button", { name: /Expand the sidebar/ })).toBeInTheDocument();
  });
});

const LOGO = `// the logo on a shelf
{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "cube": { "build": { "primitive": "box", "size": 20 }, "at": [0, "10cm", 0], "material": "clay" }
  },
  "materials": { "clay": { "baseColor": "#d9d9d9", "roughness": 0.6 } },
  "lights": { "key": { "type": "directional", "intensity": 3 } }
}
`;
const scenes = { "shelf/logo": scenePush("shelf", "logo", LOGO) };
const studio = (path = "/studio/shelf/logo") => renderApp(path, { scenes });

describe("the studio", () => {
  it("shows the scene in the crumb and what's in it, with no mode bar", async () => {
    const { server } = studio();
    const outliner = within(await screen.findByRole("navigation", { name: "Scene contents" }));
    expect(outliner.getByRole("button", { name: /^cube/ })).toBeInTheDocument();
    expect(outliner.getByRole("button", { name: /key/ })).toBeInTheDocument();
    expect(server.sent).toContainEqual({ type: "watch", project: "shelf", scene: "logo" });
    expect(banner().getByText("logo")).toBeInTheDocument();
    expect(banner().queryByRole("navigation", { name: "Mode" })).not.toBeInTheDocument();
    expect(screen.getByText("Select something to edit it.")).toBeInTheDocument();
    expect(screen.getByText("No changes yet")).toBeInTheDocument();
    expect(document.title).toBe("logo · Geumul");
  });

  it("says when a version of one of the scene's models lands, and Select picks its object", async () => {
    const text = LOGO.replace('"cube": {', '"desk": { "source": "../models/desk.glb" },\n    "cube": {');
    const files = { "../models/desk.glb": { url: "/api/projects/shelf/files/models/desk.glb", mtime: 1 } };
    const assets = { shelf: [apiAsset("a_00000003", "models/desk.glb", { versions: 2 })] };
    const { server } = renderApp("/studio/shelf/logo", { projects: [project("shelf", { scenes: ["logo"] })], assets, scenes: { "shelf/logo": scenePush("shelf", "logo", text, { files }) } });
    const outliner = within(await screen.findByRole("navigation", { name: "Scene contents" }));
    await waitFor(() => expect(outliner.getByRole("button", { name: /^desk/ })).toBeInTheDocument());
    // nothing until a version lands
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByRole("button", { name: "Select" })).not.toBeInTheDocument();

    const head = { ...assets.shelf[0].head, v: 3, hash: "c".repeat(64), by: "agent:design", at: "2026-12-07T09:00:00Z" };
    assets.shelf = [{ ...assets.shelf[0], head, versions: 3 }];
    act(() => server.push({ type: "assets", project: "shelf", ids: ["a_00000003"] }));
    const notice = await screen.findByText("desk.glb v3 by @design");
    await userEvent.click(within(notice.parentElement!).getByRole("button", { name: "Select" }));
    expect(outliner.getByRole("button", { name: /^desk/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("desk.glb v3 by @design")).not.toBeInTheDocument();
  });

  it("edits the selected object's values, keeping the file's units", async () => {
    const { server } = studio();
    await userEvent.click(await screen.findByRole("button", { name: /^cube/ }));
    const y = screen.getByRole("spinbutton", { name: "objects.cube.at.1" });
    // In the file's units (cm), whatever the value was written in.
    expect(y).toHaveValue(10);
    await userEvent.clear(y);
    // Clearing leaves the field focused; a second click would land on jsdom's idea of what's on top.
    await userEvent.type(y, "25{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]).toEqual({ url: "/api/projects/shelf/scenes/logo/set", body: { edits: [{ path: "objects.cube.at.1", value: "25cm" }] } });
    // A plain number stays a plain number in the file's units.
    const x = screen.getByRole("spinbutton", { name: "objects.cube.at.0" });
    await userEvent.clear(x);
    await userEvent.type(x, "-3{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(server.writes[1].body).toEqual({ edits: [{ path: "objects.cube.at.0", value: -3 }] });
    // The material's fields carry their path in the file.
    expect(screen.getByRole("slider", { name: "materials.clay.roughness" })).toHaveValue("0.6");
    expect(screen.getByRole("slider", { name: "materials.clay.roughness" }).closest("label")).toHaveAttribute("title", "materials.clay.roughness");
  });

  it("undoes and redoes what Julia wrote, and won't undo over the agent's change", async () => {
    const { server } = studio();
    await userEvent.click(await screen.findByRole("button", { name: /^cube/ }));
    const y = screen.getByRole("spinbutton", { name: "objects.cube.at.1" });
    await userEvent.clear(y);
    await userEvent.type(y, "25{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    // Out of the field: in it, ⌘Z is the field's own.
    act(() => y.blur());
    // ⌘Z (Ctrl+Z here) writes back what the file had, as it had it.
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(server.writes[1].body).toEqual({ edits: [{ path: "objects.cube.at.1", value: "10cm" }] });
    expect(screen.getByRole("status")).toHaveTextContent("Undid objects.cube.at.1.");
    // ⇧⌘Z puts it back.
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await waitFor(() => expect(server.writes).toHaveLength(3));
    expect(server.writes[2].body).toEqual({ edits: [{ path: "objects.cube.at.1", value: "25cm" }] });
    // The file comes back with Julia's value, as the server pushes after each write.
    server.push(scenePush("shelf", "logo", LOGO.replace('"10cm"', '"25cm"'), { version: 2, changed: ["objects.cube.at.1"] }));
    // Then the agent moves the cube; undo says it can't, and writes nothing.
    server.push(scenePush("shelf", "logo", LOGO.replace('"10cm"', '"40cm"'), { version: 3, changed: ["objects.cube.at.1"] }));
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "objects.cube.at.1" })).toHaveValue(40));
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(await screen.findByRole("status")).toHaveTextContent("Can't undo objects.cube.at.1. It changed since.");
    expect(server.writes).toHaveLength(3);
    // In a field that types, ⌘Z is the field's: a new edit there isn't undone by it.
    const x = screen.getByRole("spinbutton", { name: "objects.cube.at.0" });
    await userEvent.clear(x);
    await userEvent.type(x, "7{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(4));
    act(() => x.focus());
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(server.writes).toHaveLength(4);
    // Out of it, the same key undoes that edit.
    act(() => x.blur());
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(server.writes).toHaveLength(5));
    expect(server.writes[4].body).toEqual({ edits: [{ path: "objects.cube.at.0", value: 0 }] });
  });

  it("follows the agent's changes, and lists them in words", async () => {
    const { server } = studio();
    await userEvent.click(await screen.findByRole("button", { name: /key/ }));
    expect(screen.getByRole("spinbutton", { name: "lights.key.intensity" })).toHaveValue(3);
    server.push(
      scenePush("shelf", "logo", LOGO.replace('"intensity": 3', '"intensity": 5'), {
        version: 2,
        changed: ["lights.key.intensity"],
        log: [{ who: "agent", path: "lights.key.intensity", from: 3, to: 5, at: "2026-12-05T14:03:00Z" }],
      }),
    );
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "lights.key.intensity" })).toHaveValue(5));
    const log = within(screen.getByRole("list", { name: "Changes" }));
    expect(log.getByText("agent")).toBeInTheDocument();
    expect(log.getByText("lights.key.intensity 3 → 5")).toBeInTheDocument();
    // The same lines again as a log message (the server sends both after a write): shown once.
    server.push({ type: "log", project: "shelf", scene: "logo", entries: [{ who: "agent", path: "lights.key.intensity", from: 3, to: 5, at: "2026-12-05T14:03:00Z" }] });
    await new Promise((r) => setTimeout(r, 20));
    expect(log.getAllByText("lights.key.intensity 3 → 5")).toHaveLength(1);
  });

  it("keeps the last good scene, and says what's wrong, when the file breaks", async () => {
    const { server } = studio();
    await screen.findByRole("button", { name: /^cube/ });
    server.push({ ...scenes["shelf/logo"], version: 2, errors: ["scenes/logo.scene.json: line 8, column 66: expected a value"] });
    expect(await screen.findByRole("alert")).toHaveTextContent("showing the last version that read");
    expect(screen.getByRole("alert")).toHaveTextContent("line 8, column 66: expected a value");
    expect(screen.getByRole("button", { name: /^cube/ })).toBeInTheDocument();
  });

  it("is not found when the scene isn't there", async () => {
    renderApp("/studio/shelf/nope", { scenes });
    expect(await screen.findByText(/Nothing at/)).toBeInTheDocument();
  });

  it("gives the tab back to geumul on leaving", async () => {
    const { router } = studio();
    await screen.findByRole("navigation", { name: "Scene contents" });
    await router.navigate("/activity");
    // "No changes yet" is also the studio's own empty change list, so wait for the title itself.
    await waitFor(() => expect(document.title).toBe("Geumul"));
  });

  it("says so when the browser can't draw 3D", async () => {
    // jsdom has no WebGL, which is the case this covers.
    vi.spyOn(console, "error").mockImplementation(() => {});
    studio();
    expect(await screen.findByText(/can't show 3D/)).toBeInTheDocument();
  });

  it("ignores the old mode keys: Edit is the only mode", async () => {
    const { router } = studio();
    await screen.findByRole("navigation", { name: "Scene contents" });
    await userEvent.keyboard("2");
    expect(router.state.location.pathname).toBe("/studio/shelf/logo");
  });

  it("hides a dock from its toggle", async () => {
    studio();
    await screen.findByText("No changes yet");
    await userEvent.click(screen.getByRole("button", { name: "Hide the log" }));
    expect(screen.queryByText("No changes yet")).not.toBeInTheDocument();
  });

  it("has no modes: a path under a scene is not found", async () => {
    studio("/studio/shelf/logo/review");
    expect(await screen.findByText(/Nothing at/)).toBeInTheDocument();
  });
});

describe("other pages", () => {
  it("opens a reference from a Mycelium link: a model in the viewer at its version, a scene in the studio", async () => {
    const shelfAssets = { shelf: [apiAsset("a_00000003", "models/desk.glb", { versions: 3 })] };
    const projects = [project("older"), project("shelf", { scenes: ["desk"] })];
    // as Mycelium's [links] puts it in the address: everything after "geumul:", encoded
    let { router } = renderApp(`/a/${encodeURIComponent("shelf/00000003@v2")}`, { projects, assets: shelfAssets });
    await waitFor(() => expect(router.state.location.pathname).toBe("/view/shelf"));
    expect(router.state.location.search).toBe("?asset=a_00000003&v=2");
    // a version by its hash, as links name it now: the viewer at that version's label
    ({ router } = renderApp(`/a/${encodeURIComponent("shelf/00000003@20000000")}`, { projects, assets: shelfAssets }));
    await waitFor(() => expect(router.state.location.search).toBe("?asset=a_00000003&v=2"));
    // from before the project was named: looked for in every project
    ({ router } = renderApp(`/a/00000003`, { projects, assets: shelfAssets }));
    await waitFor(() => expect(router.state.location.search).toBe("?asset=a_00000003"));
    // as a browser hands it over, with its "/" decoded
    ({ router } = renderApp("/a/shelf/scene/desk", { projects }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/studio/shelf/desk"));
    ({ router } = renderApp(`/a/${encodeURIComponent("scene/desk")}`, { projects }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/studio/shelf/desk"));
  });

  it("offers a version that lands while the asset is open, and shows it on Show", async () => {
    const assets = { shelf: [apiAsset("a_00000003", "models/desk.glb", { versions: 2 })] };
    const { server } = renderApp("/view/shelf?asset=a_00000003", { projects: [project("shelf")], assets });
    await waitFor(() => expect(banner().getByRole("button", { name: /^v2/ })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Show" })).not.toBeInTheDocument();

    // @design adds v3: the view stays on v2 and says so
    const head = { ...assets.shelf[0].head, v: 3, hash: "c".repeat(64), by: "agent:design" };
    assets.shelf = [{ ...assets.shelf[0], head, versions: 3 }];
    act(() => server.push({ type: "assets", project: "shelf", ids: ["a_00000003"] }));
    const notice = await screen.findByText("v3 by @design");
    expect(banner().getByRole("button", { name: /^v2/ })).toBeInTheDocument();

    await userEvent.click(within(notice.parentElement!).getByRole("button", { name: "Show" }));
    await waitFor(() => expect(banner().getByRole("button", { name: /^v3/ })).toBeInTheDocument());
    expect(screen.queryByText("v3 by @design")).not.toBeInTheDocument();
  });

  it("closes the new-version notice without changing the version", async () => {
    const assets = { shelf: [apiAsset("a_00000003", "models/desk.glb", { versions: 2 })] };
    const { server } = renderApp("/view/shelf?asset=a_00000003", { projects: [project("shelf")], assets });
    await waitFor(() => expect(banner().getByRole("button", { name: /^v2/ })).toBeInTheDocument());
    assets.shelf = [{ ...assets.shelf[0], head: { ...assets.shelf[0].head, v: 3, hash: "c".repeat(64) }, versions: 3 }];
    act(() => server.push({ type: "assets", project: "shelf", ids: ["a_00000003"] }));
    // the person's own version, from a pull
    const notice = await screen.findByText("v3 by you");
    await userEvent.click(within(notice.parentElement!).getByRole("button", { name: "Close" }));
    expect(screen.queryByText("v3 by you")).not.toBeInTheDocument();
    expect(banner().getByRole("button", { name: /^v2/ })).toBeInTheDocument();
  });

  it("says plainly when a link isn't here", async () => {
    renderApp(`/a/${encodeURIComponent("elsewhere/00000003@v2")}`, { projects: [project("shelf")] });
    expect(await screen.findByText("Nothing here is geumul:elsewhere/00000003@v2")).toBeInTheDocument();
    // bytes no version here has
    renderApp(`/a/${encodeURIComponent("shelf/00000003@99999999")}`, { projects: [project("shelf")], assets: { shelf: [apiAsset("a_00000003", "models/desk.glb", { versions: 3 })] } });
    expect(await screen.findByText("Nothing here is geumul:shelf/00000003@99999999")).toBeInTheDocument();
    renderApp("/a/chair", { projects: [project("shelf")] });
    expect(await screen.findByText("That isn't a Geumul link.")).toBeInTheDocument();
  });

  it("the Scenes page says what each scene is: its file, what's in it, its checks and its last edit (dev:mock's furniture studio)", async () => {
    localStorage.removeItem("geumul:scenes-layout");
    renderApp("/p/furniture-studio/scenes", { mock: true });
    const main = screen.getByRole("main");
    const card = await within(main).findByRole("link", { name: /^showroom/ }, { timeout: 5000 });
    expect(card).toHaveAttribute("href", "/studio/furniture-studio/showroom");
    await waitFor(() => expect(card).toHaveTextContent("scenes/showroom.scene.json"));
    expect(card).toHaveTextContent("4 objects");
    expect(card).toHaveTextContent("2 lights");
    expect(card).toHaveTextContent("Clean");
    // the last line of its change log: who, what and when
    expect(card).toHaveTextContent(/Julia\s*objects\.chair\.rotate.*ago/);
    // a list, for many scenes; the choice is kept
    await userEvent.click(within(main).getByRole("button", { name: "List" }));
    expect(within(main).getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem("geumul:scenes-layout")).toBe("list");
    expect(within(main).getByRole("link", { name: /^chair-hero/ })).toHaveTextContent("2 objects");
    localStorage.removeItem("geumul:scenes-layout");
  });

  it("the Scenes page searches scene names and the models in them, kept in the URL (dev:mock's furniture studio)", async () => {
    const { router } = renderApp("/p/furniture-studio/scenes", { mock: true });
    const main = screen.getByRole("main");
    const search = await within(main).findByRole("searchbox", { name: "Search scenes" }, { timeout: 5000 });
    await within(main).findByRole("link", { name: /^chair-hero/ }, { timeout: 5000 });
    // / goes to it
    await userEvent.keyboard("/");
    expect(search).toHaveFocus();
    // the ikebana is only in the showroom
    await userEvent.type(search, "ikebana", { skipClick: true });
    await waitFor(() => expect(within(main).queryByRole("link", { name: /^chair-hero/ })).toBeNull());
    expect(within(main).getByRole("link", { name: /^showroom/ })).toBeInTheDocument();
    expect(within(main).getByText("1 of 3 scenes")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?q=ikebana");
    await userEvent.clear(search);
    await userEvent.type(search, "zebra", { skipClick: true });
    expect(await within(main).findByText("No scenes match")).toBeInTheDocument();
    await userEvent.click(within(main).getByRole("button", { name: "Clear the search" }));
    expect(await within(main).findByRole("link", { name: /^chair-hero/ })).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
  }, 15_000);

  it("a project's Home searches its changes by name, who and note, kept in the URL (dev:mock's furniture studio)", async () => {
    const { router } = renderApp("/p/furniture-studio?q=showroom", { mock: true });
    await screen.findByRole("region", { name: "Today" }, { timeout: 5000 });
    const search = screen.getByRole("searchbox", { name: "Search changes" });
    expect(search).toHaveValue("showroom");
    const cards = await waitFor(() => {
      const found = screen.getAllByRole("article").map((a) => a.textContent ?? "");
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    expect(cards.every((t) => t.includes("showroom"))).toBe(true);
    await userEvent.clear(search);
    await userEvent.type(search, "green leather", { skipClick: true });
    await waitFor(() => expect(screen.getAllByRole("article").every((a) => /chair\.glb/.test(a.textContent ?? ""))).toBe(true));
    expect(router.state.location.search).toBe("?q=green+leather");
    await userEvent.clear(search);
    await userEvent.type(search, "zebra", { skipClick: true });
    expect(await screen.findByText("No changes match")).toBeInTheDocument();
  }, 15_000);

  it("a project's Home is every change as a feed of cards by day; a version opens its page comparing it with the one before, Space the quick look (dev:mock's furniture studio)", async () => {
    const { router } = renderApp("/p/furniture-studio", { mock: true });
    // the rail fetches every project's assets too: on a loaded runner that's more than findBy's 1s
    const today = await screen.findByRole("region", { name: "Today" }, { timeout: 5000 });
    // @design's v3 of the chair is its own card, with its note; its compare is a link once
    // the project's assets are in, which can be after the feed
    const compare = await waitFor(() => {
      const card = within(today).getAllByRole("article").find((a) => /@design\s*made v3 of\s*chair\.glb/.test(a.textContent ?? ""));
      expect(card).toBeDefined();
      return within(card!).getByRole("link", { name: /green leather.*Compare v2 with v3$/ });
    }, { timeout: 5000 });
    // Space on it: the quick look, comparing
    await userEvent.hover(compare);
    await userEvent.keyboard(" ");
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: /End compare/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // a click: its full page, comparing; Back to the feed
    await userEvent.click(compare);
    expect(router.state.location.pathname).toBe("/view/furniture-studio");
    expect(router.state.location.search).toMatch(/&v=3&compare=2$/);
    // the page mounts two viewers and reads the chair's versions: 8 s on a loaded CI runner (#274 with #273)
    expect(await screen.findByRole("button", { name: /End compare/ }, { timeout: 15_000 })).toBeInTheDocument();
    await router.navigate(-1);
    await screen.findByRole("region", { name: "Today" }, { timeout: 5000 });
    // a scene's edits are a card with the change list
    const scene = screen.getAllByRole("article").find((x) => /julia\s*changed\s*showroom/.test(x.textContent ?? ""))!;
    expect(within(scene).getByText("objects.chair.rotate")).toBeInTheDocument();
    // the filters narrow it: only renames, moves, removals and tags
    await userEvent.selectOptions(screen.getByLabelText("What changed"), "line");
    const lines = screen.getAllByRole("article").map((x) => x.textContent ?? "");
    expect(lines.some((t) => /julia\s*tagged\s*chair\.glb/.test(t))).toBe(true);
    expect(lines.some((t) => /changed\s*showroom/.test(t))).toBe(false);
    // three pages and a dialog: ~2.3s alone, and past the 5s default on a loaded CI runner (#116's check)
  }, 15_000);

  it("/library shows the busy machine's ~2,400 assets newest first, by day, a page at a time, with a search (dev:mock)", async () => {
    renderApp("/library", { mock: true });
    const search = await screen.findByPlaceholderText("Search names, paths, tags, clips");
    expect(await screen.findByText(/^2,\d{3} assets$/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Today" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^Open / })).toHaveLength(60);
    expect(screen.getByText(/^2,\d{3} more$/)).toBeInTheDocument();
    // versions stay inside an asset: some have dozens, none is a row of its own
    expect(screen.getAllByRole("link", { name: /^v\d\d of \d\d/ }).length).toBeGreaterThan(0);
    search.focus();
    await userEvent.type(search, "chair-hero", { skipClick: true });
    expect(await screen.findByText("chair-hero.png")).toBeInTheDocument();
    expect(screen.getByText(/^1 of 2,\d{3}$/)).toBeInTheDocument();
  }, 15_000);

  it("/library finds animated models by kind and by clip name (dev:mock)", async () => {
    renderApp("/library", { mock: true });
    const search = await screen.findByPlaceholderText("Search names, paths, tags, clips");
    await screen.findByText(/^2,\d{3} assets$/, {}, { timeout: 5000 });
    await userEvent.selectOptions(screen.getByLabelText("Kind of asset"), "Animated");
    const count = Number(screen.getByText(/ of 2,\d{3}$/).textContent!.split(" ")[0].replace(",", ""));
    expect(count).toBeGreaterThan(100);
    expect(count).toBeLessThan(600);
    search.focus();
    await userEvent.type(search, "pick", { skipClick: true });
    // the robot arms have a Pick clip, whatever they're called
    expect((await screen.findAllByText(/robot-arm-\w+\.glb/)).length).toBeGreaterThan(0);
    const names = screen.getAllByRole("link", { name: /^Open / }).map((b) => b.getAttribute("aria-label")!);
    expect(names.some((n) => !n.includes("pick"))).toBe(true);
  }, 15_000);

  it("/library shows a project's real assets, from the asset API, filtered by who and kind", async () => {
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000001", "models/chair.glb", { at: "2026-12-06T09:00:00Z", versions: 3, by: "agent:design", note: "teal felt" }),
      apiAsset("a_00000002", "models/old.fbx", { at: "2026-12-05T09:00:00Z", thumb: null }),
      apiAsset("a_00000003", "models/lamp.glb", { at: "2026-12-06T08:00:00Z", disk: "changed", clips: [{ name: "Flicker", duration: 1.5, channels: 2 }] }),
    ] } });
    expect(await screen.findByText("chair.glb")).toBeInTheDocument();
    expect(screen.getByText("3 assets")).toBeInTheDocument();
    expect(screen.getByText("changed on disk")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^v3 of 3/ })).toBeInTheDocument();
    expect(screen.getByText(/@design ·/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Made by"), "@design");
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Made by"), "Anyone");
    await userEvent.selectOptions(screen.getByLabelText("Kind of asset"), "Animated");
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    expect(screen.getByText("lamp.glb")).toBeInTheDocument();
  });

  it("opens a model's full page on a click, and Back finds the library as it was left", async () => {
    const { router } = renderApp("/library", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000001", "models/chair.glb", { at: "2026-12-06T09:00:00Z" }),
      apiAsset("a_00000002", "models/lamp.glb", { at: "2026-12-06T08:00:00Z" }),
    ] } });
    const search = await screen.findByPlaceholderText("Search names, paths, tags, clips");
    search.focus();
    await userEvent.type(search, "chair", { skipClick: true });
    await waitFor(() => expect(screen.queryByText("lamp.glb")).toBeNull());
    await userEvent.click(screen.getByRole("link", { name: "Open chair.glb" }));
    expect(router.state.location.pathname).toBe("/view/shelf");
    expect(router.state.location.search).toBe("?asset=a_00000001");
    await waitFor(() => expect(document.querySelector("[data-viewer-canvas]")).not.toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    await router.navigate(-1);
    expect(await screen.findByPlaceholderText("Search names, paths, tags, clips")).toHaveValue("chair");
    expect(screen.getByText("chair.glb")).toBeInTheDocument();
    expect(screen.queryByText("lamp.glb")).toBeNull();
  });

  it("opens the quick look with Space on the card under the pointer, whose arrows step through the gallery as it's filtered", async () => {
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000001", "models/chair.glb", { at: "2026-12-06T09:00:00Z" }),
      apiAsset("a_00000002", "models/lamp.glb", { at: "2026-12-06T08:00:00Z" }),
    ] } });
    // nothing under the pointer: Space does nothing
    await screen.findByRole("link", { name: "Open chair.glb" });
    await userEvent.keyboard(" ");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.hover(screen.getByRole("link", { name: "Open chair.glb" }));
    await userEvent.keyboard(" ");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: /^chair\.glb/ })).toBeInTheDocument();
    // the window is the viewer: the model live, its tools and its versions, and Open for its full page
    expect(await within(dialog).findByRole("button", { name: "Frame the model" })).toBeInTheDocument();
    expect(dialog.querySelector("[data-viewer-canvas]")).not.toBeNull();
    expect(within(dialog).getByRole("tab", { name: /Versions/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Open" })).toHaveAttribute("href", expect.stringMatching(/^\/view\/shelf\?asset=a_00000001&v=\d+$/));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // and on the card focused from the keyboard, without the pointer
    await userEvent.unhover(screen.getByRole("link", { name: "Open chair.glb" }));
    screen.getByRole("link", { name: "Open lamp.glb" }).focus();
    await userEvent.keyboard(" ");
    expect(within(await screen.findByRole("dialog")).getByRole("heading", { name: /^lamp\.glb/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // a focused card wins over the pointer; with no card focused, the pointer's
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.hover(screen.getByRole("link", { name: "Open chair.glb" }));
    await userEvent.keyboard(" ");
    const again = await screen.findByRole("dialog");
    expect(within(again).getByText("1 of 2")).toBeInTheDocument();
    await userEvent.click(within(again).getByRole("button", { name: "Next asset" }));
    expect(await within(again).findByRole("heading", { name: /^lamp\.glb/ })).toBeInTheDocument();
    // ← and → step too, wrapping at the ends; one viewer at a time
    await userEvent.keyboard("{ArrowRight}");
    expect(await within(again).findByRole("heading", { name: /^chair\.glb/ })).toBeInTheDocument();
    await waitFor(() => expect(again.querySelectorAll("[data-viewer-canvas]")).toHaveLength(1));
  });

  it("says why a card has no picture: a format geumul doesn't picture, Blender missing, or bytes on another machine", async () => {
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000001", "models/rig.fbx", { thumb: null }),
      apiAsset("a_00000002", "models/chair.glb", { thumb: null }),
      apiAsset("a_00000003", "models/part.stl", { thumb: null }),
      apiAsset("a_00000004", "models/rig.blend", { thumb: null }),
    ] } });
    const fbx = await screen.findByRole("link", { name: "Open rig.fbx" });
    expect(fbx).toHaveTextContent("fbxneeds Blender");
    expect(screen.getByRole("link", { name: "Open chair.glb" })).toHaveTextContent("glbnot on this machine");
    expect(screen.getByRole("link", { name: "Open part.stl" })).toHaveTextContent("stlnot on this machine");
    expect(screen.getByRole("link", { name: "Open rig.blend" })).toHaveTextContent("blend");
  });

  it("opens the full page on its versions from a card's versions line", async () => {
    const { router } = renderApp("/library", { projects: [project("shelf")], assets: { shelf: [apiAsset("a_00000001", "models/chair.glb", { versions: 3 })] } });
    await userEvent.click(await screen.findByRole("link", { name: /^v3 of 3/ }));
    expect(router.state.location.search).toBe("?asset=a_00000001&tab=versions");
    expect(await screen.findByRole("tab", { name: /Versions/, selected: true })).toBeInTheDocument();
  });

  it("selects several assets to copy their links", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000001", "models/chair.glb", { versions: 3 }),
      apiAsset("a_00000002", "models/lamp.glb"),
    ] } });
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select chair.glb" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select lamp.glb" }));
    const bar = screen.getByRole("toolbar", { name: "Selected assets" });
    expect(within(bar).getByText("2 selected")).toBeInTheDocument();
    await userEvent.click(within(bar).getByRole("button", { name: /Copy links/ }));
    expect(writeText).toHaveBeenCalledWith("geumul:shelf/00000001@00000001\ngeumul:shelf/00000002@00000002");
  });

  it("a project's Library is its assets only, and where says so", async () => {
    renderApp("/p/shelf/library?in=models", { projects: [project("shelf"), project("other")], assets: {
      shelf: [apiAsset("a_00000001", "models/chair.glb")],
      other: [apiAsset("a_00000002", "models/lamp.glb")],
    } });
    expect(await screen.findByText("chair.glb")).toBeInTheDocument();
    expect(screen.queryByText("lamp.glb")).toBeNull();
    expect(screen.getByLabelText("In")).toHaveValue("project:shelf");
    expect(screen.getByRole("link", { name: "1 version" })).toBeInTheDocument();
  });

  it("a project's Library has its folders: one opens with only what's in it, and Move to… moves the chosen there", async () => {
    const { router } = renderApp("/p/furniture-studio/library?in=models", { mock: true });
    const folders = await screen.findByRole("navigation", { name: "Folders" });
    expect(await within(folders).findByRole("link", { name: "renders" })).toBeInTheDocument();
    expect(await screen.findByText("chair.glb")).toBeInTheDocument();
    expect(screen.queryByText("turntable.mp4")).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select chair.glb" }));
    await userEvent.click(screen.getByRole("button", { name: "Move to…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move to" });
    expect(within(dialog).getByRole("button", { name: "models" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "renders" }));
    await waitFor(() => expect(screen.queryByText("chair.glb")).toBeNull());
    // the page's note, found by its words: the threads' "is working" line is a status too
    const said = (await screen.findByText(/Moved chair\.glb to renders/)).closest<HTMLElement>('[role="status"]')!;
    expect(said).toHaveTextContent("Moved chair.glb to renders");
    await userEvent.click(within(folders).getByRole("link", { name: "renders" }));
    expect(await screen.findByText("chair.glb")).toBeInTheDocument();
    // Undo puts it back, and says so, with no Undo of its own
    await userEvent.click(within(said).getByRole("button", { name: "Undo" }));
    const back = (await screen.findByText(/Moved chair\.glb back to models/)).closest<HTMLElement>('[role="status"]')!;
    expect(within(back).queryByRole("button", { name: "Undo" })).toBeNull();
    await waitFor(() => expect(screen.queryByText("chair.glb")).toBeNull());
    // the project's activity: each move one line, the undo too
    await act(() => router.navigate("/p/furniture-studio"));
    const lines = await screen.findAllByText((_, el) => el?.tagName === "SPAN" && /^(@?\w+ )?moved /.test(el.textContent ?? "") && el.querySelector("code") !== null);
    expect(lines.map((l) => l.textContent?.replace(/^\S+ /, ""))).toEqual(expect.arrayContaining(["moved renders/chair.glb back to models/chair.glb", "moved models/chair.glb to renders/chair.glb"]));
  });

  it("a project's Library hides its folders to an icon and shows them again, remembered", async () => {
    renderApp("/p/furniture-studio/library?in=models", { mock: true });
    const folders = await screen.findByRole("navigation", { name: "Folders" });
    await userEvent.click(within(folders).getByRole("button", { name: "Hide folders" }));
    expect(screen.queryByRole("navigation", { name: "Folders" })).toBeNull();
    const strip = screen.getByRole("complementary", { name: "Folders" });
    expect(localStorage.getItem("geumul:folders-open")).toBe("false");
    await userEvent.click(within(strip).getByRole("button", { name: "Folders" }));
    expect(await screen.findByRole("navigation", { name: "Folders" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Folders" })).toBeNull();
  });

  it("plays a real model's clip strip on hover, once it has loaded, over the clip's length", async () => {
    // jsdom loads no images: this one loads when asked
    const loads: string[] = [];
    vi.stubGlobal("Image", class {
      onload: (() => void) | null = null;
      set src(v: string) {
        loads.push(v);
        setTimeout(() => this.onload?.(), 0);
      }
    });
    const src = "/api/projects/shelf/thumbs/a.strip.webp";
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000005", "rigs/arm.glb", { clips: [{ name: "Idle", duration: 4, channels: 6 }, { name: "Wave", duration: 2, channels: 6 }], strip: { src, frames: 24, clip: "Wave", duration: 2 } }),
    ] } });
    const card = await screen.findByRole("link", { name: "Open arm.glb" });
    expect(card.querySelector("[data-strip]")).toBeNull();
    await userEvent.hover(card.firstElementChild!);
    const strip = await waitFor(() => {
      const s = card.querySelector<HTMLElement>("[data-strip]");
      expect(s).not.toBeNull();
      return s!;
    });
    expect(loads).toEqual([src]);
    expect(strip).toHaveAttribute("title", "Wave");
    expect(strip.style.backgroundImage).toContain(src);
    expect(strip.style.aspectRatio).toBe("1 / 1");
    await userEvent.unhover(card.firstElementChild!);
    expect(card.querySelector("[data-strip]")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("shows a video as itself: a frame from its start on the card, and a player in the viewer, linked when comparing", async () => {
    const src = "/api/projects/shelf/assets/a_0000000v/v/2";
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: [apiAsset("a_0000000v", "renders/turntable.mp4", { thumb: null, versions: 2 })] } });
    const card = (await screen.findByText("turntable.mp4")).closest("li")!;
    const video = card.querySelector("video[data-card-video]")!;
    expect(video).toHaveAttribute("src", `${src}#t=0.5`);
    expect(video).toHaveProperty("muted", true);
    expect(within(card).getByText("loading…")).toBeInTheDocument();
  });

  it("opens a video in a player, with its size and length, and no model tools", async () => {
    renderApp("/view/shelf?asset=a_0000000v", { projects: [project("shelf")], assets: { shelf: [apiAsset("a_0000000v", "renders/turntable.webm", { thumb: null })] } });
    const video = await screen.findByLabelText("v1");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute("src", "/api/projects/shelf/assets/a_0000000v/v/1");
    expect(video).toHaveAttribute("controls");
    expect(screen.getByText("Video")).toBeInTheDocument();
    expect(screen.getByText("Length")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Frame the model" })).toBeNull();
    expect(screen.getByText("side by side, played together")).toBeInTheDocument();
  });

  it("opens an image as itself, 2D, with its size and format, and no model tools", async () => {
    renderApp("/view/shelf?asset=a_00000009", { projects: [project("shelf")], assets: { shelf: [
      apiAsset("a_00000009", "textures/wood.png", { thumb: "/api/projects/shelf/assets/a_00000009/v/1" }),
    ] } });
    const img = await screen.findByRole("img", { name: "v1" });
    expect(img).toHaveAttribute("src", "/api/projects/shelf/assets/a_00000009/v/1");
    expect(screen.getByText("Image")).toBeInTheDocument();
    expect(screen.getByText(".png")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Frame the model" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Measure" })).toBeNull();
    expect(screen.queryByText("Render a sheet")).toBeNull();
  });

  it("a model's page exports it, renders its sheet and makes a scene from it, on the CLI's routes (dev:mock)", async () => {
    const { router } = renderApp("/view/furniture-studio?file=models/chair.glb", { mock: true });
    const actions = await screen.findByRole("button", { name: /^Export…/ }, { timeout: 5000 });

    // Export…: the version on show, as USDZ by default; STL switches the up axis to Z
    await userEvent.click(actions);
    let dialog = await screen.findByRole("dialog", { name: "Export chair.glb v3" });
    await userEvent.click(within(dialog).getByRole("button", { name: "STL" }));
    expect(within(dialog).getByRole("button", { name: "Z" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(dialog).getByRole("button", { name: "Export" }));
    dialog = await screen.findByRole("dialog", { name: "Exported chair.glb v3" });
    expect(within(dialog).getByText("models/chair.stl")).toBeInTheDocument();
    expect(within(dialog).getByText(/^STL, Z up, 0\.79 × 0\.82 × 1\.53 m, /)).toBeInTheDocument();
    // added as an asset: a link to its page
    await userEvent.click(within(dialog).getByRole("button", { name: "Add as an asset" }));
    expect(await within(dialog).findByRole("link", { name: "Open v1" })).toHaveAttribute("href", expect.stringMatching(/^\/view\/furniture-studio\?asset=a_/));
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

    // the same file again: refused, then written over when asked
    await userEvent.click(screen.getByRole("button", { name: /^Export…/ }));
    dialog = await screen.findByRole("dialog", { name: "Export chair.glb v3" });
    await userEvent.click(within(dialog).getByRole("button", { name: "STL" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Export" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("models/chair.stl is there already.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Write over it" }));
    await screen.findByRole("dialog", { name: "Exported chair.glb v3" });
    await userEvent.click(screen.getByRole("button", { name: "Done" }));

    // Render a sheet: the picture, and where it is
    await userEvent.click(screen.getByRole("button", { name: /^Render a sheet/ }));
    dialog = await screen.findByRole("dialog", { name: "Sheet of chair.glb" });
    expect(await within(dialog).findByRole("img", { name: /^chair\.glb from the front, right, top/ })).toHaveAttribute("src", expect.stringMatching(/^\/api\/projects\/furniture-studio\/files\/\.geumul\/renders\/chair\.sheet\.png\?v=/));
    expect(within(dialog).getByRole("link", { name: "Download" })).toHaveAttribute("download", "chair.sheet.png");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Make a scene from it: named after the model, opened in the studio
    await userEvent.click(screen.getByRole("button", { name: /^Make a scene from it/ }));
    dialog = await screen.findByRole("dialog", { name: "Make a scene from chair.glb" });
    expect(within(dialog).getByRole("textbox")).toHaveValue("chair");
    await userEvent.click(within(dialog).getByRole("button", { name: "Make scene" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/studio/furniture-studio/chair"));
  }, 20_000);

  it("/library says how to add assets when a project has none", async () => {
    renderApp("/library", { projects: [project("shelf")] });
    expect(await screen.findByText("No assets yet")).toBeInTheDocument();
    expect(screen.getByText("geumul add ./models")).toBeInTheDocument();
  });

  it("a brand-new project says how to fill it (dev:mock's scratch)", async () => {
    renderApp("/p/scratch", { mock: true });
    expect(await screen.findByText("No assets in scratch yet")).toBeInTheDocument();
  });

  it("names the path it couldn't find, with a way home", async () => {
    renderApp("/that/path");
    expect(await screen.findByText("Nothing at /that/path")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Geumul (그물)" })).toBeInTheDocument();
    expect(screen.getByText("Geumul (그물): a net")).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByRole("link", { name: /home/i })).toHaveAttribute("href", "/");
  });
});

describe("the command palette", () => {
  const shelf = () => [
    apiAsset("a_00000009", "textures/wood.png", { versions: 2, tags: ["hero", "wood"], note: "darker grain", thumb: "/api/projects/shelf/assets/a_00000009/v/2" }),
    apiAsset("a_0000000v", "renders/turntable.webm", { thumb: null, tags: ["hero"] }),
    apiAsset("a_00000005", "rigs/arm.glb", { clips: [{ name: "Wave", duration: 2, channels: 6 }] }),
  ];
  const palette = () => screen.findByRole("dialog", { name: "Command palette" });

  it("opens on Ctrl+K, finds an asset by its path, opens it, and closes on Escape", async () => {
    renderApp("/library", { projects: [project("shelf")], assets: { shelf: shelf() } });
    await screen.findByText("wood.png");
    await userEvent.keyboard("{Control>}k{/Control}");
    const dialog = await palette();
    await userEvent.keyboard("renders/turn");
    expect(within(dialog).getByText("turntable.webm")).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    expect((await screen.findByLabelText("v1")).tagName).toBe("VIDEO");

    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await palette();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  it("jumps to the asset and version a pasted geumul: token names, from inside a whole message", async () => {
    renderApp("/", { projects: [project("shelf")], assets: { shelf: shelf() } });
    await userEvent.keyboard("{Control>}k{/Control}");
    const dialog = await palette();
    await userEvent.click(within(dialog).getByRole("combobox"));
    // either form: with its project, as the app now writes it
    await userEvent.paste("v1 is up, see geumul:shelf/00000009@v1 before the review");
    const jump = within(dialog).getByText("wood.png at v1");
    // shown, not merely mounted: cmdk hides a group none of whose rows match
    expect(jump.closest("[hidden]")).toBeNull();
    expect(within(dialog).queryByText("No matches.")).toBeNull();
    expect(within(dialog).getByText(/geumul:00000009@v1 · shelf · textures\/wood\.png/)).toBeInTheDocument();
    await userEvent.click(jump);
    expect(await screen.findByRole("img", { name: "v1" })).toHaveAttribute("src", "/api/projects/shelf/assets/a_00000009/v/1");
  });

  it("says when a token names nothing here", async () => {
    renderApp("/", { projects: [project("shelf")], assets: { shelf: shelf() } });
    await userEvent.keyboard("{Control>}k{/Control}");
    const dialog = await palette();
    await userEvent.click(within(dialog).getByRole("combobox"));
    await userEvent.paste("geumul:zzzzzzzz");
    expect(within(dialog).getByText("Nothing here is geumul:zzzzzzzz")).toBeInTheDocument();
  });

  it("filters the Library by a tag, and lists clips with what they belong to", async () => {
    renderApp("/", { projects: [project("shelf")], assets: { shelf: shelf() } });
    await userEvent.keyboard("{Control>}k{/Control}");
    let dialog = await palette();
    await userEvent.keyboard("wave");
    expect(within(dialog).getByText("clip · arm.glb · 2.0 s")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Control>}k{/Control}");
    dialog = await palette();
    await userEvent.keyboard("#wood");
    await userEvent.click(within(dialog).getByText("#wood"));
    expect(await screen.findByText("1 of 3")).toBeInTheDocument();
    expect(screen.getByText("wood.png")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop filtering by #wood" })).toBeInTheDocument();
  });

  it("puts the viewer's tools on a rail whose buttons do what their keys do, and show them", async () => {
    renderApp("/view/shelf?asset=a_00000001", { projects: [project("shelf")], assets: { shelf: [apiAsset("a_00000001", "models/chair.glb", { at: "2026-12-06T09:00:00Z" })] } });
    const rail = await screen.findByRole("toolbar", { name: "Viewer" });
    // each button shows its key
    const measure = within(rail).getByRole("button", { name: /^Measure/ });
    expect(measure).toHaveTextContent("M");
    expect(within(rail).getByRole("button", { name: "Frame the model" })).toHaveTextContent("F");
    // the button and its key run the same action: one turns measuring on, the other off
    await userEvent.click(measure);
    expect(measure).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("m");
    expect(measure).toHaveAttribute("aria-pressed", "false");
    // the look opens to the side: a shading, X-ray (as X does) and a background
    await userEvent.click(within(rail).getByRole("button", { name: "Look" }));
    await userEvent.click(within(rail).getByRole("menuitemcheckbox", { name: "Wireframe" }));
    expect(within(rail).getByRole("menuitemcheckbox", { name: "Wireframe" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(rail).getByRole("menuitemcheckbox", { name: /X-ray/ }));
    expect(within(rail).getByRole("menuitemcheckbox", { name: /X-ray/ })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(rail).getByRole("menuitemcheckbox", { name: "Dark" }));
    expect(within(rail).getByRole("menuitemcheckbox", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{Escape}");
    expect(within(rail).queryByRole("menuitemcheckbox", { name: "Wireframe" })).toBeNull();
    // and it folds to one button
    await userEvent.click(within(rail).getByRole("button", { name: "Hide the toolbar" }));
    expect(screen.queryByRole("toolbar", { name: "Viewer" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show the toolbar" }));
    expect(screen.getByRole("toolbar", { name: "Viewer" })).toBeInTheDocument();
  });

  it("offers the open asset's versions and its token while the viewer has it", async () => {
    renderApp("/view/shelf?asset=a_00000009", { projects: [project("shelf")], assets: { shelf: shelf() } });
    expect(await screen.findByRole("img", { name: "v2" })).toBeInTheDocument();
    await userEvent.keyboard("{Control>}k{/Control}");
    const dialog = await palette();
    expect(within(dialog).getByText("Copy geumul:shelf/00000009@20000000")).toBeInTheDocument();
    await userEvent.keyboard("version v1");
    await userEvent.click(within(dialog).getByText("v1"));
    expect(await screen.findByRole("img", { name: "v1" })).toBeInTheDocument();
  });
});

