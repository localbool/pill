// Past sessions imported in the setup guide, end to end: a real hub and a real `pill-node` on a made-up home with
// sessions of Claude Code, Codex, Codex's archive and a home T3 Code's settings name. Found by the machine, imported by
// the guide's one button, read by the machine, and each then found in Memory by a phrase of its own (`recall.search`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { HUB, hubRead, rows, shipped } from "./deliverables-seed.mjs";
import { liveNode, missing, withHubEnv } from "./integrations-live-node.mjs";

const J = JSON.stringify;
/** The harnesses as Pill ships them: what tells a machine where each keeps its sessions. A demo's hub has none. */
const HARNESSES = fileURLToPath(new URL("../../../harnesses", import.meta.url));
/** What the machines have. The demo's stand-in machine never says, and the hub waits its 30 s for it. */
const detect = (hub, args) => JSON.parse(execFileSync(HUB, ["read", "memory.detect", J(args), "--data", hub], { timeout: 60_000 }).toString()).result;
const id = (n) => `019a9f3c-1d2e-7f40-8a5b-${String(n).padStart(12, "0")}`;
const SAID = { claude: "the marmalade lighthouse invoice", codex: "a velvet turbine migration", archive: "seventeen paper lanterns", t3: "the cobalt harmonica deploy" };

/** The home, as each app would have left it. */
function seed(home) {
  const put = (path, lines) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), typeof lines === "string" ? lines : `${lines.map((l) => J(l)).join("\n")}\n`);
  };
  const at = "2026-11-18T10:00:00.000Z";
  const codex = (n, words) => [
    { timestamp: at, type: "session_meta", payload: { id: id(n), timestamp: at, cwd: "/work" } },
    { timestamp: at, type: "event_msg", payload: { type: "user_message", message: `Look into ${words}` } },
    { timestamp: at, type: "event_msg", payload: { type: "agent_message", message: "On it." } },
  ];
  const rollout = (n) => `rollout-2026-11-18T10-00-00-${id(n)}.jsonl`;
  put(`.claude/projects/-work/${id(1)}.jsonl`, [
    { type: "user", timestamp: at, cwd: "/work", sessionId: id(1), uuid: id(11), message: { role: "user", content: `Look into ${SAID.claude}` } },
    { type: "assistant", timestamp: at, cwd: "/work", sessionId: id(1), uuid: id(12), message: { role: "assistant", content: [{ type: "text", text: "On it." }] } },
  ]);
  put(`.codex/sessions/2026/11/18/${rollout(2)}`, codex(2, SAID.codex));
  put(`.codex/archived_sessions/${rollout(3)}`, codex(3, SAID.archive));
  put(`t3 homes/codex/sessions/2026/11/18/${rollout(4)}`, codex(4, SAID.t3));
  put(".t3/userdata/settings.json", J({ providers: { codex: { homePath: "~/t3 homes/codex" } } }));
}

test("Claude Code, Codex, its archive and a T3 Code home: found, imported with one press, and each found in Memory", { skip: missing() || false, timeout: 420_000 }, async (t) => {
  const app = await withHubEnv({ PILL_HUB_FEATURES: "none,capsules,onboarding_flow,onboarding_memory_import", PILL_HUB_HARNESSES: HARNESSES }, () => openApp({ bare: true, webgl: false, dist: process.env.FLOW_DIST ?? "", signal: t.signal }));
  let node = null;
  try {
    shipped(app.hub);
    // (`prepare` is called before the machine starts: its home is beside the folder it is given)
    node = await liveNode(app, { name: "Sessions studio", prepare: (marks) => (seed(join(dirname(marks), "home")), []) });
    let found = null;
    for (let i = 0; i < 4 && !found; i++) {
      const m = detect(app.hub, { fresh: true }).machines.find((x) => x.node === node.id);
      if (m?.harnesses?.some((h) => h.sessions_extra?.length)) found = m;
      else await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(found, `the machine says what it has: ${J(detect(app.hub, {}).machines).slice(0, 3000)}\n${J(rows(app.hub, "harness").map((h) => [h.name, h.state, Object.keys(h.settings ?? {})])).slice(0, 800)}\n${node.log().slice(-2500)}`);
    assert.deepEqual(found.apps, ["T3 Code"]);

    await app.send("Page.navigate", { url: "about:blank" });
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/` });
    await app.until(`typeof __pill !== 'undefined' && !!__pill.onboarding`, 30_000);
    await app.run(`(__pill.onboarding.open('harnesses'), true)`);
    await app.until(`[...document.querySelectorAll('.ofl-st > span:first-of-type')].some((e) => e.textContent.trim() === 'Memory')`, 40_000);
    await app.run(`(__pill.onboarding.open('memory'), true)`);
    await app.until(`document.querySelectorAll('.ofl-mem > li').length === 3`, 10_000);
    const list = () => app.run(`[...document.querySelectorAll('.ofl-mem > li')].map((li) => [li.querySelector('.nm').textContent.trim(), li.querySelector('.st2').textContent.trim(), li.querySelector('.ok')?.textContent.trim() ?? ''])`);
    assert.deepEqual(await list(), [["Claude", "1 session", ""], ["ChatGPT", "2 sessions", ""], ["ChatGPT", "T3 Code · 1 session", ""]]);
    assert.equal(await app.run(`document.querySelector('.ofl-note').textContent.trim()`), "Includes T3 Code. New ones are added as you work.");
    await new Promise((r) => setTimeout(r, 800));
    await app.run(`(document.querySelector('.ofl-acts .onb-btn.pri').click(), true)`);
    await app.until(`[...document.querySelectorAll('.ofl-mem .ok')].filter((e) => e.textContent.trim() === 'Imported').length === 3`, 90_000).catch(async (e) => assert.fail(`${e.message}: ${J(await list())} ${J(rows(app.hub, "source"))}`));
    assert.deepEqual(rows(app.hub, "source").map((s) => [s.name.replace(/ on .*/, ""), s.path]).sort(), [["Claude", "~/.claude/projects"], ["ChatGPT", "~/.codex/sessions"], ["ChatGPT (T3 Code)", "~/t3 homes/codex/sessions"], ["ChatGPT archive", "~/.codex/archived_sessions"]].sort());

    for (const [whose, words] of Object.entries(SAID)) {
      let hit = false;
      let last = null;
      for (let i = 0; i < 80 && !hit; i++) {
        last = hubRead(app.hub, "recall.search", { query: words, limit: 5 });
        hit = J(last).includes(words);
        if (!hit) await new Promise((r) => setTimeout(r, 500));
      }
      assert.ok(hit, `${whose}: "${words}" is not in Memory: ${J(last).slice(0, 800)}`);
    }
  } finally {
    await node?.stop();
    await app.close();
  }
});
