// Live-app pictures for UX Audit Wave E2 (`itm_01MA8AP9BZ2XQEEDXTQ28BE9C7`), for the visual audit and the owner's
// sign-off: the real app (its shell, sidebar, faces and icons) on the demo hub, with the File Format Showcase seeded
// (demo/deliverables-showcase.mjs) and, on top, a proposal and a note quoting its words on `Launch plan.md`. Dark and
// Light; a desktop (1440×900, a mouse), an iPad on its side (1194×834, a finger), a tablet upright (834×1194, a finger)
// and a phone (390×844, a finger):
//
//   - hint-<xlsx|docx|pptx>:  the Office file Expanded (Full screen on the phone), Notes open: the hint by its own kind;
//   - compare-xlsx:           the workbook's proposal in Compare: full width, Notes standing aside (`data-notes=closed`),
//                             the decision's pill Reject and Accept at its foot;
//   - strip-xlsx:             the workbook's proposal in view: the strip under the bar, its pill Reject and Accept;
//   - compare-md:             `Launch plan.md`'s proposal in Compare, a quoted note on the head: both sides start level
//                             (the quotes' chips stand aside in Compare).
//
// Not a test: a view that does not open is still shot, and named in manifest.json with what was missing; each picture's
// facts (the hint, Compare's widths, the decision's radius and padding, the side heads' gutter) go there too.
//
//   CHROME=… node test/ux-audit-wave-e2-live-shots.mjs <folder>

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase, showcaseFiles } from "../demo/deliverables-showcase.mjs";
import { cmd, hubRead, uploadKept } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "e2-live-shots");
mkdirSync(out, { recursive: true });
const DSF = 2;

const DEVICES = {
  desktop: { width: 1440, height: 900, touch: false, mobile: false },
  "ipad-land": { width: 1194, height: 834, touch: true, mobile: false },
  "ipad-port": { width: 834, height: 1194, touch: true, mobile: false },
  phone: { width: 390, height: 844, touch: true, mobile: true },
};
const MODES = ["dark", "light"];
const MAIN = "section.dlv:not([data-placement=inline])";
const READY = { xlsx: ".dlv-grid td", docx: ".dlv-office-doc .dlv-para, .dlv-pages-page", pptx: ".dlv-od-slide img", md: ".dla-md-body" };

