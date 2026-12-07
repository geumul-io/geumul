// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/keymap.test.ts and keymap-overrides.test.ts.
// Changed for geumul: geumul's table, its scopes, held and planned keys.

import { afterEach, describe, expect, it } from "vitest";
import {
  applyOverrides,
  bindingsInScope,
  canSwap,
  chordFor,
  chordKey,
  conflictsFor,
  eventToChord,
  findConflicts,
  formatChord,
  heldBinding,
  isOverridden,
  KEYMAP,
  keymapFor,
  keysOf,
  matchBinding,
  paletteBindings,
  setCameraStyle,
  setKeyOverrides,
  type Binding,
} from "@/lib/keymap";

function chord(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return { code: "", ...init } as KeyboardEvent;
}

afterEach(() => {
  setKeyOverrides({});
  setCameraStyle("gaming");
});

describe("keymap", () => {
  it("declares no conflicting bindings, the planned ones included, in either camera style", () => {
    expect(findConflicts()).toEqual([]);
    expect(findConflicts(keymapFor("3d"))).toEqual([]);
  });

  it("catches a duplicate chord, a reused id, and a held key against a pressed one", () => {
    const dupe: Binding[] = [
      { id: "a", keys: ["alt+c"], label: "a", group: "g", scope: "global" },
      { id: "b", keys: ["alt+c"], label: "b", group: "g", scope: "viewer" },
    ];
    expect(findConflicts(dupe)).toHaveLength(1);
    const reused: Binding[] = [
      { id: "a", keys: ["x"], label: "a", group: "g", scope: "viewer" },
      { id: "a", keys: ["y"], label: "a", group: "g", scope: "viewer" },
    ];
    expect(findConflicts(reused)).toContain('duplicate action id "a"');
    // a held W is the physical key: Shift+W can't be anything else
    const held: Binding[] = [
      { id: "a", keys: ["w"], label: "a", group: "g", scope: "viewer", hold: true },
      { id: "b", keys: ["W"], label: "b", group: "g", scope: ["viewer", "studio"] },
    ];
    expect(findConflicts(held)).toHaveLength(1);
  });

  it("holds the approved set: WASD move level, Gaming's Q/E turn and Space/C rise, T R Y are the studio's tools", () => {
    expect(heldBinding("w", ["global", "viewer"])?.id).toBe("camera.move");
    expect(heldBinding("d", ["global", "studio"])?.id).toBe("camera.move");
    expect(keysOf("camera.turn")).toEqual(["q", "e"]);
    expect(keysOf("camera.rise")).toEqual(["c", "Space"]);
    expect(heldBinding("Space", ["global", "viewer"])?.id).toBe("camera.rise");
    expect(matchBinding("k", ["global", "viewer"])?.id).toBe("anim.play");
    expect(matchBinding("v", ["global", "viewer"])?.id).toBe("version.compare");
    expect(heldBinding("PageUp", ["global", "studio"])).toBeUndefined();
    expect(heldBinding("Shift", ["global", "viewer"])?.id).toBe("camera.faster");
    expect(matchBinding("f", ["global", "viewer"])?.id).toBe("camera.frame");
    expect(matchBinding("Home", ["global", "studio"])?.id).toBe("camera.frameAll");
    expect(matchBinding("shift+3", ["global", "viewer"])?.id).toBe("camera.viewOpposite");
    expect(matchBinding("5", ["global", "studio"])?.id).toBe("camera.ortho");
    expect(matchBinding("0", ["global", "studio"])?.id).toBe("camera.scene");
    expect(matchBinding("Space", ["global", "library"])?.id).toBe("library.quicklook");
    expect(chordFor("tool.move")).toBe("t");
    expect(chordFor("tool.rotate")).toBe("r");
    expect(chordFor("tool.scale")).toBe("y");
  });

  it("3D: Q/E go down and up, the mouse turns, Space plays; a changed key outlasts the switch", () => {
    setKeyOverrides({ "camera.frame": ["n"] });
    setCameraStyle("3d");
    expect(keysOf("camera.rise")).toEqual(["q", "e"]);
    expect(keysOf("camera.turn")).toEqual([]);
    expect(heldBinding("q", ["global", "studio"])?.id).toBe("camera.rise");
    expect(matchBinding("Space", ["global", "viewer"])?.id).toBe("anim.play");
    expect(matchBinding("k", ["global", "viewer"])).toBeUndefined();
    expect(matchBinding("n", ["global", "viewer"])?.id).toBe("camera.frame");
    setCameraStyle("gaming");
    expect(heldBinding("q", ["global", "studio"])?.id).toBe("camera.turn");
  });

  it("lists double-click focus beside F, as a mouse gesture no key can fire or take", () => {
    const camera = bindingsInScope(["viewer"]).filter((b) => b.group === "Camera").map((b) => b.id);
    expect(camera.indexOf("camera.focus")).toBe(camera.indexOf("camera.frame") + 1);
    expect(formatChord("dblclick", true)).toBe("Double-click");
    expect(matchBinding("dblclick", ["global", "viewer", "studio"])).toBeUndefined();
    expect(paletteBindings(["global", "viewer"]).map((b) => b.id)).not.toContain("camera.focus");
    expect(applyOverrides(KEYMAP, { "camera.focus": ["v"] }).find((b) => b.id === "camera.focus")?.keys).toEqual(["dblclick"]);
  });

  it("leaves the camera alone outside the 3D views", () => {
    expect(heldBinding("w", ["global"])).toBeUndefined();
    expect(matchBinding("f", ["global"])).toBeUndefined();
    expect(matchBinding("alt+b", ["global"])?.id).toBe("rail.toggle");
  });

  it("gives ← → to the preview window's assets, and to the motion studio's frames", () => {
    expect(matchBinding("ArrowRight", ["global", "preview"])?.id).toBe("preview.next");
    expect(matchBinding("ArrowRight", ["global", "studio"])?.id).toBe("anim.stepForward");
    expect(matchBinding("ArrowRight", ["global", "viewer"])).toBeUndefined();
  });

  it("reserves a planned key, but never fires it or lists it", () => {
    // None is planned now (T/R/Y were, until the handles came): the rule still holds for the next.
    expect(KEYMAP.filter((b) => b.planned)).toEqual([]);
    expect(matchBinding("x", ["global", "viewer"])?.id).toBe("look.xray");
    expect(matchBinding("b", ["global", "studio"])?.id).toBe("look.background");
    expect(matchBinding("t", ["global", "studio"])?.id).toBe("tool.move");
    expect(matchBinding("t", ["global", "viewer"])).toBeUndefined();
    expect(bindingsInScope(["global", "viewer", "studio", "preview"]).some((b) => b.planned)).toBe(false);
  });

  it("keeps held keys and the digit run out of the palette", () => {
    const ids = paletteBindings(["global", "viewer"]).map((b) => b.id);
    expect(ids).toContain("camera.frame");
    expect(ids).not.toContain("camera.move");
    expect(ids).not.toContain("projects.digit");
  });

  it("keeps the app's keys clear of the browser's own chords", () => {
    const reserved = ["c", "l", "n", "p", "s", "t", "w", "r"].map((k) => `mod+${k}`);
    expect(KEYMAP.flatMap((b) => b.keys).filter((c) => reserved.includes(c))).toEqual([]);
  });

  it("renders modifiers per platform", () => {
    expect(formatChord("alt+b", true)).toBe("⌥+B");
    expect(formatChord("alt+b", false)).toBe("Alt+B");
    expect(formatChord("mod+k", true)).toBe("⌘+K");
    expect(formatChord("mod+Slash", false)).toBe("Ctrl+/");
    expect(formatChord("shift+1", true)).toBe("⇧+1");
    expect(formatChord("Escape", false)).toBe("Esc");
    expect(formatChord("alt+BracketRight", true)).toBe("⌥+]");
    expect(chordKey("Space")).toBe("Space");
  });

  it("gives every entry keys, a label and a group", () => {
    for (const b of KEYMAP) {
      expect(b.keys.length).toBeGreaterThan(0);
      expect(b.label).not.toBe("");
      expect(b.group).not.toBe("");
    }
  });
});

