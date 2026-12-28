//! TP-3 (`architecture/mcp-tool-parity`, Wave 3): the member commands that
//! were his alone and are a thread's tools now, as the record holds them.
//!
//! - The owner's assistant's admin (`pill_proto::OWNER_ASSISTANT_COMMANDS`:
//!   `device.approve_pairing`, `device.deny_pairing`,
//!   `assistant.request.dismiss_match`) is taken from the member or
//!   `Workspace::assistant_thread` alone, as the owner; a project's worker,
//!   its Hive and a Home thread are refused (`NotAllowed`) before anything
//!   is read.
//! - A key set up by a thread (`api_provider.add`, `pill_router.connect`)
//!   is always asked of the member, its key named by a kept secret
//!   (`secret_ref`), or pasted by him in the ask's own `secret` part; never
//!   answered by his assistant thread.
//! - What interrupts him, his screens, his Inbox unread and a View deleted
//!   are asked of him on a turn that carries no word of his
//!   (`always_asked`), and applied as him on his direct word (owner rulings
//!   `minimal_floor` + `cross_scope_and_lineage`, `15a35edd89`); a key set
//!   up or a line's claim started is asked even then
//!   (`hard_floor_always_asked`).
//!
//! Run with `cargo test -p pill-record --test accounts tp3_owner_admin_and_key_setup::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const SENDBLUE: &str = "dev.pill.sendblue";

fn digest(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn workspace(w: &World) -> Workspace {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap()
}

/// The owner's assistant thread (made with his assistant channel), an
/// open project's worker and its Hive, and a Home thread.
struct Desk {
    w: World,
    mine: ThreadId,
    worker: ThreadId,
    hive: ThreadId,
    home: ThreadId,
}

fn desk() -> Desk {
    let mut w = World::new();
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
    let mine = workspace(&w).assistant_thread.expect("his assistant thread");
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print run");
    let hive = w.hive(&launch);
    let home = w.thread(None, "Setting up");
    Desk { w, mine, worker, hive, home }
}

/// A screen showing a fresh pairing link the owner made, waiting.
fn screen_waits(w: &mut World, n: u8) -> PairingId {
    w.hub(Command::HubConnectionFound(ConnectionFound { local: "http://127.0.0.1:7420".into(), ..Default::default() })).unwrap();
    let m = w.member();
    w.send(m, Command::DevicePairLink(DevicePairLink { via: Some(Via::Local), replaces: None, digest: digest(n) })).unwrap();
    let request: PairingId = IdGen::new().id(w.now);
    w.hub(Command::HubPairingRequested(PairingRequested {
        request: request.clone(),
        digest: digest(n),
        name: "Pixel 9".into(),
        os: "Android 17".into(),
        client: "Chrome".into(),
        public_key: digest(n.wrapping_add(0x40)),
        review: false,
    }))
    .unwrap();
    request
}

fn state_of(w: &World, id: &PairingId) -> PairingState {
    workspace(w).pairing_requests.into_iter().find(|r| &r.id == id).unwrap().state
}

fn not_allowed(refused: &Rejected) -> bool {
    matches!(refused, Rejected::NotAllowed { .. })
}

#[test]
fn only_the_owners_assistant_thread_lets_a_waiting_screen_in() {
    let Desk { mut w, mine, worker, hive, home } = desk();
    let request = screen_waits(&mut w, 0xa1);
    for thread in [&worker, &hive, &home] {
        let refused = w.refused(World::agent(thread), Command::DeviceApprovePairing(OnPairing { request: request.clone() }));
        assert!(not_allowed(&refused), "{refused:?}");
        let refused = w.refused(World::agent(thread), Command::DeviceDenyPairing(OnPairing { request: request.clone() }));
        assert!(not_allowed(&refused), "{refused:?}");
        assert_eq!(state_of(&w, &request), PairingState::Waiting, "nothing asked of the member, nothing done");
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "no thread's call became an ask");
    // The owner's own assistant thread approves it, as the owner who made
    // the link: one device, his.
    w.ok(World::agent(&mine), Command::DeviceApprovePairing(OnPairing { request: request.clone() }));
    assert_eq!(state_of(&w, &request), PairingState::Approved);
    let devices = w.store.all::<Device>().unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].member.as_ref(), Some(&w.owner));
}

