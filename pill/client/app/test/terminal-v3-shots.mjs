// The Terminal's third wave in pictures, for the design's sign-off (wiki
// architecture/standalone-terminal/wave-3-ux-v3/design-polish-round, "Pictures to take again"): the built app on a real
// hub and a real `pill-node`, Dark and Light, at a desktop's, a tablet's and a phone's size. What the terminals show is
// what their own programs printed: a small repository's `git status`, its tests run by `npm test`.
//
//   CHROME=… node test/terminal-v3-shots.mjs [out folder]
//
// Writes `<nnn>-<name>-<theme>.png` and `index.json` (each picture's group, state and theme). A phone's own keyboard is
// not drawn: its place is left empty (the pictures with one up are taken on devices).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, liveNode, missing, sleep, withHubEnv } from "./integrations-live-node.mjs";
import { activeKey, focusPane, press, sees, sized, textOf, themed, typeLine, until } from "./terminal-page.mjs";
import { KB, KEYBOARD, WATCH, dismissed, doubleTap, faults, keyTap, panel, sides, still, tapTerminal, toDeck, toast, toasts, touch } from "./terminal-touch.mjs";

const J = JSON.stringify;
const why = missing();
if (why) throw new Error(why);
const OUT = resolve(process.argv[2] ?? "terminal-v3-shots");
mkdirSync(OUT, { recursive: true });

/** What the machine's clipboard holds: a deploy's steps, 14 lines. */
const HELD = `${["git fetch origin", "git switch main", "git pull --ff-only", "npm ci", "npm run build", "npm test", "npm version minor", "git push --follow-tags", "npm publish --dry-run", "npm publish", "git switch -c next", "npm version prerelease --preid next", "git push -u origin next", "gh pr create --fill"].join("\n")}\n`;

