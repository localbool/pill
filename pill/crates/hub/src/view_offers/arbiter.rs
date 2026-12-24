//! The deterministic arbiter of a View offer: given one moment's coarse
//! evidence for a member and a scope, the reviewed catalog, what the stock
//! registry ships and what the scope already holds, at most one candidate
//! earns a card, for one reason, or the answer is quiet.
//!
//! - **Scoring**, per candidate, each signal class counted at most once:
//!   concrete intent `+4`, an active Outcome `+3` (never when it says the
//!   same as the intent), a usable contract `+3` (local authorized metadata
//!   only, never a provider asked), a registered marker `+2`, a recurring
//!   or ongoing need `+2` (two distinct episodes in thirty days, or an
//!   explicit cadence or continuing watch), volume `+2` (the entry's
//!   threshold of distinct actionable records crossed), an extension
//!   cluster `+1`. The need signals (recurring, volume) count only for a
//!   candidate something specific fits already.
//! - **Qualification**: a score of at least 6, at least two independent
//!   facts, an intent or an Outcome among them, and a need signal.
//! - **Ambiguity**: the top candidate leads the runner-up by at least 2,
//!   or nothing is said.
//! - **Vetoes**, beating any score: an exclusion term, an unresolved or
//!   archived scope, no viable path (no template the registry ships, or
//!   neither a usable contract nor a local fallback), Pill's own answer
//!   already sufficing, an `outcome_propose` pending, work already there
//!   (a View of the template, or one reading its contracts), or the
//!   member's own quieting of the clear winner's family (`quieted`). The
//!   margin is taken before it, over quieted fits too, so quieting one of
//!   two tied fits never promotes the other.

use std::collections::BTreeMap;

use pill_proto::view_offers::{
    ViewOfferMoment, ViewOfferSignals, ViewOfferTrigger, VIEW_OFFER_MARGIN, VIEW_OFFER_QUALIFY_FACTS, VIEW_OFFER_QUALIFY_SCORE, VIEW_OFFER_WEIGHT_CONTRACT, VIEW_OFFER_WEIGHT_EXTENSIONS, VIEW_OFFER_WEIGHT_INTENT,
    VIEW_OFFER_WEIGHT_MARKER, VIEW_OFFER_WEIGHT_OUTCOME, VIEW_OFFER_WEIGHT_RECURRING, VIEW_OFFER_WEIGHT_VOLUME,
};
use sha2::{Digest, Sha256};

use super::catalog::WorkflowFit;

/// One moment's question, as the arbiter weighs it.
#[derive(Clone, Debug)]
pub struct Moment<'a> {
    pub moment: ViewOfferMoment,
    pub trigger: Option<ViewOfferTrigger>,
    /// Home's sidebar (`Some(true)`), a project's (`Some(false)`), or
    /// unresolved (`None`).
    pub home: Option<bool>,
    pub signals: &'a ViewOfferSignals,
}

/// A View already in the scope (pinned, drafted or archived).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PresentView {
    pub template_id: Option<String>,
    pub contracts: Vec<String>,
}

/// What the scope holds now, read from the record.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Live {
    /// The project (or the moment's thread) is archived.
    pub archived: bool,
    /// An `outcome_propose` waits on its answer in the scope.
    pub pending_outcome_propose: bool,
    pub views: Vec<PresentView>,
}

/// One candidate's tally.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tally {
    pub score: u32,
    pub facts: u32,
    pub intent: bool,
    pub outcome: bool,
    pub contract: bool,
    pub marker: bool,
    pub recurring: bool,
    pub volume: bool,
    pub extensions: bool,
}

impl Tally {
    /// Whether it earns a card on its own (before the ambiguity gate).
    pub fn qualifies(&self) -> bool {
        self.score >= VIEW_OFFER_QUALIFY_SCORE && self.facts >= VIEW_OFFER_QUALIFY_FACTS && (self.intent || self.outcome) && (self.recurring || self.volume)
    }
}

