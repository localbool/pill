//! A thread's context compacted by a turn of the hub's own (Token Efficiency
//! Fix 3): at a cold boundary, its prompt cache gone, before a turn that
//! would otherwise re-read the whole of it; or when asked
//! (`thread.compact`, its `handoff` kept), before its next turn.
//!
//! The compaction is a turn on its node that runs the harness's own
//! `/compact` ([`wire::StartTurn::compact`]) inside the record's turn: the
//! record is never told it began or ended, its message is never taken from
//! the queue, and once it ends (however it ends, a member's stop aside) the
//! message waiting runs on the compacted session. A thread is compacted so
//! at most once in a turn of the record ([`Runner::compacted_in`]), so a
//! compaction that leaves its context over the mark, or fails, never runs
//! again before the message.

use super::*;

/// Idle past this, a thread's prompt cache is cold: only then is it
/// compacted unasked. At exactly this or under, never.
pub(crate) const COLD_BOUNDARY_MS: Millis = 5 * 60 * 1000;

/// The start of the id of a compaction turn's message: in no queue, and
/// never shown.
pub(crate) const COMPACT_MESSAGE: &str = "compact-";

/// How long a compaction turn runs before its node is told to stop it: its
/// end, however it comes, lets the waiting message run.
pub(crate) const COMPACT_DEADLINE: Duration = Duration::from_secs(15 * 60);

/// What a compaction keeps, said after `/compact`: the phase-boundary
/// checklist.
pub(crate) const CHECKPOINT: &str = "Keep a concise checkpoint: the decisions made and why; current state and files or artifacts changed; open jobs or checks with their ids and status; and the next step.";

/// A compaction turn handed to a node and not yet ended.
#[derive(Clone, Debug)]
pub struct Compacting {
    /// Its message's id ([`COMPACT_MESSAGE`]).
    pub message: String,
    pub node: NodeId,
    /// The node's connection it was sent on: on another, it is lost.
    pub connection: u64,
    /// The record's turn it runs in.
    pub turn: Option<pill_proto::TurnId>,
    /// The last piece of the thread when it was sent: its marks come after.
    pub after_seq: u64,
    /// The message it holds back, first in the thread's queue: taken from
    /// it, unanswered, when a member stops the thread meanwhile.
    pub waiting: String,
}

/// Whether `harness` compacts a session natively on `/compact`. OpenCode
/// joins once it compacts natively: today its node sends `/compact` to the
/// model as a plain prompt.
pub(crate) fn harness_compacts(harness: &str) -> bool {
    matches!(pill_proto::api::harness_id(harness).as_str(), "claude-code" | "codex")
}

/// What a compaction turn tells `harness`'s `/compact` to keep: the
/// instructions where it takes words after `/compact` (Claude Code), none
/// where it refuses any (Codex's `thread/compact/start`).
pub(crate) fn compact_turn_for(harness: &str, instructions: String) -> pill_proto::wire::CompactTurn {
    let takes_words = pill_proto::api::harness_id(harness) != "codex";
    pill_proto::wire::CompactTurn { instructions: takes_words.then_some(instructions) }
}

/// What a compaction is told to keep: the checklist, and the handoff it was
/// asked with.
pub(crate) fn compact_instructions(handoff: Option<&str>) -> String {
    match handoff.map(str::trim).filter(|handoff| !handoff.is_empty()) {
        Some(handoff) => format!("{CHECKPOINT} Handoff to keep: {handoff}"),
        None => CHECKPOINT.to_owned(),
    }
}

/// What a cold-boundary compaction is judged on.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ColdCheck {
    pub compact: pill_proto::Compact,
    /// Its role's `auto_compact_cold_over`.
    pub cold_over: Option<u64>,
    /// Context tokens in use, as the record holds them.
    pub used: Option<u64>,
    /// It has run a turn.
    pub has_run: bool,
    /// When it last did anything: its last piece or its last turn's end,
    /// the later.
    pub last_active: Option<Millis>,
    pub now: Millis,
    /// Idle past this, cold ([`COLD_BOUNDARY_MS`]).
    pub boundary: Millis,
}

