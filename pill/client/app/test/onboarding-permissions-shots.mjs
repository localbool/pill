// The setup guide's Permissions step for looking at, on the real app and a real hub with the review build's samples:
// every screen of its build contract (wiki design/onboarding-mac-permissions/build-contract), by its number there.
//
//   CHROME=… FLOW_DIST=<review build> node test/onboarding-permissions-shots.mjs <folder> [part…]
//
// The app must be a review build (`VITE_PILL_REVIEW=on npm run build`). Parts: `screens` (1 to 13 at desktop, tablet and
// phone, Dark and Light; the two small ones are the Mac's window made narrow, so a mouse is on them), `notmac` (13 again,
// at an iPad's and a phone's with a finger), `edges` (High Contrast, right to left, and the small windows), `film`
// (Connect, this step, two allowed, Phone and back; needs ffmpeg). 14 is Places and an ask: cua-ask-shots.mjs, and
// permissions-places-shots.mjs. None given: all of them.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { studio } from "./onboarding-flow-shots.mjs";

const out = resolve(process.argv[2] ?? "shots/onboarding-permissions");
const asked = process.argv.slice(3);
const wants = (part) => !asked.length || asked.includes(part);
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const manifest = [];
const failures = [];

const MOUSE = { desktop: { width: 1440, height: 900 }, tablet: { width: 834, height: 1194 }, phone: { width: 390, height: 844 } };
const SMALL = { short: { width: 390, height: 600 }, laptop: { width: 1280, height: 720 } };
const NOTHING = { mac: true, app: true, macos: "27.2", on: [], asked: [], pressed: [], some: false, answers: true, push: "prompt", unknown: [], hint: "", fails: "", held: true };

/** One window on the guide, and what a picture of it is taken and measured with. */
async function desk(size, opts = {}) {
  const s = await studio(size.name, { size, ...opts });
  const { app, pass } = s;
  // (no past sessions: the Memory step has pictures of its own, onboarding-memory-shots.mjs)
  const sample = (to) => app.run(`(__film.sampleMemory({ set: 'none' }), __film.sampleMac(${J(to)}), true)`);
  const to = async (step) => {
    await app.run(`(__film.openOnboarding(${J(step)}), true)`);
    await wait(250);
    await pass(2600);
    await wait(150);
  };
  /** Pressed as the person does, by the name a screen reader has for it. */
  const press = async (name) => {
    const b = `[...document.querySelectorAll('.ofl-perms button')].find((b) => b.getAttribute('aria-label') === ${J(name)})`;
    if (!(await app.run(`!!${b}`))) throw new Error(`nothing to press: ${name}`);
    await app.run(`(${b}.click(), true)`);
    await wait(150);
    await pass(500);
  };
  /** What is wrong with the screen as it is laid out, in words. */
  const measured = () =>
    app.run(`(() => {
      const out = [];
      for (const e of document.querySelectorAll('.ofl-pane *, .ofl-bar *')) {
        const r = e.getBoundingClientRect();
        if (r.width > 1 && !e.closest('.onb-vh, svg, pre') && (r.left < -1 || r.right > innerWidth + 1)) out.push('past the side: ' + (e.className || e.tagName));
      }
      const on = document.querySelector('.ofl-acts .onb-btn')?.getBoundingClientRect();
      if (on && (on.top < 0 || on.bottom > innerHeight + 1)) out.push('the way on is off the screen');
      for (const e of document.querySelectorAll('.ofl-perms .nm, .ofl-perms .st2, .ofl-how, .ofl-perms button')) if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push('cut: ' + e.textContent.trim());
      return [...new Set(out)];
    })()`);
  const shot = async (n, name, at, extra = {}) => {
    const file = `${String(n).padStart(2, "0")}-${name}-${at}`;
    await s.picture(file);
    const found = await measured();
    manifest.push({ screen: n, name, at, file: `${file}.png`, width: size.width, height: size.height, found, ...extra });
    if (found.length) failures.push(`${file}: ${found.join("; ")}`);
  };
  return { ...s, sample, to, press, shot };
}

/** The bottom of a longer page too, where it does not all fit. */
async function whole(d, n, name, at) {
  const more = await d.app.run(`(() => { const e = [document.querySelector('.ofl-pane'), document.querySelector('.ofl-main')].find((e) => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY === 'auto'); if (!e) return false; e.scrollTo({ top: e.scrollHeight }); return true; })()`);
  if (!more) return;
  await wait(200);
  await d.pass(100);
  await d.shot(n, `${name}-end`, at);
  await d.app.run(`(document.querySelectorAll('.ofl-main, .ofl-pane').forEach((e) => e.scrollTo({ top: 0 })), true)`);
}

