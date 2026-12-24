//! The In-app channel (`dev.pill.inapp`), the record's part: added as the
//! member's own assistant line, his messages into his assistant thread at
//! once under ids of their own, his tapbacks kept and told, and nothing of
//! anyone else's.
//!
//! Run with `cargo test -p pill-record --test channels in_app::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn in_app_plugin() -> PluginInstall {
    let words = |all: &[&str]| all.iter().map(|w| (*w).to_owned()).collect::<Vec<_>>();
    PluginInstall {
        id: IN_APP_PLUGIN_ID.into(),
        name: "In-app".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:in-app".into(),
        source: PluginSource::BuiltIn,
        package: "in-process://dev.pill.inapp".into(),
        permissions: PluginPermissions::default(),
        offers: PluginOffers {
            audience: Audience::SelfOnly,
            addresses: words(&["user_id"]),
            voices: false,
            direct_features: words(&["reaction", "typing", "read_receipt", "reply_to", "edit", "delete"]),
            group_features: Vec::new(),
            send_parts: words(&["text", "image", "file", "reaction", "typing", "read_receipt"]),
        },
    }
}

fn add_in_app() -> Command {
    Command::ChannelAdd(ChannelAdd { name: "In-app".into(), plugin: Some(IN_APP_PLUGIN_ID.into()), ..ChannelAdd::default() })
}

fn with_in_app() -> World {
    let mut w = World::new();
    w.hub(Command::HubPluginBuiltIn(in_app_plugin())).unwrap();
    w.ok(w.member(), add_in_app());
    w
}

fn say(text: &str) -> Command {
    Command::ChannelInAppSend(ChannelInAppSend { channel: "In-app".into(), text: text.into(), attachments: Vec::new(), reply_to: None, client_msg_id: Some("echo-1".into()), stored: Vec::new() })
}

fn tap(message_id: &str, emoji: &str, remove: bool) -> Command {
    Command::ChannelInAppReact(ChannelInAppReact { channel: "In-app".into(), message_id: message_id.into(), emoji: emoji.into(), remove })
}

fn assistant_thread(w: &World) -> ThreadId {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("the member has an assistant thread")
}

fn events(w: &World, thread: &ThreadId, kind: EventKind) -> Vec<Event> {
    w.store.events_of(&RowRef::new(RowKind::Thread, thread.to_string()), kind).unwrap()
}

fn channel_rev(w: &World) -> Revision {
    w.store.find::<Channel>("In-app").unwrap().unwrap().rev
}

#[test]
fn adding_it_makes_the_members_own_assistant_line_ready_at_once() {
    let w = with_in_app();
    let row = w.store.find::<Channel>("In-app").unwrap().unwrap();
    assert!(row.is_in_app());
    assert!(row.assistant && !row.setting_up, "{row:?}");
    assert_eq!(row.member.as_ref(), Some(&w.owner));
    assert_eq!(row.member_address, Some(ChannelAddress { kind: "user_id".into(), address: format!("member:{}", w.owner) }));
    assert_eq!(row.style.as_ref().map(|s| s.preset), Some(StylePreset::Texting));
    for key in ["notifications", "typing_indicators", "reactions"] {
        assert_eq!(row.settings.adapter.get(key), Some(&serde_json::json!(true)), "{key}");
    }
    assert!(row.secrets.is_empty() && row.place.is_none());
}

#[test]
fn a_member_has_one_in_app_channel() {
    let mut w = with_in_app();
    let mut again = add_in_app();
    if let Command::ChannelAdd(add) = &mut again {
        add.name = "In-app 2".into();
    }
    let refused = w.refused(w.member(), again);
    assert!(refused.to_string().contains("already"), "{refused}");
}

