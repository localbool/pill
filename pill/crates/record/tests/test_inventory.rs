//! No test file is left out of its binary. A file in `tests/<group>/` is
//! built only when that folder's `main.rs` lists it (`mod <file>;`), itself or
//! through a module it lists: one dropped from the list (a merge resolved
//! wrongly, say), commented out or turned off by a `#[cfg]` would stop running
//! with nothing said, `cargo test` and clippy still green.
//!
//! A binary of its own, which cargo finds by itself: in a group, it would be
//! one dropped line away from never running either. The merge train runs it
//! beside a group whenever a file of the group's changes (testTargets, in
//! `pill/scripts/pill-merge-train.mjs`, by this file's name).
//!
//! Run with `cargo test -p pill-record --test test_inventory`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// A `mod <name>;` at the top level of a file, and its attributes as written.
struct Listed<'a> {
    name: &'a str,
    attrs: Vec<&'a str>,
}

/// `text` with its comments (`/* /* */ */` nests) and its string and char
/// literals blanked out, every other byte where it was.
fn code(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < bytes.len() {
        let end = blank_end(text, at);
        if end > at {
            out.extend(bytes[at..end].iter().map(|&b| if b == b'\n' { '\n' } else { ' ' }));
            at = end;
        } else {
            let c = text[at..].chars().next().unwrap();
            out.push(c);
            at += c.len_utf8();
        }
    }
    out
}

/// Where the comment or literal that starts at `at` ends; `at` when none does.
fn blank_end(text: &str, at: usize) -> usize {
    let rest = &text[at..];
    let bytes = rest.as_bytes();
    if rest.starts_with("//") {
        return at + rest.find('\n').unwrap_or(rest.len());
    }
    if rest.starts_with("/*") {
        let (mut depth, mut i) = (0, 0);
        while i < bytes.len() {
            match bytes.get(i..i + 2) {
                Some(b"/*") => (depth, i) = (depth + 1, i + 2),
                Some(b"*/") => (depth, i) = (depth - 1, i + 2),
                _ => i += 1,
            }
            if depth == 0 {
                break;
            }
        }
        return at + i;
    }
    // `r"…"`, `r#"…"#`, `br"…"`: its `r` starts a word, or follows a `b` or `c` that does. `r#name` is no string.
    if bytes[0] == b'r' {
        let before = text[..at].trim_end_matches(['b', 'c']);
        let hashes = bytes[1..].iter().take_while(|&&b| b == b'#').count();
        if at - before.len() <= 1 && !before.ends_with(is_word) && bytes.get(1 + hashes) == Some(&b'"') {
            let close = format!("\"{}", "#".repeat(hashes));
            let from = 2 + hashes;
            return at + rest[from..].find(&close).map_or(rest.len(), |i| from + i + close.len());
        }
    }
    if bytes[0] == b'"' {
        let mut i = 1;
        while i < bytes.len() && bytes[i] != b'"' {
            i += if bytes[i] == b'\\' { 2 } else { 1 };
        }
        return (at + i + 1).min(text.len());
    }
    // A char: an escape up to its `'`, or one char and a `'`. Else a lifetime, left as it is.
    if bytes[0] == b'\'' {
        if bytes.get(1) == Some(&b'\\') {
            return at + rest.get(3..).and_then(|r| r.find('\'')).map_or(rest.len(), |i| 3 + i + 1);
        }
        let mut chars = rest[1..].char_indices().skip(1);
        if let Some((i, '\'')) = chars.next() {
            return at + 1 + i + 1;
        }
    }
    at
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Where the bracket `code[at]` opens is closed, just past it (the end, if never).
fn close(code: &str, at: usize) -> usize {
    let mut depth = 0;
    for (i, b) in code.bytes().enumerate().skip(at) {
        match b {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return i + 1;
        }
    }
    code.len()
}

/// The modules a file lists at its top level, and its own attributes
/// (`#![…]`). One inside a block (`mod a { mod b; }`, a macro) is not listed.
fn modules(text: &str) -> (Vec<Listed<'_>>, Vec<&str>) {
    let code = code(text);
    let (mut listed, mut own, mut attrs) = (Vec::new(), Vec::new(), Vec::new());
    let mut at = 0;
    while let Some(start) = code[at..].find(|c: char| !c.is_whitespace()).map(|i| at + i) {
        let after = code[start..].strip_prefix('#').map(str::trim_start);
        let inner = after.and_then(|a| a.strip_prefix('!')).map(str::trim_start);
        if let Some(open) = inner.or(after).filter(|a| a.starts_with('[')) {
            at = close(&code, code.len() - open.len());
            if inner.is_some() { &mut own } else { &mut attrs }.push(&text[start..at]);
            continue;
        }
        // An item: to its `;`, or to the end of its block.
        at = start;
        while at < code.len() {
            match code.as_bytes()[at] {
                b';' => {
                    at += 1;
                    break;
                }
                b'{' => {
                    at = close(&code, at);
                    break;
                }
                b'(' | b'[' => at = close(&code, at),
                _ => at += 1,
            }
        }
        let attrs = std::mem::take(&mut attrs);
        if let Some(name) = module_name(&code[start..at]) {
            let from = start + code[start..at].rfind(name).unwrap();
            listed.push(Listed { name: &text[from..from + name.len()], attrs });
        }
    }
    (listed, own)
}

/// The name in `mod <name>;` (`pub`, `pub(…)`, `r#<name>` too), or none.
fn module_name(item: &str) -> Option<&str> {
    let mut rest = item.trim_start();
    if let Some(public) = rest.strip_prefix("pub").filter(|r| !r.starts_with(is_word)) {
        rest = public.trim_start();
        if rest.starts_with('(') {
            rest = rest[close(rest, 0)..].trim_start();
        }
    }
    let name = rest.strip_prefix("mod")?.strip_suffix(';')?;
    let name = name.strip_prefix(char::is_whitespace)?.trim();
    let name = name.strip_prefix("r#").unwrap_or(name);
    (!name.is_empty() && name.chars().all(is_word)).then_some(name)
}

/// Whether an attribute as written is a `word…` one: `cfg` finds `#[cfg(…)]`,
/// `#![cfg(…)]` and `#[cfg_attr(…)]`.
fn is_attr(attr: &str, word: &str) -> bool {
    code(attr).trim_start_matches(|c: char| "#![".contains(c) || c.is_whitespace()).starts_with(word)
}

/// The `.rs` files in a folder and those below it, by their path from it.
fn sources(dir: &Path, prefix: &str, out: &mut BTreeSet<String>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = format!("{prefix}{}", path.file_name().unwrap().to_str().unwrap());
        if path.is_dir() {
            sources(&path, &format!("{name}/"), out);
        } else if name.ends_with(".rs") {
            out.insert(name);
        }
    }
}

