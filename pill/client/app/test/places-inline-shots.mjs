// Pictures and measures of a machine's and a place's pages with their Work and Access set right on the page (no Edit
// or Who uses it sheet in their stead; waves/active #19047), for the UI Quality Gate's look by eye and its geometry
// floor: a machine's page (Work with its wait, Access), a place's page (Place, Machine, Work, Access), Except's list
// open from Access, and the question a change that would strand a pinned thread asks first; at the desktop (1440x900,
// a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), each in Ink (Dark) and Paper (Light): 24
// pictures; and, for the ledger-wide rules (#20397 R1 M2), Settings > General's ledger (6) and What's new's sheet in
// Dark (3): 33. Every measure is said (`facts.json` in the folder); one that misses its floor is said again at the end and
// the run exits 1. Not a test of the suite.
// CHROME=… node test/places-inline-shots.mjs <folder>   (SHOTS_FMT=webp for a small pack a job's output carries home)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
// png by default; SHOTS_FMT=webp for a small pack (a job's output carries it home).
const FMT = process.env.SHOTS_FMT === "webp" ? "webp" : "png";
// SHOTS_Q: the webp quality (80 when left out); lower keeps a pack within what a job's output holds.
const Q = Math.min(100, Math.max(1, Number(process.env.SHOTS_Q) || 80));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const facts = [];
const misses = [];
const shots = [];
/** One measure against its floor: kept, and said when it misses. */
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
}

async function shoot(app, name) {
  await wait(450);
  const { data } = await app.send("Page.captureScreenshot", { format: FMT, ...(FMT === "webp" ? { quality: Q } : {}), captureBeyondViewport: false });
  const bytes = Buffer.from(data, "base64");
  writeFileSync(join(out, `${name}.${FMT}`), bytes);
  shots.push({ name: `${name}.${FMT}`, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  console.log(`shot ${name}.${FMT} ${bytes.length} B sha256 ${shots.at(-1).sha256}`);
}

async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}

const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '')`;
const sec = (name) => `document.querySelector(${J(`.us-page section[data-sec-name="${name}"]`)})`;
const rowIn = (within, name) => `[...${within}.querySelectorAll('.us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === ${J(name)})`;
const SHEET = `document.querySelector('.u-sheet:not(.u-confirm)')`;
const CONFIRM = `document.querySelector('.u-sheet.u-confirm')`;
const button = (within, words) => `[...${within}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${J(words)})`;
const choose = (within, name, value) => `(() => { const s = ${rowIn(within, name)}.querySelector('select'); s.value = ${J(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;

async function openPlaces(app, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places"${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

/** Sideways: the document's overflow, and every shown element past the viewport not inside a scroller of its own. */
const SIDEWAYS = `(() => {
  const vw = document.documentElement.clientWidth;
  const doc = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
  const seen = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('.sr'); };
  const inScroller = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const ox = getComputedStyle(p).overflowX; if (ox !== 'visible' && ox !== 'clip' && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  const past = [];
  for (const e of document.querySelectorAll('.us-page *, .u-sheet *')) {
    if (!seen(e)) continue;
    const r = e.getBoundingClientRect();
    if ((r.right > vw + 0.5 || r.left < -0.5) && !inScroller(e)) past.push(String(e.className?.baseVal ?? e.className ?? e.tagName).slice(0, 40) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
  }
  return { doc, past: past.slice(0, 8) };
})()`;

/** Each control a JS array names: its box, and whether a 44px tap (1px inside, each way from its centre) lands on it. */
const taps = (list) => `(() => {
  const hits = (t, x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === t || t.contains(h)); };
  return ${list}.filter((t) => t && t.getClientRects().length).map((t) => {
    t.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = t.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const tap = hits(t, x - 21, y) && hits(t, x + 21, y) && hits(t, x, y - 21) && hits(t, x, y + 21);
    return { name: (t.getAttribute('aria-label') || t.closest('li')?.querySelector('.us-row-n')?.textContent || t.textContent).trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), tap };
  });
})()`;
/** The controls of a section: its choices' selects, its rows that open something, its steppers' buttons and fields. */
const controlsOf = (s) => `[...${s}.querySelectorAll('.us-pick select, .us-rows > li > button.us-row, .us-row-go, .us-step button, .us-step input, .nst-b, .nst input, [role=switch]')]`;

async function holdControls(app, at, name, finger) {
  const got = await app.run(taps(controlsOf(sec(name))));
  hold(at, `${name}: its controls`, got.length > 0, got.length);
  if (finger) hold(at, `${name}: every control takes a finger's 44px tap (or is 44 tall)`, got.every((c) => c.tap || c.h >= 44), got.filter((c) => !(c.tap || c.h >= 44)));
}

