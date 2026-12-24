//! Reading the sizes out of an answer while holding a bounded amount of it.
//!
//! A provider says how much a request used inside the answer itself: in a
//! field of a whole answer, or in an event of a streamed one. The gateway
//! reads that as the answer passes, without keeping the answer. Of every
//! document (a whole answer, or one event of a stream) it keeps only the
//! first and the last part, each of a fixed size, and looks for the `usage`
//! field there. An answer of any length costs the same memory, and nothing
//! of it is kept once the sizes are read.

use serde_json::Value;

/// The first part of a document kept for reading.
const HEAD: usize = 8 * 1024;
/// The last part kept.
const TAIL: usize = 32 * 1024;
/// The longest name of an event kept.
const NAME_MAX: usize = 64;

/// The first and last parts of one document.
#[derive(Debug, Default)]
pub struct Kept {
    head: Vec<u8>,
    tail: Vec<u8>,
    total: usize,
}

impl Kept {
    pub fn push(&mut self, mut bytes: &[u8]) {
        self.total += bytes.len();
        if self.head.len() < HEAD {
            let take = (HEAD - self.head.len()).min(bytes.len());
            self.head.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
        }
        if bytes.is_empty() {
            return;
        }
        if bytes.len() >= TAIL {
            self.tail.clear();
            self.tail.extend_from_slice(&bytes[bytes.len() - TAIL..]);
            return;
        }
        self.tail.extend_from_slice(bytes);
        if self.tail.len() > 2 * TAIL {
            let cut = self.tail.len() - TAIL;
            self.tail.drain(..cut);
        }
    }

    pub fn clear(&mut self) {
        self.head.clear();
        self.tail.clear();
        self.total = 0;
    }

    pub fn is_empty(&self) -> bool {
        self.total == 0
    }

    /// How many bytes are held now.
    pub fn held(&self) -> usize {
        self.head.len() + self.tail.len()
    }

    /// Whether everything pushed is still held, so that the two parts
    /// together are the whole document.
    pub fn whole(&self) -> bool {
        self.total == self.head.len() + self.tail.len()
    }

    /// The first bytes of the document.
    pub fn head(&self) -> &[u8] {
        &self.head
    }

    /// The last bytes of the document, past its head: empty for a document
    /// no longer than the head.
    pub fn tail(&self) -> &[u8] {
        &self.tail
    }

    /// The whole document, where all of it is still held.
    pub fn joined(&self) -> Option<Vec<u8>> {
        self.whole().then(|| [self.head.as_slice(), self.tail.as_slice()].concat())
    }
}

/// The last `usage` object in a document, if one can be read from the parts
/// kept.
///
/// The bytes `"usage"` followed by a colon can only be a key: inside a JSON
/// string a quote is written `\"`, so a key quoted in some text never
/// matches.
pub fn find_usage(kept: &Kept) -> Option<Value> {
    find_usage_at(kept, "usage")
}

/// The same, under another key (`usageMetadata`).
pub fn find_usage_at(kept: &Kept, key: &str) -> Option<Value> {
    let quoted = format!("\"{key}\"");
    let key = quoted.as_bytes();
    if kept.whole() && !kept.tail.is_empty() {
        // Nothing was let go, so the key may sit across the two parts.
        let mut all = Vec::with_capacity(kept.total);
        all.extend_from_slice(&kept.head);
        all.extend_from_slice(&kept.tail);
        return find_in(&[all.as_slice()], key);
    }
    // The end first: that is where the last word on sizes is.
    find_in(&[kept.tail.as_slice(), kept.head.as_slice()], key)
}

fn find_in(parts: &[&[u8]], key: &[u8]) -> Option<Value> {
    #[allow(non_snake_case)]
    let KEY: &[u8] = key;
    for part in parts {
        let mut end = part.len();
        while let Some(at) = rfind(&part[..end], KEY) {
            end = at;
            if at > 0 && part[at - 1] == b'\\' {
                continue;
            }
            let rest = &part[at + KEY.len()..];
            let Some(colon) = rest.iter().position(|b| !b.is_ascii_whitespace()) else {
                continue;
            };
            if rest[colon] != b':' {
                continue;
            }
            let mut values =
                serde_json::Deserializer::from_slice(&rest[colon + 1..]).into_iter::<Value>();
            if let Some(Ok(value)) = values.next() {
                if value.is_object() {
                    return Some(value);
                }
            }
        }
    }
    None
}

