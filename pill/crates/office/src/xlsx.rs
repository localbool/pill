//! Workbook inspector, typed range reader and formula error audit.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::a1::{CellRef, RangeRef};
use crate::package::{OfficeKind, OfficePackage, Relationship};
use crate::xml::{Document, Element};
use crate::OfficeError;

/// Which sheet: by its stable `sheetId`, by name (case-insensitive, as Excel
/// compares them), or by zero-based position in the workbook.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetSelector {
    Id(u32),
    Name(String),
    Index(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetState {
    Visible,
    Hidden,
    VeryHidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetKind {
    Worksheet,
    Chartsheet,
    Dialogsheet,
    Macrosheet,
}

/// A cell's value as stored (for a formula cell, its cached result).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum CellValue {
    Empty,
    Number(f64),
    Text(String),
    Bool(bool),
    Error(String),
}

/// The formula error values Excel writes.
pub const FORMULA_ERRORS: [&str; 16] = [
    "#NULL!",
    "#DIV/0!",
    "#VALUE!",
    "#REF!",
    "#NAME?",
    "#NUM!",
    "#N/A",
    "#GETTING_DATA",
    "#SPILL!",
    "#CALC!",
    "#FIELD!",
    "#BLOCKED!",
    "#CONNECT!",
    "#BUSY!",
    "#UNKNOWN!",
    "#PYTHON!",
];

/// Most cells one `read_range` returns, whatever `max_cells` asks for.
pub const MAX_READ_CELLS: usize = 100_000;

pub(crate) fn is_formula_error(s: &str) -> bool {
    FORMULA_ERRORS.contains(&s)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CellSnapshot {
    pub address: String,
    pub row: u32,
    pub col: u32,
    pub value: CellValue,
    /// Formula text without the leading `=`. `None` for a cell that only
    /// follows a shared formula (see `shared_formula`).
    pub formula: Option<String>,
    /// Shared-formula group (`si`) when the cell's formula is shared.
    pub shared_formula: Option<u32>,
    pub style_index: Option<u32>,
    /// The cell's number format code when it is not General.
    pub number_format: Option<String>,
}

/// A cell style's look as the style sheet holds it. Colors are `RRGGBB`
/// when written as RGB (theme and indexed colors are left out).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CellFormat {
    #[serde(default, skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub underline: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub strike: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub horizontal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertical: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub wrap_text: bool,
    #[serde(default, skip_serializing_if = "CellBorders::is_empty")]
    pub border: CellBorders,
}

/// The drawn edges of a cell's border.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CellBorders {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top: Option<BorderEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom: Option<BorderEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<BorderEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<BorderEdge>,
}

impl CellBorders {
    pub fn is_empty(&self) -> bool {
        *self == CellBorders::default()
    }
}

/// One drawn edge: its line style (`thin`, `medium`, `dashed`, …) and
/// `RRGGBB` color when it has one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BorderEdge {
    pub style: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

pub(crate) fn is_false(b: &bool) -> bool {
    !*b
}

/// Frozen rows and columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FreezePanes {
    pub rows: u32,
    pub cols: u32,
}

/// A span of columns with a width of its own, in characters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColumnWidth {
    pub min: u32,
    pub max: u32,
    pub width: f64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
}

