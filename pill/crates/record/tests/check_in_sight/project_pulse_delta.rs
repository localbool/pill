//! Wave HM-4a: a project pulse names Discussions as the app lists them
//! (an agent's or the hub's only once the member took it), each with its
//! `thr_...` id and a clean summary (never a tool call's progress), at most
//! ten; and its delta (`SqliteStore::project_pulse_delta`) tells a later
//! turn what changed in the project since the thread's last one, never what
//! the thread did itself, flagged high-signal when a rule, an answered ask
//! or an outcome changed, within its budget, as the thread reads it (its
//! compartment, its project's memory).
//!
//! Run with `cargo test -p pill-record --test check_in_sight project_pulse_delta::`.

use crate::common;

use std::collections::HashMap;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{ProjectPulseDelta, RecordStore};

const BUDGET: usize = 2800;
const DELTA_BUDGET: usize = 1800;

/// What a reader sees on threads beyond the record: per thread, when it
/// last said something and what.
type Said = HashMap<ThreadId, (Millis, String)>;

fn reader(said: &Said) -> impl Fn(&mut Thread) + '_ {
    move |row: &mut Thread| {
        if let Some((at, line)) = said.get(&row.id) {
            row.last_at = Some(*at);
            row.last_line = line.clone();
        }
    }
}

fn pulse(w: &World, thread: &ThreadId, said: &Said) -> String {
    w.store.project_pulse(thread, w.now, BUDGET, &reader(said)).unwrap().unwrap_or_else(|| panic!("a pulse for {thread}"))
}

fn delta(w: &World, thread: &ThreadId, since: Millis, said: &Said, budget: usize) -> Option<ProjectPulseDelta> {
    w.store.project_pulse_delta(thread, since, Revision(0), w.now, budget, &reader(said)).unwrap()
}

/// The delta read past a revision as well as a time: what the hub reads
/// on a turn after the last one it told (HM-4b).
fn delta_past(w: &World, thread: &ThreadId, since: Millis, rev: Revision, said: &Said) -> Option<ProjectPulseDelta> {
    w.store.project_pulse_delta(thread, since, rev, w.now, DELTA_BUDGET, &reader(said)).unwrap()
}

fn register(w: &mut World, thread: &ThreadId, title: &str, short_desc: &str) {
    w.ok(
        World::agent(thread),
        Command::ThreadRegister(ThreadRegister { thread: Some(thread.clone()), title: title.into(), short_desc: short_desc.into(), focus_paths: Some(Vec::new()), lineage_note: None, reason: None, expect_revision: None }),
    );
}

fn rule(w: &mut World, scope: Scope, text: &str) -> RuleId {
    rule_for(w, scope, None, text)
}

fn rule_for(w: &mut World, scope: Scope, role: Option<RoleId>, text: &str) -> RuleId {
    let origin = Origin { member: w.owner.clone(), words: text.into(), at: w.now, said_in: None, thread: None };
    made(&w.ok(
        w.member(),
        Command::RuleAdd(RuleAdd { id: None, scope, role, text: text.into(), origin: Some(origin), kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }),
    ))
}

fn raise(w: &mut World, thread: &ThreadId, title: &str) -> AskId {
    raise_about(w, thread, None, title)
}

fn raise_about(w: &mut World, thread: &ThreadId, item: Option<&ItemId>, title: &str) -> AskId {
    let applied = w.ok(World::agent(thread), Command::AskRaise(asking(thread, item, title)));
    match &applied.output {
        Output::Raised { ask } => ask.id.clone(),
        other => panic!("raising gave {other:?}"),
    }
}

fn asking(thread: &ThreadId, item: Option<&ItemId>, title: &str) -> AskRaise {
    let mut part = PartKind::Text.example();
    part["id"] = "p1".into();
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.cloned(),
        thread: Some(thread.clone()),
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![serde_json::from_value(part).unwrap()],
        together: false,
        brief: Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    }
}

fn answer(w: &mut World, ask: &AskId, words: &str) {
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Text { text: words.into() }, through: "the app".into(), note: String::new(), expect_rev: None }));
}

fn post(w: &mut World, thread: &ThreadId, channel: &str, body: &str) {
    w.ok(World::agent(thread), Command::BoardPost(BoardPostArgs { channel: Some(channel.into()), body: body.into(), ..BoardPostArgs::default() }));
}

fn memory_off(w: &mut World, project: &ProjectId) {
    w.ok(w.member(), Command::ProjectSetMemory(ProjectSetMemory { project: project.clone(), on: false, from_start: false }));
    let ask = w.store.open_asks().unwrap().into_iter().find(|ask| ask.parts.iter().any(|part| part.answer.is_none())).expect("switching memory off is asked");
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id, part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None }));
    assert!(!w.store.find::<Project>(project.as_str()).unwrap().unwrap().settings.memory.on);
}

