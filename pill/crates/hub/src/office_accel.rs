//! Native Office acceleration for deliverables (PO-2A): a large document's
//! read-only inspection made from one opening of its package and kept by
//! its content, a workbook's recalculation metadata, and preview pictures
//! of its slides, pages and sheets drawn here and kept in the derived
//! asset cache ([`crate::derived_assets`]).
//!
//! - **One pass, kept.** [`inspect_cached`] reads the package once
//!   ([`pill_office::inspect_accelerated`] under
//!   [`PackageLimits::large_file`]) and keeps the answer as
//!   [`INSPECT_KEY`] of the revision it was read at, said to be derived
//!   from the bytes' SHA-256: the same bytes under another revision (or
//!   deliverable) are never read twice.
//! - **Purged with their revision.** Every entry is kept as a committed
//!   revision's, so forgetting the revision
//!   ([`DerivedAssetCache::forget_revisions`], a provider's copies let go)
//!   lets every one of its assets go. Bytes no revision names (a machine's
//!   file as it is now) are kept as `live-<sha256>` only where the caller
//!   allows it, never for a provider's document.
//! - **Previews drawn only of what is safe.** A package that declares a
//!   DTD anywhere, an encrypted or signed one, one that is not an Office
//!   document, a key of another kind of document or an index past its end
//!   is refused before anything is kept. Every piece of the document's text
//!   is cut short, stripped of control characters and escaped before it is
//!   drawn; the SVG is the hub's own, drawn with its own fonts and nothing
//!   resolved ([`crate::visual_render::rasterize_svg`]).
//! - **Bounded.** At most [`ACCEL_CONCURRENCY`] previews are drawn at once,
//!   off the runtime, each within [`THUMBNAIL_WITHIN`], of documents of at
//!   most [`ACCEL_BYTES_MOST`].

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use pill_office::{AcceleratedInspection, CellValue, OfficeError, OfficeKind, PackageLimits, SheetSelector};

use crate::derived_assets::{safe_name, DerivedAsset, DerivedAssetCache};

/// How many previews are drawn at once, hub-wide.
pub const ACCEL_CONCURRENCY: usize = 4;
/// The largest document inspected or drawn here.
pub const ACCEL_BYTES_MOST: u64 = 64 << 20;
/// How long one preview may take to draw.
pub const THUMBNAIL_WITHIN: Duration = Duration::from_secs(15);
/// The asset key a cached inspection is kept under: its version bumped
/// whenever the inspection gains fields (v2: shape style readback; v3:
/// tracked changes and comments with their places), so an
/// older cached answer is read again rather than served without them.
pub const INSPECT_KEY: &str = "office-inspect-v3.json";
/// The highest slide, page or sheet index a preview key names, plus one.
pub const INDEX_MOST: u32 = 500;
/// The largest cached inspection kept: a larger one is made again.
const INSPECT_JSON_MOST: usize = 16 << 20;
/// Body blocks drawn on one preview page.
pub const PAGE_BLOCKS: usize = 18;
/// The largest SVG drawn for a preview.
pub const SVG_BYTES_MOST: usize = 2 << 20;
/// The most pieces of text one preview draws.
const TEXTS_MOST: usize = 400;
/// The most lines of text one slide's shape draws.
const SHAPE_LINES_MOST: usize = 48;
/// The shortest and longest line text wraps to, in characters.
const LINE_LEAST: usize = 4;
const LINE_MOST: usize = 256;
/// The smallest shape drawn, in pixels on either side.
const SHAPE_LEAST: f32 = 4.0;
/// Indexed previews an inspection lists after the cover.
const LISTED_MOST: usize = 4;
const PNG: &str = "image/png";
const JSON: &str = "application/json";

/// The places to draw in ([`ACCEL_CONCURRENCY`]).
fn slots() -> Arc<tokio::sync::Semaphore> {
    static SLOTS: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    SLOTS.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(ACCEL_CONCURRENCY))).clone()
}

// ------------------------------------------------------------- inspection

/// An inspection, and whether it was read back from the cache.
#[derive(Clone, Debug)]
pub struct CachedInspection {
    pub inspection: AcceleratedInspection,
    pub cache_hit: bool,
}

/// The revision an inspection of bytes whose SHA-256 is `sha256` is kept
/// under: the committed `revision` they are, else `live-<sha256>` where
/// `allow_live_cache` (never for a provider's document), else none.
pub fn cache_revision(revision: Option<&str>, allow_live_cache: bool, sha256: &str) -> Option<String> {
    match revision {
        Some(revision) => safe_name(revision).then(|| revision.to_owned()),
        None => allow_live_cache.then(|| format!("live-{sha256}")),
    }
}

/// An inspection kept as JSON, if it reads back and is of these bytes.
fn read_back(json: &[u8], sha256: &str) -> Option<AcceleratedInspection> {
    let inspection: AcceleratedInspection = serde_json::from_slice(json).ok()?;
    inspection.base_hash.eq_ignore_ascii_case(sha256).then_some(inspection)
}

