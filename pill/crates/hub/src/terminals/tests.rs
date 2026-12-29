//! The hub's terminal router: asks to nodes and their answers, viewers'
//! fan-out each `seq` once, backpressure, lines and nodes coming and going.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pill_proto::client::{FeedFrame, Wanted};
use pill_proto::terminal::{
    HubTerminalFrame, NodeTerminalFrame, TerminalEventKind, TerminalOpenReq, TerminalReply, TerminalSessionInfo, TERMINAL_CLIPBOARD_EMPTY, TERMINAL_CLIPBOARD_FEATURE, TERMINAL_CLIPBOARD_NODE_TOO_OLD, TERMINAL_MACHINE_OFFLINE, TERMINAL_NODE_TOO_OLD, TERMINAL_PTY_FEATURE,
};
use pill_proto::wire::HubFrame;
use pill_proto::NodeId;
use pill_sync::LinePush;
use tokio::sync::mpsc::Receiver;

use super::{Pushing, Shells, Terminals, ToLines, NOT_SUBSCRIBED, SHELLS_UNHEARD_MOST, UNSUBSCRIBED_SINCE};
use crate::outbox::{Out, Outbox};

/// Client lines as a test holds them: every frame each was sent, and the
/// lines that have no room or have gone.
#[derive(Clone, Default)]
struct Lines {
    sent: Arc<Mutex<Vec<(u64, FeedFrame, bool)>>>,
    full: Arc<Mutex<HashSet<u64>>>,
    gone: Arc<Mutex<HashSet<u64>>>,
    /// The lines pushed to with a wait for room (a replay's pieces).
    waited: Arc<Mutex<Vec<u64>>>,
}

impl ToLines for Lines {
    fn to_lines(&self, lines: &[u64], frame: &FeedFrame, bounded: bool) -> Vec<(u64, LinePush)> {
        // The `full` lock stands in for each line's own queue lock: every
        // push goes under it, as `to_line_wait`'s look and push do.
        let full = self.full.lock().unwrap();
        lines
            .iter()
            .map(|line| {
                let push = if self.gone.lock().unwrap().contains(line) {
                    LinePush::Gone
                } else if bounded && full.contains(line) {
                    LinePush::Full
                } else {
                    self.sent.lock().unwrap().push((*line, frame.clone(), bounded));
                    LinePush::Sent
                };
                (*line, push)
            })
            .collect()
    }

    /// As the feed's: waits for a full line to have room, a fifth of a
    /// second at most here (the hub's own wait is longer).
    /// `still` is asked each time room is looked for, and as it is queued
    /// (one look and one push under the test's own lock).
    fn to_line_wait<'a>(&'a self, line: u64, frame: &'a FeedFrame, wait: Duration, still: &'a (dyn Fn() -> bool + Send + Sync)) -> Pushing<'a> {
        Box::pin(async move {
            let began = std::time::Instant::now();
            loop {
                if self.gone.lock().unwrap().contains(&line) {
                    return LinePush::Gone;
                }
                {
                    let full = self.full.lock().unwrap();
                    if !still() {
                        return LinePush::Withdrawn;
                    }
                    if !full.contains(&line) {
                        self.waited.lock().unwrap().push(line);
                        self.sent.lock().unwrap().push((line, frame.clone(), true));
                        return LinePush::Sent;
                    }
                }
                if began.elapsed() >= wait.min(Duration::from_millis(200)) {
                    return LinePush::Full;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
    }
}

impl Lines {
    /// The events line `line` was sent, in order.
    fn events(&self, line: u64) -> Vec<TerminalEventKind> {
        self.sent
            .lock()
            .unwrap()
            .iter()
            .filter(|(to, _, _)| *to == line)
            .filter_map(|(_, frame, _)| match frame {
                FeedFrame::TerminalEvent(event) => Some(event.event.clone()),
                _ => None,
            })
            .collect()
    }

    fn seqs(&self, line: u64) -> Vec<u64> {
        self.events(line).iter().filter_map(TerminalEventKind::seq).collect()
    }
}

fn node(n: u64) -> NodeId {
    pill_proto::IdGen::new().id(n as i64 + 1)
}

fn data(seq: u64) -> TerminalEventKind {
    TerminalEventKind::Data { seq, data_b64: "aGk=".into() }
}

fn session(node: &NodeId, id: &str) -> TerminalSessionInfo {
    TerminalSessionInfo {
        id: id.into(),
        node: node.clone(),
        cwd: "/home/a".into(),
        shell: "zsh".into(),
        cols: 80,
        rows: 24,
        title: None,
        program: None,
        busy: false,
        exited: false,
        exit_code: None,
        created_at: 1,
        host_replies: true,
        clipboard_read: false,
    }
}

/// A router with `nodes` connected, each with a line the test reads, said
/// `terminal_pty` (or not, `pty`).
fn router(nodes: &[(NodeId, bool)]) -> (Terminals, Lines, Vec<Receiver<Out>>) {
    let outbox = Outbox::default();
    let terminals = Terminals::new(outbox.clone());
    let lines = Lines::default();
    terminals.set_lines(lines.clone());
    let mut sent = Vec::new();
    for (n, (node, pty)) in nodes.iter().enumerate() {
        let (line, rx) = outbox.line();
        outbox.put(node, n as u64 + 1, line);
        let features = if *pty { vec![TERMINAL_PTY_FEATURE.to_owned()] } else { Vec::new() };
        terminals.node_up(node, &features);
        sent.push(rx);
    }
    (terminals, lines, sent)
}

/// The next terminal order a node was sent.
async fn next(rx: &mut Receiver<Out>) -> HubTerminalFrame {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match rx.try_recv() {
                Ok(Out::Frame(text)) => {
                    if let HubFrame::Terminal(order) = serde_json::from_str::<HubFrame>(&text).unwrap() {
                        return order;
                    }
                }
                _ => tokio::time::sleep(Duration::from_millis(2)).await,
            }
        }
    })
    .await
    .expect("an order for the node")
}

