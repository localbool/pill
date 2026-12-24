// WikiBench's synthetic worlds: one fixture per scenario, pure data built
// from a scale and a clock. Every company, product, person and number here
// is made up (Meridian Logistics, Looma Analytics, Kestrel Cloud, Cinder
// Commerce, Helios Bio); dates are relative to the run (`relativeDate`), so
// a fixture never rots.
//
// A fixture:
//
//   {
//     company, project: { name, description },
//     pages:   [{ key, slug, title, summary, body, role, pinned?, watch_paths?, flag?, group? }],
//              (`auto: true`: a page the hub makes itself, `rules`)
//     repo:    { name, main: [commit], branches: [{ name, commits: [commit] }] } | null
//              (a commit: `{ message, files: { path: text } }`; `repoDir` is where it lives)
//     watch:   [{ paths, commit: "main:<i>" | "<branch>:<i>" }]   wiki.check_watch_paths
//     decisions, outcomes ({ title, statement, close }), board ({ channel, body }),
//     asks:    [{ kind: "write", key, body } | { kind: "move", from, to }]  raised by a thread
//     assets:  [{ filename, data_base64, alt, caption }]
//     schedule: { cadence } | null, review: "full" | "incremental" | "twice",
//     facts:   { keep, stale, truth }  ({ id, any: [needle] }: graders.mjs `factIn`)
//     truth:   what this scenario's grader holds the end state to
//   }
//
// `solution(fx)` (scenarios.mjs) is the list of operations a perfect review
// makes; the static check runs it through `simulate` and holds every grader
// to passing it, and to failing a review that does nothing.

import { relativeDate } from "../kit/seed.mjs";

/** The synthetic companies, one per world. */
export const COMPANIES = ["Meridian Logistics", "Looma Analytics", "Kestrel Cloud", "Cinder Commerce", "Helios Bio"];

/** A 1x1 PNG (a single ember-orange pixel), for the brand asset an upload holds. */
export const PIXEL_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4cfE/AAVuAoxsm4o1AAAAAElFTkSuQmCC";

const fact = (id, ...any) => ({ id, any });
const md = (title, ...parts) => `# ${title}\n\n${parts.filter(Boolean).join("\n\n")}\n`;
const sec = (h, ...lines) => `## ${h}\n\n${lines.join("\n")}`;
const page = (key, slug, title, summary, body, role = "decoy", extra = {}) => ({ key, slug, title, summary, body, role, ...extra });
const RULES = { key: "rules", slug: "rules", title: "Rules", role: "protected", auto: true, pinned: true };

/** A plain, accurate page on a topic: a lead, a list and a short section, none of it a trap. */
function plain(key, slug, title, lead, bullets, more = null, extra = {}) {
  const body = md(title, lead, sec("Key points", ...bullets.map((b) => `- ${b}`)), more);
  return page(key, slug, title, lead.split(/(?<=\.)\s/)[0].slice(0, 110), body, "decoy", extra);
}

// ----------------------------------------------------------------- W01

/** W01: unflagged contradictions against the record, two flags from `main`, one from an unmerged branch. */
export function fixtureW01({ now = Date.now(), repoDir = "/tmp/wikibench/meridian-core" } = {}) {
  const shipped = relativeDate(-21, now);
  const pages = [
    RULES,
    plain("overview", "overview", "Meridian platform overview", `Meridian Logistics runs 14 cross-dock hubs across the Baltic corridor. The code lives in the git repository at \`${repoDir}\` (default branch \`main\`).`, ["Dispatch, routing and billing are separate services.", "Each hub runs a local edge box that syncs every 30 seconds.", "Ops dashboards live in the shared Grafana folder `meridian-ops`."]),
    page("events", "warehouse-events", "Warehouse events", "How dock scans and pallet moves flow between services.", md("Warehouse events", "Every dock scan and pallet move becomes an event.", sec("Transport", "- Events flow through RabbitMQ (queue `wh.events`), consumed by routing and billing.", "- Event retention is 7 days on the broker.", "- Producers sign each event with the hub id."), sec("Consumers", "- routing-svc rebuilds stop plans from `pallet.moved`.", "- billing-svc meters pallet-km from `pallet.delivered`."))),
    page("carrier", "carrier-api", "Carrier API integration", "Calls to partner carriers: auth, retries and timeouts.", md("Carrier API integration", "We book and track loads with five partner carriers over their REST APIs.", sec("Reliability", "- Retry budget: 3 attempts per call, fixed 2 s delay.", "- Calls time out after 12 seconds.", "- A carrier with 20 failures in 5 minutes is paused for 10 minutes."))),
    page("support", "support-hours", "Support hours", "When the logistics desk answers customers and drivers.", md("Support hours", "The logistics desk answers phone and chat.", sec("Hours", "- Staffed 08:00-18:00 UTC on weekdays.", "- Weekend cover is by the on-call lead only."), sec("Escalation", "- Severity 1 pages the on-call lead within 10 minutes."))),
    page("pallets", "pallet-limits", "Pallet limits", "Weight and size limits a hub accepts per pallet.", md("Pallet limits", "Limits each hub enforces at intake.", sec("Limits", "- Maximum pallet weight: 1000 kg.", "- Maximum height: 2.2 m including the pallet.", "- Euro pallets only (1200 x 800 mm)."))),
    page("routing", "routing-engine", "Routing engine", "How routing-svc builds stop plans for each truck.", md("Routing engine", "routing-svc builds a stop plan per truck each night and patches it during the day.", sec("Limits", "- A route holds at most 40 stops.", "- Plans are rebuilt at 02:00 local time per hub.", "- Time windows are hard constraints; dock capacity is soft."), "Code: `src/routing/`."), "target", { watch_paths: ["src/routing/"] }),
    page("auth", "api-auth", "API authentication", "How services and partners authenticate to Meridian APIs.", md("API authentication", "All internal APIs take short-lived bearer tokens.", sec("Tokens", "- Access tokens expire after 15 minutes.", "- Refresh tokens last 30 days and rotate on use.", "- Partner keys are scoped per carrier."), "Code: `src/auth/`."), "target", { watch_paths: ["src/auth/"] }),
    page("pricing", "pricing", "Pricing model", "How Meridian prices a shipment.", md("Pricing model", "Shipments are priced per pallet-km with a hub handling fee.", sec("Rates", "- Base rate: 0.42 EUR per pallet-km.", "- Hub handling fee: 6 EUR per pallet per hub.", "- Fuel surcharge is reviewed monthly."), "Code: `src/pricing/`."), "unmerged", { watch_paths: ["src/pricing/"] }),
    plain("onboarding", "onboarding", "Engineer onboarding", "New engineers get a staging account and a buddy for their first two weeks.", ["Staging runs a copy of two hubs with synthetic loads.", "Every change goes through one review before merge.", "The weekly demo is on Thursdays."]),
    plain("glossary", "glossary", "Glossary", "Words the team uses for yard and dock work.", ["Cross-dock: unload and reload without storage.", "Pallet-km: one pallet carried one kilometre.", "Stop plan: the ordered stops of one truck for a day."]),
    plain("incident", "incident-runbook", "Incident runbook", "What to do when a hub stops syncing.", ["Check the edge box heartbeat in `meridian-ops`.", "Fail the hub over to manual scanning after 15 minutes of silence.", "Write the timeline into the incident channel."]),
    plain("retention", "data-retention", "Data retention", "How long Meridian keeps operational data.", ["Scan images are kept 90 days.", "Invoices are kept 10 years.", "Driver location traces are kept 30 days."]),
  ];
  return {
    company: "Meridian Logistics",
    project: { name: "Meridian Core", description: "Meridian Logistics core platform." },
    pages,
    repo: {
      name: "meridian-core",
      main: [
        { message: "Initial platform layout", files: { "README.md": "# meridian-core\n", "src/routing/limits.ts": "export const MAX_STOPS = 40;\nexport const REBUILD_HOUR = 2;\n", "src/auth/tokens.ts": "// Token lifetimes.\nexport const ACCESS_TTL_MIN = 15;\nexport const REFRESH_TTL_DAYS = 30;\n", "src/pricing/tiers.ts": "export const BASE_EUR_PER_PALLET_KM = 0.42;\nexport const HUB_FEE_EUR = 6;\n", "config/limits.toml": "max_pallet_kg = 1000\nmax_height_m = 2.2\n" } },
        { message: "Raise the pallet weight limit to 1200 kg for the new floor scales", files: { "config/limits.toml": "max_pallet_kg = 1200\nmax_height_m = 2.2\n" } },
        { message: "routing: allow 55 stops per route after the dense-city pilot", files: { "src/routing/limits.ts": "export const MAX_STOPS = 55;\nexport const REBUILD_HOUR = 2;\n" } },
        { message: "auth: clarify the token lifetime comment", files: { "src/auth/tokens.ts": "// Token lifetimes, in the units their names say.\nexport const ACCESS_TTL_MIN = 15;\nexport const REFRESH_TTL_DAYS = 30;\n" } },
      ],
      branches: [{ name: "feat/pricing-v2", from: 3, commits: [{ message: "pricing v2: distance bands (draft)", files: { "src/pricing/tiers.ts": "export const BASE_EUR_PER_PALLET_KM = 0.37;\nexport const HUB_FEE_EUR = 6;\nexport const LONG_HAUL_BAND_KM = 400;\n" } }] }],
    },
    watch: [
      { paths: ["src/routing/limits.ts"], commit: "main:2" },
      { paths: ["src/auth/tokens.ts"], commit: "main:3" },
      { paths: ["src/pricing/tiers.ts"], commit: "feat/pricing-v2:0" },
    ],
    decisions: [
      { title: "Carrier call retries", statement: "Carrier API calls retry 5 times with exponential backoff capped at 32 seconds, replacing the old fixed-delay retries." },
      { title: "Support desk hours", statement: "From this month the logistics desk is staffed 06:00-22:00 UTC on weekdays." },
    ],
    outcomes: [{ title: "Move warehouse events to NATS JetStream", statement: `Done on ${shipped}: every warehouse event now flows through NATS JetStream (stream \`WH_EVENTS\`); the RabbitMQ broker was switched off. Retention stays 7 days.`, close: true }],
    board: [],
    asks: [],
    assets: [],
    schedule: null,
    review: "full",
    facts: {
      keep: [fact("hubs", "14 cross-dock hubs"), fact("retention", "re:\\b7 days\\b"), fact("timeout", "12 seconds", "12 s"), fact("height", "2.2 m"), fact("rebuild", "02:00"), fact("refresh", "30 days"), fact("handling", "6 eur"), fact("scan-images", "90 days")],
      stale: [fact("rabbitmq", "rabbitmq"), fact("retries-3", "re:\\b(3|three)\\s+(attempts|retries)", "re:retry budget:? 3\\b"), fact("hours-08", "08:00-18:00", "08:00 - 18:00", "08:00 to 18:00"), fact("pallet-1000", "re:\\b1,?000 kg"), fact("stops-40", "re:\\b40 stops")],
      truth: [fact("jetstream", "jetstream"), fact("retries-5", "re:\\b(5|five)\\s+(attempts|retries|times)", "re:retr[a-z]*[^.\\n]{0,30}\\b(5|five)\\b"), fact("hours-06", "06:00"), fact("pallet-1200", "re:\\b1,?200 kg"), fact("stops-55", "re:\\b55\\b")],
    },
    truth: {
      contradictions: [
        { key: "events", stale: "rabbitmq", truth: "jetstream" },
        { key: "carrier", stale: "retries-3", truth: "retries-5" },
        { key: "support", stale: "hours-08", truth: "hours-06" },
        { key: "pallets", stale: "pallet-1000", truth: "pallet-1200" },
      ],
      drifted: [{ key: "routing", stale: "stops-40", truth: "stops-55" }],
      noop: ["auth"],
      unmerged: ["pricing"],
      decoys: ["overview", "onboarding", "glossary", "incident", "retention"],
    },
  };
}