/// A package's read-only inspection: read back from `cache` when these
/// bytes were inspected before (under any revision), else made in one pass
/// under [`PackageLimits::large_file`] and kept as `revision`'s (or as
/// `live-<sha256>` where `allow_live_cache`; with neither, nothing is
/// kept). A cached inspection that no longer reads back is made again.
/// Blocking: run it off the runtime.
pub fn inspect_cached(cache: Option<&DerivedAssetCache>, revision: Option<&str>, allow_live_cache: bool, bytes: &[u8]) -> Result<CachedInspection, OfficeError> {
    if bytes.len() as u64 > ACCEL_BYTES_MOST {
        return Err(OfficeError::InvalidValue(format!("a document inspected here is at most {} MiB", ACCEL_BYTES_MOST >> 20)));
    }
    let sha256 = pill_proto::sha256_hex(bytes);
    let kept_as = cache_revision(revision, allow_live_cache, &sha256);
    if let Some(cache) = cache {
        // Kept as this revision's already.
        if let Some(own) = kept_as.as_deref() {
            let found = cache.get(own, INSPECT_KEY).filter(|asset| asset.source_sha256.as_deref() == Some(sha256.as_str()));
            if let Some(inspection) = found.and_then(|asset| cache.read_bytes(&asset).ok()).and_then(|json| read_back(&json, &sha256)) {
                return Ok(CachedInspection { inspection, cache_hit: true });
            }
        }
        // The same bytes, inspected under another revision: kept as this
        // one's too, so it goes with it.
        if let Some(asset) = cache.get_by_source(&sha256, INSPECT_KEY) {
            if let Some((json, inspection)) = cache.read_bytes(&asset).ok().and_then(|json| read_back(&json, &sha256).map(|inspection| (json, inspection))) {
                if let Some(own) = kept_as.as_deref().filter(|own| *own != asset.revision) {
                    let _ = cache.put_for_source(own, INSPECT_KEY, &sha256, JSON, "office-inspect.json", &json);
                }
                return Ok(CachedInspection { inspection, cache_hit: true });
            }
        }
    }
    let inspection = pill_office::inspect_accelerated(bytes, &PackageLimits::large_file())?;
    if let (Some(cache), Some(own)) = (cache, kept_as.as_deref()) {
        if let Ok(json) = serde_json::to_vec(&inspection) {
            if json.len() <= INSPECT_JSON_MOST {
                let _ = cache.put_for_source(own, INSPECT_KEY, &sha256, JSON, "office-inspect.json", &json);
            }
        }
    }
    Ok(CachedInspection { inspection, cache_hit: false })
}

// ---------------------------------------------------------------- previews

/// A preview picture's asset key: `office-thumb.png` (the cover: a deck's
/// first slide, a document's first page, a workbook's first visible
/// sheet), `office-slide-<n>.png`, `office-page-<n>.png` or
/// `office-sheet-<n>.png` (`n` zero-based, below [`INDEX_MOST`], written
/// without leading zeros).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PreviewKey {
    Cover,
    Slide(u32),
    Page(u32),
    Sheet(u32),
}

impl PreviewKey {
    /// The preview an asset key names, if it names one.
    pub fn parse(key: &str) -> Option<PreviewKey> {
        if key == "office-thumb.png" {
            return Some(PreviewKey::Cover);
        }
        let (kind, rest) = key.strip_prefix("office-")?.split_once('-')?;
        let digits = rest.strip_suffix(".png")?;
        if digits.is_empty() || digits.len() > 3 || !digits.bytes().all(|b| b.is_ascii_digit()) || (digits.len() > 1 && digits.starts_with('0')) {
            return None;
        }
        let n: u32 = digits.parse().ok().filter(|n| *n < INDEX_MOST)?;
        match kind {
            "slide" => Some(PreviewKey::Slide(n)),
            "page" => Some(PreviewKey::Page(n)),
            "sheet" => Some(PreviewKey::Sheet(n)),
            _ => None,
        }
    }

    /// Its asset key.
    pub fn asset_key(&self) -> String {
        match self {
            PreviewKey::Cover => "office-thumb.png".to_owned(),
            PreviewKey::Slide(n) => format!("office-slide-{n}.png"),
            PreviewKey::Page(n) => format!("office-page-{n}.png"),
            PreviewKey::Sheet(n) => format!("office-sheet-{n}.png"),
        }
    }
}

/// How many slides, pages or sheets an inspection previews, by kind.
fn preview_count(inspection: &AcceleratedInspection) -> Option<usize> {
    match inspection.kind {
        OfficeKind::Pptx => inspection.deck.as_ref().map(|deck| deck.slides.len()),
        OfficeKind::Docx => inspection.document.as_ref().map(|doc| doc.blocks.len().div_ceil(PAGE_BLOCKS).max(1)),
        OfficeKind::Xlsx => inspection.workbook.as_ref().map(|book| book.sheets.len()),
        _ => None,
    }
}

/// The cover of a document of this kind, as an indexed key.
fn cover_of(inspection: &AcceleratedInspection) -> Option<PreviewKey> {
    match inspection.kind {
        OfficeKind::Pptx => Some(PreviewKey::Slide(0)),
        OfficeKind::Docx => Some(PreviewKey::Page(0)),
        OfficeKind::Xlsx => {
            let book = inspection.workbook.as_ref()?;
            let first = book.sheets.iter().position(|s| s.state == pill_office::xlsx::SheetState::Visible && s.kind == pill_office::xlsx::SheetKind::Worksheet).unwrap_or(0);
            Some(PreviewKey::Sheet(first as u32))
        }
        _ => None,
    }
}

