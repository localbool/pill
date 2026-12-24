//! A small, safe XML layer over `quick-xml`: a span-preserving element tree
//! (every element knows the byte offsets of its start tag, content and end
//! tag in the source), escaping, and surgical splicing. Edits replace exact
//! byte spans and leave every other byte of the part as it was: unknown
//! attributes, namespaces, comments, whitespace and sibling elements are
//! never re-serialized.
//!
//! Document type declarations are refused (no DTDs means no external
//! entities and no entity expansion), in UTF-8 and UTF-16 alike. The one
//! exception is a bare `<!DOCTYPE name>`, which declares nothing. Nesting
//! depth, the number of nodes in a tree (attributes included) and the
//! number of attributes on one element are bounded. UTF-16
//! parts (allowed by ECMA-376) are decoded for parsing and re-encoded in
//! their own encoding on output.

use std::borrow::Cow;

use quick_xml::events::Event;
use quick_xml::{Reader, XmlVersion};

use crate::OfficeError;

/// One attribute: its qualified name, its raw (still escaped) source text,
/// and its normalized value when that differs from the raw text.
#[derive(Debug, Clone)]
pub(crate) struct Attr {
    pub name: String,
    pub raw: String,
    normalized: Option<String>,
}

impl Attr {
    pub fn value(&self) -> &str {
        self.normalized.as_deref().unwrap_or(&self.raw)
    }
}

#[derive(Debug, Clone)]
pub(crate) enum Node {
    Element(Element),
    Text { text: String },
}

#[derive(Debug, Clone)]
pub(crate) struct Element {
    /// Qualified name as written (`w:p`).
    pub name: String,
    pub attrs: Vec<Attr>,
    pub children: Vec<Node>,
    /// Offset of `<` of the start tag.
    pub start: usize,
    /// Offset just after the start tag's `>`.
    pub open_end: usize,
    /// Offset of `<` of the end tag (`open_end` when self-closing).
    pub close_start: usize,
    /// Offset just after the end tag (`open_end` when self-closing).
    pub end: usize,
    pub self_closing: bool,
}

/// How a part's bytes were encoded (kept on output).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Encoding {
    Utf8,
    Utf16Le,
    Utf16Be,
}

/// A parsed XML part: the decoded source text and its root element.
#[derive(Debug, Clone)]
pub(crate) struct Document {
    pub src: String,
    pub encoding: Encoding,
    /// Whether the source began with a byte order mark (kept on output).
    pub bom: bool,
    pub root: Element,
}

/// Bounds on one parsed tree.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Bounds {
    pub depth: usize,
    /// Elements plus text nodes plus attributes.
    pub nodes: usize,
    /// Attributes on one element.
    pub attrs: usize,
}

pub(crate) fn local(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, l)| l)
}

pub(crate) fn prefix(name: &str) -> Option<&str> {
    name.split_once(':').map(|(p, _)| p)
}

impl Element {
    pub fn local_name(&self) -> &str {
        local(&self.name)
    }

    /// The prefix of this element's name (`w` for `w:p`), if any.
    pub fn prefix(&self) -> Option<&str> {
        prefix(&self.name)
    }

    /// `pfx:name` with this element's prefix.
    pub fn qualify(&self, local_name: &str) -> String {
        match self.prefix() {
            Some(p) => format!("{p}:{local_name}"),
            None => local_name.to_string(),
        }
    }

    /// Attribute by exact qualified name.
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|a| a.name == name).map(Attr::value)
    }

    /// A prefixed attribute by local name (`r:id`, `w14:paraId`).
    pub fn attr_prefixed(&self, local_name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|a| {
                a.name.contains(':') && !a.name.starts_with("xmlns") && local(&a.name) == local_name
            })
            .map(Attr::value)
    }

    pub fn elements(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|c| match c {
            Node::Element(e) => Some(e),
            Node::Text { .. } => None,
        })
    }

    pub fn children_named<'a>(&'a self, local_name: &'a str) -> impl Iterator<Item = &'a Element> {
        self.elements()
            .filter(move |e| e.local_name() == local_name)
    }

    pub fn child(&self, local_name: &str) -> Option<&Element> {
        self.elements().find(|e| e.local_name() == local_name)
    }

    /// Follow a path of local names from this element.
    pub fn path(&self, path: &[&str]) -> Option<&Element> {
        let mut cur = self;
        for p in path {
            cur = cur.child(p)?;
        }
        Some(cur)
    }

    /// Every descendant element (depth first, document order).
    pub fn descendants(&self) -> Vec<&Element> {
        let mut out = Vec::new();
        let mut stack: Vec<&Element> = self.elements().collect();
        stack.reverse();
        while let Some(e) = stack.pop() {
            out.push(e);
            let mut kids: Vec<&Element> = e.elements().collect();
            kids.reverse();
            stack.extend(kids);
        }
        out
    }

    pub fn descendants_named<'a>(
        &'a self,
        local_name: &'a str,
    ) -> impl Iterator<Item = &'a Element> {
        self.descendants()
            .into_iter()
            .filter(move |e| e.local_name() == local_name)
    }

    /// All text directly inside this element and its descendants.
    pub fn text(&self) -> String {
        let mut s = String::new();
        self.collect_text(&mut s);
        s
    }

    fn collect_text(&self, out: &mut String) {
        for c in &self.children {
            match c {
                Node::Text { text, .. } => out.push_str(text),
                Node::Element(e) => e.collect_text(out),
            }
        }
    }

    /// The raw source of the whole element.
    pub fn outer<'a>(&self, src: &'a str) -> &'a str {
        &src[self.start..self.end]
    }

    /// A start tag rebuilt from this element's attributes, with `set`
    /// attributes replaced or appended (values escaped) and `remove` ones
    /// dropped. Untouched attributes keep their raw source text.
    pub fn rebuild_start_tag(
        &self,
        set: &[(&str, &str)],
        remove: &[&str],
        self_closing: bool,
    ) -> String {
        let mut s = String::with_capacity(self.open_end - self.start + 32);
        s.push('<');
        s.push_str(&self.name);
        let mut done = vec![false; set.len()];
        for a in &self.attrs {
            if remove.contains(&a.name.as_str()) {
                continue;
            }
            if let Some(i) = set.iter().position(|(n, _)| *n == a.name) {
                done[i] = true;
                push_attr(&mut s, set[i].0, &escape_attr(set[i].1));
            } else {
                push_attr(&mut s, &a.name, &a.raw);
            }
        }
        for (i, (n, v)) in set.iter().enumerate() {
            if !done[i] {
                push_attr(&mut s, n, &escape_attr(v));
            }
        }
        s.push_str(if self_closing { "/>" } else { ">" });
        s
    }
}

fn push_attr(s: &mut String, name: &str, raw: &str) {
    s.push(' ');
    s.push_str(name);
    if raw.contains('"') {
        s.push_str("='");
        s.push_str(raw);
        s.push('\'');
    } else {
        s.push_str("=\"");
        s.push_str(raw);
        s.push('"');
    }
}

/// Escape character data. `\r` is written as a character reference so it
/// survives end-of-line normalization.
pub(crate) fn escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\r' => out.push_str("&#13;"),
            c => out.push(c),
        }
    }
    out
}

/// Escape an attribute value for a double-quoted attribute; whitespace
/// other than space is written as a character reference so it survives
/// attribute-value normalization.
pub(crate) fn escape_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' => out.push_str("&#9;"),
            '\n' => out.push_str("&#10;"),
            '\r' => out.push_str("&#13;"),
            c => out.push(c),
        }
    }
    out
}

/// Whether every character of `s` may appear in an XML 1.0 document.
pub(crate) fn is_xml_safe(s: &str) -> bool {
    s.chars().all(|c| {
        matches!(c, '\t' | '\n' | '\r')
            || ('\u{20}'..='\u{D7FF}').contains(&c)
            || ('\u{E000}'..='\u{FFFD}').contains(&c)
            || c >= '\u{10000}'
    })
}

fn malformed(part: &str, reason: impl std::fmt::Display) -> OfficeError {
    OfficeError::MalformedXml {
        part: part.to_string(),
        reason: reason.to_string(),
    }
}

/// The encoding a part's leading bytes announce (a byte order mark, or a
/// UTF-16 `<` without one).
pub(crate) fn sniff(bytes: &[u8]) -> (Encoding, bool) {
    match bytes {
        [0xFF, 0xFE, ..] => (Encoding::Utf16Le, true),
        [0xFE, 0xFF, ..] => (Encoding::Utf16Be, true),
        [0xEF, 0xBB, 0xBF, ..] => (Encoding::Utf8, true),
        [b'<', 0, ..] => (Encoding::Utf16Le, false),
        [0, b'<', ..] => (Encoding::Utf16Be, false),
        _ => (Encoding::Utf8, false),
    }
}

/// Whether a part's leading bytes look like markup (after a BOM and
/// whitespace), in UTF-8 or UTF-16.
pub(crate) fn looks_like_markup(bytes: &[u8]) -> bool {
    let (enc, bom) = sniff(bytes);
    let body = match (enc, bom) {
        (Encoding::Utf8, true) => &bytes[3..],
        (_, true) => &bytes[2..],
        _ => bytes,
    };
    match enc {
        Encoding::Utf8 => body
            .iter()
            .find(|b| !b.is_ascii_whitespace())
            .is_some_and(|b| *b == b'<'),
        Encoding::Utf16Le => body
            .as_chunks::<2>()
            .0
            .iter()
            .find(|c| !(c[1] == 0 && c[0].is_ascii_whitespace()))
            .is_some_and(|c| *c == [b'<', 0]),
        Encoding::Utf16Be => body
            .as_chunks::<2>()
            .0
            .iter()
            .find(|c| !(c[0] == 0 && c[1].is_ascii_whitespace()))
            .is_some_and(|c| *c == [0, b'<']),
    }
}

