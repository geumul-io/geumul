// The graph editor: graph.json drawn as nodes in React Flow, every param
// editable, and the stage re-rendering live from the same graph.
//
// The graph doesn't generate shaders. Each node's params feed fixed shader
// stages in stage.js; the edges show how the stages connect.

import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, Background, Controls, Handle, Position } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/geist-mono";
import "./editor.css";
import initial from "../graph.json";
import { createStage } from "./stage.js";

// what each node is, in a line, and where its thumbnail comes from
const KIND = {
  "Twin frame": { dot: "#e8b93f", line: "the app's own screenshots, one per key" },
  "Cursor blink": { dot: "#e6746f", line: "on for 500 ms, off, with a 26 ms afterglow, on the virtual clock" },
  "Display pixels": { dot: "#6a8ee0", line: "floor(uv · grid) + 0.5" },
  "Paint out cursor": { dot: "#a7adb5", line: "the twin's own pixels lit where the cursor is" },
  "Subpixel mask": { dot: "#e8b93f", line: "R · G · B stripes in every display pixel" },
  "Detail": { dot: "#6a8ee0", line: "1 − smoothstep(from, to, fwidth(px)): the mask fades as pixels shrink, so it never shimmers" },
  "Mix": { dot: "#a7adb5", line: "mask over flat pixels, by detail" },
  "Light pool": { dot: "#e6746f", line: "a Gaussian pool of warm light on the glass" },
  "Fresnel": { dot: "#e6746f", line: "pow(1 − N·V, power): the sheen as the glass turns edge-on" },
  "Glass": { dot: "#4fc296", line: "sheen, rim, pool and Fresnel" },
  "Output": { dot: "#e6746f", line: "linear light, half float, distance from the lens in alpha" },
  "Scene": { dot: "#4fc296", line: "the display, filmed", pass: "scene" },
  "Depth": { dot: "#a7adb5", line: "distance from the lens, around the focus", pass: "depth" },
  "Circle of confusion": { dot: "#e6746f", line: "how wide each pixel's blur disc is", pass: "coc" },
  "Depth of field": { dot: "#6a8ee0", line: "a disc gathered on a golden-angle spiral", pass: "dof" },
  "Bloom": { dot: "#e8b93f", line: "per channel, ¼ size, blurred n times", pass: "bloom" },
  "Final": { dot: "#5cc7d2", line: "exposure, shoulder, vignette, sRGB, grain", pass: "final" },
};

const label = (k) => k.replace(/([A-Z])/g, " $1").toLowerCase();

function Field({ value, onChange }) {
  if (typeof value === "number")
    return <input className="num" type="number" step={Math.abs(value) < 1 ? 0.005 : 0.1} value={value}
      onChange={(e) => e.target.value !== "" && onChange(Number(e.target.value))} />;
  if (typeof value === "boolean")
    return <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />;
  if (Array.isArray(value) && value.every((v) => typeof v === "number"))
    return <span className="vec">{value.map((v, i) => <Field key={i} value={v} onChange={(n) => onChange(value.map((w, j) => (j === i ? n : w)))} />)}</span>;
  if (Array.isArray(value)) return <span className="ro">{value.length} keys</span>;
  return <span className="ro">{String(value)}</span>;
}

