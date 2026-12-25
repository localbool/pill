//! What a file is, from its first bytes: its MIME type sniffed from magic
//! bytes (never from what the sender claimed), its class for routing into a
//! model, an image's dimensions read from its headers alone (no pixel is
//! decoded), and a name that is safe to store it under.
//!
//! Everything here reads untrusted bytes: every offset is bounds-checked and
//! nothing panics on any input.

use pill_proto::AttachmentClass;

pub const OCTET: &str = "application/octet-stream";
pub const DOCX: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
pub const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
pub const PPTX: &str = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/// The longest name a stored file gets, in bytes.
pub const NAME_MAX: usize = 120;

// ------------------------------------------------------------------ bytes

fn be16(b: &[u8], at: usize) -> Option<u16> {
    let s = b.get(at..at.checked_add(2)?)?;
    Some(u16::from_be_bytes([s[0], s[1]]))
}
fn le16(b: &[u8], at: usize) -> Option<u16> {
    let s = b.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}
fn be32(b: &[u8], at: usize) -> Option<u32> {
    let s = b.get(at..at.checked_add(4)?)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}
fn le32(b: &[u8], at: usize) -> Option<u32> {
    let s = b.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}
fn be64(b: &[u8], at: usize) -> Option<u64> {
    let s = b.get(at..at.checked_add(8)?)?;
    let mut a = [0u8; 8];
    a.copy_from_slice(s);
    Some(u64::from_be_bytes(a))
}
fn le24(b: &[u8], at: usize) -> Option<u32> {
    let s = b.get(at..at.checked_add(3)?)?;
    Some(u32::from(s[0]) | u32::from(s[1]) << 8 | u32::from(s[2]) << 16)
}
fn at_is(b: &[u8], at: usize, want: &[u8]) -> bool {
    at.checked_add(want.len()).and_then(|end| b.get(at..end)) == Some(want)
}
fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

/// The lowercased extension of the last path component of `name`, without
/// the dot.
fn ext_of(name: Option<&str>) -> Option<String> {
    let last = name?.rsplit(['/', '\\']).next()?;
    let (stem, ext) = last.rsplit_once('.')?;
    if stem.is_empty() && ext.is_empty() {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

// ------------------------------------------------------------------ sniff

/// The MIME type of a file from its first bytes (`head`, ideally its first
/// megabyte) and, only where bytes cannot tell (text kinds, USDZ, STL, OBJ),
/// its name. Always answers; `application/octet-stream` when unknown.
pub fn sniff(head: &[u8], name: Option<&str>) -> &'static str {
    let ext = ext_of(name);
    let ext = ext.as_deref();
    if let Some(mime) = magic(head, ext) {
        return mime;
    }
    if is_text(head) {
        return text_kind(head, ext);
    }
    match ext {
        // Binary STL: an 80-byte header and a triangle count, no magic.
        Some("stl") if head.len() >= 84 => "model/stl",
        _ => OCTET,
    }
}

fn magic(h: &[u8], ext: Option<&str>) -> Option<&'static str> {
    if h.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if h.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if h.starts_with(b"GIF87a") || h.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if h.starts_with(b"RIFF") && h.len() >= 12 {
        match &h[8..12] {
            b"WEBP" => return Some("image/webp"),
            b"WAVE" => return Some("audio/wav"),
            b"AVI " => return Some("video/x-msvideo"),
            _ => {}
        }
    }
    if h.starts_with(b"BM") && matches!(le32(h, 14), Some(12 | 16 | 40 | 52 | 56 | 64 | 108 | 124)) {
        return Some("image/bmp");
    }
    if h.starts_with(b"II*\0") || h.starts_with(b"MM\0*") {
        return Some("image/tiff");
    }
    if at_is(h, 4, b"ftyp") {
        if let Some(mime) = iso_bmff(h) {
            return Some(mime);
        }
    }
    if h.starts_with(b"caff") {
        return Some("audio/x-caf");
    }
    if h.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        if let Some(mime) = ebml_kind(h) {
            return Some(mime);
        }
    }
    // PDF readers accept junk before the header; so do we, within 1 KiB.
    if find(&h[..h.len().min(1024)], b"%PDF-").is_some() {
        return Some("application/pdf");
    }
    if h.starts_with(b"PK\x03\x04") || h.starts_with(b"PK\x05\x06") || h.starts_with(b"PK\x07\x08") {
        return Some(zip_kind(h, ext));
    }
    if h.starts_with(&[0x1F, 0x8B]) {
        return Some("application/gzip");
    }
    if h.starts_with(b"7z\xBC\xAF\x27\x1C") {
        return Some("application/x-7z-compressed");
    }
    if h.starts_with(b"Rar!\x1A\x07") {
        return Some("application/vnd.rar");
    }
    if at_is(h, 257, b"ustar") {
        return Some("application/x-tar");
    }
    if h.starts_with(b"glTF") {
        return Some("model/gltf-binary");
    }
    if h.starts_with(b"OggS") {
        return Some("audio/ogg");
    }
    if h.starts_with(b"fLaC") {
        return Some("audio/flac");
    }
    if h.starts_with(b"#!AMR") {
        return Some("audio/amr");
    }
    if h.starts_with(b"ID3") {
        return Some("audio/mpeg");
    }
    // Before the MPEG sync word: UTF-16LE's byte order mark (`FF FE`) is
    // also how an MPEG-1 Layer I frame starts, so what follows decides.
    if is_utf16_text(h) {
        return Some(text_kind(h, ext));
    }
    // UTF-16LE that is not clean text (a NUL, a bell) and UTF-32LE still
    // start with that mark, so one frame header is not enough to go by.
    if h.starts_with(&[0xFF, 0xFE]) {
        return two_layer1_frames(h).then_some("audio/mpeg");
    }
    if h.len() >= 3 && h[0] == 0xFF && h[1] & 0xE0 == 0xE0 {
        let version = h[1] >> 3 & 0x3;
        let layer = h[1] >> 1 & 0x3;
        let bitrate = h[2] >> 4;
        let rate = h[2] >> 2 & 0x3;
        if layer == 0 && h[1] & 0xF0 == 0xF0 {
            // ADTS: AAC in a sync-word frame, layer always 0.
            return Some("audio/aac");
        }
        if version != 1 && layer != 0 && bitrate != 0xF && rate != 0x3 {
            return Some("audio/mpeg");
        }
    }
    None
}

/// Whether `h` starts with an `FF FE` frame (MPEG-1 Layer I with a checksum)
/// and has another, of the same sample rate, right where the first one ends.
fn two_layer1_frames(h: &[u8]) -> bool {
    let Some(len) = layer1_frame_len(h) else { return false };
    let Some(next) = h.get(len..) else { return false };
    layer1_frame_len(next).is_some() && next[2] & 0x0C == h[2] & 0x0C
}

