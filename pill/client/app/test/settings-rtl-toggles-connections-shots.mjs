// Pictures of Settings' toggles and Devices' Connections, left to right and right to left, for the UI quality gate's look
// by eye (engineering/ui-quality-gate) of itm_01MAFY6G3HVXCJHE8B3DX5AEWJ (the redesign: waves/active #55215), and the
// ways there and the measures that settings-rtl-toggles-connections.test.mjs holds each pass to: one place says what is
// opened and what is read.
//
// The real app on a real hub (demo/run.mjs): the desktop (1440x900, a mouse), a narrow window with the sidebar open
// (640x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), in Ink (Dark) and Paper (Light).
//   - Devices, Connections as a real setup has it (`seed`): the way this computer was paired by in use, Tailscale ready,
//     pill.link off, and the local network offered; the main set, and a way's menu open;
//   - its hard case: a way held to, one unreachable at a long address, and an address refused;
//   - Models, Claude Code: switches off and on, their names and hints;
//   - Model prices: a price's editor, its foot in view (Reset to default across from Cancel and Save).
// Run as a program it takes the pictures; imported, it starts nothing. `--before` takes Connections alone, left to right
// in Dark, one a size: for the build from before the redesign, on the same seed.
//
//   CHROME=… node test/settings-rtl-toggles-connections-shots.mjs <folder> [--dist <built app>] [--before]

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer } from "node:tls";
import { fileURLToPath } from "node:url";
import { PHONE_MAX, openApp } from "./browser.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export const VIEWS = {
  desktop: { name: "desktop", width: 1440, height: 900, finger: false },
  narrow: { name: "narrow", width: 640, height: 900, finger: false },
  tablet: { name: "tablet", width: 834, height: 1194, finger: true },
  phone: { name: "phone", width: 390, height: 844, finger: true },
};
/** Where the price editor's foot is looked at: those, the three columns too narrow for its three buttons in a row (or with
 *  no room to spare for a wider system font: `folded`), and the narrowest common phone that keeps them on one. */
export const FOOT_VIEWS = {
  ...VIEWS,
  small: { name: "small-phone", width: 320, height: 568, finger: true },
  tight: { name: "tight", width: 612, height: 900, finger: false },
  folded: { name: "folded-phone", width: 336, height: 748, finger: true },
  slim: { name: "slim-phone", width: 360, height: 780, finger: true },
};
export const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];
/** Left to right (the control), then right to left by a `dir` attribute and by the page's CSS `direction` alone. */
export const WAYS = {
  ltr: [`true`, `true`],
  attr: [`document.documentElement.dir = 'rtl'; true`, `document.documentElement.removeAttribute('dir'); true`],
  css: [`document.documentElement.style.direction = 'rtl'; true`, `document.documentElement.style.removeProperty('direction'); true`],
};
/** The page turned `way`, `fn` run, and the page turned back. */
export async function turned(app, way, fn) {
  await app.run(WAYS[way][0]);
  await wait(300);
  try {
    return await fn();
  } finally {
    await app.run(WAYS[way][1]);
    await wait(150);
  }
}

/** The hub's address on the tailnet, one no one answers at, and the local network's it offers. */
export const TAILNET = "studio.tail4f2a.ts.net";
export const AWAY = "studio-gmktec-server.tail4f2a9b.ts.net";
export const LAN = "http://192.168.1.20:4100";

/**
 * `https://<TAILNET>` for this machine alone, as `tailscale serve` is on a real one: https in front of the hub's own
 * port (`to`), a little way off (`far` ms), so a way there is truly dialled, proved and timed.
 */
