//! One JSON message as one line, for the line-at-a-time JSON-RPC Pill
//! speaks over stdio and sockets (a harness's tool server, a plugin).
//!
//! JSON allows U+2028 and U+2029 raw inside a string, and `serde_json`
//! writes them so. A peer that splits its input the way Node's
//! `node:readline` does ends a line at each, cutting the message in two:
//! neither half parses and its request waits for an answer that never
//! comes. So they go out escaped (`\u2028`, `\u2029`). Outside a string
//! JSON has neither, so only strings change, and they read back the same.

/// `message` as JSON with U+2028 and U+2029 escaped, then `\n`.
pub fn line(message: &impl serde::Serialize) -> serde_json::Result<Vec<u8>> {
    const LINE: [u8; 3] = [0xe2, 0x80, 0xa8];
    const PARAGRAPH: [u8; 3] = [0xe2, 0x80, 0xa9];
    let json = serde_json::to_vec(message)?;
    let mut line = Vec::with_capacity(json.len() + 1);
    let mut rest = json.as_slice();
    while let Some(at) = rest.windows(3).position(|three| three == LINE || three == PARAGRAPH) {
        line.extend_from_slice(&rest[..at]);
        line.extend_from_slice(if rest[at + 2] == LINE[2] { b"\\u2028" } else { b"\\u2029" });
        rest = &rest[at + 3..];
    }
    line.extend_from_slice(rest);
    line.push(b'\n');
    Ok(line)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    #[test]
    fn a_line_never_holds_a_raw_separator_and_reads_back_the_same() {
        let text = "one\u{2028}two\u{2029}three \u{e9}\u{1f600} \u{2027}\u{202a} \\u2028 already escaped\nnext";
        let message = json!({ "jsonrpc": "2.0", "id": 7, "params": { "text": text, "key\u{2028}": [text] } });
        let line = super::line(&message).unwrap();
        assert_eq!(line.iter().filter(|&&b| b == b'\n').count(), 1, "one line");
        assert_eq!(line.last(), Some(&b'\n'));
        let body = std::str::from_utf8(&line[..line.len() - 1]).unwrap();
        assert!(!body.contains('\u{2028}') && !body.contains('\u{2029}'), "{body}");
        assert!(body.contains(r"one\u2028two\u2029three") && body.contains('\u{1f600}'), "{body}");
        assert_eq!(serde_json::from_str::<Value>(body).unwrap(), message);
        let plain = json!({ "jsonrpc": "2.0", "id": 1, "result": {} });
        assert_eq!(super::line(&plain).unwrap(), [serde_json::to_vec(&plain).unwrap(), b"\n".to_vec()].concat());
    }
}
