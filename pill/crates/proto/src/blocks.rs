//! Review blocks: what an ask shows to be reviewed, beside its words, on the
//! ask, on one of its parts, or on one option of a choice (Asks v2, slice
//! 3). A picture, a gallery, a clip or a PDF from the asking thread's folder
//! or the hub; a small page; a diff; two to four things compared; a quote;
//! a chart or a table; facts; a link; a page of the record.
//!
//! Each kind is checked as the ask is raised, by plain functions over data,
//! so every face of the product refuses the same things with the same words.
//! The tool's schema names the kinds only (a few bytes in every tool list);
//! each kind's whole schema is in `reply_formats` (`ask_blocks`).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::attach::{ChartBlock, TableBlock};
use crate::ids::PageId;
use crate::wiki::{wiki_asset_of_uri, WIKI_ASSET_SCHEME};

/// The most blocks on an ask itself, on one part, on one option; on all of
/// an ask together; and the most bytes they take, written out.
pub const ASK_BLOCKS_MOST: usize = 12;
pub const PART_BLOCKS_MOST: usize = 8;
pub const OPTION_BLOCKS_MOST: usize = 4;
pub const TOTAL_BLOCKS_MOST: usize = 24;
pub const BLOCKS_BYTES_MOST: usize = 256 * 1024;
/// Pictures, clips, PDFs and recordings an ask shows in all: each `media`
/// one, each item of a gallery one, a comparison's counted through it.
pub const MEDIA_ITEMS_MOST: usize = 48;
/// The most pictures in a gallery, things compared, and facts listed.
pub const GALLERY_ITEMS_MOST: usize = 12;
pub const COMPARE_ITEMS_LEAST: usize = 2;
pub const COMPARE_ITEMS_MOST: usize = 4;
pub const META_ITEMS_MOST: usize = 24;
/// A page's height in an ask, in CSS pixels.
pub const HTML_HEIGHT_LEAST: u32 = 120;
pub const HTML_HEIGHT_MOST: u32 = 2400;

/// What a block of media is. Left out, it is told by its type or its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReviewMediaKind {
    Image,
    Video,
    Pdf,
    Audio,
}

/// A picture, a clip, a PDF or a recording. `src` is a file in the asking
/// thread's folder (`shots/hero.png`, or an absolute path), a kept file
/// (`pill-att://att_…`), a wiki picture (`pill-wiki-asset://was_…`), or the
/// `sha256:…` that `picture_upload` answered: never a wiki asset's or a
/// deliverable's hash, and never a web address.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewMedia {
    pub src: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_kind: Option<ReviewMediaKind>,
    /// Its type, `image/png`; told from its name when left out.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mime: String,
    /// What it shows, in words, for a person who cannot see it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub alt: String,
}

/// Pictures or clips shown together, 1 to 12, each opened full size.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewGallery {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
    pub items: Vec<ReviewMedia>,
}

/// A small page drawn in a sandbox: its `html`, or a `path` in the asking
/// thread's folder or a `pill-att://` page (one of the two). A person can note any element of it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewHtml {
    /// Its state is kept under it; left out, the ask's.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub html: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    /// In CSS pixels, 120 to 2400.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
}

/// A change to a file: `before` and `after` (either may be empty, a file
/// added or removed), or a unified `patch`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewDiff {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    /// The file's path, as notes on its lines name it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub before: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub after: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub patch: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
}

/// How things compared are laid out: side by side (the default), or one at
/// a time behind tabs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReviewCompareLayout {
    #[default]
    SideBySide,
    Tabs,
}

/// One of the things compared: what it is called, a line on it, and the
/// block that shows it (any kind but another comparison).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewCompareItem {
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    pub block: Box<ReviewBlock>,
}

/// Two to four things side by side: versions, options, before and after.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewCompare {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
    #[serde(default, skip_serializing_if = "is_side_by_side")]
    pub layout: ReviewCompareLayout,
    pub items: Vec<ReviewCompareItem>,
}

fn is_side_by_side(layout: &ReviewCompareLayout) -> bool {
    *layout == ReviewCompareLayout::SideBySide
}

/// Code or a command, shown as it is, highlighted by its `path`'s ending
/// (`run.sh`, `reader.py`): read, never run from here.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewCode {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
}

/// Words someone said or wrote, quoted: who, where, when, and a web address
/// to them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewQuote {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub author: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    /// When it was said, as written there.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
}

/// A chart, drawn natively: `spec` is a `chart` block of `reply_formats`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewChart {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
    pub spec: Value,
}

/// A table, sortable by column: `spec` is a `table` block of
/// `reply_formats`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewTable {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub caption: String,
    pub spec: Value,
}

/// One fact: what it is and its value, with a line on it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewMetaItem {
    pub label: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
}

