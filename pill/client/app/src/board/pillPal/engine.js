// The one offscreen Pill Pal renderer: a single WebGLRenderer, scene, camera and lights for every
// avatar on the page, shared by the still pictures (createEngine, below) and the live stages
// (live.js), so a page holds one WebGL context however many bots it shows. A snapshot builds the bot (pal.js, verbatim from the approved Studio), holds
// it in the Studio's frozen idle pose (anim.js), renders it into the lower-left of the shared
// drawing buffer, copies that into a 2D canvas, and hands back a PNG. The bot is disposed right
// after the next one renders (so the shader programs both use stay compiled), or once the queue
// has been quiet a moment: no geometry, material or texture outlives its picture.
//
// Lighting, environment, tone mapping and framing are the Studio's stage.js (Ink Vinyl look),
// with one change: the stage is transparent, so the picture sits on the avatar's own surface.
import * as THREE from './vendor/three.module.js';
import { Pal, Y0 } from './pal.js';
import { Animator } from './anim.js';
import { SMALL, WIN_A, WIN_B } from './cut';

const SMALL_EYES = SMALL.eyeK;
export const WINDOWS = { A: WIN_A, B: WIN_B };

function archTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 384;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 256, 384);
  g.fillStyle = '#fff';
  g.beginPath(); g.moveTo(16, 376); g.lineTo(16, 128); g.arc(128, 128, 112, Math.PI, 0); g.lineTo(240, 376); g.closePath(); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function studioEnvironment(renderer) {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.155, 0.15), side: THREE.BackSide }));
  env.add(room);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(18, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.42, 0.4, 0.37) }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -2.5; env.add(floor);
  const panel = (w, h, pos, intensity, tint = '#ffffff', map = null) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(intensity), map, side: THREE.DoubleSide });
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    p.position.copy(pos); p.lookAt(0, 0.4, 0); env.add(p); return p;
  };
  panel(4.2, 6.3, new THREE.Vector3(5.5, 3.6, 6.5), 4.2, '#fff4e6', archTexture());
  panel(1.1, 7, new THREE.Vector3(-7.5, 2.2, 2.5), 2.6, '#e8f0ff');
  panel(9, 9, new THREE.Vector3(0, 9, 0), 1.25, '#ffffff');
  panel(6, 2.2, new THREE.Vector3(-1.5, 2.5, -8), 2.4, '#ffffff');
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(env, 0.10);
  pmrem.dispose();
  env.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } });
  return rt;
}

// Framing: one portrait window the camera fills, the whole bot from the floor under its feet to over its hat
// (Window A) or over its Crown Halo (Window B), seen from a little to the right and above (az, el). There is
// no head crop: a small pal is the same whole figure, drawn with the small cut (dress, below).
// A jaunty bot leans about its feet: the window centres on where its middle has leaned to, so neither the
// feet nor the hat run off a side. An upright bot's is 0.
export function framePortrait(camera, pal, win, az, el, aspect) {
  // A bot taller than the window (a tall hat, or its halo over it) grows the window from the floor, keeping
  // its shape: the feet stay on the edge and nothing is cut at the top. The contour's ink is allowed for.
  const reach = (win === WIN_B ? (pal.glyphTop ?? pal.headTop ?? 1.3) : (pal.headTop ?? 1.3)) + Y0 + 0.05 + 0.0088 * (pal.opts?.ink || 1);
  const k = Math.max(1, (reach - win.bottom) / (win.top - win.bottom));
  const top = win.bottom + (win.top - win.bottom) * k;
  const cy = (top + win.bottom) / 2;
  const hh = (top - win.bottom) / 2;
  const hw = (win.width * k) / 2;
  pal.holder.updateMatrixWorld(true);
  const mid = pal.pivot.localToWorld(new THREE.Vector3(0, cy, 0));
  const cx = Math.abs(mid.x) < 1e-6 ? 0 : mid.x;
  const vf = THREE.MathUtils.degToRad(camera.fov);
  const hf = 2 * Math.atan(Math.tan(vf / 2) * aspect);
  const d = Math.max(hh / Math.tan(vf / 2), hw / Math.tan(hf / 2));
  camera.position.set(cx + Math.sin(az) * Math.cos(el) * d, cy + Math.sin(el) * d, Math.cos(az) * Math.cos(el) * d);
  camera.lookAt(cx, cy, 0);
}

