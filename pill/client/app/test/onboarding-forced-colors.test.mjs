// The setup guide in Windows' High Contrast (`forced-colors: active`), which paints every fill one colour: a choice made,
// the step shown, a switch that is on, how far along the guide is and the edge of a button, a chip or a field were lost
// (itm_01MAHZYGQ4GG15WCJYGVW7K3NA). There each control takes the system's own colours, as the kit's do
// (high-contrast-forced-colors.test.mjs); what holds others keeps the browser's and takes a frame. Never by an outline
// (no-focus-outline.css takes those off whatever has the focus), never outside the media query, nothing moved. Read from
// the stylesheet, then (CHROME set) from the running app: every control of every scene, at rest, focused and pointed at.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODES, VIEWS, wait } from "./high-contrast-forced-colors-shots.mjs";
import { SCENES, openGuide, openScene } from "./onboarding-forced-colors-shots.mjs";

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
  const LEAF = /^(?:(?:button)?\.onb-(?:btn|ib|chip|seg|st|sw|in|mr|rl)\b|\.btn\b|\.chip\b|select\b|i\b|\[data-slot="segmented-control-item"\]|\[aria-current="true"\])/;
  const out = RULES.filter((r) => /forced-color-adjust:none/.test(r.body)).flatMap((r) => r.on);
  assert.ok(out.length > 12, `${out.length} opt out`);
  for (const sel of out) assert.match(sel.split(/[\s>]+/).at(-1), LEAF, sel);
  assert.doesNotMatch(forced, /forced-color-adjust:(?!none)/);
});

