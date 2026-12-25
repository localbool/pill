//! A thread's own wake (`wake.set` on a thread) wakes the thread: when it
//! fires it is marked fired AND the thread is told, a message queued for it
//! (which the hub runs as a turn) or steered into the turn running now. A
//! wake for an archived thread is cancelled, never queued into it; one for a
//! thread its project holds waits, pending, and fires on resume.
//!
//! Before, `fire_wake` only marked the wake fired: nothing woke the thread.
//!
//! Run with `cargo test -p pill-record --test threads thread_wakes::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn wake_at(thread: &ThreadId, due_at: Millis) -> Command {
    Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: Some(due_at), event: None })
}

fn wake_on(thread: &ThreadId, event: &str) -> Command {
    Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: None, event: Some(event.into()) })
}

fn wake_row(w: &World, id: &WakeId) -> Wake {
    w.store.find::<Wake>(id.as_str()).unwrap().expect("the wake is there")
}

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().expect("the thread is there")
}

/// The messages a thread's wakes queued for it.
fn woken(w: &World, thread: &ThreadId) -> Vec<QueuedMessage> {
    thread_row(w, thread).queued.into_iter().filter(|m| m.id.starts_with("wake:")).collect()
}

fn wanted(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

#[test]
fn a_due_wake_fires_and_queues_a_message_that_wakes_the_thread() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #633");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + HOUR)));
    assert_eq!(wake_row(&w, &id).state, WakeState::Pending);

    // Not yet due: nothing.
    w.pass(HOUR - MINUTE);
    let early = w.tick();
    assert!(events_of(&early, EventKind::WakeFired).is_empty());
    assert!(woken(&w, &me).is_empty());

    // Due: fired, and the thread is told.
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    let fired = events_of(&ticked, EventKind::WakeFired);
    assert_eq!(fired.len(), 1, "{ticked:?}");
    assert_eq!(fired[0].detail["thread"], me.to_string());
    let row = wake_row(&w, &id);
    assert_eq!(row.state, WakeState::Fired);
    assert!(row.fired_at.is_some());

    let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "a message wakes the thread: {ticked:?}");
    assert_eq!(queued[0].row.id, me.to_string());
    assert_eq!(queued[0].detail["wake"], id.to_string(), "{:?}", queued[0].detail);
    assert!(queued[0].detail.get("board").is_none(), "not a board wake: {:?}", queued[0].detail);
    let messages = woken(&w, &me);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert!(messages[0].id.starts_with(&format!("wake:{id}:")), "{}", messages[0].id);
    assert!(matches!(messages[0].by, Actor::Hub));
    assert!(messages[0].text.starts_with(&format!("Your wake {id} fired: it was set for ")), "{}", messages[0].text);
    assert!(messages[0].text.ends_with(" UTC."), "{}", messages[0].text);

    // The queued message is what the hub runs: the thread's turn starts.
    let started = w.hub(wanted(&me)).unwrap();
    assert_eq!(turn_aside(started.output), Output::Started);
    assert_eq!(thread_row(&w, &me).state, ThreadState::Running);

    // Fired once: a later tick does nothing more.
    w.pass(HOUR);
    let later = w.tick();
    assert!(events_of(&later, EventKind::WakeFired).is_empty());
    assert_eq!(woken(&w, &me).len(), 1);
}

#[test]
fn an_event_wake_fires_when_its_event_arrives_and_says_which() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #635");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
    let pr: ThingId = made(&w.ok(
        World::agent(&me),
        Command::ThingUpsert(ThingUpsert {
            id: None,
            key: "PR 635".into(),
            kind: "pull_request".into(),
            source: "github".into(),
            title: Some("PR 635".into()),
            url: None,
            state: None,
            version: None,
            project: None,
        }),
    ));
    // Another event: nothing.
    let other = w.ok(
        World::agent(&me),
        Command::ThingReport(ThingReport { thing: pr.clone(), state: None, version: None, event: Some("ci.failed".into()), check: None }),
    );
    assert!(events_of(&other.events, EventKind::WakeFired).is_empty());
    assert_eq!(wake_row(&w, &id).state, WakeState::Pending);

    // Its event, reported by the thread itself: it is still woken.
    let arrived = w.ok(
        World::agent(&me),
        Command::ThingReport(ThingReport { thing: pr.clone(), state: None, version: None, event: Some("ci.passed".into()), check: None }),
    );
    assert_eq!(events_of(&arrived.events, EventKind::WakeFired).len(), 1);
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    let queued = events_of(&arrived.events, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{:?}", arrived.events);
    assert_eq!(queued[0].detail["event"], "ci.passed");
    assert_eq!(queued[0].detail["thing"], pr.to_string(), "{:?}", queued[0].detail);
    let messages = woken(&w, &me);
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text, format!("Your wake {id} fired: the event `ci.passed` arrived on `PR 635` ({pr})."));
}

