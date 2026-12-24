// Pictures of every kind of file the Deliverable Surface draws, for looking at by eye (the 4-layer UI gate's layer 3):
// the File Format Showcase (demo/deliverables-showcase.mjs: a workbook, a document, a deck, a PDF, Markdown, code, a
// CSV, a picture, a recording, a film, a 3D model, an RTF note and a file with no preview) each opened Expanded, and
// the states their chrome has beyond that: the thread with its cards (a screen at a time), a deck and a PDF beside
// their thread, a deck's shape picked (the inspector) and its speaker notes, a document as Pages and with Notes open,
// a sheet's filter list (a sheet from the foot on the phone) and its Compare, Find in a Markdown file and in a PDF
// (asked for by its glyph where its row is narrow), a Markdown file at its diagram (the box it scrolls in, the to-do
// list under it), a PDF with its editor on, the notice in Inbox and its file Expanded over the notice's own actions.
// Where Notes is a sheet over the foot it is shot whole too, and on the phone the two sheets are shot under a finger:
// Notes pulled down and pulled up from half, the filter list pulled down by its top (a view that names its devices,
// `on`, is shot on those alone). On a desktop (1440 by 900), an iPad on its side (1376 by 1032, a finger), a tablet upright (834 by 1194, a
// finger), a phone (390 by 844, a finger) and that phone as its shells give it to the page (`shell`: a notch's and a
// home bar's safe-area insets, as the PWA standing alone and the iOS and Android app's web view do), in Dark and in
// Light. Not a test: a view that does not open is still shot, and named in manifest.json with what was missing. Each
// picture is taken with the page's fonts in (`document.fonts.ready`). Two runs' pictures of one view are compared
// inside the surface, never as a whole: beside it on a desktop is the app's sidebar, and that is the demo's own
// timeline (a discussion that fires as the run goes, unread marks that land, a status row on its way in).
//
//   CHROME=… node test/deliverables-showcase-shots.mjs <folder>
//   SHOWCASE_ONLY=pptx,xlsx-filter SHOWCASE_DEVICES=desktop,ipad SHOWCASE_MODES=dark   (only these views, devices, modes)
//   SHOWCASE_FORMAT=webp SHOWCASE_QUALITY=82 SHOWCASE_DSF=2                            (small pictures to carry off a sandbox)
//   SHOWCASE_DIST=<a built app>                                                        (another build's look: before and after)
//
// Writes <view>-<device>-<mode>.<png|webp|jpg> and manifest.json (each picture's view, device, mode, what was missing,
// the surface's placement and size, and what the page said).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-showcase-shots");
mkdirSync(out, { recursive: true });

const list = (name) => (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const FORMAT = ["jpeg", "webp"].includes(process.env.SHOWCASE_FORMAT ?? "") ? process.env.SHOWCASE_FORMAT : "png";
const EXT = FORMAT === "jpeg" ? "jpg" : FORMAT;
const QUALITY = Number(process.env.SHOWCASE_QUALITY) || 82;
const DSF = Number(process.env.SHOWCASE_DSF) || 2;
const DIST = process.env.SHOWCASE_DIST ? resolve(process.env.SHOWCASE_DIST) : "";

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "ipad", width: 1376, height: 1032, touch: true, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  // The phone again as its shells give it to the page (the PWA standing alone, the app's own web view): the insets of a
  // notch and a home bar, which the surface's bar and its bottom bar must stand clear of. The app's layout reads those
  // insets and never `display-mode`, which is asked for all the same; manifest.json says what the page then saw.
  { name: "shell", width: 390, height: 844, touch: true, mobile: true, standalone: true, insets: { top: 47, bottom: 34 } },
].filter((d) => list("SHOWCASE_DEVICES").length === 0 || list("SHOWCASE_DEVICES").includes(d.name));
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
].filter((m) => list("SHOWCASE_MODES").length === 0 || list("SHOWCASE_MODES").includes(m.name));

