//! The engine is Zeron's, merged from upstream week by week
//! (wiki `engineering/fork-patches`). What its harness updates, agent accounts
//! and harness drivers say reaches people and agents, so none of it may
//! name Zeron: a merge that brings the name back fails here. Only text in
//! production code counts (string literals, never comments, never a test
//! module), and only the word standing alone: an identifier, path, env
//! variable or file name (`zeron_harness`, `.zeron`, `ZERON_DATA_DIR`,
//! `zeron-cursor-shim.mjs`) or a code span (`` `zeron mcp` ``) is not
//! prose.

use std::path::{Path, PathBuf};

/// The upstream sources watched, from the repository root.
const WATCHED: [&str; 5] = [
    "crates/engine/src/harness_updates.rs",
    "crates/engine/src/harness_updates",
    "crates/engine/src/agent_accounts.rs",
    "crates/engine/src/agent_accounts",
    "crates/harness/src",
];

/// Literals kept as they are, each for its reason: (file, the literal,
/// why). Besides these, a literal that is exactly `zeron` is always kept:
/// it is a name (the engine's MCP server, a `User-Agent`, an env value
/// such as `CLAUDE_CODE_ENTRYPOINT` or `OPENCODE_CLIENT`), never prose.
const KEPT: [(&str, &str, &str); 1] = [(
    "crates/harness/src/adapter_install.rs",
    "Zeron",
    "the Windows folder installs already live in (`%LOCALAPPDATA%\\Zeron\\adapters`)",
)];

/// Files kept whole: the Codex voice orchestrator's instructions, which
/// pill-node never starts a session with.
const KEPT_FILES: [&str; 1] = ["crates/harness/src/codex/realtime.rs"];

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

#[test]
fn upstream_production_text_never_names_zeron() {
    let root = root();
    let mut files = Vec::new();
    for watched in WATCHED {
        let path = root.join(watched);
        assert!(path.exists(), "{watched} is gone: point the guard at where it went");
        collect(&path, &mut files);
    }
    assert!(files.len() > 40, "only {} files found under {WATCHED:?}", files.len());
    let mut leaks = Vec::new();
    for file in files {
        let shown = file.strip_prefix(&root).unwrap_or(&file).to_string_lossy().replace('\\', "/");
        if KEPT_FILES.contains(&shown.as_str()) {
            continue;
        }
        let source = std::fs::read_to_string(&file).unwrap();
        let found = if shown.ends_with(".rs") { rust_leaks(&source) } else { script_leaks(&source) };
        for (line, literal) in found {
            let kept = literal == "zeron" || KEPT.iter().any(|(path, text, _)| *path == shown && *text == literal);
            if !kept {
                leaks.push(format!("{shown}:{line}: {literal:?}"));
            }
        }
    }
    assert!(
        leaks.is_empty(),
        "upstream text names Zeron where a person or agent reads it: say Pill instead, and log the file in the \
         wiki's engineering/fork-patches (an identifier, path or env name stays as it is: add it to KEPT with why)\n{}",
        leaks.join("\n")
    );
}

/// The scanner itself: prose is found; comments, tests, identifiers,
/// paths and code spans are not.
#[test]
fn the_guard_finds_prose_and_nothing_else() {
    let source = r##"
//! Zeron in a comment.
/// Zeron in a doc comment.
fn f() -> &'static str {
    let _ = 'z';
    let _ = '"';
    let _ = "\"Update Zeron to install this release\"";
    let _ = r#"around zeron's data"#;
    let _ = "~/.zeron/agents ZERON_DATA_DIR zeron-proto zeron_harness /opt/zeron zeron.exe";
    let _ = "sign in with `zeron login` itself";
    let _ = "zeron";
    /* Zeron in a block comment */
    "fine"
}

#[cfg(test)]
mod tests {
    const X: &str = "Zeron in a test {";
    fn g() -> char { '}' }
}

#[cfg(all(test, unix))]
fn only_on_unix_tests() -> &'static str { "Zeron in a unix test" }

#[cfg(test)]
use something::Zeron;