/// The length in bytes of the `FF FE` frame `h` starts with. `None` when it
/// is no such frame, or is free-format, whose header does not say.
fn layer1_frame_len(h: &[u8]) -> Option<usize> {
    let &[0xFF, 0xFE, b, ..] = h else { return None };
    let kbps = match b >> 4 {
        0 | 0xF => return None,
        n => usize::from(n) * 32,
    };
    let hz = match b >> 2 & 0x3 {
        0 => 44_100,
        1 => 48_000,
        2 => 32_000,
        _ => return None,
    };
    let padding = usize::from(b >> 1 & 1);
    // Layer I counts in slots of four bytes.
    Some((12_000 * kbps / hz + padding) * 4)
}

/// A WebM or Matroska file, from the `DocType` of its EBML header (the
/// first element of every such file): `webm` or `matroska`. Anything else
/// in an EBML header is none of these.
fn ebml_kind(h: &[u8]) -> Option<&'static str> {
    // The header's elements are within its first bytes: `DocType` (0x4282),
    // its one-byte size, then its name.
    let head = &h[..h.len().min(64)];
    let at = find(head, &[0x42, 0x82])?;
    let size = *head.get(at + 2)?;
    // A one-byte size: its top bit set, the rest the length.
    if size & 0x80 == 0 {
        return None;
    }
    let len = usize::from(size & 0x7F);
    let name = head.get(at + 3..at + 3 + len)?;
    match name {
        b"webm" => Some("video/webm"),
        b"matroska" => Some("video/x-matroska"),
        _ => None,
    }
}

const HEIC_BRANDS: &[&[u8; 4]] = &[b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis"];
const AVIF_BRANDS: &[&[u8; 4]] = &[b"avif", b"avis"];
const HEIF_BRANDS: &[&[u8; 4]] = &[b"mif1", b"msf1"];
const MP4_BRANDS: &[&[u8; 4]] = &[b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"dash", b"MSNV", b"M4V ", b"M4VP", b"F4V "];

/// An ISO base media file (`ftyp` box): HEIC, HEIF, AVIF, MP4, QuickTime,
/// M4A, 3GP, from its major brand and, where that is generic, its
/// compatible brands.
fn iso_bmff(h: &[u8]) -> Option<&'static str> {
    let size = be32(h, 0)? as usize;
    let major: [u8; 4] = h.get(8..12)?.try_into().ok()?;
    // Compatible brands run from 16 to the end of the box.
    let end = if size >= 16 { size.min(h.len()).min(4096) } else { 16 };
    let (compat, _) = h.get(16..end.max(16)).unwrap_or(&[]).as_chunks::<4>();
    let has = |set: &[&[u8; 4]]| compat.iter().any(|b| set.contains(&b));
    let is = |set: &[&[u8; 4]], b: &[u8; 4]| set.contains(&b);

    if is(AVIF_BRANDS, &major) {
        return Some("image/avif");
    }
    if is(HEIC_BRANDS, &major) {
        return Some("image/heic");
    }
    if is(HEIF_BRANDS, &major) {
        return Some(if has(AVIF_BRANDS) { "image/avif" } else { "image/heif" });
    }
    match &major {
        b"qt  " => return Some("video/quicktime"),
        b"M4A " | b"M4B " | b"M4P " => return Some("audio/mp4"),
        _ => {}
    }
    if is(MP4_BRANDS, &major) {
        return Some("video/mp4");
    }
    if major.starts_with(b"3gp") {
        return Some("video/3gpp");
    }
    if major.starts_with(b"3g2") {
        return Some("video/3gpp2");
    }
    // An unknown major brand: what it says it is compatible with.
    if has(AVIF_BRANDS) {
        return Some("image/avif");
    }
    if has(HEIC_BRANDS) {
        return Some("image/heic");
    }
    if has(HEIF_BRANDS) {
        return Some("image/heif");
    }
    if compat.iter().any(|b| b == b"qt  ") {
        return Some("video/quicktime");
    }
    if has(MP4_BRANDS) {
        return Some("video/mp4");
    }
    None
}

/// The entry names in the local file headers found in `h`.
fn zip_names(h: &[u8]) -> Vec<&[u8]> {
    let mut names = Vec::new();
    let mut from = 0;
    while let Some(off) = find(&h[from..], b"PK\x03\x04") {
        let at = from + off;
        if let Some(len) = le16(h, at + 26) {
            let start = at + 30;
            if let Some(name) = h.get(start..start + len as usize) {
                names.push(name);
            }
        }
        from = at + 4;
        if names.len() > 4096 {
            break;
        }
    }
    names
}

fn zip_kind(h: &[u8], ext: Option<&str>) -> &'static str {
    let names = zip_names(h);
    if names.iter().any(|n| *n == b"[Content_Types].xml") {
        if names.iter().any(|n| n.starts_with(b"word/")) {
            return DOCX;
        }
        if names.iter().any(|n| n.starts_with(b"xl/")) {
            return XLSX;
        }
        if names.iter().any(|n| n.starts_with(b"ppt/")) {
            return PPTX;
        }
    }
    let usd = names.first().is_some_and(|n| n.ends_with(b".usdc") || n.ends_with(b".usda") || n.ends_with(b".usd"));
    if ext == Some("usdz") || usd {
        return "model/vnd.usdz+zip";
    }
    "application/zip"
}

/// Text: valid UTF-8 with no NUL and next to no control characters. A
/// multi-byte character cut off at the end of the head is allowed.
fn is_text(h: &[u8]) -> bool {
    if h.is_empty() || h.contains(&0) {
        return false;
    }
    let h = h.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(h);
    let valid = match std::str::from_utf8(h) {
        Ok(s) => s,
        Err(e) if e.error_len().is_none() && h.len() - e.valid_up_to() < 4 => {
            std::str::from_utf8(&h[..e.valid_up_to()]).unwrap_or("")
        }
        Err(_) => return false,
    };
    valid.chars().filter(is_stray_control).count() * 100 <= valid.len()
}

/// A control character that plain text has no use for.
fn is_stray_control(c: &char) -> bool {
    c.is_control() && !matches!(c, '\t' | '\n' | '\r' | '\x0c' | '\x1b' | '\x08')
}

/// Text in UTF-16, of either byte order, that says so with a byte order
/// mark: valid throughout, with no NUL and next to no control characters. A
/// character cut off at the end of the head is allowed.
fn is_utf16_text(h: &[u8]) -> bool {
    let (body, little) = match h {
        [0xFF, 0xFE, body @ ..] => (body, true),
        [0xFE, 0xFF, body @ ..] => (body, false),
        _ => return false,
    };
    let unit = |pair: [u8; 2]| if little { u16::from_le_bytes(pair) } else { u16::from_be_bytes(pair) };
    let mut units = body.as_chunks::<2>().0;
    if let Some((last, rest)) = units.split_last() {
        // The first half of a surrogate pair whose second half was cut off.
        if (0xD800..0xDC00).contains(&unit(*last)) {
            units = rest;
        }
    }
    let (mut chars, mut controls) = (0usize, 0usize);
    for c in char::decode_utf16(units.iter().map(|pair| unit(*pair))) {
        match c {
            Ok('\0') | Err(_) => return false,
            Ok(c) => {
                chars += 1;
                controls += usize::from(is_stray_control(&c));
            }
        }
    }
    controls * 100 <= chars
}

