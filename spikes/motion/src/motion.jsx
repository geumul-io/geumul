// Motion mode: a shell of the features, not the features. The studio's
// frame with a fourth mode: a shot's timeline of keyframes, the pass graph
// with keyed params moving as you scrub, and the camera rig from above.
// The preview is the trailer spike's own render, scrubbed in sync.

import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, Background, Handle, Position } from "@xyflow/react";
import {
  Camera, ChevronDown, Clapperboard, Diamond, Film, Image, Inbox, Layers, Lightbulb, Moon, Pause, Play,
  SkipBack, SkipForward, Box, Home, Library, History, PanelLeftOpen, ListTree, SlidersHorizontal, PanelBottom, Waypoints, Plus,
} from "lucide-react";
import "@xyflow/react/dist/style.css";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/geist-mono";
import "./motion.css";
import { ALL, CAMERA_KEYS, GROUPS, SHOT, graph, keyedParams, rigAt, valueAt } from "./tracks.js";

const ICON = { camera: Camera, image: Image, layers: Layers };
const fmt = (v, d = 3) => (typeof v !== "number" ? v : Number.isInteger(v) ? String(v) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(d).replace(/0+$/, "").replace(/\.$/, ""));
// timecode: seconds and frames, 0:03:05 is 3 s and 5 frames
const tc = (t, fps = SHOT.fps) => { const f = Math.round(t * fps); return `0:${String(Math.floor(f / fps)).padStart(2, "0")}:${String(f % fps).padStart(2, "0")}`; };

// ---------- chrome ----------

function TitleBar() {
  return (
    <header className="titlebar">
      <span className="brand"><img src="/mark-small.svg" alt="" /><b>geumul</b></span>
      <span className="faint">/</span>
      <span className="crumb">geumul <span className="faint">›</span> <b>trailer</b></span>
      <span className="grow" />
      <nav className="modes">
        {["Edit", "Pick", "Review", "Motion"].map((m) => <button key={m} className={m === "Motion" ? "on" : ""}>{m}</button>)}
      </nav>
      <button className="ghost"><Inbox size={14} /> Inbox</button>
      <button className="ghost icon"><Moon size={14} /></button>
    </header>
  );
}

function RailStrip() {
  return (
    <aside className="strip">
      {[Home, Library, History].map((I, i) => <button key={i} className="ghost icon"><I size={15} /></button>)}
      <div className="hr" />
      <span className="mono-av" style={{ background: "#3d63b8" }}>ge</span>
      <span className="mono-av" style={{ background: "#4c9a7a" }}>sh</span>
      <span className="grow" />
      <button className="ghost icon"><PanelLeftOpen size={15} /></button>
    </aside>
  );
}

function Panel({ title, right, children, className = "" }) {
  return (
    <section className={`panel ${className}`}>
      <div className="phead"><span>{title}</span><span className="grow" />{right}</div>
      <div className="pbody">{children}</div>
    </section>
  );
}

// ---------- outliner ----------

function Outliner({ sel, setSel }) {
  const Row = ({ icon: I, name, meta, id, dim }) => (
    <button className={`orow ${sel === id ? "sel" : ""} ${dim ? "dim" : ""}`} onClick={() => id && setSel(id)}>
      <I size={13} /><span>{name}</span><span className="grow" /><span className="meta">{meta}</span>
    </button>
  );
  return (
    <Panel title="Outliner">
      <div className="sect">Shots</div>
      <Row icon={Clapperboard} name="01 push-in" meta="0:00–8:00" id="shot" />
      <Row icon={Clapperboard} name="02 orbit the logo" meta="—" dim />
      <Row icon={Clapperboard} name="03 title card" meta="—" dim />
      <button className="orow add"><Plus size={13} /><span>New shot</span></button>
      <div className="sect">Objects</div>
      <Row icon={Box} name="display" meta="twin · 2 frames" id="objects.display.source.frame" />
      <Row icon={Box} name="bezel" meta="box" />
      <Row icon={Lightbulb} name="pool" meta="glass light" />
      <div className="sect">Rig</div>
      <Row icon={Camera} name="camera" meta="dolly + look-at" id="camera.dolly" />
      <Row icon={Waypoints} name="focus" meta="logo → log line" id="camera.focus.target" />
      <div className="sect">Passes</div>
      {graph.post.nodes.map((n) => <Row key={n.id} icon={Layers} name={n.type.toLowerCase()} meta={keyedCount(n.id)} id={firstKeyed(n.id)} />)}
    </Panel>
  );
}
const keyedCount = (node) => { const n = ALL.filter((t) => t.node === node).length; return n ? `${n} keyed` : ""; };
const firstKeyed = (node) => ALL.find((t) => t.node === node)?.path;