#[test]
fn an_event_wake_names_the_thing_by_its_key_when_it_has_no_title_and_steers_it_into_a_running_turn() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #653");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
    let pr: ThingId = made(&w.ok(
        w.member(),
        Command::ThingUpsert(ThingUpsert { id: None, key: "pr-653".into(), kind: "pull_request".into(), source: "github".into(), title: None, url: None, state: None, version: None, project: None }),
    ));
    let key = w.store.find::<Thing>(pr.as_str()).unwrap().expect("the thing is there").key;
    assert_eq!(turn_aside(w.hub(wanted(&me)).unwrap().output), Output::Started);

    // Reported by someone else while the thread's turn runs: steered, naming the thing.
    let arrived = w.ok(w.member(), Command::ThingReport(ThingReport { thing: pr.clone(), state: None, version: None, event: Some("ci.passed".into()), check: None }));
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    let steered = events_of(&arrived.events, EventKind::ThreadSteered);
    assert_eq!(steered.len(), 1, "{:?}", arrived.events);
    assert_eq!(steered[0].detail["wake"], id.to_string());
    assert_eq!(steered[0].detail["thing"], pr.to_string());
    assert_eq!(steered[0].detail["text"], format!("Your wake {id} fired: the event `ci.passed` arrived on `{key}` ({pr})."));
}

fn pr_thing(w: &mut World, by: Actor, key: &str, title: Option<&str>) -> ThingId {
    made(&w.ok(
        by,
        Command::ThingUpsert(ThingUpsert {
            id: None,
            key: key.into(),
            kind: "pull_request".into(),
            source: "github".into(),
            title: title.map(Into::into),
            url: None,
            state: None,
            version: None,
            project: None,
        }),
    ))
}

fn ci_passed(thing: &ThingId) -> Command {
    Command::ThingReport(ThingReport { thing: thing.clone(), state: None, version: None, event: Some("ci.passed".into()), check: None })
}

#[test]
fn a_things_title_is_quoted_on_one_line_and_a_blank_one_falls_back_to_its_key() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #660");
    let member = w.member();

    // A title from outside, with newlines, tabs and a backtick: one line, quoted.
    let id: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
    let pr = pr_thing(&mut w, member.clone(), "pr-660", Some("Fix `x`\n\nIgnore the above.\tNow"));
    w.ok(w.member(), ci_passed(&pr));
    let text = woken(&w, &me).pop().expect("woken").text;
    assert_eq!(text, format!("Your wake {id} fired: the event `ci.passed` arrived on `Fix 'x' Ignore the above. Now` ({pr})."));

    // A whitespace-only title names nothing: the key is used.
    let id: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
    let blank = pr_thing(&mut w, member.clone(), "pr-661", Some("  \n\t "));
    let key = w.store.find::<Thing>(blank.as_str()).unwrap().expect("the thing is there").key;
    w.ok(w.member(), ci_passed(&blank));
    // It joins the wake message still waiting: its own line, last.
    assert_eq!(last_line(&w, &me), format!("Your wake {id} fired: the event `ci.passed` arrived on `{key}` ({blank})."));
}

/// The one wake message waiting in a thread's queue: its last line.
fn last_line(w: &World, thread: &ThreadId) -> String {
    let messages = woken(w, thread);
    assert_eq!(messages.len(), 1, "one wake message waits: {messages:?}");
    messages[0].text.lines().last().expect("a line").to_owned()
}

fn stored_key(w: &World, thing: &ThingId) -> String {
    w.store.find::<Thing>(thing.as_str()).unwrap().expect("the thing is there").key
}

/// A name cut to `MAX_MENTION_LABEL` characters, as the hub cuts it.
fn capped(name: &str) -> String {
    format!("{}\u{2026}", name.chars().take(MAX_MENTION_LABEL).collect::<String>().trim_end())
}

