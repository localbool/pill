// What an ask measured (bugs/triage #29519): the owner's value of several metrics and its note, crushed on a phone to
// a letter a line and pushing the whole Ask screen sideways, and short amounts, which stay whole. Measured in a real
// headless Chrome at 1440 (a mouse), 834 and 390 (a finger), Dark and Light: the open ask's ledger (Measured,
// `asks/Figures.tsx`), opened by Read it all on its card in the thread, and the real `<Figures>` in an ask in a thread
// (`.th .ask`, `__pillFigures.mount`); and a wide markdown table
// and reply table block in the ledger, which scroll in their own boxes while the ask never does. Then, once: the box's
// "Scrollable figures" region as it overflows and clears (#29520 N3), a bare table stacked by the window's width alone
// (N1), a board's `div.fg` frame taking none of it (N4), and the table's roles said outright (N5).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp, PHONE_MAX } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmdAs = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--as-thread-id", thread, "--data", hub]).toString());
const step = (what) => console.log(`step: ${what}`);

const WIDE =
  "| # | Finding | Severity | Where | Why it matters | Fix |\n|---|---|---|---|---|---|\n" +
  "| 1 | Retries never back off | P1 | gateway | Every failed call is retried at once, so one slow upstream turns into a storm of requests | Add jittered exponential backoff with a cap |\n" +
  "| 2 | Tokens logged in plain text | P1 | auth | Anyone who can read the request log can replay a session until it expires | Redact the header before the line is written |\n" +
  "| 3 | Cache keys ignore the locale | P2 | web | A page cached for one language is served to readers of another for an hour | Put the locale in the key |\n";

let app, figAsk, figThreadId;
// What was measured, as the owner met it on a phone (bugs/triage #29519): a value of several metrics and a note beside
// it, crushed to a letter a line; and short amounts, which stay whole.
const FIG_ASK = "Pick the upload relay";
const FIG_LONG = "1.41–1.79× upload · 1.08–1.09× download · 17–40% lower cost/GiB";
const FIG_NOTE = "3 rounds per size, 100% SHA-256 verified";
const FIGS = [
  { label: "EU Hosted Relay (~20 ms RTT)", value: FIG_LONG, note: FIG_NOTE },
  { label: "Cost this month", value: "$12,345,678.90" },
  { label: "Transfers", value: "$12,345,678.90", note: "Invoice 2026-12" },
];
/** Whether a pane is a phone's: the app's own width for it (browser.mjs PHONE_MAX). */
const phoneAt = (width) => width <= PHONE_MAX;

// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, hover: true, signal: stop.signal });
  await app.listen();
  const project = app.world.projects[0];
  step("an ask whose figures hold the owner's multi-metric value and note, and a wide table in its context");
  // The hub holds the thread once its answer comes; the ask is raised through the hub's own program, so nothing waits
  // for the thread to be watched on screen.
  const fm = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Relays", harness: "claude-code" }).answer`);
  assert.equal(fm.ok, true, J(fm));
  const figThread = fm.output.row.id;
  // A page it brings makes it one to read in full: its card in the thread offers Read it all (`AskCard` `large`).
  const f = cmdAs(app.hub, "ask.raise", { thread: figThread, title: FIG_ASK, context: `Three relays were measured against the current one.\n\n${WIDE}`, figures: FIGS, attachments: [{ kind: "link", at: "https://example.com/relays", title: "The relay measurements" }], parts: [{ kind: "approve", action: "Move uploads to the EU relay", does: "Routes uploads through the EU hosted relay.", where: "prod", undo: "Route them back." }] }, figThread);
  assert.ok(f.ok !== false, J(f).slice(0, 400));
  figAsk = rows(app.hub, "ask").find((x) => x.title === FIG_ASK)?.id;
  assert.ok(figAsk, "the figures ask");
  figThreadId = figThread;
});
after(async () => {
  await app?.close();
  stop.abort();
});

/**
 * A width, by its pointer: a mouse at 1440 (the launch flags', `hover`), a finger (touch: no hover, coarse) at 834 and
 * 390. `setEmulatedMedia` takes no hover or pointer, and turning touch off drops the flags' mouse with it (Chrome 151,
 * as layout-lint's setViewport says): back to a mouse, the page moves to a fresh tab at the same address.
 */
