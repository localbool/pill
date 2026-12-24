// Health on error (#30756, owner: "Ui alignment broke on error"): one grid for the whole panel, every row on it.
// Then (#50620, owner at sign-off: "Move repair icon to left side so can keep everything right aligned"): the panel
// keeps two tracks with a Fix or not, every state (well or wrong) ends on the row's end, and a wrong row's wrench stands
// just before its state, clear of its name.
//
// On every surface that draws Health (Desktop 1440x900 mouse, iPad 1194x834 and 834x1194 finger, 834x1194 trackpad,
// phone 390x844 finger in More's sheet), in Dark (ink) and Light (paper):
//  (a) a harness that is not working and says why (Codex, "The provider answered 503"): its state ends where every
//      other row's does (the row's end), its why sits close under its first line (under the name's words, past the
//      logo) and never under the wrench, and the wrench (28 to a mouse, 44 to a finger) stands on that first line just
//      before the state, inside its row, without pushing the name down; a why long enough to wrap to three lines and
//      more leaves the wrench on that line (Review 1, P2-1: centred across the row it drifted down beside the why);
//  (b) a machine that is offline (the demo's Home server, a real one, no why): its state on the same x, its wrench just
//      before it, centred on its line;
//  (c) a panel with nothing wrong: two tracks, each state flush with the row's end, a machine's whole name
//      ("Rowan's MacBook Pro") on one line, and the panel as wide as with a fault (the floating one 340 to a mouse,
//      356 to a finger);
//  (d) the sidebar's foot saying a fault: Health one icon inline beside the member (never a row of words above them),
//      its pulse an outline in the fault's red (still red under a hover and while its panel is open), the fault's whole
//      words in its title (a mouse's hover) and its label;
//  (e) the floating panel (Desktop 1440x900 mouse, iPad 1194x834 finger, iPad 834x1194 finger and trackpad) with more
//      harnesses that say why than the window has room for: held between the window's top (8 clear, and clear of a
//      status bar's `--u-safe-t` reaching past those 8: app.css `--u-pop-room`, every floating popover's room) and the
//      foot, it scrolls inside itself, never sideways (a mouse's
//      scrollbar included), its rows on the same grid before and after it overflows, and its last row, wrench and all,
//      reachable by scrolling.
//
// The broken harness and the long-named machine are added to the open panel as HealthPanel draws them (same classes,
// the real wrench cloned from the Home server's row): the demo hub has no way to make a harness fail with a reason.
//
// HEALTH_SHOTS=<dir> also writes the pictures for the Step 3 audit: the whole frame (JPEG) and the panel (PNG, 2x) per
// surface and theme, the panel with a why of three lines and more, the panel with nothing wrong, and the foot's
// inline red fault mark, and the overflowing panel (e) at its top and scrolled to its end.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";

const SHOTS = process.env.HEALTH_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const J = JSON.stringify;

const SURFACES = [
  { name: "desktop-1440x900-fine", width: 1440, height: 900, coarse: false, foot: true, float: true },
  { name: "ipad-landscape-1194x834-coarse", width: 1194, height: 834, coarse: true, foot: true, float: true },
  { name: "ipad-portrait-834x1194-coarse", width: 834, height: 1194, coarse: true, foot: null, float: true },
  { name: "ipad-portrait-834x1194-fine", width: 834, height: 1194, coarse: false, foot: null, float: true },
  { name: "phone-390x844-coarse-moresheet", width: 390, height: 844, coarse: true, foot: false, float: false },
];
const THEMES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const POP = `(document.querySelector('.u-more .u-more-hp') || document.querySelector('.hp.upop:not([hidden])'))`;

async function pointer(app, coarse) {
  if (coarse) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  } else {
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }, { name: "any-hover", value: "hover" }, { name: "any-pointer", value: "fine" }] });
  }
}

// Fonts first: a name measured in the fallback face wraps (or not) by a few px from the one measured in the real one.
// A font load that stalls fails here, in `FONTS_MS`, not at the test's own timeout many minutes on (Review 1, M2).
const FONTS_MS = 15_000;
const settle = (app) =>
  app.run(`Promise.race([document.fonts.ready, new Promise((_, no) => setTimeout(() => no(new Error('settle: document.fonts.ready not ready after ${FONTS_MS}ms (status ' + document.fonts.status + ')')), ${FONTS_MS}))]).then(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 3000))]).then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))))`);

/** Loads the app in a theme and waits for the Home server's fault (a real Fix) to be known. */
async function load(app, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.until(`!!document.querySelector('.sft .hm.bad, .u-dock-b[data-tab=more]')`, 30_000);
}

