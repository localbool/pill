// A notice's Dismiss under a hover or a press, measured and pictured in a headless Chrome (itm_01MA9CFAF998A2Q7J9RCP8FJM0;
// the owner's iPad Pro 13" in landscape, 1376x1032 with a trackpad: the hover's circle on Notice 5's Dismiss crossed the
// hairline above the row). The stylesheet's own rules, read with no page, are `uux-row-alignment.test.mjs`.
//
// For each view, in Ink and Paper, on the rich seed's Inbox (and, where its notices are all one line, a mounted copy
// with a preview under the title, so a wide row's 18px placement is measured too):
// - every notice after the first: what Dismiss would paint (its box less the padding, when its background is clipped to
//   the content box) is 32 by 32 and stands under the row's top edge, the hairline (4px under it; 2 on a wide row with a
//   preview), while its target stays 44 to a finger;
// - the second notice's Dismiss hovered (a mouse or a trackpad) or pressed (a finger, `:active`), pictured whole and
//   cropped close, and the pixels that changed found: none on or above the hairline, a 32 circle (its corners left bare);
// - an ask's tick and Snooze hovered the same way (a 32 circle inside the row: asks have no hairline between them; a
//   press fills the tick, `.u-ib`, alone), and a swept tick (`.akr.swept>.apr`, a 32 circle by its clip-path);
// - on the phone (MobileInbox.tsx), each notice's Dismiss and each ask's tick under a press, against the border above.
// Not a test file (the browser suites run where Chrome and the stand-in hub are built): it writes every measure to
// notes.json, says what it could not reach, and exits 1 on any fault or when nothing was measured.
//
//   CHROME=… node test/inbox-notice-hover-shots.mjs <folder> [--dist <built app>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PHONE_MAX, openApp } from "./browser.mjs";
import { OPEN_NOTICES, OPEN_PHONE_NOTICES } from "./uux-row-alignment.mjs";

const args = process.argv.slice(2);
const take = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args.splice(i, 2)[1] : "";
};
const asked = take("--dist");
const dist = asked ? resolve(asked) : "";
const root = resolve(args[0] ?? "inbox-notice-hover-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The views: the owner's iPad (trackpad hover, and a finger's press), the 11" in landscape (a narrower pane), portrait, the desktop and the phone. */
const VIEWS = [
  { name: "ipad-landscape-trackpad", width: 1376, height: 1032, pointer: "coarse", hover: "hover" },
  { name: "ipad11-landscape-trackpad", width: 1194, height: 834, pointer: "coarse", hover: "hover" },
  { name: "ipad-portrait-trackpad", width: 834, height: 1194, pointer: "coarse", hover: "hover" },
  { name: "ipad-landscape-touch", width: 1376, height: 1032, pointer: "coarse", hover: "none" },
  { name: "phone", width: 390, height: 844, pointer: "coarse", hover: "none" },
  { name: "desktop", width: 1440, height: 900, pointer: "fine", hover: "hover" },
].filter((v) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(v.name));

const taken = [];
const missed = [];
/** What the seed does not hold at all (said, not a fault); `missed` is what should have been there and was not. */
const absent = [];
const faults = [];
const notes = [];
const covered = new Set();

/**
 * The pointer each view's Chrome is launched with (Blink's own settings: a pointer type 2 is coarse, 4 fine; a hover
 * type 1 none, 2 hover): CDP's emulated media does not reach `pointer` or `hover`, and touch emulation takes the
 * hover away, where an iPad with a trackpad has both a finger's coarse pointer and a hover.
 */
const POINTER = {
  trackpad: "primaryPointerType=2,availablePointerTypes=6,primaryHoverType=2,availableHoverTypes=2",
  touch: "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1",
  mouse: "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
};
const kindOf = (view) => (view.pointer === "fine" ? "mouse" : view.hover === "hover" ? "trackpad" : "touch");
let app = null;
let launched = "";
async function launch(view) {
  if (launched === kindOf(view)) return;
  if (app) await app.close();
  launched = kindOf(view);
  app = await openApp({ width: view.width, height: view.height, rich: true, dist, chrome: [`--blink-settings=${POINTER[launched]}`] });
  // `:active` has no mouse to hold it in a screenshot: forced on the node, as DevTools does.
  await app.send("DOM.enable");
  await app.send("CSS.enable");
}

async function go(view, mode) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= PHONE_MAX });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/inbox` });
  await app.until(`document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.bd .app')`, 30_000);
  await app.until(`!!document.querySelector('.akno-g, ul.al.akrl>li, .mbi .mbi-r')`, 20_000).catch(() => {});
  await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
  const media = await app.run(`({ pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine', hover: matchMedia('(hover: hover)').matches ? 'hover' : 'none', anyHover: matchMedia('(any-hover: hover)').matches ? 'hover' : 'none', tap: getComputedStyle(document.documentElement).getPropertyValue('--u-tap').trim() })`);
  if (media.pointer !== view.pointer || media.hover !== view.hover) throw new Error(`the pointer did not take: ${J(media)}`);
  await rest(view);
  return media;
}

