//! A project's board is in no collection. A client that has a board on
//! screen (`board.sub`) is pushed the messages that change in its scope,
//! coalesced into frames of at most 256, told of a gap past that, and
//! resumed from the seq it holds. A client that does not watch hears
//! nothing of any board.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::client::{BoardWatch, ClientFrame, FeedFrame, GetRequest, Wanted};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

fn post(channel: &str, body: &str) -> Command {
    Command::BoardPost(BoardPostArgs { channel: Some(channel.into()), body: body.into(), ..BoardPostArgs::default() })
}

fn agent(thread: &ThreadId) -> Actor {
    Actor::Thread { thread: thread.clone() }
}

fn watch(project: &ProjectId, scope: &str, after: Option<u64>) -> ClientFrame {
    ClientFrame::Board(BoardWatch { project: Some(project.clone()), scope: Some(scope.into()), after, rev: None })
}

/// Reads the whole board after a seq through the board's own reads, page by
/// page, as a client fills a gap: every seq it was given.
async fn read_after(client: &mut Client, project: &ProjectId, mut after: u64, to: u64, req: &mut u64) -> Vec<u64> {
    let mut seqs = Vec::new();
    loop {
        *req += 1;
        let at = *req;
        let args = json!({ "project": project, "all": true, "after": after, "limit": 200 });
        client.send(ClientFrame::Get(GetRequest { req: at, what: Wanted::BoardRead { name: "board.read".into(), args } })).await;
        assert!(client.until(Duration::from_secs(5), |c| c.replies.contains_key(&at)).await);
        let Some(FeedFrame::BoardGot(got)) = client.replies.get(&at).cloned() else { panic!("not a board read") };
        let page: Vec<u64> = got.result["posts"].as_array().unwrap().iter().map(|p| p["seq"].as_u64().unwrap()).collect();
        seqs.extend(&page);
        let cursor = got.result["cursor"].as_u64().unwrap();
        if got.result["more"] != true || cursor >= to || cursor <= after {
            return seqs;
        }
        after = cursor;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_board_on_screen_is_pushed_its_messages_and_no_batch_carries_them() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let taxes = hub.record.project("Taxes");
    let worker = hub.record.thread(Some(&launch), "Worker");
    let other_worker = hub.record.thread(Some(&taxes), "Accountant");

    let mut watching = Client::dial(hub.addr, hello("owner")).await;
    watching.catch_up().await;
    watching.reach(hub.record.rev()).await;
    let mut other = Client::dial(hub.addr, hello("owner")).await;
    other.catch_up().await;
    watching.send(watch(&launch, "dev/", None)).await;
    watching.read_for(Duration::from_millis(200)).await;

    hub.record.ok(agent(&worker), post("dev/hub", "The venue is booked."));
    assert!(watching.until(Duration::from_secs(5), |c| !c.board_frames.is_empty()).await, "the watching client was pushed the message");
    let frame = watching.board_frames[0].clone();
    assert_eq!(frame.project, launch);
    assert_eq!(frame.msgs.len(), 1);
    assert_eq!(frame.msgs[0].body, "The venue is booked.");
    assert_eq!((frame.from, frame.to), (frame.msgs[0].seq, frame.msgs[0].seq));
    assert!(watching.until(Duration::from_secs(5), |c| !c.boards.is_empty()).await, "and told which channel changed");

    // Outside its scope, and another project's board: nothing pushed.
    let pushed = watching.board_frames.len();
    hub.record.ok(agent(&worker), post("qa/e2e", "Out of scope."));
    hub.record.ok(agent(&other_worker), post("dev/hub", "Receipts are in."));
    watching.reach(hub.record.rev()).await;
    watching.read_for(Duration::from_millis(300)).await;
    assert_eq!(watching.board_frames.len(), pushed);

    // Off the screen, it hears nothing more.
    watching.send(ClientFrame::Board(BoardWatch::default())).await;
    watching.read_for(Duration::from_millis(200)).await;
    hub.record.ok(agent(&worker), post("dev/hub", "Guest list next."));
    watching.reach(hub.record.rev()).await;
    watching.read_for(Duration::from_millis(300)).await;
    assert_eq!(watching.board_frames.len(), pushed);

    // A client that never watched heard nothing, and no row of the board
    // reached either copy.
    other.reach(hub.record.rev()).await;
    assert!(other.boards.is_empty() && other.board_frames.is_empty());
    for client in [&watching, &other] {
        for rows in &client.rows {
            assert!(rows.keys().all(|key| !matches!(key.kind, RowKind::BoardChannel | RowKind::BoardPost)));
        }
    }
    // Read when asked, through the board's own reads.
    let args = json!({ "project": launch, "channel": "dev/", "limit": 1 });
    other.send(ClientFrame::Get(GetRequest { req: 9, what: Wanted::BoardRead { name: "board.read".into(), args } })).await;
    assert!(other.until(Duration::from_secs(5), |c| c.replies.contains_key(&9)).await);
    let Some(FeedFrame::BoardGot(got)) = other.replies.get(&9).cloned() else { panic!("not a board read: {:?}", other.replies.get(&9)) };
    assert_eq!(got.name, "board.read");
    let bodies: Vec<&str> = got.result["posts"].as_array().unwrap().iter().map(|p| p["body"].as_str().unwrap()).collect();
    assert_eq!(bodies, ["Guest list next."]);
    assert_eq!(got.result["more"], true);
    other.send(ClientFrame::Get(GetRequest { req: 10, what: Wanted::BoardChannels { project: launch.clone() } })).await;
    assert!(other.until(Duration::from_secs(5), |c| c.replies.contains_key(&10)).await);
    let Some(FeedFrame::Got(got)) = other.replies.get(&10).cloned() else { panic!("not rows") };
    assert_eq!(got.rows.len(), 2);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_burst_is_coalesced_into_few_frames_and_past_256_is_a_gap() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    let mut watching = Client::dial(hub.addr, hello("owner")).await;
    watching.catch_up().await;
    watching.send(watch(&launch, "*", None)).await;
    watching.read_for(Duration::from_millis(200)).await;

    // One batch of 100: in one frame, or very few.
    let posts: Vec<BoardPostArgs> = (0..100).map(|n| BoardPostArgs { channel: Some("dev/hub".into()), body: format!("m{n}"), ..BoardPostArgs::default() }).collect();
    hub.record.ok(agent(&worker), Command::BoardPostMany(BoardPostMany { project: None, posts }));
    assert!(watching.until(Duration::from_secs(5), |c| c.board_frames.iter().map(|f| f.msgs.len()).sum::<usize>() >= 100).await);
    assert!(watching.board_frames.len() <= 2, "{} frames", watching.board_frames.len());
    let seqs: Vec<u64> = watching.board_frames.iter().flat_map(|f| f.msgs.iter().map(|m| m.seq)).collect();
    assert!(seqs.windows(2).all(|w| w[0] < w[1]), "in seq order");

    // Three hundred at once: more than a frame carries.
    // Each batch its own words: the same message again moments later is a
    // retry of the first, not another.
    for batch in 0..3 {
        let posts: Vec<BoardPostArgs> = (0..100).map(|n| BoardPostArgs { channel: Some("dev/hub".into()), body: format!("b{batch}-{n}"), ..BoardPostArgs::default() }).collect();
        hub.record.send(agent(&worker), Command::BoardPostMany(BoardPostMany { project: None, posts })).unwrap();
    }
    assert!(
        watching.until(Duration::from_secs(5), |c| !c.board_gaps.is_empty() || c.board_frames.iter().map(|f| f.msgs.len()).sum::<usize>() >= 400).await,
        "the client is told of the gap or pushed it all"
    );
    for frame in &watching.board_frames {
        assert!(frame.msgs.len() <= pill_sync::BOARD_FRAME_MOST, "{}", frame.msgs.len());
    }
    if let Some(gap) = watching.board_gaps.first() {
        // The gap starts one past the newest seq the frames before it gave,
        // never at an older message that changed.
        let sent = watching.board_frames.iter().flat_map(|f| f.msgs.iter().map(|m| m.seq)).filter(|seq| *seq < gap.from).max().unwrap_or(0);
        assert_eq!(gap.from, sent + 1, "{gap:?}");
        assert_eq!(gap.to, 400, "{gap:?}");
    }
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gap_says_exactly_what_was_missed_and_reading_it_misses_nothing() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    for batch in 0..4 {
        let posts: Vec<BoardPostArgs> = (0..100).map(|n| BoardPostArgs { channel: Some("dev/hub".into()), body: format!("b{batch}-{n}"), ..BoardPostArgs::default() }).collect();
        hub.record.ok(agent(&worker), Command::BoardPostMany(BoardPostMany { project: None, posts }));
    }
    // An old message is edited: it never pulls the gap back.
    hub.record.ok(agent(&worker), Command::BoardEdit(BoardEdit { retention_sources: Default::default(), project: None, seq: 3, body: "edited".into(), if_revision: None }));
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.send(watch(&launch, "*", Some(100))).await;
    assert!(client.until(Duration::from_secs(5), |c| !c.board_gaps.is_empty()).await, "300 behind is a gap");
    let gap = client.board_gaps[0].clone();
    assert_eq!((gap.from, gap.to), (101, 400), "{gap:?}");
    let mut req = 100;
    let read = read_after(&mut client, &launch, gap.from - 1, gap.to, &mut req).await;
    assert_eq!(read, (101..=400).collect::<Vec<_>>(), "every missed message, the newest too");
    // Live from there.
    hub.record.ok(agent(&worker), post("dev/hub", "after the gap"));
    assert!(client.until(Duration::from_secs(5), |c| c.board_frames.iter().any(|f| f.msgs.iter().any(|m| m.seq == 401))).await);
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_that_subscribes_with_its_reads_revision_misses_no_change_in_between() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    for n in 0..5 {
        hub.record.ok(agent(&worker), post("dev/hub", &format!("m{n}")));
    }
    // The client's read is at this revision; then, before it subscribes,
    // an old message is labelled and a new one lands.
    let read_at = hub.record.rev();
    hub.record.ok(agent(&worker), Command::BoardLabel(BoardLabelArgs { project: None, seq: 2, set: [("kind".to_owned(), "note".to_owned())].into(), ..BoardLabelArgs::default() }));
    hub.record.ok(agent(&worker), post("dev/hub", "m5"));
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.send(ClientFrame::Board(BoardWatch { project: Some(launch.clone()), scope: Some("*".into()), after: Some(5), rev: Some(read_at) })).await;
    assert!(client.until(Duration::from_secs(5), |c| c.board_frames.iter().any(|f| f.msgs.iter().any(|m| m.seq == 6))).await);
    let seen: Vec<&BoardPost> = client.board_frames.iter().flat_map(|f| f.msgs.iter()).collect();
    assert!(seen.iter().any(|m| m.seq == 2 && m.labels.get("kind").map(String::as_str) == Some("note")), "the label set in between");
    hub.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_resumes_after_the_seq_it_holds() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    for n in 0..5 {
        hub.record.ok(agent(&worker), post("dev/hub", &format!("m{n}")));
    }
    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.send(watch(&launch, "*", Some(3))).await;
    assert!(client.until(Duration::from_secs(5), |c| !c.board_frames.is_empty()).await);
    let frame = &client.board_frames[0];
    assert_eq!(frame.msgs.iter().map(|m| m.seq).collect::<Vec<_>>(), [4, 5]);
    // And from then on, live.
    hub.record.ok(agent(&worker), post("dev/hub", "m5"));
    assert!(client.until(Duration::from_secs(5), |c| c.board_frames.iter().any(|f| f.msgs.iter().any(|m| m.seq == 6))).await);
    // A task's state moving is pushed as the same message again.
    let task = Command::BoardTaskCreate(BoardTaskCreate { id: None, project: Some(launch.clone()), channel: "dev/hub".into(), task: BoardTaskSpec { text: "Ship".into(), ..BoardTaskSpec::default() }, retention_sources: Vec::new() });
    hub.record.ok(hub.record.owner(), task);
    hub.record.ok(agent(&worker), Command::BoardTaskClaim(BoardTaskClaim { ready: Some("*".into()), ..BoardTaskClaim::default() }));
    assert!(
        client
            .until(Duration::from_secs(5), |c| c.board_frames.iter().any(|f| f.msgs.iter().any(|m| m.seq == 7 && m.task.as_ref().is_some_and(|t| t.state == TaskState::Claimed))))
            .await
    );
    hub.stop();
}

/// A schedule set, fired or ended moves no post and no channel, so no frame
/// of messages says so: the board's change does, with `schedules`, and a
/// wake with no channel names none.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_schedule_set_or_cancelled_on_a_board_on_screen_is_told() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let taxes = hub.record.project("Taxes");
    let worker = hub.record.thread(Some(&launch), "Worker");
    let other_worker = hub.record.thread(Some(&taxes), "Accountant");

    let mut watching = Client::dial(hub.addr, hello("owner")).await;
    watching.catch_up().await;
    watching.reach(hub.record.rev()).await;
    watching.send(watch(&launch, "*", None)).await;
    watching.read_for(Duration::from_millis(200)).await;
    let told = |c: &Client| c.boards.iter().filter(|b| b.schedules).count();

    // A wake: no channel, nothing posted.
    let wake = BoardScheduleArgs { project: Some(launch.clone()), body: "Check the deploy".into(), in_secs: Some(3600), wake_only: true, ..BoardScheduleArgs::default() };
    let applied = hub.record.ok(agent(&worker), Command::BoardSchedule(wake));
    let Output::Board { board } = &applied.output else { panic!("not a board output: {:?}", applied.output) };
    let id = BoardScheduleId::parse(board.row.as_deref().unwrap()).unwrap();
    assert!(watching.until(Duration::from_secs(5), |c| told(c) == 1).await, "the schedule set was told");
    let changed = watching.boards.iter().find(|b| b.schedules).unwrap().clone();
    assert_eq!(changed.project, launch);
    assert!(changed.channels.is_empty(), "a wake names no channel: {changed:?}");
    assert!(watching.board_frames.is_empty(), "and no message was pushed");

    // Another project's schedule: not told here.
    let elsewhere = BoardScheduleArgs { channel: Some("dev/hub".into()), body: "Receipts".into(), in_secs: Some(3600), ..BoardScheduleArgs::default() };
    hub.record.ok(agent(&other_worker), Command::BoardSchedule(elsewhere));
    watching.reach(hub.record.rev()).await;
    watching.read_for(Duration::from_millis(300)).await;
    assert_eq!(told(&watching), 1);

    // Cancelled: told again.
    hub.record.ok(agent(&worker), Command::BoardScheduleCancel(OnBoardSchedule { schedule: id }));
    assert!(watching.until(Duration::from_secs(5), |c| told(c) == 2).await, "the schedule ended was told");

    // A wake falling due fires with nothing posted: told, with no channel.
    let soon = BoardScheduleArgs { project: Some(launch.clone()), body: "Look again".into(), in_secs: Some(60), wake_only: true, ..BoardScheduleArgs::default() };
    hub.record.ok(agent(&worker), Command::BoardSchedule(soon));
    assert!(watching.until(Duration::from_secs(5), |c| told(c) == 3).await, "the wake set was told");
    hub.record.tick_after(61_000);
    assert!(watching.until(Duration::from_secs(5), |c| told(c) == 4).await, "the wake firing was told");
    let fired = watching.boards.iter().filter(|b| b.schedules).nth(3).unwrap().clone();
    assert!(fired.channels.is_empty(), "a wake firing names no channel: {fired:?}");
    assert!(watching.board_frames.is_empty(), "and no message was pushed");

    // A post alone does not say its schedules moved.
    let before = watching.boards.len();
    hub.record.ok(agent(&worker), post("dev/hub", "Shipped."));
    assert!(watching.until(Duration::from_secs(5), |c| c.boards.len() > before).await);
    assert!(watching.boards[before..].iter().all(|b| !b.schedules && !b.channels.is_empty()));
    hub.stop();
}

