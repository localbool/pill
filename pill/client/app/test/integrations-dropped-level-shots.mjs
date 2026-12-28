// A profile kept at a level its integration no longer offers, on the profile's own page: pictures for the UI quality
// gate's Layer 3, at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink
// (dark) and Paper (light): the real app on a real hub and a real `pill-node`.
//
//   dropped-several   OpenTofu (Standard and Admin) kept at Read-only: the notice under Level, neither choice taken
//   dropped-hover     the mouse over Standard there (desktop alone): a tone under it, and still neither taken
//   dropped-confirm   Standard pressed there: "Raise Work to Standard?"
//   dropped-one       Rippling (Standard alone) kept at Read-only: the notice, and Raise to Standard
//   offered           OpenTofu kept at Standard: Standard taken, no notice
//
// The profiles are legacy ones the way a real one is (integrations-raise-prompt-shots.mjs): the hub first runs on a copy
// of the built-in plugins that still offer Read-only, the profiles are added at it, and the hub is started again on the
// plugins as they are shipped. The hub itself refuses to add one at Read-only now.
//
// Each picture of the page is held to its words, to which choice is taken, to the notice in the quieter ink (red is a
// state's word alone) and the choice in full ink while none of it is taken, each 4.5:1 or more on what is behind it, to
// the notice as what describes the choice to a screen reader (Chrome's own accessibility tree), to no sideways scroll and
// no cut words, to pill shapes, to a finger-sized target, to no outlined box, and to its choice standing level with its
// words (under them on the phone). Beside the pictures, on each screen: Tab alone reaches the choice, Space there asks to
// raise to Standard and the arrow to Admin; Cancel and Escape send nothing, leave the hub's row at Read-only and neither
// choice taken; a press on Admin asks to raise to Admin; and Sign in again opens the sign-in with the row still at
// Read-only. Exits 1 where one is not as asked, or the page said an error.
//
//   CHROME=… node test/integrations-dropped-level-shots.mjs [folder]   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { HUB, cmd, createdId, liveNode, missing, rows, sleep } from "./integrations-live-node.mjs";
import { SHEET, press, sheetText, until } from "./integrations-telegram-live.mjs";

const lack = missing();
if (lack) {
  console.error(lack);
  process.exit(1);
}
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/dropped-level-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const notes = [];
const missed = [];
let taken = 0;

/** What the notice says: where a level is chosen, and where one button raises it. */
const CHOOSE = "Agents cannot use this profile until you choose a level.";
const RAISE = "Agents cannot use this profile until you raise it.";
const CAN = '.us-sec[aria-labelledby="int-can"]';

