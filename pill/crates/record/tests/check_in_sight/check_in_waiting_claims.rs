//! A claimed item that waits on purpose (on something still open, or on the
//! member's answer) is no work of Hive's: a check-in skipped when inactive
//! stays quiet while it waits, however often the hub renews its lease, and
//! comes back once the wait is over. A message sent to a claim's thread
//! meanwhile is Hive's to look into, unless the member's answer is what
//! holds it. The digest says it is `waiting`, with no timer and no friction.
//! One that failed, ran out its lease or waits on nothing is Hive's still,
//! and an ask across a sealed wall never makes a claim wait, nor tells of
//! itself. The hub's idle sweep goes by the same: a claim whose item the
//! member's answer holds, whoever asked, is never nudged or taken back
//! while its thread is well, and is idle afresh from the answer, or from
//! the removal of the thread that asked.
//!
//! `itm_01MB0N0BV6QW3ZW37559YN6TET` (`bugs/triage #88503`),
//! `itm_01MB0VMD2TQA3NPHYAAD464KMV` (`#88851`),
//! `itm_01MB14NJESCGXZFX48KGG2DKYK` (`#89251`),
//! `itm_01MB1ED4F1NXWAVT82G1G19RHE` (`#89845`),
//! `itm_01MB1X0X01Q6G2Q6Q4PYHS9B84` (`#90519`).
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
/// A claim that outlasts the sweep's nudge and its reclaim.
const LONGEST: Millis = 3 * DAY;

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

/// A lab whose record is a file, for [`gate`], and its folder.
fn lab_on_disk(name: &str) -> (Lab, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-waiting-claims-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    (lab_in(World::with(SqliteStore::open(dir.join("record.db")).unwrap())), dir)
}

