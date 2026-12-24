//! A file read by lines, as an agent reads one locally: a range of lines
//! (`start_line`, `end_line`), or the last ones (`tail_lines`), each
//! numbered (`   12\t`) unless it asks not, never more than a cap of bytes
//! given back, with how many lines the whole file has when it is not too
//! large to count. The cutting is done on bytes already read ([`range`],
//! [`tail`]): the node reads them from the file ([`read_file`]); the hub,
//! for a node from before, from plain pieces of it.

use std::io::{Read, Seek, SeekFrom};

use pill_proto::wire::{FilePiece, ReadFile};

/// A file at most this large has its lines counted for `total_lines`.
pub const COUNT_MOST: u64 = 256 << 20;
/// In a file too large to count, how far a line asked for is looked for
/// from its start before the read is refused (read it by bytes instead).
pub const SCAN_MOST: u64 = 64 << 20;
/// How much is read at a time when counting or looking for a line.
const CHUNK: usize = 256 << 10;

/// What a read by lines asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Lines {
    pub start: Option<u32>,
    pub end: Option<u32>,
    pub tail: Option<u32>,
    pub numbers: bool,
    /// The most bytes of text given back.
    pub most: usize,
}

impl Lines {
    /// What `order` asks for by lines, `None` when it reads by bytes, or
    /// why it is asked wrongly: `tail_lines` beside a range or an `offset`,
    /// a line 0, a range that ends before it starts.
    pub fn of(order: &ReadFile) -> Option<Result<Lines, String>> {
        if !order.by_lines() {
            return None;
        }
        Some(Lines::checked(order.start_line, order.end_line, order.tail_lines, order.line_numbers, order.offset, order.length))
    }

    pub fn checked(start: Option<u32>, end: Option<u32>, tail: Option<u32>, numbers: Option<bool>, offset: u64, length: Option<u64>) -> Result<Lines, String> {
        let args = pill_proto::NodeReadArgs { start_line: start, end_line: end, tail_lines: tail, offset, ..pill_proto::NodeReadArgs::default() };
        if let Some(why) = args.lines_refused() {
            return Err(why);
        }
        let most = length.unwrap_or(pill_proto::NODE_READ_MOST).clamp(1, pill_proto::NODE_READ_MOST) as usize;
        Ok(Lines { start, end, tail, numbers: numbers.unwrap_or(true), most })
    }
}

/// Lines cut from a file.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Cut {
    pub text: String,
    /// Where the first line given starts in the file, in bytes.
    pub offset: u64,
    /// How many bytes of the file the lines given hold.
    pub length: u64,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub total_lines: Option<u32>,
    /// Cut short by `most`, or by the bytes looked at ending, before the
    /// lines asked for were all given.
    pub truncated: bool,
}

impl Cut {
    /// Put in a piece read by lines.
    pub fn into_piece(self, piece: &mut FilePiece) {
        piece.text = Some(self.text);
        piece.base64 = None;
        piece.offset = self.offset;
        piece.length = self.length;
        piece.start_line = self.start_line;
        piece.end_line = self.end_line;
        piece.total_lines = self.total_lines;
        piece.truncated = Some(self.truncated);
    }
}

/// How many lines `bytes` holds: its line ends, and one more for a last
/// line with none.
pub fn count(bytes: &[u8]) -> u32 {
    let ends = memchr::memchr_iter(b'\n', bytes).count();
    let open = usize::from(bytes.last().is_some_and(|last| *last != b'\n'));
    u32::try_from(ends + open).unwrap_or(u32::MAX)
}

/// `line` as it is given: with its number before it when one is known and
/// asked for (its line end then made `\n`), else as it is.
fn said(n: Option<u32>, line: &[u8], numbers: bool) -> String {
    match n.filter(|_| numbers) {
        Some(n) => {
            let bare = line.strip_suffix(b"\n").unwrap_or(line);
            let bare = bare.strip_suffix(b"\r").unwrap_or(bare);
            format!("{n:>6}\t{}\n", String::from_utf8_lossy(bare))
        }
        None => String::from_utf8_lossy(line).into_owned(),
    }
}