/// A discussion in the project's Hive role, opened by the hub (not hidden).
fn hub_discussion(w: &mut World, project: &ProjectId, title: &str) -> ThreadId {
    hub_discussion_under(w, project, title, None)
}

/// A discussion the hub opens in the project's Hive role, under `parent`.
fn hub_discussion_under(w: &mut World, project: &ProjectId, title: &str, parent: Option<ThreadParent>) -> ThreadId {
    let hive = w.project_role(project, ProjectRole::Hive);
    let mut create = new_thread(Some(project), title);
    create.role = Some(hive);
    create.parent = parent;
    create.origin = Some(ThreadOrigin::Hub { why: "a wake".into(), hidden: false, scope: None });
    made(&w.hub(Command::ThreadCreate(create)).expect("the hub opens a discussion"))
}

/// The `Recent Discussions` part of a pulse, one line each.
fn discussions_of(pulse: &str) -> Vec<&str> {
    pulse.split("Recent Discussions:\n").nth(1).map(|rest| rest.lines().take_while(|line| line.starts_with("- ")).collect()).unwrap_or_default()
}

/// Each Discussion is named with its id and state, and a summary that is
/// what it last said, never a tool call's progress: then its registered
/// short description, else its title alone. The ten most recent are named.
#[test]
fn a_pulse_names_ten_discussions_with_their_ids_and_clean_summaries() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let mut said = Said::new();
    let mut threads = Vec::new();
    for n in 0..12 {
        let thread = w.discussion(&launch, &format!("Topic {n}"));
        said.insert(thread.clone(), (w.now - 1_000 * (12 - n as Millis), format!("Topic {n} settled.")));
        threads.push(thread);
    }
    // The newest says a tool's progress; its registration says what it is about.
    let pricing = w.discussion(&launch, "Pricing review");
    register(&mut w, &pricing, "Pricing review", "Pricing tiers for the spring launch");
    said.insert(pricing.clone(), (w.now, "Running wiki_read".into()));
    // Another newest one says a command as typed, and has no description.
    let builds = w.discussion(&launch, "Builds");
    said.insert(builds.clone(), (w.now, "cargo test -p pill-record".into()));

    let told = pulse(&w, &me, &said);
    let lines = discussions_of(&told);
    assert_eq!(lines.len(), 10, "ten Discussions are named: {told}");
    assert!(told.len() <= BUDGET, "{} bytes", told.len());
    let priced = lines.iter().find(|line| line.starts_with("- Pricing review (")).unwrap_or_else(|| panic!("{told}"));
    assert!(priced.starts_with(&format!("- Pricing review ({pricing}, ")) && priced.ends_with(") \u{2014} Pricing tiers for the spring launch"), "{told}");
    let built = lines.iter().find(|line| line.starts_with("- Builds (")).unwrap_or_else(|| panic!("{told}"));
    assert!(built.starts_with(&format!("- Builds ({builds}, ")) && !built.contains("cargo"), "a command is never a summary: {built}");
    assert!(!told.contains("Running wiki_read"), "{told}");
    // The eight newest topics, with what they last said; the oldest four never.
    for (n, thread) in threads.iter().enumerate().skip(4) {
        assert!(told.contains(&format!("- Topic {n} ({thread}, ")) && told.contains(&format!("Topic {n} settled.")), "Topic {n}: {told}");
    }
    for n in 0..4 {
        assert!(!told.contains(&format!("Topic {n} settled.")), "Topic {n} is past the ten: {told}");
    }
    assert!(!told.contains("Launch plan"), "never itself: {told}");
}

/// A discussion the hub (or an agent) opened is named, and told a pulse,
/// only once the member took it as theirs, as the app lists it: pinned, or
/// the turn it took last was the member's.
#[test]
fn a_hub_discussion_is_named_only_once_the_member_takes_it() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.place("The office machine", 8);
    w.ok(w.member(), Command::ProjectSetPlaces(ProjectSetPlaces { project: launch.clone(), threads: Some(vec![PlaceSwitch { place: office, on: true }]), jobs: None, job_box: None }));
    let me = w.discussion(&launch, "Launch plan");
    let wake = hub_discussion(&mut w, &launch, "Opened for a wake");
    let replied = hub_discussion(&mut w, &launch, "Replied to");
    let said: Said = [(wake.clone(), (w.now, "Woke for the press kit.".into())), (replied.clone(), (w.now, "Woke again.".into()))].into_iter().collect();
    let row = |w: &World, id: &ThreadId| w.store.find::<Thread>(id.as_str()).unwrap().unwrap();

    assert!(!pill_record::SqliteStore::listed_as_discussion(&row(&w, &wake)));
    let told = w.store.project_pulse(&me, w.now, BUDGET, &reader(&said)).unwrap().unwrap_or_default();
    assert!(!told.contains("Opened for a wake") && !told.contains("Replied to"), "{told}");

    w.ok(w.member(), Command::ThreadPin(ThreadPin { thread: wake.clone(), on: true }));
    assert!(pill_record::SqliteStore::listed_as_discussion(&row(&w, &wake)), "pinned: the member's");
    // The member writes in the other: the turn it takes is theirs.
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: replied.clone(), text: "Go on".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: replied.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started, "the member's message starts its turn");
    let taken = row(&w, &replied);
    assert!(matches!(taken.turn_by, Some(Actor::Member { .. })), "the turn is the member's: {:?}", taken.turn_by);
    assert!(!taken.pinned, "listed for the turn alone, not a pin");
    assert!(pill_record::SqliteStore::listed_as_discussion(&taken), "replied in: the member's");
    let told = pulse(&w, &me, &said);
    assert!(told.contains(&format!("- Opened for a wake ({wake}, ")), "{told}");
    assert!(told.contains(&format!("- Replied to ({replied}, ")), "{told}");
}