/// Facts, one to a row, 1 to 24.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewMeta {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub items: Vec<ReviewMetaItem>,
}

/// A web address to open, with what it is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewLink {
    pub url: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
}

/// A page of the record, drawn with its versions and notes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ReviewPage {
    pub page: PageId,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
}

/// What an ask shows to be reviewed: on the ask, on a part, or on an option
/// of a choice. Its kind is `kind`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReviewBlock {
    Media(ReviewMedia),
    Gallery(ReviewGallery),
    HtmlView(ReviewHtml),
    Diff(ReviewDiff),
    Compare(ReviewCompare),
    Quote(ReviewQuote),
    Chart(ReviewChart),
    Table(ReviewTable),
    Meta(ReviewMeta),
    Link(ReviewLink),
    Page(ReviewPage),
    Code(ReviewCode),
}

/// Every kind, by its name, in order.
pub const REVIEW_BLOCK_KINDS: [&str; 12] = ["media", "gallery", "html_view", "diff", "compare", "quote", "chart", "table", "meta", "link", "page", "code"];

// The tool's schema names the kinds alone: every tool list carries it, and
// each kind's whole schema is in `reply_formats` (`ask_blocks`), read once
// when wanted.
impl JsonSchema for ReviewBlock {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        std::borrow::Cow::Borrowed("ReviewBlock")
    }
    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({
            "type": "object",
            "description": "Shown to review. Fields per kind: reply_formats, ask_blocks.",
            "required": ["kind"],
            "properties": { "kind": { "enum": REVIEW_BLOCK_KINDS } },
        })
    }
}

impl ReviewBlock {
    pub fn kind(&self) -> &'static str {
        match self {
            ReviewBlock::Media(_) => "media",
            ReviewBlock::Gallery(_) => "gallery",
            ReviewBlock::HtmlView(_) => "html_view",
            ReviewBlock::Diff(_) => "diff",
            ReviewBlock::Compare(_) => "compare",
            ReviewBlock::Quote(_) => "quote",
            ReviewBlock::Chart(_) => "chart",
            ReviewBlock::Table(_) => "table",
            ReviewBlock::Meta(_) => "meta",
            ReviewBlock::Link(_) => "link",
            ReviewBlock::Page(_) => "page",
            ReviewBlock::Code(_) => "code",
        }
    }

    /// What it lacks or holds wrongly, in words; none when it is right.
    pub fn check(&self) -> Result<(), String> {
        self.check_in(false)
    }

    fn check_in(&self, compared: bool) -> Result<(), String> {
        match self {
            ReviewBlock::Media(m) => m.check(),
            ReviewBlock::Gallery(g) => {
                if g.items.is_empty() || g.items.len() > GALLERY_ITEMS_MOST {
                    return Err(format!("a gallery holds 1 to {GALLERY_ITEMS_MOST} items"));
                }
                g.items.iter().try_for_each(ReviewMedia::check)
            }
            ReviewBlock::HtmlView(h) => {
                match (h.html.trim().is_empty(), h.path.trim().is_empty()) {
                    (true, true) => return Err("an html_view needs its `html` or a `path` in your folder".into()),
                    (false, false) => return Err("an html_view takes its `html` or a `path`, not both".into()),
                    (true, false) => page_src("an html_view's `path`", &h.path)?,
                    (false, true) => {}
                }
                if let Some(height) = h.height {
                    if !(HTML_HEIGHT_LEAST..=HTML_HEIGHT_MOST).contains(&height) {
                        return Err(format!("an html_view's `height` is {HTML_HEIGHT_LEAST} to {HTML_HEIGHT_MOST}"));
                    }
                }
                Ok(())
            }
            ReviewBlock::Diff(d) => {
                let sides = !d.before.is_empty() || !d.after.is_empty();
                match (d.patch.trim().is_empty(), sides) {
                    (true, false) => Err("a diff needs `before` and `after`, or a `patch`".into()),
                    (false, true) => Err("a diff takes `before` and `after`, or a `patch`, not both".into()),
                    (false, false) if patch_files(&d.patch) > 1 => Err("a diff block is one file's change; use one diff block per file".into()),
                    _ => Ok(()),
                }
            }
            ReviewBlock::Compare(c) => {
                if compared {
                    return Err("a comparison cannot hold another comparison".into());
                }
                if !(COMPARE_ITEMS_LEAST..=COMPARE_ITEMS_MOST).contains(&c.items.len()) {
                    return Err(format!("a comparison holds {COMPARE_ITEMS_LEAST} to {COMPARE_ITEMS_MOST} items"));
                }
                for item in &c.items {
                    if item.label.trim().is_empty() {
                        return Err("each thing compared needs a `label`".into());
                    }
                    item.block.check_in(true)?;
                }
                Ok(())
            }
            ReviewBlock::Code(c) => {
                if c.text.trim().is_empty() {
                    return Err("code needs its `text`".into());
                }
                Ok(())
            }
            ReviewBlock::Quote(q) => {
                if q.text.trim().is_empty() {
                    return Err("a quote needs its `text`".into());
                }
                if !q.url.trim().is_empty() {
                    web("a quote's `url`", &q.url)?;
                }
                Ok(())
            }
            ReviewBlock::Chart(c) => serde_json::from_value::<ChartBlock>(c.spec.clone())
                .map(|_| ())
                .map_err(|e| format!("a chart's `spec` is a chart block of reply_formats: {e}")),
            ReviewBlock::Table(t) => serde_json::from_value::<TableBlock>(t.spec.clone())
                .map(|_| ())
                .map_err(|e| format!("a table's `spec` is a table block of reply_formats: {e}")),
            ReviewBlock::Meta(m) => {
                if m.items.is_empty() || m.items.len() > META_ITEMS_MOST {
                    return Err(format!("a meta block holds 1 to {META_ITEMS_MOST} items"));
                }
                if m.items.iter().any(|i| i.label.trim().is_empty() || i.value.trim().is_empty()) {
                    return Err("each fact needs a `label` and a `value`".into());
                }
                Ok(())
            }
            ReviewBlock::Link(l) => web("a link's `url`", &l.url),
            ReviewBlock::Page(_) => Ok(()),
        }
    }

    /// How many pieces of media it shows: a gallery's items, a comparison's
    /// counted through it.
    pub fn media_count(&self) -> usize {
        match self {
            ReviewBlock::Media(_) => 1,
            ReviewBlock::Gallery(g) => g.items.len(),
            ReviewBlock::Compare(c) => c.items.iter().map(|i| i.block.media_count()).sum(),
            _ => 0,
        }
    }

    /// The pages it shows, a comparison's included.
    pub fn pages(&self) -> Vec<&PageId> {
        match self {
            ReviewBlock::Page(p) => vec![&p.page],
            ReviewBlock::Compare(c) => c.items.iter().flat_map(|i| i.block.pages()).collect(),
            _ => Vec::new(),
        }
    }
}