/**
 * Dresses a bot for its cut. `halo`: the Crown Halo shows (Window B); otherwise it and its light on the floor
 * are off. `small`: the small cut's larger eyes and no mouth (its heavier ink is a Pal option, set when it is
 * built). `edge`: it stands on a 2D edge (a composer, a card), so only a tight contact shadow is kept: the
 * wide penumbra would be cut off by the stage's bottom edge.
 */
export function dress(pal, { halo = false, small = false, edge = false } = {}) {
  if (pal.glyphG) pal.glyphG.visible = !!halo;
  if (!halo && pal.floorGlow) pal.floorGlowK = 0;
  if (edge) pal.ground.scale.set(0.82, 1, 0.3);
  if (small) {
    for (const e of pal.eyes) e.g.scale.setScalar(SMALL_EYES);
    pal.mouth.visible = false;
  }
}

/** A WebGL2 context of our own, or null: no context means the SVG capsule stays, and nothing is logged. */
function context(canvas) {
  try {
    return canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
  } catch {
    return null;
  }
}

// A renderer with no GPU behind it: every frame it draws is the page's own CPU time.
const SOFTWARE = /swiftshader|subzero|llvmpipe|lavapipe|softpipe|software|basic render|mesa offscreen/i;

/**
 * Whether the context draws in software (SwiftShader, llvmpipe, Apple's or Microsoft's software
 * renderer). The renderer's name from RENDERER where the browser gives it (Firefox, Safari), else from
 * WEBGL_debug_renderer_info (Chrome masks RENDERER as "WebKit WebGL"). No probe context is made: the
 * page keeps its one.
 */
export function softwareGL(gl) {
  try {
    let name = String(gl.getParameter(gl.RENDERER) || '');
    if (!name || /^webkit webgl$/i.test(name.trim())) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    }
    return SOFTWARE.test(name);
  } catch {
    return false;
  }
}

// The cost probe: a fixed, shader-heavy pass into a COST_PX square, timed to a one-pixel read back. A GPU
// runs it in about half a millisecond (an M4 Max: 0.4 to 0.6ms); SwiftShader on a 4-core server takes 21 to
// 33ms (Chrome for Testing 159 and Chrome 151 on boat.dev, Dec 2026). Past COST_MS twice in a row (a GPU busy
// with the page's own raster can be slow once) the renderer is read as slow, whatever it is called.
//
// A slow reading is provisional: a real GPU busy with something else (a session restore, a game, a local
// model) can read slow for a while. It holds for the context it was taken on, and the next context made
// measures again: a fast reading clears it for good (a fast GPU does not turn slow), and a second slow one at
// least COST_CONFIRM_MS after the first confirms it, so later contexts skip the probe until COST_RECHECK_MS
// has passed. The probe never runs while the page is hidden (its GPU's timing then says nothing).
//
// The tradeoff, on purpose: a genuinely low-tier GPU that takes over COST_MS for this pass (budget
// integrated or mobile parts, about 20 times slower than an M4 Max) keeps the still pictures, as SwiftShader
// does: a live stage there would cost every frame of the page. A name the renderer gives (softwareGL) is
// never provisional.
const COST_PX = 512;
const COST_ITERS = 96;
const COST_MS = 10;
const COST_CONFIRM_MS = 5000;
const COST_RECHECK_MS = 5 * 60_000;
/**
 * What the probe has found: null (nothing yet), or { slow, first (when the slow streak began), at (the last
 * reading), confirmed }. A fast verdict is kept; a slow one is provisional until confirmed.
 */
let verdict = null;
let probes = 0;
/** The last probe's timings, in ms, as used and as measured (the tests read them). */
let costMs = [];
let costRaw = [];

