//! A vault policy that grants nothing (VS-1R2): let go for the owner's own
//! secret (the default needs no row), kept for a synced login (where it
//! narrows its source's default), and let go of either when cleared.

use crate::common;

use common::*;
use pill_proto::vault::{GrantMode, GrantRule, VaultPolicy};
use pill_proto::*;

fn ask_each_time(secret: &str) -> Command {
    Command::SecretSetPolicy(VaultPolicy { secret: secret.into(), assistant: GrantRule { mode: GrantMode::AskEachTime, ..Default::default() }, ..Default::default() })
}

fn clear(secret: &str) -> Command {
    Command::SecretSetPolicy(VaultPolicy { secret: secret.into(), clear: true, ..Default::default() })
}

fn kept(w: &World) -> Vec<String> {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().vault_policies.into_iter().map(|policy| policy.secret).collect()
}

#[test]
fn vault_ask_each_time_is_kept_on_a_synced_login_alone_until_cleared() {
    let mut w = World::new();
    let owner = w.member();
    // The owner's own card: nothing granted is no row.
    let said = w.ok(owner.clone(), ask_each_time("visa"));
    assert!(matches!(said.output, Output::Skipped { .. }), "{:?}", said.output);
    // A synced login: its `ask_each_time` narrows its source's default.
    let said = w.ok(owner.clone(), ask_each_time("kp/github"));
    assert_eq!(said.output, Output::Done);
    assert_eq!(kept(&w), ["kp/github"]);
    let said = w.ok(owner.clone(), ask_each_time("kp/github"));
    assert!(matches!(said.output, Output::Skipped { .. }), "the same again: {:?}", said.output);
    // Cleared: back to its source's default; clearing none is nothing.
    assert_eq!(w.ok(owner.clone(), clear("kp/github")).output, Output::Done);
    assert!(kept(&w).is_empty());
    assert!(matches!(w.ok(owner.clone(), clear("kp/github")).output, Output::Skipped { .. }));
    // A grant cleared goes whatever the rest of it says.
    let blanket = Command::SecretSetPolicy(VaultPolicy { secret: "visa".into(), assistant: GrantRule { mode: GrantMode::Blanket, ..Default::default() }, ..Default::default() });
    assert_eq!(w.ok(owner.clone(), blanket).output, Output::Done);
    let cleared = Command::SecretSetPolicy(VaultPolicy { secret: "visa".into(), assistant: GrantRule { mode: GrantMode::Blanket, ..Default::default() }, clear: true, ..Default::default() });
    assert_eq!(w.ok(owner, cleared).output, Output::Done);
    assert!(kept(&w).is_empty());
}
