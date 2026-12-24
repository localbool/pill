// Procedural reaction clips for any Pill Pal combo.
import * as THREE from './vendor/three.module.js';

export const CLIPS = [
  { id: 'idle', name: 'Idle', key: '1' },
  { id: 'spawn', name: 'Spawn', key: '2' },
  { id: 'thinking', name: 'Thinking', key: '3' },
  { id: 'tool', name: 'Tool call', key: '4' },
  { id: 'post', name: 'Board post', key: '5' },
  { id: 'approval', name: 'Needs approval', key: '6' },
  { id: 'merged', name: 'PR merged', key: '7' },
  { id: 'error', name: 'Error', key: '8' },
];
const DUR = {
  spawn: 1.0, thinking: 2.8, tool: 1.05, post: 1.0, approval: 3.0, merged: 1.6, error: 1.2,
  // click reactions (one-shot, then idle)
  click_hop: 0.78,
  click_hop_2: 0.88,
  click_twirl: 1.16,
  click_twirl_ccw: 1.16,
  click_wave: 0.86,
  click_curious: 0.94,
  click_boop: 0.76,
  click_busy: 0.74,
  click_eager: 0.96,
  click_reduced: 0.62,
};

/** The click reactions: one is picked at random on each click (pickClickClip). */
export const CLICK_CLIPS = Object.freeze(['click_hop', 'click_hop_2', 'click_twirl', 'click_twirl_ccw', 'click_wave', 'click_curious', 'click_boop', 'click_busy', 'click_eager', 'click_reduced']);
/** How many equal-weight click groups there are (0 hop, 1 wave/tilt, 2 boop, 3 twirl, 4 state-aware). */
export const CLICK_GROUPS = 5;

/**
 * A click reaction, picked at random across the five groups with equal weight, never the group
 * `lastGroup` (an integer 0..4) twice in a row. Pure: `rng` gives the randomness.
 * Group 4 follows what the pal is doing: a startled peek while thinking or at a tool, an eager
 * double-hop while it needs approval, a twist-hop otherwise.
 */
