//! Moving cell references when rows or columns are inserted or deleted.
//!
//! [`Shift`] maps one axis of the grid; [`shift_formula`] rewrites the
//! references in formula text that point at the shifted sheet. Anything this
//! cannot rewrite exactly (a reference into deleted cells, a 3D span over the
//! sheet, a reference pushed off the grid) is an error, never a `#REF!`.

use serde::{Deserialize, Serialize};

use crate::a1::{col_to_letters, letters_to_col, CellRef, RangeRef, MAX_COL, MAX_ROW};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Axis {
    Rows,
    Cols,
}

/// Rows or columns inserted before `at`, or deleted from `at` on: one-based
/// indexes on `axis`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Shift {
    pub axis: Axis,
    pub at: u32,
    pub count: u32,
    pub delete: bool,
}

/// Where a span `lo..=hi` on the shifted axis ends up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Span {
    To(u32, u32),
    /// Every index of the span was deleted.
    Deleted,
    /// Inserting would push it past the end of the grid.
    Overflow,
}

impl Shift {
    pub(crate) fn grid_end(&self) -> u32 {
        match self.axis {
            Axis::Rows => MAX_ROW,
            Axis::Cols => MAX_COL,
        }
    }

    /// Last deleted index (deletes only).
    fn last(&self) -> u32 {
        self.at.saturating_add(self.count).saturating_sub(1)
    }

    /// The new index of `k`: `None` when it was deleted or pushed off the
    /// grid.
    pub(crate) fn map(&self, k: u32) -> Option<u32> {
        if k < self.at {
            return Some(k);
        }
        if self.delete {
            if k <= self.last() {
                None
            } else {
                Some(k - self.count)
            }
        } else {
            let n = k.checked_add(self.count)?;
            (n <= self.grid_end()).then_some(n)
        }
    }

    pub(crate) fn map_span(&self, lo: u32, hi: u32) -> Span {
        if self.delete {
            let last = self.last();
            if lo >= self.at && hi <= last {
                return Span::Deleted;
            }
            let lo2 = if lo < self.at {
                lo
            } else if lo <= last {
                self.at
            } else {
                lo - self.count
            };
            let hi2 = if hi < self.at {
                hi
            } else if hi <= last {
                self.at - 1
            } else {
                hi - self.count
            };
            Span::To(lo2, hi2)
        } else {
            match (self.map(lo), self.map(hi)) {
                (Some(a), Some(b)) => Span::To(a, b),
                _ => Span::Overflow,
            }
        }
    }

    /// Whether anything at or past `k` on the axis moves or vanishes: what
    /// an unmodeled structure ending at `k` must not be.
    pub(crate) fn touches(&self, hi: u32) -> bool {
        hi >= self.at
    }

    pub(crate) fn of(&self, c: CellRef) -> u32 {
        match self.axis {
            Axis::Rows => c.row,
            Axis::Cols => c.col,
        }
    }

    /// A cell's new position: `None` when deleted or pushed off the grid.
    pub(crate) fn map_cell(&self, c: CellRef) -> Option<CellRef> {
        let k = self.map(self.of(c))?;
        Some(match self.axis {
            Axis::Rows => CellRef { row: k, col: c.col },
            Axis::Cols => CellRef { row: c.row, col: k },
        })
    }

    /// A range's new extent.
    pub(crate) fn map_range(&self, r: RangeRef) -> Result<Option<RangeRef>, String> {
        let (lo, hi) = (self.of(r.start), self.of(r.end));
        match self.map_span(lo, hi) {
            Span::Deleted => Ok(None),
            Span::Overflow => Err(format!("{r} would be pushed off the grid")),
            Span::To(a, b) => Ok(Some(match self.axis {
                Axis::Rows => RangeRef {
                    start: CellRef {
                        row: a,
                        col: r.start.col,
                    },
                    end: CellRef {
                        row: b,
                        col: r.end.col,
                    },
                },
                Axis::Cols => RangeRef {
                    start: CellRef {
                        row: r.start.row,
                        col: a,
                    },
                    end: CellRef {
                        row: r.end.row,
                        col: b,
                    },
                },
            })),
        }
    }

