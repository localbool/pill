//! Every row a thread's `rule.add`, `rule.edit` or `rule.remove` names by
//! its id is refused alike for one that is not there and one kept from the
//! thread (`setting::guard`'s `rule_rows_seen`), ahead of the rule's own
//! checks, of the project it is scoped to and of asking the member
//! (`by_thread`):
//!
//! - the rule `rule.edit` or `rule.remove` names: a workspace rule from a
//!   sealed thread (active, removed or a standing approval), an open
//!   project's from a sealed thread, and a straddler's own project's;
//! - the asks a new rule answers (`answers`), which the hub withdraws, and
//!   whose threads it tells, once the rule is added: a sealed project's ask
//!   (either way across the wall, and from a straddler, its own project's
//!   too), the owner's assistant's, and a `To send` ask a draft of his
//!   assistant's was merged into;
//! - where the member said the words a rule rests on (`origin.said_in`):
//!   the thread of a message, or an ask he accepted, matched words or not,
//!   so no member's words are matched across a wall;
//! - the role a new rule is for (`role`): a project's role across a sealed
//!   wall; a workspace role from sealed work (`#7648` L4), every open
//!   scope's otherwise;
//! - the rules a new one replaces (`replaces`), active or removed: a sealed
//!   project's from open work, an open project's or the workspace's from a
//!   sealed thread.
//!
//! The refusal reads word for word as the one for a ghost id of the same
//! kind, names the id given, and nothing is recorded: no rule added or
//! changed, no ask withdrawn or raised, no thread told.
//!
//! `itm_01M9JSEZ9J8QKD16Q8H203JK5F` (`#7465` L4).
//!
//! Run with `cargo test -p pill-record --test sealed_routines sealed_rule_commands_guard::`.

use crate::common;

use std::sync::{Arc, Mutex};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, Said, SqliteStore, Transcripts};

const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_ROLE: &str = "rol_01JD0000000000000000000000";
const GHOST_ASK: &str = "ask_01JD0000000000000000000000";
const GHOST_RULE: &str = "rul_01JD0000000000000000000000";

/// Words no member said anywhere.
const UNSAID: &str = "Nobody ever said this.";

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

fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

// The channel setup the assistant tests use: the built-in iMessage line,
// the member's own, with his assistant on it.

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

/// A straddler: a sealed root's helper outside projects that the member
/// moves into an open project, so its sides are that open project and the
/// sealed root's compartment.
fn straddler_of(w: &mut World, root: &ThreadId, project: &ProjectId) -> ThreadId {
    let thread = helper_of(w, root, None, "Autumn notes");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: Some(project.clone()) }));
    thread
}

