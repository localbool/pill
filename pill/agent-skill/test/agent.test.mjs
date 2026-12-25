// The built `pill-agent.mjs` as an agent runs it, against a hub made up in hub.mjs: links, the PLK2 handshake and what
// it refuses, pairing through to a kept token, every kind of ask, files, being disconnected, and MCP on stdio.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

import { FakeHub, hubIdOf, load } from "./hub.mjs";

const { hubIdFromKey } = await load("../client/sync/src/pill_link/tunnel.ts");
const THR = "thr_01JD0000000000000000000001";
const PRJ = "prj_01JD0000000000000000000002";
const ASK = "ask_01JD0000000000000000000003";
const ATT = "att_01JD0000000000000000000004";
const DEL = "del_01JD0000000000000000000005";

const PROJECTS = { rows: [{ id: PRJ, name: "Online Store", state: "active", settings: { a: 1 } }, { id: "prj_01JD0000000000000000000009", name: "Accounting", state: "active" }] };

async function started(t, answers = {}) {
  const hub = await FakeHub.start({ "rows:projects": PROJECTS, "rows:members": { rows: [{ id: "mem_1", name: "Robin" }] }, ...answers });
  await hubIdOf(hub, hubIdFromKey);
  t.after(() => hub.stop());
  return hub;
}

async function paired(t, answers, way = "direct") {
  const hub = await started(t, answers);
  const got = await hub.run(["pair", way === "relay" ? hub.relayLink() : hub.directLink(), "--name", "Muse", "--platform", "meta_muse"]);
  assert.equal(got.code, 0, got.stderr);
  hub.heard.length = 0;
  return hub;
}
const asked = (hub, name) => hub.heard.filter((f) => f.name === name);

test("links through pill.link, Tailscale, an own address and this machine are read, and nothing else is", async () => {
  const { readLink, platformId } = await load("src/pair.ts");
  const hub = await FakeHub.start();
  await hubIdOf(hub, hubIdFromKey);
  await hub.stop();
  const relay = `https://pill.link/pair/${hub.hubId}#k=${hub.e2eKey}&t=pea_x`;
  const want = { mode: "relay", relayUrl: "https://pill.link", hubId: hub.hubId, hubKey: hub.e2eKey, token: "pea_x" };
  assert.deepEqual(await readLink(relay), want);
  // As chats paste it.
  for (const pasted of [`<${relay}>`, ` "${relay}"\n`, relay.replace("&", "&amp;")]) assert.deepEqual(await readLink(pasted), want);
  const direct = async (at) => (await readLink(`${at}#k=hpk_0123456789abcdef0123&t=pea_x`)).feedUrl;
  assert.equal(await direct("https://mbp.tail1234.ts.net/"), "wss://mbp.tail1234.ts.net/");
  assert.equal(await direct("http://100.64.0.10:7420/"), "ws://100.64.0.10:7420/");
  assert.equal(await direct("https://pill.example.com/"), "wss://pill.example.com/");
  assert.equal(await direct("http://127.0.0.1:7420/"), "ws://127.0.0.1:7420/");
  for (const bad of [
    "http://pill.example.com/#k=hpk_0123456789abcdef0123&t=pea_x",
    `https://pill.link/pair/${"a".repeat(32)}#k=${hub.e2eKey}&t=pea_x`,
    `https://pill.link/pair/${hub.hubId}#k=${hub.e2eKey}`,
    `https://pill.link/pair/${hub.hubId}`,
    "pea_x",
  ]) {
    await assert.rejects(readLink(bad), (e) => /not a pairing link/.test(e.message) && !e.message.includes("pea_x"), bad);
  }
  assert.deepEqual(["Grok Bot", "grok", "Meta Muse", "duet", "ChatGPT", undefined, "My Own!"].map(platformId), ["grok_bot", "grok_bot", "meta_muse", "claude_duet", "chatgpt_dots", "custom", "my_own"]);
});

