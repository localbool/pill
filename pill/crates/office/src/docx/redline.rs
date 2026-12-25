//! Tracked changes and comment anchors: one walk of a Word part, in document
//! order, that finds every revision (with its place and exact text) and where
//! each margin comment is anchored.

use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use super::{body, body_blocks, Comment};
use crate::package::{OfficePackage, Relationship};
use crate::xml::{Document, Element};
use crate::OfficeError;

/// Most revisions listed ([`TrackedChangesSummary::revisions`]); the counts
/// cover all of them.
pub const MAX_TRACKED_REVISIONS: usize = 2_000;
/// Most characters of a comment's [`CommentAnchor::quoted_text`].
pub const MAX_QUOTED_CHARS: usize = 8_192;
/// Most characters of revision text, and of quoted text, one inspection
/// gives in all: nested revisions and overlapping comments repeat text, and
/// a crafted file could repeat it without end.
const MAX_REDLINE_CHARS: usize = 4_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RevisionKind {
    /// Inserted content, or an inserted table row (no text, `row` given and
    /// `col` not).
    Insertion,
    /// Deleted content, or a deleted table row.
    Deletion,
    MoveFrom,
    MoveTo,
    RunFormatChange,
    ParagraphFormatChange,
    TableFormatChange,
    TableRowFormatChange,
    TableCellFormatChange,
    SectionFormatChange,
    TableGridChange,
    CellInsertion,
    CellDeletion,
    CellMerge,
    ParagraphMarkInsertion,
    ParagraphMarkDeletion,
    ParagraphMarkMoveTo,
    ParagraphMarkMoveFrom,
}

/// Where a revision is. A revision in a nested table or a text box has the
/// outer block (and cell), and its own paragraph's `para_id` alone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevisionLocation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub para_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub col: Option<usize>,
    /// The paragraph within its table cell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub para_index: Option<usize>,
    /// Characters of the paragraph's current text before the revision: where
    /// inserted text starts, or where deleted text was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub char_offset: Option<usize>,
    /// Left out for the document body; else the part it is in
    /// (`word/header1.xml`, `word/footnotes.xml`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackedRevision {
    /// Its `w:id`, as the document gives it (some writers repeat one).
    pub id: String,
    pub kind: RevisionKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    /// The inserted, deleted or moved text, less that of revisions nested in
    /// it that take it away again. Empty for formatting, marks, rows and
    /// cells.
    pub text: String,
    pub location: RevisionLocation,
    /// The move's name, which its two halves share.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_name: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrackedChangesSummary {
    pub insertions_count: usize,
    pub deletions_count: usize,
    pub moves_count: usize,
    pub formatting_changes_count: usize,
    pub authors: Vec<String>,
    /// Whether Word records new edits as tracked changes
    /// (`w:trackRevisions` in the document's settings).
    #[serde(default)]
    pub track_revisions_enabled: bool,
    /// Every revision in document order, then those of the headers, footers
    /// and notes; at most [`MAX_TRACKED_REVISIONS`].
    #[serde(default)]
    pub revisions: Vec<TrackedRevision>,
    /// `revisions` leaves some out. The counts and authors never do.
    #[serde(default)]
    pub revisions_truncated: bool,
}

/// What a comment is on: characters `start..end` of a paragraph's current
/// text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommentAnchor {
    pub block_index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub para_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub col: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub para_index: Option<usize>,
    pub start: usize,
    pub end: usize,
    /// Given when it ends in another paragraph than it starts in: the block
    /// that one is in. `end` then counts in that paragraph.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_block_index: Option<usize>,
    /// The current text it covers, paragraphs joined by `\n`, cut at
    /// [`MAX_QUOTED_CHARS`].
    pub quoted_text: String,
}

/// Most move ranges followed at once (Word opens one or two).
pub(crate) const MAX_OPEN_MOVES: usize = 64;

