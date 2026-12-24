//! The engine is Zeron's (`crates/`, `docs/fork-patches.md`), and some of
//! what it says still names Zeron. Text the engine or a harness says that
//! the node passes on to the hub (an error, a reason, an instruction) is
//! said in Pill's name here, at the boundary. Never applied to a person's
//! words, an agent's, or a command's output.

/// `text` with the brand word `Zeron` or `zeron`, standing alone (also as
/// `Zeron's`), said as `Pill`. A word that is part of something else is
/// left as it is: an identifier, path, URL, file name or address
/// (`.zeron`, `zeron-proto`, `zeron_harness`, `ZERON_DATA_DIR`, `/zeron`,
/// `zeron.exe`, `C:\Zeron\`, `x@zeron`), and anything in a code span
/// (`` `zeron mcp` ``).
pub(crate) fn pill_brand_text(text: &str) -> String {
    if !text.contains("eron") {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut in_code = false;
    let mut prev: Option<char> = None;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if c == '`' {
            in_code = !in_code;
        } else if !in_code && (rest.starts_with("Zeron") || rest.starts_with("zeron")) && standalone(prev, &rest[5..]) {
            out.push_str("Pill");
            prev = Some('n');
            rest = &rest[5..];
            continue;
        }
        out.push(c);
        prev = Some(c);
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// Whether the word between `prev` and `after` stands alone: not joined to
/// a name, path or address on either side. A `.` or `:` after it ends a
/// sentence or clause, unless a name or path goes on past it (`zeron.exe`,
/// `zeron://`).
fn standalone(prev: Option<char>, after: &str) -> bool {
    let joins = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '/' | '\\' | '@' | '$');
    if prev.is_some_and(|c| joins(c) || c == '.') {
        return false;
    }
    let mut next = after.chars();
    match next.next() {
        None => true,
        Some(c) if joins(c) => false,
        Some('.' | ':') => !next.next().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '/')),
        Some(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::pill_brand_text;

    #[test]
    fn the_brand_word_alone_is_said_as_pill() {
        for (said, told) in [
            ("Update Zeron to install this release", "Update Pill to install this release"),
            ("Usage format changed — update zeron", "Usage format changed — update Pill"),
            ("around Zeron's data", "around Pill's data"),
            ("zeron's own loopback", "Pill's own loopback"),
            ("Zeron", "Pill"),
            ("return to Zeron.", "return to Pill."),
            ("Sign in to Zeron:\n\n  https://example.com", "Sign in to Pill:\n\n  https://example.com"),
            ("(the person changes the rest in Zeron)", "(the person changes the rest in Pill)"),
            ("Zeron or zeron, \"Zeron\" and 'zeron'", "Pill or Pill, \"Pill\" and 'Pill'"),
            ("Zeron — host", "Pill — host"),
            ("a Zeron… process", "a Pill… process"),
        ] {
            assert_eq!(pill_brand_text(said), told, "{said}");
        }
    }

    #[test]
    fn names_paths_urls_and_code_are_kept() {
        for kept in [
            "~/.zeron/worktrees/app/main",
            "zeron-proto",
            "zeron_harness::acp",
            "ZERON_DATA_DIR",
            "ZERON",
            "Zeronic",
            "the zerons",
            "/opt/zeron/zeron",
            "https://github.com/acme/zeron",
            "https://zeron.dev/docs",
            "zeron.exe",
            "zeron://chat/1",
            "zeron-file:notes.md",
            "C:\\Program Files\\Zeron\\zeron.exe",
            "mail ops@zeron",
            "branch zeron/feature",
            "run `zeron mcp` first",
            "```\nZeron\n```",
            "$zeron",
            "no brand at all",
            "",
        ] {
            assert_eq!(pill_brand_text(kept), kept, "{kept}");
        }
    }

    #[test]
    fn prose_beside_kept_names_is_still_said_as_pill() {
        assert_eq!(
            pill_brand_text("Zeron can't read ~/.zeron/config.json: run `zeron doctor`, then restart Zeron."),
            "Pill can't read ~/.zeron/config.json: run `zeron doctor`, then restart Pill."
        );
        assert_eq!(pill_brand_text("Zeron's ZERON_DATA_DIR (zeron-proto) is set"), "Pill's ZERON_DATA_DIR (zeron-proto) is set");
    }
}
