//! Standalone terminals, routed: a member's client lines on one side, the
//! nodes and cloud sandboxes that hold the PTYs on the other
//! ([`pill_proto::terminal`]). Nothing of a terminal is ever written to the
//! record: what passes through here lives in memory for as long as a line
//! watches it.
//!
//! - **Asks** (`open`, `list`, `subscribe`, `status`, `close`, and a
//!   machine's `clipboard`, from a node that says it reads one) go to the
//!   terminal's node under a `req` of the hub's own and are answered when
//!   it answers. A node that never said [`TERMINAL_PTY_FEATURE`] is never
//!   sent one: the member is told to update it. A list of every machine's
//!   terminals asks each at once and waits [`TERMINAL_LIST_WAIT_MS`] at
//!   most for each.
//!   Each ask goes under a `req` that starts at a number of this instance's
//!   own ([`first_req`]), and an answer is taken only from the node asked,
//!   of the kind asked, and for the terminal asked: one a node held from
//!   before a restart satisfies nothing.
//! - **Typing** (`input`, `resize`, `unsubscribe`) is taken on the line's
//!   own task, in the order it came ([`Terminals::now`]), and passed to the
//!   node without waiting: only a line that subscribed to the terminal may.
//!   Input is numbered from 1 (`seq` 0 is refused); input the node does not
//!   write is said to the viewers ([`TerminalEventKind::InputRefused`]).
//! - **Order**: a subscribe is stamped as it arrives on its line
//!   ([`Terminals::arrived`]), before it waits on anything; an unsubscribe
//!   of the same terminal on the same line after it wins, however late the
//!   subscribe is answered.
//! - **Viewers**: the lines subscribed to each terminal. The node sends a
//!   terminal's live events while it has any, once, and each goes to every
//!   viewer, each `seq` once. A viewer that subscribes to a terminal others
//!   watch already is sent the output it lacks alone (its replay, then
//!   what came while it was asked), never the others again.
//! - **Backpressure**: live output is sent a line only while its queue,
//!   and its terminal budget within it, have room. A line that has none is
//!   told [`TerminalEventKind::Lagged`] (which must arrive) and sent nothing
//!   more of that terminal until it subscribes again: it never shows output
//!   with a hole in it. A replay is pushed a piece at a time, each waiting
//!   for room ([`REPLAY_WAIT`] at most), never a burst into a full queue; a
//!   viewer that lags while its subscribe is answered is sent no stale
//!   replay. Nothing is pushed to a line under the router's lock.
//! - A line's end lets go of its viewers; the last viewer's end tells the
//!   node to stop sending, and the shell keeps running. A node's going away
//!   and coming back is told its viewers ([`TerminalEventKind::NodeState`]),
//!   who subscribe again from the last `seq` they have.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use pill_proto::client::{FeedFrame, Wanted};
use pill_proto::terminal::{
    HubTerminalFrame, NodeTerminalFrame, TerminalAck, TerminalClipboardGot, TerminalEventFrame, TerminalEventKind, TerminalListed, TerminalNodeNote, TerminalOpenReq, TerminalOpened, TerminalReply, TerminalSessionInfo,
    TerminalStatusGot, TerminalSubscribed, TERMINAL_CLIPBOARD_FEATURE, TERMINAL_CLIPBOARD_NODE_TOO_OLD, TERMINAL_CLIPBOARD_WAIT_MS, TERMINAL_INPUT_SEQ_ZERO, TERMINAL_LIST_WAIT_MS, TERMINAL_MACHINE_OFFLINE, TERMINAL_NODE_TOO_OLD, TERMINAL_PTY_FEATURE, TERMINAL_REPLAY_BYTES,
};
use pill_proto::wire::HubFrame;
use pill_proto::NodeId;
use pill_sync::LinePush;
use tokio::sync::oneshot;

use crate::outbox::Outbox;

/// How long the hub waits for a node's answer to a terminal's ask.
const ANSWER: Duration = Duration::from_secs(20);

/// How long the hub waits for a node's clipboard: the node's own bound on
/// reading it ([`TERMINAL_CLIPBOARD_WAIT_MS`]), and the way there and back
/// of up to 1 MiB.
const CLIPBOARD_ANSWER: Duration = Duration::from_millis(TERMINAL_CLIPBOARD_WAIT_MS + 7_000);

/// How long a node may go without saying what it holds and still be taken
/// to hold an open shell: a connected one from the first ask it left
/// unanswered ([`Terminals::may_hold_shell`]), a sandbox whose link is down
/// from when a shell was last seen open in it
/// ([`crate::sandbox_links::SandboxLinks`]). Time, never how many asks: a
/// full provider asks many in seconds. A slow one is never put to sleep
/// under a shell, one that says nothing never keeps its sandbox awake for
/// good. Several of the reaper's sweeps
/// ([`crate::config::Config::sandbox_check_ms`]).
pub const SHELLS_UNHEARD_MOST: Duration = Duration::from_secs(5 * 60);

/// The most live events held for a viewer while its subscribe is answered:
/// past it, it is told it lagged.
const PENDING_MOST: usize = 4096;

/// The most base64 of output held for a viewer meanwhile, past which it is
/// told it lagged too: as much as its line holds of terminals' output. A
/// burst's events are up to 64 KiB each, and [`PENDING_MOST`] of those
/// would be hundreds of megabytes.
const PENDING_BYTES_MOST: usize = 2 * 1024 * 1024;

/// How long one piece of a replay waits for room on its line: past it, the
/// viewer is told it lagged.
pub const REPLAY_WAIT: Duration = Duration::from_secs(5);

