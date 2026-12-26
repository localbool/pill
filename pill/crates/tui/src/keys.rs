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
const PASTE_END: &[u8] = b"\x1b[201~";

/// Bytes read and not yet a whole key.
#[derive(Default)]
pub struct Reader {
    held: Vec<u8>,
}

impl Reader {
    /// The keys `bytes` finish.
    pub fn take(&mut self, bytes: &[u8]) -> Vec<Key> {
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
                Some(b) => Some((arrow(*b), 3)),
                None => settled.then_some((None, 2)),
            },
            // A string the terminal says: an answer, however late.
            Some(b']' | b'P' | b'_' | b'^' | b'X') => {
                let end = (2..bytes.len()).find_map(|i| match bytes[i] {
                    0x07 => Some(i + 1),
                    0x1b if bytes.get(i + 1) == Some(&b'\\') => Some(i + 2),
                    _ => None,
                });
                match end {
                    Some(end) => Some((None, end)),
                    // Held until it ends: what follows is still the answer.
                    None if bytes.len() < 4096 => None,
                    None => Some((None, bytes.len())),
                }
            }
            Some(0x1b) => key(Key::Esc, 1),
            // Alt and a key is no key of ours.
            Some(_) => Some((None, 2)),
        },
        b'\r' | b'\n' => key(Key::Enter, 1),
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
            let Some(len) = body.windows(PASTE_END.len()).position(|w| w == PASTE_END) else {
                // Too much to be anything of ours: dropped as it comes.
                return (body.len() > PASTE_MOST).then_some((None, bytes.len()));
            };
            let text = String::from_utf8_lossy(&body[..len.min(PASTE_MOST)]).into_owned();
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