/// No terminal order waits for the node.
fn none_sent(rx: &mut Receiver<Out>) -> bool {
    while let Ok(out) = rx.try_recv() {
        if let Out::Frame(text) = out {
            if let Ok(HubFrame::Terminal(order)) = serde_json::from_str::<HubFrame>(&text) {
                panic!("the node was sent {order:?}");
            }
        }
    }
    true
}

fn req_of(order: &HubTerminalFrame) -> u64 {
    match order {
        HubTerminalFrame::Open { req, .. } | HubTerminalFrame::List { req } | HubTerminalFrame::Subscribe { req, .. } | HubTerminalFrame::Close { req, .. } | HubTerminalFrame::Status { req, .. } | HubTerminalFrame::ClipboardRead { req } => *req,
        other => panic!("{other:?} asks nothing"),
    }
}

fn reply(terminals: &Terminals, node: &NodeId, req: u64, reply: TerminalReply) {
    terminals.from_node(node, NodeTerminalFrame::Reply { req, reply });
}

fn live(terminals: &Terminals, node: &NodeId, id: &str, event: TerminalEventKind) {
    terminals.from_node(node, NodeTerminalFrame::Event { terminal_id: id.into(), event });
}

/// Line `line` subscribes to `id`, the node answering with `replay`; `meanwhile` runs between the ask and
/// the answer (live events that come while it is answered).
#[allow(clippy::too_many_arguments)] // a test's helper: each argument is one the test reads at the call
async fn subscribe(terminals: &Terminals, rx: &mut Receiver<Out>, node: &NodeId, line: u64, id: &str, after: Option<u64>, replay: Vec<TerminalEventKind>, meanwhile: impl FnOnce()) -> FeedFrame {
    let asked = terminals.subscribe(line, 10 + line, node.clone(), id.into(), after);
    let answer = async {
        let order = next(rx).await;
        let HubTerminalFrame::Subscribe { req, terminal_id, after_seq } = order else { panic!("{order:?}") };
        assert_eq!((terminal_id.as_str(), after_seq), (id, after));
        meanwhile();
        reply(terminals, node, req, TerminalReply::Subscribed { session: session(node, id), replay, gap: false });
    };
    let (got, ()) = tokio::join!(asked, answer);
    got.expect("subscribed")
}

#[tokio::test]
async fn a_node_from_before_or_away_is_never_sent_a_terminal() {
    let (old, away) = (node(1), node(2));
    let (terminals, _, mut sent) = router(&[(old.clone(), false)]);
    let open = |node: &NodeId| TerminalOpenReq { node: node.clone(), cwd: None, cols: 80, rows: 24, shell: None };
    assert_eq!(terminals.open(1, open(&old)).await.unwrap_err(), TERMINAL_NODE_TOO_OLD);
    assert_eq!(terminals.open(2, open(&away)).await.unwrap_err(), TERMINAL_MACHINE_OFFLINE);
    terminals.node_down(&old);
    assert_eq!(terminals.open(3, open(&old)).await.unwrap_err(), TERMINAL_MACHINE_OFFLINE);
    assert!(none_sent(&mut sent[0]));
}

#[tokio::test]
async fn an_open_goes_to_its_node_and_is_answered_as_it_answers() {
    let studio = node(1);
    let (terminals, _, mut sent) = router(&[(studio.clone(), true)]);
    let asked = terminals.open(7, TerminalOpenReq { node: studio.clone(), cwd: Some("~/src".into()), cols: 900, rows: 24, shell: None });
    let answer = async {
        let order = next(&mut sent[0]).await;
        let HubTerminalFrame::Open { req, cwd, .. } = &order else { panic!("{order:?}") };
        assert_eq!(cwd.as_deref(), Some("~/src"));
        // An answer from another node, or under another `req`, is no answer.
        reply(&terminals, &node(9), *req, TerminalReply::Session { session: session(&studio, "x") });
        reply(&terminals, &studio, req + 1000, TerminalReply::Session { session: session(&studio, "x") });
        reply(&terminals, &studio, *req, TerminalReply::Session { session: session(&studio, "t1") });
    };
    let (got, ()) = tokio::join!(asked, answer);
    let FeedFrame::TerminalOpened(opened) = got.unwrap() else { panic!() };
    assert_eq!((opened.req, opened.session.id.as_str(), &opened.session.node), (7, "t1", &studio));
    // A refusal is said as the node said it.
    let asked = terminals.open(8, TerminalOpenReq { node: studio.clone(), cwd: None, cols: 80, rows: 24, shell: None });
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Failed { error: "Remote commands are off on this machine".into() });
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert_eq!(got.unwrap_err(), "Remote commands are off on this machine");
}

