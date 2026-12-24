// Pictures of the views the Files Streaming residuals touch (`itm_01M9Y5SWZSWZQTQ54353TJ424W`), for looking at by eye
// (the 4-layer UI gate's layer 3): a ~9 MB log delivered by a notice and pinned by an ask, each opened Expanded (Notes
// stays closed where it would be a sheet over the Load more bar: R2-N1); a 1.4 MB Markdown document's card in its thread
// (no Preview and Source row in the card: R2-M3); and a 1.4 MB HTML page opened from Files on its Source (plain, never
// highlighted whole: M2). On a desktop (1440 by 900), a tablet (834 by 1194, a finger), a tablet's split view (700 by
// 1000, a finger) and a phone (390 by 844, a finger), in Dark and in Light. Not a test: a view that does not open is
// still shot, and named in manifest.json with what was missing.
//
//   CHROME=… [SHOT_DEVICES=desktop,tablet] node test/deliverables-residuals-shots.mjs <folder>
//
// Besides each 2x PNG, a 1x WebP (`<name>.webp`, CSS pixels, quality SHOT_WEBP_Q or 80) small enough to hand on in a
// sandbox job's log for the visual audit. SHOT_DEVICES names the devices to shoot (all four when left out).
//
// Writes <surface>-<device>-<mode>.png (surface: notice-expanded-log, ask-expanded-log, deliverable-notes-open,
// thread-card-md, thread-card-under-header, compare (desktop and tablet), files-html-source) and manifest.json.
//
// Each picture's facts (`itm_01M9YHQ88YQZ78SZJQ7D3Q640Y`, Expanded chrome polish): how far the bar's controls, Rev
// pill and title sit from the window's top edge (`barClear`, >= 8 in Expanded), the host foot's buttons (`foot`, >= 44
// high on a finger), Notes' state and whether there are notes, the Notes toggle's and the segmented control's width and
// colours pressed and not (`notesBtn`, `seg`, `barBtns`), the phone thread header's divider (`thh`), and the measured
// contrast of the muted labels (`contrast`: `.dlc-rev`, `.dlv-rev`, `.dla-readout`, >= 4.5).

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";
import { createHash } from "node:crypto";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "residuals-shots");
mkdirSync(out, { recursive: true });

