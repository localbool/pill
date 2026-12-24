// Pictures of the phone's own Inbox (MobileInbox.tsx; owner, 16 Dec 2026) for looking at by eye (UI Quality Gate L3),
// and the desktop's and the tablet's Inbox beside them, unchanged. Not a test: a step the build lacks is noted and its
// picture taken as the screen stands; what each picture measured is kept in `notes.json`.
//
//   Phone 390x844, a finger (coarse, no hover), Ink (dark) and Paper (light):
//     1a  Home Inbox, Asks: Access requests, Blocking, Non-blocking (a tick, a why), the folds closed
//     1b  the same scrolled to its foot: the Snoozed and Settled folds, closed
//     1c  Snoozed and Settled opened, scrolled to the foot (a Settled row's More)
//     2   Home Inbox, Notices: a notice that delivers a file (its line), plain ones, Clear all at the tabs' end
//     3   a plain notice open in its sheet
//     3b  a notice whose first line runs past 120 characters: cut once in the head, the rest in the body
//     3c  a notice whose first line carries a link: the link in the head, where it opens
//     4   a project's own Inbox, with Back
//     5   Home Inbox as a root screen, with no Back
//     6   a project with nothing in its Inbox: each tab empty, no action at the tabs' end
//   A small phone 375x667: 1a, 2, 4, 5 and 6.
//   A phone picture fails the run when the bar holds more than History's clock, a pushed bar's name, alone in it, is off its middle,
//   or a tab's action is under 44px, off the tabs' line or up against the tabs.
//   Tablet 834x1194 (a finger) and desktop 1440x900 (a mouse), Ink and Paper: the Inbox as it was.
//
// CHROME=… node test/mobile-inbox-shots.mjs <folder>
//   SHOT_JPEG=1 also keeps a small JPEG of each, for sending on (the phone at 1.5x, the others at 1x; SHOT_JPEG_Q its
//   quality, 55). SHOT_DEVICES (phone,tablet,desktop) and SHOT_MODES (dark,light) take a part of the set.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { HUB, cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const J = JSON.stringify;
// The demo's hub is told to offer Inbox History by name (`features.ts`), so it is there at whatever stage it is.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "inbox_history" });
const out = resolve(process.argv[2] ?? "shots/mobile-inbox");
mkdirSync(out, { recursive: true });
const JPEG = process.env.SHOT_JPEG === "1";
const JPEG_Q = Number(process.env.SHOT_JPEG_Q ?? 55);
const only = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = only(process.env.SHOT_DEVICES);
const ONLY_MODES = only(process.env.SHOT_MODES);
const notes = [];
const measured = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;

const app = await openApp({ width: 1440, height: 900 });
const tryStep = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    notes.push(`${what}: ${String(e.message ?? e).slice(0, 300)}`);
    return null;
  }
};