let touched = false;
async function setSize(width, height) {
  const touch = width < 1440;
  if (!touch && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: phoneAt(width) });
  if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  touched ||= touch;
  const media = touch ? "(pointer: coarse) and (hover: none) and (any-hover: none)" : "(pointer: fine) and (hover: hover)";
  await app.until(`innerWidth === ${width} && document.querySelector('.pd')?.classList.contains('phn') === ${phoneAt(width)} && matchMedia(${J(media)}).matches`);
}
/** Dark or Light, as an address asks for it (the page loads again). */
async function setMode(mode) {
  if (await app.run(`document.documentElement.dataset.mode === ${J(mode)}`)) return;
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.pd')`, 30_000);
}
/**
 * Nothing a test mounted is left for the next: each `<Figures>` root `mountFigures` drew is disposed (its Solid scope
 * and `ResizeObserver` let go, not left on a detached node), then the hosts go.
 */
const clear = () =>
  app.run(`(() => { for (const off of (globalThis.__pillFiguresMounted ?? []).splice(0)) off(); for (const h of document.querySelectorAll('.sc-host')) h.remove(); return true; })()`);

/**
 * The real `<Figures>` drawn into what `host` finds (`__pillFigures.mount`, asks/Figures.tsx), once its module is in;
 * the dispose it answers is kept for `clear`.
 */
const mountFigures = (host, caption = "What was measured") =>
  app.until(`typeof __pillFigures !== 'undefined'`, 30_000).then(() =>
    app.run(`(() => { const el = ${host}; if (!el) throw new Error('no host for the figures'); (globalThis.__pillFiguresMounted ??= []).push(__pillFigures.mount(el, { figures: ${J(FIGS)}, caption: ${J(caption)} })); return !!el.querySelector('.fg-w > table.fg'); })()`),
  );

/**
 * Every figures table under `sel`: each row's height, and its label, value and note (width, lines, left edge, the
 * value's kind), the table's box (scrolled or not), and how far anything from the box up to `pane` runs past its
 * own width (`pane` itself included), the document's too.
 */
const FIG_MEASURE = (sel, pane) => `(() => {
  const lh = (el) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4;
  const lines = (el) => { if (!el.textContent.trim()) return 0; const r = document.createRange(); r.selectNodeContents(el); return Math.max(1, Math.round(r.getBoundingClientRect().height / lh(el))); };
  const box = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), x: Math.round(r.left), lines: lines(el), display: getComputedStyle(el).display }; };
  const out = { doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, vw: innerWidth, tables: [] };
  for (const t of document.querySelectorAll(${J(sel)})) {
    if (!t.getClientRects().length) continue;
    const w = t.closest('.fg-w'), p = t.closest(${J(pane)});
    // A scroller (overflow-x not visible) running past its width scrolls sideways or cuts what it holds; a plain box
    // whose content spills is only said (\`spill\`), the pane's own box and the document's width holding it.
    const key = (e) => e.tagName.toLowerCase() + [...e.classList].slice(0, 3).map((c) => '.' + c).join('');
    let over = -1e9, by = '', spill = [];
    for (let e = (w ?? t).parentElement; e; e = e.parentElement) {
      const d = e.scrollWidth - e.clientWidth, ox = getComputedStyle(e).overflowX;
      if (ox !== 'visible' || e === p) { if (d > over) { over = d; by = key(e) + '(' + ox + ')'; } }
      else if (d > 1) spill.push(key(e) + ':' + d);
      if (e === p) break;
    }
    const pr = p.getBoundingClientRect(), br = (w ?? t).getBoundingClientRect();
    out.tables.push({
      over, by, spill, paneW: Math.round(pr.width), boxRight: Math.round(br.right - pr.right), boxW: Math.round(br.width),
      wrapped: !!w, scrollW: w?.scrollWidth, clientW: w?.clientWidth, maxW: getComputedStyle(t).maxWidth,
      rows: [...t.querySelectorAll('tr')].map((tr) => ({ h: Math.round(tr.getBoundingClientRect().height), display: getComputedStyle(tr).display, th: box(tr.querySelector('th')), v: { ...box(tr.querySelector('.fv2')), text: tr.querySelector('.fv2').textContent, cell: tr.querySelector('.fv2').dataset.cell ?? '' }, n: { ...box(tr.querySelector('.fn')), text: tr.querySelector('.fn').textContent } })),
    });
  }
  return out;
})()`;

