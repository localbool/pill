//! Document table and rule operations: inserting a table, inserting and
//! deleting its rows and columns, and horizontal rules.

use crate::docx;
use crate::xml::{Document, Element, Splice};

use super::docx_ops::{removal_hazard, run_content, w_prefix};
use super::util::{self, check_hash, rebuild_children, sha256_str};
use super::{check_text, invalid, precondition, unsupported, PatchError, Patcher};

/// Most rows a new table has.
const MAX_TABLE_ROWS: usize = 1_000;
/// Word's most columns.
const MAX_TABLE_COLS: usize = 63;
/// The text width of an A4 page with one-inch margins, in twips: what a
/// new table spans when the section does not say.
const DEFAULT_TEXT_WIDTH: i64 = 9_026;

/// `w:tcPr` children in schema order.
const TCPR_ORDER: [&str; 18] = [
    "cnfStyle",
    "tcW",
    "gridSpan",
    "hMerge",
    "vMerge",
    "tcBorders",
    "shd",
    "noWrap",
    "tcMar",
    "textDirection",
    "tcFitText",
    "vAlign",
    "hideMark",
    "headers",
    "cellIns",
    "cellDel",
    "cellMerge",
    "tcPrChange",
];

/// A start tag without the identities two elements may not share.
fn without_ids(e: &Element, self_closing: bool) -> String {
    let drop: Vec<&str> = e
        .attrs
        .iter()
        .filter(|a| a.name.ends_with(":paraId") || a.name.ends_with(":textId"))
        .map(|a| a.name.as_str())
        .collect();
    e.rebuild_start_tag(&[], &drop, self_closing)
}

/// An empty cell like `tc`: its properties (with `tcpr` when given), and
/// one empty paragraph keeping the first paragraph's properties.
fn empty_cell(tc: &Element, src: &str, w: &str, tcpr: Option<String>) -> String {
    let tcpr = tcpr.unwrap_or_else(|| {
        tc.child("tcPr")
            .map(|e| e.outer(src).to_string())
            .unwrap_or_default()
    });
    let para = match tc.child("p") {
        Some(p) => match p.child("pPr") {
            Some(ppr) => format!("{}{}</{}>", without_ids(p, false), ppr.outer(src), p.name),
            None => without_ids(p, true),
        },
        None => format!("<{w}:p/>"),
    };
    format!(
        "{}{tcpr}{para}</{}>",
        tc.rebuild_start_tag(&[], &[], false),
        tc.name
    )
}

/// Width of a dxa `w:tcW` or `w:gridCol`, if that is what it holds.
fn dxa_width(e: &Element) -> Option<i64> {
    let ty = e.attr_prefixed("type").unwrap_or("dxa");
    if ty != "dxa" {
        return None;
    }
    e.attr_prefixed("w")
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|w| *w >= 0)
}

/// A row's cells with the grid column each starts at (after `gridBefore`,
/// counting `gridSpan`s).
pub(super) fn grid_cells(tr: &Element) -> Vec<(u64, &Element)> {
    let num = |e: Option<&Element>| {
        e.and_then(|e| e.attr_prefixed("val"))
            .and_then(|v| v.parse::<u64>().ok())
    };
    let mut at = num(tr.path(&["trPr", "gridBefore"])).unwrap_or(0);
    tr.children_named("tc")
        .map(|tc| {
            let start = at;
            let span = num(tc.path(&["tcPr", "gridSpan"])).unwrap_or(1).max(1);
            at = at.saturating_add(span);
            (start, tc)
        })
        .collect()
}

