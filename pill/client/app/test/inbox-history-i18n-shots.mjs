// Pictures of Inbox History (`#/inbox/history`) in each Chinese on the live app over the demo's hub: what the hub says in
// English of an entry (how it was answered, who raised it, an access request's name) in the app's language. A pull
// request approved, one reviewed, one asked to change, one merged, several answers in one, an access request answered,
// and entries of Hive's, the assistant's, a member's and a routine's; Desktop 1440x900 (a mouse), Tablet 834x1194 and
// Phone 390x844 (a finger), Dark and Light. `rows.json` beside them holds each picture's rows as drawn. It fails where one
// of the hub's words is drawn in English, and where a switch of language reads the list again to say its rows anew.
//   CHROME=… node test/inbox-history-i18n-shots.mjs [out dir]     (a release pill-hub and the app built, a Chinese font installed)
//
// The hub's own commands make every row but one: nothing sent to a demo hub is raised by a routine, so the notice
// titled `ROUTINE` is read as one's (its `who`) as the page takes the hub's answer.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { HUB, cmd, rows } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";
import { seedPrDeliverables } from "../demo/pr-deliverables.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/inbox-history-i18n");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROUTINE = "Weekly spend is in";
const COMMENT = "Split out the client";
const LANG = { "zh-CN": "zh-Hans", "zh-TW": "zh-Hant" };
const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
];
/** What each row must say, by a part of its title as the hub keeps it: its second line, and who raised it. */
const EXPECT = {
  "zh-CN": { pr: "已批准", review: "已在 GitHub 审查并批准，未合并", changes: `已要求更改：${COMMENT}`, merged: "已在 GitHub 合并（7c1d9ab，压缩并合并）", several: "已批准；Harbor Hall；已拒绝", access: "已允许一次", home: "助手", member: "成员", routine: "自动化" },
  "zh-TW": { pr: "已核准", review: "已在 GitHub 審查並核准，未合併", changes: `已要求變更：${COMMENT}`, merged: "已在 GitHub 合併（7c1d9ab，壓縮並合併）", several: "已核准；Harbor Hall；已拒絕", access: "已允許一次", home: "助理", member: "成員", routine: "自動化" },
};

process.env.PILL_DEMO_HUB_ENV ??= J({ PILL_HUB_FEATURES: "inbox_history,i18n_chinese" });
const app = await openApp({ width: 1440, height: 900 });
const drawn = {};
const wrong = [];

/** Oldest first, so the ones to look at stand at the top. */
async function seed(hub) {
  const project = app.world.projects?.[0] ?? rows(hub, "project")[0].id;
  const thread = (title, where) => {
    cmd(hub, "thread.create", { project: where, title, harness: "claude-code" });
    return rows(hub, "thread").find((t) => t.title === title).id;
  };
  const answer = (ask, part, value, through = "web") => cmd(hub, "ask.answer", { ask, part, value, note: "", through });
  const raise = (by, title, parts) => {
    cmd(hub, "ask.raise", { thread: by, title, context: "The spring launch is on the 14th.", parts }, by);
    return rows(hub, "ask").find((a) => a.title === title).id;
  };
  const approve = (id, action) => ({ id, kind: "approve", action, does: `${action}.`, where: "Print shop", undo: "Cancel within a day." });

  const errands = thread("Errands", null);
  const launch = thread("Spring launch planning", project);
  const pr = seedPrDeliverables(hub, { log: console.log });

  cmd(hub, "notice.post", { project, text: "Venue walkthrough booked\n\nThursday at 10 with the events team.", key: "ihz-member" });
  const renew = raise(errands, "Renew the domain for two years", [approve("renew", "Renew the domain")]);
  answer(renew, "renew", { kind: "yes" });
  cmd(hub, "notice.post", { project, thread: launch, text: `${ROUTINE}\n\nUnder budget in both regions.`, key: "ihz-routine" }, launch);

  // An access request, as inbox-history-shots.mjs has it: a thread asks for GitHub, and the member allows it once.
  const studio = rows(hub, "node").find((x) => /studio/i.test(String(x.name))) ?? rows(hub, "node")[0];
  cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
  cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } });
  const signed = signInSeeded(HUB, hub);
  if (signed.refused.length) throw new Error(`not signed in: ${signed.refused.join("; ")}`);
  const work = rows(hub, "integration_profile").find((p) => p.integration_id === "github" && p.name === "Work");
  cmd(hub, "integration.set_access", { place: { kind: "project", project }, integration_id: "github", all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: work.id, max_capability_tier: "read_only" }] });
  cmd(hub, "thread.send", { thread: thread("Checkout errors", project), text: "show me integrations" });
  for (let i = 0; i < 60 && !rows(hub, "integration_access_request").length; i++) await sleep(500);
  const request = rows(hub, "integration_access_request")[0];
  if (!request) throw new Error("no access request came");
  cmd(hub, "integration.resolve_access_request", { request: request.id, decision: "allow_once" });

  const several = raise(errands, "Settle the launch evening", [
    approve("print", "Order 500 posters"),
    { id: "venue", kind: "choice", question: "Where do we hold it?", options: [{ id: "harbor", label: "Harbor Hall", consequence: "Holds 400." }, { id: "loft", label: "The Loft", consequence: "Holds 180." }] },
    approve("band", "Book the band"),
  ]);
  answer(several, "print", { kind: "yes" });
  answer(several, "venue", { kind: "chosen", options: ["harbor"] });
  answer(several, "band", { kind: "no" });
  // As the hub settles what was done on a pull request where another action was asked for (`settlement`): merged where a
  // review was, changes requested and a review where a merge was; then the approval reported. What was done comes by its
  // `pr_` way, by which the hub knows the words for its own (`forge_worded`).
  const pull = (action, target, outward_kind) => ({ id: "pr", kind: "preflight_approval", category: "pull_request", action, target, undo: "Undo it on GitHub", outward_kind });
  const merged = raise(pr.thread, "Review northwind/ledger #97", [pull("Review pull request", "northwind/ledger #97", "pr_approve")]);
  answer(merged, "pr", { kind: "text", text: "Merged on GitHub (7c1d9ab) via squash" }, "pr_merge");
  const changes = raise(pr.thread, "Merge northwind/courier #221", [pull("Merge pull request", "northwind/courier #221", "pr_merge")]);
  answer(changes, "pr", { kind: "text", text: `Changes requested: ${COMMENT}` }, "pr_request_changes");
  answer(pr.review, "pr", { kind: "text", text: "Approved as a review on GitHub; not merged" }, "pr_approve");
  answer(pr.ask, "pr", { kind: "yes" });
  const title = (id) => rows(hub, "ask").find((a) => a.id === id).title;
  return { pr: title(pr.ask), review: title(pr.review), changes: title(changes), merged: title(merged), several: "Settle the launch evening", home: "Renew the domain for two years", member: "Venue walkthrough booked", routine: ROUTINE };
}

