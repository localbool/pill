//! The Gemini API's format: `POST /v1beta/models/<model>:generateContent`,
//! `:streamGenerateContent` and `:countTokens`.
//!
//! Unlike the other two formats it names its model in the path, not the
//! body, says whether it streams in the path too, and lets a caller put its
//! key in the query (`?key=`) as well as in `x-goog-api-key`. The gateway
//! reads all three from the path, takes the key out of the query before a
//! request goes on, and renames the model in the path. The body is never
//! read for a model and never changed.

use std::borrow::Cow;

use hyper::http::{HeaderMap, Method};
use serde_json::{json, Map, Value};

use super::{bearer, blank, blank_at, header_token, says_string, top, Format, Kept, PeekEvent, Route};
use crate::error::{Fault, Origin, Refusal};
use crate::hub::{KeyIn, Sizes};

pub struct Gemini;

/// The header this format's callers put a key in.
pub const KEY_HEADER: &str = "x-goog-api-key";

/// What Antigravity puts in [`KEY_HEADER`] when its key is a bearer.
const PLACEHOLDER_KEY: &str = "dummy_api_key";

/// The status word Google's errors carry beside the HTTP status.
fn status_word(fault: Fault) -> &'static str {
    match fault {
        Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded | Fault::TurnClosed => "UNAUTHENTICATED",
        Fault::NoSuchPath | Fault::NoSuchModel => "NOT_FOUND",
        Fault::NotServed => "UNIMPLEMENTED",
        Fault::BadRequest | Fault::TooLarge => "INVALID_ARGUMENT",
        Fault::NoRoom => "RESOURCE_EXHAUSTED",
        Fault::OutOfReach => "PERMISSION_DENIED",
        Fault::NoCredential | Fault::Again | Fault::HubAway | Fault::Stopping | Fault::Unreachable | Fault::Cut => "UNAVAILABLE",
        Fault::Slow | Fault::Silent | Fault::Deadline | Fault::CallerStalled => "DEADLINE_EXCEEDED",
    }
}

fn error(refusal: &Refusal) -> Value {
    json!({
        "error": {
            "code": refusal.fault.status(),
            "message": refusal.text(),
            "status": status_word(refusal.fault),
            "details": [{ "reason": refusal.fault.code(), "origin": refusal.fault.origin().as_str() }],
        }
    })
}

/// The model and the action of a path: `/v1beta/models/<model>:<action>`,
/// or the same under `/v1`. A model id may have a `/` in it, as a router's
/// do (`router/gemini-pro-high`, which Antigravity puts in the path as it is),
/// but no empty part, no `.` or `..` part, and no `%` or `\`: an escape
/// (`%2e%2e`, `%2F`) is a dot or a slash to whatever reads the path next.
fn parts(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix("/v1beta/models/").or_else(|| path.strip_prefix("/v1/models/"))?;
    let rest = rest.split('?').next().unwrap_or(rest);
    let (model, action) = rest.rsplit_once(':')?;
    let plain = !model.is_empty()
        && !model.contains(['%', '\\'])
        && model.split('/').all(|part| !part.is_empty() && part != "." && part != "..");
    (plain && !action.contains('/')).then_some((model, action))
}

