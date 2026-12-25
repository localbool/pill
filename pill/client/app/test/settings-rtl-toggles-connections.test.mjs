// Settings' toggles and Devices' Connections, left to right and right to left (itm_01MAFY6G3HVXCJHE8B3DX5AEWJ;
// waves/active #55215): a switch's knob stays in its track and travels to its end; a toggle's words start at its row's
// start with a full stop at their own end; every way on Connections is one row of one height, its words from the start,
// its control and its dots on shared end edges, its address never cut at any width; the word beside "Ways to reach your
// hub" is level with it and never over it; and the price editor's foot turns with the page. By a `dir` attribute and by
// the page's CSS `direction` alike. First what the source says, then a headless Chrome on the real app.
//
// Every pass (a view, a mode and a direction) is held on its own: what it draws is counted in that pass, never the
// most any pass drew. Each measure is then shown to fail on rules that break it (`OLD`), so none passes by reading
// nothing. The ways there and the measures are settings-rtl-toggles-connections-shots.mjs's.
//
// The live half needs a browser and a hub (CHROME, target/release/pill-hub), so CI's browser-free run leaves it to
// `npm test`. SETTINGS_RTL_DIST=<built app> reads another build than dist/ (one from before this change fails it).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FOOT, FOOT_VIEWS, KNOBS, LABELS, MODES, ROWS, STOPS, VIEWS, WAYS, open, openClaudeCode, openConnections, openHard, openPrices, turned, wait } from "./settings-rtl-toggles-connections-shots.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const J = JSON.stringify;
const read = (p) => readFileSync(resolve(APP, "src", p), "utf8");
const flat = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
/** The body of the rule whose selector is exactly `sel`, the first after `from`. */
const body = (css, sel, from = 0) => {
  const at = css.indexOf(`${sel} {`, from);
  assert.ok(at >= 0, `no rule ${sel}`);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)).trim();
};

// ---- What the source says ----