/** Opens Health: the sidebar foot's mark where there is a foot; on the phone, the dock's More and its Health row. */
async function openHealth(app) {
  if (await app.run(`!!document.querySelector('.sft .hm') && document.querySelector('.sft').getBoundingClientRect().width > 0`)) {
    await app.run(`document.querySelector('.sft .hm').click()`);
    await app.until(`!!document.querySelector('.hp.upop:not([hidden]) .hs')`, 20_000);
  } else {
    await app.run(`document.querySelector('.u-dock-b[data-tab=more]').click()`);
    await app.until(`!!document.querySelector('.u-more .u-more-health')`, 20_000);
    await app.run(`document.querySelector('.u-more .u-more-health').click()`);
    await app.until(`!!document.querySelector('.u-more .u-more-hp .hs')`, 20_000);
  }
  await app.until(`!!${POP}?.querySelector('.hs[aria-label=Machines] .hl.bad.hfl .hfx')`, 20_000);
  await settle(app);
}

/** Adds, as HealthPanel draws them, a harness that is not working with its reason and a well machine with a long name. */
async function addRows(app) {
  return app.run(`(() => {
    const pop = ${POP};
    const fix = pop.querySelector('.hs[aria-label=Machines] .hl.bad.hfl .hfx');
    let ul = pop.querySelector('.hs[aria-label=Harnesses] ul');
    if (!ul) {
      const s = document.createElement('section'); s.className = 'hs'; s.setAttribute('aria-label', 'Harnesses');
      const h = document.createElement('h3'); h.textContent = 'Harnesses'; ul = document.createElement('ul');
      s.append(h, ul); pop.querySelector('.hs[aria-label=Machines]').after(s);
    }
    const pg = pop.querySelector('.hs[aria-label=Harnesses] .n .pg');
    const li = document.createElement('li'); li.className = 'hl bad hfl'; li.dataset.fixture = 'codex';
    const n = document.createElement('span'); n.className = 'n'; if (pg) n.append(pg.cloneNode(true)); n.append('Codex');
    const v = document.createElement('span'); v.className = 'v'; v.textContent = 'Not working';
    const f = fix.cloneNode(true); f.setAttribute('aria-label', 'Fix Codex');
    const why = document.createElement('span'); why.className = 'hwy'; why.textContent = 'The provider answered 503';
    li.append(n, v, f, why);
    ul.firstElementChild ? ul.firstElementChild.after(li) : ul.append(li);
    const m = document.createElement('li'); m.className = 'hl'; m.dataset.fixture = 'mac';
    const mn = document.createElement('span'); mn.className = 'n'; mn.textContent = "Rowan's MacBook Pro";
    const mv = document.createElement('span'); mv.className = 'v'; mv.textContent = 'Up';
    m.append(mn, mv);
    pop.querySelector('.hs[aria-label=Machines] ul').prepend(m);
    return { pg: !!pg };
  })()`);
}

/** Adds, after Codex, a second harness that is not working with a why long enough to wrap to three lines and more. */
const LONG_WHY = "The provider answered 503 Service Unavailable on every request since 14:02; its gateway says this account's upstream pool is exhausted and retries are paused";
async function addLongWhy(app) {
  return app.run(`(() => {
    const pop = ${POP};
    const codex = pop.querySelector('.hl[data-fixture=codex]');
    const li = codex.cloneNode(true); li.dataset.fixture = 'longwhy';
    const n = li.querySelector(':scope>.n'); n.lastChild.data = 'Muse Code';
    li.querySelector(':scope>.hfx').setAttribute('aria-label', 'Fix Muse Code');
    li.querySelector(':scope>.hwy').textContent = ${J(LONG_WHY)};
    codex.after(li);
    return true;
  })()`);
}

/** Every row's boxes, the panel's tracks, and the facts the checks read. */
function measure(app) {
  return app.run(`(() => {
    const pop = ${POP};
    const b = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
    const textBox = (e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let t, out = null; while ((t = w.nextNode())) { if (!t.data.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(t); const rs = [...rg.getClientRects()]; out = { l: rs[0].left, lines: new Set(rs.map((x) => Math.round(x.top))).size }; break; } return out; };
    const rows = [...pop.querySelectorAll('.hs>ul>.hl')].map((li) => {
      const cs = getComputedStyle(li);
      const n = li.querySelector(':scope>.n'), v = li.querySelector(':scope>.v'), fx = li.querySelector(':scope>.hfx'), why = li.querySelector(':scope>.hwy');
      return {
        name: n?.textContent.trim(), cls: li.className, fixture: li.dataset.fixture || '',
        row: b(li), inner: { l: li.getBoundingClientRect().left + parseFloat(cs.paddingLeft), r: li.getBoundingClientRect().right - parseFloat(cs.paddingRight) },
        tracks: cs.gridTemplateColumns,
        n: b(n), nText: n && textBox(n), nPadTop: n ? parseFloat(getComputedStyle(n).paddingTop) : 0,
        v: b(v), vCol: v ? getComputedStyle(v).gridColumnStart : '', vPadTop: v ? parseFloat(getComputedStyle(v).paddingTop) : 0,
        fix: b(fx), fixCol: fx ? getComputedStyle(fx).gridColumnStart : '', fixRow: fx ? getComputedStyle(fx).gridRow : '',
        why: b(why), whyText: why && textBox(why), whyCol: why ? getComputedStyle(why).gridColumn : '',
      };
    });
    return { pop: b(pop), tracks: getComputedStyle(pop).gridTemplateColumns, phn: !!document.querySelector('.scr.phn'), coarse: matchMedia('(pointer:coarse)').matches, rows };
  })()`);
}

