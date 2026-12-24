//! A notice stays in the compartment it came from.
//!
//! A standing approval's use is told in the project it was used in, and to
//! the thread that used it, so a sealed project's use is never told
//! outside it. A notice a sealed project's thread posts, unowned or
//! pointing elsewhere, never sets off a routine outside that project.
//!
//! Run with `cargo test -p pill-record --test board sealed_notice_reach::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn seal(w: &mut World, project: &ProjectId) -> CompartmentId {
    seal_in(w, project, "Vault")
}

/// Seals `project` in a sealed compartment of its own, named `name`.
fn seal_in(w: &mut World, project: &ProjectId, name: &str) -> CompartmentId {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault.clone()) }));
    vault
}

// ------------------------------------------------------------- rule.used

/// A standing approval, told after each use.
fn told_approval(w: &mut World, scope: Scope, text: &str) -> RuleId {
    let owner = w.owner.clone();
    let add = RuleAdd {
        id: None,
        scope,
        role: None,
        text: text.into(),
        origin: Some(Origin { member: owner, words: text.into(), at: w.now, said_in: None, thread: None }),
        kind: RuleKind::Standing {
            standing: Standing { gate: "outside".into(), limits: Limits::default(), per_thing: false, never: Vec::new(), notice_after_use: true },
        },
        private: false,
        answers: Vec::new(),
        replaces: Vec::new(),
    };
    made(&w.ok(w.member(), Command::RuleAdd(add)))
}

fn use_rule(w: &mut World, rule: &RuleId, thread: Option<&ThreadId>) {
    w.ok(Actor::Hub, Command::RuleUsed(RuleUsed { rule: rule.clone(), thread: thread.cloned(), item: None, thing: None, reason: None }));
}

/// The one notice told of a rule's use.
fn use_notice(w: &World, rule: &RuleId) -> Notice {
    let prefix = format!("rule-use:{rule}:");
    let mut told: Vec<Notice> = w.store.all::<Notice>().unwrap().into_iter().filter(|n| n.key.as_deref().is_some_and(|k| k.starts_with(&prefix))).collect();
    assert_eq!(told.len(), 1, "one notice of {rule}'s use: {told:?}");
    let notice = told.pop().unwrap();
    // The hub's, for the member: listed in the Inbox and never aged.
    assert_eq!((&notice.from, notice.for_member), (&Actor::Hub, true), "{notice:?}");
    notice
}

#[test]
fn a_standing_approvals_use_is_told_only_inside_the_project_it_was_used_in() {
    let mut w = World::new();
    let client = w.project("Client A");
    seal(&mut w, &client);
    let launch = w.project("Spring launch");
    let counsel = w.thread(Some(&client), "Clause 9");
    let writer = w.thread(Some(&launch), "The announcement");

    // The sealed project's own approval: told in it, to the thread.
    let in_client = told_approval(&mut w, Scope::Project { project: client.clone() }, "Corrected copies go to the client without an ask.");
    use_rule(&mut w, &in_client, Some(&counsel));
    let notice = use_notice(&w, &in_client);
    assert_eq!((notice.project.as_ref(), notice.thread.as_ref()), (Some(&client), Some(&counsel)));

    // The workspace's approval used by the sealed project's thread: told
    // in the sealed project too, never outside it.
    let everywhere = told_approval(&mut w, Scope::Workspace, "Typo fixes go out without an ask.");
    use_rule(&mut w, &everywhere, Some(&counsel));
    let notice = use_notice(&w, &everywhere);
    assert_eq!((notice.project.as_ref(), notice.thread.as_ref()), (Some(&client), Some(&counsel)));

    // An open project's use is told in that project, as before.
    let open = told_approval(&mut w, Scope::Workspace, "Release notes go out without an ask.");
    use_rule(&mut w, &open, Some(&writer));
    let notice = use_notice(&w, &open);
    assert_eq!((notice.project.as_ref(), notice.thread.as_ref()), (Some(&launch), Some(&writer)));

    // A use by no thread, of a rule outside every project: told to all.
    let unplaced = told_approval(&mut w, Scope::Workspace, "Receipts are filed without an ask.");
    use_rule(&mut w, &unplaced, None);
    let notice = use_notice(&w, &unplaced);
    assert_eq!((notice.project, notice.thread), (None, None));
}