fn raising(title: &str, parts: Vec<NewPart>) -> Command {
    Command::AskRaise(AskRaise {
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
        parts,
        together: false,
        brief: pill_proto::ask::Brief { context: "Client A's contract review needs the clause numbered before it is sent back.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

fn text_part() -> NewPart {
    NewPart {
        id: None,
        spec: PartSpec::Text { question: "What should it say?".into(), multiline: false, initial: String::new(), placeholder: String::new() },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    }
}

/// An open ask `by` raises, on no item.
fn ask_of(w: &mut World, by: &ThreadId, title: &str) -> AskId {
    made(&w.ok(World::agent(by), raising(title, vec![text_part()])))
}

/// An ask `by` raises to the member, that he answers in `words`: one he
/// accepted. Addressed to him, so it is his to answer, not a Hive's.
fn accepted(w: &mut World, by: &ThreadId, title: &str, words: &str) -> AskId {
    let Command::AskRaise(mut raise) = raising(title, vec![text_part()]) else { unreachable!() };
    raise.to = Some(w.owner.clone());
    let ask: AskId = made(&w.ok(World::agent(by), Command::AskRaise(raise)));
    let part = w.ask(&ask).parts[0].id.clone();
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part, value: AnswerValue::Text { text: words.into() }, through: "the app".into(), note: String::new(), expect_rev: None }),
    );
    ask
}

/// A draft to Dana Reyes, as a part of a `To send` ask.
fn draft(text: &str) -> NewPart {
    let mut part: NewPart = serde_json::from_value(PartKind::Draft.example()).expect("an example is a part");
    part.spec = PartSpec::Draft { recipient: "Dana Reyes".into(), text: text.into(), quoted: String::new(), then: None, messages: Vec::new() };
    part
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

fn rule_add(scope: Scope, text: &str, origin: Option<Origin>) -> RuleAdd {
    RuleAdd { id: None, scope, role: None, text: text.into(), origin, kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }
}

fn rule_edit(rule: &RuleId, text: &str, origin: Origin) -> Command {
    Command::RuleEdit(RuleEdit { rule: rule.clone(), text: Some(text.into()), origin: Some(origin), standing: None, private: None })
}

/// A rule the member says himself, in `scope`.
fn members_rule(w: &mut World, scope: Scope, text: &str) -> RuleId {
    made(&w.ok(w.member(), Command::RuleAdd(rule_add(scope, text, None))))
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

/// The world every story here starts from: Client A and Client B share one
/// sealed compartment and Rival sits in another; Spring launch and Autumn
/// are open; the owner's assistant is on his iMessage line. Each thread
/// below has the member's own words in its message 1.
struct Walls {
    w: World,
    owner: MemberId,
    client_a: ProjectId,
    rival: ProjectId,
    launch: ProjectId,
    autumn: ProjectId,
    assistant: ThreadId,
    home: ThreadId,
    worker: ThreadId,
    sealed: ThreadId,
    rival_thread: ThreadId,
    harvest: ThreadId,
    straddler: ThreadId,
}

/// What the member said in each thread's message 1.
const SAID_TO_ASSISTANT: &str = "Book the dentist for Tuesday at nine.";
const SAID_AT_HOME: &str = "Keep the weekly summary short.";
const SAID_TO_WORKER: &str = "Print on matte paper.";
const SAID_IN_VAULT: &str = "Clause 9 stays confidential until signing.";
const SAID_TO_RIVAL: &str = "Bid no lower than the floor.";
const SAID_TO_STRADDLER: &str = "Pick the apples by Friday.";

fn walls() -> (Walls, Sent) {
    let sent = Sent::default();
    let mut w = World::with(SqliteStore::in_memory().unwrap().with_transcripts(Box::new(sent.clone())));
    imessage(&mut w);
    let owner = w.owner.clone();
    let assistant = owners_assistant(&w);
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    seal(&mut w, &[&client_a, &client_b], "Clients");
    let rival = w.project("Rival");
    seal(&mut w, &[&rival], "Rival");
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn");
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print run");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let rival_thread = w.thread(Some(&rival), "Rival notes");
    w.hive(&autumn);
    let harvest = w.thread(Some(&autumn), "Harvest");
    let straddler = straddler_of(&mut w, &sealed, &autumn);
    for (thread, words) in [
        (&assistant, SAID_TO_ASSISTANT),
        (&home, SAID_AT_HOME),
        (&worker, SAID_TO_WORKER),
        (&sealed, SAID_IN_VAULT),
        (&rival_thread, SAID_TO_RIVAL),
        (&straddler, SAID_TO_STRADDLER),
    ] {
        sent.say(thread, 1, &owner, words);
    }
    (Walls { w, owner, client_a, rival, launch, autumn, assistant, home, worker, sealed, rival_thread, harvest, straddler }, sent)
}

/// A `To send` ask a Home thread raised that a draft of a thread now the
/// owner's assistant's is merged into: its asking thread is seen from
/// work, the merged draft's thread is held. Drafts are never merged
/// across the assistant's hold as they are raised (PR-B's m3 lead,
/// closed), so the two merge as work's, on one item of Spring launch: a
/// Home thread's and a discussion in the project started under the
/// assistant. The member then moves the discussion out of the project,
/// and it is his assistant's (`assistant::Owners::whose`), held from work.
/// The hub raises both drafts for their threads, as a harness's own
/// request to send outside.
fn merged_with_his_draft(w: &mut World, home: &ThreadId, assistant: &ThreadId, launch: &ProjectId) -> AskId {
    let outcome = w.outcome(launch, "Announcements");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Tell Dana the dates"));
    let his = helper_of(w, assistant, Some(launch), "Dentist and launch");
    let for_thread = |thread: &ThreadId, title: &str, text: &str| {
        let Command::AskRaise(mut raise) = raising(title, vec![draft(text)]) else { unreachable!() };
        raise.thread = Some(thread.clone());
        raise.item = Some(item.clone());
        Command::AskRaise(raise)
    };
    let first: AskId = made(&w.hub(for_thread(home, "Tell Dana the date", "The launch is on the 4th.")).unwrap());
    w.pass(MINUTE);
    let joined: AskId = made(&w.hub(for_thread(&his, "Tell Dana the dentist moved", "The dentist moved to Tuesday.")).unwrap());
    assert_eq!(joined, first, "two drafts of work's merged into Home's ask");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: his.clone(), project: None }));
    let merged = w.ask(&first);
    assert_eq!(merged.state, AskState::Open, "still open");
    assert_eq!(merged.thread.as_ref(), Some(home), "Home raised it");
    assert!(merged.merged.iter().any(|m| m.thread.as_ref() == Some(&his)), "a draft of the moved thread is in it: {:?}", merged.merged);
    let row = w.store.find::<Thread>(his.as_str()).unwrap().unwrap();
    assert_eq!(row.project, None, "moved out of the project, under his assistant");
    first
}

