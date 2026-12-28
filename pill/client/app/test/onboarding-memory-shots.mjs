// The setup guide's Memory step for looking at, on the real app and a real hub with the review build's samples: every
// screen of its build contract (wiki design/onboarding-memory-import/build-contract), by its number there.
//
//   CHROME=… FLOW_DIST=<review build> node test/onboarding-memory-shots.mjs <folder> [part…] [device…]
//
// The app must be a review build (`VITE_PILL_REVIEW=on npm run build`). Parts: `screens` (1 to 10 and 12 at desktop,
// tablet and phone, a finger on the two small ones, Dark and Light), `settings` (11: Settings, Memory without the
// feature and with it, its machines stood in by memory-layer.mjs), `edges` (High Contrast, right to left, the small
// windows, the keyboard on a button), `film` (Connect, this step, Import all, the next step and back; needs ffmpeg).
// None given: all of them, on every device. `manifest.json` says what each is, and what was measured wrong in it.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cmd, rows, shipped } from "./deliverables-seed.mjs";
import { withHubEnv } from "./integrations-live-node.mjs";
import { CLAUDE, CODEX, OPENCODE, folder, machine, reload, sessionsIn } from "./memory-layer.mjs";
import { studio } from "./onboarding-flow-shots.mjs";

const out = resolve(process.argv[2] ?? "shots/onboarding-memory");
const DEVICES = {
  desktop: { width: 1440, height: 900, finger: false },
  tablet: { width: 834, height: 1194, finger: true },
  phone: { width: 390, height: 844, finger: true },
};
const SMALL = { laptop: { width: 1280, height: 720, finger: false }, short: { width: 390, height: 600, finger: true } };
const asked = process.argv.slice(3);
const PARTS = ["screens", "settings", "edges", "film"];
const parts = asked.filter((x) => PARTS.includes(x));
const wants = (part) => !parts.length || parts.includes(part);
const named = asked.filter((x) => x in DEVICES);
const devices = Object.entries(DEVICES).filter(([name]) => !named.length || named.includes(name));
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const manifest = [];
const failures = [];

/** One window on the guide, and what a picture of it is taken and measured with. */
async function desk(name, d, opts = {}) {
  const size = { name, width: d.width, height: d.height };
  const s = await studio(name, { size, finger: d.finger, ...opts });
  const { app, pass } = s;
  const to = async (step) => {
    await app.run(`(__film.openOnboarding(${J(step)}), true)`);
    await wait(250);
    await pass(2600);
    await wait(150);
  };
  /** Another first run on machines like these: what is in the guide is told once a run. `steps`: how many that makes. */
  const machines = async (to_, { mac = false, step = "harnesses" } = {}) => {
    await app.run(`(__film.sampleMac({ mac: ${mac} }), __film.onboarding.memory(${J({ held: true, ...to_ })}, ${J(step)}), true)`);
    await wait(300);
    await pass(2600);
  };
  const click = async (expr, ms = 1800) => {
    if (!(await app.run(`!!${expr}`))) throw new Error(`nothing to press: ${expr}`);
    await app.run(`(${expr}.click(), true)`);
    await wait(700);
    await pass(ms);
  };
  const main = (ms) => click(`document.querySelector('.ofl-acts .onb-btn.pri')`, ms);
  const row = (n) => click(`document.querySelectorAll('.ofl-mem > li')[${n}]?.querySelector('button')`);
  const measured = () =>
    app.run(`(() => {
      const out = [];
      for (const e of document.querySelectorAll('.ofl-pane *, .ofl-bar *, .us-page *')) {
        const r = e.getBoundingClientRect();
        if (r.width > 1 && !e.closest('.onb-vh, .sr, svg, pre') && (r.left < -1 || r.right > innerWidth + 1)) out.push('past the side: ' + (e.className || e.tagName));
      }
      const on = document.querySelector('.ofl-acts .onb-btn')?.getBoundingClientRect();
      if (on && (on.top < 0 || on.bottom > innerHeight + 1)) out.push('the way on is off the screen');
      for (const e of document.querySelectorAll('.ofl-mem .nm, .ofl-mem button, .ofl-mem .ok, .ofl-fact, .ofl-kv dd')) if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push('cut: ' + e.textContent.trim());
      return [...new Set(out)];
    })()`);
  const shot = async (n, what, at, signoff = false) => {
    const file = `${String(n).padStart(2, "0")}-${what}-${at}`;
    await s.picture(file);
    const found = await measured();
    manifest.push({ screen: n, name: what, at, file: `${file}.png`, width: d.width, height: d.height, signoff, found });
    if (found.length) failures.push(`${file}: ${found.join("; ")}`);
  };
  /** The bottom of a longer page too, where it does not all fit. */
  const whole = async (n, what, at, signoff) => {
    const more = await app.run(`(() => { const e = [document.querySelector('.ofl-pane'), document.querySelector('.ofl-main')].find((e) => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY === 'auto'); if (!e) return false; e.scrollTo({ top: e.scrollHeight }); return true; })()`);
    if (!more) return;
    await wait(200);
    await pass(100);
    await shot(n, `${what}-end`, at, signoff);
    await app.run(`(document.querySelectorAll('.ofl-main, .ofl-pane').forEach((e) => e.scrollTo({ top: 0 })), true)`);
  };
  const steps = () => app.run("document.querySelectorAll('.ofl-st').length");
  return { ...s, size, to, machines, main, row, shot, whole, steps };
}
/** `f` in a window of its own; what goes wrong is said, and the rest goes on. */
async function within(name, d, theme, at, opts, f) {
  const w = await desk(name, d, opts);
  try {
    await w.app.run("localStorage.clear()").catch(() => {});
    await w.load(theme);
    await w.pass(1200);
    await f(w);
  } catch (e) {
    failures.push(`${at}: ${e?.stack ?? e}`);
    await w.picture(`FAIL-${at}`).catch(() => {});
  } finally {
    await w.app.close();
  }
}