impl Patcher {
    /// A table block, checked against its hash, that rows and columns may
    /// be added to or removed from.
    fn edit_table<'d>(
        &self,
        i: usize,
        doc: &'d Document,
        k: usize,
        expected_hash: Option<&str>,
    ) -> Result<&'d Element, PatchError> {
        let blocks = docx::body_blocks_guarded(docx::body(doc)?);
        let (tbl, guard) = blocks
            .get(k)
            .copied()
            .ok_or_else(|| precondition(i, format!("block {k} does not exist")))?;
        if tbl.local_name() != "tbl" {
            return Err(precondition(
                i,
                format!("block {k} is a paragraph, not a table"),
            ));
        }
        check_hash(i, expected_hash, &sha256_str(tbl.outer(&doc.src)))?;
        if let Some(why) = guard {
            return Err(unsupported(i, format!("block {k} is inside {why}")));
        }
        let refuse =
            |why: &str| unsupported(i, format!("table {k} {why}; edit it in the full editor"));
        let wrapped = tbl.elements().any(|e| {
            !matches!(
                e.local_name(),
                "tblPr" | "tblGrid" | "tr" | "bookmarkStart" | "bookmarkEnd"
            )
        }) || tbl.children_named("tr").any(|tr| {
            tr.elements()
                .any(|e| !matches!(e.local_name(), "trPr" | "tblPrEx" | "tc"))
        });
        if wrapped {
            return Err(refuse("has rows or cells in content controls"));
        }
        if tbl.descendants_named("tbl").next().is_some() {
            return Err(refuse("holds a nested table"));
        }
        let tracked = tbl.descendants().into_iter().any(|e| {
            matches!(
                e.local_name(),
                "ins"
                    | "del"
                    | "tblPrChange"
                    | "tblGridChange"
                    | "pPrChange"
                    | "rPrChange"
                    | "trPrChange"
                    | "tcPrChange"
                    | "cellIns"
                    | "cellDel"
                    | "cellMerge"
            )
        });
        if tracked {
            return Err(refuse("holds tracked changes"));
        }
        Ok(tbl)
    }

    // -- a new table ----------------------------------------------------------

    pub(super) fn docx_insert_table(
        &mut self,
        i: usize,
        after: Option<usize>,
        (rows, cols): (usize, usize),
        headers: Option<&[String]>,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        if !(1..=MAX_TABLE_ROWS).contains(&rows) {
            return Err(invalid(i, format!("rows must be 1 to {MAX_TABLE_ROWS}")));
        }
        if !(1..=MAX_TABLE_COLS).contains(&cols) {
            return Err(invalid(i, format!("cols must be 1 to {MAX_TABLE_COLS}")));
        }
        if let Some(h) = headers {
            if h.len() > cols {
                return Err(invalid(
                    i,
                    format!("{} headers for {cols} columns", h.len()),
                ));
            }
            for t in h {
                check_text(i, "header", t, 32_767)?;
            }
        }
        let (loaded, at, w) = self.insertion_point(i, after, expected_hash)?;
        let doc = &loaded.doc;
        let body = docx::body(doc)?;
        let blocks = docx::body_blocks(body);
        // Word joins tables that touch: an empty paragraph keeps them apart,
        // and one follows a table that would end the document.
        let before_is_table = after
            .and_then(|k| blocks.get(k))
            .is_some_and(|b| b.local_name() == "tbl");
        let next = blocks.get(after.map_or(0, |k| k + 1));
        let after_needs_para = next.is_none_or(|b| b.local_name() == "tbl");

        let width = text_width(body);
        let col_w = (width / cols as i64).max(1);
        let edge = |name: &str| {
            format!(
                "<{w}:{name} {w}:val=\"single\" {w}:sz=\"4\" {w}:space=\"0\" {w}:color=\"auto\"/>"
            )
        };
        let borders: String = ["top", "left", "bottom", "right", "insideH", "insideV"]
            .iter()
            .map(|e| edge(e))
            .collect();
        let mut xml = String::new();
        if before_is_table {
            xml.push_str(&format!("<{w}:p/>"));
        }
        xml.push_str(&format!(
            "<{w}:tbl><{w}:tblPr><{w}:tblW {w}:w=\"{}\" {w}:type=\"dxa\"/><{w}:tblBorders>{borders}</{w}:tblBorders><{w}:tblLook {w}:val=\"04A0\" {w}:firstRow=\"1\" {w}:lastRow=\"0\" {w}:firstColumn=\"1\" {w}:lastColumn=\"0\" {w}:noHBand=\"0\" {w}:noVBand=\"1\"/></{w}:tblPr><{w}:tblGrid>",
            col_w * cols as i64
        ));
        for _ in 0..cols {
            xml.push_str(&format!("<{w}:gridCol {w}:w=\"{col_w}\"/>"));
        }
        xml.push_str(&format!("</{w}:tblGrid>"));
        let cell_pr = format!("<{w}:tcPr><{w}:tcW {w}:w=\"{col_w}\" {w}:type=\"dxa\"/></{w}:tcPr>");
        for r in 0..rows {
            let header = headers.filter(|_| r == 0);
            xml.push_str(&format!("<{w}:tr>"));
            if header.is_some() {
                xml.push_str(&format!("<{w}:trPr><{w}:tblHeader/></{w}:trPr>"));
            }
            for c in 0..cols {
                let text = header.and_then(|h| h.get(c)).map_or("", String::as_str);
                let para = if text.is_empty() {
                    format!("<{w}:p/>")
                } else {
                    let rtl = util::is_rtl_text(text);
                    let (ppr, rtl_mark) = if rtl {
                        (
                            format!("<{w}:pPr><{w}:bidi/></{w}:pPr>"),
                            format!("<{w}:rtl/>"),
                        )
                    } else {
                        (String::new(), String::new())
                    };
                    format!(
                        "<{w}:p>{ppr}<{w}:r><{w}:rPr><{w}:b/><{w}:bCs/>{rtl_mark}</{w}:rPr>{}</{w}:r></{w}:p>",
                        run_content(&w, "t", text)
                    )
                };
                xml.push_str(&format!("<{w}:tc>{cell_pr}{para}</{w}:tc>"));
            }
            xml.push_str(&format!("</{w}:tr>"));
        }
        xml.push_str(&format!("</{w}:tbl>"));
        if after_needs_para {
            xml.push_str(&format!("<{w}:p/>"));
        }
        let limit = self.work.limits.max_entry_uncompressed as usize;
        if xml.len() > limit {
            return Err(PatchError::Write(format!(
                "the table would outgrow {limit} bytes"
            )));
        }
        let bytes = doc.splice(vec![Splice::insert(at, xml)])?;
        self.set_part(&loaded.main, bytes)?;
        self.note_inserted(
            after,
            1 + usize::from(before_is_table) + usize::from(after_needs_para),
        )
    }

    // -- rows -------------------------------------------------------------------

    /// Insert an empty row before row `row` (`delete: false`) or delete row
    /// `row`.
    pub(super) fn docx_table_row(
        &mut self,
        i: usize,
        k: usize,
        row: usize,
        delete: bool,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let loaded = docx::load_document(&self.work)?;
        let doc = &loaded.doc;
        let src = &doc.src;
        let tbl = self.edit_table(i, doc, k, expected_hash)?;
        let w = w_prefix(i, tbl)?;
        let trs: Vec<&Element> = tbl.children_named("tr").collect();
        if trs.is_empty() {
            return Err(unsupported(i, format!("table {k} has no rows")));
        }
        let continues = |tc: &Element| {
            tc.path(&["tcPr", "vMerge"])
                .is_some_and(|v| v.attr_prefixed("val").is_none_or(|x| x == "continue"))
        };
        let starts = |tc: &Element| {
            tc.path(&["tcPr", "vMerge"])
                .is_some_and(|v| v.attr_prefixed("val") == Some("restart"))
        };
        let edit = if delete {
            let tr = *trs
                .get(row)
                .ok_or_else(|| precondition(i, format!("table {k} has no row {row}")))?;
            if trs.len() == 1 {
                return Err(invalid(i, format!("row {row} is table {k}'s only row")));
            }
            // A merge would lose its first cell: the cell below, in the
            // same grid column, continues it.
            let below = trs.get(row + 1).map(|n| grid_cells(n)).unwrap_or_default();
            let cuts = grid_cells(tr)
                .iter()
                .any(|(g, tc)| starts(tc) && below.iter().any(|(h, b)| h == g && continues(b)));
            if cuts {
                return Err(unsupported(
                    i,
                    format!("row {row} starts a vertical merge; edit it in the full editor"),
                ));
            }
            if let Some(why) = removal_hazard(tr) {
                return Err(unsupported(
                    i,
                    format!("row {row} of table {k} {why}; delete it in the full editor"),
                ));
            }
            Splice::replace(tr.start, tr.end, "")
        } else {
            if row > trs.len() {
                return Err(precondition(
                    i,
                    format!("table {k} has {} rows; cannot insert at {row}", trs.len()),
                ));
            }
            let like = if row == 0 { trs[0] } else { trs[row - 1] };
            let is_header = |tr: &Element| {
                tr.path(&["trPr", "tblHeader"]).is_some_and(|h| {
                    h.attr_prefixed("val")
                        .is_none_or(|v| !matches!(v, "0" | "false"))
                })
            };
            let header = is_header(like) && trs.get(row).is_none_or(|n| is_header(n));
            // Merges are matched by grid column, not by position in the row.
            let below = trs.get(row).map(|n| grid_cells(n)).unwrap_or_default();
            let grid = grid_cells(like);
            let mut col = 0usize;
            let mut out = without_ids(like, false);
            for c in like.elements() {
                match c.local_name() {
                    "trPr" if !header => {
                        let only_header = c.attrs.is_empty()
                            && c.elements().all(|e| e.local_name() == "tblHeader");
                        if !only_header {
                            out.push_str(&rebuild_children(
                                c,
                                src,
                                &[],
                                &["tblHeader"],
                                Vec::new(),
                            ));
                        }
                    }
                    "tc" => {
                        // Inside a vertical merge the new cell continues it.
                        let g = grid.get(col).map_or(u64::MAX, |(g, _)| *g);
                        let inside = row > 0
                            && (starts(c) || continues(c))
                            && below.iter().any(|(h, b)| *h == g && continues(b));
                        col += 1;
                        let tcpr = c.child("tcPr").map(|p| {
                            let keep = inside;
                            let add = if keep {
                                vec![("vMerge", format!("<{w}:vMerge/>"))]
                            } else {
                                Vec::new()
                            };
                            rebuild_children(p, src, &TCPR_ORDER, &["vMerge"], add)
                        });
                        out.push_str(&empty_cell(c, src, &w, tcpr));
                    }
                    _ => out.push_str(c.outer(src)),
                }
            }
            out.push_str(&format!("</{}>", like.name));
            let at = trs.get(row).map_or(trs[trs.len() - 1].end, |r| r.start);
            Splice::insert(at, out)
        };
        let bytes = doc.splice(vec![edit])?;
        self.set_part(&loaded.main, bytes)?;
        self.mark_block(k);
        Ok(())
    }

    // -- columns ------------------------------------------------------------------

    /// Insert an empty column before column `col` (`delete: false`) or
    /// delete column `col`; the other columns are scaled so the table keeps
    /// its width.
    pub(super) fn docx_table_col(
        &mut self,
        i: usize,
        k: usize,
        col: usize,
        delete: bool,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let loaded = docx::load_document(&self.work)?;
        let doc = &loaded.doc;
        let src = &doc.src;
        let tbl = self.edit_table(i, doc, k, expected_hash)?;
        let w = w_prefix(i, tbl)?;
        let refuse =
            |why: &str| unsupported(i, format!("table {k} {why}; edit it in the full editor"));
        let grid: Vec<&Element> = tbl
            .child("tblGrid")
            .map(|g| g.children_named("gridCol").collect())
            .unwrap_or_default();
        let n = grid.len();
        let rows: Vec<Vec<&Element>> = tbl
            .children_named("tr")
            .map(|tr| tr.children_named("tc").collect())
            .collect();
        let uneven = tbl.descendants().into_iter().any(|e| {
            matches!(
                e.local_name(),
                "gridSpan" | "hMerge" | "gridBefore" | "gridAfter"
            )
        }) || rows.iter().any(|r| r.len() != n);
        if n == 0 || uneven {
            return Err(refuse("has merged or uneven columns"));
        }
        if delete {
            if col >= n {
                return Err(precondition(i, format!("table {k} has no column {col}")));
            }
            if n == 1 {
                return Err(invalid(
                    i,
                    format!("column {col} is table {k}'s only column"),
                ));
            }
            for r in &rows {
                if let Some(why) = removal_hazard(r[col]) {
                    return Err(unsupported(
                        i,
                        format!("column {col} of table {k} {why}; delete it in the full editor"),
                    ));
                }
            }
        } else if col > n {
            return Err(precondition(
                i,
                format!("table {k} has {n} columns; cannot insert at {col}"),
            ));
        }
        if !delete && n >= MAX_TABLE_COLS {
            return Err(unsupported(
                i,
                format!("a table has at most {MAX_TABLE_COLS} columns"),
            ));
        }
        let like = if delete || col == 0 {
            col.min(n - 1)
        } else {
            col - 1
        };

        // Widths: scaled so the total stays (when every column has one).
        let widths: Option<Vec<i64>> = grid.iter().map(|g| dxa_width(g)).collect();
        let scaled: Option<(Vec<i64>, i64)> = widths.and_then(|ws| {
            let total: i64 = ws.iter().fold(0, |a, v| a.saturating_add(*v));
            let new_total = if delete {
                total.saturating_sub(ws[col])
            } else {
                total.saturating_add(ws[like])
            };
            if total <= 0 || new_total <= 0 {
                return None;
            }
            let scale = |v: i64| {
                ((v as f64) * total as f64 / new_total as f64)
                    .round()
                    .max(1.0) as i64
            };
            let mut out: Vec<i64> = ws.iter().map(|v| scale(*v)).collect();
            let added = scale(ws[like]);
            // Rounding may not add up: the last kept column takes the rest,
            // so the table keeps its exact width.
            let kept: i64 = out
                .iter()
                .enumerate()
                .filter(|(c, _)| !(delete && *c == col))
                .map(|(_, v)| *v)
                .fold(if delete { 0 } else { added }, i64::saturating_add);
            let last = if delete && col == n - 1 { n - 2 } else { n - 1 };
            out[last] = out[last].saturating_add(total).saturating_sub(kept).max(1);
            Some((out, added))
        });
        // In place: the start tag only (an end tag, if any, stays).
        let width_tag = |e: &Element, v: i64| {
            e.rebuild_start_tag(&[(&format!("{w}:w"), &v.to_string())], &[], e.self_closing)
        };
        // A new element: whole.
        let new_width = |e: &Element, v: i64| {
            e.rebuild_start_tag(&[(&format!("{w}:w"), &v.to_string())], &[], true)
        };
        let mut edits = Vec::new();
        for (c, g) in grid.iter().enumerate() {
            if delete && c == col {
                edits.push(Splice::replace(g.start, g.end, ""));
            } else if let Some((ws, _)) = &scaled {
                edits.push(Splice::replace(g.start, g.open_end, width_tag(g, ws[c])));
            }
        }
        if !delete {
            let g = grid[like];
            let tag = match &scaled {
                Some((_, v)) => new_width(g, *v),
                None => g.rebuild_start_tag(&[], &[], true),
            };
            let at = grid.get(col).map_or(grid[n - 1].end, |g| g.start);
            edits.push(Splice::insert(at, tag));
        }
        for cells in &rows {
            for (c, tc) in cells.iter().enumerate() {
                if delete && c == col {
                    edits.push(Splice::replace(tc.start, tc.end, ""));
                    continue;
                }
                if let (Some((ws, _)), Some(tcw)) = (&scaled, tc.path(&["tcPr", "tcW"])) {
                    if dxa_width(tcw).is_some() {
                        edits.push(Splice::replace(
                            tcw.start,
                            tcw.open_end,
                            width_tag(tcw, ws[c]),
                        ));
                    }
                }
            }
            if !delete {
                let tc = cells[like];
                let tcpr = tc.child("tcPr").map(|p| {
                    let add = match (&scaled, p.child("tcW")) {
                        (Some((_, v)), Some(tcw)) if dxa_width(tcw).is_some() => {
                            vec![("tcW", new_width(tcw, *v))]
                        }
                        (_, Some(tcw)) => vec![("tcW", tcw.rebuild_start_tag(&[], &[], true))],
                        _ => Vec::new(),
                    };
                    rebuild_children(p, src, &TCPR_ORDER, &["tcW", "vMerge"], add)
                });
                let at = cells.get(col).map_or(cells[n - 1].end, |c| c.start);
                edits.push(Splice::insert(at, empty_cell(tc, src, &w, tcpr)));
            }
        }
        let bytes = doc.splice(edits)?;
        self.set_part(&loaded.main, bytes)?;
        self.mark_block(k);
        Ok(())
    }

    // -- horizontal rule ------------------------------------------------------------

    pub(super) fn docx_insert_rule(
        &mut self,
        i: usize,
        after: Option<usize>,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let (loaded, at, w) = self.insertion_point(i, after, expected_hash)?;
        let xml = format!(
            "<{w}:p><{w}:pPr><{w}:pBdr><{w}:bottom {w}:val=\"single\" {w}:sz=\"6\" {w}:space=\"1\" {w}:color=\"auto\"/></{w}:pBdr></{w}:pPr></{w}:p>"
        );
        let bytes = loaded.doc.splice(vec![Splice::insert(at, xml)])?;
        self.set_part(&loaded.main, bytes)?;
        self.note_inserted(after, 1)
    }
}

/// The text width of the body's last section, in twips.
pub(super) fn text_width(body: &Element) -> i64 {
    let num = |e: Option<&Element>, a: &str| {
        e.and_then(|e| e.attr_prefixed(a))
            .and_then(|v| v.parse::<i64>().ok())
    };
    let sect = body.child("sectPr");
    let page = num(sect.and_then(|s| s.child("pgSz")), "w");
    let mar = sect.and_then(|s| s.child("pgMar"));
    match page {
        Some(p) => {
            let width = p - num(mar, "left").unwrap_or(1440) - num(mar, "right").unwrap_or(1440);
            if width > 0 {
                width
            } else {
                DEFAULT_TEXT_WIDTH
            }
        }
        None => DEFAULT_TEXT_WIDTH,
    }
}