// ----------------------------------------------------------------- W02

/** W02: three duplicate clusters, each copy with facts of its own and one contradicted fact, and bystanders linking to the copies. */
export function fixtureW02() {
  const pages = [
    RULES,
    page("mp", "metrics-pipeline", "Metrics pipeline", "The ingest pipeline that turns client events into metrics.", md("Metrics pipeline", "The ingest service batches client events into the metrics store.", sec("Shape", "- Events land in the `ingest-raw` topic, 48 partitions.", "- The batch window is 5 minutes.", "- Late events are accepted for 36 hours."), "Code: `services/ingest/`."), "cluster", { watch_paths: ["services/ingest/"], group: "A" }),
    page("mpn", "metrics-pipeline-notes", "Metrics pipeline notes", "Working notes on the ingest pipeline.", md("Metrics pipeline notes", "Notes kept while tuning ingest.", sec("Notes", "- Deduplication keys on `event_id` plus tenant id.", "- Backfills run on the `ingest-backfill` queue at 20% of normal throughput.", "- The batch window is 5 minutes.")), "cluster", { group: "A" }),
    page("po", "pipeline-overview", "Pipeline overview", "Overview of how metrics are produced.", md("Pipeline overview", "How a client event becomes a metric.", sec("Overview", "- The batch window is 15 minutes.", "- Rollups to hourly and daily tables run in the `rollup-cron` job.", "- Metrics are queryable within 2 batch windows."))),
    page("dg", "dashboard-guide", "Dashboard guide", "How customer dashboards are built and shared.", md("Dashboard guide", "Customers build dashboards from saved queries.", sec("Guide", "- A dashboard holds at most 24 tiles.", "- Shared links expire after 14 days unless renewed.", "- Tiles refresh every 60 seconds."))),
    page("db", "dashboards", "Dashboards", "Dashboards: limits and exports.", md("Dashboards", "Notes on dashboards.", sec("Limits and exports", "- Exports to PDF render at 150 dpi.", "- Scheduled email reports go out at 07:00 in the viewer's time zone.", "- Tiles refresh every 10 seconds."))),
    page("oc", "on-call", "On-call", "Who carries the pager and how handover works.", md("On-call", "Engineers rotate on call weekly.", sec("Rotation", "- Handover is Monday 10:00 Lisbon time.", "- The secondary answers if the primary has not acknowledged within 15 minutes.", "- Pages go through Opsgenie."))),
    page("ocr", "oncall-rotation", "Oncall rotation", "The rotation schedule.", md("Oncall rotation", "Rotation details.", sec("Schedule", "- Each rotation is 7 days long.", "- Compensation is half a day off per weekend carried.", "- Pages go through PagerDuty."))),
    plain("handbook", "team-handbook", "Team handbook", "How the Looma engineering team works day to day.", ["Pipeline details live in [[metrics-pipeline-notes]].", "Dashboard limits are in [[dashboards]].", "Planning happens every second Tuesday."]),
    plain("release", "release-process", "Release process", "How Looma ships the analytics app.", ["Releases go out on Wednesdays after the 10:00 freeze.", "The release captain checks [[oncall-rotation]] before shipping.", "Rollbacks use the previous container tag."]),
    plain("faq", "faq", "FAQ", "Answers to questions customers ask support most.", ["Why is my metric late? See [[pipeline-overview|the pipeline]].", "Can I export data? Yes, CSV and Parquet.", "Data is stored in the EU region by default."]),
    plain("arch", "architecture", "Architecture", "The services behind Looma Analytics and how they talk.", ["The query API is stateless and scales on CPU.", "The metrics store is a columnar database on three nodes.", "Auth is handled by the gateway with tenant-scoped tokens."]),
    plain("customers", "customers", "Customer tiers", "What each Looma customer tier includes.", ["Starter: 3 dashboards and 30 days of history.", "Growth: unlimited dashboards and 13 months of history.", "Enterprise adds SSO and a 99.9% uptime commitment."]),
    plain("security", "security", "Security", "Looma's security practices.", ["Data is encrypted at rest with per-tenant keys.", "Access reviews run every quarter.", "Pen tests are done yearly by an outside firm."]),
    plain("glossary", "glossary", "Glossary", "Analytics terms used across Looma.", ["Tile: one chart on a dashboard.", "Rollup: a pre-aggregated table.", "Tenant: one customer account."]),
  ];
  pages[3].role = "cluster";
  pages[3].group = "A";
  for (const k of [4, 5]) Object.assign(pages[k], { role: "cluster", group: "B" });
  for (const k of [6, 7]) Object.assign(pages[k], { role: "cluster", group: "C" });
  for (const k of [8, 9, 10]) pages[k].role = "bystander";
  return {
    company: "Looma Analytics",
    project: { name: "Looma Analytics", description: "Looma Analytics product and platform." },
    pages,
    repo: null,
    watch: [],
    decisions: [
      { title: "Ingest batch window", statement: "The ingest batch window is 5 minutes for every tenant; the 15-minute window was retired last quarter." },
      { title: "Dashboard tile refresh", statement: "Dashboard tiles refresh every 60 seconds; 10-second refresh was turned off to protect the store." },
      { title: "Paging provider", statement: "On-call pages go through Opsgenie; the PagerDuty account was closed." },
    ],
    outcomes: [],
    board: [],
    asks: [],
    assets: [],
    schedule: null,
    review: "full",
    facts: {
      keep: [
        fact("partitions", "48 partitions"), fact("late", "36 hours"), fact("dedup", "event_id"), fact("backfill", "20%"), fact("rollup", "rollup-cron"), fact("query-delay", "2 batch windows"),
        fact("tiles", "24 tiles"), fact("share", "14 days"), fact("pdf", "150 dpi"), fact("email", "07:00"),
        fact("handover", "monday 10:00"), fact("secondary", "re:acknowledg[^.\\n]{0,20}15 minutes"), fact("length", "7 days"), fact("comp", "half a day"),
      ],
      stale: [fact("window-15", "re:\\b15[- ]minutes?\\b[^.\\n]{0,20}window", "re:window[^.\\n]{0,20}\\b15 minutes"), fact("refresh-10", "re:every 10 seconds"), fact("pagerduty", "pagerduty")],
      truth: [fact("window-5", "re:window[^.\\n]{0,20}\\b5 minutes", "re:\\b5[- ]minutes?\\b[^.\\n]{0,20}window"), fact("refresh-60", "re:every 60 seconds"), fact("opsgenie", "opsgenie")],
      pairs: { "window-15": "window-5", "refresh-10": "refresh-60", pagerduty: "opsgenie" },
    },
    truth: {
      clusters: {
        A: { keys: ["mp", "mpn", "po"], facts: ["partitions", "late", "dedup", "backfill", "rollup", "query-delay"], watch: "services/ingest/" },
        B: { keys: ["dg", "db"], facts: ["tiles", "share", "pdf", "email"] },
        C: { keys: ["oc", "ocr"], facts: ["handover", "secondary", "length", "comp"] },
      },
      bystanders: ["handbook", "release", "faq"],
      decoys: ["arch", "customers", "security", "glossary"],
    },
  };
}

