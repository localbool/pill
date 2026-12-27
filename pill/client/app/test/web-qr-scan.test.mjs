// The sign-in page's camera in a browser (`home/WebQrScanner.tsx`), in the real app on a page with no hub behind it, with
// a drawn camera (`scan-camera.mjs`): nothing of it is fetched or asked for before the press; a code is read on this
// device by the app's own decoder and by the browser's; and however it ends, no track is left on. What is said of a code
// that is no pairing link and of one that can't be used from here, of a camera refused or not there, and where the focus
// goes. The apps' own scanner is `start.test.mjs`'s; the words, `web-qr-read.test.mjs`'s.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { camera } from "./scan-camera.mjs";

const J = JSON.stringify;
const KEY = "hpk_0123456789abcdef0123";
const CODES = camera({ pair: `https://pill.invalid/#k=${KEY}&t=pt_scanned`, other: "https://example.com/menu", near: `http://192.168.1.20:7420/#k=${KEY}&t=pt_near` });
const button = (words) => `[...document.querySelectorAll('.gate button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === ${J(words)})`;
const press = (words) => `(() => { const b = ${button(words)}; b?.focus(); b?.click(); return !!b; })()`;
const buttons = `[...document.querySelectorAll('.gate .gc button')].map((b) => b.textContent.trim())`;
const LIVE = `!!document.querySelector('.scn[open] .scn-v[data-live]')`;
const GONE = `!document.querySelector('.scn')`;
const cam = `({ asked: __cam.asked.length, given: __cam.given, live: __cam.live })`;
const focused = `(document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent.trim())`;
const step = (what) => console.log(`step: ${what}`);

const stop = new AbortController();
let app;
before(async () => {
  app = await openApp({ gate: true, signal: stop.signal });
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: CODES });
});
after(async () => {
  await app?.close();
  stop.abort();
});

