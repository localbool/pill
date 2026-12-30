// A filled control under the pointer (design/hover-fill.css): its fill steps on and its words stay. No fade of a whole
// control, which took its words under 4.5:1 with it; and what is drawn instead reads in every palette, on every surface a
// control stands on, in every accent. Read from the stylesheets and the palettes: the running app is
// button-hover-ui.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { SRC, load, random, randomHex } from "./appearance-lib.mjs";

const C = await load("appearance/color.ts");
const P = await load("appearance/palettes.ts");
const S = await load("appearance/sheet.ts");
const { contrast, mix } = C;

const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
const sheets = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".css"))
  .map((e) => join(e.parentPath, e.name))
  // A View's own page has its own kit, whose hovers already step.
  .filter((f) => !relative(SRC, f).startsWith("sidebar-pages"));
const unified = bare(readFileSync(join(SRC, "design/unified.css"), "utf8"));
const hover = bare(readFileSync(join(SRC, "design/hover-fill.css"), "utf8"));

/** Percent of the text in a `color-mix(in srgb, var(--u-text) N%, …)` token. */
const share = (name) => {
  const said = [...unified.matchAll(new RegExp(`${name}: color-mix\\(in srgb, var\\(--u-(?:text|on-button)\\) (\\d+)%`, "g"))].map((m) => Number(m[1]));
  assert.equal(said.length, 2, `${name}: on the root, and again on a frame that says its mode`);
  assert.equal(said[0], said[1], name);
  return said[0] / 100;
};
const [WASH, PRI, LIT, LIT_FAULT] = ["--u-wash", "--u-wash-pri", "--u-lit-2", "--u-lit-fault"].map(share);

test("nothing with words fades under the pointer", () => {
  // What has no words of its own: the wordmark, a new project's picture; and what is already off.
  const HELD = new Set([".wmk:hover", ".np-tile:hover:not(:disabled)", ".s10g.pr .btn.ton:disabled:hover"]);
  const fades = [];
  for (const file of sheets) {
    for (const [, sel, body] of bare(readFileSync(file, "utf8")).matchAll(/([^{};]*:hover[^{};]*)\{([^{}]*)\}/g)) {
      const o = /(?:^|[;\s])opacity:\s*(0?\.\d+|\d+%)/.exec(body);
      if (!o || HELD.has(sel.trim()) || /::before|::after|\.te-r|:disabled$|\[aria-disabled="true"\]:hover$/.test(sel.trim())) continue;
      fades.push(`${relative(SRC, file)}: ${sel.trim().replace(/\s+/g, " ")} { opacity: ${o[1]} }`);
    }
  }
  assert.deepEqual(fades, []);
});

