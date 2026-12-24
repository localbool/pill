// Pill Office's capability disclosure ("Some parts view only"): its list stays inside the deliverable's DOM and is lifted
// into the top layer (ui-sdk's showPopover()) over the toolbar and the filmstrip, so it must stand on its own opaque Ink & Paper surface (itm_01MA10CDVFBN2XJPK832T31JHA:
// it was drawn see-through, the `upop` without the legacy `.pop` whose unscoped rule paints the other menus). Read in
// the built app on a deck the engine keeps but does not fully edit (one slide with animations), Dark and Light, on a
// desktop and on a phone by touch; the source is read for the rules it must keep.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// ------------------------------------------------------------------------------------------------- the source

test("the source: a `u-on-float` upop, with a rule of its own that outweighs `.bd .upop`", () => {
  // What the page cannot tell apart: the classes it is drawn with and the rule that paints it (the browser test below
  // proves what that rule computes to).
  const tsx = strip(readFileSync(join(OFFICE, "CapabilityDisclosure.tsx"), "utf8"));
  assert.match(tsx, /<PopoverContent class="upop u-on-float dlv-cap-pop"/, "the floating surface's context, no legacy `.pop`");
  const css = strip(readFileSync(join(OFFICE, "css/office.css"), "utf8"));
  assert.match(css, /\n\.bd \.upop\.dlv-cap-pop,\.upop\.dlv-cap-pop\{[^}]*\}/, "a rule that outweighs `.bd .upop` (its hairline border)");
});

// ------------------------------------------------------------------------------------------------- the deck

const glue = await import(pathToFileURL(join(OFFICE, "wasm/pill_office_wasm.js")).href);
glue.initSync({ module: readFileSync(join(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });

/** A zip's entries, each inflated. */
function unzip(bytes) {
  const b = Buffer.from(bytes);
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  const out = [];
  for (let k = 0, at = b.readUInt32LE(end + 16); k < b.readUInt16LE(end + 10); k++) {
    const nameLen = b.readUInt16LE(at + 28);
    const local = b.readUInt32LE(at + 42);
    const name = b.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(from, from + b.readUInt32LE(at + 20));
    out.push({ name, data: b.readUInt16LE(at + 10) === 8 ? inflateRawSync(raw) : Buffer.from(raw) });
    at += 46 + nameLen + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}

/** The entries, deflated into a zip again. */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(head, n, packed);
    centrals.push(c, n);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Three slides with words on them, the first one animated: the engine keeps its animations but does not edit them. */
function animatedDeck() {
  let b = glue.create_blank("pptx");
  const shapes = glue.inspect_document(b).deck.slides[0].shapes.filter((x) => x.has_text_frame);
  const ops = shapes.slice(0, 2).map((s, k) => ({ op: "pptx_replace_shape_text", slide_index: 0, shape: { index: s.shape_index }, new_text: k ? "Q4, the Gulf first" : "Launch with motion" }));
  ops.push({ op: "pptx_duplicate_slide", slide_index: 0 }, { op: "pptx_duplicate_slide", slide_index: 1 });
  b = Buffer.from(glue.apply_operations(b, J(ops)));
  const entries = unzip(b);
  const slide = entries.find((e) => e.name === "ppt/slides/slide1.xml");
  slide.data = Buffer.from(slide.data.toString("utf8").replace("</p:sld>", '<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"/></p:par></p:tnLst></p:timing></p:sld>'), "utf8");
  return zip(entries);
}

// ------------------------------------------------------------------------------------------------- the page

/** sRGB relative luminance of a computed `rgb()`/`rgba()`. */
function luminance(rgb) {
  const [r, g, b] = rgb.slice(0, 3).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const parts = (css) => (/rgba?\(([^)]*)\)/.exec(css)?.[1] ?? "").split(/[\s,/]+/).filter(Boolean).map(Number);
const contrast = (a, b) => {
  const [x, y] = [luminance(parts(a)), luminance(parts(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

test("the open disclosure stands on an opaque surface over the toolbar, Dark and Light, desktop and phone", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const project = rows(app.hub, "project")[0]?.id ?? null;
    const title = `Motion ${Date.now().toString(36)}`;
    cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
    const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
    assert.ok(thread, "the thread was made");
    const id = registerKept(app.hub, { project, thread, name: "Launch with motion.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes: animatedDeck() });
    await sleep(500);
    const seen = [];
    for (const device of DEVICES) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
      await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const theme of ["dark", "light"]) {
        const at = `${device.name}/${theme}`;
        await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
        await app.send("Page.reload", { ignoreCache: false });
        await sleep(500);
        await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
        await app.until(`!!document.querySelector("section.dlv .dlv-office-deck img")`, 30_000);
        await app.until(`!!document.querySelector(".dlv-cap-pill")`, 15_000);
        await app.run(`(document.querySelector(".dlv-cap-pill").click(), true)`);
        await app.until(`!!document.querySelector(".dlv-cap-pop")`, 5_000);
        await sleep(400);
        const f = await app.run(`(() => {
          const pop = document.querySelector(".dlv-cap-pop");
          const s = getComputedStyle(pop);
          const r = pop.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 24));
          const under = getComputedStyle(document.querySelector("section.dlv")).backgroundColor;
          // The tokens as this theme computes them, read off a probe inside the list (so it sees the same custom properties).
          const probe = pop.appendChild(document.createElement("i"));
          probe.style.cssText = "position:absolute;visibility:hidden;border-radius:var(--u-r-panel);box-shadow:var(--u-shadow-float)";
          const t = getComputedStyle(probe);
          const want = { radius: t.borderTopLeftRadius, shadow: t.boxShadow };
          probe.remove();
          return { bg: s.backgroundColor, ink: s.color, radius: s.borderTopLeftRadius, shadow: s.boxShadow, border: s.borderTopWidth, want,
            box: { l: r.left, t: r.top, r: r.right, b: r.bottom }, vw: innerWidth, vh: innerHeight, onTop: !!hit && pop.contains(hit), under };
        })()`);
        seen.push({ at, ...f });
        const alpha = parts(f.bg)[3];
        assert.ok(parts(f.bg).length >= 3 && (alpha === undefined || alpha === 1), `${at}: an opaque surface, not ${f.bg}`);
        assert.ok(contrast(f.ink, f.bg) >= 4.5, `${at}: legible words (${f.ink} on ${f.bg}: ${contrast(f.ink, f.bg).toFixed(2)})`);
        assert.equal(f.radius, f.want.radius, `${at}: a panel's corners (--u-r-panel)`);
        assert.ok(f.shadow !== "none" && f.shadow === f.want.shadow, `${at}: lifted by --u-shadow-float (${f.shadow} vs ${f.want.shadow})`);
        assert.equal(f.border, "0px", `${at}: no border beside the shadow`);
        assert.equal(f.onTop, true, `${at}: the list is what lies on top at its middle`);
        assert.ok(f.box.l >= 0 && f.box.t >= 0 && f.box.r <= f.vw && f.box.b <= f.vh, `${at}: inside the window ${J(f.box)}`);
      }
    }
    // The two themes paint two surfaces (the token follows the theme, not one fixed colour).
    const desk = seen.filter((s) => s.at.startsWith("desktop/"));
    assert.notEqual(desk[0].bg, desk[1].bg, J(desk));
    console.log(J(seen.map(({ at, bg, ink, shadow, under }) => ({ at, bg, ink, under, shadow: shadow.slice(0, 60) }))));
  } finally {
    await app.close();
  }
});