/// Whether a file starts with a UTF-16 byte order mark: all it takes to know
/// that [`utf16_text`] reads nothing in one without. A mark alone does not
/// make it text.
pub fn has_utf16_mark(bytes: &[u8]) -> bool {
    matches!(bytes, [0xFF, 0xFE, ..] | [0xFE, 0xFF, ..])
}

/// A whole file's text and its encoding (`utf-16le` or `utf-16be`), where
/// [`sniff`] takes all of it for UTF-16 text: the byte order mark dropped, and
/// a character cut off at its end read as U+FFFD. `None` for anything else,
/// UTF-8 included.
pub fn utf16_text(bytes: &[u8]) -> Option<(String, &'static str)> {
    if !is_utf16_text(bytes) {
        return None;
    }
    let little = bytes[0] == 0xFF;
    let (pairs, odd) = bytes[2..].as_chunks::<2>();
    let units = pairs.iter().map(|pair| if little { u16::from_le_bytes(*pair) } else { u16::from_be_bytes(*pair) });
    let mut text: String = char::decode_utf16(units).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)).collect();
    if !odd.is_empty() {
        text.push(char::REPLACEMENT_CHARACTER);
    }
    Some((text, if little { "utf-16le" } else { "utf-16be" }))
}

fn text_kind(h: &[u8], ext: Option<&str>) -> &'static str {
    let body = h.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(h);
    match ext {
        Some("gltf") if json_has_top_level_key(body, b"asset") => return "model/gltf+json",
        Some("stl") => return "model/stl",
        Some("obj") => return "model/obj",
        _ => {}
    }
    if ascii_stl(body) {
        return "model/stl";
    }
    match ext {
        Some("md" | "markdown") => "text/markdown",
        Some("csv") => "text/csv",
        Some("tsv") => "text/tab-separated-values",
        Some("json") | Some("gltf") => "application/json",
        Some("html" | "htm") => "text/html",
        Some("svg") => "image/svg+xml",
        Some("xml") => "text/xml",
        Some("css") => "text/css",
        Some("js" | "mjs") => "text/javascript",
        Some("yaml" | "yml") => "text/yaml",
        Some("ics") => "text/calendar",
        Some("vcf") => "text/vcard",
        _ => "text/plain",
    }
}

fn ascii_stl(body: &[u8]) -> bool {
    let start = body.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(body.len());
    let body = &body[start..];
    body.len() >= 6
        && body[..6].eq_ignore_ascii_case(b"solid ")
        && (find(body, b"facet").is_some() || find(body, b"endsolid").is_some())
}

/// Whether `body` is a JSON object holding `key` at its top level. A scan,
/// not a parse: strings and nesting are followed, nothing else is checked.
fn json_has_top_level_key(body: &[u8], key: &[u8]) -> bool {
    let mut i = body.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(body.len());
    if body.get(i) != Some(&b'{') {
        return false;
    }
    let mut depth = 0usize;
    while i < body.len() {
        match body[i] {
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return false;
                }
            }
            b'"' => {
                let start = i + 1;
                let mut j = start;
                while j < body.len() && body[j] != b'"' {
                    j += if body[j] == b'\\' { 2 } else { 1 };
                }
                if j >= body.len() {
                    return false;
                }
                if depth == 1 && &body[start..j] == key {
                    let next = body[j + 1..].iter().find(|b| !b.is_ascii_whitespace());
                    if next == Some(&b':') {
                        return true;
                    }
                }
                i = j;
            }
            _ => {}
        }
        i += 1;
    }
    false
}

// ------------------------------------------------------------------ class

/// The class a MIME type is routed as.
pub fn class_of(mime: &str) -> AttachmentClass {
    let mime = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let (top, sub) = mime.split_once('/').unwrap_or((mime.as_str(), ""));
    match (top, sub) {
        ("image", "svg+xml") => AttachmentClass::Text,
        ("image", _) => AttachmentClass::Image,
        ("application", "pdf") => AttachmentClass::Pdf,
        ("audio", _) => AttachmentClass::Audio,
        ("video", _) => AttachmentClass::Video,
        ("text", _) => AttachmentClass::Text,
        ("application", "json" | "xml" | "yaml" | "javascript") => AttachmentClass::Text,
        ("application", "zip" | "gzip" | "x-gzip" | "x-tar" | "x-7z-compressed" | "vnd.rar" | "x-rar-compressed" | "x-bzip2" | "x-xz" | "zstd") => AttachmentClass::Archive,
        ("model", _) => AttachmentClass::Model3d,
        _ => AttachmentClass::Binary,
    }
}

// ------------------------------------------------------------- dimensions

/// An image's width and height, read from its headers only. `None` when the
/// type has no dimensions or the head does not hold them.
pub fn image_dims(head: &[u8], mime: &str) -> Option<(u32, u32)> {
    let dims = match mime {
        "image/png" => png_dims(head),
        "image/gif" => Some((u32::from(le16(head, 6)?), u32::from(le16(head, 8)?))),
        "image/jpeg" => jpeg_dims(head),
        "image/webp" => webp_dims(head),
        "image/bmp" => bmp_dims(head),
        "image/tiff" => tiff_dims(head),
        "image/heic" | "image/heif" | "image/avif" => heif_dims(head),
        _ => None,
    }?;
    (dims.0 > 0 && dims.1 > 0).then_some(dims)
}

fn png_dims(h: &[u8]) -> Option<(u32, u32)> {
    if !h.starts_with(b"\x89PNG\r\n\x1a\n") || !at_is(h, 12, b"IHDR") {
        return None;
    }
    Some((be32(h, 16)?, be32(h, 20)?))
}

fn jpeg_dims(h: &[u8]) -> Option<(u32, u32)> {
    if !h.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut i = 2usize;
    loop {
        // Find the next marker, skipping stray bytes and fill bytes (0xFF).
        while *h.get(i)? != 0xFF {
            i += 1;
        }
        while *h.get(i)? == 0xFF {
            i += 1;
        }
        let marker = *h.get(i)?;
        i += 1;
        match marker {
            // Stuffed zero, TEM, RSTn, SOI: no length.
            0x00 | 0x01 | 0xD0..=0xD8 => continue,
            0xD9 | 0xDA => return None,
            _ => {}
        }
        let len = usize::from(be16(h, i)?);
        if len < 2 {
            return None;
        }
        if matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            let height = be16(h, i + 3)?;
            let width = be16(h, i + 5)?;
            return Some((u32::from(width), u32::from(height)));
        }
        i = i.checked_add(len)?;
    }
}

