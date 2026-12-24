// Windows' High Contrast (`forced-colors: active`) paints every fill one colour: the kit's segmented control, the page
// shown in Settings' list and the kit's buttons lost what told them apart (itm_01MAFQ4Y36EQ88WDZ1E73Z93HA). There each
// takes the system's own colours: a choice made and the page shown are its selection, a button and a track keep an edge.
// A field (the kit's, an ask's) and an ask's project icon keep an edge too, and a field inside a pill of its own (a count,
// a secret, Assistant's Fresh after) gives it to the pill (itm_01MAGEW14AZVZ9YQVBR7EQX9KC).
// Never by an outline (no-focus-outline.css takes those off whatever has the focus), never outside the media query. Read
// from the stylesheets, then (CHROME set) from the running app, at rest and focused.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { COMPOSER, HARNESS, MODES, SETUP, VIEW, VIEWS, at, media, openComposer, openSetup, openView, seedView } from "./high-contrast-forced-colors-shots.mjs";
import { ROUTES, seed } from "./input-counter-sizing.mjs";
import { askOf, cmd, madeId, seedAsks } from "./asks-interactive-world.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const J = JSON.stringify;
const live = !!process.env.CHROME;
/** A sheet's `@media (forced-colors: active)` blocks that name `own`, and the sheet without any such block. */
function sheet(file, own) {
  const css = readFileSync(resolve(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = /@media \(forced-colors: active\) \{[\s\S]*?\n\}/g;
  return { forced: (css.match(blocks) ?? []).filter((b) => own.test(b)), rest: css.replace(blocks, "") };
}
const SHEETS = [
  ["design/unified.css", /\.u-btn|\.u-seg/, 2],
  ["design/unified.css", /\.u-input/, 1],
  ["design/asks-interactive.css", /\.aki-(?:in|icon)/, 1],
  ["design/settings2.css", /\[aria-current="page"\]/, 2],
  ["design/settings2.css", /\.us-step/, 1],
  ["design/assistant.css", /\.lnnum/, 1],
  ["design/secret.css", /\.um-secret-box/, 1],
  ["sidebar-pages/kit.css", /\.u-btn|\.u-seg/, 2],
];

test("the system's colours are named only under forced colors, on elements that opt out of the forced ones", () => {
  for (const [file, own, blocks] of SHEETS) {
    const { forced, rest } = sheet(file, own);
    assert.equal(forced.length, blocks, file);
    for (const b of forced) {
      assert.match(b, /forced-color-adjust: none;/, file);
      assert.doesNotMatch(b, /outline/, `${file}: an outline goes with the focus`);
      assert.doesNotMatch(b, /#[0-9a-f]{3,8}\b|rgba?\(/i, `${file}: the system's colours alone`);
    }
    assert.doesNotMatch(rest, /forced-color-adjust|\b(?:ButtonFace|ButtonText|ButtonBorder|HighlightText|GrayText)\b/, file);
  }
});

test("the app's button draws its edge inside its fill, never as a border: a finger's 36-in-44 pill keeps its clear one", () => {
  const [btn] = sheet("design/unified.css", /\.u-btn/).forced;
  assert.match(btn, /\.u-btn:not\(\.quiet\) \{\s*box-shadow: inset 0 0 0 1px var\(--u-rule\);/);
  assert.doesNotMatch(btn, /(?:^|[\s;])(?:border|height|padding|min-height)[\w-]*:/);
});

test("a field draws its edge inside its fill, moves nothing, and says its placeholder and its dead state in the system's grey", () => {
  for (const [file, field] of [["design/unified.css", ".u-input"], ["design/asks-interactive.css", ".aki-in"]]) {
    const [block] = sheet(file, new RegExp(`\\${field}`)).forced;
    const of = (sel) => [...block.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(",").some((s) => s.trim() === sel)).map((m) => m[2]).join(" ");
    assert.match(of(field), /background: Field;\s*color: FieldText;\s*box-shadow: inset 0 0 0 1px ButtonBorder;/, file);
    assert.match(of(`${field}::placeholder`), /color: GrayText;\s*opacity: 1;/, file);
    assert.match(of(`${field}:disabled`), /color: GrayText;\s*box-shadow: inset 0 0 0 1px GrayText;\s*opacity: 1;/, file);
    assert.doesNotMatch(block, /(?:^|[\s;])(?:border|height|width|padding|margin|min-|max-)[\w-]*:/, `${file}: nothing moves`);
  }
  // Voice's text areas outweigh the field's own fill with the page's control: that tone is the system's there too.
  assert.match(sheet("design/dictation.css", /^/).rest, /textarea\.u-input\.u-set-area \{[^}]*background: var\(--u-control-g\);/);
  assert.match(sheet("design/unified.css", /\.u-input/).forced[0], /\.u-input \{[^}]*--u-control-g: Field;/);
});

test("a field inside a pill of its own gives the pill its one edge, said where the pill is drawn", () => {
  for (const [file, pill, field] of [["design/settings2.css", ".us-step", ".us-step > .us-step-n.us-step-n"], ["design/assistant.css", ".lnnum", ".asx .lnnum .u-input"], ["design/secret.css", ".um-secret-box", ".um-secret-box .um-secret-in.u-input"]]) {
    const [block] = sheet(file, new RegExp(`\\${pill}`)).forced;
    const of = (sel) => [...block.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === sel).map((m) => m[2]).join(" ");
    assert.match(of(pill), /forced-color-adjust: none;\s*box-shadow: inset 0 0 0 1px ButtonBorder;/, file);
    assert.match(of(field), /^\s*box-shadow: none;\s*$/, file);
    assert.doesNotMatch(block, /(?:^|[\s;])(?:border|height|width|padding|margin|min-|max-)[\w-]*:/, `${file}: nothing moves`);
  }
});

test("a View's track takes its edge from its padding: the kit draws no shadow", () => {
  const { forced, rest } = sheet("sidebar-pages/kit.css", /\.u-seg/);
  assert.match(rest, /\.u-seg \{[^}]*padding: 2px;/);
  assert.match(forced[0], /\.u-seg \{[^}]*padding: 1px; border: 1px solid ButtonBorder;/);
  assert.doesNotMatch(forced.join(), /box-shadow/);
});

/** In the page: `__hc(el)` how it is painted, `__sys` the system's colours as this palette has them. */
const PROBE = `(() => {
  const sys = (c) => { const e = document.createElement('i'); e.style.cssText = 'forced-color-adjust:none;color:' + c; document.body.append(e); const v = getComputedStyle(e).color; e.remove(); return v; };
  globalThis.__sys = Object.fromEntries(['Canvas', 'ButtonFace', 'ButtonText', 'ButtonBorder', 'Highlight', 'HighlightText', 'GrayText', 'Field', 'FieldText'].map((c) => [c, sys(c)]));
  globalThis.__hc = (e) => { if (!e) return null; const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { bg: s.backgroundColor, ink: s.color, shadow: s.boxShadow, opacity: s.opacity, h: Math.round(r.height * 10) / 10, w: Math.round(r.width * 10) / 10, border: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat), edge: s.borderTopColor }; };
  return globalThis.__sys;
})()`;
/** Whether a colour is a light one: the palette the system was asked for. */
const light = (c) => c.match(/[\d.]+/g).slice(0, 3).reduce((n, x) => n + Number(x), 0) > 382;
/** How the browser says a colour that is not drawn. */
const CLEAR = "rgba(0, 0, 0, 0)";
const HAIR = (colour) => `${colour} 0px 0px 0px 1px inset`;
const read = (app, sel) => app.run(`__hc([...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length))`);
/** `sel` pressed, then given the focus as a keyboard gives it, and read while it has it. */
const focused = (app, sel, press) =>
  app.run(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find((x) => x.getClientRects().length); if (${!!press}) e.click(); e.focus({ focusVisible: true }); return { on: document.activeElement === e, ...__hc(e) }; })()`);
const paint = ({ bg, ink, shadow }) => ({ bg, ink, shadow });

/** New project's sheet, its name one of the kit's fields; a proposed project on its ask's page, its name and icon an ask's;
    Voice's two text areas, on a fill of their own: Cleanup's prompt, and the vocabulary's Or paste. */
const NAME = ".u-sheet.np-sh .u-input.np-name";
const AREA = ".us-page .u-set-voice textarea.u-set-area";
const newProject = ROUTES({}).find((r) => r.name === "new-project");
const HOME = { hash: "", ready: `!!document.querySelector('.col, .main')` };
const IMPORT = `[...document.querySelectorAll('.us-page .u-set-voice button')].find((b) => b.textContent.trim() === 'Import CSV')`;
/** Each page with a field or an icon: how it is reached, and on it each one's fill and ink of the system's. */
const FIELDS = [
  { ...HOME, press: () => newProject.open, fields: [[NAME, "Field", "FieldText"]] },
  { ...HOME, press: (ask) => `__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`, fields: [[".aki-ps-h input.aki-in", "Field", "FieldText"], [".aki-ps-h > .aki-icon", "ButtonFace", "ButtonText"]] },
  { hash: "#/settings/voice", ready: `!!document.querySelector(${J(AREA)})`, fields: [[AREA, "Field", "FieldText"]] },
  { hash: "#/settings/voice/vocabulary", ready: `!!${IMPORT}`, press: () => `${IMPORT}.click()`, fields: [[AREA, "Field", "FieldText"]] },
];
async function openFields(app, o, { hash, ready, press, fields }, ask) {
  await at(app, { ...o, hash, ready });
  if (press) await app.run(`(${press(ask)}, true)`);
  await app.until(fields.map(([sel]) => `!!document.querySelector(${J(sel)})`).join(" && "), 30_000);
  await app.run(`(document.activeElement?.blur(), true)`);
  await app.run(`new Promise((r) => setTimeout(() => r(true), 600))`);
  return app.run(PROBE);
}
/** The fields and the icon, normal then forced, in the palette of the app's mode and in the other (the app keeps its own
    mode whatever the system's): the same size, an edge only there, kept focused; dead and empty in grey. */
async function fieldsHold(app, o, ask, tag) {
  for (const page of FIELDS) {
    await openFields(app, { ...o, forced: false }, page, ask);
    const was = [];
    for (const [sel] of page.fields) {
      const e = await read(app, sel);
      assert.ok(e, `${tag}: ${sel} is drawn`);
      assert.equal(e.shadow, "none", `${tag}: ${sel} is flat without High Contrast`);
      was.push([e.w, e.h, ...e.border]);
    }
    for (const scheme of MODES) {
      const sys = await openFields(app, { ...o, scheme, forced: true }, page, ask);
      assert.deepEqual([light(sys.Field), light(sys.FieldText)], [scheme !== "ink", scheme === "ink"], `${tag}: the ${scheme} palette asked for`);
      for (const [i, [sel, bg, ink]] of page.fields.entries()) {
        const at = `${tag}, ${scheme} palette: ${page.hash} ${sel}`;
        const e = await read(app, sel);
        assert.deepEqual([e.w, e.h, ...e.border], was[i], `${at} moves nothing`);
        const want = { bg: sys[bg], ink: sys[ink], shadow: HAIR(sys.ButtonBorder) };
        assert.deepEqual(paint(e), want, at);
        const f = await focused(app, sel, false);
        assert.deepEqual([f.on, paint(f)], [true, want], `${at} keeps it focused`);
        const [dead, hint] = await app.run(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find((x) => x.getClientRects().length); const c = e.cloneNode(true); c.disabled = true; e.after(c); const d = __hc(c); c.remove(); const p = getComputedStyle(e, '::placeholder'); return [d, e.placeholder ? { ink: p.color, opacity: p.opacity } : null]; })()`);
        assert.deepEqual([dead.bg, dead.ink, dead.shadow, dead.opacity], [sys[bg], sys.GrayText, HAIR(sys.GrayText), "1"], `${at} disabled`);
        if (hint) assert.deepEqual(hint, { ink: sys.GrayText, opacity: "1" }, `${at}'s placeholder`);
      }
    }
  }
}