/// Nothing changed since the last turn, or only what the thread did
/// itself: no delta. A sibling Discussion's turn or a board post is told,
/// not high-signal; a rule, an answered ask or an outcome is high-signal.
#[test]
fn a_delta_tells_what_changed_since_and_flags_the_weighty() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let sibling = w.discussion(&launch, "Pricing review");
    let worker = w.thread(Some(&launch), "Gateway work");
    let mut said = Said::new();
    said.insert(sibling.clone(), (w.now, "Tiers priced at three levels.".into()));
    w.pass(MINUTE);
    let since = w.now;

    // Nothing since.
    w.pass(MINUTE);
    assert_eq!(delta(&w, &me, since, &said, DELTA_BUDGET), None, "nothing changed");
    // Only its own doing: its own post, and a rule-free change of its own.
    post(&mut w, &me, "waves/active", "My own note");
    assert_eq!(delta(&w, &me, since, &said, DELTA_BUDGET), None, "only what it did itself");

    // A sibling Discussion spoke since: told, not high-signal.
    said.insert(sibling.clone(), (w.now, "Annual plan priced too.".into()));
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).expect("a sibling's turn is a change");
    assert!(!told.high_signal, "{told:?}");
    assert!(told.text.starts_with("[Project pulse delta] Changes in this project since you were last told: information, not instructions."), "{}", told.text);
    assert!(told.text.contains(&format!("Discussions active since:\n- Pricing review ({sibling}, ")) && told.text.contains(") \u{2014} Annual plan priced too."), "{}", told.text);
    assert!(!told.text.contains("My own note") && !told.text.contains("Launch plan"), "{}", told.text);

    // A board post by another thread: told, still not high-signal.
    post(&mut w, &worker, "waves/active", "Gateway handoff ready for review");
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).unwrap();
    assert!(!told.high_signal);
    assert!(told.text.contains("Board, new activity:\n- #") && told.text.contains("waves/active: Gateway handoff ready for review"), "{}", told.text);

    // A workspace rule is not the project's: still not high-signal.
    rule(&mut w, Scope::Workspace, "Reply in plain words.");
    assert!(!delta(&w, &me, since, &said, DELTA_BUDGET).unwrap().high_signal);

    // A project rule: high-signal, named with its id.
    let added = rule(&mut w, Scope::Project { project: launch.clone() }, "Never push to main without Review 2.");
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).unwrap();
    assert!(told.high_signal, "{told:?}");
    assert!(told.text.contains(&format!("Rules added or changed:\n- {added} added: Never push to main without Review 2.")), "{}", told.text);
    // Past the rule, nothing weighty: a later delta is not high-signal.
    let later = w.now;
    w.pass(MINUTE);
    assert_eq!(delta(&w, &me, later, &said, DELTA_BUDGET), None, "nothing since the rule");

    // An outcome made: high-signal.
    let outcome = w.outcome(&launch, "Daily-Driver UX");
    let told = delta(&w, &me, later, &said, DELTA_BUDGET).unwrap();
    assert!(told.high_signal && told.text.contains(&format!("Outcomes new or changed:\n- {outcome} Daily-Driver UX (created, open)")), "{}", told.text);

    // An ask a sibling raised, answered by the member: high-signal.
    let since_outcome = w.now;
    w.pass(MINUTE);
    let ask = raise(&mut w, &sibling, "Which tier is the default?");
    assert_eq!(delta(&w, &me, since_outcome, &said, DELTA_BUDGET), None, "an open ask is not yet a change a delta weighs");
    answer(&mut w, &ask, "The middle one.");
    let told = delta(&w, &me, since_outcome, &said, DELTA_BUDGET).unwrap();
    assert!(told.high_signal && told.text.contains(&format!("Asks answered:\n- {ask} answered: Which tier is the default?")), "{}", told.text);
}

