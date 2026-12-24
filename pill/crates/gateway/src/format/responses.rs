//! The format whose model requests are posted to `/v1/responses`.

use hyper::http::Method;
use serde_json::{json, Map, Value};

use super::{blank_at, top, Format, Kept, PeekEvent, Route};
use crate::error::{Fault, Refusal};
use crate::hub::Sizes;

pub struct Responses;

/// The word this format uses for each kind of refusal.
fn kind(fault: Fault) -> &'static str {
    match fault {
        Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded | Fault::TurnClosed => "authentication_error",
        Fault::OutOfReach => "permission_error",
        Fault::NoSuchPath | Fault::NotServed | Fault::NoSuchModel | Fault::BadRequest | Fault::TooLarge => {
            "invalid_request_error"
        }
        Fault::NoRoom | Fault::NoCredential | Fault::Again | Fault::HubAway | Fault::Stopping => {
            "service_unavailable_error"
        }
        Fault::Slow | Fault::Silent | Fault::Deadline | Fault::CallerStalled => "timeout_error",
        Fault::Unreachable | Fault::Cut => "server_error",
    }
}

/// Codex's standalone web search: an alpha endpoint, answered whole, whose
/// answers say nothing of the account that serves the turn.
const SEARCH: &str = "/v1/alpha/search";

