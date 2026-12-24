// Pictures of Wave N4 (Finder interop in the desktop app) for looking at by eye (the 4-layer UI gate's layer 3), with
// the DOM checked as they are taken:
//
//   - Files (desktop 1440 by 900): a file row on this computer with Download, Open in default app and Show in Finder; a
//     folder row with Show in Finder only; the reader's More with Download, Show in Finder, Open in default app in that
//     order; a row dragged out (the shell's drag asked for its own path, nothing staged, the file not opened).
//   - An Expanded deliverable on this computer: the grip before its name, More with the three; and one the hub keeps
//     (an attachment's revisions) dragged by its grip while it stages ("Preparing file…").
//   - A thread: the inline deliverable card's grip, and a message's file chips (a kept file, a file on the machine) that
//     drag out (a staged one asks the shell to stage from the hub's own stream address).
//   - A tablet (834 by 1194) and a phone (390 by 844), both a finger and no desktop shell: none of it drawn, 44px
//     targets, nothing wider than the screen.
//
// The desktop's shell is stood in by `window.__pillDesktopFiles` (read only under `__PILL_TEST__`, which `openApp`
// sets), naming the seeded machine as this computer (`localNode`); it records every call and answers as the shell does.
// The machine's volumes are stood in as in files-reveal-shots.mjs (a Mac that shows files).
//
//   CHROME=… node test/wave-n4-finder-interop-shots.mjs <folder> [--webp]
//
// Writes <view>-<device>-<mode>.png and manifest.json (with `checks`). Exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, seedDeliverables, uploadKept } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "wave-n4-finder-interop-shots");
const WEBP = process.argv.includes("--webp");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, shell: true },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, shell: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, shell: false },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const manifest = [];
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "CHECK ok" : "CHECK FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