/// Whether a part's leading bytes are an XML 1.0 (Appendix F) signature of
/// an encoding other than UTF-8 and UTF-16: UCS-4 in any byte order (with
/// or without a byte order mark) or EBCDIC. Package XML may only be UTF-8
/// or UTF-16 (ECMA-376 Part 2), and nothing here reads these encodings, so
/// a part declared XML that starts like this is refused rather than let
/// past as "not markup".
pub(crate) fn has_foreign_xml_signature(bytes: &[u8]) -> bool {
    matches!(
        bytes,
        [0x00, 0x00, 0x00, 0x3C, ..]
            | [0x3C, 0x00, 0x00, 0x00, ..]
            | [0x00, 0x00, 0x3C, 0x00, ..]
            | [0x00, 0x3C, 0x00, 0x00, ..]
            | [0x00, 0x00, 0xFE, 0xFF, ..]
            | [0xFF, 0xFE, 0x00, 0x00, ..]
            | [0x00, 0x00, 0xFF, 0xFE, ..]
            | [0xFE, 0xFF, 0x00, 0x00, ..]
            | [0x4C, 0x6F, 0xA7, 0x94, ..]
    )
}

/// Decode a part to text in the encoding it announces.
pub(crate) fn decode<'a>(
    part: &str,
    bytes: &'a [u8],
) -> Result<(Cow<'a, str>, Encoding, bool), OfficeError> {
    let (enc, bom) = sniff(bytes);
    match enc {
        Encoding::Utf8 => {
            let body = if bom { &bytes[3..] } else { bytes };
            let s = std::str::from_utf8(body).map_err(|_| malformed(part, "not valid UTF-8"))?;
            Ok((Cow::Borrowed(s), enc, bom))
        }
        Encoding::Utf16Le | Encoding::Utf16Be => {
            let body = if bom { &bytes[2..] } else { bytes };
            if body.len() % 2 != 0 {
                return Err(malformed(part, "odd length for UTF-16"));
            }
            let units: Vec<u16> = body
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| {
                    if enc == Encoding::Utf16Le {
                        u16::from_le_bytes(c)
                    } else {
                        u16::from_be_bytes(c)
                    }
                })
                .collect();
            let s = String::from_utf16(&units).map_err(|_| malformed(part, "not valid UTF-16"))?;
            Ok((Cow::Owned(s), enc, bom))
        }
    }
}

/// Encode text back into a part's own encoding.
pub(crate) fn encode(text: &str, encoding: Encoding, bom: bool) -> Vec<u8> {
    match encoding {
        Encoding::Utf8 => {
            let mut out = Vec::with_capacity(text.len() + 3);
            if bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(text.as_bytes());
            out
        }
        Encoding::Utf16Le | Encoding::Utf16Be => {
            let le = encoding == Encoding::Utf16Le;
            let mut out = Vec::with_capacity(text.len() * 2 + 2);
            if bom {
                out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
            }
            for u in text.encode_utf16() {
                out.extend_from_slice(&if le { u.to_le_bytes() } else { u.to_be_bytes() });
            }
            out
        }
    }
}

/// What document type declarations a part's bytes hold, worst first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Dtd {
    None,
    /// Only `<!DOCTYPE name>` (HTML's `<!DOCTYPE html>`): no external ID,
    /// no internal subset, so nothing is declared or fetched.
    Bare,
    /// A DOCTYPE with more than a name (an external `SYSTEM`/`PUBLIC` DTD,
    /// as in stock SVG 1.1 and HTML 4 files) and no internal subset.
    External,
    /// One internal subset per part, of nothing but plain literal general
    /// entities, as Adobe Illustrator's "Save As SVG" writes
    /// (`<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">`):
    /// at most [`MAX_SUBSET_ENTITIES`] of them, none parameter or external,
    /// each value at most [`MAX_ENTITY_VALUE_CHARS`] characters with no
    /// reference or markup in it, and at most [`MAX_ENTITY_REFERENCES`]
    /// references to them in the whole part. The DOCTYPE itself may still
    /// name an external DTD (`PUBLIC`/`SYSTEM`, as Illustrator's does),
    /// which a DTD-loading parser will fetch, and the guarantee is lexical
    /// (in the UTF-8 and UTF-16 readings). XML parsing here refuses it;
    /// callers treat it exactly like [`Dtd::External`].
    Internal,
    /// Any other internal subset (`[`), an entity declaration anywhere
    /// else, or a DOCTYPE that does not end where it should.
    Unsafe,
}

/// Longest DOCTYPE (in characters, internal subset included) read before
/// it counts as unsafe.
const MAX_DOCTYPE_CHARS: usize = 4_096;
/// Most entity declarations in an [`Dtd::Internal`] subset.
pub(crate) const MAX_SUBSET_ENTITIES: usize = 32;
/// Longest literal value of an entity in a [`Dtd::Internal`] subset.
pub(crate) const MAX_ENTITY_VALUE_CHARS: usize = 256;
/// Most references to declared entities in a part with a [`Dtd::Internal`]
/// subset (Illustrator writes about ten).
pub(crate) const MAX_ENTITY_REFERENCES: usize = 64;
/// Longest entity name in a [`Dtd::Internal`] subset or a reference.
const MAX_ENTITY_NAME_CHARS: usize = 64;

/// The `k`-th character from byte `at` (a `<`), read as UTF-8 (`step` 1)
/// or as UTF-16 little- or big-endian (`step` 2): `None` past the end, and
/// `0x80` for a UTF-16 unit outside ASCII. A high byte that would sit just
/// outside the bytes reads as zero, so a view one byte out of step with
/// the real encoding reads the same ASCII and never misses its end.
fn char_at(bytes: &[u8], at: usize, k: usize, step: usize, le: bool) -> Option<u8> {
    let i = at.checked_add(k.checked_mul(step)?)?;
    let lo = *bytes.get(i)?;
    if step == 1 {
        return Some(lo);
    }
    let hi = if le {
        bytes.get(i + 1).copied().unwrap_or(0)
    } else {
        i.checked_sub(1).map_or(0, |j| bytes[j])
    };
    Some(if hi == 0 { lo } else { 0x80 })
}

/// Scan for DTDs and entity declarations before any parsing, in UTF-8 and
/// in both UTF-16 byte orders, case aside, at every `<` in every view (a
/// consumer may read the bytes in any of them). Only `<!` is looked at, so
/// a part costs one pass over its `<` bytes (plus, for an
/// [`Dtd::Internal`] subset only, one decode to count references).
///
/// A part may hold one literal subset. Its `<!ENTITY` declarations are let
/// through in a view only at the alignment of a UTF-16 (or, for UTF-8, a
/// UTF-8) view that classified the subset, and only if they read as plain
/// literal declarations in that view too: a UTF-16 view one byte out of
/// step reads the same ASCII, but may not have seen the DOCTYPE itself
/// (after a byte order mark), and a view at another width or alignment
/// may read something else entirely.
pub(crate) fn scan_dtd(bytes: &[u8]) -> Dtd {
    let mut worst = Dtd::None;
    let mut from = 0;
    // Where the one literal subset's DOCTYPE starts, and per view that
    // classified it, its step and byte range.
    let mut subset_at: Option<usize> = None;
    let mut regions: Vec<(usize, usize, usize)> = Vec::new();
    while let Some(off) = bytes[from..].iter().position(|&b| b == b'<') {
        let at = from + off;
        from = at + 1;
        for (step, le) in [(1, true), (2, true), (2, false)] {
            let c = |k: usize| char_at(bytes, at, k, step, le);
            if c(0) != Some(b'<') || c(1) != Some(b'!') {
                continue;
            }
            let keyword = |word: &[u8]| {
                word.iter()
                    .enumerate()
                    .all(|(j, w)| c(2 + j).is_some_and(|x| x.eq_ignore_ascii_case(w)))
            };
            let found = if keyword(b"ENTITY") {
                let inside = regions
                    .iter()
                    .any(|&(st, s, e)| st == step && at > s && at < e && (at - s) % step == 0);
                let bounded = |k: usize| if k < MAX_DOCTYPE_CHARS { c(k) } else { None };
                if inside && literal_entity_decl(&bounded, 0).is_some() {
                    continue;
                }
                Dtd::Unsafe
            } else if keyword(b"DOCTYPE") {
                let (found, end) = classify_doctype(c, 2 + b"DOCTYPE".len());
                if found == Dtd::Internal {
                    if subset_at.is_some_and(|p| p != at) {
                        return Dtd::Unsafe;
                    }
                    subset_at = Some(at);
                    regions.push((step, at, at + end * step + 1));
                }
                found
            } else {
                continue;
            };
            worst = worst.max(found);
            if worst == Dtd::Unsafe {
                return worst;
            }
        }
    }
    if worst == Dtd::Internal && !entity_references_within(bytes, MAX_ENTITY_REFERENCES) {
        return Dtd::Unsafe;
    }
    worst
}

