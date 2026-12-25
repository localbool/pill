//! No thread with a side in a sealed compartment writes or changes a
//! workspace rule (`rule::workspace_rule_not_sealed`), however it names the
//! words it rests on. Every open thread is given the workspace's rules in
//! its opening, so a member's words quoted from behind a wall
//! (`origin.said_in` naming a sealed message or an ask he accepted there)
//! would otherwise reach them.
//!
//! - `rule.add` for the workspace is refused as not allowed from a sealed
//!   project's thread, a sealed root's helper outside projects, a helper
//!   two hops below a sealed root, and three straddlers (a sealed root's
//!   helper moved into an open project; an open project's thread whose
//!   parent alone, between it and its open root, is sealed; a sealed root's
//!   helper moved into another sealed compartment), whether it quotes the
//!   member's message in itself, an ask he accepted there, for a workspace
//!   role, privately, answering its own open ask (which stays open), with
//!   no origin, or naming itself as the origin. Nothing is recorded. (A
//!   straddler sees no ask it raises itself, so the guard refuses those two
//!   as a ghost ask first.)
//! - `rule.edit` of a workspace rule from each of them still reads word for
//!   word as a ghost rule (`setting::guard`'s `rule_seen`), ahead of the
//!   reducer's own refusal.
//! - A workspace `rule.add` naming a row kept from a sealed thread (an open
//!   ask it answers, an open thread it quotes, a workspace rule it
//!   replaces) still reads word for word as a ghost of that kind.
//! - The member, the hub, an open Home thread, the owner's assistant and an
//!   open project's thread still write and change workspace rules as before, and
//!   a sealed thread its own sealed project's.
//!
//! `itm_01M9JXK6D5K8Z5AXCMKTDBJR5K` (`#8523`, `#7638` §5).
//!
//! Run with `cargo test -p pill-record --test sealed_routines sealed_workspace_rule_write_guard::`.

use crate::common;

use std::sync::{Arc, Mutex};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, Said, SqliteStore, Transcripts};

/// A workspace role that is not there.
const GHOST_WORKSPACE_ROLE: &str = "rol_01JD0000000000000000000000";
const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_ASK: &str = "ask_01JD0000000000000000000000";
const GHOST_RULE: &str = "rul_01JD0000000000000000000000";

/// What the reducer says when it refuses a sealed thread's workspace rule.
const SEALED_REFUSAL: &str = "a thread in a sealed compartment does not write or change the workspace's rules";

fn ghost<T: std::str::FromStr>(id: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    id.parse().unwrap()
}

/// What members sent to threads, for a store that is asked to check a rule
/// against the message it names.
#[derive(Clone, Default)]
struct Sent(Arc<Mutex<Vec<(ThreadId, u64, Said)>>>);

impl Sent {
    fn say(&self, thread: &ThreadId, seq: u64, member: &MemberId, text: &str) {
        self.0.lock().unwrap().push((thread.clone(), seq, Said { member: member.clone(), text: text.into(), at: None }));
    }
}

impl Transcripts for Sent {
    fn message(&self, thread: &ThreadId, seq: u64) -> Option<Said> {
        self.0.lock().unwrap().iter().find(|(t, s, _)| t == thread && *s == seq).map(|(_, _, said)| said.clone())
    }
}

fn seal(w: &mut World, project: &ProjectId, name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
}

// The built-in iMessage line, the member's own, with his assistant on it.

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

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

fn raising(title: &str) -> AskRaise {
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: None,
        to: None,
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
        brief: pill_proto::ask::Brief { context: "Client A's contract review needs the clause numbered before it is sent back.".into(), ..Default::default() },
        blocks: Vec::new(),
    }
}

/// An open ask `by` raises, on no item.
fn ask_of(w: &mut World, by: &ThreadId, title: &str) -> AskId {
    made(&w.ok(World::agent(by), Command::AskRaise(raising(title))))
}