/// Read past the revision the last delta was read at, a change written in
/// the same millisecond as that read (after it) is told: a time alone
/// would drop it. Each delta names the revision it was read at.
#[test]
fn a_change_in_the_same_millisecond_as_the_last_read_is_never_dropped() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let said = Said::new();
    w.pass(MINUTE);
    let first = rule(&mut w, Scope::Project { project: launch.clone() }, "Ship on Fridays only.");
    // The last turn's delta, read now: it tells the rule, and its revision.
    let read = delta_past(&w, &me, w.now - 1, Revision(0), &said).expect("the rule");
    assert!(read.text.contains(first.as_str()), "{}", read.text);
    assert_eq!(read.rev, w.store.revision(), "read at the record's revision");
    let (at, rev) = (w.now, read.rev);
    // Nothing since: none, past the revision too.
    assert_eq!(delta_past(&w, &me, at, rev, &said), None);
    // In the same millisecond, after that read: another rule.
    let second = rule(&mut w, Scope::Project { project: launch.clone() }, "Never ship on holidays.");
    assert_eq!(delta(&w, &me, at, &said, DELTA_BUDGET), None, "the premise: past the time alone, it is dropped");
    let told = delta_past(&w, &me, at, rev, &said).expect("past the revision, it is told");
    assert!(told.high_signal && told.text.contains(second.as_str()) && !told.text.contains(first.as_str()), "{}", told.text);
    assert!(told.rev > rev, "{:?} then {:?}", rev, told.rev);
    // And once told, read past its own revision: nothing again.
    assert_eq!(delta_past(&w, &me, at, told.rev, &said), None);
}

/// A read says whether anything weighty changed, told or not, and the
/// revision it read at: nothing weighty (a quiet project, or recency alone)
/// lets the next read start past that revision; a weighty change too big
/// for the budget still reads as weighty.
#[test]
fn a_read_tells_whether_anything_weighty_changed_and_where_it_read() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let worker = w.thread(Some(&launch), "Gateway work");
    let said = Said::new();
    w.pass(MINUTE);
    let (at, rev) = (w.now, w.store.revision());
    let read = |w: &World, budget: usize| w.store.project_pulse_delta_read(&me, at, rev, w.now, budget, &reader(&said)).unwrap();

    // Quiet: nothing, nothing weighty, read at the record's revision.
    w.pass(MINUTE);
    let quiet = read(&w, DELTA_BUDGET);
    assert_eq!((quiet.delta, quiet.weighty, quiet.rev), (None, false, w.store.revision()));

    // Recency alone: told, never weighty.
    post(&mut w, &worker, "waves/active", "Gateway handoff ready for review");
    let recency = read(&w, DELTA_BUDGET);
    assert!(recency.delta.is_some_and(|d| !d.high_signal) && !recency.weighty);
    assert_eq!(recency.rev, w.store.revision());

    // A rule: weighty, told or not.
    let added = rule(&mut w, Scope::Project { project: launch.clone() }, "Never push to main without Review 2.");
    let told = read(&w, DELTA_BUDGET);
    assert!(told.weighty && told.delta.is_some_and(|d| d.high_signal && d.text.contains(added.as_str())));
    let tiny = read(&w, 120);
    assert!(tiny.weighty, "too big for the budget, still weighty: {tiny:?}");
    assert!(tiny.delta.as_ref().is_none_or(|d| !d.text.contains(added.as_str())), "{tiny:?}");
}

/// The delta holds to its budget by whole lines, however much changed,
/// and an empty one past the head is none.
#[test]
fn a_delta_holds_to_its_budget() {
    let mut w = World::new();
    let launch = w.project("Busy");
    let me = w.discussion(&launch, "Where are we");
    let worker = w.thread(Some(&launch), "Worker");
    let since = w.now;
    w.pass(MINUTE);
    let wide = "Ünïcödé 漢字 🙂 ".repeat(10);
    let mut said = Said::new();
    for n in 0..15 {
        let thread = w.discussion(&launch, &format!("Discussion {n} {wide}"));
        said.insert(thread, (w.now, format!("Line {n} {wide}.")));
        rule(&mut w, Scope::Project { project: launch.clone() }, &format!("Rule {n} {wide}"));
        w.outcome(&launch, &format!("Outcome {n} {wide}"));
        post(&mut w, &worker, &format!("lane/{n}"), &format!("Post {n} {wide}"));
    }
    let weighty = |text: &str| ["Decisions:", "Rules added or changed:", "Asks answered:", "Outcomes new or changed:"].iter().any(|heading| text.contains(heading));
    for budget in [DELTA_BUDGET, 900, 400] {
        let told = delta(&w, &me, since, &said, budget).expect("a delta");
        // The weighty parts take the budget first: a rule is told however
        // little room there is, and the flag says what the text holds.
        assert!(told.text.contains("Rules added or changed:\n- "), "{budget}: {}", told.text);
        assert!(told.high_signal);
        assert_eq!(told.high_signal, weighty(&told.text), "{}", told.text);
        assert!(told.text.len() <= budget, "{} > {budget}", told.text.len());
        assert!(told.text.starts_with("[Project pulse delta]"));
        // Each line whole and bounded: at most two cut fields (a title and
        // a summary, 90 chars each) beside an id and a state.
        for line in told.text.lines().filter(|line| line.starts_with("- ")) {
            assert!(line.chars().count() <= 2 * 90 + 80, "a whole line: {line}");
        }
    }
    assert_eq!(delta(&w, &me, since, &said, 90), None, "no room past the head");
    // Room for a sibling's line alone: told, and not high-signal, since no
    // weighty line is in it.
    let quiet = w.now;
    w.pass(MINUTE);
    let short: Said = said.keys().take(1).map(|id| (id.clone(), (w.now, "Short.".to_string()))).collect();
    let told = delta(&w, &me, quiet, &short, 600).expect("a sibling's turn");
    assert!(!told.high_signal && !weighty(&told.text), "{}", told.text);
}