/// The kind of the revision `e` is, by its name and its ancestors' (nearest
/// first); `None` when it is none.
pub(crate) fn revision_kind(e: &Element, up: [&str; 2]) -> Option<RevisionKind> {
    use RevisionKind as K;
    let place = match up {
        ["rPr", "pPr"] => 1,
        ["rPr", _] => 2,
        ["numPr", _] => 3,
        _ => 0,
    };
    Some(match (e.local_name(), place) {
        ("ins" | "del" | "moveFrom" | "moveTo", 2) => K::RunFormatChange,
        ("ins" | "del", 3) => K::ParagraphFormatChange,
        ("ins", 1) => K::ParagraphMarkInsertion,
        ("del", 1) => K::ParagraphMarkDeletion,
        ("moveTo", 1) => K::ParagraphMarkMoveTo,
        ("moveFrom", 1) => K::ParagraphMarkMoveFrom,
        ("ins", _) => K::Insertion,
        ("del", _) => K::Deletion,
        ("moveTo", _) => K::MoveTo,
        ("moveFrom", _) => K::MoveFrom,
        ("rPrChange", _) => K::RunFormatChange,
        ("pPrChange", _) => K::ParagraphFormatChange,
        ("tblPrChange", _) => K::TableFormatChange,
        ("trPrChange" | "tblPrExChange", _) => K::TableRowFormatChange,
        ("tcPrChange", _) => K::TableCellFormatChange,
        ("sectPrChange", _) => K::SectionFormatChange,
        ("tblGridChange", _) => K::TableGridChange,
        ("cellIns", _) => K::CellInsertion,
        ("cellDel", _) => K::CellDeletion,
        ("cellMerge", _) => K::CellMerge,
        _ => return None,
    })
}

/// Whether `name` holds the formatting from before a tracked change: what is
/// in it is history, not a revision of its own.
pub(crate) fn is_history(name: &str) -> bool {
    name.ends_with("PrChange") || name == "tblGridChange" || name == "tblPrExChange"
}

/// The text of a deletion or a move's source: `w:delText` (or the `w:t` some
/// writers leave), less what a deletion nested in it already says.
fn deleted_text(e: &Element, out: &mut String) {
    for c in e.elements() {
        match c.local_name() {
            "t" | "delText" => out.push_str(&c.text()),
            "tab" if e.local_name() == "r" => out.push('\t'),
            "br" | "cr" => out.push('\n'),
            "noBreakHyphen" => out.push('\u{2011}'),
            "instrText" | "delInstrText" | "txbxContent" | "Fallback" | "pPr" | "rPr" | "del"
            | "moveFrom" => {}
            _ => deleted_text(c, out),
        }
    }
}

/// The first `most` characters of `text`.
fn cut(text: &str, most: usize) -> &str {
    text.char_indices()
        .nth(most)
        .map_or(text, |(at, _)| &text[..at])
}

/// How deep in a block's table the walk is, counting only direct children
/// (as the patches' `row`, `col` and `para_index` do).
#[derive(Clone, Copy, Default, PartialEq)]
enum Grid {
    #[default]
    Off,
    Table,
    Row,
    Cell,
}

/// Where the walk is.
#[derive(Clone, Copy, Default)]
struct At<'a> {
    block: Option<usize>,
    row: Option<usize>,
    col: Option<usize>,
    para_index: Option<usize>,
    para_id: Option<&'a str>,
    grid: Grid,
    /// In a paragraph.
    para: bool,
    /// That paragraph is what the place names: the block itself, a direct
    /// paragraph of its table's cell, or an outermost one of another part.
    direct: bool,
    /// The names of the parent and of its parent.
    up: [&'a str; 2],
    /// What is read is part of the paragraph's current text.
    counted: bool,
    /// Revisions are counted but not listed: old formatting, or the fallback
    /// copy of content already listed.
    hidden: bool,
}

/// A point in the text: the paragraph it is in (or last left), and the
/// characters of it before the point.
#[derive(Clone, Copy)]
struct Mark<'a> {
    at: At<'a>,
    para: usize,
    chars: usize,
    /// The same point in the walk's text.
    buf: usize,
    byte: usize,
}

#[derive(Default)]
struct Range<'a> {
    start: Option<Mark<'a>>,
    end: Option<Mark<'a>>,
    reference: Option<Mark<'a>>,
}

struct Walk<'a> {
    part: Option<&'a str>,
    /// The body's blocks: index by offset.
    blocks: HashMap<usize, usize>,
    sum: TrackedChangesSummary,
    authors: BTreeSet<String>,
    /// Characters of revision text given so far.
    spent: usize,
    /// The paragraph the walk is in, or last left: its place, its number and
    /// the characters of its text so far.
    last: At<'a>,
    para: usize,
    chars: usize,
    paras: usize,
    /// The current text, paragraphs joined by `\n`: the part's own, then
    /// each text box's.
    bufs: Vec<String>,
    buf: usize,
    ranges: HashMap<&'a str, Range<'a>>,
    /// Comment ranges opened between paragraphs: they start with the next.
    opening: Vec<&'a str>,
    /// Open move ranges: whether a source's, the id and the name.
    moves: Vec<(bool, &'a str, &'a str)>,
    /// Paragraph marks' revisions (indexes in the list) whose paragraph is
    /// still being read.
    marks: Vec<usize>,
}