/// Whether a thread is compacted before its turn unasked: it compacts
/// `auto`, its role names a mark and its context is at it or over, it has
/// run, and it has been idle strictly longer than [`COLD_BOUNDARY_MS`].
pub(crate) fn cold_compact_due(check: &ColdCheck) -> bool {
    let Some(mark) = check.cold_over else { return false };
    let Some(at) = check.last_active else { return false };
    check.compact == pill_proto::Compact::Auto && check.used.is_some_and(|used| used >= mark) && check.has_run && check.now.saturating_sub(at) > check.boundary
}

/// The compaction message a node's transcript says was handed (`sent`)
/// for the record's running turn of `row`: none for another turn, or with
/// none running.
pub(super) fn compaction_sent(sent: &str, row: &Thread) -> Option<String> {
    let (sent_turn, message) = sent_parts(sent);
    let running = row.turn.as_ref().map(ToString::to_string).filter(|_| row.state == ThreadState::Running)?;
    (message.starts_with(COMPACT_MESSAGE) && sent_turn == Some(running.as_str())).then(|| message.to_owned())
}

/// When a thread last did anything: its last piece, or its last turn's
/// end, the later.
pub(super) fn last_active(row: &Thread) -> Option<Millis> {
    later(row.last_at, row.last_turn.as_ref().map(|last| last.at))
}

/// The later of two times, either unknown.
fn later(a: Option<Millis>, b: Option<Millis>) -> Option<Millis> {
    a.max(b)
}

impl Runner {
    /// Whether the thread is compacted before the turn about to be handed,
    /// and what it is told to keep: asked (`thread.compact`), or due at a
    /// cold boundary ([`cold_compact_due`]). Never on a node that cannot
    /// run it (`can_compact`: [`crate::outbox::Speaks::hub_compact`]), in a harness without `/compact`, for a
    /// session that starts afresh anyway (`fresh`: a fork, a carry-over, a
    /// move, a rotation, a thread not made there), over background work its
    /// harness holds, or twice in the record's turn. An ask that cannot be
    /// met so is let go.
    pub(super) fn compaction_due(&mut self, thread: &ThreadId, row: &Thread, can_compact: bool, harness: &str, fresh: bool, policy: ContextPolicy) -> Option<String> {
        let done = self.compacted_in.get(thread).is_some_and(|turn| *turn == row.turn);
        let can = !done && !fresh && !row.holds_work && can_compact && harness_compacts(harness);
        if let Some(asked) = self.compact_asked.get(thread).cloned() {
            if can {
                return Some(asked);
            }
            self.compact_asked.remove(thread);
            if !done && !fresh {
                eprintln!("pill-hub: thread {thread} was asked to compact, but {harness} on its node cannot be compacted by the hub; its turn runs as it is");
            }
            return None;
        }
        let check = ColdCheck { compact: policy.compact, cold_over: policy.cold_over, used: row.context.as_ref().map(|context| context.used), has_run: row.last_turn.is_some(), last_active: last_active(row), now: self.clock.now(), boundary: self.config.cold_boundary_ms };
        (can && cold_compact_due(&check)).then(|| compact_instructions(None))
    }

    /// A compaction turn handed and not yet ended holds the thread's turn
    /// (`turn`, the record's now) back. One sent on a connection its node
    /// no longer has is lost: let go, the record's turn counted as
    /// compacted, so its message runs. One of an earlier turn of the
    /// record's is over with that turn: let go, holding nothing.
    pub(super) fn compaction_holds(&mut self, thread: &ThreadId, turn: Option<&pill_proto::TurnId>) -> bool {
        let Some(compacting) = self.compacting.get(thread) else { return false };
        if compacting.turn.as_ref() != turn {
            self.compacting.remove(thread);
            return false;
        }
        if self.outbox.connection(&compacting.node) == Some(compacting.connection) {
            return true;
        }
        let lost = self.compacting.remove(thread).expect("held");
        self.compacted_in.insert(thread.clone(), lost.turn);
        self.handed.remove(thread);
        false
    }