/** A count's page, a secret's ask and Fresh after's pill (put in the page as Lines.tsx draws it: a channel's own page needs
    a machine): each is one pill, its field bare in it. */
const WRAPPED = [
  [".us-page .us-step", ".us-step-n", () => ({ hash: "#/settings/general/snooze/hour", ready: `!!document.querySelector('.us-page .us-step > .us-step-n')` })],
  [".main.akv .um-secret-box", ".um-secret-in", (secret) => ({ hash: `#/inbox/${secret}`, ready: `!!document.querySelector('.main.akv[data-ask="${secret}"] .um-secret-in')` })],
  [".asx > .lnnum", ".u-input", () => ({ hash: "", ready: `!!document.querySelector('.col, .main')` })],
];
/** An ask for a secret, from a thread of its own: its value goes in one covered field. */
const seedSecret = (hub) => {
  const out = cmd(hub, "ask.raise", { title: "Add a token for the release", context: "The release pipeline needs it to push the tagged build.", parts: [{ id: "s", kind: "secret", name: "release-token", what: "A token to push the release with", service: "GitHub" }] }, madeId(cmd(hub, "thread.create", { title: "Release token" })));
  const id = askOf(out)?.id;
  if (!id) throw new Error(`the secret was not asked for: ${J(out).slice(0, 400)}`);
  return id;
};
/** Each wrapped field, normal then forced: the edge is the pill's alone, at rest, focused and dead; nothing moves. */
async function wrappedHold(app, o, secret, tag) {
  for (const [pill, inner, page] of WRAPPED) {
    const field = `${pill} ${inner}`;
    const open = async (forced) => {
      await at(app, { ...o, forced, ...page(secret) });
      if (pill.endsWith(".lnnum")) await app.run(`(() => { const d = document.createElement('div'); d.className = 'asx'; d.style.cssText = 'position:fixed;top:0;left:0;z-index:99'; d.innerHTML = '<span class="lnnum"><input class="u-input" type="number" placeholder="Never"></span>'; (document.querySelector('.bd') ?? document.body).append(d); return true; })()`);
      await app.run(`(document.activeElement?.blur(), true)`);
      return app.run(PROBE);
    };
    await open(false);
    const [was, bare] = [await read(app, pill), await read(app, field)];
    assert.ok(was && bare, `${tag}: ${pill} is drawn`);
    assert.deepEqual([was.shadow, bare.shadow], ["none", "none"], `${tag}: ${pill} is flat without High Contrast`);
    const sys = await open(true);
    const [now, own] = [await read(app, pill), await read(app, field)];
    assert.deepEqual([[now.w, now.h, ...now.border], [own.w, own.h, ...own.border]], [[was.w, was.h, ...was.border], [bare.w, bare.h, ...bare.border]], `${tag}: ${pill} moves nothing`);
    assert.deepEqual(paint(now), { bg: sys.Field, ink: sys.FieldText, shadow: HAIR(sys.ButtonBorder) }, `${tag}: ${pill} is the field`);
    assert.deepEqual([own.shadow, own.bg, own.ink], ["none", CLEAR, sys.FieldText], `${tag}: ${field} draws no second edge`);
    for (const b of await app.run(`[...document.querySelectorAll(${J(`${pill} button:not(:disabled)`)})].filter((e) => e.getClientRects().length).map(__hc)`)) assert.equal(b.ink, sys.ButtonText, `${tag}: ${pill}'s presses are the system's`);
    const f = await focused(app, field, false);
    assert.deepEqual([f.on, f.shadow, paint(await read(app, pill))], [true, "none", paint(now)], `${tag}: ${pill} keeps it focused`);
    // Only a count can be dead: a secret's field is read-only while it is sent, and Fresh after's never is.
    if (inner !== ".us-step-n") continue;
    const dead = await app.run(`(() => { const p = [...document.querySelectorAll(${J(pill)})].find((e) => e.getClientRects().length), c = p.cloneNode(true); c.querySelector(${J(inner)}).disabled = true; p.after(c); const r = [__hc(c).shadow, __hc(c.querySelector(${J(inner)})).shadow]; c.remove(); return r; })()`);
    assert.deepEqual(dead, [HAIR(sys.GrayText), "none"], `${tag}: ${pill} disabled`);
  }
}