/// A project rule held for another role binds none of a Discussion's work
/// (`derive::rule_in_scope`): never told, nor high-signal. One for the
/// Hive role, or for every role, is.
#[test]
fn a_rule_for_another_role_is_not_told() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let said = Said::new();
    let since = w.now;
    w.pass(MINUTE);
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    rule_for(&mut w, Scope::Project { project: launch.clone() }, Some(workhorse), "Workers run tests on the sandbox.");
    assert_eq!(delta(&w, &me, since, &said, DELTA_BUDGET), None, "another role's rule");
    let hive = w.project_role(&launch, ProjectRole::Hive);
    let ours = rule_for(&mut w, Scope::Project { project: launch.clone() }, Some(hive), "Hive answers asks within a day.");
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).expect("its own role's rule");
    assert!(told.high_signal && told.text.contains(ours.as_str()) && !told.text.contains("Workers run tests"), "{}", told.text);
}

/// Inside its own project, a delta and a pulse never tell what the reader
/// may not see: a thread handed off from a sealed thread sits in this
/// project, past the wall; its answered ask (this project's, its asker
/// not one the reader may see) and the board thread it opened are never
/// told. A sibling's board thread is. (A thread past the wall asking about
/// this project's item, from the sealed project or straddling it, is
/// refused by the record before any ask is made: the item is not there for
/// it.)
#[test]
fn a_delta_never_tells_what_its_reader_may_not_see_in_its_own_project() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let client = w.project("Client A");
    let sealed: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client.clone(), compartment: Some(sealed) }));
    let me = w.discussion(&launch, "Launch plan");
    let sibling = w.discussion(&launch, "Pricing review");
    // The audit starts in this project and is moved behind the wall once the
    // thread it handed off has asked and posted here: a straddler asks and
    // posts nothing in a project, its own included, so what it left here is
    // from before it straddled (its ask stays this project's).
    let audit = w.discussion(&launch, "Client A audit");
    let outcome = w.outcome(&launch, "Press kit ready");
    let (photos, _) = w.file(w.member(), item_under(&outcome, "The photos"));
    let handed = hub_discussion_under(&mut w, &launch, "Hidden handoff", Some(ThreadParent { thread: audit.clone(), parent_as: ParentAs::Handoff }));
    w.ok(w.member(), Command::ThreadPin(ThreadPin { thread: handed.clone(), on: true }));
    let said = Said::new();
    let since = w.now;
    w.pass(MINUTE);

    let ask = raise_about(&mut w, &handed, None, "Their question about the photos");
    post(&mut w, &handed, "handoffs", "From the hidden one");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: audit.clone(), project: Some(client.clone()) }));
    assert!(w.send(World::agent(&audit), Command::AskRaise(asking(&audit, Some(&photos), "Across the wall"))).is_err(), "the premise: refused across the wall");
    assert!(w.send(World::agent(&handed), Command::AskRaise(asking(&handed, Some(&photos), "Across the wall"))).is_err(), "the premise: refused for a straddler too");
    assert_eq!(w.ask(&ask).project.as_ref(), Some(&launch), "the premise: the ask is this project's");
    answer(&mut w, &ask, "Their answer.");
    post(&mut w, &sibling, "handoffs", "From the open one");

    let told = delta(&w, &me, since, &said, DELTA_BUDGET).expect("the sibling's post");
    let full = pulse(&w, &me, &said);
    for text in [&told.text, &full] {
        assert!(text.contains("handoffs: From the open one"), "{text}");
        for never in ["From the hidden one", "Hidden handoff", "Their question", ask.as_str(), handed.as_str(), audit.as_str(), "Client A"] {
            assert!(!text.contains(never), "{never:?} told: {text}");
        }
    }
    assert!(!told.high_signal, "nothing weighty it may see: {}", told.text);
}

