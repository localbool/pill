//! Token Efficiency Fix 3: a role's context window cap and cold-boundary
//! compaction threshold, a `thread.compact` that says what to keep, and
//! the hub's word that a thread's context was compacted.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn update(role: &RoleId) -> RoleUpdate {
    RoleUpdate {
        stuck_if_silent: None,
        role: role.clone(),
        name: None,
        model: None,
        harness: None,
        effort: None,
        fallbacks: None,
        picks_up: None,
        may_decide: None,
        may_use: None,
        drafts_outward: None,
        asks_first: None,
        at_once: None,
        compact: None,
        text: None,
        clear: Vec::new(),
        auto_dispatch: None,
        reads_only: None,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    }
}

fn create(project: &ProjectId, name: &str) -> RoleCreate {
    RoleCreate {
        stuck_if_silent: None,
        id: None,
        scope: Scope::Project { project: project.clone() },
        name: name.into(),
        model: None,
        harness: None,
        effort: None,
        fallbacks: Vec::new(),
        picks_up: PicksUp::default(),
        may_decide: Vec::new(),
        may_use: MayUse::default(),
        drafts_outward: false,
        asks_first: None,
        at_once: None,
        compact: Compact::default(),
        text: String::new(),
        auto_dispatch: None,
        reads_only: false,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    }
}

fn role_row(w: &World, role: &RoleId) -> Role {
    w.store.find::<Role>(role.as_str()).unwrap().unwrap()
}

fn thread_row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted {
        thread: thread.clone(),
        person_waiting: false,
        move_up_only_if_queued: false,
    })
}

/// A project with a place to run, and a thread in it that has run one
/// turn, its context `used` of 200k as its last progress said.
fn ran(w: &mut World, used: u64) -> (ProjectId, ThreadId) {
    let office = w.place("The office machine", 1);
    let launch = w.project("Spring launch");
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: launch.clone(),
            threads: Some(vec![PlaceSwitch { place: office, on: true }]),
            jobs: None,
            job_box: None,
        }),
    );
    let draft = w.thread(Some(&launch), "Draft the release");
    w.hub(wants(&draft)).unwrap();
    let turn = thread_row(w, &draft).turn.unwrap();
    w.hub(Command::HubProgress(TurnProgress {
        thread: draft.clone(),
        turn: turn.clone(),
        last_seq: 4,
        last_line: Some("Drafting".into()),
        last_at: Some(w.now),
        context: Some(ContextUse { used, limit: 200_000, compacts_at: None }),
    }))
    .unwrap();
    w.hub(Command::HubTurnEnd(TurnEnd { thread: draft.clone(), turn: Some(turn), how: HowEnded::Completed, reason: None })).unwrap();
    (launch, draft)
}

#[test]
fn a_roles_context_window_is_the_members_alone() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);

    // Hive may not cap it: asked of the member, left as it was.
    let mut cap = update(&workhorse);
    cap.context_window = Some(ContextWindow::Cap200k);
    w.role_change_asked(&hive, cap.clone());
    assert_eq!(role_row(&w, &workhorse).context_window, None);

    // The member may, and it is said in the role's event.
    let applied = w.ok(w.member(), Command::RoleUpdate(cap.clone()));
    assert_eq!(role_row(&w, &workhorse).context_window, Some(ContextWindow::Cap200k));
    let said = &events_of(&applied.events, EventKind::RoleUpdated)[0].detail;
    assert_eq!(said["context_window"], "200k");
    assert!(said["was_context_window"].is_null());
    // Set and emptied at once: refused.
    let mut both = cap.clone();
    both.clear = vec![RoleField::ContextWindow];
    assert!(matches!(w.refused(w.member(), Command::RoleUpdate(both)), Rejected::Invalid { .. }));
    // Nor may Hive empty it; the member may: the harness's own again.
    let mut empty = update(&workhorse);
    empty.clear = vec![RoleField::ContextWindow];
    w.role_change_asked(&hive, empty.clone());
    assert_eq!(role_row(&w, &workhorse).context_window, Some(ContextWindow::Cap200k));
    w.ok(w.member(), Command::RoleUpdate(empty));
    assert_eq!(role_row(&w, &workhorse).context_window, None);

    // A new role: the member's alone to cap too.
    let mut capped = create(&launch, "Reader");
    capped.context_window = Some(ContextWindow::Cap200k);
    assert!(matches!(w.refused(World::agent(&hive), Command::RoleCreate(capped.clone())), Rejected::MembersOnly { .. }));
    let made_by_member: RoleId = made(&w.ok(w.member(), Command::RoleCreate(capped)));
    assert_eq!(role_row(&w, &made_by_member).context_window, Some(ContextWindow::Cap200k));
}

