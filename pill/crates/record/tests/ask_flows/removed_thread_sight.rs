//! An ask names more threads than the one it is on: who raised it, whose
//! draft was merged into it, who owes an item it is about or that a draft of
//! it closes. One of those behind a sealed wall, or held from work, keeps
//! the ask from everyone the wall keeps it from, and goes on doing so once
//! that thread is removed: a removed thread is judged by its row as it was
//! kept, never passed over.
//!
//! - Removed with the lead the ask is on, its helper goes first. What waits
//!   on the ask's answer across the wall is left as it was, and told nothing
//!   of the ask withdrawn, neither its title nor its id.
//! - Removed alone, the ask outlives it: later changes still find it out of
//!   sight, whoever names it and however it settles.
//! - Raised to a Hive thread that goes, the ask is never handed to another
//!   that would not see it.
//!
//! What was never behind a wall is told as ever, and an item whose owner went
//! is its project's from then on: an ask raised about it after is seen.
//! Neither moving that item nor splitting a merged ask lifts the wall.
//!
//! The hub's reads go by the same rule for what they do not weigh by their
//! own sight (`SqliteStore::asks_kept_from`), so each check here is made of
//! it too.
//!
//! `itm_01MB24TC9JDTMZS537TC4V04FE`, `itm_01MB24TCXNEVJJQKH38891APRW`
//! (`waves/active #91395`).
//!
//! Run with `cargo nextest run -p pill-record --test ask_flows removed_thread_sight::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{SqliteStore, TOLD};

const TITLE: &str = "Ship the signed build?";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

// ----------------------------------------------------------------- setup

/// How the ask names the thread that is removed. The ask is on another.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Named {
    /// It raised the ask, on the other's thread.
    Raised,
    /// A draft of its own was merged into the ask.
    Merged,
    /// It owes the item the ask is about.
    OwesItem,
    /// It owes an item a draft of the ask closes once sent.
    OwesWhatADraftCloses,
}

/// Where that thread is by the time it is removed.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Behind {
    /// In its project still.
    Nothing,
    /// Moved into a sealed compartment's project.
    ASealedWall,
}

fn approve() -> NewPart {
    let mut part = PartKind::Approve.example();
    part["id"] = "p1".into();
    serde_json::from_value(part).unwrap()
}

fn question(id: &str) -> NewPart {
    let mut part = PartKind::Text.example();
    part["id"] = id.into();
    part["required"] = true.into();
    serde_json::from_value(part).unwrap()
}

fn draft(text: &str, then: Option<&ItemId>) -> NewPart {
    NewPart {
        id: None,
        spec: PartSpec::Draft { recipient: "Robin".into(), text: text.into(), quoted: String::new(), then: then.cloned(), messages: Vec::new() },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    }
}

fn raising(thread: &ThreadId, item: Option<&ItemId>, blocking: bool, parts: Vec<NewPart>) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.cloned(),
        thread: Some(thread.clone()),
        to: None,
        title: TITLE.into(),
        attachments: Vec::new(),
        blocking,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief: Brief { context: "The release goes out once it is approved: a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("raising gave {other:?}"),
    }
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn started_by(w: &mut World, project: Option<&ProjectId>, parent: &ThreadId, parent_as: ParentAs, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// An item in `project` that `owner` owes, for the member to do.
fn owed_by(w: &mut World, outcome: &OutcomeId, project: &ProjectId, owner: &ThreadId) -> ItemId {
    let mut file = item_under(outcome, "Thank the caterer");
    (file.outcome, file.thread) = (None, Some(owner.clone()));
    file.holder = Some(Holder::Member { member: w.owner.clone() });
    let item = w.file(w.member(), file).0;
    let row = w.item(&item);
    assert_eq!((row.project.as_ref(), row.thread.as_ref()), (Some(project), Some(owner)), "the premise: it owes it");
    item
}

fn move_to(w: &mut World, thread: &ThreadId, project: Option<&ProjectId>) {
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: project.cloned() }));
    assert_eq!(thread_row(w, thread).project.as_ref(), project, "the premise: moved");
}

fn sealed_project(w: &mut World) -> ProjectId {
    let vault = w.project("Client A");
    let compartment: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Client A's".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(compartment) }));
    vault
}

fn remove(w: &mut World, thread: &ThreadId) -> Vec<Event> {
    let done = w.ok(w.member(), Command::ThreadRemove(OnThread { thread: thread.clone() }.into()));
    assert!(w.store.find::<Thread>(thread.as_str()).unwrap().is_none(), "the premise: gone");
    done.events
}

fn wake_on(event: &str, thread: &ThreadId) -> Command {
    Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: None, event: Some(event.into()) })
}

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The iMessage line, with the owner's own conversation on it opened: his
/// assistant thread, outside every project.
fn imessage(w: &mut World) -> ThreadId {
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
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), "hi", 1))).unwrap();
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

fn split(ask: &AskId, part: Option<&str>) -> Command {
    Command::AskSplit(AskSplit { ask: ask.clone(), part: part.map(str::to_owned) })
}

