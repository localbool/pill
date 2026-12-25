//! Which threads a usage read through the events keeps, and the outcome
//! each one's usage is told under.
//!
//! The rollups hold no thread: a dashboard filtered or split by thread or
//! outcome is read from the events ([`super::read`]), each event kept or
//! not by its `thread` column. What that takes is worked out here, from the
//! record's rows as one read of it gave them ([`Links`]), so it is the same
//! for a thread's tool, the member's screen and the hub's socket:
//!
//! - an outcome holds the threads it names (`Thread::outcomes`) and the
//!   threads that claimed one of its items, now or before (`Item::claim`,
//!   `Item::past_claims`, in any state), and those of its sub-outcomes, all
//!   the way down (a parent cycle ends where it closes);
//! - `include.threads` and `include.outcomes` are both kept to (AND), each
//!   only through what the caller sees: one it does not see, or that is not
//!   there, matches nothing, never everything;
//! - `exclude.threads` and `exclude.outcomes` are left out together (OR);
//! - for a thread caller, an event of a thread it does not see is never
//!   read, whatever the filter: only threads it sees are included, and with
//!   none included only events of those (`visible_threads`);
//! - each thread's usage is told under one outcome alone (its first named
//!   one it sees, else the least of those it claimed for), so a split by
//!   outcome adds up to the totals.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use pill_proto::usage::UsageFilter;
use pill_proto::{OutcomeId, ProjectId, ThreadId};
use sha2::{Digest, Sha256};

/// What a read through the events keeps, by the `thread` each event has.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EventScope {
    /// Only events of these threads (none with no thread); `None`, any.
    pub include_threads: Option<HashSet<String>>,
    /// Never events of these threads.
    pub exclude_threads: HashSet<String>,
    /// For a thread caller, the threads it sees: an event of any other
    /// thread is never read. `None` for the member, who sees all, and with
    /// `include_threads`, which holds none the caller does not see.
    pub visible_threads: Option<HashSet<String>>,
    /// The outcome each thread's usage is told under; a thread not here is
    /// told under none (`""`).
    pub thread_outcome: HashMap<String, String>,
    /// What the read is kept under beside its ask: a digest of all of the
    /// above, so a link that moves is never answered from an older read.
    pub fingerprint: String,
}

impl EventScope {
    /// A scope read from the filter alone, with no record to resolve an
    /// outcome through: the threads it names, and an outcome named to
    /// include matching nothing (never everything).
    pub fn of_filter_alone(filter: &UsageFilter) -> EventScope {
        let include = match (filter.include.threads.is_empty(), filter.include.outcomes.is_empty()) {
            (true, true) => None,
            (false, true) => Some(filter.include.threads.iter().cloned().collect()),
            (_, false) => Some(HashSet::new()),
        };
        // An outcome named to leave out cannot be told from here: nothing
        // is read, never everything.
        let include = if filter.exclude.outcomes.is_empty() { include } else { Some(HashSet::new()) };
        EventScope { include_threads: include, exclude_threads: exclude_threads(&filter.exclude.threads), ..EventScope::default() }.sealed()
    }

    /// Whether it keeps every event: no thread named either way and none
    /// held from the caller. A read through it is a split by thread or
    /// outcome alone, whose window before, rhythm and streak are the
    /// rollups' own.
    pub fn is_unfiltered(&self) -> bool {
        self.include_threads.is_none() && self.exclude_threads.is_empty() && self.visible_threads.is_none()
    }

    /// Whether an event of this thread (`None`: of no thread) is read.
    pub fn lets(&self, thread: Option<&str>) -> bool {
        match thread {
            Some(thread) => {
                self.visible_threads.as_ref().is_none_or(|seen| seen.contains(thread))
                    && self.include_threads.as_ref().is_none_or(|only| only.contains(thread))
                    && !self.exclude_threads.contains(thread)
            }
            None => self.include_threads.is_none(),
        }
    }

    /// Whether nothing at all is read: an include that matched nothing.
    pub fn matches_nothing(&self) -> bool {
        self.include_threads.as_ref().is_some_and(HashSet::is_empty)
    }

    /// The outcome a thread's usage is told under: `""` for none.
    pub fn outcome_of(&self, thread: Option<&str>) -> &str {
        thread.and_then(|thread| self.thread_outcome.get(thread)).map_or("", String::as_str)
    }

    /// With its fingerprint written.
    fn sealed(mut self) -> EventScope {
        self.fingerprint = self.digest();
        self
    }

