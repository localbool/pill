//! Two formats in, the same formats out: streamed and whole, the model
//! list, what the gateway changes in a request (the key and the model's
//! name, nothing else), and what it records (never the text).

mod common;

use std::collections::BTreeMap;

use common::*;
use pill_gateway::hub::{Ended, KeyIn, RequestRecord, Sizes, Why};
use pill_proto::ThreadId;

/// Everything the stand-in sent for one script, as one run of bytes.
fn sent(steps: &[Step]) -> Vec<u8> {
    steps
        .iter()
        .flat_map(|step| match step {
            Step::Piece(bytes) | Step::Whole(_, _, bytes) => bytes.clone(),
            _ => vec![],
        })
        .collect()
}

/// A request is recorded with the turn its thread's seat says the record
/// has open (Token Efficiency Fix 1, N4: so its usage is kept with why that
/// turn woke), and with none where the seat says none.
#[test]
fn a_request_is_recorded_with_the_turn_its_seat_says_is_open() {
    let provider = Standin::start(|_, _| messages_whole());
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let turn: pill_proto::TurnId = pill_proto::IdGen::new().id(7);
    let seat = |n: u32, turn: Option<pill_proto::TurnId>| pill_gateway::hub::Seat { thread: thread_id(n), role: None, project: None, harness: None, root: None, compartment: None, eligible: None, turn, prefer: Vec::new() };
    world.hub.threads.start_seat("token-in-a-turn", seat(1, Some(turn.clone())));
    world.hub.threads.start_seat("token-with-no-turn-said", seat(2, None));
    let body = messages_body(MODEL, false);
    for token in ["token-in-a-turn", "token-with-no-turn-said"] {
        let bearer = format!("Bearer {token}");
        let reply = run(ask(world.addr, "POST", "/v1/messages", &[("authorization", bearer.as_str()), ("content-type", "application/json")], body.as_bytes()));
        assert_eq!(reply.status, 200, "{token}");
    }
    let records = world.records(2);
    let of = |n: u32| records.iter().find(|record| record.thread == Some(thread_id(n))).expect("its record");
    assert_eq!(of(1).turn, Some(turn.to_string()));
    assert_eq!(of(2).turn, None);
}

#[test]
fn a_streamed_messages_answer_is_passed_on_unchanged_and_its_sizes_recorded() {
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let body = messages_body(MODEL, true);
    let bearer = format!("Bearer {token}");
    let headers = [
        ("authorization", bearer.as_str()),
        ("content-type", "application/json"),
        ("user-agent", "some-caller/1.2"),
        ("x-caller-header", "kept as sent"),
        ("accept-encoding", "gzip, br"),
    ];
    let reply = run(ask(
        world.addr,
        "POST",
        "/v1/messages?beta=true",
        &headers,
        body.as_bytes(),
    ));

    // The answer: the provider's bytes, the provider's content type.
    assert_eq!(reply.status, 200);
    assert!(!reply.broken);
    assert_eq!(reply.body(), sent(&messages_stream()));
    assert_eq!(reply.header("content-type"), Some("text/event-stream"));
    assert!(
        reply.pieces.len() >= 2,
        "a streamed answer arrived as one piece"
    );

    // The request, as the provider saw it: the path and its query as sent,
    let seen = &provider.seen()[0];
    assert_eq!(
        (seen.method.as_str(), seen.path.as_str()),
        ("POST", "/v1/messages?beta=true")
    );
    // the caller's own headers as sent,
    assert_eq!(seen.header("user-agent"), Some("some-caller/1.2"));
    assert_eq!(seen.header("x-caller-header"), Some("kept as sent"));
    assert_eq!(seen.header("content-type"), Some("application/json"));
    // the account's key where this format takes it, and the thread's token nowhere,
    assert_eq!(seen.header("x-api-key"), Some(key_of("a").as_str()));
    assert_eq!(seen.header("authorization"), None);
    // the answer asked for as it is, so that its sizes can be read,
    assert_eq!(seen.header("accept-encoding"), Some("identity"));
    // and the body byte for byte, but for the model's name at that account.
    let expected = body.replace("\"small-one\"", "\"small-one-at-a\"");
    assert_eq!(String::from_utf8_lossy(&seen.body), expected);

    let record = &world.records(1)[0];
    assert_eq!(record.format.as_deref(), Some("messages"));
    // The provider's id for its answer: the key the usage store keeps it by.
    assert_eq!(record.provider_msg_id.as_deref(), Some("m1"));
    assert!(record.streamed);
    assert_eq!(record.thread, Some(thread_id(1)));
    assert_eq!(record.account.as_deref(), Some("a"));
    assert_eq!(record.model.as_deref(), Some(MODEL));
    assert_eq!(
        record.sizes,
        Sizes {
            input: Some(12),
            output: Some(9),
            cache_read: Some(4),
            cache_write: None,
            reasoning: None,
            prompt: Some(16),
            ..Sizes::default()
        }
    );
    assert_eq!(record.bytes_in, body.len() as u64);
    assert_eq!(record.bytes_out, reply.body().len() as u64);
    assert_eq!(
        (record.status, record.ended, record.attempts),
        (200, Ended::Done, 1)
    );
    assert!(record.first_byte_ms.is_some() && record.total_ms >= record.first_byte_ms.unwrap());
}

#[test]
fn a_whole_messages_answer_is_passed_on_unchanged_and_its_sizes_recorded() {
    let provider = Standin::start(|_, _| messages_whole());
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, false));
    assert_eq!(reply.status, 200);
    let theirs = sent(&messages_whole());
    assert_eq!(reply.body(), theirs);
    assert_eq!(reply.header("content-type"), Some("application/json"));
    assert_eq!(
        reply.header("content-length"),
        Some(theirs.len().to_string().as_str())
    );
    let record = &world.records(1)[0];
    assert!(!record.streamed);
    assert_eq!(
        (record.sizes.input, record.sizes.output),
        (Some(12), Some(9))
    );
}

