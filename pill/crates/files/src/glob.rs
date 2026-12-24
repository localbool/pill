//! A glob, as an agent names one to keep some files of a listing or a
//! search (`*.rs`, `src/**/*.ts`, `{a,b}.md`, `[ab]?.txt`): matched against
//! a path from the folder looked in, with `/`, or, for a pattern with no
//! `/`, against the file's name alone, as ripgrep's `--glob` does. Case
//! counts. Made into a regular expression once.

/// A glob made ready to match.
#[derive(Clone, Debug)]
pub struct Glob {
    regex: regex::Regex,
    /// The pattern names a `/`: matched against the whole path from the
    /// folder, not the name alone.
    by_path: bool,
}

impl Glob {
    /// `pattern` made ready, or why it cannot be: empty, or a regular
    /// expression too large once made.
    pub fn new(pattern: &str) -> Result<Glob, String> {
        let pattern = pattern.trim();
        let pattern = pattern.strip_prefix("./").unwrap_or(pattern);
        let pattern = pattern.strip_prefix('/').unwrap_or(pattern);
        if pattern.is_empty() {
            return Err("the glob names nothing".into());
        }
        let by_path = pattern.contains('/');
        let regex = regex::Regex::new(&format!("^{}$", translate(pattern))).map_err(|err| format!("the glob {pattern}: {err}"))?;
        Ok(Glob { regex, by_path })
    }

    /// Whether `relative` (a path from the folder looked in, with `/`)
    /// matches.
    pub fn matches(&self, relative: &str) -> bool {
        if self.by_path {
            self.regex.is_match(relative)
        } else {
            self.regex.is_match(relative.rsplit('/').next().unwrap_or(relative))
        }
    }
}

/// A glob as a regular expression, unanchored: `**/` any folders (none
/// too), `**` anything, `*` anything but `/`, `?` one character but `/`,
/// `[...]` a class (`[!...]` its opposite), `{a,b}` either; the rest as it
/// is.
fn translate(pattern: &str) -> String {
    let chars: Vec<char> = pattern.chars().collect();
    let mut out = String::new();
    let mut braces = 0usize;
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        match c {
            '*' if chars.get(at + 1) == Some(&'*') => {
                if chars.get(at + 2) == Some(&'/') {
                    out.push_str("(?:.*/)?");
                    at += 3;
                } else {
                    out.push_str(".*");
                    at += 2;
                }
                continue;
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            '[' => match chars[at + 1..].iter().position(|&end| end == ']').map(|n| at + 1 + n) {
                // A class with something in it: `[]` and a `[` with no end are themselves.
                Some(end) if end > at + 1 => {
                    out.push('[');
                    let mut inner = &chars[at + 1..end];
                    if let Some(('!' | '^', rest)) = inner.split_first() {
                        out.push('^');
                        inner = rest;
                    }
                    for &ch in inner {
                        if matches!(ch, '\\' | '[' | ']' | '&' | '~') {
                            out.push('\\');
                        }
                        out.push(ch);
                    }
                    out.push(']');
                    at = end + 1;
                    continue;
                }
                _ => out.push_str(&regex::escape("[")),
            },
            '{' => {
                braces += 1;
                out.push_str("(?:");
            }
            '}' if braces > 0 => {
                braces -= 1;
                out.push(')');
            }
            ',' if braces > 0 => out.push('|'),
            '\\' if at + 1 < chars.len() => {
                out.push_str(&regex::escape(&chars[at + 1].to_string()));
                at += 2;
                continue;
            }
            other => out.push_str(&regex::escape(&other.to_string())),
        }
        at += 1;
    }
    // A `{` never closed: closed here, so the expression is whole.
    for _ in 0..braces {
        out.push(')');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::Glob;

    fn hits(pattern: &str, path: &str) -> bool {
        Glob::new(pattern).unwrap().matches(path)
    }

    #[test]
    fn a_glob_with_no_slash_matches_the_name_and_one_with_a_slash_the_path() {
        assert!(hits("*.rs", "src/main.rs"));
        assert!(hits("*.rs", "main.rs"));
        assert!(!hits("*.rs", "src/main.rsx"));
        assert!(hits("src/*.rs", "src/main.rs"));
        assert!(!hits("src/*.rs", "src/a/main.rs"));
        assert!(hits("src/**/*.rs", "src/a/b/main.rs"));
        assert!(hits("src/**/*.rs", "src/main.rs"));
        assert!(hits("**/tests/*.rs", "crates/x/tests/a.rs"));
        assert!(hits("/src/*.rs", "src/main.rs"));
    }

    #[test]
    fn classes_braces_and_marks_read_as_a_shell_reads_them() {
        assert!(hits("{Cargo,package}.*", "Cargo.toml"));
        assert!(hits("{Cargo,package}.*", "package.json"));
        assert!(!hits("{Cargo,package}.*", "go.mod"));
        assert!(hits("[ab]?.txt", "a1.txt"));
        assert!(!hits("[!ab]?.txt", "a1.txt"));
        assert!(hits("[!ab]?.txt", "c1.txt"));
        assert!(hits("a+b(1).md", "a+b(1).md"));
        assert!(!hits("*.MD", "a.md"), "case counts");
        assert!(hits("[", "["));
        assert!(Glob::new("  ").is_err());
    }
}
