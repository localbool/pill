// Pictures and measures of the Views kit's segmented control (`.u-seg`, sidebar-pages/kit.css) drawn in a real View
// in the app, for the UI quality gate's look by eye (engineering/ui-quality-gate) and the item's own check
// (itm_01MACTN3ERJWAY4KTTMH33Q3MY): on the phone's frame and under a finger every choice's own box is at least 44px high
// (WCAG 2.5.5; it was 40) on a 48px track; to a mouse on the desk frame it keeps its 28px choice on a 32px track; track
// and choice are pills; the choice made shows however the View says it (pressed, selected, checked). Beside it, the app's
// own control whose 44px override went (itm_01MACTN42NTTRGRVYGWB2PDJ0K), measured on the same devices: the Agents
// filters. Then a proposed project's editor (its icon, its name and its team: itm_01MAGFFQ19JXF6J2XKVY7F4998) on an ask's
// page and on its card in a thread. On both, drawn flat (itm_01MAFH2S4GVYV51E9NWX8PFDWT): the model's chip ("Default model"), its name field and the
// icon tile show by a tone step off the surface under them that the eye can see (STEP), lifted off a panel in Light as in
// Dark, and no line goes round any of them; one line is a pill, several a panel's corners. The editors that share those
// parts are drawn too: a role's on its ask's page, a model ask's on its card, and words that start filled (several
// lines, and one) on their asks' pages. A chip keeps room for a harness's mark only where it draws one;
// a model ask's says its model where the button under it says Choose, and a comment opened on that card is one line while
// it is empty (itm_01MAGEW14AZVZ9YQVBR7EQX9KC). At the desktop
// (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), in Dark and Light; the setup editor
// once more in a window as narrow as the phone, under a mouse. Last, the yes: pressed on the card, it lands in the
// project's Project setup discussion, and the answered ask says Open Project setup. Every measure
// is said (`facts.json`); one that misses is said again at the end and the run exits 1. Not a test of the suite.
//
// itm_01MAFH2YCCRBNDA284FCWW9TKR adds: a radio written as a `<span role="radio">` is a whole pill choice, 44px under a
// finger; the choice made is cut from its track in the tone under it, the app's own `.u-seg` tones read from the app's
// document in the same run (on its ground and on a panel), and a choice not made in the same quieter ink; a list's
// row that takes a tone is a pill (12px with two lines), a plain one has no radius, and the list's hairline is inset and
// stands aside for a row's tone. On a second View, seeded after the pictures: a control on a board's column and on its
// card, a plain row's own line, and rows pointed at and chosen. Last, a View of the realistic seed, "Release board".
//
//   CHROME=… node test/sidebar-pages-kit-seg-shots.mjs <folder> [--devices desktop,tablet,phone,narrow] [--only setup,card]
//
// `--devices`: those alone, so each can run beside the others, into a folder of its own (each has its own app and hub).
// `--only`: the pictures whose names start so (view, agents, surfaces, release-board, setup, card,
// role, model, text, line, landed, answered).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { VIEWS, viewPage } from "../demo/realistic.mjs";

import { askOf, madeId, seedAsks } from "./asks-interactive-world.mjs";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1].split(",").filter(Boolean) : null);
const [ONLY_DEVICES, ONLY] = [flag("devices"), flag("only")];
const out = resolve(argv[0] && !argv[0].startsWith("--") ? argv[0] : "sidebar-pages-kit-seg-shots");
/** Whether a picture is asked for: every one, unless `--only` names some. The yes is pressed for its answered ask too. */
const asked = (name) => !ONLY || ONLY.some((o) => name.startsWith(o) || (o === "answered" && name.startsWith("landed")));
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const DEVICES = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const SLUG = "triage-filters";
/** A View on the kit alone: a row of pressed-state choices, a tab list and a radio group, as an agent writes them. */
const HTML = `<main class="u-page"><section class="u-sec"><h2 class="u-h2">Open issues</h2>
<div class="u-seg" aria-label="Show" data-seg="pressed"><button type="button" aria-pressed="true">Open</button><button type="button" aria-pressed="false">Waiting</button><button type="button" aria-pressed="false">Closed</button></div>
<div class="u-seg" role="tablist" aria-label="Group by" data-seg="tabs"><span role="tab" tabindex="0" aria-selected="true">Owner</span><span role="tab" tabindex="-1" aria-selected="false">Priority</span><span role="tab" tabindex="-1" aria-selected="false">Age</span></div>
<div class="u-seg" role="radiogroup" aria-label="Density" data-seg="radios"><button type="button" role="radio" aria-checked="true">Compact</button><button type="button" role="radio" aria-checked="false">Roomy</button></div>
<div class="u-seg" role="radiogroup" aria-label="Sort" data-seg="span-radios"><span role="radio" tabindex="0" aria-checked="true">Newest</span><span role="radio" tabindex="-1" aria-checked="false">Oldest</span><span role="radio" tabindex="-1" aria-checked="false">Priority</span></div>
<div class="u-panel" data-panel><div class="u-seg" role="radiogroup" aria-label="Range" data-seg="in-panel"><button type="button" role="radio" aria-checked="true">7 days</button><button type="button" role="radio" aria-checked="false">30 days</button><button type="button" role="radio" aria-checked="false">All</button></div></div>
<div class="u-list" data-list><div class="u-row"><span class="u-grow">Crash on start</span><span class="u-num">P1</span></div><button type="button" class="u-row" data-row="on" data-on="true"><span class="u-grow">Slow sync</span><span class="u-num">P2</span></button><button type="button" class="u-row"><span class="u-grow">Typo on Home</span><span class="u-num">P3</span></button><div class="u-row" data-row="two"><span class="u-two"><span>Login loops on Safari</span><span class="u-sub">Opened by Sam · 2 days</span></span><span class="u-num">P2</span></div></div>
</section></main><style>.u-sec{display:grid;gap:12px;justify-items:start}.u-list,.u-panel{width:100%}</style><script>pill.ready();</script>`;
const SEGS = 5;

/**
 * What a View puts a control or a row on, beside the page and a panel: a board's column and its card (each with a choice),
 * a plain row that draws its own line, and rows chosen and not. Seeded after the pictures, so their sidebar is the same.
 */