/// An ask `by` raises to the member, that he answers in `words`.
fn accepted(w: &mut World, by: &ThreadId, title: &str, words: &str) -> AskId {
    let mut raise = raising(title);
    raise.to = Some(w.owner.clone());
    let ask: AskId = made(&w.ok(World::agent(by), Command::AskRaise(raise)));
    let part = w.ask(&ask).parts[0].id.clone();
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part, value: AnswerValue::Text { text: words.into() }, through: "the app".into(), note: String::new(), expect_rev: None }),
    );
    ask
}

fn in_message(owner: &MemberId, thread: &ThreadId, words: &str) -> Origin {
    Origin { member: owner.clone(), words: words.into(), at: START, said_in: Some(SaidIn::Message { thread: thread.clone(), seq: 1 }), thread: None }
}

fn in_ask(owner: &MemberId, ask: &AskId, words: &str) -> Origin {
    Origin { member: owner.clone(), words: words.into(), at: START, said_in: Some(SaidIn::Ask { ask: ask.clone() }), thread: None }
}

/// The thread itself named as the rule's origin.
fn its_own(owner: &MemberId, thread: &ThreadId, words: &str) -> Origin {
    Origin { member: owner.clone(), words: words.into(), at: START, said_in: None, thread: Some(thread.clone()) }
}

fn rule_add(scope: Scope, text: &str, origin: Option<Origin>) -> RuleAdd {
    RuleAdd { id: None, scope, role: None, text: text.into(), origin, kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }
}

fn rule_edit(rule: &RuleId, text: &str, origin: Option<Origin>) -> Command {
    Command::RuleEdit(RuleEdit { rule: rule.clone(), text: Some(text.into()), origin, standing: None, private: None })
}

fn project_scope(project: &ProjectId) -> Scope {
    Scope::Project { project: project.clone() }
}

fn workspace_rules(w: &World) -> usize {
    w.store.all::<Rule>().unwrap().iter().filter(|r| r.scope == Scope::Workspace).count()
}

/// The record as every row and its history: the same before and after a
/// refusal, so nothing was added, changed, withdrawn, raised or told.
fn record(w: &World) -> (usize, String) {
    let rows = serde_json::json!({
        "asks": w.store.all::<Ask>().unwrap(),
        "rules": w.store.all::<Rule>().unwrap(),
        "threads": w.store.all::<Thread>().unwrap(),
    });
    (w.store.events_since(Revision::ZERO).unwrap().len(), rows.to_string())
}

/// `command` from `by` is refused as not allowed, by the sealed-workspace
/// check itself, and nothing is recorded.
fn refused_as_sealed(w: &mut World, by: &ThreadId, command: Command, what: &str) {
    let before = record(w);
    match w.refused(World::agent(by), command) {
        Rejected::NotAllowed { reason } => assert_eq!(reason, SEALED_REFUSAL, "{what}"),
        other => panic!("{what}: refused as {other:?}, not as not allowed"),
    }
    assert_eq!(record(w), before, "{what}: nothing was recorded");
}

/// The refusal reads as no row of `kind`, naming the id it was given, and
/// word for word as the one for a ghost id.
fn read_alike(kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, kind: RowKind, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, missing_id)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, kind, "{what}: {refused:?}");
                assert_eq!(row.id, id, "{what}: the refusal names another row than the one given");
            }
            other => panic!("{what}: refused as {other:?}, not as no {kind:?}"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: a kept row and a missing one read apart"
    );
}

/// `kept` and `gone` (the same command naming a ghost id instead), sent by
/// `by`, are refused word for word alike, and nothing is recorded.
#[allow(clippy::too_many_arguments)]
fn refused_alike(w: &mut World, by: &ThreadId, kept: Command, gone: Command, kept_id: &str, gone_id: &str, kind: RowKind, what: &str) {
    let before = record(w);
    let refused = w.refused(World::agent(by), kept);
    let missing = w.refused(World::agent(by), gone);
    read_alike(&refused, kept_id, &missing, gone_id, kind, what);
    assert_eq!(record(w), before, "{what}: nothing was recorded");
}

