//! A user name, token or password written into an address
//! (`https://user:token@host/org/repo.git`).
//!
//! An address like that hands its secret to wherever it goes: a `git clone`
//! command line, which every process on the machine can read for as long as
//! the clone runs; the clone's `.git/config`, where git keeps it as the
//! clone's remote; the record, and every message that quotes it. A skill's
//! git address with one is refused ([`has_userinfo`]), in every spelling git
//! takes: any scheme, a `<transport>::` in front, the `user@host:path` form,
//! the slashes curl reads past (`https:///user:pass@host`, `https:/...`).
//! git signs in by its own credential helper, or by an SSH key for an SSH
//! address, whose user name alone (`ssh://git@host/...`, `git@host:...`)
//! this leaves alone. A message that quotes an address says it with the user
//! part cut: [`redact_address`] for the address itself, [`redact`] for any
//! other text (what git said).

use std::ops::Range;

/// Whether `address` has a user part git would take a secret from: an `@`
/// in its authority (what follows `scheme://` and any more slashes, up to
/// the first `/`, `?` or `#`, as curl reads it), whatever its scheme or
/// case, with a `<transport>::` in front or not. curl takes one slash too:
/// `http:/`, `https:/`, `ftp:/`, `ftps:/`, or any `scheme:/` behind a
/// transport other than SSH's. `file:///` (git's own, no curl) is read as
/// git reads it. An SSH address (`ssh://`, `git+ssh://`, `ssh+git://`)
/// with a user name and no password (`:` or `%3A`) is no secret; nor is
/// `git@host:path`, but `user:pass@host:path` is. An `@` further on (in a
/// path, a query) is no user part.
pub fn has_userinfo(address: &str) -> bool {
    userinfo_span(address).is_some()
}

/// `address` with the user part [`has_userinfo`] finds cut (`***`): just
/// what it checks, whatever characters a password holds.
pub fn redact_address(address: &str) -> String {
    match userinfo_span(address) {
        Some(span) => format!("{}***{}", &address[..span.start], &address[span.end..]),
        None => address.to_owned(),
    }
}

/// Whether `address`'s user part is the one [`redact_address`] leaves
/// (`***`): an address cut from one that held a user name, token or
/// password. Whatever its form: `https://***@host`, which [`has_userinfo`]
/// finds still, but also `ssh://***@host` and `***@host:path`, which read
/// as a plain user name to it. Given back as a skill's address, it is
/// refused as the whole one was: it is no address anyone can sign in with.
pub fn has_redacted_userinfo(address: &str) -> bool {
    user_part(address).is_some_and(|user| user == "***")
}

/// The user part of `address`, a plain user name too, where
/// [`userinfo_span`] looks for one (its `@` left out): read the same way,
/// with no SSH or `:` rule for which ones hold a secret.
fn user_part(address: &str) -> Option<&str> {
    let trimmed = address.trim();
    let (rest, strict) = match transport_prefix(trimmed) {
        Some(helper) => (&trimmed[helper.len() + 2..], !is_ssh(helper)),
        None => (trimmed, false),
    };
    let url = url_scheme_end(rest)
        .map(|sep| (sep, sep + "://".len()))
        .or_else(|| slash_scheme_end(rest).filter(|&sep| strict || is_curl(&rest[..sep])).map(|sep| (sep, sep + ":".len())));
    let head = match url {
        Some((sep, mut from)) => {
            if strict || !rest[..sep].eq_ignore_ascii_case("file") {
                from += leading_slashes(&rest[from..]);
            }
            authority(&rest[from..])
        }
        None if rest.starts_with('/') || rest.starts_with("~/") => return None,
        None => authority(rest),
    };
    head.rfind('@').map(|at| &head[..at])
}

/// Writes `address` as [`redact_address`] says it: a row's address
/// (`NodeSkill::from`) leaves pill-proto's types never holding the user
/// part [`has_userinfo`] finds, whoever reads it (the record's own copy
/// once it is written again, the change feed, `places.list`, the settings a
/// node is sent, a tool's answer). An address without one is written as it
/// is, so a clean row reads and hashes as it always did.
pub fn serialize_redacted<S: serde::Serializer>(address: &str, serializer: S) -> Result<S::Ok, S::Error> {
    match userinfo_span(address) {
        Some(_) => serializer.serialize_str(&redact_address(address)),
        None => serializer.serialize_str(address),
    }
}

/// Whether `target`, an MCP server's (`McpServer::target`: a command line or
/// an address), is an `http:` or `https:` address with a user part in it,
/// read both as git reads one ([`has_userinfo`]: a user name alone too, or
/// one cut, `***`) and as a URL parser reads one ([`mcp_parser_userinfo`]:
/// the WHATWG URL of Claude Code and OpenCode, the `url` crate of Codex and
/// the node's bridge), in any case, with spaces, tabs or line breaks
/// anywhere. A node would write it into a harness's file of MCP servers,
/// or hand it to its `mcp-http` bridge, which signs in with it; the record,
/// and every screen and message that shows the server, would keep it.
/// Refused, as the hub's own MCP servers refuse one in their `url`: a
/// secret header carries a key there. A command line is left as it is: its
/// words are the server's own to read.
pub fn mcp_address_has_userinfo(target: &str) -> bool {
    mcp_http_scheme(target).is_some() && (has_userinfo(target) || mcp_parser_userinfo(target).is_some())
}

