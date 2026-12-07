import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { readScreenContext } from "@/lib/room-context";
import { readScene } from "@/scene/validate.ts";
import type { Scene } from "@/scene/types.ts";
import { renderApp, scenePush } from "@/test/render-app";
import { keyableOf, keyedEdit, newShotName, renamedShots, shotNameProblem, shotCamera, shownAt, trackLabel, viewKeyed, withKey } from "@/studio/shots";

afterEach(() => localStorage.clear());

const SHELF = `{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "cube": { "build": { "primitive": "box", "size": 20 }, "at": [0, 10, 0] }
  },
  "lights": { "key": { "type": "directional", "intensity": 3 } },
  "shots": {
    "push-in": {
      "duration": 4,
      "fps": 10,
      "markers": [{ "t": 2, "label": "lands" }],
      "tracks": {
        "camera.at": [{ "t": 0, "value": [0, 100, 400] }, { "t": 4, "value": [0, 50, 100] }],
        "camera.target": [{ "t": 0, "value": [0, 10, 0] }],
        "lights.key.intensity": [{ "t": 0, "value": 1 }, { "t": 4, "value": 5 }]
      }
    }
  }
}
`;
const scene = (text = SHELF): Scene => readScene(text).scene!;
const studio = (path = "/studio/shelf/logo?shot=push-in", text = SHELF) => renderApp(path, { scenes: { "shelf/logo": scenePush("shelf", "logo", text) } });
const dock = () => within(screen.getByRole("region", { name: "Shot" }));

describe("reading a shot", () => {
  it("plays the scene to a moment, and finds the shot's camera there (in metres)", () => {
    const s = scene();
    expect(shownAt(s, "push-in", 4).lights.key.intensity).toBe(5);
    expect(shownAt(s, "no-such", 4)).toBe(s);
    expect(shotCamera(shownAt(s, "push-in", 0))).toEqual({ position: [0, 1, 4], target: [0, 0.1, 0], fov: s.camera.fov });
    expect(shotCamera(scene(SHELF.replace(/"camera\.at"[^\n]+\n/, "")))).toBeNull();
  });

  it("names tracks, and what a selection can key", () => {
    expect(trackLabel("camera.at")).toEqual({ owner: "Camera", field: "at" });
    expect(trackLabel('objects["key light"].at')).toEqual({ owner: "key light", field: "at" });
    expect(keyableOf("objects.cube").map((f) => f.track)).toEqual(["objects.cube.at", "objects.cube.rotate", "objects.cube.scale", "objects.cube.visible", "objects.cube.material"]);
    expect(keyableOf("camera")).toEqual([]);
    expect(keyableOf(undefined)).toEqual([]);
  });

  it("puts a key in time order, replacing one at the same moment", () => {
    const keys = [{ t: 0, value: 1 }, { t: 2, value: 3 }];
    expect(withKey(keys, 1, 2)).toEqual([{ t: 0, value: 1 }, { t: 1, value: 2 }, { t: 2, value: 3 }]);
    expect(withKey(keys, 2, 9)).toEqual([{ t: 0, value: 1 }, { t: 2, value: 9 }]);
    expect(newShotName({})).toBe("shot-1");
    expect(newShotName({ "shot-1": scene().shots["push-in"] })).toBe("shot-2");
  });

  it("keys an edit to a field the shot keys, a part of a vector keying the whole field in the file's units", () => {
    const s = scene();
    const shot = s.shots["push-in"];
    const shown = shownAt(s, "push-in", 2);
    expect(keyedEdit(shot, shown, "cm", ["lights", "key", "intensity"], 7, 2)).toEqual({
      track: "lights.key.intensity",
      keys: [{ t: 0, value: 1 }, { t: 2, value: 7 }, { t: 4, value: 5 }],
    });
    const at = keyedEdit(shot, shown, "cm", ["camera", "at", 0], 30, 2)!;
    expect(at.track).toBe("camera.at");
    expect(at.keys[1].t).toBe(2);
    expect((at.keys[1].value as number[])[0]).toBe(30);
    // the rest of the vector, from the curve at 2 s, back in cm
    expect((at.keys[1].value as number[])[1]).toBeGreaterThan(50);
    expect((at.keys[1].value as number[])[1]).toBeLessThan(100);
    // a field the shot doesn't key is the scene's own
    expect(keyedEdit(shot, shown, "cm", ["objects", "cube", "at"], [0, 0, 0], 2)).toBeNull();
  });

  it("renames a shot in its place, and says why a name won't do", () => {
    expect(Object.keys(renamedShots({ a: 1, b: 2, c: 3 }, "b", "z"))).toEqual(["a", "z", "c"]);
    expect(shotNameProblem("dolly", { "push-in": 1 })).toBeUndefined();
    expect(shotNameProblem("push-in", { "push-in": 1 }, "push-in")).toBeUndefined();
    expect(shotNameProblem("push-in", { "push-in": 1 })).toBe("There's already a shot called push-in");
    expect(shotNameProblem("-x", {})).toMatch(/^Letters, digits/);
    expect(shotNameProblem("key", {})).toMatch(/own words/);
  });

  it("keys the view as camera.at, target and fov, lengths in the file's units", () => {
    const tracks = viewKeyed({ "camera.fov": [{ t: 0, value: 30 }] }, { position: [1, 2, 3], target: [0, 0.5, 0], fov: 35 }, "cm", 1.5);
    expect(tracks["camera.at"]).toEqual([{ t: 1.5, value: [100, 200, 300] }]);
    expect(tracks["camera.target"]).toEqual([{ t: 1.5, value: [0, 50, 0] }]);
    expect(tracks["camera.fov"]).toEqual([{ t: 0, value: 30 }, { t: 1.5, value: 35 }]);
  });
});