/// What the member said in each thread's message 1.
const SAID_TO_ASSISTANT: &str = "Book the dentist for Tuesday at nine.";
const SAID_AT_HOME: &str = "Keep the weekly summary short.";
const SAID_TO_WORKER: &str = "Print on matte paper.";
const SAID_IN_VAULT: &str = "Clause 9 stays confidential until signing.";
const SAID_TO_HELPER: &str = "Redact the client's name in every draft.";
const SAID_TO_LEAF: &str = "Number every annex by hand.";
const SAID_TO_STRADDLER: &str = "Pick the apples by Friday.";
const SAID_BETWEEN: &str = "Send the contract summary to the launch team.";
const SAID_ACROSS_VAULTS: &str = "Compare the two bids clause by clause.";

/// Client A is sealed, and Rival in a compartment of its own; Spring launch
/// and Autumn are open. A sealed thread works in Client A; its helper
/// outside projects, that helper's own helper (two hops below the sealed
/// root), a straddler (another of its helpers, moved into Autumn) and one
/// across two vaults (another, moved into Rival) sit outside it. A Spring
/// launch plan's helper, moved into Client A, has a helper of its own moved
/// into Autumn: open itself and at its root, sealed only between. Home, a
/// Spring launch worker and the owner's assistant are wholly open. Each has
/// the member's own words in its message 1.
struct Walls {
    w: World,
    owner: MemberId,
    client_a: ProjectId,
    home: ThreadId,
    worker: ThreadId,
    assistant: ThreadId,
    sealed: ThreadId,
    helper: ThreadId,
    leaf: ThreadId,
    straddler: ThreadId,
    between: ThreadId,
    across_vaults: ThreadId,
}

fn walls() -> Walls {
    let sent = Sent::default();
    let mut w = World::with(SqliteStore::in_memory().unwrap().with_transcripts(Box::new(sent.clone())));
    imessage(&mut w);
    let owner = w.owner.clone();
    let assistant = owners_assistant(&w);
    let client_a = w.project("Client A");
    seal(&mut w, &client_a, "Clients");
    let rival = w.project("Rival");
    seal(&mut w, &rival, "Rival");
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn");
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print run");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let helper = helper_of(&mut w, &sealed, None, "Redaction");
    let leaf = helper_of(&mut w, &helper, None, "Annexes");
    let straddler = helper_of(&mut w, &sealed, None, "Autumn notes");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: straddler.clone(), project: Some(autumn.clone()) }));
    // Sealed only between: an open root, a parent moved into Client A, and
    // its helper moved into Autumn.
    let plan = w.thread(Some(&launch), "Launch plan");
    let contract = helper_of(&mut w, &plan, Some(&launch), "Contract check");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: contract.clone(), project: Some(client_a.clone()) }));
    let between = helper_of(&mut w, &contract, None, "Autumn contract notes");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: between.clone(), project: Some(autumn.clone()) }));
    // Across two vaults: a Client A helper moved into Rival.
    let across_vaults = helper_of(&mut w, &sealed, None, "Bid comparison");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: across_vaults.clone(), project: Some(rival.clone()) }));
    for (thread, words) in [
        (&assistant, SAID_TO_ASSISTANT),
        (&home, SAID_AT_HOME),
        (&worker, SAID_TO_WORKER),
        (&sealed, SAID_IN_VAULT),
        (&helper, SAID_TO_HELPER),
        (&leaf, SAID_TO_LEAF),
        (&straddler, SAID_TO_STRADDLER),
        (&between, SAID_BETWEEN),
        (&across_vaults, SAID_ACROSS_VAULTS),
    ] {
        sent.say(thread, 1, &owner, words);
    }
    Walls { w, owner, client_a, home, worker, assistant, sealed, helper, leaf, straddler, between, across_vaults }
}

