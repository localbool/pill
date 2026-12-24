// Wave N11 follow-up, Quick review in the ⌘K palette, pressed for real in Chrome on the running app and pictured for the
// UI gate's visual pass and the owner's sign-off: Desktop (1440x900, a mouse), Tablet (834x1194, a finger) and Phone
// (390x844, a finger), Dark and Light.
//   - Desktop: the empty open on the Inbox (Quick review, row 1, `3 waiting`), on a thread (after the thread's own, right
//     above Jump to next waiting Ask, inside the 7-row cut), the words "quick" (Quick review first); then Quick review
//     pressed: the `1 / 3` bar on a multi-part ask whose yes or no rows carry the 1 and 2 keycaps, and the keycaps moved
//     to the second question as its heading takes the focus (M5).
//   - Tablet and Phone: the palette (the phone's full-screen sheet) on the Inbox, Quick review with its count, every row
//     44px or more, no key caps.
// Not a unit test:
//
//   CHROME=… node test/n11-palette-shots.mjs <folder> [--dist <built app>]
//
// Writes <folder>/png/*.png and <folder>/notes.json (what each shot measured, and anything missed); exits 1 on a miss.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PHONE_MAX, openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const args = process.argv.slice(2);
const distAt = args.indexOf("--dist");
const dist = distAt >= 0 ? resolve(args[distAt + 1]) : "";
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "n11-palette-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

function raise(hub, thread, title, parts) {
  cmd(hub, "ask.raise", { title, context: "The launch needs these settled before Friday.", parts }, thread);
  const id = rows(hub, "ask").find((a) => a.title === title && a.state === "open")?.id;
  if (!id) throw new Error(`${title}: not raised`);
  return id;
}
const DAY = [{ id: "day", kind: "choice", question: "Which day do we ship?", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }, { id: "tue", label: "Tuesday", consequence: "After the review." }], recommended: "fri" }];
const HALL = [
  { id: "go", kind: "approve", action: "Book the hall", does: "Holds the date.", where: "The old hall", undo: "Cancel by the 20th." },
  { id: "pay", kind: "approve", action: "Pay the deposit", does: "Pays the hall's deposit.", where: "The hall's invoice", undo: "Refundable until the 30th." },
];

const OPEN = `!!document.querySelector('.srw .pcm')`;
const FIELD = `document.querySelector('.srw .pcm input')`;
const READ = `(() => {
  const box = document.querySelector('.srw .pal, .srw .srp');
  const r = box.getBoundingClientRect();
  const groups = [...box.querySelectorAll('.res .rg')].map((g) => ({
    name: g.querySelector('.rgl')?.textContent.trim() ?? '',
    rows: [...g.querySelectorAll('.rr')].map((row) => ({
      name: row.querySelector('.rn')?.childNodes[0]?.textContent.trim() ?? row.textContent.trim(),
      token: row.querySelector('.pat, .ra')?.textContent.trim() ?? '',
      icon: row.querySelector('use')?.getAttribute('href') ?? '',
      h: Math.round(row.getBoundingClientRect().height),
      kbd: [...row.querySelectorAll('.u-kbd')].some((k) => getComputedStyle(k).display !== 'none' && k.getBoundingClientRect().width > 0),
    })),
  }));
  return {
    pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
    mode: document.documentElement.dataset.mode,
    sheet: !!document.querySelector('.srw .srp'),
    box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    inside: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
    groups,
    words: box.innerText,
  };
})()`;

async function key(app, k, { code = k, keyCode = 0, modifiers = 0, text } = {}) {
  await app.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {}) });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
