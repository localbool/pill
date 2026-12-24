//! A project's places: an ordered list for tasks, one for jobs, a placement
//! rule that is never empty, and where its new discussions with Hive run
//! (its discussion target, beside the target its tasks run on).
//!
//! Run with `cargo test -p pill-record --test places project_places::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::vm::*;
use pill_proto::*;

fn project_row(w: &World, id: &ProjectId) -> Project {
    w.store.find::<Project>(id.as_str()).unwrap().unwrap()
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// A row kept before tasks and discussions were placed apart reads its
/// `thread_places` as the places for tasks, and is written back as
/// `task_places`.
#[test]
fn a_kept_projects_thread_places_are_its_places_for_tasks() {
    let old = serde_json::json!({
        "thread_places": [{ "place": "plc_01JD0000000000000000000001", "on": true }],
        "job_places": [{ "place": "plc_01JD0000000000000000000002", "on": false }],
        "placement_rule": ""
    });
    let settings: ProjectSettings = serde_json::from_value(old).unwrap();
    assert_eq!(settings.task_places.len(), 1);
    assert_eq!(settings.thread_places(), settings.task_places.as_slice());
    assert_eq!(settings.job_places.len(), 1);
    let back = serde_json::to_value(&settings).unwrap();
    assert!(back.get("task_places").is_some(), "{back}");
    assert!(back.get("thread_places").is_none(), "{back}");

    // A command sends the places for tasks as `tasks` or, as before, `threads`.
    for key in ["tasks", "threads"] {
        let a: ProjectSetPlaces = serde_json::from_value(serde_json::json!({
            "project": "prj_01JD0000000000000000000001",
            key: [{ "place": "plc_01JD0000000000000000000001", "on": true }]
        }))
        .unwrap();
        assert_eq!(a.threads.map(|t| t.len()), Some(1), "{key}");
    }
}

/// With no rule of the owner's, the rule in force is the default one for
/// tasks and for jobs; the owner's own replaces it, and clearing it brings
/// the default back.
#[test]
fn the_placement_rule_is_never_empty() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let rule = project_row(&w, &launch).settings.placement_rule_or_default();
    assert!(rule.contains(DEFAULT_TASK_RULE), "{rule}");
    assert!(rule.contains(DEFAULT_JOB_RULE), "{rule}");
    assert!(DEFAULT_TASK_RULE.contains("prefer a sandbox"));
    assert!(DEFAULT_JOB_RULE.contains("cloud sandbox"));
    assert!(!DEFAULT_JOB_RULE.to_lowercase().contains("job server"));

    w.ok(
        w.member(),
        Command::ProjectSetRule(ProjectSetRule {
            project: launch.clone(),
            text: "Builds on the CI server.".into(),
        }),
    );
    assert_eq!(project_row(&w, &launch).settings.placement_rule_or_default(), "Builds on the CI server.");
    w.ok(
        w.member(),
        Command::ProjectSetRule(ProjectSetRule {
            project: launch.clone(),
            text: "  ".into(),
        }),
    );
    assert!(project_row(&w, &launch).settings.placement_rule_or_default().contains(DEFAULT_TASK_RULE));
}

fn digest(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn pair(w: &mut World, name: &str, n: u8) -> NodeId {
    made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: name.into(), public_key: digest(n) })))
}

/// The node says its machine runs an Isolated VM.
fn vm_ready(w: &mut World, node: &NodeId) {
    let report = VmReport { available: true, reason: None, driver: VmDriverKind::VirtualizationFramework, settings: VmSettings::default(), active: Vec::new() };
    w.hub(Command::HubNodeVmReported(NodeVmReported { node: node.clone(), report })).unwrap();
}

fn target(text: String) -> ExecTarget {
    text.parse().unwrap()
}

fn discussion_target(project: &ProjectId, t: Option<ExecTarget>) -> Command {
    Command::ProjectSetDiscussionTarget(ProjectSetDiscussionTarget { project: project.clone(), target: t })
}

fn project_target(project: &ProjectId, t: Option<ExecTarget>) -> Command {
    Command::ProjectSetTarget(ProjectSetTarget { project: project.clone(), target: t })
}

fn target_of(w: &World, thread: &ThreadId) -> Option<ExecTarget> {
    thread_row(w, thread).target
}