const SEG = ".us-page .hx-seg";
const ON = `${SEG} > button[aria-checked="true"]`;
const OFF = `${SEG} > button[aria-checked="false"]`;
const NAV = ".us-side-row";
const PLAIN = ".us-page .u-btn:not(.pri, .quiet, .danger, :disabled, [aria-disabled=true])";

/** A View on the kit in High Contrast: every way a choice says it is made and every button, at rest, pointed at and focused. */
async function viewHolds(app, o, tag) {
  await at(app, { ...o, ...VIEW });
  const { run, hold } = await openView(app, media(o));
  const sys = await run(PROBE);
  const all = await run(`({ on: matchMedia('(forced-colors: active)').matches, mode: document.documentElement.dataset.mode, page: ['--u-text', '--u-panel'].map((t) => { const e = document.createElement('i'); e.style.cssText = 'forced-color-adjust:none;color:var(' + t + ')'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; }), segs: [...document.querySelectorAll('.u-seg')].map((s) => [__hc(s), ...[...s.children].map(__hc)]), btns: [...document.querySelectorAll('.acts > .u-btn')].map(__hc) })`);
  assert.deepEqual([all.on, all.mode], [true, o.mode === "ink" ? "dark" : "light"], `${tag}: High Contrast on, in the app's mode`);
  // The palette is the system's, never the app's: what the app's own tones would leak shows as neither.
  assert.deepEqual([light(sys.ButtonText), light(sys.ButtonFace)], o.scheme === "ink" ? [true, false] : [false, true], `${tag}: the palette asked for`);
  for (const own of all.page) assert.ok(!Object.values(sys).includes(own), `${tag}: a tone of the app's (${own}) is told from the system's`);

  assert.equal(all.segs.length, 4);
  for (const [t, made, other] of all.segs) {
    assert.deepEqual([t.bg, t.edge, t.border], [sys.Canvas, sys.ButtonBorder, [1, 1, 1, 1]], `${tag}: the track`);
    assert.equal(t.h, o.finger ? 48 : 32, `${tag}: as high as without it`);
    assert.deepEqual([made.bg, made.ink, other.bg, other.ink], [sys.Highlight, sys.HighlightText, CLEAR, sys.ButtonText], `${tag}: the choice made and another`);
  }
  const shut = all.segs[0][3];
  assert.deepEqual([shut.bg, shut.ink], [CLEAR, sys.GrayText], `${tag}: a choice that cannot be made`);
  const [pri, plain, quiet, danger, soft, line, off1, off2] = all.btns.map((b) => [b.bg, b.ink, b.edge]);
  assert.deepEqual(pri, [sys.Highlight, sys.HighlightText, CLEAR], `${tag}: the primary`);
  for (const [name, b] of Object.entries({ plain, danger, soft, line })) assert.deepEqual(b, [sys.ButtonFace, sys.ButtonText, sys.ButtonBorder], `${tag}: ${name}`);
  assert.deepEqual(quiet, [CLEAR, sys.ButtonText, CLEAR], `${tag}: the quiet one`);
  for (const d of [off1, off2]) assert.deepEqual(d, [sys.ButtonFace, sys.GrayText, sys.GrayText], `${tag}: disabled`);

  // Under the pointer and in focus a choice keeps its own ink and fill, each way it is written.
  await run(`document.querySelector('[data-on="true"]').setAttribute('aria-disabled', 'true')`);
  const states = { hover: ["hover"], focus: ["focus", "focus-visible"] };
  for (const [sel, bg, ink] of [
    ['[aria-pressed="true"]', sys.Highlight, sys.HighlightText],
    ['[role="tab"][aria-selected="true"]', sys.Highlight, sys.HighlightText],
    ['[aria-pressed="false"]:not(:disabled)', CLEAR, sys.ButtonText],
    ['[role="tab"][aria-selected="false"]', CLEAR, sys.ButtonText],
    ['[aria-pressed="false"]:disabled', CLEAR, sys.GrayText],
    ['[data-on="true"][aria-disabled="true"]', sys.GrayText, sys.Canvas],
  ])
    for (const [state, forced] of Object.entries(states)) {
      await hold(`.u-seg > ${sel}`, forced);
      const e = await run(`__hc(document.querySelector(${J(`.u-seg > ${sel}`)}))`);
      assert.deepEqual([e.bg, e.ink], [bg, ink], `${tag}: ${sel} in ${state}`);
      await hold(`.u-seg > ${sel}`, []);
    }
  // A word a View sets inside a choice in the second colour or the fault's (Creative Matrix's states) takes the choice's ink.
  for (const [sel, ink] of [
    ['[aria-pressed="true"]', sys.HighlightText],
    ['[aria-pressed="false"]:not(:disabled)', sys.ButtonText],
    ['[aria-pressed="false"]:disabled', sys.GrayText],
    ['[data-on="true"][aria-disabled="true"]', sys.Canvas],
  ]) {
    const words = await run(`(() => { const e = document.querySelector(${J(`.u-seg > ${sel}`)}); return ['--u-text-2', '--u-fault'].map((t) => { const w = document.createElement('span'); w.style.color = 'var(' + t + ')'; w.textContent = 'word'; e.append(w); const c = getComputedStyle(w).color; w.remove(); return c; }); })()`);
    assert.deepEqual(words, [ink, ink], `${tag}: words inside ${sel}`);
  }
  // The quiet button has no fill to say it is pointed at or in focus: its edge does (which also shows the states held).
  for (const [state, forced] of Object.entries(states)) {
    await hold(".acts > .u-btn.quiet", forced);
    const e = await run(`__hc(document.querySelector('.acts > .u-btn.quiet'))`);
    assert.deepEqual([e.bg, e.ink, e.edge], [sys.ButtonFace, sys.ButtonText, sys.ButtonBorder], `${tag}: the quiet one in ${state}`);
    await hold(".acts > .u-btn.quiet", []);
  }
}