fn below_the_tests() -> &'static str {
    #[cfg(test)]
    let _ = "Zeron in a test statement";
    "Zeron's text below a test module"
}
"##;
    let found: Vec<String> = rust_leaks(source).into_iter().map(|(line, literal)| format!("{line}:{literal}")).collect();
    assert_eq!(found, ["7:\\\"Update Zeron to install this release\\\"", "8:around zeron's data", "11:zeron", "31:Zeron's text below a test module"]);
    let whole = "#![cfg(test)]\nconst X: &str = \"Zeron\";\n";
    assert!(rust_leaks(whole).is_empty());
    for (name, tests) in [("tests.rs", true), ("provider_tests.rs", true), ("pi-mcp-dx-test.mjs", true), ("test_support.rs", true), ("latest.rs", false), ("contest.rs", false), ("attestation.rs", false)] {
        assert_eq!(test_file(name), tests, "{name}");
    }

    let script = "// Zeron in a comment\nconst a = new Error(\"Zeron MCP closed\");\nconst b = `zeron-pi: ${x}`; // Zeron\nconst c = path.join(dir, \".zeron-owner.json\");\n";
    let found: Vec<String> = script_leaks(script).into_iter().map(|(line, text)| format!("{line}:{text}")).collect();
    assert_eq!(found, ["2:const a = new Error(\"Zeron MCP closed\");"]);
}

/// A test-only field, initializer, variant, parameter, match arm or
/// statement is test code by itself, never the production code after it
/// (an `if`, a `..=` arm); a test-only item whose signature holds a `,`
/// still ends at its body.
#[test]
fn a_test_only_part_hides_only_itself() {
    let source = r##"
struct Job {
    command: String,
    #[cfg(test)]
    panic: bool,
}
fn spawner() -> &'static str { "Zeron's spawner" }

struct Escrow {
    #[cfg(test)]
    pub(super) pid: u32,
    name: &'static str,
}
fn new(pid: u32) -> Escrow {
    Escrow {
        #[cfg(test)]
        pid: pid.max(1),
        name: "Zeron's escrow",
    }
}
fn duplicate(pid: u32) -> Escrow {
    Escrow { name: "Zeron before a test initializer", #[cfg(test)] pid }
}
fn after_the_initializers() -> &'static str { "Zeron after a test initializer" }

enum Kind {
    #[cfg(test)]
    Fake { reason: &'static str },
    Real,
}
fn describe(kind: Kind, #[cfg(test)] _probe: u8, label: &str) -> &'static str {
    match kind {
        #[cfg(test)]
        Kind::Fake { reason } => { let _ = "Zeron in a test arm"; reason }
        Kind::Real => "Zeron's real arm",
    }
}

#[cfg(test)]
fn probe() -> Result<(), &'static str> { Err("Zeron in a test fn") }
fn after_probe() -> &'static str { "Zeron after a test fn" }

mod fakes {
    #![cfg(test)]
    const X: &str = "Zeron in an inner test module";
}
const RAW: &[u8] = br"\";
const C_RAW: &core::ffi::CStr = cr"\";
/* a /* nested */ "Zeron in a nested comment" */
const Y: &str = "Zeron below an inner test module";

fn hooks(kind: Kind) -> Option<u8> {
    #[cfg(test)]
    {
        let _ = "Zeron in a test block";
    }
    if missing() {
        warn("Zeron after a test block");
    }
    #[cfg(test)]
    if let Some(hook) = TEST_HOOK.with(|hook| hook.borrow().clone()) {
        return Some(hook);
    }
    if missing() {
        warn("Zeron after a test if");
    }
    #[cfg(test)]
    if fake() { warn("Zeron in a test if") } else { warn("Zeron in a test else") }
    let _ = "Zeron after a test if-else";
    #[cfg(test)]
    'probe: loop { break 'probe; }
    if missing() { warn("Zeron after a test loop"); }
    #[cfg(test)]
    match kind { _ => warn("Zeron in a test match") }
    if missing() { warn("Zeron after a test match"); }
    #[cfg(test)]
    for _ in 0..1 { warn("Zeron in a test for") }
    if missing() { warn("Zeron after a test for"); }
    #[cfg(test)]
    thread_local! { static T: u8 = 0 }
    if missing() { warn("Zeron after a test macro"); }
    None
}
fn sizes(n: u8, kind: Kind) -> &'static str {
    let _ = match n {
        #[cfg(test)]
        0 => { "Zeron in a test block arm" }
        ..=5 => "Zeron small",
        _ => "big",
    };
    match kind {
        #[cfg(test)]
        Kind::Fake { reason } if reason.is_empty() => "Zeron in a guarded test arm",
        #[cfg(test)]
        Kind::Fake { .. } | Kind::Other { .. } => "Zeron in a test or-arm",
        Kind::Real => "Zeron's real arm again",
    }
}
"##;
    let found: Vec<String> = rust_leaks(source).into_iter().map(|(line, literal)| format!("{line}:{literal}")).collect();
    assert_eq!(
        found,
        [
            "7:Zeron's spawner",
            "18:Zeron's escrow",
            "22:Zeron before a test initializer",
            "24:Zeron after a test initializer",
            "35:Zeron's real arm",
            "41:Zeron after a test fn",
            "50:Zeron below an inner test module",
            "58:Zeron after a test block",
            "65:Zeron after a test if",
            "69:Zeron after a test if-else",
            "72:Zeron after a test loop",
            "75:Zeron after a test match",
            "78:Zeron after a test for",
            "81:Zeron after a test macro",
            "88:Zeron small",
            "96:Zeron's real arm again",
        ]
    );
}