/// A member's new discussion with Hive runs where the project's new
/// discussions do; one that names a target runs there; `anywhere` runs
/// where the tasks do; a task's thread is no discussion. Cleared, new
/// discussions run where the tasks do again.
#[test]
fn new_discussions_run_at_the_projects_discussion_target() {
    let mut w = World::new();
    let mac = pair(&mut w, "MacBook Pro", 1);
    let vps = pair(&mut w, "Hetzner CPX41", 2);
    vm_ready(&mut w, &mac);
    let launch = w.project("Spring launch");
    w.ok(w.member(), project_target(&launch, Some(target(format!("node:{vps}")))));

    // None set: a discussion runs where the tasks do (its project's target).
    let before = w.discussion(&launch, "Before");
    assert_eq!(target_of(&w, &before), None, "inherits the project's");

    let set = w.ok(w.member(), discussion_target(&launch, Some(target(format!("vm:{mac}")))));
    assert_eq!(events_of(&set.events, EventKind::ProjectDiscussionTargetSet).len(), 1);
    let row = project_row(&w, &launch);
    assert_eq!(row.discussion_target, Some(target(format!("vm:{mac}"))));
    assert_eq!(row.target, Some(target(format!("node:{vps}"))), "the tasks' target is kept");
    assert!(matches!(w.ok(w.member(), discussion_target(&launch, Some(target(format!("vm:{mac}"))))).output, Output::Skipped { .. }));

    let talk = w.discussion(&launch, "Plan the launch");
    assert_eq!(target_of(&w, &talk), Some(target(format!("vm:{mac}"))));

    // Named at the start, its own target wins.
    let mut named = new_thread(Some(&launch), "On the VPS");
    named.target = Some(target(format!("node:{vps}")));
    let named: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(named)));
    assert_eq!(target_of(&w, &named), Some(target(format!("node:{vps}"))));

    // Asked for the tasks' (the member's explicit default): no target of its own.
    let mut tasks = new_thread(Some(&launch), "Where the tasks run");
    tasks.anywhere = true;
    let tasks: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(tasks)));
    assert_eq!(target_of(&w, &tasks), None);

    // A discussion started with Discuss runs there too.
    let started: ThreadId = made(&w.ok(
        w.member(),
        Command::DiscussionCreate(DiscussionCreate { project: launch.clone(), title: "A new role".into(), first_message: "A reviewer for payments.".into(), from_thread: None, mentions: Vec::new() }),
    ));
    assert_eq!(target_of(&w, &started), Some(target(format!("vm:{mac}"))));

    // A task's thread, in another role, is no discussion.
    let task = w.thread(Some(&launch), "The figures");
    assert_eq!(target_of(&w, &task), None);

    // Cleared: new discussions run where the tasks do again.
    w.ok(w.member(), discussion_target(&launch, None));
    assert_eq!(project_row(&w, &launch).discussion_target, None);
    let after = w.discussion(&launch, "After");
    assert_eq!(target_of(&w, &after), None);

    // A target that is not there is refused, and only the member sets it:
    // a thread's call on a turn the hub started is asked of the member.
    let stranger = NodeId::parse("nod_01JD00000000000000000000ZZ").unwrap();
    assert!(w.refused(w.member(), discussion_target(&launch, Some(target(format!("node:{stranger}"))))).to_string().contains("no such node"));
    w.hub(Command::HubSteerFolded(SteerFolded::plain(after.clone(), "Run discussions in the VM".into(), Actor::Hub, Vec::new(), None))).unwrap();
    w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: after.clone(), person_waiting: true, move_up_only_if_queued: false }));
    let asked = w.ok(World::agent(&after), discussion_target(&launch, Some(target(format!("vm:{mac}")))));
    assert!(matches!(asked.output, Output::Raised { .. }), "{:?}", asked.output);
    let Output::Raised { ask } = &asked.output else { unreachable!() };
    assert_eq!(ask.title, "Change where new discussions in Spring launch run");
    assert_eq!(project_row(&w, &launch).discussion_target, None, "asked, not applied");
}

/// `anywhere` goes with neither `place` nor `target`.
#[test]
fn anywhere_with_a_place_or_a_target_is_refused() {
    let mut w = World::new();
    let mac = pair(&mut w, "MacBook Pro", 1);
    let sandbox = w.place("A sandbox", 2);
    let launch = w.project("Spring launch");
    let mut with_target = new_thread(Some(&launch), "Both");
    with_target.anywhere = true;
    with_target.target = Some(target(format!("node:{mac}")));
    let refused = w.refused(w.member(), Command::ThreadCreate(with_target));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused}");
    assert!(refused.to_string().contains("anywhere"), "{refused}");
    let mut with_place = new_thread(Some(&launch), "Both");
    with_place.anywhere = true;
    with_place.place = Some(sandbox);
    let refused = w.refused(w.member(), Command::ThreadCreate(with_place));
    assert!(refused.to_string().contains("anywhere"), "{refused}");
    // Left out, it is false, and false is not written.
    let a: ThreadCreate = serde_json::from_value(serde_json::json!({ "project": launch, "title": "x" })).unwrap();
    assert!(!a.anywhere);
    assert!(serde_json::to_value(&a).unwrap().get("anywhere").is_none());
}

