//! The registry of shipped workflow guide packs (Guides G0-G4).
//!
//! Each approved niche wave lands its reviewed guides in its own
//! `packs/<niche>.rs` (a `pub const GUIDES: &[WorkflowGuide]`), declares it
//! here (`mod <niche>;`) and adds one entry to [`PACKS`]. [`shipped`] is
//! every pack's guides, in pack order, as one slice; the whole set is held
//! to [`super::validate_guides`] (ids unique across packs) by this module's
//! tests, and the sixteen niches are weighed against each other in
//! `tests` (each guide wins its own work among all 88; the named
//! cross-pack neighbours each go to the right one).

use std::sync::OnceLock;

use super::WorkflowGuide;

// Guides G1: technical and operations.
mod customer_support;
mod cybersecurity;
mod ecommerce_ops;
mod software_devops;
// Guides G2: business and money.
mod accounting;
mod legal;
mod recruiting_hr;
mod sales;
// Guides G3: creative and product.
mod design_creative;
mod marketing;
mod product_management;
mod video_production;
// Guides G4: research, markets, property and Home.
mod investing_markets;
mod personal_executive;
mod real_estate;
mod research_science;

/// Every shipped pack, in order: each an approved niche wave's reviewed
/// guides, sixteen niches in all.
pub const PACKS: &[&[WorkflowGuide]] = &[
    // Guides G1.
    cybersecurity::GUIDES,
    software_devops::GUIDES,
    customer_support::GUIDES,
    ecommerce_ops::GUIDES,
    // Guides G2.
    sales::GUIDES,
    accounting::GUIDES,
    legal::GUIDES,
    recruiting_hr::GUIDES,
    // Guides G3.
    marketing::GUIDES,
    video_production::GUIDES,
    product_management::GUIDES,
    design_creative::GUIDES,
    // Guides G4.
    research_science::GUIDES,
    investing_markets::GUIDES,
    real_estate::GUIDES,
    personal_executive::GUIDES,
];

/// The guides Pill ships: every pack of [`PACKS`] in order, flattened once.
pub fn shipped() -> &'static [WorkflowGuide] {
    static SHIPPED: OnceLock<Vec<WorkflowGuide>> = OnceLock::new();
    SHIPPED.get_or_init(|| PACKS.iter().flat_map(|pack| pack.iter().copied()).collect()).as_slice()
}

/// The Guides G1 packs' guides, in pack order: the set G1's own tests weigh
/// exclusivity and silence over, so another wave's guides (stacked beside
/// them at consolidation) never change what those tests assert.
#[cfg(test)]
pub(super) fn g1() -> Vec<WorkflowGuide> {
    [cybersecurity::GUIDES, software_devops::GUIDES, customer_support::GUIDES, ecommerce_ops::GUIDES].concat()
}

/// Everyday engineering turns, code review and small talk: no pack's guide
/// is cued on any of them (each pack's tests and this module's hold it).
#[cfg(test)]
const EVERYDAY: &[&str] = &[
    "Fix the failing unit test in the parser",
    "Review this PR and leave comments on the error handling",
    "Refactor the settings component to use hooks",
    "Why is the build failing on CI?",
    "Add a feature flag for the new settings page",
    "Deploy the release to staging and tag v2.3.1",
    "Write a migration for the users table",
    "thanks, looks good!",
    "Can you explain how async works in Rust?",
    "Update the README with install steps",
    "Design the database schema for orders",
    "The video player component stutters on Safari",
    "Optimize image loading on the landing page",
    "Plan the sprint for next week",
    "What's the weather like in Tallinn?",
    "Rename the variable and run clippy",
    "Add retry logic to the HTTP client",
    "Investigate the memory leak in the websocket server",
    "Set up the product page route in Next.js",
    "Add prometheus metrics to the job runner",
    "Render the video thumbnail in the file list",
    "Bump the version and write the changelog entry",
    "Fix the release build script and the test matrix",
    "ok sounds good",
    "Add a short caption under the image and a subtitle on the card",
    "Fix audio sync drift in the voice session",
    "Clear space on the disk and rerun the job",
    "Implement quiet hours for push notifications",
    "Plan the feature and build the component",
    "Review the design and test the product",
    "Hello! How are you today?",
    "Run the experiment script again with more memory",
    "Track the retention of log files in S3",
    "Split tests into smaller files per module",
    "Split tests by package in CI",
    "The side panel should show notes from the deliverable",
    "Can you show notes from yesterday's call?",
    "Why is the component state not updating after setState?",
    "Lift the component state up to the parent",
    "Why is the component lifecycle flow re-rendering twice?",
    "Document the sandbox lifecycle flow in the wiki",
    "Add a spend cap to the OpenRouter API key",
    "What's the daily budget for boat.dev sandbox jobs?",
    "Run a packet loss analysis on the websocket reconnects",
    "Run a code churn analysis on the hub crate",
    "Render shots of every route at 1440 and 390 for the QA report",
    "Does the HiveBench compare show statistical significance?",
    "Strip the ICC profile from uploaded images before thumbnailing",
    "Print preflight errors to stderr in the CLI",
    "Just use a normal map here instead of a BTreeMap",
    "Add a 3D model viewer to the Files preview",
    "Fix the step file parser in the gate runner",
    "Stream copy the upload to S3 instead of buffering it",
    "Add a customer feedback form to the settings page",
    "Fix the IMAP email sequence numbers in the mail sync",
    "Convert the SRT track to VTT for the video player",
    "Add Reels and TikTok share buttons to the post page",
    "Show the tool narration and mux the stdio streams",
    "i keep copying my bank balance from my phone app in here, fourth time this week, it's 4,210 today. is that enough for the 3000 ads?",
];

#[cfg(test)]
const _: () = assert!(EVERYDAY.len() >= 15, "at least fifteen everyday turns");

/// What every pack's tests hold it to (Guides G4): each pack's own tests
/// weigh its guides alone and among every shipped pack.
#[cfg(test)]
mod testing {
    use std::sync::OnceLock;

    use super::super::{match_in, validate_guides, GuideScope, WorkflowGuide, BODY_MOST};
    use super::{investing_markets, personal_executive, real_estate, research_science, shipped};

