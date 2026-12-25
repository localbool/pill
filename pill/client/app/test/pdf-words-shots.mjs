// Pictures of words chosen on a PDF (`adapters/pdfWords.ts`), for looking at by eye (the UI quality gate's layer 3, and
// the owner's sign-off): the real app on a real hub (browser.mjs), a two-column report kept by the hub and opened as a
// deliverable, on a desktop (1440x900, a mouse: textglide), a tablet (834x1194) and a phone (390x844, both a finger: the
// browser's own choice, in the same blue), Dark and Light:
//
//   columns   three lines of the left column chosen, on true paper
//   dim       the same on dim paper (Dark alone: the switch is offered only there)
//   zoom      the same at 400%
//   markup    while editing, words chosen across a yellow highlight and a blue underline, with the words bar
//   browser   on the desktop alone, the same drag as `columns` as the browser itself chooses it
//
// and on the desktop alone, what Notes and Compare draw on the page:
//
//   notes-words  the words chosen, then a note on them being written: still blue, no box (Dark and Light)
//   notes-box    a region boxed for a note, beside a note's own numbered box (Light)
//   compare      two versions side by side, the stepper on their one change (Light). It is not boxed: the stepper is
//                given a PDF change's page alone (`pdfCompareChanges`), never where on it
//
//   CHROME=… node test/pdf-words-shots.mjs <folder>

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";
import { columnsPdf } from "./pdf-fixtures.mjs";
import { pageDrawn } from "./pdf-page-drawn.mjs";

