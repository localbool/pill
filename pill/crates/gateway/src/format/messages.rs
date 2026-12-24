//! The format whose model requests are posted to `/v1/messages`.

use hyper::http::{HeaderMap, Method};
use serde_json::{json, Map, Value};

use super::{bearer, blank_at, header_token, Format, PeekEvent, Route};
use crate::error::{Fault, Origin, Refusal};
use crate::hub::{KeyIn, Sizes};

pub struct Messages;

/// The header this format's callers put a key in when they do not use
/// `authorization`.
const KEY_HEADER: &str = "x-api-key";

/// The header that names the version of the format a request is written
/// in. Its callers always send it; an address of this format may refuse a
/// request without it.
const VERSION_HEADER: &str = "anthropic-version";
const VERSION: &str = "2023-06-01";

/// The word this format uses for each kind of refusal. Its callers decide
/// whether to try again from this word and from the status.
fn kind(refusal: &Refusal) -> &'static str {
    match refusal.fault {
        Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded | Fault::TurnClosed => "authentication_error",
        Fault::NoSuchPath | Fault::NoSuchModel => "not_found_error",
        Fault::BadRequest | Fault::NotServed => "invalid_request_error",
        Fault::OutOfReach => "permission_error",
        Fault::TooLarge => "request_too_large",
        // "No room" its caller is told not to send again (every account
        // that serves the model not answering): never `overloaded_error`.
        // Claude Code counts any error of that type as a 529 whatever its
        // status and `x-should-retry: false`: it sends the same request up
        // to 10 times, waiting at least each `retry-after` (minutes, its
        // turn silent), and on Opus ends with "Repeated 529 Overloaded
        // errors" in place of the gateway's words. As `api_error` it ends
        // at once, on one send, in the gateway's words.
        Fault::NoRoom if refusal.should_retry == Some(false) => "api_error",
        Fault::NoRoom | Fault::NoCredential | Fault::Again => "overloaded_error",
        // Never `overloaded_error`: Claude Code counts any error of that
        // type as a 529, whatever its status, and a hub restart would then
        // read "Repeated 529 Overloaded errors".
        Fault::HubAway | Fault::Stopping => "api_error",
        Fault::Slow | Fault::Silent | Fault::Deadline | Fault::CallerStalled => "timeout_error",
        Fault::Unreachable | Fault::Cut => "api_error",
    }
}

fn error(refusal: &Refusal) -> Value {
    json!({
        "type": "error",
        "error": {
            "type": kind(refusal),
            "message": refusal.text(),
            "code": refusal.fault.code(),
            "origin": refusal.fault.origin().as_str(),
        }
    })
}

