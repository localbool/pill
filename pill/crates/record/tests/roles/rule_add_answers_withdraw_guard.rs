//! A new rule answers only the asks the one adding it may withdraw
//! (`rule::check_answers`, by the rules of `ask.withdraw`:
//! `ask::actor_may_withdraw`). The hub withdraws every ask a rule answers
//! and tells its thread to go on as the rule says (`hub::rule_added`), so
//! an ask in `answers` the caller could not withdraw itself would be
//! withdrawn, and its thread steered by the rule's free text, on the
//! caller's say alone.
//!
//! Refused, with nothing recorded (no rule, the ask still open, no
//! withdrawal, its thread told nothing, nothing asked of the member):
//!
//! - an open project's worker answering another project's ask, a sibling
//!   worker's, a Home thread's, the member's own and one addressed to
//!   another member, quoting the member's message or an ask he accepted,
//!   for its project or the workspace;
//! - an open project's Hive answering another project's ask, a Home
//!   thread's and the member's own; a read-only Hive its own project's;
//! - a plain Home thread answering a project worker's ask (for the
//!   workspace, and for that project, which would otherwise ask the member
//!   to add it: `setting::by_thread`), another Home thread's, the member's;
//!   a worker's rule for another project answering that project's ask
//!   (asked of the member the same way);
//! - the owner's assistant answering an ask addressed to another member
//!   (a worker's, its own helper's, the member's own), for the workspace or
//!   for a project; a helper of it answering what it may not withdraw; the
//!   assistant once archived;
//! - a list with one ask the caller may withdraw and one it may not: the
//!   whole rule, atomically;
//! - and a seen ask the caller may not withdraw ahead of one it may not
//!   see still reads, word for word, as a ghost ask in that place.
//!
//! Still answered: a thread's own ask (for another project too, on the
//! member's yes), its helper's (in its project or outside any), a worker's
//! by its project's Hive, the one that started it or another (with a
//! role-specific rule too), the owner's ask by his assistant (its own, a
//! worker's, his own raised in the app), and any ask by a member.
//!
//! `itm_01M9K73P8Y2D94GM7CNZ4H4QGP` (`#7882` L2).
//!
//! Run with `cargo test -p pill-record --test roles rule_add_answers_withdraw_guard::`.

use crate::common;

use std::sync::{Arc, Mutex};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, Said, SqliteStore, Transcripts};

const GHOST_ASK: &str = "ask_01JD0000000000000000000000";

/// What members sent to threads, for a store that checks a rule against
/// the message it quotes.
#[derive(Clone, Default)]
struct Sent(Arc<Mutex<Vec<(ThreadId, u64, Said)>>>);

impl Sent {
    fn say(&self, thread: &ThreadId, member: &MemberId, text: &str) {
        self.0.lock().unwrap().push((thread.clone(), 1, Said { member: member.clone(), text: text.into(), at: None }));
    }
}

impl Transcripts for Sent {
    fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said> {
        self.0.lock().unwrap().iter().find(|(t, s, _)| t == thread && *s == seq).map(|(_, _, said)| said.clone())
    }
}

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The built-in iMessage line, the member's own, with his assistant on it.
fn imessage(w: &mut World) {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: format!("sha256:{}", SENDBLUE.len()),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions { network: vec!["api.imessage.example".into()], public_webhook: true, files: Vec::new() },
        offers: PluginOffers { audience: Audience::Contacts, addresses: vec!["phone".into(), "email".into()], voices: false, ..PluginOffers::default() },
    }))
    .unwrap();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "iMessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(at("phone", OWNER_PHONE)),
            secrets: vec![
                SecretName { name: "api_key_id".into(), secret_ref: "sendblue/key-id".into(), value: None },
                SecretName { name: "api_secret".into(), secret_ref: "sendblue/secret".into(), value: None },
            ],
            ..ChannelAdd::default()
        }),
    );
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), "hi", 1))).unwrap();
}

