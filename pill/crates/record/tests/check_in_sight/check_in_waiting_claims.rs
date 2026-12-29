//! A claimed item that waits on purpose (on something still open, or on the
//! member's answer) is no work of Hive's: a check-in skipped when inactive
//! stays quiet while it waits, however often the hub renews its lease, and
//! comes back once the wait is over. A message sent to a claim's thread
//! meanwhile is Hive's to look into, unless the member's answer is what
//! holds it. The digest says it is `waiting`, with no timer and no friction.
//! One that failed, ran out its lease or waits on nothing is Hive's still,
//! and an ask across a sealed wall never makes a claim wait, nor tells of
//! itself.
//!
//! `itm_01MB0N0BV6QW3ZW37559YN6TET` (`bugs/triage #88503`).
//!
//! Run with `cargo nextest run -p pill-record --test check_in_sight check_in_waiting_claims::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CheckInDigest, SqliteStore};
use serde_json::{json, Value};

/// How long the hub leaves between a project's check-ins by default.
const BEAT: Millis = 10 * MINUTE;
/// As a worker claims by default.
const LEASE: Millis = 30 * MINUTE;
/// A claim that runs past every read here.
const LONG: Millis = 12 * HOUR;

// ----------------------------------------------------------------- setup

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

struct Lab {
    w: World,
    project: ProjectId,
    outcome: OutcomeId,
    workhorse: RoleId,
    hive: ThreadId,
}

fn lab() -> Lab {
    lab_in(World::new())
}

fn lab_in(mut w: World) -> Lab {
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let hive = w.hive(&project);
    let settings = w.store.find::<Project>(project.as_str()).unwrap().unwrap().settings;
    assert!(settings.hive_check_in_skip_when_inactive, "the premise: skipped when inactive");
    Lab { w, project, outcome, workhorse, hive }
}

impl Lab {
    fn row(&self, thread: &ThreadId) -> Thread {
        self.w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
    }

    fn file(&mut self, title: &str) -> ItemId {
        let workhorse = self.workhorse.clone();
        self.file_for(Some(workhorse), title)
    }

    /// An item any thread in `role` may claim, or in any role.
    fn file_for(&mut self, role: Option<RoleId>, title: &str) -> ItemId {
        let mut file = item_under(&self.outcome, title);
        file.holder = Some(Holder::Agent { role });
        file.auto_dispatch = Some(false);
        self.w.file(self.w.member(), file).0
    }

