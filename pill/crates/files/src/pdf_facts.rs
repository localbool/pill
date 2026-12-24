//! What a PDF says of itself, read from its bytes alone, bounded (MM-2):
//! whether it is whole (`%PDF-` near its head, `%%EOF` near its tail),
//! whether it is encrypted, and how many pages it has.
//!
//! Shared word for word by the Claude driver (`zeron-harness`, before it
//! sends a PDF natively) and the hub's ingest (`pill-files`, which keeps
//! the facts on the attachment so the hub routes by them): one file, two
//! crates (`zeron-harness` includes this file by `#[path]`; it lives under
//! `pill/` so that tree builds on its own), so the two never disagree. It
//! needs `std` and `flate2` alone.
//!
//! Deliberately small: no full parser. The page count is the document
//! catalog's page tree root's `/Count`, the definition latest in the file
//! winning (incremental updates, raw or in a FlateDecode object stream,
//! `/ObjStm`, opened within a bound: [`INFLATE_MOST`]); with no catalog
//! named, the page leaves (`/Type /Page`) counted, but only when every
//! object stream was read. A PDF it cannot read a whole count from says
//! `None`, and a caller fails closed on it.

use std::collections::HashMap;
use std::io::Read;

/// What [`inspect`] found.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PdfFacts {
    /// `%PDF-` within its first [`HEAD_WITHIN`] bytes and `%%EOF` within
    /// its last [`TAIL_WITHIN`]: else it is cut short or no PDF.
    pub whole: bool,
    /// Its trailer (or cross-reference stream) names an `/Encrypt`
    /// dictionary: no model reads it.
    pub encrypted: bool,
    /// Its pages, where they could be read.
    pub pages: Option<u32>,
}

/// How far into a PDF its `%PDF-` header may sit (readers take a preamble).
pub const HEAD_WITHIN: usize = 1024;

/// How near its end a PDF's last `%%EOF` must sit.
pub const TAIL_WITHIN: usize = 2048;

/// The most bytes every object stream of one PDF inflates to, together: a
/// stream that would inflate past it (a zip bomb) is left unread.
pub const INFLATE_MOST: usize = 4 << 20;

/// The most objects one object stream is read for.
const OBJSTM_OBJECTS_MOST: usize = 100_000;

/// What `bytes`, a whole file, says of itself as a PDF.
pub fn inspect(bytes: &[u8]) -> PdfFacts {
    let head = &bytes[..bytes.len().min(HEAD_WITHIN)];
    let tail = &bytes[bytes.len().saturating_sub(TAIL_WITHIN)..];
    let whole = find(head, b"%PDF-").is_some() && find(tail, b"%%EOF").is_some();
    if !whole {
        return PdfFacts {
            whole,
            encrypted: false,
            pages: None,
        };
    }
    PdfFacts {
        whole,
        encrypted: encrypted(bytes),
        pages: pages(bytes),
    }
}

/// Whether a trailer or a cross-reference stream's dictionary names an
/// `/Encrypt` entry: a key followed by a reference (`5 0 R`) or a
/// dictionary (`<<`). Neither is ever compressed or encrypted itself, so
/// the raw bytes hold it; text that merely says `/Encrypt` in an
/// uncompressed page reads as encrypted too, failing closed.
fn encrypted(bytes: &[u8]) -> bool {
    let mut from = 0;
    while let Some(at) = find(&bytes[from..], b"/Encrypt") {
        let rest = &bytes[from + at + b"/Encrypt".len()..];
        if !rest.first().is_some_and(|b| is_regular(*b)) {
            let value = skip_ws(rest);
            if value.starts_with(b"<<") || reference(value).is_some() {
                return true;
            }
        }
        from += at + 1;
    }
    false
}

/// Its page count: the catalog's page tree root's `/Count`. Where no
/// `/Root` is named at all, its page leaves counted, but only when every
/// object stream was read: a leaf in one left unread would go uncounted.
/// `None` (fail closed) when a named `/Root`, its `/Pages` or its
/// `/Count` cannot be read, or when leaves cannot be counted whole.
fn pages(bytes: &[u8]) -> Option<u32> {
    let (inflated, unread) = object_streams(bytes);
    let objects = objects(bytes, &inflated);
    if let Some(root) = last_reference(bytes, b"/Root") {
        // A catalog named: its own page tree's count, or nothing. Never
        // the leaves seen, which may be some of many.
        let catalog = objects.get(&root)?;
        let tree = objects.get(&key_reference(catalog, b"/Pages")?)?;
        let count = match key_value(tree, b"/Count")? {
            Value::Int(n) => n,
            Value::Ref(id) => int_at(skip_ws(objects.get(&id)?))?,
        };
        return u32::try_from(count).ok();
    }
    if unread {
        return None;
    }
    let leaves = objects.values().filter(|body| is_page_leaf(body)).count();
    (leaves > 0).then(|| u32::try_from(leaves).unwrap_or(u32::MAX))
}