async function tailnet(far = 24) {
  const dir = mkdtempSync(join(tmpdir(), "pill-tls-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${TAILNET}`, "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stdio: "ignore" });
    const at = { to: 0, port: 0, close: () => {} };
    const open = new Set();
    const server = createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (line) => {
      const up = connect(at.to, "127.0.0.1");
      for (const [a, b] of [[line, up], [up, line]]) {
        open.add(a);
        a.on("error", () => b.destroy());
        a.on("close", () => (open.delete(a), b.destroy()));
      }
      line.on("data", (d) => setTimeout(() => up.writable && up.write(d), far));
      up.pipe(line);
    });
    await new Promise((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
    at.port = server.address().port;
    at.close = () => {
      for (const l of open) l.destroy();
      server.close();
    };
    return at;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The app at view `v`, its pointer that view's own. One view an app: a browser that once emulated a finger keeps no mouse.
 * `signal`: a test's own (`openApp`'s).
 */
export async function open(v, { dist = "", signal = null } = {}) {
  process.env.PILL_HUB_TAILSCALE_URL = `https://${TAILNET}`;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_LAN_URL: LAN });
  const tail = await tailnet();
  let app = null;
  try {
    const none = "127.0.0.1:9";
    app = await openApp({ width: v.width, height: v.height, hover: !v.finger, dist, signal, chrome: ["--ignore-certificate-errors", `--host-resolver-rules=MAP ${TAILNET} 127.0.0.1:${tail.port}, MAP ${AWAY} ${none}, MAP hub.example.com ${none}, MAP 192.168.1.20 ${none}`] });
    const local = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "workspace" }), "--data", app.hub]).toString()).result[0].row.connection.local;
    app.hubPort = tail.to = Number(new URL(local).port);
    const close = app.close;
    app.close = async () => {
      tail.close();
      await close();
    };
    await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 0, mobile: v.width <= PHONE_MAX });
    if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`matchMedia('(pointer: ${v.finger ? "coarse" : "fine"})').matches`, 5_000);
    return app;
  } catch (e) {
    tail.close();
    await app?.close();
    throw e;
  }
}

const PAGE = `document.querySelector('.us-page')`;
const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '').trim()`;
const click = (app, el, what) => app.run(`(() => { const e = ${el}; if (!e) throw new Error(${J(`nothing to press: ${what}`)}); e.click(); return true; })()`);
const type = (el, words) => `(() => { const i = ${el}; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(words)}); i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;