// ---------- viewport ----------

function Viewport({ t, playing, video }) {
  const r = rigAt(t);
  return (
    <div className="viewport">
      <video ref={video} src="/trailer.mp4" muted playsInline preload="auto" />
      <div className="guides"><i /><i /><i /><i /></div>
      <div className="vhud tl"><span className="pill">shot 01 · push-in</span><span className="pill">{tc(t)}</span></div>
      <div className="vhud tr"><span className="pill">camera</span><span className="pill">focus {fmt(valueAt(ALL.find((x) => x.path === "camera.focus.target"), t))}</span></div>
      <div className="vhud bl"><span className="pill">f/{fmt(1 / (valueAt(ALL.find((x) => x.path === "post.coc.aperture"), t) * 40), 1)}</span><span className="pill">{Math.round(valueAt(ALL.find((x) => x.path === "camera.lens"), t))} mm</span><span className="pill">dolly {fmt(Math.hypot(r.at[0] - r.look[0], r.at[1] - r.look[1], r.at[2] - r.look[2]), 2)} m</span></div>
      <div className="vhud br"><span className="pill">{playing ? "playing" : "preview · final pass"}</span></div>
    </div>
  );
}

// ---------- camera rig, from above ----------

function Rig({ t }) {
  // top view: x across, z towards the camera; the display is the line at z = 0
  const W = 300, H = 210, s = 150, ox = 175, oz = 40;
  const P = ([x, , z]) => [ox + x * s, oz + z * s * 0.9];
  const r = rigAt(t);
  const path = useMemo(() => Array.from({ length: 81 }, (_, i) => P(rigAt((i / 80) * SHOT.duration).at)), []);
  const [cx, cy] = P(r.at), [lx, ly] = P(r.look), [fx, fy] = P(r.focus);
  const ang = Math.atan2(ly - cy, lx - cx), half = (28 / 2) * (Math.PI / 180), L = 70;
  const fr = [[cx + Math.cos(ang - half) * L, cy + Math.sin(ang - half) * L], [cx + Math.cos(ang + half) * L, cy + Math.sin(ang + half) * L]];
  const side = (y) => 105 - y * 120;
  return (
    <div className="rig">
      <svg viewBox={`0 0 ${W} ${H}`}>
        <text x="8" y="14" className="lbl">TOP</text>
        <line x1={ox - 0.8 * s} y1={oz} x2={ox + 0.8 * s} y2={oz} className="display" />
        <text x={ox + 0.8 * s - 2} y={oz - 5} className="lbl" textAnchor="end">display 1.6 m</text>
        <polyline points={path.map((p) => p.join(",")).join(" ")} className="path" />
        {CAMERA_KEYS.map((k, i) => { const [x, y] = P(k.at); return <rect key={i} x={x - 3.5} y={y - 3.5} width="7" height="7" transform={`rotate(45 ${x} ${y})`} className="key" />; })}
        <polygon points={`${cx},${cy} ${fr[0].join(",")} ${fr[1].join(",")}`} className="frustum" />
        <line x1={cx} y1={cy} x2={fx} y2={fy} className="focusline" />
        <circle cx={fx} cy={fy} r="4" className="focus" />
        <circle cx={cx} cy={cy} r="5" className="cam" />
      </svg>
      <svg viewBox="0 0 120 210" className="side">
        <text x="6" y="14" className="lbl">SIDE</text>
        <line x1="20" y1={side(0.5)} x2="20" y2={side(-0.5)} className="display" />
        <circle cx={20 + r.at[2] * 60} cy={side(r.at[1])} r="4" className="cam" />
        <line x1={20 + r.at[2] * 60} y1={side(r.at[1])} x2={20} y2={side(r.focus[1])} className="focusline" />
        <circle cx="20" cy={side(r.focus[1])} r="3.5" className="focus" />
      </svg>
      <dl>
        <dt>move</dt><dd>dolly + truck, spline</dd>
        <dt>look at</dt><dd>display, {fmt(r.look[1], 2)} m</dd>
        <dt>focus</dt><dd>{fmt(valueAt(ALL.find((x) => x.path === "camera.focus.target"), t))}</dd>
        <dt>lens</dt><dd>{Math.round(valueAt(ALL.find((x) => x.path === "camera.lens"), t))} mm</dd>
      </dl>
    </div>
  );
}

