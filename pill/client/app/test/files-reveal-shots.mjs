// Pictures of Files Wave 3b for looking at by eye (the 4-layer UI gate's layer 3): a folder's rows with their own
// Download and Show in Finder (a mouse hovering one on the desktop; always in view under a finger; the phone's More),
// the folder's Show in Finder in the path bar, the reader's More with Download and Show in Finder side by side, and a
// headless server's folder where Show in… is never offered. On a desktop (1440 by 900), a narrow split (1024 by 800,
// a file open beside a ~300px list: Name keeps its room), a tablet (834 by 1194, a finger) and a phone (390 by 844, a
// finger), in Dark and in Light. A row's Download is checked to start a save of that file (direct or relay).
//
// The demo's stand-in node answers no `files.volumes` and says no `files_reveal`, so the page's own hub read is stood
// in for those two (`__pill.the().read`): a Mac that shows files (or, for the headless pass, a Linux box that does
// not), and a reveal that answers as a node does. Every other read goes to the demo hub. Each press is checked: a
// row's Download and Show in… never open the file, and Show in… asks for the row's own path.
//
//   CHROME=… node test/files-reveal-shots.mjs <folder> [--webp]
//
// Writes <view>-<device>-<mode>.png (.webp with --webp) and manifest.json (with `checks`). Exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "files-reveal-shots");
// `--webp`: small lossy pictures, for a sandbox whose files only come back as printed words.
const WEBP = process.argv.includes("--webp");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  // A 1024px window with a file open: the list beside the reader is about 300px (Review 1 P2-2).
  { name: "narrow", width: 1024, height: 800, touch: false, mobile: false, split: true },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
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