/// A second viewer is sent the output it lacks alone, what came while it
/// was asked included, never twice; the first is never sent the replay.
#[tokio::test]
async fn viewers_are_each_sent_each_seq_once_and_a_new_one_its_replay_alone() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    let got = subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(1), data(2)], || {}).await;
    assert!(matches!(got, FeedFrame::TerminalSubscribed(_)));
    live(&terminals, &studio, "t1", data(2));
    live(&terminals, &studio, "t1", data(3));
    assert_eq!(lines.seqs(1), [1, 2, 3]);

    // A second line (another device) subscribes: output comes while it is
    // asked, which line 1 is sent at once and line 2 after its replay.
    let got = subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![data(1), data(2), data(3), data(4)], || {
        live(&terminals, &studio, "t1", data(4));
        live(&terminals, &studio, "t1", data(5));
    })
    .await;
    assert!(matches!(got, FeedFrame::TerminalSubscribed(_)));
    assert_eq!(lines.seqs(1), [1, 2, 3, 4, 5], "the first viewer was sent the replay again");
    assert_eq!(lines.seqs(2), [1, 2, 3, 4, 5]);
    live(&terminals, &studio, "t1", data(6));
    live(&terminals, &studio, "t1", TerminalEventKind::Status { busy: true, exited: false, program: Some("vim".into()), cwd: None, title: None });
    assert_eq!(lines.seqs(1), [1, 2, 3, 4, 5, 6]);
    assert_eq!(lines.seqs(2), [1, 2, 3, 4, 5, 6]);
    assert!(lines.events(2).iter().any(|event| matches!(event, TerminalEventKind::Status { busy: true, .. })));
    assert_eq!(terminals.viewers(&studio, "t1"), [1, 2]);

    // Coming back from `after_seq`: only what follows it.
    let got = subscribe(&terminals, &mut sent[0], &studio, 3, "t1", Some(5), vec![data(6)], || {}).await;
    assert!(matches!(got, FeedFrame::TerminalSubscribed(_)));
    assert_eq!(lines.seqs(3), [6]);
}

/// The last viewer's end tells the node to stop sending; its shell is
/// never closed. A line that never subscribed may not type.
#[tokio::test]
async fn the_last_viewer_gone_unsubscribes_and_only_a_viewer_types() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![], || {}).await;
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![], || {}).await;

    let input = |seq: u64| Wanted::TerminalInput { node: studio.clone(), terminal_id: "t1".into(), viewer_id: "tab".into(), seq, data_b64: "bHMNCg==".into() };
    assert_eq!(terminals.now(9, 1, &input(1)).unwrap().unwrap_err(), NOT_SUBSCRIBED);
    let bad = Wanted::TerminalInput { node: studio.clone(), terminal_id: "t1".into(), viewer_id: "tab".into(), seq: 1, data_b64: "not base64!".into() };
    assert!(terminals.now(1, 2, &bad).unwrap().is_err());
    for seq in 1..=3 {
        assert!(matches!(terminals.now(1, seq, &input(seq)).unwrap(), Ok(FeedFrame::TerminalAck(_))));
    }
    for seq in 1..=3 {
        let order = next(&mut sent[0]).await;
        assert!(matches!(order, HubTerminalFrame::Input { seq: s, .. } if s == seq), "in the order typed: {order:?}");
    }
    let resize = Wanted::TerminalResize { node: studio.clone(), terminal_id: "t1".into(), cols: 9_000, rows: 0 };
    assert!(terminals.now(1, 4, &resize).unwrap().is_ok());
    assert_eq!(next(&mut sent[0]).await, HubTerminalFrame::Resize { terminal_id: "t1".into(), cols: 500, rows: 1 });
    assert!(terminals.now(1, 5, &Wanted::TerminalList { node: None }).is_none(), "not one taken at once");

    // Line 1 lets go: line 2 still watches, nothing goes to the node.
    let unsubscribe = Wanted::TerminalUnsubscribe { node: studio.clone(), terminal_id: "t1".into() };
    assert!(terminals.now(1, 6, &unsubscribe).unwrap().is_ok());
    assert!(none_sent(&mut sent[0]));
    assert_eq!(terminals.now(1, 7, &input(4)).unwrap().unwrap_err(), NOT_SUBSCRIBED);
    // Line 2 closes: the node stops sending, and nothing closes the shell.
    terminals.line_closed(2);
    assert_eq!(next(&mut sent[0]).await, HubTerminalFrame::Unsubscribe { terminal_id: "t1".into() });
    assert!(none_sent(&mut sent[0]));
    assert!(terminals.viewers(&studio, "t1").is_empty());
    // An event nobody watches tells the node again.
    live(&terminals, &studio, "t1", data(9));
    assert_eq!(next(&mut sent[0]).await, HubTerminalFrame::Unsubscribe { terminal_id: "t1".into() });
    assert!(lines.events(2).iter().all(|event| event.seq() != Some(9)));
}

/// A line with no room is told it lagged and sent nothing more until it
/// subscribes again; others are untouched. A line gone stops being a
/// viewer. Too old an `after_seq` starts over.
#[tokio::test]
async fn a_slow_line_is_told_it_lagged_and_never_shown_a_hole() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(1)], || {}).await;
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![data(1)], || {}).await;
    lines.full.lock().unwrap().insert(1);
    live(&terminals, &studio, "t1", data(2));
    lines.full.lock().unwrap().clear();
    live(&terminals, &studio, "t1", data(3));
    assert_eq!(lines.events(1), [data(1), TerminalEventKind::Lagged { earliest_seq: 2 }], "a hole was sent");
    assert_eq!(lines.seqs(2), [1, 2, 3]);
    // Subscribed again (with nothing after its `seq`), it goes on.
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(1), data(2), data(3)], || {}).await;
    live(&terminals, &studio, "t1", data(4));
    assert_eq!(lines.seqs(1), [1, 1, 2, 3, 4]);

    // The node let output go on its own line: every viewer starts over.
    live(&terminals, &studio, "t1", TerminalEventKind::Lagged { earliest_seq: 5 });
    live(&terminals, &studio, "t1", data(9));
    assert_eq!(lines.events(2).last(), Some(&TerminalEventKind::Lagged { earliest_seq: 5 }));
    assert!(lines.seqs(1).iter().all(|seq| *seq != 9));

    // A line gone stops being a viewer.
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![], || {}).await;
    lines.gone.lock().unwrap().insert(2);
    live(&terminals, &studio, "t1", data(10));
    // (Line 1, told the node lagged, is still a viewer until it subscribes again.)
    assert_eq!(terminals.viewers(&studio, "t1"), [1]);

    // Too old an `after_seq`: told to start over at once.
    let asked = terminals.subscribe(3, 30, studio.clone(), "t1".into(), Some(2));
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![], gap: true });
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert!(matches!(got, Ok(FeedFrame::TerminalSubscribed(_))));
    assert_eq!(lines.events(3), [TerminalEventKind::Lagged { earliest_seq: 3 }]);
}