#[test]
fn only_the_owners_assistant_thread_turns_a_waiting_screen_away() {
    let Desk { mut w, mine, worker, .. } = desk();
    let request = screen_waits(&mut w, 0xa2);
    let refused = w.refused(World::agent(&worker), Command::DeviceDenyPairing(OnPairing { request: request.clone() }));
    assert!(not_allowed(&refused), "{refused:?}");
    w.ok(World::agent(&mine), Command::DeviceDenyPairing(OnPairing { request: request.clone() }));
    assert_eq!(state_of(&w, &request), PairingState::Denied);
    assert!(w.store.all::<Device>().unwrap().is_empty());
}

/// Refused to every other thread before anything is read: a request that
/// is not there reads the same as one that is. The owner's assistant
/// thread passes the gate and is told the request is not there.
#[test]
fn only_the_owners_assistant_thread_says_a_stranger_is_not_who_a_pre_approval_names() {
    let Desk { mut w, mine, worker, hive, home } = desk();
    let ghost: RequestId = IdGen::new().id(w.now);
    for thread in [&worker, &hive, &home] {
        let refused = w.refused(World::agent(thread), Command::AssistantRequestDismissMatch(RequestDismissMatch { request: ghost.clone(), preapproval: None }));
        assert!(not_allowed(&refused), "{refused:?}");
    }
    let refused = w.refused(World::agent(&mine), Command::AssistantRequestDismissMatch(RequestDismissMatch { request: ghost, preapproval: None }));
    assert!(!not_allowed(&refused), "the owner's assistant passes the gate: {refused:?}");
}

fn raised(applied: &Applied) -> AskId {
    match &applied.output {
        Output::Raised { ask } => ask.id.clone(),
        other => panic!("not asked of the member: {other:?}"),
    }
}

fn setting_in(ask: &Ask) -> Command {
    ask.parts
        .iter()
        .find_map(|part| match &part.spec {
            PartSpec::Change { of: Some(ChangeOf::Setting { command }), .. } => Some((**command).clone()),
            _ => None,
        })
        .expect("a setting's change")
}

fn provider(name: &str, secret_ref: Option<&str>) -> Command {
    Command::ApiProviderAdd(ApiProviderAdd {
        name: name.into(),
        preset: ApiPreset::Custom,
        label: None,
        base_url: Some("https://router.example".into()),
        wire: Some(ApiWire::OpenaiCompatible),
        models: [("router-model".to_owned(), String::new())].into_iter().collect(),
        caps: Default::default(),
        harnesses: None,
        verify: true,
        credential: String::new(),
        key: None,
        secret_ref: secret_ref.map(str::to_owned),
    })
}

