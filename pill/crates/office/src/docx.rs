//! Document inspector: heading outline, indexed blocks (with `w14:paraId`
//! when present), tables, comments and tracked changes.

mod redline;

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::package::{OfficeKind, OfficePackage};
use crate::patch::{Alignment, RunFormat};
use crate::xml::{Document, Element};
use crate::OfficeError;

pub(crate) use redline::{
    comment_key, is_history, is_on, redline_of, related, revision_kind, story_parts, MAX_OPEN_MOVES,
};
pub use redline::{
    CommentAnchor, RevisionKind, RevisionLocation, TrackedChangesSummary, TrackedRevision,
    MAX_QUOTED_CHARS, MAX_TRACKED_REVISIONS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockKind {
    Paragraph,
    Table,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Block {
    pub block_index: usize,
    pub kind: BlockKind,
    pub para_id: Option<String>,
    pub style_id: Option<String>,
    /// Paragraph text; for a table, its cells' text (cells joined by tabs,
    /// rows by newlines).
    pub text: String,
    /// A paragraph's own formatting, when it has any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<ParagraphFormat>,
}

/// A paragraph's direct formatting (what its style gives is left out).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ParagraphFormat {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alignment: Option<Alignment>,
    /// Line spacing as a multiple of single, when set as one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_spacing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub indent_left_pt: Option<f64>,
    /// An empty paragraph drawn as a rule (a bottom border).
    #[serde(default, skip_serializing_if = "crate::xlsx::is_false")]
    pub horizontal_rule: bool,
    /// The runs with formatting of their own, by character span of the
    /// paragraph's text (as `docx_set_run_format` counts them).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub runs: Vec<RunSpan>,
    /// The links, by character span of the paragraph's text (as
    /// `docx_set_hyperlink` and `docx_remove_hyperlink` count them).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<LinkSpan>,
}

/// A link over `start..end` of its paragraph's text: to an address
/// (`url`, as the document holds it: check its scheme before following
/// it), to a bookmark (`anchor`), or both.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkSpan {
    pub start: usize,
    pub end: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
}

/// One run's direct formatting over `start..end` of its paragraph's text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunSpan {
    pub start: usize,
    pub end: usize,
    pub format: RunFormat,
}

/// Most run spans listed for one paragraph.
pub const MAX_RUN_SPANS: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub block_index: usize,
    pub para_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableSummary {
    pub block_index: usize,
    pub rows: usize,
    pub cols: usize,
    /// The first rows and columns, each cell's text cut to a preview.
    pub preview: Vec<Vec<String>>,
    /// Every row and column, each cell's whole text (paragraphs joined by
    /// `\n`, as `docx_set_table_cell_text` reads it for `expect_text`): for
    /// editors, given only by an [`InspectOptions::full_tables`] inspection,
    /// within [`EDITOR_MAX_TABLE_ROWS`] × [`EDITOR_MAX_TABLE_COLS`] ×
    /// [`EDITOR_MAX_CELL_CHARS`].
    ///
    /// The editor's contract:
    /// - A cell not in [`cut_cells`](Self::cut_cells) is whole: edit it by
    ///   its exact text as `expect_text`.
    /// - A cell in `cut_cells` shows only a prefix: it is **read-only**.
    ///   Never write it back by `expected_hash` (that would replace the
    ///   whole cell, dropping the tail the editor never showed); its cut
    ///   text as `expect_text` is refused.
    /// - Rows are indexed by `w:tc`, as the op's `col` counts: a row with
    ///   merged cells (`w:gridSpan`) is shorter. A cell holding a nested
    ///   table or content control, a vertical-merge continuation, or a
    ///   table whose rows sit in content controls shows its direct text,
    ///   and the op may refuse to edit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cells: Option<Vec<Vec<String>>>,
    /// `cells` was cut to those bounds: rows, columns or a cell's text are
    /// missing.
    #[serde(default, skip_serializing_if = "crate::xlsx::is_false")]
    pub cells_truncated: bool,
    /// Each `[row, col]` of `cells` whose text was cut at
    /// [`EDITOR_MAX_CELL_CHARS`]: read-only in the editor (see `cells`).
    /// Empty (and left out) when no cell's text was cut, and always in a
    /// compact inspection.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cut_cells: Vec<[usize; 2]>,
}

