//! A `wake_only` board schedule posts nothing, so it needs no channel or
//! thread and no `post`: a thread of the project sets it to wake itself.
//! It fires, repeats, lists and cancels like any other schedule.
//!
//! Run with `cargo test -p pill-record --test board board_schedule_wake_only::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::reads::{LifecycleAction, LifecyclePreflight, LifecycleTarget};
use pill_proto::*;

fn bout(applied: &Applied) -> BoardOut {
    match &applied.output {
        Output::Board { board } => board.clone(),
        other => panic!("not a board result: {other:?}"),
    }
}

fn reason(rejected: &Rejected) -> BoardReason {
    match rejected {
        Rejected::Board { reason, .. } => *reason,
        Rejected::NotAllowed { .. } => BoardReason::NotAllowed,
        other => panic!("not a board refusal: {other:?}"),
    }
}

fn wake(body: &str, set: impl FnOnce(&mut BoardScheduleArgs)) -> Command {
    let mut a = BoardScheduleArgs { body: body.into(), wake_only: true, in_secs: Some(300), ..BoardScheduleArgs::default() };
    set(&mut a);
    Command::BoardSchedule(a)
}

fn schedule_id(applied: &Applied) -> BoardScheduleId {
    bout(applied).row.expect("the schedule's id").parse().expect("a schedule id")
}

fn row(w: &World, id: &BoardScheduleId) -> BoardSchedule {
    w.store.find(id.as_str()).unwrap().expect("the schedule is there")
}

fn queued_board(w: &World, thread: &ThreadId) -> Vec<QueuedMessage> {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().queued.into_iter().filter(|m| m.id.starts_with("board:")).collect()
}

fn posts(w: &World, project: &ProjectId) -> usize {
    let scope = BoardScope::All;
    let filter = BoardFilter::default();
    let q = pill_record::BoardQuery { project: project.clone(), scope: scope.clone(), thread: None, matcher: w.store.board_matcher(project, &Actor::Hub, scope, &filter, None).unwrap(), after: None, before: None, limit: 50 };
    w.store.board_read(&q).expect("the board reads").posts.len()
}

#[test]
fn a_wake_only_schedule_needs_no_channel_or_thread_and_fires_without_posting() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let id = schedule_id(&w.ok(World::agent(&me), wake("check CI", |_| {})));
    let set = row(&w, &id);
    assert!(set.wake_only);
    assert_eq!((set.path.as_str(), set.thread_seq, set.state), ("", None, ScheduleState::Live));
    assert_eq!(set.channel.as_str(), "bch_00000000000000000000000000", "the nil channel id, never a real one");
    // No channel was made for it.
    assert!(w.store.board_channels(&p, None, true).unwrap().0.is_empty(), "a wake makes no channel");
    // It lists with the project's live schedules, and as the thread's own.
    assert_eq!(w.store.board_schedules(&p, None).unwrap().iter().map(|s| s.id.clone()).collect::<Vec<_>>(), vec![id.clone()]);
    assert_eq!(w.store.board_schedules(&p, Some(&me)).unwrap().len(), 1);

    w.pass(6 * MINUTE);
    w.tick();
    let fired = row(&w, &id);
    assert_eq!((fired.n, fired.state, fired.last_seq), (1, ScheduleState::Done, None));
    assert_eq!(posts(&w, &p), 0, "a wake posts nothing");
    let woken = queued_board(&w, &me);
    assert!(woken.iter().any(|m| m.text == format!("Your scheduled wake {id} fired: check CI")), "{woken:?}");
    assert!(w.store.board_schedules(&p, None).unwrap().is_empty(), "a done schedule is not listed");
}

#[test]
fn a_schedule_with_neither_channel_nor_thread_is_still_refused_when_it_posts() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let no = w.refused(World::agent(&me), wake("check CI", |a| a.wake_only = false));
    assert_eq!(reason(&no), BoardReason::Invalid);
    assert!(no.to_string().contains("name the channel or the thread it posts in"), "{no}");
    assert!(w.store.board_schedules(&p, None).unwrap().is_empty());
}

