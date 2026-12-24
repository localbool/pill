// Pictures, and the live check, of itm_01MAHVRTAR0Q0ZHPH2RQSDXEXJ: a channel's "Runs on". A real hub running the demo's
// iMessage channel, at a computer's 1440x900 with a mouse, a tablet's 834x1194 and a phone's 390x844 with a finger, in
// Ink (dark) and Paper (light). Whether the hub runs the channel is asked of its webhook address (401 to a wrong secret
// while it runs, 404 once it does not).
//
//   on-hub     A channel on the hub: Connected, and no Runs on.
//   elsewhere  The same channel set to another machine (as an older version could): it stops, reads Needs
//              attention with why and "Run on the hub", and Runs on offers that machine and The hub alone.
//   setup      The same page on a phone, scrolled to its Runs on row, clear of the dock.
//   list       The Assistant's channels while it is set there: the row reads Needs attention.
//
// Then "Run on the hub" is pressed, and the channel runs again. Anything found is in notes.json and the script exits 1.
//
//   CHROME=… node test/channel-runs-on-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { channelPlacedBefore } from "./channel-placed-before.mjs";
import { rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "channel-runs-on-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];
const REASON = (machine) => `Stopped: set to ${machine}. Channels run only on the hub.`;
const notes = [];
const screens = [];

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    const hub = app.hub;
    const hook = async () => (await fetch(`http://${readFileSync(join(hub, "hooks.addr"), "utf8").trim()}/hooks/iMessage`, { method: "POST", headers: { "content-type": "application/json", "x-secret": "not-it" }, body: "{}" })).status;
    const answers = async (what, code) => {
      let got;
      for (const end = Date.now() + 20_000; Date.now() < end; await wait(200)) if ((got = await hook()) === code) return;
      notes.push(`${d.name}: ${what}: the channel's address answers ${got}, not ${code}`);
    };
    const studio = rows(hub, "node").find((n) => !n.revoked && /studio/i.test(n.name));
    const place = rows(hub, "place").find((p) => p.node === studio?.id);
    if (!place) throw new Error("the demo has no place on Studio server");

    const read = () =>
      app.run(`(() => {
        const t = (q) => document.querySelector(q)?.textContent.trim() ?? null;
        const s = document.querySelector('.asx select[aria-label$=" runs on"]');
        return { state: t('.asx .lnhs'), why: t('.asx .lnfault p'), button: t('.asx .lnfault button'), chosen: s?.selectedOptions[0]?.textContent.trim() ?? null, options: s && [...s.options].map((o) => o.textContent.trim()) };
      })()`);
    const settled = async (want) => {
      let got;
      for (const end = Date.now() + 15_000; Date.now() < end; await wait(200)) if (J((got = await read())) === J(want)) return got;
      return got;
    };
    const shot = async (scene, want, got) => {
      for (const m of MODES) {
        await app.run(`(() => { document.documentElement.dataset.mode = ${J(m.mode)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m.mode)})); return true; })()`);
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(true))))`);
        await wait(400);
        const bad = [];
        if (J(got) !== J(want)) bad.push(`reads ${J(got)}, not ${J(want)}`);
        if (await app.run(`document.documentElement.scrollWidth > innerWidth + 1`)) bad.push("the page scrolls sideways");
        const file = `${scene}-${d.name}-${m.name}.png`;
        await app.shot(join(out, file));
        screens.push({ file, got, bad });
        if (bad.length) notes.push(`${file}: ${bad.join("; ")}`);
        console.log(`SHOT ${file} ${J(got)}${bad.length ? ` BAD ${J(bad)}` : ""}`);
      }
    };
    const HUBS = { state: "Connected", why: null, button: null, chosen: null, options: null };
    const AWAY = { state: "Needs attention", why: REASON(place.name), button: "Run on the hub", chosen: place.name, options: ["The hub", place.name] };
    const open = (sel) => app.run(`(__pill.go({ project: null, screen: { kind: 'assistant', tab: 'lines'${sel ? `, sel: ${J(sel)}` : ""} } }), true)`);

    await open("line:iMessage");
    await app.until(`!!document.querySelector('.asx [aria-label="Message your assistant on iMessage"]')`, 20_000);
    await answers("on the hub", 401);
    await shot("on-hub", HUBS, await settled(HUBS));

    channelPlacedBefore(hub, "iMessage", place.id);
    await answers(`set to ${place.name}`, 404);
    await shot("elsewhere", AWAY, await settled(AWAY));
    if (d.name === "phone") {
      const ROW = `document.querySelector('.asx select[aria-label$=" runs on"]')`;
      await app.run(`(${ROW}.scrollIntoView({ block: 'center' }), true)`);
      await wait(400);
      // What a finger would meet at the row's middle is the row itself, not the dock or the bar over it.
      const clear = await app.run(`(() => { const s = ${ROW}, b = s.getBoundingClientRect(), x = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.top >= 0 && b.bottom <= innerHeight && !!x && (s.contains(x) || x.contains(s)); })()`);
      if (!clear) notes.push("phone: the Runs on row is not clear in the setup picture");
      await shot("setup", AWAY, await read());
    }

    await open(null);
    const ROW = `document.querySelector('.asx .chrow[data-id="line:iMessage"]')`;
    await app.until(`!!${ROW}`, 15_000);
    await shot("list", "Needs attention", await app.run(`${ROW}.dataset.state`));

    await open("line:iMessage");
    await app.until(`!!document.querySelector('.asx .lnfault button')`, 15_000);
    await app.run(`(document.querySelector('.asx .lnfault button').click(), true)`);
    const back = await settled(HUBS);
    if (J(back) !== J(HUBS)) notes.push(`${d.name}: after Run on the hub the page reads ${J(back)}`);
    if (rows(hub, "channel").find((c) => c.name === "iMessage")?.place) notes.push(`${d.name}: after Run on the hub the channel still has a place`);
    await answers("after Run on the hub", 401);
  } catch (e) {
    notes.push(`${d.name}: ${String(e?.stack ?? e).slice(0, 1200)}`);
    await app.shot(join(out, `error-${d.name}.png`)).catch(() => {});
  } finally {
    await app.close();
  }
}
const all = DEVICES.length * MODES.length * 3 + MODES.length;
if (screens.length !== all) notes.push(`${screens.length} pictures, not ${all}`);
writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(notes.length ? `NOTES ${J(notes, null, 2)}` : `${screens.length} pictures in ${out}, nothing found`);
process.exit(notes.length ? 1 : 0);
