//! Semantic diff between two revisions of a package: what changed in terms
//! a person or an agent cares about (cells, sheets, paragraphs, comments,
//! slides, notes), plus the raw parts that changed outside that model, and
//! a one-line summary for banners and thread wakes.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::a1::CellRef;
use crate::docx::{self, Block, BlockKind};
use crate::package::{OfficeKind, OfficePackage};
use crate::pptx;
use crate::xlsx::{self, CellValue, RawCell};
use crate::OfficeError;

/// Default bound on the changes listed (the counts stay exact).
pub const DEFAULT_MAX_CHANGES: usize = 500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum OfficeChange {
    SheetAdded {
        sheet_id: u32,
        name: String,
    },
    SheetRemoved {
        sheet_id: u32,
        name: String,
    },
    SheetRenamed {
        sheet_id: u32,
        before: String,
        after: String,
    },
    CellChanged {
        sheet_id: u32,
        sheet_name: String,
        cell: String,
        before_value: CellValue,
        after_value: CellValue,
        before_formula: Option<String>,
        after_formula: Option<String>,
    },
    ParagraphChanged {
        block_index: usize,
        para_id: Option<String>,
        before: String,
        after: String,
    },
    ParagraphAdded {
        block_index: usize,
        para_id: Option<String>,
        text: String,
    },
    ParagraphRemoved {
        block_index: usize,
        para_id: Option<String>,
        text: String,
    },
    TableChanged {
        block_index: usize,
        before: String,
        after: String,
    },
    CommentAdded {
        id: String,
        author: Option<String>,
        text: String,
    },
    CommentRemoved {
        id: String,
        author: Option<String>,
        text: String,
    },
    /// A comment was resolved or reopened.
    CommentUpdated {
        id: String,
        author: Option<String>,
        resolved: bool,
    },
    /// Tracked changes were made or settled; the counts of insertions and
    /// deletions may match where only moves or formatting changed.
    TrackedChangesDelta {
        insertions_before: usize,
        insertions_after: usize,
        deletions_before: usize,
        deletions_after: usize,
    },
    SlideAdded {
        slide_id: u32,
        slide_index: usize,
        title: Option<String>,
    },
    SlideRemoved {
        slide_id: u32,
        slide_index: usize,
        title: Option<String>,
    },
    SlideMoved {
        slide_id: u32,
        before_index: usize,
        after_index: usize,
    },
    SlideTextChanged {
        slide_id: u32,
        slide_index: usize,
        shape_index: usize,
        shape_name: Option<String>,
        before: String,
        after: String,
    },
    SpeakerNotesChanged {
        slide_id: u32,
        slide_index: usize,
        before: Option<String>,
        after: Option<String>,
    },
    /// An altChunk's part was added, removed or changed. Its content is
    /// opaque here, so only the part is named.
    AltChunkChanged {
        part: String,
    },
}

