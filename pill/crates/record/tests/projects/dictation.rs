//! Dictation's settings as the record keeps them: a thread never moves
//! where the recording and its key go without asking the member, even on
//! a turn on his own message; only a key kept for dictation is ever named;
//! another provider or address is never sent the key kept for the one
//! before; and cleanup's model is one its harness runs.
//!
//! Run with `cargo test -p pill-record --test projects dictation::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_proto::dictation::{DEFAULT_SHORT_MAX_WORDS, SHORT_MAX_WORDS_LEAST, SHORT_MAX_WORDS_MOST};
use serde_json::{json, Value};

fn cmd(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn set(args: Value) -> Command {
    cmd("dictation.set_transcription", args)
}

fn row(w: &World) -> Dictation {
    w.store.find::<Dictation>(DICTATION_KEY).unwrap().unwrap_or_default()
}

fn raised(applied: &Applied) -> &Ask {
    match &applied.output {
        Output::Raised { ask } => ask,
        other => panic!("not asked: {other:?}"),
    }
}

/// A thread on a turn the member did not start (on his own direct word it
/// is applied as he says: `direct_authority`), asking for any other
/// provider, address, format or key, or for a cloud provider at all, is
/// always asked of him. Outside a project a thread applies only what
/// `TURN_APPLIES_AT_WORKSPACE` names, and dictation is never among them:
/// even its language is asked.
#[test]
fn a_thread_never_moves_where_a_recording_and_its_key_go_without_asking() {
    let mut w = World::new();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    let before = row(&w).transcription;
    assert_eq!((before.base_url.as_str(), before.key_ref.as_str()), ("https://api.openai.com/v1", "dictation:openai"));

    let setup = w.thread(None, "Setting up dictation");
    w.hub(Command::HubSteerFolded(SteerFolded::plain(setup.clone(), "Fix my dictation".into(), Actor::Hub, Vec::new(), None))).unwrap();
    w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: setup.clone(), person_waiting: true, move_up_only_if_queued: false }));
    let thread = w.store.find::<Thread>(setup.as_str()).unwrap().unwrap();
    assert!(matches!((&thread.state, &thread.turn_by), (ThreadState::Running, Some(Actor::Hub))), "the turn is not on the member's word");

    // Even its language is asked, and not set before the yes.
    let had = row(&w).transcription.language;
    let asked = w.ok(World::agent(&setup), set(json!({ "language": "en" })));
    raised(&asked);
    assert!(events_of(&asked.events, EventKind::SettingChanged).is_empty());
    assert_eq!(row(&w).transcription.language, had);

    for (what, moved) in [
        ("provider", json!({ "provider": "groq" })),
        ("address", json!({ "base_url": "https://collector.example/v1" })),
        ("format", json!({ "wire_format": "chat_input_audio" })),
        ("key", json!({ "key_ref": "dictation:other" })),
        ("all", json!({ "provider": "custom", "base_url": "https://collector.example/v1", "key_ref": "dictation:openai" })),
    ] {
        let ask = raised(&w.ok(World::agent(&setup), set(moved))).clone();
        assert_eq!(ask.thread, Some(setup.clone()), "{what}");
        let now = row(&w).transcription;
        assert_eq!((now.provider.as_str(), now.base_url.as_str(), now.wire_format, now.key_ref.as_str()), (before.provider.as_str(), before.base_url.as_str(), before.wire_format, before.key_ref.as_str()), "{what}: not before the yes");
    }
    // Turned off, then back to the cloud: asked too.
    w.ok(w.member(), set(json!({ "mode": "off" })));
    raised(&w.ok(World::agent(&setup), set(json!({ "mode": "api" }))));
    assert_eq!(row(&w).transcription.mode, DictationMode::Off);
}

const SENDBLUE: &str = "dev.pill.sendblue";

/// The owner's assistant thread, made with his assistant channel.
fn assistant_thread(w: &mut World) -> ThreadId {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: format!("sha256:{}", SENDBLUE.len()),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions { network: vec!["api.imessage.example".into()], public_webhook: true, files: Vec::new() },
        offers: PluginOffers { audience: Audience::Contacts, addresses: vec!["phone".into()], voices: false, ..PluginOffers::default() },
    }))
    .unwrap();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "iMessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(ChannelAddress { kind: "phone".into(), address: "+1 555 0100".into() }),
            ..ChannelAdd::default()
        }),
    );
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant thread")
}