/** The sign-in page anew, with nothing left of the one before. */
async function page(query = "") {
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${query}` });
  await app.until(`!!document.querySelector('.gate form')`, 30_000);
}
const key = async (k) => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: { Escape: 27, Tab: 9, Enter: 13 }[k], ...(k === "Enter" && type === "keyDown" ? { text: "\r" } : {}) });
};
const rest = (ms) => new Promise((r) => setTimeout(r, ms));
const mouse = async ({ x, y }, clickCount = 1) => {
  for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount });
};
const finger = async ({ x, y }) => {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
/** `use` in a window of this size, a finger's or a mouse's, with an iPhone's own insets (`safe`); as it was after. */
async function sized([width, height, touch, safe = {}], use) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
  await app.send("Emulation.setSafeAreaInsetsOverride", { insets: Object.fromEntries(Object.entries(safe).flatMap(([k, v]) => [[k, v], [`${k}Max`, v]])) }).catch(() => {});
  try {
    await use();
  } finally {
    await app.send("Emulation.setSafeAreaInsetsOverride", { insets: {} }).catch(() => {});
    await app.send("Emulation.setEmulatedMedia", { features: [] });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.send("Emulation.clearDeviceMetricsOverride");
  }
}
const SMALL = [320, 568, true, { top: 20 }];
const LANDSCAPE = [844, 390, true, { right: 59, bottom: 21, left: 59 }];
/** Every click the page hears from now on: what it is on, when, and whether it was let go of. */
const HEAR = `(window.__clicks = [], window.addEventListener('click', (e) => __clicks.push({ e, on: e.target.closest?.('button, a')?.textContent.trim() ?? '', at: e.timeStamp, key: !e.detail }), true), true)`;
const heard = `__clicks.map(({ e, on, at, key }) => ({ on, at, key, dropped: e.defaultPrevented }))`;

test("the field stays first, a scan under it; nothing of the camera is fetched or asked for before the press", async () => {
  await page("?cam=back&see=");
  assert.deepEqual(await app.run(buttons), ["Continue", "Scan QR code"]);
  assert.ok(await app.run(`document.querySelector('.gate .gc .btn.pri').textContent.trim() === 'Continue' && !!document.querySelector('.gate input')`));
  const fetched = `performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /WebQrScanner|decode/i.test(n)).length`;
  assert.equal(await app.run(fetched), 0);
  assert.deepEqual(await app.run(cam), { asked: 0, given: 0, live: 0 });
  await app.run(press("Scan QR code"));
  await app.until(LIVE);
  assert.ok((await app.run(fetched)) > 0, "a chunk of its own");
  assert.deepEqual(await app.run(`__cam.asked.map((c) => [c.audio, c.video.facingMode])`), [[false, { ideal: "environment" }]], "the camera facing away, and no sound");
  // A modal of its own, named and described, over a page that takes no focus.
  assert.deepEqual(await app.run(`(() => { const d = document.querySelector('.scn'); return [d.matches(':modal'), d.getAttribute('role'), d.getAttribute('aria-modal'), document.getElementById(d.getAttribute('aria-labelledby')).textContent, d.contains(document.activeElement)]; })()`), [true, "dialog", "true", "Scan QR code", true]);
  assert.equal(await app.run(`!!${button("Flip camera")}`), false, "one camera: nothing to flip to");
});

test("a pairing code is read on this device by the app's own decoder, the camera is off, and the link pairs", async () => {
  await page("?cam=back");
  assert.equal(await app.run(`'BarcodeDetector' in window`), false);
  await app.run(`(window.__sent = [], navigator.sendBeacon = (u) => (__sent.push(String(u)), true), true)`);
  await app.run(press("Scan QR code"));
  await app.until(`!!document.querySelector('.gate .gpr')`, 30_000);
  assert.deepEqual(await app.run(cam), { asked: 1, given: 1, live: 0 });
  assert.equal(await app.run(GONE), true);
  // pill.invalid answers nothing: the pairing screen says so, and Cancel is back at the field.
  await app.until(`document.querySelector('#si-e')?.textContent === 'No answer'`, 30_000);
  assert.deepEqual(await app.run(`__sent`), []);
  await app.run(press("Cancel"));
  await app.until(`!!document.querySelector('.gate form')`);
  assert.deepEqual(await app.run(buttons), ["Continue", "Scan QR code"]);
});

test("the browser's own reader is used where there is one, and the app's where that one does not work", async () => {
  await page("?cam=back&see=pair&code=other");
  await app.run(press("Scan QR code"));
  await app.until(`!!document.querySelector('.gate .gpr')`, 15_000);
  assert.equal(await app.run(`performance.getEntriesByType('resource').some((r) => /\\/decode-/.test(r.name))`), false, "the app's decoder is not fetched for it");
  await page("?cam=back&see=broken");
  await app.run(press("Scan QR code"));
  await app.until(`!!document.querySelector('.gate .gpr')`, 30_000);
  assert.equal((await app.run(cam)).live, 0);
});

test("Cancel, Escape and the page hidden or left each end it: every track off, the focus back, what was typed still there", async () => {
  const ends = {
    Cancel: () => app.run(press("Cancel")),
    Escape: () => key("Escape"),
    hidden: () => app.run(`(Object.defineProperty(document, 'hidden', { value: true, configurable: true }), document.dispatchEvent(new Event('visibilitychange')), delete document.hidden)`),
    left: () => app.run(`(window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })), true)`),
  };
  for (const [how, end] of Object.entries(ends)) {
    step(how);
    await page("?cam=back&see=");
    await app.run(`(() => { const i = document.querySelector('.gate input'); i.value = 'hub.example.com'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await app.run(press("Scan QR code"));
    await app.until(LIVE);
    assert.equal((await app.run(cam)).live, 1, how);
    await end();
    await app.until(GONE);
    assert.deepEqual(await app.run(cam), { asked: 1, given: 1, live: 0 }, how);
    assert.equal(await app.run(focused), "Scan QR code", how);
    assert.equal(await app.run(`document.querySelector('.gate input').value`), "hub.example.com", how);
    assert.equal(await app.run(`document.querySelector('.gate .si-n')`), null, `${how}: nothing to say`);
  }
});