/// The most base64 a subscribe's replay pieces hold, from one node: the
/// node's window and more. Past it the rest is not kept, and the viewer
/// starts over.
const REPLAY_HELD_MOST: usize = TERMINAL_REPLAY_BYTES * 2;

/// Why a line may not type into, resize or let go of a terminal: it never
/// subscribed to it.
pub const NOT_SUBSCRIBED: &str = "Subscribe to this terminal first";

/// Why a subscribe is answered with nothing: the line let go of the
/// terminal after asking.
pub const UNSUBSCRIBED_SINCE: &str = "This terminal was let go of after it was asked for";

/// A terminal, by its node and its id there.
type Key = (NodeId, String);

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The first `req` of this instance's asks: a number of its own, from the
/// same nonce its file orders carry ([`crate::files::order_nonce`]), so an
/// answer a node held from before a hub restart never meets an ask of this
/// one. Above 2³², below 2⁵² (exact as a JSON number anywhere).
fn first_req() -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    crate::files::order_nonce().hash(&mut hasher);
    (1u64 << 32) + hasher.finish() % ((1u64 << 52) - (1u64 << 32))
}

/// A future of a test's or the feed's own.
pub type Pushing<'a> = Pin<Box<dyn Future<Output = LinePush> + Send + 'a>>;

/// Where the hub's terminal frames to client lines go: the feed, once it is
/// up ([`crate::clients::Lines`]), or a test's own.
pub trait ToLines: Send + Sync + 'static {
    /// A frame for each of `lines`, kept nowhere. `bounded`: a terminal's
    /// output, sent only while a line's queue (and its terminal budget)
    /// has room ([`LinePush::Full`] when not); otherwise it must arrive.
    fn to_lines(&self, lines: &[u64], frame: &FeedFrame, bounded: bool) -> Vec<(u64, LinePush)>;

    /// A terminal's output for `line`, as `to_lines` bounded, waiting
    /// `wait` at most for the room it lacks. `still` is asked as it would
    /// be queued, atomically with queueing it on that line: when it says no,
    /// nothing is queued ([`LinePush::Withdrawn`]).
    fn to_line_wait<'a>(&'a self, line: u64, frame: &'a FeedFrame, wait: Duration, still: &'a (dyn Fn() -> bool + Send + Sync)) -> Pushing<'a>;
}

impl ToLines for crate::clients::Lines {
    fn to_lines(&self, lines: &[u64], frame: &FeedFrame, bounded: bool) -> Vec<(u64, LinePush)> {
        crate::clients::Lines::to_lines(self, lines, frame, bounded)
    }

    fn to_line_wait<'a>(&'a self, line: u64, frame: &'a FeedFrame, wait: Duration, still: &'a (dyn Fn() -> bool + Send + Sync)) -> Pushing<'a> {
        Box::pin(crate::clients::Lines::to_line_wait(self, line, frame, wait, still))
    }
}

/// What a connected node said at its welcome.
#[derive(Clone, Copy, Debug)]
struct Said {
    pty: bool,
    /// It reads its machine's clipboard ([`TERMINAL_CLIPBOARD_FEATURE`]).
    clipboard: bool,
    /// When the first ask of whether it holds an open shell that it has not
    /// answered since was sent ([`Terminals::open_shell`]); None: it
    /// answered the last.
    unheard_since: Option<tokio::time::Instant>,
}

/// What is known of the shells on a node ([`Terminals::open_shell`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shells {
    /// It says one is open. `busy`: one of them runs a program other than
    /// its shell in its foreground ([`TerminalSessionInfo::busy`]).
    Open { busy: bool },
    /// It says none is, or is of a build with no terminals.
    None,
    /// Connected, it did not answer.
    Unheard,
    /// Not connected: nothing is known of them.
    Away,
}

/// What an ask waits for: an answer of this kind, for this terminal.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Expect {
    Open,
    List,
    Subscribe(String),
    Status(String),
    Close(String),
    Clipboard,
}

impl Expect {
    /// Whether `reply` answers this ask: a refusal always does; anything
    /// else only of the kind asked, of the terminal asked.
    fn takes(&self, reply: &TerminalReply) -> bool {
        match (self, reply) {
            (_, TerminalReply::Failed { .. } | TerminalReply::Unknown) => true,
            (Expect::Open, TerminalReply::Session { .. }) => true,
            (Expect::List, TerminalReply::Sessions { .. }) => true,
            (Expect::Clipboard, TerminalReply::Clipboard { .. }) => true,
            (Expect::Subscribe(id), TerminalReply::Subscribed { session, .. }) => &session.id == id,
            (Expect::Status(id) | Expect::Close(id), TerminalReply::Session { session }) => &session.id == id,
            _ => false,
        }
    }
}

/// A node's whole answer: its reply, and a subscribe's replay pieces that
/// came ahead of it (`overflow`: more came than is kept).
struct Answer {
    reply: TerminalReply,
    replay: Vec<TerminalEventKind>,
    overflow: bool,
}

/// An ask waiting for its node.
struct Asked {
    node: NodeId,
    expect: Expect,
    to: oneshot::Sender<Answer>,
    replay: Vec<TerminalEventKind>,
    replay_bytes: usize,
    overflow: bool,
}

/// Live events held for a viewer while its subscribe is answered.
#[derive(Debug, Default)]
struct Pending {
    events: Vec<TerminalEventKind>,
    /// The bytes they hold ([`event_bytes`]).
    bytes: usize,
}