fn board_out(applied: &Applied) -> BoardOut {
    let Output::Board { board } = &applied.output else { panic!("not a board output: {:?}", applied.output) };
    board.clone()
}

/// The board's leases are the whole board's, but its frames carry only the
/// scope watched: a task claimed, released or done in another channel, or a
/// lease running out there, is told as the board's change with `tasks`. A
/// client watching every channel is pushed the task itself and is never told
/// `tasks`; a plain post outside the scope says nothing of tasks.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_task_moved_outside_the_scope_watched_is_told_with_tasks() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    hub.record.ok(agent(&worker), post("dev/hub", "Watching here."));
    hub.record.ok(agent(&worker), post("deploy/prod", "Canary staged."));

    let mut narrow = Client::dial(hub.addr, hello("owner")).await;
    narrow.catch_up().await;
    narrow.reach(hub.record.rev()).await;
    narrow.send(watch(&launch, "dev/hub", None)).await;
    let mut all = Client::dial(hub.addr, hello("owner")).await;
    all.catch_up().await;
    all.reach(hub.record.rev()).await;
    all.send(watch(&launch, "*", None)).await;
    narrow.read_for(Duration::from_millis(200)).await;
    all.read_for(Duration::from_millis(200)).await;
    let told = |c: &Client| c.boards.iter().filter(|b| b.tasks).count();

    // Seeded in another channel: told, with no channel of its own and no frame.
    let seeded = BoardTaskCreate {
        id: None,
        project: Some(launch.clone()),
        channel: "deploy/prod".into(),
        task: BoardTaskSpec { text: "Roll the canary".into(), ..BoardTaskSpec::default() },
        retention_sources: Vec::new(),
    };
    let seq = board_out(&hub.record.ok(hub.record.owner(), Command::BoardTaskCreate(seeded))).seq.expect("a seq");
    assert!(narrow.until(Duration::from_secs(5), |c| told(c) == 1).await, "the task seeded outside the scope was told");
    let changed = narrow.boards.iter().find(|b| b.tasks).unwrap().clone();
    assert_eq!(changed.project, launch);
    assert!(changed.channels.is_empty() && !changed.schedules, "only `tasks`: {changed:?}");
    assert!(narrow.board_frames.iter().all(|f| f.msgs.iter().all(|m| m.path == "dev/hub")), "nothing outside the scope was pushed");

    // Claimed there by an agent: the lease is told live.
    let claimed = board_out(&hub.record.ok(agent(&worker), Command::BoardTaskClaim(BoardTaskClaim { project: Some(launch.clone()), seq: Some(seq), ..BoardTaskClaim::default() })));
    let grant = claimed.claim.expect("a claim");
    assert!(narrow.until(Duration::from_secs(5), |c| told(c) == 2).await, "the claim outside the scope was told");

    // A plain post outside the scope moves no task.
    let before = narrow.boards.len();
    hub.record.ok(agent(&worker), post("deploy/prod", "Canary at 5%."));
    assert!(narrow.until(Duration::from_secs(5), |c| c.boards.len() > before).await, "the channel change was told");
    narrow.reach(hub.record.rev()).await;
    narrow.read_for(Duration::from_millis(300)).await;
    assert_eq!(told(&narrow), 2, "a post with no task says nothing of tasks: {:?}", &narrow.boards[before..]);

    // Released: told again.
    let fence = BoardFence { project: Some(launch.clone()), seq, epoch: Some(grant.epoch), token: Some(grant.token.clone()), ..BoardFence::default() };
    hub.record.ok(agent(&worker), Command::BoardTaskRelease(fence));
    assert!(narrow.until(Duration::from_secs(5), |c| told(c) == 3).await, "the release outside the scope was told");
    assert!(narrow.board_frames.iter().all(|f| f.msgs.iter().all(|m| m.path == "dev/hub")), "still nothing outside the scope was pushed");

    // Every channel watched: the task rides its frames, never `tasks`.
    assert!(
        all.until(Duration::from_secs(5), |c| c.board_frames.iter().flat_map(|f| &f.msgs).filter(|m| m.seq == seq && m.task.is_some()).count() >= 3).await,
        "the task's seed, claim and release were pushed to the client watching every channel"
    );
    all.reach(hub.record.rev()).await;
    all.read_for(Duration::from_millis(300)).await;
    assert_eq!(told(&all), 0, "a client watching every channel is never told `tasks`: {:?}", all.boards);
    hub.stop();
}