/// Each sealed caller, with the member's words in its own message 1, and
/// whether it sees the asks it raises itself. Every one does: a
/// straddler's asks stay outside projects (`derive::ask_place`), its own
/// thread's alone, so the reducer refuses it, as for any sealed caller.
fn sealed_callers(walls: &Walls) -> Vec<(&'static str, ThreadId, &'static str, bool)> {
    vec![
        ("sealed project's thread", walls.sealed.clone(), SAID_IN_VAULT, true),
        ("sealed root's helper outside projects", walls.helper.clone(), SAID_TO_HELPER, true),
        ("helper two hops below a sealed root", walls.leaf.clone(), SAID_TO_LEAF, true),
        ("straddler quoting itself", walls.straddler.clone(), SAID_TO_STRADDLER, true),
        ("straddler sealed only between it and its open root", walls.between.clone(), SAID_BETWEEN, true),
        ("straddler across two vaults", walls.across_vaults.clone(), SAID_ACROSS_VAULTS, true),
    ]
}

/// `command` from `by` is refused as no such ask, naming `ask`, and nothing
/// is recorded.
fn refused_as_no_ask(w: &mut World, by: &ThreadId, command: Command, ask: &AskId, what: &str) {
    let before = record(w);
    match w.refused(World::agent(by), command) {
        Rejected::NotFound { row } => assert_eq!((row.kind, row.id.as_str()), (RowKind::Ask, ask.as_str()), "{what}"),
        other => panic!("{what}: refused as {other:?}, not as no ask"),
    }
    assert_eq!(record(w), before, "{what}: nothing was recorded");
}

/// The bypass of `#8523` §1: a sealed caller writes a workspace rule quoting
/// the member's words from behind its wall, in every form `rule.add` takes.
/// Each is refused as not allowed by the reducer, nothing is recorded, its
/// own open ask stays open, and no workspace rule is ever written.
#[test]
fn a_sealed_thread_never_writes_a_workspace_rule() {
    let mut walls = walls();
    let callers = sealed_callers(&walls);
    let Walls { w, owner, .. } = &mut walls;
    let owner = owner.clone();
    let everywhere = w.role("Reviewer", |_| {});
    for (who, by, said, sees_own) in &callers {
        let own_accepted = accepted(w, by, "Which words hold?", said);
        let own_open = ask_of(w, by, "Which annex first?");
        let quoted = || rule_add(Scope::Workspace, said, Some(in_message(&owner, by, said)));
        let mut for_role = quoted();
        for_role.role = Some(everywhere.clone());
        let mut for_ghost_role = quoted();
        for_ghost_role.role = Some(GHOST_WORKSPACE_ROLE.parse().unwrap());
        let mut private = quoted();
        private.private = true;
        let mut answering = quoted();
        answering.answers = vec![own_open.clone()];
        let cases: Vec<(&str, RuleAdd)> = vec![
            ("quoting the member's message in itself", quoted()),
            ("as a private rule", private),
            ("with no origin", rule_add(Scope::Workspace, said, None)),
            ("naming itself as the origin", rule_add(Scope::Workspace, said, Some(its_own(&owner, by, said)))),
        ];
        for (how, add) in cases {
            refused_as_sealed(w, by, Command::RuleAdd(add), &format!("{who} writes a workspace rule {how}"));
        }
        // A workspace role is the workspace's, seen from open work only
        // (`#7648` L4): from behind a wall it reads as no role, word for
        // word as a ghost, before the rule is looked at.
        let before = record(w);
        let kept = w.refused(World::agent(by), Command::RuleAdd(for_role));
        let missing = w.refused(World::agent(by), Command::RuleAdd(for_ghost_role));
        read_alike(&kept, everywhere.as_str(), &missing, GHOST_WORKSPACE_ROLE, RowKind::Role, &format!("{who} writes a workspace rule for a workspace role"));
        assert_eq!(record(w), before, "{who}: nothing was recorded");
        // Naming its own asks: refused by the reducer where it sees them,
        // else as a ghost ask by the guard ahead of it.
        let by_ask: Vec<(&str, RuleAdd, &AskId)> = vec![
            ("quoting an ask he accepted there", rule_add(Scope::Workspace, said, Some(in_ask(&owner, &own_accepted, said))), &own_accepted),
            ("answering its own open ask", answering, &own_open),
        ];
        for (how, add, ask) in by_ask {
            let what = format!("{who} writes a workspace rule {how}");
            if *sees_own {
                refused_as_sealed(w, by, Command::RuleAdd(add), &what);
            } else {
                refused_as_no_ask(w, by, Command::RuleAdd(add), ask, &what);
            }
        }
        assert_eq!(w.ask(&own_open).state, AskState::Open, "{who}: its own ask stays open, never withdrawn");
        assert_eq!(w.ask(&own_accepted).state, AskState::Answered, "{who}: the accepted ask is left as it was");
    }
    assert_eq!(workspace_rules(w), 0, "no workspace rule was written");
    assert!(w.store.all::<Rule>().unwrap().is_empty(), "no rule was written at all");
}