describe("eventToChord", () => {
  it("reads a modified chord off the physical key", () => {
    expect(eventToChord(chord({ key: "∫", code: "KeyB", altKey: true }), true)).toBe("alt+b");
    expect(eventToChord(chord({ key: "1", code: "Digit1", altKey: true }), false)).toBe("alt+1");
    expect(eventToChord(chord({ key: "/", code: "Slash", ctrlKey: true }), false)).toBe("mod+Slash");
    // with ⌘/Ctrl, Shift is part of the chord: redo isn't undo
    expect(eventToChord(chord({ key: "z", code: "KeyZ", metaKey: true, shiftKey: true }), true)).toBe("mod+shift+z");
    expect(eventToChord(chord({ key: "z", code: "KeyZ", metaKey: true }), true)).toBe("mod+z");
  });

  it("reads Shift with a digit as the digit, whatever the layout types", () => {
    expect(eventToChord(chord({ key: "!", code: "Digit1", shiftKey: true }), false)).toBe("shift+1");
    expect(eventToChord(chord({ key: "&", code: "Digit1", shiftKey: true }), false)).toBe("shift+1");
  });

  it("reads an unmodified chord off the character", () => {
    expect(eventToChord(chord({ key: "]", code: "BracketRight" }), false)).toBe("]");
    expect(eventToChord(chord({ key: " ", code: "Space" }), false)).toBe("Space");
    expect(eventToChord(chord({ key: "?", code: "Slash", shiftKey: true }), false)).toBe("?");
  });

  it("inerts the other platform's command modifier", () => {
    expect(eventToChord(chord({ key: "k", code: "KeyK", metaKey: true }), true)).toBe("mod+k");
    expect(eventToChord(chord({ key: "f", code: "KeyF", ctrlKey: true }), true)).toBe("foreign+f");
  });
});