test("a frame's 1px comes out of its own padding, and no control changes its size", () => {
  const framed = RULES.filter((r) => /(?:^|;)border(?:-top)?:/.test(r.body));
  assert.ok(framed.length >= 5);
  for (const r of framed) assert.match(r.body, /padding(?:-top)?:|position:absolute;inset:0/, r.on.join());
  for (const r of RULES.filter((x) => !framed.includes(x))) assert.doesNotMatch(r.body, /(?:^|;)(?:(?:min-|max-)?(?:width|height)|padding|margin|font|gap)[\w-]*:/, r.on.join());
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
    [".onb-lanes > i.c", s.Highlight, null, "none"],
    [":is(.onb-lanes > i.d, .onb-who .trk > i.k)", s.CanvasText, null, HAIR(s.CanvasText)],
    [":is(.onb-lanes, .onb-who .trk) > i", CLEAR, null, HAIR(s.CanvasText)],
    ['.onb-mini :is(.onb-mr[aria-current="page"], .onb-rl[aria-current="true"], .onb-dock [aria-current="true"])', ...made],
    [`:is(.onb-hx, .onb-pairw) .btn${OFF}`, ...dead],
    [":is(.onb-hx, .onb-pairw) .btn.pri", ...made],
    [":is(.onb-hx, .onb-pairw) .btn", ...face],
    ['.onb-hx .pks .chip[aria-pressed="true"]', ...made],
    [".onb-hx .pks .chip", ...face],
    [".onb-hx .sel > select", s.Field, s.FieldText, HAIR(s.ButtonBorder)],
  ];
};
/** What holds others: its own frame, the browser's colours for it and all inside. */
const FRAMES = [[".onb-hr.open", 4], [".onb-pairw", 4], [".onb-ck .sub.onb-hx", 4], [".onb-relay", 4], [".onb-prompt", 4], [".onb-sheet-in", 1]];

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
  const paint = (e) => { const s = getComputedStyle(e), knob = e.matches('.onb-sw') ? getComputedStyle(e, '::after').backgroundColor : null; return { bg: s.backgroundColor, ink: s.color, shadow: s.boxShadow, opacity: s.opacity, knob }; };
  const shown = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
  globalThis.__g = {
    paint,
    all: (sel) => [...document.querySelectorAll('.onb :is(' + sel + ')')].filter(shown),
    /** Every control in the guide: which of \`kinds\` it is, how it is painted, and the ink of the words in it. */
    read: (kinds) => {
      const out = [];
      const known = new Set();
      kinds.forEach((sel, kind) => { for (const e of globalThis.__g.all(sel)) { if (known.has(e)) continue; known.add(e); out.push({ kind, say: e.outerHTML.slice(0, 140), ...paint(e), words: [...new Set([...e.querySelectorAll(':not(svg *, select *)')].map((x) => getComputedStyle(x).color))] }); } });
      return out;
    },
    /** Where everything in the guide stands, but the pals (alive) and what is inside a picture. */
    boxes: () => [...document.querySelectorAll('.onb *')].filter((e) => !e.closest('.onb-desk') && !e.parentElement.closest('svg') && shown(e)).map((e) => { const r = e.getBoundingClientRect(); return [e.tagName + '.' + (e.getAttribute('class') ?? ''), e.textContent, ...[r.left, r.top + document.querySelector('.onbw').scrollTop, r.width, r.height].map((n) => Math.round(n * 10) / 10)]; }),
  };
  return Object.fromEntries(['Canvas', 'CanvasText', 'ButtonFace', 'ButtonText', 'ButtonBorder', 'Highlight', 'HighlightText', 'GrayText', 'Field', 'FieldText'].map((c) => [c, sys(c)]));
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
      for (const mode of MODES)
        for (const scene of SCENES.filter((s) => !s.phone || v.view === "phone")) {
          let before;
          for (const on of [false, true]) {
            const tag = `${v.view} ${mode} ${scene.name} ${on ? "forced" : "normal"}`;
            await openScene(app, scene, { ...v, mode, forced: on });
            const sys = await app.run(PROBE);
            if (scene.name === "welcome") await app.run(`(document.querySelector('.onb .onb-body').insertAdjacentHTML('beforeend', ${J(STATES)}), true)`);
            // Add waits on the form's fields: beside it, one that does not.
            if (scene.name === "harness-provider") await app.run(`(() => { const b = document.querySelector('.onb .onb-hx .stfa > .btn.pri'); const c = b.cloneNode(true); c.disabled = false; c.removeAttribute('aria-disabled'); b.after(c); return true; })()`);
            await wait(200);
            await settled(app);
            const held = HELD(sys);
            const kinds = J(held.map(([sel]) => sel));
            const all = await app.run(`__g.read(${kinds})`);
            const boxes = await app.run(`__g.boxes()`);
            assert.ok(all.length > 3 && boxes.length > 40, `${tag}: ${all.length} controls, ${boxes.length} boxes`);
            if (!on) {
              before = boxes;
              for (const e of all) assert.equal(e.shadow, "none", `${tag}: flat: ${e.say}`);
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

            const hold = (e, how) => {
              const [sel, bg, ink, shadow, knob = null] = held[e.kind];
              const say = `${tag}: ${sel}${how}: ${e.say}`;
              assert.deepEqual([e.bg, e.shadow, e.opacity, e.knob], [bg, shadow, "1", knob], say);
              if (ink) assert.deepEqual([e.ink, ...e.words.filter((c) => c !== ink)], [ink], say);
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
            const frames = await app.run(`${J(FRAMES)}.flatMap(([sel, sides]) => __g.all(sel).map((e) => { const s = getComputedStyle(e); return { sel, sides, fca: s.forcedColorAdjust, inside: [...e.querySelectorAll('span, p, b, small, h1, div')].filter((x) => !x.closest('button, a, .onb-seg, .onb-lanes, .trk, .btn, .chip, .onb-ib, .onb-chip, .onb-mini')).every((x) => getComputedStyle(x).forcedColorAdjust === 'auto'), widths: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth], top: s.borderTopColor }; }))`);
            for (const f of frames) {
              assert.deepEqual([f.fca, f.inside, f.top], ["auto", true, sys.CanvasText], `${tag}: ${f.sel}`);
              assert.deepEqual(f.widths, f.sides === 4 ? ["1px", "1px", "1px", "1px"] : ["1px", "0px", "0px", "0px"], `${tag}: ${f.sel}`);
            }
            for (const f of frames) seen.add(f.sel);
            const mini = await app.run(`(() => { const e = document.querySelector('.onb .onb-wrap > .onb-mini'); if (!e) return null; const s = getComputedStyle(e, '::after'); return [getComputedStyle(e).forcedColorAdjust, s.borderTopWidth, s.borderTopColor, s.width === e.clientWidth + 'px']; })()`);
            if (mini) assert.deepEqual(mini, ["auto", "1px", sys.CanvasText, true], `${tag}: the miniature`);

            // Under the pointer: what is chosen keeps its colours, a quiet button takes its edge.
            if (scene.name === "welcome" && !v.finger) {
              await app.send("DOM.enable", {});
              await app.send("CSS.enable", {});
              const { root } = await app.send("DOM.getDocument", { depth: 0 });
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
                const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector });
                assert.ok(nodeId, selector);
                await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
                const e = await app.run(`__g.paint(document.querySelector(${J(selector)}))`);
                assert.deepEqual([e.bg, e.ink, e.shadow, e.opacity], [...want, "1"], `${tag}: ${sel} under the pointer`);
                await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
              }
            }
          }
        }
      // Every kind was met, so none is held to nothing: a phone has no rail or sidebar, a wider screen no Menu.
      const kinds = HELD({}).map(([sel]) => sel);
      const missed = [...kinds.filter((_, i) => !seen.has(i)), ...FRAMES.map(([sel]) => sel).filter((sel) => !seen.has(sel))];
      const known = v.view === "phone" ? [] : [".onb-sheet-in"];
      assert.deepEqual(missed.filter((sel) => !known.includes(sel)), [], `${v.view}: every control was met`);
    } finally {
      await app.close();
    }
  });
