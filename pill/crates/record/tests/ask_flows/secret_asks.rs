//! B28: a native `secret` ask part. An agent asks the member for a named
//! secret; the member pastes it in Needs you and the hub keeps it in its key
//! store (`way_in`), so the record only ever sees `given` naming the key it
//! was kept under (`kept`), filled by the hub. Here, the record's half: what
//! a `secret` part must say when it is raised, that only the member's
//! answer naming the kept key takes it (never a bare `given`, a value, a
//! note, Hive, `thread.respond` or anyone else), that a project worker's ask
//! goes to the member and not to Hive, and that the asker is told the name
//! alone.
//!
//! Run with `cargo test -p pill-record --test ask_flows secret_asks::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore as _, TOLD};

const CONTEXT: &str = "The release job needs to open pull requests on the website repository, and no GitHub token is kept for it yet.";
const VALUE: &str = "ghp_b28-never-in-the-record-0123456789";

fn secret_part(name: &str) -> NewPart {
    serde_json::from_value(serde_json::json!({
        "id": "token",
        "kind": "secret",
        "name": name,
        "what": "A GitHub token that can open pull requests on the website repository",
        "service": "GitHub",
        "setup_url": "https://github.com/settings/tokens",
        "env": "GITHUB_TOKEN"
    }))
    .expect("a secret part")
}

fn raise(thread: &ThreadId, parts: Vec<NewPart>) -> AskRaise {
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title: "A GitHub token for the release job".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief: Brief { context: CONTEXT.into(), ..Brief::default() },
        blocks: Vec::new(),
    }
}

fn answer(ask: &AskId, value: AnswerValue, note: &str) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: "token".into(), value, through: "web".into(), note: note.into(), expect_rev: None })
}

fn told(w: &World, thread: &ThreadId) -> Option<String> {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .unwrap()
        .queued
        .iter()
        .rev()
        .find(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub))
        .map(|m| m.text.clone())
}

/// Every ask and every event the record holds, as text.
fn record_text(w: &World) -> String {
    let asks = w.store.all::<Ask>().unwrap();
    let events = w.store.events_since(Revision::ZERO).unwrap();
    format!("{}{}", serde_json::to_string(&asks).unwrap(), serde_json::to_string(&events).unwrap())
}

#[test]
fn a_secret_part_says_its_name_and_what_it_is_for_and_never_a_hub_owned_name() {
    let mut w = World::new();
    let asker = w.thread(None, "Release job");
    let agent = World::agent(&asker);
    let refused = |w: &mut World, part: serde_json::Value| -> String {
        let part: NewPart = serde_json::from_value(part).unwrap();
        // What is missing is in the refusal's parts, said whole by `Debug`.
        format!("{:?}", w.refused(agent.clone(), Command::AskRaise(raise(&asker, vec![part]))))
    };
    let base = serde_json::json!({ "kind": "secret", "name": "github-token", "what": "A GitHub token" });
    for (field, bad, says) in [
        ("name", serde_json::json!(""), "the `name` it is kept under"),
        ("name", serde_json::json!("github token"), "the `name` it is kept under"),
        ("name", serde_json::json!("x".repeat(ask::SECRET_NAME_MOST + 1)), "the `name` it is kept under"),
        ("name", serde_json::json!("signin:claude"), "the hub's own"),
        ("name", serde_json::json!("Pill-Router:key"), "the hub's own"),
        ("name", serde_json::json!("api:openrouter"), "the hub's own"),
        ("name", serde_json::json!("account:Claude"), "the hub's own"),
        ("name", serde_json::json!("dictation:openai"), "the hub's own"),
        ("name", serde_json::json!("sandbox_thread:thr_1"), "the hub's own"),
        ("what", serde_json::json!("  "), "`what` the secret is"),
        ("setup_url", serde_json::json!("http://github.com/settings/tokens"), "`https://` address"),
        ("setup_url", serde_json::json!("javascript:alert(1)"), "`https://` address"),
        ("setup_url", serde_json::json!("https://"), "`https://` address"),
        ("setup_url", serde_json::json!("https://github.com/a b"), "`https://` address"),
        ("env", serde_json::json!("1TOKEN"), "variable's name"),
        ("env", serde_json::json!("GITHUB-TOKEN"), "variable's name"),
    ] {
        let mut part = base.clone();
        part[field] = bad.clone();
        let said = refused(&mut w, part);
        assert!(said.contains(says), "{field}={bad}: {said}");
    }
    // Nothing is recommended for a secret.
    let mut part = base.clone();
    part["recommended"] = serde_json::json!("yes");
    assert!(refused(&mut w, part).contains("no `recommended`"));
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing was raised");

    // Well said: raised as written, with its optional fields kept.
    let ask: AskId = made(&w.ok(agent.clone(), Command::AskRaise(raise(&asker, vec![secret_part("github-token")]))));
    let row = w.ask(&ask);
    assert_eq!(row.parts[0].spec.kind(), PartKind::Secret);
    let PartSpec::Secret { name, service, setup_url, env, .. } = &row.parts[0].spec else { unreachable!() };
    assert_eq!((name.as_str(), service.as_str(), setup_url.as_str(), env.as_str()), ("github-token", "GitHub", "https://github.com/settings/tokens", "GITHUB_TOKEN"));
}