test("a toggle's words start at the start, and its switch names no physical side", () => {
  const css = flat("design/unified.css");
  assert.match(body(css, ".u-toggle"), /text-align: start;/);
  const rules = [...css.matchAll(/([^{}]*\.u-(?:switch|toggle)(?![\w-])[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(rules.length >= 20, `${rules.length} rules`);
  for (const [, sel, b] of rules) {
    assert.doesNotMatch(b, /(?:^|[;\s])(?:left|right|margin-left|margin-right|padding-left|padding-right)\s*:|text-align: (?:left|right)|translateX/, sel.trim());
    assert.doesNotMatch(sel, /\[dir|:dir\(/, sel.trim());
  }
  assert.ok(rules.filter(([, s, b]) => /> i $/.test(s) && /inset-inline-start:/.test(b)).length >= 8, "the knob's eight places");
});

test("Connections names no physical side, asks no width, and gives the word beside its heading no rule of its own", () => {
  const css = flat("design/connections.css");
  assert.doesNotMatch(css, /[;{\s](?:left|right|margin-left|margin-right|padding-left|padding-right)\s*:|text-align: (?:left|right)/);
  assert.doesNotMatch(css, /@container|container-type|dcx-mode|u-set-note|dcx-a\b|dcx-up|dcx-down/);
  assert.doesNotMatch(css, /text-overflow|white-space: nowrap/, "nothing on a row is cut");
  assert.match(flat("design/settings-ends.css"), /:first-child > \.u-set-note \{ top: 0; \}/);
  const ways = read("settings/DeviceConnections.tsx");
  assert.doesNotMatch(ways, /dcx-mode|dcx-a"|dcx-up|dcx-down|IconBtn|OFFER_NAME/);
  // The row's More stands beside the switch's label, never in it: a press on it would turn the switch.
  assert.ok(ways.indexOf("<LMore ") > ways.indexOf("</label>") && !/<label[^]*<LMore[^]*<\/label>/.test(ways));
});

test("a field's label starts at the start, may be a screen reader's alone, and its help reads its own way", () => {
  assert.match(body(flat("design/unified.css"), ".u-field > label"), /text-align: start;/);
  const field = read("kit/Field.tsx").replace(/\s+/g, " ");
  assert.match(field, /<label for=\{id\} class=\{props\.labelHidden \? "u-sr" : undefined\}>/);
  // Nothing at all is drawn with nothing to say, so `.u-field-h:empty` keeps its place shut.
  assert.match(field, /<Show when=\{said\(\)\}> <bdi>\{said\(\)\}<\/bdi> <\/Show>/);
});

// Said through the form (0,5,0), over a sheet's own rule for its buttons (`.stf>.set.stfa>.btn` in app.css, 0,4,0), which
// sets `margin: 0`; the live test below holds where it then stands.
test("the price editor's Reset to default says its margin by the end, never the right, and outranks the sheet's own", () => {
  const rules = [...flat("design/r5b-accounts-usage.css").matchAll(/([^{}]*\.r5p-reset)\{([^}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
  const sel = ".stf>.set.stfa.r5p-acts>.r5p-reset";
  assert.deepEqual(rules, [[sel, "margin-inline-end:auto"], [sel, "grid-column:1/-1"], [`:is(.phn,.phw) ${sel}`, "grid-column:1/-1"]]);
  const css = flat("design/r5b-accounts-usage.css");
  assert.match(css, /@container sdb \(max-width:359\.98px\)\{ \.stf>\.set\.stfa\.r5p-acts>\.btn\{min-width:56px\} \}/, "narrow, the three still in a row");
  assert.match(css, /@container sdb \(max-width:303\.98px\)\{ \.stf>\.set\.stfa\.r5p-acts:has\(>\.r5p-reset\)\{display:grid;grid-template-columns:minmax\(0,1fr\) auto\} \.stf>\.set\.stfa\.r5p-acts>\.btn:not\(\.r5p-reset\)\{justify-self:end\} \.stf>\.set\.stfa\.r5p-acts>\.r5p-reset\{grid-column:1\/-1\} \}/, "too narrow for three, Reset on a row of its own first");
  assert.match(css, /@container sdb \(max-width:319\.98px\)\{ :is\(\.phn,\.phw\) \.stf>\.set\.stfa\.r5p-acts:has\(>\.r5p-reset\)\{display:grid;grid-template-columns:minmax\(0,1fr\) auto\} :is\(\.phn,\.phw\) \.stf>\.set\.stfa\.r5p-acts>\.btn:not\(\.r5p-reset\)\{justify-self:end\} :is\(\.phn,\.phw\) \.stf>\.set\.stfa\.r5p-acts>\.r5p-reset\{grid-column:1\/-1\} \}/, "too narrow for three, Reset on a row of its own first");
  assert.doesNotMatch(css.slice(css.indexOf(".r5p-acts{")), /\.r5p-(?:acts|reset)[^{}]*\{[^}]*\border:/, "drawn in the Tab key's order at every width");
  assert.match(flat("design/app.css"), /\.stf>\.set\.stfa>\.btn\{[^}]*margin:0/, "what it outranks");
});

test("a toggle's name and hint, and a way's name, address and state, are each a <bdi>", () => {
  const field = read("kit/Field.tsx");
  const toggle = field.slice(field.indexOf("export function Toggle")).replace(/\s+/g, " ");
  assert.match(toggle, /<span class="u-toggle-n" id=\{id\}> <bdi>\{props\.label\}<\/bdi> <\/span>/);
  assert.match(toggle, /<span class="u-toggle-s" id=\{`\$\{id\}-h`\}> <bdi>\{props\.hint\}<\/bdi> <\/span>/);
  const ways = read("settings/DeviceConnections.tsx");
  for (const w of ["<bdi>{props.name}</bdi>", "<bdi>{props.state}</bdi>", '<bdi dir="ltr">{props.where}</bdi>']) assert.ok(ways.includes(w), w);
});

// ---- What Chrome draws ----

const live = !!process.env.CHROME && existsSync(resolve(APP, "../../target/release/pill-hub"));
const skip = !live && "needs pill-hub and CHROME";
const dist = process.env.SETTINGS_RTL_DIST ? resolve(process.env.SETTINGS_RTL_DIST) : "";
/** The board's own `text-align` as itm_01MADMSY1FWQZ0HH06A0Y46CX2 leaves it. */
const SCR_START = ".scr { text-align: start }";
const NAME = ".us-page .u-toggle-n";
const HINT = ".us-page .u-toggle-s";

/** The rules this change replaced, each laid over the app's own by the same selectors. */
const KNOB_OLD = (off, on, travel) => `${off} { inset-inline-start: auto; left: calc(44px - var(--u-sw-w) + 3px); } ${off.replace(" > i", ":is([dir=rtl],[dir=rtl] *) > i")} { left: 3px; } ${on} { inset-inline-start: auto; transform: translateX(${travel}); }`;
const P = 'html[data-u-at="phone"]';
const OLD = {
  knob: `.u-switch > i { inset-inline-start: auto; left: 3px; } .u-switch[aria-checked="true"] > i { inset-inline-start: auto; transform: translateX(12px); }
    @media (pointer: coarse) { ${KNOB_OLD(".u-toggle > .u-switch > i", '.u-toggle > .u-switch[aria-checked="true"] > i', "var(--u-sw-on)")} }
    ${KNOB_OLD(`${P} .u-toggle > .u-switch > i`, `${P} .u-toggle > .u-switch[aria-checked="true"] > i`, "var(--u-sw-on)")}`,
  align: ".u-toggle { text-align: left; }",
  bidi: ".u-toggle bdi { unicode-bidi: normal; direction: inherit; }",
  // What the rows stood on before, or would without the rule that holds each measure.
  cut: ".u-set-col .dcx-h .u-toggle-s { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  nudge: ".u-set-col .dcx-r > .us-more > .u-ic { translate: 4px; }",
  dots: ".u-set-col .dcx-r > .us-more.us-more { margin-inline-end: -6px !important; }",
  paired: ".u-set-col .dcx-p { min-width: 72px; text-align: left; }",
  high: ".u-set-col .dcx-h.dcx-h { min-height: 72px !important; }",
  level: ".us-page.us-page .u-set-col > .u-set-sec:first-child > .u-set-note { margin-top: -3px; }",
  side: ".us-page .u-set-col > .u-set-sec > .u-set-note { inset-inline-end: auto !important; right: 0 !important; }",
  reset: ".stf>.set.stfa.r5p-acts.r5p-acts>.r5p-reset { margin-inline-end: 0; }",
};
/** `css` laid over the app's sheets while `fn` runs. Never a <style>: a page's policy may refuse one. */
async function over(app, css, fn) {
  await app.run(`(() => { const s = new CSSStyleSheet(); s.replaceSync(${J(css)}); globalThis.__over = [...document.adoptedStyleSheets]; document.adoptedStyleSheets = [...globalThis.__over, s]; return true; })()`);
  await wait(300);
  try {
    return await fn();
  } finally {
    await app.run(`document.adoptedStyleSheets = globalThis.__over; true`);
    await wait(300);
  }
}
/** The page held to `probe` in this pass alone. */
async function holds(app, at, what, probe) {
  const got = await app.run(probe);
  assert.deepEqual(got.bad, [], `${at}: ${what}`);
  return got;
}
/** The same measure on what it replaced: it must miss, for the reason `why` says. */
async function misses(app, at, css, probe, why) {
  const got = await over(app, css, () => app.run(probe));
  assert.ok(got.bad.some((b) => why.test(b)), `${at}: the old rules pass ${why}: ${J(got.bad)}`);
  console.log(`red ${at}: ${got.bad[0]}`);
}
const direction = async (app, at, way) => assert.equal(await app.run(`getComputedStyle(document.querySelector('.us-page')).direction`), way === "ltr" ? "ltr" : "rtl", `${at}: the page is turned`);

/** `each(app, at, way, mode)` for every mode and direction of view `v`, opened by `go`, in the test `t`. */
async function passes(t, v, go, each) {
  const app = await open(v, { dist, signal: t.signal });
  let n = 0;
  try {
    for (const m of MODES) {
      await go(app, m.mode);
      for (const way of Object.keys(WAYS)) {
        const at = `${v.name} ${m.name} ${way}`;
        await turned(app, way, async () => {
          await direction(app, at, way);
          await each(app, at, way, m);
        });
        n++;
        console.log(`pass ${at}`);
      }
    }
  } finally {
    await app.close();
  }
  assert.equal(n, MODES.length * Object.keys(WAYS).length, `${v.name}: every pass ran`);
}

for (const v of [VIEWS.desktop, VIEWS.tablet, VIEWS.phone]) {
  test(`Claude Code's toggles, ${v.name}: knobs in their tracks, words from the start, a full stop at its own end`, { skip }, async (t) => {
    await passes(t, v, openClaudeCode, async (app, at, way) => {
      const knobs = await holds(app, at, "knobs", KNOBS);
      assert.ok(knobs.on >= 1 && knobs.off >= 1, `${at}: a switch on and one off: ${J(knobs)}`);
      const words = await holds(app, at, "words", LABELS);
      assert.ok(words.names >= 2 && words.hints >= 1, `${at}: names and hints: ${J(words)}`);
      await over(app, SCR_START, () => holds(app, at, "words over .scr { start }", LABELS));
      await holds(app, at, "a name's full stop", STOPS(NAME));
      await holds(app, at, "a hint's full stop", STOPS(HINT));
      // One that cannot be pressed keeps its knob's place.
      const last = `[...document.querySelectorAll('.us-page .u-switch')].at(-1)`;
      await app.run(`${last}.disabled = true; true`);
      await holds(app, at, "a disabled switch's knob", KNOBS);
      await app.run(`${last}.disabled = false; true`);
      if (way === "ltr") return;
      await misses(app, at, OLD.align, LABELS, /off the start edge/);
      await misses(app, at, OLD.bidi, STOPS(HINT, { flush: false }), /full stop of the English/);
      // By `dir`, the old rules placed the knob's track but not its travel under a finger; under a mouse, neither.
      await misses(app, at, OLD.knob, KNOBS, /outside its track|of its track, not 3/);
    });
  });
}

for (const v of Object.values(VIEWS)) {
  test(`Connections, ${v.name}: one row a way, its words from the start and its ends in line, no address cut, the word level with the heading`, { skip }, async (t) => {
    await passes(t, v, openConnections, async (app, at, way) => {
      const got = await holds(app, at, "the rows", ROWS);
      console.log(`     ${at}: ${J({ ...got, bad: undefined })}`);
      assert.deepEqual([got.rows, got.ends, got.whole, got.dots, got.word], [4, 3, 3, 3, "Automatic"], `${at}: three ways and one offered: ${J(got)}`);
      assert.deepEqual(got.presses.slice(0, 3), [1, 2, 2], `${at}: a switch and a menu, nothing more: ${J(got)}`);
      // A small window with the sidebar open leaves the column a phone's width: the same two lines a row, its state beside
      // its name, and where it points whole (`whole`, above), its port too.
      if (v.name === "narrow") assert.ok(got.column <= 360, `${at}: a column of 360 or under: ${J(got)}`);
      assert.deepEqual([got.wraps, got.states, got.under], [0, 2, 0], `${at}: every row on its two lines, its state beside its name: ${J(got)}`);
      const knobs = await holds(app, at, "knobs", KNOBS);
      assert.deepEqual([knobs.on, knobs.off], [1, 1], `${at}: one way on, one off`);
      const words = await holds(app, at, "words", LABELS);
      assert.deepEqual([words.names, words.hints], [4, 3], `${at}: pill.link says where it goes by its name`);
      await over(app, SCR_START, () => holds(app, at, "the rows over .scr { start }", ROWS));
      for (const cell of [NAME, ".us-page .dcx-st"]) await holds(app, at, "a full stop", STOPS(cell, { flush: false }));

      await misses(app, at, OLD.nudge, ROWS, /the dots are -?4px off the middle/);
      await misses(app, at, OLD.dots, ROWS, /the button ends .*px past the rows/);
      await misses(app, at, OLD.high, ROWS, /px high, not 56/);
      await misses(app, at, OLD.level, ROWS, /off the name's line/);
      await misses(app, at, way === "ltr" ? OLD.paired : OLD.paired.replace("left", "right"), ROWS, /off the first row's/);
      if (way === "ltr") return;
      await misses(app, at, OLD.align, LABELS, /off the start edge/);
      await misses(app, at, OLD.side, ROWS, /the word is/);
      await misses(app, at, OLD.bidi, STOPS(".us-page .dcx-st", { flush: false }), /full stop of the English/);
    });
  });
}

test("Connections in a section of any width, 253 to 760: the same row, no address cut, the word never over the heading", { skip }, async (t) => {
  for (const v of [VIEWS.desktop, VIEWS.tablet]) {
    await passes(t, v, openConnections, async (app, at) => {
      const wide = (px, css = "") => `${css} .us-page .u-set-col { width: ${px}px !important; max-width: none !important; }`;
      for (const px of [253, 280, 328, 361, 461, 600, 760]) {
        const got = await over(app, wide(px), () => holds(app, `${at} ${px}`, "the rows", ROWS));
        assert.deepEqual([got.width, got.rows, got.whole], [px, 4, 3], `${at} ${px}`);
      }
      await misses(app, `${at} 253`, wide(253, OLD.cut), ROWS, /its address is cut/);
    });
  }
});

for (const [v, held] of [[VIEWS.phone, "Pinned"], [VIEWS.narrow, "Temporary"]]) {
  test(`Connections' hard case, ${v.name}: ${held}, a long address no one answers at, an address refused`, { skip }, async (t) => {
    await passes(t, v, (app, mode) => openHard(app, mode, held), async (app, at) => {
      const got = await holds(app, at, "the rows", ROWS);
      assert.deepEqual([got.ends, got.whole, got.dots, got.word], [4, got.rows, 4, held], `${at}: four ways, every address whole: ${J(got)}`);
      assert.ok(got.wraps >= 1, `${at}: the long address wraps rather than being cut: ${J(got)}`);
      await holds(app, at, "words", LABELS);
      const pin = await app.run(`[...document.querySelectorAll('.us-page .dcx-pin')].map((p) => [p.textContent, p.closest('.dcx-r').classList.contains('use'), Math.round(p.querySelector('.u-ic').getBoundingClientRect().width)])`);
      assert.deepEqual(pin, [[held, true, 14]], `${at}: one glyph, on the way in use`);
      // What was wrong with the address under the field, its full stop at its own end, and Add anyway under that.
      await holds(app, at, "the refusal's full stop", STOPS(".us-page .dcx-add .u-field-h", { flush: false }));
      const add = await app.run(`(() => { const f = document.querySelector('.us-page form.dcx-add'), b = (s) => f.querySelector(s).getBoundingClientRect(); const i = b('input'), a = b('button[type=submit]'), h = b('.u-field-h'), y = b('.dcx-any'); return { line: Math.abs((i.top + i.bottom) / 2 - (a.top + a.bottom) / 2) <= 1, under: h.top >= i.bottom && y.top >= h.bottom, apart: Math.min(i.right, a.right) <= Math.max(i.left, a.left), label: getComputedStyle(f.querySelector('label')).position, says: f.querySelector('.u-field-h').textContent.trim() }; })()`);
      assert.deepEqual(add, { line: true, under: true, apart: true, label: "absolute", says: "Couldn't reach that address." }, at);
    });
  });
}

for (const v of Object.values(FOOT_VIEWS)) {
  test(`Model prices, ${v.name}: Reset to default across from Cancel and Save, and right to left the same, turned`, { skip }, async (t) => {
    let ltr = null;
    await passes(t, v, openPrices, async (app, at, way) => {
      const { order, above, width } = await holds(app, at, "the foot", FOOT);
      console.log(`     ${at}: ${J({ order, above, width })}`);
      assert.deepEqual(order.map(([n]) => n), ["Reset to default", "Cancel", "Save"], at);
      // On Save's line wherever the three fit with room to spare; on a phone under 352px, and a window just over the phone's 600, over it.
      assert.equal(above, ["small-phone", "folded-phone", "tight"].includes(v.name), `${at}: Reset ${above ? "over Save" : "on Save's line"} in ${width}px`);
      if (way === "ltr") ltr = order;
      order.forEach(([n, from, to], i) => assert.ok(Math.abs(from - ltr[i][1]) <= 1 && Math.abs(to - ltr[i][2]) <= 1, `${at}: ${n} at ${from}..${to}, left to right ${ltr[i][1]}..${ltr[i][2]}`));
      // Without its margin the sheet's own rule keeps it beside Cancel, as it was; on a row of its own, as wide as the foot.
      await misses(app, at, OLD.reset, FOOT, above ? /Reset is stretched/ : /Reset is .*off the foot's start/);
    });
  });
}