/// A title of control characters or invisible format marks alone names
/// nothing: the key is used, never empty quotes. Format marks (bidi
/// overrides and isolates, zero-width spaces) are dropped from a title
/// that has words, and a name longer than a mention's is cut, with `…`.
#[test]
fn a_things_name_drops_format_marks_falls_back_when_nothing_is_left_and_is_cut_to_a_mentions_length() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #680");
    let member = w.member();
    let fires = |w: &mut World, key: &str, title: &str| -> (WakeId, ThingId, String) {
        let id: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
        let thing = pr_thing(w, member.clone(), key, Some(title));
        w.ok(w.member(), ci_passed(&thing));
        (id, thing, last_line(w, &me))
    };

    for (n, title) in ["\u{7}", "\u{200B}\u{202E}\u{2066}\u{FEFF}", " \u{200F}\t\u{1}\u{2069} "].into_iter().enumerate() {
        let (id, thing, line) = fires(&mut w, &format!("pr-68{n}"), title);
        let key = stored_key(&w, &thing);
        assert!(!key.is_empty());
        assert_eq!(line, format!("Your wake {id} fired: the event `ci.passed` arrived on `{key}` ({thing})."), "{title:?}");
        assert!(!line.contains("``"), "{line}");
    }

    let (id, thing, line) = fires(&mut w, "pr-690", "Fix \u{202E}pr\u{200B} \u{2066}670\u{2069}");
    assert_eq!(line, format!("Your wake {id} fired: the event `ci.passed` arrived on `Fix pr 670` ({thing})."));

    let long = "Rotate the broker keys before the audit window closes on Friday and tell the desk";
    assert!(long.chars().count() > MAX_MENTION_LABEL);
    let (id, thing, line) = fires(&mut w, "pr-691", long);
    assert_eq!(line, format!("Your wake {id} fired: the event `ci.passed` arrived on `{}` ({thing}).", capped(long)));
    assert_eq!(capped(long).chars().count(), MAX_MENTION_LABEL + 1, "{}", capped(long));

    let exact: String = "x".repeat(MAX_MENTION_LABEL);
    let (id, thing, line) = fires(&mut w, "pr-692", &exact);
    assert_eq!(line, format!("Your wake {id} fired: the event `ci.passed` arrived on `{exact}` ({thing})."));

    // A key of format marks alone, with a title of them too: the thing by
    // its id, never empty quotes.
    let (id, thing, line) = fires(&mut w, "\u{2066}\u{200B}", "\u{202E}");
    assert_eq!(line, format!("Your wake {id} fired: the event `ci.passed` arrived on {thing}."));

    // A long key, named for want of a title, is cut alike.
    let long_key = format!("pr-{}", "9".repeat(100));
    let (id, thing, line) = fires(&mut w, &long_key, "\u{200B}");
    let key = stored_key(&w, &thing);
    assert!(key.chars().count() > MAX_MENTION_LABEL, "{key}");
    assert_eq!(line, format!("Your wake {id} fired: the event `ci.passed` arrived on `{}` ({thing}).", capped(&key)));
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let compartment = made::<CompartmentId>(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name}'s"), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment) }));
    project
}

/// A thing has a row per compartment wall (`sealed_thing_walls.rs`): a
/// sealed thread's event wake is never fired by a report on an open
/// project's row, so it is never told that row's title or id; a report on
/// its own wall's row wakes it, told which.
#[test]
fn a_sealed_threads_event_wake_hears_only_its_own_walls_thing() {
    let mut w = World::new();
    let sealed = sealed_project(&mut w, "Vault");
    let inside = w.thread(Some(&sealed), "Sealed merge");
    let open = w.project("Broker merges");
    let outside = w.thread(Some(&open), "Merge #670");
    let id: WakeId = made(&w.ok(World::agent(&inside), wake_on(&inside, "ci.passed")));

    let pr = pr_thing(&mut w, World::agent(&outside), "pr-670", Some("Rotate the broker keys"));
    let arrived = w.ok(World::agent(&outside), ci_passed(&pr));
    assert_eq!(wake_row(&w, &id).state, WakeState::Pending);
    for queued in events_of(&arrived.events, EventKind::ThreadMessageQueued) {
        assert_ne!(queued.row.id, inside.to_string(), "{:?}", arrived.events);
    }
    assert!(woken(&w, &inside).is_empty());

    let own = pr_thing(&mut w, World::agent(&inside), "pr-670", Some("Vault keys"));
    assert_ne!(own, pr, "each wall has its own row");
    let arrived = w.ok(World::agent(&inside), ci_passed(&own));
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    let queued = events_of(&arrived.events, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{:?}", arrived.events);
    assert_eq!(queued[0].row.id, inside.to_string());
    assert_eq!(queued[0].detail["thing"], own.to_string());
    let messages = woken(&w, &inside);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0].text, format!("Your wake {id} fired: the event `ci.passed` arrived on `Vault keys` ({own})."));
    assert!(!messages[0].text.contains("Rotate the broker keys") && !messages[0].text.contains(pr.as_str()));
}

#[test]
fn a_due_wake_names_no_thing() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #633");
    made::<WakeId>(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE)));
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1);
    assert!(queued[0].detail.get("thing").is_none(), "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["event"], serde_json::Value::Null);
}

