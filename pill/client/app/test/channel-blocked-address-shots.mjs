// Pictures, and the live check, of a channel's address Pill blocks (itm_01MAMGR6XVNVJPX30FARZDRF60): the setup wizard
// on a real hub running the built-in Sendblue plugin, its address under "More settings" set to one its permissions do
// not name. The hub's check says `invalid_settings` at `base_url`; the wizard opens More settings, says so at that
// field and puts the focus in it. Never "Sendblue refused these keys": Sendblue was not asked. At a computer's
// 1440x900 with a mouse, a tablet's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper (light).
// On the phone the keyboard then comes up (the window shortened, as Android does): the field and its sentence stay clear
// of the Connect bar. Then a channel saved with that address, on its own page: Needs attention, and "Change web address".
// Last, that page already open as the channel is added (itm_01MAN7FHVSZR8ANN8127HEAY15): it reads Connected, the hub's
// fault arrives, and its button comes to say "Change web address" with nothing pressed. Anything found is in notes.json
// and the script exits 1. `--live`: that part alone, and the page's own check held: passed, it leaves the hub's fault standing;
// an address saved meanwhile is the next one checked.
//
// Needs target/release's pill-hub and pill-sendblue, the client examples the demo runs, and the built app.
//
//   CHROME=… node test/channel-blocked-address-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const LIVE = process.argv.includes("--live");
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "channel-blocked-address-shots");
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
// Nothing listens there: the plugin's proxy answers for it.
const BLOCKED = "http://127.0.0.1:9";
const WANT = { fields: { base_url: "Pill blocks this address for Sendblue. Check it, or leave it empty to use the default." }, under: "", focus: "base_url", open: true, clear: true, wide: false };
const notes = [];
const screens = [];