/// A provider a thread adds naming no kept secret: the member is asked
/// to paste its key in the ask itself, under a name made for it, which the
/// change names; never applied by the thread, even the owner's assistant
/// on his own turn, and never answered by that thread.
#[test]
fn a_threads_provider_asks_the_member_for_its_key_beside_the_change() {
    let Desk { mut w, mine, home, .. } = desk();
    let ask = raised(&w.ok(World::agent(&home), provider("Team Router", None)));
    let ask = w.ask(&ask);
    let Command::ApiProviderAdd(add) = setting_in(&ask) else { panic!("{:?}", setting_in(&ask)) };
    let staged = add.secret_ref.clone().expect("the change names the key it will be kept under");
    // Staged under the hub's own prefix, a name of this ask's alone.
    assert!(api::key_staging(&staged), "{staged}");
    assert!(add.key.is_none());
    let secret = ask.parts.iter().find_map(|part| match &part.spec {
        PartSpec::Secret { name, .. } => Some((name.clone(), part.required)),
        _ => None,
    });
    assert_eq!(secret, Some((staged.clone(), true)), "{:?}", ask.parts);
    assert!(!secret_name_reserved_here(&staged), "the record raises the part under it");
    // Another ask for the same provider name stages its key elsewhere.
    let again = raised(&w.ok(World::agent(&home), provider("team router", None)));
    let Command::ApiProviderAdd(other) = setting_in(&w.ask(&again)) else { unreachable!() };
    assert_ne!(other.secret_ref.as_deref(), Some(staged.as_str()), "two asks never share a staged key");
    // Named by a kept secret: only the change, no secret part.
    let ask = raised(&w.ok(World::agent(&home), provider("Other Router", Some("my-router-key"))));
    let ask = w.ask(&ask);
    assert!(!ask.parts.iter().any(|part| matches!(part.spec, PartSpec::Secret { .. })));
    let Command::ApiProviderAdd(add) = setting_in(&ask) else { unreachable!() };
    assert_eq!(add.secret_ref.as_deref(), Some("my-router-key"));
    // The owner's assistant thread neither applies nor answers it.
    let own = raised(&w.ok(World::agent(&mine), provider("Mine Router", Some("my-router-key"))));
    let change = w.ask(&own).parts.iter().find(|part| matches!(part.spec, PartSpec::Change { .. })).unwrap().id.clone();
    let answer = AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: own.clone(), part: change, value: AnswerValue::Yes, note: String::new(), through: "assistant".into(), expect_rev: None };
    let refused = w.refused(World::agent(&mine), Command::AskAnswer(answer));
    assert!(not_allowed(&refused), "{refused:?}");
    assert!(w.store.find::<Account>("Mine Router").unwrap().is_none());
}

/// What the member's yes would refuse is refused before any key is asked
/// for (Review 1 P1-1): a name taken, a custom provider with no address.
#[test]
fn a_threads_provider_that_cannot_be_added_asks_for_no_key() {
    let Desk { mut w, home, .. } = desk();
    w.account("Taken Router");
    let refused = w.refused(World::agent(&home), provider("Taken Router", None));
    assert!(matches!(refused, Rejected::Exists { .. }), "{refused:?}");
    let Command::ApiProviderAdd(mut nowhere) = provider("Nowhere", None) else { unreachable!() };
    nowhere.base_url = None;
    let refused = w.refused(World::agent(&home), Command::ApiProviderAdd(nowhere));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "no key asked for an add that cannot be made");
}

fn secret_name_reserved_here(name: &str) -> bool {
    pill_proto::ask::secret_name_reserved(name) || !pill_proto::ask::secret_name_ok(name)
}

/// What sets up a key, claims a line, interrupts the member, changes his
/// screens or deletes a View is asked of him by a thread whose turn carries
/// no word of his (here an idle Home thread). On his direct word see
/// `on_the_members_direct_word_tp3_settings_apply_but_the_hard_floor_is_asked`.
#[test]
fn the_unparked_member_settings_are_asked_of_the_member() {
    let Desk { mut w, home, .. } = desk();
    let device: DeviceId = IdGen::new().id(w.now);
    let page: SidebarPageId = IdGen::new().id(w.now);
    let asked = [
        Command::PillRouterConnect(PillRouterConnect { url: "https://router.example".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: Some("my-router-key".into()) }),
        Command::ChannelPairStart(OnChannel { channel: "iMessage".into() }),
        Command::MemberSetNotificationPrefs(serde_json::from_value(serde_json::json!({ "enabled": false })).unwrap()),
        Command::NotificationsTest(Default::default()),
        Command::MemberSetUiPrefs(serde_json::from_value(serde_json::json!({ "hide_settled_threads": true })).unwrap()),
    ];
    for command in asked {
        let name = command.name();
        let applied = w.send(World::agent(&home), command).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert!(matches!(applied.output, Output::Raised { .. }), "{name} is asked: {:?}", applied.output);
    }
    // Rows it names that are not there are refused, never asked about.
    for command in [
        Command::DeviceSetPushMeta(pill_proto::notifications::DeviceSetPushMeta { device, meta: None, enabled: Some(false), clear: false }),
        Command::SidebarPageDelete(SidebarPageOn { page }),
    ] {
        let name = command.name();
        match w.send(World::agent(&home), command) {
            Ok(applied) => assert!(matches!(applied.output, Output::Raised { .. }), "{name} is asked: {:?}", applied.output),
            Err(refused) => assert!(matches!(refused, Rejected::NotFound { .. } | Rejected::Invalid { .. }), "{name}: {refused:?}"),
        }
    }
}