const escape = (app) => key(app, "Escape", { code: "Escape", keyCode: 27 });
async function openPalette(app) {
  await key(app, "k", { code: "KeyK", keyCode: 75, modifiers: 2 });
  await app.until(OPEN, 10_000);
  await app.until(`[...document.querySelectorAll('.srw .rgl')].some((l) => l.textContent.trim() === 'Actions')`, 10_000);
  await wait(300);
  await app.run(`(${FIELD}?.focus(), true)`);
}
async function closePalette(app) {
  for (let i = 0; i < 3 && (await app.run(OPEN)); i++) {
    await app.run(`(${FIELD}?.focus(), true)`);
    await escape(app);
    await wait(250);
  }
}
async function type(app, words) {
  await app.run(`(${FIELD}?.focus(), true)`);
  await app.send("Input.insertText", { text: words });
  await app.until(`${FIELD}?.value === ${J(words)}`, 5_000);
  await wait(300);
}
const pressRow = (app, name) => app.run(`(() => { const row = [...document.querySelectorAll('.srw .res .rr')].find((r) => r.querySelector('.rn')?.childNodes[0]?.textContent.trim() === ${J(name)}); if (!row) return false; row.click(); return true; })()`);
const actionsOf = (m) => m.groups.find((g) => g.name === "Actions")?.rows ?? [];