// A mouse that hovers, said rather than left to headless Chrome (159 has none): the desktop is a mouse's, as the app
// is on a Mac or a Linux desktop; tablet and phone turn on touch emulation below.
const app = await openApp({ width: 1440, height: 900, scale: 1, hover: true });
await app.listen();
try {
  const w = seedDeliverables(app.hub);
  if (!w.node) throw new Error("no machine to read from");
  const dir = join(dirname(w.filePath), "Launch film");
  mkdirSync(join(dir, "Stills"), { recursive: true });
  writeFileSync(join(dir, "Shot list.txt"), "1. Wide, harbour at dawn\n2. Close, hands on the rope\n3. Drone, pull back\n".repeat(20));
  writeFileSync(join(dir, "Budget summary.csv"), "line,amount\ncrew,12000\nkit,4800\n");
  writeFileSync(join(dir, "Stills", "frame-001.txt"), "still");
  const file = join(dir, "Shot list.txt");
  // A deliverable whose source is the file on this computer: Show in Finder and Open in default app in its More.
  let local = null;
  try {
    const reg = cmd(app.hub, "deliverable.register", { ...(w.project ? { project: w.project } : {}), thread: w.thread, name: "Shot list.txt", media_type: "text/plain", source: { kind: "node", node: w.node, path: file } }, w.thread);
    local = J(reg).match(/del_[0-7][0-9A-HJKMNP-TV-Z]{25}/)?.[0] ?? null;
  } catch (e) {
    console.log(`NOTE a deliverable on the machine could not be registered: ${String(e.message).slice(0, 300)}`);
  }
  const att = uploadKept(app.hub, "Call sheet.pdf", "application/pdf", Buffer.from("%PDF-1.4\n% call sheet\n"));
  console.log(`seeded ${J({ node: w.node, dir, deliverable: w.deliverable, local, att, thread: w.thread })}`);
  await sleep(500);

  /** The machine's volumes (a Mac that shows files), and the desktop shell when the device has one. */
  const standIn = (shell) =>
    app.run(`(() => {
      const P = __pill.the();
      if (!P.__realRead) P.__realRead = P.read.bind(P);
      P.read = async (name, args) => {
        if (name === "files.volumes") return { node: args.node, os: "macos", home: "/", volumes: [{ id: "vol:disk", name: "Macintosh HD", path: "/", kind: "internal", status: "ready", index: "off" }], volumes_rev: 1, can_reveal: true };
        if (name === "files.reveal") return { node: args.node, path: args.path };
        return P.__realRead(name, args);
      };
      window.__stageDelay = 40;
      if (${shell}) {
        const calls = [];
        window.__pillDesktopFiles = {
          localNode: ${J(w.node)},
          calls,
          revealPath: (path) => (calls.push(["reveal", path]), Promise.resolve()),
          openDefault: (path) => (calls.push(["open", path]), Promise.resolve()),
          stageDragFile: (req) => {
            calls.push(["stage", { filename: req.filename, stream: typeof req.stream_url === "string" ? req.stream_url.replace(/[0-9a-f]{16,}$/, "<ticket>") : null, b64: typeof req.bytes_b64 === "string" }]);
            return new Promise((r) => setTimeout(() => r({ path: "/tmp/pill-drag-stage-501/" + "a".repeat(32) + "/" + req.filename, filename: req.filename, bytes: 1 }), window.__stageDelay));
          },
          startNativeDrag: (paths) => (calls.push(["drag", paths]), Promise.resolve()),
        };
      } else delete window.__pillDesktopFiles;
      return true;
    })()`);
  const go = (screen, project = null) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`).catch(() => {});
    await sleep(300);
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const ROW = (name) => `[...document.querySelectorAll('.main :is(.fx-t tbody tr, .fx-rows li)')].find((r) => (r.querySelector('.fx-n .one')?.textContent ?? '').trim() === ${J(name)})`;
  const shoot = async (view, device, mode, facts = {}) => {
    const f = `${view}-${device.name}-${mode.name}.${WEBP ? "webp" : "png"}`;
    facts.said = app.said.splice(0).filter((x) => x.level === "error").slice(-5).map((x) => x.text.slice(0, 240));
    facts.hash = await app.run("location.hash");
    if (WEBP) {
      const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 42 });
      writeFileSync(join(out, f), Buffer.from(g.data, "base64"));
    } else await app.shot(join(out, f));
    manifest.push({ file: f, view, device: device.name, mode: mode.name, facts });
    console.log(`SHOT ${f} ${J(facts)}`);
  };
  const center = (expr) => app.run(`(() => { const e = ${expr}; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }; })()`);
  const hover = async (expr) => {
    const r = await center(expr);
    if (r) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
    return !!r;
  };
  /** A mouse press on `expr` moved `dx` px, held (`release: false`) or let go. */
  const drag = async (expr, dx = 14, release = true) => {
    await app.run(`(() => { const e = ${expr}; e?.scrollIntoView({ block: "center" }); return true; })()`);
    await sleep(250);
    const r = await center(expr);
    if (!r) return false;
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(80);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + dx / 2, y: r.y, button: "left", buttons: 1 });
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + dx, y: r.y, button: "left", buttons: 1 });
    await sleep(250);
    if (release) await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x + dx, y: r.y, button: "left", buttons: 0, clickCount: 1 });
    return true;
  };
  const letGo = () => app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", buttons: 0, clickCount: 1 });
  const escape = () => app.run(`document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) ?? true`).catch(() => {});
  const calls = () => app.run("window.__pillDesktopFiles?.calls?.slice() ?? []");
  const moreItems = async () => {
    await app.run(`document.querySelector('section.dlv:not([data-placement=inline]) .dlv-icon-btn[aria-label="More"]')?.click()`);
    await sleep(500);
    return app.run(`[...document.querySelectorAll('.dlv-menu [role=menuitem]')].map((m) => m.textContent.trim())`);
  };
  const overflow = () => app.run(`Math.round(document.scrollingElement.scrollWidth - innerWidth)`);
  /** Nothing of the desktop's: no grip, no Open in default app, nothing that drags out. */
  const noDesktop = () =>
    app.run(`({ grips: document.querySelectorAll('.dlv-drag-handle, .dlc-drag-handle').length, dragOut: document.querySelectorAll('[data-drag-out]').length, open: [...document.querySelectorAll('button[aria-label], [role=menuitem]')].filter((b) => /default app/.test(b.getAttribute('aria-label') ?? b.textContent)).length })`);
  /** Visible tap targets under 44px among `sel`. */
  const small = (sel) => app.run(`[...document.querySelectorAll(${J(sel)})].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }).map((e) => { const b = e.getBoundingClientRect(); return { l: e.getAttribute('aria-label') ?? e.className, w: Math.round(b.width), h: Math.round(b.height) }; }).filter((b) => b.w < 44 || b.h < 44)`);

  // A message in the thread carrying a kept file and a file on the machine, in its words and in its block.
  const text = [
    `Here is the call sheet [Call sheet.pdf](pill-att://${att}) and the [Shot list.txt](pill-file://${w.node}/${encodeURIComponent(file)}).`,
    "",
    "Attached:",
    "- Call sheet.pdf",
    "- Shot list.txt",
    "",
    "```pill-attached",
    J({ v: 1, attachments: [{ id: att, name: "Call sheet.pdf", mime: "application/pdf" }], files: [{ node: w.node, path: file, name: "Shot list.txt" }] }),
    "```",
  ].join("\n");
  await app.run(`Promise.resolve(__pill.the().send("thread.send", { thread: ${J(w.thread)}, text: ${J(text)} }).answer).then(() => true, (e) => String(e))`).catch((e) => console.log(`NOTE thread.send: ${e}`));

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setEmitTouchEventsForMouse", { enabled: device.touch, configuration: device.mobile ? "mobile" : "desktop" }).catch(() => {});
    for (const mode of MODES) {
      const tag = `${device.name}/${mode.name}`;
      try {
        await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
        await reload();
        await standIn(device.shell);
        const media = await app.run(`({ anyHover: matchMedia('(any-hover: hover)').matches, coarse: matchMedia('(pointer: coarse)').matches })`);
        check(`${tag}: the pointer is the device's (a hovering mouse on the desktop, a finger otherwise)`, device.touch ? !!media.coarse : media.anyHover && !media.coarse, J(media));

        // ------------------------------------------------ Files: rows on this computer
        await go({ kind: "files", node: w.node, path: dir });
        const listed = await wait(`!!${ROW("Shot list.txt")}`);
        await sleep(3500);
        if (device.shell) {
          await hover(`${ROW("Shot list.txt")}?.querySelector('.fx-n')`);
          await sleep(250);
          const acts = await app.run(`(() => { const lab = (r) => [...(r?.querySelectorAll('.fx-ras button') ?? [])].map((b) => b.getAttribute('aria-label')); return { file: lab(${ROW("Shot list.txt")}), folder: lab(${ROW("Stills")}) }; })()`);
          check(`${tag}: a file row on this computer has Download, Open in default app, Show in Finder`, listed && J(acts.file) === J(["Download Shot list.txt", "Open Shot list.txt in default app", "Show Shot list.txt in Finder"]), J(acts));
          check(`${tag}: a folder row has Show in Finder only`, J(acts.folder) === J(["Show Stills in Finder"]), J(acts));
          const geo = await app.run(`(() => { const r = ${ROW("Shot list.txt")}; const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; }; const bs = [...r.querySelectorAll('.fx-ras button')].map(box); const name = box(r.querySelector('.fx-n')); const over = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5; return { overlap: bs.some((a, i) => bs.some((b, j) => i !== j && over(a, b))) || bs.some((b) => over(b, name)), nameW: Math.round(name.r - name.l) }; })()`);
          check(`${tag}: the row's three actions and its name never overlap`, !geo.overlap && geo.nameW >= 120, J(geo));
          await shoot("files-rows", device, mode, { acts, geo });
          const hash = await app.run("location.hash");
          await app.run(`${ROW("Shot list.txt")}?.querySelector('.fx-ras button[aria-label$="in default app"]')?.click()`);
          await sleep(300);
          const opened = (await calls()).filter((c) => c[0] === "open");
          check(`${tag}: Open in default app asks the shell for the row's own path, the file not opened here`, J(opened.at(-1)) === J(["open", file]) && (await app.run("location.hash")) === hash, J(opened));
          // A row dragged out: the shell's drag of the path itself, nothing staged, and the click after it swallowed.
          await drag(`${ROW("Budget summary.csv")}?.querySelector('.fx-n')`, 16);
          await sleep(300);
          const dragged = await calls();
          check(`${tag}: a row dragged out hands its own path to the shell's drag, nothing staged`, J(dragged.filter((c) => c[0] === "drag").at(-1)) === J(["drag", [join(dir, "Budget summary.csv")]]) && !dragged.some((c) => c[0] === "stage"), J(dragged));
          check(`${tag}: a drag never opens the file`, (await app.run("location.hash")) === hash, await app.run("location.hash"));

          // ------------------------------------------------ the Files reader: More with Download, Show in Finder, Open in default app
          await go({ kind: "files", node: w.node, path: file });
          await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dlv-bar")`);
          await sleep(1200);
          const more = await moreItems();
          const dl = more.indexOf("Download");
          check(`${tag}: the reader's More: Download, Show in Finder, Open in default app`, dl >= 0 && more[dl + 1] === "Show in Finder" && more[dl + 2] === "Open in default app", J(more));
          const grip = await center(`document.querySelector('section.dlv:not([data-placement=inline]) .dlv-drag-handle')`);
          check(`${tag}: the reader's bar has its grip, drawn (never 0×0)`, !!grip && grip.w >= 16 && grip.h >= 20, J(grip));
          await shoot("files-reader-more", device, mode, { more, grip });
          await escape();
          await sleep(300);
        } else {
          const none = await noDesktop();
          check(`${tag}: no desktop control in Files`, none.grips === 0 && none.dragOut === 0 && none.open === 0, J(none));
          if (device.mobile) {
            await app.run(`${ROW("Shot list.txt")}?.querySelector('.fx-rm')?.click()`);
            await sleep(500);
            const items = await app.run(`[...document.querySelectorAll('[role=menuitem]')].map((m) => m.textContent.trim())`);
            check(`${tag}: the phone's row More holds no Open in default app`, !items.includes("Open in default app") && items.includes("Download"), J(items));
            await escape();
            await sleep(300);
          }
          const tiny = await small(device.mobile ? ".main .fx-rm" : ".main .fx-ras button");
          check(`${tag}: Files' row actions are 44px under a finger`, tiny.length === 0, J(tiny));
          check(`${tag}: Files is no wider than the screen`, (await overflow()) <= 0, String(await overflow()));
          await shoot("files-folder", device, mode, { tiny });
        }

        // ------------------------------------------------ an Expanded deliverable on this computer
        if (local) {
          await go({ kind: "deliverable", id: local }, w.project);
          await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dlv-bar")`);
          await sleep(1500);
          if (device.shell) {
            const more = await moreItems();
            const dl = more.indexOf("Download");
            check(`${tag}: a deliverable on this computer: Download, Show in Finder, Open in default app`, dl >= 0 && more[dl + 1] === "Show in Finder" && more[dl + 2] === "Open in default app", J(more));
            const bar = await app.run(`(() => { const s = document.querySelector('section.dlv:not([data-placement=inline])'); const g = s?.querySelector('.dlv-drag-handle'); const t = s?.querySelector('.dlv-title'); if (!g || !t) return null; const a = g.getBoundingClientRect(), b = t.getBoundingClientRect(); return { before: a.right <= b.left + 0.5, gap: Math.round(b.left - a.right), h: Math.round(a.height), hidden: g.getAttribute('aria-hidden'), tab: g.tabIndex }; })()`);
            check(`${tag}: the grip sits before the name, drawn, no keyboard stop`, bar && bar.before && bar.gap >= 0 && bar.gap <= 16 && bar.h >= 20 && bar.hidden === "true" && bar.tab < 0, J(bar));
            await shoot("deliverable-more", device, mode, { more, bar });
            await escape();
            await sleep(300);
          } else {
            const none = await noDesktop();
            check(`${tag}: no grip and no Open in default app on an Expanded deliverable`, none.grips === 0 && none.open === 0, J(none));
            check(`${tag}: the Expanded deliverable is no wider than the screen`, (await overflow()) <= 0, String(await overflow()));
            await shoot("deliverable", device, mode, { none });
          }
        }

        // ------------------------------------------------ a deliverable the hub keeps, dragged: staged first, "Preparing file…"
        if (device.shell) {
          await go({ kind: "deliverable", id: w.deliverable }, w.project);
          await wait(`!!document.querySelector("section.dlv:not([data-placement=inline]) .dlv-drag-handle")`);
          await sleep(1500);
          await app.run("(window.__stageDelay = 600000, true)");
          const before = (await calls()).length;
          await drag(`document.querySelector('section.dlv:not([data-placement=inline]) .dlv-drag-handle')`, 18, false);
          await sleep(300);
          const state = await app.run(`(() => { const g = document.querySelector('section.dlv:not([data-placement=inline]) .dlv-drag-handle'); return { staging: g?.getAttribute('data-staging') ?? null, title: g?.getAttribute('title') ?? null }; })()`);
          const staged = (await calls()).slice(before);
          check(`${tag}: a kept deliverable stages from the hub's own stream address while the drag waits`, state.staging === "true" && state.title === "Preparing file…" && staged.some((c) => c[0] === "stage" && (c[1].stream ?? "").startsWith("http://127.0.0.1:")), J({ state, staged }));
          await shoot("deliverable-staging", device, mode, { state, staged });
          await letGo();
          await sleep(300);
          const after = await app.run(`document.querySelector('section.dlv:not([data-placement=inline]) .dlv-drag-handle')?.getAttribute('data-staging') ?? null`);
          check(`${tag}: let go before it was ready: no longer preparing, no drag`, after === null && !(await calls()).slice(before).some((c) => c[0] === "drag"), String(after));
          await app.run("(window.__stageDelay = 40, true)");
        }

        // ------------------------------------------------ the thread: the card's grip and the message's file chips
        await go({ kind: "thread", id: w.thread }, w.project);
        await wait(`!!document.querySelector('.msgs')`);
        await sleep(1500);
        await app.run(`(() => { const c = document.querySelector('.dlc'); c?.scrollIntoView({ block: 'center' }); return true; })()`);
        await sleep(800);
        const chips = await app.run(`({ sent: [...document.querySelectorAll('.ach.chf .acb')].map((b) => ({ t: b.textContent.trim(), d: b.hasAttribute('data-drag-out') })), inline: [...document.querySelectorAll('.ech.file')].map((b) => ({ t: b.textContent.trim(), d: b.hasAttribute('data-drag-out') })) })`);
        if (device.shell) {
          const head = await app.run(`(() => { const h = document.querySelector('.dlc:not([data-release]) .dlc-head'); const g = h?.querySelector('.dlc-drag-handle'); const n = h?.querySelector('.dlc-name'); if (!g || !n) return null; const a = g.getBoundingClientRect(), b = n.getBoundingClientRect(), hb = h.getBoundingClientRect(); return { before: a.right <= b.left + 0.5, inside: a.left >= hb.left - 0.5, h: Math.round(a.height) }; })()`);
          check(`${tag}: the card's head has its grip before the name, drawn, inside the card`, head && head.before && head.inside && head.h >= 16, J(head));
          check(`${tag}: the message's file chips drag out`, chips.sent.length + chips.inline.length > 0 && [...chips.sent, ...chips.inline].every((c) => c.d), J(chips));
          await shoot("thread-card-chips", device, mode, { head, chips });
          // A kept file's chip dragged: staged from the hub's stream address, then the shell's drag of the staged path.
          const before = (await calls()).length;
          const chip = `[...document.querySelectorAll('.ach.chf .acb, .ech.file')].find((b) => b.textContent.includes('Call sheet.pdf'))`;
          if (await drag(chip, 16)) {
            await sleep(600);
            const got = (await calls()).slice(before);
            check(`${tag}: a kept file's chip stages from the hub, then drags the staged file`, got.some((c) => c[0] === "stage" && c[1].filename === "Call sheet.pdf") && got.some((c) => c[0] === "drag" && /\/Call sheet\.pdf$/.test(c[1][0])), J(got));
            check(`${tag}: the chip's drag never opened it`, !(await app.run(`!!document.querySelector('section.dlv:not([data-placement=inline])[aria-label="Call sheet.pdf"]')`)), "");
          } else console.log(`NOTE ${tag}: no kept file chip to drag: ${J(chips)}`);
        } else {
          const none = await noDesktop();
          check(`${tag}: no grip and nothing that drags out in the thread`, none.grips === 0 && none.dragOut === 0, J(none));
          const tiny = await small(".dlc-act");
          check(`${tag}: the card's Open is 44px under a finger`, tiny.length === 0, J(tiny));
          check(`${tag}: the thread is no wider than the screen`, (await overflow()) <= 0, String(await overflow()));
          await shoot("thread", device, mode, { chips, none });
        }
      } catch (e) {
        check(`${tag}: the pass ran to its end`, false, String(e?.message ?? e).slice(0, 300));
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J({ manifest, checks }, null, 1));
  await app.close();
}
const failed = checks.filter((c) => !c.ok);
console.log(`${manifest.length} pictures in ${out}; ${checks.length} checks, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
