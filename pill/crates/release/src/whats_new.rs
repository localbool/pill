//! What's New: a channel's release notes as people read them.
//!
//! One feed per channel, kept in the repository as
//! `pill/changelog/<channel>.json` and published beside the channel's
//! manifest as `channels/<channel>-whats-new.json`: newest release first,
//! each with a headline, a short summary, a few highlights and grouped
//! sections the app shows collapsed. Every item has a stable `id`, so a
//! member who jumps several versions at once (`1.1` to `1.6`) is shown one
//! update, each item once.
//!
//! [`WhatsNewFeed::validate`] keeps it in plain words: no record ids
//! (`thr_…`, `itm_…`), commit hashes, tracking tags or markup in anything a
//! person reads, and each version of its channel (`-redpill.N` on
//! `redpill`, never on `stable`). [`render_release_markdown`] is what a
//! manifest's `notes` and a GitHub Release carry. A published feed is
//! signed by its channel's key under [`WHATS_NEW_NAMESPACE`] and checked
//! with [`crate::trust::TrustState::verify_whats_new`] before it is shown.

use serde::{Deserialize, Serialize};

use crate::version::Version;
use crate::Error;

/// The feed's shape this build reads and writes.
pub const WHATS_NEW_SCHEMA: u32 = 1;

/// The namespace a feed is signed under, by its channel's release key
/// (`channels/<channel>-whats-new.json.sig`): never a manifest's, so a
/// feed's signature is never taken for a release's, nor the other way.
pub const WHATS_NEW_NAMESPACE: &str = "pill-whats-new";

/// The most a published feed may be, in bytes: what a hub fetches of
/// `channels/<channel>-whats-new.json` at most, and what `pill-release`
/// refuses to validate, sign or publish past. The feed keeps every release
/// and grows with each one, so it has its own room, well above a
/// manifest's.
pub const WHATS_NEW_MOST: u64 = 8 << 20;

/// The size past which `pill-release` warns that a feed is nearing
/// [`WHATS_NEW_MOST`]: time to drop its oldest releases.
pub const WHATS_NEW_WARN: u64 = WHATS_NEW_MOST / 2;

/// The longest `id` a section or an item may have.
const MAX_ID: usize = 80;