async function screens(size, theme, { finger = false } = {}) {
  const d = await desk(size, { finger });
  const at = `${size.name}-${theme}`;
  const fresh = async (more = {}) => (await d.sample({ ...NOTHING, ...more }), await d.to("welcome"), await d.to("permissions"));
  try {
    await d.app.run("localStorage.clear()").catch(() => {});
    await d.load(theme);
    await d.pass(1200);
    await fresh();
    await d.shot(1, "nothing-allowed", at);
    await whole(d, 1, "nothing-allowed", at);
    await d.press("Allow See the screen");
    await d.shot(2, "see-the-screen-asked", at);
    await d.sample({ on: ["notifications", "screen_recording"] });
    await d.pass(1600);
    await d.shot(3, "two-on", at);
    await d.sample({ on: ["notifications", "screen_recording", "accessibility", "full_disk_access"] });
    await d.pass(1600);
    await d.shot(4, "all-on", at);
    await fresh({ macos: "27.3", on: ["notifications", "screen_recording"] });
    await d.press("Allow Click and type");
    await d.shot(5, "27-3-click-and-type", at);
    await whole(d, 5, "27-3-click-and-type", at);
    await d.press("Allow Open protected files");
    await d.shot(6, "27-3-open-protected-files", at);
    await whole(d, 6, "27-3-open-protected-files", at);
    await fresh({ macos: "27.3", some: true, on: ["notifications", "screen_recording"] });
    await d.shot(7, "27-3-some-apps", at);
    await d.press("Change Click and type");
    await d.shot(7, "27-3-some-apps-change", at);
    await fresh();
    await d.press("Allow Send notifications");
    await d.shot(8, "notifications-waiting", at);
    await d.sample({ push: "denied" });
    await d.pass(400);
    await d.shot(8, "notifications-refused", at);
    await fresh({ unknown: ["screen_recording", "accessibility", "full_disk_access"] });
    await d.shot(9, "checking", at);
    await fresh({ fails: "System Settings did not open" });
    await d.press("Allow Open protected files");
    await d.shot(9, "press-failed", at);
    await fresh({ answers: false });
    await d.shot(9, "not-answering", at);
    await fresh({ asked: ["accessibility"], hint: "If it's already on in System Settings, remove it (−) and add it again (+)" });
    await d.shot(9, "stale-entry", at);
    await fresh({ app: false });
    await d.shot(10, "in-a-browser", at);
    // Ready: something runs, so its heading is the one a person finishing sees.
    await d.app.run("(__film.sampleSignIn('claude-code'), true)");
    for (const [name, on] of [["all", ["notifications", "screen_recording", "accessibility", "full_disk_access"]], ["some", ["notifications", "screen_recording"]], ["none", []]]) {
      await d.sample({ ...NOTHING, on });
      await d.to("ready");
      await d.shot(11, `ready-${name}`, at);
    }
    await d.sample({ ...NOTHING, on: ["notifications"] });
    await d.to("harnesses");
    await d.shot(12, "connect-four-steps", at);
    await d.to("devices");
    await d.shot(12, "phone-four-steps", at);
  } catch (e) {
    failures.push(`${at}: ${e?.stack ?? e}`);
    await d.picture(`FAIL-${at}`).catch(() => {});
  } finally {
    await d.app.close();
  }
}

/** Not a Mac: the guide as it was, and no word of one. */
async function notMac(size, theme, finger) {
  const d = await desk(size, { finger });
  const at = `${size.name}${finger ? "-finger" : ""}-${theme}`;
  try {
    await d.app.run("localStorage.clear()").catch(() => {});
    await d.load(theme);
    await d.pass(1200);
    // another first run, on a machine that is none: what is in the guide is told once a run
    await d.app.run("(__film.onboarding.notMac(), __film.sampleMemory({ set: 'none' }), true)");
    await wait(300);
    await d.pass(1200);
    for (const [step, name] of [["harnesses", "connect"], ["devices", "phone"], ["ready", "ready"]]) {
      await d.to(step);
      const words = await d.app.run("document.querySelector('.ofl-main').parentElement.textContent");
      const steps = await d.app.run("document.querySelectorAll('.ofl-st').length");
      if (steps !== 3 || /this Mac|Permissions/.test(words)) failures.push(`13 ${name} ${at}: ${steps} steps, or a word of the Mac's`);
      await d.shot(13, `not-a-mac-${name}`, at, { finger });
    }
  } catch (e) {
    failures.push(`13 ${at}: ${e?.stack ?? e}`);
    await d.picture(`FAIL-13-${at}`).catch(() => {});
  } finally {
    await d.app.close();
  }
}

