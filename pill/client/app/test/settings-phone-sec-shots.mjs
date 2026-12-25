// Pictures of the Settings pages drawn as a ledger (Models, Voice, Devices) and of what Settings says when the hub
// refuses, each measured, and beside it the same state on another build when one is given (`before`).
//   Sections are spaced by margins on every frame, never by the column's gap (0): 36 on the desk and the tablet
//   (settings-lineless.css), 32 on the phone (settings-surfaces.css), less after a page's own first sentence.
//   On the phone what a section's name stands over, a list's panel or a control, is 8 under it (`rooms`).
//   Pages: Models, a harness's page, Model prices, Voice, Devices (each a `.u-set-col` of `.u-set-sec`s), pictured at
//   every size; their subpages (adding a provider, a provider, pill-router, connecting it, Naming threads,
//   Transcription, its Cloud side, Vocabulary, a device, Pair a device, Connections) measured at every size and
//   pictured on the phone. Each page is known by the title it shows: a subpage the demo does not draw, or answers with
//   another page (pill-router with none connected goes to Models), is said as SKIP, never counted as ok.
//   Then refusals, at every size: Vocabulary refusing a term (the hub's own answer to one over its 120 characters), and
//   those said deeper than a section or outside such a column (`NESTED`), where the page's own command is answered by a
//   stand-in for the hub that refuses it. Each in the fault colour, with its room. Not drawn here, as the demo holds no
//   such state: signing out another device, a waiting device's Approve or Deny (Devices.tsx), a device code's sign-in, a
//   leased account's switch and removing a first sign-in (Auth.tsx).
//   Last, Connections with the hub's key changed, on the phone.
//   Model prices' one-line rows are as high as Models' on every frame.
//   Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Ink and Paper; the demo's realistic
//   seed.
//
// CHROME=… node test/settings-phone-sec-shots.mjs <folder> [<before>]
// `before`: a built app (a `dist` folder, such as main's) taken through the same states first. Its checks are not held
// against it; a page with no refusal on it must measure the same on both on the desk and the tablet.
// Writes <folder>/*.png (`-before` for the other build), manifest.json and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { rows } from "./deliverables-seed.mjs";
import { IN_USE, INSTALLED, REFUSED, RUNNER_COMING, overcommitted, pluginWorld, refuseAll, voiceWorld } from "./settings-refusal-world.mjs";

const J = JSON.stringify;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "shots");
const beforeDist = process.argv[3] ? resolve(process.argv[3]) : null;
// Background auto-compact, the one switch with no hint, is drawn only where the hub says it offers it (features.rs), as
// every hub now does. Asked for by name here, so its state is drawn whatever that list says.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "background_compaction" });
mkdirSync(out, { recursive: true });

const VIEWPORTS = [
  { name: "1440x900", tag: "desk", width: 1440, height: 900, finger: false },
  { name: "834x1194-coarse", tag: "tablet", width: 834, height: 1194, finger: true },
  { name: "390x844-coarse", tag: "phone", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];
const emulate = async (app, vp) => {
  await app.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", vp.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
};
const media = (app, vp) =>
  app.send("Emulation.setEmulatedMedia", {
    features: vp.finger
      ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }]
      : [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }],
  });

// ---------------------------------------------------------------- measures

/** The room a page gives each part of its column over it: none over the first, then by what it is and what it follows.
 *  A section is told by its name, any other part by its class (`.u-set-danger`; a refusal is `.q`). */
const roomOver = (phone, name, prev) => {
  if (prev === undefined) return 0;
  if (name === ".q") return 8;
  if (name.startsWith(".")) return 32;
  if (prev === ".u-set-lead") return phone ? 24 : 20;
  return phone ? 32 : 36;
};
/** The least and the most room under a name on the phone where words come first. */
const WORDS = [8, 24];
/** The page's column: each part's room over it (the first's from the column's content edge), the sections' own gap
 *  and margin, inside each section the room between its parts beyond their own margins (in the order drawn), and under
 *  each name the room to what it stands over. */
