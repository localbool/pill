// Pictures of the Inbox's rows for looking at by eye (UI Quality Gate L3; waves/active #40957): the mark, the first title
// line, Snooze and the tick on one middle under 900px of pane, a hairline between rows, who asked beside the time under
// 640px, and an answer's pill on the ground's control, in Ink (dark) and Paper (light). Not a test: what each picture
// measured is kept in `notes.json` (each row's middles and who-to-time gap), and a step the build lacks is noted there.
// One live check exits 1: at 1194x834 an ask's who and time stand on its answer pill's middle (within 1.5px).
//
//   tablet-834x1194   a finger (coarse, no hover): the pane under 640px, three lines
//   tablet-1194x834   a finger: the pane from 640 to 899.98px, two lines
//   desktop-1440x900  a mouse: the pane from 900px, one line, unchanged
//   phone-390x844     a finger: the phone's own Inbox (MobileInbox.tsx), unchanged
//
// CHROME=… node test/inbox-align-shots.mjs <folder>     (inbox-align-<device>-<w>x<h>-<dark|light>.jpg)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { HUB, cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/inbox-align");
mkdirSync(out, { recursive: true });
const notes = [];
const measured = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const tryStep = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    notes.push(`${what}: ${String(e.message ?? e).slice(0, 300)}`);
    return null;
  }
};

// A mouse that hovers at launch (browser.mjs `hover`), so the desktop's picture is a desktop's: headless Chrome left to
// itself may have no hover, which gives a fine pointer a finger's floors. The tablet and the phone say a finger below.
const app = await openApp({ width: 1440, height: 900, hover: true });

/** Asks that print a pill, a pill and "+1", "No recommendation", an approval; notices, one with a file; an access request. */
async function seed(hub) {
  const project = app.world.projects?.[0] ?? null;
  const thread = (title, p = project) => made(cmd(hub, "thread.create", { ...(p ? { project: p } : {}), title, harness: "claude-code" })) ?? rows(hub, "thread").find((t) => t.title === title)?.id;
  const raise = (t, args) => cmd(hub, "ask.raise", args, t);
  const context = "The launch slipped a day and the release notes are ready; the team waits on the date before they send invites.";
  const launch = thread("Launch prep");
  raise(launch, { title: "Pick the launch day for the 4.2 release", context, blocking: true, parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", recommended: "fri", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }] }] });
  raise(launch, {
    title: "Plan the offsite day",
    context,
    parts: [
      { id: "venue", kind: "choice", question: "Where do we hold it?", recommended: "hall", options: [{ id: "hall", label: "The hall", consequence: "Indoors." }, { id: "park", label: "The park", consequence: "Outdoors." }] },
      { id: "food", kind: "choice", question: "Who brings the food?", recommended: "them", options: [{ id: "us", label: "We cook", consequence: "Cheaper." }, { id: "them", label: "A caterer", consequence: "Nothing to carry." }] },
    ],
  });
  raise(launch, { title: "Restart the staging worker so the new queue settings take effect before the demo tomorrow morning", context, parts: [{ kind: "approve", action: "Restart the staging worker", does: "One service, briefly.", where: "staging", undo: "Start it again." }] });
  raise(launch, { title: "Name the release", context, parts: [{ id: "name", kind: "text", question: "What do we call 4.2?" }] });
  cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: launch, text: "## Nightly build is green\n\nAll **412** tests passed on `main` in 6m 12s.", key: "align-build" }, launch);
  cmd(hub, "notice.post", { ...(project ? { project } : {}), thread: launch, text: "Backups finished.", key: "align-backups" }, launch);
  await tryStep("seed a delivered file", async () => seedDeliverables(hub));
  await tryStep("seed an access request", async () => {
    const studio = rows(hub, "node").find((x) => /studio/i.test(String(x.name))) ?? rows(hub, "node")[0];
    cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
    cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } });
    // Signed in: an unchecked profile is used by nothing, so no thread could ask for access to it (as mobile-inbox-shots).
    const signed = signInSeeded(HUB, hub);
    if (signed.refused.length) throw new Error(`not signed in: ${signed.refused.join("; ")}`);
    const work = rows(hub, "integration_profile").find((p) => p.integration_id === "github" && p.name === "Work");
    if (project && work) cmd(hub, "integration.set_access", { place: { kind: "project", project }, integration_id: "github", all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: work.id, max_capability_tier: "read_only" }] });
    const asker = thread("Checkout errors");
    cmd(hub, "thread.send", { thread: asker, text: "show me integrations" });
    for (let i = 0; i < 60 && !rows(hub, "integration_access_request").length; i++) await sleep(500);
    if (!rows(hub, "integration_access_request").length) throw new Error("no access request came");
  });
}