for (const way of ["direct", "relay"]) {
  test(`${way}: pairs once approved, keeps its token to itself, and asks and commands as that device`, async (t) => {
    const hub = await started(t, { "rename.it": (args) => ({ renamed: args.to }), "say.no": () => { throw new Error("not that"); } });
    let approve;
    hub.approve = () => new Promise((yes) => (approve = yes));
    const child = hub.spawn(["pair", way === "relay" ? hub.relayLink() : hub.directLink(), "--name", "Muse", "--platform", "Meta Muse"]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    while (!out.includes("Waiting for approval in Pill...")) await new Promise((r) => setTimeout(r, 20));
    // Nothing is kept, and nothing ends, while it waits.
    assert.ok(!existsSync(join(hub.home, "config.json")));
    assert.equal(child.exitCode, null);
    approve(true);
    assert.equal(await new Promise((r) => child.on("close", r)), 0);
    const { t: kind, token, os, client, ...said } = hub.heard[0];
    assert.deepEqual([kind, token], ["pair", way === "relay" ? "pea_relay" : "pea_direct"]);
    assert.deepEqual(said, { name: "Muse", hub_key: way === "relay" ? hub.e2eKey : hub.hubKey, kind: "external_agent", agent_platform: "meta_muse", protocol: "skill_e2ee" });
    assert.ok(os && client.startsWith("pill-agent "));

    const config = join(hub.home, "config.json");
    assert.equal(statSync(config).mode & 0o777, 0o600);
    assert.equal(statSync(hub.home).mode & 0o777, 0o700);
    const kept = JSON.parse(readFileSync(config, "utf8"));
    assert.equal(kept.token, "pat_0_secret");
    assert.deepEqual(readdirSync(hub.home), ["config.json"]);

    const who = await hub.run(["whoami"]);
    assert.equal(who.code, 0, who.stderr);
    assert.deepEqual([who.answer.connected, who.answer.member.name, who.answer.platform], [true, "Robin", "meta_muse"]);
    assert.ok(!(out + who.stdout + who.stderr).includes("_secret"), "the token is never printed");

    assert.deepEqual((await hub.run(["rows", "projects", '{"limit":3}'])).answer, PROJECTS);
    assert.deepEqual((await hub.run(["cmd", "rename.it", "-"], { input: '{"to":"Ünï"}' })).answer, { renamed: "Ünï" });
    const no = await hub.run(["cmd", "say.no"]);
    assert.deepEqual([no.code, no.stderr], [1, "pill-agent: not that\n"]);
    assert.equal((await hub.run(["read", "no.such"])).code, 1);
    // The second line on asks only for what changed since the first.
    assert.deepEqual(hub.heard.filter((f) => f.t === "hello").map((f) => f.have.core).slice(0, 2), [0, 41]);
    if (way === "relay") assert.ok(hub.hellos >= 5, "each line did the handshake");

    // Paired already: a new link is not spent by mistake.
    const pairs = hub.heard.filter((f) => f.t === "pair").length;
    const again = await hub.run(["pair", hub.directLink("pea_new")]);
    assert.deepEqual([again.code, /paired already/.test(again.stderr)], [2, true]);
    assert.equal(hub.heard.filter((f) => f.t === "pair").length, pairs);
  });
}

test("a hub that cannot prove the key its link named is told nothing", async (t) => {
  const hub = await started(t);
  const wrong = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])).privateKey;
  const forged = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, wrong, new Uint8Array(32)));
  // The identity point as R with S = 0, the base field's order as R, and an S not below the group's order (S + L):
  // each is refused before a lax verifier is asked.
  const L = (1n << 252n) + 27742317777372353535851937790883648493n;
  const unreduced = (sig) => {
    const out = Uint8Array.from(sig);
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(out[32 + i]);
    s += L;
    for (let i = 0; i < 32; i++, s >>= 8n) out[32 + i] = Number(s & 255n);
    return out;
  };
  const small = new Uint8Array(64);
  small[0] = 1;
  const beyond = new Uint8Array(64).fill(255, 0, 32);
  beyond[0] = 0xed;
  beyond[31] = 0x7f;
  for (const [why, sign] of [["another key's", () => forged], ["a bit changed", (s) => { s[40] ^= 1; return s; }], ["a small-order R", () => small], ["an R not canonical", () => beyond], ["an S not reduced", unreduced]]) {
    hub.sign = sign;
    const got = await hub.run(["pair", hub.relayLink()]);
    assert.deepEqual([got.code, /could not prove your hub's key/.test(got.stderr)], [4, true], `${why}: ${got.stderr}`);
  }
  assert.deepEqual(hub.heard, [], "not a frame, so no token, reached it");
  assert.ok(!existsSync(join(hub.home, "config.json")));
});

test("where Node's WebCrypto has no X25519 or Ed25519, the tunnel does them itself, as strictly", async (t) => {
  const hub = await started(t);
  const lacking = join(hub.dir, "lacking.mjs");
  writeFileSync(
    lacking,
    `for (const name of ["generateKey", "importKey"]) {
      const own = crypto.subtle[name].bind(crypto.subtle);
      crypto.subtle[name] = async (...args) => {
        const alg = name === "importKey" ? args[2] : args[0];
        if (["X25519", "Ed25519"].includes(alg?.name ?? alg)) throw new DOMException("no", "NotSupportedError");
        return own(...args);
      };
    }`,
  );
  const node = ["--import", lacking];
  const got = await hub.run(["pair", hub.relayLink()], { node });
  assert.equal(got.code, 0, got.stderr);
  assert.equal((await hub.run(["whoami"], { node })).answer.connected, true);
  hub.sign = (s) => { s[40] ^= 1; return s; };
  assert.equal((await hub.run(["whoami"], { node })).code, 4);
});

test("a link spent, denied, or whose hub answers as another leaves nothing behind", async (t) => {
  const hub = await started(t);
  const spent = await hub.run(["pair", hub.directLink("pea_spent")]);
  assert.deepEqual([spent.code, /expired or was used/.test(spent.stderr)], [1, true]);
  hub.approve = () => false;
  for (const link of [hub.directLink(), hub.relayLink()]) {
    const denied = await hub.run(["pair", link]);
    assert.deepEqual([denied.code, /denied/.test(denied.stderr)], [1, true]);
  }
  hub.approve = () => true;
  const other = await hub.run(["pair", hub.directLink().replace("hpk_0", "hpk_9")]);
  assert.deepEqual([other.code, /Another hub/.test(other.stderr)], [4, true]);
  assert.ok(!existsSync(join(hub.home, "config.json")));
});

