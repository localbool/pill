#!/usr/bin/env node
// A file's navigation on the running app (wiki ux/deliverable-navigation, section 8): every host at Desktop 1440x900 (a
// mouse), Tablet 834x1194 and Phone 390x844 (a finger), Dark and Light; then a phone on its side, a phone mid-edit, a signed
// file and right to left, an iPad on its side, and the smallest phone at its fullest, once each. At 2x (browser.mjs). A real hub, the built app, made-up files (deliverable-navigation-world.mjs). Each bar is
// measured as it is taken: the figures go to manifest.json beside the pictures, and so does whatever could not be taken.
//
//   CHROME=… node test/deliverable-navigation-shots.mjs --out <dir> [--frames desk,tablet,phone] [--modes ink,paper] [--only ask,files]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { rows } from "./deliverables-seed.mjs";
import { BAR, DLV, LARGEST, MEASURE, PLACES, openWorld, sleep } from "./deliverable-navigation-world.mjs";
import { REFUSE_SAVES } from "./deliverables-short-wide-probe.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = resolve(flag("out", "/tmp/deliverable-navigation"));
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true, mobile: true },
].filter((f) => flag("frames", "desk,tablet,phone").split(",").includes(f.name));
const MODES = flag("modes", "ink,paper").split(",");
const ONLY = flag("only", "").split(",").filter(Boolean);
const J = JSON.stringify;
mkdirSync(OUT, { recursive: true });
const manifest = { shots: [], failures: [] };