impl Pending {
    /// Holds `event` too: false, and nothing held, when there is no room
    /// ([`PENDING_MOST`], [`PENDING_BYTES_MOST`]).
    fn hold(&mut self, event: &TerminalEventKind) -> bool {
        let bytes = event_bytes(event);
        if self.events.len() >= PENDING_MOST || self.bytes + bytes > PENDING_BYTES_MOST {
            return false;
        }
        self.bytes += bytes;
        self.events.push(event.clone());
        true
    }
}

/// About the bytes an event holds: its output's.
fn event_bytes(event: &TerminalEventKind) -> usize {
    match event {
        TerminalEventKind::Data { data_b64, .. } => data_b64.len(),
        _ => 16,
    }
}

/// One line watching one terminal.
#[derive(Debug, Default)]
struct Viewer {
    /// The last `seq` it was sent (or had, as it said).
    last: u64,
    /// Its subscribe is still being answered (or its replay sent): live
    /// events wait here.
    pending: Option<Pending>,
    /// Told [`TerminalEventKind::Lagged`]: nothing more until it
    /// subscribes again.
    lagged: bool,
    /// The subscribe that made it, by its place in its line's order
    /// ([`Terminals::arrived`]).
    generation: u64,
}

#[derive(Default)]
struct State {
    nodes: HashMap<NodeId, Said>,
    waiting: HashMap<u64, Asked>,
    viewers: HashMap<Key, HashMap<u64, Viewer>>,
    by_line: HashMap<u64, HashSet<Key>>,
    /// The connected nodes a terminal of which was watched since that was
    /// last asked ([`Terminals::take_watched`]).
    watched: HashSet<NodeId>,
    /// Counts the subscribes and unsubscribes as they arrive.
    generation: u64,
    /// Each subscribe's terminal and place in order as it arrived, by line
    /// and `req`, until it is taken up.
    arrivals: HashMap<(u64, u64), (Key, u64)>,
    /// Each line's last unsubscribe of each terminal, by its place in
    /// order: a subscribe that arrived before it is undone by it.
    unsubscribed: HashMap<(u64, Key), u64>,
}

impl State {
    fn next_generation(&mut self) -> u64 {
        self.generation += 1;
        self.generation
    }

    /// Whether `line` let go of `key` after a subscribe of `generation`.
    fn let_go_since(&self, line: u64, key: &Key, generation: u64) -> bool {
        self.unsubscribed.get(&(line, key.clone())).is_some_and(|since| *since >= generation)
    }
}

#[cfg(test)]
type TakingUp = Box<dyn FnOnce(&Terminals) + Send>;

/// The hub's standalone terminals.
pub struct Terminals {
    outbox: Outbox,
    lines: OnceLock<Box<dyn ToLines>>,
    next: AtomicU64,
    state: Mutex<State>,
    /// A test's own, run once by a subscribe between its two looks at the
    /// router (while it looks whether its node is ready).
    #[cfg(test)]
    taking_up: Mutex<Option<TakingUp>>,
}

fn event_frame(key: &Key, event: TerminalEventKind) -> FeedFrame {
    FeedFrame::TerminalEvent(TerminalEventFrame { node: key.0.clone(), terminal_id: key.1.clone(), event })
}

impl Terminals {
    pub fn new(outbox: Outbox) -> Terminals {
        Terminals {
            outbox,
            lines: OnceLock::new(),
            next: AtomicU64::new(first_req()),
            state: Mutex::new(State::default()),
            #[cfg(test)]
            taking_up: Mutex::new(None),
        }
    }

    /// Where frames to client lines go, from the feed's start on.
    pub fn set_lines(&self, lines: impl ToLines) {
        let _ = self.lines.set(Box::new(lines));
    }

    /// Pushes to lines: never called under the router's lock.
    fn push(&self, lines: &[u64], frame: &FeedFrame, bounded: bool) -> Vec<(u64, LinePush)> {
        match self.lines.get() {
            Some(to) if !lines.is_empty() => to.to_lines(lines, frame, bounded),
            _ => lines.iter().map(|line| (*line, LinePush::Gone)).collect(),
        }
    }

    async fn push_wait(&self, line: u64, frame: &FeedFrame, still: &(dyn Fn() -> bool + Send + Sync)) -> LinePush {
        match self.lines.get() {
            Some(to) => to.to_line_wait(line, frame, REPLAY_WAIT, still).await,
            None => LinePush::Gone,
        }
    }

    // --- nodes ---------------------------------------------------------------

    /// A node or sandbox link was welcomed, saying `features`. Its viewers
    /// (from before it went away) are told it is back.
    pub fn node_up(&self, node: &NodeId, features: &[String]) {
        let says = |what: &str| features.iter().any(|feature| feature == what);
        let (pty, clipboard) = (says(TERMINAL_PTY_FEATURE), says(TERMINAL_CLIPBOARD_FEATURE));
        let lines = {
            let mut state = locked(&self.state);
            state.nodes.insert(node.clone(), Said { pty, clipboard, unheard_since: None });
            Self::lines_of_node(&mut state, node)
        };
        self.say_node_state(node, lines, true);
    }

    /// A node or sandbox link went away: whoever waits on it is told, and
    /// its viewers are told it is gone (they stay viewers, and subscribe
    /// again once it is back).
    pub fn node_down(&self, node: &NodeId) {
        let lines = {
            let mut state = locked(&self.state);
            if state.nodes.remove(node).is_none() {
                return;
            }
            state.watched.remove(node);
            // Dropped: each ask waiting on it hears it went away.
            state.waiting.retain(|_, asked| &asked.node != node);
            Self::lines_of_node(&mut state, node)
        };
        self.say_node_state(node, lines, false);
    }