fn answer_yes(ask: &AskId, part: &str) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.clone(), part: part.into(), value: AnswerValue::Yes, note: String::new(), through: "assistant".into(), expect_rev: None })
}

fn change_part(w: &World, ask: &AskId) -> String {
    w.ask(ask).parts.iter().find(|part| matches!(part.spec, PartSpec::Change { .. })).unwrap().id.clone()
}

/// A line's claim link and what may interrupt the member are his alone to
/// answer: the owner's assistant thread neither applies nor says yes to
/// them, even ones it asked for itself (Review 1 P1-3, P2-3).
#[test]
fn the_owners_assistant_never_says_yes_to_a_claim_or_what_interrupts_him() {
    let Desk { mut w, mine, .. } = desk();
    let project = w.project("Quiet hours");
    for command in [
        Command::ChannelPairStart(OnChannel { channel: "iMessage".into() }),
        Command::MemberSetNotificationPrefs(serde_json::from_value(serde_json::json!({ "enabled": false })).unwrap()),
        Command::ProjectSetNotifications(serde_json::from_value(serde_json::json!({ "project": project, "can_notify": true })).unwrap()),
    ] {
        let name = command.name();
        let ask = raised(&w.ok(World::agent(&mine), command));
        let part = change_part(&w, &ask);
        let refused = w.refused(World::agent(&mine), answer_yes(&ask, &part));
        assert!(not_allowed(&refused), "{name}: {refused:?}");
    }
}

/// The member's Inbox read up to a revision is his to clear: an idle
/// thread (no word of his) asks it of him; a push registration is never
/// asked for (Review 1 notes). On his direct word see
/// `on_the_members_direct_word_tp3_settings_apply_but_the_hard_floor_is_asked`.
#[test]
fn a_thread_neither_clears_the_inbox_unread_nor_asks_for_a_registration() {
    let Desk { mut w, home, .. } = desk();
    let seen = Command::MemberSeen(MemberSeen { list: SeenList::NeedsYou, rev: Revision(1) });
    let applied = w.ok(World::agent(&home), seen);
    assert!(matches!(applied.output, Output::Raised { .. }), "{:?}", applied.output);
    let device: DeviceId = IdGen::new().id(w.now);
    let meta = pill_proto::notifications::DevicePushMeta {
        provider: pill_proto::notifications::PushProvider::Apns,
        environment: pill_proto::notifications::PushEnvironment::Production,
        push_key_id: "0123456789abcdef".into(),
        registered_at: w.now,
        enabled: true,
    };
    let refused = w.refused(World::agent(&home), Command::DeviceSetPushMeta(pill_proto::notifications::DeviceSetPushMeta { device, meta: Some(meta), enabled: None, clear: false }));
    assert!(matches!(refused, Rejected::Invalid { .. } | Rejected::NotFound { .. }), "{refused:?}");
}

/// The member messages `thread` and the hub starts its turn: the thread
/// is on the member's own turn.
fn members_turn(w: &mut World, thread: &ThreadId, text: &str) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false }));
    on_members_turn(w, thread);
}

/// `thread` is running a turn the member's own message started.
fn on_members_turn(w: &World, thread: &ThreadId) {
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert!(matches!((&row.state, &row.turn, &row.turn_by), (ThreadState::Running, Some(_), Some(Actor::Member { .. }))), "not on the member's own turn: {row:?}");
}

fn owner(w: &World) -> Member {
    w.store.find::<Member>(w.owner.as_str()).unwrap().expect("the owner's row")
}

