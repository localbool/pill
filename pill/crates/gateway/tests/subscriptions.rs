//! The gateway is a passthrough for API providers' keys alone. A sign-in
//! (Claude, Codex, Antigravity, the Gemini CLI) is never sent anything: its
//! harness runs on it straight against its provider, on a grant the hub
//! hands its node, and its token never leaves the hub through here.

mod common;

use common::*;
use pill_proto::AccountKind;

fn sign_in(provider: &str, format: &str, at: std::net::SocketAddr) -> pill_gateway::hub::AccountView {
    let mut account = account("sub", format, at);
    account.kind = AccountKind::SignIn;
    account.provider = provider.into();
    account
}

#[test]
fn a_sign_in_is_never_sent_a_request() {
    for (provider, format) in [("claude", "messages"), ("codex", "responses"), ("google-antigravity", "gemini")] {
        let standin = Standin::start(|_, _| messages_whole());
        let world = World::start(vec![sign_in(provider, format, standin.addr)], |_| {});
        let token = world.thread(1);
        let reply = run(ask_messages(world.addr, &token, false));
        assert_ne!(reply.status, 200, "{provider}: {}", reply.text());
        assert!(standin.seen().is_empty(), "{provider}: nothing of a sign-in's is sent anywhere");
    }
}

#[test]
fn a_key_account_at_a_base_url_with_v1_is_not_sent_to_v1_twice() {
    let provider = Standin::start(|_, _| responses_stream());
    let mut key = account("k", "responses", provider.addr);
    key.address = format!("http://{}/v1", provider.addr);
    let world = World::start(vec![key], |_| {});
    let token = world.thread(1);
    assert_eq!(run(ask_responses(world.addr, &token, true)).status, 200);
    assert_eq!(provider.seen()[0].path, "/v1/responses");
}