    /// A compaction turn the hub handed for the record's running turn
    /// (`row`), as its node's transcript keeps it (`compact-*` handed for
    /// that very turn, on disk), held again when it is not in memory: a
    /// hub restarted meanwhile, or its node's connection lost and back
    /// while it still ran. Its end is then still the compaction's, never
    /// the record's turn's with its message unanswered. Only once its node
    /// is connected and its `NodeUp` taken ([`Runner::up_on`]; false
    /// otherwise, and for anything else): before it, one lost with the
    /// connection before would be held on the new one, where nothing ends it
    /// but its deadline. That `NodeUp`'s own look decides.
    pub(super) fn adopt_compaction(&mut self, thread: &ThreadId, row: &Thread) -> bool {
        if self.compacting.contains_key(thread) {
            return true;
        }
        let Some(view) = self.transcripts.view(thread) else { return false };
        let Some(message) = compaction_sent(&view.sent, row) else { return false };
        let Some(node) = view.runner() else { return false };
        let Some(connection) = self.outbox.connection(&node).filter(|now| self.up_on.get(&node) == Some(now)) else { return false };
        let waiting = row.queued.first().map(|message| message.id.clone()).unwrap_or_default();
        eprintln!("pill-hub: thread {thread}'s compaction {message} is held again: its end lets its message run");
        let turn_key = row.turn.as_ref().map(ToString::to_string);
        self.handed.insert(thread.clone(), (node.clone(), connection, message.clone(), turn_key));
        // Marks after the last end accounted for are the compaction's: the
        // record's turn ran nothing else before it.
        self.compacting.insert(thread.clone(), Compacting { message: message.clone(), node, connection, turn: row.turn.clone(), after_seq: view.told_seq, waiting });
        self.later(Duration::from_millis(self.config.compact_deadline_ms), Msg::CompactDue { thread: thread.clone(), message });
        true
    }

    /// A reconcile's look at a running turn (`row`, its node's transcript
    /// `view`) a compaction of the hub's own was handed for: true when it
    /// is the compaction's to settle, and nothing else is done for it.
    /// - Held, on the connection it was sent on: it runs, or is still to
    ///   begin; its end or its deadline settles it.
    /// - Forgotten (a restart, a connection lost), its node connected: held
    ///   again. Ended meanwhile, its end is the compaction's (its message
    ///   runs); its node's own look shows it neither open nor ended, it is
    ///   lost there, and its message runs now.
    /// - Its node not connected, or not yet taken up: nothing is ended; its
    ///   node's look decides.
    ///
    /// Never the record's turn ended with its message unanswered.
    pub(super) async fn reconcile_compaction(&mut self, row: &Thread, view: &ThreadView, own_look: bool) -> bool {
        let thread = &row.id;
        if self.compacting.contains_key(thread) && self.compaction_holds(thread, row.turn.as_ref()) {
            return true;
        }
        let on_disk = compaction_sent(&view.sent, row).is_some();
        if !on_disk {
            return false;
        }
        if !self.adopt_compaction(thread, row) {
            return true;
        }
        let after = self.compacting.get(thread).map_or(0, |compacting| compacting.after_seq);
        if !view.turn_open && view.ended_seq > view.told_seq && view.ended_seq > after {
            let mark = TurnMark::Ended { outcome: view.outcome.unwrap_or(TurnOutcome::Completed), error: view.error.clone(), how: None, grant: None, prompt_persisted: false };
            Box::pin(self.compaction_mark(thread, view.ended_seq, &mark)).await;
        } else if !view.turn_open && own_look {
            eprintln!("pill-hub: thread {thread}'s compaction is not on its node any more; its turn runs as it is");
            self.let_compaction_go(thread);
            self.handed.remove(thread);
            Box::pin(self.dispatch(thread, None, false)).await;
        }
        true
    }

