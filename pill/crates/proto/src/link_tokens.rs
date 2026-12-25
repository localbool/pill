//! The keys Pill's own links carry, cut from text that quotes them.
//!
//! Two kinds of link are a secret by themselves, whoever holds one:
//!
//! - a sandbox's private preview, whose address ends in `_token=<key>`;
//! - a file's download link, `https://<relay>/d/<hub_id>/<token>[/<name>]`
//!   (pill-link's `download::parse_download_path`).
//!
//! Pasted into a job's command, one would stay readable in the job's row,
//! its events, and every line that quotes the command, long after the job
//! ran. [`redact`] is the one cut all of those use: both keys, and the user
//! part of any address ([`crate::userinfo::redact`]).

use crate::userinfo;

/// What a key is said as.
pub const HIDDEN: &str = "[redacted]";

/// How a preview's key starts in a query, in any ASCII case, plain or
/// percent-encoded: the marks `pill_sandbox_sdk::redact_url_tokens` hides,
/// here only where a parameter's name starts ([`starts_a_name`]).
const TOKEN_MARKS: [&[u8]; 4] = [b"_token=", b"_token%3d", b"%5ftoken=", b"%5ftoken%3d"];

/// The length of a hub's id (`pill_link_protocol::HubId`): `a-z`, `2-7`.
const HUB_ID_LEN: usize = 32;
/// The shortest token a download link has (`is_card_token`): letters,
/// digits, `-` and `_`. A run longer than the longest is hidden too.
const LINK_TOKEN_LEAST: usize = 16;
/// The shortest text in quotes of its own (`_token="..."`) taken for a key.
const QUOTED_LEAST: usize = 8;
/// The shortest text after `_token==` (a query parameter as HTTPie and xh
/// take it) taken for a key: anything shorter may be a comparison.
const DOUBLED_LEAST: usize = 16;

/// `text` with every key a Pill link carries, and the user part of every
/// `scheme://` address, cut. What is cut once stays as it is when cut again.
///
/// Only a key written out is cut: a variable, a pattern or a format
/// (`_token=$TOKEN`, `_token=[^&]*`, `_token=%s`) is none, and is left. So
/// is a longer name that ends the same (`MAX_TOKEN=4096`): a shell's
/// variable, never a preview's key.
pub fn redact(text: &str) -> String {
    // The user part first: a password may hold a mark, and hiding what
    // follows the mark would hide the `@` that shows it is a password. Then
    // again, for an `@` that only stands in the address once a key's `/` is
    // gone.
    let said = userinfo::redact(text);
    // Preview keys on both sides of the links' too: a link's token may run
    // into a mark, and, once cut, leave one where a name starts.
    let steps: [fn(&str) -> Option<String>; 3] = [cut_preview_keys, cut_link_tokens, cut_preview_keys];
    let mut cut: Option<String> = None;
    for step in steps {
        if let Some(more) = step(cut.as_deref().unwrap_or(&said)) {
            cut = Some(more);
        }
    }
    match cut {
        Some(cut) => userinfo::redact(&cut),
        None => said,
    }
}

/// `text` with the pieces `find` gives (each `start..end`, looked for from
/// a byte on) said as [`HIDDEN`]; none when it gives none.
fn cut_each(text: &str, mut find: impl FnMut(usize) -> Option<(usize, usize)>) -> Option<String> {
    let mut out = String::new();
    let mut at = 0;
    while let Some((start, end)) = find(at) {
        out.push_str(&text[at..start]);
        out.push_str(HIDDEN);
        at = end;
    }
    if at == 0 {
        return None;
    }
    out.push_str(&text[at..]);
    Some(out)
}

/// `text` with the value of every `_token=` cut.
fn cut_preview_keys(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    cut_each(text, |from| {
        (from..bytes.len()).filter(|&i| matches!(bytes[i], b'_' | b'%')).find_map(|i| {
            let mark = TOKEN_MARKS.iter().find(|mark| starts_ci(&bytes[i..], mark))?;
            if !starts_a_name(&bytes[..i]) {
                return None;
            }
            let value = i + mark.len();
            key_at(&text[value..]).map(|(start, end)| (value + start, value + end))
        })
    })
}