fn webp_dims(h: &[u8]) -> Option<(u32, u32)> {
    if !h.starts_with(b"RIFF") || !at_is(h, 8, b"WEBP") {
        return None;
    }
    match h.get(12..16)? {
        b"VP8 " => {
            if !at_is(h, 23, &[0x9D, 0x01, 0x2A]) {
                return None;
            }
            Some((u32::from(le16(h, 26)? & 0x3FFF), u32::from(le16(h, 28)? & 0x3FFF)))
        }
        b"VP8L" => {
            if *h.get(20)? != 0x2F {
                return None;
            }
            let bits = le32(h, 21)?;
            Some(((bits & 0x3FFF) + 1, (bits >> 14 & 0x3FFF) + 1))
        }
        b"VP8X" => Some((le24(h, 24)? + 1, le24(h, 27)? + 1)),
        _ => None,
    }
}

fn bmp_dims(h: &[u8]) -> Option<(u32, u32)> {
    if !h.starts_with(b"BM") {
        return None;
    }
    if le32(h, 14)? == 12 {
        return Some((u32::from(le16(h, 18)?), u32::from(le16(h, 20)?)));
    }
    let w = le32(h, 18)? as i32;
    let hh = le32(h, 22)? as i32;
    if w <= 0 {
        return None;
    }
    // A negative height is a top-down bitmap.
    Some((w.unsigned_abs(), hh.unsigned_abs()))
}

fn tiff_dims(h: &[u8]) -> Option<(u32, u32)> {
    let little = h.starts_with(b"II*\0");
    if !little && !h.starts_with(b"MM\0*") {
        return None;
    }
    let r16 = |at| if little { le16(h, at) } else { be16(h, at) };
    let r32 = |at| if little { le32(h, at) } else { be32(h, at) };
    let ifd = r32(4)? as usize;
    let count = usize::from(r16(ifd)?);
    let (mut w, mut hh) = (None, None);
    for n in 0..count.min(4096) {
        let e = ifd.checked_add(2 + n * 12)?;
        let tag = r16(e)?;
        let kind = r16(e + 2)?;
        let value = match kind {
            3 => u32::from(r16(e + 8)?),
            4 => r32(e + 8)?,
            _ => continue,
        };
        match tag {
            256 => w = Some(value),
            257 => hh = Some(value),
            _ => {}
        }
        if let (Some(w), Some(hh)) = (w, hh) {
            return Some((w, hh));
        }
    }
    None
}

/// One ISO-BMFF box: its type, and the span of its body.
fn boxes(b: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    let mut at = 0usize;
    std::iter::from_fn(move || {
        let size32 = be32(b, at)?;
        let kind: [u8; 4] = b.get(at + 4..at + 8)?.try_into().ok()?;
        let (header, size) = match size32 {
            0 => (8usize, b.len() - at),
            1 => (16usize, usize::try_from(be64(b, at + 8)?).ok()?),
            n => (8usize, n as usize),
        };
        if size < header {
            return None;
        }
        // A box cut off by the end of the head is read as far as it goes.
        let end = at.checked_add(size)?.min(b.len());
        let body = b.get(at + header..end)?;
        at = at.checked_add(size)?;
        Some((kind, body))
    })
}

/// The most top-level boxes [`heif_dims_in`] steps over, and the largest
/// `meta` box it reads.
pub const TOP_BOXES_MOST: usize = 64;
pub const META_MOST: u64 = 4 << 20;

/// HEIC/HEIF/AVIF dims read from a whole file, where its first bytes do not
/// hold its `meta` box (one behind a large `free` or `mdat`): the top-level
/// boxes are stepped over by their sizes, never read, up to
/// [`TOP_BOXES_MOST`] of them, and only a `meta` of at most [`META_MOST`]
/// bytes is read, then read as [`image_dims`] reads a head.
pub fn heif_dims_in<R: std::io::Read + std::io::Seek>(file: &mut R) -> Option<(u32, u32)> {
    use std::io::SeekFrom;
    let end = file.seek(SeekFrom::End(0)).ok()?;
    let mut at = 0u64;
    for _ in 0..TOP_BOXES_MOST {
        if at.checked_add(8)? > end {
            return None;
        }
        file.seek(SeekFrom::Start(at)).ok()?;
        let mut header = [0u8; 16];
        file.read_exact(&mut header[..8]).ok()?;
        let size32 = be32(&header, 0)?;
        let kind: [u8; 4] = header[4..8].try_into().ok()?;
        let (head, size) = match size32 {
            0 => (8u64, end - at),
            1 => {
                file.read_exact(&mut header[8..16]).ok()?;
                (16u64, be64(&header, 8)?)
            }
            n => (8u64, u64::from(n)),
        };
        if size < head {
            return None;
        }
        if &kind == b"meta" {
            if size > META_MOST || at.checked_add(size)? > end {
                return None;
            }
            file.seek(SeekFrom::Start(at)).ok()?;
            let mut meta = vec![0u8; size as usize];
            file.read_exact(&mut meta).ok()?;
            let dims = heif_dims(&meta)?;
            return (dims.0 > 0 && dims.1 > 0).then_some(dims);
        }
        at = at.checked_add(size)?;
    }
    None
}

