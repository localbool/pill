// An ask read in full once gave the wide frame the class `rd` (`.app.r27.rd`, App.tsx), and board 9c's open rule
// (`.rd{display:grid;gap:8px;padding:0 8px 12px}`, board9c.css, in its `@scope (.bd)`) matched the frame too: 8px between
// the frame's rows lifted the sidebar's foot (`.sft`) 8px off the window's foot, and 8px between its columns put a
// phantom gutter between the sidebar and the pane on a desktop. That view is gone: Read it all opens the ask's own
// screen in the pane. app.css still gives the frame `gap:0` one class above the scope; a rule's own `.rd` keeps its 8px.
//
// 1. The styles, read as source: the frame's `gap:0` stands before the tablet's `column-gap:20px`, 9c's `.rd` is
//    untouched, and no frame selector names `rd`.
// 2. In a real browser against a real hub, Ink and Paper, an ask read in full from its card in a thread: on the desktop
//    (1440x900), the sidebar open and folded; on an iPad upright (834x1194) and on its side (1194x834), a finger, in a
//    browser's tab and as the app draws it (the status bar's 24px, the home indicator's 20px); on a phone (390x844):
//    - the frame's rows and columns, its gaps and the sidebar's foot are those of the thread it was opened from;
//    - the frame never carries `rd`, no pane stands beside the ask and no sheet over it;
//    - 9c's `.rd` itself, mounted in the frame's scope, is still a grid with its 8px.
//
// CHROME=… node --test test/reading-frame-gap.test.mjs
//   READING_GAP_SHOTS=<folder> also keeps a picture of the ask on each device, Ink (dark) and Paper (light), with what
//   each measured in `notes.json`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A stylesheet with its comments out, so a rule is matched only where it is in force. */
const css = (path) => readFileSync(resolve(SRC, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// ------------------------------------------------------------------ 1. the styles

test("app.css: the frame takes no gap of its own, ahead of the tablet's column gap; 9c's .rd is left as it is", () => {
  const app = css("design/app.css");
  const frame = app.indexOf(".bd .app.r27{grid-template-rows:auto minmax(0,1fr) auto;gap:0}");
  assert.ok(frame >= 0, "the frame's rows and gap:0, one class above 9c's scoped .rd");
  const tablet = app.search(/@media \(max-width:1199px\) and \(min-width:768px\)\{\s*\.bd \.app\.r27\{column-gap:20px\}/);
  assert.ok(tablet > frame, "the tablet's column-gap:20px comes after, so it still wins there");
  assert.ok(css("design/board9c.css").includes(".rd{display:grid;gap:8px;padding:0 8px 12px}"), "9c's open rule keeps its gap");
});

test("no frame selector names .rd, so 9a/9c's .rd rules never reach the frame", () => {
  for (const path of ["design/app.css", "design/sidebar-ux.css", "design/split-pane.css"]) {
    const sheet = css(path);
    assert.doesNotMatch(sheet, /\.app\.r27(\.[\w-]+)*\.rd(?![\w-])/, `${path}: no .app.r27.rd selector`);
    assert.doesNotMatch(sheet, /\.sb-off\.rd(?![\w-])/, `${path}: no .sb-off.rd selector`);
  }
});

// ------------------------------------------------------------------ 2. in a real browser

const SHOTS = process.env.READING_GAP_SHOTS ? resolve(process.env.READING_GAP_SHOTS) : "";
const DSF = 2;
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const IPAD = { top: 24, bottom: 20 };
const TABLETS = [
  { name: "portrait", width: 834, height: 1194 },
  { name: "landscape", width: 1194, height: 834 },
];
/** An ask long enough to scroll on its own screen. */
const READ_TITLE = "Book the photographer for the launch";
const READ_LONG = Array.from({ length: 60 }, (_, i) => `- Studio ${i + 1}: free on Saturday, held until Thursday.`).join("\n");

/** In the page: the frame's gaps and tracks, and the boxes of its sidebar, its foot and the pane. */
const FRAME = `(() => {
  const shown = (e) => { if (!e) return false; const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const box = (e) => { if (!shown(e)) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
  const f = document.querySelector('.app.r27');
  const s = getComputedStyle(f);
  const sft = document.querySelector('.app.r27 > .sft');
  const ctl = shown(sft) ? [...sft.querySelectorAll('button, a, [role=button]')].filter(shown).map((x) => x.getBoundingClientRect().bottom) : [];
  return {
    cls: [...f.classList].join(' '), rowGap: s.rowGap, columnGap: s.columnGap, cols: s.gridTemplateColumns, padL: parseFloat(s.paddingLeft),
    frame: box(f), sft: box(sft), sftCtl: ctl.length ? Math.max(...ctl) : null,
    col: box(document.querySelector('.app.r27 > .col')),
    pane: box([...document.querySelectorAll('.app.r27 > .th, .app.r27 > .main')].find(shown)),
    ask: document.querySelector('.app.r27 > .main.akv')?.dataset.ask ?? null,
    over: document.querySelectorAll('.rpg, .sheet, .scrim').length,
    vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth,
  };
})()`;

/** 9c's `.rd` itself, mounted inside the frame's scope (a pane outside its stops, else the sidebar) and taken out. */
const RULE_RD = `(() => {
  const main = document.querySelector('.app.r27 > .main');
  const host = main && !main.closest('.th, .s10h, .s10e, .s10g') && !main.matches('.s10h, .s10e, .s10g') ? main : document.querySelector('.app.r27 > .col');
  const d = document.createElement('div');
  d.className = 'rd';
  d.innerHTML = '<span>Where</span><span>Limits</span>';
  host.append(d);
  const s = getComputedStyle(d);
  const r = { host: host.className, display: s.display, rowGap: s.rowGap, columnGap: s.columnGap };
  d.remove();
  return r;
})()`;

const ENV_ALL = `(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;padding:env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px)'; document.body.append(d); const s = getComputedStyle(d); const v = [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(parseFloat); d.remove(); return v; })()`;
/** The device reports these insets, so env() itself is read; where this Chrome cannot, `--u-safe-*` stand in. */
async function insets(app, safe) {
  const t = safe?.top ?? 0, b = safe?.bottom ?? 0;
  const sim = (text) => app.run(`(() => { let s = document.getElementById('safe-sim'); if (!s) { s = document.createElement('style'); s.id = 'safe-sim'; document.head.append(s); } s.textContent = ${J(text)}; return true; })()`);
  await sim("");
  const sent = await app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: t, topMax: t, left: 0, leftMax: 0, right: 0, rightMax: 0, bottom: b, bottomMax: b } }).then(() => true, () => false);
  if (sent && (await app.run(ENV_ALL)).every((x, i) => Math.abs(x - [t, 0, b, 0][i]) <= 0.5)) return "env";
  await sim(t || b ? `:root{--u-safe-t:${t}px;--u-safe-r:0px;--u-safe-b:${b}px;--u-safe-l:0px}` : "");
  return "stood-in";
}

