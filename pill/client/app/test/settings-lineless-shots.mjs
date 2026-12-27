// Screenshots of the desktop's lineless Settings (waves/active #19777), for the Step 3 visual audit (the UI Quality
// Gate's Layer 3): a project's settings at the desktop (1440x900, a mouse) in Dark and Light, at a tablet (834x1194, a
// finger) in Dark and Light and on the phone (390x844, a finger) in Dark, to show it unchanged; the workspace's
// General, Notifications, Places, Integrations and a harness's Models page at the desktop in Dark and Light and at the
// tablet in Dark; and at the desktop a row under the pointer with its Help tip open.
//   node test/settings-lineless-shots.mjs [out dir] [thumbs dir]     (a release pill-hub built, CHROME set)
// With a thumbs dir, a small JPEG of each of the key pictures as well, to carry them where the PNGs cannot go.
// SETTINGS_SHOTS_ONLY=general: General alone (itm_01MABAQEMJXZSDR07P098JKF4Y), settled at the desktop, the tablet and the
// phone in Dark and Light, and its flat bars on a cold load (the desktop in Dark and Light, the phone in Dark) while
// the page's ask for the record's list is held in the page on its way to the worker, here alone.
import { mkdirSync } from "node:fs";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/settings-lineless-shots";
const thumbs = process.argv[3] ?? "";
mkdirSync(out, { recursive: true });
if (thumbs) mkdirSync(thumbs, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const usTitle = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
/** Where every drawn row of the open Settings page stands (its top, left, width and height, to the pixel). */
const ROWS = `JSON.stringify([...document.querySelectorAll('.us-page .us-rows > li > .us-row')].filter((e) => e.getClientRects().length).map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.left), Math.round(b.width), Math.round(b.height)]; }))`;
/** Waits until the page's rows have stood still for `quiet` ms (read every 100), as settings-lineless.test.mjs does:
 *  General draws its synced rows (Your name, Merge drafts, Time zone) once the hub answers,
 *  after its title, moving every row under them; a page with no Settings rows stands still at once (after `quiet`). */
async function rowsSettled(app, quiet = 800, most = 15_000) {
  const end = Date.now() + most;
  let last = await app.run(ROWS);
  let since = Date.now();
  while (Date.now() - since < quiet) {
    if (Date.now() > end) throw new Error(`the page's rows never stood still for ${quiet}ms: ${last}`);
    await wait(100);
    const now = await app.run(ROWS);
    if (now !== last) (last = now, (since = Date.now()));
  }
  return last;
}
const ONLY = process.env.SETTINGS_SHOTS_ONLY ?? "";
/** Put in each new document: the page's ask for the record's list (`settings()`) held on its way to the worker until
 *  `__releaseSettings()`, so General's first frames, before its answers, can be drawn. The app is not changed. */
const HOLD = `(() => {
  const post = Worker.prototype.postMessage;
  const held = [];
  window.__releaseSettings = () => { for (const [w, a] of held.splice(0)) post.apply(w, a); return true; };
  Worker.prototype.postMessage = function (m, ...rest) {
    if (m && m.op === 'get' && m.ask && m.ask.what === 'settings') return void held.push([this, [m, ...rest]]);
    return post.call(this, m, ...rest);
  };
})()`;
const shots = [];
// What did not draw as it should: said at the end, and the run exits 1, so a picture of the wrong frame never passes.
const missed = [];
// The pictures carried as thumbnails too (by name), when asked.
const KEY = new Set([
  "desk-dark-project",
  "desk-light-project",
  "desk-dark-general",
  "desk-light-notifications",
  "desk-dark-places",
  "desk-dark-integrations",
  "desk-light-sandboxes",
  "desk-light-models",
  "desk-dark-devices",
  "desk-dark-hover-help",
  "tablet-dark-project",
  "phone-dark-project",
]);

async function session(app, finger) {
  const base = `http://127.0.0.1:${app.port}/`;
  const go = async (mode, hash, ready) => {
    await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}${hash}` });
    await app.until(`document.documentElement.dataset.mode === ${J(mode)} && (${ready})`, 20_000).catch(() => missed.push(`not ready: ${mode} ${hash}`));
    // Drawn once its rows stand still (at least 800 ms), so a picture, or General's Help-mark row measured for the
    // hover shots, is never of rows still moving.
    await rowsSettled(app).catch((e) => missed.push(`not settled: ${mode} ${hash}: ${e.message}`));
  };
  const shot = async (name, w, h) => {
    const path = `${out}/${name}.png`;
    await app.shot(path);
    shots.push(path);
    if (thumbs && KEY.has(name)) {
      const scale = w > 1000 ? 0.42 : 0.36;
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 42, clip: { x: 0, y: 0, width: w, height: h, scale } });
      (await import("node:fs")).writeFileSync(`${thumbs}/${name}.jpg`, Buffer.from(g.data, "base64"));
    }
  };
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
  const project = app.world.projects[0];
  const harness = await app.run(`(__pill.the().list({ kind: "harness" }) ?? []).map((k) => __pill.the().row("harness", k)?.name).filter(Boolean)[0] ?? null`);
  if (!harness) missed.push("the demo has no harness: Models not drawn");
  const workspace = [
    ["general", "#/settings/general", `${usTitle} === 'General'`],
    ["agents", "#/settings/agents", `${usTitle} === 'Agents' && !!document.querySelector('.main .us-page .us-rows > li > .us-row')`],
    ["notifications", "#/settings/notifications", `${usTitle} === 'Notifications'`],
    ["places", "#/settings/places", `${usTitle} === 'Places'`],
    ["integrations", "#/settings/integrations", `${usTitle} === 'Integrations'`],
    ["sandboxes", "#/settings/places/sandboxes", `!!document.querySelector('.us-page .us-col')`],
    ["devices", "#/settings/devices", `${usTitle} === 'Devices'`],
    ...(harness ? [["models", `#/settings/models/${harness}`, `!!document.querySelector('.us-page .hx-page')`]] : []),
  ];
  if (ONLY === "general") return general(app, finger, go, shot);
  const projectPage = ["project", `#/settings/projects/${project}`, `!!document.querySelector('.pjp #pj-n')`];
  const views = finger
    ? [
        [834, 1194, "tablet", ["ink", "paper"]],
        [390, 844, "phone", ["ink"]],
      ]
    : [[1440, 900, "desk", ["ink", "paper"]]];
  for (const [w, h, where, modes] of views) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const look = mode === "ink" ? "dark" : "light";
      await go(mode, projectPage[1], projectPage[2]);
      await shot(`${where}-${look}-project`, w, h);
      // The page's lower half too: its places and Pause, Stop and Archive.
      await app.run(`(() => { document.querySelector('.pjp .ppl, .pjp .pjlife')?.scrollIntoView({ block: 'center' }); return true; })()`);
      await wait(300);
      await shot(`${where}-${look}-project-lower`, w, h);
      if (where === "phone" || (where === "tablet" && mode === "paper")) continue;
      for (const [name, hash, ready] of workspace) {
        await go(mode, hash, ready);
        await shot(`${where}-${look}-${name}`, w, h);
      }
    }
  }
  if (finger) return;
  // The pointer on a General row, its Help tip open: the soft fill reaching past the row, the tip over the rows below.
  await go("ink", "#/settings/general", `${usTitle} === 'General'`);
  const at = await app.run(`(() => {
    const h = [...document.querySelectorAll('.us-page .us-row-nb > .inf.us-help')].find((e) => e.getClientRects().length);
    h?.scrollIntoView({ block: 'center' });
    const row = h?.closest('.us-row');
    if (!row) return null;
    const r = row.getBoundingClientRect(), b = h.getBoundingClientRect();
    return { x: r.left + r.width * 0.6, y: r.top + r.height / 2, hx: b.left + b.width / 2, hy: b.top + b.height / 2 };
  })()`);
  if (!at) {
    missed.push("no General row with a Help mark in the window: the hover shots not drawn");
    return;
  }
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.hx, y: at.hy });
  await app.until(`[...document.querySelectorAll('.us-tip')].some((e) => e.getClientRects().length)`, 5_000).catch(() => missed.push("the Help tip did not open on hover"));
  await wait(400);
  await shot("desk-dark-hover-help", 1440, 900);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await wait(600);
  await shot("desk-dark-hover-row", 1440, 900);
}

