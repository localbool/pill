//! Write-time collision advisories (Hive Mind v2, Wave HM-7).
//!
//! After one of a few writes succeeds (`ask_raise`, `item_file`,
//! `item_claim`, `outcome_propose`/`outcome_create`, `rule_add`), the hub
//! looks, read-only, for what the same project already holds that looks
//! like it: an open ask, an open item, an open outcome (or an outcome
//! still waiting as a proposal's open ask), an active rule worded alike,
//! or a thread working now whose registered focus paths overlap the
//! item's paths. What it finds rides on the write's answer as an
//! `advisories` array, at most [`MOST`] of them, best first.
//!
//! What is compared: an ask's title and the questions of its parts (never
//! its `brief.context`, long prose that would match on its own words); an
//! item's and an outcome's title, and a proposal's outcome title; a
//! rule's text; an item's `paths` against working threads' current
//! `focus_paths`. Words are weighed by how rare they are among what is
//! compared ([`Corpus`]), so wave boilerplate (`Step 2 Review 1`) says
//! little; paths line up after `~` is read as the hub's own home folder
//! (a node on another machine may keep a different one: there its `~`
//! simply lines up with nothing), a relative path is also read under the
//! project's folders and the working thread's own, and a sibling worktree
//! (`<repo>-wt-<slug>`) is read as its repo ([`overlap_readings`]). A path
//! naming no folder in particular (`.`, `~`) lines up with nothing.
//!
//! It never blocks, rejects or changes a write, and writes nothing itself:
//! a lookup that fails, or takes longer than [`READ_MOST`], is left out,
//! and the answer is as it would be without it. With nothing found the
//! answer carries no `advisories` key, so it is byte for byte what it was
//! before.
//!
//! Every lookup reads as the calling thread reads. Rows: only the asks,
//! items, outcomes and rules of the write's own project (or rule scope)
//! still in play are read, and each is kept only where the caller's sight
//! lets it be (`crate::reads::seen_among`: row by row as `record.rows`
//! decides it, reading only the threads and items those rows name).
//! Working threads, two ways at once: the registry's index read as the
//! caller (`Actor::Thread`, which reads through `Viewer::of` and the
//! assistant's held conversations), and each thread it lists checked
//! again against the caller's sight (`Sight::sees_thread_id`) before it is
//! named. Every other thread an advisory names goes through the same
//! sight. A sealed compartment's asks, items, outcomes, rules and threads
//! never reach a thread outside it, nor a straddler (an open project's
//! thread under a sealed parent) either side.

use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use pill_proto::reads::{RowCollection, ThreadsIndexArgs};
use pill_proto::{Actor, Ask, ChangeOf, Item, ItemId, Millis, Outcome, OutcomeState, PartSpec, Project, ProjectId, Rule, RuleState, Thread, ThreadId};
use pill_record::{SqliteStore, StoreError};
use serde::Serialize;
use serde_json::{json, Value};

use crate::reads::Sight;
use crate::record::Record;
use crate::stale_work::RememberedRequests;

/// The most advisories one answer carries.
pub const MOST: usize = 3;

/// The longest the lookup may hold a finished write's answer: past it the
/// answer goes as it is.
pub const READ_MOST: Duration = Duration::from_millis(350);

/// In a debug build only (the tests'), milliseconds to hold the answer
/// for instead of [`READ_MOST`], so a test machine loaded by a parallel
/// run never drops an advisory a test waits for. A release build never
/// reads it.
pub const READ_MOST_ENV: &str = "PILL_HUB_COLLISION_READ_MS";

/// The longest title an advisory gives, in characters.
const TITLE_MOST: usize = 120;

/// The tools whose successful answers are checked.
pub const CHECKED: &[&str] = &["ask_raise", "item_file", "item_claim", "outcome_propose", "outcome_create", "rule_add", "thread_register", "thread_create"];

/// Something the project already holds that a write looks like.
#[derive(Debug, Clone, Serialize)]
pub struct CollisionAdvisory {
    /// `similar_open_ask`, `similar_open_item`, `similar_open_outcome`,
    /// `similar_active_rule`, `focus_path_overlap` or (a thread's
    /// registration, HM-10; a thread made or an item claimed, HM-16)
    /// `similar_working_thread`.
    pub kind: &'static str,
    /// The row's id: `ask_`, `itm_`, `out_`, `rul_` or `thr_`.
    pub id: String,
    /// One line, at most 120 characters.
    pub title: String,
    /// The thread it came from or that works on it, when known and seen
    /// by the caller.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    /// Why it was named, in a few words.
    pub match_reason: String,
}

/// Adds `advisories` to a checked tool's successful answer when anything
/// collides; leaves the answer untouched otherwise, when the lookup fails,
/// or when it takes longer than [`READ_MOST`] (fail open).
///
/// `remembered`: the hub's own requests its threads' running turns started
/// with (HM-15b, [`crate::stale_work::RememberedRequests`]), so a running
/// thread is read by its whole request, not its registration's first 180
/// characters alone.
pub async fn attach(record: &Record, remembered: &Arc<RememberedRequests>, caller: &ThreadId, tool: &str, arguments: Value, answer: &mut Value) {
    attach_with_deadline(record, remembered, caller, tool, arguments, answer, read_most()).await
}

/// [`attach`], holding the answer at most `deadline` for the lookup.
pub async fn attach_with_deadline(record: &Record, remembered: &Arc<RememberedRequests>, caller: &ThreadId, tool: &str, arguments: Value, answer: &mut Value, deadline: Duration) {
    if !CHECKED.contains(&tool) {
        return;
    }
    let output = answer.get("output").cloned().unwrap_or(Value::Null);
    let (who, name, now, remembered) = (caller.clone(), tool.to_owned(), record.now(), remembered.clone());
    let read = record.read(move |store| advisories_with(store, &remembered, &who, &name, &arguments, &output, now));
    match tokio::time::timeout(deadline, read).await {
        Ok(Ok(found)) if !found.is_empty() => {
            if let Some(object) = answer.as_object_mut() {
                object.insert("advisories".into(), json!(found));
            }
        }
        Ok(Ok(_)) => {}
        Ok(Err(err)) => eprintln!("pill-hub: collision advisories for `{tool}` were left out: {err}"),
        Err(_) => eprintln!("pill-hub: collision advisories for `{tool}` were left out: the lookup took over {} ms", deadline.as_millis()),
    }
}

/// How long the lookup may hold an answer: [`READ_MOST`], always, in a
/// release build; a debug build takes [`READ_MOST_ENV`] when it is set.
fn read_most() -> Duration {
    if cfg!(debug_assertions) {
        if let Some(ms) = std::env::var(READ_MOST_ENV).ok().and_then(|v| v.trim().parse::<u64>().ok()) {
            return Duration::from_millis(ms);
        }
    }
    READ_MOST
}

/// The advisories for one successful call of `tool`, best first, at most
/// [`MOST`], read as `caller` sees the record.
#[cfg(test)]
pub fn advisories(store: &SqliteStore, caller: &ThreadId, tool: &str, arguments: &Value, output: &Value, now: Millis) -> Result<Vec<CollisionAdvisory>, StoreError> {
    advisories_with(store, &RememberedRequests::default(), caller, tool, arguments, output, now)
}

/// The advisories for one successful call of `tool`, best first, at most
/// [`MOST`], read as `caller` sees the record, running threads' work read
/// with the requests their turns started with as `remembered` keeps them
/// (HM-15b).
pub fn advisories_with(store: &SqliteStore, remembered: &RememberedRequests, caller: &ThreadId, tool: &str, arguments: &Value, output: &Value, now: Millis) -> Result<Vec<CollisionAdvisory>, StoreError> {
    advisories_in(store, remembered, caller, tool, arguments, output, now, &Home::from_env())
}

