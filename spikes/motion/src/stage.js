// The stage: a screenshot on a 3D display, filmed through a lens.
//
// Everything is driven by graph.json: the display material's nodes become
// uniforms of one fixed fragment shader, and the post nodes become a chain of
// full-screen passes. The graph doesn't generate GLSL; it parameterises fixed
// stages, which is enough to edit it live.
//
// Time is a virtual clock: renderFrame(t) draws exactly the frame at t
// seconds, however long it takes, so recording never drops or doubles frames.

import * as THREE from "three";

const SCREEN_W = 1.6; // metres; the display is 16:10, like the 2880x1800 twin
const SCREEN_H = 1.0;

const P = (graph, section, id) => graph[section].nodes.find((n) => n.id === id).params;

// ---------- the display ----------

const displayVert = /* glsl */ `
out vec2 vUv;
out vec3 vView;
out vec3 vNormalV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = mv.xyz;
  vNormalV = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}`;

const displayFrag = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec3 vView;
in vec3 vNormalV;
uniform sampler2D tA, tB;
uniform float uSwap;        // 0 = key A, 1 = key B
uniform float uMipBias;
uniform vec2 uGrid;         // display pixels
uniform float uGap;
uniform vec2 uRows;
uniform float uGain;
uniform float uGlassGlow;
uniform vec2 uDetail;       // smoothstep from, to
uniform float uBrightness;
uniform vec4 uCursorBox;    // device px: x, y, w, h (y from the top)
uniform float uCursor;      // 0..1 blink level
uniform vec2 uPoolCentre;
uniform float uPoolSigma;
uniform vec2 uPoolRange;
uniform float uFresnelPow;
uniform float uSheen, uRim, uRimWidth;

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }

void main() {
  vec2 uv = vUv;
  vec2 px = vec2(uv.x, 1.0 - uv.y) * uGrid;          // display pixel coords, y down
  vec2 cell = floor(px) + 0.5;
  vec2 f = fract(px);
  vec2 suv = vec2(cell.x / uGrid.x, 1.0 - cell.y / uGrid.y);

  // twin frame, sampled per display pixel when it's big, filtered when it's small
  vec3 a = texture(tA, mix(uv, suv, 0.5), uMipBias).rgb;
  vec3 b = texture(tB, mix(uv, suv, 0.5), uMipBias).rgb;
  vec3 col = mix(a, b, uSwap);

  // paint out cursor: lit in the twin's own pixels while the blink is on
  vec2 cp = px - uCursorBox.xy;
  float inBox = step(0.0, cp.x) * step(cp.x, uCursorBox.z) * step(0.0, cp.y) * step(cp.y, uCursorBox.w);
  col = mix(col, vec3(0.93, 0.95, 0.97), inBox * uCursor);

  vec3 lin = toLinear(col) * uBrightness;

  // subpixel mask: R, G, B stripes in each pixel, with a gap and lit rows
  float third = 1.0 / 3.0;
  vec3 stripe = vec3(
    step(uGap, f.x) * step(f.x, third - uGap),
    step(third + uGap, f.x) * step(f.x, 2.0 * third - uGap),
    step(2.0 * third + uGap, f.x) * step(f.x, 1.0 - uGap));
  float row = step(uRows.x, f.y) * step(f.y, uRows.y);
  vec3 masked = lin * stripe * row * uGain + lin * uGlassGlow;

  // detail: the mask fades out as a display pixel shrinks on screen, so it never shimmers
  float fw = max(fwidth(px.x), fwidth(px.y));
  float detail = 1.0 - smoothstep(uDetail.x, uDetail.y, fw);
  vec3 c = mix(lin, masked, detail);

  // glass: a soft pool of light, sheen, rim and Fresnel
  vec2 d = (uv - 0.5) * vec2(1.6, 1.0) - uPoolCentre * vec2(1.6, 1.0) * 0.5;
  float pool = exp(-dot(d, d) / (2.0 * uPoolSigma * uPoolSigma));
  c *= mix(uPoolRange.x, uPoolRange.y, pool);
  vec3 V = normalize(-vView);
  float fres = pow(1.0 - clamp(dot(normalize(vNormalV), V), 0.0, 1.0), uFresnelPow);
  vec2 e = min(uv, 1.0 - uv) * vec2(1.6, 1.0);
  float rim = 1.0 - smoothstep(0.0, uRimWidth, min(e.x, e.y));
  c += vec3(0.85, 0.9, 1.0) * (uSheen + fres * 0.08 + rim * uRim * 40.0 * 0.025);
  c += vec3(1.0, 0.86, 0.62) * pool * 0.012;

  gl_FragColor = vec4(c, length(vView));               // linear light, distance in alpha
}`;

// ---------- post ----------

const quadVert = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const cocFrag = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tScene;
uniform float uFocus, uAperture, uMaxPx;
float coc(float z) { return clamp(uAperture * abs(z - uFocus) / max(z, 1e-3) * 1000.0, 0.0, uMaxPx); }
void main() {
  float z = texture(tScene, vUv).a;
  gl_FragColor = vec4(texture(tScene, vUv).rgb, coc(z));
}`;