/** The mouse away from everything, and nothing forced. */
async function rest(view) {
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: view.width - 2, y: view.height - 2 });
  await unforce();
  await wait(120);
}

let forced = null;
async function force(selector, classes) {
  const { root } = await app.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  if (!nodeId) return false;
  await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: classes });
  forced = nodeId;
  return true;
}
async function unforce() {
  if (forced) await app.send("CSS.forcePseudoState", { nodeId: forced, forcedPseudoClasses: [] }).catch(() => {});
  forced = null;
}

/** A picture of `clip` (CSS px, the page's), as PNG bytes. */
async function grab(clip, scale = 1) {
  const g = await app.send("Page.captureScreenshot", clip ? { format: "png", clip: { ...clip, scale } } : { format: "png" });
  return g.data;
}

/** The pixels two pictures of one clip differ in, in the clip's CSS px: their bounds, and whether its corners are bare. */
async function changed(a, b, clip) {
  return app.run(`(async () => {
    const load = async (d) => { const i = new Image(); i.src = 'data:image/png;base64,' + d; await i.decode(); const c = new OffscreenCanvas(i.naturalWidth, i.naturalHeight); const x = c.getContext('2d'); x.drawImage(i, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
    const [p, q] = await Promise.all([load(${J(a)}), load(${J(b)})]);
    const s = p.width / ${clip.width};
    const off = (x, y) => { const i = (y * p.width + x) * 4; return Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2])) > 6; };
    let t = Infinity, l = Infinity, r = -1, b = -1, n = 0;
    for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (off(x, y)) { n++; t = Math.min(t, y); b = Math.max(b, y); l = Math.min(l, x); r = Math.max(r, x); }
    if (!n) return { n: 0 };
    // A circle leaves its bounding square's corners bare: 2 CSS px in from each.
    const k = Math.round(2 * s);
    const corners = [[l + k, t + k], [r - k, t + k], [l + k, b - k], [r - k, b - k]].filter(([x, y]) => off(x, y)).length;
    const css = (v) => Math.round((v / s) * 10) / 10;
    return { n, top: css(t), left: css(l), w: css(r - l + 1), h: css(b - t + 1), corners };
  })()`);
}

/** The geometry of what a button paints under a hover or a press, and the row edge above it. */
const PAINT = `((el, li) => {
  const cs = getComputedStyle(el), r = el.getBoundingClientRect(), lr = li.getBoundingClientRect();
  const clip = cs.backgroundClip;
  const pt = clip === 'content-box' ? parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth) : clip === 'padding-box' ? parseFloat(cs.borderTopWidth) : 0;
  const pl = clip === 'content-box' ? parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth) : 0;
  const pb = clip === 'content-box' ? parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth) : 0;
  const pr = clip === 'content-box' ? parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth) : 0;
  const r1 = (n) => Math.round(n * 10) / 10;
  return { box: { w: r1(r.width), h: r1(r.height) }, clip, paint: { w: r1(r.width - pl - pr), h: r1(r.height - pt - pb) }, clearance: r1(r.top + pt - lr.top), rowTop: r1(lr.top), boxTop: r1(r.top), left: r1(r.left), right: r1(r.right), bottom: r1(r.bottom) };
})`;