export function pickClickClip(steady = 'idle', lastGroup = null, rng = Math.random) {
  const draw = (n) => Math.min(n - 1, Math.max(0, Math.floor(rng() * n)));
  const avoid = Number.isInteger(lastGroup) && lastGroup >= 0 && lastGroup < CLICK_GROUPS;
  let group = avoid ? draw(CLICK_GROUPS - 1) : draw(CLICK_GROUPS);
  if (avoid && group >= lastGroup) group++;
  let clip;
  if (group === 0) clip = 'click_hop';
  else if (group === 1) clip = draw(2) ? 'click_curious' : 'click_wave';
  else if (group === 2) clip = 'click_boop';
  else if (group === 3) clip = draw(2) ? 'click_twirl_ccw' : 'click_twirl';
  else clip = steady === 'thinking' || steady === 'tool' ? 'click_busy' : steady === 'approval' ? 'click_eager' : 'click_hop_2';
  return { clip, group };
}
const AMBER = new THREE.Color('#FFB23E');
const CORAL = new THREE.Color('#FF5A47');

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeOut = (x) => 1 - Math.pow(1 - clamp01(x), 3);
const easeInOut = (x) => { x = clamp01(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const bump = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin(((t - a) / (b - a)) * Math.PI));
const gauss = (t, c, w) => Math.exp(-(((t - c) / w) ** 2));
// hold envelope: in over `i`, out over `o`
const env = (t, d, i = 0.4, o = 0.45) => Math.min(easeOut(t / i), easeOut((d - t) / o));

const FACES = {
  beans: { eye: 'bean', mouth: 'smile' },
  happy: { eye: 'up', mouth: 'smile' },
  curious: { eye: 'bean', browL: { dy: 0.026, rot: 0.22 }, browR: { dy: 0.004, rot: -0.04 }, mouth: 'o' },
  focused: { eye: 'bean', squash: 0.56, mouth: 'neutral' },
  wink: { eyeL: 'bean', eyeR: 'up', mouth: 'cat' },
  sleepy: { eye: 'down', mouth: 'smallsmile' },
  bright: { eye: 'bean', scale: 1.17, mouth: 'grin' },
  catsmile: { eye: 'bean', mouth: 'cat' },
  neutral: { eye: 'bean', mouth: 'neutral' },
  // reaction faces
  lookup: { eye: 'bean', mouth: 'smallsmile', lookX: 0.75, lookY: 0.9 },
  focus: { eye: 'bean', squash: 0.6, mouth: 'neutral' },
  wonder: { eyeL: 'bean', eyeR: 'bean', sL: 0.86, sR: 1.08, browR: { dy: 0.028, rot: -0.2 }, mouth: 'o' },
  lowered: { eye: 'bean', squash: 0.78, lookY: -0.7, browL: { dy: -0.004, rot: -0.3 }, browR: { dy: -0.004, rot: -0.3 }, mouth: 'neutral' },
  startled: { eye: 'bean', scale: 0.8, mouth: 'o' },
};
function faceSpec(id) {
  const f = FACES[id] || FACES.beans;
  return {
    eyeL: f.eyeL || f.eye, eyeR: f.eyeR || f.eye,
    sL: f.sL || f.scale || 1, sR: f.sR || f.scale || 1,
    squash: f.squash || 1, browL: f.browL || null, browR: f.browR || null,
    mouth: f.mouth, lookX: f.lookX || 0, lookY: f.lookY || 0, blink: 0, wake: 1,
  };
}

const NUM = ['y', 'rotX', 'rotY', 'rotZ', 'sy', 'glow', 'arm'];

export class Animator {
  constructor(pal, opts = {}) {
    this.pal = pal;
    this.clip = 'idle';
    this.t = 0;
    this.time = Math.random() * 10;
    this.nextBlink = 2 + Math.random() * 3;
    this.blinkT = -1;
    this.reduced = !!opts.reduced;
    this.prev = null;
    /** The clip blended out of (while blendT < 1). */
    this.prevClip = null;
    this.blendT = 1;
    this.queue = [];
    this.pointer = { x: 0, y: 0, active: false };
    this.glowBase = 0.22;
    this.frozen = false;
  }

  // Deterministic mode for captures: settle into idle at a fixed phase, hold the idle pose still and
  // stop random blinks. Clips played while frozen still run, then return to the same still pose.
  freeze(on, phase = 0) {
    this.frozen = !!on;
    if (!on) { this.nextBlink = this.time + 2 + Math.random() * 3; return; }
    this.seed(phase);
  }

  seed(phase = 0) {
    this.clip = 'idle'; this.t = 0; this.queue = [];
    this.prev = null; this.blendT = 1;
    this.time = phase;
    this.blinkT = -1; this.nextBlink = this.frozen ? Infinity : phase + 2 + Math.random() * 3;
    this.pointer.active = false;
  }

  play(id, delay = 0) {
    if (delay > 0) { this.queue.push({ id, at: this.time + delay }); return; }
    this.prevClip = this.clip;
    if (id === 'idle') {
      this.clip = 'idle'; this.t = 0;
      // still (reduced motion): no blend to run out, the settled pose straight away
      if (this.reduced) { this.prev = null; this.blendT = 1; }
      else { this.prev = this.pose || null; this.blendT = 0; }
      return;
    }
    this.prev = this.pose || null; this.blendT = 0;
    this.clip = id; this.t = 0;
  }

  get busy() { return this.clip !== 'idle' || this.queue.length > 0 || this.blendT < 1; }

  compute() {
    const c = this.clip, t = this.t, d = DUR[c] || 1;
    const p = { y: 0, rotX: 0, rotY: 0, rotZ: 0, sy: 1, glow: 0, arm: 0, face: null, glowColor: null, ring: -1, sparks: -1, wake: 1 };
    // idle layer
    const T = this.time;
    const breathe = this.reduced ? 0 : Math.sin((T / 3.6) * Math.PI * 2);
    p.sy = 1 + 0.012 * breathe;
    p.y = 0.004 * (breathe * 0.5 + 0.5);
    p.arm = Math.sin(T * 1.7) * 0.5;
    if (c === 'spawn') {
      if (t < 0.34) { const k = t / 0.34; p.y = 0.75 * (1 - k * k); p.sy = 1.08; p.wake = 0; p.face = 'closed'; }
      else {
        const u = t - 0.34;
        p.sy = 1 - 0.2 * Math.exp(-7 * u) * Math.cos(u * 22);
        p.y = Math.max(0, 0.05 * Math.exp(-6 * u) * Math.sin(u * 18));
        p.wake = u < 0.12 ? 0 : Math.min(1.35, easeOut((u - 0.12) / 0.14) * 1.35) - Math.max(0, (u - 0.26) * 1.4) * 0.35 * (u < 0.5 ? 1 : 0);
        p.wake = u > 0.5 ? 1 : Math.max(0, p.wake);
        p.face = u < 0.12 ? 'closed' : null;
      }
      const sc = t < 0.34 ? 0.72 + 0.28 * easeOut(t / 0.34) : 1;
      p.scale = sc;
    }
    if (c === 'thinking') {
      const e = env(t, d, 0.5, 0.4);
      p.rotZ = -0.12 * e; p.rotY = 0.12 * e;
      p.face = e > 0.3 ? 'lookup' : null;
      p.glow = (0.35 + 0.3 * Math.sin(t * Math.PI * 2 / 0.9)) * e;
    }
    if (c === 'tool') {
      p.rotX = 0.17 * bump(t, 0.02, 0.36) + 0.06 * bump(t, 0.4, 0.62);
      p.y += -0.012 * bump(t, 0.02, 0.36);
      p.sy *= 1 - 0.05 * bump(t, 0.02, 0.2);
      p.face = t < d - 0.15 ? 'focus' : null;
      p.glow = 1.6 * gauss(t, 0.24, 0.1) + 0.9 * gauss(t, 0.5, 0.1) + 0.45 * gauss(t, 0.74, 0.1);
      p.arm = 6 * Math.sin(t * 28) * bump(t, 0.05, 0.6);
    }
    if (c === 'post') {
      p.rotX = 0.13 * bump(t, 0.04, 0.27) + 0.11 * bump(t, 0.32, 0.56);
      p.y += 0.035 * bump(t, 0.04, 0.27);
      p.face = t < d - 0.1 ? 'happy' : null;
      p.ring = clamp01((t - 0.08) / 0.85);
      p.glow = 0.5 * gauss(t, 0.2, 0.12);
    }
    if (c === 'approval') {
      const e = env(t, d, 0.45, 0.5);
      p.y += 0.06 * e + 0.008 * Math.sin(t * 4) * e;
      p.rotZ = 0.09 * e * Math.sin(t * 2.2 + 0.6);
      p.rotX = -0.04 * e;
      p.face = e > 0.25 ? 'wonder' : null;
      p.glowColor = AMBER; p.glowMix = e;
      p.glow = (0.55 + 0.4 * Math.sin(t * Math.PI * 2 / 1.4)) * e;
    }
    if (c === 'merged') {
      const hop = bump(t, 0.12, 0.56);
      p.y += 0.24 * hop;
      p.sy *= t < 0.12 ? 1 - 0.14 * bump(t, 0, 0.12) : t < 0.56 ? 1 + 0.06 * hop : 1 - 0.12 * bump(t, 0.56, 0.7);
      p.rotY = TAU * easeInOut((t - 0.14) / 0.42);
      p.rotZ = 0.11 * Math.sin((t - 0.7) * 22) * Math.exp(-3.5 * Math.max(0, t - 0.7)) * (t > 0.7 ? 1 : 0);
      p.face = t < d - 0.12 ? 'happy' : null;
      p.sparks = t > 0.42 ? clamp01((t - 0.42) / 1.05) : -1;
      p.glow = 0.9 * bump(t, 0.3, 1.1);
      p.arm = 4 * Math.sin(t * 20) * bump(t, 0.6, 1.3);
    }
    if (c === 'error') {
      p.sy *= 1 - 0.1 * bump(t, 0, 0.18);
      const u = Math.max(0, t - 0.14);
      p.rotY = 0.24 * Math.exp(-3.2 * u) * Math.sin(u * 2 * Math.PI * 3.2) * (t > 0.14 ? 1 : 0);
      p.rotX = 0.06 * env(t, d, 0.2, 0.35);
      p.face = t < d - 0.12 ? (t < 0.16 ? 'startled' : 'lowered') : null;
      p.glowColor = CORAL; p.glowMix = env(t, d, 0.1, 0.4);
      p.glow = -0.75 * env(t, d, 0.15, 0.4) + 0.6 * gauss(t, 0.22, 0.08) + 0.3 * gauss(t, 0.62, 0.1);
    }
    if (c === 'click_hop') {
      // squish and hop: anticipation crouch, snappy spring hop, damped elastic landing and a ground ring
      if (t < 0.11) {
        const k = bump(t, 0, 0.11);
        p.sy *= 1 - 0.22 * k;
        p.rotX = 0.09 * k;
        p.face = 'happy';
      } else if (t < 0.46) {
        const hop = bump(t, 0.11, 0.46);
        p.y += 0.22 * hop;
        p.sy *= 1 + 0.11 * bump(t, 0.11, 0.34);
        p.rotZ = -0.10 * hop;
        p.rotX = -0.05 * hop;
        p.arm = 5.5 * Math.sin((t - 0.11) * 24) * hop;
        p.face = 'happy';
      } else {
        const u = t - 0.46;
        p.sy *= 1 - 0.17 * Math.exp(-8.5 * u) * Math.cos(u * 24);
        p.rotZ = 0.06 * Math.exp(-7 * u) * Math.sin(u * 18);
        p.face = t < d - 0.09 ? 'happy' : null;
      }
      if (t >= 0.44) p.ring = clamp01((t - 0.44) / 0.34);
      p.glow = 0.72 * gauss(t, 0.26, 0.16);
    }
    if (c === 'click_hop_2') {
      // a higher, joyful twist-hop with a playful wink
      if (t < 0.10) {
        const k = bump(t, 0, 0.10);
        p.sy *= 1 - 0.25 * k;
        p.rotX = 0.10 * k;
        p.face = 'wink';
      } else if (t < 0.52) {
        const hop = bump(t, 0.10, 0.52);
        p.y += 0.25 * hop;
        p.sy *= 1 + 0.13 * bump(t, 0.10, 0.38);
        p.rotY = -0.58 * hop;
        p.rotZ = 0.15 * hop;
        p.arm = 7 * Math.sin((t - 0.10) * 26) * hop;
        p.face = 'wink';
      } else {
        const u = t - 0.52;
        p.sy *= 1 - 0.19 * Math.exp(-8 * u) * Math.cos(u * 24);
        p.rotZ = -0.09 * Math.exp(-6.5 * u) * Math.sin(u * 18);
        p.face = t < d - 0.09 ? 'wink' : null;
      }
      if (t >= 0.50) p.ring = clamp01((t - 0.50) / 0.36);
      p.glow = 0.95 * gauss(t, 0.28, 0.18);
    }
    if (c === 'click_twirl' || c === 'click_twirl_ccw') {
      // spin and sparkle: a crouch, a 360 degree spin-hop, an elastic settle and a burst of sparks
      const dir = c === 'click_twirl_ccw' ? -1 : 1;
      if (t < 0.10) {
        p.sy *= 1 - 0.20 * bump(t, 0, 0.10);
        p.face = 'bright';
      } else if (t < 0.60) {
        const hop = bump(t, 0.10, 0.60);
        p.y += 0.25 * hop;
        p.sy *= 1 + 0.09 * hop;
        p.rotY = dir * TAU * easeInOut((t - 0.10) / 0.48);
        p.rotZ = dir * 0.08 * hop;
        p.arm = 6 * Math.sin((t - 0.10) * 24) * hop;
        p.face = 'happy';
      } else {
        const u = t - 0.60;
        p.sy *= 1 - 0.16 * Math.exp(-7.5 * u) * Math.cos(u * 24);
        p.rotZ = dir * 0.11 * Math.exp(-5 * u) * Math.sin(u * 20);
        p.face = t < d - 0.10 ? 'happy' : null;
      }
      p.sparks = t > 0.30 ? clamp01((t - 0.30) / 0.80) : -1;
      p.glow = 1.05 * bump(t, 0.14, 0.90);
    }
    if (c === 'click_wave') {
      // leans in for a friendly double wave and a wink
      const e = env(t, d, 0.14, 0.22);
      p.y += 0.045 * bump(t, 0.05, 0.44);
      p.rotX = 0.11 * e;
      p.rotZ = 0.15 * e * Math.cos(t * 5.2);
      p.rotY = -0.18 * e;
      p.sy *= 1 + 0.04 * bump(t, 0.06, 0.36);
      p.arm = 8 * Math.sin(t * 25) * env(t, d, 0.10, 0.20);
      p.face = t < d - 0.10 ? 'wink' : null;
      p.glow = 0.60 * e;
    }
    if (c === 'click_curious') {
      // a playful double head-tilt
      const e = env(t, d, 0.14, 0.22);
      p.rotZ = 0.19 * bump(t, 0.04, 0.46) - 0.15 * bump(t, 0.44, 0.84);
      p.rotY = -0.24 * e;
      p.sy *= 1 + 0.05 * bump(t, 0.08, 0.50);
      p.face = t < d - 0.10 ? 'curious' : null;
      p.glow = 0.55 * e;
    }
    if (c === 'click_boop') {
      // boop: no jump, feet planted on the edge; a plush squash and a jelly wobble
      if (t < 0.09) {
        const k = easeOut(t / 0.09);
        p.sy *= 1 - 0.23 * k;
        p.rotZ = -0.06 * k;
      } else {
        const u = t - 0.09;
        p.sy *= 1 - 0.22 * Math.exp(-6.2 * u) * Math.cos(u * 21);
        p.rotZ = 0.16 * Math.exp(-5.2 * u) * Math.sin(u * 17);
        p.rotX = 0.06 * Math.exp(-6 * u) * Math.cos(u * 14);
      }
      p.ring = clamp01((t - 0.04) / 0.58);
      p.face = t < d - 0.09 ? 'wink' : null;
      p.glow = 0.65 * gauss(t, 0.18, 0.16);
    }
    if (c === 'click_busy') {
      // busy (thinking, at a tool): a startled peek at you, a reassuring double nod and wink, back to work
      if (t < 0.18) {
        const k = bump(t, 0, 0.18);
        p.y += 0.055 * k;
        p.sy *= 1 + 0.08 * k;
        p.rotY = -0.28 * easeOut(t / 0.16);
        p.face = 'startled';
      } else {
        // the clip's own envelope, about 1 by t = 0.18: the turn holds through the change of phase, no snap back
        const e = env(t, d, 0.08, 0.20);
        p.rotY = -0.26 * e;
        p.rotX = 0.15 * bump(t, 0.20, 0.42) + 0.11 * bump(t, 0.40, 0.60);
        p.sy *= 1 - 0.06 * bump(t, 0.22, 0.40);
        p.face = t < d - 0.10 ? 'wink' : null;
      }
      p.glow = 0.55 * gauss(t, 0.24, 0.16);
    }
    if (c === 'click_eager') {
      // needs approval: an eager double-hop and an amber halo pulse
      const h1 = bump(t, 0.06, 0.36);
      const h2 = bump(t, 0.40, 0.76);
      p.y += 0.13 * h1 + 0.20 * h2;
      p.sy *= 1 - 0.14 * bump(t, 0, 0.07) + 0.08 * h1 - 0.14 * bump(t, 0.35, 0.42) + 0.10 * h2 - 0.12 * bump(t, 0.75, 0.90);
      p.rotZ = -0.09 * h1 + 0.10 * h2;
      p.arm = 6 * Math.sin(t * 24) * (h1 + h2);
      p.face = t < d - 0.10 ? 'bright' : null;
      p.glowColor = AMBER; p.glowMix = env(t, d, 0.08, 0.22);
      p.glow = 0.95 * (h1 * 0.7 + h2);
    }
    if (c === 'click_reduced') {
      // reduced motion: nothing moves; a warm smile and a soft halo
      p.face = t < d - 0.08 ? 'happy' : null;
      p.glow = 0.65 * env(t, d, 0.10, 0.24);
    }
    if (this.reduced) {
      p.y = 0; p.rotX = 0; p.rotY = 0; p.rotZ = 0; p.sy = 1; p.scale = 1; p.arm = 0; p.sparks = -1;
      if (p.ring >= 0) p.ring = -1;
    }
    return p;
  }

  update(dt) {
    if (this.frozen && this.clip === 'idle' && !this.queue.length && this.blendT >= 1) dt = 0;
    this.time += dt;
    this.t += dt;
    if (this.queue.length) {
      const due = this.queue.filter((q) => q.at <= this.time);
      if (due.length) { this.queue = this.queue.filter((q) => q.at > this.time); this.play(due[due.length - 1].id); }
    }
    if (this.clip !== 'idle' && this.t >= (DUR[this.clip] || 1)) { this.play('idle'); }
    let p = this.compute();
    if (this.blendT < 1 && this.prev) {
      this.blendT = Math.min(1, this.blendT + dt / 0.12);
      const k = easeOut(this.blendT);
      for (const n of NUM) {
        let a = this.prev[n];
        if (n === 'rotY') a = ((a % TAU) + TAU + Math.PI) % TAU - Math.PI; // unwrap a finished spin
        p[n] = a + (p[n] - a) * k;
      }
    }
    this.pose = p;
    this.apply(p, dt);
  }

  apply(p, dt) {
    const pal = this.pal;
    pal.root.position.y = p.y;
    pal.pivot.rotation.set(p.rotX, p.rotY + (pal.yaw || 0), p.rotZ - pal.lean);
    const sc = p.scale || 1;
    pal.squash.scale.set(sc / Math.sqrt(p.sy), sc * p.sy, sc / Math.sqrt(p.sy));
    if (pal.syncGlyph) pal.syncGlyph(sc, p.sy);
    // arms
    pal.arms.forEach((a, i) => {
      const side = i ? 1 : -1;
      a.position.y = pal.armBase[i].y + 0.008 * p.arm * 0.2 + (this.reduced ? 0 : 0.004 * Math.sin(this.time * 2 + i));
      a.rotation.z = side * ((pal.armTilt ?? 0.28) + 0.06 * Math.sin(p.arm));
    });
    // face
    let blink = 0;
    const blinkGap = this.reduced ? 8 : 0;
    if (this.blinkT >= 0) { this.blinkT += dt; blink = bump(this.blinkT, 0, 0.16); if (this.blinkT > 0.16) this.blinkT = -1; }
    else if (!this.frozen && this.time > this.nextBlink) { this.blinkT = 0; this.nextBlink = this.time + Math.max(blinkGap, 3 + Math.random() * 3.5); }
    let fid = p.face || pal.expr;
    let f;
    if (fid === 'closed') { f = faceSpec('beans'); f.eyeL = f.eyeR = 'down'; f.mouth = 'smallsmile'; }
    else f = faceSpec(fid);
    if (!p.face && fid === pal.expr) blink = Math.max(blink, 0); else if (p.face) blink = 0;
    f.blink = blink;
    f.wake = p.wake;
    if (!p.face && this.pointer.active && !this.reduced) { f.lookX += this.pointer.x * 0.8; f.lookY += this.pointer.y * 0.6; }
    f.lookX = Math.round(f.lookX * 50) / 50; f.lookY = Math.round(f.lookY * 50) / 50;
    pal.applyFace(f);
    // glyph
    const base = this.glowBase;
    const col = pal.glow.color.clone();
    if (p.glowColor) col.lerp(p.glowColor, p.glowMix ?? 1);
    pal.setGlow(base + p.glow * (base > 0.5 ? 0.6 : 1), col);
    if (pal.crownSprite) { const bob = this.reduced ? 0 : 0.012 * Math.sin(this.time * 2.2); for (const o of pal.crownSprite) o.position.y = pal.crownBase + bob + (o.isPointLight ? -0.02 : 0); }
    // suspended core: slow drift inside the frosted cavity
    if (pal.coreG) {
      pal.coreG.rotation.y = this.reduced ? 0 : 0.2 * Math.sin(this.time * 0.8);
      pal.coreHolder.position.y = pal.coreBaseY + (this.reduced ? 0 : 0.005 * Math.sin(this.time * 1.5));
    }
    // ground: contact, penumbra and floor bounce follow the hop
    pal.updateGround(Math.max(0, p.y));
    // board-post ring
    if (p.ring >= 0 && p.ring < 1) { pal.ring.visible = true; const k = easeOut(p.ring); pal.ring.scale.setScalar(0.5 + 1.9 * k); pal.ringMat.opacity = 0.9 * (1 - p.ring); }
    else pal.ring.visible = false;
    // sparks
    for (const s of pal.sparks) {
      if (p.sparks < 0) { s.visible = false; continue; }
      const k = p.sparks, v = s.userData.v;
      s.visible = true;
      s.position.set(v.x * k * 0.9, 0.62 + v.y * k * 0.7 - 0.9 * k * k, v.z * k);
      s.scale.setScalar(0.07 * (1 - k * 0.6));
      s.material.opacity = k < 0.15 ? k / 0.15 : 1 - easeOut((k - 0.4) / 0.6);
      s.material.rotation = k * 3;
    }
  }
}
const TAU = Math.PI * 2;