/// Follows the modules `file` lists, whose own files are in `folder` (`""`,
/// or ending in `/`), taking each file built off `left`; what is wrong with
/// a list goes to `out`, a line each. Paths are from the group's folder.
fn follow(group: &Path, name: &str, file: &str, folder: &str, left: &mut BTreeSet<String>, out: &mut Vec<String>) {
    left.remove(file);
    let text = std::fs::read_to_string(group.join(file)).unwrap();
    let (listed, own) = modules(&text);
    let at = format!("tests/{name}/{file}");
    for attr in own.iter().filter(|attr| is_attr(attr, "cfg")) {
        out.push(format!("- {at} is built only under its `{attr}`: its tests can stop running with nothing said"));
    }
    let mut times: BTreeMap<&str, usize> = BTreeMap::new();
    for Listed { name: module, attrs } in &listed {
        for attr in attrs.iter().filter(|attr| is_attr(attr, "cfg")) {
            out.push(format!("- {at} lists `mod {module};` only under `{attr}`: its tests can stop running with nothing said"));
        }
        // `common`, beside the groups, is every group's by its path; no other module is another file's.
        if let Some(attr) = attrs.iter().find(|attr| is_attr(attr, "path")) {
            if *module != "common" {
                out.push(format!("- {at} lists `mod {module};` by `{attr}`: list a file by its own name"));
            }
            continue;
        }
        *times.entry(module).or_default() += 1;
    }
    for (module, times) in times {
        if times > 1 {
            out.push(format!("- {at} lists `mod {module};` {times} times"));
        }
        let files = [format!("{folder}{module}.rs"), format!("{folder}{module}/mod.rs")];
        match files.iter().find(|file| group.join(file).is_file()) {
            Some(file) => follow(group, name, file, &format!("{folder}{module}/"), left, out),
            None => out.push(format!("- {at} lists `mod {module};`: there is no tests/{name}/{}", files[0])),
        }
    }
}