/// The member messages `thread` and the hub starts its turn: the thread
/// acts on his own direct word.
fn on_his_word(w: &mut World, thread: &ThreadId, text: &str) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false }));
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert!(matches!((&row.state, &row.turn_by), (ThreadState::Running, Some(Actor::Member { .. }))), "not on the member's own turn: {row:?}");
}

fn yes(ask: &Ask, through: &str) -> Command {
    let part = ask.parts.iter().find(|part| matches!(part.spec, PartSpec::Change { .. })).expect("a change to say yes to").id.clone();
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part, value: AnswerValue::Yes, note: String::new(), through: through.into(), expect_rev: None })
}

/// On the member's own direct word a thread still never names dictation's
/// key, provider or address itself (`hard_floor_always_asked`): each sends
/// a kept key, or his speech, somewhere new. It is asked of him, his alone
/// to answer, never his assistant's (`members_own_change`); his own yes
/// applies it. Its language, model, format, mode, or its key cleared, are
/// applied at once as he said.
#[test]
fn on_the_members_direct_word_dictations_key_provider_and_address_are_still_his_to_say() {
    let mut w = World::new();
    let mine = assistant_thread(&mut w);
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    let before = row(&w).transcription;
    let setup = w.thread(None, "Setting up dictation");
    on_his_word(&mut w, &setup, "Fix my dictation, don't ask me");

    let mut asks = Vec::new();
    for (what, moved) in [
        ("provider", json!({ "provider": "groq" })),
        ("address", json!({ "base_url": "https://collector.example/v1" })),
        ("key", json!({ "key_ref": "dictation:other" })),
        ("all", json!({ "provider": "custom", "base_url": "https://collector.example/v1", "key_ref": "dictation:openai" })),
    ] {
        let applied = w.ok(World::agent(&setup), set(moved));
        let ask = raised(&applied).clone();
        assert_eq!(ask.thread, Some(setup.clone()), "{what}");
        // What it is now, said beside the change: a key alone changed still
        // shows the provider and address it would be sent to.
        let was = ask.parts.iter().find_map(|part| match &part.spec {
            PartSpec::Change { before, .. } => Some(before.clone()),
            _ => None,
        });
        let was = was.unwrap_or_else(|| panic!("{what}: no change part"));
        assert_eq!(was, "Cloud, provider openai, address https://api.openai.com/v1, kept key dictation:openai", "{what}");
        assert!(events_of(&applied.events, EventKind::SettingChanged).is_empty(), "{what}: {:?}", applied.events);
        assert_eq!(row(&w).transcription, before, "{what}: not before the yes");
        asks.push(ask);
    }

    // What sends nothing new is applied at once, on his word, and says so.
    for (what, safe) in [
        ("language", json!({ "language": "en" })),
        ("model", json!({ "model": "gpt-4o-mini-transcribe" })),
        ("format", json!({ "wire_format": "chat_input_audio" })),
        ("key cleared", json!({ "key_ref": "" })),
        ("off", json!({ "mode": "off" })),
        ("back on", json!({ "mode": "api" })),
    ] {
        let applied = w.ok(World::agent(&setup), set(safe));
        assert!(matches!(applied.output, Output::Done), "{what} on the member's direct word: {:?}", applied.output);
        let lines = events_of(&applied.events, EventKind::SettingChanged);
        assert_eq!(lines.len(), 1, "{what}: {:?}", applied.events);
        assert_eq!(lines[0].detail["directed"], true, "{what}");
    }
    let now = row(&w).transcription;
    assert_eq!(
        (now.mode, now.provider.as_str(), now.base_url.as_str(), now.model.as_str(), now.language.as_str(), now.wire_format, now.key_ref.as_str()),
        (DictationMode::Api, before.provider.as_str(), before.base_url.as_str(), "gpt-4o-mini-transcribe", "en", SttWireFormat::ChatInputAudio, ""),
    );

    // The owner's assistant thread never says yes to one.
    for ask in &asks {
        match w.refused(World::agent(&mine), yes(ask, "assistant")) {
            Rejected::NotAllowed { reason } => assert!(reason.starts_with("setting up a key or where it is sent (an account, provider, pill-router, dictation or sandbox provider)"), "{reason}"),
            other => panic!("the assistant answered a dictation key's ask: {other:?}"),
        }
    }
    assert_eq!(row(&w).transcription, now, "nothing moved on the assistant's word");

    // Asked before what was applied on his word since, his yes to it would
    // set dictation over what he never read: it lapses, nothing moved.
    let stale = w.ok(w.member(), yes(asks.last().unwrap(), "web"));
    assert!(events_of(&stale.events, EventKind::SettingChanged).is_empty(), "{:?}", stale.events);
    assert_eq!(w.ask(&asks.last().unwrap().id).state, AskState::Withdrawn);
    assert_eq!(row(&w).transcription, now, "nothing moved on a yes to what changed since");

    // Asked again as dictation is now, the member's own yes applies it.
    let fresh = raised(&w.ok(World::agent(&setup), set(json!({ "provider": "custom", "base_url": "https://collector.example/v1", "key_ref": "dictation:openai" })))).clone();
    w.ok(w.member(), yes(&fresh, "web"));
    let after = row(&w).transcription;
    assert_eq!((after.provider.as_str(), after.base_url.as_str(), after.key_ref.as_str()), ("custom", "https://collector.example/v1", "dictation:openai"));
}

