// The realistic workspace (demo/run.mjs --realistic, demo/realistic.mjs): every name, address, number and token in it
// is made up; its projects never share a name with the lean or rich seed's; and against a real hub it goes in whole,
// with no command refused, at production density: a dozen and more projects, sixty and more threads, Home and project
// lists that fold behind `All N` with pinned, snoozed and settled threads, settled outcomes and discussions side by
// side, Git accounts of both sign-in kinds, three assistant channels, four and more accounts, queued threads, roles,
// routines with runs, nested wiki folders, asks and notices, and machines online, idle and offline. Started again on
// the same folder without --reset, it comes up clean and adds nothing twice. Every density check is on the realistic
// rows themselves (by name, title or key), so none passes on the lean seed alone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNTS, ASKS, CHANNELS, COBALT, GIT_ACCOUNTS, HOME, NOTICES, PEOPLE, PROJECTS, ROUTINES, SECRET_ASKS, UNSERVED, noticeKeyIs } from "../demo/realistic.mjs";
import { RICH_PROJECTS } from "../demo/rich.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RUN = resolve(here, "../demo/run.mjs");
const SOURCE = resolve(here, "../demo/realistic.mjs");
const SEED = resolve(here, "../demo/seed.mjs");
const HUB = resolve(here, "../../../target/release/pill-hub");
/** This process's environment without any `PILL_` setting, as demo/run.mjs's `clean()` runs the hub's CLI. */
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PILL_")));
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub], { env: ENV }).toString()).result.map((r) => r.row);
const nodesNow = (hub) => JSON.parse(execFileSync(HUB, ["get", "nodes", "{}", "--data", hub], { env: ENV }).toString()).result.nodes;
/** A port the OS says is free now. */
const freePort = () =>
  new Promise((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
const cleanup = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ made up, all of it

test("the realistic seed is made up through and through, and its projects are its own", () => {
  const src = readFileSync(SOURCE, "utf8");
  // Addresses: example.com / example.org / example.net and their subdomains only.
  const emails = src.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  assert.deepEqual(emails.filter((e) => !/@([a-z0-9-]+\.)*example\.(com|org|net)$/i.test(e)), [], "an email address that is not example.com/.org");
  const hosts = [...src.matchAll(/https?:\/\/([^/"'\s`]+)/g)].map((m) => m[1]);
  assert.ok(hosts.length > 0, "the seed names its forge's address");
  assert.deepEqual(hosts.filter((h) => !/(^|\.)example(\.(com|org|net))?$/i.test(h)), [], "a web address that is not an example one");
  const hostsBare = [...src.matchAll(/["'](?:[a-z0-9-]+\.)+(com|org|net|io|dev|me|ae|link|tail)["']/gi)].map((m) => m[0]);
  // A forge's own public host (GitHub's) is named as the hub names it; every other host is an example one.
  assert.deepEqual(hostsBare.filter((h) => !/example\.(com|org|net)/i.test(h) && h.slice(1, -1) !== "github.com"), [], "a host that is not an example one");
  // Phone numbers: the 555-01xx range kept for fiction, nothing else.
  const phones = src.match(/\+\d[\d ()-]{7,}\d/g) ?? [];
  assert.ok(phones.length >= 3, `the channels' numbers: ${phones}`);
  assert.deepEqual(phones.filter((p) => !/^\+1 415 555 01\d\d$/.test(p)), [], "a phone number outside +1 415 555 01xx");
  assert.doesNotMatch(src, /\b555[- ]?(0[2-9]|[1-9]\d)\d\d\b/, "a 555 number outside 01xx");
  // Tokens: `demo-` only; nothing that looks like a real key.
  assert.doesNotMatch(src, /\b(sk|pk|ghp|gho|glpat|xox[abp])[-_][A-Za-z0-9]{8,}/, "something that looks like a real key");
  for (const m of src.matchAll(/(?:credential|token):\s*"([^"]+)"/g)) assert.match(m[1], /^demo-/, `a credential not named demo-: ${m[1]}`);
  // Words a checkout wants kept out besides (comma-separated, from the environment; none by default): the checks
  // above and below hold the seed to made-up values by what they allow, never by a list of real ones.
  for (const word of String(process.env.PILL_PII_DENYLIST ?? "").split(",").map((w) => w.trim()).filter(Boolean))
    assert.ok(!src.toLowerCase().includes(word.toLowerCase()), "a word PILL_PII_DENYLIST keeps out is in the seed");
  // The people are the fixed made-up list.
  assert.ok(PEOPLE.length >= 6, "people to talk about");
  for (const [name] of CHANNELS.flatMap((c) => c.contacts)) assert.ok(PEOPLE.includes(name), `a contact not in PEOPLE: ${name}`);
  for (const c of CHANNELS) {
    if (c.kind === "phone") assert.match(c.owner, /^\+1 415 555 01\d\d$/, `${c.name}'s owner number`);
    else assert.match(c.owner, /^@[a-z_]+_example$|^@sam_example$/, `${c.name}'s owner handle`);
  }
  for (const g of GIT_ACCOUNTS) if (g.host) assert.match(g.host, /(^|\.)example\.com$/, `${g.login}'s host`);
  const app = GIT_ACCOUNTS.find((g) => g.secret);
  assert.ok(app?.secret.startsWith("git:"), "the app sign-in's secret is a Git secret (`git:`), as the hub takes one");
});

test("the realistic projects spread short, medium and long names, and share none with the other seeds", () => {
  const names = PROJECTS.map((p) => p.name);
  assert.ok(names.length >= 10, `at least 10 projects: ${names.length}`);
  assert.equal(new Set(names).size, names.length, "project names are unique");
  assert.ok(names.some((n) => n.length <= 4), "a short name (Ops, API)");
  assert.ok(names.some((n) => n.length >= 10 && n.length <= 18), "a medium name");
  assert.ok(names.filter((n) => n.length >= 28).length >= 2, "long multi-word names");
  assert.ok(new Set(PROJECTS.map((p) => p.glyph)).size >= 8, "varied icons");
  const seedNames = [...readFileSync(SEED, "utf8").matchAll(/(?:name: |project\.create", \{ name: )"([^"]+)"/g)].map((m) => m[1]);
  for (const other of [...seedNames, "Cobalt", "Harbor launch", "Security report", "Field notes", "Platform backlog", ...RICH_PROJECTS.map((p) => p.name)])
    assert.ok(!names.includes(other), `a name another seed uses: ${other}`);
  const dense = PROJECTS.filter((p) => p.dense);
  assert.ok(dense.length >= 2, "two dense projects or more");
  for (const p of dense) {
    assert.ok(p.discussions.length >= 9, `${p.name}: 9 unpinned discussions, well past the fold of 6`);
    assert.ok(p.pinned.length >= 2 && p.settled.length >= 1 && p.settledOutcomes.length >= 1 && p.outcomes.length >= 1, `${p.name}: pinned, settled, open and settled outcomes`);
  }
  // Every thread title is its own within its list, so keeping what is there is never ambiguous.
  const homeTitles = [...HOME.open, ...HOME.pinned, ...HOME.snoozed].map(([t]) => t).concat(HOME.settled, HOME.queued);
  assert.equal(new Set(homeTitles).size, homeTitles.length, "Home titles are unique");
  const cobaltTitles = [...COBALT.open, ...COBALT.pinned].map(([t]) => t).concat(COBALT.settled);
  assert.equal(new Set(cobaltTitles).size, cobaltTitles.length, "Cobalt titles are unique");
  assert.ok(ROUTINES.length >= 2 && ROUTINES.some((r) => r.runNow), "routines, one run at once");
  // Five realistic threads queued, six with the lean seed's: past the Queue's fold of 5.
  assert.equal(PROJECTS.flatMap((p) => p.queued ?? []).length + HOME.queued.length, 5, "five queued threads");
  // Each notice comes from a realistic thread, in its project or on Home.
  for (const n of NOTICES) {
    const where = n.project ? PROJECTS.find((p) => p.name === n.project) : null;
    const titles = where ? [...where.discussions, ...(where.pinned ?? [])].map(([t]) => t) : [...HOME.open, ...HOME.pinned].map(([t]) => t);
    assert.ok(titles.includes(n.thread), `${n.key} is posted from ${n.thread}, a thread of ${n.project ?? "Home"}`);
  }
  assert.ok(noticeKeyIs({ key: "@thread:thr_x/realistic-a" }, "realistic-a") && !noticeKeyIs({ key: "@thread:thr_x/realistic-ab" }, "realistic-a"), "a notice key as the hub keeps it");
});

// ------------------------------------------------------------------ against a real hub

/** The demo on a free port, with what it says. */
async function demo(args) {
  const port = await freePort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  /** Whether every `res` shows in what it says within `ms`, before it exits. */
  const until = (res, ms) =>
    new Promise((done) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const all = res.every((re) => re.test(log));
        if (all || child.exitCode !== null || child.signalCode !== null || Date.now() - started > ms) (clearInterval(timer), done(all));
      }, 100);
    });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    await Promise.race([gone, sleep(8_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await sleep(300);
  };
  return { port, until, stop, log: () => log };
}

const get = (port, path) =>
  new Promise((done) => {
    const r = request({ host: "127.0.0.1", port, path, method: "GET" }, (a) => {
      let body = "";
      a.on("data", (d) => (body += d));
      a.on("end", () => done({ status: a.statusCode, body }));
    });
    r.on("error", (e) => done({ status: 0, body: String(e) }));
    r.end();
  });

/**
 * Counts that must not grow when the demo starts again on the same folder. Threads and notices are left out: the hub
 * starts workers of its own and the demo's turns start helpers, so those grow by themselves; the realistic threads
 * are checked by title instead.
 */
function counts(hub) {
  const c = {};
  for (const kind of ["project", "git_account", "channel", "plugin", "contact", "routine", "role", "wiki_page", "account", "outcome"]) c[kind] = rows(hub, kind).length;
  return c;
}

/** Each realistic thread, by its project's name ("" for Home) and title. */
const REALISTIC_THREADS = [
  ...[...HOME.open, ...HOME.pinned, ...HOME.snoozed].map(([t]) => ["", t]),
  ...[...HOME.settled, ...HOME.queued].map((t) => ["", t]),
  ...[...COBALT.open, ...COBALT.pinned].map(([t]) => ["Cobalt", t]),
  ...COBALT.settled.map((t) => ["Cobalt", t]),
  ...PROJECTS.flatMap((p) => [...(p.discussions ?? []), ...(p.pinned ?? [])].map(([t]) => [p.name, t]).concat([...(p.settled ?? []), ...(p.queued ?? [])].map((t) => [p.name, t]))),
];

test("--realistic goes in whole against a real hub, at production density, and starts again clean", { timeout: 900_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pill-realistic-"));
  const data = join(dir, "data");
  const hub = join(data, "hub");
  const ready = [/realistic: ready/, /app: http:\/\/127\.0\.0\.1:\d+\//];
  let d = await demo(["--dir", data, "--realistic"]);
  try {
    assert.ok(await d.until(ready, 300_000), `the demo did not come up: ${d.log().slice(-3000)}`);
    // Every realistic thread sent a first message has told its first turn: what QA waits for before it looks.
    assert.ok(await d.until([/realistic: settled/], 300_000), `the realistic threads did not settle: ${d.log().slice(-3000)}`);
    assert.match(d.log(), new RegExp(`app: http://127\\.0\\.0\\.1:${d.port}/`), "the app's address");
    assert.doesNotMatch(d.log(), /realistic seed: \d+ commands refused|realistic: \d+ commands refused/, `refused: ${d.log().match(/realistic.*refused.*/g)}`);
    // The app's server and the hub answer.
    const health = await get(d.port, "/healthz");
    assert.equal(health.status, 200, `/healthz: ${health.body}`);
    const pill = await get(d.port, "/pill.json");
    assert.equal(pill.status, 200, `/pill.json: ${pill.body}`);
    assert.ok(JSON.parse(pill.body).token, "/pill.json gives the device's token");

    // Every command went through, before and after the node.
    const world = JSON.parse(readFileSync(join(data, "seeded.json"), "utf8"));
    assert.ok(world.realistic, "seeded.json records the realistic workspace");
    assert.deepEqual(world.realistic.refused, [], `refused: ${JSON.stringify(world.realistic.refused)}`);
    assert.ok(world.realistic.postNode, "seeded.json records the part after the node");
    assert.deepEqual(world.realistic.postNode.refused, [], `refused after the node: ${JSON.stringify(world.realistic.postNode.refused)}`);
    assert.ok(!world.rich, "--realistic alone with --dir is not the rich workspace");

    // Projects: a dozen and more open.
    const projects = rows(hub, "project");
    const open = projects.filter((p) => p.state !== "archived");
    assert.ok(open.length >= 12, `open projects: ${open.length}`);
    for (const p of PROJECTS) assert.equal(projects.filter((r) => r.name === p.name).length, 1, `project ${p.name}, once`);
    const projectId = (name) => projects.find((p) => p.name === name)?.id;

    // Threads: sixty and more.
    const threads = rows(hub, "thread");
    assert.ok(threads.length >= 60, `threads: ${threads.length}`);
    // No turn went to the Linux build box, whose place is off: nothing there tells one, so it would run for ever.
    const box = rows(hub, "node").find((n) => n.name === "Linux build box")?.id;
    assert.ok(box, "the Linux build box is paired");
    assert.deepEqual(threads.filter((t) => t.node === box).map((t) => t.title), [], "threads on the Linux build box");
    const isOpen = (t) => t.state !== "archived";
    const top = (t) => !t.parent;
    // Home: past the fold, two pinned, one snoozed, three settled.
    const home = threads.filter((t) => !t.project && top(t));
    const homeOpen = home.filter(isOpen);
    assert.ok(homeOpen.length >= 14, `open Home threads: ${homeOpen.length}`);
    assert.ok(homeOpen.filter((t) => !t.pinned).length > 6, `unpinned open Home threads: ${homeOpen.filter((t) => !t.pinned).length}`);
    assert.ok(homeOpen.filter((t) => t.pinned).length >= 2, "pinned Home threads");
    assert.ok(homeOpen.some((t) => Number(t.snoozed_until ?? 0) > Date.now()), "a snoozed Home thread");
    assert.ok(home.filter((t) => t.state === "archived").length >= 3, "settled Home threads");
    // Home threads with messages, their first turns told (the demo said it settled).
    const told = home.filter((t) => HOME.open.some(([title]) => title === t.title) && Number(t.last_seq ?? 0) > 0 && t.last_turn && !t.turn).length;
    assert.ok(told >= 10, `Home threads with messages, told: ${told}: ${JSON.stringify(home.filter((t) => HOME.open.some(([title]) => title === t.title)).map((t) => [t.title, t.state, t.last_seq, !!t.last_turn, !!t.turn]))}`);

    // Cobalt and the dense projects: settled outcomes and settled discussions side by side, a fold of discussions, pins.
    const outcomes = rows(hub, "outcome");
    for (const name of ["Cobalt", ...PROJECTS.filter((p) => p.dense).map((p) => p.name)]) {
      const id = projectId(name);
      assert.ok(id, `project ${name}`);
      const mine = threads.filter((t) => t.project === id && top(t) && t.origin?.kind !== "routine");
      const discussions = mine.filter(isOpen);
      assert.ok(discussions.filter((t) => !t.pinned).length > 6, `${name}: unpinned open discussions: ${discussions.filter((t) => !t.pinned).length}`);
      assert.ok(discussions.filter((t) => t.pinned).length >= 2, `${name}: pinned discussions`);
      assert.ok(mine.filter((t) => t.state === "archived").length >= 1, `${name}: settled discussions`);
      const theirs = outcomes.filter((o) => o.project === id && !o.parent);
      assert.ok(theirs.filter((o) => o.state === "done").length >= 1, `${name}: settled outcomes`);
      assert.ok(theirs.filter((o) => o.state !== "done").length >= 1, `${name}: open outcomes`);
    }

    // Settings: Git accounts of both kinds, three channels with contacts, four and more accounts.
    const git = rows(hub, "git_account");
    assert.ok(git.length >= 2, `Git accounts: ${git.length}`);
    const kinds = new Set(git.map((g) => g.sign_in?.kind));
    assert.ok(kinds.has("cli") && kinds.has("app"), `Git sign-in kinds: ${[...kinds]}`);
    const studio = JSON.parse(readFileSync(join(data, "node.json"), "utf8")).node;
    assert.equal(git.find((g) => g.sign_in?.kind === "cli")?.sign_in?.node, studio, "the CLI account signs in on the Studio server");
    const channels = rows(hub, "channel").map((c) => c.name);
    for (const name of ["iMessage", "Telegram", "WhatsApp"]) assert.ok(channels.includes(name), `channel ${name}: ${channels}`);
    const contacts = rows(hub, "contact");
    for (const c of CHANNELS) assert.ok(contacts.some((r) => (r.addresses ?? []).some((a) => a.channel === c.name)), `a contact on ${c.name}`);
    const owner = contacts.find((r) => (r.addresses ?? []).some((a) => a.channel === "Telegram" && /sam_example/.test(a.address)));
    assert.ok(owner, "the member's own handle on Telegram");
    const accounts = rows(hub, "account");
    assert.ok(accounts.length >= 4, `accounts: ${accounts.length}`);
    for (const a of ACCOUNTS) assert.ok(accounts.some((r) => r.name === a.name), `the ${a.name} account`);
    const models = rows(hub, "model").map((m) => m.name);
    for (const m of ACCOUNTS.flatMap((a) => Object.keys(a.models))) assert.ok(models.includes(m), `the ${m} model: ${models}`);

    // The Queue: the realistic threads waiting on the model nothing serves, six with the lean seed's.
    const queuedTitles = new Set([...HOME.queued, ...PROJECTS.flatMap((p) => p.queued ?? [])]);
    const queued = threads.filter((t) => queuedTitles.has(t.title) && t.state === "queued");
    assert.equal(queued.length, queuedTitles.size, `realistic queued threads: ${queued.map((t) => t.title)}`);
    assert.ok(queued.every((t) => t.model === UNSERVED || !t.model), `queued on ${UNSERVED}: ${JSON.stringify(queued.map((t) => t.model))}`);
    assert.ok(threads.filter((t) => t.state === "queued").length >= 6, "the Queue's fold of 5 has more behind it");

    // Roles, routines with runs, nested wiki folders, asks and notices.
    const roleRows = rows(hub, "role");
    assert.ok(roleRows.length >= 8, `roles: ${roleRows.length}`);
    for (const p of PROJECTS.filter((x) => x.roles))
      for (const name of p.roles) assert.ok(roleRows.some((r) => r.name === name && r.scope?.project === projectId(p.name)), `${p.name}: the ${name} role`);
    const routines = rows(hub, "routine");
    assert.ok(routines.length >= 4, `routines: ${routines.length}`);
    assert.ok(routines.filter((r) => r.state === "on").length >= 4, "routines turned on");
    const ran = new Set(routines.filter((r) => ROUTINES.some((x) => x.runNow && x.name === r.name)).map((r) => r.id));
    assert.ok(rows(hub, "run").some((r) => ran.has(r.routine)), "a run in a routine's history");
    const wiki = rows(hub, "wiki_page");
    const nested = wiki.filter((w) => w.project && String(w.slug).includes("/"));
    assert.ok(nested.length >= 5, `nested wiki pages: ${nested.length}`);
    assert.ok(new Set(nested.map((w) => w.project)).size >= 2, "nested wiki pages in several projects");
    // Contact wikis too (demo/seed.mjs `contactWikis`): yours and two contacts', so realistic QA walks them.
    const byContact = Map.groupBy(wiki.filter((w) => w.contact), (w) => w.contact);
    assert.ok(byContact.size >= 3 && [...byContact.values()].flat().length >= 7, `contact wiki pages: ${JSON.stringify([...byContact].map(([c, ps]) => [c, ps.length]))}`);
    const asks = rows(hub, "ask").filter((a) => a.state === "open");
    assert.ok(asks.length >= 5, `open asks: ${asks.length}`);
    for (const [, spec] of ASKS) assert.equal(asks.filter((a) => a.title === spec.title).length, 1, `the open ask "${spec.title}"`);
    // Secret asks (T5): the open ones once each, and the answered one kept by the hub under its name, never its value.
    for (const [, spec] of SECRET_ASKS.filter(([, x]) => !x.answer)) assert.equal(asks.filter((a) => a.title === spec.title).length, 1, `the open secret ask "${spec.title}"`);
    const kept = rows(hub, "ask").find((a) => a.title === SECRET_ASKS.find(([, x]) => x.answer)[1].title);
    assert.equal(kept?.state, "answered", "the answered secret ask");
    assert.deepEqual(kept.parts[0].answer.value.kept, "demo-api-token");
    assert.equal(kept.parts[0].answer.value.how_kept, "saved");
    assert.doesNotMatch(JSON.stringify(kept), /demo-value-not-a-real-secret/, "the value is in no row");
    // Notices the Inbox lists (not the hub's alerts, not past: src/asks/rowAnswer.ts listedNotice), each once.
    const notices = rows(hub, "notice");
    for (const n of NOTICES) assert.equal(notices.filter((r) => noticeKeyIs(r, n.key)).length, 1, `the notice ${n.key}, once`);
    const listed = notices.filter((r) => !r.past && (r.from?.kind !== "hub" || r.for_member === true) && NOTICES.some((n) => noticeKeyIs(r, n.key)));
    assert.ok(listed.length >= 3, `listed realistic notices: ${listed.length} of ${JSON.stringify(notices.filter((r) => NOTICES.some((n) => noticeKeyIs(r, n.key))).map((r) => r.from))}`);
    assert.ok(listed.some((r) => !r.project) && listed.some((r) => !!r.project), "listed notices on Home and in projects");

    // Machines: one busy online, one idle online, one offline.
    let nodes = nodesNow(hub);
    for (let i = 0; i < 40 && !nodes.find((n) => n.name === "Linux build box")?.connected; i++) {
      await sleep(250);
      nodes = nodesNow(hub);
    }
    const state = Object.fromEntries(nodes.filter((n) => !n.revoked).map((n) => [n.name, !!n.connected]));
    assert.ok(Object.keys(state).length >= 3, `nodes: ${JSON.stringify(state)}`);
    assert.equal(state["Studio server"], true, `the Studio server is online: ${JSON.stringify(state)}`);
    assert.equal(state["Linux build box"], true, `the Linux build box is online: ${JSON.stringify(state)}`);
    assert.equal(state["Home server"], false, `the Home server is offline: ${JSON.stringify(state)}`);
    assert.ok(rows(hub, "place").length >= 3, "places for the machines");

    // Started again on the same folder, without --reset: clean, and nothing twice.
    const before = counts(hub);
    await d.stop();
    d = await demo(["--dir", data, "--realistic"]);
    assert.ok(await d.until([...ready, /realistic: settled/], 240_000), `the demo did not come up again: ${d.log().slice(-3000)}`);
    assert.doesNotMatch(d.log(), /realistic: \d+ commands refused/, `refused on the second start: ${d.log().match(/realistic.*refused.*/g)}`);
    assert.doesNotMatch(d.log(), /seeded without --realistic/, "the folder is known as a realistic one");
    const again = JSON.parse(readFileSync(join(data, "seeded.json"), "utf8"));
    assert.deepEqual(again.realistic?.postNode?.refused, [], `refused after the node, again: ${JSON.stringify(again.realistic?.postNode?.refused)}`);
    const after = counts(hub);
    assert.deepEqual(after, before, "the second start added nothing");
    for (const kind of ["project", "channel", "plugin"]) {
      const names = rows(hub, kind).map((r) => r.name ?? r.id);
      assert.equal(new Set(names).size, names.length, `${kind} names are unique: ${names}`);
    }
    const byName = Object.fromEntries(rows(hub, "project").map((p) => [p.id, p.name]));
    const threadsAgain = rows(hub, "thread").filter((t) => !t.parent);
    for (const [project, title] of REALISTIC_THREADS) {
      const found = threadsAgain.filter((t) => (t.project ? byName[t.project] : "") === project && t.title === title);
      assert.equal(found.length, 1, `${project || "Home"}: ${title}, once (${found.length})`);
    }
    const noticesAgain = rows(hub, "notice");
    for (const n of NOTICES) assert.equal(noticesAgain.filter((r) => noticeKeyIs(r, n.key)).length, 1, `the notice ${n.key}, once after the second start`);
    const gitKeys = rows(hub, "git_account").map((g) => `${g.login}@${g.host}`);
    assert.equal(new Set(gitKeys).size, gitKeys.length, `Git accounts are unique: ${gitKeys}`);
    assert.equal((await get(d.port, "/healthz")).status, 200, "the second start answers");
  } finally {
    await d.stop();
    await cleanup(dir);
  }
});