/// A thread that runs isolated never gets out of it through the project's
/// discussion target or `anywhere`: one that is not isolating is passed
/// over, and its new discussion runs where it does. An isolating one is
/// taken, and a thread that is not isolated takes whatever is set.
#[test]
fn an_isolated_starter_never_leaves_isolation_for_a_discussion() {
    let mut w = World::new();
    let mac = pair(&mut w, "MacBook Pro", 1);
    let vps = pair(&mut w, "Hetzner CPX41", 2);
    vm_ready(&mut w, &mac);
    vm_ready(&mut w, &vps);
    let launch = w.project("Spring launch");
    w.ok(w.member(), discussion_target(&launch, Some(target(format!("node:{mac}")))));

    // A discussion that runs in the Mac's VM starts another (Hive's role).
    let hive = w.project_role(&launch, ProjectRole::Hive);
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let in_hive = |title: &str| {
        let mut thread = new_thread(Some(&launch), title);
        thread.role = Some(hive.clone());
        thread
    };
    let sealed = w.discussion(&launch, "Sealed");
    w.ok(w.member(), Command::ThreadSetTarget(ThreadSetTarget { thread: sealed.clone(), target: Some(target(format!("vm:{mac}"))), continue_with: None }));
    let next: ThreadId = made(&w.ok(World::agent(&sealed), Command::ThreadCreate(in_hive("Next"))));
    assert_eq!(target_of(&w, &next), Some(target(format!("vm:{mac}"))), "not the machine the project's discussions use");
    // One it starts naming no role is a task, in the Workhorse role: it
    // stays in the Mac's VM too, never at the discussion target.
    let task: ThreadId = made(&w.ok(World::agent(&sealed), Command::ThreadCreate(new_thread(Some(&launch), "A task"))));
    assert_eq!(w.store.find::<Thread>(task.as_str()).unwrap().unwrap().role, Some(workhorse));
    assert_eq!(target_of(&w, &task), Some(target(format!("vm:{mac}"))), "a task stays isolated");
    let mut anywhere = in_hive("Anywhere");
    anywhere.anywhere = true;
    let anywhere: ThreadId = made(&w.ok(World::agent(&sealed), Command::ThreadCreate(anywhere)));
    assert_eq!(target_of(&w, &anywhere), Some(target(format!("vm:{mac}"))), "anywhere keeps it isolated");
    // Through Discuss the discussion is not its starter's, and still stays in
    // its VM: never at the discussion target, nor where the project's tasks
    // or the workspace's runs start, which may be the machine itself.
    let discussed: ThreadId = made(&w.ok(
        World::agent(&sealed),
        Command::DiscussionCreate(DiscussionCreate { project: launch.clone(), title: "From the sealed one".into(), first_message: "Look at this.".into(), from_thread: None, mentions: Vec::new() }),
    ));
    assert_eq!(target_of(&w, &discussed), Some(target(format!("vm:{mac}"))), "not the machine the project's discussions use");
    // From a thread that is not isolated, Discuss takes the discussion target.
    let talker = w.discussion(&launch, "Talker");
    let discussed_open: ThreadId = made(&w.ok(
        World::agent(&talker),
        Command::DiscussionCreate(DiscussionCreate { project: launch.clone(), title: "From the open one".into(), first_message: "Look at this.".into(), from_thread: None, mentions: Vec::new() }),
    ));
    assert_eq!(target_of(&w, &discussed_open), Some(target(format!("node:{mac}"))));

    // An isolating discussion target is taken.
    w.ok(w.member(), discussion_target(&launch, Some(target(format!("vm:{vps}")))));
    let in_vps: ThreadId = made(&w.ok(World::agent(&sealed), Command::ThreadCreate(in_hive("In the VPS's VM"))));
    assert_eq!(target_of(&w, &in_vps), Some(target(format!("vm:{vps}"))));

    // A thread that is not isolated takes the machine one.
    w.ok(w.member(), discussion_target(&launch, Some(target(format!("node:{mac}")))));
    let open = w.discussion(&launch, "Open");
    let from_open: ThreadId = made(&w.ok(World::agent(&open), Command::ThreadCreate(in_hive("From the open one"))));
    assert_eq!(target_of(&w, &from_open), Some(target(format!("node:{mac}"))));
}