/// A row with a height of its own, in points.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RowHeight {
    pub row: u32,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FormulaErrorCell {
    pub address: String,
    pub error: String,
    pub formula: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DefinedName {
    pub name: String,
    pub refers_to: String,
    /// Zero-based sheet position when the name is local to a sheet.
    pub local_sheet_id: Option<u32>,
    pub hidden: bool,
    /// The definition holds `#REF!`: a reference to something deleted.
    pub is_broken: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableInfo {
    pub name: String,
    pub display_name: String,
    pub range: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SheetSummary {
    pub sheet_id: u32,
    pub rel_id: String,
    pub name: String,
    pub index: usize,
    pub kind: SheetKind,
    pub part_path: String,
    pub state: SheetState,
    /// The `<dimension>` the file declares, as written.
    pub dimension: Option<String>,
    /// The range actually spanned by cells holding a value or formula.
    pub used_range: Option<String>,
    pub row_count: u32,
    pub col_count: u32,
    pub cell_count: usize,
    pub merged_ranges: Vec<String>,
    pub formula_count: usize,
    pub error_cells: Vec<FormulaErrorCell>,
    pub error_cells_truncated: bool,
    pub tables: Vec<TableInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeze_panes: Option<FreezePanes>,
    /// Columns with a width of their own (at most [`MAX_LAYOUT_ENTRIES`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub col_widths: Vec<ColumnWidth>,
    /// Rows with a custom height (at most [`MAX_LAYOUT_ENTRIES`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub row_heights: Vec<RowHeight>,
}

/// Most column widths and row heights a sheet summary lists.
pub const MAX_LAYOUT_ENTRIES: usize = 1_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkbookSummary {
    pub sheets: Vec<SheetSummary>,
    pub defined_names: Vec<DefinedName>,
    pub date1904: bool,
    pub full_calc_on_load: bool,
    pub has_calc_chain: bool,
    pub total_formula_count: usize,
    pub total_error_cells: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RangeSnapshot {
    pub sheet_id: u32,
    pub sheet_name: String,
    /// The rectangle read: the requested one cut at the last used row and
    /// column. `None` when the request lies wholly past them.
    pub range: Option<String>,
    pub requested_range: String,
    /// Row-major; cells with nothing in them are `Empty`.
    pub cells: Vec<CellSnapshot>,
    /// The look of each style the cells use, by `style_index`: one entry
    /// per style, not a copy per cell.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub styles: BTreeMap<u32, CellFormat>,
    /// The range held more cells than `max_cells`.
    pub truncated: bool,
}

const MAX_ERROR_CELLS: usize = 1_000;

// ---------------------------------------------------------------------------
// Loading

#[derive(Debug, Clone)]
pub(crate) struct SheetEntry {
    pub sheet_id: u32,
    pub rel_id: String,
    pub name: String,
    pub state: SheetState,
    pub kind: SheetKind,
    pub part: String,
}

#[derive(Debug, Clone)]
pub(crate) struct Workbook {
    pub main: String,
    pub doc: Document,
    pub rels: Vec<Relationship>,
    pub sheets: Vec<SheetEntry>,
    pub shared_strings: Vec<String>,
    pub styles: Styles,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Styles {
    /// Per cellXfs index: the number format code, when not General.
    xf_formats: Vec<Option<String>>,
    /// Per cellXfs index: its look.
    xf_looks: Vec<CellFormat>,
}

impl Styles {
    fn format_for(&self, style: Option<u32>) -> Option<String> {
        self.xf_formats.get(style? as usize).cloned().flatten()
    }

    fn look_for(&self, style: Option<u32>) -> Option<CellFormat> {
        self.xf_looks.get(style? as usize).cloned()
    }
}

/// `RRGGBB` of a color element written as ARGB or RGB.
fn rgb_of(e: Option<&Element>) -> Option<String> {
    let v = e?.attr("rgb")?;
    // Checked before slicing: a multibyte value must not split a char.
    if !v.is_ascii() {
        return None;
    }
    let hex = if v.len() == 8 { v.get(2..)? } else { v };
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hex.to_ascii_uppercase())
}

/// Whether a toggle element (`<b/>`, `<i val="0"/>`) is on.
fn toggled(e: Option<&Element>) -> bool {
    e.is_some_and(|e| !matches!(e.attr("val"), Some("0" | "false")))
}

fn font_look(f: &Element, look: &mut CellFormat) {
    look.bold = toggled(f.child("b"));
    look.italic = toggled(f.child("i"));
    look.strike = toggled(f.child("strike"));
    look.underline = f
        .child("u")
        .is_some_and(|u| u.attr("val").is_none_or(|v| v != "none"));
    look.font_family = f
        .child("name")
        .and_then(|n| n.attr("val"))
        .map(str::to_string);
    look.font_size = f
        .child("sz")
        .and_then(|n| n.attr("val"))
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite());
    look.font_color = rgb_of(f.child("color"));
}

fn border_look(b: &Element) -> CellBorders {
    let edge = |names: &[&str]| {
        names.iter().find_map(|n| b.child(n)).and_then(|e| {
            let style = e.attr("style").filter(|s| *s != "none")?;
            Some(BorderEdge {
                style: style.to_string(),
                color: rgb_of(e.child("color")),
            })
        })
    };
    CellBorders {
        top: edge(&["top"]),
        bottom: edge(&["bottom"]),
        left: edge(&["left", "start"]),
        right: edge(&["right", "end"]),
    }
}

fn builtin_format(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        14 => "mm-dd-yy",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "m/d/yy h:mm",
        37 => "#,##0 ;(#,##0)",
        38 => "#,##0 ;[Red](#,##0)",
        39 => "#,##0.00;(#,##0.00)",
        40 => "#,##0.00;[Red](#,##0.00)",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mmss.0",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

fn parse_styles(doc: &Document) -> Styles {
    let mut custom: HashMap<u32, String> = HashMap::new();
    if let Some(fmts) = doc.root.child("numFmts") {
        for f in fmts.children_named("numFmt") {
            if let (Some(id), Some(code)) = (
                f.attr("numFmtId").and_then(|v| v.parse().ok()),
                f.attr("formatCode"),
            ) {
                custom.insert(id, code.to_string());
            }
        }
    }
    fn list<'d>(doc: &'d Document, name: &str, item: &'static str) -> Vec<&'d Element> {
        doc.root
            .child(name)
            .map(|c| c.children_named(item).collect())
            .unwrap_or_default()
    }
    let (fonts, fills, borders) = (
        list(doc, "fonts", "font"),
        list(doc, "fills", "fill"),
        list(doc, "borders", "border"),
    );
    let mut xf_formats = Vec::new();
    let mut xf_looks = Vec::new();
    if let Some(xfs) = doc.root.child("cellXfs") {
        for xf in xfs.children_named("xf") {
            let index = |a: &str| -> usize { xf.attr(a).and_then(|v| v.parse().ok()).unwrap_or(0) };
            let mut look = CellFormat::default();
            if let Some(f) = fonts.get(index("fontId")) {
                font_look(f, &mut look);
            }
            look.fill_color = fills
                .get(index("fillId"))
                .and_then(|f| f.child("patternFill"))
                .filter(|p| p.attr("patternType") == Some("solid"))
                .and_then(|p| rgb_of(p.child("fgColor")));
            if let Some(b) = borders.get(index("borderId")) {
                look.border = border_look(b);
            }
            if let Some(a) = xf.child("alignment") {
                look.horizontal = a.attr("horizontal").map(str::to_string);
                look.vertical = a.attr("vertical").map(str::to_string);
                look.wrap_text = matches!(a.attr("wrapText"), Some("1" | "true"));
            }
            xf_looks.push(look);
            let id: u32 = xf
                .attr("numFmtId")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let code = custom
                .get(&id)
                .cloned()
                .or_else(|| builtin_format(id).map(str::to_string));
            xf_formats.push(code.filter(|c| !c.eq_ignore_ascii_case("General")));
        }
    }
    Styles {
        xf_formats,
        xf_looks,
    }
}

/// Text of a shared string item or inline string: its `t`, or its runs' `t`s,
/// leaving out phonetic runs.
pub(crate) fn rich_text(e: &Element) -> String {
    let mut s = String::new();
    for c in e.elements() {
        match c.local_name() {
            "t" => s.push_str(&c.text()),
            "r" => {
                for t in c.children_named("t") {
                    s.push_str(&t.text());
                }
            }
            _ => {}
        }
    }
    s
}

fn sheet_kind(rel_type: &str) -> Option<SheetKind> {
    let t = rel_type.rsplit('/').next().unwrap_or_default();
    Some(match t {
        "worksheet" => SheetKind::Worksheet,
        "chartsheet" => SheetKind::Chartsheet,
        "dialogsheet" => SheetKind::Dialogsheet,
        "xlMacrosheet" | "xlIntlMacrosheet" => SheetKind::Macrosheet,
        _ => return None,
    })
}

pub(crate) fn load_workbook(pkg: &OfficePackage) -> Result<Workbook, OfficeError> {
    let main = pkg.require(OfficeKind::Xlsx)?;
    let doc = pkg.xml(&main)?;
    let rels = pkg.rels_for(&main)?;
    let by_id: HashMap<&str, &Relationship> = rels.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut sheets = Vec::new();
    if let Some(list) = doc.root.child("sheets") {
        for s in list.children_named("sheet") {
            let rel_id = s.attr_prefixed("id").unwrap_or_default().to_string();
            let Some(rel) = by_id.get(rel_id.as_str()) else {
                continue;
            };
            let state = match s.attr("state") {
                Some("hidden") => SheetState::Hidden,
                Some("veryHidden") => SheetState::VeryHidden,
                _ => SheetState::Visible,
            };
            sheets.push(SheetEntry {
                sheet_id: s.attr("sheetId").and_then(|v| v.parse().ok()).unwrap_or(0),
                rel_id,
                name: s.attr("name").unwrap_or_default().to_string(),
                state,
                kind: sheet_kind(&rel.rel_type).unwrap_or(SheetKind::Worksheet),
                part: pkg
                    .canonical_name(&rel.target)
                    .unwrap_or_else(|| rel.target.clone()),
            });
        }
    }
    let mut shared_strings = Vec::new();
    if let Some(r) = rels.iter().find(|r| r.rel_type.ends_with("/sharedStrings")) {
        if let Some(ss) = pkg.xml_opt(&r.target)? {
            shared_strings = ss.root.children_named("si").map(rich_text).collect();
        }
    }
    let mut styles = Styles::default();
    if let Some(r) = rels.iter().find(|r| r.rel_type.ends_with("/styles")) {
        if let Some(st) = pkg.xml_opt(&r.target)? {
            styles = parse_styles(&st);
        }
    }
    Ok(Workbook {
        main,
        doc,
        rels,
        sheets,
        shared_strings,
        styles,
    })
}

impl Workbook {
    pub fn select(&self, sel: &SheetSelector) -> Result<(usize, &SheetEntry), OfficeError> {
        let found = match sel {
            SheetSelector::Id(id) => self
                .sheets
                .iter()
                .enumerate()
                .find(|(_, s)| s.sheet_id == *id),
            SheetSelector::Name(n) => self
                .sheets
                .iter()
                .enumerate()
                .find(|(_, s)| s.name.to_lowercase() == n.to_lowercase()),
            SheetSelector::Index(i) => self.sheets.get(*i).map(|s| (*i, s)),
        };
        found.ok_or_else(|| OfficeError::NotFound(format!("sheet {sel:?}")))
    }

    pub fn worksheet(&self, sel: &SheetSelector) -> Result<(usize, &SheetEntry), OfficeError> {
        let (i, s) = self.select(sel)?;
        if s.kind != SheetKind::Worksheet {
            return Err(OfficeError::UnsupportedPackage(format!(
                "sheet {:?} is a {:?}, not a worksheet",
                s.name, s.kind
            )));
        }
        Ok((i, s))
    }
}

// ---------------------------------------------------------------------------
// Cells

/// A cell as parsed from `sheetData`.
#[derive(Debug, Clone)]
pub(crate) struct RawCell {
    pub at: CellRef,
    pub value: CellValue,
    pub formula: Option<String>,
    pub formula_type: Option<String>,
    /// The cell has an `<f>` at all (a data table anchor's is empty).
    pub has_f: bool,
    pub shared_si: Option<u32>,
    /// A shared or array formula's anchor range (`ref`), on its master cell.
    pub formula_ref: Option<String>,
    pub style: Option<u32>,
}

/// Effective row numbers of `row` elements, honoring omitted `r`.
pub(crate) fn row_number(row: &Element, prev: u32) -> u32 {
    row.attr("r")
        .and_then(|v| v.parse().ok())
        .unwrap_or_else(|| prev.saturating_add(1))
}

/// Effective position of a `c` element, honoring an omitted `r`.
pub(crate) fn cell_position(c: &Element, row: u32, prev_col: u32) -> Option<CellRef> {
    match c.attr("r") {
        Some(r) => CellRef::parse(r).ok(),
        None => CellRef::new(row, prev_col.saturating_add(1)).ok(),
    }
}

pub(crate) fn parse_cell(c: &Element, at: CellRef, shared: &[String]) -> RawCell {
    let t = c.attr("t").unwrap_or("n");
    let v = c.child("v").map(|v| v.text());
    let value = match t {
        "s" => v
            .and_then(|v| v.trim().parse::<usize>().ok())
            .and_then(|i| shared.get(i).cloned())
            .map_or(CellValue::Empty, CellValue::Text),
        "str" | "d" => v.map_or(CellValue::Empty, CellValue::Text),
        "inlineStr" => c
            .child("is")
            .map_or(CellValue::Empty, |is| CellValue::Text(rich_text(is))),
        "b" => v.map_or(CellValue::Empty, |v| {
            CellValue::Bool(v.trim() == "1" || v.trim().eq_ignore_ascii_case("true"))
        }),
        "e" => v.map_or(CellValue::Empty, |v| CellValue::Error(v.trim().to_string())),
        _ => match v {
            Some(v) if v.trim().is_empty() => CellValue::Empty,
            // Only finite numbers: "NaN" and "inf" parse as f64 but are not
            // numbers a cell can hold.
            Some(v) => match v.trim().parse::<f64>() {
                Ok(n) if n.is_finite() => CellValue::Number(n),
                _ => CellValue::Text(v),
            },
            None => CellValue::Empty,
        },
    };
    let f = c.child("f");
    let formula_type = f.and_then(|f| f.attr("t")).map(str::to_string);
    let shared_si = f
        .filter(|_| formula_type.as_deref() == Some("shared"))
        .and_then(|f| f.attr("si"))
        .and_then(|v| v.parse().ok());
    let formula = f
        .map(|f| f.text())
        .filter(|t| !t.is_empty())
        .map(|t| t.strip_prefix('=').map(str::to_string).unwrap_or(t));
    RawCell {
        at,
        value,
        formula,
        formula_type,
        has_f: f.is_some(),
        shared_si,
        formula_ref: f.and_then(|f| f.attr("ref")).map(str::to_string),
        style: c.attr("s").and_then(|v| v.parse().ok()),
    }
}

/// Visit every `c` in a worksheet, in document order, without collecting.
pub(crate) fn visit_cells(doc: &Document, shared: &[String], mut f: impl FnMut(RawCell)) {
    let Some(data) = doc.root.child("sheetData") else {
        return;
    };
    let mut prev_row = 0;
    for row in data.children_named("row") {
        let r = row_number(row, prev_row);
        prev_row = r;
        let mut prev_col = 0;
        for c in row.children_named("c") {
            let Some(at) = cell_position(c, r, prev_col) else {
                continue;
            };
            prev_col = at.col;
            f(parse_cell(c, at, shared));
        }
    }
}

impl RawCell {
    pub fn has_content(&self) -> bool {
        self.value != CellValue::Empty || self.has_f
    }

    pub fn has_formula(&self) -> bool {
        self.has_f
    }

    pub(crate) fn snapshot(&self, styles: &Styles) -> CellSnapshot {
        CellSnapshot {
            address: self.at.to_string(),
            row: self.at.row,
            col: self.at.col,
            value: self.value.clone(),
            formula: self.formula.clone(),
            shared_formula: self.shared_si,
            style_index: self.style,
            number_format: styles.format_for(self.style),
        }
    }
}

// ---------------------------------------------------------------------------
// Public API

/// Inspect a workbook.
pub fn inspect_xlsx(bytes: &[u8]) -> Result<WorkbookSummary, OfficeError> {
    inspect_workbook(&OfficePackage::from_bytes(bytes)?)
}

pub fn inspect_workbook(pkg: &OfficePackage) -> Result<WorkbookSummary, OfficeError> {
    let wb = load_workbook(pkg)?;
    let mut sheets = Vec::new();
    for (index, s) in wb.sheets.iter().enumerate() {
        sheets.push(summarize_sheet(pkg, &wb, index, s)?);
    }
    let mut defined_names = Vec::new();
    if let Some(names) = wb.doc.root.child("definedNames") {
        for d in names.children_named("definedName") {
            let refers_to = d.text();
            defined_names.push(DefinedName {
                name: d.attr("name").unwrap_or_default().to_string(),
                is_broken: refers_to.contains("#REF!"),
                refers_to,
                local_sheet_id: d.attr("localSheetId").and_then(|v| v.parse().ok()),
                hidden: matches!(d.attr("hidden"), Some("1" | "true")),
            });
        }
    }
    let calc = wb.doc.root.child("calcPr");
    let wb_pr = wb.doc.root.child("workbookPr");
    Ok(WorkbookSummary {
        total_formula_count: sheets.iter().map(|s| s.formula_count).sum(),
        total_error_cells: sheets.iter().map(|s| s.error_cells.len()).sum(),
        sheets,
        defined_names,
        date1904: wb_pr
            .and_then(|p| p.attr("date1904"))
            .is_some_and(|v| v == "1" || v == "true"),
        full_calc_on_load: calc
            .and_then(|c| c.attr("fullCalcOnLoad"))
            .is_some_and(|v| v == "1" || v == "true"),
        has_calc_chain: wb.rels.iter().any(|r| r.rel_type.ends_with("/calcChain")),
    })
}

fn summarize_sheet(
    pkg: &OfficePackage,
    wb: &Workbook,
    index: usize,
    s: &SheetEntry,
) -> Result<SheetSummary, OfficeError> {
    let mut sum = SheetSummary {
        sheet_id: s.sheet_id,
        rel_id: s.rel_id.clone(),
        name: s.name.clone(),
        index,
        kind: s.kind,
        part_path: s.part.clone(),
        state: s.state,
        dimension: None,
        used_range: None,
        row_count: 0,
        col_count: 0,
        cell_count: 0,
        merged_ranges: Vec::new(),
        formula_count: 0,
        error_cells: Vec::new(),
        error_cells_truncated: false,
        tables: Vec::new(),
        freeze_panes: None,
        col_widths: Vec::new(),
        row_heights: Vec::new(),
    };
    if s.kind != SheetKind::Worksheet {
        return Ok(sum);
    }
    let Some(doc) = pkg.xml_opt(&s.part)? else {
        return Ok(sum);
    };
    sum.freeze_panes = doc
        .root
        .path(&["sheetViews", "sheetView", "pane"])
        .filter(|p| matches!(p.attr("state"), Some("frozen" | "frozenSplit")))
        .map(|p| {
            let split = |a: &str| {
                p.attr(a)
                    .and_then(|v| v.parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .map_or(0, |v| v as u32)
            };
            FreezePanes {
                rows: split("ySplit"),
                cols: split("xSplit"),
            }
        });
    if let Some(cols) = doc.root.child("cols") {
        sum.col_widths = cols
            .children_named("col")
            .filter_map(|c| {
                Some(ColumnWidth {
                    min: c.attr("min")?.parse().ok()?,
                    max: c.attr("max")?.parse().ok()?,
                    width: c
                        .attr("width")?
                        .parse::<f64>()
                        .ok()
                        .filter(|w| w.is_finite())?,
                    hidden: matches!(c.attr("hidden"), Some("1" | "true")),
                })
            })
            .take(MAX_LAYOUT_ENTRIES)
            .collect();
    }
    if let Some(data) = doc.root.child("sheetData") {
        let mut prev = 0;
        for r in data.children_named("row") {
            let n = row_number(r, prev);
            prev = n;
            if sum.row_heights.len() >= MAX_LAYOUT_ENTRIES {
                break;
            }
            if !matches!(r.attr("customHeight"), Some("1" | "true")) {
                continue;
            }
            if let Some(h) = r
                .attr("ht")
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|h| h.is_finite())
            {
                sum.row_heights.push(RowHeight { row: n, height: h });
            }
        }
    }
    sum.dimension = doc
        .root
        .child("dimension")
        .and_then(|d| d.attr("ref"))
        .map(str::to_string);
    if let Some(m) = doc.root.child("mergeCells") {
        sum.merged_ranges = m
            .children_named("mergeCell")
            .filter_map(|c| c.attr("ref"))
            .map(str::to_string)
            .collect();
    }
    let mut used: Option<RangeRef> = None;
    visit_cells(&doc, &wb.shared_strings, |c| {
        if !c.has_content() {
            return;
        }
        sum.cell_count += 1;
        let one = RangeRef {
            start: c.at,
            end: c.at,
        };
        used = Some(used.map_or(one, |u| u.union(&one)));
        if c.has_formula() {
            sum.formula_count += 1;
        }
        let error = match &c.value {
            CellValue::Error(e) => Some(e.clone()),
            _ if c.formula.as_deref().is_some_and(|f| f.contains("#REF!")) => {
                Some("#REF!".to_string())
            }
            _ => None,
        };
        if let Some(error) = error {
            if sum.error_cells.len() < MAX_ERROR_CELLS {
                sum.error_cells.push(FormulaErrorCell {
                    address: c.at.to_string(),
                    error,
                    formula: c.formula.clone(),
                });
            } else {
                sum.error_cells_truncated = true;
            }
        }
    });
    if let Some(u) = used {
        sum.used_range = Some(u.to_string());
        sum.row_count = u.rows();
        sum.col_count = u.cols();
    }
    for r in pkg.rels_for(&s.part)? {
        if r.rel_type.ends_with("/table") && !r.external {
            if let Some(t) = pkg.xml_opt(&r.target)? {
                sum.tables.push(TableInfo {
                    name: t.root.attr("name").unwrap_or_default().to_string(),
                    display_name: t.root.attr("displayName").unwrap_or_default().to_string(),
                    range: t.root.attr("ref").unwrap_or_default().to_string(),
                });
            }
        }
    }
    Ok(sum)
}

/// Read a rectangle of typed cells, row-major, at most `max_cells` of them
/// (and never more than [`MAX_READ_CELLS`]). The rectangle is cut at the
/// sheet's last used row and column, so a range like `A1:XFD1048576` reads
/// what is there rather than a million empty cells; `range` in the answer
/// is the rectangle actually read, `requested_range` the one asked for.
pub fn read_range(
    bytes: &[u8],
    sheet: &SheetSelector,
    range: &str,
    max_cells: usize,
) -> Result<RangeSnapshot, OfficeError> {
    read_range_in(&OfficePackage::from_bytes(bytes)?, sheet, range, max_cells)
}

pub fn read_range_in(
    pkg: &OfficePackage,
    sheet: &SheetSelector,
    range: &str,
    max_cells: usize,
) -> Result<RangeSnapshot, OfficeError> {
    let wb = load_workbook(pkg)?;
    let (_, s) = wb.worksheet(sheet)?;
    let requested = RangeRef::parse(range)?;
    let max_cells = max_cells.min(MAX_READ_CELLS);
    let doc = pkg.xml(&s.part)?;
    let mut found: BTreeMap<CellRef, RawCell> = BTreeMap::new();
    let (mut last_row, mut last_col) = (0u32, 0u32);
    visit_cells(&doc, &wb.shared_strings, |c| {
        if c.has_content() || c.style.is_some() {
            last_row = last_row.max(c.at.row);
            last_col = last_col.max(c.at.col);
        }
        if requested.contains(c.at) && found.len() <= max_cells {
            found.insert(c.at, c);
        }
    });
    drop(doc);
    let end = CellRef {
        row: requested.end.row.min(last_row),
        col: requested.end.col.min(last_col),
    };
    let rng =
        (end.row >= requested.start.row && end.col >= requested.start.col).then_some(RangeRef {
            start: requested.start,
            end,
        });
    let mut cells = Vec::new();
    let mut truncated = false;
    let Some(rng) = rng else {
        return Ok(RangeSnapshot {
            sheet_id: s.sheet_id,
            sheet_name: s.name.clone(),
            range: None,
            requested_range: requested.to_string(),
            cells,
            truncated,
            styles: BTreeMap::new(),
        });
    };
    'rows: for row in rng.start.row..=rng.end.row {
        for col in rng.start.col..=rng.end.col {
            if cells.len() >= max_cells {
                truncated = true;
                break 'rows;
            }
            let at = CellRef { row, col };
            cells.push(match found.get(&at) {
                Some(c) => c.snapshot(&wb.styles),
                None => CellSnapshot {
                    address: at.to_string(),
                    row,
                    col,
                    value: CellValue::Empty,
                    formula: None,
                    shared_formula: None,
                    style_index: None,
                    number_format: None,
                },
            });
        }
    }
    let styles = cells
        .iter()
        .filter_map(|c| c.style_index)
        .filter_map(|k| Some((k, wb.styles.look_for(Some(k))?)))
        .collect();
    Ok(RangeSnapshot {
        sheet_id: s.sheet_id,
        sheet_name: s.name.clone(),
        range: Some(rng.to_string()),
        requested_range: requested.to_string(),
        cells,
        truncated,
        styles,
    })
}

/// Every cell with content in one worksheet (used by the diff and the
/// preservation check, one sheet at a time so memory stays bounded by one
/// part).
pub(crate) fn sheet_cell_map(
    pkg: &OfficePackage,
    wb: &Workbook,
    s: &SheetEntry,
) -> Result<BTreeMap<CellRef, RawCell>, OfficeError> {
    let mut cells = BTreeMap::new();
    if s.kind != SheetKind::Worksheet {
        return Ok(cells);
    }
    if let Some(doc) = pkg.xml_opt(&s.part)? {
        visit_cells(&doc, &wb.shared_strings, |c| {
            if c.has_content() {
                cells.insert(c.at, c);
            }
        });
    }
    Ok(cells)
}
