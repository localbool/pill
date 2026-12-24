//! OpenAI's chat completions: `POST /v1/chat/completions`.
//!
//! Antigravity's CLI speaks it to a gateway (`AGY_LLM_GATEWAY_WIRE_PROTOCOL
//! =openai`). An OpenAI-compatible API provider serves it beside
//! `/v1/responses`, so a request in this format goes to an API provider of
//! the `responses` format, as the caller sent it: no format is turned into
//! another, and a sign-in never serves it ([`crate::pick::serves_format`]).

use hyper::http::Method;
use serde_json::{json, Map, Value};

use super::{blank, blank_at, says_string, top, Format, Kept, ModelIn, Peek, PeekEvent, Route};
use crate::error::{Fault, Refusal};
use crate::hub::Sizes;

pub struct Chat;

/// The word OpenAI's errors use for each kind of refusal.
fn kind(fault: Fault) -> &'static str {
    match fault {
        Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded | Fault::TurnClosed => "authentication_error",
        Fault::OutOfReach => "permission_error",
        Fault::NoSuchPath | Fault::NotServed | Fault::NoSuchModel | Fault::BadRequest | Fault::TooLarge => "invalid_request_error",
        Fault::NoRoom | Fault::NoCredential | Fault::Again | Fault::HubAway | Fault::Stopping => "service_unavailable_error",
        Fault::Slow | Fault::Silent | Fault::Deadline | Fault::CallerStalled => "timeout_error",
        Fault::Unreachable | Fault::Cut => "server_error",
    }
}

fn error(refusal: &Refusal) -> Value {
    json!({
        "error": {
            "message": refusal.text(),
            "type": kind(refusal.fault),
            "param": null,
            "code": refusal.fault.code(),
            "origin": refusal.fault.origin().as_str(),
        }
    })
}

