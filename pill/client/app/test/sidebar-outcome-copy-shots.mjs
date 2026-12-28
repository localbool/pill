// Pictures of the sidebar's Outcomes and their Copy ID (waves/active #35870, itm_01MA9GC0TE3YZVCKREDKF1P5A3) for the
// UI Quality Gate's Layer 2 pack: with a mouse (desktop 1440x900) the copy is hidden at rest, shown on hover 4px
// before the rank (#1 in a list of two-digit ranks), and gone again once a row clicked open is left; keyboard focus on
// the rank (`.ogh:focus-visible`, no ring app-wide) with the copy it shows 4px before it, and the same hover right to left
// (`dir="rtl"`, #45697); an iPad with a Magic Keyboard's trackpad (1366x1024 and 834x1194, coarse with any-hover) the
// same on its 44px rows; by touch (an iPad held both ways, 1366x1024 and 834x1194, and a phone, 390x844) no row has
// one, and the Outcome's own page header copies. Each in Ink (dark) and Paper (light). What each picture measured is
// written to notes.json beside them; it exits 1 when a reading is wrong or nothing was taken.
//
//   CHROME=… node test/sidebar-outcome-copy-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = resolve(process.argv[2] ?? "sidebar-outcome-copy-shots");
mkdirSync(root, { recursive: true });

const LONG = "Ship the sidebar's outcome rows so a long title wraps onto a second line and never runs under the rank";
const VIEWS = [
  { view: "desktop", width: 1440, height: 900, finger: false },
  { view: "ipad-landscape", width: 1366, height: 1024, finger: true },
  { view: "ipad-trackpad", width: 1366, height: 1024, finger: false, trackpad: true },
  { view: "ipad-portrait", width: 834, height: 1194, finger: true },
  { view: "ipad-portrait-trackpad", width: 834, height: 1194, finger: false, trackpad: true },
  { view: "phone", width: 390, height: 844, finger: true },
];

/** Twelve more open outcomes (two-digit ranks), one that wraps, one put off for later, two settled. */
function seed(app) {
  const base = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
  const project = base.project;
  const mk = (title) => (cmd(app.hub, "outcome.create", { project, title }), rows(app.hub, "outcome").find((o) => o.title === title).id);
  for (const t of ["A settled outcome", "Another settled one"]) cmd(app.hub, "outcome.close", { outcome: mk(t) });
  mk(LONG);
  const have = rows(app.hub, "outcome").filter((o) => o.project === project && !o.parent && o.state === "open").length;
  for (let i = have + 1; i <= 14; i++) mk(`Outcome ${i}: a name of a real length`);
  cmd(app.hub, "outcome.park", { outcome: mk("Measure the cold start later"), wake: Date.now() + 7 * 24 * 3600_000 });
  return { project, outcome: base.id };
}

/**
 * Each drawn sidebar outcome row's copy: shown or not, its box, and how far it ends before its rank or "Later" in the
 * words' direction (right to left, how far its left stands past their right).
 */