/// `item` gated since it was claimed, as none is claimed gated.
fn gate(lab: &Lab, dir: &std::path::Path, item: &ItemId) {
    let raw = rusqlite::Connection::open(dir.join("record.db")).unwrap();
    assert_eq!(raw.execute("UPDATE r_item SET body = json_set(body, '$.gate', json('[\"outside\"]')) WHERE id = ?", [item.as_str()]).unwrap(), 1);
    drop(raw);
    assert_eq!(lab.w.item(item).gate, ["outside"], "the premise: gated");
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
        self.asks_on(by, None, about, blocking, of_member)
    }

    /// The same, on another thread `by` answers for.
    fn asks_on(&mut self, by: &ThreadId, on: Option<&ThreadId>, about: Option<&ItemId>, blocking: bool, of_member: bool) -> AskId {
        let to = match self.w.member() {
            Actor::Member { member } if of_member => Some(member),
            _ => None,
        };
        let args = json!({
            "title": "Which stock?", "to": to, "thread": on, "item": about, "blocking": blocking,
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

    fn withdraw(&mut self, ask: &AskId) {
        self.w.ok(self.w.member(), command("ask.withdraw", json!({ "ask": ask, "note": "Not needed" })));
        assert_eq!(self.w.ask(ask).state, AskState::Withdrawn, "the premise");
    }

    /// `thread` removed for good, its helpers with it: `ask` is withdrawn,
    /// its event saying nothing of who saw it.
    fn removes(&mut self, thread: &ThreadId, ask: &AskId) {
        let done = self.w.ok(self.w.member(), Command::ThreadRemove(OnThread { thread: thread.clone() }.into()));
        assert!(self.w.store.find::<Thread>(thread.as_str()).unwrap().is_none(), "the premise: gone");
        assert_eq!(self.w.ask(ask).state, AskState::Withdrawn, "the premise: withdrawn as its thread went");
        let withdrawn = events_of(&done.events, EventKind::AskWithdrawn);
        let said = &withdrawn.iter().find(|e| e.row.id == ask.as_str()).expect("said").detail;
        assert_eq!(said.as_object().unwrap().keys().collect::<Vec<_>>(), ["note", "rule"], "{said}");
    }

    fn held_claim(&self, item: &ItemId) -> Claim {
        self.w.item(item).claim.unwrap_or_else(|| panic!("{item} lost its claim"))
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

    /// Whether the digest says the hub's sweep takes `item`'s claim back
    /// next, read for `caller`.
    fn due(&self, item: &ItemId, caller: Option<&dyn Fn(&ThreadId) -> bool>) -> bool {
        let (_, text) = self.w.store.check_in_digest(&self.project, self.w.now, caller, Some(&pill_record::ReadGate::open())).unwrap();
        let named = text.lines().find_map(|l| l.strip_prefix("  Stalled or warm claims, oldest idle first: ")).expect("named");
        named.split("; ").find(|e| e.contains(item.as_str())).expect("named").contains("[hub reclaims next]")
    }

    /// One tick of the hub's: the items whose claims it nudged, and those
    /// whose claims it took back.
    fn sweep(&mut self) -> (Vec<String>, Vec<String>) {
        let events = self.w.tick();
        let of = |kind| {
            let mut ids: Vec<String> = events_of(&events, kind).iter().map(|e| e.row.id.clone()).collect();
            ids.sort();
            ids
        };
        (of(EventKind::ItemClaimNudged), of(EventKind::ItemClaimReclaimed))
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

/// A thread waiting for room, its item waiting on a time, is no work of
/// Hive's while an ask the project sees holds it for the member. The same
/// ask across a sealed wall holds nothing: the thread is work under way.
#[test]
fn a_thread_waiting_for_room_on_an_ask_across_a_sealed_wall_wakes_hive() {
    for unseen in [false, true] {
        let mut lab = lab();
        let (vault, vaults) = lab.vault();
        // The role's one turn at once is taken in another project: nothing
        // here runs.
        let role = lab.w.role("Courier", |role| role.at_once = Some(1));
        let elsewhere = lab.w.project("Autumn launch");
        assert_ne!(elsewhere, vault);
        let busy = lab.w.thread_in(&elsewhere, &role, "Busy");
        assert_eq!(lab.want_turn(&busy), Output::Started, "unseen {unseen}: the premise: the room is taken");
        let item = lab.file_for(None, "Print the flyers");
        let project = lab.project.clone();
        let worker = lab.w.thread_in(&project, &role, "Worker");
        lab.claim(&worker, &item, LONG);
        lab.waits_long(&item);
        let secret = lab.file("Nightjar brief");
        lab.settle();
        assert!(matches!(lab.want_turn(&worker), Output::Queued { .. }), "unseen {unseen}: the premise: no room");
        let ask = lab.asks(&worker, Some(&secret), true, true);
        if unseen {
            lab.w.ok(lab.w.member(), command("item.move", json!({ "item": secret, "outcome": vaults })));
        }
        lab.settle();
        assert_eq!(lab.beat(), unseen, "unseen {unseen}");
        assert_eq!(lab.row(&worker).state, ThreadState::Queued, "unseen {unseen}: the premise: it waits for room still");
        assert_eq!(lab.w.ask(&ask).state, AskState::Open, "unseen {unseen}: the premise: still open");
    }
}

// --------------------------------------------------------- the idle sweep

/// A claim whose item an ask for the member holds, raised by another
/// thread, is neither nudged nor taken back nor counted stalled, and never
/// said due: a blocking ask, or any on a gated item. One that holds
/// nothing, one for Hive and one across a sealed wall keep no claim. The
/// ask answered or withdrawn, its claim is idle from then: kept at the next
/// sweep, however long the wait was, then nudged and taken back as any other.
#[test]
fn the_sweep_leaves_a_claim_the_members_answer_holds() {
    let (mut lab, dir) = lab_on_disk("sweep");
    let (vault, _) = lab.vault();
    let hive = lab.hive.clone();
    let project = lab.project.clone();
    // In a role of the workspace's, so it may move.
    let courier = lab.w.role("Courier", |_| {});
    let asker = lab.w.thread_in(&project, &courier, "Asker");
    let mover = lab.w.thread_in(&project, &courier, "Mover");

    let (plain, _) = lab.claimed("Print the flyers", LONGEST);
    let (held, _) = lab.claimed("Book the van", LONGEST);
    let answered = lab.asks(&hive, Some(&held), true, true);
    let (gated, _) = lab.claimed("Post the kit", LONGEST);
    gate(&lab, &dir, &gated);
    let withdrawn = lab.asks(&hive, Some(&gated), false, true);
    let (free, _) = lab.claimed("Order the ink", LONGEST);
    lab.asks(&hive, Some(&free), false, true);
    let (hives, _) = lab.claimed("Fold the maps", LONGEST);
    lab.asks(&asker, Some(&hives), true, false);
    let (walled, _) = lab.claimed("Pack the boxes", LONGEST);
    let secret = lab.asks(&mover, Some(&walled), true, true);
    lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: mover, project: Some(vault) }));
    let unseen = lab.w.ask(&secret);
    assert!(unseen.state == AskState::Open && unseen.item.as_ref() == Some(&walled), "the premise: open, about it still: {unseen:?}");

    let ids = |items: &[&ItemId]| {
        let mut ids: Vec<String> = items.iter().map(|i| i.to_string()).collect();
        ids.sort();
        ids
    };
    let swept = ids(&[&plain, &free, &hives, &walled]);
    lab.w.pass(4 * HOUR + MINUTE);
    assert_eq!(lab.sweep(), (swept.clone(), Vec::new()), "nudged");
    lab.w.pass(20 * HOUR);
    for (item, due, what) in [(&plain, true, "no ask"), (&held, false, "blocking"), (&gated, false, "on a gated item"), (&free, true, "holding nothing"), (&hives, true, "for Hive"), (&walled, true, "across a wall")] {
        assert_eq!(lab.due(item, None), due, "{what}");
    }
    // Read for a caller that does not see who asked, the ask is as if it
    // were not there: nothing said tells of it.
    let blind = |thread: &ThreadId| thread != &hive;
    assert!(lab.due(&held, Some(&blind)) && lab.due(&gated, Some(&blind)), "an ask the caller does not see is told of");
    assert_eq!(lab.sweep(), (Vec::new(), swept), "taken back");
    for item in [&held, &gated] {
        let claim = lab.w.item(item).claim.expect("its claim is kept");
        assert!(claim.nudged_at.is_none() && claim.idle_check_ins == 0, "{claim:?}");
    }

    lab.answer(&answered);
    lab.withdraw(&withdrawn);
    for item in [&held, &gated] {
        assert_eq!(lab.held_claim(item).active_at, Some(lab.w.now), "idle from its ask's end");
        assert!(!lab.due(item, None), "said due as its ask settled");
    }
    lab.w.pass(MINUTE);
    assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "kept as its ask settled");
    let both = ids(&[&held, &gated]);
    lab.w.pass(4 * HOUR);
    assert_eq!(lab.sweep(), (both.clone(), Vec::new()), "nudged as any other");
    lab.w.pass(20 * HOUR);
    assert!(lab.due(&held, None) && lab.due(&gated, None), "due as any other");
    assert_eq!(lab.sweep(), (Vec::new(), both), "taken back as any other");
    drop(lab);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A claim whose thread's last turn failed is a dead one: taken back
/// `failed_reclaim_mins` after the failure though an ask of another
/// thread's holds its item. The ask stays open. With that reclaim off, the
/// ask keeps the claim as it does a live one's. (That the digest agrees is
/// read in `check_in::interrupted_claim_tests`: its text never says so of a
/// failed claim.)
#[test]
fn the_sweep_takes_back_a_dead_claim_the_members_answer_holds() {
    for off in [false, true] {
        let mut lab = lab();
        let hive = lab.hive.clone();
        let failed_mins = if off { 0 } else { 30 };
        lab.w.ok(lab.w.member(), command("project.set_check_in_policy", json!({ "project": lab.project, "failed_reclaim_mins": failed_mins })));
        let (dead, worker) = lab.claimed("Print the flyers", LONGEST);
        let (well, _) = lab.claimed("Book the van", LONGEST);
        let ask = lab.asks(&hive, Some(&dead), true, true);
        lab.asks(&hive, Some(&well), true, true);
        lab.w.pass(DAY + HOUR);
        assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "off {off}: the premise: both held");

        lab.turn(&worker, HowEnded::Failed);
        lab.w.pass(29 * MINUTE);
        assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "off {off}: too soon");

        lab.w.pass(MINUTE);
        let taken = if off { Vec::new() } else { vec![dead.to_string()] };
        assert_eq!(lab.sweep(), (Vec::new(), taken), "off {off}: taken back");
        assert_eq!(lab.w.item(&dead).claim.is_some(), off, "off {off}");
        assert_eq!(lab.w.ask(&ask).state, AskState::Open, "off {off}: the ask stays open");
    }
}

