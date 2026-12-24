// Notifications and toasts in plain words, drawn in the app against a real hub (waves/active #41203, bugs/triage #41202):
// the owner's notice (`**Mobile Dogfood OTA `d0af229c` is live** — …`) and a second one, posted from a thread titled in
// markdown, are dismissed from the Inbox's rows one after the other: the one toast says `2 notices dismissed`, its
// subtitle `<first> and 1 more` and its Details rows each notice in words alone; one dismissed alone says `Dismissed
// “…”` under `<Thread> in <Project>`, the thread's title in words too. An ask raised in markdown while the app is in
// front (the hub's live notification, `onNotify` then `sayHere`) is said by its toast in words alone, and the thread
// snoozed from its head's More is named by the toast in words too (`snoozeSaid`), as its head and its sidebar row are. On a desktop, a
// tablet and a phone (coarse pointer), dark and light. `SHOTS_DIR=<folder>` also writes the pictures the 4-layer UI
// gate's Step 3 looks at. The pure rules are held by `notifications-markdown.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const canDrive =
  !!process.env.CHROME &&
  (() => {
    try {
      return statSync(HUB).isFile();
    } catch {
      return false;
    }
  })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const OTA = "**Mobile Dogfood OTA `d0af229c` is live** — install from https://builds.tail/pill/ (fallback: https://abdullahs-mac.tail/)";