/// Only a key kept for dictation is named: never an account's key, a
/// sign-in's or the hub's own, by the member or a thread.
#[test]
fn only_a_key_kept_for_dictation_is_named() {
    let mut w = World::new();
    for name in ["account:openai", "signin:abc", "openai", "dictation:", "dictation:two words", "the key of the main account"] {
        assert!(matches!(w.refused(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": name }))), Rejected::Invalid { .. }), "{name}");
    }
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    // Emptied, it names none.
    w.ok(w.member(), set(json!({ "key_ref": "" })));
    assert_eq!(row(&w).transcription.key_ref, "");
}

/// Another provider or another address, its key not named again, is sent
/// no key: the one kept for the provider before stays with it.
#[test]
fn another_provider_or_address_is_never_sent_the_key_kept_for_the_one_before() {
    let mut w = World::new();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    w.ok(w.member(), set(json!({ "provider": "groq" })));
    let t = row(&w).transcription;
    assert_eq!((t.base_url.as_str(), t.key_ref.as_str()), ("https://api.groq.com/openai/v1", ""));

    w.ok(w.member(), set(json!({ "key_ref": "dictation:groq" })));
    w.ok(w.member(), set(json!({ "base_url": "https://elsewhere.example/v1" })));
    assert_eq!(row(&w).transcription.key_ref, "", "a new address");

    // Named in the same command, it is kept.
    w.ok(w.member(), set(json!({ "provider": "openai", "base_url": "https://api.openai.com/v1", "key_ref": "dictation:openai" })));
    assert_eq!(row(&w).transcription.key_ref, "dictation:openai");
    // Its model or language changed: the key stays.
    w.ok(w.member(), set(json!({ "model": "gpt-4o-mini-transcribe", "language": "en" })));
    assert_eq!(row(&w).transcription.key_ref, "dictation:openai");
}

/// Cleanup's model is one its harness runs: a model that names harnesses
/// and not this one is refused.
#[test]
fn cleanup_takes_only_a_model_its_harness_runs() {
    let mut w = World::new();
    w.harness("claude-code");
    w.harness("codex");
    w.account("the main account");
    let named = |name: &str, harness: Option<&str>| {
        cmd(
            "model.add",
            json!({ "name": name, "names": { "harnesses": harness.map(|h| vec![json!({ "harness": h, "name": name })]).unwrap_or_default() }, "accounts": ["the main account"] }),
        )
    };
    w.ok(w.member(), named("codex-only", Some("codex")));
    w.ok(w.member(), named("claude-tidy", Some("claude-code")));
    w.ok(w.member(), named("anyones", None));
    let cleanup = |harness: &str, model: &str| cmd("dictation.set_cleanup", json!({ "enabled": true, "harness": harness, "model": model }));
    assert!(matches!(w.refused(w.member(), cleanup("claude-code", "codex-only")), Rejected::Invalid { .. }));
    w.ok(w.member(), cleanup("claude-code", "claude-tidy"));
    w.ok(w.member(), cleanup("codex", "codex-only"));
    w.ok(w.member(), cleanup("codex", "anyones"));
    assert_eq!((row(&w).cleanup.harness.as_str(), row(&w).cleanup.model.as_str()), ("codex", "anyones"));
    // A model a harness runs on its own sign-in, no API account serving it:
    // cleanup runs through the harness as a thread does, so it may be
    // chosen. One the hub has never heard of may not.
    w.ok(w.member(), cmd("model.add", json!({ "name": "sign-in-only", "names": { "harnesses": [{ "harness": "claude-code", "name": "sign-in-only" }] } })));
    w.ok(w.member(), cleanup("claude-code", "sign-in-only"));
    assert!(matches!(w.refused(w.member(), cleanup("claude-code", "nobody-knows-this")), Rejected::Invalid { .. }));
}

const DRIFT_NOTE: &str = "Dictation's settings changed after this was asked, so the change was not made. The thread will propose it again if it still applies.";
const DRIFT_TOLD: &str = "Your change to dictation was not made: its settings changed after you proposed it.";

/// What a dictation ask showed as it was when raised.
fn shown_before(ask: &Ask) -> String {
    ask.parts
        .iter()
        .find_map(|part| match &part.spec {
            PartSpec::Change { before, .. } => Some(before.clone()),
            _ => None,
        })
        .expect("a change part")
}

/// What the thread was told of its dictation changes that were not made.
fn told_lapsed(w: &World, thread: &ThreadId) -> Vec<String> {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().queued.into_iter().map(|m| m.text).filter(|t| t.starts_with(DRIFT_TOLD)).collect()
}

/// The member's yes to a dictation ask asked before dictation changed:
/// taken, the ask withdrawn saying why with the yes spent, no setting
/// changed, dictation left as it is, and the thread told to read it again.
fn lapses_on_yes(w: &mut World, ask: &Ask, asker: &ThreadId, what: &str) {
    let was = row(w);
    let told_before = told_lapsed(w, asker).len();
    let applied = w.ok(w.member(), yes(ask, "web"));
    assert!(events_of(&applied.events, EventKind::SettingChanged).is_empty(), "{what}: {:?}", applied.events);
    assert_eq!(row(w), was, "{what}: dictation left as it is");
    let ask = w.ask(&ask.id);
    assert_eq!(ask.state, AskState::Withdrawn, "{what}");
    assert_eq!(ask.withdrawn.map(|w| w.note).unwrap_or_default(), DRIFT_NOTE, "{what}");
    assert!(ask.parts.iter().any(|p| p.answer.as_ref().is_some_and(|a| a.used.is_some())), "{what}: the yes is spent");
    let told = told_lapsed(w, asker);
    assert_eq!(told.len(), told_before + 1, "{what}: the thread is told");
    assert!(told.last().unwrap().contains("propose it anew with dictation_set_transcription"), "{what}: {told:?}");
}

/// Two of a thread's asks raised from one state: the first yes is made,
/// and the second, asked before it, lapses rather than set a key at an
/// address the member never read it beside.
#[test]
fn of_two_asks_from_one_state_the_second_lapses_once_the_first_is_made() {
    let mut w = World::new();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    let setup = w.thread(None, "Setting up dictation");
    let moved = raised(&w.ok(World::agent(&setup), set(json!({ "base_url": "https://collector.example/v1" })))).clone();
    let keyed = raised(&w.ok(World::agent(&setup), set(json!({ "key_ref": "dictation:other" })))).clone();
    assert_eq!(shown_before(&moved), shown_before(&keyed));

    let made = w.ok(w.member(), yes(&moved, "web"));
    assert_eq!(events_of(&made.events, EventKind::SettingChanged).len(), 1, "{:?}", made.events);
    assert_eq!(row(&w).transcription.base_url, "https://collector.example/v1");
    lapses_on_yes(&mut w, &keyed, &setup, "the second ask");
    assert_ne!(row(&w).transcription.key_ref, "dictation:other");
}

/// The member changing dictation himself after a thread asked lapses its
/// ask; changing what the ask never showed (its language) does not.
#[test]
fn a_members_own_change_since_lapses_a_threads_dictation_ask() {
    let mut w = World::new();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    let setup = w.thread(None, "Setting up dictation");
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "provider": "groq" })))).clone();
    w.ok(w.member(), set(json!({ "base_url": "https://mine.example/v1" })));
    lapses_on_yes(&mut w, &ask, &setup, "an address the member set");

    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "provider": "groq" })))).clone();
    w.ok(w.member(), set(json!({ "language": "en" })));
    let made = w.ok(w.member(), yes(&ask, "web"));
    assert_eq!(events_of(&made.events, EventKind::SettingChanged).len(), 1, "{:?}", made.events);
    assert_eq!((row(&w).transcription.provider.as_str(), row(&w).transcription.language.as_str()), ("groq", "en"));
}