impl Format for Gemini {
    fn name(&self) -> &'static str {
        "gemini"
    }

    fn route(&self, method: &Method, path: &str) -> Option<Route> {
        if method != Method::POST {
            return None;
        }
        match parts(path)?.1 {
            "generateContent" | "streamGenerateContent" => Some(Route::Ask),
            "countTokens" => Some(Route::Side),
            _ => None,
        }
    }

    fn token<'a>(&self, headers: &'a HeaderMap) -> Option<&'a str> {
        // The format's own header first. Antigravity on a gateway sends its
        // key as a bearer, with a placeholder in the header beside it
        // (`dummy_api_key`): only then does the bearer come first.
        match header_token(headers, KEY_HEADER) {
            Some(key) if key != PLACEHOLDER_KEY => Some(key),
            placeholder => bearer(headers).or(placeholder),
        }
    }

    fn token_headers(&self) -> &'static [&'static str] {
        &[KEY_HEADER, "authorization"]
    }

    fn query_token<'a>(&self, query: Option<&'a str>) -> Option<&'a str> {
        query?.split('&').find_map(|pair| pair.strip_prefix("key=")).filter(|key| !key.is_empty())
    }

    fn strip_query_token<'a>(&self, path_and_query: &'a str) -> Cow<'a, str> {
        let Some((path, query)) = path_and_query.split_once('?') else { return Cow::Borrowed(path_and_query) };
        if !query.split('&').any(|pair| pair == "key" || pair.starts_with("key=")) {
            return Cow::Borrowed(path_and_query);
        }
        let kept: Vec<&str> = query.split('&').filter(|pair| !(pair.is_empty() || *pair == "key" || pair.starts_with("key="))).collect();
        if kept.is_empty() {
            Cow::Owned(path.to_owned())
        } else {
            Cow::Owned(format!("{path}?{}", kept.join("&")))
        }
    }

    fn model_in_path<'a>(&self, path: &'a str) -> Option<&'a str> {
        parts(path).map(|(model, _)| model)
    }

    fn streamed_by_path(&self, path: &str) -> Option<bool> {
        parts(path).map(|(_, action)| action == "streamGenerateContent")
    }

    fn key_in(&self) -> KeyIn {
        KeyIn::Header(KEY_HEADER.into())
    }

    fn usage_key(&self) -> &'static str {
        "usageMetadata"
    }

    fn refusal(&self, refusal: &Refusal) -> Vec<u8> {
        serde_json::to_vec(&error(refusal)).unwrap_or_default()
    }

    fn refusal_event(&self, refusal: &Refusal) -> Vec<u8> {
        format!("data: {}\n\n", error(refusal)).into_bytes()
    }

    fn context_overflow(&self, message: &str) -> Vec<u8> {
        let body = json!({
            "error": {
                "code": 400,
                "message": message,
                "status": "INVALID_ARGUMENT",
                "details": [{ "reason": super::OVERFLOW_CODE, "origin": Origin::Provider.as_str() }],
            }
        });
        serde_json::to_vec(&body).unwrap_or_default()
    }

    fn last_events(&self) -> &'static [&'static str] {
        // No event is named: a chunk with a finish reason is the last.
        &[]
    }

    fn ends(&self, _name: &str, data: &[u8]) -> bool {
        // A finish reason on a candidate, a prompt blocked, or an error.
        if top::top_string(data, &["error"]).is_some() {
            return true;
        }
        let Ok(value) = serde_json::from_slice::<Value>(data) else {
            // Only the head of a long event is held: look for the keys,
            // with a reason in them (`"finishReason": null` is none).
            return says_string(data, "finishReason") || says_string(data, "blockReason");
        };
        let said = |reason: Option<&Value>| reason.and_then(Value::as_str).is_some_and(|r| !r.is_empty());
        value.get("error").is_some_and(|error| !blank(error))
            || value
                .get("candidates")
                .and_then(Value::as_array)
                .is_some_and(|candidates| candidates.iter().any(|c| said(c.get("finishReason"))))
            || said(value.get("promptFeedback").and_then(|f| f.get("blockReason")))
    }

    fn ends_kept(&self, name: &str, event: &Kept) -> bool {
        if let Some(whole) = event.joined() {
            return self.ends(name, &whole);
        }
        // A long last chunk: its finish reason comes after its text, so it
        // is looked for in the last part held as well as the first.
        self.ends(name, event.head()) || says_string(event.tail(), "finishReason") || says_string(event.tail(), "blockReason")
    }

    fn peek_event(&self, _name: &str, data: &[u8]) -> PeekEvent {
        use PeekEvent::{Structural, Substantive};
        let Ok(Value::Object(chunk)) = serde_json::from_slice::<Value>(data) else {
            return Substantive;
        };
        if chunk.get("error").is_some_and(|error| !blank(error)) {
            return Substantive;
        }
        if chunk.get("promptFeedback").is_some_and(|f| !blank_at(f, "blockReason")) {
            return Substantive;
        }
        let candidates = match chunk.get("candidates") {
            None | Some(Value::Null) => return Structural,
            Some(Value::Array(candidates)) => candidates,
            Some(_) => return Substantive,
        };
        let says = candidates.iter().any(|candidate| {
            // Only a normal stop is framing: any other reason (the token
            // limit, a safety block, a malformed call) is the provider's
            // last word, never asked for again.
            let refused = match candidate.get("finishReason") {
                None | Some(Value::Null) => false,
                Some(Value::String(reason)) => !reason.is_empty() && !NORMAL_STOPS.contains(&reason.as_str()),
                Some(_) => true,
            };
            // A part with anything in it: text, a thought, a call, data.
            let parts = candidate.get("content").and_then(|c| c.get("parts"));
            let said = match parts {
                None | Some(Value::Null) => false,
                Some(Value::Array(parts)) => parts.iter().any(|part| match part {
                    Value::Object(part) => part.values().any(|value| !blank(value)),
                    other => !blank(other),
                }),
                Some(_) => true,
            };
            refused || said
        });
        if says {
            Substantive
        } else {
            Structural
        }
    }

    fn sizes(&self, usage: &Value) -> Sizes {
        let n = |key: &str| usage.get(key).and_then(Value::as_u64);
        let output = match (n("candidatesTokenCount"), n("thoughtsTokenCount")) {
            (None, None) => None,
            (a, b) => Some(a.unwrap_or(0) + b.unwrap_or(0)),
        };
        // Google's prompt count holds the cached part already: the input is
        // what was not read from the cache, as in the Messages format, so
        // input and cache read are never counted twice.
        let cached = n("cachedContentTokenCount");
        let input = n("promptTokenCount").map(|prompt| prompt.saturating_sub(cached.unwrap_or(0)));
        Sizes {
            input,
            output,
            cache_read: cached,
            cache_write: None,
            reasoning: n("thoughtsTokenCount"),
            cache_write_long: None,
            prompt: n("promptTokenCount"),
            fast: None,
            geo_us: None,
        }
    }

    fn message_id(&self, head: &[u8], _whole: bool) -> Option<String> {
        // Every chunk carries it at the top level; a Cloud Code answer is
        // unwrapped before it is read.
        top::top_string(head, &["responseId"])
    }

    fn list_entry(&self, _name: &str, _entry: &mut Map<String, Value>) {}

    fn list_frame(&self, names: &[String], list: &mut Map<String, Value>) {
        let models: Vec<Value> = names
            .iter()
            .map(|name| {
                json!({
                    "name": format!("models/{name}"),
                    "displayName": name,
                    "supportedGenerationMethods": ["generateContent", "streamGenerateContent", "countTokens"],
                })
            })
            .collect();
        list.insert("models".into(), Value::Array(models));
    }

    fn ask_path(&self) -> &'static str {
        "/v1beta/models"
    }

    fn ask_path_for(&self, model: &str) -> String {
        format!("/v1beta/models/{model}:generateContent")
    }

    fn list_path(&self) -> &'static str {
        "/v1beta/models"
    }

    fn smallest(&self, _model: &str) -> Vec<u8> {
        let body = json!({
            "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
            "generationConfig": {"maxOutputTokens": 1},
        });
        serde_json::to_vec(&body).unwrap_or_default()
    }
}