    /// Whether a range is affected at all: it ends at or past the shift.
    pub(crate) fn range_touched(&self, r: RangeRef) -> bool {
        self.touches(self.of(r.end))
    }

    pub(crate) fn describe(&self) -> String {
        let (what, at) = match self.axis {
            Axis::Rows => ("row", self.at.to_string()),
            Axis::Cols => ("column", col_to_letters(self.at)),
        };
        let verb = if self.delete { "deleting" } else { "inserting" };
        let s = if self.count == 1 { "" } else { "s" };
        format!("{verb} {} {what}{s} at {what} {at}", self.count)
    }
}

/// How unqualified references (`A1`, no sheet) are read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Unqualified {
    /// They are on the shifted sheet (a formula on that sheet).
    Local,
    /// They are on another sheet: left alone.
    Elsewhere,
    /// They cannot be placed (a defined name): refuse the shift.
    Refuse,
}

pub(crate) struct ShiftCtx<'a> {
    /// The shifted sheet's name.
    pub sheet: &'a str,
    /// Every sheet name in workbook order, for 3D spans (`Jan:Mar!A1`).
    pub order: &'a [String],
    pub unqualified: Unqualified,
    pub shift: Shift,
}

fn eq_ci(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '.' || c == '\\'
}

/// One end of a reference as written: `$`s kept.
#[derive(Debug, Clone, Copy)]
struct Part {
    col: Option<(u32, bool)>,
    row: Option<(u32, bool)>,
}

impl Part {
    fn write(&self) -> String {
        let mut s = String::new();
        if let Some((c, abs)) = self.col {
            if abs {
                s.push('$');
            }
            s.push_str(&col_to_letters(c));
        }
        if let Some((r, abs)) = self.row {
            if abs {
                s.push('$');
            }
            s.push_str(&r.to_string());
        }
        s
    }

    fn get(&self, axis: Axis) -> Option<(u32, bool)> {
        match axis {
            Axis::Rows => self.row,
            Axis::Cols => self.col,
        }
    }

    fn set(&mut self, axis: Axis, k: u32) {
        match axis {
            Axis::Rows => {
                if let Some((_, abs)) = self.row {
                    self.row = Some((k, abs));
                }
            }
            Axis::Cols => {
                if let Some((_, abs)) = self.col {
                    self.col = Some((k, abs));
                }
            }
        }
    }
}

/// Read `$?LETTERS` at `i`.
fn read_col(chars: &[char], i: usize) -> Option<(u32, bool, usize)> {
    let mut j = i;
    let abs = chars.get(j) == Some(&'$');
    if abs {
        j += 1;
    }
    let start = j;
    while j < chars.len() && chars[j].is_ascii_alphabetic() && j - start < 4 {
        j += 1;
    }
    if j == start || j - start > 3 {
        return None;
    }
    let letters: String = chars[start..j].iter().collect();
    Some((letters_to_col(&letters)?, abs, j))
}

/// Read `$?DIGITS` at `i`.
fn read_row(chars: &[char], i: usize) -> Option<(u32, bool, usize)> {
    let mut j = i;
    let abs = chars.get(j) == Some(&'$');
    if abs {
        j += 1;
    }
    let start = j;
    while j < chars.len() && chars[j].is_ascii_digit() && j - start < 8 {
        j += 1;
    }
    if j == start || chars[start] == '0' {
        return None;
    }
    let digits: String = chars[start..j].iter().collect();
    let r: u32 = digits.parse().ok()?;
    (1..=MAX_ROW).contains(&r).then_some((r, abs, j))
}