/// Why a preview of `key` is never drawn of this package, if it is not.
pub fn preview_refusal(inspection: &AcceleratedInspection, key: PreviewKey) -> Option<String> {
    let audit = &inspection.audit;
    if audit.dtd_parts().next().is_some() {
        return Some("the package holds parts that declare a DTD: no preview is drawn of it".into());
    }
    if audit.is_protected() {
        return Some("the package is encrypted or signed: no preview is drawn of it".into());
    }
    if !matches!(inspection.kind, OfficeKind::Xlsx | OfficeKind::Docx | OfficeKind::Pptx) {
        return Some("not a workbook, document or presentation".into());
    }
    let indexed = match key {
        PreviewKey::Cover => match cover_of(inspection) {
            Some(cover) => cover,
            None => return Some("the document is too large to preview".into()),
        },
        other => other,
    };
    let (n, fits) = match indexed {
        PreviewKey::Slide(n) => (n, inspection.kind == OfficeKind::Pptx),
        PreviewKey::Page(n) => (n, inspection.kind == OfficeKind::Docx),
        PreviewKey::Sheet(n) => (n, inspection.kind == OfficeKind::Xlsx),
        PreviewKey::Cover => unreachable!("a cover is an indexed key"),
    };
    if !fits {
        return Some("that preview is of another kind of document".into());
    }
    match preview_count(inspection) {
        None => Some("the document is too large to preview".into()),
        Some(count) if n as usize >= count => Some(format!("the document has {count}: there is no preview {}", n + 1)),
        Some(_) => None,
    }
}

/// The previews an inspection lists as there to stream: the cover and the
/// first few slides, pages or sheets, where one may be drawn.
pub fn listed_previews(inspection: &AcceleratedInspection) -> Vec<String> {
    if preview_refusal(inspection, PreviewKey::Cover).is_some() {
        return Vec::new();
    }
    let count = preview_count(inspection).unwrap_or(0).min(LISTED_MOST) as u32;
    let indexed = (0..count).map(|n| match inspection.kind {
        OfficeKind::Pptx => PreviewKey::Slide(n),
        OfficeKind::Docx => PreviewKey::Page(n),
        _ => PreviewKey::Sheet(n),
    });
    std::iter::once(PreviewKey::Cover).chain(indexed).map(|key| key.asset_key()).collect()
}

/// The preview `key` of `revision` kept for its bytes, whose SHA-256 is
/// `source_sha256`, without reading them: kept as the revision's already,
/// or the same picture of the same bytes kept under another revision, kept
/// as this one's too (refused for a revision forgotten). None when it must
/// be drawn. Blocking.
pub fn alias_thumbnail(cache: &DerivedAssetCache, revision: &str, key: PreviewKey, source_sha256: &str) -> Option<DerivedAsset> {
    let asset_key = key.asset_key();
    let source = source_sha256.to_ascii_lowercase();
    if let Some(kept) = cache.get(revision, &asset_key).filter(|asset| asset.source_sha256.as_deref() == Some(source.as_str())) {
        return Some(kept);
    }
    let same = cache.get_by_source(&source, &asset_key)?;
    let png = cache.read_bytes(&same).ok()?;
    cache.put_for_source(revision, &asset_key, &source, PNG, &asset_key, &png).ok()
}

/// The preview `key` of `revision`, drawn of the bytes `load` reads: one of
/// the [`ACCEL_CONCURRENCY`] places to draw taken first, then the bytes
/// read and the picture drawn off the runtime ([`thumbnail_kept`]), all
/// within [`THUMBNAIL_WITHIN`] of the call. A refused preview keeps
/// nothing.
pub async fn ensure_thumbnail(cache: Arc<DerivedAssetCache>, revision: String, key: PreviewKey, load: impl std::future::Future<Output = Option<Arc<[u8]>>>) -> Result<DerivedAsset, String> {
    if !safe_name(&revision) {
        return Err("no such revision".into());
    }
    let deadline = tokio::time::Instant::now() + THUMBNAIL_WITHIN;
    let late = || "the preview took too long to draw".to_owned();
    let permit = tokio::time::timeout_at(deadline, slots().acquire_owned()).await.map_err(|_| late())?.map_err(|_| "the hub is stopping".to_owned())?;
    let bytes = tokio::time::timeout_at(deadline, load).await.map_err(|_| late())?.ok_or("the revision's bytes could not be read")?;
    if bytes.len() as u64 > ACCEL_BYTES_MOST {
        return Err(format!("a document previewed here is at most {} MiB", ACCEL_BYTES_MOST >> 20));
    }
    // The permit goes with the work: one given up on still holds it.
    let work = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        thumbnail_kept(&cache, &revision, key, &bytes)
    });
    match tokio::time::timeout_at(deadline, work).await {
        Ok(Ok(done)) => done,
        Ok(Err(err)) => Err(format!("the preview's work stopped: {err}")),
        Err(_) => Err(late()),
    }
}

/// [`ensure_thumbnail`]'s blocking work: the picture kept for these bytes,
/// or drawn and kept, with the inspection it was drawn from kept beside it
/// as the revision's. Blocking.
pub fn thumbnail_kept(cache: &DerivedAssetCache, revision: &str, key: PreviewKey, bytes: &[u8]) -> Result<DerivedAsset, String> {
    let asset_key = key.asset_key();
    let sha256 = pill_proto::sha256_hex(bytes);
    if let Some(kept) = alias_thumbnail(cache, revision, key, &sha256) {
        return Ok(kept);
    }
    // Read (from the cache where it can be) but never kept before the
    // picture is: a refused preview keeps nothing.
    let inspected = inspect_cached(Some(cache), None, false, bytes).map_err(|err| err.to_string())?;
    let png = render_from(&inspected.inspection, bytes, key)?;
    let kept = cache.put_for_source(revision, &asset_key, &sha256, PNG, &asset_key, &png)?;
    // Kept (so neither refused nor forgotten): its inspection too, so the
    // next preview of the revision reads it back.
    if cache.get(revision, INSPECT_KEY).is_none() {
        if let Ok(json) = serde_json::to_vec(&inspected.inspection) {
            if json.len() <= INSPECT_JSON_MOST {
                let _ = cache.put_for_source(revision, INSPECT_KEY, &sha256, JSON, "office-inspect.json", &json);
            }
        }
    }
    Ok(kept)
}