describe("the studio's shots", () => {
  it("lists the scene's shots and opens one from the path, its tracks and markers under the viewport", async () => {
    studio();
    const shots = within(await screen.findByRole("list", { name: "Shots" }));
    expect(shots.getByRole("button", { name: /push-in/ })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("lands")).toBeInTheDocument();
    expect(dock().getByText("at")).toBeInTheDocument();
    expect(dock().getByText("intensity")).toBeInTheDocument();
    expect(dock().getByLabelText("Playhead")).toHaveTextContent("0.00 s");
    // the shot's camera holds the view
    expect(screen.getByText(/Shot camera · push-in/)).toBeInTheDocument();
    // a message says which shot, and when in it
    expect(readScreenContext()?.shot).toEqual({ name: "push-in", time: 0 });
  });

  it("steps a frame at a time, and the rows show the values there", async () => {
    studio();
    await screen.findByRole("region", { name: "Shot" });
    await userEvent.keyboard("....."); // 5 frames at 10 fps
    expect(dock().getByLabelText("Playhead")).toHaveTextContent("0.50 s");
    expect(readScreenContext()?.shot).toEqual({ name: "push-in", time: 0.5 });
    await userEvent.click(dock().getByRole("button", { name: "To the end" }));
    expect(dock().getByLabelText("Playhead")).toHaveTextContent("4.00 s");
    expect(dock().getByText("5")).toBeInTheDocument();
  });

  it("deletes a key, and the track with its last key", async () => {
    const { server } = studio();
    await screen.findByRole("region", { name: "Shot" });
    await userEvent.pointer({ keys: "[MouseLeft]", target: dock().getByRole("button", { name: "key intensity key at 4 s" }) });
    await userEvent.click(dock().getByRole("button", { name: "Delete key" }));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: 'shots.push-in.tracks["lights.key.intensity"]', value: [{ t: 0, value: 1 }] }] });
    await userEvent.pointer({ keys: "[MouseLeft]", target: dock().getByRole("button", { name: "Camera target key at 0 s" }) });
    await userEvent.keyboard("{Delete}");
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(server.writes[1].body).toEqual({ edits: [{ path: 'shots.push-in.tracks["camera.target"]', remove: true }] });
  });

  it("keys the selected object's field at the playhead, and writes the length", async () => {
    const { server } = studio();
    await screen.findByRole("region", { name: "Shot" });
    await userEvent.click(within(screen.getByRole("navigation", { name: "Scene contents" })).getByRole("button", { name: /^cube/ }));
    await userEvent.keyboard("..");
    await userEvent.click(dock().getByRole("button", { name: "Key" }));
    await userEvent.click(await screen.findByRole("button", { name: "at" }));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: "shots.push-in.tracks[\"objects.cube.at\"]", value: [{ t: 0.2, value: [0, 10, 0] }] }] });
    const length = dock().getByRole("textbox", { name: "Length, seconds" });
    await userEvent.clear(length);
    // clearing leaves it focused; a click would land on jsdom's idea of what's on top (a panel's handle)
    await userEvent.type(length, "6{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(server.writes[1].body).toEqual({ edits: [{ path: "shots.push-in.duration", value: 6 }] });
  });

  it("renames a shot in place, in one change that holds its place in the file, and refuses a name the file would", async () => {
    const { server, router } = studio();
    const shots = within(await screen.findByRole("list", { name: "Shots" }));
    await userEvent.dblClick(shots.getByRole("button", { name: /push-in/ }));
    const field = shots.getByRole("textbox", { name: "Rename push-in" });
    await userEvent.type(field, "rm{Enter}", { skipClick: true });
    expect(shots.getByRole("alert")).toHaveTextContent("one of geumul shot's own words");
    expect(server.writes).toHaveLength(0);
    await userEvent.clear(field);
    await userEvent.type(field, "dolly{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: "shots", value: { dolly: JSON.parse(SHELF).shots["push-in"] } }] });
    // the open shot follows its name
    await waitFor(() => expect(router.state.location.search).toBe("?shot=dolly"));
  });

  it("deletes a shot from its menu, closing it", async () => {
    const { server, router } = studio();
    const shots = within(await screen.findByRole("list", { name: "Shots" }));
    await userEvent.pointer({ keys: "[MouseRight]", target: shots.getByRole("button", { name: /push-in/ }) });
    await userEvent.click(await screen.findByRole("menuitem", { name: "Delete shot" }));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: "shots.push-in", remove: true }] });
    expect(router.state.location.search).toBe("");
  });

  it("adds, renames and deletes markers, each the whole list in time order", async () => {
    const { server } = studio();
    await screen.findByRole("region", { name: "Shot" });
    // a new one at the playhead
    await userEvent.keyboard("...");
    await userEvent.click(dock().getByRole("button", { name: "Marker" }));
    await userEvent.type(dock().getByRole("textbox", { name: "New marker at 0.3 s" }), "turn{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: "shots.push-in.markers", value: [{ t: 0.3, label: "turn" }, { t: 2, label: "lands" }] }] });
    // Marker where one is renames that one: one per moment
    await userEvent.click(dock().getByRole("button", { name: "Marker" }));
    expect(dock().getByRole("textbox", { name: "Rename the marker" })).toHaveValue("turn");
    await userEvent.keyboard("{Escape}");
    // renamed by double-click
    await userEvent.dblClick(dock().getByRole("button", { name: "Marker lands at 2 s" }));
    const field = dock().getByRole("textbox", { name: "Rename the marker" });
    await userEvent.clear(field);
    await userEvent.type(field, "touches down{Enter}", { skipClick: true });
    await waitFor(() => expect(server.writes).toHaveLength(2));
    // the page shows a write at once: the new marker is there
    expect(server.writes[1].body).toEqual({ edits: [{ path: "shots.push-in.markers", value: [{ t: 0.3, label: "turn" }, { t: 2, label: "touches down" }] }] });
    // deleted from its menu
    await userEvent.pointer({ keys: "[MouseRight]", target: await dock().findByRole("button", { name: "Marker touches down at 2 s" }) });
    await userEvent.click(await screen.findByRole("menuitem", { name: "Delete marker" }));
    await waitFor(() => expect(server.writes).toHaveLength(3));
    expect(server.writes[2].body).toEqual({ edits: [{ path: "shots.push-in.markers", value: [{ t: 0.3, label: "turn" }] }] });
  });

  it("starts a new shot and opens it; closing it brings the log back", async () => {
    const { server, router } = studio("/studio/shelf/logo");
    await userEvent.click(await screen.findByRole("button", { name: "New shot" }));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0].body).toEqual({ edits: [{ path: "shots.shot-1", value: { duration: 5, fps: 24, markers: [], tracks: {} } }] });
    await waitFor(() => expect(router.state.location.search).toBe("?shot=shot-1"));
    await act(() => router.navigate("/studio/shelf/logo?shot=push-in"));
    await userEvent.click(await screen.findByRole("button", { name: "Close the shot" }));
    expect(router.state.location.search).toBe("");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Shot" })).toBeNull());
    expect(screen.getByRole("region", { name: "Log" })).toBeInTheDocument();
  });
});