#[test]
fn the_members_answer_names_the_kept_key_and_the_asker_is_told_the_name_alone() {
    let mut w = World::new();
    let asker = w.thread(None, "Release job");
    let ask: AskId = made(&w.ok(World::agent(&asker), Command::AskRaise(raise(&asker, vec![secret_part("github-token")]))));

    // A bare `given` is refused: only the hub, keeping the value, names it.
    let bare = w.refused(w.member(), answer(&ask, AnswerValue::GIVEN, ""));
    assert!(bare.to_string().contains("pasting its value in Inbox"), "{bare}");
    // A value that reached the record (it never should: the hub takes it
    // out first) is refused, and kept nowhere.
    let carried: AnswerValue = serde_json::from_value(serde_json::json!({ "kind": "given", "secret": VALUE })).unwrap();
    assert!(carried.carries_secret());
    let refused = w.refused(w.member(), answer(&ask, carried, ""));
    assert!(!refused.to_string().contains(VALUE), "the refusal never says the value: {refused}");
    // Words beside it would be kept where the value is not.
    let noted = w.refused(w.member(), answer(&ask, AnswerValue::kept_as("github-token"), "use it for the release only"));
    assert!(noted.to_string().contains("takes no note"), "{noted}");
    assert!(w.ask(&ask).parts[0].answer.is_none());

    // The member's answer, as the hub sends it once the value is kept.
    w.ok(w.member(), answer(&ask, AnswerValue::kept_as("github-token"), ""));
    let row = w.ask(&ask);
    assert_eq!(row.state, AskState::Answered);
    let given = row.parts[0].answer.as_ref().unwrap();
    assert_eq!(given.value.kept(), Some("github-token"));
    assert_eq!(serde_json::to_value(&given.value).unwrap(), serde_json::json!({ "kind": "given", "kept": "github-token" }));

    let message = told(&w, &asker).expect("the asker is told");
    // `env` other than the name: said as what was asked for, never as bound.
    assert!(message.contains("kept in the hub's secrets as `github-token`: give it to a job with `secrets: {\"GITHUB_TOKEN\": \"github-token\"}`, to a routine with `env_secrets: {\"GITHUB_TOKEN\": \"github-token\"}`; `secrets_list` lists it"), "{message}");
    assert!(message.contains("its value is never told") && !message.contains("for `GITHUB_TOKEN`"), "{message}");
    assert!(!record_text(&w).contains(VALUE), "the value is nowhere in the record");
    // The answer marks the secrets routines reach as changed.
    let answered = w.store.events_of(&RowRef::new(RowKind::Ask, ask.as_str()), EventKind::AskPartAnswered).unwrap();
    assert_eq!(answered.last().unwrap().detail["secret"], serde_json::json!(true));

    // Named as its env: one plain line.
    let second = w.thread(None, "Another job");
    let ask: AskId = made(&w.ok(World::agent(&second), Command::AskRaise(raise(&second, vec![secret_part("GITHUB_TOKEN")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::kept_new("GITHUB_TOKEN"), ""));
    let message = told(&w, &second).expect("the asker is told");
    assert!(message.contains("kept in the hub's secrets as `GITHUB_TOKEN` (new): give it to a job with `secrets: {\"GITHUB_TOKEN\": \"GITHUB_TOKEN\"}`, to a routine with `env_keys: [\"GITHUB_TOKEN\"]`; `secrets_list` lists it; its value is never told"), "{message}");
    // How it was kept is written with the answer, for every device to say.
    assert_eq!(w.ask(&ask).parts[0].answer.as_ref().unwrap().value.how_kept(), Some(HowKept::Saved));
    assert!(!message.contains("not auto-injected"), "{message}");
    // Kept as new: written so, for `secrets.list` to read.
    assert!(w.ask(&ask).parts[0].answer.as_ref().unwrap().value.fresh());

    // Taken back: the secrets routines reach change again.
    w.ok(w.member(), Command::AskTakeBack(AskTakeBack { ask: ask.clone(), part: "token".into() }));
    let taken = w.store.events_of(&RowRef::new(RowKind::Ask, ask.as_str()), EventKind::AskTakenBack).unwrap();
    assert_eq!(taken.last().unwrap().detail["secret"], serde_json::json!(true));
}

/// Answered in words, a secret part changes no secret's reach.
#[test]
fn an_answer_in_words_marks_no_secret() {
    let mut w = World::new();
    let asker = w.thread(None, "Release job");
    let ask: AskId = made(&w.ok(World::agent(&asker), Command::AskRaise(raise(&asker, vec![secret_part("github-token")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::Text { text: "Not yet".into() }, ""));
    let answered = w.store.events_of(&RowRef::new(RowKind::Ask, ask.as_str()), EventKind::AskPartAnswered).unwrap();
    assert!(answered.last().unwrap().detail.get("secret").is_none());
}

/// P1-1: a project worker's secret ask goes straight to the member (through
/// its Hive, which is told but never answers it), as a spend does: Hive
/// could only answer it in words. The member answers it with the value the
/// hub kept, and the worker is told the name.
#[test]
fn a_project_workers_secret_ask_goes_to_the_member_and_the_worker_is_told_the_name() {
    let mut w = World::new();
    let launch = w.project("Website");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Release job");
    let ask: AskId = made(&w.ok(World::agent(&worker), Command::AskRaise(raise(&worker, vec![secret_part("GITHUB_TOKEN")]))));
    let row = w.ask(&ask);
    assert_eq!(row.for_hive, None, "the member's, not Hive's");
    assert!(row.via.is_some(), "raised to the member through Hive");

    // Hive never keeps it for the member, nor answers it at all.
    for value in [AnswerValue::kept_as("GITHUB_TOKEN"), AnswerValue::Text { text: "Use the deploy key.".into() }] {
        let refused = w.refused(World::agent(&hive), answer(&ask, value, ""));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    // Nor does the worker itself.
    let refused = w.refused(World::agent(&worker), answer(&ask, AnswerValue::kept_as("GITHUB_TOKEN"), ""));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    assert!(w.ask(&ask).parts[0].answer.is_none());

    // The member pastes it (the hub keeps it and names it here).
    w.ok(w.member(), answer(&ask, AnswerValue::kept_new("GITHUB_TOKEN"), ""));
    let row = w.ask(&ask);
    assert_eq!(row.state, AskState::Answered);
    assert_eq!(row.parts[0].answer.as_ref().unwrap().value.kept(), Some("GITHUB_TOKEN"));
    let message = told(&w, &worker).expect("the worker is told");
    assert!(message.contains("kept in the hub's secrets as `GITHUB_TOKEN`"), "{message}");
}

/// P2-1: `thread.respond` never records what only the hub fills in, nor a
/// secret: a kept name said there would skip every check the hub makes.
#[test]
fn thread_respond_never_names_a_kept_secret() {
    let mut w = World::new();
    let asker = w.thread(None, "Release job");
    let ask: AskId = made(&w.ok(World::agent(&asker), Command::AskRaise(raise(&asker, vec![secret_part("github-token")]))));
    let respond = |response: serde_json::Value| Command::ThreadRespond(ThreadRespond { kept_files: Vec::new(), thread: asker.clone(), request: ask.to_string(), response });
    for forged in [
        serde_json::json!({ "kind": "given", "kept": "api:openrouter" }),
        serde_json::json!({ "kind": "given", "kept": "foo" }),
        serde_json::json!({ "kind": "given", "kept": "foo", "fresh": true }),
        serde_json::json!({ "kind": "given", "secret": VALUE }),
        serde_json::json!({ "kind": "given", "saved": "deploy-key" }),
        serde_json::json!({ "token": { "kind": "given", "kept": "foo" } }),
    ] {
        let refused = w.refused(w.member(), respond(forged.clone()));
        assert!(refused.to_string().contains("pasting its value in Inbox"), "{forged}: {refused}");
        assert!(!refused.to_string().contains(VALUE));
    }
    assert!(w.ask(&ask).parts[0].answer.is_none());
    assert!(!record_text(&w).contains(VALUE));
    // Words still answer it there.
    w.ok(w.member(), respond(serde_json::json!("Not yet")));
    assert!(told(&w, &asker).unwrap().contains("answered in words"));
}

#[test]
fn only_a_secret_part_takes_a_kept_key() {
    let mut w = World::new();
    let asker = w.thread(None, "Sign-in");
    let private: NewPart = serde_json::from_value(serde_json::json!({ "id": "token", "kind": "private", "what": "The code sent to your phone" })).unwrap();
    let ask: AskId = made(&w.ok(World::agent(&asker), Command::AskRaise(raise(&asker, vec![private]))));
    let refused = w.refused(w.member(), answer(&ask, AnswerValue::kept_as("github-token"), ""));
    assert!(refused.to_string().contains("`private` part takes"), "{refused}");
    w.ok(w.member(), answer(&ask, AnswerValue::GIVEN, ""));
}

/// Track 3 (Points 16, 18): how a secret was kept is written with the
/// answer, and a saved secret the member picked in place of the one asked
/// for is told to the asker as such, so it names the one picked.
#[test]
fn how_a_secret_was_kept_is_written_and_a_substitute_is_told_by_name() {
    let mut w = World::new();
    let asker = w.thread(None, "Release job");
    let ask: AskId = made(&w.ok(World::agent(&asker), Command::AskRaise(raise(&asker, vec![secret_part("GITHUB_TOKEN")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::kept_how("deploy-key", HowKept::UsedSaved), ""));
    let given = w.ask(&ask).parts[0].answer.clone().unwrap();
    assert_eq!(given.value.how_kept(), Some(HowKept::UsedSaved));
    assert_eq!(serde_json::to_value(&given.value).unwrap(), serde_json::json!({ "kind": "given", "kept": "deploy-key", "how_kept": "used_saved" }));
    let message = told(&w, &asker).expect("the asker is told");
    assert!(message.contains("kept in the hub's secrets as `deploy-key` (one kept before); asked for `GITHUB_TOKEN`, member chose `deploy-key`"), "{message}");
    assert!(message.contains("`secrets: {\"GITHUB_TOKEN\": \"deploy-key\"}`"), "bound under the env asked for: {message}");

    // Written over: said so.
    let second = w.thread(None, "Another job");
    let ask: AskId = made(&w.ok(World::agent(&second), Command::AskRaise(raise(&second, vec![secret_part("github-token")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::kept_how("github-token", HowKept::Replaced), ""));
    assert_eq!(w.ask(&ask).parts[0].answer.as_ref().unwrap().value.how_kept(), Some(HowKept::Replaced));
    let message = told(&w, &second).expect("the asker is told");
    assert!(message.contains("as `github-token` (written over the one kept before):") && !message.contains("member chose"), "{message}");
}

/// Track 3 (Point 18, Review 1 P2-6): with no `env` asked for, the binding
/// told is one the record takes: the name asked for when it is a variable's
/// name, else `<VAR>` for the asker to name; and a routine takes it in
/// `env_keys` only when the kept name is itself a variable's.
#[test]
fn the_binding_told_is_always_one_the_record_takes() {
    let mut w = World::new();
    let plain = |name: &str| -> NewPart { serde_json::from_value(serde_json::json!({ "id": "token", "kind": "secret", "name": name, "what": "A token" })).unwrap() };
    // A hyphenated name, no `env`: `<VAR>`, and `env_secrets`.
    let asker = w.thread(None, "Release job");
    let ask: AskId = made(&w.ok(World::agent(&asker), Command::AskRaise(raise(&asker, vec![plain("github-token")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::kept_how("github-token", HowKept::Saved), ""));
    let message = told(&w, &asker).expect("told");
    assert!(message.contains("give it to a job with `secrets: {\"<VAR>\": \"github-token\"}`, to a routine with `env_secrets: {\"<VAR>\": \"github-token\"}`"), "{message}");
    assert!(!message.contains("env_keys"), "{message}");
    // A variable's name asked for, another picked: bound under the name asked for.
    let second = w.thread(None, "Deploy job");
    let ask: AskId = made(&w.ok(World::agent(&second), Command::AskRaise(raise(&second, vec![plain("GH_TOKEN")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::kept_how("deploy-key", HowKept::UsedSaved), ""));
    let message = told(&w, &second).expect("told");
    assert!(message.contains("asked for `GH_TOKEN`, member chose `deploy-key`"), "{message}");
    assert!(message.contains("`secrets: {\"GH_TOKEN\": \"deploy-key\"}`") && message.contains("`env_secrets: {\"GH_TOKEN\": \"deploy-key\"}`"), "{message}");
    // A variable's name kept as asked: `env_keys`.
    let third = w.thread(None, "Build job");
    let ask: AskId = made(&w.ok(World::agent(&third), Command::AskRaise(raise(&third, vec![plain("NPM_TOKEN")]))));
    w.ok(w.member(), answer(&ask, AnswerValue::kept_how("NPM_TOKEN", HowKept::Saved), ""));
    let message = told(&w, &third).expect("told");
    assert!(message.contains("`secrets: {\"NPM_TOKEN\": \"NPM_TOKEN\"}`, to a routine with `env_keys: [\"NPM_TOKEN\"]`"), "{message}");
}

/// An open ask of two parts `thread` raised (about `item`, when named): a
/// required text part, still unanswered, and a `secret` part, `token`.
fn raise_open(w: &mut World, thread: &ThreadId, item: Option<&ItemId>) -> AskId {
    let text: NewPart = serde_json::from_value(serde_json::json!({ "id": "go", "kind": "text", "question": "Which branch goes out?" })).unwrap();
    let mut raised = raise(thread, vec![text, secret_part("b-key")]);
    raised.item = item.cloned();
    made(&w.ok(World::agent(thread), Command::AskRaise(raised)))
}

/// The `token` answer's pin, and the answer as written, in JSON.
fn token_answer(w: &World, ask: &AskId) -> (Option<KeptFor>, serde_json::Value) {
    let row = w.ask(ask);
    let given = row.part("token").and_then(|part| part.answer.as_ref()).expect("answered");
    (given.value.kept_for().cloned(), serde_json::to_value(&given.value).unwrap())
}

/// Review 1 P2-1 (#13993): an answer kept before `kept_for` was written (no
/// pin, read back as its ask's project) is pinned to the project its open
/// ask is filed under as `keep_asks` re-files the ask, so moving the ask's
/// item or thread never lends its secret to wherever it went; one pinned
/// already is left as it was.
#[test]
fn re_filing_an_open_ask_pins_a_secret_answer_kept_before_kept_for() {
    let mut w = World::new();
    let b = w.project("Website");
    let c = w.project("Ops");
    let in_b = w.thread(Some(&b), "Release");
    let outcome_b = w.outcome(&b, "Ship");
    let (item, _) = w.file(w.member(), item_under(&outcome_b, "Ship the release"));
    let lent = |w: &World, name: &str| -> Vec<Option<ProjectId>> {
        w.store.kept_secret_answers().unwrap().into_iter().filter(|(_, kept, _)| kept == name).map(|(project, _, _)| project).collect()
    };

    // The item moves B → C.
    let ask = raise_open(&mut w, &in_b, Some(&item));
    assert_eq!(w.ask(&ask).project, Some(b.clone()), "the premise: filed under B");
    // As an answer kept before the update was written: `kept`, no pin.
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: "token".into(), value: AnswerValue::kept_as("b-key"), through: "web".into(), note: String::new(), expect_rev: None }));
    let (pin, written) = token_answer(&w, &ask);
    assert_eq!((pin, written.get("kept_for")), (None, None), "the premise: no pin written");
    assert_eq!(w.ask(&ask).state, AskState::Open, "the premise: `go` still open");
    assert_eq!(lent(&w, "b-key"), vec![Some(b.clone())], "read as its ask's project");
    w.ok(w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(c.clone()), rank: None }));
    assert_eq!(w.ask(&ask).project, Some(c.clone()), "the premise: re-filed under C");
    let (pin, written) = token_answer(&w, &ask);
    assert_eq!(pin, Some(KeptFor::Project { project: b.clone() }), "pinned to B as it was re-filed");
    assert_eq!(written["kept_for"], serde_json::json!({ "kind": "project", "project": b.to_string() }));
    assert_eq!(lent(&w, "b-key"), vec![Some(b.clone())], "still B's alone, never C's");
    // Moved again, back to B: the pin holds.
    w.ok(w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(b.clone()), rank: None }));
    assert_eq!(token_answer(&w, &ask).0, Some(KeptFor::Project { project: b.clone() }));

    // A discussion in B (no item) moves out to the workspace.
    let talk = w.discussion(&b, "Docs build");
    let other = raise_open(&mut w, &talk, None);
    assert_eq!(w.ask(&other).project, Some(b.clone()), "the premise: filed under B");
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: other.clone(), part: "token".into(), value: AnswerValue::kept_as("b-key"), through: "web".into(), note: String::new(), expect_rev: None }));
    assert_eq!(token_answer(&w, &other).0, None, "the premise: no pin written");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: talk.clone(), project: None }));
    assert_eq!(w.ask(&other).project, None, "the premise: re-filed under the workspace");
    assert_eq!(token_answer(&w, &other).0, Some(KeptFor::Project { project: b.clone() }), "pinned to B, never the workspace");
    assert_eq!(lent(&w, "b-key"), vec![Some(b.clone()), Some(b.clone())], "neither lent to the workspace");

    // One the hub pinned already is left as it was (here, the workspace).
    let third = raise_open(&mut w, &in_b, Some(&item));
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: third.clone(), part: "token".into(), value: AnswerValue::kept_how_for("b-key", HowKept::UsedSaved, None), through: "web".into(), note: String::new(), expect_rev: None }));
    w.ok(w.member(), Command::ItemMove(ItemMove { item, outcome: None, project: Some(c), rank: None }));
    assert_eq!(token_answer(&w, &third).0, Some(KeptFor::Workspace {}), "never re-pinned");
}