/// Classify a DOCTYPE from just after its keyword: count the tokens up to
/// its closing `>` (quoted literals are one token each and may hold `>` or
/// `[`). A missing `>` or a `<` anywhere before it outside an internal
/// subset (no public or system literal holds one) is unsafe; so no byte is
/// read for more than one DOCTYPE and the scan stays linear. Returns the
/// class and the index of the closing `>`.
fn classify_doctype(c: impl Fn(usize) -> Option<u8>, start: usize) -> (Dtd, usize) {
    let mut tokens = 0usize;
    let mut in_token = false;
    let mut quote: Option<u8> = None;
    let limit = start + MAX_DOCTYPE_CHARS;
    for k in start..limit {
        let Some(ch) = c(k) else {
            return (Dtd::Unsafe, 0);
        };
        if ch == b'<' {
            return (Dtd::Unsafe, 0);
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            continue;
        }
        match ch {
            b'>' => {
                return (
                    if tokens <= 1 {
                        Dtd::Bare
                    } else {
                        Dtd::External
                    },
                    k,
                )
            }
            b'[' => {
                return match literal_entity_subset(&c, k + 1, limit) {
                    Some(end) if tokens >= 1 => (Dtd::Internal, end),
                    _ => (Dtd::Unsafe, 0),
                }
            }
            b'"' | b'\'' => {
                quote = Some(ch);
                tokens += 1;
                in_token = false;
            }
            b' ' | b'\t' | b'\n' | b'\r' => in_token = false,
            _ => {
                if !in_token {
                    tokens += 1;
                    in_token = true;
                }
            }
        }
    }
    (Dtd::Unsafe, 0)
}

fn is_xml_space(ch: u8) -> bool {
    matches!(ch, b' ' | b'\t' | b'\n' | b'\r')
}

/// An ASCII entity name character (non-ASCII reads as `0x80` and fails).
fn is_entity_name_char(ch: u8) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'-' | b'.' | b':')
}

fn is_predefined_entity(name: &[u8]) -> bool {
    matches!(name, b"lt" | b"gt" | b"amp" | b"quot" | b"apos")
}

/// Read an internal subset from just after its `[` up to the DOCTYPE's
/// closing `>` (returned), accepting only plain literal entity
/// declarations (at least one, at most [`MAX_SUBSET_ENTITIES`]; see
/// [`literal_entity_decl`]) separated by whitespace. Any other
/// declaration, comment, processing instruction or reference is `None`.
fn literal_entity_subset(
    c: &impl Fn(usize) -> Option<u8>,
    mut k: usize,
    limit: usize,
) -> Option<usize> {
    let at = |k: usize| if k < limit { c(k) } else { None };
    let mut entities = 0usize;
    loop {
        k = skip_xml_space(&at, k);
        if at(k)? == b']' {
            k = skip_xml_space(&at, k + 1);
            return (at(k)? == b'>' && entities > 0).then_some(k);
        }
        k = literal_entity_decl(&at, k)?;
        entities += 1;
        if entities > MAX_SUBSET_ENTITIES {
            return None;
        }
    }
}

fn skip_xml_space(at: &impl Fn(usize) -> Option<u8>, mut k: usize) -> usize {
    while at(k).is_some_and(is_xml_space) {
        k += 1;
    }
    k
}

/// Read one `<!ENTITY name "literal">` from its `<` at `k`: the index just
/// after its `>`. A parameter entity (`%`), an external one (`SYSTEM`,
/// `PUBLIC`, `NDATA`), a name that is not ASCII, longer than
/// [`MAX_ENTITY_NAME_CHARS`] or predefined, or a value longer than
/// [`MAX_ENTITY_VALUE_CHARS`] or holding `&`, `%` or `<` is `None`.
fn literal_entity_decl(at: &impl Fn(usize) -> Option<u8>, mut k: usize) -> Option<usize> {
    // `<!ENTITY` and at least one space.
    if !b"<!ENTITY"
        .iter()
        .enumerate()
        .all(|(j, w)| at(k + j).is_some_and(|x| x == *w))
    {
        return None;
    }
    k += b"<!ENTITY".len();
    if !at(k).is_some_and(is_xml_space) {
        return None;
    }
    k = skip_xml_space(at, k);
    // A name (a `%` here would make it a parameter entity).
    let mut name = Vec::new();
    while let Some(ch) = at(k).filter(|&ch| is_entity_name_char(ch)) {
        name.push(ch);
        if name.len() > MAX_ENTITY_NAME_CHARS {
            return None;
        }
        k += 1;
    }
    if name.is_empty() || is_predefined_entity(&name) || !at(k).is_some_and(is_xml_space) {
        return None;
    }
    k = skip_xml_space(at, k);
    // A quoted literal value: no references, no markup.
    let q = at(k).filter(|&ch| ch == b'"' || ch == b'\'')?;
    k += 1;
    let value_start = k;
    loop {
        match at(k)? {
            ch if ch == q => break,
            b'&' | b'%' | b'<' => return None,
            _ => k += 1,
        }
        if k - value_start > MAX_ENTITY_VALUE_CHARS {
            return None;
        }
    }
    k = skip_xml_space(at, k + 1);
    (at(k)? == b'>').then_some(k + 1)
}

/// Whether a part holds at most `max` references to entities other than
/// the five predefined ones (character references aside). A part that is
/// not UTF-8 or UTF-16 is not within any bound. An `&` with no `;` after
/// its name counts, so the count never comes out low.
fn entity_references_within(bytes: &[u8], max: usize) -> bool {
    let Ok((text, _, _)) = decode("", bytes) else {
        return false;
    };
    let text = text.as_bytes();
    let mut n = 0usize;
    let mut from = 0;
    while let Some(off) = text[from..].iter().position(|&b| b == b'&') {
        let at = from + off + 1;
        from = at;
        if text.get(at) == Some(&b'#') {
            continue;
        }
        let name_len = text[at..]
            .iter()
            .take(MAX_ENTITY_NAME_CHARS + 1)
            .take_while(|&&b| b != b';')
            .count();
        let name = &text[at..at + name_len];
        if text.get(at + name_len) == Some(&b';') && is_predefined_entity(name) {
            continue;
        }
        n += 1;
        if n > max {
            return false;
        }
    }
    true
}

/// Whether a part declares a DTD or entities that XML parsing refuses
/// (anything but a bare `<!DOCTYPE name>`).
pub(crate) fn has_dtd(bytes: &[u8]) -> bool {
    scan_dtd(bytes) > Dtd::Bare
}

/// Encodings a part may declare in its XML declaration. ECMA-376 Part 2
/// allows only UTF-8 and UTF-16 for package XML (US-ASCII is a subset of
/// UTF-8). Nothing here reads any other encoding, so a part declaring one
/// (UTF-7 can spell `<` as `+ADw-` and hide a DTD from every check) is
/// refused rather than read as something it is not.
const ALLOWED_ENCODINGS: [&str; 5] = ["utf-8", "utf-16", "utf-16le", "utf-16be", "us-ascii"];
/// Also allowed in a part declared SVG, XHTML or HTML (never parsed here):
/// single-byte supersets of ASCII, which some SVG writers declare. Every
/// ASCII byte means the same in them, so the DTD scan still sees all.
const ALLOWED_MEDIA_ENCODINGS: [&str; 2] = ["iso-8859-1", "windows-1252"];

/// Refuse an XML declaration whose `encoding` is not allowed (or cannot be
/// read). `web_media`: the part is declared SVG, XHTML or HTML.
fn check_declared_encoding(
    part: &str,
    decl: &quick_xml::events::BytesDecl<'_>,
    web_media: bool,
) -> Result<(), OfficeError> {
    let Some(enc) = decl.encoding() else {
        return Ok(());
    };
    let enc = enc.map_err(|e| malformed(part, format!("unreadable XML declaration: {e}")))?;
    let lower = enc.trim().to_ascii_lowercase();
    if ALLOWED_ENCODINGS.contains(&lower.as_str())
        || (web_media && ALLOWED_MEDIA_ENCODINGS.contains(&lower.as_str()))
    {
        return Ok(());
    }
    Err(malformed(
        part,
        format!("declares encoding {enc:?}; only UTF-8 and UTF-16 are read"),
    ))
}

/// Longest leading XML declaration read (in characters).
const MAX_DECL_CHARS: usize = 1_024;

/// Check the encoding a part declares in a leading `<?xml … ?>` (after a
/// byte order mark and whitespace), for parts this crate never parses (an
/// image, a chunk, VML, unlabeled markup) as for the ones it does. A
/// declaration that does not end within [`MAX_DECL_CHARS`] or does not
/// read as one is refused.
pub(crate) fn check_leading_declaration(
    part: &str,
    bytes: &[u8],
    web_media: bool,
) -> Result<(), OfficeError> {
    let (enc, bom) = sniff(bytes);
    let body = match (enc, bom) {
        (Encoding::Utf8, true) => &bytes[3..],
        (_, true) => &bytes[2..],
        _ => bytes,
    };
    let head: String = match enc {
        Encoding::Utf8 => {
            String::from_utf8_lossy(&body[..body.len().min(MAX_DECL_CHARS * 4)]).into_owned()
        }
        Encoding::Utf16Le | Encoding::Utf16Be => {
            let units: Vec<u16> = body[..body.len().min(MAX_DECL_CHARS * 2)]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| {
                    if enc == Encoding::Utf16Le {
                        u16::from_le_bytes(c)
                    } else {
                        u16::from_be_bytes(c)
                    }
                })
                .collect();
            String::from_utf16_lossy(&units)
        }
    };
    let head = head.trim_start_matches([' ', '\t', '\r', '\n']);
    let Some(rest) = head.strip_prefix("<?xml") else {
        return Ok(());
    };
    // `<?xml-stylesheet …?>` and the like are processing instructions.
    if !rest.starts_with([' ', '\t', '\r', '\n', '?']) {
        return Ok(());
    }
    let Some(end) = head
        .char_indices()
        .take(MAX_DECL_CHARS)
        .find(|&(i, _)| head[i..].starts_with("?>"))
        .map(|(i, _)| i + 2)
    else {
        return Err(malformed(part, "XML declaration does not end"));
    };
    match Reader::from_str(&head[..end]).read_event() {
        Ok(Event::Decl(d)) => check_declared_encoding(part, &d, web_media),
        Ok(_) => Err(malformed(part, "unreadable XML declaration")),
        Err(e) => Err(malformed(part, e)),
    }
}