// ------------------------------------------------------- notice.posted

fn on_notice(w: &mut World, scope: Scope, name: &str) -> RoutineId {
    on_event(w, scope, "notice.posted", name)
}

fn on_event(w: &mut World, scope: Scope, event: &str, name: &str) -> RoutineId {
    let when = RoutineWhen::On { event: event.into(), filter: None, debounce_ms: Some(1_000), coalesce: true };
    let create = RoutineCreate { id: None, scope, name: name.into(), note: String::new(), reads: None, when, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    made(&w.ok(w.member(), Command::RoutineCreate(create)))
}

fn post(w: &mut World, by: Actor, project: Option<&ProjectId>, thread: Option<&ThreadId>) -> u64 {
    let posted = w.ok(by, Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: "Something happened.".into(), key: None, project: project.cloned(), thread: thread.cloned(), supersedes: Vec::new() }));
    posted.events.iter().find(|e| e.kind == EventKind::NoticePosted).expect("notice.posted").seq
}

fn set_off(w: &mut World, routine: &RoutineId, seq: u64) -> Result<Applied, Rejected> {
    set_off_by(w, routine, "notice.posted", seq)
}

fn set_off_by(w: &mut World, routine: &RoutineId, event: &str, seq: u64) -> Result<Applied, Rejected> {
    w.hub(Command::HubRoutineTriggerEvent(RoutineTriggerEvent {
        routine: routine.clone(),
        event: event.into(),
        payload: None,
        cause: Some(seq),
        origin_is_routine: false,
        channel: None,
        labels: Vec::new(),
        state: None,
        actor_kind: None,
    }))
}

fn refused(w: &mut World, routine: &RoutineId, seq: u64) {
    let refused = set_off(w, routine, seq);
    out_of_reach(&refused, seq, "notice.posted");
}

/// `result` is the refusal of event `seq` as out of the routine's reach
/// (`event_in_reach`), never some other `Invalid`.
fn out_of_reach(result: &Result<Applied, Rejected>, seq: u64, what: &str) {
    let expected = format!("no event {seq} is in the record");
    assert!(matches!(result, Err(Rejected::Invalid { reason }) if *reason == expected), "{what}: want `{expected}`, got {result:?}");
}

fn runs(w: &mut World, routine: &RoutineId, seq: u64) {
    let ran = set_off(w, routine, seq).expect("the event sets it off");
    assert!(matches!(ran.output, Output::Created { .. }), "{:?}", ran.output);
}

#[test]
fn a_sealed_threads_notice_never_sets_off_a_routine_outside_its_project() {
    let mut w = World::new();
    let client = w.project("Client A");
    seal(&mut w, &client);
    let launch = w.project("Spring launch");
    let secret = w.thread(Some(&client), "Secret work");
    let writer = w.thread(Some(&launch), "The announcement");

    // Unowned: no project, no thread, only its poster.
    let unowned = post(&mut w, World::agent(&secret), None, None);
    // Pointed at an open project, or at an open project's thread: refused
    // as no such row before anything is posted (strict two-way walls,
    // `#7457` Lead 3 / `#7504` m4), so there is no event to set anything off.
    let notices = w.store.all::<Notice>().unwrap().len();
    let at_launch = w.refused(World::agent(&secret), Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: "Something happened.".into(), key: None, project: Some(launch.clone()), thread: None, supersedes: Vec::new() }));
    assert!(matches!(&at_launch, Rejected::NotFound { row } if row.kind == RowKind::Project && row.id == launch.as_str()), "{at_launch:?}");
    let at_writer = w.refused(World::agent(&secret), Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: "Something happened.".into(), key: None, project: None, thread: Some(writer.clone()), supersedes: Vec::new() }));
    assert!(matches!(&at_writer, Rejected::NotFound { row } if row.kind == RowKind::Thread && row.id == writer.as_str()), "{at_writer:?}");
    assert_eq!(w.store.all::<Notice>().unwrap().len(), notices, "nothing was posted");

    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let elsewhere = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    refused(&mut w, &everywhere, unowned);
    refused(&mut w, &elsewhere, unowned);
    // Its own project's routine sees what stays inside it.
    let inside = on_notice(&mut w, Scope::Project { project: client.clone() }, "Client");
    runs(&mut w, &inside, unowned);
}