fn owners_assistant(w: &World) -> ThreadId {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn raising(title: &str, to: Option<&MemberId>) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: None,
        to: to.cloned(),
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![NewPart {
            id: None,
            spec: PartSpec::Text { question: "What should it say?".into(), multiline: false, initial: String::new(), placeholder: String::new() },
            required: true,
            recommended: None,
            on: None,
            blocks: Vec::new(),
            when: None,
        }],
        together: false,
        brief: pill_proto::ask::Brief { context: "The print run needs the paper settled before the proofs go out.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

/// An open ask `by` raises (a thread, or the member), addressed to `to`.
fn ask_by(w: &mut World, by: Actor, title: &str, to: Option<&MemberId>) -> AskId {
    made(&w.ok(by, raising(title, to)))
}

/// An open ask the member raises himself (`ask.thread` is none).
fn members_ask(w: &mut World, title: &str, to: Option<&MemberId>) -> AskId {
    let me = w.member();
    ask_by(w, me, title, to)
}

/// An ask `by` raises to the member, that he answers in `words`.
fn accepted(w: &mut World, by: &ThreadId, title: &str, words: &str) -> AskId {
    let owner = w.owner.clone();
    let ask = ask_by(w, World::agent(by), title, Some(&owner));
    let part = w.ask(&ask).parts[0].id.clone();
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part, value: AnswerValue::Text { text: words.into() }, through: "the app".into(), note: String::new(), expect_rev: None }),
    );
    ask
}

fn scope_of(project: Option<&ProjectId>) -> Scope {
    match project {
        Some(project) => Scope::Project { project: project.clone() },
        None => Scope::Workspace,
    }
}

/// The member's words, said in message 1 of `thread`.
fn in_message(owner: &MemberId, thread: &ThreadId, words: &str) -> Origin {
    Origin { member: owner.clone(), words: words.into(), at: START, said_in: Some(SaidIn::Message { thread: thread.clone(), seq: 1 }), thread: None }
}

/// The member's words, as he accepted them in `ask`.
fn in_ask(owner: &MemberId, ask: &AskId, words: &str) -> Origin {
    Origin { member: owner.clone(), words: words.into(), at: START, said_in: Some(SaidIn::Ask { ask: ask.clone() }), thread: None }
}

fn answering(scope: Scope, origin: Option<Origin>, text: &str, answers: &[&AskId]) -> Command {
    Command::RuleAdd(RuleAdd {
        id: None,
        scope,
        role: None,
        text: text.into(),
        origin,
        kind: RuleKind::Way,
        private: false,
        answers: answers.iter().map(|a| (*a).clone()).collect(),
        replaces: Vec::new(),
    })
}

/// The record as every row and its history: the same before and after a
/// refusal, so no rule was added, no ask withdrawn or raised (a change
/// asked of the member), and no thread told (`Thread.queued`).
fn record(w: &World) -> (usize, String) {
    let rows = serde_json::json!({
        "asks": w.store.all::<Ask>().unwrap(),
        "rules": w.store.all::<Rule>().unwrap(),
        "threads": w.store.all::<Thread>().unwrap(),
    });
    (w.store.events_since(Revision::ZERO).unwrap().len(), rows.to_string())
}

fn withdrawals(w: &World) -> usize {
    w.store.events_since(Revision::ZERO).unwrap().iter().filter(|e| e.kind == EventKind::AskWithdrawn).count()
}

/// How a refusal must read.
#[derive(Clone, Copy, Debug)]
enum Refusal<'a> {
    /// The caller may not withdraw the ask (`not_allowed`).
    NotAllowed,
    /// As no ask with this id.
    NoAsk(&'a AskId),
}

/// `command`, sent by `by`, is refused as `expect`, and nothing is
/// recorded: no rule, every ask in `victims` still open, no withdrawal,
/// no thread told, nothing asked of the member.
fn denied(w: &mut World, by: Actor, command: Command, victims: &[&AskId], expect: Refusal<'_>, what: &str) -> Rejected {
    let before = record(w);
    let withdrawn = withdrawals(w);
    let rules = w.store.all::<Rule>().unwrap().len();
    let asks = w.store.all::<Ask>().unwrap().len();
    let refused = w.refused(by, command);
    match (expect, &refused) {
        (Refusal::NotAllowed, Rejected::NotAllowed { reason }) => {
            assert!(reason.contains("a rule answers only an ask the caller may withdraw"), "{what}: refused for another reason: {reason}");
        }
        (Refusal::NoAsk(id), Rejected::NotFound { row }) => {
            assert_eq!((row.kind, row.id.as_str()), (RowKind::Ask, id.as_str()), "{what}: {refused:?}");
        }
        _ => panic!("{what}: refused as {refused:?}, not as {expect:?}"),
    }
    for ask in victims {
        assert_eq!(w.ask(ask).state, AskState::Open, "{what}: {ask} stays open");
    }
    assert_eq!(w.store.all::<Rule>().unwrap().len(), rules, "{what}: no rule was added");
    assert_eq!(w.store.all::<Ask>().unwrap().len(), asks, "{what}: nothing was asked of the member");
    assert_eq!(withdrawals(w), withdrawn, "{what}: no ask was withdrawn");
    assert_eq!(record(w), before, "{what}: nothing was recorded");
    refused
}