/// Whether a reference may end at `j`: not followed by more of a name, a
/// function call's `(` or a sheet's `!`.
fn ends_ref(chars: &[char], j: usize) -> bool {
    match chars.get(j) {
        None => true,
        Some(c) => !(is_ident_char(*c) || matches!(c, '(' | '!' | '$' | '[' | '\'')),
    }
}

/// A cell, column span or row span reference at `i`: its two ends (one for
/// a single cell) and where it ends.
fn read_ref(chars: &[char], i: usize) -> Option<(Part, Option<Part>, usize)> {
    // A cell, perhaps the start of a range.
    if let Some((c, cabs, j)) = read_col(chars, i) {
        if let Some((r, rabs, k)) = read_row(chars, j) {
            let a = Part {
                col: Some((c, cabs)),
                row: Some((r, rabs)),
            };
            if chars.get(k) == Some(&':') {
                if let Some((c2, cabs2, j2)) = read_col(chars, k + 1) {
                    if let Some((r2, rabs2, k2)) = read_row(chars, j2) {
                        if ends_ref(chars, k2) {
                            let b = Part {
                                col: Some((c2, cabs2)),
                                row: Some((r2, rabs2)),
                            };
                            return Some((a, Some(b), k2));
                        }
                    }
                }
            }
            if ends_ref(chars, k) {
                return Some((a, None, k));
            }
            return None;
        }
        // A column span `A:C`.
        if chars.get(j) == Some(&':') {
            if let Some((c2, cabs2, j2)) = read_col(chars, j + 1) {
                if ends_ref(chars, j2) && read_row(chars, j2).is_none() {
                    let a = Part {
                        col: Some((c, cabs)),
                        row: None,
                    };
                    let b = Part {
                        col: Some((c2, cabs2)),
                        row: None,
                    };
                    return Some((a, Some(b), j2));
                }
            }
        }
        return None;
    }
    // A row span `1:5`.
    if let Some((r, rabs, j)) = read_row(chars, i) {
        if chars.get(j) == Some(&':') {
            if let Some((r2, rabs2, j2)) = read_row(chars, j + 1) {
                if ends_ref(chars, j2) {
                    let a = Part {
                        col: None,
                        row: Some((r, rabs)),
                    };
                    let b = Part {
                        col: None,
                        row: Some((r2, rabs2)),
                    };
                    return Some((a, Some(b), j2));
                }
            }
        }
    }
    None
}

/// One reference found in a formula.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FoundRef {
    /// The span on the shift axis, when the reference has one.
    pub lo: Option<(u32, bool)>,
    pub hi: Option<(u32, bool)>,
}

/// Rewrite the references to the shifted sheet in `formula`. `Ok(None)` when
/// nothing changed; `Err` when a reference cannot be moved exactly.
pub(crate) fn shift_formula(formula: &str, ctx: &ShiftCtx) -> Result<Option<String>, String> {
    let mut found = Vec::new();
    let out = walk(formula, ctx, &mut found, true)?;
    Ok((out != formula).then_some(out))
}

/// The references to the shifted sheet in `formula` (on its axis), for
/// checking a shared formula's group before moving it.
pub(crate) fn refs_on_sheet(formula: &str, ctx: &ShiftCtx) -> Result<Vec<FoundRef>, String> {
    let mut found = Vec::new();
    walk(formula, ctx, &mut found, false)?;
    Ok(found)
}