    /// The viewers of `node`'s terminals, each reset to wait for its next
    /// subscribe.
    fn lines_of_node(state: &mut State, node: &NodeId) -> Vec<(String, Vec<u64>)> {
        state
            .viewers
            .iter_mut()
            .filter(|((of, _), _)| of == node)
            .map(|((_, id), viewers)| {
                for viewer in viewers.values_mut() {
                    viewer.pending = None;
                    viewer.lagged = true;
                }
                (id.clone(), viewers.keys().copied().collect())
            })
            .collect()
    }

    fn say_node_state(&self, node: &NodeId, terminals: Vec<(String, Vec<u64>)>, online: bool) {
        for (id, lines) in terminals {
            let frame = event_frame(&(node.clone(), id), TerminalEventKind::NodeState { online });
            self.push(&lines, &frame, false);
        }
    }

    /// Whether `node` may be asked for a terminal now: connected, and from
    /// a build that says [`TERMINAL_PTY_FEATURE`].
    pub(crate) fn ready(&self, node: &NodeId) -> Result<(), String> {
        let said = locked(&self.state).nodes.get(node).copied();
        match said {
            _ if !self.outbox.connected(node) => Err(TERMINAL_MACHINE_OFFLINE.into()),
            Some(Said { pty: true, .. }) => Ok(()),
            Some(Said { pty: false, .. }) => Err(TERMINAL_NODE_TOO_OLD.into()),
            None => Err(TERMINAL_MACHINE_OFFLINE.into()),
        }
    }

    /// Whether a terminal can be opened on `node` now ([`Terminals::ready`]).
    pub(crate) fn offers(&self, node: &NodeId) -> bool {
        self.ready(node).is_ok()
    }

    /// Whether a shell is open on `node` now, watched or not, as the node
    /// itself says (the hub keeps no count of its own that an exit or a drop
    /// it never heard of could leave standing). One whose shell has exited
    /// is none, though its output is still there to read.
    pub(crate) async fn open_shell(&self, node: &NodeId) -> Shells {
        // Not ready: connected all the same, it takes no terminals.
        let unready = || if self.outbox.connected(node) && locked(&self.state).nodes.contains_key(node) { Shells::None } else { Shells::Away };
        if !self.offers(node) {
            return unready();
        }
        let asked = tokio::time::Instant::now();
        let answer = self.ask(node, Expect::List, |req| HubTerminalFrame::List { req }, Duration::from_millis(TERMINAL_LIST_WAIT_MS)).await;
        let shells = match answer {
            Ok(Answer { reply: TerminalReply::Sessions { sessions }, .. }) if sessions.iter().any(|session| !session.exited) => Shells::Open { busy: sessions.iter().any(|session| session.busy && !session.exited) },
            Ok(Answer { reply: TerminalReply::Sessions { .. }, .. }) => Shells::None,
            // It went away as it was asked.
            _ if !self.offers(node) => return unready(),
            _ => Shells::Unheard,
        };
        if let Some(said) = locked(&self.state).nodes.get_mut(node) {
            said.unheard_since = (shells == Shells::Unheard).then(|| said.unheard_since.unwrap_or(asked));
        }
        shells
    }

    /// Whether `node`, which did not answer [`Terminals::open_shell`], is
    /// still taken to hold one: for [`SHELLS_UNHEARD_MOST`] from the first
    /// ask it left unanswered.
    pub(crate) fn may_hold_shell(&self, node: &NodeId) -> bool {
        locked(&self.state).nodes.get(node).is_some_and(|said| said.pty && said.unheard_since.is_none_or(|since| since.elapsed() < SHELLS_UNHEARD_MOST))
    }

    /// Whether a member watches a terminal on `node` now, or has since this
    /// was last asked: typing into one is watching it, as only its viewers
    /// may.
    pub(crate) fn take_watched(&self, node: &NodeId) -> bool {
        let mut state = locked(&self.state);
        let since = state.watched.remove(node);
        since || state.viewers.keys().any(|(of, _)| of == node)
    }