const MEASURE = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left * 2) / 2, r: Math.round(r.right * 2) / 2, w: Math.round(r.width), h: Math.round(r.height) }; };
  const rtl = getComputedStyle(document.querySelector('.col ol.ord')).direction === 'rtl';
  const all = [...document.querySelectorAll('.col ol.ord > li.og.cpw, .col div.tfl li.cpw')].filter((li) => li.getBoundingClientRect().height > 0);
  return all.map((li) => {
    const c = li.querySelector(':scope > .cpr'), end = li.querySelector(':scope > .ogh, :scope > .og-tag');
    const cs = getComputedStyle(c), cb = box(c), eb = end ? box(end) : null;
    return {
      name: li.querySelector('.row .one').textContent.trim().slice(0, 24), rtl,
      shown: cs.display !== 'none' && cs.opacity !== '0', display: cs.display, copy: cb, end: eb,
      gap: eb && cs.display !== 'none' ? (rtl ? cb.l - eb.r : eb.l - cb.r) : null, h: Math.round(li.getBoundingClientRect().height),
    };
  });
})()`;
const HEAD = `(() => {
  const c = document.querySelector('.main .mh > .cpi, .main .pgh > .cpi'); if (!c) return null;
  const b = c.getBoundingClientRect(), hit = getComputedStyle(c, '::before');
  return { visible: c.checkVisibility(), w: Math.max(parseFloat(hit.width) || 0, b.width), h: Math.max(parseFloat(hit.height) || 0, b.height), label: c.getAttribute('aria-label') };
})()`;

async function at(app, v, mode) {
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const media = (hover, pointer) => ["hover", "any-hover"].map((name) => ({ name, value: hover })).concat(["pointer", "any-pointer"].map((name) => ({ name, value: pointer })));
  // An iPad with a Magic Keyboard takes its pointers from Blink's settings at launch (TRACKPAD), not from emulation.
  if (!v.trackpad) await app.send("Emulation.setEmulatedMedia", { features: v.finger ? media("none", "coarse") : media("hover", "fine") });
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: v.width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
}
async function shot(app, name) {
  await app.run(`document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 400))).then(() => true)`);
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  const file = join(root, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}
/** The sidebar's Outcomes, every one drawn and Settled open; on a phone, its drawer. */
async function sidebar(app, s, phone) {
  await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "none" } })`);
  if (phone) {
    const BACK = `document.querySelector('.main .u-cr .u-cr-it[data-parent]>.u-cr-a')`;
    await app.until(`!!document.querySelector('.app.side .col ol.ord > li.og') || !!${BACK}`, 20_000);
    await app.run(`(document.querySelector('.app.side') || ${BACK}.click(), true)`);
    await app.until(`!!document.querySelector('.app.side') && !!document.querySelector('.col ol.ord > li.og')`, 15_000);
  }
  await app.until(`(() => { if (document.querySelector('.col ol.ord > li.og-later')) return true; document.querySelector('.col ol.ord > li.og-pg > .row[data-more-toggle=expand]')?.click(); return false; })()`, 15_000);
  await app.run(`(document.querySelector('.col div.tfl > h4.cl > .fh[aria-expanded=false]')?.click(), true)`);
  await app.until(`document.querySelectorAll('.col div.tfl li.cpw').length >= 2`, 10_000);
  await app.run(`(document.querySelector('.col ol.ord').scrollIntoView({ block: 'start' }), true)`);
}

/** An iPad with a Magic Keyboard's trackpad: a finger first (hover 1, coarse 2), a pointer that hovers besides (2, 2|4). */
const TRACKPAD = "--blink-settings=primaryHoverType=1,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=6";
const tagOf = (v) => `${v.width}x${v.height}${v.trackpad ? "-coarse-trackpad" : v.finger ? "-coarse" : "-fine"}`;
const taken = [];
const wrong = [];
const notes = [];
const note = (tag, reading, faults) => {
  notes.push({ shot: tag, faults, reading });
  for (const f of faults) wrong.push(`${tag}: ${f}`);
  console.log(`${faults.length ? "FAIL" : "ok"} ${tag}${faults.length ? `: ${faults.join("; ")}` : ""}`);
};

