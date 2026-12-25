// Wave N10, the actionable ⌘K palette, pressed for real in Chrome and pictured for the UI gate's visual pass: Desktop
// (1440x900, a mouse), Tablet (834x1194, a finger) and Phone (390x844, a finger), Dark and Light, each with
//   - the empty open on a thread: Recent (the places opened before, never the thread shown) and Actions (the thread's own
//     first, at most eight, the theme toggle among them; a real shortcut's key caps on the desktop alone), the window a
//     flat panel with no 1px ring or line,
//   - words typed: "theme" lists the three theme commands, the one chosen marked Current; "sett" lists Open Settings
//     alone and Enter is on it, Go to never lists the place shown's Settings again under it, only Home's, led by a
//     house on the Actions' edge; "settle" (a whole keyword) finds Settle idle threads, its token naming the place it
//     settles (`2 in <project>`), while "threads", "archive" and "clean" never list it,
//   - "Move thread to…" inside the palette: its chip, Home and the projects, the thread's own place "Here now",
//   - the window's field icon on the rows' icon column (Desktop, Tablet); the project list open, whole on the screen;
//     a long project name (Desktop, Phone) never cuts Settle idle threads' own name, only the token's.
// Each view also checks the keys: Escape (or the phone's Back) leaves Move thread to… for the palette, the next closes it,
// and ArrowDown / ArrowUp in Move thread to… walk the places that can be picked, never landing on "Here now". The theme
// commands draw the theme glyph (`i-theme`). A fourth view, the desktop as an installed app (`display-mode:
// standalone`), shows New discussion's and New thread's real key caps (⌘N / Ctrl+N), which a browser tab keeps for itself.
// The desktop then runs the commands: Move thread to… moves the thread (the screen with it) and Undo moves it back; Pin
// current thread pins it and Unpin unpins it; Switch theme to Light switches, and back to Dark; Settle idle threads asks
// the hub (`threads.settle_idle`), which settles the place's idle threads but the one shown and one with a draft, said
// in one toast whose Undo all brings them back. Not a unit test:
//
//   CHROME=… node test/n10-palette-shots.mjs <folder> [--dist <built app>]
//
// Writes <folder>/png/*.png and <folder>/notes.json (what each shot measured, and anything missed); exits 1 on a miss.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHONE_MAX, openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const distAt = args.indexOf("--dist");
const dist = distAt >= 0 ? resolve(args[distAt + 1]) : "";
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "n10-palette-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, a) => JSON.parse(execFileSync(HUB, ["cmd", name, J(a), "--data", hub]).toString());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function discussion(hub, project, title) {
  cmd(hub, "thread.create", { project, title, harness: "claude-code" });
  return rows(hub, "thread").find((t) => t.project === project && t.title === title).id;
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
  // The desktop as an installed app: New thread's shortcut reaches it, so its key caps show.
  ["standalone", 1440, 900, false],
];

/** An installed app's window (`display-mode: standalone`), as the page reads it before any of its code runs. */
const STANDALONE = `(() => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => {
    if (!/display-mode:\\s*standalone/.test(q)) return real(q);
    // A plain stand-in: a MediaQueryList's \`matches\` is a getter, never assigned over.
    return { matches: true, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false };
  };
})();`;