/// An answered ask on a thread the reader sees is not told where something
/// else it names is behind a sealed wall: who raised it, whose draft joined
/// it, or who owes the item it is about or that a draft of it closes; while
/// that thread is there, and once it is removed. In the open, it is told.
#[test]
fn a_delta_never_tells_an_answered_ask_that_names_a_thread_behind_a_wall() {
    let draft = |text: &str, then: Option<&ItemId>| NewPart {
        id: None,
        spec: PartSpec::Draft { recipient: "Robin".into(), text: text.into(), quoted: String::new(), then: then.cloned(), messages: Vec::new() },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    };
    for way in ["raised", "merged", "owes its item", "owes what a draft closes"] {
        for (sealed, removed) in [(false, false), (false, true), (true, false), (true, true)] {
            let what = format!("{way}, sealed {sealed}, removed {removed}");
            let mut w = World::new();
            let launch = w.project("Spring launch");
            let [me, lead, other] = ["Launch plan", "Pricing review", "The caterer"].map(|title| w.discussion(&launch, title));
            let outcome = w.outcome(&launch, "Press kit ready");
            let owed = ItemFile { outcome: None, thread: Some(other.clone()), holder: Some(Holder::Member { member: w.owner.clone() }), ..item_under(&outcome, "Thank the caterer") };
            let (item, _) = w.file(w.member(), owed);
            w.pass(MINUTE);
            let since = w.now;
            w.pass(MINUTE);

            let title = "Is the menu settled?";
            let drafting = |thread: &ThreadId, part: NewPart| Command::AskRaise(AskRaise { parts: vec![part], ..asking(thread, None, title) });
            let (by, raising) = match way {
                "raised" => (World::agent(&other), Command::AskRaise(asking(&lead, None, title))),
                "merged" => (w.member(), drafting(&lead, draft("See you at six.", None))),
                "owes its item" => (w.member(), Command::AskRaise(asking(&lead, Some(&item), title))),
                _ => (w.member(), drafting(&lead, draft("Thank you.", Some(&item)))),
            };
            let raised = |applied: &Applied| match &applied.output {
                Output::Raised { ask } => ask.id.clone(),
                other => panic!("raising gave {other:?}"),
            };
            let ask = raised(&w.ok(by, raising));
            if way == "merged" {
                w.pass(MINUTE);
                assert_eq!(raised(&w.ok(w.member(), drafting(&other, draft("Bring the keys.", None)))), ask, "{what}: the premise: one ask");
            }
            if sealed {
                let client = w.project("Client A");
                let wall: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
                w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client.clone(), compartment: Some(wall) }));
                w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: other.clone(), project: Some(client) }));
            }
            if removed {
                w.ok(w.member(), Command::ThreadRemove(OnThread { thread: other.clone() }.into()));
            }
            for part in w.ask(&ask).parts {
                let value = if matches!(part.spec, PartSpec::Draft { .. }) { AnswerValue::Yes } else { AnswerValue::Text { text: "It is.".into() } };
                w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: part.id.clone(), value, through: "the app".into(), note: String::new(), expect_rev: None }));
            }
            let row = w.ask(&ask);
            assert_eq!((row.state, row.thread.as_ref(), row.project.as_ref(), row.for_hive.as_ref()), (AskState::Answered, Some(&lead), Some(&launch), None), "{what}: the premise: answered, on the lead");

            let told = delta(&w, &me, since, &Said::new(), DELTA_BUDGET).map(|told| told.text).unwrap_or_default();
            if sealed {
                assert!(!told.contains(ask.as_str()) && !told.contains(&row.title), "{what}: told: {told}");
            } else {
                assert!(told.contains(&format!("Asks answered:\n- {ask} answered: {}", row.title)), "{what}: {told}");
            }
        }
    }
}

/// With the project's memory off, a delta tells no other thread's words:
/// a sibling is named without its line, an answered ask without its title.
/// Another project's changes, across a sealed compartment, never show.
#[test]
fn a_delta_keeps_to_memory_and_compartments() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let client = w.project("Client A");
    let sealed: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client.clone(), compartment: Some(sealed) }));
    let me = w.discussion(&launch, "Launch plan");
    let sibling = w.discussion(&launch, "Pricing review");
    let theirs = w.discussion(&client, "Client A audit");
    register(&mut w, &sibling, "Pricing review", "Pricing tiers for the spring launch");
    memory_off(&mut w, &launch);
    let since = w.now;
    w.pass(MINUTE);

    let said: Said = [(sibling.clone(), (w.now, "Tiers priced at three levels.".into())), (theirs.clone(), (w.now, "Their books audited.".into()))].into_iter().collect();
    let ask = raise(&mut w, &sibling, "Which tier is the default?");
    answer(&mut w, &ask, "The middle one.");
    let their_outcome = w.outcome(&client, "Their launch");
    rule(&mut w, Scope::Project { project: client.clone() }, "Their quiet launch date");
    let their_ask = raise(&mut w, &theirs, "Their secret question");
    answer(&mut w, &their_ask, "Their answer.");

    let told = delta(&w, &me, since, &said, DELTA_BUDGET).expect("a delta");
    assert!(told.high_signal, "the answered ask: {told:?}");
    assert!(told.text.contains(&format!("- Pricing review ({sibling}, ")), "{}", told.text);
    assert!(told.text.contains(&format!("- {ask} answered")), "{}", told.text);
    for never in ["Tiers priced", "Pricing tiers for", "Which tier", "Client A", "Their", their_outcome.as_str(), their_ask.as_str(), theirs.as_str()] {
        assert!(!told.text.contains(never), "{never:?} told: {}", told.text);
    }

    // The full pulse with memory off names the sibling, without words.
    let full = pulse(&w, &me, &said);
    assert!(full.contains(&format!("- Pricing review ({sibling}, ")) && !full.contains("Tiers priced") && !full.contains("Pricing tiers for"), "{full}");
}