/// Refuse a part's DTD before parsing: anything but a bare
/// `<!DOCTYPE name>`, and even that unless `allow_bare` (never in an OPC
/// part).
fn refuse_dtd(part: &str, bytes: &[u8], allow_bare: bool) -> Result<(), OfficeError> {
    let worst_ok = if allow_bare && !is_opc_part(part) {
        Dtd::Bare
    } else {
        Dtd::None
    };
    if scan_dtd(bytes) > worst_ok {
        return Err(OfficeError::XmlDtd(part.to_string()));
    }
    Ok(())
}

/// Whether a part is one of the package's own (relationships or content
/// types): OPC consumers treat any DTD in them as an error, so not even a
/// bare `<!DOCTYPE name>` is let through.
pub(crate) fn is_opc_part(part: &str) -> bool {
    let p = part.trim_start_matches('/');
    p.to_ascii_lowercase().ends_with(".rels") || p.eq_ignore_ascii_case("[Content_Types].xml")
}

/// A DOCTYPE event's content (`html` in `<!DOCTYPE html>`) when it is
/// bare: one name, no external ID, no internal subset.
fn is_bare_doctype(content: &[u8]) -> bool {
    !content.contains(&b'[')
        && content
            .split(|b| b.is_ascii_whitespace())
            .filter(|t| !t.is_empty())
            .count()
            <= 1
}

fn resolve_ref(part: &str, content: &str) -> Result<String, OfficeError> {
    if let Some(num) = content.strip_prefix('#') {
        let code = if let Some(hex) = num.strip_prefix('x') {
            u32::from_str_radix(hex, 16)
        } else {
            num.parse::<u32>()
        }
        .map_err(|_| malformed(part, format!("bad character reference &{content};")))?;
        let ch = char::from_u32(code)
            .filter(|c| *c != '\0')
            .ok_or_else(|| malformed(part, format!("bad character reference &{content};")))?;
        return Ok(ch.to_string());
    }
    quick_xml::escape::resolve_predefined_entity(content)
        .map(str::to_string)
        .ok_or_else(|| malformed(part, format!("undeclared entity &{content};")))
}

fn too_many_attrs(part: &str, limit: usize) -> OfficeError {
    OfficeError::XmlTooManyAttributes {
        part: part.to_string(),
        limit,
    }
}

/// Read an element's attributes, refusing more than `max` of them before
/// they are all held.
fn read_attrs(
    part: &str,
    e: &quick_xml::events::BytesStart<'_>,
    max: usize,
) -> Result<Vec<Attr>, OfficeError> {
    let mut attrs = Vec::new();
    for a in e.attributes() {
        if attrs.len() >= max {
            return Err(too_many_attrs(part, max));
        }
        let a = a.map_err(|err| malformed(part, err))?;
        let value = a
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|err| malformed(part, err))?;
        let raw = a.value.to_string();
        let normalized = (value != raw).then(|| value.into_owned());
        attrs.push(Attr {
            name: a.key.0.to_string(),
            raw,
            normalized,
        });
    }
    Ok(attrs)
}

/// Validate an element's attributes as [`read_attrs`] does, holding none
/// of them; returns how many there are.
fn check_attrs(
    part: &str,
    e: &quick_xml::events::BytesStart<'_>,
    max: usize,
) -> Result<usize, OfficeError> {
    let mut n = 0usize;
    for a in e.attributes() {
        if n >= max {
            return Err(too_many_attrs(part, max));
        }
        let a = a.map_err(|err| malformed(part, err))?;
        a.normalized_value(XmlVersion::Implicit1_0)
            .map_err(|err| malformed(part, err))?;
        n += 1;
    }
    Ok(n)
}

/// Parse an XML part into a span-preserving tree, within `bounds`.
pub(crate) fn parse(part: &str, bytes: &[u8], bounds: Bounds) -> Result<Document, OfficeError> {
    refuse_dtd(part, bytes, true)?;
    let (src, encoding, bom) = decode(part, bytes)?;
    let src: &str = &src;
    let max_depth = bounds.depth;
    let mut nodes = 0usize;
    let count = |nodes: &mut usize, n: usize| -> Result<(), OfficeError> {
        *nodes = nodes.saturating_add(n);
        if *nodes > bounds.nodes {
            return Err(OfficeError::XmlTooLarge {
                part: part.to_string(),
                limit: bounds.nodes,
            });
        }
        Ok(())
    };
    let mut reader = Reader::from_str(src);
    let mut stack: Vec<Element> = Vec::new();
    let mut root: Option<Element> = None;
    // Text accumulated for the current element, with the offset it ends at,
    // so text, references and CDATA that touch merge into one node.
    let mut pending_text: Option<(String, usize)> = None;

    fn flush(stack: &mut [Element], pending: &mut Option<(String, usize)>) -> bool {
        if let Some((text, _)) = pending.take() {
            if let Some(top) = stack.last_mut() {
                top.children.push(Node::Text { text });
                return true;
            }
        }
        false
    }

    loop {
        let pos = reader.buffer_position() as usize;
        let ev = reader.read_event().map_err(|e| malformed(part, e))?;
        let after = reader.buffer_position() as usize;
        match ev {
            Event::Start(e) => {
                if flush(&mut stack, &mut pending_text) {
                    count(&mut nodes, 1)?;
                }
                count(&mut nodes, 1)?;
                if stack.len() >= max_depth {
                    return Err(OfficeError::XmlTooDeep {
                        part: part.to_string(),
                        limit: max_depth,
                    });
                }
                if root.is_some() {
                    return Err(malformed(part, "content after the root element"));
                }
                let attrs = read_attrs(part, &e, bounds.attrs)?;
                count(&mut nodes, attrs.len())?;
                stack.push(Element {
                    name: e.name().0.to_string(),
                    attrs,
                    children: Vec::new(),
                    start: pos,
                    open_end: after,
                    close_start: after,
                    end: after,
                    self_closing: false,
                });
            }
            Event::Empty(e) => {
                if flush(&mut stack, &mut pending_text) {
                    count(&mut nodes, 1)?;
                }
                count(&mut nodes, 1)?;
                if stack.len() >= max_depth {
                    return Err(OfficeError::XmlTooDeep {
                        part: part.to_string(),
                        limit: max_depth,
                    });
                }
                let attrs = read_attrs(part, &e, bounds.attrs)?;
                count(&mut nodes, attrs.len())?;
                let el = Element {
                    name: e.name().0.to_string(),
                    attrs,
                    children: Vec::new(),
                    start: pos,
                    open_end: after,
                    close_start: after,
                    end: after,
                    self_closing: true,
                };
                match stack.last_mut() {
                    Some(top) => top.children.push(Node::Element(el)),
                    None if root.is_none() => root = Some(el),
                    None => return Err(malformed(part, "content after the root element")),
                }
            }
            Event::End(_) => {
                if flush(&mut stack, &mut pending_text) {
                    count(&mut nodes, 1)?;
                }
                let mut el = stack
                    .pop()
                    .ok_or_else(|| malformed(part, "unexpected end tag"))?;
                el.close_start = pos;
                el.end = after;
                match stack.last_mut() {
                    Some(top) => top.children.push(Node::Element(el)),
                    None => root = Some(el),
                }
            }
            Event::Text(t) => {
                if stack.is_empty() {
                    if !t.xml10_content().trim().is_empty() {
                        return Err(malformed(part, "text outside the root element"));
                    }
                    continue;
                }
                push_text(&mut pending_text, &t.xml10_content(), pos, after);
            }
            Event::CData(t) => {
                if stack.is_empty() {
                    return Err(malformed(part, "CDATA outside the root element"));
                }
                push_text(&mut pending_text, &t.xml10_content(), pos, after);
            }
            Event::GeneralRef(r) => {
                if stack.is_empty() {
                    return Err(malformed(part, "reference outside the root element"));
                }
                let resolved = resolve_ref(part, &r.into_inner())?;
                push_text(&mut pending_text, &resolved, pos, after);
            }
            Event::DocType(d) => {
                if !stack.is_empty() || root.is_some() {
                    return Err(malformed(part, "DOCTYPE inside the document"));
                }
                if !is_bare_doctype(d.as_bytes()) || is_opc_part(part) {
                    return Err(OfficeError::XmlDtd(part.to_string()));
                }
            }
            // Text on either side of a comment or processing instruction
            // makes two text nodes, not one.
            Event::PI(_) | Event::Comment(_) => {
                if flush(&mut stack, &mut pending_text) {
                    count(&mut nodes, 1)?;
                }
            }
            // quick-xml reads `<?xml …?>` as a declaration anywhere; one
            // after any markup is not well-formed.
            Event::Decl(d) => {
                if !stack.is_empty() || root.is_some() {
                    return Err(malformed(part, "XML declaration inside the document"));
                }
                check_declared_encoding(part, &d, false)?;
            }
            Event::Eof => break,
        }
    }
    if !stack.is_empty() {
        return Err(malformed(part, "unclosed element"));
    }
    let root = root.ok_or_else(|| malformed(part, "no root element"))?;
    Ok(Document {
        src: src.to_string(),
        encoding,
        bom,
        root,
    })
}