    /// The compaction `message` of `thread` is over for good: forgotten as
    /// what its node was handed last, before the message it held back is
    /// dispatched. That turn is prepared off the loop, and a reconcile that
    /// came meanwhile would hold the compaction again ([`Runner::adopt_compaction`])
    /// with no end left to come. Anything handed since is left as it is.
    ///
    /// Never for one only lost with its node's connection
    /// ([`Runner::compactions_lost_on`], [`Runner::compaction_holds`]): it may
    /// still run there, and this is what holds it again.
    fn clear_compaction_sent(&self, thread: &ThreadId, message: &str) {
        if self.transcripts.view(thread).is_some_and(|view| sent_parts(&view.sent).1 == message) {
            self.transcripts.set(thread, Meta::Sent(String::new()));
        }
    }

    /// The compaction held for `thread` is taken for dead (lost on its node,
    /// or never begun by its deadline) and let go, so its message runs: no
    /// reconcile holds it again ([`Runner::clear_compaction_sent`]). That is
    /// a guess, unlike an end or a refusal: until the message is handed, a
    /// mark of it that comes after all is still its own
    /// ([`Runner::adopt_compaction_for_mark`]).
    fn let_compaction_go(&mut self, thread: &ThreadId) {
        let Some(gone) = self.compacting.remove(thread) else { return };
        self.clear_compaction_sent(thread, &gone.message);
        self.compacted_in.insert(thread.clone(), gone.turn.clone());
        self.compacting_let_go.insert(thread.clone(), gone);
    }

    /// [`Runner::adopt_compaction`] for the mark at piece `seq` of `thread`:
    /// the row read only when its node's transcript names a compaction
    /// handed, or one was let go before that piece
    /// ([`Runner::compacting_let_go`]).
    pub(super) async fn adopt_compaction_for_mark(&mut self, thread: &ThreadId, seq: u64) {
        if self.compacting.contains_key(thread) {
            return;
        }
        let let_go = self.compacting_let_go.get(thread).is_some_and(|gone| seq > gone.after_seq);
        let names_one = self.transcripts.view(thread).is_some_and(|view| sent_parts(&view.sent).1.starts_with(COMPACT_MESSAGE));
        if !names_one && !let_go {
            return;
        }
        let Some(row) = self.thread(thread).await else { return };
        if let_go {
            self.hold_let_go_again(thread, &row);
        } else {
            self.adopt_compaction(thread, &row);
        }
    }

    /// The compaction let go for `thread` runs, or ran, after all: held
    /// again in the record's turn it was sent for (`row`'s still), and kept
    /// as handed again, so a hub restarted or a connection lost while it
    /// runs finds it as any other. Its end forgets it for good.
    fn hold_let_go_again(&mut self, thread: &ThreadId, row: &Thread) {
        let Some(gone) = self.compacting_let_go.remove(thread) else { return };
        if row.state != ThreadState::Running || row.turn != gone.turn {
            return;
        }
        self.transcripts.set(thread, Meta::Sent(sent_value(row.turn.as_ref(), &gone.message)));
        if !self.adopt_compaction(thread, row) {
            // Its node's connection is not one to hold it on now: this mark
            // is the compaction's all the same, and the node's next look
            // settles the rest.
            self.compacting.insert(thread.clone(), gone);
        }
    }