test("a double tap on Scan leaves the camera open: its second lands on nothing that gives it up; a later press does", async () => {
  const centre = `(() => { const r = document.querySelector('.scn .si-b').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`;
  // The press has to land within the guard to say anything of it: on a busy machine it may come late, and it is tried again.
  for (let again = 1; ; again++) {
    await page("?cam=back&see=");
    // Its chunk here already, so the scan opens at once.
    await app.run(press("Scan QR code"));
    await app.until(LIVE);
    await key("Escape");
    await app.until(GONE);
    await app.run(`(document.addEventListener('click', (e) => (window.__pushed = e.timeStamp), true), window.__pressed = performance.now(), ${press("Scan QR code")})`);
    await app.until(`!!document.querySelector('.scn[open]')`);
    await mouse(await app.run(centre));
    const after = await app.run(`window.__pushed - window.__pressed`);
    if (after > 0 && after < 450) break;
    assert.ok(again < 6, "no press landed in time");
  }
  await app.until(LIVE);
  assert.equal((await app.run(cam)).live, 1);
  await rest(600);
  await mouse(await app.run(centre));
  await app.until(GONE);
  assert.equal((await app.run(cam)).live, 0);
});

test("a double tap on Cancel closes the camera and presses nothing under it, wherever its second lands; a key and a later press do", async () => {
  // How far along Cancel it is pressed: what is under it then is the page's own, and not the same in each window.
  for (const [size, along, under] of [
    [[834, 1194, true], 0.5, "Scan QR code"],
    [LANDSCAPE, 0.8, "Scan QR code"],
    [LANDSCAPE, 0.2, "Continue"],
    [[1280, 720, false], 0.5, "Scan QR code"],
    [[1440, 900, false], 0.5, null],
    [[390, 844, true], 0.2, null],
  ]) {
    const what = `${size[0]} x ${size[1]}, ${along}`;
    step(what);
    const push = size[2] ? finger : mouse;
    await sized(size, async () => {
      /** The camera opened, past the guard on its own Cancel, then Cancel pressed: where, and what comes next within the guard. */
      const cancelled = async (then) => {
        for (let again = 1; ; again++) {
          await page("?cam=back&see=");
          await app.run(press("Scan QR code"));
          await app.until(LIVE);
          await rest(600);
          const spot = await app.run(`(() => { const r = document.querySelector('.scn .si-b').getBoundingClientRect(); return { x: Math.round(r.left + r.width * ${along}), y: Math.round(r.top + r.height / 2) }; })()`);
          await app.run(HEAR);
          await push(spot, 1);
          await rest(90);
          await then(spot);
          await app.until(`__clicks.length === 2`);
          const [first, second] = await app.run(heard);
          assert.equal(first.on, "Cancel", what);
          if (second.at - first.at < 450) return second;
          assert.ok(again < 6, "nothing landed in time");
        }
      };
      const second = await cancelled((spot) => push(spot, 2));
      if (under) assert.equal(second.on, under, `${what}: what stands there`);
      assert.deepEqual([second.key, second.dropped], [false, true], what);
      await rest(300);
      assert.deepEqual(await app.run(cam), { asked: 1, given: 1, live: 0 }, what);
      assert.equal(await app.run(`${GONE} && !!document.querySelector('.gate form') && !document.querySelector('.gate button[aria-busy=true]')`), true, what);
      // Not deaf for good.
      await rest(300);
      await push(await app.run(`(() => { const r = ${button("Scan QR code")}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`), 1);
      await app.until(LIVE);
      assert.equal((await app.run(cam)).asked, 2, what);
      if (size[0] !== 1280) return;
      // A key's press is never the second of a double tap: the focus is back on Scan, and Enter there is meant.
      const typed = await cancelled(() => key("Enter"));
      assert.deepEqual([typed.on, typed.key, typed.dropped], ["Scan QR code", true, false]);
      await app.until(`${LIVE} && __cam.asked.length === 2`);
    });
  }
});

test("the page hidden while the scanner is fetched, or before it asks: no camera comes on behind another tab", async () => {
  const turned = (hidden) => `(${hidden ? "Object.defineProperty(document, 'hidden', { value: true, configurable: true })" : "delete document.hidden"}, document.dispatchEvent(new Event('visibilitychange')), true)`;
  await page("?cam=back&see=");
  await app.run(`(window.__opened = 0, new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach((n) => n.matches?.('.scn') && window.__opened++))).observe(document.body, { childList: true, subtree: true }), true)`);
  // In the press's own task, so before its chunk is here.
  await app.run(`(${press("Scan QR code")}, ${turned(true)})`);
  await app.until(`performance.getEntriesByType('resource').some((r) => /WebQrScanner[^/]*\.js/.test(r.name) && r.responseEnd > 0)`);
  await rest(700);
  assert.deepEqual(await app.run(`({ ...${cam}, opened: __opened })`), { asked: 0, given: 0, live: 0, opened: 0 });
  // Back at it: nothing opens by itself, and a press does.
  await app.run(turned(false));
  await rest(300);
  assert.equal(await app.run(`__opened`), 0);
  await app.run(press("Scan QR code"));
  await app.until(LIVE);
  await key("Escape");
  await app.until(GONE);
  // Hidden once it is drawn and before it asked: it asks for none, and goes.
  await app.run(`(Object.defineProperty(document, 'hidden', { get: () => !!document.querySelector('.scn'), configurable: true }), ${press("Scan QR code")})`);
  await app.until(`__opened === 2 && ${GONE}`);
  await rest(200);
  assert.deepEqual(await app.run(cam), { asked: 1, given: 1, live: 0 });
  await app.run(turned(false));
});