/// Whether `watcher` may name `ask`: refused, it reads word for word as one
/// never there.
fn may_name(w: &mut World, watcher: &ThreadId, ask: &AskId, seen: bool, what: &str) {
    let by = World::agent(watcher);
    let set = wake_on(&format!("ask.answered:{ask}"), watcher);
    if seen {
        w.ok(by, set);
        return;
    }
    let ghost = "ask_01JD00000000000000000000ZZ";
    let said = format!("{:?}", w.refused(by.clone(), set)).replace(ask.as_str(), ghost);
    let none = format!("{:?}", w.refused(by, wake_on(&format!("ask.answered:{ghost}"), watcher)));
    assert_eq!(said, none, "{what}: told apart from no ask");
}

/// Whether the record keeps `ask` from `watcher` for the hub's reads.
fn kept_from(w: &World, watcher: &ThreadId, ask: &AskId) -> bool {
    w.store.asks_kept_from(&thread_row(w, watcher), [&w.ask(ask)]).unwrap().contains(ask)
}

/// An ask on `lead` that names `other`, and what in their open project waits
/// on its answer: a thread's wake, an item's wait and a parked item. All set
/// while everyone there saw it.
struct Scene {
    w: World,
    named: Named,
    project: ProjectId,
    lead: ThreadId,
    other: ThreadId,
    watcher: ThreadId,
    ask: AskId,
    event: String,
    wake: WakeId,
    waiting: ItemId,
    parked: ItemId,
}

/// `other` is `lead`'s helper, or the owner's assistant's when `held`.
fn scene(named: Named, held: bool) -> Scene {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let lead = w.discussion(&project, "Lead");
    let watcher = w.discussion(&project, "Watcher");
    let parent = if held { imessage(&mut w) } else { lead.clone() };
    let other = started_by(&mut w, Some(&project), &parent, ParentAs::Helper, "Side helper");
    let ask = match named {
        Named::Raised => raised(&w.ok(World::agent(&other), raising(&lead, None, false, vec![approve()]))),
        Named::Merged => {
            let first = raised(&w.ok(w.member(), raising(&lead, None, false, vec![draft("See you at six.", None)])));
            w.pass(MINUTE);
            let both = raised(&w.ok(w.member(), raising(&other, None, false, vec![draft("Bring the keys.", None)])));
            assert_eq!(first.id, both.id, "the premise: one ask");
            assert!(both.merged.iter().any(|m| m.thread.as_ref() == Some(&other)), "the premise: merged: {both:?}");
            both
        }
        Named::OwesItem => {
            let item = owed_by(&mut w, &outcome, &project, &other);
            raised(&w.ok(w.member(), raising(&lead, Some(&item), false, vec![approve()])))
        }
        Named::OwesWhatADraftCloses => {
            let item = owed_by(&mut w, &outcome, &project, &other);
            raised(&w.ok(w.member(), raising(&lead, None, false, vec![draft("Thank you.", Some(&item))])))
        }
    };
    assert_eq!((ask.thread.as_ref(), ask.project.as_ref(), ask.for_hive.as_ref()), (Some(&lead), Some(&project), None), "{named:?}: the premise: on the lead, the member's");
    let ask = ask.id;
    let event = format!("ask.answered:{ask}");
    let wake = made(&w.ok(w.member(), wake_on(&event, &watcher)));
    let waiting = w.file(w.member(), item_under(&outcome, "Ship the kit")).0;
    w.ok(
        w.member(),
        Command::WaitAdd(WaitAdd { retention_sources: Default::default(), waiter: Waiter::Item { item: waiting.clone() }, on: WaitOn::Event { pattern: event.clone() }, why: "Ships once it is approved.".into(), stuck_after: None }),
    );
    let parked = w.file(w.member(), item_under(&outcome, "Print the flyers")).0;
    w.ok(w.member(), Command::ItemPark(ItemPark { item: parked.clone(), until: None, event: Some(event.clone()), epoch: None }));
    assert_eq!(w.item(&parked).state, ItemState::Later, "the premise: parked");
    Scene { w, named, project, lead, other, watcher, ask, event, wake, waiting, parked }
}

impl Scene {
    /// The wall `other` is moved behind, if any.
    fn put(&mut self, behind: Behind) {
        if behind == Behind::ASealedWall {
            let vault = sealed_project(&mut self.w);
            move_to(&mut self.w, &self.other, Some(&vault));
        }
    }