/// The last ask holding a claim's item settled, the claim has a whole
/// default lease again too, never shortened; not while another still holds
/// it, and never one whose lease ran out meanwhile.
#[test]
fn a_settled_ask_leaves_the_claim_it_held_a_whole_lease() {
    let mut lab = lab();
    let hive = lab.hive.clone();
    let (short, _) = lab.claimed("Print the flyers", LEASE);
    let (long, _) = lab.claimed("Book the van", LONG);
    let (over, _) = lab.claimed("Order the ink", 5 * MINUTE);
    let first = lab.asks(&hive, Some(&short), true, true);
    // Another thread's: the same one's would be the same ask again.
    let other = lab.w.discussion(&lab.project.clone(), "The paper");
    let last = lab.asks(&other, Some(&short), true, true);
    assert_ne!(first, last, "the premise: two asks");
    let on_long = lab.asks(&hive, Some(&long), true, true);
    let on_over = lab.asks(&hive, Some(&over), true, true);
    let before = [&short, &long, &over].map(|item| lab.held_claim(item));

    // No tick between: the third's lease ran out, its claim still written.
    lab.w.pass(20 * MINUTE);
    lab.answer(&first);
    assert_eq!(lab.held_claim(&short), before[0], "another ask holds it still");
    lab.withdraw(&last);
    lab.answer(&on_long);
    lab.answer(&on_over);
    let (short, long) = (lab.held_claim(&short), lab.held_claim(&long));
    assert_eq!((short.active_at, short.lease_until), (Some(lab.w.now), lab.w.now + LEASE));
    assert_eq!((long.active_at, long.lease_until), (Some(lab.w.now), before[1].lease_until), "never shortened");
    assert_eq!(lab.held_claim(&over), before[2], "a lease run out is not brought back");
}

