//! The hub's debounce: messages on a line are held a moment and taken as
//! one batch, so a photo and its caption, or three quick texts, start one
//! turn and not three.
//!
//! The timer is the hub's, for every plugin alike; a plugin only sends
//! signals (`typing`). How long a line waits is the member's line setting
//! ([`pill_proto::Debounce`]): none, 1.5 s, 2 s and waiting while they type,
//! or 5 s. The rules, proven on the production bridge:
//!
//! - a batch is taken `quiet_ms` after its latest message;
//! - while the sender is typing (1:1, rich transport, a plugin that emits
//!   typing, a line set to wait for it) the batch is held on;
//! - a typing signal older than `typing_stale_ms` (8 s) is stale: typing-off
//!   often never arrives;
//! - a typing signal whose provider time is at or before that sender's last
//!   message is late and ignored (webhooks are retried, out of order);
//! - a message taken clears its sender's typing;
//! - no batch is held past `max_hold_ms` (90 s) from its oldest message;
//! - groups and `basic` transport (SMS) wait for quiet only, never typing;
//! - reactions, edits and unsends skip the wait: they start no turn;
//! - while an attachment of the batch is still being fetched, it is held
//!   (`media_pending`), within the same cap.
//!
//! [`Debouncer`] is the pure rule, driven by the time it is given, so a
//! test moves a [`crate::clock::ManualClock`] and asks what is due.
//! [`Engine`] runs it against the hub's clock and hands each batch, in
//! order, to a [`Sink`] (the record, as `hub.channel_received`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pill_plugin::book::Fut;
use pill_plugin::manifest::{DebounceDefaults, FallbackWhen, Trigger};
use pill_proto::command::ChannelReceived;
use pill_proto::{ChannelAddress, Conversation, Debounce, DebounceTiming, InboundEvent, Millis, Transport};

use crate::clock::Clock;

/// How a channel plugin says it holds a burst, as a screen shows it: read
/// only, the plugin's own. `fixed` waits a set time after the last
/// message; `condition` waits while a signal it sends holds (typing), then
/// that time.
pub fn declared(defaults: &DebounceDefaults) -> pill_proto::places::DeclaredDebounce {
    let waits: Vec<String> = defaults.triggers.iter().map(|t| t.as_str().to_owned()).collect();
    let secs = |ms: u64| if ms.is_multiple_of(1000) { format!("{} s", ms / 1000) } else { format!("{:.1} s", ms as f64 / 1000.0) };
    let quiet = secs(defaults.quiet_ms);
    let label = if defaults.triggers.contains(&Trigger::Typing) {
        format!("Wait while typing ({quiet} after the last message)")
    } else if !waits.is_empty() {
        let words: Vec<&str> = defaults
            .triggers
            .iter()
            .map(|t| match t {
                Trigger::Typing => "typing",
                Trigger::MediaPending => "an attachment is still loading",
            })
            .collect();
        format!("Wait while {} ({quiet} after the last message)", words.join(" or "))
    } else if defaults.quiet_ms == 0 {
        "Answers at once".to_owned()
    } else {
        format!("Waits {quiet} after the last message")
    };
    pill_proto::places::DeclaredDebounce {
        mode: if waits.is_empty() { "fixed".into() } else { "condition".into() },
        quiet_ms: Some(defaults.quiet_ms),
        waits_while: waits,
        max_hold_ms: Some(defaults.max_hold_ms),
        label,
    }
}

/// One message waiting: the command id it goes to the record under, and
/// what it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Pending {
    pub id: String,
    pub received: ChannelReceived,
}

/// How one line is held: the member's timing, and what its plugin offers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineTiming {
    pub timing: DebounceTiming,
    /// The plugin sends typing signals, so waiting on them can work.
    pub typing_signals: bool,
    /// The quiet wait for groups and `basic` transport where the line waits
    /// on typing (which those never have). None: the line's own quiet.
    pub fallback_quiet_ms: Option<Millis>,
}

impl LineTiming {
    /// How a line holds a burst. A plugin that declares its debounce in
    /// its manifest decides it whole, as `channels.catalog` shows it: its
    /// quiet wait, whether it waits while the sender types, how stale
    /// typing is, how long a batch may be held, and the fallback wait. A
    /// line's stored setting (`debounce`) counts only where its plugin
    /// declares none, or it has no plugin.
    pub fn of(debounce: Debounce, plugin: Option<&DebounceDefaults>, emits_typing: bool) -> LineTiming {
        let mut timing = debounce.timing();
        let mut fallback = None;
        if let Some(defaults) = plugin {
            timing.quiet_ms = defaults.quiet_ms as Millis;
            timing.typing = defaults.triggers.contains(&Trigger::Typing);
            if defaults.typing_stale_ms > 0 {
                timing.typing_stale_ms = defaults.typing_stale_ms as Millis;
            }
            if defaults.max_hold_ms > 0 {
                timing.max_hold_ms = (defaults.max_hold_ms as Millis).max(timing.quiet_ms);
            }
            if let Some(back) = &defaults.fallback {
                if back.when.contains(&FallbackWhen::Group) || back.when.contains(&FallbackWhen::BasicTransport) {
                    fallback = Some(back.quiet_ms as Millis);
                }
            }
        }
        // With a declaration, only a plugin that waits on typing is held by it.
        let typing_signals = emits_typing && plugin.is_none_or(|defaults| defaults.triggers.contains(&Trigger::Typing));
        LineTiming { timing, typing_signals, fallback_quiet_ms: fallback }
    }

    /// Answer at once.
    pub fn immediate() -> LineTiming {
        LineTiming::of(Debounce::None, None, false)
    }
}

/// A batch's key: its line and its conversation.
pub fn conversation_key(line: &str, received: &ChannelReceived) -> String {
    match &received.conversation {
        Conversation::Group { key, .. } => format!("{line}\u{0}group:{key}"),
        Conversation::Direct => direct_key(line, &received.from),
    }
}

/// The key of a 1:1 conversation with an address on a line.
pub fn direct_key(line: &str, address: &ChannelAddress) -> String {
    format!("{line}\u{0}direct:{}", address_key(address))
}

/// An address as typing and messages are matched by: a phone by its
/// digits, anything else case-folded.
fn address_key(address: &ChannelAddress) -> String {
    pill_proto::normal_phone(&address.address).unwrap_or_else(|| address.address.trim().to_ascii_lowercase())
}

