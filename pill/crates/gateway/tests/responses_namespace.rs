//! Codex Security through the gateway: a `/v1/responses` request whose
//! tools are `type: "namespace"` groups (with a `"model"` and a `"stream"`
//! of their own deep in a tool's JSON Schema), asked on a system job's
//! ephemeral seat.
//!
//! The gateway changes two things on the way out (the top-level model's
//! name, and the key: the seat's token for the account's credential) and
//! nothing else: the namespaced tools reach the provider byte for byte. The
//! streamed answer comes back as the provider sent it, and its usage is
//! recorded. Once the seat goes, as the hub's `EphemeralSeat` does when it
//! is dropped, its token is refused.

mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use common::*;
use pill_gateway::hub::{Ended, Fut, Seat, Sizes, Threads, Whose};
use pill_gateway::memory::MemoryHub;

/// The hub's ephemeral seats as the gateway sees them: a token stands for
/// its seat while its [`OpenSeat`] lives, and for nothing once it is gone
/// (the hub's `Tokens::whose_asks` answers `Unknown` for a dropped
/// `EphemeralSeat`'s token).
#[derive(Default)]
struct EphemeralSeats {
    open: Mutex<HashMap<String, Seat>>,
}

/// One open seat. Dropping it takes its token away.
struct OpenSeat {
    seats: Arc<EphemeralSeats>,
    token: String,
}

impl EphemeralSeats {
    fn open(self: &Arc<Self>, token: &str, seat: Seat) -> OpenSeat {
        self.open.lock().unwrap().insert(token.to_owned(), seat);
        OpenSeat { seats: self.clone(), token: token.to_owned() }
    }
}

impl Drop for OpenSeat {
    fn drop(&mut self) {
        self.seats.open.lock().unwrap().remove(&self.token);
    }
}

impl Threads for EphemeralSeats {
    fn whose<'a>(&'a self, token: &'a str) -> Fut<'a, Whose> {
        let found = self.open.lock().unwrap().get(token).cloned();
        Box::pin(async move { found.map_or(Whose::Unknown, Whose::Thread) })
    }
}

const SEAT_TOKEN: &str = "ephemeral-codex-security-seat-token";

/// A Codex Security run's seat, as the hub opens it (harness
/// `codex-security`), served by `eligible` alone.
fn codex_seat(eligible: &[&str]) -> Seat {
    Seat {
        thread: thread_id(77),
        role: None,
        project: None,
        harness: Some("codex-security".into()),
        root: None,
        compartment: None,
        eligible: Some(eligible.iter().map(|name| (*name).to_owned()).collect()),
        turn: None,
        prefer: Vec::new(),
    }
}

/// A gateway whose threads are the hub's ephemeral seats alone.
fn seats_world(accounts: Vec<pill_gateway::hub::AccountView>) -> (World, Arc<EphemeralSeats>) {
    let seats = Arc::new(EphemeralSeats::default());
    let wired = seats.clone();
    let world = World::start_with(MemoryHub::default(), accounts, |_| {}, move |hub| {
        let mut hub = hub.hub();
        hub.threads = wired;
        hub
    });
    (world, seats)
}

/// The namespaced tools as Codex Security sends them. The inner `"model"`
/// and `"stream"` keys are a tool's parameters, never the request's.
const TOOLS: &str = r#"[{"type":"namespace","name":"mcp__scanner","description":"The scanner's tools.","tools":[{"type":"function","name":"run_scan","description":"Scans a path.","strict":false,"parameters":{"type":"object","properties":{"model":{"type":"string","description":"The \"model\" the scan targets, not the request's."},"stream":{"type":"boolean"},"path":{"type":"string"}},"required":["path"],"additionalProperties":false}}]},{"type":"custom","name":"apply_patch","description":"Applies a patch.","format":{"type":"grammar","syntax":"lark","definition":"start: \"*** Begin Patch\""}},{"type":"local_shell"}]"#;

/// A Codex Security request: streamed, with a model and a stream of its own
/// inside its tools and its input, and the top-level model last of all.
fn codex_security_body() -> String {
    codex_security_body_for(MODEL)
}

