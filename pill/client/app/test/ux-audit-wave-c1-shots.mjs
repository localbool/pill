// Pictures and measures for UI/UX Audit Wave C1 (waves/active #32920), for looking at by eye (UI Quality Gate L2) with
// what each shows checked as it is taken:
// - UX-12: Files' Go to file keycap (`Ctrl P`) gone wherever nothing hovers, shown with a mouse;
// - UX-28: the phone's projects row fading at an edge it can still scroll to; Settings' Integrations tabs the same;
//   the last row of a phone list (Home, Inbox, Settings) ending above the dock once scrolled to its foot;
// - UX-36: no pairing dot on Sign in (its CSS gone);
// - UX-43: the batch-settle toast's Close, Undo all, Details, Open and Restore, and Search's kinds, each a 44px press
//   under a finger (the toast's presses are its buttons' invisible ::after: found by hit-testing 22px out from centre);
// - m-1 (Review 2): an inline toast's Undo and Close 12px apart wherever nothing hovers, the fine pointer too (6px with
//   a mouse), so Close's 44px press never covers Undo's edge;
// - UX-45: a DeliverableCard's Open, 44px under a finger;
// - UX-46: a long thread title held to two lines, its full name in the tooltip.
// Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse, nothing hovers), Ink and Paper; and a
// 1440x900 desktop frame where nothing hovers yet the pointer is fine (a pen, a touch screen that says fine): its presses.
// Not a test: every check is listed in notes.txt (FAIL lines first), a step the build lacks noted as it stands.
// CHROME=… node test/ux-audit-wave-c1-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const out = resolve(process.argv[2] ?? "shots/ux-audit-wave-c1");
mkdirSync(join(out, "jpg"), { recursive: true });
const notes = [];
const checks = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const LONG = "quarterly_revenue_reconciliation_export_final_v7_reviewed_by_finance_and_legal_2026-12-19_with_appendix_tables.xlsx";