    /// Everything the hub told the watcher that no turn has taken yet.
    fn told(&self) -> String {
        thread_row(&self.w, &self.watcher).queued.iter().filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub)).map(|m| m.text.clone()).collect::<Vec<_>>().join("\n")
    }

    /// What waited on the ask, withdrawn by then: let go and told when it
    /// `saw` the ask, else left just as it was, with not a word of it.
    fn assert_waiters(&self, events: &[Event], saw: bool, what: &str) {
        assert_eq!(self.w.ask(&self.ask).state, AskState::Withdrawn, "{what}: the premise: withdrawn");
        let wake = self.w.store.find::<Wake>(self.wake.as_str()).unwrap().unwrap();
        let wait = self.w.item(&self.waiting).waits_on.into_iter().find(|wait| matches!(&wait.on, WaitOn::Event { pattern } if *pattern == self.event)).expect("the wait");
        let how = wait.resolved.as_ref().map(|r| r.how.as_str());
        let parked = self.w.item(&self.parked).state;
        let told = self.told();
        let woken = events_of(events, EventKind::ItemWoken).iter().any(|e| e.row.id == self.parked.as_str());
        if saw {
            assert_eq!((wake.state, how, parked, woken), (WakeState::Cancelled, Some("withdrawn"), ItemState::Open, true), "{what}: let go");
            assert!(told.contains(self.ask.as_str()) && told.contains(TITLE), "{what}: told of it: {told}");
        } else {
            assert_eq!((wake.state, how, parked, woken), (WakeState::Pending, None, ItemState::Later, false), "{what}: let go across the wall");
            assert!(!told.contains(self.ask.as_str()) && !told.contains(TITLE), "{what}: told across the wall: {told}");
        }
    }

    fn withdraw(&mut self) -> Vec<Event> {
        let ask = self.ask.clone();
        self.w
            .ok(
                self.w.member(),
                Command::AskWithdraw(AskWithdraw { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Default::default(), ask, note: String::new() }),
            )
            .events
    }

    /// Whether the watcher may name the ask ([`may_name`]), and whether the
    /// record keeps it from the hub's reads for him. Those weigh a merged
    /// draft's thread, and an owner still there, by their own sight.
    fn assert_named(&mut self, seen: bool, what: &str) {
        may_name(&mut self.w, &self.watcher, &self.ask, seen, what);
        let gone = self.w.store.find::<Thread>(self.other.as_str()).unwrap().is_none();
        let records = match self.named {
            Named::Raised => true,
            Named::Merged => false,
            Named::OwesItem | Named::OwesWhatADraftCloses => gone,
        };
        assert_eq!(kept_from(&self.w, &self.watcher, &self.ask), !seen && records, "{what}: as the hub reads it");
    }

    /// The item `other` owes, that the ask names.
    fn item(&self) -> ItemId {
        let ask = self.w.ask(&self.ask);
        let closes = ask.parts.iter().find_map(|p| match &p.spec {
            PartSpec::Draft { then, .. } => then.clone(),
            _ => None,
        });
        ask.item.or(closes).expect("the premise: it names an item")
    }
}

/// One test a way the ask names the thread, so each is told on its own.
macro_rules! each_way {
    ($check:ident: $($test:ident = $named:ident),+ $(,)?) => {
        $(
            #[test]
            fn $test() {
                $check(Named::$named);
            }
        )+
    };
}

// ------------------------------------------------ removed with its lead

/// A lead removed takes its helper with it, the helper first, and the lead's
/// ask is withdrawn after. Whoever waits on that ask in the project is let go
/// and told only when the project saw the ask while both were there.
fn removed_with_its_lead(named: Named) {
    for behind in [Behind::Nothing, Behind::ASealedWall] {
        let what = format!("{named:?}, behind {behind:?}");
        let mut s = scene(named, false);
        s.put(behind);
        let lead = s.lead.clone();
        let events = remove(&mut s.w, &lead);
        assert!(s.w.store.find::<Thread>(s.other.as_str()).unwrap().is_none(), "{what}: the premise: its helper went too");
        s.assert_waiters(&events, behind == Behind::Nothing, &what);
        // Nor does the hub's sweep make up for it.
        if behind == Behind::ASealedWall {
            let later = s.w.tick();
            s.assert_waiters(&later, false, &format!("{what}, a tick later"));
        }
    }
}

each_way! { removed_with_its_lead:
    a_lead_removed_tells_no_waiter_of_an_ask_its_sealed_helper_raised = Raised,
    a_lead_removed_tells_no_waiter_of_an_ask_its_sealed_helpers_draft_joined = Merged,
    a_lead_removed_tells_no_waiter_of_an_ask_about_its_sealed_helpers_item = OwesItem,
    a_lead_removed_tells_no_waiter_of_a_draft_that_closes_its_sealed_helpers_item = OwesWhatADraftCloses,
}

// ----------------------------------------------------- removed on its own

/// The thread removed alone, the ask it is named by stays open on the lead.
/// It is out of the project's sight from then on as it was before: nobody
/// there may name it, and withdrawn it tells nobody there. Never behind a
/// wall, it is seen as ever.
fn outlived_by_the_ask(named: Named) {
    for behind in [Behind::Nothing, Behind::ASealedWall] {
        let what = format!("{named:?}, behind {behind:?}");
        let seen = behind == Behind::Nothing;
        let mut s = scene(named, false);
        s.put(behind);
        s.assert_named(seen, &format!("{what}, before"));
        let other = s.other.clone();
        remove(&mut s.w, &other);
        assert_eq!(s.w.ask(&s.ask).state, AskState::Open, "{what}: the premise: it outlives the thread");
        s.assert_named(seen, &format!("{what}, after"));
        let events = s.withdraw();
        s.assert_waiters(&events, seen, &what);
    }
}