/// An ask that approves the very gate it held the item by lifts that gate
/// as it is answered: it held the claim all the same.
#[test]
fn an_answer_that_lifts_the_gate_restarts_the_claims_clock() {
    let (mut lab, dir) = lab_on_disk("gate-lift");
    let hive = lab.hive.clone();
    let (item, _) = lab.claimed("Post the kit", LONGEST);
    gate(&lab, &dir, &item);
    let mut part = PartKind::Approve.example();
    part["id"] = "p1".into();
    let Actor::Member { member } = lab.w.member() else { panic!("the member") };
    let args = json!({
        "title": "Post it?", "to": member, "item": item, "blocking": false, "gate": "outside", "parts": [part],
        "context": "The kit goes out by post once this is approved: a test fixture.",
    });
    let ask: AskId = match lab.w.ok(World::agent(&hive), command("ask.raise", args)).output {
        Output::Raised { ask } => ask.id.clone(),
        other => panic!("nothing asked: {other:?}"),
    };
    lab.w.pass(DAY + HOUR);
    assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "the premise: held");
    lab.w.ok(lab.w.member(), command("ask.answer", json!({ "ask": ask, "part": "p1", "value": AnswerValue::Yes, "through": "the app" })));
    assert!(lab.w.item(&item).gate.is_empty(), "the premise: its gate is lifted");
    assert_eq!(lab.held_claim(&item).active_at, Some(lab.w.now));
    lab.w.pass(MINUTE);
    assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "kept");
    drop(lab);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An ask that held no claim moves no clock as it settles, so none tells of
/// one the project does not see: one for Hive, one that holds nothing, one
/// raised across a sealed wall, answered or withdrawn as its thread is
/// removed. Nor does one that held a dead claim: its answer wakes no turn.
#[test]
fn a_settled_ask_that_held_no_claim_leaves_its_clock() {
    let mut lab = lab();
    let (vault, _) = lab.vault();
    let hive = lab.hive.clone();
    let project = lab.project.clone();
    let courier = lab.w.role("Courier", |_| {});
    let asker = lab.w.thread_in(&project, &courier, "Asker");
    let movers = ["Mover", "Leaver"].map(|title| lab.w.thread_in(&project, &courier, title));

    let (hives, _) = lab.claimed("Fold the maps", LONGEST);
    let for_hive = lab.asks(&asker, Some(&hives), true, false);
    let (free, _) = lab.claimed("Order the ink", LONGEST);
    let idle = lab.asks(&hive, Some(&free), false, true);
    let (walled, _) = lab.claimed("Pack the boxes", LONGEST);
    let secret = lab.asks(&movers[0], Some(&walled), true, true);
    let (left, _) = lab.claimed("Seal the boxes", LONGEST);
    let gone = lab.asks(&movers[1], Some(&left), true, true);
    for mover in &movers {
        lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: mover.clone(), project: Some(vault.clone()) }));
    }
    let (dead, worker) = lab.claimed("Print the flyers", LONGEST);
    let on_dead = lab.asks(&hive, Some(&dead), true, true);
    lab.turn(&worker, HowEnded::Failed);
    let items = [&hives, &free, &walled, &left, &dead];
    let before = items.map(|item| lab.held_claim(item));

    lab.w.pass(HOUR);
    lab.w.ok(World::agent(&hive), command("ask.answer", json!({ "ask": for_hive, "part": "p1", "value": { "kind": "chosen", "options": ["matte"] } })));
    assert_eq!(lab.w.ask(&for_hive).state, AskState::Answered, "the premise: Hive answered");
    for ask in [&idle, &secret, &on_dead] {
        lab.answer(ask);
    }
    lab.w.ok(lab.w.member(), Command::ThreadRemove(OnThread { thread: movers[1].clone() }.into()));
    assert_eq!(lab.w.ask(&gone).state, AskState::Withdrawn, "the premise: withdrawn as its thread went");
    assert_eq!(items.map(|item| lab.held_claim(item)), before);
}