/// Whether a parameter's name may start right after `before`: at the start,
/// or after anything but a letter or a digit (`?`, `&`, a quote, a space).
/// One of those written as an escape ends in a letter or a digit, and counts
/// as what it stands for: `%3F` and `%26` in an address, `\u0026` (how JSON
/// is often written with an `&`), `\x26`, `\n`. So does a terminal's colour
/// code, which ends in an `m`.
fn starts_a_name(before: &[u8]) -> bool {
    let Some(last) = before.last() else { return true };
    if !last.is_ascii_alphanumeric() || ends_in_colour(before) {
        return true;
    }
    // The character an escape of `digits` hex digits after `lead` is.
    let escaped = |lead: &[u8], digits: usize| {
        let (head, hex) = before.split_at_checked(before.len().checked_sub(digits)?)?;
        let hex = std::str::from_utf8(hex).ok().filter(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()))?;
        head.ends_with(lead).then(|| u32::from_str_radix(hex, 16).ok()).flatten()
    };
    let stands_for = escaped(b"%", 2).or_else(|| escaped(b"\\u", 4)).or_else(|| escaped(b"\\x", 2));
    match stands_for {
        Some(code) => char::from_u32(code).is_none_or(|c| !c.is_ascii_alphanumeric()),
        None => [&b"\\n"[..], b"\\r", b"\\t"].iter().any(|escape| before.ends_with(escape)),
    }
}

/// Whether `before` ends in a whole colour or style code a terminal reads
/// (`ESC[1;31m`): it is shown as nothing.
fn ends_in_colour(before: &[u8]) -> bool {
    let Some((b'm', code)) = before.split_last() else { return false };
    let numbers = code.iter().rev().take_while(|b| b.is_ascii_digit() || matches!(b, b';' | b':')).count();
    code[..code.len() - numbers].ends_with(b"\x1b[")
}

/// Where the key at the start of `value` (what follows `_token=`) is.
fn key_at(value: &str) -> Option<(usize, usize)> {
    if written_out(value) {
        let end = value
            .char_indices()
            .find(|&(i, c)| matches!(c, '&' | '#' | '"' | '\'' | '`' | '<' | '>' | '\\' | ';' | ')' | '|') || c.is_whitespace() || (c == '%' && matches!(value.as_bytes().get(i + 1..i + 3), Some(b"26" | b"23"))))
            .map_or(value.len(), |(i, _)| i);
        if end > 0 {
            return Some((0, end));
        }
    }
    let key_run = |from: &[u8]| from.iter().take_while(|b| b.is_ascii_alphanumeric() || b"-._~%+/".contains(b)).count();
    // Doubled, as HTTPie and xh take a query parameter: `_token==KEY`.
    if let Some(doubled) = value.strip_prefix('=') {
        let run = key_run(doubled.as_bytes());
        if run >= DOUBLED_LEAST {
            return Some((1, 1 + run));
        }
    }
    // In quotes of its own: `_token="..."`, `_token='...'`, `_token=\"...\"`,
    // `_token=$'...'`. Only where the same quote closes it, so the quote that
    // ends `Q="_token="` never starts one.
    let bytes = value.as_bytes();
    let mut open = usize::from(bytes.first() == Some(&b'$'));
    let escaped = bytes.get(open) == Some(&b'\\');
    open += usize::from(escaped);
    let quote = *bytes.get(open).filter(|b| matches!(b, b'"' | b'\''))?;
    let start = open + 1;
    let run = bytes[start..].iter().take_while(|b| b.is_ascii_alphanumeric() || b"-._~%+/=".contains(b)).count();
    let close = start + run;
    let closed = if escaped { bytes[close..].starts_with(&[b'\\', quote]) } else { bytes.get(close) == Some(&quote) };
    (closed && run >= QUOTED_LEAST).then_some((start, close))
}