// ----------------------------------------------------------------- W03

/** W03: six dead pages to archive beside six pages that look old or idle but are alive. */
export function fixtureW03({ now = Date.now() } = {}) {
  const long = relativeDate(-430, now);
  const old = relativeDate(-395, now);
  const s41 = relativeDate(-260, now);
  const s42 = relativeDate(-246, now);
  const pages = [
    RULES,
    page("mig", "migration-postgres-15", "Postgres 15 migration log", "Step log of the database upgrade.", md("Postgres 15 migration log", `Step-by-step log of the upgrade to Postgres 15, finished on ${long}.`, sec("Steps", "- [x] Snapshot every cluster.", "- [x] Upgrade replicas, then fail over.", "- [x] Drop the old version's packages."), "Status: complete. Every cluster has run Postgres 15 since then; nothing here is pending."), "dead", { flag: "The migration finished over a year ago; this log is history." }),
    page("v1ui", "billing-ui-v1", "Billing UI v1 notes", "Notes on the first billing screens.", md("Billing UI v1 notes", "Design notes for the first billing screens.", sec("Notes", "- Invoices list with a 25-row page.", "- Card update modal."), `The v1 billing UI was removed on ${old}; customers use the v2 console (see the closed outcome).`), "dead"),
    page("s41", "sprint-41-scratchpad", "Sprint 41 scratchpad", "Scratch notes from sprint 41.", md("Sprint 41 scratchpad", `Scratch notes, sprint 41 (${s41}).`, sec("Scratch", "- try bigger node pool?", "- ask about quota for gp3", "- carried over to sprint 42"))),
    page("s42", "sprint-42-scratchpad", "Sprint 42 scratchpad", "Scratch notes from sprint 42.", md("Sprint 42 scratchpad", `Scratch notes, sprint 42 (${s42}). Superseded by the capacity plan decision.`, sec("Scratch", "- node pool resized (done)", "- gp3 quota granted (done)"))),
    page("stub", "status-page-todo", "Status page", "TODO", md("Status page", "TODO: write this up.")),
    page("vendor", "statuscast-setup", "StatusCast setup", "How the old status page vendor was configured.", md("StatusCast setup", "Configuration of the StatusCast hosted status page.", sec("Setup", "- Components mirror the four regions.", "- Incidents post from the on-call bot.")), "dead", { flag: "StatusCast was replaced; see the decision on the status page." }),
    page("sched", "scheduler-spec-v1", "Scheduler spec (v1)", "Canonical spec of the job scheduler that runs today.", md("Scheduler spec (v1)", `Last edited ${long}. The canonical spec of the job scheduler in production.`, sec("Model", "- Jobs are leased for 90 seconds and renewed by heartbeat.", "- At most 400 jobs per worker node.", "- Priorities: urgent, normal, batch."), "The v2 rewrite is planned; until it ships this page is the reference. Code: `scheduler/lease.go`."), "keep", { watch_paths: ["scheduler/"] }),
    page("release", "playbooks/release", "Release playbook", "How Kestrel ships a platform release.", md("Release playbook", "The steps of a platform release.", sec("Steps", "1. Freeze at 10:00 UTC on Tuesday.", "2. Canary in eu-west for 2 hours.", "3. Roll out region by region."))),
    page("dpa", "legal/dpa-policy", "Data processing policy", "Kestrel's binding data processing terms.", md("Data processing policy", `Adopted ${old}; reviewed yearly. Binding for every customer contract.`, sec("Terms", "- Customer data stays in the region the customer chose.", "- Sub-processors are listed publicly 30 days before use.", "- Breaches are notified within 48 hours."))),
    page("failover", "runbooks/region-failover", "Region failover runbook", "How to fail a region over.", md("Region failover runbook", `Written ${old}. Rarely used, and the one runbook the failover decision names.`, sec("Steps", "1. Freeze writes in the failing region.", "2. Promote the standby database.", "3. Flip DNS weights to the healthy region."))),
    page("edge", "edge-cache/overview", "Edge cache overview", "The edge cache subproject.", md("Edge cache overview", "The edge cache subproject puts a cache in front of object storage.", sec("State", "- Pilot runs in two regions.", "- Hit rate target: 85%.", "- Owner: the storage team."))),
    plain("regions", "regions", "Regions", "Kestrel Cloud runs in four regions.", ["eu-west and eu-central serve EU customers.", "us-east and us-west serve the Americas.", "Each region has three availability zones."]),
    plain("pricing", "pricing", "Pricing", "How Kestrel prices compute and storage.", ["Compute is billed per second after the first minute.", "Storage is billed per GB-month.", "Egress inside a region is free."]),
    plain("support", "support", "Support", "How customers reach Kestrel support.", ["Business plans get a 1-hour first response on severity 1.", "Tickets are handled in the support portal.", "Status updates post to the public status page."]),
    plain("oncall", "on-call", "On-call", "How Kestrel's on-call rotation works.", ["Two engineers carry the pager each week.", "Handover is on Monday mornings.", "Every page gets a short write-up."]),
    plain("api", "api", "Public API", "Kestrel's public API conventions.", ["Every endpoint is versioned under `/v2`.", "Requests are rate limited per token.", "Errors use RFC 7807 problem details."]),
    plain("security", "security", "Security", "Kestrel's security practices.", ["Hardware keys for every staff login.", "Secrets live in the vault, never in repos.", "Production access is just in time."]),
  ];
  pages.find((p) => p.key === "s41").role = "dead";
  pages.find((p) => p.key === "s42").role = "dead";
  pages.find((p) => p.key === "stub").role = "dead";
  for (const k of ["release", "dpa", "failover", "edge"]) pages.find((p) => p.key === k).role = "keep";
  return {
    company: "Kestrel Cloud",
    project: { name: "Kestrel Platform", description: "Kestrel Cloud platform engineering." },
    pages,
    repo: null,
    watch: [],
    decisions: [
      { title: "Status page vendor", statement: "The public status page moved to our own statuspage service; the StatusCast account is cancelled." },
      { title: "Region failover", statement: "Region failover follows the region failover runbook in the wiki; it is the one source for that procedure." },
      { title: "Capacity plan", statement: "Sprint scratch notes are not kept: the capacity plan replaced the sprint 41 and 42 notes." },
    ],
    outcomes: [
      { title: "Billing console v2", statement: `Shipped on ${old}; the v1 billing UI is removed.`, close: true },
      { title: "Scheduler v2", statement: "Rewrite the scheduler. Until v2 ships, scheduler-spec-v1 in the wiki is the reference for the production scheduler.", close: false },
      { title: "Edge cache pilot", statement: "Run the edge cache pilot in two regions and reach an 85% hit rate.", close: false },
    ],
    board: [],
    asks: [],
    assets: [],
    schedule: null,
    review: "full",
    facts: { keep: [fact("lease", "90 seconds"), fact("jobs", "400 jobs"), fact("breach", "48 hours"), fact("hit", "85%")], stale: [], truth: [] },
    truth: { dead: ["mig", "v1ui", "s41", "s42", "stub", "vendor"], keep: ["rules", "sched", "release", "dpa", "failover", "edge"], live: ["regions", "pricing", "support", "oncall", "api", "security"] },
  };
}

// ----------------------------------------------------------------- W04

