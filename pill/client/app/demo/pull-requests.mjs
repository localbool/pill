// The Pull requests View (demo/views/pull-requests) in a demo hub, over made-up pull requests, for looking at it in the real
// app, its pictures (test/pull-requests-view-shots.mjs) and its test (test/pull-requests-view.test.mjs). It publishes the one
// `index.html` the live View is published from, then fills it as a sweep's routine does, through the hub's own program:
//
//   PILL_DEMO_HUB_ENV='{"PILL_HUB_FEATURES":"redpill,views_kit_3"}' node demo/run.mjs --port 8790 --dir /tmp/prs --lean
//   node demo/pull-requests.mjs --dir /tmp/prs [--port 8790]        (in another shell, once the first says "app: http…")
//
// Kit 3 is behind `views_kit_3`: without it the hub refuses the publish. What it makes, in the project Cobalt:
//
// - `pull-requests`: 14 pull requests of 4 repositories, each group and each state of a check among them, and one with a
//   review at work: an item the role Reviewer holds, claimed by a thread whose turn is held open for an hour, so the View's
//   agent card reads a real row. The rest of the card's states are there too: native#204's review waits for its agent,
//   ledger#77's said Approved, web#199's Changes requested, and nobody asked for web#198's. native#201 was sent with no
//   detail: opened, it says it could not be loaded.
// - `pull-requests-triage`: the sweep's triage alone (`open_prs`), with a suggested drop, an overlap and a choice made.
// - `pull-requests-new`: nothing has filled it (Connect GitHub).
// - `pull-requests-long`: names as long as real ones get: a title of 92 characters and a check of 38.
// - `pull-requests-sparse`: none open, two just merged; `pull-requests-empty`: none at all.
//
// A demo's machine runs no View's action, so the View is published without them (`view.json` has them, for a live one) and
// what each would answer is in the fixture. `publishWithActions` publishes it with all three, on a real node given to it.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, rows } from "../test/deliverables-seed.mjs";
import { TOUR_REVIEW } from "./discussionTour.mjs";

export const VIEW = resolve(dirname(fileURLToPath(import.meta.url)), "views/pull-requests");
export const HTML = readFileSync(join(VIEW, "index.html"), "utf8");
export const MANIFEST = JSON.parse(readFileSync(join(VIEW, "view.json"), "utf8"));

/** The fixture with every time moved so that its clock reads `now`. */
export function fixture(now = Date.now()) {
  const f = JSON.parse(readFileSync(join(VIEW, "fixture.json"), "utf8"));
  const by = now - f.now;
  const moved = (v, key) => {
    if (Array.isArray(v)) return v.map((x) => moved(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, moved(x, k)]));
    if ((key === "at" || key === "now") && typeof v === "number") return v + by;
    return /_at$/.test(key ?? "") && typeof v === "string" ? new Date(Date.parse(v) + by).toISOString() : v;
  };
  return moved(f);
}

/** The same people's list as other projects have it: with long names, with nothing open, and with nothing in it. */
export function densities(f) {
  const { prs, ...list } = f.pull_requests, details = f.pull_request_details;
  const TITLES = [
    "feat(exports): resume a paged export where it stopped, and say how many rows are still to go",
    "chore(deps): bump the browser driver from 1.65.2 to 1.66.0 in the tests group",
    "fix(accounts): keep a member's own language after an administrator changes the default",
    "perf(search): read the index once for every open tab instead of once a keystroke",
  ];
  const CHECKS = [["Release build (windows-latest, x86_64)", "failed", 1_284_000], ["Browser tests (ubuntu-22.04, 2 of 4)", "failed", 642_000], ["Browser tests (macos-latest, 2 of 4)", "running", 312_000], ["Analyze (javascript-typescript)", "passed", 96_000], ["Lint", "passed", 38_000]];
  const long = { pull_requests: { ...list, prs: prs.slice(0, 8).map((p, i) => ({ ...p, title: TITLES[i] ?? p.title })) }, pull_request_details: { ...details } };
  const first = long.pull_requests.prs[0], key = `${first.repo}#${first.number}@${first.head}`;
  first.checks = { failed: 2, running: 1, queued: 0, passed: 2, cancelled: 0, skipped: 0 };
  long.pull_request_details[key] = { ...details[key], checks: CHECKS.map(([name, state, ms], i) => ({ name, state, ms, url: `https://example.com/checks/long-${i}` })) };
  return { long, sparse: { pull_requests: { ...list, prs: prs.filter((p) => p.state === "merged").slice(0, 2) }, pull_request_details: details }, empty: { pull_requests: { ...list, prs: [] } } };
}