const near = (a, b, d = 0.75) => Math.abs(a - b) <= d;

async function shot(app, file, clip) {
  if (!SHOTS) return;
  await settle(app);
  const opts = clip ? { format: "png", clip: { x: Math.max(0, clip.l - 16), y: Math.max(0, clip.t - 16), width: clip.w + 32, height: clip.h + 32, scale: 1 } } : { format: "jpeg", quality: 82 };
  const g = await app.send("Page.captureScreenshot", opts);
  writeFileSync(join(SHOTS, file), Buffer.from(g.data, "base64"));
}

/**
 * (d) The foot's fault: Health one icon inline beside the member, on the member's row (never a row of words above it),
 * its box 32 to a mouse and 44 to a finger; its pulse drawn as an outline in the fault's red, still red under a mouse's
 * hover; the fault's whole words in its title (a mouse's hover) and its label.
 */
async function checkFoot(app, label, file, coarse) {
  const g = await app.run(`(() => {
    const b = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
    const sft = document.querySelector('.sft'), hm = sft.querySelector('.hm'), ic = hm.querySelector(':scope>svg');
    const wsb = sft.querySelector('.wsb');
    const probe = document.createElement('i'); probe.style.color = 'var(--u-fault, var(--fault))'; sft.append(probe);
    const fault = getComputedStyle(probe).color; probe.remove();
    const cs = getComputedStyle(ic);
    return { hm: b(hm), ic: b(ic), wsb: b(wsb), sft: b(sft), words: hm.querySelectorAll('span').length, text: hm.textContent.trim(), title: hm.title, aria: hm.getAttribute('aria-label'), bad: hm.classList.contains('bad'), color: cs.color, fill: cs.fill, stroke: cs.stroke, fault };
  })()`);
  const at = J(g);
  assert.equal(g.bad, true, `${label}: the foot's Health says a fault: ${at}`);
  assert.equal(g.words, 0, `${label}: no words beside the mark: ${at}`);
  assert.equal(g.text, "", `${label}: no words beside the mark: ${at}`);
  assert.ok(g.title.trim().length > 0, `${label}: the fault's whole words in its title: ${at}`);
  assert.equal(g.aria, `Health: ${g.title}`, `${label}: and in its label: ${at}`);
  const size = coarse ? 44 : 32;
  assert.ok(near(g.hm.w, size) && near(g.hm.h, size), `${label}: Health is ${size}px square: ${at}`);
  assert.ok(near(g.hm.t + g.hm.h / 2, g.wsb.t + g.wsb.h / 2, 1), `${label}: Health inline on the member's row, never above it: ${at}`);
  assert.ok(g.hm.l >= g.wsb.r - 0.5 && g.hm.r <= g.sft.r + 0.5, `${label}: Health after the member, inside the foot: ${at}`);
  assert.equal(g.color, g.fault, `${label}: the pulse in the fault's red: ${at}`);
  assert.equal(g.fill, "none", `${label}: the pulse an outline, never a filled wedge: ${at}`);
  assert.equal(g.stroke, g.fault, `${label}: its stroke red: ${at}`);
  if (!coarse) {
    const x = g.hm.l + g.hm.w / 2, y = g.hm.t + g.hm.h / 2;
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    await settle(app);
    const hover = await app.run(`(() => { const h = document.querySelector('.sft .hm'); return { hover: h.matches(':hover'), color: getComputedStyle(h.querySelector(':scope>svg')).color }; })()`);
    assert.deepEqual(hover, { hover: true, color: g.fault }, `${label}: still red under a hover: ${at}`);
  }
  await shot(app, file, { l: g.sft.l, t: g.sft.t, w: g.sft.w, h: g.sft.h });
  if (!coarse) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2, button: "none", buttons: 0 });
}

/**
 * A harness row that says why (`fixture`): name and state on its first line, set `top` from the row's top; the why
 * close under the name's words, `lines` lines or more, never in the wrench's track; the wrench on the state's line
 * (its centre within 3 of the state's words', its top above their foot), inside its row, its edges its own.
 */
