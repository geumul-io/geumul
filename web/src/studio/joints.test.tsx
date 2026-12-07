import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jointWriter, JointsSection, limitsText, type JointInfo } from "@/studio/joints";

afterEach(cleanup);

// coder's test arm (geumul-cli/tests/fixtures/robot/arm_description/urdf/arm.urdf)
const ELBOW: JointInfo = { name: "elbow", type: "revolute", lower: -2, upper: 2, value: -0.6, raw: "-0.6rad" };
const SLIDE: JointInfo = { name: "slide", type: "prismatic", lower: 0, upper: 0.1, value: 0.05, raw: "5cm" };
const SHOULDER: JointInfo = { name: "shoulder", type: "revolute", lower: -Math.PI / 2, upper: Math.PI / 2, value: (40 * Math.PI) / 180, raw: 40 };

describe("a joint's value goes back in the form the file wrote it", () => {
  it("degrees stay degrees, radians radians, a unit its unit", () => {
    expect(jointWriter(SHOULDER, "m").shown(45)).toBe(45);
    expect(jointWriter(ELBOW, "m").shown(90)).toBe("1.5708rad");
    expect(jointWriter(SLIDE, "m").shown(0.07)).toBe("7cm");
    expect(jointWriter({ type: "prismatic", raw: 0.05 }, "cm").shown(7)).toBe(7);
  });

  it("a limit is written rounded inward, never past the joint's", () => {
    expect(jointWriter(SHOULDER, "m").at(-1.5707963, "lower")).toBe(-89.9999); // the arm's limit, just inside -90°
    expect(jointWriter(SHOULDER, "m").at(-Math.PI / 2, "lower")).toBe(-90);
    expect(jointWriter({ ...ELBOW, raw: 10 }, "m").at(-2, "lower")).toBe(-114.5915);
    expect(jointWriter({ ...ELBOW, raw: 10 }, "m").at(2, "upper")).toBe(114.5915);
    expect(jointWriter(ELBOW, "m").at(-2, "lower")).toBe("-2rad");
    expect(jointWriter(SLIDE, "m").at(0.1, "upper")).toBe("10cm");
  });

  it("says the limits as the error line does", () => {
    expect(limitsText(SHOULDER, "m")).toBe("-90° to 90°");
    expect(limitsText(SLIDE, "cm")).toBe("0 to 10 cm");
    expect(limitsText({ name: "wrist", type: "continuous", value: 0 }, "m")).toBeUndefined();
  });
});

describe("the Joints section", () => {
  const joints: JointInfo[] = [
    SHOULDER,
    ELBOW,
    SLIDE,
    { name: "wrist", type: "continuous", value: 0 },
    { name: "grip_mirror", type: "revolute", lower: -0.5, upper: 0, mimic: "grip", value: 0 },
    { name: "tool_point", type: "fixed", value: 0 },
  ];

  it("lists what can be set and what follows another; not fixed joints", () => {
    render(<JointsSection object="robot" joints={joints} units="m" io={{ preview: vi.fn(), commit: vi.fn() }} />);
    expect(screen.getByLabelText("shoulder, -90° to 90°")).toHaveValue("40");
    expect(screen.getByLabelText("elbow, exact")).toHaveValue(-34.4);
    expect(screen.getByLabelText("slide, 0 to 0.1 m")).toBeInTheDocument();
    expect(screen.getByLabelText("wrist")).toBeInTheDocument();
    expect(screen.getByText("follows grip")).toBeInTheDocument();
    expect(screen.queryByText("tool_point")).toBeNull();
  });

  it("a slider moves the robot as it goes, and writes once when let go", () => {
    const io = { preview: vi.fn(), commit: vi.fn() };
    render(<JointsSection object="robot" joints={joints} units="m" io={io} />);
    const slider = screen.getByLabelText("slide, 0 to 0.1 m");
    fireEvent.change(slider, { target: { value: "0.08" } });
    expect(io.preview).toHaveBeenLastCalledWith(["objects", "robot", "joints", "slide"], "8cm");
    expect(screen.getByLabelText("slide, exact")).toHaveValue(0.08);
    expect(io.commit).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(io.commit).toHaveBeenCalledTimes(1);
    expect(io.commit).toHaveBeenCalledWith(["objects", "robot", "joints", "slide"], "8cm");
  });

  it("writes when let go even as the robot follows each preview, as the studio's does", () => {
    const io = { preview: vi.fn(), commit: vi.fn() };
    function Live() {
      const [slide, setSlide] = useState(SLIDE);
      const live = {
        preview: (p: (string | number)[], v: unknown) => {
          io.preview(p, v);
          setSlide((j) => ({ ...j, value: Number(String(v).replace("cm", "")) / 100 }));
        },
        commit: io.commit,
      };
      return <JointsSection object="robot" joints={[slide]} units="m" io={live} />;
    }
    render(<Live />);
    const slider = screen.getByLabelText("slide, 0 to 0.1 m");
    fireEvent.change(slider, { target: { value: "0.08" } });
    fireEvent.pointerUp(slider);
    expect(io.commit).toHaveBeenCalledWith(["objects", "robot", "joints", "slide"], "8cm");
  });

  it("at its end, a slider writes the joint's own limit", () => {
    const io = { preview: vi.fn(), commit: vi.fn() };
    render(<JointsSection object="robot" joints={joints} units="m" io={io} />);
    const slider = screen.getByLabelText("elbow, -114.6° to 114.6°");
    fireEvent.change(slider, { target: { value: "-114.6" } });
    fireEvent.keyUp(slider, { key: "Home" });
    expect(io.commit).toHaveBeenCalledWith(["objects", "robot", "joints", "elbow"], "-2rad");
  });

  it("a number typed in writes on Enter", () => {
    const io = { preview: vi.fn(), commit: vi.fn() };
    render(<JointsSection object="robot" joints={joints} units="m" io={io} />);
    const input = screen.getByLabelText("shoulder, exact");
    fireEvent.change(input, { target: { value: "12.5" } });
    fireEvent.blur(input);
    expect(io.commit).toHaveBeenCalledWith(["objects", "robot", "joints", "shoulder"], 12.5);
  });
});