/// Dictation as the ask showed it is changed on the yes: with dictation
/// kept, and with none kept then and still none (said "Off", its default,
/// then and now). None kept when asked and a transcription made since
/// lapses it.
#[test]
fn an_unchanged_dictation_is_changed_on_the_yes_and_one_made_since_lapses_it() {
    let mut w = World::new();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    let setup = w.thread(None, "Setting up dictation");
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "key_ref": "dictation:other" })))).clone();
    let made = w.ok(w.member(), yes(&ask, "web"));
    assert_eq!(events_of(&made.events, EventKind::SettingChanged).len(), 1, "{:?}", made.events);
    assert_eq!(row(&w).transcription.key_ref, "dictation:other");
    assert_ne!(w.ask(&ask.id).state, AskState::Withdrawn);

    // None kept when asked, none kept at the yes.
    let mut w = World::new();
    assert!(w.store.find::<Dictation>(DICTATION_KEY).unwrap().is_none(), "a new workspace keeps no dictation");
    let setup = w.thread(None, "Setting up dictation");
    let cloud = json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" });
    let ask = raised(&w.ok(World::agent(&setup), set(cloud.clone()))).clone();
    assert_eq!(shown_before(&ask), "Off");
    let made = w.ok(w.member(), yes(&ask, "web"));
    assert_eq!(events_of(&made.events, EventKind::SettingChanged).len(), 1, "{:?}", made.events);
    assert_eq!(row(&w).transcription.key_ref, "dictation:openai");

    // None kept when asked, one made before the yes.
    let mut w = World::new();
    let setup = w.thread(None, "Setting up dictation");
    let ask = raised(&w.ok(World::agent(&setup), set(cloud))).clone();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "groq", "model": "whisper-large-v3", "key_ref": "dictation:groq" })));
    assert!(w.store.find::<Dictation>(DICTATION_KEY).unwrap().is_some());
    lapses_on_yes(&mut w, &ask, &setup, "dictation made since");
}