#[test]
fn a_wake_needs_no_post_grant_but_a_post_target_still_does() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Reader");
    // Read only, everywhere: no `post` on any channel.
    w.ok(w.member(), Command::BoardGrantSet(BoardGrantSet { project: p.clone(), principal: GrantPrincipal::Thread { thread: me.clone() }, pattern: "*".into(), perms: vec![BoardPerm::Read], remove: false }));
    let id = schedule_id(&w.ok(World::agent(&me), wake("look again", |_| {})));
    // Naming a channel keeps the `post` check, wake_only or not.
    let no = w.refused(World::agent(&me), wake("look again", |a| a.channel = Some("dev/hub".into())));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    let no = w.refused(World::agent(&me), wake("look again", |a| {
        a.channel = Some("dev/hub".into());
        a.wake_only = false;
    }));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    // Every send checks again: with nowhere to post, it is not revoked.
    w.pass(6 * MINUTE);
    w.tick();
    assert_eq!((row(&w, &id).n, row(&w, &id).state), (1, ScheduleState::Done));
    assert_eq!(queued_board(&w, &me).len(), 1);
}

#[test]
fn only_a_thread_of_the_project_sets_a_wake() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let other = w.project("Autumn launch");
    let stranger = w.thread(Some(&other), "Elsewhere");
    let loose = w.thread(None, "No project");
    // Another project's thread may not name this project.
    let no = w.refused(World::agent(&stranger), wake("peek", |a| a.project = Some(p.clone())));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    // A thread outside any project has no board to set it on.
    let no = w.refused(World::agent(&loose), wake("peek", |_| {}));
    assert!(no.to_string().contains("outside any project has no board"), "{no}");
    let no = w.refused(World::agent(&loose), wake("peek", |a| a.project = Some(p.clone())));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    // Members, outside callers and routines wake no thread of theirs.
    let no = w.refused(w.member(), wake("peek", |a| a.project = Some(p.clone())));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    let no = w.refused(Actor::Outside { name: "ci".into() }, wake("peek", |a| a.project = Some(p.clone())));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    assert!(w.store.board_schedules(&p, None).unwrap().is_empty());
}

#[test]
fn a_repeating_wake_fires_per_slot_and_stops_after_its_times() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Standup");
    let id = schedule_id(&w.ok(World::agent(&me), wake("standup check", |a| {
        a.in_secs = None;
        a.every = Some(60);
        a.times = Some(2);
    })));
    w.pass(MINUTE);
    w.tick();
    assert_eq!((row(&w, &id).n, row(&w, &id).state), (1, ScheduleState::Live));
    w.pass(MINUTE);
    w.tick();
    assert_eq!((row(&w, &id).n, row(&w, &id).state), (2, ScheduleState::Done));
    assert_eq!(posts(&w, &p), 0);
    assert_eq!(queued_board(&w, &me).len(), 2, "each slot wakes once");
}

#[test]
fn a_wake_is_cancelled_by_its_creator_a_member_or_the_hive_but_not_a_peer() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let peer = w.thread(Some(&p), "Peer");
    let hive = w.hive(&p);
    let mine = schedule_id(&w.ok(World::agent(&me), wake("one", |_| {})));
    let for_member = schedule_id(&w.ok(World::agent(&me), wake("two", |_| {})));
    let for_hive = schedule_id(&w.ok(World::agent(&me), wake("three", |_| {})));
    let no = w.refused(World::agent(&peer), Command::BoardScheduleCancel(OnBoardSchedule { schedule: mine.clone() }));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    w.ok(World::agent(&me), Command::BoardScheduleCancel(OnBoardSchedule { schedule: mine.clone() }));
    w.ok(w.member(), Command::BoardScheduleCancel(OnBoardSchedule { schedule: for_member.clone() }));
    w.ok(World::agent(&hive), Command::BoardScheduleCancel(OnBoardSchedule { schedule: for_hive.clone() }));
    for id in [&mine, &for_member, &for_hive] {
        assert_eq!(row(&w, id).state, ScheduleState::Canceled);
    }
    w.pass(6 * MINUTE);
    w.tick();
    assert!(queued_board(&w, &me).is_empty(), "a cancelled wake never fires");
}

#[test]
fn a_wake_only_schedule_in_a_thread_or_channel_keeps_its_target_and_posts_nothing() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let root = bout(&w.ok(World::agent(&me), Command::BoardPost(BoardPostArgs { channel: Some("dev/hub".into()), body: "Root".into(), ..BoardPostArgs::default() }))).seq.unwrap();
    let in_thread = schedule_id(&w.ok(World::agent(&me), wake("in a thread", |a| a.thread = Some(root))));
    let in_channel = schedule_id(&w.ok(World::agent(&me), wake("in a channel", |a| a.channel = Some("dev/hub".into()))));
    assert_eq!((row(&w, &in_thread).path.as_str(), row(&w, &in_thread).thread_seq), ("dev/hub", Some(root)));
    assert_eq!((row(&w, &in_channel).path.as_str(), row(&w, &in_channel).thread_seq), ("dev/hub", None));
    w.pass(6 * MINUTE);
    w.tick();
    for id in [&in_thread, &in_channel] {
        assert_eq!((row(&w, id).n, row(&w, id).state), (1, ScheduleState::Done));
    }
    assert_eq!(posts(&w, &p), 1, "only the root: wakes post nothing");
}

