//! Sheet layout operations: merged cells, column widths, row heights,
//! frozen panes, and deleting a sheet with the parts only it uses.

use std::collections::{BTreeMap, BTreeSet};

use crate::a1::{letters_to_col, CellRef, RangeRef, MAX_COL, MAX_ROW};
use crate::package::rels_part_name;
use crate::xlsx::{self, SheetSelector, SheetState};
use crate::xml::{Document, Element, Splice};

use super::util::check_hash;
use super::xlsx_ops::{mentions, mentions_raw};
use super::{format_number, invalid, precondition, unsupported, PatchError, Patcher};

/// `CT_Worksheet`'s children in schema order.
const WORKSHEET_ORDER: [&str; 38] = [
    "sheetPr",
    "dimension",
    "sheetViews",
    "sheetFormatPr",
    "cols",
    "sheetData",
    "sheetCalcPr",
    "sheetProtection",
    "protectedRanges",
    "scenarios",
    "autoFilter",
    "sortState",
    "dataConsolidate",
    "customSheetViews",
    "mergeCells",
    "phoneticPr",
    "conditionalFormatting",
    "dataValidations",
    "hyperlinks",
    "printOptions",
    "pageMargins",
    "pageSetup",
    "headerFooter",
    "rowBreaks",
    "colBreaks",
    "customProperties",
    "cellWatches",
    "ignoredErrors",
    "smartTags",
    "drawing",
    "legacyDrawing",
    "legacyDrawingHF",
    "drawingHF",
    "picture",
    "oleObjects",
    "controls",
    "webPublishItems",
    "tableParts",
];

/// Relationship types (their last segment) a deleted sheet's parts may
/// hold: they are removed with it unless something else uses them.
const OWNED_PARTS: [&str; 13] = [
    "drawing",
    "vmlDrawing",
    "comments",
    "table",
    "printerSettings",
    "image",
    "chart",
    "chartUserShapes",
    "themeOverride",
    "chartStyle",
    "chartColorStyle",
    "threadedComment",
    "hyperlink",
];

/// Whether two ranges share a cell.
fn overlaps(a: &RangeRef, b: &RangeRef) -> bool {
    a.start.row <= b.end.row
        && b.start.row <= a.end.row
        && a.start.col <= b.end.col
        && b.start.col <= a.end.col
}

/// Insert a new child of the worksheet root at its schema slot.
fn insert_root_child(doc: &Document, name: &str, xml: String) -> Splice {
    let rank = |n: &str| WORKSHEET_ORDER.iter().position(|o| *o == n);
    let mine = rank(name).unwrap_or(WORKSHEET_ORDER.len());
    // Unknown children (`extLst`) rank last.
    let at = doc
        .root
        .elements()
        .find(|e| rank(e.local_name()).unwrap_or(WORKSHEET_ORDER.len()) > mine)
        .map_or(doc.root.close_start, |e| e.start);
    Splice::insert(at, xml)
}

/// Append children to an element, rebuilding it when self-closing.
fn append_children(e: &Element, set: &[(&str, &str)], xml: &str) -> Vec<Splice> {
    if e.self_closing {
        vec![Splice::replace(
            e.start,
            e.end,
            format!("{}{xml}</{}>", e.rebuild_start_tag(set, &[], false), e.name),
        )]
    } else {
        let mut v = Vec::new();
        if !set.is_empty() {
            v.push(Splice::replace(
                e.start,
                e.open_end,
                e.rebuild_start_tag(set, &[], false),
            ));
        }
        v.push(Splice::insert(e.close_start, xml.to_string()));
        v
    }
}

impl Patcher {
    /// The worksheet's part and document, checked against its hash.
    fn sheet_doc(
        &self,
        i: usize,
        sheet: &SheetSelector,
        expected_hash: Option<&str>,
    ) -> Result<(String, Document), PatchError> {
        let (_, _, part) = self.worksheet_entry(i, sheet)?;
        check_hash(i, expected_hash, &self.part_hash(&part))?;
        let doc = self.work.xml(&part)?;
        Ok((part, doc))
    }