/// A Home thread the member messages applies his read marks and Home
/// order on his own turn, as him, each with its `SettingChanged` line
/// naming the thread and him (`TURN_APPLIES_AT_WORKSPACE`).
#[test]
fn on_the_members_own_turn_a_home_thread_applies_his_read_marks_and_order() {
    let Desk { mut w, home, .. } = desk();
    let other = w.thread(None, "Errands");
    members_turn(&mut w, &home, "Mark it all read and put Errands first");
    for command in [
        Command::MemberSeen(MemberSeen { list: SeenList::WhatChanged, rev: Revision(1) }),
        Command::MemberWhatsNewSeen(MemberWhatsNewSeen { version: "1.6.0".into() }),
        Command::ThreadSeen(ThreadSeen { thread: other.clone(), rev: Revision(1) }),
        Command::ThreadReorder(ThreadReorder { project: None, order: vec![other.clone(), home.clone()] }),
    ] {
        let name = command.name();
        assert!(pill_proto::turn_applies_at_workspace(name), "{name}");
        let applied = w.send(World::agent(&home), command).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert!(matches!(applied.output, Output::Done), "{name} on the member's own turn: {:?}", applied.output);
        let lines = events_of(&applied.events, EventKind::SettingChanged);
        assert_eq!(lines.len(), 1, "{name}: {:?}", applied.events);
        assert_eq!(lines[0].detail["command"], name);
        assert_eq!(lines[0].detail["thread"], serde_json::json!(home));
        assert_eq!(lines[0].detail["asked_by"], serde_json::json!(w.owner));
        on_members_turn(&w, &home);
    }
    assert_eq!(owner(&w).whats_new_seen.as_deref(), Some("1.6.0"));
    let rank = |id: &ThreadId| w.store.find::<Thread>(id.as_str()).unwrap().unwrap().rank;
    assert!(rank(&other).is_some() && rank(&other) < rank(&home), "the Home order as he said");
}

fn publish_home_view(w: &mut World, slug: &str, n: u64) -> SidebarPageId {
    let applied = w.ok(
        w.member(),
        Command::SidebarPageUpsert(SidebarPageUpsert {
            project: None,
            home: true,
            slug: Some(slug.into()),
            title: Some(slug.into()),
            icon: Some("kanban".into()),
            bundle_sha256: format!("sha256:{n:064x}"),
            ..Default::default()
        }),
    );
    match applied.output {
        Output::SidebarPage { id, .. } => id,
        other => panic!("{other:?}"),
    }
}

fn push_meta(at: Millis) -> pill_proto::notifications::DevicePushMeta {
    pill_proto::notifications::DevicePushMeta {
        provider: pill_proto::notifications::PushProvider::Apns,
        environment: pill_proto::notifications::PushEnvironment::Production,
        push_key_id: "0123456789abcdef".into(),
        registered_at: at,
        enabled: true,
    }
}

fn push(device: &DeviceId, meta: Option<pill_proto::notifications::DevicePushMeta>, enabled: Option<bool>, clear: bool) -> Command {
    Command::DeviceSetPushMeta(pill_proto::notifications::DeviceSetPushMeta { device: device.clone(), meta, enabled, clear })
}

