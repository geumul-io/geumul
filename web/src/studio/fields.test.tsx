import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NumberField, PIXELS_PER_STEP, Vec3Field } from "@/studio/fields";

/** A field whose value follows its own previews, as the studio's does. */
function field(value = 1, extra: { min?: number; step?: number } = {}) {
  const io = { preview: vi.fn(), commit: vi.fn() };
  function Live() {
    const [v, setV] = useState(value);
    const live = { preview: (p: (string | number)[], n: unknown) => (io.preview(p, n), setV(n as number)), commit: io.commit };
    return <NumberField label="Intensity" path={["lights", "key", "intensity"]} value={v} io={live} step={extra.step ?? 0.1} min={extra.min} />;
  }
  render(<Live />);
  return { io, input: screen.getByLabelText("lights.key.intensity") as HTMLInputElement };
}

/** Press, move right by each of `steps` pixels in turn, and leave the button down. */
function press(input: HTMLElement, steps: number[], mods: { shiftKey?: boolean; altKey?: boolean } = {}) {
  let x = 100;
  fireEvent.pointerDown(input, { button: 0, clientX: x, pointerId: 1 });
  for (const dx of steps) {
    x += dx;
    fireEvent.pointerMove(input, { clientX: x, pointerId: 1, ...mods });
  }
}

describe("dragging a number", () => {
  it("changes the scene live as it moves, and writes once when let go", () => {
    const { io, input } = field(1);
    press(input, [2, 10, 10]); // 22 px: 11 steps of 0.1
    expect(io.preview).toHaveBeenLastCalledWith(["lights", "key", "intensity"], 2.1);
    expect(input).toHaveValue(2.1);
    expect(io.commit).not.toHaveBeenCalled();
    fireEvent.pointerUp(input, { pointerId: 1 });
    expect(io.commit).toHaveBeenCalledTimes(1);
    expect(io.commit).toHaveBeenCalledWith(["lights", "key", "intensity"], 2.1);
    expect(input).not.toHaveFocus();
  });

  it("goes 10× with Shift and a tenth with Alt, and stops at the field's bounds", () => {
    const coarse = field(1);
    press(coarse.input, [4, 6], { shiftKey: true }); // 10 px: 5 steps of 1
    expect(coarse.io.preview).toHaveBeenLastCalledWith(expect.anything(), 6);
    fireEvent.pointerUp(coarse.input, { pointerId: 1 });
    document.body.innerHTML = "";
    const fine = field(1);
    press(fine.input, [4, 6], { altKey: true }); // 5 steps of 0.01
    expect(fine.io.preview).toHaveBeenLastCalledWith(expect.anything(), 1.05);
    fireEvent.pointerUp(fine.input, { pointerId: 1 });
    document.body.innerHTML = "";
    const floor = field(0.5, { min: 0 });
    press(floor.input, [-4, -100 * PIXELS_PER_STEP]);
    expect(floor.io.preview).toHaveBeenLastCalledWith(expect.anything(), 0);
  });

  it("puts it back on Esc, writing nothing, and the Esc goes no further", () => {
    const { io, input } = field(1);
    const later = vi.fn();
    window.addEventListener("keydown", later);
    press(input, [10, 10]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(io.preview).toHaveBeenLastCalledWith(["lights", "key", "intensity"], 1);
    expect(input).toHaveValue(1);
    fireEvent.pointerUp(input, { pointerId: 1 });
    expect(io.commit).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
    window.removeEventListener("keydown", later);
  });

  it("still types after a plain click, and a nudge under the threshold is a click", async () => {
    const { io, input } = field(1);
    press(input, [1, 1]);
    fireEvent.pointerUp(input, { pointerId: 1 });
    expect(io.preview).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    const user = userEvent.setup();
    // (a browser selects the number on focus; jsdom can't select inside a number input)
    await user.clear(input);
    await user.keyboard("3{Enter}");
    expect(io.commit).toHaveBeenCalledWith(["lights", "key", "intensity"], 3);
  });

  it("ignores the huge jumps Chrome sometimes sends while the pointer is locked", () => {
    const { io, input } = field(1);
    press(input, [4, 1264, -1264, 6]); // 10 real px
    fireEvent.pointerUp(input, { pointerId: 1 });
    expect(io.commit).toHaveBeenCalledWith(["lights", "key", "intensity"], 1.5);
  });

  it("writes a dragged position in the file's own unit", () => {
    const io = { preview: vi.fn(), commit: vi.fn() };
    render(<Vec3Field label="Position" path={["objects", "chair", "at"]} value={[0, 0, 0]} io={io} toFile={(n) => `${n * 100}cm`} />);
    const y = screen.getByLabelText("objects.chair.at.1");
    press(y, [10, 10]); // 10 steps of 0.01
    fireEvent.pointerUp(y, { pointerId: 1 });
    expect(io.commit).toHaveBeenCalledWith(["objects", "chair", "at", 1], "10cm");
  });
});