impl<'a> Walk<'a> {
    fn new(blocks: HashMap<usize, usize>) -> Self {
        Walk {
            part: None,
            blocks,
            sum: TrackedChangesSummary::default(),
            authors: BTreeSet::new(),
            spent: 0,
            last: At::default(),
            para: 0,
            chars: 0,
            paras: 0,
            bufs: vec![String::new()],
            buf: 0,
            ranges: HashMap::new(),
            opening: Vec::new(),
            moves: Vec::new(),
            marks: Vec::new(),
        }
    }

    fn say(&mut self, text: &str) {
        self.chars += text.chars().count();
        self.bufs[self.buf].push_str(text);
    }

    fn mark(&self) -> Mark<'a> {
        Mark {
            at: self.last,
            para: self.para,
            chars: self.chars,
            buf: self.buf,
            byte: self.bufs[self.buf].len(),
        }
    }

    fn move_name(&self, from: bool) -> Option<String> {
        self.moves
            .iter()
            .rev()
            .find(|(f, _, name)| *f == from && !name.is_empty())
            .map(|(_, _, name)| name.to_string())
    }

    /// Count revision `e` of `parent`, and list it.
    fn revision(&mut self, parent: &Element, e: &'a Element, at: At<'a>, kind: RevisionKind) {
        use RevisionKind as K;
        let count = match e.local_name() {
            "ins" | "cellIns" => &mut self.sum.insertions_count,
            "del" | "cellDel" => &mut self.sum.deletions_count,
            "moveFrom" | "moveTo" => &mut self.sum.moves_count,
            _ => &mut self.sum.formatting_changes_count,
        };
        *count += 1;
        let author = e.attr_prefixed("author");
        if let Some(a) = author.filter(|a| !self.authors.contains(*a)) {
            self.authors.insert(a.to_string());
        }
        if at.hidden {
            return;
        }
        if self.sum.revisions.len() >= MAX_TRACKED_REVISIONS || self.spent >= MAX_REDLINE_CHARS {
            self.sum.revisions_truncated = true;
            return;
        }
        let text = match kind {
            K::Insertion | K::MoveTo => super::child_text(parent, e),
            K::Deletion | K::MoveFrom => {
                let mut s = String::new();
                deleted_text(e, &mut s);
                s
            }
            _ => String::new(),
        };
        self.spent += text.chars().count();
        let from = matches!(kind, K::MoveFrom | K::ParagraphMarkMoveFrom);
        let moved = from || matches!(kind, K::MoveTo | K::ParagraphMarkMoveTo);
        if at.up == ["rPr", "pPr"] && kind != K::RunFormatChange {
            self.marks.push(self.sum.revisions.len());
        }
        self.sum.revisions.push(TrackedRevision {
            id: e.attr_prefixed("id").unwrap_or_default().to_string(),
            kind,
            author: author.map(str::to_string),
            date: e.attr_prefixed("date").map(str::to_string),
            text,
            location: RevisionLocation {
                block_index: at.block,
                para_id: at.para_id.map(str::to_string),
                row: at.row,
                col: at.col,
                para_index: at.para_index,
                // The paragraph's own properties are at no place in its text.
                char_offset: (at.para && at.direct && !at.up.contains(&"pPr"))
                    .then_some(self.chars),
                part: self.part.map(str::to_string),
            },
            move_name: moved.then(|| self.move_name(from)).flatten(),
        });
    }

    fn paragraph(&mut self, p: &'a Element, mut at: At<'a>) {
        at.para = true;
        at.counted = true;
        at.para_id = p.attr_prefixed("paraId");
        self.last = at;
        self.paras += 1;
        self.para = self.paras;
        self.chars = 0;
        for id in std::mem::take(&mut self.opening) {
            let mark = self.mark();
            self.ranges.entry(id).or_default().start.get_or_insert(mark);
        }
        let first = self.marks.len();
        self.children(p, at);
        // A mark is written ahead of its paragraph's content but stands
        // after it, and in the move range that opens in between.
        for k in self.marks.split_off(first) {
            let r = &mut self.sum.revisions[k];
            r.location.char_offset = at.direct.then_some(self.chars);
            let range = match r.kind {
                RevisionKind::ParagraphMarkMoveFrom => "moveFromRangeStart",
                RevisionKind::ParagraphMarkMoveTo => "moveToRangeStart",
                _ => continue,
            };
            if r.move_name.is_none() {
                r.move_name = p
                    .child(range)
                    .and_then(|s| s.attr_prefixed("name"))
                    .map(str::to_string);
            }
        }
        self.bufs[self.buf].push('\n');
    }

    /// Note a comment's or a move's range marker.
    fn marker(&mut self, c: &'a Element, at: &At<'a>) {
        let name = c.local_name();
        let id = c.attr_prefixed("id").unwrap_or_default();
        match name {
            "commentRangeStart" if !at.para => self.opening.push(id),
            "commentRangeStart" | "commentRangeEnd" | "commentReference" => {
                let mut mark = self.mark();
                if !at.para {
                    // Ahead of the break the last paragraph left.
                    mark.byte = mark.byte.saturating_sub(1);
                }
                let r = self.ranges.entry(id).or_default();
                match name {
                    "commentRangeStart" => &mut r.start,
                    "commentRangeEnd" => &mut r.end,
                    _ => &mut r.reference,
                }
                .get_or_insert(mark);
            }
            "moveFromRangeStart" | "moveToRangeStart" => {
                if self.moves.len() == MAX_OPEN_MOVES {
                    self.moves.remove(0);
                }
                let named = c.attr_prefixed("name").unwrap_or_default();
                self.moves.push((name == "moveFromRangeStart", id, named));
            }
            "moveFromRangeEnd" | "moveToRangeEnd" => {
                let from = name == "moveFromRangeEnd";
                self.moves.retain(|(f, i, _)| (*f, *i) != (from, id));
            }
            _ => {}
        }
    }

    fn children(&mut self, e: &'a Element, mut at: At<'a>) {
        at.up = [e.local_name(), at.up[0]];
        let grid = std::mem::take(&mut at.grid);
        let (mut rows, mut cols, mut paras) = (0, 0, 0);
        for c in e.elements() {
            let name = c.local_name();
            let mut here = at;
            match (grid, name) {
                (Grid::Table, "tr") => {
                    (here.grid, here.row) = (Grid::Row, Some(rows));
                    rows += 1;
                }
                (Grid::Row, "tc") => {
                    (here.grid, here.col) = (Grid::Cell, Some(cols));
                    cols += 1;
                }
                (Grid::Cell, "p") => {
                    (here.direct, here.para_index) = (true, Some(paras));
                    paras += 1;
                }
                _ => match self.blocks.get(&c.start) {
                    Some(k) => {
                        here.block = Some(*k);
                        here.direct = name == "p";
                        here.grid = if name == "tbl" {
                            Grid::Table
                        } else {
                            Grid::Off
                        };
                    }
                    None if name == "p" => {
                        here.direct = self.part.is_some() && !at.para;
                        here.para_index = None;
                    }
                    None => {}
                },
            }
            self.marker(c, &at);
            if let Some(kind) = revision_kind(c, at.up) {
                self.revision(e, c, here, kind);
            }
            here.hidden |= is_history(name) || name == "Fallback";
            if name == "p" {
                self.paragraph(c, here);
                continue;
            }
            // What counts is what `paragraph_text` reads.
            if here.counted {
                match name {
                    "t" => self.say(&c.text()),
                    "tab" if e.local_name() == "r" => self.say("\t"),
                    "br" | "cr" => self.say("\n"),
                    "noBreakHyphen" => self.say("\u{2011}"),
                    _ => {}
                }
                here.counted = !matches!(
                    name,
                    "t" | "delText"
                        | "delInstrText"
                        | "instrText"
                        | "txbxContent"
                        | "Fallback"
                        | "pPr"
                        | "rPr"
                        | "del"
                        | "moveFrom"
                );
            }
            if name == "txbxContent" {
                // Its paragraphs are its own: read apart, then back here.
                let back = (self.last, self.para, self.chars, self.buf);
                self.bufs.push(String::new());
                self.buf = self.bufs.len() - 1;
                self.children(c, here);
                (self.last, self.para, self.chars, self.buf) = back;
            } else {
                self.children(c, here);
            }
        }
    }

    fn anchor(&self, r: &Range<'a>, spent: &mut usize) -> Option<CommentAnchor> {
        let point = r.reference.or(r.end).or(r.start)?;
        let end = r.end.unwrap_or(point);
        let start = r
            .start
            .filter(|s| (s.para, s.chars) <= (end.para, end.chars))
            .unwrap_or(end);
        let quoted = if start.buf == end.buf && *spent < MAX_REDLINE_CHARS {
            self.bufs[start.buf]
                .get(start.byte..end.byte)
                .map_or("", |t| cut(t, MAX_QUOTED_CHARS))
        } else {
            ""
        };
        *spent += quoted.chars().count();
        Some(CommentAnchor {
            block_index: start.at.block?,
            para_id: start.at.para_id.map(str::to_string),
            row: start.at.row,
            col: start.at.col,
            para_index: start.at.para_index,
            start: start.chars,
            end: end.chars,
            end_block_index: end.at.block.filter(|_| end.para != start.para),
            quoted_text: quoted.to_string(),
        })
    }
}