#[test]
fn a_cold_boundary_threshold_is_at_least_ten_thousand_tokens_and_hive_may_set_it() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);

    for tokens in [0, 1, 9_999] {
        let mut low = update(&workhorse);
        low.auto_compact_cold_over = Some(tokens);
        let refused = w.refused(w.member(), Command::RoleUpdate(low));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{tokens}: {refused:?}");
        assert!(refused.to_string().contains("auto_compact_cold_over"), "{refused}");
        let mut low = create(&launch, &format!("Low {tokens}"));
        low.auto_compact_cold_over = Some(tokens);
        assert!(matches!(w.refused(w.member(), Command::RoleCreate(low)), Rejected::Invalid { .. }));
    }
    assert_eq!(role_row(&w, &workhorse).auto_compact_cold_over, None);

    // Hive sets it: not the member's alone, as how the role compacts is not.
    let mut cold = update(&workhorse);
    cold.auto_compact_cold_over = Some(AUTO_COMPACT_COLD_OVER_MIN);
    let applied = w.ok(World::agent(&hive), Command::RoleUpdate(cold.clone()));
    assert!(matches!(applied.output, Output::Done), "{:?}", applied.output);
    assert_eq!(role_row(&w, &workhorse).auto_compact_cold_over, Some(10_000));
    let said = &events_of(&applied.events, EventKind::RoleUpdated)[0].detail;
    assert_eq!(said["auto_compact_cold_over"], 10_000);

    let mut both = cold.clone();
    both.clear = vec![RoleField::AutoCompactColdOver];
    assert!(matches!(w.refused(w.member(), Command::RoleUpdate(both)), Rejected::Invalid { .. }));
    let mut never = update(&workhorse);
    never.clear = vec![RoleField::AutoCompactColdOver];
    w.ok(World::agent(&hive), Command::RoleUpdate(never));
    assert_eq!(role_row(&w, &workhorse).auto_compact_cold_over, None);

    let mut made_cold = create(&launch, "Cold");
    made_cold.auto_compact_cold_over = Some(120_000);
    let role: RoleId = made(&w.ok(World::agent(&hive), Command::RoleCreate(made_cold)));
    assert_eq!(role_row(&w, &role).auto_compact_cold_over, Some(120_000));
}

/// `auto_rotate_over`: unset by default, at least thirty thousand tokens,
/// set and cleared by Hive as how the role compacts is, and said in the
/// role's event.
#[test]
fn a_quiet_rotation_threshold_is_at_least_thirty_thousand_tokens_and_off_by_default() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    assert!(w.store.all::<Role>().unwrap().iter().all(|role| role.auto_rotate_over.is_none()), "no role rotates by context unasked");
    assert!(serde_json::to_value(role_row(&w, &workhorse)).unwrap().get("auto_rotate_over").is_none(), "unset, nothing said");

    for tokens in [0, 29_999] {
        let mut low = update(&workhorse);
        low.auto_rotate_over = Some(tokens);
        let refused = w.refused(w.member(), Command::RoleUpdate(low));
        assert!(matches!(refused, Rejected::Invalid { .. }) && refused.to_string().contains("auto_rotate_over"), "{tokens}: {refused:?}");
        let mut low = create(&launch, &format!("Low {tokens}"));
        low.auto_rotate_over = Some(tokens);
        assert!(matches!(w.refused(w.member(), Command::RoleCreate(low)), Rejected::Invalid { .. }));
    }

    let mut set = update(&workhorse);
    set.auto_rotate_over = Some(AUTO_ROTATE_OVER_MIN);
    let applied = w.ok(World::agent(&hive), Command::RoleUpdate(set.clone()));
    assert_eq!(role_row(&w, &workhorse).auto_rotate_over, Some(30_000));
    assert_eq!(events_of(&applied.events, EventKind::RoleUpdated)[0].detail["auto_rotate_over"], 30_000);

    let mut both = set;
    both.clear = vec![RoleField::AutoRotateOver];
    assert!(matches!(w.refused(w.member(), Command::RoleUpdate(both)), Rejected::Invalid { .. }));
    let never: RoleUpdate = serde_json::from_value(serde_json::json!({ "role": workhorse, "clear": ["auto_rotate_over"] })).unwrap();
    w.ok(World::agent(&hive), Command::RoleUpdate(never));
    assert_eq!(role_row(&w, &workhorse).auto_rotate_over, None);

    let mut made_so = create(&launch, "Long runner");
    made_so.auto_rotate_over = Some(200_000);
    let role: RoleId = made(&w.ok(World::agent(&hive), Command::RoleCreate(made_so)));
    assert_eq!(role_row(&w, &role).auto_rotate_over, Some(200_000));
}