const app = await openApp({ width: 1440, height: 900, scale: 1 });
await app.listen();
try {
  const w = seedDeliverables(app.hub);
  if (!w.node) throw new Error("no machine to read from");
  // A folder of the member's: files, a folder and a dotfile, beside the seeded workbook.
  const dir = join(dirname(w.filePath), "Launch film");
  mkdirSync(join(dir, "Stills"), { recursive: true });
  writeFileSync(join(dir, "Shot list.txt"), "1. Wide, harbour at dawn\n2. Close, hands on the rope\n3. Drone, pull back\n".repeat(20));
  writeFileSync(join(dir, "Budget summary.csv"), "line,amount\ncrew,12000\nkit,4800\n");
  writeFileSync(join(dir, "Treatment, final cut notes for the edit.md"), "# Treatment\n\nThe film opens on the harbour.\n");
  writeFileSync(join(dir, ".DS_Store"), "x");
  writeFileSync(join(dir, "Stills", "frame-001.txt"), "still");
  const file = join(dir, "Shot list.txt");
  console.log(`seeded ${J({ node: w.node, dir })}`);
  await sleep(500);

  /** The hub's read stood in for `files.volumes` and `files.reveal`: a Mac that shows files, or a box that does not. */
  const standIn = (os, can) =>
    app.run(`(() => {
      const P = __pill.the();
      if (!P.__realRead) P.__realRead = P.read.bind(P);
      window.__revealed = [];
      // Every save the page starts (Files saves by an anchor with \`download\`: the hub's address, or a Blob read over
      // the line): recorded, then let go as it would be.
      window.__saves = [];
      if (!HTMLAnchorElement.prototype.__realClick) {
        HTMLAnchorElement.prototype.__realClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (this.hasAttribute("download")) window.__saves.push({ name: this.download, via: this.href.startsWith("blob:") ? "relay" : "direct" });
          return HTMLAnchorElement.prototype.__realClick.call(this);
        };
      }
      P.read = async (name, args) => {
        if (name === "files.volumes") return { node: args.node, os: ${J(os)}, home: "/", volumes: [{ id: "vol:disk", name: ${J(os === "macos" ? "Macintosh HD" : "Disk")}, path: "/", kind: "internal", status: "ready", index: "off" }], volumes_rev: 1, can_reveal: ${J(can)} };
        if (name === "files.reveal") { window.__revealed.push(args); return { node: args.node, path: args.path }; }
        return P.__realRead(name, args);
      };
      return true;
    })()`);
  const go = (screen) => app.run(`__pill.go({ project: null, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  // Away from Files first: a reload that lands on Files asks the demo hub for the volumes before the stand-in is in,
  // and the Home-only fallback it gets is never asked again on a timer.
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
  const hover = async (expr) => {
    const r = await app.run(`(() => { const e = ${expr}; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (r) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
    return !!r;
  };
  const escape = () => app.run(`document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) ?? true`).catch(() => {});

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setEmitTouchEventsForMouse", { enabled: device.touch, configuration: device.mobile ? "mobile" : "desktop" }).catch(() => {});
    for (const mode of MODES) {
      try {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      await standIn("macos", true);
      const tag = `${device.name}/${mode.name}`;

      // ------------------------------------------------ narrow split: a file open beside a ~300px list (Review 1 P2-2)
      if (device.split) {
        await go({ kind: "files", node: w.node, path: file });
        await wait(`!!document.querySelector(".fx-split.on .fx-read section.dlv")`);
        await wait(`!!${ROW("Shot list.txt")}`);
        await sleep(3500);
        // Away from every row first: the row shown in the reader stays closed with a mouse when not hovered.
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1020, y: 790 });
        await sleep(200);
        const measure = (name) =>
          app.run(`(() => {
            const r = ${ROW("Shot list.txt")}; if (!r) return null;
            const box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width) }; };
            const list = document.querySelector('.fx-split.on > .fx-list');
            const name = box(r.querySelector('.fx-n .one')), btn = box(r.querySelector('.fx-n')), ras = box(r.querySelector('.fx-ras')), row = box(r);
            const cells = [...r.querySelectorAll('td')].filter((c) => getComputedStyle(c).display !== 'none').map(box);
            const over = (a, b) => !!a && !!b && a.w > 0 && b.w > 0 && a.l < b.r - 0.5 && b.l < a.r - 0.5;
            return { list: box(list)?.w, name, btn, ras, row, cells, selected: r.hasAttribute('data-selected'), overlap: over(btn, ras) || cells.some((c) => over(c, ras) || over(c, btn)) || (ras && row && ras.r > row.r + 0.5) };
          })()`);
        const idle = await measure();
        check(`${tag}: beside the reader, the shown row keeps its name (>= 120px), no Size or Modified squeeze`, idle && idle.selected && idle.btn.w >= 120 && idle.ras.w === 0 && !idle.overlap, J(idle));
        await shoot("split", device, mode, { idle });
        await hover(`${ROW("Shot list.txt")}?.querySelector('.fx-n')`);
        await sleep(250);
        const hovered = await measure();
        check(`${tag}: hovered beside the reader, Name keeps >= 120px beside its actions, nothing overlaps`, hovered && hovered.btn.w >= 120 && hovered.ras.w >= 64 && !hovered.overlap, J(hovered));
        await shoot("split-hover", device, mode, { hovered });
        continue;
      }

      // ------------------------------------------------ the folder: rows with their own actions, the folder's Show in Finder
      await go({ kind: "files", node: w.node, path: dir });
      const listed = await wait(`!!${ROW("Shot list.txt")}`);
      await sleep(3500); // a volumes poll has answered: `can_reveal` and the system are known
      const acts = await app.run(`(() => { const r = ${ROW("Shot list.txt")}; const f = ${ROW("Stills")}; const lab = (r) => [...(r?.querySelectorAll('.fx-ras button, .fx-rm') ?? [])].map((b) => b.getAttribute('aria-label')); return { file: lab(r), folder: lab(f), bar: document.querySelector('.main .fx-reveal-b')?.getAttribute('aria-label') ?? null }; })()`);
      if (device.mobile) {
        check(`${tag}: phone rows carry one More each`, listed && acts.file.length === 1 && acts.file[0] === "More for Shot list.txt" && acts.folder[0] === "More for Stills", J(acts));
      } else {
        check(`${tag}: a file row has Download and Show in Finder`, listed && J(acts.file) === J(["Download Shot list.txt", "Show Shot list.txt in Finder"]), J(acts));
        check(`${tag}: a folder row has Show in Finder only`, J(acts.folder) === J(["Show Stills in Finder"]), J(acts));
        check(`${tag}: the path bar shows the folder in Finder`, acts.bar === "Show in Finder", J(acts));
        // Desktop with a mouse: the actions take no width until the row is hovered; under a finger they are in view.
        const width = async () => app.run(`Math.round(${ROW("Shot list.txt")}?.querySelector('.fx-ras')?.getBoundingClientRect().width ?? -1)`);
        if (!device.touch) {
          const before = await width();
          await hover(`${ROW("Shot list.txt")}?.querySelector('.fx-n')`);
          await sleep(200);
          const after = await width();
          check(`${tag}: hidden until hovered, then in view`, before === 0 && after >= 64, `before ${before}, after ${after}`);
        } else check(`${tag}: in view under a finger, 44px targets`, (await width()) >= 88, `width ${await width()}`);
      }
      await shoot("folder", device, mode, { acts });

      // A row's press never opens the file; Show in… asks for the row's own path.
      if (!device.mobile) {
        const hash = await app.run("location.hash");
        await app.run(`${ROW("Shot list.txt")}?.querySelector('.fx-ras button[aria-label^="Show "]')?.click()`);
        await sleep(400);
        const asked = await app.run("window.__revealed.at(-1) ?? null");
        check(`${tag}: a row's Show in Finder asks for its path, file not opened`, asked && asked.path === file && asked.node === w.node && (await app.run("location.hash")) === hash, J({ asked, hash: await app.run("location.hash") }));
        await app.run(`${ROW("Shot list.txt")}?.querySelector('.fx-ras button[aria-label^="Download "]')?.click()`);
        const saved = await wait(`window.__saves.some((s) => s.name === "Shot list.txt")`, 15_000);
        const saves = await app.run("window.__saves");
        check(`${tag}: a row's Download starts a save of that file`, saved, J(saves));
        check(`${tag}: a row's Download never opens the file`, (await app.run("location.hash")) === hash, await app.run("location.hash"));
        await app.run(`document.querySelector('.main .fx-reveal-b')?.click()`);
        await sleep(400);
        const folderAsked = await app.run("window.__revealed.at(-1) ?? null");
        check(`${tag}: the path bar's Show in Finder asks for the folder`, folderAsked?.path === dir, J(folderAsked));
        // The toast said where it was shown.
        const toast = await app.run(`[...document.querySelectorAll('[role=status], .toast, .u-toast')].map((t) => t.textContent.trim()).filter((t) => /Shown in Finder/.test(t))[0] ?? null`);
        check(`${tag}: the toast says it was shown`, !!toast, String(toast));
        await shoot("folder-revealed", device, mode, { toast });
      } else {
        // The phone's More for a file: Download and Show in Finder.
        await app.run(`${ROW("Shot list.txt")}?.querySelector('.fx-rm')?.click()`);
        await sleep(500);
        const items = await app.run(`[...document.querySelectorAll('[role=menuitem]')].map((m) => m.textContent.trim())`);
        check(`${tag}: the phone's row More holds Download and Show in Finder`, J(items) === J(["Download", "Show in Finder"]), J(items));
        await shoot("row-more", device, mode, { items });
        await escape();
        await sleep(300);
        // Sort and more holds the folder's Show in Finder.
        await app.run(`document.querySelector('.main .u-bar-tools button[aria-label="Sort and more"]')?.click()`);
        await sleep(500);
        const sortItems = await app.run(`[...document.querySelectorAll('[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]')].map((m) => m.textContent.trim())`);
        check(`${tag}: Sort and more holds the folder's Show in Finder`, sortItems.includes("Show in Finder"), J(sortItems));
        await escape();
        await sleep(300);
      }

      // ------------------------------------------------ the reader: More with Download and Show in Finder side by side
      await go({ kind: "files", node: w.node, path: file });
      const opened = await wait(`!!document.querySelector("section.dlv:not([data-placement=inline])")`);
      await sleep(900);
      await app.run(`document.querySelector('section.dlv:not([data-placement=inline]) .dlv-icon-btn[aria-label="More"]')?.click()`);
      await sleep(500);
      const more = await app.run(`[...document.querySelectorAll('.dlv-menu [role=menuitem]')].map((m) => m.textContent.trim())`);
      const dl = more.indexOf("Download");
      check(`${tag}: the reader's More has Show in Finder right after Download`, opened && dl >= 0 && more[dl + 1] === "Show in Finder", J(more));
      await shoot("reader-more", device, mode, { more });
      await escape();
      await sleep(300);

      // ------------------------------------------------ a thread's Side Panel: a file on its machine, More with Show in…
      // A link a reply made to a path the thread's folder cannot make whole opens beside the thread (Thread.tsx
      // `openFile`), read on the thread's machine with the thread sent along. One such link is put in the thread's
      // messages and pressed. A seeded thread with a folder sends it to Files instead: said, not failed.
      if (w.thread) {
        await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
        const msgs = await wait(`!!document.querySelector('.msgs')`);
        await sleep(800);
        const before = await app.run("location.hash");
        await app.run(`(() => { const a = document.createElement('a'); a.href = '#pill-file:' + encodeURIComponent('Launch film/Shot list.txt'); a.textContent = 'Shot list.txt'; a.id = 'fx-shot-link'; (document.querySelector('.msgs .msg') ?? document.querySelector('.msgs')).appendChild(a); a.click(); return true; })()`);
        const beside = msgs && (await wait(`!!document.querySelector('section.dlv[data-context="thread"]:not([data-placement=inline])')`, 10_000));
        await sleep(900);
        // Why it cannot be pictured, when it cannot: the thread's machine and folder, and what the panel says instead.
        const why = await app.run(`(() => { let row = null; try { row = __pill.the().row('thread', ${J(w.thread)}); } catch {} const st = [...document.querySelectorAll('.dlv-state, [role=alert]')].map((e) => e.textContent.trim().slice(0, 160)); return { node: row?.node ?? null, folder: row?.folder ?? null, panel: st }; })()`);
        if (beside) {
          await app.run(`document.querySelector('section.dlv[data-context="thread"] .dlv-icon-btn[aria-label="More"]')?.click()`);
          await sleep(500);
          const tmore = await app.run(`[...document.querySelectorAll('.dlv-menu [role=menuitem]')].map((m) => m.textContent.trim())`);
          const node = await app.run(`(() => { try { return __pill.the().row('thread', ${J(w.thread)})?.node ?? null; } catch { return null; } })()`);
          const td = tmore.indexOf("Download");
          if (node) check(`${tag}: the thread's Side Panel has Show in Finder right after Download`, td >= 0 && tmore[td + 1] === "Show in Finder", J({ tmore, node }));
          else console.log(`NOTE ${tag}: the seeded thread names no machine, so its Side Panel offers no Show in…: ${J(tmore)}`);
          await shoot("thread-panel", device, mode, { tmore, node });
          await escape();
          await sleep(300);
        } else console.log(`NOTE ${tag}: no Side Panel surface to picture (hash ${await app.run("location.hash")}, was ${before}): ${J(why)}`);
      }

      // ------------------------------------------------ a headless server: Show in… never offered (desktop only)
      if (device.name === "desktop") {
        await reload();
        await standIn("linux", false);
        await go({ kind: "files", node: w.node, path: dir });
        await wait(`!!${ROW("Shot list.txt")}`);
        await sleep(3500);
        await hover(`${ROW("Shot list.txt")}?.querySelector('.fx-n')`);
        await sleep(200);
        const box = await app.run(`(() => { const lab = (r) => [...(r?.querySelectorAll('.fx-ras button') ?? [])].map((b) => b.getAttribute('aria-label')); return { file: lab(${ROW("Shot list.txt")}), folder: lab(${ROW("Stills")}), bar: !!document.querySelector('.main .fx-reveal-b') }; })()`);
        check(`${tag}: a headless server offers Download only, never Show in…`, J(box.file) === J(["Download Shot list.txt"]) && box.folder.length === 0 && !box.bar, J(box));
        await shoot("headless-folder", device, mode, { box });
        await go({ kind: "files", node: w.node, path: file });
        await wait(`!!document.querySelector("section.dlv:not([data-placement=inline])")`);
        await sleep(900);
        await app.run(`document.querySelector('section.dlv:not([data-placement=inline]) .dlv-icon-btn[aria-label="More"]')?.click()`);
        await sleep(500);
        const boxMore = await app.run(`[...document.querySelectorAll('.dlv-menu [role=menuitem]')].map((m) => m.textContent.trim())`);
        check(`${tag}: a headless server's reader has Download, no Show in…`, boxMore.includes("Download") && !boxMore.some((m) => m.startsWith("Show in")), J(boxMore));
        await escape();
      }
      } catch (e) {
        check(`${device.name}/${mode.name}: the pass ran to its end`, false, String(e?.message ?? e).slice(0, 300));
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