const BOARD = "triage-board";
const choice = (name, at) => `<div class="u-seg" role="radiogroup" aria-label="${name}" data-on-surface="${at}"><button type="button" role="radio" aria-checked="true">Mine</button><button type="button" role="radio" aria-checked="false">All</button></div>`;
const BOARD_HTML = `<main class="u-page"><div class="u-kanban"><section class="u-kcol" data-active="true" data-col="open">${choice("Column", "kcol")}<article class="u-kcard">${choice("Card", "kcard")}</article></section></div>
<div data-plain><div class="u-row own" data-row="plain"><span class="u-main">Own line</span><span class="u-num">1</span></div></div>
<div class="u-list"><button type="button" class="u-row" data-row="rest"><span class="u-main">Not chosen</span></button><button type="button" class="u-row" data-row="chosen" data-on="true"><span class="u-main">Chosen</span></button><button type="button" class="u-row" data-row="tall"><span class="u-two"><span>Two lines</span><span class="u-sub">Said under it</span></span></button></div>
</main><style>.own{border-bottom:1px solid var(--u-rule)}</style><script>pill.ready();</script>`;

const facts = [];
const misses = [];
const shots = [];
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
}
async function attempt(name, fn, always = false) {
  if (!always && !asked(name)) return;
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}
async function shoot(app, name) {
  await wait(450);
  // Every Pill Pal in view drawn (its picture made in WebGL), never the capsule it stands in with while it loads.
  const drawn = await app.run(`new Promise((res) => {
    const end = Date.now() + 10000;
    const tick = () => {
      const pals = [...document.querySelectorAll('.aki-pal')].filter((p) => { const r = p.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; });
      const ok = pals.every((p) => [...p.querySelectorAll('img.ab-pal.on')].some((i) => i.complete && i.naturalWidth > 0));
      if (ok || Date.now() > end) return res(ok);
      setTimeout(tick, 100);
    };
    tick();
  })`);
  hold(name, "every Pill Pal in view is drawn", drawn, drawn);
  await app.shot(join(out, `${name}.png`));
  shots.push(`${name}.png`);
  console.log(`shot ${name}.png`);
}

/** Inside the View's own frame (a process of its own): its frame, pointer, --u-tap and every choice's box. */
const IN_FRAME = `(() => {
  const t = (n) => Math.round(n * 10) / 10;
  const root = document.documentElement;
  const under = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; } return getComputedStyle(document.documentElement).backgroundColor; };
  const segs = [...document.querySelectorAll('.u-seg')].map((s) => ({
    seg: s.dataset.seg,
    track: t(s.getBoundingClientRect().height),
    radius: getComputedStyle(s).borderTopLeftRadius,
    ground: getComputedStyle(s).backgroundColor,
    under: under(s),
    items: [...s.querySelectorAll(':scope > button, :scope > [role=tab], :scope > [role=radio]')].map((b) => { const c = getComputedStyle(b); return { name: b.textContent.trim(), h: t(b.getBoundingClientRect().height), w: t(b.getBoundingClientRect().width), radius: c.borderTopLeftRadius, pad: c.paddingLeft, bg: c.backgroundColor, ink: c.color, shadow: c.boxShadow, border: c.borderTopWidth }; }),
  }));
  const list = document.querySelector('[data-list]');
  const rows = [...list.children].map((r) => { const c = getComputedStyle(r); const h = getComputedStyle(r, '::before'); return { row: r.dataset.row ?? r.tagName.toLowerCase(), h: t(r.getBoundingClientRect().height), radius: c.borderTopLeftRadius, bg: c.backgroundColor, borderTop: c.borderTopWidth, hair: h.content === 'none' ? null : { bg: h.backgroundColor, h: h.height, left: h.left, right: h.right } }; });
  return { frame: root.dataset.frame ?? null, pointer: root.dataset.pointer ?? null, mode: root.dataset.mode ?? null, tap: getComputedStyle(root).getPropertyValue('--u-tap').trim(), text2: getComputedStyle(root).getPropertyValue('--u-text-2').trim(), panel: getComputedStyle(document.querySelector('[data-panel]')).borderTopLeftRadius, segs, rows, sideways: root.scrollWidth - root.clientWidth };
})()`;

/**
 * The app's own `.u-seg` (design/unified.css) in the app's document, on its ground and on a panel (`.u-on-panel`): the
 * track, the choice made and one not made, as a screen built on the kit draws them. A probe, set and taken away.
 */
const APP_SEG = `(() => {
  const host = document.querySelector('.pd') ?? document.body;
  const make = (panel) => {
    const wrap = document.createElement('div');
    if (panel) { wrap.className = 'u-on-panel'; wrap.style.background = 'var(--u-panel)'; }
    wrap.style.cssText += ';position:fixed;left:-9999px;top:0';
    wrap.innerHTML = '<div class="u-seg" role="radiogroup"><button type="button" role="radio" aria-checked="true">A</button><button type="button" role="radio" aria-checked="false">B</button></div>';
    host.appendChild(wrap);
    const seg = wrap.firstElementChild;
    const [on, off] = seg.children;
    const v = { track: getComputedStyle(seg).backgroundColor, made: getComputedStyle(on).backgroundColor, ink: getComputedStyle(off).color, madeInk: getComputedStyle(on).color, surf: panel ? getComputedStyle(wrap).backgroundColor : null };
    wrap.remove();
    return v;
  };
  return { ground: make(false), panel: make(true) };
})()`;

/** The board View's two controls, each on its surface, and its rows: shape, line, tone, and where to point at them. */
const SURFACES = `(() => {
  const root = document.documentElement;
  const segs = [...document.querySelectorAll('[data-on-surface]')].map((s) => ({ on: s.dataset.onSurface, under: getComputedStyle(s.parentElement).backgroundColor, track: getComputedStyle(s).backgroundColor, made: getComputedStyle(s.firstElementChild).backgroundColor }));
  const rows = Object.fromEntries([...document.querySelectorAll('[data-row]')].map((r) => { const c = getComputedStyle(r); const b = r.getBoundingClientRect(); return [r.dataset.row, { radius: c.borderBottomLeftRadius, line: c.borderBottomWidth, bg: c.backgroundColor, hover: r.matches(':hover'), x: b.left + b.width / 2, y: b.top + b.height / 2 }]; }));
  return { pointer: root.dataset.pointer ?? null, segs, rows };
})()`;
/** A seeded View's rows: shape, line, and how far the number ends from the row's end. */
const SEEDED = `(() => ({ pointer: document.documentElement.dataset.pointer ?? null, rows: [...document.querySelectorAll('.u-row')].map((r) => { const c = getComputedStyle(r); return { radius: c.borderBottomLeftRadius, line: c.borderBottomWidth, gap: Math.round((r.getBoundingClientRect().right - r.lastElementChild.getBoundingClientRect().right) * 10) / 10, past: Math.round((r.lastElementChild.getBoundingClientRect().right - r.parentElement.getBoundingClientRect().right) * 10) / 10 }; }) }))()`;