/// A node that goes away and comes back is said to its viewers, and an
/// ask that waited on it hears it went.
#[tokio::test]
async fn viewers_hear_their_node_go_and_come_back() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(1)], || {}).await;
    let asked = terminals.status(5, studio.clone(), "t1".into());
    let away = async {
        next(&mut sent[0]).await;
        terminals.node_down(&studio);
    };
    let (got, ()) = tokio::join!(asked, away);
    assert_eq!(got.unwrap_err(), crate::files::MACHINE_WENT_AWAY);
    terminals.node_up(&studio, &[TERMINAL_PTY_FEATURE.to_owned()]);
    let states: Vec<bool> = lines.events(1).iter().filter_map(|event| if let TerminalEventKind::NodeState { online } = event { Some(*online) } else { None }).collect();
    assert_eq!(states, [false, true]);
    // Nothing more until it subscribes again.
    live(&terminals, &studio, "t1", data(2));
    assert_eq!(lines.seqs(1), [1]);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", Some(1), vec![data(2)], || {}).await;
    assert_eq!(lines.seqs(1), [1, 2]);
}

/// A list of every machine's terminals asks each at once and waits a
/// bounded time for each: one that never answers, or can't open a
/// terminal, is noted, and the rest are listed.
#[tokio::test]
async fn a_list_of_every_machine_never_waits_on_a_slow_one() {
    let (studio, laptop, old) = (node(1), node(2), node(3));
    let (terminals, _, mut sent) = router(&[(studio.clone(), true), (laptop.clone(), true), (old.clone(), false)]);
    let began = std::time::Instant::now();
    let asked = terminals.list(4, None);
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Sessions { sessions: vec![session(&studio, "t1")] });
        // The laptop is asked and never answers.
        next(&mut sent[1]).await;
    };
    let (got, ()) = tokio::join!(asked, answer);
    let FeedFrame::TerminalListed(listed) = got.unwrap() else { panic!() };
    assert!(began.elapsed() < Duration::from_secs(10));
    assert_eq!(listed.sessions.iter().map(|s| (s.node.clone(), s.id.as_str())).collect::<Vec<_>>(), [(studio.clone(), "t1")]);
    let mut notes: Vec<(NodeId, String)> = listed.notes.into_iter().map(|note| (note.node, note.reason)).collect();
    notes.sort();
    let mut want = vec![(laptop, crate::files::MACHINE_DID_NOT_ANSWER.to_owned()), (old, TERMINAL_NODE_TOO_OLD.to_owned())];
    want.sort();
    assert_eq!(notes, want);
}

/// A close is said to the terminal's other viewers, who are let go.
#[tokio::test]
async fn a_close_is_said_to_every_viewer() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![], || {}).await;
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![], || {}).await;
    let asked = terminals.close(6, studio.clone(), "t1".into());
    let answer = async {
        let order = next(&mut sent[0]).await;
        assert!(matches!(order, HubTerminalFrame::Close { .. }));
        let mut closed = session(&studio, "t1");
        closed.exited = true;
        reply(&terminals, &studio, req_of(&order), TerminalReply::Session { session: closed });
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert!(matches!(got, Ok(FeedFrame::TerminalAck(_))));
    for line in [1, 2] {
        assert!(lines.events(line).iter().any(|event| matches!(event, TerminalEventKind::Status { exited: true, .. })), "line {line}");
    }
    assert!(terminals.viewers(&studio, "t1").is_empty());
    assert_eq!(terminals.now(1, 8, &Wanted::TerminalResize { node: studio.clone(), terminal_id: "t1".into(), cols: 80, rows: 24 }).unwrap().unwrap_err(), NOT_SUBSCRIBED);
}

// --- Step 4 (Review 1) -------------------------------------------------------

/// P2-1: input numbered 0 is refused at the hub; a node's refusal of input
/// reaches every viewer of its terminal, and must arrive (a full line too);
/// one of a terminal nobody watches tells the node nothing.
#[tokio::test]
async fn input_numbered_zero_is_refused_and_a_refusal_reaches_every_viewer() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![], || {}).await;
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![], || {}).await;
    let zero = Wanted::TerminalInput { node: studio.clone(), terminal_id: "t1".into(), viewer_id: "tab".into(), seq: 0, data_b64: "bHM=".into() };
    assert_eq!(terminals.now(1, 1, &zero).unwrap().unwrap_err(), pill_proto::terminal::TERMINAL_INPUT_SEQ_ZERO);
    assert!(none_sent(&mut sent[0]));

    lines.full.lock().unwrap().insert(2);
    let refused = TerminalEventKind::InputRefused { viewer_id: "tab".into(), seq: 3, reason: pill_proto::terminal::TERMINAL_INPUT_FULL.into() };
    live(&terminals, &studio, "t1", refused.clone());
    for line in [1, 2] {
        assert_eq!(lines.events(line), std::slice::from_ref(&refused), "line {line}");
    }
    assert!(lines.sent.lock().unwrap().iter().all(|(_, _, bounded)| !bounded), "a refusal was sent as output that may be let go");
    live(&terminals, &studio, "t9", refused);
    assert!(none_sent(&mut sent[0]), "a refusal of a terminal nobody watches unsubscribed it");
}

