//! A runtime's background processes, shared between its driver and the host
//! through [`crate::TurnControl`].
//!
//! The driver owns the list: it publishes the runtime's authoritative set
//! (Claude's `background_tasks_changed` shells, Codex's commands that outlived
//! their turn) and records where each one's output can be read. The host
//! watches the list, reads output on request, and asks for a process to be
//! stopped; the driver turns that into the agent's own stop request, and the
//! process leaves the list when the agent reports it gone.
//!
//! It also keeps what the agent WAITS on once its turn has ended: work that
//! will wake it when it ends. That is only true of a runtime that wakes its
//! agent on its own ([`BackgroundWork::set_wakes`]: Claude Code re-invokes
//! the model when a background task finishes, Muse starts a wake turn;
//! Codex leaves a finished background terminal unread, live-verified on
//! 0.167). On such a runtime its background agents always count (they
//! report back), as does a background command a subagent ran (Claude
//! reports it back to the agent when it ends); a process of the agent's own
//! counts only once the agent says it waits on it ([`BackgroundWork::mark`]):
//! a dev server it left running is no wait. A mark lasts as long as its
//! process is listed.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU8, Ordering};

use tokio::sync::{Notify, watch};
use zeron_proto::{BackgroundTask, BackgroundTaskOutput, WaitingKind, WaitingOn};

/// Output kept per process the driver buffers itself (Codex output deltas),
/// and read from the end of an output file at most.
pub const OUTPUT_TAIL_BYTES: usize = 16 * 1024;

/// Where a background process's output can be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputSource {
    /// A file the agent writes the output to (Claude's task output files).
    File(PathBuf),
    /// Output the driver received on the wire, kept as its last
    /// [`OUTPUT_TAIL_BYTES`].
    Buffer { text: String, truncated: bool },
}

/// A mark the runtime can't honour ([`BackgroundWork::mark`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MarkRefused {
    /// This runtime doesn't wake its agent when background work ends: the
    /// agent must wait for the work inside its turn.
    NoWake,
    /// The mark named no ids, and this runtime doesn't take a nameless one
    /// ([`BackgroundWork::set_allows_nameless_wait`]).
    NeedsIds,
}

/// Which of the ids a mark named are background processes listed now.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MarkOutcome {
    pub matched: Vec<String>,
    pub unmatched: Vec<String>,
}

#[derive(Default)]
struct Waits {
    /// The runtime wakes its agent when background work ends.
    wakes: bool,
    /// Its background agents now, oldest first.
    agents: Vec<WaitingOn>,
    /// Listed processes the agent said it waits on.
    marked: HashSet<String>,
    /// Other ids the agent was shown for a listed process, by its id
    /// ([`BackgroundWork::set_aliases`]).
    aliases: HashMap<String, Vec<String>>,
    /// A mark naming no ids is taken ([`BackgroundWork::set_allows_nameless_wait`]).
    allows_nameless: bool,
    /// The processes already listed when the current turn began
    /// ([`BackgroundWork::note_turn_start`]): a nameless mark leaves them be.
    prior_turn: HashSet<String>,
}

pub(crate) struct BackgroundWork {
    tasks: watch::Sender<Vec<BackgroundTask>>,
    outputs: Mutex<HashMap<String, OutputSource>>,
    stops: Mutex<VecDeque<String>>,
    stop_requested: Notify,
    waits: Mutex<Waits>,
    waiting: watch::Sender<Vec<WaitingOn>>,
    woke: Notify,
    /// How many wake turns the runtime has started ([`Self::watch_wakes`]).
    wake_seq: watch::Sender<u64>,
    /// Whether the runtime said, as its last turn ended, that more turns
    /// are queued behind it ([`Self::set_turns_queued`]): 0 unsaid, 1 none,
    /// 2 some.
    turns_queued: AtomicU8,
}