/// More than a frame carries outside a narrow scope, with a task claimed in
/// the same commit: one gap, and `tasks`, since what overflowed was never
/// looked at. A client watching every channel gets the gap and no `tasks`:
/// the Board reads its leases again on any gap.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gap_under_a_narrow_scope_is_told_with_tasks() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    hub.record.ok(agent(&worker), post("dev/hub", "Watching here."));
    hub.record.ok(agent(&worker), post("deploy/prod", "Canary staged."));
    let seeded = BoardTaskCreate {
        id: None,
        project: Some(launch.clone()),
        channel: "deploy/prod".into(),
        task: BoardTaskSpec { text: "Roll the canary".into(), ..BoardTaskSpec::default() },
        retention_sources: Vec::new(),
    };
    let seq = board_out(&hub.record.ok(hub.record.owner(), Command::BoardTaskCreate(seeded))).seq.expect("a seq");

    let mut narrow = Client::dial(hub.addr, hello("owner")).await;
    narrow.catch_up().await;
    narrow.reach(hub.record.rev()).await;
    narrow.send(watch(&launch, "dev/hub", None)).await;
    let mut all = Client::dial(hub.addr, hello("owner")).await;
    all.catch_up().await;
    all.reach(hub.record.rev()).await;
    all.send(watch(&launch, "*", None)).await;
    narrow.read_for(Duration::from_millis(200)).await;
    all.read_for(Duration::from_millis(200)).await;
    let told = |c: &Client| c.boards.iter().filter(|b| b.tasks).count();

    // Three hundred posts and the claim, all in one commit.
    let mut commands: Vec<Command> = (0..3)
        .map(|k| {
            let posts = (0..100).map(|n| BoardPostArgs { channel: Some("deploy/prod".into()), body: format!("b{k}-{n}"), ..BoardPostArgs::default() }).collect();
            Command::BoardPostMany(BoardPostMany { project: Some(launch.clone()), posts })
        })
        .collect();
    commands.push(Command::BoardTaskClaim(BoardTaskClaim { project: Some(launch.clone()), seq: Some(seq), ..BoardTaskClaim::default() }));
    for result in hub.record.send_all(agent(&worker), commands) {
        result.expect("applied");
    }

    assert!(narrow.until(Duration::from_secs(5), |c| !c.board_gaps.is_empty() && told(c) >= 1).await, "a gap and `tasks`: {:?} {:?}", narrow.board_gaps, narrow.boards);
    assert_eq!(narrow.board_gaps.len(), 1, "{:?}", narrow.board_gaps);
    assert_eq!(told(&narrow), 1, "{:?}", narrow.boards);
    assert!(narrow.board_frames.iter().all(|f| f.msgs.iter().all(|m| m.path == "dev/hub")), "nothing outside the scope framed");

    assert!(all.until(Duration::from_secs(5), |c| !c.board_gaps.is_empty()).await, "the client watching every channel is told the gap");
    all.reach(hub.record.rev()).await;
    all.read_for(Duration::from_millis(300)).await;
    assert_eq!(told(&all), 0, "never `tasks` for every channel: {:?}", all.boards);
    hub.stop();
}

