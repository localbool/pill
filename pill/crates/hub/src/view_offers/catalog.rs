//! The reviewed workflow-fit catalog a View offer is earned against: local
//! records, each a workflow family and one candidate in it, the stock
//! templates that would serve it, the contracts it reads, the signals that
//! fit it and the terms that rule it out, and the workflow guide behind it.
//!
//! A record with no templates is admitted all the same (zero-View
//! admission): its guide is there to read, and it never earns a View offer.
//! The built-in catalog is one such record per shipped workflow guide
//! until stock Views land ([`crate::stock_views::STOCK_VIEWS`] ships
//! empty): an offer is earned only for a template the stock registry holds.

use std::sync::OnceLock;

use pill_proto::view_offers::VIEW_OFFER_VOLUME_THRESHOLD_DEFAULT;

use crate::workflow_guides::{GuideScope, WorkflowGuide};

/// Which sidebars a record fits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FitScope {
    Project,
    Home,
    Both,
}

impl FitScope {
    pub fn fits(self, home: bool) -> bool {
        match self {
            FitScope::Project => !home,
            FitScope::Home => home,
            FitScope::Both => true,
        }
    }
}

impl From<GuideScope> for FitScope {
    fn from(scope: GuideScope) -> FitScope {
        match scope {
            GuideScope::Project => FitScope::Project,
            GuideScope::Home => FitScope::Home,
            GuideScope::Both => FitScope::Both,
        }
    }
}

/// The signals that fit a record: words of its work, markers and file
/// extensions.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FitSignals {
    /// Words and phrases of the work (lower case).
    pub intent_terms: Vec<String>,
    /// Authorized repository or folder markers.
    pub markers: Vec<String>,
    /// File extensions, without the dot.
    pub extensions: Vec<String>,
}

/// One reviewed record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkflowFit {
    pub id: String,
    pub scope: FitScope,
    pub workflow_family: String,
    pub candidate_family: String,
    /// Stock template ids, best first; empty: guide only, never a View.
    pub templates: Vec<String>,
    /// Contracts its template reads.
    pub contracts: Vec<String>,
    pub signals: FitSignals,
    /// Terms that rule it out, whatever else is said.
    pub exclude: Vec<String>,
    /// Distinct actionable records that count as volume.
    pub volume_threshold: u32,
    /// Its template works from Pill's own store before any connection.
    pub local_fallback: bool,
    pub guide_id: String,
    pub guide_sha256: String,
    /// The one reason it is offered, in plain words.
    pub reason: String,
    /// What its sample shows, in a few words.
    pub sample_summary: String,
}

/// A shipped guide as a guide-only record: its family the guide's niche
/// (the part of its id before the first `.`), its candidate the guide.
pub fn guide_only(guide: &WorkflowGuide) -> WorkflowFit {
    let family = guide.id.split('.').next().unwrap_or(guide.id).to_owned();
    WorkflowFit {
        id: format!("guide:{}", guide.id),
        scope: guide.scope.into(),
        workflow_family: family,
        candidate_family: guide.id.to_owned(),
        templates: Vec::new(),
        contracts: Vec::new(),
        signals: FitSignals { intent_terms: guide.keywords.iter().map(|k| k.to_ascii_lowercase()).collect(), markers: Vec::new(), extensions: Vec::new() },
        exclude: guide.veto_terms.iter().map(|t| t.to_ascii_lowercase()).collect(),
        volume_threshold: VIEW_OFFER_VOLUME_THRESHOLD_DEFAULT,
        local_fallback: false,
        guide_id: guide.id.to_owned(),
        guide_sha256: crate::workflow_guides::sha256(guide),
        reason: guide.when.to_owned(),
        sample_summary: String::new(),
    }
}

/// The hub's own catalog: one guide-only record per shipped guide.
pub fn built_in() -> &'static [WorkflowFit] {
    static BUILT_IN: OnceLock<Vec<WorkflowFit>> = OnceLock::new();
    BUILT_IN.get_or_init(|| crate::workflow_guides::shipped().iter().map(guide_only).collect())
}

/// The templates and contracts a catalog serves one workflow guide with,
/// each once, in catalog order: what `workflow_match` names for it.
pub fn served_by(catalog: &[WorkflowFit], guide_id: &str) -> (Vec<String>, Vec<String>) {
    let (mut templates, mut contracts): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    for fit in catalog.iter().filter(|fit| fit.guide_id == guide_id) {
        for template in &fit.templates {
            if !templates.contains(template) {
                templates.push(template.clone());
            }
        }
        for contract in &fit.contracts {
            if !contracts.contains(contract) {
                contracts.push(contract.clone());
            }
        }
    }
    (templates, contracts)
}

/// Refused where a record is malformed: an id, a family or a candidate
/// empty, two records of one id, or a threshold of zero.
pub fn validate(catalog: &[WorkflowFit]) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for fit in catalog {
        if fit.id.is_empty() || fit.workflow_family.is_empty() || fit.candidate_family.is_empty() {
            return Err(format!("`{}`: an id, a workflow family and a candidate family", fit.id));
        }
        if fit.candidate_family == super::store::WHOLE_WORKFLOW {
            return Err(format!("`{}`: `{}` is no candidate family", fit.id, super::store::WHOLE_WORKFLOW));
        }
        if fit.volume_threshold == 0 {
            return Err(format!("`{}`: a volume threshold of at least 1", fit.id));
        }
        if !seen.insert(fit.id.as_str()) {
            return Err(format!("`{}` is in the catalog twice", fit.id));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_built_in_catalog_is_one_guide_only_record_per_shipped_guide() {
        let catalog = built_in();
        assert_eq!(catalog.len(), crate::workflow_guides::shipped().len());
        validate(catalog).unwrap();
        for fit in catalog {
            assert!(fit.templates.is_empty(), "{}: guide only until stock Views land", fit.id);
            assert!(fit.guide_sha256.starts_with("sha256:"), "{}", fit.guide_sha256);
            assert!(!fit.signals.intent_terms.is_empty(), "{}", fit.id);
            assert!(fit.candidate_family.starts_with(&fit.workflow_family), "{}", fit.id);
        }
    }

    #[test]
    fn a_guide_is_served_with_its_records_templates_and_contracts_once_each() {
        let guide = &crate::workflow_guides::shipped()[0];
        let base = guide_only(guide);
        assert_eq!(served_by(built_in(), guide.id), (vec![], vec![]), "guide only until stock Views land");
        let one = WorkflowFit { id: "a".into(), templates: vec!["finance.budget".into()], contracts: vec!["finance.transactions@1".into()], ..base.clone() };
        let two = WorkflowFit { id: "b".into(), templates: vec!["finance.budget".into(), "finance.cash".into()], contracts: vec!["finance.transactions@1".into()], ..base.clone() };
        let other = WorkflowFit { id: "c".into(), guide_id: "elsewhere".into(), templates: vec!["x.y".into()], ..base };
        assert_eq!(served_by(&[one, two, other], guide.id), (vec!["finance.budget".to_owned(), "finance.cash".to_owned()], vec!["finance.transactions@1".to_owned()]));
    }

    #[test]
    fn a_malformed_catalog_is_refused() {
        let fit = guide_only(&crate::workflow_guides::shipped()[0]);
        assert!(validate(&[fit.clone(), fit.clone()]).unwrap_err().contains("twice"));
        assert!(validate(&[WorkflowFit { volume_threshold: 0, ..fit.clone() }]).is_err());
        assert!(validate(&[WorkflowFit { candidate_family: "*".into(), ..fit }]).is_err());
    }
}