async function screens(name, d, theme) {
  const at = `${name}-${theme}`;
  await within(name, d, theme, at, {}, async (w) => {
    await w.app.run("(__film.sampleSignIn('claude-code'), true)");
    // Five steps: the Mac Pill runs on, where the bar is at its fullest.
    await w.machines({}, { mac: true });
    if ((await w.steps()) !== 5) failures.push(`8 ${at}: ${await w.steps()} steps in the bar, not 5`);
    for (const [step, what] of [["harnesses", "connect"], ["permissions", "permissions"], ["devices", "phone"]]) {
      await w.to(step);
      await w.shot(8, `five-steps-${what}`, at, true);
    }
    await w.machines({});
    await w.to("memory");
    await w.shot(1, "none-imported", at, true);
    await w.row(1);
    await w.shot(2, "one-importing", at, true);
    await w.to("ready");
    await w.shot(9, "ready-some", at, true);
    await w.to("memory");
    for (let i = 0; i < 2; i++) await w.row(i ? 2 : 0);
    await w.shot(3, "all-importing", at);
    await w.app.run("(__film.sampleRead(), true)");
    await w.pass(600);
    await w.shot(3, "all-imported", at, true);
    await w.to("ready");
    await w.shot(9, "ready-all", at, true);
    await w.machines({});
    await w.to("ready");
    await w.shot(9, "ready-none", at, true);
    await w.to("agent");
    await w.shot(10, "agent", at);
    await w.app.run("(document.querySelector('.ofl-prompt pre').scrollTo({ top: 1e6 }), true)");
    await w.pass(100);
    await w.shot(10, "agent-end-of-prompt", at);
    await w.machines({ set: "every" });
    await w.to("memory");
    await w.shot(4, "every-kind", at, true);
    await w.whole(4, "every-kind", at, true);
    await w.machines({ set: "one" });
    await w.to("memory");
    await w.shot(5, "one-row", at, true);
    await w.machines({ set: "two" });
    await w.to("memory");
    await w.shot(6, "two-machines", at);
    await w.machines({ refuses: true });
    await w.to("memory");
    await w.main();
    await w.shot(7, "not-taken", at);
    await w.machines({});
    await w.to("memory");
    await w.main();
    await w.app.run("(__film.sampleRead('failed'), true)");
    await w.pass(600);
    await w.shot(7, "could-not-be-read", at);
    await w.app.run("(__film.sampleRead('offline'), true)");
    await w.pass(600);
    await w.shot(7, "offline", at);
    await w.machines({ set: "none" });
    for (const [step, what] of [["harnesses", "connect"], ["devices", "phone"], ["ready", "ready"]]) {
      await w.to(step);
      if ((await w.steps()) !== 3 || /past sessions|Memory/.test(await w.app.run("document.querySelector('.ofl-main').parentElement.textContent"))) failures.push(`12 ${what} ${at}: not the three steps, or a word of past sessions`);
      await w.shot(12, `no-sessions-${what}`, at);
    }
  });
}