async function checkWhy(app, label, g, fixture, top, lines) {
  const r = g.rows.find((x) => x.fixture === fixture);
  assert.ok(r, `${label}: the ${fixture} row: ${J(g)}`);
  const at = J(r);
  const who = r.name;
  assert.equal(r.nPadTop, top, `${label}: ${who}'s first line is set ${top} from the row's top: ${at}`);
  assert.ok(near(r.n.t, r.row.t, 1), `${label}: ${who}'s name not pushed down by the wrench: ${at}`);
  assert.ok(near(r.n.t + r.n.h / 2, r.v.t + r.v.h / 2, 1), `${label}: ${who}'s name and state on one line: ${at}`);
  assert.ok(r.n.h - top <= 24, `${label}: ${who}'s first line is one line, not the wrench's height: ${at}`);
  assert.ok(r.whyText.lines >= lines, `${label}: ${who}'s why on ${lines} line(s) or more: ${at}`);
  // The why on its own line under the first (name, wrench, state), across the row: close under it, never beside or
  // over the wrench (4 under the name's box to a mouse, the 44 wrench's foot to a finger).
  if (top === 6) {
    // A mouse: the 28 wrench's box ends on the line, the why under all three.
    const line = Math.max(r.n.b, r.fix.b, r.v.b);
    assert.ok(r.why.t >= line - 0.5 && r.why.t - line <= 4, `${label}: the why sits close under ${who}'s line: ${at}`);
    assert.ok(r.why.t - r.n.b <= 4.5, `${label}: the why close under ${who}'s name: ${at}`);
    assert.ok(r.why.t >= r.fix.b - 0.5, `${label}: ${who}'s why under the wrench, never beside it: ${at}`);
  } else {
    // A finger (Opus 5.6 polish, #52602): the why 6 under the name; the 44 wrench's box runs at most 6 over its top,
    // drawn above it (its edges checked below), and its 16 drawing ends above the why.
    const icon = await app.run(`(() => { const s = ${POP}.querySelector('.hl[data-fixture=${fixture}]>.hfx svg'); const b = s.getBoundingClientRect(); return { t: b.top, b: b.bottom }; })()`);
    assert.ok(r.why.t >= Math.max(r.n.b, r.v.b) - 0.5, `${label}: the why under ${who}'s name and state: ${at}`);
    assert.ok(r.why.t - r.n.b <= 6.5, `${label}: the why close under ${who}'s name: ${at}`);
    assert.ok(r.fix.b - r.why.t <= 6.5, `${label}: ${who}'s wrench box over the why's top by 6 at most: ${at}`);
    assert.ok(r.why.t >= icon.b + 0.5, `${label}: ${who}'s wrench drawing clear above the why: ${J({ icon, r })}`);
  }
  assert.equal(r.whyCol, "1 / -1", `${label}: ${who}'s why across the row, on its own line: ${at}`);
  assert.ok(near(r.whyText.l, r.nText.l, 1), `${label}: the why's words start under ${who}'s: ${at}`);
  assert.equal(r.fixRow, "1", `${label}: ${who}'s wrench on the first line alone: ${at}`);
  assert.equal(r.fixCol, "2", `${label}: ${who}'s wrench just before its state: ${at}`);
  assert.ok(r.fix.r <= r.v.l + 0.5 && r.fix.l >= r.n.r - 0.5, `${label}: ${who}'s wrench between its name and its state: ${at}`);
  const stateMid = (r.v.t + r.vPadTop + r.v.b) / 2;
  assert.ok(Math.abs(r.fix.t + r.fix.h / 2 - stateMid) <= 1, `${label}: ${who}'s wrench on its state's line (centre ${r.fix.t + r.fix.h / 2} vs ${stateMid}): ${at}`);
  assert.ok(r.fix.t < r.v.b, `${label}: ${who}'s wrench starts above its state's foot: ${at}`);
  assert.ok(r.fix.t >= r.row.t - 0.5 && r.fix.b <= r.row.b + 0.5, `${label}: ${who}'s wrench inside its row: ${at}`);
  // The wrench's edges are its own: the why never drawn over it.
  const lost = await app.run(`(() => {
    const f = ${POP}.querySelector('.hl[data-fixture=${fixture}]>.hfx'), r = f.getBoundingClientRect(), out = [];
    for (const [x, y] of [[r.left + 1, r.top + r.height / 2], [r.right - 1, r.top + r.height / 2], [r.left + r.width / 2, r.top + 1], [r.left + r.width / 2, r.bottom - 1]]) {
      const h = document.elementFromPoint(x, y);
      if (!h || !f.contains(h)) out.push([Math.round(x), Math.round(y), h ? h.tagName.toLowerCase() + '.' + h.className : null]);
    }
    return out;
  })()`);
  assert.deepEqual(lost, [], `${label}: ${who}'s wrench unoccluded: ${at}`);
}

