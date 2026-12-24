//! A1 cell references and ranges (`B7`, `$C$14`, `C14:F18`), within Excel's
//! grid (`XFD1048576`).

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::OfficeError;

pub const MAX_ROW: u32 = 1_048_576;
pub const MAX_COL: u32 = 16_384;

/// A cell: one-based row and column. Deserializing checks both are on the
/// grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "RawCellRef")]
pub struct CellRef {
    pub row: u32,
    pub col: u32,
}

/// An inclusive rectangle of cells. Deserializing checks `start` is the
/// top-left corner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "RawRangeRef")]
pub struct RangeRef {
    pub start: CellRef,
    pub end: CellRef,
}

#[derive(Deserialize)]
struct RawCellRef {
    row: u32,
    col: u32,
}

impl TryFrom<RawCellRef> for CellRef {
    type Error = OfficeError;
    fn try_from(r: RawCellRef) -> Result<Self, Self::Error> {
        CellRef::new(r.row, r.col)
    }
}

#[derive(Deserialize)]
struct RawRangeRef {
    start: CellRef,
    end: CellRef,
}

impl TryFrom<RawRangeRef> for RangeRef {
    type Error = OfficeError;
    fn try_from(r: RawRangeRef) -> Result<Self, Self::Error> {
        if r.start.row > r.end.row || r.start.col > r.end.col {
            return Err(OfficeError::InvalidReference(format!(
                "{}:{}",
                r.start, r.end
            )));
        }
        Ok(RangeRef {
            start: r.start,
            end: r.end,
        })
    }
}

/// Column letters for a one-based column (`1` → `A`, `27` → `AA`).
pub fn col_to_letters(mut col: u32) -> String {
    let mut out = Vec::new();
    while col > 0 {
        let rem = (col - 1) % 26;
        out.push(b'A' + rem as u8);
        col = (col - 1) / 26;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// One-based column for letters (`A` → `1`), case-insensitive.
pub fn letters_to_col(s: &str) -> Option<u32> {
    if s.is_empty() || s.len() > 3 {
        return None;
    }
    let mut col: u32 = 0;
    for b in s.bytes() {
        if !b.is_ascii_alphabetic() {
            return None;
        }
        col = col * 26 + u32::from(b.to_ascii_uppercase() - b'A' + 1);
    }
    (1..=MAX_COL).contains(&col).then_some(col)
}

impl CellRef {
    pub fn new(row: u32, col: u32) -> Result<Self, OfficeError> {
        if (1..=MAX_ROW).contains(&row) && (1..=MAX_COL).contains(&col) {
            Ok(CellRef { row, col })
        } else {
            Err(OfficeError::InvalidReference(format!(
                "row {row}, column {col}"
            )))
        }
    }

    /// Parse `B7` or `$B$7`.
    pub fn parse(s: &str) -> Result<Self, OfficeError> {
        let bad = || OfficeError::InvalidReference(s.to_string());
        let t = s.trim();
        let t = t.strip_prefix('$').unwrap_or(t);
        let split = t.find(|c: char| !c.is_ascii_alphabetic()).ok_or_else(bad)?;
        let (letters, rest) = t.split_at(split);
        let digits = rest.strip_prefix('$').unwrap_or(rest);
        if digits.is_empty()
            || !digits.bytes().all(|b| b.is_ascii_digit())
            || digits.starts_with('0')
        {
            return Err(bad());
        }
        let col = letters_to_col(letters).ok_or_else(bad)?;
        let row: u32 = digits.parse().map_err(|_| bad())?;
        CellRef::new(row, col).map_err(|_| bad())
    }
}

impl fmt::Display for CellRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", col_to_letters(self.col), self.row)
    }
}

impl std::str::FromStr for CellRef {
    type Err = OfficeError;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        CellRef::parse(s)
    }
}

impl RangeRef {
    /// Parse `C14:F18` (corners in any order) or a single cell `C14`.
    pub fn parse(s: &str) -> Result<Self, OfficeError> {
        let (a, b) = match s.split_once(':') {
            Some((a, b)) => (CellRef::parse(a)?, CellRef::parse(b)?),
            None => {
                let c = CellRef::parse(s)?;
                (c, c)
            }
        };
        Ok(RangeRef::from_corners(a, b))
    }