    /// A digest of what it keeps: its fingerprint.
    pub fn digest(&self) -> String {
        let mut hash = Sha256::new();
        let mut set = |tag: &str, set: Option<&HashSet<String>>| {
            hash.update(tag.as_bytes());
            match set {
                None => hash.update(b"*"),
                Some(set) => {
                    let sorted: BTreeSet<&String> = set.iter().collect();
                    hash.update(sorted.len().to_le_bytes());
                    for id in sorted {
                        hash.update(id.as_bytes());
                        hash.update([0]);
                    }
                }
            }
        };
        set("i", self.include_threads.as_ref());
        set("e", Some(&self.exclude_threads));
        set("v", self.visible_threads.as_ref());
        hash.update(b"o");
        let sorted: BTreeMap<&String, &String> = self.thread_outcome.iter().collect();
        for (thread, outcome) in sorted {
            hash.update(thread.as_bytes());
            hash.update([0]);
            hash.update(outcome.as_bytes());
            hash.update([0]);
        }
        format!("{:x}", hash.finalize())
    }
}

/// What the caller sees, as the scope is resolved: by project and by
/// thread. `None` everywhere is the member's.
pub struct Seen<'a> {
    pub project: &'a dyn Fn(&ProjectId) -> bool,
    pub thread: &'a dyn Fn(&ThreadId) -> bool,
    /// The threads a thread caller sees; `None` for the member.
    pub threads: Option<&'a HashSet<ThreadId>>,
}

/// Where an outcome is: its project, and the outcome it is a part of.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutcomePlace {
    pub id: OutcomeId,
    pub project: ProjectId,
    pub parent: Option<OutcomeId>,
}

/// The record's links a scope is resolved from, as one read gave them: the
/// outcomes, the outcomes each thread names, and the threads that claimed an
/// item of an outcome, now or before, the item in any state.
#[derive(Clone, Debug, Default)]
pub struct Links {
    pub outcomes: Vec<OutcomePlace>,
    pub named: Vec<(ThreadId, Vec<OutcomeId>)>,
    pub claimed: BTreeSet<(OutcomeId, ThreadId)>,
}

#[cfg(test)]
impl Links {
    /// The links whole rows hold: what the record's own reads of them
    /// (`reads::usage_links`) are held to.
    pub fn of_rows(outcomes: &[pill_proto::Outcome], threads: &[pill_proto::Thread], items: &[pill_proto::Item]) -> Links {
        let claims = |item: &pill_proto::Item| -> Vec<ThreadId> { item.claim.iter().map(|c| c.thread.clone()).chain(item.past_claims.iter().map(|p| p.thread.clone())).collect() };
        Links {
            outcomes: outcomes.iter().map(|o| OutcomePlace { id: o.id.clone(), project: o.project.clone(), parent: o.parent.clone() }).collect(),
            named: threads.iter().filter(|t| !t.outcomes.is_empty()).map(|t| (t.id.clone(), t.outcomes.clone())).collect(),
            claimed: items.iter().filter_map(|i| i.outcome.clone().map(|o| (o, claims(i)))).flat_map(|(o, threads)| threads.into_iter().map(move |t| (o.clone(), t))).collect(),
        }
    }
}

/// The scope a filter asks for, through what the caller sees.
pub fn resolve(filter: &UsageFilter, links: &Links, seen: &Seen) -> EventScope {
    // The outcomes the caller sees, and each one's parts.
    let visible: BTreeMap<&OutcomeId, &OutcomePlace> = links.outcomes.iter().filter(|o| (seen.project)(&o.project)).map(|o| (&o.id, o)).collect();
    let mut parts: HashMap<&OutcomeId, Vec<&OutcomeId>> = HashMap::new();
    for outcome in visible.values() {
        if let Some(parent) = outcome.parent.as_ref().filter(|p| visible.contains_key(p)) {
            parts.entry(parent).or_default().push(&outcome.id);
        }
    }
    // Each thread's outcomes: those it names, then those it claimed for.
    let mut named: HashMap<&ThreadId, Vec<&OutcomeId>> = HashMap::new();
    for (thread, outcomes) in links.named.iter().filter(|(thread, _)| (seen.thread)(thread)) {
        let mut own: Vec<&OutcomeId> = Vec::new();
        for outcome in outcomes.iter().filter(|o| visible.contains_key(o)) {
            if !own.contains(&outcome) {
                own.push(outcome);
            }
        }
        if !own.is_empty() {
            named.insert(thread, own);
        }
    }
    let mut claimed: HashMap<&ThreadId, BTreeSet<&OutcomeId>> = HashMap::new();
    for (outcome, thread) in &links.claimed {
        if visible.contains_key(outcome) && (seen.thread)(thread) {
            claimed.entry(thread).or_default().insert(outcome);
        }
    }
    // Every outcome each thread is linked to: named first, then claimed.
    let mut linked: BTreeMap<&ThreadId, Vec<&OutcomeId>> = BTreeMap::new();
    for (thread, own) in &named {
        linked.insert(*thread, own.clone());
    }
    for (thread, outcomes) in &claimed {
        let all = linked.entry(*thread).or_default();
        for outcome in outcomes {
            if !all.contains(outcome) {
                all.push(*outcome);
            }
        }
    }

    let wanted = subtree(&filter.include.outcomes, &visible, &parts);
    let by_thread: Option<HashSet<String>> = (!filter.include.threads.is_empty()).then(|| {
        filter.include.threads.iter().filter_map(|id| ThreadId::parse(id.trim()).ok()).filter(|id| (seen.thread)(id)).map(|id| id.to_string()).collect()
    });
    let by_outcome: Option<HashSet<String>> = (!filter.include.outcomes.is_empty()).then(|| threads_in(&linked, &wanted));
    let include_threads = match (by_thread, by_outcome) {
        (Some(a), Some(b)) => Some(a.intersection(&b).cloned().collect()),
        (a, b) => a.or(b),
    };
    let mut exclude_threads = exclude_threads(&filter.exclude.threads);
    if !filter.exclude.outcomes.is_empty() {
        exclude_threads.extend(threads_in(&linked, &subtree(&filter.exclude.outcomes, &visible, &parts)));
    }

    // One outcome a thread is told under: among those asked for first, then
    // its first named, else the least it claimed for.
    let mut thread_outcome: HashMap<String, String> = HashMap::new();
    for thread in linked.keys() {
        let (own, took) = (named.get(thread), claimed.get(thread));
        let chosen = if wanted.is_empty() { None } else { primary(own, took, |o| wanted.contains(&o)) };
        if let Some(outcome) = chosen.or_else(|| primary(own, took, |_| true)) {
            thread_outcome.insert(thread.to_string(), outcome.to_string());
        }
    }

    // Kept to some threads, each is one the caller sees already: what else
    // it sees says nothing more.
    let visible_threads = if include_threads.is_some() { None } else { seen.threads.map(|threads| threads.iter().map(ToString::to_string).collect()) };
    EventScope {
        include_threads,
        exclude_threads,
        visible_threads,
        thread_outcome,
        fingerprint: String::new(),
    }
    .sealed()
}