/** The built-in plugins as shipped, and a copy whose OpenTofu and Rippling offer Read-only too. */
const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), "../../../plugins");
const scratch = mkdtempSync(join(tmpdir(), "pill-dropped-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const BEFORE = join(scratch, "plugins");
cpSync(SHIPPED, BEFORE, { recursive: true });
for (const [id, offers] of [["opentofu", ["standard", "admin"]], ["rippling", ["standard"]]]) {
  const at = join(BEFORE, `integrations/${id}/pill-plugin.json`);
  const m = JSON.parse(readFileSync(at, "utf8"));
  if (J(m.runtime.capability_tiers) !== J(offers)) throw new Error(`${id} offers ${J(m.runtime.capability_tiers)} now, not ${J(offers)}: pick another integration`);
  m.runtime.capability_tiers = ["read_only", ...offers];
  writeFileSync(at, J(m));
}

/** Keeps every integration command the page sends (`__sent`); its reads are not commands. */
const LINE = `(() => {
  const sent = (globalThis.__sent = []);
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    postMessage(m, ...rest) {
      if (m && m.op === "cmd" && typeof m.name === "string" && m.name.startsWith("integration.")) sent.push(m.name);
      return super.postMessage(m, ...rest);
    }
  };
})();`;
const levelNow = (app, profile) => rows(app.hub, "integration_profile").find((p) => p.id === profile)?.capability_tier;

/** Can do as painted: its words, its choice, its shapes and where they stand. */
const SEEN = `(() => {
  const s = document.querySelector(${J(CAN)});
  if (!s) return null;
  const shown = (e) => e.getClientRects().length > 0;
  const all = [...s.querySelectorAll('*')].filter(shown);
  const px = parseFloat;
  const clear = (c) => /^(transparent|rgba\\(.*, 0\\))$/.test(c);
  // A box drawn as an outline: a painted line on all four sides, or a ring. A finger's pill has clear lines above and under it.
  const outlined = all.filter((e) => {
    const c = getComputedStyle(e);
    return ['Top', 'Right', 'Bottom', 'Left'].every((d) => px(c['border' + d + 'Width']) > 0 && c['border' + d + 'Style'] !== 'none' && !clear(c['border' + d + 'Color'])) || c.boxShadow !== 'none';
  });
  const round = (b) => {
    const c = getComputedStyle(b);
    const [x, y = x] = c.borderTopLeftRadius.split(' ').map(px);
    const half = b.clientHeight / 2 - 0.5;
    return x - px(c.borderLeftWidth) >= half && y - px(c.borderTopWidth) >= half;
  };
  const tall = (b) => { const a = getComputedStyle(b, '::after'); return Math.max(b.getBoundingClientRect().height, a.content !== 'none' && a.position === 'absolute' ? px(a.height) || 0 : 0); };
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, mid: (r.top + r.bottom) / 2, width: r.width }; };
  const row = [...s.querySelectorAll('.us-row')].filter(shown).find((r) => r.querySelector('.us-row-n')?.textContent.trim() === 'Level');
  const line = row?.querySelector('.us-row-s');
  const seg = row?.querySelector('[role=radiogroup]');
  const buttons = [...(row?.querySelectorAll('button') ?? [])].filter(shown);
  // An ink as painted over every ground behind it, whatever way its colour is written, and how far it stands off them.
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const over = (tones) => { for (const c of ['#fff', ...tones]) { pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); } return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const grounds = (e) => { const tones = []; for (let at = e; at; at = at.parentElement) tones.unshift(getComputedStyle(at).backgroundColor); return tones; };
  const token = (name) => { const i = document.createElement('i'); i.style.color = 'var(' + name + ')'; row.append(i); const c = getComputedStyle(i).color; i.remove(); return c; };
  const light = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const tokens = ['--u-fault', '--u-text', '--u-text-2'].map((name) => [name, token(name)]);
  const ink = (e) => {
    if (!e) return null;
    const under = grounds(e);
    const c = over([...under, getComputedStyle(e).color]);
    const [a, b] = [light(c), light(over(under))].sort((x, y) => y - x);
    return { of: tokens.find(([, t]) => over([...under, t]).join() === c.join())?.[0] ?? c.join(), ratio: Math.round(((a + 0.05) / (b + 0.05)) * 10) / 10 };
  };
  return {
    inks: { line: ink(line), choices: seg ? buttons.map(ink) : [] },
    words: s.innerText,
    line: line?.textContent.replace(/[\\u2066-\\u2069]/g, '').trim() ?? null,
    lines: line ? Math.round(line.getBoundingClientRect().height / px(getComputedStyle(line).lineHeight)) : 0,
    choices: seg ? buttons.map((b) => b.textContent.trim() + (b.getAttribute('aria-checked') === 'true' ? '*' : '')) : null,
    filled: seg ? buttons.filter((b) => !clear(getComputedStyle(b).backgroundColor)).map((b) => b.textContent.trim()) : [],
    stops: seg ? buttons.map((b) => b.tabIndex) : null,
    presses: seg ? [] : buttons.map((b) => b.textContent.trim()),
    scopes: s.querySelectorAll('ul[aria-label^="What "] li').length,
    sideways: document.documentElement.scrollWidth - innerWidth,
    off: all.filter((e) => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 0.5 || r.left < -0.5; }).length,
    cut: all.filter((e) => e.scrollWidth - e.clientWidth > 1 && getComputedStyle(e).overflowX !== 'visible' && e.clientWidth > 1).map((e) => e.className || e.tagName).join(', '),
    square: [...(seg ? [seg] : []), ...buttons].filter((b) => !round(b)).map((b) => b.textContent.trim()).join(', '),
    tall: Math.min(...buttons.map(tall)),
    wide: Math.min(...buttons.map((b) => b.getBoundingClientRect().width)),
    lined: outlined.map((e) => e.className || e.tagName).join(', '),
    at: { row: box(row), words: box(row?.querySelector('.us-row-t')), end: box(row?.querySelector('.us-row-e')), seg: box(seg) },
  };
})()`;

/** What Chrome tells a screen reader of the choice: its role, name and description, or null with no choice drawn. */
async function told(app) {
  const { result } = await app.send("Runtime.evaluate", { expression: `document.querySelector(${J(`${CAN} [role=radiogroup]`)})` });
  if (!result.objectId) return null;
  const { nodes } = await app.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  const [n] = nodes;
  return { role: n.role?.value, name: n.name?.value, description: (n.description?.value ?? "").replace(/[\u2066-\u2069]/g, "").trim() };
}
async function picture(app, name, tag) {
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}-${tag}.png`), Buffer.from(data, "base64"));
  taken++;
}
const verdict = (name, tag, bad, ok) => {
  notes.push(`${name}-${tag}: ${bad.length ? `NOT AS ASKED ${bad.join("; ")}` : `ok, ${ok}`}`);
  if (bad.length) missed.push(`${name}-${tag}: ${bad.join("; ")}`);
};

/** The page's Can do, pictured with nothing focused and held to what is asked of it. */
async function shot(app, name, tag, { line, choices = null, presses = [], scopes, finger, phone }) {
  await app.run(`(document.activeElement?.blur?.(), document.querySelector(${J(CAN)}).scrollIntoView({ block: 'center' }), true)`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await sleep(500);
  const seen = await app.run(SEEN);
  const heard = await told(app);
  await picture(app, name, tag);
  const { inks } = seen;
  const none = !!choices && !choices.some((c) => c.endsWith("*"));
  const { row, words, end, seg } = seen.at;
  const bad = [
    ...(seen.line === line ? [] : [`says ${J(seen.line)}`]),
    ...(J(seen.choices) === J(choices) ? [] : [`choices ${J(seen.choices)}`]),
    ...(J(seen.filled) === J((choices ?? []).filter((c) => c.endsWith("*")).map((c) => c.slice(0, -1))) ? [] : [`drawn as taken: ${J(seen.filled)}`]),
    ...(J(seen.presses) === J(presses) ? [] : [`buttons ${J(seen.presses)}`]),
    ...((inks.line?.of ?? null) === (line ? "--u-text-2" : null) ? [] : [`the notice in ${J(inks.line)}`]),
    ...(!choices || inks.choices.every((i, at) => i.of === (none || choices[at].endsWith("*") ? "--u-text" : "--u-text-2")) ? [] : [`the choice in ${J(inks.choices)}`]),
    ...([inks.line, ...inks.choices].every((i) => !i || i.ratio >= 4.5) ? [] : [`hard to read: ${J(inks)}`]),
    ...(J(heard) === J(choices ? { role: "radiogroup", name: "Level", description: line ?? "" } : null) ? [] : [`told as ${J(heard)}`]),
    ...(seen.scopes > 0 === scopes ? [] : [`${seen.scopes} lines of what it lets agents do`]),
    ...(seen.sideways > 0 || seen.off ? [`sideways ${seen.sideways}px, ${seen.off} parts past the edge`] : []),
    ...(seen.cut ? [`cut: ${seen.cut}`] : []),
    ...(seen.square ? [`no pill: ${seen.square}`] : []),
    ...(finger && (seen.tall < 44 || seen.wide < 44) ? [`${seen.wide}x${seen.tall}px for a finger`] : []),
    ...(seen.lined ? [`outlined: ${seen.lined}`] : []),
    // Beside its words, level with their middle and clear of them; on the phone the choice is under them, the row's width.
    ...(phone && seg
      ? [...(end.top >= words.bottom ? [] : ["the choice is not under its words"]), ...(Math.abs(seg.width - row.width) <= 1 ? [] : [`the choice is ${seg.width} of ${row.width}px wide`])]
      : [...(Math.abs(end.mid - words.mid) <= 1 ? [] : [`${(end.mid - words.mid).toFixed(1)}px off its words' middle`]), ...(end.left >= words.right ? [] : ["over its words"])]),
  ];
  verdict(name, tag, bad, `${seen.lines} lines of notice, row ${Math.round(row.bottom - row.top)}px, words ${Math.round(words.width)}px, target ${Math.round(seen.wide)}x${Math.round(seen.tall)}px, ink off its ground ${[inks.line, ...inks.choices].map((i) => (i ? `${i.of} ${i.ratio}` : "-")).join(", ")}, described as ${J(heard?.description ?? null)}`);
}