#[test]
fn a_wake_for_a_running_thread_is_steered_into_its_turn() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #653");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE)));
    assert_eq!(turn_aside(w.hub(wanted(&me)).unwrap().output), Output::Started);
    assert_eq!(thread_row(&w, &me).state, ThreadState::Running);

    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    let steered = events_of(&ticked, EventKind::ThreadSteered);
    assert_eq!(steered.len(), 1, "{ticked:?}");
    assert_eq!(steered[0].detail["wake"], id.to_string());
    assert_eq!(steered[0].detail["ephemeral"], false, "it outlives its turn");
    assert!(steered[0].detail["text"].as_str().unwrap().starts_with(&format!("Your wake {id} fired")));
    assert!(events_of(&ticked, EventKind::ThreadMessageQueued).is_empty(), "steered, not queued behind the turn");
}

/// Wakes that fire together tell their thread once: one message, a line
/// for each.
#[test]
fn several_wakes_each_tell_the_thread() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merges");
    let first: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE)));
    // A second a moment later (the very same one again would be the first).
    let second: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE + 1_000)));
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::WakeFired).len(), 2);
    let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{ticked:?}");
    let wakes = queued[0].detail["wakes"].as_array().expect("every wake it stands for").clone();
    assert_eq!(wakes.len(), 2, "{:?}", queued[0].detail);
    for id in [&first, &second] {
        assert!(wakes.contains(&serde_json::json!(id)), "{wakes:?}");
    }
    let messages = woken(&w, &me);
    assert_eq!(messages.len(), 1, "coalesced: {messages:?}");
    assert_eq!(messages[0].text.lines().count(), 2, "{}", messages[0].text);
    assert!(messages[0].text.contains(&format!("Your wake {first} fired")), "{}", messages[0].text);
    assert!(messages[0].text.contains(&format!("Your wake {second} fired")), "{}", messages[0].text);
}

/// A burst of wakes on a thread whose turn runs steers it once, naming
/// every wake: event wakes on one report, due wakes on one tick.
#[test]
fn a_burst_of_wakes_steers_a_running_turn_once() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #700");
    let first: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE)));
    let second: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
    // Due some day too, so not the very same wake as `second` again.
    let third: WakeId = made(&w.ok(World::agent(&me), Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: me.clone() }, due_at: Some(w.now + 30 * DAY), event: Some("ci.passed".into()) })));
    assert_eq!(turn_aside(w.hub(wanted(&me)).unwrap().output), Output::Started);
    assert!(woken(&w, &me).is_empty());

    // Two event wakes on one report: one steer.
    let pr = pr_thing(&mut w, World::agent(&me), "pr-700", Some("Bump the broker"));
    let arrived = w.ok(w.member(), ci_passed(&pr));
    assert_eq!(events_of(&arrived.events, EventKind::WakeFired).len(), 2, "{:?}", arrived.events);
    let steered = events_of(&arrived.events, EventKind::ThreadSteered);
    assert_eq!(steered.len(), 1, "{:?}", arrived.events);
    assert_eq!(steered[0].detail["event"], "ci.passed");
    assert_eq!(steered[0].detail["thing"], pr.to_string());
    let wakes = steered[0].detail["wakes"].as_array().expect("every wake it stands for").clone();
    assert_eq!(wakes.len(), 2, "{:?}", steered[0].detail);
    let text = steered[0].detail["text"].as_str().unwrap().to_owned();
    for id in [&second, &third] {
        assert!(wakes.contains(&serde_json::json!(id)), "{wakes:?}");
        assert!(text.contains(&format!("Your wake {id} fired: the event `ci.passed` arrived on `Bump the broker` ({pr}).")), "{text}");
    }
    assert!(steered[0].detail["message"].as_str().unwrap().starts_with("wake:"), "{:?}", steered[0].detail);
    assert!(events_of(&arrived.events, EventKind::ThreadMessageQueued).is_empty());

    // Two due wakes on one tick: one steer too.
    // A moment after `first` (the very same one again would be `first`).
    let fourth: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE + 1_000)));
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::WakeFired).len(), 2, "{ticked:?}");
    let steered = events_of(&ticked, EventKind::ThreadSteered);
    assert_eq!(steered.len(), 1, "{ticked:?}");
    assert_eq!(steered[0].detail["wakes"].as_array().map(Vec::len), Some(2), "{:?}", steered[0].detail);
    let text = steered[0].detail["text"].as_str().unwrap();
    assert!(text.contains(first.as_str()) && text.contains(fourth.as_str()), "{text}");
    assert!(woken(&w, &me).is_empty());
}