/// A thread the project sees is removed while its asks hold two claims for
/// the member: both are idle from then, as had he answered, with a whole
/// default lease and never a shorter one. A day's wait costs neither its
/// claim at the next sweep; idle on, it is nudged and taken back as any.
#[test]
fn removing_a_seen_asking_thread_restarts_the_claims_it_held() {
    let mut lab = lab();
    let asker = lab.w.discussion(&lab.project.clone(), "The paper");
    let wait = DAY + HOUR;
    let (short, _) = lab.claimed("Print the flyers", wait + 10 * MINUTE);
    let (long, _) = lab.claimed("Book the van", LONGEST);
    let ask = lab.asks(&asker, Some(&short), true, true);
    lab.asks(&asker, Some(&long), true, true);
    let until = lab.held_claim(&long).lease_until;
    lab.w.pass(wait);
    assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "the premise: both held");
    assert_eq!(lab.held_claim(&short).lease_until, lab.w.now + 10 * MINUTE, "the premise: near its end");

    lab.removes(&asker, &ask);
    let claims = [&short, &long].map(|item| lab.held_claim(item));
    assert_eq!((claims[0].active_at, claims[0].lease_until), (Some(lab.w.now), lab.w.now + LEASE));
    assert_eq!((claims[1].active_at, claims[1].lease_until), (Some(lab.w.now), until), "never shortened");
    assert!(!lab.due(&short, None) && !lab.due(&long, None), "said due as its ask went");
    lab.w.pass(MINUTE);
    assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "kept");
    assert_eq!([&short, &long].map(|item| lab.held_claim(item)), claims);

    // The short one's worker says no more: its lease runs out first.
    lab.w.pass(4 * HOUR);
    assert_eq!(lab.sweep(), (vec![long.to_string()], Vec::new()), "nudged as any other");
    lab.w.pass(20 * HOUR);
    assert!(lab.due(&long, None), "due as any other");
    assert_eq!(lab.sweep(), (Vec::new(), vec![long.to_string()]), "taken back as any other");
}

/// A helper that asked goes with the thread that started it: the claim its
/// ask held is idle from then when the project saw it, and is left as it
/// was when the helper straddled a sealed wall, its lead moved behind it.
#[test]
fn removing_a_lead_restarts_the_claim_its_helpers_ask_held_only_when_seen() {
    for sealed in [false, true] {
        let mut lab = lab();
        let (vault, _) = lab.vault();
        let project = lab.project.clone();
        let lead = lab.w.discussion(&project, "Lead");
        let mut create = new_thread(Some(&project), "Side helper");
        create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
        let helper: ThreadId = made(&lab.w.ok(World::agent(&lead), Command::ThreadCreate(create)));
        let (item, _) = lab.claimed("Print the flyers", LONGEST);
        let ask = lab.asks(&helper, Some(&item), true, true);
        assert!(lab.waiting(&item).0, "sealed {sealed}: the premise: seen");
        if sealed {
            lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: lead.clone(), project: Some(vault) }));
            assert_eq!(lab.row(&helper).project.as_ref(), Some(&project), "the premise: the helper stays, straddling");
            assert_eq!(lab.w.ask(&ask).state, AskState::Open, "the premise: still open");
            assert!(!lab.waiting(&item).0, "the premise: unseen");
        }
        let before = lab.held_claim(&item);

        lab.w.pass(DAY + HOUR);
        lab.removes(&lead, &ask);
        assert!(lab.w.store.find::<Thread>(helper.as_str()).unwrap().is_none(), "sealed {sealed}: the premise: its helper went too");
        let after = lab.held_claim(&item);
        if sealed {
            assert_eq!(after, before, "an unseen ask moved its clock");
        } else {
            assert_eq!((after.active_at, after.lease_until), (Some(lab.w.now), before.lease_until));
        }
        let taken = if sealed { vec![item.to_string()] } else { Vec::new() };
        assert_eq!(lab.sweep().1, taken, "sealed {sealed}");
    }
}