/// What is wrong in a `tests` folder, a line each (none when every group's
/// files are what its `main.rs` lists), and how many groups it has.
fn problems_in(tests: &Path) -> (usize, Vec<String>) {
    let mut groups = 0;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(tests).unwrap() {
        let dir = entry.unwrap().path();
        let group = dir.file_name().unwrap().to_str().unwrap().to_owned();
        if !dir.is_dir() || group == "common" {
            continue;
        }
        let mut left = BTreeSet::new();
        sources(&dir, "", &mut left);
        if left.is_empty() {
            continue;
        }
        groups += 1;
        if !left.contains("main.rs") {
            out.push(format!("+ tests/{group}/ has no main.rs: none of its tests run"));
            continue;
        }
        follow(&dir, &group, "main.rs", "", &mut left, &mut out);
        for file in left {
            out.push(format!("+ tests/{group}/{file} is in no module tests/{group}/main.rs lists: its tests never run"));
        }
    }
    out.sort();
    (groups, out)
}

#[test]
fn every_test_file_is_listed_in_its_groups_main() {
    let (groups, wrong) = problems_in(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests"));
    assert!(groups > 0, "the premise: the groups were found");
    assert!(wrong.is_empty(), "test files and the lists that build them differ:\n{}", wrong.join("\n"));
}

/// [`problems_in`] of a `tests` folder made of `files`, `case` its name.
fn checked(case: &str, files: &[(&str, &str)]) -> (usize, Vec<String>) {
    let tests = std::env::temp_dir().join(format!("pill-test-inventory-{}-{case}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tests);
    for (path, body) in files {
        let path = tests.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    }
    let found = problems_in(&tests);
    let _ = std::fs::remove_dir_all(&tests);
    found
}

/// What is wrong with one group, `wiki`, of `pages.rs`, `links.rs` and this `main.rs`.
fn wiki(case: &str, main: &str) -> Vec<String> {
    checked(case, &[("wiki/main.rs", main), ("wiki/pages.rs", ""), ("wiki/links.rs", "")]).1
}

const HEAD: &str = "//! A group.\n\n#[path = \"../common/mod.rs\"]\nmod common;\n\n";
const NO_PAGES: &str = "+ tests/wiki/pages.rs is in no module tests/wiki/main.rs lists: its tests never run";

#[test]
fn a_file_left_out_listed_twice_or_gone_is_told() {
    let main = format!("{HEAD}mod links;\nmod pages;\n");
    let in_order = [("common/mod.rs", ""), ("alone.rs", ""), ("wiki/pages.rs", ""), ("wiki/links.rs", ""), ("wiki/main.rs", &main)];
    assert_eq!(checked("in-order", &in_order), (1, Vec::new()), "the premise: a folder in order");

    let main = format!("{HEAD}mod gone;\nmod links;\nmod links;\n");
    let wrong = [("common/mod.rs", ""), ("board/posts.rs", ""), ("wiki/pages.rs", ""), ("wiki/links.rs", ""), ("wiki/main.rs", &main)];
    assert_eq!(
        checked("wrong", &wrong),
        (
            2,
            vec![
                "+ tests/board/ has no main.rs: none of its tests run".to_owned(),
                NO_PAGES.to_owned(),
                "- tests/wiki/main.rs lists `mod gone;`: there is no tests/wiki/gone.rs".to_owned(),
                "- tests/wiki/main.rs lists `mod links;` 2 times".to_owned(),
            ]
        )
    );
}

#[test]
fn a_module_commented_out_is_not_listed() {
    for (case, out) in [
        ("line", "// mod pages;"),
        ("doc", "/// mod pages;"),
        ("block", "/* mod pages; */"),
        ("lines", "/*\nmod pages;\n*/"),
        ("nested", "/* /* one */\nmod pages;\n/* two */ */"),
        ("unclosed", "/*\nmod pages;\n"),
        ("quoted", "const LIST: &str = \"\nmod pages;\n\";"),
        ("raw", "const LIST: &str = r#\"\"\nmod pages;\n\"#;"),
        ("in-a-block", "mod old {\n    mod pages;\n}"),
    ] {
        assert_eq!(wiki(case, &format!("{HEAD}mod links;\n{out}\n")), [NO_PAGES], "{case}");
    }
    // And one beside a comment, or what only looks like one, is.
    for (case, main) in [
        ("beside", "mod links; // mod gone;\n/* one */ mod /* two */ pages /* /* three */ */;\n"),
        ("one-line", "mod links; mod pages;"),
        ("public", "pub mod links;\npub(crate) mod r#pages;\n"),
        ("in-literals", "const A: &str = \"/*\";\nconst B: char = '\"';\nconst C: &[u8] = br#\"/*\"{\"#;\nconst D: char = '\\'';\nfn e<'a>(_: &'a str) {}\nmod links;\nmod pages;\n"),
    ] {
        assert_eq!(wiki(case, main), [""; 0], "{case}");
    }
}

#[test]
fn a_module_behind_a_cfg_is_told() {
    for (case, attr, gate) in [
        ("above", "#[cfg(any())]", "#[cfg(any())]\n"),
        ("inline", "#[cfg(any())]", "#[cfg(any())] "),
        ("feature", "#[cfg(feature = \"next-schema\")]", "#[cfg(feature = \"next-schema\")]\n"),
        ("among-others", "#[cfg(unix)]", "#[allow(dead_code)]\n#[cfg(unix)]\n/// Pages.\n// Off.\n\n#[rustfmt::skip]\n"),
        ("spaced", "# [ cfg (any()) ]", "# [ cfg (any()) ]\n"),
        ("over-lines", "#[cfg(\n    any()\n)]", "#[cfg(\n    any()\n)]\n"),
        ("attr", "#[cfg_attr(all(), cfg(any()))]", "#[cfg_attr(all(), cfg(any()))]\n"),
    ] {
        let told = format!("- tests/wiki/main.rs lists `mod pages;` only under `{attr}`: its tests can stop running with nothing said");
        assert_eq!(wiki(case, &format!("{HEAD}mod links;\n{gate}mod pages;\n")), [told], "{case}");
    }
    // A cfg of its own, on the binary or on one file of it, turns off as much.
    let told = |file: &str| [format!("- tests/wiki/{file} is built only under its `#![cfg(any())]`: its tests can stop running with nothing said")];
    assert_eq!(wiki("binary", "#![cfg(any())]\nmod links;\nmod pages;\n"), told("main.rs"));
    let file = [("wiki/main.rs", "mod pages;\n"), ("wiki/pages.rs", "//! Pages.\n#![cfg(any())]\n")];
    assert_eq!(checked("file", &file).1, told("pages.rs"));
    // Another item's cfg, another attribute, and one commented out are no module's.
    let other = "#[cfg(unix)]\nuse std::os::unix;\n#[cfg(any())]\nfn off() {}\n#[allow(dead_code)]\nmod links;\n// #[cfg(any())]\nmod pages;\n";
    assert_eq!(wiki("other", other), [""; 0]);
}

#[test]
fn a_module_that_is_another_file_is_told() {
    assert_eq!(
        wiki("path", "mod links;\n#[path = \"links.rs\"]\nmod pages;\n"),
        [NO_PAGES, "- tests/wiki/main.rs lists `mod pages;` by `#[path = \"links.rs\"]`: list a file by its own name"]
    );
}

#[test]
fn a_file_in_a_folder_below_its_group_is_followed() {
    let mut files = vec![
        ("wiki/main.rs", "mod links;\nmod pages;\n"),
        ("wiki/links.rs", "mod deep;\n"),
        ("wiki/links/deep.rs", "mod deeper;\n"),
        ("wiki/links/deep/deeper.rs", ""),
        ("wiki/pages/mod.rs", "mod drafts;\n"),
        ("wiki/pages/drafts.rs", ""),
        ("wiki/data/page.md", ""),
    ];
    assert_eq!(checked("below", &files), (1, Vec::new()), "the premise: each listed by the one above it");

    files.extend([("wiki/links/stray.rs", ""), ("wiki/links/deep/stray.rs", ""), ("wiki/pages/stray.rs", ""), ("wiki/sub/dir/stray.rs", "")]);
    files.push(("board/sub/posts.rs", ""));
    let stray = |file: &str| format!("+ tests/wiki/{file} is in no module tests/wiki/main.rs lists: its tests never run");
    assert_eq!(
        checked("strays", &files),
        (
            2,
            vec![
                "+ tests/board/ has no main.rs: none of its tests run".to_owned(),
                stray("links/deep/stray.rs"),
                stray("links/stray.rs"),
                stray("pages/stray.rs"),
                stray("sub/dir/stray.rs"),
            ]
        )
    );
    // Listed below, but off or gone: told of the file that lists it.
    let files = [("wiki/main.rs", "mod links;\n"), ("wiki/links.rs", "#[cfg(any())]\nmod deep;\nmod gone;\n"), ("wiki/links/deep.rs", "")];
    assert_eq!(
        checked("off-below", &files).1,
        [
            "- tests/wiki/links.rs lists `mod deep;` only under `#[cfg(any())]`: its tests can stop running with nothing said",
            "- tests/wiki/links.rs lists `mod gone;`: there is no tests/wiki/links/gone.rs",
        ]
    );
}