/// A thread outside any project, or one the record lacks, has no delta.
#[test]
fn no_delta_outside_a_project() {
    let mut w = World::new();
    let home = w.thread(None, "At home");
    let said = Said::new();
    let since = w.now;
    w.pass(MINUTE);
    w.project("Spring launch");
    assert_eq!(delta(&w, &home, since, &said, DELTA_BUDGET), None);
    let unknown: ThreadId = IdGen::new().id(99);
    assert_eq!(delta(&w, &unknown, since, &said, DELTA_BUDGET), None);
}

// ------------------------------------------------------ decisions (HM-5)

fn decide(args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": "decision.record", "args": args })).unwrap()
}

fn decided(applied: &Applied) -> (DecisionId, Option<DecisionId>) {
    match &applied.output {
        Output::Decision { id, superseded, .. } => (id.clone(), superseded.clone()),
        other => panic!("no decision: {other:?}"),
    }
}

/// A sibling Discussion's decision is told first in a delta, high-signal,
/// with its provenance; a supersession once, by its successor's line; a
/// retraction said; never one settled in the reader itself, nor one past a
/// sealed wall, nor any while the project's memory is off.
#[test]
fn a_delta_tells_decisions_first_with_provenance() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let sibling = w.discussion(&launch, "Database choice");
    let said = Said::new();
    let since = w.now;
    w.pass(5 * MINUTE);
    let captured = |w: &mut World, thread: &ThreadId, title: &str, statement: &str, supersedes: Option<&DecisionId>| -> DecisionId {
        let mut args = serde_json::json!({ "project": launch, "title": title, "statement": statement, "thread": thread, "decided_by": "owner" });
        if let Some(old) = supersedes {
            args["supersedes"] = serde_json::json!(old);
        }
        decided(&w.hub(decide(args)).unwrap()).0
    };
    let pg = captured(&mut w, &sibling, "Main database", "Use Postgres for the main database", None);
    let mine = captured(&mut w, &me, "Launch day", "Launch on Tuesday", None);
    w.pass(2 * MINUTE);

    let told = delta(&w, &me, since, &said, DELTA_BUDGET).expect("a decision is a change");
    assert!(told.high_signal, "{told:?}");
    let line = format!("Decisions:\n- {pg} [owner] Main database: Use Postgres for the main database (from 'Database choice' {sibling}, 2m ago)");
    assert!(told.text.contains(&line), "{}", told.text);
    assert!(!told.text.contains(mine.as_str()) && !told.text.contains("Launch on Tuesday"), "never its own: {}", told.text);
    // First among the weighty parts.
    let outcome = w.outcome(&launch, "Press kit");
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).unwrap();
    assert!(told.text.find("Decisions:").unwrap() < told.text.find("Outcomes new or changed:").unwrap(), "{}", told.text);
    assert!(told.text.contains(outcome.as_str()));

    // Superseded: one line, by the successor.
    let later = w.now;
    w.pass(MINUTE);
    let my = captured(&mut w, &sibling, "Main database", "Use MySQL for the main database", Some(&pg));
    let told = delta(&w, &me, later, &said, DELTA_BUDGET).unwrap();
    assert!(told.text.contains(&format!("- {my} [owner] Main database: Use MySQL for the main database (supersedes {pg}) (from 'Database choice' {sibling}, ")), "{}", told.text);
    assert_eq!(told.text.matches(pg.as_str()).count(), 1, "the old one is told once: {}", told.text);

    // Retracted: said.
    let after = w.now;
    w.pass(MINUTE);
    w.ok(w.member(), Command::DecisionRetract(DecisionRetract { id: my.clone() }));
    let told = delta(&w, &me, after, &said, DELTA_BUDGET).unwrap();
    assert!(told.high_signal && told.text.contains(&format!("- {my} retracted: Main database")), "{}", told.text);

    // Memory off: no decision is told.
    let quiet = w.now;
    w.pass(MINUTE);
    captured(&mut w, &sibling, "Cache", "Use Redis for the cache", None);
    memory_off(&mut w, &launch);
    assert!(delta(&w, &me, quiet, &said, DELTA_BUDGET).is_none_or(|d| !d.text.contains("Redis")), "memory off");
}