/// What an inspection reads beyond the compact summary.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InspectOptions {
    /// Give each table's [`TableSummary::cells`] (an editor drawing every
    /// row), not only its preview.
    pub full_tables: bool,
}

/// Most rows of a table in [`TableSummary::cells`].
pub const EDITOR_MAX_TABLE_ROWS: usize = 500;
/// Most columns of a row in [`TableSummary::cells`].
pub const EDITOR_MAX_TABLE_COLS: usize = 50;
/// Most characters of a cell's text in [`TableSummary::cells`].
pub const EDITOR_MAX_CELL_CHARS: usize = 8192;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Comment {
    pub id: String,
    pub author: Option<String>,
    pub initials: Option<String>,
    pub date: Option<String>,
    pub text: String,
    /// The `w14:paraId` of its last paragraph, which replies name it by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub para_id: Option<String>,
    /// The comment it replies to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub resolved: bool,
    /// What it is on, when that is in the document's body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<CommentAnchor>,
}

/// An alternative-format chunk (`w:altChunk`) in the document body: content
/// in another format (HTML, XHTML, RTF, text, another document) that Word
/// converts on open. Its content is opaque here: it is not among `blocks`,
/// and the diff reports only that its part changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AltChunk {
    /// The chunk's relationship id (`r:id`).
    pub rel_id: String,
    /// The part it points at, when the relationship resolves inside the
    /// package.
    pub part: Option<String>,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentSummary {
    pub outline: Vec<Heading>,
    pub blocks: Vec<Block>,
    pub tables: Vec<TableSummary>,
    pub comments: Vec<Comment>,
    pub tracked_changes: TrackedChangesSummary,
    pub paragraph_count: usize,
    pub word_count: usize,
    /// Alternative-format chunks in the main document, in document order.
    #[serde(default)]
    pub alt_chunks: Vec<AltChunk>,
}

const PREVIEW_ROWS: usize = 5;
const PREVIEW_COLS: usize = 6;
const PREVIEW_CHARS: usize = 80;

/// The (transitional) WordprocessingML namespace.
pub(crate) const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/// Text of a paragraph (or any run container): `w:t`, tabs and breaks;
/// deleted text, text boxes and fallback content left out.
pub(crate) fn paragraph_text(p: &Element) -> String {
    let mut s = String::new();
    collect(p, &mut s);
    s
}

fn collect(e: &Element, out: &mut String) {
    for c in e.elements() {
        collect_child(e, c, out);
    }
}

fn collect_child(e: &Element, c: &Element, out: &mut String) {
    match c.local_name() {
        "t" => out.push_str(&c.text()),
        "tab" if e.local_name() == "r" => out.push('\t'),
        "br" | "cr" => out.push('\n'),
        "noBreakHyphen" => out.push('\u{2011}'),
        "delText" | "delInstrText" | "instrText" | "txbxContent" | "Fallback" | "pPr" | "rPr"
        | "del" | "moveFrom" => {}
        _ => collect(c, out),
    }
}

/// The text one child `c` of `parent` adds to [`paragraph_text`].
pub(crate) fn child_text(parent: &Element, c: &Element) -> String {
    let mut s = String::new();
    collect_child(parent, c, &mut s);
    s
}

/// Whether a run's formatting carries a tracked formatting change
/// (`w:rPr/w:rPrChange`, in any `w:rPr` the run holds): merging runs would
/// move or drop the revision.
pub(crate) fn has_tracked_run_formatting(r: &Element) -> bool {
    r.children_named("rPr")
        .any(|p| p.child("rPrChange").is_some())
}

/// Whether a paragraph's mark (its `w:pPr/w:rPr`) is a tracked insertion,
/// deletion or move: an untracked text edit next to it would read as part
/// of the revision.
pub(crate) fn has_tracked_paragraph_mark(p: &Element) -> bool {
    p.path(&["pPr", "rPr"]).is_some_and(|r| {
        r.elements()
            .any(|e| matches!(e.local_name(), "ins" | "del" | "moveFrom" | "moveTo"))
    })
}

/// The body's blocks in order: paragraphs and tables, with block-level
/// content controls (`w:sdt`) flattened into their content.
pub(crate) fn body_blocks(body: &Element) -> Vec<&Element> {
    body_blocks_guarded(body)
        .into_iter()
        .map(|(b, _)| b)
        .collect()
}

