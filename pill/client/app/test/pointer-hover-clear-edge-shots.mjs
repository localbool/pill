// The clear-edge icon buttons under the hover lift (pointer-hover.css; waves/active #44243): a button whose circle is
// painted inside a 44px box (its border or padding clear, its fill clipped to the middle) rises a pixel and takes its
// fill under a mouse or a trackpad, but casts no shade, so nothing is drawn past the circle it paints. Measured and
// pictured on the real app over the stand-in hub (the lean seed, as canvas-ui.test.mjs: the rich one's slow turns hold
// a new thread's), Ink (dark) and Paper (light), for:
// - a markdown code header's Wrap and Copy, in a thread's reply and in a Wiki doc (`[data-markdown=code-header]`);
// - Play's command block's Wrap and Copy (`.cbhd .u-ib`), in the same thread;
// - a Settings count's − and + (`.us-step > .u-ib`).
// Each against a control on the same screen (a head's `.ib` or another `.u-ib`) that does take the shade, so the lift's
// sheet is proved on.
//
// - iPad 834x1194 with a trackpad (a coarse primary pointer that does not hover, a fine one beside it that does: the
//   launch's own pointer settings, as n8-ipad-ergonomics-shots.mjs): each hovered by the mouse: no shade, up 1px, a 44
//   box painting 32 (code, Play) or 36 (the count). Before and after, cropped close: the old rule (the shade on these
//   buttons, as main drew it) put back in a <style>, pictured, taken out, pictured again.
// - Desktop 1440x900 (a mouse): no shade, up 1px; the control shaded.
// - Phone 390x844 with a mouse (a narrow desktop window, a PWA): the phone's 44px boxes, no shade, up 1px.
// - Phone 390x844, a finger alone: the lift's media never matches; a stuck hover (forced) neither lifts nor shades.
// Every screen pictured whole, per view and mode. Every measure goes to notes.json and the console; it exits 1 on any
// fault, on a screen or button it could not reach, or when nothing was pictured.
//
//   CHROME=… node test/pointer-hover-clear-edge-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp, synced } from "./browser.mjs";

const J = JSON.stringify;
const root = resolve(process.argv[2] ?? "shots/pointer-hover-clear-edge");
const out = join(root, "png");
mkdirSync(join(out, "zoom"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());

const LIFT_MEDIA = "(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)";
/** pointer-hover.css, comments gone: the one list of what is spared the shade (no copy of it here). */
const SHEET = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/design/pointer-hover.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** A selector list split at its top-level commas (never one inside `:is(…)`, `:not(…)` or `[…]`). */
const splitTop = (list) => {
  const parts = [];
  let depth = 0, at = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) parts.push(list.slice(at, i).trim()), (at = i + 1);
  }
  parts.push(list.slice(at).trim());
  return parts.filter(Boolean);
};
/** The `:hover:not(…)` list (the first `:not` after the hover; a later `:not(:where(…))` is the rule's own) of the rule on
 *  the lift's targets whose block opens with `decl`. */
const notOf = (decl) => {
  const m = new RegExp(`([^{}]*\\.scp-b\\):hover:not\\([^{}]*)\\{\\s*${decl}`).exec(SHEET);
  if (!m) throw new Error(`pointer-hover.css: no hover rule opening with ${decl}`);
  const head = m[1], open = head.indexOf(":hover:not(") + ":hover:not(".length;
  let depth = 1, i = open;
  for (; i < head.length && depth; i++) depth += head[i] === "(" ? 1 : head[i] === ")" ? -1 : 0;
  return splitTop(head.slice(open, i - 1));
};
/** The ones pointer-hover.css spares the shade: what its hover shade rule leaves out beyond what the lift itself does
 *  (disabled, dragged). A control is none of them. */