impl Default for BackgroundWork {
    fn default() -> Self {
        Self {
            tasks: watch::Sender::new(Vec::new()),
            outputs: Mutex::default(),
            stops: Mutex::default(),
            stop_requested: Notify::new(),
            waits: Mutex::default(),
            waiting: watch::Sender::new(Vec::new()),
            woke: Notify::new(),
            wake_seq: watch::Sender::new(0),
            turns_queued: AtomicU8::new(0),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl BackgroundWork {
    /// Driver: the runtime's whole set now. Output of a process that leaves
    /// the list is dropped with it (output of one not yet listed — a
    /// foreground command that may outlive its turn — is kept).
    pub fn set(&self, tasks: Vec<BackgroundTask>) {
        {
            let current = self.tasks.borrow();
            let mut outputs = lock(&self.outputs);
            for gone in current
                .iter()
                .filter(|t| !tasks.iter().any(|n| n.id == t.id))
            {
                outputs.remove(&gone.id);
            }
        }
        self.tasks.send_if_modified(|current| {
            if *current == tasks {
                return false;
            }
            *current = tasks;
            true
        });
        // A mark (and the other ids it goes by) ends with its process.
        {
            let listed = self.tasks.borrow();
            let mut waits = lock(&self.waits);
            waits.marked.retain(|id| listed.iter().any(|t| &t.id == id));
            waits.aliases.retain(|id, _| listed.iter().any(|t| &t.id == id));
            waits.prior_turn.retain(|id| listed.iter().any(|t| &t.id == id));
        }
        self.publish_waiting();
    }

    pub fn watch(&self) -> watch::Receiver<Vec<BackgroundTask>> {
        self.tasks.subscribe()
    }

    /// Driver: whether this runtime wakes its agent when background work
    /// ends. Off (the default), nothing is ever waited on.
    pub fn set_wakes(&self, wakes: bool) {
        lock(&self.waits).wakes = wakes;
        self.publish_waiting();
    }

    /// Driver: the runtime's background agents now, its whole set.
    pub fn set_agents(&self, agents: Vec<WaitingOn>) {
        lock(&self.waits).agents = agents;
        self.publish_waiting();
    }

    /// Whether this runtime wakes its agent when background work ends
    /// ([`Self::set_wakes`]).
    pub(crate) fn wakes(&self) -> bool {
        lock(&self.waits).wakes
    }

    /// Whether the runtime has background agents now: work of its own that
    /// asks the model, unlike a background shell. A subagent's background
    /// command the driver lists beside them ([`WaitingKind::Process`]) is
    /// waited on, but is a shell all the same: it asks no model while it
    /// runs, and its end's wake is held by the driver's own wake hold.
    pub fn has_agents(&self) -> bool {
        lock(&self.waits)
            .agents
            .iter()
            .any(|w| w.kind == WaitingKind::Agent)
    }

    /// Driver: the other ids the runtime showed its agent for each listed
    /// process, by the process's id, its whole set (Muse Code shows a
    /// yielded command's `work_id`, `session_id` and `chunk_id`, never the
    /// id it lists the process by). [`Self::mark`] takes any of them. An
    /// entry goes with its process.
    pub fn set_aliases(&self, aliases: HashMap<String, Vec<String>>) {
        let listed = self.tasks.borrow();
        let mut waits = lock(&self.waits);
        waits.aliases = aliases;
        waits.aliases.retain(|id, _| listed.iter().any(|t| &t.id == id));
    }

    /// Driver: whether a mark naming no ids is taken (off by default, when
    /// it is refused with [`MarkRefused::NeedsIds`]). For a runtime that
    /// can hand its agent's call no arguments: Muse Code 1.5.0 calls a tool
    /// whose schema its `tool_search` never showed with `{}`.
    pub fn set_allows_nameless_wait(&self, allows: bool) {
        lock(&self.waits).allows_nameless = allows;
    }

    /// Driver: a turn begins. The processes listed now are an earlier
    /// turn's (a dev server left running): a nameless mark leaves them be.
    pub fn note_turn_start(&self) {
        let listed = self.tasks.borrow();
        lock(&self.waits).prior_turn = listed.iter().map(|t| t.id.clone()).collect();
    }

    /// Host: the agent says it waits on these background processes (or, with
    /// `waiting` false, no longer). Only processes listed now match, by
    /// their id or another id the agent was shown for one
    /// ([`Self::set_aliases`]); `matched` says each id as given.
    ///
    /// Naming none, where the runtime takes it
    /// ([`Self::set_allows_nameless_wait`], else [`MarkRefused::NeedsIds`]):
    /// waiting, the processes this turn started, and those already marked
    /// (a wake turn's call confirms them), never an earlier turn's;
    /// not waiting, every mark. `matched` lists them by id.
    pub fn mark(&self, ids: &[String], waiting: bool) -> Result<MarkOutcome, MarkRefused> {
        let mut outcome = MarkOutcome::default();
        {
            let listed = self.tasks.borrow();
            let mut waits = lock(&self.waits);
            if !waits.wakes {
                return Err(MarkRefused::NoWake);
            }
            if ids.is_empty() {
                if !waits.allows_nameless {
                    return Err(MarkRefused::NeedsIds);
                }
                let targets: Vec<String> = listed
                    .iter()
                    .filter(|t| {
                        if waiting {
                            !waits.prior_turn.contains(&t.id) || waits.marked.contains(&t.id)
                        } else {
                            waits.marked.contains(&t.id)
                        }
                    })
                    .map(|t| t.id.clone())
                    .collect();
                for target in &targets {
                    if waiting {
                        waits.marked.insert(target.clone());
                    } else {
                        waits.marked.remove(target);
                    }
                }
                outcome.matched = targets;
            }
            for id in ids {
                let id = id.trim();
                if id.is_empty() || outcome.matched.iter().chain(&outcome.unmatched).any(|seen| seen == id) {
                    continue;
                }
                let targets: Vec<String> = listed
                    .iter()
                    .filter(|t| {
                        t.id == id
                            || waits
                                .aliases
                                .get(&t.id)
                                .is_some_and(|aliases| aliases.iter().any(|alias| alias == id))
                    })
                    .map(|t| t.id.clone())
                    .collect();
                if targets.is_empty() {
                    outcome.unmatched.push(id.to_owned());
                    continue;
                }
                for target in targets {
                    if waiting {
                        waits.marked.insert(target);
                    } else {
                        waits.marked.remove(&target);
                    }
                }
                outcome.matched.push(id.to_owned());
            }
        }
        self.publish_waiting();
        Ok(outcome)
    }

    /// Host: the person says the agent isn't waiting on anything it marked
    /// (Stop waiting). Its background agents still count.
    pub fn clear_marks(&self) {
        lock(&self.waits).marked.clear();
        self.publish_waiting();
    }

    /// Host: what the agent waits on now, as it changes: its background
    /// agents, then the processes it marked, oldest first. Empty on a runtime
    /// that doesn't wake its agent.
    pub fn watch_waiting(&self) -> watch::Receiver<Vec<WaitingOn>> {
        self.waiting.subscribe()
    }

    /// Driver: the runtime started a turn of its own, to deliver background
    /// work that ended (a wake turn).
    pub fn note_wake(&self) {
        self.wake_seq.send_modify(|n| *n = n.saturating_add(1));
        self.woke.notify_one();
    }

    /// Host: resolves once per [`Self::note_wake`] (wakes noted while
    /// nobody waits fold into one).
    pub async fn woke(&self) {
        self.woke.notified().await;
    }

    /// Host: how many wakes were noted ([`Self::note_wake`]), as it changes:
    /// unlike [`Self::woke`], a burst of wakes noted at once is counted
    /// one by one.
    pub fn watch_wakes(&self) -> watch::Receiver<u64> {
        self.wake_seq.subscribe()
    }

    /// Driver, as a turn ends: whether the runtime has more turns queued
    /// behind it (`None`: it didn't say).
    pub fn set_turns_queued(&self, queued: Option<bool>) {
        let code = match queued {
            None => 0,
            Some(false) => 1,
            Some(true) => 2,
        };
        self.turns_queued.store(code, Ordering::Release);
    }

    /// Host, at a turn's end: what the driver said of turns queued behind
    /// it ([`Self::set_turns_queued`]), said once.
    pub fn take_turns_queued(&self) -> Option<bool> {
        match self.turns_queued.swap(0, Ordering::AcqRel) {
            1 => Some(false),
            2 => Some(true),
            _ => None,
        }
    }

    fn publish_waiting(&self) {
        let now: Vec<WaitingOn> = {
            let listed = self.tasks.borrow();
            let waits = lock(&self.waits);
            if !waits.wakes {
                Vec::new()
            } else {
                waits
                    .agents
                    .iter()
                    .cloned()
                    .chain(
                        listed
                            .iter()
                            .filter(|t| waits.marked.contains(&t.id))
                            // A subagent's shell is awaited already.
                            .filter(|t| !waits.agents.iter().any(|a| a.id == t.id))
                            .map(|t| WaitingOn {
                                id: t.id.clone(),
                                kind: WaitingKind::Process,
                                label: t
                                    .description
                                    .clone()
                                    .filter(|d| !d.trim().is_empty())
                                    .unwrap_or_else(|| t.command.clone()),
                            }),
                    )
                    .collect()
            }
        };
        self.waiting.send_if_modified(|current| {
            if *current == now {
                return false;
            }
            *current = now;
            true
        });
    }

    pub fn set_output(&self, id: &str, source: OutputSource) {
        lock(&self.outputs).insert(id.to_owned(), source);
    }

    /// Driver: `id` ended without ever being listed.
    pub fn clear_output(&self, id: &str) {
        lock(&self.outputs).remove(id);
    }

    /// Driver: output the wire delivered for `id`, kept as its tail.
    pub fn append_output(&self, id: &str, chunk: &str) {
        let mut outputs = lock(&self.outputs);
        let source = outputs
            .entry(id.to_owned())
            .or_insert_with(|| OutputSource::Buffer {
                text: String::new(),
                truncated: false,
            });
        if let OutputSource::Buffer { text, truncated } = source {
            text.push_str(chunk);
            if text.len() > OUTPUT_TAIL_BYTES {
                let cut = ceil_char_boundary(text, text.len() - OUTPUT_TAIL_BYTES);
                text.drain(..cut);
                *truncated = true;
            }
        }
    }

    /// Host: the output of a listed process, or `None` when it is not listed.
    /// Reads a file source from disk: call it off the async runtime.
    pub fn output(&self, id: &str) -> Option<BackgroundTaskOutput> {
        if !self.tasks.borrow().iter().any(|t| t.id == id) {
            return None;
        }
        let source = lock(&self.outputs).get(id).cloned();
        Some(match source {
            None => BackgroundTaskOutput::default(),
            Some(OutputSource::Buffer { text, truncated }) => BackgroundTaskOutput {
                text: plain_text(&text),
                truncated,
            },
            Some(OutputSource::File(path)) => {
                let (text, truncated) = read_tail(&path, OUTPUT_TAIL_BYTES).unwrap_or_default();
                BackgroundTaskOutput {
                    text: plain_text(&text),
                    truncated,
                }
            }
        })
    }

    /// Host: ask the driver to stop `id`. False when it is not listed.
    pub fn request_stop(&self, id: &str) -> bool {
        if !self.tasks.borrow().iter().any(|t| t.id == id) {
            return false;
        }
        lock(&self.stops).push_back(id.to_owned());
        self.stop_requested.notify_one();
        true
    }

    /// Driver: the next process the host asked to stop.
    pub async fn stop_requested(&self) -> String {
        loop {
            // Registered before the queue is checked, so a request that
            // lands in between still wakes this wait.
            let notified = self.stop_requested.notified();
            if let Some(id) = lock(&self.stops).pop_front() {
                return id;
            }
            notified.await;
        }
    }
}

fn ceil_char_boundary(text: &str, mut at: usize) -> usize {
    while at < text.len() && !text.is_char_boundary(at) {
        at += 1;
    }
    at
}

/// The last `max` bytes of `path`, from the first whole line inside them,
/// and whether anything before was cut.
fn read_tail(path: &std::path::Path, max: usize) -> std::io::Result<(String, bool)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(max as u64);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::with_capacity((len - start) as usize);
    file.take(max as u64).read_to_end(&mut bytes)?;
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if start > 0
        && let Some(newline) = text.find('\n')
    {
        text.drain(..=newline);
    }
    Ok((text, start > 0))
}

/// Output as it reads on a terminal, without the terminal: escape sequences
/// dropped, carriage-return rewrites (progress bars) collapsed to what the
/// line finally said, and no trailing blank lines.
pub fn plain_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut line = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                // CSI: parameters and intermediates up to a final byte.
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ST.
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' if chars.peek() == Some(&'\n') => {}
            '\r' => line.clear(),
            '\n' => {
                out.push_str(&line);
                out.push('\n');
                line.clear();
            }
            '\t' => line.push_str("    "),
            c if c.is_control() => {}
            c => line.push(c),
        }
    }
    out.push_str(&line);
    out.truncate(out.trim_end().len());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str) -> BackgroundTask {
        BackgroundTask {
            id: id.into(),
            command: format!("run {id}"),
            description: None,
            started_at: chrono::Utc::now(),
        }
    }

    #[test]
    fn plain_text_drops_escapes_and_collapses_rewrites() {
        assert_eq!(
            plain_text(
                "\u{1b}[32mok\u{1b}[0m\r\nbuild 10%\rbuild 100%\n\u{1b}]0;title\u{7}done\n\n"
            ),
            "ok\nbuild 100%\ndone"
        );
    }

    #[test]
    fn buffered_output_keeps_its_tail() {
        let work = BackgroundWork::default();
        work.set(vec![task("a")]);
        work.append_output("a", &"x".repeat(OUTPUT_TAIL_BYTES));
        work.append_output("a", "\nlast line");
        let output = work.output("a").unwrap();
        assert!(output.truncated);
        assert!(output.text.ends_with("last line"));
        assert!(output.text.len() <= OUTPUT_TAIL_BYTES);
    }

    #[test]
    fn file_output_starts_at_a_whole_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.output");
        let mut body = String::new();
        for i in 0..4000 {
            body.push_str(&format!("line {i}\n"));
        }
        std::fs::write(&path, &body).unwrap();
        let work = BackgroundWork::default();
        work.set(vec![task("a")]);
        work.set_output("a", OutputSource::File(path));
        let output = work.output("a").unwrap();
        assert!(output.truncated);
        assert!(output.text.starts_with("line "), "{}", &output.text[..20]);
        assert!(output.text.ends_with("line 3999"));
    }

    #[test]
    fn only_listed_processes_answer_and_stop() {
        let work = BackgroundWork::default();
        work.set(vec![task("a")]);
        work.append_output("a", "hello");
        assert!(work.output("b").is_none());
        assert!(!work.request_stop("b"));
        assert!(work.request_stop("a"));
        work.set(Vec::new());
        assert!(work.output("a").is_none(), "gone with the process");
    }

    fn agent(id: &str) -> WaitingOn {
        WaitingOn { id: id.into(), kind: WaitingKind::Agent, label: format!("agent {id}") }
    }

    #[test]
    fn nothing_is_waited_on_where_the_runtime_never_wakes_its_agent() {
        let work = BackgroundWork::default();
        work.set(vec![task("a")]);
        work.set_agents(vec![agent("x")]);
        assert_eq!(work.mark(&["a".into()], true), Err(MarkRefused::NoWake));
        assert!(work.watch_waiting().borrow().is_empty());
    }

    #[test]
    fn agents_always_count_and_processes_only_once_marked() {
        let work = BackgroundWork::default();
        work.set_wakes(true);
        work.set(vec![task("dev"), task("tests")]);
        let waiting = work.watch_waiting();
        assert!(waiting.borrow().is_empty(), "a process left running is no wait");
        work.set_agents(vec![agent("x")]);
        let outcome = work.mark(&["tests".into(), "gone".into(), "tests".into()], true).unwrap();
        assert_eq!(outcome, MarkOutcome { matched: vec!["tests".into()], unmatched: vec!["gone".into()] });
        let ids: Vec<String> = waiting.borrow().iter().map(|w| w.id.clone()).collect();
        assert_eq!(ids, ["x", "tests"]);
        assert_eq!(waiting.borrow()[1].label, "run tests");
        // The process ending takes its mark with it: listed again later
        // (a reused id), it isn't waited on unless marked again.
        work.set(vec![task("dev")]);
        work.set(vec![task("dev"), task("tests")]);
        let ids: Vec<String> = waiting.borrow().iter().map(|w| w.id.clone()).collect();
        assert_eq!(ids, ["x"]);
        // Unmarked, and the person's Stop waiting: agents still count.
        work.mark(&["dev".into()], true).unwrap();
        work.mark(&["dev".into()], false).unwrap();
        work.mark(&["tests".into()], true).unwrap();
        work.clear_marks();
        let ids: Vec<String> = waiting.borrow().iter().map(|w| w.id.clone()).collect();
        assert_eq!(ids, ["x"]);
        work.set_agents(Vec::new());
        assert!(waiting.borrow().is_empty());
    }

    /// Muse Code shows its agent a yielded command's `work_id`,
    /// `session_id` and `chunk_id`, never the id it lists the process by:
    /// any of them marks it, `matched` says each as given, and they go with
    /// the process.
    #[test]
    fn a_process_is_marked_by_any_id_its_agent_was_shown() {
        let work = BackgroundWork::default();
        work.set_wakes(true);
        work.set(vec![task("item-1"), task("item-2")]);
        work.set_aliases(HashMap::from([
            ("item-1".to_owned(), vec!["work.v1.a".to_owned(), "1".to_owned(), "exec-1-1".to_owned()]),
            ("item-2".to_owned(), vec!["work.v1.b".to_owned(), "2".to_owned()]),
            ("gone".to_owned(), vec!["work.v1.c".to_owned()]),
        ]));
        let waiting = work.watch_waiting();
        let outcome = work.mark(&["work.v1.a".into(), "1".into(), "exec-1-1".into(), "work.v1.c".into()], true).unwrap();
        assert_eq!(outcome.matched, ["work.v1.a", "1", "exec-1-1"]);
        assert_eq!(outcome.unmatched, ["work.v1.c"], "an alias of no listed process");
        let ids = || waiting.borrow().iter().map(|w| w.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(), ["item-1"]);
        // Its own id still marks it; an alias takes the mark back.
        work.mark(&["item-2".into()], true).unwrap();
        assert_eq!(ids(), ["item-1", "item-2"]);
        work.mark(&["2".into()], false).unwrap();
        assert_eq!(ids(), ["item-1"]);
        // Its aliases go with it: a process listed later under the same
        // `session_id` is not marked by an earlier mark, nor named by them
        // until the driver says so.
        work.set(vec![task("item-2")]);
        assert!(ids().is_empty());
        work.set(vec![task("item-2"), task("item-3")]);
        assert_eq!(work.mark(&["exec-1-1".into()], true).unwrap().unmatched, ["exec-1-1"]);
        assert!(ids().is_empty());
    }

    /// A mark naming no ids is refused where the runtime doesn't take one
    /// (any but Muse Code), and blank ids never stand for "all".
    #[test]
    fn a_nameless_mark_is_refused_unless_the_runtime_takes_it() {
        let work = BackgroundWork::default();
        work.set_wakes(true);
        work.set(vec![task("a"), task("b")]);
        assert_eq!(work.mark(&[], true), Err(MarkRefused::NeedsIds));
        work.set_allows_nameless_wait(true);
        let waiting = work.watch_waiting();
        let outcome = work.mark(&[" ".into(), String::new()], true).unwrap();
        assert_eq!(outcome, MarkOutcome::default(), "blank ids name nothing");
        assert!(waiting.borrow().is_empty());
    }

    /// Where the runtime takes it, a nameless mark is the processes this
    /// turn started, never a dev server an earlier turn left running; a
    /// wake turn's nameless call confirms what is marked; not waiting, it
    /// takes every mark back.
    #[test]
    fn a_nameless_mark_is_this_turns_work_and_what_is_already_marked() {
        let work = BackgroundWork::default();
        work.set_wakes(true);
        work.set_allows_nameless_wait(true);
        let waiting = work.watch_waiting();
        let ids = || waiting.borrow().iter().map(|w| w.id.clone()).collect::<Vec<_>>();
        assert_eq!(work.mark(&[], true).unwrap(), MarkOutcome::default(), "nothing running");
        // Turn 1 leaves a dev server running.
        work.note_turn_start();
        work.set(vec![task("dev")]);
        // Turn 2 starts a build and waits on it, by no name.
        work.note_turn_start();
        work.set(vec![task("dev"), task("build")]);
        assert_eq!(work.mark(&[], true).unwrap().matched, ["build"]);
        assert_eq!(ids(), ["build"], "the earlier turn's dev server is no wait");
        // The wake turn (turn 3) runs tests and waits again by no name: the
        // build it still waits on stays marked, the dev server stays out.
        work.note_turn_start();
        work.set(vec![task("dev"), task("build"), task("tests")]);
        assert_eq!(work.mark(&[], true).unwrap().matched, ["build", "tests"]);
        assert_eq!(ids(), ["build", "tests"]);
        // A named mark still reaches an earlier turn's process.
        work.mark(&["dev".into()], true).unwrap();
        assert_eq!(ids(), ["dev", "build", "tests"]);
        // Not waiting, by no name: every mark goes.
        assert_eq!(work.mark(&[], false).unwrap().matched, ["dev", "build", "tests"]);
        assert!(ids().is_empty());
        // An earlier turn's ids go with their processes: a reused id is this
        // turn's work again.
        work.set(Vec::new());
        work.set(vec![task("dev")]);
        assert_eq!(work.mark(&[], true).unwrap().matched, ["dev"]);
    }

    #[tokio::test]
    async fn a_wake_reaches_the_host() {
        let work = std::sync::Arc::new(BackgroundWork::default());
        let host = work.clone();
        let waiter = tokio::spawn(async move { host.woke().await });
        tokio::task::yield_now().await;
        work.note_wake();
        waiter.await.unwrap();
    }

    #[tokio::test]
    async fn a_stop_request_reaches_the_driver() {
        let work = std::sync::Arc::new(BackgroundWork::default());
        work.set(vec![task("a")]);
        let driver = work.clone();
        let waiter = tokio::spawn(async move { driver.stop_requested().await });
        tokio::task::yield_now().await;
        assert!(work.request_stop("a"));
        assert_eq!(waiter.await.unwrap(), "a");
    }
}