/**
 * Where each row of a page ends (#20397, L3): a choice's pill (its ⌄'s centre, and where its words end, 32 in from its
 * end), a row that opens something (its chevron's centre, its value's end) and a row with a help mark that ends in its
 * own button (the same). Each mark is read from what it draws (its `use`), so a glyph moved in its box counts.
 */
const ENDS = `(() => {
  const mid = (e) => { const r = e.getBoundingClientRect(); return Math.round((r.left + r.width / 2) * 10) / 10; };
  const right = (e) => (e ? Math.round(e.getBoundingClientRect().right * 10) / 10 : null);
  const ink = (ic) => ic?.querySelector('use') ?? ic;
  const out = { phone: document.documentElement.dataset.uAt === 'phone', pill: [], chev: [], go: [] };
  for (const li of document.querySelectorAll('.us-page .us-rows:not(.us-checks) > li')) {
    if (!li.getClientRects().length) continue;
    const n = li.querySelector('.us-row-n')?.textContent.trim();
    const sel = li.querySelector('.us-pick .sel');
    if (sel && getComputedStyle(sel).opacity !== '0') { out.pill.push({ n, mark: mid(ink(sel.querySelector(':scope > .ic'))), words: Math.round((sel.getBoundingClientRect().right - 32) * 10) / 10 }); continue; }
    const go = li.querySelector('.us-row-go');
    if (go) { out.go.push({ n, mark: mid(ink(go.querySelector('.ic'))), words: right(li.querySelector('.us-row-e > .us-row-v')) }); continue; }
    const c = [...li.querySelectorAll('.us-row > .us-row-e > .ic')].find((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none');
    if (c) out.chev.push({ n, mark: mid(ink(c)), words: right(li.querySelector('.us-row-e > .us-row-v')) });
  }
  return out;
})()`;

/** Every row's end mark and value land on the same column (within 1.5px): on the pill's where pills are drawn. */
async function holdEnds(app, at) {
  const e = await app.run(ENDS);
  const all = [...e.pill, ...e.chev, ...e.go];
  const marks = all.map((r) => r.mark);
  const words = all.map((r) => r.words).filter((w) => w !== null);
  const spread = (xs) => (xs.length ? Math.round((Math.max(...xs) - Math.min(...xs)) * 10) / 10 : 0);
  hold(at, "row ends: chevrons, help rows' chevrons and pills' ⌄ on one column (≤1.5px)", e.chev.length + e.go.length > 0 && spread(marks) <= 1.5, { spread: spread(marks), ...e });
  hold(at, "row ends: values and pills' words end on one column (≤1.5px)", spread(words) <= 1.5, { spread: spread(words), words: all.map((r) => [r.n, r.words]) });
}

/** At once's stepper drawn as the ledger's count (Wait's): the same pill, presses, glyphs, number box and type. */
const STEPS = `(() => {
  const a = ${sec("Work")}?.querySelector('.nst'), b = ${sec("Work")}?.querySelector('.us-step');
  if (!a || !b) return null;
  const f = (pill, btn, field) => {
    const r = pill.getBoundingClientRect(), ic = btn.querySelector('svg'), fs = getComputedStyle(field);
    return { h: Math.round(r.height), w: Math.round(r.width), right: Math.round(r.right), bg: getComputedStyle(pill).backgroundColor, radius: getComputedStyle(pill).borderTopLeftRadius, press: Math.round(btn.getBoundingClientRect().width), ink: getComputedStyle(btn).color, glyph: Math.round(ic.getBoundingClientRect().width), stroke: getComputedStyle(ic).strokeWidth, field: Math.round(field.getBoundingClientRect().width), font: fs.font, color: fs.color, align: fs.textAlign };
  };
  return { atOnce: f(a, a.querySelector('.nst-b'), a.querySelector('input')), wait: f(b, b.querySelector('.u-ib'), b.querySelector('input')) };
})()`;