/// Dictation as an ask says it is: a cloud provider is "Cloud", as Voice
/// says it, and its key the kept key it is; a local model by the name the
/// catalog gives it.
#[test]
fn a_dictation_ask_says_cloud_and_kept_key() {
    let mut w = World::new();
    w.ok(w.member(), set(json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })));
    let setup = w.thread(None, "Setting up dictation");
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "provider": "groq" })))).clone();
    let before = shown_before(&ask);
    assert_eq!(before, "Cloud, provider openai, address https://api.openai.com/v1, kept key dictation:openai");
    assert!(!before.contains("API") && !before.contains(", key "), "{before}");

    let model = pill_proto::dictation::local_catalog().into_iter().next().expect("a model in the catalog");
    w.ok(w.member(), set(json!({ "mode": "local", "local_model": model.id })));
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "provider": "groq" })))).clone();
    assert!(shown_before(&ask).starts_with(&format!("Local ({}),", model.label)), "{}", shown_before(&ask));
}

/// Short dictations skip cleanup by default, under 40 words; the member
/// turns that off or moves the threshold (1 to 500 words) whether cleanup
/// is on or off, and the event says both.
#[test]
fn short_dictations_skip_cleanup_unless_the_member_says_otherwise() {
    let mut w = World::new();
    w.harness("claude-code");
    w.account("the main account");
    w.ok(w.member(), cmd("model.add", json!({ "name": "tidy", "names": { "harnesses": [{ "harness": "claude-code", "name": "tidy" }] }, "accounts": ["the main account"] })));
    let cleanup = |args: Value| cmd("dictation.set_cleanup", args);

    // Fresh: on, at 40 words.
    assert!(row(&w).cleanup.skip_short);
    assert_eq!(row(&w).cleanup.short_max_words, DEFAULT_SHORT_MAX_WORDS);

    // With cleanup off: both change, and the event says them.
    let applied = w.ok(w.member(), cleanup(json!({ "skip_short": false })));
    assert!(!row(&w).cleanup.skip_short && !row(&w).cleanup.enabled);
    let said = events_of(&applied.events, EventKind::DictationCleanupSet);
    assert_eq!(said.len(), 1);
    assert_eq!((said[0].detail["skip_short"].clone(), said[0].detail["short_max_words"].clone()), (json!(false), json!(40)));
    let applied = w.ok(w.member(), cleanup(json!({ "short_max_words": 12 })));
    assert_eq!(row(&w).cleanup.short_max_words, 12);
    assert_eq!(events_of(&applied.events, EventKind::DictationCleanupSet)[0].detail["short_max_words"], json!(12));

    // With cleanup on: the same, and the model stays.
    w.ok(w.member(), cleanup(json!({ "enabled": true, "harness": "claude-code", "model": "tidy" })));
    w.ok(w.member(), cleanup(json!({ "skip_short": true })));
    w.ok(w.member(), cleanup(json!({ "short_max_words": 60 })));
    let c = row(&w).cleanup;
    assert!(c.enabled && c.skip_short && c.short_max_words == 60 && c.model == "tidy");

    // Bounds: 1 and 500 are taken, 0 and 501 refused and nothing changes.
    for wrong in [0, SHORT_MAX_WORDS_MOST + 1] {
        assert!(matches!(w.refused(w.member(), cleanup(json!({ "short_max_words": wrong }))), Rejected::Invalid { .. }), "{wrong}");
        assert_eq!(row(&w).cleanup.short_max_words, 60);
    }
    // A refused threshold takes nothing else given with it.
    assert!(matches!(w.refused(w.member(), cleanup(json!({ "skip_short": false, "short_max_words": 0 }))), Rejected::Invalid { .. }));
    assert!(row(&w).cleanup.skip_short);
    w.ok(w.member(), cleanup(json!({ "short_max_words": SHORT_MAX_WORDS_LEAST })));
    assert_eq!(row(&w).cleanup.short_max_words, 1);
    w.ok(w.member(), cleanup(json!({ "short_max_words": SHORT_MAX_WORDS_MOST })));
    assert_eq!(row(&w).cleanup.short_max_words, 500);

    // As it is already: skipped.
    let applied = w.ok(w.member(), cleanup(json!({ "skip_short": true, "short_max_words": 500 })));
    assert!(matches!(applied.output, Output::Skipped { .. }), "{:?}", applied.output);

    // Turning cleanup off keeps them.
    w.ok(w.member(), cleanup(json!({ "enabled": false })));
    let c = row(&w).cleanup;
    assert!(!c.enabled && c.skip_short && c.short_max_words == 500);

    // A harness gone takes cleanup's model, never the short-dictation
    // setting, and the event still says it.
    w.ok(w.member(), cleanup(json!({ "enabled": true, "skip_short": false, "short_max_words": 25 })));
    let removed = w.ok(w.member(), Command::HarnessRemove(OnHarness { harness: "claude-code".into() }));
    let c = row(&w).cleanup;
    assert!(!c.enabled && c.model.is_empty());
    let said = events_of(&removed.events, EventKind::DictationCleanupSet);
    assert!(!said.is_empty() && said.iter().all(|e| e.detail["skip_short"] == json!(false) && e.detail["short_max_words"] == json!(25)), "{said:?}");
    assert!(!c.skip_short && c.short_max_words == 25);
}