const dofFrag = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tCoc;     // rgb scene, a = CoC in px
uniform vec2 uTexel;
uniform int uTaps;
const float GOLDEN = 2.39996323;
void main() {
  vec4 centre = texture(tCoc, vUv);
  float r0 = centre.a;
  vec3 acc = centre.rgb; float wsum = 1.0;
  for (int i = 1; i < 256; i++) {
    if (i >= uTaps) break;
    float fi = float(i);
    float r = sqrt(fi / float(uTaps)) * r0;
    vec2 o = vec2(cos(fi * GOLDEN), sin(fi * GOLDEN)) * r;
    vec4 s = texture(tCoc, vUv + o * uTexel);
    // a sample spills in only as far as its own blur disc reaches
    float w = clamp(s.a - r + 1.0, 0.0, 1.0);
    acc += s.rgb * w; wsum += w;
  }
  gl_FragColor = vec4(acc / wsum, r0);
}`;

const brightFrag = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tSrc; uniform float uThreshold;
void main() {
  vec3 c = texture(tSrc, vUv).rgb;
  gl_FragColor = vec4(max(c - uThreshold, 0.0), 1.0);   // per channel, so colour holds
}`;

const blurFrag = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tSrc; uniform vec2 uDir;
void main() {
  vec3 c = texture(tSrc, vUv).rgb * 0.227027;
  c += (texture(tSrc, vUv + uDir * 1.384615).rgb + texture(tSrc, vUv - uDir * 1.384615).rgb) * 0.316216;
  c += (texture(tSrc, vUv + uDir * 3.230769).rgb + texture(tSrc, vUv - uDir * 3.230769).rgb) * 0.070270;
  gl_FragColor = vec4(c, 1.0);
}`;

const finalFrag = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tDof, tBloom, tScene;
uniform int uMode;          // 0 final, 1 scene, 2 depth, 3 coc, 4 dof, 5 bloom
uniform float uExposure, uShoulder, uVignette, uGrain, uBloom, uTime;
uniform vec2 uNearFar; uniform float uMaxPx; uniform float uFocusZ;
vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 shoulder(vec3 c) { return c / (1.0 + uShoulder * c); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  if (uMode == 1) { gl_FragColor = vec4(toSrgb(shoulder(texture(tScene, vUv).rgb)), 1.0); return; }
  if (uMode == 2) {
    float z = texture(tScene, vUv).a;
    // around the focus: mid grey at the focus, lighter nearer, darker farther
    float g = clamp(0.5 + (uFocusZ - z) / uNearFar.y, 0.0, 1.0);
    gl_FragColor = vec4(vec3(g), 1.0); return;
  }
  if (uMode == 3) {
    float k = texture(tDof, vUv).a / uMaxPx;           // dof target keeps CoC in alpha
    vec3 sharp = vec3(0.06, 0.02, 0.16), soft = vec3(0.86, 0.26, 0.38);
    gl_FragColor = vec4(toSrgb(mix(sharp, soft, sqrt(k))), 1.0); return;
  }
  if (uMode == 4) { gl_FragColor = vec4(toSrgb(shoulder(texture(tDof, vUv).rgb)), 1.0); return; }
  if (uMode == 5) { gl_FragColor = vec4(toSrgb(texture(tBloom, vUv).rgb * uBloom * 4.0), 1.0); return; }
  vec3 c = texture(tDof, vUv).rgb + texture(tBloom, vUv).rgb * uBloom;
  c *= exp2(uExposure);
  c = shoulder(c);
  vec2 q = vUv - 0.5;
  c *= 1.0 - uVignette * dot(q, q) * 2.2;
  c = toSrgb(c);
  c += (hash(vUv * 1920.0 + fract(uTime * 13.7) * 100.0) - 0.5) * uGrain;
  gl_FragColor = vec4(c, 1.0);
}`;

const MODES = { final: 0, scene: 1, depth: 2, coc: 3, dof: 4, bloom: 5 };

function shader(frag, uniforms, vert = quadVert) {
  const inScene = vert !== quadVert; // scene objects need the depth test; full-screen passes don't
  return new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag, uniforms,
    depthTest: inScene, depthWrite: inScene, toneMapped: false,
  });
}