const dir = mkdtempSync(join(tmpdir(), "pill-residuals-shots-"));
const LOG = join(dir, "release-build.log");
const MD = join(dir, "handbook.md");
const HTML = join(dir, "report.html");
const CMP = join(dir, "release-plan.md");
writeFileSync(LOG, Array.from({ length: 100_000 }, (_, i) => `${String(i).padStart(6, "0")}  12:04:${String(i % 60).padStart(2, "0")}  INFO  build  step ${i} of the release build — compiled, linked and checked\n`).join(""));
const para = (i) => `## Part ${i}\n\nThe words of part ${i}, with a [link](https://example.com/${i}) and **bold** words in them.\n\n`;
writeFileSync(MD, Array.from({ length: 13_000 }, (_, i) => para(i)).join(""));
writeFileSync(HTML, `<!doctype html><html><head><title>Report</title></head><body>\n${Array.from({ length: 16_000 }, (_, i) => `<section id="s${i}"><h2>Section ${i}</h2><p>Rows of the <b>report</b>, part ${i}.</p></section>`).join("\n")}\n</body></html>\n`);

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  // A tablet's split view (or a narrow window): Expanded under NOTES_RAIL_MIN (720) of surface, where Notes would be a
  // sheet over the foot, so its own default leaves it closed (R2-N1).
  { name: "split", width: 700, height: 1000, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const only = (process.env.SHOT_DEVICES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
if (only.length) DEVICES.splice(0, DEVICES.length, ...DEVICES.filter((d) => only.includes(d.name)));
const WEBP_Q = Number(process.env.SHOT_WEBP_Q ?? 80);
/** SHOT_CROPS=1: instead of the whole view, its top and foot at CSS pixels and a small whole view (`-top`, `-foot`, `-thumb`). */
const CROPS = process.env.SHOT_CROPS === "1";
/** SHOT_SURFACES names the surfaces to shoot (all when left out). */
const ONLY_SURFACES = (process.env.SHOT_SURFACES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

/** The first `<prefix>_…` id in a command's output. */
const idIn = (v, prefix) => J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`))?.[1] ?? null;

/**
 * A thread with the log and the Markdown document as its deliverables (kept by the hub, uploaded in pieces), an ask
 * pinning the log and a notice delivering it. Each step said, not thrown: a picture names what is missing.
 */
function seed(hub) {
  const said = [];
  const node = (rows(hub, "node").find((n) => /studio/i.test(String(n.name ?? ""))) ?? rows(hub, "node").find((n) => !n.revoked) ?? rows(hub, "node")[0])?.id ?? null;
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = `Release build ${Date.now().toString(36)}`;
  let thread = null;
  try {
    cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
    thread = rows(hub, "thread").find((t) => t.title === title)?.id ?? null;
  } catch (e) {
    said.push(`thread: ${e.message.slice(0, 300)}`);
  }
  const register = (name, mime, path) => {
    try {
      return registerKept(hub, { project, thread, name, mime, bytes: readFileSync(path) });
    } catch (e) {
      said.push(`${name}: ${e.message.slice(0, 300)}`);
      return null;
    }
  };
  const log = thread ? register("release-build.log", "text/plain", LOG) : null;
  const md = thread ? register("handbook.md", "text/markdown", MD) : null;
  // A short document with two committed revisions, for Compare (its bar, and its revision picker under 1100px).
  let cmp = null;
  if (thread) {
    const one = Buffer.from(`# Release plan\n\n${Array.from({ length: 40 }, (_, i) => `Step ${i}: build, check and ship part ${i}.`).join("\n\n")}\n`);
    const two = Buffer.from(one.toString().replace("Step 3: build", "Step 3: build twice") + "\nStep 40: tell everyone.\n");
    writeFileSync(CMP, one);
    cmp = register("release-plan.md", "text/markdown", CMP);
    if (cmp) {
      try {
        const head = hubRead(hub, "deliverables.get", { deliverable: cmp })?.head?.id;
        const att = uploadKept(hub, "release-plan.md", "text/markdown", two);
        cmd(hub, "deliverable.commit_revision", { deliverable: cmp, content_ref: { kind: "attachment", attachment: att }, sha256: createHash("sha256").update(two).digest("hex"), byte_size: two.length, summary: "Second cut", ...(head ? { expect_head: head } : {}) }, thread);
      } catch (e) {
        said.push(`compare revision: ${e.message.slice(0, 300)}`);
      }
    }
  }
  let ask = null;
  let notice = null;
  if (log) {
    try {
      const askTitle = `Ship the release build ${Date.now().toString(36)}`;
      cmd(hub, "ask.raise", { thread, title: askTitle, context: "The build log is attached for a last look.", parts: [{ id: "ok", kind: "approve", action: "Ship it", does: "Publishes the build.", where: "release-build.log", undo: "Hold the release." }] }, thread);
      ask = rows(hub, "ask").find((a) => a.title === askTitle)?.id ?? null;
      if (ask) cmd(hub, "deliverable.pin", { ask, deliverables: [{ deliverable: log }] });
    } catch (e) {
      said.push(`ask: ${e.message.slice(0, 300)}`);
    }
    try {
      const key = `residuals-${Date.now().toString(36)}`;
      const posted = cmd(hub, "notice.post", { text: "The release build finished. Its whole log is attached.", key, ...(project ? { project } : {}), thread }, thread);
      notice = idIn(posted, "ntc") ?? rows(hub, "notice").find((n) => n.key === key)?.id ?? null;
      if (notice) cmd(hub, "deliverable.pin", { notice, deliverables: [{ deliverable: log }] });
    } catch (e) {
      said.push(`notice: ${e.message.slice(0, 300)}`);
    }
  }
  return { project, thread, node, log, md, cmp, ask, notice, said };
}

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const w = seed(app.hub);
  console.log(`seeded ${J(w)}`);
  await sleep(500);
  const go = (screen, project = w.project) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 45_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const SURFACE = "section.dlv:not([data-placement=inline])";
  /** Expanded, from the surface's own bar (or its More menu where the bar has no room). */
  const expand = async () => {
    const placement = await app.run(`document.querySelector(${J(SURFACE)})?.dataset.placement ?? null`);
    if (placement === "fullpage" || placement === "mobile") return true;
    const pressed = await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${SURFACE} button, ${SURFACE} [role=menuitem]`)})].find((x) => x.textContent.trim() === "Expand" || x.getAttribute("aria-label") === "Expand"); if (!b) return false; b.click(); return true; })()`);
    if (!pressed) return false;
    return app.until(`["fullpage","mobile"].includes(document.querySelector(${J(SURFACE)})?.dataset.placement)`, 15_000).then(() => true, () => false);
  };

  /** Presses the surface's Notes toggle if Notes is closed; true once the rail or sheet is open. */
  const openNotes = async () => {
    const open = await app.run(`(() => { const s = document.querySelector(${J(SURFACE)}); if (!s) return false; if (s.dataset.notes === "open") return true; const b = s.querySelector(".dlv-notes-btn"); if (!b) return false; window.__notesBtnShut = { bg: getComputedStyle(b).backgroundColor, shadow: getComputedStyle(b).boxShadow, pressed: b.getAttribute("aria-pressed") }; b.click(); return true; })()`);
    if (!open) return false;
    return app.until(`document.querySelector(${J(SURFACE)})?.dataset.notes === "open" && !!document.querySelector(${J(`${SURFACE} .dlv-notes`)})`, 10_000).then(() => true, () => false);
  };

  const SURFACES = [
    {
      name: "notice-expanded-log",
      async open() {
        if (!w.notice) return `no notice: ${w.said.join("; ")}`;
        await go({ kind: "needs", notice: w.notice });
        if (!(await wait(SURFACE))) return "Notice Focus shows no file";
        if (!(await expand())) return "no Expand";
        if (!(await wait(`${SURFACE} .dla-more`))) return "the log did not open a window at a time";
        await sleep(600);
        return null;
      },
    },
    {
      name: "ask-expanded-log",
      async open() {
        if (!w.ask) return `no ask: ${w.said.join("; ")}`;
        await go({ kind: "needs", ask: w.ask });
        if (!(await wait(SURFACE))) return "the ask shows no pinned file";
        if (!(await expand())) return "no Expand";
        if (!(await wait(`${SURFACE} .dla-more`))) return "the log did not open a window at a time";
        await sleep(600);
        return null;
      },
    },
    {
      name: "deliverable-notes-open",
      async open() {
        if (!w.md) return `no Markdown deliverable: ${w.said.join("; ")}`;
        await app.run(`(window.__notesBtnShut = null, true)`);
        await go({ kind: "deliverable", id: w.md });
        if (!(await wait(SURFACE))) return "the deliverable did not open";
        if (!(await expand())) return "no Expand";
        if (!(await openNotes())) return "Notes did not open";
        await sleep(600);
        return null;
      },
    },
    {
      name: "thread-card-md",
      async open() {
        if (!w.md) return `no Markdown deliverable: ${w.said.join("; ")}`;
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.md}"]`;
        if (!(await wait(card))) return "no card in the thread";
        if (!(await wait(`${card} .dla-md .dla-plain`))) return "the card shows no text";
        await app.run(`document.querySelector(${J(card)})?.scrollIntoView({ block: "center" })`);
        await sleep(600);
        return null;
      },
    },
    {
      // The card's head scrolled right up under the thread's header (the phone's `Idle` and the card's `Rev 1` meet).
      name: "thread-card-under-header",
      async open() {
        if (!w.md) return `no Markdown deliverable: ${w.said.join("; ")}`;
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.md}"]`;
        if (!(await wait(card))) return "no card in the thread";
        await app.run(`(() => { const c = document.querySelector(${J(card)}); const h = document.querySelector(".th>.thh"); const box = c?.closest(".msgs, .home-msgs") ?? c?.parentElement; if (!c || !box) return false; box.scrollTop += c.getBoundingClientRect().top - (h ? h.getBoundingClientRect().bottom : 0) - 2; return true; })()`);
        await sleep(600);
        return null;
      },
    },
    {
      // Compare of two committed revisions: its bar 8px clear of the top edge, its revision picker under 1100px.
      name: "compare",
      devices: ["desktop", "tablet"],
      async open() {
        if (!w.cmp) return `no two-revision document: ${w.said.join("; ")}`;
        await go({ kind: "deliverable", id: w.cmp, view: "compare" });
        if (!(await wait(`${SURFACE}[data-placement=compare] .dlv-compare`))) return "Compare did not open";
        await sleep(900);
        return null;
      },
    },
    {
      name: "files-html-source",
      async open() {
        if (!w.node) return "no machine";
        await go({ kind: "files", node: w.node, path: HTML }, null);
        if (!(await wait(`${SURFACE} .dla-html .dla-plain`))) return "the page did not open on its plain Source";
        await sleep(600);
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
        if (s.devices && !s.devices.includes(device.name)) continue;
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
            const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
            // Colours as drawn: rgb(), rgba() or color(srgb …), laid over what is under them, for a WCAG contrast ratio.
            const parse = (c) => {
              let m = /rgba?\\(([^)]+)\\)/.exec(c ?? "");
              if (m) { const p = m[1].split(/[\\s,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
              m = /color\\(srgb ([^)]+)\\)/.exec(c ?? "");
              if (m) { const p = m[1].split(/[\\s/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
              return null;
            };
            const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
            const groundOf = (el) => {
              const layers = [];
              for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
              let base = parse(getComputedStyle(document.body).backgroundColor) ?? [255, 255, 255, 1];
              if (base[3] < 1) base = [255, 255, 255, 1];
              for (const c of layers.reverse()) base = over(c, base);
              return base;
            };
            const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
            const ratioOf = (a, b) => { const x = lum(a), y = lum(b); return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };
            const hex = (c) => c ? "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("") : null;
            const contrast = (el) => {
              if (!el || el.getBoundingClientRect().height === 0) return null;
              const cs = getComputedStyle(el);
              const ground = groundOf(el);
              const fg = parse(cs.color);
              if (!fg) return { color: cs.color };
              const ink = over(fg, ground);
              return { text: el.textContent.trim().slice(0, 60), ink: hex(ink), ground: hex(ground), ratio: ratioOf(ink, ground) };
            };
            const look = (el) => el ? { bg: hex(over(parse(getComputedStyle(el).backgroundColor) ?? [0, 0, 0, 0], groundOf(el.parentElement))), shadow: getComputedStyle(el).boxShadow } : null;
            const shown = (el) => !!el && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().height > 0;
            const s = document.querySelector(${J(SURFACE)});
            const card = ${w.md ? `document.querySelector(${J(`.dlc[data-deliverable="${w.md}"]`)})` : "null"};
            const more = s?.querySelector(".dla-more");
            const notes = s?.querySelector(".dlv-notes");
            const moreRect = rect(more);
            const notesRect = shown(notes) ? rect(notes) : null;
            const bar = s?.querySelector(".dlv-bar");
            const barRect = bar?.getBoundingClientRect();
            /** The bar's things and the title's words: how far the highest sits from the window's top edge. */
            const barThings = bar ? [...bar.querySelectorAll("button, [role=button], input, .dlv-rev")].filter(shown).map((e) => e.getBoundingClientRect().top) : [];
            const title = bar?.querySelector(".dlv-title");
            if (title && shown(title)) { const r = document.createRange(); r.selectNodeContents(title); for (const x of r.getClientRects()) if (x.height > 0) barThings.push(x.top); }
            const notesBtn = s?.querySelector(".dlv-notes-btn");
            const seg = s?.querySelector(".dlv-seg");
            const thh = document.querySelector(".th>.thh");
            const thhCs = thh ? getComputedStyle(thh) : null;
            return {
              vh: innerHeight,
              barClear: barThings.length ? Math.round(Math.min(...barThings) * 10) / 10 : null,
              save: (() => { const v = bar?.querySelector(".dlv-save"); if (!v) return null; const r = v.getBoundingClientRect(); return { t: v.textContent.trim(), w: Math.round(r.width), sw: v.scrollWidth, cw: v.clientWidth, live: v.getAttribute("role") }; })(),
              slots: bar ? [...bar.children].filter((x) => x.classList.contains("dlv-bar-slot")).map((x) => ({ slot: x.dataset.slot, sw: x.scrollWidth, cw: x.clientWidth, display: getComputedStyle(x).display })) : [],
              barH: barRect ? Math.round(barRect.height) : null,
              hasNotes: notesBtn ? /Notes, [1-9]/.test(notesBtn.getAttribute("aria-label") ?? "") : null,
              foot: s ? [...s.querySelectorAll(".dlv-host-foot .btn, .dlv-host-foot button")].filter(shown).map((b) => ({ t: b.textContent.trim().slice(0, 24), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })) : [],
              notesBtn: notesBtn && shown(notesBtn) ? { w: Math.round(notesBtn.getBoundingClientRect().width), ofBar: barRect ? Math.round((notesBtn.getBoundingClientRect().width / barRect.width) * 100) / 100 : null, pressed: notesBtn.getAttribute("aria-pressed"), ...look(notesBtn), label: contrast(notesBtn)?.ratio ?? null, shut: window.__notesBtnShut ?? null } : null,
              barBtns: bar ? [...bar.querySelectorAll(".dlv-btn")].filter(shown).map((b) => ({ t: b.textContent.trim().slice(0, 16) || b.getAttribute("aria-label"), pressed: b.getAttribute("aria-pressed"), w: Math.round(b.getBoundingClientRect().width), ...look(b) })) : [],
              seg: seg && shown(seg) ? { w: Math.round(seg.getBoundingClientRect().width), ofHead: Math.round((seg.getBoundingClientRect().width / seg.parentElement.getBoundingClientRect().width) * 100) / 100, ...look(seg), items: [...seg.children].filter(shown).map((i) => ({ t: i.textContent.trim(), checked: i.getAttribute("aria-checked"), h: Math.round(i.getBoundingClientRect().height), ...look(i), label: contrast(i)?.ratio ?? null })) } : null,
              thh: thh && shown(thh) ? { bottom: Math.round(thh.getBoundingClientRect().bottom), border: thhCs.borderBottomWidth + " " + hex(parse(thhCs.borderBottomColor)), padBottom: thhCs.paddingBottom, divider: parse(thhCs.borderBottomColor) ? ratioOf(over(parse(thhCs.borderBottomColor), groundOf(thh)), groundOf(thh)) : null } : null,
              contrast: {
                dlcRev: contrast(document.querySelector(".dlc .dlc-rev")),
                dlvRev: contrast(s?.querySelector(".dlv-rev")),
                readouts: s ? [...s.querySelectorAll(".dla-readout")].filter(shown).map(contrast) : [],
              },
              surface: s ? { placement: s.dataset.placement, notes: s.dataset.notes, context: s.dataset.context, ...rect(s) } : null,
              bar: moreRect,
              barCovered: !!(more && notesRect && (() => { const b = more.getBoundingClientRect(); const n = notes.getBoundingClientRect(); return n.top < b.bottom && n.bottom > b.top && n.left < b.right && n.right > b.left; })()),
              barOnScreen: !!(moreRect && moreRect.top >= 0 && moreRect.bottom <= innerHeight),
              notesSheet: notesRect,
              readout: s?.querySelector(".dla-more-t")?.textContent ?? null,
              tools: s ? [...s.querySelectorAll(".dla-tools")].filter(shown).map((t) => ({ label: t.getAttribute("aria-label"), buttons: [...t.querySelectorAll("button")].map((b) => ({ t: b.textContent.trim(), pressed: b.getAttribute("aria-pressed"), off: b.disabled })), note: t.querySelector(".dla-readout")?.textContent ?? "" })) : [],
              plain: !!s?.querySelector(".dla-html .dla-plain"),
              highlighted: !!s?.querySelector(".dla-html .dla-code-host"),
              card: card ? { ...rect(card), toolsShown: [...card.querySelectorAll(".dla-tools")].filter(shown).length, moreShown: [...card.querySelectorAll(".dla-more")].filter(shown).length } : null,
              alerts: s ? [...s.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim().slice(0, 120)) : [],
            };
          })()`)
          .catch(() => null);
        if (facts) facts.said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
        // A side panel at its narrowest (440px of surface): the bar's slots never overflow and the state word is never cut.
        if (facts?.surface?.placement === "panel")
          facts.bar440 = await app
            .run(`(async () => {
              const s = document.querySelector(${J(SURFACE)});
              const was = s.style.cssText;
              s.style.width = "440px";
              s.style.maxWidth = "440px";
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
              const bar = s.querySelector(".dlv-bar");
              const b = bar.getBoundingClientRect();
              const v = bar.querySelector(".dlv-save");
              const vr = v ? v.getBoundingClientRect() : null;
              const out = {
                w: Math.round(s.getBoundingClientRect().width),
                slots: [...bar.children].filter((x) => x.classList.contains("dlv-bar-slot")).map((x) => ({ slot: x.dataset.slot, sw: x.scrollWidth, cw: x.clientWidth })),
                outside: [...bar.querySelectorAll("button, [role=button]")].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && (r.right > b.right + 0.5 || r.left < b.left - 0.5); }).map((x) => x.textContent.trim() || x.getAttribute("aria-label")),
                save: v ? { t: v.textContent.trim(), w: Math.round(vr.width), sw: v.scrollWidth, cw: v.clientWidth } : null,
              };
              s.style.cssText = was;
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              return out;
            })()`)
            .catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        await app.shot(join(out, file));
        try {
          const webp = async (name, clip) => {
            const g = await app.send("Page.captureScreenshot", { format: "webp", quality: WEBP_Q, clip });
            writeFileSync(join(out, file.replace(/\.png$/, name)), Buffer.from(g.data, "base64"));
          };
          if (CROPS) {
            // What this wave touches, at CSS pixels: the top (the bar, the Notes head, a thread's header and the card under
            // it), the foot (the host's answers, the Load more bar), and the whole view small for its layout.
            const H = device.height;
            const W = device.width;
            await webp("-top.webp", { x: 0, y: 0, width: W, height: Math.min(180, H), scale: 0.5 });
            await webp("-foot.webp", { x: 0, y: H - 160, width: W, height: 160, scale: 0.5 });
            await webp("-thumb.webp", { x: 0, y: 0, width: W, height: H, scale: 0.18 });
          } else await webp(".webp", { x: 0, y: 0, width: device.width, height: device.height, scale: 0.5 });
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
  rmSync(dir, { recursive: true, force: true });
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
// The polish's own checks, said per picture (never failing the run: a picture is still looked at).
const fails = [];
for (const m of manifest) {
  const f = m.facts;
  // A view that did not open is a failure of the run, never a pass by omission.
  if (m.missing) fails.push(`${m.file}: did not open: ${String(m.missing).slice(0, 160)}`);
  if (!f || m.missing) continue;
  const expanded = ["fullpage", "compare"].includes(f.surface?.placement);
  if (expanded && f.barClear !== null && f.barClear < 8) fails.push(`${m.file}: bar ${f.barClear}px from the top edge`);
  if (m.device !== "desktop") for (const b of f.foot) if (b.h < 44) fails.push(`${m.file}: foot button ${b.t} ${b.h}px high`);
  if (f.barCovered) fails.push(`${m.file}: the Load more bar is covered by Notes`);
  if (f.notesBtn && f.notesBtn.ofBar > 0.5) fails.push(`${m.file}: the Notes toggle is ${f.notesBtn.ofBar} of the bar`);
  if (f.seg && f.seg.ofHead > 0.8) fails.push(`${m.file}: the Open | Resolved control is ${f.seg.ofHead} of its head`);
  // The chosen segment is never the track's own colour (Notes' Open | Resolved, Compare's revision picker).
  if (f.seg) {
    const on = f.seg.items.find((i) => i.checked === "true");
    if (!on) fails.push(`${m.file}: no chosen segment`);
    else if (on.bg === f.seg.bg) fails.push(`${m.file}: the chosen segment (${on.bg}) is the track's colour`);
  } else if (m.surface === "deliverable-notes-open" || (m.surface === "compare" && m.device === "tablet")) fails.push(`${m.file}: no segmented control drawn`);
  // The state word is drawn whole or not at all; the bar's slots never overflow.
  if (f.save && f.save.w > 2 && f.save.sw > f.save.cw + 1) fails.push(`${m.file}: the state word "${f.save.t}" is cut (${f.save.sw} > ${f.save.cw})`);
  for (const sl of f.slots ?? []) if (sl.slot !== "center" && sl.sw > sl.cw + 1) fails.push(`${m.file}: the bar's ${sl.slot} slot overflows (${sl.sw} > ${sl.cw})`);
  if (f.bar440) {
    if (f.bar440.error) fails.push(`${m.file}: 440px panel not measured: ${f.bar440.error}`);
    else {
      for (const sl of f.bar440.slots) if (sl.slot !== "center" && sl.sw > sl.cw + 1) fails.push(`${m.file}: at 440px the bar's ${sl.slot} slot overflows (${sl.sw} > ${sl.cw})`);
      if (f.bar440.outside.length) fails.push(`${m.file}: at 440px bar controls fall outside the bar: ${f.bar440.outside.join(", ")}`);
      if (f.bar440.save && f.bar440.save.w > 2 && f.bar440.save.sw > f.bar440.save.cw + 1) fails.push(`${m.file}: at 440px the state word is cut`);
    }
  }
  if (m.surface === "compare" && !expanded) fails.push(`${m.file}: Compare is not drawn as Compare (${f.surface?.placement})`);
  for (const c of [f.contrast.dlcRev, f.contrast.dlvRev, ...f.contrast.readouts]) if (c?.ratio !== undefined && c.ratio < 4.5) fails.push(`${m.file}: "${c.text}" contrast ${c.ratio}`);
  if (m.device === "tablet" && expanded && f.hasNotes === false && f.surface?.notes === "open" && m.surface !== "deliverable-notes-open") fails.push(`${m.file}: an empty Notes rail open on a tablet`);
  if (m.device === "split" && expanded && f.surface?.notes === "open" && m.surface !== "deliverable-notes-open") fails.push(`${m.file}: Notes open as a sheet in a split view`);
}
writeFileSync(join(out, "checks.json"), J({ pictures: manifest.length, missing: missed.map((m) => `${m.file}: ${m.missing}`), fails }, null, 1));
console.log(`CHECKS: ${fails.length === 0 ? "PASS" : "FAIL"} (${fails.length})`);
for (const f of fails) console.log(`  ${f}`);
process.exit(0);