/// One caller of `rule.add`: who, its thread, the scope its rule is in,
/// and the origins it gives (each valid for it, so only what the rule
/// names is refused): the member's message in its own thread, an ask he
/// accepted that it sees, and none with no text at all.
struct Adder {
    who: &'static str,
    by: ThreadId,
    scope: Scope,
    origins: Vec<(&'static str, Option<Origin>, &'static str)>,
}

fn adder(who: &'static str, by: &ThreadId, project: Option<&ProjectId>, owner: &MemberId, said: &'static str, sees: Option<&AskId>) -> Adder {
    let mut origins = vec![("quoting its member's message", Some(in_message(owner, by, said)), said), ("with no origin and no text", None, "")];
    if let Some(ask) = sees {
        origins.push(("quoting an ask he accepted", Some(in_ask(owner, ask, said)), said));
    }
    Adder { who, by: by.clone(), scope: scope_of(project), origins }
}

/// `rule.add` answering a kept ask (`#7465` L4): from an open worker, Home
/// (writing for the workspace, and for an open project, which asks the
/// member), a thread of another sealed compartment, a sealed thread (the
/// wall both ways) and a straddler (its own project's ask too), a sealed
/// project's ask, the owner's assistant's, a `To send` ask his draft was
/// merged into, an open project's and another vault's read word for word as
/// a ghost ask, whether the rule quotes a member's message, an ask he
/// accepted, or nothing with no text, so the guard comes first. Each ask
/// stays open, and no thread is told.
#[test]
fn a_rule_never_answers_a_kept_ask() {
    let (Walls { mut w, owner, client_a, rival, launch, autumn, assistant, home, worker, sealed, rival_thread, harvest, straddler }, _sent) = walls();
    let sealed_ask = ask_of(&mut w, &sealed, "Which clause?");
    let held_ask = ask_of(&mut w, &assistant, "Which dentist?");
    let open_ask = ask_of(&mut w, &worker, "Which printer?");
    let rival_ask = ask_of(&mut w, &rival_thread, "Which bid?");
    let autumn_ask = ask_of(&mut w, &harvest, "Which orchard?");
    let merged = merged_with_his_draft(&mut w, &home, &assistant, &launch);
    let open_accepted = accepted(&mut w, &worker, "What paper?", SAID_TO_WORKER);
    let vault_accepted = accepted(&mut w, &sealed, "Which clause stays?", SAID_IN_VAULT);
    let rival_accepted = accepted(&mut w, &rival_thread, "What floor?", SAID_TO_RIVAL);
    let home_accepted = accepted(&mut w, &home, "How short?", SAID_AT_HOME);

    let open_kept = [("a sealed ask", &sealed_ask), ("his assistant's ask", &held_ask), ("an ask his draft was merged into", &merged), ("another vault's ask", &rival_ask)];
    let cases: Vec<(Adder, Vec<(&str, &AskId)>)> = vec![
        (adder("worker", &worker, Some(&launch), &owner, SAID_TO_WORKER, Some(&open_accepted)), open_kept.to_vec()),
        (adder("home, for the workspace", &home, None, &owner, SAID_AT_HOME, Some(&home_accepted)), open_kept.to_vec()),
        (adder("home, for an open project", &home, Some(&launch), &owner, SAID_AT_HOME, Some(&home_accepted)), open_kept.to_vec()),
        (
            adder("another vault", &rival_thread, Some(&rival), &owner, SAID_TO_RIVAL, Some(&rival_accepted)),
            vec![("a sealed ask", &sealed_ask), ("his assistant's ask", &held_ask), ("an open ask", &open_ask), ("an ask his draft was merged into", &merged)],
        ),
        (
            adder("sealed thread", &sealed, Some(&client_a), &owner, SAID_IN_VAULT, Some(&vault_accepted)),
            vec![("an open ask", &open_ask), ("his assistant's ask", &held_ask), ("an ask his draft was merged into", &merged), ("another vault's ask", &rival_ask)],
        ),
        (
            adder("straddler", &straddler, Some(&autumn), &owner, SAID_TO_STRADDLER, None),
            vec![("its own project's ask", &autumn_ask), ("a sealed ask", &sealed_ask), ("an open ask", &open_ask)],
        ),
    ];
    let asks_before = w.store.all::<Ask>().unwrap().len();
    for (Adder { who, by, scope, origins }, kept) in &cases {
        for (whose, ask) in kept {
            for (how, origin, text) in origins {
                let answering = |answered: &AskId| {
                    let mut add = rule_add(scope.clone(), text, origin.clone());
                    add.answers = vec![answered.clone()];
                    Command::RuleAdd(add)
                };
                let what = format!("{who} answers {whose}, {how}");
                refused_alike(&mut w, by, answering(ask), answering(&ghost(GHOST_ASK)), ask.as_str(), GHOST_ASK, RowKind::Ask, &what);
            }
            assert_eq!(w.ask(ask).state, AskState::Open, "{who}: {whose} stays open");
        }
    }
    assert!(w.store.all::<Rule>().unwrap().is_empty(), "no rule was added");
    assert_eq!(w.store.all::<Ask>().unwrap().len(), asks_before, "nothing was asked of the member");

    // An ask it sees ahead of a kept one in the same list: the whole rule
    // is refused as for a ghost in that place, and the seen ask stays open.
    let sibling = w.thread(Some(&launch), "Proofs");
    let sibling_ask = ask_of(&mut w, &sibling, "Which proofs?");
    let home_ask = ask_of(&mut w, &home, "Which week?");
    let ink_ask = ask_of(&mut w, &worker, "Which ink?");
    for (who, by, scope, said, seen, kept) in [
        ("worker", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &sibling_ask, &sealed_ask),
        ("home", &home, Scope::Workspace, SAID_AT_HOME, &sibling_ask, &held_ask),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, &sealed_ask, &open_ask),
    ] {
        let answering = |second: &AskId| {
            let mut add = rule_add(scope.clone(), said, Some(in_message(&owner, by, said)));
            add.answers = vec![seen.clone(), second.clone()];
            Command::RuleAdd(add)
        };
        refused_alike(&mut w, by, answering(kept), answering(&ghost(GHOST_ASK)), kept.as_str(), GHOST_ASK, RowKind::Ask, &format!("{who} answers a seen ask, then a kept one"));
        assert_eq!(w.ask(seen).state, AskState::Open, "{who}: the ask it sees stays open");
    }
    assert!(w.store.all::<Rule>().unwrap().is_empty(), "no rule was added");

    // Each still answers an ask it sees and may withdraw: the worker its
    // own, quoting the member's message; its project's Hive a sibling
    // thread's, quoting an ask he accepted there; his assistant a worker's
    // ask (the owner's), quoting its own message; Home its own, quoting an
    // ask he accepted; his assistant its own; the sealed thread its own
    // project's; the member any.
    let launch_hive = w.hive(&launch);
    for (who, by, scope, origin, ask) in [
        ("worker, its own", &worker, scope_of(Some(&launch)), in_message(&owner, &worker, SAID_TO_WORKER), &open_ask),
        ("its Hive, a sibling's", &launch_hive, scope_of(Some(&launch)), in_ask(&owner, &open_accepted, SAID_TO_WORKER), &sibling_ask),
        ("his assistant, a worker's", &assistant, Scope::Workspace, in_message(&owner, &assistant, SAID_TO_ASSISTANT), &ink_ask),
        ("home, its own", &home, Scope::Workspace, in_ask(&owner, &home_accepted, SAID_AT_HOME), &home_ask),
        ("his assistant", &assistant, Scope::Workspace, in_message(&owner, &assistant, SAID_TO_ASSISTANT), &held_ask),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), in_message(&owner, &sealed, SAID_IN_VAULT), &sealed_ask),
    ] {
        let said = origin.words.clone();
        let mut add = rule_add(scope, &said, Some(origin));
        add.answers = vec![ask.clone()];
        let rule: RuleId = made(&w.ok(World::agent(by), Command::RuleAdd(add)));
        let settled = w.ask(ask);
        assert_eq!(settled.state, AskState::Withdrawn, "{who}: its ask is answered by the rule");
        assert_eq!(settled.withdrawn.and_then(|w| w.rule), Some(rule), "{who}: with the rule as its answer");
    }
    let mut add = rule_add(scope_of(Some(&rival)), "Bids stay above the floor.", None);
    add.answers = vec![rival_ask.clone()];
    w.ok(w.member(), Command::RuleAdd(add));
    assert_eq!(w.ask(&rival_ask).state, AskState::Withdrawn, "the member answers any ask");
}