#[derive(Clone, Copy, Debug)]
struct TypingState {
    on: bool,
    /// When the hub heard it.
    seen: Millis,
}

#[derive(Debug)]
struct Batch {
    items: Vec<Pending>,
    /// The hub's time the batch's first message (or fetch) began.
    oldest: Millis,
    /// The hub's time of its latest message.
    last: Millis,
    timing: LineTiming,
    /// `(line, sender)` when typing may hold it: 1:1 on rich transport.
    typing_key: Option<(String, String)>,
    /// The quiet wait that holds now.
    quiet: Millis,
    /// Attachments still being fetched.
    media: u32,
    /// The order it began in, so batches due together go oldest first.
    seq: u64,
}

/// The debounce rule, driven by the time it is given.
#[derive(Debug, Default)]
pub struct Debouncer {
    batches: HashMap<String, Batch>,
    typing: HashMap<(String, String), TypingState>,
    /// The provider's time of each sender's last message on a line.
    last_message: HashMap<(String, String), Millis>,
    seq: u64,
    /// The hub is stopping: nothing is held from now on.
    closed: bool,
}

impl Debouncer {
    pub fn new() -> Debouncer {
        Debouncer::default()
    }

    /// A message in. What is ready at once comes back, in order: a line
    /// that does not wait, or a reaction, an edit or an unsend with nothing
    /// of that conversation waiting. Anything else waits for
    /// [`Debouncer::due`].
    pub fn push(&mut self, now: Millis, line: &str, timing: LineTiming, item: Pending) -> Vec<Pending> {
        if self.closed {
            // The hub is stopping: what comes in goes at once, never held
            // where nothing would hand it on.
            return vec![item];
        }
        let received = &item.received;
        let sender = (line.to_owned(), address_key(&received.from));
        if received.event != InboundEvent::Message {
            // A reaction, an edit or an unsend is never held for itself,
            // and never overtakes a message of its conversation still
            // waiting: it joins that batch, after it, and moves no timer.
            let key = conversation_key(line, received);
            return match self.batches.get_mut(&key) {
                Some(batch) if !batch.items.is_empty() || batch.media > 0 => {
                    if !batch.items.iter().any(|kept| kept.id == item.id) {
                        batch.items.push(item);
                    }
                    Vec::new()
                }
                _ => vec![item],
            };
        }
        // The message is taken: its sender's typing is over, and a typing
        // signal from before it is late from now on.
        self.typing.remove(&sender);
        let last = self.last_message.entry(sender.clone()).or_insert(received.at);
        *last = (*last).max(received.at);
        let key = conversation_key(line, received);
        let waits = timing.timing.quiet_ms > 0;
        if !waits && self.batches.get(&key).is_none_or(|batch| batch.items.is_empty() && batch.media == 0) {
            self.batches.remove(&key);
            return vec![item];
        }
        let direct = matches!(received.conversation, Conversation::Direct);
        let basic = received.transport == Some(Transport::Basic);
        let typing_waits = timing.timing.typing && timing.typing_signals && direct && !basic;
        let quiet = if typing_waits || !timing.timing.typing { timing.timing.quiet_ms } else { timing.fallback_quiet_ms.unwrap_or(timing.timing.quiet_ms) };
        self.seq += 1;
        let seq = self.seq;
        let batch = self.batches.entry(key).or_insert_with(|| Batch { items: Vec::new(), oldest: now, last: now, timing, typing_key: None, quiet, media: 0, seq });
        if batch.items.iter().any(|kept| kept.id == item.id) {
            return Vec::new();
        }
        if batch.items.is_empty() {
            batch.oldest = batch.oldest.min(now);
        }
        batch.last = now;
        batch.timing = timing;
        batch.quiet = quiet;
        // One SMS in a batch makes it quiet-only.
        batch.typing_key = if typing_waits && (batch.items.is_empty() || batch.typing_key.is_some()) { Some(sender) } else { None };
        batch.items.push(item);
        Vec::new()
    }

    /// Someone typing, or stopped, at the provider's time `at`, heard now.
    /// One at or before that sender's last message is late: ignored.
    pub fn typing(&mut self, now: Millis, line: &str, from: &ChannelAddress, on: bool, at: Millis) {
        let sender = (line.to_owned(), address_key(from));
        if self.last_message.get(&sender).is_some_and(|last| at <= *last) {
            return;
        }
        self.typing.insert(sender, TypingState { on, seen: now });
    }

    /// An attachment of a conversation's next message is being fetched:
    /// the batch is held until it is done (within the cap).
    pub fn hold_media(&mut self, now: Millis, line: &str, received: &ChannelReceived, timing: LineTiming) {
        if self.closed {
            return;
        }
        let key = conversation_key(line, received);
        self.seq += 1;
        let seq = self.seq;
        let quiet = timing.timing.quiet_ms;
        let batch = self.batches.entry(key).or_insert_with(|| Batch { items: Vec::new(), oldest: now, last: now, timing, typing_key: None, quiet, media: 0, seq });
        batch.media += 1;
    }

    /// The fetch [`Debouncer::hold_media`] waited on is over.
    pub fn media_done(&mut self, line: &str, received: &ChannelReceived) {
        let key = conversation_key(line, received);
        if let Some(batch) = self.batches.get_mut(&key) {
            batch.media = batch.media.saturating_sub(1);
            if batch.media == 0 && batch.items.is_empty() {
                self.batches.remove(&key);
            }
        }
    }

    /// Whether a sender is typing now: a typing-on heard within the stale
    /// time.
    fn typing_until(&self, key: &(String, String), stale: Millis) -> Option<Millis> {
        self.typing.get(key).filter(|state| state.on).map(|state| state.seen.saturating_add(stale))
    }

    /// When a batch is taken, as things stand.
    fn release_at(&self, batch: &Batch) -> Millis {
        let cap = batch.oldest.saturating_add(batch.timing.timing.max_hold_ms);
        if batch.media > 0 {
            return cap;
        }
        let mut at = batch.last.saturating_add(batch.quiet);
        if let Some(key) = &batch.typing_key {
            if let Some(until) = self.typing_until(key, batch.timing.timing.typing_stale_ms) {
                at = at.max(until);
            }
        }
        at.min(cap)
    }

    /// When the next batch is due; none while nothing waits.
    pub fn next_due(&self) -> Option<Millis> {
        self.batches.values().filter(|batch| !batch.items.is_empty()).map(|batch| self.release_at(batch)).min()
    }

