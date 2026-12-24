// The app's small motion (Wave N9d, kit/motion.ts, design/motion.css) in Safari's engine, which draws the desktop app
// (WKWebView under Tauri) and the iPhone and iPad apps (Capacitor): Playwright's WebKit on the app as a person meets it
// (demo/run.mjs), Desktop 1440x900 with a mouse, iPad 834x1194 and Phone 390x844 with a finger. The Chrome suite
// (n9d-subtle-motion-browser.test.mjs) says what each motion is; this says the same ones play here, and that nothing the
// engine asks of the browser is refused: the engine lets a refusal go, so a motion that never played would look like one
// that is only quick (`refused`, below, is every one).
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/n9d-motion.mjs [--engine webkit|chromium] [--out <dir>]
//
// Needs `npm run build` and the hub and stand-in node in pill/target/release (test/webkit-qa/boat.sh's first steps). Exit
// 1 on any failed check, a step that threw or an error the page told; each step's motion is pictured too, held at shares
// of its time, left to right (<out>/<engine>-<step>.png).
//
// Left to a real device: haptics, and a finger's drag (Playwright has taps alone).

import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CLEAN, HOLD, RECORD, knob } from "../n9d-motion-lib.mjs";
import { load } from "../ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const ENGINE = arg("engine", "webkit");
const OUT = resolve(arg("out", join(APP, "qa-out/n9d-motion")));
const ONLY = arg("only", "");
mkdirSync(OUT, { recursive: true });
/** What a recording's Escape takes for something over it (dictation/escape.ts): read from the app, never copied. */
const { OVERLAY } = await load("dictation/escape");
const { readInset } = await load("kit/motion");

const checks = [];
const check = (name, ok, got) => {
  checks.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` (got ${J(got)?.slice(0, 900)})`}`);
};
const note = (s) => console.log(`NOTE ${s}`);

// ------------------------------------------------------------------------------------------------------------ the demo

const dir = mkdtempSync(join(tmpdir(), "pill-n9d-webkit-"));
const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0", "--realistic"], { stdio: ["ignore", "pipe", "pipe"] });
let log = "";
demo.stderr.on("data", (d) => (log += d));
const port = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error(`the demo did not start: ${log.slice(-2000)}`)), 120_000);
  demo.stdout.on("data", (d) => {
    log += d;
    const m = /\bapp: http:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`)));
});
const hub = join(dir, "hub");
const world = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
const hubJson = (args) => JSON.parse(execFileSync(HUB, [...args, "--data", hub], { maxBuffer: 64 << 20 }).toString());
const rows = (kind) => hubJson(["get", "rows", J({ kind })]).result.map((r) => r.row);
const project = world.projects[0];
const threads = rows("thread").filter((t) => t.project === project).map((t) => t.id);

const pw = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"))("playwright");
const browser = await pw[ENGINE].launch();
note(`engine ${ENGINE} ${browser.version()}`);

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const VIEWS = { desktop: { width: 1440, height: 900 }, ipad: { width: 834, height: 1194, touch: IPAD }, phone: { width: 390, height: 844, touch: IPHONE } };