/// What a piece of media is, by its type alone (`image/png`): for one whose
/// name no longer says it (kept by the hub, `pill-att://`).
pub fn media_kind_of_type(mime: &str) -> Option<ReviewMediaKind> {
    let mime = mime.trim().to_ascii_lowercase();
    match mime.split('/').next().unwrap_or("") {
        "image" => Some(ReviewMediaKind::Image),
        "video" => Some(ReviewMediaKind::Video),
        "audio" => Some(ReviewMediaKind::Audio),
        _ if mime == "application/pdf" => Some(ReviewMediaKind::Pdf),
        _ => None,
    }
}

impl ReviewMedia {
    pub fn check(&self) -> Result<(), String> {
        local_src("a media `src`", &self.src)
    }

    /// What it is: as said, else by its type, else by its name's ending.
    pub fn kind_of(&self) -> Option<ReviewMediaKind> {
        if self.media_kind.is_some() {
            return self.media_kind;
        }
        let mime = self.mime.to_ascii_lowercase();
        let by_mime = match mime.split('/').next().unwrap_or("") {
            "image" => Some(ReviewMediaKind::Image),
            "video" => Some(ReviewMediaKind::Video),
            "audio" => Some(ReviewMediaKind::Audio),
            _ if mime == "application/pdf" => Some(ReviewMediaKind::Pdf),
            _ => None,
        };
        if by_mime.is_some() {
            return by_mime;
        }
        // A wiki keeps pictures alone.
        if self.src.starts_with("sha256:") || wiki_asset_of_uri(&self.src).is_some() {
            return Some(ReviewMediaKind::Image);
        }
        let ending = self.src.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        match ending.as_str() {
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" => Some(ReviewMediaKind::Image),
            "mp4" | "webm" | "mov" | "m4v" => Some(ReviewMediaKind::Video),
            "mp3" | "wav" | "m4a" | "ogg" | "oga" | "flac" | "aac" => Some(ReviewMediaKind::Audio),
            "pdf" => Some(ReviewMediaKind::Pdf),
            _ => None,
        }
    }
}

/// The counts in a hunk's header, `@@ -old[,n] +new[,n] @@`: how many lines
/// of each side it holds (1 when it says none).
fn hunk_counts(line: &str) -> Option<(usize, usize)> {
    let rest = line.strip_prefix("@@ -")?;
    let mut parts = rest.split(' ');
    let old = parts.next()?;
    let new = parts.next()?.strip_prefix('+')?;
    let count = |range: &str| -> Option<usize> {
        let mut it = range.split(',');
        it.next()?.parse::<usize>().ok()?;
        Some(match it.next() {
            Some(n) => n.parse().ok()?,
            None => 1,
        })
    };
    Some((count(old)?, count(new)?))
}

