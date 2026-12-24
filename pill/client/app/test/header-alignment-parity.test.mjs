// Header alignment parity (waves/active #32652): on the desktop frame (`html[data-u-at="desk"]`: a desktop, an iPad)
// every pane's bar holds the pane's own edges, as Settings' did first (#27874, settings-header-alignment.test.mjs):
//   - a channel conversation's bar (`.s10k .ccbar`): Back 8px from the pane's start (inside its 1px rule), its box a
//     real target (32 under a mouse, 44 under a finger), what follows it 4px after it (0 under a finger): a contact's
//     name, a group's icon (its name 8px on), or the field renaming either; the tools ending 16px from the pane's end,
//     with the contact column beside the transcript (`.ccw`) or without it; the transcript's column stays centred;
//   - every kit page's bar (`.u-page > .u-bar`), whatever its measure: a root page's name 16px from the pane's start
//     (Routines' list, Channel setup, Usage), a pushed page's Back 8px from it (a routine, New routine), the tools
//     ending 16px from the pane's end, the column under the bar centred on its measure;
//   - the offline strip (`> .sy-off`), put up by hand under a conversation's bar and a kit page's: the pane's width,
//     right under the bar, its words 16px from the pane's start, Try again ending 16px from its end.
// The phone (`html[data-u-at="phone"]`) is as it was: Back on the screen's edge, the bar's top over the safe area.
//
// Read from the files first, then drawn in a headless Chrome against a real hub (target/release/pill-hub and the
// stand-in node; CHROME set) at a wide desktop (1728x1080, a mouse), a desktop (1440x900, a mouse), the 13-inch iPad
// Pro's landscape (1366x1024, a finger), an iPad's portrait (834x1194, a finger) and a phone (390x844, a finger), in
// Ink and Paper.
//
// Pictures for the Step 3 visual audit, with the geometry each was taken at, when a folder is given:
//   HEADER_ALIGN_SHOTS=<dir> node test/header-alignment-parity.test.mjs
//   node test/header-alignment-parity.test.mjs --shots <dir>

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = (path) => readFileSync(resolve(here, "../src", path), "utf8");
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const HUB = resolve(here, "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((x) => x.row);

const SHOTS = (() => {
  const i = process.argv.indexOf("--shots");
  const dir = i > 0 ? process.argv[i + 1] : process.env.HEADER_ALIGN_SHOTS;
  return dir ? resolve(dir) : "";
})();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const geometry = {};

test("the rules: a conversation's bar on the pane's edges, every kit page's bar on the desktop frame, the phone untouched", () => {
  const c = code(source("design/chat.css"));
  // The bar: 8px to Back, the gutter to the tools' end, whatever the contact column; Back to the name 4 (0 under a finger).
  // Logical edges (M4): the start's 8 and the end's gutter follow the writing direction.
  assert.match(c, /\.s10k \.ccbar\{--cc-back-gap:4px;[^}]*padding-block:0;padding-inline:8px var\(--u-gutter\);/);
  assert.doesNotMatch(c, /\.s10k \.ccbar\{[^}]*padding:0 var\(--u-gutter\) 0 8px/);
  assert.match(c, /@media \(pointer:coarse\)\{\.s10k \.ccbar\{--cc-back-gap:0px\}\}/);
  assert.match(c, /\.s10k \.ccbar>\.ccback\{[^}]*margin-inline-end:calc\(var\(--cc-back-gap\) - 8px\)/);
  // No Back of its own beside the sidebar's (#38479): the name (or a group's icon) starts on the gutter, logically.
  assert.match(c, /\.s10k \.ccbar:not\(:has\(>\.ccback\)\)\{padding-inline-start:var\(--u-gutter\)\}/);
  assert.match(c, /\.s10k \.ccwhy\.cctop\{padding:8px var\(--u-gutter\);/);
  assert.match(c, /\.s10k \.ccnone\{[^}]*padding:24px max\(var\(--u-gutter\),calc\(\(100% - var\(--u-read\)\) \/ 2\)\);/);
  // The contact column's width no longer reaches the bar (it lost to the frame's own rule, and was 0 where it counted).
  assert.doesNotMatch(c, /--cc-nav|--cc-edge/);
  assert.match(c, /\.s10k\.ccw \.ccbody\{grid-template-columns:minmax\(0,1fr\) 288px\}/);
  // The transcript's column and its foot stay on the reading measure.
  assert.match(c, /\.s10k \.cccol\{[^}]*max-width:var\(--u-read\);[^}]*margin-inline:auto\}/);
  assert.match(c, /\.s10k \.ccfoot\{[^}]*padding:8px max\(var\(--u-gutter\),calc\(\(100% - var\(--u-read\)\) \/ 2\)\);/);
  // The phone's bar as it was, and Back's pull towards the name undone there.
  assert.match(c, /html\[data-u-at="phone"\] \.s10k \.ccbar,\.phn \.s10k \.ccbar\{padding:calc\(4px \+ var\(--u-safe-t, 0px\)\) 0 4px;min-height:calc\(var\(--u-bar\) \+ var\(--u-safe-t, 0px\)\)\}/);
  assert.match(c, /html\[data-u-at="phone"\] \.s10k \.ccbar>\.ccback,\.phn \.s10k \.ccbar>\.ccback\{margin-inline-start:0;margin-inline-end:0;/);
  const u = code(source("design/unified.css"));
  assert.match(u, /html\[data-u-at="desk"\] \.u-bar \{\s*padding-inline: var\(--u-gutter\);\s*\}/);
  assert.doesNotMatch(u, /:is\(\.us-page, \.pjp\) > \.u-bar/);
  const s = code(source("shell/sync.css"));
  assert.match(s, /\.app\.r27 \.main\.s10k>\.sy-off\.sy-off\{margin-top:0;padding-inline:var\(--u-gutter,16px\)\}/);
  assert.match(s, /html\[data-u-at="desk"\] \.u-page>\.sy-off\{padding-inline:var\(--u-gutter,16px\)\}/);
  assert.doesNotMatch(s, /--cc-nav|--cc-edge/);
});

/**
 * A conversation's bar against its pane (`.s10k`, the screen's own box), measured from inside the pane's border (its
 * 1px rule on the start side is the frame's, not the bar's). The name, or the field renaming it.
 */
const CHAT_GEO = `(() => {
  const R = (e) => e.getBoundingClientRect();
  const r = (n) => Math.round(n * 10) / 10;
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const pane = document.querySelector('.s10k');
  const bar = pane?.querySelector('.ccbar');
  const t = bar?.querySelector('#cc-t') ?? bar?.querySelector('.ccrn');
  if (!t) return null;
  const back = bar.querySelector(':scope > .ccback');
  const icon = bar.querySelector(':scope > .ccg');
  const after = [...bar.children].slice([...bar.children].indexOf(back) + 1).find(shown);
  const tools = [...bar.querySelectorAll('.cctools > *')].filter(shown);
  const P = R(pane), B = R(bar), T = R(t);
  const L = P.left + pane.clientLeft, E = L + pane.clientWidth;
  const trx = pane.querySelector('.trx'), col = trx?.querySelector('.cccol');
  let colSides = null;
  if (shown(col)) {
    const b = R(trx), c = R(col), cs = getComputedStyle(trx);
    const l = b.left + parseFloat(cs.paddingLeft), rt = b.left + trx.clientWidth - parseFloat(cs.paddingRight);
    colSides = [r(c.left - l), r(rt - c.right), r(c.width)];
  }
  const off = pane.querySelector(':scope > .sy-off');
  const offW = off?.querySelector('.sy-offw'), offB = off?.querySelector('.sy-offb');
  return {
    at: document.documentElement.dataset.uAt ?? null,
    coarse: matchMedia('(pointer: coarse)').matches,
    ccw: pane.classList.contains('ccw'),
    title: t.id === 'cc-t' ? t.textContent.trim() : t.querySelector('input')?.value ?? '',
    renaming: t.classList.contains('ccrn'),
    border: pane.clientLeft,
    titleL: r(T.left - L),
    back: shown(back) ? { l: r(R(back).left - L), w: r(R(back).width), h: r(R(back).height), gap: shown(after) ? r(R(after).left - R(back).right) : null, next: after?.getAttribute("class") ?? null } : null,
    icon: shown(icon) ? { l: r(R(icon).left - L), toName: r(T.left - R(icon).right) } : null,
    toolsEnd: tools.length ? r(E - Math.max(...tools.map((e) => R(e).right))) : null,
    barPad: [getComputedStyle(bar).paddingLeft, getComputedStyle(bar).paddingRight, getComputedStyle(bar).paddingTop],
    colSides,
    offPad: shown(off) ? [getComputedStyle(off).paddingLeft, getComputedStyle(off).paddingRight] : null,
    offLive: shown(off) ? { l: r(R(off).left - L), r: r(E - R(off).right), top: r(R(off).top - B.bottom), words: shown(offW) ? r(R(offW).left - L) : null, btnEnd: shown(offB) ? r(E - R(offB).right) : null } : null,
    overflowX: document.scrollingElement.scrollWidth > innerWidth + 1 || pane.scrollWidth > pane.clientWidth + 1 || bar.scrollWidth > bar.clientWidth + 1,
  };
})()`;

/** The shown kit page's bar against its pane (the page's own box). */
const PAGE_GEO = `(() => {
  const R = (e) => e.getBoundingClientRect();
  const r = (n) => Math.round(n * 10) / 10;
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const pages = [...document.querySelectorAll('.main .u-page')].filter(shown);
  const page = pages[pages.length - 1];
  if (!page) return null;
  const bar = page.querySelector(':scope > .u-bar');
  const t = bar?.querySelector('.u-bar-t');
  if (!t) return null;
  const back = bar.querySelector(':scope > .u-bar-back');
  const tools = [...bar.querySelectorAll('.u-bar-tools > *')].filter(shown);
  const body = page.querySelector(':scope > .u-body');
  const col = body?.querySelector(':scope > .u-col');
  const off = page.querySelector(':scope > .sy-off');
  const offW = off?.querySelector('.sy-offw'), offB = off?.querySelector('.sy-offb');
  const P = R(page), B = R(bar), T = R(t);
  let colSides = null;
  if (shown(col) && body) {
    const b = R(body), c = R(col);
    colSides = [r(c.left - b.left), r(b.left + body.clientWidth - c.right), r(c.width)];
  }
  const range = document.createRange();
  range.selectNodeContents(t);
  const ink = range.getBoundingClientRect();
  return {
    at: document.documentElement.dataset.uAt ?? null,
    coarse: matchMedia('(pointer: coarse)').matches,
    layout: page.dataset.layout,
    cls: page.className,
    title: t.textContent.trim(),
    titleL: r(T.left - P.left),
    back: shown(back) ? { l: r(R(back).left - P.left), w: r(R(back).width), h: r(R(back).height), gap: r(T.left - R(back).right) } : null,
    toolsEnd: tools.length ? r(P.right - Math.max(...tools.map((e) => R(e).right))) : null,
    inkMidToBar: r(ink.left + ink.width / 2 - (B.left + B.width / 2)),
    clipped: t.scrollWidth > t.clientWidth + 1,
    barPad: [getComputedStyle(bar).paddingLeft, getComputedStyle(bar).paddingRight, getComputedStyle(bar).paddingTop],
    measure: getComputedStyle(page).getPropertyValue('--u-measure').trim(),
    colSides,
    offPad: shown(off) ? [getComputedStyle(off).paddingLeft, getComputedStyle(off).paddingRight] : null,
    offLive: shown(off) ? { l: r(R(off).left - P.left), r: r(P.right - R(off).right), top: r(R(off).top - B.bottom), words: shown(offW) ? r(R(offW).left - P.left) : null, btnEnd: shown(offB) ? r(P.right - R(offB).right) : null } : null,
    overflowX: document.scrollingElement.scrollWidth > innerWidth + 1 || page.scrollWidth > page.clientWidth + 1 || bar.scrollWidth > bar.clientWidth + 1,
  };
})()`;
const PAGE_TITLE = `(() => { const s = [...document.querySelectorAll('.main .u-page > .u-bar .u-bar-t')].filter((e) => e.getClientRects().length); return s.length ? s[s.length - 1].textContent.trim() : ''; })()`;
const press = (sel, words) => `(() => { const b = [...document.querySelectorAll(${J(sel)})].find((x) => x.getClientRects().length && (x.textContent.trim() === ${J(words)} || x.getAttribute('aria-label') === ${J(words)})); b?.click(); return !!b; })()`;

const VIEWS = [
  { view: "desktop-wide", w: 1728, h: 1080, finger: false, beside: true },
  { view: "desktop", w: 1440, h: 900, finger: false, beside: true },
  { view: "ipad-pro-land", w: 1366, h: 1024, finger: true, beside: true },
  { view: "ipad-port", w: 834, h: 1194, finger: true, beside: false },
  { view: "phone", w: 390, h: 844, finger: true, beside: false },
];

const near = (a, b, tol = 1) => a !== null && a !== undefined && Math.abs(a - b) <= tol;

/** The desktop frame's checks of a bar: root (the name on the 16 edge) or pushed (Back at 8, its box, its gap). */
function deskBar(bad, at, g, kind, finger) {
  if (g.at !== "desk") bad.push(`${at} not the desktop frame: ${g.at}`);
  if (g.overflowX) bad.push(`${at} runs sideways`);
  if (kind === "root") {
    if (g.back) bad.push(`${at} a Back on a root page: ${J(g.back)}`);
    if (!near(g.titleL, 16)) bad.push(`${at} the name ${g.titleL} from the pane's edge, not 16`);
  } else if (!g.back) bad.push(`${at} no Back on a pushed page`);
  else {
    const box = finger ? 44 : 32;
    const gap = finger ? 0 : 4;
    if (!near(g.back.l, 8)) bad.push(`${at} Back ${g.back.l} from the pane's edge, not 8`);
    if (!near(g.back.w, box) || !near(g.back.h, box)) bad.push(`${at} Back's box ${g.back.w}x${g.back.h}, not ${box}`);
    if (!near(g.back.gap, gap)) bad.push(`${at} Back to the name ${g.back.gap}, not ${gap}`);
  }
  if (g.barPad[1] !== "16px") bad.push(`${at} the bar's end ${g.barPad[1]}, not 16px`);
  if (g.toolsEnd !== null && !near(g.toolsEnd, 16)) bad.push(`${at} the tools end ${g.toolsEnd} from the pane's end, not 16`);
  if (g.offPad && g.offPad.join(" ") !== "16px 16px") bad.push(`${at} the offline strip's edges: ${g.offPad}`);
  if (g.colSides) {
    const [l, rt, cw] = g.colSides;
    if (!near(l, rt)) bad.push(`${at} the column off centre: ${l} | ${rt}`);
    const max = /px$/.test(g.measure ?? "") ? parseFloat(g.measure) + 32 : 760;
    if (cw > max + 1) bad.push(`${at} the column wider than its measure: ${cw} > ${max}`);
  }
}

/** The phone's own bar: a root screen's name on the 16 edge, a pushed one's Back on the edge, the safe area kept. */
function phoneBar(bad, at, g) {
  if (g.at !== "phone") bad.push(`${at} not the phone's frame: ${g.at}`);
  if (g.overflowX) bad.push(`${at} runs sideways`);
  if (g.back) {
    if (!near(g.back.l, 0) || g.back.w < 44 || g.back.h < 44) bad.push(`${at} Back off the edge or small: ${J(g.back)}`);
  } else if (!near(g.titleL, 16)) bad.push(`${at} the name off the 16 edge: ${g.titleL}`);
  if (parseFloat(g.barPad[2]) < 4) bad.push(`${at} the bar's top lost its safe area: ${g.barPad[2]}`);
}

/**
 * The offline strip, put up by hand (M2) under the bar `geo` measures: the pane's width, right under the bar, its words
 * on the 16 edge, Try again ending 16 from the pane's end; taken down again after.
 */
async function offlineStrip(app, bad, at, geo, key, keep) {
  await app.run(`window.__pill.showSync(${J({ phase: "offline", initial: false })}).then(() => true)`);
  const o = await app.until(`(() => { const g = ${geo}; return g?.offLive ? g : null; })()`, 5_000).catch(() => null);
  if (!o) bad.push(`${at} offline: no strip drawn under the bar`);
  else {
    await keep(at, key, o);
    const v = o.offLive;
    if (o.offPad.join(" ") !== "16px 16px") bad.push(`${at} offline: the strip's padding ${o.offPad}, not 16px 16px`);
    if (!near(v.l, 0) || !near(v.r, 0)) bad.push(`${at} offline: the strip not the pane's width: ${J(v)}`);
    if (!near(v.top, 0)) bad.push(`${at} offline: the strip not right under the bar: ${J(v)}`);
    if (v.words === null || !near(v.words, 16)) bad.push(`${at} offline: the words ${v.words} from the pane's edge, not 16`);
    if (v.btnEnd === null || !near(v.btnEnd, 16)) bad.push(`${at} offline: Try again ${v.btnEnd} from the pane's end, not 16`);
    if (o.overflowX) bad.push(`${at} offline: runs sideways`);
  }
  await app.run(`window.__pill.showSync(null).then(() => true)`);
  await app.until(`(() => { const g = ${geo}; return !!g && !g.offLive; })()`, 5_000).catch(() => bad.push(`${at} offline: the strip stayed up`));
}

/**
 * A conversation's bar on the desktop frame, opened with a screen behind it and the sidebar beside it: its Back is the
 * sidebar's (`.sh-back`, #38479), so deskBar's root checks, the name (or a group's icon) on the gutter, and the
 * transcript's column.
 */
function deskChat(bad, at, g, finger, beside) {
  if (g.ccw !== beside) bad.push(`${at} the contact column ${g.ccw ? "beside" : "not beside"} the transcript, expected ${beside ? "beside" : "not"}`);
  deskBar(bad, at, { ...g, offPad: null, measure: "760px", colSides: null, titleL: g.icon ? g.icon.l : g.titleL }, "root", finger);
  if (g.barPad[0] !== "16px") bad.push(`${at} the bar's start ${g.barPad[0]}, not 16px`);
  if (g.colSides) {
    const [l, rt, cw] = g.colSides;
    if (!near(l, rt)) bad.push(`${at} the transcript's column off centre: ${l} | ${rt}`);
    if (cw > 761) bad.push(`${at} the transcript's column wider than 760: ${cw}`);
  }
}

for (const { view, w, h, finger, beside } of VIEWS) {
  const phone = view === "phone";
  test(`${view} (${w}x${h}, ${finger ? "a finger" : "a mouse"}), Ink and Paper: a conversation, Routines, Channel setup and Usage ${phone ? "on the phone's bar as it was" : "flush to the pane's edges"}`, { timeout: 600_000 }, async (t) => {
    const app = await openApp({ width: w, height: h, plugins: true, hover: !finger, signal: t.signal });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
      const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
      assert.ok(noor, "the demo's contact Noor");
      // A group on iMessage, at its own id (M3): its bar draws the group's icon between Back and the name.
      cmd(app.hub, "contact.add", { name: "Weekend crew", addresses: [{ channel: "iMessage", address: "group:weekend", kind: "group_id" }] });
      const crew = rows(app.hub, "contact").find((c) => c.name === "Weekend crew");
      assert.ok(crew, "the group Weekend crew");
      const project = app.world.projects[0];
      const bad = [];
      const keep = async (at, key, g) => {
        geometry[key] = g;
        if (SHOTS) await app.shot(join(SHOTS, `${key}.png`));
      };
      for (const mode of ["ink", "paper"]) {
        const look = mode === "ink" ? "dark" : "light";
        const at = (name) => `[${view} ${look} ${name}]`;
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(200);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.documentElement.dataset.uAt`, 30_000);
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), finger, `${view}: the pointer`);

        // A conversation: Noor's, on iMessage.
        await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(noor.id)} } })`);
        await app.until(`document.querySelector('.s10k .ccbar #cc-t')?.textContent === 'Noor'`, 20_000).catch((e) => assert.fail(`${at("chat")} not drawn: ${e.message}`));
        await wait(700);
        const chat = await app.run(CHAT_GEO);
        assert.ok(chat, `${at("chat")} no bar`);
        await keep(at("chat"), `${view}-${look}-chat`, chat);
        if (phone) phoneBar(bad, at("chat"), chat);
        else {
          deskChat(bad, at("chat"), chat, finger, beside);
          // Inside the pane's own rule (M1): the name on 16 exactly, not 16 plus the border.
          if (!near(chat.titleL, 16, 0.5)) bad.push(`${at("chat")} the name ${chat.titleL} from inside the pane's rule (border ${chat.border}), not 16`);
          await offlineStrip(app, bad, at("chat-offline"), CHAT_GEO, `${view}-${look}-chat-offline`, keep);
        }

        // A group's conversation (M3): the group's icon on the gutter (its Back the sidebar's, #38479), its name 8px after
        // the icon; renamed in place, the field takes the name's place and nothing before it moves.
        if (!phone) {
          await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(crew.id)} } })`);
          await app.until(`document.querySelector('.s10k .ccbar #cc-t')?.textContent === 'Weekend crew'`, 20_000).catch((e) => assert.fail(`${at("group")} not drawn: ${e.message}`));
          await wait(500);
          const grp = await app.run(CHAT_GEO);
          assert.ok(grp, `${at("group")} no bar`);
          await keep(at("group"), `${view}-${look}-group`, grp);
          deskChat(bad, at("group"), grp, finger, beside);
          if (!grp.icon) bad.push(`${at("group")} no group icon`);
          else if (!near(grp.icon.toName, 8)) bad.push(`${at("group")} the icon to the name ${grp.icon.toName}, not 8`);
          assert.ok(await app.run(press(".s10k .ccbar .cctools button", "Rename")), `${at("group-rename")} no Rename`);
          await app.until(`document.activeElement?.matches('.s10k .ccbar .ccrn input')`, 5_000);
          await wait(300);
          const rn = await app.run(CHAT_GEO);
          assert.ok(rn?.renaming, `${at("group-rename")} no field in the name's place`);
          await keep(at("group-rename"), `${view}-${look}-group-rename`, rn);
          deskChat(bad, at("group-rename"), { ...rn, colSides: null }, finger, beside);
          if (!near(rn.icon?.l, grp.icon?.l, 0.5) || !near(rn.titleL, grp.titleL, 0.5))
            bad.push(`${at("group-rename")} the bar moved while it renames: ${J({ icon: [grp.icon?.l, rn.icon?.l], name: [grp.titleL, rn.titleL] })}`);
          await app.run(`document.querySelector('.s10k .ccbar .ccrn input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await app.until(`document.querySelector('.s10k .ccbar #cc-t')?.textContent === 'Weekend crew'`, 5_000);
        }

        // Routines: the list (wide), a routine (reading; opened from the list with the sidebar beside it, its Back is the
        // sidebar's, #38479) and New routine (reading, its own Back on the desktop frame too: a step of the screen's own).
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs" } })`);
        await app.until(`!!document.querySelector('.main.rt-host .rt-listpg') && !!document.querySelector('.main .rl :is(.rt-row, a, button)')`, 20_000).catch((e) => assert.fail(`${at("routines")} not drawn: ${e.message}`));
        await wait(500);
        const list = await app.run(PAGE_GEO);
        assert.ok(list, `${at("routines")} no bar`);
        await keep(at("routines"), `${view}-${look}-routines`, list);
        if (phone) phoneBar(bad, at("routines"), list);
        else deskBar(bad, at("routines"), list, "root", finger);

        assert.ok(await app.run(`(() => { const b = document.querySelector('.main .rl :is(.rt-row, a, button)'); b?.click(); return !!b; })()`), `${at("routine")} no routine to open`);
        await app.until(`!!document.querySelector('.main.rt-host .rt-pg')`, 10_000);
        await wait(500);
        const one = await app.run(PAGE_GEO);
        assert.ok(one, `${at("routine")} no bar`);
        await keep(at("routine"), `${view}-${look}-routine`, one);
        if (phone) phoneBar(bad, at("routine"), one);
        else {
          deskBar(bad, at("routine"), one, "root", finger);
          await offlineStrip(app, bad, at("routine-offline"), PAGE_GEO, `${view}-${look}-routine-offline`, keep);
        }

        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs" } })`);
        await app.until(`!!document.querySelector('.main.rt-host .rt-listpg')`, 10_000);
        assert.ok(await app.run(press(".main button", "New routine")), `${at("new-routine")} no New routine button`);
        await app.until(`!!document.querySelector('.main.rt-host .rt-formpg') && ${PAGE_TITLE} === 'New routine'`, 10_000);
        await wait(500);
        const form = await app.run(PAGE_GEO);
        assert.ok(form, `${at("new-routine")} no bar`);
        await keep(at("new-routine"), `${view}-${look}-new-routine`, form);
        if (phone) phoneBar(bad, at("new-routine"), form);
        else deskBar(bad, at("new-routine"), form, "pushed", finger);

        // Channel setup: "Add a channel" (reading), Cancel at the bar's end on the desktop frame.
        await app.run(`(location.hash = '#/assistant/lines/add', true)`);
        await app.until(`!!document.querySelector('.uw-page > .u-bar .u-bar-t') && document.querySelectorAll('.uw .uw-rows .u-row').length >= 3`, 30_000).catch((e) => assert.fail(`${at("channel-setup")} not drawn: ${e.message}`));
        await wait(500);
        const setup = await app.run(PAGE_GEO);
        assert.ok(setup, `${at("channel-setup")} no bar`);
        await keep(at("channel-setup"), `${view}-${look}-channel-setup`, setup);
        if (phone) phoneBar(bad, at("channel-setup"), setup);
        else {
          deskBar(bad, at("channel-setup"), setup, "root", finger);
          if (setup.layout !== "reading") bad.push(`${at("channel-setup")} not a reading page: ${setup.layout}`);
          if (setup.toolsEnd === null) bad.push(`${at("channel-setup")} no Cancel at the bar's end`);
        }

        // Usage (wide): its name on the 16 edge at every width, the widest monitor's among them.
        await app.run(`__pill.go({ project: null, screen: { kind: "usage" } })`);
        await app.until(`!!document.querySelector('.app.r27 > .main.uu-host > .u-page > .u-bar .u-bar-t')`, 20_000).catch((e) => assert.fail(`${at("usage")} not drawn: ${e.message}`));
        await wait(500);
        const usage = await app.run(PAGE_GEO);
        assert.ok(usage, `${at("usage")} no bar`);
        await keep(at("usage"), `${view}-${look}-usage`, usage);
        if (phone) phoneBar(bad, at("usage"), usage);
        else {
          deskBar(bad, at("usage"), usage, "root", finger);
          await offlineStrip(app, bad, at("usage-offline"), PAGE_GEO, `${view}-${look}-usage-offline`, keep);
        }

        // One edge for every name with no Back before it on the desktop frame, whatever its measure: the root pages', and
        // a conversation's and a routine's beside the sidebar's Back (#38479).
        if (!phone) {
          const names = [list.titleL, setup.titleL, usage.titleL, chat.titleL, one.titleL];
          const spread = (xs) => (xs.some((x) => typeof x !== "number") ? Infinity : Math.max(...xs) - Math.min(...xs));
          if (spread(names) > 1) bad.push(`[${view} ${look}] the name jumps between pages with no Back of their own: ${J(names)}`);
        }
      }
      assert.deepEqual(bad, [], bad.join("\n"));
    } finally {
      await app.close();
      if (SHOTS) writeFileSync(join(SHOTS, "geometry.json"), J(geometry, null, 1));
    }
  });
}