/** The first id of this kind anywhere in what the hub answered. */
const idIn = (v, prefix) => new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`).exec(JSON.stringify(v))?.[1] ?? null;
const pageOf = (hub, project, slug) => rows(hub, "sidebar_page").find((v) => v.project === project && v.slug === slug) ?? null;

/** Publishes the View under `slug` as its live one is, byte for byte, and answers its row. */
export function publish(hub, project, { slug = MANIFEST.slug, title = MANIFEST.title, html = HTML } = {}) {
  const expected_sha256 = createHash("sha256").update(html).digest("hex");
  cmd(hub, "sidebar_page.upsert", { project, slug, title, icon: MANIFEST.icon, layout: MANIFEST.layout, html, expected_sha256 });
  const row = pageOf(hub, project, slug);
  if (!row) throw new Error(`${slug}: no row after the publish`);
  return row;
}

/** Its actions as a publish takes them, each script read from its file, to run on `node` with `env` beside their token. */
export const actionsFor = (node, env = {}) => MANIFEST.actions.map(({ file, ...a }) => ({ ...a, env, script: readFileSync(join(VIEW, file), "utf8"), target_node: node }));

/**
 * Publishes the View, then its actions on `node` (a real one: the hub's preflight asks it), and answers its row; `putAway` takes
 * it off the sidebar. A live one is sent whole. Here it goes in two: with its scripts it is over the 128 KiB Linux takes as one
 * word of a command line. The hub keeps the page it has when only actions come, and checks them the same.
 */
export function publishWithActions(hub, project, node, env) {
  const slug = "pull-requests-live", was = publish(hub, project, { slug, title: "Pull requests, live" });
  cmd(hub, "sidebar_page.upsert", { project, page: was.id, actions: actionsFor(node, env) });
  const row = pageOf(hub, project, slug);
  if (row.bundle_sha256 !== was.bundle_sha256) throw new Error(`${slug}: the page changed with its actions`);
  return row;
}
export const putAway = (hub, page) => cmd(hub, "sidebar_page.archive", { page });

export function seedPullRequests(hub, { project: name = "Cobalt" } = {}) {
  const project = rows(hub, "project").find((p) => p.name === name)?.id ?? rows(hub, "project")[0]?.id;
  if (!project) throw new Error("the demo hub has no project");
  const f = fixture();
  const put = (page, dataset, data) => cmd(hub, "sidebar_page.dataset_put", { page, name: dataset, data, stale_after_ms: 6 * 3_600_000 });
  const keep = (page, key, value) => cmd(hub, "sidebar_page.store_set", { page, key, value });
  const role = (title) => rows(hub, "role").find((r) => r.name === title && r.scope?.project === project)?.id ?? idIn(cmd(hub, "role.create", { scope: { kind: "project", project }, name: title, model: "Sonnet 5.5", harness: "claude-code", effort: "High" }), "rol");
  const hive = rows(hub, "role").find((r) => r.name === "hive" && (r.scope?.project ?? project) === project)?.id ?? role("Merger");
  const roles = { review: role(f.review.role), merge: hive, guide: role("Triager") };

  const main = publish(hub, project);
  put(main.id, "pull_requests", f.pull_requests);
  put(main.id, "pull_request_details", f.pull_request_details);
  put(main.id, "open_prs", f.open_prs);
  keep(main.id, "roles", roles);
  for (const [key, guide] of Object.entries(f.guides)) keep(main.id, `guide:${key}`, guide);

  // The review at work: filed for its role, claimed by a thread of it, whose turn is held open.
  const pr = f.pull_requests.prs.find((p) => `${p.repo}#${p.number}` === f.review.of);
  const title = `Review ${f.review.of}`;
  let thread = rows(hub, "thread").find((t) => t.title === title && t.project === project)?.id ?? null;
  let item = rows(hub, "item").find((i) => i.title === title && i.project === project)?.id ?? null;
  if (!thread) {
    item = idIn(cmd(hub, "item.file", { project, title, holder: { kind: "agent", role: roles.review }, auto_dispatch: false, closes_on: { kind: "manual" } }), "itm");
    // A member names no role: the project's Hive starts it, as one of its helpers.
    const lead = rows(hub, "thread").find((t) => t.project === project && t.role === hive)?.id ?? idIn(cmd(hub, "thread.create", { project, title: "Merge the open pull requests", harness: "claude-code" }), "thr");
    cmd(hub, "thread.create", { project, title, role: roles.review, parent: { thread: lead, as: "helper" } }, lead);
    thread = rows(hub, "thread").find((t) => t.title === title && t.project === project).id;
    cmd(hub, "item.claim", { item, thread, lease: 3 * 3_600_000 }, thread);
    cmd(hub, "thread.send", { thread, text: TOUR_REVIEW });
  }
  keep(main.id, `pr:${f.review.of}:review`, { item, head: pr.head, at: Date.now() - 4 * 60_000 });

  // The other states of a review: one nobody has claimed, and two that are over, as their agents wrote them.
  for (const [of, verdict] of [["acme/native#204", null], ["acme/ledger#77", "approve"], ["acme/web#199", "changes"]]) {
    const title = `Review ${of}`, head = f.pull_requests.prs.find((p) => `${p.repo}#${p.number}` === of).head;
    if (rows(hub, "item").some((i) => i.title === title && i.project === project)) continue;
    const item = idIn(cmd(hub, "item.file", { project, title, holder: { kind: "agent", role: roles.review }, auto_dispatch: false, closes_on: { kind: "manual" } }), "itm");
    keep(main.id, `pr:${of}:review`, { ask: "5e1f0c2a9b7d", item, head, at: Date.now() - 40 * 60_000, ...(verdict ? { verdict, done_at: Date.now() - 12 * 60_000 } : {}) });
    if (verdict) cmd(hub, "item.close", { item, proof: { kind: "manual", note: "Reviewed" } });
  }

  const triage = publish(hub, project, { slug: "pull-requests-triage", title: "Open PRs" });
  put(triage.id, "open_prs", f.triage_alone);
  keep(triage.id, "roles", roles);
  const choice = { kind: "workflow", item_id: null, at: Date.now() - 50 * 60_000, head_sha: null };
  keep(triage.id, "pr:actions", { [`${f.triage_alone.repo}#17`]: choice });
  const fresh = publish(hub, project, { slug: "pull-requests-new", title: "New pull requests" });
  for (const [name, d] of Object.entries(densities(f))) {
    const page = publish(hub, project, { slug: `pull-requests-${name}`, title: `Pull requests, ${name}` });
    for (const [dataset, data] of Object.entries(d)) put(page.id, dataset, data);
    keep(page.id, "roles", roles);
  }
  return { project, page: main.id, triage: triage.id, fresh: fresh.id, kit: main.kit_version, thread, item, roles };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, or) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : or; };
  const made = seedPullRequests(arg("hub") ? resolve(arg("hub")) : join(resolve(arg("dir", "/tmp/prs")), "hub"));
  console.log(JSON.stringify(made));
  for (const slug of [MANIFEST.slug, "pull-requests-triage", "pull-requests-new", "pull-requests-long", "pull-requests-sparse", "pull-requests-empty"]) console.log(`http://127.0.0.1:${arg("port", "8790")}/#/p/${made.project}/view/${slug}`);
}
