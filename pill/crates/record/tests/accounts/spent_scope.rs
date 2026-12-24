//! B73: an API key or a router that answers 402 (out of what it pays with)
//! for one model is never held limited for good. The gateway locks that
//! model only, until a time; the lock ends by itself on the hub's tick; and
//! a key that passes its test (`api_provider.test`) is back at once, even
//! one an older gateway left limited with no end.

use crate::common;

use common::*;
use pill_proto::api::ApiWire;
use pill_proto::command::*;
use pill_proto::*;
use std::collections::BTreeMap;

const ROUTER: &str = "pill-router-openai";

fn router(w: &mut World) {
    w.ok(
        w.member(),
        Command::ApiProviderAdd(ApiProviderAdd {
            name: ROUTER.into(),
            preset: pill_proto::api::ApiPreset::Custom,
            label: None,
            base_url: Some("https://router.example".into()),
            wire: Some(ApiWire::OpenaiCompatible),
            models: [("gpt-6-sol", ""), ("kimi-k3", "")]
                .iter()
                .map(|(m, id)| ((*m).to_owned(), (*id).to_owned()))
                .collect::<BTreeMap<_, _>>(),
            caps: BTreeMap::new(),
            harnesses: Some(Vec::new()),
            verify: false,
            credential: format!("keys/{ROUTER}"),
            key: None,
            secret_ref: None,
        }),
    );
}

fn row(w: &World) -> Account {
    w.store.find::<Account>(ROUTER).unwrap().expect("the router is in the record")
}

fn learned(learned: Learned) -> Command {
    Command::HubAccountLearned(AccountLearned { account: ROUTER.into(), learned })
}

fn tested(ok: bool) -> Command {
    Command::HubApiProviderTested(ApiProviderTested {
        name: ROUTER.into(),
        ok,
        cause: (!ok).then(|| "the provider answered 402".into()),
        missing: Vec::new(),
    })
}

/// A 402 for one model locks that model, until a time: the router itself
/// stays fine, its other model is not locked, and the lock is gone once its
/// end has passed.
#[test]
fn a_402_on_one_model_locks_only_that_model_and_ends_by_itself() {
    let mut w = World::new();
    router(&mut w);
    let until = w.now + 10 * MINUTE;
    w.hub(learned(Learned::Locked {
        model: "gpt-6-sol".into(),
        until,
        cause: "the provider answered 402".into(),
    }))
    .unwrap();
    let r = row(&w);
    assert_eq!(r.state, AccountState::Ok, "a 402 never limits the router as a whole");
    assert_eq!(r.locks, vec![ModelLock { model: "gpt-6-sol".into(), until }]);
    assert!(r.locks.iter().all(|lock| lock.model != "kimi-k3"));

    // Not yet over.
    w.pass(9 * MINUTE);
    w.tick();
    assert_eq!(row(&w).locks.len(), 1);
    // Over: aged away by the tick.
    w.pass(MINUTE);
    let ticked = w.tick();
    assert_eq!(events_of(&ticked, EventKind::AccountStateSet).len(), 1);
    let r = row(&w);
    assert!(r.locks.is_empty());
    assert_eq!(r.state, AccountState::Ok);
}

/// A key's limit with no end, as an older gateway set on a single 402
/// (before B73), is lifted by the next tick: nothing reads a key's limits
/// to say it is over, so it would otherwise hold for good. A limit with an
/// end still to come stays until then, and a lock with one likewise.
#[test]
fn a_keys_limit_with_no_end_is_lifted_by_the_tick() {
    let mut w = World::new();
    router(&mut w);
    w.hub(learned(Learned::Limited { until: None, cause: "the provider answered 402".into() })).unwrap();
    w.hub(learned(Learned::Locked {
        model: "kimi-k3".into(),
        until: w.now + HOUR,
        cause: "the provider answered 402".into(),
    }))
    .unwrap();
    assert_eq!(row(&w).state, AccountState::Limited);
    let ticked = w.tick();
    let set = events_of(&ticked, EventKind::AccountStateSet);
    assert_eq!(set.len(), 1, "{set:?}");
    assert!(set[0].detail["why"].as_str().is_some_and(|why| why.contains("no end")), "{:?}", set[0].detail);
    let r = row(&w);
    assert_eq!(r.state, AccountState::Ok);
    assert_eq!((r.cause, r.until), (None, None));
    assert_eq!(r.locks.len(), 1, "a lock with an end still to come stays");
    assert!(w.tick().is_empty(), "nothing more is due");

    // One with an end still to come stays until then.
    let until = w.now + DAY;
    w.hub(learned(Learned::Limited { until: Some(until), cause: "the provider answered 402".into() })).unwrap();
    w.pass(HOUR - 1);
    w.tick();
    assert_eq!(row(&w).state, AccountState::Limited);
    assert_eq!(row(&w).until, Some(until));
}

