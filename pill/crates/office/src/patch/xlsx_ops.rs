//! Spreadsheet operations: cell values and formulas (through the original
//! cell patcher), additive cell styles and number formats, new sheets, and
//! fail-closed row and column insertion and deletion.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::a1::{CellRef, RangeRef};
use crate::package::{sha256_hex, OfficePackage};
use crate::shift::{shift_formula, shift_sqref, Axis, Shift, ShiftCtx, Unqualified};
use crate::xlsx::{self, SheetKind, SheetSelector};
use crate::xml::{escape_attr, escape_text, Document, Element, Splice};

use super::util::{self, check_hash, rebuild_children};
use super::{
    check_text, format_number, inherited_style, invalid, precondition, replace_inner, unsupported,
    validate_sheet_name, values_match, BorderLineStyle, CellStyle, FormulaCacheEntry,
    HorizontalAlignment, PatchError, Patcher, VerticalAlignment,
};
use crate::xlsx::{is_formula_error, CellValue};

/// Most cells one style operation formats.
const MAX_STYLE_CELLS: u64 = 20_000;

/// Most cached results one `xlsx_set_formula_caches` writes.
pub const MAX_CACHE_ENTRIES: usize = 20_000;

const WORKSHEET_CT: &str =
    "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";

/// Excel's built-in number formats, by id.
const BUILTIN_FORMATS: [(u32, &str); 28] = [
    (0, "General"),
    (1, "0"),
    (2, "0.00"),
    (3, "#,##0"),
    (4, "#,##0.00"),
    (9, "0%"),
    (10, "0.00%"),
    (11, "0.00E+00"),
    (12, "# ?/?"),
    (13, "# ??/??"),
    (14, "mm-dd-yy"),
    (15, "d-mmm-yy"),
    (16, "d-mmm"),
    (17, "mmm-yy"),
    (18, "h:mm AM/PM"),
    (19, "h:mm:ss AM/PM"),
    (20, "h:mm"),
    (21, "h:mm:ss"),
    (22, "m/d/yy h:mm"),
    (37, "#,##0 ;(#,##0)"),
    (38, "#,##0 ;[Red](#,##0)"),
    (39, "#,##0.00;(#,##0.00)"),
    (40, "#,##0.00;[Red](#,##0.00)"),
    (45, "mm:ss"),
    (46, "[h]:mm:ss"),
    (47, "mmss.0"),
    (48, "##0.0E+0"),
    (49, "@"),
];

/// `styles.xml`'s top-level order.
const STYLE_SHEET_ORDER: [&str; 11] = [
    "numFmts",
    "fonts",
    "fills",
    "borders",
    "cellStyleXfs",
    "cellXfs",
    "cellStyles",
    "dxfs",
    "tableStyles",
    "colors",
    "extLst",
];

/// A border's edges in schema order (`CT_Border`).
const BORDER_ORDER: [&str; 9] = [
    "start",
    "left",
    "end",
    "right",
    "top",
    "bottom",
    "diagonal",
    "vertical",
    "horizontal",
];

/// The edges a border change sets: (edge, `Some((style, color))` to draw
/// it or `None` to clear it).
type BorderPlan = Vec<(&'static str, Option<(&'static str, Option<String>)>)>;

/// A font's children in the order Excel writes them (the schema allows any).
const FONT_ORDER: [&str; 15] = [
    "b",
    "i",
    "strike",
    "condense",
    "extend",
    "outline",
    "shadow",
    "u",
    "vertAlign",
    "sz",
    "color",
    "name",
    "family",
    "charset",
    "scheme",
];

impl Patcher {
    pub(super) fn check_cell_hash(
        &self,
        i: usize,
        sheet: &SheetSelector,
        cell: &str,
        expected: Option<&str>,
    ) -> Result<(), PatchError> {
        if expected.is_none() {
            return Ok(());
        }
        let target = super::Target::Cell {
            sheet: sheet.clone(),
            cell: cell.to_string(),
        };
        let have = util::target_hash_in(&self.work, &target)
            .map_err(|e| precondition(i, e.to_string()))?;
        check_hash(i, expected, &have)
    }

    /// The worksheet a selector names: (sheet id, name, part).
    pub(super) fn worksheet_entry(
        &self,
        i: usize,
        sheet: &SheetSelector,
    ) -> Result<(u32, String, String), PatchError> {
        let wb = xlsx::load_workbook(&self.work)?;
        let (_, s) = wb
            .worksheet(sheet)
            .map_err(|e| precondition(i, e.to_string()))?;
        Ok((s.sheet_id, s.name.clone(), s.part.clone()))
    }

    pub(super) fn part_hash(&self, part: &str) -> String {
        self.work.part(part).map(sha256_hex).unwrap_or_default()
    }

    // -- formula caches ------------------------------------------------------

    /// Write recalculated results into the `<v>` of existing formula cells.
    /// Everything is validated before anything is written; only the cell's
    /// `t` attribute and `<v>` element are spliced, and a worksheet whose
    /// cells already hold every value is not rewritten at all.
    pub(super) fn set_formula_caches(
        &mut self,
        i: usize,
        entries: &[FormulaCacheEntry],
    ) -> Result<(), PatchError> {
        if entries.len() > MAX_CACHE_ENTRIES {
            return Err(invalid(
                i,
                format!("at most {MAX_CACHE_ENTRIES} cached results per operation"),
            ));
        }
        if entries.is_empty() {
            return Ok(());
        }
        // Validate every entry and group them by worksheet part.
        let wb = xlsx::load_workbook(&self.work)?;
        let mut by_part: BTreeMap<String, (u32, String, BTreeMap<CellRef, &CellValue>)> =
            BTreeMap::new();
        for e in entries {
            let at = CellRef::parse(&e.cell)
                .map_err(|_| invalid(i, format!("bad cell reference {:?}", e.cell)))?;
            match &e.value {
                CellValue::Number(n) if !n.is_finite() => {
                    return Err(invalid(i, "numbers must be finite"))
                }
                CellValue::Text(t) => check_text(i, "text", t, 32_767)?,
                CellValue::Error(err) if !is_formula_error(err) => {
                    return Err(invalid(i, format!("{err:?} is not an Excel error value")))
                }
                _ => {}
            }
            let (_, sheet) = wb
                .worksheet(&e.sheet)
                .map_err(|err| precondition(i, err.to_string()))?;
            let slot = by_part
                .entry(sheet.part.clone())
                .or_insert_with(|| (sheet.sheet_id, sheet.name.clone(), BTreeMap::new()));
            if slot.2.insert(at, &e.value).is_some() {
                return Err(invalid(
                    i,
                    format!("{} is listed more than once", sheet_cell(&sheet.name, at)),
                ));
            }
        }
        drop(wb);

        // Plan every splice before writing any part.
        let mut planned: Vec<(String, Vec<u8>, u32, Vec<CellRef>)> = Vec::new();
        for (part, (sheet_id, name, wanted)) in &by_part {
            let doc = self.work.xml(part)?;
            let data = doc
                .root
                .child("sheetData")
                .ok_or_else(|| unsupported(i, "worksheet has no sheetData"))?;
            let mut found: HashMap<CellRef, &Element> = HashMap::new();
            let mut prev_row = 0;
            for row in data.children_named("row") {
                let r = xlsx::row_number(row, prev_row);
                prev_row = r;
                let mut prev_col = 0;
                for c in row.children_named("c") {
                    let Some(at) = xlsx::cell_position(c, r, prev_col) else {
                        continue;
                    };
                    prev_col = at.col;
                    if wanted.contains_key(&at) {
                        found.insert(at, c);
                    }
                }
            }
            let mut edits = Vec::new();
            let mut changed = Vec::new();
            for (at, value) in wanted {
                let here = sheet_cell(name, *at);
                let c = found
                    .get(at)
                    .ok_or_else(|| precondition(i, format!("{here} is not a formula cell")))?;
                if let Some(splices) = cache_splices(i, c, *at, &here, value)? {
                    edits.extend(splices);
                    changed.push(*at);
                }
            }
            if edits.is_empty() {
                continue;
            }
            planned.push((part.clone(), doc.splice(edits)?, *sheet_id, changed));
        }
        for (part, bytes, sheet_id, changed) in planned {
            self.set_part(&part, bytes)?;
            for at in changed {
                self.target_cells.insert((sheet_id, at.to_string()));
            }
        }
        Ok(())
    }

    // -- styles --------------------------------------------------------------