fn rfind(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if hay.len() < needle.len() {
        return None;
    }
    (0..=hay.len() - needle.len())
        .rev()
        .find(|&at| &hay[at..at + needle.len()] == needle)
}

/// The string under `"id"` inside the object a key opens (`"message"`,
/// `"response"`), or at the top level with no key, read from the first part
/// of a document only. Ids come early in what providers send, and only that
/// much is ever held.
pub fn nested_id(head: &[u8], outer: Option<&str>, key: &str) -> Option<String> {
    let mut from = 0;
    if let Some(outer) = outer {
        let quoted = format!("\"{outer}\"");
        let at = memmem(head, quoted.as_bytes())?;
        let rest = &head[at + quoted.len()..];
        let colon = rest.iter().position(|b| !b.is_ascii_whitespace())?;
        if rest[colon] != b':' {
            return None;
        }
        let open = rest[colon + 1..].iter().position(|b| !b.is_ascii_whitespace())?;
        if rest[colon + 1 + open] != b'{' {
            return None;
        }
        from = at + quoted.len() + colon + 1 + open + 1;
    }
    let quoted = format!("\"{key}\"");
    let window = &head[from..head.len().min(from + 4096)];
    let at = memmem(window, quoted.as_bytes())?;
    let rest = &window[at + quoted.len()..];
    let colon = rest.iter().position(|b| !b.is_ascii_whitespace())?;
    if rest[colon] != b':' {
        return None;
    }
    let mut values = serde_json::Deserializer::from_slice(&rest[colon + 1..]).into_iter::<String>();
    match values.next() {
        Some(Ok(id)) if !id.is_empty() && id.len() <= 256 => Some(id),
        _ => None,
    }
}

fn memmem(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if hay.len() < needle.len() {
        return None;
    }
    (0..=hay.len() - needle.len()).find(|&at| &hay[at..at + needle.len()] == needle)
}

/// Follows a stream of server-sent events as it passes.
///
/// It keeps the first and last parts of the event being read, hands each
/// finished event to the caller, and knows whether the stream stands
/// between two events, which is the only place the gateway may put
/// something of its own.
#[derive(Debug)]
pub struct SseScan {
    /// The first bytes of the line being read, until it is known whether
    /// it is a `data` line.
    start: Vec<u8>,
    line: Line,
    /// Bytes of the line being read so far.
    line_len: usize,
    /// The `data` of the event being read.
    event: Kept,
    /// The name of the event being read, from its `event` line.
    name: Vec<u8>,
    /// Whether the stream stands between two events.
    between: bool,
    /// The next byte of a `data` line is the first after its colon.
    skip_space: bool,
    /// Bytes read so far on lines that are not comments (`: ping`): what
    /// shows the provider is still answering, and not only keeping the
    /// line open.
    live: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Line {
    /// Not enough of it seen yet.
    Unknown,
    Data,
    /// The line that names the event.
    Name,
    Other,
}

impl Default for SseScan {
    fn default() -> Self {
        Self {
            start: Vec::with_capacity(8),
            line: Line::Unknown,
            line_len: 0,
            event: Kept::default(),
            name: Vec::new(),
            between: true,
            skip_space: false,
            live: 0,
        }
    }
}

impl SseScan {
    /// Whether the stream stands between two events.
    pub fn between_events(&self) -> bool {
        self.between
    }

    /// How many bytes are held now.
    pub fn held(&self) -> usize {
        self.event.held() + self.start.len() + self.name.len()
    }

    /// How many bytes so far were on lines that are not comments. A stream
    /// that sends only comments (`: ping`) says nothing: this does not
    /// grow.
    pub fn live(&self) -> u64 {
        self.live
    }

    /// Takes the next bytes of the stream. `on_event` is given the name
    /// and the `data` of every event that ends in them. The name is empty
    /// where the stream gave none.
    pub fn feed(&mut self, mut bytes: &[u8], mut on_event: impl FnMut(&str, &Kept)) {
        while !bytes.is_empty() {
            let (part, ended) = match bytes.iter().position(|b| *b == b'\n') {
                Some(at) => (&bytes[..at], true),
                None => (bytes, false),
            };
            bytes = &bytes[part.len() + usize::from(ended)..];
            self.part(part);
            if ended {
                self.end_line(&mut on_event);
            }
        }
    }

