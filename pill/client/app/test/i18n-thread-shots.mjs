// Screenshots of a thread in each Chinese on the real app over the demo's hub, for the Step 3 visual audit: a turn told in
// the action language, folded and opened, its More menu, and Routines, at desktop (1440x900, a mouse), tablet (834x1194)
// and phone (390x844, a finger), Dark and Light. `left.json` beside them names what English is still drawn.
//   node test/i18n-thread-shots.mjs [out dir]     (a release pill-hub built, CHROME set, a Chinese font installed)
import { mkdirSync, writeFileSync } from "node:fs";
import { cmd, openAppWithRoom as openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/i18n-thread-shots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = { desk: [1440, 900, false], tablet: [834, 1194, true], phone: [390, 844, true] };
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const LANG = { "zh-CN": "zh-Hans", "zh-TW": "zh-Hant" };
const mode = (m) => `(localStorage.setItem('pill.theme', ${J(m)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(m)}, storageArea: localStorage })), true)`;
/** The words drawn in `sel`, and what a control there is called, that have Latin words and no Chinese. */
const english = (sel) => `(() => {
  const out = new Set();
  for (const root of document.querySelectorAll(${J(sel)})) {
    const say = (s) => { const w = s.replace(/\\s+/g, ' ').trim(); if (/[A-Za-z]{3,}/.test(w) && !/\\p{Script=Han}/u.test(w)) out.add(w.slice(0, 120)); };
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.parentElement.getClientRects().length && !n.parentElement.closest('code, pre, .me-b, .md')) say(n.textContent);
    for (const e of root.querySelectorAll('[aria-label], [title], [placeholder]')) for (const a of ['aria-label', 'title', 'placeholder']) if (e.hasAttribute(a) && e.getClientRects().length) say(e.getAttribute(a));
  }
  return [...out];
})()`;

const left = {};
const missed = [];
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "i18n_chinese" });
for (const [frame, [width, height, touch]] of Object.entries(FRAMES)) {
  const app = await openApp({ width, height, hover: !touch });
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Action language", harness: "claude-code" }).answer`);
    if (!made.ok) throw new Error(J(made));
    const id = made.output.row.id;
    const go = (screen) => app.run(`(__pill.go({ project: null, screen: ${J(screen)} }), true)`);
    await app.until(`!!__pill.the().row('thread', ${J(id)})`, 15_000);
    await go({ kind: "thread", id });
    await app.until("!!document.querySelector('#th-title')", 15_000);
    await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: "Show me the action language" }).answer`);
    await app.until(`(__pill.the().thread(${J(id)})?.pieces ?? []).some((p) => p.entry?.text === 'All set.')`, 60_000);
    // The same turn, first in English: what a switch says again.
    const folds = "[...document.querySelectorAll('.th .wkh .wkt')].map((e) => e.textContent.trim())";
    await app.until(`${folds}.length > 0`, 20_000);
    const before = await app.run(folds);
    for (const locale of ["zh-CN", "zh-TW"]) {
      cmd(app.hub, "member.set_ui_prefs", { locale });
      await app.until(`document.documentElement.lang === ${J(LANG[locale])}`, 20_000);
      const seen = new Set();
      const shot = async (name, m, sel) => {
        await wait(500);
        await app.shot(`${out}/${frame}-${locale}-${m}-${name}.png`);
        for (const w of await app.run(english(sel))) seen.add(`${name}: ${w}`);
      };
      for (const m of ["dark", "light"]) {
        await app.run(mode(m));
        await go({ kind: "thread", id });
        await app.until(`${folds}.length === ${before.length}`, 20_000);
        const now = await app.run(folds);
        const still = now.filter((w) => !/\p{Script=Han}/u.test(w));
        if (still.length) missed.push(`${frame} ${locale}: a run still says ${J(still)}`);
        await shot("thread", m, ".th, .cmp");
        await app.run("([...document.querySelectorAll('.th .wkh button[aria-expanded=false]')].forEach((b) => b.click()), true)");
        await wait(400);
        await app.run("(document.querySelector('.th .wl')?.scrollIntoView({ block: 'center' }), true)");
        await shot("opened", m, ".th");
        await app.run("(document.querySelector('.th .wl')?.scrollIntoView({ block: 'start' }), [...document.querySelectorAll('.th .wkh button[aria-expanded=true]')].forEach((b) => b.click()), true)");
        const more = await app.run("(() => { const b = document.querySelector('.thh button[aria-haspopup=menu]'); if (!b) return null; const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
        if (!more) missed.push(`${frame}: no More button`);
        else {
          for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: more[0], y: more[1], button: "left", clickCount: 1 });
          await app.until("!!document.querySelector('.upop .mi')", 5_000).catch(() => missed.push(`${frame} ${locale} ${m}: More did not open`));
          await shot("menu", m, ".upop");
          for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.until("!document.querySelector('.upop .mi')", 5_000).catch(() => {});
        }
        await app.run("(location.hash = '#/runs', true)");
        await wait(1200);
        await shot("routines", m, "main, .col");
      }
      left[`${frame} ${locale}`] = [...seen].sort();
    }
    // And back: the transcript was never touched.
    cmd(app.hub, "member.set_ui_prefs", { locale: "en" });
    await app.until("document.documentElement.lang === 'en'", 20_000);
    await go({ kind: "thread", id });
    await app.until(`${folds}.length === ${before.length}`, 20_000);
    if (J(await app.run(folds)) !== J(before)) missed.push(`${frame}: English again is not what it was: ${J(before)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(`${out}/left.json`, JSON.stringify(left, null, 1));
for (const [k, words] of Object.entries(left)) console.log(`${k}: ${words.length} in English\n  ${words.join("\n  ")}`);
if (missed.length) {
  console.error(`missed:\n${missed.join("\n")}`);
  process.exitCode = 1;
}