    /// A member's stop of the record's turn a compaction runs in (or was
    /// handed for): the message it held back leaves the queue unanswered,
    /// as a stopped turn's does, and the turn ends Interrupted, at `seq`
    /// when its node's end says so. Never run again by itself.
    pub(super) async fn compaction_stopped(&mut self, thread: &ThreadId, compacting: &Compacting, seq: Option<u64>) {
        self.busy.remove(thread);
        self.handed_over.remove(thread);
        self.handed.remove(thread);
        self.transcripts.set(thread, Meta::Sent(String::new()));
        let turn = compacting.turn.as_ref().map(ToString::to_string);
        // A carry-on of the hub's (never queued) is let go with it.
        if compacting.waiting.starts_with(AGAIN) {
            self.again.remove(thread);
        } else if !compacting.waiting.is_empty() {
            self.openings.remove(&compacting.waiting);
            self.project_pulses_pending.remove(&compacting.waiting);
            self.clear_steered(thread, &compacting.waiting);
            let sent = Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: compacting.waiting.clone() });
            let _ = self.record.hub(queued_sent_id(thread, turn.as_deref(), &compacting.waiting), sent).await;
        }
        let why = "it was stopped";
        self.transcripts.set(thread, Meta::Outcome { outcome: TurnOutcome::Interrupted, error: Some(why.into()) });
        let id = match seq {
            Some(seq) => format!("turn-ended:{thread}:{seq}"),
            None => format!("turn-ended:{thread}:stopped:{}:{}", compacting.message, turn.as_deref().unwrap_or_default()),
        };
        eprintln!("pill-hub: thread {thread} was stopped while its context was compacted; its message is let go");
        self.end_turn_of_upto(thread, compacting.turn.clone(), id, HowEnded::Interrupted, Some(why.into()), seq).await;
    }

    /// A mark of a compaction turn: handled here, never as the record's
    /// turn. Its end lets the waiting message run, on the compacted
    /// session, whether it compacted or not; a member's stop is the
    /// record's turn's end, as any (false: not handled here).
    pub(super) async fn compaction_mark(&mut self, thread: &ThreadId, seq: u64, mark: &TurnMark) -> bool {
        let Some(compacting) = self.compacting.get(thread) else { return false };
        if seq <= compacting.after_seq {
            return false;
        }
        match mark {
            TurnMark::Started { .. } => {
                self.handed_over.remove(thread);
                if let Some(node) = self.transcripts.view(thread).and_then(|view| view.runner()) {
                    self.busy.insert(thread.clone(), node);
                }
                true
            }
            TurnMark::Ended { outcome, error, .. } => {
                let compacting = self.compacting.remove(thread).expect("held");
                self.compacted_in.insert(thread.clone(), compacting.turn.clone());
                self.tokens.lift_refusal(thread, seq);
                // A member's stop: the record's turn ends with it, its
                // message taken from the queue unanswered, never run after.
                if stop_asked_for(self.stop_asked.get(thread), compacting.turn.as_ref()) {
                    Box::pin(self.compaction_stopped(thread, &compacting, Some(seq))).await;
                    return true;
                }
                match (outcome, error) {
                    (TurnOutcome::Completed, _) => eprintln!("pill-hub: thread {thread}'s context was compacted before its turn"),
                    (_, error) => eprintln!("pill-hub: thread {thread}'s compaction ended {outcome:?} ({}); its turn runs as it is", error.as_deref().unwrap_or("no reason given")),
                }
                self.busy.remove(thread);
                self.handed_over.remove(thread);
                self.handed.remove(thread);
                // Its end is the hub's own: no reconcile ends the record's
                // turn with it.
                self.account_ends_upto(thread, Some(seq));
                // Only after its end is accounted for: written in this
                // order, a hub killed between the two never starts again
                // with an end untold and no compaction to say whose it is.
                self.clear_compaction_sent(thread, &compacting.message);
                self.dispatch(thread, None, false).await;
                true
            }
        }
    }

    /// A compaction turn its node did not begin because the thread was
    /// stopped (or parked, or archived) meanwhile ([`wire::Applied::stopped`]),
    /// as [`Runner::stopped_before_it_began`] takes a turn's: parked, its
    /// message stays queued; stopped, it leaves the queue and the record's
    /// turn ends Interrupted, never run again by itself. False when nobody
    /// stopped it: a refusal, for [`Runner::compaction_refused`].
    pub(super) async fn compaction_stopped_before_it_began(&mut self, thread: &ThreadId, frame_turn: Option<&str>, message: &str) -> bool {
        let Some(waiting) = self.compacting.get(thread).filter(|compacting| compacting.message == message).map(|compacting| compacting.waiting.clone()) else { return false };
        if waiting.is_empty() {
            return false;
        }
        let row = self.thread(thread).await;
        let state = row.as_ref().map(|row| row.state);
        let current = row.as_ref().and_then(|row| row.turn.as_ref()).map(ToString::to_string);
        if state == Some(ThreadState::Running) && frame_turn.is_some() && frame_turn != current.as_deref() {
            return true;
        }
        let asked = self.asked_to_stop(thread, frame_turn.or(current.as_deref()));
        if state == Some(ThreadState::Running) && !asked {
            return false;
        }
        // `view.sent` holds the compaction's own message id (`compact-...`),
        // not the waiting message's: clear it before settling so
        // `settle_stopped_start` does not mistake it for a later hand-off.
        self.clear_compaction_sent(thread, message);
        Box::pin(self.settle_stopped_start(thread, row.as_ref(), frame_turn, &waiting, waiting.starts_with(AGAIN), asked)).await;
        if let Some(stopped) = self.compacting.remove(thread) {
            self.compacted_in.insert(thread.clone(), stopped.turn);
        }
        true
    }

    /// A compaction turn its node refused: the waiting message runs.
    pub(super) async fn compaction_refused(&mut self, thread: &ThreadId, message: &str, why: Option<&str>) {
        // One let go already never runs now: no mark of it is to come.
        if self.compacting_let_go.get(thread).is_some_and(|gone| gone.message == message) {
            self.compacting_let_go.remove(thread);
        }
        if !self.compacting.get(thread).is_some_and(|compacting| compacting.message == message) {
            return;
        }
        let refused = self.compacting.remove(thread).expect("held");
        eprintln!("pill-hub: thread {thread}'s node refused its compaction ({}); its turn runs as it is", why.unwrap_or("no reason given"));
        self.compacted_in.insert(thread.clone(), refused.turn);
        self.busy.remove(thread);
        self.handed.remove(thread);
        self.clear_compaction_sent(thread, &refused.message);
        self.dispatch(thread, None, false).await;
    }

    /// A compaction turn past [`COMPACT_DEADLINE`]: its node is told to
    /// stop it (one turn of the hub's own, `over`: never what its slots
    /// drain), and its end lets the message run. One its node took and
    /// never began holds nothing on: let go now, the record's turn counted
    /// as compacted, and its message runs.
    pub(super) async fn on_compact_due(&mut self, thread: &ThreadId, message: &str) {
        let Some(compacting) = self.compacting.get(thread).filter(|compacting| compacting.message == message) else { return };
        eprintln!("pill-hub: thread {thread}'s compaction ran past {} seconds; it is stopped", self.config.compact_deadline_ms / 1000);
        let id = format!("interrupt:{thread}:over:{message}");
        self.transcripts.send_after(&compacting.node, &HubFrame::Interrupt(ThreadOrder { id, thread: thread.clone() }));
        // Begun only once its node shows the turn open: `busy` is set as
        // the compaction is handed, so it says nothing of that. One begun
        // and ended already has its end's mark on its way here.
        let after = compacting.after_seq;
        let begun = self.transcripts.view(thread).is_some_and(|view| view.turn_open || (view.started_seq > after && view.ended_seq > view.started_seq));
        if begun {
            return;
        }
        self.let_compaction_go(thread);
        self.busy.remove(thread);
        self.handed.remove(thread);
        self.handed_over.remove(thread);
        Box::pin(self.dispatch(thread, None, false)).await;
    }

    /// A node gone: the compactions it ran are lost, and their threads'
    /// messages run as they are once it is back.
    pub(super) fn compactions_lost_on(&mut self, node: &NodeId) {
        let lost: Vec<ThreadId> = self.compacting.iter().filter(|(_, compacting)| compacting.node == *node).map(|(thread, _)| thread.clone()).collect();
        for thread in lost {
            if let Some(compacting) = self.compacting.remove(&thread) {
                self.compacted_in.insert(thread.clone(), compacting.turn);
                self.handed.remove(&thread);
            }
        }
    }

    /// `thread.compact` was asked (`thread.compact_asked`): its next turn
    /// is compacted first, keeping its `handoff`. Asked while a turn of it
    /// runs or is handed, it is let go: the record refuses one then, so the
    /// turn started meanwhile.
    pub(super) fn on_compact_asked(&mut self, thread: ThreadId, detail: &serde_json::Value) {
        let busy = self.busy.contains_key(&thread) || self.compacting.contains_key(&thread) || self.transcripts.view(&thread).is_some_and(|view| view.turn_open);
        if busy {
            eprintln!("pill-hub: thread {thread} was asked to compact while a turn of it started; the ask is let go");
            return;
        }
        let handoff = detail.get("handoff").and_then(serde_json::Value::as_str);
        self.compact_asked.insert(thread.clone(), compact_instructions(handoff));
        // A turn already wanted takes it now.
        self.compacted_in.remove(&thread);
    }

    /// The record is told the thread's context was compacted where it runs
    /// (`hub.thread_compacted`), once for the piece that says so.
    pub(super) async fn on_compacted(&mut self, thread: ThreadId, seq: u64, before_tokens: Option<u64>, after_tokens: Option<u64>, trigger: Option<String>, at: Millis) {
        // Its compacted session holds none of the files sent natively
        // before: their bytes and pages count no more (MM-2 P2-4).
        self.inline_spent.remove(&thread);
        // What the hub holds of its context in use is the after too, so
        // the turn's progress never tells the record the before again
        // until its node says otherwise.
        if let Some(after) = after_tokens {
            let limit = self.transcripts.view(&thread).and_then(|view| view.context_limit);
            self.transcripts.set(&thread, Meta::Context { used: Some(after), limit });
        }
        let id = format!("compacted:{thread}:{seq}");
        let command = Command::HubThreadCompacted(pill_proto::command::HubThreadCompacted { thread, seq, before_tokens, after_tokens, trigger, at });
        if let Err(err) = self.record.hub(id, command).await {
            eprintln!("pill-hub: a compaction could not be told to the record: {err:?}");
        }
    }

    /// Forgets what is kept of a thread's compactions.
    pub(super) fn forget_compactions(&mut self, thread: &ThreadId) {
        self.compacting.remove(thread);
        self.compacting_let_go.remove(thread);
        self.compact_asked.remove(thread);
        self.compacted_in.remove(thread);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cold(compact: pill_proto::Compact, cold_over: Option<u64>, used: Option<u64>, has_run: bool, idle: Option<Millis>) -> bool {
        let now: Millis = 10_000_000;
        cold_compact_due(&ColdCheck { compact, cold_over, used, has_run, last_active: idle.map(|idle| now - idle), now, boundary: COLD_BOUNDARY_MS })
    }

    #[test]
    fn a_cold_thread_over_its_mark_is_compacted_and_a_hot_one_never() {
        use pill_proto::Compact::*;
        assert!(cold(Auto, Some(50_000), Some(50_000), true, Some(COLD_BOUNDARY_MS + 1)), "at the mark, idle past the boundary");
        assert!(cold(Auto, Some(50_000), Some(90_000), true, Some(3_600_000)), "over the mark, idle an hour");
        assert!(!cold(Auto, Some(50_000), Some(90_000), true, Some(COLD_BOUNDARY_MS)), "idle exactly five minutes is hot");
        assert!(!cold(Auto, Some(50_000), Some(90_000), true, Some(COLD_BOUNDARY_MS - 1)), "under five minutes is hot");
        assert!(!cold(Auto, Some(50_000), Some(90_000), true, Some(0)), "just ran");
        assert!(!cold(Auto, Some(50_000), Some(49_999), true, Some(3_600_000)), "under the mark");
        assert!(!cold(Auto, None, Some(900_000), true, Some(3_600_000)), "no mark: never");
        assert!(!cold(Auto, Some(50_000), None, true, Some(3_600_000)), "no context known");
        assert!(!cold(Auto, Some(50_000), Some(90_000), false, Some(3_600_000)), "never ran");
        assert!(!cold(Auto, Some(50_000), Some(90_000), true, None), "never active");
        assert!(!cold(Ask, Some(50_000), Some(90_000), true, Some(3_600_000)), "a role that asks first");
        assert!(!cold(Never, Some(50_000), Some(90_000), true, Some(3_600_000)), "a role that never compacts");
    }

    #[test]
    fn only_harnesses_with_compact_are_compacted() {
        for harness in ["claude-code", "Claude Code", "claude", "codex"] {
            assert!(harness_compacts(harness), "{harness}");
        }
        for harness in ["opencode", "antigravity", "muse", "codex-security", "pi", ""] {
            assert!(!harness_compacts(harness), "{harness}");
        }
    }

    /// The prompt each admitted harness is sent (`/compact`, then what a
    /// turn order says to keep, as its node writes it) is one its own
    /// `/compact` takes: Codex's refuses any words after it, so it is told
    /// none; Claude Code's keeps them.
    #[test]
    fn each_harness_is_told_a_compact_its_own_command_takes() {
        let prompt = |turn: &pill_proto::wire::CompactTurn| match turn.instructions.as_deref() {
            Some(keep) => format!("/compact {keep}"),
            None => "/compact".to_owned(),
        };
        for harness in ["claude-code", "codex", "Claude Code", "codex-cli"] {
            assert!(harness_compacts(harness), "{harness}");
            let turn = compact_turn_for(harness, compact_instructions(Some("job_9 green")));
            let said = prompt(&turn);
            match pill_proto::api::harness_id(harness).as_str() {
                "codex" => assert_eq!(said, "/compact", "{harness}: Codex takes no words"),
                "claude-code" => assert_eq!(said, format!("/compact {CHECKPOINT} Handoff to keep: job_9 green"), "{harness}"),
                other => panic!("{other} admitted without a contract here"),
            }
        }
    }

    #[test]
    fn a_compaction_keeps_the_checklist_and_its_handoff() {
        assert_eq!(compact_instructions(None), CHECKPOINT);
        assert_eq!(compact_instructions(Some("  ")), CHECKPOINT);
        let said = compact_instructions(Some(" base 1a2b..3c4d, job_1 green "));
        assert!(said.starts_with(CHECKPOINT) && said.ends_with("Handoff to keep: base 1a2b..3c4d, job_1 green"), "{said}");
    }

    #[test]
    fn a_role_capped_at_200k_asks_its_harness_for_it_and_no_other_model() {
        assert_eq!(model_options_of(Some(pill_proto::ContextWindow::Cap200k)).get("contextWindow"), Some(&serde_json::json!("200k")));
        assert!(model_options_of(Some(pill_proto::ContextWindow::Default)).is_empty());
        assert!(model_options_of(None).is_empty());
    }

    #[test]
    fn last_active_is_the_later_of_its_last_piece_and_its_last_turns_end() {
        assert_eq!(later(None, None), None);
        assert_eq!(later(Some(100), None), Some(100));
        assert_eq!(later(None, Some(250)), Some(250));
        assert_eq!(later(Some(100), Some(250)), Some(250));
        assert_eq!(later(Some(300), Some(250)), Some(300));
    }
}