/** General alone: settled in each frame and look, then its flat bars on a cold load with the list's ask held. */
async function general(app, finger, go, shot) {
  const ready = `${usTitle} === 'General' && !!document.querySelector('.main .us-page .us-rows > li > .us-row')`;
  const views = finger
    ? [
        [834, 1194, "tablet", ["ink", "paper"], []],
        [390, 844, "phone", ["ink", "paper"], ["ink"]],
      ]
    : [[1440, 900, "desk", ["ink", "paper"], ["ink", "paper"]]];
  for (const [w, h, where, modes, waits] of views) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      await go(mode, "#/settings/general", ready);
      await shot(`${where}-${mode === "ink" ? "dark" : "light"}-general`, w, h);
    }
    for (const mode of waits) {
      const name = `${where}-${mode === "ink" ? "dark" : "light"}-general-wait`;
      const { identifier } = await app.send("Page.addScriptToEvaluateOnNewDocument", { source: HOLD });
      try {
        // An address of its own, so the load of General is a new document (its list not read yet in this page).
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&cold=${Date.now()}#/settings/general` });
        const waiting = await app
          .until(`document.documentElement.dataset.mode === ${J(mode)} && ${usTitle} === 'General' && !!document.querySelector('.main .us-page .us-gen-wait .u-sk')`, 20_000)
          .then(() => true, () => false);
        if (!waiting) missed.push(`${name}: General's flat bars never drawn`);
        else {
          await shot(name, w, h);
          const still = await app.run(`!!document.querySelector('.main .us-page .us-gen-wait') && !document.querySelector('.main .us-page .us-rows > li > .us-row')`);
          if (!still) missed.push(`${name}: the rows came in before the picture was taken (the hold ran out)`);
        }
      } finally {
        await app.run(`(window.__releaseSettings?.(), true)`).catch(() => {});
        await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
      }
      // Released: the page draws whole.
      await app.until(ready, 15_000).catch(() => missed.push(`${name}: General not drawn once released`));
    }
  }
}

const mouse = await openApp({ width: 1440, height: 900, hover: true });
try {
  await session(mouse, false);
} finally {
  await mouse.close();
}
const finger = await openApp({ width: 834, height: 1194 });
try {
  await session(finger, true);
} finally {
  await finger.close();
}
console.log(J(shots, null, 1));
if (missed.length) {
  console.error(`settings-lineless-shots: ${missed.length} not drawn as it should be:\n${missed.join("\n")}`);
  process.exit(1);
}