/// An MCP server's target as [`serialize_mcp_target`] writes it: an address
/// [`mcp_address_has_userinfo`] finds a user part in, with that part cut
/// (`***`), as a URL parser reads it and as git does; anything else, a
/// command line too, as it is. Cut again, it is the same.
pub fn redact_mcp_target(target: &str) -> String {
    let Some((chars, from)) = mcp_http_scheme(target) else { return target.to_owned() };
    if !mcp_address_has_userinfo(target) {
        return target.to_owned();
    }
    // Where the authority starts, as a URL parser reads it: all before it
    // (the scheme, its `:` and any `/` or `\`) is kept as it is.
    let authority_start = chars.get(from).map_or(target.len(), |&(at, _)| at);
    let parsed = match mcp_parser_userinfo(target) {
        Some(span) => format!("{}***{}", &target[..span.start], &target[span.end..]),
        None => target.to_owned(),
    };
    // git's reading too, on what the parser's cut left (whose bytes before
    // the authority are the target's own). On an address whose scheme git
    // does not see (`ht<TAB>tps:`, `https:\\`, `https:` with no slash) it
    // takes the scheme for a user name (`user@host:path`): its cut starts
    // at the authority all the same, so what is left still reads as an
    // `http:` address with a user part cut, and is cut to the same again.
    match userinfo_span(&parsed) {
        Some(span) if span.end > authority_start => {
            let start = span.start.max(authority_start);
            format!("{}***{}", &parsed[..start], &parsed[span.end..])
        }
        _ => parsed,
    }
}

/// The characters a URL parser reads in `target`, each with where it is:
/// a tab, a line feed or a carriage return anywhere left out, as WHATWG URL
/// (and the `url` crate) drop them before reading; and those it trims at
/// the start (a C0 control or a space, and any other white space, so as to
/// refuse more rather than less).
fn url_chars(target: &str) -> Vec<(usize, char)> {
    let mut chars: Vec<(usize, char)> = target.char_indices().filter(|&(_, c)| !matches!(c, '\t' | '\n' | '\r')).collect();
    let lead = chars.iter().position(|&(_, c)| c > ' ' && !c.is_whitespace()).unwrap_or(chars.len());
    chars.drain(..lead);
    chars
}

/// Where the authority of an `http:` or `https:` `target` starts among its
/// [`url_chars`], as a URL parser reads it: past the scheme's `:` and any
/// run of `/` and `\` (none too: `https:host` is `https://host` to it).
/// `None` for any other scheme, or no scheme.
fn mcp_http_scheme(target: &str) -> Option<(Vec<(usize, char)>, usize)> {
    let chars = url_chars(target);
    let colon = chars.iter().position(|&(_, c)| c == ':')?;
    let scheme: String = chars[..colon].iter().map(|&(_, c)| c).collect();
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let from = colon + 1 + chars[colon + 1..].iter().take_while(|&&(_, c)| c == '/' || c == '\\').count();
    Some((chars, from))
}

/// The user part of an `http:` or `https:` `target` as a URL parser reads
/// it, by its bytes in `target` (its `@` left out): what comes before the
/// last `@` of the authority, which runs to the first `/`, `\`, `?` or `#`
/// ([`mcp_http_scheme`]). `https://\/u:tok@host`, `https://<TAB>/u:tok@host`
/// and `https:u:tok@host` all sign in as `u` with `tok` there, though git's
/// reading ([`has_userinfo`]) sees no user part in them.
fn mcp_parser_userinfo(target: &str) -> Option<Range<usize>> {
    let (chars, from) = mcp_http_scheme(target)?;
    let authority = &chars[from..];
    let end = authority.iter().position(|&(_, c)| matches!(c, '/' | '\\' | '?' | '#')).unwrap_or(authority.len());
    let at = authority[..end].iter().rposition(|&(_, c)| c == '@')?;
    Some(authority[0].0..authority[at].0)
}

/// Writes an MCP server's target as [`redact_mcp_target`] says it: a row
/// kept before such an address was refused leaves pill-proto's types never
/// holding the secret, whoever reads it (the record's own copy once it is
/// written again, the change feed, the settings a node is sent, an ask's
/// command). A clean target is written as it is.
pub fn serialize_mcp_target<S: serde::Serializer>(target: &str, serializer: S) -> Result<S::Ok, S::Error> {
    if mcp_address_has_userinfo(target) {
        serializer.serialize_str(&redact_mcp_target(target))
    } else {
        serializer.serialize_str(target)
    }
}

/// `text` with the user part of every `scheme://` address in it cut
/// (`***`), so a message or a warning that quotes one (what git said, say)
/// never repeats what it carries: the whole user part, up to the last `@`
/// before the first `/`, `?`, `#` or space after `://` and any more slashes
/// (but `file:///`'s, git's own transport, as [`has_userinfo`]), but an SSH
/// address's user name alone (`ssh://git@host/...`), which is said as it
/// is. Where the address ends in text is a guess, at a space: a quote or a
/// bracket may be a password's, so it cuts past them.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at);
        let mut after = &after["://".len()..];
        out.push_str(before);
        out.push_str("://");
        if !file_in_text(before) {
            let slashes = leading_slashes(after);
            out.push_str(&after[..slashes]);
            after = &after[slashes..];
        }
        let ssh = ssh_in_text(before);
        let host = host_part_in_text(after);
        match host.rfind('@') {
            Some(end) if !ssh || has_colon(&host[..end]) => {
                out.push_str("***");
                rest = &after[end..];
            }
            _ => rest = after,
        }
    }
    out.push_str(rest);
    out
}

