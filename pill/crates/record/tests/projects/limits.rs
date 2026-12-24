//! A step runs at most N times.
//!
//! A playbook's loop (review until clear, one audit, one more fix round,
//! review again) holds even if Hive drifts: a step may carry `max_runs`,
//! its item counts its runs, and one more past the limit is the member's
//! word. The first time it is sent back past its limit he is asked; while
//! that ask is open it is refused, naming the limit.
//!
//! Run with `cargo test -p pill-record --test projects limits::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use proptest::prelude::*;

fn step(title: &str, max_runs: Option<u32>) -> PlaybookStep {
    PlaybookStep {
        title: title.into(),
        role: None,
        closes_on: ClosesOn::Manual,
        gate: Vec::new(),
        loops: false,
        waits_on: Some(Vec::new()),
        max_runs,
        side_by_side: Vec::new(),
        auto_dispatch: true,
        wait_rules: Vec::new(),
    }
}

/// A project with the release playbook filed under its outcome: an escape
/// audit that runs once, and a review with no limit.
fn release() -> (World, ItemId, ItemId) {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The release");
    let playbook: PlaybookId = made(&w.ok(
        w.member(),
        Command::PlaybookCreate(PlaybookCreate {
            id: None,
            scope: Scope::Project {
                project: launch.clone(),
            },
            name: "A release".into(),
            guidance: "One audit, then review until clear.".into(),
            steps: vec![step("The escape audit", Some(1)), step("The review", None)],
        }),
    ));
    w.ok(
        w.member(),
        Command::PlaybookFile(PlaybookFile {
            playbook,
            outcome: outcome.clone(),
            title: "4.2".into(),
            repeat: false,
        }),
    );
    let mut items: Vec<Item> = w
        .store
        .all::<Item>()
        .unwrap()
        .into_iter()
        .filter(|i| i.outcome.as_ref() == Some(&outcome))
        .collect();
    items.sort_by_key(|i| i.created_rev);
    let (audit, review) = (items[0].id.clone(), items[1].id.clone());
    (w, audit, review)
}

fn reopen(item: &ItemId) -> Command {
    Command::ItemReopen(ItemNote {
        retention_sources: Default::default(),
        item: item.clone(),
        note: "Hive wants another pass".into(),
    })
}

fn answer(ask: &AskId, value: AnswerValue) -> Command {
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.clone(),
        part: "p1".into(),
        value,
        through: "the app".into(),
        note: String::new(),
        expect_rev: None,
    })
}

/// The escape audit runs once. Sent back, the member is asked; sent back
/// again while he has not answered, it is refused naming the limit. His
/// yes gives it one more run; his no leaves it closed. The review, with no
/// limit, goes round as often as it is sent back.
#[test]
fn a_step_runs_at_most_its_limit_unless_the_member_says_so() {
    let (mut w, audit, review) = release();
    assert_eq!(w.item(&audit).max_runs, Some(1));
    assert_eq!(w.item(&review).max_runs, None);
    w.close(&audit, "No escapes found");

    let asked = w.ok(w.member(), reopen(&audit));
    let Output::Raised { ask } = &asked.output else {
        panic!("{:?}", asked.output)
    };
    let ask = ask.id.clone();
    assert_eq!(
        events_of(&asked.events, EventKind::ItemLimitReached).len(),
        1
    );
    assert_eq!(w.item(&audit).state, ItemState::Closed);
    let refused = w.refused(w.member(), reopen(&audit));
    assert!(matches!(refused, Rejected::Conflict { .. }));
    assert!(refused.to_string().contains("at most 1"), "{refused}");

    let yes = w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    assert_eq!(events_of(&yes.events, EventKind::ItemLimitRaised).len(), 1);
    let item = w.item(&audit);
    assert_eq!(
        (item.state, item.round, item.max_runs, item.limit_ask),
        (ItemState::Open, 1, Some(2), None)
    );

    // Two runs of two: past it again, asked again; a no leaves it closed.
    w.close(&audit, "Still no escapes");
    let again = w.ok(w.member(), reopen(&audit));
    let Output::Raised { ask } = &again.output else {
        panic!("{:?}", again.output)
    };
    w.ok(w.member(), answer(&ask.id, AnswerValue::No));
    let item = w.item(&audit);
    assert_eq!(
        (item.state, item.max_runs, item.limit_ask),
        (ItemState::Closed, Some(2), None)
    );
    // Answered, the next send-back asks once more.
    assert!(matches!(
        w.ok(w.member(), reopen(&audit)).output,
        Output::Raised { .. }
    ));

    for round in 1..=4 {
        w.close(&review, "Clear");
        w.ok(w.member(), reopen(&review));
        assert_eq!(w.item(&review).round, round);
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 32, ..ProptestConfig::default() })]

    /// However it is closed, sent back and answered, an item never runs more
    /// times than its limit, and the limit grows only by the member's yes.
    #[test]
    fn an_item_never_runs_past_its_limit(ops in prop::collection::vec(0usize..4, 1..30)) {
        let (mut w, audit, _) = release();
        let mut yeses = 0u32;
        for op in ops {
            let item = w.item(&audit);
            match op {
                0 if item.state.owed() => { w.close(&audit, "Done"); }
                1 => { let _ = w.send(w.member(), reopen(&audit)); }
                2 | 3 => {
                    if let Some(ask) = item.limit_ask.clone() {
                        let value = if op == 2 { AnswerValue::Yes } else { AnswerValue::No };
                        if op == 2 && !item.state.owed() {
                            yeses += 1;
                        }
                        let _ = w.send(w.member(), answer(&ask, value));
                    }
                }
                _ => {}
            }
            let item = w.item(&audit);
            prop_assert_eq!(item.max_runs, Some(1 + yeses));
            prop_assert!(item.runs() <= item.max_runs.unwrap());
        }
    }
}

/// Under its limit a step goes round without asking: two runs of two.
#[test]
fn under_its_limit_a_step_is_sent_back_without_asking() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The release");
    let playbook: PlaybookId = made(&w.ok(
        w.member(),
        Command::PlaybookCreate(PlaybookCreate {
            id: None,
            scope: Scope::Project {
                project: launch.clone(),
            },
            name: "Two rounds".into(),
            guidance: String::new(),
            steps: vec![step("The fix", Some(2))],
        }),
    ));
    w.ok(
        w.member(),
        Command::PlaybookFile(PlaybookFile {
            playbook,
            outcome: outcome.clone(),
            title: "4.3".into(),
            repeat: false,
        }),
    );
    let fix = w
        .store
        .all::<Item>()
        .unwrap()
        .into_iter()
        .find(|i| i.outcome.as_ref() == Some(&outcome))
        .unwrap()
        .id;
    w.close(&fix, "Fixed");
    let again = w.ok(w.member(), reopen(&fix));
    assert!(
        !matches!(again.output, Output::Raised { .. }),
        "{:?}",
        again.output
    );
    assert_eq!(w.item(&fix).state, ItemState::Open);
    w.close(&fix, "Fixed again");
    assert!(matches!(
        w.ok(w.member(), reopen(&fix)).output,
        Output::Raised { .. }
    ));
}