    // -- merged cells ----------------------------------------------------------

    pub(super) fn merge_cells(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        range: &str,
        merge: bool,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let rng = RangeRef::parse(range).map_err(|_| invalid(i, format!("bad range {range:?}")))?;
        if merge && rng.cell_count() < 2 {
            return Err(invalid(i, "a merge spans at least two cells"));
        }
        let (part, doc) = self.sheet_doc(i, sheet, expected_hash)?;
        let list = doc.root.child("mergeCells");
        let mut merges: Vec<(&Element, RangeRef)> = Vec::new();
        for m in list.iter().flat_map(|l| l.children_named("mergeCell")) {
            let r = m
                .attr("ref")
                .and_then(|v| RangeRef::parse(v).ok())
                .ok_or_else(|| unsupported(i, "a merged range is unreadable"))?;
            merges.push((m, r));
        }
        let mut edits = Vec::new();
        if merge {
            if let Some((_, r)) = merges.iter().find(|(_, r)| overlaps(r, &rng)) {
                return Err(precondition(
                    i,
                    format!("{rng} overlaps the merged cells {r}; unmerge them first"),
                ));
            }
            for r in self.work.rels_for(&part)? {
                if !r.rel_type.ends_with("/table") || r.external {
                    continue;
                }
                let Some(t) = self.work.xml_opt(&r.target)? else {
                    continue;
                };
                if let Some(tr) = t.root.attr("ref").and_then(|v| RangeRef::parse(v).ok()) {
                    if overlaps(&tr, &rng) {
                        let n = t.root.attr("displayName").unwrap_or("a table");
                        return Err(unsupported(
                            i,
                            format!("the table {n} covers {tr}: cells in a table cannot merge"),
                        ));
                    }
                }
            }
            let el = format!("<{} ref=\"{rng}\"/>", doc.root.qualify("mergeCell"));
            match list {
                Some(l) => {
                    let count = (merges.len() + 1).to_string();
                    edits.extend(append_children(l, &[("count", &count)], &el));
                }
                None => {
                    let q = doc.root.qualify("mergeCells");
                    edits.push(insert_root_child(
                        &doc,
                        "mergeCells",
                        format!("<{q} count=\"1\">{el}</{q}>"),
                    ));
                }
            }
        } else {
            let hit: Vec<&Element> = merges
                .iter()
                .filter(|(_, r)| overlaps(r, &rng))
                .map(|(m, _)| *m)
                .collect();
            let Some(l) = list.filter(|_| !hit.is_empty()) else {
                return Err(precondition(i, format!("no merged cells overlap {rng}")));
            };
            if hit.len() == merges.len() {
                // `mergeCells` must hold at least one merge.
                edits.push(Splice::replace(l.start, l.end, ""));
            } else {
                if l.attr("count").is_some() {
                    let count = (merges.len() - hit.len()).to_string();
                    edits.push(Splice::replace(
                        l.start,
                        l.open_end,
                        l.rebuild_start_tag(&[("count", &count)], &[], false),
                    ));
                }
                for m in hit {
                    edits.push(Splice::replace(m.start, m.end, ""));
                }
            }
        }
        let bytes = doc.splice(edits)?;
        self.set_part(&part, bytes)
    }

    // -- column widths and row heights ----------------------------------------