/// Where in `address` the user part [`has_userinfo`] refuses is, its `@`
/// left out.
fn userinfo_span(address: &str) -> Option<Range<usize>> {
    let lead = address.len() - address.trim_start().len();
    let trimmed = address.trim();
    // git's `<transport>::<address>`: the address goes to `git remote-<transport>`.
    let (rest, base, strict) = match transport_prefix(trimmed) {
        Some(helper) => (&trimmed[helper.len() + 2..], lead + helper.len() + 2, !is_ssh(helper)),
        None => (trimmed, lead, false),
    };
    // `scheme://`, or curl's `scheme:/` (never `host:/path`, but behind a
    // transport that hands it to curl).
    let url = url_scheme_end(rest)
        .map(|sep| (sep, sep + "://".len()))
        .or_else(|| slash_scheme_end(rest).filter(|&sep| strict || is_curl(&rest[..sep])).map(|sep| (sep, sep + ":".len())));
    if let Some((sep, mut from)) = url {
        let scheme = &rest[..sep];
        // curl reads past any more slashes; git's own `file:///` does not.
        if strict || !scheme.eq_ignore_ascii_case("file") {
            from += leading_slashes(&rest[from..]);
        }
        let authority = authority(&rest[from..]);
        let at = authority.rfind('@')?;
        if !strict && is_ssh(scheme) && !has_colon(&authority[..at]) {
            return None;
        }
        return Some(base + from..base + from + at);
    }
    if rest.starts_with('/') || rest.starts_with("~/") {
        return None;
    }
    // `[user@]host:path`: a user name is no secret, a password (`:`) is.
    let head = authority(rest);
    let at = head.rfind('@')?;
    (strict || has_colon(&head[..at])).then_some(base..base + at)
}

/// The transport git is told to use by a `<transport>::` in front of
/// `address` (`https::https://...`): letters, digits, `+`, `-` and `.`,
/// a letter or digit first.
fn transport_prefix(address: &str) -> Option<&str> {
    let end = address.find("::")?;
    let helper = &address[..end];
    let mut chars = helper.chars();
    let first = chars.next()?;
    (first.is_ascii_alphanumeric() && chars.all(is_scheme_char)).then_some(helper)
}

/// Where `scheme://` ends its scheme in `address`, when it begins with one:
/// a `://` before any `/`. Whatever the scheme is written with, so an odd
/// one (a quote in front) is read as an address too.
fn url_scheme_end(address: &str) -> Option<usize> {
    let at = address.find("://")?;
    (!address[..at].contains('/')).then_some(at)
}

/// Where `scheme:/` ends its scheme in `address`, when it begins with one
/// written with a single slash (or more): letters, digits, `+`, `-` and `.`
/// before the `:`.
fn slash_scheme_end(address: &str) -> Option<usize> {
    let at = address.find(':')?;
    (at > 0 && address[..at].chars().all(is_scheme_char) && address[at + 1..].starts_with('/')).then_some(at)
}

/// A scheme git hands to curl, which reads `scheme:/host` as `scheme://host`.
fn is_curl(scheme: &str) -> bool {
    ["http", "https", "ftp", "ftps"].iter().any(|curl| scheme.eq_ignore_ascii_case(curl))
}

/// How many `/` begin `text`.
fn leading_slashes(text: &str) -> usize {
    text.len() - text.trim_start_matches('/').len()
}

/// Whether `user` holds a `:`, as is or URL-encoded (`%3A`, `%3a`): git
/// decodes an SSH address's user part before handing it on.
fn has_colon(user: &str) -> bool {
    user.contains(':') || user.as_bytes().windows(3).any(|w| w[0] == b'%' && w[1] == b'3' && w[2].eq_ignore_ascii_case(&b'a'))
}

/// What follows `scheme://` up to the first `/`, `?` or `#`: where git
/// looks for a user part (`strcspn(cp, "/?#")`, a `\` in it as any other
/// character).
fn authority(after_scheme: &str) -> &str {
    let end = after_scheme.find(['/', '?', '#']).unwrap_or(after_scheme.len());
    &after_scheme[..end]
}

/// [`authority`], in text: it ends at a space too. A quote or a bracket
/// may be a password's, so they never end it.
fn host_part_in_text(after_scheme: &str) -> &str {
    let end = after_scheme.find(|c: char| matches!(c, '/' | '?' | '#') || c.is_whitespace()).unwrap_or(after_scheme.len());
    &after_scheme[..end]
}

/// Whether the scheme that ends `before` is SSH's, with no other
/// transport's `::` in front of it.
fn ssh_in_text(before: &str) -> bool {
    let scheme = scheme_before(before);
    is_ssh(scheme) && !behind_transport(&before[..before.len() - scheme.len()])
}

/// Whether the scheme that ends `before` is git's own `file`, with no other
/// transport's `::` in front of it.
fn file_in_text(before: &str) -> bool {
    let scheme = scheme_before(before);
    scheme.eq_ignore_ascii_case("file") && !behind_transport(&before[..before.len() - scheme.len()])
}

/// Whether `ahead` ends in a `<transport>::` other than SSH's.
fn behind_transport(ahead: &str) -> bool {
    ahead.strip_suffix("::").is_some_and(|ahead| {
        let helper = scheme_before(ahead);
        !helper.is_empty() && !is_ssh(helper)
    })
}

/// The scheme that ends `before`: its last run of letters, digits, `+`,
/// `-` and `.`. Cut at a character's own boundary, whatever is before it.
fn scheme_before(before: &str) -> &str {
    let start = before.char_indices().rev().find(|&(_, c)| !is_scheme_char(c)).map_or(0, |(at, c)| at + c.len_utf8());
    &before[start..]
}

fn is_scheme_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')
}

