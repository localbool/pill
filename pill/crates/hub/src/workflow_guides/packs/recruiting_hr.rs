//! Guides G2: the Recruiting, HR & People Ops pack (`hr.*`), distilled from
//! the approved `niches/recruiting-hr` blueprint (Section 4). Every guide is
//! a project's: the ATS and HR system stay authoritative, people are never
//! ranked by a model, and every candidate message, decision or access
//! change waits on its own Inbox Ask.

use super::super::{GuideScope, WorkflowGuide};

pub const GUIDES: &[WorkflowGuide] = &[
    WorkflowGuide {
        id: "hr.sourcing-scheduling",
        title: "Role kickoff, sourcing and scheduling",
        scope: GuideScope::Project,
        when: "Opening a role, sourcing candidates or scheduling interviews",
        keywords: &["job posting", "hiring kickoff", "hiring role kickoff", "candidate sourcing", "candidate outreach", "interview scheduling", "interview panel", "recruiting", "recruiter", "applicant", "headcount"],
        veto_terms: &["event sourcing", "release candidate", "job queue", "job runner", "sandbox"],
        body: r#"## Role kickoff, sourcing and scheduling

**Kickoff.** Before reviewing anyone, lock the essential versus trainable requirements, observable anchors for each, and the same core questions for every candidate. Approve the job description and the public posting as two separate steps.

**Sourcing.**
- Search only authorized pools and permitted references; no scraping.
- Before each message, check duplicates across roles, opt-outs, existing conversations and recent replies.
- Evidence or *unknown* per criterion; never a fit score or a silent exclusion.

**Outreach.** Each candidate message (first touch, follow-up, invitation, reschedule) is a draft until its own Inbox Ask approves sender, recipient, content and timing. No batch or automatic sends.

**Scheduling.** Check panel availability in each person's time zone. Ask about accommodations privately and keep them out of shared notes. Recheck availability right before booking, then read back the created event.

**Task unit.** One candidate x one step x one human owner x proof. Reads and drafts in parallel; writes to one candidate one at a time.

**Output.** Role brief, sourced shortlist with evidence, message drafts awaiting approval and a slot table."#,
    },
    WorkflowGuide {
        id: "hr.interviews-offers",
        title: "Structured interviews and offers",
        scope: GuideScope::Project,
        when: "Running interview scorecards, a hiring debrief or an offer approval",
        keywords: &["structured interview", "interview scorecard", "hiring debrief", "hiring committee", "hiring decision", "candidate reference", "employment reference", "offer letter", "job offer", "offer approval"],
        veto_terms: &["openssf scorecard", "incident debrief", "code review"],
        body: r#"## Structured interviews and offers

**Structured interviews.** Use the agreed criteria and the same core questions for each candidate, following structured interview practice (for example OPM's guidance).

**Independent scorecards.** Gather each interviewer's scorecard before anyone sees the others. Then ask of every rating:
- Which observation supports this criterion? What contradicts it?
- Would a different name, school or accent change this judgment?
- Missing evidence is unknown, not failure.

**Exclude** protected traits and their proxies, prestige, sentiment and vague "fit". Record dissent and the human reasoning for the decision. A model never ranks or rejects people.

**References.** Contact only with the candidate's consent and within the agreed scope.

**Offers.** HR or legal verifies entity, level, band, currency, pay period, equity units and denominator, vesting and cliff, and the approvals. Each offer, revision or rejection is its own Inbox Ask; disposition is separate from notifying the candidate.

**After acceptance.** Confirm the signed acceptance at the source, then hand off only what onboarding needs.

**Output.** Scorecard matrix (after submission), debrief notes, an offer draft with its checks and the pending Asks."#,
    },
    WorkflowGuide {
        id: "hr.onboarding-offboarding",
        title: "Joiners and timed offboarding",
        scope: GuideScope::Project,
        when: "Setting up a new employee or contractor, or offboarding a leaver",
        keywords: &["employee onboarding", "employee offboarding", "contractor onboarding", "hire onboarding", "equipment return", "laptop return", "exit checklist", "offboarding", "joiner", "leaver"],
        veto_terms: &["user onboarding", "onboarding flow", "onboarding screen"],
        body: r#"## Joiners and timed offboarding

**Joining.** Confirm the engagement type and the start date at the source. Split the work:
- equipment, least-privilege access and a manager check-in;
- payroll and benefits for employees, or contract scope, invoices and end date for contractors.

Each step is a Task with an owner and a receipt; verify each receipt rather than trusting a ticked box. IT sees a scoped Task, never the offer or personal details.

**Leaving.** Confirm the authority for the exit and the exact time and time zone. In order:
1. Preserve the records policy or a legal hold requires.
2. Transfer ownership of documents, repositories, accounts and open work before anything is revoked.
3. Revoke access at the agreed time, then reconcile accounts, assets and devices against the inventory.

Keep the exit reason out of every shared Task.

**Effects.** Every access change and offboarding action has its own Inbox Ask. Never retry an uncertain effect blindly; check its status first.

**Output.** A joiner or leaver checklist with owners and receipts, and the exceptions still open."#,
    },
    WorkflowGuide {
        id: "hr.reviews-comp-policy",
        title: "Reviews, pay bands and handbook",
        scope: GuideScope::Project,
        when: "Running performance reviews, comparing pay bands or a handbook change",
        keywords: &["employee performance review", "performance appraisal", "review calibration", "salary band", "pay band", "comp band", "compensation band", "merit increase", "employee handbook", "pto policy", "leave policy", "appraisal", "handbook", "pto"],
        veto_terms: &["code review", "pull request"],
        body: r#"## Reviews, pay bands and handbook

**Leave and coverage.** Check workdays, holidays, partial days and coverage without disclosing the reason for anyone's leave. The HR system owns balances.

**Performance reviews.**
- Compare self, peer and manager evidence against the goals as versioned at the start of the cycle.
- Calibrate privately; committee notes never enter the employee's packet.
- Redact, release, and record receipt; receipt is not agreement.

**Pay bands.** Compare by level, region, currency and pay period, with the source and effective date of each band. Suppress small groups that would identify individuals.

**Benefits.** Verify eligibility and the policy's jurisdiction before stating what applies.

**Handbook.** Publish only the approved diff, to the stated audience, with its effective date. Track acknowledgement separately.

**Effects.** Review release, pay or benefit changes and policy publication each need an Inbox Ask.

**Output.** Private review packets, a sealed band comparison, the handbook diff and acknowledgement tracker."#,
    },
    WorkflowGuide {
        id: "hr.sealed-records",
        title: "Sealed HR and medical records",
        scope: GuideScope::Project,
        when: "Handling personnel files, medical or disciplinary records",
        keywords: &["personnel file", "employee records", "hr records", "hris data", "employee medical", "workplace investigation", "hr investigation", "disciplinary", "grievance"],
        veto_terms: &["patient portal", "medical records api", "heart rate"],
        body: r#"## Sealed HR and medical records

**Compartments.** Keep identity, references, compensation, medical and disciplinary material in separate sealed compartments, each with its own audience. A person cleared for one is not cleared for the others.

**At the source.** Medical and disciplinary documents stay in the system of record. Work from references and minimal extracts; never copy them into shared prompts, Memory, logs, exports, demos or Wiki docs.

**Aggregates.** Suppress small cohorts, and refuse queries whose difference would reveal one person.

**Investigations.** One owner, a documented scope, the people with access listed, and findings stored only in the sealed compartment.

**Lifecycle.** Apply the source's retention schedule, legal holds and revocation to every derivative too; purge them when the source is purged unless a hold applies.

**Stop condition.** If isolation cannot be enforced in the tools at hand, stop and say so rather than working around it.

**Effects.** Any disclosure, export or deletion needs its own Inbox Ask naming the record set and recipient.

**Output.** An access and retention log by reference, never the sensitive content itself."#,
    },
];

#[cfg(test)]
mod tests {
    use super::super::super::{match_in, validate_guides, GuideScope};
    use super::GUIDES;

    fn never(_: &super::WorkflowGuide) -> bool {
        false
    }

    fn cued(query: &str) -> Option<&'static str> {
        match_in(GUIDES, query, false, &never).map(|g| g.id)
    }

    #[test]
    fn the_recruiting_hr_pack_is_valid_project_scoped_and_sized() {
        assert_eq!(validate_guides(GUIDES), Ok(()));
        assert_eq!(GUIDES.len(), 5);
        for g in GUIDES {
            assert!(g.id.starts_with("hr."), "{}", g.id);
            assert_eq!(g.scope, GuideScope::Project, "{}", g.id);
            assert!((900..=2048).contains(&g.body.len()), "{}: {} bytes", g.id, g.body.len());
        }
    }

    #[test]
    fn each_recruiting_hr_guide_is_cued_by_its_own_work() {
        for (query, id) in [
            ("Write the job posting and start candidate sourcing for the designer role", "hr.sourcing-scheduling"),
            ("Set up interview scheduling with the interview panel", "hr.sourcing-scheduling"),
            ("Collect the interview scorecards before the hiring debrief", "hr.interviews-offers"),
            ("Draft the offer letter and run the reference check", "hr.interviews-offers"),
            ("Plan the employee onboarding for Monday's joiner", "hr.onboarding-offboarding"),
            ("Run the offboarding for a leaver and the laptop return", "hr.onboarding-offboarding"),
            ("Compare the salary band for senior engineers in Berlin", "hr.reviews-comp-policy"),
            ("Update the employee handbook with the new PTO policy", "hr.reviews-comp-policy"),
            ("Where should we keep the personnel file and the disciplinary notes?", "hr.sealed-records"),
            ("Open a workplace investigation for this grievance", "hr.sealed-records"),
            ("Keep the HRIS data and the personnel file sealed", "hr.sealed-records"),
        ] {
            assert_eq!(cued(query), Some(id), "{query}");
        }
    }

    #[test]
    fn recruiting_hr_vetoes_and_lone_words_stay_quiet() {
        for quiet in [
            "Who is the recruiter?",
            "Read the handbook",
            "Implement event sourcing and pick the release candidate for the recruiting app",
            "Redesign the user onboarding flow and the offboarding screen",
            "Do a code review of the scorecard and debrief modules",
            "Expose the medical records API for the patient portal",
            "Add OpenSSF scorecard checks and write the incident debrief",
            // Review 1 P2-3 and M2: sales debriefs and Pill's own nouns.
            "Write the sprint debrief and update the team scorecard",
            "Debrief the sales call and fill in the MEDDIC scorecard",
            "Debug the job posting to the job queue",
            "Retry the job posting on the job runner",
            "Plot the HR data from the heart rate monitor",
        ] {
            assert_eq!(cued(quiet), None, "{quiet}");
        }
    }
}