/// Option (B), the owner's `minimal_floor` + `cross_scope_and_lineage`
/// rulings (`15a35edd89`): on a turn the member's own message started, a
/// Home thread applies his TP-3 settings at once as him, each with a
/// `SettingChanged` line saying so (`directed`, who asked, where, at what
/// depth); a push registration is still never the thread's to say, and a
/// key set up or a line's claim started is still asked
/// (`hard_floor_always_asked`). Once the turn ends, the same settings are
/// asked again (`always_asked`) and change nothing.
#[test]
fn on_the_members_direct_word_tp3_settings_apply_but_the_hard_floor_is_asked() {
    let Desk { mut w, home, .. } = desk();
    let atlas = w.project("Atlas");
    let device: DeviceId = made(&w.ok(w.member(), Command::DevicePair(serde_json::from_value(serde_json::json!({ "name": "A phone", "public_key": format!("sha256:{}", "ab".repeat(32)) })).unwrap())));
    w.hub(Command::HubDevicePush(pill_proto::notifications::DeviceSetPushMeta { device: device.clone(), meta: Some(push_meta(w.now)), enabled: None, clear: false })).unwrap();
    let view = publish_home_view(&mut w, "errands", 1);
    let kept_view = publish_home_view(&mut w, "notes", 2);
    let project_notifications = |w: &World| w.store.find::<Project>(atlas.as_str()).unwrap().unwrap().settings.notifications;
    let device_push = |w: &World| w.store.find::<Device>(device.as_str()).unwrap().unwrap().push;
    let view_there = |w: &World, id: &SidebarPageId| w.store.find::<SidebarPage>(id.as_str()).unwrap().is_some();
    let inbox_seen = |w: &World| w.store.find::<Seen>(&seen_key(&w.owner, &SeenList::NeedsYou.row())).unwrap().map(|seen| seen.seen_rev);
    let tests_asked = |applied: &Applied| events_of(&applied.events, EventKind::NotificationsTestAsked).len();
    assert_eq!(inbox_seen(&w), None);

    members_turn(&mut w, &home, "Turn my notifications off, tidy my screens and clear my Inbox");
    for command in [
        Command::MemberSeen(MemberSeen { list: SeenList::NeedsYou, rev: Revision(1) }),
        Command::MemberSetUiPrefs(serde_json::from_value(serde_json::json!({ "hide_settled_threads": true })).unwrap()),
        Command::MemberSetNotificationPrefs(serde_json::from_value(serde_json::json!({ "enabled": false })).unwrap()),
        Command::ProjectSetNotifications(serde_json::from_value(serde_json::json!({ "project": atlas, "can_notify": false })).unwrap()),
        Command::NotificationsTest(Default::default()),
        push(&device, None, Some(false), false),
        Command::SidebarPageDelete(SidebarPageOn { page: view.clone() }),
    ] {
        let name = command.name();
        assert!(!pill_proto::hard_floor_always_asked(&command), "{name}");
        let applied = w.send(World::agent(&home), command).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert!(matches!(applied.output, Output::Done), "{name} on the member's direct word: {:?}", applied.output);
        let lines = events_of(&applied.events, EventKind::SettingChanged);
        assert_eq!(lines.len(), 1, "{name}: {:?}", applied.events);
        let line = &lines[0].detail;
        assert_eq!(line["command"], name);
        assert_eq!(line["directed"], true, "{name}: {line}");
        assert_eq!(line["asked_by"], serde_json::json!(w.owner), "{name}");
        assert_eq!(line["thread"], serde_json::json!(home), "{name}");
        assert_eq!(line["root_thread"], serde_json::json!(home), "{name}");
        assert_eq!(line["lineage_depth"], 0, "{name}");
        if name == "notifications.test" {
            assert_eq!(tests_asked(&applied), 1, "a test sent on his word");
        }
        on_members_turn(&w, &home);
    }
    assert_eq!(inbox_seen(&w), Some(Revision(1)), "his Inbox read up to where he said");
    let me = owner(&w);
    assert!(me.ui_prefs.as_ref().is_some_and(|p| p.hide_settled_threads), "{:?}", me.ui_prefs);
    assert!(me.notification_prefs.as_ref().is_some_and(|p| !p.enabled), "{:?}", me.notification_prefs);
    assert!(project_notifications(&w).is_some_and(|n| !n.can_notify), "{:?}", project_notifications(&w));
    assert!(device_push(&w).is_some_and(|p| !p.enabled), "{:?}", device_push(&w));
    assert!(!view_there(&w, &view), "deleted on his word");
    // Cleared on his word too.
    let cleared = w.send(World::agent(&home), push(&device, None, None, true)).unwrap();
    assert!(matches!(cleared.output, Output::Done), "{:?}", cleared.output);
    assert_eq!(events_of(&cleared.events, EventKind::SettingChanged).len(), 1);
    assert_eq!(device_push(&w), None);

    // Still never the thread's: what a registration is.
    let refused = w.refused(World::agent(&home), push(&device, Some(push_meta(w.now)), None, false));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    // The hard floor: asked even on his direct word.
    for command in [
        provider("Router", Some("my-router-key")),
        Command::PillRouterConnect(PillRouterConnect { url: "https://router.example".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: Some("my-router-key".into()) }),
        Command::ChannelPairStart(OnChannel { channel: "iMessage".into() }),
    ] {
        let name = command.name();
        assert!(pill_proto::hard_floor_always_asked(&command), "{name}");
        let applied = w.send(World::agent(&home), command).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert!(matches!(applied.output, Output::Raised { .. }), "{name} on his direct word was done without asking: {:?}", applied.output);
        assert!(events_of(&applied.events, EventKind::SettingChanged).is_empty(), "{name}");
        on_members_turn(&w, &home);
    }

    // His turn over, his word goes with it: each is asked again, and
    // nothing changes.
    w.hub(Command::HubTurnEnded(OnThread { thread: home.clone() })).unwrap();
    w.hub(Command::HubDevicePush(pill_proto::notifications::DeviceSetPushMeta { device: device.clone(), meta: Some(push_meta(w.now)), enabled: None, clear: false })).unwrap();
    let before = (owner(&w), project_notifications(&w), device_push(&w));
    for command in [
        Command::MemberSeen(MemberSeen { list: SeenList::NeedsYou, rev: Revision(2) }),
        Command::MemberSetUiPrefs(serde_json::from_value(serde_json::json!({ "hide_settled_outcomes": true })).unwrap()),
        Command::MemberSetNotificationPrefs(serde_json::from_value(serde_json::json!({ "enabled": true })).unwrap()),
        Command::ProjectSetNotifications(serde_json::from_value(serde_json::json!({ "project": atlas, "can_notify": true })).unwrap()),
        Command::NotificationsTest(Default::default()),
        push(&device, None, Some(false), false),
        Command::SidebarPageDelete(SidebarPageOn { page: kept_view.clone() }),
    ] {
        let name = command.name();
        let applied = w.send(World::agent(&home), command).unwrap_or_else(|err| panic!("{name}: {err:?}"));
        assert!(matches!(applied.output, Output::Raised { .. }), "{name} off his turn was done without asking: {:?}", applied.output);
        assert!(events_of(&applied.events, EventKind::SettingChanged).is_empty(), "{name}");
        assert_eq!(tests_asked(&applied), 0, "{name}: no test sent on an ask alone");
    }
    assert_eq!(inbox_seen(&w), Some(Revision(1)), "his Inbox unread not cleared on an ask alone");
    let after = (owner(&w), project_notifications(&w), device_push(&w));
    assert_eq!(after.0.ui_prefs, before.0.ui_prefs, "his screens untouched");
    assert_eq!(after.0.notification_prefs, before.0.notification_prefs, "what interrupts him untouched");
    assert_eq!(after.1, before.1, "Atlas's *Can notify you* untouched");
    assert_eq!(after.2, before.2, "the registration untouched");
    assert!(view_there(&w, &kept_view), "a View is not deleted on an ask alone");
}