/// [`advisories_with`], with `~` read as `home`.
///
/// The caller's sight is told only for the threads the rows that can be
/// named name ([`crate::reads::sight_among`]), each as `sight_of` tells
/// it: the rows are read first, by their project, then seen.
#[allow(clippy::too_many_arguments)]
fn advisories_in(store: &SqliteStore, remembered: &RememberedRequests, caller: &ThreadId, tool: &str, arguments: &Value, output: &Value, now: Millis, home: &Home) -> Result<Vec<CollisionAdvisory>, StoreError> {
    let Some(row) = store.find::<Thread>(caller.as_str())? else { return Ok(Vec::new()) };
    // The caller's sight for these rows: told for every thread they name
    // and every thread owing an item they name.
    let sight_for = |rows: &[&Value]| -> Result<Sight, StoreError> { crate::reads::sight_among(store, &row, crate::reads::threads_named(store, rows)?) };
    // Of these rows, those the caller sees, as `record.rows` decides it.
    let seen = |sight: &Sight, collection: RowCollection, rows: Vec<Value>| crate::reads::seen_among(store, sight, collection, rows);
    // One row the caller sees, or none.
    let seen_one = |sight: &Sight, collection: RowCollection, row: Option<Value>| -> Result<Option<Value>, StoreError> { Ok(seen(sight, collection, row.into_iter().collect())?.pop()) };
    // A thread a row names, only where the caller sees it.
    let seen_thread = |sight: &Sight, value: &Value| text(value).filter(|t| ThreadId::parse(t).is_ok_and(|id| sight.sees_thread_id(&id)));
    // The working threads whose focus overlaps, each seen as the caller
    // sees it.
    let overlaps = |project: &str, paths: &[String]| {
        focus_overlaps_seen(store, caller, project, paths, now, home, |named| crate::reads::sight_among(store, &row, named.iter().cloned()).map(Cow::Owned))
    };
    let made = made_id(output);
    let mut found: Vec<(f64, CollisionAdvisory)> = Vec::new();
    // The kind one slot is kept for, when any of it is found.
    let mut reserve: Option<&'static str> = None;
    match tool {
        "ask_raise" => {
            let Some(ask) = made.as_deref() else { return Ok(Vec::new()) };
            let Some(made_ask) = find::<Ask>(store, ask)? else { return Ok(Vec::new()) };
            // Its project as the record keeps it, which seeing it never
            // changes: with none, there is nothing to tell.
            let Some(of) = made_ask.project.clone() else { return Ok(Vec::new()) };
            let mine = as_json(&made_ask);
            let open: Vec<Value> = store.open_asks_in(&of)?.into_iter().filter(|a| !same(a.id.as_str(), ask)).map(|a| as_json(&a)).collect();
            let sight = sight_for(&std::iter::once(&mine).chain(&open).collect::<Vec<_>>())?;
            let Some(mine) = seen_one(&sight, RowCollection::Asks, Some(mine))? else { return Ok(Vec::new()) };
            let Some(project) = text(&mine["project"]) else { return Ok(Vec::new()) };
            let open = open.into_iter().filter(|a| text(&a["project"]).as_deref() == Some(project.as_str())).collect();
            let others = seen(&sight, RowCollection::Asks, open)?;
            let new = Words::of(&text(&mine["title"]).unwrap_or_default(), &ask_text(&mine));
            let theirs: Vec<Words> = others.iter().map(|other| Words::of(&text(&other["title"]).unwrap_or_default(), &ask_text(other))).collect();
            let corpus = Corpus::of(std::iter::once(&new).chain(&theirs));
            for (other, words) in others.iter().zip(&theirs) {
                if let Some((score, shared)) = new.like(words, &corpus) {
                    let thread = seen_thread(&sight, &other["thread"]).or_else(|| seen_thread(&sight, &other["via"]));
                    found.push((score, advisory("similar_open_ask", other, &other["title"], thread, format!("overlapping ask terms: {shared}"))));
                }
            }
        }
        "item_file" => {
            let Some(item) = text(&output["item"]) else { return Ok(Vec::new()) };
            // Joined to, or yielded to, an item the record already named:
            // the answer says so, and there is nothing new to tell.
            if matches!(output["how"].as_str(), Some("merged" | "yielded")) {
                return Ok(Vec::new());
            }
            let told: Vec<String> = std::iter::once(item.clone())
                .chain(text(&output["existing"]))
                .chain(output["undecided"].as_array().into_iter().flatten().filter_map(text))
                .collect();
            let Some(made_item) = owed_item(store, &item)? else { return Ok(Vec::new()) };
            let Some(of) = made_item.project.clone() else { return Ok(Vec::new()) };
            let mine = as_json(&made_item);
            let owed: Vec<Value> = store.owed_items_of(&of)?.into_iter().filter(|i| !told.iter().any(|t| same(i.id.as_str(), t))).map(|i| as_json(&i)).collect();
            let sight = sight_for(&std::iter::once(&mine).chain(&owed).collect::<Vec<_>>())?;
            let Some(mine) = seen_one(&sight, RowCollection::Items, Some(mine))? else { return Ok(Vec::new()) };
            let Some(project) = text(&mine["project"]) else { return Ok(Vec::new()) };
            let owed = owed.into_iter().filter(|i| text(&i["project"]).as_deref() == Some(project.as_str())).collect();
            let others = seen(&sight, RowCollection::Items, owed)?;
            let new = Words::of(&text(&mine["title"]).unwrap_or_default(), "");
            let theirs: Vec<Words> = others.iter().map(|other| Words::of(&text(&other["title"]).unwrap_or_default(), "")).collect();
            let corpus = Corpus::of(std::iter::once(&new).chain(&theirs));
            for (other, words) in others.iter().zip(&theirs) {
                if let Some((score, shared)) = new.like(words, &corpus) {
                    let thread = seen_thread(&sight, &other["claim"]["thread"]).or_else(|| seen_thread(&sight, &other["thread"]));
                    found.push((score, advisory("similar_open_item", other, &other["title"], thread, format!("similar open item title: {shared}"))));
                }
            }
            reserve = Some("similar_open_item");
            let paths = paths_of(&mine).or_else(|| paths_of(arguments)).unwrap_or_default();
            found.extend(overlaps(&project, &paths)?);
        }
        "item_claim" => {
            // The one item claimed, found by its id however its letters
            // are cased: never every item of the record.
            let Some(item) = text(&arguments["item"]) else { return Ok(Vec::new()) };
            let Some(claimed) = owed_item(store, &item)?.map(|i| as_json(&i)) else { return Ok(Vec::new()) };
            let sight = sight_for(&[&claimed])?;
            let Some(mine) = seen_one(&sight, RowCollection::Items, Some(claimed))? else { return Ok(Vec::new()) };
            let Some(project) = text(&mine["project"]) else { return Ok(Vec::new()) };
            let paths = paths_of(&mine).unwrap_or_default();
            found.extend(overlaps(&project, &paths)?);
            // HM-16: the thread claiming (the one named, else the caller),
            // against the threads working now on the same work: a peer of
            // its role already on this very task.
            let claimer = match text(&arguments["thread"]).map(|id| ThreadId::parse(&canonical(&id))) {
                Some(Ok(id)) => id,
                Some(Err(_)) => return Ok(ranked(found, reserve)),
                None => caller.clone(),
            };
            if &claimer != caller && !crate::reads::sight_among(store, &row, [claimer.clone()])?.sees_thread_id(&claimer) {
                return Ok(ranked(found, reserve));
            }
            let claiming = store.find::<Thread>(claimer.as_str())?;
            if let Some((claiming, of)) = claiming.and_then(|thread| thread.project.clone().filter(|of| of.as_str() == project).map(|of| (thread, of))) {
                let view = crate::stale_work::narrow_view(store, remembered, &of, std::slice::from_ref(&claiming), true, now)?;
                if let Some(me) = view.work.get(&claimer) {
                    let lineage = |other: &ThreadId| *other == claimer || other == caller || me.ancestors.contains(other) || crate::stale_work::thread_lineage(store, other).contains(&claimer);
                    // Only work on the claimed task itself: a thread its
                    // own paths already overlapped is no news of this claim.
                    found.extend(similar_working(store, &row, &view, me, &lineage, true)?);
                }
            }
        }
        "thread_create" => {
            // HM-16: the thread made, against the threads working now: its
            // paths overlapping theirs, and the same work (a peer of its
            // role on its very task, a request alike). Never its own
            // lineage (the caller, a coordinator, and what descends from
            // the thread made); its siblings, the caller's other workers,
            // are told.
            let Some(made) = made.as_deref().filter(|id| id.starts_with("thr_")).and_then(|id| ThreadId::parse(&canonical(id)).ok()) else { return Ok(Vec::new()) };
            if !crate::reads::sight_among(store, &row, [made.clone()])?.sees_thread_id(&made) {
                return Ok(Vec::new());
            }
            let Some(created) = store.find::<Thread>(made.as_str())? else { return Ok(Vec::new()) };
            let Some(project) = created.project.clone() else { return Ok(Vec::new()) };
            let view = crate::stale_work::narrow_view(store, remembered, &project, std::slice::from_ref(&created), true, now)?;
            let Some(me) = view.work.get(&made) else { return Ok(Vec::new()) };
            let lineage = |other: &ThreadId| *other == made || other == caller || me.ancestors.contains(other) || crate::stale_work::thread_lineage(store, other).contains(&made);
            let mut overlapping = overlaps(project.as_str(), &me.focus_paths)?;
            overlapping.retain(|(_, advisory)| ThreadId::parse(&advisory.id).is_ok_and(|other| !lineage(&other)));
            found.extend(overlapping);
            found.extend(similar_working(store, &row, &view, me, &lineage, false)?);
        }
        "outcome_propose" | "outcome_create" => {
            let made_outcome = made.as_deref().filter(|id| id.starts_with("out_"));
            // A proposal makes an ask, never an outcome yet.
            let made_ask = made.as_deref().filter(|id| id.starts_with("ask_"));
            let made_row = match made_outcome {
                Some(id) => find::<Outcome>(store, id)?,
                None => None,
            };
            // The project it can be in: the made outcome's (when the
            // caller sees it), else the caller's own. Both are read before
            // either is chosen, so the sight is told once for all of them.
            let mut of: Vec<ProjectId> = made_row.iter().map(|o| o.project.clone()).chain(row.project.clone()).collect();
            of.dedup();
            let made_row = made_row.map(|o| as_json(&o));
            let mut unfinished: Vec<Value> = Vec::new();
            let mut pending: Vec<Value> = Vec::new();
            // Outcomes proposed and not answered yet: open asks of the
            // project whose change is an outcome, by the title proposed.
            let mut proposed_titles: HashMap<String, String> = HashMap::new();
            for project in &of {
                unfinished.extend(
                    store
                        .outcomes_of(project)?
                        .into_iter()
                        .filter(|o| o.state != OutcomeState::Done && !made_outcome.is_some_and(|id| same(o.id.as_str(), id)))
                        .map(|o| as_json(&o)),
                );
                for ask in store.open_asks_in(project)?.into_iter().filter(|a| !made_ask.is_some_and(|id| same(a.id.as_str(), id))) {
                    if let Some(title) = proposed_outcome(&ask) {
                        proposed_titles.insert(ask.id.to_string(), title);
                        pending.push(as_json(&ask));
                    }
                }
            }
            let sight = sight_for(&made_row.iter().chain(&unfinished).chain(&pending).collect::<Vec<_>>())?;
            // The made outcome's project; a proposal makes none yet, and is
            // always the caller's own project's.
            let mine = seen_one(&sight, RowCollection::Outcomes, made_row)?;
            let project = match mine {
                Some(mine) => text(&mine["project"]),
                None => row.project.as_ref().map(|p| p.to_string()),
            };
            let Some(project) = project else { return Ok(Vec::new()) };
            let new = Words::of(&text(&arguments["title"]).unwrap_or_default(), "");
            let in_it = |rows: Vec<Value>| -> Vec<Value> { rows.into_iter().filter(|r| text(&r["project"]).as_deref() == Some(project.as_str())).collect() };
            let outcomes = seen(&sight, RowCollection::Outcomes, in_it(unfinished))?;
            let proposals = seen(&sight, RowCollection::Asks, in_it(pending))?;
            let words_of = |title: Option<String>| Words::of(&title.unwrap_or_default(), "");
            let their_outcomes: Vec<Words> = outcomes.iter().map(|o| words_of(text(&o["title"]))).collect();
            let their_proposals: Vec<Words> = proposals.iter().map(|a| words_of(text(&a["id"]).and_then(|id| proposed_titles.get(&id).cloned()))).collect();
            let corpus = Corpus::of(std::iter::once(&new).chain(&their_outcomes).chain(&their_proposals));
            for (other, words) in outcomes.iter().zip(&their_outcomes) {
                if let Some((score, shared)) = new.like(words, &corpus) {
                    found.push((score, advisory("similar_open_outcome", other, &other["title"], seen_thread(&sight, &other["keeper"]), format!("similar open outcome name: {shared}"))));
                }
            }
            for (other, words) in proposals.iter().zip(&their_proposals) {
                if let Some((score, shared)) = new.like(words, &corpus) {
                    let thread = seen_thread(&sight, &other["thread"]).or_else(|| seen_thread(&sight, &other["via"]));
                    found.push((score, advisory("similar_open_ask", other, &other["title"], thread, format!("similar outcome already proposed: {shared}"))));
                }
            }
        }
        "rule_add" => {
            let made_rule = made.as_deref().filter(|id| id.starts_with("rul_"));
            let made_row = match made_rule {
                Some(id) => find::<Rule>(store, id)?.map(|r| as_json(&r)),
                None => None,
            };
            // Rules are few: every active one is read, and kept to the
            // made rule's scope once that is known.
            let active: Vec<Value> = store
                .all::<Rule>()?
                .into_iter()
                .filter(|r| r.state == RuleState::Active && !made_rule.is_some_and(|id| same(r.id.as_str(), id)))
                .map(|r| as_json(&r))
                .collect();
            let sight = sight_for(&made_row.iter().chain(&active).collect::<Vec<_>>())?;
            // The made rule's own scope, as the record keeps it.
            let mine = seen_one(&sight, RowCollection::Rules, made_row)?;
            let scope = match mine {
                Some(mine) => scope_key(&mine["scope"]),
                None => scope_key(&arguments["scope"]),
            };
            let active = active.into_iter().filter(|r| scope_key(&r["scope"]) == scope).collect();
            let rules = seen(&sight, RowCollection::Rules, active)?;
            let new = Words::of("", &text(&arguments["text"]).unwrap_or_default());
            let theirs: Vec<Words> = rules.iter().map(|other| Words::of("", &text(&other["text"]).unwrap_or_default())).collect();
            let corpus = Corpus::of(std::iter::once(&new).chain(&theirs));
            for (other, words) in rules.iter().zip(&theirs) {
                if let Some((score, shared)) = new.like(words, &corpus) {
                    found.push((score, advisory("similar_active_rule", other, &other["text"], None, format!("overlapping rule wording: {shared}"))));
                }
            }
        }
        "thread_register" => {
            // HM-10: what the caller now says it does, against the
            // project's open items and the threads working now. Never the
            // caller's own, its lineage's (a coordinator and the workers it
            // started), an archived thread or a hidden check-in.
            // A confirmation, an hourly refresh or a finish says nothing new.
            if matches!(arguments["reason"].as_str(), Some("hourly_refresh" | "finish")) || output["changed"] == json!(false) {
                return Ok(Vec::new());
            }
            // The thread registered: the one named (a thread it started, a
            // Hive's), else the caller. Read as the caller sees.
            let subject = match text(&arguments["thread"]).map(|id| ThreadId::parse(&canonical(&id))) {
                Some(Ok(id)) => id,
                Some(Err(_)) => return Ok(Vec::new()),
                None => caller.clone(),
            };
            let Some(registered) = store.find::<Thread>(subject.as_str())? else { return Ok(Vec::new()) };
            if &subject != caller && !crate::reads::sight_among(store, &row, [subject.clone()])?.sees_thread_id(&subject) {
                return Ok(Vec::new());
            }
            let Some(project) = registered.project.clone() else { return Ok(Vec::new()) };
            let Some(reg) = store.registration(&subject)? else { return Ok(Vec::new()) };
            // Running threads read by their whole requests, as the hub's
            // runner remembers them (HM-15b), past their registrations'
            // first 180 characters.
            let view = crate::stale_work::narrow_view(store, remembered, &project, std::slice::from_ref(&registered), true, now)?;
            let Some(me) = view.work.get(&subject) else { return Ok(Vec::new()) };
            let lineage = |other: &ThreadId| *other == subject || other == caller || me.ancestors.contains(other) || crate::stale_work::thread_lineage(store, other).contains(&subject);
            // Its focus paths: working threads whose own overlap.
            let mut overlapping = overlaps(project.as_str(), &reg.focus_paths)?;
            overlapping.retain(|(_, advisory)| ThreadId::parse(&advisory.id).is_ok_and(|other| !lineage(&other)));
            found.extend(overlapping);
            // Its words: the project's open items alike, never one its
            // lineage holds or filed.
            let owed: Vec<Value> = store
                .owed_items_of(&project)?
                .into_iter()
                .filter(|item| !matches!(&item.claim, Some(claim) if lineage(&claim.thread)) && !matches!(&item.thread, Some(thread) if lineage(thread)))
                .map(|item| as_json(&item))
                .collect();
            if !owed.is_empty() {
                let sight = sight_for(&owed.iter().collect::<Vec<_>>())?;
                let others = seen(&sight, RowCollection::Items, owed)?;
                let new = Words::of(&reg.current_title, &reg.current_desc);
                let theirs: Vec<Words> = others.iter().map(|other| Words::of(&text(&other["title"]).unwrap_or_default(), "")).collect();
                let corpus = Corpus::of(std::iter::once(&new).chain(&theirs));
                for (other, words) in others.iter().zip(&theirs) {
                    if let Some((score, shared)) = new.like(words, &corpus) {
                        let thread = seen_thread(&sight, &other["claim"]["thread"]).or_else(|| seen_thread(&sight, &other["thread"]));
                        found.push((score, advisory("similar_open_item", other, &other["title"], thread, format!("similar open item title: {shared}"))));
                    }
                }
            }
            // The threads working now on the same request (HM-10's matcher),
            // each only where the caller sees it.
            found.extend(similar_working(store, &row, &view, me, &lineage, false)?);
        }
        _ => {}
    }
    Ok(ranked(found, reserve))
}

/// The threads of `view` working now on what `me` works on
/// (`similar_working_thread`, HM-10's matcher,
/// [`crate::stale_work::duplicate_intent_match`]), each only where the
/// caller (`caller_row`) sees it, failing closed: never a hidden check-in,
/// one at rest holding nothing, nor one `lineage` names (`me`'s own, its
/// starter's). `same_task_only`: only threads on `me`'s very task
/// ([`crate::stale_work::DuplicateReason::SameItem`]).
fn similar_working(
    store: &SqliteStore,
    caller_row: &Thread,
    view: &crate::stale_work::ProjectView,
    me: &crate::stale_work::ActiveWork,
    lineage: &dyn Fn(&ThreadId) -> bool,
    same_task_only: bool,
) -> Result<Vec<(f64, CollisionAdvisory)>, StoreError> {
    let ignored = crate::stale_work::project_words(&view.name);
    let alike: Vec<(&crate::stale_work::ActiveWork, crate::stale_work::DuplicateReason)> = view
        .work
        .values()
        .filter(|other| other.thread_id != me.thread_id && other.is_active() && !other.hidden_check_in && !lineage(&other.thread_id))
        .filter_map(|other| {
            let (leader, follower) = if crate::stale_work::outranks(other, me) { (other, me) } else { (me, other) };
            crate::stale_work::duplicate_intent_match(leader, follower, &view.folders, &ignored).map(|reason| (other, reason))
        })
        .filter(|(_, reason)| !same_task_only || matches!(reason, crate::stale_work::DuplicateReason::SameItem { .. }))
        .collect();
    let mut found = Vec::new();
    if alike.is_empty() {
        return Ok(found);
    }
    let sight = crate::reads::sight_among(store, caller_row, alike.iter().map(|(other, _)| other.thread_id.clone()))?;
    for (other, reason) in alike {
        if !sight.sees_thread_id(&other.thread_id) {
            continue;
        }
        // A peer of its role already running on the task leads it, as its
        // turn-start block says (HM-16), whoever holds the claim.
        let leads = crate::stale_work::outranks(other, me) || crate::stale_work::earlier_pathless_peer(other, me, me.started_at);
        let said = duplicate_said(reason.words(), leads, other.claimed.as_ref());
        let score = if leads { 0.95 } else { 0.75 };
        let id = other.thread_id.to_string();
        found.push((score, CollisionAdvisory { kind: "similar_working_thread", id: id.clone(), title: one_line(&crate::stale_work::leader_label(other)), thread: Some(id), match_reason: one_line(&said) }));
    }
    Ok(found)
}