const out = resolve(process.argv[2] ?? "pdf-words-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];
const LEFT = ["Harbour traffic rose in spring", "as two new berths opened and", "the night crane crews doubled"];
const OPEN = `document.querySelector("section.dlv:not([data-placement=inline])")`;
const button = (label) => `[...${OPEN}.querySelectorAll("button")].find((b) => b.offsetParent !== null && (b.getAttribute("aria-label") === ${J(label)} || b.textContent.trim() === ${J(label)}))`;

const app = await openApp({ width: 1440, height: 900, hover: true });
const manifest = [];
const missed = [];
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Harbour report ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const ua = await app.run("navigator.userAgent");
  const press = async (label) => {
    await app.until(`!!(${button(label)}) && !(${button(label)}).disabled`, 15_000);
    await app.run(`(${button(label)}.click(), true)`);
  };
  /** The span holding `words`, in sight, and its box. */
  const spot = (words) => app.run(`(() => { const s = [...${OPEN}.querySelectorAll(".textLayer span")].find((x) => x.textContent.includes(${J(words)})); const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const mouse = (type, p, buttons) => app.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  const choose = async (d, from, to, up = false) => {
    await app.run(`([...${OPEN}.querySelectorAll(".textLayer span")].find((x) => x.textContent.includes(${J(from)})).scrollIntoView({ block: "center", inline: "start" }), true)`);
    await wait(300);
    if (d.touch) {
      // A finger's choice is the browser's own selection over the text layer: set as its handles leave it.
      await app.run(`(() => { const at = (w) => [...${OPEN}.querySelectorAll(".textLayer span")].find((x) => x.textContent.includes(w)).firstChild; const a = at(${J(from)}), b = at(${J(to)}); getSelection().setBaseAndExtent(a, 0, b, b.length); return true; })()`);
    } else {
      const a = await spot(from);
      const b = await spot(to);
      const ends = [{ x: a.x + 1, y: a.y + a.h / 2 }, { x: Math.min(b.x + b.w - 1, d.width - 40), y: b.y + b.h / 2 }];
      const [p, q] = up ? ends.reverse() : ends;
      await mouse("mouseMoved", p, 0);
      await mouse("mousePressed", p, 1);
      for (let k = 1; k <= 8; k++) await mouse("mouseMoved", { x: p.x + ((q.x - p.x) * k) / 8, y: p.y + ((q.y - p.y) * k) / 8 }, 1);
      await wait(100);
      await mouse("mouseReleased", q, 0);
      await mouse("mouseMoved", { x: q.x, y: q.y + 120 }, 0);
    }
    await wait(500);
  };
  const drawn = (words = LEFT[2]) => app.until(`!!${OPEN} && ${pageDrawn(OPEN)} && [...${OPEN}.querySelectorAll(".textLayer span")].some((s) => s.textContent.includes(${J(words)}))`, 45_000);
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    const media = (pointer, hover) => [["pointer", pointer], ["any-pointer", pointer], ["hover", hover], ["any-hover", hover]].map(([name, value]) => ({ name, value }));
    await app.send("Emulation.setEmulatedMedia", { features: d.touch ? media("coarse", "none") : media("fine", "hover") });
    for (const mode of ["dark", "light"]) {
      const tag = `${d.name}-${mode}`;
      const shot = async (view) => {
        await wait(600);
        await app.shot(join(out, `${view}-${tag}.png`));
        const facts = await app.run(`(() => { const s = ${OPEN}; const g = s.querySelector(".textglide-fill path[d]"); return { textglide: !!g, chosen: getSelection().toString().replace(/\\s+/g, " ").trim(), paper: s.querySelector(".dla-pdf-page").dataset.paper, boxed: s.querySelectorAll(".dla-sel").length, bar: !!s.querySelector(".pdfe-markup"), marks: s.querySelectorAll(".pdfe-obj, .pdfe-mark").length, overflow: Math.max(0, document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth) }; })()`);
        manifest.push({ file: `${view}-${tag}.png`, view, device: `${d.name} ${d.width}x${d.height} ${d.touch ? "coarse" : "fine"}`, mode, ...facts });
        if (facts.overflow) throw new Error(`${view}: ${facts.overflow}px of sideways overflow`);
        if (facts.textglide !== (!d.touch && !["browser", "notes-box", "compare"].includes(view))) throw new Error(`${view}: drawn by ${facts.textglide ? "textglide" : "the browser"}`);
        if (facts.boxed !== (view === "notes-box" ? 1 : 0)) throw new Error(`${view}: ${facts.boxed} boxes round a place`);
        if (facts.marks !== (view === "markup" ? 2 : 0)) throw new Error(`${view}: ${facts.marks} marks on the page`);
        console.log(`ok   ${view}-${tag} ${J(facts)}`);
      };
      /** `seed` says more of the file to the hub before it is opened; `as` is how it opens (Compare), `words` a line it then has. */
      const load = async (dim, { seed, as, words } = {}) => {
        // A file of its own for each picture: the editor saves every mark by itself, and the next one would hold it.
        const id = registerKept(app.hub, { project, thread, name: "Harbour report.pdf", mime: "application/pdf", bytes: Buffer.from(columnsPdf()) });
        await seed?.(id);
        await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), sessionStorage.clear(), window.__leaving = true, true)`);
        await app.send("Page.reload", {});
        await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col, .main')", 30_000);
        await app.run(`__pill.go({ project: ${J(project)}, screen: ${J({ kind: "deliverable", id, ...(as ? { view: as } : {}) })} })`);
        await drawn(words);
        if (dim) {
          // The surface's own switch, in its More menu.
          const item = `[...document.querySelectorAll("[role=menu] [role^=menuitem], [role=dialog] button")].find((x) => x.getClientRects().length > 0 && x.textContent.trim().startsWith("Dim paper"))`;
          await app.run(`(${OPEN}.querySelector('[aria-label="More"]').click(), true)`);
          await app.until(`!!(${item})`, 8_000);
          await app.run(`(${item}.click(), true)`);
          await app.until(`${OPEN}.querySelector(".dla-pdf-page").dataset.paper === "dim"`, 8_000);
          await app.run(`(document.querySelector("[role=menu]")?.getClientRects().length && document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })), true)`);
        }
        await wait(700);
      };
      const step = async (view, go) => {
        try {
          await go();
          await shot(view);
        } catch (e) {
          missed.push(`${view}-${tag}`);
          console.log(`MISS ${view}-${tag}: ${String(e?.message ?? e).slice(0, 400)}`);
          await app.shot(join(out, `MISS-${view}-${tag}.png`)).catch(() => {});
        }
      };
      await step("columns", async () => (await load(false), await choose(d, LEFT[0], LEFT[2])));
      // Offered in Dark alone, as the paper is bright only there.
      if (mode === "dark") await step("dim", async () => (await load(true), await choose(d, LEFT[0], LEFT[2])));
      await step("zoom", async () => {
        await load(false);
        await app.until(`(() => { const b = ${button("Zoom in")}; if (!b || b.disabled) return true; b.click(); return false; })()`, 20_000);
        await wait(1200);
        await drawn();
        await wait(800);
        await choose(d, LEFT[0], LEFT[2]);
      });
      await step("markup", async () => {
        await load(false);
        await press("Edit");
        await app.until(`!!document.querySelector(".pdfe-overlay") && !document.querySelector(".pdfe-opening")`, 30_000);
        await wait(900);
        for (const [words, label] of [[LEFT[0], "Highlight"], [LEFT[1], "Underline"]]) {
          await choose(d, words, words);
          await app.until(`!!document.querySelector(${J(`.pdfe-markup [aria-label="${label}"]`)})`, 10_000);
          await app.run(`(document.querySelector(${J(`.pdfe-markup [aria-label="${label}"]`)}).click(), true)`);
          await app.until(`!document.querySelector(".pdfe-markup") && !document.querySelector(".pdfe-bar[data-busy]")`, 15_000);
          await wait(900);
          await drawn();
        }
        // A mouse goes up from the plain third line: a press that began on a mark would choose the mark.
        await choose(d, LEFT[0], LEFT[2], true);
        await app.until(`!!document.querySelector(".pdfe-markup")`, 10_000);
      });
      if (!d.touch) {
        const composer = `${OPEN}.querySelector(".dlv-notes textarea[placeholder='Add a note']")`;
        const openNotes = async () => {
          await app.run(`(${composer} || ${OPEN}.querySelector(".dlv-notes-btn").click(), true)`);
          await app.until(`!!(${composer}) && ${OPEN}.querySelector(".dla-pdf-page").hasAttribute("data-annotating")`, 10_000);
          await wait(900);
          await drawn();
        };
        const headOf = (deliverable) => hubRead(app.hub, "deliverables.get", { deliverable })?.head?.id;
        await step("notes-words", async () => {
          await load(false);
          await choose(d, LEFT[0], LEFT[2]);
          await openNotes();
          // The note written as a person does: a press in its field, then its words.
          const f = await app.run(`(() => { const r = ${composer}.getBoundingClientRect(); return { x: r.left + 24, y: r.top + 16 }; })()`);
          await mouse("mouseMoved", f, 0);
          await mouse("mousePressed", f, 1);
          await mouse("mouseReleased", f, 0);
          await app.until(`document.activeElement === ${composer}`, 5_000);
          await app.send("Input.insertText", { text: "Which two berths opened first?" });
        });
        if (mode === "light") {
          await step("notes-box", async () => {
            const selector = { kind: "page", page_index: 0, rect: { x: 0.14, y: 0.37, w: 0.32, h: 0.08 } };
            await load(false, { seed: (deliverable) => cmd(app.hub, "deliverable.note_add", { deliverable, revision: headOf(deliverable), selector, body: "Name the berths in this figure.", send: true }, thread) });
            await openNotes();
            await app.until(`!!${OPEN}.querySelector(".dla-pin")`, 10_000);
            const r = await app.run(`(() => { const r = ${OPEN}.querySelector(".dla-pdf-page").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
            const at = (x, y) => ({ x: r.x + r.w * x, y: r.y + r.h * y });
            const [p, q] = [at(0.55, 0.375), at(0.85, 0.445)];
            await mouse("mouseMoved", p, 0);
            await mouse("mousePressed", p, 1);
            for (let k = 1; k <= 8; k++) await mouse("mouseMoved", { x: p.x + ((q.x - p.x) * k) / 8, y: p.y + ((q.y - p.y) * k) / 8 }, 1);
            await mouse("mouseReleased", q, 0);
            await app.until(`${OPEN}.querySelectorAll(".dla-sel:not(.dla-sel-live)").length === 1`, 5_000);
          });
          await step("compare", async () => {
            await load(false, {
              as: "compare",
              seed: (deliverable) => {
                // The next version: one line's words changed, as many letters as before.
                const bytes = Buffer.from(Buffer.from(columnsPdf()).toString("latin1").replace("crews doubled", "crews tripled"), "latin1");
                const attachment = uploadKept(app.hub, "Harbour report.pdf", "application/pdf", bytes);
                cmd(app.hub, "deliverable.commit_revision", { deliverable, content_ref: { kind: "attachment", attachment }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary: "Crews corrected", expect_head: headOf(deliverable) }, thread);
              },
              words: "the night crane crews tripled",
            });
            await app.until(`${OPEN}.dataset.placement === "compare" && /Page 1 .*tripled.* changed/.test(${OPEN}.querySelector(".dlv-stepper")?.textContent ?? "")`, 45_000);
            await app.until(`(() => { const both = [...${OPEN}.querySelectorAll(".dla-pdf")]; return both.length === 2 && both.every((side) => ${pageDrawn("side")}); })()`, 45_000);
            await wait(900);
          });
        }
        await app.send("Emulation.setUserAgentOverride", { userAgent: `${ua} Firefox/1` });
        await step("browser", async () => (await load(false), await choose(d, LEFT[0], LEFT[2])));
        await app.send("Emulation.setUserAgentOverride", { userAgent: ua });
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J({ taken: manifest.length, missed, manifest }, null, 2));
  await app.close();
}
console.log(`taken ${manifest.length}, missed ${missed.length}`);
process.exit(missed.length === 0 && manifest.length > 0 ? 0 : 1);