#[test]
fn what_the_member_texts_lands_in_his_assistant_thread_under_its_own_id() {
    let mut w = with_in_app();
    let applied = w.ok(w.member(), say("Book a table for two"));
    let Output::ChannelInAppSent { channel, thread, message_id, .. } = applied.output else { panic!("{:?}", applied.output) };
    assert_eq!(channel, "In-app");
    assert_eq!(thread, assistant_thread(&w));
    assert!(message_id.starts_with("inapp_"), "{message_id}");
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    let queued = row.queued.iter().find(|m| m.via_id.as_deref() == Some(message_id.as_str())).expect("queued for the next turn");
    assert_eq!(queued.via.as_deref(), Some("In-app"));
    assert!(queued.text.contains("Book a table for two"));
    assert!(matches!(queued.by, Actor::Member { .. }));
    // The assistant answers there by default.
    assert_eq!(row.reply_on.as_ref().map(|on| on.channel.as_str()), Some("In-app"));
    // Kept for the chat, with the app's own id for its echo.
    let kept = events(&w, &thread, EventKind::ChannelInAppReceived);
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].detail["message_id"], message_id.as_str());
    assert_eq!(kept[0].detail["text"], "Book a table for two");
    assert_eq!(kept[0].detail["client_msg_id"], "echo-1");
    // Counted on the line.
    assert_eq!(w.store.find::<Channel>("In-app").unwrap().unwrap().traffic.inbound, 1);
}

/// A message is as long as the member makes it: many paragraphs past
/// 25,000 characters land whole in the assistant thread and are kept whole
/// for the chat.
#[test]
fn a_long_message_lands_whole() {
    let mut w = with_in_app();
    let long = (0..600).map(|n| format!("Paragraph {n}: what I need, said in full.")).collect::<Vec<_>>().join("\n\n");
    assert!(long.chars().count() > 25_000);
    let applied = w.ok(w.member(), say(&long));
    let Output::ChannelInAppSent { thread, message_id, .. } = applied.output else { panic!("{:?}", applied.output) };
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    let queued = row.queued.iter().find(|m| m.via_id.as_deref() == Some(message_id.as_str())).expect("queued for the next turn");
    assert!(queued.text.contains("Paragraph 0:") && queued.text.contains("Paragraph 599:"));
    assert_eq!(events(&w, &thread, EventKind::ChannelInAppReceived)[0].detail["text"], long.as_str());
}

#[test]
fn an_empty_message_a_paused_line_and_another_plugins_line_are_refused() {
    let mut w = with_in_app();
    w.refused(w.member(), say("   "));
    // A file the hub did not say it keeps is never passed on.
    let file = AttachmentId::parse("att_01J00000000000000000000000").unwrap();
    let unkept = Command::ChannelInAppSend(ChannelInAppSend { channel: "In-app".into(), text: String::new(), attachments: vec![file], reply_to: None, client_msg_id: None, stored: Vec::new() });
    let refused = w.refused(w.member(), unkept);
    assert!(refused.to_string().contains("keeps"), "{refused}");
    w.ok(w.member(), Command::AssistantLineUpdate(pill_proto::assistant::LineUpdate { line: "In-app".into(), debounce: None, unknown: None, paused: Some(true) }));
    let refused = w.refused(w.member(), say("Hello"));
    assert!(refused.to_string().contains("paused"), "{refused}");
}

#[test]
fn only_the_member_texts_on_it() {
    let mut w = with_in_app();
    w.ok(w.member(), say("Hi"));
    let thread = assistant_thread(&w);
    let refused = w.refused(World::agent(&thread), say("I am the assistant"));
    assert!(matches!(refused, Rejected::MembersOnly { .. }) || refused.to_string().contains("member"), "{refused}");
}

#[test]
fn a_tapback_is_kept_told_to_the_thread_and_taken_off() {
    let mut w = with_in_app();
    let Output::ChannelInAppSent { message_id, thread, .. } = w.ok(w.member(), say("Thanks")).output else { panic!() };
    w.ok(w.member(), tap(&message_id, "Love", false));
    let reacted = events(&w, &thread, EventKind::ChannelReacted);
    assert_eq!(reacted.len(), 1);
    assert_eq!(reacted[0].detail["emoji"], "love");
    assert_eq!(reacted[0].detail["by"], "member");
    assert_eq!(reacted[0].detail["remove"], false);
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert!(row.queued.iter().any(|m| m.text.contains(&format!("(reaction love to {message_id})"))), "{:?}", row.queued);
    let before = channel_rev(&w);
    w.ok(w.member(), tap(&message_id, "love", true));
    let reacted = events(&w, &thread, EventKind::ChannelReacted);
    assert_eq!(reacted.last().unwrap().detail["remove"], true);
    assert!(channel_rev(&w) > before, "every screen reads the chat again, on the channel's row");
    // Not a tapback, nor a message of this chat.
    w.refused(w.member(), tap(&message_id, "a long word", false));
    w.refused(w.member(), tap("someone-elses", "like", false));
}