/** The floors what was measured holds on a surface, at a width. */
function figuresHold(m, at, width) {
  assert.ok(m.doc <= 0, `${at}: the document scrolls sideways by ${m.doc}px`);
  assert.ok(m.tables.length >= 1, `${at}: what was measured is drawn`);
  for (const t of m.tables) {
    const tt = `${at} ${J({ over: t.over, by: t.by, spill: t.spill, box: t.boxW, pane: t.paneW, scroll: `${t.scrollW}/${t.clientW}` })}`;
    assert.ok(t.over <= 1, `${tt}: ${t.by} runs ${t.over}px past its width`);
    if (t.spill.length) console.log(`note: ${at}: boxes whose content spills (held by the pane): ${J(t.spill)}`);
    assert.ok(t.boxRight <= 1, `${tt}: the figures' box runs ${t.boxRight}px past the pane`);
    assert.equal(t.wrapped, true, `${tt}: in its .fg-w box`);
    assert.notEqual(t.maxW, "480px", `${tt}: the boards' 480px cap is lifted`);
    assert.equal(t.rows.length, FIGS.length, `${tt}: a row a figure`);
    for (const r of t.rows) {
      const rt = `${tt} [${r.th.w}|${r.v.w}|${r.n.w} ${r.h}px]`;
      assert.ok(r.h <= 200, `${rt}: a row ${r.h}px tall`);
      assert.ok(r.th.lines <= 3, `${rt}: the label on ${r.th.lines} lines`);
      if (r.n.text) {
        // A boxed note's floor (`.bd .fg-w > table.fg .fn { min-width: 120px }`); stacked, the row's whole width.
        assert.ok(r.n.w >= 120, `${rt}: the note squeezed to ${r.n.w}px`);
        assert.ok(r.n.lines <= 3, `${rt}: the note on ${r.n.lines} lines`);
      } else if (r.display === "grid") assert.equal(r.n.display, "none", `${rt}: an empty note takes no room in a stacked row`);
      if (r.v.text === FIG_LONG) {
        assert.equal(r.v.cell, "prose", `${rt}: several metrics read as words`);
        assert.ok(r.v.w >= 140 && r.v.lines <= 4, `${rt}: the value at a readable width (${r.v.w}px, ${r.v.lines} lines)`);
      } else {
        assert.equal(r.v.cell, "nowrap", `${rt}: an amount stays whole`);
        assert.equal(r.v.lines, 1, `${rt}: ${r.v.text} on ${r.v.lines} lines`);
      }
      // On a phone each row stacks: label over value over note, from one left edge.
      if (phoneAt(width)) {
        assert.equal(r.display, "grid", `${rt}: a phone's row stacks`);
        assert.ok(Math.abs(r.v.x - r.th.x) <= 1, `${rt}: the value under its label`);
        if (r.n.text) assert.ok(Math.abs(r.n.x - r.th.x) <= 1, `${rt}: the note under its value`);
      }
    }
  }
}

