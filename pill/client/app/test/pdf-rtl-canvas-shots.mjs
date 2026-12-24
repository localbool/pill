// Pictures of a PDF in a right-to-left app, for looking at by eye: the UI quality gate's screenshot pack for
// itm_01MAFZCTH26ZFMFGH0MV4HWXKX (pdf-rtl-canvas-browser.test.mjs holds the pixels). The real app on a real hub
// (browser.mjs), a vendor contract kept by the hub and opened as a deliverable, on a desktop (1440x900, a mouse), a
// tablet (834x1194, a finger) and a phone (390x844, a finger), Dark and Light:
//
//   reader-rtl     the page as read, with the Thumbnails rail where the view has room for it
//   reader-ltr     the same, left to right
//   pages-rtl      Edit, the Pages organizer open, a blank page added: every canvas drawn again from the edited bytes
//   pages-ltr      the same, left to right
//   signature-rtl  Edit, the signature pad with a name typed
//   popup-rtl      Edit, words chosen on the page and their bar over them (desktop and phone)
//   find-rtl       Edit, Find open beside Pages (desktop)
//   form-rtl       Edit, the form on the last page filled in Arabic and English (desktop and phone)
//
// And the editor's own parts in either app (itm_01MAG5W1AFYAETNZC00EQ3FCC0), each view `-rtl` and `-ltr`:
//
//   plain          the signature pad with a name typed and its Plain face chosen
//   placed         that signature put on the page, on clear paper
//   arabic         the same with a name in Arabic
//   rest, hover    Pages with nothing chosen, a mouse away from it and on page 2 (desktop)
//   mixed          Pages of a 16:9 slide, a Letter page and a 2.35:1 slide (phone)
//   chosen         Pages, page 1 in view and page 2 chosen: a box ticked beside boxes that are not
//   panel          the same as chosen, in the Side Panel beside the thread (desktop)
//   drag           a finger mid-drag on the phone's Pages strip: page 3 held before page 2, the line where it would land
//
// The desktop's Chrome hovers with a fine pointer, as a mouse's does: a page's box and grip show when it is pointed at.
//
//   CHROME=… [ONLY=reader-rtl] [DIST=<another build>] node test/pdf-rtl-canvas-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";
import { mixedPdf, rtlPdf } from "./pdf-fixtures.mjs";
import { pageDrawn } from "./pdf-page-drawn.mjs";

const out = resolve(process.argv[2] ?? "pdf-rtl-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const only = (process.env.ONLY ?? "").split(",").filter(Boolean);

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];
/** The devices a view is taken on, where not all three. */
const ON = { "popup-rtl": ["desktop", "phone"], "find-rtl": ["desktop"], "form-rtl": ["desktop", "phone"], "drag-rtl": ["phone"], "drag-ltr": ["phone"], "rest-rtl": ["desktop"], "rest-ltr": ["desktop"], "hover-rtl": ["desktop"], "hover-ltr": ["desktop"], "mixed-rtl": ["phone"], "mixed-ltr": ["phone"], "panel-rtl": ["desktop"], "panel-ltr": ["desktop"] };
const VIEWS = ["reader-rtl", "reader-ltr", "pages-rtl", "pages-ltr", "signature-rtl", "popup-rtl", "find-rtl", "form-rtl", "plain-rtl", "plain-ltr", "placed-rtl", "placed-ltr", "arabic-rtl", "arabic-ltr", "rest-rtl", "rest-ltr", "hover-rtl", "hover-ltr", "mixed-rtl", "mixed-ltr", "chosen-rtl", "chosen-ltr", "panel-rtl", "panel-ltr", "drag-rtl", "drag-ltr"].filter((v) => only.length === 0 || only.includes(v));
const OPEN = `document.querySelector("section.dlv:not([data-placement=inline])")`;
const button = (label) => `[...${OPEN}.querySelectorAll("button")].find((b) => b.offsetParent !== null && (b.getAttribute("aria-label") === ${J(label)} || b.textContent.trim() === ${J(label)}))`;