/// Where a rule's words were said (`origin.said_in`) is never matched
/// across a wall: from an open worker, Home, a thread of another sealed
/// compartment and a sealed thread, a message in a sealed thread, in his
/// assistant's thread or in an open thread (from the sealed one), and an
/// ask he accepted there, read word for word as a ghost thread or ask,
/// with the very words he said and with words he never said, on `rule.add`
/// and on `rule.edit` of a rule the caller sees. Nothing is added or
/// changed.
#[test]
fn a_rules_words_are_never_matched_across_a_wall() {
    let (Walls { mut w, owner, client_a, rival, launch, assistant, home, worker, sealed, rival_thread, .. }, _sent) = walls();
    let vault_accepted = accepted(&mut w, &sealed, "Which clause stays?", SAID_IN_VAULT);
    let held_accepted = accepted(&mut w, &assistant, "When is the dentist?", SAID_TO_ASSISTANT);
    let open_accepted = accepted(&mut w, &worker, "What paper?", SAID_TO_WORKER);
    let home_accepted = accepted(&mut w, &home, "How short?", SAID_AT_HOME);
    let launch_rule = members_rule(&mut w, scope_of(Some(&launch)), "Proofs go to the printer by noon.");
    let workspace_rule = members_rule(&mut w, Scope::Workspace, "Summaries are short.");
    let rival_rule = members_rule(&mut w, scope_of(Some(&rival)), "Bids are sealed.");
    let vault_rule = members_rule(&mut w, scope_of(Some(&client_a)), "Clauses are numbered.");

    // Who probes, in which scope, with which rule of its own to change;
    // the threads and asks kept from it, with the words said there.
    type Kept<'a> = Vec<(&'a str, &'a ThreadId, &'a AskId, &'a str)>;
    let open_kept: Kept = vec![("a sealed thread", &sealed, &vault_accepted, SAID_IN_VAULT), ("his assistant", &assistant, &held_accepted, SAID_TO_ASSISTANT)];
    let cases: Vec<(&str, &ThreadId, Scope, &RuleId, Kept)> = vec![
        ("worker", &worker, scope_of(Some(&launch)), &launch_rule, open_kept.clone()),
        ("home", &home, Scope::Workspace, &workspace_rule, open_kept.clone()),
        ("another vault", &rival_thread, scope_of(Some(&rival)), &rival_rule, open_kept),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), &vault_rule, vec![("an open thread", &worker, &open_accepted, SAID_TO_WORKER), ("his assistant", &assistant, &held_accepted, SAID_TO_ASSISTANT)]),
    ];
    let rules_before = serde_json::to_string(&w.store.all::<Rule>().unwrap()).unwrap();
    for (who, by, scope, own_rule, kept) in &cases {
        for (whose, thread, ask, said) in kept {
            for words in [*said, UNSAID] {
                let matched = if words == UNSAID { "words never said" } else { "the words said there" };
                let ghost_thread: ThreadId = ghost(GHOST_THREAD);
                let ghost_ask: AskId = ghost(GHOST_ASK);
                let add = |origin: Origin| Command::RuleAdd(rule_add(scope.clone(), words, Some(origin)));
                let edit = |origin: Origin| rule_edit(own_rule, words, origin);
                for (verb, send) in [("adds", &add as &dyn Fn(Origin) -> Command), ("edits", &edit)] {
                    refused_alike(
                        &mut w,
                        by,
                        send(in_message(&owner, thread, words)),
                        send(in_message(&owner, &ghost_thread, words)),
                        thread.as_str(),
                        GHOST_THREAD,
                        RowKind::Thread,
                        &format!("{who} {verb} a rule quoting {whose}'s message, {matched}"),
                    );
                    refused_alike(
                        &mut w,
                        by,
                        send(in_ask(&owner, ask, words)),
                        send(in_ask(&owner, &ghost_ask, words)),
                        ask.as_str(),
                        GHOST_ASK,
                        RowKind::Ask,
                        &format!("{who} {verb} a rule quoting {whose}'s accepted ask, {matched}"),
                    );
                }
            }
        }
    }
    assert_eq!(serde_json::to_string(&w.store.all::<Rule>().unwrap()).unwrap(), rules_before, "no rule was added or changed");

    // Words it sees are still matched: the worker's own message and an
    // open ask he accepted; his assistant's and the sealed thread's own.
    for (who, by, scope, own_rule, ask, said) in [
        ("worker", &worker, scope_of(Some(&launch)), &launch_rule, &open_accepted, SAID_TO_WORKER),
        ("home", &home, Scope::Workspace, &workspace_rule, &home_accepted, SAID_AT_HOME),
        ("his assistant", &assistant, Scope::Workspace, &workspace_rule, &held_accepted, SAID_TO_ASSISTANT),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), &vault_rule, &vault_accepted, SAID_IN_VAULT),
    ] {
        for origin in [in_message(&owner, by, said), in_ask(&owner, ask, said)] {
            w.ok(World::agent(by), Command::RuleAdd(rule_add(scope.clone(), said, Some(origin.clone()))));
            w.ok(World::agent(by), rule_edit(own_rule, said, origin));
            assert_eq!(w.store.find::<Rule>(own_rule.as_str()).unwrap().unwrap().text, said, "{who}: its rule says the member's words");
        }
    }
}

