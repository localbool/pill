// The WebKit QA matrix: Safari's engine (Playwright WebKit) on the app as a person meets it (demo/run.mjs: a real hub,
// a stand-in node, the built app), at Desktop 1440x900 (a mouse), iPad 834x1194 and Phone 390x844 (a finger: touch,
// a coarse pointer, no hover), each in Dark and Light. It drives what 118fe3227 shipped:
//   - the sidebar dragged wider, pushed in until it folds, brought back from the `.sb-pull` strip (pulled, tapped,
//     Cmd/Ctrl+\), its width kept, reset by a double-click or 0 on the splitter (Desktop, iPad; the Phone has no
//     splitter and no strip);
//   - Home threads put in order (Alt+Down, kept in the record), pinned first (hover, the row's ··· menu and Pin with a mouse;
//     with a finger a swipe, More (···) and Pin in the row's sheet), unpinned;
//   - Needs you: every tick in sight, hit and big enough (44px for a finger), one approved by a real click or a real
//     tap (the tap's `click` after its cancelled `pointerdown`), taken back by Undo, a sweep over the ticks that
//     answers the plain approvals and never the one that deletes, and that one answered by its own tick (Desktop, iPad);
//   - the Phone's own Inbox (MobileInbox.tsx, e2e8cfb588) instead: the Asks tab by a tap, every tick in sight, hit and
//     44px+, nothing wider than the window, a tap and Undo, a drag across the ticks that answers nothing (no sweep on a
//     phone), and every ask, the deleting one too, answered by its own tap.
// and takes a screenshot of every state.
//
// Fail-loud: every check is recorded; any failed check, any step that throws, any uncaught page error, or a cell that
// never ran makes the exit code 1 (2: the harness could not start). Nothing is retried into a pass, and no failure is
// caught without being recorded. The screenshots, a manifest.json (every check, every screenshot with its sha256) and
// report.md are written to --out as they are taken, so a failure keeps everything shot before it.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/matrix.mjs --out <dir> [--only <cell,...>]
//
// Cells: desktop-dark, desktop-light, ipad-dark, ipad-light, phone-dark, phone-light. Needs `npm run build` (dist/)
// and the hub and stand-in node in pill/target/release, as test/browser.mjs does. test/webkit-qa/boat.sh runs all of
// it on a cloud sandbox (a Pill job) and bundles it in .webkit-qa-out for the job's `pull`.
//
// What WebKit on Linux cannot show, left to a real iPad: Safari's own left-edge back swipe against `.sb-pull`; a
// finger's sweep over the ticks; and finger drags of the splitter and `.sb-pull` (Playwright has taps, not touch drags:
// on a coarse cell the sweep, the splitter drags and the pulls are a mouse's, and their checks' names end "(mouse
// drag)"; the swipe that shows a row's actions is pointer events of pointerType "touch", dispatched in the page and said
// so in the check's name).