impl Format for Messages {
    fn name(&self) -> &'static str {
        "messages"
    }

    fn route(&self, method: &Method, path: &str) -> Option<Route> {
        if method != Method::POST {
            return None;
        }
        match path {
            "/v1/messages" => Some(Route::Ask),
            "/v1/messages/count_tokens" => Some(Route::Side),
            _ => None,
        }
    }

    fn token<'a>(&self, headers: &'a HeaderMap) -> Option<&'a str> {
        header_token(headers, KEY_HEADER).or_else(|| bearer(headers))
    }

    fn token_headers(&self) -> &'static [&'static str] {
        &[KEY_HEADER, "authorization"]
    }

    fn key_in(&self) -> KeyIn {
        KeyIn::Header(KEY_HEADER.into())
    }

    fn refusal(&self, refusal: &Refusal) -> Vec<u8> {
        serde_json::to_vec(&error(refusal)).unwrap_or_default()
    }

    fn refusal_event(&self, refusal: &Refusal) -> Vec<u8> {
        format!("event: error\ndata: {}\n\n", error(refusal)).into_bytes()
    }

    fn context_overflow(&self, message: &str) -> Vec<u8> {
        let body = json!({
            "type": "error",
            "error": {
                "type": "invalid_request_error",
                "message": message,
                "code": super::OVERFLOW_CODE,
                "origin": Origin::Provider.as_str(),
            }
        });
        serde_json::to_vec(&body).unwrap_or_default()
    }

    fn keep_alive(&self) -> &'static [u8] {
        // The format has an event of its own that means "still here".
        b"event: ping\ndata: {\"type\": \"ping\"}\n\n"
    }

    fn last_events(&self) -> &'static [&'static str] {
        // An `error` event is the provider's last word on an answer too.
        &["message_stop", "error"]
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
        match kind {
            "ping" | "content_block_stop" | "message_stop" => Structural,
            // The message opens: framing, unless something already came in it.
            "message_start" => match value.get("message") {
                Some(message) if !blank_at(message, "content") => Substantive,
                _ => Structural,
            },
            // A block opens: only an empty text or thinking block is framing.
            // A tool call, a redacted thinking block, anything else, is
            // something said.
            "content_block_start" => {
                let Some(block) = value.get("content_block") else {
                    return Substantive;
                };
                match block.get("type").and_then(Value::as_str) {
                    Some("text") if blank_at(block, "text") && blank_at(block, "citations") => Structural,
                    Some("thinking") if blank_at(block, "thinking") && blank_at(block, "signature") => Structural,
                    _ => Substantive,
                }
            }
            "content_block_delta" => {
                let Some(delta) = value.get("delta") else {
                    return Substantive;
                };
                let field = match delta.get("type").and_then(Value::as_str) {
                    Some("text_delta") => "text",
                    // Thinking whose text is withheld still says how much
                    // was thought: something said, though its text is empty.
                    Some("thinking_delta")
                        if delta.get("estimated_tokens").and_then(Value::as_u64).is_some_and(|n| n > 0) =>
                    {
                        return Substantive
                    }
                    Some("thinking_delta") => "thinking",
                    Some("input_json_delta") => "partial_json",
                    Some("signature_delta") => "signature",
                    Some("citations_delta") => "citation",
                    _ => return Substantive,
                };
                if blank_at(delta, field) {
                    Structural
                } else {
                    Substantive
                }
            }
            // The answer's end: framing only where it is a normal stop. Any
            // other reason (a refusal, the context window, the token limit,
            // a stop sequence, a pause) is the provider's last word, never
            // asked for again.
            "message_delta" => match value.get("delta").and_then(|d| d.get("stop_reason")) {
                None | Some(Value::Null) => Structural,
                Some(Value::String(reason)) if reason.is_empty() || reason == "end_turn" => Structural,
                Some(_) => Substantive,
            },
            // An error, and every event not known here.
            _ => Substantive,
        }
    }

    fn sizes(&self, usage: &Value) -> Sizes {
        let n = |key: &str| usage.get(key).and_then(Value::as_u64);
        // The writes' breakdown by lifetime, where the provider gives it.
        let breakdown = |key: &str| usage.get("cache_creation").and_then(|c| c.get(key)).and_then(Value::as_u64);
        let (long, short) = (breakdown("ephemeral_1h_input_tokens"), breakdown("ephemeral_5m_input_tokens"));
        let (input, read) = (n("input_tokens"), n("cache_read_input_tokens"));
        // The writes are the parts where both are given: the larger of the
        // two readings, so a total missing from a breakdown-only answer is
        // not read as nothing (as `pill_proto::usage::from_anthropic`).
        let write = match (n("cache_creation_input_tokens"), long, short) {
            (None, None, None) => None,
            (total, long, short) => Some(total.unwrap_or(0).max(long.unwrap_or(0) + short.unwrap_or(0))),
        };
        let prompt = input.map(|input| input + read.unwrap_or(0) + write.unwrap_or(0));
        Sizes {
            input,
            output: n("output_tokens"),
            cache_read: read,
            cache_write: write,
            reasoning: None,
            cache_write_long: long,
            prompt,
            fast: usage.get("speed").and_then(Value::as_str).map(|speed| speed == "fast"),
            geo_us: usage.get("inference_geo").and_then(Value::as_str).map(|geo| geo.eq_ignore_ascii_case("us")),
        }
    }

    fn message_id(&self, head: &[u8], whole: bool) -> Option<String> {
        if whole {
            super::top::top_string(head, &["id"])
        } else {
            // `message_start` carries the message, with its id first.
            super::nested_id(head, Some("message"), "id")
        }
    }

    fn list_entry(&self, name: &str, entry: &mut Map<String, Value>) {
        entry.insert("type".into(), "model".into());
        entry.insert("display_name".into(), name.into());
        entry.insert("created_at".into(), "1970-01-01T00:00:00Z".into());
    }

    fn list_frame(&self, names: &[String], list: &mut Map<String, Value>) {
        list.insert("has_more".into(), false.into());
        list.insert("first_id".into(), names.first().cloned().into());
        list.insert("last_id".into(), names.last().cloned().into());
    }

    fn ask_path(&self) -> &'static str {
        "/v1/messages"
    }

    fn list_path(&self) -> &'static str {
        // The list comes in pages; one page as long as the format allows.
        "/v1/models?limit=1000"
    }

    fn own_headers(&self) -> &'static [(&'static str, &'static str)] {
        &[(VERSION_HEADER, VERSION)]
    }

    fn smallest(&self, model: &str) -> Vec<u8> {
        let body = json!({
            "model": model,
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "hi"}],
        });
        serde_json::to_vec(&body).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_paths() {
        let f = Messages;
        assert_eq!(f.route(&Method::POST, "/v1/messages"), Some(Route::Ask));
        assert_eq!(
            f.route(&Method::POST, "/v1/messages/count_tokens"),
            Some(Route::Side)
        );
        assert_eq!(f.route(&Method::GET, "/v1/messages"), None);
        assert_eq!(f.route(&Method::POST, "/v1/responses"), None);
    }

    #[test]
    fn the_token_is_found_in_either_place() {
        let f = Messages;
        let mut headers = HeaderMap::new();
        assert_eq!(f.token(&headers), None);
        headers.insert("authorization", "Bearer abc".parse().unwrap());
        assert_eq!(f.token(&headers), Some("abc"));
        headers.insert(KEY_HEADER, "xyz".parse().unwrap());
        assert_eq!(f.token(&headers), Some("xyz"));
    }

    #[test]
    fn sizes_are_read_from_its_usage() {
        let usage = json!({"input_tokens": 12, "cache_creation_input_tokens": 3,
            "cache_read_input_tokens": 400, "output_tokens": 55});
        assert_eq!(
            Messages.sizes(&usage),
            Sizes {
                input: Some(12),
                output: Some(55),
                cache_read: Some(400),
                cache_write: Some(3),
                reasoning: None,
                prompt: Some(415),
                ..Sizes::default()
            }
        );
        // The writes split by lifetime, and fast mode, where it says.
        let usage = json!({"input_tokens": 2, "cache_creation_input_tokens": 30, "cache_creation": {"ephemeral_5m_input_tokens": 20, "ephemeral_1h_input_tokens": 10},
            "output_tokens": 1, "speed": "fast", "inference_geo": "us"});
        let sizes = Messages.sizes(&usage);
        assert_eq!((sizes.cache_write, sizes.cache_write_long, sizes.fast, sizes.geo_us), (Some(30), Some(10), Some(true), Some(true)));
        let tokens = crate::usage::tokens(Some("messages"), &sizes);
        assert_eq!((tokens.cache_write_short, tokens.cache_write_long, tokens.input), (20, 10, 2));
    }

    #[test]
    fn the_answers_id_is_read_from_a_whole_answer_and_from_message_start() {
        assert_eq!(Messages.message_id(br#"{"id":"msg_01A","type":"message","content":[]}"#, true).as_deref(), Some("msg_01A"));
        let event = br#"{"type":"message_start","message":{"id":"msg_01B","type":"message","usage":{"input_tokens":1}}}"#;
        assert_eq!(Messages.message_id(event, false).as_deref(), Some("msg_01B"));
        assert_eq!(Messages.message_id(br#"{"type":"content_block_delta","delta":{"text":"\"id\": \"x\""}}"#, false), None);
    }

    #[test]
    fn it_says_which_event_ends_an_answer() {
        let f = Messages;
        assert!(f.ends("message_stop", br#"{"type":"message_stop"}"#));
        assert!(f.ends("", br#"{"type":"message_stop"}"#));
        assert!(f.ends("error", br#"{"type":"error","error":{}}"#));
        assert!(!f.ends("message_delta", br#"{"type":"message_delta"}"#));
        assert!(!f.ends("", br#"{"type":"content_block_stop","index":0}"#));
        // A kind named inside a piece of the answer is not the event's.
        assert!(!f.ends("", br#"{"delta":{"type":"message_stop"}}"#));
    }

    #[test]
    fn its_framing_is_told_from_what_an_answer_says() {
        use PeekEvent::{Structural, Substantive};
        let f = Messages;
        let peek = |name: &str, data: &str| f.peek_event(name, data.as_bytes());
        for (name, data) in [
            ("message_start", r#"{"type":"message_start","message":{"id":"m","content":[],"usage":{"input_tokens":1}}}"#),
            ("ping", r#"{"type":"ping"}"#),
            ("content_block_start", r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#),
            ("content_block_start", r#"{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":""}}"#),
            // Empty thinking that counts nothing is framing.
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"","estimated_tokens":0}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}}"#),
            ("content_block_stop", r#"{"type":"content_block_stop","index":0}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":null}}"#),
            ("message_stop", r#"{"type":"message_stop"}"#),
            // No name: the kind is in the data.
            ("", r#"{"type":"message_stop"}"#),
        ] {
            assert_eq!(peek(name, data), Structural, "{name}: {data}");
        }
        for (name, data) in [
            ("content_block_start", r#"{"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"EuYB"}}"#),
            ("content_block_start", r#"{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t","name":"x","input":{}}}"#),
            ("content_block_start", r#"{"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"t"}}"#),
            ("content_block_start", r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"hi"}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hm"}}"#),
            // Thinking withheld but counted (Claude 5.6) is something said.
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"","estimated_tokens":150}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{"}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"s"}}"#),
            ("content_block_delta", r#"{"type":"content_block_delta","index":0,"delta":{"type":"new_kind_delta"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"refusal"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"model_context_window_exceeded"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"stop_sequence"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"pause_turn"}}"#),
            ("message_delta", r#"{"type":"message_delta","delta":{"stop_reason":"schema_enforcement_failed"}}"#),
            ("error", r#"{"type":"error","error":{"type":"overloaded_error"}}"#),
            // Events not known here say something: never held back.
            ("thinking", r#"{"type":"thinking","text":"still thinking"}"#),
            ("tick", "{}"),
            ("delta", r#"{"type":"delta","text":"x"}"#),
            // Not JSON, or not whole.
            ("content_block_delta", r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"hal"#),
        ] {
            assert_eq!(peek(name, data), Substantive, "{name}: {data}");
        }
    }

    #[test]
    fn a_refusal_says_it_is_the_gateways() {
        let refusal = Refusal::new(
            Fault::NoRoom,
            "every account that serves small-one is limited",
        );
        let body: Value = serde_json::from_slice(&Messages.refusal(&refusal)).unwrap();
        assert_eq!(body["type"], "error");
        assert_eq!(body["error"]["origin"], "gateway");
        assert_eq!(body["error"]["code"], "no_room");
        assert!(body["error"]["message"]
            .as_str()
            .unwrap()
            .starts_with("pill.dev gateway: "));
        let event = String::from_utf8(Messages.refusal_event(&refusal)).unwrap();
        assert!(event.starts_with("event: error\ndata: {"));
        assert!(event.ends_with("\n\n"));
    }

    /// The hub away, or the gateway stopping, is never typed
    /// `overloaded_error` (which Claude Code counts as a 529 whatever the
    /// status); "no room" still is.
    #[test]
    fn a_hub_away_or_stopping_is_never_an_overloaded_error() {
        for fault in [Fault::HubAway, Fault::Stopping] {
            let refusal = Refusal::new(fault, "the hub cannot be asked now; try again").after(1);
            for bytes in [Messages.refusal(&refusal), Messages.refusal_event(&refusal)] {
                let text = String::from_utf8(bytes).unwrap();
                assert!(!text.contains("overloaded_error"), "{fault:?}: {text}");
                assert!(text.contains(r#""type":"api_error""#), "{fault:?}: {text}");
                assert!(text.contains(r#""origin":"gateway""#), "{fault:?}: {text}");
            }
        }
        for fault in [Fault::NoRoom, Fault::NoCredential, Fault::Again] {
            let body: Value = serde_json::from_slice(&Messages.refusal(&Refusal::new(fault, "x"))).unwrap();
            assert_eq!(body["error"]["type"], "overloaded_error", "{fault:?}");
        }
    }

    /// "No room" its caller is told not to send again (every account that
    /// serves the model not answering) is an `api_error`, never an
    /// `overloaded_error` Claude Code would send again as a 529, in the
    /// whole answer and in a stream's `error` event alike; still `no_room`
    /// of the gateway's. "No room" that may be sent again stays
    /// `overloaded_error`.
    #[test]
    fn no_room_not_to_be_sent_again_is_an_api_error_never_an_overloaded_error() {
        let down = Refusal::new(Fault::NoRoom, "every account that serves `m` is not answering right now").after(30).no_retry();
        for bytes in [Messages.refusal(&down), Messages.refusal_event(&down)] {
            let text = String::from_utf8(bytes).unwrap();
            assert!(!text.contains("overloaded_error"), "{text}");
            assert!(text.contains(r#""type":"api_error""#), "{text}");
            assert!(text.contains(r#""code":"no_room""#), "{text}");
            assert!(text.contains(r#""origin":"gateway""#), "{text}");
            assert!(text.contains("pill.dev gateway: every account that serves `m` is not answering right now"), "{text}");
        }
        let body: Value = serde_json::from_slice(&Messages.refusal(&down)).unwrap();
        assert_eq!(body["error"]["type"], "api_error");
        let again = Refusal::new(Fault::NoRoom, "every account that serves `m` is at a limit, with no end known");
        for bytes in [Messages.refusal(&again), Messages.refusal_event(&again)] {
            let text = String::from_utf8(bytes).unwrap();
            assert!(text.contains(r#""type":"overloaded_error""#), "{text}");
        }
    }
}