const app = await openApp({ width: 1440, height: 900, scale: DSF });
await app.listen();
const manifest = [];
try {
  const w = await seedShowcase(app.hub, { log: (line) => console.log(`seed: ${line}`) });
  // Launch plan.md: a proposal on its head, and a note on the head quoting its words.
  {
    const md = w.files.md;
    const f = (await showcaseFiles()).find((x) => x.key === "md");
    const bytes = Buffer.from(f.revisions[0].bytes.toString("utf8").replace("The Gulf opens first, on the second Monday of the quarter.", "The Gulf opens first, on the first Monday of the quarter."), "utf8");
    const att = uploadKept(app.hub, f.name, f.mime, bytes);
    cmd(app.hub, "deliverable.commit_revision", { deliverable: md.deliverable, state: "proposed", content_ref: { kind: "attachment", attachment: att }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary: "The Gulf a week earlier", change_set_summary: { headline: "Earlier start", changed_count: 1 }, expect_head: md.head }, w.thread);
    const d = hubRead(app.hub, "deliverables.get", { deliverable: md.deliverable });
    md.proposal = (d.proposed ?? []).map((p) => p.id).find((id) => !md.revs.includes(id)) ?? null;
    cmd(app.hub, "deliverable.note_add", { deliverable: md.deliverable, revision: md.head, selector: { kind: "text", exact: "The Gulf opens first" }, body: "Is the second Monday still right after the partner call?", send: true }, w.thread);
    console.log(`seed: Launch plan.md proposal ${md.proposal}, a quoted note on ${md.head}`);
  }
  await sleep(600);

  const go = (screen) => app.run(`__pill.go({ project: ${J(w.project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 20_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const click = (sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`).catch(() => false);
  const fonts = () => app.run(`Promise.race([document.fonts.ready.then(() => "in"), new Promise((r) => setTimeout(() => r("waited"), 5000))]).then((h) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(h)))))`).catch(() => null);
  const calm = async () => {
    await go({ kind: "needs" }).catch(() => {});
    await sleep(650);
  };
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
    await fonts();
  };

  const hint = (key) => ({
    name: `hint-${key}`,
    on: ["desktop", "ipad-port", "phone"],
    async open() {
      await calm();
      await go({ kind: "deliverable", id: w.files[key].deliverable });
      if (!(await wait(`${MAIN} :is(${READY[key]})`, 25_000))) return `the ${key} did not draw`;
      await sleep(900);
      if (!(await app.run(`document.querySelector(${J(MAIN)})?.dataset.notes === "open"`).catch(() => false))) await click(`${MAIN} .dlv-notes-btn`);
      if (!(await wait(`${MAIN} .dlv-compose-hint`, 8_000))) return "Notes or its hint did not open";
      await sleep(key === "pptx" ? 1600 : 700);
      return null;
    },
  });
  const compare = (key, on) => ({
    name: `compare-${key}`,
    on,
    async open() {
      const f = w.files[key];
      if (!f.proposal) return `no proposal on ${key}`;
      await calm();
      await go({ kind: "deliverable", id: f.deliverable, rev: f.proposal, view: "compare" });
      if (!(await wait("section.dlv[data-placement=compare]"))) return "no Compare";
      if (!(await wait(`section.dlv[data-placement=compare] .dlv-compare :is(${READY[key]})`, 25_000))) return "Compare's sides did not draw";
      if (!(await wait("section.dlv[data-placement=compare] .dlv-decide"))) return "no decision at Compare's foot";
      await sleep(1400);
      return null;
    },
  });
  const VIEWS = [
    hint("xlsx"),
    hint("docx"),
    hint("pptx"),
    compare("xlsx", ["desktop", "ipad-land", "ipad-port", "phone"]),
    {
      name: "strip-xlsx",
      on: ["desktop", "phone"],
      async open() {
        await calm();
        await go({ kind: "deliverable", id: w.files.xlsx.deliverable, rev: w.files.xlsx.proposal });
        if (!(await wait(`${MAIN} .dlv-banner .dlv-proposal-actions`, 20_000))) return "no proposal strip";
        if (!(await wait(`${MAIN} ${READY.xlsx}`, 25_000))) return "the workbook did not draw";
        await sleep(900);
        return null;
      },
    },
    compare("md", ["desktop"]),
  ];

  const FACTS = `(() => {
    const s = document.querySelector(${J(MAIN)});
    if (!s) return null;
    const box = (e) => e && e.getBoundingClientRect();
    const cs = (e) => e && getComputedStyle(e);
    const body = s.querySelector(":scope > .dlv-body"), cmp = s.querySelector(".dlv-compare");
    const btns = (sel) => [...s.querySelectorAll(sel)].map((b) => ({ t: b.textContent.trim(), r: cs(b).borderRadius, pi: cs(b).paddingInlineStart, h: Math.round(box(b).height) }));
    const sides = [...s.querySelectorAll(".dlv-compare > .dlv-side")].filter((x) => x.getClientRects().length && getComputedStyle(x).display !== "none");
    return {
      placement: s.dataset.placement, notes: s.dataset.notes, coarse: matchMedia("(pointer: coarse)").matches, w: Math.round(box(s).width),
      hint: s.querySelector(".dlv-compose-hint")?.textContent.trim() ?? null,
      bodyW: body ? Math.round(box(body).width) : null, cmpW: cmp ? Math.round(box(cmp).width) : null, rail: !!s.querySelector(".dlv-notes-list, .dlv-notes"),
      decide: btns(".dlv-decide .dlv-proposal-actions .dlv-btn"), strip: btns(".dlv-banner .dlv-proposal-actions .dlv-btn"),
      cmpHeadPl: [...s.querySelectorAll(".dlv-cmp-head")].filter((h) => h.getClientRects().length).map((h) => cs(h).paddingLeft),
      cmpBtn: (() => { const b = s.querySelector(".dlv-bar .dlv-compare-btn"); return b ? { pi: cs(b).paddingInlineStart, w: Math.round(box(b).width) } : null; })(),
      quotes: [...s.querySelectorAll(".dla-quotes")].filter((q) => q.getClientRects().length).length,
      sideTops: sides.map((x) => { const m = x.querySelector(".dla-md-body"); return m ? Math.round(box(m).top) : null; }),
      sw: document.documentElement.scrollWidth, vw: innerWidth,
    };
  })()`;

  for (const [dname, dev] of Object.entries(DEVICES)) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: dev.width, height: dev.height, deviceScaleFactor: DSF, mobile: dev.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", dev.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await reload();
      for (const v of VIEWS) {
        if (!v.on.includes(dname)) continue;
        const file = `${v.name}-${dname}-${mode}.png`;
        let missing = null;
        try {
          missing = await v.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        await fonts();
        const facts = await app.run(FACTS).catch(() => null);
        const said = app.said.splice(0).filter((x) => x.level === "error").slice(-4).map((x) => x.text.slice(0, 200));
        const g = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, view: v.name, device: dname, mode, missing, facts, said });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}${said.length ? ` said=${J(said)}` : ""}`);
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
for (const m of missed) console.log(`MISSING ${m.file}: ${m.missing}`);
process.exit(0);