#[test]
fn a_projects_preflight_names_a_wake_without_a_channel() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let id = schedule_id(&w.ok(World::agent(&me), wake("check CI", |_| {})));
    let stops = w.store.what_stops(&LifecyclePreflight { action: LifecycleAction::Pause, target: LifecycleTarget::Project { project: p.clone() } }, &|_| true, &|_| true).unwrap();
    let named: Vec<(String, String)> = stops.schedules.into_iter().map(|s| (s.id, s.name)).collect();
    assert_eq!(named, vec![(id.to_string(), "wake: check CI".to_string())]);
}

fn grant(w: &mut World, project: &ProjectId, principal: GrantPrincipal, pattern: &str, perms: &[BoardPerm]) {
    w.ok(w.member(), Command::BoardGrantSet(BoardGrantSet { project: project.clone(), principal, pattern: pattern.into(), perms: perms.to_vec(), remove: false }));
}

fn cancel(schedule: &BoardScheduleId) -> Command {
    Command::BoardScheduleCancel(OnBoardSchedule { schedule: schedule.clone() })
}

/// Cancelling another's wake that posts nowhere checks `admin` on `*`, as
/// `board.schedules` lists it: a board-wide grant that gives it lets a
/// peer or an outside caller cancel; one that withholds it stops even the
/// Hive, and the refusal names `#*`.
#[test]
fn cancelling_anothers_wake_follows_the_board_wide_grant() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let peer = w.thread(Some(&p), "Peer");
    let hive = w.hive(&p);
    let ci = Actor::Outside { name: "ci".into() };
    let for_peer = schedule_id(&w.ok(World::agent(&me), wake("one", |_| {})));
    let for_ci = schedule_id(&w.ok(World::agent(&me), wake("two", |_| {})));
    let for_hive = schedule_id(&w.ok(World::agent(&me), wake("three", |_| {})));
    // A grant on one channel is not the whole board's.
    grant(&mut w, &p, GrantPrincipal::Thread { thread: peer.clone() }, "dev/", &[BoardPerm::Read, BoardPerm::Admin]);
    let no = w.refused(World::agent(&peer), cancel(&for_peer));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    // `*` with `admin`: a peer and an outside caller cancel.
    grant(&mut w, &p, GrantPrincipal::Thread { thread: peer.clone() }, "*", &[BoardPerm::Read, BoardPerm::Admin]);
    grant(&mut w, &p, GrantPrincipal::Outside { name: "ci".into() }, "*", &[BoardPerm::Read, BoardPerm::Admin]);
    w.ok(World::agent(&peer), cancel(&for_peer));
    w.ok(ci, cancel(&for_ci));
    // `*` without `admin`: the Hive is refused, by the grant that withholds it.
    grant(&mut w, &p, GrantPrincipal::Thread { thread: hive.clone() }, "*", &[BoardPerm::Read, BoardPerm::Post, BoardPerm::Label, BoardPerm::Claim]);
    let no = w.refused(World::agent(&hive), cancel(&for_hive));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    assert!(no.to_string().contains("admin on #* is not granted here"), "{no}");
    assert_eq!((row(&w, &for_peer).state, row(&w, &for_ci).state, row(&w, &for_hive).state), (ScheduleState::Canceled, ScheduleState::Canceled, ScheduleState::Live));
}