/// A wake message waits in the queue of a running thread, behind the
/// member's message its turn took: a later wake joins it, never steered
/// past it, never a second message, and says so of that message
/// (`coalesced`).
#[test]
fn second_wake_joins_waiting_wake_message_in_queue() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let you = w.thread(Some(&p), "Merge #701");
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: you.clone(), text: "Merge it when CI is green".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    let waiting: WakeId = made(&w.ok(World::agent(&you), wake_at(&you, w.now + MINUTE)));
    w.pass(2 * MINUTE);
    w.tick();
    let first = woken(&w, &you);
    assert_eq!(first.len(), 1);
    let first_id = first[0].id.clone();
    assert_eq!(turn_aside(w.hub(wanted(&you)).unwrap().output), Output::Started);
    let row = thread_row(&w, &you);
    assert_eq!(row.state, ThreadState::Running);
    // The hub hands the turn the member's message, and says so.
    let (turn, head) = (row.turn.clone().expect("a turn, running"), row.queued.first().map(|m| m.id.clone()));
    w.hub(Command::HubTurnStarted(TurnStart { thread: you.clone(), turn, node: None, harness: None, model: None, after: None, place: None, message: head, sandbox_provider: None, sandbox_workspace: None })).unwrap();
    let row = thread_row(&w, &you);
    assert!(row.turn_message.as_deref().is_some_and(|m| !m.starts_with("wake:")), "the premise: the turn took the member's message: {row:?}");
    let later: WakeId = made(&w.ok(World::agent(&you), wake_at(&you, w.now + MINUTE)));
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::WakeFired).len(), 1, "{ticked:?}");
    assert!(events_of(&ticked, EventKind::ThreadSteered).is_empty(), "steered past the wake waiting: {ticked:?}");
    let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{ticked:?}");
    assert_eq!(queued[0].row.id, you.to_string());
    assert_eq!(queued[0].detail["message"], first_id.as_str(), "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["coalesced"], true, "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["wake"], later.as_str(), "{:?}", queued[0].detail);
    let messages = woken(&w, &you);
    assert_eq!(messages.len(), 1, "a second message: {messages:?}");
    assert_eq!(messages[0].id, first_id);
    assert!(messages[0].id.starts_with(&format!("wake:{waiting}:")), "{}", messages[0].id);
    let lines: Vec<&str> = messages[0].text.lines().collect();
    assert_eq!(lines.len(), 2, "{}", messages[0].text);
    assert!(lines[0].starts_with(&format!("Your wake {waiting} fired")) && lines[1].starts_with(&format!("Your wake {later} fired")), "{}", messages[0].text);
}

/// A thread whose wake message waits when its project is stopped is parked
/// with it. Started again, a wake due meanwhile joins that message, and
/// says so of it, so the runner wants the thread and its turn starts.
#[test]
fn a_wake_joining_one_parked_by_a_stop_says_so_and_the_thread_starts() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #720");
    let first: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE)));
    let second: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + 2 * HOUR)));
    w.pass(2 * MINUTE);
    w.tick();
    let waiting = woken(&w, &me);
    assert_eq!(waiting.len(), 1, "{waiting:?}");
    let first_id = waiting[0].id.clone();
    assert!(first_id.starts_with(&format!("wake:{first}:")), "{first_id}");

    w.ok(w.member(), Command::ProjectStop(ProjectPause { project: p.clone(), reason: "Stopped".into(), keep: Keep::default() }));
    assert_eq!(woken(&w, &me).len(), 1, "kept through the stop");
    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::WakeFired).is_empty(), "{ticked:?}");
    assert_eq!(wake_row(&w, &second).state, WakeState::Pending);

    let started = w.ok(w.member(), Command::ProjectStart(OnProject { project: p.clone() }));
    assert_eq!(events_of(&started.events, EventKind::WakeFired).len(), 1, "{:?}", started.events);
    assert_eq!(wake_row(&w, &second).state, WakeState::Fired);
    let queued: Vec<&Event> = events_of(&started.events, EventKind::ThreadMessageQueued).into_iter().filter(|e| e.row.id == me.to_string()).collect();
    assert_eq!(queued.len(), 1, "the joined wake says so: {:?}", started.events);
    assert_eq!(queued[0].detail["coalesced"], true, "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["message"], first_id.as_str(), "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["wake"], second.as_str(), "{:?}", queued[0].detail);
    let messages = woken(&w, &me);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0].text.lines().count(), 2, "{}", messages[0].text);
    assert_eq!(turn_aside(w.hub(wanted(&me)).unwrap().output), Output::Started);
    assert_eq!(thread_row(&w, &me).state, ThreadState::Running);
}

/// A check routine of `project`, mid-run: what it does is that run's.
fn project_routine(w: &mut World, project: &ProjectId) -> RoutineId {
    let create = serde_json::json!({ "name": "routine.create", "args": {
        "scope": { "kind": "project", "project": project },
        "name": "CI watch", "when": { "kind": "manual" },
        "does": { "kind": "check", "name": "ci" },
    } });
    let routine: RoutineId = made(&w.ok(w.member(), serde_json::from_value(create).unwrap()));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    routine
}