for (const v of VIEWS) {
  const app = await openApp(v.trackpad ? { width: v.width, height: v.height, chrome: [TRACKPAD] } : { width: v.width, height: v.height, hover: !v.finger });
  if (v.trackpad && !(await app.run(`matchMedia('(pointer: coarse) and (hover: none) and (any-hover: hover)').matches`))) wrong.push(`${v.view}: not an iPad with a trackpad`);
  try {
    const s = seed(app);
    for (const mode of ["ink", "paper"]) {
      const tag = (what) => `${v.view}-${tagOf(v)}-${mode === "ink" ? "dark" : "light"}-${what}`;
      await at(app, v, mode);
      await sidebar(app, s, v.view === "phone");
      let m = await app.run(MEASURE);
      if (v.finger) note(tag("sidebar"), m, m.filter((r) => r.shown || r.display !== "none").map((r) => `${r.name}: a row copy by touch`));
      else note(tag("sidebar-rest"), m, m.filter((r) => r.shown).map((r) => `${r.name}: shown at rest`));
      taken.push(await shot(app, tag(v.finger ? "sidebar" : "sidebar-rest")));
      if (!v.finger) {
        // #1 of two-digit ranks under the pointer: its copy 4px before the rank (3.5 to 6; no ring on a focused rank).
        const first = `document.querySelector('.col ol.ord > li.og.cpw')`;
        const b = await app.run(`(() => { const r = (${first}).querySelector('.row').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x, y: b.y });
        await app.until(`getComputedStyle((${first}).querySelector('.cpr')).opacity === '1'`, 5_000);
        m = await app.run(MEASURE);
        const h = m[0];
        note(tag("sidebar-hover-1"), h, [...(h.shown ? [] : ["not shown on hover"]), ...(h.gap >= 3.5 && h.gap <= 6 ? [] : [`gap ${h.gap}px`])]);
        taken.push(await shot(app, tag("sidebar-hover-1")));
        // Clicked open, the pointer gone: no copy left behind.
        await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: b.x, y: b.y, button: "left", clickCount: 1 });
        await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.x, y: b.y, button: "left", clickCount: 1 });
        await app.until(`location.hash.includes('/o/')`, 10_000);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: v.width - 40, y: v.height - 20 });
        await wait(300);
        m = await app.run(MEASURE);
        note(tag("sidebar-clicked-left"), m, m.filter((r) => r.shown).map((r) => `${r.name}: still shown`));
        taken.push(await shot(app, tag("sidebar-clicked-left")));
        if (v.view === "desktop") {
          // Keyboard focus on #1's rank (Shift+Tab from its row): no ring (no-focus-outline.css), its copy 4px before it.
          await app.run(`((${first}).querySelector(':scope > .row').focus(), true)`);
          const k = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 };
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
          await app.until(`document.activeElement === (${first}).querySelector(':scope > .ogh') && getComputedStyle((${first}).querySelector('.cpr')).opacity === '1'`, 5_000);
          const ring = await app.run(`(() => { const g = (${first}).querySelector(':scope > .ogh'), cs = getComputedStyle(g); return { visible: g.matches(':focus-visible'), style: cs.outlineStyle }; })()`);
          const f = { ...(await app.run(MEASURE))[0], ring };
          note(tag("sidebar-keyboard-focus"), f, [
            ...(ring.visible && ring.style === "none" ? [] : [`focus ${J(ring)}`]),
            ...(f.shown ? [] : ["copy not shown on keyboard focus"]),
            ...(f.gap >= 3.5 && f.gap <= 6 ? [] : [`copy ${f.gap}px from the rank`]),
          ]);
          taken.push(await shot(app, tag("sidebar-keyboard-focus")));
          await app.run(`(document.activeElement.blur(), true)`);
          // Right to left: the same hover, mirrored, the copy 4px before the rank in the words' direction.
          await app.run(`(document.documentElement.dir = 'rtl', true)`);
          await app.until(`getComputedStyle(document.querySelector('.col ol.ord')).direction === 'rtl'`, 5_000);
          await app.run(`((${first}).scrollIntoView({ block: 'center' }), true)`);
          const c = await app.run(`(() => { const r = (${first}).querySelector('.row').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y });
          await app.until(`getComputedStyle((${first}).querySelector('.cpr')).opacity === '1'`, 5_000);
          const r = (await app.run(MEASURE))[0];
          note(tag("sidebar-rtl-hover-1"), r, [
            ...(r.rtl ? [] : ["not right to left"]),
            ...(r.shown ? [] : ["not shown on hover"]),
            ...(r.gap >= 3.5 && r.gap <= 6 ? [] : [`gap ${r.gap}px`]),
            ...(r.end && r.copy.l > r.end.r ? [] : ["copy not on the rank's inline-start side"]),
          ]);
          taken.push(await shot(app, tag("sidebar-rtl-hover-1")));
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: v.width - 40, y: v.height - 20 });
          await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
        }
      }
      // The Outcome's own page: its header copies (a 44px target by touch).
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)} } })`);
      await app.until(`!!document.querySelector('.main .mh > .cpi, .main .pgh > .cpi')`, 15_000);
      await app.until(`!document.querySelector('.app.side')`, 5_000).catch(() => notes.push({ shot: tag("outcome-page"), note: "the phone's drawer stayed up" }));
      const head = await app.run(HEAD);
      note(tag("outcome-page"), head, [...(head?.visible ? [] : ["no header copy"]), ...(v.finger && !(head?.w >= 44 && head?.h >= 44) ? ["header copy under 44px"] : [])]);
      taken.push(await shot(app, tag("outcome-page")));
    }
  } catch (e) {
    wrong.push(`${v.view}: ${String(e.stack ?? e).slice(0, 400)}`);
    console.log(`missed ${v.view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, wrong, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${wrong.length} wrong`);
process.exit(taken.length && !wrong.length ? 0 : 1);
