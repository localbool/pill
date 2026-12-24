//! Reading the top level of a JSON object as it arrives.
//!
//! The gateway needs two or three values out of a document it must not
//! hold: the model's name and the `stream` field of a request, the kind of
//! an event. [`Top`] is given the document's bytes in whatever pieces they
//! come, follows only how deep it stands and whether it is inside a string,
//! and notes the values of the keys it was asked for where they sit at the
//! top level. It keeps those values and nothing else of the document, so a
//! request of any size costs the same to read.
//!
//! It says where each value stands, so the bytes of a name can be replaced
//! without the document being written out again. It does not check that
//! the document is good JSON beyond what following it takes: what a
//! provider would refuse is the provider's to refuse.

use std::ops::Range;

/// The longest key looked at. `stream` with every letter written as an
/// escape is 36 bytes: a longer key cannot be one of ours.
const KEY_MAX: usize = 48;
/// The longest value kept.
const VALUE_MAX: usize = 1024;

/// What kind of value a key held.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    /// A string. `raw` is it as it stands, quotes and escapes included.
    String,
    /// A number, `true`, `false` or `null`, as it stands.
    Plain,
    /// An object or an array. Nothing of it is kept.
    Nested,
    /// A string or a number longer than is kept.
    Long,
}

/// One value found at the top level.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub what: What,
    /// The value as it stands in the document. Empty when it is nested or
    /// too long.
    pub raw: Vec<u8>,
    /// Where it stands, counted from the document's first byte. For a
    /// nested value, only where it begins.
    pub at: Range<u64>,
}