/// Visit each child element of the root (with its attributes, without its
/// content) in document order, without building a tree: memory stays at
/// one element's attributes however large the part. The same DTD,
/// declaration, depth and attribute rules as [`parse`] apply; the node
/// budget does not, which is the point (a relationships part too large to
/// parse can still be scanned).
pub(crate) fn for_each_root_child(
    part: &str,
    bytes: &[u8],
    bounds: Bounds,
    mut f: impl FnMut(&Element),
) -> Result<(), OfficeError> {
    refuse_dtd(part, bytes, true)?;
    let (src, _, _) = decode(part, bytes)?;
    let mut reader = Reader::from_str(&src);
    let mut depth = 0usize;
    let mut seen_root = false;
    loop {
        let pos = reader.buffer_position() as usize;
        let ev = reader.read_event().map_err(|e| malformed(part, e))?;
        let after = reader.buffer_position() as usize;
        let (e, self_closing) = match ev {
            Event::Start(e) => (e, false),
            Event::Empty(e) => (e, true),
            Event::End(_) => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| malformed(part, "unexpected end tag"))?;
                continue;
            }
            Event::DocType(d) => {
                if depth > 0 || seen_root {
                    return Err(malformed(part, "DOCTYPE inside the document"));
                }
                if !is_bare_doctype(d.as_bytes()) || is_opc_part(part) {
                    return Err(OfficeError::XmlDtd(part.to_string()));
                }
                continue;
            }
            Event::Decl(d) => {
                if depth > 0 || seen_root {
                    return Err(malformed(part, "XML declaration inside the document"));
                }
                check_declared_encoding(part, &d, false)?;
                continue;
            }
            Event::Text(t) => {
                if depth == 0 && !t.xml10_content().trim().is_empty() {
                    return Err(malformed(part, "text outside the root element"));
                }
                continue;
            }
            Event::CData(_) | Event::GeneralRef(_) if depth == 0 => {
                return Err(malformed(part, "content outside the root element"));
            }
            Event::GeneralRef(r) => {
                resolve_ref(part, &r.into_inner())?;
                continue;
            }
            Event::CData(_) | Event::PI(_) | Event::Comment(_) => continue,
            Event::Eof => break,
        };
        if depth == 0 && seen_root {
            return Err(malformed(part, "content after the root element"));
        }
        if depth + 1 > bounds.depth {
            return Err(OfficeError::XmlTooDeep {
                part: part.to_string(),
                limit: bounds.depth,
            });
        }
        let attrs = read_attrs(part, &e, bounds.attrs)?;
        if depth == 1 {
            f(&Element {
                name: e.name().0.to_string(),
                attrs,
                children: Vec::new(),
                start: pos,
                open_end: after,
                close_start: after,
                end: after,
                self_closing,
            });
        }
        seen_root = true;
        if !self_closing {
            depth += 1;
        }
    }
    if depth != 0 {
        return Err(malformed(part, "unclosed element"));
    }
    if !seen_root {
        return Err(malformed(part, "no root element"));
    }
    Ok(())
}

fn push_text(pending: &mut Option<(String, usize)>, text: &str, pos: usize, after: usize) {
    match pending {
        Some((s, end)) if *end == pos => {
            s.push_str(text);
            *end = after;
        }
        _ => *pending = Some((text.to_string(), after)),
    }
}

/// Check well-formedness (attributes and references included), depth, the
/// per-element attribute bound and the absence of DTDs without building a
/// tree (used by the validator on every XML part). For a part declared
/// SVG, XHTML or HTML (`web_media`; never an OPC part, see
/// [`is_opc_part`]) a bare `<!DOCTYPE name>` and a single-byte ASCII
/// superset encoding pass; otherwise neither does. Returns the number of nodes
/// [`parse`] would build (elements, text nodes and attributes) and does
/// not hold it to `bounds.nodes`: the caller decides what a part too large
/// to parse means.
pub(crate) fn check(
    part: &str,
    bytes: &[u8],
    bounds: Bounds,
    web_media: bool,
) -> Result<usize, OfficeError> {
    let web_media = web_media && !is_opc_part(part);
    refuse_dtd(part, bytes, web_media)?;
    let max_depth = bounds.depth;
    let (src, _, _) = decode(part, bytes)?;
    let mut reader = Reader::from_str(&src);
    let mut depth = 0usize;
    let mut seen_root = false;
    let mut nodes = 0usize;
    // Whether the previous event was text, so touching text, references
    // and CDATA count as one node, as `parse` merges them.
    let mut in_text = false;
    let outside = |depth: usize, seen_root: bool| depth == 0 && seen_root;
    loop {
        let ev = reader.read_event().map_err(|e| malformed(part, e))?;
        let was_text = std::mem::replace(
            &mut in_text,
            matches!(ev, Event::Text(_) | Event::CData(_) | Event::GeneralRef(_)),
        );
        let text_node = |depth: usize| usize::from(depth > 0 && !was_text);
        match ev {
            Event::Start(e) => {
                if outside(depth, seen_root) {
                    return Err(malformed(part, "content after the root element"));
                }
                let attrs = check_attrs(part, &e, bounds.attrs)?;
                nodes = nodes.saturating_add(1 + attrs);
                depth += 1;
                seen_root = true;
                if depth > max_depth {
                    return Err(OfficeError::XmlTooDeep {
                        part: part.to_string(),
                        limit: max_depth,
                    });
                }
            }
            Event::Empty(e) => {
                if outside(depth, seen_root) {
                    return Err(malformed(part, "content after the root element"));
                }
                let attrs = check_attrs(part, &e, bounds.attrs)?;
                nodes = nodes.saturating_add(1 + attrs);
                seen_root = true;
                if depth + 1 > max_depth {
                    return Err(OfficeError::XmlTooDeep {
                        part: part.to_string(),
                        limit: max_depth,
                    });
                }
            }
            Event::End(_) => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| malformed(part, "unexpected end tag"))?;
            }
            Event::Text(t) => {
                if depth == 0 && !t.xml10_content().trim().is_empty() {
                    return Err(malformed(part, "text outside the root element"));
                }
                nodes = nodes.saturating_add(text_node(depth));
            }
            Event::CData(_) => {
                if depth == 0 {
                    return Err(malformed(part, "CDATA outside the root element"));
                }
                nodes = nodes.saturating_add(text_node(depth));
            }
            Event::GeneralRef(r) => {
                if depth == 0 {
                    return Err(malformed(part, "reference outside the root element"));
                }
                resolve_ref(part, &r.into_inner())?;
                nodes = nodes.saturating_add(text_node(depth));
            }
            Event::DocType(d) => {
                if depth > 0 || seen_root {
                    return Err(malformed(part, "DOCTYPE inside the document"));
                }
                if !is_bare_doctype(d.as_bytes()) || !web_media {
                    return Err(OfficeError::XmlDtd(part.to_string()));
                }
            }
            Event::Decl(d) => {
                if depth > 0 || seen_root {
                    return Err(malformed(part, "XML declaration inside the document"));
                }
                check_declared_encoding(part, &d, web_media)?;
            }
            Event::PI(_) | Event::Comment(_) => {}
            Event::Eof => break,
        }
    }
    if depth != 0 {
        return Err(malformed(part, "unclosed element"));
    }
    if !seen_root {
        return Err(malformed(part, "no root element"));
    }
    Ok(nodes)
}

/// One replacement of a byte span of the source.
#[derive(Debug, Clone)]
pub(crate) struct Splice {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

impl Splice {
    pub fn replace(start: usize, end: usize, text: impl Into<String>) -> Self {
        Splice {
            start,
            end,
            text: text.into(),
        }
    }