    pub(super) fn set_cell_style(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        range: &str,
        style: &CellStyle,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        if *style == CellStyle::default() {
            return Err(invalid(i, "the style sets nothing"));
        }
        let font_color = style
            .font_color
            .as_deref()
            .map(|c| util::color(i, "font_color", c))
            .transpose()?;
        let fill = match style.fill_color.as_deref() {
            None => None,
            Some(c) if c.eq_ignore_ascii_case("none") => Some(None),
            Some(c) => Some(Some(util::color(i, "fill_color", c)?)),
        };
        if let Some(code) = &style.number_format {
            if code.is_empty() {
                return Err(invalid(i, "the number format is empty"));
            }
            super::check_text(i, "number format", code, 255)?;
        }
        if let Some(name) = &style.font_family {
            if name.trim().is_empty() {
                return Err(invalid(i, "the font name is empty"));
            }
            // Excel's limit on a font name.
            super::check_text(i, "font name", name, 31)?;
        }
        if let Some(pt) = style.font_size {
            if !pt.is_finite() || !(1.0..=409.0).contains(&pt) {
                return Err(invalid(i, "font_size must be between 1 and 409 points"));
            }
        }
        let border = style
            .border
            .as_ref()
            .map(|b| border_plan(i, b))
            .transpose()?;
        let rng = RangeRef::parse(range).map_err(|_| invalid(i, format!("bad range {range:?}")))?;
        if rng.cell_count() > MAX_STYLE_CELLS {
            return Err(invalid(
                i,
                format!("format at most {MAX_STYLE_CELLS} cells at a time"),
            ));
        }
        let (_, _, part) = self.worksheet_entry(i, sheet)?;
        check_hash(i, expected_hash, &self.part_hash(&part))?;
        let wb = xlsx::load_workbook(&self.work)?;
        let styles_part = wb
            .rels
            .iter()
            .find(|r| r.rel_type.ends_with("/styles") && !r.external)
            .map(|r| r.target.clone())
            .ok_or_else(|| unsupported(i, "the workbook has no styles part"))?;
        let sdoc = self.work.xml(&styles_part)?;
        let doc = self.work.xml(&part)?;
        let data = doc
            .root
            .child("sheetData")
            .ok_or_else(|| unsupported(i, "worksheet has no sheetData"))?;

        // Rows and cells here are rewritten by position: every one must
        // carry its `r` (an implicit position would shift).
        for row in data.children_named("row") {
            if row.attr("r").is_none() || row.children_named("c").any(|c| c.attr("r").is_none()) {
                return Err(unsupported(
                    i,
                    "the sheet has rows or cells without positions",
                ));
            }
        }

        let mut book = StyleBook::read(i, &sdoc)?;
        let mut memo: HashMap<u32, u32> = HashMap::new();
        let mut restyle = |old: u32, book: &mut StyleBook| -> Result<u32, PatchError> {
            if let Some(n) = memo.get(&old) {
                return Ok(*n);
            }
            let n = book.derive(
                i,
                old,
                style,
                font_color.as_deref(),
                fill.as_ref(),
                border.as_ref(),
            )?;
            memo.insert(old, n);
            Ok(n)
        };

        let mut edits = Vec::new();
        // Rows by number and each row's cells by column, indexed once: the
        // range is walked in O(cells · log) whatever the sheet's size.
        let rows: BTreeMap<u32, &Element> = data
            .children_named("row")
            .filter_map(|e| Some((e.attr("r")?.parse::<u32>().ok()?, e)))
            .collect();
        if rows.len() != data.children_named("row").count() {
            return Err(unsupported(i, "the sheet repeats a row"));
        }
        let c_name = data.qualify("c");
        let mut new_rows: Vec<(u32, String)> = Vec::new();
        let mut created = false;
        for r in rng.start.row..=rng.end.row {
            let row = rows.get(&r).copied();
            let cells: Vec<(u32, &Element)> = row
                .map(|row| {
                    row.children_named("c")
                        .filter_map(|c| Some((CellRef::parse(c.attr("r")?).ok()?.col, c)))
                        .collect()
                })
                .unwrap_or_default();
            if cells.windows(2).any(|w| w[0].0 >= w[1].0) {
                return Err(unsupported(i, format!("row {r}'s cells are out of order")));
            }
            let mut inserted: Vec<(usize, String)> = Vec::new();
            for col in rng.start.col..=rng.end.col {
                let at = CellRef { row: r, col };
                let existing = cells
                    .binary_search_by_key(&col, |(k, _)| *k)
                    .ok()
                    .map(|k| cells[k].1);
                match existing {
                    Some(c) => {
                        let old: u32 = c.attr("s").and_then(|v| v.parse().ok()).unwrap_or(0);
                        let new = restyle(old, &mut book)?;
                        if new != old {
                            let s = new.to_string();
                            edits.push(Splice::replace(
                                c.start,
                                c.open_end,
                                c.rebuild_start_tag(&[("s", &s)], &[], c.self_closing),
                            ));
                        }
                    }
                    None => {
                        let old: u32 = inherited_style(&doc, row, col)
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                        let new = restyle(old, &mut book)?;
                        let xml = format!("<{c_name} r=\"{at}\" s=\"{new}\"/>");
                        let pos = row.map_or(0, |row| {
                            let k = cells.partition_point(|(c, _)| *c < col);
                            cells.get(k).map_or(row.close_start, |(_, c)| c.start)
                        });
                        inserted.push((pos, xml));
                        created = true;
                    }
                }
            }
            match row {
                Some(row) if !inserted.is_empty() => {
                    if row.self_closing {
                        let cells: String = inserted.into_iter().map(|(_, x)| x).collect();
                        let tag = row.rebuild_start_tag(&[], &["spans"], false);
                        edits.push(Splice::replace(
                            row.start,
                            row.end,
                            format!("{tag}{cells}</{}>", row.name),
                        ));
                    } else {
                        if row.attr("spans").is_some() {
                            edits.push(Splice::replace(
                                row.start,
                                row.open_end,
                                row.rebuild_start_tag(&[], &["spans"], false),
                            ));
                        }
                        for (pos, xml) in inserted {
                            edits.push(Splice::insert(pos, xml));
                        }
                    }
                }
                None if !inserted.is_empty() => {
                    let cells: String = inserted.into_iter().map(|(_, x)| x).collect();
                    new_rows.push((r, cells));
                }
                _ => {}
            }
        }
        if !new_rows.is_empty() {
            let row_name = data.qualify("row");
            if data.self_closing {
                let body: String = new_rows
                    .iter()
                    .map(|(r, cells)| format!("<{row_name} r=\"{r}\">{cells}</{row_name}>"))
                    .collect();
                edits.push(Splice::replace(
                    data.start,
                    data.end,
                    format!(
                        "{}{body}</{}>",
                        data.rebuild_start_tag(&[], &[], false),
                        data.name
                    ),
                ));
            } else {
                for (r, cells) in new_rows {
                    let pos = rows
                        .range(r + 1..)
                        .next()
                        .map_or(data.close_start, |(_, e)| e.start);
                    edits.push(Splice::insert(
                        pos,
                        format!("<{row_name} r=\"{r}\">{cells}</{row_name}>"),
                    ));
                }
            }
        }
        // New cells widen the used range.
        if created {
            if let Some(dim) = doc.root.child("dimension") {
                if let Some(d) = dim.attr("ref").and_then(|r| RangeRef::parse(r).ok()) {
                    let grown = d.union(&rng);
                    if grown != d {
                        edits.push(Splice::replace(
                            dim.start,
                            dim.open_end,
                            dim.rebuild_start_tag(
                                &[("ref", &grown.to_string())],
                                &[],
                                dim.self_closing,
                            ),
                        ));
                    }
                }
            }
        }
        if let Some(bytes) = book.finish(i, &sdoc)? {
            self.set_part(&styles_part, bytes)?;
        }
        if !edits.is_empty() {
            let bytes = doc.splice(edits)?;
            self.set_part(&part, bytes)?;
        }
        Ok(())
    }

    // -- sheets --------------------------------------------------------------

