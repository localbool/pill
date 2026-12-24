// UI/UX audit wave A (waves/active #32918), on the real app (`demo/run.mjs --plugins`, the demo's own bare iMessage
// beside Linq, Photon and Sendblue), on the desktop (1440x900, a mouse), the tablet (834x1194, a finger) and the phone
// (390x844, a finger), Dark and Light:
//   UX-38  step 1's rows (iMessage "Through Linq, Photon or Sendblue", Telegram and WhatsApp their summaries, never a
//          bare "Through") and iMessage's providers: three, no bare iMessage card, every button shown;
//   UX-39  Cmd+K opens the search; one Escape in it, empty, closes it; with words, the first Escape clears them;
//   UX-42  the page and the app's frame: thin scrollbars in the mode's ink, the scheme the mode's;
//   UX-10  `meta[name=theme-color]` the mode's ground.
// Each check read back from the page. Writes a PNG a frame and audit.json to <out> (default test/out/ux-audit-wave-a).
//
//   CHROME=/path/to/chrome node test/ux-audit-wave-a-shots.mjs [<out>]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(process.argv[2] ?? join(HERE, "out/ux-audit-wave-a"));
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const GROUND = { ink: "#121311", paper: "#f4f4f1" };

const audit = [];
let failed = 0;

async function shot(app, file) {
  const png = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${file}.png`), Buffer.from(png.data, "base64"));
  return `${file}.png`;
}
async function go(app, mode, hash) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(150);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}${hash}` });
}
async function key(app, k, { code = k, keyCode = 0, modifiers = 0, text } = {}) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
  if (text) await app.send("Input.dispatchKeyEvent", { type: "char", key: k, text, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
const ESC = { code: "Escape", keyCode: 27 };
const SEARCH_OPEN = `!!document.querySelector('.srw .pcm')`;

const app = await openApp({ width: 1440, height: 900, hover: true, plugins: true, threads: 60, scale: 1 });
try {
  for (const v of VIEWS) {
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
      await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    } catch (e) {
      console.log(`${v.name}: the viewport not set: ${e?.message ?? e}`);
      audit.push({ view: v.name, size: `${v.width}x${v.height}`, mode: null, shots: [], checks: {}, findings: [], errors: [`viewport: ${e?.message ?? e}`] });
      failed++;
      continue;
    }
    const phone = v.width <= 600;
    for (const mode of ["ink", "paper"]) {
      const at = `${v.name}-${mode === "ink" ? "dark" : "light"}`;
      const frame = { view: v.name, size: `${v.width}x${v.height}`, mode, shots: [], checks: {}, findings: [], errors: [] };
      const check = (name, ok, seen) => {
        frame.checks[name] = { ok: !!ok, seen };
        if (!ok) frame.findings.push(`${name}: ${J(seen)}`);
      };
      try {
        // UX-38, step 1: the services' rows.
        await go(app, mode, "#/assistant/lines/add");
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.querySelectorAll('.uw .uw-rows .u-row').length >= 3`, 45_000);
        await wait(500);
        const rows = await app.run(`[...document.querySelectorAll('.uw .uw-rows')][0] ? [...[...document.querySelectorAll('.uw .uw-rows')][0].querySelectorAll('.u-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()) : []`);
        check("UX-38 iMessage reads Through Linq, Photon or Sendblue", rows.some((r) => /^iMessage\b.*Through Linq, Photon or Sendblue/.test(r)), rows);
        check("UX-38 Telegram and WhatsApp read their summaries", ["Telegram", "WhatsApp"].every((n) => rows.some((r) => r.startsWith(n) && r.length > n.length + 3 && !/Through\s*$/.test(r))), rows);
        check("UX-38 no bare Through", !rows.some((r) => /\bThrough\s*$/.test(r)), rows);
        frame.shots.push(await shot(app, `${at}-setup-choose`));

        // UX-38, iMessage's providers: three, no bare card, the buttons shown.
        await go(app, mode, "#/assistant/lines/add-imessage");
        await app.until(`document.documentElement.dataset.mode === ${J(mode)} && (${phone} ? document.querySelectorAll('.uw .uw-rows > li').length >= 3 : !!document.querySelector('.uw .uw-provs'))`, 45_000);
        await wait(500);
        const provs = await app.run(`(() => {
          const panel = document.querySelector('.uw .uw-provs');
          if (!panel) return { n: null, names: [...document.querySelectorAll('.uw .uw-rows > li .u-row')].map((r) => r.innerText.split('\\n')[0].trim()) };
          const cards = [...panel.querySelectorAll(':scope > .uw-prov')];
          return { n: panel.dataset.n, cols: getComputedStyle(panel).gridTemplateColumns.split(' ').length, names: cards.map((c) => c.getAttribute('aria-label')),
            buttons: cards.map((c) => { const b = c.querySelector('.uw-prov-go .u-btn')?.getBoundingClientRect(); return b ? b.width > 0 && b.height > 0 && b.bottom <= innerHeight + document.scrollingElement.scrollHeight : false; }) };
        })()`);
        check("UX-38 three providers, no bare iMessage", provs.names.length === 3 && !provs.names.includes("iMessage") && ["Linq", "Photon", "Sendblue"].every((n) => provs.names.includes(n)), provs);
        if (!phone) check("UX-38 three columns, every button shown", provs.n === "3" && provs.cols === 3 && provs.buttons.every(Boolean), provs);
        frame.shots.push(await shot(app, `${at}-setup-imessage`));

        // UX-10 and UX-42: the page's theme-color, scheme and scrollbars.
        const page = await app.run(`(() => {
          const h = getComputedStyle(document.documentElement); const f = document.querySelector('.scr') ? getComputedStyle(document.querySelector('.scr')) : null;
          return { themeColor: [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content), scheme: h.colorScheme, width: h.scrollbarWidth, color: h.scrollbarColor, frame: f && { scheme: f.colorScheme, width: f.scrollbarWidth, color: f.scrollbarColor } };
        })()`);
        frame.page = page;
        check("UX-10 theme-color is the mode's ground", page.themeColor.length >= 1 && page.themeColor.every((c) => c.toLowerCase() === GROUND[mode]), page.themeColor);
        check("UX-42 scheme the mode's", page.scheme === (mode === "ink" ? "dark" : "light") && (!page.frame || page.frame.scheme === page.scheme), page);
        check("UX-42 thin scrollbars in the mode's ink", page.width === "thin" && page.color !== "auto" && (!page.frame || page.frame.width === "thin"), page);

        // UX-42 and diffs: a code block in the app's frame keeps diffs' own bars (no vertical bar, the horizontal one its
        // gutter): the frame's inherited scrollbar-color is set back to auto in diffs' shadow root (md/pierre.ts).
        if (!v.finger) {
          const LONG = "export const route = { path: '/orders/:id/history', handler: listOrderHistory, middleware: [authenticate, rateLimit({ perMinute: 120 }), auditTrail('orders')] };\n".repeat(14);
          await app.run(`(() => {
            document.querySelector('.wa-code')?.remove();
            const host = document.createElement('div');
            host.className = 'th wa-code';
            host.style.cssText = 'position:fixed;left:24px;top:24px;width:420px;z-index:50;padding:12px;background:var(--ground)';
            document.querySelector('.scr.pd').append(host);
            const el = document.createElement('div'); host.append(el);
            __pillCode.code(el, 'route.ts', ${J(LONG)});
            return true;
          })()`);
          const SC = `document.querySelector('.wa-code diffs-container')?.shadowRoot?.querySelector('pre [data-code]')`;
          await app.until(`!!${SC} && ${SC}.scrollWidth > ${SC}.clientWidth`, 20_000);
          await wait(300);
          const bars = await app.run(`(() => {
            const sc = ${SC}, cs = getComputedStyle(sc), b = (k) => parseFloat(cs[k]) || 0;
            return { color: cs.scrollbarColor, inherited: getComputedStyle(document.querySelector('.wa-code')).scrollbarColor, vertical: Math.round(sc.offsetWidth - sc.clientWidth - b('borderLeftWidth') - b('borderRightWidth')), horizontal: Math.round(sc.offsetHeight - sc.clientHeight - b('borderTopWidth') - b('borderBottomWidth')), gutter: Math.round(parseFloat(cs.getPropertyValue('--diffs-scrollbar-gutter')) || 0) };
          })()`);
          frame.code = bars;
          check("UX-42 diffs' code keeps its own bars: none upright, the gutter sideways", bars.color === "auto" && bars.inherited !== "auto" && bars.vertical === 0 && Math.abs(bars.horizontal - bars.gutter) <= 1, bars);
          frame.shots.push(await shot(app, `${at}-code-block`));
          await app.run(`(document.querySelector('.wa-code')?.remove(), true)`);
        }

        // UX-39: Cmd+K, one Escape, empty.
        await go(app, mode, "#/");
        await app.until(`document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 45_000);
        await wait(800);
        frame.shots.push(await shot(app, `${at}-home-scrollbars`));
        await key(app, "k", { code: "KeyK", keyCode: 75, modifiers: 2 });
        await app.until(SEARCH_OPEN, 10_000);
        await wait(300);
        frame.shots.push(await shot(app, `${at}-search-open`));
        // The field holds the focus (the phone's search screen may not put it there by itself): the press is the field's.
        await app.run(`(document.querySelector('.srw .pcm input')?.focus(), true)`);
        const focused = await app.run(`document.activeElement?.matches?.('.srw .pcm input') ?? false`);
        await key(app, "Escape", ESC);
        await wait(400);
        check("UX-39 one Escape in the empty field closes the search", focused && !(await app.run(SEARCH_OPEN)), { focusedInField: focused });
        frame.shots.push(await shot(app, `${at}-search-closed`));
        // With words, the first Escape clears them and the search stays; the next closes it.
        await key(app, "k", { code: "KeyK", keyCode: 75, modifiers: 2 });
        await app.until(SEARCH_OPEN, 10_000);
        await wait(200);
        await app.run(`(document.querySelector('.srw .pcm input')?.focus(), true)`);
        await key(app, "a", { code: "KeyA", keyCode: 65, text: "a" });
        await wait(200);
        const typed = await app.run(`document.querySelector('.srw .pcm input')?.value ?? null`);
        await key(app, "Escape", ESC);
        await wait(300);
        const afterOne = await app.run(`({ open: ${SEARCH_OPEN}, value: document.querySelector('.srw .pcm input')?.value ?? null })`);
        await key(app, "Escape", ESC);
        await wait(400);
        const afterTwo = await app.run(SEARCH_OPEN);
        check("UX-39 words: the first Escape clears them, the next closes", typed === "a" && afterOne.open && afterOne.value === "" && !afterTwo, { typed, afterOne, afterTwoOpen: afterTwo });
      } catch (e) {
        frame.errors.push(String(e?.message ?? e));
        try { frame.shots.push(await shot(app, `${at}-error`)); } catch {}
      }
      if (frame.findings.length || frame.errors.length) failed++;
      audit.push(frame);
      console.log(`${at}: ${Object.values(frame.checks).filter((c) => c.ok).length}/${Object.keys(frame.checks).length} checks${frame.findings.length ? ` FINDINGS ${J(frame.findings)}` : ""}${frame.errors.length ? ` ERRORS ${J(frame.errors)}` : ""}`);
    }
  }
} catch (e) {
  console.log(`ux-audit-wave-a-shots: stopped: ${e?.stack ?? e}`);
  failed++;
} finally {
  await app.close().catch(() => {});
}
writeFileSync(join(OUT, "audit.json"), J(audit, null, 2));
console.log(`ux-audit-wave-a-shots: ${audit.reduce((n, f) => n + f.shots.length, 0)} shots in ${OUT}; ${failed} frames with issues`);
process.exit(failed ? 1 : 0);