/** What the Inbox needs to show every state: asks of each kind, Snoozed, Settled, an access request, notices. */
async function seed(hub) {
  const project = app.world.projects?.[0] ?? null;
  const thread = (title, p = project) => {
    const id = made(cmd(hub, "thread.create", { ...(p ? { project: p } : {}), title, harness: "claude-code" }));
    return id ?? rows(hub, "thread").find((t) => t.title === title)?.id;
  };
  const raise = (t, args) => cmd(hub, "ask.raise", args, t);
  const launch = thread("Launch prep");
  const context = "The launch slipped a day and the release notes are ready; the team waits on the date before they send invites.";
  raise(launch, { title: "Pick the launch day for the 4.2 release", context, blocking: true, parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", recommended: "fri", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }] }] });
  raise(launch, { title: "Restart the staging worker so the new queue settings take effect before the demo tomorrow morning", context, parts: [{ kind: "approve", action: "Restart the staging worker", does: "One service, briefly.", where: "staging", undo: "Start it again." }] });
  raise(launch, { title: "Name the release", context, parts: [{ id: "name", kind: "text", question: "What do we call 4.2?" }] });
  // Snoozed: a thread put to sleep for a week, its ask with it.
  const nap = thread("Vendor follow-up");
  raise(nap, { title: "Send the signed contract back to the venue", context, parts: [{ kind: "approve", action: "Send the contract", does: "Emails the signed copy.", where: "Email", undo: "Cannot be unsent." }] });
  cmd(hub, "thread.snooze", { thread: nap, until: Date.now() + 7 * 86_400_000 });
  // Settled: proposals the record keeps when their thread is settled.
  const done = thread("Press kit");
  for (const title of ["Press kit ready", "Photos ready"]) cmd(hub, "outcome.propose", { title }, done);
  cmd(hub, "thread.archive", { thread: done });
  // Notices: a plain one with markdown (a heading, bold, code, a link), a one-liner, one at Home; and one that delivers a
  // file (deliverables-seed.mjs).
  // The oldest two, so the list's first rows stay the everyday ones: a long first line, and one with a link.
  cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: launch, text: "The migration of every nightly export to the new cold-storage bucket in the second region finished overnight without a single failure across all shards\n\nNothing else to do; the old bucket stays read-only for ninety days.", key: "mbi-long" }, launch);
  cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: launch, text: "PR ready: [#4821 Faster cold starts](https://example.com/pr/4821)\n\nReview it before noon; the deploy waits on it.", key: "mbi-link" }, launch);
  cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: launch, text: "## Nightly build is green\n\nAll **412** tests passed on `main` in 6m 12s. [See the run](https://example.com/runs/412) for the slow ones.", key: "mbi-build" }, launch);
  cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: launch, text: "Backups finished.", key: "mbi-backups" }, launch);
  const home = thread("Errands", null);
  cmd(hub, "notice.post", { thread: home, text: "**Dinner** is booked for Friday at 8, table for four. The confirmation is in your email.", key: "mbi-home" }, home);
  await tryStep("seed a delivered file", async () => seedDeliverables(hub));
  // An integration access request: a thread in the project asks to use GitHub (demo/run.mjs, "show me integrations").
  await tryStep("seed an access request", async () => {
    const studio = rows(hub, "node").find((x) => /studio/i.test(String(x.name))) ?? rows(hub, "node")[0];
    cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
    cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } });
    // Signed in: an unchecked profile is used by nothing, so no thread could ask for access to it (itm_01MA7KBN3MNKNZXSTJW38FBPSA).
    const signed = signInSeeded(HUB, hub);
    if (signed.refused.length) throw new Error(`not signed in: ${signed.refused.join("; ")}`);
    const work = rows(hub, "integration_profile").find((p) => p.integration_id === "github" && p.name === "Work");
    if (project && work) cmd(hub, "integration.set_access", { place: { kind: "project", project }, integration_id: "github", all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: work.id, max_capability_tier: "read_only" }] });
    const asker = thread("Checkout errors");
    cmd(hub, "thread.send", { thread: asker, text: "show me integrations" });
    for (let i = 0; i < 60 && !rows(hub, "integration_access_request").length; i++) await sleep(500);
    if (!rows(hub, "integration_access_request").length) throw new Error("no access request came");
  });
  // A project with nothing in its Inbox.
  const bare = made(cmd(hub, "project.create", { name: "Quiet project" })) ?? rows(hub, "project").find((p) => p.name === "Quiet project")?.id;
  return { project, bare };
}

const DEVICES = [
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
  { name: "phone-small", size: { width: 375, height: 667, deviceScaleFactor: 2, mobile: true }, touch: true, small: true },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
];