impl Found {
    /// The string, read out of its quotes and escapes.
    pub fn string(&self) -> Option<String> {
        match self.what {
            What::String => serde_json::from_slice(&self.raw).ok(),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum At {
    /// Before the opening brace.
    Start,
    /// After the opening brace: a key or the closing brace.
    First,
    /// After a comma: a key.
    Key,
    InKey,
    /// After a key: its colon.
    Colon,
    /// After the colon: the value's first byte.
    Value,
    InString,
    InPlain,
    /// Inside an object or an array below the top.
    Nested,
    NestedString,
    /// After a value: a comma or the closing brace.
    After,
    /// After the closing brace.
    End,
    /// Not an object that can be followed. Nothing more is read.
    Bad,
}

/// Follows a JSON object's top level and keeps the values of a few keys.
#[derive(Debug)]
pub struct Top {
    keys: &'static [&'static str],
    found: Vec<Option<Found>>,
    times: Vec<u32>,
    at: At,
    /// Bytes taken so far.
    pos: u64,
    /// How deep below the top level.
    depth: u32,
    /// The byte before was a backslash inside a string.
    escape: bool,
    key: Vec<u8>,
    key_long: bool,
    key_escaped: bool,
    /// The key whose value is being read, if it is one asked for.
    want: Option<usize>,
    value: Vec<u8>,
    value_long: bool,
    value_from: u64,
    /// Something other than space came after the closing brace.
    trailing: bool,
}

impl Top {
    pub fn new(keys: &'static [&'static str]) -> Self {
        Self {
            keys,
            found: vec![None; keys.len()],
            times: vec![0; keys.len()],
            at: At::Start,
            pos: 0,
            depth: 0,
            escape: false,
            key: Vec::new(),
            key_long: false,
            key_escaped: false,
            want: None,
            value: Vec::new(),
            value_long: false,
            value_from: 0,
            trailing: false,
        }
    }

    /// The value of the key at this place in the list given to [`Top::new`],
    /// once all of it has been read. The last, if the key came twice.
    pub fn found(&self, key: usize) -> Option<&Found> {
        self.found.get(key).and_then(Option::as_ref)
    }

    /// How many times the key has come at the top level.
    pub fn times(&self, key: usize) -> u32 {
        self.times.get(key).copied().unwrap_or(0)
    }

    /// The bytes given are not a JSON object that can be followed.
    pub fn bad(&self) -> bool {
        self.at == At::Bad
    }

    /// The object's closing brace has been read.
    pub fn ended(&self) -> bool {
        self.at == At::End
    }

    /// Something other than space came after the closing brace.
    pub fn trailing(&self) -> bool {
        self.trailing
    }

    /// How many bytes have been taken.
    pub fn taken(&self) -> u64 {
        self.pos
    }

    /// Takes the next bytes of the document.
    pub fn feed(&mut self, bytes: &[u8]) {
        let base = self.pos;
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            match self.at {
                At::Bad => break,
                At::Start => match b {
                    b'{' => self.at = At::First,
                    _ if b.is_ascii_whitespace() => {}
                    _ => self.at = At::Bad,
                },
                At::First | At::Key => match b {
                    b'"' => {
                        self.key.clear();
                        self.key_long = false;
                        self.key_escaped = false;
                        self.escape = false;
                        self.at = At::InKey;
                    }
                    b'}' if self.at == At::First => self.at = At::End,
                    _ if b.is_ascii_whitespace() => {}
                    _ => self.at = At::Bad,
                },
                At::InKey => {
                    if self.escape {
                        self.escape = false;
                        self.keep_key(&[b]);
                    } else if b == b'\\' {
                        self.escape = true;
                        self.key_escaped = true;
                        self.keep_key(&[b]);
                    } else if b == b'"' {
                        self.want = self.wanted();
                        self.at = At::Colon;
                    } else {
                        let run = plain_run(&bytes[i..]);
                        self.keep_key(&bytes[i..i + run]);
                        i += run;
                        continue;
                    }
                }
                At::Colon => match b {
                    b':' => self.at = At::Value,
                    _ if b.is_ascii_whitespace() => {}
                    _ => self.at = At::Bad,
                },
                At::Value => match b {
                    _ if b.is_ascii_whitespace() => {}
                    b'"' => {
                        self.begin_value(base + i as u64);
                        self.keep_value(&[b]);
                        self.escape = false;
                        self.at = At::InString;
                    }
                    b'{' | b'[' => {
                        if let Some(key) = self.want.take() {
                            let from = base + i as u64;
                            self.note(key, What::Nested, Vec::new(), from..from);
                        }
                        self.depth = 1;
                        self.at = At::Nested;
                    }
                    b'}' | b']' | b',' | b':' => self.at = At::Bad,
                    _ => {
                        self.begin_value(base + i as u64);
                        self.keep_value(&[b]);
                        self.at = At::InPlain;
                    }
                },
                At::InString => {
                    if self.escape {
                        self.escape = false;
                        self.keep_value(&[b]);
                    } else if b == b'\\' {
                        self.escape = true;
                        self.keep_value(&[b]);
                    } else if b == b'"' {
                        self.keep_value(&[b]);
                        self.end_value(What::String, base + i as u64 + 1);
                        self.at = At::After;
                    } else {
                        let run = plain_run(&bytes[i..]);
                        self.keep_value(&bytes[i..i + run]);
                        i += run;
                        continue;
                    }
                }
                At::InPlain => {
                    if b == b',' || b == b'}' || b.is_ascii_whitespace() {
                        self.end_value(What::Plain, base + i as u64);
                        self.at = At::After;
                        // The byte that ended it is read again as what
                        // follows a value.
                        continue;
                    }
                    if matches!(b, b'"' | b'{' | b'[' | b']' | b':') {
                        self.at = At::Bad;
                    } else {
                        self.keep_value(&[b]);
                    }
                }
                At::Nested => {
                    let rest = &bytes[i..];
                    let run = rest
                        .iter()
                        .position(|b| matches!(b, b'"' | b'{' | b'[' | b'}' | b']'))
                        .unwrap_or(rest.len());
                    if run > 0 {
                        i += run;
                        continue;
                    }
                    match b {
                        b'"' => {
                            self.escape = false;
                            self.at = At::NestedString;
                        }
                        b'{' | b'[' => self.depth += 1,
                        _ => {
                            self.depth -= 1;
                            if self.depth == 0 {
                                self.at = At::After;
                            }
                        }
                    }
                }
                At::NestedString => {
                    if self.escape {
                        self.escape = false;
                    } else if b == b'\\' {
                        self.escape = true;
                    } else if b == b'"' {
                        self.at = At::Nested;
                    } else {
                        i += plain_run(&bytes[i..]);
                        continue;
                    }
                }
                At::After => match b {
                    b',' => self.at = At::Key,
                    b'}' => self.at = At::End,
                    _ if b.is_ascii_whitespace() => {}
                    _ => self.at = At::Bad,
                },
                At::End => {
                    if !b.is_ascii_whitespace() {
                        self.trailing = true;
                    }
                }
            }
            i += 1;
        }
        self.pos = base + bytes.len() as u64;
    }