    pub fn insert(at: usize, text: impl Into<String>) -> Self {
        Splice {
            start: at,
            end: at,
            text: text.into(),
        }
    }
}

impl Document {
    /// Apply non-overlapping splices and return the new part bytes.
    pub fn splice(&self, mut edits: Vec<Splice>) -> Result<Vec<u8>, OfficeError> {
        edits.sort_by_key(|e| (e.start, e.end));
        let mut out = String::with_capacity(self.src.len() + 256);
        let mut cur = 0usize;
        for e in &edits {
            if e.start < cur || e.end < e.start || e.end > self.src.len() {
                return Err(OfficeError::InvalidValue("overlapping XML edits".into()));
            }
            out.push_str(&self.src[cur..e.start]);
            out.push_str(&e.text);
            cur = e.end;
        }
        out.push_str(&self.src[cur..]);
        Ok(encode(&out, self.encoding, self.bom))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `check` as the validator calls it for a part that may carry a bare
    /// DOCTYPE.
    fn check(part: &str, bytes: &[u8], bounds: Bounds) -> Result<usize, OfficeError> {
        super::check(part, bytes, bounds, true)
    }

    fn b(depth: usize) -> Bounds {
        Bounds {
            depth,
            nodes: 10_000,
            attrs: 64,
        }
    }

    #[test]
    fn spans_and_text() {
        let src =
            r#"<?xml version="1.0"?><a x="1&amp;2"><b>hi &amp; <![CDATA[<there>]]></b><c/></a>"#;
        let d = parse("t.xml", src.as_bytes(), b(16)).unwrap();
        assert_eq!(d.root.name, "a");
        assert_eq!(d.root.attr("x"), Some("1&2"));
        let b = d.root.child("b").unwrap();
        assert_eq!(b.text(), "hi & <there>");
        assert_eq!(b.outer(&d.src), "<b>hi &amp; <![CDATA[<there>]]></b>");
        let c = d.root.child("c").unwrap();
        assert!(c.self_closing);
        assert_eq!(c.outer(&d.src), "<c/>");
    }

    #[test]
    fn refuses_dtd_and_unknown_entities() {
        let xxe = br#"<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>"#;
        assert!(matches!(
            parse("p", xxe, b(16)),
            Err(OfficeError::XmlDtd(_))
        ));
        assert!(matches!(
            check("p", xxe, b(16)),
            Err(OfficeError::XmlDtd(_))
        ));
        assert!(matches!(
            parse("p", b"<a>&x;</a>", b(16)),
            Err(OfficeError::MalformedXml { .. })
        ));
    }

    #[test]
    fn depth_bound() {
        let deep = format!("{}{}", "<a>".repeat(20), "</a>".repeat(20));
        assert!(matches!(
            parse("p", deep.as_bytes(), b(10)),
            Err(OfficeError::XmlTooDeep { .. })
        ));
        assert!(matches!(
            check("p", deep.as_bytes(), b(10)),
            Err(OfficeError::XmlTooDeep { .. })
        ));
        assert!(parse("p", deep.as_bytes(), b(20)).is_ok());
        assert!(check("p", deep.as_bytes(), b(20)).is_ok());
    }

    #[test]
    fn malformed_is_refused() {
        assert!(parse("p", b"<a><b></a>", b(8)).is_err());
        assert!(check("p", b"<a><b></a>", b(8)).is_err());
        assert!(parse("p", b"<a>", b(8)).is_err());
        assert!(check("p", b"<a/><b/>", b(8)).is_err());
    }

    #[test]
    fn splice_keeps_bom_and_other_bytes() {
        let src = "\u{feff}<a>  <b k='v'>x</b><!-- keep --></a>";
        let d = parse("p", src.as_bytes(), b(8)).unwrap();
        let b = d.root.child("b").unwrap();
        let out = d
            .splice(vec![Splice::replace(b.open_end, b.close_start, "y")])
            .unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "\u{feff}<a>  <b k='v'>y</b><!-- keep --></a>"
        );
        let tag = b.rebuild_start_tag(&[("z", "1\n2")], &[], false);
        assert_eq!(tag, "<b k=\"v\" z=\"1&#10;2\">");
    }

    proptest::proptest! {
        #[test]
        fn escaping_round_trips(s in "[\\t\\n\\r\\x20-\\u{D7FF}\\u{E000}-\\u{FFFD}\\u{10000}-\\u{10FFFF}]{0,64}") {
            proptest::prop_assume!(is_xml_safe(&s));
            let doc = format!("<r a=\"{}\">{}</r>", escape_attr(&s), escape_text(&s));
            let d = parse("p", doc.as_bytes(), b(4)).unwrap();
            proptest::prop_assert_eq!(d.root.attr("a"), Some(s.as_str()));
            proptest::prop_assert_eq!(d.root.text(), s.clone());
            // A splice of the escaped text into an existing element reads back too.
            let base = parse("p", b"<r><t>old</t></r>", b(4)).unwrap();
            let t = base.root.child("t").unwrap();
            let out = base.splice(vec![Splice::replace(t.open_end, t.close_start, escape_text(&s))]).unwrap();
            let again = parse("p", &out, b(4)).unwrap();
            proptest::prop_assert_eq!(again.root.child("t").unwrap().text(), s);
        }
    }

    fn utf16(s: &str, le: bool, bom: bool) -> Vec<u8> {
        encode(
            s,
            if le {
                Encoding::Utf16Le
            } else {
                Encoding::Utf16Be
            },
            bom,
        )
    }

    #[test]
    fn utf16_parts_parse_and_splice_in_their_own_encoding() {
        for (le, bom) in [(true, true), (false, true), (true, false), (false, false)] {
            let bytes = utf16(
                r#"<?xml version="1.0" encoding="UTF-16"?><a><b>héllo</b></a>"#,
                le,
                bom,
            );
            assert!(looks_like_markup(&bytes));
            check("p", &bytes, b(8)).unwrap();
            let d = parse("p", &bytes, b(8)).unwrap();
            let el = d.root.child("b").unwrap();
            assert_eq!(el.text(), "héllo");
            let out = d
                .splice(vec![Splice::replace(el.open_end, el.close_start, "x")])
                .unwrap();
            assert_eq!(
                out,
                utf16(
                    r#"<?xml version="1.0" encoding="UTF-16"?><a><b>x</b></a>"#,
                    le,
                    bom
                ),
                "le={le} bom={bom}"
            );
        }
    }

    #[test]
    fn utf16_dtds_are_refused() {
        for le in [true, false] {
            let bytes = utf16(
                r#"<!doctype a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>"#,
                le,
                false,
            );
            assert!(has_dtd(&bytes));
            assert!(matches!(
                check("p", &bytes, b(8)),
                Err(OfficeError::XmlDtd(_))
            ));
            assert!(matches!(
                parse("p", &bytes, b(8)),
                Err(OfficeError::XmlDtd(_))
            ));
        }
        assert!(!has_dtd(&utf16("<a>doc type</a>", true, true)));
    }

    #[test]
    fn node_budget() {
        let many = format!("<a>{}</a>", "<b>t</b>".repeat(100));
        assert!(parse(
            "p",
            many.as_bytes(),
            Bounds {
                depth: 8,
                nodes: 201,
                attrs: 64,
            }
        )
        .is_ok());
        assert!(matches!(
            parse(
                "p",
                many.as_bytes(),
                Bounds {
                    depth: 8,
                    nodes: 150,
                    attrs: 64,
                }
            ),
            Err(OfficeError::XmlTooLarge { .. })
        ));
    }

    #[test]
    fn check_is_as_strict_as_parse() {
        for bad in [
            &b"<a/>trailing"[..],
            b"<a x='1' x='2'/>",
            b"<a x='&bogus;'/>",
            b"<a/><![CDATA[x]]>",
        ] {
            assert!(
                check("p", bad, b(8)).is_err(),
                "{}",
                String::from_utf8_lossy(bad)
            );
            assert!(
                parse("p", bad, b(8)).is_err(),
                "{}",
                String::from_utf8_lossy(bad)
            );
        }
        assert!(check("p", b"<a/>\n  <!-- c -->\n", b(8)).is_ok());
    }

    #[test]
    fn escapes_round_trip() {
        let s = "a&b<c>d\"e'f\tg\nh\ri";
        let doc = format!("<r a=\"{}\">{}</r>", escape_attr(s), escape_text(s));
        let d = parse("p", doc.as_bytes(), b(4)).unwrap();
        assert_eq!(d.root.attr("a"), Some(s));
        assert_eq!(d.root.text(), s);
    }

    fn tree_nodes(e: &Element) -> usize {
        1 + e.attrs.len()
            + e.children
                .iter()
                .map(|c| match c {
                    Node::Element(e) => tree_nodes(e),
                    Node::Text { .. } => 1,
                })
                .sum::<usize>()
    }

    #[test]
    fn doctypes_are_classified() {
        let cases: [(&str, Dtd); 13] = [
            ("<a/>", Dtd::None),
            ("<!-- <!DOCTYPE x [ -->", Dtd::Unsafe),
            ("<!DOCTYPE html><html/>", Dtd::Bare),
            ("<!doctype HTML >", Dtd::Bare),
            (
                r#"<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg/>"#,
                Dtd::External,
            ),
            (r#"<!DOCTYPE a SYSTEM 'x>[y'><a/>"#, Dtd::External),
            (
                r#"<!DOCTYPE a SYSTEM "x" [<!ELEMENT a ANY>]><a/>"#,
                Dtd::Unsafe,
            ),
            ("<!DOCTYPE a [ ]><a/>", Dtd::Unsafe),
            ("<a><!ENTITY x 'y'></a>", Dtd::Unsafe),
            ("<!DOCTYPE html><!ENTITY x 'y'>", Dtd::Unsafe),
            ("<!DOCTYPE a", Dtd::Unsafe),
            ("<!DOCTYPE a '<!DOCTYPE b>'>", Dtd::Unsafe),
            ("<a><![CDATA[x]]><!-- c --></a>", Dtd::None),
        ];
        for (src, want) in cases {
            assert_eq!(scan_dtd(src.as_bytes()), want, "{src}");
            for le in [true, false] {
                for bom in [true, false] {
                    assert_eq!(scan_dtd(&utf16(src, le, bom)), want, "{src} le={le}");
                }
            }
        }
    }

    const ILLUSTRATOR: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 24.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
	<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
	<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
	<!ENTITY ns_graphs "http://ns.adobe.com/Graphs/1.0/">
	<!ENTITY ns_vars "http://ns.adobe.com/Variables/1.0/">
	<!ENTITY ns_imrep "http://ns.adobe.com/ImageReplacement/1.0/">
	<!ENTITY ns_sfw "http://ns.adobe.com/SaveForWeb/1.0/">
	<!ENTITY ns_custom "http://ns.adobe.com/GenericCustomNamespace/1.0/">
	<!ENTITY ns_adobe_xpath 'http://ns.adobe.com/XPath/1.0/'>
]>
<svg version="1.1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns:graph="&ns_graphs;" xmlns="http://www.w3.org/2000/svg"><switch><foreignObject requiredExtensions="&ns_ai;" width="1" height="1"/><g><text>R&amp;D &#38; &lt;x&gt;</text></g></switch></svg>"#;

