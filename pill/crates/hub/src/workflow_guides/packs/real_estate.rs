//! Real estate workflow guides (Guides G4, `niches/real-estate` Section 4):
//! comps and underwriting, closings, leases and rent rolls, listings and
//! applicant screening, repairs and turns, and short-stay operations with
//! the monthly owner close. A project's threads alone; every outward step
//! stops at a draft and an Inbox Ask.

use super::super::{GuideScope, WorkflowGuide};

pub const GUIDES: &[WorkflowGuide] = &[
    WorkflowGuide {
        id: "re.comps-underwriting",
        title: "Property comps and underwriting",
        scope: GuideScope::Project,
        when: "Pulling property comps or underwriting a real estate deal",
        keywords: &["property comps", "sales comps", "rental comps", "rent comps", "cap rate", "dscr", "noi", "arv", "underwriting", "rehab", "offer memo", "real estate deal", "comparable properties"],
        veto_terms: &["refactor", "endpoint", "redis", "postgres", "pagination", "frontend", "backend", "pull request", "unit test", "stack trace", "keychain", "etl", "npm", "codebase", "comp plan", "sales commission", "commission plan", "quota", "same store"],
        body: "Working defaults for property comps and deal underwriting.\n\
            \n\
            Comps\n\
            1. Resolve parcel and jurisdiction, then address and unit, separately. One Task per candidate comp.\n\
            2. Keep recorded sales, active asks, signed rents and asking rents in separate columns; an estimate never becomes a verified sale.\n\
            3. Check deed or recorder evidence, sale date, concessions, area basis, condition and location. Keep excluded comps with reasons. Show raw and adjusted ranges with evidence per adjustment, and flag stale or thin samples.\n\
            \n\
            Underwriting\n\
            1. Check each input against its source: tax bill and reassessment rules, HOA budget and special assessments, insurance quote, signed leases, lender term sheet. Keep actual, quoted and assumed columns apart.\n\
            2. Build rehab as quantity x unit cost by trade, plus permits, contingency, draw timing, carry and lost rent; do not count downtime twice.\n\
            3. Recompute: NOI = effective rent less operating costs; cap rate = NOI / price; DSCR = NOI / annual debt service; cash-on-cash = pre-tax cash flow / cash invested. A zero denominator gives N/A. Solve IRR on dated flows and flag multiple or absent roots.\n\
            4. Run base, delay and adverse cases, and tie sources to uses.\n\
            \n\
            Deliver a dated comp grid and a versioned offer memo with open questions. These are checks, not investment advice. No offers, signatures or deposits without an explicit Inbox Ask. A changed target, document, amount or deadline invalidates approval.",
    },
    WorkflowGuide {
        id: "re.closing-escrow",
        title: "Real estate closing and contingencies",
        scope: GuideScope::Project,
        when: "Tracking a property closing, escrow or contract contingencies",
        keywords: &["closing disclosure", "earnest money", "title company", "title insurance", "settlement statement", "inspection contingency", "financing contingency", "appraisal contingency", "wire instructions", "escrow"],
        veto_terms: &["smart contract", "refactor", "endpoint", "redis", "postgres", "pagination", "frontend", "backend", "pull request", "unit test", "stack trace", "keychain", "etl", "npm", "codebase", "performance review", "performance appraisal", "employee", "annual appraisal"],
        body: "Working defaults for a real estate closing and its contingencies.\n\
            \n\
            1. Extract every contingency from the executed contract and each amendment: page, trigger, deadline, business-day convention, time zone, responsible party and the proof that clears it. Recompute deadlines after every extension.\n\
            2. Track in parallel: earnest money receipt, inspection, financing, appraisal, title commitment and exceptions, insurance, HOA documents, disclosures, signatures and the final walkthrough.\n\
            3. Compare the final settlement statement with the contract and, where it applies, the Closing Disclosure: price, credits, prorations, fees and payoffs. List every difference.\n\
            4. Treat any new or changed wire instructions as suspect. Verify them independently by calling a trusted number from an earlier, known source, not one in the message. Do not initiate, approve or forward a wire from this workflow.\n\
            5. Require recording or transfer evidence before marking the deal closed and handing over keys or files.\n\
            6. Note the jurisdiction for each rule relied on; local practice varies, and an uncertain rule goes to the member or a qualified local professional.\n\
            \n\
            Deliver an exception checklist with deadlines and an indexed closing file. Draft notices and messages only: sending, signing, extending or waiving a contingency needs an explicit Inbox Ask with the exact document and deadline. A changed target, document, amount or deadline invalidates approval.",
    },
    WorkflowGuide {
        id: "re.leases-rent-roll",
        title: "Lease abstraction and rent roll",
        scope: GuideScope::Project,
        when: "Abstracting leases or auditing a property rent roll",
        keywords: &["rent roll", "lease abstract", "lease abstraction", "lease agreement", "lease clause", "commercial lease", "residential lease", "rent escalation", "rent increase", "security deposit", "tenant ledger", "estoppel", "landlord", "lease redline", "lease indemnity"],
        veto_terms: &["refactor", "endpoint", "redis", "postgres", "pagination", "frontend", "backend", "pull request", "unit test", "stack trace", "keychain", "etl", "npm", "codebase"],
        body: "Working defaults for lease abstraction and rent roll audits.\n\
            \n\
            1. Preserve the signed originals untouched and OCR a copy. Stop on missing pages, unsigned pages or conflicting signatures.\n\
            2. Abstract clause by clause: parties, premises, term, rent schedule, escalations, concessions, utilities, deposit, entry, renewal options, service method and notice windows. Each item cites the PDF page, the printed page where it differs and a short excerpt, and notes which amendment governs.\n\
            3. Visually check every date and amount the OCR produced.\n\
            4. Build the rent roll from executed terms only. Compare scheduled rent with billed and with received amounts separately; list arrears, credits and unexplained differences.\n\
            5. For each notice deadline (renewal, rent change, termination), record the jurisdiction, the rule relied on, its source and the date checked. Do not assume a universal notice period; uncertain rules go to qualified local review.\n\
            6. Keep tenant personal data to what the task needs.\n\
            \n\
            Deliver a dated rent roll, a lease abstract per unit with page pins, an exception list and renewal or notice drafts. Sending any notice, rent change or tenant legal communication needs an explicit Inbox Ask showing the exact text, recipient and deadline. A changed target, document, amount or deadline invalidates approval.",
    },
    WorkflowGuide {
        id: "re.listing-applications",
        title: "Property listing and tenant screening",
        scope: GuideScope::Project,
        when: "Listing a property or screening rental applicants",
        keywords: &["fair housing", "tenant screening", "rental application", "rental applicant", "property listing", "mls", "fcra", "adverse action"],
        veto_terms: &["refactor", "endpoint", "redis", "postgres", "pagination", "frontend", "backend", "pull request", "unit test", "stack trace", "keychain", "etl", "npm", "codebase"],
        body: "Working defaults for listing a property and screening applicants.\n\
            \n\
            Listing\n\
            1. Confirm representation, listing rights, photo permissions, price, measured area and required disclosures before drafting.\n\
            2. Write factual copy. Remove personal items and faces from images. Review for fair housing: describe the property, not the ideal resident, and state no preference about protected traits.\n\
            3. Deduplicate inquiries with human review, record consent and opt-outs, assign follow-ups and reconcile showings and offers.\n\
            \n\
            Applications\n\
            1. Keep identity documents and screening reports in a restricted area, apart from general records.\n\
            2. Check lawful purpose, consent, the written criteria version and local restrictions before any screening provider is used.\n\
            3. Track receipt, missing items and dispute state only. A human applies the same lawful criteria to every applicant and considers corrections and accommodation requests.\n\
            4. Do not infer protected traits, score applicants or auto-reject. In the US, when a screening report influenced an adverse decision, flag the FCRA adverse action notice for review (provider details, dispute and free-report rights).\n\
            \n\
            Deliver an approved listing packet, a next-contact list and a restricted applicant checklist. Publishing, syndication, outreach, offer transmission, screening orders and decision messages each need an explicit Inbox Ask. A changed target, document, amount or deadline invalidates approval.",
    },
    WorkflowGuide {
        id: "re.repairs-turns",
        title: "Repairs, turns and photo inspection",
        scope: GuideScope::Project,
        when: "Handling property repairs, vendor bids, unit turns or inspections",
        keywords: &["unit turn", "turnover inspection", "repair bids", "contractor bids", "inspection photos", "plumber", "hvac", "handyman", "electrician", "repair request", "maintenance request"],
        veto_terms: &["kubernetes", "staging", "database", "server", "laptop", "helpdesk", "refactor", "endpoint", "redis", "postgres", "pagination", "frontend", "backend", "pull request", "unit test", "stack trace", "keychain", "etl", "npm", "codebase"],
        body: "Working defaults for maintenance requests, vendor bids, unit turns and photo inspections.\n\
            \n\
            Repairs\n\
            1. Group duplicate requests by incident. Escalate anything that may be dangerous (gas, fire, flooding, exposed wiring, no heat in cold weather) to a human at once through the configured emergency procedure.\n\
            2. Confirm entry authority and resident availability separately.\n\
            3. Compare itemized bids, licenses, insurance and the cumulative cost of the incident against the owner's approval cap. Combine change orders and split bids on the same incident, and include fees and taxes.\n\
            4. After approval, confirm vendor acceptance and the appointment, then match completion photos, resident confirmation and the invoice. Reopen failed work.\n\
            \n\
            Turns and inspections\n\
            1. Use a room-by-room checklist. For each original photo keep a reference, hash, room, time, observation and linked defect IDs; mark missing angles or unreadable images.\n\
            2. Pair before and after photos per defect, and keep unrelated defects visible.\n\
            3. Require human reinspection before marking a unit ready. Never infer tenant liability.\n\
            \n\
            Deliver a costed repair record or a photo index with the remaining turn list. Dispatching work, approving spend or charging a resident needs an explicit Inbox Ask; stop if the cap, currency or amount is unknown. A changed target, document, amount or deadline invalidates approval.",
    },
    WorkflowGuide {
        id: "re.str-owner-close",
        title: "Short-stay ops and owner close",
        scope: GuideScope::Project,
        when: "Running short-term rental operations or a monthly owner statement",
        keywords: &["short term rental", "vacation rental", "airbnb", "vrbo", "owner statement", "cleaner roster", "cleaning schedule", "lodging tax", "occupancy tax", "owner distribution"],
        veto_terms: &["refactor", "endpoint", "redis", "postgres", "pagination", "frontend", "backend", "pull request", "unit test", "stack trace", "keychain", "etl", "npm", "codebase", "data cleaning"],
        body: "Working defaults for short-stay operations and the monthly owner close.\n\
            \n\
            Operations\n\
            1. Reconcile listing IDs, local check-in and check-out times, cancellations, blocked nights and overlapping reservations across channels. A calendar block is not a confirmed stay.\n\
            2. Compare nightly rates, floors, minimum nights and owner locks, and recheck availability right before proposing any change.\n\
            3. Create one clean per departure, confirm acceptance and completion before the next arrival, and reopen it when the stay changes. Draft a cleaner roster stripped of guest names and contact details; sharing it or dispatching a clean needs an Inbox Ask.\n\
            4. Track permits, occupancy limits and lodging-tax reminders per jurisdiction.\n\
            \n\
            Owner close\n\
            1. Lock entity, property, accounting basis and period.\n\
            2. Match payouts to reservations, processor fees and bank deposits; match bills to work orders.\n\
            3. Keep trust or security deposits, owner contributions, debt, capital work and reserves separate from operating income.\n\
            4. Bridge opening cash plus inflows less outflows to ending cash and the bank balance. Block the final statement while any variance is unexplained.\n\
            \n\
            Deliver daily exceptions, change previews and a redacted statement per owner with operating results, a cash bridge and source links. Rate or calendar writes, guest messages, payouts and statement sends each need an explicit Inbox Ask. A changed target, document, amount or deadline invalidates approval.",
    },
];

