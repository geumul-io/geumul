import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { KeymapProvider, useKeyScope } from "@/components/keymap-provider";
import type { CameraRig } from "@/viewer/camera-rig";
import { Rail } from "@/viewer/viewer-rail";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function Studio({ children }: { children: ReactNode }) {
  useKeyScope("studio");
  return children;
}
const inKeymap = (ui: ReactElement) => render(<KeymapProvider><Studio>{ui}</Studio></KeymapProvider>);

describe("the rail the viewer and the studio share", () => {
  it("as the studio has it: the scene's camera, Up and Down held as E and Q are, and no shading or grid", () => {
    const press = vi.fn();
    const rig = { press, ortho: false } as unknown as CameraRig;
    inKeymap(<Rail label="Studio" rig={() => rig} frame="Frame the selection" sceneCamera look={{ xray: false, backdrop: "theme" }} />);
    const rail = screen.getByRole("toolbar", { name: "Studio" });
    expect(within(rail).getByRole("button", { name: "Frame the selection" })).toHaveTextContent("F");
    expect(within(rail).getByRole("button", { name: "Look through the scene's camera" })).toHaveTextContent("0");
    const up = within(rail).getByRole("button", { name: "Up" });
    expect(up).toHaveTextContent("E");
    expect(within(rail).getByRole("button", { name: "Down" })).toHaveTextContent("Q");

    fireEvent.pointerDown(up, { pointerId: 1 });
    expect(press).toHaveBeenLastCalledWith("camera.rise", "e", true);
    fireEvent.pointerUp(up, { pointerId: 1 });
    expect(press).toHaveBeenLastCalledWith("camera.rise", "e", false);
    // from the keyboard too, and once each way
    fireEvent.keyDown(up, { key: " " });
    fireEvent.keyDown(up, { key: " " });
    fireEvent.keyUp(up, { key: " " });
    expect(press.mock.calls.slice(-2)).toEqual([["camera.rise", "e", true], ["camera.rise", "e", false]]);

    fireEvent.click(within(rail).getByRole("button", { name: "Look" }));
    expect(within(rail).queryByText("Shading")).toBeNull();
    expect(within(rail).queryByRole("menuitemcheckbox", { name: /Grid/ })).toBeNull();
    expect(within(rail).getByRole("menuitemcheckbox", { name: /X-ray/ })).toBeInTheDocument();
  });

  it("lets go of a held button that goes away", () => {
    const press = vi.fn();
    const rig = { press, ortho: false } as unknown as CameraRig;
    const { unmount } = inKeymap(<Rail label="Studio" rig={() => rig} frame="Frame the selection" look={{ xray: false, backdrop: "theme" }} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Down" }), { pointerId: 1 });
    unmount();
    expect(press).toHaveBeenLastCalledWith("camera.rise", "q", false);
  });

  it("has Stats, which P shows and hides as the button does, and remembers", () => {
    const rig = { press: vi.fn(), ortho: false } as unknown as CameraRig;
    inKeymap(<Rail label="Studio" rig={() => rig} frame="Frame the selection" look={{ xray: false, backdrop: "theme" }} />);
    const stats = screen.getByRole("button", { name: "Stats" });
    expect(stats).toHaveTextContent("P");
    expect(stats).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(stats);
    expect(stats).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem("geumul:stats")).toBe("true");
    fireEvent.keyDown(window, { key: "p", code: "KeyP" });
    expect(stats).toHaveAttribute("aria-pressed", "false");
  });
});