fn walk(
    formula: &str,
    ctx: &ShiftCtx,
    found: &mut Vec<FoundRef>,
    rewrite: bool,
) -> Result<String, String> {
    let chars: Vec<char> = formula.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(formula.len() + 8);
    let mut i = 0;
    let mut prev_ident = false;
    let mut after_bracket = false;
    let sheet_index = |name: &str| ctx.order.iter().position(|s| eq_ci(s, name));
    let target_index = sheet_index(ctx.sheet);
    // Whether a sheet name (or `First:Last` span) is, or covers, the target.
    let covers = |name: &str| -> Result<bool, String> {
        let parts: Vec<&str> = name.split(':').collect();
        if parts.len() == 2 {
            let (a, b) = (sheet_index(parts[0]), sheet_index(parts[1]));
            let inside = match (a, b, target_index) {
                (Some(a), Some(b), Some(t)) => a.min(b) <= t && t <= a.max(b),
                _ => parts.iter().any(|p| eq_ci(p, ctx.sheet)),
            };
            if inside {
                return Err(format!(
                    "the 3D reference {name}! spans the sheet and cannot be moved"
                ));
            }
            return Ok(false);
        }
        Ok(eq_ci(name, ctx.sheet))
    };
    // Handle a reference at `i` on a sheet that is (`Some(true)`), is not
    // (`Some(false)`), or is unnamed (`None`).
    let take_ref = |i: usize,
                    on: Option<bool>,
                    out: &mut String,
                    found: &mut Vec<FoundRef>|
     -> Result<Option<usize>, String> {
        let Some((mut a, b, end)) = read_ref(&chars, i) else {
            return Ok(None);
        };
        let ours = match on {
            Some(v) => v,
            None => match ctx.unqualified {
                Unqualified::Local => true,
                Unqualified::Elsewhere => false,
                Unqualified::Refuse => {
                    let text: String = chars[i..end].iter().collect();
                    return Err(format!(
                        "the unqualified reference {text} in a defined name cannot be placed"
                    ));
                }
            },
        };
        if !ours {
            out.extend(&chars[i..end]);
            return Ok(Some(end));
        }
        let axis = ctx.shift.axis;
        let shown: String = chars[i..end].iter().collect();
        match b {
            None => {
                if let Some((k, abs)) = a.get(axis) {
                    found.push(FoundRef {
                        lo: Some((k, abs)),
                        hi: Some((k, abs)),
                    });
                    if rewrite {
                        let Some(k2) = ctx.shift.map(k) else {
                            return Err(if ctx.shift.delete {
                                format!("a formula refers to {shown}, which would be deleted")
                            } else {
                                format!("{shown} would be pushed off the grid")
                            });
                        };
                        a.set(axis, k2);
                    }
                }
                out.push_str(&a.write());
            }
            Some(mut b) => {
                let (lo, hi) = (a.get(axis), b.get(axis));
                if let (Some((l, la)), Some((h, ha))) = (lo, hi) {
                    found.push(FoundRef {
                        lo: Some((l, la)),
                        hi: Some((h, ha)),
                    });
                    if rewrite {
                        let (l, h) = (l.min(h), l.max(h));
                        match ctx.shift.map_span(l, h) {
                            Span::To(l2, h2) => {
                                a.set(axis, l2);
                                b.set(axis, h2);
                            }
                            Span::Deleted => {
                                return Err(format!(
                                    "a formula refers to {shown}, which would be deleted"
                                ))
                            }
                            Span::Overflow => {
                                return Err(format!("{shown} would be pushed off the grid"))
                            }
                        }
                    }
                }
                out.push_str(&a.write());
                out.push(':');
                out.push_str(&b.write());
            }
        }
        Ok(Some(end))
    };

    while i < n {
        let c = chars[i];
        if c == '"' {
            let start = i;
            i += 1;
            while i < n {
                if chars[i] == '"' {
                    if i + 1 < n && chars[i + 1] == '"' {
                        i += 2;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            i = (i + 1).min(n);
            out.extend(&chars[start..i]);
            prev_ident = false;
            after_bracket = false;
            continue;
        }
        if c == '#' {
            let start = i;
            i += 1;
            while i < n && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '/' | '_')) {
                i += 1;
            }
            if i < n && matches!(chars[i], '!' | '?') {
                i += 1;
            }
            out.extend(&chars[start..i]);
            prev_ident = false;
            after_bracket = false;
            continue;
        }
        if c == '[' {
            let start = i;
            let mut depth = 0usize;
            while i < n {
                match chars[i] {
                    '[' => depth += 1,
                    ']' => {
                        depth = depth.saturating_sub(1);
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            i = (i + 1).min(n);
            out.extend(&chars[start..i]);
            prev_ident = false;
            after_bracket = true;
            continue;
        }
        if c == '\'' {
            let mut j = i + 1;
            let mut name = String::new();
            let mut closed = false;
            while j < n {
                if chars[j] == '\'' {
                    if j + 1 < n && chars[j + 1] == '\'' {
                        name.push('\'');
                        j += 2;
                        continue;
                    }
                    closed = true;
                    break;
                }
                name.push(chars[j]);
                j += 1;
            }
            if !closed {
                out.extend(&chars[i..]);
                break;
            }
            out.extend(&chars[i..=j]);
            i = j + 1;
            if i < n && chars[i] == '!' {
                out.push('!');
                i += 1;
                let external = after_bracket || name.starts_with('[');
                let on = !external && covers(&name)?;
                if let Some(end) = take_ref(i, Some(on), &mut out, found)? {
                    i = end;
                }
            }
            prev_ident = false;
            after_bracket = false;
            continue;
        }
        if !prev_ident && (c.is_alphanumeric() || c == '_' || c == '\\' || c == '$') {
            // A sheet name before `!` (perhaps a `First:Last` span)?
            let mut j = i;
            while j < n && is_ident_char(chars[j]) {
                j += 1;
            }
            let mut sheet_end = None;
            if j > i && j < n && chars[j] == '!' {
                sheet_end = Some(j);
            } else if j > i && j + 1 < n && chars[j] == ':' {
                let mut k = j + 1;
                while k < n && is_ident_char(chars[k]) {
                    k += 1;
                }
                if k > j + 1 && k < n && chars[k] == '!' {
                    sheet_end = Some(k);
                }
            }
            if let (Some(end), false) = (sheet_end, c == '$') {
                let name: String = chars[i..end].iter().collect();
                out.push_str(&name);
                out.push('!');
                i = end + 1;
                let on = !after_bracket && covers(&name)?;
                if let Some(e) = take_ref(i, Some(on), &mut out, found)? {
                    i = e;
                }
                prev_ident = false;
                after_bracket = false;
                continue;
            }
            if let Some(end) = take_ref(i, None, &mut out, found)? {
                i = end;
                prev_ident = false;
                after_bracket = false;
                continue;
            }
            // A name, a function or a number: copied whole.
            let end = j.max(i + 1);
            out.extend(&chars[i..end]);
            i = end;
            prev_ident = true;
            after_bracket = false;
            continue;
        }
        out.push(c);
        prev_ident = is_ident_char(c);
        after_bracket = false;
        i += 1;
    }
    Ok(out)
}

/// Shift every range of a space-separated list (`sqref`). `Ok(None)` when
/// one is deleted outright.
pub(crate) fn shift_sqref(sqref: &str, shift: &Shift) -> Result<Option<String>, String> {
    let mut out = Vec::new();
    for part in sqref.split_whitespace() {
        let r = RangeRef::parse(part).map_err(|_| format!("unreadable range {part:?}"))?;
        match shift.map_range(r)? {
            Some(r) => out.push(range_text(r)),
            None => return Ok(None),
        }
    }
    Ok(Some(out.join(" ")))
}

/// `A1` for a one-cell range, else `A1:B2`.
pub(crate) fn range_text(r: RangeRef) -> String {
    if r.start == r.end {
        r.start.to_string()
    } else {
        r.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx<'a>(order: &'a [String], shift: Shift) -> ShiftCtx<'a> {
        ShiftCtx {
            sheet: "Sales",
            order,
            unqualified: Unqualified::Local,
            shift,
        }
    }

    fn rows(at: u32, count: u32, delete: bool) -> Shift {
        Shift {
            axis: Axis::Rows,
            at,
            count,
            delete,
        }
    }

    fn cols(at: u32, count: u32, delete: bool) -> Shift {
        Shift {
            axis: Axis::Cols,
            at,
            count,
            delete,
        }
    }

    #[test]
    fn inserts_rows() {
        let order = vec!["Sales".to_string(), "Other".to_string()];
        let c = ctx(&order, rows(3, 2, false));
        let s = |f: &str| shift_formula(f, &c).unwrap();
        assert_eq!(s("B2+B3").as_deref(), Some("B2+B5"));
        assert_eq!(s("SUM($B$1:$B$10)").as_deref(), Some("SUM($B$1:$B$12)"));
        assert_eq!(s("SUM(B4:B9)").as_deref(), Some("SUM(B6:B11)"));
        assert_eq!(s("Other!B5+Sales!B5").as_deref(), Some("Other!B5+Sales!B7"));
        assert_eq!(s("'Sales'!A3").as_deref(), Some("'Sales'!A5"));
        assert_eq!(s("SUM(A:A)"), None);
        assert_eq!(s("SUM(3:4)").as_deref(), Some("SUM(5:6)"));
        assert_eq!(s("\"B5\"&B1"), None);
        assert_eq!(s("LOG10(B1)"), None);
        assert_eq!(
            s("Table1[Amount]+B9").as_deref(),
            Some("Table1[Amount]+B11")
        );
        assert_eq!(s("[1]Sales!B9"), None);
        assert_eq!(s("#REF!+B1"), None);
        assert_eq!(s("1.5*2"), None);
    }

    #[test]
    fn deletes_rows_and_refuses_lost_refs() {
        let order = vec!["Sales".to_string()];
        let c = ctx(&order, rows(3, 2, true));
        assert_eq!(shift_formula("B5*2", &c).unwrap().as_deref(), Some("B3*2"));
        assert_eq!(
            shift_formula("SUM(B1:B10)", &c).unwrap().as_deref(),
            Some("SUM(B1:B8)")
        );
        assert_eq!(
            shift_formula("SUM(B4:B6)", &c).unwrap().as_deref(),
            Some("SUM(B3:B4)")
        );
        assert!(shift_formula("B3+1", &c).is_err());
        assert!(shift_formula("SUM(B3:B4)", &c).is_err());
    }

    #[test]
    fn columns_and_3d() {
        let order = vec!["Jan".to_string(), "Sales".to_string(), "Mar".to_string()];
        let c = ctx(&order, cols(2, 1, false));
        assert_eq!(
            shift_formula("A1+B1+$C$2", &c).unwrap().as_deref(),
            Some("A1+C1+$D$2")
        );
        assert_eq!(
            shift_formula("SUM(B:C)", &c).unwrap().as_deref(),
            Some("SUM(C:D)")
        );
        assert!(shift_formula("SUM(Jan:Mar!B2)", &c).is_err());
        let other = ShiftCtx {
            unqualified: Unqualified::Elsewhere,
            ..ctx(&order, cols(2, 1, false))
        };
        assert_eq!(
            shift_formula("B1+Sales!B1", &other).unwrap().as_deref(),
            Some("B1+Sales!C1")
        );
        let names = ShiftCtx {
            unqualified: Unqualified::Refuse,
            ..ctx(&order, cols(2, 1, false))
        };
        assert!(shift_formula("B1", &names).is_err());
        assert_eq!(shift_formula("SUM(1,2)", &names).unwrap(), None);
    }

    #[test]
    fn overflow_refuses() {
        let order = vec!["Sales".to_string()];
        let c = ctx(&order, rows(1, 5, false));
        assert!(shift_formula("A1048575", &c).is_err());
    }

    #[test]
    fn sqref() {
        let s = rows(2, 1, false);
        assert_eq!(
            shift_sqref("A1 B2:C3", &s).unwrap().as_deref(),
            Some("A1 B3:C4")
        );
        let d = rows(2, 2, true);
        assert_eq!(shift_sqref("A2:A3", &d).unwrap(), None);
    }
}