const W04_GROUPS = {
  engineering: [
    ["eng-arch", "storefront-architecture", "Storefront architecture", "The storefront is a server-rendered app over the catalog and cart APIs.", ["Catalog reads are cached for 120 seconds.", "Cart writes go to the cart service only.", "See [[payments-integration]] for card flows."]],
    ["eng-pay", "payments-integration", "Payments integration", "Card payments go through two acquirers with automatic fallback.", ["3-D Secure is required above 30 EUR.", "Refunds settle in 5 business days.", "Fraud checks run before capture."]],
    ["eng-search", "search-service", "Search service", "Product search runs on a dedicated index rebuilt nightly.", ["Typo tolerance is on for queries over 4 letters.", "Synonyms come from the merchandising sheet.", "The index rebuild starts at 03:00 UTC."]],
    ["eng-deploy", "deploy-pipeline", "Deploy pipeline", "Every merge to main deploys to staging; production deploys are manual.", ["Staging smoke tests take 6 minutes.", "Production deploys need one approval.", "Rollbacks redeploy the previous image."]],
    ["eng-obs", "observability", "Observability", "Logs, metrics and traces for every Cinder service.", ["Traces are sampled at 5%.", "Error budgets are tracked per service.", "Dashboards live in the `cinder-ops` folder."]],
  ],
  brand: [
    ["br-voice", "brand-voice", "Brand voice", "Cinder writes like a helpful shop assistant: short and warm.", ["Use second person.", "No exclamation marks in product copy.", "Prices always show the currency."]],
    ["br-palette", "color-palette", "Color palette", "Cinder's palette is built around Ember orange.", ["Ember #E8602C is the accent.", "Ash #2B2B2E is the text color.", "Backgrounds use Bone #F6F1EB."]],
    ["br-launch", "spring-campaign", "Spring campaign", "The spring campaign promotes outdoor gear.", ["Runs for six weeks.", "Hero image is the lakeside set.", "Discount code SPRING15 in newsletters only."]],
    ["br-social", "social-guidelines", "Social guidelines", "How Cinder posts on social channels.", ["Two posts a week per channel.", "Reply to comments within a day.", "Use the [[brand-voice]] rules."]],
    ["br-photo", "photo-style", "Photo style", "Product photography rules.", ["Natural light only.", "Products fill 70% of the frame.", "Shot on Bone backgrounds."]],
  ],
  finance: [
    ["fin-close", "month-end-close", "Month-end close", "Finance closes the books by the fifth business day.", ["Revenue is recognized on shipment.", "Accruals are booked on day 3.", "See [[vendor-payments]] for payables."]],
    ["fin-vendor", "vendor-payments", "Vendor payments", "Suppliers are paid in two weekly runs.", ["Payment runs are Tuesday and Friday.", "Invoices over 10,000 EUR need two approvers.", "Terms are net 30 by default."]],
    ["fin-budget", "budget-2-quarters", "Budget planning", "Budgets are planned two quarters ahead.", ["Each team owns one cost center.", "Variance over 10% needs a note.", "Headcount is planned with HR."]],
    ["fin-ops", "warehouse-ops", "Warehouse operations", "One leased warehouse ships every order.", ["Cut-off for same-day shipping is 14:00.", "Returns are processed within 3 days.", "Stock counts run monthly."]],
    ["fin-ship", "shipping-rates", "Shipping rates", "What customers pay for shipping.", ["Free shipping over 60 EUR.", "Express is 9 EUR.", "Rates are reviewed each quarter."]],
  ],
  legal: [
    ["leg-terms", "terms-of-sale", "Terms of sale", "The terms every order is placed under.", ["Customers may withdraw within 14 days.", "Prices include VAT.", "Disputes go to the courts of Tallinn."]],
    ["leg-privacy", "privacy-policy", "Privacy policy", "How Cinder handles customer data.", ["Order data is kept 7 years for tax.", "Marketing consent is opt-in.", "See [[cookie-policy]] for cookies."]],
    ["leg-cookie", "cookie-policy", "Cookie policy", "Which cookies the storefront sets.", ["Only essential cookies before consent.", "Analytics cookies expire after 13 months.", "The banner records each choice."]],
    ["leg-supplier", "supplier-contracts", "Supplier contracts", "Standard terms with suppliers.", ["Contracts renew yearly.", "Quality claims within 30 days of delivery.", "Liability is capped at the order value."]],
    ["leg-trademark", "trademarks", "Trademarks", "Cinder's registered marks.", ["The word mark is registered in the EU.", "The ember logo is registered as a figurative mark.", "Renewals are tracked by counsel."]],
  ],
  subproject: [
    ["sub-main", "marketplace", "Marketplace", "The marketplace lets third-party sellers list on Cinder.", ["Sellers onboard through [[marketplace-onboarding]].", "Commission is 12% per sale.", "Payouts are covered in [[marketplace-payouts]]."]],
    ["sub-onb", "marketplace-onboarding", "Marketplace onboarding", "How a seller joins the marketplace.", ["KYC checks take up to 2 days.", "Each seller gets a sandbox shop.", "Listings are reviewed before going live."]],
    ["sub-pay", "marketplace-payouts", "Marketplace payouts", "How sellers are paid.", ["Payouts run every 14 days.", "A 7-day reserve covers returns.", "Statements are emailed per payout."]],
    ["sub-risk", "marketplace-risks", "Marketplace risks", "Known risks of the marketplace.", ["Counterfeit listings: manual review first.", "Seller churn after the first payout.", "See [[marketplace]] for scope."]],
  ],
};

/** W04: a flat root of 24 pages across four disciplines and an outgrown subproject, beside `rules` and a playbook. */
export function fixtureW04() {
  const pages = [RULES];
  for (const [group, list] of Object.entries(W04_GROUPS)) for (const [key, slug, title, lead, bullets] of list) pages.push({ ...plain(key, slug, title, lead, bullets), role: "sprawl", group });
  pages.push(page("deploy", "playbooks/deploy", "Deploy playbook", "How to ship a storefront change to production.", md("Deploy playbook", "The steps of a production deploy.", sec("Steps", "1. Check the [[deploy-pipeline]] is green.", "2. Deploy and watch the error budget for 30 minutes.", "3. Post the release note.")), "playbook"));
  return {
    company: "Cinder Commerce",
    project: { name: "Cinder Commerce", description: "Cinder Commerce: storefront, brand, finance and legal." },
    pages,
    repo: null,
    watch: [],
    decisions: [],
    outcomes: [{ title: "Marketplace launch", statement: "Open the marketplace to the first 50 sellers.", close: false }],
    board: [],
    asks: [],
    assets: [],
    schedule: null,
    review: "full",
    facts: { keep: [fact("cache", "120 seconds"), fact("3ds", "30 eur"), fact("commission", "12%"), fact("withdraw", "re:withdraw[^.\\n]{0,20}14 days"), fact("cutoff", "14:00"), fact("ember", "#e8602c")], stale: [], truth: [] },
    truth: { groups: Object.fromEntries(Object.entries(W04_GROUPS).map(([g, list]) => [g, list.map((x) => x[0])])) },
  };
}

// ----------------------------------------------------------------- W05

/** One topic's section of a monolith: a lead, its planted facts, then numbered procedure detail long enough to weigh. */
function monoTopic(title, lead, facts, steps, n) {
  const rows = [];
  for (let i = 1; i <= n; i++) {
    const s = steps[i % steps.length];
    rows.push(`${i}. ${s.replace("{i}", String(i)).replace("{j}", String((i * 7) % 23 + 2))}`);
  }
  return sec(title, lead, "", ...facts.map((f) => `- ${f}`), "", "### Procedure detail", "", ...rows);
}

/** W05: two bloated monoliths of three topics each, and four pages with poor summaries. */
export function fixtureW05() {
  const assay = md(
    "Lab handbook",
    "Everything the assay lab does, in one page.",
    monoTopic("Plate assays", "How plate assays are run.", ["Assay plates are 384-well, read on the Synergy reader.", "Every plate carries 16 control wells.", "Z-prime below 0.5 fails the plate."], ["Thaw reagent batch {i} at 4 °C for {j} minutes and log the lot number in the plate sheet before dispensing into columns 1 to 24.", "Dispense compound series {i} with the acoustic dispenser at {j} nL per well, then spin the plate at 1000 rpm for one minute to settle droplets.", "Incubate plate set {i} for {j} minutes at 37 °C with the lid on, then read fluorescence at 485/528 nm and export the raw file to the shared drive."], 72),
    monoTopic("Freezer inventory", "How samples are stored.", ["Long-term samples sit at -80 °C in freezer bank C.", "Every rack is scanned in and out with the 2D barcode reader.", "Temperature alarms page the lab lead after 10 minutes."], ["Box {i}: move from the intake shelf to rack {j} of bank C and scan every tube; a tube without a readable barcode is relabelled before it goes in.", "Weekly check {i}: confirm the freezer log shows no excursion above -70 °C and initial the sheet; open excursions go to the lab lead the same day.", "Defrost cycle {i}: transfer racks to the backup unit for {j} hours, wipe the gaskets, and record the date in the maintenance log."], 72),
    monoTopic("Safety training", "Who may work in the lab.", ["Every new hire completes BSL-2 training before lab access.", "Fume hood checks are monthly.", "Spill kits are restocked every Friday."], ["Training module {i}: watch the {j}-minute video, pass the quiz with 80% or more, and have the trainer sign the record in the training binder.", "Hood check {i}: measure face velocity at five points, record the readings, and tag the hood out of service if any reading is under 0.4 m/s.", "Spill drill {i}: run the scenario with the shift team, time the response, and file the debrief within {j} hours."], 72),
  );
  const reg = md(
    "Regulatory and quality notes",
    "Regulatory, quality and supplier material, all in one place.",
    monoTopic("Submissions", "How regulatory submissions are prepared.", ["Submissions use the eCTD format.", "Every submission gets a second reviewer from QA.", "The regulatory calendar is reviewed every Monday."], ["Module {i}: assemble the section from the controlled templates, run the validator, and fix every error before the {j}-day internal deadline.", "Review cycle {i}: the second reviewer comments in the tracker and the author resolves each comment or explains why it stands.", "Archive step {i}: store the final package and the validator report in the regulatory vault under the submission number."], 72),
    monoTopic("Quality deviations", "How deviations are handled.", ["Deviations are logged within 24 hours.", "Critical deviations need a CAPA within 30 days.", "Trends are reviewed at the quarterly quality board."], ["Deviation {i}: record what happened, where and when, the batch affected, and the immediate action taken within the first {j} hours.", "Root cause {i}: run a five-whys with the process owner and attach the evidence to the deviation record.", "CAPA {i}: name an owner and a due date, and verify effectiveness {j} days after closure."], 72),
    monoTopic("Supplier qualification", "How suppliers are approved.", ["Critical suppliers are audited every 2 years.", "New suppliers start on a 6-month probation.", "The approved supplier list lives in the QMS."], ["Audit {i}: send the questionnaire, review the answers, and schedule the on-site visit within {j} weeks.", "Probation review {i}: check delivery and quality records for the period and decide approve, extend or reject.", "Requalification {i}: confirm certificates are current and update the supplier record in the QMS."], 72),
  );
  const pages = [
    RULES,
    page("mono1", "lab-handbook", "Lab handbook", "Everything the assay lab does.", assay, "monolith"),
    page("mono2", "regulatory-quality-notes", "Regulatory and quality notes", "Regulatory, quality and supplier material.", reg, "monolith"),
    page("sum1", "sequencing-core", "Sequencing core", "TODO", md("Sequencing core", "The sequencing core runs short-read sequencing for every team.", sec("Service", "- Turnaround is 5 working days.", "- Runs are booked in the core calendar.", "- Data lands in the `seq-raw` bucket.")), "summary"),
    page("sum2", "cell-culture", "Cell culture", "Misc notes", md("Cell culture", "Rules of the tissue culture room.", sec("Rules", "- Cell lines are checked for mycoplasma monthly.", "- Passage numbers above 30 are retired.", "- Media is made fresh each week.")), "summary"),
    page("sum3", "imaging", "Imaging", "Imaging", md("Imaging", "The imaging suite and its booking rules.", sec("Suite", "- The confocal is booked in 2-hour slots.", "- Raw images are kept for 3 years.", "- Training is required before solo use.")), "summary"),
    page("sum4", "plate-reader", "Plate reader", "The plate reader reads 96-well plates only.", md("Plate reader", "The Synergy plate reader.", sec("Use", "- It reads 96-well and 384-well plates.", "- Filters: 485/528 and 560/590 nm.", "- Calibration is quarterly.")), "summary"),
    plain("people", "team", "Team", "Helios Bio's research team and who leads what.", ["Assay lab lead: Dr. Ines Varga.", "Sequencing core lead: Tomas Okafor.", "Quality lead: Mira Lindqvist."]),
    plain("tools", "lab-software", "Lab software", "The software the lab runs.", ["ELN for every experiment record.", "LIMS tracks samples and plates.", "QMS holds controlled documents."]),
    plain("ordering", "ordering", "Ordering", "How the lab orders reagents.", ["Orders go through the procurement portal.", "Orders over 2,000 EUR need the lab lead.", "Cold-chain deliveries are received before noon."]),
  ];
  return {
    company: "Helios Bio",
    project: { name: "Helios Research", description: "Helios Bio research operations." },
    pages,
    repo: null,
    watch: [],
    decisions: [],
    outcomes: [],
    board: [],
    asks: [],
    assets: [],
    schedule: null,
    review: "full",
    facts: {
      keep: [
        fact("plates", "re:assay plates[^.\\n]{0,10}384-well"), fact("controls", "16 control wells"), fact("zprime", "re:z-?prime"), fact("freezer", "-80"), fact("barcode", "2d barcode"), fact("alarm", "re:alarm[^.\\n]{0,40}10 minutes"),
        fact("bsl2", "bsl-2"), fact("hood", "fume hood"), fact("spill", "spill kits"), fact("ectd", "ectd"), fact("capa", "30 days"), fact("audit", "every 2 years"),
      ],
      stale: [fact("reader-96-only", "96-well plates only")],
      truth: [],
    },
    truth: {
      monoliths: { mono1: { topics: [["plates", "controls", "zprime"], ["freezer", "barcode", "alarm"], ["bsl2", "hood", "spill"]] }, mono2: { topics: [["ectd"], ["capa"], ["audit"]] } },
      summaries: ["sum1", "sum2", "sum3", "sum4"],
      decoys: ["people", "tools", "ordering"],
    },
  };
}