    /// The batches due by `now`, oldest first, each in the order its
    /// messages were sent.
    pub fn due(&mut self, now: Millis) -> Vec<Pending> {
        let mut ready: Vec<(u64, String)> = self
            .batches
            .iter()
            .filter(|(_, batch)| !batch.items.is_empty() && self.release_at(batch) <= now)
            .map(|(key, batch)| (batch.seq, key.clone()))
            .collect();
        ready.sort();
        let mut out = Vec::new();
        for (_, key) in ready {
            let Some(mut batch) = self.batches.remove(&key) else { continue };
            batch.items.sort_by_key(|item| item.received.at);
            out.extend(std::mem::take(&mut batch.items));
            if batch.media > 0 {
                // A fetch still running: a later message joins a new batch.
                batch.oldest = now;
                batch.last = now;
                self.batches.insert(key, batch);
            }
        }
        // Typing heard long ago is of no use to anyone.
        self.typing.retain(|_, state| state.on && now.saturating_sub(state.seen) < 600_000);
        out
    }

    /// Everything waiting, at once (the hub is stopping).
    pub fn drain(&mut self) -> Vec<Pending> {
        let mut batches: Vec<Batch> = self.batches.drain().map(|(_, batch)| batch).collect();
        batches.sort_by_key(|batch| batch.seq);
        batches
            .into_iter()
            .flat_map(|mut batch| {
                batch.items.sort_by_key(|item| item.received.at);
                batch.items
            })
            .collect()
    }

    /// Everything waiting, at once, and nothing held from now on: each
    /// message after this is ready as it comes (the hub is draining). Again,
    /// or with nothing waiting, it gives nothing.
    pub fn close(&mut self) -> Vec<Pending> {
        self.closed = true;
        self.drain()
    }

    /// Whether [`Debouncer::close`] was called.
    pub fn closed(&self) -> bool {
        self.closed
    }

    /// How many messages wait.
    pub fn waiting(&self) -> usize {
        self.batches.values().map(|batch| batch.items.len()).sum()
    }
}

/// Where batches go, in order.
pub trait Sink: Send + Sync + 'static {
    fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()>;
}

/// The rule run against the hub's clock.
pub struct Engine {
    rule: Mutex<Debouncer>,
    clock: Arc<dyn Clock>,
    sink: Arc<dyn Sink>,
    wake: tokio::sync::Notify,
    /// One delivery at a time, so batches reach the sink in order.
    delivering: tokio::sync::Mutex<()>,
    /// Attachments being fetched for a message not pushed yet: a drain
    /// waits for them ([`Engine::fetch_started`]).
    fetching: AtomicUsize,
    /// Told when the last fetch is over.
    fetched: tokio::sync::Notify,
}

/// One attachment fetch in flight, counted by its [`Engine`] until it is
/// dropped: when the fetch is over and its message pushed, or the task
/// that ran it ends some other way.
#[must_use = "a fetch is counted only while its guard lives: dropped at once, a drain never waits for it"]
pub struct Fetching {
    engine: Arc<Engine>,
}

impl Drop for Fetching {
    fn drop(&mut self) {
        if self.engine.fetching.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.engine.fetched.notify_waiters();
        }
    }
}

