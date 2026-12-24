// Pictures and checks of Find in a doc, one way everywhere (Wave N9a), for looking at by eye (UI Quality Gate L2) and
// measured as they are taken: a Wiki doc's own Find opened by the platform's key (⌘F on a Mac, Ctrl+F elsewhere) on a
// computer and an iPad, by the bar's search icon on a phone; its matches painted and stepped down the doc; the match
// stepped onto clear of the floating bar; the bar 8px or more in from the pane's edges; 44px targets under a finger; no
// "page" in the Wiki's words; the key taken from the browser (`defaultPrevented`), again while open (the words chosen),
// and Escape giving the focus back. Then a file's Find, a PDF's (a see-through ink on its white page, on a computer) and
// a thread's Find in the same tint. Desktop 1440x900 (mouse),
// tablet 834x1194 and phone 390x844 (finger, coarse), Ink (dark) and Paper (light). A failed check is noted in
// notes.json and the script exits 1; a step that throws is noted and its picture taken as the screen stands.
// CHROME=… node test/wiki-find-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { registerKept, rows as seedRows, seedTextDeliverable } from "./deliverables-seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "wiki-find-shots");
mkdirSync(out, { recursive: true });
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const checks = [];
const shots = [];

const SLUG = "runbooks/release";
const TITLE = "Release runbook";
const QUERY = "release";
const BODY = [
  "Intro",
  "Before you start",
  "Build",
  "Sign",
  "Ship",
  "Watch",
  "Roll back",
  "After",
]
  .map(
    (h, i) =>
      `## ${h}\n\nStep ${i + 1} of the release: what to check, who to tell and where the logs are. A release that stalls here is rolled back before anyone is paged.\n\n- Check the release notes say what changed.\n- Tell the channel the release is under way.\n- Keep the dashboards open until the release settles.\n\nOnly then move on.`,
  )
  .join("\n\n");
const FILE = ["# Release plan", "", ...Array.from({ length: 12 }, (_, i) => `## Week ${i + 1}\n\nThe release train leaves on Thursday. Each release is signed, soaked for a day, then shipped.\n`)].join("\n");