impl Format for Responses {
    fn name(&self) -> &'static str {
        "responses"
    }

    fn route(&self, method: &Method, path: &str) -> Option<Route> {
        if method != Method::POST {
            return None;
        }
        match path {
            // Codex's standalone web search is a request of its turn (never
            // served in the grace after it), answered whole.
            "/v1/responses" | SEARCH => Some(Route::Ask),
            "/v1/responses/compact" => Some(Route::Side),
            _ => None,
        }
    }

    fn streamed_by_path(&self, path: &str) -> Option<bool> {
        (path == SEARCH).then_some(false)
    }

    fn judges_account(&self, path: &str) -> bool {
        path != SEARCH
    }

    fn refusal(&self, refusal: &Refusal) -> Vec<u8> {
        let body = json!({
            "error": {
                "message": refusal.text(),
                "type": kind(refusal.fault),
                "param": null,
                "code": refusal.fault.code(),
                "origin": refusal.fault.origin().as_str(),
            }
        });
        serde_json::to_vec(&body).unwrap_or_default()
    }

    fn refusal_event(&self, refusal: &Refusal) -> Vec<u8> {
        let event = json!({
            "type": "error",
            "code": refusal.fault.code(),
            "message": refusal.text(),
            "param": null,
            "origin": refusal.fault.origin().as_str(),
        });
        format!("event: error\ndata: {event}\n\n").into_bytes()
    }

    fn context_overflow(&self, message: &str) -> Vec<u8> {
        serde_json::to_vec(&super::openai_overflow(message)).unwrap_or_default()
    }

    fn last_events(&self) -> &'static [&'static str] {
        &[
            "response.completed",
            "response.incomplete",
            "response.failed",
            "error",
        ]
    }

    fn peek_event(&self, name: &str, data: &[u8]) -> PeekEvent {
        use PeekEvent::{Structural, Substantive};
        let Ok(value) = serde_json::from_slice::<Value>(data) else {
            return Substantive;
        };
        let kind = match name {
            "" => value.get("type").and_then(Value::as_str).unwrap_or_default(),
            name => name,
        };
        let framing = |empty: bool| if empty { Structural } else { Substantive };
        match kind {
            "response.created" | "response.in_progress" | "response.queued" => {
                framing(value.get("response").is_none_or(|r| blank_at(r, "output")))
            }
            // An item opens or closes: only an assistant message with
            // nothing in it is framing. A tool call, reasoning, anything
            // else is something said.
            "response.output_item.added" | "response.output_item.done" => {
                let Some(item) = value.get("item") else {
                    return Substantive;
                };
                framing(item.get("type").and_then(Value::as_str) == Some("message") && blank_at(item, "content"))
            }
            "response.content_part.added" | "response.content_part.done" => {
                let Some(part) = value.get("part") else {
                    return Substantive;
                };
                framing(
                    part.get("type").and_then(Value::as_str) == Some("output_text")
                        && blank_at(part, "text")
                        && blank_at(part, "annotations"),
                )
            }
            "response.output_text.delta" => framing(blank_at(&value, "delta")),
            "response.output_text.done" => framing(blank_at(&value, "text")),
            // The end: framing only where nothing came in it, it says no
            // error and, cut short, gives no reason (a content filter, the
            // token limit): that reason is the provider's last word.
            "response.completed" => framing(value.get("response").is_none_or(|r| blank_at(r, "output") && blank_at(r, "error"))),
            "response.incomplete" => framing(
                value
                    .get("response")
                    .is_none_or(|r| blank_at(r, "output") && blank_at(r, "error") && blank_at(r, "incomplete_details")),
            ),
            // A refusal, a failure, an error, and every event not known
            // here.
            _ => Substantive,
        }
    }

    fn peek_event_kept(&self, name: &str, event: &Kept) -> PeekEvent {
        let kind = match name {
            "" => top::top_string(event.head(), &["type"]).unwrap_or_default(),
            name => name.to_owned(),
        };
        let whole = event.joined();
        match kind.as_str() {
            // The response opens: it echoes the request's instructions and
            // tools, often longer than the head that is held. Read whole
            // where it is held whole; else it is framing by its kind.
            "response.created" | "response.in_progress" | "response.queued" => match &whole {
                Some(whole) if serde_json::from_slice::<Value>(whole).is_ok() => self.peek_event(name, whole),
                _ => PeekEvent::Structural,
            },
            _ => match &whole {
                Some(whole) => self.peek_event(name, whole),
                None => self.peek_event(name, event.head()),
            },
        }
    }

    fn sizes(&self, usage: &Value) -> Sizes {
        let n = |key: &str| usage.get(key).and_then(Value::as_u64);
        let inner = |outer: &str, key: &str| {
            usage
                .get(outer)
                .and_then(|details| details.get(key))
                .and_then(Value::as_u64)
        };
        let short = inner("input_tokens_details", "cache_write_30m_tokens");
        let long = inner("input_tokens_details", "cache_write_12h_tokens");
        let cache_write = match (short, long) {
            (None, None) => None,
            (a, b) => Some(a.unwrap_or(0) + b.unwrap_or(0)),
        };
        // The input counts the cached part already: it is the whole prompt.
        // An OpenAI-compatible provider may answer in the Chat Completions
        // names instead.
        let input = n("input_tokens").or_else(|| n("prompt_tokens"));
        Sizes {
            input,
            output: n("output_tokens").or_else(|| n("completion_tokens")),
            cache_read: inner("input_tokens_details", "cached_tokens").or_else(|| inner("prompt_tokens_details", "cached_tokens")),
            cache_write,
            reasoning: inner("output_tokens_details", "reasoning_tokens").or_else(|| inner("completion_tokens_details", "reasoning_tokens")),
            cache_write_long: long,
            prompt: input,
            fast: None,
            geo_us: None,
        }
    }

    fn message_id(&self, head: &[u8], whole: bool) -> Option<String> {
        if whole {
            super::top::top_string(head, &["id"])
        } else {
            // `response.created`, `response.completed` and the rest carry
            // the response, with its id first.
            super::nested_id(head, Some("response"), "id")
        }
    }

    fn list_entry(&self, _name: &str, entry: &mut Map<String, Value>) {
        entry.insert("object".into(), "model".into());
        entry.insert("created".into(), 0.into());
        entry.insert("owned_by".into(), "workspace".into());
    }

    fn list_frame(&self, _names: &[String], list: &mut Map<String, Value>) {
        list.insert("object".into(), "list".into());
    }

    fn ask_path(&self) -> &'static str {
        "/v1/responses"
    }

    fn smallest(&self, model: &str) -> Vec<u8> {
        // The format takes no fewer than 16 words out.
        let body = json!({"model": model, "input": "hi", "max_output_tokens": 16});
        serde_json::to_vec(&body).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::http::HeaderMap;

    #[test]
    fn its_paths() {
        let f = Responses;
        assert_eq!(f.route(&Method::POST, "/v1/responses"), Some(Route::Ask));
        assert_eq!(
            f.route(&Method::POST, "/v1/responses/compact"),
            Some(Route::Side)
        );
        assert_eq!(f.route(&Method::POST, "/v1/alpha/search"), Some(Route::Ask));
        assert_eq!(f.streamed_by_path("/v1/alpha/search"), Some(false));
        assert!(!f.is_streamed("/v1/alpha/search", Some(true)));
        assert_eq!(f.streamed_by_path("/v1/responses"), None);
        assert!(f.is_streamed("/v1/responses", Some(true)));
        assert!(!f.judges_account("/v1/alpha/search"));
        assert!(f.judges_account("/v1/responses"));
        assert!(f.judges_account("/v1/responses/compact"));
        assert_eq!(f.route(&Method::GET, "/v1/alpha/search"), None);
        assert_eq!(f.route(&Method::DELETE, "/v1/alpha/search"), None);
        assert_eq!(f.route(&Method::POST, "/v1/alpha/search/extra"), None);
        assert_eq!(f.route(&Method::POST, "/v1/alpha/other"), None);
        assert_eq!(f.route(&Method::POST, "/v1/messages"), None);
    }

    #[test]
    fn the_token_is_a_bearer() {
        let f = Responses;
        let mut headers = HeaderMap::new();
        assert_eq!(f.token(&headers), None);
        headers.insert("authorization", "bearer  abc ".parse().unwrap());
        assert_eq!(f.token(&headers), Some("abc"));
        headers.insert("authorization", "Basic abc".parse().unwrap());
        assert_eq!(f.token(&headers), None);
    }

    #[test]
    fn sizes_are_read_from_its_usage() {
        let usage = json!({"input_tokens": 100, "input_tokens_details": {"cached_tokens": 80},
            "output_tokens": 30, "output_tokens_details": {"reasoning_tokens": 20}, "total_tokens": 130});
        assert_eq!(
            Responses.sizes(&usage),
            Sizes {
                input: Some(100),
                output: Some(30),
                cache_read: Some(80),
                cache_write: None,
                reasoning: Some(20),
                prompt: Some(100),
                ..Sizes::default()
            }
        );
        // The trap: OpenAI's input holds the cached part, and its output the
        // reasoning. Canonical, neither is counted twice.
        let tokens = crate::usage::tokens(Some("responses"), &Responses.sizes(&usage));
        assert_eq!((tokens.input, tokens.cache_read, tokens.output, tokens.reasoning, tokens.total()), (20, 80, 30, 20, 130));
    }

    /// A compatible provider answering in the Chat Completions names.
    #[test]
    fn sizes_are_read_in_the_chat_names_too() {
        let usage = json!({"prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens": 80},
            "completion_tokens": 30, "completion_tokens_details": {"reasoning_tokens": 20}});
        let tokens = crate::usage::tokens(Some("responses"), &Responses.sizes(&usage));
        assert_eq!((tokens.input, tokens.cache_read, tokens.output, tokens.reasoning, tokens.total()), (20, 80, 30, 20, 130));
    }

    #[test]
    fn the_answers_id_is_read_from_its_events() {
        let event = br#"{"type":"response.created","response":{"id":"resp_9","object":"response"}}"#;
        assert_eq!(Responses.message_id(event, false).as_deref(), Some("resp_9"));
        assert_eq!(Responses.message_id(br#"{"id":"resp_1","object":"response"}"#, true).as_deref(), Some("resp_1"));
        assert_eq!(Responses.message_id(br#"{"type":"response.output_text.delta","delta":"x"}"#, false), None);
    }

    #[test]
    fn it_says_which_event_ends_an_answer() {
        let f = Responses;
        let done = br#"{"type":"response.completed","response":{"id":"r1"}}"#;
        assert!(f.ends("response.completed", done));
        assert!(f.ends("", done));
        assert!(f.ends("", br#"{"type":"response.failed","response":{}}"#));
        assert!(f.ends("response.incomplete", b"{}"));
        assert!(!f.ends("response.output_text.done", b"{}"));
        assert!(!f.ends("", br#"{"type":"response.output_item.done","item":{}}"#));
    }

    #[test]
    fn its_framing_is_told_from_what_an_answer_says() {
        use PeekEvent::{Structural, Substantive};
        let f = Responses;
        for (name, data) in [
            ("response.created", r#"{"type":"response.created","response":{"id":"r1","output":[]}}"#),
            ("response.in_progress", r#"{"type":"response.in_progress","response":{"id":"r1"}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"message","role":"assistant","content":[]}}"#),
            ("response.content_part.added", r#"{"type":"response.content_part.added","part":{"type":"output_text","text":"","annotations":[]}}"#),
            ("response.completed", r#"{"type":"response.completed","response":{"id":"r1","output":[],"usage":{"output_tokens":0}}}"#),
            ("response.incomplete", r#"{"type":"response.incomplete","response":{"id":"r1","output":[],"incomplete_details":null}}"#),
            ("", r#"{"type":"response.created","response":{"id":"r1"}}"#),
        ] {
            assert_eq!(f.peek_event(name, data.as_bytes()), Structural, "{name}: {data}");
        }
        for (name, data) in [
            ("response.output_text.delta", r#"{"type":"response.output_text.delta","delta":"hi"}"#),
            ("response.refusal.delta", r#"{"type":"response.refusal.delta","delta":"I can't"}"#),
            ("response.refusal.done", r#"{"type":"response.refusal.done","refusal":"I can't"}"#),
            ("response.function_call_arguments.delta", r#"{"type":"response.function_call_arguments.delta","delta":"{"}"#),
            ("response.reasoning_summary_text.delta", r#"{"type":"response.reasoning_summary_text.delta","delta":"x"}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"function_call","name":"f"}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"reasoning","summary":[]}}"#),
            ("response.completed", r#"{"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"hi"}]}]}}"#),
            ("response.failed", r#"{"type":"response.failed","response":{"error":{"code":"server_error"}}}"#),
            ("response.incomplete", r#"{"type":"response.incomplete","response":{"output":[],"incomplete_details":{"reason":"content_filter"}}}"#),
            ("response.incomplete", r#"{"type":"response.incomplete","response":{"output":[],"incomplete_details":{"reason":"max_output_tokens"}}}"#),
            ("error", r#"{"type":"error","code":"x"}"#),
            ("response.something_new", r#"{"type":"response.something_new"}"#),
        ] {
            assert_eq!(f.peek_event(name, data.as_bytes()), Substantive, "{name}: {data}");
        }
    }

    /// What Codex (and Codex Security) streams: every kind of tool call
    /// (a namespaced function, a custom tool, the local shell), its input,
    /// and reasoning is something said; the opening echoing namespaced
    /// tools, and an empty message, are framing.
    #[test]
    fn codex_tool_calls_and_reasoning_are_said_and_its_opening_is_framing() {
        use PeekEvent::{Structural, Substantive};
        let f = Responses;
        let tools = r#"[{"type":"namespace","name":"mcp__scanner","description":"d","tools":[{"type":"function","name":"run_scan","parameters":{"type":"object","properties":{"model":{"type":"string"}}}}]},{"type":"custom","name":"apply_patch"},{"type":"local_shell"}]"#;
        let created = format!(r#"{{"type":"response.created","sequence_number":0,"response":{{"id":"r1","status":"in_progress","model":"m","output":[],"tools":{tools}}}}}"#);
        let in_progress = format!(r#"{{"type":"response.in_progress","sequence_number":1,"response":{{"id":"r1","status":"in_progress","output":[],"tools":{tools}}}}}"#);
        for (name, data) in [
            ("response.created", created.as_str()),
            ("", created.as_str()),
            ("response.in_progress", in_progress.as_str()),
            ("response.queued", r#"{"type":"response.queued","response":{"id":"r1","status":"queued"}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"m1","role":"assistant","status":"in_progress","content":[]}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"m1","role":"assistant"}}"#),
        ] {
            assert_eq!(f.peek_event(name, data.as_bytes()), Structural, "{name}: {data}");
        }
        for (name, data) in [
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"function_call","namespace":"mcp__scanner","name":"run_scan","arguments":"","call_id":"c1"}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"custom_tool_call","name":"apply_patch","input":"","call_id":"c2"}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"local_shell_call","call_id":"c3","action":{"type":"exec","command":["ls"]}}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"reasoning","summary":[],"encrypted_content":"e"}}"#),
            ("response.output_item.added", r#"{"type":"response.output_item.added","item":{"type":"web_search_call","status":"in_progress"}}"#),
            ("response.output_item.done", r#"{"type":"response.output_item.done","item":{"type":"function_call","namespace":"mcp__scanner","name":"run_scan","arguments":"{}"}}"#),
            ("", r#"{"type":"response.output_item.added","item":{"type":"custom_tool_call","name":"apply_patch","input":""}}"#),
            ("response.custom_tool_call_input.delta", r#"{"type":"response.custom_tool_call_input.delta","item_id":"c2","delta":"*** Begin"}"#),
            ("response.custom_tool_call_input.done", r#"{"type":"response.custom_tool_call_input.done","item_id":"c2","input":"*** Begin Patch"}"#),
            ("response.function_call_arguments.delta", r#"{"type":"response.function_call_arguments.delta","item_id":"c1","delta":"{\"model\":"}"#),
            ("response.function_call_arguments.done", r#"{"type":"response.function_call_arguments.done","item_id":"c1","arguments":"{}"}"#),
            ("response.reasoning_summary_part.added", r#"{"type":"response.reasoning_summary_part.added","part":{"type":"summary_text","text":""}}"#),
            ("response.reasoning_summary_text.delta", r#"{"type":"response.reasoning_summary_text.delta","delta":"Looking"}"#),
            ("response.reasoning_text.delta", r#"{"type":"response.reasoning_text.delta","delta":"x"}"#),
            ("", r#"{"type":"response.reasoning_summary_text.delta","delta":"Looking"}"#),
        ] {
            assert_eq!(f.peek_event(name, data.as_bytes()), Substantive, "{name}: {data}");
        }
    }

    /// Held in pieces, as a long event is: an opening that echoes many
    /// namespaced tools is still framing, and a tool call whose head alone
    /// is held (its input too long to be held whole) is still said.
    #[test]
    fn long_codex_events_are_told_apart_in_pieces() {
        let kept = |doc: String| {
            let mut kept = Kept::default();
            for piece in doc.as_bytes().chunks(4096) {
                kept.push(piece);
            }
            kept
        };
        let one = r#"{"type":"function","name":"t","description":"DESC","parameters":{"type":"object","properties":{"model":{"type":"string"}}}}"#.replace("DESC", &"d".repeat(2048));
        let namespaced = format!(r#"{{"type":"namespace","name":"mcp__big","description":"x","tools":[{}]}}"#, vec![one; 24].join(","));
        let created = format!(r#"{{"type":"response.created","response":{{"id":"r1","output":[],"tools":[{namespaced}]}}}}"#);
        assert_eq!(Responses.peek_event_kept("response.created", &kept(created.clone())), PeekEvent::Structural);
        assert_eq!(Responses.peek_event_kept("", &kept(created)), PeekEvent::Structural);
        let huge_input = "p".repeat(300 * 1024);
        let call = format!(r#"{{"type":"response.output_item.done","item":{{"type":"custom_tool_call","name":"apply_patch","input":"{huge_input}"}}}}"#);
        assert_eq!(Responses.peek_event_kept("response.output_item.done", &kept(call.clone())), PeekEvent::Substantive);
        assert_eq!(Responses.peek_event_kept("", &kept(call)), PeekEvent::Substantive);
    }

    #[test]
    fn an_opening_longer_than_its_head_is_still_framing() {
        let kept = |doc: String| {
            let mut kept = Kept::default();
            for piece in doc.as_bytes().chunks(4096) {
                kept.push(piece);
            }
            kept
        };
        let echoed = "i".repeat(20 * 1024);
        let created = format!(r#"{{"type":"response.created","response":{{"id":"r1","instructions":"{echoed}","output":[]}}}}"#);
        assert_eq!(Responses.peek_event("response.created", kept(created.clone()).head()), PeekEvent::Substantive, "its head alone is not JSON");
        assert_eq!(Responses.peek_event_kept("response.created", &kept(created.clone())), PeekEvent::Structural);
        assert_eq!(Responses.peek_event_kept("", &kept(created)), PeekEvent::Structural);
        // Longer than is held whole: framing by its kind.
        let huge = format!(r#"{{"type":"response.in_progress","response":{{"instructions":"{}"}}}}"#, "i".repeat(200 * 1024));
        assert_eq!(Responses.peek_event_kept("", &kept(huge)), PeekEvent::Structural);
        // A long end with something in it is read whole.
        let done = format!(r#"{{"type":"response.completed","response":{{"instructions":"{echoed}","output":[{{"type":"message","content":[{{"type":"output_text","text":"hi"}}]}}]}}}}"#);
        assert_eq!(Responses.peek_event_kept("response.completed", &kept(done)), PeekEvent::Substantive);
    }

    #[test]
    fn a_refusal_says_it_is_the_gateways() {
        let refusal = Refusal::new(Fault::Slow, "no first byte in 300 s");
        let body: Value = serde_json::from_slice(&Responses.refusal(&refusal)).unwrap();
        assert_eq!(body["error"]["origin"], "provider");
        assert_eq!(body["error"]["code"], "provider_slow");
        assert!(body["error"]["message"]
            .as_str()
            .unwrap()
            .starts_with("pill.dev gateway, about the provider: "));
    }
}