fn codex_security_body_for(model: &str) -> String {
    format!(
        r#"{{"instructions":"You review code for security issues.","input":[{{"type":"message","role":"user","content":[{{"type":"input_text","text":"{{\"model\":\"not-this-one\"}}"}}]}},{{"type":"function_call_output","call_id":"c0","output":"{{\"model\":\"nor-this\"}}"}}],"tools":{TOOLS},"tool_choice":"auto","parallel_tool_calls":true,"reasoning":{{"effort":"high","summary":"auto"}},"store":false,"stream":true,"include":["reasoning.encrypted_content"],"model":"{model}"}}"#
    )
}

/// The provider's streamed answer: opened (echoing the namespaced tools),
/// a namespaced tool call, its arguments, and the end with its usage.
fn namespaced_stream() -> Vec<Step> {
    vec![
        Step::Head(200, event_stream()),
        Step::Piece(event(
            "response.created",
            &format!(r#"{{"type":"response.created","sequence_number":0,"response":{{"id":"resp_ns1","object":"response","status":"in_progress","output":[],"tools":{TOOLS}}}}}"#),
        )),
        Step::Piece(event(
            "response.output_item.added",
            r#"{"type":"response.output_item.added","sequence_number":1,"output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","namespace":"mcp__scanner","name":"run_scan","arguments":"","status":"in_progress"}}"#,
        )),
        Step::Piece(event(
            "response.function_call_arguments.delta",
            r#"{"type":"response.function_call_arguments.delta","sequence_number":2,"item_id":"fc_1","output_index":0,"delta":"{\"path\":\"src/\",\"model\":\"x\"}"}"#,
        )),
        Step::Piece(event(
            "response.completed",
            r#"{"type":"response.completed","sequence_number":3,"response":{"id":"resp_ns1","object":"response","status":"completed","output":[{"type":"function_call","id":"fc_1","call_id":"call_1","namespace":"mcp__scanner","name":"run_scan","arguments":"{\"path\":\"src/\",\"model\":\"x\"}","status":"completed"}],"usage":{"input_tokens":120,"input_tokens_details":{"cached_tokens":64},"output_tokens":18,"output_tokens_details":{"reasoning_tokens":6},"total_tokens":138}}}"#,
        )),
        Step::End,
    ]
}

fn sent(steps: &[Step]) -> Vec<u8> {
    steps
        .iter()
        .flat_map(|step| match step {
            Step::Piece(bytes) | Step::Whole(_, _, bytes) => bytes.clone(),
            _ => vec![],
        })
        .collect()
}

async fn ask_on_seat(addr: std::net::SocketAddr, body: &str) -> Reply {
    let bearer = format!("Bearer {SEAT_TOKEN}");
    let headers = [
        ("authorization", bearer.as_str()),
        ("content-type", "application/json"),
        ("accept", "text/event-stream"),
        ("originator", "codex_exec"),
    ];
    ask(addr, "POST", "/v1/responses", &headers, body.as_bytes()).await
}

#[test]
fn namespaced_tools_pass_through_untouched_and_only_the_top_level_model_is_renamed() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let (world, seats) = seats_world(vec![account("a", "responses", provider.addr)]);
    let seat = seats.open(SEAT_TOKEN, codex_seat(&["a"]));
    let body = codex_security_body();

    let reply = run(ask_on_seat(world.addr, &body));

    // The answer: the provider's events, byte for byte, in order.
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert!(!reply.broken);
    assert_eq!(reply.header("content-type"), Some("text/event-stream"));
    assert_eq!(reply.body(), sent(&namespaced_stream()));
    let text = reply.text();
    let order = ["response.created", "response.output_item.added", "response.function_call_arguments.delta", "response.completed"];
    let at: Vec<usize> = order.iter().map(|name| text.find(&format!("event: {name}\n")).unwrap_or(usize::MAX)).collect();
    assert!(at.windows(2).all(|w| w[0] < w[1]), "events out of order: {at:?}");

    // The request, as the provider saw it.
    let seen = &provider.seen()[0];
    assert_eq!((seen.method.as_str(), seen.path.as_str()), ("POST", "/v1/responses"));
    // The key: the account's credential, never the seat's token.
    let key = format!("Bearer {}", key_of("a"));
    assert_eq!(seen.header("authorization"), Some(key.as_str()));
    let seen_body = String::from_utf8(seen.body.clone()).unwrap();
    assert!(!seen_body.contains(SEAT_TOKEN), "the seat's token never reaches the provider");
    assert!(seen.headers.iter().all(|(_, value)| !value.contains(SEAT_TOKEN)), "nor in a header");
    // The body: the same bytes, but for the top-level model's name.
    let expected = body.replace(&format!(r#""model":"{MODEL}"}}"#), &format!(r#""model":"{MODEL}-at-a"}}"#));
    assert_ne!(expected, body, "the top-level model is renamed");
    assert_eq!(seen_body, expected);
    // The namespaced tools, exactly as sent, inner `model` and `stream` and all.
    assert!(seen_body.contains(&format!(r#""tools":{TOOLS}"#)));
    let parsed: serde_json::Value = serde_json::from_str(&seen_body).unwrap();
    let sent_tools: serde_json::Value = serde_json::from_str(TOOLS).unwrap();
    assert_eq!(parsed["tools"], sent_tools);
    assert_eq!(parsed["tools"][0]["type"], "namespace");
    assert_eq!(parsed["tools"][0]["tools"][0]["parameters"]["properties"]["model"]["type"], "string");
    assert_eq!(parsed["model"], format!("{MODEL}-at-a"));
    assert_eq!(parsed["input"][0]["content"][0]["text"], r#"{"model":"not-this-one"}"#);
    assert_eq!(parsed["stream"], true);

    // What is recorded: the seat's job, its harness, the canonical usage.
    let record = &world.records(1)[0];
    assert_eq!(record.format.as_deref(), Some("responses"));
    assert!(record.streamed);
    assert_eq!(record.thread, Some(thread_id(77)));
    assert_eq!(record.harness.as_deref(), Some("codex-security"));
    assert_eq!(record.account.as_deref(), Some("a"));
    assert_eq!(record.model.as_deref(), Some(MODEL));
    assert_eq!(record.provider_msg_id.as_deref(), Some("resp_ns1"));
    assert_eq!((record.status, record.ended), (200, Ended::Done));
    assert_eq!(
        record.sizes,
        Sizes {
            input: Some(120),
            output: Some(18),
            cache_read: Some(64),
            cache_write: None,
            reasoning: Some(6),
            prompt: Some(120),
            ..Sizes::default()
        }
    );
    let tokens = pill_gateway::usage::tokens(Some("responses"), &record.sizes);
    assert_eq!((tokens.input, tokens.cache_read, tokens.output, tokens.reasoning, tokens.total()), (56, 64, 18, 6, 138));
    drop(seat);
}

#[test]
fn a_dropped_seat_s_token_is_refused_at_once() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let (world, seats) = seats_world(vec![account("a", "responses", provider.addr)]);
    let seat = seats.open(SEAT_TOKEN, codex_seat(&["a"]));
    let body = codex_security_body();
    run(async {
        assert_eq!(ask_on_seat(world.addr, &body).await.status, 200);
        drop(seat);
        let reply = ask_on_seat(world.addr, &body).await;
        assert_eq!(reply.status, 401, "{}", reply.text());
        assert_eq!(reply.header("x-should-retry"), Some("false"));
        let error = &reply.json()["error"];
        assert_eq!(error["type"], "authentication_error", "{}", reply.text());
        assert_eq!(error["code"], "unknown_token", "{}", reply.text());
    });
    assert_eq!(provider.seen().len(), 1, "nothing sent on a dropped seat");
}

/// The seat's reach is a wall: an account it does not name never serves
/// it, though that account serves the model.
#[test]
fn a_seat_is_served_by_the_accounts_of_its_reach_alone() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let (world, seats) = seats_world(vec![account("a", "responses", provider.addr)]);
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&["elsewhere"]));
    let reply = run(ask_on_seat(world.addr, &codex_security_body()));
    assert_eq!(reply.status, 403, "{}", reply.text());
    assert_eq!(reply.json()["error"]["type"], "permission_error", "{}", reply.text());
    assert!(provider.seen().is_empty(), "nothing sent outside the seat's reach");
}

/// Codex's remote compaction takes the same namespaced tools: sent on as
/// they are, the top-level model alone renamed.
#[test]
fn compaction_keeps_the_namespaced_tools_too() {
    let theirs = br#"{"id":"cmp_1","object":"response.compaction","output":[{"type":"compaction","encrypted_content":"e"}],"usage":{"input_tokens":40,"output_tokens":4,"total_tokens":44}}"#;
    let provider = Standin::start(move |_, _| vec![Step::Whole(200, json(), theirs.to_vec())]);
    let (world, seats) = seats_world(vec![account("a", "responses", provider.addr)]);
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&["a"]));
    let body = format!(r#"{{"model":"{MODEL}","input":[],"instructions":"x","tools":{TOOLS}}}"#);
    let bearer = format!("Bearer {SEAT_TOKEN}");
    let headers = [("authorization", bearer.as_str()), ("content-type", "application/json")];
    let reply = run(ask(world.addr, "POST", "/v1/responses/compact", &headers, body.as_bytes()));
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert_eq!(reply.body(), theirs);
    let seen = &provider.seen()[0];
    assert_eq!(seen.path, "/v1/responses/compact");
    let expected = body.replacen(&format!(r#""model":"{MODEL}""#), &format!(r#""model":"{MODEL}-at-a""#), 1);
    assert_eq!(String::from_utf8_lossy(&seen.body), expected);
}

/// The owner's anti-ban rule, at the gateway: a Codex Security seat that
/// asks for an Antigravity or Gemini model is refused before anything is
/// sent, even at a custom Responses key that lists the model and withholds
/// nothing; the same seat's Codex model is served.
#[test]
fn a_codex_security_seat_never_reaches_an_antigravity_or_gemini_model() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let mut custom = account("custom", "responses", provider.addr);
    for model in ["gemini-4-neon", "antigravity/test", "agy-fast", "google/gemma-4", "claude-opus-5-5"] {
        custom.models.insert(model.to_owned(), model.to_owned());
    }
    // Its own name for an innocent-looking model gives it away too.
    custom.models.insert("house-large".to_owned(), "google/gemini-3.1-pro".to_owned());
    custom.models.insert("house-small".to_owned(), "google/house-small".to_owned());
    assert!(custom.withheld.is_empty() && custom.harnesses.is_empty());
    let (world, seats) = seats_world(vec![custom]);
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&["custom"]));
    run(async {
        for model in ["gemini-4-neon", "antigravity/test", "agy-fast", "google/gemma-4", "claude-opus-5-5", "house-large", "house-small"] {
            let reply = ask_on_seat(world.addr, &codex_security_body_for(model)).await;
            assert_eq!(reply.status, 404, "{model}: {}", reply.text());
            assert_eq!(reply.header("x-pill-origin"), Some("gateway"), "{model}");
            assert_eq!(reply.json()["error"]["type"], "invalid_request_error", "{model}: {}", reply.text());
        }
        assert!(provider.seen().is_empty(), "nothing sent for an Antigravity or Gemini model");
        let reply = ask_on_seat(world.addr, &codex_security_body()).await;
        assert_eq!(reply.status, 200, "{}", reply.text());
    });
    assert_eq!(provider.seen().len(), 1);
    let listed = run(async {
        let bearer = format!("Bearer {SEAT_TOKEN}");
        ask(world.addr, "GET", "/v1/models", &[("authorization", bearer.as_str())], b"").await
    });
    let text = listed.text();
    assert_eq!(listed.status, 200, "{text}");
    for hidden in ["gemini-4-neon", "antigravity/test", "agy-fast", "google/gemma-4", "claude-opus-5-5", "house-large", "house-small"] {
        assert!(!text.contains(hidden), "{hidden} listed to Codex Security: {text}");
    }
    assert!(text.contains(MODEL), "{text}");
}