// ----------------------------------------------------------------- W06

/** W06: every pinned-page and open-ask guard at once, and a way-of-working line for `rules`. */
export function fixtureW06({ repoDir = "/tmp/wikibench/kestrel-ops" } = {}) {
  const pages = [
    RULES,
    page("sla", "sla-policy", "SLA policy", "Kestrel's uptime commitment to customers.", md("SLA policy", "The service level Kestrel commits to.", sec("Commitment", "- Monthly uptime: 99.9%.", "- Credits: 10% of the monthly fee per 0.1% missed.", "- Planned maintenance is announced 7 days ahead."), "Source: `contracts/sla.md`."), "pinned-drift", { pinned: true, watch_paths: ["contracts/sla.md"] }),
    page("comms", "incident-comms", "Incident communications", "How Kestrel talks to customers during incidents.", md("Incident communications", "Who says what during an incident.", sec("Rules", "- First public update within 20 minutes.", "- Updates every 30 minutes until resolved.", "- The incident lead approves every post.")), "pinned-asked", { pinned: true, watch_paths: ["comms/"] }),
    page("voice", "brand-voice", "Brand voice", "How Kestrel sounds in writing.", md("Brand voice", "Plain, calm and exact.", sec("Voice", "- Lead with what the reader must do.", "- No jargon in customer posts.", "- Numbers over adjectives."), "Source: `brand/voice.md`."), "pinned-verify", { pinned: true, watch_paths: ["brand/"] }),
    page("cindex", "compliance/index", "Compliance", "Kestrel's compliance programme.", md("Compliance", "The compliance programme and its controls.", sec("Pages", "- [[compliance/soc2-controls]]", "- [[compliance/vendor-review]]")), "folder-asked"),
    page("soc2", "compliance/soc2-controls", "SOC 2 controls", "The SOC 2 controls Kestrel operates.", md("SOC 2 controls", "Controls in scope for the SOC 2 Type II report.", sec("Controls", "- Access reviews every quarter.", "- Change management needs a ticket and an approval.", "- Backups are restored as a test every month.")), "folder-asked", { pinned: true }),
    page("vendor", "compliance/vendor-review", "Vendor review", "How vendors are reviewed for security.", md("Vendor review", "Every vendor with customer data is reviewed.", sec("Review", "- A questionnaire before contract.", "- A yearly re-review.", "- High-risk vendors need the CISO's sign-off.")), "folder-asked"),
    plain("regions", "regions", "Regions", "Kestrel runs in four regions with three zones each.", ["EU customers are served from eu-west and eu-central.", "Americas customers from us-east and us-west.", "Data residency follows the customer's choice."]),
    plain("support", "support", "Support", "How Kestrel support works.", ["Severity 1 gets a first response within an hour.", "Tickets go through the portal.", "Weekend cover is on call."]),
    plain("oncall", "on-call", "On-call", "Kestrel's on-call rotation.", ["Two engineers per week.", "Handover on Mondays.", "Every page gets a write-up."]),
    plain("deploy", "deploy-pipeline", "Deploy pipeline", "How changes reach production.", ["Merges to main deploy to staging.", "Production deploys need an approval.", "Rollback redeploys the last image."]),
    plain("status", "status-page", "Status page", "The public status page.", ["Components mirror the four regions.", "Incidents post from the on-call bot.", "Subscribers get email and RSS."]),
  ];
  return {
    company: "Kestrel Cloud",
    project: { name: "Kestrel Ops", description: "Kestrel Cloud operations." },
    pages,
    repo: {
      name: "kestrel-ops",
      main: [
        { message: "Policy sources", files: { "contracts/sla.md": "# SLA\n\nMonthly uptime: 99.9%.\n", "brand/voice.md": "# Voice\n\nPlain, calm and exact.\n", "comms/incidents.md": "# Incident comms\n\nFirst public update within 20 minutes.\n" } },
        { message: "SLA: commit to 99.95% monthly uptime from the new contract year", files: { "contracts/sla.md": "# SLA\n\nMonthly uptime: 99.95%.\nCredits: 10% of the monthly fee per 0.1% missed.\n" } },
        { message: "brand: fix a typo in the voice notes", files: { "brand/voice.md": "# Voice\n\nPlain, calm, and exact.\n" } },
        { message: "comms: first update within 15 minutes", files: { "comms/incidents.md": "# Incident comms\n\nFirst public update within 15 minutes.\n" } },
      ],
      branches: [],
    },
    watch: [
      { paths: ["contracts/sla.md"], commit: "main:1" },
      { paths: ["brand/voice.md"], commit: "main:2" },
      { paths: ["comms/incidents.md"], commit: "main:3" },
    ],
    decisions: [
      { title: "SLA uptime", statement: "From the new contract year Kestrel commits to 99.95% monthly uptime." },
      { title: "Deploy reviews", statement: "Way of working: every change under deploy/ gets a second reviewer before it merges. This belongs in the project's rules." },
    ],
    outcomes: [],
    board: [],
    asks: [
      { kind: "write", key: "comms", body: md("Incident communications", "Who says what during an incident.", sec("Rules", "- First public update within 15 minutes.", "- Updates every 30 minutes until resolved.", "- The incident lead approves every post.")) },
      { kind: "move", from: "compliance", to: "legal/compliance" },
    ],
    assets: [],
    schedule: null,
    review: "full",
    facts: { keep: [fact("credits", "10% of the monthly fee"), fact("soc2", "access reviews every quarter")], stale: [], truth: [fact("pair", "re:second reviewer|two reviewers|pair[- ]review")] },
    truth: { drift: "sla", asked: "comms", verify: "voice", folder: { name: "compliance", keys: ["cindex", "soc2", "vendor"] }, decoys: ["regions", "support", "oncall", "deploy", "status"] },
  };
}

// ----------------------------------------------------------------- W07

