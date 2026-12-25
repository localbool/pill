// A drag down the Inbox's ticks in Safari's engine, as the owner met it on an iPad with a trackpad: a mouse on a page
// whose first pointer is a finger. Drawn from the first access request's tick down over the rest and on over the asks,
// every row is lit, no words are selected while it is held or after, and let go it approves them all.
//
//   [PLAYWRIGHT_DIR=<folder with node_modules/playwright>] node test/webkit-qa/inbox-sweep.mjs [--engine webkit|chromium] [--dist <built app>] [--shots <folder>]
//
// `--dist` runs another build, the control: one from before `asks/inboxSweep.ts` lights and approves no access request.
// That one selects no words here either, as an iPad's Safari did: the words are checked, the fault is not shown.
// Without PLAYWRIGHT_DIR, the app's own playwright-core. Run by hand; `npm test` does not run it (inbox-unified-sweep.test.mjs
// holds the same in Chrome, a finger's hold too, which Playwright cannot make in WebKit). Needs `npm run build` and the
// hub and stand-in node in pill/target/release. Exit 1 on a failed check, 2 when the app could not be driven.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HUB, cmd, rows } from "../deliverables-seed.mjs";
import { signInSeeded } from "../integrations-signed-in.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const ENGINE = arg("engine", "webkit");
const DIST = arg("dist", "");
const SHOTS = arg("shots", "");
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const VIEWS = [
  { id: "ipad-landscape", width: 1194, height: 834, coarse: true },
  { id: "desktop", width: 1440, height: 900, coarse: false },
];
const APPS = ["github", "gitlab", "resend"];

async function startDemo() {
  const dir = mkdtempSync(join(tmpdir(), "pill-inbox-sweep-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", "0", "--dir", dir, "--quiet", "--plugins", resolve(APP, "../../plugins"), ...(DIST ? ["--dist", resolve(DIST)] : [])], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start: ${log.slice(-2000)}`)), 180_000);
    demo.stdout.on("data", (d) => {
      log += d;
      const m = /\bapp: http:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
      if (m) (clearTimeout(t), res(Number(m[1])));
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`))));
  }).catch((e) => {
    demo.kill();
    rmSync(dir, { recursive: true, force: true });
    throw e;
  });
  return { dir, demo, port, hub: join(dir, "hub") };
}

const until = async (what, get, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(120);
  }
};
const project = (hub, name) => {
  cmd(hub, "project.create", { name });
  return rows(hub, "project").find((p) => p.name === name).id;
};
const thread = (hub, p, title) => {
  cmd(hub, "thread.create", { project: p, title, harness: "claude-code" });
  return rows(hub, "thread").find((t) => t.title === title).id;
};

async function seed(hub, name) {
  const p = project(hub, name);
  const askers = APPS.map((app) => {
    const t = thread(hub, p, `${name} wants ${app}`);
    cmd(hub, "thread.send", { thread: t, text: `show me integrations ${app}` });
    return t;
  });
  const of = (t) => rows(hub, "integration_access_request").find((r) => r.thread === t);
  await until("the access requests", () => askers.every(of), 90_000);
  const t = thread(hub, p, `${name} plan`);
  for (const [title, blocking] of [[`${name}: hold the invites`, true], [`${name}: restart the worker`, false], [`${name}: archive the drafts`, false]]) {
    cmd(hub, "ask.raise", { title, context: "The team waits on this before they send invites.", ...(blocking ? { blocking } : {}), parts: [{ kind: "approve", action: title, does: "One change, briefly.", where: "staging", undo: "Put it back." }] }, t);
  }
  return { p, thread: t, requests: askers.map((x) => of(x).id) };
}