const LIFTED = notOf("translate:");
const STATES = [":disabled", '[aria-disabled="true"]', ".drg", "[data-dragging]"];
if (J(LIFTED) !== J(STATES)) throw new Error(`pointer-hover.css: the lift's :hover:not(…) is ${J(LIFTED)}, not the ${STATES.length} states ${J(STATES)}`);
const SPARED_LIST = notOf("box-shadow:").filter((s) => !LIFTED.includes(s));
if (!SPARED_LIST.length) throw new Error("pointer-hover.css: its hover shade rule spares nothing beyond the lift's own");
const SPARED = SPARED_LIST.join(", ");
/** The rule as main had it for the buttons measured here (a code header's Wrap and Copy, Play's, a Settings count's: each
 *  a `.u-ib`), put back for the "before" picture. Not the Inbox's four: main never shaded them. */
const OLD_SHADED = SPARED_LIST.filter((s) => /\.u-ib(?![\w-])|button\.u-(?:wrap|copy)(?![\w-])/.test(s));
if (!OLD_SHADED.length) throw new Error(`pointer-hover.css: none of the measured buttons is spared (${SPARED})`);
const OLD_RULE = `@media ${LIFT_MEDIA} { @media (prefers-reduced-motion: no-preference) { :root:not([data-dragging]) .bd :is(${OLD_SHADED.join(", ")}):hover:not(:disabled, [aria-disabled="true"], .drg, [data-dragging]) { box-shadow: 0 1px 2px var(--_lift-shade); } } }`;

const VIEWS = [
  { name: "ipad-trackpad", width: 834, height: 1194, kind: "trackpad", lift: true, sized: true, zoom: true },
  { name: "desktop", width: 1440, height: 900, kind: "mouse", lift: true, sized: false, zoom: false },
  { name: "phone-mouse", width: 390, height: 844, kind: "mouse", lift: true, sized: true, zoom: false },
  { name: "phone-touch", width: 390, height: 844, kind: "finger", lift: false, sized: true, zoom: false },
].filter((v) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(v.name));
const TRACKPAD = ["--blink-settings=primaryHoverType=1,availableHoverTypes=3,primaryPointerType=2,availablePointerTypes=6"];
const CANVAS_ASK = "Show me the canvas";
const WIKI_SLUG = "runbooks/clear-edge";
const WIKI_BODY = [
  "# Release config",
  "",
  "The release reads its channel from one object:",
  "",
  "```ts",
  `const release = { channel: "redpill", url: "https://releases.pill.dev/redpill/${"e5f6a7b8".repeat(6)}" };`,
  "export default release;",
  "```",
  "",
  "Change it only through a reviewed wave.",
].join("\n");

const taken = [];
const missed = [];
/** Screens that hold no control the lift shades at all (said, not a fault): another screen of the same frame proves it. */
const absent = [];
const faults = [];
/** The frames (view and mode) a control was measured on. */
const controlled = new Set();
const notes = [];

/** What a button paints (its box less its clear border, and its padding when the fill is clipped to the content box). */
const MEASURE = `((el) => {
  const cs = getComputedStyle(el), r = el.getBoundingClientRect();
  const clip = cs.backgroundClip;
  const bt = parseFloat(cs.borderTopWidth), bl = parseFloat(cs.borderLeftWidth), bb = parseFloat(cs.borderBottomWidth), br = parseFloat(cs.borderRightWidth);
  const pt = parseFloat(cs.paddingTop), pl = parseFloat(cs.paddingLeft), pb = parseFloat(cs.paddingBottom), pr = parseFloat(cs.paddingRight);
  const inset = clip === 'content-box' ? [bt + pt, bl + pl, bb + pb, br + pr] : clip === 'padding-box' ? [bt, bl, bb, br] : [0, 0, 0, 0];
  const r1 = (n) => Math.round(n * 10) / 10;
  return { hover: el.matches(':hover'), boxShadow: cs.boxShadow, translate: cs.translate, bg: cs.backgroundColor, clip, box: { w: r1(r.width), h: r1(r.height) }, paint: { w: r1(r.width - inset[1] - inset[3]), h: r1(r.height - inset[0] - inset[2]) }, cls: el.className.baseVal ?? el.className };
})`;