/// Raw entries that changed, by name.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PartChanges {
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub modified: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChangeStats {
    pub sheets_touched: usize,
    pub sheets_added: usize,
    pub sheets_removed: usize,
    pub sheets_renamed: usize,
    pub cells_changed: usize,
    pub formulas_changed: usize,
    pub paragraphs_changed: usize,
    pub paragraphs_added: usize,
    pub paragraphs_removed: usize,
    pub tables_changed: usize,
    pub comments_added: usize,
    pub comments_removed: usize,
    #[serde(default)]
    pub comments_resolved: usize,
    #[serde(default)]
    pub comments_reopened: usize,
    #[serde(default)]
    pub tracked_changes_changed: bool,
    pub slides_added: usize,
    pub slides_removed: usize,
    pub slides_moved: usize,
    pub slides_text_changed: usize,
    pub notes_changed: usize,
    #[serde(default)]
    pub alt_chunks_changed: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OfficeChangeSet {
    pub kind: OfficeKind,
    pub changes: Vec<OfficeChange>,
    /// All semantic changes found, listed or not.
    pub total_changes: usize,
    pub truncated: bool,
    pub stats: ChangeStats,
    pub parts: PartChanges,
    pub summary: String,
}

struct Collector {
    max: usize,
    changes: Vec<OfficeChange>,
    total: usize,
}

impl Collector {
    fn push(&mut self, c: OfficeChange) {
        self.total += 1;
        if self.changes.len() < self.max {
            self.changes.push(c);
        }
    }
}

/// Diff two revisions of the same document (default bound on listed changes).
pub fn diff_packages(before: &[u8], after: &[u8]) -> Result<OfficeChangeSet, OfficeError> {
    diff_packages_with_limit(before, after, DEFAULT_MAX_CHANGES)
}

pub fn diff_packages_with_limit(
    before: &[u8],
    after: &[u8],
    max_changes: usize,
) -> Result<OfficeChangeSet, OfficeError> {
    diff_packages_with_limits(before, after, max_changes, &crate::PackageLimits::default())
}

/// [`diff_packages_with_limit`] reading both packages with `limits`.
pub fn diff_packages_with_limits(
    before: &[u8],
    after: &[u8],
    max_changes: usize,
    limits: &crate::PackageLimits,
) -> Result<OfficeChangeSet, OfficeError> {
    let b = OfficePackage::open(before, limits)?;
    let a = OfficePackage::open(after, limits)?;
    if b.audit.kind != a.audit.kind {
        return Err(OfficeError::UnsupportedPackage(format!(
            "cannot diff a {:?} against a {:?}",
            b.audit.kind, a.audit.kind
        )));
    }
    let mut col = Collector {
        max: max_changes,
        changes: Vec::new(),
        total: 0,
    };
    let mut stats = ChangeStats::default();
    match b.audit.kind {
        OfficeKind::Xlsx => diff_xlsx(&b, &a, &mut col, &mut stats)?,
        OfficeKind::Docx => diff_docx(&b, &a, &mut col, &mut stats)?,
        OfficeKind::Pptx => diff_pptx(&b, &a, &mut col, &mut stats)?,
        OfficeKind::Xlsb | OfficeKind::Unknown => {}
    }
    let parts = part_changes(&b, &a);
    let summary = summarize(b.audit.kind, &stats, &parts);
    Ok(OfficeChangeSet {
        kind: b.audit.kind,
        truncated: col.total > col.changes.len(),
        total_changes: col.total,
        changes: col.changes,
        stats,
        parts,
        summary,
    })
}

fn part_changes(b: &OfficePackage, a: &OfficePackage) -> PartChanges {
    let bh = &b.audit.entry_hashes;
    let ah = &a.audit.entry_hashes;
    PartChanges {
        added: ah
            .keys()
            .filter(|k| !bh.contains_key(*k))
            .cloned()
            .collect(),
        removed: bh
            .keys()
            .filter(|k| !ah.contains_key(*k))
            .cloned()
            .collect(),
        modified: bh
            .iter()
            .filter(|(k, h)| ah.get(*k).is_some_and(|x| x != *h))
            .map(|(k, _)| k.clone())
            .collect(),
    }
}

// -- xlsx -------------------------------------------------------------------

fn diff_xlsx(
    b: &OfficePackage,
    a: &OfficePackage,
    col: &mut Collector,
    stats: &mut ChangeStats,
) -> Result<(), OfficeError> {
    let bwb = xlsx::load_workbook(b)?;
    let awb = xlsx::load_workbook(a)?;
    let bnames: BTreeMap<u32, &str> = bwb
        .sheets
        .iter()
        .map(|s| (s.sheet_id, s.name.as_str()))
        .collect();
    let anames: BTreeMap<u32, &str> = awb
        .sheets
        .iter()
        .map(|s| (s.sheet_id, s.name.as_str()))
        .collect();
    for (id, name) in &bnames {
        match anames.get(id) {
            None => {
                stats.sheets_removed += 1;
                col.push(OfficeChange::SheetRemoved {
                    sheet_id: *id,
                    name: name.to_string(),
                });
            }
            Some(after) if after != name => {
                stats.sheets_renamed += 1;
                col.push(OfficeChange::SheetRenamed {
                    sheet_id: *id,
                    before: name.to_string(),
                    after: after.to_string(),
                });
            }
            _ => {}
        }
    }
    for (id, name) in &anames {
        if !bnames.contains_key(id) {
            stats.sheets_added += 1;
            col.push(OfficeChange::SheetAdded {
                sheet_id: *id,
                name: name.to_string(),
            });
        }
    }
    // One sheet at a time, so memory is bounded by one sheet's cells; a
    // sheet whose part and shared strings are byte-identical is skipped.
    let shared_part = |wb: &xlsx::Workbook| {
        wb.rels
            .iter()
            .find(|r| r.rel_type.ends_with("/sharedStrings") && !r.external)
            .map(|r| r.target.clone())
    };
    let hash = |p: &OfficePackage, part: Option<&str>| {
        part.and_then(|n| p.canonical_name(n))
            .and_then(|n| p.audit.entry_hashes.get(&n).cloned())
    };
    let same_strings =
        hash(b, shared_part(&bwb).as_deref()) == hash(a, shared_part(&awb).as_deref());
    for as_ in &awb.sheets {
        let (id, name) = (&as_.sheet_id, &as_.name);
        let Some(bs) = bwb.sheets.iter().find(|s| s.sheet_id == *id) else {
            continue;
        };
        let (bh, ah) = (
            hash(b, Some(bs.part.as_str())),
            hash(a, Some(as_.part.as_str())),
        );
        if same_strings && bh.is_some() && bh == ah {
            continue;
        }
        let before = xlsx::sheet_cell_map(b, &bwb, bs)?;
        let after = xlsx::sheet_cell_map(a, &awb, as_)?;
        let keys: BTreeSet<&CellRef> = before.keys().chain(after.keys()).collect();
        let mut touched = false;
        for k in keys {
            let (bc, ac) = (before.get(k), after.get(k));
            let (bv, bf) = cell_parts(bc);
            let (av, af) = cell_parts(ac);
            if bv == av && bf == af {
                continue;
            }
            touched = true;
            stats.cells_changed += 1;
            if bf != af {
                stats.formulas_changed += 1;
            }
            col.push(OfficeChange::CellChanged {
                sheet_id: *id,
                sheet_name: name.to_string(),
                cell: k.to_string(),
                before_value: bv,
                after_value: av,
                before_formula: bf,
                after_formula: af,
            });
        }
        if touched {
            stats.sheets_touched += 1;
        }
    }
    Ok(())
}

fn cell_parts(c: Option<&RawCell>) -> (CellValue, Option<String>) {
    match c {
        None => (CellValue::Empty, None),
        Some(c) => {
            let f = c
                .formula
                .clone()
                .or_else(|| c.shared_si.map(|si| format!("<shared formula {si}>")));
            (c.value.clone(), f)
        }
    }
}

// -- docx -------------------------------------------------------------------

fn diff_docx(
    b: &OfficePackage,
    a: &OfficePackage,
    col: &mut Collector,
    stats: &mut ChangeStats,
) -> Result<(), OfficeError> {
    let bd = docx::load_document(b)?;
    let ad = docx::load_document(a)?;
    let bb = docx::blocks_of(&bd.doc)?;
    let ab = docx::blocks_of(&ad.doc)?;
    diff_blocks(&bb, &ab, col, stats);

    let bc = docx::comments_of(b, &bd.main)?;
    let ac = docx::comments_of(a, &ad.main)?;
    let bids: BTreeSet<&str> = bc.iter().map(|c| c.id.as_str()).collect();
    let aids: BTreeSet<&str> = ac.iter().map(|c| c.id.as_str()).collect();
    for c in &ac {
        if !bids.contains(c.id.as_str()) {
            stats.comments_added += 1;
            col.push(OfficeChange::CommentAdded {
                id: c.id.clone(),
                author: c.author.clone(),
                text: c.text.clone(),
            });
        }
    }
    for c in &bc {
        if !aids.contains(c.id.as_str()) {
            stats.comments_removed += 1;
            col.push(OfficeChange::CommentRemoved {
                id: c.id.clone(),
                author: c.author.clone(),
                text: c.text.clone(),
            });
        }
    }
    let states: BTreeMap<&str, bool> = bc.iter().map(|c| (c.id.as_str(), c.resolved)).collect();
    for c in &ac {
        if states.get(c.id.as_str()).is_some_and(|r| *r != c.resolved) {
            *if c.resolved {
                &mut stats.comments_resolved
            } else {
                &mut stats.comments_reopened
            } += 1;
            col.push(OfficeChange::CommentUpdated {
                id: c.id.clone(),
                author: c.author.clone(),
                resolved: c.resolved,
            });
        }
    }
    // AltChunks are opaque: name every chunk part whose bytes differ, or
    // whose references in the document were added, removed or reordered.
    let refs = |chunks: Vec<docx::AltChunk>| -> Vec<(String, String)> {
        chunks
            .into_iter()
            .filter_map(|c| c.part.map(|p| (c.rel_id, p)))
            .collect()
    };
    let before = refs(docx::alt_chunks_of(b, &bd.main, &bd.doc)?);
    let after = refs(docx::alt_chunks_of(a, &ad.main, &ad.doc)?);
    let mut changed: BTreeSet<&str> = BTreeSet::new();
    for (_, part) in before.iter().chain(&after) {
        if b.audit.entry_hashes.get(part) != a.audit.entry_hashes.get(part) {
            changed.insert(part);
        }
    }
    if before != after {
        for i in 0..before.len().max(after.len()) {
            let (x, y) = (before.get(i), after.get(i));
            if x != y {
                changed.extend(x.into_iter().chain(y).map(|(_, p)| p.as_str()));
            }
        }
    }
    for part in changed {
        stats.alt_chunks_changed += 1;
        col.push(OfficeChange::AltChunkChanged {
            part: part.to_string(),
        });
    }

    let bt = docx::redline_of(b, &bd.main, &bd.doc)?.changes;
    let at = docx::redline_of(a, &ad.main, &ad.doc)?.changes;
    let counts = |t: &docx::TrackedChangesSummary| {
        (
            t.insertions_count,
            t.deletions_count,
            t.moves_count,
            t.formatting_changes_count,
        )
    };
    if counts(&bt) != counts(&at) {
        stats.tracked_changes_changed = true;
        col.push(OfficeChange::TrackedChangesDelta {
            insertions_before: bt.insertions_count,
            insertions_after: at.insertions_count,
            deletions_before: bt.deletions_count,
            deletions_after: at.deletions_count,
        });
    }
    Ok(())
}

fn same_block(x: &Block, y: &Block) -> bool {
    x.kind == y.kind && x.text == y.text
}

/// Align blocks: common prefix and suffix by content, then the middle by
/// paragraph id where both sides have one, else by position.
fn diff_blocks(b: &[Block], a: &[Block], col: &mut Collector, stats: &mut ChangeStats) {
    let mut pre = 0;
    while pre < b.len() && pre < a.len() && same_block(&b[pre], &a[pre]) {
        pre += 1;
    }
    let mut suf = 0;
    while suf < b.len() - pre
        && suf < a.len() - pre
        && same_block(&b[b.len() - 1 - suf], &a[a.len() - 1 - suf])
    {
        suf += 1;
    }
    let bm = &b[pre..b.len() - suf];
    let am = &a[pre..a.len() - suf];

    let ids_usable = bm
        .iter()
        .chain(am)
        .all(|x| x.kind == BlockKind::Table || x.para_id.is_some());
    let mut pairs: Vec<(Option<&Block>, Option<&Block>)> = Vec::new();
    if ids_usable && !bm.is_empty() && !am.is_empty() {
        let a_by_id: BTreeMap<&str, &Block> = am
            .iter()
            .filter_map(|x| x.para_id.as_deref().map(|id| (id, x)))
            .collect();
        let b_ids: BTreeSet<&str> = bm.iter().filter_map(|x| x.para_id.as_deref()).collect();
        let mut a_tables: Vec<&Block> = am.iter().filter(|x| x.kind == BlockKind::Table).collect();
        a_tables.reverse();
        for x in bm {
            match x.para_id.as_deref() {
                Some(id) => pairs.push((Some(x), a_by_id.get(id).copied())),
                None => pairs.push((Some(x), a_tables.pop())),
            }
        }
        for x in am {
            match x.para_id.as_deref() {
                Some(id) if !b_ids.contains(id) => pairs.push((None, Some(x))),
                None if a_tables.iter().any(|t| std::ptr::eq(*t, x)) => pairs.push((None, Some(x))),
                _ => {}
            }
        }
    } else {
        for k in 0..bm.len().max(am.len()) {
            pairs.push((bm.get(k), am.get(k)));
        }
    }

    for (x, y) in pairs {
        match (x, y) {
            (Some(x), Some(y)) if x.kind != y.kind => {
                removed(x, col, stats);
                added(y, col, stats);
            }
            (Some(x), Some(y)) => {
                if x.text == y.text {
                    continue;
                }
                if x.kind == BlockKind::Table {
                    stats.tables_changed += 1;
                    col.push(OfficeChange::TableChanged {
                        block_index: y.block_index,
                        before: x.text.clone(),
                        after: y.text.clone(),
                    });
                } else {
                    stats.paragraphs_changed += 1;
                    col.push(OfficeChange::ParagraphChanged {
                        block_index: y.block_index,
                        para_id: y.para_id.clone().or_else(|| x.para_id.clone()),
                        before: x.text.clone(),
                        after: y.text.clone(),
                    });
                }
            }
            (Some(x), None) => removed(x, col, stats),
            (None, Some(y)) => added(y, col, stats),
            (None, None) => {}
        }
    }
}

fn added(y: &Block, col: &mut Collector, stats: &mut ChangeStats) {
    if y.kind == BlockKind::Table {
        stats.tables_changed += 1;
        col.push(OfficeChange::TableChanged {
            block_index: y.block_index,
            before: String::new(),
            after: y.text.clone(),
        });
    } else {
        stats.paragraphs_added += 1;
        col.push(OfficeChange::ParagraphAdded {
            block_index: y.block_index,
            para_id: y.para_id.clone(),
            text: y.text.clone(),
        });
    }
}

fn removed(x: &Block, col: &mut Collector, stats: &mut ChangeStats) {
    if x.kind == BlockKind::Table {
        stats.tables_changed += 1;
        col.push(OfficeChange::TableChanged {
            block_index: x.block_index,
            before: x.text.clone(),
            after: String::new(),
        });
    } else {
        stats.paragraphs_removed += 1;
        col.push(OfficeChange::ParagraphRemoved {
            block_index: x.block_index,
            para_id: x.para_id.clone(),
            text: x.text.clone(),
        });
    }
}

// -- pptx -------------------------------------------------------------------

struct SlideView {
    index: usize,
    title: Option<String>,
    shapes: Vec<pptx::ShapeSummary>,
    notes: Option<String>,
}

fn slide_views(pkg: &OfficePackage) -> Result<BTreeMap<u32, SlideView>, OfficeError> {
    let deck = pptx::inspect_deck(pkg)?;
    Ok(deck
        .slides
        .into_iter()
        .map(|s| {
            (
                s.slide_id,
                SlideView {
                    index: s.slide_index,
                    title: s.title,
                    shapes: s.shapes,
                    notes: s.notes,
                },
            )
        })
        .collect())
}

fn diff_pptx(
    b: &OfficePackage,
    a: &OfficePackage,
    col: &mut Collector,
    stats: &mut ChangeStats,
) -> Result<(), OfficeError> {
    let bs = slide_views(b)?;
    let as_ = slide_views(a)?;
    for (id, s) in &bs {
        if !as_.contains_key(id) {
            stats.slides_removed += 1;
            col.push(OfficeChange::SlideRemoved {
                slide_id: *id,
                slide_index: s.index,
                title: s.title.clone(),
            });
        }
    }
    for (id, s) in &as_ {
        if !bs.contains_key(id) {
            stats.slides_added += 1;
            col.push(OfficeChange::SlideAdded {
                slide_id: *id,
                slide_index: s.index,
                title: s.title.clone(),
            });
        }
    }
    // Moves: a change in relative order among the slides on both sides.
    let mut common_before: Vec<(usize, u32)> = bs
        .iter()
        .filter(|(id, _)| as_.contains_key(id))
        .map(|(id, s)| (s.index, *id))
        .collect();
    let mut common_after: Vec<(usize, u32)> = as_
        .iter()
        .filter(|(id, _)| bs.contains_key(id))
        .map(|(id, s)| (s.index, *id))
        .collect();
    common_before.sort_unstable();
    common_after.sort_unstable();
    let rank_after: BTreeMap<u32, usize> = common_after
        .iter()
        .enumerate()
        .map(|(r, (_, id))| (*id, r))
        .collect();
    for (r, (_, id)) in common_before.iter().enumerate() {
        if rank_after.get(id) != Some(&r) {
            stats.slides_moved += 1;
            col.push(OfficeChange::SlideMoved {
                slide_id: *id,
                before_index: bs[id].index,
                after_index: as_[id].index,
            });
        }
    }
    for (id, after) in &as_ {
        let Some(before) = bs.get(id) else { continue };
        let mut changed = false;
        let b_by_id: BTreeMap<u32, &pptx::ShapeSummary> = before
            .shapes
            .iter()
            .filter_map(|s| s.shape_id.map(|i| (i, s)))
            .collect();
        let mut seen = BTreeSet::new();
        for (k, sh) in after.shapes.iter().enumerate() {
            let prior = sh
                .shape_id
                .and_then(|i| b_by_id.get(&i).copied())
                .or_else(|| before.shapes.get(k));
            if let Some(p) = prior {
                seen.insert(p.shape_index);
            }
            let before_text = prior.map(|p| p.text.clone()).unwrap_or_default();
            if before_text != sh.text {
                changed = true;
                col.push(OfficeChange::SlideTextChanged {
                    slide_id: *id,
                    slide_index: after.index,
                    shape_index: sh.shape_index,
                    shape_name: sh.name.clone(),
                    before: before_text,
                    after: sh.text.clone(),
                });
            }
        }
        for p in &before.shapes {
            if !seen.contains(&p.shape_index) && !p.text.is_empty() {
                changed = true;
                col.push(OfficeChange::SlideTextChanged {
                    slide_id: *id,
                    slide_index: after.index,
                    shape_index: p.shape_index,
                    shape_name: p.name.clone(),
                    before: p.text.clone(),
                    after: String::new(),
                });
            }
        }
        if changed {
            stats.slides_text_changed += 1;
        }
        let norm = |n: &Option<String>| n.clone().filter(|t| !t.is_empty());
        if norm(&before.notes) != norm(&after.notes) {
            stats.notes_changed += 1;
            col.push(OfficeChange::SpeakerNotesChanged {
                slide_id: *id,
                slide_index: after.index,
                before: before.notes.clone(),
                after: after.notes.clone(),
            });
        }
    }
    Ok(())
}

// -- summary ----------------------------------------------------------------

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn summarize(kind: OfficeKind, s: &ChangeStats, parts: &PartChanges) -> String {
    let mut bits: Vec<String> = Vec::new();
    match kind {
        OfficeKind::Xlsx => {
            if s.cells_changed > 0 {
                bits.push(format!(
                    "{} changed across {}",
                    plural(s.cells_changed, "cell", "cells"),
                    plural(s.sheets_touched, "sheet", "sheets")
                ));
            }
            if s.formulas_changed > 0 {
                bits.push(format!(
                    "{} updated",
                    plural(s.formulas_changed, "formula", "formulas")
                ));
            }
            if s.sheets_added > 0 {
                bits.push(format!(
                    "{} added",
                    plural(s.sheets_added, "sheet", "sheets")
                ));
            }
            if s.sheets_removed > 0 {
                bits.push(format!(
                    "{} removed",
                    plural(s.sheets_removed, "sheet", "sheets")
                ));
            }
            if s.sheets_renamed > 0 {
                bits.push(format!(
                    "{} renamed",
                    plural(s.sheets_renamed, "sheet", "sheets")
                ));
            }
        }
        OfficeKind::Docx => {
            for (n, one, many, verb) in [
                (s.paragraphs_changed, "paragraph", "paragraphs", "changed"),
                (s.paragraphs_added, "paragraph", "paragraphs", "added"),
                (s.paragraphs_removed, "paragraph", "paragraphs", "removed"),
                (s.tables_changed, "table", "tables", "changed"),
                (s.comments_added, "comment", "comments", "added"),
                (s.comments_removed, "comment", "comments", "removed"),
                (s.comments_resolved, "comment", "comments", "resolved"),
                (s.comments_reopened, "comment", "comments", "reopened"),
                (
                    s.alt_chunks_changed,
                    "merged chunk",
                    "merged chunks",
                    "changed",
                ),
            ] {
                if n > 0 {
                    bits.push(format!("{} {verb}", plural(n, one, many)));
                }
            }
            if bits.is_empty() && s.tracked_changes_changed {
                bits.push("Tracked changes updated".to_string());
            }
        }
        OfficeKind::Pptx => {
            for (n, one, many, verb) in [
                (s.slides_text_changed, "slide", "slides", "changed"),
                (s.slides_added, "slide", "slides", "added"),
                (s.slides_removed, "slide", "slides", "removed"),
                (s.slides_moved, "slide", "slides", "moved"),
                (s.notes_changed, "speaker note", "speaker notes", "updated"),
            ] {
                if n > 0 {
                    bits.push(format!("{} {verb}", plural(n, one, many)));
                }
            }
        }
        OfficeKind::Xlsb | OfficeKind::Unknown => {}
    }
    if bits.is_empty() {
        let n = parts.added.len() + parts.removed.len() + parts.modified.len();
        return if n == 0 {
            "No changes".to_string()
        } else {
            format!("No content changes; {} differ", plural(n, "part", "parts"))
        };
    }
    bits.join(", ")
}
