// A short, wide surface (a phone on its side, a low split of a window; surfaceModel.ts `isShortWide`) draws one bar
// (waves/active #58701): measured in Chrome on the demo hub with the File Format Showcase seeded.
//
//   - 932×430 under a finger: every file's tools stand in the top bar and no bar is at the foot; a slide is 290px tall
//     or more at rest and 253px or more with a note waiting to send, its strip still a 128px column beside it.
//   - Find in file there is the bar, over none of the file and moving none of it, for a deck, a document, a workbook,
//     Markdown, code and a PDF; an Office file's Replace is in the same bar. Nothing scrolls sideways, every press in
//     the bar is 44px.
//   - Every line of chrome there is 44px and every face drawn in it 32px, whichever file it is; Present, Send, All and
//     the formula's field end on one edge. The field the keys are in, and a button they are on, stand a step up; an empty
//     field's word reads at 4.5:1, in Dark and in Light.
//   - 667×375: the Replace folds behind a chevron, and unfolds as the keys reach its field.
//   - Turned upright with Find open, the Replace row stands at the foot as on any phone held upright, and back.
//   - An older revision or a proposal in view (932×430, 844×390 and 667×375, with a notch's insets and without): the name
//     is whole or 90px and more, and Back, `Rev N ▾`, the proposals' pill and Edit Rev H end before the first tool, for a
//     document, a workbook and a deck, whose Some parts view only is its eye.
//   - A phone turned with a text's, code's or PDF's Find open keeps the field, the keys in it and Escape.
//   - 390×844 is as it was: the tools at the foot, Find over the Replace row. 1194×834 is no short surface.
//   - 1280×380 with a mouse (Expanded): Find is the bar too, and Escape gives the keys back.
//
// Skipped where there is no built hub or no Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { HUB } from "./deliverables-seed.mjs";
import { DEVICES, QUERY, openShowcase } from "./deliverables-short-wide-probe.mjs";

const J = JSON.stringify;
const skip = !(existsSync(HUB) && process.env.CHROME) && "needs target/release/pill-hub and CHROME";
const OFFICE = new Set(["pptx", "docx", "xlsx"]);
/** Every shape of phone on its side the name's slot is held to, each with its notch's insets (px, both sides). */
const SIDES = [
  { ...DEVICES.side, name: "932×430, 59px insets", inset: 59 },
  { ...DEVICES.side, name: "932×430, no insets", inset: 0 },
  { name: "844×390, 47px insets", width: 844, height: 390, touch: true, mobile: true, inset: 47 },
  { ...DEVICES.low, name: "667×375, no insets", inset: 0 },
];
/** In the page: the bar's name slot, each control in it that is drawn, in order, and the first tool after it. */
const SLOT = `(() => {
  const R = (v) => Math.round(v * 10) / 10, s = document.querySelector("section.dlv:not([data-placement=inline])"), left = s.querySelector(".dlv-bar-slot[data-slot=left]"), center = s.querySelector(".dlv-bar-slot[data-slot=center]");
  const drawn = (e) => e.getClientRects().length > 0 && e.getBoundingClientRect().width > 2, box = (e) => { const b = e.getBoundingClientRect(); return { l: R(b.left), r: R(b.right), w: R(b.width), h: R(b.height) }; };
  const stem = s.querySelector(".dlv-title-stem"), tools = [...center.querySelectorAll("button")].filter(drawn), head = left.querySelector(".dlv-head-btn"), save = s.querySelector(".dlv-save"), bar = s.querySelector(".dlv-bar");
  return {
    shortWide: s.dataset.shortWide ?? null, title: box(s.querySelector(".dlv-title")), cut: stem.scrollWidth > stem.clientWidth + 1, bar: box(bar), center: box(center), first: tools[0] ? box(tools[0]) : null, tools: tools.length,
    held: [...left.children].filter(drawn).map((e) => ({ is: e.className.split(" ").at(-1), press: e.matches("button"), ...box(e) })),
    rev: s.querySelector(".dlv-rev")?.textContent.trim() ?? null, revCut: (() => { const e = s.querySelector(".dlv-rev"); return !!e && e.scrollWidth > e.clientWidth + 1; })(),
    head: head && { label: head.getAttribute("aria-label"), words: head.querySelector(".dlv-head-word").getBoundingClientRect().width > 2 }, save: { said: save.textContent.trim(), drawn: drawn(save) },
    eye: (() => { const e = center.querySelector(".dlv-cap-pill"); return e && { label: e.getAttribute("aria-label"), words: drawn(e.querySelector(".dlv-cap-word")), ...box(e) }; })(),
    right: box(s.querySelector(".dlv-bar-slot[data-slot=right]")), overflowX: Math.max(document.documentElement.scrollWidth - innerWidth, bar.scrollWidth - bar.clientWidth),
  };
})()`;
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 0.6, `${what}: ${a}, not ${b}`);