/// P2-3: an unsubscribe that arrives after a subscribe on the same line wins,
/// however late that subscribe is taken up or answered; a subscribe that
/// arrives after the unsubscribe goes on.
#[tokio::test]
async fn an_unsubscribe_right_after_a_subscribe_wins_however_late_it_is_answered() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    let wanted = Wanted::TerminalSubscribe { node: studio.clone(), terminal_id: "t1".into(), after_seq: None };
    let unsubscribe = Wanted::TerminalUnsubscribe { node: studio.clone(), terminal_id: "t1".into() };

    // Let go of before it was even taken up (its owner's look still waited).
    terminals.arrived(1, 50, &wanted);
    assert!(terminals.now(1, 51, &unsubscribe).unwrap().is_ok());
    assert_eq!(terminals.subscribe(1, 50, studio.clone(), "t1".into(), None).await.unwrap_err(), UNSUBSCRIBED_SINCE);
    assert!(none_sent(&mut sent[0]), "the node was asked for a terminal let go of");
    assert!(terminals.viewers(&studio, "t1").is_empty());

    // Let go of while the node was asked: no replay, and the node told.
    terminals.arrived(1, 52, &wanted);
    let asked = terminals.subscribe(1, 52, studio.clone(), "t1".into(), None);
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        assert!(terminals.now(1, 53, &unsubscribe).unwrap().is_ok());
        assert_eq!(next(&mut sent[0]).await, HubTerminalFrame::Unsubscribe { terminal_id: "t1".into() });
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![data(1)], gap: false });
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert_eq!(got.unwrap_err(), UNSUBSCRIBED_SINCE);
    assert!(lines.events(1).is_empty(), "a replay went to a line that let go");
    assert!(terminals.viewers(&studio, "t1").is_empty());

    // Asked again after: it goes on.
    terminals.arrived(1, 54, &wanted);
    let asked = terminals.subscribe(1, 54, studio.clone(), "t1".into(), None);
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![data(1)], gap: false });
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert!(matches!(got, Ok(FeedFrame::TerminalSubscribed(_))));
    assert_eq!(lines.seqs(1), [1]);
    assert_eq!(terminals.viewers(&studio, "t1"), [1]);

    // An unsubscribe of a terminal the line never asked for keeps nothing.
    let other = Wanted::TerminalUnsubscribe { node: studio.clone(), terminal_id: "never".into() };
    assert!(terminals.now(1, 55, &other).unwrap().is_ok());
    assert!(!super::locked(&terminals.state).unsubscribed.contains_key(&(1, (studio.clone(), "never".to_owned()))));
    terminals.line_closed(1);
    assert!(super::locked(&terminals.state).unsubscribed.is_empty() && super::locked(&terminals.state).arrivals.is_empty());
}

/// P2-4: a viewer told it lagged while its subscribe was answered is sent no
/// stale replay, and stays lagged until it subscribes again (from the start).
#[tokio::test]
async fn a_lag_while_a_subscribe_is_answered_sends_no_stale_replay() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    // The node let output go while line 1's subscribe was answered.
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", Some(2), vec![data(3), data(4)], || {
        live(&terminals, &studio, "t1", TerminalEventKind::Lagged { earliest_seq: 5 });
    })
    .await;
    assert_eq!(lines.events(1), [TerminalEventKind::Lagged { earliest_seq: 5 }], "a stale replay followed the lag");
    live(&terminals, &studio, "t1", data(6));
    assert_eq!(lines.events(1).len(), 1, "a lagged viewer was sent output");

    // So many live events came while line 2 was answered that it lagged.
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![data(1)], || {
        for seq in 7..7 + super::PENDING_MOST as u64 + 1 {
            live(&terminals, &studio, "t1", data(seq));
        }
    })
    .await;
    assert_eq!(lines.events(2), [TerminalEventKind::Lagged { earliest_seq: 1 }]);

    // Subscribed again from the start: it goes on.
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(9000)], || {}).await;
    live(&terminals, &studio, "t1", data(9001));
    assert_eq!(lines.seqs(1), [9000, 9001]);
}

/// P2-5: a replay is pushed a piece at a time, each waiting for room; a line
/// that makes none in time is told it lagged, never sent a hole.
#[tokio::test]
async fn a_replay_waits_for_room_and_a_line_that_never_makes_it_lags() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    lines.full.lock().unwrap().insert(1);
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(1), data(2)], || {}).await;
    assert_eq!(lines.events(1), [TerminalEventKind::Lagged { earliest_seq: 1 }]);

    // Room made a little later: the replay waited for it.
    lines.full.lock().unwrap().insert(2);
    let full = lines.full.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        full.lock().unwrap().remove(&2);
    });
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![data(1), data(2)], || {}).await;
    assert_eq!(lines.seqs(2), [1, 2]);
    assert_eq!(lines.waited.lock().unwrap().iter().filter(|line| **line == 2).count(), 2, "each piece waited for room");
}

