//! What the account types look like on a line. The gateway and the hub send
//! these to each other over the link, and the hub writes them into the
//! record: the bytes must not change when a type moves between crates.

use std::collections::BTreeMap;

use pill_gateway::hub::{AccountView, KeyIn, Learned, ModelState, Why};
use pill_proto::{AccountKind, AccountState, ModelLock, Window, WindowKind};
use serde_json::{json, Value};

fn same<T>(value: &T, expected: Value)
where
    T: serde::Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
{
    let written = serde_json::to_value(value).unwrap();
    assert_eq!(written, expected);
    let read: T = serde_json::from_value(expected).unwrap();
    assert_eq!(&read, value);
}

#[test]
fn a_model_state_is_written_as_before() {
    same(&ModelState::Up, json!({"state": "up"}));
    same(
        &ModelState::Down { since: 7 },
        json!({"state": "down", "since": 7}),
    );
    same(
        &ModelState::Limited { until: Some(9) },
        json!({"state": "limited", "until": 9}),
    );
    same(
        &ModelState::Limited { until: None },
        json!({"state": "limited", "until": null}),
    );
    same(&ModelState::SignIn, json!({"state": "sign_in"}));
    same(&ModelState::Off, json!({"state": "off"}));
}

#[test]
fn what_was_learned_is_written_as_before() {
    same(
        &Learned::Locked {
            model: "model-a".into(),
            until: 11,
            cause: "busy".into(),
        },
        json!({"learned": "locked", "model": "model-a", "until": 11, "cause": "busy"}),
    );
    same(
        &Learned::Limited {
            until: None,
            cause: "spent".into(),
        },
        json!({"learned": "limited", "until": null, "cause": "spent"}),
    );
    same(
        &Learned::Limited {
            until: Some(12),
            cause: "spent".into(),
        },
        json!({"learned": "limited", "until": 12, "cause": "spent"}),
    );
    same(
        &Learned::SignIn {
            cause: "refused".into(),
        },
        json!({"learned": "sign_in", "cause": "refused"}),
    );
}

#[test]
fn an_account_is_written_as_before() {
    same(&KeyIn::Bearer, json!("bearer"));
    same(&KeyIn::Header("x-key".into()), json!({"header": "x-key"}));
    same(&KeyIn::None, json!("none"));

    let account = AccountView {
        name: "account-a".into(),
        provider: "provider-a".into(),
        kind: AccountKind::Key,
        format: "messages".into(),
        address: "http://127.0.0.1:9".into(),
        credential: "key-a".into(),
        key_in: Some(KeyIn::Header("x-key".into())),
        models: BTreeMap::from([("model-a".to_owned(), "model-a-there".to_owned())]),
        state: AccountState::Limited,
        cause: Some("spent".into()),
        until: Some(13),
        locks: vec![ModelLock {
            model: "model-b".into(),
            until: 14,
        }],
        windows: vec![Window {
            name: "short".into(),
            kind: WindowKind::Short,
            used: 0.5,
            resets_at: Some(15),
            read_at: None,
            error: None,
            allowance: None,
        }],
        billed_by_use: true,
        threads: 3,
        created_rev: Default::default(),
        renew_lead_ms: None,
        harnesses: Vec::new(),
        only_harnesses: false,
        withheld: Default::default(),
        leased: false,
        model_caps: Default::default(),
    };
    same(
        &account,
        json!({
            "name": "account-a",
            "provider": "provider-a",
            "kind": "key",
            "format": "messages",
            "address": "http://127.0.0.1:9",
            "credential": "key-a",
            "key_in": {"header": "x-key"},
            "models": {"model-a": "model-a-there"},
            "state": "limited",
            "cause": "spent",
            "until": 13,
            "locks": [{"model": "model-b", "until": 14}],
            "windows": [{
                "name": "short",
                "kind": {"kind": "short"},
                "used": 0.5,
                "resets_at": 15,
                "read_at": null,
                "error": null
            }],
            "billed_by_use": true,
            "threads": 3
        }),
    );

    // What an older writer left out is read with the same defaults.
    let bare: AccountView = serde_json::from_value(json!({
        "name": "account-b",
        "kind": "sign_in",
        "format": "responses",
        "address": "http://127.0.0.1:9",
        "state": "ok"
    }))
    .unwrap();
    assert!(!bare.only_harnesses && bare.harnesses.is_empty());
    assert_eq!(bare.threads, 0);
    assert!(bare.key_in.is_none() && bare.models.is_empty() && !bare.billed_by_use);
}

#[test]
fn a_move_for_a_new_format_is_named_without_the_harness() {
    same(&Why::Format, json!({"why": "format"}));
    // A gateway started before the word changed, and still running when
    // its hub comes back, sends the old one.
    let old: Why = serde_json::from_value(json!({"why": "program"})).unwrap();
    assert_eq!(old, Why::Format);
}
