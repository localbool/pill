// What the checks of the app's small motion (Wave N9d) run in the page: the Chrome suite (n9d-subtle-motion-browser), its
// pictures (n9d-subtle-motion-shots) and Safari's engine (webkit-qa/n9d-motion). Each is source, put in every document
// before the app's own scripts, or read as an expression.

/**
 * Notes every animation the engine starts (`id: "n9d"`): on what, its frames, its time, in `__n9d`; and every one the
 * browser refused, in `__n9dRefused` (the engine lets a refusal go: here it is told).
 */
export const RECORD = `
  globalThis.__PILL_MOTION__ = true;
  window.__n9d = [];
  window.__n9dRefused = [];
  (() => {
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (k, o) {
      const said = o && o.id === 'n9d' && { on: String(this.getAttribute('class') || this.tagName), tag: this.tagName, pseudo: o.pseudoElement || null, kf: k, fill: o.fill, ms: o.duration, easing: String(o.easing || ''), t: performance.now() };
      try {
        const a = orig.call(this, k, o);
        if (said) window.__n9d.push(said);
        return a;
      } catch (e) {
        if (said) window.__n9dRefused.push({ ...said, why: String(e) });
        throw e;
      }
    };
  })();
`;

/**
 * Time that can be held: `__hold(act)` runs `act` and holds every motion it starts on the first frame one is there (how
 * many), `__seek(share)` puts them all at one moment, a share of the longest's time (what each is), as a member's screen
 * has them then: a fade half as long as the move beside it is over half way. `__let()` lets them go on. The short timers
 * a way out waits on are held with them, and the engine's own run at a twentieth until they are held: an engine drawing
 * a frame in 100ms (WebKit with no GPU) would have a 100ms fade over before it was looked at.
 */
export const HOLD = `
  globalThis.__PILL_MOTION__ = true;
  (() => {
    const real = window.setTimeout.bind(window);
    window.__held = null;
    window.setTimeout = (fn, ms, ...a) => (window.__held && ms > 30 && ms < 1500 ? (window.__held.push(() => fn(...a)), 0) : real(fn, ms, ...a));
    window.__finite = () => document.getAnimations().filter((a) => a.effect && Number.isFinite(Number(a.effect.getComputedTiming().endTime)) && a.playState !== 'finished');
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (k, o) {
      const a = animate.call(this, k, o);
      if (window.__held && o && o.id === 'n9d') a.playbackRate = 0.05;
      return a;
    };
    window.__hold = (act) => new Promise((done) => {
      window.__held = [];
      act();
      let n = 0;
      const look = () => {
        const on = __finite();
        for (const a of on) a.pause();
        if (on.length && n > 1) return done(on.length);
        if (++n > 40) return done(0);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    window.__seek = (share) => {
      const said = [];
      const all = __finite();
      const whole = Math.max(1, ...all.map((a) => Number(a.effect.getComputedTiming().endTime)).filter((ms) => ms <= 600));
      for (const a of all) {
        a.pause();
        const t = a.effect.getComputedTiming();
        a.currentTime = Math.min(whole * share, Number(t.endTime) * 0.9999);
        const el = a.effect.target;
        const props = [...new Set(a.effect.getKeyframes().flatMap((k) => Object.keys(k)))].filter((p) => !['offset', 'easing', 'composite', 'computedOffset'].includes(p));
        said.push((el?.getAttribute?.('class') || el?.tagName || '?').slice(0, 60) + (a.effect.pseudoElement || '') + ' ' + props.join('+') + ' ' + Math.round(t.endTime) + 'ms' + (a.id ? ' #' + a.id : ''));
      }
      return said;
    };
    window.__let = () => { for (const a of __finite()) (a.playbackRate = 1), a.play(); const h = window.__held || []; window.__held = null; for (const f of h) f(); return true; };
  })();
`;

/** Nothing of a motion left on the page. */
export const CLEAN = `(() => {
  const left = [...document.querySelectorAll('[data-u-glide], [data-u-glide-at], [data-u-leave]')].map((e) => e.className || e.tagName);
  const running = document.getAnimations().filter((a) => a.id === 'n9d' && a.playState !== 'finished').length;
  const set = [...document.querySelectorAll('.app.r27, .app.r27 > *, .u-seg, .seg, [aria-expanded], .cl-h, .me')].filter((e) => e.style.translate || e.style.scale || e.style.transform || e.style.clipPath || e.style.willChange || e.style.getPropertyValue('--_glide')).map((e) => e.className);
  return { left, running, set, ok: !left.length && !running && !set.length };
})()`;

/**
 * Where a switch's knob stands now against its track, px from the track's own edges (`l`, `r`: under 0 is out of it):
 * `.u-switch > i`, its place, and the stretch under a press, how far its `::after` stands to the right of it, wherever
 * that is said from. The track in a row (`.u-toggle`, a finger's) is drawn on the
 * box's end edge.
 */
export const knob = (sw) => `(() => {
  const s = ${sw}, r = s.getBoundingClientRect(), n = (v) => parseFloat(v) || 0;
  const i = s.querySelector(':scope > i'), k = i.getBoundingClientRect(), after = getComputedStyle(i, '::after'), t = n(after.left) + n(after.translate);
  const own = getComputedStyle(s, '::after'), drawn = own.content !== 'none' && own.backgroundColor !== 'rgba(0, 0, 0, 0)';
  const left = r.left + (drawn ? n(own.left) : 0), wide = drawn ? n(own.width) : r.width;
  return { l: Math.min(k.left, k.left + t) - left, r: left + wide - Math.max(k.right, k.right + t), x: k.left - left, stretch: t };
})()`;