    /// `item` claimed by `by`.
    fn claim(&mut self, by: &ThreadId, item: &ItemId, lease: Millis) {
        self.w.ok(World::agent(by), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease }));
    }

    /// A new item and the worker that claims it.
    fn claimed(&mut self, title: &str, lease: Millis) -> (ItemId, ThreadId) {
        let item = self.file(title);
        let (project, workhorse) = (self.project.clone(), self.workhorse.clone());
        let worker = self.w.thread_in(&project, &workhorse, &format!("{title}: worker"));
        self.claim(&worker, &item, lease);
        (item, worker)
    }

    /// `by` asks the member, or its Hive.
    fn asks(&mut self, by: &ThreadId, about: Option<&ItemId>, blocking: bool, of_member: bool) -> AskId {
        let to = match self.w.member() {
            Actor::Member { member } if of_member => Some(member),
            _ => None,
        };
        let args = json!({
            "title": "Which stock?", "to": to, "item": about, "blocking": blocking,
            "context": "The kit goes to print on one of two stocks, and the printer needs to know which.",
            "parts": [{ "id": "p1", "kind": "choice", "question": "Which stock?", "options": [
                { "id": "matte", "label": "Matte", "consequence": "It prints on matte." },
                { "id": "gloss", "label": "Gloss", "consequence": "It prints on gloss." },
            ] }],
        });
        let ask: AskId = match self.w.ok(World::agent(by), command("ask.raise", args)).output {
            Output::Raised { ask } => ask.id.clone(),
            other => panic!("nothing asked: {other:?}"),
        };
        assert_eq!(self.w.ask(&ask).for_hive.is_none(), of_member, "the premise: whose it is");
        ask
    }

    fn answer(&mut self, ask: &AskId) {
        self.w.ok(self.w.member(), command("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "chosen", "options": ["matte"] } })));
        assert_eq!(self.w.ask(ask).state, AskState::Answered, "the premise");
    }

    /// `item` waits on `ask`'s answer, its claim kept.
    fn waits_on(&mut self, item: &ItemId, ask: &AskId) {
        self.w.ok(self.w.member(), command("item.wait", json!({ "item": item, "on": [{ "on": { "kind": "event", "pattern": format!("ask.answered:{ask}") } }] })));
        let row = self.w.item(item);
        assert!(row.open_waits().next().is_some() && row.claim.is_some(), "the premise: claimed and waiting: {row:?}");
    }

    /// `item` waits on a time long past every read here, its claim kept.
    fn waits_long(&mut self, item: &ItemId) {
        self.w.ok(self.w.member(), command("item.wait", json!({ "item": item, "on": [{ "on": { "kind": "time", "at": self.w.now + 2 * DAY } }] })));
        assert!(self.w.item(item).claim.is_some(), "the premise: its claim is kept");
    }

    /// The member writes to `thread`: the message waits in its queue.
    fn message(&mut self, thread: &ThreadId) {
        self.w.ok(self.w.member(), command("thread.send", json!({ "thread": thread, "text": "Any news?" })));
        assert_eq!(self.row(thread).queued.len(), 1, "the premise: it waits");
    }

    fn want_turn(&mut self, thread: &ThreadId) -> Output {
        self.w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap().output
    }

    fn turn(&mut self, thread: &ThreadId, how: HowEnded) {
        assert_eq!(self.want_turn(thread), Output::Started);
        let turn = self.row(thread).turn;
        self.w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how, reason: (how == HowEnded::Failed).then(|| "its provider is down".to_owned()) })).unwrap();
    }

    /// Every check-in the hub opened run to its end, then every message
    /// waiting in the project's threads taken.
    fn settle(&mut self) {
        let project = self.project.clone();
        let ours = |w: &World| -> Vec<Thread> { w.store.all::<Thread>().unwrap().into_iter().filter(|t| t.project.as_ref() == Some(&project)).collect() };
        for thread in ours(&self.w).into_iter().filter(|t| t.origin.is_hidden_hub() && t.state != ThreadState::Archived) {
            if self.want_turn(&thread.id) == Output::Started {
                let turn = self.row(&thread.id).turn;
                self.w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.id.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
            }
        }
        for thread in ours(&self.w) {
            for message in &thread.queued {
                self.w.ok(self.w.member(), Command::ThreadQueuedCancel(QueuedOne { thread: thread.id.clone(), message: message.id.clone() }));
            }
        }
    }

    /// Whether the next beat takes the project as active: one that does
    /// says its `thread`.
    fn beat(&mut self) -> bool {
        self.w.pass(BEAT);
        let events = self.w.tick();
        events_of(&events, EventKind::ProjectHiveCheckedIn).iter().any(|e| e.row.id == self.project.as_str() && e.detail.get("thread").is_some())
    }

    fn digest(&self) -> (CheckInDigest, String, Value) {
        let (digest, text) = self.w.store.check_in_digest(&self.project, self.w.now, None, Some(&pill_record::ReadGate::open())).unwrap();
        let json = serde_json::to_value(&digest).unwrap();
        (digest, text, json)
    }

    /// Whether the digest says `item`'s claim waits, and its row as JSON.
    fn waiting(&self, item: &ItemId) -> (bool, Value) {
        let (digest, _, json) = self.digest();
        let row = json["stalled"].as_array().unwrap().iter().find(|s| s["item"] == item.as_str()).cloned().expect("named");
        (digest.stalled.iter().find(|s| &s.item == item).expect("named").waiting, row)
    }

    fn check_ins(&self) -> usize {
        self.w.store.all::<Thread>().unwrap().iter().filter(|t| t.project.as_ref() == Some(&self.project) && t.origin.is_hidden_hub()).count()
    }

    /// A second project behind a sealed wall, and its outcome.
    fn vault(&mut self) -> (ProjectId, OutcomeId) {
        let project = self.w.project("Client A");
        let outcome = self.w.outcome(&project, "The work");
        let vault: CompartmentId = made(&self.w.ok(self.w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
        self.w.ok(self.w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
        (project, outcome)
    }
}

// ------------------------------------------------------ the periodic wake

/// The report: every claimed item waits on the member's answer. For three
/// hours of ten-minute beats no check-in opens, while the hub keeps
/// renewing the leases; one answer, and the next beat is taken.
#[test]
fn claims_waiting_on_the_member_open_no_check_in_until_one_is_answered() {
    let mut lab = lab();
    let mut asked = Vec::new();
    for title in ["Print the flyers", "Book the van", "Order the ink"] {
        let (item, worker) = lab.claimed(title, LEASE);
        let ask = lab.asks(&worker, Some(&item), true, true);
        lab.waits_on(&item, &ask);
        asked.push((item, worker, ask));
    }
    lab.settle();
    let (before, first) = (lab.check_ins(), lab.w.item(&asked[0].0).claim.unwrap().lease_until);
    for n in 0..18 {
        assert!(!lab.beat(), "beat {n}: taken as active");
    }
    assert_eq!(lab.check_ins(), before, "none opened");
    for (item, worker, _) in &asked {
        let claim = lab.w.item(item).claim.expect("its claim is kept");
        assert_eq!(&claim.thread, worker);
        assert!(claim.lease_until > lab.w.now && claim.lease_until > first, "the premise: renewed");
    }

    lab.answer(&asked[0].2);
    assert!(lab.beat(), "answered: not taken as active");
}

/// A claim waiting on Hive's own answer, or on nothing, is Hive's.
#[test]
fn a_claim_waiting_on_hive_or_nothing_still_wakes_it() {
    let mut idle = lab();
    idle.claimed("Print the flyers", LONG);
    idle.settle();
    assert!(idle.beat(), "waiting on nothing");

    let mut asks = lab();
    let (item, worker) = asks.claimed("Print the flyers", LONG);
    asks.asks(&worker, Some(&item), true, false);
    asks.settle();
    assert!(asks.beat(), "waiting on Hive");
}

/// The same with a message sent to the blocked worker: it takes no turn
/// until the member answers, so the message waits as long, and no beat of
/// three hours is taken over it. Answered, the next one is.
#[test]
fn a_message_for_a_claim_blocked_on_the_member_opens_no_check_in_until_it_is_answered() {
    let mut lab = lab();
    let (item, worker) = lab.claimed("Print the flyers", LEASE);
    let ask = lab.asks(&worker, Some(&item), true, true);
    lab.settle();
    lab.message(&worker);
    assert_eq!(lab.want_turn(&worker), Output::Blocked { ask: ask.clone() }, "the premise: it takes no turn");
    let before = lab.check_ins();
    for n in 0..18 {
        assert!(!lab.beat(), "beat {n}: taken as active");
    }
    assert_eq!(lab.check_ins(), before, "none opened");
    assert_eq!(lab.row(&worker).queued.len(), 1, "the premise: it waits still");
    assert_eq!(lab.w.item(&item).claim.map(|c| c.thread), Some(worker), "the premise: its claim is kept");

    lab.answer(&ask);
    assert!(lab.beat(), "answered: not taken as active");
}

/// Said stuck, sent a message it could take or failed while it waits: Hive's
/// again. A failure opens a check-in at once, which the beat gives way to;
/// once that one is over, the claim is Hive's at the next beat still.
#[test]
fn a_waiting_claim_gone_wrong_wakes_hive() {
    type Wrong = fn(&mut Lab, &ItemId, &ThreadId);
    let cases: [(&str, Wrong); 4] = [
        ("stuck", |lab, item, _| {
            lab.w.ok(lab.w.member(), command("item.stuck", json!({ "item": item, "reason": "The press is down" })));
        }),
        ("a message, its ask not blocking", |lab, _, worker| lab.message(worker)),
        ("a message, its item alone waiting", |lab, _, worker| lab.message(worker)),
        ("failed", |lab, item, worker| {
            // It takes no turn while it is blocked: this one is not.
            let ask = lab.asks(worker, Some(item), false, true);
            lab.waits_on(item, &ask);
            lab.turn(worker, HowEnded::Failed);
        }),
    ];
    for (what, wrong) in cases {
        let mut lab = lab();
        let (item, worker) = lab.claimed("Print the flyers", LONG);
        if what != "failed" {
            match what {
                "a message, its item alone waiting" => lab.waits_long(&item),
                _ => {
                    lab.asks(&worker, Some(&item), what != "a message, its ask not blocking", true);
                }
            }
            lab.settle();
            assert!(!lab.beat(), "{what}: the premise: quiet");
        }
        lab.settle();
        let before = lab.check_ins();
        wrong(&mut lab, &item, &worker);
        if what == "failed" {
            assert_eq!(lab.check_ins(), before + 1, "{what}: Hive is not told at once");
            lab.settle();
            assert!(lab.w.item(&item).claim.is_some(), "{what}: the premise: its claim is kept");
        }
        assert!(lab.beat(), "{what}: not taken as active");
    }
}

// --------------------------------------------------------- the sealed wall

/// The one ask a claim's thread is blocked on is about an item now across a
/// sealed wall: the project does not see it, so the claim is as with no
/// ask, for the beat and in the digest.
#[test]
fn an_ask_across_a_sealed_wall_never_makes_a_claim_wait() {
    let mut lab = lab();
    let (_, vaults) = lab.vault();
    let (item, worker) = lab.claimed("Print the flyers", LONG);
    let secret = lab.file("Nightjar brief");
    let ask = lab.asks(&worker, Some(&secret), true, true);
    lab.settle();
    assert!(lab.waiting(&item).0, "the premise: waiting while it is seen");
    assert!(!lab.beat(), "the premise: quiet while it is seen");

    lab.w.ok(lab.w.member(), command("item.move", json!({ "item": secret, "outcome": vaults })));
    lab.settle();
    assert_eq!(lab.w.ask(&ask).state, AskState::Open, "the premise: still open");
    let (waiting, row) = lab.waiting(&item);
    assert!(!waiting && row.get("waiting").is_none(), "{row}");
    assert!(!lab.digest().1.contains(", waiting"), "no hint of it");
    assert!(lab.beat(), "an unseen ask kept it quiet");
}

/// A message held by an ask the project does not see is as one held by
/// none: Hive's, though the item waits on something else too.
#[test]
fn a_message_held_by_an_ask_across_a_sealed_wall_wakes_hive() {
    for unseen in [false, true] {
        let mut lab = lab();
        let (_, vaults) = lab.vault();
        let (item, worker) = lab.claimed("Print the flyers", LONG);
        lab.waits_long(&item);
        let secret = lab.file("Nightjar brief");
        let ask = lab.asks(&worker, Some(&secret), true, true);
        if unseen {
            lab.w.ok(lab.w.member(), command("item.move", json!({ "item": secret, "outcome": vaults })));
        }
        lab.settle();
        assert!(!lab.beat(), "unseen {unseen}: the premise: quiet with no message");
        lab.message(&worker);
        assert_eq!(lab.want_turn(&worker), Output::Blocked { ask }, "unseen {unseen}: the premise: it takes no turn");
        assert_eq!(lab.beat(), unseen, "unseen {unseen}");
    }
}

/// The claiming thread itself is across the wall: its own ask counts for
/// nothing, only what the item says of itself.
#[test]
fn a_claiming_thread_across_a_sealed_wall_counts_by_its_item_alone() {
    for item_waits in [false, true] {
        let mut lab = lab();
        let (vault, _) = lab.vault();
        // In a role of the workspace's, so it may move.
        let role = lab.w.role("Courier", |_| {});
        let item = lab.file_for(None, "Print the flyers");
        let project = lab.project.clone();
        let worker = lab.w.thread_in(&project, &role, "Worker");
        lab.claim(&worker, &item, LONG);
        lab.asks(&worker, None, true, true);
        if item_waits {
            lab.waits_long(&item);
        }
        lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: worker.clone(), project: Some(vault) }));
        assert_eq!(lab.w.item(&item).claim.map(|c| c.thread), Some(worker), "the premise: still its claim");
        lab.settle();
        let (waiting, row) = lab.waiting(&item);
        assert!(!waiting && row["ungoverned"] == true && row.get("waiting").is_none(), "nothing said of it: {row}");
        assert_eq!(lab.beat(), !item_waits, "its item waits: {item_waits}");
    }
}