for (const v of VIEWS)
  test(`in the app, ${v.view}: High Contrast tells the choice, the page and the buttons apart, at rest and focused; without it nothing is drawn`, { skip: !live && "CHROME is not set" }, async (t) => {
    const app = await openApp({ width: v.width, height: v.height, plugins: true, hover: !v.finger, signal: t.signal });
    try {
      await app.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      seedView(app);
      const ids = v.finger ? null : seed(app);
      const ask = seedAsks(app.hub, app.world.projects[0]).accounting.id;
      const secret = seedSecret(app.hub);
      const sizes = {};
      for (const mode of MODES) {
        // The control first: no edge, no shadow; its sizes are High Contrast's too.
        for (const forced of [false, true]) {
          const tag = `${v.view} ${mode} ${forced ? "forced" : "normal"}`;
          await at(app, { ...v, mode, forced, ...HARNESS });
          const sys = await app.run(PROBE);
          const [track, on, off, btn] = [await read(app, SEG), await read(app, ON), await read(app, OFF), await read(app, PLAIN)];
          assert.ok(track && on && off && btn, `${tag}: a choice and a button are drawn`);
          const nav = v.view === "phone" ? null : { on: await read(app, `${NAV}[aria-current="page"]`), off: await read(app, `${NAV}:not([aria-current])`) };
          const size = [track, on, off, btn, nav?.on, nav?.off].map((e) => e && [e.w, e.h, ...e.border]);
          if (!forced) {
            sizes[mode] = size;
            for (const e of [track, on, off, btn, nav?.on, nav?.off]) if (e) assert.equal(e.shadow, "none", `${tag}: flat`);
            assert.deepEqual(track.border, [0, 0, 0, 0], tag);
            continue;
          }
          assert.deepEqual(size, sizes[mode], `${tag}: nothing moves`);
          if (v.finger) assert.deepEqual([btn.h, btn.border[0]], [44, btn.border[2]], `${tag}: a finger's button is 44 with its clear edge`);
          if (v.finger) assert.ok(btn.border[0] > 0, `${tag}: the pill it paints is less than its box`);

          assert.deepEqual(paint(track), { bg: sys.Canvas, ink: track.ink, shadow: HAIR(sys.ButtonBorder) }, `${tag}: the track`);
          assert.deepEqual(paint(on), { bg: sys.Highlight, ink: sys.HighlightText, shadow: "none" }, `${tag}: the choice made`);
          assert.equal(off.ink, sys.ButtonText, `${tag}: another choice`);
          assert.notEqual(on.bg, off.bg);
          assert.notEqual(on.ink, off.ink);
          assert.deepEqual(paint(btn), { bg: sys.ButtonFace, ink: sys.ButtonText, shadow: HAIR(sys.ButtonBorder) }, `${tag}: a button`);
          if (nav) {
            assert.deepEqual([nav.on.bg, nav.on.ink], [sys.Highlight, sys.HighlightText], `${tag}: the page shown`);
            assert.notEqual(nav.on.bg, nav.off.bg);
            assert.notEqual(nav.on.ink, nav.off.ink);
          }
          const keeps = async (sel, rest, press) => {
            const f = await focused(app, sel, press);
            assert.equal(f.on, true, `${tag}: ${sel} has the focus`);
            assert.deepEqual(paint(f), paint(rest), `${tag}: ${sel} keeps it focused`);
          };
          await keeps(ON, on, true);
          await keeps(PLAIN, btn, false);

          // What cannot be pressed: the system's disabled ink, undimmed, on the button (either way it is said) and the choice.
          for (const how of ["disabled", "aria-disabled"]) {
            const d = await app.run(`(() => { const b = [...document.querySelectorAll(${J(PLAIN)})].find((e) => e.getClientRects().length); const c = b.cloneNode(true); c.setAttribute(${J(how)}, 'true'); b.after(c); const plain = __hc(c); c.classList.add('pri'); const pri = __hc(c); c.remove(); return { plain, pri }; })()`);
            for (const e of [d.plain, d.pri]) assert.deepEqual([e.bg, e.ink, e.shadow, e.opacity], [sys.ButtonFace, sys.GrayText, HAIR(sys.GrayText), "1"], `${tag}: ${how}`);
          }
          // The kit's own (`Seg` with `disabled`) says it by aria-disabled alone.
          for (const how of ["disabled", "aria-disabled"]) {
            const dead = await app.run(`(() => { const s = document.querySelector(${J(SEG)}).cloneNode(true); document.querySelector(${J(SEG)}).after(s); for (const b of s.querySelectorAll('button')) b.setAttribute(${J(how)}, 'true'); const r = [...s.querySelectorAll('button')].map((b) => [b.getAttribute('aria-checked') === 'true', __hc(b)]); s.remove(); return r; })()`);
            assert.deepEqual(dead.map(([made]) => made).sort(), [false, true], `${tag}: one made, one not`);
            for (const [made, e] of dead) assert.deepEqual([e.bg, e.ink], made ? [sys.GrayText, sys.Canvas] : [CLEAR, sys.GrayText], `${tag}: ${how}, a choice ${made ? "made" : "not made"}`);
          }

          // Last on this page: pressed, the page shown in Settings' list opens Models' own first page.
          if (nav) await keeps(`${NAV}[aria-current="page"]`, nav.on, true);

          // The setup sheet: its primary button beside its second one, and a choice with no older class beside it.
          await at(app, { ...v, mode, forced, ...SETUP });
          await app.run(PROBE);
          const lead = await read(app, ".us-page .u-btn.pri");
          assert.deepEqual([lead.bg, lead.ink], [sys.Highlight, sys.HighlightText], `${tag}: the primary button`);
          assert.notEqual(lead.bg, btn.bg);
          await openSetup(app);
          for (const b of await app.run(`[...document.querySelectorAll('.u-sheet .u-sheet-f .u-btn:not(.quiet, :disabled, [aria-disabled=true])')].map((e) => [e.matches('.pri'), __hc(e)])`))
            assert.deepEqual(paint(b[1]), b[0] ? { bg: sys.Highlight, ink: sys.HighlightText, shadow: HAIR(CLEAR) } : { bg: sys.ButtonFace, ink: sys.ButtonText, shadow: HAIR(sys.ButtonBorder) }, `${tag}: the sheet's foot`);
          assert.equal((await read(app, '.u-sheet .u-seg > button[aria-checked="true"]')).bg, sys.Highlight, `${tag}: the sheet's choice`);

          // A composer's chips: whole pills, the words on them the system's.
          await at(app, { ...v, mode, forced, ...COMPOSER });
          await openComposer(app);
          await app.run(PROBE);
          const chips = await app.run(`[...document.querySelectorAll('.comp .u-btn:is(.u-mp-chip, .u-mp-place):not(:disabled, [aria-disabled=true])')].filter((e) => e.getClientRects().length).map(__hc)`);
          assert.ok(chips.length, `${tag}: a chip is drawn`);
          for (const c of chips) assert.deepEqual(paint(c), { bg: sys.ButtonFace, ink: sys.ButtonText, shadow: HAIR(sys.ButtonBorder) }, `${tag}: a chip`);

          // The desktop's page numbers (a finger has none).
          if (ids) {
            const pages = ROUTES(ids).find((r) => r.name === "provider");
            await at(app, { ...v, mode, forced, hash: pages.hash, ready: `${pages.ready} && !!document.querySelector('.us-page .ppg .ppi[aria-current="page"]')` });
            await app.run(PROBE);
            const page = await read(app, '.us-page .ppg .ppi[aria-current="page"]');
            assert.deepEqual([page.bg, page.ink], [sys.Highlight, sys.HighlightText], `${tag}: the page number shown`);
          }

          await fieldsHold(app, { ...v, mode }, ask, tag);
          await wrappedHold(app, { ...v, mode }, secret, tag);

          // A View on the kit, High Contrast's palette as the app's mode and the other way round.
          for (const scheme of MODES) await viewHolds(app, { ...v, mode, scheme, forced }, `${tag}, a View in the ${scheme === "ink" ? "dark" : "light"} palette`);
        }
      }
    } finally {
      await app.close();
    }
  });