#[test]
fn tapbacks_switched_off_are_refused() {
    let mut w = with_in_app();
    let Output::ChannelInAppSent { message_id, .. } = w.ok(w.member(), say("Hi")).output else { panic!() };
    let mut settings = w.store.find::<Channel>("In-app").unwrap().unwrap().settings;
    settings.adapter.insert("reactions".into(), serde_json::json!(false));
    w.ok(
        w.member(),
        Command::ChannelUpdate(ChannelUpdate { channel: "In-app".into(), settings: Some(settings), secrets: None, place: None, clear_place: false, assistant: None, own_address: None, member_address: None, setting_up: None, plugin: None }),
    );
    let refused = w.refused(w.member(), tap(&message_id, "like", false));
    assert!(refused.to_string().contains("off"), "{refused}");
}

#[test]
fn the_assistant_answers_on_it_and_reacts_there() {
    let mut w = with_in_app();
    let Output::ChannelInAppSent { message_id, thread, .. } = w.ok(w.member(), say("Hi there")).output else { panic!() };
    let sent = w.ok(
        World::agent(&thread),
        Command::ChannelSend(ChannelSend { channel: None, to: None, messages: vec!["Hello!".into()], attachments: Vec::new(), reply_to: Some(message_id.clone()), choices: Vec::new() }),
    );
    let Output::ChannelSent { channel, .. } = sent.output else { panic!("{:?}", sent.output) };
    assert_eq!(channel, "In-app");
    w.ok(World::agent(&thread), Command::ChannelReact(ChannelReact { channel: None, to: None, emoji: "like".into(), message_id: Some(message_id) }));
}

/// The chat is read again on its channel's row alone: every change on it
/// moves that row (the member's words, what went out to him, tapbacks,
/// edits and unsends, by either side), and the thread's own progress never.
#[test]
fn every_change_in_the_chat_moves_its_channel_row_and_progress_never() {
    let mut w = with_in_app();
    let mut last = channel_rev(&w);
    let mut moved = |w: &World, what: &str| {
        let now = channel_rev(w);
        assert!(now > last, "{what} moves the In-app row");
        last = now;
    };
    let Output::ChannelInAppSent { message_id, thread, .. } = w.ok(w.member(), say("Hi")).output else { panic!() };
    moved(&w, "the member's message");
    let sent = w.ok(
        World::agent(&thread),
        Command::ChannelSend(ChannelSend { channel: None, to: None, messages: vec!["Hello".into()], attachments: Vec::new(), reply_to: Some(message_id.clone()), choices: Vec::new() }),
    );
    let Output::ChannelSent { to, .. } = sent.output else { panic!() };
    // The ChannelSent event says what it answered.
    let sent_events = events(&w, &thread, EventKind::ChannelSent);
    assert_eq!(sent_events.last().unwrap().detail["reply_to"], message_id.as_str());
    let send_id = match &sent_events.last().unwrap().cause { Cause::Command { id } => id.clone(), Cause::Tick => panic!() };
    w.hub(Command::HubChannelDelivered(ChannelDelivered { channel: "In-app".into(), thread: Some(thread.clone()), send: send_id, sent: 1, to: Some(to), ids: vec!["inapp_out1".into()], previews: vec!["Hello".into()] })).unwrap();
    moved(&w, "what went out");
    let kept = events(&w, &thread, EventKind::ChannelInAppDelivered);
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].detail["ids"][0], "inapp_out1");
    assert_eq!(kept[0].detail["previews"][0], "Hello");
    w.ok(World::agent(&thread), Command::ChannelReact(ChannelReact { channel: None, to: None, emoji: "like".into(), message_id: Some(message_id.clone()) }));
    moved(&w, "the assistant's tapback");
    w.ok(World::agent(&thread), Command::ChannelEdit(ChannelEdit { message_id: "inapp_out1".into(), text: "Hello there".into(), choices: Vec::new() }));
    moved(&w, "an edit");
    w.ok(World::agent(&thread), Command::ChannelUnsend(ChannelUnsend { message_id: "inapp_out1".into() }));
    moved(&w, "an unsend");
    w.ok(w.member(), tap(&message_id, "laugh", false));
    moved(&w, "the member's tapback");
    // A thread's own change (its title) leaves the channel's row as it is.
    let before = channel_rev(&w);
    w.ok(w.member(), Command::ThreadRename(ThreadRename { thread: thread.clone(), title: "Renamed".into() }));
    assert_eq!(channel_rev(&w), before);
}