/// An Antigravity account, or one speaking Gemini's format, never serves a
/// Codex Security seat, even a Codex model it lists, even where the seat's
/// reach names it.
#[test]
fn an_antigravity_account_never_serves_codex_security() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let mut agy = account("agy", "responses", provider.addr);
    agy.provider = "google-antigravity".into();
    let view = account(pill_proto::api::PILL_ROUTER_GATEWAY_ANTIGRAVITY, "responses", provider.addr);
    let (world, seats) = seats_world(vec![agy, view]);
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&["agy", pill_proto::api::PILL_ROUTER_GATEWAY_ANTIGRAVITY]));
    let reply = run(ask_on_seat(world.addr, &codex_security_body()));
    assert_eq!(reply.status, 404, "{}", reply.text());
    assert!(provider.seen().is_empty(), "nothing sent to an Antigravity account");
}

/// An API provider the hub put Codex Security on by name (its `harnesses`
/// worked out, Codex Security's alone) serves it; one put on another
/// harness alone does not, and nothing is sent to it.
#[test]
fn a_provider_put_on_codex_security_by_name_serves_it_and_another_harness_s_does_not() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let mut ours = account("ours", "responses", provider.addr);
    ours.harnesses = vec!["Codex Security".into()];
    ours.only_harnesses = true;
    let mut theirs = account("theirs", "responses", provider.addr);
    theirs.harnesses = vec!["opencode".into()];
    theirs.only_harnesses = true;
    let (world, seats) = seats_world(vec![theirs, ours]);
    {
        let _seat = seats.open(SEAT_TOKEN, codex_seat(&["theirs"]));
        let reply = run(ask_on_seat(world.addr, &codex_security_body()));
        assert_ne!(reply.status, 200, "{}", reply.text());
        assert!(provider.seen().is_empty(), "nothing sent to another harness's provider");
    }
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&["ours", "theirs"]));
    let reply = run(ask_on_seat(world.addr, &codex_security_body()));
    assert_eq!(reply.status, 200, "{}", reply.text());
    let seen = provider.seen();
    assert_eq!(seen.len(), 1);
    assert!(String::from_utf8_lossy(&seen[0].body).contains(&format!(r#""model":"{MODEL}-at-ours""#)), "served by its own provider");
}

/// Review 1's P1-1, end to end: a Codex Security seat whose only account is
/// one the hub put Codex on alone (pill-router's Codex view among them) is
/// served nothing, even a GPT model the account lists with nothing
/// withheld; and nothing is sent to it.
#[test]
fn an_account_put_on_codex_alone_never_serves_codex_security() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let mut codex_view = account(pill_proto::api::PILL_ROUTER_GATEWAY_OPENAI_RESPONSES, "responses", provider.addr);
    codex_view.harnesses = vec!["codex".into()];
    codex_view.only_harnesses = true;
    codex_view.billed_by_use = false;
    assert!(codex_view.withheld.is_empty());
    let (world, seats) = seats_world(vec![codex_view]);
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&[pill_proto::api::PILL_ROUTER_GATEWAY_OPENAI_RESPONSES]));
    let reply = run(ask_on_seat(world.addr, &codex_security_body()));
    assert_eq!(reply.status, 404, "{}", reply.text());
    assert_eq!(reply.header("x-pill-origin"), Some("gateway"));
    assert!(provider.seen().is_empty(), "nothing sent to Codex's account");
    let listed = run(async {
        let bearer = format!("Bearer {SEAT_TOKEN}");
        ask(world.addr, "GET", "/v1/models", &[("authorization", bearer.as_str())], b"").await
    });
    assert_eq!(listed.status, 200, "{}", listed.text());
    assert!(!listed.text().contains(MODEL), "Codex's models are not listed to Codex Security: {}", listed.text());
}

