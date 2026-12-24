// Pictures of a PDF form value the engine refused, for looking at by eye (the UI quality gate's layer 3, and the owner's
// sign-off): the real app on a real hub (browser.mjs), a vendor contract kept by the hub and opened as a deliverable, on
// a desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), Dark and Light:
//
//   page    the company refused: its words still in its field, marked, and the notice that names it
//   sheet   the same field open again in the foot's sheet, with its words and the reason (where it fills in the sheet)
//
// Then Revert is pressed in what the last picture shows: the value saved before is back, unmarked, with no notice.
//
//   CHROME=… [DIST=<another build>] node test/pdf-form-refusal-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";
import { rtlPdf } from "./pdf-fixtures.mjs";
import { pageDrawn } from "./pdf-page-drawn.mjs";

const out = resolve(process.argv[2] ?? "pdf-form-refusal-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];
const OPEN = `document.querySelector("section.dlv:not([data-placement=inline])")`;
const button = (label) => `[...${OPEN}.querySelectorAll("button")].find((b) => b.offsetParent !== null && (b.getAttribute("aria-label") === ${J(label)} || b.textContent.trim() === ${J(label)}))`;
const field = (name) => `document.querySelector('.pdfe-overlay [data-field="${name}"]')`;

const app = await openApp({ width: 1440, height: 900, hover: true, ...(process.env.DIST ? { dist: resolve(process.env.DIST) } : {}) });
const manifest = [];
const missed = [];
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Vendor contract ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const press = async (label) => {
    await app.until(`!!(${button(label)})`, 15_000);
    await app.run(`(${button(label)}.click(), true)`);
  };
  /** Words put in a field as typing leaves them, then left. */
  const fill = async (name, value) => {
    const set = (el) => `(() => { const f = ${el}; f.focus(); f.value = ${J(value)}; for (const e of ["input", "change"]) f.dispatchEvent(new Event(e, { bubbles: true })); f.blur(); return true; })()`;
    if (await app.run(`${field(name)}.matches("button")`)) {
      await app.run(`(${field(name)}.click(), true)`);
      await app.until(`!!document.querySelector("[data-fsheet-input]")`, 10_000);
      await app.run(set(`document.querySelector("[data-fsheet-input]")`));
      await app.run(`(document.querySelector(".pdfe-fsheet-done").click(), true)`);
      await app.until(`!document.querySelector(".pdfe-fsheet")`, 10_000);
    } else await app.run(set(field(name)));
  };
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-hover", value: "none" }] : [] });
    for (const mode of ["dark", "light"]) {
      const tag = `${d.name}-${mode}`;
      const shot = async (view) => {
        await wait(900);
        await app.shot(join(out, `${view}-${tag}.png`));
        const overflow = await app.run(`Math.max(0, document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth)`);
        manifest.push({ file: `${view}-${tag}.png`, view, device: `${d.name} ${d.width}x${d.height} ${d.touch ? "coarse" : "fine"}`, mode, overflow });
        if (overflow) throw new Error(`${view}: ${overflow}px of sideways overflow`);
        console.log(`ok   ${view}-${tag}`);
      };
      try {
        const id = registerKept(app.hub, { project, thread, name: "Vendor renewal.pdf", mime: "application/pdf", bytes: Buffer.from(rtlPdf()) });
        await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), sessionStorage.clear(), window.__leaving = true, true)`);
        await app.send("Page.reload", {});
        await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col')", 30_000);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
        await app.until(`!!${OPEN} && ${pageDrawn(OPEN)}`, 45_000);
        await press("Edit");
        await app.until(`!!document.querySelector(".pdfe-bar")`, 30_000);
        await app.run(`(() => { const i = document.querySelector(".dla-pageno input"); i.value = "3"; i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
        await app.until(`[...document.querySelectorAll(".textLayer span")].some((s) => s.textContent === "Signatures")`, 20_000);
        await press("Fill form");
        await app.until(`document.querySelectorAll(".pdfe-overlay [data-field]").length === 3`, 20_000);
        await fill("country", "Estonia");
        await fill("terms", "Renews on 1 January.");
        // A value saved first: the refused one stands over it, and the page's drawing of the old one never shows through.
        await fill("company", "Aoyama Trading");
        await app.until(`!document.querySelector(".pdfe-bar[data-busy]")`, 20_000);
        await wait(600);
        await fill("company", "Aoyama 青山 Trading");
        await app.until(`${field("company")}.hasAttribute("data-refused") && document.querySelector(".pdfe-said-t")?.textContent.startsWith("Company not saved.")`, 20_000);
        await app.until(`!document.querySelector(".pdfe-bar[data-busy]")`, 20_000);
        await shot("page");
        if (await app.run(`${field("company")}.matches("button")`)) {
          await app.run(`(${field("company")}.click(), true)`);
          await app.until(`!!document.querySelector(".pdfe-fsheet-why")`, 10_000);
          await shot("sheet");
        }
        await app.run(`(document.querySelector(".pdfe-fsheet .pdfe-do, .pdfe-said .dlv-btn").click(), true)`);
        await app.until(`!${field("company")}.hasAttribute("data-refused") && (${field("company")}.value || ${field("company")}.textContent) === "Aoyama Trading" && !document.querySelector(".pdfe-said, .pdfe-fsheet-why")`, 10_000);
        console.log(`ok   Revert ${tag}`);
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
