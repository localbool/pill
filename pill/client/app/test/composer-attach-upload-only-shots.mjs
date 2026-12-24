// Pictures of the composer's one Attach (+), the system file chooser itself (UI Quality Gate L2, waves/active #31794):
// a thread's composer at desktop 1440x900 (mouse), a new discussion's too; tablet 834x1194 and 1376x1032 (finger,
// coarse pointer); phone 390x844 (`.phn`, finger); each in Ink (dark) and Paper (light), PNG at 2x. Each view is
// measured as it is drawn: Attach 32px for a mouse and 44px for a finger, on top where it stands, its `.atf` wrapper
// no wider than its button, nothing past the window's edge or the composer's row; and one press opens the file chooser
// for many files with no Attach window. What each measured is written to notes.txt; any failed check exits 1. Not a
// test.
// CHROME=… node test/composer-attach-upload-only-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/composer-attach-upload-only");
mkdirSync(out, { recursive: true });
const notes = [];
const fails = [];
let checks = 0;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => {
  checks++;
  if (!ok) fails.push(what);
};

const measure = `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); };
  const form = document.querySelector('.th form.comp') ?? document.querySelector('form.comp');
  const row = form.querySelector('.comp-t');
  const atf = row.querySelector('.tools > .atf');
  const b = atf?.querySelector('button[aria-label="Attach"]');
  const r = b?.getBoundingClientRect();
  const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  const rr = row.getBoundingClientRect();
  return {
    phn: !!document.querySelector('.app.phn'), vw: innerWidth, sw: document.documentElement.scrollWidth,
    attach: box(b), atf: box(atf), title: b?.title ?? null, top: !!hit && !!b?.contains(hit),
    input: !!atf?.querySelector('input[type=file][multiple]'),
    buttons: row.querySelectorAll('.tools button').length,
    past: [...row.children].filter((c) => c.getBoundingClientRect().right > rr.right + 0.5).map((c) => c.className),
    form: box(form),
  };
})()`;

async function chooser(app) {
  await app.send("Page.setInterceptFileChooserDialog", { enabled: true });
  const at = await app.run(`(() => { const r = document.querySelector('form.comp .comp-t .tools > .atf button[aria-label="Attach"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const before = app.choosers.length;
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", buttons: 1, clickCount: 1 });
  await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", buttons: 0, clickCount: 1 });
  for (let i = 0; i < 50 && app.choosers.length === before; i++) await wait(100);
  await wait(300);
  return { opened: app.choosers.length === before + 1, mode: app.choosers.at(-1)?.mode ?? null, window: await app.run(`!!document.querySelector('.rfw .pal.rfp, .rfw .srp.rfs')`) };
}

for (const [device, width, height, views] of [
  ["desktop", 1440, 900, ["thread", "new-discussion"]],
  ["tablet", 834, 1194, ["thread"]],
  ["tablet-landscape", 1376, 1032, ["thread"]],
  ["phone", 390, 844, ["thread"]],
]) {
  const touch = device !== "desktop";
  const phone = device === "phone";
  const app = await openApp({ width, height, hover: !touch, scale: 2 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: phone });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      for (const view of views) {
        const screen = view === "thread" ? { kind: "thread", id: thread } : { kind: "new" };
        await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
        await app.until(`!!document.querySelector('form.comp .comp-t .tools > .atf button[aria-label="Attach"]')`, 15_000);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        await wait(800);
        const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode}-${view}`;
        const m = await app.run(measure);
        const size = touch ? 44 : 32;
        check(m.attach && m.attach[2] >= size && m.attach[3] >= size, `${name}: Attach at least ${size}px: ${J(m.attach)}`);
        check(m.top, `${name}: Attach on top where it stands`);
        check(m.title === "Upload files", `${name}: Attach's title: ${m.title}`);
        check(m.input, `${name}: a file input for many files`);
        check(m.buttons === 1, `${name}: one button in the tools: ${m.buttons}`);
        check(m.atf && m.attach && Math.abs(m.atf[2] - m.attach[2]) <= 0.5 && Math.abs(m.atf[3] - m.attach[3]) <= 0.5, `${name}: .atf no bigger than its button: ${J({ atf: m.atf, attach: m.attach })}`);
        check(m.sw <= m.vw, `${name}: nothing past the window's edge: ${m.sw} > ${m.vw}`);
        check(m.past.length === 0, `${name}: the composer's row in its box: ${J(m.past)}`);
        if (phone) check(m.phn, `${name}: the phone's layout (.phn)`);
        const g = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
        const c = await chooser(app);
        check(c.opened && c.mode === "selectMultiple", `${name}: one press opens the file chooser for many files: ${J(c)}`);
        check(!c.window, `${name}: no Attach window`);
        notes.push(`${name}.png: attach=${J(m.attach)} atf=${J(m.atf)} form=${J(m.form)} phn=${m.phn} sw=${m.sw}/${m.vw} chooser=${J(c)}`);
      }
    }
  } catch (e) {
    fails.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
notes.push(`checks: ${checks} FAIL: ${fails.length}`, ...fails.map((f) => `FAIL ${f}`));
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
process.exit(fails.length ? 1 : 0);