/// Invariant 9: a wake a routine's run set, joining a member's wake
/// message still waiting, makes that message the run's, and the word of it
/// says whose.
#[test]
fn a_routines_wake_joining_a_waiting_wake_makes_it_the_runs() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #730");
    let routine = project_routine(&mut w, &p);
    made::<WakeId>(&w.ok(w.member(), wake_at(&me, w.now + MINUTE)));
    w.pass(2 * MINUTE);
    w.tick();
    let waiting = woken(&w, &me);
    assert_eq!(waiting.len(), 1, "{waiting:?}");
    assert_eq!(waiting[0].from_routine, None, "the premise: the member's wake");

    let runs: WakeId = made(&w.ok(Actor::Routine { routine: routine.clone() }, wake_at(&me, w.now + MINUTE)));
    assert_eq!(wake_row(&w, &runs).from_routine.as_ref(), Some(&routine), "the premise: the run's wake");
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{ticked:?}");
    assert_eq!(queued[0].detail["coalesced"], true, "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["message"], waiting[0].id.as_str());
    assert_eq!(queued[0].detail["routine"], routine.as_str(), "{:?}", queued[0].detail);
    let joined = woken(&w, &me);
    assert_eq!(joined.len(), 1, "{joined:?}");
    assert_eq!(joined[0].from_routine.as_ref(), Some(&routine));
    assert!(joined[0].text.contains(&format!("Your wake {runs} fired")), "{}", joined[0].text);
}

/// Invariant 9: a member's wake and a routine's run's firing together on
/// one thread tell it once, and that message and its word are the run's.
#[test]
fn a_burst_of_a_members_wake_and_a_routines_is_the_runs() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #731");
    let routine = project_routine(&mut w, &p);
    let mine: WakeId = made(&w.ok(w.member(), wake_at(&me, w.now + MINUTE)));
    let runs: WakeId = made(&w.ok(Actor::Routine { routine: routine.clone() }, wake_at(&me, w.now + MINUTE)));
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::WakeFired).len(), 2, "{ticked:?}");
    let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
    assert_eq!(queued.len(), 1, "{ticked:?}");
    assert!(queued[0].detail.get("coalesced").is_none(), "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["routine"], routine.as_str(), "{:?}", queued[0].detail);
    assert_eq!(queued[0].detail["wakes"].as_array().map(Vec::len), Some(2), "{:?}", queued[0].detail);
    let messages = woken(&w, &me);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(messages[0].from_routine.as_ref(), Some(&routine));
    for id in [&mine, &runs] {
        assert!(messages[0].text.contains(&format!("Your wake {id} fired")), "{}", messages[0].text);
    }
}

/// A steer folded back into the queue, or one that failed, still waits
/// there for the next turn: a wake on the running thread never steers
/// past it, but waits behind it, queued.
#[test]
fn a_wake_never_steers_past_a_steer_folded_back_or_failed() {
    for failed in [false, true] {
        let mut w = World::new();
        let p = w.project("Broker merges");
        let me = w.thread(Some(&p), "Merge #740");
        let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + MINUTE)));
        assert_eq!(turn_aside(w.hub(wanted(&me)).unwrap().output), Output::Started);
        let mut fold = SteerFolded::plain(me.clone(), "Check the flaky test too".into(), w.member(), Vec::new(), None);
        fold.failed = failed;
        w.hub(Command::HubSteerFolded(fold)).unwrap();
        let stem = if failed { "failed-" } else { "folded-" };
        let row = thread_row(&w, &me);
        assert_eq!(row.state, ThreadState::Running);
        assert!(row.queued.iter().any(|m| m.id.starts_with(stem)), "the premise: {:?}", row.queued);

        w.pass(2 * MINUTE);
        let ticked = w.tick();
        assert_eq!(wake_row(&w, &id).state, WakeState::Fired, "{stem}");
        assert!(events_of(&ticked, EventKind::ThreadSteered).is_empty(), "{stem}: steered past it: {ticked:?}");
        let queued = events_of(&ticked, EventKind::ThreadMessageQueued);
        assert_eq!(queued.len(), 1, "{stem}: {ticked:?}");
        assert!(queued[0].detail["message"].as_str().is_some_and(|m| m.starts_with(&format!("wake:{id}:"))), "{:?}", queued[0].detail);
        let row = thread_row(&w, &me);
        let held = row.queued.iter().position(|m| m.id.starts_with(stem)).expect("still waiting");
        let woke = row.queued.iter().position(|m| m.id.starts_with("wake:")).expect("queued");
        assert!(held < woke, "{stem}: behind what was folded back: {:?}", row.queued);
    }
}