each_way! { outlived_by_the_ask:
    an_ask_that_outlives_its_sealed_raiser_stays_out_of_sight = Raised,
    an_ask_that_outlives_a_sealed_thread_whose_draft_joined_it_stays_out_of_sight = Merged,
    an_ask_that_outlives_its_items_sealed_owner_stays_out_of_sight = OwesItem,
    a_draft_that_outlives_the_sealed_owner_of_what_it_closes_stays_out_of_sight = OwesWhatADraftCloses,
}

/// So does one naming a conversation of the owner's assistant held from work
/// (its helper, moved out to Home), by a merged draft or an item it owes.
fn outlived_while_held(named: Named) {
    let what = format!("{named:?}, held");
    let mut s = scene(named, true);
    let other = s.other.clone();
    move_to(&mut s.w, &other, None);
    s.assert_named(false, &format!("{what}, before"));
    remove(&mut s.w, &other);
    assert_eq!(s.w.ask(&s.ask).state, AskState::Open, "{what}: the premise: it outlives the thread");
    s.assert_named(false, &format!("{what}, after"));
    let events = s.withdraw();
    s.assert_waiters(&events, false, &what);
}

each_way! { outlived_while_held:
    an_ask_that_outlives_a_held_conversation_whose_draft_joined_it_stays_out_of_sight = Merged,
    an_ask_that_outlives_its_items_held_owner_stays_out_of_sight = OwesItem,
    a_draft_that_outlives_the_held_owner_of_what_it_closes_stays_out_of_sight = OwesWhatADraftCloses,
}

/// The item, its project's once its owner is gone, may be moved by that
/// project's own thread, within it or by the member to another: the ask
/// raised while the owner was there stays out of sight all the same. An owner
/// that was never behind a wall, nor held, is let go of.
fn outlived_and_its_item_moved(named: Named) {
    for (behind, held) in [(Behind::Nothing, false), (Behind::ASealedWall, false), (Behind::Nothing, true)] {
        let what = format!("{named:?}, behind {behind:?}, held {held}");
        let seen = behind == Behind::Nothing && !held;
        let mut s = scene(named, held);
        s.put(behind);
        let (item, other, project) = (s.item(), s.other.clone(), s.project.clone());
        if held {
            move_to(&mut s.w, &other, None);
        }
        remove(&mut s.w, &other);
        s.assert_named(seen, &format!("{what}, before"));

        let moving = |project: &ProjectId| Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(project.clone()), rank: None });
        let watcher = World::agent(&s.watcher);
        s.w.ok(watcher, moving(&project));
        s.assert_named(seen, &format!("{what}, moved within its project"));
        let elsewhere = s.w.project("Summer launch");
        s.w.ok(s.w.member(), moving(&elsewhere));
        let row = s.w.item(&item);
        assert_eq!((row.project.as_ref(), row.thread.as_ref()), (Some(&elsewhere), (!seen).then_some(&other)), "{what}: moved, its owner kept only where it keeps the ask");
        s.assert_named(seen, &format!("{what}, moved to another"));
        let events = s.withdraw();
        s.assert_waiters(&events, seen, &what);
    }
}

each_way! { outlived_and_its_item_moved:
    an_ask_stays_out_of_sight_though_its_removed_owners_item_moves = OwesItem,
    a_draft_stays_out_of_sight_though_the_removed_owners_item_it_closes_moves = OwesWhatADraftCloses,
}

/// The removed owner's wall holds wherever its item goes: behind that very
/// wall, on within it, and back out.
#[test]
fn an_ask_stays_out_of_sight_though_its_removed_owners_item_goes_behind_the_wall_and_back() {
    for named in [Named::OwesItem, Named::OwesWhatADraftCloses] {
        let mut s = scene(named, false);
        s.put(Behind::ASealedWall);
        let (item, other, project) = (s.item(), s.other.clone(), s.project.clone());
        let vault = thread_row(&s.w, &other).project.expect("the premise: in the sealed project");
        remove(&mut s.w, &other);
        for to in [&vault, &vault, &project, &project] {
            s.w.ok(s.w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(to.clone()), rank: None }));
            assert_eq!(s.w.item(&item).thread.as_ref(), Some(&other), "{named:?}: kept");
            s.assert_named(false, &format!("{named:?}, its item in {to}"));
        }
    }
}