// -------------------------------------------------------------- the digest

/// Idle past the nudge timer, claims that wait with no ask blocking their
/// threads say so and are no friction; waiting on nothing, or their leases
/// run out, they are.
#[test]
fn the_digest_says_a_claim_waits_and_counts_no_friction() {
    const STALLED: &str = "3 stalled claims";
    let friction = |lab: &Lab| lab.digest().0.friction.iter().any(|f| f.starts_with(STALLED));
    let mut lab = lab();
    let hive = lab.hive.clone();
    let mut items = Vec::new();
    for title in ["Print the flyers", "Book the van", "Order the ink"] {
        let (item, _) = lab.claimed(title, LONG);
        items.push(item);
    }
    // Read, never ticked: the hub's sweep nudges nobody meanwhile.
    lab.w.pass(5 * HOUR);
    let (_, text, _) = lab.digest();
    assert!(friction(&lab), "the premise: waiting on nothing: {text}");
    assert_eq!(text.matches(", past 4h00m nudge timer)").count(), 3, "{text}");
    let (waiting, row) = lab.waiting(&items[0]);
    assert!(!waiting && row.get("waiting").is_none(), "0 B when not: {row}");

    // Hive asked, not their threads: nothing blocks those.
    let ask = lab.asks(&hive, None, false, true);
    for item in &items {
        lab.waits_on(item, &ask);
    }
    let (digest, text, _) = lab.digest();
    assert!(!friction(&lab), "{:?}", digest.friction);
    assert_eq!(text.matches(" left, waiting)").count(), 3, "{text}");
    assert!(!text.contains("nudge timer"), "{text}");
    for item in &items {
        let (waiting, row) = lab.waiting(item);
        assert!(waiting && row["waiting"] == true && row.get("blocked_by").is_none(), "{row}");
    }

    lab.w.pass(LONG);
    assert!(lab.waiting(&items[0]).0, "waiting still");
    assert!(friction(&lab), "their leases ran out: {:?}", lab.digest().0.friction);
}

