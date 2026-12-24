// Wave N8 (waves/active #38467, follow-up #41611), iPadOS native ergonomics: the hardware keyboard shortcuts and the trackpad hover lift,
// checked in a real page and pictured for the UI quality gate's Layer 3 pack (engineering/ui-quality-gate), Ink (dark)
// and Paper (light). Every check goes to notes.txt (FAIL lines first) and the console; the script exits 1 on a FAIL or
// a scene it could not reach. A small JPEG of each picture goes in jpg/.
//
// - Desktop 1440x900 (a mouse, an Apple keyboard): ⌘1/⌘2 open the rail's 1st/2nd project and its tile is current; ⌘9
//   past the rail's end is left alone (the key not taken); ⌘[ / ⌘] step back and forward; ⌘1 with the focus in the
//   composer, ⌘, too and ⌘[ left to the words; ⌘, / ⌘⇧H / ⌘⇧I / ⌘⇧F Settings, Home, Inbox, Files; the iPad app's
//   `pill:shortcut` events (each listed action; one off the list does nothing); one press seen by both the native command
//   and the page's key runs once (the key stopped before any listener); the bridge's ⌘\ folds and brings back the
//   sidebar, its ⌘N opens a new discussion, its ⌘] steps forward; ⌘K and ⌘\ held down (the keyboard's own repeats,
//   `autoRepeat`) toggle once, every repeat taken from the browser, and toggle again once let go; a rail tile and a thread head's button lift 1px
//   under the pointer, the current tile keeps its own mark, reduced motion lifts nothing; on a Settings panel
//   (`.u-on-panel`) the kit's icon button takes the panel's own hover step, never the panel's colour.
// - iPad 834x1194 with a trackpad (a coarse primary pointer, a fine one beside it: `any-pointer: fine`): the same lift,
//   with the 44px finger sizes kept (Chrome launched with that pointer mix); ⌘2 through the bridge.
// - Phone 390x844 with a mouse (a fine pointer at a phone's width): a dock tab under the pointer takes the panel's
//   step (--u-control, never --u-panel, the dock's own colour), lifts 1px, its fill 44px tall inside the 56px dock with
//   room above and below, its count and dot where they were.
// - iPad 834x1194, a finger alone, and phone 390x844: the lift's media never matches, nothing lifts under a hover
//   (no sticky hover: no lift, no fill), the dock and Home drawn.
// Every scene: no sideways overflow of the document.
//
//   CHROME=… node test/n8-ipad-ergonomics-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/n8-ipad-ergonomics");
mkdirSync(join(out, "jpg"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const missed = [];
let taken = 0;

/** iPadOS and macOS Safari both say "Macintosh": the ⌘ modifier (`isApplePlatform`). */
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const LIFT_MEDIA = "(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)";
const TILES = `[...document.querySelectorAll('.app.r27>.rail>button:not(.hmi):not(.npr)')]`;
/** Which project tile is current (-1: none), and how many there are. */
const CURRENT = `(() => { const t = ${TILES}; return { at: t.findIndex((b) => b.getAttribute('aria-current') === 'page'), n: t.length, hash: location.hash }; })()`;
/** A key with ⌘ (and Shift), as a real keyboard gives it (trusted). */
const VK = { "[": 219, "]": 221, ",": 188, "\\": 220 };
const keyOf = (k) => {
  if (/^[1-9]$/.test(k)) return { key: k, code: `Digit${k}`, vk: 48 + Number(k) };
  if (/^[a-z]$/i.test(k)) return { key: k, code: `Key${k.toUpperCase()}`, vk: k.toUpperCase().charCodeAt(0) };
  return { key: k, code: { "[": "BracketLeft", "]": "BracketRight", ",": "Comma", "\\": "Backslash" }[k], vk: VK[k] };
};
const press = async (app, k, { shift = false, settle = 250 } = {}) => {
  const { key, code, vk } = keyOf(shift ? k.toUpperCase() : k);
  const modifiers = 4 | (shift ? 8 : 0);
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
  if (settle) await wait(settle);
};
/**
 * ⌘ and `k` held down: its first press, `repeats` of the keyboard's own repeats (`autoRepeat`, so `repeat` is true), then
 * let go. `read` is sampled after the first press and after each repeat, and once more after the key up.
 */
const hold = async (app, k, read, repeats = 6) => {
  const { key, code, vk } = keyOf(k);
  const base = { key, code, windowsVirtualKeyCode: vk, modifiers: 4 };
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
  await wait(250);
  const states = [await app.run(read)];
  for (let i = 0; i < repeats; i++) {
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, autoRepeat: true });
    await wait(60);
    states.push(await app.run(read));
  }
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  await wait(250);
  return { states, released: await app.run(read) };
};
/** What the iPad app's key command hands the page (`KeyCommands.swift`'s literal). */
const bridge = (detail) => `(window.dispatchEvent(new CustomEvent("pill:shortcut", { detail: ${J(detail)} })), true)`;
/** Notes each real keydown (the member's, never the bridge's replayed chord) that reaches the document after the window's capture, and whether a listener took it. */
const SPY = `(() => {
  if (!window.__n8) {
    window.__n8 = { reached: [], taken: [] };
    document.addEventListener('keydown', (e) => e.isTrusted && window.__n8.reached.push(e.key), true);
    window.addEventListener('keydown', (e) => window.__n8.taken.push([e.key, e.defaultPrevented, e.repeat]));
  }
  window.__n8.reached.length = 0; window.__n8.taken.length = 0;
  return true;
})()`;
const home = `(__pill.go({ project: null, screen: { kind: 'none' } }), true)`;
const overflow = `(() => document.documentElement.scrollWidth - innerWidth)()`;
const SEARCH_OPEN = `[...document.querySelectorAll('.srw :is(.pal, .srp)')].some((e) => e.getClientRects().length > 0)`;
const SIDEBAR_FOLDED = `!!document.querySelector('.app.r27')?.classList.contains('sb-off')`;
/** The pointer over `sel`'s first drawn match; its translate, box shadow and background after the transition. */
const hover = async (app, sel) => {
  const box = await app.run(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  if (!box) return null;
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
  await wait(250);
  const before = await app.run(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length); const s = getComputedStyle(el); return { bg: s.backgroundColor, top: el.getBoundingClientRect().top }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await wait(400);
  const after = await app.run(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length); const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return { hovered: el.matches(':hover'), translate: s.translate, shadow: s.boxShadow, bg: s.backgroundColor, w: r.width, h: r.height, top: r.top }; })()`);
  return { ...after, before, box };
};
const unhover = (app) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });

for (const [device, width, height, kind] of [
  ["desktop", 1440, 900, "mouse"],
  ["ipad-trackpad", 834, 1194, "trackpad"],
  ["ipad-touch", 834, 1194, "finger"],
  ["phone", 390, 844, "finger"],
  ["phone-fine", 390, 844, "mouse"],
]) {
  // An iPad with a trackpad, as the browser's own launch settings say it (a coarse primary pointer that does not hover,
  // a fine one beside it that does: bitmasks none 1, coarse 2 / hover 2, fine 4), not by emulated media.
  const TRACKPAD = ["--blink-settings=primaryHoverType=1,availableHoverTypes=3,primaryPointerType=2,availablePointerTypes=6"];
  const app = await openApp({ width, height, hover: kind === "mouse", chrome: kind === "trackpad" ? TRACKPAD : [] });
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  const shot = async (name) => {
    await wait(300);
    await app.shot(join(out, `${name}.png`));
    const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 45, clip: { x: 0, y: 0, width, height, scale: 0.5 } });
    writeFileSync(join(out, "jpg", `${name}.jpg`), Buffer.from(g.data, "base64"));
    taken++;
  };
  const scene = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      missed.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      await unhover(app).catch(() => null);
      await app.run(`document.activeElement?.blur?.(); true`).catch(() => null);
    }
  };
  try {
    await app.send("Emulation.setUserAgentOverride", { userAgent: MAC_UA, platform: "MacIntel" });
    const m = (n, v) => ({ name: n, value: v });
    // A finger alone. The trackpad iPad has no touch emulation, which would make every pointer coarse and none hover:
    // the launch flags say its pointer mix.
    if (kind === "finger") {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    const thread = app.world.threads.find((t) => t) ?? null;
    const threadId = typeof thread === "string" ? thread : thread?.id;
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${device}-${width}x${height}${kind === "finger" ? "-coarse" : kind === "trackpad" ? "-coarse-trackpad" : ""}-${theme}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!document.querySelector('.col, .app')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await wait(400);
      const media = await app.run(`({ lift: matchMedia(${J(LIFT_MEDIA)}).matches, coarse: matchMedia('(pointer: coarse)').matches, apple: /mac/i.test(navigator.platform), says: ['(hover: hover)', '(hover: none)', '(pointer: fine)', '(pointer: coarse)', '(any-hover: hover)', '(any-pointer: fine)', '(any-pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' ') })`);
      check(`${theme} the ⌘ platform (MacIntel)`, media.apple, media);
      check(`${theme} the lift's media ${kind === "finger" ? "never matches a finger alone" : "matches"}`, media.lift === (kind !== "finger"), media);
      if (kind !== "mouse") check(`${theme} a coarse primary pointer (44px finger sizes kept)`, media.coarse, media);

      if (device === "desktop") {
        await scene("⌘1–9 and the rail's order", async () => {
          await app.run(home);
          await wait(300);
          await app.run(SPY);
          await press(app, "1");
          const one = await app.run(CURRENT);
          check(`${theme} ⌘1: the rail's 1st project current`, one.at === 0 && /^#\/p\//.test(one.hash), one);
          await press(app, "2");
          const two = await app.run(CURRENT);
          check(`${theme} ⌘2: the rail's 2nd project current`, two.at === 1, two);
          // Lift on a thread head's button, the project open.
          const ib = await hover(app, ".app.r27 :is(.thh, .mh, .pgh, .sh) .ib:not(:disabled)");
          check(`${theme} a head's icon button lifts 1px under the pointer, its box unchanged`, !!ib && ib.hovered && ib.translate === "0px -1px" && Math.abs(ib.w - ib.box.w) < 0.5 && Math.abs(ib.h - ib.box.h) < 0.5, ib);
          await shot(`${tag}-project-2-via-cmd2-head-hover`);
          await unhover(app);
          await app.run(SPY);
          const n = two.n;
          if (n < 9) {
            await press(app, "9");
            const nine = await app.run(`({ ...${CURRENT}, taken: window.__n8.taken })`);
            check(`${theme} ⌘9 past the rail's end (${n} projects): nothing, the key not taken`, nine.at === 1 && nine.taken.some(([k, p]) => k === "9" && p === false), nine);
          }
          // The project's composer takes the focus as its screen opens (a mouse's screen), and Back is never typing's.
          await app.run(`document.activeElement?.blur?.(); true`);
          await press(app, "[");
          const back = await app.run(CURRENT);
          check(`${theme} ⌘[: back to the 1st project`, back.at === 0, back);
          await app.run(`document.activeElement?.blur?.(); true`);
          await press(app, "]");
          const fwd = await app.run(CURRENT);
          check(`${theme} ⌘]: forward to the 2nd`, fwd.at === 1, fwd);
        });
        await scene("⌘1 and ⌘, from the composer", async () => {
          const inComposer = async () => {
            await app.run(`__pill.go({ project: __pill.the().row('thread', ${J(threadId)})?.project ?? null, screen: { kind: "thread", id: ${J(threadId)} } })`);
            await app.until(`!!document.querySelector('.app.r27>.th form.comp .rte')`, 20_000);
            await app.run(`(() => { const f = document.querySelector('.app.r27>.th form.comp .rte [contenteditable], .app.r27>.th form.comp .rte'); f.focus(); return true; })()`);
            await wait(200);
            return app.run(`!!document.activeElement?.closest?.('form.comp')`);
          };
          const f1 = await inComposer();
          await press(app, "1");
          const one = await app.run(CURRENT);
          check(`${theme} ⌘1 with the focus in the composer: the 1st project`, f1 && one.at === 0, { ...one, focused: f1 });
          const f2 = await inComposer();
          await press(app, ",");
          const st = await app.run(`location.hash`);
          check(`${theme} ⌘, with the focus in the composer: Settings`, f2 && /^#\/settings/.test(st), { hash: st, focused: f2 });
          const f3 = await inComposer();
          await press(app, "[");
          const kept = await app.run(`({ hash: location.hash, focused: !!document.activeElement?.closest?.('form.comp') })`);
          check(`${theme} ⌘[ with the focus in the composer: left to the words (navKeys' rule)`, f3 && !/settings/.test(kept.hash) && kept.focused, kept);
        });
        await scene("⌘, ⌘⇧H ⌘⇧I ⌘⇧F", async () => {
          await press(app, ",");
          check(`${theme} ⌘,: Settings`, /^#\/settings/.test(await app.run("location.hash")), await app.run("location.hash"));
          await press(app, "f", { shift: true });
          check(`${theme} ⌘⇧F: Files`, /files/.test(await app.run("location.hash")), await app.run("location.hash"));
          await press(app, "i", { shift: true });
          check(`${theme} ⌘⇧I: Inbox`, /inbox|needs/.test(await app.run("location.hash")), await app.run("location.hash"));
          await press(app, "h", { shift: true });
          const h = await app.run(`({ hash: location.hash, home: document.querySelector('.app.r27>.rail>button.hmi[aria-label=Home]')?.getAttribute('aria-current') })`);
          check(`${theme} ⌘⇧H: Home`, h.home === "page", h);
        });
        await scene("the bridge (pill:shortcut)", async () => {
          for (const [detail, test, what] of [
            [{ action: "project", index: 2 }, (s) => s.at === 1, "project 2"],
            [{ action: "home" }, (s) => s.at === -1 && !/files|settings|inbox/.test(s.hash), "home"],
            [{ action: "files" }, (s) => /files/.test(s.hash), "files"],
            [{ action: "settings" }, (s) => /^#\/settings/.test(s.hash), "settings"],
            [{ action: "inbox" }, (s) => /inbox|needs/.test(s.hash), "inbox"],
            [{ action: "back" }, (s) => /^#\/settings/.test(s.hash), "back (to Settings)"],
            [{ action: "forward" }, (s) => /inbox|needs/.test(s.hash), "forward (to Inbox again)"],
          ]) {
            await wait(120);
            await app.run(`document.activeElement?.blur?.(); true`);
            await app.run(bridge(detail));
            await wait(300);
            const s = await app.run(CURRENT);
            check(`${theme} bridge ${J(detail)}: ${what}`, test(s), s);
          }
          const before = await app.run("location.hash");
          for (const bad of [{ action: "eval" }, { action: "project", index: 12 }, "home", { action: "project", index: "1" }]) await app.run(bridge(bad));
          await wait(300);
          check(`${theme} bridge: actions off the list do nothing`, (await app.run("location.hash")) === before, await app.run("location.hash"));
          // ⌘\: the sidebar folds away, then comes back; ⌘N: a new discussion.
          const side0 = await app.run(SIDEBAR_FOLDED);
          await app.run(`document.activeElement?.blur?.(); true`);
          await app.run(bridge({ action: "sidebar" }));
          await wait(400);
          const side1 = await app.run(SIDEBAR_FOLDED);
          await app.run(bridge({ action: "sidebar" }));
          await wait(400);
          const side2 = await app.run(SIDEBAR_FOLDED);
          check(`${theme} bridge {"action":"sidebar"}: the sidebar folds, then comes back`, side0 === false && side1 === true && side2 === false, { side0, side1, side2 });
          await app.run(bridge({ action: "project", index: 1 }));
          await wait(400);
          await app.run(`document.activeElement?.blur?.(); true`);
          await app.run(bridge({ action: "new" }));
          await wait(500);
          const fresh = await app.run(`({ hash: location.hash, composer: !!document.querySelector('form.comp') })`);
          check(`${theme} bridge {"action":"new"}: a new discussion`, /(^#\/|\/)new\b/.test(fresh.hash), fresh);
          await app.run(`document.activeElement?.blur?.(); true`);
          await app.run(bridge({ action: "settings" }));
          await wait(300);
          await app.run(bridge({ action: "search" }));
          await wait(300);
          const open = await app.run(`[...document.querySelectorAll('.srw :is(.pal, .srp)')].some((e) => e.getClientRects().length > 0)`);
          check(`${theme} bridge search: Search opens`, open, open);
          await app.run(bridge({ action: "search" }));
          await wait(300);
        });
        await scene("held ⌘K and ⌘\\: once, until let go", async () => {
          await app.run(home);
          await wait(300);
          await app.run(`document.activeElement?.blur?.(); true`);
          const was = await app.run(SEARCH_OPEN);
          await app.run(SPY);
          const k = await hold(app, "k", SEARCH_OPEN);
          const kTaken = await app.run(`window.__n8.taken.filter(([key, , r]) => key === 'k' && r)`);
          check(`${theme} ⌘K held: Search opens once and stays open through every repeat (no flicker), each repeat taken from the browser`, was === false && k.states.every((v) => v === true) && k.released === true && kTaken.length === 6 && kTaken.every(([, p]) => p === true), { was, ...k, kTaken });
          await press(app, "k", { settle: 400 });
          const closed = await app.run(SEARCH_OPEN);
          check(`${theme} ⌘K after the key up: Search closes (a clean second toggle)`, closed === false, closed);
          await app.run(`document.activeElement?.blur?.(); true`);
          const side0 = await app.run(SIDEBAR_FOLDED);
          await app.run(SPY);
          const b = await hold(app, "\\", SIDEBAR_FOLDED);
          const bTaken = await app.run(`window.__n8.taken.filter(([key, , r]) => key === '\\\\' && r)`);
          check(`${theme} ⌘\\ held: the sidebar folds once and stays folded through every repeat, each repeat taken from the browser`, side0 === false && b.states.every((v) => v === true) && b.released === true && bTaken.length === 6 && bTaken.every(([, p]) => p === true), { side0, ...b, bTaken });
          await shot(`${tag}-sidebar-folded-via-held-cmd-backslash`);
          await app.run(`document.activeElement?.blur?.(); true`);
          await press(app, "\\", { settle: 400 });
          const back = await app.run(SIDEBAR_FOLDED);
          check(`${theme} ⌘\\ after the key up: the sidebar comes back`, back === false, back);
        });
        await scene("one press, native first: the page's key stopped", async () => {
          // From the 1st project already (the native command's own run then draws nothing new, so the page's key
          // follows it at once, as on an iPad, where both come from one press): native first, then the page's key.
          await app.run(bridge({ action: "project", index: 1 }));
          await wait(400);
          await app.run(`document.activeElement?.blur?.(); true`);
          await app.run(SPY);
          // The page's clock held still for the moment (`performance.now`, what the 80ms window reads): a key sent over
          // the debugging socket can land past 80ms on a loaded sandbox, where one press on an iPad never does. The
          // window's own arithmetic is the unit tests' (shortcuts.test.mjs, createDedupe).
          await app.run(`(window.__n8now = performance.now, (() => { const t = performance.now(); performance.now = () => t; })(), true)`);
          try {
            await app.run(bridge({ action: "project", index: 1 }));
            await press(app, "1", { settle: 0 });
            await wait(250);
          } finally {
            await app.run(`(performance.now = window.__n8now, true)`);
          }
          const st = await app.run(`({ ...${CURRENT}, reached: window.__n8.reached.slice() })`);
          check(`${theme} native ⌘1 then the page's ⌘1 within 80ms: the 1st project, the key never past the window`, st.at === 0 && !st.reached.includes("1"), st);
          await wait(150);
          await app.run(SPY);
          await press(app, "2");
          const later = await app.run(`({ ...${CURRENT}, reached: window.__n8.reached.slice() })`);
          check(`${theme} a later ⌘2 reaches the page and runs`, later.at === 1 && later.reached.includes("2"), later);
          // The page first, with a toggle (Search: run twice, it would close again): ⌘K, then the native ⌘K within 80ms.
          await press(app, "k", { settle: 0 });
          await app.run(bridge({ action: "search" }));
          await wait(300);
          const once = await app.run(`[...document.querySelectorAll('.srw :is(.pal, .srp)')].some((e) => e.getClientRects().length > 0)`);
          check(`${theme} page ⌘K then native ⌘K within 80ms: Search toggled once (open)`, once === true, once);
          await press(app, "k");
          await wait(300);
        });
      }

      if (device === "phone-fine") {
        await scene("a dock tab's hover under a mouse at a phone's width", async () => {
          await app.run(home);
          await wait(500);
          const TAB = `.u-dock-b:not(.u-dock-new):not([aria-current]):not([aria-expanded="true"])`;
          // Probes inside the dock: the panel's step (--u-control) as the dock's own context reads it.
          await app.run(`(() => { const d = document.querySelector('.u-dock'); if (!d) return false; document.getElementById('n8-dock-ctl')?.remove(); const i = document.createElement('i'); i.id = 'n8-dock-ctl'; i.style.cssText = 'position:absolute;width:0;height:0;background:var(--u-control)'; d.append(i); return true; })()`);
          const GEOM = `(() => { const d = document.querySelector('.u-dock'); const t = [...document.querySelectorAll(${J(TAB)})].find((e) => e.getClientRects().length); const dr = d.getBoundingClientRect(); const tr = t.getBoundingClientRect(); const s = getComputedStyle(t); const kids = [...t.querySelectorAll(':scope > .u-ic, :scope > .u-dock-n, :scope > .u-dock-dot, :scope > span')].map((k) => { const r = k.getBoundingClientRect(); return [k.className.baseVal ?? k.className, Math.round((r.left - tr.left) * 10) / 10, Math.round((r.top - tr.top) * 10) / 10]; }); return { dock: { top: dr.top, bottom: dr.bottom, h: dr.height, bg: getComputedStyle(d).backgroundColor }, tab: { top: tr.top, bottom: tr.bottom, h: tr.height, w: tr.width }, pad: [parseFloat(s.paddingTop), parseFloat(s.paddingBottom)], clip: s.backgroundClip, ctl: getComputedStyle(document.getElementById('n8-dock-ctl')).backgroundColor, kids }; })()`;
          const before = await app.run(GEOM);
          const h = await hover(app, TAB);
          const g = await app.run(GEOM);
          // The fill is drawn on the content box: from the tab's top plus its padding to its foot less it.
          const fillTop = g.tab.top + g.pad[0] - g.dock.top;
          const fillFoot = g.dock.bottom - (g.tab.bottom - g.pad[1]);
          check(`${theme} a dock tab's hover fill is the panel's step (--u-control), not the dock's own --u-panel, risen 1px`, !!h && h.hovered && h.bg === g.ctl && h.bg !== g.dock.bg && h.translate === "0px -1px", { ...h, ctl: g.ctl, panel: g.dock.bg });
          check(`${theme} the fill sits inside the 56px dock: 44px tall, clear of its top and foot (risen or not)`, g.dock.h === 56 && g.clip === "content-box" && g.tab.h - g.pad[0] - g.pad[1] === 44 && fillTop >= 4 && fillFoot >= 4, { ...g, fillTop, fillFoot });
          check(`${theme} the tab's target stays 44px or more`, g.tab.h >= 44 && g.tab.w >= 44, g.tab);
          check(`${theme} the tab's icon, count, dot and word stay where they were in it`, J(g.kids) === J(before.kids), { before: before.kids, after: g.kids });
          await shot(`${tag}-dock-tab-hover`);
          const z = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: Math.max(0, g.dock.top - 16), width, height: g.dock.h + 32, scale: 3 } });
          writeFileSync(join(out, `${tag}-dock-tab-hover-zoom.png`), Buffer.from(z.data, "base64"));
          taken++;
          await app.run(`(document.getElementById('n8-dock-ctl')?.remove(), true)`);
        });
      } else if (kind !== "finger") {
        await scene("the rail's hover lift", async () => {
          await app.run(home);
          await wait(400);
          await app.run(bridge({ action: "project", index: 1 }));
          await wait(400);
          // A tile not current: the 2nd project.
          const h = await hover(app, `.app.r27>.rail>button:not(.hmi):not(.npr):not([aria-current])`);
          check(`${theme} a rail tile lifts 1px under the pointer, a step of surface and shade, its box unchanged`, !!h && h.hovered && h.translate === "0px -1px" && h.shadow !== "none" && h.bg !== h.before.bg && Math.abs(h.w - h.box.w) < 0.5, h);
          if (kind === "trackpad") check(`${theme} the tile keeps its 44px finger size under a trackpad`, !!h && h.w >= 44 && h.h >= 44, h);
          await shot(`${tag}-rail-hover`);
          const cur = await hover(app, `.app.r27>.rail>button[aria-current]:not(.hmi)`);
          check(`${theme} the current tile keeps its own fill (lift only)`, !!cur && cur.bg === cur.before.bg, cur);
          if (device === "desktop") {
            await app.send("Emulation.setEmulatedMedia", { features: [m("prefers-reduced-motion", "reduce")] });
            const rm = await hover(app, `.app.r27>.rail>button:not(.hmi):not(.npr):not([aria-current])`);
            check(`${theme} reduced motion: no lift, the surface step still`, !!rm && rm.hovered && rm.translate === "none" && rm.bg !== rm.before.bg, rm);
            await app.send("Emulation.setEmulatedMedia", { features: [] });
          }
        });
        if (device === "desktop") {
          await scene("a Settings panel's icon button keeps the panel's own hover step", async () => {
            await app.run(`(__pill.go({ project: null, screen: { kind: "settings-page" } }), true)`);
            await app.until(`location.hash.startsWith('#/settings')`, 10_000);
            await wait(600);
            // A raised panel on the Settings page (`.u-panel.u-on-panel`, as the Channels wizard's and the
            // integration cards are), holding the kit's icon button; a probe beside it says the panel's own step.
            await app.run(`(() => {
              document.getElementById('n8-panel')?.remove();
              const host = document.querySelector('.bd .app') ?? document.body;
              const p = document.createElement('div');
              p.id = 'n8-panel';
              p.className = 'u-panel u-on-panel u-kit';
              p.style.cssText = 'position:fixed;top:96px;right:48px;z-index:5;display:flex;align-items:center;gap:12px;width:280px';
              p.innerHTML = '<span style="flex:1;font:500 13px/20px var(--pd-sans);color:var(--u-text)">A panel on Settings</span><button type="button" class="u-ib" id="n8-ib" aria-label="More"><svg class="u-ic"><use href="#i-more"/></svg></button><i id="n8-step" style="position:absolute;width:0;height:0;background:var(--u-step)"></i>';
              host.append(p);
              return true;
            })()`);
            await wait(300);
            const h = await hover(app, "#n8-ib");
            const ctx = await app.run(`(() => { const p = getComputedStyle(document.getElementById('n8-panel')).backgroundColor; const step = getComputedStyle(document.getElementById('n8-step')).backgroundColor; return { panel: p, step }; })()`);
            check(`${theme} a Settings panel's .u-ib: its hover fill is the panel's step, not the panel itself`, !!h && h.hovered && h.bg === ctx.step && h.bg !== ctx.panel && h.translate === "0px -1px", { ...h, ...ctx });
            await shot(`${tag}-settings-panel-u-ib-hover`);
            await app.run(`(document.getElementById('n8-panel')?.remove(), true)`);
          });
        }
      } else {
        await scene("no hover under a finger alone", async () => {
          await app.run(home);
          await wait(400);
          const sel = device === "phone" ? `.u-dock-b:not(.u-dock-new):not([aria-current]):not([aria-expanded="true"])` : `.app.r27>.rail>button:not(.hmi):not(.npr):not([aria-current])`;
          const h = await hover(app, sel);
          check(`${theme} a hover on ${sel} lifts nothing and fills nothing (no sticky hover)`, !!h && h.translate === "none" && h.bg === h.before.bg, h);
          if (device === "phone") {
            const dock = await app.run(`(() => { const d = document.querySelector('.u-dock'); return d ? getComputedStyle(d).display !== 'none' : null; })()`);
            check(`${theme} the dock drawn on Home`, dock === true, dock);
          }
          await shot(`${tag}-home`);
        });
      }
      const ov = await app.run(overflow);
      check(`${theme} no sideways overflow`, ov <= 0, ov);
      if (device === "ipad-trackpad") {
        await scene("⌘2 through the bridge on the iPad", async () => {
          await app.run(home);
          await wait(300);
          await app.run(bridge({ action: "project", index: 2 }));
          await wait(400);
          const s = await app.run(CURRENT);
          check(`${theme} bridge ⌘2 on the iPad: the rail's 2nd project`, s.at === 1, s);
          await shot(`${tag}-project-2-via-bridge`);
        });
      }
    }
  } catch (e) {
    missed.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

const fails = checks.filter((c) => c.startsWith("FAIL"));
const notes = [...fails, ...missed.map((m) => `MISSED ${m}`), ...checks.filter((c) => !c.startsWith("FAIL")), `${taken} pictures`].join("\n");
writeFileSync(join(out, "notes.txt"), notes + "\n");
console.log(notes);
process.exit(fails.length || missed.length ? 1 : 0);