#[test]
fn an_open_notice_still_sets_off_the_routines_that_see_it() {
    let mut w = World::new();
    let client = w.project("Client A");
    seal(&mut w, &client);
    let launch = w.project("Spring launch");
    let writer = w.thread(Some(&launch), "The announcement");
    let loose = w.thread(None, "Errands");

    // An open project's thread, unowned: its project's routine and the
    // workspace's, never a sealed project's.
    let by_writer = post(&mut w, World::agent(&writer), None, None);
    let sealed = on_notice(&mut w, Scope::Project { project: client.clone() }, "Client");
    refused(&mut w, &sealed, by_writer);
    let launch_routine = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    runs(&mut w, &launch_routine, by_writer);
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    runs(&mut w, &everywhere, by_writer);

    // A thread outside every project, and a member: anyone may see it.
    let by_loose = post(&mut w, World::agent(&loose), None, None);
    let member = w.member();
    let by_member = post(&mut w, member.clone(), None, None);
    for (name, seq) in [("Loose", by_loose), ("Member", by_member)] {
        let anywhere = on_notice(&mut w, Scope::Workspace, name);
        runs(&mut w, &anywhere, seq);
    }
    // A member's notice pointed at the sealed project stays inside it.
    let into_client = post(&mut w, member, Some(&client), None);
    let outside = on_notice(&mut w, Scope::Workspace, "Outside");
    refused(&mut w, &outside, into_client);
    let client_again = on_notice(&mut w, Scope::Project { project: client.clone() }, "Client again");
    runs(&mut w, &client_again, into_client);
}

// ------------------------------------------------- failing closed (Step 4)

/// The seq of the one `notice.posted` a command made.
fn notice_posted(applied: &Applied) -> u64 {
    let posted = events_of(&applied.events, EventKind::NoticePosted);
    assert_eq!(posted.len(), 1, "one notice posted: {:?}", applied.events);
    posted[0].seq
}

/// The one notice a command posted.
fn notice_of(w: &World, applied: &Applied) -> Notice {
    let posted = events_of(&applied.events, EventKind::NoticePosted);
    assert_eq!(posted.len(), 1, "one notice posted: {:?}", applied.events);
    w.store.find::<Notice>(posted[0].row.id.as_str()).unwrap().expect("the notice")
}

#[test]
fn a_notice_whose_poster_is_gone_sets_off_no_routine() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let writer = w.thread(Some(&launch), "The announcement");
    let unowned = post(&mut w, World::agent(&writer), None, None);
    let aimed = post(&mut w, World::agent(&writer), Some(&launch), None);
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: writer.clone() }.into()));
    assert!(w.store.find::<Thread>(writer.as_str()).unwrap().is_none(), "the poster is gone");
    // Its own open project's routine and the workspace's: neither, since
    // a poster that is gone cannot be placed.
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let own = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    // Both invariant 9 (`cause_of` fails closed as `NotAllowed` on a removed
    // actor thread) and `event_in_reach` (`whose_row`, whose poster side
    // fails closed as `Invalid`) refuse any notice whose poster thread is gone.
    for seq in [unowned, aimed] {
        for routine in [&everywhere, &own] {
            let err = set_off(&mut w, routine, seq);
            assert!(matches!(err, Err(Rejected::Invalid { .. } | Rejected::NotAllowed { .. })), "{err:?}");
        }
    }
}

// The channel setup the assistant and channel tests use: the built-in
// iMessage line, the member's own, with his assistant on it.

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
}

fn received(from: &str, text: &str) -> Command {
    Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", from), text, 1))
}

fn landed(applied: &Applied) -> ThreadId {
    events_of(&applied.events, EventKind::ChannelReceived)[0].detail["thread"].as_str().unwrap().parse().unwrap()
}

/// The member's own assistant, opened by his first message on his line.
fn owners_assistant(w: &mut World) -> ThreadId {
    w.hub(received(OWNER_PHONE, "hi")).unwrap();
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

fn dana(w: &mut World) -> ContactId {
    made(&w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: "Dana".into(),
            addresses: vec![Address { channel: "iMessage".into(), address: "+1 555 0123".into(), kind: Some("phone".into()) }],
            place: None,
            projects: Vec::new(),
        }),
    ))
}