test("--background waits for approval in a process of its own, and gives the link to it by no argument", async (t) => {
  const hub = await started(t);
  let approve;
  hub.approve = () => new Promise((yes) => (approve = yes));
  const got = await hub.run(["pair", hub.relayLink(), "--name", "Dots", "--background"]);
  assert.deepEqual([got.code, got.answer.waiting], [0, true], got.stderr);
  assert.equal((await hub.run(["whoami"])).answer.paired, false);
  if (process.platform === "linux") {
    // Those of this test alone, by the home they were given: others may be running beside it.
    const read = (pid, what) => {
      try {
        return readFileSync(`/proc/${pid}/${what}`, "utf8");
      } catch {
        return "";
      }
    };
    const waiting = readdirSync("/proc").filter((pid) => /^\d+$/.test(pid) && read(pid, "environ").includes(`PILL_AGENT_HOME=${hub.home}\0`)).map((pid) => read(pid, "cmdline"));
    assert.ok(waiting.length && waiting.every((c) => !c.includes("pea_")), waiting.join("\n"));
  }
  approve(true);
  let who;
  for (let i = 0; i < 100 && !(who = (await hub.run(["whoami"])).answer).paired; i++);
  assert.deepEqual([who.paired, who.name], [true, "Dots"]);
  // One that fails at once says why here, not in a log alone.
  const spent = await hub.run(["pair", hub.directLink("pea_spent"), "--background", "--replace"]);
  assert.deepEqual([spent.code, /expired or was used/.test(spent.stderr)], [1, true], spent.stderr);
});

test("whoami says how a link given in the background stands: waiting, denied, expired, or stopped", async (t) => {
  const hub = await started(t, { "rows:asks": { rows: [] }, "rows:notices": { rows: [] }, "rows:threads": { rows: [] } });
  let answer;
  hub.approve = () => new Promise((say) => (answer = say));
  const whoami = async () => {
    const got = await hub.run(["whoami"]);
    assert.equal(got.code, 0, got.stderr);
    return got.answer;
  };
  const ended = async () => {
    for (;;) {
      const who = await whoami();
      if (who.pairing !== "waiting") return who;
    }
  };
  const behind = async (...more) => assert.equal((await hub.run(["pair", "-", "--name", "Dots", "--background", ...more], { input: hub.relayLink() })).code, 0);

  assert.equal((await whoami()).pairing, "none");
  for (const [said, state, why] of [[false, "denied", /denied/], ["late", "expired", /in time/]]) {
    await behind();
    const waiting = await whoami();
    assert.deepEqual([waiting.paired, waiting.pairing, waiting.name], [false, "waiting", "Dots"]);
    assert.ok(Date.parse(waiting.until) > Date.now() && /Do not ask for another link/.test(waiting.next));
    const early = await hub.run(["projects"]);
    assert.deepEqual([early.code, /Still waiting for approval/.test(early.stderr)], [3, true]);
    answer(said);
    const over = await ended();
    assert.deepEqual([over.paired, over.pairing], [false, state]);
    assert.match(over.reason, why);
    assert.match(over.next, /^Stop/);
  }

  // Its time runs out, or its process is stopped, with nobody left to write that down.
  const kept = join(hub.home, "pairing.json");
  await behind();
  const last = JSON.parse(readFileSync(kept, "utf8"));
  assert.equal(statSync(kept).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(last).includes("pea_"));
  writeFileSync(kept, JSON.stringify({ ...last, until: Date.now() - 1 }));
  assert.equal((await whoami()).pairing, "expired");
  writeFileSync(kept, JSON.stringify(last));
  process.kill(last.pid, "SIGKILL");
  assert.equal((await ended()).pairing, "failed");

  // What an earlier link came to is not said of the next.
  await behind();
  answer(true);
  const who = await ended();
  assert.deepEqual([who.paired, who.name, who.pairing], [true, "Dots", undefined]);
  assert.ok(!existsSync(kept));

  // A new link in place of a pairing that stands: never told of as if it were approved, whatever becomes of it.
  for (const [said, state] of [[false, "denied"], ["late", "expired"]]) {
    await behind("--replace");
    const waiting = await whoami();
    assert.deepEqual([waiting.paired, waiting.pairing, waiting.earlier_pairing.device], [undefined, "waiting", "dev_1"]);
    assert.equal((await hub.run(["projects"])).code, 0, "the earlier one works meanwhile");
    answer(said);
    const over = await ended();
    assert.deepEqual([over.paired, over.pairing, over.earlier_pairing.name], [undefined, state, "Dots"]);
    assert.equal((await hub.run(["status"])).answer.paired, true);
  }
  // After an hour it is the pairing that stands that is said again.
  writeFileSync(kept, JSON.stringify({ ...JSON.parse(readFileSync(kept, "utf8")), ended_at: Date.now() - 61 * 60 * 1000 }));
  assert.equal((await whoami()).paired, true);
  // So too for one whose process was stopped before it could say how it ended.
  const stopped = { ...last, pid: 2 ** 30 };
  for (const [until, state] of [[Date.now() + 60_000, "failed"], [Date.now() - 60_000, "expired"], [Date.now() - 61 * 60 * 1000, undefined]]) {
    writeFileSync(kept, JSON.stringify({ ...stopped, until }));
    const now = await whoami();
    assert.deepEqual([now.pairing, now.paired], [state, state ? undefined : true]);
  }
  await behind("--replace");
  answer(true);
  assert.equal((await ended()).paired, true);
  assert.equal(JSON.parse(readFileSync(join(hub.home, "config.json"), "utf8")).token, "pat_1_secret");

  // A hub that was not reached used no link up: that one is not said to be over.
  const away = hub.relayLink().replace(/pair\/[a-z2-7]+/, `pair/${hub.hubId}`);
  hub.hubId = "elsewhere";
  assert.equal((await hub.run(["pair", "-", "--replace"], { input: away })).code, 4);
  assert.ok(!existsSync(kept));
});