/** The mouse over Standard while neither is taken: a tone under it alone, both words still easy to read, neither taken. */
async function hovered(app, tag) {
  const at = await app.run(`(() => { const r = document.querySelector(${J(`${CAN} [role=radiogroup] button`)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await sleep(300);
  const { choices, filled, inks, square, lined } = await app.run(SEEN);
  await picture(app, "dropped-hover", tag);
  const bad = [
    ...((await app.run("matchMedia('(hover: hover)').matches")) ? [] : ["this Chrome has no mouse that hovers"]),
    ...(J(choices) === J(["Standard", "Admin"]) ? [] : [`choices ${J(choices)}`]),
    ...(J(filled) === J(["Standard"]) ? [] : [`toned: ${J(filled)}`]),
    ...(inks.choices.every((i) => i.of === "--u-text" && i.ratio >= 4.5) ? [] : [`the choice in ${J(inks.choices)}`]),
    ...(square ? [`no pill: ${square}`] : []),
    ...(lined ? [`outlined: ${lined}`] : []),
  ];
  verdict("dropped-hover", tag, bad, `a tone under Standard alone, neither taken, ink off its ground ${inks.choices.map((i) => i.ratio).join(", ")}`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await sleep(200);
}

/** The app opened anew in `mode` on a profile's own page, its Can do drawn from the hub's own catalog. */
async function profilePage(app, mode, path, ready) {
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until(`(document.querySelector(${J(CAN)})?.innerText ?? '').includes(${J(ready)})`, 20_000);
}
async function key(app, name, code, text) {
  const k = { key: name, code: name === " " ? "Space" : name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
  await app.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...k, ...(text ? { text, unmodifiedText: text } : {}) });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
  await sleep(80);
}
/** Which of the choice's buttons has the focus, or "". */
const onChoice = (app) => app.run(`(() => { const a = document.activeElement; return a?.closest(${J(`${CAN} [role=radiogroup]`)}) ? a.textContent.trim() : ''; })()`);
const settled = (app) => app.until(`(() => { const s = ${SHEET}; return !!s && s.getAnimations().every((a) => a.playState !== 'running'); })()`, 5000);
const closed = (app) => app.until("!document.querySelector('.u-sheet')", 5000);
/** The confirm asked for is up, by its title; else what is there instead. */
async function asks(app, title) {
  const up = await until(async () => String(await sheetText(app)).includes(title), 3000);
  if (up) await settled(app);
  return up ? "" : J(String(await sheetText(app)).slice(0, 120));
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  let app, node;
  try {
    app = await openApp({ width, height, plugins: BEFORE, restartable: true, listen: true, hover: !finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LINE });
    // The page is left first, so its line is not dialled while the hub is away.
    await app.send("Page.navigate", { url: "about:blank" });
    node = await liveNode(app);
    const made = {};
    for (const [integration_id, slug, name, capability_tier] of [["opentofu", "work", "Work", "read_only"], ["opentofu", "lab", "Lab", "standard"], ["rippling", "work", "Work", "read_only"]]) {
      const kept = cmd(app.hub, "integration.connect", { integration_id, default_node: node.id });
      const added = cmd(app.hub, "integration.profile_add", { integration_id, name, slug, capability_tier });
      const id = createdId(added);
      if (!id || levelNow(app, id) !== capability_tier) throw new Error(`no ${integration_id} profile at ${capability_tier}: ${J(kept)} ${J(added)}`);
      execFileSync(HUB, ["cmd", "hub.integration_profile_checked", J({ profile: id, auth_state: "ok" }), "--as-hub", "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"] });
      made[`${integration_id}/${slug}`] = id;
    }
    await app.restartHub(undefined, { PILL_HUB_PLUGINS: SHIPPED });
    const refused = cmd(app.hub, "integration.profile_add", { integration_id: "opentofu", name: "New", slug: "new", capability_tier: "read_only" });
    if (createdId(refused)) missed.push(`${view}: the hub still offers Read-only for OpenTofu: the profile is no legacy one`);
    const work = made["opentofu/work"];

    for (const mode of MODES) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      const phone = view === "phone";
      try {
        await profilePage(app, mode, ["opentofu", "work"], CHOOSE);
        const stops = (await app.run(SEEN)).stops;
        await shot(app, "dropped-several", tag, { line: CHOOSE, choices: ["Standard", "Admin"], scopes: false, finger, phone });
        if (!finger) await hovered(app, tag);

        /** Called off by `how`: nothing was sent, the hub's row is as it was, and neither choice is taken. */
        const untouched = async (how) => {
          await closed(app);
          await sleep(300);
          const went = await app.run("globalThis.__sent");
          const { choices } = await app.run(SEEN);
          const bad = [...(went.length ? [`sent ${J(went)}`] : []), ...(levelNow(app, work) === "read_only" ? [] : [`the profile is at ${levelNow(app, work)}`]), ...(J(choices) === J(["Standard", "Admin"]) ? [] : [`choices ${J(choices)}`])];
          verdict(how, tag, bad, "nothing sent, still at read_only, neither choice taken");
        };
        // By keyboard: from the page's top, Tab alone comes to the choice.
        await app.run("(document.activeElement?.blur?.(), getSelection()?.removeAllRanges(), true)");
        let tabs = 0;
        while (tabs < 120 && !(await onChoice(app))) {
          await key(app, "Tab", 9);
          tabs++;
        }
        const first = await onChoice(app);
        if (!first) missed.push(`${tag}: ${tabs} Tabs never reach the choice (tabindex ${J(stops)})`);
        else {
          await key(app, "Enter", 13, "\r");
          await sleep(300);
          const entered = (await app.run(`!!${SHEET}`)) ? "Enter opens the confirm" : "Enter does nothing (the kit's radio: Space and the arrows choose)";
          if (await app.run(`!!${SHEET}`)) {
            await key(app, "Escape", 27);
            await untouched("Enter, then Escape");
          }
          await key(app, " ", 32, " ");
          const other = await asks(app, "Raise Work to Standard?");
          if (other) missed.push(`${tag}: Space on ${first} asks ${other}`);
          await key(app, "Escape", 27);
          await untouched("Space, then Escape");
          const back = await until(() => onChoice(app), 3000);
          await key(app, "ArrowRight", 39);
          const admin = await asks(app, "Raise Work to Admin?");
          if (admin) missed.push(`${tag}: the arrow from ${J(back)} asks ${admin}`);
          await key(app, "Escape", 27);
          await untouched("the arrow, then Escape");
          notes.push(`${tag}: tabindex ${J(stops)}, ${tabs} Tabs to ${first}; ${entered}; the focus back on ${J(back)} after Escape`);
        }

        // By pointer: each choice asks for its own level, twice over for the one called off.
        for (const [to, name] of [["Standard", ""], ["Admin", ""], ["Standard", "dropped-confirm"]]) {
          await press(app, new RegExp(`^${to}$`), CAN);
          const other = await asks(app, `Raise Work to ${to}?`);
          if (other) missed.push(`${tag}: a press on ${to} asks ${other}`);
          if (name) {
            await sleep(400);
            await picture(app, name, tag);
            const words = String(await sheetText(app));
            verdict(name, tag, words.includes("OpenTofu must grant more, so Work signs in again.") && words.includes("Sign in again") ? [] : [J(words)], "asks first");
          } else {
            await press(app, /^Cancel$/);
            await untouched(`${to}, then Cancel`);
          }
        }
        await press(app, /^Sign in again$/);
        await until(async () => { const t = String(await sheetText(app)); return t && !t.includes("Raise Work to"); }, 5000);
        const sheet = String(await sheetText(app)).replace(/\s+/g, " ");
        // The sheet of a tool with nothing to sign in to never says a level: that the raise is not asked twice is held here.
        const ok = sheet.includes("Sign in to OpenTofu again") && !sheet.includes("Agents cannot use") && levelNow(app, work) === "read_only";
        verdict("sign-in", tag, ok ? [] : [`the profile is at ${levelNow(app, work)}: ${J(sheet.slice(0, 200))}`], `opens without asking to raise again, the profile still at read_only: ${J(sheet.slice(0, 160))}`);

        await profilePage(app, mode, ["opentofu", "lab"], "Standard");
        await shot(app, "offered", tag, { line: null, choices: ["Standard*", "Admin"], scopes: true, finger, phone });
        await profilePage(app, mode, ["rippling", "work"], RAISE);
        await shot(app, "dropped-one", tag, { line: RAISE, presses: ["Raise to Standard"], scopes: false, finger, phone });
      } catch (e) {
        missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    notes.push(`${view}: ${errors.length} console or page errors`);
    if (errors.length) missed.push(`${view}: the page said ${J([...new Set(errors)].slice(0, 6))}`);
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await node?.stop().catch((e) => missed.push(`${view}: the node was not stopped: ${String(e.message ?? e).slice(0, 300)}`));
    await app?.close();
  }
}
const due = MODES.length * VIEWS.reduce((n, [, , , finger]) => n + (finger ? 4 : 5), 0);
if (taken !== due) missed.push(`${taken} pictures of ${due}`);
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n\n${missed.length ? `not as asked:\n  ${missed.join("\n  ")}` : "every picture as asked"}\n`);
console.log(notes.join("\n"));
console.log(`shots: ${taken} taken in ${out}${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}` : ""}`);
process.exitCode = missed.length ? 1 : 0;