/** Every row drawn: its title, second line, who raised it and how it stands. */
const ROWS = `[...document.querySelectorAll('.main.ih .ih-row')].map((r) => { const say = (s) => r.querySelector(s)?.textContent.trim() ?? ''; return { id: r.dataset.entry, kind: r.dataset.kind, title: say('.ih-title'), preview: say('.ih-pv'), who: say('.ih-who'), state: say('.ih-status') }; })`;
const HUBS_OWN = /^(?:Approved|Merged|Declined|Signed off|Secret saved|Given|Yes|No|Always allowed|Default model|Granted|Allowed once|Denied|Changes requested|\d+ files?)(?:$|[;:])|^(?:Approved as a review|Merged) on /;

try {
  const titles = await seed(app.hub);
  // The page's reads of the list are counted, and the one notice read as a routine's.
  const watch = `(() => {
    const e = window.__pill.the(), own = e.read;
    window.__ihReads = 0;
    e.read = (n, ...a) => { const got = own.call(e, n, ...a); if (n !== 'inbox.history') return got; window.__ihReads++; return got.then((p) => ({ ...p, entries: p.entries.map((x) => (x.title === ${J(ROUTINE)} ? { ...x, who: 'Routine' } : x)) })); };
    return true;
  })()`;
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setScrollbarsHidden", { hidden: d.touch });
    for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
      cmd(app.hub, "member.set_ui_prefs", { locale: "en" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp && document.documentElement.lang === 'en'`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      await app.run(watch);
      await app.run(`(window.__pill.go({ project: null, screen: { kind: 'needs', history: true } }), true)`);
      await app.until(`document.querySelectorAll('.main.ih .ih-row').length > 6 && document.querySelector('#ih-list').getAttribute('aria-busy') !== 'true'`, 20_000);
      await sleep(600);
      const english = await app.run(ROWS);
      if (!english.some((r) => r.preview === "Approved")) wrong.push(`${d.name}-${theme} en: no Approved to say`);
      for (const locale of ["zh-CN", "zh-TW"]) {
        const tag = `${d.name}-${locale}-${theme}`;
        const reads = await app.run("window.__ihReads");
        cmd(app.hub, "member.set_ui_prefs", { locale });
        await app.until(`document.documentElement.lang === ${J(LANG[locale])}`, 20_000);
        await sleep(700);
        const now = await app.run(ROWS);
        const again = (await app.run("window.__ihReads")) - reads;
        if (again) wrong.push(`${tag}: the switch read the list ${again} times`);
        drawn[tag] = now;
        const want = EXPECT[locale];
        const at = (title) => now.find((r) => r.title === title) ?? { preview: "", who: "" };
        for (const k of ["pr", "review", "changes", "merged", "several"]) if (at(titles[k]).preview !== want[k]) wrong.push(`${tag} ${k}: ${J(at(titles[k]))}`);
        const access = now.find((r) => r.kind === "access_request");
        if (!access?.preview.startsWith(want.access)) wrong.push(`${tag} access: ${J(access)}`);
        for (const k of ["home", "member", "routine"]) if (!at(titles[k]).who.endsWith(want[k])) wrong.push(`${tag} ${k}: ${J(at(titles[k]))}`);
        for (const r of now) if (HUBS_OWN.test(r.preview) || /(?:^|，)(?:Assistant|Routine|Member|Outside)$/.test(r.who)) wrong.push(`${tag}: in English ${J(r)}`);
        const over = await app.run("document.scrollingElement.scrollWidth - innerWidth");
        if (over > 0) wrong.push(`${tag}: ${over}px sideways`);
        await app.shot(join(out, `${tag}.png`));
      }
    }
  }
} finally {
  await app.close();
  writeFileSync(join(out, "rows.json"), J({ wrong, drawn }, null, 1));
}
console.log(J({ pictures: Object.keys(drawn).length, wrong, rows: drawn["desktop-zh-CN-dark"], tw: drawn["phone-zh-TW-light"] }, null, 1));
if (wrong.length || Object.keys(drawn).length !== 12) process.exitCode = 1;