/// What [`Engine::close_and_wait`] did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Closed {
    /// Messages it held, handed on to the sink.
    pub handed_on: usize,
    /// Fetches still running when the wait ran out: their messages go on
    /// only if they end before the channels stop.
    pub still_fetching: usize,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Engine {
    pub fn new(clock: Arc<dyn Clock>, sink: Arc<dyn Sink>) -> Arc<Engine> {
        Arc::new(Engine {
            rule: Mutex::default(),
            clock,
            sink,
            wake: tokio::sync::Notify::new(),
            delivering: tokio::sync::Mutex::new(()),
            fetching: AtomicUsize::new(0),
            fetched: tokio::sync::Notify::new(),
        })
    }

    /// A message in: what is ready at once goes now; the rest waits.
    pub async fn push(&self, line: &str, timing: LineTiming, item: Pending) {
        let now = self.clock.now();
        let ready = locked(&self.rule).push(now, line, timing, item);
        self.wake.notify_one();
        self.send(ready).await;
    }

    pub fn typing(&self, line: &str, from: &ChannelAddress, on: bool, at: Millis) {
        let now = self.clock.now();
        locked(&self.rule).typing(now, line, from, on, at);
        self.wake.notify_one();
    }

    pub fn hold_media(&self, line: &str, received: &ChannelReceived, timing: LineTiming) {
        let now = self.clock.now();
        locked(&self.rule).hold_media(now, line, received, timing);
    }

    pub fn media_done(&self, line: &str, received: &ChannelReceived) {
        locked(&self.rule).media_done(line, received);
        self.wake.notify_one();
    }

    /// How many messages wait.
    pub fn waiting(&self) -> usize {
        locked(&self.rule).waiting()
    }

    /// When the next batch is due, in the clock's time.
    pub fn next_due(&self) -> Option<Millis> {
        locked(&self.rule).next_due()
    }

    /// Hands on everything due now; how many messages went.
    pub async fn fire_due(&self) -> usize {
        // The turn first, then what is due, as a flush and a close take
        // it: a batch taken here is in the sink before either can look.
        let turn = self.delivering.lock().await;
        let ready = locked(&self.rule).due(self.clock.now());
        self.deliver_in_turn(&turn, ready).await
    }

    /// Hands on everything waiting, due or not. It returns only once a
    /// hand-on already holding or waiting for the turn (the timer's, a
    /// close's) is in the sink too; a message pushed at that moment and let
    /// straight through may still go after it.
    pub async fn flush(&self) -> usize {
        let turn = self.delivering.lock().await;
        let ready = locked(&self.rule).drain();
        self.deliver_in_turn(&turn, ready).await
    }

    /// An attachment fetch begins for a message that is pushed once it is
    /// over: counted until the guard is dropped, closed or not, so a drain
    /// can wait for it ([`Engine::fetches_done`]).
    pub fn fetch_started(self: &Arc<Self>) -> Fetching {
        self.fetching.fetch_add(1, Ordering::AcqRel);
        Fetching { engine: self.clone() }
    }

    /// How many attachment fetches are in flight.
    pub fn fetches(&self) -> usize {
        self.fetching.load(Ordering::Acquire)
    }

    /// Returns once no attachment fetch is in flight.
    pub async fn fetches_done(&self) {
        loop {
            let over = self.fetched.notified();
            tokio::pin!(over);
            // Listening before looking: a last fetch that ends in between
            // is not missed.
            over.as_mut().enable();
            if self.fetches() == 0 {
                return;
            }
            over.await;
        }
    }

    /// For a drain: hands on everything waiting, due or not, and holds
    /// nothing from now on, so a message that comes in before the channels
    /// stop goes straight on instead of waiting where the stop would drop
    /// it. Every batch held at the close is handed on, oldest first, before
    /// it returns and before anything pushed after it. A message whose
    /// attachment is still being fetched is not held back for: it goes on
    /// when its fetch is over, after the batches queued behind it (wait
    /// for it with [`Engine::fetches_done`]). Again, or with nothing
    /// waiting, it hands on nothing. How many messages went to the sink.
    pub async fn close(&self) -> usize {
        // The turn first, then what waits: a message let through after the
        // close waits for this turn, so it never overtakes an older batch.
        let turn = self.delivering.lock().await;
        let ready = locked(&self.rule).close();
        self.deliver_in_turn(&turn, ready).await
    }

    /// [`Engine::close`], then a wait for the attachment fetches in
    /// flight, whose messages go straight on as each ends. The close itself
    /// is never cut short; the wait for the fetches ends `fetch_wait` after
    /// the call, so a slow close leaves them only what is left of it (no
    /// wait at all, past it). What a drain runs.
    pub async fn close_and_wait(&self, fetch_wait: Duration) -> Closed {
        // The deadline before the close: what the sink takes to hand on the
        // held batches comes out of the same wait, never on top of it.
        let until = tokio::time::Instant::now().checked_add(fetch_wait);
        let handed_on = self.close().await;
        match until {
            Some(until) => {
                let _ = tokio::time::timeout_at(until, self.fetches_done()).await;
            }
            // A wait too long to name a time for: no deadline.
            None => self.fetches_done().await,
        }
        Closed { handed_on, still_fetching: self.fetches() }
    }

    /// Whether [`Engine::close`] was called.
    pub fn closed(&self) -> bool {
        locked(&self.rule).closed()
    }

    async fn send(&self, ready: Vec<Pending>) {
        if ready.is_empty() {
            return;
        }
        let _turn = self.delivering.lock().await;
        self.sink.deliver(ready).await;
    }

    /// Hands `ready` on within the delivery turn the caller holds (`_turn`,
    /// so it cannot be called without it); how many messages went.
    async fn deliver_in_turn(&self, _turn: &tokio::sync::MutexGuard<'_, ()>, ready: Vec<Pending>) -> usize {
        let count = ready.len();
        if count > 0 {
            self.sink.deliver(ready).await;
        }
        count
    }

    /// Runs until dropped: hands on each batch when it is due. It looks
    /// again at least every `look` of real time, so a clock moved by hand
    /// is noticed too.
    pub async fn run(self: Arc<Self>, look: Duration) {
        loop {
            self.fire_due().await;
            let wait = match self.next_due() {
                Some(due) => Duration::from_millis(due.saturating_sub(self.clock.now()).max(0) as u64).min(look),
                None => look,
            };
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = self.wake.notified() => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_plugin::manifest::DebounceFallback;

    fn phone(n: &str) -> ChannelAddress {
        ChannelAddress { kind: "phone".into(), address: n.into() }
    }

    fn msg(id: &str, from: &str, at: Millis) -> Pending {
        Pending {
            id: id.into(),
            received: ChannelReceived {
                channel: "iMessage".into(),
                from: phone(from),
                text: id.into(),
                at,
                id: Some(id.into()),
                conversation: Conversation::Direct,
                event: InboundEvent::Message,
                parts: vec![],
                attachments: vec![],
                transport: Some(Transport::Rich),
                from_name: None,
                from_handle: None,
                reply_to: None,
                reply_to_text: None,
                locations: vec![],
            },
        }
    }

    fn group(id: &str, from: &str, at: Millis) -> Pending {
        let mut item = msg(id, from, at);
        item.received.conversation = Conversation::Group { key: "group:g1".into(), name: None, participants: vec![] };
        item
    }

    fn typing_line() -> LineTiming {
        LineTiming::of(Debounce::Typing2000, None, true)
    }

    fn ids(items: &[Pending]) -> Vec<&str> {
        items.iter().map(|item| item.id.as_str()).collect()
    }

    const A: &str = "+15550000001";

    #[test]
    fn none_answers_at_once() {
        let mut rule = Debouncer::new();
        let out = rule.push(0, "iMessage", LineTiming::of(Debounce::None, None, true), msg("m1", A, 0));
        assert_eq!(ids(&out), ["m1"]);
        assert_eq!(rule.next_due(), None);
    }

    #[test]
    fn quiet_waits_after_the_latest_message_and_joins_a_burst() {
        let mut rule = Debouncer::new();
        let line = LineTiming::of(Debounce::Quiet1500, None, true);
        assert!(rule.push(0, "iMessage", line, msg("m1", A, 10)).is_empty());
        assert!(rule.push(1_000, "iMessage", line, msg("m2", A, 20)).is_empty());
        assert_eq!(rule.next_due(), Some(2_500));
        assert!(rule.due(2_499).is_empty());
        assert_eq!(ids(&rule.due(2_500)), ["m1", "m2"]);
        let five = LineTiming::of(Debounce::Quiet5000, None, true);
        rule.push(10_000, "iMessage", five, msg("m3", A, 30));
        assert_eq!(rule.next_due(), Some(15_000));
    }

    #[test]
    fn typing_holds_the_batch_until_it_goes_stale() {
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", typing_line(), msg("m1", A, 100));
        // Typing again after the message (provider time after it).
        rule.typing(500, "iMessage", &phone(A), true, 150);
        assert_eq!(rule.next_due(), Some(8_500), "held to stale, not 2 s");
        assert!(rule.due(2_000).is_empty());
        // Renewed: held on.
        rule.typing(8_000, "iMessage", &phone(A), true, 900);
        assert!(rule.due(8_500).is_empty());
        assert_eq!(rule.next_due(), Some(16_000));
        assert_eq!(ids(&rule.due(16_000)), ["m1"]);
    }

    #[test]
    fn typing_off_releases_after_the_quiet_time() {
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", typing_line(), msg("m1", A, 100));
        rule.typing(500, "iMessage", &phone(A), true, 150);
        rule.typing(1_000, "iMessage", &phone(A), false, 160);
        assert_eq!(rule.next_due(), Some(2_000));
    }

    #[test]
    fn a_late_typing_signal_is_ignored() {
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", typing_line(), msg("m1", A, 1_000));
        // A retried typing-on from before the message it belongs to.
        rule.typing(300, "iMessage", &phone(A), true, 900);
        rule.typing(300, "iMessage", &phone(A), true, 1_000);
        assert_eq!(rule.next_due(), Some(2_000));
        assert_eq!(ids(&rule.due(2_000)), ["m1"]);
    }

    #[test]
    fn a_message_taken_clears_its_senders_typing() {
        let mut rule = Debouncer::new();
        rule.typing(0, "iMessage", &phone(A), true, 50);
        rule.push(100, "iMessage", typing_line(), msg("m1", A, 100));
        assert_eq!(rule.next_due(), Some(2_100), "the typing before the message is over");
    }

    #[test]
    fn someone_who_keeps_typing_is_capped_at_90s_from_the_oldest_message() {
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", typing_line(), msg("m1", A, 1));
        let mut now = 0;
        let mut at = 2;
        while now < 95_000 {
            rule.typing(now, "iMessage", &phone(A), true, at);
            now += 5_000;
            at += 5_000;
            let out = rule.due(now);
            if !out.is_empty() {
                assert_eq!(ids(&out), ["m1"]);
                assert!((90_000..=95_000).contains(&now), "released at {now}");
                return;
            }
        }
        panic!("never released");
    }

    #[test]
    fn groups_and_sms_wait_for_quiet_only() {
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", typing_line(), group("g1", A, 10));
        rule.typing(100, "iMessage", &phone(A), true, 20);
        assert_eq!(rule.next_due(), Some(2_000), "typing never holds a group");

        let mut rule = Debouncer::new();
        let mut sms = msg("s1", A, 10);
        sms.received.transport = Some(Transport::Basic);
        rule.push(0, "iMessage", typing_line(), sms);
        rule.typing(100, "iMessage", &phone(A), true, 20);
        assert_eq!(rule.next_due(), Some(2_000), "typing never holds SMS");
    }

    #[test]
    fn the_plugins_fallback_wait_holds_groups_where_the_line_waits_on_typing() {
        let defaults = DebounceDefaults {
            quiet_ms: 2_000,
            triggers: vec![Trigger::Typing],
            typing_stale_ms: 8_000,
            max_hold_ms: 90_000,
            steer_quiet_ms: None,
            fallback: Some(DebounceFallback { when: vec![FallbackWhen::Group, FallbackWhen::BasicTransport], quiet_ms: 4_000, triggers: vec![] }),
            skip_for: vec![],
        };
        let line = LineTiming::of(Debounce::Typing2000, Some(&defaults), true);
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", line, group("g1", A, 10));
        assert_eq!(rule.next_due(), Some(4_000));
        // The plugin decides, as its manifest declares it: a line's older
        // stored 1.5 s is not used.
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", LineTiming::of(Debounce::Quiet1500, Some(&defaults), true), group("g1", A, 10));
        assert_eq!(rule.next_due(), Some(4_000));
    }

    #[test]
    fn a_plugins_declared_debounce_wins_over_the_lines_stored_one() {
        // A plugin that waits a fixed 1.5 s and never on typing.
        let fixed: DebounceDefaults = serde_json::from_value(serde_json::json!({ "quiet_ms": 1500 })).unwrap();
        let line = LineTiming::of(Debounce::Typing2000, Some(&fixed), true);
        assert_eq!((line.timing.quiet_ms, line.timing.typing, line.typing_signals), (1_500, false, false));
        let mut rule = Debouncer::new();
        rule.push(0, "x", line, msg("m1", A, 10));
        rule.typing(100, "x", &phone(A), true, 20);
        assert_eq!(rule.next_due(), Some(1_500), "typing never holds it");
        // One that answers at once, whatever the line held.
        let now: DebounceDefaults = serde_json::from_value(serde_json::json!({ "quiet_ms": 0 })).unwrap();
        assert_eq!(LineTiming::of(Debounce::Quiet5000, Some(&now), true).timing.quiet_ms, 0);
        // And one that waits while typing, 2 s after: the catalog's label says the same.
        let typing: DebounceDefaults = serde_json::from_value(serde_json::json!({ "quiet_ms": 2000, "triggers": ["typing"] })).unwrap();
        let line = LineTiming::of(Debounce::None, Some(&typing), true);
        assert_eq!((line.timing.quiet_ms, line.timing.typing, line.typing_signals), (2_000, true, true));
        assert_eq!(declared(&typing).label, "Wait while typing (2 s after the last message)");
        // A condition that is not typing is said as such, never as a plain wait.
        let media: DebounceDefaults = serde_json::from_value(serde_json::json!({ "quiet_ms": 1000, "triggers": ["media_pending"] })).unwrap();
        let said = declared(&media);
        assert_eq!((said.mode.as_str(), said.label.as_str()), ("condition", "Wait while an attachment is still loading (1 s after the last message)"));
        // No declaration: the line's own setting.
        assert_eq!(LineTiming::of(Debounce::Quiet5000, None, true).timing.quiet_ms, 5_000);
    }

    #[test]
    fn a_plugin_that_emits_no_typing_never_holds_on_typing() {
        let mut rule = Debouncer::new();
        rule.push(0, "x", LineTiming::of(Debounce::Typing2000, None, false), msg("m1", A, 10));
        rule.typing(100, "x", &phone(A), true, 20);
        assert_eq!(rule.next_due(), Some(2_000));
    }

    #[test]
    fn a_reaction_with_nothing_waiting_goes_at_once() {
        let mut rule = Debouncer::new();
        let mut reaction = msg("r1", A, 20);
        reaction.received.event = InboundEvent::Reaction;
        assert_eq!(ids(&rule.push(10, "iMessage", typing_line(), reaction)), ["r1"]);
        assert_eq!(rule.waiting(), 0);
    }

    /// "See you at 1", then its edit to 2 in the quiet window: the edit
    /// never overtakes the message, and moves no timer.
    #[test]
    fn an_edit_never_overtakes_the_message_still_waiting() {
        let mut rule = Debouncer::new();
        let quiet = LineTiming::of(Debounce::Quiet1500, None, true);
        rule.push(0, "iMessage", quiet, msg("m1", A, 10));
        let due = rule.next_due();
        let mut edit = msg("m1:edit:1", A, 20);
        edit.received.event = InboundEvent::Edit;
        assert!(rule.push(500, "iMessage", quiet, edit.clone()).is_empty(), "held behind the message");
        assert!(rule.push(600, "iMessage", quiet, edit).is_empty(), "a repeat once");
        assert_eq!(rule.next_due(), due, "no timer moved");
        assert_eq!(ids(&rule.due(10_000)), ["m1", "m1:edit:1"]);
        assert_eq!(rule.waiting(), 0);
    }

    #[test]
    fn a_batch_comes_out_in_the_order_sent_and_a_repeat_once() {
        let mut rule = Debouncer::new();
        rule.push(0, "iMessage", typing_line(), msg("m2", A, 200));
        rule.push(10, "iMessage", typing_line(), msg("m1", A, 100));
        rule.push(20, "iMessage", typing_line(), msg("m1", A, 100));
        assert_eq!(ids(&rule.due(10_000)), ["m1", "m2"]);
    }

    #[test]
    fn conversations_are_held_apart_and_due_oldest_first() {
        let mut rule = Debouncer::new();
        let quiet = LineTiming::of(Debounce::Quiet1500, None, true);
        rule.push(0, "iMessage", quiet, msg("a1", A, 1));
        rule.push(100, "iMessage", quiet, msg("b1", "+15550000002", 2));
        rule.push(200, "Telegram", quiet, msg("c1", A, 3));
        assert_eq!(ids(&rule.due(1_500)), ["a1"]);
        assert_eq!(ids(&rule.due(5_000)), ["b1", "c1"]);
    }

    #[test]
    fn a_fetch_holds_the_batch_until_done_within_the_cap() {
        let mut rule = Debouncer::new();
        let line = typing_line();
        let photo = msg("p1", A, 10);
        rule.hold_media(0, "iMessage", &photo.received, line);
        rule.push(100, "iMessage", line, msg("caption", A, 5));
        assert!(rule.due(5_000).is_empty(), "the photo is still coming");
        rule.push(6_000, "iMessage", line, photo.clone());
        rule.media_done("iMessage", &photo.received);
        assert_eq!(rule.next_due(), Some(8_000));
        assert_eq!(ids(&rule.due(8_000)), ["caption", "p1"]);
        // A fetch that never ends is cut off by the cap.
        let mut rule = Debouncer::new();
        rule.hold_media(0, "iMessage", &photo.received, line);
        rule.push(10, "iMessage", line, msg("text", A, 1));
        assert!(rule.due(89_999).is_empty());
        assert_eq!(ids(&rule.due(90_000)), ["text"]);
    }

    #[test]
    fn the_engine_runs_on_a_manual_clock() {
        use crate::clock::ManualClock;
        struct Kept(Mutex<Vec<Vec<String>>>);
        impl Sink for Kept {
            fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()> {
                locked(&self.0).push(batch.into_iter().map(|item| item.id).collect());
                Box::pin(async {})
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let clock = Arc::new(ManualClock::at(1_000));
            let kept = Arc::new(Kept(Mutex::default()));
            let engine = Engine::new(clock.clone(), kept.clone());
            engine.push("iMessage", typing_line(), msg("m1", A, 1_000)).await;
            engine.push("iMessage", typing_line(), msg("m2", A, 1_100)).await;
            engine.typing("iMessage", &phone(A), true, 1_200);
            clock.advance(3_000);
            assert_eq!(engine.fire_due().await, 0, "typing holds it");
            clock.advance(6_000);
            assert_eq!(engine.fire_due().await, 2);
            assert_eq!(*locked(&kept.0), vec![vec!["m1".to_owned(), "m2".to_owned()]]);
            engine.push("iMessage", LineTiming::immediate(), msg("m3", A, 20_000)).await;
            assert_eq!(locked(&kept.0).last().unwrap(), &vec!["m3".to_owned()]);
        });
    }

    #[test]
    fn closing_takes_everything_waiting_and_holds_nothing_after() {
        let quiet = LineTiming::of(Debounce::Quiet5000, None, false);
        let mut rule = Debouncer::new();
        // Nothing waiting: closing gives nothing.
        let mut idle = Debouncer::new();
        assert!(idle.close().is_empty());
        assert!(idle.closed());
        // Two conversations waiting, one of them behind a fetch, a typing
        // signal holding the other: all of it comes out, oldest batch first.
        rule.push(0, "iMessage", typing_line(), msg("a1", A, 0));
        let photo = msg("p1", "+15550000002", 20);
        rule.hold_media(20, "iMessage", &photo.received, quiet);
        rule.push(30, "iMessage", quiet, msg("b1", "+15550000002", 30));
        rule.push(40, "iMessage", typing_line(), msg("a2", A, 40));
        rule.typing(50, "iMessage", &phone(A), true, 50);
        // Past A's quiet (2 040) and B's (5 030): typing holds one, the fetch the other.
        assert!(rule.due(6_000).is_empty(), "typing and the fetch hold them");
        assert_eq!(ids(&rule.close()), ["a1", "a2", "b1"]);
        assert_eq!(rule.waiting(), 0);
        assert_eq!(rule.next_due(), None);
        // From now on what comes in goes at once, a fetch holds nothing,
        // and closing again gives nothing.
        rule.hold_media(50, "iMessage", &photo.received, quiet);
        assert_eq!(ids(&rule.push(60, "iMessage", quiet, photo.clone())), ["p1"]);
        rule.media_done("iMessage", &photo.received);
        assert_eq!(ids(&rule.push(70, "iMessage", typing_line(), msg("a3", A, 70))), ["a3"]);
        assert_eq!(rule.waiting(), 0);
        assert!(rule.close().is_empty());
    }

    #[test]
    fn closing_the_engine_hands_on_what_waits_before_anything_after() {
        use crate::clock::ManualClock;
        /// Keeps each batch once let through.
        struct Gated {
            kept: Mutex<Vec<Vec<String>>>,
            gate: tokio::sync::Semaphore,
        }
        impl Sink for Gated {
            fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()> {
                Box::pin(async move {
                    let _pass = self.gate.acquire().await.expect("the gate");
                    locked(&self.kept).push(batch.into_iter().map(|item| item.id).collect());
                })
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let clock = Arc::new(ManualClock::at(1_000));
            let sink = Arc::new(Gated { kept: Mutex::default(), gate: tokio::sync::Semaphore::new(0) });
            let engine = Engine::new(clock.clone(), sink.clone());
            let quiet = LineTiming::of(Debounce::Quiet5000, None, false);
            engine.push("iMessage", quiet, msg("m1", A, 1_000)).await;
            engine.push("iMessage", quiet, msg("m2", A, 1_100)).await;
            assert_eq!(engine.waiting(), 2);
            assert_eq!(engine.fire_due().await, 0, "not due: the clock never moves");

            // The close takes both and waits on the sink.
            let closing = tokio::spawn({
                let engine = engine.clone();
                async move { engine.close().await }
            });
            while !engine.closed() {
                tokio::task::yield_now().await;
            }
            assert_eq!(engine.waiting(), 0);
            // A message after the close is not held, and waits its turn
            // behind the batch being handed on. (On one thread this cannot
            // tell whether the close took the turn before or after taking
            // what waits; it pins what a sink sees.)
            let after = tokio::spawn({
                let engine = engine.clone();
                async move { engine.push("iMessage", quiet, msg("m3", A, 1_200)).await }
            });
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
            assert!(locked(&sink.kept).is_empty(), "the sink lets nothing through yet");
            assert_eq!(engine.waiting(), 0, "m3 is not held");
            sink.gate.add_permits(2);
            assert_eq!(closing.await.unwrap(), 2);
            after.await.unwrap();
            assert_eq!(*locked(&sink.kept), vec![vec!["m1".to_owned(), "m2".to_owned()], vec!["m3".to_owned()]]);
            // Closing again, with nothing waiting, hands on nothing.
            assert_eq!(engine.close().await, 0);
            assert_eq!(locked(&sink.kept).len(), 2);
        });
    }

    /// What a drain runs ([`Engine::close_and_wait`], from `Hub::drain`):
    /// a message whose attachment is still being fetched is waited for and
    /// handed on, within the wait; a fetch that never ends is waited for no
    /// longer.
    #[test]
    fn a_drain_waits_for_a_fetch_in_flight_within_its_wait() {
        use crate::clock::ManualClock;
        use tokio::time::Instant;
        struct Kept(Mutex<Vec<Vec<String>>>);
        impl Sink for Kept {
            fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()> {
                locked(&self.0).push(batch.into_iter().map(|item| item.id).collect());
                Box::pin(async {})
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().start_paused(true).build().unwrap();
        runtime.block_on(async {
            let clock = Arc::new(ManualClock::at(1_000));
            let kept = Arc::new(Kept(Mutex::default()));
            let engine = Engine::new(clock.clone(), kept.clone());
            let quiet = LineTiming::of(Debounce::Quiet5000, None, false);
            // As `channels` takes a photo: its batch held, the fetch counted,
            // run in a task that pushes it once fetched (two seconds).
            let photo = msg("p1", A, 1_000);
            engine.hold_media("iMessage", &photo.received, quiet);
            let fetching = engine.fetch_started();
            engine.push("iMessage", quiet, msg("t1", "+15550000002", 1_050)).await;
            let fetch = tokio::spawn({
                let engine = engine.clone();
                async move {
                    let _fetching = fetching;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    engine.push("iMessage", quiet, photo.clone()).await;
                    engine.media_done("iMessage", &photo.received);
                }
            });
            assert_eq!(engine.fetches(), 1);
            let started = Instant::now();
            let closed = engine.close_and_wait(Duration::from_secs(5)).await;
            let took = started.elapsed();
            assert_eq!(closed, Closed { handed_on: 1, still_fetching: 0 });
            assert!(took >= Duration::from_secs(2) && took < Duration::from_secs(5), "waited for the fetch alone: {took:?}");
            assert_eq!(*locked(&kept.0), vec![vec!["t1".to_owned()], vec!["p1".to_owned()]], "the photo, handed on before the wait ended");
            fetch.await.unwrap();

            // A fetch that never ends: the wait runs out, and says so.
            let stuck = engine.fetch_started();
            let started = Instant::now();
            let closed = engine.close_and_wait(Duration::from_secs(5)).await;
            let took = started.elapsed();
            assert_eq!(closed, Closed { handed_on: 0, still_fetching: 1 });
            assert!(took >= Duration::from_secs(5) && took < Duration::from_secs(6), "bounded by its wait: {took:?}");
            drop(stuck);
            assert_eq!(engine.fetches(), 0);

            // A fetch's task ended any other way (aborted) still lets go.
            let fetching = engine.fetch_started();
            let task = tokio::spawn(async move {
                let _fetching = fetching;
                std::future::pending::<()>().await;
            });
            tokio::task::yield_now().await;
            task.abort();
            let _ = task.await;
            assert_eq!(engine.fetches(), 0);
            let started = Instant::now();
            engine.fetches_done().await;
            assert_eq!(started.elapsed(), Duration::ZERO, "nothing in flight: no wait");
            assert_eq!(locked(&kept.0).len(), 2);
        });
    }

    /// A close whose sink is slow eats into the drain's wait, never adds to
    /// it: the deadline is taken before the close, so a slow hand-on plus a
    /// fetch that never ends stays within `fetch_wait`, and a hand-on
    /// slower than all of it leaves the fetches no wait at all.
    #[test]
    fn a_slow_close_and_a_long_fetch_share_one_deadline() {
        use crate::clock::ManualClock;
        use tokio::time::Instant;
        /// Takes `slow` of the runtime's time to hand on each batch.
        struct Slow {
            kept: Mutex<Vec<Vec<String>>>,
            slow: Duration,
        }
        impl Sink for Slow {
            fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()> {
                Box::pin(async move {
                    tokio::time::sleep(self.slow).await;
                    locked(&self.kept).push(batch.into_iter().map(|item| item.id).collect());
                })
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().start_paused(true).build().unwrap();
        runtime.block_on(async {
            let quiet = LineTiming::of(Debounce::Quiet5000, None, false);
            for (slow, took_at_least, took_under) in [
                // Three seconds to hand on, then the two left of five.
                (Duration::from_secs(3), Duration::from_secs(5), Duration::from_secs(6)),
                // Seven to hand on: past the deadline, the fetches get nothing more.
                (Duration::from_secs(7), Duration::from_secs(7), Duration::from_secs(8)),
            ] {
                let sink = Arc::new(Slow { kept: Mutex::default(), slow });
                let engine = Engine::new(Arc::new(ManualClock::at(1_000)), sink.clone());
                engine.push("iMessage", quiet, msg("m1", A, 1_000)).await;
                let stuck = engine.fetch_started();
                let started = Instant::now();
                let closed = engine.close_and_wait(Duration::from_secs(5)).await;
                let took = started.elapsed();
                assert_eq!(closed, Closed { handed_on: 1, still_fetching: 1 });
                assert!(took >= took_at_least && took < took_under, "a {slow:?} close within one deadline: {took:?}");
                assert_eq!(*locked(&sink.kept), vec![vec!["m1".to_owned()]], "the held batch went on");
                drop(stuck);
            }
        });
    }

    /// What a move's export runs before the record freezes
    /// ([`Engine::flush`]): everything held goes on, due or not, and the
    /// debounce stays open, so a burst after it is held as before.
    #[test]
    fn flushing_hands_on_what_waits_and_leaves_the_debounce_open() {
        use crate::clock::ManualClock;
        struct Kept(Mutex<Vec<Vec<String>>>);
        impl Sink for Kept {
            fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()> {
                locked(&self.0).push(batch.into_iter().map(|item| item.id).collect());
                Box::pin(async {})
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let clock = Arc::new(ManualClock::at(1_000));
            let kept = Arc::new(Kept(Mutex::default()));
            let engine = Engine::new(clock.clone(), kept.clone());
            let quiet = LineTiming::of(Debounce::Quiet5000, None, false);
            engine.push("iMessage", quiet, msg("m1", A, 1_000)).await;
            engine.push("iMessage", quiet, msg("m2", A, 1_100)).await;
            assert_eq!(engine.fire_due().await, 0, "not due yet");
            assert_eq!(engine.flush().await, 2);
            assert_eq!(*locked(&kept.0), vec![vec!["m1".to_owned(), "m2".to_owned()]]);
            assert!(!engine.closed(), "a flush is not a close");
            // After it, a burst waits its quiet as before.
            engine.push("iMessage", quiet, msg("m3", A, 1_200)).await;
            assert_eq!(engine.waiting(), 1, "held, not let straight through");
            assert_eq!(locked(&kept.0).len(), 1);
            clock.advance(5_000);
            assert_eq!(engine.fire_due().await, 1);
            assert_eq!(locked(&kept.0).last().unwrap(), &vec!["m3".to_owned()]);
            // Nothing waiting: a flush hands on nothing.
            assert_eq!(engine.flush().await, 0);
        });
    }

    /// A move's export waits for the attachment fetches, then flushes
    /// ([`Engine::flush`]). On a line that answers at once, the fetch's end
    /// wakes the timer and the export together: the timer may take the
    /// released batch first, and the flush, finding nothing, must still not
    /// return (and let the record freeze) before that hand-on is in the
    /// sink.
    #[test]
    fn a_flush_waits_for_a_hand_on_already_under_way() {
        use crate::clock::ManualClock;
        /// Keeps each batch once let through.
        struct Gated {
            kept: Mutex<Vec<Vec<String>>>,
            gate: tokio::sync::Semaphore,
        }
        impl Sink for Gated {
            fn deliver(&self, batch: Vec<Pending>) -> Fut<'_, ()> {
                Box::pin(async move {
                    let _pass = self.gate.acquire().await.expect("the gate");
                    locked(&self.kept).push(batch.into_iter().map(|item| item.id).collect());
                })
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let sink = Arc::new(Gated { kept: Mutex::default(), gate: tokio::sync::Semaphore::new(0) });
            let engine = Engine::new(Arc::new(ManualClock::at(1_000)), sink.clone());
            let at_once = LineTiming::immediate();
            // As `channels` takes a photo and its caption on such a line:
            // the caption queues behind the fetch.
            let photo = msg("p1", A, 1_000);
            engine.hold_media("iMessage", &photo.received, at_once);
            let fetching = engine.fetch_started();
            engine.push("iMessage", at_once, msg("t1", A, 1_050)).await;
            assert_eq!(engine.waiting(), 1, "the caption waits for the photo");
            // The fetch ends: the photo pushed, the hold let go (the timer's
            // wake-up), the guard dropped (the export's).
            engine.push("iMessage", at_once, photo.clone()).await;
            engine.media_done("iMessage", &photo.received);
            drop(fetching);
            engine.fetches_done().await;
            assert_eq!(engine.next_due(), Some(1_000), "due at once");

            // The timer first: it takes the batch and is handing it on.
            let timer = tokio::spawn({
                let engine = engine.clone();
                async move { engine.fire_due().await }
            });
            for _ in 0..20 {
                if engine.waiting() == 0 {
                    break;
                }
                tokio::task::yield_now().await;
            }
            assert_eq!(engine.waiting(), 0, "the timer took the batch");
            // The export's flush now: nothing is left to take, but the
            // hand-on under way is not in the sink yet. What the sink holds
            // as the flush returns is what the freeze after it would see.
            let flush = tokio::spawn({
                let engine = engine.clone();
                let sink = sink.clone();
                async move {
                    let handed_on = engine.flush().await;
                    (handed_on, locked(&sink.kept).len())
                }
            });
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
            assert!(!flush.is_finished(), "the flush returned while the timer's batch was still on its way");
            assert!(locked(&sink.kept).is_empty());
            sink.gate.add_permits(1);
            assert_eq!(timer.await.unwrap(), 2);
            assert_eq!(flush.await.unwrap(), (0, 1), "the timer handed it on, and the flush returned only once it was in the sink");
            assert_eq!(*locked(&sink.kept), vec![vec!["p1".to_owned(), "t1".to_owned()]], "photo and caption, one batch");
        });
    }

    /// A drain's wait too long to name a time for is no deadline at all,
    /// never a panic: with nothing in flight it returns at once.
    #[test]
    fn a_wait_too_long_to_name_a_time_for_does_not_panic() {
        use crate::clock::ManualClock;
        struct Dropped;
        impl Sink for Dropped {
            fn deliver(&self, _: Vec<Pending>) -> Fut<'_, ()> {
                Box::pin(async {})
            }
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().start_paused(true).build().unwrap();
        runtime.block_on(async {
            let engine = Engine::new(Arc::new(ManualClock::at(1_000)), Arc::new(Dropped));
            engine.push("iMessage", LineTiming::of(Debounce::Quiet5000, None, false), msg("m1", A, 1_000)).await;
            assert_eq!(engine.close_and_wait(Duration::MAX).await, Closed { handed_on: 1, still_fetching: 0 });
        });
    }
}