const MEASURE = `(() => {
  const r1 = (n) => Math.round(n * 10) / 10;
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).position !== 'absolute';
  const col = [...document.querySelectorAll('.us-page .u-set-col')].find((e) => e.getClientRects().length);
  if (!col) return null;
  const cs = getComputedStyle(col);
  const kids = [...col.children].filter(shown);
  const top0 = col.getBoundingClientRect().top + parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth);
  const steps = kids.map((k, i) => [k.classList.contains('u-set-sec') ? (k.querySelector(':scope > h2')?.textContent.trim() || 'section') : '.' + (k.classList[0] || k.tagName.toLowerCase()), r1(k.getBoundingClientRect().top - (i ? kids[i - 1].getBoundingClientRect().bottom : top0)), r1(parseFloat(getComputedStyle(k).marginTop) + (i ? parseFloat(getComputedStyle(kids[i - 1]).marginBottom) : 0))]);
  const secs = kids.filter((k) => k.classList.contains('u-set-sec'));
  const style = [...new Set(secs.map((s) => { const c = getComputedStyle(s); return c.rowGap + ' ' + c.marginTop; }))];
  const inner = [];
  for (const s of secs) {
    const parts = [...s.children].filter(shown).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i], q = parts[i - 1];
      inner.push(r1(p.getBoundingClientRect().top - q.getBoundingClientRect().bottom - parseFloat(getComputedStyle(p).marginTop) - parseFloat(getComputedStyle(q).marginBottom)));
    }
  }
  // Under each heading: from its hairline to the first words or control drawn (never a whole row's box, which starts there).
  const heads = secs.flatMap((s) => {
    const h2 = s.querySelector(':scope > h2');
    if (!h2) return [];
    const from = h2.getBoundingClientRect().bottom;
    const tops = [];
    const out = (e) => !e || !!e.closest('h2, .sr, .u-set-note') || !e.getClientRects().length;
    const w = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      if (!w.currentNode.data.trim() || out(w.currentNode.parentElement)) continue;
      const g = document.createRange();
      g.selectNodeContents(w.currentNode);
      for (const b of g.getClientRects()) if (b.width > 1 && b.height > 1) tops.push(b.top);
    }
    for (const e of s.querySelectorAll('input, textarea, .u-btn, .u-seg')) if (!out(e) && e.getBoundingClientRect().width > 1) tops.push(e.getBoundingClientRect().top);
    return tops.length ? [[h2.textContent.trim(), r1(Math.min(...tops) - from)]] : [];
  });
  // From a name's words (its box less the room it keeps under them) to what it stands over: a surface's edge, a
  // control's, or, where neither comes first, words.
  const rooms = secs.flatMap((s) => {
    const h2 = s.querySelector(':scope > h2');
    if (!h2) return [];
    const hs = getComputedStyle(h2);
    const from = h2.getBoundingClientRect().bottom - parseFloat(hs.paddingBottom) - parseFloat(hs.borderBottomWidth);
    const seen = (e) => e.getClientRects().length > 0 && e.getBoundingClientRect().width > 1 && !e.closest('h2, .sr, .u-sr, .u-set-note');
    const at = [];
    for (const e of s.querySelectorAll('*')) {
      if (!seen(e)) continue;
      const c = getComputedStyle(e);
      const drawn = e.matches('input, textarea, select, .u-btn, .u-seg, .u-switch') ? 'control' : !['rgba(0, 0, 0, 0)', 'transparent'].includes(c.backgroundColor) && c.position !== 'absolute' ? 'surface' : '';
      if (drawn) at.push([e.getBoundingClientRect().top, drawn]);
    }
    const w = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      if (!w.currentNode.data.trim() || !seen(w.currentNode.parentElement)) continue;
      const g = document.createRange();
      g.selectNodeContents(w.currentNode);
      for (const b of g.getClientRects()) if (b.width > 1 && b.height > 1) at.push([b.top, 'words']);
    }
    if (!at.length) return [];
    // What is drawn first; a surface or a control before the words that start with it.
    at.sort((a, b) => Math.round(a[0] - b[0]) || (a[1] === 'words') - (b[1] === 'words'));
    return [[h2.textContent.trim(), r1(at[0][0] - from), at[0][1]]];
  });
  return {
    heads,
    rooms,
    colGap: cs.rowGap,
    secs: secs.length,
    steps,
    style,
    innerMin: inner.length ? Math.min(...inner) : 0,
    innerMax: inner.length ? Math.max(...inner) : 0,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

/** The page's own title, as the shell shows it: what tells a page from one it was sent on to. */
const TITLE = `(document.querySelector('.us-page #us-t, .pjp .u-bar-t')?.textContent ?? '').trim()`;
/** The page's refusal, or its sheet's: what it stands in, its room under what is over it and over what comes next (or its
 *  part's end), whether it stands beside what it answers, how far its words start from the row's own (in a row), its
 *  colour, and the fault and hint colours to tell it by. `over`: what is over it, by its words. */
const REFUSAL = `[...document.querySelectorAll('.us-page .why, .pjp .why, .u-sheet .why')].find((e) => e.getClientRects().length && e.textContent.trim())`;
const WHY = `(() => {
  const r1 = (n) => Math.round(n * 10) / 10;
  const w = ${REFUSAL};
  if (!w) return null;
  const ink = (v) => { const p = document.createElement('i'); p.style.color = v; w.parentElement.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  // A refusal that is a row of its own (li.us-why) is measured from the row over it.
  let part = w;
  while (!part.previousElementSibling && part.parentElement) part = part.parentElement;
  const prev = part.previousElementSibling;
  const b = w.getBoundingClientRect(), up = prev.getBoundingClientRect();
  const name = w.parentElement.matches('li') ? w.parentElement.querySelector('.u-row-n, .u-toggle-n') : null;
  const next = w.nextElementSibling?.getBoundingClientRect().top ?? w.parentElement.getBoundingClientRect().bottom;
  return { words: w.textContent.trim(), over: prev.textContent.trim().slice(-60), in: [w.parentElement.tagName.toLowerCase(), ...w.parentElement.classList].join('.'), beside: b.top < up.bottom, gap: r1(b.top - up.bottom), under: r1(next - b.bottom), ...(name ? { fromWords: r1(b.left - name.getBoundingClientRect().left) } : {}), color: getComputedStyle(w).color, fault: ink('var(--u-fault)'), hint: ink('var(--u-text-2)'), role: w.getAttribute('role') };
})()`;
/** Every sentence of the page that is no refusal (`role="status"`, a hint, a lead) and yet in the fault colour, less
 *  those that say a fault by their own class. */
const RED = `(() => {
  const p = document.createElement('i'); p.style.color = 'var(--u-fault)'; document.querySelector('.us-page, .pjp').append(p); const fault = getComputedStyle(p).color; p.remove();
  return [...document.querySelectorAll(':is(.us-page, .pjp) :is(.q, .why, .u-set-lead, .u-set-none, .us-lead, .us-none, [role=status])')].filter((e) => e.getClientRects().length && e.getAttribute('role') !== 'alert' && !e.matches('.bad, .fault, .u-set-fail, .danger') && getComputedStyle(e).color === fault).map((e) => e.className + ': ' + e.textContent.trim().slice(0, 60));
})()`;
/** Auto-settle's sheet: where its title, each row's name and its refusal start, where its rows end, and Save's two sides. */
const EDGES = `(() => {
  const r1 = (n) => Math.round(n * 10) / 10;
  const sheet = document.querySelector('.us-sheet');
  const start = (e) => { const g = document.createRange(); g.selectNodeContents(e); return [e.textContent.trim(), r1(g.getBoundingClientRect().left)]; };
  const save = [...sheet.querySelectorAll('.u-sheet-f button')].at(-1).getBoundingClientRect();
  return {
    starts: [...sheet.querySelectorAll('h2, .us-row-n, .why')].map(start),
    ends: [...sheet.querySelectorAll('.us-row')].map((e) => r1(e.getBoundingClientRect().right)),
    save: [r1(save.left), r1(save.right)],
  };
})()`;
/** The one-line rows of the page's lists that end in no button: their heights, each once. */
const ROWS = `[...new Set([...document.querySelectorAll('.us-page .u-set-col .u-list > li')].filter((l) => l.getClientRects().length && l.querySelector(':scope > .u-row') && !l.querySelector('.u-row-s, .u-row .u-btn, .u-switch, .sel')).map((l) => Math.round(l.getBoundingClientRect().height * 10) / 10))]`;

const DIALOG = "[role=alertdialog]";

/** Every state on one build: what each measures, its pictures (`-before` when it is the other build) and what is wrong. */
async function pass(dist, isBefore) {
  const states = new Map();
  const skipped = [];
  const failures = [];
  const oneLine = {};
  const say = (line) => console.log(isBefore ? `before ${line}` : line);
  const app = await openApp({ realistic: true, width: 1440, height: 900, hover: true, ...(dist ? { dist } : {}) });
  try {
    await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
    const harness = await app.run(`(__pill.the().list({ kind: "harness" }) ?? []).map((k) => __pill.the().row("harness", k)?.name).filter(Boolean)[0] ?? null`);
    const device = await app.run(`__pill.the().status?.device ?? null`);
    if (!harness) failures.push("the demo has no harness: a harness's page not drawn");

    // A new query each time, so it is a load of its own: a hash-only navigation keeps the stand-ins the last state put in.
    let loads = 0;
    const open = async (vp, mode, hash, { col, ready }) => {
      await emulate(app, vp);
      await media(app, vp);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}${hash}` });
      const drawn = col ? ".us-page .u-set-col > .u-set-sec" : ".us-page .us-col, .pjp .pjs2";
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && [...document.querySelectorAll(${J(drawn)})].some((e) => e.getClientRects().length) && (${ready})`, 20_000);
      await still();
    };
    // Drawn once the page has stood still for 800 ms (rows arrive from the hub after the title).
    const still = async () => {
      const at = `JSON.stringify([${MEASURE}, document.querySelector('.us-page, .pjp')?.innerText.length])`;
      let last = await app.run(at);
      let since = Date.now();
      const end = Date.now() + 15_000;
      while (Date.now() - since < 800 && Date.now() < end) {
        await wait(100);
        const now = await app.run(at);
        if (now !== last) (last = now, (since = Date.now()));
      }
    };

    /** `does`: what is done on the page once it is drawn, before it is measured. `col`: false for a page with no `.u-set-col`. */
    const visit = async (vp, mode, page, hash, title, sub, { ready = "true", col = true, does, wants = { gap: 8 } } = {}) => {
      const tag = `${page}-${vp.tag}-${mode}`;
      const phone = vp.tag === "phone";
      try {
        await open(vp, mode, hash, { col, ready });
        const shows = await app.run(TITLE);
        if (!title.test(shows)) throw new Error(`the page shown is ${J(shows)}`);
      } catch (e) {
        if (sub) skipped.push(tag);
        else failures.push(`${tag}: not drawn (${e.message})`);
        say(`${sub ? "SKIP" : "FAIL"} ${tag}: not drawn (${e.message})`);
        return;
      }
      const failed = [];
      if (does) await does().catch((e) => failed.push(`not done: ${e.message}`));
      // A picture of each page; a subpage's on the phone alone, where the rules draw.
      const files = [];
      if (!sub || phone) {
        files.push(`phone-sec-${tag}${isBefore ? "-before" : ""}.png`);
        await app.shot(join(out, files[0]));
      }
      const got = await app.run(MEASURE);
      const why = await app.run(WHY);
      const red = await app.run(RED);
      if (red.length) failed.push(`in the fault colour and no refusal: ${red.join("; ")}`);
      if (wants.status) {
        // Refused, and said by the page's own sentence alone: the confirm closed (the hub answered) and nothing in red.
        const said = await app.run(`({ open: !!document.querySelector(${J(DIALOG)}), all: [...document.querySelectorAll('.us-page [role=status]')].filter((e) => e.getClientRects().length).map((e) => e.textContent.trim()), times: (document.querySelector('.us-page').innerText.match(/choose another model/gi) ?? []).length })`);
        if (said.open) failed.push("the confirm still open: not answered");
        if (why) failed.push(`a refusal said as well: ${J(why.words)}`);
        if (said.all.filter((t) => t === wants.status).length !== 1 || said.times !== 1) failed.push(`${J(wants.status)} said ${said.times} times, as a status ${J(said.all)}`);
      } else if (wants.quiet) {
        if (why) failed.push(`a refusal still said: ${J(why.words)}, under ${J(why.over)}`);
      } else if (does && !wants.none) {
        if (!why?.words) failed.push("no refusal said");
        else {
          if (why.role !== "alert") failed.push(`the refusal's role ${why.role}, not alert`);
          if (why.beside || Math.abs(why.gap - wants.gap) > 0.5) failed.push(`the refusal ${why.beside ? "beside" : `${why.gap} under`} what is over it, not ${wants.gap}`);
          if (wants.under !== undefined && Math.abs(why.under - wants.under) > 0.5) failed.push(`${why.under} under the refusal, not ${wants.under}`);
          if (why.fromWords !== undefined && Math.abs(why.fromWords) > 0.5) failed.push(`the refusal ${why.fromWords} from where its row's words start`);
          if (wants.in && !why.in.split(".").includes(wants.in)) failed.push(`the refusal in ${why.in}, not ${wants.in}`);
          if (wants.words && why.words !== wants.words) failed.push(`the refusal says ${J(why.words)}, not ${J(wants.words)}`);
          if (wants.over && !wants.over.test(why.over)) failed.push(`the refusal under ${J(why.over)}, not ${wants.over}`);
          if (why.color !== why.fault || why.color === why.hint) failed.push(`the refusal in ${why.color}, not the fault colour ${why.fault}`);
        }
      }
      if (wants.edges) {
        const at = await app.run(EDGES);
        if (Math.max(...at.starts.map(([, x]) => x)) - Math.min(...at.starts.map(([, x]) => x)) > 1) failed.push(`the sheet's words start apart: ${J(at.starts)}`);
        if (at.ends.some((x) => Math.abs(x - at.save[1]) > 1)) failed.push(`the sheet's rows end at ${J(at.ends)}, Save at ${at.save[1]}`);
        if (phone && Math.abs(at.starts[0][1] - at.save[0]) > 1) failed.push(`Save starts at ${at.save[0]}, the title at ${at.starts[0][1]}`);
      }
      if (col && !got) failed.push("no column measured");
      else if (got) {
        if (got.overflow) failed.push("the page overflows sideways");
        if (parseFloat(got.colGap) !== 0) failed.push(`the column's gap ${got.colGap}, not 0`);
        for (const st of got.style) if (parseFloat(st) !== 0) failed.push(`a section with a gap of its own: ${st}`);
        got.steps.forEach(([name, room], i) => {
          const want = roomOver(phone, name, got.steps[i - 1]?.[0]);
          if (Math.abs(room - want) > 1) failed.push(`${name}: ${room} over it, not ${want}`);
        });
        if (phone && (got.innerMin < -1 || got.innerMax > 1)) failed.push(`a section's parts ${got.innerMin}..${got.innerMax} apart beyond their own margins, not 0`);
        if (!(phone ? got.rooms : got.heads).length) failed.push("no section's name measured");
        // Under a name on the phone: 8 to a panel or a control, and to words 8 to 24 (their row has up to 16 of its own).
        if (phone) for (const [name, room, what] of got.rooms) if (what === "words" ? room < WORDS[0] - 0.5 || room > WORDS[1] + 0.5 : Math.abs(room - 8) > 0.5) failed.push(`${name}: ${room} from its name to its ${what}, not ${what === "words" ? WORDS.join(" to ") : 8}`);
      }
      if (page === "models" || page === "prices") {
        const rows = await app.run(ROWS);
        (oneLine[`${vp.tag}-${mode}`] ??= {})[page] = rows;
        if (page === "prices" && (rows.length !== 1 || rows[0] < 44 || J(rows) !== J(oneLine[`${vp.tag}-${mode}`].models))) failed.push(`one-line rows ${J(rows)} high, Models' ${J(oneLine[`${vp.tag}-${mode}`].models)}`);
      }
      states.set(tag, { page, hash, viewport: vp.name, theme: mode, files, refusal: !!does && !wants.none, got, why, failed });
      say(`${failed.length ? "FAIL" : "ok  "} ${tag}${why ? ` why ${J(why)}` : ""} ${J(got)}${failed.length ? `: ${failed.join("; ")}` : ""}`);
    };

    const press = async (re, root = ".us-page") => {
      const find = `[...document.querySelectorAll(${J(root)} + ' button')].find((b) => b.getClientRects().length && !b.disabled && ${re}.test(b.textContent.trim()))`;
      await app.until(`!!${find}`, 5_000);
      await app.run(`(${find}.click(), true)`);
      await wait(300);
    };
    const type = (sel, words) => app.run(`(() => { for (const i of document.querySelectorAll(${J(sel)})) if (!i.value) { i.value = ${J(words)}; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
    const flip = (re) => app.run(`([...document.querySelectorAll('.us-page .u-toggle')].find((t) => ${re}.test(t.textContent)).querySelector('.u-switch').click(), true)`);

    const PAGES = [
      ["models", "#/settings/models", /^Models$/],
      ...(harness ? [["harness", `#/settings/models/${harness}`, /^(?!Models$|Not found$)./]] : []),
      ["prices", "#/settings/models/prices", /^Model prices$/],
      ["voice", "#/settings/voice", /^Voice$/],
      ["devices", "#/settings/devices", /^Devices$/],
      ["provider-add", "#/settings/models/provider/add", /^Add provider$/, true],
      ["provider", "#/settings/models/provider/OpenRouter", /^OpenRouter$/, true],
      ["router", "#/settings/models/provider/router", /^pill-router$/, true],
      ["router-connect", "#/settings/models/provider/add/router", /^Connect pill-router$/, true],
      ["naming", "#/settings/models/naming", /^Naming threads$/, true],
      ["transcription", "#/settings/voice/transcription", /^Transcription$/, true],
      ["cloud", "#/settings/voice/transcription", /^Transcription$/, true, () => press(/^Cloud$/)],
      ["vocabulary", "#/settings/voice/vocabulary", /^Vocabulary$/, true],
      ...(device ? [["device", `#/settings/devices/${device}`, /^(?!Devices$|Not found$)./, true]] : []),
      ["pair", "#/settings/devices/pair", /^Pair a device$/, true],
      ["connections", "#/settings/devices/connections", /^Connections$/, true],
    ];
    for (const vp of VIEWPORTS) for (const mode of MODES) for (const [page, hash, title, sub, does] of PAGES) await visit(vp, mode, page, hash, title, !!sub, does ? { does, wants: { none: true } } : {});

    // Vocabulary refusing a term: the hub's own answer to one over its 120 characters (proto's TERM_MOST), typed and sent
    // as a person does. Nothing is kept, so each pass starts the same.
    const refuse = async () => {
      await app.run(`(() => { const i = document.querySelector('.us-page .u-set-vadd input[aria-label="Term"]'); i.value = 'Kubernetes '.repeat(12).trim(); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await app.until(`!document.querySelector('.us-page .u-set-vadd button[type=submit]').disabled`, 5_000);
      await app.run(`(() => { document.querySelector('.us-page .u-set-vadd button[type=submit]').click(); return true; })()`);
      await app.until(`!!document.querySelector('.us-page .u-set-sec > .why')?.textContent.trim()`, 15_000).catch(() => null);
      await wait(400);
    };
    for (const vp of VIEWPORTS) for (const mode of MODES) await visit(vp, mode, "refused", "#/settings/voice/vocabulary", /^Vocabulary$/, false, { ready: `!!document.querySelector('.us-page .u-set-vadd')`, does: refuse });

    // The rest of the places a refusal stands: the page driven as a person does, its command answered by a stand-in for
    // the hub that refuses it (the hub's own refusals need states the demo does not hold). Nothing is sent, so nothing is
    // kept. A command only: a read (`c.read`) is refused where a state says so. A voice model on the hub, a plugin's
    // checked file and an overcommitted machine are settings-refusal-world.mjs's.
    const IN_USE_MEANWHILE = { inUse: false, taken: { inUse: true }, reason: IN_USE };
    const TRANSCRIPTION = ["#/settings/voice/transcription", /^Transcription$/];
    const NESTED = [
      ["refused-cloud", ...TRANSCRIPTION, { in: "u-set-form", gap: 8 }, async () => { await press(/^Cloud$/); await type(".us-page .u-set-form input", "example-1"); await wait(200); await press(/^(Save|Use this provider)$/); }],
      ["refused-import", "#/settings/voice/vocabulary", /^Vocabulary$/, { in: "u-set-vimp", gap: 8 }, async () => { await press(/^Import/); await type(".us-page .u-set-vimp textarea", "Kubernetes,k8s,"); await wait(200); await press(/^Import$/, ".us-page .u-set-vimp"); }],
      ["refused-pair", "#/settings/devices/pair", /^Pair a device$/, { in: "u-set-lack", gap: 8 }, async () => { await app.run(`(() => { const s = document.querySelector('.us-page .u-set-choice select'); s.value = 'relay'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await press(/^Turn on relay$/); }],
      // Its own two sentences whole, their last stop with them.
      ["refused-install", "#/settings/models", /^Models$/, { in: "u-set-install", gap: 0, under: 8, words: REFUSED }, () => press(/^Install$/)],
      // A voice model's own page: each refusal under what was pressed, in that button's own words.
      ["refused-voice-use", ...TRANSCRIPTION, { in: "u-set-foot", gap: 8, words: "Not changed", over: /^Use$/ }, async () => { await voiceWorld(app); await press(/^Use$/); }],
      ["refused-voice-model", ...TRANSCRIPTION, { in: "u-set-col", gap: 8, words: "Not removed", over: /^Remove / }, async () => { await voiceWorld(app); await press(/^Remove /); await press(/^Remove$/, DIALOG); }],
      // Put in use elsewhere meanwhile: what stands in Remove's place says why, once, and no refusal repeats it.
      ["refused-voice-in-use", ...TRANSCRIPTION, { status: "In use. To remove it, choose another model first." }, async () => { await voiceWorld(app, IN_USE_MEANWHILE); await press(/^Remove /); await press(/^Remove$/, DIALOG); }],
      // Then another model chosen elsewhere: Remove is back, its old refusal not with it.
      ["voice-freed", ...TRANSCRIPTION, { quiet: true }, async () => { await voiceWorld(app, IN_USE_MEANWHILE); await press(/^Remove /); await press(/^Remove$/, DIALOG); await app.until(`/choose another model/i.test(document.querySelector('.us-page').innerText) && !document.querySelector(${J(DIALOG)})`, 5_000); await wait(400); await app.run(`window.__voice.set({ inUse: false })`); }],
      ["refused-voice-runner", ...TRANSCRIPTION, { in: "u-set-sec", gap: 8, words: "Not changed" }, async () => { await voiceWorld(app, { model: RUNNER_COMING }); await press(/^Cancel$/); }],
      // The download ends once Cancel is refused: the Runner row goes, and its refusal with it.
      ["voice-runner-done", ...TRANSCRIPTION, { quiet: true }, async () => { await voiceWorld(app, { model: RUNNER_COMING }); await press(/^Cancel$/); await app.until(`!!${REFUSAL}`, 5_000); await app.run(`window.__voice.set({ model: ${J(INSTALLED)} })`); }],
      // Turn off, refused, under the button on either tab.
      ["refused-off", ...TRANSCRIPTION, { in: "u-set-foot", gap: 8, words: "Not changed", over: /^Turn off$/ }, async () => { await voiceWorld(app, { inUse: true, page: "transcription" }); await press(/^Turn off$/); }],
      ["refused-off-cloud", ...TRANSCRIPTION, { in: "u-set-foot", gap: 8, words: "Not changed", over: /^Turn off$/ }, async () => { await voiceWorld(app, { inUse: true, page: "transcription" }); await press(/^Cloud$/); await press(/^Turn off$/); }],
      ...(harness
        ? [
            ["refused-source", "#/settings/models/codex", /^Codex$/, { in: "hx-src-b", gap: 12 }, () => press(/^Account$/, ".us-page .hx-seg")],
            ["refused-switch", "#/settings/models/claude-code", /^Claude Code$/, { in: "li", gap: 8, under: 8 }, () => flip(/^Code mode/)],
            // No hint, so its own room is over the refusal: 16 under it, or it reads as the next row's.
            ["refused-switch-plain", "#/settings/models/claude-code", /^Claude Code$/, { in: "li", gap: 0, under: 16 }, () => flip(/^Background auto-compact/)],
            ["refused-signout", "#/settings/models/claude-code", /^Claude Code$/, { in: "acx-acct", gap: 12 }, async () => { await press(/^Sign out$/); await press(/^Sign out$/, DIALOG); await press(/^Cancel$/, DIALOG); }],
            ["refused-remove", "#/settings/models/codex", /^Codex$/, { in: "u-set-danger", gap: 8 }, async () => { await press(/^Remove Codex$/); await press(/^Remove$/, DIALOG); await press(/^Cancel$/, DIALOG); }],
            // A longer name on the button: the refusal lands where it does under a short one.
            ["refused-remove-long", "#/settings/models/claude-code", /^Claude Code$/, { in: "u-set-danger", gap: 8 }, async () => { await press(/^Remove Claude Code$/); await press(/^Remove$/, DIALOG); await press(/^Cancel$/, DIALOG); }],
          ]
        : []),
      ["refused-model", "#/settings/models/provider/OpenRouter", /^OpenRouter$/, { in: "acx-models", gap: 8 }, async () => { await app.run(`(document.querySelector('.us-page .acx-models .acx-m .u-switch').click(), true)`); }],
    ];
    const refused = (act, wantsNone = false) => async () => {
      await app.run(refuseAll);
      await act();
      await app.until(`!!${REFUSAL}`, wantsNone ? 600 : 5_000).catch(() => null);
      await app.run(`(${REFUSAL}?.scrollIntoView({ block: 'center' }), true)`);
      await wait(400);
    };
    for (const vp of VIEWPORTS) for (const mode of MODES) for (const [page, hash, title, wants, act] of NESTED) await visit(vp, mode, page, hash, title, false, { wants, does: refused(act, !!wants.quiet) });

    // Settings' other pages, drawn in no such column.
    const git = rows(app.hub, "git_account")[0]?.id;
    if (!git) throw new Error("the demo holds no Git account");
    const set = (sel, value, root = ".us-page") => app.run(`(() => { const s = [...document.querySelectorAll(${J(root)} + ' ' + ${J(sel)})].find((e) => e.tagName !== 'SELECT' || [...e.options].some((o) => o.value === ${J(value)})); s.value = ${J(value)}; for (const e of ['input', 'change']) s.dispatchEvent(new Event(e, { bubbles: true })); return true; })()`);
    const settle = async () => { await set("select", "custom"); await app.until(`!!document.querySelector('.u-sheet .us-step-n')`, 5_000); };
    const machine = rows(app.hub, "node").find((n) => n.microvm?.available === true && n.vm?.enabled !== false)?.id;
    if (!machine) throw new Error("the demo holds no machine with an Isolated VM");
    const OTHER = [
      ["refused-memory", "#/settings/memory/search", /^Search memory$/, { in: "mmq", gap: 12 }, async () => { await app.run(`(__pill.the().read = () => Promise.reject(new Error(${J(REFUSED)})), true)`); await type(".us-page .mmqf input", "deploys"); await press(/^Search$/, ".us-page .mmqf"); }],
      // Its own check: more than a year.
      ["settle", "#/settings/general", /^General$/, { quiet: true, edges: true }, settle],
      ["refused-settle", "#/settings/general", /^General$/, { in: "u-sheet-b", gap: 8, words: "From 1 minute to 365 days", edges: true }, async () => { await settle(); await set("select", "days", ".u-sheet"); await set(".us-step-n", "999", ".u-sheet"); await press(/^Save$/, ".u-sheet"); }],
      // Under a section's own buttons: Add plugin, and Fit to this machine.
      ["refused-plugin", "#/settings/integrations", /^Integrations$/, { gap: 8, words: REFUSED, over: /^Add plugin$/ }, async () => { await pluginWorld(app); await press(/^Add plugin$/, ".us-page .um-int-add-out"); }],
      ["refused-fit", "#/settings/places", /^Places$/, { in: "us-sec", gap: 8, over: /^Fit to this machine$/ }, async () => { await overcommitted(app, machine); await press(/^Fit to this machine$/); }],
      ["refused-git", "#/settings/integrations", /^Integrations$/, { in: "us-danger", gap: 8 }, async () => {
        // An account's own page, at its address: Integrations draws no row that opens it.
        await app.run(`(location.hash = ${J(`#/settings/integrations/git/${git}`)}, true)`);
        await press(/^Remove /); await press(/^Remove$/, DIALOG); await press(/^Cancel$/, DIALOG);
      }],
      ["refused-project", `#/settings/projects/${app.world.projects[0]}`, /./, { gap: 8 }, async () => { await press(/^Stop$/, ".pjp"); await press(/^Stop/, DIALOG); await press(/^Cancel$/, DIALOG); }],
    ];
    for (const vp of VIEWPORTS) for (const mode of MODES) for (const [page, hash, title, wants, act] of OTHER) await visit(vp, mode, page, hash, title, false, { col: false, wants, does: refused(act, !!wants.quiet) });

    // The hub's key changed, the real way (hub-key-changed-more-shots.mjs): the kept key put back as another hub's, then
    // loaded again. Last, as the line is held from then on. Nothing of `pill.hub` is printed.
    await app.run(`(() => { const c = JSON.parse(localStorage.getItem('pill.hub')); c.keys = { ...c.keys, hub: 'hpk_ffffffffffffffffffff' }; localStorage.setItem('pill.hub', JSON.stringify(c)); return true; })()`);
    for (const mode of MODES) await visit(VIEWPORTS[2], mode, "key-changed", "#/settings/devices/connections", /^Connections$/, false, { ready: `!!document.querySelector('.us-page .dcx-key .dcx-kw')` });
    if (skipped.length) say(`SKIP ${skipped.length}: ${skipped.join(", ")}`);
  } finally {
    await app.close();
  }
  return { states, failures };
}