for (const mode of ["ink", "paper"]) {
  for (const [width, height] of [
    [1440, 900],
    [834, 1194],
    [390, 844],
  ]) {
    test(`what was measured never crushes a note nor widens the ask, at ${width} in ${mode === "ink" ? "Dark" : "Light"}`, async () => {
      await setSize(width, height);
      await setMode(mode);
      await clear();
      const at = `${mode} ${width}`;

      step(`${at}: the ask's ledger (Measured), as its card's Read it all opens it, and its context's wide table`);
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(figThreadId)} } })`);
      const card = `[...document.querySelectorAll('.th article.ask')].find((a) => a.textContent.includes(${J(FIG_ASK)}))`;
      await app.until(`!!${card}?.querySelector('.rdl .lk')`, 30_000);
      await app.run(`(${card}.scrollIntoView({ block: 'center' }), ${card}.querySelector('.rdl .lk').click(), true)`);
      await app.until(`document.querySelector('.main.akv')?.dataset.ask === ${J(figAsk)}`, 15_000);
      await app.until(`!!document.querySelector('.main.akv .akl .fg-w > .fg') && !!document.querySelector('.main.akv .akl .pz-tw [data-markdown=table]')`, 30_000);
      await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      const led = await app.run(FIG_MEASURE(".main.akv .akl .fg", ".main.akv"));
      figuresHold(led, `ledger ${at}`, width);
      // A wide markdown table and a reply's table block in the ledger scroll in their own boxes; the ask never does.
      await app.run(`(() => {
        const dd = document.querySelector('.main.akv .akl-bk > .akl-r > dd');
        const f = document.createElement('figure');
        f.className = 'viz vtbl sc-vtbl';
        f.innerHTML = '<div class="vts" data-scroll-x><table><thead><tr>' + ['Relay', 'Region', 'Upload', 'Download', 'Cost per GiB', 'Verified'].map((h) => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>'
          + ['EU hosted relay, Frankfurt', 'US east relay, Virginia'].map((r) => '<tr><td>' + r + '</td><td>eu-central-1-frankfurt-a</td><td>1.41–1.79× faster</td><td>1.08–1.09× faster</td><td>17–40% lower than today</td><td>3 rounds, SHA-256</td></tr>').join('') + '</tbody></table></div>';
        dd.append(f);
        return true;
      })()`);
      const wide = await app.run(`(() => {
        const p = document.querySelector('.main.akv'), pr = p.getBoundingClientRect();
        const runs = (box) => { let over = -1e9, by = ''; const spill = []; for (let e = box.parentElement; e; e = e.parentElement) { const d = e.scrollWidth - e.clientWidth, ox = getComputedStyle(e).overflowX; if (ox !== 'visible' || e === p) { if (d > over) { over = d; by = e.className + '(' + ox + ')'; } } else if (d > 1) spill.push(e.className + ':' + d); if (e === p) break; } const r = box.getBoundingClientRect(); return { over, by, spill, right: Math.round(r.right - pr.right), scroll: box.scrollWidth - box.clientWidth }; };
        return { doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, md: runs(p.querySelector('.akl .pz-tw')), vtbl: runs(p.querySelector('.akl .sc-vtbl .vts')) };
      })()`);
      await app.run(`(document.querySelector('.sc-vtbl')?.remove(), true)`);
      assert.ok(wide.doc <= 0, `ledger ${at}: the document scrolls sideways by ${wide.doc}px`);
      for (const k of ["md", "vtbl"]) {
        assert.ok(wide[k].over <= 1 && wide[k].right <= 1, `ledger ${at}: a wide ${k} table widens the ask: ${J(wide[k])}`);
        if (phoneAt(width)) assert.ok(wide[k].scroll > 0, `ledger ${at}: the wide ${k} table scrolls in its own box: ${J(wide[k])}`);
      }

      step(`${at}: the real <Figures> in an ask in a thread`);
      await app.run(`(() => {
        // A plain host; the surface's own class on a block inside it (\`.th\` alone is a grid elsewhere in the app), so
        // ask.css's \`.fg:where(.th .ask, …)\` meets the figures as it would on a card.
        const host = document.createElement('div');
        host.className = 'sc-host';
        host.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:50;padding:16px;background:var(--panel)';
        host.innerHTML = '<div class="th" style="display:block;padding:0;max-width:620px;margin:0 auto"><article class="ask sc-pane" style="display:block;width:100%;min-width:0;box-sizing:border-box"><section class="rs"></section></article></div>';
        (document.querySelector('.pd') ?? document.body).append(host);
        return true;
      })()`);
      assert.equal(await mountFigures(`document.querySelector('.sc-host .sc-pane .rs')`), true, `th ${at}: <Figures> drawn`);
      figuresHold(await app.run(FIG_MEASURE(".sc-host table.fg", ".sc-pane")), `th ${at}`, width);
      await clear();
    });
  }
}

/** A host under the app's `.bd` but outside its frame (`.pd`, a phone's `.phn`): only what the CSS says of it applies. */
const bareHost = (html, style = "") => `(() => {
  const host = document.createElement('div');
  host.className = 'sc-host';
  host.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:50;padding:16px;background:var(--panel);${style}';
  host.innerHTML = ${J(html)};
  document.querySelector('.bd').append(host);
  return true;
})()`;
const BARE =
  '<table class="fg num" data-values="prose"><tbody><tr><th scope="row">' + FIGS[0].label + '</th><td class="fv2" data-cell="prose">' + FIG_LONG + '</td><td class="fn q">' + FIG_NOTE + "</td></tr></tbody></table>";
/** A board's frame named `.fg` (screens.css `.fg > .main`), holding what looks like a value and a note: never a table. */
const FRAME = '<div class="fg sc-frame"><div class="main"><div class="fv2" data-cell="prose">' + FIG_LONG + '</div><div class="fg-w"><div class="fg"><span class="fn">' + FIG_NOTE + "</span></div></div></div></div>";
const cellsOf = `(() => {
  const t = document.querySelector('.sc-host table.fg'), cs = (el) => getComputedStyle(el);
  const pick = (el) => ({ display: cs(el).display, minWidth: cs(el).minWidth, maxWidth: cs(el).maxWidth, whiteSpace: cs(el).whiteSpace, w: Math.round(el.getBoundingClientRect().width) });
  return { phn: !!t.closest('.phn'), at: document.documentElement.dataset.uAt ?? null, boxed: !!t.closest('.fg-w'), tr: cs(t.querySelector('tr')).display, th: pick(t.querySelector('th')), v: pick(t.querySelector('.fv2')), n: pick(t.querySelector('.fn')) };
})()`;

test("a bare figures table stacks by the window's width alone, its prose value and note floors reset (N1), and the label has no dead cap (N2)", async () => {
  await setMode("ink");
  await clear();
  step("1440: the wide table holds its floors");
  await setSize(1440, 900);
  await app.run(bareHost(BARE));
  const wide = await app.run(cellsOf);
  assert.equal(wide.tr, "table-row", `wide: a row is a row ${J(wide)}`);
  assert.equal(wide.v.minWidth, "160px", `wide: a prose value's floor ${J(wide)}`);
  assert.equal(wide.v.maxWidth, "320px", `wide: a prose value's readable width ${J(wide)}`);
  assert.equal(wide.th.minWidth, "96px", `wide: the label's floor ${J(wide)}`);
  assert.equal(wide.th.maxWidth, "none", `wide: no dead 180px cap on the label (N2) ${J(wide)}`);
  await clear();

  step("390: under 520px by the window, outside .phn, without data-u-at and without a .fg-w box");
  await setSize(390, 844);
  await app.run(bareHost(BARE));
  // The app's own phone marks taken off for one synchronous read, then put back: only `@media (max-width: 520px)` holds.
  const narrow = await app.run(`(() => {
    const html = document.documentElement, at = html.getAttribute('data-u-at');
    html.removeAttribute('data-u-at');
    try { return ${cellsOf}; } finally { if (at !== null) html.setAttribute('data-u-at', at); }
  })()`);
  await clear();
  assert.equal(narrow.phn, false, `no .phn above it ${J(narrow)}`);
  assert.equal(narrow.at, null, `no data-u-at ${J(narrow)}`);
  assert.equal(narrow.boxed, false, `no .fg-w box ${J(narrow)}`);
  assert.equal(narrow.tr, "grid", `the row stacks ${J(narrow)}`);
  for (const k of ["th", "v", "n"]) {
    assert.equal(narrow[k].display, "block", `${k}: a block in the stack ${J(narrow)}`);
    assert.equal(narrow[k].minWidth, "0px", `${k}: its floor reset (the prose value's 160px, the note's) ${J(narrow)}`);
    assert.equal(narrow[k].maxWidth, "none", `${k}: its cap reset (the prose value's 320px) ${J(narrow)}`);
    assert.equal(narrow[k].whiteSpace, "normal", `${k}: wraps ${J(narrow)}`);
  }
  assert.ok(narrow.v.w > 320, `the value takes the row's width, past its wide cap: ${J(narrow)}`);
});