#[test]
fn the_owners_assistant_or_a_contacts_conversation_sets_off_no_routine_by_a_notice() {
    let mut w = World::new();
    imessage(&mut w);
    let launch = w.project("Spring launch");
    let assistant = owners_assistant(&mut w);
    dana(&mut w);
    let theirs = landed(&w.hub(received("+1 555 0123", "Hi, it's Dana")).unwrap());
    let row = w.store.find::<Thread>(theirs.as_str()).unwrap().unwrap();
    assert!(matches!(row.origin, ThreadOrigin::Channel { .. }), "her own conversation: {:?}", row.origin);

    let notice = |project: Option<&ProjectId>| Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: "Something happened.".into(), key: None, project: project.cloned(), thread: None, supersedes: Vec::new() });

    // A contact's conversation posts no notice at all: it fails closed at
    // the door, so nothing of theirs can set a routine off.
    assert!(row.contact_conversation(), "a contact's own conversation");
    for project in [None, Some(&launch)] {
        let no = w.refused(World::agent(&theirs), notice(project));
        assert!(matches!(no, Rejected::NotAllowed { .. }), "{no}");
    }

    // The member's own assistant posts them, unowned or aimed at an open
    // project: kept apart either way, so no routine is set off.
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let in_launch = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    for project in [None, Some(&launch)] {
        let posted = w.ok(World::agent(&assistant), notice(project));
        let seq = notice_posted(&posted);
        refused(&mut w, &everywhere, seq);
        refused(&mut w, &in_launch, seq);
    }
}

#[test]
fn a_use_on_a_sealed_projects_item_is_told_in_that_project_whoever_used_it() {
    let mut w = World::new();
    let client = w.project("Client A");
    seal(&mut w, &client);
    let launch = w.project("Spring launch");
    let writer = w.thread(Some(&launch), "The announcement");
    let outcome = w.outcome(&client, "Audit");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Secret work"));
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let elsewhere = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");

    // The workspace's approval used on the sealed project's item, by no
    // thread and by an open project's thread: the item's project wins.
    for (text, thread) in [("Receipts are filed without an ask.", None), ("Typo fixes go out without an ask.", Some(&writer))] {
        let rule = told_approval(&mut w, Scope::Workspace, text);
        let used = w.ok(Actor::Hub, Command::RuleUsed(RuleUsed { rule: rule.clone(), thread: thread.cloned(), item: Some(item.clone()), thing: None, reason: None }));
        let notice = notice_of(&w, &used);
        assert_eq!((notice.project.as_ref(), notice.thread.as_ref()), (Some(&client), thread), "{text}");
        let seq = notice_posted(&used);
        refused(&mut w, &everywhere, seq);
        refused(&mut w, &elsewhere, seq);
    }
}

