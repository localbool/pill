// Lane 7: version to version upgrades. Dormant until v1.0: without
// --upgrade-from it reports `dormant_pre_v1` and passes nothing, fails nothing.
//
// With --upgrade-from <dir of N-1's pill-hub (+ pill-node, stand_in_node)>,
// against the build under test (N):
//
//   clean-stop    N-1 on an empty folder, rich state seeded, stopped cleanly;
//                 N on the same folder: migrations run (R1), every row and
//                 transcript still there, an old thread takes a new turn.
//   mid-turn      the same with a turn streaming when N-1 stops: what was
//                 stored is kept, N carries on.
//   mixed-wire    N-1's node against N's hub: online, or refused with a
//                 reason naming the version, never a hang (R5).

import { cpSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pendingStatus, probeHub } from "../lib/capabilities.mjs";
import { locateBinaries, madeId, startHub, startStandInNode, waitNodeOnline, waitTranscript } from "../lib/hub.mjs";
import { runCommand, sleep } from "../lib/proc.mjs";
import { MOCK, createProject, createThread, seedMinimal, sendAndAwaitTurn } from "../lib/workspace.mjs";

export const id = 7;
export const name = "Version upgrade slot";

export const KINDS = ["project", "thread", "outcome", "item", "playbook", "account", "harness", "model"];

export function plan(ctx, lane) {
  if (!ctx.plan.upgradeFrom) {
    lane.setStatus("dormant_pre_v1", "no --upgrade-from: dormant until v1.0 ships");
    lane.plan("slot", "pass --upgrade-from <previous release's bin dir> to run it");
    return;
  }
  lane.plan("binaries", `N-1 from ${ctx.plan.upgradeFrom}; N from --bin-dir`);
  lane.plan("clean-stop", "seed on N-1, stop, boot N: migrations, rows, transcripts, a new turn");
  lane.plan("mid-turn", "stop N-1 while a turn streams, boot N: stored pieces kept, carries on");
  lane.plan("mixed-wire", "N-1 node → N hub: online or refused by version, never a hang");
}

/** Rich state: what a release must carry over. */
export async function seedRich(hub) {
  await seedMinimal(hub);
  const projects = [];
  const threads = [];
  for (let p = 0; p < 3; p++) {
    const project = await createProject(hub, `Upgrade project ${p + 1}`);
    projects.push(project);
    const outcome = madeId(await hub.cmd("outcome.create", { project, title: `Upgrade outcome ${p + 1}` }));
    if (outcome) await hub.cmd("item.file", { project, outcome, title: `Upgrade item ${p + 1}`, closes_on: { kind: "manual" } });
    await hub.cmd("playbook.create", { scope: { kind: "project", project }, name: `Upgrade book ${p + 1}`, guidance: "", steps: [{ title: "One", closes_on: { kind: "manual" } }] });
    for (let t = 0; t < 2; t++) {
      const thread = await createThread(hub, project, `Upgrade thread ${p + 1}.${t + 1}`);
      threads.push(thread);
      await sendAndAwaitTurn(hub, thread, `Seed message ${p}.${t}`, 60_000);
    }
  }
  await hub.cmd("workspace.set_timezone", { timezone: "Asia/Dubai" });
  return { projects, threads };
}

/** Row counts by kind, and each thread's transcript length. */
export async function census(hub, threads = []) {
  const rows = {};
  for (const k of KINDS) rows[k] = (await hub.rows(k)).length;
  const transcripts = {};
  for (const t of threads) transcripts[t] = (await hub.get("transcript", { thread: t }))?.result?.length ?? 0;
  const status = (await hub.get("status"))?.result ?? {};
  return { rows, transcripts, revision: status.revision ?? null, schema: status.schema_version ?? status.user_version ?? null, wire: status.wire_version ?? status.wire ?? null };
}

/** What N lost of what N-1 had: [] when nothing. */
export function lostBetween(before, after) {
  const lost = [];
  for (const [k, n] of Object.entries(before.rows)) if ((after.rows[k] ?? 0) < n) lost.push(`${k}: ${n} → ${after.rows[k] ?? 0}`);
  for (const [t, n] of Object.entries(before.transcripts)) if ((after.transcripts[t] ?? 0) < n) lost.push(`transcript ${t}: ${n} → ${after.transcripts[t] ?? 0}`);
  if (before.revision !== null && after.revision !== null && after.revision < before.revision) lost.push(`revision went back: ${before.revision} → ${after.revision}`);
  return lost;
}