/// The scene's `other` has a side on each, so not even the sealed project's
/// work sees it. One wholly behind the wall is seen by that work, and is kept
/// all the same as its item moves within: the item may come back out.
#[test]
fn a_wholly_sealed_removed_owner_is_kept_as_its_item_moves_within_the_wall() {
    for named in [Named::OwesItem, Named::OwesWhatADraftCloses] {
        let mut w = World::new();
        let project = w.project("Spring launch");
        let outcome = w.outcome(&project, "The press kit");
        let [lead, other, watcher] = ["Lead", "The caterer", "Watcher"].map(|title| w.discussion(&project, title));
        let item = owed_by(&mut w, &outcome, &project, &other);
        let raise = match named {
            Named::OwesItem => raising(&lead, Some(&item), false, vec![approve()]),
            _ => raising(&lead, None, false, vec![draft("Thank you.", Some(&item))]),
        };
        let ask = raised(&w.ok(w.member(), raise)).id;
        let vault = sealed_project(&mut w);
        move_to(&mut w, &other, Some(&vault));
        assert!(thread_row(&w, &other).parent.is_none(), "{named:?}: the premise: no side but its project's");
        remove(&mut w, &other);
        for to in [&vault, &vault, &project, &project] {
            w.ok(w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(to.clone()), rank: None }));
            assert_eq!(w.item(&item).thread.as_ref(), Some(&other), "{named:?}: kept, to {to}");
            let what = format!("{named:?}, its item in {to}");
            may_name(&mut w, &watcher, &ask, false, &what);
            assert!(kept_from(&w, &watcher, &ask), "{what}: as the hub reads it");
        }
    }
}

/// A removed owner nothing hid keeps no ask from open work, but does from a
/// sealed project's: its item goes there, and out of there, still naming it.
#[test]
fn an_open_removed_owner_is_kept_as_its_item_crosses_a_wall() {
    let mut s = scene(Named::OwesItem, false);
    let (item, other, project) = (s.item(), s.other.clone(), s.project.clone());
    remove(&mut s.w, &other);
    let vault = sealed_project(&mut s.w);
    for (to, kept) in [(&vault, true), (&project, true), (&project, false)] {
        s.w.ok(s.w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(to.clone()), rank: None }));
        assert_eq!(s.w.item(&item).thread.as_ref(), kept.then_some(&other), "to {to}");
    }
    s.assert_named(true, "back among open work");
}

/// A move still lets go of an owner that is there.
#[test]
fn a_moved_item_lets_go_of_an_owner_still_there() {
    let mut s = scene(Named::OwesItem, false);
    let (item, project) = (s.item(), s.project.clone());
    s.w.ok(s.w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(project), rank: None }));
    assert_eq!(s.w.item(&item).thread, None);
}

/// A draft merged into an ask that closes an item whose owner was removed
/// since stays in it, as one whose own thread was: split out, it would be an
/// ask raised after the owner went, seen by whom the owner's wall keeps this
/// one from. Any other draft comes out, and is seen. Split out while the
/// owner stood behind the wall, it is kept back then and once the owner goes.
#[test]
fn a_draft_split_out_never_loses_the_wall_of_its_items_removed_owner() {
    for (removed_first, behind) in [(true, Behind::Nothing), (true, Behind::ASealedWall), (false, Behind::ASealedWall)] {
        let what = format!("behind {behind:?}, removed first {removed_first}");
        let mut w = World::new();
        let project = w.project("Spring launch");
        let outcome = w.outcome(&project, "The press kit");
        let [lead, closer, plain, watcher, other] = ["Lead", "Closer", "Plain", "Watcher", "The caterer"].map(|title| w.discussion(&project, title));
        let item = owed_by(&mut w, &outcome, &project, &other);
        let mut ask = None;
        for (thread, part) in [(&lead, draft("See you at six.", None)), (&closer, draft("Thank you.", Some(&item))), (&plain, draft("Bring the keys.", None))] {
            let into = raised(&w.ok(w.member(), raising(thread, None, false, vec![part]))).id;
            assert_eq!(ask.get_or_insert_with(|| into.clone()), &into, "{what}: the premise: one ask");
            w.pass(MINUTE);
        }
        let ask = ask.unwrap();
        let [closes, clean] = [&closer, &plain].map(|of| w.ask(&ask).merged.iter().find(|m| m.thread.as_ref() == Some(of)).expect("merged").part.clone());
        if behind == Behind::ASealedWall {
            let vault = sealed_project(&mut w);
            move_to(&mut w, &other, Some(&vault));
        }
        let seen = behind == Behind::Nothing;
        if removed_first {
            remove(&mut w, &other);
            may_name(&mut w, &watcher, &ask, seen, &format!("{what}, before"));
            let refused = w.refused(w.member(), split(&ask, Some(&closes)));
            assert!(matches!(&refused, Rejected::Conflict { .. }) && refused.to_string().contains("is gone"), "{what}: {refused:?}");
        }
        let done = w.ok(w.member(), split(&ask, None));
        let Output::Split { asks } = &done.output else { panic!("{:?}", done.output) };
        let own = |w: &World, thread: &ThreadId| asks.iter().find(|id| w.ask(id).thread.as_ref() == Some(thread)).cloned();
        let out = own(&w, &plain).expect("the clean draft comes out");
        may_name(&mut w, &watcher, &out, true, &format!("{what}, the clean draft"));
        if removed_first {
            assert_eq!(asks.len(), 1, "{what}: it alone");
            let left = w.ask(&ask);
            assert!(left.merged.iter().any(|m| m.part == closes) && left.merged.iter().all(|m| m.part != clean), "{what}: {left:?}");
            may_name(&mut w, &watcher, &ask, seen, &format!("{what}, what stays"));
            assert_eq!(kept_from(&w, &watcher, &ask), !seen, "{what}: as the hub reads it");
            // Nothing else can come out.
            assert!(matches!(w.refused(w.member(), split(&ask, None)), Rejected::Conflict { .. }), "{what}");
        } else {
            let walled = own(&w, &closer).expect("its owner there, it comes out");
            may_name(&mut w, &watcher, &walled, false, &format!("{what}, split out"));
            remove(&mut w, &other);
            may_name(&mut w, &watcher, &walled, false, &format!("{what}, split out, its owner gone"));
            assert!(kept_from(&w, &watcher, &walled), "{what}: as the hub reads it");
        }
    }
}