const OTA_WORDS = "Mobile Dogfood OTA d0af229c is live — install from https://builds.tail/pill/ (fallback: https://abdullahs-mac.tail/)";
// Its link's target has parentheses in it (`notes_(draft)`): a notice's title, the Inbox sheet's own (`mobileInbox.ts`
// `plainLine`), reads it as the hub does, with no `)` left behind.
const NOTES = "## Redpill `2026.12.21` notes are **ready** — see [the draft](https://releases.pill.dev/redpill/notes_(draft))";
/** The batch line: the first title cut at a word, so how many more there are is always in view. */
const OTA_AND_MORE = "Mobile Dogfood OTA d0af229c is live — install from… and 1 more";
const NOTES_WORDS = "Redpill 2026.12.21 notes are ready — see the draft";
const THREAD = "**Release** `train`";
const THREAD_WORDS = "Release train";
const PROJECT = "Atlas launch";
const ASK = "**Ship** `d0af229c` to [Redpill](https://releases.pill.dev/redpill)?";
const ASK_WORDS = "Ship d0af229c to Redpill?";

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];
/** What no toast may hold: a mark of markdown left standing. */
const RAW = /\*\*|__|~~|`|!\[|\]\(|^\s*#/;

/** The toast with this id as drawn: its title, its subtitle, its buttons and its Details rows. */
const TOAST = (id) => `(() => {
  const el = [...document.querySelectorAll('.u-toast-item:not([data-leaving])')].find((t) => t.dataset.toast === ${J(id)});
  if (!el) return null;
  const w = (e) => (e?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  return {
    text: w(el.querySelector('.u-toast-t')), sub: w(el.querySelector('.u-toast-s')),
    acts: [...el.querySelectorAll('.u-toast-right > .u-toast-a, .u-toast-foot > button')].map((b) => w(b)),
    rows: [...el.querySelectorAll('.u-toast-det-row:not(.u-toast-det-more) .u-toast-det-row-l')].map((r) => w(r)),
    all: w(el), icon: el.querySelector('.u-toast-well use')?.getAttribute('href') ?? '',
    cut: [...el.querySelectorAll('.u-toast-s')].some((s) => s.scrollHeight > s.clientHeight + 1),
  };
})()`;
/** Drawn once it has come in (the kit's toast fades and slides in): the picture shows it, not its way in. */
const SETTLED = (id) =>
  `(() => { const t = [...document.querySelectorAll('.u-toast-item:not([data-leaving])')].find((t) => t.dataset.toast === ${J(id)}); if (!t) return false; const r = t.getBoundingClientRect(); return Number(getComputedStyle(t).opacity) > 0.99 && r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1 && !t.getAnimations({ subtree: true }).some((a) => a.playState === 'running'); })()`;
const PRESS = (id, label) =>
  `(() => { const el = [...document.querySelectorAll('.u-toast-item:not([data-leaving])')].find((t) => t.dataset.toast === ${J(id)}); const b = el && [...el.querySelectorAll('.u-toast-right > .u-toast-a, .u-toast-foot > button')].find((x) => x.textContent.replace(/\\s+/g, ' ').trim().startsWith(${J(label)})); if (!b) return false; b.click(); return true; })()`;

test("notifications and toasts say an agent's markdown in plain words, on every device, dark and light", { skip: canDrive ? false : "needs CHROME and a built pill-hub" }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { cmd, rows } = await import("./deliverables-seed.mjs");
  const shots = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : null;
  if (shots) mkdirSync(shots, { recursive: true });
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  await app.listen();
  try {
    const hub = app.hub;
    const idIn = (out, prefix) => J(out).match(new RegExp(`${prefix}_[0-9A-HJKMNP-TV-Z]{26}`))?.[0] ?? null;
    const project = idIn(cmd(hub, "project.create", { name: PROJECT }), "prj") ?? rows(hub, "project").find((p) => p.name === PROJECT)?.id;
    assert.ok(project, "the project");
    const thread = idIn(cmd(hub, "thread.create", { project, title: THREAD, harness: "claude-code" }), "thr") ?? rows(hub, "thread").find((t) => t.title === THREAD)?.id;
    assert.ok(thread, "the thread titled in markdown");
    const post = (text, tag) => {
      const out = cmd(hub, "notice.post", { text, key: `nmd-${tag}-${Date.now().toString(36)}`, project, thread }, thread);
      const id = idIn(out, "ntc") ?? rows(hub, "notice").find((n) => n.text === text)?.id;
      assert.ok(id, `the ${tag} notice posted`);
      return id;
    };
    // The thread also waits on an ask, as a working thread does: the Inbox knows a notice's thread by the asks it
    // lists (`askThreads`), and only then names it in the toast (`<Thread> in <Project>`).
    const standing = { id: "p1", kind: "approve", action: "Keep the **release** window", does: "Holds the train until Friday", where: "releases", undo: "Reopen it." };
    assert.ok(idIn(cmd(hub, "ask.raise", { title: "Hold the `train`?", context: "A standing ask, so the Inbox lists this thread.", blocking: false, parts: [standing] }, thread), "ask"), "the standing ask");
    const ota = post(OTA, "ota");
    const notes = post(NOTES, "notes");

    const shot = async (name) => {
      if (!shots) return;
      const g = await app.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(shots, `${name}.png`), Buffer.from(g.data, "base64"));
    };
    const device = async ({ width, height, touch }, theme) => {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      // In front, as a person at the screen is: the hub's live notifications are said in the app, not by the system.
      await app.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(300);
    };
    const inbox = async () => {
      await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      // The phone's Inbox has two tabs: its notices are under Notices.
      await app.until(`(() => { const tab = document.querySelector('#mbi-tab-notices'); if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click(); return !!document.querySelector('button[data-k="x-${ota}"]') && !!document.querySelector('button[data-k="x-${notes}"]'); })()`, 30_000);
      await sleep(400);
    };
    const dismiss = (id) => app.run(`(document.querySelector('button[data-k="x-${id}"]').click(), true)`);
    const undo = async () => {
      await app.run(`(document.querySelector('.u-toast-item[data-toast="notice-dismiss"]:not([data-leaving]) .u-toast-a[data-undo]').click(), true)`);
      await app.until(`!document.querySelector('.u-toast-item[data-toast="notice-dismiss"]:not([data-leaving])') && !!document.querySelector('button[data-k="x-${ota}"]') && !!document.querySelector('button[data-k="x-${notes}"]')`, 10_000);
      await sleep(300);
    };
    const plain = (t, tag) => {
      for (const words of [t.text, t.sub, ...t.rows]) assert.doesNotMatch(words, RAW, `${tag}: no markdown left standing: ${J(t)}`);
    };

    for (const theme of ["dark", "light"]) {
      for (const d of DEVICES) {
        const tag = `${d.name} ${theme}`;
        await device(d, theme);
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), d.touch, `${tag}: the pointer is ${d.touch ? "coarse" : "fine"}`);

        // One dismissed alone: its title, and its thread's, in words.
        await inbox();
        await dismiss(ota);
        await app.until(`!!(${TOAST("notice-dismiss")})?.text`, 10_000);
        const one = await app.run(TOAST("notice-dismiss"));
        assert.equal(one.text, `Dismissed “${OTA_WORDS}”`, `${tag}: one notice: ${J(one)}`);
        assert.equal(one.sub, `${THREAD_WORDS} in ${PROJECT}`, `${tag}: where it lives, in words: ${J(one)}`);
        plain(one, `${tag} one`);
        await app.until(SETTLED("notice-dismiss"), 5_000);
        await sleep(200);
        await shot(`notice-dismissed-one-${d.name}-${theme}`);

        // A second in a row: the one toast, `2 notices dismissed`, then its Details.
        await dismiss(notes);
        await app.until(`(${TOAST("notice-dismiss")})?.text === "2 notices dismissed"`, 10_000);
        const two = await app.run(TOAST("notice-dismiss"));
        assert.equal(two.sub, OTA_AND_MORE, `${tag}: the batch's subtitle in words: ${J(two)}`);
        assert.equal(two.cut, false, `${tag}: its count is in view: ${J(two)}`);
        plain(two, `${tag} two`);
        await app.until(SETTLED("notice-dismiss"), 5_000);
        await sleep(200);
        await shot(`notices-dismissed-${d.name}-${theme}`);
        assert.ok(await app.run(PRESS("notice-dismiss", "Details")), `${tag}: Details: ${J(two.acts)}`);
        await app.until(`(${TOAST("notice-dismiss")})?.rows.length === 2`, 5_000);
        const det = await app.run(TOAST("notice-dismiss"));
        assert.deepEqual(det.rows, [OTA_WORDS, NOTES_WORDS], `${tag}: Details, a notice a row, in words: ${J(det)}`);
        plain(det, `${tag} details`);
        await app.until(SETTLED("notice-dismiss"), 5_000);
        await sleep(300);
        await shot(`notices-dismissed-details-${d.name}-${theme}`);
        await undo();

        // An ask raised in markdown while the app is in front, elsewhere than where it would be answered: its toast.
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await sleep(400);
        const part = { id: "p1", kind: "approve", action: "Publish **[the build](https://x.dev/b_(1))**", does: "Puts it on the _internal_ track", where: "releases", undo: "Pull it." };
        const raised = cmd(hub, "ask.raise", { title: ASK, context: `The build passed every check (${tag}).`, blocking: true, parts: [part] }, thread);
        const ask = idIn(raised, "ask");
        assert.ok(ask, `${tag}: the ask raised: ${J(raised).slice(0, 400)}`);
        const id = `push-ask-${ask}`;
        await app.until(`!!(${TOAST(id)})?.text`, 20_000);
        const live = await app.run(TOAST(id));
        assert.equal(live.text, ASK_WORDS, `${tag}: the live toast is titled by its ask, in words: ${J(live)}`);
        // Said before the copy holds the ask, or after: an ask either way, never the tick of something done.
        assert.match(live.sub, /^(Publish the build: Puts it on the internal track|(Blocking ask|Ask)\b)/, `${tag}: what it asks under it: ${J(live)}`);
        assert.match(live.icon, /i-ask$/, `${tag}: an ask's icon: ${J(live)}`);
        assert.equal(live.acts[0], "Answer", `${tag}: Answer first: ${J(live)}`);
        plain(live, `${tag} live`);
        assert.doesNotMatch(live.all, RAW, `${tag}: nothing on the card in markdown: ${J(live)}`);
        await app.until(SETTLED(id), 5_000);
        await sleep(300);
        // Home's own row of it, in the same words (a phone's Home lists its parts under Overview).
        const row = `[...document.querySelectorAll('.gl-r[data-ask-id="${ask}"] .gl-t')].map((e) => e.textContent)[0] ?? null`;
        if (d.name !== "phone") {
          await app.until(`!!(${row})`, 10_000);
          assert.equal(await app.run(row), ASK_WORDS, `${tag}: Home's row in words`);
        }
        await shot(`live-ask-toast-${d.name}-${theme}`);
        // Out of the way of the next device's: taken back by the thread that raised it.
        try {
          cmd(hub, "ask.withdraw", { ask, note: "test" }, thread);
        } catch {}

        // The thread snoozed from its head's More: the toast names it in words; Undo puts it back for the next device.
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
        await app.until(`!!document.querySelector('.thh [aria-label=More]')`, 20_000);
        // Its head and its row in the sidebar name it as the toast does; renaming it still edits the title as written.
        assert.equal(await app.run(`document.querySelector('#th-title .th-title-tx')?.textContent`), THREAD_WORDS, `${tag}: the head in words`);
        assert.doesNotMatch(await app.run(`document.querySelector('.col')?.textContent ?? ''`), /\*\*Release/, `${tag}: no row as written`);
        await app.run(`(document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]) .u-toast-x').forEach((x) => x.click()), true)`);
        await app.until(`!document.querySelector('.u-toasts .u-toast-item')`, 10_000);
        await app.run(`document.querySelector('.thh [aria-label=More]').click()`);
        const presets = `[...document.querySelectorAll('[data-slot=menu-content]:popover-open .snzi')]`;
        await app.until(`${presets}.length > 0`, 10_000);
        await app.run(`${presets}.find((m) => m.firstElementChild.textContent === 'Snooze tomorrow morning').click()`);
        const snooze = `snooze:${thread}`;
        await app.until(`/^Snoozed until /.test((${TOAST(snooze)})?.text ?? '')`, 10_000);
        const slept = await app.run(TOAST(snooze));
        assert.equal(slept.sub, THREAD_WORDS, `${tag}: the snoozed thread in words: ${J(slept)}`);
        plain(slept, `${tag} snooze`);
        await app.until(SETTLED(snooze), 5_000);
        await sleep(200);
        await shot(`snoozed-toast-${d.name}-${theme}`);
        assert.ok(await app.run(PRESS(snooze, "Undo")), `${tag}: Undo: ${J(slept.acts)}`);
        const awake = Date.now() + 10_000;
        while (Number(rows(hub, "thread").find((t) => t.id === thread)?.snoozed_until) > Date.now()) {
          assert.ok(Date.now() < awake, `${tag}: Undo woke it`);
          await sleep(100);
        }
      }
    }
    const errors = app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text));
    assert.deepEqual(errors, [], "no errors on the console");
  } finally {
    await app.close();
  }
});