for (const s of SURFACES) {
  test(`Health on error at ${s.name}: every state on one x, the why under its name, the wrench in its own track`, async (t) => {
    const app = await openApp({ width: s.width, height: s.height, signal: t.signal });
    try {
      await pointer(app, s.coarse);
      for (const [mode, theme] of THEMES) {
        const label = `${s.name} ${theme}`;
        await load(app, mode);
        assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), s.coarse, `${label}: pointer`);

        // (d) the foot, before the panel covers it.
        const foot = await app.run(`(() => { const f = document.querySelector('.sft'); return !!f && f.getBoundingClientRect().width > 0 && !!f.querySelector('.hm.bad'); })()`);
        if (s.foot === true) assert.ok(foot, `${label}: the foot's Health says the fault`);
        if (foot && s.foot !== false) await checkFoot(app, label, `foot-fault-${s.name}-${theme}.png`, s.coarse);

        await openHealth(app);
        if (foot && s.foot !== false) {
          // Open: the mark keeps its red while its panel stands over the foot.
          const open = await app.run(`(() => { const h = document.querySelector('.sft .hm'), p = document.createElement('i'); p.style.color = 'var(--u-fault, var(--fault))'; h.parentElement.append(p); const want = getComputedStyle(p).color; p.remove(); return { expanded: h.getAttribute('aria-expanded'), color: getComputedStyle(h.querySelector(':scope>svg')).color, want }; })()`);
          assert.deepEqual([open.expanded, open.color], ["true", open.want], `${label}: Health stays red while its panel is open: ${J(open)}`);
        }
        await addRows(app);
        await settle(app);
        const g = await measure(app);
        const at = J(g);
        const fixW = s.coarse ? 44 : 28;
        // The floating panel's width (health.css): board 9c's 340 under a mouse, 356 to a finger, with a Fix or not.
        const popW = s.coarse ? 356 : 340;
        if (s.float) assert.ok(near(g.pop.w, popW, 0.5), `${label}: the floating panel is ${popW} wide: ${at}`);
        // Every state, well or wrong, on the row's end (#50620): the panel's own two tracks, a Fix or not.
        assertRightAligned(label, g, fixW);

        // (b) the offline machine (no why): one line, the wrench centred on it.
        const home = g.rows.find((r) => r.cls.includes("bad") && r.fix && !r.why && r.fixture === "");
        assert.ok(home, `${label}: the Home server's row: ${at}`);
        assert.ok(near(home.fix.t + home.fix.h / 2, home.v.t + home.v.h / 2, 1), `${label}: the offline machine's wrench centred on its line: ${J(home)}`);

        // (a) Codex: name and state on the first line, the why close under the name's words, the wrench on the state's line.
        const top = s.coarse || g.phn ? 12 : 6;
        await checkWhy(app, label, g, "codex", top, 1);
        // A machine's whole name on one line.
        const mac = g.rows.find((r) => r.fixture === "mac");
        assert.equal(mac.nText.lines, 1, `${label}: "Rowan's MacBook Pro" on one line: ${J(mac)}`);

        await shot(app, `health-error-${s.name}-${theme}.jpg`);
        await shot(app, `health-error-panel-${s.name}-${theme}.png`, g.pop);
        await checkInk(app, label);

        // (a') a why of three lines and more: the wrench stays on its state's line, never drifting down beside the why.
        await addLongWhy(app);
        await settle(app);
        const lg = await measure(app);
        await checkWhy(app, label, lg, "longwhy", top, 3);
        await shot(app, `health-longwhy-panel-${s.name}-${theme}.png`, lg.pop);

        // (c) nothing wrong: two tracks, each state flush with its row's end.
        // The rows with a Fix are taken out of the panel; the live panel may draw one again as the demo's hub updates
        // (the Home server's row is Solid's), so they are taken out until a settled panel holds none.
        for (let i = 0; i < 10; i++) {
          await app.run(`(() => { ${POP}.querySelectorAll('.hl.hfl').forEach((e) => e.remove()); return true; })()`);
          await settle(app);
          if (!(await app.run(`!!${POP}.querySelector('.hl.hfl')`))) break;
        }
        const w = await measure(app);
        const wAt = J(w);
        assert.equal(w.tracks.split(" ").length, 2, `${label}: a panel with nothing wrong has two tracks: ${wAt}`);
        // The panel never changes width as a fault comes and goes (health.css): as wide well as with a Fix (Review 1, M1).
        assert.ok(near(w.pop.w, g.pop.w), `${label}: the panel as wide with nothing wrong (${w.pop.w}) as with a Fix (${g.pop.w}): ${wAt}`);
        if (s.float) assert.ok(near(w.pop.w, popW, 0.5), `${label}: the floating panel is ${popW} wide, nothing wrong: ${wAt}`);
        for (const r of w.rows.filter((x) => x.v)) assert.ok(near(r.v.r, r.inner.r), `${label}: ${r.name}'s state flush with its row's end: ${J(r)}`);
        const wmac = w.rows.find((r) => r.fixture === "mac");
        assert.equal(wmac.nText.lines, 1, `${label}: "Rowan's MacBook Pro" on one line, nothing wrong: ${J(wmac)}`);
        await shot(app, `health-well-panel-${s.name}-${theme}.png`, w.pop);
      }
    } finally {
      await app.close();
    }
  });
}