/// The threads named to leave out, each as a thread id is written: one
/// that is no thread id leaves nothing out.
fn exclude_threads(asked: &[String]) -> HashSet<String> {
    asked.iter().filter_map(|id| ThreadId::parse(id.trim()).ok()).map(|id| id.to_string()).collect()
}

/// An outcome named, and everything under it, each once: a parent cycle
/// ends where it closes. One not seen or not there holds nothing.
fn subtree<'a>(asked: &[String], visible: &BTreeMap<&'a OutcomeId, &'a OutcomePlace>, parts: &HashMap<&'a OutcomeId, Vec<&'a OutcomeId>>) -> HashSet<&'a OutcomeId> {
    let mut out: HashSet<&'a OutcomeId> = HashSet::new();
    let mut stack: Vec<&'a OutcomeId> = Vec::new();
    for id in asked {
        if let Some((key, _)) = OutcomeId::parse(id.trim()).ok().and_then(|id| visible.get_key_value(&id)) {
            stack.push(*key);
        }
    }
    while let Some(at) = stack.pop() {
        if out.insert(at) {
            stack.extend(parts.get(at).into_iter().flatten().copied());
        }
    }
    out
}

/// The threads linked to any of these outcomes.
fn threads_in(linked: &BTreeMap<&ThreadId, Vec<&OutcomeId>>, outcomes: &HashSet<&OutcomeId>) -> HashSet<String> {
    linked.iter().filter(|(_, all)| all.iter().any(|o| outcomes.contains(o))).map(|(t, _)| t.to_string()).collect()
}

/// A thread's first named outcome `among` lets, else the least it claimed
/// for that `among` lets.
fn primary<'a>(named: Option<&Vec<&'a OutcomeId>>, claimed: Option<&BTreeSet<&'a OutcomeId>>, among: impl Fn(&OutcomeId) -> bool) -> Option<&'a OutcomeId> {
    named.into_iter().flatten().copied().find(|o| among(o)).or_else(|| claimed.into_iter().flatten().copied().find(|o| among(o)))
}

/// The projects whose outcomes, threads and claims alone tell the outcome of
/// the usage a filter keeps to: those it includes less those it leaves out
/// (none: the usage kept is of no project, told under no outcome). `None`
/// when every project's may: no project is asked for, or an outcome is, whose
/// threads may be anywhere.
///
/// Usage is told under an outcome of the projects asked for alone: that of a
/// thread linked only to outcomes elsewhere (one moved out since, that
/// claimed nothing there) is told under none.
pub fn projects_asked(filter: &UsageFilter) -> Option<Vec<ProjectId>> {
    if filter.include.projects.is_empty() || !filter.include.outcomes.is_empty() || !filter.exclude.outcomes.is_empty() {
        return None;
    }
    let set: BTreeSet<ProjectId> = filter.include.projects.iter().filter(|key| !filter.exclude.projects.contains(*key)).filter_map(|key| ProjectId::parse(key).ok()).collect();
    Some(set.into_iter().collect())
}