/// `text` cut to at most `most` bytes, at a character's edge.
fn clipped(mut text: String, most: usize) -> String {
    if text.len() > most {
        let mut at = most;
        while at > 0 && !text.is_char_boundary(at) {
            at -= 1;
        }
        text.truncate(at);
    }
    text
}

fn not_text() -> String {
    "the file is not text: read it by bytes (`offset`, `length`)".into()
}

/// A range of lines from `bytes`: the file from byte `offset`, where line
/// `first` starts; `to_end` when they run to the file's end (else a last
/// line with no end may be cut, and is not given unless it is the first).
pub fn range(bytes: &[u8], offset: u64, first: u32, to_end: bool, total: Option<u32>, lines: &Lines) -> Result<Cut, String> {
    let start = lines.start.unwrap_or(1).max(1);
    let end = lines.end.unwrap_or(u32::MAX);
    let mut cut = Cut { total_lines: total, ..Cut::default() };
    let (mut pos, mut n) = (0usize, first);
    let mut given: Option<(usize, usize)> = None;
    let mut stopped = false;
    while pos < bytes.len() && n <= end {
        let (line_end, ended) = match memchr::memchr(b'\n', &bytes[pos..]) {
            Some(at) => (pos + at + 1, true),
            None => (bytes.len(), false),
        };
        if n >= start {
            let line = &bytes[pos..line_end];
            if memchr::memchr(0, line).is_some() {
                return Err(not_text());
            }
            let cut_here = !ended && !to_end;
            let text = said(Some(n), line, lines.numbers);
            if cut_here || cut.text.len() + text.len() > lines.most {
                if given.is_none() {
                    // A first line too long for what may be given (or cut
                    // where the bytes end): as much of it as fits.
                    cut.text = clipped(text, lines.most);
                    given = Some((pos, line_end));
                    cut.start_line = Some(n);
                    cut.end_line = Some(n);
                }
                stopped = true;
                break;
            }
            cut.text.push_str(&text);
            given = Some((given.map_or(pos, |(from, _)| from), line_end));
            cut.start_line.get_or_insert(n);
            cut.end_line = Some(n);
        }
        pos = line_end;
        n = n.saturating_add(1);
    }
    // The bytes ran out before the file did, with lines still asked for.
    if !stopped && !to_end && pos >= bytes.len() && n <= end {
        stopped = true;
    }
    cut.truncated = stopped;
    if let Some((from, to)) = given {
        cut.offset = offset + from as u64;
        cut.length = (to - from) as u64;
    }
    Ok(cut)
}