const taken = [];
const missed = [];
const notes = [];
const check = (ok, what) => void (ok || missed.push(what));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    // A project of its own: its Inbox holds these three asks alone, newest first (the multi-part one).
    const project = made(cmd(app.hub, "project.create", { name: "Launch week" }));
    const thread = made(cmd(app.hub, "thread.create", { project, title: "Launch plan" }));
    const venue = made(cmd(app.hub, "thread.create", { project, title: "Venue shortlist" }));
    if (!project || !thread || !venue) throw new Error("the world was not made");
    raise(app.hub, venue, "Pick the venue day", DAY);
    raise(app.hub, thread, "Pick the release day", DAY);
    const hall = raise(app.hub, thread, "Book and pay for the hall", HALL);

    for (const mode of ["ink", "paper"]) {
      const dark = mode === "ink" ? "dark" : "light";
      const where = `${view} ${dark}`;
      const tag = (what) => `n11-${what}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${dark}`;
      const shoot = async (what, m) => {
        const file = join(out, `${tag(what)}.png`);
        await app.shot(file);
        taken.push(file);
        if (m) notes.push({ shot: tag(what), ...m, words: undefined });
      };
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.scr')`, 45_000);
      await app.run(`(localStorage.setItem('pill.theme', ${J(dark)}), true)`);
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(150);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/p/${project}/needs` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 45_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await wait(900);

      // ---- 1. the empty open on the Inbox
      try {
        await openPalette(app);
        const m = await app.run(READ);
        await shoot("inbox-empty", m);
        const a = actionsOf(m);
        check(a[0]?.name === "Quick review", `${where}: Quick review is row 1 on the Inbox (${J(a.map((r) => r.name))})`);
        check(a[0]?.token === "3 waiting", `${where}: its token says 3 waiting (${a[0]?.token})`);
        check(/i-ask/.test(a[0]?.icon ?? ""), `${where}: the ask icon (${a[0]?.icon})`);
        check(m.inside, `${where}: the palette runs off the screen ${J(m.box)}`);
        check(!/\u00b7/.test(m.words) && !/review queue/i.test(m.words), `${where}: a mid-dot or "Review queue" in the palette`);
        if (finger) {
          for (const g of m.groups) for (const r of g.rows) check(r.h >= 44, `${where}: ${g.name} row "${r.name}" ${r.h}px, under 44px to a finger`);
          check(!a.some((r) => r.kbd), `${where}: no key caps to a finger`);
        }
        if (view === "phone") check(m.sheet, `${where}: the phone's full-screen sheet`);
        await closePalette(app);
      } catch (e) {
        missed.push(`${where} inbox: ${String(e.message ?? e).slice(0, 300)}`);
        await closePalette(app).catch(() => {});
      }
      if (view !== "desktop") continue;

      // ---- 2. the empty open on a thread
      try {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
        await app.until(`location.hash.includes(${J(thread)})`, 10_000);
        await wait(800);
        await openPalette(app);
        const m = await app.run(READ);
        await shoot("thread-empty", m);
        const a = actionsOf(m);
        const at = a.findIndex((r) => r.name === "Quick review");
        check(at >= 0 && at < 7, `${where}: Quick review inside the 7-row cut on a thread (${J(a.map((r) => r.name))})`);
        check(a[at + 1]?.name === "Jump to next waiting Ask", `${where}: right above Jump to next waiting Ask`);
        check(a[at]?.token === "3 waiting", `${where}: its token on a thread (${a[at]?.token})`);

        // ---- 3. words: "quick"
        await type(app, "quick");
        await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim().startsWith('Quick review'))`, 10_000);
        await wait(250);
        const q = await app.run(READ);
        await shoot("query-quick", q);
        check(actionsOf(q)[0]?.name === "Quick review", `${where}: "quick" finds Quick review first (${J(actionsOf(q).map((r) => r.name))})`);

        // ---- 4. pressed: the session, a multi-part ask with yes or no rows keyed 1 and 2
        check(await pressRow(app, "Quick review"), `${where}: Quick review pressed`);
        const V = `document.querySelector(${J(`.main.akv[data-ask="${hall}"]`)})`;
        await app.until(`!!document.querySelector('.main.akv[data-review-queue]') && !!${V}?.querySelector('.akq[data-part="pay"] fieldset.aop')`, 20_000);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        await wait(700);
        const read = () =>
          app.run(`(() => { const v = ${V}; const t = v.querySelector('.akq[data-rq-opt-target]'); const caps = (p) => [...v.querySelectorAll('.akq[data-part="' + p + '"] fieldset.aop label.aop-o')].map((l) => getComputedStyle(l, '::after').content).filter((c) => c && c !== 'none' && c !== 'normal'); return {
            pos: v.querySelector('.rq-pos')?.textContent.replace(/\\s+/g, ' ').replace('Ask ', '').replace(' of ', ' ').trim(), target: t?.dataset.part ?? null,
            go: caps('go'), pay: caps('pay'), keys: v.querySelector('.rq-kh')?.textContent.replace(/\\s+/g, ' ').trim() ?? '' }; })()`);
        const s1 = await read();
        await shoot("session-multipart", s1);
        check(s1.pos === "1 / 3", `${where}: the bar says 1 / 3 (${s1.pos})`);
        check(s1.target === "go" && s1.go.length >= 2 && s1.pay.length === 0, `${where}: 1, 2 (and 3 on Answer in words) on the first question's rows (${J(s1)})`);
        check(/Pick/.test(s1.keys), `${where}: the hints say Pick (${s1.keys})`);
        await app.run(`(${V}.querySelector('.akq[data-part="pay"] .akq-h').focus({ preventScroll: true }), true)`);
        await app.until(`${V}.querySelector('.akq[data-rq-opt-target]')?.dataset.part === 'pay'`, 3000).catch(() => {});
        await app.run(`(${V}.querySelector('.akq[data-part="pay"]').scrollIntoView({ block: 'center' }), true)`);
        await wait(400);
        const s2 = await read();
        await shoot("session-focus-shift", s2);
        check(s2.target === "pay" && s2.pay.length >= 2 && s2.go.length === 0, `${where}: the keycaps follow the heading focused (${J(s2)})`);
        // Leave the session for the next mode: the Inbox, nothing answered.
        await app.run(`(document.activeElement?.blur?.(), true)`);
        await escape(app);
        await app.until(`!document.querySelector('.main.akv')`, 10_000);
        check(rows(app.hub, "ask").find((x) => x.id === hall)?.state === "open", `${where}: nothing answered`);
      } catch (e) {
        missed.push(`${where} thread/session: ${String(e.message ?? e).slice(0, 300)}`);
        await closePalette(app).catch(() => {});
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`N11_PALETTE_SHOTS ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length && !missed.length ? 0 : 1);
