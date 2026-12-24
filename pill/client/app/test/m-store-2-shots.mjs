// Screenshots of Wave M-Store-2's surfaces, for the UI Quality Gate's Layer 2/3: Dark and Light at 1440x900 (mouse),
// 834x1194 and 390x844 (finger), with the iOS app stood in. Settings, General (About and the sign-out at its foot,
// and the confirm), this device's page under Devices, the Antigravity harness page (no suspension warning), and the
// sign-in page with pill.dev's links at its foot.
//   node test/m-store-2-shots.mjs [out dir]     (a release pill-hub built, CHROME set)
import { mkdirSync } from "node:fs";
import { openApp } from "./browser.mjs";

const out = process.argv[2] ?? "/tmp/m-store-2-shots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
  // A phone held sideways: the shortest frame the sign-in page has, its foot under the form, never over it.
  [844, 390, true],
];
const IOS = `(() => {
  const vault = () => JSON.parse(localStorage.getItem("__test.vault") ?? "{}");
  const plugin = {
    vaultGet: async ({ key }) => ({ value: vault()[key] ?? null }),
    vaultSet: async ({ key, value }) => (localStorage.setItem("__test.vault", JSON.stringify({ ...vault(), [key]: value })), {}),
    vaultDelete: async ({ key }) => { const v = vault(); delete v[key]; localStorage.setItem("__test.vault", JSON.stringify(v)); return {}; },
    pushUnregister: async () => ({}),
    pushPermission: async () => ({ state: "prompt" }),
    biometricsAvailable: async () => ({ kind: "face" }),
    biometricsAuthenticate: async () => ({ ok: false }),
    qrScan: async () => ({ text: null }),
    keyboardInset: async () => ({ height: 0 }),
    appUrlOpen: async () => ({ url: null }),
    quickAnswersTake: async () => ({ answers: [] }),
    getPendingShare: async () => ({ share: null }),
    addListener: () => ({ remove() {} }),
  };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", registerPlugin: () => plugin };
})()`;
const usTitle = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
const shots = [];
const misses = [];

const app = await openApp();
try {
  const base = `http://127.0.0.1:${app.port}/`;
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
  const device = await app.run(`__pill.the().status.device`);
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: IOS });
  // A query of its own each time: a navigation that only changes the fragment loads nothing, so the stand-in would
  // never run (and a page left on the sign-in page would stay there).
  let loads = 0;
  const go = async (mode, hash, ready, ms = 20_000) => {
    await app.send("Page.navigate", { url: `${base}?ms2=${++loads}&mode=${mode}${hash}` });
    await app.until(ready, ms).catch(() => misses.push(`not ready: ${hash} (${ready})`));
    await wait(900);
  };
  const shot = async (name) => {
    const path = `${out}/${name}.png`;
    await app.shot(path);
    shots.push(path);
  };
  const into = (sel) => app.run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e?.scrollIntoView({ block: 'center' }); return !!e; })()`);

  for (const mode of ["ink", "paper"]) {
    for (const [w, h, finger] of VIEWPORTS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: w <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await app.send("Emulation.setEmulatedMedia", { features: finger ? [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] : [] });
      const at = `${mode === "ink" ? "dark" : "light"}-${w}x${h}`;
      // A page load each time: the stand-in runs before the app does.
      await go(mode, "#/settings/general", `${usTitle} === 'General' && !!window.Capacitor && !!document.querySelector('[data-sign-out-here]')`);
      await shot(`${at}-1-general-top`);
      if (!(await into("section[data-sec-name=About]"))) misses.push(`${at}: no About`);
      await wait(300);
      await shot(`${at}-2-general-about-sign-out`);
      await app.run(`(document.querySelector('[data-sign-out-here] button')?.click(), true)`);
      await app.until(`!!document.querySelector('.u-confirm')`, 5_000).catch(() => misses.push(`${at}: no confirm`));
      await wait(500);
      await shot(`${at}-3-sign-out-confirm`);
      await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
      await go(mode, `#/settings/devices/${device}`, `!!document.querySelector('[data-sign-out-here]')`);
      await shot(`${at}-4-devices-this-device`);
      await go(mode, "#/settings/models/antigravity", `!!document.querySelector('.us-page .hx-page')`);
      await shot(`${at}-5-antigravity`);
      // Signed out for a moment: the hub put aside (and put back after), as the phone app at first launch.
      await app.run(`(sessionStorage.setItem("ms2.hub", localStorage.getItem("pill.hub") ?? ""), sessionStorage.setItem("ms2.vault", localStorage.getItem("__test.vault") ?? "{}"), localStorage.removeItem("pill.hub"), localStorage.removeItem("__test.vault"), true)`);
      try {
        await go(mode, "", `!!document.querySelector('.gate .gc') && !!document.querySelector('.gate .gft')`);
        await shot(`${at}-6-sign-in`);
      } finally {
        await app.run(`(() => { const h = sessionStorage.getItem("ms2.hub"); if (h) localStorage.setItem("pill.hub", h); localStorage.setItem("__test.vault", sessionStorage.getItem("ms2.vault") ?? "{}"); return true; })()`);
      }
    }
  }
} finally {
  await app.close();
}
console.log(JSON.stringify({ shots: shots.length, misses }, null, 1));
if (misses.length) process.exitCode = 1;
