// Screenshots of Mobile M5's surfaces, for a look (the UI Quality Gate's Layer 3): in Dark and in Light, at 1440x900
// (mouse), 834x1194 and 390x844 (finger). Settings' list of areas, Notifications (quiet hours on), a device's and a
// project's own choices (the project one with Can notify you off), the project's settings, and on the phone and tablet
// the iOS app stood in (a `PillNative` that offers Face ID): General with App lock, the lock itself, and the sign-in
// page with Scan QR code. Another device's page too (3b) when the demo has one.
//   node test/notifications-shots.mjs [out dir]     (a release pill-hub built, CHROME set)
import { mkdirSync } from "node:fs";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/m5-screenshots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
];
/** The iOS app as the page sees it: Capacitor's global and a `PillNative` with Face ID that never unlocks. */
const IOS = `(() => {
  const plugin = {
    biometricsAvailable: async () => ({ kind: "face" }),
    biometricsAuthenticate: async () => ({ ok: false }),
    pushPermission: async () => ({ state: "prompt" }),
    qrScan: async () => ({ text: null }),
    keyboardInset: async () => ({ height: 0 }),
    appUrlOpen: async () => ({ url: null }),
    quickAnswersTake: async () => ({ answers: [] }),
    getPendingShare: async () => ({ share: null }),
    addListener: () => ({ remove() {} }),
  };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", registerPlugin: () => plugin };
})();`;
const usTitle = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
/** Scrolls the Notifications page until its Devices section is at the top of what scrolls it; true when it moved. */
const FOOT = `(() => {
  const head = [...document.querySelectorAll('.us-page h2, .us-page h3, .us-page [role=heading]')].find((e) => e.textContent.trim() === 'Devices');
  if (!head) return false;
  let el = head.parentElement;
  while (el && el !== document.documentElement) {
    const o = getComputedStyle(el).overflowY;
    if ((o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight + 1) break;
    el = el.parentElement;
  }
  const s = el && el !== document.documentElement ? el : document.scrollingElement;
  const before = s.scrollTop;
  head.scrollIntoView({ block: 'start' });
  if (s.scrollTop === before) s.scrollTop = s.scrollHeight;
  return s.scrollTop !== before;
})()`;
const shots = [];