/// How many files a unified patch changes: each `diff --git` header, or a
/// `+++` file header with none before it, outside a hunk. Inside a hunk
/// (as long as its header's counts last) every line is the file's, however
/// it starts, as `md/patch.ts` reads it. None when it starts at its hunks.
fn patch_files(patch: &str) -> usize {
    let (mut files, mut git, mut old, mut new) = (0, false, 0usize, 0usize);
    for line in patch.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some((o, n)) = hunk_counts(line) {
            (old, new) = (o, n);
            continue;
        }
        if old > 0 || new > 0 {
            let counted = match line.as_bytes().first() {
                Some(b'-') if old > 0 => {
                    old -= 1;
                    true
                }
                Some(b'+') if new > 0 => {
                    new -= 1;
                    true
                }
                Some(b' ') | None if old > 0 && new > 0 => {
                    (old, new) = (old - 1, new - 1);
                    true
                }
                Some(b'\\') => true,
                // A line the header did not count: the hunk is over, and
                // this line is read as any outside one.
                _ => {
                    (old, new) = (0, 0);
                    false
                }
            };
            if counted {
                continue;
            }
        }
        if line.starts_with("diff --git ") {
            files += 1;
            git = true;
        } else if line.starts_with("+++ ") {
            if !git {
                files += 1;
            }
            git = false;
        }
    }
    files
}

/// A web address: `https://` or `http://`, nothing else.
pub fn web(what: &str, url: &str) -> Result<(), String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    if (lower.starts_with("https://") || lower.starts_with("http://")) && u.len() > 8 && !u.contains(char::is_whitespace) {
        Ok(())
    } else {
        Err(format!("{what} is a web address, `https://` or `http://`"))
    }
}

/// Whether what names a file starts or ends with a byte order mark. The
/// app's `trim` drops one and Rust's does not, so what it names would be a
/// path here and a kept file there: refused rather than read two ways.
pub(crate) fn byte_order_mark_around(at: &str) -> bool {
    let at = at.trim();
    at.starts_with('\u{feff}') || at.ends_with('\u{feff}')
}

/// Where a small page comes from: a file in the asking thread's folder or an
/// attachment (`pill-att://`). Never a picture the hub keeps (`sha256:`) or
/// a wiki's (`pill-wiki-asset://`): those are no pages.
fn page_src(what: &str, path: &str) -> Result<(), String> {
    let s = path.trim();
    let picture = ["sha256:", "pill-wiki-asset:"].iter().any(|scheme| s.get(..scheme.len()).is_some_and(|head| head.eq_ignore_ascii_case(scheme)));
    if picture || wiki_asset_of_uri(s).is_some() {
        return Err(format!("{what} is a page, a file in your folder or a `pill-att://` attachment: show a picture (`sha256:`, `pill-wiki-asset://`) in a `media` block"));
    }
    local_src(what, path)
}

/// Where media or a page comes from: a file in the asking thread's folder,
/// a picture the hub keeps (`sha256:` and 64 hex), an attachment
/// (`pill-att://`) or a wiki's picture (`pill-wiki-asset://`). Never a web
/// address or any other scheme. Whether the hub keeps what it names, and
/// for whom, is the hub's to check as the ask is raised.
fn local_src(what: &str, src: &str) -> Result<(), String> {
    let s = src.trim();
    if s.is_empty() {
        return Err(format!("{what} names a file in your folder, a `pill-att://` attachment, a `pill-wiki-asset://` picture or a `sha256:` picture"));
    }
    if s.contains('\0') {
        return Err(format!("{what} holds a null byte"));
    }
    if byte_order_mark_around(s) {
        return Err(format!("{what} starts or ends with an invisible character (U+FEFF): leave it out"));
    }
    if let Some(hash) = s.strip_prefix("sha256:") {
        return if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
            Ok(())
        } else if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            Err(format!("{what} `sha256:` is followed by the picture's 64 hex digits in lower case, as the hub gave them"))
        } else {
            Err(format!("{what} `sha256:` is followed by the picture's 64 hex digits"))
        };
    }
    if let Some(id) = s.strip_prefix("pill-att://") {
        return if !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            Ok(())
        } else {
            Err(format!("{what} `pill-att://` is followed by the attachment's id"))
        };
    }
    if wiki_asset_of_uri(s).is_some() {
        return Ok(());
    }
    if s.get(..WIKI_ASSET_SCHEME.len()).is_some_and(|head| head.eq_ignore_ascii_case(WIKI_ASSET_SCHEME)) {
        return Err(format!("{what} `{WIKI_ASSET_SCHEME}` is followed by the wiki asset's id, `was_…`"));
    }
    // Any other `scheme:` (a web address, `javascript:`, `data:`, `blob:`,
    // `file:`) is refused: a path never starts with one.
    if let Some((head, _)) = s.split_once(':') {
        if !head.is_empty() && head.len() > 1 && head.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')) {
            return Err(format!("{what} is a file in your folder, never a web address or a `{head}:` link"));
        }
    }
    Ok(())
}

