// The axis triad: X, Y and Z as the camera sees them, 64 px, in the viewport's
// corner. Drawn as SVG over the canvas, so its colours are the theme's tokens
// as they are (--axis-x/y/z) and its labels are real text. The viewport moves
// it on every render, without a React render.

import { forwardRef, useImperativeHandle, useRef } from "react";
import { Quaternion, Vector3, type Camera } from "three";

export interface AxisTriadHandle {
  update: (camera: Camera) => void;
}

const SIZE = 64;
const CENTER = SIZE / 2;
/** Arrow length, leaving room for the labels at the ends. */
const LENGTH = SIZE / 2 - 10;

const AXES = [
  { name: "X", dir: new Vector3(1, 0, 0), color: "var(--axis-x)" },
  { name: "Y", dir: new Vector3(0, 1, 0), color: "var(--axis-y)" },
  { name: "Z", dir: new Vector3(0, 0, 1), color: "var(--axis-z)" },
] as const;

export const AxisTriad = forwardRef<AxisTriadHandle, { className?: string }>(function AxisTriad({ className }, ref) {
  const groups = useRef<(SVGGElement | null)[]>([]);
  const svg = useRef<SVGSVGElement>(null);

  useImperativeHandle(ref, () => {
    const inverse = new Quaternion();
    const v = new Vector3();
    return {
      update(camera) {
        inverse.copy(camera.quaternion).invert();
        const placed = AXES.map((axis, i) => {
          v.copy(axis.dir).applyQuaternion(inverse);
          return { i, x: CENTER + v.x * LENGTH, y: CENTER - v.y * LENGTH, depth: v.z };
        });
        // Farther axes first, so a nearer one is drawn over them.
        placed.sort((a, b) => a.depth - b.depth);
        for (const { i, x, y } of placed) {
          const g = groups.current[i];
          if (!g) continue;
          g.querySelector("line")!.setAttribute("x2", String(x));
          g.querySelector("line")!.setAttribute("y2", String(y));
          g.querySelector("text")!.setAttribute("x", String(x));
          g.querySelector("text")!.setAttribute("y", String(y));
          svg.current?.appendChild(g);
        }
      },
    };
  }, []);

  return (
    <svg
      ref={svg}
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={className}
      role="img"
      aria-label="Axes: X red, Y green, Z blue"
      data-viewport="axis-triad"
    >
      {AXES.map((axis, i) => (
        <g key={axis.name} ref={(el) => void (groups.current[i] = el)}>
          <line x1={CENTER} y1={CENTER} x2={CENTER} y2={CENTER} stroke={axis.color} strokeWidth={2} strokeLinecap="round" />
          <text
            x={CENTER}
            y={CENTER}
            fill={axis.color}
            textAnchor="middle"
            dominantBaseline="central"
            className="text-label font-medium"
            style={{ paintOrder: "stroke", stroke: "var(--viewport-bg)", strokeWidth: 3 }}
          >
            {axis.name}
          </text>
        </g>
      ))}
    </svg>
  );
});