/// Best first; ties newest first (a later id), then by kind, so the same
/// record always answers the same; the first [`MOST`], one per row. When
/// `reserve` names a kind found but not among them, its best takes the
/// last place, so a duplicate open item is never crowded out by overlaps.
fn ranked(mut found: Vec<(f64, CollisionAdvisory)>, reserve: Option<&str>) -> Vec<CollisionAdvisory> {
    found.sort_by(|(a, x), (b, y)| b.total_cmp(a).then_with(|| y.id.cmp(&x.id)).then_with(|| x.kind.cmp(y.kind)));
    let mut ids = HashSet::new();
    let unique: Vec<CollisionAdvisory> = found.into_iter().map(|(_, advisory)| advisory).filter(|a| ids.insert(a.id.clone())).collect();
    let mut out: Vec<CollisionAdvisory> = unique.iter().take(MOST).cloned().collect();
    if let Some(kind) = reserve {
        if out.len() == MOST && !out.iter().any(|a| a.kind == kind) {
            if let Some(best) = unique.iter().find(|a| a.kind == kind) {
                out[MOST - 1] = best.clone();
            }
        }
    }
    out
}

fn advisory(kind: &'static str, row: &Value, title: &Value, thread: Option<String>, match_reason: String) -> CollisionAdvisory {
    CollisionAdvisory { kind, id: text(&row["id"]).unwrap_or_default(), title: one_line(title.as_str().unwrap_or_default()), thread, match_reason }
}

/// The working threads of the item's project (never the caller, nor one
/// overdue for its hourly refresh) whose current focus paths overlap
/// `paths`: listed by the registry's index read as the caller
/// (`Actor::Thread`), and each seen by the caller's `sight` too. Each
/// scores in [0.5, 0.99]: by how closely the paths line up
/// ([`overlap_readings`], a relative path read also under the project's folders
/// and, for a focus path, the thread's own folder), and how lately the
/// thread registered or confirmed its registration. Fails open: an index
/// the caller may not read is no overlap.
#[cfg(test)]
fn focus_overlaps(store: &SqliteStore, sight: &Sight, caller: &ThreadId, project: &str, paths: &[String], now: Millis, home: &Home) -> Vec<(f64, CollisionAdvisory)> {
    focus_overlaps_seen(store, caller, project, paths, now, home, |_| Ok(Cow::Borrowed(sight))).expect("a sight given is read without fail")
}

/// [`focus_overlaps`], with the caller's sight told by `sight_for` for
/// the working threads that could overlap (those of the project, with
/// focus paths, never the caller's own nor one overdue), once the index
/// is read. A sight that could not be read fails the lookup, which
/// [`attach`] leaves out and says why.
fn focus_overlaps_seen<'s>(
    store: &SqliteStore,
    caller: &ThreadId,
    project: &str,
    paths: &[String],
    now: Millis,
    home: &Home,
    sight_for: impl FnOnce(&[ThreadId]) -> Result<Cow<'s, Sight>, StoreError>,
) -> Result<Vec<(f64, CollisionAdvisory)>, StoreError> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let Ok(args) = serde_json::from_value::<ThreadsIndexArgs>(json!({ "status": "working", "include_history": false, "limit": 200, "project": project })) else { return Ok(Vec::new()) };
    let actor = Actor::Thread { thread: caller.clone() };
    let Ok(index) = store.threads_index(&actor, &args, now) else { return Ok(Vec::new()) };
    let roots = project_roots(store, project, home);
    // The item's paths, each read every way once for every thread.
    let item_paths: Vec<Readings> = paths.iter().filter_map(|path| readings(path, &roots, home)).collect();
    if item_paths.is_empty() {
        return Ok(Vec::new());
    }
    let entries: Vec<_> = index
        .threads
        .into_iter()
        .filter(|entry| &entry.thread != caller && !entry.stale && !entry.current.focus_paths.is_empty() && entry.project.as_ref().map(|p| p.as_str()) == Some(project))
        .collect();
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let named: Vec<ThreadId> = entries.iter().map(|entry| entry.thread.clone()).collect();
    let sight = sight_for(&named)?;
    let mut out = Vec::new();
    for entry in entries {
        if !sight.sees_thread_id(&entry.thread) {
            continue;
        }
        // The thread's own folder (its worktree) holds its relative paths.
        let folder = store.find::<Thread>(entry.thread.as_str()).ok().flatten().and_then(|t| t.folder).and_then(|f| home.anchored(&f));
        let focus_roots: Vec<String> = roots.iter().cloned().chain(folder).collect();
        let best = entry
            .current
            .focus_paths
            .iter()
            .filter_map(|focus| {
                let focus_read = readings(focus, &focus_roots, home)?;
                item_paths.iter().filter_map(|path| overlap_readings(path, &focus_read)).max_by(f64::total_cmp).map(|closeness| (closeness, focus))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((closeness, focus)) = best {
            // A registration confirmed unchanged is as fresh as a new one.
            let last_seen = entry.updated_at.max(entry.verified_at);
            let hours = (now - last_seen).max(0) as f64 / 3_600_000.0;
            let recency = 1.0 / (1.0 + hours);
            let score = 0.5 + 0.35 * closeness + 0.14 * recency;
            let title = if entry.current.title.trim().is_empty() { entry.thread.to_string() } else { one_line(&entry.current.title) };
            out.push((
                score,
                CollisionAdvisory {
                    kind: "focus_path_overlap",
                    id: entry.thread.to_string(),
                    title,
                    thread: Some(entry.thread.to_string()),
                    match_reason: one_line(&format!("active working thread touching {focus}")),
                },
            ));
        }
    }
    Ok(out)
}

/// The folders a project sends with its work, as anchored paths: where a
/// relative path of its items and threads is read from. Only those still
/// a task's to read, as every other reader of them keeps them
/// (`pill_proto::sent_folder_paths`: never a broad one an older record kept,
/// such as `~`, and at most as many as a task names). None known, none.
fn project_roots(store: &SqliteStore, project: &str, home: &Home) -> Vec<String> {
    let Ok(Some(row)) = store.find::<Project>(project) else { return Vec::new() };
    pill_proto::sent_folder_paths(&row.settings.sent.folders).iter().filter_map(|f| home.anchored(f)).collect()
}

/// The id a command made, as its output names it.
fn made_id(output: &Value) -> Option<String> {
    text(&output["row"]["id"]).or_else(|| text(&output["ask"]["id"])).or_else(|| text(&output["item"]))
}

/// Whether two ids are the same, however their letters are cased (an
/// id's ULID reads the same in either case).
fn same(id: &str, other: &str) -> bool {
    id.eq_ignore_ascii_case(other.trim())
}

/// An id as the record keys it: its prefix in lower case, its ULID in
/// upper case.
fn canonical(id: &str) -> String {
    let id = id.trim();
    match id.split_once('_') {
        Some((prefix, ulid)) => format!("{}_{}", prefix.to_ascii_lowercase(), ulid.to_ascii_uppercase()),
        None => id.to_owned(),
    }
}

/// One row by its id, however the id's letters are cased.
fn find<T: pill_record::Stored>(store: &SqliteStore, id: &str) -> Result<Option<T>, StoreError> {
    store.find::<T>(&canonical(id))
}

/// The item of this id, while it is still owed (what `record.rows` lists
/// of items); none for an id that is not an item's.
fn owed_item(store: &SqliteStore, id: &str) -> Result<Option<Item>, StoreError> {
    let Ok(id) = ItemId::parse(&canonical(id)) else { return Ok(None) };
    Ok(store.find::<Item>(id.as_str())?.filter(|item| item.state.owed()))
}

fn as_json<T: Serialize>(row: &T) -> Value {
    serde_json::to_value(row).unwrap_or(Value::Null)
}

/// The outcome title an ask proposes (`outcome_propose`), if it is one.
fn proposed_outcome(ask: &Ask) -> Option<String> {
    ask.parts.iter().find_map(|part| match &part.spec {
        PartSpec::Change { of: Some(ChangeOf::Outcome { title, .. }), .. } => Some(title.clone()),
        _ => None,
    })
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned)
}

/// An ask's questions, wherever its parts keep them.
fn ask_text(ask: &Value) -> String {
    let mut out = Vec::new();
    for part in ask["parts"].as_array().into_iter().flatten() {
        for at in [&part["question"], &part["spec"]["question"]] {
            if let Some(q) = at.as_str() {
                out.push(q.to_owned());
            }
        }
    }
    out.join(" ")
}

fn paths_of(row: &Value) -> Option<Vec<String>> {
    let paths: Vec<String> = row["paths"].as_array()?.iter().filter_map(text).collect();
    (!paths.is_empty()).then_some(paths)
}

/// A rule's scope, as one key: its project's id, or the workspace.
fn scope_key(scope: &Value) -> String {
    text(&scope["project"]).unwrap_or_else(|| "workspace".to_owned())
}

/// One line of at most [`TITLE_MOST`] characters.
fn one_line(text: &str) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= TITLE_MOST {
        return flat;
    }
    let mut cut: String = flat.chars().take(TITLE_MOST - 1).collect();
    cut.push('…');
    cut
}

// ------------------------------------------------------------------ words

/// Words too common to say two texts are about the same thing (all of at
/// least three letters: shorter words are dropped anyway).
const STOPWORDS: &[&str] = &[
    "the", "and", "for", "are", "but", "not", "you", "your", "yours", "with", "this", "that", "these", "those", "from", "into", "onto", "over", "under", "about", "after", "before", "then",
    "than", "them", "they", "their", "there", "here", "what", "when", "where", "which", "while", "who", "whom", "whose", "why", "how", "all", "any", "both", "each", "few", "more", "most",
    "other", "some", "such", "only", "own", "same", "very", "can", "will", "just", "should", "would", "could", "shall", "may", "might", "must", "now", "has", "have", "had", "having", "was",
    "were", "been", "being", "does", "did", "doing", "done", "its", "our", "ours", "out", "off", "again", "once", "also", "too", "per", "via", "yes", "let", "lets", "get", "got", "make",
    "made", "use", "used", "using", "add", "added", "new", "need", "needs", "want", "wants", "please", "one", "two", "etc", "his", "her", "him", "she", "itself", "between", "through",
    "during", "without", "within", "upon", "still", "yet", "whether", "because", "until", "against", "above", "below", "down", "further", "nor",
];

/// A text's meaningful words: lower case, split at anything not a letter
/// or a digit; at least three characters, or any with a digit in it (so
/// codes like `4a` and `7` in `HM-4a` and `HM-7` tell them apart); no
/// stopword.
fn tokens(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|w| !w.is_empty() && (w.chars().count() >= 3 || w.chars().any(|c| c.is_ascii_digit())) && !STOPWORDS.contains(&w.as_str()))
        .collect()
}

/// A row's words: its title alone, and its title with the rest.
struct Words {
    title: BTreeSet<String>,
    full: BTreeSet<String>,
}

impl Words {
    fn of(title: &str, rest: &str) -> Words {
        let title = tokens(title);
        let mut full = title.clone();
        full.extend(tokens(rest));
        Words { title, full }
    }

    /// How alike two rows are, and the words they share, when alike
    /// enough: titles against titles, and whole texts against whole texts,
    /// the better of the two, each weighed in `corpus`.
    fn like(&self, other: &Words, corpus: &Corpus) -> Option<(f64, String)> {
        let by_title = similarity_in(&self.title, &other.title, corpus);
        let by_full = similarity_in(&self.full, &other.full, corpus);
        match (by_title, by_full) {
            (Some(a), Some(b)) => Some(if a.0 >= b.0 { a } else { b }),
            (a, b) => a.or(b),
        }
    }
}

/// The fewest texts compared at once for words to be weighed by how rare
/// they are: with fewer, every word weighs the same, so two rows alone are
/// compared as they always were.
const CORPUS_WEIGHED: usize = 3;

/// What a bare number (`1`, `2`: a step's or a round's) weighs against a
/// word as rare: it tells little on its own.
const NUMBER_WEIGHT: f64 = 0.5;

/// The texts compared at once (the new row's and every candidate's), as
/// how many of them hold each word: a word most of them hold (`step`,
/// `review` in a wave's items) weighs less than one only a few do.
struct Corpus {
    /// How many texts.
    n: usize,
    /// How many of them hold each word.
    df: HashMap<String, usize>,
}

impl Corpus {
    fn of<'a>(texts: impl IntoIterator<Item = &'a Words>) -> Corpus {
        let mut n = 0;
        let mut df: HashMap<String, usize> = HashMap::new();
        for words in texts {
            n += 1;
            for word in &words.full {
                *df.entry(word.clone()).or_default() += 1;
            }
        }
        Corpus { n, df }
    }

    /// Every word weighing the same: two texts on their own.
    #[cfg(test)]
    fn even() -> Corpus {
        Corpus { n: 0, df: HashMap::new() }
    }

    fn weighed(&self) -> bool {
        self.n >= CORPUS_WEIGHED
    }

    /// A word's weight: its smoothed inverse document frequency,
    /// `ln((n + 1) / (df + 1)) + 1`, halved for a bare number; 1 in a
    /// corpus too small to weigh.
    fn weight(&self, word: &str) -> f64 {
        if !self.weighed() {
            return 1.0;
        }
        let df = self.df.get(word).copied().unwrap_or(0) as f64;
        let idf = ((self.n as f64 + 1.0) / (df + 1.0)).ln() + 1.0;
        if is_number(word) {
            idf * NUMBER_WEIGHT
        } else {
            idf
        }
    }

    /// Whether a word says what a text is about rather than what most texts
    /// here say: held by at most two of them (the two compared, say), or by
    /// fewer than half. So in three texts a word the two share is
    /// distinctive while one all three hold is not, and from six texts on a
    /// word half of them hold is boilerplate.
    fn distinctive(&self, word: &str) -> bool {
        let df = self.df.get(word).copied().unwrap_or(0);
        df <= 2 || df * 2 < self.n
    }

    fn weight_of<'a>(&self, words: impl IntoIterator<Item = &'a String>) -> f64 {
        words.into_iter().map(|w| self.weight(w)).sum()
    }
}

