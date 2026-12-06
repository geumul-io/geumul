// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/keymap-provider.test.tsx. Changed for
// geumul: geumul's actions and scopes; held keys; the preview dialog's scope;
// the overrides from localStorage.

import { useEffect, useState } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeymapProvider, OVERRIDES_KEY, useHeldKeys, useKeyAction, useKeyReveal, useKeyScope } from "@/components/keymap-provider";
import { setKeyOverrides, type KeyScope } from "@/lib/keymap";

afterEach(() => {
  localStorage.removeItem(OVERRIDES_KEY);
  setKeyOverrides({});
});

function Viewer({ on, scope = "viewer" }: { on: (id: string) => void; scope?: KeyScope }) {
  useKeyScope(scope);
  useKeyAction("camera.frame", () => on("frame"));
  useKeyAction("version.next", () => on("next"));
  return null;
}

function Field() {
  const [value, setValue] = useState("");
  return <input aria-label="Search" value={value} onChange={(e) => setValue(e.target.value)} />;
}

describe("<KeymapProvider />", () => {
  it("fires a viewer key in the viewer, and leaves it alone elsewhere", async () => {
    const on = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<KeymapProvider><Viewer on={on} /></KeymapProvider>);
    await user.keyboard("f");
    await user.keyboard("]");
    expect(on.mock.calls).toEqual([["frame"], ["next"]]);
    rerender(<KeymapProvider><Viewer on={on} scope="preview" /></KeymapProvider>);
    await user.keyboard("]");
    expect(on).toHaveBeenCalledTimes(2);
  });

  it("never fires while a field has focus, and Esc leaves the field", async () => {
    const on = vi.fn();
    const user = userEvent.setup();
    render(<KeymapProvider><Viewer on={on} /><Field /></KeymapProvider>);
    await user.click(screen.getByLabelText("Search"));
    await user.keyboard("f]");
    expect(on).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Search")).toHaveValue("f]");
    await user.keyboard("{Escape}");
    expect(screen.getByLabelText("Search")).not.toHaveFocus();
    await user.keyboard("f");
    expect(on).toHaveBeenCalledWith("frame");
  });

  it("hands a key back to the browser when nothing handles it", () => {
    function Off() {
      useKeyScope("viewer");
      useKeyAction("camera.frame", () => {}, { enabled: false });
      return null;
    }
    render(<KeymapProvider><Off /></KeymapProvider>);
    const e = new KeyboardEvent("keydown", { key: "f", code: "KeyF", bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it("holds WASD while down, Shift with them, and lets go on keyup, on blur and on typing", async () => {
    const probe: { held: (id: string) => readonly string[] } = { held: () => [] };
    const held = (id: string) => probe.held(id);
    function Fly() {
      useKeyScope("viewer");
      useKeyAction("camera.move", () => {});
      useKeyAction("camera.faster", () => {});
      const read = useHeldKeys();
      useEffect(() => {
        probe.held = read;
      }, [read]);
      return <Field />;
    }
    const user = userEvent.setup();
    render(<KeymapProvider><Fly /></KeymapProvider>);
    await user.keyboard("{w>}{d>}");
    expect([...held("camera.move")].sort()).toEqual(["d", "w"]);
    await user.keyboard("{Shift>}");
    expect(held("camera.faster")).toEqual(["Shift"]);
    // W let go with Shift down reports "W": still the W
    await user.keyboard("{/w}");
    expect(held("camera.move")).toEqual(["d"]);
    await user.keyboard("{/Shift}");
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(held("camera.move")).toEqual([]);
    await user.keyboard("{/d}{a>}");
    expect(held("camera.move")).toEqual(["a"]);
    await user.click(screen.getByLabelText("Search"));
    expect(held("camera.move")).toEqual([]);
  });

  it("stays inert behind a dialog, but serves one that declares a key scope", async () => {
    const on = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<KeymapProvider><Viewer on={on} /><div role="dialog" aria-label="Rename" /></KeymapProvider>);
    await user.keyboard("f");
    expect(on).not.toHaveBeenCalled();
    rerender(<KeymapProvider><Viewer on={on} /><div role="dialog" aria-label="Preview" data-key-scope="preview" /></KeymapProvider>);
    await user.keyboard("f");
    expect(on).toHaveBeenCalledWith("frame");
  });

  it("reveals the ⌥ badges while ⌥ is held", async () => {
    function Badge() {
      return <span data-testid="badge">{useKeyReveal() ? "B" : ""}</span>;
    }
    const user = userEvent.setup();
    render(<KeymapProvider><Badge /></KeymapProvider>);
    await user.keyboard("{Alt>}");
    expect(screen.getByTestId("badge")).toHaveTextContent("B");
    await user.keyboard("{/Alt}");
    expect(screen.getByTestId("badge")).toHaveTextContent("");
  });

  it("opens the cheatsheet on ? with the keys answered here, none planned and none idle", async () => {
    function Fly() {
      useKeyAction("camera.move", () => {});
      return null;
    }
    const user = userEvent.setup();
    render(<KeymapProvider><Viewer on={() => {}} /><Fly /></KeymapProvider>);
    await user.keyboard("?");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(sheet).toHaveTextContent("Frame the selection, or the model");
    expect(sheet).toHaveTextContent("Move where you look: forward, left, back, right");
    expect(sheet).not.toHaveTextContent("Move tool");
    expect(sheet).not.toHaveTextContent("Next asset");
    // a viewer key nothing here answers
    expect(sheet).not.toHaveTextContent("Measure");
  });

  it("takes the person's own keys from localStorage", async () => {
    localStorage.setItem(OVERRIDES_KEY, JSON.stringify({ "camera.frame": ["v"] }));
    const on = vi.fn();
    const user = userEvent.setup();
    render(<KeymapProvider><Viewer on={on} /></KeymapProvider>);
    await user.keyboard("f");
    expect(on).not.toHaveBeenCalled();
    await user.keyboard("v");
    expect(on).toHaveBeenCalledWith("frame");
  });

  it("refuses to register outside a provider, rather than silently doing nothing", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Viewer on={() => {}} />)).toThrow(/KeymapProvider/);
    vi.mocked(console.error).mockRestore();
  });
});