/// The last lines of a file from `bytes`: its end, from byte `offset` (0:
/// the whole file). A first line `offset` cuts into is left out.
pub fn tail(bytes: &[u8], offset: u64, total: Option<u32>, lines: &Lines) -> Result<Cut, String> {
    let want = lines.tail.unwrap_or(1).max(1) as usize;
    let total = total.or_else(|| (offset == 0).then(|| count(bytes)));
    let (body, base) = if offset > 0 {
        match memchr::memchr(b'\n', bytes) {
            Some(at) => (&bytes[at + 1..], offset + at as u64 + 1),
            // All of it inside one line longer than what is read: as much
            // as may be given, unnumbered.
            None => {
                if memchr::memchr(0, bytes).is_some() {
                    return Err(not_text());
                }
                let text = clipped(String::from_utf8_lossy(bytes).into_owned(), lines.most);
                return Ok(Cut { length: bytes.len() as u64, offset, text, total_lines: total, truncated: true, ..Cut::default() });
            }
        }
    } else {
        (bytes, 0)
    };
    let mut starts: Vec<usize> = vec![0];
    starts.extend(memchr::memchr_iter(b'\n', body).map(|at| at + 1).filter(|at| *at < body.len()));
    if body.is_empty() {
        starts.clear();
    }
    let taken = starts.len().min(want);
    let mut from = starts.len() - taken;
    let line_at = |i: usize| -> &[u8] { &body[starts[i]..starts.get(i + 1).copied().unwrap_or(body.len())] };
    if (from..starts.len()).any(|i| memchr::memchr(0, line_at(i)).is_some()) {
        return Err(not_text());
    }
    // The first line's number, when the whole file's count is known.
    let first = total.map(|total| total.saturating_sub(taken as u32) + 1);
    let numbered = |i: usize| first.map(|first| first + (i - (starts.len() - taken)) as u32);
    let mut texts: Vec<String> = (from..starts.len()).map(|i| said(numbered(i), line_at(i), lines.numbers)).collect();
    let mut size: usize = texts.iter().map(String::len).sum();
    let mut truncated = taken < want && offset > 0;
    while size > lines.most && texts.len() > 1 {
        size -= texts.remove(0).len();
        from += 1;
        truncated = true;
    }
    let mut text = texts.concat();
    if text.len() > lines.most {
        text = clipped(text, lines.most);
        truncated = true;
    }
    let mut cut = Cut { text, total_lines: total, truncated, ..Cut::default() };
    if from < starts.len() {
        cut.offset = base + starts[from] as u64;
        cut.length = (body.len() - starts[from]) as u64;
        cut.start_line = numbered(from);
        cut.end_line = numbered(starts.len() - 1);
    }
    Ok(cut)
}

/// Reads `file` (of `size` bytes) by lines: its lines counted when it is
/// at most [`COUNT_MOST`], then the range asked for looked for from its
/// start, or its last bytes read for a tail, never more than `most` bytes
/// of it held at once.
pub fn read_file<F: Read + Seek>(file: &mut F, size: u64, lines: &Lines) -> Result<Cut, String> {
    let fail = |err: std::io::Error| err.to_string();
    let total = if size <= COUNT_MOST {
        file.seek(SeekFrom::Start(0)).map_err(fail)?;
        Some(count_stream(file).map_err(fail)?)
    } else {
        None
    };
    if lines.tail.is_some() {
        let from = size.saturating_sub(lines.most as u64);
        file.seek(SeekFrom::Start(from)).map_err(fail)?;
        let mut bytes = Vec::with_capacity((size - from) as usize);
        file.take(size - from).read_to_end(&mut bytes).map_err(fail)?;
        return tail(&bytes, from, total, lines);
    }
    let start = lines.start.unwrap_or(1).max(1);
    file.seek(SeekFrom::Start(0)).map_err(fail)?;
    // A file too large to count is looked through only so far for the line.
    let found = if size > COUNT_MOST { line_start(&mut (&mut *file).take(SCAN_MOST), start).map_err(fail)? } else { line_start(file, start).map_err(fail)? };
    if found.is_none() && size > COUNT_MOST {
        return Err(format!("line {start} lies past the first {} MiB of this {} MiB file: read it by bytes (`offset`, `length`), or its end with `tail_lines`", SCAN_MOST >> 20, size >> 20));
    }
    let Some(from) = found else {
        // The file ends before the line asked for: nothing, and its count.
        return Ok(Cut { total_lines: total, ..Cut::default() });
    };
    file.seek(SeekFrom::Start(from)).map_err(fail)?;
    let mut bytes = Vec::with_capacity(lines.most.min(size.saturating_sub(from) as usize));
    file.take(lines.most as u64).read_to_end(&mut bytes).map_err(fail)?;
    let to_end = from + bytes.len() as u64 >= size;
    range(&bytes, from, start, to_end, total, lines)
}