const app = await openApp();
try {
  const base = `http://127.0.0.1:${app.port}/`;
  const go = async (mode, hash, ready, ms = 20_000) => {
    await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}${hash}` });
    await app.until(ready, ms).catch(() => console.error(`not ready: ${hash} (${ready})`));
    await wait(900);
  };
  /** The page loaded again (a hash alone changing reloads nothing), then waited for. */
  const reload = async (ready, ms = 20_000) => {
    await app.send("Page.reload", { ignoreCache: false });
    await app.until(ready, ms).catch(() => console.error(`not ready after reload (${ready})`));
    await wait(900);
  };
  const shot = async (name) => {
    const path = `${out}/${name}.png`;
    await app.shot(path);
    shots.push(path);
  };
  // What the pages show: quiet hours on, a device of its own choosing, a project that may not notify.
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
  const device = await app.run(`__pill.the().status.device`);
  const projects = await app.run(`new Promise((done) => { const off = __pill.the().watchList({ kind: "project" }, (keys) => { if (keys.length) { off(); done(keys); } }); setTimeout(() => done([]), 5000); })`);
  const prj = projects[0];
  if (!prj) throw new Error("the demo has no project");
  await app.run(`(async () => {
    const p = __pill.the();
    await p.send("member.set_notification_prefs", { quiet_hours: { enabled: true, start_minute: 1320, end_minute: 420, timezone: "Asia/Dubai", allow_blocking_asks: true }, categories: { task_done: true }, device_overrides: { ${J(device)}: { categories: { agent_pings: false } } } }).answer;
    await p.send("project.set_notifications", { project: ${J(prj)}, can_notify: false }).answer;
    return true;
  })()`);

  for (const mode of ["ink", "paper"]) {
    for (const [w, h, finger] of VIEWPORTS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: w <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      const at = `${mode === "ink" ? "dark" : "light"}-${w}x${h}`;
      await go(mode, "#/settings", w <= 600 ? `!!document.querySelector('.us-root')` : `!!document.querySelector('.us-side')`);
      await shot(`${at}-1-settings`);
      await go(mode, "#/settings/notifications", `${usTitle} === 'Notifications'`);
      await shot(`${at}-2-notifications`);
      // The page's foot (Devices, Projects): the Devices heading scrolled to the top of whatever scrolls it, and the
      // scroll checked to have moved, so this is never the top of the page again.
      const moved = await app.run(FOOT);
      if (!moved) console.error(`${at}: the Notifications page did not scroll to its foot`);
      await wait(300);
      await shot(`${at}-2b-notifications-foot`);
      // Another device of this member's, if the demo has one: its page names it, not "this device".
      const others = await app.run(`[...document.querySelectorAll('[data-detail-key^="notify-device:"]')].map((e) => e.getAttribute('data-detail-key').slice(14)).filter((id) => id !== ${J(device)})`);
      await go(mode, `#/settings/notifications/devices/${device}`, `!!${usTitle} && ${usTitle} !== 'Notifications'`);
      await shot(`${at}-3-notifications-device`);
      if (others?.length) {
        await go(mode, `#/settings/notifications/devices/${others[0]}`, `!!${usTitle} && ${usTitle} !== 'Notifications'`);
        await shot(`${at}-3b-notifications-other-device`);
      } else console.error(`${at}: no other device of this member's in the demo: 3b skipped`);
      await go(mode, `#/settings/notifications/projects/${prj}`, `!!${usTitle} && ${usTitle} !== 'Notifications'`);
      await shot(`${at}-4-notifications-project`);
      await go(mode, `#/settings/projects/${prj}`, `!!document.querySelector('.pjp #pj-n')`);
      await app.run(`(() => { document.querySelector('.pjp #pj-n')?.scrollIntoView({ block: 'start' }); return true; })()`);
      await wait(300);
      await shot(`${at}-5-project-settings`);
      if (!finger) continue;
      // The iOS app stood in: General with App lock, the lock, and the sign-in page with Scan QR code.
      const { identifier } = await app.send("Page.addScriptToEvaluateOnNewDocument", { source: IOS });
      try {
        // A hash alone changing loads nothing, so the stand-in would never run: the page loaded again under it.
        await go(mode, "#/settings/general", `${usTitle} === 'General'`);
        await reload(`${usTitle} === 'General' && !!window.Capacitor && [...document.querySelectorAll('.us-row-n')].some((e) => e.textContent.trim() === 'App lock')`);
        const lockRow = await app.run(`(() => { const r = [...document.querySelectorAll('.us-row-n')].find((e) => e.textContent.trim() === 'App lock'); r?.scrollIntoView({ block: 'center' }); return !!r; })()`);
        if (!lockRow) console.error(`${at}: no App lock row on General`);
        await wait(300);
        await shot(`${at}-6-general-app-lock`);
        await app.run(`(localStorage.setItem("pill.appLock", "1"), true)`);
        // Drawn over the whole screen, not merely in the page somewhere below it.
        await reload(`(() => { const r = document.querySelector('.alk')?.getBoundingClientRect(); return !!r && r.top === 0 && r.height >= innerHeight - 1 && getComputedStyle(document.querySelector('.alk')).position === 'fixed'; })()`);
        await shot(`${at}-6b-app-lock-screen`);
        await app.run(`(localStorage.removeItem("pill.appLock"), true)`);
        // Signed out for a moment: the hub this screen holds put aside (and put back after), and the demo hub's
        // `/pill.json` held back, so the page has no hub to sign in to by itself, as the phone app at first launch.
        await app.run(`(sessionStorage.setItem("m5.hub", localStorage.getItem("pill.hub") ?? ""), localStorage.removeItem("pill.hub"), true)`);
        await app.send("Network.enable", {});
        await app.send("Network.setBlockedURLs", { urls: ["*/pill.json*"] });
        await reload(`!!document.querySelector('.gate .gc')`);
        await shot(`${at}-7-sign-in-connect-only`);
      } finally {
        await app.send("Network.setBlockedURLs", { urls: [] }).catch(() => {});
        await app.run(`(() => { const h = sessionStorage.getItem("m5.hub"); if (h) localStorage.setItem("pill.hub", h); return true; })()`).catch(() => {});
        await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
        await app.send("Page.navigate", { url: base });
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000).catch(() => {});
      }
    }
  }
  console.log(J(shots, null, 1));
} finally {
  await app.close();
}