#[test]
fn a_standing_approvals_use_on_a_send_stays_with_the_thread_that_sent() {
    let mut w = World::new();
    imessage(&mut w);
    let client = w.project("Client A");
    let vault = seal(&mut w, &client);
    // The member lets his line reach the sealed client's work.
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Channel { channel: "iMessage".into() },
            reach: Some(Reach { projects: ProjectReach::Compartments { compartments: vec![vault] }, ..Reach::everywhere() }),
            force: false,
        }),
    );
    let launch = w.project("Spring launch");
    // A workspace role is open work's alone (`#7648` L4): the sealed
    // client's counsel drafts outward in a role of its own project.
    let press = w.role("press", |role| {
        role.drafts_outward = true;
        role.scope = Scope::Project { project: client.clone() };
    });
    let counsel = w.thread_in(&client, &press, "Clause 9");
    let assistant = owners_assistant(&mut w);
    dana(&mut w);
    told_approval(&mut w, Scope::Workspace, "Writing outside is fine.");
    let send = |text: &str| {
        Command::ChannelSend(ChannelSend { channel: None, to: Some("Dana".into()), messages: vec![text.into()], attachments: Vec::new(), reply_to: None, choices: Vec::new() })
    };
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let elsewhere = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");

    // The sealed project's thread sends by the standing approval: the
    // notice is the project's and the thread's, posted by the hub (the
    // record writes it), so the thread that sent can neither withdraw it
    // nor supersede it away.
    let went = w.ok(World::agent(&counsel), send("The draft is ready."));
    assert!(matches!(went.output, Output::ChannelSent { .. }), "{:?}", went.output);
    assert_eq!(events_of(&went.events, EventKind::RuleUsed).len(), 1, "sent by the standing approval");
    let notice = notice_of(&w, &went);
    assert_eq!((notice.project.as_ref(), notice.thread.as_ref(), &notice.from), (Some(&client), Some(&counsel), &Actor::Hub));
    assert!(notice.for_member, "the member's, in the Inbox: {notice:?}");
    let withdrawn = w.refused(World::agent(&counsel), Command::NoticeWithdraw(NoticeWithdraw { notice: notice.id.clone(), note: "sent already".into() }));
    assert!(matches!(withdrawn, Rejected::NotAllowed { .. }), "{withdrawn:?}");
    let superseding = Command::NoticePost(NoticePost { deliverables: Vec::new(), links: Vec::new(), id: None, text: "The draft went out.".into(), key: None, project: None, thread: None, supersedes: vec![notice.id.clone()] });
    let superseded = w.refused(World::agent(&counsel), superseding);
    assert!(matches!(superseded, Rejected::NotAllowed { .. }), "{superseded:?}");
    assert!(!w.store.find::<Notice>(notice.id.as_str()).unwrap().unwrap().past, "still in the Inbox");
    let seq = notice_posted(&went);
    refused(&mut w, &everywhere, seq);
    refused(&mut w, &elsewhere, seq);
    let inside = on_notice(&mut w, Scope::Project { project: client.clone() }, "Client");
    runs(&mut w, &inside, seq);

    // The member's assistant sends by it too: its notice is the hub's,
    // about the assistant thread, kept apart, and sets off no routine.
    w.pass(60_000);
    let went = w.ok(World::agent(&assistant), send("Are you free on Friday?"));
    assert!(matches!(went.output, Output::ChannelSent { .. }), "{:?}", went.output);
    let notice = notice_of(&w, &went);
    assert_eq!((notice.project.as_ref(), notice.thread.as_ref()), (None, Some(&assistant)));
    assert_eq!((&notice.from, notice.for_member), (&Actor::Hub, true), "{notice:?}");
    let seq = notice_posted(&went);
    refused(&mut w, &everywhere, seq);
    refused(&mut w, &elsewhere, seq);
}

// ------------------------------------- helpers outside projects (#7504 L2)
//
// A helper with no project of its own is placed by its lineage, never by
// its own empty project: under a sealed ancestor it is that compartment's
// work, and across a sealed wall it is kept apart, so it never reads as
// work outside every project, which open routines alone may see.

