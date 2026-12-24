// Pictures of the views the DL-2C follow-up touches (`waves/active #30585`), for the 4-layer UI gate's layer 3 (a visual
// critique by eye): (1) an Expanded diff with Find painting inside its shadow root, and its steer field alone while the
// thread's turn runs (no thread's line over it, #37267; Open thread in More); (2) Compare with the stepper's change
// marked on the main side, and an ask's pinned proposal in Compare (the proposal on the after side, the banner offering Review alone); (3) Find across a workbook's
// sheets, stepped onto the second sheet; (4) the Files reader on a machine file that is a deliverable (Send, Open thread,
// never Start thread). On a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger),
// in Dark and in Light. Not a test: a view that does not open is still shot, and named in manifest.json.
//
//   CHROME=… [SHOT_DEVICES=desktop,tablet] [SHOT_SURFACES=…] node test/dl2c-followup-shots.mjs <folder>
//
// Besides each 2x PNG, a 1x WebP (`<name>.webp`, quality SHOT_WEBP_Q or 70) small enough to hand on.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32 } from "node:zlib";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "dl2c-followup-shots");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const only = (process.env.SHOT_DEVICES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
if (only.length) DEVICES.splice(0, DEVICES.length, ...DEVICES.filter((d) => only.includes(d.name)));
const ONLY_SURFACES = (process.env.SHOT_SURFACES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const WEBP_Q = Number(process.env.SHOT_WEBP_Q ?? 70);
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const DIFF = `diff --git a/src/budget.rs b/src/budget.rs
--- a/src/budget.rs
+++ b/src/budget.rs
@@ -1,8 +1,9 @@
 /// The quarter's budget, by region.
 pub struct Budget {
-    pub gulf: u64,
+    pub gulf: u64,
+    pub maghreb: u64,
     pub levant: u64,
 }
 impl Budget {
-    pub fn total(&self) -> u64 { self.gulf + self.levant }
+    pub fn total(&self) -> u64 { self.gulf + self.levant + self.maghreb }
 }
`;

/** A zip with its entries stored (no compression): enough for an .xlsx (as deliverables-seed.mjs builds one). */
function zip(files) {
  const locals = [];
  const centrals = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(at, 42);
    centrals.push(central, nameBytes);
    at += 30 + nameBytes.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** A workbook of two sheets ("Summary", "Detail"), "Levant" on both, as .xlsx bytes. */
function twoSheets() {
  const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const sheet = (table) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${table
      .map((row, r) => `<row r="${r + 1}">${row.map((v, c) => (typeof v === "number" ? `<c r="${String.fromCharCode(65 + c)}${r + 1}"><v>${v}</v></c>` : `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join("")}</row>`)
      .join("")}</sheetData></worksheet>`;
  const NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return zip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Detail" sheetId="2" r:id="rId3"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${NS}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": sheet([["Region", "Budget"], ["Gulf", 42000], ["Levant", 23000], ["Maghreb", 20000]]),
    "xl/worksheets/sheet2.xml": sheet([["Levant detail", ""], ["Month", "Spent"], ["October", 4100], ["November", 5300], ["Levant Q4", 14980]]),
  });
}

function seed(hub) {
  const said = [];
  const w = seedDeliverables(hub);
  const tryIt = (what, f) => {
    try {
      return f();
    } catch (e) {
      said.push(`${what}: ${String(e.message).slice(0, 300)}`);
      return null;
    }
  };
  // A diff, drawn by `@pierre/diffs` in a shadow root: Find paints there.
  w.diff = tryIt("diff", () => registerKept(hub, { project: w.project, thread: w.thread, name: "budget.diff", mime: "text/x-diff", bytes: Buffer.from(DIFF) }));
  // An ask pinning the proposal (rev 3): Compare puts it after, its base before.
  w.proposalAsk = tryIt("proposal ask", () => {
    const title = `Take the Levant move ${Date.now().toString(36)}`;
    cmd(hub, "ask.raise", { thread: w.thread, title, context: "Rev 3 moves 2,000 from Levant to Maghreb.", parts: [{ id: "ok", kind: "approve", action: "Take rev 3", does: "Makes rev 3 the budget.", where: "Q4 budget.xlsx", undo: "Keep rev 2." }] }, w.thread);
    const ask = rows(hub, "ask").find((a) => a.title === title)?.id ?? null;
    if (ask) cmd(hub, "deliverable.pin", { ask, deliverables: [{ deliverable: w.deliverable, revision: w.proposal }] });
    return ask;
  });
  // A workbook of two sheets for Find across them.
  w.sheets = tryIt("workbook", () => registerKept(hub, { project: w.project, thread: w.thread, name: "Regions.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: twoSheets() }));
  // The workbook on the Studio machine, registered as the thread's deliverable: Files opens it as that deliverable.
  w.fileDeliverable = w.node
    ? tryIt("machine file", () => {
        const reg = cmd(hub, "deliverable.register", { ...(w.project ? { project: w.project } : {}), thread: w.thread, name: "Q4 budget.xlsx", media_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", source: { kind: "node", node: w.node, path: w.filePath } });
        return J(reg).match(/"(del_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1] ?? null;
      })
    : null;
  w.said = said;
  return w;
}

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const w = seed(app.hub);
  console.log(`seeded ${J(w)}`);
  await sleep(500);
  const go = (screen, project = w.project) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 30_000) => app.until(expr, ms).then(() => true, () => false);
  const has = (sel) => `!!document.querySelector(${J(sel)})`;
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const SURFACE = "section.dlv:not([data-placement=inline])";
  const press = (label) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${SURFACE} button, ${SURFACE} [role=menuitem], ${SURFACE} [aria-label]`)})].find((x) => x.textContent.trim() === ${J(label)} || x.getAttribute("aria-label") === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
  const expand = async () => {
    const placement = await app.run(`document.querySelector(${J(SURFACE)})?.dataset.placement ?? null`);
    if (placement === "fullpage" || placement === "mobile" || placement === "compare") return true;
    if (!(await press("Expand"))) return false;
    return wait(`["fullpage","mobile"].includes(document.querySelector(${J(SURFACE)})?.dataset.placement)`, 15_000);
  };
  /** Find in file with `q` typed: its bar icon, else Ctrl+F on the surface. */
  const find = async (q) => {
    if (!(await app.run(`!!document.querySelector(${J(`${SURFACE} .dlv-find-input`)})`))) {
      if (!(await press("Find in file"))) await app.run(`document.querySelector(${J(SURFACE)})?.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }))`);
    }
    if (!(await wait(has(`${SURFACE} .dlv-find-input`), 8_000))) return false;
    await app.run(`(() => { const i = document.querySelector(${J(`${SURFACE} .dlv-find-input`)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ${J(q)}); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await sleep(700);
    return true;
  };

  const SURFACES = [
    {
      name: "expanded-diff-find-idle",
      async open() {
        if (!w.diff) return `no diff: ${w.said.join("; ")}`;
        await go({ kind: "deliverable", id: w.diff });
        if (!(await wait(has(SURFACE)))) return "the diff did not open";
        if (!(await expand())) return "no Expand";
        await wait(`[...document.querySelectorAll(${J(`${SURFACE} *`)})].some((e) => e.shadowRoot)`, 15_000);
        if (!(await find("levant"))) return "Find did not open";
        return null;
      },
    },
    {
      name: "expanded-diff-thread-live",
      async open() {
        if (!w.diff) return `no diff: ${w.said.join("; ")}`;
        await go({ kind: "deliverable", id: w.diff });
        if (!(await wait(has(SURFACE)))) return "the diff did not open";
        if (!(await expand())) return "no Expand";
        // A turn of the thread runs (the stand-in node tells it entry by entry): no thread's line, and no Steer foot (#38561).
        try {
          cmd(app.hub, "thread.send", { thread: w.thread, text: "Check the Levant line again." });
        } catch (e) {
          return `no turn: ${String(e.message).slice(0, 200)}`;
        }
        await sleep(1500);
        if (await wait(has(`${SURFACE} .dlv-steer-foot`), 500)) return "a Steer foot is still drawn";
        if (await wait(has(`${SURFACE} .dlv-live`), 500)) return "a thread's line is still drawn at the foot";
        return null;
      },
    },
    {
      name: "compare-stepper-mark",
      async open() {
        await go({ kind: "deliverable", id: w.deliverable, view: "compare" });
        if (!(await wait(has(`${SURFACE}[data-placement=compare]`)))) return "Compare did not open";
        await sleep(1500);
        await press("Next change");
        await sleep(900);
        return null;
      },
    },
    {
      name: "ask-proposal-compare",
      async open() {
        if (!w.proposalAsk) return `no proposal ask: ${w.said.join("; ")}`;
        await go({ kind: "needs", ask: w.proposalAsk });
        if (!(await wait(has(SURFACE)))) return "the ask shows no pinned file";
        // Review opens Compare once the file's revisions are read: pressed again until it does (at most 20 s).
        const compared = has(`${SURFACE}[data-placement=compare]`);
        let opened = false;
        for (let n = 0; n < 20 && !opened; n++) {
          (await press("Review")) || (await press("Compare"));
          opened = await wait(compared, 1_000);
        }
        if (!opened) return "Compare did not open";
        await sleep(1500);
        return null;
      },
    },
    {
      name: "sheet-find-across",
      async open() {
        if (!w.sheets) return `no workbook: ${w.said.join("; ")}`;
        await go({ kind: "deliverable", id: w.sheets });
        if (!(await wait(has(SURFACE)))) return "the workbook did not open";
        if (!(await expand())) return "no Expand";
        if (!(await wait(has(`${SURFACE} .dlv-sheet-find input`), 20_000))) return "no sheet Find";
        await app.run(`(() => { const i = document.querySelector(${J(`${SURFACE} .dlv-sheet-find input`)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "levant"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
        // Enter until the match is on another sheet (at most five steps).
        for (let n = 0; n < 5; n++) {
          await app.run(`document.querySelector(${J(`${SURFACE} .dlv-sheet-find input`)})?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
          await sleep(700);
          if (await app.run(`/·/.test(document.querySelector(${J(`${SURFACE} .dlv-sheet-find .dlv-readout`)})?.textContent ?? "") && !/Summary/.test(document.querySelector(${J(`${SURFACE} .dlv-sheet-find .dlv-readout`)})?.textContent ?? "")`)) break;
        }
        return null;
      },
    },
    {
      name: "files-deliverable-reader",
      async open() {
        if (!w.node || !w.fileDeliverable) return `no machine file deliverable: ${w.said.join("; ")}`;
        await go({ kind: "files", node: w.node, path: w.filePath }, null);
        if (!(await wait(has(`section.dlv[data-context=files]`), 30_000))) return "the reader did not open";
        await sleep(1200);
        return null;
      },
    },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of SURFACES) {
        if (ONLY_SURFACES.length && !ONLY_SURFACES.includes(s.name)) continue;
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const facts = await app
          .run(`(() => {
            const s = document.querySelector(${J(SURFACE)});
            const all = (root, sel) => { const out = [...root.querySelectorAll(sel)]; for (const e of root.querySelectorAll("*")) if (e.shadowRoot) out.push(...all(e.shadowRoot, sel)); return out; };
            const text = (sel) => s?.querySelector(sel)?.textContent?.trim() ?? null;
            const reg = globalThis.CSS?.highlights;
            return {
              surface: s ? { placement: s.dataset.placement, context: s.dataset.context } : null,
              find: text(".dlv-find .dlv-readout, .dlv-find [role=status]"),
              findPainted: reg?.get("dlv-find")?.size ?? null,
              findInShadow: reg?.get("dlv-find") ? [...reg.get("dlv-find")].filter((r) => r.startContainer.getRootNode() instanceof ShadowRoot).length : null,
              threadLine: s ? !!s.querySelector(".dlv-live") : null,
              send: s ? [...s.querySelectorAll(".dlv-tray-foot .dlv-btn.is-primary")].map((b) => b.getAttribute("aria-label") ?? b.textContent.trim()) : [],
              stepper: text(".dlv-step-pill"),
              marks: s ? all(s, "[data-dlv-mark]").length : 0,
              banner: s ? [...s.querySelectorAll(".dlv-proposal button, .dlv-banner button")].map((b) => b.textContent.trim()) : [],
              sheetFind: text(".dlv-sheet-find .dlv-readout"),
              activeSheet: s?.querySelector("[role=tab][aria-selected=true]")?.textContent?.trim() ?? null,
              alerts: s ? [...s.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim().slice(0, 120)) : [],
            };
          })()`)
          .catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        if (facts) facts.said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
        await app.shot(join(out, file));
        try {
          const g = await app.send("Page.captureScreenshot", { format: "webp", quality: WEBP_Q, clip: { x: 0, y: 0, width: device.width, height: device.height, scale: 0.5 } });
          writeFileSync(join(out, file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
        } catch (e) {
          console.log(`no WebP for ${file}: ${String(e?.message ?? e).slice(0, 200)}`);
        }
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
for (const m of missed) console.log(`  MISSING ${m.file}: ${m.missing}`);
process.exit(0);