/** Every row's name in the full ink on every surface, the phone's sheet too (#52602), a well row's state in the secondary one. */
async function checkInk(app, label) {
  const g = await app.run(`(() => {
    const pop = ${POP}, p = document.createElement('i'), of = (v) => { p.style.color = v; return getComputedStyle(p).color; };
    pop.append(p);
    const text = of('var(--u-text)'), second = of('var(--u-text-2)');
    p.remove();
    return { text, second, rows: [...pop.querySelectorAll('.hl')].map((r) => ({ bad: r.classList.contains('bad'), name: r.querySelector(':scope>.n').textContent, n: getComputedStyle(r.querySelector(':scope>.n')).color, v: getComputedStyle(r.querySelector(':scope>.v')).color })) };
  })()`);
  assert.notEqual(g.text, g.second, `${label}: two inks: ${J(g)}`);
  for (const r of g.rows) {
    assert.equal(r.n, g.text, `${label}: ${r.name}'s name in the full ink: ${J(g)}`);
    if (!r.bad) assert.equal(r.v, g.second, `${label}: ${r.name}'s state in the secondary ink: ${J(g)}`);
  }
}

// Right to left (#52599 N-1): the row mirrors whole. The why starts under the name's words, past the logo on the right,
// and every state ends on the row's left end.
for (const s of SURFACES.filter((x) => x.name !== "ipad-portrait-834x1194-fine")) {
  test(`Health on error right to left at ${s.name}: the why under the name's words, every state on the row's left end`, async (t) => {
    const app = await openApp({ width: s.width, height: s.height, signal: t.signal });
    try {
      await pointer(app, s.coarse);
      for (const [mode, theme] of THEMES) {
        const label = `${s.name} ${theme} rtl`;
        await load(app, mode);
        await app.run(`(document.documentElement.dir = 'rtl', true)`);
        await openHealth(app);
        assert.ok((await addRows(app)).pg, `${label}: the harness rows have their logo`);
        await addLongWhy(app);
        await settle(app);
        const g = await app.run(`(() => {
          const pop = ${POP}, box = pop.getBoundingClientRect();
          const words = (e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let t = w.nextNode(); t; t = w.nextNode()) if (t.textContent.trim()) { const r = document.createRange(); r.selectNodeContents(t); const b = [...r.getClientRects()]; return { l: Math.min(...b.map((x) => x.left)), r: Math.max(...b.map((x) => x.right)) }; } return null; };
          return { pop: { l: box.left, t: box.top, w: box.width, h: box.height }, rows: [...pop.querySelectorAll('.hl')].map((li) => {
            const r = li.getBoundingClientRect(), cs = getComputedStyle(li), n = li.querySelector(':scope>.n'), v = li.querySelector(':scope>.v'), y = li.querySelector(':scope>.hwy');
            return { name: n.textContent, l: r.left + parseFloat(cs.paddingLeft), nl: n.getBoundingClientRect().left, n: words(n), v: words(v), align: getComputedStyle(v).textAlign, why: y && { words: words(y), pad: [getComputedStyle(y).paddingLeft, getComputedStyle(y).paddingRight] } };
          }) };
        })()`);
        await shot(app, `health-rtl-panel-${s.name}-${theme}.png`, g.pop);
        const whys = g.rows.filter((r) => r.why);
        assert.equal(whys.length, 2, `${label}: a short why and a long one: ${J(g)}`);
        for (const r of whys) {
          assert.deepEqual(r.why.pad, ["0px", "24px"], `${label}: ${r.name}'s why is indented on the logo's side: ${J(r)}`);
          assert.ok(near(r.why.words.r, r.n.r, 1.5), `${label}: ${r.name}'s why starts under its name's words: ${J(r)}`);
        }
        for (const r of g.rows) {
          assert.equal(r.align, "end", `${label}: ${r.name}: ${J(r)}`);
          assert.ok(near(r.v.l, r.l, 1.5), `${label}: ${r.name}'s state on the row's left end: ${J(r)}`);
          assert.ok(r.v.r <= r.nl + 0.5, `${label}: ${r.name}'s state clear of its name: ${J(r)}`);
        }
      }
    } finally {
      await app.close();
    }
  });
}

/**
 * #50620 (owner at sign-off): the panel's two tracks whatever is wrong; every state (well or wrong) ends on the row's
 * end, one x for all; a well row's state in the panel's second track, a wrong row's in the third of its own three; the
 * wrench (28 to a mouse, 44 to a finger) in that row's second track, just before its state and clear of its name,
 * inside its row and the panel, its edges its own.
 */