/// An ask in no project, its thread moved out of the one it was raised in, is
/// kept by its removed raiser's wall as by a live one's.
#[test]
fn an_ask_in_no_project_that_outlives_its_sealed_raiser_stays_out_of_sight() {
    for behind in [Behind::Nothing, Behind::ASealedWall] {
        let seen = behind == Behind::Nothing;
        let mut w = World::new();
        let project = w.project("Spring launch");
        let [lead, other] = ["Lead", "The caterer"].map(|title| w.discussion(&project, title));
        let watcher = w.thread(None, "Watcher");
        let ask = raised(&w.ok(World::agent(&other), raising(&lead, None, false, vec![approve()])));
        move_to(&mut w, &lead, None);
        let row = w.ask(&ask.id);
        assert_eq!((row.thread.as_ref(), row.project.as_ref(), row.for_hive.as_ref()), (Some(&lead), None, None), "the premise: in no project, the member's");
        if !seen {
            let vault = sealed_project(&mut w);
            move_to(&mut w, &other, Some(&vault));
        }
        may_name(&mut w, &watcher, &ask.id, seen, &format!("{behind:?}, before"));
        remove(&mut w, &other);
        assert_eq!(w.ask(&ask.id).state, AskState::Open, "{behind:?}: the premise: it outlives the thread");
        may_name(&mut w, &watcher, &ask.id, seen, &format!("{behind:?}, after"));
        assert_eq!(kept_from(&w, &watcher, &ask.id), !seen, "{behind:?}: as the hub reads it");
    }
}

/// The scene's `other` is the lead's helper, so behind the wall it has a side
/// on each. One wholly behind it, with no parent, keeps the ask it raised, or
/// whose draft joined it, from the project alike once removed.
#[test]
fn an_ask_that_outlives_a_wholly_sealed_thread_stays_out_of_sight() {
    for named in [Named::Raised, Named::Merged] {
        for behind in [Behind::Nothing, Behind::ASealedWall] {
            let what = format!("{named:?}, behind {behind:?}");
            let seen = behind == Behind::Nothing;
            let mut w = World::new();
            let project = w.project("Spring launch");
            // A Hive thread raises for another of its project.
            let [lead, other, watcher] = ["Lead", "The caterer", "Watcher"].map(|title| w.discussion(&project, title));
            let ask = match named {
                Named::Raised => raised(&w.ok(World::agent(&other), raising(&lead, None, false, vec![approve()]))),
                _ => {
                    let first = raised(&w.ok(w.member(), raising(&lead, None, false, vec![draft("See you at six.", None)])));
                    w.pass(MINUTE);
                    let both = raised(&w.ok(w.member(), raising(&other, None, false, vec![draft("Bring the keys.", None)])));
                    assert_eq!(first.id, both.id, "{what}: the premise: one ask");
                    both
                }
            };
            assert_eq!((ask.thread.as_ref(), ask.project.as_ref(), ask.for_hive.as_ref()), (Some(&lead), Some(&project), None), "{what}: the premise: on the lead, the member's");
            if !seen {
                let vault = sealed_project(&mut w);
                move_to(&mut w, &other, Some(&vault));
            }
            assert!(thread_row(&w, &other).parent.is_none(), "{what}: the premise: no side but its project's");
            may_name(&mut w, &watcher, &ask.id, seen, &format!("{what}, before"));
            remove(&mut w, &other);
            assert_eq!(w.ask(&ask.id).state, AskState::Open, "{what}: the premise: it outlives the thread");
            may_name(&mut w, &watcher, &ask.id, seen, &format!("{what}, after"));
        }
    }
}

