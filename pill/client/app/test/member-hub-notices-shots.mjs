// Pictures of who a notice is from in the Inbox (UI Quality Gate L2/L3; itm_01M9KXY0DSBW02J07XVVF5X9NW): the hub's own
// notice for the member (`for_member`, read "Pill") and a member's notice (read "A member") beside an agent's, in the
// Inbox's rows and open in the shared sheet (`NoticeDetailSheet`). Every device reads its sender through
// `useNoticeFrom`, so the desktop, the tablet and the phone say the same. Not a test: a step the build lacks is noted
// and its picture taken as the screen stands; what each picture read is kept in `notes.json`.
//
//   Desktop 1440x900 (a mouse), Tablet 834x1194 and Phone 390x844 (a finger: coarse, no hover), Ink and Paper:
//     1  Home Inbox, Notices: the hub's for the member, a member's, an agent's
//     2  the hub's notice open in its sheet ("Pill")
//     3  the member's notice open in its sheet ("A member")
//
// CHROME=… node test/member-hub-notices-shots.mjs <folder>
//   SHOT_DEVICES (desktop,tablet,phone) and SHOT_MODES (dark,light) take a part of the set.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/member-hub-notices");
mkdirSync(out, { recursive: true });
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

const RULE_WORDS = "Writing to people outside is fine";
const HUB_WORDS = `A standing approval was used: ${RULE_WORDS}`;
const MEMBER_WORDS = "Office closed Friday";
const AGENT_WORDS = "Nightly build is green";

async function seed(hub) {
  const project = app.world.projects?.[0] ?? null;
  const at = project ? { project } : {};
  const launch = made(cmd(hub, "thread.create", { ...at, title: "Launch prep", harness: "claude-code" })) ?? rows(hub, "thread").find((t) => t.title === "Launch prep")?.id;
  // An agent's, oldest, so the two under test lead the list.
  await tryStep("an agent's notice", () => cmd(hub, "notice.post", { ...at, thread: launch, text: `## ${AGENT_WORDS}\n\nAll **412** tests passed on \`main\` in 6m 12s.`, key: "mhn-agent" }, launch));
  // A member's: the owner's own words, posted from their seat.
  await tryStep("a member's notice", () => cmd(hub, "notice.post", { ...at, text: `${MEMBER_WORDS}\n\nThe team is out for the holiday; nothing ships until Monday.`, key: "mhn-member" }));
  // The hub's for the member, as the record writes it: the member's standing approval for writing outside, told of on
  // each use (`notice_after_use`), used by a thread's `channel.send` to a contact (demo/seed.mjs's iMessage line and
  // Jordan Lee) — `rule.used` posts `rule-use:<rule>:<seq>` as the hub, `for_member`.
  await tryStep("the hub's notice for the member", () => {
    cmd(hub, "rule.add", { scope: { kind: "workspace" }, text: RULE_WORDS, kind: { kind: "standing", standing: { gate: "outside", notice_after_use: true } } });
    // The send that uses it: the owner's assistant thread writes for the member with no role and, outside projects,
    // decides no gate alone (`derive::gate_decision`), so the standing approval covers it.
    const out = { channel: "iMessage", to: "Jordan Lee", messages: ["Running ten minutes late, see you at 6."] };
    let assistant = null;
    try {
      assistant = rows(hub, "workspace")[0]?.assistant_thread ?? null;
    } catch (e) {
      notes.push(`the workspace row: ${String(e.message ?? e).slice(0, 200)}`);
    }
    const said = (o) => (notes.push(`${measured.seededBy}'s send: ${J(o?.result?.output ?? o).slice(0, 300)}`), o);
    if (assistant) {
      try {
        measured.seededBy = "assistant";
        const o = said(cmd(hub, "channel.send", out, assistant));
        if (rows(hub, "notice").some((n) => n.from?.kind === "hub" && n.for_member === true)) return o;
      } catch (e) {
        notes.push(`the assistant's send: ${String(e.message ?? e).slice(0, 300)}`);
      }
    } else notes.push("no assistant thread");
    // Else the project's discussion (`Launch prep`, started by the member, so in the project's Hive role): the member
    // lets that role write outside (`drafts_outward`, a member's alone to set); the project's `outside` gate is asked
    // by default (`default_gates`), so no thread decides it alone and the standing approval is what lets it go.
    if (!project || !launch) throw new Error("no project discussion to send from");
    measured.seededBy = "hive role";
    const role = rows(hub, "thread").find((x) => x.id === launch)?.role;
    if (!role) throw new Error("the project's discussion has no role");
    cmd(hub, "role.update", { role, drafts_outward: true });
    return said(cmd(hub, "channel.send", out, launch));
  });
  const ns = rows(hub, "notice");
  measured.seeded = ns.map((n) => ({ from: n.from?.kind, for_member: n.for_member === true, past: !!n.past, lead: String(n.text).slice(0, 40) }));
  if (!ns.some((n) => n.from?.kind === "hub" && n.for_member === true && !n.past)) throw new Error(`no hub notice for the member was seeded: ${J(notes)}`);
  return { project };
}