/// A helper of `parent`, started by the member, in `project` or outside
/// any. One in a project is a discussion with its Hive role, so a test
/// makes that project's Hive (`World::hive`) before it.
fn helper_of(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// A routine on `notice.posted` made only to be run once, by `seq`.
fn runs_once(w: &mut World, scope: Scope, name: &str, seq: u64) {
    let routine = on_notice(w, scope, name);
    runs(w, &routine, seq);
}

/// Two sealed compartments (Client A's and Client B's) and an open project.
struct Walls {
    client_a: ProjectId,
    client_b: ProjectId,
    launch: ProjectId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    seal_in(w, &client_a, "Vault A");
    let client_b = w.project("Client B");
    seal_in(w, &client_b, "Vault B");
    let launch = w.project("Spring launch");
    Walls { client_a, client_b, launch }
}

#[test]
fn a_projectless_helper_under_a_sealed_root_never_sets_off_a_routine_outside_its_project() {
    let mut w = World::new();
    // Client A is sealed only after its helper has pointed notices at open
    // work, so they are a sealed poster's notices about open work (as a hub
    // holds from before a wall was two-way, where such a post is refused).
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    seal_in(&mut w, &client_b, "Vault B");
    let launch = w.project("Spring launch");
    let root = w.thread(Some(&client_a), "Client A audit");
    let writer = w.thread(Some(&launch), "The announcement");
    let helper = helper_of(&mut w, &root, None, "Ledger helper");
    assert_eq!(w.store.find::<Thread>(helper.as_str()).unwrap().unwrap().project, None, "the premise: no project of its own");

    let at_launch = post(&mut w, World::agent(&helper), Some(&launch), None);
    let at_writer = post(&mut w, World::agent(&helper), None, Some(&writer));
    seal_in(&mut w, &client_a, "Vault A");
    let unowned = post(&mut w, World::agent(&helper), None, None);
    let to_self = post(&mut w, World::agent(&helper), None, Some(&helper));

    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let elsewhere = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    let other_vault = on_notice(&mut w, Scope::Project { project: client_b.clone() }, "Client B");
    for seq in [unowned, to_self, at_launch, at_writer] {
        refused(&mut w, &everywhere, seq);
        refused(&mut w, &elsewhere, seq);
        refused(&mut w, &other_vault, seq);
    }
    // Its sealed root's project sees what stays inside it, never what
    // points outside it.
    let inside = on_notice(&mut w, Scope::Project { project: client_a.clone() }, "Client A");
    refused(&mut w, &inside, at_launch);
    refused(&mut w, &inside, at_writer);
    runs_once(&mut w, Scope::Project { project: client_a.clone() }, "Client A, unowned", unowned);
    runs_once(&mut w, Scope::Project { project: client_a.clone() }, "Client A, to itself", to_self);
}

#[test]
fn a_projectless_helper_two_deep_or_under_a_sealed_middle_stays_in_its_compartment() {
    let mut w = World::new();
    let Walls { client_a, client_b, launch } = walls(&mut w);
    let _hive = w.hive(&client_a);
    let root = w.thread(Some(&client_a), "Client A audit");

    // Two helpers deep, neither in a project: the sealed root still places it.
    let first = helper_of(&mut w, &root, None, "First helper");
    let second = helper_of(&mut w, &first, None, "Second helper");
    let deep = post(&mut w, World::agent(&second), None, None);
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let elsewhere = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    let other_vault = on_notice(&mut w, Scope::Project { project: client_b.clone() }, "Client B");
    for routine in [&everywhere, &elsewhere, &other_vault] {
        refused(&mut w, routine, deep);
    }
    runs_once(&mut w, Scope::Project { project: client_a.clone() }, "Client A, two deep", deep);

    // A sealed middle under a Home root: the helper below it is the sealed
    // project's work, not the Home root's.
    let home = w.thread(None, "Setting up");
    let middle = helper_of(&mut w, &home, Some(&client_a), "Sealed middle");
    let below = helper_of(&mut w, &middle, None, "Below the middle");
    let under_home = post(&mut w, World::agent(&below), None, None);
    refused(&mut w, &everywhere, under_home);
    refused(&mut w, &elsewhere, under_home);
    runs_once(&mut w, Scope::Project { project: client_a.clone() }, "Client A, under Home", under_home);
}

#[test]
fn a_projectless_helper_under_two_projects_of_one_vault_is_its_nearest_projects_work() {
    let mut w = World::new();
    // Two projects sealed in the same vault: A2 at the root, A1 in the
    // middle, and a helper outside projects below. It is A1's work alone.
    let a1 = w.project("Client A, tax");
    let a2 = w.project("Client A, audit");
    let vault = seal_in(&mut w, &a2, "Vault A");
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: a1.clone(), compartment: Some(vault) }));
    // Every thread before any routine runs (`World::hive`).
    let _hive = w.hive(&a1);
    let root = w.thread(Some(&a2), "Audit");
    let middle = helper_of(&mut w, &root, Some(&a1), "Tax middle");
    let helper = helper_of(&mut w, &middle, None, "Below the middle");
    let seq = post(&mut w, World::agent(&helper), None, None);

    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let root_project = on_notice(&mut w, Scope::Project { project: a2.clone() }, "A2");
    refused(&mut w, &everywhere, seq);
    refused(&mut w, &root_project, seq);
    runs_once(&mut w, Scope::Project { project: a1.clone() }, "A1", seq);
}

