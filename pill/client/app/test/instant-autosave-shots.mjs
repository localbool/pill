// Deliverables Instant Auto-Save (waves/active #43660): pictures for the Step 3 visual audit and the owner's visual
// sign-off, on the real app against the demo hub (the File Format Showcase, `demo/deliverables-showcase.mjs`). Each
// editable kind is opened Expanded (Full screen on a phone), edited, and pictured once its own save has landed in
// place: no Save tool, no Unsaved word or dot, Undo and Redo live. Then the two states that still speak: a save that
// failed (Save failed, the file's notice with Retry) and a conflict (Conflict, Download my version and Discard edits).
// Desktop 1440×900, tablet 834×1194 and phone 390×844 under a finger; Dark and Light. Beside each picture its facts
// (`audit.json`): the bar's word, whether any Save tool or unsaved dot is drawn, Undo's state.
//
//   CHROME=… node test/instant-autosave-shots.mjs <folder>     SHOTS_FORMAT=png SHOTS_DSF=1
//
// A failed save and a conflict are made in the page (the line's worker is handed a save the hub refuses: an upload under
// a command it does not know for a failure, an `expect_head` that is no revision for a conflict), once each, so nothing
// else changes.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { MAIN, device, openPdfText } from "./minimal-chrome-probe.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "instant-autosave-shots");
mkdirSync(out, { recursive: true });
const FORMAT = ["jpeg", "webp", "png"].includes(process.env.SHOTS_FORMAT ?? "png") ? (process.env.SHOTS_FORMAT ?? "png") : "png";
const QUALITY = Number(process.env.SHOTS_QUALITY) || 80;
const DSF = Number(process.env.SHOTS_DSF) || 1;
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
/** What draws each kind, once it has. */
const READY = {
  xlsx: ".dlv-grid td",
  docx: ".dlv-office-doc .dlv-para",
  pptx: ".dlv-office-deck",
  pdf: ".dla-pdf-canvas",
  md: ".dla-md-body",
  ts: ".dla-code-host, .dla-plain, .dla-ed-text",
  csv: ".dla-grid-c",
};

