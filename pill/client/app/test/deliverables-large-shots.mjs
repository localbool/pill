// A file past what is read whole over pill.link, in the running app (demo/run.mjs: a real hub, a stand-in node, the built
// app), and pictures of it for looking at by eye (the 4-layer UI gate's layer 3): bugs/triage #55051, a 14.8 MB HTML page
// pinned on an ask that said only that it was too large, with Try again, on an iPhone. Held here, on a desktop (1440 by 900),
// a tablet (834 by 1194, a finger), a phone (390 by 844, a finger) and a narrower one (375 by 812, its ask alone), in Dark
// and Light:
//
//   - the page pinned on its ask, through a relay: the surface with its name and Download, one press to load its Preview
//     (`Load preview (14 MB)`), nothing but its first blocks read until then, the page's pictures drawn after;
//   - the same page on its own screen read straight from the hub, beside its thread (a desktop), and a page past `HTML_MOST` with Download alone, its Preview
//     there to go back to from Source;
//   - its load seen going (`Loading 14 MB…`), dropped part way (Try again, which reads on from what is in), and a Download
//     over the line: one at a time, said while it reads;
//   - a file its hub refuses for its size: its name, its size and a Download that saves it, and no Try again;
//   - a 9 MB table, never read whole: its size and Download; and a video past 32 MiB pinned to the sidebar where no stream
//     opens: its size, Download and Unpin;
//   - a picture whose line drops part way: the workbook's card, Try again (which draws it) and Download;
//   - the page pinned on a notice, and each pin's box: no line round it, a tone of its own, the file a well inside it;
//   - a picture, a PDF, a workbook, a table and a Word file pinned, the picture with its Notes open, and Find open in a
//     document: the well's corners under each file's own tools, Find's field and the step a control the keys are on takes;
//   - the pin's place while its file is read, and once that read failed: the same panel, Try again a step on it;
//   - the focus, handed on from Load preview to the Preview tool;
//   - once, on the phone through a relay: a 2 MB page drawn unasked, a 5 MB log a window at a time, a 9 MB picture, a
//     9 MB workbook, and the large page in its thread's card (Dark and Light), read no further than its first block.
//
// The relay is stood in on the app's own status alone (`viaRelay` below): the way it says it is on. Every byte is then
// read over the line as through pill.link (`attachment.file`), from the real hub.
//
//   CHROME=… node test/deliverables-large-shots.mjs <folder> [desktop|tablet|phone|phone375] [dark|light]
//
// One device (and mode) named: that one alone, on a demo of its own, so they run side by side. Writes
// <state>-<device>-<mode>.png and manifest.json, or manifest-<device>-<mode>.json (with `checks`). Exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { openApp } from "./browser.mjs";
import { VERSIONS, cmd, registerKept, rows, workbook } from "./deliverables-seed.mjs";
import { docxOf, para, section, words } from "./docx-fixture.mjs";
import { padded } from "./office-unopened-files.mjs";
import { mixedPdf } from "./pdf-fixtures.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-large-shots");
mkdirSync(out, { recursive: true });
const only = process.argv[3] ?? "";

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  // The narrowest iPhone still sold: the ask alone, where the card has the least room.
  { name: "phone375", width: 375, height: 812, touch: true, mobile: true, askAlone: true },
].filter((d) => !only || d.name === only);
if (!DEVICES.length) throw new Error(`no device called ${only}`);
const onlyMode = process.argv[4] ?? "";
const MODES = ["dark", "light"].filter((m) => !onlyMode || m === onlyMode);

const manifest = [];
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 600) });
  console.log(`${ok ? "CHECK ok" : "CHECK FAIL"} ${name}${detail && !ok ? `: ${String(detail).slice(0, 600)}` : ""}`);
};

// ------------------------------------------------------------------------------------------------ the files

/** A settings screen drawn as a PNG, stored rather than squeezed so it weighs what a real screenshot does. */
function screenshot(w, h, seed) {
  const row = w * 3 + 1;
  const px = Buffer.alloc(row * h);
  const hues = [[86, 124, 141], [122, 140, 92], [150, 108, 120], [104, 112, 156]];
  const [r, g, b] = hues[seed % hues.length];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at = y * row + 1 + x * 3;
      const side = x < w * 0.28;
      const line = !side && y > 40 && (y - 40) % 46 < 34 && x > w * 0.34 && x < w * 0.94;
      const mark = line && x < w * 0.34 + 26 && (y - 40) % 46 > 6 && (y - 40) % 46 < 28;
      const c = mark ? [r, g, b] : line ? [255, 255, 255] : side ? [232, 230, 224] : [244, 242, 237];
      px[at] = c[0]; px[at + 1] = c[1]; px[at + 2] = c[2];
    }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(px, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}
/** A review page of `n` screenshots written in it, as an agent hands one over; `lead`, what it says before the first. */
const page = (title, n, w, h, lead = "") =>
  Buffer.from(`<html><head><title>${title}</title><style>body{font:16px/1.5 system-ui;margin:32px;color:#222;background:#fff}h1{font-size:26px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:24px}figure{margin:0}img{width:100%;border-radius:12px;display:block}figcaption{margin-top:8px;color:#555}</style></head><body><h1>${title}</h1>${lead}<main>
${Array.from({ length: n }, (_, i) => `<figure><img alt="Setup step ${i + 1}" src="data:image/png;base64,${screenshot(w, h, i).toString("base64")}"><figcaption>Setup step ${i + 1}</figcaption></figure>`).join("\n")}
</main></body></html>\n`);