/** Marks the first shown, enabled control (a head's `.ib` or a `.u-ib` the lift shades) after `skip` of them; null if none. */
const markControl = (skip) => `(() => {
  document.querySelectorAll('[data-phc]').forEach((e) => e.removeAttribute('data-phc'));
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden'; };
  const all = [...document.querySelectorAll('.bd :is(.thh, .mh, .pgh, .sh) .ib, .bd .u-ib')].filter((el) => shown(el) && !el.matches(${J(SPARED)}) && !el.matches(':disabled, [aria-disabled="true"], .drg, [aria-expanded="true"], .u-btn'));
  const el = all[${skip}];
  if (!el) return null;
  el.setAttribute('data-phc', '');
  return { n: all.length, cls: el.className.baseVal ?? el.className, label: el.getAttribute('aria-label') ?? el.title ?? '' };
})()`;

let forced = null;
async function unforce(app) {
  if (forced) await app.send("CSS.forcePseudoState", { nodeId: forced, forcedPseudoClasses: [] }).catch(() => {});
  forced = null;
}
async function rest(app, view) {
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: view.width - 2, y: view.height - 2 }).catch(() => {});
  await unforce(app);
  await wait(250);
}

/** Hover `sel`: the mouse over it, or (a finger alone) `:hover` forced on it as a stuck hover would be. Its measure after. */
async function hover(app, view, sel) {
  const at = await app.run(`(() => { const el = document.querySelector(${J(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, left: r.left, top: r.top }; })()`);
  if (!at || !at.w) return null;
  await rest(app, view);
  if (view.kind === "finger") {
    const { root } = await app.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector: sel });
    if (!nodeId) return null;
    await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
    forced = nodeId;
  } else await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await wait(350);
  const m = await app.run(`${MEASURE}(document.querySelector(${J(sel)}))`);
  return { at, m };
}