/** Two repositories in the machine's home, one with work under way, and a plain prompt. */
function furnish(home) {
  const put = (at, text) => (mkdirSync(dirname(join(home, at)), { recursive: true }), writeFileSync(join(home, at), text));
  const git = (repo, ...args) => execFileSync("git", ["-c", "user.name=Sam", "-c", "user.email=sam@example.com", "-c", "init.defaultBranch=main", ...args], { cwd: join(home, repo), stdio: "pipe" });
  put(".bashrc", "PS1='\\[\\e[32m\\]\\w\\[\\e[0m\\] $ '\nexport npm_config_update_notifier=false\n");
  put(".bash_profile", ". ~/.bashrc\n");
  put("orbit/package.json", `${JSON.stringify({ name: "orbit", version: "1.4.0", type: "module", scripts: { test: "node --test --test-reporter=./tools/words.js" } }, null, 2)}\n`);
  // Words alone: the marks of Node's own reporter are drawn in colour by whatever emoji face a machine has, over what follows.
  put("orbit/tools/words.js", 'const green = (t) => `\\x1b[32m${t}\\x1b[0m`;\nconst grey = (t) => `\\x1b[90m${t}\\x1b[0m`;\nexport default async function* (events) {\n  let n = 0;\n  for await (const { type, data } of events) {\n    if (type === "test:pass" && data.nesting === 0) yield `${green("pass")} ${data.name} ${grey(`${data.details.duration_ms.toFixed(1)} ms`)}\\n`, n++;\n    if (type === "test:fail") yield `FAIL ${data.name}\\n`;\n  }\n  yield `\\n${green(`${n} passed`)}\\n`;\n}\n');
  put("orbit/README.md", "# Orbit\n\nA small job queue.\n");
  put("orbit/src/queue.js", "export class Queue {\n  #jobs = [];\n  add(job) {\n    this.#jobs.push(job);\n  }\n  next() {\n    return this.#jobs.shift() ?? null;\n  }\n}\n");
  put("orbit/test/queue.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { Queue } from "../src/queue.js";\n\ntest("takes jobs in order", () => {\n  const q = new Queue();\n  q.add(1);\n  q.add(2);\n  assert.deepEqual([q.next(), q.next()], [1, 2]);\n});\ntest("an empty queue has no next", () => {\n  assert.equal(new Queue().next(), null);\n});\ntest("a job added later waits", () => {\n  const q = new Queue();\n  q.add(1);\n  q.next();\n  q.add(2);\n  assert.equal(q.next(), 2);\n});\n');
  git("orbit", "init", "-q");
  git("orbit", "add", ".");
  git("orbit", "commit", "-qm", "Take jobs in order");
  put("orbit/README.md", "# Orbit\n\nA small job queue, with retries.\n");
  put("orbit/src/queue.js", "export class Queue {\n  #jobs = [];\n  get size() {\n    return this.#jobs.length;\n  }\n  add(job) {\n    this.#jobs.push(job);\n  }\n  next() {\n    return this.#jobs.shift() ?? null;\n  }\n}\n");
  put("orbit/src/retry.js", "export const wait = (n) => Math.min(30_000, 250 * 2 ** n);\n");
  put("orbit/test/retry.test.js", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { wait } from "../src/retry.js";\n\ntest("waits twice as long each time", () => {\n  assert.deepEqual([0, 1, 2].map(wait), [250, 500, 1000]);\n});\ntest("never longer than 30 seconds", () => {\n  assert.equal(wait(20), 30_000);\n});\ntest("starts at 250 ms", () => {\n  assert.equal(wait(0), 250);\n});\n');
  put("site/index.html", "<!doctype html>\n<title>Orbit</title>\n");
  git("site", "init", "-q");
  for (const [at, words] of [["index.html", "Put the page up"], ["docs.html", "Say how to install it"], ["style.css", "Give it a face"], ["changelog.html", "List each release"]]) {
    put(`site/${at}`, at === "index.html" ? "<!doctype html>\n<title>Orbit</title>\n" : `${at}\n`);
    git("site", "add", ".");
    git("site", "commit", "-qm", words);
  }
}

const app = await withHubEnv({ PILL_HUB_FEATURES: "terminal" }, () => openApp({ width: 1440, height: 900, listen: true, webgl: true }));
let node;
const index = [];
try {
  let clip;
  node = await liveNode(app, {
    env: { DISPLAY: ":97", WAYLAND_DISPLAY: "", SHELL: "/bin/bash", GIT_CONFIG_NOSYSTEM: "1" },
    prepare: (marks) => {
      furnish(join(dirname(marks), "home"));
      clip = join(marks, "clip");
      mkdirSync(clip, { recursive: true });
      writeFileSync(join(clip, "xclip"), `#!/bin/sh\ncd '${clip}'\n[ -f fail ] && . ./fail\nexec cat held\n`);
      chmodSync(join(clip, "xclip"), 0o755);
      return [clip];
    },
  });
  const holds = () => (rmSync(join(clip, "fail"), { force: true }), writeFileSync(join(clip, "held"), HELD));
  const slow = () => writeFileSync(join(clip, "fail"), "sleep 2");
  const none = () => writeFileSync(join(clip, "fail"), "echo \"Error: Can't open display\" >&2; exit 1");
  holds();
  cmd(app.hub, "node.remote_commands_configure", { node: node.id, enabled: true });
  await app.run(WATCH);
  await app.run(KEYBOARD);
  await app.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});

  let n = 0;
  const one = async (group, name, state, theme) => {
    const file = `${String(++n).padStart(3, "0")}-${name}-${theme}.png`;
    await app.shot(join(OUT, file));
    index.push({ file, group, state, theme: theme === "dark" ? "Dark" : "Light" });
  };
  /** The page as it stands, Dark then Light. A pointer is moved off whatever it pressed. */
  const shot = async (group, name, state) => {
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 890, button: "none", buttons: 0 }).catch(() => {});
    for (const theme of ["dark", "light"]) {
      await themed(app, theme);
      await sleep(450);
      await one(group, name, state, theme);
    }
    await themed(app, "dark");
    await sleep(120);
  };
  /** As `shot`, `act` (what is over in a moment) done again for each. */
  const each = async (group, name, state, act) => {
    for (const theme of ["dark", "light"]) {
      await themed(app, theme);
      await sleep(300);
      await act();
      await one(group, name, state, theme);
      await app.until("!document.querySelector('[aria-busy=true].tm-tool, [aria-busy=true].tm-key')", 9_000);
      await until(() => toast(app), 3_000);
      await dismissed(app);
    }
    await themed(app, "dark");
  };
  const go = async (k) => {
    const [nid, id] = k.split("/");
    await app.run(`__pill.go({ project: null, screen: { kind: "terminal", node: ${J(nid)}, session: ${J(id)} } })`);
    await until(async () => (await activeKey(app)) === k && (await textOf(app, k)) !== null, 20_000);
    await sleep(300);
  };
  const open = async (folder) => {
    const had = await activeKey(app);
    await app.run(`__pill.go({ project: null, screen: { kind: "terminal", node: ${J(node.id)}, cwd: ${J(folder)} } })`);
    const k = await until(async () => ((k) => (k && k !== had && /\/.+/.test(k) ? k : null))(await app.run(`(() => { const m = /^#\\/terminal\\/([^/?]+)\\/([^/?]+)/.exec(location.hash); return m ? decodeURIComponent(m[1]) + '/' + decodeURIComponent(m[2]) : null; })()`)), 30_000);
    assert.ok(k, "a new terminal opened");
    await sees(app, /\$ $/m);
    return k;
  };
  /** The session's own work, on a screen cleared for it at the size it is shown at. */
  const work = async (short = false) => {
    await focusPane(app);
    await typeLine(app, "clear");
    await sleep(300);
    await typeLine(app, short ? "git status -sb" : "git status");
    await sees(app, /retry\.js/);
    await typeLine(app, "npm test --silent");
    await sees(app, /6 passed\s+\S+ \$ $/m);
    await sleep(400);
  };
  const phone = async (width = 390, height = 844) => {
    await sized(app, { width, height, finger: true, scale: 2 });
    await app.run(`(__kb.h = ${width > height ? KB.side : KB.up}, __kb.on = true, true)`);
    await app.until("!!document.querySelector('.tm-keys')", 10_000);
    await sleep(400);
  };
  const lowered = async () => {
    await app.run("(__kb.away(), true)");
    if ((await panel(app)) === "deck") await keyTap(app, "lower");
    await still(app);
  };
  /** The word at `text`'s start in the terminal, held. */
  const hold = async (text) => {
    const k = await activeKey(app);
    const p = await app.run(`(() => { const r = document.querySelector('.tm-view[data-active] .xterm-screen').getBoundingClientRect(), t = __pillTerminals[${J(k)}], z = t.size(), rows = t.lines().slice(t.scroll().at, t.scroll().at + z.rows), y = rows.findIndex((l) => l.includes(${J(text)})); return y < 0 ? null : { x: r.left + ((rows[y].indexOf(${J(text)}) + 2.5) * r.width) / z.cols, y: r.top + ((y + 0.5) * r.height) / z.rows }; })()`);
    assert.ok(p, `${text} is on screen`);
    await touch(app, "touchStart", p.x, p.y);
    await sleep(500);
    await touch(app, "touchEnd");
    await app.until("!!document.querySelector('.tm-pick')", 2_000);
    assert.equal(await app.run("document.querySelector('.tm-pick-n').textContent"), `${text.length} chars`, "whole words alone");
  };
  const unpick = async () => {
    await app.run("(document.querySelector('.tm-pick-x').click(), true)");
    await app.until("!document.querySelector('.tm-pick')", 2_000);
  };
  const whole = async (what) => assert.deepEqual(await faults(app), [], what);

  // ------------------------------------------------------------------ a desktop
  const DESK = "Desktop 1440 × 900";
  const orbit = await open("~/orbit");
  const site = await open("~/site");
  await typeLine(app, "clear");
  await sleep(300);
  await typeLine(app, "git log --stat --format='%h %s'");
  await sees(app, /Put the page up/);
  await go(orbit);
  await work();
  await shot(DESK, "desktop-bar", "Bar");
  const get = async () => assert.ok(await press(app, ".tm-tool", /^Get clipboard$/));
  slow();
  await each(DESK, "desktop-asking", "Asking", async () => {
    await get();
    await app.until("!!document.querySelector('.tm-tool-w[aria-busy=true]')", 1_500);
  });
  holds();
  await get();
  await toasts(app, /^Copied from Live studio 14 lines .* Paste$/);
  await sleep(500);
  await shot(DESK, "desktop-copied", "Copied");
  await dismissed(app);
  assert.ok(await press(app, ".tm-tool", /^Split$/));
  await app.until("document.querySelectorAll('.tm-panes[data-split] .tm-pane:not([hidden])').length === 2", 5_000);
  await sleep(500);
  await focusPane(app);
  await get();
  await toasts(app, /^Copied from Live studio/);
  await sleep(500);
  await shot(DESK, "desktop-split-copied", "Copied, two panes");
  await dismissed(app);
  assert.ok(await press(app, ".tm-tool", /^Split$/));
  await app.until("document.querySelectorAll('.tm-pane:not([hidden])').length === 1", 5_000);
  await go(orbit);
  none();
  await get();
  await toasts(app, /^Live studio Clipboard unavailable/);
  await sleep(500);
  await shot(DESK, "desktop-unavailable", "Unavailable");
  await dismissed(app);
  // Out and back: a machine with none is asked again on the next visit.
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  await app.until("!document.querySelector('.tm-host')", 10_000);
  await go(site);
  await go(orbit);
  holds();

  // ------------------------------------------------------------------ a phone
  const PHONE = "Phone 390 × 844";
  await phone();
  await lowered();
  await work(true);
  await lowered();
  await dismissed(app);
  await whole("at rest");
  await shot(PHONE, "phone-rest", "At rest");
  await tapTerminal(app);
  await app.until("__kb.up", 3_000);
  await still(app);
  await shot(PHONE, "phone-letters", "Letters up");
  await toDeck(app);
  for (const [set, state] of [["keys", "Keys"], ["ctrl", "Ctrl"], ["symbols", "Symbols"], ["tools", "Tools"]]) {
    await keyTap(app, `set-${set}`);
    await sleep(300);
    await whole(state);
    await shot(PHONE, `phone-${set}`, state);
  }
  await keyTap(app, "set-keys");
  await keyTap(app, "alt");
  await sleep(300);
  await shot(PHONE, "phone-alt-next", "Alt, next key");
  await keyTap(app, "alt");
  await sleep(400);
  await doubleTap(app, "alt");
  await sleep(300);
  await shot(PHONE, "phone-alt-locked", "Alt, locked");
  await lowered();
  await shot(PHONE, "phone-trigger-alt", "Trigger shows Alt");
  await toDeck(app);
  await keyTap(app, "alt");
  await hold("src/queue.js");
  await shot(PHONE, "phone-selection", "Selection bar");
  await unpick();
  slow();
  await each(PHONE, "phone-asking", "Asking", async () => {
    await keyTap(app, "get-clipboard");
    await app.until("!!document.querySelector('.tm-key[aria-busy=true]')", 1_500);
  });
  holds();
  await keyTap(app, "get-clipboard");
  await toasts(app, /^Copied from Live studio/);
  await sleep(500);
  await shot(PHONE, "phone-copied", "Copied");
  await dismissed(app);
  await app.run("(navigator.clipboard.write = navigator.clipboard.writeText = () => Promise.reject(new DOMException('no', 'NotAllowedError')), true)");
  await keyTap(app, "get-clipboard");
  await toasts(app, /^From Live studio .* Copy Paste$/);
  await sleep(500);
  await shot(PHONE, "phone-refused", "Refused by the device");
  await app.run("(delete navigator.clipboard.write, delete navigator.clipboard.writeText, true)");
  await dismissed(app);
  await lowered();

  const SIDE = "Phone 844 × 390";
  await phone(844, 390);
  await lowered();
  await work(true);
  await toDeck(app);
  for (const [set, state] of [["keys", "Keys"], ["tools", "Tools"]]) {
    await keyTap(app, `set-${set}`);
    await sleep(300);
    await whole(`on its side, ${state}`);
    await shot(SIDE, `phone-side-${set}`, `On its side, ${state}`);
  }
  await sides(app, 59);
  await keyTap(app, "set-keys");
  await sleep(500);
  await whole("on its side, a notch either side");
  await shot(SIDE, "phone-side-notch", "On its side, 59px either side for a notch");
  await sides(app, 0);
  await lowered();

  // ------------------------------------------------------------------ a tablet
  const TABLET = "Tablet 834 × 1194 and 1194 × 834";
  const wide = () => app.run("Math.round(document.querySelector('.tm-host').getBoundingClientRect().width)");
  const sidebar = async (on, from) => {
    if ((await wide()) > from !== on) return;
    await app.run("(document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', ctrlKey: true, bubbles: true, cancelable: true })), true)");
    await sleep(700);
  };
  const tablet = async (width, height) => {
    await sized(app, { width, height, finger: true, scale: 2 });
    await app.until("!!document.querySelector('.tm-keys')", 10_000);
    await sleep(500);
    await lowered();
  };
  await tablet(834, 1194);
  for (const [name, state, on] of [["open", "Sidebar open", true], ["folded", "Sidebar folded", false]]) {
    await sidebar(on, 700);
    await lowered();
    await work(on);
    await whole(`${state}, bar`);
    await shot(TABLET, `tablet-${name}-bar`, `${state}, bar`);
    if (!on) {
      await hold("src/queue.js");
      await shot(TABLET, "tablet-selection", "Selection bar");
      await unpick();
    }
    await toDeck(app);
    await keyTap(app, "set-keys");
    await sleep(300);
    await whole(`${state}, deck`);
    await shot(TABLET, `tablet-${name}-deck`, `${state}, deck`);
    await lowered();
  }
  await tablet(1194, 834);
  await sidebar(false, 1000);
  await work();
  await toDeck(app);
  assert.equal(await app.run("document.querySelector('.tm-deck').dataset.lay"), "all");
  await whole("every set at once");
  await shot(TABLET, "tablet-landscape", "Landscape, every set at once");
  await lowered();

  await phone();
  await lowered();
  await work(true);
  cmd(app.hub, "node.remote_commands_configure", { node: node.id, enabled: false });
  await app.until("document.querySelector('.tm-keys [data-k=esc]')?.getAttribute('aria-disabled') === 'true'", 15_000);
  await toDeck(app);
  await sleep(300);
  await shot(PHONE, "phone-watch-only", "Watch only");
  console.log(`${index.length} pictures in ${OUT}`);
} catch (e) {
  console.log("page:", J(await app.run("({ hash: location.hash, foot: document.querySelector('.tm-foot')?.innerText?.slice(0, 200), text: document.querySelector('.tm-view[data-active]') && Object.entries(__pillTerminals).map(([k, t]) => [k, t.text().slice(-400)]), toasts: [...document.querySelectorAll('.u-toast-item')].map((x) => x.textContent) })").catch(String)));
  await app.shot(join(OUT, "failed.png")).catch(() => {});
  throw e;
} finally {
  writeFileSync(join(OUT, "index.json"), `${JSON.stringify(index, null, 1)}\n`);
  await node?.stop().catch(() => {});
  await app.close();
}