    /// Sends `node` an order made under a new `req`, and waits for its
    /// answer (of the kind `expect` says), `wait` at most.
    async fn ask(&self, node: &NodeId, expect: Expect, order: impl FnOnce(u64) -> HubTerminalFrame, wait: Duration) -> Result<Answer, String> {
        /// Takes the ask off the waiting list however it ends.
        struct Waiting<'a>(&'a Terminals, u64);
        impl Drop for Waiting<'_> {
            fn drop(&mut self) {
                locked(&self.0.state).waiting.remove(&self.1);
            }
        }
        let req = self.next.fetch_add(1, Ordering::Relaxed);
        let (to, answer) = oneshot::channel();
        locked(&self.state).waiting.insert(req, Asked { node: node.clone(), expect, to, replay: Vec::new(), replay_bytes: 0, overflow: false });
        let _waiting = Waiting(self, req);
        if !self.outbox.send(node, &HubFrame::Terminal(order(req))) {
            return Err(TERMINAL_MACHINE_OFFLINE.into());
        }
        match tokio::time::timeout(wait, answer).await {
            Ok(Ok(Answer { reply: TerminalReply::Failed { error }, .. })) => Err(error),
            Ok(Ok(Answer { reply: TerminalReply::Unknown, .. })) => Err("The machine answered something this hub does not know".into()),
            Ok(Ok(answer)) => Ok(answer),
            Ok(Err(_)) => Err(crate::files::MACHINE_WENT_AWAY.into()),
            Err(_) => Err(crate::files::MACHINE_DID_NOT_ANSWER.into()),
        }
    }

    /// A node's terminal frame: an answer (or a piece of one) to whoever
    /// waits for it, or a live event to the terminal's viewers.
    pub fn from_node(&self, node: &NodeId, frame: NodeTerminalFrame) {
        match frame {
            NodeTerminalFrame::Reply { req, reply } => {
                let mut state = locked(&self.state);
                // Only from the node it was asked of, of the kind and the
                // terminal asked: a stale answer satisfies nothing.
                if !state.waiting.get(&req).is_some_and(|asked| &asked.node == node && asked.expect.takes(&reply)) {
                    return;
                }
                let Some(asked) = state.waiting.remove(&req) else { return };
                drop(state);
                let _ = asked.to.send(Answer { reply, replay: asked.replay, overflow: asked.overflow });
            }
            NodeTerminalFrame::Replay { req, terminal_id, event } => {
                let mut state = locked(&self.state);
                let Some(asked) = state.waiting.get_mut(&req) else { return };
                if &asked.node != node || asked.expect != Expect::Subscribe(terminal_id) || event.seq().is_none() {
                    return;
                }
                let size = event_bytes(&event);
                if asked.replay_bytes + size > REPLAY_HELD_MOST {
                    asked.overflow = true;
                } else {
                    asked.replay_bytes += size;
                    asked.replay.push(event);
                }
            }
            NodeTerminalFrame::Event { terminal_id, event } => self.event(node, terminal_id, event),
            NodeTerminalFrame::Unknown => {}
        }
    }

    /// A terminal's live event, to each of its viewers that lacks it.
    fn event(&self, node: &NodeId, terminal_id: String, event: TerminalEventKind) {
        let key = (node.clone(), terminal_id);
        match &event {
            TerminalEventKind::Unknown | TerminalEventKind::NodeState { .. } => return,
            // A refusal of input: to every viewer, whichever typed it (a
            // viewer knows its own `viewer_id`), and it must arrive.
            TerminalEventKind::InputRefused { .. } => {
                let lines: Vec<u64> = locked(&self.state).viewers.get(&key).map(|viewers| viewers.keys().copied().collect()).unwrap_or_default();
                self.push(&lines, &event_frame(&key, event), false);
                return;
            }
            _ => {}
        }
        let seq = event.seq();
        let mut lag = Vec::new();
        let live = {
            let mut state = locked(&self.state);
            let Some(viewers) = state.viewers.get_mut(&key) else {
                // Nobody watches it: the node is told to stop sending. Under
                // the lock, as in `forget_viewer`: a subscribe made meanwhile
                // is sent after it, never undone by it.
                self.outbox.send(node, &HubFrame::Terminal(HubTerminalFrame::Unsubscribe { terminal_id: key.1 }));
                return;
            };
            // The node let output go on its own line: every viewer starts over.
            if let TerminalEventKind::Lagged { .. } = event {
                let lines: Vec<u64> = viewers
                    .iter_mut()
                    .filter(|(_, viewer)| !viewer.lagged)
                    .map(|(line, viewer)| {
                        viewer.lagged = true;
                        viewer.pending = None;
                        *line
                    })
                    .collect();
                drop(state);
                self.push(&lines, &event_frame(&key, event), false);
                return;
            }
            let mut live = Vec::new();
            for (line, viewer) in viewers.iter_mut() {
                if viewer.lagged {
                    continue;
                }
                if let Some(pending) = viewer.pending.as_mut() {
                    if !pending.hold(&event) {
                        viewer.pending = None;
                        viewer.lagged = true;
                        lag.push((*line, viewer.last + 1));
                    }
                    continue;
                }
                if let Some(seq) = seq {
                    if seq <= viewer.last {
                        continue;
                    }
                    viewer.last = seq;
                }
                live.push((*line, viewer.generation));
            }
            live
        };
        for (line, earliest) in lag {
            self.push(&[line], &event_frame(&key, TerminalEventKind::Lagged { earliest_seq: earliest }), false);
        }
        if live.is_empty() {
            return;
        }
        let lines: Vec<u64> = live.iter().map(|(line, _)| *line).collect();
        let pushed = self.push(&lines, &event_frame(&key, event), true);
        let pushed = pushed.into_iter().map(|(line, push)| (line, live.iter().find(|(of, _)| *of == line).map_or(0, |(_, generation)| *generation), push)).collect();
        self.after_push(&key, pushed, seq);
    }

    /// What became of output pushed to lines (each by the subscribe that
    /// made its viewer): a line that had no room is told it lagged; one
    /// that is gone stops being a viewer.
    fn after_push(&self, key: &Key, pushed: Vec<(u64, u64, LinePush)>, seq: Option<u64>) {
        let mut lag = Vec::new();
        {
            let mut state = locked(&self.state);
            for (line, generation, push) in pushed {
                match push {
                    LinePush::Sent | LinePush::Withdrawn => {}
                    LinePush::Full => {
                        if let Some(viewer) = state.viewers.get_mut(key).and_then(|viewers| viewers.get_mut(&line)).filter(|viewer| viewer.generation == generation && !viewer.lagged) {
                            viewer.lagged = true;
                            viewer.pending = None;
                            lag.push(line);
                        }
                    }
                    LinePush::Gone => self.forget_viewer(&mut state, key, line),
                }
            }
        }
        if !lag.is_empty() {
            self.push(&lag, &event_frame(key, TerminalEventKind::Lagged { earliest_seq: seq.unwrap_or_default() }), false);
        }
    }

    /// Lets go of one viewer; the last one's end tells the node to stop
    /// sending (the shell keeps running).
    fn forget_viewer(&self, state: &mut State, key: &Key, line: u64) {
        if let Some(keys) = state.by_line.get_mut(&line) {
            keys.remove(key);
            if keys.is_empty() {
                state.by_line.remove(&line);
            }
        }
        let Some(viewers) = state.viewers.get_mut(key) else { return };
        if viewers.remove(&line).is_none() || !viewers.is_empty() {
            return;
        }
        state.viewers.remove(key);
        self.outbox.send(&key.0, &HubFrame::Terminal(HubTerminalFrame::Unsubscribe { terminal_id: key.1.clone() }));
    }

    /// Lets go of line `line`'s viewer of `key` if it is still the one made
    /// by the subscribe of `generation`.
    fn forget_if(&self, line: u64, key: &Key, generation: u64) {
        let mut state = locked(&self.state);
        if state.viewers.get(key).and_then(|viewers| viewers.get(&line)).is_some_and(|viewer| viewer.generation == generation) {
            self.forget_viewer(&mut state, key, line);
        }
    }

    /// A client's line closed: its viewers go, and what it asked with them.
    pub fn line_closed(&self, line: u64) {
        let mut state = locked(&self.state);
        let keys: Vec<Key> = state.by_line.get(&line).map(|keys| keys.iter().cloned().collect()).unwrap_or_default();
        for key in keys {
            self.forget_viewer(&mut state, &key, line);
        }
        state.arrivals.retain(|(of, _), _| *of != line);
        state.unsubscribed.retain(|(of, _), _| *of != line);
    }

    /// The viewers of a terminal: for tests.
    pub fn viewers(&self, node: &NodeId, terminal_id: &str) -> Vec<u64> {
        let mut lines: Vec<u64> = locked(&self.state).viewers.get(&(node.clone(), terminal_id.to_owned())).map(|viewers| viewers.keys().copied().collect()).unwrap_or_default();
        lines.sort_unstable();
        lines
    }

    // --- a client's asks -----------------------------------------------------

    /// An ask of line `line`, as it arrives and before it waits on anything
    /// ([`pill_sync::Rows::arrived`]): a subscribe is stamped with its place
    /// in the line's order.
    pub fn arrived(&self, line: u64, req: u64, wanted: &Wanted) {
        if let Wanted::TerminalSubscribe { node, terminal_id, .. } = wanted {
            let mut state = locked(&self.state);
            let generation = state.next_generation();
            state.arrivals.insert((line, req), ((node.clone(), terminal_id.clone()), generation));
        }
    }

    /// A subscribe stamped as it arrived was refused before it was taken up
    /// (not the owner's): its stamp goes.
    pub fn arrival_refused(&self, line: u64, req: u64) {
        locked(&self.state).arrivals.remove(&(line, req));
    }

    /// Opens a terminal on a machine or sandbox.
    pub async fn open(&self, req: u64, open: TerminalOpenReq) -> Result<FeedFrame, String> {
        self.ready(&open.node)?;
        let TerminalOpenReq { node, cwd, cols, rows, shell } = open;
        let answer = self.ask(&node, Expect::Open, |req| HubTerminalFrame::Open { req, cwd, cols, rows, shell }, ANSWER).await?;
        Ok(FeedFrame::TerminalOpened(TerminalOpened { req, session: session_of(&node, answer.reply)? }))
    }

    /// The terminals of one machine, or of every machine and sandbox
    /// connected now, each asked at once and waited for
    /// [`TERMINAL_LIST_WAIT_MS`] at most. A machine that can't say is noted.
    pub async fn list(&self, req: u64, node: Option<NodeId>) -> Result<FeedFrame, String> {
        let nodes: Vec<NodeId> = match node {
            Some(node) => {
                self.ready(&node)?;
                vec![node]
            }
            None => {
                let mut nodes: Vec<NodeId> = locked(&self.state).nodes.keys().filter(|node| self.outbox.connected(node)).cloned().collect();
                nodes.sort();
                nodes
            }
        };
        let wait = Duration::from_millis(TERMINAL_LIST_WAIT_MS);
        let asked = nodes.iter().map(|node| async move {
            let said = match self.ready(node) {
                Ok(()) => self.ask(node, Expect::List, |req| HubTerminalFrame::List { req }, wait).await.map(|answer| answer.reply),
                Err(why) => Err(why),
            };
            (node.clone(), said)
        });
        let mut sessions = Vec::new();
        let mut notes = Vec::new();
        for (node, said) in futures_util::future::join_all(asked).await {
            match said {
                Ok(TerminalReply::Sessions { sessions: of }) => sessions.extend(of.into_iter().map(|session| TerminalSessionInfo { node: node.clone(), ..session })),
                Ok(_) => notes.push(TerminalNodeNote { node, reason: "The machine answered something else".into() }),
                Err(reason) => notes.push(TerminalNodeNote { node, reason }),
            }
        }
        Ok(FeedFrame::TerminalListed(TerminalListed { req, sessions, notes }))
    }

    /// Line `line` watches a terminal from now on: it is sent what it lacks
    /// after `after_seq` (or the node's whole window), then every live event
    /// of it, each `seq` once. An unsubscribe of it on this line that
    /// arrived after this subscribe undoes it, however late it is answered.
    pub async fn subscribe(&self, line: u64, req: u64, node: NodeId, terminal_id: String, after_seq: Option<u64>) -> Result<FeedFrame, String> {
        let key = (node.clone(), terminal_id.clone());
        // Its stamp stays among the arrivals until the viewer is made (or it
        // is refused): an unsubscribe that lands in between still sees it
        // asked, and stamps a later generation.
        let generation = {
            let mut state = locked(&self.state);
            let generation = match state.arrivals.get(&(line, req)) {
                Some((of, generation)) if *of == key => *generation,
                _ => state.next_generation(),
            };
            if state.let_go_since(line, &key, generation) {
                state.arrivals.remove(&(line, req));
                return Err(UNSUBSCRIBED_SINCE.into());
            }
            generation
        };
        #[cfg(test)]
        if let Some(meanwhile) = locked(&self.taking_up).take() {
            meanwhile(self);
        }
        if let Err(why) = self.ready(&node) {
            locked(&self.state).arrivals.remove(&(line, req));
            return Err(why);
        }
        {
            let mut state = locked(&self.state);
            state.arrivals.remove(&(line, req));
            if state.let_go_since(line, &key, generation) {
                return Err(UNSUBSCRIBED_SINCE.into());
            }
            state.viewers.entry(key.clone()).or_default().insert(line, Viewer { last: after_seq.unwrap_or(0), pending: Some(Pending::default()), lagged: false, generation });
            state.by_line.entry(line).or_default().insert(key.clone());
        }
        let answer = self.ask(&node, Expect::Subscribe(terminal_id.clone()), |req| HubTerminalFrame::Subscribe { req, terminal_id: terminal_id.clone(), after_seq }, ANSWER).await;
        let (session, replay, gap) = match answer {
            Ok(Answer { reply: TerminalReply::Subscribed { session, replay: inline, gap }, replay, overflow }) => {
                // Pieces ahead of the answer, and (from an older node) any
                // in it; more than is kept, and the viewer starts over.
                let mut replay = replay;
                replay.extend(inline);
                (session, replay, gap || overflow)
            }
            Ok(_) => {
                self.forget_if(line, &key, generation);
                return Err("The machine answered something else".into());
            }
            Err(why) => {
                self.forget_if(line, &key, generation);
                return Err(why);
            }
        };
        if self.outbox.connected(&node) {
            locked(&self.state).watched.insert(node.clone());
        }
        let subscribed = FeedFrame::TerminalSubscribed(TerminalSubscribed { req, session: TerminalSessionInfo { node: node.clone(), ..session } });
        // What it lacks, chosen under the lock; pushed with it let go, each
        // piece waiting for room. Live events meanwhile wait in `pending`.
        let mut frames = {
            let mut state = locked(&self.state);
            let let_go = state.let_go_since(line, &key, generation);
            let Some(viewer) = state.viewers.get_mut(&key).and_then(|viewers| viewers.get_mut(&line)).filter(|viewer| viewer.generation == generation) else {
                // Let go of since it asked, or taken over by a later
                // subscribe of the same line (which sends what it lacks).
                return if let_go { Err(UNSUBSCRIBED_SINCE.into()) } else { Ok(subscribed) };
            };
            if viewer.lagged {
                // Told it lagged while it was asked: it starts over, and
                // this replay is stale.
                viewer.pending = None;
                return Ok(subscribed);
            }
            if gap {
                // It lacks more than the node holds: it starts over.
                viewer.lagged = true;
                viewer.pending = None;
                drop(state);
                self.push(&[line], &event_frame(&key, TerminalEventKind::Lagged { earliest_seq: after_seq.unwrap_or(0) + 1 }), false);
                return Ok(subscribed);
            }
            let mut frames = Vec::new();
            for event in replay {
                if let Some(seq) = event.seq() {
                    if seq <= viewer.last {
                        continue;
                    }
                    viewer.last = seq;
                }
                frames.push(event);
            }
            frames
        };
        // Each piece is queued only while this subscribe's viewer is still
        // the line's, and not told it lagged: asked as it is queued, under
        // the line's own lock, so no piece ever follows a `Lagged` or a
        // later subscribe's replay on the line.
        let still = || locked(&self.state).viewers.get(&key).and_then(|viewers| viewers.get(&line)).is_some_and(|viewer| viewer.generation == generation && !viewer.lagged);
        loop {
            for event in std::mem::take(&mut frames) {
                let seq = event.seq();
                let frame = event_frame(&key, event);
                match self.push_wait(line, &frame, &still).await {
                    LinePush::Sent => {}
                    // Lagged, or taken over, since: nothing more of it.
                    LinePush::Withdrawn => return Ok(subscribed),
                    LinePush::Full => {
                        self.after_push(&key, vec![(line, generation, LinePush::Full)], seq);
                        return Ok(subscribed);
                    }
                    LinePush::Gone => {
                        self.forget_if(line, &key, generation);
                        return Ok(subscribed);
                    }
                }
            }
            // What came while it was sent, until nothing more waits: then it
            // is live.
            let mut state = locked(&self.state);
            let Some(viewer) = state.viewers.get_mut(&key).and_then(|viewers| viewers.get_mut(&line)).filter(|viewer| viewer.generation == generation && !viewer.lagged) else {
                return Ok(subscribed);
            };
            let pending = viewer.pending.as_mut().map(std::mem::take).unwrap_or_default();
            for event in pending.events {
                if let Some(seq) = event.seq() {
                    if seq <= viewer.last {
                        continue;
                    }
                    viewer.last = seq;
                }
                frames.push(event);
            }
            if frames.is_empty() {
                viewer.pending = None;
                return Ok(subscribed);
            }
        }
    }

    pub async fn status(&self, req: u64, node: NodeId, terminal_id: String) -> Result<FeedFrame, String> {
        self.ready(&node)?;
        let answer = self.ask(&node, Expect::Status(terminal_id.clone()), |req| HubTerminalFrame::Status { req, terminal_id }, ANSWER).await?;
        Ok(FeedFrame::TerminalStatus(TerminalStatusGot { req, session: session_of(&node, answer.reply)? }))
    }

    /// The text on a machine's clipboard, read by its node because the owner
    /// asked: kept nowhere here. A node from before it is never asked.
    pub async fn clipboard(&self, req: u64, node: NodeId) -> Result<FeedFrame, String> {
        self.ready(&node)?;
        if !locked(&self.state).nodes.get(&node).is_some_and(|said| said.clipboard) {
            return Err(TERMINAL_CLIPBOARD_NODE_TOO_OLD.into());
        }
        let answer = self.ask(&node, Expect::Clipboard, |req| HubTerminalFrame::ClipboardRead { req }, CLIPBOARD_ANSWER).await?;
        match answer.reply {
            TerminalReply::Clipboard { text } => Ok(FeedFrame::TerminalClipboard(TerminalClipboardGot { req, text: text.0 })),
            _ => Err("The machine answered something else".into()),
        }
    }

    /// Ends a terminal's shell: its viewers are sent its exit by its node,
    /// and let go.
    pub async fn close(&self, req: u64, node: NodeId, terminal_id: String) -> Result<FeedFrame, String> {
        self.ready(&node)?;
        let key = (node.clone(), terminal_id.clone());
        let answer = self.ask(&node, Expect::Close(terminal_id.clone()), |req| HubTerminalFrame::Close { req, terminal_id }, ANSWER).await?;
        let closed = session_of(&node, answer.reply)?;
        let lines: Vec<u64> = {
            let mut state = locked(&self.state);
            let lines: Vec<u64> = state.viewers.remove(&key).map(|viewers| viewers.into_keys().collect()).unwrap_or_default();
            for line in &lines {
                if let Some(keys) = state.by_line.get_mut(line) {
                    keys.remove(&key);
                    if keys.is_empty() {
                        state.by_line.remove(line);
                    }
                }
            }
            lines
        };
        // Its other viewers (another device) see it end.
        let ended = TerminalEventKind::Status { busy: false, exited: true, program: None, cwd: None, title: closed.title };
        self.push(&lines, &event_frame(&key, ended), false);
        Ok(FeedFrame::TerminalAck(TerminalAck { req }))
    }

    /// An ask taken on the line's own task, in the order it came, without
    /// waiting: typing, a resize, an unsubscribe. None for any other.
    pub fn now(&self, line: u64, req: u64, wanted: &Wanted) -> Option<Result<FeedFrame, String>> {
        let ack = || Ok(FeedFrame::TerminalAck(TerminalAck { req }));
        Some(match wanted {
            Wanted::TerminalInput { node, terminal_id, viewer_id, seq, data_b64 } => {
                if let Err(why) = self.watched_by(line, node, terminal_id) {
                    return Some(Err(why));
                }
                if *seq == 0 {
                    return Some(Err(TERMINAL_INPUT_SEQ_ZERO.into()));
                }
                if let Err(why) = pill_proto::terminal::decode_input(data_b64) {
                    return Some(Err(why));
                }
                if viewer_id.is_empty() || viewer_id.len() > 128 {
                    return Some(Err("A terminal's input names its viewer".into()));
                }
                let order = HubTerminalFrame::Input { terminal_id: terminal_id.clone(), viewer_id: viewer_id.clone(), seq: *seq, data_b64: data_b64.clone() };
                if self.outbox.send(node, &HubFrame::Terminal(order)) { ack() } else { Err(TERMINAL_MACHINE_OFFLINE.into()) }
            }
            Wanted::TerminalResize { node, terminal_id, cols, rows } => {
                if let Err(why) = self.watched_by(line, node, terminal_id) {
                    return Some(Err(why));
                }
                let order = HubTerminalFrame::Resize { terminal_id: terminal_id.clone(), cols: pill_proto::terminal::clamp_cols(*cols), rows: pill_proto::terminal::clamp_rows(*rows) };
                if self.outbox.send(node, &HubFrame::Terminal(order)) { ack() } else { Err(TERMINAL_MACHINE_OFFLINE.into()) }
            }
            Wanted::TerminalUnsubscribe { node, terminal_id } => {
                let key = (node.clone(), terminal_id.clone());
                let mut state = locked(&self.state);
                // Stamped as it comes: a subscribe of this line that arrived
                // before it, still being answered, is undone by it. (Of a
                // terminal the line never asked for, nothing is kept.)
                let asked = state.by_line.get(&line).is_some_and(|keys| keys.contains(&key)) || state.arrivals.iter().any(|((of, _), (wanted, _))| *of == line && *wanted == key);
                if asked {
                    let generation = state.next_generation();
                    state.unsubscribed.insert((line, key.clone()), generation);
                }
                self.forget_viewer(&mut state, &key, line);
                drop(state);
                ack()
            }
            _ => return None,
        })
    }

    /// Whether `line` watches the terminal (and its node can be reached).
    fn watched_by(&self, line: u64, node: &NodeId, terminal_id: &str) -> Result<(), String> {
        let watches = locked(&self.state).by_line.get(&line).is_some_and(|keys| keys.contains(&(node.clone(), terminal_id.to_owned())));
        if !watches {
            return Err(NOT_SUBSCRIBED.into());
        }
        self.ready(node)
    }
}

/// The terminal a node's answer holds, as of `node`.
fn session_of(node: &NodeId, reply: TerminalReply) -> Result<TerminalSessionInfo, String> {
    match reply {
        TerminalReply::Session { session } | TerminalReply::Subscribed { session, .. } => Ok(TerminalSessionInfo { node: node.clone(), ..session }),
        _ => Err("The machine answered something else".into()),
    }
}

#[cfg(test)]
mod tests;
