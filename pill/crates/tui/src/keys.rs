//! What is typed, read off the terminal's own bytes.
//!
//! The answers to the questions `theme` asks at the start (`OSC 10`, `OSC
//! 11`, `CSI c`) can come late over a slow line. They are read here as the
//! answers they are and dropped: typed in as text, `rgb:dada` would press
//! `d` and `a`.

/// A key, or something pasted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Key {
    Char(char),
    Enter,
    Tab,
    Esc,
    Backspace,
    Delete,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    CtrlC,
    CtrlU,
    Suspend,
    Paste(String),
}

/// The most a paste holds: a join command is a few hundred bytes.
const PASTE_MOST: usize = 64 * 1024;
const PASTE: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";
const CTRL_C: u8 = 0x03;
/// The longest answer to what a colour is (`11;rgba:ffff/ffff/ffff/ffff`).
const COLOUR_MOST: usize = 64;

/// Bytes read and not yet a whole key.
#[derive(Default)]
pub struct Reader {
    held: Vec<u8>,
    /// In a paste too long to be anything of ours: let go of as it comes,
    /// to its very end. What is left of it is never typed in as keys.
    letting_go: bool,
    /// How much of the paste begun was looked through for its end.
    sought: usize,
}

impl Reader {
    /// The keys `bytes` finish.
    pub fn take(&mut self, bytes: &[u8]) -> Vec<Key> {
        // Ctrl-C by itself is pressed, not pasted: always the way out.
        if bytes == [CTRL_C] {
            *self = Reader::default();
            return vec![Key::CtrlC];
        }
        self.held.extend_from_slice(bytes);
        self.read(false)
    }

    /// Nothing more came for a while: an `ESC` on its own is the key.
    pub fn settle(&mut self) -> Vec<Key> {
        self.read(true)
    }

    /// Whether part of a key is held.
    pub fn waits(&self) -> bool {
        !self.held.is_empty()
    }

    fn read(&mut self, settled: bool) -> Vec<Key> {
        let mut keys = Vec::new();
        if self.letting_go {
            match self.held.windows(PASTE_END.len()).position(|w| w == PASTE_END) {
                Some(end) => {
                    self.held.drain(..end + PASTE_END.len());
                    self.letting_go = false;
                }
                None => {
                    // Its end may be cut in two.
                    let kept = self.held.len().saturating_sub(PASTE_END.len() - 1);
                    self.held.drain(..kept);
                    return keys;
                }
            }
        }
        if self.held.starts_with(PASTE) {
            // Only what came since is looked through, or one that comes a
            // few bytes at a time would be read from its start each time.
            let from = self.sought.saturating_sub(PASTE_END.len() - 1).max(PASTE.len());
            let ends = self.held[from..].windows(PASTE_END.len()).any(|w| w == PASTE_END);
            self.sought = if ends { 0 } else { self.held.len() };
            if !ends {
                if self.held.len() > PASTE.len() + PASTE_MOST {
                    self.sought = 0;
                    self.letting_go = true;
                    return self.read(settled);
                }
                return keys;
            }
        }
        let mut at = 0;
        while at < self.held.len() {
            match one(&self.held[at..], settled) {
                Some((key, used)) => {
                    keys.extend(key);
                    at += used;
                }
                None => break,
            }
        }
        self.held.drain(..at);
        keys
    }
}

/// The first key in `bytes` and how many bytes it took: no key for what is
/// passed over, `None` when more is needed.
fn one(bytes: &[u8], settled: bool) -> Option<(Option<Key>, usize)> {
    let key = |key: Key, used: usize| Some((Some(key), used));
    match bytes[0] {
        0x1b => match bytes.get(1) {
            None if settled => key(Key::Esc, 1),
            None => None,
            Some(b'[') => csi(bytes),
            Some(b'O') => match bytes.get(2) {
                // Alt-O, and then something else.
                Some(b) if *b < 0x20 => Some((None, 2)),
                Some(b) => Some((arrow(*b), 3)),
                None => settled.then_some((None, 2)),
            },
            Some(b']') => Some((None, colour(bytes)?)),
            // Esc, and then a key of its own.
            Some(b) if *b < 0x20 => key(Key::Esc, 1),
            // Alt and a key is no key of ours.
            Some(_) => Some((None, 2)),
        },
        b'\r' | b'\n' => key(Key::Enter, 1),
        b'\t' => key(Key::Tab, 1),
        0x7f | 0x08 => key(Key::Backspace, 1),
        0x03 => key(Key::CtrlC, 1),
        0x15 => key(Key::CtrlU, 1),
        0x1a => key(Key::Suspend, 1),
        b if b < 0x20 => Some((None, 1)),
        b if b < 0x80 => key(Key::Char(b as char), 1),
        b => {
            let long = match b {
                0xc2..=0xdf => 2,
                0xe0..=0xef => 3,
                0xf0..=0xf4 => 4,
                _ => return Some((None, 1)),
            };
            if bytes.len() < long {
                return settled.then_some((None, bytes.len()));
            }
            let read = std::str::from_utf8(&bytes[..long]).ok().and_then(|text| text.chars().next());
            Some(read.map_or((None, 1), |c| (Some(Key::Char(c)), long)))
        }
    }
}