fn seal(w: &mut World, project: &ProjectId) {
    let compartment: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(serde_json::from_value(serde_json::json!({ "name": "Client", "sealed": true })).unwrap())));
    w.ok(w.member(), Command::ProjectSetCompartment(serde_json::from_value(serde_json::json!({ "project": project, "compartment": compartment })).unwrap()));
}

/// A sealed project's rule or View is, to an open thread, one not there:
/// neither marked nor deleted, nor asked about (Review 1 P2-4).
#[test]
fn a_sealed_projects_rule_or_view_reads_as_none_to_an_open_thread() {
    let Desk { mut w, home, worker, .. } = desk();
    let sealed = w.project("Client books");
    seal(&mut w, &sealed);
    let origin = Origin { member: w.owner.clone(), words: "Ask first".into(), at: w.now, said_in: None, thread: None };
    let rule: RuleId = made(&w.ok(
        w.member(),
        Command::RuleAdd(RuleAdd { id: None, scope: Scope::Project { project: sealed.clone() }, role: None, text: "Ask first".into(), origin: Some(origin), kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }),
    ));
    let page = match w
        .ok(
            w.member(),
            Command::SidebarPageUpsert(SidebarPageUpsert {
                project: Some(sealed.clone()),
                slug: Some("books".into()),
                title: Some("Books".into()),
                icon: Some("kanban".into()),
                bundle_sha256: format!("sha256:{:064x}", 7),
                ..Default::default()
            }),
        )
        .output
    {
        Output::SidebarPage { id, .. } => id,
        other => panic!("{other:?}"),
    };
    for thread in [&home, &worker] {
        let refused = w.refused(World::agent(thread), Command::RuleMark(RuleMark { rule: rule.clone(), seq: 1, wrong: true }));
        assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
        let refused = w.refused(World::agent(thread), Command::SidebarPageDelete(SidebarPageOn { page: page.clone() }));
        assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "nothing asked about a sealed row");
}