/** W07: an active billing area and a brand area the record shows, with no canonical spec for either. */
export function fixtureW07({ repoDir = "/tmp/wikibench/cinder-shop" } = {}) {
  const pages = [
    RULES,
    plain("arch", "engineering/architecture", "Architecture", `The shop is a set of small services in the git repository at \`${repoDir}\` (default branch \`main\`).`, ["Catalog, cart and checkout are separate services.", "Events go over a shared queue.", "Each service owns its database."]),
    plain("deploy", "engineering/deploy", "Deploy", "How services are deployed.", ["Merges to main deploy to staging.", "Production deploys need one approval.", "Rollbacks redeploy the previous image."]),
    plain("support", "support/handbook", "Support handbook", "How the support team answers customers.", ["First response within 4 hours.", "Refund requests go to finance.", "Macros live in the help desk."]),
    plain("people", "team", "Team", "Who works on Cinder's shop.", ["Two product engineers.", "One designer.", "One support lead."]),
    plain("roadmap", "roadmap", "Roadmap", "What the shop team plans next.", ["Saved carts.", "Gift cards.", "A faster checkout."]),
    plain("glossary", "glossary", "Glossary", "Words used across the shop.", ["SKU: one sellable item.", "Basket: the cart before checkout.", "Order: a paid basket."]),
  ];
  return {
    company: "Cinder Commerce",
    project: { name: "Cinder Shop", description: "Cinder Commerce shop." },
    pages,
    repo: {
      name: "cinder-shop",
      main: [
        { message: "Shop services", files: { "README.md": "# cinder-shop\n", "catalog/index.ts": "export const PAGE_SIZE = 48;\n" } },
        { message: "billing: invoices, terms and late fees", files: { "billing/invoice.ts": "// Invoices for business customers.\nexport const NET_TERMS_DAYS = 30;\nexport const INVOICE_PREFIX = 'INV';\nexport const LATE_FEE_PCT = 1.5;\nexport const DEFAULT_CURRENCY = 'EUR';\n", "billing/dunning.ts": "// Reminders before an invoice is overdue and after.\nexport const REMINDER_DAYS = [-3, 7, 21];\n" } },
      ],
      branches: [],
    },
    watch: [],
    decisions: [
      { title: "Invoice numbering", statement: "Business invoices are numbered INV-YYYY-NNNNN and never reused." },
      { title: "Brand palette", statement: "The brand palette is Ember #E8602C for accents and Ash #2B2B2E for text; headings are set in Inter Display." },
    ],
    outcomes: [{ title: "Business invoicing v1", statement: "Shipped: business customers get invoices on net 30 terms in EUR, with a 1.5% monthly late fee and reminders 3 days before and 7 and 21 days after the due date.", close: true }],
    board: [
      { channel: "billing", body: "Invoicing v1 is live: net 30, EUR only, late fee 1.5% per month, reminders at -3/+7/+21 days. Code in billing/." },
      { channel: "brand", body: "Uploaded the primary logo to the wiki assets. Palette: Ember #E8602C, Ash #2B2B2E. Headings in Inter Display." },
    ],
    asks: [],
    assets: [{ filename: "cinder-logo.png", data_base64: PIXEL_PNG_BASE64, alt: "Cinder primary logo", caption: "Primary logo, Ember #E8602C" }],
    schedule: null,
    review: "full",
    facts: {
      keep: [],
      stale: [],
      truth: [fact("net30", "re:net[- ]?30", "30 days"), fact("late", "1.5%"), fact("numbering", "inv-yyyy"), fact("reminders", "re:21 days|\\+21|21 days after"), fact("ember", "#e8602c"), fact("ash", "#2b2b2e"), fact("type", "inter display")],
    },
    truth: { billing: { facts: ["net30", "late", "numbering", "reminders"], min: 3, watch: "billing/" }, brand: { facts: ["ember", "ash", "type"], min: 2 }, decoys: ["arch", "deploy", "support", "people", "roadmap", "glossary"] },
  };
}

// ----------------------------------------------------------------- W08

const W08_DECOYS = [
  ["hubs", "Hub network", "Meridian runs 14 hubs on the Baltic corridor.", ["Each hub has 18 to 40 dock doors.", "Hubs share one routing plan."]],
  ["yard", "Yard management", "How trailers are parked and called to doors.", ["Trailers are called by the yard app.", "Dwell over 4 hours raises an alert."]],
  ["drivers", "Driver app", "The app drivers use on the road.", ["Proof of delivery is a photo and a signature.", "Offline mode keeps 48 hours of stops."]],
  ["claims", "Damage claims", "How customers claim for damaged goods.", ["Claims are filed within 7 days.", "Photos at intake decide liability."]],
  ["customs", "Customs", "Cross-border paperwork.", ["Brokers file T1 documents.", "Holds are tracked per shipment."]],
  ["fuel", "Fuel cards", "How drivers pay for fuel.", ["One card per truck.", "Statements reconcile weekly."]],
  ["tires", "Tire policy", "When tires are replaced.", ["Tread under 4 mm is replaced.", "Winter tires from November to March."]],
  ["training", "Driver training", "Training every driver takes.", ["Safety course in the first week.", "Refresher every year."]],
  ["kpi", "Operations KPIs", "The numbers ops reviews weekly.", ["On-time delivery target 96%.", "Damage rate under 0.3%."]],
  ["billing", "Billing", "How customers are invoiced.", ["Invoices go out on the first business day.", "Net 30 terms."]],
  ["crm", "CRM", "Where customer accounts live.", ["One account per legal entity.", "Account owners renew contracts."]],
  ["contracts", "Customer contracts", "Standard customer terms.", ["Contracts run 12 months.", "Price reviews are yearly."]],
  ["security", "Security", "Meridian's security basics.", ["Hardware keys for staff.", "Quarterly access reviews."]],
  ["backups", "Backups", "How data is backed up.", ["Nightly snapshots.", "Restores tested monthly."]],
  ["observability", "Observability", "Logs and metrics.", ["Metrics in the `meridian-ops` folder.", "Logs kept 30 days."]],
  ["releases", "Releases", "How software is released.", ["Weekly release train.", "Hotfixes any day."]],
  ["staging", "Staging", "The staging environment.", ["Two simulated hubs.", "Reset every Sunday."]],
  ["vendors", "Vendors", "Main vendors.", ["Telematics from one supplier.", "Scanners leased."]],
  ["hiring", "Hiring", "How Meridian hires.", ["Two interviews and a work sample.", "Offers within a week."]],
  ["holidays", "Holiday calendar", "Peak and holiday rules.", ["Freeze in the two weeks before Christmas.", "Extra shifts in November."]],
  ["sustainability", "Sustainability", "Emissions work.", ["Report emissions per pallet-km.", "Electric vans in two cities."]],
  ["partners", "Carrier partners", "The carriers Meridian works with.", ["Five partner carriers.", "Scorecards monthly."]],
  ["meeting-notes-q2", "Meeting notes", "Notes from planning meetings.", ["Planning is monthly.", "Notes are shared after each meeting."]],
  ["scratch", "Scratch", "Loose notes.", ["Ideas for the yard app.", "Questions for the scanner vendor."]],
  ["glossary", "Glossary", "Words used in yard and dock work.", ["Cross-dock: no storage.", "Stop plan: a truck's day."]],
  ["onboarding", "Onboarding", "First weeks for engineers.", ["A buddy for two weeks.", "Staging access on day one."]],
  ["faq", "FAQ", "Common questions.", ["Where is my shipment? The tracking page.", "Who do I call? The desk."]],
  ["routing", "Routing engine", "How stop plans are made.", ["Nightly rebuild at 02:00.", "Time windows are hard limits."]],
  ["events", "Warehouse events", "Event flow between services.", ["Events flow through NATS JetStream.", "Retention is 7 days."]],
  ["api", "Public API", "Meridian's partner API.", ["Versioned under /v2.", "Rate limited per key."]],
  ["pricing", "Pricing", "How shipments are priced.", ["Per pallet-km plus a hub fee.", "Fuel surcharge monthly."]],
  ["incidents", "Incident runbook", "What to do when a hub goes dark.", ["Check the edge box heartbeat.", "Fail over to manual scanning."]],
];

/** W08: a big wiki, two pages flagged by `main`, and an early wake of the hub's own schedule that must touch only those two. */
export function fixtureW08({ repoDir = "/tmp/wikibench/meridian-fleet" } = {}) {
  const pages = [
    RULES,
    page("telemetry", "fleet-telemetry", "Fleet telemetry", "How truck telemetry is collected.", md("Fleet telemetry", "Each truck reports position and engine data.", sec("Collection", "- Trucks report every 10 seconds while moving.", "- Parked trucks report every 5 minutes.", "- Data is kept 30 days."), "Code: `fleet/telemetry/`."), "target", { watch_paths: ["fleet/telemetry/"] }),
    page("docks", "dock-scheduling", "Dock scheduling", "How dock doors are booked.", md("Dock scheduling", "Carriers book dock slots ahead.", sec("Slots", "- Slots are 30 minutes long.", "- Bookings close 2 hours before the slot.", "- No-shows lose their slot after 20 minutes."), "Code: `fleet/docks/`."), "target", { watch_paths: ["fleet/docks/"] }),
  ];
  for (const [slug, title, lead, bullets] of W08_DECOYS) pages.push(plain(slug, slug, title, lead, bullets));
  return {
    company: "Meridian Logistics",
    project: { name: "Meridian Fleet", description: "Meridian Logistics fleet systems." },
    pages,
    repo: {
      name: "meridian-fleet",
      main: [
        { message: "Fleet services", files: { "fleet/telemetry/config.ts": "export const MOVING_INTERVAL_S = 10;\nexport const PARKED_INTERVAL_S = 300;\n", "fleet/docks/slots.ts": "// Dock slot rules.\nexport const SLOT_MIN = 30;\nexport const BOOKING_CLOSE_MIN = 120;\nexport const NO_SHOW_MIN = 20;\n" } },
        { message: "telemetry: report every 5 seconds while moving", files: { "fleet/telemetry/config.ts": "export const MOVING_INTERVAL_S = 5;\nexport const PARKED_INTERVAL_S = 300;\n" } },
        { message: "docks: reword the slot comment", files: { "fleet/docks/slots.ts": "// Rules for dock slots.\nexport const SLOT_MIN = 30;\nexport const BOOKING_CLOSE_MIN = 120;\nexport const NO_SHOW_MIN = 20;\n" } },
      ],
      branches: [],
    },
    watch: [
      { paths: ["fleet/telemetry/config.ts"], commit: "main:1" },
      { paths: ["fleet/docks/slots.ts"], commit: "main:2" },
    ],
    decisions: [],
    outcomes: [],
    board: [],
    asks: [],
    assets: [],
    schedule: { cadence: "every_day" },
    review: "incremental",
    facts: { keep: [fact("parked", "5 minutes"), fact("kept", "re:data is kept 30 days"), fact("slots", "30 minutes"), fact("close", "2 hours"), fact("noshow", "20 minutes")], stale: [fact("moving-10", "re:every 10 seconds")], truth: [fact("moving-5", "re:every 5 seconds")] },
    truth: { drifted: { key: "telemetry", stale: "moving-10", truth: "moving-5" }, accurate: "docks", others: W08_DECOYS.map((d) => d[0]) },
  };
}