impl Format for Chat {
    fn name(&self) -> &'static str {
        "chat"
    }

    fn route(&self, method: &Method, path: &str) -> Option<Route> {
        (method == Method::POST && path == "/v1/chat/completions").then_some(Route::Ask)
    }

    fn refusal(&self, refusal: &Refusal) -> Vec<u8> {
        serde_json::to_vec(&error(refusal)).unwrap_or_default()
    }

    fn refusal_event(&self, refusal: &Refusal) -> Vec<u8> {
        format!("data: {}\n\n", error(refusal)).into_bytes()
    }

    fn context_overflow(&self, message: &str) -> Vec<u8> {
        serde_json::to_vec(&super::openai_overflow(message)).unwrap_or_default()
    }

    fn last_events(&self) -> &'static [&'static str] {
        // No event is named: `data: [DONE]` ends the stream.
        &[]
    }

    fn ends(&self, _name: &str, data: &[u8]) -> bool {
        // `[DONE]`, an error, or a choice with a finish reason: the usage
        // may come in a chunk of its own after the finish reason, and some
        // compatible providers close the stream there without `[DONE]`.
        if data.trim_ascii() == b"[DONE]" || top::top_string(data, &["error"]).is_some() {
            return true;
        }
        match serde_json::from_slice::<Value>(data) {
            Ok(value) => {
                value.get("error").is_some_and(Value::is_object)
                    || value.get("choices").and_then(Value::as_array).is_some_and(|choices| {
                        choices.iter().any(|c| c.get("finish_reason").and_then(Value::as_str).is_some_and(|r| !r.is_empty()))
                    })
            }
            // Only the head of a long chunk is held: look for the key, with
            // a reason in it (`"finish_reason": null` is none).
            Err(_) => says_string(data, "finish_reason"),
        }
    }

    fn ends_kept(&self, name: &str, event: &Kept) -> bool {
        if let Some(whole) = event.joined() {
            return self.ends(name, &whole);
        }
        // A long chunk: its finish reason comes after its content.
        self.ends(name, event.head()) || says_string(event.tail(), "finish_reason")
    }

    fn peek_event(&self, _name: &str, data: &[u8]) -> PeekEvent {
        use PeekEvent::{Structural, Substantive};
        if data.trim_ascii() == b"[DONE]" {
            return Structural;
        }
        let Ok(Value::Object(chunk)) = serde_json::from_slice::<Value>(data) else {
            return Substantive;
        };
        if chunk.get("error").is_some_and(|error| !blank(error)) {
            return Substantive;
        }
        // No choices: the usage-only chunk, or one that says nothing.
        let choices = match chunk.get("choices") {
            None | Some(Value::Null) => return Structural,
            Some(Value::Array(choices)) => choices,
            Some(_) => return Substantive,
        };
        let says = choices.iter().any(|choice| {
            // Only a normal stop is framing: any other reason (a filter, the
            // token limit, a tool call) is the provider's last word.
            match choice.get("finish_reason") {
                None | Some(Value::Null) => {}
                Some(Value::String(reason)) if reason.is_empty() || reason == "stop" => {}
                Some(_) => return true,
            }
            // A whole message or a legacy completion's text in a chunk.
            if !blank_at(choice, "message") || !blank_at(choice, "text") {
                return true;
            }
            // Anything in the delta but its role: content, reasoning, a
            // refusal, a tool call, or a field not known here.
            match choice.get("delta") {
                None | Some(Value::Null) => false,
                Some(Value::Object(delta)) => delta.iter().any(|(key, value)| key != "role" && !blank(value)),
                Some(_) => true,
            }
        });
        if says {
            Substantive
        } else {
            Structural
        }
    }

    fn sizes(&self, usage: &Value) -> Sizes {
        let n = |key: &str| usage.get(key).and_then(Value::as_u64);
        let inner = |outer: &str, key: &str| usage.get(outer).and_then(|d| d.get(key)).and_then(Value::as_u64);
        // OpenAI-compatible providers say it in more than one way: the
        // Chat Completions names, the Responses names, and Anthropic's or
        // DeepSeek's names for the cache's part.
        let read = inner("prompt_tokens_details", "cached_tokens")
            .or_else(|| inner("input_tokens_details", "cached_tokens"))
            .or_else(|| n("cache_read_input_tokens"))
            .or_else(|| n("prompt_cache_hit_tokens"));
        let write = inner("prompt_tokens_details", "cache_write_tokens").or_else(|| n("cache_creation_input_tokens"));
        // As in the Responses format, the prompt holds the cached part;
        // only an answer in Anthropic's own words (`input_tokens` beside
        // `cache_read_input_tokens`) leaves it out, and it is added back.
        let anthropic = n("prompt_tokens").is_none() && n("input_tokens").is_some() && (n("cache_read_input_tokens").is_some() || n("cache_creation_input_tokens").is_some());
        let input = match n("prompt_tokens").or_else(|| n("input_tokens")) {
            Some(input) if anthropic => Some(input + read.unwrap_or(0) + write.unwrap_or(0)),
            other => other,
        };
        Sizes {
            input,
            output: n("completion_tokens").or_else(|| n("output_tokens")),
            cache_read: read,
            cache_write: write,
            reasoning: inner("completion_tokens_details", "reasoning_tokens").or_else(|| inner("output_tokens_details", "reasoning_tokens")),
            cache_write_long: None,
            prompt: input,
            fast: None,
            geo_us: None,
        }
    }

    fn message_id(&self, head: &[u8], _whole: bool) -> Option<String> {
        // Every chunk, and a whole answer, carries it at the top level.
        top::top_string(head, &["id"])
    }

    fn list_entry(&self, _name: &str, _entry: &mut Map<String, Value>) {}

    fn list_frame(&self, _names: &[String], _list: &mut Map<String, Value>) {}

    fn ask_path(&self) -> &'static str {
        "/v1/chat/completions"
    }

    fn smallest(&self, model: &str) -> Vec<u8> {
        let body = json!({"model": model, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 16});
        serde_json::to_vec(&body).unwrap_or_default()
    }
}