/// An In-app channel stays one, as it was added; no other is switched to it.
#[test]
fn an_update_never_makes_it_something_else_nor_another_channel_it() {
    let mut w = with_in_app();
    let update = |f: &dyn Fn(&mut ChannelUpdate)| {
        let mut u = ChannelUpdate { channel: "In-app".into(), settings: None, secrets: None, place: None, clear_place: false, assistant: None, own_address: None, member_address: None, setting_up: None, plugin: None };
        f(&mut u);
        Command::ChannelUpdate(u)
    };
    w.refused(w.member(), update(&|u| u.assistant = Some(false)));
    w.refused(w.member(), update(&|u| u.own_address = Some(ChannelAddress { kind: "user_id".into(), address: "x".into() })));
    w.refused(w.member(), update(&|u| u.member_address = Some(ChannelAddress { kind: "user_id".into(), address: "x".into() })));
    w.refused(w.member(), update(&|u| u.plugin = Some("dev.example.other".into())));
    // Its switches change as any channel's settings do.
    w.ok(w.member(), update(&|u| u.settings = Some(ChannelSettings::default())));
    // Another channel is never switched onto it.
    w.ok(w.member(), Command::ChannelAdd(ChannelAdd { name: "Other".into(), kind: "speaker".into(), ..ChannelAdd::default() }));
    let refused = w.refused(
        w.member(),
        Command::ChannelUpdate(ChannelUpdate { channel: "Other".into(), settings: None, secrets: None, place: None, clear_place: false, assistant: None, own_address: None, member_address: None, setting_up: None, plugin: Some(IN_APP_PLUGIN_ID.into()) }),
    );
    assert!(refused.to_string().contains("added as one"), "{refused}");
}

/// The member names `projects` in In-app's reach (a sealed one among them,
/// as he may): what the record keeps then.
fn reach_naming(w: &mut World, projects: Vec<ProjectId>) {
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::Channel { channel: "In-app".into() }, reach: Some(Reach { projects: ProjectReach::Only { projects }, ..Reach::everywhere() }), force: true }),
    );
}

fn to_member(channel: Option<&str>, words: &str) -> Command {
    Command::ChannelSend(ChannelSend { channel: channel.map(str::to_owned), to: Some("member".into()), messages: vec![words.into()], attachments: Vec::new(), reply_to: None, choices: Vec::new() })
}

