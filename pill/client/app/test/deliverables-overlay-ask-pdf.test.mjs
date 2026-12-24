// An ask's attached PDF opens at once in the Deliverable Overlay over the ask (the owner's case, Dec 18 2026: a
// 2,219-page management report on an iPad opened in a legacy `<iframe>` that showed page one only, after downloading
// all of it). Now: the file opens in the Deliverable Surface (`PdfAdapter`), read from the hub's stream a part at a
// time (`206 Partial Content`), never whole; its pages turn (1 → 2 → the last), a note made on page 2 goes with the
// ask's answer (`Send notes`), the overlay's foot counts it, and Done goes back to the ask as it was left. No
// legacy Review dialog, no `<iframe class="rvf">`. At the desktop's, an iPad's (portrait and landscape), a phone's,
// and a home-screen app's on a phone (a 34px home indicator under it, which Done clears); with `SHOTS` set, each in
// Dark and Light, its pictures written there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, uploadKept } from "./deliverables-seed.mjs";
import { reportPdf } from "./pdf-fixture.mjs";
import { pageDrawn } from "./pdf-page-drawn.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const SHOTS = process.env.SHOTS ?? "";
if (SHOTS) mkdirSync(join(SHOTS, "small"), { recursive: true });
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
/** A finger's Chrome: `pointer: coarse` and no hover, as a tablet or a phone reports them. */
const COARSE = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, coarse: false },
  { name: "tablet", width: 834, height: 1194, coarse: true },
  { name: "tablet-landscape", width: 1194, height: 834, coarse: true },
  { name: "phone", width: 390, height: 844, coarse: true },
  { name: "pwa-phone", width: 390, height: 844, coarse: true, pwa: true },
].filter((d) => !process.env.DEVICES || process.env.DEVICES.split(",").includes(d.name));

const PAGES = 2219;
const PDF = reportPdf({ pages: PAGES, pad: 1024 });
const NAME = "KOVA-management-report.pdf";

/** Every read of the hub's stream the page makes, with its range and its answer: the page's `fetch` watched. */
const WATCH = `(() => {
  if (window.__reads) return true;
  const reads = (window.__reads = []);
  const was = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const res = await was(input, init);
    if (/\\/files\\/stream\\//.test(url)) {
      const h = new Headers(init?.headers ?? (typeof input === "string" ? undefined : input.headers));
      reads.push({ url, range: h.get("range"), status: res.status, length: Number(res.headers.get("content-length") || 0) });
    }
    return res;
  };
  return true;
})()`;

/** The home indicator a home-screen app on a phone has under it, as `env(safe-area-inset-bottom)` says it there. */
const SAFE_B = 34;

/**
 * A home-screen app's screen, as near as a desktop Chrome draws one: shown standalone (`display-mode`), the safe area's
 * foot the phone's home indicator. Again after every load: the page's own style is new.
 */
async function homeScreen(app) {
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "display-mode", value: "standalone" }] }).catch(() => null);
  await app.run(`(document.documentElement.style.setProperty('--u-safe-b', '${SAFE_B}px'), true)`);
}

const overlay = `document.querySelector('.dlo')`;
const readout = `(${overlay}?.querySelector('.dla-pdf .dla-readout')?.textContent ?? '')`;
const pageNo = `Number(${overlay}?.querySelector('.dla-pageno input')?.value ?? 0)`;

/**
 * A picture of the screen for the visual audit: the full-size PNG, and a small JPEG beside it (at the window's CSS
 * size) for carrying out of a sandbox's log.
 */
async function shoot(app, name) {
  await app.shot(join(SHOTS, `${name}.png`));
  const size = await app.run(`({ w: innerWidth, h: innerHeight })`);
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 62, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: 0.5 } });
  writeFileSync(join(SHOTS, "small", `${name}.jpg`), Buffer.from(g.data, "base64"));
}

/** Presses the middle of an element with the mouse, as a person does (CDP: hit-tested, every pointer event). */
async function press(app, expr, at = { fx: 0.5, fy: 0.5 }) {
  const r = await app.run(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width * ${at.fx}, y: r.top + r.height * ${at.fy} }; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
}