/// A streamed request that does not ask for its usage, made to: OpenAI's
/// Chat Completions stream says what an answer used only when asked
/// (`stream_options.include_usage`), and without it nothing could be
/// counted. The body with `"include_usage":true` put in, and the request's
/// [`Peek`] for it (the model's name moved where the bytes before it grew),
/// or None where nothing is to be done: not a stream, its usage asked for
/// or turned down already, a `stream_options` that is no object, a body
/// that is not one JSON object. Every other byte stays as it came.
pub fn with_usage(body: &[u8], peek: &Peek) -> Option<(Vec<u8>, Peek)> {
    if peek.stream != Some(true) || peek.model_in != ModelIn::Body {
        return None;
    }
    let parsed: Value = serde_json::from_slice(body).ok()?;
    let object = parsed.as_object()?;
    let (at, add): (usize, Vec<u8>) = match object.get("stream_options") {
        None => {
            // Before the closing brace: `,"stream_options":{...}`.
            let end = body.iter().rposition(|b| *b == b'}')?;
            let comma = if object.is_empty() { "" } else { "," };
            (end, format!("{comma}\"stream_options\":{{\"include_usage\":true}}").into_bytes())
        }
        Some(Value::Object(options)) if !options.contains_key("include_usage") => {
            let mut top = top::Top::new(&["stream_options"]);
            top.feed(body);
            let found = top.found(0).filter(|found| found.what == top::What::Nested)?;
            let open = found.at.start as usize;
            (body.get(open) == Some(&b'{')).then_some(())?;
            let comma = if options.is_empty() { "" } else { "," };
            (open + 1, format!("\"include_usage\":true{comma}").into_bytes())
        }
        _ => return None,
    };
    let mut out = Vec::with_capacity(body.len() + add.len());
    out.extend_from_slice(&body[..at]);
    out.extend_from_slice(&add);
    out.extend_from_slice(&body[at..]);
    let mut moved = peek.clone();
    if at <= peek.model_at.start {
        moved.model_at = peek.model_at.start + add.len()..peek.model_at.end + add.len();
    }
    Some((out, moved))
}

/// The most of a stream [`StripUsage`] holds while it waits for an event's
/// end: past it, what it holds is passed on as it is.
const STRIP_HOLD_MOST: usize = 1 << 20;

/// A Chat Completions stream whose usage the gateway asked for, the caller
/// not: its bytes held to whole events, and the usage-only chunk the
/// provider adds (`choices: []` with `usage`) let go of, so the caller gets
/// the stream it asked for. Every other byte is passed on as it came.
#[derive(Default)]
pub struct StripUsage {
    held: Vec<u8>,
}

impl StripUsage {
    /// Takes the next bytes of the stream: what to pass on now, and how many
    /// bytes were let go of.
    pub fn take(&mut self, bytes: &[u8]) -> (Vec<u8>, usize) {
        self.held.extend_from_slice(bytes);
        let mut out = Vec::with_capacity(self.held.len());
        let mut dropped = 0;
        let mut from = 0;
        while let Some(end) = event_end(&self.held[from..]) {
            let event = &self.held[from..from + end];
            if is_usage_only(event) {
                dropped += event.len();
            } else {
                out.extend_from_slice(event);
            }
            from += end;
        }
        self.held.drain(..from);
        if self.held.len() > STRIP_HOLD_MOST {
            out.append(&mut self.held);
        }
        (out, dropped)
    }

    /// The stream ended: what is still held, passed on as it is.
    pub fn rest(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.held)
    }
}

/// Where the first whole event in `bytes` ends: past the empty line after
/// it (`\n\n`, or with `\r\n` line ends).
fn event_end(bytes: &[u8]) -> Option<usize> {
    let mut at = 0;
    while let Some(nl) = bytes[at..].iter().position(|b| *b == b'\n') {
        let next = at + nl + 1;
        match &bytes[next..] {
            [b'\n', ..] => return Some(next + 1),
            [b'\r', b'\n', ..] => return Some(next + 2),
            _ => at = next,
        }
    }
    None
}