#[cfg(test)]
mod tests {
    use super::super::testing::{cued, cues_each, holds, silent, vetoed, EVERYDAY};
    use super::super::super::GuideScope;
    use super::GUIDES;

    const CASES: &[(&str, &str)] = &[
        ("Pull rental comps and check the cap rate and DSCR", "re.comps-underwriting"),
        ("Size the rehab and the NOI for this duplex", "re.comps-underwriting"),
        ("Track the inspection contingency and earnest money deadlines", "re.closing-escrow"),
        ("The title company sent new wire instructions", "re.closing-escrow"),
        ("Abstract the commercial lease and update the rent roll", "re.leases-rent-roll"),
        ("Ask the landlord for the estoppel", "re.leases-rent-roll"),
        ("Redline the lease indemnity clause for the landlord", "re.leases-rent-roll"),
        ("Review the listing description for fair housing issues", "re.listing-applications"),
        ("Set up tenant screening for rental applications", "re.listing-applications"),
        ("Compare the plumber and HVAC bids for unit 4", "re.repairs-turns"),
        ("Log the maintenance request and plan the unit turn", "re.repairs-turns"),
        ("Reconcile Airbnb and VRBO payouts for the owner statement", "re.str-owner-close"),
        ("Build the cleaning schedule for the vacation rental", "re.str-owner-close"),
        // Guides G4 Review 2 P2-1, M2 and M3.
        ("Underwrite the duplex with rental comps net of the broker's commission", "re.comps-underwriting"),
        ("Track escrow performance: is the earnest money in and the title company engaged?", "re.closing-escrow"),
        ("Log the tenant's maintenance request for the leaking sink", "re.repairs-turns"),
    ];

