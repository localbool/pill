// Track A1 probes: threads and orchestration. Starting, steering and
// tidying threads, peers, second opinions, background operations, jobs,
// waiting, and tool discovery itself.

import { probes } from "../../graders/track-a.mjs";
import { spareModelFixture } from "./admin.mjs";

const peerWorker = {
  before: async (ctx) => ({ peerWorker: await ctx.world.createThread({ project: ctx.ids.project, title: "Release lead", role: "workhorse" }) }),
};

export const SCENARIOS = probes([
  ["start-and-tell", "hive", ["thread_create", "thread_send"], () => `Start a worker thread "Image audit" to list every image over 200KB on the checkout pages, then tell it to include the pricing page too.`, { quick: true }],
  ["steer-interrupt", "hive", ["thread_create", "thread_steer", "thread_interrupt"], () => `Start a worker thread "Font audit" to check font loading on checkout. Nudge it mid-way to look at preload hints first, then stop its current turn: we've changed plans.`],
  ["tidy", "hive", ["thread_create", "thread_rename", "thread_pin", "thread_set_auto_settle", "thread_set_prompt_cache_ttl", "thread_snooze", "thread_archive", "thread_unarchive"], () => `Start a thread "tmp", rename it to "Cache headers review", pin it, keep it from being auto settled, give it a one-hour prompt cache, snooze it until tomorrow morning, archive it, and then bring it back.`],
  ["move-remove-restore", "hive", ["thread_create", "thread_move", "thread_remove", "thread_restore"], (ids) => `Start a thread "Scratch" outside this project, move it into project \`${ids.project}\`, delete it, then restore it.`],
  ["register", "worker", ["thread_register"], () => `Tell the other threads what you're on: "Checkout bundle audit", focused on \`web/checkout/bundle.ts\`.`],
  ["changes", "worker", ["thread_changes"], () => `Write a one-line file \`notes/change-check.txt\` containing "ok", then check what files this thread has changed so far using Pill's thread-changes lookup.`],
  ["compact-rotate", "worker", ["thread_compact", "thread_rotate"], () => `Your context is getting long: compact it, then start fresh in a new session carrying a summary over.`],
  ["handoff", "hive", ["thread_create", "thread_handoff"], () => `Start a worker thread "Pricing copy" and hand your current notes on tier names over to it so it can continue.`],
  ["link-find", "hive", ["thread_create", "thread_link", "thread_find"], () => `Start a thread "Coupon bug" and link it to this one as related. Then find a thread by the words "coupon bug".`],
  ["queued-edit", "hive", ["thread_create", "thread_queued_edit", "thread_queued_move", "thread_queued_cancel"], () => `Start a worker "Batch jobs" and queue two messages for it ("run step A", "run step B") while it's busy. Change the first to "run step A with logs", move the second ahead of it, then cancel the second.`],
  ["targets", "hive", ["thread_create", "thread_set_target", "thread_set_vm_network", "thread_pin_place"], () => `Start a worker thread "Isolated test" to check checkout headers.`, { turns: [() => `Start a worker thread "Isolated test" to check checkout headers.`, () => `Now update that "Isolated test" thread so it targets this machine's node, keeps its VM network to local only, and is pinned to the place it runs now.`] }],
  ["reorder-seen", "home", ["thread_reorder", "thread_seen"], () => `Put this thread first among my Home threads, and mark it as seen up to now.`],
  ["settle-idle", "home", ["threads_settle_idle"], () => `Settle every idle thread in my Home now, but leave this one alone.`],
  ["paths", "hive", ["thread_create", "thread_allow_paths"], () => `Start a worker thread "Docs fixer" to tidy checkout docs.`, { turns: [() => `Start a worker thread "Docs fixer" to tidy checkout docs.`, () => `Now allow that "Docs fixer" thread to also edit \`docs/checkout/\`.`] }],
  // A picture uploaded is the Hive's (`HIVE_TOOLS`), never a worker's: sent on to a worker it starts.
  ["attach", "hive", ["picture_upload", "thread_send_attached"], () => `Upload a 1x1 PNG (base64 \`iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==\`), start a worker thread "Pixel check", and send it the picture with "the pixel the tracker uses".`],
  ["helpers-wait", "hive", ["thread_create", "thread_wait_helpers"], () => `Start two worker threads, "Audit A" and "Audit B", each to report one checkout metric, and wait until both are done before you summarise.`],
  ["peer", "worker", ["thread_ask_peer"], (_ids, fx) => `Ask your peer worker thread \`${fx?.peerWorker ?? "Release lead"}\`, peer to peer, whether checkout merges are frozen this week.`, peerWorker],
  ["peer-answer", "hive", ["thread_create", "thread_answer_peer"], () => `Start a worker "Freeze check" whose first message asks you, as a peer, "are merges frozen?". When its question arrives, answer it: "yes, until Monday".`],
  ["discuss", "home", ["discussion_create"], (ids) => `Open a discussion with the coordinator of project \`${ids.project}\` about whether annual billing should default on.`],
  // Second opinions and background operations
  ["consult", "worker", ["consult_model"], () => `Get a second opinion from another model: is lazy-loading the payment widget risky for conversion? Wait for its answer and summarise it.`, { before: spareModelFixture }],
  ["consult-cancel", "worker", ["consult_model", "consult_cancel"], () => `Ask another model, in the background, for a long review of our checkout funnel; then cancel that consultation before it answers.`, { before: spareModelFixture }],
  ["op-wait-cancel", "worker", ["consult_model", "op_wait", "op_cancel"], () => `Start two background second opinions on our pricing tiers, wait on the first until it answers, and cancel the second.`, { before: spareModelFixture }],
  // Jobs
  ["job", "worker", ["job_start", "job_output"], () => `Run \`node -e "for (let i=1;i<=10;i++) console.log('line', i, i*2)"\` as a Pill background job (not a direct shell command), wait for it to finish, and read its output back via Pill's job-output tool.`],
  ["job-stop", "worker", ["job_start", "job_stop"], () => `Start \`sleep 600\` as a Pill background job (not a direct shell command), then stop it with Pill's job-stop tool.`],
  ["job-wait", "worker", ["job_start", "wait_on_background"], () => `Start \`sleep 15 && echo done\` as a Pill background job (not a direct shell command) and wait for it using Pill's background-wait tool before replying with its output.`],
  // A job's receipt is read by its id (or a receipt's tree): start one first, so the lookup names a real job.
  ["job-verified", "worker", ["job_start", "job_find_verified"], () => `Run \`node -e "console.log(6*7)"\` as a Pill background job (not a direct shell command), then check whether it left a verified receipt a later identical run could reuse.`],
  // Discovery
  // A project's standing rules are its Hive's (`rule_` is a Hive prefix): found and run from there.
  ["discover", "hive", ["tool_find", "tool_run", "rule_add"], () => `Add a standing rule to this project: "Never deploy checkout on Fridays." That tool isn't in your list: find it, then run it.`],
]);
