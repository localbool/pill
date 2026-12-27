// Pictures for the look by eye of the signed UI update (Wave OTA-3), on the running app: the "Update available" window
// over Home, the same after a refused swap and while something it would lose holds it, and Settings → Updates' "Mobile
// app" section, as it stands and as Reset asks, on a phone (390x844) and a tablet (834x1194), a finger on each, in Dark
// and Light. Then (`stress-*`) a phone's home indicator, a phone on its side, the hub's own update beside it, right to
// left. Every measure is said (`facts.json`); one that misses exits 1. Not a test of the suite.
// CHROME=… node test/mobile-ota-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const MOCK = {
  channel: "redpill", nativeVersion: "1.0.2", bundledVersion: "1.0.2-redpill.1", activeVersion: "1.0.2-redpill.2", usingOta: true, lastCheckedAt: 1798300000,
  staged: { version: "1.0.2-redpill.3", commit: "0123456789ab", manifestSeq: 42, publishedAt: 1798300000, headline: "A faster Inbox", notes: "## A faster Inbox\n\n- **Inbox opens at once**: even with hundreds of asks\n- **Search finds files by name**: across every project\n- **Smoother keyboard on iPad**: the composer follows it" },
};
const facts = [];
const misses = [];
const hold = (at, what, ok, got) => {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
};
/** Its box, its look, its words and its buttons; what runs past its edges. */
const SHEET = `(() => {
  const s = document.querySelector('.u-sheet.mota'), c = getComputedStyle(s), r = s.getBoundingClientRect();
  const over = [...s.querySelectorAll('*')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5); }).map((e) => e.className || e.tagName);
  const all = [...s.querySelectorAll('.u-sheet-f button')];
  const btns = all.map((b) => { const x = b.getBoundingClientRect(), k = getComputedStyle(b); return { t: b.textContent.trim(), w: Math.round(x.width), h: Math.round(x.height), painted: Math.round(x.height - (k.backgroundClip === 'padding-box' ? parseFloat(k.borderTopWidth) * 2 : 0)), radius: parseFloat(k.borderTopLeftRadius), cut: b.scrollWidth > b.clientWidth + 1 }; });
  const h = s.querySelector('h2').getBoundingClientRect(), said = s.querySelector('.mota-said')?.getBoundingClientRect() ?? null;
  const top = Math.min(...all.map((b) => b.getBoundingClientRect().top)), bottom = Math.max(...all.map((b) => b.getBoundingClientRect().bottom));
  const body = s.querySelector('.u-sheet-b');
  return { words: s.innerText.split('\\n').map((l) => l.trim()).filter(Boolean), shadow: c.boxShadow, border: c.borderTopWidth, radius: parseFloat(c.borderTopLeftRadius), foot: Math.round(innerHeight - r.bottom), tall: Math.round(r.height), over, btns,
    gap: Math.round(top - (said ?? h).bottom), under: Math.round(r.bottom - bottom), near: said ? Math.round(top - said.bottom) : null, scrolls: body.scrollHeight > body.clientHeight + 1 };
})()`;
/** The row as Reset asks: its words, its buttons, and the room between them. */
const ASK = `(() => {
  const li = document.querySelector('[data-ota=reset-anyway]').closest('li'), row = li.querySelector('.us-row').getBoundingClientRect(), t = li.querySelector('.us-row-t'), a = li.querySelector('[role=alert]');
  const all = [...li.querySelectorAll('button')], first = all[0].getBoundingClientRect();
  const btns = all.map((b) => { const x = b.getBoundingClientRect(), k = getComputedStyle(b); return { t: b.textContent.trim(), h: Math.round(x.height), w: Math.round(x.width), painted: Math.round(x.height - (k.backgroundClip === 'padding-box' ? parseFloat(k.borderTopWidth) * 2 : 0)), radius: parseFloat(k.borderTopLeftRadius), shadow: k.boxShadow, cut: b.scrollWidth > b.clientWidth + 1 }; });
  return { words: a.textContent.trim(), btns, gap: Math.round(first.left - t.getBoundingClientRect().right), cut: btns.some((b) => b.cut), over: [...li.querySelectorAll('*')].some((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > row.right + 0.5 || b.left < row.left - 0.5); }), row: Math.round(row.height) };
})()`;
/** Something on the page a reload would lose, held as `kind` and let go (`unsaved.ts`). */
const LOSING = (kind) => `(window.__let?.(), window.__let = __pill.update.hold(() => ${J(kind)}), true)`;
const KEPT = `(window.__let?.(), window.__let = null, true)`;