/** One measurement on `gl`: true (slow), false (fast) or null (no answer). Raw WebGL, everything given back. */
function measureCost(gl) {
  let result = null;
  const made = [];
  try {
    const shader = (type, src) => {
      const sh = gl.createShader(type);
      made.push(() => gl.deleteShader(sh));
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const vs = shader(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}');
    const fs = shader(gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float;uniform float k;out vec4 o;void main(){vec2 p=gl_FragCoord.xy*k;float a=0.0;for(int i=0;i<${COST_ITERS};i++){a+=sin(p.x+a)*cos(p.y-a*0.5);p+=vec2(0.013,0.021);}o=vec4(fract(a),0.0,0.0,1.0);}`);
    const pr = gl.createProgram();
    made.push(() => gl.deleteProgram(pr));
    gl.attachShader(pr, vs);
    gl.attachShader(pr, fs);
    gl.linkProgram(pr);
    const rb = gl.createRenderbuffer();
    made.push(() => gl.deleteRenderbuffer(rb));
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, COST_PX, COST_PX);
    const fb = gl.createFramebuffer();
    made.push(() => gl.deleteFramebuffer(fb));
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
    gl.useProgram(pr);
    gl.uniform1f(gl.getUniformLocation(pr, 'k'), 0.05);
    const px = new Uint8Array(4);
    const pass = (n) => {
      gl.viewport(0, 0, n, n);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    // one pixel first: the compile and link land here, not in the timing
    pass(1);
    costMs = [];
    costRaw = [];
    let slow = true;
    for (let i = 0; i < 2 && slow; i++) {
      let t0 = performance.now();
      pass(1);
      const base = performance.now() - t0;
      t0 = performance.now();
      pass(COST_PX);
      const raw = performance.now() - t0 - base;
      // the tests may stand in a timing (a slow GPU, then a fast one) for the one measured
      const hook = globalThis.__PILL_TEST__ ? globalThis.__pillPalProbe : null;
      const ms = typeof hook === 'function' ? Number(hook(raw)) : raw;
      costRaw.push(Math.round(raw * 10) / 10);
      costMs.push(Math.round(ms * 10) / 10);
      slow = ms > COST_MS;
    }
    result = slow;
  } catch {
    // no answer: the name decides
    result = null;
  } finally {
    try {
      gl.useProgram(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      for (const free of made.reverse()) free();
    } catch { /* a lost context */ }
  }
  return result;
}

/**
 * Whether the context is a software renderer by what it costs, not by its name: an anti-fingerprinting
 * build (BetterChromium's `--fingerprint`, say) names a made-up GPU ("Mesa Intel UHD Graphics 620") while
 * SwiftShader draws, and the name alone lets the stages run live on the CPU. Called for each new context,
 * before three holds it (the probe's raw WebGL would otherwise unsettle three's state).
 */
export function slowGL(gl) {
  const now = performance.now();
  // a fast GPU stays fast
  if (verdict && !verdict.slow) return false;
  if (verdict?.confirmed && now - verdict.at < COST_RECHECK_MS) return true;
  // a hidden page's GPU timing says nothing: decided by what is known, measured on the next context made while shown
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return !!verdict?.confirmed;
  // a lost context reads back at once: it would latch "fast for good"
  if (gl.isContextLost?.()) return null;
  probes++;
  const slow = measureCost(gl);
  if (slow === null || gl.isContextLost?.()) return !!verdict?.confirmed;
  if (!slow) {
    verdict = { slow: false, first: now, at: now, confirmed: false };
    return false;
  }
  const first = verdict?.slow ? verdict.first : now;
  verdict = { slow: true, first, at: now, confirmed: !!verdict?.confirmed || now - first >= COST_CONFIRM_MS };
  return true;
}
/**
 * A confirmed slow verdict still within its recheck window: no context need be made to learn it (live.js mounts
 * no stage on it, as on a software renderer found by name). A provisional one is not held: a context is made
 * and measured again.
 */
export const costHeld = () => Boolean(verdict?.confirmed && performance.now() - verdict.at < COST_RECHECK_MS);
/** The cost probe's verdict and last timings (for the tests). */
export const costStats = () => ({ slow: verdict ? verdict.slow : null, confirmed: !!verdict?.confirmed, probes, ms: costMs.slice(), raw: costRaw.slice() });

/** The renderer's settings, the Studio's environment and the Ink Vinyl lights, in a scene of their own. */
function stage(renderer) {
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  scene.background = null;
  const envRT = studioEnvironment(renderer);
  scene.environment = envRT.texture;
  // the Ink Vinyl look's lights (stage.js setLook('ink')), positions fixed
  scene.environmentIntensity = 0.24;
  const key = new THREE.DirectionalLight('#FFF0E2', 1.7); key.position.set(2.6, 4.2, 4.2);
  const fill = new THREE.DirectionalLight('#DCE6FF', 0.42); fill.position.set(-3.6, 1.0, 2.4);
  const rim = new THREE.DirectionalLight('#FFF4EA', 1.05); rim.position.set(-2.8, 2.6, -3.8);
  const hemi = new THREE.HemisphereLight('#FFF6EA', '#6E6458', 0.55);
  scene.add(key, fill, rim, hemi);
  return { scene, envRT, hemi };
}

// ---------- the shared core: one context, renderer, scene, camera and lights ----------
let shared = null;

function makeCore() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2;
  const gl = context(canvas);
  if (!gl) return null;
  const c = { canvas, gl, renderer: null, scene: null, camera: null, hemi: null, envRT: null, bw: 2, bh: 2, lost: false, retired: false, refs: 0, users: new Set(), soft: false, softBy: null };
  // by name (sticky), else by cost (provisional: see slowGL)
  if (softwareGL(gl)) { c.soft = true; c.softBy = 'name'; } else if (slowGL(gl)) { c.soft = true; c.softBy = 'cost'; }
  const giveBack = () => { try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already gone */ } };
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    c.lost = true;
    if (shared === c) shared = null;
    if (!c.retired) for (const u of [...c.users]) u();
  }, false);
  try {
    c.renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true, premultipliedAlpha: true });
    // No synchronous shader logs: three reads every program's and shader's info log on its first use
    // (getProgramInfoLog, getShaderInfoLog), and each read waits on the compile in the GPU process, on the
    // page's main thread (650ms at a turn's start on software GL). The pal's shaders are fixed and tested.
    c.renderer.debug.checkShaderErrors = false;
  } catch {
    c.retired = true;
    giveBack();
    return null;
  }
  // Everything after the renderer can still fail (a shader the driver refuses, the environment's
  // render targets): the renderer and the context are given back, not left for the collector.
  try {
    const set = stage(c.renderer);
    c.scene = set.scene; c.envRT = set.envRT; c.hemi = set.hemi;
  } catch {
    c.retired = true;
    try { c.renderer.dispose(); } catch { /* a lost context */ }
    giveBack();
    return null;
  }
  c.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 40);
  /** KHR_parallel_shader_compile: programs compile in the GPU process while the page goes on (warm, below). */
  try { c.parallel = !!gl.getExtension('KHR_parallel_shader_compile'); } catch { c.parallel = false; }
  /** Grows the drawing buffer to hold a w by h picture in its lower left. */
  c.ensure = (w, h = w) => {
    if (w > c.bw || h > c.bh) { c.bw = Math.max(c.bw, w); c.bh = Math.max(c.bh, h); c.renderer.setSize(c.bw, c.bh, false); }
  };
  /**
   * Compiles every program `holder` needs (its clips' props too, shown or not) ahead of its first frame:
   * with KHR_parallel_shader_compile the GPU process compiles them while the page goes on, and the promise
   * settles once they are linked, so no frame (and no turn's start) waits on a compile. Without it, the
   * programs are asked for now and the first frame comes a task later. It never rejects.
   */
  c.warm = (holder) => {
    try {
      if (c.parallel) return c.renderer.compileAsync(holder, c.camera, c.scene).then(() => true, () => false);
      // No parallel compile (SwiftShader, some drivers): the programs are asked for now, in this task, and the
      // first frame comes in a later one. (compileAsync itself would warn that the extension is missing.)
      c.renderer.compile(holder, c.camera, c.scene);
      return new Promise((done) => setTimeout(() => done(true), 0));
    } catch {
      return Promise.resolve(false);
    }
  };
  /**
   * Draws the scene with only `holder` showing into the lower-left w by h, then copies it into `ctx`.
   * `aspect`: the camera's, when the picture is a view offset of a frame of another shape (a jump's headroom).
   */
  c.draw = (holder, theme, w, h, ctx, aspect = w / h) => {
    for (const ch of c.scene.children) if (ch.userData.pal) ch.visible = ch === holder;
    c.hemi.groundColor.set(theme === 'light' ? '#B9B3A6' : '#6E6458');
    c.camera.aspect = aspect; c.camera.updateProjectionMatrix();
    c.ensure(w, h);
    c.renderer.setViewport(0, 0, w, h); c.renderer.setScissor(0, 0, w, h); c.renderer.setScissorTest(true);
    c.renderer.render(c.scene, c.camera);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(canvas, 0, c.bh - h, w, h, 0, 0, w, h);
  };
  c.dispose = () => {
    c.retired = true;
    if (shared === c) shared = null;
    try { c.envRT.dispose(); c.renderer.dispose(); } catch { /* a lost context */ }
    // after renderer.dispose(), so three's own context-lost handler is gone and says nothing
    if (!c.lost) giveBack();
  };
  return c;
}

/**
 * The shared core, made on first use (null: no WebGL2 here). `onLost` runs if the browser takes the
 * context back. Every acquire is paired with a releaseCore; the last release gives the context back.
 */
export function acquireCore(onLost) {
  if (typeof document === 'undefined') return null;
  if (!shared || shared.lost || shared.retired) shared = makeCore();
  const c = shared;
  if (!c) return null;
  c.refs++;
  if (onLost) c.users.add(onLost);
  return c;
}
export function releaseCore(c, onLost) {
  if (!c) return;
  if (onLost) c.users.delete(onLost);
  c.refs = Math.max(0, c.refs - 1);
  if (c.refs === 0 && !c.retired) c.dispose();
}

export function createEngine(opts = {}) {
  let lost = false;
  let retired = false;
  const onLost = () => { lost = true; if (!retired && opts.onLost) opts.onLost(); };
  const core = acquireCore(onLost);
  if (!core) return null;
  const { scene, camera } = core;
  let held = null; // the last bot drawn, kept until the next one has drawn
  let quiet = 0;

  const drop = (pal) => { scene.remove(pal.holder); pal.dispose(); };
  const settle = () => { clearTimeout(quiet); quiet = setTimeout(() => { if (held) { drop(held); held = null; } }, 1500); };

  return {
    get lost() { return lost || core.lost; },
    /**
     * Draws one bot: `combo` and `harness` from traits.ts, `theme` dark | light, `w` by `h` the portrait
     * picture in device pixels, `win` the framing window (A, or B with the halo), `halo` the Crown Halo,
     * `small` the small cut, `badge` the mark's scale, `live` a brighter halo, `yaw` its turn, `edge` the
     * tight contact shadow. A PNG blob.
     */
    render(spec) {
      if (lost || core.lost) return Promise.reject(new Error('context lost'));
      const theme = spec.theme === 'light' ? 'light' : 'dark';
      const pal = new Pal(spec.combo, { look: 'ink', harness: spec.harness || null, theme, state: spec.live ? 'active' : 'idle', ink: spec.small ? SMALL.ink : 1 });
      pal.shadowBase = theme === 'dark' ? 0.55 : 0.32;
      scene.add(pal.holder);
      pal.holder.userData.pal = true;
      pal.setBadgeScale(spec.badge || 1.3);
      const halo = !!spec.halo && !spec.small && !!pal.glyphG;
      dress(pal, { halo, small: !!spec.small, edge: !!spec.edge });
      const anim = new Animator(pal, { reduced: true });
      anim.glowBase = spec.live ? 0.92 : 0.22;
      anim.freeze(true, 0);
      pal.yaw = spec.yaw || 0;
      anim.update(0);
      const w = Math.max(8, Math.round(spec.w));
      const h = Math.max(8, Math.round(spec.h));
      framePortrait(camera, pal, halo ? WIN_B : WIN_A, 0.16, 0.1, w / h);
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      core.draw(pal.holder, theme, w, h, out.getContext('2d'));
      if (held) drop(held);
      held = pal;
      settle();
      return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'));
    },
    /** What the GPU holds now (for the tests: nothing piles up across bots). */
    info() {
      const m = core.renderer.info.memory;
      return { geometries: m.geometries, textures: m.textures, programs: (core.renderer.info.programs || []).length, held: held ? 1 : 0 };
    },
    /** Frees its bot and its hold on the core; the last hold gives the WebGL context back at once. */
    dispose() {
      retired = true;
      clearTimeout(quiet);
      if (held) { try { drop(held); } catch { /* a lost context */ } held = null; }
      releaseCore(core, onLost);
    },
  };
}