/// Whether an event is the usage-only chunk: its data a JSON object with an
/// empty `choices` and a `usage`. One carrying an error (an object or a
/// string, as [`Chat::ends`] reads it) never is: it is never held back.
fn is_usage_only(event: &[u8]) -> bool {
    let mut data = Vec::new();
    for line in event.split(|b| *b == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if let Some(rest) = line.strip_prefix(b"data:") {
            if !data.is_empty() {
                data.push(b'\n');
            }
            data.extend_from_slice(rest.strip_prefix(b" ").unwrap_or(rest));
        }
    }
    let Ok(Value::Object(chunk)) = serde_json::from_slice::<Value>(&data) else { return false };
    // An error that happens to carry an empty `choices` and a `usage` is the
    // caller's to read, never held back; an `"error": null` says none.
    !chunk.get("error").is_some_and(|error| error.is_string() || error.is_object())
        && chunk.get("choices").and_then(Value::as_array).is_some_and(Vec::is_empty)
        && chunk.get("usage").is_some_and(Value::is_object)
}


#[cfg(test)]
mod tests {
    use super::*;
    use hyper::http::HeaderMap;

    #[test]
    fn its_path() {
        assert_eq!(Chat.route(&Method::POST, "/v1/chat/completions"), Some(Route::Ask));
        assert_eq!(Chat.route(&Method::GET, "/v1/chat/completions"), None);
        assert_eq!(Chat.route(&Method::POST, "/v1/responses"), None);
        assert_eq!(Chat.route(&Method::POST, "/v1/chat/completions/x"), None);
    }

    #[test]
    fn the_token_is_a_bearer() {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", "Bearer abc".parse().unwrap());
        assert_eq!(Chat.token(&headers), Some("abc"));
    }