/// Each ask that makes a claim wait, and those that do not.
#[test]
fn a_claim_waits_on_the_members_asks_alone() {
    let dir = std::env::temp_dir().join(format!("pill-waiting-claims-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("record.db");
    let mut lab = lab_in(World::with(SqliteStore::open(&db).unwrap()));
    let hive = lab.hive.clone();
    // Its thread's own, not blocking.
    let (own, worker) = lab.claimed("Print the flyers", LONG);
    lab.asks(&worker, None, false, true);
    // Hive's about the item: blocking, then not.
    let (held, _) = lab.claimed("Book the van", LONG);
    lab.asks(&hive, Some(&held), true, true);
    let (free, _) = lab.claimed("Order the ink", LONG);
    lab.asks(&hive, Some(&free), false, true);
    // Any about a gated item: gated since it was claimed, as none is
    // claimed gated.
    let (gated, _) = lab.claimed("Post the kit", LONG);
    let raw = rusqlite::Connection::open(&db).unwrap();
    assert_eq!(raw.execute("UPDATE r_item SET body = json_set(body, '$.gate', json('[\"outside\"]')) WHERE id = ?", [gated.as_str()]).unwrap(), 1);
    drop(raw);
    assert_eq!(lab.w.item(&gated).gate, ["outside"], "the premise: gated");
    lab.asks(&hive, Some(&gated), false, true);
    // One for Hive to answer.
    let (hives, asker) = lab.claimed("Fold the maps", LONG);
    lab.asks(&asker, Some(&hives), false, false);
    // A Hive thread's own claim, waiting on nothing.
    let project = lab.project.clone();
    let idle = lab.file_for(None, "Plan the day");
    let plans = lab.w.discussion(&project, "Plans");
    lab.claim(&plans, &idle, LONG);

    for (item, waits, what) in [(&own, true, "its thread's"), (&held, true, "blocking its item"), (&free, false, "about its item"), (&gated, true, "about its gated item"), (&hives, false, "for Hive"), (&idle, false, "Hive's claim, no ask")] {
        assert_eq!(lab.waiting(item).0, waits, "{what}");
    }

    lab.w.ok(lab.w.member(), command("item.stuck", json!({ "item": own, "reason": "The press is down" })));
    assert!(!lab.waiting(&own).0, "stuck");
    drop(lab);
    let _ = std::fs::remove_dir_all(&dir);
}
