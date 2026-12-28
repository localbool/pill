// Pictures of notes on a picture inside a document (waves/active #38104), for looking at by eye (the 4-layer UI gate's
// layer 3): (a) an ask's page, its picture opened in the Deliverable Overlay with a box picked and a note added; (b) the
// ask once Done, its note chip naming the picture and the box, `Send notes (1)` leading; (c) a Markdown deliverable
// whose picture was noted in the overlay: the note in the deliverable's own Notes, picked, the picture marked; (d) an
// answered ask's picture, read only with no notes: no Notes button, no empty rail. On a desktop (1440 by 900), a tablet
// upright (834 by 1194) and on its side (1376 by 1032), and a phone (390 by 844), the last three with a finger, in Dark
// and in Light. Not a test: a screen that does not open is still shot, and named in manifest.json with what was missing.
//
//   CHROME=… node test/inline-image-notes-shots.mjs <folder>
//
// Writes <scene>-<device>-<mode>.png and manifest.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedTextDeliverable, uploadKept } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "inline-image-notes-shots");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet-portrait", width: 834, height: 1194, touch: true, mobile: false },
  { name: "tablet-landscape", width: 1376, height: 1032, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];
const idOf = (v, prefix) => J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`))?.[1] ?? null;

/** A capture of an app screen, drawn in the page: a bar, a banner and lines, in the given colours. */
const CAPTURE = (bg, panel, ink, accent) => `(() => {
  const c = document.createElement('canvas'); c.width = 1600; c.height = 1000;
  const g = c.getContext('2d');
  g.fillStyle = ${J(bg)}; g.fillRect(0, 0, 1600, 1000);
  g.fillStyle = ${J(panel)}; g.fillRect(0, 0, 1600, 72); g.fillRect(0, 72, 300, 928);
  g.fillStyle = ${J(ink)}; g.font = '600 30px sans-serif'; g.fillText('Interrupted run', 340, 140);
  g.font = '22px sans-serif';
  for (let i = 0; i < 9; i++) { g.globalAlpha = 0.55; g.fillRect(340, 200 + i * 44, 820 - (i % 3) * 140, 14); }
  g.globalAlpha = 1; g.fillStyle = ${J(accent)}; g.fillRect(560, 610, 464, 60);
  g.fillStyle = ${J(bg)}; g.font = '600 24px sans-serif'; g.fillText('Run stopped: resume?', 600, 650);
  g.fillStyle = ${J(ink)}; for (let i = 0; i < 6; i++) { g.globalAlpha = 0.35; g.fillRect(24, 110 + i * 52, 240, 16); }
  return c.toDataURL('image/png').split(',')[1];
})()`;

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const project = app.world.projects[0];
  const routines = rows(app.hub, "routine");
  const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
  // A routine's run raises the asks: its thread takes no messages, so notes go with the ask's answer.
  const ran = idOf(cmd(app.hub, "thread.create", { project, title: "Release QA run", origin: { kind: "routine", routine: routine.id } }), "thr");
  const go = (screen, p = project) => app.run(`__pill.go({ project: ${J(p)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const shoot = async (file, missing, facts) => {
    await sleep(500);
    await app.shot(join(out, file));
    manifest.push({ file, missing: missing || null, ...(facts ? { facts } : {}) });
    console.log(`${file}${missing ? ` (missing: ${missing})` : ""}${facts ? ` ${J(facts)}` : ""}`);
  };
  const mouseDrag = async ([x1, y1], [x2, y2]) => {
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1 });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8, button: "left", buttons: 1 });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x2, y: y2, button: "left", buttons: 0, clickCount: 1 });
  };
  /** In the open overlay: Notes open, a box dragged over [x, y, w, h] of the picture, its chip read back. */
  const boxOnPicture = async ([x, y, w, h]) => {
    if (!(await app.run(`!!document.querySelector('.dlo .dlv-notes-field textarea')`))) await app.run(`document.querySelector('.dlo .dlv-notes-btn')?.click()`);
    await wait(`!!document.querySelector('.dlo .dlv-notes-field textarea')`, 10_000);
    await sleep(300);
    const r = await app.run(`(() => { const r = document.querySelector('.dlo .dla-img').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
    await mouseDrag([r[0] + r[2] * x, r[1] + r[3] * y], [r[0] + r[2] * (x + w), r[1] + r[3] * (y + h)]);
    await wait(`(document.querySelector('.dlo .dlv-target')?.dataset.anchor ?? '') === 'geometry'`, 5_000);
    return app.run(`(document.querySelector('.dlo .dlv-target')?.textContent ?? '').trim()`);
  };
  const addNote = async (words, count) => {
    await app.run(`(() => { const t = document.querySelector('.dlo .dlv-notes-field textarea'); t.value = ${J(words)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await app.run(`document.querySelector('.dlo .dlv-notes-field button[type=submit]').click()`);
    return wait(`(document.querySelector('.dlo .dlo-count')?.textContent ?? '').trim() === ${J(count)}`, 10_000);
  };
  const overlayFacts = () =>
    app.run(`(() => { const o = document.querySelector('.dlo'); if (!o) return null; return { title: (o.querySelector('.dlv-title')?.textContent ?? '').trim(), notesButton: !!o.querySelector('.dlv-notes-btn'), rail: !!o.querySelector('.dlv-notes'), count: (o.querySelector('.dlo-count')?.textContent ?? '').trim(), target: (o.querySelector('.dlv-target')?.textContent ?? '').trim(), places: [...o.querySelectorAll('.dlv-notes .dlv-note-head')].map((b) => b.textContent.trim().replace(/\\s+/g, ' ')).slice(0, 4) }; })()`);
  const closeOverlay = async () => {
    await app.run(`(document.querySelector('.dlo .dlo-done') ?? document.querySelector('.dlo .dlv-bar .u-cr-it[data-parent]>.u-cr-a'))?.click()`);
    await wait(`!document.querySelector('.dlo')`, 5_000);
  };

  // The pictures, kept by the hub.
  const dark = uploadKept(app.hub, "desktop-dark.png", "image/png", Buffer.from(await app.run(CAPTURE("#16171a", "#222429", "#e9e7e1", "#d9a441")), "base64"));
  const light = uploadKept(app.hub, "desktop-light.png", "image/png", Buffer.from(await app.run(CAPTURE("#f7f5f0", "#ebe8e0", "#26272b", "#b5832a")), "base64"));
  const PAGE = (tag) => `# Interrupted run — layout check\n\nThe desktop app stopped mid-run; the capture shows the banner it left (${tag}).\n\n![Expanded Interrupted run on Desktop — Dark](pill-att://${dark})\n\nCheck the banner's spacing before it ships.`;
  const REPORT = `# Release QA report\n\nTwo captures from the redpill build, one per theme.\n\n## Light\n\n![Desktop — Light](pill-att://${light})\n\nThe banner sits close to the run's last line.\n\n## Dark\n\n![Desktop — Dark](pill-att://${dark})\n\nSame layout in Dark.`;

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      const tag = `${device.name} ${mode.name}`;
      const at = `${device.name}-${mode.name}`;

      // (a) and (b): an ask's page, its picture noted with a box.
      {
        const pg = idOf(cmd(app.hub, "page.create", { project, title: `Layout check ${tag}.md`, kind: "markdown", content: PAGE(tag) }), "pag");
        cmd(app.hub, "ask.raise", { thread: ran, title: `Ship the run banner? (${tag})`, context: "The banner the interrupted run leaves, for you to check.", blocks: [{ kind: "page", page: pg }], parts: [{ id: "ship", kind: "choice", question: "Ship this layout?", options: [{ id: "ship", label: "Ship it", consequence: "It goes out in the next redpill." }, { id: "rework", label: "Rework it", consequence: "The agent fixes the spacing first." }] }] });
        const ask = rows(app.hub, "ask").find((x) => x.title === `Ship the run banner? (${tag})` && x.state === "open")?.id;
        await go({ kind: "needs", ask });
        let missing = (await wait(`!!document.querySelector('.main.akv .pgr .limg-b img.limg-i')`, 30_000)) ? null : "no picture in the ask's page";
        await app.run(`document.querySelector('.main.akv .pgr .limg-b')?.scrollIntoView({ block: 'center' })`);
        await sleep(300);
        await app.run(`document.querySelector('.main.akv .pgr .limg-b')?.click()`);
        if (!missing && !(await wait(`!!document.querySelector('.dlo .dla-img') && document.querySelector('.dlo .dla-img').naturalWidth > 0`, 15_000))) missing = "the overlay did not open";
        let chip = "";
        if (!missing) {
          chip = await boxOnPicture([0.35, 0.61, 0.29, 0.06]);
          if (!(await addNote("The banner is cramped against the last line.", "1 note"))) missing = "the note was not added";
          // A second box picked, not yet noted: its chip names where it is.
          chip = await boxOnPicture([0.02, 0.1, 0.16, 0.3]);
        }
        await shoot(`a-ask-overlay-box-${at}.png`, missing, { chip, overlay: await overlayFacts() });
        await closeOverlay();
        missing = (await wait(`!!document.querySelector('.main.akv .ank .ankc')`, 10_000)) ? null : "no note chip on the ask";
        await app.run(`document.querySelector('.main.akv .ank')?.scrollIntoView({ block: 'center' })`);
        const facts = await app.run(`({ chips: [...document.querySelectorAll('.main.akv .ank .ankw')].map((c) => c.textContent.trim()), primary: [...document.querySelectorAll('.main.akv .akb .btn.pri')].map((b) => b.textContent.trim()), fits: [...document.querySelectorAll('.main.akv .ank .ankc')].every((c) => { const r = c.getBoundingClientRect(), x = c.querySelector('.ib')?.getBoundingClientRect(), t = c.querySelector('.anks')?.getBoundingClientRect(); return c.scrollWidth <= c.clientWidth + 1 && !!x && x.right <= r.right + 1 && x.left >= r.left && r.right <= innerWidth + 1 && (!t || t.right <= x.left + 1); }), words: [...document.querySelectorAll('.main.akv .ank .ankc > .anx')].map((w) => Math.round(w.getBoundingClientRect().width)) })`);
        if (!missing && !facts.fits) missing = "a note chip runs past its edge, or its place or Remove is cut";
        // The note's own words read beside (or, on a phone, under) where it is: never squeezed to nothing.
        if (!missing && (!facts.words.length || facts.words.some((w) => w < 40))) missing = `a note chip's words have no room (${facts.words.join(", ")}px)`;
        // One note reads "Send notes"; from two, "Send notes (N)" (`sendNotesLabel`).
        if (!missing && !facts.primary.some((p) => p === "Send notes")) missing = "Send notes did not lead";
        await shoot(`b-ask-chips-${at}.png`, missing, facts);
      }

      // (c): a Markdown deliverable's picture noted in the overlay; the note in the deliverable's own Notes, picked.
      {
        const { deliverable, project: dp } = seedTextDeliverable(app.hub, { name: `Release QA ${at}.md`, mime: "text/markdown", text: REPORT, title: `QA report ${tag}` });
        await go({ kind: "deliverable", id: deliverable }, dp);
        let missing = (await wait(`[...document.querySelectorAll('.dla-md-body .limg-b img.limg-i')].length === 2`, 30_000)) ? null : "the document's pictures were not drawn";
        await app.run(`document.querySelector('.dla-md-body .limg-b')?.scrollIntoView({ block: 'center' })`);
        await sleep(300);
        await app.run(`document.querySelector('.dla-md-body .limg-b')?.click()`);
        if (!missing && !(await wait(`!!document.querySelector('.dlo .dla-img') && document.querySelector('.dlo .dla-img').naturalWidth > 0`, 15_000))) missing = "the overlay did not open";
        let overlay = null;
        if (!missing) {
          await boxOnPicture([0.35, 0.61, 0.29, 0.06]);
          if (!(await addNote("Give the banner more room above.", "1 note"))) missing = "the note was not added on the deliverable";
          overlay = await overlayFacts();
        }
        await closeOverlay();
        if (!(await app.run(`!!document.querySelector('.dlv .dlv-notes')`))) await app.run(`document.querySelector('.dlv .dlv-notes-btn')?.click()`);
        if (!missing && !(await wait(`[...document.querySelectorAll('.dlv .dlv-notes .dlv-note-head')].some((b) => b.textContent.includes('Desktop — Light · Box'))`, 20_000))) missing = "the deliverable's Notes do not list the picture's note";
        await app.run(`[...document.querySelectorAll('.dlv .dlv-notes .dlv-note-head')].find((b) => b.textContent.includes('Desktop — Light'))?.click()`);
        await wait(`!!document.querySelector('.dla-md-body .limg-v[data-picked]')`, 5_000);
        const facts = await app.run(`({ places: [...document.querySelectorAll('.dlv .dlv-notes .dlv-note-head')].map((b) => b.textContent.trim().replace(/\\s+/g, ' ')), picked: document.querySelector('.dla-md-body .limg-v[data-picked]')?.dataset.noteLabel ?? null, tokens: [...document.querySelectorAll('.dlv .dlv-notes .dlv-note-head .dlv-place-t')].map((t) => { const p = t.closest('.dlv-place').getBoundingClientRect(), r = t.getBoundingClientRect(), h = t.closest('.dlv-note-head').getBoundingClientRect(); return { text: t.textContent.trim(), whole: t.scrollWidth <= t.clientWidth + 1 && r.right <= p.right + 1 && r.right <= h.right + 1 }; }) })`);
        // The region in the rail is never cut: `Box (35%, 61% · 29%×6%)` whole, whatever the picture's name gives.
        if (!missing && !facts.tokens.some((t) => t.whole && t.text.includes("Box (35%, 61% · 29%×6%)"))) missing = `the rail cuts the note's region (${J(facts.tokens)})`;
        let kept = null;
        try {
          kept = rows(app.hub, "deliverable_note").filter((n) => n.deliverable === deliverable).map((n) => n.selector);
        } catch {
          // No row kind of that name on this hub: the rail's words say it.
        }
        await shoot(`c-deliverable-rail-${at}.png`, missing, { ...facts, overlay, kept });
      }

      // (d): an answered ask's picture, read only, no notes: no Notes button, no empty rail.
      {
        const pg = idOf(cmd(app.hub, "page.create", { project, title: `Answered check ${tag}.md`, kind: "markdown", content: PAGE(`answered ${tag}`) }), "pag");
        cmd(app.hub, "ask.raise", { thread: ran, title: `Banner signed off (${tag})`, context: "Signed off already.", blocks: [{ kind: "page", page: pg }], parts: [{ id: "ship", kind: "choice", question: "Ship this layout?", options: [{ id: "ship", label: "Ship it", consequence: "It goes out in the next redpill." }, { id: "rework", label: "Rework it", consequence: "The agent fixes the spacing first." }] }] });
        const ask = rows(app.hub, "ask").find((x) => x.title === `Banner signed off (${tag})`)?.id;
        cmd(app.hub, "ask.answer", { ask, part: "ship", value: { kind: "chosen", options: ["ship"] } });
        await go({ kind: "needs", ask });
        let missing = (await wait(`!!document.querySelector('.main.akv .pgr .limg-b img.limg-i')`, 30_000)) ? null : "no picture in the answered ask's page";
        await app.run(`document.querySelector('.main.akv .pgr .limg-b')?.scrollIntoView({ block: 'center' })`);
        await sleep(300);
        await app.run(`document.querySelector('.main.akv .pgr .limg-b')?.click()`);
        if (!missing && !(await wait(`!!document.querySelector('.dlo .dla-img') && document.querySelector('.dlo .dla-img').naturalWidth > 0`, 15_000))) missing = "the overlay did not open";
        const facts = await overlayFacts();
        if (!missing && (facts?.notesButton || facts?.rail)) missing = "a Notes button or rail on a read-only picture with no notes";
        await shoot(`d-readonly-overlay-${at}.png`, missing, facts);
        await closeOverlay();
      }
    }
  }
  const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]"));
  writeFileSync(join(out, "manifest.json"), J({ shots: manifest, errors }, null, 2));
  console.log(`${manifest.length} pictures, ${manifest.filter((m) => m.missing).length} with something missing, ${errors.length} console errors`);
} finally {
  await app.close();
}