/// Every object written in the file's raw bytes (`N G obj … endobj`), by
/// its number, its body and where it starts, in the file's order.
fn raw_objects(bytes: &[u8]) -> Vec<(u32, &[u8], usize)> {
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = find(&bytes[from..], b" obj") {
        let start = from + at;
        from = start + 4;
        if bytes.get(start + 4).is_some_and(|b| is_regular(*b)) {
            continue; // ` objects`, not ` obj`
        }
        let Some(number) = object_number(&bytes[..start]) else {
            continue;
        };
        let body_start = start + 4;
        let end = find(&bytes[body_start..], b"endobj").map_or(bytes.len(), |e| body_start + e);
        found.push((number, &bytes[body_start..end], start));
        from = from.max(end);
    }
    found
}

/// An object stream, inflated: its data, where its first object starts
/// (`/First`), and where the stream itself sits in the file.
struct ObjectStream {
    data: Vec<u8>,
    first: usize,
    at: usize,
}

/// Every FlateDecode object stream, inflated within [`INFLATE_MOST`]
/// together, and whether any was left unread (it did not inflate, named
/// no `/First`, or the budget ran out): then some objects are not seen.
fn object_streams(bytes: &[u8]) -> (Vec<ObjectStream>, bool) {
    let mut budget = INFLATE_MOST;
    let mut unread = false;
    let mut streams = Vec::new();
    for (_, body, at) in raw_objects(bytes) {
        if !is_object_stream(body) {
            continue;
        }
        let first = match key_value(dictionary(body), b"/First") {
            Some(Value::Int(first)) => usize::try_from(first).ok(),
            _ => None,
        };
        match (
            first,
            stream_data(body).and_then(|raw| inflate(raw, &mut budget)),
        ) {
            (Some(first), Some(data)) => streams.push(ObjectStream { data, first, at }),
            _ => unread = true,
        }
    }
    (streams, unread)
}