fn is_number(word: &str) -> bool {
    !word.is_empty() && word.chars().all(|c| c.is_ascii_digit())
}

/// Whether a word is a code: it has a digit in it (`4a`, `7`, `v2`).
fn is_code(word: &str) -> bool {
    word.chars().any(|c| c.is_ascii_digit())
}

/// Token-Jaccard and containment of two word sets, every word weighing
/// the same ([`similarity_in`] with no corpus to weigh by).
#[cfg(test)]
pub fn similarity(a: &BTreeSet<String>, b: &BTreeSet<String>) -> Option<(f64, String)> {
    similarity_in(a, b, &Corpus::even())
}

/// Weighted token-Jaccard and containment of two word sets, each word
/// weighing as `corpus` says: alike when they share at least two words and
/// either a Jaccard of at least 0.35 or a containment (shared over the
/// lighter) of at least 0.5. A long text against another needs three
/// shared words for containment alone.
///
/// In a corpus large enough to weigh, two texts are about different things
/// when each carries a code the other lacks (a word with a digit in it:
/// `4a` against `7`) and no word they share, bare numbers aside, is
/// distinctive (held by at most two texts of the corpus, or by fewer than
/// half of them: [`Corpus::distinctive`]). So `HM-4a Step 2 Review 1` and
/// `HM-7 Step 2 Review 1`, among other wave steps, are never alike, while a
/// duplicate that differs only by a version (`1.40`, `1.41`), a pull
/// request (`#8422`), a date (`Dec 10`), a port (`8080`) or a round number
/// still is, by the rarer words it shares (`tokio`, `port`, `gateway`).
///
/// The shared words are said rarest first (ties in order), at most four.
fn similarity_in(a: &BTreeSet<String>, b: &BTreeSet<String>, corpus: &Corpus) -> Option<(f64, String)> {
    if a.is_empty() || b.is_empty() {
        return None;
    }
    let mut shared: Vec<&String> = a.intersection(b).collect();
    if shared.len() < 2 {
        return None;
    }
    if corpus.weighed() {
        let own_code = |x: &BTreeSet<String>, y: &BTreeSet<String>| x.iter().any(|w| is_code(w) && !y.contains(w));
        if own_code(a, b) && own_code(b, a) && !shared.iter().any(|w| !is_number(w) && corpus.distinctive(w)) {
            return None;
        }
    }
    let together = corpus.weight_of(a.union(b));
    let lighter = corpus.weight_of(a).min(corpus.weight_of(b));
    let common = corpus.weight_of(shared.iter().copied());
    if together <= 0.0 || lighter <= 0.0 {
        return None;
    }
    let smaller = a.len().min(b.len());
    let jaccard = common / together;
    let containment = common / lighter;
    let contained = containment >= 0.5 && (smaller <= 6 || shared.len() >= 3);
    if jaccard < 0.35 && !contained {
        return None;
    }
    shared.sort_by(|x, y| corpus.weight(y).total_cmp(&corpus.weight(x)).then_with(|| x.cmp(y)));
    let words = shared.iter().take(4).map(|w| w.as_str()).collect::<Vec<_>>().join(", ");
    Some((0.5 * jaccard + 0.5 * containment, words))
}

// ------------------------------------------------------------------ paths

/// The fewest parts a relative path must line up along another, away from
/// its root: fewer (`src/lib.rs`, `src/css`) would match any repo's.
const FLOAT_PARTS: usize = 3;

/// The home folder `~` stands for, read once per lookup: the hub's own
/// `HOME` (the hub's machine's, not the node's a path was written on), or
/// one a test gives. None: `~` is left as it is.
#[derive(Clone, Debug, Default)]
struct Home(Option<String>);

impl Home {
    fn from_env() -> Home {
        Home::at(std::env::var("HOME").ok().as_deref())
    }

    /// `~` as `home`, when that is an absolute folder.
    fn at(home: Option<&str>) -> Home {
        Home(home.map(|h| h.trim().trim_end_matches('/').to_owned()).filter(|h| h.starts_with('/') && h.len() > 1))
    }

    /// The path with a leading `~` or `~/` read as the home folder; any
    /// other path, and every path when the home is not known, as it is.
    fn expand<'a>(&self, path: &'a str) -> Cow<'a, str> {
        let path = path.trim();
        match (&self.0, path.strip_prefix('~')) {
            (Some(home), Some("")) => Cow::Owned(home.clone()),
            (Some(home), Some(rest)) if rest.starts_with('/') => Cow::Owned(format!("{home}{rest}")),
            _ => Cow::Borrowed(path),
        }
    }

    /// The path, expanded, when it is absolute: a root relative paths are
    /// read under.
    fn anchored(&self, path: &str) -> Option<String> {
        let path = self.expand(path);
        (path.starts_with('/') && path.len() > 1).then(|| path.trim_end_matches('/').to_owned())
    }
}

/// A folder named as a sibling git worktree of a repo (`pill-wt-hm7` next
/// to `pill`), read as the repo's own folder; any other name as it is.
fn worktree_of(part: &str) -> &str {
    match part.find("-wt-") {
        Some(at) if at > 0 && part.len() > at + "-wt-".len() => &part[..at],
        _ => part,
    }
}

/// A path's parts: trailing and doubled slashes and `.` dropped, and
/// everything from the first part with a glob wildcard in it (`*` or `?`:
/// `set-*.js`) on, so a glob stands for its folder; a bracketed part
/// (`[locale]`, `{id}`) is a folder's literal name, as a web app's routes
/// name theirs. An anchored path (absolute, or under `~`) reads a sibling
/// worktree's folder as its repo's ([`worktree_of`]). And whether it is
/// anchored.
fn parts(path: &str) -> (bool, Vec<&str>) {
    let path = path.trim();
    let anchored = path.starts_with('/') || path.starts_with('~');
    let parts = path
        .split(['/', '\\'])
        .filter(|p| !p.is_empty() && *p != ".")
        .take_while(|p| !p.contains(['*', '?']))
        .map(|p| if anchored { worktree_of(p) } else { p })
        .collect();
    (anchored, parts)
}

/// How closely two paths line up ([`overlap_parts`]), each cut into its
/// parts here: what the tests compare.
#[cfg(test)]
pub fn overlap(a: &str, b: &str) -> Option<f64> {
    let (a_anchored, a) = parts(a);
    let (b_anchored, b) = parts(b);
    overlap_parts(a_anchored, &a, b_anchored, &b)
}

/// How closely two paths line up, in (0, 1], when one is the other or in
/// its folder: the parts lined up over the parts of the longer of the two
/// from where they line up, so the same file is 1 and a deeper folder
/// beats a shallower one; none when they do not.
///
/// - From the root, part by part: `a/b` overlaps `a/b/c.rs`, never `a/bar`
///   with `a/baz`. An anchored path against a relative one needs at least
///   [`FLOAT_PARTS`] parts lined up this way.
/// - Two anchored paths match from their roots only; a sibling worktree's
///   folder (`<repo>-wt-<slug>`) reads as its repo's.
/// - A relative path (a repo path, as focus paths are) also floats along
///   the other, anchored or relative: its first parts line up with the
///   other's from some part on, for at least [`FLOAT_PARTS`] parts
///   (`pill/crates/hub` in `/Volumes/x/pill/pill/crates/hub/src/tools.rs`).
///
/// Both paths come already cut into their parts ([`parts`]), so a lookup
/// cuts each path once ([`Reading`]) however many it is compared with.
fn overlap_parts<S: PartialEq>(a_anchored: bool, a: &[S], b_anchored: bool, b: &[S]) -> Option<f64> {
    if a.is_empty() || b.is_empty() {
        return None;
    }
    // Lined up from `x`'s part `at` with `y` from its start: the parts
    // lined up, and how close that is.
    let aligned = |x: &[S], at: usize, y: &[S]| -> Option<(usize, f64)> {
        let run = (x.len() - at).min(y.len());
        (run > 0 && x[at..at + run] == y[..run]).then(|| (run, run as f64 / (x.len() - at).max(y.len()) as f64))
    };
    if let Some((run, closeness)) = aligned(a, 0, b) {
        if a_anchored == b_anchored || run >= FLOAT_PARTS {
            return Some(closeness);
        }
    }
    if a_anchored && b_anchored {
        return None;
    }
    let floats = |within: &[S], relative: &[S]| (1..within.len()).filter_map(|at| aligned(within, at, relative)).filter(|(run, _)| *run >= FLOAT_PARTS).map(|(_, c)| c).max_by(f64::total_cmp);
    let mut best = None;
    if !b_anchored {
        best = floats(a, b);
    }
    if !a_anchored {
        if let Some(c) = floats(b, a) {
            best = Some(best.map_or(c, |b: f64| b.max(c)));
        }
    }
    best
}

/// One way of reading a path, cut into its parts once ([`parts`]).
struct Reading {
    anchored: bool,
    parts: Vec<String>,
}

impl Reading {
    fn of(path: &str) -> Reading {
        let (anchored, cut) = parts(path);
        Reading { anchored, parts: cut.into_iter().map(str::to_owned).collect() }
    }
}

/// One path, every way it may be read, each cut into its parts once per
/// lookup: as written (a leading `~` read as the home folder), and, when
/// relative, under each of its roots (the project's folders, a thread's
/// own).
struct Readings(Vec<Reading>);

/// A path's [`Readings`]; none for a path that names no folder in
/// particular (``, `.`, `./`, `./.`, `*`, `/`, `~`), as the record takes
/// those to name no path: read under a root it would be the root itself,
/// and line up with everything in it.
fn readings(path: &str, roots: &[String], home: &Home) -> Option<Readings> {
    let (_, written) = parts(path);
    if written.is_empty() || written == ["~"] {
        return None;
    }
    let path = home.expand(path);
    let relative = !path.starts_with('/') && !path.starts_with('~');
    let mut all = vec![Reading::of(&path)];
    if relative {
        let rest = path.trim_start_matches("./");
        all.extend(roots.iter().map(|root| Reading::of(&format!("{}/{rest}", root.trim_end_matches('/')))));
    }
    Some(Readings(all))
}

/// How closely two paths line up ([`overlap_parts`]), the best of every way
/// each may be read ([`Readings`]). So `crates/hub` in a project kept at
/// `/srv/pill` lines up with `/srv/pill/crates/hub/src/lib.rs`, while with
/// no root linking them a short relative path still floats only as
/// [`overlap_parts`] lets it. Nothing is cut or allocated here: the readings
/// were made once per lookup.
fn overlap_readings(a: &Readings, b: &Readings) -> Option<f64> {
    a.0.iter().flat_map(|x| b.0.iter().filter_map(move |y| overlap_parts(x.anchored, &x.parts, y.anchored, &y.parts))).max_by(f64::total_cmp)
}

/// [`overlap_readings`] of two paths as written, read under their roots.
#[cfg(test)]
fn overlap_in(a: &str, a_roots: &[String], b: &str, b_roots: &[String], home: &Home) -> Option<f64> {
    overlap_readings(&readings(a, a_roots, home)?, &readings(b, b_roots, home)?)
}

/// Whether two paths overlap ([`overlap`]), as the tests say it.
#[cfg(test)]
fn paths_overlap(a: &str, b: &str) -> bool {
    overlap(a, b).is_some()
}