fn collect(path: &Path, files: &mut Vec<PathBuf>) {
    if path.is_file() {
        files.push(path.to_owned());
        return;
    }
    let mut entries: Vec<PathBuf> = std::fs::read_dir(path).unwrap().map(|entry| entry.unwrap().path()).collect();
    entries.sort();
    for entry in entries {
        let name = entry.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if entry.is_dir() {
            if name != "tests" && name != "fixtures" {
                collect(&entry, files);
            }
        } else if (name.ends_with(".rs") || name.ends_with(".mjs") || name.ends_with(".js")) && !test_file(&name) {
            files.push(entry);
        }
    }
}

/// A file of tests alone, by its name (`tests.rs`, `provider_tests.rs`,
/// `pi-mcp-dx-test.mjs`, `test_support.rs`), never a name that only holds
/// the letters (`latest.rs`, `contest.rs`).
fn test_file(name: &str) -> bool {
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    ["test", "tests"].contains(&stem)
        || ["_test", "_tests", "-test", "-tests"].iter().any(|end| stem.ends_with(end))
        || ["test_", "tests_", "test-", "tests-"].iter().any(|start| stem.starts_with(start))
}

/// Whether `zeron` at `at` in `text` stands alone (as `pill_brand_text`
/// says it): not joined to a name, path or address on either side.
fn standalone(text: &str, at: usize) -> bool {
    let joins = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '/' | '\\' | '@' | '$');
    if text[..at].chars().next_back().is_some_and(|c| joins(c) || c == '.') {
        return false;
    }
    let mut next = text[at + 5..].chars();
    match next.next() {
        None => true,
        Some(c) if joins(c) => false,
        Some('.' | ':') => !next.next().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '/')),
        Some(_) => true,
    }
}

/// Whether `text` names Zeron standing alone, outside a code span.
fn names_zeron(text: &str) -> bool {
    let mut in_code = false;
    for (at, c) in text.char_indices() {
        if c == '`' {
            in_code = !in_code;
        } else if !in_code && (text[at..].starts_with("Zeron") || text[at..].starts_with("zeron")) && standalone(text, at) {
            return true;
        }
    }
    false
}