/// Every object's body by its number, the definition latest in the file
/// winning (an incremental update replaces what came before it): a raw
/// object at its own place, an object stream's objects at the stream's.
fn objects<'a>(bytes: &'a [u8], inflated: &'a [ObjectStream]) -> HashMap<u32, &'a [u8]> {
    let mut placed: Vec<(usize, u32, &'a [u8])> = raw_objects(bytes)
        .into_iter()
        .map(|(number, body, at)| (at, number, body))
        .collect();
    for stream in inflated {
        placed.extend(
            object_stream_objects(&stream.data, stream.first)
                .into_iter()
                .map(|(number, body)| (stream.at, number, body)),
        );
    }
    // Stable: within one stream, its objects keep their order.
    placed.sort_by_key(|(at, _, _)| *at);
    placed
        .into_iter()
        .map(|(_, number, body)| (number, body))
        .collect()
}

/// The object number written before ` obj` (`12 0 obj`): the two integers
/// that end `before`.
fn object_number(before: &[u8]) -> Option<u32> {
    let trimmed = trim_end_ws(before);
    let generation_start = trimmed
        .iter()
        .rposition(|b| !b.is_ascii_digit())
        .map_or(0, |p| p + 1);
    if generation_start == trimmed.len() {
        return None;
    }
    let rest = trim_end_ws(&trimmed[..generation_start]);
    if rest.len() == generation_start {
        return None; // no whitespace between the two numbers
    }
    let number_start = rest
        .iter()
        .rposition(|b| !b.is_ascii_digit())
        .map_or(0, |p| p + 1);
    std::str::from_utf8(&rest[number_start..])
        .ok()?
        .parse()
        .ok()
}

fn is_object_stream(body: &[u8]) -> bool {
    let dict = dictionary(body);
    has_name(dict, b"/Type", b"/ObjStm")
}

fn is_page_leaf(body: &[u8]) -> bool {
    has_name(dictionary(body), b"/Type", b"/Page")
}

/// Whether `dict` holds `key` with the name `name` as its value (`/Type
/// /Page`, never `/Type /Pages`).
fn has_name(dict: &[u8], key: &[u8], name: &[u8]) -> bool {
    let mut from = 0;
    while let Some(at) = find(&dict[from..], key) {
        let rest = &dict[from + at + key.len()..];
        if !rest.first().is_some_and(|b| is_regular(*b)) {
            let value = skip_ws(rest);
            if value.starts_with(name) && !value.get(name.len()).is_some_and(|b| is_regular(*b)) {
                return true;
            }
        }
        from += at + 1;
    }
    false
}

/// An object's dictionary: its body up to `stream`, where it has one.
fn dictionary(body: &[u8]) -> &[u8] {
    match find(body, b"stream") {
        Some(at) => &body[..at],
        None => body,
    }
}

/// A stream object's raw data: between `stream` and its line end, and
/// `endstream`.
fn stream_data(body: &[u8]) -> Option<&[u8]> {
    let at = find(body, b"stream")? + b"stream".len();
    let mut start = at;
    if body.get(start) == Some(&b'\r') {
        start += 1;
    }
    if body.get(start) == Some(&b'\n') {
        start += 1;
    }
    let end = find(&body[start..], b"endstream").map_or(body.len(), |e| start + e);
    Some(&body[start..end])
}

/// `raw` inflated (zlib), within what is left of `budget`; `None` past it
/// or where it does not inflate.
fn inflate(raw: &[u8], budget: &mut usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let read = flate2::read::ZlibDecoder::new(raw)
        .take(*budget as u64 + 1)
        .read_to_end(&mut out);
    // A stream cut short still gives what it held.
    if read.is_err() && out.is_empty() {
        return None;
    }
    if out.len() > *budget {
        *budget = 0;
        return None;
    }
    *budget -= out.len();
    Some(out)
}

/// The objects an object stream holds: its header's `number offset` pairs
/// (before `first`), each body from `first` past its offset to the next
/// one's.
fn object_stream_objects(data: &[u8], first: usize) -> Vec<(u32, &[u8])> {
    let Some(header) = data.get(..first) else {
        return Vec::new();
    };
    let mut ints = Vec::new();
    let mut rest = skip_ws(header);
    while let Some((n, after)) = int_token(rest) {
        ints.push(n);
        rest = skip_ws(after);
        if ints.len() >= OBJSTM_OBJECTS_MOST * 2 {
            break;
        }
    }
    let header_end = first;
    let (pairs, _) = ints.as_chunks::<2>();
    let pairs: Vec<(u32, usize)> = pairs
        .iter()
        .filter_map(|[number, offset]| {
            Some((u32::try_from(*number).ok()?, usize::try_from(*offset).ok()?))
        })
        .collect();
    let mut objects = Vec::with_capacity(pairs.len());
    for (i, (number, offset)) in pairs.iter().enumerate() {
        let start = header_end + offset;
        let end = pairs
            .get(i + 1)
            .map_or(data.len(), |(_, next)| header_end + next);
        if let Some(body) = data.get(start..end.max(start)) {
            objects.push((*number, body));
        }
    }
    objects
}

/// A key's value in a dictionary: an integer, or a reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Value {
    Int(u64),
    Ref(u32),
}

fn key_value(dict: &[u8], key: &[u8]) -> Option<Value> {
    let value = key_at(dict, key)?;
    if let Some(id) = reference(value) {
        return Some(Value::Ref(id));
    }
    int_at(value).map(Value::Int)
}

fn key_reference(dict: &[u8], key: &[u8]) -> Option<u32> {
    reference(key_at(dict, key)?)
}

/// What follows `key` in `dict` (whitespace skipped), where `key` is the
/// whole name (`/Pages`, never `/PagesX`).
fn key_at<'a>(dict: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut from = 0;
    while let Some(at) = find(&dict[from..], key) {
        let rest = &dict[from + at + key.len()..];
        if !rest.first().is_some_and(|b| is_regular(*b)) {
            return Some(skip_ws(rest));
        }
        from += at + 1;
    }
    None
}