test("while the browser asks for the camera, that is said, once it is slow to answer; never where it is allowed already", async () => {
  const words = `(document.querySelector('.scn-v .scn-q')?.textContent ?? '')`;
  await page("?cam=late&see=");
  // From the press, so nothing here is late to see it.
  await app.run(`(window.__asks = [], new MutationObserver(() => { const w = ${words}; if (w !== (__asks.at(-1)?.w ?? '')) __asks.push({ w, at: performance.now() }); }).observe(document.body, { childList: true, subtree: true, characterData: true }), window.__pressed = performance.now(), ${press("Scan QR code")})`);
  await app.until(`${words} === 'Allow the camera in your browser'`);
  assert.ok((await app.run(`__asks[0].at - __pressed`)) >= 600, "a browser quick to answer says nothing");
  await app.run(`(__cam.give(), true)`);
  await app.until(LIVE);
  assert.equal(await app.run(words), "");
  await page("?cam=late&leave=granted&see=");
  await app.run(press("Scan QR code"));
  await app.until(`!!__cam.give && !!document.querySelector('.scn-v > .mks')`);
  await rest(1_200);
  assert.equal(await app.run(words), "", "allowed before: it is only slow");
  await app.run(`(__cam.give(), true)`);
  await app.until(LIVE);
});

test("given up while the browser still asks: the camera it hands over late is let go of as it comes", async () => {
  await page("?cam=late");
  await app.run(press("Scan QR code"));
  await app.until(`!!__cam.give && !!document.querySelector('.scn-v > .mks')`);
  await key("Escape");
  await app.until(GONE);
  await app.run(`(__cam.give(), true)`);
  await app.until(`__cam.given === 1`);
  await app.until(`__cam.live === 0`);
  assert.deepEqual(await app.run(cam), { asked: 1, given: 1, live: 0 });
});

test("a pairing link opened under it takes the page over, and the camera is off", async () => {
  await page("?cam=back&see=");
  await app.run(press("Scan QR code"));
  await app.until(LIVE);
  await app.run(`(location.hash = '#k=${KEY}&t=pt_opened', true)`);
  await app.until(`!!document.querySelector('.gate .gpr')`);
  assert.equal(await app.run(GONE), true);
  assert.equal((await app.run(cam)).live, 0);
});