async function holdNoSheets(app, at) {
  const acts = await app.run(`({ heads: [...document.querySelectorAll('.us-page .us-sec-h .us-sec-a')].map((b) => b.textContent.trim()), words: [...document.querySelectorAll('.us-page button')].map((b) => b.textContent.trim()).filter((t) => /^(Edit|Who uses it)$/.test(t)), forms: document.querySelectorAll('.us-page form.stf').length })`);
  hold(at, "no Edit or Who uses it, no section action on Work or Access, no form sheet", !acts.words.length && !acts.forms && !acts.heads.some((h) => /^(Edit|Who uses it)$/.test(h)), acts);
}

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    // The world: the demo's Studio server waits a while before going on (so Wait shows), a place added by address with
    // a thread pinned to it, and projects enough that Except's list is searched.
    const studio = rows(app.hub, "node").find((n) => n.name === "Studio server");
    const studioPlace = () => rows(app.hub, "place").find((p) => p.node === studio?.id);
    for (let i = 0; i < 50 && !studioPlace(); i++) await wait(100);
    if (studioPlace()) cmd(app.hub, "place.update", { place: studioPlace().id, when_full: { then: "queue_then_next", minutes: 15 }, keeps_idle: 20 * 60_000 });
    const spare = madeId(cmd(app.hub, "place.add", { provider: "ssh", name: "Spare box", kind: "node", where: "away", region: "fra1", at_once: 2, when_full: { then: "queue" } }));
    const errand = madeId(cmd(app.hub, "thread.create", { title: "Pinned errand" }));
    cmd(app.hub, "thread.pin_place", { thread: errand, place: spare });
    for (let i = 1; i <= 12; i++) cmd(app.hub, "project.create", { name: `Client ${String(i).padStart(2, "0")}` });
    for (const m of ["ink", "paper"]) {
      const tag = (s) => `${s}-${view}-${m === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${m}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m)} && !!document.querySelector('.col, .main')`, 30_000);
      await wait(400);
      hold(tag("view"), "pointer", (await app.run(`matchMedia('(pointer: coarse)').matches`)) === finger, finger);

      // 1. A machine's page: Work (At once, When full, its wait, Keep idle, Updates) and Access, set on the page.
      await attempt(tag("places-machine-page"), async () => {
        const at = tag("places-machine-page");
        await openPlaces(app, studio.id);
        await app.until(`${TITLE} === 'Studio server' && !!${sec("Work")}?.querySelector('.nst input') && !!${sec("Access")}?.querySelector('select')`, 15_000);
        const work = await app.run(`[...${sec("Work")}.querySelectorAll('.us-rows > li .us-row-n')].map((n) => n.textContent.trim())`);
        hold(at, "Work's rows, inline", J(work) === J(["At once", "When full", "Wait, minutes", "Idle timeout (min)"]), work);
        const access = await app.run(`[...${sec("Access")}.querySelectorAll('.us-rows > li .us-row-n')].map((n) => n.textContent.trim())`);
        hold(at, "Access's rows, inline", access.includes("Projects") && access.includes("Personal & Home") && !access.includes("Used by"), access);
        await holdNoSheets(app, at);
        await holdControls(app, at, "Work", finger);
        await holdControls(app, at, "Access", finger);
        hold(at, "no horizontal overflow", ((s) => s.doc <= 0 && !s.past.length)(await app.run(SIDEWAYS)), await app.run(SIDEWAYS));
        const steps = await app.run(STEPS);
        hold(at, "At once's stepper and Wait's count: one token (pill, presses, glyphs, number box, type, end edge)", !!steps && J(steps.atOnce) === J(steps.wait), steps);
        await holdEnds(app, at);
        await app.run(`${sec("Work")}.scrollIntoView({ block: 'start' }), true`);
        await shoot(app, at);
      });

      // 2. A place's page: Place (Name, On), Machine (Kind, Where, Provider, Region), Work and Access.
      await attempt(tag("places-place-page"), async () => {
        const at = tag("places-place-page");
        await openPlaces(app, spare);
        await app.until(`${TITLE} === 'Spare box' && !!${sec("Access")}?.querySelector('select')`, 15_000);
        const secs = await app.run(`[...document.querySelectorAll('.us-page section.us-sec')].map((s) => s.dataset.secName)`);
        hold(at, "its sections", ["Place", "Machine", "Work", "Access"].every((s) => secs.includes(s)), secs);
        const placeRows = await app.run(`[...${sec("Place")}.querySelectorAll('.us-rows > li')].map((li) => [li.querySelector('.us-row-n')?.textContent.trim(), !!li.querySelector('button, [role=switch], select')])`);
        hold(at, "Name and On set on the page", placeRows.some(([n, c]) => n === "Name" && c) && placeRows.some(([n, c]) => n === "On" && c), placeRows);
        const on = await app.run(`(() => { const li = ${rowIn(sec("Place"), "On")}; return { line: li?.querySelector('.us-row-s')?.textContent ?? null, help: !!li?.querySelector('.inf') }; })()`);
        hold(at, "On: no sentence under the switch, what Off does in its help mark", on.line === null && on.help, on);
        const machine = await app.run(`[...${sec("Machine")}.querySelectorAll('.us-rows > li .us-row-n')].map((n) => n.textContent.trim())`);
        hold(at, "Machine's rows (Region set on the page)", machine.includes("Kind") && machine.includes("Region"), machine);
        await holdNoSheets(app, at);
        for (const s of ["Place", "Machine", "Work", "Access"]) await holdControls(app, at, s, finger);
        hold(at, "no horizontal overflow", ((s) => s.doc <= 0 && !s.past.length)(await app.run(SIDEWAYS)), await app.run(SIDEWAYS));
        await holdEnds(app, at);
        await app.run(`document.querySelector('.us-page').scrollIntoView({ block: 'start' }); document.scrollingElement && (document.scrollingElement.scrollTop = 0); [...document.querySelectorAll('.us-page, .us-col')].forEach((e) => { let p = e; while (p) { p.scrollTop = 0; p = p.parentElement; } }); true`);
        await shoot(app, at);
      });

      // 3. Except's list, open from the place's Access: its search, its ticks, Done.
      await attempt(tag("places-access-subset-sheet"), async () => {
        const at = tag("places-access-subset-sheet");
        await app.until(`${TITLE} === 'Spare box' && !!${rowIn(sec("Access"), "Except")}`, 15_000);
        await app.run(`${rowIn(sec("Access"), "Except")}.querySelector('button.us-row').click()`);
        await app.until(`!!${SHEET}?.querySelector('.u-search input') && !!${SHEET}.querySelector('.us-checks [role=checkbox]')`, 10_000);
        await app.run(`${SHEET}.querySelectorAll('.us-checks [role=checkbox]')[1]?.click(), true`);
        await wait(200);
        const got = await app.run(taps(`[${SHEET}.querySelector('.u-search input'), ...[...${SHEET}.querySelectorAll('.us-checks [role=checkbox]')].slice(0, 4), ${button(SHEET, "Done")}, ${SHEET}.querySelector('.u-sheet-x')]`));
        hold(at, "search, ticks, Done and Close", got.length === 7, got.map((c) => c.name));
        const field = await app.run(`(() => { const f = ${SHEET}.querySelector('.u-search'); return { field: getComputedStyle(f, '::after').backgroundColor, sheet: getComputedStyle(${SHEET}).backgroundColor, h: Math.round(f.getBoundingClientRect().height) }; })()`);
        hold(at, "the search is a field: its own surface, not the sheet's", field.field !== field.sheet && field.field !== "rgba(0, 0, 0, 0)", field);
        if (finger) hold(at, "each takes a finger's 44px tap (or is 44 tall)", got.every((c) => c.tap || c.h >= 44), got.filter((c) => !(c.tap || c.h >= 44)));
        hold(at, "no horizontal overflow", ((s) => s.doc <= 0 && !s.past.length)(await app.run(SIDEWAYS)), await app.run(SIDEWAYS));
        await app.run(`${SHEET}.querySelector('.us-checks [role=checkbox]').scrollIntoView({ block: 'nearest' }), true`);
        await shoot(app, at);
        await app.run(`${SHEET}.querySelector('.u-sheet-x').click()`);
        await app.until(`!${SHEET}`);
        hold(at, "Close changes nothing", !(rows(app.hub, "place").find((p) => p.id === spare).reach?.except ?? []).length, rows(app.hub, "place").find((p) => p.id === spare).reach ?? {});
      });

      // 4. A change that would strand the pinned errand: asked first; Cancel puts the choice back; Back is Places.
      await attempt(tag("places-access-stranded-confirm"), async () => {
        const at = tag("places-access-stranded-confirm");
        await app.run(choose(sec("Access"), "Personal & Home", "none"));
        await app.until(`!!${CONFIRM}`, 10_000);
        const words = await app.run(`({ title: ${CONFIRM}.querySelector('.u-sheet-h').textContent.trim(), lead: ${CONFIRM}.querySelector('.u-sheet-d').textContent.trim(), buttons: [...${CONFIRM}.querySelectorAll('.u-sheet-f button')].map((b) => b.textContent.trim()) })`);
        hold(at, "it asks first, naming the thread", words.title === "Spare box is in use" && /Pinned errand/.test(words.lead) && words.buttons.includes("Unbind Pinned errand"), words);
        const edge = await app.run(`getComputedStyle(${CONFIRM}).boxShadow`);
        const ringed = m === "ink" && view !== "phone";
        hold(at, ringed ? "Dark, off the phone: a hairline inside its edge, over its shadow" : "no hairline (Light, or the phone's sheet)", /inset/.test(edge) === ringed, edge);
        const got = await app.run(taps(`[...${CONFIRM}.querySelectorAll('.u-sheet-f button')]`));
        if (finger) hold(at, "its buttons take a finger's 44px tap (or are 44 tall)", got.every((c) => c.tap || c.h >= 44), got);
        hold(at, "no horizontal overflow", ((s) => s.doc <= 0 && !s.past.length)(await app.run(SIDEWAYS)), await app.run(SIDEWAYS));
        await shoot(app, at);
        await app.run(`${button(CONFIRM, "Cancel")}.click()`);
        await app.until(`!${CONFIRM}`, 10_000);
        await wait(200);
        const back = await app.run(`${rowIn(sec("Access"), "Personal & Home")}.querySelector('select').value`);
        hold(at, "Cancel puts the choice back (the select itself)", back === "all_outside", back);
        hold(at, "nothing changed on the hub", (rows(app.hub, "place").find((p) => p.id === spare).reach?.threads?.kind ?? "all_outside") === "all_outside", rows(app.hub, "place").find((p) => p.id === spare).reach ?? {});
        // The page's own Back, else (a desktop, the sidebar beside it) the sidebar's (#38479).
        await app.run(`(document.querySelector('.us-page .u-bar-back') ?? document.querySelector('.app.r27 > .sh > .sh-back')).click()`);
        await app.until(`${TITLE} === 'Places'`, 10_000).catch(() => {});
        const hash = await app.run(`location.hash`);
        hold(at, "Back from the place's page is Places itself", hash === "#/settings/places", hash);
      });

      // 5. A ledger page that is not Places (Settings > General): its row ends on the pill's column too (#20397 R1 M2).
      await attempt(tag("settings-general-ledger"), async () => {
        const at = tag("settings-general-ledger");
        await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "general" } })`);
        await app.until(`!!document.querySelector('.us-page .us-rows .us-row-e > .ic') && !!document.querySelector('.us-page .us-pick select')`, 15_000);
        await holdEnds(app, at);
        hold(at, "no horizontal overflow", ((s) => s.doc <= 0 && !s.past.length)(await app.run(SIDEWAYS)), await app.run(SIDEWAYS));
        await shoot(app, at);
      });

      // 6. A sheet that is not Settings' (What's new), in Dark: the kit's own hairline inside its edge off the phone (M2).
      if (m === "ink") {
        await attempt(tag("whats-new-sheet"), async () => {
          const at = tag("whats-new-sheet");
          await app.run(`window.__pill.openWhatsNew({ schema: 1, channel: "stable", current_version: "1.6.0", releases: [] })`);
          await app.until(`!!document.querySelector('.u-sheet-in.wnx-sheet')`, 10_000);
          const edge = await app.run(`getComputedStyle(document.querySelector('.u-sheet-in.wnx-sheet')).boxShadow`);
          const ringed = view !== "phone";
          hold(at, ringed ? "a non-Settings sheet in Dark: the kit's hairline inside its edge" : "the phone's sheet: no hairline", /inset/.test(edge) === ringed, edge);
          await shoot(app, at);
          await app.run(`window.__pill.closeWhatsNew(), true`);
          await app.until(`!document.querySelector('.u-sheet-in.wnx-sheet')`, 10_000).catch(() => {});
        });
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "facts.json"), J({ shots, facts, misses }, null, 1));
console.log(`\n${shots.length} shots, ${facts.length} measures, ${misses.length} missed`);
for (const m of misses) console.log(`MISSED ${m}`);
process.exit(misses.length ? 1 : 0);