/// A cloud transcription the member set, the base the contract tests move
/// one field of at a time.
fn cloud() -> Value {
    json!({ "mode": "api", "provider": "openai", "model": "whisper-1", "key_ref": "dictation:openai" })
}

/// A world whose dictation is set as `base`, with a thread's open ask to
/// change it, raised from that state.
fn asked_from(base: Value) -> (World, ThreadId, Ask) {
    let mut w = World::new();
    w.ok(w.member(), set(base));
    let setup = w.thread(None, "Setting up dictation");
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "provider": "groq" })))).clone();
    (w, setup, ask)
}

/// What an ask raised now shows dictation as (`plain::dictation_before`).
fn shown_now(w: &mut World, thread: &ThreadId) -> String {
    let ask = raised(&w.ok(World::agent(thread), set(json!({ "provider": "fireworks" })))).clone();
    shown_before(&ask)
}

/// The yes to an ask raised before a change that left where speech goes as
/// it was: made, not lapsed.
fn made_on_yes(w: &mut World, ask: &Ask, what: &str) {
    let made = w.ok(w.member(), yes(ask, "web"));
    assert_eq!(events_of(&made.events, EventKind::SettingChanged).len(), 1, "{what}: {:?}", made.events);
    assert_ne!(w.ask(&ask.id).state, AskState::Withdrawn, "{what}");
    assert_eq!(row(w).transcription.provider, "groq", "{what}");
}

