// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/commands.test.ts (mycelium-io/mycelium
// 3b7a7013). Changed for geumul: its groups in place of rooms and panes, the
// per-group cap at rest, and the cut a query makes to a big group.

import { describe, expect, it } from "vitest";
import {
  paletteFilter,
  paletteSections,
  pushRecent,
  recencyBonus,
  RECENT_HEADING,
  RECENT_LIMIT,
  RECENT_SHOWN,
  MATCHES_KEPT,
  SHOWN_AT_REST,
  type PaletteCommand,
} from "@/lib/commands";

const command = (id: string, title: string, group: string): PaletteCommand => ({
  id,
  title,
  group,
  run: () => {},
});

const COMMANDS = [
  command("go:library", "Library", "Go to"),
  command("go:history", "History", "Go to"),
  command("theme:dark", "Theme: Dark", "Preferences"),
  command("theme:light", "Theme: Light", "Preferences"),
];

describe("recent commands", () => {
  it("moves a re-run command to the front rather than repeating it", () => {
    const recent = pushRecent(pushRecent(["a", "b"], "c"), "b");
    expect(recent).toEqual(["b", "c", "a"]);
  });

  it("keeps the list bounded", () => {
    const recent = Array.from({ length: RECENT_LIMIT + 10 }, (_, i) => `c${i}`).reduce(
      (acc, id) => pushRecent(acc, id),
      [] as string[],
    );
    expect(recent).toHaveLength(RECENT_LIMIT);
  });

  it("is worth more the more recently it ran, and nothing at all if it never did", () => {
    const recent = ["first", "second", "third"];
    expect(recencyBonus(recent, "first")).toBeGreaterThan(recencyBonus(recent, "third"));
    expect(recencyBonus(recent, "third")).toBeGreaterThan(0);
    expect(recencyBonus(recent, "never")).toBe(0);
  });
});

describe("paletteFilter", () => {
  it("breaks a tie between equal matches toward the one used more recently", () => {
    const filter = paletteFilter(["room:ops"]);
    expect(filter("room:ops", "room", [])).toBeGreaterThan(filter("room:pricing", "room", []));
  });

  it("leaves a command the query rules out hidden, however recently it ran", () => {
    const filter = paletteFilter(["room:ops"]);
    expect(filter("room:ops", "zzzzz", [])).toBe(0);
  });

  it("does not let recency outrank a decisively better match", () => {
    const filter = paletteFilter(["pane.network"]);
    expect(filter("room:pricing", "pricing", ["pricing-model"])).toBeGreaterThan(
      filter("pane.network", "pricing", ["Network"]),
    );
  });
});

describe("paletteSections", () => {
  it("opens on the pages and assets, whichever component registered first", () => {
    const offered = [
      command("theme:dark", "Theme: Dark", "Preferences"),
      command("tag:hero", "#hero", "Tags"),
      command("asset:p/a_1", "chair.glb", "Assets"),
      command("go:home", "Home", "Go to"),
      command("x", "Something else", "Elsewhere"),
    ];
    expect(paletteSections(offered, [], "").map(s => s.heading)).toEqual(["Go to", "Assets", "Tags", "Preferences", "Elsewhere"]);
  });

  it("groups the commands, in the order they were offered", () => {
    expect(paletteSections(COMMANDS, [], "")).toEqual([
      { heading: "Go to", commands: [COMMANDS[0], COMMANDS[1]] },
      { heading: "Preferences", commands: [COMMANDS[2], COMMANDS[3]] },
    ]);
  });

  it("leads with what was run recently, and doesn't repeat it below", () => {
    const sections = paletteSections(COMMANDS, ["theme:dark", "go:history"], "");
    expect(sections[0]).toEqual({ heading: RECENT_HEADING, commands: [COMMANDS[2], COMMANDS[1]] });
    expect(sections.flatMap(s => s.commands).filter(c => c.id === "theme:dark")).toHaveLength(1);
    expect(sections[1]).toEqual({ heading: "Go to", commands: [COMMANDS[0]] });
  });

  it("shows only the last few recents", () => {
    const many = Array.from({ length: RECENT_SHOWN + 3 }, (_, i) => command(`c${i}`, `c${i}`, "Go to"));
    const sections = paletteSections(many, many.map(c => c.id), "");
    expect(sections[0].commands).toHaveLength(RECENT_SHOWN);
  });

  it("ignores a recent command that isn't available here", () => {
    const sections = paletteSections(COMMANDS, ["viewer:frame"], "");
    expect(sections.map(s => s.heading)).toEqual(["Go to", "Preferences"]);
  });

  it("drops the recent section once there's a query, so scoring owns the order", () => {
    const sections = paletteSections(COMMANDS, ["theme:dark"], "th");
    expect(sections.map(s => s.heading)).toEqual(["Go to", "Preferences"]);
  });

  it("caps the big groups at rest to their head, the newest, and leaves the rest whole", () => {
    const assets = Array.from({ length: SHOWN_AT_REST.Assets + 4 }, (_, i) => command(`asset:p/a_${i}`, `model-${i}.glb`, "Assets"));
    const [go, section] = paletteSections([...COMMANDS.slice(0, 2), ...assets], [], "");
    expect(go.commands).toHaveLength(2);
    expect(section.commands).toEqual(assets.slice(0, SHOWN_AT_REST.Assets));
  });

  it("with a query, keeps a big group's best matches only, best first, so thousands never mount", () => {
    const assets = Array.from({ length: 2400 }, (_, i) => command(`asset:p/a_${i}`, `model-${i}.glb`, "Assets"));
    const chair = command("asset:p/a_chair", "chair.glb", "Assets");
    const [section] = paletteSections([...assets, chair], [], "chair");
    expect(section.commands[0]).toBe(chair);
    const [wide] = paletteSections(assets, [], "model");
    expect(wide.commands).toHaveLength(MATCHES_KEPT.Assets);
  });
});