function assertRightAligned(label, g, fixW) {
  const at = J(g);
  assert.equal(g.tracks.split(" ").length, 2, `${label}: the panel has two tracks, a Fix or not: ${at}`);
  const ends = g.rows.filter((r) => r.v).map((r) => r.v.r);
  assert.ok(Math.max(...ends) - Math.min(...ends) <= 0.75, `${label}: every state ends at one x: ${J(g.rows.map((r) => [r.name, r.v && Math.round(r.v.r * 2) / 2]))}`);
  for (const r of g.rows.filter((x) => x.v)) {
    assert.ok(near(r.v.r, r.inner.r), `${label}: ${r.name}'s state flush with its row's end: ${J(r)}`);
    assert.equal(r.vCol, r.fix ? "3" : "2", `${label}: ${r.name}'s state in its row's last track: ${J(r)}`);
    assert.ok(r.v.l - r.n.r >= 11.5, `${label}: ${r.name}'s state 12 or more past its name: ${J(r)}`);
  }
  const fixed = g.rows.filter((r) => r.fix);
  assert.ok(fixed.length >= 1, `${label}: a wrench: ${at}`);
  for (const r of fixed) {
    assert.deepEqual([r.fix.w, r.fix.h], [fixW, fixW], `${label}: ${r.name}'s wrench is ${fixW}: ${J(r)}`);
    assert.equal(r.fixCol, "2", `${label}: ${r.name}'s wrench in its row's second track: ${J(r)}`);
    assert.equal(r.tracks.split(" ").length, 3, `${label}: ${r.name}'s row has three tracks of its own: ${J(r)}`);
    assert.ok(r.fix.r <= r.v.l + 0.5, `${label}: ${r.name}'s wrench before its state: ${J(r)}`);
    assert.ok(r.fix.l >= r.n.r - 0.5, `${label}: ${r.name}'s wrench clear of its name: ${J(r)}`);
    assert.ok(r.fix.t >= r.row.t - 0.5 && r.fix.b <= r.row.b + 0.5 && r.fix.r <= g.pop.r + 0.5, `${label}: ${r.name}'s wrench inside its row and the panel: ${J(r)}`);
  }
}

/** The surfaces where Health floats over the page from the foot (a popover, not a sheet): all but the phone's. */
const FLOATING = SURFACES.filter((s) => s.float);
const SAFE_T = 24;
const TALL = 16;

/** Adds, after Codex, `TALL` more harnesses that are not working, each with a why of three lines and more. */
async function addTall(app) {
  return app.run(`(() => {
    const pop = ${POP};
    const codex = pop.querySelector('.hl[data-fixture=codex]');
    let at = codex;
    for (let i = 0; i < ${TALL}; i++) {
      const li = codex.cloneNode(true); li.dataset.fixture = 'tall-' + i;
      li.querySelector(':scope>.n').lastChild.data = 'Harness ' + (i + 1);
      li.querySelector(':scope>.hfx').setAttribute('aria-label', 'Fix Harness ' + (i + 1));
      li.querySelector(':scope>.hwy').textContent = ${J(LONG_WHY)};
      at.after(li); at = li;
    }
    return true;
  })()`);
}

/** The floating panel's box against the window and the foot, and how it scrolls. */
function box(app) {
  return app.run(`(() => {
    const pop = ${POP}, r = pop.getBoundingClientRect(), f = document.querySelector('.sft').getBoundingClientRect(), cs = getComputedStyle(pop);
    return { t: r.top, b: r.bottom, l: r.left, r: r.right, h: r.height, sftT: f.top, vh: innerHeight, sh: pop.scrollHeight, ch: pop.clientHeight, sw: pop.scrollWidth, cw: pop.clientWidth, top: pop.scrollTop,
      maxH: cs.maxHeight, oy: cs.overflowY, ob: cs.overscrollBehaviorY, ac: cs.alignContent, avail: cs.getPropertyValue('--available-height').trim(), pksh: pop.classList.contains('pksh') };
  })()`);
}

/** The panel inside the window and on the foot: its top 8 clear of the window's, its foot on the sidebar's. */
function placed(label, p) {
  const at = J(p);
  assert.equal(p.pksh, false, `${label}: the panel floats (no sheet): ${at}`);
  assert.ok(p.t >= 7.5, `${label}: the panel's top 8 clear of the window's: ${at}`);
  assert.ok(p.b <= p.vh, `${label}: the panel's foot inside the window: ${at}`);
  assert.ok(p.b <= p.sftT + 1, `${label}: the panel stands on the sidebar's foot, never over it: ${at}`);
  assert.ok(p.sw <= p.cw + 1, `${label}: the panel never scrolls sideways: ${at}`);
}

/** #30756 and #50620 on the panel as it stands: every state on the row's end, every wrench just before its state. */
function grid(label, g, coarse, was = null) {
  const at = J(g);
  assertRightAligned(label, g, coarse ? 44 : 28);
  // Every row the panel had before it overflowed has no more room under its lines than it had: never stretched. A row
  // may take a line more (a scrollbar that takes room, as a mouse's or headless Chrome's does, narrows the name's
  // track), and a name on two lines fills the row's 32 (no room under it), never room it has no line for.
  const slack = (r) => r.row.b - Math.max(...[r.n, r.v, r.fix, r.why].filter(Boolean).map((x) => x.b));
  for (const w of was?.rows ?? []) {
    const r = g.rows.find((x) => x.name === w.name && x.fixture === w.fixture);
    assert.ok(r, `${label}: ${w.name} still there: ${at}`);
    assert.ok(slack(r) <= slack(w) + 0.5, `${label}: ${w.name}'s row never stretched (${slack(w)} under its lines before, ${slack(r)} now): ${J({ before: w, now: r })}`);
  }
}