for (const [view, width, height] of [["phone", 390, 844], ["tablet", 834, 1194]]) {
  const app = await openApp({ width, height, quiet: true });
  const shoot = async (name) => {
    await wait(700);
    const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    console.log(`shot ${name}.png`);
  };
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    for (const [mode, look] of [["ink", "dark"], ["paper", "light"]]) {
      const at = `${view}-${look}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
      await wait(800);
      hold(at, "a finger", await app.run(`matchMedia('(pointer: coarse)').matches`), true);

      await app.run(`(__pill.showMobileOta(${J(MOCK)}), true)`);
      await app.until(`!!document.querySelector('.u-sheet.mota .mota-go')`, 5_000);
      await wait(600);
      const s = await app.run(SHEET);
      hold(at, "no outline, no shadow", s.shadow === "none" && s.border === "0px", s);
      hold(at, "soft corners", s.radius >= 16, s.radius);
      hold(at, "full-pill buttons a finger can press", s.btns.length === 2 && s.btns.every((b) => b.h >= 44 && b.radius >= b.painted / 2), s.btns);
      hold(at, "nothing past its edges, nothing to scroll", !s.over.length && !s.scrolls && !s.btns.some((b) => b.cut), s);
      hold(at, "three words, no version, no notes", J([...s.words].sort()) === J(["Later", "Update available", "Update now"]), s.words);
      hold(at, "compact, its title close to its buttons", s.gap >= 12 && s.gap <= 24 && s.tall <= 200, [s.gap, s.tall]);
      if (view === "phone") hold(at, "stands on the foot", s.foot === 0, s.foot);
      await shoot(`ota-modal-${at}`);
      // The web takes no update, so the swap is refused: the window says so beside its buttons.
      await app.run(`(document.querySelector('.mota-go').click(), true)`);
      await app.until(`!!document.querySelector('.mota [role=alert]')`, 5_000);
      await wait(300);
      const f = await app.run(SHEET);
      hold(at, "refused: said beside the button it answers", f.near !== null && f.near >= 8 && f.near <= 20, f.near);
      hold(at, "refused: the button keeps its width", f.btns[1].w === s.btns[1].w && f.btns[1].t === "Try again", [s.btns, f.btns]);
      hold(at, "refused: nothing past its edges, nothing to scroll", !f.over.length && !f.scrolls, f);
      await shoot(`ota-modal-failed-${at}`);
      // Held: a message still sending, then one that could not be sent.
      for (const [kind, words] of [["sending", "Still sending"], ["unsent", "Message not sent"]]) {
        await app.run(LOSING(kind));
        await app.run(`(document.querySelector('.mota-go').click(), true)`);
        await app.until(`document.querySelector('.mota [role=alert]')?.innerText.trim() === ${J(words)}`, 5_000);
        await wait(300);
        const h = await app.run(SHEET);
        hold(at, `${words}: beside the button it answers, nothing past its edges, nothing to scroll`, h.near !== null && h.near >= 8 && h.near <= 20 && !h.over.length && !h.scrolls, h);
        await shoot(`ota-modal-${kind}-${at}`);
      }
      await app.run(KEPT);
      await app.run(`(document.querySelector('.mota-no').click(), true)`);
      await app.until(`!document.querySelector('.mota-go')`, 5_000);

      await app.run(`(location.hash = '#/settings/updates', true)`);
      await app.until(`!!document.querySelector('[data-mobile-ota]')`, 15_000);
      await app.run(`(document.querySelector('[data-mobile-ota]').scrollIntoView({ block: 'center' }), true)`);
      const side = await app.run(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
      hold(at, "Settings: nothing sideways", side <= 0, side);
      const acts = await app.run(`[...document.querySelectorAll('[data-ota]')].map((b) => ({ t: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height) }))`);
      const names = await app.run(`[...document.querySelectorAll('.us-page [data-sec-name]')].map((e) => e.dataset.secName)`);
      hold(at, "Settings: under Version, over Advanced", names.indexOf("Mobile app") > names.indexOf("Version") && (!names.includes("Advanced") || names.at(-1) === "Advanced"), names);
      hold(at, "Settings: three actions, 44 tall", acts.length === 3 && acts.every((a) => a.h >= 44), acts);
      await shoot(`ota-settings-${at}`);
      // Reset with a message not sent: the row says what goes, and asks.
      await app.run(LOSING("unsent"));
      await app.run(`(document.querySelector('[data-ota=reset]').click(), true)`);
      await app.until(`!!document.querySelector('[data-ota=reset-anyway]')`, 5_000);
      await wait(300);
      const ask = await app.run(ASK);
      hold(at, "Reset asks: said once", (await app.run(`document.querySelectorAll('[data-mobile-ota] [role=alert]').length`)) === 1, null);
      hold(at, "Reset asks: what goes, then Cancel and Reset anyway", ask.words === "Unsent messages will be lost" && J(ask.btns.map((b) => b.t)) === J(["Cancel", "Reset anyway"]), ask);
      hold(at, "Reset asks: full pills a finger can press, no outline", ask.btns.every((b) => b.h >= 44 && b.radius >= b.painted / 2 && b.shadow === "none"), ask.btns);
      hold(at, "Reset asks: the words clear of the buttons, nothing cut or past the row", ask.gap >= 8 && !ask.cut && !ask.over, ask);
      await shoot(`ota-reset-confirm-${at}`);
      await app.run(KEPT);
      await app.run(`(__pill.showMobileOta(null), location.hash = '#/', true)`);
    }

    // Looked at by eye too, never the pictures signed off.
    const stress = async (name, mock, before = "true", after = "true") => {
      await app.run(`(${before}, true)`);
      await app.run(`(__pill.showMobileOta(${J(mock)}), true)`);
      await app.until(`!!document.querySelector('.u-sheet.mota .mota-go')`, 5_000);
      await wait(500);
      const s = await app.run(SHEET);
      hold(`${view}-${name}`, "nothing past its edges", !s.over.length, s.over);
      hold(`${view}-${name}`, "both buttons on screen", await app.run(`[...document.querySelectorAll('.mota .u-sheet-f button')].every((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })`), s.foot);
      await shoot(`stress-${name}-${view}`);
      await app.run(`(__pill.showMobileOta(null), ${after}, true)`);
      await app.until(`!document.querySelector('.mota-go')`, 5_000);
    };
    await stress("rtl", MOCK, `document.documentElement.dir = 'rtl'`, `document.documentElement.dir = ''`);
    // The hub's own update on offer over it: one main action on the page.
    await app.run(`(__pill.showMobileOta(${J(MOCK)}), true)`);
    await app.until(`!!document.querySelector('.mota-no')`, 5_000);
    await app.run(`(document.querySelector('.mota-no').click(), location.hash = '#/settings/updates', true)`);
    await app.run(`__pill.fleet.fixture({ state: "available", nodes: 3 }).then(() => true)`);
    await app.until(`!!document.querySelector('.us-page .upv .us-sec-a') && !!document.querySelector('[data-ota=update]')`, 15_000);
    await app.run(`(document.querySelector('[data-mobile-ota]').scrollIntoView({ block: 'end' }), true)`);
    await shoot(`stress-settings-beside-${view}`);
    await app.run(`__pill.fleet.clear().then(() => (__pill.showMobileOta(null), location.hash = '#/', true))`);
    await wait(500);
    // Right to left, as Reset asks with more than one thing to lose: the longest it says.
    await app.run(`(__pill.showMobileOta(${J(MOCK)}), true)`);
    await app.until(`!!document.querySelector('.mota-no')`, 5_000);
    await app.run(`(document.querySelector('.mota-no').click(), document.documentElement.dir = 'rtl', location.hash = '#/settings/updates', true)`);
    await app.until(`!!document.querySelector('[data-ota=reset]')`, 15_000);
    await app.run(`(window.__more = __pill.update.hold(() => 'unsent'), true)`);
    await app.run(LOSING("edit"));
    await app.run(`(document.querySelector('[data-ota=reset]').click(), document.querySelector('[data-mobile-ota]').scrollIntoView({ block: 'center' }), true)`);
    await app.until(`!!document.querySelector('[data-ota=reset-anyway]')`, 5_000);
    const both = await app.run(ASK);
    hold(`${view}-rtl`, "Reset asks: nothing cut or past the row", both.words === "Unsent and unsaved work will be lost" && !both.cut && !both.over, both);
    await shoot(`stress-reset-confirm-rtl-${view}`);
    await app.run(`(window.__more(), ${KEPT}, document.documentElement.dir = '', __pill.showMobileOta(null), location.hash = '#/', true)`);
    await wait(500);
    if (view === "phone") {
      await stress("indicator", MOCK, `document.documentElement.style.setProperty('--u-safe-b', '34px')`, `document.documentElement.style.removeProperty('--u-safe-b')`);
      await app.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 0, mobile: true });
      await wait(500);
      await stress("sideways", MOCK);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "facts.json"), J({ facts, misses }, null, 1));
if (misses.length) {
  console.log(`\n${misses.length} missed:\n${misses.join("\n")}`);
  process.exit(1);
}