/// A watch resumed from the revision of its read is told `tasks` for a task
/// that moved outside its scope after that revision, with no frame of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watch_resumed_from_its_reads_revision_is_told_a_task_moved_outside_the_scope() {
    let hub = Hub::start(quick()).await;
    let launch = hub.record.project("A launch");
    let worker = hub.record.thread(Some(&launch), "Worker");
    let head = board_out(&hub.record.ok(agent(&worker), post("dev/hub", "Watching here."))).seq.expect("a seq");
    hub.record.ok(agent(&worker), post("deploy/prod", "Canary staged."));
    let seeded = BoardTaskCreate {
        id: None,
        project: Some(launch.clone()),
        channel: "deploy/prod".into(),
        task: BoardTaskSpec { text: "Roll the canary".into(), ..BoardTaskSpec::default() },
        retention_sources: Vec::new(),
    };
    let seq = board_out(&hub.record.ok(hub.record.owner(), Command::BoardTaskCreate(seeded))).seq.expect("a seq");
    // The client's read stands here; the claim lands after it, before the watch.
    let read_at = hub.record.rev();
    hub.record.ok(agent(&worker), Command::BoardTaskClaim(BoardTaskClaim { project: Some(launch.clone()), seq: Some(seq), ..BoardTaskClaim::default() }));

    let mut client = Client::dial(hub.addr, hello("owner")).await;
    client.catch_up().await;
    client.reach(hub.record.rev()).await;
    client.send(ClientFrame::Board(BoardWatch { project: Some(launch.clone()), scope: Some("dev/hub".into()), after: Some(head), rev: Some(read_at) })).await;
    assert!(client.until(Duration::from_secs(5), |c| c.boards.iter().any(|b| b.tasks)).await, "the claim after the read was told: {:?}", client.boards);
    let changed = client.boards.iter().find(|b| b.tasks).unwrap().clone();
    assert_eq!(changed.project, launch);
    assert!(changed.channels.is_empty() && !changed.schedules, "only `tasks`: {changed:?}");
    assert!(client.board_frames.iter().all(|f| f.msgs.iter().all(|m| m.path == "dev/hub")), "nothing outside the scope framed");

    // Resumed from after the claim: nothing to tell.
    let mut later = Client::dial(hub.addr, hello("owner")).await;
    later.catch_up().await;
    later.reach(hub.record.rev()).await;
    later.send(ClientFrame::Board(BoardWatch { project: Some(launch.clone()), scope: Some("dev/hub".into()), after: Some(head), rev: Some(hub.record.rev()) })).await;
    later.read_for(Duration::from_millis(400)).await;
    assert!(later.boards.iter().all(|b| !b.tasks), "{:?}", later.boards);
    hub.stop();
}
