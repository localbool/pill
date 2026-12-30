// Wave 0, Base 1 and Base 3 (UNIFIED_SPEC sections 2, 3, 5.2 and 5.3), read from the files themselves: every token of
// section 2 is defined, Dark and Light each set every colour role, the phone and a coarse pointer set their measures,
// the kit additions K6, K7, K8 and K11 are there, no colour is orange, nothing writes a window width query, the
// stylesheet loads right after design/app.css, and the sprite carries the four new icons in its own style.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const css = readFileSync(resolve(SRC, "design/unified.css"), "utf8");
const picker = readFileSync(resolve(SRC, "kit/model-picker.css"), "utf8");
const sprite = readFileSync(resolve(SRC, "design/sprite.svg"), "utf8");
const main = readFileSync(resolve(SRC, "main.tsx"), "utf8");

/** The declarations of the first rule whose selector is exactly `sel`. */
function block(sel) {
  const at = css.indexOf(`\n${sel} {`);
  assert.ok(at >= 0, `a rule for ${sel}`);
  const open = css.indexOf("{", at);
  return css.slice(open + 1, css.indexOf("\n}", open));
}
/** A selector list's parts, split only on the commas outside parentheses. */
function topLevel(sel) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < sel.length; i++) {
    if (sel[i] === "(") depth++;
    else if (sel[i] === ")") depth--;
    else if (sel[i] === "," && depth === 0) {
      out.push(sel.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(sel.slice(from).trim());
  return out.filter(Boolean);
}
const defines = (body) => new Map([...body.matchAll(/(--u-[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

// #deded9: Light's float (--u-paper-3), a step down from the paper, one tone with the boards' Light --control (app.css).
const PALETTE = new Set(["#121311", "#1d1e1b", "#2a2b27", "#f4f4f1", "#e7e7e2", "#deded9", "#9fa197", "#5a5c54", "#ff5c6c", "#c0182a", "#d6d6d0"]);

const SECTION_2 = {
  brand: ["--u-ink", "--u-ink-2", "--u-ink-3", "--u-paper", "--u-paper-2", "--u-paper-3", "--u-ash", "--u-graphite", "--u-sans", "--u-mono"],
  roles: ["--u-ground", "--u-panel", "--u-control", "--u-control-g", "--u-text", "--u-text-2", "--u-line", "--u-rule", "--u-button", "--u-on-button", "--u-fault", "--u-shade", "--u-scrim", "--u-shadow-pop", "--u-shadow-float", "--u-shadow-window"],
  type: ["--u-t-ui", "--u-t-name", "--u-t-read", "--u-t-title", "--u-t-code", "--u-t-small", "--u-t-page"],
  shape: ["--u-r-panel", "--u-r-window", "--u-r-pill", "--u-ease", "--u-ease-out", "--u-ease-nav", "--u-fast", "--u-move", "--u-sheet", "--u-push"],
  measures: ["--u-rail", "--u-side", "--u-bar", "--u-gutter", "--u-read", "--u-wide", "--u-tap", "--u-row", "--u-ic", "--u-ctx", "--u-dock", "--u-safe-t", "--u-safe-b"],
  kit: ["--u-ic-s", "--u-r-hover", "--u-row-2", "--u-row-e-cap"],
};

test("Base 1: every token of section 2 resolves on the root, with the values the spec gives", () => {
  const root = defines(block(":root"));
  for (const [group, names] of Object.entries(SECTION_2)) for (const n of names) assert.ok(root.has(n), `${group}: ${n}`);
  const want = {
    "--u-ink": "#121311",
    "--u-paper": "#f4f4f1",
    "--u-ash": "#9fa197",
    "--u-graphite": "#5a5c54",
    "--u-fault": "#ff5c6c",
    "--u-r-panel": "12px",
    "--u-r-window": "16px",
    "--u-r-pill": "999px",
    "--u-fast": "120ms",
    "--u-move": "220ms",
    "--u-sheet": "280ms",
    "--u-push": "360ms",
    "--u-rail": "52px",
    "--u-side": "clamp(232px, 20vw, 480px)",
    "--u-bar": "44px",
    "--u-gutter": "16px",
    "--u-read": "760px",
    "--u-tap": "32px",
    "--u-row": "32px",
    "--u-row-2": "48px",
    "--u-row-e-cap": "62%",
    "--u-ic": "18px",
    "--u-ic-s": "16px",
    "--u-r-hover": "8px",
    "--u-ctx": "320px",
    "--u-dock": "0px",
  };
  for (const [n, v] of Object.entries(want)) assert.equal(root.get(n), v, n);
  // The context roles: on the ground by default, on a panel, on what floats.
  for (const sel of [".u-on-panel", ".u-on-float"]) {
    const c = defines(block(sel));
    for (const n of ["--u-surf", "--u-step", "--u-hover"]) assert.ok(c.has(n), `${sel} ${n}`);
  }
});

test("Base 1: Light sets every colour role Dark sets, with the spec's values", () => {
  const light = defines(block('html[data-mode="paper"],\n.pd[data-mode="paper"]'));
  for (const n of ["--u-ground", "--u-panel", "--u-control", "--u-control-g", "--u-text", "--u-text-2", "--u-line", "--u-button", "--u-on-button", "--u-fault", "--u-shade", "--u-scrim"]) assert.ok(light.has(n), n);
  assert.equal(light.get("--u-fault"), "#c0182a");
  assert.equal(light.get("--u-line"), "#d6d6d0");
  assert.equal(light.get("--u-ground"), "var(--u-paper)");
  assert.equal(light.get("--u-control"), "var(--u-float)", "a step past the panel, never the page's own colour");
});

test("a panel's row pointed at is the text's own tone, on every panel; the answer bars' field and buttons in Light are the ground", () => {
  const tidy = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s*([{};:,>])\s*/g, "$1").replace(/\s+/g, " ");
  const sheets = new Map(readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith(".css")).map((f) => [f, tidy(readFileSync(resolve(SRC, f), "utf8"))]));
  assert.equal(defines(block(".u-on-panel")).get("--u-hover"), "color-mix(in srgb, var(--u-text) 4%, transparent)");
  // A share of the control over the panel is 1.05:1: nothing seen.
  assert.deepEqual([...sheets].filter(([, s]) => /var\(--u-control\) 60%/.test(s)).map(([f]) => f), []);
  const light = ':is(html[data-mode="paper"] .bd,.pd[data-mode="paper"]) ';
  const has = (f, rule) => assert.ok(sheets.get(f).includes(tidy(light + rule)), `${f}: ${rule}`);
  has("asks/ask-view.css", ".akv .akb .akf-r{background:var(--u-ground)}");
  has("asks/ask-view.css", ".akv :is(.akb,.akn-foot){background:color-mix(in srgb,var(--u-text) 9%,var(--u-ground));--step:var(--u-ground)}");
  has("asks/ask-view.css", ".akn-foot{--u-step:var(--u-ground)}");
  has("design/asks-focus.css", ".akb-acts>.akb-cm{background:var(--u-ground)}");
  assert.match(sheets.get("design/secret.css"), /\.um-secret-bar\{background:color-mix\(in srgb,var\(--u-text\) 9%,var\(--u-ground\)\);--step:var\(--u-ground\);--u-step:var\(--u-ground\);\}/);
  // A file's preview lays its sheet or window over the tile, a panel: in Light on the page's tone, never the control's.
  const showcase = sheets.get("deliverables/library/showcase.css");
  assert.match(showcase, /html\[data-mode=paper\] \.dlx-show\{--_paper:var\(--u-ground\)\}/);
  assert.equal(showcase.match(/var\(--u-control\)/g).length, 1, "said once, for Dark");
  // Quiet words and a placeholder on a control's tone read at 4.5:1 up to 5% of the text over it: a field in focus is 8% on
  // the page and 4% on a panel, in both modes, and a tag on a control says its words in the text's own ink.
  // A request's field stands on a question's surface too (`.akq-card`), which is the panel's.
  for (const [f, box, on = ".u-on-panel"] of [["deliverables/pullRequest/pr-card.css", ".fpr-compose", ":is(.u-on-panel,.akq-card)"], ["design/vault-password.css", ".vpf-box"]]) {
    const focus = [...sheets.get(f).matchAll(/([^{}]*):focus-within\{background:color-mix\(in srgb,var\(--u-text\) (\d+)%,var\(--u-step\)\);?\}/g)].map((m) => [m[1].trim(), m[2]]);
    assert.deepEqual(focus.filter(([sel]) => sel.endsWith(box)), [[box, "8"], [`${on} ${box}`, "4"]], f);
  }
  assert.match(sheets.get("kit/model-picker.css"), /\.u-mp-chip-src\{background:color-mix\(in srgb,var\(--u-text\) 10%,var\(--u-step\)\);color:var\(--u-text\);?\}/);
  assert.match(sheets.get("design/ni-p3-asks.css"), /\.nip-cred \.nip-cred-via\{color:var\(--u-text\);?\}/);
  // A Light-only step mixed from a control is past it, never the float's own tone, which a control is now.
  assert.ok(sheets.get("design/composer-superpowers.css").includes('html[data-mode="paper"] .snp-sheet.u-sheet-in{--snp-lit:color-mix(in srgb,var(--u-text) 5%,var(--u-control))}'), "a snippet's card pointed at");
  assert.ok(sheets.get("design/asks-fixes.css").includes(tidy(".aop .aop-o:is(:hover,:has(>input:checked)) .aop-r{background:color-mix(in srgb,var(--u-text) 8%,var(--step))}")), "Recommended on a lit option: past the option's own fill");
});

test("Base 1: the frame (.pd) says its own mode, as the root does: Light, Dark under a Light root, and what is drawn from the roles drawn again there", () => {
  const light = defines(block('html[data-mode="paper"],\n.pd[data-mode="paper"]'));
  const dark = defines(block('html[data-mode="paper"] .pd[data-mode="ink"]'));
  const root = defines(block(":root"));
  for (const n of ["--u-ground", "--u-panel", "--u-control", "--u-control-g", "--u-text", "--u-text-2", "--u-line", "--u-button", "--u-on-button", "--u-fault", "--u-shade", "--u-scrim"]) {
    assert.ok(light.has(n), `Light ${n}`);
    assert.equal(dark.get(n), root.get(n), `a Dark frame under a Light root: ${n} as the root's Dark`);
  }
  const drawn = defines(block(".pd[data-mode]"));
  for (const n of ["--u-rule", "--u-shadow-pop", "--u-shadow-float", "--u-shadow-window"]) assert.equal(drawn.get(n), root.get(n), n);
  const ground = defines(block(":root,\n.u-on-ground"));
  for (const n of ["--u-surf", "--u-step", "--u-hover"]) assert.equal(drawn.get(n), ground.get(n), n);
});

test("Base 1: the phone, a finger on the desktop frame and reduced motion set their own measures", () => {
  const phone = defines(block('html[data-u-at="phone"],\nhtml:not([data-u-at]) .phn'));
  assert.equal(phone.get("--u-tap"), "44px");
  assert.equal(phone.get("--u-row"), "44px");
  assert.equal(phone.get("--u-row-2"), "56px", "ruling 28: a two-line row is 56px on the phone");
  assert.equal(phone.get("--u-ic"), "20px", "ruling 36: 20px on the phone");
  assert.equal(phone.get("--u-bar"), "52px");
  assert.match(phone.get("--u-dock"), /^calc\(64px \+ max\(10px, var\(--u-safe-b\)\)\)$/);
  // P2-1: a finger on the desktop frame grows what is pressed; a two-line row keeps its 48px (spec 2.6, 3.4).
  const coarse = /@media \(pointer: coarse\) \{\s*html\[data-u-at="desk"\] \{([^}]*)\}/.exec(css);
  assert.ok(coarse, "a coarse-pointer block for the desktop frame");
  assert.deepEqual([...defines(coarse[1])], [["--u-tap", "44px"], ["--u-row", "44px"]]);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{\s*--u-fast: 1ms;\s*--u-move: 1ms;\s*--u-sheet: 1ms;\s*--u-push: 1ms;/);
  // The keys up: the home indicator's room is behind them on any device (an iPad's too), and the phone's dock away.
  assert.match(css, /\nhtml\[data-u-kb\] \{\s*--u-safe-b: 0px;\s*\}/);
  assert.match(css, /html\[data-u-at="phone"\]\[data-u-kb\] \{\s*--u-dock: 0px;\s*\}/);
});

test("Base 1: K11 is a link in the text colour with a 1px underline in the second colour, 3px under the words", () => {
  const link = block(".u-link");
  assert.match(link, /color: var\(--u-text\);/);
  assert.match(link, /text-decoration-thickness: 1px;/);
  assert.match(link, /text-decoration-color: var\(--u-text-2\);/);
  assert.match(link, /text-underline-offset: 3px;/);
});

/** The root where a theme's ground is of the other tone than its mode's name, and the frame of that mode in it: the two ways round alone. */
const OTHER_TONE = /^html\[data-ground="ink"\]\[data-mode="paper"\]( \.pd\[data-mode="paper"\])?$|^html\[data-ground="paper"\]\[data-mode="ink"\]( \.pd\[data-mode="ink"\])?$/;

test("Base 1: no orange, no window width query, and nothing that reaches a shipped class", () => {
  for (const [name, text] of [["unified.css", css], ["model-picker.css", picker]]) {
    const rules = text.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(rules, /orange|hsl\(|oklch\(/i, `${name}: no orange, and no colour outside the palette`);
    // Every colour written is one of the palette's: the brand, the two faults and Light's field outline.
    for (const [hex] of rules.matchAll(/#[0-9a-f]{3,8}\b/gi)) assert.ok(PALETTE.has(hex.toLowerCase()), `${name}: ${hex} is not in the palette`);
    for (const [rgb] of rules.matchAll(/rgba?\([^)]*\)/gi)) assert.match(rgb, /^rgb\(18 19 17 \/ 0\.(4|1)\)$|^rgb\(0 0 0 \/ 0\.16\)$/, `${name}: ${rgb}`);
    assert.doesNotMatch(text, /@media[^{]*\b(max|min)-width/, `${name}: the pane or the JS switch decides, never the window`);
    // Every selector names a kit class, the root, the frame or a kit attribute: no shipped rule is restyled.
    const selectors = [...text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((m) => m[2].trim()).filter((s) => !/^(from|to|\d+%)$/.test(s));
    for (const s of selectors) {
      for (const part of topLevel(s)) {
        const ok = /\.u-|^:root$|^html\[data-mode="paper"\]$|^\.pd\[data-mode="paper"\]$|^html\[data-mode="paper"\] \.pd\[data-mode="ink"\]$|^\.pd\[data-mode\]$|^html\[data-u-at="(phone|desk)"\]$|^html\[data-u-at="desk"\]:not\(\[data-u-kb\], \[data-u-kb-bar\]\)$|^html\[data-u-dock="off"\]$|^html(\[data-u-at="phone"\])?\[data-u-kb\]$|^html(\[data-u-at="(phone|desk)"\])?\[data-u-kb-bar(="native")?\]$|^html:not\(\[data-u-at\]\) \.phn$|^\.sel\.pd-sel\.pd-sel\[data-fault\]/.test(part) || OTHER_TONE.test(part);
        assert.ok(ok, `${name}: "${part}" reaches only the kit`);
      }
    }
  }
});

test("Base 1: a rule by the ground's tone is let by only where that is not its mode's", () => {
  const root = (ground, mode, frame) => `html[data-ground="${ground}"][data-mode="${mode}"]${frame ? ` .pd[data-mode="${frame}"]` : ""}`;
  const tones = ["ink", "paper"];
  const let_by = tones.flatMap((g) => tones.flatMap((m) => [undefined, ...tones].map((f) => root(g, m, f)))).filter((s) => OTHER_TONE.test(s));
  assert.deepEqual(let_by, [root("ink", "paper"), root("ink", "paper", "paper"), root("paper", "ink"), root("paper", "ink", "ink")]);
});

test("Base 1: the stylesheet loads once, right after design/app.css", () => {
  const imports = [...main.matchAll(/^import "\.\/design\/([^"]+)";$/gm)].map((m) => m[1]);
  const at = imports.indexOf("app.css");
  assert.ok(at >= 0);
  assert.equal(imports[at + 1], "unified.css");
  assert.equal(imports.filter((f) => f === "unified.css").length, 1);
});

test("Base 3: the sprite is the icon system's: each id once, a line icon one line and one solid pill, a hallmark solid", () => {
  const symbols = [...sprite.matchAll(/<symbol id="([^"]+)" viewBox="([^"]+)">([\s\S]*?)<\/symbol>/g)].map(([, id, box, body]) => ({ id, box, body }));
  const ids = symbols.map((s) => s.id);
  assert.equal(ids.length, (sprite.match(/<symbol\b/g) ?? []).length, "every symbol is read");
  assert.equal(new Set(ids).size, ids.length, "no id twice");
  for (const id of ["i-drive", "i-usb", "i-netdrive", "i-home", "i-lock", "i-plug"]) assert.ok(ids.includes(id), `the permission row's ${id}`);
  for (const id of ["i-eject", "i-new", "i-cbx", "i-para-add"]) assert.ok(!ids.includes(id), `${id} is retired`);
  const lines = symbols.filter((s) => s.id.startsWith("i-")), marks = symbols.filter((s) => s.id.startsWith("h-"));
  assert.deepEqual(marks.map((s) => s.id).sort(), ["h-deliverable", "h-hive", "h-inbox", "h-outcome", "h-sandbox", "h-vault", "h-wiki"]);
  for (const { id, box, body } of [...lines, ...marks]) {
    // The text's colour alone, whatever is drawn: no colour of its own, so no Signal inside the app.
    for (const [, paint] of body.matchAll(/(?:fill|stroke)="([^"]+)"/g)) assert.ok(paint === "none" || paint === "currentColor", `${id} is painted ${paint}`);
    // The only styles are the system's own hooks: an open icon's body, an empty page's.
    for (const [, style] of body.matchAll(/style="([^"]+)"/g)) assert.match(style, /^(fill:var\(--ic-body,none\)|opacity:var\(--ic-back,1\)|fill:var\(--ic-dose,none\))$/, id);
    assert.equal(box, id.startsWith("h-") ? "0 0 48 48" : "0 0 24 24", `${id}'s grid`);
  }
  // A line icon's one solid part is its pill (a bare sign has none); every stroke is `.ic`'s, but a sign's heavier one.
  // Love alone is whole: two capsules crossed. As one pill and a line, its other lobe closed to a nick at a tapback's 14px.
  const whole = new Set(["i-love"]);
  for (const { id, body } of lines) {
    assert.equal((body.match(/fill="currentColor"/g) ?? []).length <= 1, !whole.has(id), `${id} has one pill at most, and Love is whole`);
    for (const [, w] of body.matchAll(/stroke-width="([^"]+)"/g)) assert.ok(Number(w) >= 2 && Number(w) <= 3, `${id}: a line ${w} wide`);
  }
  for (const { id, body } of marks) assert.doesNotMatch(body, /stroke-width/, `${id} is solid`);
});