/** Turns to page `n` by the page field, as a person types it. */
async function turnTo(app, n) {
  await app.run(`(() => { const i = ${overlay}.querySelector('.dla-pageno input'); i.value = ${J(String(n))}; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await app.until(`${pageNo} === ${n}`);
}

/** On page 2: Notes open, a press off the page's words pins it, and the note's words added. */
async function noteOnPage2(app, words) {
  await turnTo(app, 2);
  const notesOpen = `!!${overlay}.querySelector('.dlv-notes .dlv-notes-field textarea')`;
  if (!(await app.run(notesOpen))) await app.run(`${overlay}.querySelector('.dlv-notes-btn').click()`);
  await app.until(notesOpen, 10_000);
  await app.until(`${overlay}.querySelector('.dla-pdf-page')?.dataset.annotating !== undefined`, 10_000);
  // Off the page's words, clear of the Notes rail beside it on a tablet: its top-left margin.
  await press(app, `${overlay}.querySelector('.dla-pdf-canvas')`, { fx: 0.06, fy: 0.04 });
  await app.until(`(${overlay}.querySelector('.dlv-target')?.textContent ?? '').includes('Page 2')`, 10_000);
  await app.run(`(() => { const t = ${overlay}.querySelector('.dlv-notes-field textarea'); t.value = ${J(words)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await app.run(`${overlay}.querySelector('.dlv-notes-field button[type=submit]').click()`);
  await app.until(`(${overlay}.querySelector('.dlo-count')?.textContent ?? '').trim() === '1 note'`, 10_000);
  await app.until(`!!${overlay}.querySelector('.dla-pdf .dla-pin')`, 10_000);
}

async function openAttached(app, ask, project) {
  await app.run(WATCH);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask)} } })`);
  const row = `[...document.querySelectorAll('.akv .lge li button.ln')].find((b) => b.textContent.trim() === ${J(NAME)})`;
  await app.until(`!!${row}`, 20_000);
  await app.run(`${row}.click()`);
  await app.until(`!!${overlay}?.querySelector('.dla-pdf-canvas') && ${readout}.includes(${J(String(PAGES))})`, 30_000);
}

for (const d of DEVICES) {
  test(`${d.name} ${d.width}: an ask's ${PAGES}-page PDF opens at once in the overlay, read by range; its pages turn and a note goes with the answer`, async (t) => {
    const app = await openApp({ width: d.width, height: d.height, chrome: d.coarse ? COARSE : [], signal: t.signal });
    try {
      if (d.pwa) await homeScreen(app);
      const project = app.world.projects[0];
      const routines = rows(app.hub, "routine");
      const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
      assert.ok(routine, "the seed has a routine");
      // A routine's run takes no messages: notes go with the answer.
      const ran = madeId(cmd(app.hub, "thread.create", { project, title: `Report run ${d.name}`, origin: { kind: "routine", routine: routine.id } }));
      assert.ok(ran, "the run");
      const att = uploadKept(app.hub, NAME, "application/pdf", PDF);
      const TITLE = `Approve the management report ${d.name}`;
      cmd(app.hub, "ask.raise", {
        thread: ran,
        title: TITLE,
        blocking: false,
        attachments: [{ kind: "file", at: `pill-att://${att}`, title: NAME, media_type: "application/pdf" }],
        parts: [{ kind: "approve", action: "Send it to the board", does: "Sends the report.", where: "board", undo: "Recall it" }],
      });
      const ask = rows(app.hub, "ask").find((a) => a.title === TITLE && a.state === "open");
      assert.ok(ask, "the ask is open");

      step(`${d.name}: opened from the ask, in the overlay, never Review`);
      const t0 = Date.now();
      await openAttached(app, ask.id, project);
      const opened = Date.now() - t0;
      const shape = await app.run(`(() => {
        const o = ${overlay}, r = o.getBoundingClientRect();
        return { rvx: !!document.querySelector('.rvx'), iframe: document.querySelectorAll('iframe.rvf').length, w: Math.round(r.width), h: Math.round(r.height),
          placement: o.querySelector('.dlv')?.dataset.placement ?? null, context: o.querySelector('.dlv')?.dataset.context ?? null,
          title: o.querySelector('.dlv-title')?.textContent.trim() ?? null, done: !!o.querySelector('.dlo-done'), behindInert: !!document.querySelector('.akv')?.closest('[inert]') };
      })()`);
      assert.equal(shape.rvx, false, "no legacy Review dialog");
      assert.equal(shape.iframe, 0, "no legacy PDF iframe");
      assert.equal(shape.placement, d.width <= 600 ? "mobile" : "fullpage");
      assert.equal(shape.context, "ask");
      assert.equal(shape.title, NAME);
      assert.ok(shape.done, "Done in the foot");
      assert.ok(shape.behindInert, "the ask behind is inert");
      assert.ok(shape.w >= d.width - 1 && shape.h >= d.height - 2, `over the whole window: ${J(shape)}`);

      step(`${d.name}: read by range from the hub's stream, never whole (${opened} ms to page 1)`);
      const reads = await app.run(`window.__reads`);
      assert.ok(reads.length > 0, "read from the hub's stream");
      assert.ok(reads.every((r) => r.range && /^bytes=\d+-\d+$/.test(r.range)), `every read a range: ${J(reads.slice(0, 6))}`);
      assert.ok(reads.every((r) => r.status === 206), `every answer a part: ${J(reads.map((r) => r.status))}`);
      const bytes = reads.reduce((n, r) => n + r.length, 0);
      assert.ok(bytes < PDF.length / 2, `page 1 read ${bytes} of ${PDF.length} bytes`);

      step(`${d.name}: page 1 → 2 → the last`);
      assert.equal(await app.run(pageNo), 1);
      await press(app, `${overlay}.querySelector('.dla-pdf .dla-tools button[title="Next page"]')`);
      await app.until(`${pageNo} === 2`);
      await turnTo(app, PAGES);
      // `pageDrawn` is page-agnostic and page 2's pixels stay until the last page's render resets the canvas, so wait
      // on the last page's own words too: its text layer and canvas are laid out together (PdfAdapter.tsx).
      await app.until(`${pageDrawn(overlay)} && [...${overlay}.querySelectorAll('.dla-pdf-page .textLayer span')].some((s) => s.textContent.includes(${J(`Page ${PAGES} of ${PAGES}`)}))`, 20_000);
      const after = await app.run(`window.__reads`);
      assert.ok(after.every((r) => r.range), "the last page read by range too");
      assert.ok(after.reduce((n, r) => n + r.length, 0) < PDF.length, "never the whole file");

      step(`${d.name}: a note on page 2 goes with the ask's answer`);
      await noteOnPage2(app, "Check the margin figure on this page");
      const kept = await app.run(`(async () => { const a = __pill.the().row('ask', ${J(ask.id)}); const out = []; for (const p of a?.parts ?? []) out.push(...(await __pill.canvas.askNotes(${J(ask.id)}, p.id))); return out; })()`);
      assert.equal(kept.length, 1, `one note kept with the ask: ${J(kept)}`);
      assert.equal(kept[0].anchor.on, "pdf");
      assert.equal(kept[0].anchor.page, 2);
      assert.equal(kept[0].text, "Check the margin figure on this page");

      if (SHOTS) await shoot(app, `overlay-ask-pdf-${d.name}-dark`);

      step(`${d.name}: the foot's targets are a finger's size; Done goes back to the ask, Send notes`);
      const foot = await app.run(`[...${overlay}.querySelectorAll('.dlo-foot button')].map((b) => { const r = b.getBoundingClientRect(); return [b.textContent.trim(), Math.round(r.width), Math.round(r.height), r.right <= innerWidth - 8 + 0.5]; })`);
      for (const [label, w, h, inside] of foot) {
        if (d.coarse) assert.ok(w >= 44 && h >= 44, `${label} ${w}x${h}`);
        assert.ok(inside, `${label} 8px from the edge`);
      }
      if (d.pwa) {
        step(`${d.name}: Done clears the home indicator (${SAFE_B}px)`);
        const clear = await app.run(`(() => { const f = ${overlay}.querySelector('.dlv-host-foot'), b = ${overlay}.querySelector('.dlo-done').getBoundingClientRect(); return { pad: parseFloat(getComputedStyle(f).paddingBottom), bottom: Math.round(b.bottom), h: innerHeight }; })()`);
        assert.ok(clear.pad >= SAFE_B, `the foot's padding clears it: ${J(clear)}`);
        assert.ok(clear.bottom <= clear.h - SAFE_B, `Done above it: ${J(clear)}`);
      }
      await app.run(`${overlay}.querySelector('.dlo-done').click()`);
      await app.until(`!${overlay} && !document.querySelector('.akv')?.closest('[inert]')`, 10_000);
      // One note: the answer bar's no reads "Send notes" (a count only past one, `sendNotesLabel`).
      await app.until(`[...document.querySelectorAll('.akv button')].some((b) => /^Send notes/.test(b.textContent.trim()))`, 10_000);

      if (SHOTS) {
        step(`${d.name}: Light`);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col, .main')`, 30_000);
        if (d.pwa) await homeScreen(app);
        await openAttached(app, ask.id, project);
        // The ask's notes live with the open page: made again after the reload, as the member would.
        await noteOnPage2(app, "Check the margin figure on this page");
        await new Promise((r) => setTimeout(r, 400));
        await shoot(app, `overlay-ask-pdf-${d.name}-light`);
      }
    } finally {
      await app.close();
    }
  });
}