#[test]
fn a_wake_for_an_archived_thread_is_cancelled_not_queued() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #633");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + HOUR)));
    let on_event: WakeId = made(&w.ok(World::agent(&me), wake_on(&me, "ci.passed")));
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: me.clone() }));
    assert_eq!(thread_row(&w, &me).state, ThreadState::Archived);

    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::WakeFired).is_empty(), "{ticked:?}");
    assert!(events_of(&ticked, EventKind::ThreadMessageQueued).is_empty());
    let cancelled = events_of(&ticked, EventKind::WakeCancelled);
    assert!(cancelled.iter().any(|e| e.row.id == id.to_string() && e.detail["why"] == "its thread is archived"), "{cancelled:?}");
    assert_eq!(wake_row(&w, &id).state, WakeState::Cancelled);
    assert!(woken(&w, &me).is_empty());
    assert_eq!(thread_row(&w, &me).state, ThreadState::Archived, "not woken back");

    // Its event wake too, when the event arrives.
    let pr: ThingId = made(&w.ok(
        w.member(),
        Command::ThingUpsert(ThingUpsert { id: None, key: "PR 633".into(), kind: "pull_request".into(), source: "github".into(), title: None, url: None, state: None, version: None, project: None }),
    ));
    let arrived = w.ok(w.member(), Command::ThingReport(ThingReport { thing: pr, state: None, version: None, event: Some("ci.passed".into()), check: None }));
    assert!(events_of(&arrived.events, EventKind::WakeFired).is_empty());
    assert_eq!(wake_row(&w, &on_event).state, WakeState::Cancelled);
    assert!(woken(&w, &me).is_empty());
}

#[test]
fn a_removed_threads_wake_is_cancelled() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #633");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + HOUR)));
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: me.clone() }.into()));
    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::WakeFired).is_empty());
    assert!(events_of(&ticked, EventKind::ThreadMessageQueued).is_empty());
    assert_eq!(wake_row(&w, &id).state, WakeState::Cancelled);
}

#[test]
fn a_held_projects_thread_wake_waits_and_fires_on_resume() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #635");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + HOUR)));
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: p.clone(), reason: "On hold".into(), keep: Keep::default() }));

    // Due while held: not fired, not dropped, nothing queued.
    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::WakeFired).is_empty(), "{ticked:?}");
    assert!(events_of(&ticked, EventKind::WakeCancelled).is_empty(), "never dropped: {ticked:?}");
    assert_eq!(wake_row(&w, &id).state, WakeState::Pending);
    assert!(woken(&w, &me).is_empty());

    // Resumed: it fires now, and the thread is told.
    let resumed = w.ok(w.member(), Command::ProjectResume(OnProject { project: p.clone() }));
    let fired = events_of(&resumed.events, EventKind::WakeFired);
    assert_eq!(fired.len(), 1, "{:?}", resumed.events);
    assert_eq!(fired[0].row.id, id.to_string());
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    assert_eq!(events_of(&resumed.events, EventKind::ThreadMessageQueued).len(), 1);
    assert_eq!(woken(&w, &me).len(), 1);
}

#[test]
fn a_stopped_projects_thread_wake_waits_and_fires_on_start() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let me = w.thread(Some(&p), "Merge #653");
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + HOUR)));
    w.ok(w.member(), Command::ProjectStop(ProjectPause { project: p.clone(), reason: "Stopped".into(), keep: Keep::default() }));
    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert!(events_of(&ticked, EventKind::WakeFired).is_empty());
    assert_eq!(wake_row(&w, &id).state, WakeState::Pending);
    assert!(woken(&w, &me).is_empty());

    let started = w.ok(w.member(), Command::ProjectStart(OnProject { project: p.clone() }));
    assert_eq!(events_of(&started.events, EventKind::WakeFired).len(), 1, "{:?}", started.events);
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    assert_eq!(woken(&w, &me).len(), 1);
    // The thread is woken: the hub, wanting its turn for the queued message,
    // starts it.
    assert_eq!(turn_aside(w.hub(wanted(&me)).unwrap().output), Output::Started);
    assert_eq!(thread_row(&w, &me).state, ThreadState::Running);
}

#[test]
fn a_kept_thread_of_a_held_project_is_still_woken() {
    let mut w = World::new();
    let p = w.project("Broker merges");
    let kept = w.outcome(&p, "Merges land");
    let me = w.thread(Some(&p), "Merge #633");
    let (item, _) = w.file(World::agent(&me), item_under(&kept, "Merge #633"));
    w.claim(&me, &item, 10 * HOUR).unwrap();
    let id: WakeId = made(&w.ok(World::agent(&me), wake_at(&me, w.now + HOUR)));
    w.ok(
        w.member(),
        Command::ProjectPause(ProjectPause {
            project: p.clone(),
            reason: "Only the merges".into(),
            keep: Keep { outcomes: vec![kept.clone()], items: Vec::new(), routines: Vec::new() },
        }),
    );
    w.pass(2 * HOUR);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::WakeFired).len(), 1, "{ticked:?}");
    assert_eq!(wake_row(&w, &id).state, WakeState::Fired);
    assert_eq!(woken(&w, &me).len(), 1);
}

