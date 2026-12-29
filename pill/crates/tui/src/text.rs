//! Text from outside (a device's name, a log line, a machine's name) made
//! safe to draw, and the few ways values are written.

use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// `text` with nothing in it that moves the cursor, changes a colour, turns
/// the reading direction or cannot be seen. What a waiting screen calls
/// itself is its own to choose, and is shown beside Approve: it must never
/// draw over that. Whole escape sequences go, not their first byte alone.
pub fn clean(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut at = 0;
    // Marks that sit on the letter before them, in a row.
    let mut marks = 0;
    while at < chars.len() {
        let c = chars[at];
        if let Some(past) = sequence(&chars, at) {
            at = past;
            continue;
        }
        at += 1;
        if c.is_whitespace() || c == '\u{2028}' || c == '\u{2029}' {
            if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
            marks = 0;
        } else if c.is_control() || unseen(c) {
        } else if c.width() == Some(0) {
            marks += 1;
            if marks <= 2 && !out.is_empty() {
                out.push(c);
            }
        } else {
            marks = 0;
            out.push(c);
        }
    }
    out.truncate(out.trim_end().len());
    out
}

/// Where the escape sequence starting at `at` ends, if one does start there:
/// the 7-bit forms (`ESC [`) and the 8-bit ones (`U+009B`) alike.
fn sequence(chars: &[char], at: usize) -> Option<usize> {
    let (kind, from) = match chars[at] {
        '\u{1b}' => (*chars.get(at + 1)?, at + 2),
        '\u{9b}' => ('[', at + 1),
        '\u{9d}' => (']', at + 1),
        '\u{90}' => ('P', at + 1),
        '\u{98}' => ('X', at + 1),
        '\u{9e}' => ('^', at + 1),
        '\u{9f}' => ('_', at + 1),
        _ => return None,
    };
    match kind {
        '[' => {
            let end = (from..chars.len()).find(|&i| !matches!(chars[i], ' '..='?'));
            Some(match end {
                Some(i) if matches!(chars[i], '@'..='~') => i + 1,
                Some(i) => i,
                None => chars.len(),
            })
        }
        // A string to its end (BEL or ST). One never ended hides nothing:
        // only its start goes, and the rest is shown as the words it is.
        ']' | 'P' | 'X' | '^' | '_' => {
            for i in from..chars.len() {
                match chars[i] {
                    '\u{7}' | '\u{9c}' => return Some(i + 1),
                    '\u{1b}' if chars.get(i + 1) == Some(&'\\') => return Some(i + 2),
                    _ => {}
                }
            }
            Some(from)
        }
        ' '..='/' => Some((from + 1).min(chars.len())),
        '0'..='~' => Some(from),
        _ => Some(at + 1),
    }
}

/// Characters with no ink of their own that change how others read: bidi
/// controls, joiners, fillers, tags and variation selectors. All that the
/// record refuses in a label (`unseen` in its `reduce/places.rs`), and the
/// joiners it lets by: here a name is shown beside Approve.
fn unseen(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}'
        | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{3164}'
        | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
        | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// How many columns `text` takes.
pub fn width(text: &str) -> usize {
    text.width()
}

/// `text` cut to `columns`, ending in `…` when anything was cut.
pub fn fit(text: &str, columns: usize) -> String {
    if text.width() <= columns {
        return text.to_owned();
    }
    let mut out = String::new();
    let mut used = 0;
    for c in text.chars() {
        let wide = c.width().unwrap_or(0);
        if used + wide + 1 > columns {
            break;
        }
        used += wide;
        out.push(c);
    }
    if columns > 0 {
        out.push('…');
    }
    out
}

/// `text` cut in its middle: two names that differ at the end stay two.
pub fn fit_middle(text: &str, columns: usize) -> String {
    if text.width() <= columns || columns < 5 {
        return fit(text, columns);
    }
    let tail = (columns - 1) / 2;
    let mut end = String::new();
    for c in text.chars().rev() {
        if end.width() + c.width().unwrap_or(0) > tail {
            break;
        }
        end.insert(0, c);
    }
    let head = fit(text, columns - end.width());
    format!("{head}{end}")
}

/// `text` broken at spaces into lines of at most `columns`.
pub fn wrap(text: &str, columns: usize) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for word in text.split(' ') {
        match lines.last_mut() {
            Some(line) if line.width() + 1 + word.width() <= columns => {
                line.push(' ');
                line.push_str(word);
            }
            _ => lines.push(fit(word, columns)),
        }
    }
    lines
}

/// How long something has run: `12 days`.
pub fn lasted(ms: i64) -> String {
    let minutes = (ms / 60_000).max(1);
    let (n, one, many) = match minutes {
        m if m < 60 => return format!("{m} min"),
        m if m < 48 * 60 => (m / 60, "hour", "hours"),
        m => (m / (24 * 60), "day", "days"),
    };
    format!("{n} {}", if n == 1 { one } else { many })
}

/// When something was last seen: `Now`, `2 min ago`.
pub fn ago(then: Option<i64>, now: i64) -> String {
    match then {
        None => "Not yet".into(),
        Some(then) if now - then < 60_000 => "Now".into(),
        Some(then) => format!("{} ago", lasted(now - then)),
    }
}