    #[test]
    fn literal_entity_subsets_are_internal_and_everything_else_unsafe() {
        let refs = |n: usize| "&a;".repeat(n);
        let mut cases: Vec<(String, Dtd)> = vec![
            (ILLUSTRATOR.to_string(), Dtd::Internal),
            (
                r#"<!DOCTYPE svg [<!ENTITY a "x">]><svg>&a;</svg>"#.into(),
                Dtd::Internal,
            ),
            (
                format!(r#"<!DOCTYPE s [<!ENTITY a "x">]><s>{}</s>"#, refs(64)),
                Dtd::Internal,
            ),
            // Too many references, however short the value.
            (
                format!(r#"<!DOCTYPE s [<!ENTITY a "x">]><s>{}</s>"#, refs(65)),
                Dtd::Unsafe,
            ),
            // An `&` with no `;` counts too.
            (
                format!(
                    r#"<!DOCTYPE s [<!ENTITY a "x">]><s a="{}"/>"#,
                    "&".repeat(65)
                ),
                Dtd::Unsafe,
            ),
            // External, parameter and unparsed entities.
            (
                r#"<!DOCTYPE s [<!ENTITY a SYSTEM "file:///etc/passwd">]><s>&a;</s>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a PUBLIC "x" "http://e/x">]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY % p "x">]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a "x" NDATA gif>]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            // Expansion: a value that references another entity.
            (
                r#"<!DOCTYPE s [<!ENTITY a "x"><!ENTITY b "&a;&a;">]><s>&b;</s>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a "&#60;b/>">]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a "%p;">]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a "<b/>">]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            // Redefining a predefined entity, or no name at all.
            (
                r#"<!DOCTYPE s [<!ENTITY amp "&#38;">]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (r#"<!DOCTYPE s [<!ENTITY lt "x">]><s/>"#.into(), Dtd::Unsafe),
            (r#"<!DOCTYPE [<!ENTITY a "x">]><s/>"#.into(), Dtd::Unsafe),
            // Anything else in the subset.
            (r#"<!DOCTYPE s [<!ELEMENT s ANY>]><s/>"#.into(), Dtd::Unsafe),
            (
                r#"<!DOCTYPE s [<!ENTITY a "x"><!-- c -->]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a "x"><?pi?>]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (
                r#"<!DOCTYPE s [<!ENTITY a "x"> %p; ]><s/>"#.into(),
                Dtd::Unsafe,
            ),
            (r#"<!DOCTYPE s [<!ENTITY a "x"]><s/>"#.into(), Dtd::Unsafe),
            (r#"<!DOCTYPE s [<!ENTITY a "x">"#.into(), Dtd::Unsafe),
            (r#"<!DOCTYPE s [<!ENTITYa "x">]><s/>"#.into(), Dtd::Unsafe),
            (r#"<!DOCTYPE s [<!ENTITY a"x">]><s/>"#.into(), Dtd::Unsafe),
            (
                r#"<!DOCTYPE s [<!ENTITY a "x">] x><s/>"#.into(),
                Dtd::Unsafe,
            ),
            // An entity declared after the DOCTYPE is still caught.
            (
                r#"<!DOCTYPE s [<!ENTITY a "x">]><s><!ENTITY b "y"></s>"#.into(),
                Dtd::Unsafe,
            ),
        ];
        // Bounds on the subset: entity count, value length, name length.
        let decls =
            |n: usize| -> String { (0..n).map(|i| format!("<!ENTITY e{i} \"v\">")).collect() };
        cases.push((format!("<!DOCTYPE s [{}]><s/>", decls(32)), Dtd::Internal));
        cases.push((format!("<!DOCTYPE s [{}]><s/>", decls(33)), Dtd::Unsafe));
        cases.push((
            format!("<!DOCTYPE s [<!ENTITY a \"{}\">]><s/>", "v".repeat(256)),
            Dtd::Internal,
        ));
        cases.push((
            format!("<!DOCTYPE s [<!ENTITY a \"{}\">]><s/>", "v".repeat(257)),
            Dtd::Unsafe,
        ));
        cases.push((
            format!("<!DOCTYPE s [<!ENTITY {} \"v\">]><s/>", "n".repeat(65)),
            Dtd::Unsafe,
        ));
        for (src, want) in &cases {
            assert_eq!(scan_dtd(src.as_bytes()), *want, "{src}");
            for le in [true, false] {
                for bom in [true, false] {
                    assert_eq!(scan_dtd(&utf16(src, le, bom)), *want, "{src} le={le}");
                }
            }
        }
        // XML parsing refuses every subset, literal or not.
        assert!(matches!(
            check("p", ILLUSTRATOR.as_bytes(), b(8)),
            Err(OfficeError::XmlDtd(_))
        ));
        assert!(matches!(
            parse("p", ILLUSTRATOR.as_bytes(), b(8)),
            Err(OfficeError::XmlDtd(_))
        ));
    }

    #[test]
    fn a_literal_subset_hides_nothing_from_the_other_views() {
        let open = utf16(r#"<!DOCTYPE s [<!ENTITY a ""#, true, false);
        let close = utf16(r#"">]><s/>"#, true, false);
        // In a UTF-16LE literal subset, a value of non-ASCII units whose
        // bytes, read as UTF-8, spell an external entity: the UTF-8 view
        // still sees it.
        let mut bytes = open.clone();
        bytes.push(b'z');
        bytes.extend_from_slice(br#"<!ENTITY x SYSTEM "f">"#);
        if bytes.len() % 2 == 1 {
            bytes.push(b'z');
        }
        bytes.extend_from_slice(&close);
        assert_eq!(scan_dtd(&bytes), Dtd::Unsafe);
        // The same value spelling it in UTF-16LE one byte out of step: the
        // subset's own view at the other alignment still sees it.
        let mut bytes = open.clone();
        bytes.push(b'z');
        bytes.extend(utf16("<!ENTITY x SYSTEM 'f'>", true, false));
        bytes.push(b'z');
        bytes.extend_from_slice(&close);
        assert_eq!(scan_dtd(&bytes), Dtd::Unsafe);
        // After a byte order mark, the view one byte out of step never sees
        // the DOCTYPE but does read the declarations: they still pass, as
        // long as they read as plain literals there too.
        for le in [true, false] {
            let src = r#"<!DOCTYPE s [<!ENTITY a "x"><!ENTITY b 'y'>]><s>&a;&b;</s>"#;
            assert_eq!(scan_dtd(&utf16(src, le, true)), Dtd::Internal, "le={le}");
        }
        // Non-ASCII in a value is otherwise fine.
        let mut bytes = open;
        bytes.extend(utf16("caf\u{e9}", true, false));
        bytes.extend_from_slice(&close);
        assert_eq!(scan_dtd(&bytes), Dtd::Internal);
    }

    #[test]
    fn one_literal_subset_per_part_and_the_scan_stays_linear() {
        let one = r#"<!DOCTYPE s [<!ENTITY a "x">]>"#;
        assert_eq!(scan_dtd(format!("{one}<s/>").as_bytes()), Dtd::Internal);
        assert_eq!(scan_dtd(format!("{one}{one}<s/>").as_bytes()), Dtd::Unsafe);
        // A subset full of declarations that other views also read: each
        // `<` is looked at once per view, each declaration once per view.
        let decls: String = (0..32).map(|i| format!("<!ENTITY e{i} \"v\">")).collect();
        let src = format!("<!DOCTYPE s [{decls}]><s>{}</s>", "<a/>".repeat(200_000));
        let t = std::time::Instant::now();
        assert_eq!(scan_dtd(src.as_bytes()), Dtd::Internal);
        for le in [true, false] {
            for bom in [true, false] {
                assert_eq!(scan_dtd(&utf16(&src, le, bom)), Dtd::Internal);
            }
        }
        assert!(t.elapsed() < std::time::Duration::from_secs(10));
    }

    #[test]
    fn declared_encodings_other_than_utf8_and_utf16_are_refused() {
        let doc = |enc: &str| format!(r#"<?xml version="1.0" encoding="{enc}"?><a/>"#);
        let refused = |r: Result<(), OfficeError>, what: &str| {
            assert!(
                matches!(r, Err(OfficeError::MalformedXml { .. })),
                "{what}: {r:?}"
            )
        };
        let all = |bytes: &[u8], web_media: bool| -> Vec<Result<(), OfficeError>> {
            vec![
                parse("p", bytes, b(8)).map(|_| ()),
                super::check("p", bytes, b(8), web_media).map(|_| ()),
                for_each_root_child("p", bytes, b(8), |_| {}),
                check_leading_declaration("p", bytes, web_media),
            ]
        };
        // Allowed everywhere, case aside, in their own encodings.
        for enc in ["utf-8", "UTF-8", "Utf-8", "us-ascii", "US-ASCII"] {
            for r in all(doc(enc).as_bytes(), false) {
                assert!(r.is_ok(), "{enc}: {r:?}");
            }
        }
        for (enc, le) in [
            ("UTF-16", true),
            ("utf-16le", true),
            ("UTF-16BE", false),
            ("UTF-16", false),
        ] {
            for bom in [true, false] {
                for r in all(&utf16(&doc(enc), le, bom), false) {
                    assert!(r.is_ok(), "{enc} le={le} bom={bom}: {r:?}");
                }
            }
        }
        // No declaration, or one without an encoding, is fine.
        for src in [
            "<a/>",
            r#"<?xml version="1.0"?><a/>"#,
            r#"<?xml version="1.0" standalone="yes"?><a/>"#,
        ] {
            for r in all(src.as_bytes(), false) {
                assert!(r.is_ok(), "{src}: {r:?}");
            }
        }
        // Anything else, or an unreadable declaration, is refused.
        for enc in [
            "UTF-7",
            "utf-32",
            "UCS-4",
            "ISO-2022-JP",
            "EBCDIC-US",
            "utf8",
            "",
            " ",
        ] {
            for r in all(doc(enc).as_bytes(), false) {
                refused(r, enc);
            }
        }
        for bad in [
            r#"<?xml version="1.0" encoding=UTF-7?><a/>"#,
            r#"<?xml version="1.0" encoding="UTF-7><a/>"#,
        ] {
            refused(check_leading_declaration("p", bad.as_bytes(), false), bad);
            assert!(parse("p", bad.as_bytes(), b(8)).is_err(), "{bad}");
        }
        // Single-byte ASCII supersets only in SVG, XHTML or HTML.
        for enc in ["ISO-8859-1", "windows-1252"] {
            let src = doc(enc);
            assert!(
                super::check("p", src.as_bytes(), b(8), true).is_ok(),
                "{enc}"
            );
            assert!(
                check_leading_declaration("p", src.as_bytes(), true).is_ok(),
                "{enc}"
            );
            refused(
                super::check("p", src.as_bytes(), b(8), false).map(|_| ()),
                enc,
            );
            refused(check_leading_declaration("p", src.as_bytes(), false), enc);
            refused(parse("p", src.as_bytes(), b(8)).map(|_| ()), enc);
        }
        // The leading check reads markup that is not well-formed, after a
        // BOM and whitespace, and leaves processing instructions alone.
        let utf7_html = "\u{feff}\n <?xml version='1.0' encoding='utf-7'?><html><br></html>";
        refused(
            check_leading_declaration("p", utf7_html.as_bytes(), true),
            "html",
        );
        refused(
            check_leading_declaration("p", &utf16(&doc("UTF-7"), true, true), true),
            "utf16",
        );
        assert!(check_leading_declaration("p", b"<?xml-stylesheet href='x'?><a/>", false).is_ok());
        assert!(
            check_leading_declaration("p", b"<html><?xml encoding='utf-7'?></html>", false).is_ok()
        );
        let long = format!("<?xml version='1.0' {}?><a/>", " ".repeat(2_000));
        refused(
            check_leading_declaration("p", long.as_bytes(), false),
            "long",
        );
    }

    #[test]
    fn opc_parts_and_parts_without_leave_refuse_even_a_bare_doctype() {
        let bare = b"<!DOCTYPE Types>\n<Types/>";
        for part in [
            "[Content_Types].xml",
            "_rels/.rels",
            "word/_rels/document.xml.rels",
            "/X/_RELS/A.XML.RELS",
        ] {
            assert!(is_opc_part(part), "{part}");
            assert!(
                matches!(
                    super::check(part, bare, b(8), true),
                    Err(OfficeError::XmlDtd(_))
                ),
                "{part}"
            );
            assert!(
                matches!(parse(part, bare, b(8)), Err(OfficeError::XmlDtd(_))),
                "{part}"
            );
        }
        assert!(!is_opc_part("word/document.xml"));
        assert!(matches!(
            super::check("word/document.xml", bare, b(8), false),
            Err(OfficeError::XmlDtd(_))
        ));
        assert_eq!(super::check("a.svg", bare, b(8), true).unwrap(), 1);
        // No DOCTYPE at all is always fine.
        assert_eq!(
            super::check("_rels/.rels", b"<Types/>", b(8), false).unwrap(),
            1
        );
    }

    #[test]
    fn a_bare_doctype_parses_and_any_other_is_refused() {
        let bare = b"<!DOCTYPE a>\n<a><b/></a>";
        assert_eq!(check("p", bare, b(8)).unwrap(), 2);
        assert_eq!(parse("p", bare, b(8)).unwrap().root.name, "a");
        for bad in [
            &br#"<!DOCTYPE a SYSTEM "http://example.com/a.dtd"><a/>"#[..],
            br#"<!DOCTYPE a PUBLIC "-//X//EN" "a.dtd"><a/>"#,
            b"<!DOCTYPE a []><a/>",
        ] {
            assert!(matches!(check("p", bad, b(8)), Err(OfficeError::XmlDtd(_))));
            assert!(matches!(parse("p", bad, b(8)), Err(OfficeError::XmlDtd(_))));
        }
        // A bare DOCTYPE declares no entities: references to them stay refused.
        assert!(matches!(
            parse("p", b"<!DOCTYPE a><a>&x;</a>", b(8)),
            Err(OfficeError::MalformedXml { .. })
        ));
    }

    #[test]
    fn attributes_count_toward_the_node_budget() {
        let attrs: String = (0..100).map(|i| format!(" a{i}=\"\"")).collect();
        let one = format!("<r{attrs}/>");
        let bounds = |nodes, attrs| Bounds {
            depth: 8,
            nodes,
            attrs,
        };
        assert_eq!(check("p", one.as_bytes(), bounds(10, 100)).unwrap(), 101);
        assert!(parse("p", one.as_bytes(), bounds(101, 100)).is_ok());
        assert!(matches!(
            parse("p", one.as_bytes(), bounds(100, 100)),
            Err(OfficeError::XmlTooLarge { .. })
        ));
        // One element may hold only so many, in `check` as in `parse`.
        assert!(matches!(
            check("p", one.as_bytes(), bounds(1_000, 99)),
            Err(OfficeError::XmlTooManyAttributes { limit: 99, .. })
        ));
        assert!(matches!(
            parse("p", one.as_bytes(), bounds(1_000, 99)),
            Err(OfficeError::XmlTooManyAttributes { limit: 99, .. })
        ));
        let nested = format!("<a{attrs}><b{attrs}>x</b></a>");
        assert!(matches!(
            check("p", nested.as_bytes(), bounds(1_000, 50)),
            Err(OfficeError::XmlTooManyAttributes { .. })
        ));
    }

    #[test]
    fn check_counts_what_parse_builds() {
        for src in [
            "<a/>",
            r#"<a x="1" y="2"><b>t</b>  <c k="v"/></a>"#,
            "<a>x &amp; <![CDATA[y]]>z<b/>w</a>",
            "<a>x<!-- c -->y<?pi?>z</a>",
            "<?xml version=\"1.0\"?>\n<!-- c -->\n<a>\n <b/>\n</a>\n",
        ] {
            let d = parse("p", src.as_bytes(), b(8)).unwrap();
            assert_eq!(
                check("p", src.as_bytes(), b(8)).unwrap(),
                tree_nodes(&d.root),
                "{src}"
            );
        }
    }

    #[test]
    fn text_on_both_sides_of_a_comment_is_kept() {
        let d = parse("p", b"<a>x<!-- c -->y<?pi?>z</a>", b(8)).unwrap();
        assert_eq!(d.root.text(), "xyz");
        assert_eq!(d.root.children.len(), 3);
    }

    #[test]
    fn a_declaration_after_markup_is_refused() {
        for bad in [
            &b"<a>x<?xml version=\"1.0\"?>y</a>"[..],
            b"<a/><?xml version=\"1.0\"?>",
            b"<a><?xml version='1.0'?></a>",
        ] {
            let text = String::from_utf8_lossy(bad);
            assert!(
                matches!(parse("p", bad, b(8)), Err(OfficeError::MalformedXml { .. })),
                "{text}"
            );
            assert!(
                matches!(check("p", bad, b(8)), Err(OfficeError::MalformedXml { .. })),
                "{text}"
            );
        }
        // The declaration may follow a comment before the root; a PI named
        // like `xml-stylesheet` is not a declaration.
        let ok = b"<!-- c --><?xml version=\"1.0\"?><a><?xml-stylesheet href=\"s\"?>x</a>";
        assert!(check("p", ok, b(8)).is_ok());
        assert_eq!(parse("p", ok, b(8)).unwrap().root.text(), "x");
    }

    #[test]
    fn foreign_encoding_signatures() {
        for sig in [
            &[0x00, 0x00, 0x00, 0x3C][..],
            &[0x3C, 0x00, 0x00, 0x00],
            &[0x00, 0x00, 0xFE, 0xFF],
            &[0xFF, 0xFE, 0x00, 0x00],
            &[0x4C, 0x6F, 0xA7, 0x94],
        ] {
            assert!(has_foreign_xml_signature(sig), "{sig:02X?}");
        }
        assert!(!has_foreign_xml_signature(b"<?xml"));
        assert!(!has_foreign_xml_signature(&utf16("<a/>", true, true)));
        assert!(!has_foreign_xml_signature(&utf16("<a/>", false, false)));
        assert!(!has_foreign_xml_signature(b"PK\x03\x04"));
        assert!(!has_foreign_xml_signature(&[0x00, 0x00]));
    }
}