/// P2-6 + P2-7: a replay's pieces come ahead of its answer and are taken
/// only from the node asked, for the terminal asked; an answer of another
/// kind, terminal or node satisfies nothing; and each hub's asks start at a
/// number of its own.
#[tokio::test]
async fn replay_pieces_and_answers_are_taken_only_as_asked() {
    let (studio, laptop) = (node(1), node(2));
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true), (laptop.clone(), true)]);
    let asked = terminals.subscribe(1, 5, studio.clone(), "t1".into(), None);
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        assert!(req >= 1 << 32, "{req}");
        let piece = |of: &str, seq: u64| NodeTerminalFrame::Replay { req, terminal_id: of.into(), event: data(seq) };
        terminals.from_node(&studio, piece("t1", 1));
        terminals.from_node(&studio, piece("other", 90));
        terminals.from_node(&laptop, piece("t1", 91));
        terminals.from_node(&studio, piece("t1", 2));
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t2"), replay: vec![], gap: false });
        reply(&terminals, &studio, req, TerminalReply::Sessions { sessions: vec![] });
        reply(&terminals, &laptop, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![], gap: false });
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![data(3)], gap: false });
    };
    let (got, ()) = tokio::join!(asked, answer);
    let FeedFrame::TerminalSubscribed(subscribed) = got.unwrap() else { panic!() };
    assert_eq!(subscribed.session.id, "t1");
    assert_eq!(lines.seqs(1), [1, 2, 3]);

    let asked = terminals.status(6, studio.clone(), "t1".into());
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Session { session: session(&studio, "t9") });
        reply(&terminals, &studio, req, TerminalReply::Sessions { sessions: vec![session(&studio, "t1")] });
        reply(&terminals, &studio, req, TerminalReply::Session { session: session(&studio, "t1") });
    };
    let (got, ()) = tokio::join!(asked, answer);
    let FeedFrame::TerminalStatus(status) = got.unwrap() else { panic!() };
    assert_eq!(status.session.id, "t1");

    // Another hub's asks start elsewhere.
    let (again, _, mut sent_again) = router(&[(studio.clone(), true)]);
    let asking = again.status(7, studio.clone(), "t1".into());
    let peek = async {
        let theirs = req_of(&next(&mut sent_again[0]).await);
        let ours = super::first_req();
        assert!((1 << 32..1 << 52).contains(&theirs), "{theirs}");
        assert_ne!(theirs, ours);
        again.node_down(&studio);
    };
    let (_, ()) = tokio::join!(asking, peek);
}

/// M3: nothing is pushed to a line, and no frame made for one, under the
/// router's lock: a line's push that looks at the router never waits on it.
#[tokio::test]
async fn nothing_is_pushed_under_the_routers_lock() {
    #[derive(Clone)]
    struct LooksIn {
        lines: Lines,
        terminals: Arc<std::sync::OnceLock<std::sync::Weak<Terminals>>>,
    }
    impl LooksIn {
        fn look(&self) {
            if let Some(terminals) = self.terminals.get().and_then(std::sync::Weak::upgrade) {
                assert!(terminals.state.try_lock().is_ok(), "pushed under the router's lock");
            }
        }
    }
    impl ToLines for LooksIn {
        fn to_lines(&self, lines: &[u64], frame: &FeedFrame, bounded: bool) -> Vec<(u64, LinePush)> {
            self.look();
            self.lines.to_lines(lines, frame, bounded)
        }
        fn to_line_wait<'a>(&'a self, line: u64, frame: &'a FeedFrame, wait: Duration, still: &'a (dyn Fn() -> bool + Send + Sync)) -> Pushing<'a> {
            self.look();
            self.lines.to_line_wait(line, frame, wait, still)
        }
    }
    let studio = node(1);
    let outbox = Outbox::default();
    let terminals = Arc::new(Terminals::new(outbox.clone()));
    let lines = Lines::default();
    let looks = LooksIn { lines: lines.clone(), terminals: Arc::new(std::sync::OnceLock::new()) };
    let _ = looks.terminals.set(Arc::downgrade(&terminals));
    terminals.set_lines(looks);
    let (line, mut rx) = outbox.line();
    outbox.put(&studio, 1, line);
    terminals.node_up(&studio, &[TERMINAL_PTY_FEATURE.to_owned()]);

    subscribe(&terminals, &mut rx, &studio, 1, "t1", None, vec![data(1)], || live(&terminals, &studio, "t1", data(2))).await;
    live(&terminals, &studio, "t1", data(3));
    lines.full.lock().unwrap().insert(1);
    live(&terminals, &studio, "t1", data(4));
    lines.full.lock().unwrap().clear();
    live(&terminals, &studio, "t1", TerminalEventKind::InputRefused { viewer_id: "v".into(), seq: 1, reason: "r".into() });
    live(&terminals, &studio, "t1", TerminalEventKind::Lagged { earliest_seq: 5 });
    terminals.node_down(&studio);
    terminals.node_up(&studio, &[TERMINAL_PTY_FEATURE.to_owned()]);
    assert_eq!(lines.seqs(1), [1, 2, 3]);
    assert!(lines.events(1).iter().any(|event| matches!(event, TerminalEventKind::Lagged { earliest_seq: 4 })));
}

// --- Step 4b (Review 2) ------------------------------------------------------

/// Review 2 F1: a node's `Lagged` while a replay piece waits for room: the
/// waiting piece and every one after it are let go, so none follows the
/// `Lagged` on the line.
#[tokio::test]
async fn a_lag_while_a_replay_waits_for_room_lets_the_rest_of_it_go() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    // The node's `Lagged` arrives while piece 1 of 3 waits for room.
    lines.full.lock().unwrap().insert(2);
    let asked = terminals.subscribe(2, 22, studio.clone(), "t1".into(), None);
    let answer = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![data(1), data(2), data(3)], gap: false });
        tokio::time::sleep(Duration::from_millis(40)).await;
        live(&terminals, &studio, "t1", TerminalEventKind::Lagged { earliest_seq: 4 });
        lines.full.lock().unwrap().remove(&2);
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert!(matches!(got, Ok(FeedFrame::TerminalSubscribed(_))));
    let events = lines.events(2);
    let lagged = events.iter().position(|event| matches!(event, TerminalEventKind::Lagged { .. })).expect("told it lagged");
    assert!(events[lagged + 1..].iter().all(|event| event.seq().is_none()), "a replay piece followed the `Lagged`: {events:?}");
    assert!(lines.seqs(2).is_empty(), "a stale replay piece went: {events:?}");
}

