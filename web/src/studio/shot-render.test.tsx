import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { KeymapProvider } from "@/components/keymap-provider";
import type { Scene, Shot } from "@/scene/types.ts";
import { ShotDock, type ShotClock, type ShotRender } from "@/studio/shots";

const SHOT: Shot = { duration: 4, fps: 24, markers: [], tracks: {} };
const CLOCK = { t: 0, playing: false, toggle: () => {}, scrub: () => {} } as unknown as ShotClock;
const SCENE = { geumul: 1, units: "m", objects: {} } as unknown as Scene;

function dock(onRender?: ShotRender) {
  return render(
    <MemoryRouter>
      <KeymapProvider>
        <ShotDock name="push-in" shot={SHOT} clock={CLOCK} shown={SCENE} units="m" onTrack={() => {}} onDuration={() => {}} onMarkers={() => {}} onClose={() => {}} onRender={onRender} />
      </KeymapProvider>
    </MemoryRouter>,
  );
}

describe("the shot's Render button", () => {
  it("isn't there when nothing can render", () => {
    dock();
    expect(screen.queryByRole("button", { name: "Render" })).toBeNull();
  });

  it("renders a draft by default, says the frame it's on, then links the version", async () => {
    let heard: (frame: number, of: number) => void = () => {};
    let finish: () => void = () => {};
    const asked: boolean[] = [];
    dock((draft, h) => {
      asked.push(draft);
      heard = h;
      return new Promise((resolve) => {
        finish = () => resolve({ id: "a_1", path: "renders/arm/push-in.mp4", v: 3, result: "version", note: "Rendered at change 14 · draft, half size", to: "/view/shop?asset=a_1" });
      });
    });
    await userEvent.click(screen.getByRole("button", { name: "Render" }));
    await userEvent.click(screen.getByRole("button", { name: /Draft/ }));
    expect(asked).toEqual([true]);
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Rendering…");
    act(() => heard(12, 96));
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Rendering 12 of 96");
    act(() => finish());
    const link = await screen.findByRole("link", { name: "Open v3" });
    expect(link.getAttribute("href")).toBe("/view/shop?asset=a_1");
    expect(link.getAttribute("title")).toBe("renders/arm/push-in.mp4: Rendered at change 14 · draft, half size");
  });

  it("asks for full size when picked, and says why it failed", async () => {
    const asked: boolean[] = [];
    dock(async (draft) => {
      asked.push(draft);
      throw new Error("--to 9 is past the end of the shot");
    });
    await userEvent.click(screen.getByRole("button", { name: "Render" }));
    await userEvent.click(screen.getByRole("button", { name: "Full size" }));
    expect(asked).toEqual([false]);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't render: --to 9 is past the end of the shot");
  });
});