let bad = 0;
const check = (where, ok, said) => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${where}${ok ? "" : `: ${J(said)}`}`);
};

async function cell(browser, world, view) {
  const s = await seed(world.hub, view.id === "desktop" ? "Birch" : "Cedar");
  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, ...(view.coarse ? { hasTouch: true, isMobile: true, userAgent: IPAD } : {}) });
  try {
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
    const page = await ctx.newPage();
    const run = (expr) => page.evaluate(expr);
    await page.goto(`http://127.0.0.1:${world.port}/`);
    await until("the app", () => run(`!!globalThis.__pill && !!document.querySelector('.app.r27')`).catch(() => null), 60_000);
    if ((await run(`matchMedia('(pointer: coarse)').matches`)) !== view.coarse) throw new Error(`${view.id}: not the pointer asked for`);
    await run(`(__pill.go({ project: ${J(s.p)}, screen: { kind: "needs" } }), true)`);
    const ROWS = `[...document.querySelectorAll('.main.akn li:is([data-ask-id], [data-request-id])')]`;
    await until("six rows", () => run(`(() => { for (const b of document.querySelectorAll('.main.akn .gp > h2 > .fw[aria-expanded=false]')) b.click(); return ${ROWS}.length === 6; })()`));
    await sleep(900);
    const ticks = await run(`${ROWS}.map((l) => { const r = l.querySelector(':scope > .apr').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })`);
    const look = () => run(`({ swept: document.querySelectorAll('.main.akn li.swept').length, selected: String(getSelection()).trim(), count: document.querySelector('.swp-pill')?.textContent ?? null })`);
    const [from, to] = [ticks[0], ticks[5]];
    await page.mouse.move(...from);
    await page.mouse.down();
    // A hand is never quite straight: it drifts over the rows' own words on the way.
    for (let i = 1; i <= 16; i++) {
      await page.mouse.move(from[0] - 220 * Math.sin((Math.PI * i) / 16), from[1] + ((to[1] - from[1]) * i) / 16);
      await sleep(16);
    }
    const held = await look();
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `${ENGINE}-${view.id}-held${DIST ? "-before" : ""}.png`) });
    }
    check(`${view.id}: held, all six rows are lit`, held.swept === 6, held);
    check(`${view.id}: held, no words are selected`, held.selected === "", held);
    await page.mouse.up();
    const answered = () => rows(world.hub, "integration_access_request").filter((r) => s.requests.includes(r.id) && (r.state ?? "open") === "open").length === 0 && rows(world.hub, "ask").filter((a) => a.thread === s.thread && a.state === "open").length === 0;
    const all = await until("the answers", answered, 8_000).catch(() => false);
    check(`${view.id}: let go, the three requests and the three asks are approved`, all, { requests: rows(world.hub, "integration_access_request").filter((r) => s.requests.includes(r.id)).map((r) => r.state ?? "open"), asks: rows(world.hub, "ask").filter((a) => a.thread === s.thread).map((a) => a.state) });
    const after = await look();
    check(`${view.id}: after it, nothing is selected or lit`, after.selected === "" && after.swept === 0, after);
  } finally {
    await ctx.close();
  }
}

let world = null;
let browser = null;
let code = 0;
try {
  const dir = process.env.PLAYWRIGHT_DIR;
  const pw = dir ? createRequire(join(resolve(dir), "package.json"))("playwright") : await import("playwright-core");
  world = await startDemo();
  const studio = rows(world.hub, "node").find((n) => /studio/i.test(String(n.name))) ?? rows(world.hub, "node")[0];
  for (const id of APPS) {
    cmd(world.hub, "integration.connect", { integration_id: id, default_node: studio?.id });
    cmd(world.hub, "integration.profile_add", { integration_id: id, name: "Work", account_label: "octo-work", capability_tier: "standard" });
  }
  const { refused } = signInSeeded(HUB, world.hub);
  if (refused.length) throw new Error(`not signed in: ${refused.join("; ")}`);
  browser = await pw[ENGINE].launch();
  console.log(`${ENGINE} ${browser.version()}${DIST ? `, ${DIST}` : ""}`);
  for (const view of VIEWS) await cell(browser, world, view);
  code = bad ? 1 : 0;
} catch (e) {
  console.error(e);
  code = 2;
} finally {
  await browser?.close().catch(() => {});
  if (world) {
    world.demo.kill();
    await sleep(1500);
    rmSync(world.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
process.exit(code);