/** The facts beside each picture. */
const FACTS = `(() => {
  const s = document.querySelector(${J(MAIN)});
  if (!s) return null;
  const save = s.querySelector(".dlv-save");
  const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const dot = save ? getComputedStyle(save, "::before").content : "none";
  const btn = (label) => [...s.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || b.textContent.trim()) === label && shown(b));
  return {
    word: save ? save.textContent.trim() : null,
    wordClass: save ? save.className : null,
    wordShown: shown(save) && (save?.getBoundingClientRect().width ?? 0) > 1,
    unsavedDot: dot !== "none" && dot !== "normal" && dot !== "",
    saveTool: !!s.querySelector(".dlv-save-tool, button[aria-label='Save'], button[aria-label='Saving']") || !!btn("Save"),
    discardInBar: !!btn("Discard edits") && !s.querySelector(".dlv-notice, .dla-edit-notice, .pdfe-notice"),
    undo: btn("Undo") ? !btn("Undo").disabled : null,
    retry: !!btn("Retry"),
    rev: (s.querySelector(".dlv-rev")?.textContent ?? "").trim(),
    applyRedactions: (() => { const b = s.querySelector(".pdfe-apply-redactions"); const w = b?.querySelector(".pdfe-tool-word"); return b ? { words: (w?.textContent ?? "").trim(), wordsShown: !!w && w.getBoundingClientRect().width > 4, radius: getComputedStyle(b).borderTopLeftRadius } : null; })(),
    notice: [...s.querySelectorAll(".dlv-notice, .dla-edit-notice, [role=alert]")].map((n) => n.textContent.trim()).filter(Boolean).slice(0, 3),
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

/**
 * The next save the page sends goes wrong, once: `fail` (its upload is sent as a command the hub does not know, so it is
 * refused before anything is committed) or `conflict` (its commit names a head that is no revision). The message to the
 * line's worker is changed in place (its bytes untouched), never copied.
 */
const SABOTAGE = (mode) => `(() => {
  const P = Worker.prototype;
  if (!P.__pillOrigPost) P.__pillOrigPost = P.postMessage;
  window.__pillSabotage = ${J(mode)};
  const walk = (o, seen, depth) => {
    if (!o || typeof o !== "object" || depth > 8 || seen.has(o) || ArrayBuffer.isView(o) || o instanceof ArrayBuffer || o instanceof Blob) return false;
    seen.add(o);
    let hit = false;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (window.__pillSabotage === "fail" && v === "attachment.upload") { o[k] = "attachment.upload_refused"; hit = true; }
      else if (window.__pillSabotage === "conflict" && k === "expect_head" && typeof v === "string") { o[k] = "rev_00000000000000000000000000"; hit = true; }
      else if (v && typeof v === "object") hit = walk(v, seen, depth + 1) || hit;
    }
    return hit;
  };
  P.postMessage = function (m, ...rest) {
    try {
      if (window.__pillSabotage && walk(m, new WeakSet(), 0)) window.__pillSabotage = null;
    } catch {}
    return P.__pillOrigPost.call(this, m, ...rest);
  };
  return true;
})()`;

const app = await openApp({ width: 1440, height: 900, scale: DSF });
const audit = [];
try {
  const w = await seedShowcase(app.hub, { log: () => {} });
  await sleep(600);

  const center = (sel, nth = 0) =>
    app.run(`(() => { const e = [...document.querySelectorAll(${J(sel)})][${nth}]; if (!e) return null; e.scrollIntoView({ block: "center", inline: "center" }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width / 2, 40)), y: Math.round(r.top + r.height / 2) }; })()`);
  const clickAt = async (sel, nth = 0, count = 1) => {
    const p = await center(sel, nth);
    if (!p) throw new Error(`nothing to click: ${sel}`);
    for (let i = 1; i <= count; i++) {
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: i });
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: i });
    }
    await sleep(250);
  };
  const press = async (key, code = key, vk = 0) => {
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
  };
  const typeText = (text) => app.send("Input.insertText", { text });
  const pressButton = (label) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${MAIN} button`)})].find((x) => (x.getAttribute("aria-label") || x.textContent.trim()) === ${J(label)} && !x.disabled); b?.click(); return !!b; })()`);
  /** Waits out a save of its own: no word that needs the member, and a moment past the 700ms pause and its upload. */
  const landed = async () => {
    await sleep(2200);
    await app.until(`!document.querySelector(${J(`${MAIN} .dlv-save.is-saving`)})`, 15_000).catch(() => {});
    await sleep(500);
  };
  /** A file Expanded, afresh: away from any file first (the shared surface would take the same one up again). */
  const open = async (key) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!document.querySelector(${J(MAIN)})`, 15_000).catch(() => {});
    await sleep(650);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[key].deliverable)} } })`);
    await app.until(`!!document.querySelector(${J(`${MAIN} :is(${READY[key]})`)})`, 45_000);
    await sleep(900);
  };
  /** A text kind in Edit, typed into at its start. */
  const editText = async (key, text) => {
    await open(key);
    if (key !== "csv") {
      await pressButton("Edit");
      await app.until(`!!document.querySelector(${J(`${MAIN} .dla-ed-text`)})`, 10_000);
      await app.run(`(() => { const t = document.querySelector(${J(`${MAIN} .dla-ed-text`)}); t.focus(); t.setSelectionRange(0, 0); return true; })()`);
      await typeText(text);
    } else {
      await clickAt(`${MAIN} .dla-grid-row:nth-child(2) [aria-colindex="3"]`, 0, 2);
      await app.until(`!!document.querySelector(${J(`${MAIN} textarea.dla-grid-in`)})`, 8_000);
      await app.run(`(document.querySelector(${J(`${MAIN} textarea.dla-grid-in`)}).select(), true)`);
      await typeText(text);
      await press("Enter", "Enter", 13);
    }
  };

  /** The PDF in Edit, Redact chosen, one area staged by a drag across the first page's first lines. */
  const stageRedaction = async () => {
    await openPdfText(app, w);
    if (!(await pressButton("Redact"))) throw new Error("no Redact tool");
    await sleep(400);
    const r = await app.run(`(() => { const c = document.querySelector(${J(`${MAIN} .dla-pdf-canvas`)}); const b = c.getBoundingClientRect(); return { x: Math.round(b.left + b.width * 0.2), y: Math.round(b.top + Math.min(b.height * 0.3, 300)), w: Math.round(b.width * 0.35) }; })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
    for (let i = 1; i <= 8; i++) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + (r.w * i) / 8, y: r.y + 3 * i, button: "left", buttons: 1 });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x + r.w, y: r.y + 24, button: "left", clickCount: 1 });
    await app.until(`!!document.querySelector(${J(`${MAIN} .pdfe-apply-redactions`)})`, 8_000);
    await sleep(800);
  };
  /** Edit left, the staged areas removed (never applied to the showcase file), so nothing waits on a reload. */
  const leavePdf = async () => {
    await app.run(`(window.confirm = (m) => !/^Redact/.test(String(m)), document.querySelector(${J(`${MAIN} .pdfe-toggle`)})?.click(), true)`);
    await sleep(900);
    await app.run(`(window.confirm = () => true, true)`);
  };

  /** How many values the workbook's frames have typed, so each frame's is new. */
  let sheetEdits = 0;
  const VIEWS = [
    {
      name: "xlsx-autosaved",
      open: async () => {
        await open("xlsx");
        // Double-clicked open (a single click only picks the cell), a value of its own each frame (the same value again
        // would be no edit), and saved by itself: the revision moves on.
        await clickAt(`${MAIN} .dlv-grid td`, 6, 2);
        await app.until(`document.activeElement?.classList.contains("dlv-cell-input")`, 8_000);
        await app.run(`(document.activeElement.select(), true)`);
        await typeText(String(4200 + ++sheetEdits));
        await press("Enter", "Enter", 13);
        await landed();
      },
    },
    {
      name: "xlsx-file-menu",
      on: ["desktop"],
      open: async () => {
        await open("xlsx");
        const opened = await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${MAIN} [role=menubar] button, ${MAIN} button`)})].find((x) => x.textContent.trim() === "File"); b?.click(); return !!b; })()`);
        if (!opened) throw new Error("no File menu");
        await sleep(500);
      },
    },
    {
      name: "docx-autosaved",
      open: async () => {
        await open("docx");
        await clickAt(`${MAIN} .dlv-office-doc .dlv-para`, 1);
        await press("End", "End", 35);
        await typeText(" Updated for the regional leads.");
        await landed();
      },
    },
    { name: "pptx", open: () => open("pptx") },
    { name: "pdf-edit", open: () => openPdfText(app, w), after: () => app.run(`(document.querySelector(${J(`${MAIN} .pdfe-toggle`)})?.click(), true)`) },
    {
      // Step 4 (#43660 P2-2): Apply redactions (N) in the sub-bar, its words and count drawn at every width (a phone's
      // foot too), on the Redact tool ...
      name: "pdf-redact-staged",
      open: () => stageRedaction(),
      after: () => leavePdf(),
    },
    {
      // ... and still there once another tool is chosen (Select): staged areas are never saved by themselves.
      name: "pdf-redact-select",
      open: async () => {
        await stageRedaction();
        if (!(await pressButton("Select"))) throw new Error("no Select tool");
        await sleep(700);
        const shown = await app.run(`(() => { const b = document.querySelector(${J(`${MAIN} .pdfe-apply-redactions`)}); const w = b?.querySelector(".pdfe-tool-word"); return !!b && !!w && w.getBoundingClientRect().width > 4; })()`);
        if (!shown) throw new Error("Apply redactions (N) not drawn with its words under Select");
      },
      after: () => leavePdf(),
    },
    { name: "md-autosaved", open: async () => (await editText("md", "Kickoff moved to Monday.\n\n"), await landed()) },
    { name: "ts-autosaved", open: async () => (await editText("ts", "// Reviewed\n"), await landed()) },
    { name: "csv-autosaved", open: async () => (await editText("csv", "Gulf North"), await landed()) },
    {
      name: "ts-save-failed",
      on: ["desktop", "phone"],
      open: async () => {
        await open("ts");
        await app.run(SABOTAGE("fail"));
        await pressButton("Edit");
        await app.until(`!!document.querySelector(${J(`${MAIN} .dla-ed-text`)})`, 10_000);
        await app.run(`(() => { const t = document.querySelector(${J(`${MAIN} .dla-ed-text`)}); t.focus(); t.setSelectionRange(0, 0); return true; })()`);
        await typeText("// Retry me\n");
        await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-save.is-error`)})`, 15_000);
        await sleep(400);
      },
      // Retry, so the page is left with nothing waiting.
      after: async () => {
        await pressButton("Retry");
        await landed();
      },
    },
    {
      name: "ts-conflict",
      on: ["desktop", "phone"],
      open: async () => {
        await open("ts");
        await app.run(SABOTAGE("conflict"));
        await pressButton("Edit");
        await app.until(`!!document.querySelector(${J(`${MAIN} .dla-ed-text`)})`, 10_000);
        await app.run(`(() => { const t = document.querySelector(${J(`${MAIN} .dla-ed-text`)}); t.focus(); t.setSelectionRange(0, 0); return true; })()`);
        await typeText("// Mine\n");
        await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-save.is-conflict`)})`, 15_000);
        await sleep(400);
      },
      after: async () => {
        await app.run(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Discard edits"); b?.click(); return true; })()`);
        await sleep(400);
        // The discard asks first: yes.
        await app.run(`(() => { const b = [...document.querySelectorAll("[role=dialog] button, [role=alertdialog] button")].find((x) => /Discard|Drop|Yes/.test(x.textContent)); b?.click(); return true; })()`);
        await sleep(400);
      },
    },
  ];

  // Any dialog the page opens (a discard's confirm, a leave warning) is answered yes, so no run stalls on one.
  await app.send("Page.enable", {}).catch(() => {});
  for (const d of DEVICES) {
    await device(app, d);
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), window.confirm = () => true, true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await app.run(`(window.confirm = () => true, true)`);
      await sleep(400);
      for (const v of VIEWS) {
        if (v.on && !v.on.includes(d.name)) continue;
        const file = `${v.name}-${d.name}-${mode.name}.${FORMAT === "jpeg" ? "jpg" : FORMAT}`;
        let missing = null;
        try {
          await v.open();
        } catch (e) {
          missing = String(e?.message ?? e).slice(0, 240);
        }
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
        const facts = await app.run(FACTS).catch(() => null);
        const g = await app.send("Page.captureScreenshot", FORMAT === "png" ? { format: "png" } : { format: FORMAT, quality: QUALITY });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        audit.push({ file, view: v.name, device: d.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file} ${J(facts)}${missing ? `: ${missing}` : ""}`);
        if (v.after) await v.after().catch(() => {});
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
        await sleep(200);
      }
    }
  }
} finally {
  writeFileSync(join(out, "audit.json"), J(audit, null, 1));
  await app.close();
}
const bad = audit.filter((a) => a.facts && (a.facts.saveTool || a.facts.unsavedDot || /^(Unsaved|Saving|Saved)$/.test(a.facts.word ?? "") || a.facts.notice.some((n) => /restored/i.test(n))));
console.log(`${audit.length} pictures in ${out}; ${audit.filter((a) => a.missing).length} with something missing; ${bad.length} showing a Save tool, an unsaved dot, a save word or an Edits restored line`);
for (const b of bad) console.log(`BAD ${b.file} ${J(b.facts)}`);
process.exit(0);
