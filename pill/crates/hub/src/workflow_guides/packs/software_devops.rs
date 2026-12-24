//! Guides G1: the software engineering, DevOps and SRE pack (`devops.*`),
//! distilled from the approved Section 4 blueprint
//! (`niches/software-devops`). Each guide is cued on one kind of delivery
//! or operations work, never on a quick coding question.

use crate::workflow_guides::{GuideScope, WorkflowGuide};

pub const GUIDES: &[WorkflowGuide] = &[
    WorkflowGuide {
        id: "devops.pr-batch",
        title: "Stacked PR batches and merges",
        scope: GuideScope::Project,
        when: "Landing a stack or batch of dependent pull requests",
        keywords: &["stacked pr", "stacked prs", "pr stack", "pr batch", "stacked pull request", "dependent prs", "dependent pull request", "merge queue", "stale approval", "pr merge order"],
        veto_terms: &[],
        body: "## Stacked PR batches and merges\n\
1. **Capture the stack.** For each PR record base and head SHA, parent, dependencies, owners, unresolved threads and required checks. Read independent PRs in parallel; change one target at a time.\n\
2. **Order.** Land parents first. Batch only PRs that are independent or already rebased onto their landed parent, and keep a risky change on its own.\n\
3. **Check what will merge.** Head checks are not merge-result checks. Confirm branch protection and the tested merge candidate (merge queue or train) before landing.\n\
4. **After every landing**, recheck the next PR: its base moved, so rebase, rerun the required checks and confirm the candidate again.\n\
5. **Stale approvals.** A force-push or rebase that changes the reviewed diff invalidates its approval; ask for a fresh review of the delta. Never self-approve.\n\
6. **Merge with authority.** Use the authorized merge path only, then verify the resulting SHA on the target branch and that the PR shows as merged, not closed.\n\
7. **Hand off** base..head per PR, merged SHAs, checks with their run IDs, and what remains open with its owner.\n\n\
Reuse a passing check only for an identical revision and environment; anything else runs again.",
    },
    WorkflowGuide {
        id: "devops.release-canary",
        title: "Staged release and canary rollout",
        scope: GuideScope::Project,
        when: "Promoting a release to production through a canary or staged rollout",
        keywords: &["canary rollout", "canary release", "canary deployment", "staged rollout", "progressive rollout", "production rollout", "rollback", "blue green", "release candidate", "traffic shift"],
        veto_terms: &[],
        body: "## Staged release and canary rollout\n\
1. **Match the artifact.** The digest you promote is the digest that passed tests; record version, digest and source SHA.\n\
2. **Before production**, verify staging on that digest, migration compatibility with old and new code running side by side, and a recovery plan. An application rollback does not undo data changes.\n\
3. **Ask first.** Raise an Inbox Ask naming the exact traffic fraction, window, success metrics and stop rule.\n\
4. **Canary against control.** Compare latency, error rate, saturation and key user paths with an unaffected control over the same window. Too few samples is not a pass.\n\
5. **Stop rule.** On a regression or insufficient data, stop. Expansion and rollback are each separately authorized steps, never automatic.\n\
6. **Expand in stages** with a fresh comparison at each step, keeping the previous version ready.\n\
7. **Verify live.** The deployed digest matches, the user path works and monitors stay green over a sustained window; a green CI run alone proves none of it.\n\n\
Report the version and digest, each fraction with its time, metrics against control, every decision and who approved it.",
    },
    WorkflowGuide {
        id: "devops.incident-sre",
        title: "Production incident and SRE recovery",
        scope: GuideScope::Project,
        when: "Handling a production outage, its recovery and a blameless postmortem",
        keywords: &["production outage", "service outage", "regional outage", "partial outage", "incident commander", "incident response", "major incident", "postmortem", "post mortem", "blameless", "sev1", "sev2", "sre", "oncall", "degraded service"],
        veto_terms: &["security incident", "security breach", "data breach", "forensic", "malware", "ransomware", "phishing", "intrusion", "compromised", "account compromise", "credential stuffing"],
        body: "## Production incident and SRE recovery\n\
1. **Triage.** Deduplicate alerts, open one incident and name a commander; others take scribe, comms and investigation.\n\
2. **Bound the impact** by service, region, cohort and time, compared with unaffected controls. Note when it started, not only when it was noticed.\n\
3. **Mitigate small and reversible.** Propose the smallest reversible step (rollback, flag off, failover, scale) as an Inbox Ask with target, expected effect and undo. One owner per change.\n\
4. **Recovery means sustained.** Verify it through monitors and a real user path over a window before resolving. Acknowledged is not resolved, and green CI is not recovery.\n\
5. **Communicate** only the permitted impact to Support and customers, never raw logs or customer records.\n\
6. **Blameless postmortem.** Impact, timeline, contributing factors, what went well and the unknowns. Keep each cause's hypothesis, supporting signal and counterexample.\n\
7. **Follow-ups.** Deduplicated Tasks, each with an owner, due date and proof of done.\n\n\
Reuse evidence only for the same window and service, and label inference apart from observation.",
    },
    WorkflowGuide {
        id: "devops.infra-db",
        title: "Infrastructure, cluster and DB changes",
        scope: GuideScope::Project,
        when: "Changing infrastructure, Kubernetes resources or a production database",
        keywords: &["terraform", "terraform plan", "opentofu", "kubernetes", "k8s", "helm", "kubectl", "infrastructure change", "production database", "database restore", "backup restore", "replica lag", "namespace"],
        veto_terms: &[],
        body: "## Infrastructure, cluster and DB changes\n\
1. **Pin the target.** Name the account, project, cluster, namespace, resource and version in every step; the wrong context is the most common failure.\n\
2. **Desired against live.** Compare Terraform, OpenTofu or Helm desired state with the observed live state, policy results and recent drift. A plan is not deployed state.\n\
3. **Data safety.** Before a migration or destructive change, confirm a recent backup and a tested restore, replica lag, lock impact and whether old code runs on the new schema.\n\
4. **Redacted plan.** Attach the plan with secrets redacted, and its hash; drift or a new plan invalidates the approval.\n\
5. **Ask before** any destructive or production change, naming the target, exact change, expected impact and recovery.\n\
6. **Apply serially** per target; independent read-only checks may run in parallel.\n\
7. **Verify convergence.** Live matches desired, health checks pass, nothing restarts in a loop and lag has recovered.\n\n\
Hand off the target, plan hash, approval, applied revision, convergence proof and any manual follow-up with its owner.",
    },
    WorkflowGuide {
        id: "devops.finops-deps",
        title: "Cloud costs and dependency upgrades",
        scope: GuideScope::Project,
        when: "Reviewing a cloud bill or upgrading dependencies across major versions",
        keywords: &["finops", "cloud cost", "cloud bill", "cloud spend", "cost anomaly", "reserved instance", "dependency upgrade", "dependency bump", "major version upgrade", "lockfile", "dependabot", "renovate"],
        veto_terms: &[],
        body: "## Cloud costs and dependency upgrades\n\
**Cost review**\n\
1. Align the periods, currency, cost basis (amortized or cash), credits and data completeness before comparing anything.\n\
2. Separate rate from usage: a price change, a new resource and more traffic need different fixes.\n\
3. Attribute by account, service and tag, and show untagged spend as its own line.\n\
4. Label estimated exposure and missing data plainly; a partial month is not a trend.\n\
5. Recommend, never resize automatically: each change gets a Task, an owner and an expected saving to verify next period.\n\n\
**Dependency upgrades**\n\
1. Group compatible minor and patch updates; isolate each major version in its own change with its changelog and migration notes.\n\
2. Read advisories for the versions you leave and the ones you take, noting reachability when known.\n\
3. Route code changes to Tasks with the exact lockfile diff.\n\
4. Compare API assertions in approved staging only: no imported scripts, secret output or replays of unsafe requests.\n\
5. Land with the usual review and checks, then verify the deployed lockfile digest.",
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow_guides::{match_in, shipped, validate_guides, BODY_MOST};

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    /// The G1 guide a project's turn is cued, if any: weighed over the G1
    /// packs alone, so a later wave's guides never change the answer.
    fn cued(query: &str) -> Option<&'static str> {
        match_in(&crate::workflow_guides::packs::g1(), query, false, &never).map(|g| g.id)
    }

    /// Whether only `id` of the G1 packs fits `query`, and never at Home.
    fn only(query: &str, id: &str) -> bool {
        let g1 = crate::workflow_guides::packs::g1();
        match_in(&g1, query, false, &|g: &WorkflowGuide| g.id == id).is_none() && match_in(&g1, query, true, &never).is_none()
    }

    const FITS: &[(&str, &str)] = &[
        ("Land this stack of stacked PRs in PR merge order without stale approvals", "devops.pr-batch"),
        ("Batch the dependent pull requests through the merge queue", "devops.pr-batch"),
        ("Start a canary rollout of v2.4 to 5% of production traffic", "devops.release-canary"),
        ("Plan the staged rollout and rollback for the release candidate", "devops.release-canary"),
        ("Production outage in eu-west: who is incident commander?", "devops.incident-sre"),
        ("Write the blameless postmortem for yesterday's sev1", "devops.incident-sre"),
        ("Run terraform plan for the new namespace and the replica lag alarms", "devops.infra-db"),
        ("Upgrade the Helm chart on the Kubernetes cluster", "devops.infra-db"),
        ("Our cloud bill jumped: find the cost anomaly", "devops.finops-deps"),
        ("Group the dependabot PRs into one dependency upgrade and refresh the lockfile", "devops.finops-deps"),
        // Guides G1 Review 2 P2-1: a precise phrase restored.
        ("Review the terraform plan before apply", "devops.infra-db"),
    ];

    #[test]
    fn the_pack_is_valid_project_scoped_and_shipped() {
        assert_eq!(validate_guides(GUIDES), Ok(()));
        assert_eq!(GUIDES.len(), 5);
        for g in GUIDES {
            assert!(g.id.starts_with("devops."), "{}", g.id);
            assert_eq!(g.scope, GuideScope::Project, "{}", g.id);
            assert!((950..=1850).contains(&g.body.len()) && g.body.len() <= BODY_MOST, "{}: {} bytes", g.id, g.body.len());
            assert!(shipped().contains(g), "{} ships", g.id);
        }
    }

    #[test]
    fn each_guide_is_cued_by_its_own_work_alone_and_never_at_home() {
        for g in GUIDES {
            assert!(FITS.iter().any(|(_, id)| *id == g.id), "{} has a positive trigger", g.id);
        }
        for (query, id) in FITS {
            assert_eq!(cued(query), Some(*id), "{query}");
            assert!(only(query, id), "only {id}, never at Home: {query}");
            assert!(match_in(shipped(), query, false, &never).is_some(), "shipped: {query}");
        }
    }

    /// A security incident is the security pack's, never an SRE outage's;
    /// one word of delivery work alone, or a word code shares, cues nothing.
    #[test]
    fn a_security_incident_and_one_word_of_ops_stay_out() {
        assert_eq!(match_in(GUIDES, "Security incident postmortem for the data breach", false, &never), None);
        for query in ["We have a security incident and a partial outage", "Malware on a build server caused an outage; open the incident", "Phishing compromise of an admin account: we need an incident commander", "Ransomware took the file server down: production outage"] {
            assert!(cued(query).is_none_or(|id| id.starts_with("cyber.")), "{query}: {:?}", cued(query));
        }
        for quiet in [
            "Roll back my last commit",
            "Add a namespace to this Rust module",
            "Fix the incident list rendering",
            "Deploy the hub to staging",
            "Merge it once CI is green",
            "Bump serde and rerun the tests",
            "The merge order of the config layers is wrong",
            "Write a batch merge for the CSV rows",
            "Write the What's New copy: the sidebar got a major upgrade",
            "D3: let us talk about the error budget. Give two short suggestions.",
        ] {
            assert_eq!(cued(quiet), None, "{quiet}");
        }
    }
}