/// SSH, which signs in with a key: a user name in its address is no secret.
fn is_ssh(scheme: &str) -> bool {
    ["ssh", "git+ssh", "ssh+git"].iter().any(|ssh| scheme.eq_ignore_ascii_case(ssh))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_with_a_user_part_is_found_in_any_case_and_any_encoding() {
        for address in [
            "https://user:pass@host.example/repo.git",
            "https://token@host.example/repo.git",
            "http://user:pass@host.example/repo.git",
            "HTTPS://user:pass@host.example/repo.git",
            "Http://token@host.example/repo",
            "https://us%65r:p%40ss%3Aword@host.example/repo.git",
            "https://user%3Apass@host.example/repo.git",
            "https://user:p@ss@host.example/repo.git",
            "https://@host.example/repo.git",
            "https://user:pass@host.example",
            "https://user:pass@host.example:8443/repo.git",
            "https://user:pass@host.example?x=1",
            "https://user:pass@host.example#frag",
            "  https://user:pass@host.example/repo.git",
            // `\` is no end of the authority to git.
            "https://user:pass\\@host.example/r.git",
            "https://user:pass@host.example\\repo.git",
        ] {
            assert!(has_userinfo(address), "{address}");
        }
    }

    /// git's other spellings of a transport: a `<transport>::` in front,
    /// ftp(s), SSH with a password, `user:pass@host:path`.
    #[test]
    fn every_transport_git_takes_is_checked() {
        for address in [
            "https::https://user:pass@host.example/r.git",
            "http::http://user:pass@host.example/r.git",
            "HTTPS::https://user:pass@host.example/r.git",
            "https::https://token@host.example/r.git",
            "ftp://token@host.example/r.git",
            "ftps://user:pass@host.example/r.git",
            "FTPS://user:pass@host.example/r.git",
            "ssh://user:pass@host.example/r.git",
            "git+ssh://user:pass@host.example/r.git",
            "ssh+git://user:pass@host.example/r.git",
            "SSH://user:pass@host.example/r.git",
            "user:pass@github.com:org/repo.git",
            "user:p@ss@github.com:org/repo.git",
            "user:token@host.example/path",
            // Any `:` before the `@` is read as a password, a path's too.
            "github.com:org@x/repo.git",
            "user%3Atok@host.example:r.git",
            "ssh://user%3Atok@host.example/r.git",
            "ssh://user%3atok@host.example/r.git",
            "git+ssh://user%3Atok@host.example/r.git",
            // More slashes, or one, after the scheme: curl reads past them.
            "http:///user:pass@host.example/r.git",
            "https:///user:pass@host.example/r.git",
            "HTTPS:///user:pass@host.example/r.git",
            "https:////token@host.example/r.git",
            "ftp:///user:pass@host.example/r.git",
            "ftps:///user:pass@host.example/r.git",
            "https::https:///user:pass@host.example/r.git",
            "ssh:///user:pass@host.example/r.git",
            "https::https:/user:pass@host.example/r.git",
            "http:/user:pass@host.example/r.git",
            "https:/user:pass@host.example/r.git",
            "HTTPS:/token@host.example/r.git",
            "ftp:/user:pass@host.example/r.git",
            "ftps:/user:pass@host.example/r.git",
            "https::myhost:/user@dir/repo.git",
            // git's own file transport is not when another transport reads it.
            "https::file:///user:pass@host.example/r.git",
            "file://user:pass@host.example/r.git",
            // Another transport's SSH address: it is not SSH that reads it.
            "https::ssh://git@host.example/r.git",
            "ext::git@host.example:r.git",
            // A scheme written oddly is a scheme still.
            "“https://user:pass@host.example/r.git",
            "://user:pass@host.example/r.git",
        ] {
            assert!(has_userinfo(address), "{address}");
        }
    }

    #[test]
    fn ssh_and_clean_addresses_are_left_alone() {
        for address in [
            "https://host.example/org/repo.git",
            "http://host.example/org/repo.git",
            "HTTPS://host.example/org/repo.git",
            "https://host.example:8443/org/repo.git",
            "https://host.example/org/repo@v1.git",
            "https://host.example/org/repo.git?ref=a@b",
            "https://host.example/org/repo.git#a@b",
            "https::https://host.example/r.git",
            "ftp://host.example/r.git",
            "git@github.com:org/repo.git",
            "ssh-user@ssh.dev.azure.com:v3/org/proj/repo",
            "git@[::1]:org/repo.git",
            "[git@host:22]:org/repo.git",
            "ssh://git@github.com/org/repo.git",
            "ssh:///git@github.com/org/repo.git",
            "https:///host.example/r.git",
            "https:/host.example/r.git",
            "https::https:///host.example/r.git",
            "myhost:/user@dir/repo.git",
            "myhost:/a:b@dir/repo.git",
            "file:/srv/user@host/repo.git",
            "FILE:///srv/user@host/repo.git",
            "ssh::file:///srv/user@host/repo.git",
            // No `:` before its `@`: a local path, or an SSH host's user name.
            "token@host.example/path.git",
            "ssh://git@github.com:22/org/repo.git",
            "git+ssh://git@github.com/org/repo.git",
            "ssh+git://git@github.com/org/repo.git",
            "ssh::ssh://git@github.com/org/repo.git",
            "file:///srv/user@host/repo.git",
            "/Users/someone/skills/kit",
            "/srv/a:b@c:d",
            "/abs/a:b@c",
            "~/skills/kit",
            "~/a:b@c:d",
            "~/a:b@c",
            "someone/some-skills",
            "",
            "https://",
            "https:",
        ] {
            assert!(!has_userinfo(address), "{address}");
            assert_eq!(redact_address(address), address);
        }
    }

    #[test]
    fn an_address_is_said_without_just_what_is_checked() {
        for (address, said) in [
            ("https://user:pass@host.example/repo.git", "https://***@host.example/repo.git"),
            ("HTTP://token@host.example/repo", "HTTP://***@host.example/repo"),
            ("https://user:p@ss@host.example/repo.git", "https://***@host.example/repo.git"),
            ("https::https://user:pass@host.example/r.git", "https::https://***@host.example/r.git"),
            ("ftp://token@host.example/r.git", "ftp://***@host.example/r.git"),
            ("ssh://user:pass@host.example/r.git", "ssh://***@host.example/r.git"),
            ("user:pass@github.com:org/repo.git", "***@github.com:org/repo.git"),
            ("https://user:pass\\@host.example/r.git", "https://***@host.example/r.git"),
            ("  https://user:pass@host.example/r.git", "  https://***@host.example/r.git"),
            ("http:///user:pass@host.example/r.git", "http:///***@host.example/r.git"),
            ("HTTPS:///user:pass@host.example/r.git", "HTTPS:///***@host.example/r.git"),
            ("ftps:///user:pass@host.example/r.git", "ftps:///***@host.example/r.git"),
            ("https::https:///user:pass@host.example/r.git", "https::https:///***@host.example/r.git"),
            ("https::https:/user:pass@host.example/r.git", "https::https:/***@host.example/r.git"),
            ("https:/user:pass@host.example/r.git", "https:/***@host.example/r.git"),
            ("https::file:///user:pass@host.example/r.git", "https::file:///***@host.example/r.git"),
            ("user:token@host.example/path", "***@host.example/path"),
            ("ssh://user%3Atok@host.example/r.git", "ssh://***@host.example/r.git"),
            ("user%3Atok@host.example:r.git", "***@host.example:r.git"),
        ] {
            assert_eq!(redact_address(address), said, "{address}");
        }
    }

    /// The characters a password may hold, quoted or not: never said.
    const PASSWORDS: [&str; 10] = ["abc;def", "abc,def", "abc'def", "abc(def)", "abc def", "abc\"def", "abc{def}", "abc\\def", "abc<def>", "abc[def]"];

    #[test]
    fn what_is_cut_never_holds_the_secret() {
        for (address, secret) in [
            ("https://user:hunter2@host.example/repo.git", "hunter2"),
            ("https://ghp_abcdef0123456789@host.example/repo.git", "ghp_abcdef0123456789"),
            ("http://user:p%40ss@host.example/repo.git", "p%40ss"),
            ("HTTPS://user:Tok3n@host.example/repo.git", "Tok3n"),
            ("https::https://user:Tok3n@host.example/repo.git", "Tok3n"),
            ("ftps://user:Tok3n@host.example/repo.git", "Tok3n"),
        ] {
            let said = redact(&format!("a skill could not be fetched from {address}: no"));
            assert!(!said.contains(secret), "{said}");
            assert!(said.contains("host.example/repo.git"), "{said}");
            let said = redact_address(address);
            assert!(!said.contains(secret) && said.contains("host.example/repo.git"), "{said}");
        }
        for password in PASSWORDS {
            let address = format!("https://user:{password}@host.example/repo.git");
            assert!(has_userinfo(&address), "{address}");
            let said = redact_address(&address);
            assert_eq!(said, "https://***@host.example/repo.git", "{address}");
            // In text, a space ends an address: one in a password can't be told
            // from it there (an address itself is said by `redact_address`).
            if !password.contains(' ') {
                let said = redact(&format!("fatal: could not read from '{address}': no"));
                assert!(!said.contains(password), "{said}");
                assert!(said.contains("@host.example/repo.git"), "{said}");
            }
        }
    }

    #[test]
    fn a_user_part_is_cut_from_every_address_quoted() {
        assert_eq!(redact("https://user:pass@host.example/repo.git"), "https://***@host.example/repo.git");
        assert_eq!(redact("HTTP://token@host.example/repo"), "HTTP://***@host.example/repo");
        assert_eq!(redact("https://user:p@ss@host.example/repo.git"), "https://***@host.example/repo.git");
        assert_eq!(redact("https://us%65r:p%40ss@host.example:8443/r.git"), "https://***@host.example:8443/r.git");
        assert_eq!(
            redact("fatal: unable to access 'https://user:s3cr3t@host.example/repo.git/': The requested URL returned error: 403"),
            "fatal: unable to access 'https://***@host.example/repo.git/': The requested URL returned error: 403"
        );
        assert_eq!(
            redact("from https://a:b@one.example/x and http://c@two.example/y"),
            "from https://***@one.example/x and http://***@two.example/y"
        );
        assert_eq!(redact("ftp://token@host.example/r.git"), "ftp://***@host.example/r.git");
        assert_eq!(redact("https::https://token@host.example/r.git"), "https::https://***@host.example/r.git");
        assert_eq!(redact("https::ssh://git@host.example/r.git"), "https::ssh://***@host.example/r.git");
        assert_eq!(redact("'https://user:pass@host.example'"), "'https://***@host.example'");
        // An SSH password is cut; its user name alone is no secret.
        assert_eq!(redact("ssh://git:secret@host.example/repo.git"), "ssh://***@host.example/repo.git");
        assert_eq!(redact("ssh://git@github.com/org/repo.git"), "ssh://git@github.com/org/repo.git");
        assert_eq!(redact("git+ssh://git@github.com/org/repo.git"), "git+ssh://git@github.com/org/repo.git");
        assert_eq!(redact("ssh::ssh://git@github.com/org/repo.git"), "ssh::ssh://git@github.com/org/repo.git");
        assert_eq!(redact("git@github.com:org/repo.git"), "git@github.com:org/repo.git");
        assert_eq!(redact("ssh://user%3Atok@host.example/r.git"), "ssh://***@host.example/r.git");
        assert_eq!(redact("ssh://user%3atok@host.example/r.git"), "ssh://***@host.example/r.git");
        // Slashes curl reads past: git says the address as it was given.
        assert_eq!(
            redact("fatal: unable to access 'http:///user:s3cr3t@127.0.0.1:9/org/repo.git/': Failed to connect"),
            "fatal: unable to access 'http:///***@127.0.0.1:9/org/repo.git/': Failed to connect"
        );
        assert_eq!(redact("https:////token@host.example/r.git"), "https:////***@host.example/r.git");
        assert_eq!(redact("https::https:///user:pass@host.example/r.git"), "https::https:///***@host.example/r.git");
        assert_eq!(redact("https::file:///user:pass@host.example/r.git"), "https::file:///***@host.example/r.git");
        assert_eq!(redact("ssh:///git@github.com/org/repo.git"), "ssh:///git@github.com/org/repo.git");
        // Nothing to cut.
        for text in [
            "https://host.example/org/repo.git",
            "https://host.example/a@b",
            "https:///host.example/a@b",
            "file:///srv/user@host/repo.git",
            "FILE:///srv/user@host/repo.git",
            "ssh::file:///srv/user@host/repo.git",
            "no address here",
            "://",
            "a://",
            "https://",
            "https:///",
        ] {
            assert_eq!(redact(text), text);
        }
    }

    /// A character of more than one byte right before a scheme, or around
    /// its `@`, is cut around, never through (#7396 P1-1).
    #[test]
    fn a_character_of_many_bytes_before_a_scheme_is_never_cut_through() {
        assert_eq!(redact("“https://git.example/org/kit”"), "“https://git.example/org/kit”");
        assert!(!has_userinfo("“https://git.example/org/kit”"));
        let said = redact("fatal: 访问https://user:secret@host/repo.git");
        assert_eq!(said, "fatal: 访问https://***@host/repo.git");
        let said = redact("https://u:secret@h/x«https://y");
        assert_eq!(said, "https://***@h/x«https://y");
        for address in ["“https://user:secret@git.example/org/kit”", "https://u:secret@h/x«https://y", "访问https://user:secret@host/repo.git"] {
            assert!(has_userinfo(address), "{address}");
            assert!(!redact_address(address).contains("secret"), "{address}");
            assert!(!redact(address).contains("secret"), "{address}");
        }
    }

    /// A row's address is written as [`redact_address`] says it, whatever
    /// spelling it has; a clean one as it is.
    #[test]
    fn an_address_is_written_as_it_is_said() {
        let write = |address: &str| {
            let mut out = Vec::new();
            serialize_redacted(address, &mut serde_json::Serializer::new(&mut out)).unwrap();
            serde_json::from_slice::<String>(&out).unwrap()
        };
        for address in [
            "https://user:pass@host.example/repo.git",
            "https:///user:pass@host.example/r.git",
            "https::https://user:pass@host.example/r.git",
            "https:/user:pass@host.example/r.git",
            "ssh://user:pass@host.example/r.git",
            "user:pass@github.com:org/repo.git",
            "https::myhost:/user@dir/repo.git",
            "https://user:pass\\@host.example/r.git",
            "https://github.com/org/repo.git",
            "/local/path",
            "file:///srv/user@host/repo.git",
            "myhost:/user@dir/repo.git",
            "git@github.com:org/repo.git",
            "",
        ] {
            assert_eq!(write(address), redact_address(address), "{address}");
            assert!(!has_userinfo(address) || !write(address).contains("pass"), "{address}");
        }
    }

    /// An address cut from one with a user name, token or password, in any
    /// form, is known as cut, SSH's and `user@host:` ones too, which read
    /// as a plain user name to [`has_userinfo`]; no clean one is; and
    /// cutting stays as it was (once is enough).
    #[test]
    fn an_address_cut_is_known_as_cut() {
        for address in [
            "https://user:pass@host.example/repo.git",
            "https:///user:pass@host.example/r.git",
            "https::https://user:pass@host.example/r.git",
            "https:/user:pass@host.example/r.git",
            "HTTPS://user:pass@host.example/r.git",
            "ftp://pass@host.example/r.git",
            "ssh://user:pass@host.example/r.git",
            "git+ssh://user:pass@host.example/r.git",
            "ssh+git://user:pass@host.example/r.git",
            "ssh://user%3Apass@host.example/r.git",
            "user:pass@github.com:org/repo.git",
            "https::myhost:/user@dir/repo.git",
            "https://user:pass\\@host.example/r.git",
            "https://user:p;a,(s)s@host.example/r.git",
            "  https://user:pass@host.example/r.git  ",
        ] {
            assert!(has_userinfo(address), "{address}");
            let said = redact_address(address);
            assert!(!said.contains("pass") && !said.contains("p;a"), "{address}: {said}");
            assert!(has_redacted_userinfo(&said), "{address}: cut as {said}");
            assert_eq!(redact_address(&said), said, "{address}: cut once");
        }
        for cut in ["ssh://***@host.example/r.git", "git+ssh://***@host.example/r.git", "ssh+git://***@host.example/r.git", "***@host.example:path/r.git", "***@host.example/path", "https://***@github.com/org/r.git"] {
            assert!(has_redacted_userinfo(cut), "{cut}");
            assert_eq!(redact_address(cut), cut, "{cut}: cut once");
        }
        for clean in [
            "git@github.com:org/r.git",
            "ssh://git@h/r.git",
            "git+ssh://git@github.com/org/repo.git",
            "https://github.com/org/r.git",
            "/local/path",
            "~/skills/kit",
            "file:///srv/***@host/repo.git",
            "myhost:/user@dir/repo.git",
            "https://github.com/org/***@r.git",
            "***",
            "",
        ] {
            assert!(!has_redacted_userinfo(clean), "{clean}");
        }
    }

    /// Every string of the pieces an address is cut at, many-byte
    /// characters among them, up to four pieces long, and longer ones drawn
    /// from them: never a panic, and what is found is cut.
    #[test]
    fn no_string_panics() {
        const PIECES: [&str; 25] = [
            "“", "«", "访", "é", "😀", "（", "://", "::", "@", ":", "/", "\\", "?", "#", " ", "a", "https", "ssh", "+", "~/", "'", "secret", ":/", "file",
            "%3A",
        ];
        let check = |text: &str| {
            let _ = redact(text);
            let _ = has_userinfo(text);
            let said = redact_address(text);
            if has_userinfo(text) {
                assert!(said.contains("***"), "{text:?} said as {said:?}");
            } else {
                assert_eq!(said, text, "nothing to cut");
            }
            // Cut once, nothing more is found to cut: what the hub scrubs
            // from a kept row at start stays as it is at every start after.
            assert_eq!(redact_address(&said), said, "{text:?} cut again");
            // And it is another address than the whole one: a node that
            // cloned from the whole one takes that clone away (an `ssh://`
            // or `user@host:` one cut reads as a plain user name, `***`, and
            // is never the one it cloned from).
            assert!(!has_userinfo(text) || said != text, "{text:?} said as itself");
        };
        let mut text = String::new();
        for a in PIECES {
            for b in PIECES {
                for c in PIECES {
                    for d in PIECES {
                        text.clear();
                        text.extend([a, b, c, d]);
                        check(&text);
                    }
                }
            }
        }
        // Longer ones, drawn the same way every run.
        let mut seed: u64 = 0x5eed_1234_abcd_ef01;
        for _ in 0..20_000 {
            text.clear();
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            for _ in 0..(seed >> 60) + 4 {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                text.push_str(PIECES[(seed >> 33) as usize % PIECES.len()]);
            }
            check(&text);
        }
    }

    /// An MCP server's address with a user part, in any case and spelling a
    /// URL parser reads, is found and cut, never repeated; a clean address,
    /// one with an `@` past its host, and a command line (whose words are
    /// the server's own, a database's address too) are left as they are.
    #[test]
    fn an_mcp_address_with_a_user_part_is_found_and_cut() {
        for (target, secret, said) in [
            ("https://user:mcp-a@mcp.example/mcp", "mcp-a", "https://***@mcp.example/mcp"),
            ("http://mcp-b@127.0.0.1:8080/mcp", "mcp-b", "http://***@127.0.0.1:8080/mcp"),
            ("HTTPS://user:mcp-c@mcp.example/mcp", "mcp-c", "HTTPS://***@mcp.example/mcp"),
            ("  Http://user:mcp-d@mcp.example  ", "mcp-d", "  Http://***@mcp.example  "),
            ("https:///user:mcp-e@mcp.example/mcp", "mcp-e", "https:///***@mcp.example/mcp"),
            ("https://us%65r:mcp%40f@mcp.example/mcp", "mcp%40f", "https://***@mcp.example/mcp"),
            ("https://user:p@ss-g@mcp.example/mcp?key=1#x", "ss-g", "https://***@mcp.example/mcp?key=1#x"),
            ("https://user:mcp-h\\@mcp.example/mcp", "mcp-h", "https://***@mcp.example/mcp"),
            ("https:/user:mcp-i@mcp.example/mcp", "mcp-i", "https:/***@mcp.example/mcp"),
            ("https://***@mcp.example/mcp", "", "https://***@mcp.example/mcp"),
            // As a URL parser reads them (WHATWG URL, the `url` crate): any
            // run of `/` and `\` after the scheme, none at all, and a tab or
            // a line break anywhere, dropped before it reads.
            ("https://\\/user:mcp-j@mcp.example/mcp", "mcp-j", "https://\\/***@mcp.example/mcp"),
            ("https:///\\/user:mcp-k@mcp.example/mcp", "mcp-k", "https:///\\/***@mcp.example/mcp"),
            ("https://\t/user:mcp-l@mcp.example/mcp", "mcp-l", "https://\t/***@mcp.example/mcp"),
            ("https://\n/user:mcp-m@mcp.example/mcp", "mcp-m", "https://\n/***@mcp.example/mcp"),
            ("https://\r\n/user:mcp-n@mcp.example/mcp", "mcp-n", "https://\r\n/***@mcp.example/mcp"),
            ("https:\\\\user:mcp-o@mcp.example/mcp", "mcp-o", "https:\\\\***@mcp.example/mcp"),
            ("https:user:mcp-p@mcp.example/mcp", "mcp-p", "https:***@mcp.example/mcp"),
            ("ht\ttps://user:mcp-q@mcp.example/mcp", "mcp-q", "ht\ttps://***@mcp.example/mcp"),
            ("https://us\ter:mc\np-r@mcp.example/mcp", "mc\np-r", "https://***@mcp.example/mcp"),
            ("\u{1}https://user:mcp-s@mcp.example/mcp", "mcp-s", "\u{1}https://***@mcp.example/mcp"),
            ("https://\\/***@mcp.example/mcp", "", "https://\\/***@mcp.example/mcp"),
        ] {
            assert!(mcp_address_has_userinfo(target), "{target}");
            assert_eq!(redact_mcp_target(target), said, "{target}");
            if !secret.is_empty() {
                assert!(!redact_mcp_target(target).contains(secret), "{target}");
            }
            let written = serde_json::to_string(&Written(target.to_owned())).unwrap();
            assert_eq!(written, serde_json::to_string(said).unwrap(), "{target}");
        }
        for target in [
            "https://mcp.example/mcp",
            "HTTP://127.0.0.1:18776/mcp",
            "https://mcp.example/@scope/mcp?by=a@b#c@d",
            "npx -y @modelcontextprotocol/server-postgres postgresql://user:pass@localhost/db",
            "mcp-remote https://user:pass@mcp.example/mcp",
            "gh-mcp --stdio",
            "",
        ] {
            assert!(!mcp_address_has_userinfo(target), "{target}");
            assert_eq!(redact_mcp_target(target), target);
            assert_eq!(serde_json::to_string(&Written(target.to_owned())).unwrap(), serde_json::to_string(target).unwrap());
        }
        // Cut once, each reads as cut, and cuts to the same again.
        for target in ["https://\\/user:x@h/mcp", "https://\t/user:x@h", "https:user:x@h", "https://user:x\\@h/mcp", "ht\ttps://user:x@h/mcp", "\tHTTP://user:x@h", "https:\\\\user:x@h/mcp"] {
            let once = redact_mcp_target(target);
            assert!(mcp_address_has_userinfo(&once), "{target}");
            assert_eq!(redact_mcp_target(&once), once, "{target}");
        }
        // One only git's reading finds a user part in, or the parser's and
        // git's each a different one: cut from where the authority starts,
        // its scheme kept, so it still reads as an `http:` address cut.
        for (target, secret, said) in [
            ("https:\\\\a\\b:pw-only-git@host/mcp", "pw-only-git", "https:\\\\***@host/mcp"),
            ("http:mcp.example\\mcp@x", "mcp.example", "http:***@x"),
            ("https:\\\\u:p1-sec@a\\b:p2-sec@host/mcp", "-sec", "https:\\\\***@host/mcp"),
            ("ht\ttps:\\\\a\\b:pw-tab@host/mcp", "pw-tab", "ht\ttps:\\\\***@host/mcp"),
            ("  HTTPS:a\\b:pw-lead@host/mcp", "pw-lead", "  HTTPS:***@host/mcp"),
        ] {
            assert!(mcp_address_has_userinfo(target), "{target}");
            let cut = redact_mcp_target(target);
            assert_eq!(cut, said, "{target}");
            assert!(!cut.contains(secret), "{target}: {cut}");
            assert!(mcp_address_has_userinfo(&cut), "{target}: {cut} still reads as cut");
            assert!(mcp_http_scheme(&cut).is_some(), "{target}: {cut} still an http address");
            assert_eq!(redact_mcp_target(&cut), cut, "{target}: cut once");
        }
    }

    /// Over many spellings, a parser's and git's together: every MCP
    /// address found with a user part is cut keeping its scheme, still
    /// reads as cut, cuts to the same again and never holds the secret; any
    /// other is left as it is.
    #[test]
    fn every_mcp_cut_keeps_its_scheme_and_reads_as_cut() {
        let leads = ["", "  ", "\t", "\u{1}"];
        let schemes = ["http", "https", "HTTPS", "ht\ttps"];
        let gaps = ["", "/", "//", "///", "\\", "\\\\", "\\/", "/\\", "/\t/", "\n//"];
        // `u:tok@a\b:pth@`: where a parser's authority ends at the `\` and
        // git sees no user part (`https:\/`, `https:/<TAB>/`), `b:pth@` is
        // in the path, no one's user part, and is left.
        let users = ["", "u@", "u:tok@", ":tok@", "a\\b:tok@", "u:tok@a\\b:pth@", "us\ter:t\nok@", "u:t{o}k@"];
        let hosts = ["mcp.example", "127.0.0.1:8080", "x\\mcp@y"];
        let tails = ["", "/mcp", "/mcp?k=1#f@g", "\\mcp"];
        let mut cut_any = 0;
        for lead in leads {
            for scheme in schemes {
                for gap in gaps {
                    for user in users {
                        for host in hosts {
                            for tail in tails {
                                let target = format!("{lead}{scheme}:{gap}{user}{host}{tail}");
                                if !mcp_address_has_userinfo(&target) {
                                    assert_eq!(redact_mcp_target(&target), target, "{target:?}");
                                    continue;
                                }
                                cut_any += 1;
                                let cut = redact_mcp_target(&target);
                                assert!(mcp_http_scheme(&cut).is_some(), "{target:?} -> {cut:?}: its scheme kept");
                                assert!(mcp_address_has_userinfo(&cut), "{target:?} -> {cut:?}: still reads as cut");
                                assert_eq!(redact_mcp_target(&cut), cut, "{target:?}: cut once");
                                for secret in ["tok", "t\nok", "t{o}k"] {
                                    assert!(!cut.contains(secret), "{target:?} -> {cut:?}");
                                }
                            }
                        }
                    }
                }
            }
        }
        assert!(cut_any > 1000, "{cut_any}");
    }

    #[derive(serde::Serialize)]
    struct Written(#[serde(serialize_with = "written_target")] String);

    #[allow(clippy::ptr_arg)]
    fn written_target<S: serde::Serializer>(target: &String, serializer: S) -> Result<S::Ok, S::Error> {
        serialize_mcp_target(target, serializer)
    }
}