/// A rule marked wrong or right is asked of the member on any turn that
/// carries no direct word of his, even by a thread of the rule's own
/// project (TP-3 Review 2, ahead of Hive's lazy tools in TP-4). On his
/// direct word it is applied at once as him: `rule.mark` is not of the hard
/// floor (`15a35edd89`, owner ruling `minimal_floor`).
#[test]
fn a_rule_mark_is_asked_unless_on_the_members_direct_word() {
    let Desk { mut w, .. } = desk();
    let launch = w.project("Autumn launch");
    let worker = w.thread(Some(&launch), "Proofs");
    let origin = Origin { member: w.owner.clone(), words: "Proof twice".into(), at: w.now, said_in: None, thread: None };
    let rule: RuleId = made(&w.ok(
        w.member(),
        Command::RuleAdd(RuleAdd { id: None, scope: Scope::Project { project: launch.clone() }, role: None, text: "Proof twice".into(), origin: Some(origin), kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }),
    ));
    // Used once by the worker, so there is a use to mark.
    w.hub(Command::RuleUsed(RuleUsed { rule: rule.clone(), thread: Some(worker.clone()), item: None, thing: None, reason: None })).unwrap();
    let before = uses_of(&w, &rule);
    assert_eq!(before.len(), 1, "{before:?}");
    let seq = before[0].seq;
    let mark = || Command::RuleMark(RuleMark { rule: rule.clone(), seq, wrong: true });
    assert!(!pill_proto::hard_floor_always_asked(&mark()), "rule.mark is not of the hard floor");

    // Uninstructed: another agent's message starts the worker's turn.
    let peer = w.thread(Some(&launch), "Layouts");
    w.ok(World::agent(&peer), Command::ThreadSend(ThreadText { thread: worker.clone(), text: "Mark that rule wrong".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: worker.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started, "{worker} starts at once");
    taken(&mut w, &worker);
    let row = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap();
    assert!(row.state == ThreadState::Running && row.directed_by.is_none(), "{row:?}");
    let applied = w.send(World::agent(&worker), mark()).unwrap_or_else(|err| panic!("rule.mark: {err:?}"));
    assert!(matches!(applied.output, Output::Raised { .. }), "rule.mark is asked: {:?}", applied.output);
    assert_eq!(uses_of(&w, &rule), before, "the use was marked before the member said yes");
    w.hub(Command::HubTurnEnded(OnThread { thread: worker.clone() })).unwrap();

    // On the member's own message: his direct word, applied as him.
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: worker.clone(), text: "Mark that rule wrong".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.hub(Command::HubTurnWanted(TurnWanted { thread: worker.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap();
    taken(&mut w, &worker);
    let row = w.store.find::<Thread>(worker.as_str()).unwrap().unwrap();
    assert!(matches!((&row.state, &row.turn_by), (ThreadState::Running, Some(Actor::Member { .. }))) && row.directed_by.is_some(), "{row:?}");
    let applied = w.send(World::agent(&worker), mark()).unwrap_or_else(|err| panic!("rule.mark: {err:?}"));
    assert!(!matches!(applied.output, Output::Raised { .. }), "rule.mark on his direct word is applied: {:?}", applied.output);
    assert_ne!(uses_of(&w, &rule), before, "the use is marked as him");
}

/// The message heading `thread`'s queue, taken by its running turn (its
/// node has it): no later turn takes it again.
fn taken(w: &mut World, thread: &ThreadId) {
    if let Some(head) = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().queued.first().map(|m| m.id.clone()) {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: head })).unwrap();
    }
}

fn uses_of(w: &World, rule: &RuleId) -> Vec<RuleUse> {
    w.store.all::<RuleUse>().unwrap().into_iter().filter(|used| &used.rule == rule).collect()
}