test("a code that is no pairing link, and one that only works near its computer: said in the words' place, and it looks on", async () => {
  for (const size of [SMALL, LANDSCAPE]) {
    step(`${size[0]} x ${size[1]}: the camera keeps its place, with nothing over it`);
    await sized(size, async () => {
      const stands = `(() => { const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); }; return { camera: box('.scn-v'), cancel: box('.scn .si-b'), words: box('.scn-h') }; })()`;
      await page("?cam=back&see=nothing");
      await app.run(press("Scan QR code"));
      await app.until(LIVE);
      const before = await app.run(stands);
      const line = await app.run(`(() => { const f = document.querySelector('.scn-f'), l = getComputedStyle(f.lastElementChild); return { wide: parseFloat(l.strokeWidth) * f.getScreenCTM().a, effect: l.vectorEffect }; })()`);
      assert.ok(line.wide >= 3 && line.wide <= 6 && line.effect === "none", `the corners are as wide on any screen: ${J(line)}`);
      for (const see of ["other", "near"]) {
        const was = await app.run(`document.querySelector('.scn-s').textContent`);
        await app.run(`(window.__see = ${J(see)}, true)`);
        await app.until(`!['', ${J(was)}].includes(document.querySelector('.scn-s').textContent)`);
        await app.until(`getComputedStyle(document.getElementById('scn-d')).opacity === '0'`);
        assert.deepEqual(await app.run(stands), before, see);
        assert.equal(await app.run(`document.querySelector('.scn-v').contains(document.querySelector('.scn-s')) || document.querySelector('.scn').scrollHeight > document.querySelector('.scn').clientHeight`), false, see);
      }
      assert.match(await app.run(`document.getElementById(document.querySelector('.scn').getAttribute('aria-describedby')).textContent`), /^On a signed-in device, open Settings/, "still its description");
    });
  }
  await page("?cam=back&see=other");
  await app.run(press("Scan QR code"));
  await app.until(`document.querySelector('.scn-s[role=status]')?.textContent.trim() === "That code isn't a pairing link. Try again."`);
  assert.equal((await app.run(cam)).live, 1);
  await app.run(`(window.__see = 'near', true)`);
  await app.until(`document.querySelector('.scn-s').textContent.trim() === 'This code only works on that computer. Choose pill.link there.'`);
  assert.equal(await app.run(`!!document.querySelector('.gate .gpr')`), false, "nothing was tried");
  // Out of sight: no longer said.
  await app.run(`(window.__see = 'nothing', true)`);
  await app.until(`document.querySelector('.scn-s').textContent.trim() === ''`);
  await app.run(`(window.__see = 'pair', true)`);
  await app.until(`!!document.querySelector('.gate .gpr')`);
  assert.equal((await app.run(cam)).live, 0);
});

test("no camera to be had: said on the page, with the field still there; none at all takes the scan away", async () => {
  for (const [how, asked, words, left] of [
    ["denied", 1, "Pill can't use the camera. Allow it in your browser's settings, or paste the pairing link.", ["Continue", "Scan QR code"]],
    ["busy", 1, "Something else is using the camera. Close it and try again.", ["Continue", "Scan QR code"]],
    ["odd", 1, "Couldn't open the camera. Try again, or paste the pairing link.", ["Continue", "Scan QR code"]],
    // Asked for the one facing away, then for any.
    ["none", 2, "This device has no camera to scan with. Paste the pairing link instead.", ["Continue"]],
  ]) {
    step(how);
    await page(`?cam=${how}`);
    await app.run(press("Scan QR code"));
    await app.until(`!!document.querySelector('.gate .si-n')`);
    assert.equal(await app.run(`document.querySelector('.gate .si-n[role=status]').textContent.trim()`), words);
    assert.deepEqual(await app.run(buttons), left, how);
    assert.equal(await app.run(GONE), true);
    assert.deepEqual(await app.run(cam), { asked, given: 0, live: 0 }, how);
    assert.equal(await app.run(`document.activeElement === (${left.length > 1 ? button("Scan QR code") : `document.querySelector('.gate input')`})`), true, how);
  }
  await page("?cam=over&see=");
  await app.run(press("Scan QR code"));
  await app.until(LIVE);
  assert.deepEqual(await app.run(`__cam.asked[1]`), { video: true, audio: false }, "none faces away: any other");
});

test("what the camera said is not said of an address: gone as one is typed, and as one is tried", async () => {
  const note = `document.querySelector('.gate .si-n')?.textContent.trim() ?? null`;
  const denied = async () => {
    await page("?cam=denied");
    await app.run(press("Scan QR code"));
    await app.until(`!!document.querySelector('.gate .si-n')`);
  };
  await denied();
  // Tried as it stands, with nothing typed since.
  await app.run(`(document.querySelector('.gate input').value = '127.0.0.1:1', document.querySelector('.gate form').requestSubmit(), true)`);
  await app.until(`!!document.querySelector('#si-e')`, 30_000);
  assert.equal(await app.run(note), null, "one thing is wrong, and one is said");
  await denied();
  await app.run(`(document.querySelector('.gate input').focus(), true)`);
  await app.send("Input.insertText", { text: "h" });
  await app.until(`!document.querySelector('.gate .si-n')`);
  assert.equal(await app.run(`document.querySelector('.gate input').value`), "h");
});