/** Settings, Memory: as it is without the feature, and with it, on the same machines. */
async function settings(name, d) {
  const found = (node) => [
    machine([{ ...CLAUDE, sessions_extra: [folder("~/.claude-work/projects", 57, { via: "~/.claude-work" })] }, { ...CODEX, sessions_extra: [...CODEX.sessions_extra, folder("~/Library/Application Support/orca/codex-runtime-home/home/sessions", 38, { via: "Orca" })] }, OPENCODE], { node, name: "MacBook Pro" }),
  ];
  for (const [what, features] of [["before", "none,capsules"], ["after", "none,capsules,onboarding_memory_import"]]) {
    const w = await withHubEnv({ PILL_HUB_FEATURES: features }, () => desk(name, d, { calm: true }));
    try {
      shipped(w.app.hub);
      // nothing here can run: the guide would open by itself over Settings
      await w.app.run("(localStorage.setItem('pill.welcome-seen', '1'), true)");
      // the demo's own machine, by the name it has in the pictures: a source's page says whose folder it is
      const own = rows(w.app.hub, "node")[0].id;
      cmd(w.app.hub, "node.rename", { node: own, name: "MacBook Pro" });
      await sessionsIn(w.app, { machines: found(own) });
      for (const theme of ["dark", "light"]) {
        // (`film`: none of the review's own buttons over it)
        await reload(w.app, { query: `?mode=${theme === "light" ? "paper" : "ink"}&film` });
        await w.app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "memory" } }), true)`);
        await w.app.until(`document.querySelectorAll('.mmy .mmdt li .us-row').length === ${what === "before" ? 3 : 5}`, 15_000);
        await wait(900);
        await w.app.run(`(document.querySelector('.mmy .mmdt').scrollIntoView({ block: 'center' }), true)`);
        await wait(300);
        await w.shot(11, `settings-${what}`, `${name}-${theme}`, true);
      }
      if (what === "after") {
        // One imported: its own page, with a path that has a space.
        await w.app.run(`(document.querySelector('.mmy .mmdt button[aria-label="Import ChatGPT (Orca) from MacBook Pro"]').click(), true)`);
        await w.app.until(`[...document.querySelectorAll('.mmy section[data-sec-name="Imported"] .us-row')].some((r) => /Orca/.test(r.textContent))`, 15_000);
        await w.app.run(`([...document.querySelectorAll('.mmy section[data-sec-name="Imported"] .us-row')].find((r) => /Orca/.test(r.textContent)).click(), true)`);
        await w.app.until(`/#\\/settings\\/memory\\/source\\//.test(location.hash)`, 10_000);
        // (opened again by its address: what was said of the import is gone from over it)
        const hash = await w.app.run("location.hash");
        for (const theme of ["dark", "light"]) {
          await reload(w.app, { hash, query: `?mode=${theme === "light" ? "paper" : "ink"}&film` });
          await w.app.until(`[...document.querySelectorAll('.mmy .us-row')].some((r) => /orca\\/codex/.test(r.textContent))`, 15_000);
          await wait(900);
          await w.shot(11, "settings-source", `${name}-${theme}`, true);
        }
      }
    } catch (e) {
      failures.push(`11 ${what} ${name}: ${e?.stack ?? e}`);
      await w.picture(`FAIL-11-${what}-${name}`).catch(() => {});
    } finally {
      await w.app.close();
    }
  }
}