    pub(super) fn add_sheet(
        &mut self,
        i: usize,
        name: &str,
        position: Option<usize>,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        validate_sheet_name(i, name)?;
        let wb = xlsx::load_workbook(&self.work)?;
        check_hash(i, expected_hash, &self.part_hash(&wb.main))?;
        if wb
            .sheets
            .iter()
            .any(|s| s.name.to_lowercase() == name.to_lowercase())
        {
            return Err(invalid(i, format!("a sheet named {name:?} already exists")));
        }
        let count = wb.sheets.len();
        let position = position.unwrap_or(count);
        if position > count {
            return Err(invalid(
                i,
                format!("position {position} is past the {count} sheets"),
            ));
        }
        let doc = &wb.doc;
        let list = doc
            .root
            .child("sheets")
            .ok_or_else(|| unsupported(i, "the workbook has no sheet list"))?;
        let sheet_els: Vec<&Element> = list.children_named("sheet").collect();
        if sheet_els.len() != count {
            return Err(unsupported(
                i,
                "the sheet list names parts the package does not hold",
            ));
        }
        let id_attr = sheet_els
            .iter()
            .flat_map(|s| s.attrs.iter())
            .find(|a| {
                a.name.contains(':') && !a.name.starts_with("xmlns") && a.name.ends_with(":id")
            })
            .map(|a| a.name.clone())
            .unwrap_or_else(|| "r:id".into());
        let sheet_id = wb.sheets.iter().map(|s| s.sheet_id).max().unwrap_or(0) + 1;
        let main = wb.main.clone();
        let rel_base = util::rel_base_of(wb.rels.iter().map(|r| r.rel_type.clone()));
        let ns = default_ns(&doc.root).unwrap_or_else(|| {
            "http://schemas.openxmlformats.org/spreadsheetml/2006/main".to_string()
        });
        let rel_ns = id_attr
            .split_once(':')
            .and_then(|(p, _)| {
                doc.root
                    .attrs
                    .iter()
                    .find(|a| a.name == format!("xmlns:{p}"))
                    .map(|a| a.value().to_string())
            })
            .unwrap_or_else(|| {
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships".into()
            });

        // workbook.xml: the new sheet; local defined names and the active
        // tab, which count sheets by position.
        let mut edits = Vec::new();
        let part = self.fresh_part_name("xl/worksheets/sheet", ".xml");
        let rid = self.add_relationship(&main, &format!("{rel_base}/worksheet"), &part)?;
        let el = format!(
            "<{} name=\"{}\" sheetId=\"{sheet_id}\" {id_attr}=\"{rid}\"/>",
            list.qualify("sheet"),
            escape_attr(name)
        );
        let at = sheet_els
            .get(position)
            .map_or(list.close_start, |s| s.start);
        if list.self_closing {
            edits.push(Splice::replace(
                list.start,
                list.end,
                format!(
                    "{}{el}</{}>",
                    list.rebuild_start_tag(&[], &[], false),
                    list.name
                ),
            ));
        } else {
            edits.push(Splice::insert(at, el));
        }
        if position < count {
            if let Some(names) = doc.root.child("definedNames") {
                for d in names.children_named("definedName") {
                    if let Some(n) = d.attr("localSheetId").and_then(|v| v.parse::<usize>().ok()) {
                        if n >= position {
                            edits.push(Splice::replace(
                                d.start,
                                d.open_end,
                                d.rebuild_start_tag(
                                    &[("localSheetId", &(n + 1).to_string())],
                                    &[],
                                    d.self_closing,
                                ),
                            ));
                        }
                    }
                }
            }
            if let Some(views) = doc.root.child("bookViews") {
                for v in views.children_named("workbookView") {
                    let mut set: Vec<(&str, String)> = Vec::new();
                    for a in ["activeTab", "firstSheet"] {
                        if let Some(n) = v.attr(a).and_then(|x| x.parse::<usize>().ok()) {
                            if n >= position {
                                set.push((a, (n + 1).to_string()));
                            }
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
        }
        let bytes = doc.splice(edits)?;
        self.set_part(&main, bytes)?;
        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="{}" xmlns:r="{}"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>"#,
            escape_attr(&ns),
            escape_attr(&rel_ns)
        );
        self.add_part(&part, xml.into_bytes())?;
        self.add_override(&part, WORKSHEET_CT)?;
        self.added_sheets.insert(sheet_id);
        Ok(())
    }

    // -- rows and columns ----------------------------------------------------

    pub(super) fn shift_cells(
        &mut self,
        i: usize,
        sheet: &SheetSelector,
        shift: Shift,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let max = shift.grid_end();
        if shift.count == 0 || shift.at == 0 || shift.at > max || shift.count > max {
            return Err(invalid(i, "position and count must be on the grid"));
        }
        if shift.delete && u64::from(shift.at) + u64::from(shift.count) - 1 > u64::from(max) {
            return Err(invalid(i, "the deleted span runs off the grid"));
        }
        let (sheet_id, name, part) = self.worksheet_entry(i, sheet)?;
        check_hash(i, expected_hash, &self.part_hash(&part))?;
        let wb = xlsx::load_workbook(&self.work)?;
        let order: Vec<String> = wb.sheets.iter().map(|s| s.name.clone()).collect();
        let what = shift.describe();
        let refuse = |why: String| unsupported(i, format!("{what}: {why}"));
        let local = ShiftCtx {
            sheet: &name,
            order: &order,
            unqualified: Unqualified::Local,
            shift,
        };
        let elsewhere = ShiftCtx {
            unqualified: Unqualified::Elsewhere,
            ..local
        };

        let doc = self.work.xml(&part)?;
        let mut edits: Vec<Splice> = Vec::new();
        self.check_sheet_structures(&doc, &part, &shift)
            .map_err(&refuse)?;
        shift_sheet_data(&doc, &local, &mut edits).map_err(&refuse)?;

        // Everything else on the sheet that holds positions.
        for e in doc.root.elements() {
            match e.local_name() {
                "dimension" => {
                    if let Some(r) = e.attr("ref").and_then(|v| RangeRef::parse(v).ok()) {
                        let to = shift
                            .map_range(r)
                            .map_err(&refuse)?
                            .map_or_else(|| "A1".to_string(), crate::shift::range_text);
                        if to != crate::shift::range_text(r) {
                            edits.push(Splice::replace(
                                e.start,
                                e.open_end,
                                e.rebuild_start_tag(&[("ref", &to)], &[], e.self_closing),
                            ));
                        }
                    }
                }
                "cols" if shift.axis == Axis::Cols => {
                    shift_cols(e, &shift, &mut edits).map_err(&refuse)?;
                }
                "mergeCells" => {
                    for m in e.children_named("mergeCell") {
                        let r = m
                            .attr("ref")
                            .and_then(|v| RangeRef::parse(v).ok())
                            .ok_or_else(|| refuse("a merged range is unreadable".into()))?;
                        let (lo, hi) = (shift.of(r.start), shift.of(r.end));
                        let last = shift.at + shift.count - 1;
                        if shift.delete && hi >= shift.at && lo <= last {
                            // A merge shrinks as in Excel while its first
                            // cell (which holds its value) survives and it
                            // still spans two cells.
                            let shrunk = shift.map_range(r).map_err(&refuse)?;
                            let keeps_anchor = lo < shift.at;
                            if !keeps_anchor || shrunk.is_none_or(|t| t.cell_count() < 2) {
                                return Err(refuse(format!("it would cut the merged cells {r}")));
                            }
                        }
                        if let Some(to) = shift.map_range(r).map_err(&refuse)? {
                            if to != r {
                                edits.push(Splice::replace(
                                    m.start,
                                    m.open_end,
                                    m.rebuild_start_tag(
                                        &[("ref", &to.to_string())],
                                        &[],
                                        m.self_closing,
                                    ),
                                ));
                            }
                        }
                    }
                }
                "hyperlinks" => {
                    for h in e.children_named("hyperlink") {
                        let mut set: Vec<(&str, String)> = Vec::new();
                        if let Some(r) = h.attr("ref") {
                            match shift_sqref(r, &shift).map_err(&refuse)? {
                                Some(to) if to != r => set.push(("ref", to)),
                                Some(_) => {}
                                None => {
                                    return Err(refuse(format!(
                                        "the hyperlink on {r} would be deleted"
                                    )))
                                }
                            }
                        }
                        if let Some(l) = h.attr("location") {
                            if let Some(to) = shift_formula(l, &local).map_err(&refuse)? {
                                set.push(("location", to));
                            }
                        }
                        if !set.is_empty() {
                            let set: Vec<(&str, &str)> =
                                set.iter().map(|(a, b)| (*a, b.as_str())).collect();
                            edits.push(Splice::replace(
                                h.start,
                                h.open_end,
                                h.rebuild_start_tag(&set, &[], h.self_closing),
                            ));
                        }
                    }
                }
                "conditionalFormatting" | "dataValidations" => {
                    for f in e.descendants() {
                        if matches!(f.local_name(), "formula" | "formula1" | "formula2")
                            && !f.self_closing
                        {
                            if let Some(to) =
                                shift_validation_formula(&f.text(), &local).map_err(&refuse)?
                            {
                                edits.push(replace_inner(f, &escape_text(&to)));
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        let bytes = doc.splice(edits)?;
        self.set_part(&part, bytes)?;

        // Other worksheets: formulas and links that name this sheet.
        for s in wb.sheets.iter().filter(|s| s.part != part) {
            let Some(sdoc) = self.work.xml_opt(&s.part)? else {
                continue;
            };
            if s.kind != SheetKind::Worksheet {
                if let Some(bytes) = self.work.part(&s.part) {
                    if mentions_raw(bytes, &name) {
                        return Err(refuse(format!(
                            "the {:?} {:?} refers to the sheet",
                            s.kind, s.name
                        )));
                    }
                }
                continue;
            }
            check_shared_groups(&sdoc, &elsewhere).map_err(&refuse)?;
            let mut edits = Vec::new();
            let in_validation =
                |e: &Element| matches!(e.local_name(), "formula" | "formula1" | "formula2");
            for e in sdoc.root.descendants() {
                if matches!(e.local_name(), "f" | "formula" | "formula1" | "formula2")
                    && !e.self_closing
                {
                    let to = if in_validation(e) {
                        shift_validation_formula(&e.text(), &elsewhere)
                    } else {
                        shift_formula(&e.text(), &elsewhere)
                    }
                    .map_err(&refuse)?;
                    if let Some(to) = to {
                        edits.push(replace_inner(e, &escape_text(&to)));
                    }
                }
                if e.local_name() == "hyperlink" {
                    if let Some(to) = e
                        .attr("location")
                        .map(|l| shift_formula(l, &elsewhere))
                        .transpose()
                        .map_err(&refuse)?
                        .flatten()
                    {
                        edits.push(Splice::replace(
                            e.start,
                            e.open_end,
                            e.rebuild_start_tag(&[("location", &to)], &[], e.self_closing),
                        ));
                    }
                }
            }
            if !edits.is_empty() {
                let bytes = sdoc.splice(edits)?;
                self.set_part(&s.part, bytes)?;
            }
        }

        // Defined names (print areas, filters, named ranges).
        let wdoc = &wb.doc;
        let names_ctx = ShiftCtx {
            unqualified: Unqualified::Refuse,
            ..local
        };
        let mut wedits = Vec::new();
        if let Some(names) = wdoc.root.child("definedNames") {
            for d in names.children_named("definedName") {
                if d.self_closing {
                    continue;
                }
                let text = d.text();
                // Only names that refer to this sheet are read closely.
                if !mentions(&text, &name) {
                    continue;
                }
                if let Some(to) = shift_formula(&text, &names_ctx).map_err(&refuse)? {
                    wedits.push(replace_inner(d, &escape_text(&to)));
                }
            }
        }
        if !wedits.is_empty() {
            let bytes = wdoc.splice(wedits)?;
            self.set_part(&wb.main, bytes)?;
        }

        // What cannot be rewritten here may not refer to the moved cells.
        check_dependents(&self.work, &wb, &part, &name, &elsewhere).map_err(&refuse)?;

        // Bookkeeping for the collateral check and the recalculation.
        let moved: BTreeSet<(u32, String)> = self
            .target_cells
            .iter()
            .filter_map(|(sid, at)| {
                if *sid != sheet_id {
                    return Some((*sid, at.clone()));
                }
                let c = CellRef::parse(at).ok()?;
                shift.map_cell(c).map(|c| (*sid, c.to_string()))
            })
            .collect();
        self.target_cells = moved;
        self.sheet_shifts.entry(sheet_id).or_default().push(shift);
        self.drop_calc_chain = true;
        self.formula_changed = true;
        Ok(())
    }

    /// Refuse when the sheet holds a structure this cannot move and the
    /// shift reaches it.
    fn check_sheet_structures(
        &self,
        doc: &Document,
        part: &str,
        shift: &Shift,
    ) -> Result<(), String> {
        let touched_sqref = |sqref: &str| -> Result<bool, String> {
            for r in sqref.split_whitespace() {
                let r = RangeRef::parse(r).map_err(|_| format!("unreadable range {r:?}"))?;
                if shift.range_touched(r) {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        for e in doc.root.elements() {
            let name = e.local_name();
            match name {
                "sheetPr" | "dimension" | "sheetViews" | "sheetFormatPr" | "cols" | "sheetData"
                | "sheetCalcPr" | "sheetProtection" | "printOptions" | "pageMargins"
                | "pageSetup" | "headerFooter" | "legacyDrawingHF" | "picture" | "phoneticPr"
                | "mergeCells" | "hyperlinks" => {}
                "conditionalFormatting" => {
                    if touched_sqref(e.attr("sqref").unwrap_or_default())? {
                        return Err("conditional formatting covers the moved cells".into());
                    }
                }
                "dataValidations" => {
                    for v in e.children_named("dataValidation") {
                        if touched_sqref(v.attr("sqref").unwrap_or_default())? {
                            return Err("a data validation covers the moved cells".into());
                        }
                    }
                }
                "autoFilter" | "sortState" => {
                    if touched_sqref(e.attr("ref").unwrap_or_default())? {
                        return Err(format!("the sheet's {name} covers the moved cells"));
                    }
                }
                "protectedRanges" | "ignoredErrors" => {
                    for v in e.elements() {
                        if touched_sqref(v.attr("sqref").unwrap_or_default())? {
                            return Err(format!("the sheet's {name} cover the moved cells"));
                        }
                    }
                }
                "rowBreaks" | "colBreaks" => {
                    let ours = (name == "rowBreaks") == (shift.axis == Axis::Rows);
                    for b in e.children_named("brk") {
                        // A break's id is the index it follows (zero-based).
                        let id: u32 = b.attr("id").and_then(|v| v.parse().ok()).unwrap_or(0);
                        if ours && shift.touches(id.saturating_add(1)) {
                            return Err("a page break sits in the moved cells".into());
                        }
                    }
                }
                "drawing" => {
                    if let Some(id) = e.attr_prefixed("id") {
                        self.check_drawing(part, id, shift)?;
                    }
                }
                "legacyDrawing" => self.check_comments(part, shift)?,
                "tableParts" => self.check_tables(part, shift)?,
                "extLst" => {
                    let risky = e.descendants().into_iter().any(|d| {
                        matches!(
                            d.local_name(),
                            "sqref"
                                | "f"
                                | "conditionalFormatting"
                                | "dataValidation"
                                | "sparklineGroup"
                                | "slicerList"
                                | "protectedRange"
                                | "ignoredError"
                                | "webExtension"
                                | "timelineRef"
                        )
                    });
                    if risky {
                        return Err("an extension (sparklines, slicers, newer conditional formats or validations) refers to the sheet's cells".into());
                    }
                }
                other => {
                    return Err(format!("the sheet holds {other}, which cannot be moved"));
                }
            }
        }
        // Parts hanging off the sheet.
        for r in self.work.rels_for(part).map_err(|e| e.to_string())? {
            let t = r.rel_type.rsplit('/').next().unwrap_or_default();
            match t {
                "drawing" | "vmlDrawing" | "comments" | "table" | "printerSettings"
                | "hyperlink" | "image" | "threadedComment" => {}
                "pivotTable" => return Err("the sheet holds a pivot table".into()),
                _ => return Err(format!("the sheet links a {t} part, which cannot be moved")),
            }
            if t == "threadedComment" {
                if let Some(d) = self.work.xml_opt(&r.target).map_err(|e| e.to_string())? {
                    for c in d.root.children_named("threadedComment") {
                        if touched_sqref(c.attr("ref").unwrap_or_default())? {
                            return Err("a threaded comment sits in the moved cells".into());
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn check_drawing(&self, part: &str, rel_id: &str, shift: &Shift) -> Result<(), String> {
        let rels = self.work.rels_for(part).map_err(|e| e.to_string())?;
        let Some(r) = rels.iter().find(|r| r.id == rel_id && !r.external) else {
            return Ok(());
        };
        let Some(d) = self.work.xml_opt(&r.target).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        let axis = match shift.axis {
            Axis::Rows => "row",
            Axis::Cols => "col",
        };
        if d.root
            .descendants()
            .into_iter()
            .any(|e| e.attr("textlink").is_some())
        {
            return Err("a shape on the sheet is linked to a cell".into());
        }
        for anchor in d.root.elements() {
            for end in ["from", "to"] {
                if let Some(at) = anchor.child(end).and_then(|f| f.child(axis)) {
                    let k: u32 = at.text().trim().parse().unwrap_or(0);
                    if shift.touches(k.saturating_add(1)) {
                        return Err(
                            "a chart, picture or shape is anchored in the moved cells".into()
                        );
                    }
                }
            }
        }
        Ok(())
    }

    fn check_comments(&self, part: &str, shift: &Shift) -> Result<(), String> {
        let rels = self.work.rels_for(part).map_err(|e| e.to_string())?;
        let Some(r) = rels
            .iter()
            .find(|r| r.rel_type.ends_with("/comments") && !r.external)
        else {
            return Err("the sheet has form controls or VML shapes".into());
        };
        let Some(d) = self.work.xml_opt(&r.target).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        if let Some(list) = d.root.child("commentList") {
            for c in list.children_named("comment") {
                if let Some(at) = c.attr("ref").and_then(|v| RangeRef::parse(v).ok()) {
                    if shift.range_touched(at) {
                        return Err(format!("a comment sits on {at}, in the moved cells"));
                    }
                }
            }
        }
        Ok(())
    }

    fn check_tables(&self, part: &str, shift: &Shift) -> Result<(), String> {
        for r in self.work.rels_for(part).map_err(|e| e.to_string())? {
            if !r.rel_type.ends_with("/table") || r.external {
                continue;
            }
            let Some(t) = self.work.xml_opt(&r.target).map_err(|e| e.to_string())? else {
                continue;
            };
            if let Some(rng) = t.root.attr("ref").and_then(|v| RangeRef::parse(v).ok()) {
                if shift.range_touched(rng) {
                    let n = t.root.attr("displayName").unwrap_or("a table");
                    return Err(format!("the table {n} covers the moved cells"));
                }
            }
        }
        Ok(())
    }
}

/// Whether text names a sheet as `Name!` or `'Name'!` (any case).
///
/// Either end of a 3D span counts: `Jan:Mar!B5` and `'Jan 24:Mar 24'!B5`
/// name `Jan` and `Mar` alike.
pub(super) fn mentions(text: &str, sheet: &str) -> bool {
    let t = text.to_lowercase();
    let s = sheet.to_lowercase();
    let q = s.replace('\'', "''");
    if t.contains(&format!("{s}!"))
        || t.contains(&format!("'{q}'!"))
        || t.contains(&format!("'{q}:"))
        || t.contains(&format!(":{q}'!"))
    {
        return true;
    }
    // `Name:Other!`: the span's first sheet, unquoted.
    let start = format!("{s}:");
    let unquoted = |c: char| c.is_alphanumeric() || c == '_' || c == '.';
    t.match_indices(&start).any(|(at, m)| {
        let before_ok = t[..at].chars().next_back().is_none_or(|c| !unquoted(c));
        let rest = &t[at + m.len()..];
        let end = rest.find(|c: char| !unquoted(c)).unwrap_or(rest.len());
        before_ok && end > 0 && rest[end..].starts_with('!')
    })
}

/// [`mentions`] over a part's raw XML: character references are decoded
/// first, so `'P&amp;L'!B5` names `P&L`.
pub(crate) fn mentions_raw(xml: &[u8], sheet: &str) -> bool {
    let text = String::from_utf8_lossy(xml);
    if !text.contains('&') {
        return mentions(&text, sheet);
    }
    mentions(&unescape_refs(&text), sheet)
}

/// Decode XML's predefined entities and numeric character references,
/// leaving anything else as written.
fn unescape_refs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(k) = rest.find('&') {
        out.push_str(&rest[..k]);
        rest = &rest[k..];
        // Bytes, not a str slice: a window ending inside a multibyte
        // character must still find the `;` (ASCII, so a char boundary).
        let window = &rest.as_bytes()[1..rest.len().min(12)];
        let decoded = window.iter().position(|&b| b == b';').and_then(|e| {
            let name = &rest[1..1 + e];
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                _ => {
                    let n = if let Some(h) =
                        name.strip_prefix("#x").or_else(|| name.strip_prefix("#X"))
                    {
                        u32::from_str_radix(h, 16).ok()
                    } else {
                        name.strip_prefix('#').and_then(|d| d.parse().ok())
                    };
                    char::from_u32(n?)?
                }
            };
            Some((c, e + 2))
        });
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// A conditional format's or validation's formula: relative references are
/// relative to its range's corner, so one that moves is refused rather than
/// rewritten (cells on either side of the shift would read differently).
fn shift_validation_formula(text: &str, ctx: &ShiftCtx) -> Result<Option<String>, String> {
    let moved = shift_formula(text, ctx)?;
    if moved.is_some() {
        let relative = crate::shift::refs_on_sheet(text, ctx)?
            .iter()
            .any(|r| matches!(r.lo, Some((_, false))) || matches!(r.hi, Some((_, false))));
        if relative {
            return Err(
                "a conditional format or validation formula has relative references to the moved cells"
                    .into(),
            );
        }
    }
    Ok(moved)
}

/// The sheet's own rows and cells: positions, formulas and formula ranges.
fn shift_sheet_data(doc: &Document, ctx: &ShiftCtx, edits: &mut Vec<Splice>) -> Result<(), String> {
    let shift = ctx.shift;
    let Some(data) = doc.root.child("sheetData") else {
        return Ok(());
    };
    check_shared_groups(doc, ctx)?;
    check_multi_cell_formulas(data, &shift)?;
    let last = shift.at.saturating_add(shift.count).saturating_sub(1);
    for row in data.children_named("row") {
        let rn: u32 = row
            .attr("r")
            .and_then(|v| v.parse().ok())
            .ok_or("the sheet has rows without positions")?;
        if row.children_named("c").any(|c| c.attr("r").is_none()) {
            return Err("the sheet has cells without positions".into());
        }
        if shift.axis == Axis::Rows {
            if shift.delete && (shift.at..=last).contains(&rn) {
                edits.push(Splice::replace(row.start, row.end, ""));
                continue;
            }
            let to = shift
                .map(rn)
                .ok_or("cells would be pushed off the bottom of the sheet")?;
            if to != rn {
                edits.push(Splice::replace(
                    row.start,
                    row.open_end,
                    row.rebuild_start_tag(&[("r", &to.to_string())], &[], row.self_closing),
                ));
            }
        } else if row.attr("spans").is_some() {
            edits.push(Splice::replace(
                row.start,
                row.open_end,
                row.rebuild_start_tag(&[], &["spans"], row.self_closing),
            ));
        }
        for c in row.children_named("c") {
            let at = c
                .attr("r")
                .and_then(|v| CellRef::parse(v).ok())
                .ok_or("a cell position is unreadable")?;
            let to = match shift.map_cell(at) {
                Some(to) => to,
                None if shift.delete => {
                    edits.push(Splice::replace(c.start, c.end, ""));
                    continue;
                }
                None => return Err("cells would be pushed off the edge of the sheet".into()),
            };
            if to != at {
                edits.push(Splice::replace(
                    c.start,
                    c.open_end,
                    c.rebuild_start_tag(&[("r", &to.to_string())], &[], c.self_closing),
                ));
            }
            let Some(f) = c.child("f") else {
                continue;
            };
            let kind = f.attr("t").unwrap_or("normal");
            if kind == "dataTable" {
                return Err("the sheet holds a data table".into());
            }
            let mut set: Vec<(&str, String)> = Vec::new();
            if let Some(r) = f.attr("ref").and_then(|v| RangeRef::parse(v).ok()) {
                let (lo, hi) = (shift.of(r.start), shift.of(r.end));
                if kind == "array" && lo < shift.at && hi >= shift.at {
                    return Err(format!("the array formula over {r} would be split"));
                }
                if let Some(to) = shift.map_range(r)? {
                    if to != r {
                        set.push(("ref", crate::shift::range_text(to)));
                    }
                }
            }
            if !set.is_empty() {
                let set: Vec<(&str, &str)> = set.iter().map(|(a, b)| (*a, b.as_str())).collect();
                edits.push(Splice::replace(
                    f.start,
                    f.open_end,
                    f.rebuild_start_tag(&set, &[], f.self_closing),
                ));
            }
            if !f.self_closing {
                if let Some(t) = shift_formula(&f.text(), ctx)? {
                    edits.push(replace_inner(f, &escape_text(&t)));
                }
            }
        }
    }
    Ok(())
}

/// Array formulas (dynamic-array spills among them) and data tables span
/// cells that carry no formula of their own: checked before any row or cell
/// is removed, so a deleted anchor can never leave its block behind as
/// stale values. A data table is always refused; an array formula moves
/// only whole (wholly deleted, or wholly on one side of the shift).
fn check_multi_cell_formulas(data: &Element, shift: &Shift) -> Result<(), String> {
    let last = shift.at.saturating_add(shift.count).saturating_sub(1);
    for row in data.children_named("row") {
        for c in row.children_named("c") {
            let Some(f) = c.child("f") else {
                continue;
            };
            match f.attr("t") {
                Some("dataTable") => return Err("the sheet holds a data table".into()),
                Some("array") => {}
                _ => continue,
            }
            let r = match f.attr("ref").map(RangeRef::parse) {
                Some(Ok(r)) => r,
                // A one-cell array formula with no range of its own.
                None => continue,
                Some(Err(_)) => return Err("an array formula's range is unreadable".into()),
            };
            let (lo, hi) = (shift.of(r.start), shift.of(r.end));
            let whole = if shift.delete {
                hi < shift.at || lo > last || (lo >= shift.at && hi <= last)
            } else {
                hi < shift.at || lo >= shift.at
            };
            if !whole {
                return Err(format!("the array formula over {r} would be split"));
            }
        }
    }
    Ok(())
}

/// Shared formulas carry one text for a block of cells: refuse a shift that
/// would move some of the block's cells, or some of the cells its relative
/// references reach, but not others.
fn check_shared_groups(doc: &Document, ctx: &ShiftCtx) -> Result<(), String> {
    let shift = ctx.shift;
    let Some(data) = doc.root.child("sheetData") else {
        return Ok(());
    };
    let last = shift.at.saturating_add(shift.count).saturating_sub(1);
    // Whether the span lo..=hi lies wholly on one side of the shift.
    let one_side = |lo: u32, hi: u32| -> bool {
        if shift.delete {
            hi < shift.at || lo > last || (lo >= shift.at && hi <= last)
        } else {
            hi < shift.at || lo >= shift.at
        }
    };
    for row in data.children_named("row") {
        for c in row.children_named("c") {
            let Some(f) = c.child("f") else {
                continue;
            };
            if f.attr("t") != Some("shared") {
                continue;
            }
            let Some(r) = f.attr("ref").and_then(|v| RangeRef::parse(v).ok()) else {
                continue;
            };
            let (glo, ghi) = (shift.of(r.start), shift.of(r.end));
            if ctx.unqualified == Unqualified::Local && !one_side(glo, ghi) {
                return Err(format!("the shared formula over {r} would be split"));
            }
            let h = ghi - glo;
            if f.self_closing {
                continue;
            }
            for found in crate::shift::refs_on_sheet(&f.text(), ctx)? {
                for (k, abs) in [found.lo, found.hi].into_iter().flatten() {
                    let reach = if abs { k } else { k.saturating_add(h) };
                    if !one_side(k, reach) {
                        return Err(format!(
                            "the shared formula over {r} reaches cells on both sides of the change"
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

/// `<cols>`: widths and styles of moved columns.
fn shift_cols(cols: &Element, shift: &Shift, edits: &mut Vec<Splice>) -> Result<(), String> {
    let mut kept = 0usize;
    let mut col_edits = Vec::new();
    for c in cols.children_named("col") {
        let (Some(min), Some(max)) = (
            c.attr("min").and_then(|v| v.parse::<u32>().ok()),
            c.attr("max").and_then(|v| v.parse::<u32>().ok()),
        ) else {
            return Err("a column definition is unreadable".into());
        };
        match shift.map_span(min, max) {
            crate::shift::Span::Deleted => col_edits.push(Splice::replace(c.start, c.end, "")),
            // Formatting past the last column falls off, as in Excel.
            crate::shift::Span::Overflow => {
                // Columns left of the insert keep their place; those pushed
                // past the last column fall off.
                let a = if min < shift.at {
                    min
                } else {
                    min.saturating_add(shift.count)
                };
                if a > shift.grid_end() {
                    col_edits.push(Splice::replace(c.start, c.end, ""));
                } else {
                    kept += 1;
                    let b = shift.grid_end();
                    col_edits.push(Splice::replace(
                        c.start,
                        c.open_end,
                        c.rebuild_start_tag(
                            &[("min", &a.to_string()), ("max", &b.to_string())],
                            &[],
                            c.self_closing,
                        ),
                    ));
                }
            }
            crate::shift::Span::To(a, b) => {
                kept += 1;
                if (a, b) != (min, max) {
                    col_edits.push(Splice::replace(
                        c.start,
                        c.open_end,
                        c.rebuild_start_tag(
                            &[("min", &a.to_string()), ("max", &b.to_string())],
                            &[],
                            c.self_closing,
                        ),
                    ));
                }
            }
        }
    }
    if kept == 0 {
        // `<cols>` must hold at least one column.
        edits.push(Splice::replace(cols.start, cols.end, ""));
    } else {
        edits.extend(col_edits);
    }
    Ok(())
}

/// Charts, pivot caches, tables, controls, drawings, VML and macro sheets
/// elsewhere in the workbook may not refer to the moved cells: they are not
/// rewritten here.
fn check_dependents(
    pkg: &OfficePackage,
    wb: &xlsx::Workbook,
    sheet_part: &str,
    name: &str,
    ctx: &ShiftCtx,
) -> Result<(), String> {
    let names: Vec<String> = pkg.part_names().map(str::to_string).collect();
    for part in names {
        let lower = part.to_ascii_lowercase();
        if wb.sheets.iter().any(|s| s.part.eq_ignore_ascii_case(&part)) || part == sheet_part {
            continue;
        }
        let is_macro = lower.starts_with("xl/macrosheets/")
            || lower.starts_with("xl/internationalmacrosheets/");
        if lower.ends_with(".vml") || is_macro {
            if let Some(data) = pkg.part(&part) {
                if mentions_raw(data, name) {
                    return Err(format!(
                        "{part} refers to the sheet and cannot be rewritten"
                    ));
                }
            }
            continue;
        }
        if !lower.ends_with(".xml") {
            continue;
        }
        let is_chart = lower.contains("/charts/");
        let is_table = lower.starts_with("xl/tables/");
        let is_ctrl = lower.starts_with("xl/ctrlprops/");
        let is_drawing = lower.starts_with("xl/drawings/");
        let is_pivot = lower.contains("/pivotcache/");
        if !(is_chart || is_table || is_ctrl || is_drawing || is_pivot) {
            continue;
        }
        let Some(data) = pkg.part(&part) else {
            continue;
        };
        if !mentions_raw(data, name) && !is_pivot {
            continue;
        }
        let doc = pkg.xml(&part).map_err(|e| e.to_string())?;
        let moved =
            |text: &str| -> Result<bool, String> { Ok(shift_formula(text, ctx)?.is_some()) };
        for e in doc.root.descendants() {
            let text_formula = match e.local_name() {
                "f" => is_chart,
                "calculatedColumnFormula" | "totalsRowFormula" => is_table,
                _ => false,
            };
            if text_formula && !e.self_closing && moved(&e.text())? {
                let what = if is_chart {
                    "a chart"
                } else {
                    "a table formula"
                };
                return Err(format!("{what} ({part}) refers to the moved cells"));
            }
            for a in ["fmlaLink", "fmlaRange", "fmlaTxbx", "fmlaGroup", "textlink"] {
                if let Some(v) = e.attr(a) {
                    if moved(v)? {
                        return Err(format!(
                            "a control or shape ({part}) refers to the moved cells"
                        ));
                    }
                }
            }
            if is_pivot
                && e.local_name() == "worksheetSource"
                && e.attr("sheet")
                    .is_some_and(|s| s.to_lowercase() == name.to_lowercase())
            {
                let touched = e
                    .attr("ref")
                    .and_then(|v| RangeRef::parse(v).ok())
                    .is_none_or(|r| ctx.shift.range_touched(r));
                if touched {
                    return Err("a pivot table's source covers the moved cells".into());
                }
            }
        }
    }
    Ok(())
}

/// The default namespace an element declares.
fn default_ns(e: &Element) -> Option<String> {
    if let Some(p) = e.prefix() {
        return e
            .attrs
            .iter()
            .find(|a| a.name == format!("xmlns:{p}"))
            .map(|a| a.value().to_string());
    }
    e.attr("xmlns").map(str::to_string)
}

// ---------------------------------------------------------------------------

/// The style sheet's collections and what an operation appends to them.
struct StyleBook {
    /// `numFmtId` by format code (custom formats).
    custom_formats: BTreeMap<String, u32>,
    /// The next free custom format id; `None` once the ids run out.
    next_format: Option<u32>,
    fonts: Vec<String>,
    fills: Vec<String>,
    borders: Vec<String>,
    xfs: Vec<String>,
    font_count: usize,
    fill_count: usize,
    border_count: usize,
    xf_count: usize,
    new_formats: Vec<(u32, String)>,
    prefix: Option<String>,
}

impl StyleBook {
    fn read(i: usize, sdoc: &Document) -> Result<Self, PatchError> {
        let src = &sdoc.src;
        let root = &sdoc.root;
        let outer = |name: &str, item: &str| -> Vec<String> {
            root.child(name)
                .map(|c| {
                    c.children_named(item)
                        .map(|e| e.outer(src).to_string())
                        .collect()
                })
                .unwrap_or_default()
        };
        let xfs = outer("cellXfs", "xf");
        if xfs.is_empty() {
            return Err(unsupported(i, "the style sheet has no cell formats"));
        }
        let fonts = outer("fonts", "font");
        let fills = outer("fills", "fill");
        let borders = outer("borders", "border");
        let mut custom_formats = BTreeMap::new();
        let mut next_format = Some(164u32);
        if let Some(fmts) = root.child("numFmts") {
            for f in fmts.children_named("numFmt") {
                if let (Some(id), Some(code)) = (
                    f.attr("numFmtId").and_then(|v| v.parse::<u32>().ok()),
                    f.attr("formatCode"),
                ) {
                    custom_formats.entry(code.to_string()).or_insert(id);
                    // An id read from the file: never wrap past the end.
                    next_format = next_format.zip(id.checked_add(1)).map(|(a, b)| a.max(b));
                }
            }
        }
        Ok(StyleBook {
            custom_formats,
            next_format,
            font_count: fonts.len(),
            fill_count: fills.len(),
            border_count: borders.len(),
            xf_count: xfs.len(),
            fonts,
            fills,
            borders,
            xfs,
            new_formats: Vec::new(),
            prefix: root.prefix().map(str::to_string),
        })
    }

    fn q(&self, name: &str) -> String {
        match &self.prefix {
            Some(p) => format!("{p}:{name}"),
            None => name.to_string(),
        }
    }

    /// Index of an equal entry, else append it.
    fn intern(list: &mut Vec<String>, xml: String) -> u32 {
        if let Some(k) = list.iter().position(|x| *x == xml) {
            return k as u32;
        }
        list.push(xml);
        (list.len() - 1) as u32
    }

    fn format_id(&mut self, i: usize, code: &str) -> Result<u32, PatchError> {
        if let Some((id, _)) = BUILTIN_FORMATS.iter().find(|(_, c)| *c == code) {
            return Ok(*id);
        }
        if let Some(id) = self.custom_formats.get(code) {
            return Ok(*id);
        }
        let id = self
            .next_format
            .ok_or_else(|| unsupported(i, "the style sheet has no free number format id"))?;
        self.next_format = id.checked_add(1);
        self.custom_formats.insert(code.to_string(), id);
        self.new_formats.push((id, code.to_string()));
        Ok(id)
    }

    /// The cell format that is `old` with the style applied.
    fn derive(
        &mut self,
        i: usize,
        old: u32,
        style: &CellStyle,
        font_color: Option<&str>,
        fill: Option<&Option<String>>,
        border: Option<&BorderPlan>,
    ) -> Result<u32, PatchError> {
        let xf_xml = self.xfs.get(old as usize).cloned().ok_or_else(|| {
            unsupported(i, format!("a cell uses style {old}, which does not exist"))
        })?;
        let xf_doc = crate::xml::parse(
            "xf",
            xf_xml.as_bytes(),
            crate::PackageLimits::default().bounds(),
        )?;
        let xf = &xf_doc.root;
        let mut set: Vec<(&str, String)> = Vec::new();

        let font_change = style.bold.is_some()
            || style.italic.is_some()
            || style.underline.is_some()
            || style.strike.is_some()
            || style.font_family.is_some()
            || style.font_size.is_some()
            || font_color.is_some();
        if font_change {
            let font_id: usize = xf.attr("fontId").and_then(|v| v.parse().ok()).unwrap_or(0);
            let base = self.fonts.get(font_id).cloned().ok_or_else(|| {
                unsupported(i, format!("style {old} uses a font the style sheet lacks"))
            })?;
            let fdoc = crate::xml::parse(
                "font",
                base.as_bytes(),
                crate::PackageLimits::default().bounds(),
            )?;
            let f = &fdoc.root;
            let mut remove = Vec::new();
            let mut add: Vec<(&str, String)> = Vec::new();
            let toggle = |on: Option<bool>,
                          name: &'static str,
                          remove: &mut Vec<&'static str>,
                          add: &mut Vec<(&'static str, String)>| {
                if let Some(on) = on {
                    remove.push(name);
                    if on {
                        add.push((name, format!("<{}/>", f.qualify(name))));
                    }
                }
            };
            toggle(style.bold, "b", &mut remove, &mut add);
            toggle(style.italic, "i", &mut remove, &mut add);
            toggle(style.underline, "u", &mut remove, &mut add);
            toggle(style.strike, "strike", &mut remove, &mut add);
            if let Some(c) = font_color {
                remove.push("color");
                add.push(("color", format!("<{} rgb=\"FF{c}\"/>", f.qualify("color"))));
            }
            if let Some(pt) = style.font_size {
                remove.push("sz");
                add.push((
                    "sz",
                    format!("<{} val=\"{}\"/>", f.qualify("sz"), format_number(pt)),
                ));
            }
            if let Some(name) = &style.font_family {
                // A theme font (`scheme`) would win over the name.
                remove.extend(["name", "scheme"]);
                add.push((
                    "name",
                    format!(
                        "<{} val=\"{}\"/>",
                        f.qualify("name"),
                        escape_attr(name.trim())
                    ),
                ));
            }
            let xml = rebuild_children(f, &fdoc.src, &FONT_ORDER, &remove, add);
            let id = Self::intern(&mut self.fonts, xml);
            set.push(("fontId", id.to_string()));
            set.push(("applyFont", "1".into()));
        }
        if let Some(fill) = fill {
            let id = match fill {
                None => 0,
                Some(c) => {
                    let (fill, pattern, fg, bg) = (
                        self.q("fill"),
                        self.q("patternFill"),
                        self.q("fgColor"),
                        self.q("bgColor"),
                    );
                    let xml = format!(
                        "<{fill}><{pattern} patternType=\"solid\"><{fg} rgb=\"FF{c}\"/><{bg} indexed=\"64\"/></{pattern}></{fill}>"
                    );
                    Self::intern(&mut self.fills, xml)
                }
            };
            set.push(("fillId", id.to_string()));
            set.push(("applyFill", "1".into()));
        }
        if let Some(plan) = border {
            let border_id: usize = xf
                .attr("borderId")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let base = self.borders.get(border_id).cloned().ok_or_else(|| {
                unsupported(
                    i,
                    format!("style {old} uses a border the style sheet lacks"),
                )
            })?;
            let bdoc = crate::xml::parse(
                "border",
                base.as_bytes(),
                crate::PackageLimits::default().bounds(),
            )?;
            let b = &bdoc.root;
            let mut remove: Vec<&str> = Vec::new();
            let mut add: Vec<(&str, String)> = Vec::new();
            for (edge, line) in plan {
                // `start`/`end` are the newer names of `left`/`right`.
                remove.push(edge);
                match *edge {
                    "left" => remove.push("start"),
                    "right" => remove.push("end"),
                    _ => {}
                }
                let tag = b.qualify(edge);
                add.push((
                    edge,
                    match line {
                        None => format!("<{tag}/>"),
                        Some((kind, None)) => format!("<{tag} style=\"{kind}\"/>"),
                        Some((kind, Some(c))) => format!(
                            "<{tag} style=\"{kind}\"><{} rgb=\"FF{c}\"/></{tag}>",
                            b.qualify("color")
                        ),
                    },
                ));
            }
            let xml = rebuild_children(b, &bdoc.src, &BORDER_ORDER, &remove, add);
            let id = Self::intern(&mut self.borders, xml);
            set.push(("borderId", id.to_string()));
            set.push(("applyBorder", "1".into()));
        }
        if let Some(code) = &style.number_format {
            let id = self.format_id(i, code)?;
            set.push(("numFmtId", id.to_string()));
            set.push(("applyNumberFormat", "1".into()));
        }
        let align_change =
            style.horizontal.is_some() || style.vertical.is_some() || style.wrap_text.is_some();
        let mut body_remove: Vec<&str> = Vec::new();
        let mut body_add: Vec<(&str, String)> = Vec::new();
        if align_change {
            let mut attrs: Vec<(String, String)> = xf
                .child("alignment")
                .map(|a| {
                    a.attrs
                        .iter()
                        .map(|x| (x.name.clone(), x.raw.clone()))
                        .collect()
                })
                .unwrap_or_default();
            let mut put = |name: &str, v: String| {
                attrs.retain(|(n, _)| n != name);
                attrs.push((name.to_string(), v));
            };
            if let Some(h) = style.horizontal {
                put(
                    "horizontal",
                    match h {
                        HorizontalAlignment::General => "general",
                        HorizontalAlignment::Left => "left",
                        HorizontalAlignment::Center => "center",
                        HorizontalAlignment::Right => "right",
                        HorizontalAlignment::Justify => "justify",
                    }
                    .into(),
                );
            }
            if let Some(v) = style.vertical {
                put(
                    "vertical",
                    match v {
                        VerticalAlignment::Top => "top",
                        VerticalAlignment::Center => "center",
                        VerticalAlignment::Bottom => "bottom",
                    }
                    .into(),
                );
            }
            if let Some(w) = style.wrap_text {
                put("wrapText", if w { "1" } else { "0" }.into());
            }
            // Raw values keep their escapes; one holding `"` came from a
            // single-quoted attribute and stays single-quoted.
            let attrs: String = attrs
                .iter()
                .map(|(n, v)| {
                    if v.contains('"') {
                        format!(" {n}='{v}'")
                    } else {
                        format!(" {n}=\"{v}\"")
                    }
                })
                .collect();
            body_remove.push("alignment");
            body_add.push((
                "alignment",
                format!("<{}{attrs}/>", xf.qualify("alignment")),
            ));
            set.push(("applyAlignment", "1".into()));
        }
        let set_ref: Vec<(&str, &str)> = set.iter().map(|(a, b)| (*a, b.as_str())).collect();
        // With new attributes, re-parse so the children are kept.
        let rebuilt = if set_ref.is_empty() {
            None
        } else {
            let open = xf.rebuild_start_tag(&set_ref, &[], false);
            let inner = if xf.self_closing {
                String::new()
            } else {
                xf_doc.src[xf.open_end..xf.close_start].to_string()
            };
            let text = format!("{open}{inner}</{}>", xf.name);
            Some(crate::xml::parse(
                "xf",
                text.as_bytes(),
                crate::PackageLimits::default().bounds(),
            )?)
        };
        let (base, src_for) = match &rebuilt {
            Some(d) => (&d.root, &d.src),
            None => (xf, &xf_doc.src),
        };
        let xml = rebuild_children(
            base,
            src_for,
            &["alignment", "protection", "extLst"],
            &body_remove,
            body_add,
        );
        Ok(Self::intern(&mut self.xfs, xml))
    }

    /// The style sheet with the appended entries, or `None` when nothing
    /// was added.
    fn finish(&self, i: usize, sdoc: &Document) -> Result<Option<Vec<u8>>, PatchError> {
        let root = &sdoc.root;
        let mut edits = Vec::new();
        let append = |name: &str, list: &[String], had: usize, edits: &mut Vec<Splice>| {
            if list.len() == had {
                return;
            }
            let Some(c) = root.child(name) else {
                return;
            };
            let extra: String = list[had..].concat();
            let count = list.len().to_string();
            if c.self_closing {
                edits.push(Splice::replace(
                    c.start,
                    c.end,
                    format!(
                        "{}{extra}</{}>",
                        c.rebuild_start_tag(&[("count", &count)], &[], false),
                        c.name
                    ),
                ));
            } else {
                edits.push(Splice::replace(
                    c.start,
                    c.open_end,
                    c.rebuild_start_tag(&[("count", &count)], &[], false),
                ));
                edits.push(Splice::insert(c.close_start, extra));
            }
        };
        append("fonts", &self.fonts, self.font_count, &mut edits);
        append("cellXfs", &self.xfs, self.xf_count, &mut edits);
        if self.fills.len() != self.fill_count {
            if root.child("fills").is_none() {
                return Err(unsupported(i, "the style sheet has no fills"));
            }
            append("fills", &self.fills, self.fill_count, &mut edits);
        }
        if self.borders.len() != self.border_count {
            if root.child("borders").is_none() {
                return Err(unsupported(i, "the style sheet has no borders"));
            }
            append("borders", &self.borders, self.border_count, &mut edits);
        }
        if !self.new_formats.is_empty() {
            let items: String = self
                .new_formats
                .iter()
                .map(|(id, code)| {
                    format!(
                        "<{} numFmtId=\"{id}\" formatCode=\"{}\"/>",
                        self.q("numFmt"),
                        escape_attr(code)
                    )
                })
                .collect();
            match root.child("numFmts") {
                Some(f) => {
                    let n = f.children_named("numFmt").count() + self.new_formats.len();
                    let n = n.to_string();
                    if f.self_closing {
                        edits.push(Splice::replace(
                            f.start,
                            f.end,
                            format!(
                                "{}{items}</{}>",
                                f.rebuild_start_tag(&[("count", &n)], &[], false),
                                f.name
                            ),
                        ));
                    } else {
                        edits.push(Splice::replace(
                            f.start,
                            f.open_end,
                            f.rebuild_start_tag(&[("count", &n)], &[], false),
                        ));
                        edits.push(Splice::insert(f.close_start, items));
                    }
                }
                None => {
                    let rank = |n: &str| STYLE_SHEET_ORDER.iter().position(|o| *o == n);
                    let at = root
                        .elements()
                        .find(|e| rank(e.local_name()).is_some_and(|r| r > 0))
                        .map_or(root.close_start, |e| e.start);
                    edits.push(Splice::insert(
                        at,
                        format!(
                            "<{} count=\"{}\">{items}</{}>",
                            self.q("numFmts"),
                            self.new_formats.len(),
                            self.q("numFmts")
                        ),
                    ));
                }
            }
        }
        if edits.is_empty() {
            return Ok(None);
        }
        Ok(Some(sdoc.splice(edits)?))
    }
}

/// The edges a border style sets, validated.
fn border_plan(i: usize, b: &super::CellBorderStyle) -> Result<BorderPlan, PatchError> {
    let color = b
        .color
        .as_deref()
        .map(|c| util::color(i, "border color", c))
        .transpose()?;
    let kind = match b.style.unwrap_or(BorderLineStyle::Thin) {
        BorderLineStyle::Thin => Some("thin"),
        BorderLineStyle::Medium => Some("medium"),
        BorderLineStyle::Dashed => Some("dashed"),
        BorderLineStyle::None => None,
    };
    let edges = [
        ("top", b.top),
        ("bottom", b.bottom),
        ("left", b.left),
        ("right", b.right),
    ];
    let picked = edges.iter().any(|(_, on)| on.is_some());
    Ok(edges
        .into_iter()
        .filter_map(|(edge, on)| {
            let draw = if picked { on? } else { true };
            let line = (draw && kind.is_some()).then(|| (kind.unwrap_or("thin"), color.clone()));
            Some((edge, line))
        })
        .collect())
}

/// A cell as refusals name it: `'Sheet name'!B4` (a quote in the name doubled), so a caller that wrote to
/// several sheets knows which cell was refused.
fn sheet_cell(sheet: &str, at: CellRef) -> String {
    format!("'{}'!{at}", sheet.replace('\'', "''"))
}

/// The splices that make formula cell `c` cache `value` (`None`: it already
/// does). Refuses a cell with no formula, and cells whose value lives
/// elsewhere (rich values, inline strings, data tables).
fn cache_splices(
    i: usize,
    c: &Element,
    at: CellRef,
    here: &str,
    value: &CellValue,
) -> Result<Option<Vec<Splice>>, PatchError> {
    let Some(f) = c.child("f") else {
        return Err(precondition(i, format!("{here} is not a formula cell")));
    };
    if f.attr("t") == Some("dataTable") {
        return Err(unsupported(i, format!("{here} anchors a data table")));
    }
    if c.attr("vm").is_some() {
        return Err(unsupported(i, format!("{here} holds a rich value")));
    }
    if c.child("is").is_some() {
        return Err(unsupported(i, format!("{here} holds an inline string")));
    }
    let current = xlsx::parse_cell(c, at, &[]);
    // A shared-string cache (`t="s"`) reads as empty without the table:
    // compare it only by rewriting, never assume it matches.
    let shared_cache = c.attr("t") == Some("s");
    if !shared_cache && same_cache(&current.value, value) {
        return Ok(None);
    }
    let (t, text): (Option<&str>, Option<String>) = match value {
        CellValue::Empty => (None, None),
        CellValue::Number(n) => (None, Some(format_number(*n))),
        CellValue::Text(s) => (Some("str"), Some(s.clone())),
        CellValue::Bool(b) => (Some("b"), Some(if *b { "1" } else { "0" }.to_string())),
        CellValue::Error(e) => (Some("e"), Some(e.clone())),
    };
    let mut edits = Vec::new();
    let cur_t = c.attr("t");
    let t_ok = match t {
        None => matches!(cur_t, None | Some("n")),
        Some(t) => cur_t == Some(t),
    };
    if !t_ok {
        let tag = match t {
            Some(t) => c.rebuild_start_tag(&[("t", t)], &[], false),
            None => c.rebuild_start_tag(&[], &["t"], false),
        };
        edits.push(Splice::replace(c.start, c.open_end, tag));
    }
    let v_xml = text.map(|s| format!("<{0}>{1}</{0}>", c.qualify("v"), escape_text(&s)));
    match (c.child("v"), v_xml) {
        (Some(v), new) => edits.push(Splice::replace(v.start, v.end, new.unwrap_or_default())),
        (None, Some(new)) => edits.push(Splice::insert(f.end, new)),
        (None, None) => {}
    }
    Ok(Some(edits))
}

/// Whether a stored cache already holds `want`: the same kind of value,
/// numbers equal to within decimal round-trip noise.
fn same_cache(have: &CellValue, want: &CellValue) -> bool {
    match (have, want) {
        (CellValue::Empty, CellValue::Empty) => true,
        (CellValue::Number(_), CellValue::Number(_)) => values_match(want, have),
        (CellValue::Text(a), CellValue::Text(b)) => a == b,
        (CellValue::Bool(a), CellValue::Bool(b)) => a == b,
        (CellValue::Error(a), CellValue::Error(b)) => a == b,
        _ => false,
    }
}
