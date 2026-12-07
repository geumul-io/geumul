import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { KeymapProvider, useKeyScope } from "@/components/keymap-provider";
import type { LightingRaw } from "@/scene/light-rig";
import { bearingOf, directionOf, LightingFlyout, SAVE_AFTER_MS, setIn, useLightingEdits } from "@/viewer/lighting-panel";
import { Rail } from "@/viewer/viewer-rail";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a directional light's direction, as the dial has it", () => {
  it("is where it comes from: a bearing seen from above and a height, and back again", () => {
    // the default key light travels down, back and left: it comes from the front right, above
    expect(bearingOf([-0.5, -1, -0.6])).toEqual({ bearing: 40, up: 52 });
    expect(bearingOf([0, -1, 0]).up).toBe(90);
    for (const [b, up] of [[0, 30], [90, 45], [225, 10], [315, 80]]) expect(bearingOf(directionOf(b, up))).toEqual({ bearing: b, up });
  });
});

describe("setIn", () => {
  it("sets one value in a copy, making what's missing on the way", () => {
    const raw: LightingRaw = { lights: { key: { type: "directional", intensity: 2 } } };
    const out = setIn(raw, ["environment", "rotate"], 90);
    expect(out).toEqual({ lights: { key: { type: "directional", intensity: 2 } }, environment: { rotate: 90 } });
    expect(raw).not.toHaveProperty("environment");
  });
});

function Viewer({ saved, environments = [] }: { saved?: LightingRaw; environments?: string[] }) {
  const lighting = useLightingEdits("furniture-studio", "a_lamp0000", saved);
  return (
    <KeymapProvider>
      <InViewer>
        <Rail label="Viewer" rig={() => null} frame="Frame the model" look={{ xray: false, backdrop: "theme" }} afterLook={<LightingFlyout {...lighting} environments={environments} />} />
      </InViewer>
    </KeymapProvider>
  );
}

function InViewer({ children }: { children: ReactNode }) {
  useKeyScope("viewer");
  return children;
}

describe("the rail's Lighting", () => {
  let posted: unknown[];
  beforeEach(() => {
    vi.useFakeTimers();
    posted = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { lighting: unknown };
      posted.push(body);
      return new Response(JSON.stringify({ asset: "a_lamp0000", lighting: body.lighting, fingerprint: body.lighting ? "0123456789ab" : null }));
    }));
  });

  it("shows the default, saves a change after a pause as the model's own, and resets it", async () => {
    render(<Viewer environments={["hdri/shed.exr"]} />);
    const button = screen.getByRole("button", { name: "Lighting" });
    expect(button.querySelector("[data-mark]")).toBeNull();
    fireEvent.click(button);
    const panel = screen.getByRole("menu");
    expect(panel).toHaveTextContent("LightingDefault");
    expect(within(panel).queryByRole("button", { name: /Reset to default/ })).toBeNull();
    expect(within(panel).getByRole("combobox", { name: "Environment" })).toHaveValue("studio");
    expect([...within(panel).getAllByRole("option")].map((o) => o.textContent)).toEqual(["Studio", "Overcast", "Sunset", "Warehouse", "None", "hdri/shed.exr"]);
    expect(within(panel).getByRole("group", { name: "Lights" })).toHaveTextContent("keydirectional1.6rimdirectional1");
    expect(panel).toHaveTextContent("Changes save to this model");

    // typed into Exposure's box: shown at once, saved after the pause
    const exposure = within(panel).getByRole("textbox", { name: "Exposure: number" });
    fireEvent.change(exposure, { target: { value: "0.5" } });
    fireEvent.keyDown(exposure, { key: "Enter" });
    expect(screen.getByRole("menu")).toHaveTextContent("This model's own");
    expect(posted).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ asset: "a_lamp0000", lighting: { look: { toneMapping: "pbr-neutral", exposure: 0.5 } } });
    expect(screen.getByRole("menu")).toHaveTextContent("Saved to this model a moment ago");
    expect(screen.getByRole("button", { name: "Lighting: this model's own" }).querySelector("[data-mark]")).not.toBeNull();

    // the key light, opened: its shadow, from the row and from inside
    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("button", { name: /^key/, expanded: false }));
    expect(within(menu).getByRole("slider", { name: "Direction" })).toHaveAttribute("aria-valuetext", "from 40°, 52° up");
    fireEvent.click(within(menu).getByRole("button", { name: "rim: casts a shadow" }));
    fireEvent.keyDown(within(menu).getByRole("slider", { name: "Direction" }), { key: "ArrowRight" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    });
    expect(posted).toHaveLength(2);
    const second = posted[1] as { lighting: { lights: Record<string, { shadow?: boolean; direction: number[] }> } };
    expect(second.lighting.lights.rim.shadow).toBe(true);
    expect(bearingOf(second.lighting.lights.key.direction as [number, number, number]).bearing).toBe(45);

    // Reset to default: saved at once
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: /Reset to default/ }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(posted[2]).toEqual({ asset: "a_lamp0000", lighting: null });
    expect(screen.getByRole("menu")).toHaveTextContent("LightingDefault");
  });

  it("shows a change made elsewhere once the server has it, over what was changed here", async () => {
    const theirs: LightingRaw = { lights: {}, environment: { hdri: "sunset", intensity: 1.2, rotate: 0 } };
    const { rerender } = render(<Viewer />);
    fireEvent.click(screen.getByRole("button", { name: "Lighting" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Environment" }), { target: { value: "warehouse" } });
    expect(screen.getByRole("combobox", { name: "Environment" })).toHaveValue("warehouse");
    rerender(<Viewer saved={theirs} />);
    expect(screen.getByRole("combobox", { name: "Environment" })).toHaveValue("sunset");
    expect(screen.getByRole("group", { name: "Lights" })).toHaveTextContent("No lights yet");
  });

  it("says when it couldn't save", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "lights.key.intensity: must be at least 0" }), { status: 422 })));
    render(<Viewer />);
    fireEvent.click(screen.getByRole("button", { name: "Lighting" }));
    const box = screen.getByRole("textbox", { name: "Exposure: number" });
    fireEvent.change(box, { target: { value: "1" } });
    fireEvent.blur(box);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    });
    expect(screen.getByRole("menu")).toHaveTextContent("Couldn't save: lights.key.intensity: must be at least 0");
  });
});