    fn part(&mut self, mut part: &[u8]) {
        if part.is_empty() {
            return;
        }
        self.between = false;
        self.line_len += part.len();
        // A comment is a line whose first byte is a colon.
        let comment = match self.start.first() {
            Some(first) => *first == b':',
            None => part[0] == b':',
        };
        // A carriage return alone ends a line: it says nothing either.
        if !comment && part.iter().any(|b| *b != b'\r') {
            self.live += part.len() as u64;
        }
        const DATA: &[u8] = b"data:";
        const NAME: &[u8] = b"event:";
        while self.line == Line::Unknown && !part.is_empty() {
            self.start.push(part[0]);
            part = &part[1..];
            let start = self.start.as_slice();
            self.line = if start == DATA {
                Line::Data
            } else if start == NAME {
                Line::Name
            } else if DATA.starts_with(start) || NAME.starts_with(start) {
                Line::Unknown
            } else {
                Line::Other
            };
            match self.line {
                Line::Data => {
                    if !self.event.is_empty() {
                        self.event.push(b"\n");
                    }
                    self.skip_space = true;
                }
                Line::Name => {
                    self.name.clear();
                    self.skip_space = true;
                }
                Line::Unknown | Line::Other => {}
            }
        }
        if part.is_empty() || !matches!(self.line, Line::Data | Line::Name) {
            return;
        }
        // One space after the colon is not part of the value.
        if std::mem::take(&mut self.skip_space) && part[0] == b' ' {
            part = &part[1..];
        }
        if self.line == Line::Data {
            self.event.push(part);
        } else {
            let room = NAME_MAX.saturating_sub(self.name.len());
            self.name.extend_from_slice(&part[..part.len().min(room)]);
        }
    }