#[test]
fn a_streamed_responses_answer_is_passed_on_unchanged_and_its_sizes_recorded() {
    let provider = Standin::start(|_, _| responses_stream());
    let world = World::start(vec![account("a", "responses", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_responses(world.addr, &token, true));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body(), sent(&responses_stream()));

    let seen = &provider.seen()[0];
    assert_eq!(seen.path, "/v1/responses");
    // This format takes its key as a bearer.
    let key = format!("Bearer {}", key_of("a"));
    assert_eq!(seen.header("authorization"), Some(key.as_str()));
    assert!(String::from_utf8_lossy(&seen.body).contains("\"model\":\"small-one-at-a\""));

    let record = &world.records(1)[0];
    assert_eq!(record.format.as_deref(), Some("responses"));
    assert_eq!(record.provider_msg_id.as_deref(), Some("r1"));
    assert!(record.streamed);
    assert_eq!(
        record.sizes,
        Sizes {
            input: Some(20),
            output: Some(7),
            cache_read: Some(8),
            cache_write: None,
            reasoning: Some(3),
            prompt: Some(20),
            ..Sizes::default()
        }
    );
}

#[test]
fn a_whole_responses_answer_is_passed_on_unchanged_and_its_sizes_recorded() {
    let theirs = br#"{"id":"r1","object":"response","output":[{"type":"message","content":[{"type":"output_text","text":"an answer that is nobody's business"}]}],"usage":{"input_tokens":20,"input_tokens_details":{"cached_tokens":0},"output_tokens":7,"output_tokens_details":{"reasoning_tokens":0},"total_tokens":27},"user":null}"#;
    let provider = Standin::start(move |_, _| vec![Step::Whole(200, json(), theirs.to_vec())]);
    let world = World::start(vec![account("a", "responses", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = run(ask_responses(world.addr, &token, false));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body(), theirs);
    let record = &world.records(1)[0];
    assert!(!record.streamed);
    assert_eq!(
        record.sizes,
        Sizes {
            input: Some(20),
            output: Some(7),
            cache_read: Some(0),
            cache_write: None,
            reasoning: Some(0),
            prompt: Some(20),
            ..Sizes::default()
        }
    );
}

#[test]
fn a_request_that_does_not_say_stream_is_sent_on_as_it_is() {
    // Neither format streams unless asked to. The gateway adds nothing.
    let provider = Standin::start(|_, _| messages_whole());
    let mut same_name = account("a", "messages", provider.addr);
    same_name.models = BTreeMap::from([(MODEL.to_string(), MODEL.to_string())]);
    let world = World::start(vec![same_name], |_| {});
    let token = world.thread(1);
    let body = format!(
        r#"{{ "messages" : [ {{"role":"user","content":"1.0 é \"quoted\""}} ],  "model":"{MODEL}", "max_tokens": 1e2 }}"#
    );
    let bearer = format!("Bearer {token}");
    let reply = run(ask(
        world.addr,
        "POST",
        "/v1/messages",
        &[("authorization", bearer.as_str())],
        body.as_bytes(),
    ));
    assert_eq!(reply.status, 200);
    // The account calls the model by the same name: not one byte differs.
    assert_eq!(String::from_utf8_lossy(&provider.seen()[0].body), body);
    assert!(!world.records(1)[0].streamed);
}

#[test]
fn a_side_request_of_a_format_goes_the_same_way() {
    let provider =
        Standin::start(|_, _| vec![Step::Whole(200, json(), br#"{"input_tokens":41}"#.to_vec())]);
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    let bearer = format!("Bearer {token}");
    let body = messages_body(MODEL, true);
    let reply = run(ask(
        world.addr,
        "POST",
        "/v1/messages/count_tokens",
        &[("authorization", bearer.as_str())],
        body.as_bytes(),
    ));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body(), br#"{"input_tokens":41}"#);
    assert_eq!(provider.seen()[0].path, "/v1/messages/count_tokens");
    // It is answered whole whatever its `stream` says.
    assert!(!world.records(1)[0].streamed);
}

/// A caller that does not know its model takes adaptive thinking alone asks
/// for a budget: made what the model takes, by its name at the account, on
/// both paths of the format, the beta that went with the budget gone.
#[test]
fn a_thinking_budget_goes_out_as_the_model_there_takes_it() {
    let provider = Standin::start(|_, _| messages_whole());
    let named = |there: &str| {
        let mut a = account("a", "messages", provider.addr);
        a.models = BTreeMap::from([("house-large".to_string(), there.to_string())]);
        a
    };
    let body = r#"{"model":"house-large","max_tokens":32000,"temperature":1,"thinking":{"type":"enabled","budget_tokens":16000,"display":"summarized"},"tools":[{"name":"t","input_schema":{"type":"object","properties":{"b":{},"a":{}}}}],"messages":[{"role":"user","content":"hi"}]}"#;
    let betas = "interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14";
    let mut asked = 0;
    for there in ["anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6", "claude-opus-4-7", "claude-opus-4-6", "claude-mythos-preview", "glm-5"] {
        let world = World::start(vec![named(there)], |_| {});
        let bearer = format!("Bearer {}", world.thread(1));
        for path in ["/v1/messages", "/v1/messages/count_tokens"] {
            let headers = [("authorization", bearer.as_str()), ("content-type", "application/json"), ("anthropic-beta", betas)];
            let reply = run(ask(world.addr, "POST", path, &headers, body.as_bytes()));
            assert_eq!(reply.status, 200, "{there} {path}: {}", reply.text());
            let seen = &provider.seen()[asked];
            asked += 1;
            let renamed = body.replace("house-large", there);
            let (want, beta) = if ["claude-opus-4-6", "claude-mythos-preview", "glm-5"].contains(&there) {
                (renamed, betas)
            } else {
                let want = renamed.replace(r#""temperature":1,"#, "").replace(
                    r#"{"type":"enabled","budget_tokens":16000,"display":"summarized"}"#,
                    r#"{"display":"summarized","type":"adaptive"},"output_config":{"effort":"high"}"#,
                );
                (want, "fine-grained-tool-streaming-2025-05-14")
            };
            assert_eq!(seen.path, path);
            assert_eq!(String::from_utf8_lossy(&seen.body), want, "{there} {path}");
            assert_eq!(seen.header("content-length"), Some(want.len().to_string().as_str()), "{there} {path}");
            assert_eq!(seen.header("anthropic-beta"), Some(beta), "{there} {path}");
        }
    }
}

/// Codex's standalone web search (`POST /v1/alpha/search`): a side
/// request of the `responses` format, sent on to a `responses` account
/// alone with the model renamed and the key put in, answered whole.
#[test]
fn codex_web_search_goes_to_a_responses_account_and_is_answered_whole() {
    // Its `output` is the search's text, not a response's items.
    let theirs = br#"{"output":"a finding that is nobody's business","encrypted_output":"opaque","results":[{"url":"https://example.test/a","title":"a"}]}"#;
    let in_messages = Standin::start(|_, _| messages_whole());
    let in_chat = Standin::start(|_, _| messages_whole());
    let in_responses = Standin::start(move |_, _| vec![Step::Whole(200, json(), theirs.to_vec())]);
    let mut at_v1 = account("b", "responses", in_responses.addr);
    // Providers write their base with its version: it is not given twice.
    at_v1.address = format!("http://{}/v1", in_responses.addr);
    let world = World::start(vec![account("a", "messages", in_messages.addr), at_v1, account("c", "chat", in_chat.addr)], |_| {});
    let token = world.thread(1);
    let bearer = format!("Bearer {token}");
    let auth = [("authorization", bearer.as_str()), ("content-type", "application/json")];
    for (n, stream) in [false, true].into_iter().enumerate() {
        let body = format!(
            r#"{{"id":"ws_1","model":"{MODEL}","reasoning":{{"effort":"low"}},"input":[{{"role":"user","content":"a question that is nobody's business"}}],"commands":[{{"type":"search","query":"pill"}}],"settings":{{"search_context_size":"medium"}},"max_output_tokens":2048,"stream":{stream}}}"#
        );
        let reply = run(ask(world.addr, "POST", "/v1/alpha/search", &auth, body.as_bytes()));
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert_eq!(reply.body(), theirs);

        let seen = &in_responses.seen()[n];
        assert_eq!(seen.method, "POST");
        assert_eq!(seen.path, "/v1/alpha/search");
        let key = format!("Bearer {}", key_of("b"));
        assert_eq!(seen.header("authorization"), Some(key.as_str()));
        assert!(seen.headers.iter().all(|(_, v)| !v.contains(&token)), "the caller's token went on");
        let sent: serde_json::Value = serde_json::from_slice(&seen.body).unwrap();
        assert_eq!(sent["model"], format!("{MODEL}-at-b"));
        assert_eq!(sent["commands"][0]["query"], "pill");
        assert_eq!(sent["max_output_tokens"], 2048);
    }
    assert!(in_messages.seen().is_empty());
    assert!(in_chat.seen().is_empty());
    // Answered whole whatever its `stream` says, with no usage and no
    // message id to read.
    let records = world.records(2);
    for record in &records {
        assert!(!record.streamed);
        assert_eq!(record.sizes, Sizes::default());
        assert!(record.provider_msg_id.is_none());
    }

    // Only that path, and only posted.
    run(async {
        for (method, path) in [("GET", "/v1/alpha/search"), ("POST", "/v1/alpha/search/extra")] {
            let body = if method == "POST" { br#"{"model":"small-one"}"#.as_slice() } else { b"".as_slice() };
            let reply = ask(world.addr, method, path, &auth, body).await;
            assert_eq!(reply.status, 404, "{method} {path}");
            assert_eq!(reply.header("x-pill-origin"), Some("gateway"), "{method} {path}");
            assert_eq!(reply.json()["error"]["code"], "no_such_path", "{method} {path}");
        }
    });
    assert_eq!(in_responses.seen().len(), 2);
    assert!(in_messages.seen().is_empty());
    assert!(in_chat.seen().is_empty());
}

/// What Codex's standalone web search answers is passed on as it came and
/// held against no account: a refusal signs nothing out, a "try later" or
/// out of credit locks nothing, a failure marks nothing down (it may still
/// go to another account), and the thread stays on the account its turns
/// are bound to, which serves its next turn at once.
#[test]
fn codex_web_search_answers_are_held_against_no_account() {
    use pill_gateway::hub::ModelState;
    use pill_proto::AccountState;
    use std::sync::atomic::{AtomicU16, Ordering};
    use std::sync::Arc;

    let status = Arc::new(AtomicU16::new(200));
    let script = |status: Arc<AtomicU16>| {
        move |seen: &Seen, _: usize| {
            if seen.path == "/v1/alpha/search" {
                let code = status.load(Ordering::SeqCst);
                let mut headers = json();
                if code == 429 {
                    headers.push(("retry-after", "600".into()));
                }
                vec![Step::Whole(code, headers, format!(r#"{{"error":{{"message":"search answered {code}"}}}}"#).into_bytes())]
            } else {
                vec![Step::Whole(200, json(), br#"{"id":"r1","object":"response","output":[],"usage":{"input_tokens":3,"output_tokens":1,"total_tokens":4}}"#.to_vec())]
            }
        }
    };
    let one = Standin::start(script(status.clone()));
    let two = Standin::start(script(status.clone()));
    let world = World::start(vec![account("a", "responses", one.addr), account("b", "responses", two.addr)], |_| {});
    let token = world.thread(1);
    let bearer = format!("Bearer {token}");
    let auth = [("authorization", bearer.as_str()), ("content-type", "application/json")];
    let search = format!(r#"{{"model":"{MODEL}","commands":[{{"type":"search","query":"pill"}}]}}"#);
    let turn = format!(r#"{{"model":"{MODEL}","input":"a question that is nobody's business"}}"#);
    let paths = |standin: &Standin| standin.seen().iter().map(|seen| seen.path.clone()).collect::<Vec<_>>();

    run(async {
        // A turn binds the thread to an account.
        assert_eq!(ask(world.addr, "POST", "/v1/responses", &auth, turn.as_bytes()).await.status, 200);
        let bound = world.hub.accounts.bindings()[0].account.clone();
        let (mine, other) = if bound == "a" { (&one, &two) } else { (&two, &one) };

        for code in [401u16, 402, 429] {
            status.store(code, Ordering::SeqCst);
            let reply = ask(world.addr, "POST", "/v1/alpha/search", &auth, search.as_bytes()).await;
            assert_eq!(reply.status, code, "{}", reply.text());
            assert_eq!(reply.header("x-pill-origin"), Some("provider"), "{code}");
            assert!(reply.text().contains(&format!("search answered {code}")), "{code}: {}", reply.text());
        }
        // Every refusal went to the bound account, once, and was not sent on.
        assert_eq!(paths(mine).iter().filter(|path| *path == "/v1/alpha/search").count(), 3);
        assert!(paths(other).is_empty(), "{:?}", paths(other));

        // Failures as often as would mark an account down: each may go to
        // the other account, and the last one's answer is passed on.
        status.store(500, Ordering::SeqCst);
        for _ in 0..3 {
            let reply = ask(world.addr, "POST", "/v1/alpha/search", &auth, search.as_bytes()).await;
            assert_eq!(reply.status, 500, "{}", reply.text());
            assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        }
        assert!(paths(other).iter().any(|path| path == "/v1/alpha/search"), "a failure went to no other account");

        // The next turn goes at once to the account the thread is bound to.
        status.store(200, Ordering::SeqCst);
        let before = paths(mine).len();
        let reply = ask(world.addr, "POST", "/v1/responses", &auth, turn.as_bytes()).await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert_eq!(paths(mine).len(), before + 1);
        assert_eq!(paths(mine).last().map(String::as_str), Some("/v1/responses"));
        assert!(paths(other).iter().all(|path| path == "/v1/alpha/search"));

        world.gateway.flush();
        assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::Up));
        let bindings = world.hub.accounts.bindings();
        assert_eq!(bindings.len(), 1, "the thread was bound again: {bindings:?}");
        assert_eq!(bindings[0].account, bound);
    });
    assert!(world.hub.accounts.learnings().is_empty(), "{:?}", world.hub.accounts.learnings());
    for name in ["a", "b"] {
        let account = world.hub.accounts.get(name).unwrap();
        assert_eq!(account.state, AccountState::Ok, "{name}");
        assert!(account.locks.is_empty(), "{name}: {:?}", account.locks);
    }
}

#[test]
fn an_account_can_say_how_it_takes_its_key() {
    let provider = Standin::start(|_, _| messages_whole());
    let mut as_bearer = account("a", "messages", provider.addr);
    as_bearer.key_in = Some(KeyIn::Bearer);
    let world = World::start(vec![as_bearer], |_| {});
    let token = world.thread(1);
    // The caller put its token in the other header.
    let body = messages_body(MODEL, false);
    let reply = run(ask(
        world.addr,
        "POST",
        "/v1/messages",
        &[("x-api-key", token.as_str())],
        body.as_bytes(),
    ));
    assert_eq!(reply.status, 200);
    let seen = &provider.seen()[0];
    let key = format!("Bearer {}", key_of("a"));
    assert_eq!(seen.header("authorization"), Some(key.as_str()));
    assert_eq!(seen.header("x-api-key"), None);
}

#[test]
fn a_request_goes_only_to_an_account_that_speaks_its_format() {
    // Two accounts list the same model, each at an address that speaks one
    // format.
    let in_messages = Standin::start(|_, _| messages_whole());
    let in_responses = Standin::start(|_, _| responses_stream());
    let world = World::start(
        vec![
            account("a", "messages", in_messages.addr),
            account("b", "responses", in_responses.addr),
        ],
        |_| {},
    );
    let (one, two) = (world.thread(1), world.thread(2));
    run(async {
        assert_eq!(ask_responses(world.addr, &one, true).await.status, 200);
        assert_eq!(ask_messages(world.addr, &two, false).await.status, 200);
    });
    assert_eq!(in_responses.seen().len(), 1);
    assert_eq!(in_responses.seen()[0].path, "/v1/responses");
    assert_eq!(in_messages.seen().len(), 1);
    assert_eq!(in_messages.seen()[0].path, "/v1/messages");

    // Where no account speaks the request's format, the model is not
    // served, and the answer says so.
    let only = World::start(vec![account("a", "messages", in_messages.addr)], |_| {});
    let token = only.thread(1);
    let reply = run(ask_responses(only.addr, &token, true));
    assert_eq!(reply.status, 404);
    assert_eq!(reply.header("x-pill-origin"), Some("gateway"));
    assert!(
        reply.text().contains("speaks `responses`"),
        "{}",
        reply.text()
    );
    assert_eq!(in_messages.seen().len(), 1);
}

#[test]
fn a_thread_whose_harness_changed_is_bound_again_once_and_nothing_moves_it_back() {
    // Two accounts list the same model, each at an address that speaks one
    // format. A thread starts in a harness that speaks the first.
    let in_messages = Standin::start(|_, _| messages_whole());
    let in_responses = Standin::start(|_, _| responses_stream());
    let world = World::start(
        vec![
            account("a", "messages", in_messages.addr),
            account("b", "responses", in_responses.addr),
        ],
        |_| {},
    );
    let token = world.thread(1);
    run(async {
        for _ in 0..2 {
            assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);
        }
    });
    let bindings = world.hub.accounts.bindings();
    assert_eq!(bindings.len(), 1);
    assert_eq!(
        (bindings[0].account.as_str(), &bindings[0].from),
        ("a", &None)
    );

    // A fallback put the thread in another harness: its requests now come
    // in the other format. It is bound again, once, and the move says why.
    run(async {
        for _ in 0..4 {
            assert_eq!(ask_responses(world.addr, &token, true).await.status, 200);
        }
    });
    let bindings = world.hub.accounts.bindings();
    assert_eq!(bindings.len(), 2, "{bindings:?}");
    let moved = &bindings[1];
    assert_eq!(moved.thread, thread_id(1));
    assert_eq!(moved.account, "b");
    assert_eq!(moved.from.as_deref(), Some("a"));
    assert_eq!(moved.why, Why::Format);
    assert_eq!(
        world
            .hub
            .accounts
            .bound_now()
            .get(&thread_id(1))
            .map(String::as_str),
        Some("b")
    );
    assert_eq!(in_messages.seen().len(), 2);
    assert_eq!(in_responses.seen().len(), 4);

    // The request that moved it says where from, and no later one does.
    let records = world.records(6);
    assert_eq!(records.len(), 6);
    let moved: Vec<&RequestRecord> = records.iter().filter(|r| r.moved_from.is_some()).collect();
    assert_eq!(moved.len(), 1, "{records:?}");
    assert_eq!(moved[0].moved_from.as_deref(), Some("a"));
    assert_eq!(moved[0].account.as_deref(), Some("b"));
    assert!(records.iter().all(|r| r.attempts == 1 && r.status == 200));
}

/// A streamed answer whose stream is never closed: every piece but the
/// last `leave_out`, then nothing.
fn never_closed(mut answer: Vec<Step>, leave_out: usize) -> Vec<Step> {
    assert!(matches!(answer.pop(), Some(Step::End)));
    answer.truncate(answer.len() - leave_out);
    answer.push(Step::Hang);
    answer
}

/// The same answer with no names on its events, as some addresses send it.
fn unnamed(answer: Vec<Step>) -> Vec<Step> {
    answer
        .into_iter()
        .map(|step| match step {
            Step::Piece(bytes) => {
                let text = String::from_utf8(bytes).unwrap();
                let data = text.split_once('\n').unwrap().1;
                assert!(data.starts_with("data: "));
                Step::Piece(data.as_bytes().to_vec())
            }
            other => other,
        })
        .collect()
}

#[test]
fn a_harness_that_hangs_up_after_the_event_that_ends_an_answer_is_recorded_as_done() {
    // The provider sends the whole answer and does not close its stream.
    // Request by request: both formats, then the second with no names on
    // its events.
    let messages = Standin::start(|_, _| never_closed(messages_stream(), 0));
    let responses = Standin::start(|_, n| match n {
        0 => never_closed(responses_stream(), 0),
        _ => never_closed(unnamed(responses_stream()), 0),
    });
    let world = World::start(
        vec![
            account("a", "messages", messages.addr),
            account("b", "responses", responses.addr),
        ],
        |_| {},
    );
    let (one, two) = (world.thread(1), world.thread(2));
    let responses_body = format!(r#"{{"model":"{MODEL}","stream":true,"input":"a question"}}"#);
    run(async {
        let asks = [
            (
                "/v1/messages",
                &one,
                messages_body(MODEL, true),
                "message_stop",
            ),
            (
                "/v1/responses",
                &two,
                responses_body.clone(),
                "response.completed",
            ),
            (
                "/v1/responses",
                &two,
                responses_body.clone(),
                "response.completed",
            ),
        ];
        for (n, (path, token, body, mark)) in asks.into_iter().enumerate() {
            // The mark is in the last event's data, which ends with a
            // blank line: read to there, and hang up.
            let mark = format!("\"type\":\"{mark}\"");
            let (got, came) = hang_up_after(world.addr, path, token, &body, &mark, 3_000).await;
            assert!(came, "request {n}: {got}");
            // The gateway lets go of the provider's connection.
            let provider = if n == 0 { &messages } else { &responses };
            let let_go = if n == 2 { 2 } else { 1 };
            assert!(
                within(2_000, || provider.left().len() == let_go).await,
                "request {n}"
            );
        }
    });
    let records = world.records(3);
    assert_eq!(records.len(), 3);
    for record in &records {
        assert_eq!(record.ended, Ended::Done, "{record:?}");
        assert_eq!(record.status, 200);
        assert!(record.streamed);
        assert!(record.sizes.output.is_some(), "{record:?}");
    }
}

/// Keep-alives the gateway sends of its own during a silence are counted as
/// held and as passed like the provider's bytes: what it holds never wraps
/// around, and a caller that hangs up after the last event has still had
/// the whole answer.
#[test]
fn keep_alives_are_counted_in_and_out_and_a_hang_up_after_them_is_done() {
    use pill_gateway::format::Format;
    let provider = Standin::start(|_, _| {
        let mut answer = never_closed(messages_stream(), 0);
        // Silent after the first text, long enough for a few keep-alives.
        // (Before it, the opening is held back until it says something.)
        answer.insert(3, Step::Sleep(450));
        answer
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        c.waits.keep_alive_ms = 100
    });
    let token = world.thread(1);
    run(async {
        let mark = "\"type\":\"message_stop\"";
        let (got, came) =
            hang_up_after(world.addr, "/v1/messages", &token, &messages_body(MODEL, true), mark, 3_000)
                .await;
        assert!(came, "{got}");
        let filler = String::from_utf8_lossy(pill_gateway::format::messages::Messages.keep_alive()).into_owned();
        assert!(got.matches(filler.as_str()).count() >= 2, "{got}");
        assert!(within(2_000, || world.gateway.snapshot().held_now == 0).await);
    });
    let most = world.gateway.snapshot().held_most;
    assert!(most < 64 * 1024, "held at most {most} bytes");
    let records = world.records(1);
    assert_eq!(records[0].ended, Ended::Done, "{:?}", records[0]);
}

#[test]
fn a_harness_that_hangs_up_before_the_event_that_ends_an_answer_is_recorded_as_having_left() {
    // The same answers, short of their last event.
    let messages = Standin::start(|_, _| never_closed(messages_stream(), 1));
    let responses = Standin::start(|_, n| match n {
        0 => never_closed(responses_stream(), 1),
        _ => never_closed(unnamed(responses_stream()), 1),
    });
    let world = World::start(
        vec![
            account("a", "messages", messages.addr),
            account("b", "responses", responses.addr),
        ],
        |_| {},
    );
    let (one, two) = (world.thread(1), world.thread(2));
    let responses_body = format!(r#"{{"model":"{MODEL}","stream":true,"input":"a question"}}"#);
    run(async {
        let asks = [
            (
                "/v1/messages",
                &one,
                messages_body(MODEL, true),
                "message_delta",
            ),
            (
                "/v1/responses",
                &two,
                responses_body.clone(),
                "response.output_text.delta",
            ),
            (
                "/v1/responses",
                &two,
                responses_body.clone(),
                "response.output_text.delta",
            ),
        ];
        for (n, (path, token, body, mark)) in asks.into_iter().enumerate() {
            let mark = format!("\"type\":\"{mark}\"");
            let (got, came) = hang_up_after(world.addr, path, token, &body, &mark, 3_000).await;
            assert!(came, "request {n}: {got}");
            let provider = if n == 0 { &messages } else { &responses };
            let let_go = if n == 2 { 2 } else { 1 };
            assert!(
                within(2_000, || provider.left().len() == let_go).await,
                "request {n}"
            );
        }
    });
    let records = world.records(3);
    assert_eq!(records.len(), 3);
    for record in &records {
        assert_eq!(record.ended, Ended::CallerLeft, "{record:?}");
        assert_eq!(record.status, 200);
    }
}

#[test]
fn the_model_list_names_every_model_some_account_serves() {
    let provider = Standin::start(|_, _| messages_whole());
    let mut other = account("b", "responses", provider.addr);
    other.models = BTreeMap::from([("large-one".to_string(), "large".to_string())]);
    let world = World::start(vec![account("a", "messages", provider.addr), other], |_| {});
    let token = world.thread(1);
    let bearer = format!("Bearer {token}");
    let reply = run(ask(
        world.addr,
        "GET",
        "/v1/models",
        &[("authorization", bearer.as_str())],
        b"",
    ));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.header("x-pill-origin"), Some("gateway"));
    let list = reply.json();
    let ids: Vec<&str> = list["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["large-one", "small-one"]);
    // One list that the callers of either format can read.
    assert_eq!(list["object"], "list");
    assert_eq!(list["data"][0]["object"], "model");
    assert_eq!(list["data"][0]["type"], "model");
    assert_eq!(list["has_more"], false);
    assert!(provider.seen().is_empty());
}

/// Muse Code's list, at the origin's root: the models served in OpenAI's
/// Responses API alone, in Muse's own shape (`metadata["muse-code"]` with a
/// release date and limits), behind the thread's token like `/v1/models`.
/// Meta's other routes there are refused as not served, never passed on.
#[test]
fn muse_code_is_listed_the_responses_models_alone_and_meta_routes_are_not_served() {
    use pill_proto::GatewayModelCaps;
    let provider = Standin::start(|_, _| messages_whole());
    let mut responses = account("b", "responses", provider.addr);
    responses.models = BTreeMap::from([("large-one".to_string(), "large".to_string())]);
    responses.model_caps = BTreeMap::from([(
        "large-one".to_string(),
        GatewayModelCaps { context_window: Some(400_000), max_output_tokens: Some(128_000), supports_reasoning: Some(true), supports_tools: Some(true), ..Default::default() },
    )]);
    let world = World::start(vec![account("a", "messages", provider.addr), responses], |_| {});
    let seat = pill_gateway::hub::Seat { thread: thread_id(1), role: None, project: None, harness: Some("Muse Code".into()), root: None, compartment: None, eligible: None, turn: None, prefer: Vec::new() };
    world.hub.threads.start_seat("token-of-muse", seat);
    let bearer = "Bearer token-of-muse";
    run(async {
        let reply = ask(world.addr, "GET", "/muse-code/models", &[("authorization", bearer), ("x-client-id", "tbh:serve")], b"").await;
        assert_eq!(reply.status, 200);
        assert_eq!(reply.header("x-pill-origin"), Some("gateway"));
        let list = reply.json();
        assert_eq!(list["object"], "list");
        let ids: Vec<&str> = list["data"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["large-one"], "never the Messages API's model: {list}");
        let muse = &list["data"][0]["metadata"]["muse-code"];
        assert_eq!(muse["release_date"], "2026-10-12");
        assert_eq!(muse["is_hidden"], false);
        assert_eq!(muse["limit"], serde_json::json!({ "context": 400_000, "output": 128_000 }));
        assert_eq!((muse["reasoning"].as_bool(), muse["tool_call"].as_bool()), (Some(true), Some(true)));

        // No token: nothing said, as on every path.
        let none = ask(world.addr, "GET", "/muse-code/models", &[], b"").await;
        assert_eq!(none.status, 401);

        // Meta's own product routes: not served, plainly.
        for (method, path) in [("POST", "/muse-code/search"), ("POST", "/muse-code/browser_open"), ("GET", "/muse-code/config"), ("POST", "/muse-code/models"), ("GET", "/muse-code/anything")] {
            let refused = ask(world.addr, method, path, &[("authorization", bearer)], b"{}").await;
            assert_eq!(refused.status, 501, "{method} {path}");
            assert_eq!(refused.header("x-pill-origin"), Some("gateway"));
            assert_eq!(refused.json()["error"]["code"], "not_served", "{method} {path}");
            assert!(refused.json()["error"]["message"].as_str().unwrap().contains("/muse-code/models"), "{method} {path}");
        }
    });
    assert!(provider.seen().is_empty(), "nothing went to a provider");
}

/// The list says what each model can do, as the hub knows it: from the
/// accounts the thread may use alone, its bound account's word first, and
/// nothing at all of a model nothing is known of.
#[test]
fn the_model_list_says_what_each_model_can_do_from_the_threads_accounts() {
    use pill_proto::GatewayModelCaps;
    let provider = Standin::start(|_, _| messages_whole());
    let mut a = account("a", "responses", provider.addr);
    a.models = BTreeMap::from([
        ("shared".to_string(), "shared".to_string()),
        ("lab/x".to_string(), "lab/x".to_string()),
    ]);
    a.model_caps = BTreeMap::from([(
        "shared".to_string(),
        GatewayModelCaps { context_window: Some(400_000), max_output_tokens: Some(128_000), supports_reasoning: Some(true), ..Default::default() },
    )]);
    let mut b = account("b", "responses", provider.addr);
    b.models = BTreeMap::from([("shared".to_string(), "shared".to_string())]);
    b.model_caps = BTreeMap::from([(
        "shared".to_string(),
        GatewayModelCaps { context_window: Some(200_000), supports_vision: Some(true), ..Default::default() },
    )]);
    let world = World::start(vec![a, b], |_| {});
    let list_for = |token: &str| {
        let bearer = format!("Bearer {token}");
        let reply = run(ask(world.addr, "GET", "/v1/models", &[("authorization", bearer.as_str())], b""));
        assert_eq!(reply.status, 200);
        let list = reply.json();
        let entry = |id: &str| list["data"].as_array().unwrap().iter().find(|m| m["id"] == id).cloned().unwrap();
        (entry("shared"), entry("lab/x"))
    };
    // Bound to `b`: its word first, `a`'s filling what it left unknown.
    let bound = world.thread(1);
    world.hub.accounts.restore(std::collections::HashMap::from([(thread_id(1), "b".to_string())]));
    let (shared, x) = list_for(&bound);
    assert_eq!(shared["context_window"], 200_000);
    assert_eq!(shared["max_output_tokens"], 128_000);
    assert_eq!(shared["supports_reasoning"], true);
    assert_eq!(shared["supports_vision"], true);
    assert_eq!(shared["input_modalities"], serde_json::json!(["text", "image"]));
    for field in ["context_window", "max_output_tokens", "supports_reasoning", "supports_vision", "supports_tools"] {
        assert!(x.get(field).is_none(), "nothing known of lab/x, nothing said: {field} in {x}");
    }
    // Free to use `a` alone: `b`'s word is not read.
    let seat = pill_gateway::hub::Seat {
        thread: thread_id(2),
        role: None,
        project: None,
        harness: Some("pi".into()),
        root: None,
        compartment: None,
        eligible: Some(vec!["a".into()]),
        turn: None,
        prefer: Vec::new(),
    };
    world.hub.threads.start_seat("token-of-thread-2", seat);
    let (shared, _) = list_for("token-of-thread-2");
    assert_eq!(shared["context_window"], 400_000);
    assert_eq!(shared["supports_reasoning"], true);
    assert!(shared.get("supports_vision").is_none(), "{shared}");
    assert!(provider.seen().is_empty());
}

#[test]
fn a_request_the_gateway_cannot_read_is_refused_by_the_gateway() {
    let provider = Standin::start(|_, _| messages_whole());
    let world = World::start(vec![account("a", "messages", provider.addr)], |c| {
        c.max_request_bytes = 2_000
    });
    let token = world.thread(1);
    let bearer = format!("Bearer {token}");
    let auth = [("authorization", bearer.as_str())];
    run(async {
        let not_json = ask(
            world.addr,
            "POST",
            "/v1/messages",
            &auth,
            b"model=small-one",
        )
        .await;
        assert_eq!(not_json.status, 400);
        assert_eq!(not_json.json()["error"]["code"], "bad_request");
        assert_eq!(not_json.json()["error"]["type"], "invalid_request_error");
        assert_eq!(not_json.header("x-pill-origin"), Some("gateway"));

        let no_model = ask(
            world.addr,
            "POST",
            "/v1/responses",
            &auth,
            br#"{"input":"hello"}"#,
        )
        .await;
        assert_eq!(no_model.status, 400);
        assert!(no_model.json()["error"]["message"]
            .as_str()
            .unwrap()
            .contains("names no model"));

        let large = format!(r#"{{"model":"{MODEL}","input":"{}"}}"#, "x".repeat(4_000));
        let too_large = ask(world.addr, "POST", "/v1/responses", &auth, large.as_bytes()).await;
        assert_eq!(too_large.status, 413);
        assert_eq!(too_large.json()["error"]["code"], "too_large");

        let no_path = ask(world.addr, "POST", "/v1/elsewhere", &auth, b"{}").await;
        assert_eq!(no_path.status, 404);
        assert_eq!(no_path.json()["error"]["code"], "no_such_path");
    });
    assert!(provider.seen().is_empty());
}

#[test]
fn nothing_of_the_text_is_recorded_and_no_secret_either() {
    // The question and the answers all hold the words "nobody's business".
    let theirs = br#"{"error":{"message":"this refusal is nobody's business either"}}"#;
    let provider = Standin::start(move |_, number| match number {
        0 => messages_stream(),
        1 => messages_whole(),
        _ => vec![Step::Whole(400, json(), theirs.to_vec())],
    });
    let world = World::start(vec![account("a", "messages", provider.addr)], |_| {});
    let token = world.thread(1);
    run(async {
        assert_eq!(ask_messages(world.addr, &token, true).await.status, 200);
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 200);
        assert_eq!(ask_messages(world.addr, &token, false).await.status, 400);
    });
    assert!(String::from_utf8_lossy(&provider.seen()[0].body).contains("nobody's business"));

    let records = world.records(3);
    assert_eq!(records.len(), 3);
    world.gateway.flush();
    let everything = format!(
        "{} {records:?} {:?} {:?} {:?} {:?} {:?}",
        serde_json::to_string(&records).unwrap(),
        world.hub.reports.states.lock().unwrap(),
        world.hub.reports.arriving.lock().unwrap(),
        world.hub.accounts.bindings(),
        world.hub.accounts.learnings(),
        world.gateway.snapshot(),
    );
    assert!(
        everything.contains(ThreadId::PREFIX),
        "nothing was recorded at all"
    );
    for never in ["nobody", "business", token.as_str(), key_of("a").as_str()] {
        assert!(!everything.contains(never), "`{never}` was recorded");
    }
}

/// A short streamed Chat Completions answer, its usage in a chunk of its
/// own after the finish (as a provider sends it when asked).
fn chat_stream() -> Vec<Step> {
    vec![
        Step::Head(200, event_stream()),
        Step::Piece(br#"data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"an answer"},"finish_reason":null}],"usage":null}

"#.to_vec()),
        Step::Piece(br#"data: {"id":"c1","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":20,"prompt_tokens_details":{"cached_tokens":8},"completion_tokens":7,"total_tokens":27}}

"#.to_vec()),
        Step::Piece(b"data: [DONE]\n\n".to_vec()),
        Step::End,
    ]
}

fn chat_body(stream_options: &str) -> String {
    format!(r#"{{"model":"{MODEL}","stream":true,"messages":[{{"role":"user","content":"a question"}}]{stream_options}}}"#)
}

fn ask_chat(world: &World, token: &str, body: &str) -> Reply {
    let bearer = format!("Bearer {token}");
    run(ask(world.addr, "POST", "/v1/chat/completions", &[("authorization", bearer.as_str())], body.as_bytes()))
}

/// The stream as the caller would have had it without the usage asked
/// for: every chunk but the usage-only one.
fn chat_stream_without_usage() -> Vec<u8> {
    let usage = &chat_stream()[2];
    let Step::Piece(usage) = usage else { unreachable!() };
    let whole = sent(&chat_stream());
    let at = whole.windows(usage.len()).position(|w| w == usage.as_slice()).unwrap();
    [&whole[..at], &whole[at + usage.len()..]].concat()
}

/// A streamed Chat Completions request that does not ask for its usage is
/// sent asking for it, every other byte as it came, and what the answer
/// used is recorded; the usage-only chunk the caller did not ask for is not
/// passed on.
#[test]
fn a_streamed_chat_request_is_asked_for_its_usage_and_its_sizes_recorded() {
    let provider = Standin::start(|_, _| chat_stream());
    let world = World::start(vec![account("a", "responses", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = ask_chat(&world, &token, &chat_body(""));
    assert_eq!(reply.status, 200);
    assert_eq!(String::from_utf8_lossy(&reply.body()), String::from_utf8_lossy(&chat_stream_without_usage()), "the stream the caller asked for");
    assert!(!String::from_utf8_lossy(&reply.body()).contains("\"choices\":[]"));
    let seen = &provider.seen()[0];
    assert_eq!(seen.path, "/v1/chat/completions");
    let renamed = chat_body(r#","stream_options":{"include_usage":true}"#).replace(&format!(r#""{MODEL}""#), &format!(r#""{MODEL}-at-a""#));
    assert_eq!(String::from_utf8_lossy(&seen.body), renamed);
    let record = &world.records(1)[0];
    assert_eq!(record.format.as_deref(), Some("chat"));
    assert_eq!((record.sizes.input, record.sizes.cache_read, record.sizes.output), (Some(20), Some(8), Some(7)));

    // One that says what it wants of its usage is sent as it is, and gets
    // the stream as the provider sent it: the usage it asked for included.
    for (n, options) in [r#","stream_options":{"include_usage":false}"#, r#","stream_options":{"include_usage":true}"#].into_iter().enumerate() {
        let asked = chat_body(options);
        let reply = ask_chat(&world, &token, &asked);
        assert_eq!(reply.status, 200);
        assert_eq!(reply.body(), sent(&chat_stream()), "{options}");
        assert_eq!(String::from_utf8_lossy(&provider.seen()[n + 1].body), asked.replace(&format!(r#""{MODEL}""#), &format!(r#""{MODEL}-at-a""#)));
    }
    let records = world.records(3);
    assert_eq!((records[2].sizes.input, records[2].sizes.output), (Some(20), Some(7)));
}

/// A strict provider that refuses the field put in is asked once more,
/// as the caller asked: the caller gets its answer.
#[test]
fn a_provider_that_refuses_the_usage_asked_for_is_asked_again_as_the_caller_asked() {
    let provider = Standin::start(|seen, _| {
        if String::from_utf8_lossy(&seen.body).contains("stream_options") {
            vec![Step::Whole(400, json(), br#"{"error":{"message":"Unrecognized request argument supplied: stream_options","type":"invalid_request_error"}}"#.to_vec())]
        } else {
            chat_stream()
        }
    });
    let world = World::start(vec![account("a", "responses", provider.addr)], |_| {});
    let token = world.thread(1);
    let reply = ask_chat(&world, &token, &chat_body(""));
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body(), sent(&chat_stream()));
    let seen = provider.seen();
    assert_eq!(seen.len(), 2);
    assert!(String::from_utf8_lossy(&seen[0].body).contains("include_usage"));
    assert_eq!(String::from_utf8_lossy(&seen[1].body), chat_body("").replace(&format!(r#""{MODEL}""#), &format!(r#""{MODEL}-at-a""#)));
    assert_eq!(world.records(1)[0].status, 200);
}

/// A model a pill-router serves in chat completions alone, asked for by
/// Pi or OpenCode (each told the `chat` format): the gateway sends it to
/// pill-router's chat view, at pill-router's `/v1/chat/completions`, with no
/// key where pill-router takes none and never the caller's token. A
/// Messages request for it finds no view that serves it, and nothing is
/// sent.
#[test]
fn a_chat_only_model_on_pill_router_goes_out_in_chat_completions_with_no_key() {
    let router = Standin::start(|_, _| chat_stream());
    let mut view = account("pill-router:openai-chat", "chat", router.addr);
    view.provider = "pill-router".into();
    view.credential = String::new();
    view.key_in = Some(KeyIn::None);
    view.models = BTreeMap::from([("glm-5".to_string(), "glm-5".to_string())]);
    view.harnesses = vec!["opencode".into(), "pi".into()];
    view.only_harnesses = true;
    let world = World::start(vec![view], |_| {});
    for (n, harness) in [(7, "pi"), (8, "opencode")] {
        let token = format!("token-of-{harness}");
        let seat = pill_gateway::hub::Seat {
            thread: thread_id(n),
            role: None,
            project: None,
            harness: Some(harness.into()),
            root: None,
            compartment: None,
            eligible: Some(vec!["pill-router:openai-chat".into()]),
            turn: None,
            prefer: Vec::new(),
        };
        world.hub.threads.start_seat(&token, seat);
        let body = r#"{"model":"glm-5","stream":true,"messages":[{"role":"user","content":"a question"}]}"#;
        let reply = ask_chat(&world, &token, body);
        assert_eq!(reply.status, 200, "{harness}");
        let seen = router.seen().last().cloned().unwrap();
        assert_eq!(seen.path, "/v1/chat/completions", "{harness}");
        assert!(seen.header("authorization").is_none() && seen.header("x-api-key").is_none(), "{harness}: no key at all: {:?}", seen.headers);
        assert!(!String::from_utf8_lossy(&seen.body).contains(&token) && !seen.headers.iter().any(|(_, v)| v.contains(&token)), "{harness}");
        assert!(String::from_utf8_lossy(&seen.body).contains(r#""model":"glm-5""#), "{harness}");
        // Asked in Anthropic's Messages API instead: no view serves it.
        let asked = router.seen().len();
        let reply = run(ask(world.addr, "POST", "/v1/messages", &[("x-api-key", token.as_str()), ("anthropic-version", "2023-06-01")], messages_body("glm-5", false).as_bytes()));
        assert_ne!(reply.status, 200, "{harness}");
        assert_eq!(router.seen().len(), asked, "{harness}: nothing sent");
    }
}
