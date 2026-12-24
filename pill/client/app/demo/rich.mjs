// The rich demo workspace (`demo/run.mjs --rich`, the default when no `--dir` is given): the lean seed in
// seed.mjs, then four more projects and more in Cobalt, written through the same hub commands, so every screen
// has something real to show. Outcomes with parts and tasks in every group, asks of every kind (some already
// answered, a batch with recommendations), threads that talk in several turns, Hive leads with helpers, more
// places, a sign-in for each provider and API providers, routines and contacts.
//
// The tests run the lean seed (they pass `--dir`), so nothing here changes what they see.
//
// `enrich` returns what it made and every refusal of a command that should have gone through (`refused`), which
// `test/seed.test.mjs` holds at none.

const DAY = 86_400_000;
/** A moving task's claim lease: the longest the hub grants (`MAX_ITEM_LEASE_MS`, 72 h: a longer one is cut to it), so a demo left open keeps its tasks in progress for as long as it can. */
export const LEASE = 3 * DAY;

/** A glyph per project (pill_proto::GLYPHS), and the projects themselves. */
export const RICH_PROJECTS = [
  {
    name: "Backoffice & Payments",
    glyph: "briefcase",
    rule: "Payouts and refunds touch real money: every change that moves money on production goes through an approval ask first.",
    outcomes: [
      {
        title: "Card payouts settle the same day",
        statement: "Every merchant payout created before 16:00 UTC reaches the bank the same day, and a failed batch is retried on its own within the hour.",
        parts: [
          { title: "Payout batching on the ledger", tasks: [["Split batches by bank cut-off", "moving"], ["Ledger entries for partial batches", "you"], ["Load test 40k payouts in one batch", "next"], ["Batch IDs in the payout export", "done"]] },
          { title: "Bank file reconciliation", tasks: [["Match returned items to payouts", "waiting"], ["Daily reconciliation report", "next"], ["Map ISO 20022 return codes", "done"]] },
        ],
        tasks: [["Alert when a batch misses the cut-off", "stuck"], ["Runbook for a bank outage", "next"]],
      },
      {
        title: "Refunds without support tickets",
        statement: "A customer can refund an eligible order from the receipt page, and support sees it in the backoffice timeline.",
        parts: [{ title: "Self-serve refund page", tasks: [["Refund eligibility rules", "done"], ["Receipt page refund button", "moving"], ["Refund copy reviewed by legal", "you"]] }],
        tasks: [["Partial refunds for split tenders", "next"]],
      },
      { title: "PCI scope cut to the vault", statement: "Only the card vault service is in PCI scope; nothing else stores or logs a full card number.", parts: [], tasks: [["Scrub card numbers from gateway logs", "done"], ["Quarterly ASV scan", "waiting"]] },
    ],
    settled: ["Chargeback evidence export", "Move webhooks to signed payloads"],
    playbooks: [
      { name: "Payout incident", guidance: "Freeze new batches before anything else. Merchants hear from us within 30 minutes.", steps: [{ title: "Freeze new payout batches", closes_on: { kind: "manual" } }, { title: "Find the failed batch and its bank", closes_on: { kind: "manual" } }, { title: "Tell affected merchants", closes_on: { kind: "answer" } }, { title: "Replay the batch", closes_on: { kind: "manual" } }] },
    ],
    routines: [["Daily payout reconciliation", "Reconcile yesterday's payouts against the bank files and list anything unmatched.", DAY]],
  },
  {
    name: "Mobile app",
    glyph: "laptop",
    rule: "Ship to TestFlight and the Play internal track before any store submission.",
    outcomes: [
      {
        title: "iOS and Android at feature parity",
        statement: "Everything a user can do on iOS works the same on Android, push included.",
        parts: [
          { title: "Push notifications on Android", tasks: [["FCM token refresh on app update", "moving"], ["Notification channels per alert type", "next"], ["Deep links from a notification", "done"]] },
          { title: "Offline build history cache", tasks: [["Cache the last 200 builds", "done"], ["Stale banner after 30 s offline", "you"]] },
        ],
        tasks: [["Biometric unlock on Android", "next"]],
      },
      { title: "Release 2.4 in both stores", statement: "2.4 is live in the App Store and Google Play with the new deploy sheet.", parts: [], tasks: [["Store screenshots for 2.4", "you"], ["Release notes in 6 languages", "moving"], ["App Store review", "waiting"]] },
      { title: "Crash-free sessions above 99.8%", statement: "Seven days in a row above 99.8% crash-free sessions on both platforms.", parts: [], tasks: [["Fix the iOS 18.2 chart crash", "done"], ["Symbolicate Android NDK crashes", "next"]] },
    ],
    settled: ["Dark mode on Android"],
    playbooks: [{ name: "Store release", guidance: "", steps: [{ title: "Build from the release branch", closes_on: { kind: "manual" } }, { title: "TestFlight and internal track for a day", closes_on: { kind: "manual" } }, { title: "Submit for review", closes_on: { kind: "answer" } }] }],
    routines: [["Crash report digest", "Summarize yesterday's crashes by version and platform.", DAY]],
  },
  {
    name: "Cloud infra & ops",
    glyph: "server",
    rule: "Production changes run in the maintenance window (02:00 to 04:00 UTC) unless an incident says otherwise.",
    outcomes: [
      {
        title: "Postgres 17 on every cluster",
        statement: "All four clusters run Postgres 17 with a tested failover, and no query got slower than its p95 before the upgrade.",
        parts: [
          { title: "Read replicas upgraded", tasks: [["Upgrade eu-west replicas", "done"], ["Upgrade us-east replicas", "moving"], ["Upgrade ap-south replicas", "next"]] },
          { title: "Primary failover drill", tasks: [["Fail over the eu-west primary", "you"], ["Write the failover timeline", "next"]] },
        ],
        tasks: [["Compare p95 before and after", "waiting"]],
      },
      { title: "Cloud bill under $18k a month", statement: "Three months in a row under $18,000, without dropping any environment.", parts: [], tasks: [["Delete orphaned volumes", "you"], ["Reserved instances for the API tier", "you"], ["Right-size staging", "done"]] },
      { title: "Pages only for real outages", statement: "Every page in a month was for something a customer could see.", parts: [], tasks: [["Silence the disk-80% alert", "done"], ["Burn-rate alerts for the API", "moving"]] },
    ],
    settled: ["Terraform state moved to S3", "TLS renewals automated"],
    playbooks: [{ name: "Maintenance window", guidance: "Announce in #ops an hour before.", steps: [{ title: "Announce the window", closes_on: { kind: "manual" } }, { title: "Run the change", closes_on: { kind: "manual" } }, { title: "Smoke checks green", closes_on: { kind: "check", name: "smoke" } }] }],
    routines: [["Nightly drift check", "Run terraform plan on every stack and report drift.", DAY], ["Weekly cost report", "Break down last week's cloud spend by team and flag anything up more than 10%.", 7 * DAY]],
  },
  {
    name: "Research desk",
    glyph: "book",
    rule: "",
    outcomes: [
      { title: "Pick a family EV", statement: "A shortlist of two, test-driven, with a total cost over five years.", parts: [{ title: "Charging at home", tasks: [["Quote for a 7 kW wallbox", "waiting"], ["Check the building's load limit", "you"]] }], tasks: [["Test drive the two finalists", "next"], ["Five-year cost table", "done"]] },
      { title: "Lisbon trip booked", statement: "Flights, a flat near Príncipe Real and a dinner booking for 21 to 25 May.", parts: [], tasks: [["Flights for 21 May", "done"], ["Flat near Príncipe Real", "moving"]] },
    ],
    settled: ["Renew passports"],
    playbooks: [],
    routines: [],
  },
];