/// Review 2 F1: a second subscribe of the same line takes over while the
/// first one's replay waits for room: nothing of the first one's replay
/// goes after that.
#[tokio::test]
async fn a_subscribe_taken_over_mid_replay_sends_nothing_more() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    lines.full.lock().unwrap().insert(1);
    let first = terminals.subscribe(1, 41, studio.clone(), "t1".into(), None);
    let then = async {
        let req = req_of(&next(&mut sent[0]).await);
        reply(&terminals, &studio, req, TerminalReply::Subscribed { session: session(&studio, "t1"), replay: vec![data(1), data(2), data(3)], gap: false });
        tokio::time::sleep(Duration::from_millis(30)).await;
        // The same line subscribes again: room is made once it has taken over.
        let full = lines.full.clone();
        subscribe(&terminals, &mut sent[0], &studio, 1, "t1", Some(5), vec![data(6)], move || {
            full.lock().unwrap().clear();
        })
        .await
    };
    let (first, second) = tokio::join!(first, then);
    assert!(matches!(first, Ok(FeedFrame::TerminalSubscribed(_))));
    assert!(matches!(second, FeedFrame::TerminalSubscribed(_)));
    assert_eq!(lines.seqs(1), [6], "the first subscribe's replay went after the second took over");
    assert_eq!(terminals.viewers(&studio, "t1"), [1]);
}

/// Review 2 M-a: an unsubscribe that lands while a subscribe's node is
/// looked at (between its two looks at the router) still undoes it.
#[tokio::test]
async fn an_unsubscribe_while_a_subscribe_is_taken_up_still_wins() {
    let studio = node(1);
    let (terminals, _lines, mut sent) = router(&[(studio.clone(), true)]);
    let wanted = Wanted::TerminalSubscribe { node: studio.clone(), terminal_id: "t1".into(), after_seq: None };
    terminals.arrived(1, 60, &wanted);
    // The stamp stays until the viewer is made: an unsubscribe now sees it.
    assert!(super::locked(&terminals.state).arrivals.contains_key(&(1, 60)));
    assert!(terminals.now(1, 61, &Wanted::TerminalUnsubscribe { node: studio.clone(), terminal_id: "t1".into() }).unwrap().is_ok());
    assert_eq!(terminals.subscribe(1, 60, studio.clone(), "t1".into(), None).await.unwrap_err(), UNSUBSCRIBED_SINCE);
    assert!(none_sent(&mut sent[0]));
    assert!(super::locked(&terminals.state).arrivals.is_empty(), "a stamp was left behind");
}

/// The same, landing just there: after the subscribe's first look at the
/// router, before its viewer is made. Its stamp still stands then, so the
/// unsubscribe sees what it undoes.
#[tokio::test]
async fn an_unsubscribe_as_a_subscribes_node_is_looked_at_still_wins() {
    let studio = node(1);
    let (terminals, _lines, mut sent) = router(&[(studio.clone(), true)]);
    terminals.arrived(1, 60, &Wanted::TerminalSubscribe { node: studio.clone(), terminal_id: "t1".into(), after_seq: None });
    let unsubscribe = Wanted::TerminalUnsubscribe { node: studio.clone(), terminal_id: "t1".into() };
    let ran = Arc::new(Mutex::new(false));
    let told = ran.clone();
    *super::locked(&terminals.taking_up) = Some(Box::new(move |terminals| {
        assert!(terminals.now(1, 61, &unsubscribe).unwrap().is_ok());
        *told.lock().unwrap() = true;
    }));
    let subscribed = tokio::time::timeout(Duration::from_secs(5), terminals.subscribe(1, 60, studio.clone(), "t1".into(), None)).await;
    assert_eq!(subscribed.expect("it went on to ask the node").unwrap_err(), UNSUBSCRIBED_SINCE);
    assert!(*ran.lock().unwrap(), "nothing landed in between");
    assert!(none_sent(&mut sent[0]));
    assert!(terminals.viewers(&studio, "t1").is_empty());
    assert!(super::locked(&terminals.state).arrivals.is_empty(), "a stamp was left behind");
}

/// What is held for a viewer while its subscribe is answered is bounded in
/// bytes as well as in events: a burst of large ones is told it lagged, and
/// as many as fit are all sent.
#[tokio::test]
async fn what_waits_for_a_viewer_is_bounded_in_bytes() {
    let studio = node(1);
    let (terminals, lines, mut sent) = router(&[(studio.clone(), true)]);
    let large = |seq: u64| TerminalEventKind::Data { seq, data_b64: "A".repeat(64 * 1024) };
    let fit = (super::PENDING_BYTES_MOST / (64 * 1024)) as u64;
    subscribe(&terminals, &mut sent[0], &studio, 1, "t1", None, vec![data(1)], || {
        for seq in 2..2 + fit {
            live(&terminals, &studio, "t1", large(seq));
        }
    })
    .await;
    assert_eq!(lines.seqs(1), (1..2 + fit).collect::<Vec<_>>());
    subscribe(&terminals, &mut sent[0], &studio, 2, "t1", None, vec![data(1)], || {
        for seq in 100..100 + fit + 1 {
            live(&terminals, &studio, "t1", large(seq));
        }
    })
    .await;
    assert_eq!(lines.events(2), [TerminalEventKind::Lagged { earliest_seq: 1 }]);
}