/// `rule.edit` of a workspace rule from each sealed caller still reads word
/// for word as a ghost rule (`setting::guard`'s `rule_seen`), quoting its
/// own message, an ask he accepted there, or with no origin. The rule is
/// never changed. (The reducer's own refusal, behind the guard, is pinned
/// by `rule.rs`'s unit tests.)
#[test]
fn a_sealed_thread_never_changes_a_workspace_rule() {
    let mut walls = walls();
    let callers = sealed_callers(&walls);
    let Walls { w, owner, .. } = &mut walls;
    let owner = owner.clone();
    let rule: RuleId = made(&w.ok(w.member(), Command::RuleAdd(rule_add(Scope::Workspace, "Summaries are short.", None))));
    let ghost_rule: RuleId = ghost(GHOST_RULE);
    let rules_before = serde_json::to_string(&w.store.all::<Rule>().unwrap()).unwrap();
    for (who, by, said, _) in &callers {
        let own_accepted = accepted(w, by, "Which words hold?", said);
        let origins = [
            ("quoting its own message", Some(in_message(&owner, by, said))),
            ("quoting an ask he accepted there", Some(in_ask(&owner, &own_accepted, said))),
            ("with no origin", None),
        ];
        for (how, origin) in origins {
            refused_alike(
                w,
                by,
                rule_edit(&rule, said, origin.clone()),
                rule_edit(&ghost_rule, said, origin),
                rule.as_str(),
                GHOST_RULE,
                RowKind::Rule,
                &format!("{who} edits a workspace rule {how}"),
            );
        }
    }
    assert_eq!(serde_json::to_string(&w.store.all::<Rule>().unwrap()).unwrap(), rules_before, "no rule was changed");
}