const OPEN = `!!document.querySelector('.srw .pcm')`;
const FIELD = `document.querySelector('.srw .pcm input')`;
/** Each group of the palette by its heading, its rows' names and tokens, and how the rows and key caps are drawn. */
const READ = `(() => {
  const box = document.querySelector('.srw .pal, .srw .srp');
  const r = box.getBoundingClientRect();
  const groups = [...box.querySelectorAll('.res .rg')].map((g) => ({
    name: g.querySelector('.rgl')?.textContent.trim() ?? '',
    rows: [...g.querySelectorAll('.rr')].map((row) => ({
      name: row.querySelector('.rn')?.childNodes[0]?.textContent.trim() ?? row.textContent.trim(),
      second: row.querySelector('.rw')?.textContent.replace(/^,\s*/, '').trim() ?? '',
      x: Math.round(row.querySelector('.rn')?.getBoundingClientRect().left ?? -1),
      // the mark's column: an Action's icon, a hit's project mark or house (an empty mark draws nothing, so none)
      ix: (() => { const i = row.querySelector(':scope > .pai, :scope > .pi'); const b = i?.getBoundingClientRect(); return b && b.width > 0 ? Math.round(b.left) : null; })(),
      token: row.querySelector('.pat, .ra')?.textContent.trim() ?? '',
      h: Math.round(row.getBoundingClientRect().height),
      kbd: [...row.querySelectorAll('.u-kbd')].some((k) => getComputedStyle(k).display !== 'none' && k.getBoundingClientRect().width > 0),
      caps: [...row.querySelectorAll('.u-kbd')].filter((k) => getComputedStyle(k).display !== 'none' && k.getBoundingClientRect().width > 0).map((k) => k.textContent.trim()).join(' '),
      icon: row.querySelector('svg use')?.getAttribute('href') ?? '',
    })),
  }));
  return {
    pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
    mode: document.documentElement.dataset.mode,
    box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    inside: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
    chip: document.querySelector('.srw .psub')?.textContent.trim() ?? null,
    phone: box.classList.contains('srp'),
    placeholder: ${FIELD}?.placeholder ?? null,
    filters: !!document.querySelector('.srw .sfr'),
    // Anti-boxy: the window, its field and its filter row draw no 1px ring or line (a phone's screen has none to draw).
    lines: [['window', box], ['field', box.querySelector('.pcm .pf')], ['filters', box.querySelector('.sfr')]].flatMap(([name, e]) => {
      if (!e) return [];
      const s = getComputedStyle(e);
      return ['Top', 'Right', 'Bottom', 'Left'].filter((side) => parseFloat(s['border' + side + 'Width']) > 0 && s['border' + side + 'Style'] !== 'none' && !/rgba\(0, 0, 0, 0\)|transparent/.test(s['border' + side + 'Color'])).map((side) => name + ' ' + side.toLowerCase());
    }),
    radius: getComputedStyle(box).borderTopLeftRadius,
    // the field's search icon (the desktop's and the tablet's window; the phone's header leads with Back)
    fieldIcon: (() => { const i = box.querySelector('.pcm .pf > .ic'); const b = i?.getBoundingClientRect(); return b && b.width > 0 ? Math.round(b.left) : null; })(),
    groups,
    words: box.innerText,
  };
})()`;

