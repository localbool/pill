//! A request's sizes in the canonical shape every usage count is made of
//! ([`pill_proto::usage::Tokens`]).
//!
//! What each format's `sizes` reads is as its provider reported it: the
//! Messages format's input leaves the cache reads out, the Responses
//! format's still holds them, and a Gemini answer's output holds the
//! thinking. Here they are brought to one convention, so nothing is counted
//! twice when they are summed.

use pill_proto::usage::Tokens;

use crate::hub::{RequestRecord, Sizes};

/// The canonical tokens of sizes recorded in `format`.
pub fn tokens(format: Option<&str>, sizes: &Sizes) -> Tokens {
    let n = |v: Option<u64>| v.unwrap_or(0);
    let write = n(sizes.cache_write);
    let long = n(sizes.cache_write_long).min(write);
    match format {
        // OpenAI: the input holds the cache reads (and writes, where given).
        Some("responses") | Some("chat") => {
            let read = n(sizes.cache_read);
            Tokens {
                input: n(sizes.input).saturating_sub(read).saturating_sub(write),
                output: n(sizes.output),
                reasoning: n(sizes.reasoning).min(n(sizes.output)),
                cache_read: read,
                cache_write_short: write - long,
                cache_write_long: long,
            }
        }
        // Anthropic and Gemini: the input is what was not read from the
        // cache already (the Gemini format's `sizes` takes the cache out),
        // and a Gemini output holds its thinking.
        _ => Tokens {
            input: n(sizes.input),
            output: n(sizes.output),
            reasoning: n(sizes.reasoning).min(n(sizes.output)),
            cache_read: n(sizes.cache_read),
            cache_write_short: write - long,
            cache_write_long: long,
        },
    }
}

/// The canonical tokens of a record.
pub fn of_record(record: &RequestRecord) -> Tokens {
    tokens(record.format.as_deref(), &record.sizes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::{gemini::Gemini, messages::Messages, responses::Responses, Format};
    use serde_json::json;

    /// Each format's recorded answer, read by its own `sizes`, then made
    /// canonical: the provider's own total comes out, never one with a part
    /// counted twice.
    #[test]
    fn each_format_comes_to_the_same_canonical_counts() {
        let anthropic = json!({"input_tokens": 12, "cache_read_input_tokens": 400, "cache_creation_input_tokens": 300,
            "cache_creation": {"ephemeral_5m_input_tokens": 200, "ephemeral_1h_input_tokens": 100}, "output_tokens": 55});
        let t = tokens(Some("messages"), &Messages.sizes(&anthropic));
        assert_eq!(t, pill_proto::usage::from_anthropic(&anthropic));
        assert_eq!((t.input, t.cache_read, t.cache_write_short, t.cache_write_long, t.output), (12, 400, 200, 100, 55));

        let openai = json!({"input_tokens": 100, "input_tokens_details": {"cached_tokens": 80},
            "output_tokens": 30, "output_tokens_details": {"reasoning_tokens": 20}, "total_tokens": 130});
        let t = tokens(Some("responses"), &Responses.sizes(&openai));
        assert_eq!(t, pill_proto::usage::from_openai_responses(&openai));
        assert_eq!(t.total(), 130);

        let gemini = json!({"promptTokenCount": 1000, "cachedContentTokenCount": 600, "candidatesTokenCount": 40, "thoughtsTokenCount": 60, "totalTokenCount": 1100});
        let t = tokens(Some("gemini"), &Gemini.sizes(&gemini));
        assert_eq!(t, pill_proto::usage::from_gemini(&gemini));
        assert_eq!((t.input, t.output, t.reasoning, t.total()), (400, 100, 60, 1100));
    }

    /// The gateway's reading and the importer's agree where a provider
    /// gives cache writes in parts: OpenAI's in the prompt, Anthropic's by
    /// lifetime with no total.
    #[test]
    fn cache_writes_come_to_the_same_counts_on_either_path() {
        let openai = json!({"input_tokens": 1000, "input_tokens_details": {"cached_tokens": 600, "cache_write_30m_tokens": 100, "cache_write_12h_tokens": 50}, "output_tokens": 10});
        assert_eq!(tokens(Some("responses"), &Responses.sizes(&openai)), pill_proto::usage::from_openai_responses(&openai));
        let anthropic = json!({"input_tokens": 3, "cache_creation": {"ephemeral_5m_input_tokens": 20, "ephemeral_1h_input_tokens": 10}, "output_tokens": 4});
        let t = tokens(Some("messages"), &Messages.sizes(&anthropic));
        assert_eq!(t, pill_proto::usage::from_anthropic(&anthropic));
        assert_eq!((t.cache_write_short, t.cache_write_long), (20, 10));
    }

    #[test]
    fn missing_figures_are_nothing_and_never_below_nothing() {
        let t = tokens(Some("responses"), &Sizes { input: Some(5), cache_read: Some(9), ..Sizes::default() });
        assert_eq!((t.input, t.cache_read), (0, 9));
        assert!(tokens(None, &Sizes::default()).is_empty());
    }
}