/** What a picture shows, measured: the bar, the tabs and their counts against the Dock's, targets, overflow. */
const MEASURE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
  const shown = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const root = document.querySelector('.main.mbi');
  const dockN = [...document.querySelectorAll('.u-dock button')].find((b) => /Inbox/.test(b.textContent))?.querySelector('.u-dock-n')?.textContent ?? null;
  const targets = root ? [...root.querySelectorAll('button, [role=tab]')].filter(shown).filter((b) => !b.closest('.ra') && !b.matches('.mbi-dx')).map((b) => ({ k: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 24), s: r(b) })).filter((x) => x.s[0] < 44 || x.s[1] < 44) : [];
  return {
    hash: location.hash,
    phone: !!root,
    h1: document.querySelector('.main h1')?.textContent?.trim() ?? null,
    back: !!document.querySelector('.main.mbi .u-bar-back'),
    combined: !!document.querySelector('.main.mbi h1 .np'),
    tabs: root ? [...root.querySelectorAll('[role=tab]')].map((t) => ({ t: t.querySelector('.mbi-tab-w')?.textContent, n: t.querySelector('.mbi-tab-n')?.textContent, on: t.getAttribute('aria-selected'), s: r(t) })) : null,
    dock: dockN,
    // The head: the bar's tools (History's clock alone), a pushed bar's name against its middle, and the picked tab's
    // action on the tabs' line, clear of the tabs.
    head: root ? (() => {
      const h1 = root.querySelector('h1'), g = document.createRange(); g.selectNodeContents(h1); const n = g.getBoundingClientRect();
      const act = root.querySelector('.mbi-tabs > .u-btn'), a = act?.getBoundingClientRect(), t = root.querySelector('.mbi-tabl').getBoundingClientRect(), s = root.querySelector('.mbi-tabs').getBoundingClientRect();
      return { tools: [...root.querySelectorAll('.u-bar-tools button')].filter(shown).map((b) => b.getAttribute('aria-label') || b.textContent.trim()), off: root.querySelector('.u-bar-end') ? null : Math.round(n.left + n.width / 2 - innerWidth / 2),
        action: a ? { words: act.textContent.trim(), s: r(act), gap: Math.round(a.left - t.right), inLine: a.top >= s.top - 1 && a.bottom <= s.bottom + 1 } : null };
    })() : null,
    legacy: document.querySelectorAll('.main.mbi :is(.sec, .ng, .dlc-crop, .akn-card)').length,
    rows: root ? root.querySelectorAll('.mbi-r').length : document.querySelectorAll('.main li[data-ask-id], .main li[data-notice-id]').length,
    small: targets,
    overflow: document.scrollingElement.scrollWidth - innerWidth,
    sheet: document.querySelector('.u-sheet.mbi-sheet .u-sheet-h')?.textContent?.trim() ?? null,
  };
})()`;

try {
  const s = await seed(app.hub);
  const shot = async (name) => {
    await sleep(500);
    measured[name] = await app.run(MEASURE).catch((e) => ({ error: String(e) }));
    await app.shot(join(out, `${name}.png`));
    if (JPEG) {
      const v = await app.run(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
      const scale = (v.w <= 600 ? 1.5 : 1) / v.dpr;
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: JPEG_Q, clip: { x: 0, y: 0, width: v.w, height: v.h, scale } });
      writeFileSync(join(out, `${name}.jpg`), Buffer.from(g.data, "base64"));
    }
  };
  const go = async (project, screen = { kind: "needs" }) => {
    await app.run(`(window.__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
    await sleep(700);
  };
  const scrollTop = () => app.run(`(() => { for (const b of document.querySelectorAll('.main .u-body, .main')) b.scrollTop = 0; return true; })()`);
  // The phone's list scrolls on its own column (`.mbi-scroll`), under tabs that stand still.
  const scrollFoot = () => app.run(`(() => { const b = document.querySelector('.main.mbi .mbi-scroll'); if (!b) return false; b.scrollTop = b.scrollHeight; return b.scrollTop > 0 || b.scrollHeight <= b.clientHeight; })()`);
  for (const d of DEVICES) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    // A tablet's and a phone's scroll bars lie over the page and are gone at rest.
    await app.send("Emulation.setScrollbarsHidden", { hidden: d.touch });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      if (ONLY_MODES && !ONLY_MODES.has(theme)) continue;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      const tag = `${d.name}-${theme}`;
      await go(null);
      if (!d.size.mobile) {
        await tryStep(`${tag} inbox`, () => app.until(`!!document.querySelector('.main.akn li[data-ask-id]')`, 20_000));
        await shot(`${tag}-inbox`);
        continue;
      }
      await tryStep(`${tag} asks`, () => app.until(`!!document.querySelector('.main.mbi .mbi-r[data-ask-id]') && !!document.querySelector('.main.mbi [data-group=snoozed]')`, 20_000));
      await tryStep(`${tag} access request`, () => app.until(`!!document.querySelector('.main.mbi .mbi-rq')`, 10_000));
      await scrollTop();
      await shot(`${tag}-1a-home-asks`);
      const notices = async () => {
        await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
        await app.until(`!!document.querySelector('.main.mbi li.mbi-no')`, 10_000);
        await app.until(`(document.querySelector('.main.mbi .mbi-more')?.click(), !!document.querySelector('.main.mbi li.mbi-no > .mbi-att'))`, 10_000);
      };
      const asks = () => app.run(`(document.querySelector('.main.mbi #mbi-tab-asks')?.click(), true)`);
      // The heads alone: a project's Inbox (pushed), an empty one, and Home's as a root screen.
      const heads = async () => {
        await asks();
        if (s.project) {
          await go(s.project);
          await tryStep(`${tag} project`, () => app.until(`/\\/p\\/[^/]+\\/inbox/.test(location.hash) && !!document.querySelector('.main.mbi h1')`, 10_000));
          await scrollTop();
          await shot(`${tag}-4-project-inbox`);
        }
        if (s.bare) {
          await go(s.bare);
          await tryStep(`${tag} empty`, () => app.until(`document.querySelectorAll('.main.mbi .mbi-nil').length === 1`, 10_000));
          await shot(`${tag}-6a-empty-asks`);
          await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
          await shot(`${tag}-6b-empty-notices`);
          await asks();
        }
        await tryStep(`${tag} root`, async () => {
          await app.send("Page.navigate", { url: "about:blank" });
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/inbox` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.main.mbi .mbi-r[data-ask-id]') && !document.querySelector('.main.mbi .u-bar-back')`, 30_000);
        });
        await shot(`${tag}-5-root-inbox`);
      };
      if (d.small) {
        await tryStep(`${tag} notices`, notices);
        await shot(`${tag}-2-home-notices`);
        await heads();
        continue;
      }
      await tryStep(`${tag} folds closed`, async () => {
        if (!(await scrollFoot())) throw new Error("the list did not scroll");
      });
      await shot(`${tag}-1b-home-asks-folds`);
      await tryStep(`${tag} folds open`, async () => {
        await app.run(`(() => { for (const b of document.querySelectorAll('.main.mbi .mbi-fold[aria-expanded=false]')) b.click(); return true; })()`);
        await app.until(`!!document.querySelector('.main.mbi li.akd-st .akd-more')`, 10_000);
        await sleep(300);
        if (!(await scrollFoot())) throw new Error("the list did not scroll");
      });
      await shot(`${tag}-1c-home-asks-folds-open`);
      await scrollTop();
      await tryStep(`${tag} notices`, notices);
      await shot(`${tag}-2-home-notices`);
      await tryStep(`${tag} sheet`, async () => {
        await app.run(`[...document.querySelectorAll('.main.mbi li.mbi-no:not(.mbi-pinned) > .mbi-face')].find((f) => /Nightly build/.test(f.textContent)).click()`);
        await app.until(`!!document.querySelector('.u-sheet.mbi-sheet')`, 10_000);
        await sleep(400);
      });
      await shot(`${tag}-3-notice-sheet`);
      const closeSheet = async () => {
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
        await sleep(400);
      };
      await closeSheet();
      for (const [scene, words, ready] of [
        ["3b-notice-sheet-long", "The migration of every nightly export", "!!document.querySelector('.u-sheet.mbi-sheet .u-sheet-b .mbi-words')"],
        ["3c-notice-sheet-link", "PR ready", "!!document.querySelector('.u-sheet.mbi-sheet .u-sheet-h a')"],
      ]) {
        await tryStep(`${tag} ${scene}`, async () => {
          await app.run(`[...document.querySelectorAll('.main.mbi li.mbi-no > .mbi-face')].find((f) => f.textContent.includes(${J(words)})).click()`);
          await app.until(ready, 10_000);
          await sleep(400);
        });
        await shot(`${tag}-${scene}`);
        await closeSheet();
      }
      await heads();
    }
  }
} finally {
  await app.close();
}
const broken = [];
for (const [name, m] of Object.entries(measured)) {
  if (m?.error) broken.push(`${name}: ${m.error}`);
  if (!m?.head) continue;
  const { tools, off, action } = m.head;
  if (J(tools) !== J(["Inbox history"])) broken.push(`${name}: the bar holds ${J(tools)}`);
  if (m.back && off !== null && Math.abs(off) > 1) broken.push(`${name}: the name is ${off}px off the bar's middle`);
  if (action && (action.s[0] < 44 || action.s[1] < 44 || action.gap < 8 || !action.inLine)) broken.push(`${name}: ${J(action)}`);
  if (m.overflow > 0) broken.push(`${name}: ${m.overflow}px sideways`);
}
notes.push(...broken);
writeFileSync(join(out, "notes.json"), J({ notes, measured }, null, 2));
console.log(J({ notes, measured }, null, 2));
if (broken.length) process.exitCode = 1;