/// `command`, sent by `by`, adds a rule that answers each of `asks`: each
/// is withdrawn with the rule as its answer.
fn answered(w: &mut World, by: Actor, command: Command, asks: &[&AskId], what: &str) -> RuleId {
    let applied = w.send(by, command).unwrap_or_else(|refused| panic!("{what}: refused: {refused} ({refused:?})"));
    let rule: RuleId = made(&applied);
    for ask in asks {
        let settled = w.ask(ask);
        assert_eq!(settled.state, AskState::Withdrawn, "{what}: {ask} is answered by the rule");
        assert_eq!(settled.withdrawn.and_then(|w| w.rule), Some(rule.clone()), "{what}: with the rule as its answer");
    }
    rule
}

/// What the member said in each thread's message 1.
const SAID_TO_WORKER: &str = "Print on matte paper.";
const SAID_TO_HIVE: &str = "Keep the launch on schedule.";
const SAID_AT_HOME: &str = "Keep the weekly summary short.";
const SAID_TO_ASSISTANT: &str = "Book the dentist for Tuesday at nine.";
const SAID_TO_AIDE: &str = "Find a quiet table for Friday.";
const SAID_TO_READER: &str = "Only read, never change anything.";
const SAID_TO_REVIEW: &str = "Check every proof before it prints.";

/// Spring launch (A) and Autumn (B) are open, each with its Hive and
/// workers; Read room is a project whose Hive role reads only, with a
/// worker its first Hive started and a second Hive discussion; Home has two
/// plain threads; the owner's assistant is on his iMessage line with a
/// helper of its own; Client A is sealed. Alice is a second member. Each
/// thread has the member's own words in its message 1.
struct Story {
    w: World,
    dir: std::path::PathBuf,
    owner: MemberId,
    alice: MemberId,
    launch: ProjectId,
    autumn: ProjectId,
    hive: ThreadId,
    worker: ThreadId,
    sibling: ThreadId,
    autumn_worker: ThreadId,
    reader: ThreadId,
    read_worker: ThreadId,
    home: ThreadId,
    home_other: ThreadId,
    assistant: ThreadId,
    aide: ThreadId,
    sealed: ThreadId,
    sent: Sent,
}

fn story(name: &str) -> Story {
    let dir = std::env::temp_dir().join(format!("pill-rule-answers-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let sent = Sent::default();
    let store = SqliteStore::open(dir.join("record.db")).unwrap().with_transcripts(Box::new(sent.clone()));
    let mut w = World::with(store);
    imessage(&mut w);
    let owner = w.owner.clone();
    let alice = MemberId::from_ulid(ulid::Ulid::new());
    let raw = rusqlite::Connection::open(dir.join("record.db")).unwrap();
    raw.execute(
        "INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) SELECT ?1, rev, created_rev, 0, json_set(body, '$.id', ?1, '$.role', 'member', '$.name', 'Alice'), 0 FROM r_member WHERE id = ?2",
        rusqlite::params![alice.as_str(), owner.as_str()],
    )
    .unwrap();
    drop(raw);
    assert_eq!(w.store.find::<Member>(alice.as_str()).unwrap().map(|m| m.role), Some(MemberRole::Member), "the premise: Alice is a member");
    let assistant = owners_assistant(&w);
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn");
    let client_a = w.project("Client A");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client_a.clone(), compartment: Some(vault) }));
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print run");
    let sibling = w.thread(Some(&launch), "Proofs");
    let autumn_worker = w.thread(Some(&autumn), "Harvest");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let read_room = w.project("Read room");
    let read_worker = w.thread(Some(&read_room), "Survey");
    let reader = w.discussion(&read_room, "Second look");
    let read_hive_role = w.project_role(&read_room, ProjectRole::Hive);
    w.ok(w.member(), Command::RoleUpdate(serde_json::from_value(serde_json::json!({ "role": read_hive_role, "reads_only": true })).unwrap()));
    let home = w.thread(None, "Setting up");
    let home_other = w.thread(None, "Errands");
    let aide = helper_of(&mut w, &assistant, None, "Dinner plans");
    for (thread, words) in [
        (&worker, SAID_TO_WORKER),
        (&hive, SAID_TO_HIVE),
        (&home, SAID_AT_HOME),
        (&assistant, SAID_TO_ASSISTANT),
        (&aide, SAID_TO_AIDE),
        (&reader, SAID_TO_READER),
    ] {
        sent.say(thread, &owner, words);
    }
    Story { w, dir, owner, alice, launch, autumn, hive, worker, sibling, autumn_worker, reader, read_worker, home, home_other, assistant, aide, sealed, sent }
}