/// Checks every block of an ask as it is raised: on the ask, on each part,
/// on each option of a choice. Their counts and their size together are
/// bounded.
pub fn check_ask_blocks(ask: &[ReviewBlock], parts: &[(&[ReviewBlock], Vec<&[ReviewBlock]>)]) -> Result<(), String> {
    check_blocks_within(ask, parts, TOTAL_BLOCKS_MOST, "put a large page in your folder and show it by its `path`, or as a `page`")
}

/// [`check_ask_blocks`] for an ask the record raises itself, whose blocks it
/// built from the changes asked: a bundle of settings says each of its
/// changes in full, so its count in all grows with its parts. What one part
/// shows, their media and their bytes are bounded as any ask's are; over
/// the bytes, its changes are split over several asks, since it takes no file.
pub fn check_record_ask_blocks(ask: &[ReviewBlock], parts: &[(&[ReviewBlock], Vec<&[ReviewBlock]>)]) -> Result<(), String> {
    check_blocks_within(ask, parts, TOTAL_BLOCKS_MOST.max(ASK_BLOCKS_MOST + parts.len() * PART_BLOCKS_MOST), "split its changes over several asks")
}

/// `too_large`: what to do about blocks that hold too many bytes.
fn check_blocks_within(ask: &[ReviewBlock], parts: &[(&[ReviewBlock], Vec<&[ReviewBlock]>)], most: usize, too_large: &str) -> Result<(), String> {
    if ask.len() > ASK_BLOCKS_MOST {
        return Err(format!("an ask shows at most {ASK_BLOCKS_MOST} blocks"));
    }
    let mut total = ask.len();
    let mut bytes = 0;
    let mut media = 0;
    let mut each = |blocks: &[ReviewBlock], whose: &str| -> Result<(), String> {
        for (n, block) in blocks.iter().enumerate() {
            block.check().map_err(|why| format!("{whose} block {} ({}): {why}", n + 1, block.kind()))?;
            bytes += serde_json::to_string(block).map(|s| s.len()).unwrap_or(0);
            media += block.media_count();
        }
        Ok(())
    };
    each(ask, "the ask's")?;
    for (index, (blocks, options)) in parts.iter().enumerate() {
        if blocks.len() > PART_BLOCKS_MOST {
            return Err(format!("part {} shows at most {PART_BLOCKS_MOST} blocks", index + 1));
        }
        total += blocks.len();
        each(blocks, &format!("part {}'s", index + 1))?;
        for (o, option) in options.iter().enumerate() {
            if option.len() > OPTION_BLOCKS_MOST {
                return Err(format!("an option of part {} shows at most {OPTION_BLOCKS_MOST} blocks", index + 1));
            }
            total += option.len();
            each(option, &format!("part {}'s option {}", index + 1, o + 1))?;
        }
    }
    if total > most {
        return Err(format!("an ask shows at most {most} blocks in all"));
    }
    if media > MEDIA_ITEMS_MOST {
        return Err(format!("an ask shows at most {MEDIA_ITEMS_MOST} pictures, clips, PDFs and recordings in all, a gallery's and a comparison's counted"));
    }
    if bytes > BLOCKS_BYTES_MOST {
        return Err(format!("an ask's blocks hold at most {} KiB: {too_large}", BLOCKS_BYTES_MOST / 1024));
    }
    Ok(())
}

fn schema_of<T: JsonSchema>() -> Value {
    serde_json::to_value(schemars::schema_for!(T)).unwrap_or(Value::Null)
}