async function key(app, k, { code = k, keyCode = 0, modifiers = 0, text } = {}) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
  if (text) await app.send("Input.dispatchKeyEvent", { type: "char", key: k, text, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
const escape = (app) => key(app, "Escape", { code: "Escape", keyCode: 27 });
async function openPalette(app) {
  await key(app, "k", { code: "KeyK", keyCode: 75, modifiers: 2 });
  await app.until(OPEN, 10_000);
  await wait(250);
  await app.run(`(${FIELD}?.focus(), true)`);
}
async function type(app, words) {
  await app.run(`(${FIELD}?.focus(), true)`);
  await app.send("Input.insertText", { text: words });
  await app.until(`${FIELD}?.value === ${J(words)}`, 5_000);
  await wait(300);
}
/** The palette's row the keys are on now: its name, and whether it is the place the thread is in. */
const SELECTED = `(() => { const r = document.querySelector('.srw .res [role="option"][aria-selected="true"], .srw .res [data-highlighted]'); return r ? { name: r.querySelector('.rn')?.textContent.trim() ?? '', here: r.classList.contains('pmh') || r.getAttribute('aria-disabled') === 'true' } : null; })()`;
const arrow = (app, down) => key(app, down ? "ArrowDown" : "ArrowUp", { code: down ? "ArrowDown" : "ArrowUp", keyCode: down ? 40 : 38 });
/** Presses the palette's row named `name` (its CommandItem), as a click does. */
const pressRow = (app, name) => app.run(`(() => { const row = [...document.querySelectorAll('.srw .res .rr')].find((r) => r.querySelector('.rn')?.childNodes[0]?.textContent.trim() === ${J(name)}); if (!row) return false; row.click(); return true; })()`);
/** After a step that failed: the words it left in the field cleared, so the next step types into an empty one. */
const clearField = async (app) => {
  if (await app.run(`!!${FIELD}?.value`).catch(() => false)) await escape(app).then(() => wait(300), () => {});
};
const group = (m, name) => m.groups.find((g) => g.name === name);
const names = (g) => (g ? g.rows.map((r) => r.name) : []);

const taken = [];
const missed = [];
const notes = [];
const check = (ok, what) => void (ok || missed.push(what));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  const standalone = view === "standalone";
  try {
    if (standalone) await app.send("Page.addScriptToEvaluateOnNewDocument", { source: STANDALONE });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    const [project, other] = app.world.projects;
    const here = discussion(app.hub, project, `Launch plan (${view})`);
    const visited = [discussion(app.hub, project, `Venue shortlist (${view})`), discussion(app.hub, project, `Press kit copy (${view})`), discussion(app.hub, other, `Budget review (${view})`)];
    const titleOf = (id) => rows(app.hub, "thread").find((t) => t.id === id)?.title;
    const projectName = (id) => rows(app.hub, "project").find((p) => p.id === id)?.name;
    const outcome = rows(app.hub, "outcome").find((o) => o.project === project);

    for (const mode of ["ink", "paper"]) {
      const dark = mode === "ink" ? "dark" : "light";
      const where = `${view} ${dark}`;
      // The theme as the member chose it (Settings' own store), never only the address's: "Current" says what shows.
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.scr')`, 45_000);
      await app.run(`(localStorage.setItem('pill.theme', ${J(dark)}), true)`);
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(150);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 45_000);
      // Places opened before: Recent lists them, the newest and most opened first.
      const trail = [...visited.map((id, i) => `#/p/${i < 2 ? project : other}/t/${id}`), ...(outcome ? [`#/p/${project}/o/${outcome.id}`] : []), `#/p/${project}/needs`, `#/p/${project}/t/${here}`];
      for (const h of trail) {
        await app.run(`(location.hash = ${J(h)}, true)`);
        await wait(450);
      }
      await app.until(`location.hash.includes(${J(here)})`, 10_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await wait(600);

      // ---- 1. the empty open on a thread
      const tag = (what) => `n10-${what}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${dark}`;
      try {
        await openPalette(app);
        await app.until(`[...document.querySelectorAll('.srw .rgl')].some((l) => l.textContent.trim() === 'Actions')`, 10_000);
        await wait(300);
        const file = join(out, `${tag("empty-thread")}.png`);
        await app.shot(file);
        taken.push(file);
        const m = await app.run(READ);
        notes.push({ shot: tag("empty-thread"), ...m, words: undefined });
        const recent = group(m, "Recent");
        const actions = group(m, "Actions");
        check(recent && recent.rows.length >= 3 && recent.rows.length <= 5, `${where}: Recent lists 3 to 5 places (${J(names(recent))})`);
        check(!names(recent).includes(titleOf(here)), `${where}: Recent never lists the thread shown`);
        check(names(recent)[0] === "Inbox" || names(recent).includes(titleOf(visited[0])), `${where}: Recent holds the places opened (${J(names(recent))})`);
        check(J(names(actions).slice(0, 3)) === J(["Pin current thread", "Move thread to…", "Open Deliverable panel"]), `${where}: the thread's own Actions first (${J(names(actions))})`);
        check(names(actions).includes(dark === "dark" ? "Switch to Light theme" : "Switch to Dark theme"), `${where}: the one theme toggle, to the other theme`);
        check((actions?.rows.length ?? 0) <= 8, `${where}: at most eight Actions on an empty open (${J(names(actions))})`);
        check(m.lines.length === 0, `${where}: the window draws a 1px line (${J(m.lines)})`);
        if (!m.phone) check(m.radius === "16px", `${where}: the window's corners ${m.radius}, not 16px`);
        const settleRow = actions?.rows.find((r) => r.name === "Settle idle threads");
        if (settleRow) check(new RegExp(`^\\d+ in ${projectName(project).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).test(settleRow.token), `${where}: Settle idle threads names the place it settles (${J(settleRow.token)})`);
        check(!names(actions).some((n) => /^Switch theme to/.test(n)), `${where}: the three theme commands wait for words`);
        const keyed = actions?.rows.filter((r) => r.kbd).map((r) => r.name) ?? [];
        if (standalone) {
          // An installed app: New discussion's ⌘N / Ctrl+N is real there, and it alone shows key caps.
          const caps = actions?.rows.find((r) => r.name === "New discussion")?.caps ?? "";
          check(J(keyed) === J(["New discussion"]), `${where}: New discussion alone shows key caps (${J(keyed)})`);
          check(/^(⌘ ?N|Ctrl ?\+? ?N)$/.test(caps), `${where}: ⌘N or Ctrl+N on New discussion (${J(caps)})`);
        } else {
          // A browser tab keeps ⌘N / Ctrl+N for itself, so the palette shows no key caps there, a mouse's or a finger's.
          check(keyed.length === 0, `${where}: no key caps in a browser tab (${J(keyed)})`);
        }
        const toggle = actions?.rows.find((r) => /^Switch to (Light|Dark) theme$/.test(r.name));
        check(toggle?.icon === "#i-theme", `${where}: the theme toggle draws the theme glyph (${toggle?.icon})`);
        if (finger) for (const g of m.groups) for (const r of g.rows) check(r.h >= 44, `${where}: ${g.name} row "${r.name}" ${r.h}px, under 44px to a finger`);
        check(m.inside, `${where}: the palette runs off the screen ${J(m.box)}`);
        check(!/\u00b7/.test(m.words), `${where}: a mid-dot in the palette`);
        check(!m.chip && m.filters, `${where}: no chip and the filters shown at the root`);
        // The window's field: its icon on the rows' own icon column, flush with every mark below it.
        if (!m.phone) {
          const marks = m.groups.flatMap((g) => g.rows.filter((r) => r.ix !== null).map((r) => [r.name, r.ix]));
          check(m.fieldIcon !== null && marks.length > 0 && marks.every(([, x]) => Math.abs(x - m.fieldIcon) <= 1), `${where}: the field's icon at ${m.fieldIcon}, off the rows' icons (${J(marks)})`);
        }
      } catch (e) {
        missed.push(`${where} empty: ${String(e.message ?? e).slice(0, 300)}`);
      }

      // ---- 1b. the installed app on Home: New thread's key caps too; then on to the next mode
      if (standalone) {
        try {
          await escape(app);
          await wait(200);
          if (await app.run(OPEN)) await escape(app);
          await app.run(`(location.hash = '#/', true)`);
          await app.until(`location.hash === '#/' || location.hash === ''`, 10_000);
          await wait(500);
          await openPalette(app);
          await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'New thread')`, 10_000);
          await wait(250);
          const file = join(out, `${tag("home")}.png`);
          await app.shot(file);
          taken.push(file);
          const m = await app.run(READ);
          notes.push({ shot: tag("home"), ...m, words: undefined });
          const row = group(m, "Actions")?.rows.find((r) => r.name === "New thread");
          check(row?.kbd && /^(⌘ ?N|Ctrl ?\+? ?N)$/.test(row.caps), `${where}: New thread shows its key caps on Home (${J(row)})`);
          await escape(app);
        } catch (e) {
          missed.push(`${where} home: ${String(e.message ?? e).slice(0, 300)}`);
        }
        continue;
      }

      // ---- 1c. the project list open: it floats on the window (the floating tone), whole on the screen
      try {
        await app.run(`(document.querySelector('.srw .spj-b').click(), true)`);
        await app.until(`!!document.querySelector('.srw .spj-l')`, 5_000);
        await wait(300);
        const file = join(out, `${tag("pick-open")}.png`);
        await app.shot(file);
        taken.push(file);
        const list = await app.run(`(() => { const l = document.querySelector('.srw .spj-l'); const r = l.getBoundingClientRect(); const pb = document.querySelector('.srw .spj-b'); const b = pb.getBoundingClientRect(); const ps = getComputedStyle(pb); const face = b.bottom - (ps.backgroundClip !== 'border-box' ? parseFloat(ps.borderBottomWidth) : 0); return { box: [r.left, r.top, r.width, r.height].map(Math.round), inside: r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, below: Math.round(r.top - face), options: l.querySelectorAll('.spj-o').length, shadow: getComputedStyle(l).boxShadow, border: getComputedStyle(l).borderTopWidth }; })()`);
        notes.push({ shot: tag("pick-open"), list });
        check(list.inside && list.options >= 2, `${where}: the project list whole on the screen with its places (${J(list)})`);
        // Under the pick's face (a finger's 44px press paints a 28px face; the list opens under the face, not the press).
        check(list.below >= 0, `${where}: the project list over its pick's face (${list.below}px)`);
        check(list.border === "0px", `${where}: the project list draws a ${list.border} line`);
        await app.run(`(document.querySelector('.srw .spj-b').click(), true)`);
        await app.until(`!document.querySelector('.srw .spj-l')`, 5_000);
        await wait(200);
      } catch (e) {
        missed.push(`${where} pick open: ${String(e.message ?? e).slice(0, 300)}`);
        if (await app.run(`!!document.querySelector('.srw .spj-l')`).catch(() => false)) await app.run(`(document.querySelector('.srw .spj-b').click(), true)`).catch(() => {});
      }

      // ---- 2. words: the theme commands
      try {
        await type(app, "theme");
        await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim().startsWith('Switch theme to'))`, 10_000);
        await wait(250);
        const file = join(out, `${tag("query-theme")}.png`);
        await app.shot(file);
        taken.push(file);
        const m = await app.run(READ);
        notes.push({ shot: tag("query-theme"), ...m, words: undefined });
        const actions = group(m, "Actions");
        check(J(names(actions)) === J(["Switch theme to Dark", "Switch theme to Light", "Switch theme to System"]), `${where}: "theme" finds the three (${J(names(actions))})`);
        check((actions?.rows ?? []).every((r) => r.icon === "#i-theme"), `${where}: each theme command draws the theme glyph (${J(actions?.rows.map((r) => r.icon))})`);
        const current = actions?.rows.find((r) => r.token === "Current")?.name;
        check(current === (dark === "dark" ? "Switch theme to Dark" : "Switch theme to Light"), `${where}: Current on the theme chosen (${current})`);
        check(!group(m, "Recent"), `${where}: no Recent once words are typed`);
        // Escape clears the words; the palette stays.
        await escape(app);
        await wait(300);
        check(J(await app.run(`({ open: ${OPEN}, value: ${FIELD}?.value ?? null })`)) === J({ open: true, value: "" }), `${where}: the first Escape clears the words, the palette stays`);
      } catch (e) {
        missed.push(`${where} query: ${String(e.message ?? e).slice(0, 300)}`);
        await clearField(app);
      }

      // ---- 2b. words: the start of "settings" opens Settings, never Settle idle threads (a bulk command needs a whole keyword)
      try {
        await type(app, "sett");
        await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'Open Settings')`, 10_000);
        await wait(250);
        const file = join(out, `${tag("query-sett")}.png`);
        await app.shot(file);
        taken.push(file);
        const m = await app.run(READ);
        const selected = await app.run(SELECTED);
        notes.push({ shot: tag("query-sett"), ...m, selected, words: undefined });
        check(J(names(group(m, "Actions"))) === J(["Open Settings"]), `${where}: "sett" finds Open Settings alone (${J(names(group(m, "Actions")))})`);
        check(selected?.name === "Open Settings", `${where}: Enter on "sett" is Open Settings (${J(selected)})`);
        // Go to: never the place shown's Settings again under Open Settings; Home's stays, led by a house on its edge.
        const goSettings = (group(m, "Go to")?.rows ?? []).filter((r) => /(^| )Settings$/.test(r.name));
        check(J(goSettings.map((r) => [r.name, r.second])) === J([["Settings", ""]]), `${where}: Go to lists Home's Settings alone, never the place shown's again (${J(goSettings)})`);
        check(goSettings[0]?.icon === "#i-home", `${where}: Home's Settings leads with the house (${goSettings[0]?.icon})`);
        const openRow = group(m, "Actions")?.rows.find((r) => r.name === "Open Settings");
        check(openRow && goSettings[0] && Math.abs(openRow.x - goSettings[0].x) <= 1, `${where}: Home's Settings starts on Open Settings' edge (${openRow?.x} vs ${goSettings[0]?.x})`);
        await escape(app);
        await wait(300);
        await type(app, "settle");
        await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.childNodes[0]?.textContent.trim() === 'Settle idle threads')`, 10_000);
        await wait(250);
        const settleFile = join(out, `${tag("query-settle")}.png`);
        await app.shot(settleFile);
        taken.push(settleFile);
        const whole = await app.run(READ);
        notes.push({ shot: tag("query-settle"), ...whole, selected: await app.run(SELECTED), words: undefined });
        check(names(group(whole, "Actions"))[0] === "Settle idle threads", `${where}: "settle", a whole keyword, finds Settle idle threads (${J(names(group(whole, "Actions")))})`);
        const settleToken = group(whole, "Actions")?.rows.find((r) => r.name === "Settle idle threads")?.token ?? "";
        check(settleToken === `${/^\d+/.exec(settleToken)?.[0] ?? "?"} in ${projectName(project)}` && !/\bidle\b/.test(settleToken), `${where}: Settle idle threads names the place it settles, not All projects (${J(settleToken)})`);
        await escape(app);
        await wait(300);
        // Words that look for a thread: Settle idle threads is never listed, so Enter never settles them all.
        for (const q of ["threads", "archive", "clean"]) {
          await type(app, q);
          await wait(250);
          const found = await app.run(READ);
          const on = await app.run(SELECTED);
          notes.push({ check: tag(`words-${q}`), groups: found.groups, selected: on });
          check(!found.groups.some((g) => names(g).includes("Settle idle threads")), `${where}: "${q}" lists Settle idle threads (${J(found.groups.map((g) => [g.name, names(g)]))})`);
          await escape(app);
          await wait(300);
        }
      } catch (e) {
        missed.push(`${where} query sett: ${String(e.message ?? e).slice(0, 300)}`);
        await clearField(app);
      }

      // ---- 2c. a long project name: Settle idle threads keeps its whole name, the place's name is cut to what is left
      if (view === "desktop" || view === "phone") {
        const orig = projectName(project);
        const LONG = "Northwind Quarterly Infrastructure Migration Programme";
        try {
          cmd(app.hub, "project.rename", { project, name: LONG });
          await type(app, "settle");
          await app.until(`[...document.querySelectorAll('.srw .res .rr .pat')].some((t) => t.textContent.includes(${J(LONG)}))`, 10_000);
          await wait(250);
          const file = join(out, `${tag("settle-long")}.png`);
          await app.shot(file);
          taken.push(file);
          const row = await app.run(`(() => {
            const r = [...document.querySelectorAll('.srw .res .rr')].find((x) => x.querySelector('.rn')?.textContent.trim() === 'Settle idle threads');
            if (!r) return null;
            const R = (e) => e.getBoundingClientRect();
            const n = r.querySelector('.rn'), t = r.querySelector('.pat'), end = r.querySelector('.pam') ?? t;
            return { name: n.textContent.trim(), nameW: Math.round(R(n).width), nameCut: n.scrollWidth > n.clientWidth + 0.5, nameEnd: Math.round(R(n).right),
              token: t?.textContent.trim() ?? '', tokenCut: !!t && t.scrollWidth > t.clientWidth + 0.5, tokenStart: t ? Math.round(R(t).left) : null,
              over: r.scrollWidth > r.clientWidth + 0.5 || (!!end && R(end).right > R(r).right + 0.5), row: [R(r).left, R(r).right].map(Math.round) };
          })()`);
          notes.push({ shot: tag("settle-long"), row });
          check(row && row.name === "Settle idle threads" && row.nameW > 0 && !row.nameCut, `${where}: Settle idle threads cut by a long place name (${J(row)})`);
          check(row && !row.over, `${where}: the Settle row runs past its edge (${J(row)})`);
          check(row && row.tokenStart !== null && row.tokenStart >= row.nameEnd, `${where}: the token over the Action's name (${J(row)})`);
          check(row && row.token === `${/^\d+/.exec(row.token)?.[0] ?? "?"} in ${LONG}`, `${where}: the token keeps the place's whole name for a reader (${J(row?.token)})`);
          await escape(app);
          await wait(300);
        } catch (e) {
          missed.push(`${where} settle long: ${String(e.message ?? e).slice(0, 300)}`);
          await clearField(app);
        } finally {
          cmd(app.hub, "project.rename", { project, name: orig });
          await app.until(`![...document.querySelectorAll('body *')].some((e) => e.childElementCount === 0 && e.textContent.includes(${J(LONG)}))`, 10_000).catch(() => missed.push(`${where}: the long name stayed after the rename back`));
        }
      }

      // ---- 3. Move thread to… inside the palette
      try {
        await type(app, "move");
        await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'Move thread to…')`, 10_000);
        check(await pressRow(app, "Move thread to…"), `${where}: Move thread to… pressed`);
        await app.until(`!!document.querySelector('.srw .psub')`, 5_000);
        await wait(300);
        const file = join(out, `${tag("move-sub")}.png`);
        await app.shot(file);
        taken.push(file);
        const m = await app.run(READ);
        notes.push({ shot: tag("move-sub"), ...m, words: undefined });
        const places = group(m, "Projects");
        check(m.chip === "Move thread to", `${where}: the chip says the sub-mode (${m.chip})`);
        check(m.placeholder === "Find a project", `${where}: the field finds a project (${m.placeholder})`);
        check(!m.filters, `${where}: no filters in the sub-mode`);
        check(names(places)[0] === "Home", `${where}: Home first (${J(names(places))})`);
        const hereRow = places?.rows.find((r) => r.name === projectName(project));
        check(hereRow?.token === "Here now", `${where}: the thread's own place reads Here now (${J(hereRow)})`);
        check(await app.run(`${OPEN} && document.activeElement === ${FIELD}`), `${where}: the focus stays in the field`);
        if (finger) for (const r of places?.rows ?? []) check(r.h >= 44, `${where}: place "${r.name}" ${r.h}px, under 44px to a finger`);
        // The arrows walk the places that can be picked: down past the end and back up, never onto "Here now".
        const walked = [];
        const steps = (places?.rows.length ?? 0) + 1;
        for (const down of [true, false]) {
          for (let i = 0; i < steps; i++) {
            await arrow(app, down);
            await wait(60);
            walked.push(await app.run(SELECTED));
          }
        }
        const landed = walked.filter(Boolean);
        check(landed.length > 0, `${where}: the arrows land on a place (${J(walked)})`);
        check(!landed.some((r) => r.here || r.name === projectName(project)), `${where}: the arrows never land on Here now (${J(landed.map((r) => r.name))})`);
        check(new Set(landed.map((r) => r.name)).size === (places?.rows.length ?? 1) - 1, `${where}: the arrows reach every other place (${J([...new Set(landed.map((r) => r.name))])})`);
        // Escape (the phone: its Back) goes back to the palette; the next Escape closes it.
        if (view === "phone") await app.run(`(document.querySelector('.srw .pgh .ib[aria-label="Back"]').click(), true)`);
        else await escape(app);
        await wait(300);
        const back = await app.run(`({ open: ${OPEN}, chip: !!document.querySelector('.srw .psub'), actions: [...document.querySelectorAll('.srw .rgl')].some((l) => l.textContent.trim() === 'Actions') })`);
        check(J(back) === J({ open: true, chip: false, actions: true }), `${where}: ${view === "phone" ? "Back" : "Escape"} leaves the sub-mode, the palette stays (${J(back)})`);
        await app.run(`(${FIELD}?.focus(), true)`);
        await escape(app);
        await wait(300);
        check((await app.run(OPEN)) === false, `${where}: then one Escape closes the palette`);
      } catch (e) {
        missed.push(`${where} move: ${String(e.message ?? e).slice(0, 300)}`);
        if (await app.run(OPEN).catch(() => false)) await escape(app).catch(() => {});
      }
    }

    // ---- 4. the commands run, once, on the desktop
    if (view === "desktop") {
      const where = "desktop run";
      try {
        // Move thread to…: moved at once, the screen with it, then Undo.
        await openPalette(app);
        await type(app, "move");
        await pressRow(app, "Move thread to…");
        await app.until(`!!document.querySelector('.srw .psub')`, 5_000);
        await type(app, projectName(other));
        await wait(200);
        check(await pressRow(app, projectName(other)), `${where}: the other project pressed`);
        await app.until(`!(${OPEN}) && location.hash.includes(${J(`/p/${other}/t/${here}`)})`, 10_000);
        for (let i = 0; i < 50 && rows(app.hub, "thread").find((t) => t.id === here)?.project !== other; i++) await wait(200);
        check(rows(app.hub, "thread").find((t) => t.id === here)?.project === other, `${where}: the hub moved the thread`);
        const toast = await app.run(`[...document.querySelectorAll('[class*="u-toast"]')].map((t) => t.textContent).join(' ') || document.body.innerText`);
        check(toast.includes(`Moved to ${projectName(other)}`), `${where}: the toast says where (${toast.slice(0, 120)})`);
        const file = join(out, "n10-move-done-desktop-1440x900-dark.png");
        await app.shot(file);
        taken.push(file);
        const undone = await app.run(`(() => { const b = [...document.querySelectorAll('.u-toast-a, button')].find((x) => x.textContent.trim().startsWith('Undo')); if (!b) return false; b.click(); return true; })()`);
        check(undone, `${where}: Undo offered`);
        for (let i = 0; i < 50 && rows(app.hub, "thread").find((t) => t.id === here)?.project !== project; i++) await wait(200);
        check(rows(app.hub, "thread").find((t) => t.id === here)?.project === project, `${where}: Undo moved it back`);
        await app.until(`location.hash.includes(${J(`/p/${project}/t/${here}`)})`, 10_000);

        // Pin current thread, then Unpin.
        for (const [name, on] of [["Pin current thread", true], ["Unpin current thread", false]]) {
          await wait(400);
          await openPalette(app);
          await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === ${J(name)})`, 10_000);
          await pressRow(app, name);
          for (let i = 0; i < 50 && (rows(app.hub, "thread").find((t) => t.id === here)?.pinned === true) !== on; i++) await wait(200);
          check((rows(app.hub, "thread").find((t) => t.id === here)?.pinned === true) === on, `${where}: ${name}`);
        }

        // Switch theme to Light, then back to Dark.
        for (const [t, m] of [["Light", "paper"], ["Dark", "ink"]]) {
          await wait(300);
          await openPalette(app);
          await type(app, `theme ${t.toLowerCase()}`);
          await pressRow(app, `Switch theme to ${t}`);
          await app.until(`document.documentElement.dataset.mode === ${J(m)} && localStorage.getItem('pill.theme') === ${J(t.toLowerCase())}`, 5_000).catch(() => missed.push(`${where}: Switch theme to ${t}`));
        }

        // Settle idle threads: the hub settles the project's idle discussions (`threads.settle_idle`), never the one shown
        // nor one with a draft on this device, and says which; one toast, Undo all bringing them back. Once in each
        // theme, the app's own (switched from the palette as a member would), so the toast and the shell match.
        for (const [theme, mode] of [["Dark", "ink"], ["Light", "paper"]]) {
          const dark = theme.toLowerCase();
          const at = `${where} ${dark}`;
          await wait(300);
          await openPalette(app);
          await type(app, `theme ${dark}`);
          await pressRow(app, `Switch theme to ${theme}`);
          await app.until(`document.documentElement.dataset.mode === ${J(mode)}`, 5_000).catch(() => missed.push(`${at}: Switch theme to ${theme}`));
          await app.run(`(location.hash = ${J(`#/p/${project}/t/${here}`)}, true)`);
          await app.until(`location.hash.includes(${J(here)})`, 10_000);
          const idleOnes = [discussion(app.hub, project, `Idle notes A (${dark})`), discussion(app.hub, project, `Idle notes B (${dark})`)];
          const drafted = discussion(app.hub, project, `Half-written reply (${dark})`);
          // Written as another tab writes a draft: the store, then the `storage` event that tells drafts.ts (which keeps
          // what it read) to read the key again. Without it a read that came first (the row arriving) keeps "no draft".
          await app.run(`(localStorage.setItem(${J(`pill:draft:${drafted}`)}, 'Still writing this'), dispatchEvent(new StorageEvent('storage', { key: ${J(`pill:draft:${drafted}`)}, newValue: 'Still writing this', storageArea: localStorage })), true)`);
          await wait(1500);
          await openPalette(app);
          await type(app, "settle idle");
          check(await pressRow(app, "Settle idle threads"), `${at}: Settle idle threads pressed`);
          for (let i = 0; i < 50 && !idleOnes.every((id) => rows(app.hub, "thread").find((t) => t.id === id)?.state === "archived"); i++) await wait(200);
          const after = new Map(rows(app.hub, "thread").map((t) => [t.id, t.state]));
          check(idleOnes.every((id) => after.get(id) === "archived"), `${at}: the hub settled the idle discussions (${J(idleOnes.map((id) => after.get(id)))})`);
          check(after.get(here) !== "archived", `${at}: never the thread shown`);
          check(after.get(drafted) !== "archived", `${at}: never a thread with a draft`);
          await app.until(`[...document.querySelectorAll('.u-toast-item')].some((t) => /^Settled /.test(t.textContent.trim()))`, 10_000).catch(() => missed.push(`${at}: no Settled toast`));
          const said = await app.run(`[...document.querySelectorAll('.u-toast-item')].map((t) => t.innerText).join(' | ')`);
          check(/Settled \d+ threads/.test(said) && /Undo all/.test(said), `${at}: one toast says how many, with Undo all (${said.slice(0, 160)})`);
          // Details lists the first few by name (their naming off the working set is `settledFromHub`'s, unit-tested).
          const count = Number(/Settled (\d+) threads/.exec(said)?.[1] ?? 0);
          check(count >= idleOnes.length, `${at}: the toast counts every thread the hub settled (${count})`);
          check((await app.run(`document.documentElement.dataset.mode`)) === mode, `${at}: the app's own theme, shell and toast alike`);
          await wait(250);
          const file = join(out, `n10-settle-idle-desktop-1440x900-${dark}.png`);
          await app.shot(file);
          taken.push(file);
          const undid = await app.run(`(() => { const b = [...document.querySelectorAll('.u-toast-item button')].find((x) => x.textContent.trim().startsWith('Undo all')); if (!b) return false; b.click(); return true; })()`);
          check(undid, `${at}: Undo all offered`);
          for (let i = 0; i < 50 && idleOnes.some((id) => rows(app.hub, "thread").find((t) => t.id === id)?.state === "archived"); i++) await wait(200);
          check(idleOnes.every((id) => rows(app.hub, "thread").find((t) => t.id === id)?.state !== "archived"), `${at}: Undo all brought them back`);
          notes.push({ shot: `n10-settle-idle-desktop-1440x900-${dark}`, mode, said });
          await app.run(`(localStorage.removeItem(${J(`pill:draft:${drafted}`)}), dispatchEvent(new StorageEvent('storage', { key: ${J(`pill:draft:${drafted}`)}, newValue: null, storageArea: localStorage })), true)`);
          // The next round starts with no toast up, so it is a run of its own.
          await app.run(`([...document.querySelectorAll('.u-toast-item .u-toast-x')].forEach((x) => x.click()), true)`);
          await wait(400);
        }

        // Jump to next waiting Ask: lands on the Inbox (`#/inbox`, an Ask open when one waits: `#/inbox/<ask>`).
        await wait(300);
        await openPalette(app);
        await type(app, "next ask");
        await pressRow(app, "Jump to next waiting Ask");
        await app.until(`/(^|\\/)inbox(\\/|$)/.test(location.hash.slice(1))`, 5_000).catch(() => missed.push(`${where}: Jump to next waiting Ask`));
      } catch (e) {
        missed.push(`${where}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } catch (e) {
    const state = await app.run(`({ href: location.href, mode: document.documentElement.dataset.mode ?? null, scr: !!document.querySelector('.scr'), pill: typeof __pill !== 'undefined', standalone: matchMedia('(display-mode: standalone)').matches })`).catch((x) => String(x));
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)} ${J(state)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length && !missed.length ? 0 : 1);