#[test]
fn older_rows_and_payloads_read_as_before() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let row = role_row(&w, &workhorse);
    let said = serde_json::to_value(&row).unwrap();
    assert!(said.get("context_window").is_none() && said.get("auto_compact_cold_over").is_none(), "unset, nothing said: {said}");
    let back: Role = serde_json::from_value(said).unwrap();
    assert_eq!((back.context_window, back.auto_compact_cold_over), (None, None));

    let mut set = row.clone();
    set.context_window = Some(ContextWindow::Cap200k);
    set.auto_compact_cold_over = Some(50_000);
    let said = serde_json::to_value(&set).unwrap();
    assert_eq!((said["context_window"].as_str(), said["auto_compact_cold_over"].as_u64()), (Some("200k"), Some(50_000)));
    assert_eq!(serde_json::from_value::<Role>(said).unwrap(), set);

    let thread = w.thread(Some(&launch), "Draft");
    let legacy: Command = serde_json::from_value(serde_json::json!({ "name": "thread.compact", "args": { "thread": thread } })).unwrap();
    assert_eq!(legacy, Command::ThreadCompact(ThreadCompact { thread, handoff: None }));
}

#[test]
fn a_compaction_asked_says_what_it_must_keep() {
    let mut w = World::new();
    let (_, draft) = ran(&mut w, 150_000);
    let compact = |handoff: Option<&str>| Command::ThreadCompact(ThreadCompact { thread: draft.clone(), handoff: handoff.map(str::to_owned) });

    let asked = w.ok(World::agent(&draft), compact(Some("  Decisions: ship Friday. Branch wip/x, base..head abc..def.  ")));
    let told = events_of(&asked.events, EventKind::ThreadCompactAsked);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].detail["handoff"], "Decisions: ship Friday. Branch wip/x, base..head abc..def.");

    for said in [None, Some(""), Some("   \n ")] {
        let asked = w.ok(World::agent(&draft), compact(said));
        let told = events_of(&asked.events, EventKind::ThreadCompactAsked);
        assert!(told[0].detail.get("handoff").is_none(), "{said:?}: {}", told[0].detail);
    }

    let long = "k".repeat(8_193);
    let refused = w.refused(World::agent(&draft), compact(Some(&long)));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    w.ok(World::agent(&draft), compact(Some(&"k".repeat(8_192))));

    // Another thread may not ask at all: told so before anything of what
    // it said is judged, its handoff's size included.
    let other = w.thread(None, "Someone else");
    let refused = w.refused(World::agent(&other), compact(Some(&long)));
    assert!(!matches!(refused, Rejected::Invalid { .. }), "whose it is first, never its size: {refused:?}");
}

#[test]
fn a_compaction_the_hub_heard_of_is_said_once_and_leaves_its_context_used() {
    let mut w = World::new();
    let (_, draft) = ran(&mut w, 150_000);
    assert_eq!(thread_row(&w, &draft).context.as_ref().map(|c| c.used), Some(150_000));
    let compacted = Command::HubThreadCompacted(HubThreadCompacted {
        thread: draft.clone(),
        seq: 9,
        before_tokens: Some(150_000),
        after_tokens: Some(18_000),
        trigger: Some("manual".into()),
        at: w.now,
    });

    // Only the hub says so.
    assert!(w.send(w.member(), compacted.clone()).is_err());

    let envelope = Envelope::new(format!("compacted:{draft}:9"), Actor::Hub, compacted.clone());
    let first = w.store.apply(&envelope, w.now).unwrap();
    assert!(!first.replayed);
    let told = events_of(&first.events, EventKind::ThreadCompacted);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].detail, serde_json::json!({ "seq": 9, "before_tokens": 150_000, "after_tokens": 18_000, "trigger": "manual" }));
    let context = thread_row(&w, &draft).context.unwrap();
    assert_eq!((context.used, context.limit), (18_000, 200_000));

    // Said again under the same id (the runner told twice): nothing more.
    let again = w.store.apply(&envelope, w.now).unwrap();
    assert!(again.replayed);
    let events = w.store.events_since(first.revision).unwrap();
    assert!(events_of(&events, EventKind::ThreadCompacted).is_empty(), "no second event");
    assert_eq!(thread_row(&w, &draft).context.unwrap().used, 18_000);
}