/// Fail loudly (ask_01MADF84P7EJ1W4EV8CRV08C9A): a discussion target that
/// can no longer take a run (its VM turned off, its node revoked, its
/// provider removed, or it no longer reaches the project) is kept as the
/// member chose it, never cleared to where the tasks run. A new discussion
/// is refused with the reason and where it is set, until the member chooses
/// again; one asked for the tasks' place (`anywhere`) still starts.
#[test]
fn a_gone_discussion_target_is_kept_and_refuses_new_discussions() {
    let mut w = World::new();
    let mac = pair(&mut w, "MacBook Pro", 1);
    let vps = pair(&mut w, "Hetzner CPX41", 2);
    vm_ready(&mut w, &mac);
    let launch = w.project("Spring launch");
    let other = w.project("Autumn launch");
    let refused_discussion = |w: &mut World, project: &ProjectId| w.refused(w.member(), Command::ThreadCreate(new_thread(Some(project), "A new discussion"))).to_string();

    // The VM turned off.
    w.ok(w.member(), discussion_target(&launch, Some(target(format!("vm:{mac}")))));
    w.ok(w.member(), discussion_target(&other, Some(target(format!("node:{mac}")))));
    let off = w.ok(w.member(), Command::NodeVmConfigure(NodeVmConfigure { node: mac.clone(), enabled: Some(false), idle_sleep_ms: None, memory_mb: None, max_vms: None, cpus: None, network: None }));
    assert!(events_of(&off.events, EventKind::ProjectDiscussionTargetSet).is_empty(), "never cleared by itself");
    assert_eq!(project_row(&w, &launch).discussion_target, Some(target(format!("vm:{mac}"))));
    assert_eq!(project_row(&w, &other).discussion_target, Some(target(format!("node:{mac}"))), "the machine itself still runs");
    let why = refused_discussion(&mut w, &launch);
    assert!(why.contains("Spring launch's new discussions") && why.contains("Isolated VM is off"), "{why}");
    // The tasks' place, asked for, still starts.
    let mut tasks = new_thread(Some(&launch), "Where the tasks run");
    tasks.anywhere = true;
    let tasks: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(tasks)));
    assert_eq!(target_of(&w, &tasks), None);

    // The node revoked.
    let revoked = w.ok(w.member(), Command::NodeRevoke(OnNode { node: mac.clone() }));
    assert!(events_of(&revoked.events, EventKind::ProjectDiscussionTargetSet).is_empty(), "never cleared by itself");
    assert_eq!(project_row(&w, &other).discussion_target, Some(target(format!("node:{mac}"))));
    let why = refused_discussion(&mut w, &other);
    assert!(why.contains("Autumn launch's new discussions") && why.contains("revoked"), "{why}");

    // The provider removed.
    w.ok(w.member(), Command::SandboxProviderAdd(SandboxProviderAdd { kind: SandboxKind::Integrated, plugin: "boat.dev".into(), name: None, credential: Some("boat-api-key".into()), fields: None, capabilities: None, key: None, setup_url: None, tier: None, use_for_heavy_jobs: false }));
    let boat = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
    w.ok(w.member(), discussion_target(&launch, Some(ExecTarget::Sandbox { provider: boat.clone() })));
    w.ok(w.member(), Command::SandboxProviderRemove(OnSandboxProvider { provider: boat.clone() }));
    assert_eq!(project_row(&w, &launch).discussion_target, Some(ExecTarget::Sandbox { provider: boat }));
    let why = refused_discussion(&mut w, &launch);
    assert!(why.contains("no such sandbox provider"), "{why}");

    // No longer reaching: the project sealed into a compartment the VPS (no
    // place) does not reach. Kept, and refused rather than passed over.
    vm_ready(&mut w, &vps);
    w.ok(w.member(), discussion_target(&launch, Some(target(format!("vm:{vps}")))));
    let client: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client".into(), sealed: false })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: launch.clone(), compartment: Some(client.clone()) }));
    w.ok(w.member(), Command::CompartmentUpdate(CompartmentUpdate { compartment: client, name: None, sealed: Some(true) }));
    let why = refused_discussion(&mut w, &launch);
    assert!(why.contains("does not reach"), "{why}");

    // The member chooses again: cleared, they run where the tasks do.
    w.ok(w.member(), discussion_target(&launch, None));
    let after = w.discussion(&launch, "After choosing again");
    assert_eq!(target_of(&w, &after), None);
}

/// The setting for where a project's threads run lists the command that
/// sets where its discussions run, so a client and an agent find it with
/// the others.
#[test]
fn the_target_setting_names_the_discussion_target_command() {
    let setting = pill_proto::settings::settings().into_iter().find(|s| s.name == "Where its threads run").unwrap();
    assert!(setting.commands.contains(&"project.set_target"));
    assert!(setting.commands.contains(&"project.set_discussion_target"));
    assert!(COMMAND_NAMES.contains(&"project.set_discussion_target"));
    assert!(!COMMAND_NAMES.contains(&"project.set_discussion_place"));
}