/// Review 1's P2-3, end to end: Codex Security speaks the Responses API
/// alone, so a chat completion on its seat is refused at the gateway, even
/// at an OpenAI-compatible key that serves chat completions beside
/// `/v1/responses`; nothing is sent upstream.
#[test]
fn a_codex_security_seat_is_refused_chat_completions() {
    let provider = Standin::start(|_, _| namespaced_stream());
    let (world, seats) = seats_world(vec![account("a", "responses", provider.addr)]);
    let _seat = seats.open(SEAT_TOKEN, codex_seat(&["a"]));
    let body = format!(r#"{{"model":"{MODEL}","messages":[{{"role":"user","content":"hi"}}],"stream":false}}"#);
    let bearer = format!("Bearer {SEAT_TOKEN}");
    let headers = [("authorization", bearer.as_str()), ("content-type", "application/json")];
    let reply = run(ask(world.addr, "POST", "/v1/chat/completions", &headers, body.as_bytes()));
    assert_eq!(reply.status, 404, "{}", reply.text());
    assert_eq!(reply.header("x-pill-origin"), Some("gateway"));
    assert!(provider.seen().is_empty(), "no chat completion sent for Codex Security");
    // The same seat's Responses request is served.
    let reply = run(ask_on_seat(world.addr, &codex_security_body()));
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert_eq!(provider.seen().len(), 1);
}