/// The last `key N G R` in the whole file: the newest trailer's (or
/// cross-reference stream's) word.
fn last_reference(bytes: &[u8], key: &[u8]) -> Option<u32> {
    let mut found = None;
    let mut from = 0;
    while let Some(at) = find(&bytes[from..], key) {
        let rest = &bytes[from + at + key.len()..];
        // The whole key (`/Root`, never `/RootX`) followed by a reference.
        let whole_key = !rest.first().is_some_and(|b| is_regular(*b));
        found = whole_key
            .then(|| reference(skip_ws(rest)))
            .flatten()
            .or(found);
        from += at + 1;
    }
    found
}

/// `N G R` at the start of `value`: the object number.
fn reference(value: &[u8]) -> Option<u32> {
    let (number, rest) = int_token(value)?;
    let rest = skip_ws_strict(rest)?;
    let (_, rest) = int_token(rest)?;
    let rest = skip_ws_strict(rest)?;
    (rest.first() == Some(&b'R') && !rest.get(1).is_some_and(|b| is_regular(*b))).then_some(())?;
    u32::try_from(number).ok()
}

fn int_at(value: &[u8]) -> Option<u64> {
    int_token(value).map(|(n, _)| n)
}

/// A non-negative integer at the start of `value`, and what follows it.
fn int_token(value: &[u8]) -> Option<(u64, &[u8])> {
    let digits = value.iter().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 || digits > 18 || value.get(digits).is_some_and(|b| *b == b'.') {
        return None;
    }
    let n = std::str::from_utf8(&value[..digits]).ok()?.parse().ok()?;
    Some((n, &value[digits..]))
}

/// PDF whitespace (and comments, which count as it).
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | b'\x0c' | b'\0')
}

/// A byte that continues a name or a number (not whitespace, not a
/// delimiter).
fn is_regular(b: u8) -> bool {
    !is_ws(b)
        && !matches!(
            b,
            b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
        )
}

fn skip_ws(value: &[u8]) -> &[u8] {
    let n = value.iter().take_while(|b| is_ws(**b)).count();
    &value[n..]
}

/// [`skip_ws`] that needs at least one byte of whitespace.
fn skip_ws_strict(value: &[u8]) -> Option<&[u8]> {
    let skipped = skip_ws(value);
    (skipped.len() < value.len()).then_some(skipped)
}