function rt(w, h, filter = THREE.LinearFilter) {
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    minFilter: filter, magFilter: filter, depthBuffer: true });
}

const ease = (x) => x * x * (3 - 2 * x);

function cameraAt(cam, t, duration) {
  // ease the whole move in and out, then follow a Catmull-Rom spline through
  // the keys, so the camera never stops at a key
  const k = cam.keys;
  const tt = duration * ease(Math.min(1, Math.max(0, t / duration)));
  let i = 0;
  while (i < k.length - 2 && tt > k[i + 1].t) i++;
  const u = Math.min(1, Math.max(0, (tt - k[i].t) / (k[i + 1].t - k[i].t)));
  const at = (j) => k[Math.min(k.length - 1, Math.max(0, j))];
  const cr = (f) => {
    const p0 = at(i - 1)[f], p1 = at(i)[f], p2 = at(i + 1)[f], p3 = at(i + 2)[f];
    return p1.map((_, d) => {
      const a = p0[d], b = p1[d], c = p2[d], e2 = p3[d];
      return 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - e2) * u * u + (-a + 3 * b - 3 * c + e2) * u * u * u);
    });
  };
  return { at: cr("at"), look: cr("look"), focus: cr("focus") };
}

export async function createStage(canvas, graph, { base = "" } = {}) {
  const [W, H] = graph.clock.size;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, alpha: false });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0x000000, 1);

  const loader = new THREE.TextureLoader();
  const load = (f) => new Promise((ok, no) => loader.load(base + f, (tx) => {
    tx.colorSpace = THREE.NoColorSpace;
    tx.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tx.generateMipmaps = true;
    tx.minFilter = THREE.LinearMipmapLinearFilter;
    ok(tx);
  }, undefined, no));
  const twin = P(graph, "material", "twin");
  const textures = await Promise.all(twin.keys.map((k) => load(k.file)));

  // the scene: the display in a dark room, a bezel behind it
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(graph.camera.fov, W / H, 0.02, 20);
  const u = {
    tA: { value: textures[0] }, tB: { value: textures[1] ?? textures[0] }, uSwap: { value: 0 },
    uMipBias: { value: 0 }, uGrid: { value: new THREE.Vector2() }, uGap: { value: 0 }, uRows: { value: new THREE.Vector2() },
    uGain: { value: 0 }, uGlassGlow: { value: 0 }, uDetail: { value: new THREE.Vector2() }, uBrightness: { value: 1 },
    uCursorBox: { value: new THREE.Vector4() }, uCursor: { value: 0 }, uPoolCentre: { value: new THREE.Vector2() },
    uPoolSigma: { value: 0.4 }, uPoolRange: { value: new THREE.Vector2() }, uFresnelPow: { value: 4 },
    uSheen: { value: 0 }, uRim: { value: 0 }, uRimWidth: { value: 0.01 },
  };
  const display = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H),
    shader(displayFrag, u, displayVert));
  scene.add(display);
  const bezelMat = shader(/* glsl */ `precision highp float; in vec2 vUv; in vec3 vView; in vec3 vNormalV;
    void main(){ gl_FragColor = vec4(vec3(0.012), length(vView)); }`, {}, displayVert);
  const bezel = new THREE.Mesh(new THREE.BoxGeometry(SCREEN_W + 0.05, SCREEN_H + 0.05, 0.04), bezelMat);
  bezel.position.z = -0.021;
  scene.add(bezel);
  // a far wall, so the background has a distance in alpha too
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), bezelMat);
  wall.position.z = -4;
  scene.add(wall);

  // post
  const sceneRT = rt(W, H), cocRT = rt(W, H), dofRT = rt(W, H);
  const qW = Math.round(W / 4), qH = Math.round(H / 4);
  const bloomA = rt(qW, qH), bloomB = rt(qW, qH);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const qScene = new THREE.Scene(); qScene.add(quad);
  const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const cocM = shader(cocFrag, { tScene: { value: sceneRT.texture }, uFocus: { value: 1 }, uAperture: { value: 0 }, uMaxPx: { value: 20 } });
  const dofM = shader(dofFrag, { tCoc: { value: cocRT.texture }, uTexel: { value: new THREE.Vector2(1 / W, 1 / H) }, uTaps: { value: 64 } });
  const brightM = shader(brightFrag, { tSrc: { value: dofRT.texture }, uThreshold: { value: 1 } });
  const blurM = shader(blurFrag, { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } });
  const finalM = shader(finalFrag, {
    tDof: { value: dofRT.texture }, tBloom: { value: bloomA.texture }, tScene: { value: sceneRT.texture },
    uMode: { value: 0 }, uExposure: { value: 0 }, uShoulder: { value: 0 }, uVignette: { value: 0 }, uGrain: { value: 0 },
    uBloom: { value: 0 }, uTime: { value: 0 }, uNearFar: { value: new THREE.Vector2() }, uMaxPx: { value: 20 }, uFocusZ: { value: 1 },
  });
  const pass = (mat, target) => { quad.material = mat; renderer.setRenderTarget(target); renderer.render(qScene, qCam); };

  let g = graph;
  function apply(t) {
    const m = (id) => P(g, "material", id);
    const keys = m("twin").keys;
    u.uSwap.value = keys.length > 1 && t >= keys[1].t ? 1 : 0;
    u.uMipBias.value = m("twin").mipBias;
    u.uGrid.value.set(...m("pixels").grid);
    const mk = m("mask");
    u.uGap.value = mk.gap; u.uRows.value.set(...mk.rows); u.uGain.value = mk.gain; u.uGlassGlow.value = mk.glassGlow;
    u.uDetail.value.set(m("detail").fadeFrom, m("detail").fadeTo);
    u.uBrightness.value = m("mix").brightness * m("paint").backlight;
    const cb = m("cursor");
    u.uCursorBox.value.set(...cb.box);
    // the cursor only exists once the log line has landed
    const since = t - (keys[1]?.t ?? 0);
    const phase = ((since % cb.period) + cb.period) % cb.period;
    u.uCursor.value = since < 0 ? 0 : phase < cb.on ? 1 : Math.max(0, 1 - (phase - cb.on) / cb.afterglow);
    const pl = m("pool");
    u.uPoolCentre.value.set(...pl.centre); u.uPoolSigma.value = pl.sigma; u.uPoolRange.value.set(...pl.range);
    u.uFresnelPow.value = m("fresnel").power;
    const gl = m("glass");
    u.uSheen.value = gl.sheen; u.uRim.value = gl.rim; u.uRimWidth.value = gl.rimWidth;

    const c = cameraAt(g.camera, t, g.clock.duration);
    camera.fov = g.camera.fov; camera.updateProjectionMatrix();
    camera.position.set(...c.at); camera.lookAt(...c.look);
    camera.updateMatrixWorld();
    // focus distance: along the view axis to the focus point
    const fp = new THREE.Vector3(...c.focus).applyMatrix4(camera.matrixWorldInverse);
    const p = (id) => P(g, "post", id);
    cocM.uniforms.uFocus.value = fp.length();
    finalM.uniforms.uFocusZ.value = fp.length();
    cocM.uniforms.uAperture.value = p("coc").aperture;
    cocM.uniforms.uMaxPx.value = p("coc").maxPx;
    finalM.uniforms.uMaxPx.value = p("coc").maxPx;
    dofM.uniforms.uTaps.value = p("dof").taps;
    brightM.uniforms.uThreshold.value = p("bloom").threshold;
    finalM.uniforms.uBloom.value = p("bloom").intensity;
    const f = p("final");
    Object.assign(finalM.uniforms.uExposure, { value: f.exposure });
    finalM.uniforms.uShoulder.value = f.shoulder;
    finalM.uniforms.uVignette.value = f.vignette;
    finalM.uniforms.uGrain.value = f.grain;
    finalM.uniforms.uTime.value = t;
    finalM.uniforms.uNearFar.value.set(0, p("depth").range);
  }

  /** Draw the frame at t seconds. `pass` picks what reaches the canvas. */
  function renderFrame(t, { pass: which = "final" } = {}) {
    apply(t);
    renderer.setRenderTarget(sceneRT);
    renderer.clear();
    renderer.render(scene, camera);
    pass(cocM, cocRT);
    pass(dofM, dofRT);
    // bloom: bright parts at quarter size, blurred a few times, per channel
    pass(brightM, bloomA);
    const bp = P(g, "post", "bloom");
    for (let i = 0; i < bp.passes; i++) {
      blurM.uniforms.tSrc.value = bloomA.texture; blurM.uniforms.uDir.value.set(bp.radius / qW, 0); pass(blurM, bloomB);
      blurM.uniforms.tSrc.value = bloomB.texture; blurM.uniforms.uDir.value.set(0, bp.radius / qH); pass(blurM, bloomA);
    }
    finalM.uniforms.uMode.value = MODES[which];
    pass(finalM, null);
    renderer.getContext().finish();
  }

  return {
    renderFrame,
    setGraph(next) { g = next; },
    size: [W, H],
    passes: Object.keys(MODES),
  };
}