/// What is left of a wait: `2:41`.
pub fn countdown(ms: i64) -> String {
    // The last second shows as 0:01, not 0:00.
    let seconds = (ms.max(0) + 999) / 1000;
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

/// `path` with the home folder as `~`.
pub fn tilde(path: &str, home: &str) -> String {
    match path.strip_prefix(home) {
        Some("") => "~".into(),
        Some(rest) if rest.starts_with('/') && home.len() > 1 => format!("~{rest}"),
        _ => path.to_owned(),
    }
}

/// `text` as one word of a shell's: it is copied, and pasted into one.
pub fn shell_word(text: &str) -> String {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"@.:_-%+/".contains(&b);
    if !text.is_empty() && text.bytes().all(plain) { text.to_owned() } else { format!("'{}'", text.replace('\'', "'\\''")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_one_word_of_the_shells() {
        assert_eq!(shell_word("sam@atlas.lan"), "sam@atlas.lan");
        assert_eq!(shell_word("sam@fe80::1%eth0"), "sam@fe80::1%eth0");
        assert_eq!(shell_word("/srv/pill"), "/srv/pill");
        assert_eq!(shell_word("sam@a; rm -rf ~"), "'sam@a; rm -rf ~'");
        assert_eq!(shell_word("sam@it's"), "'sam@it'\\''s'");
    }

    #[test]
    fn what_a_waiting_screen_says_of_itself_cannot_draw() {
        for (given, shown) in [
            ("iPhone", "iPhone"),
            ("\x1b[2J\x1b[HApproved", "Approved"),
            ("\x1b[31mred\x1b[0m", "red"),
            ("a\x1b]0;title\x07b", "ab"),
            ("a\x1b]8;;https://evil.example\x1b\\b", "ab"),
            ("a\u{9b}2Jb", "ab"),
            ("a\u{9d}0;t\u{9c}b", "ab"),
            ("a\x1bP1$r\x1b\\b", "ab"),
            ("a\x1b(0b", "ab"),
            ("a\x1bcb", "ab"),
            ("a\x1b", "a"),
            ("a\r\nb\tc\x08\x7f", "a b c"),
            // Never ended: its words are shown, not hidden.
            ("a\x1b]0;rest", "a0;rest"),
            ("a\x1b[31", "a"),
            // Text turned round, and characters nobody sees.
            ("\u{202e}enohPi", "enohPi"),
            ("i\u{200b}Ph\u{2066}one\u{feff}", "iPhone"),
            ("a\u{e0041}\u{fe0f}b", "ab"),
            ("  Sam's   iPhone  ", "Sam's iPhone"),
            ("Café \u{6c99}\u{7bb1}", "Café \u{6c99}\u{7bb1}"),
        ] {
            assert_eq!(clean(given), shown, "{given:?}");
        }
        // Stacked marks climb over the rows above: two are kept.
        assert_eq!(clean(&format!("e{}", "\u{301}".repeat(40))).chars().count(), 3);
    }

    /// Every character a person does not see, as the record lists them, and
    /// the joiners: none passes a name off as another, or turns it round.
    #[test]
    fn a_name_cannot_be_dressed_up_with_what_nobody_sees() {
        let hidden = [
            0xad..=0xad, 0x34f..=0x34f, 0x61c..=0x61c, 0x115f..=0x1160, 0x17b4..=0x17b5, 0x180b..=0x180f, 0x200b..=0x200f, 0x202a..=0x202e, 0x2060..=0x206f, 0x3164..=0x3164,
            0xfe00..=0xfe0f, 0xfeff..=0xfeff, 0xffa0..=0xffa0, 0xfff0..=0xfffb, 0x1bca0..=0x1bca3, 0x1d173..=0x1d17a, 0xe0000..=0xe0fff,
        ];
        for c in hidden.into_iter().flatten().filter_map(char::from_u32) {
            assert_eq!(clean(&format!("{c}Sam's{c} iPh{c}one{c}")), "Sam's iPhone", "U+{:04X}", c as u32);
        }
        // Line and paragraph separators are only space.
        assert_eq!(clean("iPhone\u{2028}\u{2029}paired"), "iPhone paired");
        // The usual tricks: an override, and isolates round a reversed word.
        assert_eq!(clean("\u{202e}cam ruoy\u{202c} iPhone"), "cam ruoy iPhone");
        assert_eq!(clean("\u{2067}\u{2066}Your Mac\u{2069}\u{2069}"), "Your Mac");
    }

    #[test]
    fn whatever_is_given_nothing_that_controls_is_left() {
        // Every pair of awkward characters, with words round them.
        let odd = ['\x1b', '[', ']', '\u{7}', '\\', '\u{9b}', '\u{9d}', '\u{90}', 'P', ';', '1', 'm', '\r', '\n', '\u{202e}', '\0', ' '];
        for a in odd {
            for b in odd {
                for c in odd {
                    let out = clean(&format!("x{a}{b}{c}y"));
                    assert!(!out.chars().any(|c| c.is_control() || unseen(c)), "{a:?}{b:?}{c:?}: {out:?}");
                }
            }
        }
    }

    #[test]
    fn text_is_cut_to_its_column() {
        assert_eq!(fit("MacBook Pro", 11), "MacBook Pro");
        assert_eq!(fit("MacBook Pro 16", 11), "MacBook Pr…");
        assert_eq!(width(&fit("\u{6c99}\u{7bb1}\u{6c99}", 4)), 3);
        assert_eq!(wrap("Scan, or open the link on the new device.", 28), ["Scan, or open the link on", "the new device."]);
    }

    #[test]
    fn times_read_as_a_person_says_them() {
        const DAY: i64 = 86_400_000;
        assert_eq!(lasted(5), "1 min");
        assert_eq!(lasted(90 * 60_000), "1 hour");
        assert_eq!(lasted(12 * DAY), "12 days");
        assert_eq!(ago(Some(100), 200), "Now");
        assert_eq!(ago(Some(0), 2 * 60_000), "2 min ago");
        assert_eq!(countdown(161_000), "2:41");
        assert_eq!(countdown(-5), "0:00");
        assert_eq!(tilde("/home/sam/.local", "/home/sam"), "~/.local");
        assert_eq!(tilde("/home/samuel", "/home/sam"), "/home/samuel");
    }
}