/** The app in a new page: `view` one of VIEWS, `reduced` less motion asked, `mode` ink (Dark) or paper (Light). */
async function open(view, { reduced = false, mode = "ink" } = {}) {
  const v = VIEWS[view];
  const ctx = await browser.newContext({
    viewport: { width: v.width, height: v.height },
    // One pixel to a pixel: drawn with no GPU, a frame at 2x takes this engine 100ms, longer than some motions last.
    deviceScaleFactor: 1,
    ...(v.touch ? { hasTouch: true, isMobile: true, userAgent: v.touch } : {}),
    colorScheme: mode === "ink" ? "dark" : "light",
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
  await ctx.addInitScript(RECORD);
  await ctx.addInitScript(HOLD);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(`${view}: no error in the page`, false, String(e?.stack ?? e)));
  const run = (expr) => page.evaluate(expr);
  const until = async (expr, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const got = await run(expr).catch(() => null);
      if (got) return got;
      if (Date.now() > end) throw new Error(`not in time: ${expr}`);
      await sleep(50);
    }
  };
  await page.goto(`http://127.0.0.1:${port}/?mode=${mode}`);
  await until(`typeof __pill !== 'undefined' && !!window.__hold && !!document.querySelector('.app.r27')`, 60_000);
  const go = async (where, there) => {
    await run(`(__pill.go(${J(where)}), true)`);
    await until(there);
    await sleep(500);
  };
  const seen = () => run(`JSON.parse(JSON.stringify(window.__n9d))`);
  const forget = () => run(`(window.__n9d.length = 0, true)`);
  const clean = async (name) => {
    const ok = await until(`${CLEAN}.ok`, 3000).catch(() => null);
    check(`${name}: nothing left once it is over`, ok, ok ? null : await run(CLEAN));
  };
  const middle = (expr) => run(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  /** A real press: a click of the mouse, or a tap. */
  const press = async (expr) => {
    const at = await middle(expr);
    await (v.touch ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  };
  /**
   * `act` (page code) with its motions held, read by `read` (an expression) at each share of their time, and pictured
   * there; then let go. `clip`: what is pictured (an expression naming an element), the whole page left out.
   */
  const strip = async (name, act, read, { clip = null, shares = [0, 0.1, 0.25, 0.45, 0.7, 0.98] } = {}) => {
    const n = await run(`__hold(() => { ${act} })`);
    const box = clip ? await run(`(() => { const r = (${clip}).getBoundingClientRect(), p = 12; const x = Math.max(0, r.left - p), y = Math.max(0, r.top - p); return { x, y, width: Math.min(innerWidth, r.right + p) - x, height: Math.min(innerHeight, r.bottom + p) - y }; })()`) : undefined;
    const got = [];
    const pics = [];
    for (const s of shares) {
      await run(`__seek(${s})`);
      got.push(await run(read));
      pics.push((await page.screenshot({ ...(box ? { clip: box } : {}), animations: "allow" })).toString("base64"));
    }
    await run(`__let()`);
    const sheet = await browser.newPage();
    await sheet.setContent(`<style>body{margin:0;background:#7a7c74;display:inline-flex;gap:16px;padding:16px;align-items:flex-start}img{width:${Math.min(box?.width ?? v.width, 520)}px;display:block}</style>${pics.map((p) => `<img src="data:image/png;base64,${p}">`).join("")}`);
    await sheet.waitForLoadState("load");
    await sheet.locator("body").screenshot({ path: join(OUT, `${ENGINE}-${name.replace(/\W+/g, "-")}.png`) });
    await sheet.close();
    return { n, got };
  };
  const close = async (name) => {
    const no = await run(`window.__n9dRefused`);
    check(`${name}: the browser refused none of its motions`, no.length === 0, no);
    await ctx.close();
  };
  return { page, run, until, go, seen, forget, clean, press, strip, middle, close, view: v };
}

const LAWFUL = new Set(["translate", "scale", "opacity", "clipPath", "transformOrigin", "offset", "easing"]);
const lawful = (name, anims) => {
  const bad = anims.filter((a) => a.fill !== "none" || a.ms > 340 || a.kf.some((f) => Object.keys(f).some((p) => !LAWFUL.has(p))));
  check(`${name}: the compositor's properties alone, nothing kept after`, anims.length > 0 && !bad.length, bad.length ? bad : "nothing played");
};
/** A computed cut's four sides, as the engine reads them (a browser says the short form where it can). */
const cut = (s) => readInset(s);
const failed = [];
const step = async (name, fn) => {
  if (ONLY && !name.includes(ONLY)) return;
  console.log(`== ${name}`);
  try {
    await fn();
  } catch (e) {
    failed.push(name);
    check(`${name}: ran to its end`, false, String(e?.stack ?? e));
  }
};
const visible = (sel) => `[...document.querySelectorAll(${J(sel)})].find((e) => e.getClientRects().length && !e.closest('[data-u-leave]'))`;
const ESC = `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`;
/** What the page's own readers of "is something open over me?" find now that is not really open. */
const HAUNTED = `[...document.querySelectorAll(${J(OVERLAY)})].filter((e) => !e.closest('[inert]') && !e.matches('.u-toasts, [data-announcer]') && e.getClientRects().length > 0).map((e) => e.className)`;

try {
  await step("what the engine has", async () => {
    const p = await open("desktop");
    const has = await p.run(`(() => {
      const d = document.createElement('div'); d.style.cssText = 'position:fixed;width:20px;height:20px'; document.body.append(d);
      const spring = getComputedStyle(document.documentElement).getPropertyValue('--u-ease-spring').trim();
      const tried = {};
      const t = (k, f) => { try { const a = f(); tried[k] = a.effect.getTiming().easing || true; a.cancel(); } catch (e) { tried[k] = 'refused: ' + e; } };
      t('spring', () => d.animate([{ scale: 0.8 }, { scale: 1 }], { duration: 100, easing: spring }));
      t('pseudo', () => d.animate([{ translate: '4px 0' }, { translate: '0 0' }], { duration: 100, pseudoElement: '::after' }));
      t('clip', () => d.animate([{ clipPath: 'inset(1px 2px 3px 4px round 8px)' }, { clipPath: 'inset(0px 0px 0px 0px round 8px)' }], { duration: 100 }));
      const a = d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, easing: spring }); a.pause(); a.currentTime = 60;
      const over = a.effect.getComputedTiming().progress; a.cancel(); d.remove();
      return { linear: CSS.supports('transition-timing-function', 'linear(0, 1)'), starting: typeof CSSStartingStyleRule !== 'undefined', popover: 'popover' in HTMLElement.prototype, spring: spring.slice(0, 24), over, tried };
    })()`);
    note(J(has));
    check("the spring, a pseudo element's motion and a rounded cut are all taken", Object.values(has.tried).every((v) => !String(v).startsWith("refused")), has.tried);
    check("the spring is a spring: past its end part way, by under 2%", has.linear ? has.over > 1 && has.over < 1.02 : has.over <= 1, has.over);
    await p.close("what the engine has");
  });

  await step("a segmented control", async () => {
    for (const mode of ["ink", "paper"]) {
      const p = await open("desktop", { mode });
      const SEG = `document.querySelector('.u-seg[aria-label="Search or ask"]')`;
      await p.go({ project: null, screen: { kind: "settings-page", area: "memory", path: ["search"] } }, `!!${SEG}`);
      const { n, got } = await p.strip(`segment ${mode}`, `${SEG}.querySelectorAll('button')[1].click();`, `(() => { const c = getComputedStyle(${SEG}, '::before'), b = ${SEG}.querySelectorAll('button'); return { clip: c.clipPath, bg: c.backgroundColor, z: c.zIndex, on: getComputedStyle(b[1]).backgroundColor }; })()`, { clip: SEG });
      const lefts = got.map((g) => cut(g.clip)?.[3]);
      check(`segment ${mode}: the fill goes from the one to the other`, n > 0 && lefts.every((x) => x !== undefined) && lefts.at(-1) > lefts[0] + 20 && lefts.every((x, i) => !i || x >= lefts[i - 1] - 2), got.map((g) => g.clip));
      check(`segment ${mode}: it stays a pill, under the words, the choice's own fill stood aside`, got.every((g) => /round [1-9]/.test(g.clip) && g.z === "-1" && /, 0\)$/.test(g.on) && !/, 0\)$/.test(g.bg)), got);
      await p.clean(`segment ${mode}`);
      lawful(`segment ${mode}`, await p.seen());
      // By the arrows too: the hand is on the choice it leaves.
      await p.forget();
      await p.run(`(${SEG}.querySelector('[aria-checked="true"]').focus(), true)`);
      await p.page.keyboard.press("ArrowLeft");
      await sleep(60);
      check(`segment ${mode}: by the arrows as well`, (await p.seen()).some((a) => a.pseudo === "::before"), await p.seen());
      await p.clean(`segment ${mode} by the arrows`);
      await p.close(`segment ${mode}`);
    }
  });

  await step("switches", async () => {
    for (const [view, dir] of [["desktop", "ltr"], ["desktop", "rtl"], ["ipad", "ltr"], ["phone", "ltr"], ["phone", "rtl"]]) {
      const p = await open(view);
      if (dir === "rtl") await p.run(`(document.documentElement.dir = 'rtl', true)`);
      const KIT = visible(".u-switch:not(:disabled, [aria-disabled='true'])");
      await p.go({ project: null, screen: { kind: "settings-page", area: "notifications" } }, `!!${KIT}`);
      await p.run(`(window.__sw = ${KIT}, __sw.scrollIntoView({ block: 'center' }), true)`);
      await sleep(200);
      for (const turn of [1, 2]) {
        const name = `${view} ${dir}: the kit's switch, ${await p.run(`__sw.getAttribute('aria-checked')`) === "true" ? "on" : "off"}`;
        // Held: a real press of the mouse (Playwright has no held finger; `:active` is the mouse's here).
        const at = await p.middle("__sw");
        await p.page.mouse.move(at.x, at.y);
        await p.page.mouse.down();
        await sleep(200);
        const held = await p.run(knob("__sw"));
        check(`${name}, held: it stretches 3px, inward, never out of its track`, Math.abs(Math.abs(held.stretch) - 3) < 0.1 && held.l >= 2 && held.r >= 2, held);
        await p.page.mouse.up();
        await sleep(400);
        const { got } = await p.strip(`switch ${view} ${dir} ${turn}`, `__sw.click();`, knob("__sw"), { clip: "__sw" });
        check(`${name}, let go and pressed: the knob crosses inside its track`, got.every((k) => k.l >= 1.5 && k.r >= 1.5) && Math.abs(got.at(-1).x - got[0].x) > 8, got);
        await sleep(300);
        // Back to the other state for the second turn.
        if (turn === 1) await p.run(`(__sw.click(), true)`), await sleep(400);
        if (turn === 1) await p.run(`(__sw.click(), true)`), await sleep(400);
      }
      await p.close(`${view} ${dir} switches`);
    }
  });

  await step("a fold", async () => {
    const p = await open("desktop");
    const HEADS = `[...document.querySelectorAll('.col .fh')].filter((b) => b.getClientRects().length)`;
    await p.go({ project: null, screen: { kind: "none" } }, `${HEADS}.length > 1`);
    await p.run(`(window.__fh = ${HEADS}[0], window.__last = ${HEADS}.at(-1), true)`);
    const { n, got } = await p.strip("fold", `window.__rest = __last.getBoundingClientRect().top; __fh.click();`, `(() => { const b = __fh.closest('.tfl')?.querySelector('.tfl-body'); return { top: __last.getBoundingClientRect().top, clip: b && getComputedStyle(b).clipPath }; })()`, { clip: `document.querySelector('.col')` });
    const rest = await p.run(`window.__rest`);
    check("fold: what is under it comes down from where it stood, its body uncovered in step", n > 0 && Math.abs(got[0].top - rest) < 1 && got.at(-1).top > rest + 20 && got.every((g, i) => !i || g.top >= got[i - 1].top - 1) && cut(got[0].clip)?.[2] > 0, { rest, got });
    await p.clean("fold");
    lawful("fold", await p.seen());
    await p.close("fold");
  });

  await step("a menu, and a right click's", async () => {
    const p = await open("desktop");
    const MORE = visible('.th .thh [aria-haspopup="menu"]');
    await p.go({ project, screen: { kind: "thread", id: threads[0] } }, `!!${MORE}`);
    const MENU = `document.querySelector('.upop[data-slot="menu-content"]')`;
    const LOOK = `(() => { const s = getComputedStyle(${MENU}); return { o: +s.opacity, s: s.scale === 'none' ? 1 : +s.scale }; })()`;
    // Its transitions as the browser starts them, whatever the frames it draws: a fade and its size, from where they begin.
    await p.run(`(window.__ran = [], addEventListener('transitionrun', (e) => { if (e.target === ${MENU} && !e.pseudoElement) __ran.push(e.propertyName + (e.target.hasAttribute('data-ending-style') ? ' out' : ' in')); }, true), window.__from = null, new MutationObserver(() => { const m = ${MENU}; if (m && m.hasAttribute('data-starting-style') && !__from) { const s = getComputedStyle(m); __from = [s.opacity, s.scale]; } }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-starting-style'] }), true)`);
    let r = await p.strip("menu opens", `${MORE}.click();`, LOOK, { clip: MENU });
    await sleep(500);
    const ran = await p.run(`__ran`);
    check("menu: from a little smaller, unseen, to its size", ["opacity in", "scale in"].every((t) => ran.includes(t)) && J(await p.run(`__from`)) === J(["0", "0.96"]) && (await p.run(LOOK)).s === 1, { ran, from: await p.run(`__from`) });
    r = await p.strip("menu closes", ESC, `(() => { const m = ${MENU}; return m ? { ...${LOOK}, inert: !!m.closest('[inert]'), closed: m.hasAttribute('data-closed') } : null; })()`);
    check("menu: seen leaving, closed and inert from the first frame", r.n > 0 && r.got[0]?.o > 0.9 && r.got.every((g) => !g || (g.inert && g.closed)), r.got);
    await p.until(`!${MENU} || !${MENU}.matches(':popover-open')`, 2000);
    // The right click's.
    const ROW = `[...document.querySelectorAll('.col li.trw[data-row-id] > .row')].find((r) => r.getClientRects().length)`;
    const at = await p.middle(ROW);
    await p.page.mouse.click(at.x, at.y, { button: "right" });
    await p.until(`!!document.querySelector('.cxm-layer:not([data-u-leave]) .cxm[data-placed]')`, 5000);
    await sleep(250);
    await p.forget();
    r = await p.strip("context menu closes", ESC, `(() => { const l = document.querySelector('[data-u-leave]'); return { o: l && +getComputedStyle(l).opacity, words: l?.textContent.trim().length, top: !!l?.matches(':popover-open'), roles: document.querySelectorAll('[data-u-leave] [role], [data-u-leave][role]').length, real: document.querySelectorAll('.cxm-layer:not([data-u-leave])').length, open: ${HAUNTED} }; })()`);
    check("context menu: gone at once, its picture fading in the top layer", r.n > 0 && r.got[0].o > 0.9 && r.got.at(-1).o < 0.1 && r.got.every((g) => g.real === 0 && g.words > 10 && g.top), r.got);
    check("context menu: nothing in the picture reads as an open menu", r.got.every((g) => g.roles === 0 && g.open.length === 0), r.got);
    await p.clean("context menu");
    lawful("context menu", await p.seen());
    await p.close("menus");
  });

  await step("a phone's sheet, the dock and the Inbox's line", async () => {
    for (const mode of ["ink", "paper"]) {
      const p = await open("phone", { mode });
      const MORE = `document.querySelector('.u-dock [data-tab="more"]')`;
      await p.go({ project: null, screen: { kind: "none" } }, `!!${MORE}`);
      await p.press(MORE);
      await p.until(`!!document.querySelector('.u-more .u-more-b')`, 5000);
      await sleep(500);
      const before = await p.run(`(() => { const s = ${visible(".u-sheet-in")}; return { top: s.getBoundingClientRect().top, rows: s.querySelectorAll('.u-more-b').length }; })()`);
      await p.forget();
      const { n, got } = await p.strip(`sheet closes ${mode}`, `document.querySelector('.u-more .u-sheet-x').click();`, `(() => { const s = document.querySelector('[data-u-leave].u-sheet'), k = document.querySelector('[data-u-leave="scrim"]'), hit = document.elementFromPoint(195, 740); return { top: s?.getBoundingClientRect().top, rows: s?.querySelectorAll('.u-more-b').length, o: k && +getComputedStyle(k).opacity, real: [...document.querySelectorAll('.u-sheet-in')].filter((e) => !e.matches('[data-u-leave]') && e.getClientRects().length).length, live: !!hit && !hit.closest('[data-u-leave]'), open: ${HAUNTED} }; })()`);
      check(`sheet ${mode}: its picture starts where it stood, whole, and slides off the foot`, n > 0 && Math.abs(got[0].top - before.top) < 1.5 && got.every((g) => g.rows === before.rows) && got.every((g, i) => !i || g.top >= got[i - 1].top) && got.at(-1).top > 820, { before, got });
      check(`sheet ${mode}: the sheet itself is gone, the page under it live, and nothing reads as open`, got.every((g) => g.real === 0 && g.live && g.open.length === 0), got);
      await p.clean(`sheet ${mode}`);
      lawful(`sheet ${mode}`, await p.seen());
      await p.forget();
      await p.press(`document.querySelector('.u-dock [data-tab="needs"]')`);
      await p.until(`document.querySelector('.u-dock [data-tab="needs"]')?.getAttribute('aria-current') === 'page'`, 5000);
      await sleep(60);
      check(`dock ${mode}: the place gone to beats once`, (await p.seen()).filter((a) => a.tag === "svg" && a.kf[1]?.scale > 1).length === 1, await p.seen());
      const TAB = `[...document.querySelectorAll('.mbi-tabs .mbi-tab')].find((t) => t.getAttribute('aria-selected') !== 'true')`;
      await p.until(`!!${TAB}`);
      await sleep(400);
      await p.forget();
      const line = await p.strip(`inbox line ${mode}`, `${TAB}.click();`, `getComputedStyle(document.querySelector('.mbi-tabs'), '::before').clipPath`, { clip: `document.querySelector('.mbi-tabs')` });
      const xs = line.got.map((c) => cut(c)?.[3]);
      check(`inbox line ${mode}: it glides along its rule`, line.n > 0 && xs.every((x) => x !== undefined) && Math.abs(xs.at(-1) - xs[0]) > 30, line.got);
      await p.clean(`inbox line ${mode}`);
      await p.close(`phone ${mode}`);
    }
  });

  await step("a message sent", async () => {
    const p = await open("phone");
    const RTE = `document.querySelector('.th form.comp .rte')`;
    await p.go({ project, screen: { kind: "thread", id: threads.at(-1) } }, `!!${RTE}`);
    await p.press(RTE);
    // The tap puts the keyboard up on a device; here the field is given the focus the tap asked for.
    await p.run(`(${RTE}.focus(), true)`);
    await p.page.keyboard.type("Ship it when it is green.");
    await p.until(`!${RTE}.hasAttribute('data-empty')`, 3000);
    await p.forget();
    await p.press(`document.querySelector('.th form.comp .snd')`);
    await p.until(`window.__n9d.some((a) => /me-snt/.test(a.on))`, 5000).catch(() => null);
    await sleep(500);
    const seen = await p.seen();
    check("sent: the bubble grows once", seen.filter((a) => /\bme\b/.test(a.on)).length === 1, seen);
    lawful("sent", seen);
    await p.clean("sent");
    await p.close("sent");
  });

  await step("less motion", async () => {
    const p = await open("phone", { reduced: true });
    const MORE = `document.querySelector('.u-dock [data-tab="more"]')`;
    await p.go({ project: null, screen: { kind: "none" } }, `!!${MORE}`);
    await p.press(MORE);
    await p.until(`!!document.querySelector('.u-more .u-more-b')`, 5000);
    await p.run(`(document.querySelector('.u-more .u-sheet-x').click(), true)`);
    await sleep(60);
    check("less motion: nothing plays, no picture is made", (await p.seen()).length === 0 && (await p.run(`document.querySelectorAll('[data-u-leave], [data-u-glide]').length`)) === 0, await p.seen());
    const KIT = visible(".u-switch:not(:disabled, [aria-disabled='true'])");
    await p.go({ project: null, screen: { kind: "settings-page", area: "notifications" } }, `!!${KIT}`);
    const t = await p.run(`(() => { const s = ${KIT}; return [getComputedStyle(s.querySelector('i')).transitionDuration, getComputedStyle(s.querySelector('i'), '::after').content]; })()`);
    check("less motion: a switch has no stretch and no spring", t[1] === "none" && t[0].split(",").every((d) => parseFloat(d) <= 0.12), t);
    await p.close("less motion");
  });
} finally {
  await browser.close().catch(() => {});
  demo.kill("SIGTERM");
  await sleep(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
const bad = checks.filter((c) => !c.ok);
writeFileSync(join(OUT, `${ENGINE}.json`), J({ engine: ENGINE, checks }, null, 1));
console.log(`N9D_MOTION ${ENGINE}: ${checks.length - bad.length} of ${checks.length} checks pass${failed.length ? `; not run to the end: ${failed.join(", ")}` : ""}`);
process.exit(bad.length ? 1 : 0);