/// HEIC/HEIF/AVIF: the `ispe` (image spatial extent) property of the
/// primary item (`pitm`, through `ipma`). Where that cannot be followed, the
/// largest `ispe` in `meta/iprp/ipco`: the primary image is the largest,
/// thumbnails smaller. (A grid image's tiles can outsize a thin primary
/// image, which is why the primary item is looked for first.)
fn heif_dims(h: &[u8]) -> Option<(u32, u32)> {
    fn take(best: &mut Option<(u32, u32)>, w: u32, hh: u32) {
        if w > 0 && hh > 0 && best.is_none_or(|(bw, bh)| u64::from(w) * u64::from(hh) > u64::from(bw) * u64::from(bh)) {
            *best = Some((w, hh));
        }
    }
    let mut best: Option<(u32, u32)> = None;
    for (kind, meta) in boxes(h).take(64) {
        if &kind != b"meta" {
            continue;
        }
        // `meta` is a full box: version and flags first.
        let Some(children) = meta.get(4..) else { continue };
        let mut primary: Option<u32> = None;
        // ispe dims by 1-based property index in ipco.
        let mut props: Vec<Option<(u32, u32)>> = Vec::new();
        let mut assoc: Vec<(u32, Vec<u16>)> = Vec::new();
        for (kind, body) in boxes(children).take(256) {
            match &kind {
                b"pitm" => {
                    primary = match body.first() {
                        Some(0) => be16(body, 4).map(u32::from),
                        Some(_) => be32(body, 4),
                        None => None,
                    };
                }
                b"iprp" => {
                    for (kind, child) in boxes(body).take(256) {
                        match &kind {
                            b"ipco" => {
                                for (kind, prop) in boxes(child).take(4096) {
                                    let dims = if &kind == b"ispe" { be32(prop, 4).zip(be32(prop, 8)) } else { None };
                                    if let Some((w, hh)) = dims {
                                        take(&mut best, w, hh);
                                    }
                                    props.push(dims);
                                }
                            }
                            b"ipma" => assoc.extend(ipma(child)),
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        }
        let primary_dims = primary.and_then(|item| {
            let (_, indices) = assoc.iter().find(|(id, _)| *id == item)?;
            indices.iter().find_map(|&i| props.get(usize::from(i).checked_sub(1)?).copied().flatten())
        });
        if let Some((w, hh)) = primary_dims.filter(|(w, hh)| *w > 0 && *hh > 0) {
            return Some((w, hh));
        }
    }
    if best.is_none() {
        // The box tree did not lead there (an odd layout): look for a
        // well-formed `ispe` box by its bytes.
        let mut from = 0;
        while let Some(off) = find(&h[from..], b"ispe") {
            let at = from + off;
            if at >= 4 && be32(h, at - 4) == Some(20) {
                if let (Some(w), Some(hh)) = (be32(h, at + 8), be32(h, at + 12)) {
                    take(&mut best, w, hh);
                }
            }
            from = at + 4;
        }
    }
    best
}

/// The item property associations in an `ipma` body: each item id with its
/// 1-based `ipco` property indices.
fn ipma(b: &[u8]) -> Vec<(u32, Vec<u16>)> {
    let mut out = Vec::new();
    let (Some(&version), Some(flags)) = (b.first(), be32(b, 0)) else { return out };
    let wide = flags & 1 == 1;
    let Some(count) = be32(b, 4) else { return out };
    let mut at = 8usize;
    for _ in 0..count.min(65_536) {
        let item = if version < 1 {
            let Some(v) = be16(b, at) else { break };
            at += 2;
            u32::from(v)
        } else {
            let Some(v) = be32(b, at) else { break };
            at += 4;
            v
        };
        let Some(&n) = b.get(at) else { break };
        at += 1;
        let mut indices = Vec::with_capacity(usize::from(n));
        for _ in 0..n {
            let index = if wide {
                let Some(v) = be16(b, at) else { break };
                at += 2;
                v & 0x7FFF
            } else {
                let Some(&v) = b.get(at) else { break };
                at += 1;
                u16::from(v & 0x7F)
            };
            indices.push(index);
        }
        out.push((item, indices));
    }
    out
}

// ------------------------------------------------------------------ names

/// The extension a file of `mime` gets when it has no usable name.
pub fn ext_for(mime: &str) -> &'static str {
    match mime {
        "image/png" => ".png",
        "image/jpeg" => ".jpg",
        "image/gif" => ".gif",
        "image/webp" => ".webp",
        "image/bmp" => ".bmp",
        "image/tiff" => ".tiff",
        "image/heic" => ".heic",
        "image/heif" => ".heif",
        "image/avif" => ".avif",
        "image/svg+xml" => ".svg",
        "application/pdf" => ".pdf",
        "audio/mpeg" => ".mp3",
        "audio/mp4" => ".m4a",
        "audio/aac" => ".aac",
        "audio/ogg" => ".ogg",
        "audio/wav" => ".wav",
        "audio/flac" => ".flac",
        "audio/amr" => ".amr",
        "audio/x-caf" => ".caf",
        "video/mp4" => ".mp4",
        "video/quicktime" => ".mov",
        "video/3gpp" => ".3gp",
        "video/3gpp2" => ".3g2",
        "video/x-msvideo" => ".avi",
        "video/webm" => ".webm",
        "video/x-matroska" => ".mkv",
        "text/plain" => ".txt",
        "text/markdown" => ".md",
        "text/csv" => ".csv",
        "text/tab-separated-values" => ".tsv",
        "text/html" => ".html",
        "text/xml" => ".xml",
        "text/css" => ".css",
        "text/javascript" => ".js",
        "text/yaml" => ".yaml",
        "text/calendar" => ".ics",
        "text/vcard" => ".vcf",
        "application/json" => ".json",
        "application/zip" => ".zip",
        "application/gzip" => ".gz",
        "application/x-tar" => ".tar",
        "application/x-7z-compressed" => ".7z",
        "application/vnd.rar" => ".rar",
        DOCX => ".docx",
        XLSX => ".xlsx",
        PPTX => ".pptx",
        "model/gltf-binary" => ".glb",
        "model/gltf+json" => ".gltf",
        "model/stl" => ".stl",
        "model/obj" => ".obj",
        "model/vnd.usdz+zip" => ".usdz",
        _ => ".bin",
    }
}

/// Names Windows will not open a file under, whatever the extension.
const RESERVED: &[&str] = &["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"];

/// A name safe to store a file under: one path component, no control
/// characters, no separators, no leading dot, at most [`NAME_MAX`] bytes
/// with its extension kept. An unusable name becomes `file` with an
/// extension from `mime`.
pub fn safe_name(name: Option<&str>, mime: &str) -> String {
    let last = name.unwrap_or("").rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ' | '(' | ')') { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return format!("file{}", ext_for(mime));
    }
    let mut out = cap(trimmed);
    let stem = out.split('.').next().unwrap_or("");
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        out.insert(0, '_');
        out = cap(&out);
    }
    out
}

/// `name` cut to [`NAME_MAX`] bytes on a character boundary, its extension
/// (up to 16 bytes) kept.
fn cap(name: &str) -> String {
    if name.len() <= NAME_MAX {
        return name.to_owned();
    }
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 && name.len() - dot <= 16 => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    };
    let room = NAME_MAX - ext.len();
    let mut end = room.min(stem.len());
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    let stem = stem[..end].trim_end_matches(['.', ' ']);
    let stem = if stem.is_empty() { "file" } else { stem };
    format!("{stem}{ext}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn ftyp(major: &[u8; 4], compat: &[&[u8; 4]]) -> Vec<u8> {
        let size = 16 + 4 * compat.len();
        let mut b = (size as u32).to_be_bytes().to_vec();
        b.extend_from_slice(b"ftyp");
        b.extend_from_slice(major);
        b.extend_from_slice(&[0, 0, 0, 0]);
        for c in compat {
            b.extend_from_slice(*c);
        }
        b.extend_from_slice(&[0, 0, 0, 8, b'f', b'r', b'e', b'e']);
        b
    }

    #[test]
    fn iso_brands_are_told_apart() {
        assert_eq!(sniff(&ftyp(b"heic", &[b"mif1", b"heic"]), None), "image/heic");
        assert_eq!(sniff(&ftyp(b"heix", &[b"mif1"]), None), "image/heic");
        assert_eq!(sniff(&ftyp(b"hevc", &[b"msf1"]), None), "image/heic");
        assert_eq!(sniff(&ftyp(b"avif", &[b"mif1", b"miaf"]), None), "image/avif");
        assert_eq!(sniff(&ftyp(b"avis", &[b"msf1"]), None), "image/avif");
        assert_eq!(sniff(&ftyp(b"mif1", &[b"mif1", b"avif", b"miaf"]), None), "image/avif");
        assert_eq!(sniff(&ftyp(b"mif1", &[b"mif1", b"heic"]), None), "image/heif");
        assert_eq!(sniff(&ftyp(b"msf1", &[b"msf1"]), None), "image/heif");
        assert_eq!(sniff(&ftyp(b"qt  ", &[b"qt  "]), None), "video/quicktime");
        assert_eq!(sniff(&ftyp(b"M4A ", &[b"isom"]), None), "audio/mp4");
        assert_eq!(sniff(&ftyp(b"M4B ", &[]), None), "audio/mp4");
        for major in [b"isom", b"iso2", b"mp41", b"mp42", b"avc1", b"dash", b"MSNV", b"M4V "] {
            assert_eq!(sniff(&ftyp(major, &[b"isom"]), None), "video/mp4", "{:?}", major);
        }
        assert_eq!(sniff(&ftyp(b"3gp5", &[b"3gp5"]), None), "video/3gpp");
        assert_eq!(sniff(&ftyp(b"zzzz", &[b"avif"]), None), "image/avif");
        assert_eq!(sniff(&ftyp(b"zzzz", &[b"heic"]), None), "image/heic");
        assert_eq!(sniff(&ftyp(b"zzzz", &[b"zzzz"]), None), OCTET);
    }

    /// An EBML header naming `doc_type`, as WebM and Matroska files open.
    fn ebml(doc_type: &[u8]) -> Vec<u8> {
        let mut body = vec![0x42, 0x86, 0x81, 0x01, 0x42, 0xF7, 0x81, 0x01, 0x42, 0xF2, 0x81, 0x04, 0x42, 0xF3, 0x81, 0x08, 0x42, 0x82];
        body.push(0x80 | doc_type.len() as u8);
        body.extend_from_slice(doc_type);
        let mut b = vec![0x1A, 0x45, 0xDF, 0xA3, 0x80 | body.len() as u8];
        b.extend(body);
        b.extend_from_slice(&[0x18, 0x53, 0x80, 0x67]);
        b
    }

    #[test]
    fn webm_and_matroska_are_told_apart_by_their_doc_type() {
        assert_eq!(sniff(&ebml(b"webm"), None), "video/webm");
        assert_eq!(sniff(&ebml(b"matroska"), None), "video/x-matroska");
        assert_eq!(class_of("video/webm"), AttachmentClass::Video);
        assert_eq!(class_of("video/x-matroska"), AttachmentClass::Video);
        // Any other EBML file, or a header cut short, is none of them.
        assert_eq!(sniff(&ebml(b"other"), None), OCTET);
        assert_eq!(sniff(&ebml(b"webm")[..20], None), OCTET);
        assert_eq!(sniff(&[0x1A, 0x45, 0xDF, 0xA3], None), OCTET);
        assert_eq!(ext_for("video/webm"), ".webm");
        assert_eq!(ext_for("video/x-matroska"), ".mkv");
    }

    #[test]
    fn mp3_frames_and_aac_are_told_apart() {
        assert_eq!(sniff(&[0xFF, 0xFB, 0x90, 0x00], None), "audio/mpeg");
        assert_eq!(sniff(&[0xFF, 0xF3, 0x40, 0x00], None), "audio/mpeg");
        assert_eq!(sniff(&[0xFF, 0xF1, 0x50, 0x80], None), "audio/aac");
        assert_eq!(sniff(b"ID3\x04\0\0\0\0\0\0", None), "audio/mpeg");
    }

    fn utf16(text: &str, unit: fn(u16) -> [u8; 2]) -> Vec<u8> {
        std::iter::once(0xFEFF).chain(text.encode_utf16()).flat_map(unit).collect()
    }

    #[test]
    fn utf16_text_with_a_byte_order_mark_is_text_not_mp3() {
        let log = "2026-12-24 10:00:01 started\r\n2026-12-24 10:00:02 done\r\n";
        let reg = "Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Example]\r\n\"On\"=dword:00000001\r\n";
        for unit in [u16::to_le_bytes as fn(u16) -> [u8; 2], u16::to_be_bytes] {
            for (text, name, mime) in [
                (log, Some("out.log"), "text/plain"),
                (reg, Some("settings.reg"), "text/plain"),
                (log, None, "text/plain"),
                ("a,b\r\n1,2\r\n", Some("t.csv"), "text/csv"),
                ("报告 é 🎬\n", Some("notes.txt"), "text/plain"),
                ("", Some("empty.txt"), "text/plain"),
            ] {
                let bytes = utf16(text, unit);
                assert_eq!(sniff(&bytes, name), mime, "{name:?} {:02x?}", &bytes[..bytes.len().min(8)]);
            }
            // Every way the head can cut the text short, a surrogate pair included.
            let bytes = utf16("ab🎬", unit);
            for cut in 2..=bytes.len() {
                assert_eq!(sniff(&bytes[..cut], Some("out.log")), "text/plain", "cut at {cut}");
            }
            // A mark alone does not make it text, nor what follows it an MP3.
            // The last is what PowerShell 5 redirects `wsl.exe` output to.
            for text in ["a\0b", "\u{1}\u{2}\u{3}", "done\x07\r\n", "U\0b\0u\0n\0t\0u\0\r\0\n\0"] {
                assert_eq!(sniff(&utf16(text, unit), Some("out.log")), OCTET, "{text:?}");
            }
        }
        // UTF-32LE's mark starts with UTF-16LE's.
        assert_eq!(sniff(&[0xFF, 0xFE, 0, 0, b'h', 0, 0, 0, b'i', 0, 0, 0], Some("out.log")), OCTET);
    }

    #[test]
    fn utf16_text_is_read_whole_without_its_mark() {
        for (unit, encoding) in [(u16::to_le_bytes as fn(u16) -> [u8; 2], "utf-16le"), (u16::to_be_bytes, "utf-16be")] {
            for text in ["", "one\r\ntwo\r\n", "报告 é 🎬\n"] {
                assert_eq!(utf16_text(&utf16(text, unit)), Some((text.to_owned(), encoding)));
            }
            // Cut inside the last character: by a byte, by half a pair, by both.
            let bytes = utf16("ab🎬", unit);
            for (cut, read) in [(1, "ab\u{FFFD}\u{FFFD}"), (2, "ab\u{FFFD}"), (3, "ab\u{FFFD}")] {
                assert_eq!(utf16_text(&bytes[..bytes.len() - cut]).unwrap().0, read, "{cut} cut off");
            }
            assert_eq!(utf16_text(&utf16("a\0b", unit)), None);
            assert!([&bytes[..], &bytes[..2], &utf16("a\0b", unit)].iter().all(|marked| has_utf16_mark(marked)));
        }
        for unmarked in [&b""[..], b"\xFF", b"\xFE", b"\xFF\xFB\x90\x00", b"%PDF-1.7\n\xFF\xFE", b"\xEF\xBB\xBFmarked", b"a\0b\0"] {
            assert!(!has_utf16_mark(unmarked) && utf16_text(unmarked).is_none(), "{unmarked:02x?}");
        }
        for bytes in [&b"plain"[..], b"\xEF\xBB\xBFmarked", b"", b"\xFF", &[0xFF, 0xFE, 0, 0, b'h', 0, 0, 0]] {
            assert_eq!(utf16_text(bytes), None, "{bytes:02x?}");
        }
    }

    #[test]
    fn one_nul_in_long_utf16_text_makes_it_binary() {
        for unit in [u16::to_le_bytes as fn(u16) -> [u8; 2], u16::to_be_bytes] {
            // Long enough that one control character alone is let through.
            let mut text = "a line of the log\r\n".repeat(50);
            text.push('\u{1}');
            assert_eq!(sniff(&utf16(&text, unit), Some("out.log")), "text/plain");
            text.pop();
            text.push('\0');
            assert_eq!(sniff(&utf16(&text, unit), Some("out.log")), OCTET);
        }
    }

    /// Two `FF FE` frames, each `len` bytes with `third` as its third byte,
    /// that also read as UTF-16LE text: no zero byte, no control character.
    fn layer1_frames(third: u8, len: usize) -> Vec<u8> {
        let mut frame = vec![0x55; len];
        frame[..4].copy_from_slice(&[0xFF, 0xFE, third, 0x64]);
        frame.repeat(2)
    }

    #[test]
    fn a_lone_surrogate_makes_layer1_frames_audio_not_text() {
        // 288 kbit/s at 44.1 kHz.
        let mut frames = layer1_frames(0x90, 312);
        assert_eq!(sniff(&frames, Some("out.log")), "text/plain");
        for lone in [0xD855u16, 0xDC55] {
            frames[100..102].copy_from_slice(&lone.to_le_bytes());
            assert!(!frames.contains(&0));
            assert_eq!(sniff(&frames, Some("out.log")), "audio/mpeg", "{lone:04x}");
        }
    }

    #[test]
    fn ff_fe_is_mp3_only_with_a_second_frame_where_the_first_ends() {
        // Bit rate, sample rate and padding all move the second frame.
        for (third, len) in [(0x90, 312), (0x92, 316), (0x94, 288), (0x98, 432), (0x10, 32), (0xEA, 676)] {
            let mut frames = layer1_frames(third, len);
            frames[4..6].copy_from_slice(&[0, 0]);
            assert_eq!(sniff(&frames, None), "audio/mpeg", "{third:02x}");
            // Cut before the second header is whole.
            assert_eq!(sniff(&frames[..len + 2], None), OCTET, "{third:02x} cut");
            // No sync word there, one a slot late, another sample rate, or
            // the bit rate no frame has.
            let mut other = frames.clone();
            other[len + 1] = 0x55;
            assert_eq!(sniff(&other, None), OCTET, "{third:02x} no sync");
            let mut other = frames.clone();
            other.splice(len..len, [0x55; 4]);
            assert_eq!(sniff(&other, None), OCTET, "{third:02x} late");
            let mut other = frames.clone();
            other[len + 2] = if third & 0x0C == 0 { 0x94 } else { 0x90 };
            assert_eq!(sniff(&other, None), OCTET, "{third:02x} rate");
            let mut other = frames;
            other[len + 2] = 0xF0 | (third & 0x0C);
            assert_eq!(sniff(&other, None), OCTET, "{third:02x} bit rate");
        }
        // Free-format, and the bit rate and sample rate no frame has.
        for third in [0x00, 0xF0, 0x9C] {
            assert_eq!(layer1_frame_len(&[0xFF, 0xFE, third]), None, "{third:02x}");
            let mut frames = layer1_frames(third, 312);
            frames[4..6].copy_from_slice(&[0, 0]);
            assert_eq!(sniff(&frames, None), OCTET, "{third:02x}");
        }
    }

    #[test]
    fn mpeg_frames_stay_audio_whatever_the_name() {
        // MPEG-1 and MPEG-2, Layers III to I, with a checksum and without.
        for second in [0xFB, 0xFA, 0xF3, 0xF2, 0xE3, 0xFD, 0xFC, 0xFF, 0xFE] {
            let mut frame = vec![0xFF, second, 0x90, 0x64];
            frame.extend_from_slice(&[0; 32]);
            frame.extend((0u8..=255).map(|i| i.wrapping_mul(151)));
            if second == 0xFE {
                // Also a byte order mark: it takes a second frame to tell.
                frame.resize(312, 0);
                frame.extend_from_slice(&[0xFF, second, 0x90, 0x64]);
            }
            for name in [None, Some("song.mp3"), Some("out.log")] {
                assert_eq!(sniff(&frame, name), "audio/mpeg", "{second:02x} {name:?}");
            }
        }
    }

    #[test]
    fn text_kinds_come_from_the_name() {
        assert_eq!(sniff(b"hello", None), "text/plain");
        assert_eq!(sniff(b"# hi", Some("a.md")), "text/markdown");
        assert_eq!(sniff(b"a,b", Some("A.CSV")), "text/csv");
        assert_eq!(sniff(b"{}", Some("x.json")), "application/json");
        assert_eq!(sniff(b"<p>", Some("x.html")), "text/html");
        assert_eq!(sniff(b"<svg/>", Some("x.svg")), "image/svg+xml");
        assert_eq!(class_of("image/svg+xml"), AttachmentClass::Text);
        assert_eq!(sniff(br#"{"asset": {"version": "2.0"}}"#, Some("m.gltf")), "model/gltf+json");
        assert_eq!(sniff(br#"{"x": {"asset": 1}}"#, Some("m.gltf")), "application/json");
        assert_eq!(sniff(b"solid cube\nfacet normal 0 0 1\n", None), "model/stl");
        assert_eq!(sniff(b"solid foundations are good", None), "text/plain");
        assert_eq!(sniff(b"v 0 0 0\nf 1 2 3\n", Some("m.obj")), "model/obj");
        // A cut-off multi-byte character at the end of the head.
        assert_eq!(sniff("héllo é".as_bytes().split_last().unwrap().1, None), "text/plain");
        assert_eq!(sniff(b"a\0b", None), OCTET);
        assert_eq!(sniff(&[0xC3, 0x28, b'a'], None), OCTET);
    }

    #[test]
    fn jpeg_dims_skip_fill_bytes_and_segments() {
        let mut j = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0xAA, 0xBB, 0xFF, 0xFF, 0xFF, 0xC2, 0x00, 0x11, 0x08];
        j.extend_from_slice(&480u16.to_be_bytes());
        j.extend_from_slice(&640u16.to_be_bytes());
        assert_eq!(image_dims(&j, "image/jpeg"), Some((640, 480)));
        // DHT (C4) is not a frame header.
        let k = [0xFF, 0xD8, 0xFF, 0xC4, 0x00, 0x07, 0x00, 0x10, 0x00, 0x20, 0x00];
        assert_eq!(image_dims(&k, "image/jpeg"), None);
    }

    #[test]
    fn tiff_and_bmp_dims() {
        let mut t = b"II*\0\x08\0\0\0".to_vec();
        t.extend_from_slice(&2u16.to_le_bytes());
        t.extend_from_slice(&[0x00, 0x01, 3, 0, 1, 0, 0, 0, 0x20, 0x03, 0, 0]);
        t.extend_from_slice(&[0x01, 0x01, 4, 0, 1, 0, 0, 0, 0x58, 0x02, 0, 0]);
        assert_eq!(sniff(&t, None), "image/tiff");
        assert_eq!(image_dims(&t, "image/tiff"), Some((800, 600)));
        let mut b = b"BM".to_vec();
        b.extend_from_slice(&[0; 12]);
        b.extend_from_slice(&40u32.to_le_bytes());
        b.extend_from_slice(&300i32.to_le_bytes());
        b.extend_from_slice(&(-200i32).to_le_bytes());
        assert_eq!(sniff(&b, None), "image/bmp");
        assert_eq!(image_dims(&b, "image/bmp"), Some((300, 200)));
    }

    #[test]
    fn safe_names() {
        assert_eq!(safe_name(Some("../../etc/passwd"), "text/plain"), "passwd");
        assert_eq!(safe_name(Some("..\\..\\x"), "text/plain"), "x");
        assert_eq!(safe_name(Some("a/b/../c"), "text/plain"), "c");
        assert_eq!(safe_name(Some(".."), "image/png"), "file.png");
        assert_eq!(safe_name(Some("."), "image/jpeg"), "file.jpg");
        assert_eq!(safe_name(Some(""), "application/pdf"), "file.pdf");
        assert_eq!(safe_name(None, "x/unknown"), "file.bin");
        assert_eq!(safe_name(Some("dir/"), "image/heic"), "file.heic");
        assert_eq!(safe_name(Some("a\0b\nc.txt"), "text/plain"), "abc.txt");
        assert_eq!(safe_name(Some(".hidden"), "text/plain"), "hidden");
        assert_eq!(safe_name(Some("  name. . "), "text/plain"), "name");
        assert_eq!(safe_name(Some("a:b*c?.png"), "image/png"), "a_b_c_.png");
        assert_eq!(safe_name(Some("Résumé 2026 (final).pdf"), "application/pdf"), "Résumé 2026 (final).pdf");
        assert_eq!(safe_name(Some("报告.docx"), DOCX), "报告.docx");
        assert_eq!(safe_name(Some("evil\u{202E}gpj.exe"), OCTET), "evil_gpj.exe");
        assert_eq!(safe_name(Some("CON.txt"), "text/plain"), "_CON.txt");
        let long = format!("{}.jpeg", "é".repeat(200));
        let s = safe_name(Some(&long), "image/jpeg");
        assert!(s.len() <= NAME_MAX, "{}", s.len());
        assert!(s.ends_with(".jpeg"));
        let long = "x".repeat(500);
        assert_eq!(safe_name(Some(&long), OCTET).len(), NAME_MAX);
    }

    fn assert_safe(s: &str) {
        assert!(!s.is_empty());
        assert!(s.len() <= NAME_MAX);
        assert!(!s.contains('/') && !s.contains('\\') && !s.contains('\0'));
        assert!(!s.starts_with('.'));
        assert!(s != "." && s != "..");
        assert!(!s.chars().any(char::is_control));
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2000))]

        #[test]
        fn random_bytes_never_panic(bytes in proptest::collection::vec(any::<u8>(), 0..2048)) {
            let mime = sniff(&bytes, Some("x.gltf"));
            let _ = class_of(mime);
            for m in ["image/png", "image/gif", "image/jpeg", "image/webp", "image/bmp", "image/tiff", "image/heic", "image/avif", mime] {
                let _ = image_dims(&bytes, m);
            }
        }

        #[test]
        fn headers_with_random_tails_never_panic(
            prefix in prop::sample::select(vec![
                b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec(),
                vec![0xFF, 0xD8, 0xFF],
                b"RIFF\0\0\0\0WEBPVP8 ".to_vec(),
                b"RIFF\0\0\0\0WEBPVP8L".to_vec(),
                b"RIFF\0\0\0\0WEBPVP8X".to_vec(),
                b"II*\0".to_vec(),
                b"MM\0*".to_vec(),
                b"BM".to_vec(),
                b"\0\0\0\x18ftypheic\0\0\0\0mif1heic".to_vec(),
                b"\0\0\0\x01ftypavif".to_vec(),
                b"PK\x03\x04".to_vec(),
                b"GIF89a".to_vec(),
                vec![0xFF, 0xFE],
                vec![0xFE, 0xFF],
            ]),
            tail in proptest::collection::vec(any::<u8>(), 0..512),
            cut in 0usize..600,
        ) {
            let mut b = prefix;
            b.extend_from_slice(&tail);
            b.truncate(cut);
            let mime = sniff(&b, None);
            let _ = image_dims(&b, mime);
            let _ = image_dims(&b, "image/heic");
            let _ = image_dims(&b, "image/jpeg");
            let _ = image_dims(&b, "image/tiff");
        }

        #[test]
        fn heif_box_trees_never_panic(boxes in proptest::collection::vec((any::<u32>(), prop::sample::select(vec![*b"meta", *b"iprp", *b"ipco", *b"ispe", *b"free"]), proptest::collection::vec(any::<u8>(), 0..32)), 0..12)) {
            let mut b = Vec::new();
            for (size, kind, body) in boxes {
                b.extend_from_slice(&(size % 64).to_be_bytes());
                b.extend_from_slice(&kind);
                b.extend_from_slice(&body);
            }
            let _ = image_dims(&b, "image/heic");
        }

        #[test]
        fn safe_name_is_always_one_safe_component(name in ".{0,300}") {
            assert_safe(&safe_name(Some(&name), "image/png"));
        }

        #[test]
        fn safe_name_of_path_like_strings(parts in proptest::collection::vec(prop::sample::select(vec!["..", ".", "/", "\\", "a", "\0", "\n", " ", "é", "x.png", "...."]), 0..20)) {
            assert_safe(&safe_name(Some(&parts.concat()), "image/jpeg"));
        }
    }
}