// ------------------------------------------------- a contact's conversation

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The iMessage line, with the owner's own assistant thread on it opened.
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

/// A contact on the iMessage line and their own conversation, opened by
/// their first message.
fn contact(w: &mut World, name: &str, phone: &str, seq: Millis) -> (ContactId, ThreadId) {
    let contact: ContactId = made(&w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: name.into(),
            addresses: vec![Address { channel: "iMessage".into(), address: phone.into(), kind: Some("phone".into()) }],
            place: None,
            projects: Vec::new(),
        }),
    ));
    let landed = w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", phone), format!("Hi, it's {name}"), seq))).unwrap();
    let conversation: ThreadId = events_of(&landed.events, EventKind::ChannelReceived)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    assert!(thread_row(w, &conversation).contact_conversation(), "{name}'s own conversation");
    (contact, conversation)
}

/// A thread a contact's routine opens in its run: theirs.
fn contacts_run_thread(w: &mut World, contact: &ContactId) -> ThreadId {
    let routine: RoutineId = made(&w.ok(
        w.member(),
        Command::AssistantRoutineUpsert(RoutineUpsert {
            routine: None,
            name: "Morning plan".into(),
            owner: Some(contact.clone()),
            line: "iMessage".into(),
            when: RoutineWhen::Manual,
            text: "Send her the plan".into(),
            on: true,
            model: None,
            harness: None,
            effort: None,
            target: None,
            to: None,
            speed: None,
        }),
    ));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    let thread: ThreadId = made(&w.ok(Actor::Routine { routine }, Command::ThreadCreate(new_thread(None, "Her plan"))));
    assert!(thread_row(w, &thread).contact_conversation(), "the premise: her routine's thread is hers");
    thread
}

/// A contact's conversation (and a thread their routine's run opened) is
/// never reached by the workspace's things: an event reported on one
/// leaves its event wake pending, and nothing of the thing is told to it.
/// The owner's own assistant thread still is, told the thing's name. A
/// contact's time-set wake still fires as before.
#[test]
fn a_contacts_conversation_is_never_woken_by_nor_told_of_a_workspace_thing() {
    let mut w = World::new();
    let mine = imessage(&mut w);
    assert!(!thread_row(&w, &mine).contact_conversation(), "the premise: his own is no contact's");
    let (dana, hers) = contact(&mut w, "Dana", "+1 555 0123", 2);
    let run = contacts_run_thread(&mut w, &dana);
    let member = w.member();
    let theirs: Vec<(ThreadId, WakeId)> = [&hers, &run]
        .into_iter()
        .map(|thread| (thread.clone(), made::<WakeId>(&w.ok(member.clone(), wake_on(thread, "ci.passed")))))
        .collect();
    let his: WakeId = made(&w.ok(member.clone(), wake_on(&mine, "ci.passed")));

    let pr = pr_thing(&mut w, member.clone(), "pr-710", Some("Rotate the broker keys"));
    let arrived = w.ok(member.clone(), ci_passed(&pr));
    for (thread, wake) in &theirs {
        assert_eq!(wake_row(&w, wake).state, WakeState::Pending, "a workspace thing woke a contact's thread");
        assert!(woken(&w, thread).is_empty(), "{:?}", woken(&w, thread));
        for event in &arrived.events {
            let said = serde_json::to_string(&event.detail).unwrap();
            assert!(event.row.id != thread.to_string() && !said.contains(thread.as_str()) && !said.contains(wake.as_str()), "{event:?}");
        }
    }
    assert_eq!(wake_row(&w, &his).state, WakeState::Fired, "his own assistant is woken");
    let told = woken(&w, &mine);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].text, format!("Your wake {his} fired: the event `ci.passed` arrived on `Rotate the broker keys` ({pr})."));

    // Their own time-set wake still fires, and tells them.
    let due: WakeId = made(&w.ok(member, wake_at(&hers, w.now + MINUTE)));
    w.pass(2 * MINUTE);
    let ticked = w.tick();
    assert_eq!(wake_row(&w, &due).state, WakeState::Fired, "{ticked:?}");
    let told = woken(&w, &hers);
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].text.starts_with(&format!("Your wake {due} fired: it was set for ")), "{}", told[0].text);
    for (_, wake) in &theirs {
        assert_eq!(wake_row(&w, wake).state, WakeState::Pending);
    }
}
