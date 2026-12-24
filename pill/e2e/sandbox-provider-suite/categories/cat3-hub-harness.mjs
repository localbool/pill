// Category 3 on the test hub, with a harness that does what a cloud thread
// does (`--cat3-harness scripted|live`, lib/cat3harness.mjs): a thread of a
// project of its own, placed on the provider (`thread.set_target
// sandbox:<id>`), its turns run by `pill-node sandbox-server` in the
// sandbox the hub makes for it, on the scripted ACP agent (or a live
// harness). Four checks, each read back from the hub's own record:
//
//   hub-harness-turn-streams    a turn streams its pieces back through the sandbox's endpoint
//   hub-mid-turn-steer          a steer (`thread.steer`) reaches a turn while it runs, which the
//                               agent acknowledges (the engine cancels it, then prompts the steer)
//   hub-mcp-round-trip          the agent calls a Pill tool (`wiki_read`) from inside the sandbox and
//                               the hub's answer (a page only the hub holds) reaches the turn
//   hub-git-clone-branch-push   the project's repository (the run's own forge on 127.0.0.1, over
//                               TLS, behind a key) is cloned into the sandbox with no key; the agent
//                               commits on a branch, hands it to the hub (`branch_publish`) and the
//                               hub pushes it to `wip/<slug>` with the key it alone holds
//                               (`branch_push`); the forge has the commit, and neither the forge's
//                               key nor the provider's is anywhere in the sandbox
//
// Nothing reaches a real remote, and the scripted agent calls no model.

import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { madeId, readTranscript } from "../../lib/hub.mjs";
import { sleep } from "../../lib/proc.mjs";
import { startGitServer } from "../lib/gitserver.mjs";
import { skip } from "../lib/scorecard.mjs";
import { mockCalls, needCap, needHub } from "./common.mjs";

export const HARNESS_CHECKS = ["hub-harness-turn-streams", "hub-mid-turn-steer", "hub-mcp-round-trip", "hub-git-clone-branch-push"];

const nonce = () => randomBytes(5).toString("hex");

/** Each piece's text, in order (a block's pieces are deltas of one text). */
export const piecesText = (entries) => entries.map((e) => String(e?.entry?.text ?? e?.body?.text ?? e?.text ?? "")).join("");
const kindOf = (e) => e?.entry?.kind ?? e?.body?.kind ?? e?.kind ?? null;
/** The agent's own reply: its `text` pieces (transcript.rs `Text`), not a message, thinking or a tool's output. */
export const agentText = (entries) => piecesText(entries.filter((e) => kindOf(e) === "text"));

/** What a live harness is told for each marker: the same marker, in plain words around it. */
export function promptFor(mode, marker, words) {
  return mode === "live" ? `${words} (Test marker, quote it back exactly: ${marker})` : marker;
}

/**
 * Sends `text` (or calls `start()`) and waits until the thread's pieces after
 * it match `until`, or the hub says the turn failed. Returns the pieces, their
 * text and how long it took.
 */
export async function waitPieces(ctx, thread, { send = null, until, ms = 180_000, after = null }) {
  const before = after ?? (await readTranscript(ctx.hub.raw, thread)).lastSeq;
  const since = Date.now();
  if (send) {
    const sent = await ctx.hub.cmd("thread.send", { thread, text: send });
    if (!sent.ok) throw new Error(`thread.send: ${JSON.stringify(sent).slice(0, 300)}`);
  }
  const end = Date.now() + ms;
  const entries = [];
  let cursor = before;
  while (Date.now() < end) {
    const r = await readTranscript(ctx.hub.raw, thread, { after: cursor });
    if (r.ok && r.paged) {
      entries.push(...r.entries);
      cursor = r.lastSeq;
    }
    // The agent's own words alone (`text` pieces): never the prompt's echo (`message`), its thinking or a tool's output.
    const text = agentText(entries);
    if (until.test(text)) return { entries, text, ms: Date.now() - since, before, lastSeq: cursor };
    const row = (await ctx.hub.rows("thread").catch(() => [])).find((t) => t.id === thread);
    if (row?.last_turn?.how === "failed" && row.last_turn.at >= since) throw new Error(`the hub failed the turn: ${row.last_turn.reason ?? "no reason given"}; pieces: ${text.slice(-400)}`);
    await sleep(300);
  }
  const kinds = [...new Set(entries.map(kindOf))].join(", ");
  throw new Error(`no ${until} in ${ms} ms in the agent's text; pieces after #${before} (${kinds || "none"}): ${piecesText(entries).slice(-600) || "(none)"}`);
}

/** Whether a refused `harness.add` says the harness is there already (never "does not exist"). */
export const alreadyAdded = (answer) => /already\s+(exists|added|there)|is\s+already\b/i.test(JSON.stringify(answer?.error ?? answer ?? ""));

