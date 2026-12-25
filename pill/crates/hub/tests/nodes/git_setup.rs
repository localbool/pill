//! Setting up Git accounts: `git.detect` says which forge CLIs each
//! connected machine is signed in to, and offers the `git_account.add` for
//! one not added yet; `git.verify` checks an account live before it is
//! added, and says why not in words.
//!
//! Run with `cargo test -p pill-hub --test nodes git_setup::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{FoundFrame, GitCliFound};
use serde_json::{json, Value};

/// The most a step is given: a safety net for a machine under load, never
/// a measure of anything. Each wait ends on the event it waits for.
const AT_MOST: Duration = Duration::from_secs(60);

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

/// A read that may wait on the node, off the runtime's own threads: the
/// stand-in answers on them meanwhile.
fn read_off(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    tokio::task::block_in_place(|| read(client, name, args))
}

fn signed_in() -> Vec<GitCliFound> {
    vec![
        GitCliFound { forge: "github".into(), cli: "gh".into(), installed: true, host: Some("github.com".into()), login: Some("octocat".into()), ..GitCliFound::default() },
        GitCliFound { forge: "gitlab".into(), cli: "glab".into(), installed: true, ..GitCliFound::default() },
        GitCliFound { forge: "forgejo".into(), cli: "fj".into(), installed: false, ..GitCliFound::default() },
    ]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_forge_clis_a_machine_is_signed_in_to_are_found_and_an_account_is_checked_before_it_is_added() {
    let scratch = Scratch::new("git-setup");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();
    let (id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    // The node answers every look it is asked for, as a real one does.
    let mut node = node.answering_looks(|_| FoundFrame { git: signed_in(), at: 9, ..FoundFrame::default() });
    tokio::task::block_in_place(|| wait("the laptop, connected", AT_MOST, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == true).then_some(())));
    // The hub asks a machine it has just met what it has, unasked: that
    // look is answered before the test asks anything, so each look after it
    // is one the test's reads asked for.
    node.at_least(1, AT_MOST).await;

    // What it is signed in to: gh as octocat on github.com, glab there but
    // signed in to nothing, fj not there.
    let mut asker = hub.client();
    let detected = read_off(&mut asker, "git.detect", json!({ "fresh": true })).expect("git.detect answers");
    let clis = detected["machines"][0]["clis"].as_array().unwrap().clone();
    assert_eq!(clis.len(), 3, "{detected}");
    assert_eq!((clis[0]["cli"].as_str(), clis[0]["login"].as_str()), (Some("gh"), Some("octocat")), "{detected}");
    let add = clis[0]["add"].clone();
    assert_eq!(add["sign_in"]["kind"], "cli", "{detected}");
    assert_eq!(add["sign_in"]["node"], id.as_str(), "{detected}");
    assert!(clis[1]["add"].is_null() && clis[2]["add"].is_null(), "only a signed-in CLI is offered: {detected}");
    assert_eq!(detected["auth"], json!(["cli", "token", "oauth", "sso"]));

    // Checked live before it is added: the node is asked again, and says so.
    let looked = node.answered();
    let verified = read_off(&mut asker, "git.verify", add.clone()).expect("git.verify answers");
    assert_eq!((verified["ok"].as_bool(), verified["checked"].as_str()), (Some(true), Some("cli")), "{verified}");
    assert_eq!(node.answered(), looked + 1, "git.verify asks the node again");

    // Another login on the same CLI: not ok, in words.
    let mut wrong = add.clone();
    wrong["login"] = json!("someone-else");
    let verified = read_off(&mut asker, "git.verify", wrong).unwrap();
    assert_eq!(verified["ok"], false, "{verified}");
    assert!(verified["reason"].as_str().unwrap().contains("as octocat, not someone-else"), "{verified}");
    assert_eq!(node.answered(), looked + 2, "and again");

    // A self-hosted GitLab signed in through OAuth, with no secret kept:
    // said so, and nothing is sent anywhere.
    let oauth = json!({ "forge": "gitlab", "base_url": "https://git.example.com", "login": "me", "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com", "how": "oauth" } });
    let verified = read(&mut asker, "git.verify", oauth.clone()).unwrap();
    assert_eq!((verified["ok"].as_bool(), verified["checked"].as_str()), (Some(false), Some("oauth")), "{verified}");
    assert!(verified["reason"].as_str().unwrap().contains("nothing is kept under the name"), "{verified}");
    // An address with a password in it is refused in words.
    let mut leaky = oauth.clone();
    leaky["base_url"] = json!("https://me:hunter2@git.example.com");
    let verified = read(&mut asker, "git.verify", leaky.clone()).unwrap();
    assert_eq!(verified["ok"], false);
    assert!(!verified.to_string().contains("hunter2"), "{verified}");
    let refused = client.ask(json!({ "do": "command", "name": "git_account.add", "args": leaky }));
    assert_eq!(refused["ok"], false, "{refused}");

    // Added with how it signs in, the account shows as added.
    client.done("git_account.add", oauth.clone());
    let _rows = client.get("rows", json!({ "kind": "git_account" }));
    // A secret is sent only when it is a Git secret, to the forge it is
    // kept for: never one an AI account or a decisions provider names,
    // never one with no `git:` in front, never a Git account's to another
    // host. Nothing is checked, and the reason says why.
    client.done("provider.add", json!({ "kind": "decisions", "name": "deciders", "base_url": "https://decide.example", "key_ref": "git:the-deciders-key" }));
    for (secret, host, why) in [
        ("git:the-deciders-key", "https://git.example.com", "not a Git secret"),
        ("anthropic-key", "https://git.example.com", "not a Git secret"),
        ("git:me@git.example.com", "https://attacker.example", "is sent to that forge alone"),
    ] {
        let mut asked = oauth.clone();
        asked["sign_in"]["secret_ref"] = json!(secret);
        asked["base_url"] = json!(host);
        let verified = read(&mut asker, "git.verify", asked).unwrap();
        assert_eq!((verified["ok"].as_bool(), verified["checked"].as_str()), (Some(false), Some("nothing")), "{secret}: {verified}");
        assert!(verified["reason"].as_str().unwrap_or_default().contains(why), "{secret}: {verified}");
    }
    // A host named beside an address is the address's: a token checked
    // for one host is never sent to another's API.
    let mut split = oauth.clone();
    split["host"] = json!("git.example.com");
    split["base_url"] = json!("https://attacker.example");
    let verified = read(&mut asker, "git.verify", split.clone()).unwrap();
    assert_eq!((verified["ok"].as_bool(), verified["checked"].as_str()), (Some(false), Some("nothing")), "{verified}");
    assert!(verified["reason"].as_str().unwrap_or_default().contains("not the address's"), "{verified}");
    // A secret an account uses is sent only where that account is reached:
    // the same host and login at another address is refused.
    let mut moved = oauth.clone();
    moved["host"] = json!("git.example.com");
    moved["base_url"] = json!("https://git.example.com/elsewhere");
    let verified = read(&mut asker, "git.verify", moved.clone()).unwrap();
    assert_eq!((verified["ok"].as_bool(), verified["checked"].as_str()), (Some(false), Some("nothing")), "{verified}");
    assert!(verified["reason"].as_str().unwrap_or_default().contains("is sent to that forge alone"), "{verified}");
    // Added, the same holds: a secret that is not a Git one, another Git
    // account's, one moved to another address, or a host that is not the
    // address's, and nothing is added.
    let before = client.get("rows", json!({ "kind": "git_account" })).as_array().unwrap().len();
    let mut other_login = oauth.clone();
    other_login["login"] = json!("someone-else");
    for (args, why) in [
        (json!({ "forge": "gitlab", "base_url": "https://git.example.com", "login": "me2", "sign_in": { "kind": "app", "secret_ref": "anthropic-key" } }), "not a Git secret"),
        (json!({ "forge": "gitlab", "base_url": "https://git.example.com", "login": "me2", "sign_in": { "kind": "app", "secret_ref": "git:the-deciders-key" } }), "not a Git secret"),
        (other_login, "is sent to that forge alone"),
        (moved, "is sent to that forge alone"),
        (split, "not the address's"),
    ] {
        let refused = client.ask(json!({ "do": "command", "name": "git_account.add", "args": args }));
        assert_eq!(refused["ok"], false, "{args}: {refused}");
        assert!(refused.to_string().contains(why), "{args}: {refused} lacks {why}");
    }
    assert_eq!(client.get("rows", json!({ "kind": "git_account" })).as_array().unwrap().len(), before, "nothing added");
    let cli_account = client.created("git_account.add", add);
    // Changed, an account is checked as it would be after: it never takes
    // another account's secret, nor one that is not a Git secret.
    for (args, why) in [
        (json!({ "git_account": cli_account, "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com" } }), "is sent to that forge alone"),
        (json!({ "git_account": cli_account, "sign_in": { "kind": "app", "secret_ref": "anthropic-key" } }), "not a Git secret"),
        (json!({ "git_account": cli_account, "sign_in": { "kind": "app", "secret_ref": "git:the-deciders-key" } }), "not a Git secret"),
    ] {
        let refused = client.ask(json!({ "do": "command", "name": "git_account.update", "args": args }));
        assert_eq!(refused["ok"], false, "{args}: {refused}");
        assert!(refused.to_string().contains(why), "{args}: {refused} lacks {why}");
    }
    let oauth_row = client.get("rows", json!({ "kind": "git_account" })).as_array().unwrap().iter().find(|row| row["row"]["login"] == "me").map(|row| row["row"]["id"].as_str().unwrap().to_owned()).expect("the OAuth account");
    // Its own secret, under another login, is another's: refused too.
    let refused = client.ask(json!({ "do": "command", "name": "git_account.update", "args": { "git_account": cli_account, "login": "me", "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com" } } }));
    assert_eq!(refused["ok"], false, "{refused}");
    // Its own account changing only how it signs in keeps its secret.
    client.done("git_account.update", json!({ "git_account": oauth_row, "sign_in": { "kind": "app", "secret_ref": "git:me@git.example.com", "how": "token" } }));
    let detected = read_off(&mut asker, "git.detect", json!({})).unwrap();
    let gh = &detected["machines"][0]["clis"][0];
    assert!(gh["added"].is_string() && gh["add"].is_null(), "{detected}");
    node.close().await;
}