/// The role a new rule is for: a sealed project's role reads as a ghost
/// role from an open worker and Home, and an open project's and a
/// workspace role (`#7648` L4: the workspace's, seen from open work only)
/// from a sealed thread. A workspace role is every open scope's, and a
/// thread's own project's role its own. Nothing is added.
#[test]
fn a_rule_is_never_for_a_kept_role() {
    let (Walls { mut w, owner, client_a, launch, home, worker, sealed, .. }, _sent) = walls();
    let sealed_role = w.project_role(&client_a, ProjectRole::Workhorse);
    let launch_role = w.project_role(&launch, ProjectRole::Workhorse);
    let everywhere = w.role("Reviewer", |_| {});
    let for_role = |scope: &Scope, by: &ThreadId, said: &str, role: &RoleId| {
        let mut add = rule_add(scope.clone(), said, Some(in_message(&owner, by, said)));
        add.role = Some(role.clone());
        Command::RuleAdd(add)
    };
    let ghost_role: RoleId = ghost(GHOST_ROLE);
    for (who, by, scope, said, kept) in [
        ("worker", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &sealed_role),
        ("home, for the workspace", &home, Scope::Workspace, SAID_AT_HOME, &sealed_role),
        ("home, for an open project", &home, scope_of(Some(&launch)), SAID_AT_HOME, &sealed_role),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, &launch_role),
        ("sealed thread, a workspace role", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, &everywhere),
    ] {
        refused_alike(&mut w, by, for_role(&scope, by, said, kept), for_role(&scope, by, said, &ghost_role), kept.as_str(), GHOST_ROLE, RowKind::Role, &format!("{who}: a rule for a kept role"));
        let refused = w.refused(World::agent(by), for_role(&scope, by, said, kept));
        let name = w.store.find::<Role>(kept.as_str()).unwrap().unwrap().name;
        assert!(!format!("{refused} {refused:?}").contains(&name), "{who}: the role's name is never said back: {refused}");
    }
    assert!(w.store.all::<Rule>().unwrap().is_empty(), "no rule was added");

    for (who, by, scope, said, role) in [
        ("home, a workspace role", &home, Scope::Workspace, SAID_AT_HOME, &everywhere),
        ("worker, a workspace role", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &everywhere),
        ("worker, its own project's role", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &launch_role),
        ("sealed thread, its own project's role", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, &sealed_role),
    ] {
        let rule: RuleId = made(&w.ok(World::agent(by), for_role(&scope, by, said, role)));
        assert_eq!(w.store.find::<Rule>(rule.as_str()).unwrap().unwrap().role.as_ref(), Some(role), "{who}");
    }
}