const app = await openApp({ width: 1440, height: 900, hover: true, ...(process.env.DIST ? { dist: resolve(process.env.DIST) } : {}) });
const manifest = [];
const missed = [];
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Vendor contract ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  // A file of its own for each picture: an edit saves itself, so one shared by them all would gain a page each time.
  const contract = () => registerKept(app.hub, { project, thread, name: "Vendor renewal.pdf", mime: "application/pdf", bytes: Buffer.from(rtlPdf()) });
  const slides = () => registerKept(app.hub, { project, thread, name: "Board update.pdf", mime: "application/pdf", bytes: Buffer.from(mixedPdf()) });
  const press = async (label) => {
    await app.until(`!!(${button(label)})`, 15_000);
    await app.run(`(${button(label)}.click(), true)`);
  };
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-hover", value: "none" }] : [] });
    for (const mode of ["dark", "light"])
      for (const view of VIEWS.filter((v) => ON[v]?.includes(d.name) ?? true)) {
        const tag = `${view}-${d.name}-${mode}`;
        try {
          const id = view.startsWith("mixed") ? slides() : contract();
          await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), sessionStorage.clear(), window.__leaving = true, true)`);
          await app.send("Page.reload", {});
          await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col')", 30_000);
          await app.run(`(document.documentElement.dir = ${J(view.endsWith("ltr") ? "ltr" : "rtl")}, true)`);
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
          await app.until(`!!${OPEN} && !document.querySelector("section.dlv[data-placement=panel]") && ${pageDrawn(OPEN)}`, 45_000);
          if (view.startsWith("panel")) {
            await app.until(`!!document.querySelector("section.dlv .dlv-beside")`, 15_000);
            await app.run(`(document.querySelector("section.dlv .dlv-beside").click(), true)`);
            await app.until(`${OPEN}?.dataset.placement === "panel" && ${pageDrawn(OPEN)}`, 45_000);
          }
          let rail = false;
          if (view.startsWith("reader")) {
            rail = await app.run(`!!(${button("Thumbnails")})`);
            if (rail) {
              await press("Thumbnails");
              await app.until(`[...document.querySelectorAll(".pdfe-rail-list canvas")].filter((c) => c.style.aspectRatio).length >= 3`, 20_000);
            }
          } else {
            await press("Edit");
            await app.until(`!!document.querySelector(".pdfe-bar")`, 30_000);
            if (view.startsWith("pages")) {
              await press("Pages");
              await press("Add a blank page after page 3");
              // On a tablet and a phone Pages is a sheet that scrolls sideways: only the thumbnails in view are drawn.
              await app.until(`(() => { const l = document.querySelector(".pdfe-organizer .pdfe-thumbs"), all = [...l.querySelectorAll("[data-page]")], b = l.getBoundingClientRect(); const seen = all.filter((e) => { const r = e.getBoundingClientRect(); return r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom; }); return all.length === 4 && seen.length > 0 && seen.every((e) => e.querySelector("canvas").style.aspectRatio); })()`, 20_000);
            } else if (view === "popup-rtl") {
              // A choice is let go when the text layer is drawn again (Edit's first draw), and the bar stands once one has
              // held still for a moment: made again, with time to stand between, until it does.
              for (let i = 0; i < 20 && !(await app.run(`!!document.querySelector(".pdfe-markup")`)); i++) {
                await app.run(`(() => { const s = [...document.querySelectorAll(".textLayer span")].find((s) => s.textContent.startsWith("Annual fee")); if (s) { const r = document.createRange(); r.selectNodeContents(s); const g = getSelection(); g.removeAllRanges(); g.addRange(r); } return true; })()`);
                await wait(600);
              }
              await app.until(`!!document.querySelector(".pdfe-markup")`, 2_000);
            } else if (view === "find-rtl") {
              await press("Pages");
              await press("Find");
              await app.until(`!!document.querySelector(".pdfe-find input")`, 10_000);
              await app.run(`(() => { const i = document.querySelector(".pdfe-find input"); i.value = "agreement"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
            } else if (view === "form-rtl") {
              await app.run(`(() => { const i = document.querySelector(".dla-pageno input"); i.value = "3"; i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
              await app.until(`[...document.querySelectorAll(".textLayer span")].some((s) => s.textContent === "Signatures")`, 20_000);
              await press("Fill form");
              await app.until(`document.querySelectorAll(".pdfe-overlay [data-field]").length === 3`, 20_000);
              for (const [name, value] of [["company", "شركة ABC للتجارة"], ["country", "الإمارات"], ["terms", "يسري هذا العقد لمدة 24 شهرا.\nRenews on 1 January."]]) {
                const at = `document.querySelector('.pdfe-overlay [data-field="${name}"]')`;
                const set = (el) => `(() => { const f = ${el}; f.focus(); f.value = ${J(value)}; for (const e of ["input", "change"]) f.dispatchEvent(new Event(e, { bubbles: true })); f.blur(); return true; })()`;
                if (await app.run(`${at}.matches("button")`)) {
                  await app.run(`(${at}.click(), true)`);
                  await app.until(`!!document.querySelector("[data-fsheet-input]")`, 10_000);
                  await app.run(set(`document.querySelector("[data-fsheet-input]")`));
                  await app.run(`(document.querySelector(".pdfe-fsheet-done")?.click(), true)`);
                  await app.until(`!document.querySelector(".pdfe-fsheet")`, 10_000);
                } else await app.run(set(at));
                await app.until(`!document.querySelector(".pdfe-bar[data-busy]")`, 20_000);
              }
            } else if (/^(chosen|panel|drag|rest|hover|mixed)-/.test(view)) {
              await press("Pages");
              await app.until(`document.querySelectorAll(".pdfe-organizer .pdfe-thumb").length === 3`, 20_000);
              if (/^(chosen|panel)-/.test(view)) await app.run(`(document.querySelector('.pdfe-organizer [aria-label="Select page 2"]').click(), true)`);
              else if (view.startsWith("rest") || view.startsWith("hover")) {
                const [x, y] = await app.run(`(() => { const r = document.querySelector(${J(view.startsWith("hover") ? '.pdfe-thumb[data-page="1"] .pdfe-thumb-page' : ".dla-pdf-page")}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + 90]; })()`);
                await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
              } else if (view.startsWith("drag")) {
                await wait(400);
                // Page 3's grip in view, page 2 beside it; then page 3 held over the half of page 2 it comes before.
                await app.run(`(() => { const l = document.querySelector(".pdfe-thumbs"); l.scrollLeft = getComputedStyle(l).direction === "rtl" ? -60 : 170; return true; })()`);
                await wait(300);
                const at = await app.run(`(() => { const g = document.querySelector('.pdfe-thumb[data-page="2"] .pdfe-thumb-grip').getBoundingClientRect(), c = document.querySelector('.pdfe-thumb[data-page="1"]').getBoundingClientRect(), rtl = getComputedStyle(document.querySelector(".pdfe-thumbs")).direction === "rtl"; return { from: [(g.left + g.right) / 2, (g.top + g.bottom) / 2], to: [rtl ? c.right - c.width / 4 : c.left + c.width / 4, c.top + 70] }; })()`);
                await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.from[0], y: at.from[1] }] });
                for (let k = 1; k <= 8; k++) await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.from[0] + ((at.to[0] - at.from[0]) * k) / 8, y: at.from[1] + ((at.to[1] - at.from[1]) * k) / 8 }] });
                await app.until(`!!document.querySelector('.pdfe-thumb[data-page="1"][data-drop]') && !!document.querySelector('.pdfe-thumb[data-page="2"][data-lifted]')`, 5_000);
              }
              await app.until(`(() => { const l = document.querySelector(".pdfe-organizer .pdfe-thumbs"), b = l.getBoundingClientRect(); return [...l.querySelectorAll("[data-page]")].filter((e) => { const r = e.getBoundingClientRect(); return r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom; }).every((e) => e.querySelector("canvas").style.aspectRatio); })()`, 20_000);
            } else {
              await press("Sign");
              await press("Type");
              await app.until(`!!document.querySelector(".pdfe-type input")`, 10_000);
              await app.run(`(() => { const i = document.querySelector(".pdfe-type input"); i.value = ${J(view.startsWith("arabic") ? "محمد علي" : "Ada Lovelace")}; i.dispatchEvent(new Event("input", { bubbles: true })); i.blur(); return true; })()`);
              if (!view.startsWith("signature")) {
                await app.run(`(document.querySelectorAll(".pdfe-face")[1].click(), true)`);
                await app.until(`document.querySelectorAll(".pdfe-face")[1].getAttribute("aria-checked") === "true"`, 5_000);
              }
              if (view.startsWith("placed") || view.startsWith("arabic")) {
                await press("Use signature");
                await app.until(`!document.querySelector(".pdfe-dialog")`, 10_000);
                await wait(300);
                const [x, y] = await app.run(`(() => { const r = document.querySelector(".dla-pdf-page").getBoundingClientRect(); return [r.left + r.width * 0.75, r.top + r.height * 0.24]; })()`);
                for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
                await app.until(`!!(${button("Undo")}) && !(${button("Undo")}).disabled && !document.querySelector(".pdfe-bar[data-busy]")`, 20_000);
              }
            }
          }
          await wait(1200);
          await app.until(pageDrawn(OPEN), 20_000);
          await app.shot(join(out, `${tag}.png`));
          if (view.startsWith("drag")) await app.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
          const dir = await app.run(`({ app: getComputedStyle(document.documentElement).direction, surface: getComputedStyle(${OPEN}).direction, page: getComputedStyle(${OPEN}.querySelector(".dla-pdf-page")).direction, hover: matchMedia("(hover: hover)").matches, fine: matchMedia("(pointer: fine)").matches })`);
          manifest.push({ file: `${tag}.png`, view, device: `${d.name} ${d.width}x${d.height} ${d.touch ? "coarse" : "fine"}`, mode, rail, dir });
          console.log(`ok   ${tag} rail ${rail} ${J(dir)}`);
        } catch (e) {
          missed.push(tag);
          console.log(`MISS ${tag}: ${String(e?.message ?? e).slice(0, 400)}`);
          await app.shot(join(out, `MISS-${tag}.png`)).catch(() => {});
        }
      }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J({ taken: manifest.length, missed, manifest }, null, 2));
  await app.close();
}
console.log(`taken ${manifest.length}, missed ${missed.length}`);
process.exit(missed.length === 0 && manifest.length > 0 ? 0 : 1);