/** Notices in the Inbox; where none after the first has a preview, a mounted copy that has (title, title + preview, title + preview). */
const NOTICE_ROWS = `(() => {
  document.querySelectorAll('[data-nhv]').forEach((e) => e.remove());
  const shown = (el) => !!el && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
  const lists = [...document.querySelectorAll('ul.al.akrl')].filter((ul) => [...ul.children].filter((li) => li.matches('li.akno') && shown(li)).length >= 2);
  const real = lists.flatMap((ul) => [...ul.querySelectorAll(':scope>li.akno+li.akno')].filter(shown));
  const host = [...document.querySelectorAll('.akn .akn-l')].find(shown);
  let made = 0;
  if (host) {
    const ic = '<svg class="ic s" viewBox="0 0 16 16" width="16" height="16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>';
    const row = (t, pv) => '<li class="akr akno"><button type="button" class="ar akno-face"><span class="akr-pi" aria-hidden="true">' + ic + '</span><span class="akno-w"><span class="akno-t">' + t + '</span>' + (pv ? '<span class="akno-pv">' + pv + '</span>' : '') + '</span><span class="l2"><span class="akr-who">Payouts</span></span><span class="akr-at num">2h</span></button><button type="button" class="u-ib ib akno-x" aria-label="Dismiss">' + ic + '</button></li>';
    const ul = document.createElement('ul');
    ul.className = 'al akrl akno-l';
    ul.setAttribute('data-nhv', '');
    ul.innerHTML = row('Nightly QA run passed', '') + row('Batch 4471 failed at the bank', 'The bank refused 3 payouts; they are queued for the next window, and the team has the list.') + row('eu-west replicas on Postgres 17.2', 'All four replicas are on 17.2; lag stayed under 40ms through the switch.');
    host.prepend(ul);
    made = 3;
  }
  return { real: real.length, made, width: host ? Math.round(host.getBoundingClientRect().width) : null };
})()`;

async function shotOf(name, clip, scale = 1) {
  const file = join(out, `${name}.png`);
  writeFileSync(file, Buffer.from(await grab(clip, scale), "base64"));
  taken.push(file);
  return file;
}

/** Hover (a mouse or a trackpad) or press (a finger) `sel`, picture it, and check what changed against the row's top. */
async function poke(view, tag, sel, liSel, what, { zoom = false, want = 32, floor = 1, legacy = false, expand = false, box = true } = {}) {
  const at = await app.run(`(() => { const el = document.querySelector(${J(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const li = el.closest(${J(liSel)}); const r = el.getBoundingClientRect(), lr = li.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, el: { top: r.top + scrollY, left: r.left + scrollX, right: r.right + scrollX, bottom: r.bottom + scrollY }, li: { top: lr.top + scrollY } }; })()`);
  if (!at) return missed.push(`${tag} ${what}: no ${sel}`), null;
  if (!at.w) return missed.push(`${tag} ${what}: ${sel} is not shown`), null;
  await rest(view);
  const clip = { x: Math.max(0, at.el.left - 12), y: Math.max(0, at.li.top - 14), width: at.el.right - at.el.left + 24, height: at.el.bottom - at.li.top + 22 };
  const before = await grab(clip);
  const hovering = view.hover === "hover";
  // Under a finger: a press (`:active`) fills only the kit's icon buttons (`.u-ib`); Snooze and More (`.ib`) take only
  // their colour when pressed, and are filled while their menu is open (`.ib[aria-expanded=true]`, board9c.css), which
  // `expand` sets on the button as the menu would.
  const pressed = !hovering && !expand;
  if (pressed && !(await app.run(`document.querySelector(${J(sel)}).matches('.u-ib')`))) want = 0;
  if (hovering) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  else if (expand) await app.run(`(() => { const el = document.querySelector(${J(sel)}); el.dataset.nhvWas = el.getAttribute('aria-expanded') ?? ''; el.setAttribute('aria-expanded', 'true'); return true; })()`);
  else await force(sel, ["active"]);
  await wait(200);
  const state = await app.run(`(() => { const el = document.querySelector(${J(sel)}); return { hover: el.matches(':hover'), active: el.matches(':active'), expanded: el.getAttribute('aria-expanded'), bg: getComputedStyle(el).backgroundColor, ...${PAINT}(el, el.closest(${J(liSel)})) }; })()`);
  const after = await grab(clip);
  const diff = await changed(before, after, clip);
  const rowTop = at.li.top - clip.y; // the hairline's row in the clip
  const m = { shot: tag, what, sel, how: hovering ? "hover" : expand ? "expanded" : "press", state, diff: diff.n ? { ...diff, belowHairline: Math.round((diff.top - rowTop) * 10) / 10 } : diff };
  notes.push(m);
  // Its background's box (the content box under the clip); the phone's tick draws its fill on a ::before instead.
  if (box && want && (Math.abs(state.paint.w - want) > 0.5 || Math.abs(state.paint.h - want) > 0.5)) faults.push(`${tag} ${what}: its fill's box is ${state.paint.w}x${state.paint.h} (${state.clip}), not ${want}x${want}`);
  if (hovering && !state.hover) faults.push(`${tag} ${what}: the mouse did not hover ${sel}`);
  if (diff.n) {
    if (diff.top - rowTop < floor) faults.push(`${tag} ${what}: the ${hovering ? "hover" : "press"} paints ${m.diff.belowHairline}px from the row's top edge (want >= ${floor}): ${J(m.diff)}`);
    if (want && (Math.abs(diff.w - want) > 1.5 || Math.abs(diff.h - want) > 1.5)) faults.push(`${tag} ${what}: painted ${diff.w}x${diff.h}, not ${want}x${want}`);
    if (want && diff.corners) faults.push(`${tag} ${what}: ${diff.corners} corner(s) of the painted square filled: not a circle`);
  } else if (want) faults.push(`${tag} ${what}: the ${hovering ? "hover" : "press"} painted nothing`);
  await shotOf(`${tag}-${what}`, null);
  const near = { x: Math.max(0, at.el.left - 56), y: Math.max(0, at.li.top - 28), width: at.el.right - at.el.left + 112, height: at.el.bottom - at.li.top + 56 };
  if (zoom) await shotOf(`${tag}-${what}-zoom`, near, 3);
  if (expand && !hovering) await app.run(`(() => { const el = document.querySelector(${J(sel)}); const was = el.dataset.nhvWas; delete el.dataset.nhvWas; if (was) el.setAttribute('aria-expanded', was); else el.removeAttribute('aria-expanded'); return true; })()`);
  if (legacy) {
    // The same state as main drew it (no ring, the fill on the whole box), for the audit's before and after.
    await app.run(`(() => { const st = document.createElement('style'); st.setAttribute('data-nhv-legacy', ''); st.textContent = '.bd .akno>.akno-x.akno-x.akno-x.akno-x{padding:0!important;background-clip:border-box!important}'; document.head.append(st); return true; })()`);
    await wait(150);
    m.legacy = await changed(before, await grab(clip), clip);
    if (m.legacy.n) m.legacy.belowHairline = Math.round((m.legacy.top - rowTop) * 10) / 10;
    await shotOf(`${tag}-${what}-zoom-before-fix`, near, 3);
    await app.run(`document.querySelectorAll('[data-nhv-legacy]').forEach((e) => e.remove()), true`);
  }
  return m;
}