    #[test]
    fn done_a_finish_reason_or_an_error_ends_a_stream() {
        assert!(Chat.ends("", b"[DONE]"));
        assert!(Chat.ends("", b" [DONE] "));
        // A compatible provider may close the stream after the finish
        // reason without `[DONE]`.
        assert!(Chat.ends("", br#"{"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#));
        assert!(Chat.ends("", br#"{"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"length"}]}"#));
        assert!(!Chat.ends("", br#"{"id":"c1","choices":[{"index":0,"delta":{"content":"x"},"finish_reason":null}]}"#));
        assert!(!Chat.ends("", br#"{"id":"c1","choices":[{"index":0,"delta":{"content":"x"},"finish_reason":""}]}"#));
        assert!(!Chat.ends("", br#"{"id":"c1","choices":[],"usage":{"prompt_tokens":1}}"#));
        assert!(Chat.ends("", br#"{"error":{"message":"bad","type":"invalid_request_error"}}"#));
        // Only the head of a long chunk.
        assert!(Chat.ends("", br#"{"choices":[{"finish_reason": "stop","delta":{"content":"xxx"#));
        assert!(!Chat.ends("", br#"{"choices":[{"finish_reason": null,"delta":{"content":"xxx"#));
    }

    #[test]
    fn a_long_last_chunk_is_read_to_its_end() {
        let long = "y".repeat(100 * 1024);
        let kept = |doc: String| {
            let mut kept = Kept::default();
            for piece in doc.as_bytes().chunks(4096) {
                kept.push(piece);
            }
            kept
        };
        let last = format!(r#"{{"choices":[{{"index":0,"delta":{{"content":"{long}"}},"finish_reason":"stop"}}]}}"#);
        assert!(!Chat.ends("", kept(last.clone()).head()));
        assert!(Chat.ends_kept("", &kept(last)));
        let not_last = format!(r#"{{"choices":[{{"index":0,"delta":{{"content":"{long}"}},"finish_reason":null}}]}}"#);
        assert!(!Chat.ends_kept("", &kept(not_last)));
    }

    #[test]
    fn sizes_are_read_from_its_usage() {
        let usage = json!({"prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens": 80},
            "completion_tokens": 30, "completion_tokens_details": {"reasoning_tokens": 20}, "total_tokens": 130});
        assert_eq!(
            Chat.sizes(&usage),
            Sizes { input: Some(100), output: Some(30), cache_read: Some(80), reasoning: Some(20), prompt: Some(100), ..Sizes::default() }
        );
        let tokens = crate::usage::tokens(Some("chat"), &Chat.sizes(&usage));
        assert_eq!((tokens.input, tokens.cache_read, tokens.output, tokens.total()), (20, 80, 30, 130));
    }

    /// OpenAI-compatible providers' other names for the same counts: the
    /// Responses names, Anthropic's (its input leaves the cache out) and
    /// DeepSeek's for the cache's part.
    #[test]
    fn sizes_are_read_under_every_name_a_compatible_provider_uses() {
        let responses = json!({"input_tokens": 100, "input_tokens_details": {"cached_tokens": 80}, "output_tokens": 30, "output_tokens_details": {"reasoning_tokens": 20}});
        let tokens = crate::usage::tokens(Some("chat"), &Chat.sizes(&responses));
        assert_eq!((tokens.input, tokens.cache_read, tokens.output, tokens.reasoning), (20, 80, 30, 20));
        let anthropic = json!({"input_tokens": 12, "cache_read_input_tokens": 400, "cache_creation_input_tokens": 300, "output_tokens": 55});
        let tokens = crate::usage::tokens(Some("chat"), &Chat.sizes(&anthropic));
        assert_eq!((tokens.input, tokens.cache_read, tokens.cache_write_short, tokens.output, tokens.total()), (12, 400, 300, 55, 767));
        let compatible = json!({"prompt_tokens": 500, "completion_tokens": 9, "cache_read_input_tokens": 300, "cache_creation_input_tokens": 100});
        let tokens = crate::usage::tokens(Some("chat"), &Chat.sizes(&compatible));
        assert_eq!((tokens.input, tokens.cache_read, tokens.cache_write_short, tokens.total()), (100, 300, 100, 509), "the prompt holds them");
        let deepseek = json!({"prompt_tokens": 90, "completion_tokens": 10, "prompt_cache_hit_tokens": 60, "prompt_cache_miss_tokens": 30});
        let tokens = crate::usage::tokens(Some("chat"), &Chat.sizes(&deepseek));
        assert_eq!((tokens.input, tokens.cache_read, tokens.total()), (30, 60, 100));
        // Nothing said: nothing read.
        assert_eq!(Chat.sizes(&json!({})), Sizes::default());
    }

    fn peeked(body: &[u8]) -> Peek {
        crate::format::peek(body).unwrap()
    }

    /// A streamed request is asked for its usage, every other byte as it
    /// came and the model's place moved with what was put before it; one
    /// that asks already, turns it down, or is no stream is left alone.
    #[test]
    fn a_stream_is_asked_for_its_usage_unless_it_says_otherwise() {
        let body = br#"{"model":"m-1","stream":true,"messages":[{"role":"user","content":"}"}] }"#;
        let (out, peek) = with_usage(body, &peeked(body)).unwrap();
        let text = std::str::from_utf8(&out).unwrap();
        assert_eq!(text, r#"{"model":"m-1","stream":true,"messages":[{"role":"user","content":"}"}] ,"stream_options":{"include_usage":true}}"#);
        assert_eq!(peek, peeked(&out));
        // Options without it: put in them; the model after them moves.
        let body = br#"{"stream_options": {"x": 1}, "stream": true, "model": "m-2"}"#;
        let (out, peek) = with_usage(body, &peeked(body)).unwrap();
        assert_eq!(std::str::from_utf8(&out).unwrap(), r#"{"stream_options": {"include_usage":true,"x": 1}, "stream": true, "model": "m-2"}"#);
        assert_eq!(peek, peeked(&out));
        assert_eq!(&out[peek.model_at.clone()], br#""m-2""#);
        let body = br#"{"model":"m","stream":true,"stream_options":{}}"#;
        let (out, _) = with_usage(body, &peeked(body)).unwrap();
        assert_eq!(std::str::from_utf8(&out).unwrap(), r#"{"model":"m","stream":true,"stream_options":{"include_usage":true}}"#);
        for left in [
            &br#"{"model":"m","stream":true,"stream_options":{"include_usage":false}}"#[..],
            br#"{"model":"m","stream":true,"stream_options":{"include_usage":true}}"#,
            br#"{"model":"m","stream":true,"stream_options":null}"#,
            br#"{"model":"m","stream":false}"#,
            br#"{"model":"m"}"#,
        ] {
            assert_eq!(with_usage(left, &peeked(left)), None, "{}", std::str::from_utf8(left).unwrap());
        }
    }

    /// The usage-only chunk is let go of wherever the stream's pieces fall,
    /// and nothing else: a chunk with choices, `[DONE]`, comments and a
    /// usage-only chunk with no usage pass as they came.
    #[test]
    fn the_usage_only_chunk_is_let_go_of_and_nothing_else() {
        let text = "data: {\"id\":\"c1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"}}],\"usage\":null}\n\n: keep-alive\n\ndata: {\"id\":\"c1\",\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}\r\n\r\ndata: {\"id\":\"c1\",\"choices\":[],\"usage\":null}\n\ndata: [DONE]\n\n";
        let usage = "data: {\"id\":\"c1\",\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}\r\n\r\n";
        let want = text.replace(usage, "");
        for size in [1, 2, 7, 64, text.len()] {
            let mut strip = StripUsage::default();
            let (mut out, mut dropped) = (Vec::new(), 0);
            for piece in text.as_bytes().chunks(size) {
                let (passed, gone) = strip.take(piece);
                out.extend(passed);
                dropped += gone;
            }
            out.extend(strip.rest());
            assert_eq!(String::from_utf8(out).unwrap(), want, "pieces of {size}");
            assert_eq!(dropped, usage.len());
        }
        // An event cut off by the stream's end is passed on as it is.
        let mut strip = StripUsage::default();
        assert!(strip.take(b"data: {\"choices\":[],\"usage\":{}}").0.is_empty());
        assert_eq!(strip.rest(), b"data: {\"choices\":[],\"usage\":{}}");
    }

    /// An error that carries an empty `choices` and a `usage` is the
    /// caller's to read: it is never let go of.
    #[test]
    fn an_error_with_usage_is_never_let_go_of() {
        for event in [
            "data: {\"error\":{\"message\":\"overloaded\"},\"choices\":[],\"usage\":{\"prompt_tokens\":3}}\n\n",
            "data: {\"error\":\"overloaded\",\"choices\":[],\"usage\":{}}\n\n",
        ] {
            let mut strip = StripUsage::default();
            let (passed, dropped) = strip.take(event.as_bytes());
            assert_eq!(String::from_utf8(passed).unwrap(), event);
            assert_eq!(dropped, 0);
            assert!(!is_usage_only(event.as_bytes()));
        }
        // `"error": null` on every chunk says no error: the usage-only
        // chunk is still held back.
        assert!(is_usage_only(b"data: {\"error\":null,\"choices\":[],\"usage\":{\"prompt_tokens\":3}}\n\n"));
    }

    #[test]
    fn the_answers_id_is_read_from_a_chunk() {
        assert_eq!(Chat.message_id(br#"{"id":"chatcmpl-1","object":"chat.completion.chunk"}"#, false).as_deref(), Some("chatcmpl-1"));
    }

    #[test]
    fn its_framing_is_told_from_what_an_answer_says() {
        use PeekEvent::{Structural, Substantive};
        for data in [
            "[DONE]",
            r#"{"id":"c","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[]},"finish_reason":null}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#,
            r#"{"id":"c","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":0}}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"content":""}}],"error":null}"#,
        ] {
            assert_eq!(Chat.peek_event("", data.as_bytes()), Structural, "{data}");
        }
        for data in [
            r#"{"id":"c","choices":[{"index":0,"delta":{"content":"hi"}}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"reasoning_content":"hm"}}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"reasoning":"hm"}}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"refusal":"no"}}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"f"}}]}}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"content_filter"}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"content":""},"finish_reason":"length"}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}"#,
            r#"{"id":"c","choices":[{"index":0,"delta":{"audio":{"data":"x"}}}]}"#,
            r#"{"error":{"message":"overloaded"}}"#,
            "not json",
        ] {
            assert_eq!(Chat.peek_event("", data.as_bytes()), Substantive, "{data}");
        }
    }

    #[test]
    fn a_refusal_reads_as_openais_error() {
        let refusal = Refusal::new(Fault::NoSuchModel, "no account serves gpt-x");
        let body: Value = serde_json::from_slice(&Chat.refusal(&refusal)).unwrap();
        assert_eq!(body["error"]["type"], "invalid_request_error");
        let event = String::from_utf8(Chat.refusal_event(&refusal)).unwrap();
        assert!(event.starts_with("data: {") && event.ends_with("\n\n"), "{event}");
    }
}