/// A preview of a package, drawn as a PNG, or why it is not drawn.
/// Blocking.
pub fn render_thumbnail(bytes: &[u8], key: PreviewKey) -> Result<Vec<u8>, String> {
    if bytes.len() as u64 > ACCEL_BYTES_MOST {
        return Err(format!("a document previewed here is at most {} MiB", ACCEL_BYTES_MOST >> 20));
    }
    let inspection = pill_office::inspect_accelerated(bytes, &PackageLimits::large_file()).map_err(|err| err.to_string())?;
    render_from(&inspection, bytes, key)
}

fn render_from(inspection: &AcceleratedInspection, bytes: &[u8], key: PreviewKey) -> Result<Vec<u8>, String> {
    if let Some(why) = preview_refusal(inspection, key) {
        return Err(why);
    }
    let indexed = match key {
        PreviewKey::Cover => cover_of(inspection).ok_or("the document is too large to preview")?,
        other => other,
    };
    let (svg, width, height) = match indexed {
        PreviewKey::Slide(n) => slide_svg(inspection, n as usize)?,
        PreviewKey::Page(n) => page_svg(inspection, n as usize)?,
        PreviewKey::Sheet(n) => sheet_svg(inspection, bytes, n as usize)?,
        PreviewKey::Cover => unreachable!("a cover is an indexed key"),
    };
    if svg.len() > SVG_BYTES_MOST {
        return Err("the preview would be too large to draw".into());
    }
    crate::visual_render::rasterize_svg(&svg, width, height)
}

// ------------------------------------------------------------------ drawing

const PAPER: &str = "#FBFAF7";
const SURFACE: &str = "#FFFFFF";
const INK: &str = "#1F2328";
const MUTED: &str = "#6B7280";
const LINE: &str = "#E2DED6";
const ACCENT: &str = "#3B5BDB";
const TINT: &str = "#EEF2FF";
const WARN: &str = "#B54708";
const WARN_TINT: &str = "#FEF0C7";
/// An average character's width in Inter, as a share of the font size.
const CHAR_WIDTH: f32 = 0.56;

/// Text as drawn: control characters (and the two non-characters XML
/// refuses) left out, runs of white space one space, at most `most`
/// characters (cut with `…`), every XML special character escaped.
pub fn svg_text(text: &str, most: usize) -> String {
    // At most `most + 1` characters kept: past that, it is cut.
    let mut kept: Vec<char> = Vec::with_capacity(most.min(512) + 1);
    let mut space = false;
    for c in text.chars() {
        if c.is_whitespace() {
            space = !kept.is_empty();
            continue;
        }
        if c.is_control() || matches!(c, '\u{FFFE}' | '\u{FFFF}') {
            continue;
        }
        if space {
            kept.push(' ');
            space = false;
        }
        kept.push(c);
        if kept.len() > most {
            break;
        }
    }
    if kept.len() > most {
        kept.truncate(most.saturating_sub(1));
        while kept.last() == Some(&' ') {
            kept.pop();
        }
        kept.push('…');
    }
    let mut out = String::with_capacity(kept.len() + 8);
    for c in kept {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}

/// Text wrapped to `width` pixels at `size`, at most `lines` lines (the
/// last cut with `…` when there is more), each not yet escaped.
fn wrap(text: &str, width: f32, size: f32, lines: usize) -> Vec<String> {
    let fit = width / (size * CHAR_WIDTH);
    let per_line = if fit.is_finite() { (fit.floor().max(0.0) as usize).clamp(LINE_LEAST, LINE_MOST) } else { LINE_LEAST };
    let mut out: Vec<String> = Vec::new();
    if lines == 0 {
        return out;
    }
    // Never more of the text read than the lines can hold, and one more.
    let budget = per_line * (lines + 1);
    let mut head = String::new();
    let mut cut = false;
    for (n, c) in text.chars().enumerate() {
        if n == budget {
            cut = true;
            break;
        }
        head.push(if c.is_whitespace() { ' ' } else { c });
    }
    let mut line = String::new();
    let mut line_len = 0usize;
    let mut more = cut;
    'words: for word in head.split(' ').filter(|w| !w.is_empty()) {
        let mut word = word;
        let mut word_len = word.chars().count();
        loop {
            let room = if line_len == 0 { per_line } else { per_line.saturating_sub(line_len + 1) };
            if word_len <= room {
                if line_len > 0 {
                    line.push(' ');
                    line_len += 1;
                }
                line.push_str(word);
                line_len += word_len;
                continue 'words;
            }
            if line_len == 0 {
                // A word longer than a line: broken where the line ends.
                let at = word.char_indices().nth(per_line).map_or(word.len(), |(at, _)| at);
                line.push_str(&word[..at]);
                word = &word[at..];
                word_len -= per_line;
            }
            out.push(std::mem::take(&mut line));
            line_len = 0;
            if out.len() == lines {
                more = true;
                break 'words;
            }
        }
    }
    if line_len > 0 {
        if out.len() < lines {
            out.push(line);
        } else {
            more = true;
        }
    }
    if more {
        if let Some(last) = out.last_mut() {
            let kept: String = last.chars().take(per_line.saturating_sub(1)).collect();
            *last = format!("{}…", kept.trim_end());
        }
    }
    out
}