/// An ask raised on a lead by a helper in the project's Hive role is the
/// helper's too: moved behind a sealed wall, it takes the ask out of the
/// project's sight. The helper goes before its lead does, and its wall with
/// it, yet the lead's removal leaves the claim that ask names as it was: for
/// a lead in the open and for a hidden check-in, whose kept row still says
/// whose it was. Never moved, the ask was seen, and the claim is idle from
/// then.
#[test]
fn removing_a_lead_never_tells_of_an_ask_its_sealed_helper_raised_on_it() {
    for (hidden, sealed) in [(false, false), (false, true), (true, false), (true, true)] {
        let what = format!("hidden {hidden}, sealed {sealed}");
        let mut lab = lab();
        let (vault, _) = lab.vault();
        let project = lab.project.clone();
        let (item, _) = lab.claimed("Print the flyers", LONGEST);
        let lead = if hidden {
            lab.settle();
            assert!(lab.beat(), "{what}: the premise: a check-in opens");
            let threads = lab.w.store.all::<Thread>().unwrap();
            threads.into_iter().find(|t| t.project.as_ref() == Some(&project) && t.origin.is_hidden_hub() && t.state != ThreadState::Archived).expect("a check-in").id
        } else {
            lab.w.discussion(&project, "Lead")
        };
        let mut create = new_thread(Some(&project), "Side helper");
        create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
        let helper: ThreadId = made(&lab.w.ok(lab.w.member(), Command::ThreadCreate(create)));
        assert_eq!(lab.row(&helper).role, Some(lab.w.project_role(&project, ProjectRole::Hive)), "{what}: the premise: in the Hive role");
        let ask = lab.asks_on(&helper, Some(&lead), Some(&item), true, true);
        let row = lab.w.ask(&ask);
        assert!(row.thread.as_ref() == Some(&lead) && row.raised.by == World::agent(&helper), "{what}: the premise: the helper's, on its lead: {row:?}");
        assert!(lab.waiting(&item).0, "{what}: the premise: seen");
        if sealed {
            lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: helper.clone(), project: Some(vault) }));
            assert!(lab.w.ask(&ask).state == AskState::Open && !lab.waiting(&item).0, "{what}: the premise: open, unseen");
        }
        let before = lab.held_claim(&item);

        lab.w.pass(HOUR);
        lab.removes(&lead, &ask);
        assert!(lab.w.store.find::<Thread>(helper.as_str()).unwrap().is_none(), "{what}: the premise: its helper went too");
        if sealed {
            assert_eq!(lab.held_claim(&item), before, "{what}: an unseen ask moved its clock");
        } else {
            assert_eq!(lab.held_claim(&item).active_at, Some(lab.w.now), "{what}");
        }
    }
}

/// An ask on a lead with a draft that closes an item its helper owes names that
/// helper too: behind a sealed wall, it takes the ask out of the project's
/// sight, and the claim the ask held is left as it was though the helper
/// goes before the lead does. Never moved, the claim is idle from then.
#[test]
fn removing_a_lead_never_tells_of_an_ask_that_closes_what_its_sealed_helper_owes() {
    for sealed in [false, true] {
        let mut lab = lab();
        let (vault, _) = lab.vault();
        let project = lab.project.clone();
        let (item, _) = lab.claimed("Print the flyers", LONGEST);
        let lead = lab.w.discussion(&project, "Lead");
        let mut create = new_thread(Some(&project), "Side helper");
        create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
        let helper: ThreadId = made(&lab.w.ok(lab.w.member(), Command::ThreadCreate(create)));
        let mut owed = item_under(&lab.outcome, "Thank the caterer");
        (owed.outcome, owed.thread) = (None, Some(helper.clone()));
        owed.holder = Some(Holder::Member { member: lab.w.owner.clone() });
        let owed = lab.w.file(lab.w.member(), owed).0;
        assert_eq!(lab.w.item(&owed).thread.as_ref(), Some(&helper), "the premise: the helper owes it");
        let args = json!({
            "title": "To send", "thread": lead, "item": item, "blocking": true, "context": "The kit is announced by letter: a test fixture.",
            "parts": [{ "kind": "draft", "recipient": "Robin", "text": "The kit is ready.", "then": owed }],
        });
        let ask = match lab.w.ok(lab.w.member(), command("ask.raise", args)).output {
            Output::Raised { ask } => ask.id.clone(),
            other => panic!("nothing asked: {other:?}"),
        };
        assert!(lab.waiting(&item).0, "sealed {sealed}: the premise: seen");
        if sealed {
            lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: helper.clone(), project: Some(vault) }));
            assert_eq!(lab.w.item(&owed).project.as_ref(), Some(&project), "the premise: what it owes stays");
            assert!(lab.w.ask(&ask).state == AskState::Open && !lab.waiting(&item).0, "the premise: open, unseen");
        }
        let before = lab.held_claim(&item);

        lab.w.pass(HOUR);
        lab.removes(&lead, &ask);
        assert!(lab.w.store.find::<Thread>(helper.as_str()).unwrap().is_none(), "sealed {sealed}: the premise: its helper went too");
        if sealed {
            assert_eq!(lab.held_claim(&item), before, "an unseen ask moved its clock");
        } else {
            assert_eq!(lab.held_claim(&item).active_at, Some(lab.w.now));
        }
    }
}