/** High Contrast on both grounds, right to left, and the small windows. */
async function edges() {
  const run = async (size, theme, name, opts, f) => {
    const d = await desk(size, opts);
    try {
      await d.app.run("localStorage.clear()").catch(() => {});
      await d.load(theme);
      await d.pass(1200);
      await f(d, `${size.name}-${name}`);
    } catch (e) {
      failures.push(`${size.name} ${name}: ${e?.stack ?? e}`);
      await d.picture(`FAIL-${size.name}-${name}`).catch(() => {});
    } finally {
      await d.app.close();
    }
  };
  const show = async (d, more = {}) => (await d.sample({ ...NOTHING, ...more }), await d.to("permissions"));
  for (const [name, wh] of Object.entries(MOUSE)) {
    const size = { name, ...wh };
    for (const ground of ["dark", "light"])
      await run(size, ground, `contrast-${ground}`, { forced: ground }, async (d, at) => {
        await show(d);
        await d.shot(1, "nothing-allowed", at);
        await d.sample({ on: ["notifications", "screen_recording"] });
        await d.pass(1200);
        await d.shot(3, "two-on", at);
        await d.sample({ macos: "27.3" });
        await d.press("Allow Click and type");
        await d.shot(5, "27-3-click-and-type", at);
      });
    for (const theme of ["dark", "light"])
      await run(size, theme, `rtl-${theme}`, {}, async (d, at) => {
        await d.app.run("(document.documentElement.dir = 'rtl', true)");
        await show(d, { macos: "27.3", on: ["notifications", "screen_recording"] });
        await d.press("Allow Click and type");
        await d.shot(5, "27-3-click-and-type", at);
      });
  }
  for (const [name, wh] of Object.entries(SMALL))
    for (const theme of ["dark", "light"])
      await run({ name, ...wh }, theme, theme, {}, async (d, at) => {
        await show(d);
        await d.shot(1, "nothing-allowed", at);
        await whole(d, 1, "nothing-allowed", at);
        await d.sample({ macos: "27.3" });
        await d.press("Allow Open protected files");
        await d.shot(6, "27-3-open-protected-files", at);
        await whole(d, 6, "27-3-open-protected-files", at);
      });
}

/** Connect, this step, two allowed, Phone and back, a thirtieth at a time; `calm`: less motion asked for. */
async function film(size, theme, calm) {
  const d = await desk(size, { calm, scale: 1 });
  const name = `film-${size.name}-${theme}${calm ? "-less-motion" : ""}`;
  const dir = join(out, `.${name}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const roll = async (ms) => {
    for (let i = 0; i < Math.round((ms / 1000) * 30); i++) {
      await d.app.run("(__film.step(1000 / 60), __film.step(1000 / 60), new Promise((r) => requestAnimationFrame(() => r(true))))");
      writeFileSync(join(dir, `${String(n++).padStart(5, "0")}.jpg`), Buffer.from((await d.app.send("Page.captureScreenshot", { format: "jpeg", quality: 90, optimizeForSpeed: true })).data, "base64"));
    }
  };
  const go = async (step) => (await d.app.run(`(__film.openOnboarding(${J(step)}), true)`), await wait(150));
  try {
    await d.app.run("localStorage.clear()").catch(() => {});
    await d.load(theme);
    await d.pass(1200);
    await d.sample(NOTHING);
    await d.to("harnesses");
    await roll(400);
    await go("permissions");
    await roll(1800);
    for (const on of [["notifications"], ["notifications", "screen_recording"]]) {
      await d.sample({ on });
      await wait(100);
      await roll(1500);
    }
    await go("devices");
    await roll(1700);
    await go("permissions");
    await roll(1700);
    await go("harnesses");
    await roll(1300);
    const mp4 = join(out, `${name}.mp4`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", join(dir, "%05d.jpg"), "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", mp4]);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf", `fps=3,scale=${size.width > 900 ? 420 : 200}:-2,tile=${size.width > 900 ? "5x8" : "10x4"}`, "-frames:v", "1", "-q:v", "3", join(out, `${name}-sheet.jpg`)]);
    manifest.push({ screen: "film", name, at: size.name, file: `${name}.mp4`, sheet: `${name}-sheet.jpg`, width: size.width, height: size.height, found: [] });
  } catch (e) {
    failures.push(`${name}: ${e?.stack ?? e}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await d.app.close();
  }
}

for (const [name, wh] of Object.entries(MOUSE)) {
  const size = { name, ...wh };
  for (const theme of ["dark", "light"]) {
    if (wants("screens")) (await screens(size, theme), await notMac(size, theme, false));
    if (wants("notmac") && name !== "desktop") await notMac(size, theme, true);
    console.log(`shots ${name} ${theme}`);
  }
}
if (wants("edges")) (await edges(), console.log("shots edges"));
if (wants("film")) for (const [name, wh] of Object.entries(MOUSE)) (await film({ name, ...wh }, "dark", false), await film({ name, ...wh }, "light", true), console.log(`film ${name}`));
writeFileSync(join(out, "manifest.json"), J({ pictures: manifest, failures }, null, 2));
console.log(`${manifest.length} pictures, ${failures.length} with something wrong`);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