/// A thread a board-wide grant fences off `read` sets no wake that posts
/// nowhere, and one it set is revoked at its next send once fenced off.
#[test]
fn a_wake_needs_read_on_the_whole_board_when_set_and_when_sent() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let fenced = w.thread(Some(&p), "Fenced");
    let me = w.thread(Some(&p), "Follower");
    grant(&mut w, &p, GrantPrincipal::Thread { thread: fenced.clone() }, "*", &[BoardPerm::Post]);
    let no = w.refused(World::agent(&fenced), wake("peek", |_| {}));
    assert_eq!(reason(&no), BoardReason::NotAllowed, "{no}");
    assert!(no.to_string().contains("read on #* is not granted here"), "{no}");
    assert!(w.store.board_schedules(&p, Some(&fenced)).unwrap().is_empty());

    let id = schedule_id(&w.ok(World::agent(&me), wake("check CI", |_| {})));
    grant(&mut w, &p, GrantPrincipal::Thread { thread: me.clone() }, "*", &[BoardPerm::Post]);
    w.pass(6 * MINUTE);
    w.tick();
    assert_eq!((row(&w, &id).n, row(&w, &id).state), (0, ScheduleState::Revoked));
    assert!(queued_board(&w, &me).is_empty(), "a revoked wake wakes nobody");
}

/// A wake's creator moved to another project: its next send revokes it.
/// (A discussion with the Hive may leave its project; a project role's
/// thread may not.)
#[test]
fn a_wake_is_revoked_once_its_creator_moves_out_of_the_project() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let other = w.project("Autumn launch");
    let me = w.discussion(&p, "Follower");
    let id = schedule_id(&w.ok(World::agent(&me), wake("check CI", |_| {})));
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: me.clone(), project: Some(other.clone()) }));
    w.pass(6 * MINUTE);
    w.tick();
    assert_eq!((row(&w, &id).n, row(&w, &id).state), (0, ScheduleState::Revoked));
    assert!(queued_board(&w, &me).is_empty(), "a revoked wake wakes nobody");
}

/// A blank channel on a wake is no channel: models send `""` for an
/// optional string. A post still needs a real one.
#[test]
fn a_wake_takes_a_blank_channel_for_none() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    for blank in ["", "   "] {
        let id = schedule_id(&w.ok(World::agent(&me), wake("check CI", |a| a.channel = Some(blank.into()))));
        assert_eq!((row(&w, &id).path.as_str(), row(&w, &id).thread_seq), ("", None), "{blank:?}");
    }
    assert!(w.store.board_channels(&p, None, true).unwrap().0.is_empty(), "a blank channel makes no channel");
    let no = w.refused(World::agent(&me), wake("check CI", |a| {
        a.channel = Some("".into());
        a.wake_only = false;
    }));
    assert_eq!(reason(&no), BoardReason::Invalid, "{no}");
    w.pass(6 * MINUTE);
    w.tick();
    assert_eq!(queued_board(&w, &me).len(), 2);
    assert_eq!(posts(&w, &p), 0);
}

/// The nil channel id marks a wake that posts nowhere, so no channel may
/// be made with it: a reader of `BoardSchedule.channel` never meets a
/// real channel there.
#[test]
fn no_channel_is_made_with_the_nil_id_a_wake_keeps() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let id = schedule_id(&w.ok(World::agent(&me), wake("check CI", |_| {})));
    let nil: BoardChannelId = "bch_00000000000000000000000000".parse().unwrap();
    assert_eq!(row(&w, &id).channel, nil);
    let no = w.refused(w.member(), Command::BoardCreateChannel(BoardCreateChannel { id: Some(nil.clone()), project: Some(p.clone()), path: "dev/hub".into(), topic: String::new() }));
    assert_eq!(reason(&no), BoardReason::Invalid, "{no}");
    assert!(no.to_string().contains("leave the id out"), "{no}");
    assert!(w.store.find::<BoardChannel>(nil.as_str()).unwrap().is_none());
    assert!(w.store.board_channels(&p, None, true).unwrap().0.is_empty(), "nothing was made");
    // Left out, the id is made fresh and the channel is.
    w.ok(w.member(), Command::BoardCreateChannel(BoardCreateChannel { id: None, project: Some(p.clone()), path: "dev/hub".into(), topic: String::new() }));
    let made = w.store.board_channels(&p, None, true).unwrap().0;
    assert_eq!(made.len(), 1);
    assert_ne!(made[0].channel.id, nil);
}

/// The answer to a schedule names the cancel the CLI runs:
/// `pill board cancel <bsc_...>`.
#[test]
fn a_set_schedule_hints_the_cancel_the_cli_runs() {
    let mut w = World::new();
    let p = w.project("Spring launch");
    let me = w.thread(Some(&p), "Follower");
    let set = w.ok(World::agent(&me), wake("check CI", |_| {}));
    let id = schedule_id(&set);
    assert_eq!(bout(&set).next, vec![format!("pill board cancel {id}")]);
}