/// An ask that holds a gated item without blocking its thread is weighed
/// the same as the thread goes. So is one a helper's draft was merged into,
/// the helper going with its lead: seen while both were there, it restarts
/// the clock; with the helper behind a sealed wall, it does not.
#[test]
fn removing_a_thread_whose_open_ask_held_a_gated_item_restarts_the_claim_only_when_seen() {
    #[derive(Debug, PartialEq)]
    enum Case {
        Own,
        Merged,
        MergedSealed,
    }
    for case in [Case::Own, Case::Merged, Case::MergedSealed] {
        let (mut lab, dir) = lab_on_disk(&format!("gated-removal-{case:?}"));
        let (vault, _) = lab.vault();
        let project = lab.project.clone();
        let lead = lab.w.discussion(&project, "Lead");
        let mut create = new_thread(Some(&project), "Side helper");
        create.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
        let helper: ThreadId = made(&lab.w.ok(lab.w.member(), Command::ThreadCreate(create)));
        let (item, _) = lab.claimed("Post the kit", LONGEST);
        gate(&lab, &dir, &item);
        let ask = if case == Case::Own {
            lab.asks(&lead, Some(&item), false, true)
        } else {
            let mut asks = Vec::new();
            for (thread, about) in [(&lead, Some(&item)), (&helper, None)] {
                let args = json!({
                    "title": "To send", "thread": thread, "item": about, "context": "The kit is announced by letter: a test fixture.",
                    "parts": [{ "kind": "draft", "recipient": "Robin", "text": "The kit is ready." }],
                });
                match lab.w.ok(lab.w.member(), command("ask.raise", args)).output {
                    Output::Raised { ask } => asks.push(ask.id.clone()),
                    other => panic!("nothing asked: {other:?}"),
                }
            }
            assert_eq!(asks[0], asks[1], "the premise: the drafts are one ask");
            assert_eq!(lab.w.ask(&asks[0]).merged[1].thread.as_ref(), Some(&helper), "the premise: the helper's among them");
            asks.remove(0)
        };
        let row = lab.w.ask(&ask);
        assert!(!row.blocking && row.thread.as_ref() == Some(&lead) && row.item.as_ref() == Some(&item), "{case:?}: the premise: {row:?}");
        assert!(lab.waiting(&item).0, "{case:?}: the premise: seen");
        if case == Case::MergedSealed {
            lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: helper.clone(), project: Some(vault) }));
            assert!(lab.w.ask(&ask).state == AskState::Open && !lab.waiting(&item).0, "{case:?}: the premise: open, unseen");
        }
        let before = lab.held_claim(&item);

        lab.w.pass(DAY + HOUR);
        lab.removes(&lead, &ask);
        if case == Case::MergedSealed {
            assert_eq!(lab.held_claim(&item), before, "an unseen ask moved its clock");
        } else {
            assert_eq!(lab.held_claim(&item).active_at, Some(lab.w.now), "{case:?}");
            assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "{case:?}: kept");
        }
        drop(lab);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A removed asking thread's ask restarts no clock an answer would not:
/// not while another ask the project sees holds the item, not a lease run
/// out, not a dead claim, and not for a thread of the owner's assistant's.
#[test]
fn removing_an_asking_thread_keeps_every_guard_of_a_settled_ask() {
    let mut lab = lab();
    lab.w.ok(lab.w.member(), command("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true })));
    let assistant = lab.w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant");
    let project = lab.project.clone();
    let [asker, other] = ["The paper", "The ink"].map(|title| lab.w.discussion(&project, title));
    let mut create = new_thread(Some(&project), "Dinner notes");
    create.parent = Some(ThreadParent { thread: assistant, parent_as: ParentAs::Helper });
    let his: ThreadId = made(&lab.w.ok(lab.w.member(), Command::ThreadCreate(create)));

    let (twice, _) = lab.claimed("Print the flyers", LONGEST);
    let first = lab.asks(&asker, Some(&twice), true, true);
    let last = lab.asks(&other, Some(&twice), true, true);
    assert_ne!(first, last, "the premise: two asks");
    let (over, _) = lab.claimed("Order the ink", 5 * MINUTE);
    lab.asks(&asker, Some(&over), true, true);
    let (dead, worker) = lab.claimed("Book the van", LONGEST);
    lab.asks(&asker, Some(&dead), true, true);
    lab.turn(&worker, HowEnded::Failed);
    let (private, _) = lab.claimed("Fold the maps", LONGEST);
    let of_his = lab.asks(&his, Some(&private), true, true);
    assert!(lab.waiting(&private).0, "the premise: seen while it is the project's work");
    lab.w.ok(lab.w.member(), Command::ThreadMove(ThreadMove { thread: his.clone(), project: None }));
    assert_eq!(lab.w.ask(&of_his).state, AskState::Open, "the premise: still open");
    assert!(!lab.waiting(&private).0, "the premise: the owner's own now");
    let items = [&twice, &over, &dead, &private];
    let before = items.map(|item| lab.held_claim(item));

    // No tick between: the second's lease ran out, its claim still written.
    lab.w.pass(HOUR);
    lab.removes(&asker, &first);
    lab.removes(&his, &of_his);
    assert_eq!(items.map(|item| lab.held_claim(item)), before);

    lab.removes(&other, &last);
    assert_eq!(lab.held_claim(&twice).active_at, Some(lab.w.now), "the last ask that held it went");
}

/// An ask on a gated item with a draft merged into it from a thread since
/// removed: whose that was cannot be told, so neither the digest nor the
/// sweep counts it, and what the one says is due the other takes back.
#[test]
fn a_draft_merged_from_a_removed_thread_keeps_no_claim() {
    let (mut lab, dir) = lab_on_disk("merged");
    let hive = lab.hive.clone();
    let second = lab.w.discussion(&lab.project.clone(), "The invoice");
    let mut items = Vec::new();
    for (title, to, from) in [("Print the flyers", "Robin", &second), ("Book the van", "Kai", &hive)] {
        let (item, _) = lab.claimed(title, LONGEST);
        gate(&lab, &dir, &item);
        let mut asks = Vec::new();
        for (thread, about) in [(&hive, Some(&item)), (from, None)] {
            let args = json!({
                "title": "To send", "thread": thread, "item": about, "context": "The kit is announced by letter: a test fixture.",
                "parts": [{ "kind": "draft", "recipient": to, "text": "The kit is ready." }],
            });
            match lab.w.ok(lab.w.member(), command("ask.raise", args)).output {
                Output::Raised { ask } => asks.push(ask.id.clone()),
                other => panic!("nothing asked: {other:?}"),
            }
        }
        assert_eq!(asks[0], asks[1], "the premise: the drafts are one ask");
        let ask = lab.w.ask(&asks[0]);
        assert!(ask.merged.len() == 2 && ask.item.as_ref() == Some(&item) && ask.for_hive.is_none(), "the premise: merged: {ask:?}");
        items.push((item, asks.remove(0)));
    }
    let [(gone, ask), (there, _)] = &items[..] else { panic!("two") };
    lab.w.pass(DAY + HOUR);
    assert!(!lab.due(gone, None) && !lab.due(there, None), "the premise: held while both threads are there");

    lab.w.ok(lab.w.member(), Command::ThreadRemove(OnThread { thread: second.clone() }.into()));
    assert_eq!(lab.w.ask(ask).state, AskState::Open, "the premise: the ask stays open");
    assert_eq!((lab.due(gone, None), lab.due(there, None)), (true, false));
    assert_eq!(lab.sweep(), (Vec::new(), vec![gone.to_string()]), "the sweep and the digest agree");
    drop(lab);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A claiming thread blocked on an ask of its own about an item across a
/// sealed wall reads due as with no ask, so nothing said tells of it; the
/// sweep still leaves the claim of a thread that can take no turn.
#[test]
fn a_threads_own_ask_across_a_sealed_wall_is_not_hinted_at() {
    let mut lab = lab();
    let (_, vaults) = lab.vault();
    let (item, worker) = lab.claimed("Print the flyers", LONGEST);
    let secret = lab.file("Nightjar brief");
    let ask = lab.asks(&worker, Some(&secret), true, true);
    lab.w.pass(DAY + HOUR);
    assert!(!lab.due(&item, None), "the premise: not due while it is seen");

    lab.w.ok(lab.w.member(), command("item.move", json!({ "item": secret, "outcome": vaults })));
    assert_eq!(lab.w.ask(&ask).state, AskState::Open, "the premise: still open");
    assert!(lab.due(&item, None), "hinted at by what is not said");
    assert!(!lab.digest().1.contains(ask.as_str()), "named");
    assert_eq!(lab.sweep(), (Vec::new(), Vec::new()), "blocked: left alone");
}

/// Every check-in opened while the member's answer holds an item's claim
/// counts it stalled through none, so its count never takes it back the
/// moment the answer comes.
#[test]
fn a_claim_the_members_answer_holds_is_counted_stalled_through_no_check_in() {
    let mut lab = lab();
    let hive = lab.hive.clone();
    let (idle, _) = lab.claimed("Print the flyers", LONGEST);
    let (held, _) = lab.claimed("Book the van", LONGEST);
    lab.asks(&hive, Some(&held), true, true);
    lab.settle();
    lab.w.pass(4 * HOUR + MINUTE);
    assert!(lab.beat(), "the premise: a check-in opens");
    let count = |item: &ItemId| lab.w.item(item).claim.map(|c| c.idle_check_ins);
    assert_eq!((count(&idle), count(&held)), (Some(1), Some(0)));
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
    let (mut lab, dir) = lab_on_disk("asks");
    let hive = lab.hive.clone();
    // Its thread's own, not blocking.
    let (own, worker) = lab.claimed("Print the flyers", LONG);
    lab.asks(&worker, None, false, true);
    // Hive's about the item: blocking, then not.
    let (held, _) = lab.claimed("Book the van", LONG);
    lab.asks(&hive, Some(&held), true, true);
    let (free, _) = lab.claimed("Order the ink", LONG);
    lab.asks(&hive, Some(&free), false, true);
    // Any about a gated item.
    let (gated, _) = lab.claimed("Post the kit", LONG);
    gate(&lab, &dir, &gated);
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