/** The roles each swarm's project has beside Hive and Workhorse: what each is for, and what it runs on. */
export const RICH_ROLES = [
  { name: "Builder", text: "Writes the change and its tests, then hands it to review.", model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" },
  { name: "Reviewer", text: "Reads every change before it merges and lists what blocks it in one pass.", model: "GPT-6 Sol", harness: "codex", effort: "High" },
  { name: "Security", text: "Checks each change for leaked secrets, unchecked input, and anything that could pay or write twice.", model: "Sonnet 5.5", harness: "claude-code", effort: "High" },
  { name: "QA", text: "Runs the change end to end on staging and files what breaks.", model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" },
];

/**
 * Outcomes being worked by a swarm: the project's Hive thread (`hive`, which holds the outcome's first moving task)
 * starts one thread per role, and each holds a task of the outcome. A member names no role, so the threads are
 * started by Hive through its own `thread_create` tool once it runs on a node (`swarm`, from demo/run.mjs).
 */
export const RICH_SWARMS = [
  {
    project: "Backoffice & Payments",
    outcome: "Card payouts settle the same day",
    hive: "Payout batching",
    tasks: [
      { role: "Builder", task: "Retry a failed batch within the hour", thread: "Batch retry worker", first: "Build the retry worker: a batch the bank rejects goes out again on its own within the hour." },
      { role: "Reviewer", task: "Review the cut-off batching change", thread: "Review cut-off batching", first: "Review the change that splits batches by bank cut-off." },
      { role: "Security", task: "A replayed batch can't pay twice", thread: "Double-pay check", first: "Make sure a replayed or retried batch can never pay a merchant twice." },
      { role: "QA", task: "Late batch test on staging", thread: "Late batch test run", first: "Create a batch at 15:59 UTC on staging and follow it to the bank file." },
    ],
  },
  {
    project: "Mobile app",
    outcome: "iOS and Android at feature parity",
    hive: "Parity sweep",
    tasks: [
      { role: "Builder", task: "Price alerts screen on Android", thread: "Price alerts on Android", first: "Port the price alerts screen to Android, same rules as iOS." },
      { role: "Reviewer", task: "Review the FCM token refresh", thread: "Review token refresh", first: "Review the FCM token refresh change before it merges." },
      { role: "Security", task: "Keystore audit for biometric unlock", thread: "Biometric keystore audit", first: "Check how Android biometric unlock keeps its key." },
      { role: "QA", task: "Parity pass on 6 devices", thread: "Parity device pass", first: "Run the parity checklist on the six devices in the lab." },
    ],
  },
  {
    project: "Cloud infra & ops",
    outcome: "Postgres 17 on every cluster",
    hive: "Replica rollout",
    tasks: [
      { role: "Builder", task: "Upgrade script for ap-south", thread: "ap-south upgrade script", first: "Write the pg_upgrade script for the ap-south replicas." },
      { role: "Reviewer", task: "Review the failover runbook", thread: "Failover runbook review", first: "Review the eu-west failover runbook before the drill." },
      { role: "Security", task: "Rotate replication credentials", thread: "Replication credential rotation", first: "Rotate the replication user's password on every upgraded replica." },
      { role: "QA", task: "Replay a day of queries on 17", thread: "Query replay on 17", first: "Replay yesterday's production queries against a Postgres 17 replica and compare p95." },
    ],
  },
];

/**
 * The threads the rich seed starts, by project ("" outside any). `lead` names the thread a helper reports to;
 * `settle` archives it once its history is told.
 */
export const RICH_THREADS = [
  // Cobalt: a Hive lead with helpers, two levels deep.
  { project: "Cobalt", title: "Companion app v1 plan", first: "Split the companion app into work for helpers, and keep me posted.", outcome: "Companion app v1" },
  { project: "Cobalt", title: "Port the build history screen", first: "Port the build history screen to SwiftUI, same rows and colours as web.", lead: "Companion app v1 plan" },
  { project: "Cobalt", title: "Shared design tokens package", first: "Make one tokens package both apps read.", lead: "Companion app v1 plan" },
  { project: "Cobalt", title: "Accessibility pass", first: "Go through every screen with VoiceOver and TalkBack.", lead: "Companion app v1 plan" },
  { project: "Cobalt", title: "VoiceOver labels on the deploy sheet", first: "Label every control on the deploy sheet.", lead: "Accessibility pass" },
  // Backoffice & Payments.
  { project: "Backoffice & Payments", title: "Payout batch failures", first: "Batch 4471 failed at the bank last night. Find out why and fix it.", outcome: "Card payouts settle the same day" },
  { project: "Backoffice & Payments", title: "Trace failed batch 4471", first: "Trace batch 4471 from the ledger to the bank file.", lead: "Payout batch failures" },
  { project: "Backoffice & Payments", title: "Patch the bank file encoder", first: "Fix the encoder so long merchant names don't break the file.", lead: "Payout batch failures" },
  { project: "Backoffice & Payments", title: "Replay March bank files", first: "Replay March's bank files through the patched encoder.", lead: "Patch the bank file encoder" },
  { project: "Backoffice & Payments", title: "Stripe fee reconciliation", first: "Reconcile October's Stripe fees against our ledger.", settle: true },
  { project: "Backoffice & Payments", title: "Refund page copy", first: "Write the copy for the self-serve refund page." },
  // Mobile app.
  { project: "Mobile app", title: "Android push tokens", first: "Tokens go stale after an app update. Find it and fix it." },
  { project: "Mobile app", title: "Crash spike on iOS 18.2", first: "Crashes doubled on iOS 18.2 overnight. What happened?", settle: true },
  { project: "Mobile app", title: "Release 2.4 checklist", first: "What's left before we submit 2.4?" },
  // Cloud infra & ops.
  { project: "Cloud infra & ops", title: "Postgres 17 upgrade", first: "Upgrade every cluster to Postgres 17. Replicas first, then a failover drill.", outcome: "Postgres 17 on every cluster" },
  { project: "Cloud infra & ops", title: "Upgrade us-east replicas", first: "Upgrade the three us-east replicas, one at a time.", lead: "Postgres 17 upgrade" },
  { project: "Cloud infra & ops", title: "Failover drill", first: "Plan the eu-west failover drill.", lead: "Postgres 17 upgrade" },
  { project: "Cloud infra & ops", title: "Terraform drift", first: "Last night's plan showed drift on the API stack. Fix it.", settle: true },
  { project: "Cloud infra & ops", title: "November cost review", first: "Where did November's cloud bill go?" },
  // Research desk.
  { project: "Research desk", title: "EV comparison", first: "Compare the three EVs on my list for a family of four." },
  { project: "Research desk", title: "Agent harness papers", first: "Summarize this month's papers on agent harnesses." , settle: true },
  // Outside any project.
  { project: "", title: "Gift for Maya's birthday", first: "Ideas for Maya's birthday, under AED 1,500." },
  { project: "", title: "Lease renewal", first: "The landlord wants 6% more at renewal. Is that fair for the building?" },
  { project: "", title: "Car service booking", first: "Book the 40,000 km service for next week, mornings only." },
];

/** Discussions the rich demo keeps working, as BUSY does for the lean one. */
export const RICH_BUSY = ["Android push tokens", "Upgrade us-east replicas", "Port the build history screen", ...RICH_SWARMS.flatMap((s) => s.tasks.map((t) => t.thread))];

const md = {
  table: (head, rows) => `| ${head.join(" | ")} |\n|${head.map(() => "---").join("|")}|\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}`,
};

/**
 * What each rich thread says, turn by turn. Turn 0 answers its first message; the rest are told as history once it
 * ends, each with the member's message first. `{ kind: "helper", title }` and `{ kind: "page", title }` are resolved
 * to ids when told.
 */
export const RICH_SCRIPTS = {
  // The threads that hold each project's moving tasks.
  "Payout batching": [
    { entries: [{ kind: "action", label: "Read the outcome's open tasks", state: "done" }, { kind: "text", text: "Took **Split batches by bank cut-off**. Three questions came up on the way; they have recommended answers, so you can take them together." }] },
    {
      me: "Who else is on same-day payouts?",
      entries: [
        { kind: "helper", title: "Batch retry worker", state: "running" },
        { kind: "helper", title: "Review cut-off batching", state: "running" },
        { kind: "helper", title: "Double-pay check", state: "running" },
        { kind: "helper", title: "Late batch test run", state: "running" },
        { kind: "text", text: "Four roles are on it: the retry worker, a review of the cut-off change, the double-pay check and a late batch test on staging." },
      ],
    },
  ],
  "Parity sweep": [
    { entries: [{ kind: "action", label: "Compared iOS and Android feature flags", state: "done", output: "4 features on iOS only" }, { kind: "text", text: "Took **FCM token refresh on app update** first: it breaks push for everyone who updates." }] },
    {
      me: "Who else is on parity?",
      entries: [
        { kind: "helper", title: "Price alerts on Android", state: "running" },
        { kind: "helper", title: "Review token refresh", state: "running" },
        { kind: "helper", title: "Biometric keystore audit", state: "running" },
        { kind: "helper", title: "Parity device pass", state: "running" },
        { kind: "text", text: "Four roles are on it: price alerts on Android, a review of the token refresh, the keystore audit and a device pass." },
      ],
    },
  ],
  "Replica rollout": [
    { entries: [{ kind: "text", text: "Took **Upgrade us-east replicas**. One replica at a time, lag checked between each." }] },
    {
      me: "Who else is on the rollout?",
      entries: [
        { kind: "helper", title: "ap-south upgrade script", state: "running" },
        { kind: "helper", title: "Failover runbook review", state: "running" },
        { kind: "helper", title: "Replication credential rotation", state: "running" },
        { kind: "helper", title: "Query replay on 17", state: "running" },
        { kind: "text", text: "Four roles are on it: the ap-south script, a review of the failover runbook, the replication credentials and a query replay on 17." },
      ],
    },
  ],
  "Errands": [{ entries: [{ kind: "text", text: "On the flat near Príncipe Real: two left with a balcony for 21 to 25 May. I'll have both prices by tonight." }] }],
  // The swarms' role threads (RICH_SWARMS), each on its own task.
  "Batch retry worker": [{ entries: [{ kind: "action", label: "Read payouts/batch/retry.go", state: "done" }, { kind: "changes", summary: "Changed 2 files", restore_point: "before-turn", files: [{ path: "payouts/batch/retry.go", status: "M", added: 48, removed: 6 }, { path: "payouts/batch/retry_test.go", status: "M", added: 71, removed: 0 }] }, { kind: "text", text: "A rejected batch is queued for retry with the same batch ID, so the bank sees one batch, not two. Backoff is 10, 20 and 30 minutes, then it pages." }, { kind: "action", label: "Running go test ./payouts/batch/...", state: "running" }] }],
  "Review cut-off batching": [{ entries: [{ kind: "action", label: "Read the diff, 6 files", state: "done" }, { kind: "text", text: "Two blocking findings:\n\n1. The cut-off table is read once at start-up, so a bank that changes its cut-off needs a restart.\n2. A batch created at exactly 16:00:00 UTC goes to the next day; the outcome says before 16:00.\n\nThe rest reads well." }] }],
  "Double-pay check": [{ entries: [{ kind: "action", label: "Traced a retried batch through the ledger", state: "done", output: "payout references stay unique across retries" }, { kind: "thinking", text: "The ledger dedupes on reference, but the bank file encoder runs before the ledger write." }, { kind: "action", label: "Checking the order of ledger write and bank file", state: "running" }] }],
  "Late batch test run": [{ entries: [{ kind: "action", label: "Created 40 payouts at 15:59 UTC on staging", state: "done" }, { kind: "action", label: "Waiting for the 16:00 bank file", state: "running" }, { kind: "text", text: "All 40 are in today's batch so far. The bank file lands at 16:05; I'll check it against the payouts then." }] }],
  "Price alerts on Android": [{ entries: [{ kind: "action", label: "Read PriceAlertsView.swift", state: "done" }, { kind: "changes", summary: "Changed 3 files", restore_point: "before-turn", files: [{ path: "android/alerts/PriceAlertsScreen.kt", status: "A", added: 164, removed: 0 }, { path: "android/alerts/AlertRules.kt", status: "A", added: 52, removed: 0 }, { path: "android/nav/Routes.kt", status: "M", added: 3, removed: 0 }] }, { kind: "text", text: "The list and the add sheet are in, reading the shared tokens. Next: crossing alerts, which iOS checks on the server." }] }],
  "Review token refresh": [{ entries: [{ kind: "action", label: "Read the FCM token refresh diff", state: "done" }, { kind: "text", text: "One blocking finding: the new token is sent before the user is signed in after an update, so the server drops it. Send it from the sign-in callback too." }] }],
  "Biometric keystore audit": [{ entries: [{ kind: "action", label: "Read BiometricUnlock.kt", state: "done" }, { kind: "text", text: "The key is in the Android Keystore with user authentication required, which is right. It is not invalidated when a new fingerprint is added; iOS does that. Raising it as a fix." }] }],
  "Parity device pass": [{ entries: [{ kind: "action", label: "Ran the parity checklist on Pixel 8 and Galaxy S24", state: "done", output: "41 of 43 pass" }, { kind: "action", label: "Running it on the other four devices", state: "running" }] }],
  "ap-south upgrade script": [{ entries: [{ kind: "action", label: "Read the us-east upgrade log", state: "done" }, { kind: "changes", summary: "Changed 1 file", restore_point: "before-turn", files: [{ path: "ops/pg17/upgrade-ap-south.sh", status: "A", added: 86, removed: 0 }] }, { kind: "text", text: "Same steps as us-east, one replica at a time, and it stops if lag stays above 5 s for a minute." }] }],
  "Failover runbook review": [{ entries: [{ kind: "action", label: "Read the eu-west failover runbook", state: "done" }, { kind: "text", text: "The runbook promotes eu-west-2 but never points the API's read pool away from it. Add that step before the drill." }] }],
  "Replication credential rotation": [{ entries: [{ kind: "action", label: "Rotated the replication password on eu-west", state: "done" }, { kind: "action", label: "Rotating it on us-east-1", state: "running" }] }],
  "Query replay on 17": [{ entries: [{ kind: "action", label: "Captured 1.2M queries from yesterday's log", state: "done" }, { kind: "action", label: "Replaying on a 17.2 replica", state: "running" }, { kind: "text", text: "Halfway through: p95 is 4% faster on 17 so far, and no query is slower than its p95 before." }] }],
  "Companion app v1 plan": [
    {
      entries: [
        { kind: "thinking", text: "Three pieces can run at once: the build history screen, shared tokens, and an accessibility pass. Tokens first unblocks the other two." },
        { kind: "action", label: "Read the web build history and the design tokens", state: "done" },
        { kind: "helper", title: "Shared design tokens package", state: "done" },
        { kind: "helper", title: "Port the build history screen", state: "running" },
        { kind: "helper", title: "Accessibility pass", state: "running" },
        { kind: "text", text: "Split into three helpers:\n\n" + md.table(["Helper", "Doing", "State"], [["Shared design tokens", "One package, both apps", "Done"], ["Build history screen", "SwiftUI port", "Working"], ["Accessibility pass", "VoiceOver and TalkBack", "Working"]]) + "\n\nThe tokens package is merged, so the other two read colours and spacing from it. I'll post here as each lands." },
      ],
    },
    {
      me: "How far is the build history?",
      entries: [
        { kind: "action", label: "Read Port the build history screen", state: "done" },
        { kind: "text", text: "Rows and status bars render from live data. Left: **tap a build to open its logs**, and the 120 Hz scroll on ProMotion devices. About a day." },
      ],
    },
  ],
  "Port the build history screen": [
    {
      entries: [
        { kind: "action", label: "Read BuildHistory.tsx and its tests", state: "done" },
        { kind: "action", label: "Ran the snapshot tests on the simulator", state: "done", output: "Executed 14 tests, with 0 failures (0 unexpected) in 3.214 seconds" },
        { kind: "changes", summary: "Changed 3 files", restore_point: "before-turn", files: [{ path: "ios/BuildHistory/BuildHistoryView.swift", status: "A", added: 182, removed: 0 }, { path: "ios/BuildHistory/StatusBar.swift", status: "A", added: 41, removed: 0 }, { path: "ios/Tokens/Colors.swift", status: "M", added: 6, removed: 2 }] },
        { kind: "text", text: "The list renders the last 50 builds from the live feed.\n\n```swift\nstruct StatusBar: View {\n  let share: Double\n  var body: some View {\n    GeometryReader { g in\n      Rectangle().fill(Tokens.pass.opacity(0.18))\n        .frame(width: g.size.width * share)\n    }\n  }\n}\n```\n\nNext: tap a build to open its logs." },
        { kind: "action", label: "Wiring tap-to-open", state: "running" },
      ],
    },
  ],
  "Shared design tokens package": [
    { entries: [{ kind: "action", label: "Read tokens.json", state: "done" }, { kind: "changes", summary: "Changed 4 files", restore_point: "before-turn", files: [{ path: "packages/tokens/tokens.json", status: "M", added: 12, removed: 3 }, { path: "packages/tokens/build.mjs", status: "A", added: 64, removed: 0 }, { path: "ios/Tokens/Colors.swift", status: "A", added: 38, removed: 0 }, { path: "android/tokens/Colors.kt", status: "A", added: 38, removed: 0 }] }, { kind: "text", text: "One `tokens.json`, built to Swift and Kotlin on every merge. Both apps now read `Tokens.pass`, `Tokens.fail` and the spacing scale from it." }] },
  ],
  "Accessibility pass": [
    { entries: [{ kind: "helper", title: "VoiceOver labels on the deploy sheet", state: "running" }, { kind: "text", text: "12 screens checked. The deploy sheet is the worst: 9 controls with no label. A helper is on it." }] },
  ],
  "VoiceOver labels on the deploy sheet": [
    { entries: [{ kind: "action", label: "Ran the accessibility audit on DeploySheetView", state: "done", output: "9 elements without an accessibility label" }, { kind: "text", text: "Labelled 6 of 9 so far. The retry stepper needs a value, not just a label: \"Retries, 3\"." }] },
  ],
  "Payout batch failures": [
    {
      entries: [
        { kind: "thinking", text: "Two questions: why the bank rejected the file, and whether March has the same problem." },
        { kind: "helper", title: "Trace failed batch 4471", state: "done" },
        { kind: "helper", title: "Patch the bank file encoder", state: "running" },
        { kind: "text", text: "Found it. A merchant name over 35 characters pushed the amount field one column right, so the bank read **AED 1,240.00 as 12,400.0**.\n\n- 1 batch failed (4471, 312 payouts)\n- No money moved: the bank rejected the whole file\n- The encoder fix is in review; a replay of March runs after it" },
      ],
    },
    { me: "Did any merchant get paid twice?", entries: [{ kind: "action", label: "Queried the ledger for duplicate payout references", state: "done", output: "0 rows" }, { kind: "text", text: "No. Nothing in the ledger pays the same reference twice, and batch 4471 never left our side." }] },
  ],
  "Trace failed batch 4471": [
    { entries: [{ kind: "action", label: "Read batch 4471 from the ledger", state: "done" }, { kind: "action", label: "Diffed the bank file against the spec", state: "done", output: "line 88: field 7 starts at col 36, expected col 35" }, { kind: "text", text: "Line 88 is \"Harbourline Trading & General Contracting LLC\", 45 characters. The encoder pads to 35 but never truncates." }] },
  ],
  "Patch the bank file encoder": [
    { entries: [{ kind: "changes", summary: "Changed 2 files", restore_point: "before-turn", files: [{ path: "payouts/bankfile/encode.go", status: "M", added: 9, removed: 3 }, { path: "payouts/bankfile/encode_test.go", status: "M", added: 28, removed: 0 }] }, { kind: "helper", title: "Replay March bank files", state: "running" }, { kind: "text", text: "Names are truncated to 35 characters on a rune boundary, and the test covers Arabic names too. Replaying March to be sure." }] },
  ],
  "Replay March bank files": [
    { entries: [{ kind: "action", label: "Replayed 31 bank files", state: "running" }, { kind: "text", text: "18 of 31 replayed, all byte-identical except the two with long names, which now pass the bank's validator." }] },
  ],
  "Stripe fee reconciliation": [
    {
      entries: [
        { kind: "action", label: "Pulled October balance transactions from Stripe", state: "done", output: "48,211 transactions" },
        { kind: "action", label: "Joined them to ledger fee entries", state: "done" },
        { kind: "text", text: "October reconciles to within AED 3.10.\n\n" + md.table(["Fee type", "Stripe", "Ledger", "Diff"], [["Card processing", "AED 182,410.55", "AED 182,410.55", "0.00"], ["FX", "AED 21,033.80", "AED 21,030.70", "3.10"], ["Disputes", "AED 4,500.00", "AED 4,500.00", "0.00"]]) + "\n\nThe FX gap is rounding on 31 JPY charges; we round per charge, Stripe per payout." },
      ],
    },
    { me: "Fix the rounding so next month is exact.", entries: [{ kind: "changes", summary: "Changed 1 file", restore_point: "before-turn", files: [{ path: "ledger/fees/fx.py", status: "M", added: 4, removed: 2 }] }, { kind: "text", text: "Done: FX fees round per payout now, as Stripe does. Re-running October gives a diff of **0.00**." }] },
  ],
  "Refund page copy": [
    { entries: [{ kind: "text", text: "Two drafts for the button and the confirmation. I've asked you to pick the tone." }] },
  ],
  "Android push tokens": [
    { entries: [{ kind: "action", label: "Read FirebaseMessagingService.kt", state: "done" }, { kind: "thinking", text: "onNewToken runs, but the token only reaches the server on next login." }, { kind: "action", label: "Reproducing on a Pixel 8 emulator", state: "running" }] },
  ],
  "Crash spike on iOS 18.2": [
    {
      entries: [
        { kind: "action", label: "Read 1,204 crash reports from Crashlytics", state: "done" },
        { kind: "action", label: "Symbolicated the top stack", state: "done", output: "ChartRenderer.swift:212: Fatal error: Index out of range" },
        { kind: "text", text: "One crash makes up 91% of the spike: the price chart indexes past the end when a candle arrives during a pinch-zoom.\n\n" + md.table(["Version", "Crash-free", "Sessions"], [["2.3.1 on iOS 18.1", "99.86%", "41,200"], ["2.3.1 on iOS 18.2", "98.90%", "38,750"]]) + "\n\nFix: clamp the visible range before reading candles." },
      ],
    },
    { me: "Ship the fix in 2.3.2.", entries: [{ kind: "changes", summary: "Changed 2 files", restore_point: "before-turn", files: [{ path: "ios/Chart/ChartRenderer.swift", status: "M", added: 7, removed: 1 }, { path: "ios/Chart/ChartRendererTests.swift", status: "M", added: 22, removed: 0 }] }, { kind: "text", text: "2.3.2 is on TestFlight. Crash-free sessions on 18.2 went back to **99.85%** overnight." }] },
  ],
  "Release 2.4 checklist": [
    { entries: [{ kind: "text", text: "Left before submitting 2.4:\n\n- [x] Deploy sheet redesign\n- [x] Crash fix from 2.3.2\n- [ ] Store screenshots (you)\n- [ ] Release notes in 6 languages\n\nI've asked who should get the TestFlight build." }] },
  ],
  "Postgres 17 upgrade": [
    {
      entries: [
        { kind: "helper", title: "Upgrade us-east replicas", state: "running" },
        { kind: "helper", title: "Failover drill", state: "running" },
        { kind: "text", text: "eu-west replicas are on 17.2. us-east is upgrading one replica at a time; the failover drill waits on your approval.\n\n" + md.table(["Cluster", "Replicas", "Primary"], [["eu-west", "17.2", "16.4"], ["us-east", "1 of 3 on 17.2", "16.4"], ["ap-south", "16.4", "16.4"]]) },
      ],
    },
  ],
  "Upgrade us-east replicas": [
    { entries: [{ kind: "action", label: "Upgraded replica us-east-1", state: "done", output: "pg_upgrade: 41 s, replication lag back under 1 s" }, { kind: "action", label: "Upgrading replica us-east-2", state: "running" }] },
  ],
  "Failover drill": [
    { entries: [{ kind: "text", text: "Planned for 02:30 UTC. The drill promotes replica eu-west-2, which is about 40 s of read-only time for the API. I've asked you to approve it." }] },
  ],
  "Terraform drift": [
    {
      entries: [
        { kind: "action", label: "terraform plan -target=module.api", state: "done", output: "Plan: 0 to add, 2 to change, 0 to destroy." },
        { kind: "text", text: "Someone raised the API's desired count to 6 in the console during the incident on Tuesday. Two options: put 6 into code, or let Terraform take it back to 4." },
      ],
    },
    { me: "Put 6 into code; the load is still there.", entries: [{ kind: "changes", summary: "Changed 1 file", restore_point: "before-turn", files: [{ path: "stacks/api/main.tf", status: "M", added: 1, removed: 1 }] }, { kind: "action", label: "terraform plan", state: "done", output: "No changes. Your infrastructure matches the configuration." }, { kind: "text", text: "Done. The plan is clean." }] },
  ],
  "November cost review": [
    {
      entries: [
        { kind: "action", label: "Read the November bill by tag", state: "done" },
        { kind: "text", text: "November came to **$19,420**, $1,420 over the target.\n\n" + md.table(["Team", "Nov", "Oct", "Change"], [["API", "$7,900", "$6,100", "+30%"], ["Data", "$5,200", "$5,350", "−3%"], ["Staging", "$2,880", "$3,900", "−26%"], ["Orphaned volumes", "$1,140", "$1,090", "+5%"]]) + "\n\nThe API rise is the 6 tasks kept after Tuesday's incident. Deleting the orphaned volumes and reserving the API tier gets us under." },
      ],
    },
  ],
  "EV comparison": [
    {
      entries: [
        { kind: "action", label: "Read reviews and spec sheets for 3 cars", state: "done" },
        { kind: "text", text: md.table(["", "Model A", "Model B", "Model C"], [["Range (WLTP)", "520 km", "455 km", "610 km"], ["Boot", "520 L", "640 L", "470 L"], ["Price", "AED 189k", "AED 172k", "AED 231k"], ["5-year cost", "AED 228k", "AED 214k", "AED 262k"]]) + "\n\nFor a family of four, **Model B**: the biggest boot and the lowest five-year cost. Model A if long trips matter more than space." },
      ],
    },
  ],
  "Agent harness papers": [
    { entries: [{ kind: "action", label: "Read 7 papers", state: "done" }, { kind: "text", text: "Three things the papers agree on:\n\n1. Short, checkable plans beat long ones.\n2. A reviewer model catches more than a second pass by the same model.\n3. Tool output should be trimmed before it goes back into context.\n\nThe full notes are in the page I wrote." }] },
  ],
  "Lease renewal": [
    {
      entries: [
        { kind: "action", label: "Read 23 listings in the building and two next to it", state: "done" },
        { kind: "text", text: "6% is a little above the area. The rent index allows up to 5% for your band.\n\n" + md.table(["Flat", "Size", "Asking now"], [["Unit 1408 (yours, renewed)", "1,180 sq ft", "AED 159,000"], ["Unit 1211", "1,150 sq ft", "AED 152,000"], ["Unit 1603", "1,210 sq ft", "AED 158,500"]]) + "\n\nI'd counter at 5% (AED 157,500) and cite the index." },
      ],
    },
    { me: "Draft the reply to the landlord.", entries: [{ kind: "text", text: "Here's a short one:\n\n> Thanks for the renewal terms. Under the rent index our band allows up to 5%, so we'd like to renew at AED 157,500 on the same terms. Happy to sign this week." }] },
  ],
  "Car service booking": [{ entries: [{ kind: "action", label: "Checked the dealer's booking page", state: "done", output: "Tue 09:00, Wed 08:30, Thu 10:00 free" }, { kind: "text", text: "Wednesday 08:30 is the earliest morning slot. It takes about 3 hours; a courtesy car is free if you book it 24 hours ahead." }] }],
  "Gift for Maya's birthday": [
    { entries: [{ kind: "text", text: "Three ideas under AED 1,500:\n\n- A pottery class for two at a clay studio (AED 900)\n- A hand-thrown ceramic table lamp (AED 1,240)\n- Dinner for two at a harbourside restaurant (about AED 800)" }] },
  ],
};

/** A thread's turn, as the node tells it: the member's message, then the script's entries for that turn. */
export function richTurn(title, n, text, member, lookup) {
  const turn = RICH_SCRIPTS[title]?.[n];
  if (!turn) return null;
  const said = n === 0 ? String(text ?? "") : turn.me;
  const entries = [{ kind: "message", from: { kind: "member", member }, text: said }];
  for (const e of turn.entries) {
    if (e.kind === "helper") {
      const id = lookup.thread(e.title);
      if (id) entries.push({ kind: "helper", thread: id, state: e.state });
    } else if (e.kind === "page") {
      const id = lookup.page(e.title);
      if (id) entries.push({ kind: "page", page: id });
    } else entries.push(e);
  }
  return entries;
}

/**
 * The rich workspace. `cmd(name, args, quiet)`, `made(out)` and `rows(kind)` are the seed's own; `owner` is the
 * member's id; `place` the place threads run on.
 */
export function enrich({ cmd, made, rows, owner, place }) {
  const refused = [];
  /** A command that should go through: a refusal is kept for the integrity test. */
  const must = (name, args) => {
    const out = cmd(name, args, true);
    if (!out || out.ok === false) refused.push({ name, why: String(out?.error ?? "no answer").slice(0, 200) });
    return out;
  };
  /** One that may not, on an older hub or without a plugin. */
  const may = (name, args) => cmd(name, args, true);
  const itemOf = (out) => out?.result?.output?.item ?? null;
  const now = Date.now();
  const out = { projects: {}, threads: {}, outcomes: {}, asks: [] };

  // ---------------------------------------------------------------- places and accounts
  // Room on this Mac for the rich threads' first turns, so none waits behind a blocking ask raised below. The hub
  // also opens workers of its own for what is filed below, and they run here too: a hidden Hive worker per item and
  // outcome (at most 8 per project at once) and a dispatched worker per role-held task. With them, over 100 turns
  // want a slot in the first seconds. 96 lets the first wave, the leads among it, start at once; a lead left queued
  // tells its first turn late (its helper cards a minute after the demo is up). Later threads may still wait.
  // No other places: the paired machines have theirs (the hub makes one as each pairs), the cloud's sandboxes are
  // boat.dev.
  if (place) must("place.update", { place, at_once: 96 });
  // Claude's one sign-in is the lean seed's (Claude Max): a second of a provider is refused.
  for (const a of [
    { name: "ChatGPT Pro", provider: "codex", kind: "sign_in", plan: "Pro", format: "openai", address: "https://chatgpt.com", models: { "GPT-6 Terra": "" } },
  ])
    may("account.add", a);
  // One sign-in a provider, then the API providers the hub holds by key, not tried (the demo reaches no provider).
  may("api_provider.add", { name: "Anthropic team key", preset: "anthropic", models: { "claude-sonnet-5-5": "" }, harnesses: ["claude-code", "opencode"], verify: false, key: "demo-anthropic-team" });
  may("api_provider.add", { name: "Acme Router", preset: "custom", base_url: "https://router.example/v1", wire: "openai_compatible", models: { "gpt-6-sol": "" }, harnesses: ["opencode", "pi"], verify: false, key: "demo-acme-router" });
  may("account.turn_off", { account: "Anthropic team key" });

  // ---------------------------------------------------------------- workspace routines, contacts
  for (const [name, text, every] of [["Morning brief", "Summarize what moved overnight across every project, and what needs me today.", DAY], ["Inbox sweep", "List the threads that waited on me for more than a day.", DAY]])
    must("routine.create", { scope: { kind: "workspace" }, name, when: { kind: "every", interval: every }, does: { kind: "turn", text, to: { kind: "same_thread" } }, settings: { ends: { kind: "never" } } });
  for (const [name, address] of [["Nadia Brooks", "+1 202 555 0141"], ["Morgan Patel", "+1 202 555 0142"], ["Owen Park", "+1 202 555 0143"]])
    if (!rows("contact").some((c) => c.name === name)) may("contact.add", { name, addresses: [{ channel: "iMessage", address, kind: "phone" }] });

  // ---------------------------------------------------------------- projects, outcomes, tasks
  const projectId = (name) => out.projects[name] ?? rows("project").find((p) => p.name === name)?.id ?? null;
  // The moving tasks, claimed once the threads are made: each by a thread of its own (`claimAll`), never by the
  // discussion it came from, so no task shows under Discussions.
  const moving = [];
  /** A task in one of the groups an outcome draws: you, moving, waiting, stuck, next, or done. */
  const task = (project, outcome, title, stand, claimer) => {
    const base = { project, outcome, title, closes_on: { kind: "manual" } };
    if (stand === "you") return itemOf(must("item.file", { ...base, holder: { kind: "member", member: owner } }));
    if (stand === "waiting") return itemOf(must("item.file", { ...base, holder: { kind: "outside", who: "the bank" }, gate: ["outside"] }));
    const id = itemOf(must("item.file", base));
    if (!id) return null;
    if (stand === "done") must("item.close", { item: id, proof: { kind: "manual", note: "Done in the demo" } });
    if (stand === "stuck") must("item.stuck", { item: id, reason: "The bank's sandbox has been down since Monday." });
    if (stand === "moving" && claimer) moving.push({ project, outcome, item: id, title, holder: claimer });
    return id;
  };
  /**
   * Each moving task claimed by its own thread: a helper thread of the same title where the seed makes one, else a
   * Workhorse thread its discussion starts as its helper (from the discussion's seat: Hive starts threads in any role).
   */
  const claimAll = () => {
    for (const m of moving) {
      let thread = rows("thread").find((t) => t.project === m.project && t.title === m.title && t.parent?.as === "helper")?.id ?? null;
      if (!thread) {
        const workhorse = rows("role").find((r) => r.project_role === "workhorse" && r.scope?.project === m.project)?.id;
        const args = { project: m.project, title: m.title, ...(workhorse ? { role: workhorse } : {}), outcomes: [m.outcome], parent: { thread: m.holder, as: "helper" }, ...(place ? { place } : {}) };
        const got = cmd("thread.create", args, true, m.holder);
        if (!got || got.ok === false) refused.push({ name: "thread.create", why: `${m.title}: ${String(got?.error ?? "no answer").slice(0, 200)}` });
        thread = made(got);
      }
      if (!thread) continue;
      out.threads[m.title] ??= thread;
      must("item.claim", { item: m.item, thread, lease: LEASE });
    }
  };
  for (const [pi, p] of RICH_PROJECTS.entries()) {
    const project = made(must("project.create", { name: p.name })) ?? projectId(p.name);
    if (!project) continue;
    out.projects[p.name] = project;
    must("project.set_icon", { project, icon: { kind: "glyph", glyph: p.glyph } });
    if (p.rule) must("rule.add", { scope: { kind: "project", project }, text: p.rule, origin: { member: owner, words: p.rule, at: now }, kind: { kind: "way" } });
    for (const b of p.playbooks) must("playbook.create", { scope: { kind: "project", project }, ...b });
    for (const [name, text, every] of p.routines) must("routine.create", { scope: { kind: "project", project }, name, when: { kind: "every", interval: every }, does: { kind: "turn", text, to: { kind: "new_task" } }, settings: { ends: { kind: "never" } } });
    // A thread to hold the moving tasks' claims: the project's first discussion, made here.
    const holderTitle = ["Payout batching", "Parity sweep", "Replica rollout", "Errands"][pi];
    const holder = made(must("thread.create", { project, title: holderTitle, harness: "claude-code", ...(place ? { place } : {}) }));
    if (holder) {
      out.threads[holderTitle] = holder;
      must("thread.send", { thread: holder, text: "Pick up whatever is next on this project's outcomes." });
    }
    for (const o of p.outcomes) {
      const oid = made(must("outcome.create", { project, title: o.title }));
      if (!oid) continue;
      out.outcomes[o.title] = oid;
      must("outcome.state", { outcome: oid, text: o.statement });
      for (const part of o.parts) {
        const sub = made(must("outcome.create", { project, parent: oid, title: part.title }));
        if (!sub) continue;
        out.outcomes[part.title] = sub;
        for (const [title, stand] of part.tasks) task(project, sub, title, stand, holder);
      }
      for (const [title, stand] of o.tasks) task(project, oid, title, stand, holder);
    }
    for (const title of p.settled) {
      const oid = made(must("outcome.create", { project, title }));
      if (oid) must("outcome.close", { outcome: oid });
    }
    must("notice.post", { project, text: pi === 0 ? "Batch 4471 failed at the bank" : pi === 1 ? "2.3.2 is on TestFlight" : pi === 2 ? "eu-west replicas on Postgres 17.2" : "EV shortlist ready", key: `rich-${pi}` });
  }

  // The swarms' roles and tasks; their threads are started by each project's Hive once it runs (`swarm`).
  for (const s of RICH_SWARMS) if (!swarmRows({ send: must, rows, made }, s)) refused.push({ name: "swarm", why: `no outcome ${s.outcome} in ${s.project}` });

  // Cobalt, the lean seed's first project: parts under Companion app v1, so "Part of" has somewhere to point.
  const cobalt = projectId("Cobalt");
  const native = cobalt && rows("outcome").find((o) => o.project === cobalt && o.title === "Companion app v1" && !o.parent)?.id;
  if (cobalt && native) {
    out.projects.Cobalt = cobalt;
    const caller = rows("thread").find((t) => t.project === cobalt && t.title === "Client address in the dashboard")?.id ?? null;
    out.outcomes["Companion app v1"] = native;
    for (const part of [
      { title: "Build history screen in SwiftUI", tasks: [["Rows and status bars", "done"], ["Tap a build to open its logs", "moving"], ["120 Hz scrolling on ProMotion", "next"]] },
      { title: "Shared design tokens", tasks: [["tokens.json to Swift and Kotlin", "done"], ["Dark and light palettes", "done"]] },
      { title: "Accessibility on every screen", tasks: [["VoiceOver labels on the deploy sheet", "moving"], ["TalkBack pass on Android", "you"], ["Dynamic Type up to XXXL", "waiting"]] },
    ]) {
      const sub = made(must("outcome.create", { project: cobalt, parent: native, title: part.title }));
      if (!sub) continue;
      out.outcomes[part.title] = sub;
      for (const [title, stand] of part.tasks) task(cobalt, sub, title, stand, caller);
    }
  }

  // ---------------------------------------------------------------- threads
  const threadId = (title) => out.threads[title] ?? rows("thread").find((t) => t.title === title)?.id ?? null;
  for (const t of RICH_THREADS) {
    const project = t.project ? projectId(t.project) : null;
    if (t.project && !project) continue;
    const parent = t.lead ? threadId(t.lead) : null;
    const id = made(
      must("thread.create", {
        ...(project ? { project } : {}),
        title: t.title,
        harness: "claude-code",
        ...(place ? { place } : {}),
        ...(parent ? { parent: { thread: parent, as: "helper" } } : {}),
        ...(t.outcome && out.outcomes[t.outcome] ? { outcomes: [out.outcomes[t.outcome]] } : {}),
      }),
    );
    if (!id) continue;
    out.threads[t.title] = id;
    must("thread.send", { thread: id, text: t.first });
  }
  claimAll();
  const pin = threadId("Postgres 17 upgrade");
  if (pin) must("thread.pin", { thread: pin, on: true });
  const snooze = threadId("Gift for Maya's birthday");
  if (snooze) must("thread.snooze", { thread: snooze, until: now + 2 * DAY });
  const research = projectId("Research desk");
  const papers = threadId("Agent harness papers");
  if (research && papers) must("page.create", { project: research, thread: papers, title: "agent-harness-notes.md", kind: "report", content: "# Agent harnesses, November\n\n## Plans\n\nShort, checkable plans beat long ones in 5 of 7 papers.\n\n## Review\n\nA second model as reviewer caught 31% more defects than self-review.\n\n## Context\n\nTrimming tool output to the lines that matter cut cost by a third with no loss.\n" });

  // ---------------------------------------------------------------- asks
  const ask = (thread, spec) => {
    const id = threadId(thread);
    if (!id) return null;
    const raised = must("ask.raise", { thread: id, ...spec });
    const a = raised?.result?.output?.ask?.id ?? made(raised);
    if (a) out.asks.push(a);
    else if (raised?.ok !== false) refused.push({ name: "ask.raise", why: `no ask id for "${spec.title}"` });
    return a;
  };
  const answer = (askId, values) => {
    const row = askId && rows("ask").find((a) => a.id === askId);
    if (!row) return;
    for (const [i, value] of values.entries()) if (row.parts?.[i]) must("ask.answer", { ask: askId, part: row.parts[i].id, value });
  };
  const restartLong = "Stops the payout worker, drains the 312 queued payouts to the retry queue, deploys the patched bank file encoder, and starts the worker again. Merchants see no change; payouts created in those 3 minutes go out in the next batch.";
  // Approvals: one part, several parts, long facts (the column the card gives them).
  ask("Payout batch failures", { title: "Deploy the bank file encoder fix", parts: [{ kind: "approve", action: "Deploy the encoder fix", does: restartLong, where: "payouts-worker on the production cluster (eu-west), during the 02:00 window", undo: "Roll back to payouts-worker 2.18.4 from the deploy page; queued payouts stay in the retry queue" }] });
  ask("Payout batch failures", {
    title: "Roll out payout batching to 10% of merchants",
    parts: [
      { kind: "approve", action: "Turn on batching for 10%", does: "Turns on bank cut-off batching for 1 in 10 merchants, picked at random", where: "Feature flag payouts.batching in production", undo: "Turn the flag off; open batches finish as they are" },
      { kind: "approve", action: "Page on a missed cut-off", does: "Pages payments on-call when a batch misses its bank's cut-off", where: "Better Stack, payments escalation", undo: "Remove the alert rule" },
    ],
  });
  ask("Failover drill", { title: "Fail over the eu-west primary", blocking: true, parts: [{ kind: "approve", action: "Run the failover drill", does: "Promotes replica eu-west-2 to primary; the API is read-only for about 40 seconds", where: "eu-west Postgres cluster, 02:30 UTC", undo: "Promote eu-west-1 back; about 40 more seconds of read-only time" }] });
  ask("November cost review", { title: "Delete 14 orphaned volumes", parts: [{ kind: "approve", action: "Delete the volumes", does: "Deletes 14 unattached EBS volumes (2.1 TB), saving about $210 a month", where: "AWS account payments-prod, us-east-1", undo: "None: each has a snapshot kept for 30 days" }] });
  // A code review: the change as a diff on a page (Pierre highlights it), the checks and the review as proofs,
  // and the pull request.
  const encoder = threadId("Patch the bank file encoder");
  const diffPage = encoder && (() => {
    const made_ = must("page.create", {
      project: projectId("Backoffice & Payments"),
      thread: encoder,
      title: "payouts-1187.diff",
      kind: "change",
      content:
        "# Truncate merchant names in bank files\n\nNames over 35 characters pushed every later field one column right. The fix truncates on a rune boundary, so Arabic names stay valid UTF-8.\n\n" +
        "```diff\n--- a/payouts/bankfile/encode.go\n+++ b/payouts/bankfile/encode.go\n@@ -41,5 +41,9 @@ func amount(minor int64) string {\n func field(name string, width int) string {\n-\treturn fmt.Sprintf(\"%-*s\", width, name)\n+\tr := []rune(name)\n+\tif len(r) > width {\n+\t\tr = r[:width]\n+\t}\n+\treturn fmt.Sprintf(\"%-*s\", width, string(r))\n }\n@@ -88,7 +92,7 @@ func encodeLine(p Payout) string {\n-\treturn field(p.Merchant, 35) + field(p.IBAN, 34) + amount(p.Minor)\n+\treturn field(p.Merchant, nameWidth) + field(p.IBAN, ibanWidth) + amount(p.Minor)\n }\n--- a/payouts/bankfile/encode_test.go\n+++ b/payouts/bankfile/encode_test.go\n@@ -12,3 +12,10 @@ func TestEncodeLine(t *testing.T) {\n \tassertWidth(t, got, 81)\n }\n+\n+func TestLongArabicName(t *testing.T) {\n+\tgot := encodeLine(Payout{Merchant: \"مؤسسة الأفق للتجارة العامة والمقاولات ذ.م.م\", IBAN: ae, Minor: 5000})\n+\tassertWidth(t, got, 81)\n+\tassertValidUTF8(t, got)\n+}\n```\n\n" +
        "| Check | Result |\n|---|---|\n| go test ./payouts/... | 214 passed |\n| Bank validator on March files | 31 of 31 pass |\n| Review (Reviewer role) | Approved |\n",
    });
    return made_?.result?.output?.page?.id ?? made(made_);
  })();
  ask("Patch the bank file encoder", {
    title: "Review: truncate merchant names in bank files",
    attachments: [...(diffPage ? [{ kind: "page", page: diffPage, note: "The diff" }] : []), { kind: "link", at: "https://forge.example/payments/payouts/pulls/1187", title: "PR #1187", note: "payouts: truncate merchant names on a rune boundary" }],
    context: "Names over 35 characters pushed every later field one column right. The fix truncates on a rune boundary so Arabic names stay valid UTF-8.",
    figures: [
      { label: "Tests", value: "214 passed", note: "go test ./payouts/..." },
      { label: "March files", value: "31 of 31", note: "Pass the bank's validator" },
    ],
    parts: [
      { kind: "sign_off", what: "Merge PR #1187", proofs: [{ what: "CI passed (go test ./payouts/...)", version: "3" }, { what: "Review passed", version: "3" }] },
    ],
  });
  // A rule change from a review: before and after, as Pierre's diff.
  ask("Patch the bank file encoder", { title: "Add a rule for bank file changes", parts: [{ kind: "change", of: { kind: "rule" }, before: "Run the payouts tests before asking for review.", after: "Run the payouts tests before asking for review.\nReplay the last month's bank files through any encoder change, and attach the validator's result." }] });
  // Choices with a recommendation: the batch Needs you answers together.
  ask("Payout batching", { title: "Retry window for failed payouts?", parts: [{ kind: "choice", question: "How long should a failed payout keep retrying?", options: [{ id: "24h", label: "24 hours", consequence: "Covers a bank's whole business day" }, { id: "4h", label: "4 hours", consequence: "Faster to support, but misses overnight outages" }], recommended: "24h" }] });
  ask("Payout batching", { title: "Round FX fees per payout?", parts: [{ kind: "choice", question: "Round FX fees per payout or per charge?", options: [{ id: "payout", label: "Per payout", consequence: "Matches Stripe; October reconciles to 0.00" }, { id: "charge", label: "Per charge", consequence: "What we do today; a few dirhams off each month" }], recommended: "payout" }] });
  ask("Payout batching", { title: "Which currencies batch first?", parts: [{ kind: "choice", question: "Which currencies get batching first?", options: [{ id: "aed", label: "AED and SAR", consequence: "82% of payout volume" }, { id: "all", label: "All 11 at once", consequence: "One rollout, more to watch" }], recommended: "aed" }] });
  ask("Refund page copy", { title: "Which tone for the refund page?", blocking: true, parts: [{ kind: "choice", question: "Which tone for the refund confirmation?", options: [{ id: "plain", label: "Plain", consequence: "\"Your refund of AED 240 is on its way. It reaches your card in 3 to 5 days.\"" }, { id: "warm", label: "Warm", consequence: "\"Done! AED 240 is heading back to your card. Give it 3 to 5 days.\"" }], recommended: "plain" }] });
  // Drafts and a send.
  ask("Refund page copy", { title: "Tell support about self-serve refunds", parts: [{ kind: "draft", recipient: "Nadia Brooks", text: "Hi Nadia, from Monday customers can refund eligible orders from the receipt page. Each one shows up in the backoffice timeline with the reason they picked." }] });
  ask("Release 2.4 checklist", { title: "Reply to the App Store reviewer", parts: [{ kind: "draft", recipient: "App Review", quoted: "Your app's deploy sheet shows build times without saying they are estimates.", text: "Thanks. 2.4 now labels every time on the deploy sheet \"Estimated\" until the build finishes, and links to our docs." }] });
  // Pick, spend, text.
  ask("Release 2.4 checklist", { title: "Who gets the 2.4 TestFlight build?", parts: [{ kind: "pick", question: "Who gets the 2.4 TestFlight build?", from: ["Morgan Patel", "Nadia Brooks", "Owen Park", "The support team"] }] });
  ask("November cost review", { title: "Reserve the API tier for a year", parts: [{ kind: "spend", vendor: "Amazon Web Services", item: "Reserved instances, 6 × m7g.xlarge, 1 year, no upfront", amount: 1_384_000, currency: "USD", how_often: "monthly" }] });
  ask("EV comparison", { title: "What matters most in the car?", parts: [{ kind: "text", multiline: true, question: "Which matters most: boot space, range, or price? Anything else I should weigh, like towing or the school run?" }] });
  ask("Gift for Maya's birthday", { title: "Book the pottery class?", parts: [{ kind: "spend", vendor: "Harbour Clay Studio", item: "Wheel-throwing class for two, Saturday 14:00", amount: 90_000, currency: "AED", how_often: "once" }] });
  // Already answered: the history of what was decided.
  ask("Car service booking", { title: "Book Wednesday 08:30?", parts: [{ kind: "choice", question: "Book the service for Wednesday 08:30, with a courtesy car?", options: [{ id: "car", label: "Yes, with a car", consequence: "Ready at 11:30; the car is returned the same day" }, { id: "nocar", label: "Yes, no car", consequence: "Wait at the dealer, about 3 hours" }], recommended: "car" }] });
  answer(ask("Stripe fee reconciliation", { title: "Rotate the Stripe webhook secret", parts: [{ kind: "approve", action: "Rotate the secret", does: "Issues a new webhook signing secret and retires the old one after 24 hours", where: "Stripe dashboard, live mode", undo: "Roll back within 24 hours from the dashboard" }] }), [{ kind: "yes" }]);
  answer(ask("Terraform drift", { title: "Keep 6 API tasks in code?", parts: [{ kind: "choice", question: "Keep 6 API tasks, or go back to 4?", options: [{ id: "6", label: "Keep 6", consequence: "Load is still up since Tuesday" }, { id: "4", label: "Back to 4", consequence: "Saves $310 a month" }], recommended: "6" }] }), [{ kind: "chosen", options: ["6"] }]);
  answer(ask("Crash spike on iOS 18.2", { title: "Ship the chart fix as 2.3.2?", parts: [{ kind: "approve", action: "Ship 2.3.2", does: "Builds 2.3.2 from the hotfix branch and sends it to TestFlight", where: "App Store Connect", undo: "Expire the build" }] }), [{ kind: "yes" }]);

  // Hive on Sonnet 5.5 in the new projects too.
  for (const role of rows("role").filter((r) => r.name === "hive")) may("role.update", { role: role.id, model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" });
  for (const r of rows("routine")) if (r.state !== "on") may("routine.turn_on", { routine: r.id });

  return { ...out, refused, settle: RICH_THREADS.filter((t) => t.settle && out.threads[t.title]).map((t) => out.threads[t.title]) };
}

/**
 * A swarm's rows the member makes: its roles in the project, each with its job, and its tasks in the outcome, each
 * held for its role. What is there already is kept. `send(name, args)` sends one command.
 */
function swarmRows({ send, rows, made }, s) {
  const project = rows("project").find((p) => p.name === s.project)?.id ?? null;
  const outcome = project ? (rows("outcome").find((o) => o.project === project && o.title === s.outcome && !o.parent)?.id ?? null) : null;
  if (!project || !outcome) return null;
  const roleId = (name) => rows("role").find((r) => r.scope?.kind === "project" && r.scope.project === project && r.name === name)?.id ?? null;
  const roles = {};
  for (const r of RICH_ROLES.filter((r) => s.tasks.some((t) => t.role === r.name))) roles[r.name] = roleId(r.name) ?? made(send("role.create", { scope: { kind: "project", project }, ...r })) ?? roleId(r.name);
  const have = rows("item").filter((i) => i.project === project && i.outcome === outcome && i.state === "open");
  const items = {};
  for (const t of s.tasks) {
    const role = roles[t.role];
    if (!role) continue;
    items[t.task] =
      have.find((i) => i.title === t.task)?.id ??
      // Hive places them (`swarm`): filed with `auto_dispatch` off, or the hub claims each for a worker of its own
      // the moment it is filed (HM-3), and the swarm's role threads are refused theirs.
      send("item.file", { project, outcome, title: t.task, closes_on: { kind: "manual" }, holder: { kind: "agent", role }, auto_dispatch: false })?.result?.output?.item ??
      null;
  }
  return { project, outcome, roles, items };
}

/**
 * Each swarm at work: once the project's Hive thread runs on a node, it starts one thread per role through its own
 * `thread_create` tool (a member names no role), as its helpers on the outcome; each is sent its first message and
 * claims its task. `tool(thread, name, args)` calls one of a thread's tools as that thread and answers its result.
 * Run again, it keeps what is there: a thread already in its role is kept, and its claim renewed. Each thread is put
 * in `threads` by title before its first message, so its script tells that turn.
 */
export async function swarm({ cmd, made, rows, tool, threads = {}, within = 90_000 }) {
  const refused = [];
  const send = (name, args) => {
    const out = cmd(name, args, true);
    if (!out || out.ok === false) refused.push({ name, why: String(out?.error ?? "no answer").slice(0, 200) });
    return out;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const s of RICH_SWARMS) {
    const got = swarmRows({ send, rows, made }, s);
    if (!got) {
      refused.push({ name: "swarm", why: `no outcome ${s.outcome} in ${s.project}` });
      continue;
    }
    const { project, outcome, roles, items } = got;
    // Hive lives on a node once its first turn has started there.
    let hive = null;
    for (const end = Date.now() + within; Date.now() < end; await sleep(500)) {
      hive = rows("thread").find((t) => t.project === project && t.title === s.hive) ?? null;
      if (hive?.node) break;
    }
    if (!hive?.node) {
      refused.push({ name: "swarm", why: `${s.hive} is on no node` });
      continue;
    }
    for (const t of s.tasks) {
      const role = roles[t.role];
      const item = items[t.task];
      if (!role || !item) continue;
      const mine = () => rows("thread").find((x) => x.project === project && x.title === t.thread && x.role === role && x.state !== "archived")?.id ?? null;
      let id = mine();
      if (!id) {
        let why = "";
        for (let k = 0; k < 10 && !id; k++) {
          try {
            const out = await tool(hive.id, "thread_create", { project, role, title: t.thread, outcomes: [outcome], parent: { thread: hive.id, as: "helper" }, ...(hive.place ? { place: hive.place } : {}) });
            id = made(out);
            if (!id) why = JSON.stringify(out).slice(0, 200);
          } catch (e) {
            why = e.message;
            await sleep(500);
            id = mine();
          }
        }
        if (!id) {
          refused.push({ name: "thread_create", why: `${t.thread}: ${why}` });
          continue;
        }
        threads[t.thread] = id;
        send("thread.send", { thread: id, text: t.first });
      }
      threads[t.thread] = id;
      send("item.claim", { item, thread: id, lease: LEASE });
    }
  }
  return { threads, refused };
}