#[test]
fn a_projectless_helper_across_a_sealed_wall_sets_off_no_routine_at_all() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let _hive = w.hive(&client_a);
    let open_root = w.thread(Some(&launch), "Print quotes");
    // A sealed middle under an open root, and a helper outside projects
    // below it: it straddles the wall.
    let middle = helper_of(&mut w, &open_root, Some(&client_a), "Sealed middle");
    let straddler = helper_of(&mut w, &middle, None, "Straddles");

    let unowned = post(&mut w, World::agent(&straddler), None, None);
    let to_self = post(&mut w, World::agent(&straddler), None, Some(&straddler));
    let everywhere = on_notice(&mut w, Scope::Workspace, "Everywhere");
    let open = on_notice(&mut w, Scope::Project { project: launch.clone() }, "Launch");
    let sealed = on_notice(&mut w, Scope::Project { project: client_a.clone() }, "Client A");
    for seq in [unowned, to_self] {
        for routine in [&everywhere, &open, &sealed] {
            refused(&mut w, routine, seq);
        }
    }
}

/// The one event of `kind` a command made about `row`.
fn event_about(applied: &Applied, kind: RowKind, row: &str) -> (String, u64) {
    let about: Vec<&Event> = applied.events.iter().filter(|e| e.row.kind == kind && e.row.id == row).collect();
    let first = about.first().unwrap_or_else(|| panic!("an event about {row}: {:?}", applied.events));
    (first.kind.as_str().to_owned(), first.seq)
}

#[test]
fn a_projectless_sealed_helpers_own_events_stay_in_its_compartment() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    let root = w.thread(Some(&client_a), "Client A audit");
    let mut create = new_thread(None, "Ledger helper");
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    let started = w.ok(w.member(), Command::ThreadCreate(create));
    let helper: ThreadId = made(&started);
    let made_it = event_about(&started, RowKind::Thread, helper.as_str());
    let set = w.ok(World::agent(&helper), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: helper.clone() }, due_at: Some(w.now + 86_400_000), event: None }));
    let wake: String = made::<WakeId>(&set).to_string();
    let woken = event_about(&set, RowKind::Wake, &wake);
    assert_eq!(made_it.0, "thread.created", "the helper's own thread event");
    assert_eq!(woken.0, "wake.set", "the wake on the helper");

    // A row placed by the helper's thread (the thread itself, a wake on it):
    // never outside its compartment, always in its root's project.
    for (event, seq) in [made_it, woken] {
        let everywhere = on_event(&mut w, Scope::Workspace, &event, &format!("Everywhere on {event}"));
        let elsewhere = on_event(&mut w, Scope::Project { project: launch.clone() }, &event, &format!("Launch on {event}"));
        for routine in [&everywhere, &elsewhere] {
            let no = set_off_by(&mut w, routine, &event, seq);
            out_of_reach(&no, seq, &event);
        }
        let inside = on_event(&mut w, Scope::Project { project: client_a.clone() }, &event, &format!("Client A on {event}"));
        let ran = set_off_by(&mut w, &inside, &event, seq).unwrap_or_else(|no| panic!("{event}: refused as {no:?}"));
        assert!(matches!(ran.output, Output::Created { .. }), "{event}: {:?}", ran.output);
    }
}

#[test]
fn a_projectless_thread_outside_every_sealed_wall_still_sets_off_routines() {
    let mut w = World::new();
    let Walls { client_a, launch, .. } = walls(&mut w);
    // Every thread before any routine runs: a project's routine runs as its
    // Hive, and a thread a routine opened would be taken for that Hive.
    let home = w.thread(None, "Errands");
    let open_root = w.thread(Some(&launch), "Print quotes");
    let helper = helper_of(&mut w, &open_root, None, "Open helper");

    // A Home thread with no sealed ancestor is outside every project and
    // every sealed compartment: open work, seen by the open routines alone,
    // never a sealed project's (`itm_01M9ZYHZ8NNRKSF1R73Y8ETNDE`, `#20129`).
    let by_home = post(&mut w, World::agent(&home), None, None);
    runs_once(&mut w, Scope::Workspace, "Everywhere, Home", by_home);
    runs_once(&mut w, Scope::Project { project: launch.clone() }, "Launch, Home", by_home);
    let sealed = on_notice(&mut w, Scope::Project { project: client_a.clone() }, "Client A");
    refused(&mut w, &sealed, by_home);

    // A helper outside projects under an open root: open as before.
    let by_helper = post(&mut w, World::agent(&helper), None, None);
    runs_once(&mut w, Scope::Workspace, "Everywhere, open helper", by_helper);
    runs_once(&mut w, Scope::Project { project: launch.clone() }, "Launch, open helper", by_helper);
}