// ---------- the node graph, with keyed params alive ----------

function GNode({ data }) {
  return (
    <div className={`gnode ${data.hot ? "hot" : ""}`}>
      <Handle type="target" position={Position.Left} />
      <div className="ghead"><i style={{ background: data.dot }} />{data.type}</div>
      <div className="gparams">
        {Object.entries(data.params).filter(([k, v]) => k !== "note" && typeof v !== "object" && typeof v !== "boolean").slice(0, 4).map(([k, v]) => {
          const tr = keyedParams.get(`${data.id}.${k}`);
          const val = tr ? valueAt(tr, data.t) : v;
          return (
            <div key={k} className={`gp ${tr ? "keyed" : ""} ${tr && tr.path === data.sel ? "sel" : ""}`} onClick={() => tr && data.setSel(tr.path)}>
              <span>{tr ? <Diamond size={9} className="kd" /> : <span className="kd0" />}{k}</span>
              <span className="v">{fmt(val)}</span>
              {tr && <span className="bar" style={{ width: `${barPct(tr, val)}%` }} />}
            </div>
          );
        })}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const barPct = (tr, v) => { const vs = tr.keys.map((k) => k.v); const lo = Math.min(...vs), hi = Math.max(...vs); return hi === lo ? 0 : ((v - lo) / (hi - lo)) * 100; };
const DOT = { scene: "#4fc296", depth: "#a7adb5", coc: "#e6746f", dof: "#6a8ee0", bloom: "#e8b93f", final: "#5cc7d2", twin: "#e8b93f", mask: "#e8b93f", glass: "#4fc296", output: "#e6746f" };

function Graph({ t, sel, setSel }) {
  const mat = ["twin", "mask", "glass", "output"].map((id, i) => ({ ...graph.material.nodes.find((n) => n.id === id), x: i * 210, y: 0 }));
  const post = graph.post.nodes.map((n, i) => ({ ...n, x: i * 210, y: 175 }));
  const nodes = [...mat, ...post].map((n) => ({
    id: n.id, type: "g", position: { x: n.x, y: n.y }, draggable: true,
    data: { ...n, t, sel, setSel, dot: DOT[n.id], hot: ALL.some((tr) => tr.node === n.id && tr.path === sel) },
  }));
  const edges = [["twin", "mask"], ["mask", "glass"], ["glass", "output"], ["output", "scene"], ...graph.post.edges]
    .map(([a, b]) => ({ id: `${a}-${b}`, source: a, target: b, animated: a === "output" }));
  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={{ g: GNode }} fitView fitViewOptions={{ padding: 0.08 }} proOptions={{ hideAttribution: true }}
      nodesConnectable={false} zoomOnScroll={false} panOnScroll>
      <Background gap={20} size={1} color="rgba(255,255,255,0.05)" />
    </ReactFlow>
  );
}

// ---------- timeline ----------

function Timeline({ t, setT, playing, toggle, sel, setSel }) {
  const lane = useRef(null);
  const X = (s) => `${(s / SHOT.duration) * 100}%`;
  const scrub = (e) => {
    const r = lane.current.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    setT(Math.round(f * SHOT.duration * SHOT.fps) / SHOT.fps);
  };
  const drag = (e) => { scrub(e); const mv = (ev) => scrub(ev); const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); }; window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); };
  const selTrack = ALL.find((x) => x.path === sel);
  return (
    <section className="timeline">
      <div className="tbar">
        <button className="ghost icon" onClick={() => setT(0)}><SkipBack size={14} /></button>
        <button className="ghost icon play" onClick={toggle}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
        <button className="ghost icon" onClick={() => setT(SHOT.duration - 1 / SHOT.fps)}><SkipForward size={14} /></button>
        <span className="tc">{tc(t)}</span>
        <span className="faint mono">frame {Math.round(t * SHOT.fps)} / {SHOT.duration * SHOT.fps} · {SHOT.fps} fps</span>
        <span className="grow" />
        <span className="chip"><Film size={12} /> shot 01 · push-in · 8 s</span>
        <button className="ghost"><Diamond size={12} /> Key</button>
        <button className="ghost">Curves</button>
      </div>
      <div className="tgrid">
        <div className="names">
          <div className="ruler-pad" />
          {GROUPS.map((g) => { const I = ICON[g.icon]; return (
            <div key={g.id}>
              <div className="gname"><ChevronDown size={12} /><I size={12} />{g.label}</div>
              {g.tracks.map((tr) => (
                <div key={tr.path} className={`tname ${sel === tr.path ? "sel" : ""} ${tr.thumbs ? "tall" : ""}`} onClick={() => setSel(tr.path)}>
                  <span>{tr.label}</span><span className="v">{fmt(valueAt(tr, t), 3)}{tr.unit && typeof valueAt(tr, t) === "number" ? ` ${tr.unit}` : ""}</span>
                </div>
              ))}
            </div>); })}
          {selTrack && typeof selTrack.keys[0].v === "number" && <div className="tname curvehead">curve · {selTrack.label}</div>}
        </div>
        <div className="lanes" ref={lane} onPointerDown={drag}>
          <div className="ruler">
            {Array.from({ length: SHOT.duration * 4 + 1 }, (_, i) => (
              <span key={i} className={i % 4 === 0 ? "major" : ""} style={{ left: X(i / 4) }}>{i % 4 === 0 ? `${i / 4}s` : ""}</span>
            ))}
          </div>
          {GROUPS.map((g) => (
            <div key={g.id}>
              <div className="glane">{g.tracks.flatMap((tr) => tr.keys).map((k, i) => <i key={i} style={{ left: X(k.t) }} />)}</div>
              {g.tracks.map((tr) => (
                <div key={tr.path} className={`lane ${sel === tr.path ? "sel" : ""} ${tr.thumbs ? "tall" : ""}`}>
                  {tr.keys.map((k, i) => {
                    const next = tr.keys[i + 1];
                    return (
                      <span key={i}>
                        {next && <b className={`span ${tr.step ? "hold" : ""}`} style={{ left: X(k.t), width: `calc(${X(next.t)} - ${X(k.t)})` }} />}
                        {tr.thumbs && <img className="thumb" src={k.src} style={{ left: X(k.t) }} alt="" />}
                        <i className="key" style={{ left: X(k.t) }} title={`${k.t}s · ${k.v} · ${k.ease}`} onPointerDown={(e) => { e.stopPropagation(); setSel(tr.path); setT(k.t); }} />
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
          {selTrack && typeof selTrack.keys[0].v === "number" && <Curve track={selTrack} />}
          <div className="playhead" style={{ left: X(t) }}><span /></div>
        </div>
      </div>
    </section>
  );
}

function Curve({ track }) {
  const vs = track.keys.map((k) => k.v), lo = Math.min(...vs), hi = Math.max(...vs);
  const pts = Array.from({ length: 161 }, (_, i) => { const s = (i / 160) * SHOT.duration; const v = valueAt(track, s); return `${(s / SHOT.duration) * 1000},${70 - ((v - lo) / (hi - lo || 1)) * 56}`; });
  return (
    <div className="lane curve">
      <svg viewBox="0 0 1000 78" preserveAspectRatio="none">
        <polyline points={pts.join(" ")} />
        {track.keys.map((k, i) => <circle key={i} cx={(k.t / SHOT.duration) * 1000} cy={70 - ((k.v - lo) / (hi - lo || 1)) * 56} r="3.2" />)}
      </svg>
    </div>
  );
}

// ---------- properties ----------

function Properties({ t, sel }) {
  const tr = ALL.find((x) => x.path === sel);
  if (!tr) return <Panel title="Properties"><p className="empty">Select a track, a key or a keyed param.</p></Panel>;
  const v = valueAt(tr, t);
  return (
    <Panel title="Properties" right={<span className="path">{tr.path}</span>}>
      <div className="psec">{GROUPS.find((g) => g.id === tr.group).label}</div>
      <div className="prow big"><span>{tr.label}</span><span className="v">{fmt(v)}{tr.unit && typeof v === "number" ? ` ${tr.unit}` : ""}</span></div>
      <div className="prow"><span>at</span><span className="v mono">{tc(t)}</span></div>
      <div className="psec">Keys</div>
      <table className="keys">
        <thead><tr><th>time</th><th>value</th><th>ease</th></tr></thead>
        <tbody>{tr.keys.map((k, i) => (
          <tr key={i} className={Math.abs(k.t - t) < 0.5 / SHOT.fps ? "on" : ""}><td><Diamond size={9} /> {k.t.toFixed(2)} s</td><td>{fmt(k.v)}</td><td><span className="ease">{k.ease}</span></td></tr>
        ))}</tbody>
      </table>
      <div className="psec">Ease</div>
      <div className="eases">
        {["smooth", "in", "out", "linear", "hold"].map((e) => (
          <span key={e} className={tr.keys.some((k) => k.ease === e) ? "on" : ""}>
            <svg viewBox="0 0 40 24"><polyline points={EASE_PTS[e]} /></svg>{e}
          </span>
        ))}
      </div>
      <div className="psec">In the scene file</div>
      <pre>{`"${tr.path}": [\n${tr.keys.map((k) => `  { "t": ${k.t}, "value": ${JSON.stringify(k.v)}, "ease": "${k.ease}" }`).join(",\n")}\n]`}</pre>
      <p className="hint">An agent keys this with <code>geumul key trailer {tr.path}@{t.toFixed(2)}={typeof v === "number" ? fmt(v) : JSON.stringify(v)}</code></p>
    </Panel>
  );
}
const EASE_PTS = {
  smooth: Array.from({ length: 11 }, (_, i) => { const x = i / 10; return `${4 + x * 32},${20 - x * x * (3 - 2 * x) * 16}`; }).join(" "),
  in: Array.from({ length: 11 }, (_, i) => { const x = i / 10; return `${4 + x * 32},${20 - x ** 3 * 16}`; }).join(" "),
  out: Array.from({ length: 11 }, (_, i) => { const x = i / 10; return `${4 + x * 32},${20 - (1 - (1 - x) ** 3) * 16}`; }).join(" "),
  linear: "4,20 36,4",
  hold: "4,20 30,20 30,4 36,4",
};

// ---------- the page ----------

function App() {
  const [t, setT] = useState(3.2);
  const [playing, setPlaying] = useState(false);
  const [sel, setSel] = useState("post.coc.aperture");
  const video = useRef(null);
  useEffect(() => { const v = video.current; if (v && !playing && Math.abs(v.currentTime - t) > 0.01) v.currentTime = t; }, [t, playing]);
  useEffect(() => {
    const v = video.current;
    if (!playing || !v) return;
    v.currentTime = t; v.play();
    let id;
    const tick = () => { setT(v.currentTime); if (v.ended) setPlaying(false); else id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(id); v.pause(); };
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e) => { if (e.code === "Space") { e.preventDefault(); setPlaying((p) => !p); } if (e.key === "ArrowRight") setT((x) => Math.min(SHOT.duration, x + 1 / SHOT.fps)); if (e.key === "ArrowLeft") setT((x) => Math.max(0, x - 1 / SHOT.fps)); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, []);
  return (
    <div className="app">
      <TitleBar />
      <div className="body">
        <RailStrip />
        <div className="work">
          <div className="upper">
            <Outliner sel={sel} setSel={setSel} />
            <div className="centre">
              <div className="stagerow">
                <Viewport t={t} playing={playing} video={video} />
                <Panel title="Camera rig" className="rigpanel"><Rig t={t} /></Panel>
              </div>
              <Panel title="Graph" right={<span className="faint mono small">display material → passes · ◆ keyed</span>} className="graph"><Graph t={t} sel={sel} setSel={setSel} /></Panel>
            </div>
            <Properties t={t} sel={sel} />
          </div>
          <Timeline t={t} setT={(x) => { setPlaying(false); setT(x); }} playing={playing} toggle={() => setPlaying((p) => !p)} sel={sel} setSel={setSel} />
        </div>
      </div>
      <footer className="status">
        <span className="live"><i />live</span><span>renderer three.js</span><span>Blender —</span>
        <span className="grow" />
        <span className="mono">1920 × 1080 · 24 fps · ~1 s a frame on CPU</span>
        <span className="faint">|</span>
        {[ListTree, SlidersHorizontal, PanelBottom].map((I, i) => <button key={i} className="ghost icon lit"><I size={13} /></button>)}
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