/// What a duplicate's advisory says of the other thread: why it matched,
/// and when it leads, why: the claimed task it holds, the one its parent
/// holds (a helper works under its parent's claim), or that it started
/// earlier.
fn duplicate_said(words: String, leads: bool, claimed: Option<&crate::stale_work::ClaimedWork>) -> String {
    match (leads, claimed.map(|held| held.inherited)) {
        (true, Some(false)) => format!("{words}; it holds the claimed task and leads this work"),
        (true, Some(true)) => format!("{words}; its parent holds the claimed task and leads this work"),
        (true, None) => format!("{words}; it started earlier and leads this work"),
        (false, _) => words,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::command::{Command, TurnWanted};
    use pill_proto::{Envelope, ThreadState};
    use pill_record::RecordStore;

    const NOW: Millis = 1_900_000_000_000;
    const MINUTE: Millis = 60_000;

    /// A record of its own, and the member who owns it, to apply commands
    /// to as the hub would.
    struct World {
        store: SqliteStore,
        me: Actor,
        n: u32,
    }

    impl World {
        fn new() -> World {
            let mut store = SqliteStore::in_memory().unwrap();
            let member = store.init("A workspace", "The owner", NOW).unwrap();
            World { store, me: Actor::Member { member }, n: 0 }
        }

        fn try_apply(&mut self, actor: &Actor, name: &str, args: Value, at: Millis) -> Result<Value, String> {
            self.n += 1;
            let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).map_err(|err| format!("{name}: {err}"))?;
            let applied = self.store.apply(&Envelope::new(format!("c{}", self.n), actor.clone(), command), at).map_err(|why| format!("{name}: {why:?}"))?;
            Ok(serde_json::to_value(&applied.output).unwrap())
        }

        fn apply(&mut self, actor: &Actor, name: &str, args: Value) -> Value {
            self.try_apply(actor, name, args, NOW).unwrap_or_else(|why| panic!("{why}"))
        }

        /// What a command made, by its id.
        fn made(&mut self, name: &str, args: Value) -> String {
            let me = self.me.clone();
            let output = self.apply(&me, name, args);
            made_id(&output).unwrap_or_else(|| panic!("{name} made nothing: {output}"))
        }

        /// The same, as a thread.
        fn made_by(&mut self, thread: &str, name: &str, args: Value) -> String {
            let output = self.apply(&as_thread(thread), name, args);
            made_id(&output).unwrap_or_else(|| panic!("{name} made nothing: {output}"))
        }

        fn sealed_project(&mut self, name: &str) -> String {
            let project = self.made("project.create", json!({ "name": name }));
            let sealed = self.made("compartment.create", json!({ "name": format!("{name} compartment"), "sealed": true }));
            let me = self.me.clone();
            self.apply(&me, "project.set_compartment", json!({ "project": project, "compartment": sealed }));
            project
        }

        /// The thread works now: its turn started, or waits in the queue.
        fn work(&mut self, thread: &str) {
            let me = self.me.clone();
            self.apply(&me, "thread.send", json!({ "thread": thread, "text": "Go on" }));
            let wanted = TurnWanted { thread: ThreadId::parse(thread).unwrap(), person_waiting: false, move_up_only_if_queued: false };
            let _ = self.store.apply(&Envelope::new(format!("w-{thread}"), Actor::Hub, Command::HubTurnWanted(wanted)), NOW);
            let row = self.store.find::<Thread>(thread).unwrap().unwrap();
            assert!(matches!(row.state, ThreadState::Running | ThreadState::Queued), "{thread} works: {:?}", row.state);
        }

        fn sight(&self, thread: &str) -> Sight {
            crate::reads::sight_of(&self.store, self.store.find::<Thread>(thread).unwrap().unwrap()).unwrap()
        }
    }

    fn as_thread(thread: &str) -> Actor {
        Actor::Thread { thread: ThreadId::parse(thread).unwrap() }
    }

    fn choice(question: &str) -> Value {
        json!([{ "id": "d", "kind": "choice", "question": question, "required": true, "options": [{ "id": "a", "label": "Yes", "consequence": "." }, { "id": "b", "label": "No", "consequence": "." }] }])
    }

    #[test]
    fn paths_overlap_by_folder_never_by_a_shared_prefix_of_a_name() {
        assert!(paths_overlap("a/b", "a/b/c.rs"));
        assert!(paths_overlap("a/b/", "a/b"));
        assert!(paths_overlap("pill/crates/hub/src/runner.rs", "pill/crates/hub/src/runner.rs"));
        assert!(!paths_overlap("a/bar", "a/baz"));
        assert!(!paths_overlap("a/bar", "a/barn/c.rs"));
        assert!(paths_overlap("/Volumes/x/pill/pill/crates/hub/src/tools.rs", "pill/crates/hub"));
        assert!(paths_overlap("/Volumes/x/pill/pill/crates/hub", "pill/crates/hub/src/tools.rs"));
        assert!(!paths_overlap("/Volumes/x/pill/pill/crates/record/src/lib.rs", "pill/crates/hub/src/lib.rs"));
        assert!(!paths_overlap("/a/b", "/c/a/b"));
        assert!(!paths_overlap("/x/y/pill", "pill/crates"), "one part lined up is too little");
        assert!(!paths_overlap("", "a"));
    }

    #[test]
    fn a_short_relative_path_never_floats_into_another_repo() {
        assert!(!paths_overlap("/srv/repo-b/src/lib.rs", "src/lib.rs"));
        assert!(!paths_overlap("/srv/landing/src/css/site.css", "src/css"));
        assert!(!paths_overlap("/src/lib.rs", "src/lib.rs"), "two parts from the root are too few across anchors");
        assert!(paths_overlap("/srv/pill/pill/crates/hub/src/lib.rs", "crates/hub/src/lib.rs"));
    }

    #[test]
    fn a_glob_stands_for_its_folder() {
        assert!(paths_overlap("/srv/x/lab/public/more/set-a.js", "lab/public/more/set-*.js"));
        assert!(!paths_overlap("/srv/x/lab/public/less/set-a.js", "lab/public/more/set-*.js"));
        assert_eq!(parts("lab/public/more/set-*.js").1, ["lab", "public", "more"]);
        assert_eq!(parts("lab/public/more/set-?.js").1, ["lab", "public", "more"]);
    }

    #[test]
    fn a_bracketed_route_folder_is_a_literal_name_never_a_glob() {
        assert_eq!(parts("web/src/app/[locale]/page.tsx").1, ["web", "src", "app", "[locale]", "page.tsx"]);
        assert_eq!(parts("routes/{id}/index.ts").1, ["routes", "{id}", "index.ts"]);
        // Never its sibling routes.
        assert!(!paths_overlap("/srv/w/web/src/app/settings/page.tsx", "web/src/app/[locale]/page.tsx"));
        assert!(!paths_overlap("/srv/w/web/src/app/settings/page.tsx", "web/src/app/[locale]"));
        assert!(!paths_overlap("/srv/api/routes/users/index.ts", "routes/{id}/index.ts"));
        // Always itself, and what is in its folder.
        assert!(paths_overlap("/srv/w/web/src/app/[locale]/page.tsx", "web/src/app/[locale]/page.tsx"));
        assert!(paths_overlap("/srv/w/web/src/app/[locale]/page.tsx", "web/src/app/[locale]"));
        assert!(paths_overlap("/srv/w/web/src/app/[locale]/layout.tsx", "web/src/app/[locale]"));
        assert!(paths_overlap("/srv/api/routes/{id}/index.ts", "routes/{id}/index.ts"));
    }

    #[test]
    fn the_same_file_lines_up_closer_than_a_deeper_folder_and_that_closer_than_a_shallower_one() {
        let item = "/srv/pill/pill/crates/hub/src/gateway/retry.rs";
        let same = overlap(item, "pill/crates/hub/src/gateway/retry.rs").unwrap();
        let deep = overlap(item, "pill/crates/hub/src/gateway").unwrap();
        let shallow = overlap(item, "pill/crates/hub").unwrap();
        assert_eq!(same, 1.0);
        assert!(same > deep && deep > shallow, "{same} {deep} {shallow}");
    }

    #[test]
    fn a_tilde_is_the_home_folder_given_and_never_a_hardcoded_one() {
        let home = Home::at(Some("/home/someone/"));
        let none = Home::default();
        assert_eq!(home.expand("~"), "/home/someone");
        assert_eq!(home.expand("~/repo/crates/hub"), "/home/someone/repo/crates/hub");
        assert_eq!(home.expand("~other/repo"), "~other/repo", "another user's home is not ours to guess");
        assert_eq!(none.expand("~/repo"), "~/repo");
        assert!(Home::at(Some("relative/home")).0.is_none(), "only an absolute home");
        assert!(overlap_in("~/repo/crates/hub", &[], "/home/someone/repo/crates/hub/src/lib.rs", &[], &home).is_some());
        assert!(overlap_in("/home/someone/repo/crates/hub/src/lib.rs", &[], "~/repo/crates/hub", &[], &home).is_some());
        assert!(overlap_in("~/repo/crates/hub", &[], "/home/someone/repo/crates/hub/src/lib.rs", &[], &none).is_none(), "an unknown home lines nothing up");
        assert!(overlap_in("~/repo/crates/hub", &[], "/home/else/repo/crates/hub/src/lib.rs", &[], &home).is_none());
    }

    #[test]
    fn a_short_relative_path_lines_up_under_its_projects_folder_and_never_under_anothers() {
        let home = Home::default();
        let roots = vec!["/srv/pill".to_owned()];
        // Two parts, read under the project's folder.
        assert!(overlap_in("/srv/pill/crates/hub/src/lib.rs", &[], "crates/hub", &roots, &home).is_some());
        assert!(overlap_in("crates/hub", &roots, "/srv/pill/crates/hub/src/lib.rs", &[], &home).is_some());
        assert!(overlap_in("src/css", &roots, "/srv/pill/src/css/site.css", &[], &home).is_some());
        // Under no shared root: still too short to float.
        assert!(overlap_in("/srv/repo-b/src/lib.rs", &[], "src/lib.rs", &[], &home).is_none());
        assert!(overlap_in("/srv/repo-b/src/lib.rs", &[], "src/lib.rs", &roots, &home).is_none(), "another repo's file is not under the project's folder");
        assert!(overlap_in("/srv/repo-a/src/lib.rs", &[], "/srv/repo-b/src/lib.rs", &[], &home).is_none());
        // Both relative, under one root: the same as written.
        assert!(overlap_in("crates/hub", &roots, "crates/hub/src/lib.rs", &roots, &home).is_some());
        assert!(overlap_in("crates/hub", &roots, "crates/record", &roots, &home).is_none());
    }

    /// `.`, `./`, `/` and `~` name no folder in particular, as the record
    /// reads them: under a project's folder or the home folder they would
    /// line up with everything, so they line up with nothing.
    #[test]
    fn a_path_naming_no_folder_lines_up_with_nothing_under_any_root() {
        let home = Home::at(Some("/home/someone"));
        let roots = vec!["/srv/pill".to_owned()];
        for nothing in ["", ".", "./", "/", "~", "~/", " . "] {
            assert!(readings(nothing, &roots, &home).is_none(), "`{nothing}`");
            assert!(overlap_in("/srv/pill/crates/hub/src/lib.rs", &[], nothing, &roots, &home).is_none(), "`{nothing}`");
            assert!(overlap_in("/home/someone/repo/src/lib.rs", &[], nothing, &roots, &home).is_none(), "`{nothing}`");
        }
        // A real path under `.` still reads as itself.
        assert!(overlap_in("/srv/pill/crates/hub/src/lib.rs", &[], "./crates/hub", &roots, &home).is_some());
        // A relative path is read as written and once per root, each cut
        // into its parts once.
        let read = readings("crates/hub", &roots, &home).unwrap();
        let cut: Vec<(bool, Vec<String>)> = read.0.into_iter().map(|r| (r.anchored, r.parts)).collect();
        assert_eq!(cut, [(false, vec!["crates".to_owned(), "hub".to_owned()]), (true, vec!["srv".to_owned(), "pill".to_owned(), "crates".to_owned(), "hub".to_owned()])]);
        // `*` and `./.` name no folder either.
        for nothing in ["*", "./.", "./*.rs"] {
            assert!(readings(nothing, &roots, &home).is_none(), "`{nothing}`");
        }
        // Two relative paths under different roots still line up through
        // them: `hub/src` kept under `/srv/pill/crates`, `crates/hub` under
        // `/srv/pill`.
        let under = vec!["/srv/pill/crates".to_owned()];
        assert!(overlap_in("hub/src", &under, "crates/hub", &roots, &home).is_some());
        assert!(overlap_in("hub/src", &[], "crates/hub", &[], &home).is_none(), "as written they never meet");
    }

    /// A thread may no longer register `.` as its focus (the record refuses
    /// it); one that kept `.` from before is told of no item under the
    /// project's folder, so only the thread focused on a file there is.
    #[test]
    fn a_thread_focused_on_dot_overlaps_no_item() {
        // In a file, so `.` can be written as an older record kept it.
        let dir = std::env::temp_dir().join(format!("pill-collision-dot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("record.db");
        let mut store = SqliteStore::open(&path).unwrap();
        let member = store.init("A workspace", "The owner", NOW).unwrap();
        let mut w = World { store, me: Actor::Member { member }, n: 0 };
        let design = w.made("project.create", json!({ "name": "Design" }));
        // The project's folder: `.` read under it would be all of it.
        let me = w.me.clone();
        w.apply(&me, "project.set_sent", json!({ "project": design, "sent": { "folders": ["/srv/pill"] } }));
        assert_eq!(project_roots(&w.store, &design, &Home::default()), ["/srv/pill"]);
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let refused = w.try_apply(&me, "thread.create", json!({ "project": design, "title": "Peer", "short_desc": "Everything.", "focus_paths": ["."] }), NOW);
        assert!(refused.as_ref().is_err_and(|why| why.contains("focus path `.`")), "{refused:?}");
        let peer = w.made("thread.create", json!({ "project": design, "title": "Peer", "short_desc": "Everything.", "focus_paths": ["docs/everything.md"] }));
        let raw = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(raw.execute("UPDATE thread_registry SET focus_paths_json = '[\".\"]' WHERE thread_id = ?1", [peer.as_str()]).unwrap(), 1);
        drop(raw);
        let kept = w.store.registration(&ThreadId::parse(&peer).unwrap()).unwrap().expect("registered").focus_paths;
        assert_eq!(kept, ["."], "the premise: `.` kept as an older record kept it");
        let near = w.made("thread.create", json!({ "project": design, "title": "Near", "short_desc": "Runner work.", "focus_paths": ["pill/crates/hub/src/runner.rs"] }));
        w.work(&peer);
        w.work(&near);
        let sight = w.sight(&caller);
        let caller = ThreadId::parse(&caller).unwrap();
        let paths = vec!["/srv/pill/pill/crates/hub/src/runner.rs".to_owned()];
        let told: Vec<String> = focus_overlaps(&w.store, &sight, &caller, &design, &paths, NOW, &Home::default()).into_iter().map(|(_, a)| a.id).collect();
        assert_eq!(told, [near], "never the thread focused on `.`");
    }

    #[test]
    fn a_sibling_worktree_reads_as_its_repo_and_another_repo_never_does() {
        let home = Home::default();
        let main = "/Volumes/x/pill/pill/crates/hub/src/tools.rs";
        let a = "/Volumes/x/pill-wt-a/pill/crates/hub/src/tools.rs";
        let b = "/Volumes/x/pill-wt-b/pill/crates/hub/src/tools.rs";
        assert_eq!(overlap(a, main), Some(1.0));
        assert_eq!(overlap(a, b), Some(1.0));
        assert!(overlap("/Volumes/x/pill-wt-a/pill/crates/hub", main).is_some());
        assert!(overlap("/Volumes/x/pill-wt-a/pill/crates/record/src/lib.rs", main).is_none());
        assert!(overlap("/srv/repo-a/src/lib.rs", "/srv/repo-b/src/lib.rs").is_none());
        assert!(overlap("/srv/other-wt-a/src/lib.rs", "/srv/pill/src/lib.rs").is_none(), "another repo's worktree");
        assert_eq!(worktree_of("-wt-a"), "-wt-a");
        assert_eq!(worktree_of("pill-wt-"), "pill-wt-");
        // A relative focus path, read under its thread's worktree.
        let roots = vec!["/Volumes/x/pill-wt-c".to_owned()];
        assert!(overlap_in(main, &[], "crates/hub", &[], &home).is_none(), "two parts float nowhere");
        assert!(overlap_in(main, &[], "pill/crates/hub", &roots, &home).is_some());
        assert!(overlap_in("/Volumes/x/pill/crates/hub/src/tools.rs", &[], "crates/hub", &roots, &home).is_some());
    }

    #[test]
    fn similar_words_need_two_shared_and_unrelated_ones_never_match() {
        let w = |s: &str| tokens(s);
        assert!(similarity(&w("Choose the database for the event store"), &w("Database choice for event store")).is_some());
        assert!(similarity(&w("Approve the Hetzner server spend"), &w("Rename the landing page hero")).is_none());
        assert!(similarity(&w("Fix the login page"), &w("Polish the pricing page")).is_none(), "one shared word is not enough");
        assert_eq!(tokens("The, a; to is-it Runner.rs"), ["runner".to_owned()].into_iter().collect::<BTreeSet<_>>());
    }

    #[test]
    fn a_code_with_a_digit_is_a_word_so_two_waves_never_read_the_same() {
        let (a, b) = (tokens("HM-4a Step 2 Review 1"), tokens("HM-7 Step 2 Review 1"));
        assert!(a.contains("4a") && b.contains("7") && !a.contains("hm"), "{a:?} {b:?}");
        let score = similarity(&a, &b).map_or(0.0, |(s, _)| s);
        assert!(score < 1.0, "{score}");
    }

    fn corpus_of(titles: &[&str]) -> (Vec<Words>, Corpus) {
        let words: Vec<Words> = titles.iter().map(|t| Words::of(t, "")).collect();
        let corpus = Corpus::of(&words);
        (words, corpus)
    }

    #[test]
    fn among_many_waves_their_boilerplate_never_makes_two_alike_and_a_real_duplicate_still_does() {
        let (w, corpus) = corpus_of(&[
            "HM-4a Step 2 Review 1",
            "HM-7 Step 2 Review 1",
            "HM-3 Step 2 Review 1",
            "HM-5 Step 1 Implement",
            "HM-6 Step 5 Review 2",
            "Wire the gateway retry budget",
            "Gateway retry budget wiring",
        ]);
        assert!(corpus.weighed());
        assert!(w[1].like(&w[0], &corpus).is_none(), "HM-7 is not HM-4a");
        assert!(w[1].like(&w[2], &corpus).is_none(), "nor HM-3");
        let (_, shared) = w[6].like(&w[5], &corpus).expect("a real duplicate");
        assert_eq!(shared, "budget, gateway, retry");
        let again = Words::of("HM-7 Step 2 Review 1", "");
        let (score, _) = again.like(&w[1], &corpus).expect("the same wave step twice");
        assert_eq!(score, 1.0);
        // A step and the common words weigh least; a bare number less
        // than a word as common.
        assert!(corpus.weight("step") < corpus.weight("review"), "{} {}", corpus.weight("step"), corpus.weight("review"));
        assert!(corpus.weight("2") < corpus.weight("review"));
        assert!(corpus.weight("gateway") > corpus.weight("review"));
    }

    /// A duplicate that differs only by a number (a version, a pull
    /// request, a date, a port, a round) among unrelated rows is still
    /// told: each side's own code vetoes a match only when nothing rarer
    /// than what most rows say is shared.
    #[test]
    fn a_duplicate_differing_only_by_a_number_is_still_told_among_many_rows() {
        let fillers = ["Rename the landing page hero", "Approve the Hetzner server spend"];
        for (new, old, words) in [
            ("Upgrade tokio to 1.40", "Upgrade tokio to 1.41", "tokio"),
            ("Fix flaky collision_advisories test (#8422)", "collision_advisories test flaky under nextest (#8432)", "flaky"),
            ("Never push to main without Review 2 (Dec 10)", "Never push to main without Review 2 approval (Dec 11)", "push"),
            ("Port 8080 conflict in dev server", "Dev server port conflict on 3000", "conflict"),
            ("Gateway retry budget round 2", "Gateway retry budget follow-up from PR 8163", "gateway"),
        ] {
            // Three rows (N = 3: the pair's shared words are held by two)
            // and four (N = 4).
            for n in [3, 4] {
                let texts: Vec<&str> = [new, old].into_iter().chain(fillers.iter().copied().take(n - 2)).collect();
                let (w, corpus) = corpus_of(&texts);
                assert!(corpus.weighed());
                let (_, shared) = w[0].like(&w[1], &corpus).unwrap_or_else(|| panic!("N = {n}: `{new}` is `{old}`"));
                assert!(shared.contains(words), "N = {n}: {new}: {shared}");
                assert!(w[2..].iter().all(|filler| w[0].like(filler, &corpus).is_none()), "N = {n}: {new}: never a filler");
            }
        }
        // Three waves at the same step share only boilerplate, held by all
        // three: apart in three rows and in four.
        for extra in [None, Some(fillers[0])] {
            let texts: Vec<&str> = ["HM-7 Step 2 Review 1", "HM-4a Step 2 Review 1", "HM-3 Step 2 Review 1"].into_iter().chain(extra).collect();
            let (w, corpus) = corpus_of(&texts);
            assert!(corpus.weighed());
            assert!(!corpus.distinctive("step") && !corpus.distinctive("review"), "{texts:?}");
            assert!(w[0].like(&w[1], &corpus).is_none(), "{texts:?}: HM-7 is not HM-4a");
            assert!(w[0].like(&w[2], &corpus).is_none() && w[1].like(&w[2], &corpus).is_none(), "{texts:?}");
        }
        // The rule's edges: two holders are always distinctive; from six
        // rows on, half of them are boilerplate.
        let (_, corpus) = corpus_of(&["alpha beta", "alpha gamma", "delta", "epsilon", "zeta", "eta"]);
        assert!(corpus.distinctive("alpha"));
        let (_, corpus) = corpus_of(&["alpha beta", "alpha gamma", "alpha delta", "epsilon", "zeta", "eta"]);
        assert!(!corpus.distinctive("alpha"), "three of six");
        let (_, corpus) = corpus_of(&["alpha beta", "alpha gamma", "alpha delta", "epsilon", "zeta", "eta", "theta"]);
        assert!(corpus.distinctive("alpha"), "three of seven");
    }

    #[test]
    fn two_rows_alone_are_weighed_evenly_as_they_always_were() {
        let (w, corpus) = corpus_of(&["HM-4a Step 2 Review 1", "HM-7 Step 2 Review 1"]);
        assert!(!corpus.weighed());
        assert_eq!(corpus.weight("step"), 1.0);
        assert_eq!(w[1].like(&w[0], &corpus), similarity(&w[1].title, &w[0].title), "small corpora keep full recall");
        assert!(w[1].like(&w[0], &corpus).is_some());
    }

    #[test]
    fn the_shared_words_are_said_rarest_first() {
        let (w, corpus) = corpus_of(&["Event store database backups", "Event store database backups restore drill", "Event store database sizing", "Event store database hosting"]);
        let (_, shared) = w[1].like(&w[0], &corpus).unwrap();
        assert_eq!(shared, "backups, database, event, store", "the rarest first, then in order");
        let (_, shared) = similarity(&tokens("zeta alpha beta"), &tokens("zeta alpha gamma")).unwrap();
        assert_eq!(shared, "alpha, zeta", "evenly weighed: in order");
    }

    fn adv(kind: &'static str, id: &str) -> CollisionAdvisory {
        CollisionAdvisory { kind, id: id.into(), title: id.into(), thread: None, match_reason: String::new() }
    }

    #[test]
    fn ranking_is_best_first_newest_first_on_ties_one_per_row_and_at_most_three() {
        let a = |id: &str| adv("similar_open_ask", id);
        let found = vec![(0.4, a("ask_b")), (0.9, a("ask_a")), (0.4, a("ask_a")), (0.5, a("ask_c")), (0.6, a("ask_d"))];
        let ids: Vec<String> = ranked(found, None).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["ask_a", "ask_d", "ask_c"]);
        let tied = vec![(0.5, a("ask_01")), (0.5, a("ask_03")), (0.5, a("ask_02"))];
        let ids: Vec<String> = ranked(tied, None).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["ask_03", "ask_02", "ask_01"], "a later id first");
    }

    #[test]
    fn a_similar_open_item_keeps_a_place_among_three_overlaps() {
        let found = vec![
            (0.95, adv("focus_path_overlap", "thr_1")),
            (0.9, adv("focus_path_overlap", "thr_2")),
            (0.85, adv("focus_path_overlap", "thr_3")),
            (0.6, adv("similar_open_item", "itm_1")),
            (0.5, adv("similar_open_item", "itm_2")),
        ];
        let ids: Vec<String> = ranked(found.clone(), Some("similar_open_item")).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["thr_1", "thr_2", "itm_1"]);
        let ids: Vec<String> = ranked(found, None).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["thr_1", "thr_2", "thr_3"]);
    }

    #[test]
    fn an_id_is_found_however_its_letters_are_cased() {
        assert_eq!(canonical(" ITM_01abcdefghjkmnpqrstvwxyz0 "), "itm_01ABCDEFGHJKMNPQRSTVWXYZ0");
        assert!(same("itm_01ABC", " ITM_01abc "));
    }

    /// A thread of an open project started under a sealed project's
    /// thread ("Crossed", as `tests/threads_index.rs` names it) is seen
    /// by neither side, though it is in the caller's own project: while it
    /// works with the same focus paths as a peer of that project, the
    /// caller's advisories name the peer and never it. The item claimed is
    /// found by its id in any case, and one the caller may not see tells
    /// nothing.
    #[test]
    fn a_working_straddler_under_a_sealed_parent_is_never_told_and_a_working_peer_is() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let client = w.sealed_project("Client A");
        let focus = ["pill/crates/hub/src/gateway/"];
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let audit = w.made("thread.create", json!({ "project": client, "title": "Client A audit" }));
        let crossed =
            w.made("thread.create", json!({ "project": design, "title": "Crossed", "short_desc": "Open project, sealed root.", "focus_paths": focus, "parent": { "thread": audit, "as": "helper" } }));
        let peer = w.made("thread.create", json!({ "project": design, "title": "Peer", "short_desc": "Gateway work.", "focus_paths": focus }));
        let sealed_peer = w.made("thread.create", json!({ "project": client, "title": "Client A gateway", "short_desc": "Gateway work.", "focus_paths": focus }));
        for thread in [&crossed, &peer, &sealed_peer] {
            w.work(thread);
        }
        // The straddler is there to find: the member's index lists it as
        // working, so only the caller's sight keeps it out.
        let every: ThreadsIndexArgs = serde_json::from_value(json!({ "status": "working", "include_history": false, "all_projects": true })).unwrap();
        let listed: Vec<String> = w.store.threads_index(&w.me, &every, NOW).unwrap().threads.into_iter().map(|t| t.thread.to_string()).collect();
        assert!(listed.contains(&crossed) && listed.contains(&peer), "{listed:?}");

        let me = w.me.clone();
        let filed = w.apply(&me, "item.file", json!({ "project": design, "title": "Gateway retry budget", "paths": ["/srv/pill/pill/crates/hub/src/gateway/retry.rs"], "auto_dispatch": false }));
        let item = filed["item"].as_str().unwrap().to_owned();
        let sealed_item = w.made("item.file", json!({ "project": client, "title": "Client A gateway retry budget", "paths": ["/srv/pill/pill/crates/hub/src/gateway/retry.rs"], "auto_dispatch": false }));
        let caller = ThreadId::parse(&caller).unwrap();
        let lower = item.to_lowercase();
        for (tool, args, output) in [
            ("item_claim", json!({ "item": item }), Value::Null),
            ("item_claim", json!({ "item": lower }), Value::Null),
            ("item_file", json!({}), json!({ "kind": "filed", "item": item, "how": "new" })),
        ] {
            let found = advisories(&w.store, &caller, tool, &args, &output, NOW).unwrap();
            assert!(found.iter().any(|a| a.kind == "focus_path_overlap" && a.id == peer), "{tool} {args}: the peer is told: {found:?}");
            let said = serde_json::to_string(&found).unwrap();
            for never in [&crossed, &audit, &client, &sealed_peer, &sealed_item] {
                assert!(!said.contains(never.as_str()), "{tool}: {never} leaked: {said}");
            }
            assert!(!said.contains("Crossed") && !said.contains("Client A"), "{tool}: {said}");
        }
        // An item the caller may not see: nothing, however it is named.
        for id in [sealed_item.clone(), sealed_item.to_lowercase()] {
            let found = advisories(&w.store, &caller, "item_claim", &json!({ "item": id }), &Value::Null, NOW).unwrap();
            assert!(found.is_empty(), "a sealed item tells nothing: {found:?}");
        }
        // Not an item's id at all: nothing, and no error.
        assert!(advisories(&w.store, &caller, "item_claim", &json!({ "item": "out_nothing" }), &Value::Null, NOW).unwrap().is_empty());
    }

    /// Two working peers with the same focus, both registered an hour
    /// apart from now as far as their fields go; one has since confirmed
    /// its registration unchanged (only `verified_at` moves). It is as
    /// fresh as a new registration, so it scores above the other.
    #[test]
    fn a_registration_confirmed_unchanged_counts_as_fresh() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let focus = json!(["pill/crates/hub/src/runner.rs"]);
        let fields = |title: &str| json!({ "title": title, "short_desc": format!("{title}, now"), "focus_paths": focus });
        let fresh = w.made("thread.create", json!({ "project": design, "title": "Fresh" }));
        let quiet = w.made("thread.create", json!({ "project": design, "title": "Quiet" }));
        for (thread, title) in [(&fresh, "Fresh"), (&quiet, "Quiet")] {
            w.try_apply(&as_thread(thread), "thread.register", fields(title), NOW).unwrap();
            w.work(thread);
        }
        let later = NOW + 40 * MINUTE;
        w.try_apply(&as_thread(&fresh), "thread.register", fields("Fresh"), later).unwrap();
        let every: ThreadsIndexArgs = serde_json::from_value(json!({ "status": "working", "include_history": false, "all_projects": true })).unwrap();
        let index = w.store.threads_index(&w.me, &every, later).unwrap();
        let entry = |id: &str| index.threads.iter().find(|t| t.thread.as_str() == id).cloned().unwrap();
        let (f, q) = (entry(&fresh), entry(&quiet));
        assert_eq!(f.updated_at, q.updated_at, "the fields of neither changed");
        assert!(f.verified_at > q.verified_at && f.verified_at == later, "{} {}", f.verified_at, q.verified_at);
        assert!(!f.stale && !q.stale);

        let sight = w.sight(&caller);
        let caller = ThreadId::parse(&caller).unwrap();
        let paths = vec!["/srv/pill/pill/crates/hub/src/runner.rs".to_owned()];
        let found = focus_overlaps(&w.store, &sight, &caller, &design, &paths, later, &Home::default());
        let score = |id: &str| found.iter().find(|(_, a)| a.id == id).map(|(s, _)| *s).unwrap_or_else(|| panic!("{id} told: {found:?}"));
        assert!(score(&fresh) > score(&quiet), "{} {}", score(&fresh), score(&quiet));
    }

    /// A working thread the index lists for the caller is named only if
    /// the caller's sight sees it too.
    #[test]
    fn a_working_thread_the_sight_does_not_see_is_never_named_though_the_index_lists_it() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let peer = w.made("thread.create", json!({ "project": design, "title": "Peer", "short_desc": "Runner work.", "focus_paths": ["pill/crates/hub/src/runner.rs"] }));
        w.work(&peer);
        let mut sight = w.sight(&caller);
        let caller = ThreadId::parse(&caller).unwrap();
        let paths = vec!["/srv/pill/pill/crates/hub/src/runner.rs".to_owned()];
        let told = |sight: &Sight| focus_overlaps(&w.store, sight, &caller, &design, &paths, NOW, &Home::default()).into_iter().map(|(_, a)| a.id).collect::<Vec<_>>();
        assert_eq!(told(&sight), std::slice::from_ref(&peer));
        sight.threads.remove(&ThreadId::parse(&peer).unwrap());
        assert!(told(&sight).is_empty(), "the sight holds it back");
    }

    /// The targeted read of asks, items, outcomes and rules decides every
    /// row exactly as the whole-record read does, for a thread of an open
    /// project, a sealed project's, a straddler, and one outside any
    /// project: sealed, cross-project, unowned and workspace rows alike.
    #[test]
    fn the_targeted_read_sees_exactly_what_the_whole_record_read_sees() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let ops = w.made("project.create", json!({ "name": "Ops" }));
        let client = w.sealed_project("Client A");
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let operator = w.made("thread.create", json!({ "project": ops, "title": "Operator" }));
        let audit = w.made("thread.create", json!({ "project": client, "title": "Client A audit" }));
        let crossed = w.made("thread.create", json!({ "project": design, "title": "Crossed", "parent": { "thread": audit, "as": "helper" } }));
        let mut callers = vec![caller.clone(), operator.clone(), audit.clone(), crossed.clone()];
        // A thread outside any project, and its own item, where the record
        // lets a member make them.
        let me = w.me.clone();
        if let Ok(output) = w.try_apply(&me, "thread.create", json!({ "title": "Loner" }), NOW) {
            if let Some(loner) = made_id(&output) {
                let _ = w.try_apply(&me, "item.file", json!({ "thread": loner, "title": "Loner chore", "auto_dispatch": false }), NOW);
                callers.push(loner);
            }
        }
        // Every caller's own ask, the sealed thread's and the straddler's
        // too, and a proposal's: the asks compared are never none.
        let mut asks: BTreeSet<String> = BTreeSet::new();
        for (thread, title) in [(&caller, "Design question"), (&operator, "Ops question"), (&audit, "Client A question"), (&crossed, "Crossed question")] {
            asks.insert(w.made_by(thread, "ask.raise", json!({ "title": title, "context": "A test ask: the design review wants a yes or no on shipping the new layout this week. Yes ships it, no holds it for one more pass. I recommend yes, since the review found nothing blocking.", "blocking": false, "parts": choice("Ship the new layout this week?") })));
        }
        asks.insert(w.made_by(&caller, "outcome.propose", json!({ "title": "Design polish", "statement": "Make it finished." })));
        // A `To send` ask merged from two design threads' drafts to one
        // person, the second on an item a third design thread owes: it is
        // read by every draft merged into it (`Seer::ask_seen`), so the
        // targeted read loads the merged draft's thread, its item and that
        // item's owner, none of which the ask's own row names.
        let copy = w.made("thread.create", json!({ "project": design, "title": "Copy" }));
        let owing = w.made("thread.create", json!({ "project": design, "title": "Owing" }));
        let owed = w.made("item.file", json!({ "project": design, "thread": owing, "title": "Tell Dana the date", "auto_dispatch": false }));
        let draft = |thread: &str, item: Option<&str>| {
            json!({ "thread": thread, "item": item, "title": "To send", "blocking": false, "parts": [{ "kind": "draft", "recipient": "Dana", "text": "The launch is on the 4th.", "required": true }] })
        };
        let merged = w.made("ask.raise", draft(&caller, None));
        assert_eq!(w.made("ask.raise", draft(&copy, Some(&owed))), merged, "the premise: the second draft is merged into the first");
        assert_eq!(w.store.find::<Ask>(&merged).unwrap().unwrap().merged.len(), 2, "the premise: two drafts merged");
        asks.insert(merged.clone());
        for project in [&design, &ops, &client] {
            w.made("item.file", json!({ "project": project, "title": "An item", "auto_dispatch": false }));
            w.made("outcome.create", json!({ "project": project, "title": "An outcome" }));
            w.made("rule.add", json!({ "scope": { "kind": "project", "project": project }, "text": "A project rule." }));
        }
        let _ = w.made_by(&caller, "item.file", json!({ "project": design, "title": "Filed by a thread", "auto_dispatch": false }));
        w.made("rule.add", json!({ "scope": { "kind": "workspace" }, "text": "A workspace rule." }));

        let rows = |collection: RowCollection| -> Vec<Value> {
            match collection {
                RowCollection::Asks => w.store.all::<Ask>().unwrap().iter().map(as_json).collect(),
                RowCollection::Items => w.store.all::<Item>().unwrap().into_iter().filter(|i| i.state.owed()).map(|i| as_json(&i)).collect(),
                RowCollection::Outcomes => w.store.all::<Outcome>().unwrap().iter().map(as_json).collect(),
                RowCollection::Rules => w.store.all::<Rule>().unwrap().iter().map(as_json).collect(),
                other => panic!("{other:?}"),
            }
        };
        let ids = |rows: Vec<Value>| -> BTreeSet<String> { rows.into_iter().filter_map(|r| text(&r["id"])).collect() };
        assert_eq!(asks.len(), 6);
        assert!(asks.is_subset(&ids(rows(RowCollection::Asks))), "{asks:?}");
        let mut differ = false;
        for thread in &callers {
            let sight = w.sight(thread);
            for collection in [RowCollection::Asks, RowCollection::Items, RowCollection::Outcomes, RowCollection::Rules] {
                let whole = ids(crate::reads::seen_rows(&w.store, &sight, collection).unwrap());
                let all = rows(collection);
                let total = all.len();
                let targeted = ids(crate::reads::seen_among(&w.store, &sight, collection, all).unwrap());
                assert_eq!(whole, targeted, "{thread} reading {collection:?}");
                differ |= whole.len() < total;
                // A narrowed read sees the same of what it is given.
                let one = rows(collection).into_iter().take(1).collect::<Vec<_>>();
                let first = ids(one.clone());
                let seen_one = ids(crate::reads::seen_among(&w.store, &sight, collection, one).unwrap());
                assert_eq!(seen_one, first.intersection(&whole).cloned().collect::<BTreeSet<_>>(), "{thread} reading one of {collection:?}");
            }
        }
        assert!(differ, "some caller is kept from some row: the test reads walls");
        // The merged ask is read, targeted, by the threads of its own
        // drafts, and by neither the sealed project's thread nor the
        // straddler.
        let reads_merged = |thread: &str| ids(crate::reads::seen_among(&w.store, &w.sight(thread), RowCollection::Asks, rows(RowCollection::Asks)).unwrap()).contains(&merged);
        assert!(reads_merged(&caller) && reads_merged(&copy), "a merged draft's own thread reads it");
        assert!(!reads_merged(&audit) && !reads_merged(&crossed), "a merged ask is read across a wall");
        // The sealed project's rows reach none but its own.
        let client_rows: BTreeSet<String> = ids(rows(RowCollection::Outcomes).into_iter().filter(|o| o["project"] == client.as_str()).collect());
        for thread in [&caller, &operator, &crossed] {
            let seen = ids(crate::reads::seen_among(&w.store, &w.sight(thread), RowCollection::Outcomes, rows(RowCollection::Outcomes)).unwrap());
            assert!(seen.is_disjoint(&client_rows), "{thread}");
        }
        let seen = ids(crate::reads::seen_among(&w.store, &w.sight(&audit), RowCollection::Outcomes, rows(RowCollection::Outcomes)).unwrap());
        assert!(client_rows.is_subset(&seen));
    }

    /// The caller's sight told only for the threads the rows name
    /// (`reads::sight_among`, what `advisories_in` reads by) answers every
    /// one of them as its whole sight (`reads::sight_of`) does, across a
    /// sealed wall, for a straddler, through a `To send` ask's merged
    /// drafts and the item a draft part closes once sent (`Draft.then`),
    /// and for the working threads whose focus overlaps: so the rows seen,
    /// the threads named and the overlaps told are the same.
    #[test]
    fn the_point_sight_answers_every_named_thread_as_the_whole_sight_does() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let ops = w.made("project.create", json!({ "name": "Ops" }));
        let client = w.sealed_project("Client A");
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let operator = w.made("thread.create", json!({ "project": ops, "title": "Operator" }));
        let audit = w.made("thread.create", json!({ "project": client, "title": "Client A audit" }));
        let crossed = w.made("thread.create", json!({ "project": design, "title": "Crossed", "parent": { "thread": audit, "as": "helper" } }));
        let behind_wall = w.made("thread.create", json!({ "title": "Client A errands", "parent": { "thread": audit, "as": "helper" } }));
        let callers = [&caller, &operator, &audit, &crossed, &behind_wall];
        for (thread, title) in [(&caller, "Design question"), (&operator, "Ops question"), (&audit, "Client A question"), (&crossed, "Crossed question")] {
            w.made_by(thread, "ask.raise", json!({ "title": title, "context": "A test ask: the design review wants a yes or no on shipping the new layout this week. Yes ships it, no holds it for one more pass. I recommend yes, since the review found nothing blocking.", "blocking": false, "parts": choice("Ship the new layout this week?") }));
        }
        // A `To send` ask merged from two drafts, the second on an item a
        // third thread owes; and a draft that closes another thread's item
        // once sent.
        let copy = w.made("thread.create", json!({ "project": design, "title": "Copy" }));
        let owing = w.made("thread.create", json!({ "project": design, "title": "Owing" }));
        let owed = w.made("item.file", json!({ "project": design, "thread": owing, "title": "Tell Dana the date", "auto_dispatch": false }));
        let draft = |thread: &str, item: Option<&str>| {
            json!({ "thread": thread, "item": item, "title": "To send", "blocking": false, "parts": [{ "kind": "draft", "recipient": "Dana", "text": "The launch is on the 4th.", "required": true }] })
        };
        let merged = w.made("ask.raise", draft(&caller, None));
        assert_eq!(w.made("ask.raise", draft(&copy, Some(&owed))), merged, "the premise: the second draft is merged into the first");
        let closer = w.made("thread.create", json!({ "project": ops, "title": "Closer" }));
        let to_close = w.made("item.file", json!({ "project": ops, "thread": closer, "title": "Tell Sam the venue", "auto_dispatch": false }));
        let then = w.made(
            "ask.raise",
            json!({ "thread": operator, "title": "To send to Sam", "blocking": false, "parts": [{ "kind": "draft", "recipient": "Sam", "text": "The venue is booked.", "required": true, "then": to_close }] }),
        );
        let then_row = w.store.find::<Ask>(&then).unwrap().unwrap();
        assert!(
            then_row.parts.iter().any(|p| matches!(&p.spec, PartSpec::Draft { then: Some(item), .. } if item.as_str() == to_close)),
            "the premise: a draft part names the item it closes"
        );
        for project in [&design, &ops, &client] {
            w.made("item.file", json!({ "project": project, "title": "An item", "auto_dispatch": false }));
            w.made("outcome.create", json!({ "project": project, "title": "An outcome" }));
            w.made("rule.add", json!({ "scope": { "kind": "project", "project": project }, "text": "A project rule." }));
        }
        // Working threads with focus paths, either side of the wall.
        let peer = w.made("thread.create", json!({ "project": design, "title": "Peer", "short_desc": "Runner work.", "focus_paths": ["pill/crates/hub/src/runner.rs"] }));
        let sealed_peer = w.made("thread.create", json!({ "project": client, "title": "Sealed peer", "short_desc": "Runner work.", "focus_paths": ["pill/crates/hub/src/runner.rs"] }));
        w.work(&peer);
        w.work(&sealed_peer);

        let rows = |collection: RowCollection| -> Vec<Value> {
            match collection {
                RowCollection::Asks => w.store.all::<Ask>().unwrap().iter().map(as_json).collect(),
                RowCollection::Items => w.store.all::<Item>().unwrap().into_iter().filter(|i| i.state.owed()).map(|i| as_json(&i)).collect(),
                RowCollection::Outcomes => w.store.all::<Outcome>().unwrap().iter().map(as_json).collect(),
                RowCollection::Rules => w.store.all::<Rule>().unwrap().iter().map(as_json).collect(),
                other => panic!("{other:?}"),
            }
        };
        let paths = vec!["/srv/pill/pill/crates/hub/src/runner.rs".to_owned()];
        let mut differ = false;
        for thread in callers {
            let row = w.store.find::<Thread>(thread).unwrap().unwrap();
            let whole = w.sight(thread);
            for collection in [RowCollection::Asks, RowCollection::Items, RowCollection::Outcomes, RowCollection::Rules] {
                let all = rows(collection);
                let named = crate::reads::threads_named(&w.store, &all.iter().collect::<Vec<_>>()).unwrap();
                let point = crate::reads::sight_among(&w.store, &row, named.iter().cloned()).unwrap();
                for id in &named {
                    assert_eq!(point.sees_thread_id(id), whole.sees_thread_id(id), "{thread} seeing {id} reading {collection:?}");
                    assert_eq!(point.held.contains(id), whole.held.contains(id), "{thread} holding {id}");
                    assert_eq!(point.sealed_from.contains(id), whole.sealed_from.contains(id), "{thread} sealed from {id}");
                    assert_eq!(point.granted_threads.contains(id), whole.granted_threads.contains(id), "{thread} granted {id}");
                    differ |= !whole.sees_thread_id(id);
                }
                assert_eq!((&point.projects, &point.compartments, point.unowned, point.reads_assistant, &point.member), (&whole.projects, &whole.compartments, whole.unowned, whole.reads_assistant, &whole.member));
                let seen = |sight: &Sight| crate::reads::seen_among(&w.store, sight, collection, all.clone()).unwrap();
                assert_eq!(seen(&point), seen(&whole), "{thread} reading {collection:?}");
                // Each row alone, told only of the threads it names.
                for one in &all {
                    let named = crate::reads::threads_named(&w.store, &[one]).unwrap();
                    let point = crate::reads::sight_among(&w.store, &row, named).unwrap();
                    let seen = |sight: &Sight| crate::reads::seen_among(&w.store, sight, collection, vec![one.clone()]).unwrap();
                    assert_eq!(seen(&point), seen(&whole), "{thread} reading {}", one["id"]);
                }
            }
            // The working threads told, as the whole sight tells them.
            let me = ThreadId::parse(thread).unwrap();
            let ids = |found: Vec<(f64, CollisionAdvisory)>| found.into_iter().map(|(_, a)| a.id).collect::<Vec<_>>();
            for project in [&design, &client] {
                let by_whole = ids(focus_overlaps(&w.store, &whole, &me, project, &paths, NOW, &Home::default()));
                let by_point = ids(focus_overlaps_seen(&w.store, &me, project, &paths, NOW, &Home::default(), |named| crate::reads::sight_among(&w.store, &row, named.iter().cloned()).map(Cow::Owned)).unwrap());
                assert_eq!(by_point, by_whole, "{thread} told of {project}'s working threads");
            }
        }
        assert!(differ, "some caller is walled from some thread: the test reads walls");
        // The merged ask and the draft's: read by the drafts' own side, and
        // not across the wall.
        let reads = |thread: &str, ask: &str| {
            let row = w.store.find::<Thread>(thread).unwrap().unwrap();
            let all = rows(RowCollection::Asks);
            let point = crate::reads::sight_among(&w.store, &row, crate::reads::threads_named(&w.store, &all.iter().collect::<Vec<_>>()).unwrap()).unwrap();
            crate::reads::seen_among(&w.store, &point, RowCollection::Asks, all).unwrap().iter().any(|a| a["id"] == ask)
        };
        assert!(reads(&caller, &merged) && reads(&copy, &merged), "a merged draft's own thread reads it");
        assert!(!reads(&audit, &merged) && !reads(&crossed, &merged) && !reads(&behind_wall, &merged), "a merged ask is read across a wall");
        assert!(reads(&operator, &then) && !reads(&audit, &then), "the draft's ask is read by its side alone");
    }

    /// Asks whose setting and sign-in parts name a connection are read
    /// alike by the caller's sight told only for the threads the rows name
    /// (`reads::sight_among`) and by its whole sight, targeted
    /// (`seen_among`) and whole (`seen_rows`), with nothing panicking: the
    /// record weighs the parts with its own viewer of the caller
    /// (`ask_sealed_for`), never the partial sight. A sign-in naming a
    /// sealed project's connection is held from open work; one naming an
    /// open connection, and a thread's setting changing that connection's
    /// reach, are read by open work (the other open project's too), never
    /// by the sealed thread or the straddler. So are the caller's settings
    /// naming a routine (`routine.update`, `routine.remove`), decided on a
    /// partial sight without reading the routine through it: one changing
    /// an open project's routine is read as the setting above, and one
    /// removing a routine of a project sealed since it was asked is held
    /// from every thread, the caller that asked it included.
    #[test]
    fn asks_naming_connections_by_their_parts_are_read_alike_by_the_point_and_whole_sights() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let ops = w.made("project.create", json!({ "name": "Ops" }));
        let client = w.sealed_project("Client A");
        let caller = w.made("thread.create", json!({ "project": design, "title": "Caller" }));
        let peer = w.made("thread.create", json!({ "project": design, "title": "Peer" }));
        let operator = w.made("thread.create", json!({ "project": ops, "title": "Operator" }));
        let audit = w.made("thread.create", json!({ "project": client, "title": "Client A audit" }));
        let crossed = w.made("thread.create", json!({ "project": design, "title": "Crossed", "parent": { "thread": audit, "as": "helper" } }));
        let tool = |w: &mut World, name: &str| w.made("connection.make", json!({ "name": name, "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "cli", "program": "a-tool" } }));
        let reach_set = |connection: &str, projects: &[&str], force: bool| -> Value {
            let command = Command::ReachSet(pill_proto::command::ReachSet {
                target: pill_proto::ReachTarget::Connection { connection: pill_proto::ConnectionId::parse(connection).unwrap() },
                reach: Some(pill_proto::Reach { projects: pill_proto::ProjectReach::Only { projects: projects.iter().map(|p| ProjectId::parse(p).unwrap()).collect() }, ..pill_proto::Reach::nowhere() }),
                force,
                inherit: false,
            });
            serde_json::to_value(&command).unwrap()["args"].clone()
        };
        let open_tool = tool(&mut w, "Design tool");
        let me = w.me.clone();
        w.apply(&me, "reach.set", reach_set(&open_tool, &[&design], true));
        let sealed_tool = tool(&mut w, "Client tool");
        w.apply(&me, "reach.set", reach_set(&sealed_tool, &[&client], true));
        let sign_in = |connection: &str| json!({ "thread": caller, "title": "Sign in again", "blocking": false, "context": "A test ask: the tool needs a sign-in.", "parts": [{ "kind": "connect", "connection": connection, "required": true }] });
        let sealed_sign_in = w.made("ask.raise", sign_in(&sealed_tool));
        let open_sign_in = w.made("ask.raise", sign_in(&open_tool));
        // The caller's own setting, asked of the member: the open tool for Ops too.
        let setting = w.made_by(&caller, "reach.set", reach_set(&open_tool, &[&design, &ops], false));
        let setting_row = w.store.find::<Ask>(&setting).unwrap().unwrap();
        assert!(
            setting_row.parts.iter().any(|p| matches!(&p.spec, PartSpec::Change { of: Some(pill_proto::ChangeOf::Setting { .. }), .. })),
            "the premise: a setting's change: {setting_row:?}"
        );
        // The caller's settings naming a routine, asked of the member: a
        // change to Ops' routine, and the removal of the Vault's, sealed
        // once asked.
        let routine = |project: &str, name: &str| json!({ "scope": { "kind": "project", "project": project }, "name": name, "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Sum up the week" } });
        let ops_routine = w.made("routine.create", routine(&ops, "Ops weekly"));
        let vault = w.made("project.create", json!({ "name": "Vault" }));
        let vault_routine = w.made("routine.create", routine(&vault, "Vault weekly"));
        let routine_change = w.made_by(&caller, "routine.update", json!({ "routine": ops_routine, "name": "Ops weekly digest" }));
        let routine_removal = w.made_by(&caller, "routine.remove", json!({ "routine": vault_routine }));
        let walled = w.made("compartment.create", json!({ "name": "Vault compartment", "sealed": true }));
        w.apply(&me, "project.set_compartment", json!({ "project": vault, "compartment": walled }));
        for (ask, named) in [(&routine_change, &ops_routine), (&routine_removal, &vault_routine)] {
            let row = w.store.find::<Ask>(ask).unwrap().unwrap_or_else(|| panic!("the premise: {ask} is an ask"));
            let names = |command: &Command| match command {
                Command::RoutineUpdate(a) => a.routine.as_str() == named.as_str(),
                Command::RoutineRemove(a) => a.routine.as_str() == named.as_str(),
                _ => false,
            };
            assert!(
                row.parts.iter().any(|p| matches!(&p.spec, PartSpec::Change { of: Some(ChangeOf::Setting { command }), .. } if names(command))),
                "the premise: a setting's change naming {named}: {row:?}"
            );
            assert!(pill_record::ask_names_by_parts(&row), "the premise: {ask} is weighed by its parts");
        }

        let all: Vec<Value> = w.store.all::<Ask>().unwrap().iter().map(as_json).collect();
        let ids = |rows: Vec<Value>| -> BTreeSet<String> { rows.into_iter().filter_map(|r| text(&r["id"])).collect() };
        for thread in [&caller, &peer, &operator, &audit, &crossed] {
            let row = w.store.find::<Thread>(thread).unwrap().unwrap();
            let whole = w.sight(thread);
            let named = crate::reads::threads_named(&w.store, &all.iter().collect::<Vec<_>>()).unwrap();
            let point = crate::reads::sight_among(&w.store, &row, named).unwrap();
            let by_point = ids(crate::reads::seen_among(&w.store, &point, RowCollection::Asks, all.clone()).unwrap());
            let by_whole = ids(crate::reads::seen_among(&w.store, &whole, RowCollection::Asks, all.clone()).unwrap());
            let whole_read = ids(crate::reads::seen_rows(&w.store, &whole, RowCollection::Asks).unwrap());
            assert_eq!(by_point, by_whole, "{thread}: the point sight reads as the whole one");
            assert_eq!(by_whole, whole_read, "{thread}: the targeted read reads as the whole record's");
            // Each alone, told only of the threads it names.
            for one in &all {
                let point = crate::reads::sight_among(&w.store, &row, crate::reads::threads_named(&w.store, &[one]).unwrap()).unwrap();
                let seen = |sight: &Sight| ids(crate::reads::seen_among(&w.store, sight, RowCollection::Asks, vec![one.clone()]).unwrap());
                assert_eq!(seen(&point), seen(&whole), "{thread} reading {}", one["id"]);
            }
            let reads = |ask: &String| by_whole.contains(ask);
            assert!(!reads(&sealed_sign_in), "{thread} reads a sign-in naming a sealed project's connection");
            // Open work reads open work across projects; the sealed
            // thread and the straddler read neither.
            let open_work = [&caller, &peer, &operator].contains(&thread);
            assert_eq!(reads(&open_sign_in), open_work, "{thread}: the open sign-in");
            assert_eq!(reads(&setting), open_work, "{thread}: the caller's setting");
            assert_eq!(reads(&routine_change), open_work, "{thread}: the caller's change to an open routine");
            // Its own ask, for the caller: held only by the routine it names.
            assert!(!reads(&routine_removal), "{thread} reads the removal of a routine sealed since");
        }
    }

    /// An outcome proposed and not yet answered is told to a sibling
    /// discussion proposing the same, never to the proposal itself.
    #[test]
    fn a_proposed_outcome_is_told_of_one_already_proposed_and_waiting() {
        let mut w = World::new();
        let design = w.made("project.create", json!({ "name": "Design" }));
        let first = w.made("thread.create", json!({ "project": design, "title": "UX review" }));
        let second = w.made("thread.create", json!({ "project": design, "title": "Daily use" }));
        let pending = w.made_by(&first, "outcome.propose", json!({ "title": "Daily-Driver UX polish", "statement": "Make it feel finished." }));
        assert!(pending.starts_with("ask_"), "{pending}");
        let args = json!({ "title": "Polish the daily-driver UX", "statement": "Every day." });
        let output = w.apply(&as_thread(&second), "outcome.propose", args.clone());
        let mine = made_id(&output).unwrap();
        let caller = ThreadId::parse(&second).unwrap();
        let found = advisories(&w.store, &caller, "outcome_propose", &args, &output, NOW).unwrap();
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!((found[0].kind, found[0].id.as_str()), ("similar_open_ask", pending.as_str()));
        assert_eq!(found[0].thread.as_deref(), Some(first.as_str()));
        assert!(found[0].match_reason.contains("proposed"), "{found:?}");
        assert!(!found.iter().any(|a| a.id == mine), "never itself");
        // Unrelated: nothing.
        let args = json!({ "title": "Hetzner server spend audit", "statement": "Know the costs." });
        let output = w.apply(&as_thread(&second), "outcome.propose", args.clone());
        assert!(advisories(&w.store, &caller, "outcome_propose", &args, &output, NOW).unwrap().is_empty());
    }

    #[test]
    fn a_long_title_is_one_line_of_at_most_120_characters() {
        let long = "word ".repeat(60);
        let line = one_line(&format!("{long}\nmore"));
        assert_eq!(line.chars().count(), TITLE_MOST);
        assert!(!line.contains('\n'));
    }

    #[test]
    fn a_release_build_always_holds_the_answer_read_most() {
        if !cfg!(debug_assertions) {
            assert_eq!(read_most(), READ_MOST);
        }
        assert_eq!(READ_MOST, Duration::from_millis(350));
    }

    /// HM-11b (HM-11 Review 2 N1): a helper leading by its parent's claim is
    /// said to lead by it, never to hold the task itself.
    #[test]
    fn a_leader_by_its_parents_claim_is_said_so() {
        let held = |inherited| crate::stale_work::ClaimedWork { item: "itm_cart".into(), title: "Cart totals".into(), paths: Vec::new(), claimed_at: NOW, inherited };
        let words = || "same task".to_owned();
        assert_eq!(duplicate_said(words(), true, Some(&held(false))), "same task; it holds the claimed task and leads this work");
        assert_eq!(duplicate_said(words(), true, Some(&held(true))), "same task; its parent holds the claimed task and leads this work");
        assert_eq!(duplicate_said(words(), true, None), "same task; it started earlier and leads this work");
        assert_eq!(duplicate_said(words(), false, Some(&held(true))), "same task");
    }
}