/// Whether a feed of `len` bytes may be published: refused past
/// [`WHATS_NEW_MOST`] (no hub would fetch it, and every hub would keep the
/// one it holds), and said with a warning past [`WHATS_NEW_WARN`].
pub fn check_feed_size(len: u64) -> Result<Option<String>, Error> {
    let mib = |n: u64| format!("{:.2} MiB", n as f64 / (1u64 << 20) as f64);
    if len > WHATS_NEW_MOST {
        return Err(bad(format!(
            "the feed is {} ({len} bytes), past the {} a hub fetches: drop its oldest releases",
            mib(len),
            mib(WHATS_NEW_MOST)
        )));
    }
    if len > WHATS_NEW_WARN {
        return Ok(Some(format!(
            "what's new: the feed is {} ({len} bytes), past {} of the {} a hub fetches: drop its oldest releases soon",
            mib(len),
            mib(WHATS_NEW_WARN),
            mib(WHATS_NEW_MOST)
        )));
    }
    Ok(None)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WhatsNewFeed {
    /// [`WHATS_NEW_SCHEMA`].
    pub schema: u32,
    /// `stable` or `redpill` ([`crate::keys::CHANNELS`]).
    pub channel: String,
    /// Newest first.
    pub releases: Vec<WhatsNewRelease>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WhatsNewRelease {
    /// A release version ([`Version::parse`]).
    pub version: String,
    /// `YYYY-MM-DD`, or an ISO-8601 UTC time (`2026-12-09T10:00:00Z`).
    pub released_at: String,
    /// A short headline.
    pub title: String,
    /// One or two sentences in plain English.
    pub summary: String,
    #[serde(default)]
    pub highlights: Vec<WhatsNewItem>,
    #[serde(default)]
    pub sections: Vec<WhatsNewSection>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WhatsNewSection {
    /// A slug: `workspace`, `agents`, `updates`, `fixes`, `performance`,
    /// `security`, `integrations`, `interface`.
    pub id: String,
    /// What people read: `Workspace & Projects`, `Improvements & Fixes`.
    pub title: String,
    pub items: Vec<WhatsNewItem>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WhatsNewItem {
    /// A slug that stays the same from release to release, so an item is
    /// shown once when several versions are read together.
    pub id: String,
    pub title: String,
    pub description: String,
}

impl WhatsNewFeed {
    /// Reads a feed and checks it whole ([`WhatsNewFeed::validate`]): what
    /// `pill-release whats-new validate`, `sign` and `publish` run.
    pub fn parse(bytes: &[u8]) -> Result<WhatsNewFeed, Error> {
        let feed = WhatsNewFeed::read(bytes)?;
        feed.validate()?;
        Ok(feed)
    }

    /// Reads a feed and checks its shape alone
    /// ([`WhatsNewFeed::validate_structure`]), never its wording: what a hub
    /// runs on a feed already signed, so a later build's stricter wording
    /// rules never make it refuse a feed published before them.
    pub fn parse_structural(bytes: &[u8]) -> Result<WhatsNewFeed, Error> {
        let feed = WhatsNewFeed::read(bytes)?;
        feed.validate_structure()?;
        Ok(feed)
    }

    fn read(bytes: &[u8]) -> Result<WhatsNewFeed, Error> {
        serde_json::from_slice(bytes).map_err(|err| Error::Malformed(format!("what's new: {err}")))
    }

    /// Every rule a feed is held to, its shape
    /// ([`WhatsNewFeed::validate_structure`]) and then its wording (no
    /// record ids, commit hashes or tracking tags: [`jargon`]); the first
    /// broken one is answered.
    pub fn validate(&self) -> Result<(), Error> {
        self.validate_structure()?;
        for release in &self.releases {
            let at = format!("v{}", release.version.trim().trim_start_matches('v'));
            if let Some(found) = jargon(&release.version) {
                return Err(bad(format!("{at}: the version says `{found}`: no commit hashes in a release's version")));
            }
            release.lint().map_err(|err| bad(format!("{at}: {err}")))?;
        }
        Ok(())
    }

    /// The rules of a feed's shape: its schema and channel, each version
    /// strict and of the channel, newest first and once each, a real day,
    /// every word a person reads present and free of `<`, slugs for ids,
    /// unique section and item ids, and at least one item per release.
    pub fn validate_structure(&self) -> Result<(), Error> {
        if self.schema != WHATS_NEW_SCHEMA {
            return Err(bad(format!("a feed of shape {}; this build reads shape {WHATS_NEW_SCHEMA}", self.schema)));
        }
        if !crate::keys::CHANNELS.contains(&self.channel.as_str()) {
            return Err(bad(format!("the channel `{}` is not one of {}", self.channel, crate::keys::CHANNELS.join(", "))));
        }
        let mut newer: Option<Version> = None;
        for release in &self.releases {
            let at = format!("v{}", release.version.trim().trim_start_matches('v'));
            let version = Version::parse(&release.version).map_err(|err| bad(format!("{at}: {err}")))?;
            // A Redpill feed lists Redpill builds alone, a stable one never.
            version.check_channel(&self.channel).map_err(|err| bad(format!("{at}: {err}")))?;
            if let Some(above) = &newer {
                if version == *above {
                    return Err(bad(format!("{at} is listed twice")));
                }
                if version > *above {
                    return Err(bad(format!("{at} is listed below v{above}: releases go newest first")));
                }
            }
            newer = Some(version);
            release.validate().map_err(|err| bad(format!("{at}: {err}")))?;
        }
        Ok(())
    }

    /// The release of `version` (`1.2.3` or `v1.2.3`).
    pub fn release(&self, version: &str) -> Option<&WhatsNewRelease> {
        let want = Version::parse(version).ok()?;
        self.releases.iter().find(|r| Version::parse(&r.version).is_ok_and(|v| v == want))
    }

    /// The Markdown of `version`'s release ([`render_release_markdown`]).
    pub fn render_markdown(&self, version: &str) -> Result<String, Error> {
        let release = self.release(version).ok_or_else(|| bad(format!("v{} is not in the {} feed", version.trim().trim_start_matches('v'), self.channel)))?;
        Ok(render_release_markdown(release))
    }

    /// The feed as written to a file: pretty, with a final newline.
    pub fn to_json(&self) -> String {
        let mut text = serde_json::to_string_pretty(self).unwrap_or_default();
        text.push('\n');
        text
    }
}

impl WhatsNewRelease {
    /// Every word a person reads in this release, with where it stands.
    fn copy_fields(&self) -> Vec<(String, &str)> {
        let mut out: Vec<(String, &str)> = vec![("title".into(), &self.title), ("summary".into(), &self.summary)];
        for item in &self.highlights {
            out.push((format!("highlights `{}`: title", item.id), &item.title));
            out.push((format!("highlights `{}`: description", item.id), &item.description));
        }
        for section in &self.sections {
            out.push((format!("section `{}`: title", section.id), &section.title));
            for item in &section.items {
                out.push((format!("section `{}` `{}`: title", section.id, item.id), &item.title));
                out.push((format!("section `{}` `{}`: description", section.id, item.id), &item.description));
            }
        }
        out
    }

    /// The wording rules ([`jargon`]), run after [`WhatsNewRelease::validate`].
    fn lint(&self) -> Result<(), String> {
        for (field, text) in self.copy_fields() {
            if let Some(found) = jargon(text) {
                return Err(format!("{field} says `{found}`: no record ids, commit hashes or tracking tags in What's New, say it in plain words"));
            }
        }
        Ok(())
    }

    fn validate(&self) -> Result<(), String> {
        if !is_release_date(&self.released_at) {
            return Err(format!("released_at `{}` is not a real day as YYYY-MM-DD or an ISO-8601 UTC time", self.released_at));
        }
        copy("title", &self.title)?;
        copy("summary", &self.summary)?;
        let mut items: Vec<String> = Vec::new();
        let mut check_item = |item: &WhatsNewItem, at: &str| -> Result<(), String> {
            slug(&format!("{at}: an item's id"), &item.id)?;
            let at = format!("{at} `{}`", item.id);
            copy(&format!("{at}: title"), &item.title)?;
            copy(&format!("{at}: description"), &item.description)?;
            if items.contains(&item.id) {
                return Err(format!("{at}: the item id is used twice in this release"));
            }
            items.push(item.id.clone());
            Ok(())
        };
        for item in &self.highlights {
            check_item(item, "highlights")?;
        }
        let mut sections: Vec<&str> = Vec::new();
        for section in &self.sections {
            slug("a section's id", &section.id)?;
            let at = format!("section `{}`", section.id);
            if sections.contains(&section.id.as_str()) {
                return Err(format!("{at}: listed twice"));
            }
            sections.push(&section.id);
            copy(&format!("{at}: title"), &section.title)?;
            if section.items.is_empty() {
                return Err(format!("{at}: has no items"));
            }
            for item in &section.items {
                check_item(item, &at)?;
            }
        }
        if items.is_empty() {
            return Err("has no highlight and no section item".into());
        }
        Ok(())
    }
}

/// One release's notes in Markdown: its headline, its version (in its
/// normal form) and day, its summary, the highlights as a list, and each
/// section collapsed (`<details>`), as a GitHub Release and a manifest's
/// `notes` carry them.
pub fn render_release_markdown(release: &WhatsNewRelease) -> String {
    let version = Version::parse(&release.version).map(|v| v.to_string()).unwrap_or_else(|_| release.version.trim().trim_start_matches('v').to_owned());
    let mut out = String::new();
    out.push_str(&format!("## {}\n\n", one_line(&release.title)));
    out.push_str(&format!("_v{version} — {}_\n\n", release.released_at.trim()));
    let summary = one_line(&release.summary);
    // `> 100 MB` opening a line would be a quote in Markdown.
    if summary.starts_with('>') {
        out.push('\\');
    }
    out.push_str(&summary);
    out.push_str("\n\n");
    if !release.highlights.is_empty() {
        out.push_str("### Highlights\n\n");
        for item in &release.highlights {
            out.push_str(&bullet(item));
        }
        out.push('\n');
    }
    for section in &release.sections {
        out.push_str(&format!("<details>\n<summary>{}</summary>\n\n", html_escape(&one_line(&section.title))));
        for item in &section.items {
            out.push_str(&bullet(item));
        }
        out.push_str("\n</details>\n\n");
    }
    let trimmed = out.trim_end().len();
    out.truncate(trimmed);
    out.push('\n');
    out
}

fn bullet(item: &WhatsNewItem) -> String {
    format!("- **{}**: {}\n", one_line(&item.title), one_line(&item.description))
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Text inside an HTML element (`<summary>`).
fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn bad(message: String) -> Error {
    Error::Malformed(format!("what's new: {message}"))
}

/// Words a person reads: not empty, and no markup (no `<`, which opens
/// every tag; `>` alone, as in `> 100 MB`, is a plain word). Wording
/// ([`jargon`]) is [`WhatsNewRelease::lint`]'s.
fn copy(field: &str, text: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err(format!("{field} is empty"));
    }
    if text.contains('<') {
        return Err(format!("{field} has `<`: What's New is plain words, never markup"));
    }
    Ok(())
}

fn slug(field: &str, id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= MAX_ID
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
        && id.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric());
    if ok {
        Ok(())
    } else {
        Err(format!("{field} `{id}` is not a slug (lowercase letters, digits, `-` and `_`, at most {MAX_ID})"))
    }
}

/// `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM:SS` with optional fraction, then `Z`:
/// a day the calendar has (no `02-31`; `02-29` in leap years alone).
fn is_release_date(text: &str) -> bool {
    let b = text.as_bytes();
    let digits = |r: std::ops::Range<usize>| b.get(r).is_some_and(|s| s.iter().all(u8::is_ascii_digit));
    let date = b.len() >= 10 && digits(0..4) && b[4] == b'-' && digits(5..7) && b[7] == b'-' && digits(8..10);
    if !date {
        return false;
    }
    let num = |r: std::ops::Range<usize>| text[r].parse::<u32>().unwrap_or(0);
    let (year, month, day) = (num(0..4), num(5..7), num(8..10));
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    if day == 0 || day > days {
        return false;
    }
    if b.len() == 10 {
        return true;
    }
    let time = b.len() >= 20 && b[10] == b'T' && digits(11..13) && b[13] == b':' && digits(14..16) && b[16] == b':' && digits(17..19);
    if !time || num(11..13) > 23 || num(14..16) > 59 || num(17..19) > 60 {
        return false;
    }
    match &b[19..] {
        [b'Z'] => true,
        [b'.', rest @ .., b'Z'] => !rest.is_empty() && rest.iter().all(u8::is_ascii_digit),
        _ => false,
    }
}

/// Hex-looking names that are words in their own right, any case.
const HEX_WORDS: &[&str] = &["ed25519"];

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// A record id's ULID: 26 Crockford Base32 characters, any case.
fn is_ulid(part: &str) -> bool {
    part.len() == 26 && part.bytes().all(|b| b.is_ascii_digit() || (b.is_ascii_alphabetic() && !matches!(b.to_ascii_uppercase(), b'I' | b'L' | b'O' | b'U')))
}

/// A commit hash, short or whole: 7 to 40 hex digits (or SHA-256's 64)
/// with at least one digit and one letter.
fn is_commit(part: &str) -> bool {
    (part.len() >= 7 && part.len() <= 40 || part.len() == 64)
        && part.bytes().all(|b| b.is_ascii_hexdigit())
        && part.bytes().any(|b| b.is_ascii_digit())
        && part.bytes().any(|b| b.is_ascii_alphabetic())
        && !HEX_WORDS.iter().any(|w| part.eq_ignore_ascii_case(w))
}

/// A function key, `F1` to `F24`: `[F5]`, alone in its brackets, is a key
/// to press, not a tag.
fn is_function_key(token: &str) -> bool {
    token.strip_prefix('F').is_some_and(|n| !n.starts_with('0') && n.parse::<u8>().is_ok_and(|n| (1..=24).contains(&n)))
}

/// An internal tracking tag in brackets: `[B87]`, `[W3]`, `[S1a]`.
fn is_tracking_tag(token: &str) -> bool {
    let b = token.as_bytes();
    let letters = b.iter().take_while(|c| c.is_ascii_uppercase()).count();
    let digits = b[letters..].iter().take_while(|c| c.is_ascii_digit()).count();
    let rest = &b[letters + digits..];
    (1..=3).contains(&letters) && digits >= 1 && (rest.is_empty() || (rest.len() == 1 && rest[0].is_ascii_lowercase()))
}

/// The first raw record id, commit hash or internal tracking tag in
/// `text`, if any:
///
/// - a record id, of any kind and in any case: three letters, `_`, and a
///   26-character ULID (`itm_01M9CMVB1JN47PQABZQVWWG9SF`);
/// - a commit hash: a word of 7 to 40 (or 64) hex digits with a digit and a
///   letter among them, wherever it stands (`67cbf4d`, `(67cbf4d, 1a2b3c4)`,
///   `` `67cbf4d` ``, `…/commit/67cbf4d`, `1.6.0-67cbf4d`), but not a colour
///   (`#fff`, `#4a5b6c`: 3, 4, 6 or 8 hex digits after `#`, which a hash
///   of that length is taken for too) nor `Ed25519`;
/// - a pull request or issue number of three digits or more (`#2246`,
///   `#801`; this repository's are long past a hundred), or a bracketed
///   tracking tag (`[B87]`, `[B87 follow-up 2]`).
///
/// Plain words that happen to be hex (`effaced`, `deadbeef`), names with an
/// underscore (`run_scheduler`), versions (`1.6.0`), dates and numbers, a
/// rank or count (`#1`, `#12`) and a function key alone in its brackets
/// (`[F5]`, `[F12]`, but not `[F2 follow-up]`) are left alone.
pub fn jargon(text: &str) -> Option<String> {
    // Runs of word characters, with where each starts and ends.
    let mut tokens: Vec<(usize, usize)> = Vec::new();
    let mut start = None;
    for (i, c) in text.char_indices() {
        match (is_word(c), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                tokens.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        tokens.push((s, text.len()));
    }
    for &(s, e) in &tokens {
        let token = &text[s..e];
        let before = text[..s].chars().next_back();
        let after = text[e..].chars().next();
        if before == Some('#') {
            // `#2246`: a pull request or issue. `#1`, `#12`: a rank or a
            // count, fine (nothing else a number can be taken for).
            if token.bytes().all(|b| b.is_ascii_digit()) {
                if token.len() >= 3 {
                    return Some(format!("#{token}"));
                }
                continue;
            }
            // `#fff`, `#ffff`, `#4a5b6c`, `#1a2b3c4d`: a colour (3, 4, 6 or
            // 8 hex digits), fine. Any other length (`#67cbf4d`,
            // `#67cbf4d0a1`) or word (`#itm_…`) is read as any other word,
            // so a 7-digit short hash is caught. A hash of 6 or 8 digits
            // after `#` stays a colour: the two cannot be told apart.
            if matches!(token.len(), 3 | 4 | 6 | 8) && token.bytes().all(|b| b.is_ascii_hexdigit()) {
                continue;
            }
        }
        // `[B87]`, or a tag opening a bracket that closes later
        // (`[B87 follow-up 2]`). A function key alone in its brackets
        // (`[F5]`) is a key to press; with more words after it
        // (`[F2 follow-up]`) it is this repository's F series, a tag.
        let closes = after == Some(']') || (after.is_some_and(|c| !is_word(c)) && text[e..].contains(']'));
        let key = after == Some(']') && is_function_key(token);
        if before == Some('[') && closes && !key && is_tracking_tag(token) {
            return Some(format!("[{token}]"));
        }
        let parts: Vec<&str> = token.split('_').collect();
        if parts.windows(2).any(|w| w[0].len() == 3 && w[0].bytes().all(|b| b.is_ascii_alphabetic()) && is_ulid(w[1])) {
            return Some(token.to_owned());
        }
        if let Some(hash) = parts.iter().find(|p| is_commit(p)) {
            return Some((*hash).to_owned());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str) -> WhatsNewItem {
        WhatsNewItem { id: id.into(), title: "Faster project switching".into(), description: "Projects open in half the time on large workspaces.".into() }
    }

    fn release(version: &str) -> WhatsNewRelease {
        WhatsNewRelease {
            version: version.into(),
            released_at: "2026-12-09".into(),
            title: "Smoother updates".into(),
            summary: "Updates now arrive on their own and tell you what changed.".into(),
            highlights: vec![item("auto-updates")],
            sections: vec![WhatsNewSection {
                id: "fixes".into(),
                title: "Improvements & Fixes".into(),
                items: vec![WhatsNewItem { id: "sidebar-flicker".into(), title: "No more sidebar flicker".into(), description: "The sidebar stays put while a project loads.".into() }],
            }],
        }
    }

    fn feed(channel: &str, releases: Vec<WhatsNewRelease>) -> WhatsNewFeed {
        WhatsNewFeed { schema: WHATS_NEW_SCHEMA, channel: channel.into(), releases }
    }

    fn refused(f: &WhatsNewFeed) -> String {
        let err = f.validate().expect_err("refused");
        assert_eq!(err.code(), "malformed");
        err.to_string()
    }

    #[test]
    fn a_good_feed_reads_back_and_renders() {
        let f = feed("redpill", vec![release("1.6.0-redpill.2"), release("v1.6.0-redpill.1+boat"), release("1.5.0-redpill.4")]);
        f.validate().unwrap();
        let back = WhatsNewFeed::parse(f.to_json().as_bytes()).unwrap();
        assert_eq!(back, f);
        let md = f.render_markdown("v1.6.0-redpill.1").unwrap();
        assert!(md.starts_with("## Smoother updates\n\n_v1.6.0-redpill.1 — 2026-12-09_\n\n"), "the normal version, an em dash: {md}");
        assert!(!md.contains('·'), "no mid-dots: {md}");
        assert!(md.contains("### Highlights\n\n- **Faster project switching**: Projects open in half the time on large workspaces.\n"), "{md}");
        assert!(md.contains("<details>\n<summary>Improvements &amp; Fixes</summary>\n\n- **No more sidebar flicker**: The sidebar stays put while a project loads.\n\n</details>"), "{md}");
        assert!(md.ends_with("</details>\n"), "{md:?}");
        assert!(f.render_markdown("1.2.0-redpill.1").is_err());
    }

    #[test]
    fn the_checked_in_changelogs_are_valid() {
        for (channel, text) in [("stable", include_str!("../../../changelog/stable.json")), ("redpill", include_str!("../../../changelog/redpill.json"))] {
            let f = WhatsNewFeed::parse(text.as_bytes()).unwrap();
            assert_eq!(f.channel, channel);
            for r in &f.releases {
                f.render_markdown(&r.version).unwrap_or_else(|e| panic!("{channel} {}: {e}", r.version));
            }
        }
    }

    #[test]
    fn the_shape_and_the_channel_are_checked() {
        let mut f = feed("stable", vec![release("1.0.0")]);
        f.schema = 2;
        assert!(refused(&f).contains("shape 2"));
        for channel in ["beta", "", "Stable"] {
            assert!(refused(&feed(channel, vec![])).contains("channel"), "{channel}");
        }
        // An unknown field (a typo) is refused, not dropped.
        let typo = br#"{"schema":1,"channel":"stable","releases":[],"relases":[]}"#;
        assert!(WhatsNewFeed::parse(typo).is_err());
        assert!(WhatsNewFeed::parse(b"{\"schema\":1,\"channel\":\"stable\"}").is_err(), "releases is needed");
    }

    #[test]
    fn each_version_is_of_its_channel() {
        // A Redpill feed lists Redpill builds alone.
        for bad in ["1.7.0", "1.7.0-rc.1", "1.7.0-redpill.0", "1.7.0-redpill"] {
            assert!(refused(&feed("redpill", vec![release(bad)])).contains("Redpill"), "{bad}");
        }
        // A stable feed never lists one.
        for bad in ["1.7.0-redpill.1", "1.7.0-rc.redpill"] {
            assert!(refused(&feed("stable", vec![release(bad)])).contains("redpill"), "{bad}");
        }
        feed("stable", vec![release("1.7.0"), release("1.7.0-rc.2")]).validate().unwrap();
        feed("redpill", vec![release("1.7.0-redpill.10"), release("1.7.0-redpill.9")]).validate().unwrap();
    }

    #[test]
    fn releases_go_newest_first_once_each_with_good_versions() {
        assert!(refused(&feed("stable", vec![release("1.0.0"), release("1.1.0")])).contains("newest first"));
        assert!(refused(&feed("stable", vec![release("1.1.0"), release("1.1.0")])).contains("twice"));
        assert!(refused(&feed("stable", vec![release("1.1.0"), release("v1.1.0+build.2")])).contains("twice"));
        for bad in ["one point oh", "1.2", "1.2.3-", "1.2.3-<b>", "9_9.0.0"] {
            assert!(refused(&feed("stable", vec![release(bad)])).contains("not a version"), "{bad}");
        }
        // A version that carries a commit hash.
        for bad in ["1.6.0-67cbf4d", "1.6.0+1a2b3c4d5e6f"] {
            assert!(refused(&feed("stable", vec![release(bad)])).contains("commit hashes"), "{bad}");
        }
        feed("stable", vec![release("1.10.0"), release("1.9.0"), release("1.2.0")]).validate().unwrap();
        feed("redpill", vec![release("1.7.0-redpill.10"), release("1.7.0-redpill.2")]).validate().unwrap();
        assert!(refused(&feed("redpill", vec![release("1.7.0-redpill.2"), release("1.7.0-redpill.10")])).contains("newest first"));
    }

    #[test]
    fn released_at_is_a_real_day_or_a_utc_time() {
        for good in ["2026-12-09", "2026-12-09T10:00:00Z", "2026-12-09T23:59:59.123Z", "2028-02-29", "2000-02-29", "2026-04-30", "2026-01-31"] {
            let mut r = release("1.0.0");
            r.released_at = good.into();
            feed("stable", vec![r]).validate().unwrap_or_else(|e| panic!("{good}: {e}"));
        }
        for bad in [
            "", "yesterday", "2026-13-01", "2026-00-10", "2026-12-00", "2026-12-9", "2026-02-31", "2026-02-29", "1900-02-29", "2026-04-31", "2026-06-31",
            "2026-12-09T10:00:00", "2026-12-09T10:00:00+04:00", "2026-12-09 10:00:00Z", "2026-12-09T25:00:00Z", "2026-12-09T10:61:00Z",
        ] {
            let mut r = release("1.0.0");
            r.released_at = bad.into();
            assert!(refused(&feed("stable", vec![r])).contains("released_at"), "{bad}");
        }
    }

    #[test]
    fn every_word_a_person_reads_is_there() {
        #[allow(clippy::type_complexity)]
        let cases: Vec<(&str, Box<dyn Fn(&mut WhatsNewRelease)>)> = vec![
            ("title", Box::new(|r: &mut WhatsNewRelease| r.title = "  ".into()) as Box<dyn Fn(&mut WhatsNewRelease)>),
            ("summary", Box::new(|r: &mut WhatsNewRelease| r.summary = String::new())),
            ("highlights: an item's id", Box::new(|r: &mut WhatsNewRelease| r.highlights[0].id = String::new())),
            ("title is empty", Box::new(|r: &mut WhatsNewRelease| r.highlights[0].title = " ".into())),
            ("description is empty", Box::new(|r: &mut WhatsNewRelease| r.sections[0].items[0].description = String::new())),
            ("a section's id", Box::new(|r: &mut WhatsNewRelease| r.sections[0].id = String::new())),
            ("section `fixes`: title", Box::new(|r: &mut WhatsNewRelease| r.sections[0].title = String::new())),
            ("has no items", Box::new(|r: &mut WhatsNewRelease| r.sections[0].items.clear())),
            ("no highlight and no section item", Box::new(|r: &mut WhatsNewRelease| {
                r.highlights.clear();
                r.sections.clear();
            })),
            ("used twice", Box::new(|r: &mut WhatsNewRelease| r.sections[0].items[0].id = "auto-updates".into())),
            ("listed twice", Box::new(|r: &mut WhatsNewRelease| {
                let again = r.sections[0].clone();
                r.sections.push(WhatsNewSection { items: vec![item("other")], ..again });
            })),
            ("not a slug", Box::new(|r: &mut WhatsNewRelease| r.highlights[0].id = "Auto Updates".into())),
            ("not a slug", Box::new(|r: &mut WhatsNewRelease| r.sections[0].id = "-fixes".into())),
            ("never markup", Box::new(|r: &mut WhatsNewRelease| r.sections[0].title = "Fixes <b>now</b>".into())),
            ("never markup", Box::new(|r: &mut WhatsNewRelease| r.highlights[0].description = "Slower < faster".into())),
            ("never markup", Box::new(|r: &mut WhatsNewRelease| r.title = "<script>".into())),
        ];
        for (want, edit) in cases {
            let mut r = release("1.0.0");
            edit(&mut r);
            let said = refused(&feed("stable", vec![r]));
            assert!(said.contains(want), "{want}: {said}");
        }
        // Highlights alone, or a section alone, is enough.
        let mut only_highlights = release("1.0.0");
        only_highlights.sections.clear();
        let mut only_sections = release("0.9.0");
        only_sections.highlights.clear();
        feed("stable", vec![only_highlights, only_sections]).validate().unwrap();
    }

    #[test]
    fn record_ids_commit_hashes_and_tracking_tags_are_refused_wherever_a_person_reads() {
        let ctc = format!("Saved ctc_01JD{} for later", "0".repeat(22));
        let leaks = [
            "Closed itm_01M9CMVB1JN47PQABZQVWWG9SF for good",
            "Closed ITM_01M9CMVB1JN47PQABZQVWWG9SF for good",
            "Hive (thr_01M9CMW85PBMFVBNGX8PDP8W4M) now answers faster",
            "see rol_01M97F0T2AHPZRGECETSRZ7W64.",
            "Pages like pag_01m9cmvb1jn47pqabzqvwwg9sf open faster",
            "the bch_01M97JDN156SG6Y6BCW7BDJDYG channel",
            ctc.as_str(),
            "Fixed the picker (67cbf4d0a)",
            "Fixed the picker [67cbf4d]",
            "Fixed the picker 67cbf4d0a",
            "Fixed the picker `67cbf4d0a`",
            "as of commit 67cbf4d",
            "as of commit `67cbf4d`",
            "Commit: 67cbf4d0a1",
            "see https://github.com/pill-tech/pill/commit/67cbf4d0a",
            "two fixes (67cbf4d, 1a2b3c4)",
            "landed in df47c9786a1b2c3d4e5f60718293a4b5c6d7e8f9",
            "sha 1a2b3c4d5e",
            "Build 1.6.0-67cbf4d",
            "Fixed the picker (#2246)",
            "See #123 for more",
            "Fixed in #801",
            "Shipped in [F1a]",
            "Closed in [F25]",
            "The [F2 follow-up] fix",
            "Shipped [F1 preflight] today",
            "The [B87] follow-up",
            "Done in [S1a]",
            "The [B87 follow-up 2] fix",
            "Shipped [W3: sync] today",
            "Closed #itm_01M9CMVB1JN47PQABZQVWWG9SF",
            "Landed as #67cbf4d0a1",
            "Landed as #67cbf4d",
            "Fixed in #abcdef0",
        ];
        #[allow(clippy::type_complexity)]
        let fields: Vec<Box<dyn Fn(&mut WhatsNewRelease, &str)>> = vec![
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.title = t.into()) as Box<dyn Fn(&mut WhatsNewRelease, &str)>,
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.summary = t.into()),
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.highlights[0].title = t.into()),
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.highlights[0].description = t.into()),
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.sections[0].title = t.into()),
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.sections[0].items[0].title = t.into()),
            Box::new(|r: &mut WhatsNewRelease, t: &str| r.sections[0].items[0].description = t.into()),
        ];
        for leak in leaks {
            assert!(jargon(leak).is_some(), "{leak}");
            for set in &fields {
                let mut r = release("1.0.0");
                set(&mut r, leak);
                assert!(refused(&feed("stable", vec![r])).contains("plain words"), "{leak}");
            }
        }
    }

    #[test]
    fn plain_english_versions_and_numbers_are_not_mistaken_for_jargon() {
        for fine in [
            "Faster startup in v1.6.0 and 1.10.2",
            "Version 1.7.0-redpill.6 is out",
            "The run_queue is gone; the run_scheduler starts threads sooner",
            "Our accessed, effaced and deadbeef words stay",
            "A decade of defaced facades",
            "Fixed (finally) the sidebar",
            "Over 10000000 messages (12345678) synced",
            "Thread titles like thr_short or itm_ stay",
            "Commit to a plan: the Commit button is clearer",
            "A 40-character note: abcdefghijabcdefghijabcdefghijabcdefghij",
            "Outcomes, runs, roles and asks read plainly",
            "Prices in AED (e.g. 1234.56)",
            "Hex colours like #4a5b6c and #fff are fine",
            "Signed with Ed25519 (ED25519 keys, ed25519)",
            "Apple silicon (M2), B2B teams and 4K screens",
            "We are #1 again",
            "On 2026-12-09 at 10:30, in 2 minutes",
            "Arrays like [1, 2] and [x]",
            "Stable & Redpill: what's new, with ✨ and ünïcode",
            "Uploads > 100 MB resume where they stopped",
            "Colours with alpha like #1a2b3c4d and #fff8 stay",
            "A note in brackets [like this] and [B2B teams]",
            "Press [F5] to reload, [F12] opens the developer tools",
            "Ranked #12 in the store, up from #99",
        ] {
            assert_eq!(jargon(fine), None, "{fine}");
        }
    }

    #[test]
    fn a_function_key_passes_only_alone_in_its_brackets() {
        for key in ["[F1]", "[F5]", "[F12]", "[F24]", "Press [F5] now"] {
            assert_eq!(jargon(key), None, "{key}");
        }
        for tag in ["[F2 follow-up]", "[F1: preflight]", "[F5 fix]", "[F25]", "[F0]", "[F01]", "[F1a]"] {
            assert!(jargon(tag).is_some_and(|f| f.starts_with("[F")), "{tag}: {:?}", jargon(tag));
        }
    }

    #[test]
    fn a_signed_feed_is_read_by_its_shape_alone_so_newer_wording_rules_never_refuse_it() {
        // Wording a stricter linter refuses, in a feed whose shape is good.
        let mut r = release("1.0.0");
        r.summary = "The [B87] follow-up closed itm_01M9CMVB1JN47PQABZQVWWG9SF (67cbf4d0a)".into();
        let f = feed("stable", vec![r]);
        f.validate_structure().unwrap();
        assert!(refused(&f).contains("plain words"), "the full check still lints");
        let text = f.to_json();
        assert_eq!(WhatsNewFeed::parse_structural(text.as_bytes()).unwrap(), f);
        assert!(WhatsNewFeed::parse(text.as_bytes()).is_err());
        // A version with a hash is a wording rule too: the shape is a version.
        WhatsNewFeed::parse_structural(feed("stable", vec![release("1.6.0-67cbf4d")]).to_json().as_bytes()).unwrap();

        // The shape is never relaxed.
        let structural = |f: &WhatsNewFeed| WhatsNewFeed::parse_structural(f.to_json().as_bytes()).expect_err("refused").to_string();
        assert!(structural(&feed("redpill", vec![release("1.0.0")])).contains("Redpill"));
        assert!(structural(&feed("stable", vec![release("1.0.0"), release("1.1.0")])).contains("newest first"));
        assert!(structural(&feed("stable", vec![release("1.0.0"), release("1.0.0")])).contains("twice"));
        let mut markup = release("1.0.0");
        markup.title = "<img src=x>".into();
        assert!(structural(&feed("stable", vec![markup])).contains("markup"));
        let mut day = release("1.0.0");
        day.released_at = "2026-02-31".into();
        assert!(structural(&feed("stable", vec![day])).contains("released_at"));
        let mut empty = release("1.0.0");
        empty.highlights.clear();
        empty.sections.clear();
        assert!(structural(&feed("stable", vec![empty])).contains("no highlight"));
        assert!(WhatsNewFeed::parse_structural(br#"{"schema":2,"channel":"stable","releases":[]}"#).is_err());
        assert!(WhatsNewFeed::parse_structural(br#"{"schema":1,"channel":"stable","releases":[],"extra":1}"#).is_err());
    }

    #[test]
    fn a_greater_than_sign_is_a_plain_word_and_rendered_safely() {
        let mut r = release("1.0.0");
        r.summary = "> 100 MB uploads resume".into();
        r.sections[0].title = "Big & small > tiny".into();
        let f = feed("stable", vec![r]);
        f.validate().unwrap();
        let md = f.render_markdown("1.0.0").unwrap();
        assert!(md.contains("\\> 100 MB uploads resume\n"), "not a quote: {md}");
        assert!(md.contains("<summary>Big &amp; small &gt; tiny</summary>"), "{md}");
    }

    #[test]
    fn a_feed_past_the_most_a_hub_fetches_is_refused_and_one_nearing_it_warned() {
        // Far above a manifest's 1 MiB: room for a year of Redpill builds.
        const { assert!(WHATS_NEW_MOST >= 4 << 20) };
        const { assert!(WHATS_NEW_WARN < WHATS_NEW_MOST) };
        assert_eq!(check_feed_size(0).unwrap(), None);
        assert_eq!(check_feed_size(450_298).unwrap(), None, "today's Redpill feed");
        assert_eq!(check_feed_size((1 << 20) + 1).unwrap(), None, "past 1 MiB is fine");
        assert_eq!(check_feed_size(WHATS_NEW_WARN).unwrap(), None);
        let warned = check_feed_size(WHATS_NEW_WARN + 1).unwrap().expect("warned");
        assert!(warned.contains("oldest releases"), "{warned}");
        assert!(check_feed_size(WHATS_NEW_MOST).unwrap().is_some(), "at the most: warned, not refused");
        let refused = check_feed_size(WHATS_NEW_MOST + 1).unwrap_err().to_string();
        assert!(refused.contains("a hub fetches") && refused.contains(&(WHATS_NEW_MOST + 1).to_string()), "{refused}");
    }
}