/// A workspace `rule.add` from a sealed caller naming a row kept from it
/// still reads word for word as a ghost of that kind: an open project's ask
/// it answers, an open thread's message it quotes, a workspace rule it
/// replaces. `setting::guard` comes first, so the new check never tells a
/// kept row from a missing one.
#[test]
fn a_sealed_threads_workspace_rule_still_reads_kept_rows_as_ghosts() {
    let mut walls = walls();
    let callers = sealed_callers(&walls);
    let worker = walls.worker.clone();
    let Walls { w, owner, .. } = &mut walls;
    let owner = owner.clone();
    let open_ask = ask_of(w, &worker, "Which printer?");
    let workspace_rule: RuleId = made(&w.ok(w.member(), Command::RuleAdd(rule_add(Scope::Workspace, "Summaries are short.", None))));
    let (ghost_ask, ghost_thread, ghost_rule): (AskId, ThreadId, RuleId) = (ghost(GHOST_ASK), ghost(GHOST_THREAD), ghost(GHOST_RULE));
    for (who, by, said, _) in &callers {
        let answering = |ask: &AskId| {
            let mut add = rule_add(Scope::Workspace, said, Some(in_message(&owner, by, said)));
            add.answers = vec![ask.clone()];
            Command::RuleAdd(add)
        };
        refused_alike(w, by, answering(&open_ask), answering(&ghost_ask), open_ask.as_str(), GHOST_ASK, RowKind::Ask, &format!("{who} answers an open project's ask"));
        let quoting = |thread: &ThreadId| Command::RuleAdd(rule_add(Scope::Workspace, SAID_TO_WORKER, Some(in_message(&owner, thread, SAID_TO_WORKER))));
        refused_alike(w, by, quoting(&worker), quoting(&ghost_thread), worker.as_str(), GHOST_THREAD, RowKind::Thread, &format!("{who} quotes an open thread"));
        let replacing = |older: &RuleId| {
            let mut add = rule_add(Scope::Workspace, said, Some(in_message(&owner, by, said)));
            add.replaces = vec![older.clone()];
            Command::RuleAdd(add)
        };
        refused_alike(w, by, replacing(&workspace_rule), replacing(&ghost_rule), workspace_rule.as_str(), GHOST_RULE, RowKind::Rule, &format!("{who} replaces a workspace rule"));
    }
    assert_eq!(w.ask(&open_ask).state, AskState::Open, "the open ask stays open");
    assert_eq!(w.store.all::<Rule>().unwrap().len(), 1, "no rule was added or replaced");
}