test("a board's div.fg frame takes none of the figures' rules (N4)", async () => {
  await setMode("ink");
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await setSize(width, height);
    await clear();
    // In the phone's frame too, where the stacked rules would reach it: under .pd (and .phn on a phone).
    await app.run(`(() => { const h = document.createElement('div'); h.className = 'sc-host'; h.style.cssText = 'position:fixed;inset:0;z-index:50'; h.innerHTML = ${J(FRAME)}; (document.querySelector('.pd') ?? document.body).append(h); return true; })()`);
    const f = await app.run(`(() => {
      const cs = (sel) => getComputedStyle(document.querySelector('.sc-host ' + sel));
      return { frameMax: cs('.sc-frame').maxWidth, vMin: cs('.sc-frame .fv2').minWidth, vMax: cs('.sc-frame .fv2').maxWidth, nMin: cs('.sc-frame .fg-w > .fg .fn').minWidth };
    })()`);
    await clear();
    const at = `${width}: ${J(f)}`;
    assert.notEqual(f.frameMax, "100%", `${at}: the frame keeps its own max-width`);
    assert.notEqual(f.vMin, "160px", `${at}: no prose value's floor in a frame`);
    assert.notEqual(f.vMax, "320px", `${at}: no prose value's cap in a frame`);
    assert.notEqual(f.nMin, "120px", `${at}: no boxed note's floor in a frame`);
  }
});