function GraphNode({ data }) {
  const kind = KIND[data.type] ?? { dot: "#888", line: "" };
  return (
    <div className="node">
      <Handle type="target" position={Position.Left} />
      <div className="head"><i style={{ background: kind.dot }} />{data.type}</div>
      {kind.pass && <canvas className="thumb" width={192} height={108} ref={(el) => el && data.thumbs.set(kind.pass, el)} />}
      <div className="params">
        {Object.entries(data.params).filter(([k]) => k !== "note").map(([k, v]) => (
          <label key={k}><span>{label(k)}</span><Field value={v} onChange={(nv) => data.onParam(data.section, data.id, k, nv)} /></label>
        ))}
      </div>
      <p className="line">{kind.line}</p>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { g: GraphNode };

function App() {
  const [graph, setGraph] = useState(initial);
  const [t, setT] = useState(5);
  const [pass, setPass] = useState("final");
  const [ms, setMs] = useState(null);
  const canvas = useRef(null);
  const stage = useRef(null);
  const thumbs = useMemo(() => new Map(), []);

  const onParam = useCallback((section, id, key, value) => {
    setGraph((g) => ({
      ...g,
      [section]: { ...g[section], nodes: g[section].nodes.map((n) => (n.id === id ? { ...n, params: { ...n.params, [key]: value } } : n)) },
    }));
  }, []);

  const nodes = useMemo(() => [
    ...graph.material.nodes.map((n) => ({ id: n.id, type: "g", position: { x: n.x, y: n.y },
      data: { ...n, section: "material", onParam, thumbs } })),
    ...graph.post.nodes.map((n) => ({ id: "post." + n.id, type: "g", position: { x: n.x * 1.1, y: n.y + 720 },
      data: { ...n, section: "post", onParam, thumbs } })),
  ], [graph, onParam, thumbs]);
  const edges = useMemo(() => [
    ...graph.material.edges.map(([a, b]) => ({ id: `${a}-${b}`, source: a, target: b })),
    ...graph.post.edges.map(([a, b]) => ({ id: `p${a}-${b}`, source: "post." + a, target: "post." + b })),
    { id: "out-scene", source: "output", target: "post.scene", animated: true },
  ], [graph]);

  useEffect(() => {
    let live = true;
    createStage(canvas.current, graph, { base: "/" }).then((s) => { if (live) { stage.current = s; setGraph((g) => ({ ...g })); } });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // re-render on every edit: the main view first, then each pass's thumbnail
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    s.setGraph(graph);
    const id = requestAnimationFrame(() => {
      const t0 = performance.now();
      for (const [p, el] of thumbs) {
        if (!el.isConnected) continue;
        s.renderFrame(t, { pass: p });
        el.getContext("2d").drawImage(canvas.current, 0, 0, el.width, el.height);
      }
      s.renderFrame(t, { pass });
      // WebGL queues work; reading one pixel back waits until it's really drawn
      const gl = canvas.current.getContext("webgl2");
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      setMs(Math.round(performance.now() - t0));
    });
    return () => cancelAnimationFrame(id);
  }, [graph, t, pass, thumbs]);

  return (
    <div className="app">
      <header>
        <b>geumul</b><span className="crumb">spike / motion</span><span className="sep">›</span><span>the trailer's graph</span>
        <span className="grow" />
        <span className="ro">{ms == null ? "…" : `${ms} ms for ${thumbs.size + 1} renders`}</span>
      </header>
      <main>
        <section className="flow">
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView minZoom={0.2} proOptions={{ hideAttribution: true }}>
            <Background gap={24} size={1} color="rgba(255,255,255,0.06)" />
            <Controls showInteractive={false} />
          </ReactFlow>
          <span className="tag material">MATERIAL · PER DISPLAY PIXEL</span>
        </section>
        <aside>
          <div className="phead">Preview</div>
          <canvas ref={canvas} className="preview" />
          <label className="row"><span>time</span>
            <input type="range" min={0} max={graph.clock.duration - 1 / graph.clock.fps} step={1 / graph.clock.fps} value={t} onChange={(e) => setT(Number(e.target.value))} />
            <span className="ro">{t.toFixed(2)} s · frame {Math.round(t * graph.clock.fps)}</span></label>
          <label className="row"><span>pass</span>
            <select value={pass} onChange={(e) => setPass(e.target.value)}>
              {["final", "scene", "depth", "coc", "dof", "bloom"].map((p) => <option key={p}>{p}</option>)}
            </select></label>
          <div className="phead">graph.json</div>
          <pre>{JSON.stringify(graph.post.nodes.map(({ id, params }) => ({ [id]: params })), null, 1).slice(0, 900)}</pre>
          <button onClick={() => navigator.clipboard.writeText(JSON.stringify(graph, null, 2))}>Copy graph.json</button>
        </aside>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