const MAIN = "section.dlv:not([data-placement=inline])";
const manifest = [];
// Software WebGL: the model is drawn in a headless Chrome with no GPU.
const app = await openApp({ width: 1440, height: 900, webgl: true, scale: DSF, ...(DIST ? { dist: DIST } : {}) });
await app.listen();
try {
  const w = await seedShowcase(app.hub, { log: (line) => console.log(`seed: ${line}`) });
  console.log(`seeded ${J({ project: w.project, thread: w.thread, notice: w.notice, files: Object.keys(w.files) })}`);
  await sleep(600);

  const go = (screen, project = w.project) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 20_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const until = (expr, ms = 15_000) => app.until(expr, ms).then(() => true, () => false);
  const click = (sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`).catch(() => false);
  /**
   * The page's fonts in, and drawn (two frames on): words drawn before a face arrives are drawn again at another weight
   * or width, and a picture taken then is not the page. Never waited on for longer than 5s: a face that will not load
   * is shot as it is, said. It holds the faces, not the app's sidebar: what differs there from run to run is the
   * demo's own timeline, with every face in.
   */
  const fonts = async () => {
    const status = await app
      .run(`Promise.race([document.fonts.ready.then(() => "in"), new Promise((r) => setTimeout(() => r("waited 5s"), 5000))]).then((how) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(how + ", " + document.fonts.status)))))`)
      .catch((e) => `not read: ${String(e?.message ?? e).slice(0, 120)}`);
    if (status !== "in, loaded") console.log(`fonts: ${status}`);
  };
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
    await fonts();
  };
  /**
   * Away from any file, so the next view opens its own afresh (no shape still picked, no Pages still on): for longer
   * than the shared surface waits for its next host (`sharedSurface.tsx`, 400ms), or the same one would be taken up.
   */
  const calm = async () => {
    await go({ kind: "needs" }).catch(() => {});
    await sleep(650);
  };
  /** A file Expanded (Full screen on the phone), once what draws it is there. */
  const expanded = async (key, ready, ms = 25_000) => {
    const f = w.files[key];
    if (!f) return `no ${key} was seeded`;
    await calm();
    await go({ kind: "deliverable", id: f.deliverable });
    if (!(await wait(MAIN))) return "no surface";
    if (!(await wait(`${MAIN} ${ready}`, ms))) return `the file did not draw (${ready})`;
    await sleep(900);
    return null;
  };

  /** A finger put down at (x, y) and drawn `dy` down the screen (up, under 0), slowly, and held there. */
  const hold = async (x, y, dy) => {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    for (let i = 1; i <= 12; i++) {
      await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: Math.round(y + (dy * i) / 12), id: 1 }] });
      await sleep(24);
    }
    await sleep(120);
  };
  /** The held finger lifted, and the sheet left to settle. */
  const letGo = async () => {
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }).catch(() => {});
    await sleep(500);
  };
  /** The middle of an element's top edge, `down` px under it: where a finger takes a sheet by its grab. */
  const grabOf = (sel, down) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + ${down}) }; })()`).catch(() => null);

  /** What draws each kind, once it has. */
  const READY = {
    xlsx: ".dlv-grid td",
    docx: ".dlv-office-doc .dlv-para",
    pptx: ".dlv-od-slide img",
    pdf: ".dla-pdf-canvas",
    md: ".dla-md-body",
    ts: ".dla-code-host",
    csv: ".dla-grid-row",
    png: ".dla-img",
    mp3: ".dla-track",
    mp4: ".dla-video-stage",
    glb: ".dla-3d-canvas",
    rtf: ".dlv-fallback",
    other: ".dlv-fallback",
  };

  /** The document in Edit with Notes open and a paragraph picked. */
  const docxNotes = async () => {
    // Pages may still be on from the view before (the surface keeps a file's view): either draws, then back to Edit.
    const missing = await expanded("docx", ":is(.dlv-office-doc .dlv-para, .dlv-pages-page)");
    if (missing) return missing;
    await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${MAIN} .dlv-office-viewswitch button`)})].find((x) => x.getAttribute("aria-pressed") === "false" && x.textContent.trim() !== "Pages"); if (b) b.click(); return true; })()`);
    if (!(await wait(`${MAIN} .dlv-office-doc .dlv-para`, 15_000))) return "Edit did not draw";
    const open = await app.run(`document.querySelector(${J(MAIN)})?.dataset.notes === "open"`).catch(() => false);
    if (!open) await click(`${MAIN} .dlv-notes-btn`);
    if (!(await wait(`${MAIN} .dlv-notes`, 6_000))) return "Notes did not open";
    // A paragraph picked: the tools act on it.
    await app.run(`(document.querySelectorAll(${J(`${MAIN} .dlv-office-doc .dlv-para`)})[2]?.click(), true)`).catch(() => {});
    await sleep(900);
    return null;
  };

  const VIEWS = [
    ...Object.keys(READY).map((key) => ({
      name: key,
      async open() {
        const missing = await expanded(key, READY[key]);
        // A deck's small pictures and a PDF's page are drawn a beat after their frame.
        if (!missing && (key === "pptx" || key === "pdf" || key === "glb" || key === "mp4")) await sleep(1400);
        // A Markdown file's diagram is drawn in a frame of its own, after the words: the shot waits for its picture, and
        // one that never came is named.
        if (!missing && key === "md" && !(await until(`[...document.querySelectorAll(${J(`${MAIN} .dla-md-body .wk-mmd`)})].every((d) => d.dataset.state !== "wait" && [...d.querySelectorAll("img")].every((i) => i.complete))`, 20_000)))
          return "the Markdown file's diagram was not drawn";
        return missing;
      },
    })),
    {
      name: "thread",
      async open() {
        await go({ kind: "thread", id: w.thread });
        if (!(await wait(".dlc", 20_000))) return "no card in the thread";
        await sleep(1200);
        return null;
      },
    },
    // The thread's cards a screen at a time, so every kind's crop is seen: the card named first is at the top.
    ...["xlsx", "pdf", "csv"].map((key) => ({
      name: `thread-${key}`,
      async open() {
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.files[key]?.deliverable}"]`;
        if (!(await wait(card, 20_000))) return `no ${key} card in the thread`;
        await sleep(600);
        await app.run(`(document.querySelector(${J(card)}).scrollIntoView({ block: "start" }), true)`);
        // A crop opens its file once it comes near the screen.
        await sleep(2400);
        return null;
      },
    })),
    {
      name: "side-panel-pptx",
      async open() {
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.files.pptx.deliverable}"]`;
        if (!(await wait(card))) return "no deck card in the thread";
        await sleep(600);
        await app.run(`(document.querySelector(${J(card)}).scrollIntoView({ block: "center" }), true)`);
        // As a person would: the card's own picture is there (drawn, with a height) before it is pressed.
        const drawn = `(document.querySelector(${J(`${card} .dlc-crop .dlv-od-slide img`)})?.getBoundingClientRect().height ?? 0) > 8`;
        const before = await until(drawn, 15_000);
        await app.run(`(() => { const c = document.querySelector(${J(card)}); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
        if (!(await wait(MAIN))) return "the deck did not open from its card";
        await wait(`${MAIN} .dlv-od-slide img`, 20_000);
        await sleep(1500);
        if (!before) return "the deck card's crop never drew its slide";
        // The card keeps its picture while its file stands beside the thread (a tablet upright and a phone open the
        // file over the thread instead: no card is on screen to look at).
        const beside = await app.run(`document.querySelector(${J(MAIN)})?.dataset.placement === "panel"`).catch(() => false);
        const after = !beside || (await until(drawn, 8_000));
        if (!after) return `the deck card's crop went blank beside its panel (${await app.run(`(() => { const c = document.querySelector(${J(`${card} .dlc-crop`)}); return c ? [...c.querySelectorAll("*")].map((e) => e.className && typeof e.className === "string" ? e.className.split(" ")[0] : e.tagName).filter((x, i, a) => a.indexOf(x) === i).slice(0, 14).join(" ") : "no crop"; })()`).catch(() => "?")})`;
        return null;
      },
    },
    {
      // A PDF beside its thread: a row too narrow for the Find field, so Find is its glyph (a tablet upright and a phone
      // open the file over the thread instead).
      name: "side-panel-pdf",
      async open() {
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.files.pdf?.deliverable}"]`;
        if (!(await wait(card))) return "no PDF card in the thread";
        await sleep(600);
        await app.run(`(document.querySelector(${J(card)}).scrollIntoView({ block: "center" }), true)`);
        await sleep(1500);
        await app.run(`(() => { const c = document.querySelector(${J(card)}); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
        if (!(await wait(MAIN))) return "the PDF did not open from its card";
        if (!(await wait(`${MAIN} .dla-pdf-canvas`, 20_000))) return "the PDF did not draw beside its thread";
        await sleep(1500);
        return null;
      },
    },
    {
      name: "pptx-shape",
      async open() {
        const missing = await expanded("pptx", READY.pptx);
        if (missing) return missing;
        // The third slide, then its last shape (the filled box): the inspector opens on it.
        await app.run(`(document.querySelectorAll(${J(`${MAIN} .dlv-od-film .dlv-film`)})[2]?.click(), true)`);
        await sleep(900);
        const picked = await app.run(`(() => { const hits = [...document.querySelectorAll(${J(`${MAIN} .dlv-od-hit`)})]; const h = hits.at(-1); if (!h) return false; h.click(); return true; })()`);
        if (!picked) return "no shape to pick";
        if (!(await wait(`${MAIN} .dlv-od-panel`, 8_000))) return "the inspector did not open";
        await sleep(900);
        return null;
      },
    },
    {
      name: "pptx-notes",
      async open() {
        const missing = await expanded("pptx", READY.pptx);
        if (missing) return missing;
        const pressed = await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${MAIN} .dlv-office-tools button`)})].find((x) => x.getAttribute("aria-label") === "Speaker notes" || x.textContent.trim() === "Speaker notes"); if (!b) return false; b.click(); return true; })()`);
        if (!pressed) return "no Speaker notes tool";
        if (!(await wait(`${MAIN} .dlv-od-notes`, 6_000))) return "the notes drawer did not open";
        await sleep(1200);
        return null;
      },
    },
    {
      name: "docx-pages",
      async open() {
        const missing = await expanded("docx", READY.docx);
        if (missing) return missing;
        const pressed = await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${MAIN} .dlv-office-viewswitch button`)})].find((x) => x.textContent.trim() === "Pages"); if (!b) return false; b.click(); return true; })()`);
        if (!pressed) return "no Pages switch";
        if (!(await wait(`${MAIN} .dlv-pages-page canvas`, 45_000))) return "Pages did not paint";
        await sleep(1500);
        return null;
      },
    },
    {
      name: "docx-notes",
      open: () => docxNotes(),
    },
    // Notes as a sheet over the foot (a phone, a tablet upright): whole, by a press on its grab.
    {
      name: "docx-notes-whole",
      on: ["tablet", "phone", "shell"],
      async open() {
        const missing = await docxNotes();
        if (missing) return missing;
        if (!(await click(`${MAIN} .dlv-notes .dlv-sheet-handle`))) return "no grab on the Notes sheet";
        if (!(await wait(`${MAIN}[data-sheet=full]`, 4_000))) return "the sheet did not open whole";
        await sleep(700);
        return null;
      },
    },
    // The sheet under a finger: held part of the way down from half (short of where it would go), and part of the way up.
    ...[
      { name: "docx-notes-pulled", dy: 96 },
      { name: "docx-notes-lifted", dy: -72 },
    ].map(({ name, dy }) => ({
      name,
      on: ["phone"],
      async open() {
        const missing = await docxNotes();
        if (missing) return missing;
        const at = await grabOf(`${MAIN} .dlv-notes .dlv-sheet-handle`, 10);
        if (!at) return "no grab on the Notes sheet";
        await hold(at.x, at.y, dy);
        return (await app.run(`document.querySelector(${J(`${MAIN} .dlv-notes`)})?.hasAttribute("data-settled") === true`).catch(() => false)) ? null : "the sheet did not take the finger";
      },
      after: letGo,
    })),
    {
      name: "xlsx-filter",
      async open() {
        const missing = await expanded("xlsx", READY.xlsx);
        if (missing) return missing;
        if (!(await wait(`${MAIN} .dlv-filter-btn`, 10_000))) return "no filter buttons";
        await app.run(`(document.querySelectorAll(${J(`${MAIN} .dlv-filter-btn`)})[6]?.click(), true)`);
        if (!(await wait(".dlv-filter-pop .dlv-filter-item", 8_000))) return "the filter list did not open";
        await sleep(700);
        return null;
      },
    },
    // The phone's filter list under a finger: held part of the way down by its top, short of where it would go.
    {
      name: "xlsx-filter-pulled",
      on: ["phone"],
      async open() {
        const missing = await expanded("xlsx", READY.xlsx);
        if (missing) return missing;
        if (!(await wait(`${MAIN} .dlv-filter-btn`, 10_000))) return "no filter buttons";
        await app.run(`(document.querySelectorAll(${J(`${MAIN} .dlv-filter-btn`)})[6]?.click(), true)`);
        if (!(await wait(".dlv-filter-pop.pksh .dlv-filter-item", 8_000))) return "the filter list did not open as a sheet";
        await sleep(700);
        const at = await grabOf(".dlv-filter-pop.pksh", 14);
        if (!at) return "no filter sheet";
        await hold(at.x, at.y, 88);
        return (await app.run(`document.querySelector(".dlv-filter-pop.pksh")?.hasAttribute("data-settled") === true`).catch(() => false)) ? null : "the sheet did not take the finger";
      },
      after: letGo,
    },
    {
      name: "xlsx-cell",
      async open() {
        const missing = await expanded("xlsx", READY.xlsx);
        if (missing) return missing;
        // A range of numbers picked: the tools take it, the foot says its figures.
        const picked = await app.run(`(() => { const rows = [...document.querySelectorAll(${J(`${MAIN} .dlv-grid tbody tr`)})]; const a = rows[1]?.querySelectorAll("td")[2]; const b = rows[5]?.querySelectorAll("td")[3]; if (!a || !b) return false; const ev = (t, type, more = {}) => t.dispatchEvent(new MouseEvent(type, { bubbles: true, buttons: 1, ...more })); ev(a, "mousedown"); ev(b, "mouseover"); ev(b, "mouseenter"); ev(b, "mouseup"); a.click(); b.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); return true; })()`).catch(() => false);
        if (!picked) return "no cells to pick";
        await wait(`${MAIN} .dlv-sheet-stats`, 8_000);
        await sleep(700);
        return null;
      },
    },
    {
      name: "xlsx-compare",
      async open() {
        await go({ kind: "deliverable", id: w.files.xlsx.deliverable, view: "compare" });
        if (!(await wait("section.dlv[data-placement=compare]"))) return "no Compare";
        await until(`[...document.querySelectorAll("section.dlv .dlv-compare .dlv-side")].filter((d) => [...d.querySelectorAll(".dlv-grid td")].some((c) => c.textContent.trim())).length >= 1`, 20_000);
        await sleep(1200);
        return null;
      },
    },
    {
      name: "md-find",
      async open() {
        const missing = await expanded("md", READY.md);
        if (missing) return missing;
        // Find in file, by its own key: Cmd or Ctrl and F on the surface.
        await app.run(`(() => { const s = document.querySelector(${J(MAIN)}); s.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true })); return true; })()`);
        if (!(await wait(`${MAIN} .dlv-find-input`, 6_000))) return "Find did not open";
        await app.run(`(() => { const i = document.querySelector(${J(`${MAIN} .dlv-find-input`)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "region"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
        await sleep(800);
        return null;
      },
    },
    {
      // A Markdown file at its diagram: the box the diagram scrolls in, its caption, and the to-do list under it.
      name: "md-diagram",
      async open() {
        const missing = await expanded("md", READY.md);
        if (missing) return missing;
        const frame = `${MAIN} .dla-md-body .wk-mmd`;
        if (!(await wait(`${frame}[data-state=ok] .wk-mmd-i`, 20_000))) return "the Markdown file's diagram was not drawn";
        await until(`document.querySelector(${J(`${frame} .wk-mmd-i`)}).complete`, 10_000);
        // Its heading at the top of the page of words: the diagram, its caption and the list after it stand under it.
        await app.run(`(() => { const page = document.querySelector(${J(`${MAIN} .dla-md`)}); const d = page.querySelector(".wk-mmd"); page.scrollTop += d.getBoundingClientRect().top - page.getBoundingClientRect().top - 64; return true; })()`);
        await sleep(400);
        return null;
      },
    },
    {
      name: "pdf-find",
      async open() {
        const missing = await expanded("pdf", READY.pdf);
        if (missing) return missing;
        // A narrow row (a phone, a tablet upright) keeps Find as a glyph at its end: pressed, its field opens under the
        // row. In a wide row the field is there.
        const field = `${MAIN} .dla-pdf .dla-search input`;
        if (!(await app.run(`!!document.querySelector(${J(field)})`))) await click(`${MAIN} .dla-pdf .dla-tools-end button[aria-label="Find"]`);
        if (!(await wait(field, 6_000))) return "the PDF's Find did not open";
        await app.run(`(() => { const i = document.querySelector(${J(field)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "launch"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
        // The word is the field's a beat after it is typed: then Search, as the keyboard's own key sends it.
        await sleep(200);
        await app.run(`(document.querySelector(${J(field)}).form.requestSubmit(), true)`);
        await sleep(1800);
        return null;
      },
    },
    {
      // A PDF with its editor on: Edit pressed where it stood (the bar; first in a phone's bottom bar), the editor's
      // own rows under the PDF's. Nothing is edited: the file is as it was for the views after this one.
      name: "pdf-edit",
      async open() {
        const missing = await expanded("pdf", READY.pdf);
        if (missing) return missing;
        const toggle = `${MAIN} .pdfe-toggle`;
        if (!(await wait(toggle, 8_000))) return "the PDF offers no Edit";
        await click(toggle);
        if (!(await wait(`${MAIN} .pdfe-bar`, 30_000))) return "the PDF's editor did not open";
        await sleep(900);
        return null;
      },
    },
    {
      name: "notice",
      async open() {
        if (!w.notice) return "no notice was posted";
        await go({ kind: "needs", notice: w.notice });
        if (!(await wait(MAIN, 20_000))) return "Notice Focus shows no file";
        await sleep(1500);
        return null;
      },
    },
    {
      // Last: the next device or mode starts from a fresh page, with the notice's file back where it is first shown.
      name: "notice-file",
      async open() {
        if (!w.notice) return "no notice was posted";
        await go({ kind: "needs", notice: w.notice });
        if (!(await wait(MAIN, 20_000))) return "Notice Focus shows no file";
        await sleep(900);
        // The file Expanded (Full screen on the phone): the notice's own actions are its foot.
        if (!(await click(`${MAIN} .dlv-bar button[aria-label="Expand"]`))) return "no Expand in the notice's file";
        if (!(await wait("section.dlv:is([data-placement=mobile],[data-placement=fullpage]) .dlv-host-foot", 8_000))) return "the notice's file did not expand over its actions";
        await sleep(1500);
        return null;
      },
    },
  ].filter((v) => list("SHOWCASE_ONLY").length === 0 || list("SHOWCASE_ONLY").includes(v.name));

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: DSF, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "display-mode", value: device.standalone ? "standalone" : "browser" }] }).catch(() => {});
    await app.send("Emulation.setSafeAreaInsetsOverride", { insets: device.insets ?? {} }).catch((e) => device.insets && console.log(`no safe-area insets in this browser: ${String(e?.message ?? e).slice(0, 120)}`));
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const v of VIEWS) {
        if (v.on && !v.on.includes(device.name)) continue;
        const file = `${v.name}-${device.name}-${mode.name}.${EXT}`;
        let missing = null;
        try {
          missing = await v.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const facts = await app
          .run(`(() => { const s = document.querySelector(${J(MAIN)}); if (!s) return null; const r = s.getBoundingClientRect(); return { placement: s.dataset.placement, adapter: s.dataset.adapter, notes: s.dataset.notes, narrow: s.hasAttribute("data-narrow"), w: Math.round(r.width), h: Math.round(r.height), coarse: matchMedia("(pointer: coarse)").matches, standalone: matchMedia("(display-mode: standalone)").matches, safe: (() => { const p = document.createElement("div"); p.style.cssText = "position:fixed;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)"; document.body.append(p); const c = getComputedStyle(p); const v = [parseFloat(c.paddingTop), parseFloat(c.paddingBottom)]; p.remove(); return v; })(), alerts: [...s.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim().slice(0, 120)) }; })()`)
          .catch(() => null);
        const said = app.said.splice(0).filter((x) => x.level === "error" || x.level === "warning").slice(-6).map((x) => x.text.slice(0, 240));
        // Each view's own faces too (a document's, a deck's, code): in before its picture is taken.
        await fonts();
        const g = await app.send("Page.captureScreenshot", FORMAT === "png" ? { format: "png" } : { format: FORMAT, quality: QUALITY });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, view: v.name, device: device.name, mode: mode.name, missing, facts, said });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}${said.length ? ` said=${J(said)}` : ""}`);
        // A view shot with a finger down lets go of it.
        if (v.after) await v.after().catch(() => {});
        // Back to a calm place before the next view (a popover or a full screen would cover it).
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
        await sleep(150);
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
process.exit(0);