/** The keyboard brought by Tab onto a row's button, then onto the main one, each a picture. `rows`: the list it is in. */
async function byKeyboard(w, at, signoff, { list = "ofl-mem", as = "" } = {}) {
  for (const [what, there] of [["row", `document.activeElement?.closest('.${list}')`], ["main", "document.activeElement?.matches('.ofl-acts .onb-btn.pri')"]]) {
    for (let i = 0; i < 20 && !(await w.app.run(`!!(${there})`)); i++) for (const type of ["rawKeyDown", "keyUp"]) await w.app.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    if (!(await w.app.run(`!!(${there}) && document.activeElement.matches(':focus-visible') && !!document.documentElement.dataset.kbd`))) throw new Error(`Tab never came to the ${what} button`);
    await wait(200);
    await w.pass(200);
    await w.shot(1, `keyboard-on-${as}${what}`, at, signoff);
  }
}
/** High Contrast on both grounds, right to left, and the keyboard on a button; then the small windows. */
async function edges(name, d) {
  for (const ground of ["dark", "light"])
    await within(name, d, ground, `${name}-contrast-${ground}`, { forced: ground }, async (w) => {
      const at = `${name}-contrast-${ground}`;
      await w.machines({});
      await w.to("memory");
      await w.shot(1, "none-imported", at);
      if (!d.finger) await byKeyboard(w, at, false);
      await w.main();
      await w.app.run("(__film.sampleRead(), true)");
      await w.pass(600);
      await w.shot(3, "all-imported", at);
      await w.app.run("(__film.sampleRead('failed'), true)");
      await w.pass(600);
      await w.shot(7, "could-not-be-read", at);
    });
  for (const theme of ["dark", "light"]) {
    await within(name, d, theme, `${name}-rtl-${theme}`, {}, async (w) => {
      await w.app.run("(document.documentElement.dir = 'rtl', true)");
      await w.machines({ set: "every" });
      await w.to("memory");
      await w.shot(4, "every-kind", `${name}-rtl-${theme}`);
      await w.whole(4, "every-kind", `${name}-rtl-${theme}`);
    });
    if (!d.finger)
      await within(name, d, theme, `${name}-keyboard-${theme}`, {}, async (w) => {
        await w.machines({});
        await w.to("memory");
        await byKeyboard(w, `${name}-${theme}`, true);
        // and on a step every guide has: what those without this one see of it
        await w.to("ready");
        await byKeyboard(w, `${name}-${theme}`, true, { list: "ofl-kv", as: "ready-" });
      });
  }
}
async function small() {
  for (const [name, d] of Object.entries(SMALL))
    for (const theme of ["dark", "light"])
      await within(name, d, theme, `${name}-${theme}`, {}, async (w) => {
        await w.machines({ set: "every" });
        await w.to("memory");
        await w.shot(4, "every-kind", `${name}-${theme}`);
        await w.whole(4, "every-kind", `${name}-${theme}`);
      });
}

/** Connect, this step, Import all, the next step and back, a thirtieth at a time; `calm`: less motion asked for. */
async function film(name, d, theme, calm) {
  const called = `film-${name}-${theme}${calm ? "-less-motion" : ""}`;
  const dir = join(out, `.${called}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await within(name, d, theme, called, { calm, scale: 1 }, async (w) => {
    let n = 0;
    const roll = async (ms) => {
      for (let i = 0; i < Math.round((ms / 1000) * 30); i++) {
        await w.app.run("(__film.step(1000 / 60), __film.step(1000 / 60), new Promise((r) => requestAnimationFrame(() => r(true))))");
        writeFileSync(join(dir, `${String(n++).padStart(5, "0")}.jpg`), Buffer.from((await w.app.send("Page.captureScreenshot", { format: "jpeg", quality: 90, optimizeForSpeed: true })).data, "base64"));
      }
    };
    const go = async (step) => (await w.app.run(`(__film.openOnboarding(${J(step)}), true)`), await wait(150));
    await w.machines({});
    await w.to("harnesses");
    await roll(400);
    await go("memory");
    await roll(1800);
    await w.app.run(`(document.querySelector('.ofl-acts .onb-btn.pri').click(), true)`);
    await roll(200);
    await wait(700);
    await roll(1900);
    await w.app.run("(__film.sampleRead(), true)");
    await wait(100);
    await roll(700);
    await go("devices");
    await roll(1700);
    await go("memory");
    await roll(1700);
    await go("harnesses");
    await roll(1300);
    const mp4 = join(out, `${called}.mp4`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", join(dir, "%05d.jpg"), "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", mp4]);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf", `fps=3,scale=${d.width > 900 ? 420 : 200}:-2,tile=${d.width > 900 ? "5x8" : "10x4"}`, "-frames:v", "1", "-q:v", "3", join(out, `${called}-sheet.jpg`)]);
    manifest.push({ screen: "film", name: called, at: name, file: `${called}.mp4`, sheet: `${called}-sheet.jpg`, width: d.width, height: d.height, signoff: false, found: [] });
  });
  rmSync(dir, { recursive: true, force: true });
}

for (const [name, d] of devices) {
  if (wants("screens")) for (const theme of ["dark", "light"]) (await screens(name, d, theme), console.log(`shots ${name} ${theme}`));
  if (wants("settings")) (await settings(name, d), console.log(`shots settings ${name}`));
  if (wants("edges")) (await edges(name, d), console.log(`shots edges ${name}`));
  if (wants("film")) (await film(name, d, "dark", false), await film(name, d, "light", true), console.log(`film ${name}`));
}
if (wants("edges") && !named.length) (await small(), console.log("shots small windows"));
writeFileSync(join(out, "manifest.json"), J({ pictures: manifest, failures }, null, 2));
console.log(`${manifest.length} pictures, ${failures.length} with something wrong`);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