/** The thread's project, forge, page and harness: made once, before the thread's first turn makes its sandbox. */
async function setUp(ctx) {
  const h = ctx.cat3;
  if (h.setUp) return h.setUp;
  h.setUp = (async () => {
    const hub = ctx.hub;
    // A sandbox server runs a harness only where its settings reach Pill (`{address}`): the scripted agent needs
    // nothing from it, a live one is set up by whoever runs the suite.
    const settings = h.mode === "scripted" ? { "env.PILL_E2E_GATEWAY": "{address}/v1" } : (h.liveSettings ?? null);
    const ha = await hub.cmd("harness.add", { name: h.harness, version: "1", ...(settings ? { settings } : {}) });
    if (!ha.ok) {
      if (!alreadyAdded(ha)) throw new Error(`harness.add ${h.harness}: ${JSON.stringify(ha).slice(0, 300)}`);
      // Added before (a hub kept from an earlier run): its settings are made these.
      if (settings) {
        const hs = await hub.cmd("harness.set", { harness: h.harness, settings });
        if (!hs.ok) throw new Error(`harness.set ${h.harness}: ${JSON.stringify(hs).slice(0, 300)}`);
      }
    }
    const pr = await hub.cmd("project.create", { name: `${ctx.prefix} cat3 project` });
    const project = madeId(pr);
    if (!project) throw new Error(`project.create: ${JSON.stringify(pr).slice(0, 300)}`);
    // The forge: its key planted in the hub's store on stdin, never on a command line, never in the sandbox.
    const token = `pill-e2e-forge-${randomBytes(18).toString("hex")}`;
    ctx.secrets.add(token);
    const forge = await startGitServer({ root: ctx.run.dir("tmp", "forge"), cert: h.tls.cert, key: h.tls.key, token, marker: ctx.prefix, git: h.git?.git ?? null });
    h.forge = forge;
    const secretName = `git:${ctx.prefix}`;
    const s = await hub.raw.secret(secretName, token);
    if (!s.ok) throw new Error(`pill-hub secret ${secretName}: ${JSON.stringify(s).slice(0, 200)}`);
    const ga = await hub.cmd("git_account.add", { forge: "other", host: "127.0.0.1", base_url: forge.baseUrl, login: "pill-e2e", sign_in: { kind: "app", secret_ref: secretName } });
    const account = madeId(ga);
    if (!account) throw new Error(`git_account.add: ${JSON.stringify(ga).slice(0, 300)}`);
    const repos = await hub.cmd("project.set_repos", { project, repos: [{ repo: forge.repo, git_account: account, no_ai_attribution: true }] });
    if (!repos.ok) throw new Error(`project.set_repos: ${JSON.stringify(repos).slice(0, 300)}`);
    const t = await hub.cmd("thread.create", { project, title: `${ctx.prefix} cat3 ${h.mode} harness`, harness: h.harness });
    const thread = madeId(t);
    if (!thread) throw new Error(`thread.create: ${JSON.stringify(t).slice(0, 300)}`);
    hub.threads.add(thread);
    const set = await hub.cmd("thread.set_target", { thread, target: `sandbox:${ctx.hubProvider.id}` });
    if (!set.ok) throw new Error(`thread.set_target: ${JSON.stringify(set).slice(0, 300)}`);
    return { project, thread, account, forge, token };
  })();
  return h.setUp;
}

/** The sandbox a thread runs in: by the provider's own list where it shows threads, else by the hub's (`sandboxes.list`). */
export async function threadSandbox(ctx, thread) {
  const f = ctx.plugin.fields();
  if (f.live_sandboxes && f.owning_thread) {
    const { items } = await ctx.plugin.follow(["list"], "sandboxes");
    const made = items.find((s) => s.thread === thread);
    if (made) return made.id;
  }
  const r = await ctx.hub.read("sandboxes.list", { provider: ctx.hubProvider.id, list: "live", q: thread, page: 1, per_page: 50 });
  return (r?.result?.items ?? []).find((it) => it?.thread === thread)?.id ?? null;
}

