//! Sheet references inside formula text, for renaming a sheet without
//! breaking formulas that point at it.

use crate::a1::CellRef;

fn is_ident_start(c: char) -> bool {
    c.is_alphabetic() || c == '_' || c == '\\'
}

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '.' || c == '\\'
}

fn eq_ci(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Whether a sheet name must be quoted in a reference (`'Q1 Plan'!A1`).
pub(crate) fn needs_quote(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return true;
    };
    if !(first.is_alphabetic() || first == '_')
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '.')
    {
        return true;
    }
    // Names that read as a cell (A1, XFD12) or an R1C1 reference need quotes.
    if CellRef::parse(name).is_ok() {
        return true;
    }
    let upper = name.to_ascii_uppercase();
    let r1c1 = |s: &str| {
        let s = s
            .strip_prefix('R')
            .map(|r| r.trim_start_matches(|c: char| c.is_ascii_digit()))
            .unwrap_or(s);
        let s = s
            .strip_prefix('C')
            .map(|r| r.trim_start_matches(|c: char| c.is_ascii_digit()))
            .unwrap_or(s);
        s.is_empty()
    };
    r1c1(&upper) || upper == "TRUE" || upper == "FALSE"
}

/// A sheet name (or `First:Last` span) as written before `!`.
pub(crate) fn sheet_prefix(name: &str) -> String {
    if name.split(':').any(needs_quote) {
        format!("'{}'", name.replace('\'', "''"))
    } else {
        name.to_string()
    }
}