/** A Settings page by its address, in `mode`, loaded afresh. */
async function goto(app, mode, hash, title) {
  // From another document, so the app starts again on what is kept now, even at the address it is at.
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
  await wait(400);
  await app.run(`location.hash = ${J(hash)}; true`);
  await app.until(`${TITLE} === ${J(title)}`, 20_000);
}
const settle = async (app) => {
  await app.run(`document.activeElement?.blur?.(); true`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await wait(450);
};

/** Models, Claude Code, with a switch off right beside one that is on, both in view. */
export async function openClaudeCode(app, mode) {
  await goto(app, mode, "#/settings/models/claude-code", "Claude Code");
  const list = `[...${PAGE}.querySelectorAll('.u-list .u-toggle > .u-switch')]`;
  await app.until(`${list}.length >= 2`, 20_000);
  const on = (i) => `${list}[${i}].getAttribute('aria-checked')`;
  if ((await app.run(on(0))) === (await app.run(on(1)))) {
    const was = await app.run(on(1));
    await click(app, `${list}[1]`, "the second switch");
    await app.until(`${on(1)} !== ${J(was)} && ${list}[1].getAttribute('aria-busy') !== 'true'`, 15_000);
  }
  await app.run(`${list}[0].scrollIntoView({ block: 'center' }); true`);
  await settle(app);
}

const sec = (name) => `[...document.querySelectorAll('.us-page section')].find((s) => s.querySelector(':scope > h2')?.textContent === ${J(name)})`;
export const WAYS_SEC = sec("Ways to reach your hub");
const button = (within, words) => `[...(${within})?.querySelectorAll('button') ?? []].find((b) => b.textContent.trim() === ${J(words)})`;
const row = (name) => `[...${WAYS_SEC}.querySelectorAll('.dcx-r')].find((li) => li.querySelector('.u-toggle-n').textContent.trim() === ${J(name)})`;
const stateOf = (r) => `(${r}?.querySelector('.dcx-st')?.textContent.trim() ?? '')`;
const wayTo = (url) => `[...${WAYS_SEC}.querySelectorAll('.dcx-r')].find((li) => li.dataset.route?.endsWith(${J(url)}))`;

/** The ways this device keeps, put there before the app starts again: `routes(port, e2e)`, and the one `pinned`. */
async function keep(app, routes, pinned = null) {
  await app.until(`(() => { const c = JSON.parse(localStorage.getItem('pill.hub') ?? 'null'); return !!c?.keys?.hub && !!c.keys.e2e; })()`, 30_000);
  const c = JSON.parse(await app.run(`localStorage.getItem('pill.hub')`));
  const url = `ws://127.0.0.1:${app.hubPort}/`;
  const next = { ...c, url, routes: routes(app.hubPort, c.keys.e2e), pinned };
  await app.run(`localStorage.setItem('pill.hub', ${J(J(next))}); true`);
}
const direct = (kind, url, more = {}) => ({ id: `${kind}:${url}`, kind, url, on: true, from: "hub", ...more });
const paired = (port) => direct("local", `ws://127.0.0.1:${port}/`, { paired: true });

/** Devices, Connections as a real setup has it: this computer in use, Tailscale ready, pill.link off, the local network offered. */
export async function openConnections(app, mode) {
  await keep(app, (port, e2e) => [paired(port), direct("tailscale", `wss://${TAILNET}/`), { id: "relay:pill.link", kind: "relay", url: "wss://pill.link/", relay: { relayUrl: "https://pill.link", hubKey: e2e }, on: false, from: "hub" }]);
  await goto(app, mode, "#/settings/devices/connections", "Connections");
  await app.until(`${WAYS_SEC}?.querySelectorAll('.dcx-r').length === 3 && [...document.querySelectorAll('.us-page button')].some((b) => /^Add Local network$/i.test(b.getAttribute('aria-label') ?? b.textContent.trim()))`, 20_000);
  const settled = `/^In use, /.test(${stateOf(row("This computer"))}) && /^Ready, /.test(${stateOf(row("Tailscale"))})`;
  for (let i = 0; i < 3 && !(await app.until(settled, 6_000).catch(() => false)); i++) await click(app, button(WAYS_SEC, "Test all"), "Test all");
  await app.until(settled, 10_000);
  await settle(app);
}

/** A row's menu, open. */
export async function openMenu(app, name) {
  await click(app, `${row(name)}.querySelector('.us-more')`, `${name}'s ⋯`);
  await app.until(`!!document.querySelector('.u-menu .u-menu-i')?.getClientRects().length`, 5_000);
  await wait(500);
}
export async function closeMenu(app) {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.until(`![...document.querySelectorAll('.u-menu')].some((m) => m.getClientRects().length)`, 5_000);
}

/**
 * The hard case: two ways of one kind, one at a long address no one answers at, one of the person's own, and an address
 * typed in and refused. `held`: this screen is held to the second, "Pinned" or for now ("Temporary", over a pin).
 */
export async function openHard(app, mode, held) {
  const second = (port) => `ws://localhost:${port}/`;
  await keep(app, (port) => [paired(port), direct("local", second(port), { from: "manual" }), direct("tailscale", `wss://${AWAY}/`), direct("custom", "wss://hub.example.com/pill/", { from: "manual" })]);
  await goto(app, mode, "#/settings/devices/connections", "Connections");
  await app.until(`${WAYS_SEC}?.querySelectorAll('.dcx-r').length === 4`, 20_000);
  await click(app, button(WAYS_SEC, "Test all"), "Test all");
  await app.until(`${stateOf(row("Tailscale"))} === 'Unreachable'`, 30_000);
  const choose = async (r, words) => {
    await click(app, `${r}.querySelector('.us-more')`, "a way's ⋯");
    await app.until(`!!document.querySelector('.u-menu .u-menu-i')?.getClientRects().length`, 5_000);
    await click(app, `[...document.querySelectorAll('.u-menu .u-menu-i')].find((i) => i.querySelector('.u-menu-l').textContent.trim() === ${J(words)})`, words);
    await app.until(`![...document.querySelectorAll('.u-menu')].some((m) => m.getClientRects().length)`, 5_000);
  };
  // Both of this computer's addresses answer as fast as each other: the pin says which is in use before the other is used.
  if (held === "Temporary") {
    await choose(wayTo(`127.0.0.1:${app.hubPort}/`), "Pin");
    await app.until(`/^In use/.test(${stateOf(wayTo(`127.0.0.1:${app.hubPort}/`))})`, 20_000);
  }
  await choose(wayTo(`localhost:${app.hubPort}/`), held === "Temporary" ? "Use now" : "Pin");
  await app.until(`${WAYS_SEC}.querySelector(':scope > .u-set-note').textContent === ${J(held)} && /^In use/.test(${stateOf(wayTo(`localhost:${app.hubPort}/`))})`, 20_000);
  const add = `document.querySelector('.us-page form.dcx-add')`;
  await app.run(type(`${add}.querySelector('input')`, "127.0.0.1:1"));
  await click(app, `${add}.querySelector('button[type=submit]')`, "Add");
  await app.until(`!!${button(add, "Add anyway")}`, 15_000);
  await settle(app);
}

const EDITOR = `document.querySelector('.us-page .r5p form.r5p-ed')`;
/** Models, Model prices: a model with a price of its own, its editor open, so Reset to default is there. */
export async function openPrices(app, mode) {
  await goto(app, mode, "#/settings/models/prices", "Model prices");
  const list = `document.querySelector('.us-page .r5p')`;
  await app.until(`(${list}?.querySelectorAll('.r5p-pick').length ?? 0) > 0`, 20_000);
  if (!(await app.run(`!!${list}.querySelector('.r5p-row .r5p-own')`))) {
    await click(app, `${list}.querySelector('.r5p-pick')`, "a model's price");
    await app.until(`!!${EDITOR}`, 10_000);
    await app.run(type(`${EDITOR}.querySelector('.r5p-grid .r5p-f input')`, "2.5"));
    await click(app, button(EDITOR, "Save"), "Save");
    await app.until(`!${EDITOR} && !!${list}.querySelector('.r5p-row .r5p-own')`, 20_000);
  }
  await click(app, `${list}.querySelector('.r5p-row:has(.r5p-own) .r5p-pick')`, "the model priced here");
  await app.until(`!!${EDITOR}?.querySelector('.r5p-reset')`, 10_000);
  await app.run(`${EDITOR}.querySelector('.r5p-acts').scrollIntoView({ block: 'center' }); true`);
  await settle(app);
}

// ---- The measures. Each is an expression whose value is `{ bad: [words], ... }`, `bad` empty when the page holds. ----

const LIB = `
  const J = JSON.stringify, r1 = (n) => Math.round(n * 10) / 10;
  const page = document.querySelector('.us-page');
  const seen = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0;
  const rtlOf = (e) => getComputedStyle(e).direction === 'rtl';
  /** The words of 'e' as laid out. */
  const words = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
  /** The box inside the padding: what words start from. */
  const inner = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return { left: b.left + parseFloat(s.paddingLeft), right: b.right - parseFloat(s.paddingRight) }; };
  /** How far 'a' is from 'b' at the start (or end) edge, by the direction. */
  const off = (rtl, side, a, b) => (rtl === (side === 'start') ? Math.abs(a.right - b.right) : Math.abs(a.left - b.left));
`;

/** Every switch: its knob whole inside the drawn track, 3px from the start while off, 3px from the end while on. */
export const KNOBS = `(() => { ${LIB}
  const bad = [];
  let on = 0, offs = 0;
  for (const s of [...page.querySelectorAll('.u-switch')].filter(seen)) {
    const b = s.getBoundingClientRect(), af = getComputedStyle(s, '::after'), k = s.querySelector(':scope > i').getBoundingClientRect();
    const drawn = af.content !== 'none' && af.content !== 'normal';
    const left = drawn ? b.left + parseFloat(af.left) : b.left, right = drawn ? b.right - parseFloat(af.right) : b.right;
    const rtl = rtlOf(s), checked = s.getAttribute('aria-checked') === 'true';
    checked ? on++ : offs++;
    const who = (s.closest('.u-toggle')?.querySelector('.u-toggle-n')?.textContent.trim() ?? s.getAttribute('aria-label')) + (checked ? ' on' : ' off') + (rtl ? ' rtl' : ' ltr');
    if (k.left < left - 0.5 || k.right > right + 0.5) bad.push(who + ': knob ' + r1(k.left - left) + '..' + r1(k.right - left) + ' outside its track 0..' + r1(right - left));
    const gap = checked === rtl ? k.left - left : right - k.right;
    if (Math.abs(gap - 3) > 0.6) bad.push(who + ': knob ' + r1(gap) + 'px from the ' + (checked ? 'end' : 'start') + ' of its track, not 3');
  }
  return { bad, on, off: offs };
})()`;

/** Every toggle: its name (and hint) starts at its words' start edge, and those stand at the row's start. */
export const LABELS = `(() => { ${LIB}
  const bad = [];
  let names = 0, hints = 0;
  for (const t of [...page.querySelectorAll('.u-toggle')].filter(seen)) {
    const box = t.querySelector('.u-toggle-t'), rtl = rtlOf(t);
    if (off(rtl, 'start', box.getBoundingClientRect(), inner(t)) > 1) bad.push(J(box.textContent) + ': its words are not at the row\\'s start');
    for (const e of box.querySelectorAll('.u-toggle-n, .u-toggle-s')) {
      e.matches('.u-toggle-n') ? names++ : hints++;
      const d = off(rtl, 'start', words(e), box.getBoundingClientRect());
      if (d > 1) bad.push(J(e.textContent) + (rtl ? ' rtl' : ' ltr') + ': starts ' + r1(d) + 'px off the start edge');
    }
  }
  return { bad, names, hints };
})()`;

/**
 * The first drawn element of `sel`, given English, Arabic and Hebrew words that end in a full stop (its own put back):
 * the stop stands after the phrase as that language reads, and the phrase still starts at the element's start edge.
 * A `<bdi>`'s words are given in a fresh one, as the app mounts them: Chrome reads a `<bdi>`'s direction as it is put in
 * the page, and, where no `dir` was ever said, not again when its text alone is changed.
 */
export const STOPS = (sel, { flush = true } = {}) => `(() => { ${LIB}
  const e = [...document.querySelectorAll(${J(sel)})].find(seen);
  if (!e) return { bad: ['nothing drawn for ' + ${J(sel)}] };
  const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  let node = walk.nextNode();
  while (node && !node.data.trim()) node = walk.nextNode();
  if (!node) return { bad: ['no words in ' + ${J(sel)}] };
  const was = node.data, own = node.parentElement, isolated = own.tagName === 'BDI', rtl = rtlOf(e), bad = [];
  let drawn = own;
  const at = (i) => { const g = document.createRange(); g.setStart(node, i); g.setEnd(node, i + 1); return g.getBoundingClientRect(); };
  try {
    for (const [lang, text, reads] of [['English', 'Runs in one go.', 'ltr'], ['Arabic', '\\u062a\\u0639\\u0645\\u0644 \\u0645\\u0639\\u0627.', 'rtl'], ['Hebrew', '\\u05e4\\u05d5\\u05e2\\u05dc \\u05d9\\u05d7\\u05d3.', 'rtl']]) {
      if (isolated) { const b = own.cloneNode(false); node = document.createTextNode(text); b.append(node); drawn.replaceWith(b); drawn = b; } else node.data = text;
      const first = at(0), stop = at(text.length - 1);
      if (reads === 'ltr' ? stop.left < first.right : stop.right > first.left) bad.push(${J(sel)} + ' ' + (rtl ? 'rtl' : 'ltr') + ': the full stop of the ' + lang + ' words is at their start');
      if (${flush} && off(rtl, 'start', words(e), inner(e)) > 1) bad.push(${J(sel)} + ' ' + (rtl ? 'rtl' : 'ltr') + ': the ' + lang + ' words left the start edge');
    }
  } finally {
    if (isolated) drawn.replaceWith(own); else node.data = was;
  }
  return { bad };
})()`;

/**
 * Connections' rows, the kept ways' and the offered ones': names and addresses on the list's start edge, switches and
 * "Paired" on one end edge, the dots in the middle of their button and it on the column's edge (12 past the rows' on the
 * phone, in the panel's padding), 56 high unless something in the row wraps, no address cut,
 * nothing past the section; and the word beside the section's name level with it, at its end and never over it.
 */
export const ROWS = `(() => { ${LIB}
  const bad = [], s = ${WAYS_SEC}, rtl = rtlOf(s), lists = [...page.querySelectorAll('ul:is(.dcx-l, .dcx-o)')].filter(seen);
  const end = (b) => (rtl ? b.left : b.right);
  const ends = [];
  let rows = 0, wraps = 0, whole = 0, dots = 0, states = 0, under = 0;
  for (const ul of lists) {
    const li = inner(ul);
    for (const r of ul.querySelectorAll(':scope > .dcx-r')) {
      rows++;
      const n = r.querySelector('.u-toggle-n'), a = r.querySelector('.u-toggle-s'), st = r.querySelector('.dcx-st'), rb = r.getBoundingClientRect(), who = J(n.textContent) + (rtl ? ' rtl' : ' ltr');
      if (off(rtl, 'start', words(n), li) > 1) bad.push(who + ': its name is ' + r1(off(rtl, 'start', words(n), li)) + 'px off the start edge');
      if (a) {
        const w = words(a), b = a.getBoundingClientRect();
        if (off(rtl, 'start', w, li) > 1) bad.push(who + ': its address is ' + r1(off(rtl, 'start', w, li)) + 'px off the start edge');
        if (w.left < b.left - 0.5 || w.right > b.right + 0.5 || w.bottom > b.bottom + 2 || a.scrollWidth > a.clientWidth + 1) bad.push(who + ': its address is cut');
        else whole++;
      }
      const wrapped = r.querySelector('.dcx-w').getBoundingClientRect().height > 24 || (a && a.getBoundingClientRect().height > 20);
      if (wrapped) wraps++;
      else if (Math.abs(rb.height - 56) > 1) bad.push(who + ': ' + r1(rb.height) + 'px high, not 56');
      if (st) states++;
      if (st && words(st).top >= words(n).bottom - 4) under++;
      if (wrapped && st && words(st).top > words(n).top + 8 && off(rtl, 'start', st.getBoundingClientRect(), li) > 1) bad.push(who + ': its state wrapped off the start edge');
      const e = r.querySelector('.u-switch, .dcx-p');
      if (e) ends.push([who, end(e.matches('.dcx-p') ? words(e) : e.getBoundingClientRect())]);
      const m = r.querySelector(':scope > .us-more path') ?? r.querySelector(':scope > .us-more use');
      if (m) {
        dots++;
        const more = r.querySelector(':scope > .us-more').getBoundingClientRect(), g = r.querySelector(':scope > .us-more .u-ic').getBoundingClientRect();
        const mid = (g.left + g.right - more.left - more.right) / 2, past = rtl ? li.left - more.left : more.right - li.right, want = document.documentElement.dataset.uAt === 'phone' ? 12 : 0;
        if (Math.abs(mid) > 0.5) bad.push(who + ': the dots are ' + r1(mid) + 'px off the middle of their button');
        if (Math.abs(past - want) > 1) bad.push(who + ': the button ends ' + r1(past) + 'px past the rows, not ' + want);
      }
      const add = r.querySelector(':scope .u-btn');
      if (add && Math.abs(end(add.getBoundingClientRect()) - end(li)) > 1) bad.push(who + ': Add is off the list\\'s end');
    }
  }
  for (const [who, x] of ends) if (Math.abs(x - ends[0][1]) > 1) bad.push(who + ': its end stands ' + r1(x - ends[0][1]) + 'px off the first row\\'s');
  const h = words(s.querySelector(':scope > h2')), note = s.querySelector(':scope > .u-set-note'), w = words(note), sb = s.getBoundingClientRect();
  const x = Math.min(h.right, w.right) - Math.max(h.left, w.left), y = Math.min(h.bottom, w.bottom) - Math.max(h.top, w.top);
  if (x > 0 && y > 0) bad.push('the word is ' + r1(x) + 'px over the section\\'s name');
  const level = Math.abs((h.top + h.bottom) / 2 - (w.top + w.bottom) / 2);
  if (level > 1) bad.push('the word is ' + r1(level) + 'px off the name\\'s line');
  if (Math.abs(end(w) - end(sb)) > 1) bad.push('the word is off the section\\'s end');
  const d = document.documentElement;
  for (const e of [d, page]) if (e.scrollWidth > e.clientWidth + 1) bad.push('the page scrolls sideways');
  return { bad, rows, ends: ends.length, whole, wraps, dots, states, under, column: r1(inner(document.querySelector('.us-page > .u-body > .u-col')).right - inner(document.querySelector('.us-page > .u-body > .u-col')).left), word: note.textContent, width: r1(sb.width), presses: [...s.querySelectorAll('.dcx-r')].map((r) => [...r.querySelectorAll('button')].length) };
})()`;

/**
 * The price editor's foot: where each button starts and ends, from the foot's own start edge by its direction, so a
 * page turned right to left reads the same as one left to right. Reset to default starts at the foot's start, no wider
 * than its words, and Save ends at its end; on one line where the three fit, else (`above`) Reset on a row of its own
 * over Cancel and Save, so what is drawn is in the Tab key's order.
 */
export const FOOT = `(() => { ${LIB}
  const f = document.querySelector('.r5p form.r5p-ed .r5p-acts'), rtl = rtlOf(f), fb = inner(f), bad = [];
  const btn = Object.fromEntries([...f.querySelectorAll('button')].map((b) => [b.textContent.trim(), b]));
  const by = Object.fromEntries(Object.entries(btn).map(([n, b]) => [n, b.getBoundingClientRect()]));
  const reset = by['Reset to default'], cancel = by.Cancel, save = by.Save;
  if (off(rtl, 'start', reset, fb) > 1) bad.push('Reset is ' + r1(off(rtl, 'start', reset, fb)) + 'px off the foot\\'s start');
  if (off(rtl, 'end', save, fb) > 1) bad.push('Save is ' + r1(off(rtl, 'end', save, fb)) + 'px off the foot\\'s end');
  if (Math.abs(cancel.top - save.top) > 1) bad.push('Cancel and Save are on two lines');
  const pad = getComputedStyle(btn['Reset to default']), own = words(btn['Reset to default']).width + parseFloat(pad.paddingLeft) + parseFloat(pad.paddingRight);
  if (reset.width > own + 2) bad.push('Reset is stretched: ' + r1(reset.width) + 'px for ' + r1(own));
  const above = reset.bottom <= save.top;
  if (!above && Math.abs(reset.top - save.top) > 1) bad.push('Reset is neither on Save\\'s line nor over it');
  for (const [n, r] of Object.entries(by)) if (r.left < fb.left - 1 || r.right > fb.right + 1) bad.push(n + ' is past the foot');
  return { bad, above, width: r1(fb.right - fb.left), order: Object.entries(by).map(([n, r]) => { const [from, to] = rtl ? [fb.right - r.right, fb.right - r.left] : [r.left - fb.left, r.right - fb.left]; return [n, Math.round(from), Math.round(to)]; }) };
})()`;

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  const args = process.argv.slice(2);
  const di = args.indexOf("--dist");
  const dist = di >= 0 ? resolve(args.splice(di, 2)[1]) : "";
  const bi = args.indexOf("--before");
  const before = bi >= 0 && !!args.splice(bi, 1);
  const out = resolve(args[0] ?? "settings-rtl-shots");
  mkdirSync(out, { recursive: true });
  const notes = {};
  const missed = [];
  const size = (v) => `${v.name}-${v.width}x${v.height}`;
  for (const v of Object.values(before ? VIEWS : FOOT_VIEWS)) {
    const app = await open(v, { dist });
    const take = async (tag, probes = {}) => {
      await app.shot(join(out, `${tag}.png`));
      notes[tag] = {};
      for (const [k, p] of Object.entries(probes)) notes[tag][k] = await app.run(p);
      const bad = Object.values(notes[tag]).flatMap((r) => r.bad);
      if (bad.length) missed.push(`${tag}: ${bad.join("; ")}`);
      console.log(`shot ${tag}${bad.length ? ` MISS ${bad.join("; ")}` : ""}`);
    };
    const attempt = async (name, fn) => {
      try {
        await fn();
      } catch (e) {
        missed.push(`${name} ${v.name}: ${String(e?.message ?? e).slice(0, 500)}`);
        console.log(`MISS ${missed.at(-1)}`);
      }
    };
    try {
      if (before) {
        await attempt("before", async () => {
          await openConnections(app, "ink");
          await take(`before-connections-${size(v)}-dark-ltr`);
        });
        continue;
      }
      for (const m of MODES) {
        await attempt(`prices ${m.name}`, async () => {
          await openPrices(app, m.mode);
          for (const way of ["ltr", "attr"]) await turned(app, way, () => take(`prices-${size(v)}-${m.name}-${way === "ltr" ? "ltr" : "rtl"}`, { FOOT }));
        });
        if (!Object.values(VIEWS).includes(v)) continue;
        await attempt(`connections ${m.name}`, async () => {
          await openConnections(app, m.mode);
          for (const way of ["ltr", "attr"]) await turned(app, way, () => take(`connections-${size(v)}-${m.name}-${way === "ltr" ? "ltr" : "rtl"}`, { KNOBS, LABELS, ROWS }));
          // The pointer's own look, on the row in use and on a `⋯`: for the design's eye.
          if (v.name === "desktop" && m.name === "dark")
            for (const [name, on] of [["row", `${row("This computer")}.querySelector('.u-toggle-t')`], ["more", `${row("Tailscale")}.querySelector('.us-more')`]]) {
              const p = await app.run(`(() => { const b = ${on}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
              await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
              await wait(450);
              await take(`connections-hover-${name}-${size(v)}-dark-ltr`);
              await settle(app);
            }
          for (const way of v.name === "phone" ? ["ltr"] : v.name === "desktop" && m.name === "dark" ? ["ltr", "attr"] : [])
            await turned(app, way, async () => {
              await openMenu(app, "Tailscale");
              await take(`connections-menu-${size(v)}-${m.name}-${way === "ltr" ? "ltr" : "rtl"}`);
              await closeMenu(app);
            });
        });
        if (v.name === "phone" || v.name === "desktop")
          await attempt(`claude-code ${m.name}`, async () => {
            await openClaudeCode(app, m.mode);
            for (const way of v.name === "phone" && m.name === "dark" ? ["ltr", "attr"] : ["attr"]) await turned(app, way, () => take(`claude-code-${size(v)}-${m.name}-${way === "ltr" ? "ltr" : "rtl"}`, { KNOBS, LABELS }));
          });
      }
      if (v.name === "phone" || v.name === "narrow")
        await attempt("hard", async () => {
          await openHard(app, "ink", v.name === "phone" ? "Pinned" : "Temporary");
          for (const way of ["ltr", "attr"]) await turned(app, way, () => take(`connections-hard-${size(v)}-dark-${way === "ltr" ? "ltr" : "rtl"}`, { KNOBS, LABELS, ROWS }));
        });
    } finally {
      await app.close();
    }
  }
  writeFileSync(join(out, "notes.json"), J({ missed, notes }, null, 1));
  console.log(`${Object.keys(notes).length} shots in ${out}; ${missed.length} missed`);
  process.exit(missed.length ? 1 : 0);
}