const FIELD = (name) => `document.querySelector('.uw [data-uw-field="${name}"] input')`;
const READ = `(() => {
  const fields = Object.fromEntries([...document.querySelectorAll('.uw [data-uw-field][data-state="error"]')].map((f) => [f.dataset.uwField, f.querySelector('.u-field-h').textContent.trim()]));
  const at = ${FIELD("base_url")};
  const said = at?.closest('.uw-field').querySelector('.u-field-h');
  // What a finger would meet at the field and at its sentence is them, not the foot or the bar over them.
  const hit = (el, x, y) => { const at = document.elementFromPoint(x, y); return y >= 0 && y <= innerHeight && !!at && (el.contains(at) || at.contains(el)); };
  const seen = (el) => { const b = el.getBoundingClientRect(); const x = b.left + Math.min(b.width / 2, 40); return hit(el, x, b.top + 2) && hit(el, x, b.bottom - 2); };
  return {
    fields,
    under: document.querySelector('.uw .uw-fault')?.textContent.trim() ?? '',
    focus: document.activeElement?.closest('[data-uw-field]')?.dataset.uwField ?? null,
    open: !!at && at.getClientRects().length > 0,
    clear: !!at && seen(at) && seen(said),
    wide: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

const app = await openApp({ width: 1440, height: 900, hover: true, plugins: true });
try {
  const type = async (name, text) => {
    await app.run(`((el) => (el.focus(), el.select(), true))(${FIELD(name)})`);
    await app.send("Input.insertText", { text });
  };
  const size = async (d) => {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.finger });
    await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  };
  for (const d of LIVE ? [] : DEVICES) {
    await size(d);
    for (const m of MODES) {
      const file = `blocked-address-${d.name}-${m.name}.png`;
      try {
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(200);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${m.mode === "paper" ? "?mode=paper" : ""}#/assistant/lines/add-imessage` });
        const PICK = `(document.querySelector('.uw .uw-prov[aria-label="Sendblue"] .uw-prov-go .u-btn') ?? [...document.querySelectorAll('.uw .uw-rows > li')].find((li) => /Sendblue/.test(li.textContent))?.querySelector('button, a'))`;
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m.mode)} && !!${PICK}`, 45_000);
        await app.run(`(${PICK}.click(), true)`);
        await app.until(`!!${FIELD("api_key_id")}`, 15_000);
        // The step moves the focus to its heading two frames after it opens: words typed before that are lost.
        await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
        await type("api_key_id", "demo-key-id");
        await type("api_secret", "demo-secret-key");
        await app.run(`(document.querySelector('.uw .uw-more-f summary, .uw .uw-more-f button').click(), true)`);
        await app.until(`${FIELD("base_url")}?.getClientRects().length > 0`, 5_000);
        await type("base_url", BLOCKED);
        // Closed again: the trouble opens it.
        await app.run(`(document.querySelector('.uw .uw-more-f summary, .uw .uw-more-f button').click(), true)`);
        await wait(400);
        await app.run(`(document.querySelector('.uw .uw-go').click(), true)`);
        await app.until(`!!document.querySelector('.uw [data-uw-field][data-state="error"], .uw .uw-fault')`, 30_000);
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(true))))`);
        await wait(700);
        const got = await app.run(READ);
        const bad = J(got) === J(WANT) ? [] : [`reads ${J(got)}, not ${J(WANT)}`];
        await app.shot(join(out, file));
        screens.push({ file, got, bad });
        if (bad.length) notes.push(`${file}: ${bad.join("; ")}`);
        console.log(`SHOT ${file}${bad.length ? ` BAD ${J(bad)}` : ""}`);
        if (d.name === "phone") {
          await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: 508, screenWidth: d.width, screenHeight: d.height, deviceScaleFactor: 0, mobile: true });
          await wait(1200);
          const up = await app.run(READ);
          const kb = await app.run(`document.documentElement.hasAttribute('data-u-kb')`);
          await size(d);
          if (!kb) notes.push(`${file}: the shell does not take the shortened window for a keyboard`);
          if (J(up) !== J(WANT)) notes.push(`${file}, the keyboard up: reads ${J(up)}, not ${J(WANT)}`);
          console.log(`KEYBOARD ${m.name} kb=${kb} clear=${up.clear}`);
          await wait(600);
        }
      } catch (e) {
        notes.push(`${file}: ${String(e?.stack ?? e).slice(0, 1200)}`);
        await app.shot(join(out, `error-${d.name}-${m.name}.png`)).catch(() => {});
      }
    }
  }

  // Saved with that address: the channel's own page.
  const NAME = "iMessage (front office)";
  // Keys of its own for each: two channels on the same ones is another fault.
  const add = (name, n) => cmd(app.hub, "channel.add", { name, plugin: "dev.pill.sendblue", settings: { base_url: BLOCKED }, secrets: [{ name: "api_key_id", value: `demo-key-id-${n}` }, { name: "api_secret", value: `demo-secret-key-${n}` }], assistant: false });
  if (!LIVE) add(NAME, 2);
  const SAVED = { state: "Needs attention", why: "Pill blocks 127.0.0.1 for this plugin.", button: "Change web address", clear: true, wide: false };
  const PAGE = `(() => {
    const t = (q) => document.querySelector(q)?.textContent.trim() ?? null;
    const b = document.querySelector('.asx .lnfault button');
    const r = b?.getBoundingClientRect();
    const at = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { state: t('.asx .lnhs'), why: t('.asx .lnfault p'), button: t('.asx .lnfault button'), clear: !!at && b.contains(at), wide: document.documentElement.scrollWidth > innerWidth + 1 };
  })()`;
  for (const d of LIVE ? [] : DEVICES.filter((d) => d.name !== "tablet")) {
    await size(d);
    for (const m of MODES) {
      const file = `saved-blocked-address-${d.name}-${m.name}.png`;
      try {
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(200);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${m.mode === "paper" ? "?mode=paper" : ""}#/assistant/lines` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m.mode)} && __pill.the().status.line === 'open' && !!document.querySelector('.asx')`, 45_000);
        // From its row once that says so: opened on the fault.
        await app.until(`document.querySelector(${J(`.asx .chrow[data-id="line:${NAME}"]`)})?.dataset.state === ${J(SAVED.state)}`, 40_000);
        await app.run(`(__pill.go({ project: null, screen: { kind: 'assistant', tab: 'lines', sel: ${J(`line:${NAME}`)} } }), true)`);
        await app.until(`document.querySelector('.asx .lnfault button')?.textContent.trim() === ${J(SAVED.button)} && document.querySelector('.asx .lnhs')?.textContent.trim() === ${J(SAVED.state)}`, 40_000).catch(() => {});
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(true))))`);
        await wait(700);
        const got = await app.run(PAGE);
        const bad = J(got) === J(SAVED) ? [] : [`reads ${J(got)}, not ${J(SAVED)}`];
        await app.shot(join(out, file));
        screens.push({ file, got, bad });
        if (bad.length) notes.push(`${file}: ${bad.join("; ")}`);
        console.log(`SHOT ${file}${bad.length ? ` BAD ${J(bad)}` : ""}`);
      } catch (e) {
        notes.push(`${file}: ${String(e?.stack ?? e).slice(0, 1200)}`);
        await app.shot(join(out, `error-saved-${d.name}-${m.name}.png`)).catch(() => {});
      }
    }
  }

  // The page open first, the channel and then its fault after it. `__said`: each thing the page's head and button read.
  const OPEN = "iMessage (night desk)";
  const WATCH = `(() => {
    const t = (q) => document.querySelector(q)?.textContent.trim() ?? '';
    const said = (window.__said = []);
    const look = () => { const now = t('.asx .lnhs') + '|' + t('.asx .lnfault button'); if (t('.asx .lnhs') && said.at(-1) !== now) said.push(now); };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
    return true;
  })()`;
  for (const d of DEVICES) {
    await size(d);
    for (const m of MODES) {
      const file = `live-blocked-address-${d.name}-${m.name}.png`;
      try {
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(200);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${m.mode === "paper" ? "?mode=paper" : ""}#/assistant/lines` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m.mode)} && __pill.the().status.line === 'open' && !!document.querySelector('.asx')`, 45_000);
        await app.run(`(__pill.go({ project: null, screen: { kind: 'assistant', tab: 'lines', sel: ${J(`line:${OPEN}`)} } }), true)`);
        await wait(500);
        await app.run(WATCH);
        add(OPEN, 3);
        await app.until(`document.querySelector('.asx .lnfault button')?.textContent.trim() === ${J(SAVED.button)} && document.querySelector('.asx .lnhs')?.textContent.trim() === ${J(SAVED.state)}`, 40_000).catch(() => {});
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(true))))`);
        await wait(700);
        const got = await app.run(PAGE);
        const said = await app.run(`window.__said`);
        const bad = J(got) === J(SAVED) ? [] : [`reads ${J(got)}, not ${J(SAVED)}`];
        if (said[0] !== "Connected|") bad.push(`the page was not open before the fault: ${J(said)}`);
        await app.shot(join(out, file));
        screens.push({ file, got, said, bad });
        if (bad.length) notes.push(`${file}: ${bad.join("; ")}`);
        console.log(`SHOT ${file} said ${J(said)}${bad.length ? ` BAD ${J(bad)}` : ""}`);
      } catch (e) {
        notes.push(`${file}: ${String(e?.stack ?? e).slice(0, 1200)}`);
        await app.shot(join(out, `error-live-${d.name}-${m.name}.png`)).catch(() => {});
      }
      try {
        cmd(app.hub, "channel.remove", { channel: OPEN });
      } catch (e) {
        notes.push(`${file}: ${String(e?.message ?? e).slice(0, 400)}`);
      }
    }
  }

  // The page's own check, held at the page: the hub's fault is its own, what the check answers is said here.
  const HOLD = `(() => {
    window.__held = [];
    for (const P of [Worker.prototype, MessagePort.prototype]) {
      const post = P.postMessage;
      P.postMessage = function (...a) {
        const m = a[0];
        if (window.__free || m?.op !== 'cmd' || m.name !== 'channel.check') return post.apply(this, a);
        window.__held.push({ args: m.args, send: () => post.apply(this, a), say: (output) => this.dispatchEvent(new MessageEvent('message', { data: { op: 'answer', answer: { id: m.id, ok: true, rev: 0, output } } })) });
      };
    }
    return true;
  })()`;
  const HEAD = `(document.querySelector('.asx .lnhs')?.textContent.trim() + '|' + document.querySelector('.asx .lnfault p')?.textContent.trim() + '|' + document.querySelector('.asx .lnfault button')?.textContent.trim())`;
  const OTHER = "http://127.0.0.2:9";
  try {
    await size(DEVICES[0]);
    await app.send("Page.navigate", { url: "about:blank" });
    await wait(200);
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/assistant/lines` });
    await app.until(`typeof __pill !== 'undefined' && __pill.the().status.line === 'open' && !!document.querySelector('.asx')`, 45_000);
    await app.run(`(__pill.go({ project: null, screen: { kind: 'assistant', tab: 'lines', sel: ${J(`line:${OPEN}`)} } }), true)`);
    await wait(500);
    await app.run(HOLD);
    const is = async (what, want) => {
      await wait(700);
      const got = await app.run(HEAD);
      if (got !== want) notes.push(`${what}: reads ${J(got)}, not ${J(want)}`);
      console.log(`HELD ${what}: ${got}`);
    };
    const save = async (address) => {
      await app.run(`(document.querySelector(${J(`.asx button[aria-label="Change Sendblue's address"]`)}).click(), true)`);
      await app.until(`!!document.querySelector('[role=dialog] input')`, 10_000);
      await wait(400);
      await app.run(`((el) => (el.focus(), el.select(), true))(document.querySelector('[role=dialog] input'))`);
      await app.send("Input.insertText", { text: address });
      await app.run(`(document.querySelector('[role=dialog] .u-btn.pri').click(), true)`);
      await app.until(`!document.querySelector('[role=dialog] input')`, 15_000);
    };
    // Named, and still so three seconds on: the hub finds the new address wrong by itself too, a new fault the page asks about.
    const names = async (what, address) => {
      const want = `Needs attention|${SAVED.why.replace("127.0.0.1", address)}|${SAVED.button}`;
      let got = "";
      let since = 0;
      for (const end = Date.now() + 45_000; Date.now() < end && !(since && Date.now() - since > 3000); await wait(100)) {
        got = await app.run(HEAD);
        since = got === want ? since || Date.now() : 0;
      }
      if (!since) notes.push(`${what}: reads ${J(got)}, not ${J(want)}`);
      console.log(`HELD ${what}: ${got}`);
    };
    add(OPEN, 4);
    await app.until(`window.__held.length === 1`, 40_000);
    await is("the page's own check out", `Checking|${SAVED.why}|Try again`);
    await app.run(`(window.__held.shift().say({ kind: 'channel_check', ok: true, state: 'ok' }), true)`);
    await is("the page's own check passed", `Needs attention|${SAVED.why}|Try again`);

    // Try again, and the address changed while that check is out.
    await app.run(`(document.querySelector('.asx .lnfault button').click(), true)`);
    await app.until(`window.__held.length === 1`, 10_000);
    await save(OTHER);
    const first = await app.run(`window.__held[0].args.settings.base_url`);
    await app.run(`(window.__held.shift().say({ kind: 'channel_check', ok: false, state: 'invalid', error_kind: 'invalid_settings', reason: 'The old address.', invalid: ['base_url'] }), true)`);
    await app.until(`window.__held.length === 1`, 10_000);
    const next = await app.run(`window.__held[0].args.settings.base_url`);
    if (first !== BLOCKED || next !== OTHER) notes.push(`checked ${J([first, next])}, not ${J([BLOCKED, OTHER])}`);
    console.log(`HELD checked ${J([first, next])}`);
    // The hub's own words for the fault, old or new by now: never the dropped answer's.
    const waits = await app.run(HEAD);
    if (!/^Checking\|Pill blocks 127\.0\.0\.[12] for this plugin\.\|Try again$/.test(waits)) notes.push(`the save's check out: reads ${J(waits)}`);
    // Nothing is held from here on.
    await app.run(`(window.__free = true, window.__held.splice(0).forEach((h) => h.send()), true)`);
    await names("the saved address checked", "127.0.0.2");
    await save("http://127.0.0.3:9");
    await names("an address saved with no check out", "127.0.0.3");
  } catch (e) {
    notes.push(`the held check: ${String(e?.stack ?? e).slice(0, 1200)}`);
    await app.shot(join(out, "error-held.png")).catch(() => {});
  }
} finally {
  await app.close();
}
const all = (LIVE ? DEVICES.length : 2 * DEVICES.length + 2) * MODES.length;
if (screens.length !== all) notes.push(`${screens.length} pictures, not ${all}`);
writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(notes.length ? `NOTES ${J(notes, null, 2)}` : `${screens.length} pictures in ${out}, nothing found`);
process.exit(notes.length ? 1 : 0);