/// The rules a new one replaces: a sealed project's rule, active or
/// removed, reads as a ghost rule from an open worker and Home; an open
/// project's rule and a workspace rule from a sealed thread. Nothing is
/// added or removed. A thread still replaces its own project's rule, and
/// Home a workspace rule.
#[test]
fn a_rule_never_replaces_a_kept_rule() {
    let (Walls { mut w, owner, client_a, launch, home, worker, sealed, .. }, _sent) = walls();
    let vault_rule = members_rule(&mut w, scope_of(Some(&client_a)), "Clauses are numbered.");
    let vault_removed = members_rule(&mut w, scope_of(Some(&client_a)), "Clauses are lettered.");
    w.ok(w.member(), Command::RuleRemove(OnRule { rule: vault_removed.clone() }));
    let launch_rule = members_rule(&mut w, scope_of(Some(&launch)), "Proofs go to the printer by noon.");
    let workspace_rule = members_rule(&mut w, Scope::Workspace, "Summaries are short.");
    let replacing = |scope: &Scope, by: &ThreadId, said: &str, older: &RuleId| {
        let mut add = rule_add(scope.clone(), said, Some(in_message(&owner, by, said)));
        add.replaces = vec![older.clone()];
        Command::RuleAdd(add)
    };
    let ghost_rule: RuleId = ghost(GHOST_RULE);
    for (who, by, scope, said, kept) in [
        ("worker", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, vec![("an active sealed rule", &vault_rule), ("a removed sealed rule", &vault_removed)]),
        ("home, for the workspace", &home, Scope::Workspace, SAID_AT_HOME, vec![("an active sealed rule", &vault_rule), ("a removed sealed rule", &vault_removed)]),
        ("home, for an open project", &home, scope_of(Some(&launch)), SAID_AT_HOME, vec![("an active sealed rule", &vault_rule), ("a removed sealed rule", &vault_removed)]),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, vec![("an open project's rule", &launch_rule), ("a workspace rule", &workspace_rule)]),
    ] {
        for (whose, older) in kept {
            refused_alike(&mut w, by, replacing(&scope, by, said, older), replacing(&scope, by, said, &ghost_rule), older.as_str(), GHOST_RULE, RowKind::Rule, &format!("{who} replaces {whose}"));
        }
    }
    assert_eq!(w.store.all::<Rule>().unwrap().len(), 4, "no rule was added");

    // A rule it sees ahead of a kept one in the same list: the whole rule
    // is refused as for a ghost in that place, and the seen rule stays.
    for (who, by, scope, said, seen, kept) in [
        ("worker", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &launch_rule, &vault_rule),
        ("sealed thread", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, &vault_rule, &workspace_rule),
    ] {
        let replacing_both = |second: &RuleId| {
            let mut add = rule_add(scope.clone(), said, Some(in_message(&owner, by, said)));
            add.replaces = vec![seen.clone(), second.clone()];
            Command::RuleAdd(add)
        };
        refused_alike(&mut w, by, replacing_both(kept), replacing_both(&ghost_rule), kept.as_str(), GHOST_RULE, RowKind::Rule, &format!("{who} replaces a seen rule, then a kept one"));
        assert_eq!(w.store.find::<Rule>(seen.as_str()).unwrap().unwrap().state, RuleState::Active, "{who}: the rule it sees stays");
    }
    assert_eq!(w.store.all::<Rule>().unwrap().len(), 4, "no rule was added");

    for (who, by, scope, said, older) in [
        ("worker, its own project's rule", &worker, scope_of(Some(&launch)), SAID_TO_WORKER, &launch_rule),
        ("sealed thread, its own project's rule", &sealed, scope_of(Some(&client_a)), SAID_IN_VAULT, &vault_rule),
        ("home, a workspace rule", &home, Scope::Workspace, SAID_AT_HOME, &workspace_rule),
    ] {
        let rule: RuleId = made(&w.ok(World::agent(by), replacing(&scope, by, said, older)));
        let old = w.store.find::<Rule>(older.as_str()).unwrap().unwrap();
        assert_eq!((old.state, old.replaced_by), (RuleState::Removed, Some(rule)), "{who}: replaced");
    }
}