/// The body's blocks, each with why it may not be rewritten in place, if
/// it sits in a content control that is locked, bound to custom XML data
/// (Word re-binds it on open) or showing placeholder text, or inside a
/// `w:customXml` element.
pub(crate) fn body_blocks_guarded(body: &Element) -> Vec<(&Element, Option<&'static str>)> {
    let mut out = Vec::new();
    push_blocks(body, None, &mut out);
    out
}

pub(crate) fn sdt_guard(sdt: &Element) -> Option<&'static str> {
    let pr = sdt.child("sdtPr")?;
    if pr.child("lock").is_some() {
        Some("a locked content control")
    } else if pr.child("dataBinding").is_some() {
        Some("a data-bound content control")
    } else if pr.child("showingPlcHdr").is_some() {
        Some("a content control showing placeholder text")
    } else {
        None
    }
}

fn push_blocks<'a>(
    e: &'a Element,
    guard: Option<&'static str>,
    out: &mut Vec<(&'a Element, Option<&'static str>)>,
) {
    for c in e.elements() {
        match c.local_name() {
            "p" | "tbl" => out.push((c, guard)),
            "sdt" => {
                if let Some(content) = c.child("sdtContent") {
                    push_blocks(content, guard.or_else(|| sdt_guard(c)), out);
                }
            }
            "customXml" => push_blocks(c, guard.or(Some("a custom XML element")), out),
            _ => {}
        }
    }
}

