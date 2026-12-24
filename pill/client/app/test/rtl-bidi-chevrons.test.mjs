// Right to left across the app (itm_01MADYCBPSW7G1PF692D8NJ60M, waves/active #48844), outside src/deliverables/:
//
//   A. Words that keep their own order: a label of Latin, numbers and punctuation ("8 s ago", "0 of 8 active",
//      "Cobalt, Hive", "+14155550100", "14 shards can't fit the runner budget") in an inline isolate (`<bdi>`, or a
//      `dir="auto"` part), never a block turned left to right, so the line keeps its page's start edge.
//   B. A directional mark (`i-chev`, `i-back`, `i-forward`, `i-arrow-l`) points the way the page reads: a closed fold
//      and a row that opens a page point left, an open fold down, Back right; never turned twice; a row's chevron
//      drawn onto the column's end edge by its `<use>`'s translate stays on that edge.
//   C. Spacing by the words' direction (Review 1 N1, #48516), and code and changes left to right on any page.
//
// The static half reads the sources; the live half (CHROME and a built pill-hub) measures the real app in a headless
// Chrome, left to right and then right to left on the same page, each mark against itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const raw = (p) => readFileSync(resolve(SRC, p), "utf8");
const flat = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
const css = (p) => flat(raw(p));
/** Every rule (selector, body) of a flattened sheet whose selector matches `sel`. */
const rules = (text, sel) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, s, b]) => [s.trim(), b.trim()]).filter(([s]) => sel.test(s));
const RTL = ":is([dir=rtl],[dir=rtl] *)";
const MARKS = ['[href="#i-chev"]', '[href="#i-back"]', '[href="#i-forward"]', '[href="#i-arrow-l"]', '[href="#bi-back"]'];
const SHEETS = readdirSync(SRC, { recursive: true })
  .filter((f) => f.endsWith(".css") && !f.split(/[\\/]/).includes("deliverables"))
  .map((f) => [relative(SRC, resolve(SRC, f)).split("\\").join("/"), css(f)]);

// ------------------------------------------------------------------------------------------------- B, the sources