/// A standing approval of the workspace's, said by the member.
fn standing_rule(w: &mut World, text: &str) -> RuleId {
    let mut add = rule_add(Scope::Workspace, text, None);
    add.kind = RuleKind::Standing {
        standing: Standing { gate: "deploy".into(), limits: Limits::default(), per_thing: false, never: Vec::new(), notice_after_use: false },
    };
    made(&w.ok(w.member(), Command::RuleAdd(add)))
}

fn rule_remove(rule: &RuleId) -> Command {
    Command::RuleRemove(OnRule { rule: rule.clone() })
}

/// Who probes (its thread, and the member's words in it) and the rules
/// kept from it.
type Probes<'a> = Vec<(&'a str, &'a ThreadId, &'a str, Vec<(&'a str, &'a RuleId)>)>;

/// The rule `rule.edit` and `rule.remove` name is seen as `replaces` sees
/// it (`#7638` Review 1 P2-1): from a sealed thread, a workspace rule
/// (active, quoted or not; removed; a standing approval) and an open
/// project's rule, and from a straddler its own project's rule, read word
/// for word as a ghost rule. None is changed, and no change is asked of
/// the member. Home still changes a workspace rule, the worker and the
/// sealed thread their own project's, and a visible rule's removal is
/// still asked of the member.
#[test]
fn a_kept_rule_is_never_edited_or_removed() {
    let (Walls { mut w, owner, client_a, launch, autumn, home, worker, sealed, straddler, .. }, _sent) = walls();
    let workspace_rule = members_rule(&mut w, Scope::Workspace, "Summaries are short.");
    let workspace_removed = members_rule(&mut w, Scope::Workspace, "Summaries are long.");
    w.ok(w.member(), rule_remove(&workspace_removed));
    let workspace_standing = standing_rule(&mut w, "Deploys may go out on Fridays.");
    let launch_rule = members_rule(&mut w, scope_of(Some(&launch)), "Proofs go to the printer by noon.");
    let vault_rule = members_rule(&mut w, scope_of(Some(&client_a)), "Clauses are numbered.");
    let autumn_rule = members_rule(&mut w, scope_of(Some(&autumn)), "Apples are picked by hand.");
    let ghost_rule: RuleId = ghost(GHOST_RULE);
    let edit_none = |rule: &RuleId| Command::RuleEdit(RuleEdit { rule: rule.clone(), text: Some("Anything goes.".into()), origin: None, standing: None, private: None });
    let rules_before = serde_json::to_string(&w.store.all::<Rule>().unwrap()).unwrap();

    let cases: Probes = vec![
        (
            "sealed thread",
            &sealed,
            SAID_IN_VAULT,
            vec![
                ("an active workspace rule", &workspace_rule),
                ("a removed workspace rule", &workspace_removed),
                ("a standing workspace rule", &workspace_standing),
                ("an open project's rule", &launch_rule),
            ],
        ),
        ("straddler", &straddler, SAID_TO_STRADDLER, vec![("its own project's rule", &autumn_rule), ("an active workspace rule", &workspace_rule)]),
    ];
    for (who, by, said, kept) in &cases {
        for (whose, rule) in kept {
            let quoting = |rule: &RuleId| rule_edit(rule, said, in_message(&owner, by, said));
            for (how, kept_cmd, gone_cmd) in [
                ("edits, quoting the member", quoting(rule), quoting(&ghost_rule)),
                ("edits, with no origin", edit_none(rule), edit_none(&ghost_rule)),
                ("removes", rule_remove(rule), rule_remove(&ghost_rule)),
            ] {
                refused_alike(&mut w, by, kept_cmd, gone_cmd, rule.as_str(), GHOST_RULE, RowKind::Rule, &format!("{who} {how} {whose}"));
            }
        }
    }
    assert_eq!(serde_json::to_string(&w.store.all::<Rule>().unwrap()).unwrap(), rules_before, "no rule was changed or removed");

    // What each sees it still changes: Home a workspace rule, the worker
    // and the sealed thread their own project's.
    for (who, by, said, rule) in [
        ("home", &home, SAID_AT_HOME, &workspace_rule),
        ("worker", &worker, SAID_TO_WORKER, &launch_rule),
        ("sealed thread", &sealed, SAID_IN_VAULT, &vault_rule),
    ] {
        w.ok(World::agent(by), rule_edit(rule, said, in_message(&owner, by, said)));
        assert_eq!(w.store.find::<Rule>(rule.as_str()).unwrap().unwrap().text, said, "{who}: its rule says the member's words");
    }
    // Removing a rule is the member's: a visible one is asked of him.
    for (who, by, rule) in [("home", &home, &workspace_rule), ("worker", &worker, &launch_rule), ("sealed thread", &sealed, &vault_rule)] {
        let asked = w.ok(World::agent(by), rule_remove(rule));
        assert!(matches!(asked.output, Output::Raised { .. }), "{who}: removing a rule it sees is asked of the member: {:?}", asked.output);
        assert_eq!(w.store.find::<Rule>(rule.as_str()).unwrap().unwrap().state, RuleState::Active, "{who}: not removed before his yes");
    }
}