pub(crate) fn table_rows(tbl: &Element) -> Vec<Vec<String>> {
    tbl.children_named("tr")
        .map(|tr| {
            tr.children_named("tc")
                .map(|tc| {
                    tc.children_named("p")
                        .map(paragraph_text)
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .collect()
        })
        .collect()
}

pub(crate) struct LoadedDocument {
    pub main: String,
    pub doc: Document,
}

pub(crate) fn load_document(pkg: &OfficePackage) -> Result<LoadedDocument, OfficeError> {
    let main = pkg.require(OfficeKind::Docx)?;
    let doc = pkg.xml(&main)?;
    Ok(LoadedDocument { main, doc })
}

pub(crate) fn body(doc: &Document) -> Result<&Element, OfficeError> {
    doc.root
        .child("body")
        .ok_or_else(|| OfficeError::MissingPart("w:body".into()))
}

/// Heading levels by style id, from `styles.xml`.
fn heading_styles(pkg: &OfficePackage, main: &str) -> Result<HashMap<String, u8>, OfficeError> {
    let mut map = HashMap::new();
    let rels = pkg.rels_for(main)?;
    let Some(r) = rels
        .iter()
        .find(|r| r.rel_type.ends_with("/styles") && !r.external)
    else {
        return Ok(map);
    };
    let Some(styles) = pkg.xml_opt(&r.target)? else {
        return Ok(map);
    };
    for s in styles.root.children_named("style") {
        let Some(id) = s.attr_prefixed("styleId") else {
            continue;
        };
        let name = s
            .child("name")
            .and_then(|n| n.attr_prefixed("val"))
            .unwrap_or_default()
            .to_ascii_lowercase();
        let from_name = name
            .strip_prefix("heading ")
            .and_then(|n| n.trim().parse::<u8>().ok());
        let from_outline = s
            .path(&["pPr", "outlineLvl"])
            .and_then(|o| o.attr_prefixed("val"))
            .and_then(|v| v.parse::<u8>().ok())
            .filter(|l| *l < 9)
            .map(|l| l + 1);
        if let Some(level) = from_name.or(from_outline).filter(|l| (1..=9).contains(l)) {
            map.insert(id.to_string(), level);
        }
    }
    Ok(map)
}

fn style_heading_fallback(style: &str) -> Option<u8> {
    let lower = style.to_ascii_lowercase();
    lower
        .strip_prefix("heading")
        .and_then(|n| n.trim().parse::<u8>().ok())
        .filter(|l| (1..=9).contains(l))
}

pub(crate) fn para_id(p: &Element) -> Option<String> {
    p.attr_prefixed("paraId").map(str::to_string)
}

pub(crate) fn style_id(p: &Element) -> Option<String> {
    p.path(&["pPr", "pStyle"])
        .and_then(|s| s.attr_prefixed("val"))
        .map(str::to_string)
}

/// The body's blocks with their text (what the diff and the preservation
/// check compare); [`blocks_with_format`] adds each paragraph's formatting.
pub(crate) fn blocks_of(doc: &Document) -> Result<Vec<Block>, OfficeError> {
    blocks_read(doc, None)
}

/// External link addresses by relationship id.
pub(crate) type LinkTargets = HashMap<String, String>;

pub(crate) fn blocks_with_format(
    doc: &Document,
    links: &LinkTargets,
) -> Result<Vec<Block>, OfficeError> {
    blocks_read(doc, Some(links))
}

fn blocks_read(
    doc: &Document,
    with_format: Option<&LinkTargets>,
) -> Result<Vec<Block>, OfficeError> {
    Ok(body_blocks(body(doc)?)
        .into_iter()
        .enumerate()
        .map(|(i, b)| {
            if b.local_name() == "tbl" {
                Block {
                    block_index: i,
                    kind: BlockKind::Table,
                    para_id: None,
                    style_id: None,
                    format: None,
                    text: table_rows(b)
                        .iter()
                        .map(|r| r.join("\t"))
                        .collect::<Vec<_>>()
                        .join("\n"),
                }
            } else {
                Block {
                    block_index: i,
                    kind: BlockKind::Paragraph,
                    para_id: para_id(b),
                    style_id: style_id(b),
                    text: paragraph_text(b),
                    format: with_format.and_then(|links| paragraph_format(b, links)),
                }
            }
        })
        .collect())
}

/// A paragraph's direct formatting, `None` when it has none.
pub(crate) fn paragraph_format(p: &Element, targets: &LinkTargets) -> Option<ParagraphFormat> {
    let ppr = p.child("pPr");
    fn val(e: Option<&Element>) -> Option<&str> {
        e.and_then(|e| e.attr_prefixed("val"))
    }
    let num = |e: Option<&Element>, a: &str| {
        e.and_then(|e| e.attr_prefixed(a))
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
    };
    let pick = |name: &str| ppr.and_then(|x| x.child(name));
    let alignment = match val(pick("jc")) {
        Some("left" | "start") => Some(Alignment::Left),
        Some("center") => Some(Alignment::Center),
        Some("right" | "end") => Some(Alignment::Right),
        Some("both" | "distribute") => Some(Alignment::Justify),
        _ => None,
    };
    let spacing = pick("spacing");
    let auto = spacing
        .and_then(|e| e.attr_prefixed("lineRule"))
        .is_none_or(|r| r == "auto");
    let line_spacing = num(spacing, "line")
        .filter(|_| auto)
        .map(|v| (v / 240.0 * 100.0).round() / 100.0);
    let ind = pick("ind");
    let indent_left_pt = num(ind, "start")
        .or_else(|| num(ind, "left"))
        .map(|v| v / 20.0);
    let rule = ppr
        .and_then(|x| x.path(&["pBdr", "bottom"]))
        .is_some_and(|b| !matches!(b.attr_prefixed("val"), Some("none" | "nil")));
    let horizontal_rule = rule && paragraph_text(p).is_empty();
    let mut runs = Vec::new();
    let mut at = 0usize;
    let mut links = Vec::new();
    collect_spans(p, &mut at, &mut runs, &mut (targets, &mut links));
    let f = ParagraphFormat {
        alignment,
        line_spacing,
        indent_left_pt,
        horizontal_rule,
        runs,
        links,
    };
    (f != ParagraphFormat::default()).then_some(f)
}

/// Walk runs as [`paragraph_text`] reads them, noting each formatted one.
fn collect_spans(
    e: &Element,
    at: &mut usize,
    out: &mut Vec<RunSpan>,
    links: &mut (&LinkTargets, &mut Vec<LinkSpan>),
) {
    for c in e.elements() {
        if c.local_name() == "r" {
            let len = child_text(e, c).chars().count();
            if let Some(format) = c.child("rPr").and_then(run_format) {
                if out.len() < MAX_RUN_SPANS && len > 0 {
                    out.push(RunSpan {
                        start: *at,
                        end: *at + len,
                        format,
                    });
                }
            }
            *at += len;
            continue;
        }
        match c.local_name() {
            "t" | "tab" | "br" | "cr" | "noBreakHyphen" | "delText" | "delInstrText"
            | "instrText" | "txbxContent" | "Fallback" | "pPr" | "rPr" | "del" | "moveFrom" => {
                *at += child_text(e, c).chars().count();
            }
            "hyperlink" => {
                let start = *at;
                collect_spans(c, at, out, links);
                let url = c
                    .attr_prefixed("id")
                    .and_then(|id| links.0.get(id))
                    .cloned();
                let anchor = c
                    .attr_prefixed("anchor")
                    .filter(|a| !a.is_empty())
                    .map(str::to_string);
                if links.1.len() < MAX_RUN_SPANS
                    && *at > start
                    && (url.is_some() || anchor.is_some())
                {
                    links.1.push(LinkSpan {
                        start,
                        end: *at,
                        url,
                        anchor,
                    });
                }
            }
            _ => collect_spans(c, at, out, links),
        }
    }
}

/// A run's direct formatting, `None` when it has none worth listing.
fn run_format(rpr: &Element) -> Option<RunFormat> {
    let on = |name: &str| {
        rpr.child(name)
            .map(|e| !matches!(e.attr_prefixed("val"), Some("0" | "false" | "off")))
    };
    let val = |name: &str| rpr.child(name).and_then(|e| e.attr_prefixed("val"));
    let hex = |v: &str| {
        (v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit())).then(|| v.to_ascii_uppercase())
    };
    let f = RunFormat {
        bold: on("b"),
        italic: on("i"),
        underline: rpr
            .child("u")
            .map(|u| u.attr_prefixed("val").is_none_or(|v| v != "none")),
        strike: on("strike"),
        color: val("color").and_then(hex),
        size_pt: val("sz")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|h| h.is_finite())
            .map(|h| h / 2.0),
        font_family: rpr
            .child("rFonts")
            .and_then(|e| {
                e.attr_prefixed("ascii")
                    .or_else(|| e.attr_prefixed("hAnsi"))
            })
            .map(str::to_string),
        highlight_color: val("highlight")
            .filter(|v| *v != "none")
            .map(str::to_string)
            .or_else(|| {
                rpr.child("shd")
                    .filter(|s| s.attr_prefixed("val") == Some("clear"))
                    .and_then(|s| s.attr_prefixed("fill"))
                    .and_then(hex)
            }),
    };
    (!f.is_empty()).then_some(f)
}