/// Who may still write and change workspace rules: the member (with and
/// without an origin), the hub (quoting the member), an open Home thread (its own way, and quoting the
/// member), the owner's assistant and an open project's thread (quoting
/// the member's message or an ask he accepted; the worker's own way still
/// goes to its own project only), and a sealed thread its own sealed
/// project's rules.
#[test]
fn open_threads_and_the_member_still_write_workspace_rules() {
    let Walls { mut w, owner, client_a, home, worker, assistant, sealed, .. } = walls();
    let w = &mut w;

    // The member.
    let members: RuleId = made(&w.ok(w.member(), Command::RuleAdd(rule_add(Scope::Workspace, "Summaries are short.", None))));
    let with_origin = Origin { member: owner.clone(), words: "Answer in English.".into(), at: START, said_in: None, thread: None };
    let quoted_by_member: RuleId = made(&w.ok(w.member(), Command::RuleAdd(rule_add(Scope::Workspace, "Answer in English.", Some(with_origin.clone())))));
    w.ok(w.member(), rule_edit(&members, "Summaries are very short.", None));
    w.ok(w.member(), rule_edit(&quoted_by_member, "Answer in English.", Some(with_origin)));
    assert_eq!(w.store.find::<Rule>(members.as_str()).unwrap().unwrap().text, "Summaries are very short.");

    // The hub, quoting the member's message it sees.
    let at_home = in_message(&owner, &home, SAID_AT_HOME);
    let hubs: RuleId = made(&w.hub(Command::RuleAdd(rule_add(Scope::Workspace, SAID_AT_HOME, Some(at_home.clone())))).expect("the hub adds a workspace rule"));
    let row = w.store.find::<Rule>(hubs.as_str()).unwrap().unwrap();
    assert_eq!((row.scope, row.text.as_str()), (Scope::Workspace, SAID_AT_HOME), "the hub's workspace rule");
    w.hub(rule_edit(&members, SAID_AT_HOME, Some(at_home))).expect("the hub changes a workspace rule");
    assert_eq!(w.store.find::<Rule>(members.as_str()).unwrap().unwrap().text, SAID_AT_HOME, "the hub's change holds");

    // Open threads quoting the member, in his message and in an ask he
    // accepted, on `rule.add` and on `rule.edit` of a workspace rule.
    for (who, by, said) in [("home", &home, SAID_AT_HOME), ("his assistant", &assistant, SAID_TO_ASSISTANT), ("an open project's thread", &worker, SAID_TO_WORKER)] {
        let ask = accepted(w, by, "Which words hold?", said);
        for origin in [in_message(&owner, by, said), in_ask(&owner, &ask, said)] {
            let rule: RuleId = made(&w.ok(World::agent(by), Command::RuleAdd(rule_add(Scope::Workspace, said, Some(origin.clone())))));
            let row = w.store.find::<Rule>(rule.as_str()).unwrap().unwrap();
            assert_eq!((row.scope, row.text.as_str()), (Scope::Workspace, said), "{who}: a workspace rule in the member's words");
            w.ok(World::agent(by), rule_edit(&members, said, Some(origin)));
            assert_eq!(w.store.find::<Rule>(members.as_str()).unwrap().unwrap().text, said, "{who}: its change holds");
        }
    }

    // Home's own way of working, written and changed with no origin.
    let homes: RuleId = made(&w.ok(World::agent(&home), Command::RuleAdd(rule_add(Scope::Workspace, "Answer in short paragraphs.", None))));
    assert_eq!(w.store.find::<Rule>(homes.as_str()).unwrap().unwrap().origin.thread.as_ref(), Some(&home));
    w.ok(World::agent(&home), rule_edit(&homes, "Answer in two short paragraphs.", None));
    assert_eq!(w.store.find::<Rule>(homes.as_str()).unwrap().unwrap().text, "Answer in two short paragraphs.");

    // An open project's thread still writes no workspace way of its own.
    match w.refused(World::agent(&worker), Command::RuleAdd(rule_add(Scope::Workspace, "Always reply in French.", None))) {
        Rejected::NotAllowed { reason } => assert_ne!(reason, SEALED_REFUSAL, "the worker is not sealed: {reason}"),
        other => panic!("refused as {other:?}"),
    }

    // A sealed thread, its own sealed project's rules.
    let vault_scope = project_scope(&client_a);
    let vault_ask = accepted(w, &sealed, "Which clause stays?", SAID_IN_VAULT);
    let vault_rule: RuleId = made(&w.ok(w.member(), Command::RuleAdd(rule_add(vault_scope.clone(), "Clauses are numbered.", None))));
    for origin in [in_message(&owner, &sealed, SAID_IN_VAULT), in_ask(&owner, &vault_ask, SAID_IN_VAULT)] {
        let rule: RuleId = made(&w.ok(World::agent(&sealed), Command::RuleAdd(rule_add(vault_scope.clone(), SAID_IN_VAULT, Some(origin.clone())))));
        assert_eq!(w.store.find::<Rule>(rule.as_str()).unwrap().unwrap().scope, vault_scope, "a rule of its own sealed project");
        w.ok(World::agent(&sealed), rule_edit(&vault_rule, SAID_IN_VAULT, Some(origin)));
        assert_eq!(w.store.find::<Rule>(vault_rule.as_str()).unwrap().unwrap().text, SAID_IN_VAULT);
    }
    let own_way: RuleId = made(&w.ok(World::agent(&sealed), Command::RuleAdd(rule_add(vault_scope.clone(), "Keep clause notes in the vault.", None))));
    assert_eq!(w.store.find::<Rule>(own_way.as_str()).unwrap().unwrap().origin.thread.as_ref(), Some(&sealed));
    assert!(
        w.store.all::<Rule>().unwrap().iter().filter(|r| r.scope == Scope::Workspace).all(|r| !matches!(&r.origin.said_in, Some(SaidIn::Message { thread, .. }) if *thread == sealed)),
        "no workspace rule quotes the sealed thread"
    );
}