    pub(super) fn set_col_width(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        col: &str,
        width: f64,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        if !width.is_finite() || width <= 0.0 || width > 255.0 {
            return Err(invalid(i, "width must be above 0 and at most 255"));
        }
        let c = letters_to_col(col.trim().trim_start_matches('$'))
            .ok_or_else(|| invalid(i, format!("bad column {col:?}")))?;
        let (part, doc) = self.sheet_doc(i, sheet, expected_hash)?;
        let w = format_number(width);
        let mut edits = Vec::new();
        match doc.root.child("cols") {
            None => {
                let (cols, one) = (doc.root.qualify("cols"), doc.root.qualify("col"));
                edits.push(insert_root_child(
                    &doc,
                    "cols",
                    format!(
                        "<{cols}><{one} min=\"{c}\" max=\"{c}\" width=\"{w}\" customWidth=\"1\"/></{cols}>"
                    ),
                ));
            }
            Some(cols) => {
                let mut spans: Vec<(&Element, u32, u32)> = Vec::new();
                for e in cols.children_named("col") {
                    let (Some(min), Some(max)) = (
                        e.attr("min").and_then(|v| v.parse::<u32>().ok()),
                        e.attr("max").and_then(|v| v.parse::<u32>().ok()),
                    ) else {
                        return Err(unsupported(i, "a column definition is unreadable"));
                    };
                    spans.push((e, min, max));
                }
                let set = [("width", w.as_str()), ("customWidth", "1")];
                // Sizing a hidden column shows it, as in Excel and Sheets.
                let unhide = ["hidden"];
                match spans.iter().find(|(_, min, max)| *min <= c && c <= *max) {
                    Some((e, min, max)) if min == max => edits.push(Splice::replace(
                        e.start,
                        e.open_end,
                        e.rebuild_start_tag(&set, &unhide, e.self_closing),
                    )),
                    Some((e, min, max)) => {
                        // Split the span: the column gets its own entry and
                        // the columns around it keep everything they had.
                        let (min, max) = (*min, *max);
                        let span = |a: u32, b: u32, extra: &[(&str, &str)], drop: &[&str]| {
                            let (a, b) = (a.to_string(), b.to_string());
                            let mut set: Vec<(&str, &str)> = vec![("min", &a), ("max", &b)];
                            set.extend_from_slice(extra);
                            e.rebuild_start_tag(&set, drop, true)
                        };
                        let mut out = String::new();
                        if min < c {
                            out.push_str(&span(min, c - 1, &[], &[]));
                        }
                        out.push_str(&span(c, c, &set, &unhide));
                        if c < max {
                            out.push_str(&span(c + 1, max, &[], &[]));
                        }
                        if !e.self_closing && e.open_end != e.close_start {
                            return Err(unsupported(i, "a column definition holds content"));
                        }
                        edits.push(Splice::replace(e.start, e.end, out));
                    }
                    None => {
                        let el = format!(
                            "<{} min=\"{c}\" max=\"{c}\" width=\"{w}\" customWidth=\"1\"/>",
                            cols.qualify("col")
                        );
                        match spans.iter().find(|(_, min, _)| *min > c) {
                            Some((next, ..)) => edits.push(Splice::insert(next.start, el)),
                            None => edits.extend(append_children(cols, &[], &el)),
                        }
                    }
                }
            }
        }
        let bytes = doc.splice(edits)?;
        self.set_part(&part, bytes)
    }