/// n1 (Review 2b): the In-app chat is kept on the member's assistant thread,
/// outside every sealed compartment. Sealed work never writes there, even
/// when the member names its project in In-app's reach: a send (named or
/// not), a tapback, and a delivery told of all the same (sent before the
/// wall went up) leave the chat as it was, so neither the assistant thread
/// nor a push carries its words. Open work the reach names still writes.
#[test]
fn sealed_work_never_writes_on_the_in_app_chat_whatever_its_reach_names() {
    let mut w = with_in_app();
    let Output::ChannelInAppSent { message_id, thread: assistant, .. } = w.ok(w.member(), say("Hi")).output else { panic!() };
    let launch = w.project("Launch");
    let vault = w.project("Vault");
    let open = w.thread(Some(&launch), "plan");
    let secret = w.thread(Some(&vault), "audit");
    let sealed: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Sealed".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(sealed) }));
    reach_naming(&mut w, vec![launch.clone(), vault.clone()]);
    let kept = |w: &World| events(w, &assistant, EventKind::ChannelInAppDelivered).len();
    let before = (kept(&w), channel_rev(&w));

    // Named, or picked as his only assistant line: refused, naming no project.
    for named in [Some("In-app"), None] {
        let refused = w.refused(World::agent(&secret), to_member(named, "The audit found three gaps"));
        let said = refused.to_string();
        assert!(said.contains("sealed compartment") || said.contains("no assistant line this thread may write to"), "{named:?}: {said}");
        assert!(!said.contains("Vault"), "names no project: {said}");
    }
    let refused = w.refused(World::agent(&secret), Command::ChannelReact(ChannelReact { channel: Some("In-app".into()), to: Some("member".into()), emoji: "like".into(), message_id: Some(message_id.clone()) }));
    assert!(refused.to_string().contains("sealed compartment"), "{refused}");

    // One told of all the same is never copied to the chat.
    let to = ChannelAddress { kind: "user_id".into(), address: format!("member:{}", w.owner) };
    w.hub(Command::HubChannelDelivered(ChannelDelivered { channel: "In-app".into(), thread: Some(secret.clone()), send: "legacy-send".into(), sent: 1, to: Some(to), ids: vec!["inapp_legacy".into()], previews: vec!["The audit found three gaps".into()] })).unwrap();
    assert_eq!((kept(&w), channel_rev(&w)), before, "nothing of sealed work reaches the chat");
    assert!(events(&w, &secret, EventKind::ChannelInAppDelivered).is_empty());

    // m-3: its own message (noted sent, so `own_sent` passes) is neither edited nor taken back there: refused where
    // the change would be kept on the chat (`in_app::row_for`), before anything is kept.
    let refused = w.refused(World::agent(&secret), Command::ChannelEdit(ChannelEdit { message_id: "inapp_legacy".into(), text: "Four gaps".into(), choices: Vec::new() }));
    assert!(refused.to_string().contains("sealed compartment"), "edit: {refused}");
    let refused = w.refused(World::agent(&secret), Command::ChannelUnsend(ChannelUnsend { message_id: "inapp_legacy".into() }));
    assert!(refused.to_string().contains("sealed compartment"), "unsend: {refused}");
    assert!(events(&w, &assistant, EventKind::ChannelEdited).is_empty() && events(&w, &assistant, EventKind::ChannelUnsent).is_empty());
    assert_eq!((kept(&w), channel_rev(&w)), before);

    // m-3: a helper in no project, under the sealed thread (its root), is sealed work by that root: walled alike.
    // Started by the member, as the sealed-wall fixtures make one (`sealed_thing_walls.rs`): one the sealed thread
    // starts itself is put in its project.
    let mut create = new_thread(None, "helper");
    create.parent = Some(ThreadParent { thread: secret.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project, None, "the premise: no project of its own");
    let refused = w.refused(World::agent(&helper), to_member(Some("In-app"), "Audit notes"));
    assert!(refused.to_string().contains("sealed compartment"), "helper: {refused}");
    assert_eq!((kept(&w), channel_rev(&w)), before);

    // Open work the reach names writes as before.
    let sent = w.ok(World::agent(&open), to_member(Some("In-app"), "Launch is on track"));
    assert!(matches!(sent.output, Output::ChannelSent { .. }), "{:?}", sent.output);
}

/// n3 (Review 2b): a tapback the member puts on with `channel.react` itself
/// (not the chat's own `channel.in_app_react`) is kept as his, never drawn
/// as the assistant's; the assistant's own is kept as its.
#[test]
fn a_members_own_channel_react_is_kept_as_his() {
    let mut w = with_in_app();
    let Output::ChannelInAppSent { message_id, thread, .. } = w.ok(w.member(), say("Hi")).output else { panic!() };
    w.ok(w.member(), Command::ChannelReact(ChannelReact { channel: Some("In-app".into()), to: Some("member".into()), emoji: "love".into(), message_id: Some(message_id.clone()) }));
    w.ok(World::agent(&thread), Command::ChannelReact(ChannelReact { channel: None, to: None, emoji: "like".into(), message_id: Some(message_id) }));
    let by: Vec<(String, String)> = events(&w, &thread, EventKind::ChannelReacted)
        .iter()
        .map(|e| (e.detail["emoji"].as_str().unwrap_or_default().to_owned(), e.detail["by"].as_str().unwrap_or_default().to_owned()))
        .collect();
    assert_eq!(by, vec![("love".to_owned(), "member".to_owned()), ("like".to_owned(), "assistant".to_owned())]);
}

// ------------------------------------------------- the synced read mark

fn read_mark(w: &World) -> Option<Millis> {
    w.store.find::<Member>(w.owner.as_str()).unwrap().expect("the owner's row").in_app_read_at
}

fn mark(read_at: Millis) -> Command {
    Command::MemberMarkInAppRead(MemberMarkInAppRead { read_at })
}

/// The assistant's messages `ids` go out on the chat, as the hub says.
fn deliver(w: &mut World, ids: &[&str]) -> Applied {
    let thread = assistant_thread(w);
    let ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
    let delivered = ChannelDelivered { channel: "In-app".into(), thread: Some(thread), send: format!("send-{}", ids[0]), sent: ids.len() as u32, to: None, previews: ids.clone(), ids };
    w.hub(Command::HubChannelDelivered(delivered)).unwrap()
}

/// IM-1: the first delivery the mark sees sets it just before itself, so
/// the chat's older history never reads as unread; quietly (no event that
/// would take a notification away), and only the first.
#[test]
fn the_first_delivery_sets_the_read_mark_just_before_itself_quietly() {
    let mut w = with_in_app();
    assert_eq!(read_mark(&w), None, "never marked");
    w.pass(1_000);
    let first = deliver(&mut w, &["inapp_a"]);
    let seeded = w.now - 1;
    assert_eq!(read_mark(&w), Some(seeded));
    assert!(events_of(&first.events, EventKind::MemberInAppRead).is_empty(), "quietly");
    w.pass(1_000);
    deliver(&mut w, &["inapp_b"]);
    assert_eq!(read_mark(&w), Some(seeded), "only the first sets it");
}

/// IM-1: `member.mark_in_app_read` keeps the member's own mark, only ever
/// forward and never ahead of the hub's clock; told once (`member.in_app_read`).
#[test]
fn the_read_mark_only_moves_forward_and_never_past_now() {
    let mut w = with_in_app();
    let done = w.ok(w.member(), mark(START - 10));
    let told = events_of(&done.events, EventKind::MemberInAppRead);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].row.id, w.owner.to_string());
    assert_eq!(told[0].detail["read_at"], serde_json::json!(START - 10));
    assert_eq!(told[0].detail["member"], serde_json::json!(w.owner));
    assert_eq!(read_mark(&w), Some(START - 10));
    // The same again, or an older one (a slower device's): skipped.
    for again in [START - 10, START - 20] {
        let skipped = w.ok(w.member(), mark(again));
        assert!(matches!(skipped.output, Output::Skipped { .. }), "{again}: {:?}", skipped.output);
        assert!(skipped.events.is_empty());
        assert_eq!(read_mark(&w), Some(START - 10));
    }
    // A device's clock running fast: kept as now.
    w.pass(1_000);
    w.ok(w.member(), mark(w.now + 24 * HOUR));
    assert_eq!(read_mark(&w), Some(w.now));
    assert!(matches!(w.refused(w.member(), mark(-1)), Rejected::Invalid { .. }));
    // A thread never marks it, the assistant's least of all.
    let thread = assistant_thread(&w);
    w.pass(1_000);
    w.refused(World::agent(&thread), mark(w.now));
    assert!(pill_proto::human_only("member.mark_in_app_read"));
    assert!(!pill_proto::offered_to_threads("member.mark_in_app_read", Caller::Member));
    // Strict: nothing but `read_at`.
    let sent = serde_json::json!({ "name": "member.mark_in_app_read", "args": { "read_at": 1, "member": w.owner } });
    assert!(serde_json::from_value::<Command>(sent).is_err());
}

/// IM-1: the mark is kept on the member's own row and read back by every
/// device of his; a row an older hub wrote (none kept) reads as never
/// marked.
#[test]
fn the_read_mark_is_kept_on_the_members_row_and_older_rows_read_without_it() {
    let mut w = with_in_app();
    w.ok(w.member(), mark(START));
    let row: Member = w.store.find::<Member>(w.owner.as_str()).unwrap().unwrap();
    assert_eq!(row.in_app_read_at, Some(START));
    let wire = serde_json::to_value(&row).unwrap();
    assert_eq!(wire["in_app_read_at"], serde_json::json!(START));
    // An older row (none kept) reads as never marked.
    let mut older = wire.clone();
    older.as_object_mut().unwrap().remove("in_app_read_at");
    assert_eq!(serde_json::from_value::<Member>(older).unwrap().in_app_read_at, None);
}