    fn keep_key(&mut self, bytes: &[u8]) {
        if self.key.len() + bytes.len() > KEY_MAX {
            self.key_long = true;
        } else {
            self.key.extend_from_slice(bytes);
        }
    }

    /// Which of the keys asked for the key just read is, if any.
    fn wanted(&self) -> Option<usize> {
        if self.key_long {
            return None;
        }
        if !self.key_escaped {
            return self.keys.iter().position(|k| k.as_bytes() == self.key);
        }
        // Written with escapes: read it as a reader of JSON would.
        let mut quoted = Vec::with_capacity(self.key.len() + 2);
        quoted.push(b'"');
        quoted.extend_from_slice(&self.key);
        quoted.push(b'"');
        let key: String = serde_json::from_slice(&quoted).ok()?;
        self.keys.iter().position(|k| *k == key)
    }

    fn begin_value(&mut self, from: u64) {
        self.value.clear();
        self.value_long = false;
        self.value_from = from;
    }

    fn keep_value(&mut self, bytes: &[u8]) {
        if self.want.is_none() || self.value_long {
            return;
        }
        if self.value.len() + bytes.len() > VALUE_MAX {
            self.value_long = true;
            self.value.clear();
        } else {
            self.value.extend_from_slice(bytes);
        }
    }

    fn end_value(&mut self, what: What, end: u64) {
        let Some(key) = self.want.take() else {
            return;
        };
        let what = if self.value_long { What::Long } else { what };
        let raw = std::mem::take(&mut self.value);
        self.note(key, what, raw, self.value_from..end);
    }

    fn note(&mut self, key: usize, what: What, raw: Vec<u8>, at: Range<u64>) {
        self.times[key] += 1;
        self.found[key] = Some(Found { what, raw, at });
    }
}

/// How many bytes from the start of `bytes` are neither a quote nor a
/// backslash: the inside of a string up to the next byte that matters.
fn plain_run(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .position(|b| *b == b'"' || *b == b'\\')
        .unwrap_or(bytes.len())
}