/** The archive's index, a line a screen: longer than Source's first window, so what shows there is lines, not one cut picture. */
const INDEX = `
<section id="index">
  <h2>Every screen, by step</h2>
  <table>
    <thead><tr><th>Step</th><th>Screen</th><th>Link label</th><th>Checked</th></tr></thead>
    <tbody>
${Array.from({ length: 4200 }, (_, i) => `      <tr><td>${i + 1}</td><td>${["Account", "Workspace", "Permissions", "Review"][i % 4]}</td><td>${["Open settings", "Choose a workspace", "Read the scopes", "Finish setup"][i % 4]}</td><td>Yes</td></tr>`).join("\n")}
    </tbody>
  </table>
</section>
`;
const LARGE = page("Integration setup, link labels", 42, 332, 265);
const FILES = {
  large: { name: "int-setup-link-labels.html", mime: "text/html", bytes: LARGE },
  huge: { name: "Full screen archive.html", mime: "text/html", bytes: page("Full screen archive", 42, 520, 390, INDEX) },
  small: { name: "Setup labels, first pass.html", mime: "text/html", bytes: page("Setup labels, first pass", 6, 332, 265) },
  log: { name: "release-build.log", mime: "text/plain", bytes: Buffer.from(Array.from({ length: 72_000 }, (_, i) => `09:${String(i % 60).padStart(2, "0")} step ${i} — compiled one more unit of the release build\n`).join("")) },
  picture: { name: "Settings, full size.png", mime: "image/png", bytes: screenshot(2000, 1550, 1) },
  table: { name: "Orders export.csv", mime: "text/csv", bytes: Buffer.from(`order,region,total\n${Array.from({ length: 400_000 }, (_, i) => `${100_000 + i},Region ${i % 9},${(i * 37) % 9973}.50`).join("\n")}\n`) },
  book: { name: "Orders with photos.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: padded(workbook(VERSIONS[0]), 9 << 20) },
};
/** Small files, each pinned on an ask of its own: what the pin looks like round each kind. `drawn`: once it shows; `band`: its own tools. */
const PINS = {
  picture: { name: "Setup, first step.png", mime: "image/png", bytes: screenshot(900, 640, 0), drawn: ".dla-stage:not([data-wait]) img", band: ".dla-tools" },
  pdf: { name: "Vendor renewal.pdf", mime: "application/pdf", bytes: Buffer.from(mixedPdf()), drawn: ".dla-pdf-page:not([hidden]) canvas", band: ".dla-tools" },
  workbook: { name: "Q4 budget.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: workbook(VERSIONS[1]), drawn: ".dlv-grid-wrap table", band: ".dlv-formula, .dlv-sheet-chrome" },
  table: { name: "Orders by region.csv", mime: "text/csv", bytes: Buffer.from(`order,region,total\n${Array.from({ length: 60 }, (_, i) => `${1000 + i},Region ${i % 9},${(i * 37) % 997}.50`).join("\n")}\n`), drawn: ".dla-grid-row", band: ".dla-tools" },
  word: { name: "Renewal summary.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: Buffer.from(docxOf(["Renewal summary", "The contract renews on 1 March for twelve months.", "Spend stays inside the agreed budget."].map((t) => para(words(t))).join("") + section(12240, 15840), screenshot(8, 8, 0))), drawn: ".dlv-office-docwrap", band: ".dlv-docs-head" },
  notes: { name: "Setup notes.md", mime: "text/markdown", bytes: Buffer.from(`# Setup notes\n\n${["Every link now says where it goes.", "The setup sheet opens on the first step.", "Each step names the screen it leads to."].join("\n\n")}\n`), drawn: ".dla-md-body" },
};
const MiB = 1 << 20;
/** Never played: where no stream opens it is too large to read whole (`OVER_LINE_MEDIA_MOST`). On a thread of its own. */
const VIDEO = { name: "Setup walkthrough.mp4", mime: "video/mp4", bytes: Buffer.concat([Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex"), Buffer.alloc(33 * MiB)]) };
/** The hub's own refusal of a kept file asked for whole (`visual_render.rs` `kept_bytes`), word for word. */
const REFUSED = "that file is over 8 MiB: read it in pieces, with `offset` and `length`";
const mb = (n) => `${Math.round(n / MiB)} MB`;
/** The app's own words for a size: one decimal under 10. */
const mbWords = (n) => (n < 10 * MiB ? `${Math.round((n / MiB) * 10) / 10} MB` : mb(n));
/** How far two opaque `rgb()` colours stand apart (WCAG 2). */
const contrast = (a, b) => {
  const lum = (c) => c.match(/[\d.]+/g).slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// -------------------------------------------------------------------------------------------------- the run

const app = await openApp({ width: 1440, height: 900, quiet: true });
await app.listen();
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = "Link labels in integration setup";
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title).id;
  for (const f of Object.values(FILES)) {
    f.id = registerKept(app.hub, { project, thread, name: f.name, mime: f.mime, bytes: f.bytes });
    console.log(`seeded ${f.name} ${f.bytes.length} bytes ${f.id}`);
  }
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title: "Setup walkthrough", harness: "claude-code" });
  VIDEO.id = registerKept(app.hub, { project, thread: rows(app.hub, "thread").find((t) => t.title === "Setup walkthrough").id, name: VIDEO.name, mime: VIDEO.mime, bytes: VIDEO.bytes });
  cmd(app.hub, "sidebar_page.upsert", { deliverable: VIDEO.id, ...(project ? { project } : {}), slug: "setup-walkthrough", title: "Setup walkthrough" });
  check("the seeded page is the size of the one reported", LARGE.length > 14 * MiB && LARGE.length < 16 * MiB, LARGE.length);
  check("the table is past what a table is read whole over the line", FILES.table.bytes.length > 8 * MiB, FILES.table.bytes.length);
  check("the archive is past HTML_MOST", FILES.huge.bytes.length > 32 * MiB, FILES.huge.bytes.length);
  const askTitle = "Sign off the new setup link labels";
  cmd(app.hub, "ask.raise", { thread, title: askTitle, context: "The setup sheet's links now say where they go. Every step is in the page.", parts: [{ id: "ok", kind: "approve", action: "Approve the new labels", does: "Merges the change.", where: FILES.large.name, undo: "Ask for changes before the next release." }] }, thread);
  const ask = rows(app.hub, "ask").find((a) => a.title === askTitle).id;
  const head = rows(app.hub, "deliverable").find((d) => d.id === FILES.large.id).head_revision;
  cmd(app.hub, "deliverable.pin", { ask, deliverables: [{ deliverable: FILES.large.id, revision: head }] });

  const posted = cmd(app.hub, "notice.post", { text: "The setup link labels are ready.", key: "large-setup-labels", ...(project ? { project } : {}), thread }, thread);
  const notice = J(posted).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.key === "large-setup-labels")?.id;
  cmd(app.hub, "deliverable.pin", { notice, deliverables: [{ deliverable: FILES.large.id, revision: head }] });

  // On a thread of their own: the first thread's cards are counted by the bytes they read.
  const pinsTitle = "Files for sign-off";
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title: pinsTitle, harness: "claude-code" });
  const pinsThread = rows(app.hub, "thread").find((t) => t.title === pinsTitle).id;
  for (const f of Object.values(PINS)) {
    f.id = registerKept(app.hub, { project, thread: pinsThread, name: f.name, mime: f.mime, bytes: f.bytes });
    const signOff = `Sign off ${f.name}`;
    cmd(app.hub, "ask.raise", { thread: pinsThread, title: signOff, context: "Ready for a last look before it goes out.", parts: [{ id: "ok", kind: "approve", action: "Approve the file", does: "Sends it on.", where: f.name, undo: "Ask for changes before Friday." }] }, pinsThread);
    f.ask = rows(app.hub, "ask").find((a) => a.title === signOff).id;
    cmd(app.hub, "deliverable.pin", { ask: f.ask, deliverables: [{ deliverable: f.id }] });
  }

  const DLV = "section.dlv:not([data-placement=inline])";
  const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 30_000) => app.until(expr, ms).then(() => true, () => false);
  /**
   * A fresh page, its line on a relay (`relay`), every `attachment.file` read of it counted, and `refuse`: the hub's own
   * refusal of a large kept file, given to each of those reads while it is on. `streams: false`: a browser with no
   * service worker, so no stream address opens.
   */
  const reload = async (relay, { streams = true } = {}) => {
    // Off the file first: a page that loads on it asks for its address before anything here is counted.
    await go({ kind: "none" });
    await sleep(200);
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await go({ kind: "none" });
    if (!streams) await app.run(`(Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true }), true)`);
    await app.run(`(() => {
      const P = __pill.the();
      const as = (s) => ({ ...s, directHttpOrigin: null, routes: [{ id: "r_relay", kind: "relay", url: "relay:line", state: "ok" }], activeRouteKind: "relay", activeRouteId: "r_relay", sync: { ...(s.sync ?? {}), viaRelay: true } });
      if (${J(!!relay)}) {
        const fns = [...P.statusListeners];
        P.statusListeners.clear();
        for (const fn of fns) { P.statusListeners.add((s) => fn(as(s))); fn(as(P.status)); }
      }
      // \`hold\`: every read past the first block waits while it is on; \`dropAt\`: a read from there on fails as a dropped line does.
      globalThis.__lg = { bytes: 0, tickets: 0, refuse: "", hold: false, dropAt: 0, pins: "" };
      const read = P.read.bind(P);
      P.read = async (name, args) => {
        if (name === "files.stream_ticket") __lg.tickets++;
        if (name === "deliverables.pins") {
          while (__lg.pins === "wait") await new Promise((r) => setTimeout(r, 50));
          if (__lg.pins === "fail") throw new Error("the pins read failed");
        }
        if (name !== "attachment.file") return read(name, args);
        if (__lg.refuse) throw new Error(__lg.refuse);
        while (__lg.hold && args.offset > 0) await new Promise((r) => setTimeout(r, 50));
        if (__lg.dropAt && args.offset >= __lg.dropAt) throw new Error("the line dropped");
        const got = await read(name, args);
        __lg.bytes += got?.bytes?.length ?? Math.floor(((got?.bytes_b64?.length ?? 0) * 3) / 4);
        return got;
      };
      return true;
    })()`);
    await sleep(300);
  };
  /** `streamed`: how many reads of a stream address the browser itself made since the page loaded. */
  const counted = () => app.run(`({ ...__lg, streamed: performance.getEntriesByType("resource").filter((e) => e.name.includes("/files/stream/")).length })`);
  const press = (sel) => app.run(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`);
  /** What is on screen at `sel`: its words, its buttons (size, radius, border, shadow), and anything sideways. */
  const measure = (sel) =>
    app.run(`(() => {
      const box = document.querySelector(${J(sel)});
      if (!box) return null;
      const btns = [...box.querySelectorAll("button")].filter((b) => b.getClientRects().length).map((b) => {
        const r = b.getBoundingClientRect(), s = getComputedStyle(b);
        return { label: b.textContent.trim(), l: Math.round(r.left), r: Math.round(r.right), h: Math.round(r.height), pill: parseFloat(s.borderTopLeftRadius) >= Math.floor(r.height / 2), border: s.borderTopStyle === "none" ? 0 : parseFloat(s.borderTopWidth), shadow: s.boxShadow };
      });
      const r = box.getBoundingClientRect();
      return { words: box.innerText.replace(/\\s+/g, " ").trim(), btns, l: Math.round(r.left), r: Math.round(r.right), vw: innerWidth, sideways: document.documentElement.scrollWidth > innerWidth };
    })()`);
  const craft = (tag, m, touch) => {
    check(`${tag}: pill buttons, no outline or shadow`, m?.btns.length && m.btns.every((b) => b.pill && b.border === 0 && b.shadow === "none"), J(m));
    check(`${tag}: 8px or more off each edge, nothing sideways`, m && !m.sideways && m.btns.every((b) => b.l >= 8 && b.r <= m.vw - 8), J(m));
    if (touch) check(`${tag}: a finger's height (44px)`, m?.btns.every((b) => b.h >= 44), J(m));
  };
  const shoot = async (state, device, mode, facts) => {
    if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: device.width - 4, y: device.height - 4 });
    await sleep(500);
    const f = `${state}-${device.name}-${mode}.png`;
    await app.shot(join(out, f));
    manifest.push({ file: f, state, device: device.name, mode, facts });
    console.log(`SHOT ${f}`);
  };
  /** How far the middle of \`inner\`'s words and buttons is from the middle of \`outer\`, up and down. */
  const CENTRE = `(outer, inner) => { const o = document.querySelector(outer)?.getBoundingClientRect(), i = document.querySelector(inner)?.getBoundingClientRect(); return o && i ? Math.round((i.top + i.height / 2) - (o.top + o.height / 2)) : null; }`;
  const centred = async (outer, inner, by) => {
    const off = await app.run(`(${CENTRE})(${J(outer)}, ${J(inner)})`);
    return off !== null && Math.abs(off) <= by;
  };
  const GATE = `${DLV} .dla-page-gate`;
  /** The page once loaded: the app's interactive view's frame (`__pillFrameDoc`: what it was handed). */
  const PAGE = `${DLV} .dla-html-live iframe.vfr`;
  const TROUBLE = "[data-reader-trouble]";
  const NOTICE = `${DLV} .dla-notice`;
  /** Download at `sel` (the first button there): dimmed while it reads over the line, the whole file read, then itself again. */
  const downloads = async (tag, sel, size) => {
    const busy = `document.querySelector(${J(sel)})?.getAttribute("aria-disabled") === "true"`;
    await app.run(`(__lg.refuse = "", __lg.bytes = 0, __lg.hold = true)`);
    await press(sel);
    check(`${tag}: Download says it is reading`, await wait(`${busy} && document.body.innerText.includes("Preparing ")`), J(await measure(DLV)));
    await app.run("(__lg.hold = false, true)");
    check(`${tag}: Download reads the whole file`, await wait(`__lg.bytes >= ${size} && !(${busy})`, 90_000), J(await counted()));
  };
  /**
   * The ask round its pin: Approve's place from the pin's top and left, the pin's height, where the pin, Why and the row
   * Approve is in start, and how far the middle of each line of that row's buttons is from the pin's (one line, or more
   * where they wrap).
   */
  const askLines = () =>
    app.run(`(() => {
      const pin = document.querySelector(".akp-file")?.getBoundingClientRect();
      const said = (words, sel) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === words && e.getClientRects().length);
      const button = said("Approve", "button"), row = button?.closest(".akp-answers, .akb-acts"), why = said("Why", ".main *")?.getBoundingClientRect();
      if (!pin || !row || !why) return null;
      const approve = button.getBoundingClientRect(), lines = new Map();
      for (const b of row.querySelectorAll("button")) {
        if (!b.getClientRects().length) continue;
        const r = b.getBoundingClientRect(), y = Math.round(r.top + r.height / 2), l = lines.get(y);
        lines.set(y, { left: Math.min(l?.left ?? r.left, r.left), right: Math.max(l?.right ?? r.right, r.right) });
      }
      return { approve: Math.round(approve.top - pin.top), across: Math.round(approve.left - pin.left), height: Math.round(pin.height), left: [pin, why, row.getBoundingClientRect()].map((b) => Math.round(b.left)), off: [...lines.values()].map((l) => Math.round((l.left + l.right) / 2 - (pin.left + pin.right) / 2)) };
    })()`);
  /** The pin's own box: no line and no shadow, a tone of its own over the pane, and the file a well inside it. */
  const pinTones = async (tag) => {
    const t = await app.run(`(() => {
      const pin = document.querySelector('.akp-file[data-placement="panel"]'), well = pin?.querySelector(".dlv-body");
      if (!well) return null;
      const bg = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/^(transparent|rgba\\(.*, 0\\))$/.test(c)) return c; } return null; };
      const s = getComputedStyle(pin), bar = getComputedStyle(pin.querySelector(".dlv-bar")), a = pin.getBoundingClientRect(), b = well.getBoundingClientRect();
      return { border: s.borderTopWidth, shadow: s.boxShadow, outline: s.outlineStyle, pane: bg(pin.parentElement), pin: bg(pin), bar: bar.backgroundColor, rule: bar.borderBottomColor, canvas: bg(well.querySelector(".dla") ?? well), inset: [b.left - a.left, a.right - b.right, a.bottom - b.bottom].map(Math.round) };
    })()`);
    check(`${tag}: the pin has no line round it, a flat tone step over the pane`, t && t.border === "0px" && t.shadow === "none" && t.outline === "none" && t.pin !== t.pane && t.bar === t.pin && t.canvas !== t.pin && /, 0\)$/.test(t.rule) && t.inset.every((v) => v === 4), J(t));
    // Each track over the pin's own tone, and its choice made a fill of its own over the track (in Light the panel's control tone is the ground's).
    const tracks = await app.run(`[...document.querySelectorAll('.akp-file[data-placement="panel"] .vsg')].map((v) => ({ track: getComputedStyle(v, "::before").backgroundColor, on: getComputedStyle(v.querySelector('[aria-checked="true"]')).backgroundColor }))`);
    const gaps = await app.run(`(() => { const top = document.querySelector('.akp-file[data-placement="panel"] .dlv-body').getBoundingClientRect().top; return [...document.querySelectorAll('.akp-file[data-placement="panel"] .vsg')].map((v) => Math.round((top - v.getBoundingClientRect().bottom + parseFloat(getComputedStyle(v, "::before").bottom)) * 10) / 10); })()`);
    check(`${tag}: the tracks stand 8px off the file`, gaps.length === 3 && gaps.every((g) => Math.abs(g - 8) <= 1), J(gaps));
    check(`${tag}: the choice made shows on each of the pin's tracks`, tracks.length === 3 && tracks.every((v) => v.on !== v.track && v.track !== t?.pin && !/, 0\)$/.test(v.on)), J(tracks));
  };
  /** How far the fill of `a` stands from `b`'s (elements, as expressions; WCAG), each laid over the pin's own tone: `color-mix` colours read off a canvas. */
  const fills = (a, b) =>
    app.run(`(() => {
      const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
      const base = getComputedStyle(document.querySelector('.akp-file[data-placement="panel"], .akp-wait, .akp-fail')).backgroundColor;
      const lum = (e) => { for (const c of [base, getComputedStyle(e).backgroundColor]) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); } return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0); };
      const [hi, lo] = [lum(${a}), lum(${b})].sort((x, y) => y - x);
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 1000) / 1000;
    })()`);
  const PIN = '.akp-file[data-placement="panel"]';
  /** What is really painted at `points` ({ x, y } of the window, in CSS px): a picture taken and read back, each as [r, g, b]. */
  const painted = async (points) => {
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    return app.run(`(async () => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(${J(data)}), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
      g.drawImage(bmp, 0, 0);
      const by = bmp.width / innerWidth;
      return ${J(points)}.map((p) => [...g.getImageData(Math.floor(p.x * by), Math.floor(p.y * by), 1, 1).data].slice(0, 3));
    })()`);
  };
  const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  /** Each control in the pin's bar and rows with the keyboard on it: how far its fill stands from the bar. */
  const focusSteps = async () => {
    for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    const labels = await app.run(`[...document.querySelectorAll(${J(`${PIN} :is(.dlv-bar, .dlv-row) button:not(:disabled, [role=radio])`)})].filter((b) => b.getClientRects().length).map((b, i) => (b.dataset.fs = i, b.getAttribute("aria-label") ?? b.textContent.trim()))`);
    const steps = [];
    for (const [i, label] of labels.entries()) {
      const b = `document.querySelector('[data-fs="${i}"]')`;
      const seen = await app.run(`(${b}.focus(), ${b}.matches(":focus-visible"))`);
      await sleep(200);
      steps.push({ label, seen, by: await fills(b, `document.querySelector(${J(`${PIN} .dlv-bar`)})`) });
    }
    await app.run("(document.activeElement?.blur(), true)");
    return steps;
  };
  /** Pressed as a keyboard does: focused, then clicked. Load preview hands the focus on to Preview as the page takes its place. */
  const pressFocused = (sel) => app.run(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.focus(); const held = document.activeElement === b; b.click(); return held; })()`);
  const onPreview = async (tag) => {
    const at = `(() => { const e = document.activeElement; return e?.textContent.trim() === "Preview" && e.getAttribute("aria-checked") === "true" && !!e.closest(".dla-page-tools"); })()`;
    check(`${tag}: the focus goes on to Preview, never dropped on the page`, await wait(at, 5_000), await app.run(`document.activeElement?.outerHTML.slice(0, 200)`));
  };
  const inView = (sel) => app.run(`(document.querySelector(${J(sel)})?.scrollIntoView({ block: "center" }), true)`);

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      const at = `${device.name}/${mode}`;
      try {
        await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);

        // The report: the page pinned on its ask, through a relay.
        await reload(true);
        await go({ kind: "needs", ask });
        check(`ask, relay/${at}: the page mounts with Load preview`, await wait(`!!document.querySelector(${J(`${GATE} [data-load]`)})`), J(await measure(TROUBLE)));
        await inView(GATE);
        const gate = await measure(GATE);
        check(`ask, relay/${at}: Load preview says the size, beside Download`, J(gate?.btns.map((b) => b.label)) === J([`Load preview (${mb(LARGE.length)})`, "Download"]), J(gate));
        const named = await app.run(`document.querySelector(${J(`${DLV} .dlv-title`)})?.textContent.replace(/\\s+/g, "") === ${J(FILES.large.name)}`);
        check(`ask, relay/${at}: the bar names the file`, named);
        const before = await counted();
        check(`ask, relay/${at}: read over the line, its first blocks alone`, before.tickets === 0 && before.streamed === 0 && before.bytes > 0 && before.bytes <= 2 * MiB, J(before));
        craft(`ask, relay/${at}`, gate, device.touch);
        await pinTones(`ask, relay/${at}`);
        await shoot("ask-load-preview", device, mode, gate);
        if (device.touch) check(`ask, relay/${at}: both presses on one line`, new Set(await app.run(`[...document.querySelectorAll(${J(`${GATE} button`)})].map((b) => Math.round(b.getBoundingClientRect().top))`)).size === 1, J(gate));
        check(`ask, relay/${at}: the card is in the middle of the pin`, await centred(`${DLV} .dla-html`, GATE, 60), J(await app.run(`(${CENTRE})(${J(`${DLV} .dla-html`)}, ${J(GATE)})`)));
        const lines = [await askLines()];
        check(`ask, relay/${at}: the pin starts where Why and the answers' row do`, lines[0] && Math.max(...lines[0].left) - Math.min(...lines[0].left) <= 1, J(lines[0]));
        check(`ask, relay/${at}: Approve and the answers beside it are in the middle of the pin`, lines[0] && lines[0].off.every((v) => Math.abs(v) <= 1), J(lines[0]));
        await app.run("(__lg.hold = true)");
        await press(`${GATE} [data-load]`);
        check(`ask, relay/${at}: its load is seen`, await wait(`(() => { const b = document.querySelector(${J(`${GATE} [data-load]`)}); return b?.textContent.trim() === ${J(`Loading ${mb(LARGE.length)}…`)} && b.getAttribute("aria-disabled") === "true"; })()`), J(await measure(GATE)));
        const [ink, fill, faint] = await app.run(`(() => { const s = getComputedStyle(document.querySelector(${J(`${GATE} [data-load]`)})); return [s.color, s.backgroundColor, s.opacity]; })()`);
        check(`ask, relay/${at}: its words are legible while it loads (4.5 to 1)`, faint === "1" && contrast(ink, fill) >= 4.5, J({ ink, fill, faint, ratio: contrast(ink, fill) }));
        const loadingCard = await measure(GATE);
        lines.push(await askLines());
        await shoot("ask-loading", device, mode, loadingCard);
        await app.run("(__lg.dropAt = 6e6, __lg.hold = false, true)");
        check(`ask, relay/${at}: a load that drops says so, with Try again`, await wait(`(() => { const g = document.querySelector(${J(GATE)}); return g?.innerText.includes("The preview didn’t load") && g.querySelector("[data-load]")?.textContent.trim() === "Try again"; })()`), J(await measure(GATE)));
        const droppedCard = await measure(GATE);
        lines.push(await askLines());
        const widths = [gate, loadingCard, droppedCard].map((m) => m && m.r - m.l);
        check(`ask, relay/${at}: the card keeps its width through load, loading and didn't load`, Math.max(...widths) - Math.min(...widths) <= (device.touch ? 2 : 1), J(widths));
        await shoot("ask-load-dropped", device, mode, droppedCard);
        await app.run("(__lg.dropAt = 0, true)");
        check(`ask, relay/${at}: Try again holds the focus`, await pressFocused(`${GATE} [data-load]`));
        const drawn = await wait(`__pillFrameDoc(document.querySelector(${J(PAGE)})).length > ${LARGE.length}`, 90_000);
        const after = await counted();
        check(`ask, relay/${at}: Try again loads the whole page`, drawn && after.bytes >= LARGE.length, J(after));
        await onPreview(`ask, relay/${at}`);
        await sleep(1500);
        await inView(PAGE);
        lines.push(await askLines());
        check(`ask, relay/${at}: Approve never moves from load to loaded`, lines.every((l) => l && l.approve === lines[0].approve && l.across === lines[0].across && l.height === lines[0].height), J(lines));
        await shoot("ask-preview", device, mode, after);

        // Refused by its hub for its size: the pin still says what it is, and Download.
        await reload(true);
        await app.run(`(__lg.refuse = ${J(REFUSED)}, true)`);
        await go({ kind: "needs", ask });
        check(`ask refused/${at}: said`, await wait(`!!document.querySelector(${J(TROUBLE)})`));
        await inView(TROUBLE);
        const refused = await measure(TROUBLE);
        check(`ask refused/${at}: its name, its size, Download and no Try again`, refused?.words.includes(FILES.large.name) && refused.words.includes(mb(LARGE.length)) && J(refused.btns.map((b) => b.label)) === J(["Download"]), J(refused));
        craft(`ask refused/${at}`, refused, device.touch);
        await shoot("ask-size-limit", device, mode, refused);
        check(`ask refused/${at}: in the middle of the pin`, await centred(".akp-file", TROUBLE, 60), J(await app.run(`(${CENTRE})(".akp-file", ${J(TROUBLE)})`)));
        await app.run(`(__lg.refuse = "", __lg.bytes = 0, __lg.hold = true)`);
        await press(`${TROUBLE} button`);
        check(`ask refused/${at}: Download says it is reading`, await wait(`document.querySelector(${J(`${TROUBLE} button`)})?.getAttribute("aria-disabled") === "true" && document.body.innerText.includes(${J(`Preparing ${FILES.large.name}`)})`), J(await measure(TROUBLE)));
        await shoot("ask-downloading", device, mode, await measure(TROUBLE));
        await press(`${TROUBLE} button`);
        await press(`${TROUBLE} button`);
        await app.run("(__lg.hold = false, true)");
        check(`ask refused/${at}: Download reads the whole file`, await wait(`__lg.bytes >= ${LARGE.length} && document.querySelector(${J(`${TROUBLE} button`)})?.getAttribute("aria-disabled") !== "true"`, 90_000), J(await counted()));
        await sleep(1500);
        const once = await counted();
        check(`ask refused/${at}: pressed three times, read once`, once.bytes < LARGE.length * 1.5, J(once));
        if (device.askAlone) continue;

        // The same page pinned on a notice: Notice Focus draws the ask's own pin.
        await reload(true);
        await go({ kind: "needs", notice });
        check(`notice, relay/${at}: the page mounts with Load preview`, await wait(`!!document.querySelector(${J(`.akn-focus ${GATE} [data-load]`)})`), J(await measure(TROUBLE)));
        await inView(GATE);
        await pinTones(`notice, relay/${at}`);
        await shoot("notice-pin", device, mode, await measure(GATE));

        // The pin round every other kind of file, each with tools of its own at the well's top.
        for (const [kind, f] of Object.entries(PINS)) {
          await reload(false);
          await go({ kind: "needs", ask: f.ask });
          check(`${kind} pin/${at}: drawn`, await wait(`!!document.querySelector(${J(`${PIN} ${f.drawn}`)})`, 60_000), J(await measure(".akpin")));
          await inView(PIN);
          await sleep(kind === "word" || kind === "workbook" ? 2000 : 800);
          if (f.band) {
            const corners = await app.run(`(() => { const b = ${J(f.band.split(", ").map((x) => `${PIN} ${x}`))}.map((q) => document.querySelector(q)).find(Boolean); if (!b) return null; const a = getComputedStyle(b, "::after"), body = document.querySelector(${J(`${PIN} .dlv-body`)}); return { band: getComputedStyle(b).backgroundColor, bar: getComputedStyle(document.querySelector(${J(`${PIN} .dlv-bar`)})).backgroundColor, h: a.height, r: getComputedStyle(body).borderBottomLeftRadius, drawn: a.content !== "none" }; })()`);
            check(`${kind} pin/${at}: its tools are the pin's own tone, the well's corners under them as round as its foot's`, corners && corners.drawn && corners.h === corners.r && corners.r === "8px", J(corners));
          }
          if (f.band) {
            // The corners as painted, not as styled: a header that sticks over the grid once covered the left one (#65720 m5).
            const at4 = await app.run(`(() => { const b = ${J(f.band.split(", ").map((x) => `${PIN} ${x}`))}.map((q) => document.querySelector(q)).find(Boolean).getBoundingClientRect(); return [1.5, 2].flatMap((d) => [{ x: b.left + d, y: b.bottom + d }, { x: b.right - d, y: b.bottom + d }]); })()`);
            const tone = rgb(await app.run(`getComputedStyle(document.querySelector(${J(`${PIN} .dlv-bar`)})).backgroundColor`));
            // A phone's scrollbar lies over the page, the right corner too: put away while the corners are read, by a sheet of
            // the document's own (`Emulation.setScrollbarsHidden` leaves the bar of a box already drawn).
            const bars = (hidden) => app.run(`new Promise((r) => { document.getElementById("lg-bars")?.remove(); if (${hidden}) document.head.append(Object.assign(document.createElement("style"), { id: "lg-bars", textContent: ".akp-file *{scrollbar-width:none!important}.akp-file ::-webkit-scrollbar{display:none!important}" })); requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`);
            if (device.mobile) await bars(true);
            const got = await painted(at4);
            if (device.mobile) await bars(false);
            check(`${kind} pin/${at}: both top corners are painted in the pin's tone, left as right`, got.every((c) => apart(c, tone) <= 3), J({ tone, got }));
          }
          await shoot(`pin-${kind}`, device, mode, null);
          if (kind === "picture") {
            await press(`${PIN} .dlv-notes-btn`);
            check(`${kind} pin/${at}: Notes opens in it`, await wait(`!!document.querySelector(${J(`${PIN} .dlv-notes`)})`));
            await sleep(900);
            if (device.touch) {
              // A sheet over the file's foot: what shows outside its round corners is the well, never the sheet's own tone.
              const s = await app.run(`(() => { const e = document.querySelector(${J(`${PIN} .dlv-notes`)}), r = e.getBoundingClientRect(), c = getComputedStyle(e), n = document.createElement("i"); n.style.cssText = "position:absolute;background:var(--u-ground)"; document.querySelector(${J(PIN)}).append(n); const ground = getComputedStyle(n).backgroundColor; n.remove(); return { at: [{ x: r.left + 1.5, y: r.top + 1.5 }, { x: r.right - 1.5, y: r.top + 1.5 }], sheet: c.backgroundColor, ground, radius: c.borderTopLeftRadius }; })()`);
              const got = await painted(s.at);
              check(`notes over a pin/${at}: the ground shows outside both of the sheet's round corners`, s.radius === "20px" && got.every((c) => apart(c, rgb(s.ground)) < apart(c, rgb(s.sheet))), J({ ...s, got }));
            }
            await shoot("pin-notes-open", device, mode, null);
          }
          if (kind === "notes") {
            await app.run(`(() => { const t = document.querySelector(${J(`${PIN} .dlv-more, ${PIN} .dlv-bar button`)}); t.focus(); const mac = /Mac/.test(navigator.platform); t.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true })); return true; })()`);
            const field = `document.querySelector(${J(`${PIN} .dlv-find-input`)})`;
            check(`find in a pin/${at}: opens`, await wait(`!!${field}`), J(await measure(PIN)));
            const by = await fills(field, `document.querySelector(${J(`${PIN} .dlv-bar`)})`);
            check(`find in a pin/${at}: its field has a shape of its own over the bar`, by >= 1.1, by);
            await shoot("pin-find", device, mode, { field: by });
            const steps = await focusSteps();
            check(`find in a pin/${at}: every control the keys are on shows it, Close find too`, steps.some((x) => x.label === "Close find") && steps.every((x) => x.seen && x.by >= 1.15), J(steps));
          }
        }

        // The pin's place while its file is read, and once that read failed.
        await reload(false);
        await app.run(`(__lg.pins = "wait", true)`);
        await go({ kind: "needs", ask: PINS.picture.ask });
        const place = (sel) => app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const s = getComputedStyle(e); return { border: s.borderTopWidth, shadow: s.boxShadow, bg: s.backgroundColor, pane: getComputedStyle(document.body).backgroundColor, radius: s.borderTopLeftRadius }; })()`);
        const flat = (p) => p && p.border === "0px" && p.shadow === "none" && !/, 0\)$/.test(p.bg) && p.bg !== p.pane && p.radius === "12px";
        check(`loading pin/${at}: its place shows`, await wait(`!!document.querySelector(".akp-wait")`));
        await inView(".akp-wait");
        const waits = await place(".akp-wait");
        check(`loading pin/${at}: the pin's own panel, no line round it`, flat(waits), J(waits));
        await shoot("pin-loading", device, mode, waits);
        await app.run(`(__lg.pins = "fail", true)`);
        check(`failed pin/${at}: said, with Try again`, await wait(`!!document.querySelector(".akp-fail button")`));
        await inView(".akp-fail");
        const fails = await place(".akp-fail");
        const again = await fills(`document.querySelector(".akp-fail button")`, `document.querySelector(".akp-fail")`);
        check(`failed pin/${at}: the same panel, Try again a step on it`, flat(fails) && again >= 1.1, J({ ...fails, again }));
        await shoot("pin-failed", device, mode, { ...fails, again });
        await app.run(`(__lg.pins = "", true)`);
        await press(".akp-fail button");
        check(`failed pin/${at}: Try again brings the file`, await wait(`!!document.querySelector(${J(`${PIN} .dla-viewport`)})`));

        // The same trouble on the file's own screen, with its way back.
        await reload(true);
        await app.run(`(__lg.refuse = ${J(REFUSED)}, true)`);
        await go({ kind: "deliverable", id: FILES.large.id });
        await wait(`!!document.querySelector(${J(TROUBLE)})`);
        const own = await measure(TROUBLE);
        check(`page refused/${at}: its name, its size, Download, Back and no Try again`, own?.words.includes(FILES.large.name) && own.words.includes(mb(LARGE.length)) && own.btns.length === 2 && own.btns[0].label === "Download" && /^Back/.test(own.btns[1].label), J(own));
        craft(`page refused/${at}`, own, device.touch);
        await shoot("page-size-limit", device, mode, own);
        await downloads(`page refused/${at}`, `${TROUBLE} button`, FILES.large.bytes.length);

        // A table past what is read whole over the line: its size and Download, and no button that does nothing.
        await reload(true);
        await go({ kind: "deliverable", id: FILES.table.id });
        check(`table, relay/${at}: too large to open here`, await wait(`document.querySelector(${J(NOTICE)})?.innerText.includes("Too large to open here")`), J(await measure(DLV)));
        const table = await measure(NOTICE);
        check(`table, relay/${at}: its size and Download alone`, table?.words === `Too large to open here ${mbWords(FILES.table.bytes.length)} Download` && J(table.btns.map((b) => b.label)) === J(["Download"]), J(table));
        const unread = await counted();
        check(`table, relay/${at}: never read whole`, unread.bytes < 2 * MiB, J(unread));
        craft(`table, relay/${at}`, table, device.touch);
        await shoot("table-too-large", device, mode, table);
        await downloads(`table, relay/${at}`, `${NOTICE} button`, FILES.table.bytes.length);

        // Pinned to the sidebar, where no stream opens: the pin's own screen says the size, with Download and Unpin.
        await reload(true, { streams: false });
        await go({ kind: "view", slug: "setup-walkthrough" });
        const PINNED = ".vw-unavail";
        check(`pinned, relay/${at}: too large to open here`, await wait(`document.querySelector(${J(PINNED)})?.innerText.includes("Too large to open here")`), J(await measure(DLV)));
        const pinned = await measure(PINNED);
        check(`pinned, relay/${at}: its size, Download, Unpin and no Try again`, pinned?.words.includes(mb(VIDEO.bytes.length)) && J(pinned.btns.map((b) => b.label)) === J(["Download", "Unpin from sidebar"]), J(pinned));
        craft(`pinned, relay/${at}`, pinned, device.touch);
        await shoot("pinned-size-limit", device, mode, pinned);
        await downloads(`pinned, relay/${at}`, `${PINNED} button`, VIDEO.bytes.length);

        // A picture whose line drops part way: the workbook's own card, Download, and Try again, which reads on and draws it.
        await reload(true);
        await app.run("(__lg.dropAt = 5e6, true)");
        await go({ kind: "deliverable", id: FILES.picture.id });
        const DROPPED = `${DLV} .dla-image .dlv-fallback`;
        check(`picture, relay/${at}: one that drops says it didn't load`, await wait(`document.querySelector(${J(DROPPED)})?.innerText.includes("This picture didn’t load")`), J(await measure(DLV)));
        const dropped = await measure(DROPPED);
        check(`picture, relay/${at}: Try again, then Download`, J(dropped?.btns.map((b) => b.label)) === J(["Try again", "Download"]), J(dropped));
        const faces = await app.run(`[...document.querySelectorAll(${J(`${DROPPED} button`)})].map((b) => getComputedStyle(b).backgroundColor)`);
        check(`picture, relay/${at}: Try again is the filled one`, faces.length === 2 && faces[0] !== faces[1] && (await app.run(`document.querySelector(${J(`${DROPPED} button`)}).matches(".is-primary")`)), J(faces));
        craft(`picture, relay/${at}`, dropped, device.touch);
        await shoot("picture-dropped", device, mode, dropped);
        await app.run("(__lg.dropAt = 0, true)");
        await downloads(`picture, relay/${at}`, `${DROPPED} button:not(.is-primary)`, FILES.picture.bytes.length);
        const had = (await counted()).bytes;
        await press(`${DROPPED} .is-primary`);
        check(`picture, relay/${at}: Try again draws the picture`, await wait(`document.querySelector(${J(`${DLV} .dla-image img`)})?.naturalWidth === 2000`), J(await measure(DLV)));
        const now = (await counted()).bytes;
        check(`picture, relay/${at}: read on from the blocks it had`, now - had < FILES.picture.bytes.length, J({ had, now }));

        // Straight from the hub: the same page and one past HTML_MOST.
        await reload(false);
        await go({ kind: "deliverable", id: FILES.large.id });
        check(`page, direct/${at}: Load preview`, await wait(`!!document.querySelector(${J(`${GATE} [data-load]`)})`), J(await measure(TROUBLE)));
        const direct = await counted();
        check(`page, direct/${at}: read from its stream address, not the line`, direct.tickets > 0 && direct.streamed > 0 && direct.bytes === 0, J(direct));
        craft(`page, direct/${at}`, await measure(GATE), device.touch);
        await shoot("page-load-preview", device, mode, await measure(GATE));
        check(`page, direct/${at}: Load preview holds the focus`, await pressFocused(`${GATE} [data-load]`));
        check(`page, direct/${at}: one press loads the whole page`, await wait(`__pillFrameDoc(document.querySelector(${J(PAGE)})).length > ${LARGE.length}`, 90_000));
        await onPreview(`page, direct/${at}`);
        await sleep(1500);
        await shoot("page-preview", device, mode, null);
        await go({ kind: "deliverable", id: FILES.huge.id });
        check(`page past the most, direct/${at}: Download alone`, await wait(`document.querySelector(${J(GATE)})?.innerText.includes("Too large to preview here")`));
        const huge = await measure(GATE);
        check(`page past the most, direct/${at}: its kind and size`, huge?.words.includes(`HTML ${mb(FILES.huge.bytes.length)}`) && J(huge.btns.map((b) => b.label)) === J(["Download"]), J(huge));
        await shoot("page-past-most", device, mode, huge);
        const TOOL = (name) => `[...document.querySelectorAll(${J(`${DLV} .dla-page-tools button`)})].find((b) => b.textContent.trim() === ${J(name)})`;
        await app.run(`(${TOOL("Source")}.click(), true)`);
        check(`page past the most, direct/${at}: Source shows its first window, Preview still there`, await wait(`!!document.querySelector(${J(`${DLV} .dla-long pre`)}) && !${TOOL("Preview")}.disabled`));
        check(`page past the most, direct/${at}: its size said once, by the bar under it`, await app.run(`(() => { const l = document.querySelector(${J(`${DLV} .dla-long`)}); return l.firstElementChild.matches(".dla-long-scroll") && !/plain text|too large/i.test(l.innerText.slice(-400)) && /^Showing .* of /.test(l.querySelector(".dla-more-t").textContent.trim()); })()`));
        const edges = await app.run(`(() => { const l = document.querySelector(${J(`${DLV} .dla-long`)}), left = (e) => { const g = document.createRange(); g.selectNodeContents(e); return Math.round(g.getClientRects()[0].left - l.getBoundingClientRect().left); }; return { code: left(l.querySelector("pre")), said: left(l.querySelector(".dla-more-t")), lines: l.querySelector("pre").textContent.split("\\n").length }; })()`);
        check(`page past the most, direct/${at}: its text and the words under it start on the gutter`, edges.code === 16 && edges.said === 16 && edges.lines > 40, J(edges));
        await shoot("page-past-most-source", device, mode, null);
        await app.run(`(${TOOL("Preview")}.click(), true)`);
        check(`page past the most, direct/${at}: and back to why`, await wait(`document.querySelector(${J(GATE)})?.innerText.includes("Too large to preview here")`));

        if (device.name === "desktop") {
          await reload(true);
          await go({ kind: "thread", id: thread });
          const card = `.dlc[data-deliverable=${J(FILES.large.id)}]`;
          await wait(`(document.querySelector(${J(card)})?.scrollIntoView({ block: "center" }), !!document.querySelector(${J(`${card} .dla-page-gate`)}))`);
          await app.run(`(() => { const c = document.querySelector(${J(card)}); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
          check(`side panel, relay/${at}: Load preview beside the thread`, await wait(`!!document.querySelector(${J(`section.dlv[data-placement=panel] .dla-page-gate [data-load]`)})`), J(await measure(DLV)));
          await sleep(600);
          craft(`side panel, relay/${at}`, await measure(GATE), false);
          await shoot("side-panel", device, mode, await measure(GATE));
        }
        if (device.name === "phone") {
          await reload(true);
          await go({ kind: "thread", id: thread });
          const card = `.dlc[data-deliverable=${J(FILES.large.id)}]`;
          check(`relay/${at}: in its thread's card the page says its kind and size`, await wait(`(document.querySelector(${J(card)})?.scrollIntoView({ block: "center" }), document.querySelector(${J(`${card} .dla-page-gate`)})?.innerText.replace(/\\s+/g, " ").includes(${J(`HTML ${mb(LARGE.length)}`)}))`), J(await measure(card)));
          const inCard = await counted();
          check(`relay/${at}: the thread's cards read no large file whole`, inCard.bytes < 8 * MiB, J(inCard));
          await inView(card);
          await shoot("card", device, mode, await measure(card));
        }
        if (device.name !== "phone" || mode !== "dark") continue;
        await reload(true);
        await go({ kind: "deliverable", id: FILES.small.id });
        check("relay: a 2 MB page is drawn unasked", await wait(`__pillFrameDoc(document.querySelector(${J(PAGE)})).length > ${FILES.small.bytes.length}`) && !(await measure(GATE)));
        await go({ kind: "deliverable", id: FILES.log.id });
        const LONG = `${DLV} .dla-long pre`;
        check("relay: a 5 MB log shows its first window", await wait(`document.querySelector(${J(LONG)})?.textContent.startsWith("09:00 step 0 ")`), J(await measure(TROUBLE)));
        const first = await app.run(`document.querySelector(${J(LONG)})?.textContent.length ?? 0`);
        await press(`${DLV} [data-more]`);
        check("relay: Load more adds the next", await wait(`document.querySelector(${J(LONG)}).textContent.length > ${Math.round(first * 1.8)}`));
        await go({ kind: "deliverable", id: FILES.picture.id });
        check("relay: a 9 MB picture is drawn", await wait(`document.querySelector(${J(`${DLV} .dla-image img`)})?.naturalWidth === 2000`), J(await measure(DLV)));
        await go({ kind: "deliverable", id: FILES.book.id });
        check("relay: a 9 MB workbook opens", await wait(`!!document.querySelector(${J(`${DLV} .dlv-grid`)})`), J(await measure(DLV)));
        const lined = await counted();
        check("relay: none of them read a stream address", lined.tickets === 0 && lined.streamed === 0 && lined.bytes > 0, J(lined));
        // An Office file the same: its card, and the sheet once it is read on.
        await reload(true);
        await app.run("(__lg.dropAt = 5e6, true)");
        await go({ kind: "deliverable", id: FILES.book.id });
        const CARD = `${DLV} .dlv-office > .dlv-fallback`;
        check("relay: a workbook that drops says it didn't load, with Try again", await wait(`document.querySelector(${J(CARD)})?.innerText.includes("didn’t load") && document.querySelector(${J(`${CARD} button`)})?.textContent.trim() === "Try again"`), J(await measure(DLV)));
        await shoot("office-dropped", device, mode, await measure(CARD));
        await app.run("(__lg.dropAt = 0, true)");
        await press(`${CARD} button`);
        check("relay: Try again opens the workbook", await wait(`!!document.querySelector(${J(`${DLV} .dlv-grid`)})`), J(await measure(DLV)));
      } catch (e) {
        check(`${at}: ran`, false, String(e?.stack ?? e));
      }
    }
  }
  const errors = app.said.filter((s) => s.level === "error" && !/Failed to load resource/.test(s.text));
  check("the page threw nothing", errors.length === 0, J(errors.slice(0, 4)));
} finally {
  writeFileSync(join(out, only ? `manifest-${[only, onlyMode].filter(Boolean).join("-")}.json` : "manifest.json"), J({ manifest, checks }, null, 2));
  await app.close();
}
const failed = checks.filter((c) => !c.ok);
console.log(`${manifest.length} pictures, ${checks.length - failed.length}/${checks.length} checks ok`);
process.exit(failed.length ? 1 : 0);