/// A document's tracked changes, and where each of its comments is.
pub(crate) struct Redline {
    pub changes: TrackedChangesSummary,
    /// By the comment's `w:id`.
    pub anchors: HashMap<String, CommentAnchor>,
}

/// The parts beside the document that hold its headers, footers and notes.
pub(crate) fn story_parts(pkg: &OfficePackage, rels: &[Relationship]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for r in rels.iter().filter(|r| !r.external) {
        let story = ["/header", "/footer", "/footnotes", "/endnotes"]
            .iter()
            .any(|t| r.rel_type.ends_with(t));
        if let Some(part) = story.then(|| pkg.canonical_name(&r.target)).flatten() {
            if !out.contains(&part) {
                out.push(part);
            }
        }
    }
    out
}

/// Whether an on/off element is there and on.
pub(crate) fn is_on(e: &Element) -> bool {
    !matches!(e.attr_prefixed("val"), Some("0" | "false" | "off"))
}

/// The target of `rels`' relationship whose type ends with `/kind`.
pub(crate) fn related(rels: &[Relationship], kind: &str) -> Option<String> {
    rels.iter()
        .find(|r| {
            !r.external
                && r.rel_type
                    .strip_suffix(kind)
                    .is_some_and(|b| b.ends_with('/'))
        })
        .map(|r| r.target.clone())
}