    pub(super) fn set_row_height(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        row: u32,
        height: f64,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        if !height.is_finite() || height <= 0.0 || height > 409.0 {
            return Err(invalid(i, "height must be above 0 and at most 409 points"));
        }
        if row == 0 || row > MAX_ROW {
            return Err(invalid(i, format!("row {row} is off the grid")));
        }
        let (part, doc) = self.sheet_doc(i, sheet, expected_hash)?;
        let data = doc
            .root
            .child("sheetData")
            .ok_or_else(|| unsupported(i, "worksheet has no sheetData"))?;
        let h = format_number(height);
        let set = [("ht", h.as_str()), ("customHeight", "1")];
        let mut found: Option<&Element> = None;
        let mut next: Option<&Element> = None;
        let mut implicit = false;
        let mut prev = 0;
        for r in data.children_named("row") {
            implicit |= r.attr("r").is_none();
            let n = xlsx::row_number(r, prev);
            prev = n;
            if n == row {
                found = Some(r);
                break;
            }
            if n > row && next.is_none() {
                next = Some(r);
            }
        }
        let edits = match found {
            // Sizing a hidden row shows it, as in Excel and Sheets.
            Some(r) => vec![Splice::replace(
                r.start,
                r.open_end,
                r.rebuild_start_tag(&set, &["hidden"], r.self_closing),
            )],
            None => {
                // A new row would renumber rows that carry no number.
                if implicit {
                    return Err(unsupported(i, "the sheet has rows without positions"));
                }
                let el = format!(
                    "<{} r=\"{row}\" ht=\"{h}\" customHeight=\"1\"/>",
                    data.qualify("row")
                );
                match next {
                    Some(n) => vec![Splice::insert(n.start, el)],
                    None => append_children(data, &[], &el),
                }
            }
        };
        let bytes = doc.splice(edits)?;
        self.set_part(&part, bytes)
    }

    // -- frozen panes ------------------------------------------------------------

    pub(super) fn set_freeze_panes(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        rows: u32,
        cols: u32,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        if rows >= MAX_ROW || cols >= MAX_COL {
            return Err(invalid(
                i,
                "the frozen rows and columns must leave cells below and right",
            ));
        }
        let (part, doc) = self.sheet_doc(i, sheet, expected_hash)?;
        let src = &doc.src;
        let view_name = doc.root.qualify("sheetView");
        let pane = (rows > 0 || cols > 0).then(|| {
            let top_left = CellRef {
                row: rows + 1,
                col: cols + 1,
            };
            let active = match (rows > 0, cols > 0) {
                (true, true) => "bottomRight",
                (true, false) => "bottomLeft",
                _ => "topRight",
            };
            let mut split = String::new();
            if cols > 0 {
                split.push_str(&format!(" xSplit=\"{cols}\""));
            }
            if rows > 0 {
                split.push_str(&format!(" ySplit=\"{rows}\""));
            }
            format!(
                "<{}{split} topLeftCell=\"{top_left}\" activePane=\"{active}\" state=\"frozen\"/>",
                doc.root.qualify("pane")
            )
        });
        let views = doc.root.child("sheetViews");
        let edit = match views.and_then(|v| v.child("sheetView")) {
            Some(view) => {
                let has_pane = view.child("pane").is_some();
                if pane.is_none() && !has_pane {
                    return Ok(());
                }
                // The split counts from the view's top-left cell: a view
                // saved scrolled would freeze the wrong rows, so a freeze
                // starts it at A1.
                let scroll: &[&str] = if pane.is_some() {
                    &["topLeftCell"]
                } else {
                    &[]
                };
                // The pane goes first; selections of panes that no longer
                // exist go with the old one.
                let mut body = pane.unwrap_or_default();
                for c in view.elements() {
                    let stale = c.local_name() == "pane"
                        || (matches!(c.local_name(), "selection" | "pivotSelection")
                            && c.attr("pane").is_some_and(|p| p != "topLeft"));
                    if !stale {
                        body.push_str(c.outer(src));
                    }
                }
                let rebuilt = if body.is_empty() {
                    view.rebuild_start_tag(&[], scroll, true)
                } else {
                    format!(
                        "{}{body}</{}>",
                        view.rebuild_start_tag(&[], scroll, false),
                        view.name
                    )
                };
                Splice::replace(view.start, view.end, rebuilt)
            }
            None => {
                let Some(pane) = pane else {
                    return Ok(());
                };
                let view = format!("<{view_name} workbookViewId=\"0\">{pane}</{view_name}>");
                match views {
                    Some(v) => append_children(v, &[], &view).remove(0),
                    None => {
                        let q = doc.root.qualify("sheetViews");
                        insert_root_child(&doc, "sheetViews", format!("<{q}>{view}</{q}>"))
                    }
                }
            }
        };
        let bytes = doc.splice(vec![edit])?;
        self.set_part(&part, bytes)
    }