/// A `secret` part kept for the whole workspace is refused on an ask that a
/// sealed thread raised, or that is about an item one owes: while it is
/// there, and once it was removed since the ask was raised.
#[test]
fn a_workspaces_secret_is_never_asked_for_behind_a_named_threads_wall() {
    let secret = || -> NewPart {
        serde_json::from_value(serde_json::json!({ "id": "token", "kind": "secret", "name": "github-token", "what": "A GitHub token", "env": "GITHUB_TOKEN", "scope": "workspace" })).unwrap()
    };
    let adding = |ask: &AskId| -> Command {
        serde_json::from_value(serde_json::json!({ "name": "ask.update", "args": { "ask": ask, "reason": "The release needs it.", "add_parts": [secret()] } })).unwrap()
    };
    for named in [Named::Raised, Named::OwesItem] {
        for gone in [false, true] {
            for behind in [Behind::Nothing, Behind::ASealedWall] {
                let what = format!("{named:?}, behind {behind:?}, gone {gone}");
                let mut s = scene(named, false);
                s.put(behind);
                let (ask, other, lead) = (s.ask.clone(), s.other.clone(), s.lead.clone());
                if gone {
                    remove(&mut s.w, &other);
                }
                if behind == Behind::Nothing {
                    s.w.ok(s.w.member(), adding(&ask));
                } else {
                    let refused = s.w.refused(s.w.member(), adding(&ask));
                    assert!(matches!(&refused, Rejected::NotAllowed { .. }) && refused.to_string().contains("sealed compartment"), "{what}: {refused:?}");
                }
                // One raised about the item once its owner is gone is the
                // project's alone.
                if named == Named::OwesItem && gone {
                    let item = s.item();
                    s.w.ok(s.w.member(), raising(&lead, Some(&item), false, vec![secret()]));
                }
            }
        }
    }
}

/// An item whose sealed owner is removed is its project's from then on, as it
/// always was. An ask raised about it only then is the project's too; the one
/// raised while the owner stood behind the wall stays out of sight.
#[test]
fn an_item_left_to_its_project_is_asked_about_there_as_any_other() {
    let mut s = scene(Named::OwesItem, false);
    let item = s.w.ask(&s.ask).item.expect("about an item");
    s.put(Behind::ASealedWall);
    let other = s.other.clone();
    remove(&mut s.w, &other);
    assert_eq!(s.w.item(&item).project.as_ref(), Some(&s.project), "the premise: the project's");

    let hive = s.w.discussion(&s.project.clone(), "Planning");
    let fresh = raised(&s.w.ok(World::agent(&hive), raising(&hive, Some(&item), false, vec![approve()])));
    let watcher = s.watcher.clone();
    let wake: WakeId = made(&s.w.ok(World::agent(&watcher), wake_on(&format!("ask.answered:{}", fresh.id), &watcher)));
    s.w.ok(
        World::agent(&hive),
        Command::AskWithdraw(AskWithdraw { note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), retention_sources: Default::default(), ask: fresh.id.clone(), note: String::new() }),
    );
    assert_eq!(s.w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state, WakeState::Cancelled, "its waiter let go");
    assert!(s.told().contains(fresh.id.as_str()), "and told: {}", s.told());
    s.assert_named(false, "the earlier ask");
}

/// A blocking ask that outlives its sealed raiser neither holds the project's
/// item back nor, declined, takes it from the hub.
#[test]
fn a_blocking_ask_that_outlives_its_sealed_raiser_changes_nothing_of_the_item() {
    for behind in [Behind::Nothing, Behind::ASealedWall] {
        let seen = behind == Behind::Nothing;
        let mut w = World::new();
        let project = w.project("Spring launch");
        let outcome = w.outcome(&project, "The press kit");
        let lead = w.discussion(&project, "Lead");
        let other = started_by(&mut w, Some(&project), &lead, ParentAs::Helper, "Side helper");
        // Held by nobody the hub could start it for.
        let mut file = item_under(&outcome, "Ship the build");
        file.auto_dispatch = Some(true);
        let item = w.file(w.member(), file).0;
        assert!(w.item(&item).auto_dispatch && w.item(&item).claim.is_none(), "the premise: the hub's to start");
        let ask = raised(&w.ok(World::agent(&other), raising(&lead, Some(&item), true, vec![approve()]))).id;
        if !seen {
            let vault = sealed_project(&mut w);
            move_to(&mut w, &other, Some(&vault));
        }
        remove(&mut w, &other);
        assert_eq!(w.ask(&ask).state, AskState::Open, "{behind:?}: the premise: it outlives the thread");

        let done = w.ok(
            w.member(),
            Command::AskAnswer(AskAnswer {
                retention_sources: Default::default(),
                note_files: Vec::new(),
                note_stored: Vec::new(),
                note_refs: Vec::new(),
                kept_files: Vec::new(),
                ask: ask.clone(),
                part: "p1".into(),
                value: AnswerValue::No,
                through: "the app".into(),
                note: String::new(),
                expect_rev: None,
            }),
        );
        let off = events_of(&done.events, EventKind::ItemAutoDispatchOff).len();
        assert_eq!((off, w.item(&item).auto_dispatch), if seen { (1, false) } else { (0, true) }, "{behind:?}");
    }
}

// ------------------------------------------------- raised to a Hive that goes