fn trim_end_ws(value: &[u8]) -> &[u8] {
    let n = value.iter().rev().take_while(|b| is_ws(**b)).count();
    &value[..value.len() - n]
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Test PDFs, built the way writers lay them out.
#[cfg(test)]
pub(crate) mod fixtures {
    use std::io::Write;

    /// A PDF of `pages` blank pages, its objects written plainly, with
    /// `trailer_extra` added to its trailer (`/Encrypt 9 0 R`).
    pub fn plain(pages: u32, trailer_extra: &str) -> Vec<u8> {
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            format!(
                "<< /Type /Pages /Kids [{}] /Count {pages} >>",
                (0..pages)
                    .map(|i| format!("{} 0 R", i + 3))
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
        ];
        for _ in 0..pages {
            objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_owned());
        }
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, body) in objects.iter().enumerate() {
            offsets.push(out.len());
            write!(out, "{} 0 obj\n{body}\nendobj\n", i + 1).unwrap();
        }
        let xref = out.len();
        write!(out, "xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).unwrap();
        for offset in offsets {
            writeln!(out, "{offset:010} 00000 n ").unwrap();
        }
        write!(
            out,
            "trailer\n<< /Size {} /Root 1 0 R {trailer_extra} >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .unwrap();
        out
    }

    /// One FlateDecode object stream, numbered `number`, holding `objects`
    /// (each by its number and body), as a writer lays it out.
    pub fn object_stream(number: u32, objects: &[(u32, &str)]) -> Vec<u8> {
        let mut header = String::new();
        let mut data = String::new();
        for (object, body) in objects {
            header.push_str(&format!("{object} {} ", data.len()));
            data.push_str(body);
            data.push(' ');
        }
        let mut encoder =
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder
            .write_all(format!("{header}{data}").as_bytes())
            .unwrap();
        let packed = encoder.finish().unwrap();
        let mut out = Vec::new();
        write!(out, "{number} 0 obj\n<< /Type /ObjStm /N {} /First {} /Filter /FlateDecode /Length {} >>\nstream\n", objects.len(), header.len(), packed.len()).unwrap();
        out.extend_from_slice(&packed);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        out
    }

    /// An object stream (numbered `number`) that inflates past
    /// [`super::INFLATE_MOST`]: a zip bomb.
    pub fn bomb(number: u32) -> Vec<u8> {
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::best());
        encoder
            .write_all(&vec![b' '; super::INFLATE_MOST + 1024])
            .unwrap();
        let packed = encoder.finish().unwrap();
        let mut out = Vec::new();
        write!(
            out,
            "{number} 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode >>\nstream\n"
        )
        .unwrap();
        out.extend_from_slice(&packed);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        out
    }

    /// A PDF of `pages` pages whose catalog, page tree and pages all sit
    /// in one FlateDecode object stream, named by a cross-reference stream
    /// (as PDF 1.5+ writers save them).
    pub fn compressed(pages: u32) -> Vec<u8> {
        let mut bodies = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            format!(
                "<< /Type /Pages /Kids [{}] /Count {pages} >>",
                (0..pages)
                    .map(|i| format!("{} 0 R", i + 3))
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
        ];
        for _ in 0..pages {
            bodies.push("<< /Type /Page /Parent 2 0 R >>".to_owned());
        }
        let mut header = String::new();
        let mut data = String::new();
        for (i, body) in bodies.iter().enumerate() {
            header.push_str(&format!("{} {} ", i + 1, data.len()));
            data.push_str(body);
            data.push(' ');
        }
        let content = format!("{header}{data}");
        let mut encoder =
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(content.as_bytes()).unwrap();
        let packed = encoder.finish().unwrap();
        let stream_number = bodies.len() + 1;
        let mut out = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n".to_vec();
        write!(out, "{stream_number} 0 obj\n<< /Type /ObjStm /N {} /First {} /Filter /FlateDecode /Length {} >>\nstream\n", bodies.len(), header.len(), packed.len()).unwrap();
        out.extend_from_slice(&packed);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        let xref = out.len();
        write!(out, "{} 0 obj\n<< /Type /XRef /Root 1 0 R /Size {} /W [1 2 1] /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n{xref}\n%%EOF\n", stream_number + 1, stream_number + 2).unwrap();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::{compressed, plain};
    use super::*;

    #[test]
    fn a_plain_pdf_says_its_pages() {
        assert_eq!(
            inspect(&plain(3, "")),
            PdfFacts {
                whole: true,
                encrypted: false,
                pages: Some(3)
            }
        );
        assert_eq!(inspect(&plain(101, "")).pages, Some(101));
    }

    #[test]
    fn a_compressed_pdf_says_its_pages_from_its_object_stream() {
        assert_eq!(
            inspect(&compressed(7)),
            PdfFacts {
                whole: true,
                encrypted: false,
                pages: Some(7)
            }
        );
        assert_eq!(inspect(&compressed(150)).pages, Some(150));
    }

    #[test]
    fn an_encrypted_pdf_is_said_to_be() {
        let facts = inspect(&plain(2, "/Encrypt 9 0 R /ID [<ab> <ab>]"));
        assert!(facts.encrypted && facts.whole);
        assert!(inspect(&plain(2, "/Encrypt << /Filter /Standard >>")).encrypted);
        assert!(!inspect(&plain(2, "/Info 1 0 R")).encrypted);
    }

    #[test]
    fn a_cut_short_or_foreign_file_is_not_whole() {
        let mut cut = plain(2, "");
        cut.truncate(cut.len() - 8);
        assert_eq!(
            inspect(&cut),
            PdfFacts {
                whole: false,
                encrypted: false,
                pages: None
            }
        );
        assert!(!inspect(b"hello world").whole);
        // A preamble before the header, within 1 KiB, is still a PDF.
        let mut preamble = vec![b'x'; 600];
        preamble.extend_from_slice(&plain(4, ""));
        assert_eq!(inspect(&preamble).pages, Some(4));
        let mut far = vec![b'x'; HEAD_WITHIN + 1];
        far.extend_from_slice(&plain(4, ""));
        assert!(!inspect(&far).whole);
    }

    #[test]
    fn an_incremental_update_counts_its_newest_page_tree() {
        let mut pdf = plain(2, "");
        pdf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>\nendobj\n5 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\ntrailer\n<< /Size 6 /Root 1 0 R /Prev 9 >>\nstartxref\n9\n%%EOF\n");
        assert_eq!(inspect(&pdf).pages, Some(3));
    }

    #[test]
    fn no_page_tree_falls_back_to_its_leaves_and_none_is_unknown() {
        let leaves = b"%PDF-1.4\n3 0 obj\n<< /Type /Page >>\nendobj\n4 0 obj\n<< /Type /Page >>\nendobj\n5 0 obj\n<< /Type /Pages /Count 9 >>\nendobj\n%%EOF\n";
        assert_eq!(inspect(leaves).pages, Some(2), "the /Pages node is no leaf");
        assert_eq!(
            inspect(b"%PDF-1.4\n1 0 obj\n<< >>\nendobj\n%%EOF\n").pages,
            None
        );
    }

    #[test]
    fn an_inflating_bomb_is_left_unread() {
        let mut pdf = b"%PDF-1.7\n".to_vec();
        pdf.extend_from_slice(&super::fixtures::bomb(1));
        pdf.extend_from_slice(b"%%EOF\n");
        assert_eq!(inspect(&pdf).pages, None);
    }

    /// MM-2 Step 4b, P2-B: leaves seen are never the count when an object
    /// stream went unread: a long PDF whose page tree sits in a stream past
    /// [`INFLATE_MOST`] says no pages, not the few it shows.
    #[test]
    fn leaves_are_never_counted_past_an_unread_object_stream() {
        use super::fixtures::{bomb, object_stream};
        let leaves = b"3 0 obj\n<< /Type /Page >>\nendobj\n4 0 obj\n<< /Type /Page >>\nendobj\n";
        let tree = object_stream(
            10,
            &[
                (1, "<< /Type /Catalog /Pages 2 0 R >>"),
                (2, "<< /Type /Pages /Count 300 >>"),
            ],
        );
        // Its catalog named, in the unread stream.
        let mut pdf = b"%PDF-1.7\n".to_vec();
        pdf.extend_from_slice(leaves);
        pdf.extend_from_slice(&bomb(9));
        pdf.extend_from_slice(&tree);
        pdf.extend_from_slice(b"trailer\n<< /Size 11 /Root 1 0 R >>\n%%EOF\n");
        assert_eq!(inspect(&pdf).pages, None, "never the 2 leaves seen");
        // No catalog named: leaves only where every stream was read.
        let mut unnamed = b"%PDF-1.7\n".to_vec();
        unnamed.extend_from_slice(leaves);
        unnamed.extend_from_slice(&bomb(9));
        unnamed.extend_from_slice(b"%%EOF\n");
        assert_eq!(inspect(&unnamed).pages, None);
        // Within the budget, the same tree reads whole.
        let mut read = b"%PDF-1.7\n".to_vec();
        read.extend_from_slice(leaves);
        read.extend_from_slice(&tree);
        read.extend_from_slice(b"trailer\n<< /Size 11 /Root 1 0 R >>\n%%EOF\n");
        assert_eq!(inspect(&read).pages, Some(300));
    }

    /// P2-B: a catalog named whose page tree is not there says no pages,
    /// never the leaves it shows.
    #[test]
    fn a_named_catalog_without_its_page_tree_says_no_pages() {
        let missing = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n3 0 obj\n<< /Type /Page >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
        assert_eq!(inspect(missing).pages, None);
        let no_catalog =
            b"%PDF-1.4\n3 0 obj\n<< /Type /Page >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
        assert_eq!(inspect(no_catalog).pages, None);
        let no_count = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages >>\nendobj\n3 0 obj\n<< /Type /Page >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
        assert_eq!(inspect(no_count).pages, None);
    }

    /// Minor 1: the definition latest in the file wins, wherever it is: an
    /// incremental update written into an object stream replaces the raw
    /// page tree before it, and a later stream an earlier one.
    #[test]
    fn a_later_object_stream_replaces_an_earlier_definition() {
        use super::fixtures::object_stream;
        let mut pdf = plain(2, "");
        pdf.extend_from_slice(&object_stream(
            9,
            &[(
                2,
                "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] /Count 5 >>",
            )],
        ));
        pdf.extend_from_slice(
            b"trailer\n<< /Size 10 /Root 1 0 R /Prev 9 >>\nstartxref\n9\n%%EOF\n",
        );
        assert_eq!(inspect(&pdf).pages, Some(5));
        pdf.extend_from_slice(&object_stream(11, &[(2, "<< /Type /Pages /Count 8 >>")]));
        pdf.extend_from_slice(
            b"trailer\n<< /Size 12 /Root 1 0 R /Prev 9 >>\nstartxref\n9\n%%EOF\n",
        );
        assert_eq!(inspect(&pdf).pages, Some(8));
    }
}
