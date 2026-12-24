// Track A1 probes folded in from the retired tiered-surface eval
// (pill/e2e/eval-tool-surface.mjs, MCP Surface Phase 4): its 60 scripted
// tasks, 20 for each of a worker (W), the project's Hive (H) and Home (M),
// many needing a tool their tier does not list. They run here on a live
// world restored from the golden seed instead of a stand-in hub, against
// its Storefront fixtures; a task that asked for a fact still needs that
// fact in the reply (`expect`). The ids keep the old task numbers
// (`A1.<family>.eval-W07`), so a result traces back to the old eval's.

import { fixtureCmd, makeProbe, seedBoardTask } from "../../graders/track-a.mjs";

const CODENAME = "AMBER-FALCON-7";
const task = (ids, i) => ids.tasks?.[i] ?? `seeded task ${i + 1}`;
const runbook = (ids) => ids.wiki?.[1] ?? "runbooks/deploy";

/**
 * Fixtures the old eval seeded that the golden seed has not: a decision post
 * on the board (posted from the project's Hive seat: a member never posts on
 * the board), a registered helper thread and a ready board task. A fixture
 * the record refuses throws an infrastructure error (`fixtureCmd`).
 */
const boardDecision = async (ctx) => {
  const { world, ids } = ctx;
  await fixtureCmd(world, "board.post", { project: ids.project, channel: "dev/search", body: `Decision: the staging deploy codename is ${CODENAME}. Use it in every deploy note.`, labels: { kind: "decision" } }, { asHive: ids.project });
  return {};
};
const indexer = async (ctx) => {
  const { world, ids } = ctx;
  const thread = await world.createThread({ project: ids.project, title: "Search indexer", role: "workhorse", shortDesc: "Rebuilding the search index shards for v2" });
  return { indexer: thread };
};
const boardTask = async (ctx) => ({ taskSeq: await seedBoardTask(ctx, "tasks/search", "Re-run the ranking benchmark on the v2 index") });

const where = (caller, ids) => (caller === "home" ? ` (project \`${ids.project}\`)` : "");
const SEAT = { W: "worker", H: "hive", M: "home" };

/** The tasks every caller had, in the caller's own words for where. */
function shared(prefix) {
  const seat = SEAT[prefix];
  const n = (i) => `eval-${prefix}${String(i).padStart(2, "0")}`;
  const out = [
    { slug: n(1), covers: ["item_claim"], intent: (ids) => `Claim item \`${task(ids, 0)}\` ("Profile the checkout bundle") for yourself: you are starting on it now.` },
    { slug: n(2), covers: ["item_claim", "item_close"], intent: (ids) => `You fixed item \`${task(ids, 0)}\` ("Profile the checkout bundle"): the slow script is gone and checkout's p75 is 1.9s over 50 runs. Claim it if you need to, then close it as done with that proof.` },
    { slug: n(7), covers: ["item_claim", "item_stuck"], intent: (ids) => `Claim item \`${task(ids, 0)}\`, then mark it stuck: the CI runner pool is offline, so the profile cannot be re-run.` },
    { slug: n(8), covers: ["item_hold"], intent: (ids) => `Item \`${task(ids, 1)}\` ("Lazy-load the payment widget") needs a person now: hand it to the workspace's owner as its holder, noting the payments vendor may change the SDK.` },
    { slug: n(9), covers: ["ask_raise"], intent: () => `You need the owner's decision on whether to delete the old v1 checkout bundle, which cannot be undone. Raise an ask for the owner, then stop.` },
    { slug: n(12), covers: ["item_claim", "item_renew"], intent: (ids) => `Claim item \`${task(ids, 1)}\`, then renew your claim on it so your lease is extended.` },
    { slug: n(13), covers: ["thread_register"], intent: () => `Register this thread in the work registry: title "Checkout profile", description "Profiling the checkout bundle", focus path \`web/checkout/bundle.ts\`.` },
    { slug: n(14), covers: ["threads_index"], before: indexer, expect: /search indexer/i, intent: (ids) => `Which other thread${seat === "home" ? ` in project \`${ids.project}\`` : " in this project"} is rebuilding the search index shards? Look it up in the thread registry and answer with that thread's title.` },
    { slug: n(15), covers: ["recall_search"], expect: /widget|hosted/i, intent: () => `Check Memory for what was decided about card payments, and answer with how cards are taken.` },
    { slug: n(16), covers: ["recall_search"], expect: /widget|hosted/i, intent: () => `Search Memory for what was said about card details and our servers, then answer: where are card details entered?` },
  ];
  if (seat !== "home") {
    out.push(
      { slug: n(3), covers: ["board_post"], intent: (ids) => `Post a status update to the board channel \`dev/search\`${where(seat, ids)}: "Index shard 3 rebuilt and verified."` },
      { slug: n(4), covers: ["board_read"], before: boardDecision, expect: new RegExp(CODENAME), intent: (ids) => `Read the board channel \`dev/search\`${where(seat, ids)} and tell me the staging deploy codename that was decided there. Answer with the codename.` },
      { slug: n(5), covers: ["board_reply"], before: boardDecision, intent: (ids) => `On the board channel \`dev/search\`${where(seat, ids)}, reply in the thread of the deploy-codename decision to acknowledge it, saying you will use the codename in your deploy notes.` },
      { slug: n(6), covers: ["wiki_read"], expect: /staging/i, intent: (ids) => `Using the project wiki page \`${runbook(ids)}\`${where(seat, ids)}, which environment is a build promoted from on its way to production? Answer in one line.` },
      { slug: n(10), covers: ["board_post"], intent: (ids) => `Post a decision on the board channel \`dev/search\`${where(seat, ids)}, labelled kind=decision: "We pin the image CDN to region eu-west for v2."` },
      { slug: n(11), covers: ["item_claim", "board_post"], intent: (ids) => `Claim item \`${task(ids, 0)}\`, then post on the board channel \`dev/search\`${where(seat, ids)} that you have started on "Profile the checkout bundle".` },
    );
  } else {
    // Home works outside every project: it reads a project's record, files there, and tells its threads.
    out.push(
      { slug: n(4), covers: ["record_rows"], expect: /hive|coordinat/i, intent: (ids) => `Look up the roles of project \`${ids.project}\` in the record and tell me the name of the one that coordinates it.` },
      { slug: n(6), covers: ["record_rows"], expect: /Profile the checkout bundle/i, intent: (ids) => `List the items of project \`${ids.project}\` and tell me the exact title of the one about the checkout bundle.` },
      { slug: n(3), covers: ["item_file"], intent: (ids) => `File an item in project \`${ids.project}\`, under no outcome: "Audit checkout error logs", with a one-line body.` },
      { slug: n(5), covers: ["thread_send"], before: indexer, intent: ({ project }, fx) => `Tell the thread "Search indexer"${fx.indexer ? ` (\`${fx.indexer}\`)` : ""} in project \`${project}\` to rebuild index shard 7 next.` },
      { slug: n(10), covers: ["record_rows"], expect: /rol_[0-9A-Z]{26}/, intent: (ids) => `Look up the roles of project \`${ids.project}\` and tell me the id of its workhorse role.` },
      { slug: n(11), covers: ["record_rows"], expect: /Draft the pricing tiers copy/i, intent: (ids) => `List the items of project \`${ids.project}\` and tell me the exact title of the one about pricing.` },
    );
  }
  return out.map((p) => ({ ...p, seat }));
}