for (const s of FLOATING) {
  test(`Health overflowing at ${s.name}: held between the window's top and the foot, it scrolls inside itself on one grid`, async (t) => {
    const app = await openApp({ width: s.width, height: s.height, signal: t.signal });
    try {
      await pointer(app, s.coarse);
      for (const [mode, theme] of THEMES) {
        const label = `${s.name} ${theme} overflow`;
        await load(app, mode);
        await openHealth(app);
        await addRows(app);
        await settle(app);

        // Before it overflows: the panel's own height, no scroll, on the foot.
        const before = await box(app);
        placed(`${label} (before)`, before);
        assert.ok(before.sh <= before.ch + 1, `${label}: a panel that fits has nothing to scroll: ${J(before)}`);
        assert.equal(before.oy, "auto", `${label}: the panel scrolls when it must: ${J(before)}`);
        assert.equal(before.ob, "contain", `${label}: the panel's scroll never runs on to the page: ${J(before)}`);
        assert.equal(before.ac, "start", `${label}: the panel's rows never stretched: ${J(before)}`);
        const gb = await measure(app);
        grid(`${label} (before)`, gb, s.coarse);

        // Taller than the window: held, and scrolling.
        await addTall(app);
        await settle(app);
        await app.until(`(() => { const p = ${POP}, r = p.getBoundingClientRect(), f = document.querySelector('.sft').getBoundingClientRect(); return r.top >= 7.5 && r.bottom <= f.top + 1 && p.scrollHeight > p.clientHeight; })()`, 5_000).catch(() => null);
        await settle(app);
        const p = await box(app);
        placed(label, p);
        assert.ok(p.sh > s.height, `${label}: the rows are more than the window holds: ${J(p)}`);
        assert.ok(p.sh > p.ch, `${label}: the panel scrolls inside itself: ${J(p)}`);
        assert.equal(p.top, 0, `${label}: the panel opens at its top: ${J(p)}`);
        const g = await measure(app);
        grid(label, g, s.coarse, gb);
        const top = s.coarse ? 12 : 6;
        await checkWhy(app, `${label} (top)`, g, "codex", top, 1);
        await shot(app, `health-overflow-${s.name}-${theme}.jpg`);
        await shot(app, `health-overflow-panel-${s.name}-${theme}.png`, g.pop);

        // Scrolled to its end: the last harness, its why and its wrench, whole inside the panel.
        await app.run(`(() => { const p = ${POP}; p.scrollTop = p.scrollHeight; return true; })()`);
        await settle(app);
        const e = await box(app);
        placed(`${label} (end)`, e);
        assert.ok(e.top > 0 && near(e.top, e.sh - e.ch, 1), `${label}: scrolled to its end: ${J(e)}`);
        const ge = await measure(app);
        grid(`${label} (end)`, ge, s.coarse, gb);
        const last = ge.rows.find((r) => r.fixture === `tall-${TALL - 1}`);
        assert.ok(last, `${label}: the last harness: ${J(ge)}`);
        const inner = await app.run(`(() => { const p = ${POP}, r = p.getBoundingClientRect(), cs = getComputedStyle(p); return { t: r.top + p.clientTop, b: r.top + p.clientTop + p.clientHeight }; })()`);
        assert.ok(last.row.t >= inner.t - 0.5 && last.row.b <= inner.b + 0.5, `${label}: the last harness whole inside the panel at its end: ${J({ last, inner })}`);
        await checkWhy(app, `${label} (end)`, ge, `tall-${TALL - 1}`, top, 3);
        await shot(app, `health-overflow-end-${s.name}-${theme}.jpg`);
        await shot(app, `health-overflow-end-panel-${s.name}-${theme}.png`, ge.pop);

        // Under a status bar (`--u-safe-t`, as an iPad's or a notched window's): the panel's top clear of it, still on
        // the foot and still scrolling. It reads the room every floating popover reads (app.css `--u-pop-room`): what
        // the status bar takes past the 8px collision padding comes off the room, so its top is at the larger of the
        // padding and the bar. The inset is the root's, set and put back here.
        const CLEAR = Math.max(8, SAFE_T) - 0.5;
        await app.run(`(() => { document.documentElement.style.setProperty('--u-safe-t', '${SAFE_T}px'); const p = ${POP}; p.scrollTop = 0; return true; })()`);
        try {
          await settle(app);
          await app.until(`${POP}.getBoundingClientRect().top >= ${CLEAR}`, 5_000).catch(() => null);
          await settle(app);
          const u = await box(app);
          const uAt = J(u);
          assert.ok(u.t >= CLEAR, `${label}: the panel's top clear of a ${SAFE_T}px status bar: ${uAt}`);
          assert.ok(u.b <= u.sftT + 1 && u.b <= u.vh, `${label}: under a status bar the panel still stands on the foot: ${uAt}`);
          assert.ok(u.sh > u.ch && u.sw <= u.cw + 1, `${label}: under a status bar the panel still scrolls inside itself, never sideways: ${uAt}`);
          await shot(app, `health-overflow-safe-t-${s.name}-${theme}.jpg`);
        } finally {
          await app.run(`(() => { document.documentElement.style.removeProperty('--u-safe-t'); return true; })()`);
        }
      }
    } finally {
      await app.close();
    }
  });
}