for (const finger of [false, true]) {
  const frames = FRAMES.filter((f) => f.finger === finger);
  if (!frames.length) continue;
  const s = await openWorld({ width: frames[0].width, height: frames[0].height, finger, signed: true });
  const { app, w, n, go, press, size, shows, el, revise } = s;
  const name = (k) => w.files[k].name;
  const NEXT = `${BAR} [data-step="1"]`;
  const load = async (mode) => {
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
    await app.until(`typeof __pill !== "undefined" && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector(".col, .main")`, 30_000);
    await sleep(900);
  };
  const beside = async (k) => {
    await go({ kind: "thread", id: w.thread });
    const card = `.dlc[data-deliverable=${J(w.files[k].deliverable)}]`;
    await app.until(`!!document.querySelector(${J(card)})`, 30_000);
    await sleep(900);
    await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c).click(); return true; })()`);
  };
  const pinned = async (screen, first, then) => {
    await go(screen);
    await app.until(`!!document.querySelector(".akp-slot:not([data-away]) .dlv-expand")`, 60_000);
    await sleep(600);
    await app.run(`(document.querySelector(".akp-slot:not([data-away]) .dlv-expand").click(), true)`);
    await shows(name(first));
    await press(NEXT);
    await shows(name(then));
  };
  /** Each host as a member comes to it. */
  const HOSTS = {
    "ask-expanded": () => pinned({ kind: "needs", ask: n.ask }, "md", "xlsx"),
    "notice-expanded": () => pinned({ kind: "needs", notice: n.notice }, "docx", "md"),
    "files-panel": async (f) => {
      await go({ kind: "files", node: n.node, path: n.dir }, null);
      const row = `document.querySelector(${J(`.main.fx [data-path$="/${LARGEST[1]}"] .fx-n`)})`;
      await app.until(`!!${row}`, 30_000);
      await app.run(`(${row}.click(), true)`);
      await shows(LARGEST[1], f.mobile ? "mobile" : "panel");
    },
    "files-expanded": async (f) => {
      if (f.mobile) return "a phone's file is its Full screen already (files-panel)";
      await press(`${BAR} .dlv-expand`);
      await shows(LARGEST[1], "fullpage");
    },
    "thread-panel": async (f) => {
      await beside("docx");
      await shows(name("docx"));
      if (f.name === "tablet") return "an iPad upright has no room beside a thread: it opens Expanded (thread-expanded)";
    },
    "thread-expanded": async (f) => {
      if (f.mobile) return "a phone's file is its Full screen already (thread-panel)";
      if (f.name === "desk") await press(`${BAR} .dlv-expand`);
      await shows(name("docx"), "fullpage");
    },
    "index-page": async () => {
      await go({ kind: "deliverables" });
      await app.until(`document.querySelectorAll(".dlx :is(.dlx-cb, .dlx-r)").length > 3`, 30_000);
      await sleep(600);
      await app.run(`([...document.querySelectorAll(".dlx :is(.dlx-cb, .dlx-r)")].find((e) => e.textContent.includes(${J(name("pdf"))})).click(), true)`);
      await shows(name("pdf"));
    },
    compare: async () => {
      await go({ kind: "deliverable", id: w.files.docx.deliverable, view: "compare" });
      await app.until(`!!document.querySelector("section.dlv[data-placement=compare] .dlv-stepper")`, 60_000);
      await shows(name("docx"), "compare");
    },
    "overlay-gallery": async () => {
      await go({ kind: "needs", ask: n.gallery });
      const thumb = `document.querySelector(".main.akv .rbk-grid li button")`;
      await app.until(`!!${thumb}`, 30_000);
      await sleep(600);
      await app.run(`(${thumb}.click(), true)`);
      await app.until(`!!document.querySelector(".dlo .dla-img")`, 20_000);
      await app.run(`(document.querySelector('.dlo [data-step="1"]').click(), true)`);
      await app.until(`document.querySelector(".dlo .dlv-title")?.textContent.startsWith("Second take") && !!document.querySelector(".dlo .dla-img")`, 20_000);
    },
    "pinned-view": async (f) => {
      const slug = rows(app.hub, "sidebar_page").find((r) => r.deliverable === w.files.md.deliverable).slug;
      await go({ kind: "needs" });
      await sleep(300);
      await go({ kind: "view", slug });
      await shows(name("md"));
      if (f.mobile) return;
      const fold = (type) => app.send("Input.dispatchKeyEvent", { type, key: "\\", code: "Backslash", windowsVirtualKeyCode: 220, modifiers: 2 });
      if (!(await app.run(`!!${el(`${BAR} .dlv-close`)}`))) await fold("rawKeyDown"), await fold("keyUp");
      await app.until(`!!${el(`${BAR} .dlv-close`)}`, 5_000);
      return () => Promise.all([fold("rawKeyDown"), fold("keyUp")]);
    },
    failed: async () => {
      await go({ kind: "thread", id: n.awayThread });
      await sleep(500);
      await go({ kind: "deliverable", id: n.far });
      await app.until(`!!document.querySelector(".dlv-page [data-reader-trouble]")`, 60_000);
    },
  };
  const take = async (host, f, mode, note) => {
    // The pointer off the bar: no tip over it.
    if (f.width) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: f.width / 2, y: f.height - 160, button: "none", buttons: 0 });
    await sleep(900);
    // The window's own corner notices are no part of a file's bar.
    await app.until(`!document.querySelector(".u-toasts .u-toast-item")`, 12_000).catch(() => {});
    const file = `${host}-${f.name}-${mode === "ink" ? "dark" : "light"}.png`;
    await app.shot(join(OUT, file));
    manifest.shots.push({ file, ...(note ? { note } : {}), bar: await app.run(MEASURE), places: await app.run(PLACES) });
    console.log(`shot ${file}`);
  };
  try {
    for (const f of frames) {
      for (const mode of MODES) {
        await size(f.width, f.height, !!f.mobile);
        await load(mode);
        for (const [host, open] of Object.entries(HOSTS)) {
          if (ONLY.length && !ONLY.some((o) => host.startsWith(o))) continue;
          try {
            const said = await open(f);
            if (typeof said === "string") {
              if (mode === MODES[0]) console.log(`${host} ${f.name}: ${said}`);
              continue;
            }
            await take(host, f, mode);
            if (typeof said === "function") await said();
          } catch (e) {
            manifest.failures.push(`${host} ${f.name} ${mode}: ${String(e.message).slice(0, 300)}`);
            await app.shot(join(OUT, `failed-${host}-${f.name}-${mode}.png`)).catch(() => {});
          }
        }
      }
    }
    const phone = frames.find((f) => f.mobile);
    if (phone && !ONLY.length) {
      const once = async (host, frame, act, mode = "ink") => {
        try {
          await act();
          await take(host, frame, mode);
        } catch (e) {
          manifest.failures.push(`${host}: ${String(e.message).slice(0, 300)}`);
          await app.shot(join(OUT, `failed-${host}.png`)).catch(() => {});
        }
      };
      await load("ink");
      const page = async (id, title) => {
        await go({ kind: "deliverables" });
        await sleep(400);
        await go({ kind: "deliverable", id });
        await shows(title);
      };
      await once("signed", phone, async () => {
        await size(390, 844, true);
        await page(n.signed[0], "Northfield order form.pdf");
        await app.until(`!!document.querySelector(${J(`${DLV} .dlv-sig-btn`)})`, 20_000);
      });
      await once("rtl", phone, async () => {
        await page(w.files.docx.deliverable, name("docx"));
        await app.run(`(document.documentElement.dir = "rtl", true)`);
      });
      await app.run(`(document.documentElement.removeAttribute("dir"), true)`);
      await once("side", { name: "phone-667x375" }, async () => {
        await size(667, 375, true);
        await page(w.files.docx.deliverable, name("docx"));
      });
      // An iPad on its side: the thread and its file beside it.
      const ipad = { name: "ipad-1194x834", width: 1194, height: 834 };
      await once("thread-panel", ipad, async () => {
        await size(ipad.width, ipad.height);
        await load("paper");
        await beside("docx");
        await shows(name("docx"));
        if (!(await app.run(`${el(DLV)}.dataset.placement === "panel"`))) await press(`${BAR} .dlv-beside`);
        await shows(name("docx"), "panel");
      }, "paper");
      // The smallest phone: two proposals in the revision's place.
      const small = { name: "phone-360", width: 360, height: 780 };
      await size(small.width, small.height, true);
      await load("ink");
      await once("proposals", small, async () => {
        for (const words of ["%one\n", "%two\n"]) revise(w.files.pdf.deliverable, name("pdf"), "application/pdf", Buffer.concat([w.pdf, Buffer.from(words)]), { propose: true });
        await page(w.files.pdf.deliverable, name("pdf"));
        await app.until(`(${PLACES})?.chip === "2 proposals"`, 20_000);
      });
      await size(390, 844, true);
      await load("ink");
      // An edit made by a finger and a keyboard: the editor's own Undo and Redo come into the bar.
      await once("mid-edit", phone, async () => {
        await size(390, 844, true);
        await page(w.files.xlsx.deliverable, name("xlsx"));
        const CELL = `${DLV} .dlv-grid td[data-cell="1:1"]`, INPUT = `${DLV} .dlv-formula input[aria-label="Cell contents"]`;
        await app.until(`!!document.querySelector(${J(CELL)})`, 60_000);
        await press(CELL);
        await app.until(`((i) => !!i && !i.disabled)(document.querySelector(${J(INPUT)}))`, 20_000);
        await app.run(`(document.querySelector(${J(INPUT)}).focus(), document.querySelector(${J(INPUT)}).select(), true)`);
        await app.send("Input.insertText", { text: "4200" });
        await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        await app.until(`document.querySelectorAll(${J(`${DLV} .dlv-nav-tools .dlv-tool-group button`)}).length === 2`, 15_000);
      });
      // The smallest phone again: a save that failed, beside a workbook's Undo and Redo in the bar, and in a table, whose
      // own stand at its foot.
      await size(small.width, small.height, true);
      for (const k of ["csv", "xlsx"]) {
        await load("ink");
        await app.run(REFUSE_SAVES);
        await once(`save-failed-${k}`, small, async () => {
          await page(w.files[k].deliverable, name(k));
          const [CELL, INPUT] = k === "csv" ? [`${DLV} .dla-grid-row:nth-child(2) [aria-colindex="3"]`, `${DLV} textarea.dla-grid-in`] : [`${DLV} .dlv-grid td[data-cell="1:1"]`, `${DLV} .dlv-formula input[aria-label="Cell contents"]`];
          await app.until(`!!document.querySelector(${J(CELL)})`, 60_000);
          for (let i = 0; i < 3 && !(await app.run(`((i) => !!i && !i.disabled)(document.querySelector(${J(INPUT)}))`)); i++) await press(CELL), await sleep(500);
          await app.run(`(document.querySelector(${J(INPUT)}).focus(), document.querySelector(${J(INPUT)}).select(), true)`);
          await app.send("Input.insertText", { text: k === "csv" ? "Gulf North" : "4300" });
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
          await app.until(`!!document.querySelector(${J(`${BAR} .dlv-save.is-error`)})`, 45_000);
          await app.run(`(document.activeElement?.blur?.(), true)`);
          const history = await app.run(`document.querySelectorAll(${J(`${BAR} .dlv-nav-tools .dlv-tool-group button`)}).length`);
          if (history !== (k === "csv" ? 0 : 2)) manifest.failures.push(`save-failed-${k}: ${history} of Undo and Redo in the bar`);
        });
      }
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 1));
console.log(`shots ${manifest.shots.length}, failures ${manifest.failures.length}\n${manifest.failures.join("\n")}`);
