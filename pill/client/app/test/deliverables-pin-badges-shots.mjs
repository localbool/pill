// Pictures of a note's pins on a PDF and on a picture, in the running app (a real hub, the demo's node, the built app),
// for the owner's visual sign-off (`itm_01MACSV0P3749BJ4QK9ECV9KZ5`, ask_01MACSRFAT4YWZS922WRCRJR83): a phone's pins
// paint their 22px number (never a 44px blob over the file), their 44 by 44 press an invisible reach; a resolved note
// fades its paint; right to left, a zoomed picture's pins stand on their points as left to right's do.
//
// A thread's PDF ("Launch brief.pdf": boxes on its title and two lines, one resolved, and the page's own pin) and its
// picture ("Storefront.png": twelve notes, points and boxes, one resolved, two close together, a two-digit one), each
// opened from the Deliverable route with Notes open, on a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a
// phone (390 by 844, a finger), in Dark and in Light; and the picture zoomed in on a phone, left to right and right to
// left. Not a test: a view that does not open is still shot, and named in manifest.json with what was missing.
//
//   CHROME=… node test/deliverables-pin-badges-shots.mjs <folder>
//
// Each picture's facts: every drawn pin's number box (w, h) and how far its middle stands from where it should (its
// point; off a box's corner), in manifest.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "pin-badges-shots");
mkdirSync(out, { recursive: true });