/// Every kind of review block with its whole schema, for `reply_formats`.
pub fn ask_blocks_format() -> Value {
    json!({
        "how": "An ask, a part or a choice's option may carry `blocks`: each one object with its `kind` and the fields of its schema. A media `src` is a file in your folder, `pill-att://att_…`, `pill-wiki-asset://was_…` (from `wiki_asset_upload` or `wiki_asset_list`), or the `sha256:…` `picture_upload` answered (icons and pictures up to 1 MiB): never a wiki asset's or a deliverable's own hash, which is refused; bring a deliverable in the ask's `deliverables`. An html_view `path` is a file in your folder or `pill-att://att_…`. Web addresses only in `link` and `quote.url`. An html_view page loads nothing else, neither the web nor files beside it: put its pictures in it as `data:` addresses.",
        "kinds": [
            { "kind": "media", "for": "a picture, clip, PDF or recording", "schema": schema_of::<ReviewMedia>() },
            { "kind": "gallery", "for": "pictures or clips together", "schema": schema_of::<ReviewGallery>() },
            { "kind": "html_view", "for": "a small page, noted element by element", "schema": schema_of::<ReviewHtml>() },
            { "kind": "diff", "for": "a change to a file, noted line by line", "schema": schema_of::<ReviewDiff>() },
            { "kind": "compare", "for": "two to four things side by side; `items[].block` is any other kind", "schema": schema_of::<ReviewCompare>() },
            { "kind": "quote", "for": "words someone said or wrote", "schema": schema_of::<ReviewQuote>() },
            { "kind": "code", "for": "code or a command, read as it is; `path` names its language", "schema": schema_of::<ReviewCode>() },
            { "kind": "chart", "for": "a chart: `spec` is a chart block", "schema": schema_of::<ReviewChart>() },
            { "kind": "table", "for": "a table: `spec` is a table block", "schema": schema_of::<ReviewTable>() },
            { "kind": "meta", "for": "facts, one to a row", "schema": schema_of::<ReviewMeta>() },
            { "kind": "link", "for": "a web address to open", "schema": schema_of::<ReviewLink>() },
            { "kind": "page", "for": "a page of the record with its notes", "schema": schema_of::<ReviewPage>() },
        ],
        "most": { "ask": ASK_BLOCKS_MOST, "part": PART_BLOCKS_MOST, "option": OPTION_BLOCKS_MOST, "total": TOTAL_BLOCKS_MOST, "media": MEDIA_ITEMS_MOST, "bytes": BLOCKS_BYTES_MOST },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(v: Value) -> ReviewBlock {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn every_kind_reads_writes_back_and_passes_its_check() {
        let page = format!("pag_{}", "0".repeat(26));
        let all = vec![
            json!({ "kind": "media", "src": "shots/hero.png", "title": "Hero", "alt": "The hero" }),
            json!({ "kind": "gallery", "items": [{ "src": "a.png" }, { "src": format!("sha256:{}", "a".repeat(64)) }] }),
            json!({ "kind": "html_view", "html": "<h1>Hi</h1>", "height": 400 }),
            json!({ "kind": "html_view", "path": "out/view.html" }),
            json!({ "kind": "html_view", "path": format!("pill-att://att_{}", "0".repeat(26)) }),
            json!({ "kind": "media", "src": format!("pill-wiki-asset://was_{}", "0".repeat(26)) }),
            json!({ "kind": "diff", "path": "src/a.rs", "before": "a", "after": "b" }),
            json!({ "kind": "diff", "patch": "@@ -1 +1 @@\n-a\n+b" }),
            json!({ "kind": "compare", "items": [{ "label": "A", "block": { "kind": "media", "src": "a.png" } }, { "label": "B", "block": { "kind": "link", "url": "https://example.com" } }], "layout": "tabs" }),
            json!({ "kind": "quote", "text": "Ship it.", "author": "Ana", "url": "https://example.com/x" }),
            json!({ "kind": "chart", "spec": { "kind": "bar", "labels": ["a"], "series": [{ "name": "s", "values": [1.0] }] } }),
            json!({ "kind": "table", "spec": { "columns": [{ "key": "a", "label": "A" }], "rows": [{ "a": 1 }] } }),
            json!({ "kind": "meta", "items": [{ "label": "Size", "value": "2 MB" }] }),
            json!({ "kind": "link", "url": "https://example.com", "title": "Example" }),
            json!({ "kind": "page", "page": page }),
            json!({ "kind": "code", "title": "The probe", "path": "probe.sh", "text": "gh auth status" }),
        ];
        for v in all {
            let b = block(v.clone());
            assert!(b.check().is_ok(), "{v}: {:?}", b.check());
            let back = serde_json::to_value(&b).unwrap();
            assert_eq!(block(back), b, "{v}");
        }
    }

    #[test]
    fn what_is_wrong_is_refused_with_why() {
        for (v, why) in [
            (json!({ "kind": "media", "src": "" }), "names a file"),
            (json!({ "kind": "media", "src": "https://example.com/a.png" }), "never a web address"),
            (json!({ "kind": "media", "src": "javascript:alert(1)" }), "never a web address"),
            (json!({ "kind": "media", "src": "data:image/png;base64,AAAA" }), "never a web address"),
            (json!({ "kind": "media", "src": "blob:https://x/1" }), "never a web address"),
            (json!({ "kind": "media", "src": "a\u{0}b.png" }), "null byte"),
            (json!({ "kind": "media", "src": "sha256:abc" }), "64 hex"),
            (json!({ "kind": "media", "src": format!("sha256:{}", "A".repeat(64)) }), "in lower case"),
            (json!({ "kind": "gallery", "items": [] }), "1 to 12"),
            (json!({ "kind": "html_view" }), "needs its `html`"),
            (json!({ "kind": "html_view", "html": "<p>x</p>", "path": "a.html" }), "not both"),
            (json!({ "kind": "html_view", "path": "file:///etc/passwd" }), "never a web address"),
            (json!({ "kind": "html_view", "html": "<p>x</p>", "height": 40 }), "120 to 2400"),
            // A page is never a picture the hub or a wiki keeps.
            (json!({ "kind": "html_view", "path": format!("sha256:{}", "a".repeat(64)) }), "in a `media` block"),
            (json!({ "kind": "html_view", "path": format!(" pill-wiki-asset://was_{} ", "0".repeat(26)) }), "in a `media` block"),
            (json!({ "kind": "html_view", "path": format!("was_{}", "0".repeat(26)) }), "in a `media` block"),
            (json!({ "kind": "media", "src": "pill-wiki-asset://was_nope" }), "the wiki asset's id"),
            (json!({ "kind": "media", "src": "pill-wiki-asset://" }), "the wiki asset's id"),
            (json!({ "kind": "compare", "items": [
                { "label": "A", "block": { "kind": "html_view", "path": format!("sha256:{}", "a".repeat(64)) } },
                { "label": "B", "block": { "kind": "link", "url": "https://a.b" } }
            ] }), "in a `media` block"),
            (json!({ "kind": "diff" }), "needs `before`"),
            (json!({ "kind": "diff", "patch": "x", "after": "y" }), "not both"),
            (json!({ "kind": "compare", "items": [{ "label": "A", "block": { "kind": "link", "url": "https://a.b" } }] }), "2 to 4"),
            (json!({ "kind": "compare", "items": [{ "label": "", "block": { "kind": "link", "url": "https://a.b" } }, { "label": "B", "block": { "kind": "link", "url": "https://a.b" } }] }), "`label`"),
            (json!({ "kind": "compare", "items": [
                { "label": "A", "block": { "kind": "compare", "items": [] } },
                { "label": "B", "block": { "kind": "link", "url": "https://a.b" } }
            ] }), "another comparison"),
            (json!({ "kind": "quote", "text": " " }), "its `text`"),
            (json!({ "kind": "code", "text": "  " }), "code needs its `text`"),
            (json!({ "kind": "quote", "text": "x", "url": "javascript:alert(1)" }), "web address"),
            (json!({ "kind": "chart", "spec": { "kind": "pie" } }), "chart block"),
            (json!({ "kind": "table", "spec": null }), "table block"),
            (json!({ "kind": "meta", "items": [{ "label": "A", "value": "" }] }), "`value`"),
            (json!({ "kind": "link", "url": "ftp://x" }), "web address"),
            (json!({ "kind": "link", "url": "javascript:alert(1)" }), "web address"),
        ] {
            let err = block(v.clone()).check().unwrap_err();
            assert!(err.contains(why), "{v}: {err}");
        }
    }

    #[test]
    fn an_asks_blocks_are_bounded_in_count_and_size() {
        let link = || block(json!({ "kind": "link", "url": "https://example.com" }));
        let many: Vec<ReviewBlock> = (0..13).map(|_| link()).collect();
        assert!(check_ask_blocks(&many, &[]).unwrap_err().contains("at most 12"));
        let part: Vec<ReviewBlock> = (0..9).map(|_| link()).collect();
        assert!(check_ask_blocks(&[], &[(&part, vec![])]).unwrap_err().contains("part 1 shows at most 8"));
        let option: Vec<ReviewBlock> = (0..5).map(|_| link()).collect();
        assert!(check_ask_blocks(&[], &[(&[], vec![&option])]).unwrap_err().contains("at most 4"));
        let eight: Vec<ReviewBlock> = (0..8).map(|_| link()).collect();
        let twelve: Vec<ReviewBlock> = (0..12).map(|_| link()).collect();
        assert!(check_ask_blocks(&twelve, &[(&eight, vec![]), (&eight, vec![])]).unwrap_err().contains("24 blocks in all"));
        // One the record raises holds as many as its parts may, each part
        // bounded as ever.
        let bundle: Vec<(&[ReviewBlock], Vec<&[ReviewBlock]>)> = (0..32).map(|_| (eight.as_slice(), vec![])).collect();
        assert!(check_ask_blocks(&[], &bundle).unwrap_err().contains("24 blocks in all"));
        assert!(check_record_ask_blocks(&[], &bundle).is_ok());
        assert!(check_record_ask_blocks(&[], &[(&part, vec![])]).unwrap_err().contains("part 1 shows at most 8"));
        let big = block(json!({ "kind": "html_view", "html": "x".repeat(200 * 1024) }));
        let bigger = block(json!({ "kind": "html_view", "html": "y".repeat(100 * 1024) }));
        let large = [big, bigger];
        let said = check_ask_blocks(&large, &[]).unwrap_err();
        assert!(said.contains("256 KiB") && said.contains("`path`"), "{said}");
        // One the record built takes no file: its changes are split instead.
        let said = check_record_ask_blocks(&large, &[]).unwrap_err();
        assert!(said.contains("256 KiB") && said.contains("split its changes over several asks") && !said.contains("`path`"), "{said}");
        let wrong = block(json!({ "kind": "link", "url": "nope" }));
        assert!(check_ask_blocks(&[link(), wrong], &[]).unwrap_err().contains("the ask's block 2 (link)"));
    }

    #[test]
    fn media_is_counted_through_galleries_and_comparisons_up_to_48() {
        let gallery = |n: usize| json!({ "kind": "gallery", "items": (0..n).map(|i| json!({ "src": format!("shots/{i}.png") })).collect::<Vec<_>>() });
        let compare = |sizes: &[usize]| block(json!({ "kind": "compare", "items": sizes.iter().enumerate().map(|(i, n)| json!({ "label": format!("Take {i}"), "block": gallery(*n) })).collect::<Vec<_>>() }));
        let full = compare(&[12, 12, 12, 12]);
        assert_eq!(full.media_count(), 48);
        let alone = check_ask_blocks(std::slice::from_ref(&full), &[]);
        assert!(alone.is_ok(), "{alone:?}");
        let one = block(json!({ "kind": "media", "src": "shots/one.png" }));
        let over = check_ask_blocks(std::slice::from_ref(&full), &[(std::slice::from_ref(&one), vec![])]).unwrap_err();
        assert!(over.contains("at most 48"), "{over}");
        assert!(check_ask_blocks(&[], &[(&[], vec![std::slice::from_ref(&full), std::slice::from_ref(&one)])]).unwrap_err().contains("at most 48"));
        assert_eq!(block(json!({ "kind": "link", "url": "https://a.b" })).media_count(), 0);
    }

    #[test]
    fn a_diff_patch_is_one_files_change() {
        let diff = |patch: &str| block(json!({ "kind": "diff", "path": "src/a.rs", "patch": patch })).check();
        let one = "@@ -1,2 +1,2 @@\n-a\n+b\n c\n";
        let git_two = format!("diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n{one}diff --git a/y b/y\n--- a/y\n+++ b/y\n{one}");
        let plain_two = format!("--- a/x\n+++ b/x\n{one}--- a/y\n+++ b/y\n{one}");
        for two in [&git_two, &plain_two] {
            assert_eq!(diff(two).unwrap_err(), "a diff block is one file's change; use one diff block per file", "{two}");
        }
        // Lines inside a hunk are the file's, however they start.
        let inside = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -10,3 +10,4 @@\n--- a/old\n+++ b/new\n+diff --git a/z b/z\n diff --git a/y b/y\n+++ b/last\n";
        assert!(diff(inside).is_ok(), "{:?}", diff(inside));
        assert!(diff(one).is_ok());
        assert!(diff(&format!("--- a/x\n+++ b/x\n{one}")).is_ok());
        assert_eq!(patch_files(&git_two), 2);
        assert_eq!(patch_files(inside), 1);
        assert_eq!(patch_files(one), 0);
    }

    #[test]
    fn media_says_what_it_is() {
        let m = |src: &str, mime: &str| ReviewMedia { src: src.into(), mime: mime.into(), ..Default::default() };
        assert_eq!(m("a.PNG", "").kind_of(), Some(ReviewMediaKind::Image));
        assert_eq!(m("clip.mp4", "").kind_of(), Some(ReviewMediaKind::Video));
        assert_eq!(m("talk.m4a", "").kind_of(), Some(ReviewMediaKind::Audio));
        assert_eq!(m("spec.pdf", "").kind_of(), Some(ReviewMediaKind::Pdf));
        assert_eq!(m("thing", "video/webm").kind_of(), Some(ReviewMediaKind::Video));
        assert_eq!(m(&format!("sha256:{}", "a".repeat(64)), "").kind_of(), Some(ReviewMediaKind::Image));
        assert_eq!(m(&format!("pill-wiki-asset://was_{}", "0".repeat(26)), "").kind_of(), Some(ReviewMediaKind::Image));
        assert_eq!(m("notes.txt", "").kind_of(), None);
    }

    #[test]
    fn a_compare_shows_its_pages_and_the_tool_schema_names_only_the_kinds() {
        let page = format!("pag_{}", "1".repeat(26));
        let b = block(json!({ "kind": "compare", "items": [
            { "label": "A", "block": { "kind": "page", "page": page } },
            { "label": "B", "block": { "kind": "media", "src": "b.png" } }
        ] }));
        assert_eq!(b.pages().iter().map(|p| p.as_str()).collect::<Vec<_>>(), vec![page.as_str()]);
        let schema = serde_json::to_value(schemars::schema_for!(ReviewBlock)).unwrap();
        assert_eq!(schema["properties"]["kind"]["enum"].as_array().unwrap().len(), 12);
        assert!(serde_json::to_string(&schema).unwrap().len() < 400, "{schema}");
        assert_eq!(ask_blocks_format()["kinds"].as_array().unwrap().len(), 12);
    }
}
