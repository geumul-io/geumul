import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CameraRig } from "@/viewer/camera-rig";
import { Rail } from "@/viewer/viewer-rail";

afterEach(cleanup);

describe("the rail the viewer and the studio share", () => {
  it("as the studio has it: the scene's camera, Up and Down held as E and Q are, and no shading or grid", () => {
    const press = vi.fn();
    const rig = { press, ortho: false } as unknown as CameraRig;
    render(<Rail label="Studio" rig={() => rig} frame="Frame the selection" sceneCamera look={{ xray: false, backdrop: "theme" }} />);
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
    const { unmount } = render(<Rail label="Studio" rig={() => rig} frame="Frame the selection" look={{ xray: false, backdrop: "theme" }} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Down" }), { pointerId: 1 });
    unmount();
    expect(press).toHaveBeenLastCalledWith("camera.rise", "q", false);
  });
});