/// Where a string after `ESC ]` ends. Only an answer to what a colour is
/// (`OSC 10`, `OSC 11`) is waited for, however late it comes: anything else
/// is Alt and `]`, and what is typed after it is typed. `None`: more of an
/// answer may follow.
fn colour(bytes: &[u8]) -> Option<usize> {
    for (at, b) in bytes.iter().enumerate().skip(2) {
        match (at, b) {
            (2, b'1') | (3, b'0' | b'1') | (4, b';') => {}
            (0..=4, _) => return Some(2),
            (_, 0x07) => return Some(at + 1),
            (_, 0x1b) => match bytes.get(at + 1) {
                Some(b'\\') => return Some(at + 2),
                // Another key: the answer was cut short.
                Some(_) => return Some(at),
                None => return None,
            },
            (_, b) if b.is_ascii_graphic() && at < COLOUR_MOST => {}
            _ => return Some(at),
        }
    }
    None
}

fn arrow(end: u8) -> Option<Key> {
    Some(match end {
        b'A' => Key::Up,
        b'B' => Key::Down,
        b'C' => Key::Right,
        b'D' => Key::Left,
        b'H' => Key::Home,
        b'F' => Key::End,
        b'M' => Key::Enter,
        _ => return None,
    })
}

fn csi(bytes: &[u8]) -> Option<(Option<Key>, usize)> {
    // Held until it ends, however long that takes: let go part way, the rest
    // of an answer would be typed in.
    let Some(end) = (2..bytes.len()).find(|&i| !(0x20..=0x3f).contains(&bytes[i])) else {
        return (bytes.len() > 256).then_some((None, bytes.len()));
    };
    // No letter ends it: it was Alt and `[`, and this is a key of its own.
    if !(0x40..=0x7e).contains(&bytes[end]) {
        return Some((None, end));
    }
    let used = end + 1;
    let said = &bytes[2..end];
    if bytes[end] != b'~' {
        // With a `?` or `>` it is the terminal's answer to a question.
        let plain = said.iter().all(|b| b.is_ascii_digit() || *b == b';');
        return Some((plain.then(|| arrow(bytes[end])).flatten(), used));
    }
    let key = match said {
        b"1" | b"7" => Key::Home,
        b"4" | b"8" => Key::End,
        b"3" => Key::Delete,
        b"200" => {
            let body = &bytes[used..];
            let len = body.windows(PASTE_END.len()).position(|w| w == PASTE_END)?;
            // As much too long whether its end came with it or not.
            if len > PASTE_MOST {
                return Some((None, used + len + PASTE_END.len()));
            }
            let text = String::from_utf8_lossy(&body[..len]).into_owned();
            return Some((Some(Key::Paste(text)), used + len + PASTE_END.len()));
        }
        _ => return Some((None, used)),
    };
    Some((Some(key), used))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(bytes: &[u8]) -> Vec<Key> {
        let mut reader = Reader::default();
        let mut keys = reader.take(bytes);
        keys.extend(reader.settle());
        keys
    }

    #[test]
    fn keys_are_read_whole_or_in_pieces() {
        assert_eq!(all(b"a\r\x1b[A\x1bOB\x7f\x03"), [Key::Char('a'), Key::Enter, Key::Up, Key::Down, Key::Backspace, Key::CtrlC]);
        assert_eq!(all("é✓".as_bytes()), [Key::Char('é'), Key::Char('✓')]);
        assert_eq!(all(b"\x1b"), [Key::Esc]);
        let mut reader = Reader::default();
        assert_eq!(reader.take(b"\x1b"), []);
        assert_eq!(reader.take(b"["), []);
        assert_eq!(reader.take(b"D"), [Key::Left]);
        assert!(!reader.waits());
    }

    #[test]
    fn a_paste_is_one_thing_and_presses_no_key() {
        assert_eq!(all(b"\x1b[200~curl x | bash\npill-node join\r\x1b[201~q"), [Key::Paste("curl x | bash\npill-node join\r".into()), Key::Char('q')]);
        let mut reader = Reader::default();
        assert_eq!(reader.take(b"\x1b[200~abc"), []);
        assert_eq!(reader.settle(), [], "it is still coming");
        assert_eq!(reader.take(b"d\x1b[201~"), [Key::Paste("abcd".into())]);
    }

    #[test]
    fn a_paste_too_long_presses_no_key_to_its_very_end() {
        // `u` `y` would remove the service, and `a` let a device in.
        let evil = format!("\x1b[200~{}\ruy a d\r\x1b[201~q", "x".repeat(70_000));
        assert_eq!(all(evil.as_bytes()), [Key::Char('q')]);
        for piece in [1, 5, 4096, 65_536, 65_550] {
            let mut reader = Reader::default();
            let mut keys = Vec::new();
            for bytes in evil.as_bytes().chunks(piece) {
                keys.extend(reader.take(bytes));
                // A lone `ESC` and then nothing is the key.
                if piece > 1 {
                    keys.extend(reader.settle());
                }
            }
            assert_eq!(keys, [Key::Char('q')], "in pieces of {piece}");
        }
        // One that never ends holds no one: Ctrl-C is always heard.
        for begun in [evil.as_bytes()[..69_000].to_vec(), b"\x1b[200~short".to_vec()] {
            let mut reader = Reader::default();
            assert_eq!(reader.take(&begun), []);
            assert_eq!(reader.take(b"\x03"), [Key::CtrlC]);
            assert_eq!(reader.take(b"q"), [Key::Char('q')]);
        }
    }

    #[test]
    fn alt_and_a_bracket_never_locks_the_keyboard() {
        for alt in ["\x1b]", "\x1bP", "\x1b_", "\x1b^", "\x1bX", "\x1b[", "\x1bO"] {
            let mut reader = Reader::default();
            let mut keys = reader.take(alt.as_bytes());
            keys.extend(reader.settle());
            assert_eq!(keys, [], "{alt:?}");
            assert_eq!(reader.take(b"\x03"), [Key::CtrlC], "after {alt:?}");
            // And in one piece with what follows it.
            assert_eq!(all(format!("{alt}\x03").as_bytes()).last(), Some(&Key::CtrlC), "with {alt:?}");
        }
        for alt in ["\x1b]", "\x1bP", "\x1b_"] {
            let mut reader = Reader::default();
            reader.take(alt.as_bytes());
            reader.settle();
            assert_eq!(reader.take(b"q"), [Key::Char('q')], "after {alt:?}");
        }
        // An answer cut short by a key is over.
        assert_eq!(all(b"\x1b]11;rgb:da\x1b[Aq"), [Key::Up, Key::Char('q')]);
        assert_eq!(all(b"\x1b]11;rgb:da\rq"), [Key::Enter, Key::Char('q')]);
        assert_eq!(all(format!("\x1b]11;{}q\r", "f".repeat(200)).as_bytes()).last(), Some(&Key::Enter));
    }

    #[test]
    fn a_terminals_late_answer_presses_no_key() {
        for answer in ["\x1b]11;rgb:dada/adad/cccc\x1b\\", "\x1b]10;rgb:ffff/ffff/ffff\x07", "\x1b[?62;22;52c", "\x1b[>1;10;0c", "\x1b[12;40R"] {
            assert_eq!(all(answer.as_bytes()), [], "{answer:?}");
            // However it is cut up, and with time between the pieces.
            for cut in 1..answer.len() {
                let mut reader = Reader::default();
                let mut keys = reader.take(&answer.as_bytes()[..cut]);
                if cut > 1 {
                    keys.extend(reader.settle());
                }
                keys.extend(reader.take(&answer.as_bytes()[cut..]));
                assert_eq!(keys, [], "{answer:?} cut at {cut}");
            }
        }
    }
}
