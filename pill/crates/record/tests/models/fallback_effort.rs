//! The effort a role's fallback and dictation's cleanup ask of their model:
//! one the model offers, kept in its own spelling; one it does not offer is
//! refused, never kept; an empty one is none. A row written before either
//! had an effort reads as having none, and writes none back.
//!
//! Run with `cargo test -p pill-record --test models fallback_effort::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

fn cmd(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// A model run by `harness`, offering `efforts` (none: it says nothing of
/// them), served by "the main account".
fn model(w: &mut World, name: &str, harness: &str, efforts: &[&str]) {
    w.ok(
        w.member(),
        cmd(
            "model.add",
            json!({ "name": name, "names": { "harnesses": [{ "harness": harness, "name": name }] }, "efforts": efforts, "accounts": ["the main account"] }),
        ),
    );
}

fn world() -> World {
    let mut w = World::new();
    w.harness("claude-code");
    w.account("the main account");
    model(&mut w, "opus", "claude-code", &["low", "medium", "high", "xhigh", "max"]);
    model(&mut w, "haiku", "claude-code", &["low", "high"]);
    model(&mut w, "plain", "claude-code", &[]);
    w
}

fn fallback(model: &str, effort: Option<&str>) -> Fallback {
    Fallback { model: model.into(), harness: Some("claude-code".into()), effort: effort.map(str::to_owned), speed: None }
}

/// A workspace role as the hub writes one, on `opus`, with these fallbacks.
fn role_create(fallbacks: Vec<Fallback>) -> RoleCreate {
    RoleCreate {
        stuck_if_silent: None,
        id: None,
        scope: Scope::Workspace,
        name: "Workhorse".into(),
        model: Some("opus".into()),
        harness: Some("claude-code".into()),
        effort: Some("high".into()),
        fallbacks,
        picks_up: PicksUp::default(),
        may_decide: Vec::new(),
        may_use: MayUse::default(),
        drafts_outward: false,
        asks_first: None,
        at_once: None,
        compact: Compact::default(),
        text: String::new(),
        auto_dispatch: None,
        reads_only: false,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    }
}

fn role_row(w: &World, role: &RoleId) -> Role {
    w.store.find::<Role>(role.as_str()).unwrap().unwrap()
}

fn cleanup(w: &World) -> DictationCleanup {
    w.store.find::<Dictation>(DICTATION_KEY).unwrap().unwrap_or_default().cleanup
}

/// A fallback written before fallbacks had an effort reads as having none,
/// and one with none writes no `effort` back; one with an effort round-trips.
#[test]
fn a_fallback_from_before_efforts_reads_as_having_none() {
    let old: Fallback = serde_json::from_value(json!({ "model": "haiku", "harness": "claude-code" })).unwrap();
    assert_eq!(old, Fallback { model: "haiku".into(), harness: Some("claude-code".into()), effort: None, speed: None });
    assert_eq!(serde_json::to_value(&old).unwrap(), json!({ "model": "haiku", "harness": "claude-code" }));
    let bare: Fallback = serde_json::from_value(json!({ "model": "haiku" })).unwrap();
    assert_eq!(bare, Fallback::from("haiku"));
    let with = fallback("haiku", Some("high"));
    assert_eq!(serde_json::from_value::<Fallback>(serde_json::to_value(&with).unwrap()).unwrap(), with);
    // A whole role row of then, its fallbacks with no effort, still reads.
    let role: Role = serde_json::from_value(json!({
        "id": "rol_01JD0000000000000000000001", "scope": { "kind": "workspace" }, "name": "Workhorse",
        "model": "opus", "fallbacks": [{ "model": "haiku", "harness": "claude-code" }, { "model": "plain" }],
        "rev": 1, "created_rev": 1,
    }))
    .unwrap();
    assert!(role.fallbacks.iter().all(|f| f.effort.is_none()));
}

/// Cleanup kept before it had an effort reads as having none, and writes
/// none back; `dictation.set_cleanup` without one still reads.
#[test]
fn cleanup_from_before_efforts_reads_as_having_none() {
    let old: DictationCleanup = serde_json::from_value(json!({ "enabled": true, "harness": "claude-code", "model": "haiku", "prompt": "" })).unwrap();
    assert_eq!(old.effort, None);
    assert!(serde_json::to_value(&old).unwrap().get("effort").is_none());
    let row: Dictation = serde_json::from_value(json!({ "cleanup": { "enabled": true, "harness": "claude-code", "model": "haiku" }, "rev": 1, "created_rev": 1 })).unwrap();
    assert_eq!(row.cleanup.effort, None);
    let Command::DictationSetCleanup(set) = cmd("dictation.set_cleanup", json!({ "enabled": true, "harness": "claude-code", "model": "haiku" })) else {
        panic!("dictation.set_cleanup")
    };
    assert_eq!(set.effort, None);
}

/// A role's fallback keeps an effort its model offers, in the model's own
/// spelling; refuses one it does not; takes an empty one as none; and, on a
/// model that says nothing of its efforts, takes only a known effort.
#[test]
fn a_fallbacks_effort_is_one_its_model_offers() {
    let mut w = world();
    let role: RoleId = made(
        &w.hub(Command::RoleCreate(role_create(vec![fallback("haiku", Some("HIGH")), fallback("plain", Some("medium")), fallback("opus", Some("  "))])))
            .expect("a role with fallbacks at efforts their models offer"),
    );
    assert_eq!(role_row(&w, &role).fallbacks, vec![fallback("haiku", Some("high")), fallback("plain", Some("medium")), fallback("opus", None)]);

    // Made with one its model does not offer: refused.
    for refused in [vec![fallback("haiku", Some("xhigh"))], vec![fallback("plain", Some("ultrathink"))]] {
        let why = w.refused(Actor::Hub, Command::RoleCreate(RoleCreate { name: "Another".into(), ..role_create(refused.clone()) }));
        assert!(matches!(why, Rejected::Invalid { .. }), "{refused:?}: {why:?}");
    }

    // Changed to one its model does not offer: refused, and the row is as
    // it was.
    let before = role_row(&w, &role).fallbacks;
    let why = w.refused(w.member(), cmd("role.update", json!({ "role": role, "fallbacks": [{ "model": "haiku", "harness": "claude-code", "effort": "medium" }] })));
    assert!(matches!(&why, Rejected::Invalid { .. }), "{why:?}");
    assert!(format!("{why:?}").contains("haiku offers no effort `medium`"), "{why:?}");
    assert_eq!(role_row(&w, &role).fallbacks, before);

    // Changed to one it does: kept, and said in the role's event.
    let applied = w.ok(w.member(), cmd("role.update", json!({ "role": role, "fallbacks": [{ "model": "opus", "harness": "claude-code", "effort": "XHigh" }, { "model": "haiku", "harness": "claude-code" }] })));
    assert_eq!(role_row(&w, &role).fallbacks, vec![fallback("opus", Some("xhigh")), fallback("haiku", None)]);
    assert!(!events_of(&applied.events, EventKind::RoleUpdated).is_empty());
    // What the role's row says on the wire: an effort only where one is set.
    let wire = serde_json::to_value(role_row(&w, &role).fallbacks).unwrap();
    assert_eq!(wire, json!([{ "model": "opus", "harness": "claude-code", "effort": "xhigh" }, { "model": "haiku", "harness": "claude-code" }]));
}

/// Cleanup's effort is one its model offers, in the model's spelling; one
/// it does not offer, or one with no model to ask, is refused; empty goes
/// back to the model's default; and a new model with none given keeps the
/// one kept only where that model offers it, as a thread's does.
#[test]
fn cleanups_effort_is_one_its_model_offers() {
    let mut w = world();
    let set = |args: Value| cmd("dictation.set_cleanup", args);

    // No model yet: an effort has nothing to be asked of.
    assert!(matches!(w.refused(w.member(), set(json!({ "effort": "high" }))), Rejected::Invalid { .. }));

    let applied = w.ok(w.member(), set(json!({ "enabled": true, "harness": "claude-code", "model": "opus", "effort": "XHIGH" })));
    assert_eq!((cleanup(&w).model.as_str(), cleanup(&w).effort.as_deref()), ("opus", Some("xhigh")));
    let said = events_of(&applied.events, EventKind::DictationCleanupSet);
    assert_eq!(said.len(), 1);
    assert_eq!(said[0].detail["effort"], json!("xhigh"));

    // One the model does not offer: refused, and the effort kept stays.
    for wrong in ["ultrathink", "minimal"] {
        assert!(matches!(w.refused(w.member(), set(json!({ "effort": wrong }))), Rejected::Invalid { .. }), "{wrong}");
    }
    assert!(matches!(w.refused(w.member(), set(json!({ "model": "haiku", "effort": "max" }))), Rejected::Invalid { .. }));
    assert_eq!((cleanup(&w).model.as_str(), cleanup(&w).effort.as_deref()), ("opus", Some("xhigh")));

    // A new model with no effort given: the one kept only where it offers
    // it. Haiku has no `xhigh`, so none; back on Opus at `high`, then to
    // Haiku, which has `high`, so it stays.
    w.ok(w.member(), set(json!({ "model": "haiku" })));
    assert_eq!(cleanup(&w).effort, None);
    w.ok(w.member(), set(json!({ "model": "opus", "effort": "high" })));
    w.ok(w.member(), set(json!({ "model": "haiku" })));
    assert_eq!((cleanup(&w).model.as_str(), cleanup(&w).effort.as_deref()), ("haiku", Some("high")));

    // Empty: back to the model's own default.
    w.ok(w.member(), set(json!({ "effort": "" })));
    assert_eq!(cleanup(&w).effort, None);
    // The same again changes nothing.
    assert!(matches!(w.ok(w.member(), set(json!({ "effort": "" }))).output, Output::Skipped { .. }));

    // A model that says nothing of its efforts takes a known effort alone.
    w.ok(w.member(), set(json!({ "model": "plain", "effort": "Medium" })));
    assert_eq!(cleanup(&w).effort.as_deref(), Some("medium"));
    assert!(matches!(w.refused(w.member(), set(json!({ "effort": "ultrathink" }))), Rejected::Invalid { .. }));
}

/// An effort a fallback already has stays as it is even once its model no
/// longer offers it, so it never blocks a change to the role's other
/// fallbacks; a new or changed effort is still checked.
#[test]
fn a_stale_fallback_effort_never_blocks_another_change() {
    let mut w = world();
    let role: RoleId = made(
        &w.hub(Command::RoleCreate(role_create(vec![fallback("haiku", Some("high")), fallback("opus", Some("xhigh"))])))
            .expect("a role with fallbacks at efforts their models offer"),
    );
    // Haiku no longer offers `high`.
    w.ok(w.member(), cmd("model.update", json!({ "model": "haiku", "efforts": ["low"] })));

    // Dropping the other fallback, re-sending Haiku's effort as kept: done,
    // and Haiku keeps it.
    let update = |fallbacks: Value| cmd("role.update", json!({ "role": role, "fallbacks": fallbacks }));
    w.ok(w.member(), update(json!([{ "model": "haiku", "harness": "claude-code", "effort": "high" }])));
    assert_eq!(role_row(&w, &role).fallbacks, vec![fallback("haiku", Some("high"))]);
    // The same in another case: still the one kept.
    w.ok(w.member(), update(json!([{ "model": "haiku", "harness": "claude-code", "effort": "HIGH" }, { "model": "plain", "harness": "claude-code" }])));
    assert_eq!(role_row(&w, &role).fallbacks, vec![fallback("haiku", Some("high")), fallback("plain", None)]);

    // A changed effort is checked against what the model offers now.
    assert!(matches!(w.refused(w.member(), update(json!([{ "model": "haiku", "harness": "claude-code", "effort": "medium" }]))), Rejected::Invalid { .. }));
    w.ok(w.member(), update(json!([{ "model": "haiku", "harness": "claude-code", "effort": "low" }])));
    assert_eq!(role_row(&w, &role).fallbacks, vec![fallback("haiku", Some("low"))]);
    // Once changed, the old one is no longer kept: `high` is refused again.
    assert!(matches!(w.refused(w.member(), update(json!([{ "model": "haiku", "harness": "claude-code", "effort": "high" }]))), Rejected::Invalid { .. }));
}