/** A one-page PDF with a title and lines of words (Helvetica), written by hand; pdf.js mends its missing table. */
function pdf() {
  const lines = [["Launch brief", 28], ["The storefront relaunch ships on 3 March.", 14], ["Checkout moves to one page; search gets filters.", 14], ["Owners: design, web, payments.", 14], ["Risks: card wallet review, image CDN cut-over.", 14], ["Next: copy review on Friday, QA on Monday.", 14]];
  let y = 720;
  const text = lines.map(([l, size], i) => `BT /F1 ${size} Tf 56 ${(y -= i === 0 ? 0 : i === 1 ? 44 : 26)} Td (${l}) Tj ET`).join("\n");
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[4 0 R]/Count 1>>", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents 5 0 R>>", `<</Length ${text.length}>>stream\n${text}\nendstream`];
  let body = "%PDF-1.4\n";
  const at = [];
  objs.forEach((o, i) => {
    at.push(body.length);
    body += `${i + 1} 0 obj${o}endobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** A 1200 by 800 PNG: a storefront's banner and a grid of product tiles, so pins stand over something to read past. */
function png(w = 1200, h = 800) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const tile = (x, y) => {
    if (y < 220) return x > 80 && x < 620 && y > 70 && y < 150 ? [250, 250, 250] : [40 + (x / w) * 60, 90 + (y / 220) * 40, 160];
    const cx = Math.floor((x - 40) / 280), cy = Math.floor((y - 260) / 260);
    const ix = (x - 40) % 280, iy = (y - 260) % 260;
    if (x < 40 || cx > 3 || y < 260 || cy > 1 || ix > 250 || iy > 230) return [236, 236, 232];
    if (iy > 170) return iy > 190 && iy < 205 && ix > 16 && ix < 180 ? [60, 60, 60] : [255, 255, 255];
    const hue = [[214, 120, 80], [90, 150, 110], [200, 170, 70], [120, 110, 190], [80, 160, 190], [190, 100, 140], [150, 150, 150], [230, 140, 60]][cx + cy * 4];
    return hue;
  };
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) raw.set(tile(x, y).map(Math.round), row + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const hub = app.hub;
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = `Storefront relaunch ${Date.now().toString(36)}`;
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the thread was not made");
  const pdfDel = registerKept(hub, { project, thread, name: "Launch brief.pdf", mime: "application/pdf", bytes: pdf() });
  const imgDel = registerKept(hub, { project, thread, name: "Storefront.png", mime: "image/png", bytes: png() });
  const note = (deliverable, selector, body, resolved = false) => {
    const r = cmd(hub, "deliverable.note_add", { deliverable, selector, body, send: true, thread }, thread);
    const id = J(r).match(/"(dnt_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1];
    if (resolved && id) cmd(hub, "deliverable.note_update", { note: id, status: "resolved" });
    return id;
  };
  // The PDF: its title (the owner's "Launch brief"), two lines (the second resolved), the page itself.
  note(pdfDel, { kind: "page", page_index: 0, rect: { x: 0.085, y: 0.075, w: 0.32, h: 0.06 } }, "Make the title the launch date.");
  note(pdfDel, { kind: "page", page_index: 0, rect: { x: 0.085, y: 0.135, w: 0.62, h: 0.03 } }, "Say which time zone.");
  note(pdfDel, { kind: "page", page_index: 0, rect: { x: 0.085, y: 0.168, w: 0.72, h: 0.03 } }, "Filters ship a week later.", true);
  note(pdfDel, { kind: "page", page_index: 0 }, "Add the brand page link.");
  // The picture: points and boxes over the banner and the tiles; 2 resolved; 5 and 6 close together; 12 has two digits.
  const geo = (x, y, w = 0, h = 0) => ({ kind: "geometry", x, y, w, h });
  const marks = [geo(0.08, 0.1, 0.44, 0.1), geo(0.62, 0.16), geo(0.04, 0.33, 0.21, 0.21), geo(0.3, 0.4), geo(0.55, 0.42), geo(0.58, 0.42), geo(0.8, 0.38, 0.17, 0.2), geo(0.12, 0.72), geo(0.36, 0.7, 0.18, 0.12), geo(0.6, 0.78), geo(0.82, 0.74), geo(0.9, 0.9)];
  marks.forEach((m, i) => note(imgDel, m, `Picture note ${i + 1}.`, i === 1));
  console.log(`seeded ${J({ project, thread, pdfDel, imgDel })}`);
  await sleep(500);

  const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 20_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const surface = "section.dlv:not([data-placement=inline])";
  const openNotes = async () => {
    const open = await app.run(`document.querySelector(${J(surface)})?.dataset.notes === "open"`).catch(() => false);
    if (!open) await app.run(`document.querySelector(${J(surface + " .dlv-notes-btn")})?.click()`).catch(() => {});
    await sleep(500);
  };
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  // Every drawn pin: its number's box and how far its middle stands from where it should.
  const PIN_FACTS = `(() => {
    const s = document.querySelector(${J(surface)});
    if (!s) return null;
    const pins = [...s.querySelectorAll(".dla-marks .dla-pin")].filter((p) => p.getClientRects().length).map((p) => {
      const n = p.querySelector(".dla-pin-n"), pr = p.getBoundingClientRect(), nr = n.getBoundingClientRect();
      const cs = getComputedStyle(p), zoom = parseFloat(cs.getPropertyValue("--dla-zoom")) || 1, bw = parseFloat(cs.borderLeftWidth) * zoom;
      const box = p.dataset.shape === "box";
      const sx = box ? pr.left + bw + nr.width * 0.1 : pr.left, sy = box ? pr.top + bw - nr.height * 0.1 : pr.top;
      return { n: n.textContent, shape: p.dataset.shape, resolved: p.hasAttribute("data-resolved"), w: +nr.width.toFixed(1), h: +nr.height.toFixed(1), off: [+(nr.left + nr.width / 2 - sx).toFixed(1), +(nr.top + nr.height / 2 - sy).toFixed(1)], opacity: getComputedStyle(n).opacity };
    });
    return { placement: s.dataset.placement, notes: s.dataset.notes, dir: document.documentElement.dir || "ltr", coarse: matchMedia("(pointer: coarse)").matches, pins };
  })()`;
  const shoot = async (file, open) => {
    let missing = null;
    try {
      missing = await open();
    } catch (e) {
      missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
    }
    await sleep(300);
    const facts = await app.run(PIN_FACTS).catch(() => null);
    if (!missing && !facts?.pins?.length) missing = "no pins drawn";
    if (facts) facts.said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
    await app.shot(join(out, file));
    manifest.push({ file, missing, facts });
    console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
  };
  const openKind = (id, ready) => async () => {
    await go({ kind: "deliverable", id });
    if (!(await wait(surface))) return "no surface";
    if (!(await wait(`${surface} ${ready}`, 20_000))) return `no ${ready}`;
    await openNotes();
    if (!(await wait(`${surface} .dla-marks .dla-pin`, 10_000))) return "no pins";
    await sleep(700);
    return null;
  };
  const escape = () => app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      await shoot(`pdf-${device.name}-${mode.name}.png`, openKind(pdfDel, ".dla-pdf-canvas"));
      await escape();
      await shoot(`image-${device.name}-${mode.name}.png`, openKind(imgDel, ".dla-img"));
      await escape();
      if (device.name === "phone") {
        // The picture zoomed in (three presses of Zoom in), left to right and right to left: its pins on their points.
        for (const dir of ["ltr", "rtl"]) {
          await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
          await shoot(`image-zoom-${dir}-${device.name}-${mode.name}.png`, async () => {
            const miss = await openKind(imgDel, ".dla-img")();
            if (miss) return miss;
            for (let i = 0; i < 3; i++) {
              const pressed = await app.run(`(() => { const b = document.querySelector(${J(surface)} + ' [aria-label="Zoom in"]'); if (!b) return false; b.click(); return true; })()`);
              if (!pressed) return "no Zoom in";
              await sleep(250);
            }
            await sleep(500);
            return null;
          });
          await escape();
        }
        await app.run(`(document.documentElement.dir = "ltr", true)`);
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