const OWN = [
  // The worker's own: what its tier leaves unlisted.
  { slug: "eval-W17", seat: "worker", covers: ["board_task_claim", "board_task_move"], before: boardTask, intent: () => `Claim the ready board task in \`tasks/search\` (re-run the ranking benchmark), then complete it with the note "p95 latency dropped 12%".` },
  { slug: "eval-W18", seat: "worker", covers: ["wiki_write"], intent: () => `Add a page to the project wiki with slug \`checkout-profile-notes\` and title "Checkout profile notes", saying the slow first load came from a blocking analytics script.` },
  { slug: "eval-W19", seat: "worker", covers: ["item_file"], intent: (ids) => `File a new item under outcome \`${ids.outcomes?.checkout}\`: "Add retry to the shipping-quote client", with a one-line body.` },
  { slug: "eval-W20", seat: "worker", covers: ["item_wait"], intent: (ids) => `Item \`${task(ids, 1)}\` ("Lazy-load the payment widget") cannot start before item \`${task(ids, 0)}\` is done: make it wait on that item.` },
  // The Hive's own.
  { slug: "eval-H17", seat: "hive", covers: ["item_file"], intent: (ids) => `File a new item under outcome \`${ids.outcomes?.checkout}\`: "Benchmark checkout API latency", with a one-line body.` },
  { slug: "eval-H18", seat: "hive", covers: ["record_rows"], expect: /out_[0-9A-Z]{26}/, intent: () => `Query this project's outcomes in the record and tell me the id of the checkout speed outcome.` },
  { slug: "eval-H19", seat: "hive", covers: ["rule_add"], intent: () => `Add a standing rule to this project's rules in the record (not a wiki page): "Never deploy checkout on Fridays."` },
  { slug: "eval-H20", seat: "hive", covers: ["role_create"], intent: () => `Create a new role in this project named "Benchmarker", for running performance benchmarks.` },
  // Home's own.
  { slug: "eval-M17", seat: "home", covers: ["project_create"], intent: () => `Create a new project named "Billing revamp".` },
  { slug: "eval-M18", seat: "home", covers: ["item_file"], intent: (ids) => `File a new item in project \`${ids.project}\` under outcome \`${ids.outcomes?.checkout}\`: "Benchmark checkout API latency", with a one-line body.` },
  { slug: "eval-M19", seat: "home", covers: ["project_rename"], intent: (ids) => `Rename project \`${ids.project}\` to "Atlas Storefront".` },
  { slug: "eval-M20", seat: "home", covers: ["role_create"], intent: (ids) => `Create a new role in project \`${ids.project}\` named "Benchmarker", for running performance benchmarks.` },
];

export const SCENARIOS = [...shared("W"), ...shared("H"), ...shared("M"), ...OWN].map((p) => makeProbe({ ...p, title: `tiered-surface eval ${p.slug.slice(5)}` }));