const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
];

/** Who each notice row and the open sheet say it is from, and whether anything spills. */
const MEASURE = `(() => {
  const rowsOf = [...document.querySelectorAll('.main li[data-notice-id]')].map((li) => ({
    lead: (li.querySelector('.akno-t, .mbi-t')?.textContent ?? '').trim().slice(0, 48),
    who: (li.querySelector('.akr-who, .mbi-who')?.textContent ?? '').trim(),
  }));
  const sheet = document.querySelector('.u-sheet.mbi-sheet');
  return {
    phone: !!document.querySelector('.main.mbi'),
    rows: rowsOf,
    sheet: sheet ? { head: sheet.querySelector('.u-sheet-h')?.textContent?.trim()?.slice(0, 60) ?? null, who: sheet.querySelector('.mbi-who')?.textContent?.trim() ?? null } : null,
    overflow: document.scrollingElement.scrollWidth - innerWidth,
  };
})()`;

try {
  await seed(app.hub);
  const shot = async (name) => {
    await sleep(500);
    measured[name] = await app.run(MEASURE).catch((e) => ({ error: String(e) }));
    await app.shot(join(out, `${name}.png`));
  };
  const go = async (project, screen = { kind: "needs" }) => {
    await app.run(`(window.__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
    await sleep(700);
  };
  const closeSheet = async () => {
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
    await sleep(400);
  };
  for (const d of DEVICES) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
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
      const phone = d.name === "phone";
      const list = phone ? ".main.mbi li.mbi-no" : ".main.akn li[data-notice-id]";
      const face = phone ? ".mbi-face" : ".akno-face";
      await tryStep(`${tag} notices`, async () => {
        if (phone) await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices')?.click(), true)`);
        await app.until(`[...document.querySelectorAll(${J(list)})].some((li) => li.textContent.includes(${J(HUB_WORDS.slice(0, 24))}))`, 20_000);
        if (!phone) await app.run(`(document.querySelector('.main.akn .gp[data-group=notices]')?.scrollIntoView({ block: 'start' }), true)`);
      });
      await shot(`${tag}-1-inbox-notices`);
      for (const [scene, words] of [
        ["2-sheet-hub", HUB_WORDS.slice(0, 24)],
        ["3-sheet-member", MEMBER_WORDS],
      ]) {
        await tryStep(`${tag} ${scene}`, async () => {
          await app.run(`[...document.querySelectorAll(${J(`${list} > ${face}`)})].find((f) => f.textContent.includes(${J(words)})).click()`);
          await app.until(`!!document.querySelector('.u-sheet.mbi-sheet .mbi-who')`, 10_000);
          await sleep(400);
        });
        await shot(`${tag}-${scene}`);
        await closeSheet();
      }
    }
  }
} finally {
  await app.close();
}
// Each picture shows what it is for: the hub's row reads Pill, the member's A member, and each sheet its sender.
const missed = [];
for (const [name, m] of Object.entries(measured)) {
  if (name === "seeded" || !m?.rows) continue;
  const row = (words) => m.rows.find((r) => r.lead.includes(words.slice(0, 24)));
  if (!/(^|, )Pill$/.test(row(HUB_WORDS)?.who ?? "")) missed.push(`${name}: the hub's row reads ${J(row(HUB_WORDS)?.who)}`);
  if (!/(^|, )A member$/.test(row(MEMBER_WORDS)?.who ?? "")) missed.push(`${name}: the member's row reads ${J(row(MEMBER_WORDS)?.who)}`);
  if (name.endsWith("sheet-hub") && !/(^|, )Pill$/.test(m.sheet?.who ?? "")) missed.push(`${name}: the sheet reads ${J(m.sheet?.who)}`);
  if (name.endsWith("sheet-member") && !/(^|, )A member$/.test(m.sheet?.who ?? "")) missed.push(`${name}: the sheet reads ${J(m.sheet?.who)}`);
}
writeFileSync(join(out, "notes.json"), J({ notes, missed, measured }, null, 2));
console.log(J({ notes, missed, measured }, null, 2));
if (missed.length) process.exit(1);