/// More decisions than a delta names: the newest six, then how many more.
/// A decision settled past a sealed wall is never told.
#[test]
fn a_delta_names_six_decisions_then_how_many_more_and_none_past_a_wall() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = w.project("Vault");
    let wall: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault wall".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(wall) }));
    let me = w.discussion(&launch, "Launch plan");
    let sibling = w.discussion(&launch, "Choices");
    let audit = w.discussion(&vault, "Vault audit");
    let said = Said::new();
    let since = w.now;
    w.pass(MINUTE);
    for n in 0..8 {
        w.hub(decide(serde_json::json!({ "project": launch, "title": format!("Choice {n}"), "statement": format!("Pick option {n}"), "thread": sibling, "decided_by": "owner" }))).unwrap();
    }
    w.hub(decide(serde_json::json!({ "project": vault, "title": "Vault choice", "statement": "Sealed pick", "thread": audit, "decided_by": "owner" }))).unwrap();
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).unwrap();
    for n in 2..8 {
        assert!(told.text.contains(&format!("Choice {n}: Pick option {n}")), "{n}: {}", told.text);
    }
    assert!(!told.text.contains("Choice 0:") && !told.text.contains("Choice 1:"), "{}", told.text);
    assert!(told.text.contains("- and 2 more (record_rows decisions)"), "{}", told.text);
    assert!(!told.text.contains("Vault") && !told.text.contains("Sealed pick") && !told.text.contains(audit.as_str()), "{}", told.text);
    assert!(told.text.len() <= DELTA_BUDGET);
}

/// A delta names the decisions and rules it tells (`source_ids`, as a
/// stale-work advisory names its source), and only those: never one past
/// the six a delta names nor one its budget cut, so a turn told it leaves
/// out only what it was told. An active decision's line names the one it
/// supersedes too.
#[test]
fn a_pulse_delta_names_only_the_decisions_and_rules_it_told() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let me = w.discussion(&launch, "Launch plan");
    let sibling = w.discussion(&launch, "Choices");
    let said = Said::new();
    let since = w.now;
    w.pass(MINUTE);
    let captured = |w: &mut World, title: &str, statement: &str, supersedes: Option<&DecisionId>| -> DecisionId {
        let mut args = serde_json::json!({ "project": launch, "title": title, "statement": statement, "thread": sibling, "decided_by": "owner" });
        if let Some(old) = supersedes {
            args["supersedes"] = serde_json::json!(old);
        }
        decided(&w.hub(decide(args)).unwrap()).0
    };
    let choices: Vec<DecisionId> = (0..8).map(|n| captured(&mut w, &format!("Choice {n}"), &format!("Pick option {n}"), None)).collect();
    let old = captured(&mut w, "Main database", "Use Postgres for the main database", None);
    let new = captured(&mut w, "Main database", "Use MySQL for the main database", Some(&old));
    let rules: Vec<RuleId> = (0..4).map(|n| rule(&mut w, Scope::Project { project: launch.clone() }, &format!("Rule {n}: every release names its owner and its rollback plan"))).collect();
    w.pass(MINUTE);

    // Room for everything a delta names: the newest six decisions (the
    // successor first, naming the one it supersedes), every rule; never
    // the oldest choices past the six.
    let told = delta(&w, &me, since, &said, DELTA_BUDGET).expect("a delta");
    assert!(told.text.contains("- and 3 more (record_rows decisions)"), "{}", told.text);
    let ids = |told: &ProjectPulseDelta| told.source_ids.iter().cloned().collect::<std::collections::HashSet<String>>();
    let full = ids(&told);
    assert!(full.contains(&format!("decision:{new}")) && full.contains(&format!("decision:{old}")), "{full:?}");
    for choice in &choices[3..] {
        assert!(full.contains(&format!("decision:{choice}")), "{choice}: {full:?}");
    }
    for choice in &choices[..3] {
        assert!(!full.contains(&format!("decision:{choice}")) && !told.text.contains(choice.as_str()), "past the six: {choice}: {full:?}");
    }
    for rule in &rules {
        assert!(full.contains(&format!("rule:{rule}")), "{rule}: {full:?}");
    }
    assert_eq!(told.source_ids.len(), full.len(), "each once: {:?}", told.source_ids);

    // Less room: an id is named exactly when its line was told.
    for budget in [900, 500, 400] {
        let told = delta(&w, &me, since, &said, budget).expect("a delta");
        let named = ids(&told);
        for choice in choices.iter().chain([&new]) {
            assert_eq!(named.contains(&format!("decision:{choice}")), told.text.contains(choice.as_str()), "{budget}: {choice}: {}", told.text);
        }
        assert_eq!(named.contains(&format!("decision:{old}")), told.text.contains(&format!("(supersedes {old})")), "{budget}: {}", told.text);
        for rule in &rules {
            assert_eq!(named.contains(&format!("rule:{rule}")), told.text.contains(rule.as_str()), "{budget}: {rule}: {}", told.text);
        }
        if budget == 400 {
            assert!(!named.is_empty() && named.len() < full.len(), "the budget cut some, told some: {named:?}\n{}", told.text);
        }
    }
}