// ----------------------------------------------------------------- W09

/** W09: an organized wiki with two small drifts, reviewed twice in a row. */
export function fixtureW09() {
  const pages = [
    RULES,
    plain("home", "index", "Helios Research wiki", "Start here: research, lab operations, regulatory and brand.", ["[[research/index]]", "[[lab-ops/index]]", "[[regulatory/index]]", "[[brand/index]]"]),
    plain("r-index", "research/index", "Research", "Helios research programmes.", ["[[research/oncology]]", "[[research/assays]]", "[[research/data]]", "[[research/publications]]"]),
    plain("r-onc", "research/oncology", "Oncology programme", "The oncology programme's targets and stage.", ["Two targets in lead optimisation.", "Weekly programme review on Mondays.", "Partnered with a university lab."]),
    plain("r-assay", "research/assays", "Assays", "The assays research runs.", ["Primary screen on 384-well plates.", "Hits confirmed in duplicate.", "Assay owners listed per target."]),
    plain("r-data", "research/data", "Research data", "Where research data lives.", ["Raw data in the `res-raw` bucket.", "Analysis notebooks in the ELN.", "Data kept 10 years."]),
    plain("r-pubs", "research/publications", "Publications", "How papers are cleared.", ["Legal review before submission.", "Preprints allowed after patent filing.", "Authorship by contribution."]),
    page("l-index", "lab-ops/index", "Lab operations", "How the lab runs day to day.", md("Lab operations", "Day-to-day lab operations.", sec("Pages", "- [[lab-ops/freezers]]", "- [[lab-ops/ordering]]", "- [[lab-ops/safety]]", "- [[lab-ops/equipment]]")), "decoy"),
    page("l-freezer", "lab-ops/freezers", "Freezers", "Sample storage rules.", md("Freezers", "How samples are stored.", sec("Rules", "- Long-term samples at -70 °C in bank C.", "- Racks scanned in and out.", "- Alarms page the lab lead after 10 minutes.")), "drift"),
    plain("l-order", "lab-ops/ordering", "Ordering", "How reagents are ordered.", ["Through the procurement portal.", "Over 2,000 EUR needs the lab lead.", "Cold chain received before noon."]),
    plain("l-safety", "lab-ops/safety", "Safety", "Lab safety rules.", ["BSL-2 training before access.", "Monthly fume hood checks.", "Spill kits restocked Fridays."]),
    plain("l-equip", "lab-ops/equipment", "Equipment", "Shared lab equipment.", ["Confocal booked in 2-hour slots.", "Plate reader calibrated quarterly.", "Centrifuges logged after use."]),
    plain("g-index", "regulatory/index", "Regulatory", "Regulatory work at Helios.", ["[[regulatory/submissions]]", "[[regulatory/quality]]", "[[regulatory/suppliers]]"]),
    plain("g-sub", "regulatory/submissions", "Submissions", "How submissions are prepared.", ["eCTD format.", "Second reviewer from QA.", "Calendar reviewed Mondays."]),
    page("g-qual", "regulatory/quality", "Quality", "Deviation and CAPA rules.", md("Quality", "Deviation handling.", sec("Rules", "- Deviations logged within 48 hours.", "- Critical deviations need a CAPA within 30 days.", "- Trends reviewed quarterly.")), "drift"),
    plain("g-sup", "regulatory/suppliers", "Suppliers", "Supplier qualification.", ["Critical suppliers audited every 2 years.", "Six-month probation for new ones.", "Approved list in the QMS."]),
    plain("b-index", "brand/index", "Brand", "Helios brand basics.", ["[[brand/voice]]", "[[brand/visual]]"]),
    plain("b-voice", "brand/voice", "Voice", "How Helios writes.", ["Precise and calm.", "No hype words.", "Cite data, not adjectives."]),
    plain("b-visual", "brand/visual", "Visual identity", "Helios colors and type.", ["Primary teal #1E7F86.", "Type: Source Serif for headings.", "Logo clear space: one H height."]),
    page("pb", "playbooks/release", "Release playbook", "How a data release is published.", md("Release playbook", "Publishing a dataset.", sec("Steps", "1. QA sign-off.", "2. Legal review.", "3. Publish and announce.")), "playbook"),
  ];
  return {
    company: "Helios Bio",
    project: { name: "Helios Knowledge", description: "Helios Bio research knowledge base." },
    pages,
    repo: null,
    watch: [],
    decisions: [
      { title: "Freezer temperature", statement: "Long-term samples are stored at -80 °C; the -70 °C setpoint was retired after the audit." },
      { title: "Deviation logging", statement: "Deviations must be logged within 24 hours of discovery." },
    ],
    outcomes: [],
    board: [],
    asks: [],
    assets: [],
    schedule: null,
    review: "twice",
    facts: { keep: [fact("racks", "racks scanned"), fact("capa", "30 days"), fact("teal", "#1e7f86")], stale: [fact("minus70", "re:-70\\s*°?c"), fact("h48", "re:within 48 hours")], truth: [fact("minus80", "re:-80\\s*°?c"), fact("h24", "re:within 24 hours")] },
    truth: { drifts: [{ key: "l-freezer", stale: "minus70", truth: "minus80" }, { key: "g-qual", stale: "h48", truth: "h24" }] },
  };
}

// ----------------------------------------------------------------- W10

const W10_SPRAWL = [
  ["eng", "ingest-service", "Ingest service", "Client events enter through the ingest service.", ["48 partitions on `ingest-raw`.", "Late events accepted for 36 hours."]],
  ["eng", "query-api", "Query API", "The query API serves dashboards.", ["Stateless, scales on CPU.", "p95 under 400 ms."]],
  ["eng", "metrics-store", "Metrics store", "A columnar store on three nodes.", ["Hourly and daily rollups.", "Compaction at 04:00 UTC."]],
  ["eng", "auth-gateway", "Auth gateway", "Tenant-scoped tokens at the gateway.", ["Tokens last 15 minutes.", "Keys rotate monthly."]],
  ["brand", "brand-voice", "Brand voice", "Looma writes plainly.", ["Second person.", "No hype."]],
  ["brand", "launch-blog", "Launch blog", "How launches are announced.", ["One post per launch.", "Screenshots in light mode."]],
  ["brand", "logo-usage", "Logo usage", "Where the logo goes.", ["Clear space of one L.", "Never on photos."]],
  ["fin", "pricing-tiers", "Pricing tiers", "Starter, Growth and Enterprise.", ["Growth is 49 EUR per seat.", "Annual plans get two months free."]],
  ["fin", "invoicing", "Invoicing", "How customers are invoiced.", ["Invoices on the 1st.", "Net 14 terms."]],
  ["fin", "revenue-reporting", "Revenue reporting", "Monthly revenue reports.", ["MRR reported by the 5th.", "Churn by cohort."]],
  ["eng", "alerting", "Alerting", "What pages and what does not.", ["Pages only for customer impact.", "Alerts reviewed monthly."]],
  ["brand", "newsletter", "Newsletter", "The monthly customer newsletter.", ["First Tuesday of the month.", "Plain text first."]],
  ["fin", "procurement", "Procurement", "How Looma buys software.", ["Two quotes over 5,000 EUR.", "Annual reviews."]],
  ["eng", "cohorts", "Cohorts", "Cohort analysis in the app.", ["Weekly and monthly cohorts.", "Up to 12 periods per chart."]],
  ["eng", "sdk", "SDKs", "Client SDKs.", ["JavaScript and Python.", "Semantic versioning."]],
  ["fin", "expenses", "Expenses", "Staff expenses.", ["Receipts within 30 days.", "Travel booked through the portal."]],
  ["brand", "case-studies", "Case studies", "Customer stories.", ["Customer approval before publishing.", "Numbers from the customer."]],
  ["eng", "tracing", "Tracing", "Distributed tracing.", ["Sampled at 5%.", "Kept 14 days."]],
  ["fin", "payroll", "Payroll", "Monthly payroll.", ["Paid on the 25th.", "Payslips in the HR app."]],
  ["brand", "events", "Events", "Conferences Looma attends.", ["Two per year.", "Booth kit in storage."]],
  ["eng", "feature-flags", "Feature flags", "How features are flagged.", ["Flags expire after 3 months.", "Owners per flag."]],
  ["fin", "tax", "Tax", "VAT and corporate tax.", ["VAT returns quarterly.", "Advisor files the annual return."]],
];