async function inView(app, expression, drawn = (v) => v.segs?.length === SEGS && v.pointer) {
  let target;
  for (let tries = 0; tries < 200 && !target; tries++) {
    const { targetInfos } = await app.cdp("Target.getTargets", {});
    target = targetInfos.find((x) => x.type === "iframe" && x.url.includes("/sandbox/frame"));
    if (!target) await wait(50);
  }
  if (!target) throw new Error("no View frame of its own");
  const { sessionId } = await app.cdp("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  try {
    for (let tries = 0; tries < 100; tries++) {
      const r = await app.cdp("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
      const v = r.result?.value;
      if (v && drawn(v)) return v;
      await wait(100);
    }
    throw new Error("the View drew no choices");
  } finally {
    await app.cdp("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}

/**
 * The editors' flat parts in `scope`: the model's chips, the fields and the icon tile, each with the surface under it and
 * whatever would draw a line round it (a clear border is a finger's room, no line).
 */
const FLAT = (scope) => `(() => {
  const under = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; } return null; };
  const of = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => {
    const c = getComputedStyle(e);
    const lines = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => parseFloat(c['border' + s + 'Width']) > 0 && !/^(?:transparent|rgba\\(.+, 0\\))$/.test(c['border' + s + 'Color']));
    const h = e.getBoundingClientRect().height;
    return { name: e.getAttribute('aria-label') || e.id || e.className, many: e.tagName === 'TEXTAREA', bg: c.backgroundColor, under: under(e), lines, shadow: c.boxShadow, outline: c.outlineStyle, radius: c.borderTopLeftRadius, h, paint: h - parseFloat(c.borderTopWidth) - parseFloat(c.borderBottomWidth) };
  });
  return { chips: of(${J(`${scope} :is(.aki-f-model, .aki-model-c) > .u-mp-chip`)}), fields: of(${J(`${scope} :is(.aki-ps, .aki-ed-box, .aki-prop) .aki-in`)}), icons: of(${J(`${scope} .aki-ps .aki-icon`)}) };
})()`;

/** The model chips in `scope`: the mark each draws, any box kept for one it does not, and the room before what it says. */
const LEADS = (scope) => `[...document.querySelectorAll(${J(`${scope} :is(.aki-f-model, .aki-model-c) > .u-mp-chip`)})].filter((e) => e.getClientRects().length).map((e) => {
  const t = (n) => Math.round(n * 10) / 10;
  const c = getComputedStyle(e), mark = e.querySelector('.u-mp-mk');
  const drawn = !!mark?.querySelector('svg, img') && mark.getBoundingClientRect().width > 0;
  return { says: e.textContent.trim(), mark: drawn, empty: !!mark && !drawn, lead: t((mark ?? e.querySelector('.u-mp-chip-n')).getBoundingClientRect().left - e.getBoundingClientRect().left - parseFloat(c.borderLeftWidth)), pad: t(parseFloat(c.paddingInlineStart)) };
})`;

/** Where the setup editor's parts stand to each other in `scope`: the icon and the name, the two columns, and any line. */
const STANDS = (scope) => `(() => {
  const t = (n) => Math.round(n * 10) / 10;
  const q = (s) => document.querySelector(${J(scope)} + ' ' + s);
  const box = (e) => e.getBoundingClientRect();
  const icon = q('.aki-ps-h > .aki-icon'), name = q('.aki-ps-h input.aki-in'), ps = q('.aki-ps');
  const lined = [ps, ...ps.querySelectorAll('*')].filter((e) => !e.closest('.nst, .u-mp-chip, svg')).filter((e) => { const c = getComputedStyle(e); return c.boxShadow !== 'none' || ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(c['border' + s + 'Width']) > 0 && !/^(?:transparent|rgba\\(.+, 0\\))$/.test(c['border' + s + 'Color'])); }).map((e) => e.className || e.tagName);
  return {
    icon: [t(box(icon).top), t(box(icon).height)], name: [t(box(name).top), t(box(name).height)],
    edges: [t(box(name).left), t(box(q('.aki-role-n')).left)],
    pals: [...ps.querySelectorAll('.aki-role')].map((r) => [t(box(r.querySelector('.aki-pal')).top - box(r.querySelector('.aki-role-n')).top), t(box(r.querySelector('.aki-pal')).bottom - box(r.querySelector('.aki-role-h')).bottom)]),
    heads: [...ps.querySelectorAll('.aki-h')].map((h) => h.textContent.trim()), fields: ps.querySelectorAll('.aki-in').length, lined, over: ps.scrollWidth - ps.clientWidth,
  };
})()`;

/**
 * Brings `sel` to the middle of the screen with the wheel, as a person does: a thread opens at its end and holds it, so
 * a scroll set by script is undone there.
 */
async function bring(app, sel, width, height) {
  const middle = `(() => { const r = document.querySelector(${J(sel)}).getBoundingClientRect(); return r.top + r.height / 2; })()`;
  for (let tries = 0; tries < 20; tries++) {
    const off = (await app.run(middle)) - height / 2;
    if (Math.abs(off) < height / 8) break;
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: Math.round(width * 0.66), y: Math.round(height / 2), deltaX: 0, deltaY: Math.round(off) });
    await wait(400);
  }
  await wait(600);
}

const big = (r) => parseFloat(r) >= 999 || /^(9{3,}|[1-9]\d{3,})px$/.test(r);

/** A pill by what it paints: its corners at least half its painted height, however its radius says so (`18px 22px`). */
const pill = (p) => big(p.radius) || parseFloat(p.radius) >= p.paint / 2;
/** The least contrast a flat part keeps off its surface: Dark's own step on the ground is 1.11, a fade under it a miss. */
const STEP = 1.1;
const light = (c) => {
  const [r, g, b] = (c?.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const clear = (c) => !c || /^(?:transparent|rgba\(.+, 0\))$/.test(c);
/** How far `a` stands off `b`, as a contrast ratio to two places; 0 where either is not there. */
const off = (a, b) => (clear(a) || clear(b) ? 0 : Math.round(((Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)) * 100) / 100);

/** The flat parts of an editor held to the rule, at least so many `chips` and `fields`; `panel`: it sits on one. */
function holdFlat(at, flat, { chips, fields, panel }) {
  const parts = [...flat.chips, ...flat.fields, ...flat.icons];
  hold(at, "the model's chips and the fields are drawn", flat.chips.length >= chips && flat.fields.length >= fields, [flat.chips.length, flat.fields.length]);
  hold(at, `every chip, field and icon stands off its surface by its tone (${STEP} or more)`, parts.length > 0 && parts.every((p) => off(p.bg, p.under) >= STEP), [...new Set(parts.map((p) => `${p.bg} on ${p.under}: ${off(p.bg, p.under)}`))]);
  if (panel) hold(at, "every one is lifted off the panel, never sunk into it", parts.every((p) => light(p.bg) > light(p.under)), [...new Set(parts.map((p) => `${p.bg} on ${p.under}`))]);
  hold(at, "each model chip is a pill", flat.chips.every(pill), flat.chips.map((c) => [c.radius, c.paint]));
  hold(at, "a field of one line is a pill, one of several in soft panel corners", flat.fields.every((f) => (f.many ? f.radius === "12px" : pill(f))), [...new Set(flat.fields.map((f) => `${f.many ? "several" : "one"}: ${f.radius}`))]);
  hold(at, "no line round a chip, a field or the icon tile", parts.every((p) => !p.lines.length && p.shadow === "none" && p.outline === "none"), [...new Set(parts.map((p) => `${p.lines.join("+") || "no line"} ${p.shadow} ${p.outline}`))]);
}

/** Each chip starts on its own padding, with a mark (`marked`) or its model's name, never a box kept for no mark. */
function holdLeads(at, leads, marked) {
  hold(at, marked ? "each model chip draws its harness's mark" : "a model with no harness has no mark, nor an empty box for one", leads.length > 0 && leads.every((l) => l.mark === marked && !l.empty), leads);
  hold(at, "each chip's own padding is all there is before what it draws first", leads.length > 0 && leads.every((l) => Math.abs(l.lead - l.pad) <= 0.5), leads.map((l) => [l.lead, l.pad]));
}

for (const [device, width, height, finger] of DEVICES.filter(([d]) => !ONLY_DEVICES || ONLY_DEVICES.includes(d))) {
  const app = await openApp({ width, height, hover: !finger, webgl: true });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    try {
      if (!rows(app.hub, "sidebar_page").some((r) => r.slug === SLUG && !r.project)) cmd(app.hub, "sidebar_page.upsert", { home: true, slug: SLUG, title: "Triage", icon: "check-square", html: HTML });
    } catch (e) {
      console.log(`seed: ${String(e.message).slice(0, 300)}`);
    }
    const project = rows(app.hub, "project")[0]?.id ?? null;
    for (const mode of ["ink", "paper"]) {
      const tag = (s) => `${s}-${device}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
      await wait(600);

      await attempt(tag("view"), async () => {
        const at = tag("view");
        await app.run(`(__pill.go({ project: null, screen: { kind: "view", slug: ${J(SLUG)} } }), true)`);
        await app.until(`(() => { const e = document.querySelector('.vw-screen iframe'); return !!e && e.getBoundingClientRect().height > 0; })()`, 30_000);
        await wait(800);
        const v = await inView(app, IN_FRAME);
        const wantFrame = width <= 600 ? "phone" : "desk";
        hold(at, "the View's frame, pointer and --u-tap", v.frame === wantFrame && v.pointer === (finger ? "coarse" : "fine") && v.tap === (finger || wantFrame === "phone" ? "44px" : "32px"), { frame: v.frame, pointer: v.pointer, tap: v.tap });
        const big44 = finger || wantFrame === "phone";
        for (const s of v.segs) {
          const hs = s.items.map((i) => i.h);
          if (big44) {
            hold(at, `${s.seg}: every choice at least 44px high`, hs.length > 1 && hs.every((h) => h >= 44), hs);
            hold(at, `${s.seg}: the track holds its choices (48px)`, s.track >= 48 && s.track <= 48.5, s.track);
          } else {
            hold(at, `${s.seg}: every choice 28px to a mouse (unchanged)`, hs.length > 1 && hs.every((h) => h === 28), hs);
            hold(at, `${s.seg}: the track 32px to a mouse (unchanged)`, s.track === 32, s.track);
          }
          hold(at, `${s.seg}: track and choices are pills`, big(s.radius) && s.items.every((i) => big(i.radius)), [s.radius, ...s.items.map((i) => i.radius)]);
          hold(at, `${s.seg}: every choice padded 12px, no ring, no border`, s.items.every((i) => i.pad === "12px" && i.shadow === "none" && i.border === "0px"), s.items.map((i) => [i.pad, i.shadow, i.border]));
          // The first is the one made: a tone of its own, off the track and the others, and the first ink.
          const [made, ...rest] = s.items;
          hold(at, `${s.seg}: the choice made shows`, made.bg !== s.ground && rest.every((i) => i.bg !== made.bg && i.ink !== made.ink), { track: s.ground, made: made.bg, rest: rest.map((i) => i.bg) });
          // The track stands off what it sits on; the choice made is cut back to it, as the app's.
          hold(at, `${s.seg}: the track shows on its surface, the choice made is the surface's tone`, s.ground !== s.under && made.bg === s.under, { under: s.under, track: s.ground, made: made.bg });
          hold(at, `${s.seg}: a choice not made in the quieter ink`, rest.every((i) => i.ink === rest[0].ink) && rest[0].ink !== made.ink, { made: made.ink, rest: rest[0].ink, text2: v.text2 });
        }
        // The app's own .u-seg, in the app's document, the same mode: the View's on the page is the app's on its ground,
        // the View's in a panel the app's on a panel.
        const app2 = await app.run(APP_SEG);
        const page = v.segs.find((s) => s.seg === "radios");
        const inPanel = v.segs.find((s) => s.seg === "in-panel");
        const tones = (s) => ({ track: s.ground, made: s.items[0].bg, ink: s.items[1].ink, madeInk: s.items[0].ink });
        const same = (a, b) => a.track === b.track && a.made === b.made && a.ink === b.ink && a.madeInk === b.madeInk;
        hold(at, "on the page the View's tones are the app's own on its ground", same(tones(page), app2.ground), { view: tones(page), app: app2.ground });
        hold(at, "in a panel the View's tones are the app's own on a panel", same(tones(inPanel), app2.panel), { view: tones(inPanel), app: app2.panel });
        // Rows: pills, 12px with two lines; the list's hairline inset, none at a row's edge, standing aside for a tone.
        const [first, on, after, two] = v.rows;
        hold(at, "a row that takes a tone is a pill, a plain one has no radius", big(on.radius) && big(after.radius) && first.radius === "0px" && two.radius === "0px", v.rows.map((r) => [r.row, r.radius]));
        const tall = wantFrame === "phone" ? 52 : 48;
        hold(at, `a two-line row is ${tall}px high`, Math.abs(two.h - tall) <= 0.5, two.h);
        hold(at, "a panel is soft (12px)", v.panel === "12px", v.panel);
        // The row chosen is the tone of the app's own chosen row: the sidebar's, on this View (a phone has no sidebar).
        if (wantFrame === "desk") {
          const own = await app.run(`(() => { const e = [...document.querySelectorAll('[aria-current]')].find((x) => /^\\s*Triage\\s*$/.test(x.textContent) && x.getClientRects().length); for (let p = e; p; p = p.parentElement) { const c = getComputedStyle(p).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)') return c; } return null; })()`);
          hold(at, "the row chosen is the tone of the app's own chosen row", !!own && on.bg === own, { view: on.bg, app: own });
        }
        hold(at, "no row draws a border", v.rows.every((r) => r.borderTop === "0px"), v.rows.map((r) => r.borderTop));
        hold(at, "the hairline is inset 8px, to the words, 1px high, between rows only", first.hair === null && two.hair?.h === "1px" && two.hair.left === "8px" && two.hair.right === "8px" && two.hair.bg !== "rgba(0, 0, 0, 0)", v.rows.map((r) => r.hair));
        hold(at, "the hairline stands aside for a row's tone, above it and below it", on.hair?.bg === "rgba(0, 0, 0, 0)" && after.hair?.bg === "rgba(0, 0, 0, 0)" && on.bg !== "rgba(0, 0, 0, 0)", { on: on.hair?.bg, after: after.hair?.bg, fill: on.bg });
        hold(at, "no sideways overflow in the View", v.sideways <= 0, v.sideways);
        await shoot(app, at);
      });

      // The Agents filters, whose own 44px overrides went: the kit's choice is theirs.
      await attempt(tag("agents"), async () => {
        const at = tag("agents");
        if (!project) throw new Error("no project");
        await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "agent-discussions" } }), true)`);
        await app.until(`!!document.querySelector('.ags .ags-seg > button')`, 20_000);
        await wait(600);
        const hs = await app.run(`[...document.querySelectorAll('.ags .ags-seg > button')].filter((b) => b.getClientRects().length).map((b) => Math.round(b.getBoundingClientRect().height * 10) / 10)`);
        const phone = width <= 600;
        if (finger || phone) hold(at, "every filter at least 44px high", hs.length > 1 && hs.every((h) => h >= 44), hs);
        else hold(at, "every filter 28px to a mouse (unchanged)", hs.length > 1 && hs.every((h) => h === 28), hs);
        const inks = await app.run(`[...document.querySelectorAll('.ags .ags-seg > button')].filter((b) => b.getClientRects().length).map((b) => ({ on: b.getAttribute('aria-checked') === 'true', ink: getComputedStyle(b).color }))`);
        const quiet = mode === "ink" ? "rgb(159, 161, 151)" : "rgb(90, 92, 84)";
        hold(at, "the filter made in full ink, the others in the quieter", inks.some((i) => i.on) && inks.every((i) => (i.ink === quiet) === !i.on), inks);
        await shoot(app, at);
      });

      // Settings > Memory: two of the kit's own, with nothing of the screen's on them.
      await attempt(tag("memory"), async () => {
        const at = tag("memory");
        await app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "memory", path: ["search"] } }), true)`);
        await app.until(`document.querySelectorAll('.mmq .u-seg > button').length >= 4`, 20_000);
        await app.run(`(document.querySelector('.mmq .u-seg').scrollIntoView({ block: "center" }), true)`);
        await wait(600);
        const segs = await app.run(`[...document.querySelectorAll('.mmq .u-seg')].map((s) => [...s.querySelectorAll(':scope > button')].map((b) => ({ on: b.getAttribute('aria-checked') === 'true', h: Math.round(b.getBoundingClientRect().height * 10) / 10, ink: getComputedStyle(b).color })))`);
        const quiet = mode === "ink" ? "rgb(159, 161, 151)" : "rgb(90, 92, 84)";
        hold(at, "one made in each, in full ink, the others in the quieter", segs.every((s) => s.filter((i) => i.on).length === 1 && s.every((i) => (i.ink === quiet) === !i.on)), segs);
        hold(at, finger || width <= 600 ? "every choice at least 44px high" : "every choice 28px to a mouse", segs.flat().every((i) => (finger || width <= 600 ? i.h >= 44 : i.h === 28)), segs.flat().map((i) => i.h));
        await shoot(app, at);
      });
    }

    // The editor of a real ask for a whole new project: on the ask's own page (the ground) and on its card in the thread
    // that asked (a panel). Asked last, so the pictures above keep the demo's own Inbox and threads.
    let ask = null;
    let picked = null;
    let sealed = null;
    let shared = [];
    await attempt(`setup-${device}`, async () => {
      if (!project) throw new Error("no project");
      const seeded = seedAsks(app.hub, project);
      const row = ({ id }) => rows(app.hub, "ask").find((a) => a.id === id);
      ask = row(seeded.accounting);
      picked = row(seeded.engineering);
      // One asked from a sealed side: the project is open work all the same, and says so.
      const vault = madeId(cmd(app.hub, "project.create", { name: "Client books" }));
      const wall = madeId(cmd(app.hub, "compartment.create", { name: "Client A", sealed: true }));
      cmd(app.hub, "project.set_compartment", { project: vault, compartment: wall });
      const inside = madeId(cmd(app.hub, "thread.create", { project: vault, title: "Plan the handover" }));
      sealed = row(askOf(cmd(app.hub, "project.propose", { name: "Handover", context: "You asked for a project for the public handover notes. This makes it, with its team." }, inside)));
      // One line of words that starts filled, from a thread of its own: a line field, never three rows.
      const line = askOf(cmd(app.hub, "ask.raise", { title: "Name this week's release", context: "The name heads the release note. Change it as you like.", parts: [{ id: "name", kind: "text", question: "What should the release be called?", initial: "Faster sync, calmer cards" }] }, madeId(cmd(app.hub, "thread.create", { title: "Release name" }))));
      // The editors that share the setup editor's parts: [what, its ask, on its card (else its page), what is drawn once
      // it is open, how many].
      shared = [
        ["role", row(seeded.bundle), false, '.aki-ed-box[data-kind="role"]', { chips: 1, fields: 2 }],
        ["model", row(seeded.model), true, ".aki-model .u-mp-chip", { chips: 1, fields: 0 }],
        ["text", row(seeded.text), false, "textarea.aki-prop-t", { chips: 0, fields: 1 }],
        ["line", row(line), false, "input.aki-prop-l", { chips: 0, fields: 1 }],
      ];
    }, true);
    const places = ask
      ? [
          ["setup", { project: ask.project ?? null, screen: { kind: "needs", ask: ask.id } }, `.main.akv[data-ask="${ask.id}"]`],
          ["card", { project: ask.project ?? null, screen: { kind: "thread", id: ask.thread } }, "article.ask"],
          // Its team's models picked, each with why; then one asked from a sealed side.
          // Opened from the Inbox's list on a wide window: the list stays, the ask beside it (`shell/inboxSplit.ts`).
          ...(width >= 1240 ? [["setup-split", { project: null, screen: { kind: "needs" } }, `.main.akv[data-ask="${picked.id}"]`]] : []),
          // As proposed, then renamed in it: Edited and Reset come, and nothing under them moves.
          ["setup-edited", { project: picked.project ?? null, screen: { kind: "needs", ask: picked.id } }, `.main.akv[data-ask="${picked.id}"]`],
          ["setup-picked", { project: picked.project ?? null, screen: { kind: "needs", ask: picked.id } }, `.main.akv[data-ask="${picked.id}"]`],
          ...(sealed ? [["setup-sealed", { project: sealed.project ?? null, screen: { kind: "needs", ask: sealed.id } }, `.main.akv[data-ask="${sealed.id}"]`]] : []),
        ]
      : [];
    for (const mode of ["ink", "paper"])
      for (const [place, to, scope] of places) {
        const at = `${place}-${device}-${mode === "ink" ? "dark" : "light"}`;
        await attempt(at, async () => {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
          await app.run(`(__pill.go(${J(to)}), true)`);
          if (place === "setup-split") {
            const row = `document.querySelector(${J(`.main.akn li[data-ask-id="${picked.id}"] > button.ar`)})`;
            await app.until(`document.querySelectorAll('.main.akn li[data-ask-id]').length > 0`, 20_000);
            await app.run(`(() => { for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.main .gp .sa')) b.click(); return true; })()`);
            await app.until(`!!${row}`, 20_000);
            await wait(1_000);
            await app.run(`(${row}.scrollIntoView({ block: "center" }), ${row}.click(), true)`);
            await app.until(`!!document.querySelector('.app.ib-on')`, 20_000);
          }
          await app.until(`!!document.querySelector(${J(`${scope} .aki-ps .aki-role`)})`, 30_000);
          await wait(600);

          // The editor drawn flat: the model's chip, the fields and the icon tile, each a step off the surface under it.
          const flat = await app.run(FLAT(scope));
          holdFlat(at, flat, { chips: 2, fields: 1, panel: !place.startsWith("setup") });
          hold(at, "the icon tile is drawn", flat.icons.length === 1, flat.icons.length);
          // The team whose models were picked names a harness for each; every other here is left on the default model.
          holdLeads(at, await app.run(LEADS(scope)), ["setup-split", "setup-edited", "setup-picked"].includes(place));
          const stands = await app.run(STANDS(scope));
          hold(at, "the icon and the name are one line: one top, one height", J(stands.icon) === J(stands.name), { icon: stands.icon, name: stands.name });
          hold(at, "the name and the team's names start on one edge", stands.edges[0] === stands.edges[1], stands.edges);
          hold(at, "each pal stands beside its name and help, as tall as the two", stands.pals.length === 2 && stands.pals.every(([top, foot]) => Math.abs(top) <= 1 && Math.abs(foot) <= 1), stands.pals);
          hold(at, "Project and Team, and no other section", J(stands.heads) === J(["Project", "Team"]) && stands.fields === 1, { heads: stands.heads, fields: stands.fields });
          hold(at, "no line anywhere in it, and nothing past its column", stands.lined.length === 0 && stands.over <= 0, { lined: stands.lined, over: stands.over });
          const beside = await app.run(`[...document.querySelectorAll(${J(`${scope} .aki-ctl`)})].map((c) => [c.querySelector('.u-mp-chip'), c.querySelector('.nst')].map((e) => { const s = getComputedStyle(e); return Math.round(e.getBoundingClientRect().height - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth)); }))`);
          hold(at, "the model's chip and the stepper beside it are painted one height", beside.length === 2 && beside.every(([a, b]) => a === b), beside);
          if (place === "setup-edited") {
            const tops = `[...document.querySelectorAll(${J(`${scope} .aki-ps :is(.aki-icon, input.aki-in, .aki-h, .aki-role)`)})].map((e) => Math.round((e.getBoundingClientRect().top - document.querySelector(${J(`${scope} .aki-ps`)}).getBoundingClientRect().top) * 10) / 10)`;
            const was = await app.run(tops);
            await app.run(`(() => { const f = document.querySelector(${J(`${scope} .aki-ps-h input`)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, 'Atlas Web Studio'); f.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
            await app.until(`!!document.querySelector(${J(`${scope} .aki-ps .aki-reset`)})`, 5_000);
            await wait(200);
            const now = await app.run(tops);
            hold(at, "Edited and Reset move nothing in it", was.length >= 6 && J(was) === J(now), { was, now });
            const reset = await app.run(`(() => { document.querySelector(${J(`${scope} .aki-ps`)}).scrollIntoView({ block: 'center' }); const n = document.querySelector(${J(`${scope} .aki-ps .aki-reset`)}).getBoundingClientRect(); return { h: n.height, top: !!document.elementFromPoint(n.left + n.width / 2, n.top + 1)?.closest('.aki-reset'), foot: !!document.elementFromPoint(n.left + n.width / 2, n.bottom - 1)?.closest('.aki-reset') }; })()`);
            hold(at, "Reset's whole target takes the press", reset.top && reset.foot && reset.h >= (finger ? 44 : 20), reset);
          }
          if (place === "setup-sealed") hold(at, "says it is open work", await app.run(`/An open project/.test(document.querySelector(${J(`${scope} .aki-note`)})?.textContent ?? "")`), true);
          await bring(app, `${scope} .aki-ps`, width, height);
          await shoot(app, at);
          if (place === "setup-edited") await app.run(`(document.querySelector(${J(`${scope} .aki-ps .aki-reset`)})?.click(), true)`);
        });
      }

    // The other surfaces, measured, and a View of the realistic seed (`demo/realistic.mjs`) pictured.
    await attempt(`surfaces-${device}`, async () => {
      cmd(app.hub, "sidebar_page.upsert", { home: true, slug: BOARD, title: "Triage board", icon: "kanban", html: BOARD_HTML });
      const [slug, title, icon, lines] = VIEWS.cobalt[0];
      if (project && !rows(app.hub, "sidebar_page").some((r) => r.slug === slug && r.project === project)) cmd(app.hub, "sidebar_page.upsert", { project, slug, title, icon, html: viewPage(title, lines) });
    });
    for (const mode of ["ink", "paper"]) {
      const light = mode === "ink" ? "dark" : "light";
      const open = async (to) => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
        await app.run(`(__pill.go(${J(to)}), true)`);
        await app.until(`(() => { const e = document.querySelector('.vw-screen iframe'); return !!e && e.getBoundingClientRect().height > 0; })()`, 30_000);
        await wait(800);
      };
      await attempt(`surfaces-${device}-${light}`, async () => {
        const at = `surfaces-${device}-${light}`;
        await open({ project: null, screen: { kind: "view", slug: BOARD } });
        const v = await inView(app, SURFACES, (x) => x.segs?.length === 2 && x.rows?.rest && x.pointer);
        for (const s of v.segs) hold(at, `on a ${s.on}: the track shows, the choice made is the surface's tone`, s.track !== s.under && s.made === s.under, s);
        hold(at, "a plain row with its own line has square corners", v.rows.plain.radius === "0px" && v.rows.plain.line === "1px", v.rows.plain);
        hold(at, "a row to press is a pill, 12px with two lines", big(v.rows.rest.radius) && big(v.rows.chosen.radius) && v.rows.tall.radius === "12px", [v.rows.rest.radius, v.rows.chosen.radius, v.rows.tall.radius]);
        // Under a mouse, in the View's own frame: a row pointed at is a part of the step, the row chosen keeps all of it.
        if (!finger) {
          const f = await app.run(`(() => { const r = document.querySelector('.vw-screen iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
          const over = async (row) => {
            await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(f.x + v.rows[row].x), y: Math.round(f.y + v.rows[row].y) });
            await wait(250);
            return inView(app, SURFACES, (x) => x.rows?.rest && x.pointer);
          };
          const rest = await over("rest");
          hold(at, "a row pointed at is a part of the step, not the whole", rest.rows.rest.hover && /^color\(srgb .* \/ 0\.6\)$/.test(rest.rows.rest.bg), rest.rows.rest);
          const chosen = await over("chosen");
          hold(at, "the row chosen keeps its tone under the pointer", chosen.rows.chosen.hover && chosen.rows.chosen.bg === v.rows.chosen.bg && v.rows.chosen.bg !== "rgba(0, 0, 0, 0)", { rest: v.rows.chosen.bg, under: chosen.rows.chosen.bg });
        }
        await shoot(app, at);
      });
      await attempt(`release-board-${device}-${light}`, async () => {
        const at = `release-board-${device}-${light}`;
        if (!project) throw new Error("no project");
        await open({ project, screen: { kind: "view", slug: VIEWS.cobalt[0][0] } });
        const v = await inView(app, SEEDED, (x) => x.rows?.length === VIEWS.cobalt[0][3].length && x.pointer);
        hold(at, "a seeded View's rows: no radius, no line of their own, the number at the list's own end, 8px inside the row", v.rows.every((r) => r.radius === "0px" && r.line === "0px" && Math.abs(r.gap - 8) <= 0.5 && Math.abs(r.past) <= 0.5), v.rows);
        await shoot(app, at);
      });
    }

    // A role's editor on its ask's page, opened with Edit; words that start filled on theirs; a model ask on its card.
    for (const mode of ["ink", "paper"])
      for (const [what, a, onCard, sel, least] of shared) {
        const scope = onCard ? `article.ask:has(${sel.split(" ")[0]})` : `.main.akv[data-ask="${a.id}"]`;
        const at = `${what}-${device}-${mode === "ink" ? "dark" : "light"}`;
        await attempt(at, async () => {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
          await app.run(`(__pill.go(${J({ project: a.project ?? null, screen: onCard ? { kind: "thread", id: a.thread } : { kind: "needs", ask: a.id } })}), true)`);
          await app.until(`!!document.querySelector(${J(onCard ? "article.ask" : scope)})`, 30_000);
          if (what === "role") {
            const edit = `document.querySelector(${J(`${scope} button.aki-edit[aria-label="Edit role"]`)})`;
            await app.until(`!!${edit} || !!document.querySelector(${J(`${scope} ${sel}`)})`, 30_000);
            await app.run(`(${edit}?.click(), true)`);
          }
          await app.until(`!!document.querySelector(${J(`${scope} ${sel}`)})`, 30_000);
          await wait(600);
          await bring(app, `${scope} ${sel}`, width, height);
          const flat = await app.run(FLAT(scope));
          holdFlat(at, flat, { ...least, panel: onCard });
          // To a mouse a field is 36 at the least, and the chip the kit's button (`--u-tap`, 32).
          const tall = [...flat.chips.map((p) => [p.h, finger ? 44 : 32]), ...flat.fields.map((p) => [p.h, finger ? 44 : 36])];
          hold(at, finger ? "at least 44px high" : "as tall as the kit's own to a mouse (a field 36, a chip 32)", tall.length > 0 && tall.every(([h, least]) => h >= least), tall);
          if (flat.chips.length) holdLeads(at, await app.run(LEADS(scope)), false);
          if (what === "model") {
            const says = await app.run(`['.aki-model .u-mp-chip-n', '.acts .btn.pri'].map((q) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(${J(scope)} + ' ' + q)); return Math.round(r.getBoundingClientRect().left * 10) / 10; })`);
            hold(at, "the chip's words start where its button's do", Math.abs(says[0] - says[1]) <= 0.5, says);
          }
          const edges = await app.run(`[...document.querySelectorAll(${J(`${scope} .rbk-kv > div > dd`)})].map((d) => Math.round(d.getBoundingClientRect().left * 10) / 10)`);
          if (what === "role") hold(at, "every list of facts keeps one value edge", edges.length > 4 && new Set(edges).size === 1, [...new Set(edges)]);
          await app.run(`(document.activeElement?.blur(), true)`);
          await shoot(app, at);
          if (what !== "model") return;
          // Add a comment, as a person presses it, then put away: an open one is kept, and would show in the other mode.
          const noted = `!!document.querySelector(${J(`${scope} .anote textarea`)})`;
          await app.run(`([...document.querySelectorAll(${J(`${scope} .acts :is(.btn, .lk)`)})].find((b) => b.textContent.trim() === 'Add a comment').click(), true)`);
          await app.until(noted, 10_000);
          await app.run(`(document.activeElement?.blur(), true)`);
          await wait(600);
          const note = await app.run(`(() => { const f = document.querySelector(${J(`${scope} .anote`)}), t = f.querySelector('textarea'); return { h: Math.round(f.getBoundingClientRect().height * 10) / 10, room: Math.round(t.getBoundingClientRect().width * 10) / 10, buttons: [...f.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }), empty: t.value === '', words: getComputedStyle(t).fontSize, asks: getComputedStyle(t, '::placeholder').fontSize }; })()`);
          hold(at, "an empty comment is one line", note.empty && note.h === (finger ? 44 : 40), note);
          if (width <= 600) hold(at, "each of the comment's buttons keeps a finger's target (44)", note.buttons.length > 1 && note.buttons.every(([w, h]) => w >= 44 && h >= 44), note.buttons);
          await shoot(app, at.replace("model", "model-comment"));
          await app.run(`(document.querySelector(${J(`${scope} .anote button[aria-label="Remove the comment"]`)}).click(), true)`);
          await app.until(`!${noted}`, 10_000);
        });
      }

    // The yes, pressed on the card: into the project's Project setup discussion; then its answered ask, with the way back.
    if (picked)
      await attempt(`landed-${device}`, async () => {
        await app.run(`(__pill.go(${J({ project: picked.project ?? null, screen: { kind: "thread", id: picked.thread } })}), true)`);
        const create = `[...document.querySelectorAll('article.ask .btn')].find((b) => b.textContent.trim() === 'Create project')`;
        await app.until(`!!${create}`, 30_000);
        await app.run(`(${create}.click(), true)`);
        const made = () => rows(app.hub, "project").find((p) => p.name === "Atlas Web");
        for (let i = 0; i < 100 && !made()?.setup_thread; i++) await wait(150);
        const p = made();
        await app.until(`location.hash === ${J(`#/p/${p?.id}/t/${p?.setup_thread}`)}`, 20_000);
        await app.until(`document.querySelector('.th h1')?.textContent.trim() === 'Project setup'`, 20_000);
        await wait(800);
        hold(`landed-${device}`, "the yes lands in the project's Project setup discussion", true, await app.run("location.hash"));
        await shoot(app, `landed-${device}-light`);
        // The other, whose setup context was handed over with it: its record's longest label.
        await app.run(`(__pill.go(${J({ project: ask.project ?? null, screen: { kind: "needs", ask: ask.id } })}), true)`);
        const yes = `[...document.querySelectorAll(${J(`.main.akv[data-ask="${ask.id}"] .akb .btn`)})].find((b) => b.textContent.trim() === 'Create project')`;
        await app.until(`!!${yes}`, 30_000);
        await app.run(`(${yes}.click(), true)`);
        const books = () => rows(app.hub, "project").find((x) => x.name === "Bookkeeping");
        for (let i = 0; i < 100 && !books()?.setup_thread; i++) await wait(150);
        const b = books();
        // Each answered ask on its page: a thread keeps an answered ask as a chip that opens it there.
        const answered = [
          ["answered", picked, p, `.main.akv[data-ask="${picked.id}"]`, { kind: "needs", ask: picked.id }],
          ["answered-context", ask, b, `.main.akv[data-ask="${ask.id}"]`, { kind: "needs", ask: ask.id }],
        ];
        for (const mode of ["ink", "paper"])
          for (const [what, a, to, scope, screen] of answered) {
            const at = `${what}-${device}-${mode === "ink" ? "dark" : "light"}`;
            await attempt(at, async () => {
              await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
              await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
              await app.run(`(__pill.go(${J({ project: a.project ?? null, screen })}), true)`);
              const link = `document.querySelector(${J(`${scope} .aki-go > a`)})`;
              await app.until(`!!${link}`, 30_000);
              await wait(600);
              const cta = await app.run(`(() => { const a = ${link}, c = getComputedStyle(a), r = a.getBoundingClientRect(); return { says: a.textContent.trim(), to: a.getAttribute('href'), h: r.height, radius: c.borderTopLeftRadius, line: c.textDecorationLine, ring: c.boxShadow, fill: c.backgroundColor, ink: c.color }; })()`);
              hold(at, "Open Project setup goes to its discussion", cta.says === "Open Project setup" && cta.to === `#/p/${to.id}/t/${to.setup_thread}`, cta);
              hold(at, "it is a flat pill, a finger's height under one", big(cta.radius) && cta.line === "none" && cta.ring === "none" && cta.h >= (finger ? 44 : 32), cta);
              hold(at, "its words read on its fill (4.5 or more)", off(cta.ink, cta.fill) >= 4.5, off(cta.ink, cta.fill));
              const gap = await app.run(`(() => { const d = [...document.querySelectorAll(${J(`${scope} .dec`)})].at(-1); return Math.round(${link}.getBoundingClientRect().top - d.getBoundingClientRect().bottom); })()`);
              hold(at, "it stands clear of the answer's line", gap >= 12, gap);
              const facts = await app.run(`[...document.querySelectorAll(${J(`${scope} .rbk-kv > div`)})].map((d) => { const r = document.createRange(); r.selectNodeContents(d.querySelector('dt')); const dt = r.getBoundingClientRect(), dd = d.querySelector('dd').getBoundingClientRect(); return [d.querySelector('dt').textContent, Math.round(dd.left - dt.right), Math.round(dd.left * 10) / 10, Math.round(dt.height)]; })`);
              hold(at, "no fact's label runs into its value, and each is one line", facts.length >= 3 && facts.every(([, off, , h]) => off >= 8 && h <= 24), facts);
              hold(at, "Project's facts and Team's keep one value edge", new Set(facts.map(([, , x]) => x)).size === 1, facts.map(([n, , x]) => [n, x]));
              if (width >= 1240) {
                const mid = await app.run(`[...document.querySelectorAll(${J(`${scope} .akv-m > :is(.akv-st, .ntc)`)}), document.querySelector(${J(`${scope} .akv-m > .akv-from a`)})].filter(Boolean).map((e) => { const r = e.getBoundingClientRect(); return Math.round((r.top + r.height / 2) * 10) / 10; })`);
                hold(at, "Answered, what it is about and where it came from stand on one line", mid.length === 3 && Math.max(...mid) - Math.min(...mid) <= 1, mid);
              }
              await app.run(`(${link}.scrollIntoView({ block: 'center' }), true)`);
              await shoot(app, at);
            });
          }
      });
  } finally {
    await app.close();
  }
}