test("a kept pairing that can't be read is said as that, and a new link takes its place", async (t) => {
  for (const [broken, more] of [["", []], ["{", ["--replace"]], ["5", []]]) {
    const hub = await started(t);
    mkdirSync(hub.home);
    writeFileSync(join(hub.home, "config.json"), broken);
    const who = (await hub.run(["whoami"])).answer;
    assert.deepEqual([who.paired, /can't be read/.test(who.next)], [false, true]);
    assert.equal((await hub.run(["projects"])).code, 3);
    const got = await hub.run(["pair", hub.directLink(), ...more]);
    assert.equal(got.code, 0, got.stderr);
    assert.equal((await hub.run(["whoami"])).answer.connected, true);
  }
});

test("a folder that was there keeps its permissions, and its files are private all the same", async (t) => {
  const hub = await started(t);
  mkdirSync(hub.home);
  chmodSync(hub.home, 0o775);
  assert.equal((await hub.run(["pair", hub.directLink()])).code, 0);
  assert.deepEqual([statSync(hub.home).mode & 0o777, statSync(join(hub.home, "config.json")).mode & 0o777], [0o775, 0o600]);
});

test("what is written goes to a project by whole words of its name, and says which", async (t) => {
  const named = (...names) => ({ rows: names.map((name, i) => ({ id: `prj_01JD000000000000000000010${i}`, name })) });
  const ok = () => ({ kind: "done" });
  const hub = await paired(t, { "rows:projects": named("Workshop", "Spring Launch", "Café Déjà", "C#", "Garden (home)", "🚀"), "rows:outcomes": { rows: [] }, "thread.create": ok, "thread.send": ok, "wiki.write": ok });
  for (const args of [["send", "Shop", "x"], ["wiki", "shop", "write", "a", "b"], ["send", "", "x"], ["send", "C++", "x"], ["send", "C", "x"], ["send", "🎉", "x"], ["send", "#", "x"], ["send", "-", "x"]]) {
    const got = await hub.run(args);
    assert.equal(got.code, 2, args.join());
  }
  assert.ok(!hub.heard.some((f) => f.t === "cmd"));
  assert.equal((await hub.run(["outcomes", "shop"])).code, 0, "looking in takes less");
  for (const [said, name] of [["launch", "Spring Launch"], ["WORKSHOP", "Workshop"], ["déjà", "Café Déjà"], ["c#", "C#"], ["home", "Garden (home)"], ["🚀", "🚀"], ["prj_01JD0000000000000000000100", "Workshop"]]) {
    assert.equal((await hub.run(["send", said, "x"])).answer.project.name, name);
  }
});

test("everyday commands ask the hub for the right thing", async (t) => {
  const asks = {
    rows: [{
      id: ASK, title: "Launch copy", state: "open", rev: 7, raised: { at: 0 },
      parts: [
        { id: "p1", spec: { kind: "choice", question: "Which?", several: true, options: [{ id: "a", label: "Bold" }, { id: "b", label: "Calm" }] } },
        { id: "p2", spec: { kind: "approve", action: "Publish it" } },
        ...["secret", "private", "connect", "vault_unlock", "secret_lease", "kind_from_a_newer_hub"].map((kind) => ({ id: kind, spec: { kind, name: "key", what: "The API key" } })),
        { id: "spend_by_card", spec: { kind: "spend", vendor: "A shop", item: "A lamp", card: "travel" } },
        { id: "spend", spec: { kind: "spend", vendor: "A shop", item: "A lamp", card: null } },
      ],
    }],
  };
  const pieces = [
    { seq: 1, at: 0, block: 1, entry: { kind: "message", from: { kind: "member" }, text: "Hello" } },
    { seq: 2, at: 0, block: 2, entry: { kind: "thinking", text: "hm" } },
    { seq: 3, at: 0, block: 3, entry: { kind: "text", text: "Hi " } },
    { seq: 4, at: 0, block: 3, entry: { kind: "text", text: "there" } },
    { seq: 5, at: 0, block: 4, entry: { kind: "text", text: "taken back" } },
    { seq: 6, at: 0, block: 4, retract: true },
    { seq: 7, at: 0, block: 5, entry: { kind: "action", label: "Ran tests", state: "running" } },
    { seq: 8, at: 0, block: 5, entry: { kind: "action", label: "Ran tests", state: "done" } },
  ];
  const ok = () => ({ kind: "done" });
  const hub = await paired(t, {
    "rows:asks": asks, "rows:notices": { rows: [] }, "rows:outcomes": { rows: [{ id: "out_1", title: "Launch", state: "active", statement: { text: "On track" } }] },
    "rows:threads": { rows: [{ id: THR, title: "Plan", state: "running", last_at: 0 }] }, "rows:channels": { rows: [{ name: "Text", plugin: "dev.pill.sendblue" }, { name: "In-app", plugin: "dev.pill.inapp" }] },
    "get:threads_page": { t: "threads_page", rows: [{ kind: "thread", row: { id: THR, title: "Newest", state: "asleep", last_at: 2 } }, { kind: "seen", row: {} }], total: 1, has_more: false },
    page: { t: "pieces", thread: THR, after: 0, pieces, has_older: true },
    "thread.create": ok, "thread.send": ok, "thread.send_attached": ok, "channel.in_app_send": ok, "ask.answer": ok, "wiki.write": ok,
    "attachment.upload": () => ({ kind: "attachment", attachment: { id: ATT } }),
    "wiki.search": { hits: [] }, "board.list_channels": { channels: [] }, "channel.in_app_feed": { messages: [] },
  });

  const status = (await hub.run(["status"])).answer;
  assert.deepEqual(status.projects.map((p) => p.name), ["Online Store", "Accounting"]);
  assert.deepEqual([status.waiting_on_the_member.length, status.running_threads.length], [1, 1]);
  assert.deepEqual((await hub.run(["outcomes", "online"])).answer, [{ id: "out_1", title: "Launch", state: "active", statement: "On track" }]);
  assert.match((await hub.run(["outcomes", "nope"])).stderr, /There are: Online Store, Accounting/);

  // Each list says what it wants: a member is given answered asks too, and threads by id, unless it does.
  assert.ok([...asked(hub, "record.rows")].filter((f) => ["asks", "notices"].includes(f.args.collection)).every((f) => f.args.state === "open"));
  assert.deepEqual((await hub.run(["threads", "online", "--limit", "5"])).answer.map((x) => x.title), ["Newest"]);
  const { project, limit } = hub.heard.find((f) => f.what === "threads_page");
  assert.deepEqual([project, limit], [PRJ, 5]);

  const read = (await hub.run(["read-thread", THR])).answer;
  assert.deepEqual(read.entries.map(({ seq, at, ...e }) => e), [{ from_member: "Hello" }, { agent: "Hi there" }, { did: "Ran tests", state: "done" }]);
  assert.deepEqual([read.state, read.older], ["running", { before: 1 }]);

  // To a project by name: a new discussion, then the words in it, with the file's id.
  const pic = join(hub.dir, "pic.png");
  writeFileSync(pic, "png");
  hub.heard.length = 0;
  const sent = (await hub.run(["send", "online store", "Look", "at", "this", "--file", pic])).answer;
  assert.equal(sent.started, true);
  const [create] = asked(hub, "thread.create");
  assert.deepEqual([create.args.project, create.args.id], [PRJ, sent.thread]);
  assert.match(sent.thread, /^thr_[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.deepEqual(asked(hub, "thread.send_attached")[0].args, { thread: sent.thread, text: "Look at this", attachments: [ATT] });
  const [up] = asked(hub, "attachment.upload");
  assert.deepEqual([up.args, up.bytes.toString()], [{ name: "pic.png", mime: "image/png" }, "png"]);
  // A file that is not there makes no discussion.
  hub.heard.length = 0;
  assert.equal((await hub.run(["send", "online store", "x", "--file", "/no/such"])).code, 2);
  assert.deepEqual(asked(hub, "thread.create"), []);
  await hub.run(["send", THR, "-"], { input: "two\nlines\n" });
  assert.deepEqual(asked(hub, "thread.send")[0].args, { thread: THR, text: "two\nlines" });

  await hub.run(["assistant", "hi"]);
  assert.equal(asked(hub, "channel.in_app_send")[0].args.channel, "In-app");

  assert.deepEqual((await hub.run(["inbox"])).answer.asks[0].parts[0].options, [{ id: "a", label: "Bold" }, { id: "b", label: "Calm" }]);
  const which = await hub.run(["answer-ask", ASK, "yes"]);
  assert.deepEqual([which.code, /--part/.test(which.stderr)], [2, true]);
  for (const [part, words, value] of [
    ["p1", "calm", { kind: "chosen", options: ["b"] }], ["p1", "a, Calm", { kind: "chosen", options: ["a", "b"] }], ["p1", "neither of them", { kind: "text", text: "neither of them" }],
    ["p2", "Yes", { kind: "yes" }], ["p2", "no", { kind: "no" }], ["p2", "after lunch", { kind: "text", text: "after lunch" }],
  ]) {
    hub.heard.length = 0;
    assert.equal((await hub.run(["answer-ask", ASK, words, "--part", part, "--note", "n"])).code, 0);
    assert.deepEqual(asked(hub, "ask.answer")[0].args, { ask: ASK, part, value, through: "external_agent", note: "n", expect_rev: 7 });
  }
  hub.heard.length = 0;
  assert.equal((await hub.run(["answer-ask", ASK, "clam", "--part", "p1"])).code, 2, "a slip of an option is not sent as words");
  // Of what may be about a password or a key, no word goes: not as the answer, nor as a note.
  const both = ["yes", "no"];
  for (const [part, takes] of [["secret", []], ["private", []], ["connect", ["no"]], ["vault_unlock", both], ["secret_lease", both], ["spend_by_card", both], ["kind_from_a_newer_hub", both]]) {
    for (const [words, ...note] of [["correct horse battery"], ["sk-123"], ["no", "--note", "correct horse battery"], ...both.filter((word) => !takes.includes(word)).map((word) => [word])]) {
      const got = await hub.run(["answer-ask", ASK, words, "--part", part, ...note]);
      assert.deepEqual([got.code, /in Pill/.test(got.stderr), /horse|sk-/.test(got.stderr)], [1, true, false], `${part} ${words}: ${got.stderr}`);
    }
    assert.deepEqual(asked(hub, "ask.answer"), []);
    for (const word of takes) assert.equal((await hub.run(["answer-ask", ASK, word, "--part", part])).code, 0);
    assert.deepEqual(asked(hub, "ask.answer").map((f) => [f.args.part, f.args.value.kind]), takes.map((word) => [part, word]));
    hub.heard.length = 0;
  }
  // A spend that names no card wants no password: words and notes go as ever.
  assert.equal((await hub.run(["answer-ask", ASK, "wait until Friday", "--part", "spend"])).code, 0);
  assert.equal((await hub.run(["answer-ask", ASK, "yes", "--part", "spend", "--note", "the blue one"])).code, 0);
  assert.deepEqual(asked(hub, "ask.answer").map((f) => [f.args.value, f.args.note]), [[{ kind: "text", text: "wait until Friday" }, undefined], [{ kind: "yes" }, "the blue one"]]);

  await hub.run(["wiki", "Accounting", "write", "notes/tax", "-", "--title", "Tax", "--version", "3"], { input: "# Tax\n" });
  assert.deepEqual(asked(hub, "wiki.write")[0].args, { project: "prj_01JD0000000000000000000009", slug: "notes/tax", body: "# Tax", title: "Tax", expected_version: 3 });
  assert.equal((await hub.run(["board", PRJ])).code, 0);
  assert.equal((await hub.run(["frob"])).code, 2);
  assert.equal((await hub.run(["status", "--frob"])).code, 2);
});

for (const way of ["direct", "relay"]) {
  for (const binary of [true, false]) {
    test(`${way}, ${binary ? "bytes as they are" : "base64"}: a file of many pieces goes up and comes down whole`, async (t) => {
      const big = randomBytes(2.5 * 1024 * 1024);
      const got = [];
      const piece = ({ offset, length }) => ({ name: "../../a report.pdf", size: big.length, eof: offset + length >= big.length, bytes: big.subarray(offset, offset + length) });
      const hub = await paired(t, {
        "attachment.upload": ({ data, offset = 0, done = true }, { bytes }) => {
          assert.equal(offset, got.reduce((n, b) => n + b.length, 0));
          got.push(bytes ?? Buffer.from(data, "base64"));
          return done ? { attachment: { id: ATT } } : { kind: "done" };
        },
        "attachment.file": (args) => {
          const { bytes, ...rest } = piece(args);
          return binary ? { ...rest, bytes } : { ...rest, bytes_b64: bytes.toString("base64") };
        },
        "deliverables.get": { deliverable: { id: DEL, name: "Statement.pdf", source: { kind: "node", node: "nod_1", path: "/x" } }, head: { content_ref: { kind: "attachment", attachment: ATT } } },
      }, way);
      if (!binary) {
        hub.features = [];
        // An older relay's: small frames, and less of a stream held.
        hub.fragment = 16 * 1024;
      }
      const path = join(hub.dir, "big.bin");
      writeFileSync(path, big);
      assert.equal((await hub.run(["upload", path])).answer.attachment, ATT);
      assert.ok(got.length > 1 && Buffer.concat(got).equals(big));

      const to = join(hub.dir, "down");
      mkdirSync(to);
      const first = (await hub.run(["download", DEL, to])).answer;
      assert.deepEqual(first, { saved: join(to, "Statement.pdf"), size: big.length });
      assert.ok(readFileSync(first.saved).equals(big));
      // Never over a file that is there, and never out of the folder, whatever the hub calls it.
      assert.equal((await hub.run(["download", DEL, to])).answer.saved, join(to, "Statement (1).pdf"));
      assert.equal((await hub.run(["download", ATT, to])).answer.saved, join(to, "a report.pdf"));
      assert.deepEqual(readdirSync(to).sort(), ["Statement (1).pdf", "Statement.pdf", "a report.pdf"]);
    });
  }
}

test("a download that fails leaves no file", async (t) => {
  const hub = await paired(t, { "attachment.file": ({ offset }) => { if (offset) throw new Error("gone"); return { name: "a", size: 9, eof: false, bytes: Buffer.from("abc") }; } });
  const to = join(hub.dir, "down");
  mkdirSync(to);
  assert.deepEqual([(await hub.run(["download", ATT, to])).code, readdirSync(to)], [1, []]);
});

for (const way of ["direct", "relay"]) {
  test(`${way}: once disconnected in Pill its token is dropped, and it says so and stops`, async (t) => {
    const hub = await paired(t, {}, way);
    writeFileSync(join(hub.home, "pairing.json"), JSON.stringify({ state: "denied", name: "Muse", platform: "custom", pid: 1, until: 0, reason: "denied", ended_at: Date.now() - 60 * 24 * 60 * 60 * 1000 }));
    // One with a line open is told at once.
    const child = hub.spawn(["watch"]);
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    await new Promise((seen) => child.stdout.on("data", (d) => String(d).includes("caught_up") && seen()));
    hub.revoke();
    assert.equal(await new Promise((r) => child.on("close", r)), 3);
    assert.match(err, /disconnected in Pill/);
    const lines = hub.heard.length;
    const got = await hub.run(["status"]);
    assert.deepEqual([got.code, /disconnected in Pill/.test(got.stderr)], [3, true]);
    assert.equal(hub.heard.length, lines, "it does not try the hub again");
    assert.ok(!readFileSync(join(hub.home, "config.json"), "utf8").includes("_secret"));
    // Said as that, and not as how some link before it ended.
    assert.ok(!existsSync(join(hub.home, "pairing.json")));
    const who = (await hub.run(["whoami"])).answer;
    assert.deepEqual([who.pairing, /was disconnected in Pill/.test(who.next)], ["none", true]);
    // A new link is taken with nothing to put right first.
    assert.equal((await hub.run(["pair", hub.directLink()])).code, 0);
    // One without a line open learns it as it next dials.
    hub.tokens.clear();
    assert.equal((await hub.run(["projects"])).code, 3);
  });
}

test("disconnect gives its access up and forgets the token, though its line is cut before the answer", async (t) => {
  const hub = await paired(t, { "device.revoke": () => void hub.revoke() });
  assert.deepEqual((await hub.run(["disconnect"])).answer, { disconnected: true });
  assert.equal(asked(hub, "device.revoke")[0].args.device, "dev_1");
  assert.deepEqual(readdirSync(hub.home), []);
});

test("a line that drops under a command is dialled again, and the command told again under the same id", async (t) => {
  let n = 0;
  const hub = await paired(t, { "thread.send": (_args, { line }) => (n++ ? { kind: "done" } : void line.peer.socket.destroy()) });
  assert.equal((await hub.run(["send", THR, "once"])).code, 0);
  const told = asked(hub, "thread.send");
  assert.deepEqual([told.length, told[0].id === told[1].id], [2, true]);
});

test("a hub that is not there is said as that", async (t) => {
  const hub = await paired(t);
  const relay = await hub.run(["pair", hub.relayLink(), "--replace"]);
  assert.equal(relay.code, 0);
  hub.hubId = "elsewhere";
  const got = await hub.run(["projects"]);
  assert.deepEqual([got.code, /not connected to the relay/.test(got.stderr)], [4, true], got.stderr);
});

test("a close that comes with the upgrade itself is still said by its own code", async (t) => {
  const { NodeSocket } = await load("src/socket.ts");
  const { PillLinkTunnel } = await load("../client/sync/src/pill_link/tunnel.ts");
  const hub = await started(t);
  hub.server.removeAllListeners("upgrade");
  hub.server.on("upgrade", (req, socket) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    const close = Buffer.concat([Buffer.from([0x88, 6, 4004 >> 8, 4004 & 255]), Buffer.from("gone")]);
    socket.end(Buffer.concat([Buffer.from(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`), close]));
  });
  await assert.rejects(PillLinkTunnel.connect(hub.base, hub.e2eKey, { WebSocket: NodeSocket }), (e) => e.code === 4004 && e.message === "gone");
});

test("a message in endless empty pieces is refused, and one in many is read", async (t) => {
  const { NodeSocket } = await load("src/socket.ts");
  const hub = await started(t);
  const flood = async (pieces, last) => {
    hub.server.removeAllListeners("upgrade");
    hub.server.on("upgrade", (req, socket) => {
      const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      socket.on("error", () => {});
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.write(Buffer.concat([Buffer.from([0x02, 1, 65]), Buffer.alloc(pieces * 2), last]));
    });
    const ws = new NodeSocket(`ws://127.0.0.1:${hub.port}/`);
    return new Promise((done) => {
      ws.onmessage = ({ data }) => { done(Buffer.from(data).toString()); ws.close(); };
      ws.onclose = ({ code }) => done(code);
    });
  };
  assert.equal(await flood(10_000, Buffer.from([0x80, 1, 66])), "AB");
  assert.equal(await flood(70_000, Buffer.from([0x80, 1, 66])), 1009);
});

test("a proxy is gone through where one is set, but never to this machine", async (t) => {
  const { proxyFor } = await load("src/socket.ts");
  const by = (url, env) => proxyFor(new URL(url), env)?.host ?? null;
  assert.equal(by("wss://pill.link/", { HTTPS_PROXY: "http://proxy:3128" }), "proxy:3128");
  assert.equal(by("ws://100.64.0.1:7420/", { http_proxy: "proxy:3128" }), "proxy:3128");
  assert.equal(by("wss://pill.link/", { HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "a.com, .pill.link" }), null);
  assert.equal(by("wss://pill.link/", { HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "pill.link:80" }), "proxy:3128");
  assert.equal(by("wss://pill.link/", { ALL_PROXY: "socks5://proxy:1055" }), null);
  assert.equal(by("ws://127.0.0.1:1/", { HTTP_PROXY: "http://proxy:3128" }), null);

  // A tailnet's address is only there through the proxy here.
  const hub = await started(t);
  const link = hub.directLink().replace("127.0.0.1", "100.64.0.9");
  const got = await hub.run(["pair", link], { env: { HTTP_PROXY: hub.base } });
  assert.equal(got.code, 0, got.stderr);
  assert.deepEqual(hub.proxied, [`100.64.0.9:${hub.port}`]);
});

test("watch says each frame as a line of JSON, and sends the frames it is given", async (t) => {
  const hub = await paired(t, { "get:terminal_list": { t: "terminal_listed", sessions: [] } });
  const child = hub.spawn(["watch", "--thread", THR, "--stdin", "--only", "rows,terminal_listed"]);
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  assert.equal((await next()).t, "rows");
  const hello = hub.heard.filter((f) => f.t === "hello").at(-1);
  assert.equal(hello.have.core, 41, "only what changes from here on");
  assert.ok(!hello.features.includes("working_set") && hello.features.includes("notifications_v1"));
  while (!hub.heard.some((f) => f.t === "open")) await new Promise((r) => setTimeout(r, 10));
  [...hub.lines].at(-1).send({ t: "rows", from: 41, to: 42, changes: [{ change: "put", row: { kind: "newer_kind", row: { id: "x" } } }] });
  assert.equal((await next()).changes[0].row.kind, "newer_kind", "what this version does not know is passed on");
  child.stdin.write('{"t":"get","req":5,"what":"terminal_list"}\n');
  assert.deepEqual(await next(), { t: "terminal_listed", sessions: [], req: 5 });
  // A line ends at \n alone: JSON leaves these two as they are inside a string.
  child.stdin.write('{"t":"get","req":6,"what":"terminal_list","note":"one\u2028two\u2029three"}\n');
  assert.equal((await next()).req, 6);
  assert.equal(hub.heard.find((f) => f.req === 6).note, "one\u2028two\u2029three");
});

test("mcp: speaks JSON-RPC a line at a time over the encrypted line", async (t) => {
  const hub = await paired(t, { "thread.send": { kind: "done" }, "slow.read": () => new Promise((r) => setTimeout(() => r({ slow: true }), 200)), "attachment.file": { name: "a", bytes: Buffer.from("abc") }, "get:settings": { t: "settings", settings: [] } }, "relay");
  const child = hub.spawn(["mcp"]);
  let raw = "";
  child.stdout.on("data", (d) => (raw += d));
  const say = (m) => child.stdin.write(`${typeof m === "string" ? m : JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const got = async (id) => {
    for (;;) {
      const found = raw.split("\n").slice(0, -1).map((l) => JSON.parse(l)).find((m) => (Array.isArray(m) ? m.some((x) => x.id === id) : m.id === id));
      if (found) return found;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const call = (id, name, args) => say({ id, method: "tools/call", params: { name, arguments: args } });

  say({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
  const init = (await got(1)).result;
  assert.deepEqual([init.protocolVersion, init.serverInfo.name], ["2025-03-26", "pill"]);
  say({ id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal((await got(2)).result.protocolVersion, "2025-06-18");
  say({ method: "notifications/initialized" });
  say({ id: 3, method: "tools/list" });
  const { tools } = (await got(3)).result;
  const names = tools.map((x) => x.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of ["pill_workspace_overview", "pill_thread_send", "pill_ask_answer", "pill_read", "pill_command", "pill_collections"]) assert.ok(names.includes(name), name);
  for (const tool of tools) for (const name of tool.inputSchema.required ?? []) assert.ok(tool.inputSchema.properties[name], `${tool.name} ${name}`);

  // Answered as each is ready, not in the order asked.
  call(4, "pill_read", { name: "slow.read" });
  call(5, "pill_projects_list", {});
  assert.deepEqual(JSON.parse((await got(5)).result.content[0].text).map((p) => p.name), ["Online Store", "Accounting"]);
  assert.ok(!raw.includes('"id":4'));
  assert.equal((await got(4)).result.content[0].text, '{"slow":true}');
  call(6, "pill_command", { name: "no.such" });
  assert.equal((await got(6)).result.isError, true);
  call(7, "pill_nope", {});
  assert.equal((await got(7)).error.code, -32602);
  call(8, "pill_wiki_read", { slug: "x" });
  assert.match((await got(8)).error.message, /needs project/);
  call(9, "pill_read", { name: "attachment.file", args: {} });
  assert.deepEqual(JSON.parse((await got(9)).result.content[0].text), { name: "a", bytes: { base64: "YWJj" } });
  say({ id: 10, method: "resources/read", params: { uri: "pill://skill/SKILL.md" } });
  assert.match((await got(10)).result.contents[0].text, /^---\nname: pill\n/);
  say("not json");
  assert.equal((await got(null)).error.code, -32700);
  say(JSON.stringify([{ jsonrpc: "2.0", id: 11, method: "ping" }, { jsonrpc: "2.0", method: "notifications/x" }]));
  assert.deepEqual(await got(11), [{ jsonrpc: "2.0", id: 11, result: {} }]);
  // A line ends at \n alone: pasted text holds these two, and JSON leaves them as they are.
  call(20, "pill_thread_send", { to: THR, text: "one\u2028two\u2029three\r\nfour" });
  assert.equal(JSON.parse((await got(20)).result.content[0].text).sent, true);
  assert.equal(asked(hub, "thread.send")[0].args.text, "one\u2028two\u2029three\r\nfour");
  say({ id: 12, method: "no/such" });
  assert.equal((await got(12)).error.code, -32601);
  assert.equal(hub.heard.filter((f) => f.t === "hello").length, 1, "one line for all of it");

  // What was asked before its input ended is answered, and it ends.
  call(13, "pill_read", { name: "slow.read" });
  child.stdin.end();
  assert.equal(await new Promise((r) => child.on("close", r)), 0);
  assert.ok((await got(13)).result);
  for (const line of raw.trim().split("\n")) assert.ok(JSON.parse(line), "nothing on stdout but messages");
});

test("SKILL.md is a skill, and names only commands there are", async (t) => {
  const skill = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.match(head, /^name: pill$/m);
  const description = /^description: (.+)$/m.exec(head)[1];
  assert.ok(description.length <= 1024 && !description.includes(": "), "plain YAML");
  const hub = await started(t);
  const { stdout: help } = await hub.run(["help"]);
  const used = new Set([...skill.matchAll(/^pill-agent ([a-z-]+)/gm), ...skill.matchAll(/`pill-agent ([a-z-]+)/g), ...skill.matchAll(/node \S*pill-agent\.mjs ([a-z-]+) /g), ...skill.matchAll(/^\| `([a-z-]+)/gm)].map((m) => m[1]));
  assert.ok(used.size > 15, [...used].join());
  for (const command of used) assert.match(help, new RegExp(`(^|\\| )\\s*${command}\\b`, "m"), command);
});