/// A Rust source with its comments and the insides of its string and
/// char literals blanked to spaces (same length, same lines), so only code
/// is left to read; and where each string literal's text lies in it.
fn mask(source: &str) -> (String, Vec<std::ops::Range<usize>>) {
    let bytes = source.as_bytes();
    let mut masked = bytes.to_vec();
    let mut literals = Vec::new();
    let blank = |masked: &mut Vec<u8>, range: std::ops::Range<usize>| {
        for at in range {
            if masked[at] != b'\n' {
                masked[at] = b' ';
            }
        }
    };
    let starts_word = |at: usize| at == 0 || !(bytes[at - 1].is_ascii_alphanumeric() || bytes[at - 1] == b'_');
    let mut i = 0;
    while i < bytes.len() {
        let rest = &source[i..];
        if rest.starts_with("//") {
            let end = i + rest.find('\n').unwrap_or(rest.len());
            blank(&mut masked, i..end);
            i = end;
        } else if rest.starts_with("/*") {
            // Block comments nest: `/* a /* b */ c */` is one.
            let (mut end, mut depth) = (i + 2, 1usize);
            while end < bytes.len() && depth > 0 {
                if bytes[end..].starts_with(b"/*") {
                    depth += 1;
                    end += 2;
                } else if bytes[end..].starts_with(b"*/") {
                    depth -= 1;
                    end += 2;
                } else {
                    end += 1;
                }
            }
            let end = end.min(bytes.len());
            blank(&mut masked, i..end);
            i = end;
        } else if bytes[i] == b'r'
            && (starts_word(i) || (matches!(bytes[i - 1], b'b' | b'c') && starts_word(i - 1)))
            && rest[1..].trim_start_matches('#').starts_with('"')
        {
            // A raw literal, bare or byte or C (`r#".."#`, `br".."`, `cr".."`): no escapes.
            let hashes = rest[1..].len() - rest[1..].trim_start_matches('#').len();
            let start = i + 2 + hashes;
            let close = format!("\"{}", "#".repeat(hashes));
            let end = source[start..].find(&close).map_or(source.len(), |end| start + end);
            blank(&mut masked, start..end);
            literals.push(start..end);
            i = end + close.len();
        } else if bytes[i] == b'"' {
            let start = i + 1;
            let mut end = start;
            while end < bytes.len() && bytes[end] != b'"' {
                end += if bytes[end] == b'\\' { 2 } else { 1 };
            }
            let end = end.min(bytes.len());
            blank(&mut masked, start..end);
            literals.push(start..end);
            i = end + 1;
        } else if bytes[i] == b'\'' {
            // A char literal is blanked whole (`'"'`, `'{'`, `'\''`); a lifetime is not one.
            let end = if rest.starts_with("'\\") {
                i + 3 + rest.get(3..).and_then(|after| after.find('\'')).map_or(rest.len().saturating_sub(3), |end| end + 1)
            } else if let Some(c) = rest[1..].chars().next()
                && rest[1 + c.len_utf8()..].starts_with('\'')
            {
                i + 2 + c.len_utf8()
            } else {
                i + 1
            };
            let end = end.min(bytes.len());
            if end > i + 1 {
                blank(&mut masked, i..end);
            }
            i = end;
        } else {
            i += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    (String::from_utf8(masked).expect("blanked whole characters"), literals)
}

/// Where the items of masked code built only for tests lie: each item
/// under `#[cfg(test)]` or `#[cfg(all(test, …))]` (a module, function,
/// `use`, statement, field, variant, match arm or parameter), from its
/// attribute to its end (`item_end`). A file under `#![cfg(test)]` at its
/// top is all test; a block under one (`mod fakes { #![cfg(test)] … }`)
/// is.
fn test_items(code: &str) -> Vec<std::ops::Range<usize>> {
    let squeezed = |from: usize| code[from..].chars().filter(|c| !c.is_whitespace()).take(16).collect::<String>();
    let mut items = Vec::new();
    let mut from = 0;
    while let Some(found) = code[from..].find('#') {
        let at = from + found;
        from = at + 1;
        let attribute = squeezed(at);
        if attribute.starts_with("#![cfg(test)]") {
            let Some(open) = enclosing_brace(code, at) else {
                return std::iter::once(0..code.len()).collect();
            };
            let end = closing(code, open);
            items.push(open..end);
            from = end;
            continue;
        }
        if !(attribute.starts_with("#[cfg(test)]") || attribute.starts_with("#[cfg(all(test,") || attribute.starts_with("#[cfg(all(test)")) {
            continue;
        }
        let end = item_end(code, at);
        items.push(at..end);
        from = end;
    }
    items
}

/// The `{` of the block holding `at`, if `at` is inside one.
fn enclosing_brace(code: &str, at: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (i, byte) in code.as_bytes()[..at].iter().enumerate().rev() {
        match byte {
            b'}' => depth += 1,
            b'{' if depth == 0 => return Some(i),
            b'{' => depth -= 1,
            _ => {}
        }
    }
    None
}

/// Just past the `}` closing the `{` at `open`.
fn closing(code: &str, open: usize) -> usize {
    let mut depth = 0usize;
    for (i, byte) in code.as_bytes().iter().enumerate().skip(open) {
        match byte {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
    }
    code.len()
}

/// Whether the code after an item's attributes begins an item (`fn`,
/// `mod`, `impl`, `pub(crate) const`, …) rather than a field, variant,
/// match arm, parameter or expression.
fn starts_item(rest: &str) -> bool {
    const ITEMS: [&str; 14] =
        ["fn", "mod", "use", "impl", "struct", "enum", "union", "trait", "type", "const", "static", "extern", "unsafe", "async"];
    let word = |text: &str| text.split(|c: char| !(c.is_alphanumeric() || c == '_')).next().unwrap_or("").to_owned();
    let mut rest = rest.trim_start();
    if word(rest) == "pub" {
        rest = rest[3..].trim_start();
        if rest.starts_with('(') {
            rest = rest.find(')').map_or("", |close| rest[close + 1..].trim_start());
        }
    }
    let first = word(rest);
    ITEMS.contains(&first.as_str()) || (first == "macro_rules" && rest[first.len()..].starts_with('!'))
}

/// Where the item whose first attribute begins at `at` ends, past its
/// attributes. An item (`fn`, `mod`, `use`, …) ends at its first `;` or
/// `{…}` outside brackets and parentheses; a `let` at its `;`. A field,
/// variant, match arm, parameter or expression ends at its first `,` or
/// `;` outside brackets, or after a `{…}` nothing continues (`.` but not
/// `..`, `?`, `|`, `=>`, a guard's `if`, `else`, `as`); a block-like
/// statement (`{…}`, `if`, `match`, `for`, `while`, `loop`, a label,
/// `name! {…}`) after its `}`, unless an `else` follows. Any of them ends
/// at a `}`, `)` or `]` it did not open: the end of the struct, call or
/// block it stands in. (A real item's `,` never ends it: `Result<(), E>`
/// holds one.)
fn item_end(code: &str, at: usize) -> usize {
    #[derive(PartialEq)]
    enum Kind {
        Item,
        Let,
        Element,
    }
    let bytes = code.as_bytes();
    let (mut i, mut nesting) = (at, 0usize);
    // Its attributes, each `#[…]`.
    loop {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if !code[i..].starts_with("#[") {
            break;
        }
        while i < bytes.len() {
            match bytes[i] {
                b'[' => nesting += 1,
                b']' => {
                    nesting -= 1;
                    if nesting == 0 {
                        i += 1;
                        break;
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }
    let word = |text: &str| text.split(|c: char| !(c.is_alphanumeric() || c == '_')).next().unwrap_or("").to_owned();
    let rest = &code[i..];
    let kind = if starts_item(rest) {
        Kind::Item
    } else if rest.starts_with("let") && !rest[3..].starts_with(|c: char| c.is_alphanumeric() || c == '_') {
        Kind::Let
    } else {
        Kind::Element
    };
    // A block-like statement (`{…}`, `'label: loop {…}`, `if`, `match`,
    // `for`, `while`, `loop`, `name! {…}`): after its `}` only an `else`
    // goes on; an `if` there is the next statement, not a match guard.
    let first = word(rest);
    let after_first = rest[first.len()..].trim_start();
    let statement = rest.starts_with(['{', '\''])
        || ["if", "match", "for", "while", "loop"].contains(&first.as_str())
        || (!first.is_empty() && after_first.starts_with('!') && after_first[1..].trim_start().starts_with('{'));
    let continues = |after: &str| {
        let after = after.trim_start();
        let next = word(after);
        if statement {
            return next == "else";
        }
        (after.starts_with('.') && !after.starts_with(".."))
            || after.starts_with(['?', '|'])
            || after.starts_with("=>")
            || ["if", "else", "as"].contains(&next.as_str())
    };
    while i < bytes.len() {
        match bytes[i] {
            b'{' if nesting == 0 && kind == Kind::Item => return closing(code, i),
            b'(' | b'[' | b'{' => nesting += 1,
            b')' | b']' | b'}' if nesting == 0 => return i,
            b')' | b']' => nesting -= 1,
            b'}' => {
                nesting -= 1;
                if nesting == 0 && kind == Kind::Element && !continues(&code[i + 1..]) {
                    return i + 1;
                }
            }
            b';' if nesting == 0 => return i + 1,
            b',' if nesting == 0 && kind == Kind::Element => return i + 1,
            _ => {}
        }
        i += 1;
    }
    bytes.len()
}

/// The string literals of a Rust file's production code that name Zeron,
/// by line: never in a comment, and never in an item built only for tests.
fn rust_leaks(source: &str) -> Vec<(usize, String)> {
    let (code, literals) = mask(source);
    let tests = test_items(&code);
    let line_of = |at: usize| source[..at].matches('\n').count() + 1;
    literals
        .into_iter()
        .filter(|literal| !tests.iter().any(|test| test.contains(&literal.start)))
        .filter(|literal| names_zeron(&source[literal.clone()]))
        .map(|literal| (line_of(literal.start), source[literal].to_owned()))
        .collect()
}

/// The lines of a script that name Zeron outside a comment, by line.
fn script_leaks(source: &str) -> Vec<(usize, String)> {
    source
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim_start().starts_with("//") && !line.trim_start().starts_with('*'))
        .filter(|(_, line)| names_zeron(line.split(" // ").next().unwrap_or(line)))
        .map(|(at, line)| (at + 1, line.trim().to_owned()))
        .collect()
}