    #[test]
    fn the_pack_holds_to_the_contract() {
        holds(GUIDES, "re.", 6, &[GuideScope::Project]);
    }

    #[test]
    fn every_guide_is_cued_by_its_work_in_a_project_alone() {
        cues_each(GUIDES, CASES);
        for (turn, _) in CASES {
            assert_eq!(cued(GUIDES, turn, true), None, "a project's guide never reaches Home: {turn:?}");
        }
    }

    #[test]
    fn a_veto_rules_its_guide_out() {
        vetoed(
            GUIDES,
            &[
                ("Track escrow and the earnest money", "Track escrow in the smart contract and the earnest money", "re.closing-escrow"),
                ("Pull rental comps and the cap rate", "Pull rental comps and the cap rate for the comp plan", "re.comps-underwriting"),
            ],
        );
    }

    #[test]
    fn near_misses_and_everyday_turns_stay_silent() {
        silent(GUIDES, &["Add a CSS property", "Close the escrow", "List the files in this folder", "Rent a car for Saturday", "Call the landlord", "Fix the leaky tap"]);
        // Review 1 P2-1/P2-2: the same words in other work.
        silent(
            GUIDES,
            &[
                "Do a final walkthrough of the onboarding flow",
                "Run the final walkthrough on the iPad viewport",
                "Update the sales comp plan for Q3",
                "Draft the sales comp plan and the quota letters",
                "Comparable sales fell 3% at Walmart this quarter",
                "Draft Sam's annual appraisal and the contingency plan",
                "listing description for each product on Etsy",
                "vendor bids for the cloud migration",
                "maintenance request for the staging database",
                "data cleaning schedule for the ETL job",
                "The node holds a signed lease",
                "Add pagination to the rent roll export endpoint",
                // Review 2 M1-M3: IT repairs, staff reviews.
                "Open a repair request with the helpdesk for my laptop screen",
                "Schedule a maintenance request for the staging database server",
                "Write the performance review for the escrow officer and the title company",
            ],
        );
        silent(GUIDES, EVERYDAY);
    }
}