test("short and wide in the live app: one bar, any Find in it, the file's height given back", { skip, timeout: 900_000 }, async (t) => {
  const s = await openShowcase({ signal: t.signal });
  try {
    await t.test("932×430: the tools in the bar, none at the foot", async () => {
      await s.device(DEVICES.side);
      for (const kind of ["pptx", "docx", "xlsx", "md", "ts", "pdf", "mp4"]) {
        await s.open(kind);
        const m = await s.measure(kind);
        const at = (what) => `932×430 · ${kind}: ${what} (${J(m)})`;
        console.log(`# rest ${kind} ${J(m)}`);
        assert.equal(m.placement, "mobile", at("a phone's Full screen"));
        assert.equal(m.coarse, true, at("under a finger"));
        assert.equal(m.shortWide, "true", at("short and wide"));
        assert.equal(m.bottom, null, at("no bar at the foot"));
        assert.ok(m.bar.h <= 45.5, at("one bar, 44px and its rule"));
        assert.ok(m.overflowX <= 1, at("nothing scrolls sideways"));
        assert.deepEqual(m.past, [], at("nothing past the bar's edges"));
        assert.deepEqual(m.small, [], at("every press in the bar is a finger's"));
        assert.ok(!m.cut || m.title.w >= 90, at("the name can be read"));
        if (["pptx", "docx", "xlsx", "md", "ts"].includes(kind)) {
          assert.ok(m.tools > 0 && m.center.t >= m.bar.t && m.center.b <= m.bar.b, at("the tools stand in the bar"));
          assert.ok(m.first.l >= m.center.l - 0.6, at("a row of tools longer than its room starts at its first"));
          assert.ok(m.center.l >= m.title.r - 0.6, at("clear of the name"));
        }
        if (kind === "pptx") {
          assert.ok(m.slide.h >= 290, at("the slide has the height"));
          assert.equal(m.film.as, "grid", at("the strip is a column"));
          near(m.film.w, 128, at("of 128px"));
          assert.ok(m.film.r <= m.slide.l, at("beside the slide"));
          near(m.slide.w / m.slide.h, 16 / 9, at("the slide whole"));
        }
      }
    });

    await t.test("932×430: a note waiting to send takes one line", async () => {
      await s.open("pptx");
      const done = await s.waiting("pptx");
      const m = await s.measure("pptx");
      console.log(`# waiting ${J(m)}`);
      assert.ok(m.foot && m.foot.h <= 45.5, `one 44px line and its rule (${J(m)})`);
      assert.ok(m.send && m.send.h >= 43.9 && m.send.b <= 430.5 && m.send.t >= m.foot.t, `Send is whole, a finger's (${J(m)})`);
      assert.ok(m.slide.h >= 253, `the slide is 253px or more (${J(m)})`);
      assert.equal(m.film.as, "grid");
      near(m.film.w, 128, "the strip's column");
      await s.find(QUERY.pptx);
      const f = await s.measure("pptx");
      assert.equal(f.onFile, 0, `Find never over the slide (${J(f)})`);
      near(f.slide.h, m.slide.h, "nor taking from it");
      await s.closeFind();
      await done();
    });

    await t.test("932×430: Find in file is the bar, over none of the file", async () => {
      for (const kind of ["pptx", "docx", "xlsx", "md", "ts", "pdf"]) {
        await s.open(kind);
        const was = await s.measure(kind);
        await s.find(QUERY[kind]);
        const m = await s.measure(kind);
        const at = (what) => `932×430 · ${kind}, Find: ${what} (${J(m)})`;
        console.log(`# find ${kind} ${J(m)}`);
        assert.equal(m.finds, 1, at("one Find"));
        assert.equal(m.findInBar, true, at("in the bar"));
        assert.equal(m.onFile, 0, at("0px over the file"));
        assert.equal(m.row?.t === undefined || m.row.t === was.row?.t, true, at("no row of its own"));
        near(m.bar.h, was.bar.h, at("the bar as tall as it was"));
        near(m.body.t, was.body.t, at("the file where it was"));
        near(m.body.h, was.body.h, at("and as tall"));
        assert.equal(m.bottom, null, at("no bar at the foot"));
        assert.equal(m.center, null, at("the bar's own slots give way"));
        assert.ok(m.overflowX <= 1, at("nothing scrolls sideways"));
        assert.deepEqual(m.past, [], at("nothing past the bar's edges"));
        assert.deepEqual(m.small, [], at("every press is a finger's"));
        assert.match(m.count, /\d/, at("the count"));
        if (OFFICE.has(kind)) {
          assert.ok(m.field.w >= 120 && m.replace.w >= 160, at("two fields wide enough to type in"));
          assert.equal(m.acts.length, 2, at("Replace and All"));
          assert.equal(m.more, null, at("nothing folded"));
        } else assert.ok(m.field.w >= 400, at("the field takes the bar"));
        await s.closeFind();
        const after = await s.measure(kind);
        assert.ok(after.center === null ? was.center === null : after.center.w === was.center.w, `${kind}: the bar as it was (${J(after)})`);
        assert.notEqual(after.focus, "body", `${kind}: the keys never left on the body`);
      }
    });

    await t.test("932×430: a PDF's editor stands in the bar, its tools and the chosen one's on one line", async () => {
      await s.open("pdf");
      const was = await s.measure("pdf");
      await s.editPdf();
      const m = await s.measure("pdf");
      console.log(`# pdf edit ${J(m)}`);
      assert.ok(m.pdfBar && m.pdfBar.t >= m.bar.t && m.pdfBar.b <= m.bar.b, `in the bar (${J(m)})`);
      assert.ok(m.pdfRows.length === 2 && Math.abs(m.pdfRows[0].t - m.pdfRows[1].t) <= 1 && m.pdfRows.every((r) => r.w >= 120), `one line of two rows that scroll (${J(m)})`);
      near(m.bar.h, was.bar.h, "the bar as tall as it was");
      assert.ok(!m.bottom && m.overflowX <= 1 && !m.past.length && (!m.cut || m.title.w >= 90), J(m));
      // Its text size is bare in the stepper's pill, never the browser's own box: over and under it, a finger's clear edge.
      const size = await s.app.run(`(() => { const e = document.querySelector(".dlv-bar .pdfe-size-pick select"); if (!e) return null; const c = getComputedStyle(e); return { look: c.appearance, edge: c.borderLeftWidth, clear: c.borderTopColor, clip: c.backgroundClip, ground: c.backgroundColor }; })()`);
      assert.deepEqual(size, { look: "none", edge: "0px", clear: "rgba(0, 0, 0, 0)", clip: "padding-box", ground: "rgba(0, 0, 0, 0)" });
    });

    await t.test("a PDF's chosen tool stays in sight beside its own settings", async () => {
      for (const d of [DEVICES.side, DEVICES.low]) {
        await s.device(d);
        await s.open("pdf");
        await s.editPdf();
        const names = await s.app.run(`[...document.querySelectorAll(${J(`.dlv-bar .pdfe-groups [aria-label="Tools"] .pdfe-tool`)})].filter((b) => !b.disabled).map((b) => b.getAttribute("aria-label"))`);
        assert.ok(names.length >= 5, J(names));
        // (Sign opens its pad over the page.)
        for (const name of names.filter((n) => !/sign/i.test(n))) {
          await s.app.run(`(document.querySelector(${J(`.dlv-bar .pdfe-groups .pdfe-tool[aria-label="${name}"]`)}).click(), true)`);
          await new Promise((r) => setTimeout(r, 200));
          await s.drawn();
          const m = await s.app.run(`(() => { const row = document.querySelector(".dlv-bar .pdfe-groups"), r = row.getBoundingClientRect(), b = row.querySelector('[aria-label="Tools"] [aria-pressed="true"]')?.getBoundingClientRect(); return b && { on: row.querySelector('[aria-label="Tools"] [aria-pressed="true"]').getAttribute("aria-label"), l: b.left - r.left, r: r.right - b.right, w: r.width }; })()`);
          assert.ok(m && m.l >= -0.6 && m.r >= -0.6, `${d.name}: ${name} chosen, and in sight (${J(m)})`);
        }
      }
      await s.device(DEVICES.side);
    });

    await t.test("932×430: every line 44px, every face in it 32px, the last on one edge", async () => {
      const held = (lines, what) => {
        console.log(`# lines ${what} ${J(lines)}`);
        for (const [k, l] of Object.entries(lines)) {
          if (k !== "strip") near(l.h, 44, `${what}, ${k}: the line`);
          for (const h of l.faces) near(h, 32, `${what}, ${k}: a face (${J(l)})`);
        }
      };
      for (const kind of ["pptx", "xlsx", "docx", "pdf"]) {
        await s.open(kind);
        const lines = await s.lines();
        held(lines, kind);
        if (kind === "pptx") near(lines.deck.end, 14, "Present's end");
        if (kind === "xlsx") near(lines.formula.end, 14, "the formula's field's end");
      }
      await s.editPdf();
      held(await s.lines(), "pdf, edited");
      await s.open("pptx");
      const done = await s.waiting("pptx");
      const foot = await s.lines();
      held(foot, "a note waiting");
      near(foot.foot.end, 14, "Send's end");
      await s.find(QUERY.pptx);
      const find = await s.lines();
      held(find, "Find");
      near(find.bar.end, 14, "All's end");
      await s.closeFind();
      await done();
    });

    for (const mode of ["dark", "light"]) {
      await t.test(`932×430, ${mode}: where the keys are shows, and an empty field's word reads`, async () => {
        await s.device(DEVICES.side, mode);
        await s.open("docx");
        await s.find(QUERY.docx);
        const read = () => s.app.run(`(() => {
          const rgb = (c) => { const n = (c.match(/[\\d.]+/g) ?? []).map(Number); return c.startsWith("color(") ? n.slice(0, 3).map((v) => v * 255) : n.slice(0, 3); };
          const lum = (c) => { const [r, g, b] = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          const q = (x) => document.querySelector(".dlv-mfind-top " + x), bg = (e) => rgb(getComputedStyle(e).backgroundColor), by = q(".dlv-mfind-by"), acts = [...document.querySelectorAll(".dlv-mfind-top .dlv-mfind-act")];
          const [hi, lo] = [lum(rgb(getComputedStyle(by, "::placeholder").color)), lum(bg(by))].sort((a, b) => b - a);
          return { find: bg(q(".dlv-mfind-field")), by: bg(by), one: bg(acts[0]), all: bg(acts[1]), word: (hi + 0.05) / (lo + 0.05), on: document.activeElement?.className ?? "" };
        })()`);
        const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
        let m = await read();
        console.log(`# keys ${mode} ${J(m)}`);
        assert.ok(apart(m.find, m.by) >= 6, `the field typed in is told from the other (${J(m)})`);
        assert.ok(m.word >= 4.5, `Replace with, empty: ${m.word.toFixed(2)}:1`);
        await s.app.run(`(document.querySelector(".dlv-mfind-top .dlv-mfind-by").focus(), true)`);
        m = await read();
        assert.ok(apart(m.by, m.find) >= 6, `and the other way about (${J(m)})`);
        await s.key("Tab", "Tab", 9);
        m = await read();
        assert.match(m.on, /dlv-mfind-act/, `Tab goes on to Replace (${J(m)})`);
        assert.ok(apart(m.one, m.all) >= 6, `Replace with the keys on it is told from All (${J(m)})`);
        await s.closeFind();
      });
    }

    await t.test("667×375: the Replace folds, and the keys unfold it", async () => {
      await s.device(DEVICES.low);
      await s.open("docx");
      const rest = await s.measure("docx");
      assert.equal(rest.shortWide, "true", J(rest));
      assert.equal(rest.bottom, null, J(rest));
      assert.ok(rest.overflowX <= 1 && !rest.past.length, J(rest));
      await s.find(QUERY.docx);
      let m = await s.measure("docx");
      console.log(`# folded ${J(m)}`);
      assert.ok(m.findInBar && m.onFile === 0 && m.overflowX <= 1, J(m));
      assert.ok(m.more, `the chevron (${J(m)})`);
      assert.equal(m.acts.length, 0, `Replace and All put away (${J(m)})`);
      assert.ok(m.field.w >= 250, `the field has the room (${J(m)})`);
      await s.press(`document.querySelector(".dlv-mfind-more")`);
      m = await s.measure("docx");
      console.log(`# unfolded ${J(m)}`);
      assert.ok(m.acts.length === 2 && m.replace.w >= 100 && m.overflowX <= 1 && !m.past.length, J(m));
      await s.press(`document.querySelector(".dlv-mfind-more")`);
      assert.equal((await s.measure("docx")).acts.length, 0, "folded again");
      await s.app.run(`(document.querySelector(".dlv-mfind-by").focus(), true)`);
      m = await s.measure("docx");
      assert.ok(m.acts.length === 2 && m.focus === "Replace with", `the keys in its field unfold it (${J(m)})`);
      // Right to left the bar is mirrored whole, All's face as far from its edge, and the count still reads `2 / 8`.
      await s.app.run(`(document.documentElement.dir = "rtl", true)`);
      await s.drawn();
      const rtl = await s.app.run(`(() => { const n = document.querySelector(".dlv-mfind-top .dlv-mfind-n"), t = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), at = []; for (let x; (x = t.nextNode()); ) for (let i = 0; i < x.data.length; i++) if (/\\d/.test(x.data[i])) { const r = document.createRange(); r.setStart(x, i); r.setEnd(x, i + 1); at.push(r.getBoundingClientRect().left); } const all = [...document.querySelectorAll(".dlv-mfind-top .dlv-mfind-act")].at(-1); return { first: at[0], last: at.at(-1), all: all.getBoundingClientRect().left + parseFloat(getComputedStyle(all).borderLeftWidth) }; })()`);
      await s.app.run(`(document.documentElement.removeAttribute("dir"), true)`);
      assert.ok(rtl.first < rtl.last, `the count in its own order (${J(rtl)})`);
      near(rtl.all, 14, "All's face, right to left");
      await s.closeFind();
    });

    await t.test("667×375: folding the Replace with the keys in it gives them to Find", async () => {
      await s.open("docx");
      await s.find(QUERY.docx);
      await s.app.run(`(document.querySelector(".dlv-mfind-by").focus(), true)`);
      assert.equal((await s.measure("docx")).acts.length, 2, "unfolded");
      // `click()` moves no focus, as Safari's press on a button does not.
      await s.app.run(`(document.querySelector(".dlv-mfind-more").click(), true)`);
      const m = await s.measure("docx");
      assert.equal(m.acts.length, 0, `folded (${J(m)})`);
      assert.equal(m.focus, "Find", `the keys in the field that is left (${J(m)})`);
      await s.closeFind();
    });

    await t.test("on its side, an older revision or a proposal: the name can be read and nothing beside it is under a tool", async () => {
      const inset = (v) => s.app.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: v, leftMax: v, right: v, rightMax: v } });
      await s.decks();
      const { docx, xlsx, deck, deckProposed } = s.w.files;
      const VIEWS = [
        ["docx, an older revision", "docx", docx.revs[0], { rev: "Rev 1 of 2", head: true, held: 4 }],
        ["xlsx, an older revision and a proposal", "xlsx", xlsx.revs[0], { rev: /^Rev 1 of \d$/, head: true, held: 5 }],
        ["xlsx, its proposal in view", "xlsx", xlsx.proposal, { rev: "Proposed rev 3", head: false, held: 3 }],
        ["xlsx, its head and a proposal", "xlsx", null, { rev: "Rev 2", head: false, held: 4 }],
        // A deck's few tools are no strip; its first is always the eye (every deck holds parts that are view only).
        ["pptx, an older revision", "deck", deck.revs[0], { rev: "Rev 1 of 2", head: true, held: 4, eye: true }],
        ["pptx, an older revision and a proposal", "deckProposed", deckProposed.revs[0], { rev: /^Rev 1 of \d$/, head: true, held: 5, eye: true }],
        ["pptx, its proposal in view", "deckProposed", deckProposed.proposal, { rev: "Proposed rev 3", head: false, held: 3, eye: true }],
        ["pptx, its head and a proposal", "deckProposed", null, { rev: "Rev 2", head: false, held: 4, eye: true }],
      ];
      const holds = (m, at, eye) => {
        assert.equal(m.shortWide, "true", at("short and wide"));
        assert.ok(!m.cut || m.title.w >= 90, at("the name whole, or 90px and more"));
        assert.ok(m.first && m.tools > 0, at("the tools in the bar"));
        const last = m.held.at(-1);
        assert.ok(last.r < m.first.l && last.r <= m.center.l, at("the last control ends before the first tool"));
        m.held.forEach((h, i) => i && assert.ok(h.l >= m.held[i - 1].r - 0.6, at(`${h.is} clear of ${m.held[i - 1].is}`)));
        for (const h of m.held) if (h.press) assert.ok(Math.min(h.w, h.h) >= 43.9, at(`${h.is} is a finger's`));
        assert.equal(m.revCut, false, at("the revision's words whole"));
        // Room to work in: two of the strip's own targets at the least, and the rest a scroll away.
        if (!eye) assert.ok(m.center.w >= 88, at("room for tools"));
        else assert.ok(m.eye && !m.eye.words && m.eye.w <= 44.1 && m.eye.l >= m.center.l - 0.6 && m.eye.r <= m.center.r + 0.6 && /^Some parts view only/.test(m.eye.label), at("Some parts view only is its eye, whole, and named"));
        assert.ok(m.right.l >= m.center.r - 0.6 && m.right.r <= m.bar.r + 0.5 && m.overflowX <= 1, at("the file's actions whole, nothing sideways"));
      };
      try {
        for (const d of SIDES) {
          await inset(d.inset);
          await s.device(d);
          for (const [name, kind, rev, want] of VIEWS) {
            await s.open(kind);
            if (rev) {
              await s.app.run(`(__pill.go({ project: ${J(s.w.project)}, screen: { kind: "deliverable", id: ${J(s.w.files[kind].deliverable)}, rev: ${J(rev)} } }), true)`);
              await s.app.until(`/${want.head ? "Rev 1 of" : "Proposed"}/.test(document.querySelector(".dlv-rev")?.textContent ?? "") && !!document.querySelector(".dlv-bar-slot[data-slot=center] button")`, 20_000);
              await new Promise((r) => setTimeout(r, 1200));
              await s.drawn();
            }
            const m = await s.app.run(SLOT), at = (what) => `${d.name} · ${name}: ${what} (${J(m)})`;
            console.log(`# slot ${d.name} · ${name} ${J(m)}`);
            near(m.bar.w, d.width - 2 * d.inset, at("the notch's insets are kept"));
            holds(m, at, want.eye);
            assert.ok(typeof want.rev === "string" ? m.rev === want.rev : want.rev.test(m.rev), at("the revision said"));
            assert.equal(m.held.length, want.held, at("Back, the name, the revision, and what goes with it"));
            assert.deepEqual(m.head, want.head ? { label: m.head?.label, words: false } : null, at("Edit Rev H is its glyph"));
            if (want.head) assert.match(m.head.label, /Rev 2/, at("and its words its name"));
            if (rev) assert.deepEqual(m.save, { said: "Read-only", drawn: false }, at("the word at rest is read out, not drawn"));
            // A long name is cut, never under 90px, and still pushes nothing under a tool.
            await s.app.run(`((e) => { window.__stem = e.firstChild.data; e.firstChild.data = "Regional launch review, the second draft for the board ".repeat(4).trim(); return true; })(document.querySelector(".dlv-title-stem"))`);
            const long = await s.app.run(SLOT), said = (what) => `${d.name} · ${name}, a long name: ${what} (${J(long)})`;
            await s.app.run(`(document.querySelector(".dlv-title-stem").firstChild.data = window.__stem, true)`);
            assert.ok(long.cut && long.title.w >= 90, said("cut, and read"));
            holds(long, said, want.eye);
            // A word that needs the member is drawn, with the same room round it.
            if (!rev) {
              for (const [cls, word] of [["is-conflict", "Conflict"], ["is-error", "Save failed"]]) {
                await s.app.run(`((e) => { e.dataset.was = e.className; e.className = "dlv-save ${cls}"; e.append("${word}"); return true; })(document.querySelector(".dlv-save"))`);
                const w = await s.app.run(SLOT);
                await s.app.run(`((e) => { e.className = e.dataset.was; delete e.dataset.was; e.lastChild.remove(); return true; })(document.querySelector(".dlv-save"))`);
                const say = (what) => `${d.name} · ${name}, ${word}: ${what} (${J(w)})`;
                assert.equal(w.save.drawn, true, say("drawn"));
                holds(w, say, want.eye);
              }
            }
          }
        }
      } finally {
        await inset(0);
      }
    });

    await t.test("932×430: a deck's eye opens its list, its words at the head", async () => {
      await s.device(DEVICES.side);
      await s.open("pptx");
      await s.press(`document.querySelector(".dlv-bar .dlv-cap-pill")`);
      await s.app.until(`!!document.querySelector(".dlv-cap-pop")?.getClientRects().length`, 5_000);
      await new Promise((r) => setTimeout(r, 400));
      const p = await s.app.run(`(() => { const e = document.querySelector(".dlv-cap-pop"), b = e.getBoundingClientRect(); return { head: e.querySelector(".dlv-cap-head").textContent.trim(), kept: e.querySelectorAll("li").length, l: b.left, t: b.top, r: b.right, b: b.bottom }; })()`);
      assert.ok(p.head === "Some parts view only" && p.kept > 0 && p.l >= 0 && p.t >= 0 && p.r <= 932.5 && p.b <= 430.5, J(p));
      await s.key("Escape", "Escape", 27);
      await s.app.until(`!document.querySelector(".dlv-cap-pop")?.getClientRects().length`, 5_000);
    });

    await t.test("turned with a text's, code's or PDF's Find open: the same field, the keys in it, Escape", async () => {
      const field = `(() => { const f = document.querySelector(".dlv-find-input"), a = document.activeElement; return { same: !!f && f === window.__field, on: a === f, value: f?.value ?? null, at: f?.getBoundingClientRect().top ?? null, name: document.querySelector(".dlv-title")?.getBoundingClientRect().bottom ?? 0 }; })()`;
      for (const [from, to] of [[DEVICES.side, DEVICES.phone], [DEVICES.phone, DEVICES.side]]) {
        await s.device(from);
        for (const kind of ["md", "ts", "pdf"]) {
          await s.open(kind);
          await s.find(QUERY[kind]);
          await s.app.run(`(window.__field = document.activeElement, true)`);
          for (const d of [to, from, to]) {
            await s.turn(d);
            const f = await s.app.run(field), m = await s.measure(kind), at = (what) => `${from.name} to ${d.name} · ${kind}: ${what} (${J(f)}, ${J(m)})`;
            assert.ok(f.same && f.on, at("the field the keys were in, and still are"));
            assert.equal(f.value, QUERY[kind], at("its words kept"));
            assert.equal(m.finds, 1, at("one Find"));
            assert.match(m.count, /\d/, at("its count kept"));
            assert.ok(m.overflowX <= 1 && !m.past.length && m.onFile === 0, at("in its place, over none of the file"));
            if (d === DEVICES.phone) assert.ok((kind === "pdf" || m.bottom) && f.name > 0 && f.at >= f.name, at("a line under the name, the tools at the foot (a PDF only read has none)"));
            else assert.ok(!m.bottom && f.name === 0 && m.bar.h <= 45.5, at("the bar whole"));
          }
          await s.key("Escape", "Escape", 27);
          await s.app.until(`!document.querySelector(".dlv-find-input")`, 5_000);
          await s.drawn();
          assert.notEqual((await s.measure(kind)).focus, "body", `${kind}: the keys never left on the body`);
        }
      }
      await s.device(DEVICES.side);
    });

    await t.test("turned upright and back with Find open", async () => {
      await s.device(DEVICES.side);
      await s.open("docx");
      await s.find(QUERY.docx);
      await s.turn(DEVICES.phone);
      let m = await s.measure("docx");
      console.log(`# turned upright ${J(m)}`);
      assert.ok(m.findInBar && m.finds === 1 && m.footReplace && !m.replace && m.overflowX <= 1, J(m));
      await s.turn(DEVICES.side);
      m = await s.measure("docx");
      assert.ok(m.findInBar && m.finds === 1 && !m.footReplace && m.replace && m.overflowX <= 1, J(m));
      await s.closeFind();
      m = await s.measure("docx");
      assert.ok(!m.bottom && m.tools > 0, `the tools back in the bar (${J(m)})`);
    });

    await t.test("390×844: a phone held upright is as it was", async () => {
      await s.device(DEVICES.phone);
      for (const kind of ["pptx", "docx", "xlsx", "md"]) {
        await s.open(kind);
        const was = await s.measure(kind);
        const at = (m, what) => `390×844 · ${kind}: ${what} (${J(m)})`;
        assert.equal(was.shortWide, null, at(was, "not short"));
        assert.ok(was.bottom, at(was, "the tools at the foot"));
        assert.equal(was.tools, 0, at(was, "none in the bar"));
        near(was.bar.h, 51, at(was, "the bar as tall as it was"));
        await s.find(QUERY[kind]);
        const m = await s.measure(kind);
        console.log(`# upright ${kind} ${J(m)}`);
        assert.equal(m.onFile, 0, at(m, "0px over the file"));
        if (OFFICE.has(kind)) {
          assert.ok(m.findInBar, at(m, "Find in the bar"));
          assert.ok(m.footReplace, at(m, "the Replace row at the foot"));
          assert.ok(!m.replace && !m.more, at(m, "and none in the bar"));
        } else {
          // The bar's own second line, 52px with its rule, under the name's: as tall as the row it was.
          assert.ok(m.bottom && m.field.t >= m.title.b, at(m, "the surface's Find under the name, the tools at the foot"));
          near(m.bar.h, was.bar.h + 52, at(m, "one line more"));
        }
        await s.closeFind();
      }
    });

    await t.test("1194×834, a tablet on its side: no short surface, its Find where it was", async () => {
      await s.device(DEVICES.tablet);
      await s.open("docx");
      await s.find(QUERY.docx);
      const m = await s.measure("docx");
      assert.equal(m.shortWide, null, J(m));
      assert.equal(m.findInBar, false, J(m));
      await s.closeFind();
    });

    await t.test("1280×380 with a mouse, Expanded: Find is the bar, and Escape gives the keys back", async () => {
      await s.device(DEVICES.split);
      for (const kind of ["docx", "md"]) {
        await s.open(kind);
        const was = await s.measure(kind);
        assert.equal(was.placement, "fullpage", J(was));
        assert.equal(was.shortWide, "true", J(was));
        await s.press(`document.querySelector(".dlv-find-btn")`);
        await s.app.until(`!!document.querySelector(".dlv-bar-find input")`, 5_000);
        await s.app.send("Input.insertText", { text: QUERY[kind] });
        await new Promise((r) => setTimeout(r, 600));
        const m = await s.measure(kind);
        console.log(`# split ${kind} ${J(m)}`);
        assert.ok(m.findInBar && m.finds === 1 && m.onFile === 0 && m.overflowX <= 1 && !m.past.length, J(m));
        near(m.bar.h, was.bar.h, "the bar as tall as it was");
        near(m.body.t, was.body.t, "the file where it was");
        await s.closeFind();
        const after = await s.measure(kind);
        assert.equal(after.focus, "Find in file", `the keys back on the bar's Find (${J(after)})`);
      }
    });
  } finally {
    await s.close();
  }
});