/// An ask left with a Hive thread though its project's work does not see it
/// (an earlier hub's record: written back here, as this one hands it to the
/// member as the wall comes up) goes to the member when that Hive thread is
/// removed, never to another, though the thread that kept it from them went
/// before.
#[test]
fn an_ask_kept_from_a_projects_hive_is_never_handed_on_there() {
    for behind in [Behind::Nothing, Behind::ASealedWall] {
        let dir = std::env::temp_dir().join(format!("pill-removed-hand-on-{behind:?}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut w = World::with(SqliteStore::open(dir.join("record.db")).unwrap());
        let project = w.project("Spring launch");
        let outcome = w.outcome(&project, "The press kit");
        let worker = w.thread(Some(&project), "Write the kit");
        let other = w.discussion(&project, "The caterer");
        let item = owed_by(&mut w, &outcome, &project, &other);
        let ask = raised(&w.ok(World::agent(&worker), raising(&worker, Some(&item), false, vec![question("p1")])));
        let hive = ask.for_hive.clone().expect("the premise: raised to Hive");
        if behind == Behind::ASealedWall {
            let vault = sealed_project(&mut w);
            move_to(&mut w, &other, Some(&vault));
            assert_eq!(w.ask(&ask.id).for_hive, None, "the premise: the member's from then");
            let raw = rusqlite::Connection::open(dir.join("record.db")).unwrap();
            assert_eq!(raw.execute("UPDATE r_ask SET body = json_set(body, '$.for_hive', ?) WHERE id = ?", [hive.as_str(), ask.id.as_str()]).unwrap(), 1);
        }
        remove(&mut w, &other);
        assert_eq!(w.ask(&ask.id).for_hive.as_ref(), Some(&hive), "{behind:?}: the premise: Hive's as its Hive thread goes");

        let events = remove(&mut w, &hive);
        let row = w.ask(&ask.id);
        assert_eq!(row.state, AskState::Open, "{behind:?}");
        let (rerouted, escalated) = (events_of(&events, EventKind::AskRerouted).len(), events_of(&events, EventKind::AskEscalated).len());
        if behind == Behind::Nothing {
            assert!(row.for_hive.as_ref().is_some_and(|to| *to != hive), "{behind:?}: another Hive thread's: {row:?}");
            assert_eq!((rerouted, escalated), (1, 0), "{behind:?}");
        } else {
            assert_eq!(row.for_hive, None, "{behind:?}: the member's");
            assert_eq!((rerouted, escalated), (0, 1), "{behind:?}");
            let told = events_of(&events, EventKind::HiveTold);
            assert!(told.iter().all(|e| e.row.id != ask.id.as_str()), "{behind:?}: Hive told of it: {told:?}");
        }
        drop(w);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// An ask raised to the thread at the top of its asker's starters, answered
/// there in part, is withdrawn as that thread is removed, its asker (a
/// hand-off) left standing. What it was about is weighed as work outside
/// projects saw it before the removal, though the thread that owes the item
/// went first: the item is no more the hub's to start.
#[test]
fn an_ask_withdrawn_as_its_hive_goes_is_weighed_as_seen_before() {
    let mut w = World::new();
    let top = w.thread(None, "Plan a trip");
    let asker = started_by(&mut w, None, &top, ParentAs::Handoff, "Find a hotel");
    let owes = started_by(&mut w, None, &top, ParentAs::Helper, "Errands");
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let mut file = item_under(&outcome, "Fetch the keys");
    (file.outcome, file.thread) = (None, Some(owes.clone()));
    file.auto_dispatch = Some(true);
    let item = w.file(w.member(), file).0;
    let row = w.item(&item);
    assert!(row.project.is_none() && row.auto_dispatch && row.claim.is_none(), "the premise: {row:?}");
    let ask = raised(&w.ok(World::agent(&asker), raising(&asker, Some(&item), true, vec![question("p1"), question("p2")])));
    assert_eq!((ask.for_hive.as_ref(), ask.project.as_ref()), (Some(&top), None), "the premise: the top thread's");
    w.ok(
        World::agent(&top),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.id.clone(),
            part: "p1".into(),
            value: AnswerValue::Text { text: "Sea view".into() },
            through: "the thread".into(),
            note: String::new(),
            expect_rev: None,
        }),
    );
    assert_eq!(w.ask(&ask.id).state, AskState::Open, "the premise: answered in part");

    let events = remove(&mut w, &top);
    assert!(w.store.find::<Thread>(owes.as_str()).unwrap().is_none(), "the premise: the owner went");
    assert!(w.store.find::<Thread>(asker.as_str()).unwrap().is_some(), "the premise: the asker stays");
    assert_eq!(w.ask(&ask.id).state, AskState::Withdrawn, "the premise: withdrawn as its Hive went");
    let off = events_of(&events, EventKind::ItemAutoDispatchOff);
    assert_eq!((off.len(), w.item(&item).auto_dispatch), (1, false), "{off:?}");
}