const near = (a, b, what, m) => assert.ok(a !== null && b !== null && Math.abs(a - b) <= 1, `${what}: ${a} vs ${b} (${J(m)})`);

test("an ask read in full, Ink and Paper: the frame stays the thread's own on the desktop, an iPad and a phone; a rule's .rd keeps its 8px", { skip: !process.env.CHROME && "CHROME is not set", timeout: 900_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const notes = {};
  const app = await openApp({ width: 1440, height: 900, scale: DSF, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
    const settle = () => sleep(350);
    // Its link makes it large (AskCard `large()`), so its card offers Read it all.
    const ask = { thread, title: READ_TITLE, context: READ_LONG, attachments: [{ kind: "link", at: "https://example.com/studio", title: "The studio's page" }], parts: [{ kind: "approve", action: "Book the photographer", does: "Books her for Saturday.", where: "The studio", undo: "Cancel by Thursday." }] };
    let raised;
    try {
      raised = JSON.parse(execFileSync(HUB, ["cmd", "ask.raise", J(ask), "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
    } catch (e) {
      raised = { ok: false, said: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 600) };
    }
    assert.ok(raised.ok !== false, `the ask is raised: ${J(raised).slice(0, 400)}`);
    const card = `[...document.querySelectorAll('article.ask')].find((a) => a.querySelector('h3 span')?.textContent === ${J(READ_TITLE)})`;
    const load = async (mode, media, folded = false) => {
      await app.run(`(${folded ? "localStorage.setItem('pill.sidebar.collapsed.v1', '1')" : "localStorage.removeItem('pill.sidebar.collapsed.v1')"}, true)`);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: media });
    };
    /** The thread, then its ask read in full: the frame held to the thread's. */
    const pair = async (tag, columnGap, shot = false) => {
      await go({ project, screen: { kind: "thread", id: thread } });
      await app.until(`!!document.querySelector('.app.r27 > .th > .thh')`, 15_000);
      await settle();
      const base = await app.run(FRAME);
      await app.until(`(() => { const c = ${card}; if (c) c.scrollIntoView({ block: 'center' }); return !!c?.querySelector('.rdl .lk'); })()`, 20_000);
      await app.run(`(${card}.querySelector('.rdl .lk').click(), true)`);
      await app.until(`!!document.querySelector('.app.r27 > .main.akv .akb')`, 15_000);
      await settle();
      const m = await app.run(FRAME);
      notes[`${tag}-thread`] = base;
      notes[`${tag}-ask`] = m;
      if (shot && SHOTS) await app.shot(join(SHOTS, `ask-${tag}.png`));
      assert.ok(m.ask, `${tag}: the ask's own screen (${J(m)})`);
      assert.equal(m.over, 0, `${tag}: no pane beside it, no sheet over it (${J(m)})`);
      assert.doesNotMatch(m.cls, /\b(rd|rp-open)\b/, `${tag}: the frame takes no class for it (${J(m)})`);
      assert.equal(m.rowGap, "0px", `${tag}: no gap between the frame's rows (${J(m)})`);
      assert.equal(m.columnGap, columnGap, `${tag}: the gap between the frame's columns (${J(m)})`);
      assert.equal(m.cols, base.cols, `${tag}: the frame's columns are the thread's (${J({ base, m })})`);
      assert.ok(m.scrollW <= m.vw, `${tag}: nothing runs past the window's side (${J(m)})`);
      return { base, m };
    };
    const footHolds = ({ base, m }, tag) => {
      assert.ok(m.sft && base.sft, `${tag}: the sidebar's foot is drawn (${J({ base, m })})`);
      near(m.sft.bottom, m.frame.bottom, `${tag}: the sidebar's foot ends on the frame's foot`, m);
      near(m.frame.bottom - m.sftCtl, base.frame.bottom - base.sftCtl, `${tag}: its controls as far from the foot as on the thread`, { base, m });
      near(m.pane.left - m.col.right, base.pane.left - base.col.right, `${tag}: the sidebar to the pane as on the thread`, { base, m });
    };

    // ---- the desktop, the sidebar open and folded
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: DSF, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    for (const [mode, theme] of MODES) {
      await load(mode, []);
      await insets(app, null);
      footHolds(await pair(`desktop-${theme}`, "0px", true), `desktop-${theme}`);
      await load(mode, [], true);
      const f = await pair(`desktop-folded-${theme}`, "0px");
      assert.match(f.m.cls, /\bsb-off\b/, `the sidebar is folded (${J(f.m)})`);
      await load(mode, [], false);
    }

    // ---- 9c's .rd itself, inside the frame's scope (the Rules wiki page in the pane)
    await go({ project, screen: { kind: "wiki", slug: "rules" } });
    await app.until(`!!document.querySelector('.app.r27 > .main.wk')`, 15_000);
    await settle();
    const rule = await app.run(RULE_RD);
    notes.rule = rule;
    assert.deepEqual([rule.display, rule.rowGap, rule.columnGap], ["grid", "8px", "8px"], `a rule's .rd is still a grid with its 8px (${J(rule)})`);

    // ---- an iPad upright and on its side, a finger, in a tab and as the app draws it
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const size of TABLETS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: DSF, mobile: false });
      for (const [mode, theme] of MODES) {
        await load(mode, FINGER);
        assert.equal(await app.run(`matchMedia('(any-pointer: coarse)').matches`), true, `tablet ${size.name}: a finger`);
        for (const [via, safe] of [["tab", null], ["app", IPAD]]) {
          const tag = `tablet-${size.name}-${theme}-${via}`;
          notes[`${tag}-via`] = await insets(app, safe);
          footHolds(await pair(tag, "20px", via === "tab"), tag);
        }
        await insets(app, null);
      }
    }

    // ---- a phone, a finger
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: DSF, mobile: true });
    for (const [mode, theme] of MODES) {
      await load(mode, FINGER);
      await insets(app, null);
      const { m } = await pair(`phone-${theme}`, "0px", true);
      assert.match(m.cls, /\bphn\b/, `the phone's frame (${J(m)})`);
    }
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "notes.json"), J(notes, null, 2));
    await app.close();
  }
});