// A window as narrow as the phone, under a mouse: the phone's frame at a mouse's sizes, where Take out is 44px high.
if (!ONLY_DEVICES || ONLY_DEVICES.includes("narrow")) await attempt("setup-narrow-mouse", async () => {
  const at = "setup-narrow-mouse-dark";
  const [width, height] = [390, 844];
  const app = await openApp({ width, height, hover: true, webgl: true });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
    const { id } = seedAsks(app.hub, rows(app.hub, "project")[0].id).accounting;
    const ask = rows(app.hub, "ask").find((a) => a.id === id);
    const scope = `.main.akv[data-ask="${id}"]`;
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=ink` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'ink' && !!document.querySelector('.col, .main')`, 30_000);
    await app.run(`(__pill.go(${J({ project: ask.project ?? null, screen: { kind: "needs", ask: id } })}), true)`);
    await app.until(`!!document.querySelector(${J(`${scope} .aki-ps .aki-role`)})`, 30_000);
    await wait(600);
    const frame = await app.run(`[document.documentElement.dataset.uAt, matchMedia('(pointer: fine)').matches]`);
    hold(at, "the phone's frame, a mouse", J(frame) === J(["phone", true]), frame);
    const stands = await app.run(STANDS(scope));
    hold(at, "the icon and the name are one line: one top, one height", J(stands.icon) === J(stands.name), { icon: stands.icon, name: stands.name });
    hold(at, "no line anywhere in it, and nothing past its column", stands.lined.length === 0 && stands.over <= 0, { lined: stands.lined, over: stands.over });
    await bring(app, `${scope} .aki-ps`, width, height);
    await shoot(app, at);
  } finally {
    await app.close();
  }
});

writeFileSync(join(out, "facts.json"), J({ facts, misses, shots }, null, 2));
console.log(`\nkit-seg views shots: ${shots.length} in ${out}; measures: ${facts.length}; misses: ${misses.length}`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