/// Whether what `value` starts with is a key as it is, not what stands for
/// one: a variable (`$TOKEN`), a pattern (`[^&]*`), a placeholder
/// (`{token}`, `***`), a comparison (`==`), a format (`%s`), or a key
/// already cut.
fn written_out(value: &str) -> bool {
    match value.as_bytes() {
        [b'$' | b'[' | b'{' | b'(' | b'*' | b'=', ..] => false,
        [b'%', rest @ ..] => matches!(rest, [a, b, ..] if a.is_ascii_hexdigit() && b.is_ascii_hexdigit()),
        _ => true,
    }
}

/// `text` with the token of every `/d/<hub_id>/<token>` cut, its slashes
/// plain, percent-encoded (`%2F`) or JSON-escaped (`\/`).
fn cut_link_tokens(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    cut_each(text, |from| (from..bytes.len()).filter(|&i| matches!(bytes[i], b'/' | b'%' | b'\\')).find_map(|i| link_token_at(bytes, i)))
}

/// Where the token of the download link whose `/d/` starts at `at` is.
fn link_token_at(bytes: &[u8], at: usize) -> Option<(usize, usize)> {
    let d = at + slash(&bytes[at..])?;
    if bytes.get(d) != Some(&b'd') {
        return None;
    }
    let hub = d + 1 + slash(&bytes[d + 1..])?;
    let id = bytes.get(hub..hub + HUB_ID_LEN)?;
    if !id.iter().all(|b| b.is_ascii_lowercase() || (b'2'..=b'7').contains(b)) {
        return None;
    }
    let start = hub + HUB_ID_LEN + slash(&bytes[hub + HUB_ID_LEN..])?;
    let run = bytes[start..].iter().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')).count();
    (run >= LINK_TOKEN_LEAST).then_some((start, start + run))
}

/// The length of the slash `bytes` starts with, if it does.
fn slash(bytes: &[u8]) -> Option<usize> {
    [&b"/"[..], b"\\/", b"%2f"].into_iter().find(|slash| starts_ci(bytes, slash)).map(<[u8]>::len)
}

