// The setup guide in Windows' High Contrast (`forced-colors: active`), which paints every fill one colour: a choice made,
// the step shown, a switch that is on, how far along the guide is and the edge of a button, a chip or a field were lost
// (itm_01MAHZYGQ4GG15WCJYGVW7K3NA). There each control takes the system's own colours, as the kit's do
// (high-contrast-forced-colors.test.mjs); what holds others keeps the browser's and takes a frame. Never by an outline
// (no-focus-outline.css takes those off whatever has the focus), never outside the media query, nothing moved. Read from
// the stylesheet, then (CHROME set) from the running app: every control of every scene, at rest, focused and pointed at, with
// the app's mode the system's and against it (Pill starts Dark whatever the system's: a tone of its own left under the
// system's ink then reads as nothing, and one that matches it hides).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODES, VIEWS, wait } from "./high-contrast-forced-colors-shots.mjs";
import { SCENES, clear, openGuide, openScene } from "./onboarding-forced-colors-shots.mjs";

const J = JSON.stringify;
const live = !!process.env.CHROME;
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/onboarding/onboarding.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const BLOCK = /@media \(forced-colors: active\) \{[\s\S]*?\n\}/g;
const forced = (css.match(BLOCK) ?? []).join("\n");

/** Split at the commas outside brackets. */
function split(list) {
  const out = [""];
  let depth = 0;
  for (const ch of list) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && !depth) out.push("");
    else out[out.length - 1] += ch;
  }
  return out.map((s) => s.trim());
}
/** Every plain selector a list stands for, its `:is(…)` written out. */
function expand(list) {
  return split(list).flatMap((sel) => {
    const from = sel.indexOf(":is(");
    if (from < 0) return [sel];
    let to = from + 4;
    for (let depth = 1; depth; to++) depth += sel[to] === "(" ? 1 : sel[to] === ")" ? -1 : 0;
    return split(sel.slice(from + 4, to - 1)).flatMap((one) => expand(sel.slice(0, from) + one + sel.slice(to)));
  });
}
const RULES = [...forced.matchAll(/(?<=[{}])\s*([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ on: expand(m[1].trim()), body: m[2] }));

test("under forced colors the guide names the system's colours alone, and only there; no outline", () => {
  assert.equal(css.match(BLOCK)?.length, 1);
  assert.ok(RULES.length > 20, `${RULES.length} rules read`);
  assert.doesNotMatch(forced, /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color-mix)\(/i);
  assert.doesNotMatch(forced, /outline/);
  assert.doesNotMatch(css.replace(BLOCK, ""), /forced-color|\b(?:Canvas|CanvasText|ButtonFace|ButtonText|ButtonBorder|Highlight|HighlightText|GrayText|Field|FieldText)\b/);
});

test("only a control opts out of the forced colors, never what holds others", () => {
  const LEAF = /^(?:(?:button)?\.onb-(?:btn|ib|chip|seg|st|sw|in|mr|rl)\b|button:hover$|\.btn\b|\.chip\b|select\b|\.sel-v\b|i\b|\[data-slot="segmented-control-item"\]|\[aria-current="true"\])/;
  const out = RULES.filter((r) => /forced-color-adjust:none/.test(r.body)).flatMap((r) => r.on);
  assert.ok(out.length > 12, `${out.length} opt out`);
  for (const sel of out) assert.match(sel.split(/[\s>]+/).at(-1), LEAF, sel);
  assert.doesNotMatch(forced, /forced-color-adjust:(?!none)/);
});

test("a frame's 1px comes out of its own padding, and no control changes its size", () => {
  const framed = RULES.filter((r) => /(?:^|;)border:/.test(r.body));
  assert.ok(framed.length >= 11);
  for (const r of framed) assert.match(r.body, /padding:|position:absolute;inset:0/, r.on.join());
  // Padding alone only where it shrinks what is painted inside a box that stands (`content-box`): the live test holds the box.
  const clipped = RULES.filter((r) => /background-clip:content-box/.test(r.body));
  assert.deepEqual(clipped.flatMap((r) => r.on), ['.onb .onb-mini .onb-rl[aria-current="true"]']);
  for (const r of clipped) assert.doesNotMatch(r.body, /(?:^|;)(?:(?:min-|max-)?(?:width|height)|margin|font|gap)[\w-]*:/);
  for (const r of RULES.filter((x) => !framed.includes(x) && !clipped.includes(x))) assert.doesNotMatch(r.body, /(?:^|;)(?:(?:min-|max-)?(?:width|height)|padding|margin|font|gap)[\w-]*:/, r.on.join());
});

const CLEAR = "rgba(0, 0, 0, 0)";
const HAIR = (colour) => `${colour} 0px 0px 0px 1px inset`;
const OFF = `:is(:disabled, [aria-disabled="true"], [data-disabled])`;
const ITEM = `[data-slot="segmented-control-item"]`;
/** What each control is held to, the first it matches: [its selector in `.onb`, fill, ink, edge, a switch's knob]. */
const HELD = (s) => {
  const face = [s.ButtonFace, s.ButtonText, HAIR(s.ButtonBorder)], made = [s.Highlight, s.HighlightText, "none"], bare = [CLEAR, s.ButtonText, "none"], dead = [s.ButtonFace, s.GrayText, HAIR(s.GrayText)], gone = [CLEAR, s.GrayText, "none"];
  return [
    [`.onb-btn.q${OFF}`, ...gone],
    [`.onb-btn${OFF}`, ...dead],
    [".onb-btn.pri", ...made],
    [".onb-btn.q", ...bare],
    [".onb-btn", ...face],
    [`.onb-cpr .onb-snd${OFF}`, ...dead],
    [".onb-cpr .onb-snd", ...made],
    [":is(.onb-menu-b, .onb-sbh .onb-ib, .onb-cpr .onb-ib)", ...bare],
    [`.onb-ib${OFF}`, ...dead],
    [".onb-ib", ...face],
    [`.onb-chip${OFF}`, ...gone],
    ['.onb-chip[aria-pressed="true"]', ...made],
    [".onb-chip", ...face],
    [".onb-seg", s.Canvas, null, HAIR(s.ButtonBorder)],
    [`:is(.onb-seg, .onb-opts) > ${ITEM}[aria-checked="true"]${OFF}`, s.GrayText, s.Canvas, "none"],
    [`:is(.onb-seg, .onb-opts) > ${ITEM}${OFF}`, ...gone],
    [`.onb-seg > ${ITEM}[aria-checked="true"]`, ...made],
    [`.onb-seg > ${ITEM}`, ...bare],
    [`.onb-opts > ${ITEM}[aria-checked="true"]`, ...made],
    [`.onb-opts > ${ITEM}`, ...bare],
    ['.onb-st[aria-current="step"]', ...made],
    [".onb-st", ...bare],
    [`.onb-sw[aria-checked="true"]${OFF}`, s.GrayText, null, "none", s.Canvas],
    [`.onb-sw${OFF}`, s.ButtonFace, null, HAIR(s.GrayText), s.GrayText],
    ['.onb-sw[aria-checked="true"]', s.Highlight, null, "none", s.HighlightText],
    [".onb-sw", s.ButtonFace, null, HAIR(s.ButtonBorder), s.ButtonText],
    [`.onb-in${OFF}`, s.Field, s.GrayText, HAIR(s.GrayText)],
    [".onb-in", s.Field, s.FieldText, HAIR(s.ButtonBorder)],
    [".onb-lanes > i.c", s.Highlight, null, `${s.Highlight} 0px 0px 0px 1px`],
    [":is(.onb-lanes > i.d, .onb-who .trk > i.k)", s.CanvasText, null, HAIR(s.CanvasText)],
    [":is(.onb-lanes, .onb-who .trk) > i", CLEAR, null, HAIR(s.CanvasText)],
    ['.onb-mini :is(.onb-mr[aria-current="page"], .onb-rl[aria-current="true"], .onb-dock [aria-current="true"])', ...made],
    [`.onb-hx .btn.pri.dng${OFF}`, ...dead],
    [".onb-hx .btn.pri.dng", ...made],
    [`.onb-pairw .ppab .btn.ton${OFF}`, ...dead],
    [".onb-pairw .ppab .btn.ton", ...face],
    [`:is(.onb-hx, .onb-pairw) .btn${OFF}`, ...dead],
    [":is(.onb-hx, .onb-pairw) .btn.pri", ...made],
    [":is(.onb-hx, .onb-pairw) .btn", ...face],
    ['.onb-hx .pks .chip[aria-pressed="true"]', ...made],
    [".onb-hx .pks .chip", ...face],
    [`.onb-hx .sel.hx-sel > select${OFF}`, s.Field, s.GrayText, HAIR(s.GrayText)],
    [".onb-hx .sel.hx-sel > select", s.Field, s.FieldText, HAIR(s.ButtonBorder)],
    [`.onb-hx .stf .sel > select${OFF}`, s.Field, s.GrayText, HAIR(s.GrayText)],
    [".onb-hx .stf .sel > select", s.Field, s.FieldText, HAIR(s.ButtonBorder)],
    [`.onb-hx .sel > select${OFF} ~ .sel-v`, CLEAR, s.GrayText, "none"],
    [".onb-hx .sel > .sel-v", CLEAR, s.FieldText, "none"],
  ];
};
/** What holds others: its own frame (top, right, bottom, left), the browser's colours for it and all inside. */
const ALL = "1px 1px 1px 1px";
const FRAMES = [
  ...[".onb-hr.open", ".onb-pairw", ".onb-ck .sub.onb-hx", ".onb-relay", ".onb-prompt", ".onb-pairw .ppa", ".onb-pairw .pplk .pcm", ".onb-cp", ".onb-ask:not(.done)", ".onb-menu", ".onb-msg.me"].map((sel) => [sel, ALL]),
  [".onb-sheet-in", "1px 1px 0px 1px"],
  [".onb-solo .onb-phone", "6px 6px 6px 6px"],
];
/** The app's own controls in the guide's panels, and the miniature's that answer a mouse: pointed at where they stand. */
const POINTED = /\.btn|\.pks|select|\.onb-snd/;

/** Every state a control has, most of which no scene is in, set down in the step's own pane. */
const item = (attrs) => `<button type="button" role="radio" data-slot="segmented-control-item" ${attrs}><svg class="onb-ic s"></svg><span>Choice</span><small>Why</small></button>`;
const items = ['aria-checked="true"', 'aria-checked="false"', 'aria-checked="false" aria-disabled="true"', 'aria-checked="true" aria-disabled="true"', 'aria-checked="false" data-disabled', 'aria-checked="true" disabled'].map(item).join("");
const each = (tag, cls, states) => states.map((a) => `<${tag} type="${tag === "input" ? "text" : "button"}" class="${cls}" ${a}>${tag === "input" ? "" : "<span>Word</span></button>"}`).join("");
const SHUT = ["", "disabled", 'aria-disabled="true"'];
const STATES = `<div id="hc-states" style="display:grid;gap:8px;justify-items:start">${[
  ...["onb-btn", "onb-btn pri", "onb-btn q", "onb-btn sm", "onb-ib"].map((c) => each("button", c, SHUT)),
  each("button", "onb-chip", [...SHUT, 'aria-pressed="true"', 'aria-pressed="false"']),
  `<div class="onb-seg">${items}</div>`, `<div class="onb-opts">${items}</div>`, `<div class="onb-opts two">${items}</div>`,
  each("button", "onb-st", ["", 'aria-current="step"']),
  each("button", "onb-sw", ["false", "true"].flatMap((c) => SHUT.map((a) => `role="switch" aria-checked="${c}" ${a}`))),
  each("input", "onb-in", ['placeholder="Name"', "disabled"]),
  `<div class="onb-lanes"><i class="d"></i><i class="c"></i><i></i></div>`,
].map((x) => `<div>${x}</div>`).join("")}</div>`;

const PROBE = `(() => {
  const sys = (c) => { const e = document.createElement('i'); e.style.cssText = 'forced-color-adjust:none;color:' + c; document.body.append(e); const v = getComputedStyle(e).color; e.remove(); return v; };
  // As it is seen: dimmed by whatever holds it too.
  const seen = (e) => { let o = 1; for (let x = e; x && !x.matches('.onbw'); x = x.parentElement) o *= Number(getComputedStyle(x).opacity); return String(o); };
  const paint = (e) => { const s = getComputedStyle(e), knob = e.matches('.onb-sw') ? getComputedStyle(e, '::after').backgroundColor : null; return { bg: s.backgroundColor, ink: s.color, shadow: s.boxShadow, opacity: seen(e), knob }; };
  const shown = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
  globalThis.__g = {
    paint,
    all: (sel) => [...document.querySelectorAll('.onb :is(' + sel + ')')].filter(shown),
    /** Every control in the guide: which of \`kinds\` it is, how it is painted, and the ink of the words in it. */
    read: (kinds) => {
      const out = [];
      const known = new Set();
      kinds.forEach((sel, kind) => { for (const e of globalThis.__g.all(sel)) { if (known.has(e)) continue; known.add(e); out.push({ kind, say: e.outerHTML.slice(0, 140), ...paint(e), words: [...new Set([...e.querySelectorAll(':not(svg *, select *)')].map((x) => getComputedStyle(x).color))], options: [...new Set([...e.querySelectorAll('option, optgroup')].map((x) => getComputedStyle(x).backgroundColor + ' / ' + getComputedStyle(x).color))], chevron: e.matches('select') ? getComputedStyle(e.parentElement.querySelector(':scope > .ic')).color : null }); } });
      return out;
    },
    /** What opts out of the forced colors, options too, and every icon, painted in a colour that is not one of \`sys\`. */
    strays: (sys) => {
      const ours = new Set([...sys, 'rgba(0, 0, 0, 0)']);
      const say = (e, what) => what + ' ' + (e.closest('button, select, .sel, li, div') ?? e).className + ' > ' + e.outerHTML.slice(0, 120);
      const own = [...document.querySelectorAll('.onb *')].filter((e) => !e.closest('.onb-desk, .wmk, .pqr') && !e.parentElement.closest('svg'));
      const out = [];
      let read = 0;
      for (const e of own) {
        const s = getComputedStyle(e);
        if (e.matches('svg')) { if (!shown(e)) continue; read++; if (!ours.has(s.color)) out.push(say(e, 'icon ' + s.color)); continue; }
        if (s.forcedColorAdjust !== 'none' || !(e.matches('option, optgroup') || shown(e))) continue;
        read++;
        if (!ours.has(s.backgroundColor)) out.push(say(e, 'fill ' + s.backgroundColor));
        if (!ours.has(s.color)) out.push(say(e, 'ink ' + s.color));
        for (const c of s.boxShadow.match(/(?:rgba?|color|oklab|oklch)\\([^)]*\\)/g) ?? []) if (!ours.has(c)) out.push(say(e, 'edge ' + c));
      }
      return { read, out };
    },
    /** Which of the lockup's two drawings shows. */
    lockup: () => [...document.querySelectorAll('.onb .onb-logo .wmk > svg')].map(shown),
    /** Where everything in the guide stands, but the pals (alive) and what is inside a picture. */
    boxes: () => [...document.querySelectorAll('.onb *')].filter((e) => !e.closest('.onb-desk') && !e.parentElement.closest('svg') && shown(e)).map((e) => { const r = e.getBoundingClientRect(); return [e.tagName + '.' + (e.getAttribute('class') ?? ''), e.textContent, ...[r.left, r.top + document.querySelector('.onbw').scrollTop, r.width, r.height].map((n) => Math.round(n * 10) / 10)]; }),
  };
  return Object.fromEntries(['Canvas', 'CanvasText', 'ButtonFace', 'ButtonText', 'ButtonBorder', 'Highlight', 'HighlightText', 'GrayText', 'Field', 'FieldText', 'LinkText'].map((c) => [c, sys(c)]));
})()`;
const settled = async (app) => {
  for (let i = 0; i < 60; i++) {
    if (await app.run(`document.getAnimations().every((a) => !a.effect?.target?.closest?.('.onb') || a.effect.target.closest('.onb-desk') || a.effect.getTiming().iterations === Infinity)`)) return;
    await wait(50);
  }
  throw new Error("the guide never settled");
};

for (const v of VIEWS)
  test(`in the app, ${v.view}: High Contrast tells every control's state in every step, at rest, focused and pointed at; without it nothing is drawn or moved`, { skip: !live && "CHROME is not set" }, async () => {
    const app = await openGuide(v);
    try {
      await app.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      const seen = new Set();
      await app.send("DOM.enable", {});
      await app.send("CSS.enable", {});
      /** Under the pointer as the inspector holds it there, itself and what it stands in, read, and let go. */
      const pointedAt = async (selector) => {
        const { root } = await app.send("DOM.getDocument", { depth: 0 });
        const ids = [];
        for (const one of [selector, `:has(> ${selector})`]) ids.push((await app.send("DOM.querySelector", { nodeId: root.nodeId, selector: one })).nodeId);
        assert.ok(ids[0], selector);
        for (const nodeId of ids.filter(Boolean)) await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
        await settled(app);
        const e = await app.run(`__g.paint(document.querySelector(${J(selector)}))`);
        for (const nodeId of ids.filter(Boolean)) await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
        return e;
      };
      for (const mode of MODES)
        for (const scene of SCENES.filter((s) => !s.phone || v.view === "phone")) {
          let before;
          for (const [on, scheme] of [[false, mode], [true, mode], [true, MODES.find((m) => m !== mode)]]) {
            const tag = `${v.view} ${mode}${scheme === mode ? "" : ` on the system's ${scheme}`} ${scene.name} ${on ? "forced" : "normal"}`;
            await openScene(app, scene, { ...v, mode, scheme, forced: on });
            const sys = await app.run(PROBE);
            if (scene.name === "welcome") await app.run(`(document.querySelector('.onb .onb-body').insertAdjacentHTML('beforeend', ${J(STATES)}), true)`);
            // The states of the app's own controls no scene is in, each beside the one it is of.
            const beside = (sel, change) => app.run(`(() => { const b = document.querySelector(${J(sel)}); const c = b.cloneNode(true); (${change})(c); b.after(c); return true; })()`);
            const shut = `(c) => { for (const x of c.matches('button') ? [c] : c.querySelectorAll('button, select')) x.disabled = true; }`;
            // Add waits on the form's fields: beside it, one that does not.
            if (scene.name === "harness-provider") {
              await beside(".onb .onb-hx .stfa > .btn.pri", `(c) => { c.disabled = false; c.removeAttribute('aria-disabled'); }`);
              await beside(".onb .onb-hx .stf .sel.pd-sel", shut);
            }
            if (scene.name === "harness-picked") await beside(".onb .onb-hx .sel.hx-sel", shut);
            if (scene.name === "harness-sign-out") await beside(".onb .onb-hx .pcf .btn.pri.dng", shut);
            if (scene.name === "devices-asking") await beside(".onb .onb-pairw .ppa", shut);
            await wait(200);
            await settled(app);
            const held = HELD(sys);
            const kinds = J(held.map(([sel]) => sel));
            const all = await app.run(`__g.read(${kinds})`);
            const boxes = await app.run(`__g.boxes()`);
            assert.ok(all.length > 3 && boxes.length > 40, `${tag}: ${all.length} controls, ${boxes.length} boxes`);
            if (!on) {
              before = boxes;
              // The app's red action has an edge of its own.
              for (const e of all) if (!held[e.kind][0].includes(".dng")) assert.equal(e.shadow, "none", `${tag}: flat: ${e.say}`);
              assert.deepEqual(await app.run(`__g.lockup()`), [mode === "ink", mode === "paper"], `${tag}: the app's own lockup`);
              continue;
            }

            // Nothing moves. A line whose words changed between the two (a countdown) is passed over.
            assert.deepEqual(boxes.map((b) => b[0]), before.map((b) => b[0]), `${tag}: the same parts`);
            let same = 0;
            for (const [i, b] of boxes.entries()) {
              if (b[1] !== before[i][1]) continue;
              assert.deepEqual([b[0], ...b.slice(2)], [before[i][0], ...before[i].slice(2)], `${tag}: nothing moves`);
              same++;
            }
            assert.ok(same > 40, `${tag}: ${same} compared`);

            // Nothing that opts out, and no icon, keeps a colour of Pill's; the lockup is the one for the system's palette.
            const strays = await app.run(`__g.strays(${J(Object.values(sys))})`);
            assert.ok(strays.read > 10, `${tag}: ${strays.read} read`);
            assert.deepEqual(strays.out, [], `${tag}: only the system's colours`);
            assert.deepEqual(await app.run(`__g.lockup()`), [scheme === "ink", scheme === "paper"], `${tag}: the lockup for the system's palette`);

            const hold = (e, how) => {
              const [sel, bg, ink, shadow, knob = null] = held[e.kind];
              const say = `${tag}: ${sel}${how}: ${e.say}`;
              assert.deepEqual([e.bg, e.shadow, e.opacity, e.knob], [bg, shadow, "1", knob], say);
              if (ink) assert.deepEqual([e.ink, ...e.words.filter((c) => c !== ink)], [ink], say);
              if (e.options?.length) assert.deepEqual(e.options, [`${sys.Field} / ${ink}`], `${say}: its options`);
              if (e.chevron) assert.equal(e.chevron, ink, `${say}: its chevron`);
            };
            for (const e of all) {
              seen.add(e.kind);
              hold(e, "");
            }

            // Focused as a keyboard focuses it, the first of each kind says what it said.
            for (const kind of new Set(all.map((e) => e.kind))) {
              const e = await app.run(`(() => { const kinds = ${kinds}; const earlier = kinds.slice(0, ${kind}); const e = __g.all(kinds[${kind}]).find((x) => !earlier.some((s) => x.matches('.onb :is(' + s + ')'))); e.focus({ focusVisible: true, preventScroll: true }); return document.activeElement === e ? { on: true } : { on: false }; })()`);
              if (!e.on) continue;
              await settled(app);
              hold(await app.run(`(() => { const e = document.activeElement; return { kind: ${kind}, say: e.outerHTML.slice(0, 140), ...__g.paint(e), words: [] }; })()`), ", focused");
            }

            // What holds others: a frame of the system's ink, while something in it has the focus too; its own words the browser's.
            const frames = await app.run(`${J(FRAMES)}.flatMap(([sel, sides]) => __g.all(sel).map((e) => { const s = getComputedStyle(e); return { sel, sides, fca: s.forcedColorAdjust, inside: [...e.querySelectorAll('span, p, b, small, h1, div')].filter((x) => !x.closest('button, a, .onb-seg, .onb-lanes, .trk, .btn, .chip, .onb-ib, .onb-chip, .onb-dock [aria-current], .sel-v')).every((x) => getComputedStyle(x).forcedColorAdjust === 'auto'), widths: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].join(' '), top: s.borderTopColor }; }))`);
            for (const f of frames) {
              assert.deepEqual([f.fca, f.inside, f.top, f.widths], ["auto", true, sys.CanvasText, f.sides], `${tag}: ${f.sel}`);
              seen.add(f.sel);
            }
            const mini = await app.run(`(() => { const e = document.querySelector('.onb .onb-wrap > .onb-mini'); if (!e) return null; const s = getComputedStyle(e, '::after'); return [getComputedStyle(e).forcedColorAdjust, s.borderTopWidth, s.borderTopColor, s.width === e.clientWidth + 'px']; })()`);
            if (mini) assert.deepEqual(mini, ["auto", "1px", sys.CanvasText, true], `${tag}: the miniature`);

            // The rail's current icon under a finger: painted 32px in its 44, clear of the frame.
            const rail = v.finger ? await app.run(`(() => { const e = document.querySelector('.onb .onb-mini .onb-rl[aria-current=true]'); if (!e?.checkVisibility()) return null; const s = getComputedStyle(e), r = e.getBoundingClientRect(); return [s.backgroundClip, r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), r.height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom), r.width, r.height]; })()`) : null;
            if (rail) assert.deepEqual(rail, ["content-box", 32, 32, 44, 44], `${tag}: the rail's icon`);
            if (v.view === "tablet") assert.ok(rail, `${tag}: the rail has its current icon`);

            // Under the pointer the app's own controls say what they said, where they stand.
            if (!v.finger) {
              for (const kind of new Set(all.map((e) => e.kind))) {
                if (!POINTED.test(held[kind][0])) continue;
                await app.run(`(() => { const kinds = ${kinds}; const earlier = kinds.slice(0, ${kind}); for (const x of document.querySelectorAll('[data-pointed]')) x.removeAttribute('data-pointed'); __g.all(kinds[${kind}]).find((x) => !earlier.some((s) => x.matches('.onb :is(' + s + ')'))).setAttribute('data-pointed', ''); return true; })()`);
                hold({ kind, say: held[kind][0], words: [], ...(await pointedAt("[data-pointed]")) }, ", under the pointer");
              }
              if (scene.name === "tour-at")
                for (const [selector, ...want] of [
                  [`.onb .onb-menu button`, sys.Highlight, sys.HighlightText, "none"],
                  [`.onb .onb-cpr button.onb-ib:not(.onb-snd)`, CLEAR, sys.ButtonText, HAIR(sys.ButtonBorder)],
                ]) {
                  const e = await pointedAt(selector);
                  assert.deepEqual([e.bg, e.ink, e.shadow, e.opacity], [...want, "1"], `${tag}: ${selector} under the pointer`);
                }
            }

            // What is chosen keeps its colours under it, a quiet button takes its edge.
            if (scene.name === "welcome" && !v.finger) {
              for (const [sel, ...want] of [
                [".onb-btn.pri", sys.Highlight, sys.HighlightText, "none"],
                [".onb-btn.q", CLEAR, sys.ButtonText, HAIR(sys.ButtonBorder)],
                [".onb-btn.q[disabled]", CLEAR, sys.GrayText, "none"],
                [".onb-btn.sm", sys.ButtonFace, sys.ButtonText, HAIR(sys.ButtonBorder)],
                ['.onb-chip[aria-pressed="true"]', sys.Highlight, sys.HighlightText, "none"],
                ['.onb-st[aria-current="step"]', sys.Highlight, sys.HighlightText, "none"],
                [`.onb-seg > ${ITEM}[aria-checked="true"]`, sys.Highlight, sys.HighlightText, "none"],
                [`.onb-opts > ${ITEM}[aria-checked="true"]`, sys.Highlight, sys.HighlightText, "none"],
                [`.onb-opts > ${ITEM}[aria-disabled="true"][aria-checked="false"]`, CLEAR, sys.GrayText, "none"],
              ]) {
                const selector = `.onb #hc-states ${sel}`;
                const e = await pointedAt(selector);
                assert.deepEqual([e.bg, e.ink, e.shadow, e.opacity], [...want, "1"], `${tag}: ${sel} under the pointer`);
              }
            }
          }
        }
      // Every kind was met, so none is held to nothing: a phone has no rail or sidebar, a wider screen no Menu.
      const kinds = HELD({}).map(([sel]) => sel);
      const missed = [...kinds.filter((_, i) => !seen.has(i)), ...FRAMES.map(([sel]) => sel).filter((sel) => !seen.has(sel))];
      const known = [...(v.view === "phone" ? [] : [".onb-sheet-in", ".onb-solo .onb-phone"]), ...(v.finger ? [] : kinds.filter((sel) => sel.includes(".sel-v")))];
      assert.deepEqual(missed.filter((sel) => !known.includes(sel)), [], `${v.view}: every control was met`);
    } finally {
      await clear(app).catch(() => {});
      await app.close();
    }
  });