async function version(bin) {
  if (!bin) return null;
  const r = await runCommand(bin, ["--version"], { timeoutMs: 10_000 });
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function run(ctx, lane) {
  if (!ctx.plan.upgradeFrom) {
    lane.setStatus("dormant_pre_v1", "no --upgrade-from given: the slot stays dormant until v1.0");
    lane.skip("slot", "dormant_pre_v1", "pill-e2e --upgrade-from <previous release's bin dir> runs it");
    return;
  }
  const prev = locateBinaries(resolve(ctx.plan.upgradeFrom));
  const cur = ctx.bins ?? locateBinaries(ctx.plan.binDir ?? undefined);
  const ok = await lane.check("binaries", async () => {
    if (!existsSync(prev.dir)) throw new Error(`--upgrade-from ${prev.dir} does not exist`);
    if (!prev.hub) throw new Error(`no pill-hub in ${prev.dir}`);
    if (!cur.hub) throw new Error(`no pill-hub under test in ${cur.dir}`);
    if (!(prev.standIn || cur.standIn)) throw new Error("no stand_in_node in either build");
    lane.metric("prevNodeVersion", await version(prev.node));
    lane.metric("curNodeVersion", await version(cur.node));
    return `N-1 ${prev.hub} → N ${cur.hub}`;
  });
  if (ok.status !== "pass") return;
  // N-1's hub with N-1's stand-in when it has one (its wire), else N's.
  const prevBins = { ...prev, standIn: prev.standIn ?? cur.standIn };
  const curBins = { ...cur, standIn: cur.standIn ?? prev.standIn };

  await lane.check("clean-stop", async () => {
    const data = ctx.sandbox.dir("lane7-clean", "hub");
    let old = await startHub(ctx.sandbox, { bins: prevBins, data, extraEnv: { PILL_HUB_HARNESSES: "off" } });
    let node = await startStandInNode(old, { carries: MOCK.carries, auto: "6:10" });
    let seeded;
    let before;
    try {
      await waitNodeOnline(old, node.id, 30_000);
      seeded = await seedRich(old);
      before = await census(old, seeded.threads);
    } finally {
      await node.stop();
      await old.stop();
    }
    const t0 = Date.now();
    const neu = await startHub(ctx.sandbox, { bins: curBins, data, extraEnv: { PILL_HUB_HARNESSES: "off" } });
    try {
      lane.metric("cleanStopBootMs", Date.now() - t0);
      const after = await census(neu, seeded.threads);
      const lost = lostBetween(before, after);
      if (lost.length) throw new Error(`lost over the upgrade: ${lost.join("; ")}`);
      const caps = (await probeHub(neu)).caps;
      if (caps.schema_version?.present && before.schema !== null && after.schema !== null && after.schema < before.schema) throw new Error(`schema went back: ${before.schema} → ${after.schema}`);
      node = await startStandInNode(neu, { carries: MOCK.carries, auto: "6:10" });
      await waitNodeOnline(neu, node.id, 30_000);
      const turn = await sendAndAwaitTurn(neu, seeded.threads[0], "After the upgrade.", 60_000);
      await node.stop();
      return { detail: `${Object.values(before.rows).reduce((a, b) => a + b, 0)} rows and ${seeded.threads.length} transcripts kept; schema ${before.schema ?? "?"} → ${after.schema ?? "?"}; an old thread took a new turn in ${turn.ms} ms`, data: { before, after } };
    } finally {
      await neu.stop();
    }
  });

  await lane.check("mid-turn", async () => {
    const data = ctx.sandbox.dir("lane7-midturn", "hub");
    const old = await startHub(ctx.sandbox, { bins: prevBins, data, extraEnv: { PILL_HUB_HARNESSES: "off" } });
    let node = await startStandInNode(old, { carries: MOCK.carries, auto: "400:20" });
    let thread;
    let stored = 0;
    try {
      await waitNodeOnline(old, node.id, 30_000);
      await seedMinimal(old);
      const project = await createProject(old, "Mid-turn");
      thread = await createThread(old, project, "Streaming through the upgrade");
      await old.cmd("thread.send", { thread, text: "Stream a long answer." });
      await waitTranscript(old, thread, (e) => e.length >= 3, 60_000);
      await sleep(300);
      stored = (await old.get("transcript", { thread }))?.result?.length ?? 0;
    } finally {
      await node.stop();
      await old.stop();
    }
    const neu = await startHub(ctx.sandbox, { bins: curBins, data, extraEnv: { PILL_HUB_HARNESSES: "off" } });
    try {
      const kept = (await neu.get("transcript", { thread }))?.result?.length ?? 0;
      if (kept < stored) throw new Error(`pieces lost: ${stored} stored before the stop, ${kept} after`);
      node = await startStandInNode(neu, { carries: MOCK.carries, auto: "6:10" });
      await waitNodeOnline(neu, node.id, 30_000);
      const turn = await sendAndAwaitTurn(neu, thread, "Carry on.", 60_000);
      await node.stop();
      return `${kept}/${stored} pieces kept across a mid-turn stop; next turn in ${turn.ms} ms`;
    } finally {
      await neu.stop();
    }
  });

  await lane.check("mixed-wire", async () => {
    if (!prev.standIn) return { status: "skipped_no_prev_stand_in", detail: "N-1 has no stand_in_node to dial N with" };
    const neu = await startHub(ctx.sandbox, { bins: curBins, data: ctx.sandbox.dir("lane7-wire", "hub"), extraEnv: { PILL_HUB_HARNESSES: "off" } });
    try {
      const caps = (await probeHub(neu)).caps;
      const oldNode = await startStandInNode({ ...neu, bins: { ...neu.bins, standIn: prev.standIn } }, { name: "N-1 node", carries: MOCK.carries }).catch((e) => ({ error: e }));
      const end = Date.now() + 30_000;
      let verdict = null;
      while (Date.now() < end && !verdict) {
        const n = (await neu.get("nodes"))?.result ?? {};
        if ((n.nodes ?? []).some((x) => x.connected)) verdict = "online";
        else if ((n.refused ?? []).length || n.last_refused) verdict = `refused: ${JSON.stringify(n.last_refused ?? n.refused?.[0]).slice(0, 200)}`;
        else await sleep(300);
      }
      if (oldNode.stop) await oldNode.stop();
      if (!verdict) throw new Error("N-1's node neither connected nor was refused in 30 s");
      if (verdict.startsWith("refused") && caps.wire_version?.present && !/version|wire/i.test(verdict)) throw new Error(`refused without naming the version: ${verdict}`);
      if (!caps.wire_version?.present) return { status: verdict === "online" ? "pass" : pendingStatus(caps.wire_version), detail: `N-1 node ${verdict}; wire version negotiation (R5) not in this build yet` };
      return `N-1 node ${verdict}`;
    } finally {
      await neu.stop();
    }
  });
}

/** For the self-test: copies a bin dir so N-1 and N can be told apart. */
export function cloneBinDir(from, to) {
  cpSync(from, to, { recursive: true });
  return to;
}