/** Box of an element, or null. */
const boxOf = (sel) => `(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; })()`;
/** The press of an element: its own box, grown by its ::after where that is hit (hit-tested 22px from its centre each way). */
const pressOf = (expr) => `(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const hit = (x, y) => { const t = document.elementFromPoint(x, y); return !!t && (t === e || e.contains(t)); }; const reach = (dx, dy) => { let n = 0; for (let d = 1; d <= 30; d++) { if (!hit(cx + dx * d, cy + dy * d)) break; n = d; } return n; }; return { w: Math.round(reach(-1, 0) + reach(1, 0) + 1), h: Math.round(reach(0, -1) + reach(0, 1) + 1), box: [Math.round(r.width), Math.round(r.height)] }; })()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["desktop-fine-nohover", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  // The fine pointer that does not hover: Blink told so at launch (hover none = 1, pointer fine = 4), as HOVER_FLAGS does.
  const FINE_NO_HOVER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=4,availablePointerTypes=4"];
  const app = await openApp({ width, height, realistic: true, hover: device === "desktop", chrome: device === "desktop-fine-nohover" ? FINE_NO_HOVER : [] });
  // Nothing hovers: the tablet and the phone (a finger), and the fine pointer with no hover (launched so, never emulated).
  const fineNoHover = device === "desktop-fine-nohover";
  const touch = device === "tablet" || device === "phone";
  const noHover = touch || fineNoHover;
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 240)}`);
    }
  };
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  try {
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const shot = async (scene, theme) => {
      await wait(500);
      await app.shot(join(out, `${device}-${theme}-${scene}.png`));
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 55 });
      writeFileSync(join(out, "jpg", `${device}-${theme}-${scene}.jpg`), Buffer.from(g.data, "base64"));
    };
    const go = async (screen, project = null) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
      await wait(900);
    };
    /** Scrolls every scroller holding `sel` to its foot; the last match's bottom against the dock's top. */
    const footClear = async (what, theme, sel) =>
      tryStep(`${what} foot`, async () => {
        const got = await app.run(
          `(() => { const all = [...document.querySelectorAll(${J(sel)})].filter((e) => e.getClientRects().length); if (!all.length) return null; const last = all[all.length - 1]; for (let p = last.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight) p.scrollTop = p.scrollHeight; } return true; })()`,
        );
        if (!got) return notes.push(`${device} ${theme}: ${what}: no rows (${sel})`);
        await wait(400);
        const m = await app.run(
          `(() => { const all = [...document.querySelectorAll(${J(sel)})].filter((e) => e.getClientRects().length); const last = all[all.length - 1]; const d = document.querySelector('.u-dock'); const r = last.getBoundingClientRect(); const dr = d && d.getClientRects().length ? d.getBoundingClientRect() : null; return { rows: all.length, last: Math.round(r.bottom), dockTop: dr ? Math.round(dr.top) : null, vh: innerHeight, text: last.textContent.trim().slice(0, 40) }; })()`,
        );
        check(`${theme}: ${what}: the last row ends above the dock`, m.dockTop === null ? m.last <= m.vh : m.last <= m.dockTop, m);
      });

    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      // A headless browser has no pointing device (any-hover: none): the desktop is told it has a mouse, as layout-lint does.
      if (!fineNoHover) await app.send("Emulation.setEmulatedMedia", {
        features: touch
          ? [
              { name: "hover", value: "none" },
              { name: "pointer", value: "coarse" },
              { name: "any-hover", value: "none" },
              { name: "any-pointer", value: "coarse" },
            ]
          : [
              { name: "hover", value: "hover" },
              { name: "pointer", value: "fine" },
              { name: "any-hover", value: "hover" },
              { name: "any-pointer", value: "fine" },
            ],
      });
      await app.run(`__pill.the().until((s) => !!s.member)`);

      // 1. Home: the phone's projects row and its fade; the root list's foot above the dock.
      await go({ kind: "none" });
      if (device === "phone") {
        await tryStep("rail", async () => {
          const r = await app.run(
            `(() => { const e = document.querySelector('.app.r27.phn>.rail'); if (!e) return null; const s = getComputedStyle(e); return { scrolls: e.scrollWidth > e.clientWidth, mask: s.maskImage || s.webkitMaskImage, e: s.getPropertyValue('--rail-e'), s: s.getPropertyValue('--rail-s') }; })()`,
          );
          notes.push(`phone ${theme}: rail ${J(r)}`);
          if (r?.scrolls) check(`${theme}: the projects row fades at its end`, /gradient/.test(r.mask ?? "") && r.e.trim() === "24px", r);
        });
        await footClear("Home list", theme, ".app.r27.phn>.col li");
      }
      await shot("1-home", theme);

      // 2. Inbox: its last row above the dock.
      await go({ kind: "needs" });
      if (device === "phone") await footClear("Inbox", theme, ".main li, .main .akr, .main [role=listitem]");
      await shot("2-inbox", theme);

      // 3. Settings, Integrations: the tabs' fade, the count tab, the page's foot.
      await go({ kind: "settings-page", area: "integrations" });
      await tryStep("integrations", async () => {
        await app.until(`!!document.querySelector('.um-int-tabs')`, 10_000);
        const t = await app.run(
          `(() => { const e = document.querySelector('.um-int-tabs'); const s = getComputedStyle(e); return { scrolls: e.scrollWidth > e.clientWidth, fade: e.dataset.fade ?? null, mask: s.maskImage || s.webkitMaskImage, first: e.querySelector('.um-int-tab')?.textContent.trim() }; })()`,
        );
        notes.push(`${device} ${theme}: integrations tabs ${J(t)}`);
        if (t.scrolls) check(`${theme}: Integrations' tabs fade at the end they scroll to`, t.fade === "end" && /gradient/.test(t.mask ?? ""), t);
      });
      if (device === "phone") await footClear("Integrations", theme, ".u-page li, .u-page .um-int-row, .u-page [role=listitem], .u-page button");
      await shot("3-integrations", theme);

      // 4. Files: Go to file's keycap, shown with a mouse alone.
      await go({ kind: "files" });
      await tryStep("files", async () => {
        await app.until(`!!document.querySelector('.fx')`, 10_000);
        const k = await app.run(
          `[...document.querySelectorAll('.fx-goto-b .u-kbd, .fx .u-bar-tools .u-kbd')].map((e) => ({ text: e.textContent.trim(), shown: e.getClientRects().length > 0 }))`,
        );
        notes.push(`${device} ${theme}: keycap media ${J(await app.run(`({ anyHoverNone: matchMedia('(any-hover: none)').matches, coarse: matchMedia('(pointer: coarse)').matches, at: document.documentElement.dataset.uAt ?? null, chain: (() => { const out = []; for (let e = document.querySelector('.fx-goto-b .u-kbd'); e && out.length < 8; e = e.parentElement) out.push((e.className || e.tagName) + ':' + getComputedStyle(e).display); return out; })() })`))}`);
        check(`${theme}: Go to file's keycap ${noHover ? "hidden where nothing hovers" : "shown with a mouse"}`, noHover ? k.every((x) => !x.shown) : k.some((x) => x.shown), k);
      });
      await shot("4-files", theme);

      // 5. A thread with a long title: two lines at most; full name in its tooltip. Then a DeliverableCard's Open.
      await tryStep("title", async () => {
        const id = cmd(app.hub, "thread.create", { title: LONG, harness: "claude-code" }).result.output.row.id;
        await go({ kind: "thread", id });
        await app.until(`!!document.querySelector('#th-title>.th-title-btn>.th-title-tx')`, 15_000);
        const t = await app.run(
          `(() => { const b = document.querySelector('#th-title>.th-title-btn'), x = b.querySelector('.th-title-tx'); const lh = parseFloat(getComputedStyle(x).lineHeight) || parseFloat(getComputedStyle(x).fontSize) * 1.3; return { h: Math.round(x.getBoundingClientRect().height), lh: Math.round(lh), full: x.scrollHeight > x.clientHeight + 1, tip: b.title, hint: b.getAttribute('aria-description'), btnH: Math.round(b.getBoundingClientRect().height), head: Math.round(document.querySelector('.thh').getBoundingClientRect().height) }; })()`,
        );
        check(`${theme}: the long title holds to two lines`, t.h <= 2 * t.lh + 2, t);
        check(`${theme}: its full name in the tooltip`, t.tip === LONG, t);
        check(`${theme}: Rename kept as its description`, t.hint === "Rename thread", t);
        if (touch) check(`${theme}: the title is still a 44px target`, t.btnH >= 44, t);
        const m = await app.run(`matchMedia('(any-hover: none)').matches + ':' + matchMedia('(pointer: fine)').matches`);
        if (fineNoHover) check(`${theme}: this frame is any-hover: none, pointer: fine`, m === "true:true", m);
      });
      await shot("5-thread-long-title", theme);
      await tryStep("dlc-act", async () => {
        // A card's Open, drawn by the real stylesheets in the thread's own pane (the demo seeds no deliverable card).
        await app.run(
          `(() => { const host = document.querySelector('.th') ?? document.body; const d = document.createElement('div'); d.className = 'dlc'; d.id = 'c1-dlc'; d.innerHTML = '<button type="button" class="btn dlc-act">Open</button>'; host.appendChild(d); return true; })()`,
        );
        const b = await app.run(boxOf("#c1-dlc .dlc-act"));
        check(`${theme}: a DeliverableCard's Open is ${noHover ? "44x44" : "its own size"}`, noHover ? b.w >= 44 && b.h >= 44 : true, b);
        await app.run(`document.getElementById('c1-dlc')?.remove()`);
      });

      // 6. The batch-settle toast (Option C): Close, Undo all, Details open, each row's Open and Restore.
      await tryStep("toast", async () => {
        await app.run(
          `__pill.toast({ id: 'c1-settle', text: 'Settled 3 threads', duration: 0, openDetails: true, actions: [{ label: 'Undo all', undo: true, align: 'right', run: () => {} }], details: { items: ['Plan the Lisbon trip', 'Compare the fares', 'Client address in the dashboard'].map((label) => ({ label, actions: [{ label: 'Open', primary: true, run: () => {} }, { label: 'Restore', keepOpen: true, run: () => {} }] })) } })`,
        );
        await app.until(`!!document.querySelector('.u-toast-det-link')`, 5_000);
        await wait(700);
        const sel = {
          close: `document.querySelector('.u-toast-item .u-toast-x')`,
          undo: `[...document.querySelectorAll('.u-toast-a')].find((e) => /Undo all/.test(e.textContent))`,
          details: `document.querySelector('.u-toast-det-toggle')`,
          open: `[...document.querySelectorAll('.u-toast-det-link')].find((e) => e.textContent.trim() === 'Open')`,
          restore: `[...document.querySelectorAll('.u-toast-det-link')].find((e) => e.textContent.trim() === 'Restore')`,
        };
        const got = {};
        for (const [k, e] of Object.entries(sel)) got[k] = await app.run(pressOf(e));
        notes.push(`${device} ${theme}: toast presses ${J(got)}`);
        const kbd = await app.run(`[...document.querySelectorAll('.u-toast-k')].some((e) => e.getClientRects().length > 0)`);
        check(`${theme}: Undo all's keycap ${noHover ? "hidden where nothing hovers" : "shown with a mouse"}`, noHover ? !kbd : kbd, kbd);
        if (noHover) for (const [k, p] of Object.entries(got)) if (p) check(`${theme}: toast ${k} is a 44px press`, p.w >= 44 && p.h >= 44, p);
      });
      await shot("6-settle-toast", theme);
      await app.run(`document.querySelectorAll('.u-toast-item .u-toast-x').forEach((b) => b.click())`).catch(() => null);
      await wait(400);

      // 6b. An inline toast (Moved to Archive, Undo beside Close in `.u-toast-right`): 12px apart wherever nothing hovers
      // (the fine pointer too, Review 2 m-1), so Close's 44px press never covers Undo's edge; a mouse keeps 6px.
      await tryStep("inline toast", async () => {
        await app.run(`(__pill.toast({ id: 'c1-inline', text: 'Moved to Archive', duration: 0, action: { label: 'Undo', run: () => {}, keepOpen: true } }), true)`);
        await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right .u-toast-a') && !!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right .u-toast-x')`, 5_000);
        await wait(500);
        const m = await app.run(`(() => {
          const right = document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right');
          const a = right.querySelector('.u-toast-a'), x = right.querySelector('.u-toast-x');
          const ra = a.getBoundingClientRect(), rx = x.getBoundingClientRect();
          const grow = (r) => { const w = Math.max(44, r.width); return { l: r.left + r.width / 2 - w / 2, r: r.left + r.width / 2 + w / 2 }; };
          const y = ra.top + ra.height / 2, t = document.elementFromPoint(ra.right - 1, y);
          return { gap: getComputedStyle(right).columnGap, a: [Math.round(ra.width), Math.round(ra.height)], x: [Math.round(rx.width), Math.round(rx.height)],
            pressClear: Math.round((grow(rx).l - grow(ra).r) * 10) / 10, edgeHitsUndo: !!t && (t === a || a.contains(t)) };
        })()`);
        notes.push(`${device} ${theme}: inline toast ${J(m)}`);
        const want = noHover ? "12px" : "6px";
        check(`${theme}: the inline toast's Undo and Close are ${want} apart`, m.gap === want, m);
        check(`${theme}: Close's press never covers Undo's right edge`, m.edgeHitsUndo, m);
        if (noHover) check(`${theme}: Undo's and Close's 44px presses never meet`, m.pressClear >= 0, m);
      });
      await shot("6b-inline-toast", theme);
      await app.run(`document.querySelectorAll('.u-toast-item .u-toast-x').forEach((b) => b.click())`).catch(() => null);
      await wait(400);

      // 7. Search's kinds (All, Threads, …): opened from the dock on the phone, the palette elsewhere (⌘K/Ctrl K).
      await tryStep("search", async () => {
        if (device === "phone") {
          await go({ kind: "none" });
          await app.until(`!!document.querySelector('.u-dock-b[data-tab=search]')`, 5_000);
          await app.run(`document.querySelector('.u-dock-b[data-tab=search]').click()`);
        }
        else for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "k", code: "KeyK", modifiers: 2, windowsVirtualKeyCode: 75 });
        await app.until(`!!document.querySelector('.skd-k')`, 5_000);
        await wait(500);
        const k = await app.run(`[...document.querySelectorAll('.skd-k')].map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) }; })`);
        notes.push(`${device} ${theme}: search kinds ${J(k)}`);
        if (noHover) check(`${theme}: Search's kinds are 44px presses`, k.length > 0 && k.every((x) => x.w >= 44 && x.h >= 44), k);
      });
      await shot("7-search", theme);
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await wait(400);

      // 8. Dock: More keeps the owner-approved Health dot alone (design-system-and-ux), no other dot anywhere on screen.
      if (device === "phone") {
        await go({ kind: "none" });
        check(`${theme}: no dot but the dock's Health dot`, (await app.run(`document.querySelectorAll('[class*=dot]:not(.u-dock-dot)').length`)) === 0, null);
      }
    }
    // Sign in's pairing line has no dot left to draw.
    check("Sign in: no .gpd rule in the sheets", !(await app.run(`[...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => /\\.gpd\\b/.test(r.cssText)); } catch { return false; } })`)), null);
  } finally {
    await app.close();
  }
}
const fails = checks.filter((c) => c.startsWith("FAIL"));
writeFileSync(join(out, "notes.txt"), [...fails, ...checks.filter((c) => c.startsWith("PASS")), "", ...notes].join("\n") + "\n");
console.log([...checks, "", ...notes].join("\n"));
console.log(`CHECKS: ${checks.length - fails.length} pass, ${fails.length} fail`);
// Exits 0 so the pictures come back either way: FAIL lines are read from notes.txt.