for (const view of VIEWS) {
  await launch(view);
  for (const mode of ["ink", "paper"]) {
    const tag = `${view.name}-${view.width}x${view.height}-${view.pointer}${view.hover === "hover" ? "-hover" : ""}-${mode === "ink" ? "dark" : "light"}`;
    try {
      const media = await go(view, mode);
      notes.push({ shot: tag, media });
      const phone = await app.run(`!!document.querySelector('.bd .app.phn') || innerWidth <= 600`);
      if (phone) {
        // MobileInbox: asks first (the tick), then the Notices tab (Dismiss), each against the border above its row.
        await phoneRows(view, tag, "asks", ".mbi .mbi-r.tk + .mbi-r.tk > .mbi-tick");
        if (await app.run(OPEN_PHONE_NOTICES)) await app.until(`!!document.querySelector('.mbi .mbi-r.mbi-no')`, 10_000).catch(() => {});
        await phoneRows(view, tag, "notices", ".mbi .mbi-r.mbi-no + .mbi-r.mbi-no > .mbi-m > .mbi-dx");
        continue;
      }
      if (await app.run(OPEN_NOTICES)) await app.until(`!!document.querySelector('ul.al.akrl>li.akno')`, 10_000).catch(() => {});
      const seen = await app.run(NOTICE_ROWS);
      await wait(150);
      // Every notice after the first, the app's and the copy's: what Dismiss would paint, against the row's top.
      const rows = await app.run(`(() => [...document.querySelectorAll('ul.al.akrl>li.akno+li.akno')].filter((li) => li.getClientRects().length).map((li) => {
        const x = li.querySelector(':scope>.akno-x'), f = li.querySelector(':scope>.akno-face');
        const wide = getComputedStyle(f).gridTemplateAreas.split('"').filter((s) => s.trim()).length === 1;
        const pv = !!li.querySelector('.akno-pv, .akno-att');
        return { made: !!li.closest('[data-nhv]'), wide, pv, title: li.querySelector('.akno-t')?.textContent.slice(0, 30), ...${PAINT}(x, li) };
      }))()`);
      notes.push({ shot: tag, seen, rows });
      if (!rows.length) missed.push(`${tag}: no notice after a first one`);
      for (const r of rows) {
        const want = r.wide && r.pv ? 2 : 4;
        covered.add(`${view.pointer}:${r.wide ? "wide" : "narrow"}${r.pv ? "+preview" : ""}`);
        if (r.clearance < want) faults.push(`${tag} "${r.title}" (${r.wide ? "wide" : "narrow"}${r.pv ? ", preview" : ""}): Dismiss would paint ${r.clearance}px under the row's top (want >= ${want})`);
        if (Math.abs(r.paint.w - 32) > 0.5 || Math.abs(r.paint.h - 32) > 0.5) faults.push(`${tag} "${r.title}": Dismiss paints ${r.paint.w}x${r.paint.h}, not 32x32`);
        if (view.pointer === "coarse" && (r.box.w < 44 || r.box.h < 44)) faults.push(`${tag} "${r.title}": Dismiss's target is ${r.box.w}x${r.box.h} to a finger, under 44`);
      }
      // The second notice's Dismiss, hovered or pressed: in the app's list, and in the copy (a wide row with a preview).
      const dismissAt = (made) => `${made ? "[data-nhv]" : "ul.al.akrl:not([data-nhv])"} > li.akno + li.akno > .akno-x`;
      const legacy = view.name.startsWith("ipad-landscape");
      if (seen.real) await poke(view, tag, dismissAt(false), "li.akno", "dismiss-notice2", { zoom: true, floor: 4, legacy });
      await poke(view, tag, dismissAt(true), "li.akno", "dismiss-notice2-preview", { zoom: true, floor: 2, legacy });
      await app.run(`document.querySelectorAll('[data-nhv]').forEach((e) => e.remove()), true`);
      await rest(view);
      // An ask's tick and Snooze (shown on the row's hover), and a swept tick.
      const tick = "ul.al.akrl > li.akr.tk:not(.akno) + li.akr.tk:not(.akno) > .apr";
      await poke(view, tag, tick, "li.akr", "tick-ask2", { zoom: view.name.startsWith("ipad-landscape"), floor: 0 });
      const snooze = "ul.al.akrl > li.akr:not(.akno,.akd-st) + li.akr:not(.akno,.akd-st) > .ra :is(button,[role=button])";
      await poke(view, tag, snooze, "li.akr", "snooze-ask2", { zoom: view.name.startsWith("ipad-landscape"), floor: 0 });
      // Under a finger alone, Snooze's fill shows while its menu is open: the same 32.
      if (view.hover === "none") await poke(view, tag, snooze, "li.akr", "snooze-ask2-open", { zoom: true, floor: 0, expand: true });
      await swept(view, tag, tick);
      // A Settled row's More: its group opened where it is folded; said when the seed has none (not a fault).
      const more = "ul.al.akrl > li.akr.akd-st > .akd-more";
      await app.run(`(() => { const b = document.querySelector('.fw[aria-controls="g-settled"]'); if (b && b.getAttribute('aria-expanded') === 'false') b.click(); return true; })()`);
      await app.until(`!!document.querySelector(${J(more)})`, 2_000).catch(() => {});
      if (await app.run(`!!document.querySelector(${J(more)})`)) await poke(view, tag, more, "li.akr", "settled-more", { floor: 0 });
      else absent.push(`${tag} settled-more: no Settled ask in the seed (its rule is read in uux-row-alignment.test.mjs)`);
    } catch (e) {
      missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 240)}`);
    } finally {
      await rest(view).catch(() => {});
    }
  }
}

/** A swept tick: the button's own colour, a circle by its clip-path 4px inside its target, 32 at most. */
async function swept(view, tag, tick) {
  const m = await app.run(`(() => { const b = document.querySelector(${J(tick)}); if (!b) return null; const li = b.closest('li'); li.classList.add('swept'); const cs = getComputedStyle(b); return { clipPath: cs.clipPath, disc: Math.min(16, parseFloat(cs.getPropertyValue('--u-tap')) / 2 - 4), bg: cs.backgroundColor, ...${PAINT}(b, li) }; })()`);
  if (!m) return missed.push(`${tag} swept tick: no ask with a tick`);
  notes.push({ shot: tag, what: "swept-tick", ...m });
  if (Number(/^circle\(([\d.]+)px( at 50% 50%)?\)$/.exec(m.clipPath)?.[1]) !== m.disc) faults.push(`${tag} swept tick: clip-path ${m.clipPath}`);
  const at = await app.run(`(() => { const b = document.querySelector(${J(tick)}); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })()`);
  await shotOf(`${tag}-swept-tick-zoom`, { x: Math.max(0, at.x - 40), y: Math.max(0, at.y - 16), width: at.w + 80, height: at.h + 32 }, 3);
  await app.run(`document.querySelectorAll('li.swept').forEach((l) => l.classList.remove('swept')), true`);
}

/** The phone's rows (MobileInbox.tsx): what a press paints on `sel`, against the border on its row's top. */
async function phoneRows(view, tag, what, sel) {
  const rows = await app.run(`(() => [...document.querySelectorAll(${J(sel)})].filter((b) => b.getClientRects().length).map((b) => {
    const li = b.closest('.mbi-r'), lr = li.getBoundingClientRect(), r = b.getBoundingClientRect();
    const hit = getComputedStyle(b, '::before');
    return { border: getComputedStyle(li).borderTopWidth, rowTop: Math.round(lr.top * 10) / 10, boxTop: Math.round((r.top - lr.top) * 10) / 10, box: { w: Math.round(r.width), h: Math.round(r.height) }, before: { content: hit.content, inset: hit.inset, bg: hit.backgroundColor } };
  }))()`);
  notes.push({ shot: tag, what: `phone-${what}`, rows });
  if (!rows.length) return missed.push(`${tag} phone ${what}: no ${sel}`);
  for (const r of rows) if (r.boxTop < 0) faults.push(`${tag} phone ${what}: the button's box starts ${r.boxTop}px over its row's top border`);
  const m = await poke(view, tag, sel, ".mbi-r", `phone-${what}-press`, { zoom: true, want: what === "asks" ? 32 : 0, floor: 1, box: false });
  // Dismiss on the phone paints no fill when pressed (only its colour): what changed must stay under the border.
  if (m && what === "notices" && m.diff.n && m.diff.belowHairline < 1) faults.push(`${tag} phone Dismiss press reaches the border`);
}

await app?.close();
const want = ["coarse:narrow", "coarse:wide", "coarse:wide+preview", "coarse:narrow+preview", "fine:wide", "fine:wide+preview"];
const notCovered = VIEWS.length === 6 ? want.filter((k) => !covered.has(k)) : [];
for (const k of notCovered) missed.push(`no ${k} row measured`);
writeFileSync(join(root, "notes.json"), JSON.stringify({ taken: taken.length, covered: [...covered], missed, absent, faults, notes }, null, 1));
// The measures, one line each, for the job's log: a notice row's [wide|narrow, preview, target, fill, clearance], each
// hover or press's changed pixels, the phone's rows (no fill box: a box's top under the border).
for (const n of notes) {
  if (n.media) console.log(`media ${n.shot} ${J(n.media)}`);
  else if (n.rows && n.what) console.log(`${n.what} ${n.shot} ${J(n.rows.map((r) => ({ boxTop: r.boxTop, box: r.box, before: r.before?.inset })))}`);
  else if (n.rows) console.log(`notices ${n.shot} ${J(n.rows.map((r) => [r.wide ? "wide" : "narrow", r.pv ? "preview" : "", r.box?.w, r.paint?.w, r.clearance]))}`);
  else if (n.what === "swept-tick") console.log(`swept-tick ${n.shot} ${n.clipPath} ${n.paint?.w}x${n.paint?.h}`);
  else if (n.diff) console.log(`${n.how} ${n.shot} ${n.what} fill ${n.state?.paint?.w}x${n.state?.paint?.h} changed ${J(n.diff)}${n.legacy ? ` before-fix ${J(n.legacy)}` : ""}`);
}
console.log(`covered ${[...covered].join(", ")}`);
console.log(`taken ${taken.length}; missed ${missed.length}; absent ${absent.length}; faults ${faults.length}`);
for (const m of absent) console.log(`absent: ${m}`);
for (const m of missed) console.log(`missed: ${m}`);
for (const f of faults) console.log(`fault: ${f}`);
process.exit(faults.length || missed.length || !taken.length ? 1 : 0);