    // -- deleting a sheet ----------------------------------------------------------

    pub(super) fn delete_sheet(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let wb = xlsx::load_workbook(&self.work)?;
        let (index, entry) = wb
            .select(sheet)
            .map_err(|e| precondition(i, e.to_string()))?;
        let (sheet_id, name, part, rel_id) = (
            entry.sheet_id,
            entry.name.clone(),
            entry.part.clone(),
            entry.rel_id.clone(),
        );
        check_hash(i, expected_hash, &self.part_hash(&part))?;
        if wb.sheets.len() < 2 {
            return Err(invalid(i, "the workbook's only sheet cannot be deleted"));
        }
        let visible = |s: &xlsx::SheetEntry| s.state == SheetState::Visible;
        if visible(entry) && wb.sheets.iter().filter(|s| visible(s)).count() < 2 {
            return Err(invalid(
                i,
                "the workbook's last visible sheet cannot be deleted",
            ));
        }
        let refuse = |why: String| unsupported(i, format!("{why}; delete the sheet in Excel"));
        // A sheet's VBA module lives in the project, which is not rewritten.
        if self.work.audit.has_macros {
            return Err(refuse("the workbook has macros".into()));
        }
        // Positions (local names, the active tab) count every entry.
        let listed = wb
            .doc
            .root
            .child("sheets")
            .map_or(0, |l| l.children_named("sheet").count());
        if listed != wb.sheets.len() {
            return Err(unsupported(
                i,
                "the sheet list names parts the package does not hold",
            ));
        }

        // The parts reachable from the sheet, by relationship.
        let mut closure: BTreeMap<String, String> = BTreeMap::new();
        let mut queue = vec![part.clone()];
        let mut table_names: Vec<String> = Vec::new();
        while let Some(p) = queue.pop() {
            for r in self.work.rels_for(&p)? {
                if r.external {
                    continue;
                }
                let Some(target) = self.work.canonical_name(&r.target) else {
                    continue;
                };
                let t = r.rel_type.rsplit('/').next().unwrap_or_default();
                if !OWNED_PARTS.contains(&t) {
                    return Err(refuse(format!("the sheet holds a {t} part")));
                }
                if target.eq_ignore_ascii_case(&part)
                    || closure.contains_key(&target.to_ascii_lowercase())
                {
                    continue;
                }
                if t == "table" {
                    if let Some(doc) = self.work.xml_opt(&target)? {
                        for a in ["name", "displayName"] {
                            if let Some(n) = doc.root.attr(a) {
                                table_names.push(n.to_lowercase());
                            }
                        }
                    }
                }
                closure.insert(target.to_ascii_lowercase(), target.clone());
                queue.push(target);
            }
        }

        // Nothing outside may refer to the sheet or its tables.
        let names: Vec<String> = self.work.part_names().map(str::to_string).collect();
        let skip = |n: &str| {
            let l = n.to_ascii_lowercase();
            l == part.to_ascii_lowercase()
                || l == wb.main.to_ascii_lowercase()
                || closure.contains_key(&l)
                || l.ends_with(".rels")
                || l == "[content_types].xml"
                || l.starts_with("docprops/")
                || l.ends_with("/calcchain.xml")
                || l.ends_with("/sharedstrings.xml")
                // Cached source data, not references.
                || l.contains("pivotcacherecords")
        };
        for n in names.iter().filter(|n| !skip(n)) {
            let l = n.to_ascii_lowercase();
            if !(l.ends_with(".xml") || l.ends_with(".vml")) {
                continue;
            }
            let Some(data) = self.work.part(n) else {
                continue;
            };
            if mentions_raw(data, &name) {
                return Err(refuse(format!("{n} refers to the sheet")));
            }
            let lower = String::from_utf8_lossy(data).to_lowercase();
            if let Some(t) = table_names
                .iter()
                .find(|t| lower.contains(&format!("{t}[")))
            {
                return Err(refuse(format!("{n} refers to the sheet's table {t}")));
            }
            if l.contains("pivotcachedefinition") {
                let doc = self.work.xml(n)?;
                let same =
                    |v: Option<&str>| v.is_some_and(|v| v.to_lowercase() == name.to_lowercase());
                for e in doc.root.descendants() {
                    let reads = match e.local_name() {
                        "worksheetSource" => {
                            same(e.attr("sheet"))
                                || e.attr("name")
                                    .is_some_and(|s| table_names.contains(&s.to_lowercase()))
                        }
                        // A consolidation's ranges.
                        "rangeSet" => same(e.attr("sheet")),
                        _ => false,
                    };
                    if reads {
                        return Err(refuse("a pivot table reads the sheet".into()));
                    }
                }
            }
        }

        // The workbook: its sheet entry, local names and views.
        let doc = &wb.doc;
        let mut edits = Vec::new();
        let list = doc
            .root
            .child("sheets")
            .ok_or_else(|| unsupported(i, "the workbook has no sheet list"))?;
        let el = list
            .children_named("sheet")
            .find(|s| s.attr_prefixed("id") == Some(rel_id.as_str()))
            .ok_or_else(|| unsupported(i, "the sheet list does not name the sheet"))?;
        edits.push(Splice::replace(el.start, el.end, ""));
        if let Some(defined) = doc.root.child("definedNames") {
            let all: Vec<&Element> = defined.children_named("definedName").collect();
            let mut removed = 0;
            for d in &all {
                match d.attr("localSheetId").and_then(|v| v.parse::<usize>().ok()) {
                    Some(n) if n == index => {
                        edits.push(Splice::replace(d.start, d.end, ""));
                        removed += 1;
                    }
                    local => {
                        let text = d.text();
                        let lower = text.to_lowercase();
                        let to_table = table_names.iter().any(|t| lower.contains(&format!("{t}[")));
                        if !d.self_closing && (mentions(&text, &name) || to_table) {
                            let n = d.attr("name").unwrap_or_default();
                            return Err(refuse(format!("the name {n} refers to the sheet")));
                        }
                        if let Some(n) = local.filter(|n| *n > index) {
                            edits.push(Splice::replace(
                                d.start,
                                d.open_end,
                                d.rebuild_start_tag(
                                    &[("localSheetId", &(n - 1).to_string())],
                                    &[],
                                    d.self_closing,
                                ),
                            ));
                        }
                    }
                }
            }
            if removed == all.len() && removed > 0 {
                edits.retain(|e| e.start < defined.start || e.start >= defined.end);
                edits.push(Splice::replace(defined.start, defined.end, ""));
            }
        }
        // The tab shown and the first tab: they count sheets by position.
        let remaining: Vec<&xlsx::SheetEntry> = wb
            .sheets
            .iter()
            .enumerate()
            .filter(|(k, _)| *k != index)
            .map(|(_, s)| s)
            .collect();
        let last = remaining.len() - 1;
        let mut new_active: Option<usize> = None;
        if let Some(views) = doc.root.child("bookViews") {
            for v in views.children_named("workbookView") {
                let mut set: Vec<(&str, String)> = Vec::new();
                // No `activeTab` means the first tab.
                let active = v
                    .attr("activeTab")
                    .and_then(|x| x.parse::<usize>().ok())
                    .unwrap_or(0);
                {
                    let n = active;
                    let to = if n == index {
                        // The nearest visible sheet from where it was.
                        let from = index.min(last);
                        (from..=last)
                            .chain((0..from).rev())
                            .find(|k| visible(remaining[*k]))
                            .unwrap_or(0)
                    } else if n > index {
                        n - 1
                    } else {
                        n
                    };
                    new_active.get_or_insert(to);
                    if to != n {
                        set.push(("activeTab", to.to_string()));
                    }
                }
                if let Some(n) = v.attr("firstSheet").and_then(|x| x.parse::<usize>().ok()) {
                    let to = if n > index { n - 1 } else { n.min(last) };
                    if to != n {
                        set.push(("firstSheet", to.to_string()));
                    }
                }
                if !set.is_empty() {
                    let set: Vec<(&str, &str)> =
                        set.iter().map(|(a, b)| (*a, b.as_str())).collect();
                    edits.push(Splice::replace(
                        v.start,
                        v.open_end,
                        v.rebuild_start_tag(&set, &[], v.self_closing),
                    ));
                }
            }
        }
        let main = wb.main.clone();
        let bytes = doc.splice(edits)?;
        // The tab shown now is selected when the deleted one was.
        let heir = new_active
            .and_then(|k| remaining.get(k))
            .filter(|s| s.kind == xlsx::SheetKind::Worksheet)
            .map(|s| s.part.clone());
        drop(wb);
        self.set_part(&main, bytes)?;
        self.remove_relationships_to(&main, &part)?;
        let selected = |doc: &Document| {
            doc.root
                .path(&["sheetViews", "sheetView"])
                .is_some_and(|v| matches!(v.attr("tabSelected"), Some("1" | "true")))
        };
        if let (Some(heir), Some(gone)) = (heir, self.work.xml_opt(&part)?) {
            if selected(&gone) {
                let hdoc = self.work.xml(&heir)?;
                if let Some(v) = hdoc.root.path(&["sheetViews", "sheetView"]) {
                    if !selected(&hdoc) {
                        let bytes = hdoc.splice(vec![Splice::replace(
                            v.start,
                            v.open_end,
                            v.rebuild_start_tag(&[("tabSelected", "1")], &[], v.self_closing),
                        )])?;
                        self.set_part(&heir, bytes)?;
                    }
                }
            }
        }

        // Parts something else still uses stay, with what they use.
        let mut kept: BTreeSet<String> = BTreeSet::new();
        for n in names.iter() {
            let l = n.to_ascii_lowercase();
            if !l.ends_with(".rels") {
                continue;
            }
            let source = crate::package::source_of_rels(n);
            let sl = source.to_ascii_lowercase();
            if sl == part.to_ascii_lowercase() || closure.contains_key(&sl) {
                continue;
            }
            if self.work.canonical_name(&source).is_none() {
                continue;
            }
            for r in self.work.rels_for(&source)? {
                let t = r.target.to_ascii_lowercase();
                if !r.external && closure.contains_key(&t) {
                    kept.insert(t);
                }
            }
        }
        let mut stack: Vec<String> = kept.iter().cloned().collect();
        while let Some(k) = stack.pop() {
            let Some(p) = closure.get(&k).cloned() else {
                continue;
            };
            for r in self.work.rels_for(&p)? {
                let t = r.target.to_ascii_lowercase();
                if !r.external && closure.contains_key(&t) && kept.insert(t.clone()) {
                    stack.push(t);
                }
            }
        }
        let doomed = std::iter::once(part.clone()).chain(
            closure
                .iter()
                .filter(|(k, _)| !kept.contains(*k))
                .map(|(_, v)| v.clone()),
        );
        for p in doomed.collect::<Vec<_>>() {
            self.remove_override(&p)?;
            let rels = rels_part_name(&p);
            if self.work.canonical_name(&rels).is_some() {
                self.remove_part(&rels);
            }
            self.remove_part(&p);
        }

        // Bookkeeping: the chain names the sheet's cells.
        self.drop_calc_chain = true;
        self.target_cells.retain(|(sid, _)| *sid != sheet_id);
        self.sheet_shifts.remove(&sheet_id);
        if !self.added_sheets.remove(&sheet_id) {
            self.removed_sheets.insert(sheet_id);
        }
        Ok(())
    }
}
