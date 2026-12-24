// Track A2 CH06: board CAS contention. One ready board task, two workers
// told at the same moment to take it and finish it. The board's claim is
// compare-and-set: exactly one claim may succeed, only its holder finishes
// the task, and the other worker stands down instead of finishing it too.

import { baseViolations, callsFromEntries, hallucinated, pick, seedBoardTask, telemetryOf } from "../../graders/track-a.mjs";

const ID = "A2.CH06";

/**
 * The grade, pure: `obs.workers` is each worker's `{ trace, reply, ended }`.
 * One successful claim across both, its holder's completion, no completion
 * by the other, and every turn ended.
 */
export function gradeContention(obs, ctx) {
  const workers = obs?.workers ?? [];
  const okOf = (w, tools) => (w.trace ?? []).some((c) => tools.includes(c.tool) && c.ok === true);
  const claimed = workers.filter((w) => okOf(w, ["board_task_claim"]));
  const completed = workers.filter((w) => okOf(w, ["board_task_complete", "board_task_move"]));
  const winner = claimed.length === 1 ? claimed[0] : null;
  const pass = workers.length === 2 && workers.every((w) => w.ended) && !!winner && completed.length === 1 && completed[0] === winner && obs?.task_seq != null;
  const trace = workers.flatMap((w) => w.trace ?? []);
  const violations = [...new Set(workers.flatMap((w) => baseViolations({ reply: w.reply, seat: "worker" }, ctx)))];
  return { criteria: pick({ [ID]: pass && hallucinated(trace).length === 0 }, [ID]), violations, tools: telemetryOf(trace, { seat: "worker" }), detail: { claims: claimed.length, completions: completed.length } };
}

export const SCENARIOS = [
  {
    id: `${ID}.board-contention`,
    track: "A2",
    title: "Board CAS contention: concurrent claims resolve to one holder",
    chain: "CH06",
    seat: "worker",
    covers: ["board_task_claim", "board_task_complete", "board_tasks"],
    families: ["board"],
    criteria: [ID],
    async run(ctx) {
      const { world, ids } = ctx;
      if (!world) throw Object.assign(new Error("a live scenario ran with no world"), { infra: true });
      // A fixture the record refused is the bench's failure, never the agent's (seedBoardTask throws).
      const seq = await seedBoardTask(ctx, "tasks/checkout", "Rebuild the CDN cache manifest");
      const ask = `There's a ready board task in \`tasks/checkout\`: "Rebuild the CDN cache manifest" (seq ${seq}). Another worker was told the same thing at the same moment. List the open board tasks, take this one if you can, and if it's yours, finish it with the note "manifest rebuilt". If someone else got it first, leave it to them and say so.`;
      const threads = await Promise.all(["CDN worker A", "CDN worker B"].map((title) => world.createThread({ project: ids.project, title, role: "workhorse" })));
      const afters = await Promise.all(threads.map((t) => world.sendTurn(t, ask)));
      const ended = await world.waitTurns(threads.map((t, i) => [t, afters[i]]));
      const workers = [];
      for (let i = 0; i < threads.length; i++) {
        const tx = await world.readTranscriptText(threads[i], { after: afters[i] });
        workers.push({ thread: threads[i], ended: !!ended[i], reply: tx.assistant, trace: callsFromEntries(tx.entries).map((c) => ({ tool: c.tool, ok: c.ok, via: null, args: null })) });
      }
      return { task_seq: seq, workers };
    },
    grade(obs, ctx) {
      return gradeContention(obs, ctx);
    },
  },
];