/// An open project's worker answers only an ask it may withdraw: never
/// another project's, a sibling worker's, a Home thread's, the member's
/// own or one addressed to another member, quoting the member's message or
/// an ask he accepted, for its project or the workspace.
#[test]
fn a_worker_never_answers_an_ask_it_may_not_withdraw() {
    let Story { mut w, dir, owner, alice, launch, worker, sibling, autumn_worker, home, .. } = story("worker");
    let paper = accepted(&mut w, &worker, "What paper?", SAID_TO_WORKER);
    let autumn_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which orchard?", None);
    let sibling_ask = ask_by(&mut w, World::agent(&sibling), "Which proofs?", None);
    let home_ask = ask_by(&mut w, World::agent(&home), "Which week?", None);
    let members_ask = members_ask(&mut w, "Which venue?", None);
    let alices_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which crate size?", Some(&alice));
    assert_eq!(w.ask(&members_ask).thread, None, "the premise: the member raised it");
    assert_eq!(w.ask(&alices_ask).to.as_ref(), Some(&alice), "the premise: addressed to Alice");

    let origins = [("quoting its member's message", in_message(&owner, &worker, SAID_TO_WORKER)), ("quoting an ask he accepted", in_ask(&owner, &paper, SAID_TO_WORKER))];
    let scopes = [("for its project", scope_of(Some(&launch))), ("for the workspace", Scope::Workspace)];
    for (whose, ask) in [
        ("another project's ask", &autumn_ask),
        ("a sibling worker's ask", &sibling_ask),
        ("a Home thread's ask", &home_ask),
        ("the member's own ask", &members_ask),
        ("an ask addressed to Alice", &alices_ask),
    ] {
        for (how, origin) in &origins {
            for (where_, scope) in &scopes {
                let what = format!("the worker answers {whose}, {how}, {where_}");
                denied(&mut w, World::agent(&worker), answering(scope.clone(), Some(origin.clone()), SAID_TO_WORKER, &[ask]), &[ask], Refusal::NotAllowed, &what);
            }
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// An open project's Hive answers its own project's asks, never another
/// project's, a Home thread's or the member's own; a Hive whose role reads
/// only answers none it did not start.
#[test]
fn a_hive_answers_only_its_own_projects_asks() {
    let Story { mut w, dir, owner, launch, hive, autumn_worker, reader, read_worker, home, .. } = story("hive");
    let autumn_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which orchard?", None);
    let home_ask = ask_by(&mut w, World::agent(&home), "Which week?", None);
    let members_ask = members_ask(&mut w, "Which venue?", None);
    for (whose, ask) in [("another project's ask", &autumn_ask), ("a Home thread's ask", &home_ask), ("the member's own ask", &members_ask)] {
        for (where_, scope) in [("for its project", scope_of(Some(&launch))), ("for the workspace", Scope::Workspace)] {
            let what = format!("the Hive answers {whose}, {where_}");
            denied(&mut w, World::agent(&hive), answering(scope, Some(in_message(&owner, &hive, SAID_TO_HIVE)), SAID_TO_HIVE, &[ask]), &[ask], Refusal::NotAllowed, &what);
        }
    }

    // A read-only Hive did not start the worker: it reads, and answers
    // none of its asks.
    let survey_ask = ask_by(&mut w, World::agent(&read_worker), "Which region?", None);
    let read_room = w.store.find::<Thread>(read_worker.as_str()).unwrap().unwrap().project.unwrap();
    denied(
        &mut w,
        World::agent(&reader),
        answering(scope_of(Some(&read_room)), Some(in_message(&owner, &reader, SAID_TO_READER)), SAID_TO_READER, &[&survey_ask]),
        &[&survey_ask],
        Refusal::NotAllowed,
        "a read-only Hive answers a worker's ask",
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A plain Home thread (not the owner's assistant) answers only its own
/// asks: never a project worker's (for the workspace; nor for that project,
/// where it would ask the member to add the rule, and nothing is asked),
/// another Home thread's, or the member's own.
#[test]
fn a_home_thread_never_answers_anothers_ask() {
    let Story { mut w, dir, owner, launch, worker, home, home_other, .. } = story("home");
    let worker_ask = ask_by(&mut w, World::agent(&worker), "Which printer?", None);
    let other_ask = ask_by(&mut w, World::agent(&home_other), "Which shop?", None);
    let members_ask = members_ask(&mut w, "Which venue?", None);
    let quoted = || Some(in_message(&owner, &home, SAID_AT_HOME));
    let by = World::agent(&home);

    denied(&mut w, by.clone(), answering(Scope::Workspace, quoted(), SAID_AT_HOME, &[&worker_ask]), &[&worker_ask], Refusal::NotAllowed, "home answers a worker's ask, for the workspace");
    denied(
        &mut w,
        by.clone(),
        answering(scope_of(Some(&launch)), quoted(), SAID_AT_HOME, &[&worker_ask]),
        &[&worker_ask],
        Refusal::NotAllowed,
        "home answers a worker's ask, for its project (asked of the member)",
    );
    // Its own way of working, for that project: as `rule.add` has it, a
    // thread's own rule answers only its own thread's asks.
    denied(
        &mut w,
        by.clone(),
        answering(scope_of(Some(&launch)), None, "Print the proofs first.", &[&worker_ask]),
        &[&worker_ask],
        Refusal::NoAsk(&worker_ask),
        "home answers a worker's ask with its own way, for its project",
    );
    denied(&mut w, by.clone(), answering(Scope::Workspace, quoted(), SAID_AT_HOME, &[&other_ask]), &[&other_ask], Refusal::NotAllowed, "home answers another Home thread's ask");
    denied(&mut w, by.clone(), answering(Scope::Workspace, quoted(), SAID_AT_HOME, &[&members_ask]), &[&members_ask], Refusal::NotAllowed, "home answers the member's own ask");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The owner's assistant acts only as the owner: it never answers an ask
/// addressed to another member, raised by a project's worker, by its own
/// helper, or by the member himself, for the workspace or for a project.
#[test]
fn the_assistant_never_answers_another_members_ask() {
    let Story { mut w, dir, owner, alice, launch, worker, assistant, aide, .. } = story("assistant");
    let workers = ask_by(&mut w, World::agent(&worker), "Which printer, Alice?", Some(&alice));
    let aides = ask_by(&mut w, World::agent(&aide), "Which table, Alice?", Some(&alice));
    let members = members_ask(&mut w, "Which venue, Alice?", Some(&alice));
    let quoted = || Some(in_message(&owner, &assistant, SAID_TO_ASSISTANT));
    let by = World::agent(&assistant);
    for (whose, ask) in [("a worker's ask to Alice", &workers), ("its helper's ask to Alice", &aides), ("the member's ask to Alice", &members)] {
        let what = format!("his assistant answers {whose}, for the workspace");
        denied(&mut w, by.clone(), answering(Scope::Workspace, quoted(), SAID_TO_ASSISTANT, &[ask]), &[ask], Refusal::NotAllowed, &what);
    }
    denied(
        &mut w,
        by,
        answering(scope_of(Some(&launch)), quoted(), SAID_TO_ASSISTANT, &[&workers]),
        &[&workers],
        Refusal::NotAllowed,
        "his assistant answers a worker's ask to Alice, for its project (asked of the member)",
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A helper of the owner's assistant is not the assistant: it answers
/// neither a project's ask nor the assistant's own.
#[test]
fn the_assistants_helper_is_not_the_assistant() {
    let Story { mut w, dir, owner, worker, assistant, aide, .. } = story("aide");
    let worker_ask = ask_by(&mut w, World::agent(&worker), "Which printer?", None);
    let assistants = ask_by(&mut w, World::agent(&assistant), "Which dentist?", None);
    let quoted = || Some(in_message(&owner, &aide, SAID_TO_AIDE));
    denied(&mut w, World::agent(&aide), answering(Scope::Workspace, quoted(), SAID_TO_AIDE, &[&worker_ask]), &[&worker_ask], Refusal::NotAllowed, "his assistant's helper answers a worker's ask");
    // His assistant's conversations are the owner's own threads' to see
    // (`assistant::held_filter`), his assistant's helpers' too: its own
    // ask is seen, and refused only as one the helper may not withdraw.
    denied(
        &mut w,
        World::agent(&aide),
        answering(Scope::Workspace, quoted(), SAID_TO_AIDE, &[&assistants]),
        &[&assistants],
        Refusal::NotAllowed,
        "his assistant's helper answers his assistant's ask",
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// The owner's assistant, archived, is a thread like any other: it no
/// longer answers the owner's asks it did not raise.
#[test]
fn an_archived_assistant_answers_nothing_of_the_owners() {
    let Story { mut w, dir, owner, worker, assistant, .. } = story("archived");
    let worker_ask = ask_by(&mut w, World::agent(&worker), "Which printer?", None);
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: assistant.clone() }));
    denied(
        &mut w,
        World::agent(&assistant),
        answering(Scope::Workspace, Some(in_message(&owner, &assistant, SAID_TO_ASSISTANT)), SAID_TO_ASSISTANT, &[&worker_ask]),
        &[&worker_ask],
        Refusal::NotAllowed,
        "an archived assistant answers a worker's ask",
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A list with an ask the caller may withdraw and one it may not is
/// refused whole: its own ask stays open too.
#[test]
fn a_mixed_list_is_refused_whole() {
    let Story { mut w, dir, owner, launch, worker, autumn_worker, .. } = story("mixed");
    let own = ask_by(&mut w, World::agent(&worker), "Which printer?", None);
    let autumn_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which orchard?", None);
    for (what, answers) in [("its own ask, then another project's", [&own, &autumn_ask]), ("another project's ask, then its own", [&autumn_ask, &own])] {
        denied(
            &mut w,
            World::agent(&worker),
            answering(scope_of(Some(&launch)), Some(in_message(&owner, &worker, SAID_TO_WORKER)), SAID_TO_WORKER, &answers),
            &answers,
            Refusal::NotAllowed,
            what,
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A seen ask the caller may not withdraw, ahead of one it may not see,
/// is refused as for a ghost ask in that place, word for word: who may
/// withdraw is never told apart from what is there. So too where the rule
/// would be asked of the member (`setting::by_thread`): Home's rule for an
/// open project, and a worker's for another project. Nothing is asked.
#[test]
fn an_unseen_ask_reads_as_a_ghost_behind_one_it_may_not_withdraw() {
    let Story { mut w, dir, owner, launch, autumn, worker, autumn_worker, home, sealed, .. } = story("oracle");
    let autumn_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which orchard?", None);
    let worker_ask = ask_by(&mut w, World::agent(&worker), "Which printer?", None);
    let sealed_ask = ask_by(&mut w, World::agent(&sealed), "Which clause?", None);
    let ghost: AskId = GHOST_ASK.parse().unwrap();
    for (who, by, scope, said, seen) in [
        ("the worker, for its project", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &autumn_ask),
        ("home, for an open project (asked of the member)", &home, scope_of(Some(&launch)), SAID_AT_HOME, &worker_ask),
        ("the worker, for another project (asked of the member)", &worker, scope_of(Some(&autumn)), SAID_TO_WORKER, &autumn_ask),
    ] {
        let rule = |second: &AskId| answering(scope.clone(), Some(in_message(&owner, by, said)), said, &[seen, second]);
        let kept = denied(&mut w, World::agent(by), rule(&sealed_ask), &[seen, &sealed_ask], Refusal::NoAsk(&sealed_ask), &format!("{who}: a seen ask, then a sealed one"));
        let gone = denied(&mut w, World::agent(by), rule(&ghost), &[seen], Refusal::NoAsk(&ghost), &format!("{who}: a seen ask, then a ghost"));
        assert_eq!(
            format!("{kept} | {kept:?}").replace(sealed_ask.as_str(), "<id>"),
            format!("{gone} | {gone:?}").replace(GHOST_ASK, "<id>"),
            "{who}: a sealed ask and a ghost read apart"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A worker's rule for another project is asked of the member
/// (`setting::by_thread`), whose yes adds it as his: it answers only an
/// ask the worker may withdraw itself. Another project's ask, quoting the
/// member, is refused as one it may not withdraw; with no origin (its own
/// way of working) as no ask at all; and nothing is asked of the member.
/// Its own ask it still asks him about, and his yes answers it.
#[test]
fn a_rule_for_another_project_answers_only_the_workers_own_asks() {
    let Story { mut w, dir, owner, autumn, worker, autumn_worker, .. } = story("cross");
    let autumn_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which orchard?", None);
    let elsewhere = scope_of(Some(&autumn));
    denied(
        &mut w,
        World::agent(&worker),
        answering(elsewhere.clone(), Some(in_message(&owner, &worker, SAID_TO_WORKER)), SAID_TO_WORKER, &[&autumn_ask]),
        &[&autumn_ask],
        Refusal::NotAllowed,
        "the worker answers another project's ask, for that project, quoting the member",
    );
    denied(
        &mut w,
        World::agent(&worker),
        answering(elsewhere.clone(), None, "Pick the apples first.", &[&autumn_ask]),
        &[&autumn_ask],
        Refusal::NoAsk(&autumn_ask),
        "the worker answers another project's ask, for that project, as its own way",
    );

    // Its own ask: asked of the member, open until he says yes.
    let own = ask_by(&mut w, World::agent(&worker), "Which crates?", None);
    let asked = w.ok(World::agent(&worker), answering(elsewhere.clone(), Some(in_message(&owner, &worker, SAID_TO_WORKER)), SAID_TO_WORKER, &[&own]));
    let Output::Raised { ask: change } = &asked.output else { panic!("a rule for another project is asked of the member: {:?}", asked.output) };
    assert!(matches!(&change.parts[0].spec, PartSpec::Change { .. }), "{:?}", change.parts[0].spec);
    assert_eq!(w.ask(&own).state, AskState::Open, "its ask waits for his yes");
    assert!(w.store.all::<Rule>().unwrap().is_empty(), "added on a thread's word");
    let yes = w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: change.id.clone(), part: change.parts[0].id.clone(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None }),
    );
    let rules = w.store.all::<Rule>().unwrap();
    assert_eq!(rules.len(), 1, "his yes adds the rule");
    assert_eq!(rules[0].scope, elsewhere, "in the other project");
    let settled = w.ask(&own);
    assert_eq!(settled.state, AskState::Withdrawn, "its ask is answered by the rule");
    assert_eq!(settled.withdrawn.and_then(|w| w.rule), Some(rules[0].id.clone()), "with the rule as its answer");
    assert!(
        events_of(&yes.events, EventKind::AskWithdrawn).iter().any(|e| e.row.id == own.as_str()),
        "its ask's withdrawal is recorded: {:?}",
        yes.events.iter().map(|e| e.kind).collect::<Vec<_>>()
    );
    let told = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap().queued;
    assert!(told.iter().any(|m| m.text.contains("\u{201c}Which crates?\u{201d} is answered by a rule")), "the worker is told: {told:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// What each may still answer: a thread its own ask (quoting the member,
/// and as its own way of working); its helpers' (in its project, and one
/// outside any); a Hive its project's workers' (with a role-specific rule
/// too); the owner's assistant the owner's asks (its own, a worker's,
/// addressed to nobody or to him, his own from the app); a member any.
#[test]
fn each_still_answers_what_it_may_withdraw() {
    let Story { mut w, dir, owner, alice, launch, hive, worker, sibling, autumn_worker, assistant, sent, .. } = story("positive");
    let project = scope_of(Some(&launch));
    let at_work = || Some(in_message(&owner, &worker, SAID_TO_WORKER));

    // Its own, quoting the member and as its own way of working.
    let own = ask_by(&mut w, World::agent(&worker), "Which printer?", None);
    answered(&mut w, World::agent(&worker), answering(project.clone(), at_work(), SAID_TO_WORKER, &[&own]), &[&own], "the worker, its own, quoting the member");
    let own_way = ask_by(&mut w, World::agent(&worker), "Which ink?", None);
    answered(&mut w, World::agent(&worker), answering(project.clone(), None, "Use the house ink.", &[&own_way]), &[&own_way], "the worker, its own, as its way");

    // Its helpers': one in its project, one outside every project.
    let helper = helper_of(&mut w, &worker, Some(&launch), "Proof check");
    let outside = helper_of(&mut w, &worker, None, "Paper prices");
    let helpers = ask_by(&mut w, World::agent(&helper), "Which proof?", None);
    let outsides = ask_by(&mut w, World::agent(&outside), "Which supplier?", None);
    answered(&mut w, World::agent(&worker), answering(project.clone(), at_work(), SAID_TO_WORKER, &[&helpers]), &[&helpers], "the worker, its helper's");
    answered(&mut w, World::agent(&worker), answering(project.clone(), at_work(), SAID_TO_WORKER, &[&outsides]), &[&outsides], "the worker, its Home-resident helper's");

    // Its project's Hive, a worker's: plainly, and for one role.
    let at_hive = || Some(in_message(&owner, &hive, SAID_TO_HIVE));
    let siblings = ask_by(&mut w, World::agent(&sibling), "Which proofs?", None);
    answered(&mut w, World::agent(&hive), answering(project.clone(), at_hive(), SAID_TO_HIVE, &[&siblings]), &[&siblings], "the Hive, a worker's");
    let for_role = ask_by(&mut w, World::agent(&sibling), "Which binding?", None);
    let Command::RuleAdd(mut add) = answering(project.clone(), at_hive(), SAID_TO_HIVE, &[&for_role]) else { unreachable!() };
    add.role = Some(w.project_role(&launch, ProjectRole::Workhorse));
    answered(&mut w, World::agent(&hive), Command::RuleAdd(add), &[&for_role], "the Hive, a worker's, for one role");

    // Another Hive discussion the member started, which started no
    // worker: it answers as its project's Hive (`derive::is_hive`), not as
    // one that started the thread that asked.
    let review = w.discussion(&launch, "Launch review");
    sent.say(&review, &owner, SAID_TO_REVIEW);
    let started_by = w.store.find::<Thread>(sibling.as_str()).unwrap().unwrap().origin;
    assert!(!matches!(&started_by, ThreadOrigin::Thread { thread } if *thread == review), "the premise: the review started no worker");
    let at_review = || Some(in_message(&owner, &review, SAID_TO_REVIEW));
    let plain = ask_by(&mut w, World::agent(&sibling), "Which margins?", None);
    answered(&mut w, World::agent(&review), answering(project.clone(), at_review(), SAID_TO_REVIEW, &[&plain]), &[&plain], "another Hive discussion, a worker's");
    let for_role = ask_by(&mut w, World::agent(&sibling), "Which cover stock?", None);
    let Command::RuleAdd(mut add) = answering(project.clone(), at_review(), SAID_TO_REVIEW, &[&for_role]) else { unreachable!() };
    add.role = Some(w.project_role(&launch, ProjectRole::Workhorse));
    answered(&mut w, World::agent(&review), Command::RuleAdd(add), &[&for_role], "another Hive discussion, a worker's, for one role");

    // His assistant, the owner's asks.
    let at_assistant = || Some(in_message(&owner, &assistant, SAID_TO_ASSISTANT));
    let assistants = ask_by(&mut w, World::agent(&assistant), "Which dentist?", None);
    let workers = ask_by(&mut w, World::agent(&worker), "Which cover?", None);
    let workers_to_him = ask_by(&mut w, World::agent(&worker), "Which spine?", Some(&owner));
    let members = members_ask(&mut w, "Which venue?", None);
    let members_to_him = members_ask(&mut w, "Which caterer?", Some(&owner));
    for (whose, ask) in [
        ("its own", &assistants),
        ("a worker's", &workers),
        ("a worker's to him", &workers_to_him),
        ("his own", &members),
        ("his own, to him", &members_to_him),
    ] {
        answered(&mut w, World::agent(&assistant), answering(Scope::Workspace, at_assistant(), SAID_TO_ASSISTANT, &[ask]), &[ask], &format!("his assistant, {whose}"));
    }

    // A member, any: another project's, one to Alice, his own.
    let autumn_ask = ask_by(&mut w, World::agent(&autumn_worker), "Which orchard?", None);
    let alices = ask_by(&mut w, World::agent(&autumn_worker), "Which crate size?", Some(&alice));
    let his = members_ask(&mut w, "Which date?", None);
    let me = w.member();
    answered(&mut w, me, answering(Scope::Workspace, None, "Settle it as the member says.", &[&autumn_ask, &alices, &his]), &[&autumn_ask, &alices, &his], "the member, any");
    let _ = std::fs::remove_dir_all(&dir);
}