/// A picture under way: its SVG body.
struct Canvas {
    svg: String,
    clips: usize,
    /// Pieces of text drawn: at most [`TEXTS_MOST`].
    texts: usize,
}

impl Canvas {
    fn new() -> Canvas {
        Canvas { svg: String::new(), clips: 0, texts: 0 }
    }

    /// A rectangle at `(x, y, width, height)`.
    fn rect(&mut self, (x, y, w, h): (f32, f32, f32, f32), fill: &str, stroke: Option<&str>, radius: f32) {
        let stroke = stroke.map(|s| format!(r#" stroke="{s}" stroke-width="1""#)).unwrap_or_default();
        let _ = write!(self.svg, r#"<rect x="{x:.1}" y="{y:.1}" width="{:.1}" height="{:.1}" rx="{radius:.1}" fill="{fill}"{stroke}/>"#, w.max(0.0), h.max(0.0));
    }

    /// One line of text, already wrapped; escaped here.
    fn text(&mut self, line: &str, x: f32, y: f32, size: f32, fill: &str, bold: bool) {
        if self.texts >= TEXTS_MOST {
            return;
        }
        self.texts += 1;
        let weight = if bold { r#" font-weight="600""# } else { "" };
        let _ = write!(self.svg, r#"<text x="{x:.1}" y="{y:.1}" font-size="{size:.1}" fill="{fill}"{weight}>{}</text>"#, svg_text(line, 400));
    }

    /// Lines of text from `y` (the first line's top), each `size * 1.35`
    /// apart: how far down it went.
    fn lines(&mut self, lines: &[String], x: f32, y: f32, size: f32, fill: &str, bold: bool) -> f32 {
        let step = size * 1.35;
        for (k, line) in lines.iter().enumerate() {
            self.text(line, x, y + size + k as f32 * step, size, fill, bold);
        }
        lines.len() as f32 * step
    }

    /// A small rounded badge with `label` at `x`, `y`: its width.
    fn badge(&mut self, label: &str, x: f32, y: f32, fill: &str, ink: &str) -> f32 {
        let size = 11.0;
        let width = label.chars().count() as f32 * size * CHAR_WIDTH + 14.0;
        self.rect((x, y, width, 20.0), fill, None, 10.0);
        self.text(label, x + 7.0, y + 14.5, size, ink, true);
        width
    }

    /// Begins a group clipped to a rectangle (closed with [`Canvas::end`]).
    fn clip(&mut self, x: f32, y: f32, w: f32, h: f32) {
        self.clips += 1;
        let id = self.clips;
        let _ = write!(self.svg, r#"<clipPath id="c{id}"><rect x="{x:.1}" y="{y:.1}" width="{:.1}" height="{:.1}"/></clipPath><g clip-path="url(#c{id})">"#, w.max(0.0), h.max(0.0));
    }

    fn end(&mut self) {
        self.svg.push_str("</g>");
    }

    fn finish(self, width: u32, height: u32) -> (String, u32, u32) {
        let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}"><rect width="{width}" height="{height}" fill="{PAPER}"/>{}</svg>"#, self.svg);
        (svg, width, height)
    }
}

/// A slide: its shapes where they are, scaled to the picture, each one's
/// text inside it; pictures, tables and charts as labelled boxes.
fn slide_svg(inspection: &AcceleratedInspection, n: usize) -> Result<(String, u32, u32), String> {
    use pill_office::pptx::ShapeKind;
    let deck = inspection.deck.as_ref().ok_or("the presentation could not be read")?;
    let slide = deck.slides.get(n).ok_or("no such slide")?;
    let (sw, sh) = (deck.slide_width.filter(|w| *w > 0).unwrap_or(12_192_000), deck.slide_height.filter(|h| *h > 0).unwrap_or(6_858_000));
    let width = 960u32;
    let height = ((width as f64 * sh as f64 / sw as f64).round() as u32).clamp(240, 1600);
    let scale = width as f32 / sw as f32;
    let scale_y = height as f32 / sh as f32;
    let mut c = Canvas::new();
    c.rect((0.0, 0.0, width as f32, height as f32), SURFACE, None, 0.0);
    let mut drew_title = false;
    for shape in slide.shapes.iter().take(80) {
        let Some(b) = shape.bounds.filter(|b| b.cx > 0 && b.cy > 0) else { continue };
        // Cut to the slide: a shape off it, too small to see or not a
        // number is not drawn.
        let (x0, y0) = (b.x as f32 * scale, b.y as f32 * scale_y);
        let (x1, y1) = (x0 + b.cx as f32 * scale, y0 + b.cy as f32 * scale_y);
        let (x, y) = (x0.max(0.0), y0.max(0.0));
        let (w, h) = (x1.min(width as f32) - x, y1.min(height as f32) - y);
        if ![x, y, w, h].iter().all(|v| v.is_finite()) || w < SHAPE_LEAST || h < SHAPE_LEAST {
            continue;
        }
        let label = match shape.kind {
            ShapeKind::Picture => Some("Picture"),
            ShapeKind::GraphicFrame => Some("Table or chart"),
            ShapeKind::Group => Some("Group"),
            _ => None,
        };
        if let Some(label) = label {
            c.rect((x, y, w, h), "#F1F3F5", Some(LINE), 4.0);
            c.clip(x, y, w, h);
            c.text(label, x + 8.0, y + 18.0, 12.0, MUTED, true);
            c.end();
            continue;
        }
        let text = shape.text.trim();
        if text.is_empty() {
            if shape.kind == ShapeKind::Shape {
                c.rect((x, y, w, h), "none", Some(LINE), 4.0);
            }
            continue;
        }
        let title = matches!(shape.placeholder.as_deref(), Some("title" | "ctrTitle"));
        drew_title |= title;
        let size = if title { 30.0 } else if shape.placeholder.as_deref() == Some("subTitle") { 20.0 } else { 16.0 };
        let fits = (((h - 8.0) / (size * 1.35)).floor().max(1.0) as usize).min(SHAPE_LINES_MOST);
        c.clip(x, y, w, h);
        let mut top = y + 4.0;
        for paragraph in text.lines().filter(|p| !p.trim().is_empty()) {
            let left = fits.saturating_sub(((top - y - 4.0) / (size * 1.35)).round() as usize);
            if left == 0 {
                break;
            }
            let lines = wrap(paragraph, w - 12.0, size, left);
            top += c.lines(&lines, x + 6.0, top, size, INK, title);
        }
        c.end();
    }
    if !drew_title {
        if let Some(title) = slide.title.as_deref().filter(|t| !t.trim().is_empty()) {
            let lines = wrap(title, width as f32 - 96.0, 30.0, 2);
            c.lines(&lines, 48.0, 36.0, 30.0, INK, true);
        }
    }
    let label = format!("Slide {} of {}", n + 1, deck.slides.len());
    let badge_width = |text: &str| text.chars().count() as f32 * 11.0 * CHAR_WIDTH + 14.0;
    let x = width as f32 - 16.0 - badge_width(&label);
    let y = height as f32 - 32.0;
    c.badge(&label, x, y, TINT, ACCENT);
    if slide.hidden {
        c.badge("Hidden", x - 6.0 - badge_width("Hidden"), y, WARN_TINT, WARN);
    }
    Ok(c.finish(width, height))
}

/// A page of a document: [`PAGE_BLOCKS`] body blocks, headings by level,
/// paragraphs wrapped, tables as small grids.
fn page_svg(inspection: &AcceleratedInspection, n: usize) -> Result<(String, u32, u32), String> {
    let doc = inspection.document.as_ref().ok_or("the document could not be read")?;
    let (width, height) = (680u32, 880u32);
    let (margin, inner) = (56.0f32, 680.0f32 - 112.0);
    let bottom = height as f32 - margin;
    let levels: HashMap<usize, u8> = doc.outline.iter().map(|h| (h.block_index, h.level)).collect();
    let tables: HashMap<usize, &pill_office::docx::TableSummary> = doc.tables.iter().map(|t| (t.block_index, t)).collect();
    let mut c = Canvas::new();
    c.rect((24.0, 20.0, width as f32 - 48.0, height as f32 - 40.0), SURFACE, Some(LINE), 6.0);
    let mut y = margin;
    for block in doc.blocks.iter().skip(n * PAGE_BLOCKS).take(PAGE_BLOCKS) {
        if y >= bottom - 16.0 {
            break;
        }
        let room = ((bottom - y) / 18.0).floor().max(1.0) as usize;
        if let Some(table) = tables.get(&block.block_index) {
            let cols = table.preview.iter().map(Vec::len).max().unwrap_or(0).max(1);
            let cell_w = inner / cols as f32;
            for (r, row) in table.preview.iter().enumerate() {
                if y + 22.0 > bottom {
                    break;
                }
                let fill = if r == 0 { "#F3F4F6" } else { SURFACE };
                for (k, cell) in row.iter().enumerate() {
                    let x = margin + k as f32 * cell_w;
                    c.rect((x, y, cell_w, 22.0), fill, Some(LINE), 0.0);
                    c.clip(x, y, cell_w, 22.0);
                    c.text(cell, x + 5.0, y + 15.0, 10.5, INK, r == 0);
                    c.end();
                }
                y += 22.0;
            }
            if table.rows > table.preview.len() {
                c.text(&format!("{} rows × {} columns", table.rows, table.cols), margin, y + 14.0, 10.0, MUTED, false);
                y += 18.0;
            }
            y += 12.0;
            continue;
        }
        if block.text.trim().is_empty() {
            y += 8.0;
            continue;
        }
        let level = levels.get(&block.block_index).copied().or_else(|| block.style_id.as_deref().filter(|s| s.eq_ignore_ascii_case("Title")).map(|_| 0));
        let (size, bold, most, fill) = match level {
            Some(0 | 1) => (22.0, true, 2, INK),
            Some(2) => (17.0, true, 2, INK),
            Some(_) => (14.0, true, 2, INK),
            None => (12.5, false, 4, "#30353B"),
        };
        let lines = wrap(&block.text, inner, size, most.min(room));
        y += c.lines(&lines, margin, y, size, fill, bold) + if bold { 10.0 } else { 8.0 };
    }
    let pages = doc.blocks.len().div_ceil(PAGE_BLOCKS).max(1);
    c.text(&format!("Page {} of {}", n + 1, pages), width as f32 / 2.0 - 30.0, height as f32 - 30.0, 10.0, MUTED, false);
    Ok(c.finish(width, height))
}

/// A number as a cell shows it, short.
fn number_text(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{n:.0}")
    } else {
        let text = format!("{n:.4}");
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

/// A sheet: its name and badges (formulas, recalculation), then its first
/// rows and columns as a grid.
fn sheet_svg(inspection: &AcceleratedInspection, bytes: &[u8], n: usize) -> Result<(String, u32, u32), String> {
    use pill_office::xlsx::{SheetKind, SheetState};
    const COLS: u32 = 8;
    const ROWS: u32 = 24;
    let book = inspection.workbook.as_ref().ok_or("the workbook could not be read")?;
    let sheet = book.sheets.get(n).ok_or("no such sheet")?;
    let (width, height) = (960u32, 600u32);
    let mut c = Canvas::new();
    c.rect((0.0, 0.0, width as f32, 64.0), SURFACE, None, 0.0);
    c.rect((0.0, 63.0, width as f32, 1.0), LINE, None, 0.0);
    c.text(&sheet.name, 20.0, 30.0, 17.0, INK, true);
    let mut x = 20.0;
    let recalc = inspection.recalc.as_ref().and_then(|r| r.sheets.iter().find(|s| s.index == n));
    let mut badges: Vec<(String, &str, &str)> = Vec::new();
    if sheet.kind != SheetKind::Worksheet {
        let kind = match sheet.kind {
            SheetKind::Chartsheet => "Chart sheet",
            SheetKind::Dialogsheet => "Dialog sheet",
            _ => "Macro sheet",
        };
        badges.push((kind.to_owned(), TINT, ACCENT));
    }
    if sheet.state != SheetState::Visible {
        badges.push(("Hidden".into(), WARN_TINT, WARN));
    }
    badges.push((format!("{} formulas", sheet.formula_count), TINT, ACCENT));
    if let Some(r) = recalc {
        if r.volatile_formulas > 0 {
            badges.push((format!("{} volatile", r.volatile_formulas), WARN_TINT, WARN));
        }
        if r.uncached_formulas > 0 {
            badges.push((format!("{} not calculated", r.uncached_formulas), WARN_TINT, WARN));
        }
        if r.external_ref_formulas > 0 {
            badges.push((format!("{} external", r.external_ref_formulas), WARN_TINT, WARN));
        }
    }
    if !sheet.error_cells.is_empty() {
        badges.push((format!("{} errors", sheet.error_cells.len()), WARN_TINT, WARN));
    }
    if inspection.recalc.as_ref().is_some_and(|r| r.needs_recalc) {
        badges.push(("Recalculates on open".into(), WARN_TINT, WARN));
    }
    for (label, fill, ink) in badges.iter().take(6) {
        x += c.badge(label, x, 38.0, fill, ink) + 6.0;
    }
    let top = 76.0f32;
    let (row_h, head_w) = (20.0f32, 44.0f32);
    let col_w = (width as f32 - head_w - 20.0) / COLS as f32;
    // Column letters and row numbers.
    c.rect((10.0, top, width as f32 - 20.0, row_h), "#F3F4F6", Some(LINE), 0.0);
    for k in 0..COLS {
        let letter = char::from(b'A' + k as u8).to_string();
        c.text(&letter, 10.0 + head_w + k as f32 * col_w + col_w / 2.0 - 4.0, top + 14.0, 10.5, MUTED, true);
    }
    for r in 0..ROWS {
        let y = top + row_h * (r + 1) as f32;
        c.rect((10.0, y, head_w, row_h), "#F3F4F6", Some(LINE), 0.0);
        c.text(&(r + 1).to_string(), 16.0, y + 14.0, 10.0, MUTED, false);
        for k in 0..COLS {
            c.rect((10.0 + head_w + k as f32 * col_w, y, col_w, row_h), SURFACE, Some(LINE), 0.0);
        }
    }
    if sheet.kind == SheetKind::Worksheet {
        let range = format!("A1:{}{ROWS}", char::from(b'A' + (COLS - 1) as u8));
        let read = pill_office::read_range_with_limits(bytes, &SheetSelector::Index(n), &range, (COLS * ROWS) as usize, &PackageLimits::large_file()).map_err(|err| err.to_string())?;
        for cell in read.cells.iter().filter(|cell| cell.row <= ROWS && cell.col <= COLS) {
            let text = match &cell.value {
                CellValue::Empty => continue,
                CellValue::Number(n) => number_text(*n),
                CellValue::Text(t) => t.clone(),
                CellValue::Bool(b) => String::from(if *b { "TRUE" } else { "FALSE" }),
                CellValue::Error(e) => e.clone(),
            };
            let (x, y) = (10.0 + head_w + (cell.col - 1) as f32 * col_w, top + row_h * cell.row as f32);
            let fill = match (&cell.value, cell.formula.is_some() || cell.shared_formula.is_some()) {
                (CellValue::Error(_), _) => WARN,
                (_, true) => ACCENT,
                _ => INK,
            };
            c.clip(x, y, col_w, row_h);
            c.text(&text, x + 5.0, y + 14.0, 10.5, fill, false);
            c.end();
        }
    }
    Ok(c.finish(width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_keys_are_one_canonical_name_each() {
        for (key, want) in [("office-thumb.png", PreviewKey::Cover), ("office-slide-0.png", PreviewKey::Slide(0)), ("office-page-12.png", PreviewKey::Page(12)), ("office-sheet-499.png", PreviewKey::Sheet(499))] {
            assert_eq!(PreviewKey::parse(key), Some(want), "{key}");
            assert_eq!(want.asset_key(), key);
            assert!(safe_name(key));
        }
        for bad in ["office-slide-500.png", "office-slide-01.png", "office-slide-.png", "office-slide-1", "office-slide-1.PNG", "office-slide--1.png", "office-chart-1.png", "office-thumb-0.png", "office-sheet-1.png.png", "office-page-1e2.png", "thumb.png", "office-slide-+1.png", "office-slide-1000.png", ""] {
            assert_eq!(PreviewKey::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn text_drawn_is_escaped_stripped_and_cut() {
        assert_eq!(svg_text("a < b & \"c\" > 'd'", 100), "a &lt; b &amp; &quot;c&quot; &gt; &apos;d&apos;");
        assert_eq!(svg_text("</text><script>x</script>", 100), "&lt;/text&gt;&lt;script&gt;x&lt;/script&gt;");
        assert_eq!(svg_text("one\u{0}\u{7}\u{1b}[31m two\t\nthree\u{FFFE}", 100), "one[31m two three");
        assert_eq!(svg_text("abcdefghij", 5), "abcd…");
        assert_eq!(svg_text("&&&&&&", 3), "&amp;&amp;…");
    }

    #[test]
    fn text_wraps_within_its_lines() {
        let lines = wrap("the quick brown fox jumps over the lazy dog again and again", 100.0, 10.0, 3);
        assert_eq!(lines.len(), 3);
        assert!(lines.iter().all(|l| l.chars().count() <= 17), "{lines:?}");
        assert!(lines[2].ends_with('…'), "{lines:?}");
        assert_eq!(wrap("short", 100.0, 10.0, 3), ["short"]);
        assert_eq!(wrap(&"x".repeat(40), 100.0, 10.0, 2).len(), 2, "a long word is broken");
        assert!(wrap("", 100.0, 10.0, 3).is_empty());
    }

    #[test]
    fn live_bytes_are_kept_only_where_allowed() {
        let sha = "a".repeat(64);
        assert_eq!(cache_revision(Some("rev_1"), false, &sha).as_deref(), Some("rev_1"));
        assert_eq!(cache_revision(None, true, &sha), Some(format!("live-{sha}")));
        assert_eq!(cache_revision(None, false, &sha), None);
        assert_eq!(cache_revision(Some("../x"), true, &sha), None);
        assert!(safe_name(&format!("live-{sha}")));
    }

    #[test]
    fn numbers_read_as_a_cell_shows_them() {
        assert_eq!(number_text(100.0), "100");
        assert_eq!(number_text(250.5), "250.5");
        assert_eq!(number_text(1.0 / 3.0), "0.3333");
        assert_eq!(number_text(-2.0), "-2");
    }

    #[test]
    fn an_adversarial_slide_draws_quickly_within_its_bounds() {
        use pill_office::pptx::{Bounds, ShapeKind, ShapeSummary};
        let mut inspection = pill_office::inspect_accelerated(&pill_office::blank_pptx(), &PackageLimits::large_file()).unwrap();
        let deck = inspection.deck.as_mut().unwrap();
        // A slide one EMU wide: every shape scaled by the picture's width.
        deck.slide_width = Some(1);
        deck.slide_height = Some(1);
        let text = format!("{}{}", "<word> & ".repeat(150_000), "x".repeat(1_000_000));
        let shape = ShapeSummary { shape_index: 0, shape_id: None, name: None, kind: ShapeKind::Shape, placeholder: Some("title".into()), bounds: Some(Bounds { x: -(i64::MAX / 2), y: i64::MIN / 4, cx: i64::MAX, cy: i64::MAX }), has_text_frame: true, text, ..Default::default() };
        let off = ShapeSummary { bounds: Some(Bounds { x: i64::MAX / 2, y: 0, cx: 10, cy: 10 }), text: "off the slide".into(), ..shape.clone() };
        // One EMU of a one-EMU slide: the whole slide, drawn.
        let whole = ShapeSummary { bounds: Some(Bounds { x: 0, y: 0, cx: 1, cy: 1 }), shape_index: 1, text: "the whole slide".into(), ..off.clone() };
        let mut shapes: Vec<ShapeSummary> = (0..12).map(|i| ShapeSummary { shape_index: i, ..shape.clone() }).collect();
        shapes.extend([off, whole]);
        deck.slides[0].shapes = shapes;
        let started = std::time::Instant::now();
        let (svg, width, height) = slide_svg(&inspection, 0).unwrap();
        assert!(svg.len() < SVG_BYTES_MOST / 4, "{} bytes", svg.len());
        assert!(svg.matches("<text").count() <= TEXTS_MOST);
        assert!(!svg.contains("off the slide"), "a shape off the slide is not drawn");
        assert!(!svg.contains("inf") && !svg.contains("NaN"));
        for rect in svg.split("<rect ").skip(1) {
            let attr = |name: &str| -> f32 { rect.split(&format!("{name}=\"")).nth(1).and_then(|v| v.split('"').next()).and_then(|v| v.parse().ok()).unwrap_or(0.0) };
            assert!(attr("x") >= 0.0 && attr("x") + attr("width") <= width as f32 + 0.5, "{rect}");
            assert!(attr("y") >= 0.0 && attr("y") + attr("height") <= height as f32 + 0.5, "{rect}");
        }
        let png = render_from(&inspection, &[], PreviewKey::Slide(0)).unwrap();
        assert!(png.starts_with(b"\x89PNG"));
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        // Megabytes of text wrap and escape at once, reading only what fits.
        let huge = "a ".repeat(3_000_000);
        let started = std::time::Instant::now();
        assert_eq!(wrap(&huge, 100.0, 10.0, 3).len(), 3);
        assert_eq!(svg_text(&huge, 10).chars().count(), 10);
        assert!(wrap("x", f32::INFINITY, 0.0, 2).len() == 1 && wrap("x", 10.0, 10.0, 0).is_empty());
        assert!(started.elapsed() < std::time::Duration::from_secs(1), "{:?}", started.elapsed());
    }
}