/// Rewrite every reference to sheet `old` in `formula` to `new`. `None`
/// when nothing referred to it. String literals, error literals (`#REF!`),
/// external references (`[1]Sheet1!A1`) and structured references are left
/// alone; a 3D span (`First:Last!A1`) is renamed at either end, and the
/// second end of a range (`Data!A1:Data!B2`) is a reference of its own.
pub(crate) fn rename_sheet_refs(formula: &str, old: &str, new: &str) -> Option<String> {
    let chars: Vec<char> = formula.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(formula.len() + new.len());
    let mut changed = false;
    let mut prev_ident = false;
    let mut after_bracket = false;
    // Just after a `!`: what follows is a cell or a name, never a sheet.
    let mut after_bang = false;
    let mut i = 0;
    let rename = |name: &str| -> Option<String> {
        let parts: Vec<&str> = name.split(':').collect();
        if !parts.iter().any(|p| eq_ci(p, old)) {
            return None;
        }
        let joined = parts
            .iter()
            .map(|p| if eq_ci(p, old) { new } else { p })
            .collect::<Vec<_>>()
            .join(":");
        Some(sheet_prefix(&joined))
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
            after_bang = false;
            continue;
        }
        if c == '#' {
            // An error literal (#REF!, #DIV/0!, #N/A, #NAME?) is copied
            // whole: its `REF!` is not a sheet called REF.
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
            after_bang = false;
            continue;
        }
        if c == '[' {
            let start = i;
            let mut depth = 0usize;
            while i < n {
                match chars[i] {
                    '[' => depth += 1,
                    ']' => {
                        depth -= 1;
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
            after_bang = false;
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
            let is_sheet = j + 1 < n && chars[j + 1] == '!';
            match (is_sheet && !after_bracket && !name.starts_with('['))
                .then(|| rename(&name))
                .flatten()
            {
                Some(r) => {
                    out.push_str(&r);
                    changed = true;
                }
                None => out.extend(&chars[i..=j]),
            }
            i = j + 1;
            prev_ident = false;
            after_bracket = false;
            after_bang = false;
            continue;
        }
        if is_ident_start(c) && !prev_ident {
            let ident_end = |from: usize| {
                let mut k = from;
                while k < n && is_ident_char(chars[k]) {
                    k += 1;
                }
                k
            };
            let j = ident_end(i);
            let mut end = j;
            // A 3D span `First:Last!`: only where a sheet can start, and
            // never when the first part reads as a cell (`A1:Data!B2`).
            if !after_bang && j + 1 < n && chars[j] == ':' && is_ident_start(chars[j + 1]) {
                let first: String = chars[i..j].iter().collect();
                let k = ident_end(j + 1);
                if k < n && chars[k] == '!' && CellRef::parse(&first).is_err() {
                    end = k;
                }
            }
            let token: String = chars[i..end].iter().collect();
            let is_sheet = end < n && chars[end] == '!';
            match (is_sheet && !after_bracket && !after_bang)
                .then(|| rename(&token))
                .flatten()
            {
                Some(r) => {
                    out.push_str(&r);
                    changed = true;
                }
                None => out.push_str(&token),
            }
            i = end;
            prev_ident = true;
            after_bracket = false;
            after_bang = false;
            continue;
        }
        out.push(c);
        prev_ident = is_ident_char(c);
        after_bracket = false;
        after_bang = c == '!';
        i += 1;
    }
    changed.then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting() {
        assert!(!needs_quote("Sheet1"));
        assert!(!needs_quote("Data_2024"));
        assert!(needs_quote("Q1 Plan"));
        assert!(needs_quote("A1"));
        assert!(needs_quote("R1C1"));
        assert!(needs_quote("2024"));
        assert!(needs_quote("it's"));
        assert_eq!(sheet_prefix("it's"), "'it''s'");
    }

    #[test]
    fn renames() {
        let r = |f: &str, o: &str, n: &str| rename_sheet_refs(f, o, n);
        assert_eq!(
            r("Sheet1!A1+1", "Sheet1", "Data").as_deref(),
            Some("Data!A1+1")
        );
        assert_eq!(
            r("SUM(sheet1!A1:B2)", "Sheet1", "Q1 Plan").as_deref(),
            Some("SUM('Q1 Plan'!A1:B2)")
        );
        assert_eq!(
            r("'Old Name'!$B$2*2", "Old Name", "New").as_deref(),
            Some("New!$B$2*2")
        );
        assert_eq!(
            r("SUM(Sheet1:Sheet3!A1)", "Sheet3", "End Sheet").as_deref(),
            Some("SUM('Sheet1:End Sheet'!A1)")
        );
        assert_eq!(r("\"Sheet1!A1\"&Sheet2!A1", "Sheet1", "X"), None);
        assert_eq!(r("[1]Sheet1!A1", "Sheet1", "X"), None);
        assert_eq!(
            r("MySheet1!A1+Sheet1!A1", "Sheet1", "X").as_deref(),
            Some("MySheet1!A1+X!A1")
        );
        assert_eq!(r("Table1[Sheet1]+A1", "Sheet1", "X"), None);
        assert_eq!(r("A1+B2", "Sheet1", "X"), None);
        assert_eq!(r("'it''s'!A1", "it's", "ok").as_deref(), Some("ok!A1"));
        // Error literals are not sheets.
        for (sheet, f) in [
            ("Ref", "#REF!+1"),
            ("Value", "IFERROR(#VALUE!,0)"),
            ("Div", "#DIV/0!"),
            ("N", "#N/A"),
            ("Name", "#NAME?"),
            ("Spill", "#SPILL!"),
        ] {
            assert_eq!(r(f, sheet, "New"), None, "{f}");
        }
        assert_eq!(
            r("Ref!A1+#REF!", "Ref", "New").as_deref(),
            Some("New!A1+#REF!")
        );
        // Both ends of a range qualified with the same sheet.
        assert_eq!(
            r("SUM(Data!A1:Data!B2)", "Data", "New").as_deref(),
            Some("SUM(New!A1:New!B2)")
        );
        assert_eq!(
            r("SUM(Data!A1:B2)", "Data", "Q 1").as_deref(),
            Some("SUM('Q 1'!A1:B2)")
        );
        assert_eq!(
            r("SUM(A1:B2)+Data!C3", "Data", "New").as_deref(),
            Some("SUM(A1:B2)+New!C3")
        );
        // 3D spans, unquoted, at either end.
        assert_eq!(
            r("SUM(Jan:Mar!B2)", "Jan", "January").as_deref(),
            Some("SUM(January:Mar!B2)")
        );
        assert_eq!(r("SUM(Jan:Mar!B2)", "Feb", "X"), None);
    }
}