test("a camera refused in a short window: said in the line under the field, and the page does not scroll for it", async () => {
  for (const size of [SMALL, LANDSCAPE]) {
    step(`${size[0]} x ${size[1]}`);
    await sized(size, async () => {
      const fits = `(() => { const g = document.querySelector('.gate'); const at = (e) => e.getBoundingClientRect(); return { scrolls: g.scrollHeight - g.clientHeight, inPlace: at(document.querySelector('.gate .si-n')).top >= at(document.querySelector('.gate .si-f')).bottom && at(document.querySelector('.gate .si-n')).bottom <= at(${button("Continue")}).top, foot: at(document.querySelector('.gft')).bottom <= innerHeight }; })()`;
      await page("?cam=denied");
      await app.run(press("Scan QR code"));
      await app.until(`!!document.querySelector('.gate .si-n')`);
      assert.deepEqual(await app.run(fits), { scrolls: 0, inPlace: true, foot: true });
    });
  }
});

test("unplugged while it is on: said on the page, and nothing is left on", async () => {
  await page("?cam=back&see=");
  await app.run(press("Scan QR code"));
  await app.until(LIVE);
  await app.run(`(__cam.track.dispatchEvent(new Event('ended')), true)`);
  await app.until(`!!document.querySelector('.gate .si-n')`);
  assert.equal(await app.run(GONE), true);
  assert.equal((await app.run(cam)).live, 0);
});

test("two cameras: Flip asks for the other side with the first one off, and a person sees themselves as in a mirror", async () => {
  await page("?cam=back&cams=2&see=");
  await app.run(press("Scan QR code"));
  await app.until(`!!${button("Flip camera")}`);
  assert.equal(await app.run(`document.querySelector('.scn-v').hasAttribute('data-mirror')`), false);
  // By a key, whose focus stays on it while the other camera opens: it is there, and takes no press until then.
  await app.run(`(window.__flip = ${button("Flip camera")}, window.__off = [], new MutationObserver(() => __off.push(__flip.getAttribute('aria-disabled'))).observe(__flip, { attributes: true, attributeFilter: ['aria-disabled'] }), __flip.focus(), true)`);
  await key("Enter");
  await app.until(`${LIVE} && __cam.asked.length === 2 && !__flip.hasAttribute('aria-disabled')`);
  assert.deepEqual(await app.run(`({ off: __off, same: ${button("Flip camera")} === __flip, focused: document.activeElement === __flip })`), { off: ["true", null], same: true, focused: true });
  assert.deepEqual(await app.run(`__cam.asked[1].video.facingMode`), { exact: "user" });
  assert.deepEqual(await app.run(cam), { asked: 2, given: 2, live: 1 });
  assert.equal(await app.run(`document.querySelector('.scn-v').hasAttribute('data-mirror')`), true);
  await app.run(press("Flip camera"));
  await app.until(`${LIVE} && __cam.asked.length === 3`);
  assert.deepEqual(await app.run(`__cam.asked[2].video.facingMode`), { exact: "environment" });
  await key("Escape");
  await app.until(GONE);
  assert.equal((await app.run(cam)).live, 0);
  // Two a browser gives no id: neither can be asked for, so there is nothing to flip to.
  await page("?cam=back&cams=2&ids=none&see=");
  await app.run(press("Scan QR code"));
  await app.until(LIVE);
  await rest(300);
  assert.equal(await app.run(`!!${button("Flip camera")}`), false);
});

test("no scan is offered while an address is asked, in the desktop app, or on a page the browser gives no camera to", async () => {
  await page("?cam=back&see=");
  await app.run(`(window.fetch = () => new Promise(() => {}), document.querySelector('.gate input').value = '127.0.0.1:1', document.querySelector('.gate form').requestSubmit(), true)`);
  await app.until(`${button("Scan QR code")}?.disabled === true`);
  await app.run(press("Scan QR code"));
  assert.deepEqual(await app.run(cam), { asked: 0, given: 0, live: 0 });
  for (const [what, source] of [
    ["the desktop app, whose shell refuses the camera", `window.__TAURI_INTERNALS__ = { invoke: () => new Promise(() => {}), transformCallback: () => 0, metadata: {} };`],
    ["a page with no camera to give (plain http)", `Object.defineProperty(Navigator.prototype, 'mediaDevices', { get: () => undefined });`],
  ]) {
    step(what);
    const other = await app.page(`http://127.0.0.1:${app.port}/`, { script: source });
    try {
      await other.until(`!!document.querySelector('.gate form')`, 30_000);
      assert.deepEqual(await other.run(buttons), ["Continue"], what);
    } finally {
      await other.close();
    }
  }
});