/// Where no model is known, a 402 limits the account for a bounded time,
/// and the tick brings it back.
#[test]
fn a_bounded_limit_from_a_402_ends_by_itself() {
    let mut w = World::new();
    router(&mut w);
    w.hub(learned(Learned::Limited {
        until: Some(w.now + 10 * MINUTE),
        cause: "the provider answered 402".into(),
    }))
    .unwrap();
    assert_eq!(row(&w).state, AccountState::Limited);
    w.pass(10 * MINUTE);
    w.tick();
    let r = row(&w);
    assert_eq!(r.state, AccountState::Ok);
    assert_eq!((r.cause, r.until), (None, None));
}

/// A key that passes its test is back: its limit (even one with no end,
/// as an older gateway set on a 402) and its models' locks are lifted. A
/// failed test lifts nothing.
#[test]
fn a_key_that_passes_its_test_is_back_from_a_limit() {
    let mut w = World::new();
    router(&mut w);
    w.hub(learned(Learned::Limited { until: None, cause: "the provider answered 402".into() })).unwrap();
    w.hub(learned(Learned::Locked {
        model: "kimi-k3".into(),
        until: w.now + HOUR,
        cause: "the provider answered 402".into(),
    }))
    .unwrap();
    assert_eq!(row(&w).state, AccountState::Limited);

    // A member asks for a test: taken.
    w.ok(w.member(), Command::ApiProviderTest(OnApiProvider { name: ROUTER.into() }));

    // It failed: still limited and still locked.
    w.hub(tested(false)).unwrap();
    let r = row(&w);
    assert_eq!(r.state, AccountState::Limited);
    assert_eq!(r.locks.len(), 1, "a failed test lifts no lock");

    // Topped up and tested again: back at once, the limit with no end too.
    w.hub(learned(Learned::Locked {
        model: "kimi-k3".into(),
        until: w.now + HOUR,
        cause: "the provider answered 402".into(),
    }))
    .unwrap();
    assert_eq!(row(&w).locks.len(), 1);
    let passed = w.hub(tested(true)).unwrap();
    assert_eq!(events_of(&passed.events, EventKind::AccountStateSet).len(), 1);
    let r = row(&w);
    assert_eq!(r.state, AccountState::Ok);
    assert_eq!((r.cause, r.until), (None, None));
    assert!(r.locks.is_empty());
    assert!(r.api.and_then(|api| api.tested).is_some_and(|t| t.ok));

    // Passing again with nothing held: no state change is told.
    let again = w.hub(tested(true)).unwrap();
    assert!(events_of(&again.events, EventKind::AccountStateSet).is_empty());
}

/// A passing test lifts leftover locks, but an account that is off or
/// needs signing in stays so: only a limit is lifted.
#[test]
fn a_passing_test_lifts_locks_but_leaves_off_and_sign_in_as_they_are() {
    for state in [AccountState::Off, AccountState::SignIn] {
        let mut w = World::new();
        router(&mut w);
        w.hub(learned(Learned::Locked {
            model: "gpt-6-sol".into(),
            until: w.now + HOUR,
            cause: "the provider answered 402".into(),
        }))
        .unwrap();
        let cause = match state {
            AccountState::Off => {
                w.ok(w.member(), Command::AccountTurnOff(OnAccount { account: ROUTER.into() }));
                None
            }
            _ => {
                w.hub(learned(Learned::SignIn { cause: "the key was refused".into() })).unwrap();
                Some("the key was refused".to_owned())
            }
        };
        let before = row(&w);
        assert_eq!(before.state, state);
        assert_eq!(before.locks.len(), 1);

        w.hub(tested(true)).unwrap();
        let r = row(&w);
        assert_eq!(r.state, state, "a passing test does not turn {state:?} into anything else");
        assert!(r.locks.is_empty(), "{state:?}: its locks are lifted");
        if let Some(cause) = cause {
            assert_eq!(r.cause.as_deref(), Some(cause.as_str()), "the sign-in's cause stays");
        }
    }
}
