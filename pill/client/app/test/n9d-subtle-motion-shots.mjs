// Wave N9d (waves/active #49297), the small motion pictured in the real app (a demo hub, Chrome) for the UI quality
// gate's Layer 3 pack: Desktop 1440x900 (a mouse), Tablet 834x1194 and Phone 390x844 (a finger), each Dark and Light.
// Every scene is a strip (`strips/…png`): the same place frozen at moments of one motion, left to right, every part of it
// at that same moment, exactly as the member sees it then (n9d-motion-lib.mjs `HOLD`); then the whole screen at rest (`…-settled.png`). What moves, on what, for how
// long and by which properties goes to notes.txt, FAIL lines first; the script exits 1 on a FAIL or a scene missed.
//
//   CHROME=… node test/n9d-subtle-motion-shots.mjs <folder> [desktop|tablet|phone] [scene]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { HOLD } from "./n9d-motion-lib.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/n9d-subtle-motion");
const onlyDevice = process.argv[3] && process.argv[3] !== "all" ? process.argv[3] : null;
const onlyScene = process.argv[4] ?? null;
mkdirSync(join(out, "strips"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const checks = [];
const notes = [];
const missed = [];

const LEFT = `(() => ({ marks: document.querySelectorAll('[data-u-glide], [data-u-leave]').length, running: document.getAnimations().filter((a) => a.id === 'n9d' && a.playState !== 'finished').length }))()`;

for (const [device, width, height, finger] of [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
]) {
  if (onlyDevice && onlyDevice !== device) continue;
  const app = await openApp({ width, height, hover: !finger, realistic: true });
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${what}${ok ? "" : ` (got ${J(got)})`}`);
  try {
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const m = (n, v) => ({ name: n, value: v });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: HOLD });
    const project = made(cmd(app.hub, "project.create", { name: "Launch desk" }));
    const thread = made(cmd(app.hub, "thread.create", { project, title: "Launch prep", harness: "claude-code" }));
    const other = made(cmd(app.hub, "thread.create", { project, title: "Dock polish", harness: "claude-code" }));
    for (const n of ["Sign the redpill build", "Post What's New", "Check the hero picture"]) cmd(app.hub, "thread.create", { project, title: n, harness: "claude-code" });

    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${device}-${width}x${height}-${theme}`;
      const load = async () => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!window.__hold && !!document.querySelector('.app.r27')`, 30_000);
        await app.run(`document.fonts.ready.then(() => true)`);
      };
      await load();
      const go = async (where, until) => {
        await app.run(`__pill.go(${J(where)})`);
        await app.until(until, 20_000);
        await wait(700);
      };
      const picture = async (clip) => (await app.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })).data;
      const boxOf = (expr, pad = 12) => app.run(`(() => { const r = (${expr}).getBoundingClientRect(); const x = Math.max(0, r.left - ${pad}), y = Math.max(0, r.top - ${pad}); return { x, y, width: Math.min(innerWidth, r.right + ${pad}) - x, height: Math.min(innerHeight, r.bottom + ${pad}) - y }; })()`);
      /** One motion as a strip. `act`: page code that starts it; `clip`: what is pictured (a box, or page code naming it). */
      const strip = async (name, act, clip, { shares = [0, 0.12, 0.3, 0.6, 1], rest = true, moves = true } = {}) => {
        const n = await app.run(`__hold(() => { ${act} })`);
        const box = typeof clip === "string" ? await boxOf(clip) : (clip ?? { x: 0, y: 0, width, height });
        const frames = [];
        let said = [];
        for (const s of shares) {
          said = await app.run(`__seek(${Math.min(s, 0.999)})`);
          if (!frames.length) notes.push(`${tag} ${name}: ${n} moving: ${said.slice(0, 12).join(" | ")}${said.length > 12 ? ` | +${said.length - 12}` : ""}`);
          await wait(40);
          frames.push(await picture(box));
        }
        await app.run(`__let()`);
        check(`${tag} ${name}: ${moves ? "it moves" : "at once: its words are laid out anew"}`, moves ? n > 0 : n === 0, n);
        const sheet = await app.run(`(async () => {
          const f = ${J(frames)}; const bs = await Promise.all(f.map(async (d) => createImageBitmap(await (await fetch('data:image/png;base64,' + d)).blob())));
          const g = 16, w = bs[0].width, h = bs[0].height; const down = w > 900;
          const cols = down ? 3 : bs.length, rowsN = Math.ceil(bs.length / cols);
          const c = new OffscreenCanvas(cols * w + (cols + 1) * g, rowsN * h + (rowsN + 1) * g), x = c.getContext('2d');
          x.fillStyle = '#7a7c74'; x.fillRect(0, 0, c.width, c.height);
          bs.forEach((b, i) => x.drawImage(b, g + (i % cols) * (w + g), g + Math.floor(i / cols) * (h + g)));
          const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
          let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768)); return btoa(s);
        })()`);
        writeFileSync(join(out, "strips", `${tag}-${name}.png`), Buffer.from(sheet, "base64"));
        await wait(700);
        const left = await app.run(LEFT);
        check(`${tag} ${name}: nothing left once settled`, left.marks === 0 && left.running === 0, left);
        if (rest) writeFileSync(join(out, `${tag}-${name}-settled.png`), Buffer.from(await picture(), "base64"));
      };
      const scene = async (what, fn) => {
        if (onlyScene && !what.includes(onlyScene)) return;
        try {
          await fn();
        } catch (e) {
          missed.push(`${tag}: ${what}: ${String(e.message ?? e).slice(0, 400)}`);
          writeFileSync(join(out, `${tag}-${what.replace(/\W+/g, "-")}-missed.png`), Buffer.from(await picture(), "base64"));
          await load().catch(() => null);
        }
      };

      await scene("seg", async () => {
        const SEG = `document.querySelector('.u-seg[aria-label="Search or ask"]')`;
        await go({ project: null, screen: { kind: "settings-page", area: "memory", path: ["search"] } }, `!!${SEG}`);
        await strip("seg", `${SEG}.querySelectorAll('button')[1].click();`, SEG);
      });
      await scene("switch", async () => {
        const SW = `[...document.querySelectorAll('.u-switch:not(:disabled)')].find((e) => e.getClientRects().length)`;
        await go({ project: null, screen: { kind: "settings-page", area: "notifications" } }, `!!${SW}`);
        await strip("switch", `${SW}.click();`, SW);
      });
      await scene("menu", async () => {
        await go({ project, screen: { kind: "thread", id: thread } }, `!!document.querySelector('.th .thh [aria-haspopup="menu"]')`);
        const MORE = `document.querySelector('.th .thh [aria-haspopup="menu"]')`;
        const b = await boxOf(MORE, 0);
        const w = Math.min(width, 360);
        const clip = { x: Math.max(0, Math.min(width - w, b.x + b.width + 16 - w)), y: 0, width: w, height: Math.min(height, 480) };
        await strip("menu-open", `${MORE}.click();`, clip);
        await strip("menu-close", `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`, clip, { rest: false });
      });
      await scene("copy", async () => {
        await go({ project, screen: { kind: "thread", id: other } }, `!!document.querySelector('.th')`);
        const C = `[...document.querySelectorAll('.th .cpi')].find((e) => e.getClientRects().length)`;
        if (await app.run(`!!${C}`)) await strip("copy", `${C}.click();`, C, { rest: false });
        else notes.push(`${tag} copy: no copy button drawn here`);
      });
      await scene("send", async () => {
        const RTE = `document.querySelector('.th form.comp .rte')`;
        await go({ project, screen: { kind: "thread", id: thread } }, `!!${RTE}`);
        await app.run(`(${RTE}.focus(), true)`);
        await app.send("Input.insertText", { text: "Ship it when it is green." });
        await app.until(`!${RTE}.hasAttribute('data-empty')`, 3000);
        await strip("send", `document.querySelector('.th form.comp .snd').click();`, `document.querySelector('.th')`, { shares: [0.02, 0.15, 0.4, 1] });
      });
      if (device !== "phone") {
        await scene("fold", async () => {
          const H = `[...document.querySelectorAll('.col .fh')].filter((b) => b.getClientRects().length)[0]`;
          await go({ project: null, screen: { kind: "none" } }, `!!${H}`);
          await strip("fold-open", `${H}.click();`, `document.querySelector('.col')`);
          await strip("fold-close", `${H}.click();`, `document.querySelector('.col')`, { rest: false });
        });
        await scene("palette", async () => {
          await go({ project, screen: { kind: "none" } }, `!!document.querySelector('.col')`);
          await strip("palette", `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, ctrlKey: false, bubbles: true, cancelable: true })); if (!document.querySelector('.pal')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));`, null, { shares: [0, 0.3, 1] });
          await app.run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
          await wait(300);
        });
        await scene("sidebar", async () => {
          const told = rows(app.hub, "thread").find((t) => t.project === app.world.projects[0]);
          await go({ project: told.project, screen: { kind: "thread", id: told.id } }, `document.querySelectorAll('.th .msgs [data-k]').length > 0`);
          const TOGGLE = `for (const o of [{ ctrlKey: true }, { metaKey: true }]) { const was = document.querySelector('.app.r27').classList.contains('sb-off'); window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', bubbles: true, cancelable: true, ...o })); window.dispatchEvent(new KeyboardEvent('keyup', { key: '\\\\', code: 'Backslash', bubbles: true, ...o })); if (document.querySelector('.app.r27').classList.contains('sb-off') !== was) break; }`;
          await app.run(`(document.activeElement?.blur?.(), true)`);
          // Beside a tablet's sidebar the column is narrower than it is without: rewrapped, it is never slid.
          await strip("sidebar-away", TOGGLE, null, { shares: [0, 0.25, 1], rest: false, moves: device === "desktop" });
          await strip("sidebar-back", TOGGLE, null, { shares: [0, 0.25, 1] });
        });
      } else {
        await scene("dock", async () => {
          await go({ project: null, screen: { kind: "none" } }, `!!document.querySelector('.u-dock')`);
          await strip("dock", `document.querySelector('.u-dock [data-tab="needs"]').click();`, `document.querySelector('.u-dock')`);
        });
        await scene("sheet", async () => {
          await go({ project: null, screen: { kind: "none" } }, `!!document.querySelector('.u-dock')`);
          await strip("sheet-open", `document.querySelector('.u-dock [data-tab="more"]').click();`, null, { shares: [0, 0.12, 0.35, 1] });
          await strip("sheet-close", `document.querySelector('.u-more .u-sheet-x').click();`, null, { shares: [0, 0.12, 0.35, 1] });
        });
      }
      await scene("window", async () => {
        const NEW = `[...document.querySelectorAll('.rail .npr, [aria-label="New project"], [title="New project"]')].find((e) => e.getClientRects().length)`;
        await go({ project: null, screen: { kind: "none" } }, `!!${NEW}`);
        await strip("window-open", `${NEW}.click();`, null, { shares: [0, 0.3, 1] });
        await strip("window-close", `[...document.querySelectorAll('.u-sheet .u-sheet-x')].at(-1).click();`, null, { shares: [0, 0.3, 0.7], rest: false });
      });
    }
  } finally {
    await app.close();
  }
}
const lines = [...checks.filter((c) => c.startsWith("FAIL")), ...missed.map((m) => `MISSED ${m}`), ...checks.filter((c) => !c.startsWith("FAIL")), "", ...notes];
writeFileSync(join(out, "notes.txt"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
process.exit(missed.length || checks.some((c) => c.startsWith("FAIL")) ? 1 : 0);