/// The document's comments with their threads; [`redline_of`] finds where
/// they are.
pub(crate) fn comments_of(pkg: &OfficePackage, main: &str) -> Result<Vec<Comment>, OfficeError> {
    let rels = pkg.rels_for(main)?;
    let Some(part) = related(&rels, "comments") else {
        return Ok(Vec::new());
    };
    let Some(doc) = pkg.xml_opt(&part)? else {
        return Ok(Vec::new());
    };
    let mut comments: Vec<Comment> = doc
        .root
        .children_named("comment")
        .map(|c| Comment {
            id: c.attr_prefixed("id").unwrap_or_default().to_string(),
            author: c.attr_prefixed("author").map(str::to_string),
            initials: c.attr_prefixed("initials").map(str::to_string),
            date: c.attr_prefixed("date").map(str::to_string),
            text: c
                .descendants_named("p")
                .map(paragraph_text)
                .collect::<Vec<_>>()
                .join("\n"),
            para_id: comment_key(c).and_then(para_id),
            parent_id: None,
            resolved: false,
            anchor: None,
        })
        .collect();
    redline::thread_comments(pkg, &rels, &mut comments);
    Ok(comments)
}

/// The main document's altChunks, with the parts they point at.
pub(crate) fn alt_chunks_of(
    pkg: &OfficePackage,
    main: &str,
    doc: &Document,
) -> Result<Vec<AltChunk>, OfficeError> {
    let chunks: Vec<&Element> = doc.root.descendants_named("altChunk").collect();
    if chunks.is_empty() {
        return Ok(Vec::new());
    }
    let rels = pkg.rels_for(main)?;
    Ok(chunks
        .into_iter()
        .map(|c| {
            let rel_id = c.attr_prefixed("id").unwrap_or_default().to_string();
            let part = rels
                .iter()
                .find(|r| r.id == rel_id && !r.external)
                .and_then(|r| pkg.canonical_name(&r.target));
            let content_type = part.as_deref().and_then(|p| pkg.content_type_of(p));
            AltChunk {
                rel_id,
                part,
                content_type,
            }
        })
        .collect())
}

/// Inspect a document.
pub fn inspect_docx(bytes: &[u8]) -> Result<DocumentSummary, OfficeError> {
    inspect_document(&OfficePackage::from_bytes(bytes)?)
}

pub fn inspect_document(pkg: &OfficePackage) -> Result<DocumentSummary, OfficeError> {
    inspect_document_with_options(pkg, InspectOptions::default())
}