const [now, was] = await Promise.all([pass(null, false), beforeDist ? pass(beforeDist, true) : null]);
const failures = [...now.failures];
for (const [tag, s] of now.states) {
  const b = was?.states.get(tag);
  if (was && !b) s.failed.push("the build before did not draw it");
  if (b && !s.refusal && !tag.includes("-phone-") && J(b.got) !== J(s.got)) s.failed.push(`changed from ${J(b.got)}`);
  for (const w of s.failed) failures.push(`${tag}: ${w}`);
}
const manifest = [...now.states].map(([tag, s]) => ({ tag, ...s, before: was?.states.get(tag) ?? null }));
writeFileSync(join(out, "manifest.json"), J(manifest, null, 2));
const rooms = (s) => (s?.got?.rooms ?? []).map(([name, r, what]) => `${name} ${r}${what === "words" ? " (words)" : ""}`).join(", ");
const steps = (s) => (s?.got?.steps ?? []).map(([, r]) => r).join(" ");
const said = (s) => (s?.why ? `${s.why.words}: ${s.why.beside ? "beside" : s.why.gap} over, ${s.why.under} under, ${s.why.color === s.why.fault ? "fault" : "grey"}` : "");
const md = [
  "| page | viewport | theme | room over each part, before | after | under each name, before | after | refusal, before | after |",
  "|---|---|---|---|---|---|---|---|---|",
  ...manifest.map((m) => `| ${m.page} | ${m.viewport} | ${m.theme} | ${steps(m.before)} | ${steps(m)} | ${rooms(m.before)} | ${rooms(m)} | ${said(m.before)} | ${said(m)} |`),
];
writeFileSync(join(out, "manifest.md"), md.join("\n") + "\n");
console.log(failures.length ? `\n${failures.length} failed:\n${failures.join("\n")}` : `\nall ${manifest.length} states ok`);
process.exit(failures.length ? 1 : 0);