pub(crate) fn redline_of(
    pkg: &OfficePackage,
    main: &str,
    doc: &Document,
) -> Result<Redline, OfficeError> {
    let blocks = body_blocks(body(doc)?)
        .iter()
        .enumerate()
        .map(|(k, b)| (b.start, k))
        .collect();
    let mut w = Walk::new(blocks);
    w.children(&doc.root, At::default());
    let mut spent = 0;
    // In a set order: what the bound on quoted text cuts never varies.
    let mut ranges: Vec<_> = w.ranges.iter().collect();
    ranges.sort_by_key(|(id, _)| **id);
    let anchors = ranges
        .into_iter()
        .filter_map(|(id, r)| Some((id.to_string(), w.anchor(r, &mut spent)?)))
        .collect();
    let (mut sum, mut authors, mut listed) = (w.sum, w.authors, w.spent);
    let rels = pkg.rels_for(main)?;
    for part in story_parts(pkg, &rels) {
        // A part too large to read is said to be left out, and costs the
        // document nothing else.
        let Ok(Some(story)) = pkg.xml_opt(&part) else {
            sum.revisions_truncated = true;
            continue;
        };
        let mut w = Walk::new(HashMap::new());
        (w.part, w.sum, w.authors, w.spent) = (Some(part.as_str()), sum, authors, listed);
        w.children(&story.root, At::default());
        (sum, authors, listed) = (w.sum, w.authors, w.spent);
    }
    sum.authors = authors.into_iter().collect();
    sum.track_revisions_enabled = related(&rels, "settings")
        .and_then(|part| pkg.xml_opt(&part).ok().flatten())
        .is_some_and(|s| s.root.child("trackRevisions").is_some_and(is_on));
    Ok(Redline {
        changes: sum,
        anchors,
    })
}

/// The last paragraph of a comment, which its thread and state are kept by.
pub(crate) fn comment_key(comment: &Element) -> Option<&Element> {
    comment.children_named("p").last()
}

/// Fill in each comment's thread and state from `word/commentsExtended.xml`.
pub(crate) fn thread_comments(
    pkg: &OfficePackage,
    rels: &[Relationship],
    comments: &mut [Comment],
) {
    let Some(ex) = related(rels, "commentsExtended").and_then(|p| pkg.xml_opt(&p).ok().flatten())
    else {
        return;
    };
    let key = |id: &str| id.to_ascii_uppercase();
    let mut ids: HashMap<String, String> = HashMap::new();
    for c in comments.iter() {
        if let Some(p) = &c.para_id {
            ids.entry(key(p)).or_insert_with(|| c.id.clone());
        }
    }
    let states: HashMap<String, &Element> = ex
        .root
        .children_named("commentEx")
        .filter_map(|e| Some((key(e.attr_prefixed("paraId")?), e)))
        .collect();
    for c in comments {
        let Some(e) = c.para_id.as_deref().and_then(|p| states.get(&key(p))) else {
            continue;
        };
        c.resolved = matches!(e.attr_prefixed("done"), Some("1" | "true" | "on"));
        c.parent_id = e
            .attr_prefixed("paraIdParent")
            .and_then(|p| ids.get(&key(p)).cloned());
    }
}