fn starts_ci(bytes: &[u8], what: &[u8]) -> bool {
    bytes.get(..what.len()).is_some_and(|head| head.eq_ignore_ascii_case(what))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HUB: &str = "abcdefghijklmnopqrstuvwxyz234567";
    const TOKEN: &str = "Q2FyZHNBcmVQdWJsaWNMaW5rAAAA-_BBBBCCCCDDDDEE";

    /// Every text a key is written out in, and what it is said as.
    #[test]
    fn a_previews_key_is_cut_wherever_it_is_written_out() {
        for (text, said) in [
            ("curl https://host:7443/f?_token=abc123&x=1", "curl https://host:7443/f?_token=[redacted]&x=1"),
            (r#"Q="_token=abc123"; curl "$U?$Q""#, r#"Q="_token=[redacted]"; curl "$U?$Q""#),
            ("Q='_token=abc123' curl x", "Q='_token=[redacted]' curl x"),
            ("curl https://h/?a=1&_TOKEN=Abc#top", "curl https://h/?a=1&_TOKEN=[redacted]#top"),
            ("next=https%3A%2F%2Fa%3F_token%3Ds3cr3t%26x%3D1", "next=https%3A%2F%2Fa%3F_token%3D[redacted]%26x%3D1"),
            ("u=%5Ftoken%3Dabc%23top and %5ftoken=def", "u=%5Ftoken%3D[redacted]%23top and %5ftoken=[redacted]"),
            ("x=https://h?_token=a.b-c_d;echo", "x=https://h?_token=[redacted];echo"),
            ("$(curl https://h?_token=abc)", "$(curl https://h?_token=[redacted])"),
            ("[it](https://h?_token=abc) now", "[it](https://h?_token=[redacted]) now"),
            ("curl h?_token=abc|jq .", "curl h?_token=[redacted]|jq ."),
            ("a?_token=one\nb?_token=two\tc", "a?_token=[redacted]\nb?_token=[redacted]\tc"),
            ("a?_token=%2Babc&b", "a?_token=[redacted]&b"),
            ("é _token=x é", "é _token=[redacted] é"),
            (r#"{"url":"https://h?_token=abc\u0026x=1"}"#, r#"{"url":"https://h?_token=[redacted]\u0026x=1"}"#),
            // In quotes of its own.
            (r#"_token="abc12345" run"#, r#"_token="[redacted]" run"#),
            ("_token='abc12345' run", "_token='[redacted]' run"),
            (r#"bash -c "_token=\"abc12345\" run""#, r#"bash -c "_token=\"[redacted]\" run""#),
            ("_token=$'abc12345' run", "_token=$'[redacted]' run"),
            // At the start, and after each thing a name may start after.
            ("_token=abc", "_token=[redacted]"),
            ("https%3a%2f%2fh%3f%5ftoken%3dabc", "https%3a%2f%2fh%3f%5ftoken%3d[redacted]"),
            ("x%3D1%26_token%3Dabc%26y", "x%3D1%26_token%3D[redacted]%26y"),
            ("%22_token%3Dabc %27_token=abc %20_token=abc %3b_token=abc", "%22_token%3D[redacted] %27_token=[redacted] %20_token=[redacted] %3b_token=[redacted]"),
            (r#"{"u":"https://h?x=1\u0026_token=abc"}"#, r#"{"u":"https://h?x=1\u0026_token=[redacted]"}"#),
            (r"'x=1\x26_token=abc' 'a\n_token=abc'", r"'x=1\x26_token=[redacted]' 'a\n_token=[redacted]'"),
            ("é_token=abc -_token=abc", "é_token=[redacted] -_token=[redacted]"),
            // In colour.
            ("\x1b[1m_token=abc", "\x1b[1m_token=[redacted]"),
            ("\x1b[m_token=abc \x1b[1;38:5:9m_token=abc", "\x1b[m_token=[redacted] \x1b[1;38:5:9m_token=[redacted]"),
            // As HTTPie and xh take a query parameter.
            ("http https://h _token==abcdef0123456789 x==1", "http https://h _token==[redacted] x==1"),
        ] {
            assert_eq!(redact(text), said, "{text}");
            assert_eq!(redact(said), said, "cut again: {text}");
        }
    }

    #[test]
    fn a_download_links_token_is_cut_and_the_rest_kept() {
        for (text, said) in [
            (format!("curl -O https://relay.example/d/{HUB}/{TOKEN}/App%20One.ipa"), format!("curl -O https://relay.example/d/{HUB}/[redacted]/App%20One.ipa")),
            (format!("curl 'https://relay.example/d/{HUB}/{TOKEN}' -o a"), format!("curl 'https://relay.example/d/{HUB}/[redacted]' -o a")),
            (format!("P=/d/{HUB}/{TOKEN}"), format!("P=/d/{HUB}/[redacted]")),
            (format!("u=https%3A%2F%2Fr%2Fd%2F{HUB}%2f{TOKEN}%2Fa.zip"), format!("u=https%3A%2F%2Fr%2Fd%2F{HUB}%2f[redacted]%2Fa.zip")),
            (format!(r#"{{"u":"https:\/\/r\/d\/{HUB}\/{TOKEN}\/a.zip"}}"#), format!(r#"{{"u":"https:\/\/r\/d\/{HUB}\/[redacted]\/a.zip"}}"#)),
            // The shortest and longest tokens the relay serves, and two links.
            (format!("/d/{HUB}/{} /d/{HUB}/{}", "a".repeat(16), "b".repeat(128)), format!("/d/{HUB}/[redacted] /d/{HUB}/[redacted]")),
            // Both kinds, and a user part, in one line.
            (format!("curl https://u:pw@h/?_token=abc https://r/d/{HUB}/{TOKEN}"), format!("curl https://***@h/?_token=[redacted] https://r/d/{HUB}/[redacted]")),
        ] {
            assert_eq!(redact(&text), said, "{text}");
            assert_eq!(redact(&said), said, "cut again: {text}");
        }
    }

    /// What holds no key is left word for word.
    #[test]
    fn ordinary_commands_are_left_as_they_are() {
        let long = "x".repeat(44);
        for text in [
            "cargo nextest run -p pill-proto --locked && cargo clippy -- -D warnings".to_owned(),
            "no token here, _token= alone".into(),
            r#"Q="_token=" && echo "$Q""#.into(),
            "curl https://h/?_token=&x=1".into(),
            "curl 'https://h/?token=abc123' --token=abc --token abc".into(),
            r#"curl "https://h/?_token=$TOKEN&x=1" "https://h/?_token=${T}""#.into(),
            "GH_TOKEN=$(gh auth token) make release".into(),
            r#"GH_TOKEN="$(gh auth token)" make release"#.into(),
            "sed -E 's/_token=[^&]*/X/' log.txt".into(),
            r"rg '_token=\w+' src".into(),
            "printf '_token=%s' \"$T\"".into(),
            "python -c 'print(my_token==other)'".into(),
            "python -c 'print(_token==other)'".into(),
            "http https://h _token==$TOKEN".into(),
            // A longer name is another variable, whatever it holds.
            "MAX_TOKEN=4096 make".into(),
            "NEXT_TOKEN=1 MY_TOKEN=abc12345 ./run --csrf_token=off".into(),
            "MY_TOKEN==abcdef0123456789".into(),
            "MAX%5ftoken=4096 x%41_token=4096".into(),
            r"'\u0041_token=4096'".into(),
            // No whole colour code.
            "[1m_token=4096 \x1b[1;xm_token=4096 \x1b[1mMAX_token=4096".into(),
            r#"node -e 'u = "?_token=" + key + "&x=1"'"#.into(),
            "ls /d/data/file.txt ./d/a/b c/d/e/f".into(),
            format!("open https://docs.google.com/document/d/{long}/edit"),
            // Not a hub's id, or not a token's length.
            format!("cat /d/{}/{TOKEN}", "a".repeat(31)),
            format!("cat /d/{}/{TOKEN}", "a".repeat(33)),
            format!("cat /d/{}/{TOKEN}", HUB.to_uppercase()),
            format!("cat /d/{HUB}/readme.md /d/{HUB}/ /d/{HUB}"),
            String::new(),
        ] {
            assert_eq!(redact(&text), text);
        }
    }

    /// A password holding a mark never hides the `@` that shows it is one.
    #[test]
    fn a_password_with_a_mark_in_it_is_cut_whole() {
        assert_eq!(redact("git clone https://bot:p-_token=abc@host/r"), "git clone https://***@host/r");
        assert_eq!(redact("https://a-_token=x/y;z@h"), "https://***@h");
    }

    /// Over any mix of the pieces it reads: never a panic, and what is cut
    /// once stays as it is.
    #[test]
    fn cutting_again_changes_nothing() {
        let link = format!("/d/{HUB}/{TOKEN}");
        let pieces: Vec<&str> = vec![
            "_token=", "_TOKEN%3D", "%5ftoken=", "abc12345", "[redacted]", "***", "$", "\"", "'", "\\", "\\\"", "&", "%26", "%", "%2", ";", ")", "|", " ", "\n", "://", "https://", "@", ":", "/", "//", "?", "#", "=",
            "é", "😀", "%3f", "%41", "\\u0026", "\\u0041", "\\n", "\x1b[1m", "m", "MAX", "-", "==", "/d/", "%2Fd%2F", HUB, TOKEN, &link, "d", "_", "ssh://", "file://",
        ];
        let mut seed: u64 = 0x5eed_1234_abcd_ef01;
        let mut next = || {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) as usize
        };
        for _ in 0..200_000 {
            let text: String = (0..next() % 9 + 1).map(|_| pieces[next() % pieces.len()]).collect();
            let once = redact(&text);
            assert_eq!(redact(&once), once, "{text:?}");
        }
    }
}