async function grab(app, clip, scale = 1) {
  const g = await app.send("Page.captureScreenshot", clip ? { format: "png", clip: { ...clip, scale } } : { format: "png" });
  return g.data;
}
async function save(name, data) {
  const file = join(out, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  taken.push(file);
  return file;
}
/** How many pixels two pictures of one clip differ in (a channel off by more than 6). */
async function changed(app, a, b) {
  return app.run(`(async () => {
    const load = async (d) => { const i = new Image(); i.src = 'data:image/png;base64,' + d; await i.decode(); const c = new OffscreenCanvas(i.naturalWidth, i.naturalHeight); const x = c.getContext('2d'); x.drawImage(i, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
    const [p, q] = await Promise.all([load(${J(a)}), load(${J(b)})]);
    let n = 0;
    for (let i = 0; i < p.data.length; i += 4) if (Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2])) > 6) n++;
    return n;
  })()`);
}

/** One spared button, hovered: its shade, lift, box and painted disc against what the view says; a picture close up, before and after on the iPad. */
async function spared(app, view, tag, what, sel, disc) {
  const got = await hover(app, view, sel);
  if (!got) return missed.push(`${tag} ${what}: no ${sel} shown`);
  const { m, at } = got;
  const row = { shot: tag, what, sel, ...m };
  notes.push(row);
  const say = (f) => faults.push(`${tag} ${what}: ${f} (${J(m)})`);
  if (view.kind !== "finger" && !m.hover) say("the mouse did not hover it");
  if (m.boxShadow !== "none") say(`a shade under the hover: ${m.boxShadow}`);
  if (view.lift && m.translate !== "0px -1px") say(`not up 1px: translate ${m.translate}`);
  if (!view.lift && m.translate !== "none") say(`a finger's stuck hover moved it: translate ${m.translate}`);
  if (view.sized) {
    if (Math.abs(m.box.w - 44) > 0.5 || Math.abs(m.box.h - 44) > 0.5) say(`its box is ${m.box.w}x${m.box.h}, not 44x44`);
    if (Math.abs(m.paint.w - disc) > 0.5 || Math.abs(m.paint.h - disc) > 0.5) say(`it paints ${m.paint.w}x${m.paint.h} (${m.clip}), not ${disc}x${disc}`);
  }
  if (!view.zoom) return row;
  // Close up, before (the old rule back on these buttons) and after (this branch's sheet alone), the mouse kept over it.
  const near = { x: Math.max(0, at.left - 28), y: Math.max(0, at.top - 20), width: at.w + 56, height: at.h + 40 };
  await app.run(`(() => { const st = document.createElement('style'); st.setAttribute('data-ph-old', ''); st.textContent = ${J(OLD_RULE)}; document.head.append(st); return true; })()`);
  await wait(350);
  const before = await app.run(`${MEASURE}(document.querySelector(${J(sel)}))`);
  if (before.boxShadow === "none") say(`the old rule put back cast no shade: ${J(before)}`);
  const b = await grab(app, near, 4);
  await save(`zoom/${tag}-${what}-before`, b);
  await app.run(`document.querySelectorAll('[data-ph-old]').forEach((e) => e.remove()), true`);
  await wait(350);
  const after = await app.run(`${MEASURE}(document.querySelector(${J(sel)}))`);
  if (after.boxShadow !== "none") say(`a shade after the old rule was taken out: ${after.boxShadow}`);
  const a = await grab(app, near, 4);
  await save(`zoom/${tag}-${what}-after`, a);
  row.before = { boxShadow: before.boxShadow, translate: before.translate };
  row.after = { boxShadow: after.boxShadow, translate: after.translate };
  row.ringPixels = await changed(app, b, a);
  // The same picture before and after: the shade the old rule cast never showed, so the crops prove nothing.
  if (!row.ringPixels) say("the before and after crops are the same (no shade ring between them)");
  return row;
}

/** A control on the same screen: shaded and lifted where the lift's media matches, neither under a finger alone. */
async function control(app, view, tag, screen) {
  for (const top of [false, true]) {
    // Then again from the top of every scroller: a head scrolled away with the block hovered above.
    if (top) await app.run(`(() => { scrollTo(0, 0); for (const el of document.querySelectorAll('*')) if (el.scrollTop) el.scrollTop = 0; return true; })()`);
    if (await controlOnce(app, view, tag, screen)) return;
  }
  absent.push(`${tag} control on ${screen}: no ${view.lift ? "shaded " : ""}head .ib or .u-ib on this screen (its head's buttons are not the lift's)`);
}
async function controlOnce(app, view, tag, screen) {
  for (let skip = 0; skip < 6; skip++) {
    const c = await app.run(markControl(skip));
    if (!c) break;
    const got = await hover(app, view, "[data-phc]");
    if (!got) continue;
    const { m } = got;
    // A control whose own sheet sets its shade (none, or its own) is not the lift's: the next one.
    if (view.lift && m.boxShadow === "none") continue;
    notes.push({ shot: tag, what: `control-${screen}`, control: c, ...m });
    if (view.lift) {
      if (m.translate !== "0px -1px") faults.push(`${tag} control on ${screen} (${c.cls}): not up 1px: ${m.translate}`);
    } else if (m.boxShadow !== "none" || m.translate !== "none") faults.push(`${tag} control on ${screen} (${c.cls}): a finger's stuck hover lifted or shaded it: ${J(m)}`);
    controlled.add(tag);
    return true;
  }
  return false;
}

for (const view of VIEWS) {
  const app = await openApp({ width: view.width, height: view.height, hover: view.kind === "mouse", chrome: view.kind === "trackpad" ? TRACKPAD : [] });
  try {
    await app.send("DOM.enable");
    await app.send("CSS.enable");
    const m = (n, v) => ({ name: n, value: v });
    if (view.kind === "finger") {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    // The content: a thread of its own (a reply with a command block, Play, and one with a fenced block), a Wiki doc with a fenced block.
    const project = app.world.projects[0];
    const w = hubCmd(app.hub, "wiki.write", { project, slug: WIKI_SLUG, title: "Release config", summary: "Where the release reads its channel", body: WIKI_BODY, expected_version: 0, change_summary: "New doc" });
    if (!w.ok) missed.push(`${view.name}: wiki.write ${J(w).slice(0, 300)}`);
    await app.until(`typeof __pill !== 'undefined'`, 30_000);
    const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Clear edge", harness: "claude-code" }).answer`);
    if (!made?.ok) throw new Error(`thread.create: ${J(made)}`);
    const thread = made.output.row.id;
    await synced(app, thread);
    const T = J(thread);
    const settled = `(() => { const r = __pill.the().row('thread', ${T}); return r && r.state !== 'running' && !(r.queued ?? []).length; })()`;
    // As canvas-ui.test.mjs: the thread's screen open (nothing watches a thread until it is), each ask sent, its block
    // waited for on screen, the turn let end before the next.
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${T} } })`);
    await app.until(`!!document.querySelector('#th-title')`, 15_000);
    for (const [text, drawn] of [
      [CANVAS_ASK, `!!document.querySelector('.th .cbk .cbhd .u-ib.u-copy')`],
      ["Where does the gateway log the caller's address?", `!!document.querySelector('.th [data-markdown="code-header"] button.u-copy')`],
    ]) {
      const sent = await app.run(`__pill.the().send("thread.send", { thread: ${T}, text: ${J(text)} }).answer`);
      if (!sent?.ok) throw new Error(`thread.send: ${J(sent)}`);
      await app.until(drawn, 90_000).catch(async (e) => {
        const seen = await app.run(`(() => { const r = __pill.the().row('thread', ${T}); return { state: r?.state, turn: r?.turn, queued: (r?.queued ?? []).length, agents: document.querySelectorAll('.th .ag').length, cbk: document.querySelectorAll('.th .cbk').length, headers: document.querySelectorAll('.th [data-markdown="code-header"]').length, last: [...document.querySelectorAll('.th .ag')].at(-1)?.textContent.slice(0, 300) }; })()`).catch(() => null);
        throw new Error(`${e.message} seen ${J(seen)} demo ${String(app.demoLog?.() ?? "").slice(-600)}`);
      });
      await app.until(settled, 60_000);
      await wait(300);
    }
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${view.name}-${view.width}x${view.height}-${theme}`;
      const scene = async (screen, fn) => {
        try {
          await fn();
        } catch (e) {
          missed.push(`${tag} ${screen}: ${String(e?.message ?? e).slice(0, 300)}`);
        } finally {
          await rest(app, view).catch(() => {});
        }
      };
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!document.querySelector('.bd .app')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      const said = await app.run(`({ lift: matchMedia(${J(LIFT_MEDIA)}).matches, pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine', hover: matchMedia('(hover: hover)').matches ? 'hover' : 'none', anyHover: matchMedia('(any-hover: hover)').matches ? 'hover' : 'none', anyPointer: matchMedia('(any-pointer: fine)').matches ? 'fine' : 'coarse', phone: !!document.querySelector('.bd .app.phn') || document.documentElement.dataset.uAt === 'phone' })`);
      notes.push({ shot: tag, media: said });
      if (said.lift !== view.lift) faults.push(`${tag}: the lift's media ${said.lift ? "matches" : "does not match"} (${J(said)})`);
      if (view.kind === "trackpad" && !(said.pointer === "coarse" && said.hover === "none" && said.anyHover === "hover" && said.anyPointer === "fine")) faults.push(`${tag}: not an iPad with a trackpad: ${J(said)}`);
      if (view.width === 390 && !said.phone) faults.push(`${tag}: not the phone's frame: ${J(said)}`);

      await scene("thread", async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${T} } })`);
        await app.until(`!!document.querySelector('.th .cbhd .u-ib.u-copy') && !!document.querySelector('.th [data-markdown="code-header"] button.u-copy')`, 20_000);
        await wait(500);
        await spared(app, view, tag, "thread-code-wrap", `.th [data-markdown="code-header"] button.u-wrap`, 32);
        await spared(app, view, tag, "thread-code-copy", `.th [data-markdown="code-header"] button.u-copy`, 32);
        await spared(app, view, tag, "play-wrap", `.th .cbhd .u-ib.u-wrap`, 32);
        await spared(app, view, tag, "play-copy", `.th .cbhd .u-ib.u-copy`, 32);
        await control(app, view, tag, "thread");
        // The whole screen, Play's Copy under the pointer.
        await hover(app, view, `.th .cbhd .u-ib.u-copy`);
        await save(`${tag}-thread`, await grab(app, null));
      });
      await scene("wiki", async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "wiki", slug: ${J(WIKI_SLUG)} } })`);
        await app.until(`!!document.querySelector('.wk-md [data-markdown="code-header"] button.u-copy')`, 20_000);
        await wait(500);
        await spared(app, view, tag, "wiki-code-wrap", `.wk-md [data-markdown="code-header"] button.u-wrap`, 32);
        await spared(app, view, tag, "wiki-code-copy", `.wk-md [data-markdown="code-header"] button.u-copy`, 32);
        await control(app, view, tag, "wiki");
        await hover(app, view, `.wk-md [data-markdown="code-header"] button.u-copy`);
        await save(`${tag}-wiki`, await grab(app, null));
      });
      await scene("settings", async () => {
        let route = null;
        for (const r of ["#/settings/general/snooze/hour", "#/settings/general", "#/settings/voice"]) {
          await app.run(`(location.hash = ${J(r)}, true)`);
          const ok = await app.until(`[...document.querySelectorAll('.us-step > .u-ib')].some((b) => !b.disabled && b.getBoundingClientRect().width > 0)`, 8_000).then(() => true, () => false);
          if (ok) {
            route = r;
            break;
          }
        }
        if (!route) throw new Error("no Settings screen with a count's − or + enabled");
        await wait(500);
        await app.run(`(() => { document.querySelectorAll('[data-phs]').forEach((e) => e.removeAttribute('data-phs')); const b = [...document.querySelectorAll('.us-step > .u-ib')].filter((b) => !b.disabled && b.getBoundingClientRect().width > 0); b[b.length > 1 ? 1 : 0].setAttribute('data-phs', ''); return true; })()`);
        notes.push({ shot: tag, what: "settings-route", route });
        await spared(app, view, tag, "settings-step", `.us-step > .u-ib[data-phs]`, 36);
        await control(app, view, tag, "settings");
        await hover(app, view, `.us-step > .u-ib[data-phs]`);
        await save(`${tag}-settings`, await grab(app, null));
      });
      if (!controlled.has(tag)) missed.push(`${tag}: no control measured on any screen (the lift's sheet not proved on)`);
    }
  } catch (e) {
    missed.push(`${view.name}: ${String(e?.message ?? e).slice(0, 1600)}`);
  } finally {
    await app.close().catch(() => {});
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, absent, faults, notes }, null, 1));
for (const n of notes) {
  if (n.media) console.log(`media ${n.shot} ${J(n.media)}`);
  else if (n.route) console.log(`settings ${n.shot} ${n.route}`);
  else console.log(`${n.what} ${n.shot} shadow=${n.boxShadow} translate=${n.translate} box=${n.box?.w}x${n.box?.h} paint=${n.paint?.w}x${n.paint?.h} ${n.clip}${n.before ? ` before=${n.before.boxShadow} after=${n.after.boxShadow} ring=${n.ringPixels}px` : ""}${n.control ? ` control=${J(n.control.cls)}` : ""}`);
}
const measured = notes.filter((n) => n.sel).length;
console.log(`taken ${taken.length}; measured ${measured}; controlled ${controlled.size}; missed ${missed.length}; absent ${absent.length}; faults ${faults.length}`);
for (const m of absent) console.log(`absent: ${m}`);
for (const m of missed) console.log(`missed: ${m}`);
for (const f of faults) console.log(`fault: ${f}`);
process.exit(faults.length || missed.length || !taken.length || !measured ? 1 : 0);