/// The string a key holds at the top level of a document, of which only
/// the first part may be at hand.
pub fn top_string(part: &[u8], key: &'static [&'static str; 1]) -> Option<String> {
    let mut top = Top::new(key);
    for piece in part.chunks(256) {
        top.feed(piece);
        if top.times(0) > 0 || top.bad() || top.ended() {
            break;
        }
    }
    top.found(0)?.string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEYS: &[&str] = &["model", "stream"];

    fn read(doc: &[u8], cut: usize) -> Top {
        let mut top = Top::new(KEYS);
        for piece in doc.chunks(cut.max(1)) {
            top.feed(piece);
        }
        top
    }

    #[test]
    fn values_are_found_at_the_top_level_however_the_bytes_are_cut() {
        let doc = br#" { "input" : [{"model":"inner","stream":false}, "a \"model\": \"quoted\" "], "model" :  "small-one" , "n": -1.5e3, "stream":true , "last": {"x": [1, {"y": "}"}]} } "#;
        let text = std::str::from_utf8(doc).unwrap();
        for cut in [doc.len(), 1, 2, 3, 7, 16] {
            let top = read(doc, cut);
            assert!(top.ended() && !top.bad() && !top.trailing(), "cut {cut}");
            let model = top.found(0).unwrap();
            assert_eq!(model.what, What::String);
            assert_eq!(model.string().as_deref(), Some("small-one"));
            let at = model.at.start as usize..model.at.end as usize;
            assert_eq!(&text[at], "\"small-one\"");
            let stream = top.found(1).unwrap();
            assert_eq!(
                (stream.what, stream.raw.as_slice()),
                (What::Plain, &b"true"[..])
            );
            assert_eq!(
                &text[stream.at.start as usize..stream.at.end as usize],
                "true"
            );
            assert_eq!((top.times(0), top.times(1)), (1, 1));
            assert_eq!(top.taken(), doc.len() as u64);
        }
    }

    #[test]
    fn a_value_is_known_as_soon_as_it_has_passed() {
        let mut top = Top::new(KEYS);
        top.feed(br#"{"model":"small"#);
        assert!(top.found(0).is_none());
        top.feed(br#"-one""#);
        assert_eq!(top.found(0).unwrap().string().as_deref(), Some("small-one"));
        assert!(!top.ended());
        // A plain value ends with what follows it.
        top.feed(br#","stream":tru"#);
        assert!(top.found(1).is_none());
        top.feed(b"e");
        assert!(top.found(1).is_none());
        top.feed(b"}");
        assert_eq!(top.found(1).unwrap().raw, b"true");
        assert!(top.ended());
    }

    #[test]
    fn a_key_written_with_escapes_is_the_same_key() {
        let top = read(br#"{"mod\u0065l":"a","\u0073tr\u0065am":false}"#, 5);
        assert_eq!(top.found(0).unwrap().string().as_deref(), Some("a"));
        assert_eq!(top.found(1).unwrap().raw, b"false");
        // And one that only looks like it is not.
        let top = read(br#"{"model\\":"a","Model":"b","model ":"c"}"#, 4);
        assert_eq!(top.times(0), 0);
    }

    #[test]
    fn a_key_that_comes_twice_is_counted() {
        let top = read(br#"{"model":"a","x":1,"model":"b"}"#, 6);
        assert_eq!(top.times(0), 2);
        assert_eq!(top.found(0).unwrap().string().as_deref(), Some("b"));
    }

    #[test]
    fn what_a_value_is_is_said() {
        let top = read(br#"{"model":{"name":"a"},"stream":[true]}"#, 3);
        assert_eq!(top.found(0).unwrap().what, What::Nested);
        assert_eq!(top.found(1).unwrap().what, What::Nested);
        let top = read(br#"{"model":7,"stream":null}"#, 3);
        assert_eq!(top.found(0).unwrap().what, What::Plain);
        assert_eq!(top.found(0).unwrap().string(), None);
        assert_eq!(top.found(1).unwrap().raw, b"null");
        let long = format!(r#"{{"model":"{}"}}"#, "m".repeat(5000));
        let top = read(long.as_bytes(), 700);
        assert_eq!(top.found(0).unwrap().what, What::Long);
        assert!(top.found(0).unwrap().raw.is_empty());
        assert_eq!(top.found(0).unwrap().at, 9..5011);
    }

    #[test]
    fn what_is_not_an_object_is_said_to_be_bad() {
        for doc in [
            &b"not json"[..],
            b"[1,2]",
            b"\"model\"",
            b"{model:1}",
            b"{\"model\" \"a\"}",
            b"{\"model\":}",
            b"{\"model\":\"a\" \"b\":1}",
            b"{\"a\":1,}",
        ] {
            assert!(read(doc, 3).bad(), "{}", String::from_utf8_lossy(doc));
        }
        let cut_short = read(br#"{"model":"a","input":["#, 4);
        assert!(!cut_short.bad() && !cut_short.ended());
        assert!(read(b"{}", 1).ended());
        assert!(read(b"{} x", 1).trailing());
        assert!(!read(b"{} \n", 1).trailing());
    }

    #[test]
    fn a_long_document_costs_no_more_than_a_short_one() {
        let mut top = Top::new(KEYS);
        top.feed(br#"{"model":"small-one","input":""#);
        let filler = vec![b'x'; 64 * 1024];
        for _ in 0..64 {
            top.feed(&filler);
        }
        top.feed(br#"","stream":true}"#);
        assert!(top.ended());
        assert_eq!(top.found(1).unwrap().raw, b"true");
        assert!(top.key.capacity() <= 64 && top.value.capacity() <= 2 * VALUE_MAX);
    }

    #[test]
    fn the_kind_of_an_event_is_read_from_its_first_part() {
        const TYPE: &[&str; 1] = &["type"];
        let event =
            br#"{"type":"response.completed","response":{"type":"inner","output":"cut off he"#;
        assert_eq!(
            top_string(event, TYPE).as_deref(),
            Some("response.completed")
        );
        assert_eq!(
            top_string(br#"{"n":1,"type":"b"}"#, TYPE).as_deref(),
            Some("b")
        );
        assert_eq!(top_string(br#"{"delta":{"type":"text"}}"#, TYPE), None);
        assert_eq!(top_string(br#"{"type":7}"#, TYPE), None);
        assert_eq!(top_string(b"[DONE]", TYPE), None);
    }
}