/// The lines `file` holds from where it is read, as [`count`] counts them.
fn count_stream<F: Read>(file: &mut F) -> std::io::Result<u32> {
    let mut buffer = vec![0u8; CHUNK];
    let (mut ends, mut last) = (0usize, None);
    loop {
        let read = match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        ends += memchr::memchr_iter(b'\n', &buffer[..read]).count();
        last = Some(buffer[read - 1]);
    }
    let open = usize::from(last.is_some_and(|last| last != b'\n'));
    Ok(u32::try_from(ends + open).unwrap_or(u32::MAX))
}

/// Where line `line` (from 1) starts in `file`, read from its start; `None`
/// when the file ends before it.
fn line_start<F: Read>(file: &mut F, line: u32) -> std::io::Result<Option<u64>> {
    if line <= 1 {
        return Ok(Some(0));
    }
    let mut buffer = vec![0u8; CHUNK];
    let (mut left, mut at) = (u64::from(line - 1), 0u64);
    loop {
        let read = match file.read(&mut buffer) {
            Ok(0) => return Ok(None),
            Ok(read) => read,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        for end in memchr::memchr_iter(b'\n', &buffer[..read]) {
            left -= 1;
            if left == 0 {
                return Ok(Some(at + end as u64 + 1));
            }
        }
        at += read as u64;
    }
}

#[cfg(test)]
mod tests {
    use super::{count, range, read_file, tail, Lines};

    fn lines(start: Option<u32>, end: Option<u32>, tail_lines: Option<u32>, numbers: bool, most: usize) -> Lines {
        Lines { start, end, tail: tail_lines, numbers, most }
    }

    fn file(n: u32) -> Vec<u8> {
        (1..=n).map(|i| format!("line {i}\n")).collect::<String>().into_bytes()
    }

    #[test]
    fn a_range_is_numbered_and_says_where_it_lies() {
        let bytes = file(10);
        let cut = range(&bytes, 0, 1, true, Some(10), &lines(Some(3), Some(4), None, true, 1 << 20)).unwrap();
        assert_eq!(cut.text, "     3\tline 3\n     4\tline 4\n");
        assert_eq!((cut.start_line, cut.end_line, cut.total_lines, cut.truncated), (Some(3), Some(4), Some(10), false));
        assert_eq!((cut.offset, cut.length), (14, 14));
        let plain = range(&bytes, 0, 1, true, None, &lines(Some(9), None, None, false, 1 << 20)).unwrap();
        assert_eq!(plain.text, "line 9\nline 10\n");
        assert!(!plain.truncated);
        let past = range(&bytes, 0, 1, true, Some(10), &lines(Some(40), None, None, true, 1 << 20)).unwrap();
        assert_eq!((past.text.as_str(), past.start_line, past.total_lines), ("", None, Some(10)));
    }

    #[test]
    fn a_range_stops_at_its_cap_and_says_so() {
        let bytes = file(100);
        let cut = range(&bytes, 0, 1, true, None, &lines(Some(1), None, None, true, 40)).unwrap();
        assert!(cut.truncated && cut.text.len() <= 40, "{cut:?}");
        assert_eq!(cut.end_line, Some(2));
        // One line longer than the cap: as much of it as fits.
        let long = format!("{}\nshort\n", "x".repeat(100)).into_bytes();
        let cut = range(&long, 0, 1, true, None, &lines(None, Some(2), None, false, 10)).unwrap();
        assert_eq!((cut.text.as_str(), cut.truncated, cut.end_line), ("xxxxxxxxxx", true, Some(1)));
        // Bytes that end before the file does, the last line cut.
        let cut = range(b"a\nb\nc", 0, 1, false, None, &lines(None, None, None, false, 100)).unwrap();
        assert_eq!((cut.text.as_str(), cut.truncated), ("a\nb\n", true));
    }

    #[test]
    fn a_tail_gives_the_last_lines_numbered_from_the_count() {
        let bytes = file(10);
        let cut = tail(&bytes, 0, None, &lines(None, None, Some(2), true, 1 << 20)).unwrap();
        assert_eq!(cut.text, "     9\tline 9\n    10\tline 10\n");
        assert_eq!((cut.start_line, cut.end_line, cut.total_lines, cut.truncated), (Some(9), Some(10), Some(10), false));
        let more = tail(&bytes, 0, None, &lines(None, None, Some(50), false, 1 << 20)).unwrap();
        assert_eq!(more.text.as_bytes(), &bytes[..]);
        // From the middle of the file: the line cut into is left out.
        let cut = tail(&bytes[20..], 20, Some(10), &lines(None, None, Some(50), true, 1 << 20)).unwrap();
        assert_eq!(cut.start_line, Some(4));
        assert!(cut.truncated);
        // No line end at the end.
        let cut = tail(b"a\nb", 0, None, &lines(None, None, Some(1), true, 100)).unwrap();
        assert_eq!((cut.text.as_str(), cut.total_lines), ("     2\tb\n", Some(2)));
    }

    #[test]
    fn binary_is_refused_and_lines_are_counted_as_an_editor_counts_them() {
        assert!(range(b"a\0b\n", 0, 1, true, None, &lines(None, None, None, true, 100)).is_err());
        assert!(tail(b"a\nb\0\n", 0, None, &lines(None, None, Some(1), true, 100)).is_err());
        assert_eq!((count(b""), count(b"a"), count(b"a\n"), count(b"a\nb")), (0, 1, 1, 2));
    }

    #[test]
    fn a_file_is_read_by_lines_from_where_they_lie() {
        let bytes = file(1000);
        let mut cursor = std::io::Cursor::new(bytes.clone());
        let cut = read_file(&mut cursor, bytes.len() as u64, &lines(Some(500), Some(501), None, true, 1 << 20)).unwrap();
        assert_eq!(cut.text, "   500\tline 500\n   501\tline 501\n");
        assert_eq!(cut.total_lines, Some(1000));
        let cut = read_file(&mut cursor, bytes.len() as u64, &lines(None, None, Some(1), true, 1 << 20)).unwrap();
        assert_eq!(cut.text, "  1000\tline 1000\n");
        let cut = read_file(&mut cursor, bytes.len() as u64, &lines(Some(2000), None, None, true, 1 << 20)).unwrap();
        assert_eq!((cut.text.as_str(), cut.total_lines), ("", Some(1000)));
        assert!(Lines::checked(Some(2), None, Some(3), None, 0, None).is_err());
        assert!(Lines::checked(Some(2), None, None, None, 5, None).is_err());
        assert!(Lines::checked(Some(5), Some(2), None, None, 0, None).is_err());
        assert!(Lines::checked(Some(0), None, None, None, 0, None).is_err());
        assert_eq!(Lines::checked(None, None, Some(3), None, 0, Some(10 << 20)).unwrap().most as u64, pill_proto::NODE_READ_MOST);
    }

    /// RF-1 M1: in a file too large to count, a line is looked for only so
    /// far, then the read is refused with the way on; its tail still reads.
    #[test]
    fn a_line_deep_in_a_huge_file_is_refused_not_scanned_for() {
        let path = std::env::temp_dir().join(format!("pill-lines-huge-{}", std::process::id()));
        std::fs::write(&path, b"one\ntwo\n").unwrap();
        let mut file = std::fs::OpenOptions::new().read(true).write(true).open(&path).unwrap();
        file.set_len(super::COUNT_MOST + 1).unwrap();
        let size = file.metadata().unwrap().len();
        let why = read_file(&mut file, size, &lines(Some(5), None, None, true, 1 << 20)).unwrap_err();
        assert!(why.contains("offset") && why.contains("64 MiB"), "{why}");
        let near = read_file(&mut file, size, &lines(Some(2), Some(2), None, false, 1 << 20)).unwrap();
        assert_eq!((near.text.as_str(), near.total_lines), ("two\n", None));
        let _ = std::fs::remove_file(&path);
    }
}
