import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { CAMERA_STYLE_KEY, KeymapProvider, OVERRIDES_KEY } from "@/components/keymap-provider";
import { keysOf, setCameraStyle, setKeyOverrides } from "@/lib/keymap";
import { SettingsScreen } from "@/routes/settings";

function settings(path = "/settings/keys") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <KeymapProvider>
        <Routes>
          <Route path="/settings/:page" element={<SettingsScreen />} />
        </Routes>
      </KeymapProvider>
    </MemoryRouter>,
  );
}

const row = (id: string) => document.getElementById(`keys.${id}`)!;

afterEach(() => {
  cleanup();
  localStorage.clear();
  setKeyOverrides({});
  setCameraStyle("gaming");
});

describe("Settings: Keys", () => {
  it("starts in Gaming, and 3D changes the keys listed and those in force, kept in this browser", () => {
    settings();
    const style = screen.getByRole("combobox", { name: "Camera style" }) as HTMLSelectElement;
    expect(style.value).toBe("gaming");
    expect(row("camera.turn")).toHaveTextContent("Turn left / right");
    expect(row("camera.rise")).toHaveTextContent(/C\s*Space/);
    expect(row("anim.play")).toHaveTextContent("K");
    expect(row("version.compare")).toHaveTextContent("V");

    fireEvent.change(style, { target: { value: "3d" } });
    expect(localStorage.getItem(CAMERA_STYLE_KEY)).toBe("3d");
    expect(keysOf("camera.rise")).toEqual(["q", "e"]);
    expect(document.getElementById("keys.camera.turn")).toBeNull();
    expect(row("camera.rise")).toHaveTextContent(/Q\s*E/);
    expect(row("anim.play")).toHaveTextContent("Space");
    expect(row("camera.rise")).not.toHaveTextContent("Change");
  });

  it("opens in the style saved, at /settings too", () => {
    localStorage.setItem(CAMERA_STYLE_KEY, "3d");
    settings("/settings/nope");
    expect((screen.getByRole("combobox", { name: "Camera style" }) as HTMLSelectElement).value).toBe("3d");
  });

  it("records a new key, asks before taking one in use, and swaps", () => {
    settings();
    fireEvent.click(within(row("camera.frame")).getByRole("button", { name: "Change" }));
    expect(row("camera.frame")).toHaveTextContent("Press the new key");
    // N is free: taken at once, and saved
    fireEvent.keyDown(window, { key: "n", code: "KeyN" });
    expect(JSON.parse(localStorage.getItem(OVERRIDES_KEY)!)).toEqual({ "camera.frame": ["n"] });
    expect(screen.getByRole("link", { name: /Keys/ })).toHaveTextContent("1 changed");

    // G is the grid's: it asks, and Swap gives the grid N
    fireEvent.click(within(row("camera.frame")).getByRole("button", { name: "Change" }));
    fireEvent.keyDown(window, { key: "g", code: "KeyG" });
    const ask = screen.getByRole("alertdialog", { name: "Key already in use" });
    expect(ask).toHaveTextContent("Show / hide the grid");
    fireEvent.click(within(ask).getByRole("button", { name: "Swap them" }));
    expect(keysOf("camera.frame")).toEqual(["g"]);
    expect(keysOf("look.grid")).toEqual(["n"]);

    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    expect(keysOf("camera.frame")).toEqual(["f"]);
    expect(localStorage.getItem(OVERRIDES_KEY)).toBeNull();
  });
});