/// A table's cells within the editor's bounds.
struct EditorCells {
    cells: Vec<Vec<String>>,
    /// Rows, columns or text were cut.
    truncated: bool,
    /// The cells whose text was cut, `[row, col]`.
    cut: Vec<[usize; 2]>,
}

fn editor_cells(rows: &[Vec<String>]) -> EditorCells {
    let mut truncated = rows.len() > EDITOR_MAX_TABLE_ROWS;
    let mut cut = Vec::new();
    let cells = rows
        .iter()
        .take(EDITOR_MAX_TABLE_ROWS)
        .enumerate()
        .map(|(r, row)| {
            truncated |= row.len() > EDITOR_MAX_TABLE_COLS;
            row.iter()
                .take(EDITOR_MAX_TABLE_COLS)
                .enumerate()
                .map(
                    |(c, text)| match text.char_indices().nth(EDITOR_MAX_CELL_CHARS) {
                        Some((at, _)) => {
                            truncated = true;
                            cut.push([r, c]);
                            text[..at].to_string()
                        }
                        None => text.clone(),
                    },
                )
                .collect()
        })
        .collect();
    EditorCells {
        cells,
        truncated,
        cut,
    }
}

/// [`inspect_document`], reading what `options` asks beyond the summary.
pub fn inspect_document_with_options(
    pkg: &OfficePackage,
    options: InspectOptions,
) -> Result<DocumentSummary, OfficeError> {
    let LoadedDocument { main, doc } = load_document(pkg)?;
    let styles = heading_styles(pkg, &main)?;
    let raw_blocks = body_blocks(body(&doc)?);
    let targets: LinkTargets = pkg
        .rels_for(&main)?
        .into_iter()
        .filter(|r| r.external && r.rel_type.ends_with("/hyperlink"))
        .map(|r| (r.id, r.target))
        .collect();
    let blocks = blocks_with_format(&doc, &targets)?;
    let mut outline = Vec::new();
    let mut tables = Vec::new();
    for (i, el) in raw_blocks.iter().enumerate() {
        let b = &blocks[i];
        match b.kind {
            BlockKind::Paragraph => {
                let direct = el
                    .path(&["pPr", "outlineLvl"])
                    .and_then(|o| o.attr_prefixed("val"))
                    .and_then(|v| v.parse::<u8>().ok())
                    .filter(|l| *l < 9)
                    .map(|l| l + 1);
                let level = direct.or_else(|| {
                    b.style_id
                        .as_deref()
                        .and_then(|s| styles.get(s).copied().or_else(|| style_heading_fallback(s)))
                });
                if let Some(level) = level {
                    if !b.text.trim().is_empty() {
                        outline.push(Heading {
                            level,
                            text: b.text.clone(),
                            block_index: i,
                            para_id: b.para_id.clone(),
                        });
                    }
                }
            }
            BlockKind::Table => {
                let rows = table_rows(el);
                let (cells, cells_truncated, cut_cells) = if options.full_tables {
                    let e = editor_cells(&rows);
                    (Some(e.cells), e.truncated, e.cut)
                } else {
                    (None, false, Vec::new())
                };
                tables.push(TableSummary {
                    block_index: i,
                    rows: rows.len(),
                    cols: rows.iter().map(Vec::len).max().unwrap_or(0),
                    preview: rows
                        .iter()
                        .take(PREVIEW_ROWS)
                        .map(|r| {
                            r.iter()
                                .take(PREVIEW_COLS)
                                .map(|c| c.chars().take(PREVIEW_CHARS).collect())
                                .collect()
                        })
                        .collect(),
                    cells,
                    cells_truncated,
                    cut_cells,
                });
            }
        }
    }
    let paragraph_count = blocks
        .iter()
        .filter(|b| b.kind == BlockKind::Paragraph)
        .count();
    let word_count = blocks
        .iter()
        .map(|b| b.text.split_whitespace().count())
        .sum();
    let redline = redline_of(pkg, &main, &doc)?;
    let mut comments = comments_of(pkg, &main)?;
    for c in &mut comments {
        c.anchor = redline.anchors.get(&c.id).cloned();
    }
    Ok(DocumentSummary {
        outline,
        tables,
        comments,
        tracked_changes: redline.changes,
        paragraph_count,
        word_count,
        alt_chunks: alt_chunks_of(pkg, &main, &doc)?,
        blocks,
    })
}