    pub fn from_corners(a: CellRef, b: CellRef) -> Self {
        RangeRef {
            start: CellRef {
                row: a.row.min(b.row),
                col: a.col.min(b.col),
            },
            end: CellRef {
                row: a.row.max(b.row),
                col: a.col.max(b.col),
            },
        }
    }

    pub fn contains(&self, c: CellRef) -> bool {
        (self.start.row..=self.end.row).contains(&c.row)
            && (self.start.col..=self.end.col).contains(&c.col)
    }

    pub fn rows(&self) -> u32 {
        self.end.row - self.start.row + 1
    }

    pub fn cols(&self) -> u32 {
        self.end.col - self.start.col + 1
    }

    pub fn cell_count(&self) -> u64 {
        u64::from(self.rows()) * u64::from(self.cols())
    }

    pub fn union(&self, other: &RangeRef) -> RangeRef {
        RangeRef {
            start: CellRef {
                row: self.start.row.min(other.start.row),
                col: self.start.col.min(other.start.col),
            },
            end: CellRef {
                row: self.end.row.max(other.end.row),
                col: self.end.col.max(other.end.col),
            },
        }
    }
}

impl fmt::Display for RangeRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.start == self.end {
            write!(f, "{}", self.start)
        } else {
            write!(f, "{}:{}", self.start, self.end)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn known_refs() {
        for (s, row, col) in [
            ("A1", 1, 1),
            ("Z10", 10, 26),
            ("AA1", 1, 27),
            ("XFD1048576", MAX_ROW, MAX_COL),
            ("$B$7", 7, 2),
            ("b7", 7, 2),
        ] {
            let c = CellRef::parse(s).unwrap();
            assert_eq!((c.row, c.col), (row, col), "{s}");
        }
        assert_eq!(CellRef::parse("$B$7").unwrap().to_string(), "B7");
        for bad in [
            "", "A", "1", "A0", "XFE1", "A1048577", "A01", "1A", "A1B", "AAAA1", "A-1",
        ] {
            assert!(CellRef::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn deserializing_validates() {
        let ok: CellRef = serde_json::from_str(r#"{"row":3,"col":2}"#).unwrap();
        assert_eq!(ok.to_string(), "B3");
        assert!(serde_json::from_str::<CellRef>(r#"{"row":0,"col":2}"#).is_err());
        assert!(serde_json::from_str::<CellRef>(r#"{"row":1,"col":16385}"#).is_err());
        let r: RangeRef =
            serde_json::from_str(r#"{"start":{"row":1,"col":1},"end":{"row":2,"col":2}}"#).unwrap();
        assert_eq!(r.cell_count(), 4);
        assert!(serde_json::from_str::<RangeRef>(
            r#"{"start":{"row":2,"col":1},"end":{"row":1,"col":2}}"#
        )
        .is_err());
    }

    #[test]
    fn ranges() {
        let r = RangeRef::parse("F18:C14").unwrap();
        assert_eq!(r.to_string(), "C14:F18");
        assert_eq!((r.rows(), r.cols(), r.cell_count()), (5, 4, 20));
        assert!(r.contains(CellRef::parse("D15").unwrap()));
        assert!(!r.contains(CellRef::parse("B15").unwrap()));
        assert_eq!(RangeRef::parse("B2").unwrap().to_string(), "B2");
    }

    proptest! {
        #[test]
        fn cell_ref_round_trips(row in 1u32..=MAX_ROW, col in 1u32..=MAX_COL) {
            let c = CellRef::new(row, col).unwrap();
            let s = c.to_string();
            prop_assert_eq!(CellRef::parse(&s).unwrap(), c);
            prop_assert_eq!(CellRef::parse(&s.to_lowercase()).unwrap(), c);
            prop_assert_eq!(letters_to_col(&col_to_letters(col)), Some(col));
        }

        #[test]
        fn range_round_trips(r1 in 1u32..=MAX_ROW, c1 in 1u32..=MAX_COL, r2 in 1u32..=MAX_ROW, c2 in 1u32..=MAX_COL) {
            let r = RangeRef::from_corners(CellRef::new(r1, c1).unwrap(), CellRef::new(r2, c2).unwrap());
            prop_assert_eq!(RangeRef::parse(&r.to_string()).unwrap(), r);
        }
    }
}