test("the figures' box is a named, focusable region only while it scrolls (N3), and its table's roles are said (N5)", async () => {
  await setSize(1440, 900);
  await setMode("paper");
  await clear();
  await app.run(bareHost('<div class="sc-pane" style="width:600px"></div>'));
  assert.equal(await mountFigures(`document.querySelector('.sc-host .sc-pane')`, "Measured"), true);
  const region = `(() => { const w = document.querySelector('.sc-host .fg-w'); return { role: w.getAttribute('role'), tab: w.getAttribute('tabindex'), label: w.getAttribute('aria-label'), over: w.scrollWidth - w.clientWidth }; })()`;
  const fits = await app.run(region);
  assert.deepEqual({ ...fits, over: fits.over <= 1 }, { role: null, tab: null, label: null, over: true }, `fits: no region ${J(fits)}`);

  step("too wide for its box: a region to scroll from the keyboard");
  await app.run(`(document.querySelector('.sc-host table.fg').style.minWidth = '1000px', true)`);
  await app.until(`document.querySelector('.sc-host .fg-w')?.getAttribute('role') === 'region'`, 5_000);
  const over = await app.run(region);
  assert.equal(over.tab, "0", `overflowing: focusable ${J(over)}`);
  assert.equal(over.label, "Scrollable figures", `overflowing: named ${J(over)}`);
  assert.ok(over.over > 1, `overflowing: it scrolls ${J(over)}`);

  step("fitting again: the region clears");
  await app.run(`(document.querySelector('.sc-host table.fg').style.minWidth = '', true)`);
  await app.until(`!document.querySelector('.sc-host .fg-w')?.hasAttribute('role')`, 5_000);
  const back = await app.run(region);
  assert.deepEqual({ role: back.role, tab: back.tab, label: back.label }, { role: null, tab: null, label: null }, `fits again: ${J(back)}`);

  step("its roles: table, rowgroup, row, rowheader and cell, named once by its caption");
  const roles = await app.run(`(() => {
    const t = document.querySelector('.sc-host table.fg');
    return {
      table: t.getAttribute('role'), label: t.getAttribute('aria-label'), labelledby: t.getAttribute('aria-labelledby'), caption: t.querySelector(':scope > caption')?.textContent ?? null,
      groups: [...t.querySelectorAll(':scope > tbody')].map((b) => b.getAttribute('role')),
      rows: [...t.querySelectorAll('tr')].map((tr) => [tr.getAttribute('role'), ...[...tr.children].map((c) => c.tagName.toLowerCase() + ':' + c.getAttribute('role') + (c.getAttribute('scope') ? ':' + c.getAttribute('scope') : ''))].join(' ')),
    };
  })()`);
  await clear();
  assert.equal(roles.table, "table");
  assert.equal(roles.caption, "Measured", "named by its caption");
  assert.equal(roles.label, null, "no aria-label beside the caption: read once");
  assert.equal(roles.labelledby, null, "no aria-labelledby beside the caption: read once");
  assert.deepEqual(roles.groups, ["rowgroup"]);
  assert.deepEqual(roles.rows, FIGS.map(() => "row th:rowheader:row td:cell td:cell"));

  step("the ledger's own table says the same");
  await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(figAsk)} } })`);
  await app.until(`!!document.querySelector('.main.akv .akl .fg-w > table.fg')`, 30_000);
  const led = await app.run(`(() => { const t = document.querySelector('.main.akv .akl table.fg'); return [t.getAttribute('role'), t.querySelector('tbody').getAttribute('role'), ...[...t.querySelectorAll('tr')].map((tr) => tr.getAttribute('role') + '/' + [...tr.children].map((c) => c.getAttribute('role')).join(','))]; })()`);
  assert.deepEqual(led, ["table", "rowgroup", ...FIGS.map(() => "row/rowheader,cell,cell")]);
});
