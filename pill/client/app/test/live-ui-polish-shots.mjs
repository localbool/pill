// Pictures of the live UI polish (waves/active #12932) for looking at by eye, as the UI Quality Gate asks: Routines,
// What's new's Changes, the sidebar's two halves (at rest, hovered, mid-drag), Outcomes' info tip and the composer
// with the focus, at the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger),
// each in Ink and Paper. Not a test.
// CHROME=… node test/live-ui-polish-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const item = (id, title, description) => ({ id, title, description });
const FEED = {
  schema: 1,
  channel: "stable",
  current_version: "1.6.0",
  releases: [
    {
      version: "1.6.0",
      released_at: "2026-12-09",
      title: "Calmer threads",
      summary: "Threads switch faster and settle quietly when work is done.",
      highlights: [item("fast", "Faster switching", "Threads open at once."), item("quiet", "Quiet settle", "Done work settles by itself.")],
      sections: [
        { id: "fixes", title: "Improvements & Fixes", items: [item("crash", "Sandbox crash", "Fixed."), item("reconnect", "Reconnect", "Back on its own.")] },
        { id: "agents", title: "Agents", items: [item("steer", "Steer", "Steer a running turn.")] },
        { id: "files", title: "Files", items: [item("goto", "Quick go-to", "Jump to any file.")] },
      ],
    },
  ],
};
const standIn = `(() => {
  const f = window.__fetchReal ?? window.fetch;
  window.__fetchReal = f;
  window.fetch = (u, o) => String(u?.url ?? u).endsWith('/whats-new.json')
    ? Promise.resolve(new Response(${J(J(FEED))}, { status: 200, headers: { 'content-type': 'application/json' } }))
    : f(u, o);
  return true;
})()`;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

async function shoot(app, name) {
  await wait(350);
  const { data } = await app.send("Page.captureScreenshot", { format: "webp", quality: 70, captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.webp`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    console.log(`skip ${name}: ${String(e.message).slice(0, 300)}`);
  }
}

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    // The tablet and the phone: their own metrics at the launch's 1x (`scale: 1`), a finger.
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.run(standIn);
    const project = app.world.projects[0];
    for (const m of ["ink", "paper"]) {
      const tag = (s) => `${view}-${m}-${s}`;
      await attempt(tag("routines"), async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs" } })`);
        await app.until(`!!document.querySelector('.main.rt-host')`, 15_000);
        await mode(app, m);
        await shoot(app, tag("routines"));
      });
      await attempt(tag("whats-new-changes"), async () => {
        await app.run(`(location.hash = "#/settings/updates/whats-new", true)`);
        await app.until(`!!document.querySelector('.us-page section.upw-changes details.upw-c')`, 15_000);
        await mode(app, m);
        await app.run(`document.querySelector('.us-page section.upw-changes').scrollIntoView({ block: 'start' })`);
        await shoot(app, tag("whats-new-changes"));
      });
      await attempt(tag("sidebar-halves"), async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
        await app.until(`!!document.querySelector('.col .hh[data-half="discussions"]') && !!document.querySelector('.col .hh[data-half="outcomes"]')`, 15_000);
        await mode(app, m);
        await app.run(`document.querySelector('.col .hh[data-half="outcomes"]').scrollIntoView({ block: 'center' })`);
        await shoot(app, tag("sidebar-halves"));
      });
      if (!finger) {
        await attempt(tag("sidebar-hover"), async () => {
          const r = await app.run(`(() => { const r = document.querySelector('.col .hh[data-half="discussions"]').getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; })()`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
          await shoot(app, tag("sidebar-hover-discussions"));
        });
        await attempt(tag("sidebar-drag"), async () => {
          const h = `document.querySelector('.col .hh[data-half="outcomes"]')`;
          const r = await app.run(`(() => { const r = ${h}.getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; })()`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
          await wait(250);
          const g = await app.run(`(() => { const r = ${h}.querySelector('.hgr').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.x, y: g.y });
          await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: g.x, y: g.y, button: "left", buttons: 1, clickCount: 1 });
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.x, y: g.y + 6, button: "left", buttons: 1 });
          await app.until(`${h}.classList.contains('lift')`);
          await wait(200);
          const o = await app.run(`(() => { const s = document.querySelector('.col .hh[data-half="discussions"]').getBoundingClientRect(), t = ${h}.getBoundingClientRect(); return s.top - t.top; })()`);
          // A third of the way: the line above the other head, the head following the pointer.
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.x, y: g.y + 6 + o / 3, button: "left", buttons: 1 });
          await shoot(app, tag("sidebar-drag-before-halfway"));
          // Past halfway: the other head slid up into the place left, the line below it.
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.x, y: g.y + 6 + (o * 3) / 4, button: "left", buttons: 1 });
          await shoot(app, tag("sidebar-drag-past-halfway"));
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: g.x, y: g.y, button: "left", buttons: 0, clickCount: 1 });
          await wait(300);
        });
      }
      await attempt(tag("outcomes-info"), async () => {
        const info = `document.querySelector(".col section[aria-label='Outcomes'] .cl-h .pri-i")`;
        await app.until(`!!${info}`, 10_000);
        await app.run(`(${info}.scrollIntoView({ block: 'center' }), document.activeElement?.blur?.(), true)`);
        await wait(300);
        const r = await app.run(`(() => { const r = ${info}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        if (finger) {
          await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: r.x, y: r.y }] });
          await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else {
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: height - 4 });
          await wait(100);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
        }
        await app.until(`!!document.querySelector('.pri-pop')?.getBoundingClientRect().width`, 5_000);
        await shoot(app, tag(finger ? "outcomes-info-tap" : "outcomes-info-hover"));
        if (finger) {
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        } else await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: height - 4 });
        await wait(300);
      });
      await attempt(tag("composer"), async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
        await app.until(`!!document.querySelector('#msg')`, 15_000);
        await mode(app, m);
        await app.run(`(document.documentElement.dataset.kbd = '', document.querySelector('#msg').focus(), true)`);
        await app.send("Input.insertText", { text: "Typing here: no ring round the box" });
        await shoot(app, tag("composer-focused"));
        await app.run(`(() => { const e = document.querySelector('#msg'); e.textContent = ''; e.dispatchEvent(new InputEvent('input', { bubbles: true })); e.blur(); delete document.documentElement.dataset.kbd; return true; })()`);
      });
    }
  } finally {
    await app.close();
  }
}
console.log("shots done");