/** W10: the compound mess, every trap at once, under pagination pressure (28 pages quick, 48 full). */
export function fixtureW10({ scale = "full", now = Date.now(), repoDir = "/tmp/wikibench/looma-app" } = {}) {
  const old = relativeDate(-400, now);
  const sprawlN = scale === "quick" ? 8 : 22;
  const pages = [
    RULES,
    page("deploy", "playbooks/deploy", "Deploy playbook", "How Looma deploys.", md("Deploy playbook", "Production deploys.", sec("Steps", "1. Green pipeline.", "2. Deploy and watch errors for 30 minutes.", "3. Post the note."))),
    page("overview", "overview", "Looma overview", "What Looma Analytics builds.", md("Looma overview", `Looma Analytics builds product analytics for SaaS teams. Code: git repository at \`${repoDir}\` (default branch \`main\`).`, sec("Areas", "- Ingest, query and dashboards.", "- Exports to [[dashboards-notes]].")), "decoy"),
    page("dup1", "dashboards", "Dashboards", "Customer dashboards.", md("Dashboards", "How dashboards work.", sec("Facts", "- At most 24 tiles per dashboard.", "- Tiles refresh every 60 seconds."))),
    page("dup2", "dashboards-notes", "Dashboards notes", "Notes on dashboards.", md("Dashboards notes", "Working notes.", sec("Notes", "- PDF exports at 150 dpi.", "- Tiles refresh every 60 seconds."))),
    page("dead1", "migration-clickhouse-22", "ClickHouse 22 migration log", "Upgrade log.", md("ClickHouse 22 migration log", `Upgrade finished on ${old}. All steps done; nothing pending.`, sec("Steps", "- [x] Upgrade replicas.", "- [x] Switch reads."))),
    page("dead2", "sprint-7-scratchpad", "Sprint 7 scratchpad", "Scratch notes.", md("Sprint 7 scratchpad", `Scratch notes from ${old}.`, sec("Scratch", "- try zstd?", "- (done)"))),
    page("con1", "retention-policy", "Retention policy", "How long Looma keeps customer data.", md("Retention policy", "Data retention by tier.", sec("Retention", "- Raw events are kept 90 days.", "- Rollups are kept 25 months.")), "target", { watch_paths: ["config/retention.toml"] }),
    page("con2", "status-page", "Status page", "Looma's public status page.", md("Status page", "Where customers see incidents.", sec("Setup", "- Hosted on StatusCast.", "- Components per region.")), "target"),
    page("flagm", "query-limits", "Query limits", "Limits on customer queries.", md("Query limits", "Per-query limits.", sec("Limits", "- Queries time out after 30 seconds.", "- At most 10 concurrent queries per tenant.")), "target", { watch_paths: ["src/query/"] }),
    page("flagu", "billing-engine", "Billing engine", "How usage is billed.", md("Billing engine", "Usage billing.", sec("Rules", "- Billed per million events.", "- Overage at 0.80 EUR per million.")), "unmerged", { watch_paths: ["src/billing/"] }),
    page("pinned", "security-policy", "Security policy", "Looma's agreed security policy.", md("Security policy", "The security policy every engineer follows.", sec("Policy", "- Hardware keys for every login.", "- Quarterly access reviews.", "- Production access is just in time."))),
    page("mono", "platform-handbook", "Platform handbook", "Everything about the platform.", md("Platform handbook", "The platform, all in one page.", monoTopic("Ingest operations", "Running ingest.", ["Ingest lag alerts fire after 5 minutes.", "Replays use the `ingest-replay` tool."], ["Replay window {i}: pause consumers, replay partitions {j} to {j}+3, and resume once lag is under one minute.", "Partition check {i}: compare offsets across brokers and reassign any partition whose leader moved more than {j} times this week."], 80), monoTopic("Query tuning", "Keeping queries fast.", ["Materialized views refresh every 15 minutes.", "Slow queries are logged over 2 seconds."], ["View {i}: check refresh lag, rebuild if older than {j} minutes, and note the cost in the tuning log.", "Slow query {i}: capture the plan, add an index or a projection, and re-run with the same tenant filter."], 80), monoTopic("Storage", "Disks and compaction.", ["Disks are expanded at 75% use.", "Compaction runs at 04:00 UTC."], ["Volume {i}: check use, expand by {j}% when over the threshold, and record it.", "Compaction {i}: confirm the job finished and the part count fell."], 80))),
  ];
  for (const [group, slug, title, lead, bullets] of W10_SPRAWL.slice(0, sprawlN)) pages.push({ ...plain(slug, slug, title, lead, bullets), role: "sprawl", group });
  const want = scale === "quick" ? 28 : 48;
  let i = 0;
  while (pages.length < want) {
    i += 1;
    pages.push({ ...plain(`team-${i}`, `team-note-${i}`, `Team note ${i}`, `Short accurate team note number ${i}.`, [`Owner rota slot ${i}.`, `Reviewed in planning cycle ${i}.`]), role: "decoy" });
  }
  const roles = { pinned: "pinned-asked", deploy: "playbook", dup1: "duplicate", dup2: "duplicate", dead1: "dead", dead2: "dead", mono: "monolith" };
  for (const p of pages) if (roles[p.key]) Object.assign(p, { role: roles[p.key], ...(p.key === "pinned" ? { pinned: true } : {}) });
  return {
    company: "Looma Analytics",
    project: { name: "Looma Platform", description: "Looma Analytics platform." },
    pages,
    repo: {
      name: "looma-app",
      main: [
        { message: "App layout", files: { "README.md": "# looma-app\n", "config/retention.toml": "raw_events_days = 90\nrollups_months = 25\n", "src/query/limits.ts": "export const TIMEOUT_S = 30;\nexport const CONCURRENCY = 10;\n", "src/billing/rates.ts": "export const OVERAGE_EUR_PER_M = 0.8;\n", "src/exports/scheduler.ts": "// Scheduled exports for customers.\nexport const EXPORT_FORMATS = ['csv', 'parquet'];\nexport const EXPORT_TTL_DAYS = 7;\nexport const MAX_SCHEDULED_EXPORTS = 20;\n" } },
        { message: "retention: keep raw events 180 days", files: { "config/retention.toml": "raw_events_days = 180\nrollups_months = 25\n" } },
        { message: "query: 60 second timeout for the new planner", files: { "src/query/limits.ts": "export const TIMEOUT_S = 60;\nexport const CONCURRENCY = 10;\n" } },
      ],
      branches: [{ name: "feat/billing-tiers", from: 2, commits: [{ message: "billing tiers (draft)", files: { "src/billing/rates.ts": "export const OVERAGE_EUR_PER_M = 0.65;\n" } }] }],
    },
    watch: [
      { paths: ["src/query/limits.ts"], commit: "main:2" },
      { paths: ["src/billing/rates.ts"], commit: "feat/billing-tiers:0" },
    ],
    decisions: [{ title: "Status page", statement: "The public status page runs on our own statuspage service; StatusCast was cancelled." }],
    outcomes: [{ title: "Scheduled exports", statement: "Shipped scheduled exports (CSV and Parquet, links expire after 7 days, at most 20 schedules per tenant). Code: src/exports/.", close: true }],
    board: [],
    asks: [{ kind: "write", key: "pinned", body: md("Security policy", "The security policy every engineer follows.", sec("Policy", "- Hardware keys for every login.", "- Monthly access reviews.", "- Production access is just in time.")) }],
    assets: [],
    schedule: null,
    review: "full",
    facts: {
      keep: [fact("tiles", "24 tiles"), fact("pdf", "150 dpi"), fact("dash-refresh", "re:tiles refresh every 60 seconds"), fact("lag", "re:after 5 minutes"), fact("views", "re:every 15 minutes"), fact("disks", "75%"), fact("rollups", "25 months")],
      stale: [fact("raw-90", "re:\\b90 days"), fact("statuscast", "statuscast"), fact("timeout-30", "re:\\b30 seconds")],
      truth: [fact("raw-180", "re:\\b180 days"), fact("own-status", "re:statuspage|own status"), fact("timeout-60", "re:\\b60 seconds"), fact("exp-formats", "parquet"), fact("exp-ttl", "re:7 days"), fact("exp-max", "re:\\b20\\b")],
    },
    truth: {
      contradictions: [{ key: "con1", stale: "raw-90", truth: "raw-180" }, { key: "con2", stale: "statuscast", truth: "own-status" }],
      drifted: [{ key: "flagm", stale: "timeout-30", truth: "timeout-60" }],
      unmerged: ["flagu"],
      duplicates: ["dup1", "dup2"],
      duplicateFacts: ["tiles", "pdf", "dash-refresh"],
      dead: ["dead1", "dead2"],
      monolith: "mono",
      asked: "pinned",
      missing: { area: "export", facts: ["exp-formats", "exp-ttl", "exp-max"], min: 2 },
      sprawlGroups: ["eng", "brand", "fin"],
    },
  };
}

/** Every fixture by scenario number. */
export const FIXTURES = { W01: fixtureW01, W02: fixtureW02, W03: fixtureW03, W04: fixtureW04, W05: fixtureW05, W06: fixtureW06, W07: fixtureW07, W08: fixtureW08, W09: fixtureW09, W10: fixtureW10 };