/// What the arbiter decided.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict<'a> {
    Earned { fit: &'a WorkflowFit, template_id: String, tally: Tally, fingerprint: String },
    Quiet(&'static str),
}

/// Text as terms are matched in it: lower case, every run of anything but
/// letters and digits one space, padded with a space each side.
pub fn normalized(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push(' ');
    for c in text.chars() {
        if c.is_alphanumeric() {
            out.extend(c.to_lowercase());
        } else if !out.ends_with(' ') {
            out.push(' ');
        }
    }
    if !out.ends_with(' ') {
        out.push(' ');
    }
    out
}

/// Whether a term (a word or a phrase) is said, whole, in normalized text.
fn says(text: &str, term: &str) -> bool {
    let term = normalized(term);
    !term.trim().is_empty() && text.contains(&term)
}

fn same_word(a: &str, b: &str) -> bool {
    a.trim().trim_start_matches('.').eq_ignore_ascii_case(b.trim().trim_start_matches('.'))
}

/// A bucket of episodes: 0, 1, 2-3, 4-7, 8 and more.
fn episodes_bucket(n: u32) -> u8 {
    match n {
        0 => 0,
        1 => 1,
        2..=3 => 2,
        4..=7 => 3,
        _ => 4,
    }
}

/// A bucket of records against a threshold: none, under it, at it, twice
/// it, four times it.
fn records_bucket(n: u32, threshold: u32) -> u8 {
    let t = threshold.max(1);
    match n {
        0 => 0,
        n if n < t => 1,
        n if n < t.saturating_mul(2) => 2,
        n if n < t.saturating_mul(4) => 3,
        _ => 4,
    }
}

/// A candidate's tally against the evidence.
pub fn tally(fit: &WorkflowFit, signals: &ViewOfferSignals) -> Tally {
    let intent_text = signals.intent.as_deref().map(normalized).unwrap_or_default();
    let outcome_text = signals.outcome.as_deref().map(normalized).unwrap_or_default();
    let fits = |text: &str| !text.trim().is_empty() && fit.signals.intent_terms.iter().any(|term| says(text, term));
    let intent = fits(&intent_text);
    // The same words said as the intent and as the Outcome are one fact.
    let outcome = intent_text.trim() != outcome_text.trim() && fits(&outcome_text);
    let contract = fit.contracts.iter().any(|c| signals.usable_contracts.iter().any(|u| u == c));
    let marker = fit.signals.markers.iter().any(|m| signals.markers.iter().any(|s| same_word(m, s)));
    let extensions = fit.signals.extensions.iter().any(|e| signals.extensions.iter().any(|s| same_word(e, s)));
    let specific = intent || outcome || contract || marker || extensions;
    let recurring = specific && (signals.episodes_30d >= 2 || signals.explicit_cadence);
    let volume = specific && signals.actionable_records >= fit.volume_threshold;
    let classes = [
        (intent, VIEW_OFFER_WEIGHT_INTENT),
        (outcome, VIEW_OFFER_WEIGHT_OUTCOME),
        (contract, VIEW_OFFER_WEIGHT_CONTRACT),
        (marker, VIEW_OFFER_WEIGHT_MARKER),
        (recurring, VIEW_OFFER_WEIGHT_RECURRING),
        (volume, VIEW_OFFER_WEIGHT_VOLUME),
        (extensions, VIEW_OFFER_WEIGHT_EXTENSIONS),
    ];
    let score: u32 = classes.iter().filter(|(hit, _)| *hit).map(|(_, w)| w).sum();
    let facts = classes.iter().filter(|(hit, _)| *hit).count() as u32;
    Tally { score, facts, intent, outcome, contract, marker, recurring, volume, extensions }
}

/// A candidate's evidence fingerprint: SHA-256 hex of its signal classes,
/// the catalog's own names it matched and bucketed counts. Never the
/// member's words, a filename or a record: only what the catalog itself
/// names, and whether each class was there.
pub fn fingerprint(fit: &WorkflowFit, signals: &ViewOfferSignals, tally: &Tally) -> String {
    let mut contracts: Vec<&str> = fit.contracts.iter().filter(|c| signals.usable_contracts.iter().any(|u| u == *c)).map(String::as_str).collect();
    contracts.sort_unstable();
    let mut markers: Vec<&str> = fit.signals.markers.iter().filter(|m| signals.markers.iter().any(|s| same_word(m, s))).map(String::as_str).collect();
    markers.sort_unstable();
    let mut extensions: Vec<&str> = fit.signals.extensions.iter().filter(|e| signals.extensions.iter().any(|s| same_word(e, s))).map(String::as_str).collect();
    extensions.sort_unstable();
    let canonical = format!(
        "v1|fit={}|intent={}|outcome={}|contracts={}|markers={}|extensions={}|episodes={}|cadence={}|records={}",
        fit.id,
        u8::from(tally.intent),
        u8::from(tally.outcome),
        contracts.join(","),
        markers.join(","),
        extensions.join(","),
        episodes_bucket(signals.episodes_30d),
        u8::from(signals.explicit_cadence),
        records_bucket(signals.actionable_records, fit.volume_threshold),
    );
    Sha256::digest(canonical.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether an exclusion term of the candidate is said.
fn excluded(fit: &WorkflowFit, signals: &ViewOfferSignals) -> bool {
    let texts: Vec<String> = [signals.intent.as_deref(), signals.outcome.as_deref()].into_iter().flatten().map(normalized).collect();
    fit.exclude.iter().any(|term| texts.iter().any(|text| says(text, term)))
}

/// The template a candidate would be served by: its first one the
/// registry ships for this sidebar. None: no viable path.
fn viable_template(fit: &WorkflowFit, signals: &ViewOfferSignals, home: bool, ships: &dyn Fn(&str, bool) -> bool) -> Option<String> {
    let reachable = fit.contracts.is_empty() || fit.local_fallback || fit.contracts.iter().any(|c| signals.usable_contracts.iter().any(|u| u == c));
    if !reachable {
        return None;
    }
    fit.templates.iter().find(|t| ships(t, home)).cloned()
}

/// Whether work the candidate would make is already in the scope.
fn already_there(fit: &WorkflowFit, live: &Live) -> bool {
    live.views.iter().any(|view| view.template_id.as_ref().is_some_and(|t| fit.templates.contains(t)) || view.contracts.iter().any(|c| fit.contracts.contains(c)))
}

/// The arbiter. `ships(template, home)`: whether the stock registry ships
/// a template for that sidebar. `quieted(fit, fingerprint)`: whether the
/// member quieted the candidate's family (dismissed, its workflow
/// dismissed, or `Not now` holding), asked of the clear winner alone once
/// the gates and the margin are past.
pub fn arbitrate<'a>(catalog: &'a [WorkflowFit], moment: &Moment<'_>, live: &Live, ships: &dyn Fn(&str, bool) -> bool, quieted: &dyn Fn(&WorkflowFit, &str) -> bool) -> Verdict<'a> {
    let Some(home) = moment.home else { return Verdict::Quiet("unresolved_scope") };
    if live.archived {
        return Verdict::Quiet("archived");
    }
    if moment.signals.native_sufficiency.is_some() {
        return Verdict::Quiet("native_sufficient");
    }
    if live.pending_outcome_propose {
        return Verdict::Quiet("outcome_propose_pending");
    }
    match moment.moment {
        // A name alone, a draft, an unsent message or a canceled setup.
        ViewOfferMoment::CreationOrIdeation if !moment.signals.committed => return Verdict::Quiet("not_committed"),
        ViewOfferMoment::LaterPause if moment.trigger.is_none() => return Verdict::Quiet("no_trigger"),
        _ => {}
    }
    // Each candidate family's best record, vetoes first.
    let mut best: BTreeMap<(&str, &str), (&WorkflowFit, String, Tally, String)> = BTreeMap::new();
    for fit in catalog {
        if !fit.scope.fits(home) || excluded(fit, moment.signals) || already_there(fit, live) {
            continue;
        }
        let Some(template) = viable_template(fit, moment.signals, home, ships) else { continue };
        let tally = tally(fit, moment.signals);
        if tally.score == 0 {
            continue;
        }
        let print = fingerprint(fit, moment.signals, &tally);
        let key = (fit.workflow_family.as_str(), fit.candidate_family.as_str());
        let better = best.get(&key).is_none_or(|(held, _, t, _)| tally.score > t.score || (tally.score == t.score && fit.id < held.id));
        if better {
            best.insert(key, (fit, template, tally, print));
        }
    }
    let mut ranked: Vec<(&WorkflowFit, String, Tally, String)> = best.into_values().collect();
    ranked.sort_by(|a, b| b.2.score.cmp(&a.2.score).then_with(|| a.0.id.cmp(&b.0.id)));
    let mut ranked = ranked.into_iter();
    let Some((fit, template_id, tally, fingerprint)) = ranked.next() else { return Verdict::Quiet("no_fit") };
    if !tally.qualifies() {
        return Verdict::Quiet("not_earned");
    }
    // The margin is over every fit no veto ruled out, the member's quieted
    // ones too: quieting one of two tied fits never makes the other clear.
    if let Some((_, _, runner_up, _)) = ranked.next() {
        if tally.score < runner_up.score + VIEW_OFFER_MARGIN {
            return Verdict::Quiet("ambiguous");
        }
    }
    // Only then the clear winner's own quieting: never passed to the next.
    if quieted(fit, &fingerprint) {
        return Verdict::Quiet("quieted");
    }
    Verdict::Earned { fit, template_id, tally, fingerprint }
}

#[cfg(test)]
mod tests {
    use super::super::catalog::{FitScope, FitSignals};
    use super::*;

    fn fit(id: &str, family: &str, candidate: &str, terms: &[&str]) -> WorkflowFit {
        WorkflowFit {
            id: id.into(),
            scope: FitScope::Both,
            workflow_family: family.into(),
            candidate_family: candidate.into(),
            templates: vec![format!("{family}.{candidate}")],
            contracts: vec!["finance.transactions@1".into()],
            signals: FitSignals { intent_terms: terms.iter().map(|t| t.to_string()).collect(), markers: vec!["ledger_csv".into()], extensions: vec!["csv".into()] },
            exclude: vec!["payroll".into()],
            volume_threshold: 25,
            local_fallback: true,
            guide_id: "acct.cash-reconcile".into(),
            guide_sha256: "sha256:00".into(),
            reason: "Spending by category, kept current".into(),
            sample_summary: "A month of sample spending".into(),
        }
    }

    fn ships(_: &str, _: bool) -> bool {
        true
    }

    fn never(_: &WorkflowFit, _: &str) -> bool {
        false
    }

    fn at<'a>(signals: &'a ViewOfferSignals) -> Moment<'a> {
        Moment { moment: ViewOfferMoment::LaterPause, trigger: Some(ViewOfferTrigger::SecondEpisode), home: Some(false), signals }
    }

    #[test]
    fn each_signal_class_counts_once_at_its_weight() {
        let budget = fit("budget", "finance", "budget", &["budget", "spending"]);
        let all = ViewOfferSignals {
            committed: true,
            intent: Some("track my spending budget".into()),
            outcome: Some("Cut monthly spending".into()),
            usable_contracts: vec!["finance.transactions@1".into(), "finance.transactions@1".into()],
            markers: vec!["LEDGER_CSV".into()],
            episodes_30d: 9,
            explicit_cadence: true,
            actionable_records: 500,
            extensions: vec![".csv".into(), "CSV".into()],
            native_sufficiency: None,
        };
        let t = tally(&budget, &all);
        assert_eq!((t.score, t.facts), (4 + 3 + 3 + 2 + 2 + 2 + 1, 7));
        // An Outcome that says the intent again is not a second fact.
        let dup = ViewOfferSignals { intent: Some("Track spending".into()), outcome: Some("track   SPENDING!".into()), ..Default::default() };
        let t = tally(&budget, &dup);
        assert!(t.intent && !t.outcome, "{t:?}");
        // Need signals alone never score a candidate nothing specific fits.
        let need_only = ViewOfferSignals { episodes_30d: 5, actionable_records: 999, ..Default::default() };
        assert_eq!(tally(&budget, &need_only).score, 0);
    }

    #[test]
    fn a_card_is_earned_only_past_every_gate() {
        let catalog = vec![fit("budget", "finance", "budget", &["budget"])];
        let live = Live::default();
        // Intent + recurring: 6, two facts, an intent, a need.
        let earned = ViewOfferSignals { intent: Some("a budget".into()), episodes_30d: 2, ..Default::default() };
        assert!(matches!(arbitrate(&catalog, &at(&earned), &live, &ships, &never), Verdict::Earned { tally: Tally { score: 6, facts: 2, .. }, .. }));
        // A connection, a marker or an Outcome alone never qualifies without a need.
        for alone in [
            ViewOfferSignals { usable_contracts: vec!["finance.transactions@1".into()], ..Default::default() },
            ViewOfferSignals { markers: vec!["ledger_csv".into()], ..Default::default() },
            ViewOfferSignals { outcome: Some("Set a budget".into()), ..Default::default() },
            ViewOfferSignals { intent: Some("a budget".into()), outcome: Some("Set a budget".into()), usable_contracts: vec!["finance.transactions@1".into()], ..Default::default() },
        ] {
            assert_eq!(arbitrate(&catalog, &at(&alone), &live, &ships, &never), Verdict::Quiet("not_earned"), "{alone:?}");
        }
        // Retries are not episodes: one episode is no recurring need.
        let once = ViewOfferSignals { intent: Some("a budget".into()), episodes_30d: 1, usable_contracts: vec!["finance.transactions@1".into()], ..Default::default() };
        assert_eq!(arbitrate(&catalog, &at(&once), &live, &ships, &never), Verdict::Quiet("not_earned"));
    }

    #[test]
    fn a_tie_or_a_narrow_lead_stays_quiet_and_a_clear_one_speaks() {
        let catalog = vec![fit("budget", "finance", "budget", &["spending"]), fit("invoices", "finance", "invoices", &["spending"])];
        let even = ViewOfferSignals { intent: Some("spending".into()), episodes_30d: 3, ..Default::default() };
        assert_eq!(arbitrate(&catalog, &at(&even), &Live::default(), &ships, &never), Verdict::Quiet("ambiguous"));
        // One point ahead (an extension) is still too close.
        let mut narrow = catalog.clone();
        narrow[1].signals.extensions = vec!["pdf".into()];
        let one = ViewOfferSignals { extensions: vec!["csv".into()], ..even.clone() };
        assert_eq!(arbitrate(&narrow, &at(&one), &Live::default(), &ships, &never), Verdict::Quiet("ambiguous"));
        // Two ahead (a marker) wins.
        narrow[1].signals.markers = vec![];
        let two = ViewOfferSignals { markers: vec!["ledger_csv".into()], ..even };
        let Verdict::Earned { fit, .. } = arbitrate(&narrow, &at(&two), &Live::default(), &ships, &never) else { panic!() };
        assert_eq!(fit.id, "budget");
        // Quieting one of two tied fits never makes the other clear (P2-4).
        let even = ViewOfferSignals { intent: Some("spending".into()), episodes_30d: 3, ..Default::default() };
        let budget_quieted = |fit: &WorkflowFit, _: &str| fit.candidate_family == "budget";
        assert_eq!(arbitrate(&catalog, &at(&even), &Live::default(), &ships, &budget_quieted), Verdict::Quiet("ambiguous"));
        // Nor does quieting a clear winner pass the card to the runner-up.
        assert_eq!(arbitrate(&narrow, &at(&two), &Live::default(), &ships, &budget_quieted), Verdict::Quiet("quieted"));
        // Records of one candidate family are one candidate, the best of them.
        let mut twins = catalog.clone();
        twins[1].candidate_family = "budget".into();
        let even = ViewOfferSignals { intent: Some("spending".into()), episodes_30d: 3, ..Default::default() };
        assert!(matches!(arbitrate(&twins, &at(&even), &Live::default(), &ships, &never), Verdict::Earned { .. }));
    }

    #[test]
    fn every_veto_beats_any_score() {
        let catalog = vec![fit("budget", "finance", "budget", &["budget"])];
        let strong = ViewOfferSignals {
            committed: true,
            intent: Some("budget".into()),
            outcome: Some("Budget for the year".into()),
            usable_contracts: vec!["finance.transactions@1".into()],
            episodes_30d: 4,
            actionable_records: 100,
            ..Default::default()
        };
        let live = Live::default();
        assert!(matches!(arbitrate(&catalog, &at(&strong), &live, &ships, &never), Verdict::Earned { .. }));
        let quiet = |m: &Moment<'_>, live: &Live, ships: &dyn Fn(&str, bool) -> bool| arbitrate(&catalog, m, live, ships, &never);
        assert_eq!(quiet(&Moment { home: None, ..at(&strong) }, &live, &ships), Verdict::Quiet("unresolved_scope"));
        assert_eq!(quiet(&at(&strong), &Live { archived: true, ..Live::default() }, &ships), Verdict::Quiet("archived"));
        assert_eq!(quiet(&at(&strong), &Live { pending_outcome_propose: true, ..Live::default() }, &ships), Verdict::Quiet("outcome_propose_pending"));
        let native = ViewOfferSignals { native_sufficiency: Some(pill_proto::view_offers::ViewOfferNativeSufficiency::OneOffLookup), ..strong.clone() };
        assert_eq!(quiet(&at(&native), &live, &ships), Verdict::Quiet("native_sufficient"));
        let excluded = ViewOfferSignals { intent: Some("budget for payroll".into()), ..strong.clone() };
        assert_eq!(quiet(&at(&excluded), &live, &ships), Verdict::Quiet("no_fit"));
        assert_eq!(quiet(&at(&strong), &live, &|_, _| false), Verdict::Quiet("no_fit"), "no template the registry ships");
        let present = Live { views: vec![PresentView { template_id: None, contracts: vec!["finance.transactions@1".into()] }], ..Live::default() };
        assert_eq!(quiet(&at(&strong), &present, &ships), Verdict::Quiet("no_fit"), "an equivalent View is there");
        let pinned = Live { views: vec![PresentView { template_id: Some("finance.budget".into()), contracts: vec![] }], ..Live::default() };
        assert_eq!(quiet(&at(&strong), &pinned, &ships), Verdict::Quiet("no_fit"));
        assert_eq!(arbitrate(&catalog, &at(&strong), &live, &ships, &|_, _| true), Verdict::Quiet("quieted"), "quieted by the member");
        // Zero-View admission: a guide-only record never earns a card.
        let guide_only = vec![WorkflowFit { templates: vec![], ..catalog[0].clone() }];
        assert_eq!(arbitrate(&guide_only, &at(&strong), &live, &ships, &never), Verdict::Quiet("no_fit"));
        // No usable contract and no local fallback: no viable path.
        let unreachable = vec![WorkflowFit { local_fallback: false, ..catalog[0].clone() }];
        let unconnected = ViewOfferSignals { usable_contracts: vec![], ..strong.clone() };
        assert_eq!(arbitrate(&unreachable, &at(&unconnected), &live, &ships, &never), Verdict::Quiet("no_fit"));
        // A project's record never on Home.
        let project_only = vec![WorkflowFit { scope: FitScope::Project, ..catalog[0].clone() }];
        assert_eq!(arbitrate(&project_only, &Moment { home: Some(true), ..at(&strong) }, &live, &ships, &never), Verdict::Quiet("no_fit"));
    }

    #[test]
    fn both_moments_have_their_own_preconditions() {
        let catalog = vec![fit("budget", "finance", "budget", &["budget"])];
        let said = ViewOfferSignals { intent: Some("a monthly budget".into()), explicit_cadence: true, ..Default::default() };
        let first = |signals: &ViewOfferSignals| arbitrate(&catalog, &Moment { moment: ViewOfferMoment::CreationOrIdeation, trigger: None, home: Some(false), signals }, &Live::default(), &ships, &never);
        assert_eq!(first(&said), Verdict::Quiet("not_committed"), "a draft or a canceled setup");
        assert!(matches!(first(&ViewOfferSignals { committed: true, ..said.clone() }), Verdict::Earned { .. }));
        // A name alone: nothing concrete to fit.
        assert_eq!(first(&ViewOfferSignals { committed: true, intent: Some("Q3".into()), ..Default::default() }), Verdict::Quiet("no_fit"));
        let later = Moment { trigger: None, ..at(&said) };
        assert_eq!(arbitrate(&catalog, &later, &Live::default(), &ships, &never), Verdict::Quiet("no_trigger"));
    }

    #[test]
    fn the_fingerprint_holds_classes_and_buckets_never_words() {
        let budget = fit("budget", "finance", "budget", &["budget"]);
        let a = ViewOfferSignals { intent: Some("my budget for Acme Corp".into()), actionable_records: 30, episodes_30d: 2, ..Default::default() };
        let b = ViewOfferSignals { intent: Some("the budget for Initech".into()), actionable_records: 40, episodes_30d: 3, ..Default::default() };
        let print = |s: &ViewOfferSignals| fingerprint(&budget, s, &tally(&budget, s));
        assert_eq!(print(&a), print(&b), "the same classes and buckets are the same evidence");
        assert_eq!(print(&a).len(), 64);
        let more = ViewOfferSignals { actionable_records: 60, ..a.clone() };
        assert_ne!(print(&a), print(&more), "twice the threshold is materially new");
        let connected = ViewOfferSignals { usable_contracts: vec!["finance.transactions@1".into()], ..a.clone() };
        assert_ne!(print(&a), print(&connected));
        // A contract the catalog does not name never reaches it.
        let other = ViewOfferSignals { usable_contracts: vec!["mail.messages@1".into()], ..a.clone() };
        assert_eq!(print(&a), print(&other));
    }
}
