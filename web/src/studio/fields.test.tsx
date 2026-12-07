import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  it("writes a direction back at length 1, dragged or typed, and never as zeros", async () => {
    const io = { preview: vi.fn(), commit: vi.fn() };
    function Light() {
      const [d, setD] = useState<[number, number, number]>([-0.4, -1, -0.3]);
      const live = {
        preview: (p: (string | number)[], n: unknown) => {
          io.preview(p, n);
          if (p.length === 4) setD((d) => d.map((c, j) => (j === p[3] ? (n as number) : c)) as [number, number, number]);
        },
        commit: io.commit,
      };
      return <Vec3Field label="Direction" path={["lights", "key", "direction"]} value={d} io={live} step={0.02} unit />;
    }
    render(<Light />);
    const x = screen.getByLabelText("lights.key.direction.0");
    press(x, [60, 100]); // 80 steps of 0.02: x goes -0.4 → 1.2, past 1
    expect(io.preview).toHaveBeenLastCalledWith(["lights", "key", "direction", 0], 1.2);
    fireEvent.pointerUp(x, { pointerId: 1 });
    expect(io.commit).toHaveBeenCalledTimes(1);
    const [path, written] = io.commit.mock.calls[0] as [unknown, number[]];
    expect(path).toEqual(["lights", "key", "direction"]);
    expect(Math.hypot(...written)).toBeCloseTo(1, 3);
    const len = Math.hypot(1.2, -1, -0.3);
    expect(written).toEqual([1.2, -1, -0.3].map((c) => Number((c / len).toFixed(4))));

    // typing zeros everywhere isn't a direction: the last zero isn't written
    io.commit.mockClear();
    cleanup();
    function Flat() {
      return <Vec3Field label="Direction" path={["lights", "key", "direction"]} value={[0, -1, 0]} io={io} unit />;
    }
    render(<Flat />);
    const user = userEvent.setup();
    const y = screen.getByLabelText("lights.key.direction.1");
    await user.click(y);
    await user.clear(y);
    await user.keyboard("0{Enter}");
    expect(io.commit).not.toHaveBeenCalled();
    expect(io.preview).toHaveBeenLastCalledWith(["lights", "key", "direction", 1], -1);
  });
});