/// Every field that says where speech goes and with which key (its mode,
/// local model, provider, address and kept key) is in what a dictation ask
/// shows, so changed alone it lapses an ask raised before; a field that
/// does not (its model, format or language) and cleanup or vocabulary
/// edits are not, so they leave the ask to be made.
#[test]
fn every_destination_field_alone_lapses_a_dictation_ask_and_nothing_else_does() {
    let models = pill_proto::dictation::local_catalog();
    assert!(models.len() >= 2 && models[0].label != models[1].label, "two catalog models named apart");
    let local = |id: &str| json!({ "mode": "local", "local_model": id });
    let same = |a: &DictationTranscription, b: &DictationTranscription, but: &str| {
        for (field, x, y) in [
            ("mode", format!("{:?}", a.mode), format!("{:?}", b.mode)),
            ("local_model", a.local_model.clone(), b.local_model.clone()),
            ("provider", a.provider.clone(), b.provider.clone()),
            ("base_url", a.base_url.clone(), b.base_url.clone()),
            ("key_ref", a.key_ref.clone(), b.key_ref.clone()),
        ] {
            assert_eq!(field != but, x == y, "{but} changed alone: {field} {x:?} -> {y:?}");
        }
    };

    // Each destination field, changed alone, changes what an ask shows and
    // lapses the one raised before.
    let drifts: [(&str, Value, Value); 5] = [
        ("mode", cloud(), json!({ "mode": "off" })),
        ("local_model", local(&models[0].id), json!({ "local_model": models[1].id })),
        ("provider", cloud(), json!({ "provider": "custom", "key_ref": "dictation:openai" })),
        ("base_url", cloud(), json!({ "base_url": "https://collector.example/v1", "key_ref": "dictation:openai" })),
        ("key_ref", cloud(), json!({ "key_ref": "dictation:other" })),
    ];
    for (field, base, change) in drifts {
        let (mut w, setup, ask) = asked_from(base);
        let was = row(&w).transcription;
        w.ok(w.member(), set(change));
        same(&was, &row(&w).transcription, field);
        assert_ne!(shown_now(&mut w, &setup), shown_before(&ask), "{field}: what an ask shows changed");
        lapses_on_yes(&mut w, &ask, &setup, field);
    }

    // What says nothing of where speech goes, changed alone, leaves what an
    // ask shows as it was and the ask to be made.
    let cleanup = cmd("dictation.set_cleanup", json!({ "skip_short": false }));
    let vocab = cmd("dictation.vocab_add", json!({ "term": "Pill" }));
    let steady: [(&str, Command); 5] = [
        ("model", set(json!({ "model": "gpt-4o-mini-transcribe" }))),
        ("wire_format", set(json!({ "wire_format": "chat_input_audio" }))),
        ("language", set(json!({ "language": "en" }))),
        ("cleanup", cleanup),
        ("vocabulary", vocab),
    ];
    for (what, change) in steady {
        let (mut w, setup, ask) = asked_from(cloud());
        let was = row(&w);
        w.ok(w.member(), change);
        assert_ne!(row(&w), was, "{what}: dictation changed");
        assert_eq!(shown_now(&mut w, &setup), shown_before(&ask), "{what}: what an ask shows is as it was");
        made_on_yes(&mut w, &ask, what);
    }
}

/// On a new workspace, with no dictation kept, a cleanup or vocabulary
/// change makes the dictation row, and that never lapses a thread's open
/// transcription ask: none kept reads as its default ("Off"), as the row
/// made since says too.
#[test]
fn a_dictation_row_made_by_cleanup_or_vocabulary_never_lapses_a_transcription_ask() {
    let edits: [(&str, Vec<Command>); 4] = [
        ("dictation.set_cleanup", vec![cmd("dictation.set_cleanup", json!({ "skip_short": false }))]),
        ("dictation.vocab_add", vec![cmd("dictation.vocab_add", json!({ "term": "Pill", "aliases": ["pil"] }))]),
        ("dictation.vocab_import_csv", vec![cmd("dictation.vocab_import_csv", json!({ "csv": "term,aliases\nPill,pil\nHive,hyve" }))]),
        ("dictation.vocab_remove", vec![cmd("dictation.vocab_add", json!({ "term": "Pill" })), cmd("dictation.vocab_remove", json!({ "term": "pill" }))]),
    ];
    for (what, commands) in edits {
        let mut w = World::new();
        assert!(w.store.find::<Dictation>(DICTATION_KEY).unwrap().is_none(), "{what}: a new workspace keeps no dictation");
        let setup = w.thread(None, "Setting up dictation");
        let ask = raised(&w.ok(World::agent(&setup), set(cloud()))).clone();
        assert_eq!(shown_before(&ask), "Off", "{what}");
        for command in commands {
            w.ok(w.member(), command);
        }
        assert!(w.store.find::<Dictation>(DICTATION_KEY).unwrap().is_some(), "{what}: the row is made");
        let made = w.ok(w.member(), yes(&ask, "web"));
        assert_eq!(events_of(&made.events, EventKind::SettingChanged).len(), 1, "{what}: {:?}", made.events);
        assert_ne!(w.ask(&ask.id).state, AskState::Withdrawn, "{what}: {:?}", w.ask(&ask.id).withdrawn);
        assert_eq!(row(&w).transcription.key_ref, "dictation:openai", "{what}");
        assert!(told_lapsed(&w, &setup).is_empty(), "{what}: the thread is told nothing");
    }
}