describe("overrides", () => {
  it("fires an action on its new key and not its old one, and lists the new one", () => {
    setKeyOverrides({ "camera.frame": ["v"] });
    expect(matchBinding("v", ["global", "viewer"])?.id).toBe("camera.frame");
    expect(matchBinding("f", ["global", "viewer"])).toBeUndefined();
    expect(bindingsInScope(["viewer"]).find((b) => b.id === "camera.frame")?.keys).toEqual(["v"]);
    expect(isOverridden("camera.frame")).toBe(true);
  });

  it("ignores an override for a fixed action, an empty one, or WASD short of a key", () => {
    const table = applyOverrides(KEYMAP, { "camera.view": ["7"], "camera.frame": [], "camera.move": ["i", "j", "k"] });
    expect(table.find((b) => b.id === "camera.view")?.keys).toEqual(["1", "2", "3", "4"]);
    expect(table.find((b) => b.id === "camera.frame")?.keys).toEqual(["f"]);
    expect(table.find((b) => b.id === "camera.move")?.keys).toEqual(["w", "a", "s", "d"]);
  });

  it("names what a new key would collide with, where both are live", () => {
    expect(conflictsFor("camera.frame", ["g"]).map((b) => b.id)).toEqual(["look.grid"]);
    // the preview's ← doesn't meet the viewer's F
    expect(conflictsFor("camera.frame", ["ArrowLeft"]).map((b) => b.id)).toEqual(["anim.stepBack"]);
    expect(conflictsFor("camera.frame", ["w"]).map((b) => b.id)).toEqual(["camera.move"]);
  });

  it("won't swap onto a fixed action's key", () => {
    expect(canSwap(conflictsFor("camera.frame", ["1"]))).toBe(false);
    expect(canSwap(conflictsFor("camera.frame", ["g"]))).toBe(true);
  });
});