/// Whether a node holds an open shell is what the node itself lists: one
/// that has exited is none, nor is any of a node away or from before. One
/// that answers nothing is taken to hold one, only for so long, however
/// many times it is asked meanwhile.
#[tokio::test(start_paused = true)]
async fn an_open_shell_is_its_nodes_word_and_silence_counts_only_so_long() {
    let (studio, older, away) = (node(1), node(2), node(3));
    let (terminals, _, mut sent) = router(&[(studio.clone(), true), (older.clone(), false)]);
    assert_eq!(terminals.open_shell(&older).await, Shells::None);
    assert_eq!(terminals.open_shell(&away).await, Shells::Away);
    assert!(none_sent(&mut sent[1]) && !terminals.may_hold_shell(&older) && !terminals.may_hold_shell(&away));

    let exited = TerminalSessionInfo { exited: true, ..session(&studio, "a") };
    for (sessions, open) in [(vec![], Shells::None), (vec![exited.clone()], Shells::None), (vec![exited, session(&studio, "b")], Shells::Open { busy: false }), (vec![TerminalSessionInfo { busy: true, ..session(&studio, "c") }], Shells::Open { busy: true })] {
        let answer = async {
            let order = next(&mut sent[0]).await;
            assert!(matches!(order, HubTerminalFrame::List { .. }), "{order:?}");
            reply(&terminals, &studio, req_of(&order), TerminalReply::Sessions { sessions });
        };
        assert_eq!(tokio::join!(terminals.open_shell(&studio), answer).0, open);
    }

    // Silent: held to have one, however often it is asked, then no longer.
    let silent = tokio::time::Instant::now();
    for _ in 0..20 {
        assert_eq!(terminals.open_shell(&studio).await, Shells::Unheard);
        assert!(terminals.may_hold_shell(&studio));
    }
    // From the first ask it left unanswered to the end, not the last.
    tokio::time::advance(SHELLS_UNHEARD_MOST - silent.elapsed()).await;
    assert_eq!(terminals.open_shell(&studio).await, Shells::Unheard);
    assert!(!terminals.may_hold_shell(&studio), "never for good");
    // Heard again: counted afresh.
    while sent[0].try_recv().is_ok() {}
    let answer = async {
        let order = next(&mut sent[0]).await;
        reply(&terminals, &studio, req_of(&order), TerminalReply::Sessions { sessions: vec![] });
    };
    assert_eq!(tokio::join!(terminals.open_shell(&studio), answer).0, Shells::None);
    assert_eq!(terminals.open_shell(&studio).await, Shells::Unheard);
    assert!(terminals.may_hold_shell(&studio));

    // It goes away as it is asked: nothing is open on it.
    while sent[0].try_recv().is_ok() {}
    let goes = async {
        next(&mut sent[0]).await;
        terminals.node_down(&studio);
    };
    assert_eq!(tokio::join!(terminals.open_shell(&studio), goes).0, Shells::Away);
    assert!(!terminals.may_hold_shell(&studio));
}

/// A machine's clipboard is asked only of a node that says it reads one (one
/// that has terminals alone is told so by a reason of the clipboard's own,
/// one that has neither by the terminal's), answered to the ask alone (never
/// pushed to a line that watches), and a node's refusal is passed on in its
/// own words.
#[tokio::test]
async fn a_clipboard_is_asked_of_a_node_that_reads_one_and_answered_to_the_ask_alone() {
    let (old, new, away) = (node(1), node(2), node(3));
    let (terminals, lines, mut sent) = router(&[(old.clone(), true), (new.clone(), true)]);
    assert_eq!(terminals.clipboard(1, old.clone()).await.unwrap_err(), TERMINAL_CLIPBOARD_NODE_TOO_OLD);
    // Clients tell an old node by how the terminal's own reason begins.
    assert!(TERMINAL_CLIPBOARD_NODE_TOO_OLD.starts_with("Update this machine's Pill Node") && TERMINAL_NODE_TOO_OLD.starts_with("Update this machine's Pill Node"));
    terminals.node_up(&old, &[]);
    assert_eq!(terminals.clipboard(1, old.clone()).await.unwrap_err(), TERMINAL_NODE_TOO_OLD);
    terminals.node_up(&old, &[TERMINAL_PTY_FEATURE.to_owned()]);
    assert!(none_sent(&mut sent[0]), "a node from before it was asked");
    assert_eq!(terminals.clipboard(2, away).await.unwrap_err(), TERMINAL_MACHINE_OFFLINE);

    terminals.node_up(&new, &[TERMINAL_PTY_FEATURE.to_owned(), TERMINAL_CLIPBOARD_FEATURE.to_owned()]);
    subscribe(&terminals, &mut sent[1], &new, 1, "t1", None, vec![], || {}).await;
    let asked = terminals.clipboard(3, new.clone());
    let answer = async {
        let order = next(&mut sent[1]).await;
        assert!(matches!(order, HubTerminalFrame::ClipboardRead { .. }), "{order:?}");
        let clipboard = |text: &str| TerminalReply::Clipboard { text: pill_proto::terminal::ClipboardText(text.into()) };
        // Another node's word, and an answer of another kind, are none to it.
        reply(&terminals, &old, req_of(&order), clipboard("another's"));
        reply(&terminals, &new, req_of(&order), TerminalReply::Sessions { sessions: vec![] });
        reply(&terminals, &new, req_of(&order), clipboard("one\ntwo"));
    };
    let (got, ()) = tokio::join!(asked, answer);
    let FeedFrame::TerminalClipboard(got) = got.unwrap() else { panic!() };
    assert_eq!((got.req, got.text.as_str()), (3, "one\ntwo"));
    assert!(lines.seqs(1).is_empty(), "a clipboard was pushed to a line");

    let asked = terminals.clipboard(4, new.clone());
    let answer = async {
        let order = next(&mut sent[1]).await;
        reply(&terminals, &new, req_of(&order), TerminalReply::Failed { error: TERMINAL_CLIPBOARD_EMPTY.into() });
    };
    let (got, ()) = tokio::join!(asked, answer);
    assert_eq!(got.unwrap_err(), TERMINAL_CLIPBOARD_EMPTY);
}