/// The finish reasons of an answer that simply ended. Any other is the
/// provider's own word on why it stopped.
const NORMAL_STOPS: &[&str] = &["STOP", "FINISH_REASON_UNSPECIFIED"];

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::http::HeaderValue;

    #[test]
    fn its_paths_model_and_stream_are_in_the_path() {
        let f = Gemini;
        let ask = "/v1beta/models/gemini-2.5-pro:streamGenerateContent";
        assert_eq!(f.route(&Method::POST, ask), Some(Route::Ask));
        assert_eq!(f.route(&Method::POST, "/v1beta/models/gemini-2.5-pro:generateContent"), Some(Route::Ask));
        assert_eq!(f.route(&Method::POST, "/v1/models/gemini-2.5-pro:generateContent"), Some(Route::Ask));
        assert_eq!(f.route(&Method::POST, "/v1beta/models/gemini-2.5-pro:countTokens"), Some(Route::Side));
        assert_eq!(f.route(&Method::GET, ask), None);
        assert_eq!(f.route(&Method::POST, "/v1beta/models/gemini-2.5-pro:embedContent"), None);
        assert_eq!(f.route(&Method::POST, "/v1/messages"), None);
        assert_eq!(f.model_in_path(ask), Some("gemini-2.5-pro"));
        assert_eq!(f.model_in_path("/v1beta/models/gemini-pro(high):generateContent"), Some("gemini-pro(high)"));
        assert_eq!(f.streamed_by_path(ask), Some(true));
        assert_eq!(f.streamed_by_path("/v1beta/models/m:generateContent"), Some(false));
        assert!(f.is_streamed(ask, Some(false)), "the path decides, not the body");
        assert_eq!(f.ask_path_for("m"), "/v1beta/models/m:generateContent");
        // A router's id with a `/`, as Antigravity sends it on a gateway.
        let routed = "/v1beta/models/router/gemini-pro-high:streamGenerateContent?alt=sse";
        assert_eq!(f.route(&Method::POST, routed), Some(Route::Ask));
        assert_eq!(f.model_in_path(routed), Some("router/gemini-pro-high"));
        assert_eq!(f.streamed_by_path(routed), Some(true));
        for bad in ["/v1beta/models/%2e%2e/m:generateContent", "/v1beta/models/a%2Fm:generateContent", "/v1beta/models/%2E%2E:generateContent", "/v1beta/models/a\\m:generateContent", "/v1beta/models//m:generateContent", "/v1beta/models/a//m:generateContent", "/v1beta/models/../m:generateContent", "/v1beta/models/a/./m:generateContent", "/v1beta/models/m/:generateContent"] {
            assert_eq!(f.route(&Method::POST, bad), None, "{bad}");
        }
        assert_eq!(super::super::path_with_model(routed, "router/gemini-pro-high", "gemini-pro"), "/v1beta/models/gemini-pro:streamGenerateContent?alt=sse");
    }

    #[test]
    fn its_token_is_a_header_a_query_or_a_bearer_and_the_query_is_stripped() {
        let f = Gemini;
        let mut headers = HeaderMap::new();
        headers.insert("x-goog-api-key", HeaderValue::from_static("tok-a"));
        assert_eq!(f.token(&headers), Some("tok-a"));
        let mut headers = HeaderMap::new();
        headers.insert("authorization", HeaderValue::from_static("Bearer tok-b"));
        assert_eq!(f.token(&headers), Some("tok-b"));
        // Antigravity on a gateway: its key as a bearer, a placeholder beside it.
        headers.insert("x-goog-api-key", HeaderValue::from_static("dummy_api_key"));
        assert_eq!(f.token(&headers), Some("tok-b"));
        // A real key in the header beside some other bearer: the header's.
        headers.insert("x-goog-api-key", HeaderValue::from_static("tok-real"));
        assert_eq!(f.token(&headers), Some("tok-real"));
        let mut placeholder_alone = HeaderMap::new();
        placeholder_alone.insert("x-goog-api-key", HeaderValue::from_static("dummy_api_key"));
        assert_eq!(f.token(&placeholder_alone), Some("dummy_api_key"), "unknown, then refused as such");
        assert_eq!(f.query_token(Some("alt=sse&key=tok-c")), Some("tok-c"));
        assert_eq!(f.query_token(Some("alt=sse")), None);
        assert_eq!(f.strip_query_token("/v1beta/models/m:streamGenerateContent?alt=sse&key=tok-c"), "/v1beta/models/m:streamGenerateContent?alt=sse");
        assert_eq!(f.strip_query_token("/v1beta/models/m:generateContent?key=tok-c"), "/v1beta/models/m:generateContent");
        assert_eq!(f.strip_query_token("/v1beta/models/m:generateContent?alt=sse"), "/v1beta/models/m:generateContent?alt=sse");
        assert_eq!(f.token_headers(), &["x-goog-api-key", "authorization"]);
    }

    #[test]
    fn its_sizes_and_its_end() {
        let f = Gemini;
        let usage = json!({"promptTokenCount": 10, "candidatesTokenCount": 5, "thoughtsTokenCount": 3, "cachedContentTokenCount": 4});
        let sizes = f.sizes(&usage);
        // The prompt's 10 hold the 4 read from the cache: 6 more came in.
        assert_eq!((sizes.input, sizes.output, sizes.cache_read, sizes.reasoning), (Some(6), Some(8), Some(4), Some(3)));
        assert_eq!(f.sizes(&json!({"promptTokenCount": 10})).input, Some(10));
        assert_eq!(f.sizes(&json!({"promptTokenCount": 3, "cachedContentTokenCount": 5})).input, Some(0), "never below nothing");
        assert_eq!(f.sizes(&json!({"cachedContentTokenCount": 5})).input, None);
        assert_eq!(f.sizes(&json!({"promptTokenCount": 1})).output, None);
        assert!(f.ends("", br#"{"candidates":[{"content":{},"finishReason":"STOP"}]}"#));
        assert!(!f.ends("", br#"{"candidates":[{"content":{"parts":[{"text":"x"}]}}]}"#));
        assert!(f.ends("", br#"{"error":{"code":429}}"#));
        assert_eq!(f.usage_key(), "usageMetadata");
        // A prompt blocked ends it; a reason that is null or empty does not.
        assert!(f.ends("", br#"{"promptFeedback":{"blockReason":"SAFETY"}}"#));
        assert!(!f.ends("", br#"{"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":null}]}"#));
        assert!(!f.ends("", br#"{"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":""}]}"#));
        assert!(!f.ends("", br#"{"candidates":[],"error":null}"#));
        // Only the head of a long event: the keys, with a reason in them.
        assert!(f.ends("", br#"{"candidates":[{"finishReason": "STOP","content":{"parts":[{"text":"xxx"#));
        assert!(!f.ends("", br#"{"candidates":[{"finishReason": null,"content":{"parts":[{"text":"xxx"#));
        assert!(!f.ends("", br#"{"candidates":[{"content":{"parts":[{"text":"say \"finishReason\": \"STOP\" xxx"#));
    }

    #[test]
    fn a_long_last_chunk_is_read_to_its_end() {
        let f = Gemini;
        let long = "y".repeat(100 * 1024);
        let kept = |doc: String| {
            let mut kept = Kept::default();
            for piece in doc.as_bytes().chunks(4096) {
                kept.push(piece);
            }
            kept
        };
        let last = format!(r#"{{"candidates":[{{"content":{{"parts":[{{"text":"{long}"}}]}},"finishReason":"STOP"}}],"usageMetadata":{{"promptTokenCount":1}}}}"#);
        assert!(!f.ends("", kept(last.clone()).head()), "the head alone does not say");
        assert!(f.ends_kept("", &kept(last)));
        let not_last = format!(r#"{{"candidates":[{{"content":{{"parts":[{{"text":"{long}"}}]}},"finishReason":null}}]}}"#);
        assert!(!f.ends_kept("", &kept(not_last)));
        let short = r#"{"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":"MAX_TOKENS"}]}"#;
        assert!(f.ends_kept("", &kept(short.to_owned())));
    }

    #[test]
    fn its_framing_is_told_from_what_an_answer_says() {
        use PeekEvent::{Structural, Substantive};
        let f = Gemini;
        for data in [
            r#"{"candidates":[],"usageMetadata":{"promptTokenCount":3}}"#,
            r#"{"usageMetadata":{"promptTokenCount":3}}"#,
            r#"{"candidates":[{"content":{"role":"model","parts":[{"text":""}]}}]}"#,
            r#"{"candidates":[{"content":{"role":"model"},"finishReason":"STOP"}]}"#,
            r#"{"candidates":[{"content":{"role":"model"},"finishReason":"FINISH_REASON_UNSPECIFIED"}]}"#,
        ] {
            assert_eq!(f.peek_event("", data.as_bytes()), Structural, "{data}");
        }
        for data in [
            r#"{"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}"#,
            r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"f","args":{}}}]}}]}"#,
            r#"{"candidates":[{"content":{"parts":[{"text":"","thought":true}]}}]}"#,
            r#"{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"image/png","data":"AA"}}]}}]}"#,
            r#"{"candidates":[{"content":{"parts":[]},"finishReason":"SAFETY"}]}"#,
            r#"{"candidates":[{"content":{"role":"model"},"finishReason":"MAX_TOKENS"}],"usageMetadata":{"thoughtsTokenCount":1000}}"#,
            r#"{"candidates":[{"content":{"role":"model"},"finishReason":"MALFORMED_FUNCTION_CALL"}]}"#,
            r#"{"candidates":[{"content":{"role":"model"},"finishReason":"IMAGE_OTHER"}]}"#,
            r#"{"candidates":[{"content":{"role":"model"},"finishReason":"OTHER"}]}"#,
            r#"{"promptFeedback":{"blockReason":"SAFETY"}}"#,
            r#"{"error":{"code":500}}"#,
            "not json",
        ] {
            assert_eq!(f.peek_event("", data.as_bytes()), Substantive, "{data}");
        }
    }

    #[test]
    fn its_refusal_reads_as_googles_errors_do() {
        let body: Value = serde_json::from_slice(&Gemini.refusal(&Refusal::new(Fault::NoRoom, "full"))).unwrap();
        assert_eq!(body["error"]["status"], "RESOURCE_EXHAUSTED");
        assert_eq!(body["error"]["code"], Fault::NoRoom.status());
        assert!(String::from_utf8(Gemini.refusal_event(&Refusal::new(Fault::Cut, "cut"))).unwrap().starts_with("data: {"));
        let small: Value = serde_json::from_slice(&Gemini.smallest("m")).unwrap();
        assert_eq!(small["generationConfig"]["maxOutputTokens"], 1);
    }
}