const DEVICES = [
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "tablet", size: { width: 1194, height: 834, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
];

/** Each desktop/tablet row: the middles of its mark, first title line, Snooze and tick from the row's top; who to time. */
const MEASURE = `(() => {
  const mid = (e) => { if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
  const pane = document.querySelector('.akn .akn-l');
  const rows = [...document.querySelectorAll('.main .akrl > li.akr')].filter((li) => li.getClientRects().length).map((li) => {
    const top = li.getBoundingClientRect().top;
    const ar = li.querySelector(':scope > .ar');
    const l1 = ar.querySelector(':scope > :is(.l1, .akno-w)');
    const lh = parseFloat(getComputedStyle(l1.matches('.akno-w') ? l1.firstElementChild : l1).lineHeight) || 20;
    const rel = (v) => (v == null ? null : +(v - top).toFixed(1));
    const who = ar.querySelector(':scope > .l2'), at = ar.querySelector(':scope > .akr-at');
    const w = who?.getBoundingClientRect(), a = at?.getBoundingClientRect();
    return {
      kind: li.classList.contains('akno') ? 'notice' : 'ask',
      title: l1.textContent.trim().slice(0, 32),
      h: Math.round(li.getBoundingClientRect().height),
      pi: rel(mid(ar.querySelector(':scope > .akr-pi'))),
      l1: rel(l1.getBoundingClientRect().top + lh / 2),
      snooze: rel(mid(li.querySelector(':scope > .ra button'))),
      tick: rel(mid(li.querySelector(':scope > :is(.apr, .akno-x, .akd-more)'))),
      whoAt: w && a ? { gap: +(a.left - w.right).toFixed(1), line: +Math.abs(mid(who) - mid(at)).toFixed(1), atEnd: +(ar.getBoundingClientRect().right - a.right).toFixed(1) } : null,
      // Who asked and the time against the answer's middle (they share its line from 640 to 899px of pane).
      line2: w && a && ar.querySelector(':scope > .akr-an') ? { who: +(mid(who) - mid(ar.querySelector(':scope > .akr-an'))).toFixed(1), at: +(mid(at) - mid(ar.querySelector(':scope > .akr-an'))).toFixed(1) } : null,
      over: ar.scrollWidth - ar.clientWidth,
      hairline: getComputedStyle(li, '::before').borderTopWidth,
    };
  });
  return { pane: pane ? Math.round(pane.getBoundingClientRect().width) : null, phone: !!document.querySelector('.main.mbi'), overflow: document.scrollingElement.scrollWidth - innerWidth, rows };
})()`;

try {
  await seed(app.hub);
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      const name = `inbox-align-${d.name}-${d.size.width}x${d.size.height}-${theme}`;
      await app.run(`(window.__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
      await tryStep(`${name} rows`, () => app.until(`!!document.querySelector('.main.akn li[data-ask-id], .main.mbi .mbi-r[data-ask-id]')`, 20_000));
      // Notices open under the asks (the desktop's and the tablet's list), so both kinds of row are in the picture.
      await app.run(`(() => { for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) if (!/snoozed|settled/i.test(b.closest('.gp')?.dataset.group ?? '')) b.click(); for (const b of document.querySelectorAll('.main .u-body, .main')) b.scrollTop = 0; return true; })()`);
      // Away from every row, so no hover paints one.
      if (!d.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: d.size.width - 4, y: d.size.height - 4 });
      await sleep(700);
      measured[name] = await app.run(MEASURE).catch((e) => ({ error: String(e) }));
      const v = await app.run(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 85, clip: { x: 0, y: 0, width: v.w, height: v.h, scale: 1 } });
      writeFileSync(join(out, `${name}.jpg`), Buffer.from(g.data, "base64"));
    }
  }
} finally {
  await app.close();
}
// The one live check this script makes (Step 2 review, P2 #3): in the 640 to 899px band (1194x834), an ask's who and
// time stand on its answer pill's middle, within 1.5px. A miss is noted and the script exits 1, the pictures kept.
for (const [name, m] of Object.entries(measured)) {
  if (!name.includes("1194x834")) continue;
  const asks = (m.rows ?? []).filter((r) => r.kind === "ask" && r.line2);
  if (!asks.length) notes.push(`${name}: no ask row with an answer, who and a time to measure`);
  const off = asks.filter((r) => Math.abs(r.line2.who) > 1.5 || Math.abs(r.line2.at) > 1.5);
  if (off.length) notes.push(`${name}: who or the time off the answer's middle: ${J(off.map((r) => [r.title, r.line2]))}`);
  if (!asks.length || off.length) process.exitCode = 1;
}
writeFileSync(join(out, "notes.json"), J({ notes, measured }, null, 2));
console.log(J({ notes, measured }, null, 2));