test("the wash is over every fill a sheet gives, and never where the pointer cannot hover", () => {
  assert.match(hover, /background-image: linear-gradient\(var\(--u-wash\), var\(--u-wash\)\) !important/);
  assert.match(hover, /@media \(hover: hover\) and \(forced-colors: none\), \(any-hover: hover\) and \(any-pointer: fine\) and \(forced-colors: none\)/);
  // A picture on one of these at rest would go under the pointer.
  for (const file of sheets) {
    for (const [, sel, body] of bare(readFileSync(file, "utf8")).matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
      if (/\.(?:u-btn|btn|chip)(?![\w-])[^\s>+~]*$/.test(sel.trim()) && !file.endsWith("hover-fill.css")) assert.doesNotMatch(body, /background(?:-image)?:[^;]*(?:url\(|gradient\()/, `${relative(SRC, file)}: ${sel.trim()}`);
    }
  }
});

test("a control with a step of its own under the pointer takes no second one from the wash", () => {
  // The controls the shared rule reaches, told by the last part of a selector.
  const OWN = /(?:^|[^\w-])(?:\.u-btn|\.btn|\.olk|\.onb-btn|\.chx|\.phr|select)(?![\w-])/;
  const twice = [];
  for (const file of sheets) {
    if (file.endsWith("hover-fill.css")) continue;
    for (const [, sel, body] of bare(readFileSync(file, "utf8")).matchAll(/([^{};]*:hover[^{};]*)\{([^{}]*)\}/g)) {
      const fill = /(?:^|[;\s])background(?:-color)?:\s*([^;]+)/.exec(body)?.[1].trim();
      if (!fill || /--u-wash/.test(body)) continue;
      for (const one of sel.split(/,(?![^(]*\))/)) {
        const last = one.trim().split(/[\s>+~]+(?![^(]*\))/).at(-1);
        if (!OWN.test(last) || /::(?:before|after)/.test(last)) continue;
        // The shared rule leaves out a quiet button (Inbox's Clear and its tabs' action are two); `.aconf`'s is `.btn.ghost`, which says it.
        if (/\.quiet|\.ih-clear|\.mbi-tabs|\.aconf/.test(one)) continue;
        twice.push(`${relative(SRC, file)}: ${one.trim().replace(/\s+/g, " ")}`);
      }
    }
  }
  assert.deepEqual(twice, []);
});

test("a control's words, its badge and the fault's word read on the step in all twelve palettes, and the step shows", () => {
  const low = [];
  for (const p of P.PALETTES) {
    for (const shade of ["dark", "light"]) {
      const m = p[shade], need = p.id === "high-contrast" ? 7 : 4.5;
      for (const on of ["ground", "panel", "control", "control_g", "float", "float_step"]) {
        const fill = mix(m[on], m.text, WASH), quiet = mix(m.text_muted, m.text, LIT);
        const read = {
          name: contrast(m.text, fill),
          quiet: contrast(quiet, fill),
          fault: contrast(mix(m.fault, m.text, LIT_FAULT), fill),
          // The place chip's "VM" and "+3" (kit/model-picker.css): 25% of the text in the quiet ink, on 8% of it over the chip.
          badge: contrast(mix(quiet, m.text, 0.25), mix(fill, m.text, 0.08)),
        };
        for (const [k, v] of Object.entries(read)) if (v < need) low.push(`${p.id} ${shade} ${on}: ${k} ${v.toFixed(2)}`);
        if (contrast(fill, m[on]) < 1.08) low.push(`${p.id} ${shade} ${on}: step ${contrast(fill, m[on]).toFixed(3)}`);
      }
      // Danger: outlined, its word on 8% of itself (detail-pages.css); filled, the page's own ink on it, 20% nearer the text.
      const lit = mix(m.fault, m.text, LIT_FAULT);
      for (const on of ["ground", "panel", "control"]) if (contrast(lit, mix(m[on], lit, 0.08)) < need) low.push(`${p.id} ${shade} ${on}: outlined danger`);
      if (contrast(m.ground, mix(m.fault, m.text, 0.2)) < 4.5) low.push(`${p.id} ${shade}: filled danger`);
      const pri = C.fillWash(m.button, m.on_button);
      assert.equal(pri.color, m.on_button, `${p.id} ${shade}: the page's own wash`);
      assert.equal(pri.alpha, PRI);
      if (contrast(m.on_button, mix(m.button, pri.color, PRI)) < need) low.push(`${p.id} ${shade}: primary`);
    }
  }
  assert.deepEqual(low, []);
});

test("a filled button's words read on its step in every accent, and in any color a member picks", () => {
  const rnd = random(84);
  const any = Array.from({ length: 400 }, () => randomHex(rnd));
  for (const p of P.PALETTES) {
    for (const shade of ["dark", "light"]) {
      for (const accent of [...P.ACCENTS.map((a) => a.id), ...any.slice(0, 40)]) {
        const vars = S.accentVars(accent, p, shade), fill = vars["--u-button"], on = vars["--u-on-button"];
        const w = C.fillWash(fill, on), lit = mix(fill, w.color, w.alpha);
        assert.equal(vars["--u-wash-pri"], C.withAlpha(w.color, w.alpha));
        assert.ok(contrast(on, lit) >= 4.5, `${p.id} ${shade} ${accent}: ${contrast(on, lit).toFixed(2)}`);
      }
    }
  }
  for (const fill of any) {
    const on = C.onFill(fill), w = C.fillWash(fill, on);
    assert.ok(contrast(on, mix(fill, w.color, w.alpha)) >= 4.5, fill);
  }
});