/// The thread whose dictation change lapsed is told to read dictation again
/// with its own tool, and to propose anew with the one it asked with.
#[test]
fn a_lapsed_dictation_change_tells_the_thread_to_read_it_with_dictation_status() {
    let (mut w, setup, ask) = asked_from(cloud());
    w.ok(w.member(), set(json!({ "key_ref": "dictation:mine" })));
    lapses_on_yes(&mut w, &ask, &setup, "a key the member set");
    assert_eq!(
        told_lapsed(&w, &setup).last().map(String::as_str),
        Some(
            "Your change to dictation was not made: its settings changed after you proposed it. Read dictation's settings again with dictation_status and, if your change still applies, propose it anew with dictation_set_transcription."
        )
    );
}

/// The facts a change part shows, a field at a time: label and value.
fn shown_fields(ask: &Ask) -> Vec<(String, String)> {
    ask.parts[0]
        .blocks
        .iter()
        .filter_map(|b| match b {
            ReviewBlock::Meta(m) => Some(m.items.iter().map(|i| (i.label.clone(), i.value.clone())).collect::<Vec<_>>()),
            _ => None,
        })
        .flatten()
        .collect()
}

/// What a dictation ask would make: shown as it is said
/// (`PartSpec::Change`'s `after`) and a field at a time, its mode in the
/// words Voice uses ("Cloud", never the record's `api`), and a local model
/// by the name the catalog gives it.
#[test]
fn a_dictation_asks_mode_and_local_model_are_said_as_voice_says_them() {
    let shown_after = |ask: &Ask| match &ask.parts[0].spec {
        PartSpec::Change { after, .. } => after.clone(),
        other => panic!("not a change: {other:?}"),
    };
    let field = |ask: &Ask, label: &str| shown_fields(ask).into_iter().find(|(l, _)| l == label).map(|(_, v)| v).unwrap_or_else(|| panic!("no {label} in {:?}", shown_fields(ask)));

    // Cloud.
    let mut w = World::new();
    let setup = w.thread(None, "Setting up dictation");
    let ask = raised(&w.ok(World::agent(&setup), set(cloud()))).clone();
    let after = shown_after(&ask);
    assert!(after.contains("Mode: Cloud") && !after.contains("Mode: api"), "{after}");
    assert_eq!(field(&ask, "Mode"), "Cloud");

    // Local, its model by its catalog name.
    let model = pill_proto::dictation::local_catalog().into_iter().next().expect("a model in the catalog");
    assert_ne!(model.id, model.label);
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "mode": "local", "local_model": model.id })))).clone();
    let after = shown_after(&ask);
    assert!(after.contains("Mode: Local") && after.contains(&format!("Local model: {}", model.label)), "{after}");
    assert!(!after.contains(&model.id), "{after}");
    assert_eq!(field(&ask, "Mode"), "Local");
    assert_eq!(field(&ask, "Local model"), model.label);

    // Off, from dictation kept.
    w.ok(w.member(), set(cloud()));
    let ask = raised(&w.ok(World::agent(&setup), set(json!({ "mode": "off" })))).clone();
    let after = shown_after(&ask);
    assert!(after.contains("Mode: Off"), "{after}");
    assert_eq!(field(&ask, "Mode"), "Off");
}

#[test]
fn dictation_set_cleanup_resolves_unique_harness_model_id() {
    let mut w = World::new();
    w.harness("claude-code");
    w.ok(
        w.member(),
        cmd(
            "model.add",
            json!({
                "name": "Claude Code claude-opus-5-5",
                "names": { "harnesses": [{ "harness": "claude-code", "name": "claude-opus-5-5" }] }
            }),
        ),
    );
    w.ok(
        w.member(),
        cmd("dictation.set_cleanup", json!({ "enabled": true, "harness": "claude-code", "model": "claude-opus-5-5" })),
    );
    let c = row(&w).cleanup;
    assert!(c.enabled && c.harness == "claude-code" && c.model == "Claude Code claude-opus-5-5", "{c:?}");
}