    fn end_line(&mut self, on_event: &mut impl FnMut(&str, &Kept)) {
        // A line that is empty, or only a carriage return, ends an event.
        let blank = self.line_len == 0 || (self.line_len == 1 && self.start == b"\r");
        if blank {
            if !self.event.is_empty() {
                let name = std::str::from_utf8(&self.name).unwrap_or("");
                on_event(name.trim_end_matches('\r'), &self.event);
            }
            self.event.clear();
            self.name.clear();
            self.between = true;
        }
        self.start.clear();
        self.line = Line::Unknown;
        self.line_len = 0;
        self.skip_space = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kept(bytes: &[u8]) -> Kept {
        let mut kept = Kept::default();
        kept.push(bytes);
        kept
    }

    #[test]
    fn usage_is_read_from_a_short_document() {
        let usage = find_usage(&kept(
            br#"{"a":1,"usage":{"input_tokens":3,"output_tokens":5},"z":0}"#,
        ))
        .unwrap();
        assert_eq!(usage["input_tokens"], 3);
        assert_eq!(usage["output_tokens"], 5);
    }

    #[test]
    fn usage_is_read_from_the_end_of_a_long_document() {
        let mut body = br#"{"output":""#.to_vec();
        body.extend(std::iter::repeat_n(b'x', 400_000));
        body.extend_from_slice(
            br#"","usage" : {"input_tokens":11,"output_tokens":120000},"user":null}"#,
        );
        let mut k = Kept::default();
        for piece in body.chunks(1500) {
            k.push(piece);
        }
        assert!(k.held() <= HEAD + 2 * TAIL, "held {}", k.held());
        assert_eq!(find_usage(&k).unwrap()["output_tokens"], 120000);
    }

    #[test]
    fn a_key_quoted_inside_text_is_not_a_key() {
        // The text holds the words "usage": {...} as a caller might write
        // them; in JSON the quotes are escaped.
        let doc = br#"{"text":"say \"usage\": {\"input_tokens\": 99}","n":1}"#;
        assert_eq!(find_usage(&kept(doc)), None);
        let doc = br#"{"text":"say \"usage\": {\"input_tokens\": 99}","usage":{"input_tokens":1}}"#;
        assert_eq!(find_usage(&kept(doc)).unwrap()["input_tokens"], 1);
    }

    #[test]
    fn the_last_usage_wins() {
        let doc = br#"{"usage":{"output_tokens":1},"later":{"usage":{"output_tokens":2}}}"#;
        assert_eq!(find_usage(&kept(doc)).unwrap()["output_tokens"], 2);
    }

    fn events(chunks: &[&[u8]]) -> (Vec<String>, bool) {
        let mut scan = SseScan::default();
        let mut seen = Vec::new();
        for chunk in chunks {
            scan.feed(chunk, |_, event| {
                seen.push(String::from_utf8_lossy(event.head()).into_owned())
            });
        }
        (seen, scan.between_events())
    }

    #[test]
    fn events_are_found_however_the_bytes_are_cut() {
        let stream = b"event: a\ndata: {\"n\":1}\n\n: note\n\ndata:{\"n\":2}\r\n\r\nevent: c\ndata: one\ndata: two\n\n";
        let whole = events(&[stream]);
        assert_eq!(whole.0, vec!["{\"n\":1}", "{\"n\":2}\r", "one\ntwo"]);
        assert!(whole.1);
        for cut in 1..stream.len() {
            let (a, b) = stream.split_at(cut);
            assert_eq!(events(&[a, b]).0, whole.0, "cut at {cut}");
        }
        let bytes: Vec<&[u8]> = stream.chunks(1).collect();
        assert_eq!(events(&bytes), whole);
    }

    #[test]
    fn an_event_is_given_with_its_name_however_the_bytes_are_cut() {
        let stream = b"event: first\ndata: 1\n\ndata: 2\n\nevent:third\r\ndata: 3\r\n\r\nevent: eventually\nid: 7\ndata: 4\n\n: event: no\ndata: 5\n\n";
        let named = |chunks: &[&[u8]]| {
            let mut scan = SseScan::default();
            let mut seen = Vec::new();
            for chunk in chunks {
                scan.feed(chunk, |name, event| {
                    let data = String::from_utf8_lossy(event.head()).into_owned();
                    seen.push((name.to_owned(), data.trim_end().to_owned()));
                });
            }
            seen
        };
        let whole = named(&[stream]);
        let expected = [
            ("first", "1"),
            ("", "2"),
            ("third", "3"),
            ("eventually", "4"),
            ("", "5"),
        ];
        let expected: Vec<(String, String)> = expected
            .iter()
            .map(|(name, data)| (name.to_string(), data.to_string()))
            .collect();
        assert_eq!(whole, expected);
        for cut in 1..stream.len() {
            let (a, b) = stream.split_at(cut);
            assert_eq!(named(&[a, b]), expected, "cut at {cut}");
        }
        let bytes: Vec<&[u8]> = stream.chunks(1).collect();
        assert_eq!(named(&bytes), expected);
    }

    #[test]
    fn the_scan_knows_when_it_stands_between_events() {
        let mut scan = SseScan::default();
        assert!(scan.between_events());
        scan.feed(b"data: {\"a\":", |_, _| {});
        assert!(!scan.between_events());
        scan.feed(b"1}\n", |_, _| {});
        assert!(!scan.between_events());
        scan.feed(b"\n", |_, _| {});
        assert!(scan.between_events());
        scan.feed(b": a note", |_, _| {});
        assert!(!scan.between_events());
        scan.feed(b"\n\n", |_, _| {});
        assert!(scan.between_events());
    }

    #[test]
    fn comments_are_not_counted_as_life() {
        let mut scan = SseScan::default();
        scan.feed(b": ping\n\n: keep-alive\r\n\r\n", |_, _| {});
        assert_eq!(scan.live(), 0);
        // However the bytes are cut.
        for piece in b": OPENROUTER PROCESSING\n\n".chunks(1) {
            scan.feed(piece, |_, _| {});
        }
        assert_eq!(scan.live(), 0);
        scan.feed(b"event: ping\ndata: {}\n\n", |_, _| {});
        assert!(scan.live() > 0);
        let before = scan.live();
        scan.feed(b": ping\n\n", |_, _| {});
        assert_eq!(scan.live(), before);
    }

    #[test]
    fn a_huge_event_is_held_only_in_part() {
        let mut scan = SseScan::default();
        let mut sizes = Vec::new();
        scan.feed(b"data: {\"type\":\"done\",\"output\":\"", |_, _| {});
        let filler = vec![b'y'; 64 * 1024];
        for _ in 0..40 {
            scan.feed(&filler, |_, _| {});
            assert!(scan.held() <= HEAD + 2 * TAIL + 8);
        }
        scan.feed(b"\",\"usage\":{\"output_tokens\":7}}\n\n", |_, event| {
            sizes.push(
                find_usage(event).unwrap()["output_tokens"]
                    .as_u64()
                    .unwrap(),
            );
        });
        assert_eq!(sizes, vec![7]);
    }
}
