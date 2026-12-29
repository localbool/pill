//! A caller's own text said back in a refusal.

/// The most characters of the caller's own text said back: as many as a
/// board label's key may have.
pub(crate) const ECHO_CHARS: usize = 64;

/// `text` as a refusal says it back between backticks: the caller's own, so
/// escaped, no more than [`ECHO_CHARS`] characters of that (a `…` where there
/// was more), with a backtick made a `?`. What the refusal says after it is
/// then never cut off by how long it was.
pub(crate) fn clipped_echo(text: &str) -> String {
    let mut chars = text.chars().map(|c| if c == '`' { '?' } else { c }).flat_map(char::escape_debug);
    let mut said: String = chars.by_ref().take(ECHO_CHARS).collect();
    if chars.next().is_some() {
        said.push('…');
    }
    said
}