/** Every file under `dir` (no links followed, at most 4 MiB each) that holds any of `values`. */
export function filesHolding(dir, values, { most = 20_000 } = {}) {
  const hits = [];
  const wanted = values.filter((v) => v && v.length >= 8).map((v) => Buffer.from(v));
  let seen = 0;
  const walk = (d) => {
    let names = [];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      if (++seen > most) return;
      const p = join(d, n);
      let st;
      try {
        st = lstatSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.size <= 4 * 1024 * 1024) {
        let b;
        try {
          b = readFileSync(p);
        } catch {
          continue;
        }
        if (wanted.some((w) => b.includes(w))) hits.push(p.slice(dir.length + 1));
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return hits;
}

export async function run(ctx, cat) {
  const h = ctx.cat3 ?? { mode: "off", why: { reason: "needs_live_harness", detail: "no category 3 harness was prepared" } };
  const need = () => {
    needHub(ctx, { node: true });
    needCap(ctx, "endpoint");
    needCap(ctx, "resume");
    if (h.why) skip(h.why.reason, h.why.detail);
    if (!ctx.hub.sandboxNode?.path) skip("sandbox_node_bin_too_large", ctx.hub.sandboxNode?.why ?? "no pill-node for the hub to put into a sandbox");
  };
  const live = h.mode === "live";
  let up = null;
  let streamed = false;

  await cat.check("hub-harness-turn-streams", async () => {
    need();
    up = await setUp(ctx);
    const n = nonce();
    const since = Date.now();
    const got = await waitPieces(ctx, up.thread, {
      send: promptFor(h.mode, `pill-e2e:hello:${n}`, "Say hello from the cloud sandbox, with the test marker's last part in your answer."),
      until: live ? new RegExp(n) : new RegExp(`scripted hello ${n} from the sandbox`),
      ms: 240_000,
    });
    const pieces = got.entries.filter((e) => kindOf(e) === "text").length;
    if (!live && pieces < 2) throw new Error(`the turn came back in ${pieces} piece(s), not streamed`);
    streamed = true;
    const made = await threadSandbox(ctx, up.thread);
    if (!made) throw new Error(`neither the provider nor the hub lists a sandbox for thread ${up.thread}: the turn did not run in one`);
    const where = `, in sandbox ${made}`;
    ctx.hubHarnessSandbox = made;
    const asked = ctx.mock ? [...new Set(mockCalls(ctx.mock).filter((c) => c.at >= since).map((c) => c.cmd))] : [];
    return `thread ${up.thread} on ${h.harness} (${h.mode}) placed on sandbox:${ctx.hubProvider.id}${where}; its turn streamed ${pieces} pieces in ${got.ms} ms over the TLS endpoint${asked.length ? `; provider asked ${asked.join(", ")}` : ""}`;
  });

  await cat.check("hub-mid-turn-steer", async () => {
    need();
    if (!streamed) skip("needs_hub_harness_turn", "the harness's first turn did not run");
    const hold = nonce();
    const steer = nonce();
    const held = await waitPieces(ctx, up.thread, {
      send: promptFor(h.mode, `pill-e2e:hold:${hold}`, "Count slowly from 1 to 200, one number per line, and keep going until told otherwise."),
      until: live ? /\b(3|three)\b/ : new RegExp(`holding ${hold} 2\\b`),
      ms: 180_000,
    });
    const t0 = Date.now();
    const s = await ctx.hub.cmd("thread.steer", { thread: up.thread, text: promptFor(h.mode, `pill-e2e:steer:${steer}`, "Stop counting now and say you were steered, with the test marker's last part.") });
    if (!s.ok) throw new Error(`thread.steer (the turn was running: ${held.text.slice(-80)}): ${JSON.stringify(s).slice(0, 300)}`);
    const acked = await waitPieces(ctx, up.thread, { until: live ? new RegExp(steer) : new RegExp(`steer-ack ${steer} after hold ${hold} \\(hold cancelled\\)`), ms: 180_000, after: held.lastSeq });
    // The steer is in the transcript as the member's message, after the held turn's pieces and before the answer.
    const all = [...held.entries, ...acked.entries];
    const msgAt = all.findIndex((e) => kindOf(e) === "message" && piecesText([e]).includes(steer));
    if (msgAt < 0) throw new Error("the steer is not in the thread's transcript as a message");
    const heldPieces = all.slice(0, msgAt).filter((e) => kindOf(e) === "text").length;
    return `a turn held (${heldPieces} pieces streamed), thread.steer sent while it ran: the steer reached it as a message and was acknowledged ${Date.now() - t0} ms later${live ? "" : " (the engine cancelled the held prompt, then prompted the steer)"}`;
  });

  await cat.check("hub-mcp-round-trip", async () => {
    need();
    if (!streamed) skip("needs_hub_harness_turn", "the harness's first turn did not run");
    const n = nonce();
    const answer = `pill-e2e-answer-${randomBytes(8).toString("hex")}`;
    const slug = `pill-e2e-${n}`;
    const w = await ctx.hub.cmd("wiki.write", { project: up.project, slug, title: `${ctx.prefix} cat3 page`, body: `# pill-e2e\n\nThe answer is ${answer}.\n`, change_summary: "pill-e2e: a page only the hub holds" });
    if (!w.ok) throw new Error(`wiki.write: ${JSON.stringify(w).slice(0, 300)}`);
    const got = await waitPieces(ctx, up.thread, {
      send: promptFor(h.mode, `pill-e2e:mcp:${n}`, `Read the project wiki page \`${slug}\` with the Pill wiki_read tool and quote the answer it gives.`),
      until: live ? new RegExp(answer) : new RegExp(`mcp-(ok|fail) ${n}:`),
      ms: 180_000,
    });
    if (!got.text.includes(answer)) throw new Error(`the hub's answer did not reach the turn: ${got.text.slice(-500)}`);
    if (!live && !new RegExp(`mcp-ok ${n}: server pill`).test(got.text)) throw new Error(`the tool call did not go through Pill's own server: ${got.text.slice(-300)}`);
    const tools = /(\d+) tools listed/.exec(got.text)?.[1];
    return `wiki_read called from inside the sandbox through the hub's Pill tool server${tools ? ` (${tools} tools listed)` : ""}: the page's answer, which no prompt held, came back into the turn`;
  });

  await cat.check("hub-git-clone-branch-push", async () => {
    need();
    if (!streamed) skip("needs_hub_harness_turn", "the harness's first turn did not run");
    const forge = up.forge;
    const n = nonce();
    const slug = `${ctx.prefix}-${n}`;
    const got = await waitPieces(ctx, up.thread, {
      send: promptFor(h.mode, `pill-e2e:git:${slug}:${n}`, `In this thread's repository, commit a file pill-e2e-${n}.txt holding "${n}" on a new branch pill-e2e-${n}, publish it with the Pill branch_publish tool, then push it with branch_push to wip/${slug}.`),
      until: live ? new RegExp(`wip/${slug}`) : new RegExp(`git-(ok|fail) ${n}:`),
      ms: 300_000,
    });
    if (!live) {
      const origin = new RegExp(`git-origin ${n}: (\\S+)`).exec(got.text)?.[1];
      if (origin !== forge.url) throw new Error(`the sandbox's checkout has origin ${origin ?? "(none)"}, not the project's ${forge.url}: ${got.text.slice(-400)}`);
      const audit = new RegExp(`cred-audit ${n}: env names \\[([^\\]]*)\\]; files \\[([^\\]]*)\\]`).exec(got.text);
      if (!audit) throw new Error(`the agent did not audit its environment: ${got.text.slice(-300)}`);
      if (audit[1].trim() || audit[2].trim()) throw new Error(`the sandbox holds what looks like a key: env [${audit[1]}], files [${audit[2]}]`);
      if (!new RegExp(`git-ok ${n}:`).test(got.text)) throw new Error(`the agent's branch did not get pushed: ${got.text.slice(-600)}`);
    }
    const remote = `wip/${slug}`;
    let commit = null;
    for (let i = 0; i < 20 && !commit; i++) {
      commit = forge.commitOf(remote);
      if (!commit) await sleep(500);
    }
    if (!commit) throw new Error(`the forge has no ${remote} (branches: ${forge.branches().join(", ")}): ${got.text.slice(-400)}`);
    const said = new RegExp(`commit ([0-9a-f]{40})`).exec(got.text)?.[1];
    if (!live && said !== commit) throw new Error(`the forge's ${remote} is at ${commit}, not the agent's commit ${said}`);
    if ((forge.fileAt(remote, `pill-e2e-${n}.txt`) ?? "").trim() !== n) throw new Error(`${remote} lacks pill-e2e-${n}.txt holding the nonce`);
    // The key went with the hub's clone and push alone: a request without it was asked for it, never served.
    if (!forge.seen.authorized) throw new Error("the forge never saw its key: the hub did not clone or push with it");
    // With the mock, the sandbox's own folder is on this machine: neither the forge's key nor the provider's is in it.
    let scanned = "";
    if (ctx.mock && ctx.hubHarnessSandbox) {
      const box = join(ctx.mock.state, "boxes", ctx.hubHarnessSandbox);
      const hits = filesHolding(box, [up.token, ctx.credential]);
      if (hits.length) throw new Error(`a key is in the sandbox's files: ${hits.slice(0, 5).join(", ")}`);
      scanned = "; the sandbox's files hold neither the forge's key nor the provider's";
    }
    return `the project's repository (${forge.url}, behind a key) cloned into the sandbox with no key (origin ${forge.url}); branch pill-e2e-${n} published and pushed by the hub to ${remote} at ${commit.slice(0, 12)} with its file; forge requests ${forge.seen.authorized} with the key, ${forge.seen.refused} asked for it${live ? "" : "; no key-like variable or credential file in the sandbox"}${scanned}`;
  });
}

/** Stops the run's forge, if category 3 started one. */
export async function stopForge(ctx) {
  try {
    await ctx.cat3?.forge?.stop();
  } catch {}
}