/** A one-page PDF of a few lines in Helvetica (a standard font: pdf.js loads nothing for it), "release" in most. */
function findPdf() {
  const lines = [
    [22, "Release plan"],
    [14, "The release train leaves on Thursday at 10:00."],
    [14, "Each release is signed, soaked for a day, then shipped."],
    [14, "A release that stalls is rolled back before anyone is paged."],
    [14, "Keep the dashboards open until the release settles."],
    [14, "Only then is the next release cut."],
  ];
  const text = `BT 72 720 Td ${lines.map(([size, words], i) => `${i ? `0 -${i === 1 ? 40 : 24} Td ` : ""}/F1 ${size} Tf (${words}) Tj`).join(" ")} ET`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[4 0 R]/Count 1>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents 5 0 R>>",
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
  ];
  let body = "%PDF-1.7\n";
  const at = [];
  objs.forEach((o, i) => {
    at.push(body.length);
    body += `${i + 1} 0 obj${o}endobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** The PDF kept by the hub as a thread's deliverable, one revision committed. */
function seedPdf(hub) {
  const project = seedRows(hub, "project")[0]?.id ?? null;
  const title = `Release plan PDF ${Date.now().toString(36)}`;
  hubCmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = seedRows(hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the PDF's thread was not made");
  const deliverable = registerKept(hub, { project, thread, name: "Release plan.pdf", mime: "application/pdf", bytes: findPdf() });
  return { project, thread, deliverable };
}

function seed(hub, project) {
  const w = hubCmd(hub, "wiki.write", { project, slug: SLUG, title: TITLE, summary: "How a release goes out, step by step", body: BODY, expected_version: 0, change_summary: "New doc" });
  if (!w.ok) notes.push(`seed ${SLUG}: ${J(w).slice(0, 300)}`);
  const o = hubCmd(hub, "wiki.write", { project, slug: "runbooks/rollback", title: "Rollback runbook", summary: "Undoing a release", body: "# Rollback\n\nWhat to do when a release goes wrong.", expected_version: 0, change_summary: "New doc" });
  if (!o.ok) notes.push(`seed rollback: ${J(o).slice(0, 300)}`);
}

/** The Wiki's own words on show (its chrome, sheets and menus; a doc's written body aside), with every label, title and placeholder. */
const CHROME_WORDS = `(() => {
  const said = [];
  for (const root of document.querySelectorAll('.wk, .u-sheet, .u-menu')) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) if (!t.parentElement?.closest('.wk-md, script, style')) said.push(t.textContent);
    for (const el of [root, ...root.querySelectorAll('[aria-label], [title], [placeholder]')]) {
      if (el.closest('.wk-md')) continue;
      for (const a of ['aria-label', 'title', 'placeholder']) if (el.hasAttribute(a)) said.push(el.getAttribute(a));
    }
  }
  return said.join('\\n');
})()`;
const PAGE_WORDS = /\b[Pp]ages?\b[^\n]{0,30}/g;

/** The Wiki's Find as it stands: the count, the paints, the bar's, the pane's and the current match's boxes, the targets. */
const MEASURE = `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const bar = document.querySelector('.wk .wk-find');
  const pane = document.querySelector('.wk .wk-pane');
  const reg = globalThis.CSS?.highlights;
  const cur = reg?.get('pill-find-current');
  const range = cur ? [...cur][0] : null;
  const input = document.querySelector('.wk .wk-find .wk-find-in');
  const cs = bar ? getComputedStyle(bar) : null;
  return JSON.stringify({
    open: !!bar,
    count: document.querySelector('.wk .wk-find .wk-find-n')?.textContent ?? null,
    all: reg?.get('pill-find')?.size ?? 0,
    cur: cur?.size ?? 0,
    bar: box(bar),
    pane: box(pane),
    match: range ? box(range) : null,
    targets: [...document.querySelectorAll('.wk .wk-find .wk-find-b, .wk .wk-find .wk-find-in')].map((e) => ({ name: e.getAttribute('aria-label'), w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) })),
    pressed: document.querySelector('.wk .wk-find-open')?.getAttribute('aria-pressed') ?? null,
    focusInInput: document.activeElement === input,
    selection: input ? [input.selectionStart, input.selectionEnd, input.value.length] : null,
    border: cs ? cs.borderTopWidth : null,
    shadow: cs ? cs.boxShadow !== 'none' : null,
    findActive: document.querySelector('.main.wk')?.dataset.findActive ?? null,
  });
})()`;

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !process.env.SHOT_DEVICES || process.env.SHOT_DEVICES.split(",").includes(d.name));
/** Which scenes to take (`wiki,file,pdf,thread`, all by default; a PDF's on a computer only), and another build to serve (`SHOT_DIST`, an A/B run). */
const SCENES = new Set((process.env.SHOT_SCENES ?? "wiki,file,pdf,thread").split(",").map((x) => x.trim()));
const DIST = process.env.SHOT_DIST ?? "";

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, long: 1, entries: 300, ...(DIST ? { dist: resolve(DIST) } : {}) });
  const project = app.world.projects[0];
  seed(app.hub, project);
  let file = null;
  try {
    file = seedTextDeliverable(app.hub, { name: "Release plan.md", mime: "text/markdown", text: FILE, title: "Release plan" });
  } catch (e) {
    notes.push(`${d.name} seed file: ${String(e?.message ?? e).slice(0, 300)}`);
  }
  let pdf = null;
  if (d.name === "desktop" && SCENES.has("pdf")) {
    try {
      pdf = seedPdf(app.hub);
    } catch (e) {
      notes.push(`${d.name} seed pdf: ${String(e?.message ?? e).slice(0, 300)}`);
      checks.push({ device: d.name, what: "pdf seeded", ok: false, detail: String(e?.message ?? e).slice(0, 300) });
    }
  }
  const check = (what, ok, detail) => {
    checks.push({ device: d.name, what, ok: !!ok, detail });
    if (!ok) notes.push(`FAIL ${d.name} ${what}: ${J(detail).slice(0, 400)}`);
  };
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${d.name} ${what}: ${String(e?.message ?? e).slice(0, 300)}`);
    }
  };
  const shot = async (name, theme) => {
    await wait(600);
    const f = `${d.name}-${theme}-${name}.png`;
    await app.shot(join(out, f));
    shots.push(f);
  };
  /** A key as a keyboard sends it (Chrome's input pipeline, not a script's event). */
  const press = async (key, code, keyCode, modifiers = 0) => {
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
  };
  /** The platform's Find key from the keyboard; whether the page took it from the browser (`defaultPrevented`). */
  const findKey = async () => {
    const mac = await app.run(`/Mac|iPhone|iPad/.test(navigator.userAgent)`);
    await app.run(`(() => { window.__findPrevented = null; if (!window.__findHeard) { window.__findHeard = true; window.addEventListener('keydown', (e) => { if (e.key === 'f' || e.key === 'F') window.__findPrevented = e.defaultPrevented; }); } return true; })()`);
    await press("f", "KeyF", 70, mac ? 4 : 2);
    await wait(300);
    return app.run(`window.__findPrevented`);
  };
  const typeIn = async (sel, text) => {
    await app.run(`(() => { const i = document.querySelector(${J(sel)}); i.focus(); i.select(); return true; })()`);
    await press("Backspace", "Backspace", 8);
    if (text) await app.send("Input.insertText", { text });
    await wait(500);
  };
  const go = async (screen, ready) => {
    await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
    await app.until(ready, 20_000);
    await wait(600);
  };
  const measure = async () => JSON.parse(await app.run(MEASURE));
  const DOC_READY = `[...document.querySelectorAll('.wk .wk-bn, #wk-dt')].some((e) => e.textContent.trim() === ${J(TITLE)}) && !!document.querySelector('.wk .wk-read .wk-md')`;

  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });

      // 1. The Wiki doc: Find opened, typed, stepped down the doc.
      if (SCENES.has("wiki")) await tryStep(`${theme} wiki find`, async () => {
        await go({ kind: "wiki", slug: SLUG }, DOC_READY);
        const before = await measure();
        check(`${theme} wiki: a doc on show can find`, before.findActive === null && before.pressed === "false", before);
        await app.run(`document.activeElement?.blur()`);
        if (d.name === "phone") {
          await app.run(`(() => { const b = document.querySelector('.wk .wk-bar .wk-find-open'); if (!b) throw new Error('no Find in doc icon'); b.click(); return true; })()`);
        } else {
          const prevented = await findKey();
          check(`${theme} wiki: ⌘F/Ctrl+F taken from the browser`, prevented === true, prevented);
        }
        await app.until(`!!document.querySelector('.wk .wk-find .wk-find-in') && document.activeElement === document.querySelector('.wk .wk-find .wk-find-in')`, 10_000);
        await typeIn(".wk .wk-find .wk-find-in", QUERY);
        for (let i = 0; i < 3; i++) {
          await app.run(`document.querySelector('.wk .wk-find .wk-find-in').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
          await wait(350);
        }
        await wait(700);
        const m = await measure();
        notes.push(`${d.name} ${theme} wiki find: ${J(m)}`);
        check(`${theme} wiki: counted i / N`, /^\d+ \/ \d+$/.test(m.count ?? "") && m.count.startsWith("4 / "), m.count);
        check(`${theme} wiki: matches painted, one current`, m.all > 3 && m.cur === 1, { all: m.all, cur: m.cur });
        check(`${theme} wiki: the icon pressed`, m.pressed === "true", m.pressed);
        check(`${theme} wiki: lifted, never bordered`, m.border === "0px" && m.shadow === true, { border: m.border, shadow: m.shadow });
        if (m.bar && m.pane) {
          const edge = { top: m.bar.t - m.pane.t, start: m.bar.l - m.pane.l, end: m.pane.r - m.bar.r };
          check(`${theme} wiki: 8px or more from the pane's edges`, edge.top >= 8 && edge.start >= 8 && edge.end >= 8, edge);
        } else check(`${theme} wiki: bar and pane drawn`, false, m);
        if (m.match && m.bar) {
          const overlap = !(m.match.b <= m.bar.t || m.match.t >= m.bar.b || m.match.r <= m.bar.l || m.match.l >= m.bar.r);
          const inView = m.match.t >= m.pane.t && m.match.b <= m.pane.b;
          check(`${theme} wiki: the current match clear of the bar, on screen`, !overlap && inView, { match: m.match, bar: m.bar, pane: m.pane });
        } else check(`${theme} wiki: a current match drawn`, false, m.match);
        if (d.finger) check(`${theme} wiki: 44px targets under a finger`, m.targets.length === 4 && m.targets.every((t) => t.w >= 44 && t.h >= 44), m.targets);
        const words = String(await app.run(CHROME_WORDS));
        const page = words.match(PAGE_WORDS) ?? [];
        check(`${theme} wiki: no "page" in the Wiki's words`, page.length === 0, page);
        await shot("wiki-find", theme);
      });

      // 2. ⌘F again with the bar up: the words chosen to type over, never the browser's Find. Escape: the focus back.
      if (!SCENES.has("wiki")) {
        // The Wiki's scenes are not taken in this run.
      } else if (d.name !== "phone") {
        await tryStep(`${theme} wiki find again`, async () => {
          await app.run(`(() => { const i = document.querySelector('.wk .wk-find .wk-find-in'); i.setSelectionRange(i.value.length, i.value.length); document.querySelector('.wk .wk-read .wk-md')?.setAttribute('tabindex', '-1'); document.querySelector('.wk .wk-read .wk-md')?.focus(); return true; })()`);
          const prevented = await findKey();
          await wait(300);
          const m = await measure();
          check(`${theme} wiki: ⌘F again taken, the words chosen`, prevented === true && m.focusInInput && m.selection?.[0] === 0 && m.selection?.[1] === m.selection?.[2], { prevented, sel: m.selection, focus: m.focusInInput });
          await press("Escape", "Escape", 27);
          await wait(500);
          const after = await measure();
          const focus = await app.run(`document.activeElement === document.body ? 'body' : (document.activeElement?.className || document.activeElement?.tagName)`);
          check(`${theme} wiki: Escape closes, unpaints, gives the focus back`, !after.open && after.all === 0 && after.cur === 0 && focus !== "body", { open: after.open, all: after.all, focus });
        });
      } else {
        await tryStep(`${theme} wiki close`, async () => {
          await app.run(`document.querySelector('.wk .wk-find [aria-label="Close find"]').click()`);
          await wait(500);
          const after = await measure();
          check(`${theme} wiki: closed and unpainted`, !after.open && after.all === 0, after);
        });
      }

      // 3. Edit switches Find off; a phone's list has none.
      if (SCENES.has("wiki")) await tryStep(`${theme} wiki off`, async () => {
        if (d.name === "phone") {
          await go({ kind: "wiki" }, `!!document.querySelector('.wk .wk-nav')`);
          const m = await measure();
          check(`${theme} wiki: the phone's list does not find`, m.findActive === "false" && !document_has(m), m);
        } else {
          await go({ kind: "wiki", slug: SLUG }, DOC_READY);
          await app.run(`document.querySelector('.wk .wk-bar .wk-edit')?.click()`);
          await app.until(`!!document.querySelector('.wk .wk-ed')`, 10_000);
          const m = await measure();
          check(`${theme} wiki: no Find while editing`, m.findActive === "false" && m.pressed === null, { active: m.findActive, icon: m.pressed });
          await app.run(`[...document.querySelectorAll('.wk button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
          await wait(400);
        }
      });

      // 4. A file's Find, in the same tint.
      if (file && SCENES.has("file")) {
        await tryStep(`${theme} file find`, async () => {
          await app.run(`__pill.go({ project: ${J(file.project)}, screen: ${J({ kind: "deliverable", id: file.deliverable })} })`);
          await app.until(`!!document.querySelector('section.dlv:not([data-placement=inline])')`, 20_000);
          await wait(900);
          await app.run(`document.activeElement?.blur()`);
          let prevented = null;
          if (d.name === "phone") {
            await app.run(`(() => { const s = document.querySelector('section.dlv:not([data-placement=inline])'); const b = s.querySelector('.dlv-find-btn'); if (b) { b.click(); return true; } return false; })()`);
            if (!(await app.run(`!!document.querySelector('.dlv-find-input')`))) prevented = await findKey();
          } else {
            prevented = await findKey();
            check(`${theme} file: ⌘F/Ctrl+F taken from the browser`, prevented === true, prevented);
          }
          await app.until(`!!document.querySelector('.dlv-find-input')`, 10_000);
          await typeIn(".dlv-find-input", QUERY);
          await app.run(`document.querySelector('.dlv-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
          await app.run(`document.querySelector('form.dlv-find')?.requestSubmit?.()`);
          await wait(700);
          const f = JSON.parse(await app.run(`JSON.stringify({ all: CSS.highlights?.get('dlv-find')?.size ?? 0, cur: CSS.highlights?.get('dlv-find-current')?.size ?? 0, count: document.querySelector('.dlv-find .dlv-readout')?.textContent ?? null })`));
          notes.push(`${d.name} ${theme} file find: ${J({ prevented, ...f })}`);
          check(`${theme} file: matches painted in Find's tint`, f.all > 3 && f.cur === 1, f);
          await shot("file-find", theme);
          await press("Escape", "Escape", 27);
        });
      }

      // 4b. A PDF's Find (Step 4 P2-2): its white page in Dark and in Light, the match a see-through ink over the drawn
      // glyphs (deliverables.css `.dla-pdf-page ::highlight(dlv-find*)`), read back from Chromium's own computed style.
      if (pdf) {
        await tryStep(`${theme} pdf find`, async () => {
          await app.run(`__pill.go({ project: ${J(pdf.project)}, screen: ${J({ kind: "deliverable", id: pdf.deliverable })} })`);
          await app.until(`[...document.querySelectorAll('section.dlv:not([data-placement=inline]) .dla-pdf-page .textLayer span')].some((e) => /release/i.test(e.textContent))`, 30_000);
          await wait(900);
          await app.run(`document.activeElement?.blur()`);
          const prevented = await findKey();
          check(`${theme} pdf: ⌘F/Ctrl+F taken from the browser`, prevented === true, prevented);
          await app.until(`!!document.querySelector('.dlv-find-input')`, 10_000);
          await typeIn(".dlv-find-input", QUERY);
          await app.run(`document.querySelector('form.dlv-find')?.requestSubmit?.()`);
          await wait(800);
          const f = JSON.parse(
            await app.run(`(() => {
              const reg = CSS.highlights;
              const all = reg?.get('dlv-find');
              const cur = reg?.get('dlv-find-current');
              const r = cur ? [...cur][0] : null;
              const el = r?.startContainer?.parentElement ?? null;
              const look = (name) => { try { const c = el ? getComputedStyle(el, '::highlight(' + name + ')') : null; return c ? { bg: c.backgroundColor, fg: c.color } : null; } catch (e) { return { error: String(e) }; } };
              return JSON.stringify({
                all: all?.size ?? 0,
                cur: cur?.size ?? 0,
                count: document.querySelector('.dlv-find .dlv-readout')?.textContent ?? null,
                onPage: !!el?.closest('.dla-pdf-page .textLayer'),
                tokens: el ? (() => { const c = getComputedStyle(el); return { bg: c.getPropertyValue('--u-find-bg').trim(), cur: c.getPropertyValue('--u-find-current-bg').trim(), fg: c.getPropertyValue('--u-find-current-fg').trim() }; })() : null,
                match: look('dlv-find'),
                current: look('dlv-find-current'),
              });
            })()`),
          );
          notes.push(`${d.name} ${theme} pdf find: ${J({ prevented, ...f })}`);
          check(`${theme} pdf: matches painted on the PDF's text layer, one current`, f.all >= 4 && f.cur === 1 && f.onPage, { all: f.all, cur: f.cur, onPage: f.onPage, count: f.count });
          // The ink: a see-through dark tint (alpha ~.2 for a match, ~.45 for the current), the glyphs see-through.
          const alpha = (c) => {
            const m = String(c ?? "").match(/^(?:rgba\(\s*[\d.]+,\s*[\d.]+,\s*[\d.]+,\s*([\d.]+)\s*\)|color\(srgb [\d.e-]+ [\d.e-]+ [\d.e-]+ \/ ([\d.]+)\))$/);
            return m ? Number(m[1] ?? m[2]) : null;
          };
          const a = alpha(f.match?.bg);
          const ac = alpha(f.current?.bg);
          check(`${theme} pdf: a match is a see-through ink (~20%)`, a !== null && a > 0.1 && a < 0.3, f.match);
          check(`${theme} pdf: the current match a deeper see-through ink (~45%), its glyphs left to the canvas`, ac !== null && ac > 0.35 && ac < 0.55 && /^(transparent|rgba\(0,\s*0,\s*0,\s*0\))$/.test(f.current?.fg ?? ""), f.current);
          await shot("pdf-find", theme);
          await press("Escape", "Escape", 27);
        });
      }

      // 5. A thread's Find, in the same tint.
      if (SCENES.has("thread")) await tryStep(`${theme} thread find`, async () => {
        const origin = app.world.long?.[0];
        if (!origin) throw new Error("no long thread seeded");
        // The long history told whole first: its turn streams in, and Find is looked at on a thread at rest (its last
        // seq unchanged for 5 s), as a person meets it.
        let last = -1;
        let still = 0;
        for (let i = 0; i < 240 && still < 5; i++) {
          const seq = Number(rows(app.hub, "thread").find((t) => t.id === origin)?.last_seq ?? 0);
          still = seq > 100 && seq === last ? still + 1 : 0;
          last = seq;
          await wait(1000);
        }
        notes.push(`${d.name} ${theme} thread at rest: last_seq ${last}, still ${still}s`);
        const tp = rows(app.hub, "thread").find((t) => t.id === origin)?.project ?? null;
        await app.run(`__pill.go({ project: ${J(tp)}, screen: ${J({ kind: "thread", id: origin })} })`);
        await app.until(`!!document.querySelector('.th .msgs [data-k]')`, 20_000);
        await wait(800);
        await app.run(`document.activeElement?.blur()`);
        if (d.finger) await app.run(`(() => { const b = [...document.querySelectorAll('.th .tf-open')].find((e) => e.offsetParent !== null); if (!b) throw new Error('no Find control'); b.click(); return true; })()`);
        else check(`${theme} thread: ⌘F/Ctrl+F taken from the browser`, (await findKey()) === true, null);
        await app.until(`!!document.querySelector('.tf-in')`, 10_000);
        await app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'gateway'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await app.until(`(() => { const n = [...document.querySelectorAll('.tf-n')].find((e) => e.offsetParent !== null); return !!n && /\\d/.test(n.textContent); })()`, 20_000).catch(() => {});
        await app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); return true; })()`);
        await wait(1200);
        const t = JSON.parse(await app.run(`JSON.stringify({ all: CSS.highlights?.get('pill-find')?.size ?? 0, cur: CSS.highlights?.get('pill-find-current')?.size ?? 0, count: [...document.querySelectorAll('.tf-n')].find((e) => e.offsetParent !== null)?.textContent ?? null })`));
        notes.push(`${d.name} ${theme} thread find: ${J(t)}`);
        if (!t.cur) {
          // Said in the notes only (the check stands on the first look): whether the current match comes later.
          await wait(2000);
          notes.push(`${d.name} ${theme} thread find +2s: ${await app.run(`JSON.stringify({ all: CSS.highlights?.get('pill-find')?.size ?? 0, cur: CSS.highlights?.get('pill-find-current')?.size ?? 0 })`)}`);
        }
        check(`${theme} thread: matches painted in Find's tint`, t.all > 0 && t.cur === 1, t);
        // The switches under the field (owner sign-off round 1): their words start where the field's do, on one line,
        // inside the bar. Measured both ways: a switch's box less its padding, and its first letter's own box.
        const g = JSON.parse(
          await app.run(`(() => {
            const bar = [...document.querySelectorAll('.tf-bar')].find((e) => e.offsetParent !== null);
            const input = bar?.querySelector('.tf-in');
            const btns = bar ? [...bar.querySelectorAll('.tf-opts .tf-t')] : [];
            if (!input || btns.length < 2) return JSON.stringify({ missing: true, btns: btns.length });
            const first = (b) => {
              const t = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
              if (!t) return null;
              const i = t.textContent.search(/\\S/);
              const r = document.createRange();
              r.setStart(t, i);
              r.setEnd(t, i + 1);
              return r.getBoundingClientRect().left;
            };
            const ir = input.getBoundingClientRect();
            const b1 = btns[0].getBoundingClientRect();
            const b2 = btns[1].getBoundingClientRect();
            const br = bar.getBoundingClientRect();
            return JSON.stringify({
              labels: btns.map((b) => b.textContent.trim()),
              inTextStart: ir.left + parseFloat(getComputedStyle(input).paddingLeft),
              optBoxStart: b1.left + parseFloat(getComputedStyle(btns[0]).paddingLeft),
              optRangeStart: first(btns[0]),
              barLeft: br.left,
              top1: b1.top,
              top2: b2.top,
              b2Right: b2.right,
              barRight: br.right,
            });
          })()`),
        );
        notes.push(`${d.name} ${theme} thread switches: ${J(g)}`);
        const off = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.round(Math.abs(a - b) * 100) / 100 : null);
        const dBox = off(g.optBoxStart, g.inTextStart);
        const dRange = off(g.optRangeStart, g.inTextStart);
        check(`${theme} thread: Include linked's words start where the field's do (box ${dBox}px, glyph ${dRange}px)`, !g.missing && dBox !== null && dBox <= 1.5 && dRange !== null && dRange <= 1.5, g);
        check(`${theme} thread: Tool output on the same line, inside the bar`, !g.missing && Math.abs(g.top2 - g.top1) <= 1 && g.b2Right <= g.barRight - 4, g);
        await shot("thread-find", theme);
        await app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
      });
    }
  } finally {
    await app.close();
  }
}

/** Whether the Wiki's Find bar is up, from a measure. */
function document_has(m) {
  return !!m.open;
}

const failed = checks.filter((c) => !c.ok);
writeFileSync(join(out, "notes.json"), J({ taken: shots.length, shots, checks, failed: failed.length, notes }, null, 2));
console.log(`taken ${shots.length} pictures in ${out}; ${checks.length - failed.length}/${checks.length} checks passed`);
for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.device} ${c.what}${c.ok ? "" : ` ${J(c.detail).slice(0, 300)}`}`);
for (const n of notes) console.log(`note: ${n}`);
if (failed.length || shots.length === 0) process.exitCode = 1;