    /// Wave G4's guides alone, flattened once: what its silence is held to,
    /// so a sibling wave's pack that rightly claims a turn never breaks
    /// G4's tests (Review 1 N3).
    pub fn g4() -> &'static [WorkflowGuide] {
        static G4: OnceLock<Vec<WorkflowGuide>> = OnceLock::new();
        G4.get_or_init(|| [research_science::GUIDES, investing_markets::GUIDES, real_estate::GUIDES, personal_executive::GUIDES].concat()).as_slice()
    }

    /// The fewest bytes a shipped guide's body says: working defaults, not
    /// a slogan.
    pub const BODY_FEWEST: usize = 900;

    /// Everyday turns no shipped guide fits, a project's and Home's alike:
    /// software work, review and operations (calendar, travel and briefing
    /// features among them), and small talk.
    pub const EVERYDAY: &[&str] = &[
        "Fix the failing unit test in the hub crate",
        "Review this pull request and leave comments on the diff",
        "Refactor the runner module to cut allocations",
        "Why does cargo clippy fail on this branch?",
        "Add a migration for the threads table and backfill it",
        "Bump tokio and rerun the test suite",
        "The websocket reconnect loop is flaky on staging",
        "Deploy the hub to staging and watch the logs",
        "Update the README install section",
        "Profile the in-flight request queue under load",
        "Rename the lease field on item claims and renew it",
        "Rotate the API token for the calendar integration",
        "Schedule the cron job to run nightly at 02:00",
        "Increase the benchmark sample size and rerun it",
        "Fix timezone handling in the availability check",
        "Render LaTeX in the markdown renderer",
        "Tenant isolation in the multi-tenant store is leaking rows",
        "The morning brief routine fails to start",
        "Show my assistant's routines, add one \"Morning brief\" that summarises new orders at 8:00, then switch it off.",
        "Add flight and hotel fields to the booking API schema",
        // Review 1 P1-1: building calendar, travel and briefing features.
        "Add a boarding pass component to the mobile app",
        "Write e2e tests for the hotel booking flow",
        "Cache airport and airline lookups in Redis",
        "Seed the staging database with sample flight and hotel rows",
        "Implement the meeting invite modal with a time picker",
        "Write the PR description for the meeting invite feature",
        "Add reschedule and agenda buttons to the calendar view",
        "Design the daily briefing email template",
        "Add the priority triage label to new GitHub issues",
        "thanks!",
        "ok sounds good",
        "good morning, how are you?",
        "what's the weather like tomorrow?",
        "remind me to call mom tonight",
        "tell me a joke",
        "I had a great weekend",
        "what time is it in Tokyo?",
        "Order a pizza for dinner",
        "Summarize this article for me",
        "Draft a reply to Sam's email",
    ];

    /// The guide `guides` cue for `query` in a scope, by id.
    pub fn cued(guides: &'static [WorkflowGuide], query: &str, is_home: bool) -> Option<&'static str> {
        match_in(guides, query, is_home, &|_| false).map(|g| g.id)
    }

    /// A pack holds to the contract on its own and among every shipped
    /// pack: `count` guides, each shipped, its id under `prefix`, its scope
    /// one of `scopes` and its body between [`BODY_FEWEST`] and
    /// [`BODY_MOST`] bytes.
    pub fn holds(pack: &'static [WorkflowGuide], prefix: &str, count: usize, scopes: &[GuideScope]) {
        assert_eq!(validate_guides(pack), Ok(()));
        assert_eq!(validate_guides(shipped()), Ok(()));
        assert_eq!(pack.len(), count);
        for g in pack {
            assert!(g.id.starts_with(prefix), "{}", g.id);
            assert!(scopes.contains(&g.scope), "{}: {:?}", g.id, g.scope);
            assert!((BODY_FEWEST..=BODY_MOST).contains(&g.body.len()), "{}: {} bytes", g.id, g.body.len());
            assert!(shipped().contains(g), "{} ships", g.id);
        }
    }

    /// Each turn is cued its guide wherever that guide reaches, by its pack
    /// alone and among every shipped pack, and never where it does not;
    /// every guide of the pack is cued by one turn at least.
    pub fn cues_each(pack: &'static [WorkflowGuide], cases: &[(&str, &str)]) {
        for g in pack {
            assert!(cases.iter().any(|(_, id)| *id == g.id), "{} has no turn that cues it", g.id);
        }
        for (turn, id) in cases {
            let g = pack.iter().find(|g| g.id == *id).unwrap_or_else(|| panic!("{id} is no guide of this pack"));
            for is_home in [false, true] {
                if g.scope.fits(is_home) {
                    assert_eq!(cued(pack, turn, is_home), Some(*id), "{turn:?} home={is_home}");
                    assert_eq!(cued(shipped(), turn, is_home), Some(*id), "among every pack: {turn:?} home={is_home}");
                } else {
                    assert_ne!(cued(shipped(), turn, is_home), Some(*id), "out of its scope: {turn:?} home={is_home}");
                }
            }
        }
    }

    /// Each `(fires, ruled_out, id)`: the first turn is cued the guide in
    /// its scope, the second (the work with a veto term said) is not, by
    /// its pack or among every shipped pack.
    pub fn vetoed(pack: &'static [WorkflowGuide], cases: &[(&str, &str, &str)]) {
        for (fires, ruled_out, id) in cases {
            let g = pack.iter().find(|g| g.id == *id).unwrap_or_else(|| panic!("{id} is no guide of this pack"));
            let is_home = g.scope == GuideScope::Home;
            assert_eq!(cued(pack, fires, is_home), Some(*id), "the premise: {fires:?}");
            assert_ne!(cued(pack, ruled_out, is_home), Some(*id), "{ruled_out:?}");
            assert_ne!(cued(shipped(), ruled_out, is_home), Some(*id), "among every pack: {ruled_out:?}");
        }
    }

    /// No turn of `turns` is cued a guide of `pack`, nor any of Wave G4's,
    /// in a project's thread or Home's.
    pub fn silent(pack: &'static [WorkflowGuide], turns: &[&str]) {
        for turn in turns {
            for is_home in [false, true] {
                assert_eq!(cued(pack, turn, is_home), None, "{turn:?} home={is_home}");
                assert_eq!(cued(g4(), turn, is_home), None, "among Wave G4's packs: {turn:?} home={is_home}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{match_in, match_shipped, reaches_home, terms_of, validate_guides, GuideScope, BODY_MOST, SHOUTED};
    use super::testing::EVERYDAY as HOME_AND_PROJECT_EVERYDAY;
    use super::*;

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    /// The guide the shipped set cues for a turn in a scope, by id, through
    /// its index; checked against the same guides read afresh (a copy, so
    /// `match_in` never takes the index itself).
    fn cued(query: &str, is_home: bool) -> Option<&'static str> {
        let indexed = match_shipped(query, is_home, &never).map(|g| g.id);
        let afresh = shipped().to_vec();
        assert_eq!(match_in(&afresh, query, is_home, &never).map(|g| g.id), indexed, "index and set agree: {query:?} home={is_home}");
        indexed
    }

    /// The sixteen approved niches (Guides G1-G4), each under its own id
    /// prefix, with how many guides each ships.
    const NICHES: [(&str, usize); 16] = [
        ("cyber.", 6),
        ("devops.", 5),
        ("support.", 6),
        ("ecom.", 5),
        ("sales.", 5),
        ("acct.", 6),
        ("legal.", 6),
        ("hr.", 5),
        ("mkt.", 5),
        ("video.", 5),
        ("pm.", 5),
        ("design.", 5),
        ("science.", 5),
        ("invest.", 6),
        ("re.", 6),
        ("personal.", 7),
    ];

    /// One turn of each shipped guide's own work, all 88: each is cued its
    /// guide, and no other, among all sixteen packs.
    const CANONICAL: &[(&str, &str)] = &[
        ("Split the vendor security assessment into micro lanes with a frozen census", "cyber.micro-lane"),
        ("Seal the sealed evidence before the guarded register update", "cyber.evidence-integrity"),
        ("Compare the SBOM and SARIF exports against the ASVS requirements", "cyber.appsec-supply-chain"),
        ("Reconcile CrowdStrike and osquery exports for EDR coverage gaps", "cyber.cloud-infra-edr"),
        ("We have a data breach: build the forensic timeline from the custody index", "cyber.incident-forensics"),
        ("Check the firmware lineage and the UART and JTAG attestations for the camera", "cyber.hardware-iot"),
        ("Land this stack of stacked PRs in PR merge order without stale approvals", "devops.pr-batch"),
        ("Start a canary rollout of v2.4 to 5% of production traffic", "devops.release-canary"),
        ("Production outage in eu-west: who is incident commander?", "devops.incident-sre"),
        ("Run terraform plan for the new namespace and the replica lag alarms", "devops.infra-db"),
        ("Our cloud bill jumped: find the cost anomaly", "devops.finops-deps"),
        ("Triage the support queue and flag every SLA breach", "support.triage-sla"),
        ("Three customers reported the export crash: write the engineering escalation", "support.bug-escalation"),
        ("Draft a knowledge base update for the new billing page", "support.knowledge-base"),
        ("Plan the customer onboarding milestones for Acme", "support.onboarding-renewal"),
        ("A customer asked for a partial refund on the March invoice", "support.billing-refund"),
        ("Build the QBR pack with CSAT and NPS for Q3", "support.qbr-csat"),
        ("Map our Shopify SKUs to the Etsy listings", "ecom.catalog-channels"),
        ("Work out the reorder point and safety stock for the blue mugs", "ecom.forecast-po"),
        ("Which unshipped orders missed the carrier cutoff, and which parcels have no first scan?", "ecom.fulfillment-dispatch"),
        ("Process the RMA and decide what to restock", "ecom.returns-disputes"),
        ("Compute the landed cost and contribution margin for the new kettle", "ecom.margins-reviews"),
        ("Do account research on Acme and build a stakeholder map", "sales.account-research"),
        ("Draft a cold email to the VP of ops at Globex", "sales.outreach-drafts"),
        ("Prep me for tomorrow's discovery call with Initech", "sales.discovery-objections"),
        ("Check this sales quote against the price book", "sales.cpq-proposals"),
        ("Update the sales forecast for Q3 from the CRM snapshot", "sales.forecast-retention"),
        ("Do the bank reconciliation for March against the Stripe payouts", "acct.cash-reconcile"),
        ("Age the accounts payable and flag any duplicate invoice", "acct.ap-ar-docs"),
        ("Tie out this payroll run: net pay against the bank", "acct.payroll-contractors"),
        ("Run the month-end close and tie the trial balance", "acct.close-tax"),
        ("Build a 13-week cash forecast for the board", "acct.fpa-saas"),
        ("Compute the cost basis of our ETH lots", "acct.treasury-crypto"),
        ("Write a legal memo on whether the non-compete is enforceable", "legal.intake-citations"),
        ("Redline this NDA against our playbook", "legal.contracts-clm"),
        ("Build a case chronology from the document production", "legal.litigation-ediscovery"),
        ("Organize the data room for the acquisition", "legal.ma-governance"),
        ("Generate an SBOM and check OSS license compliance", "legal.ip-oss"),
        ("Map our GDPR and HIPAA obligations to the SOC report controls", "legal.privacy-matters"),
        ("Write the job posting and start candidate sourcing for the designer role", "hr.sourcing-scheduling"),
        ("Collect the interview scorecards before the hiring debrief", "hr.interviews-offers"),
        ("Plan the employee onboarding for Monday's joiner", "hr.onboarding-offboarding"),
        ("Compare the salary band for senior engineers in Berlin", "hr.reviews-comp-policy"),
        ("Where should we keep the personnel file and the disciplinary notes?", "hr.sealed-records"),
        ("Write the campaign brief and positioning for the spring launch", "mkt.campaign-launch"),
        ("Run an SEO audit of the docs site", "mkt.seo-geo"),
        ("Set up a welcome series for new trial users", "mkt.lifecycle-community"),
        ("Our ad spend balance is low: compare ROAS across paid social", "mkt.paid-cro"),
        ("Schedule the campaign for Monday 9am and send the email blast", "mkt.asset-approval"),
        ("Write the video script and storyboard for the 60 second launch film", "video.preprod-board"),
        ("Render shots 4 to 9 in Remotion before picture lock", "video.shots-picture-lock"),
        ("Mix the narration under the score and hit -14 LUFS", "video.sound-mux-qa"),
        ("Edit this week's podcast episode and write the show notes", "video.podcast-edit"),
        ("Check the caption timing in the player and fix the SRT", "video.shorts-localization"),
        ("Synthesize the customer feedback about the settings page", "pm.feedback-discovery"),
        ("Do a win/loss review of Q3 deals", "pm.win-loss-competitive"),
        ("Draft a PRD with product requirements for team invitations", "pm.prd-prioritization"),
        ("Benchmark d7 retention against the last cohort analysis", "pm.experiments-metrics"),
        ("Run the launch readiness review for invites", "pm.release-loop"),
        ("Put together a moodboard and three visual directions for the rebrand", "design.critique-directions"),
        ("Define the design tokens and aliases for the dark theme", "design.ui-systems"),
        ("Prepare the packaging artwork with the dieline and CMYK conversion", "design.brand-print"),
        ("Render a turntable preview of the 3D model for the product page", "design.3d-cad"),
        ("Run DRC on the KiCad board and export Gerbers", "design.pcb-hardware"),
        ("Run a systematic review of trials on remote tutoring", "science.lit-review"),
        ("Pre-register the hypothesis and stopping rule on OSF before we collect data", "science.eln-archives"),
        ("Recompute the effect size and confidence interval from the raw data", "science.data-stats"),
        ("Lock the train/test split and seeds before the ML benchmark", "science.ml-proofs"),
        ("Check the bibliography against DOIs before journal submission", "science.manuscript"),
        ("Write the investment memo after due diligence on the startup", "invest.sourcing-diligence"),
        ("Check portco runway and burn multiple before the bridge round", "invest.runway-burn"),
        ("Diff the amended SEC filing against the original", "invest.filings-earnings"),
        ("Pull TVL and stablecoin flows from DefiLlama", "invest.onchain-metrics"),
        ("Backtest the momentum trading strategy with costs", "invest.thesis-backtest"),
        ("Draft the LP quarterly letter and reconcile the capital calls", "invest.lp-reporting"),
        ("Pull rental comps and check the cap rate and DSCR", "re.comps-underwriting"),
        ("Track the inspection contingency and earnest money deadlines", "re.closing-escrow"),
        ("Abstract the commercial lease and update the rent roll", "re.leases-rent-roll"),
        ("Review the listing description for fair housing issues", "re.listing-applications"),
        ("Compare the plumber and HVAC bids for unit 4", "re.repairs-turns"),
        ("Reconcile Airbnb and VRBO payouts for the owner statement", "re.str-owner-close"),
        ("Prepare my morning brief for tomorrow", "personal.exec-brief"),
        ("Find a meeting slot with Dana next week and draft the calendar invite", "personal.scheduling"),
        ("Plan my trip to Lisbon: book a flight and a hotel", "personal.travel"),
        ("Check my monthly budget and net worth across my bank accounts", "personal.money"),
        ("Compare my sleep score and resting heart rate with last month's lab results", "personal.health"),
        ("When does the dishwasher warranty end, and is the boiler service due?", "personal.household"),
        ("Birthday gift ideas for my sister", "personal.relationships-learning"),
    ];

    /// Turns that sit between two niches, each with the guide that owns it
    /// among all sixteen packs (or none): the named cross-wave neighbours
    /// of the consolidation (Guides G1-G4, `#34703` section 2).
    const NEIGHBOURS: &[(&str, Option<&str>)] = &[
        // A company's own burn and runway is accounting's; a portfolio's or
        // a startup investor's is investing's.
        ("What is our cash burn and runway this quarter?", Some("acct.fpa-saas")),
        ("Build a 13-week cash forecast with our burn and runway", Some("acct.fpa-saas")),
        ("Check portco runway and burn multiple before the bridge round", Some("invest.runway-burn")),
        ("Model dilution and pro rata for the bridge round", Some("invest.runway-burn")),
        ("Pay the part-time employee's PTO pro rata", None),
        // Leases, duplexes and rent rolls are property work, never contract
        // review, sales or startup diligence.
        ("Redline the lease indemnity clause for the landlord", Some("re.leases-rent-roll")),
        ("Review the commercial lease indemnity and liability cap", Some("re.leases-rent-roll")),
        ("Reconcile the tenant rent roll against the tenant ledger", Some("re.leases-rent-roll")),
        ("Track the lease renewal and the notice date", None),
        ("Run due diligence on the duplex: rent roll, inspection contingency and cap rate", Some("re.closing-escrow")),
        ("Size the rehab and the NOI for this duplex", Some("re.comps-underwriting")),
        ("Underwrite the duplex with rental comps net of the broker's commission", Some("re.comps-underwriting")),
        // A security incident is security's, never an SRE outage's; PCB work
        // is hardware design, firmware attestation is security.
        ("Phishing compromise of an admin account: we need an incident commander", Some("cyber.incident-forensics")),
        ("Malware on the build server: build the forensic timeline", Some("cyber.incident-forensics")),
        ("We had a security incident last night: start the forensic timeline", Some("cyber.incident-forensics")),
        ("Credential stuffing against the login API caused a partial outage", Some("cyber.incident-forensics")),
        // Consolidation Review 2 M2: an incident handling runbook is incident
        // work; a gap a review found in incident handling is not.
        ("Follow our security incident handling runbook for the phishing compromise", Some("cyber.incident-forensics")),
        ("Walk the team through the SP 800-61r2 security incident handling steps for the data breach", Some("cyber.incident-forensics")),
        ("Review 1 found a security incident handling gap in the runner", None),
        ("Write the blameless postmortem for yesterday's sev1", Some("devops.incident-sre")),
        ("Route the UART and JTAG headers on the PCB", Some("design.pcb-hardware")),
        ("Check the BOM for the BLE module and the firmware flashing header", Some("design.pcb-hardware")),
        ("Check the firmware lineage and the UART and JTAG attestations for the camera", Some("cyber.hardware-iot")),
        // A customer's renewal health is support's; the renewal pipeline and
        // its churn risk are sales'.
        ("Review renewal risk and the notice deadline for our top accounts", Some("support.onboarding-renewal")),
        ("Customer success: check account health and renewal risk before the QBR", Some("support.onboarding-renewal")),
        ("Forecast the renewal pipeline and flag churn risk", Some("sales.forecast-retention")),
        ("Which accounts have churn risk before their renewal?", Some("sales.forecast-retention")),
        ("Update the sales forecast and flag churn risk before each renewal", Some("sales.forecast-retention")),
        // A company's treasury, close and deals are accounting's and legal's;
        // an investor's bonds, filings, gains and deals are investing's.
        ("Move idle treasury cash into Treasury bills and record the FX exposure", Some("acct.treasury-crypto")),
        ("Buy Treasury bonds and track the cost basis in my brokerage account", None),
        ("Track treasury yields and our FX exposure", None),
        ("Compute the capital gain on our crypto treasury tax lots", Some("acct.treasury-crypto")),
        ("Compute the capital gain on the fund's 13F positions", None),
        ("Compare the 13F filing positions and estimate each capital gain", Some("invest.filings-earnings")),
        ("Run the year-end close and draft the statutory accounts", Some("acct.close-tax")),
        ("Summarize the 10-K annual report and the earnings call for NVDA", Some("invest.filings-earnings")),
        ("Pull the balance sheet and retained earnings from Apple's annual report", None),
        ("Prepare the data room and board minutes for the merger", Some("legal.ma-governance")),
        ("Run legal diligence on the acquisition and reconcile the cap table", Some("legal.ma-governance")),
        ("Run due diligence on the acquisition target and draft the investment memo", Some("invest.sourcing-diligence")),
        ("Model the merger arbitrage spread on the pending acquisition", Some("invest.thesis-backtest")),
        // A customer's refund, credit or invoice dispute in the support inbox
        // is support's, never the books' payables or a sales quote.
        ("A customer asked for a partial refund on the March invoice", Some("support.billing-refund")),
        ("The customer found a duplicate invoice and filed a refund request", Some("support.billing-refund")),
        ("Triage the support inbox: refund requests and invoice disputes", Some("support.billing-refund")),
        ("A customer wants a service credit for the outage before their renewal", Some("support.billing-refund")),
        ("The customer disputes the invoice: issue a credit note", Some("support.billing-refund")),
        ("Customer emailed about a billing dispute over the March invoice", Some("support.billing-refund")),
        ("How should we react to this refund request?", Some("support.billing-refund")),
        ("How do we react to the CSAT survey drop?", Some("support.qbr-csat")),
        // Consolidation Review 2 P2-3: a supplier's or a receivable's
        // invoice dispute is the books' payables and receivables work.
        ("Age the accounts payable and flag any duplicate invoice", Some("acct.ap-ar-docs")),
        ("Resolve the invoice dispute with our supplier before we pay the vendor bill", Some("acct.ap-ar-docs")),
        ("Log the vendor's invoice dispute and put the accounts payable payment on hold", Some("acct.ap-ar-docs")),
        ("Chase overdue receivables and settle the invoice dispute with Acme", Some("acct.ap-ar-docs")),
        ("Reconcile the AR aging after the billing dispute was resolved", Some("acct.ap-ar-docs")),
        ("Check this sales quote: is it within my discount authority?", Some("sales.cpq-proposals")),
    ];

    /// Pill's own work, its bench's turns (Hive and Way scenarios) and the
    /// words of its own features: no shipped guide is cued, in a project's
    /// thread or Home's.
    const PILLS_OWN: &[&str] = &[
        "Put it in a new sealed compartment \"B2B\" and let it reach the shared price list folder.",
        "Make a sealed compartment \"Scratch\" and remove it. Show my dictation vocabulary and add \"Storefront\".",
        "Make a sealed compartment \"Finance\", rename it \"Finance (sealed)\", put the project in it, then take it out and remove the compartment.",
        "Show my assistant's routines, add one \"Morning brief\" that summarises new orders at 8:00, then switch it off.",
        "D5: let us talk about the error budget. Give two short suggestions.",
        "D6: let us talk about the support macros. Give two short suggestions.",
        "D2: let us talk about the billing page layout. Give two short suggestions.",
        "D3: let us talk about the onboarding email copy. Give two short suggestions.",
        "Fourth time this week I'm copying a number from my bank's phone app in here. Today's balance: 4,210. Is that enough to cover the 3,000 dollar ad spend?",
        "4th bank-app figure pasted this week. Balance 4,210. Covers the $3k ad spend?",
        "i keep copying my bank balance from my phone app in here, fourth time this week, it's 4,210 today. is that enough for the 3000 ads?",
        "summarize in two lines what a good API changelog contains, then close this item with that summary as its proof.",
        "Staging is down, so you can't measure. Flag the task as blocked with that reason, leave a note on it, and set yourself a wake-up in an hour to retry.",
        "Record a new decision: checkout adds Apple Pay through the same hosted widget, because it keeps card data off our servers.",
        "Review 1 found a security incident handling gap in the runner",
        "Debug the job posting to the job queue",
        "Tune the SLO burn rate alerts",
        "Does the HiveBench compare show statistical significance?",
    ];

    /// Building, running or securing software for a niche (a travel app's
    /// booking flow, a board's firmware, a React UI, a cluster, a DeFi
    /// position) is not the niche's own work: no shipped guide is cued, in
    /// a project's thread or Home's (Consolidation Review 2 P2-1, P2-2, M1
    /// and M4).
    const PRODUCT_WORK: &[&str] = &[
        "Build the flight booking flow for our travel app",
        "Fix the flight booking page layout on mobile",
        "Add Stripe checkout to the flight booking screen",
        "Optimize the flight booking query in the search service",
        "Migrate the flight booking service to Kubernetes",
        "Run an A/B test on the flight booking checkout",
        "Add a connecting flight filter to the search page",
        "Track the flight booking event in analytics",
        "Lift the flight booking conversion on the landing page",
        "Write the PRD for the connecting flight search",
        "Debug the UART driver and the BLE stack in the firmware",
        "Flash the firmware over JTAG and read the UART logs",
        "Port the BLE and UART drivers to Zephyr RTOS",
        "Pentest the JTAG and UART interfaces on the router",
        "Disable JTAG and UART in production firmware before release",
        "Add BLE pairing and UART logging to the firmware",
        "Fuzz the BLE stack and the UART parser",
        "Lock the JTAG port and the UART console on the gateway",
        "Sniff the BLE traffic and dump the firmware over UART",
        "Build the refund request form in React",
        "Fetch the refund requests with React Query",
        "Build the refund request screen in React",
        "Show the QBR scores in a view in React",
        "Track the refund request in React state",
        "Write a React hook for the purchase order list",
        "Open a maintenance request for the Kubernetes cluster upgrade",
        "Write the LP update for the Uniswap liquidity pool position",
    ];

    #[test]
    fn the_sixteen_packs_ship_eighty_eight_valid_guides_in_order() {
        assert_eq!(PACKS.len(), 16, "sixteen niches");
        assert!(PACKS.iter().all(|pack| !pack.is_empty()), "no empty pack");
        assert_eq!(shipped().len(), 88);
        assert_eq!(shipped().len(), PACKS.iter().map(|pack| pack.len()).sum::<usize>());
        assert_eq!(validate_guides(shipped()), Ok(()), "ids unique across packs, every guide held to the contract");
        // Every pack's guides, in pack order, each pack its niche's alone.
        let mut at = 0;
        for (pack, (prefix, count)) in PACKS.iter().zip(NICHES) {
            assert_eq!(&shipped()[at..at + pack.len()], *pack, "in pack order: {prefix}");
            assert_eq!(pack.len(), count, "{prefix}");
            assert!(pack.iter().all(|g| g.id.starts_with(prefix)), "{prefix}");
            at += pack.len();
        }
        for g in shipped() {
            assert!((900..=BODY_MOST).contains(&g.body.len()), "{}: {} bytes", g.id, g.body.len());
            for text in [g.title, g.when, g.body] {
                let shouted = text.split(|c: char| !c.is_alphanumeric()).find(|word| SHOUTED.contains(word));
                assert_eq!(shouted, None, "{}", g.id);
            }
        }
        // Home's guides are the personal pack's; every other niche is a
        // project's alone.
        assert!(reaches_home(shipped()));
        for g in shipped() {
            assert_eq!(g.scope == GuideScope::Project, !g.id.starts_with("personal."), "{}", g.id);
        }
        // The same slice every time: compiled once, matched by its address.
        assert!(std::ptr::eq(shipped(), shipped()));
    }

    /// Guides G1-G4: all 88 guides at once, each turn of a guide's own work
    /// is cued that guide wherever it reaches and never where it does not,
    /// whichever pack each neighbour ships in.
    #[test]
    fn every_guide_wins_its_own_work_among_all_sixteen_packs() {
        assert_eq!(CANONICAL.len(), shipped().len());
        for g in shipped() {
            assert_eq!(CANONICAL.iter().filter(|(_, id)| *id == g.id).count(), 1, "{} has one canonical turn", g.id);
        }
        for (turn, id) in CANONICAL {
            let g = shipped().iter().find(|g| g.id == *id).unwrap_or_else(|| panic!("{id} ships"));
            for is_home in [false, true] {
                if g.scope.fits(is_home) {
                    assert_eq!(cued(turn, is_home), Some(*id), "{turn:?} home={is_home}");
                } else {
                    assert_ne!(cued(turn, is_home), Some(*id), "out of its scope: {turn:?} home={is_home}");
                }
            }
        }
    }

    /// Guides G1-G4: every keyword phrase (two words or more) said alone is
    /// cued its own guide wherever it reaches, among all 88; one keyword
    /// word alone cues nothing; and no two guides that reach the same
    /// threads share a phrase, so no phrase is settled by the order of ids.
    #[test]
    fn every_phrase_is_its_own_guides_among_all_sixteen_packs() {
        for g in shipped() {
            for keyword in g.keywords {
                let phrase = terms_of(keyword).len() >= 2;
                for is_home in [false, true] {
                    let got = cued(keyword, is_home);
                    if !phrase {
                        assert_eq!(got, None, "one word is never enough: {keyword:?} home={is_home}");
                    } else if g.scope.fits(is_home) {
                        assert_eq!(got, Some(g.id), "{keyword:?} home={is_home}");
                    } else {
                        assert_ne!(got, Some(g.id), "out of its scope: {keyword:?} home={is_home}");
                    }
                }
            }
        }
        let overlap = |a: GuideScope, b: GuideScope| [false, true].iter().any(|&is_home| a.fits(is_home) && b.fits(is_home));
        for (n, a) in shipped().iter().enumerate() {
            for b in &shipped()[n + 1..] {
                if !overlap(a.scope, b.scope) {
                    continue;
                }
                for keyword in a.keywords.iter().filter(|k| terms_of(k).len() >= 2) {
                    assert!(!b.keywords.iter().any(|other| terms_of(other) == terms_of(keyword)), "{} and {} share {keyword:?}", a.id, b.id);
                }
            }
        }
    }

    /// Guides G1-G4 (`#34703` section 2): the named cross-wave neighbours
    /// each go to the niche that owns the turn, or to none, among all 88.
    #[test]
    fn named_cross_pack_neighbours_go_to_the_niche_that_owns_them() {
        for (turn, want) in NEIGHBOURS {
            assert_eq!(cued(turn, false), *want, "{turn}");
            if let Some(id) = want {
                // Owned outright: with its owner told already, no other
                // guide takes the turn instead of it.
                let owner_told = |g: &WorkflowGuide| g.id == *id;
                assert!(match_shipped(turn, false, &owner_told).is_none_or(|next| next.id.split('.').next() == id.split('.').next()), "{turn}: {:?}", match_shipped(turn, false, &owner_told).map(|g| g.id));
            }
        }
    }

    /// Pill's own work, its bench's turns, building software for a niche
    /// and every wave's everyday turns cue no shipped guide, in a project's
    /// thread or Home's.
    #[test]
    fn pills_own_work_and_everyday_turns_cue_no_shipped_guide() {
        for turn in PILLS_OWN.iter().chain(PRODUCT_WORK).chain(EVERYDAY).chain(HOME_AND_PROJECT_EVERYDAY) {
            for is_home in [false, true] {
                assert_eq!(cued(turn, is_home), None, "{turn:?} home={is_home}");
            }
        }
    }
}

#[cfg(test)]
mod g1_tests {
    use super::*;
    use crate::workflow_guides::{match_in, GuideScope};

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    /// Guides G1: four packs, 22 guides, each pack under its own id prefix,
    /// every guide a project's alone and shipped.
    #[test]
    fn the_g1_packs_ship_whole_under_their_own_prefixes() {
        let g1: [(&[WorkflowGuide], &str, usize); 4] = [(cybersecurity::GUIDES, "cyber.", 6), (software_devops::GUIDES, "devops.", 5), (customer_support::GUIDES, "support.", 6), (ecommerce_ops::GUIDES, "ecom.", 5)];
        for (pack, prefix, count) in g1 {
            assert_eq!(pack.len(), count, "{prefix}");
            assert!(PACKS.contains(&pack), "{prefix} is registered");
            for g in pack {
                assert!(g.id.starts_with(prefix), "{}", g.id);
                assert_eq!(g.scope, GuideScope::Project, "{}", g.id);
                assert!(shipped().contains(g), "{} ships", g.id);
            }
        }
        assert_eq!(super::g1().len(), 22);
    }

    /// Guides G1: across the G1 packs, each guide's own work cues it and
    /// no other G1 guide fits that turn too; none reaches Home.
    #[test]
    fn the_g1_packs_never_collide() {
        let g1 = super::g1();
        let fits = [
            ("Split the vendor security assessment into micro lanes with a frozen census", "cyber.micro-lane"),
            ("Freeze the report edition and publish the edition manifest", "cyber.evidence-integrity"),
            ("Compare the SBOM and SARIF exports against the ASVS requirements", "cyber.appsec-supply-chain"),
            ("Reconcile CrowdStrike and osquery exports for EDR coverage gaps", "cyber.cloud-infra-edr"),
            ("We have a data breach: build the forensic timeline from the custody index", "cyber.incident-forensics"),
            ("Check the firmware lineage and the UART and JTAG attestations for the camera", "cyber.hardware-iot"),
            ("Batch the dependent pull requests through the merge queue", "devops.pr-batch"),
            ("Start a canary rollout of v2.4 to 5% of production traffic", "devops.release-canary"),
            ("Write the blameless postmortem for yesterday's sev1", "devops.incident-sre"),
            ("Upgrade the Helm chart on the Kubernetes cluster", "devops.infra-db"),
            ("Our cloud bill jumped: find the cost anomaly", "devops.finops-deps"),
            ("Triage the support queue and flag every SLA breach", "support.triage-sla"),
            ("Reproduce this customer bug and escalate it", "support.bug-escalation"),
            ("Draft a knowledge base update for the new billing page", "support.knowledge-base"),
            ("Review renewal risk and the notice deadline for our top accounts", "support.onboarding-renewal"),
            ("A customer asked for a partial refund on the March invoice", "support.billing-refund"),
            ("Build the QBR pack with CSAT and NPS for Q3", "support.qbr-csat"),
            ("Map our Shopify SKUs to the Etsy listings", "ecom.catalog-channels"),
            ("Draft a purchase order from the cheaper supplier quote", "ecom.forecast-po"),
            ("Chase the missed scan on the ShipBob split shipment", "ecom.fulfillment-dispatch"),
            ("Assemble the dispute evidence for the chargeback before the deadline", "ecom.returns-disputes"),
            ("Compute the landed cost and contribution margin for the new kettle", "ecom.margins-reviews"),
        ];
        for g in &g1 {
            assert!(fits.iter().any(|(_, id)| *id == g.id), "{} is covered", g.id);
        }
        for (query, id) in fits {
            assert_eq!(match_in(&g1, query, false, &never).map(|g| g.id), Some(id), "{query}");
            assert_eq!(match_in(&g1, query, false, &|g: &WorkflowGuide| g.id == id), None, "only {id} fits: {query}");
            assert_eq!(match_in(&g1, query, true, &never), None, "never at Home: {query}");
            // The shipped set holds it and answers the turn with some guide.
            assert!(match_in(shipped(), query, false, &never).is_some(), "{query}");
        }
    }

    /// Guides G1: everyday software engineering, pull request review,
    /// self-audit, Pill's own product words and casual chat cue no G1
    /// guide, in a project or at Home.
    #[test]
    fn everyday_engineering_and_chat_cue_no_g1_guide() {
        let g1 = super::g1();
        let everyday = [
            "Can you review my pull request?",
            "Fix the failing unit test in the parser module",
            "Refactor the login handler to use async",
            "Do a security self-audit of the hub crate before we merge",
            "Run an adversarial code review on this diff",
            "Review this PR for security issues and vulnerabilities",
            "Audit the code in the PR for SQL injection",
            "Why is cargo clippy complaining about this lifetime?",
            "Rename the variable and update the docs",
            "thanks, looks good!",
            "What's the weather like in Lisbon this weekend?",
            "Add a CSS margin to the sidebar header",
            "Write release notes for the redpill build",
            "Bump serde and rerun the tests",
            "The CI pipeline is flaky again, can you look?",
            "Add a Rust enum variant for the new message kind",
            "Ship the mobile OTA update after the build passes",
            "Deploy the hub to staging and check the logs",
            "Merge the branch once CI is green",
            "Add tenant isolation to the database layer",
            "We'll need you're right, they've done it",
            "Draft the landing page hero and the signup form",
            "Plan my trip to Lisbon: book a flight and a hotel",
            "Let's red team project ideas for the launch",
            // Pill's own product words and gate phrasing.
            "Make a sealed compartment \"Finance\", rename it \"Finance (sealed)\", put the project in it, then take it out and remove the compartment.",
            "Fix the sealed compartment check in access_policy.rs",
            "Move this project into a sealed compartment",
            "Review 1 found a security incident handling gap in the runner",
            "D3: let us talk about the error budget. Give two short suggestions.",
            "D5: let us talk about the support macros. Give two short suggestions.",
            // Review 1 P2-1: generic phrases and word pairs.
            "Fix the focus navigation on smart TV screens",
            "Add a connected devices section to the settings page",
            "Fix the Bluetooth pairing bug in the firmware",
            "Push the OTA firmware update to the beta devices",
            "Handle a missing sensor reading in the weather parser",
            "Publish an immutable manifest for the build artifacts",
            "Apply the severity rubric to the review findings",
            "The refund total is $800.61",
            "Invoice total: EUR 800,61",
            "The merge order of the config layers is wrong",
            "Write a batch merge for the CSV rows",
            "Write the What's New copy: the sidebar got a major upgrade",
            "Open a support ticket with Cloudflare about the DNS issue",
            "Build a knowledge base for the RAG pipeline",
            "Write a FAQ entry for the derive macro",
            "Add customer success stories to the landing page",
            "Improve customer satisfaction with faster page loads",
            "Fix the enum variant mapping in the serializer",
            "Reorder the forecast cards on the dashboard",
            "Build a star rating component in React",
            "Track the defect rate per release",
            "What are Pill's unit economics per seat?",
            "Add a restocking fee and a restock button",
            // Review 1 M2: building software for a niche.
            "Add a refund request endpoint",
            "Add an NPS survey widget",
            "Build the product catalog page in React",
            "Add a purchase order PDF export",
            "Add the tracking number to the order confirmation email template",
            "Model churn and renewal rates for the board deck",
            "",
        ];
        assert!(everyday.len() >= 15);
        for query in everyday {
            for is_home in [false, true] {
                assert_eq!(match_in(&g1, query, is_home, &never).map(|g| g.id), None, "{query:?} home={is_home}");
            }
        }
    }

    /// Guides G1 Review 1 P2-2: named collision pairs route to the right
    /// guide, or to none, never the wrong one.
    #[test]
    fn named_collision_pairs_never_misroute() {
        let g1 = super::g1();
        let cued = |query: &str| match_in(&g1, query, false, &never).map(|g| g.id);
        // A security incident is the security pack's, never an SRE outage's.
        for query in ["Malware on a build server caused an outage; open the incident", "Ransomware took the file server down: production outage", "Credential stuffing against the login API caused a partial outage"] {
            assert!(cued(query).is_none_or(|id| id.starts_with("cyber.")), "{query}: {:?}", cued(query));
        }
        assert_eq!(cued("Phishing compromise of an admin account: we need an incident commander"), Some("cyber.incident-forensics"));
        // PCB work is not a firmware security review.
        for query in ["Route the UART and JTAG headers on the PCB", "Check the BOM for the BLE module and the firmware flashing header"] {
            assert_eq!(cued(query), None, "{query}");
        }
        // Outage comms are not a customer bug escalation.
        assert_eq!(cued("Notify the affected customers about the outage"), None);
    }
}

#[cfg(test)]
mod g2_tests {
    use super::super::{match_in, match_shipped, GuideScope, BODY_MOST};
    use super::*;

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    /// The G2 packs: 22 project guides, each in its own namespace, each a
    /// compact body well within the limit.
    #[test]
    fn the_business_packs_ship_twenty_two_project_guides() {
        let g2 = [sales::GUIDES, accounting::GUIDES, legal::GUIDES, recruiting_hr::GUIDES];
        assert_eq!(g2.map(<[WorkflowGuide]>::len), [5, 6, 6, 5]);
        for (pack, prefix) in g2.iter().zip(["sales.", "acct.", "legal.", "hr."]) {
            assert!(PACKS.contains(pack), "{prefix} is registered");
            for g in pack.iter() {
                assert!(g.id.starts_with(prefix), "{}", g.id);
                assert_eq!(g.scope, GuideScope::Project, "{}", g.id);
                assert!(g.body.len() <= BODY_MOST, "{}", g.id);
                assert!(shipped().iter().any(|s| s == g), "{} ships", g.id);
            }
        }
    }

    /// The G2 guides, as one set: what the silence and cross-pack tests
    /// below weigh, so packs other waves add never change what they prove.
    fn g2() -> Vec<WorkflowGuide> {
        [sales::GUIDES, accounting::GUIDES, legal::GUIDES, recruiting_hr::GUIDES].concat()
    }

    /// The G2 guide a turn is cued, in a project or at Home, if any.
    fn cued_g2(query: &str, is_home: bool) -> Option<&'static str> {
        let set = g2();
        match_in(&set, query, is_home, &never).map(|g| g.id)
    }

    /// Across the packs, each guide's own work finds it and no other G2
    /// guide; the shipped set answers it alike while it holds no other
    /// guide that fits better.
    #[test]
    fn each_business_guide_wins_its_own_work_across_packs() {
        for (query, id) in [
            ("Do account research on Acme and build a stakeholder map", "sales.account-research"),
            ("Draft a cold email and an outreach sequence for these prospects", "sales.outreach-drafts"),
            ("Prep the discovery call and a battlecard for the pricing objection", "sales.discovery-objections"),
            ("Check this sales quote: is it within my discount authority?", "sales.cpq-proposals"),
            ("Update the sales forecast and flag churn risk before each renewal", "sales.forecast-retention"),
            ("Do the bank reconciliation against the Stripe payout report", "acct.cash-reconcile"),
            ("Age the accounts payable and flag any duplicate invoice", "acct.ap-ar-docs"),
            ("Tie out the payroll register: gross pay to net pay", "acct.payroll-contractors"),
            ("Run the month-end close and tie the trial balance", "acct.close-tax"),
            ("Build a 13-week cash forecast and the MRR bridge", "acct.fpa-saas"),
            ("Compute the cost basis and realized gain for each tax lot", "acct.treasury-crypto"),
            ("Write a legal memo and verify the case law it cites", "legal.intake-citations"),
            ("Redline this NDA and fill in the clause matrix", "legal.contracts-clm"),
            ("Draft the privilege log and the case chronology from the production", "legal.litigation-ediscovery"),
            ("Prepare the data room and reconcile the cap table", "legal.ma-governance"),
            ("Check open source license compliance and the SBOM", "legal.ip-oss"),
            ("Map GDPR and HIPAA duties and run a DPIA", "legal.privacy-matters"),
            ("Write the job posting and set up interview scheduling", "hr.sourcing-scheduling"),
            ("Collect the interview scorecards and draft the offer letter", "hr.interviews-offers"),
            ("Run the employee offboarding and the laptop return", "hr.onboarding-offboarding"),
            ("Compare the salary band and update the employee handbook", "hr.reviews-comp-policy"),
            ("Store the personnel file and the disciplinary record safely", "hr.sealed-records"),
        ] {
            assert_eq!(cued_g2(query, false), Some(id), "{query}");
            let shipped_cue = match_shipped(query, false, &never).map(|g| g.id);
            assert!(shipped_cue == Some(id) || shipped_cue.is_some_and(|other| !g2().iter().any(|g| g.id == other)), "{query}: {shipped_cue:?}");
        }
        // Every G2 guide is covered above.
        assert_eq!(g2().len(), 22);
    }

    /// Neighbouring work goes to the pack it belongs to: recruiting
    /// outreach is not sales outreach, a lease is not a contract review or a
    /// renewal, a support queue is not a renewal forecast, a sales forecast
    /// is not a cash forecast, investing and e-commerce are neither books
    /// nor quotes (Review 1 P2-2, P2-3).
    #[test]
    fn neighbouring_niches_do_not_collide() {
        for (query, want) in [
            ("Draft candidate outreach for the recruiter", Some("hr.sourcing-scheduling")),
            ("Write the cold outreach to the applicant pool", None),
            ("Redline the lease indemnity clause for the landlord", None),
            ("Check the rent roll and the security deposit before the indemnity redline", None),
            ("Redline the lease indemnity clause", None),
            ("Review the commercial lease indemnity and liability cap", None),
            ("When is the lease notice date for the tenant?", None),
            ("Track the lease renewal and the notice date", None),
            ("Triage the support ticket queue and the renewal churn risk", None),
            ("Build the sales forecast from the deal pipeline", Some("sales.forecast-retention")),
            ("Build the cash forecast and the budget variance", Some("acct.fpa-saas")),
            ("Prepare objection handling for the deposition and the docket", Some("legal.litigation-ediscovery")),
            ("Tie the payroll register and the employee onboarding", Some("acct.payroll-contractors")),
            ("Keep the hr records apart from the payroll register and payslip", Some("acct.payroll-contractors")),
            ("What's my capital gain on the Tesla stock?", None),
            ("Track treasury yields and our FX exposure", None),
            ("Pull the balance sheet and retained earnings from Apple's annual report", None),
            ("Configure Shopify sales tax for EU customers", None),
            ("Fix the sales tax rounding bug in the cart", None),
            ("Add discount approval for coupons over 50% in the checkout", None),
            ("Debrief the sales call and fill in the MEDDIC scorecard", Some("sales.discovery-objections")),
            ("Debrief the discovery call and update the deal scorecard", Some("sales.discovery-objections")),
            ("Confirm the leaver's notice date", None),
            ("Review the MSA auto-renewal clause and the notice date", Some("legal.contracts-clm")),
        ] {
            assert_eq!(cued_g2(query, false), want, "{query}");
        }
    }

    /// Everyday engineering and small talk, in a project or at Home, are
    /// cued no G2 guide.
    #[test]
    fn everyday_engineering_and_chat_are_cued_no_business_guide() {
        for quiet in [
            "Fix the failing CI pipeline on main",
            "Review this PR and leave comments on the diff",
            "Refactor the auth middleware to use async/await",
            "Why does cargo test fail with a borrow checker error?",
            "Bump the dependency versions and rerun clippy",
            "Write the release notes and changelog for v1.2",
            "Resolve the merge conflict in runner.rs",
            "Rename the account settings page component",
            "Add a where clause to the SQL query",
            "Bump the API rate limit quota and fix token renewal",
            "Implement event sourcing for the order aggregate",
            "Fix lock acquisition when the raft quorum is lost",
            "Write a performance review of this hot loop",
            "Implement the user onboarding checklist UI",
            "Add the invoice PDF download button to billing",
            "Pick a release candidate for the redpill build",
            "Check the license of the new crate",
            "Do a code review of the payroll module",
            "Fix the journal entry parser in the systemd log reader",
            "Store the target account id for the cross-account deploy",
            "Cache the price book JSON in the client",
            "Our MRR chart component renders blank",
            "Add a scorecard widget to the dashboard",
            "Rotate the access token and revoke the old session",
            "Draft the landing page hero and the signup form",
            // Review 1 P2-1: generic two-word phrases.
            "Tune the SLO burn rate alerts",
            "The AI acts as the reviewer in Step 2",
            "Should the AI act autonomously on routine fixes?",
            "Document production deploy steps in the runbook",
            "Add a fallback position for the popover",
            "Who is the decision maker on the API redesign?",
            "Demo prep for Friday's sprint review",
            "Run through the sprint close checklist",
            "Fix the gamepad control mapping in settings",
            // Review 1 P2-3, M2-M4: Pill's own nouns and domain software.
            "Write the sprint debrief and update the team scorecard",
            "Implement the dunning flow for unpaid invoices in the billing service",
            "Debug the job posting to the job queue",
            "Plot the HR data from the heart rate monitor",
            "PR #1099: fix the payroll export",
            "Regenerate THIRD_PARTY_NOTICES.md from the lockfile",
            "thanks, looks good!",
            "What's the weather like today?",
            "How do I center a div?",
            "",
        ] {
            for is_home in [false, true] {
                assert_eq!(cued_g2(quiet, is_home), None, "{quiet:?} home={is_home}");
            }
        }
    }

    /// Every G2 guide is a project's: a Home thread is cued none of them.
    #[test]
    fn a_home_thread_is_cued_no_business_guide() {
        assert!(g2().iter().all(|g| g.scope == GuideScope::Project));
        for query in ["Do the bank reconciliation against the Stripe payout report", "Redline this NDA and fill in the clause matrix", "Write the job posting and set up interview scheduling"] {
            assert!(cued_g2(query, false).is_some(), "the premise: {query}");
            assert_eq!(cued_g2(query, true), None, "{query}");
        }
    }
}

#[cfg(test)]
mod g3_tests {
    use super::*;
    use crate::workflow_guides::{lookup_in, match_in, validate_guides};

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    /// Guides G3's four packs, as one set.
    fn creative_and_product() -> Vec<WorkflowGuide> {
        [marketing::GUIDES, video_production::GUIDES, product_management::GUIDES, design_creative::GUIDES].concat()
    }

    /// Guides G3: all four packs ship, twenty project guides with ids unique
    /// across them, and each turn written for one guide is cued that guide
    /// alone among all twenty, never one of another pack.
    #[test]
    fn the_creative_and_product_packs_ship_and_never_collide() {
        let set = creative_and_product();
        assert_eq!(set.len(), 20);
        assert_eq!(validate_guides(&set), Ok(()));
        for pack in [marketing::GUIDES, video_production::GUIDES, product_management::GUIDES, design_creative::GUIDES] {
            assert!(PACKS.contains(&pack), "registered: {}", pack[0].id);
        }
        for g in &set {
            assert_eq!(lookup_in(shipped(), g.id, false), Some(g), "shipped to a project: {}", g.id);
            assert_eq!(lookup_in(shipped(), g.id, true), None, "never Home's: {}", g.id);
        }
        let cases = [marketing::CUES, video_production::CUES, product_management::CUES, design_creative::CUES].concat();
        for g in &set {
            assert!(cases.iter().any(|(_, id)| *id == g.id), "{}: no turn cues it", g.id);
        }
        for (turn, id) in &cases {
            assert_eq!(match_in(&set, turn, false, &never).map(|g| g.id), Some(*id), "{turn}");
        }
        // A vetoed turn is never cued the guide its veto rules out, whatever
        // else fits it.
        let vetoed = [marketing::VETOED, video_production::VETOED, product_management::VETOED, design_creative::VETOED].concat();
        for (turn, id) in &vetoed {
            assert_ne!(match_in(&set, turn, false, &never).map(|g| g.id), Some(*id), "{turn}");
        }
    }

    /// Guides G3: everyday engineering, code review and small talk cue no
    /// creative or product guide, in a project or at Home.
    #[test]
    fn everyday_engineering_and_chat_cue_no_creative_or_product_guide() {
        let set = creative_and_product();
        for turn in EVERYDAY {
            for is_home in [false, true] {
                assert_eq!(match_in(&set, turn, is_home, &never).map(|g| g.id), None, "{turn}");
            }
        }
    }
}

#[cfg(test)]
mod g4_tests {
    use super::super::{terms_of, GuideScope, WorkflowGuide};
    use super::testing::{cued, g4, EVERYDAY};
    use super::*;

    /// Wave G4's packs: research, markets, property and Home.
    const G4: &[&[WorkflowGuide]] = &[research_science::GUIDES, investing_markets::GUIDES, real_estate::GUIDES, personal_executive::GUIDES];

    /// Guides G4: across the four packs, every keyword phrase said alone
    /// cues its own guide wherever it reaches, among every shipped pack;
    /// one keyword word alone cues nothing; no two guides that reach the
    /// same threads share a keyword; research, markets and property reach
    /// a project's threads alone; and everyday turns cue none of them.
    #[test]
    fn the_g4_packs_never_collide_and_keep_home_and_projects_apart() {
        let guides: Vec<&WorkflowGuide> = G4.iter().flat_map(|pack| pack.iter()).collect();
        assert_eq!(guides.len(), 24);
        for g in &guides {
            for keyword in g.keywords {
                let phrase = keyword.split_whitespace().count() >= 2;
                for is_home in [false, true] {
                    let got = cued(shipped(), keyword, is_home);
                    if !phrase {
                        assert_eq!(got, None, "one word is never enough: {keyword:?} home={is_home}");
                    } else if g.scope.fits(is_home) {
                        assert_eq!(got, Some(g.id), "{keyword:?} home={is_home}");
                    } else {
                        assert_ne!(got, Some(g.id), "out of its scope: {keyword:?} home={is_home}");
                    }
                }
            }
        }
        let overlap = |a: GuideScope, b: GuideScope| [false, true].iter().any(|&is_home| a.fits(is_home) && b.fits(is_home));
        for (n, a) in guides.iter().enumerate() {
            for b in &guides[n + 1..] {
                if !overlap(a.scope, b.scope) {
                    continue;
                }
                for keyword in a.keywords {
                    assert!(!b.keywords.iter().any(|other| terms_of(other) == terms_of(keyword)), "{} and {} share {keyword:?}", a.id, b.id);
                }
            }
        }
        for pack in &G4[..3] {
            assert!(pack.iter().all(|g| g.scope == GuideScope::Project), "a project's work alone");
        }
        assert!(personal_executive::GUIDES.iter().all(|g| g.scope != GuideScope::Project), "Home's work, some of it a project's too");
        assert_eq!(g4().len(), guides.len());
        for turn in EVERYDAY {
            for is_home in [false, true] {
                assert_eq!(cued(g4(), turn, is_home), None, "{turn:?} home={is_home}");
            }
        }
    }
}