test("B: right to left, every sprite chevron, Back and Forward turns by `scale: -1 1`, deliverables aside, by the dir attribute", () => {
  const main = readFileSync(resolve(SRC, "main.tsx"), "utf8");
  const at = main.indexOf('import "./design/rtl-chevrons.css";');
  assert.ok(at > 0 && at < main.indexOf('import "./design/no-focus-outline.css";'), "imported, after the component sheets");
  const t = css("design/rtl-chevrons.css");
  assert.doesNotMatch(t, /:dir\(/, "never :dir() (css-dir-lowering.test.mjs)");
  assert.doesNotMatch(t, /text-align\s*:\s*(?:left|right)/, "no physical alignment (wip/app-rtl-text-align)");
  const [[sel, body]] = rules(t, /^svg:has/);
  for (const m of MARKS) assert.ok(sel.includes(m), `the generic rule names ${m}`);
  assert.ok(sel.includes(RTL), "by the dir attribute");
  assert.match(sel, /:not\(:where\(\[class\^="dlv"\], \[class\*=" dlv"\], \[class\^="dlv"\] \*, \[class\*=" dlv"\] \*\)\)$/, "nothing under a deliverable");
  assert.equal(body, "scale: -1 1;", "the individual transform property: a rule's own `transform` (an open fold's turn) composes with it");
});

test("B: a mark that already turns by its own scaleX(-1) right to left is never turned twice (every such rule, every sheet)", () => {
  const t = css("design/rtl-chevrons.css");
  const reset = rules(t, /^:is\(\.fh > \.chv/)[0];
  assert.ok(reset, "the reset rule");
  assert.equal(reset[1], "scale: none;");
  // One selector a mark: a list split at its own commas, a leading `:is(a, b)` said out (`.upa .x`, `.upr .x`), and a
  // turn on a `<use>` read as its `<svg>`'s, which is what the generic rule turns.
  const each = (list) =>
    list.split(/,(?![^()]*\))/).flatMap((s) => {
      const t = s.trim().replace(/\s*>\s*/g, ">").replace(/>use(?=$|[\[:]).*$/, "");
      const m = t.match(/^:is\(([^()]*)\)(.*)$/);
      return m ? m[1].split(",").map((x) => x.trim() + m[2]) : [t];
    });
  assert.deepEqual(each(":is(.a, .b > .c) .d, .e > use[href=\"#i-chev\"]"), [".a .d", ".b>.c .d", ".e"]);
  const covered = each(reset[0].slice(4, reset[0].lastIndexOf(`)${RTL}`)));
  // And every other mark this sheet stands aside for (the rows whose `<use>` it turns instead).
  for (const [s, b] of rules(t, /\[dir=rtl\]/)) if (b === "scale: none;" && s !== reset[0]) covered.push(...each(s.replaceAll(RTL, "")));
  // The context menu's submenu chevron and its Back item (context-menu.css), mirrored there already.
  for (const s of [".cxm-i .cxm-c", ".cxm-back .cxm-ic"]) assert.ok(covered.includes(s), `${s} reset`);
  // Every right-to-left rule outside deliverables that mirrors a mark by its transform, found in the sheets.
  // However it says it: `transform: scaleX(-1)` or half a turn, or the individual `rotate` and `scale`, which compose with
  // the generic rule's `scale` (a `rotate:180deg` beside it points the mark back: Glance's `.gl-more`, #54825 P2-1).
  const MIRROR = /(?:^|;)\s*(?:transform\s*:[^;]*(?:scaleX\(\s*-1\s*\)|scale\(\s*-1\b|rotate[YZ]?\(\s*-?(?:180deg|0?\.5turn)\s*\))|rotate\s*:[^;]*-?(?:180deg|0?\.5turn)|scale\s*:\s*-1)/;
  for (const b of ["transform:scaleX(-1)", "color:red;transform:rotate(0deg) scaleX(-1)", "rotate:180deg", "rotate: -180deg", "scale:-1 1", "scale: -1", "transform:rotate(180deg)", "transform: rotate(.5turn)"]) assert.match(b, MIRROR, b);
  for (const b of ["transform:rotate(-135deg)", "transform:rotate(90deg)", "scale:none", "scale:1", "translate:-4px", "transform-origin:right"]) assert.doesNotMatch(b, MIRROR, b);
  const found = [];
  for (const [f, text] of SHEETS) {
    if (f === "design/rtl-chevrons.css") continue;
    for (const [s, b] of rules(text, /\[dir="?rtl"?\]/))
      if (MIRROR.test(b))
        for (const m of s.split(/,(?![^()]*\))/)) {
          const subj = m.trim().replace(/:is\([^()]*\[dir="?rtl"?\][^()]*\)/g, "").replace(/^\[dir="?rtl"?\]\s+/, "").replace(/\[aria-expanded=true\]/g, "");
          for (const one of each(subj)) found.push([f, one]);
        }
  }
  // Marks the generic rule never reaches, so nothing to reset: not the sprite's (the edge pull's own drawn chevron, a
  // chat bubble's tail, a View's text arrow "→"), or a sprite glyph it does not turn (`i-from`: the
  // provenance strip's, and the "Asked by" row's in Thread.tsx).
  const NOT_SPRITE = new Set([".bd .app.r27>.sb-pull>.sb-grip>svg", ".s10k .rn[data-side=out] .cctail", ".vw-marr", ".hv-src>.hv-ic", ".th .run-asked .act-i"]);
  const missing = found.filter(([, s]) => !NOT_SPRITE.has(s) && !covered.includes(s)).map(([f, s]) => `${f}: ${s}`);
  assert.deepEqual([...new Set(missing)], [], "a mirrored mark the reset misses: it would point back");
  for (const s of [".fh>.chv", ".cl-h .hf>.chv", ".th .wkh>.fold.wk>.chv", ".th .hseam-btn>.chv", ".ia-card>.ia-chev", ".bd .rq-step .ic", ".te-rj svg", ".upa .pfn-cv", ".upr .pfn-cv", ".upw .pfn-cv", ".nvr>.nvv"])
    assert.ok(covered.includes(s), `${s} reset`);
});

test("B: a row whose chevron's ink a <use> translate draws onto the end edge turns its <use>, never its <svg> (the translate stays the way it says)", () => {
  const t = css("design/rtl-chevrons.css");
  // A Settings row's pair and a Places phone row's pair, each its own rule (no `.plc2` rule on a Settings row's parts).
  for (const head of [/^:is\(\.us-row-e > \.ic, \.us-row-go > \.ic\):is/, /^\.plc2 \.pls-nodes \.nds > li\.ndr-p \.an > \.cv:is/]) {
    const svgReset = rules(t, head).find(([s]) => !s.includes("> use"));
    const useTurn = rules(t, head).find(([s]) => s.includes("> use"));
    assert.ok(svgReset && useTurn, String(head));
    assert.equal(svgReset[1], "scale: none;");
    assert.equal(useTurn[1], "scale: -1 1; transform-origin: 50% 50%;");
    for (const m of MARKS) assert.ok(useTurn[0].includes(m), m);
  }
  // Every right-to-left `<use>` translate in the app is one of those rows' (a new one would need the same care).
  const seen = [];
  for (const [f, text] of SHEETS)
    for (const [s, b] of rules(text, /:is\(\[dir=rtl\],\[dir=rtl\] \*\)/)) if (/>\s*use$/.test(s) && /translate\s*:/.test(b)) seen.push(`${f}: ${s}`);
  assert.ok(seen.length >= 4, `the rows' translates: ${seen.join(" | ")}`);
  for (const s of seen) assert.ok(/\.us-row-e ?> ?\.ic|\.us-row-go|li\.ndr-p \.an/.test(s), `${s} is one of the rows`);
  // The translates themselves, as css-dir-rtl-live.test.mjs probes them, unchanged.
  assert.ok(css("design/settings2.css").includes(".us-row-go:is([dir=rtl],[dir=rtl] *) > .ic > use { translate: -8px; }"));
  assert.ok(raw("design/places2.css").includes(".an:is([dir=rtl],[dir=rtl] *)>.cv>use{translate:-4px}"));
});

test("B: a kit fold's drawn mark points the words' way closed and down open, right to left", () => {
  const t = css("design/rtl-chevrons.css");
  assert.ok(t.includes(".u-fold > summary:is([dir=rtl],[dir=rtl] *)::before { transform: rotate(135deg); }"));
  assert.ok(t.includes(".u-fold[open] > summary:is([dir=rtl],[dir=rtl] *)::before { transform: rotate(45deg); }"));
  assert.ok(raw("sidebar-pages/kit.css").includes(".u-fold > summary::before { content: \"\"; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg);"), "what it turns");
});

// ------------------------------------------------------------------------------------------------- C, the sources

const PHYSICAL = /(?:^|;)\s*(?:padding-left|padding-right|margin-left|margin-right|left|right)\s*:/;
const fourSides = (b) => /(?:^|;)\s*(?:padding|margin)\s*:\s*\S+\s+\S+\s+\S+\s+\S+/.test(b);

test("C: tables, a count's gap and the trees' depth indents by the words' direction (Review 1 N1, #48516)", () => {
  // The dictation picker's rows (.ctc, .ctb) are gone from dictation.css upstream (61e5fac): nothing left to turn there.
  const screens = css("design/screens.css"), app = css("design/app.css"), wiki = css("wiki/wiki.css");
  for (const [text, sel, want] of [
    [screens, /^:where\(\.s10h\) th:is\(\.tb :where\(th\)\),:where\(\.s10h\) td:is/, "padding-block:0;padding-inline:0 12px;"],
    [screens, /^:where\(\.s10h\) \.num:is\(\.tb :where\(\.num\)\),/, "padding-inline-end:0;"],
    [screens, /^:where\(\.s10h\) \.q:is\(\.col li>\.row>:where\(\.q\)\),/, "margin-inline-start:8px"],
    [app, /^\.s10m \.ab-li$/, "padding-block:0;padding-inline:calc(8px + var(--d,0) * 14px) 8px;"],
    [app, /^\.s10m \.ab-lt th$/, "padding-block:6px;padding-inline:0 6px;"],
    [app, /^\.s10m \.ab-lt td$/, "padding-block:8px;padding-inline:0 6px;"],
    [wiki, /^\.wk \.wk-row$/, "padding-block:0;padding-inline:calc(12px + var(--wk-base, 0px) + var(--wk-step) * 12px) 12px;"],
    [wiki, /^\.wkm \.wkm-pl$/, "padding-block:4px;padding-inline:calc(12px + var(--wk-step) * 12px) 12px;"],
    [wiki, /^\.wk \.wk-search \.ic$/, "inset-inline-start:11px;"],
    [wiki, /^\.wk \.wk-search input$/, "padding-block:0;padding-inline:32px 12px;"],
    [wiki, /^\.wkm \.wkm-find \.ic$/, "inset-inline-start:11px;"],
    [wiki, /^\.wkm \.wkm-find input$/, "padding-block:0;padding-inline:32px 12px;"],
  ]) {
    const found = rules(text, sel);
    assert.ok(found.some(([, b]) => b.includes(want)), `${sel}: ${want}`);
    for (const [s, b] of found) {
      assert.doesNotMatch(b, PHYSICAL, `${s}: a physical side in ${b}`);
      assert.ok(!fourSides(b), `${s}: a four-sided shorthand in ${b}`);
    }
  }
  // A line number's room before it, in every copy of the diffs' sheet.
  for (const f of ["design/board9a.css", "design/board9c.css", "design/ask.css"]) {
    const [[s, b]] = rules(css(f), /^(?::where\(\.th \.ask\) )?\.pz-d \[data-column-number\]$/);
    assert.ok(b.includes("padding-inline-start:2ch") && !b.includes("padding-left"), `${f} ${s}`);
  }
});

test("C: a page's pane keeps its side padding by the words' direction, and so does every rule that sets it again (#53591 P3)", () => {
  for (const [f, sel] of [["design/board9c.css", /^\.main$/], ["design/ask.css", /^:where\(\.th \.ask\) \.main,\.main:where\(\.th \.ask\)$/], ["design/screens.css", /^:where\(\.s10e\) \.main,\.main:where\(\.s10e\)$/]]) {
    const found = rules(css(f), sel).filter(([, b]) => /padding/.test(b));
    assert.equal(found.length, 1, `${f}: the pane's rule`);
    assert.ok(found[0][1].includes("padding-block:12px 0;padding-inline:16px 0;"), `${f}: ${found[0][1]}`);
  }
  // A physical side set over the logical start holds the wrong side right to left (the Inbox's end would lose its 16px).
  // The phone's older reset is beaten on both sides by `.bd .app.r27.phn>.main` (app.css).
  // Or a `padding` of four values whose right (second) and left (fourth) differ (#54825 Minor 2).
  const uneven = (b) =>
    [...b.matchAll(/(?:^|;)\s*padding\s*:([^;]*)/g)].some(([, v]) => {
      const w = [];
      let depth = 0, cur = "";
      for (const ch of `${v.replace(/!important/, "").trim()} `) {
        depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
        if (/\s/.test(ch) && depth === 0) cur && w.push(cur), (cur = "");
        else cur += ch;
      }
      return w.length === 4 && w[1] !== w[3];
    });
  assert.ok(uneven("gap:0;padding:12px 0 0 16px") && uneven("padding: 0 max(16px, calc((100% - 752px) / 2)) 0 0") && !uneven("padding:12px 16px 16px") && !uneven("padding:0 4px 0 4px"), "the guard's own measure");
  const bare = (x) => { let y; do { y = x; x = x.replace(/\([^()]*\)/g, ""); } while (x !== y); return x; };
  const found = [];
  for (const [f, text] of SHEETS)
    for (const [list, b] of rules(text, /\.main(?![\w-])/)) {
      if (!/(?:^|;)\s*padding-(?:left|right)\s*:/.test(b) && !uneven(b)) continue;
      for (const m of bare(list).split(",")) if (/\.main(?![\w-])[^\s>+~]*$/.test(m.trim())) found.push(`${f}: ${m.trim()}`);
    }
  assert.deepEqual(found, ["design/app.css: .app.r27.phn>.main"]);
});

test("C: code, changes and job output left to right on any page, an isolate; review notes take the page's direction back", () => {
  const t = css("design/structured-content.css");
  assert.ok(
    t.includes('.pz-d :is(pre, [data-code], [data-gutter]), .pz-w[data-markdown="root"] [data-markdown="code-block"] pre, .pz-w[data-markdown="root"] :not(pre) > [data-markdown="code"], .u-code-b, pre.ald-cmd, pre.ald-o, pre.tfail-o, pre.cbc, pre.jop, pre.wk-blk-src, .dla-long-scroll, pre.dla-plain, pre.dla-raw, pre.uw-raw, pre.um-int-why-raw, pre.u-toast-details-code { direction: ltr; unicode-bidi: isolate; }'),
    "the code, a loading change's pre, the fenced block's lines, an inline span, a kit code block, a tool call's command and output, a failure's detail, a command block and its output, a wiki block's source, a deliverable's large, plain and raw text, a channel's, an integration's and a toast's raw details",
  );
  // Slotted into diffs' shadow root, a review note is the page's own: it takes the page's direction back there.
  assert.ok(t.includes(":is(.chg .pzn, .dla-line-note):is([dir=rtl],[dir=rtl] *) { direction: rtl; unicode-bidi: isolate; }"), "a review note reads the page's way");
  assert.doesNotMatch(t, /\.pz-an\b/, "no rule on a class diffs never draws");
  // A kit code block turns at its scroller (Review 2 P2-A): a wide block opens at scroll 0 on its lines' starts, and
  // its header (`.u-code-h`, the scroller's sibling) keeps the page's direction.
  assert.doesNotMatch(t, /\.u-code-b pre/, "the scroller itself, never only its pre");
  assert.doesNotMatch(t, /\.u-code-h[^{]*\{[^}]*direction/, "the kit block's header keeps the page's");
  // Each of those is drawn as a box of its own, its head or status line outside it: never turned with it.
  for (const [f, m] of [["jobs/Play.tsx", '<pre class="cbc" '], ["jobs/Output.tsx", '<pre class="jop" '], ["wiki/Mermaid.tsx", '<pre class="wk-blk-src">'], ["wiki/brandBlocks.tsx", '<pre class="wk-blk-src">'], ["deliverables/adapters/CodeAndDocsAdapter.tsx", '<div class="dla-long-scroll" '], ["deliverables/adapters/CodeAndDocsAdapter.tsx", '<pre class="out dla-plain" '], ["deliverables/adapters/CodeAndDocsAdapter.tsx", '<pre class="out dla-raw">'], ["assistant/setup/ConnectStep.tsx", '<pre class="uw-raw">'], ["settings/integrations/parts.tsx", '<pre class="um-int-why-raw" '], ["kit/Toast.tsx", '<pre class="u-toast-details-code">']])
    assert.ok(raw(f).includes(m), `${f}: ${m}`);
  assert.doesNotMatch(t, /\.(?:cbk|cbhd|jo|jos|dla-more|dla-long)(?![\w-])[^{}]*\{[^}]*direction/, "the block's head, status and footer keep the page's");
  // The live probe mounts the kit's own markup: kept as kit/Code.tsx draws it.
  const kit = raw("kit/Code.tsx");
  assert.ok(kit.includes('<div class="u-code-b" tabindex={0} role="group"') && kit.includes('<span class="u-code-l">{l}</span>'), "kit/Code.tsx draws the probed markup");
  // Inside the shadow root, where the page's sheets never reach: adopted with the no-ring sheet on every diffs view.
  const pierre = raw("md/pierre.ts");
  assert.ok(pierre.includes('export const SHADOW_CODE_LTR = "pre,[data-code],[data-gutter]{direction:ltr;unicode-bidi:isolate}";'));
  assert.ok(pierre.includes("s.replaceSync(SHADOW_NO_RING + SHADOW_NATIVE_BARS + SHADOW_CODE_LTR);"), "adopted by noShadowRing");
  assert.doesNotMatch(t, /code-header[^{]*\{[^}]*direction/, "the fenced block's header keeps the page's");
});

// ------------------------------------------------------------------------------------------------- A, the sources

test("A: the shared parts isolate plain words: a setting's hint and value, a row's second line, a page's summary, every time", () => {
  const ui = raw("ui.tsx");
  assert.match(ui, /export function iso\(v: JSX\.Element\): JSX\.Element \{\s*return \(typeof v === "string" && v !== ""\) \|\| typeof v === "number" \? <bdi>\{v\}<\/bdi> : v;/);
  assert.ok(ui.includes("<bdi>{clock(props.at, now())}</bdi>"), "Stamp");
  assert.ok(ui.includes("<bdi>{clock(props.from, now())}</bdi>") && ui.includes("<bdi>{took()}</bdi>"), "Span");
  const form = raw("settings/Form.tsx");
  assert.ok(form.includes("{iso(props.line)}"), "LWords' line");
  assert.equal(form.match(/\{iso\(shown\(\)\)\}/g)?.length, 4, "every value LText and LChoice show");
  assert.ok(form.includes("{iso(words())}"), "LWords' many");
  const parts = raw("settings/DetailParts.tsx");
  assert.ok(parts.includes('<p class="dpd">{iso(summary())}</p>'), "a page's summary");
  assert.ok(parts.includes('"us-row-v fault" : "us-row-v"}>{iso(props.value)}</span>'), "LRow's value");
  assert.ok(raw("kit/Row.tsx").includes('<span class="u-row-s">{iso(props.second)}</span>'), "a kit row's second line");
});

test("A: Places, the Inbox, the Assistant and a change's counts isolate their mixed labels", () => {
  const places = raw("settings/Places.tsx");
  for (const s of ["<bdi>{shownName()}</bdi>", "<bdi>{osOf()}</bdi>", "<bdi>{nodeVersion(str(n().id))}</bdi>", "<bdi>{threadsCell()}</bdi>", "<bdi>{phoneBeat()}</bdi>", "<bdi>{seenLabel(beat(n()))}</bdi>"])
    assert.ok(places.includes(s), `Places: ${s}`);
  const needs = raw("asks/NeedsYou.tsx");
  assert.match(needs, /<span class="l2">\s*\{\/\*[\s\S]*?\*\/\}\s*<span class="akr-by" dir="auto">\s*<Show when=\{props\.showProject\}>\s*<ProjectTag/, "who asked: one isolate inside the line");
  for (const s of ["<bdi>{titleOf(a())}</bdi>", "<bdi>{gist()}</bdi>", "<bdi>+{r().says.length - 1}</bdi>", "<bdi>{when()}</bdi>", "<bdi>{from.who()}</bdi>"]) assert.ok(needs.includes(s), `NeedsYou: ${s}`);
  assert.doesNotMatch(needs, /class="l2" dir=/, "the line itself is never turned");
  const focus = css("design/asks-focus.css");
  assert.ok(focus.includes(".bd .akr>.ar>.l2>.akr-by{display:flex;flex:0 1 auto;align-items:center;gap:0;min-width:0;overflow:hidden}"));
  assert.ok(!/\.l2>\.akp|\.l2>\.akr-c/.test(focus), "the project and comma styled inside the isolate");
  const phone = raw("asks/MobileInbox.tsx");
  assert.equal(phone.match(/<bdi>\{meta\(\)\}<\/bdi>/g)?.length, 2, "who asked, on the phone");
  for (const s of ["<bdi>{titleOf(a())}</bdi>", "<bdi>{gist()}</bdi>", "<bdi>{title()}</bdi>", "<bdi>{from.who()}</bdi>", "<bdi>+{r().says.length - 1}</bdi>", "<bdi>{parts().title || noticeLead(n())}</bdi>"]) assert.ok(phone.includes(s), `MobileInbox: ${s}`);
  const approved = raw("assistant/Approved.tsx");
  for (const s of ["<bdi>{nameOf(c())}</bdi>", "<bdi>{shownFor(props.c, a())}</bdi>", "<bdi>{docsLine(docs())}</bdi>", "<bdi>{fromOf(props.c, ctx.label)}</bdi>", "<bdi>{props.handle}</bdi>"]) assert.ok(approved.includes(s), `Approved: ${s}`);
  assert.ok(raw("assistant/Requests.tsx").includes("<bdi>{who(r())}</bdi>"), "Requests' names");
  assert.ok(raw("assistant/parts.tsx").includes("<bdi>{props.shown}</bdi>"), "a contact's name in place");
  // One isolate inside the span that is styled by its place (`.l1>.akr-wt`, `.sb-more>.sb-unread`), round all it says.
  assert.match(needs, /<span class="akr-wt num">\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<bdi>\s*<Show when=\{updated\(\)\}>[\s\S]*?\{behind\(a\(\)\)\} behind<\/Show>\s*<\/bdi>\s*<\/span>/, "Updated, 3 behind");
  assert.match(needs, /<span class="akr-g">\s*<bdi>/, "an ask's one-line summary");
  assert.match(phone, /<span class="mbi-gist">\s*<bdi>/, "and on the phone");
  assert.match(phone, /<span class="mbi-wt num">\s*<bdi>\s*<Show when=\{updated\(\)\}>[\s\S]*?\{behind\(a\(\)\)\} behind<\/Show>\s*<\/bdi>\s*<\/span>/, "and on the phone");
  // An ask's title and an access request's, in every head that draws one (the bar's, the phone's, the page's own).
  for (const f of ["asks/AskView.tsx", "settings/integrations/AccessRequestCard.tsx", "asks/NoticeView.tsx"]) {
    const heads = [...raw(f).matchAll(/<h1[^>]*\bakv-t\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => m[1]);
    assert.ok(heads.length >= 1 && heads.every((h) => h.includes("<bdi>")), `${f}: a title with no isolate: ${heads.find((h) => !h.includes("<bdi>"))}`);
  }
  const side = raw("shell/Sidebar.tsx");
  assert.ok(side.includes("<bdi>{n()} unread</bdi>") && side.includes("<bdi>{m()}</bdi>"), "the sidebar's counts");
  assert.match(raw("asks/AskView.tsx"), /akv-pos">\s*<bdi>\s*\{pos\(\) \+ 1\} of \{order\(\)\.length\}\s*<\/bdi>/, "1 of 27");
  for (const f of ["asks/FileUpload.tsx", "asks/NoteAttach.tsx"]) assert.match(raw(f), /akfu-s num">\s*<bdi>\s*\{sizeWords\(u\(\)\.loaded\)\} of \{sizeWords\(u\(\)\.size\)\}\s*<\/bdi>/, `${f}: 1 MB of 4 MB`);
  // A sentence of the Assistant's, and a wiki doc's one-line summary wherever it is drawn: its full stop at its end.
  assert.match(approved, /<bdi>Other agents ask yours [^<]*<\/bdi>/);
  for (const f of ["Approved", "Requests", "Lines", "parts"]) assert.doesNotMatch(raw(`assistant/${f}.tsx`), /<(?:p|li|span) class="(?:aempty|aq)">\s*[A-Z][^<{]*\.\s*<\//, `${f}: a bare sentence`);
  for (const [f, n] of [["wiki/Wiki.tsx", 3], ["wiki/WikiFolder.tsx", 2], ["wiki/WikiBody.tsx", 1]])
    assert.equal(raw(f).match(/class="wk-(?:sum|rs|srs|bls-s)">\s*<bdi>\{str\([^\n]*summary\)\}<\/bdi>/g)?.length, n, `${f}: the summary`);
  const changes = raw("thread/Changes.tsx");
  assert.ok(changes.includes("<bdi>-{props.file.deletions}</bdi>") && changes.includes("<bdi>+{props.file.additions}</bdi>"), "a file's counts");
  // The Assistant's page itself is another thread's (Assistant.tsx): its Back turns by the stylesheet alone.
  assert.doesNotMatch(raw("assistant/Assistant.tsx"), /<bdi>/);
});

// ------------------------------------------------------------------------------------------------- live

const HUB = resolve(here, "../../../target/release/pill-hub");
const skip = (!process.env.CHROME && "CHROME is not set") || (!existsSync(HUB) && "no pill-hub build") || (!existsSync(resolve(here, "../dist")) && "no build");

test("live: right to left every mark points the mirror of its left-to-right way, a row's chevron ink keeps the end edge, labels keep their order, code reads left to right", { skip, timeout: 600_000 }, async (t) => {
  const { runProbes } = await import("./rtl-bidi-probe.mjs");
  const failures = await runProbes({ signal: t.signal });
  assert.deepEqual(failures, [], failures.join("\n"));
});