import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const PILL = resolve(APP, "../..");
const HUB = resolve(PILL, "target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = resolve(arg("out", process.env.QA_OUT || join(APP, "qa-out/webkit-matrix")));
const ONLY_ARG = process.argv.includes("--only") ? arg("only", "") ?? "" : null;
const ONLY = (ONLY_ARG ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const STEP_MS = Number(arg("step-timeout", "90000"));

export const VIEWS = [
  { name: "desktop", width: 1440, height: 900, coarse: false, dsf: 2 },
  { name: "ipad", width: 834, height: 1194, coarse: true, dsf: 2 },
  { name: "phone", width: 390, height: 844, coarse: true, dsf: 3 },
];
export const MODES = [
  { name: "dark", param: "ink" },
  { name: "light", param: "paper" },
];
const ALL_CELLS = VIEWS.flatMap((v) => MODES.map((m) => ({ id: `${v.name}-${m.name}`, view: v, mode: m })));
const CELLS = ALL_CELLS.filter((c) => !ONLY.length || ONLY.includes(c.id));
const UA = {
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  phone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
};

// ---------------------------------------------------------------------------------------------------------------- report

const report = {
  tool: "pill/client/app/test/webkit-qa/matrix.mjs",
  commit: process.env.QA_COMMIT || gitHead(),
  head: process.env.QA_HEAD || null,
  hub_build: process.env.QA_HUB_BUILD || null,
  playwright: null,
  started: new Date().toISOString(),
  finished: null,
  browser: null,
  out: OUT,
  expected_cells: CELLS.map((c) => c.id),
  cells: [],
  harness_error: null,
  residual_real_device: [
    "Safari's left-edge back swipe vs .sb-pull (iPad, folded sidebar): not emulable in WebKit on Linux",
    "A finger's sweep over Needs you ticks (touch drag): Playwright has taps only; the sweep here is a mouse's",
    "Finger drags of the splitter and .sb-pull (iPad): Playwright has taps only; the drags and pulls here are a mouse's, named \"(mouse drag)\"",
  ],
  ok: false,
};
function gitHead() {
  try {
    return execFileSync("git", ["-C", PILL, "rev-parse", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "unknown";
  }
}
function save() {
  writeFileSync(join(OUT, "manifest.json"), J(report, null, 2));
  const lines = [`# WebKit QA matrix — ${report.ok ? "PASS" : report.finished ? "FAIL" : "RUNNING"}`, "", `- commit: \`${report.commit}\``, `- browser: ${report.browser ?? "?"} · playwright ${report.playwright ?? "?"} · hub build ${report.hub_build ?? "?"} · head ${report.head ?? "?"}`, `- started: ${report.started}; finished: ${report.finished ?? "-"}`, ""];
  if (report.harness_error) lines.push(`**Harness error:** ${report.harness_error}`, "");
  for (const c of report.cells) {
    const bad = c.checks.filter((k) => !k.ok);
    lines.push(`## ${c.id} — ${bad.length ? `FAIL (${bad.length})` : "pass"} · ${c.checks.length} checks · ${c.shots.length} shots`, "");
    for (const k of c.checks) lines.push(`- ${k.ok ? "✅" : "❌"} [${k.step}] ${k.name}${k.ok ? "" : ` — ${k.detail}`}`);
    for (const o of c.observed) lines.push(`- ℹ️ [${o.step}] ${o.name}: ${o.value}`);
    lines.push("", ...c.shots.map((s) => `- 📷 \`${s.file}\` ${s.width}x${s.height}`), "");
  }
  const missing = report.expected_cells.filter((id) => !report.cells.some((c) => c.id === id));
  if (missing.length) lines.push(`**Cells that never ran:** ${missing.join(", ")}`, "");
  lines.push("## Left to a real iPad", "", ...report.residual_real_device.map((r) => `- ${r}`), "");
  writeFileSync(join(OUT, "report.md"), lines.join("\n"));
}

// ------------------------------------------------------------------------------------------------------------ the demo

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function startDemo() {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-webkit-qa-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 120s: ${log.slice(-3000)}`)), 120_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  const world = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
  return { port, dir, hub: join(dir, "hub"), world, demo, log: () => log };
}

const hubJson = (args) => JSON.parse(execFileSync(HUB, args, { maxBuffer: 64 << 20 }).toString());
const rows = (hub, kind) => hubJson(["get", "rows", J({ kind }), "--data", hub]).result.map((r) => r.row);
const cmd = (hub, name, args) => hubJson(["cmd", name, J(args), "--data", hub]);
const cmdAs = (hub, name, args, thread) => hubJson(["cmd", name, J(args), "--as-thread-id", thread, "--data", hub]);
async function eventually(f, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(150);
  }
}

// ------------------------------------------------------------------------------------------------------------- a cell

async function runCell(webkit, demo, cell) {
  const { view, mode } = cell;
  const dir = join(OUT, cell.id);
  mkdirSync(dir, { recursive: true });
  const rec = { id: cell.id, viewport: { width: view.width, height: view.height, dsf: view.dsf }, mode: mode.name, coarse: view.coarse, checks: [], observed: [], shots: [], page_errors: [] };
  report.cells.push(rec);
  let step = "boot";
  let n = 0;
  const check = (name, ok, detail = "") => {
    rec.checks.push({ step, name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 1500) });
    if (!ok) console.log(`  ✖ ${cell.id} [${step}] ${name}: ${String(detail).slice(0, 400)}`);
    return !!ok;
  };
  const observe = (name, value) => rec.observed.push({ step, name, value: typeof value === "string" ? value : J(value) });

  const browser = await webkit.launch();
  report.browser ??= `WebKit ${browser.version()} (Playwright)`;
  const ctx = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.dsf,
    hasTouch: view.coarse,
    isMobile: view.coarse,
    ...(UA[view.name] ? { userAgent: UA[view.name] } : {}),
    colorScheme: mode.name,
  });
  await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
  const page = await ctx.newPage();
  page.on("pageerror", (e) => {
    rec.page_errors.push(String(e?.message ?? e).slice(0, 600));
    rec.checks.push({ step, name: "no uncaught error in the page", ok: false, detail: String(e?.stack ?? e).slice(0, 1500) });
  });
  const run = (expr) => page.evaluate(expr);
  const until = async (expr, ms = 15_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 300)}`);
      await sleep(60);
    }
  };
  const shot = async (label) => {
    const file = `${cell.id}/${String(++n).padStart(2, "0")}-${label}.png`;
    await sleep(250);
    const buf = await page.screenshot({ path: join(OUT, file), animations: "disabled" });
    rec.shots.push({ file, label, width: view.width * view.dsf, height: view.height * view.dsf, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") });
    save();
  };
  const centre = async (expr) => run(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView?.({ block: 'center', inline: 'nearest' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  // A coarse cell's drags are a mouse's (Playwright has taps, not touch drags): their checks say so.
  const md = (name) => (view.coarse ? `${name} (mouse drag)` : name);
  const mouseDrag = async (from, points, { hold = false } = {}) => {
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    let at = from;
    for (const to of points) {
      await page.mouse.move(to[0], to[1], { steps: 8 });
      at = to;
    }
    if (!hold) await page.mouse.up();
    return at;
  };
  // A finger's swipe, as pointer events of pointerType "touch" dispatched on the element (Playwright's WebKit has taps,
  // not touch drags). The row's swipe reads exactly these.
  const touchSwipe = (expr, dx) =>
    run(`(async () => {
      const el = ${expr}; if (!el) return false;
      const r = el.getBoundingClientRect(); const y = r.top + r.height / 2; const x0 = r.right - 30;
      const o = (x, type) => new PointerEvent(type, { pointerId: 77, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1 });
      el.dispatchEvent(o(x0, 'pointerdown'));
      for (let i = 1; i <= 10; i++) { el.dispatchEvent(o(x0 + (${dx} * i) / 10, 'pointermove')); await new Promise((r) => requestAnimationFrame(r)); }
      el.dispatchEvent(o(x0 + ${dx}, 'pointerup'));
      return true;
    })()`);
  const tapOrClick = async (expr) => {
    const c = await centre(expr);
    if (!c) throw new Error(`nothing to press: ${expr}`);
    if (view.coarse) await page.touchscreen.tap(c[0], c[1]);
    else await page.mouse.click(c[0], c[1]);
    return c;
  };
  const doStep = async (name, fn) => {
    step = name;
    const t0 = Date.now();
    try {
      await Promise.race([fn(), sleep(STEP_MS).then(() => Promise.reject(new Error(`step timed out after ${STEP_MS}ms`)))]);
    } catch (e) {
      rec.checks.push({ step, name: "step completes", ok: false, detail: String(e?.stack ?? e).slice(0, 1500) });
      console.log(`  ✖ ${cell.id} [${step}] threw: ${String(e?.message ?? e).slice(0, 400)}`);
      await shot(`FAIL-${name}`).catch(() => {});
    }
    observe("duration_ms", Date.now() - t0);
    save();
  };

  try {
    const tag = `${cell.id}-${Date.now().toString(36)}`;
    await doStep("boot", async () => {
      await page.goto(`http://127.0.0.1:${demo.port}/?mode=${mode.param}`);
      await until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock')`, 45_000);
      await until(`document.documentElement.dataset.mode === ${J(mode.param)}`, 10_000);
      check(`mode is ${mode.param}`, (await run(`document.documentElement.dataset.mode`)) === mode.param);
      const env = await run(`({ coarse: matchMedia('(pointer: coarse)').matches, anyHoverNone: matchMedia('(any-hover: none)').matches, uAt: document.documentElement.dataset.uAt ?? null, iw: innerWidth, ih: innerHeight, sw: document.documentElement.scrollWidth, phone: !!document.querySelector('.app.phn, .phn .app') })`);
      observe("environment", env);
      check(`viewport is ${view.width}x${view.height}`, env.iw === view.width && env.ih === view.height, J(env));
      check(`pointer is ${view.coarse ? "coarse" : "fine"} (the emulation took)`, env.coarse === view.coarse, J(env));
      check(`hover is ${view.coarse ? "none" : "there"}`, env.anyHoverNone === view.coarse, J(env));
      if (view.name === "phone") check("the kit draws the phone frame", env.uAt === "phone", J(env));
      else check("the kit draws the desk frame", env.uAt === "desk", J(env));
      check("nothing overflows the window sideways", env.sw <= env.iw, J(env));
      await shot("home");
    });

    // -------------------------------------------------------------------------------------- sidebar resize & collapse
    const APPR = `document.querySelector('.app.r27')`;
    const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
    const PULL = `document.querySelector('.app.r27 > .sb-pull')`;
    const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
    const OFF = `!!document.querySelector('.app.r27.sb-off')`;
    if (view.name === "phone") {
      await doStep("sidebar-phone", async () => {
        check("no splitter on the phone", !(await run(`!!${SPLIT}`)));
        check("no .sb-pull strip on the phone", !(await run(`!!${PULL}`)));
        await page.keyboard.press("Control+Backslash");
        await page.keyboard.press("Meta+Backslash");
        await sleep(300);
        check("Cmd/Ctrl+\\ folds nothing on the phone", !(await run(OFF)));
      });
    } else {
      await doStep("sidebar-resize", async () => {
        await until(`!!${SPLIT}`, 15_000);
        check("the splitter is a separator", (await run(`${SPLIT}.getAttribute('role')`)) === "separator");
        const w0 = await run(COL_W);
        const max = Number(await run(`${SPLIT}.getAttribute('aria-valuemax')`));
        observe("column width at start / max", { w0, max });
        // None chosen: a fifth of the window, never under 232 (sidebarResize.ts defaultSidebarWidth): 288 at 1440.
        if (view.name === "desktop") check("the column starts at a fifth of the window (288)", w0 === 288, `width ${w0}`);
        else check("the column starts within 180..max", w0 >= 180 && w0 <= max, `width ${w0}, max ${max}`);
        const splitW = await run(`Math.round(${SPLIT}.getBoundingClientRect().width)`);
        observe("splitter hit width", splitW);
        if (view.coarse) check("the splitter is 20px wide for a finger", splitW >= 20, `width ${splitW}`);
        const splitTA = await run(`getComputedStyle(${SPLIT}).touchAction`);
        check(".sb-split takes the touch itself (touch-action: none)", splitTA === "none", `touch-action ${splitTA}`);
        const want = Math.min(max, w0 + 88);
        const s = await centre(SPLIT);
        await mouseDrag(s, [[s[0] + (want - w0), s[1]]]);
        await until(`${COL_W} === ${want}`, 5_000).catch(() => {});
        const w1 = await run(COL_W);
        check(md(`dragged wider to ${want}`), w1 === want, `width ${w1}`);
        check("the width is kept", (await run(`localStorage.getItem('pill.sidebar.width.v1')`)) === String(want), await run(`localStorage.getItem('pill.sidebar.width.v1')`));
        const ov = await run(`({ sw: document.documentElement.scrollWidth, iw: innerWidth })`);
        check("wider, nothing overflows sideways", ov.sw <= ov.iw, J(ov));
        await shot("sidebar-wide");
      });
      await doStep("sidebar-collapse", async () => {
        const s = await centre(SPLIT);
        const left = await run(`Math.round(document.querySelector('.app.r27 > .col').getBoundingClientRect().left)`);
        const at = await mouseDrag(s, [[left + 150, s[1]]], { hold: true });
        await until(`${APPR}.classList.contains('sb-collapsing')`, 5_000).catch(() => {});
        check(md("pushed past its narrowest: held at 180, collapsing"), await run(`${APPR}.classList.contains('sb-collapsing') && ${COL_W} === 180`), `w ${await run(COL_W)}`);
        await page.mouse.move(20, at[1], { steps: 8 });
        await until(OFF, 5_000).catch(() => {});
        check(md("further in: folded while dragging"), await run(OFF));
        await page.mouse.up();
        await until(`!!${PULL} && getComputedStyle(document.querySelector('.app.r27 > .col')).display === 'none'`, 5_000).catch(() => {});
        check(md("let go folded: the column is gone and the .sb-pull strip is there"), await run(`!!${PULL} && getComputedStyle(document.querySelector('.app.r27 > .col')).display === 'none'`));
        check("folded is kept", (await run(`localStorage.getItem('pill.sidebar.collapsed.v1')`)) === "1");
        const main = await run(`(() => { const m = document.querySelector('.app.r27 > :is(.main,.th)')?.getBoundingClientRect(); return { left: m?.left ?? null, sw: document.documentElement.scrollWidth, iw: innerWidth }; })()`);
        check("the main pane has the window, nothing overflows", main.left !== null && main.left < 60 && main.sw <= main.iw, J(main));
        const pull = await run(`(() => { const p = ${PULL}; const r = p.getBoundingClientRect(); const cs = getComputedStyle(p); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { left: r.left, w: r.width, h: r.height, ih: innerHeight, touchAction: cs.touchAction, hit: !!hit && p.contains(hit) }; })()`);
        observe(".sb-pull geometry", pull);
        check(`.sb-pull is ${view.coarse ? 44 : 12}px wide on the left edge`, pull.left === 0 && Math.round(pull.w) === (view.coarse ? 44 : 12), J(pull));
        check(".sb-pull runs the full height and is what the edge hits", pull.h >= pull.ih - 1 && pull.hit, J(pull));
        check(".sb-pull takes the touch itself (touch-action: none)", pull.touchAction === "none", J(pull));
        await shot("sidebar-collapsed");
      });
      await doStep("sidebar-pull", async () => {
        const kept = Number(await run(`localStorage.getItem('pill.sidebar.width.v1')`));
        const p = await centre(PULL);
        await mouseDrag(p, [[p[0] + 8, p[1]]]);
        await sleep(300);
        check(md("a short pull from the edge stays folded"), await run(OFF));
        if (view.coarse) {
          const p2 = await centre(PULL);
          await page.touchscreen.tap(p2[0], p2[1]);
          await until(`!${OFF}`, 5_000).catch(() => {});
          check("a tap on .sb-pull brings it back (touch: cancelled pointerdown, then click)", !(await run(OFF)));
          check("back at the width it had", (await run(COL_W)) === Math.min(kept, Number(await run(`${SPLIT}?.getAttribute('aria-valuemax') ?? 0`))), `w ${await run(COL_W)} kept ${kept}`);
          await page.keyboard.press("Control+Backslash");
          await until(OFF, 5_000).catch(() => {});
          check("Ctrl+\\ folds it", await run(OFF));
        }
        const p3 = await centre(PULL);
        const target = Math.min(kept, 300);
        await mouseDrag(p3, [[target, p3[1]]]);
        await until(`!${OFF}`, 5_000).catch(() => {});
        check(md("a long pull opens it"), !(await run(OFF)));
        // Opened where let go: the column's right edge at the release point (its left is past the rail and, on a
        // tablet, the grid's gap: sidebarResize.ts edgePull), unless clamped by the window.
        const g = await run(`(() => { const r = document.querySelector('.app.r27 > .col').getBoundingClientRect(); return { left: Math.round(r.left), w: Math.round(r.width), max: Number(${SPLIT}?.getAttribute('aria-valuemax') ?? 0) }; })()`);
        observe("column after a long pull", { ...g, letGo: target });
        const want = Math.max(180, Math.min(g.max, target - g.left));
        check(md("opened where let go (column edge at the release point)"), Math.abs(g.w - want) <= 2, `width ${g.w}, want ${want} (let go at ${target}, column left ${g.left})`);
        await page.keyboard.press("ControlOrMeta+Backslash");
        await until(OFF, 5_000).catch(() => {});
        check("Cmd/Ctrl+\\ folds it", await run(OFF));
        await page.keyboard.press("ControlOrMeta+Backslash");
        await until(`!${OFF}`, 5_000).catch(() => {});
        check("Cmd/Ctrl+\\ brings it back", !(await run(OFF)));
        // Both cells chose a width above (the drag wider, the long pull), so the key is there to forget. Forgotten, the
        // column takes the window's default (sidebarResize.ts defaultSidebarWidth): a fifth of the window, never under
        // 232: 288 at 1440, 232 on the 834 iPad (a fifth is 167).
        const KEPT = `localStorage.getItem('pill.sidebar.width.v1')`;
        const dflt = Math.max(232, Math.min(480, Math.round(view.width * 0.2)));
        check("a width is kept before the reset", (await run(KEPT)) !== null, await run(KEPT));
        const s = await centre(SPLIT);
        await page.mouse.dblclick(s[0], s[1]);
        await until(`${COL_W} === ${dflt}`, 5_000).catch(() => {});
        check(`a double-click on the splitter resets the width to the window's default (${dflt})`, (await run(COL_W)) === dflt, `w ${await run(COL_W)}`);
        check("a double-click forgets the kept width", (await run(KEPT)) === null, await run(KEPT));
        await shot("sidebar-restored");
        // The keyboard's way to the same: a width chosen with ArrowRight on the focused splitter, then 0 forgets it.
        await run(`(${SPLIT}.focus(), true)`);
        await page.keyboard.press("ArrowRight");
        await until(`${COL_W} === ${dflt + 16}`, 5_000).catch(() => {});
        check("ArrowRight on the splitter keeps a width 16 wider", (await run(COL_W)) === dflt + 16 && (await run(KEPT)) === String(dflt + 16), `w ${await run(COL_W)} kept ${await run(KEPT)}`);
        await page.keyboard.press("0");
        await until(`${COL_W} === ${dflt}`, 5_000).catch(() => {});
        check(`0 on the splitter resets the width to the window's default (${dflt})`, (await run(COL_W)) === dflt, `w ${await run(COL_W)}`);
        check("0 on the splitter forgets the kept width", (await run(KEPT)) === null, await run(KEPT));
      });
    }

    // ------------------------------------------------------------------------------------------- thread order & pin
    await doStep("thread-order-pin", async () => {
      const made = ["A", "B", "C"].map((x) => cmd(demo.hub, "thread.create", { title: `QA ${tag} ${x}`, harness: "claude-code" }).result.output.row.id);
      await run(`__pill.go({ project: null, screen: { kind: "none" } })`);
      const SEC = `.col section[aria-label="Threads"]`;
      const LIST = `[...document.querySelectorAll(${J(`${SEC} li.trw[data-thread-id]`)})].map((li) => li.dataset.threadId)`;
      const LI = (id) => `document.querySelector(${J(SEC)} + ' li.trw[data-thread-id="${id}"]')`;
      const ROW = (id) => `${LI(id)}?.querySelector(':scope > .row')`;
      const first = await until(`(() => { const l = ${LIST}; return ${J(made)}.every((id) => l.includes(id)) && l; })()`, 20_000);
      await shot("threads");
      // Alt+Down on the focused row: a real key press. The row moved is this cell's own (fresh, so unpinned) thread
      // that comes first, never whatever heads the list: the demo hub is shared by every cell, and a thread another
      // cell left there (pinned, say) moves only within its own group (threadOrder.ts stepWithinGroup).
      const moving = first.find((id) => made.includes(id));
      const from = first.indexOf(moving);
      await page.focus(`${SEC} li.trw[data-thread-id="${moving}"] > .row`);
      await page.keyboard.press("Alt+ArrowDown");
      const after = await until(`(() => { const l = ${LIST}; return l.indexOf(${J(moving)}) === ${from + 1} && l; })()`, 5_000).catch(() => null);
      check("Alt+Down moves the focused thread one place", !!after, `from ${from}: ${J(await run(LIST))}`);
      await eventually(() => rows(demo.hub, "thread").find((t) => t.id === moving)?.rank, "rank kept", 10_000).then(
        () => check("the order is kept in the record", true),
        (e) => check("the order is kept in the record", false, e.message),
      );
      const list = (await run(LIST)) ?? [];
      const pinning = list.find((id) => made.includes(id) && id !== moving && id !== list[0]) ?? made[2];
      // Pin: a mouse hovers, opens the row's ··· menu and clicks Pin in it; a finger swipes the row, taps More (···) and taps Pin in the row's sheet. A
      // swiped row shows two pills only, More and Settle (settle.tsx ThreadActions, settle-touch.css): Pin is in the
      // sheet More opens (ThreadSheet).
      const shown = (expr) => run(`(() => { const b = ${expr}; if (!b) return null; const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { w: Math.round(r.width), h: Math.round(r.height), shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 }; })()`);
      if (view.coarse) {
        const swiped = await touchSwipe(LI(pinning), -160);
        await until(`${LI(pinning)}?.dataset.sw === 'open'`, 5_000).catch(() => {});
        check("a swipe (touch pointer events) opens the row's actions", swiped && (await run(`${LI(pinning)}?.dataset.sw === 'open'`)), await run(`${LI(pinning)}?.dataset.sw ?? 'none'`));
        await shot("thread-swiped");
        const more = await shown(`${LI(pinning)}?.querySelector('.ra .sw-more')`);
        const stl = await shown(`${LI(pinning)}?.querySelector('.ra .stl')`);
        const trayPin = await shown(`${LI(pinning)}?.querySelector('.ra .pin')`);
        check("the swiped row shows More and Settle, 44px+, and no Pin pill", more?.shown && stl?.shown && more.w >= 44 && more.h >= 44 && !trayPin?.shown, J({ more, stl, trayPin }));
        const SHEET_PIN = `[...document.querySelectorAll('.sw-sheet .sws-pin')].find((b) => b.getBoundingClientRect().width > 0)`;
        if (more?.shown) {
          await tapOrClick(`${LI(pinning)}.querySelector('.ra .sw-more')`);
          await until(`!!${SHEET_PIN}`, 5_000).catch(() => {});
        }
        const sheetPin = await shown(SHEET_PIN);
        check("More opens the row's sheet with Pin in it", sheetPin?.shown && (await run(`${SHEET_PIN}?.textContent.trim()`)) === "Pin", J(sheetPin));
        await shot("thread-sheet");
        if (sheetPin?.shown) await tapOrClick(SHEET_PIN);
      } else {
        const r = await centre(ROW(pinning));
        await page.mouse.move(r[0], r[1]);
        await until(`getComputedStyle(${LI(pinning)}.querySelector(':scope > .ra')).display !== 'none'`, 3_000).catch(() => {});
        check("hovering a row shows its actions", await run(`getComputedStyle(${LI(pinning)}.querySelector(':scope > .ra')).display !== 'none'`));
        const MENU_PIN = `[...document.querySelectorAll('.rmn:popover-open .mi')].find((m) => m.textContent.trim() === 'Pin')`;
        await tapOrClick(`${LI(pinning)}.querySelector('.ra .row-more')`);
        await until(`!!${MENU_PIN}`, 5_000).catch(() => {});
        check("the row's ··· opens its menu with Pin in it", await run(`!!${MENU_PIN}`));
        await shot("thread-menu");
        if (await run(`!!${MENU_PIN}`)) await tapOrClick(MENU_PIN);
      }
      const pinnedFirst = await until(`${LIST}[0] === ${J(pinning)}`, 8_000).catch(() => false);
      check("pinned, it is first", !!pinnedFirst, J(await run(LIST)));
      await eventually(() => rows(demo.hub, "thread").find((t) => t.id === pinning)?.pinned === true, "pinned", 10_000).then(
        () => check("pinned in the record", true),
        (e) => check("pinned in the record", false, e.message),
      );
      check("a rule under the pinned", await run(`!!${LI(pinning)}?.querySelector('.pin-rule')`));
      await shot("thread-pinned");
      // Unpin, so the next cell starts from the same list: through the hub (`thread.pin`, `on: false`), the same for a
      // mouse and a finger. It only ever unpins, so a row that never got pinned is left as it was and nothing cascades
      // into the next cell (that cascade made iPad Light's Alt+Down fail in job_01MA8W608NR4DKEX8DKKHXPM8A).
      cmd(demo.hub, "thread.pin", { thread: pinning, on: false });
      await eventually(() => rows(demo.hub, "thread").find((t) => t.id === pinning)?.pinned === false, "unpinned", 10_000).then(
        () => check("unpinned in the record", true),
        (e) => check("unpinned in the record", false, e.message),
      );
      await run(`document.dispatchEvent(new Event('scroll'))`);
    });

    // The phone's own Inbox (asks/MobileInbox.tsx, e2e8cfb588): two tabs, Asks and Notices, flat rows, a tick on each row
    // that has something to send. It draws no `.gp`/`.akrl` list and no `.apr` rail, and a finger never sweeps across
    // its ticks, so its cell checks the Asks tab, the ticks (in sight, hit, 44px+), nothing wider than the window, a tap
    // and Undo, a drag that answers nothing, and every ask (the deleting one too) answered by its own tap.
    async function phoneInbox({ actions, ids, risky, state }) {
      const TAB = `document.querySelector('.main.mbi #mbi-tab-asks')`;
      const PANEL = `.main.mbi #mbi-panel-asks`;
      const LI = (id) => `document.querySelector('${PANEL} li.mbi-ask[data-ask-id="${id}"]')`;
      const TICK = (id) => `${LI(id)}?.querySelector(':scope > .mbi-tick')`;
      const LISTED = `[...document.querySelectorAll('${PANEL} li.mbi-ask[data-ask-id]')].map((l) => l.dataset.askId).filter((id) => ${J(ids)}.includes(id))`;
      await until(`!!${TAB}`, 20_000);
      check("the phone draws its own Inbox, not the desktop's list", await run(`!!document.querySelector('.main.mbi') && !document.querySelector('.main.akn:not(.mbi) .akrl')`));
      // A real tap on the Asks tab: it is picked whatever the Inbox landed on.
      await tapOrClick(TAB);
      const picked = await until(`${TAB}?.getAttribute('aria-selected') === 'true' && !!document.querySelector('${PANEL}')`, 5_000).catch(() => false);
      check("a tap on the Asks tab shows the Asks panel", !!picked, J(await run(`[...document.querySelectorAll('.main.mbi [role=tab]')].map((t) => [t.id, t.getAttribute('aria-selected')])`)));
      // Every group shown whole ("Show N more"), until all four have their tick.
      const more = `(() => { for (const b of document.querySelectorAll('${PANEL} .mbi-more')) b.click(); return true; })()`;
      const ALL_TICKED = `${J(ids)}.every((id) => !!document.querySelector('${PANEL} li.mbi-ask[data-ask-id="' + id + '"] > .mbi-tick'))`;
      await until(`${more} && ${ALL_TICKED}`, 25_000);
      await sleep(600);
      check("all four asks are listed on the Asks tab", (await run(LISTED)).length === 4, J(await run(LISTED)));
      const n = Number(await run(`${TAB}.querySelector('.mbi-tab-n')?.textContent ?? 'NaN'`));
      check("the Asks tab counts them", n >= 4, String(n));
      observe("asks tab count", n);
      check("no sweep rail on the phone (no .apr)", !(await run(`!!document.querySelector('.main.mbi .apr')`)));
      await shot("inbox-asks");
      for (const id of ids) {
        const t = await run(`(() => { const b = ${TICK(id)}; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { w: Math.round(r.width), h: Math.round(r.height), hit: !!hit && b.contains(hit), inRa: !!b.closest('.ra'), vis: getComputedStyle(b).visibility, op: getComputedStyle(b).opacity }; })()`);
        check(`tick "${actions[ids.indexOf(id)]}": in sight, hit, 44px+, outside the swipe rail`, t.w >= 44 && t.h >= 44 && t.hit && !t.inRa && t.vis !== "hidden" && t.op !== "0", J(t));
      }
      const wide = await run(`(() => { const s = document.querySelector('.main.mbi .mbi-scroll'); const rows = [...document.querySelectorAll('.main.mbi li.mbi-r')].map((l) => l.getBoundingClientRect()); return { iw: innerWidth, sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, list: s ? [s.scrollWidth, s.clientWidth] : null, left: Math.round(Math.min(...rows.map((r) => r.left))), right: Math.round(Math.max(...rows.map((r) => r.right))) }; })()`);
      check("nothing in the Inbox overflows the window sideways", wide.sw <= wide.iw && wide.bw <= wide.iw && !!wide.list && wide.list[0] <= wide.list[1] && wide.left >= 0 && wide.right <= wide.iw, J(wide));
      const pressable = async (id) => {
        await sleep(600);
        await until(`window.__pillFocus?.pressCounts ? __pillFocus.pressCounts('row:' + ${J(id)}, performance.now()) : true`, 10_000);
      };
      // One tick by a real tap (its click after the touch).
      const one = ids[0];
      await pressable(one);
      await tapOrClick(TICK(one));
      const answered = await eventually(() => state(one) !== "open", "answered", 15_000).catch(() => false);
      check("a tap on a tick approves it", !!answered, `state ${state(one)}`);
      await shot("tick-approved");
      // Undo takes it back.
      // The card's Undo by its own mark (`data-undo`, kit/Toast.tsx): for one ask the card leads with Open thread and
      // View (askToast.ts, Option C #19748), so its first action is not Undo.
      const TOAST = `document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-a[data-undo]')`;
      const toast = await until(`!!${TOAST}`, 8_000).catch(() => false);
      check("an Undo toast is offered", !!toast);
      if (toast) {
        await tapOrClick(TOAST);
        const back = await eventually(() => state(one) === "open", "reopened", 15_000).catch(() => false);
        check("Undo takes the approval back", !!back, `state ${state(one)}`);
        await until(`!!${TICK(one)}`, 15_000).catch(() => {});
        await sleep(600);
      }
      const order = await run(LISTED);
      check("all four are listed again", order.length === 4, J(order));
      await shot("undo-back");
      if (order.length !== 4) throw new Error(`the four asks are not listed again (${J(order)}): nothing to drag across`);
      // No sweep on the phone: a drag from the first tick to the last lights nothing and answers nothing.
      await pressable(order[0]);
      const s0 = await centre(TICK(order[0]));
      const s1 = await run(`(() => { const r = (${TICK(order[order.length - 1])}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      const end = await mouseDrag(s0, [s1], { hold: true });
      await sleep(400);
      check(md("a drag across the ticks lights nothing"), !(await run(`!!document.querySelector('.main.mbi li.swept')`)));
      await page.mouse.up();
      await sleep(1_500);
      check(md("a drag across the ticks answers nothing"), ids.every((id) => state(id) === "open"), J(ids.map(state)));
      observe("drag end point", end);
      // Each ask by its own tap: the deleting one first, then the plain approvals (so the next cell starts clean).
      for (const id of [risky, ...ids.filter((x) => x !== risky)]) {
        await until(`!!${TICK(id)}`, 15_000).catch(() => {});
        await pressable(id);
        await tapOrClick(TICK(id));
        const own = await eventually(() => state(id) !== "open", "answered by its tap", 15_000).catch(() => false);
        check(id === risky ? "its own tap answers the deleting ask" : `its own tap answers "${actions[ids.indexOf(id)]}"`, !!own, `state ${state(id)}`);
        if (id === risky) await shot("deleting-answered");
        await until(`!${LI(id)}`, 15_000).catch(() => {});
      }
      check("none of the four is left on the Asks tab", (await run(LISTED)).length === 0, J(await run(LISTED)));
      await shot("asks-answered");
    }

    // --------------------------------------------------------------------------------- Needs you: ticks, Undo, sweep
    await doStep("asks-sweep", async () => {
      const asker = demo.world.threads[0];
      // The action's first word is what makes an ask one that deletes (asks/quick.ts outsideOrDeleting): "Delete …".
      const actions = ["Restart the worker", "Delete the build cache", "Restart the scheduler", "Restart the mailer"];
      const titles = actions.map((a) => `${a} (QA ${tag})`);
      titles.forEach((title, i) => cmdAs(demo.hub, "ask.raise", { thread: asker, title, context: "A service on dev needs a restart before the demo; approving restarts it once and nothing else changes.", parts: [{ kind: "approve", action: actions[i], does: "One service, briefly", where: "dev", undo: "Start it again" }] }, asker));
      const askId = (t) => rows(demo.hub, "ask").find((a) => a.title === t)?.id;
      const state = (id) => rows(demo.hub, "ask").find((a) => a.id === id)?.state;
      const ids = titles.map(askId);
      check("the asks were raised", ids.every(Boolean), J(ids));
      const risky = ids[1];
      await run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      if (view.name === "phone") return phoneInbox({ actions, ids, risky, state });
      const LI = (id) => `[...document.querySelectorAll('li[data-ask-id="${id}"]')].find((l) => !l.closest('.col'))`;
      const TICK = (id) => `${LI(id)}?.querySelector(':scope > .apr')`;
      const unfold = `(() => { for (const b of document.querySelectorAll('.gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.gp .sa')) b.click(); return true; })()`;
      await until(`${unfold} && ${J(ids)}.every((id) => !![...document.querySelectorAll('li[data-ask-id="' + id + '"]')].find((l) => !l.closest('.col'))?.querySelector(':scope > .apr'))`, 25_000);
      await sleep(600);
      await shot("needs-you");
      const min = view.coarse ? 44 : 24;
      for (const id of ids) {
        const t = await run(`(() => { const b = ${TICK(id)}; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { w: Math.round(r.width), h: Math.round(r.height), hit: !!hit && b.contains(hit), inRa: !!b.closest('.ra'), vis: getComputedStyle(b).visibility, op: getComputedStyle(b).opacity }; })()`);
        check(`tick "${actions[ids.indexOf(id)]}": in sight, hit, ${min}px+, outside the swipe rail`, t.w >= min && t.h >= min && t.hit && !t.inRa && t.vis !== "hidden" && t.op !== "0", J(t));
      }
      const pressable = (id) => until(`window.__pillFocus?.pressCounts ? __pillFocus.pressCounts('row:' + ${J(id)}, performance.now()) : true`, 10_000);
      // One tick by a real click, or a real tap (touch: the tap's click after its cancelled pointerdown).
      const one = ids[0];
      await pressable(one);
      await tapOrClick(TICK(one));
      const answered = await eventually(() => state(one) !== "open", "answered", 15_000).catch(() => false);
      check(`a ${view.coarse ? "tap" : "click"} on a tick approves it`, !!answered, `state ${state(one)}`);
      await shot("tick-approved");
      // Undo takes it back.
      // The card's Undo by its own mark (`data-undo`, kit/Toast.tsx): for one ask the card leads with Open thread and
      // View (askToast.ts, Option C #19748), so its first action is not Undo.
      const TOAST = `document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-a[data-undo]')`;
      const toast = await until(`!!${TOAST}`, 8_000).catch(() => false);
      check("an Undo toast is offered", !!toast);
      if (toast) {
        await tapOrClick(TOAST);
        const back = await eventually(() => state(one) === "open", "reopened", 15_000).catch(() => false);
        check("Undo takes the approval back", !!back, `state ${state(one)}`);
        await until(`!!${TICK(one)}`, 15_000).catch(() => {});
        await sleep(600);
      }
      // A sweep from the first tick to the last: the plain approvals light and are answered, the deleting one never.
      const order = await run(`[...document.querySelectorAll('li[data-ask-id]')].filter((l) => !l.closest('.col')).map((l) => l.dataset.askId).filter((id) => ${J(ids)}.includes(id))`);
      check("all four are listed again", order.length === 4, J(order));
      if (order.length !== 4) throw new Error(`the four asks are not listed again (${J(order)}): nothing to sweep`);
      await pressable(order[0]);
      const s0 = await centre(TICK(order[0]));
      const s1 = await run(`(() => { const r = (${TICK(order[order.length - 1])}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      const end = await mouseDrag(s0, [s1], { hold: true });
      const safe = ids.filter((id) => id !== risky);
      const lit = await until(`${J(safe)}.every((id) => [...document.querySelectorAll('li.swept[data-ask-id="' + id + '"]')].some((l) => !l.closest('.col')))`, 5_000).catch(() => false);
      check(md("sweeping lights every plain approval"), !!lit, J(await run(`[...document.querySelectorAll('li.swept[data-ask-id]')].map((l) => l.dataset.askId)`)));
      check(md("the deleting ask is never lit"), !(await run(`${LI(risky)}?.classList.contains('swept')`)));
      await shot("sweep-held");
      await page.mouse.up();
      const swept = await eventually(() => safe.every((id) => state(id) !== "open"), "swept answered", 15_000).catch(() => false);
      check(md("let go, the plain approvals are answered"), !!swept, J(safe.map(state)));
      await sleep(1_000);
      check(md("a sweep never answers the ask that deletes"), state(risky) === "open", `state ${state(risky)}`);
      await shot("sweep-done");
      await pressable(risky);
      await tapOrClick(TICK(risky));
      const own = await eventually(() => state(risky) !== "open", "risky answered", 15_000).catch(() => false);
      check(`its own tick (${view.coarse ? "tap" : "click"}) answers the deleting ask`, !!own, `state ${state(risky)}`);
      observe("sweep end point", end);
    });

    step = "end";
    check("no uncaught page errors in the cell", rec.page_errors.length === 0, rec.page_errors.join(" | "));
  } finally {
    save();
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

// --------------------------------------------------------------------------------------------------------------- main

async function playwright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  if (dir) {
    const req = createRequire(join(resolve(dir), "package.json"));
    report.playwright = req("playwright/package.json").version;
    return req("playwright");
  }
  return import("playwright");
}

// Refuses (exit 2, nothing touched) a run that would test nothing or wipe a folder that is not a matrix's output.
function preflight() {
  const known = ALL_CELLS.map((c) => c.id);
  if (ONLY_ARG !== null && !ONLY.length) return `--only names no cell (known: ${known.join(", ")})`;
  const unknown = ONLY.filter((id) => !known.includes(id));
  if (unknown.length) return `--only names unknown cell(s): ${unknown.join(", ")} (known: ${known.join(", ")})`;
  if (!CELLS.length) return `no cells to run (known: ${known.join(", ")})`;
  if (existsSync(OUT)) {
    if (!statSync(OUT).isDirectory()) return `--out ${OUT} exists and is not a folder`;
    if (readdirSync(OUT).length && !existsSync(join(OUT, "manifest.json")))
      return `--out ${OUT} is not empty and holds no manifest.json: not a matrix's output, so it is not wiped`;
  }
  return null;
}

async function main() {
  const refused = preflight();
  if (refused) {
    console.error(`matrix.mjs: ${refused}`);
    console.log("WEBKIT_QA_RESULT FAIL cells=0/0 checks=0/0 shots=0 exit=2");
    process.exit(2);
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  save();
  let demo = null;
  let code = 1;
  try {
    const { webkit } = await playwright();
    demo = await startDemo();
    console.log(`demo on :${demo.port}; cells: ${CELLS.map((c) => c.id).join(", ")}; out: ${OUT}`);
    for (const cell of CELLS) {
      console.log(`== ${cell.id}`);
      await runCell(webkit, demo, cell).catch((e) => {
        const rec = report.cells.find((c) => c.id === cell.id) ?? (report.cells.push({ id: cell.id, checks: [], observed: [], shots: [], page_errors: [] }), report.cells.at(-1));
        rec.checks.push({ step: "cell", name: "cell runs", ok: false, detail: String(e?.stack ?? e).slice(0, 1500) });
        console.log(`  ✖ ${cell.id}: ${e?.message ?? e}`);
      });
      const c = report.cells.find((x) => x.id === cell.id);
      const bad = c.checks.filter((k) => !k.ok).length;
      console.log(`   ${bad ? "FAIL" : "pass"} ${cell.id}: ${c.checks.length - bad}/${c.checks.length} checks, ${c.shots.length} shots`);
    }
    const ran = report.expected_cells.every((id) => report.cells.some((c) => c.id === id));
    const allOk = report.cells.every((c) => c.checks.length > 0 && c.checks.every((k) => k.ok));
    report.ok = report.expected_cells.length > 0 && report.cells.length > 0 && ran && allOk;
    code = report.ok ? 0 : 1;
  } catch (e) {
    report.harness_error = String(e?.stack ?? e).slice(0, 4000);
    console.error(`harness error: ${report.harness_error}`);
    code = 2;
  } finally {
    report.finished = new Date().toISOString();
    save();
    if (demo) {
      demo.demo.kill("SIGTERM");
      await sleep(500);
      rmSync(demo.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  const total = report.cells.reduce((a, c) => a + c.checks.length, 0);
  const failed = report.cells.reduce((a, c) => a + c.checks.filter((k) => !k.ok).length, 0);
  const shots = report.cells.reduce((a, c) => a + c.shots.length, 0);
  console.log(`WEBKIT_QA_RESULT ${report.ok ? "PASS" : "FAIL"} cells=${report.cells.length}/${report.expected_cells.length} checks=${total - failed}/${total} shots=${shots} exit=${code}`);
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
