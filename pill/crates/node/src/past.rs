//! Reading one past session from its file: the few things the index keeps,
//! or every entry in order.
//!
//! Two kinds of file are read. pill.dev's open session format is the node's
//! own (`docs/sessions-format.md`). The sessions a harness keeps
//! itself are read by the shape in that harness's settings
//! ([`SessionShape`]): where its files are, and which places in a line hold
//! what. The node names no harness; a harness's shape is data the hub sends.
//! A harness that keeps a session as a SQLite file has the rows of its
//! shape's queries read as the lines ([`SessionRows`]).

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use pill_proto::Millis;
use pill_proto::wire::{EntryRule, LineRule, PastEntry, PastFrom, Pick, SessionRows, SessionShape, SessionTree};
use serde_json::{Map, Value};

/// What a source's files are written in.
#[derive(Clone, Copy)]
pub enum Kind<'a> {
    Open,
    Shape(&'a SessionShape),
}

/// What the index keeps of a session, read from its file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Head {
    pub id: String,
    pub title: String,
    pub first: String,
    pub began: Option<Millis>,
    /// When the session says it ended, for a format that says it.
    pub ended: Option<Millis>,
    pub folder: Option<String>,
    pub parent: Option<String>,
    pub group: Option<String>,
    pub tool: Option<String>,
    pub model: Option<String>,
}

/// How much of a file's start is read for the index, at most.
const HEAD_LIMIT: u64 = 4 << 20;
/// How much of a file's end is read for its last title.
const TAIL: u64 = 64 << 10;
/// The first message, as the index keeps it.
const FIRST_LIMIT: usize = 2_000;
/// An action's output, as a page carries it.
const OUTPUT_LIMIT: usize = 16_000;

// --- names of files --------------------------------------------------------

/// Whether `relative` (a path under a source's folder, with `/`) is a session
/// file of this kind, and its id when the name holds one.
pub fn file_id(kind: Kind, relative: &str) -> Option<Option<String>> {
    match kind {
        Kind::Open => relative.ends_with(".session.jsonl").then_some(None),
        Kind::Shape(shape) => pattern_id(&shape.files, relative).map(Some),
    }
}

/// Match a path against a pattern of `*` and `{id}`, part by part. The id,
/// when the pattern holds one; an empty id when it holds none.
fn pattern_id(pattern: &str, path: &str) -> Option<String> {
    let parts: Vec<&str> = pattern.split('/').collect();
    let names: Vec<&str> = path.split('/').collect();
    if parts.len() != names.len() {
        return None;
    }
    let mut id = String::new();
    for (part, name) in parts.iter().zip(&names) {
        if !glob(part, name, &mut id) {
            return None;
        }
    }
    Some(id)
}

/// One name against one part of a pattern: `*` is any run of characters,
/// `{id}` is a run that is not empty and is kept.
fn glob(part: &str, name: &str, id: &mut String) -> bool {
    fn go(part: &[u8], name: &[u8], id: &mut Option<(usize, usize)>, at: usize) -> bool {
        if part.is_empty() {
            return name.is_empty();
        }
        if part[0] == b'*' {
            return (0..=name.len()).any(|n| go(&part[1..], &name[n..], id, at + n));
        }
        if part[0] == b'?' {
            return !name.is_empty() && go(&part[1..], &name[1..], id, at + 1);
        }
        if part.starts_with(b"{id}") {
            for n in 1..=name.len() {
                let mut kept = Some((at, at + n));
                if go(&part[4..], &name[n..], &mut kept, at + n) {
                    *id = kept;
                    return true;
                }
            }
            return false;
        }
        !name.is_empty() && part[0] == name[0] && go(&part[1..], &name[1..], id, at + 1)
    }
    let mut found = None;
    if !go(part.as_bytes(), name.as_bytes(), &mut found, 0) {
        return false;
    }
    if let Some((from, to)) = found {
        *id = name[from..to].to_owned();
    }
    true
}

// --- places in a line ------------------------------------------------------

fn fits(when: &std::collections::BTreeMap<String, Value>, value: &Value) -> bool {
    when.iter().all(|(place, wanted)| match value.pointer(place) {
        Some(found) => found == wanted || (wanted.is_null() && found.is_null()),
        None => wanted.is_null(),
    })
}

/// What a place holds, as text: a text as it is, a list of parts with a
/// `text` (or of texts) joined, anything else as its JSON. Nothing for a
/// place that is missing, null or empty.
fn text_at(value: &Value, place: &str) -> Option<String> {
    let found = value.pointer(place)?;
    let text = match found {
        Value::Null => return None,
        Value::String(text) => text.clone(),
        Value::Array(parts) if !parts.is_empty() && parts.iter().all(|part| part.is_string() || part.get("text").is_some_and(Value::is_string)) => parts
            .iter()
            .filter_map(|part| part.as_str().or_else(|| part.get("text").and_then(Value::as_str)))
            .collect::<Vec<_>>()
            .join("\n"),
        other => other.to_string(),
    };
    (!text.is_empty()).then_some(text)
}

fn pick(picks: &[Pick], value: &Value) -> Option<String> {
    picks.iter().filter(|pick| fits(&pick.when, value)).find_map(|pick| text_at(value, &pick.at))
}

/// A folder as a session names it: a path, or a `file://` URI of one, read
/// as the path it names.
fn folder_of(text: &str) -> String {
    let Some(rest) = text.strip_prefix("file://") else {
        return text.to_owned();
    };
    // `file:///home/me`, or with a host: `file://localhost/home/me`.
    let Some(at) = rest.find('/') else {
        return text.to_owned();
    };
    let path = &rest[at..];
    // `file:///C:/work` names `C:/work`.
    let path = match path.as_bytes() {
        [b'/', drive, b':', ..] if drive.is_ascii_alphabetic() => &path[1..],
        _ => path,
    };
    let bytes = path.as_bytes();
    let hex = |byte: Option<&u8>| byte.and_then(|byte| (*byte as char).to_digit(16));
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        match (bytes[at], hex(bytes.get(at + 1)), hex(bytes.get(at + 2))) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                at += 3;
            }
            (byte, _, _) => {
                out.push(byte);
                at += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| path.to_owned())
}

/// A line's time: at the shape's `at`, else at the first of its `at_else`
/// that holds one.
fn line_time(shape: &SessionShape, value: &Value) -> Option<Millis> {
    shape.at.iter().chain(&shape.at_else).find_map(|place| value.pointer(place).and_then(time_of))
}

/// The id a name holds, when it is one a part of a pattern (`*`, `?`,
/// `{id}`) names: empty when the part holds no `{id}`.
pub(crate) fn name_fits(part: &str, name: &str) -> Option<String> {
    let mut id = String::new();
    glob(part, name, &mut id).then_some(id)
}

/// A time as a session writes it: RFC 3339 text, or a number of seconds or
/// milliseconds since 1970.
pub fn time_of(value: &Value) -> Option<Millis> {
    match value {
        Value::String(text) => rfc3339(text),
        Value::Number(number) => {
            let n = number.as_f64()?;
            Some(if n > 1e11 { n as Millis } else { (n * 1000.0) as Millis })
        }
        _ => None,
    }
}

/// `2026-03-04T09:12:00Z`, with or without parts of a second, with `Z` or an
/// offset. Nothing for anything else.
pub fn rfc3339(text: &str) -> Option<Millis> {
    let b = text.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !(b[10] == b'T' || b[10] == b't' || b[10] == b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> { text.get(from..to)?.parse().ok() };
    let (year, month, day) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (hour, minute, second) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let mut at = 19;
    let mut millis = 0i64;
    if b.get(at) == Some(&b'.') {
        at += 1;
        let start = at;
        while at < b.len() && b[at].is_ascii_digit() {
            at += 1;
        }
        let digits = &text[start..at];
        if digits.is_empty() {
            return None;
        }
        let three: String = digits.chars().chain(std::iter::repeat('0')).take(3).collect();
        millis = three.parse().ok()?;
    }
    let offset = match b.get(at)? {
        b'Z' | b'z' if at + 1 == b.len() => 0,
        sign @ (b'+' | b'-') if at + 6 == b.len() && b[at + 3] == b':' => {
            let minutes = num(at + 1, at + 3)? * 60 + num(at + 4, at + 6)?;
            if *sign == b'+' { minutes } else { -minutes }
        }
        _ => return None,
    };
    // Days from 1970-01-01 to the date (the civil-from-days method).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 86_400 + hour * 3_600 + minute * 60 + second - offset * 60) * 1000) + millis)
}

// --- the rules of a shape --------------------------------------------------

/// What one line reads as: entries, and outputs of earlier actions.
#[allow(clippy::large_enum_variant)] // Entries are the common piece and each is kept: boxing would only add an allocation.
enum Piece {
    Entry(PastEntry, Option<String>),
    Output { call: String, output: Option<String>, failed: bool },
}

fn read_line(rules: &[LineRule], value: &Value, at: Option<Millis>, out: &mut Vec<Piece>) {
    let Some(rule) = rules.iter().find(|rule| fits(&rule.when, value)) else {
        return;
    };
    if let Some(entry) = &rule.entry {
        read_entry(entry, value, at, out);
    }
    if let Some(each) = &rule.each {
        match value.pointer(each) {
            Some(Value::Array(parts)) => {
                for part in parts {
                    read_line(&rule.parts, part, at, out);
                }
            }
            Some(Value::String(text)) => {
                let part = serde_json::json!({ "type": "text", "text": text });
                read_line(&rule.parts, &part, at, out);
            }
            Some(part @ Value::Object(_)) => read_line(&rule.parts, part, at, out),
            _ => {}
        }
    }
}

fn read_entry(rule: &EntryRule, value: &Value, at: Option<Millis>, out: &mut Vec<Piece>) {
    let place = |place: &Option<String>| place.as_deref().and_then(|place| text_at(value, place));
    let failed = rule.failed.as_deref().and_then(|place| value.pointer(place)).is_some_and(|found| match found {
        Value::Bool(failed) => *failed,
        Value::String(error) => !error.trim().is_empty(),
        _ => false,
    });
    if let Some(call) = &rule.output_of {
        if let Some(call) = text_at(value, call) {
            out.push(Piece::Output { call, output: place(&rule.output).map(cut), failed });
        }
        return;
    }
    let tool = place(&rule.tool);
    let action = place(&rule.action).or_else(|| (rule.action.is_some() || rule.tool.is_some()).then(|| tool.clone()).flatten());
    let entry = PastEntry {
        from: rule.from,
        name: place(&rule.name),
        text: place(&rule.text),
        thinking: place(&rule.thinking),
        input: place(&rule.input),
        output: place(&rule.output).map(cut),
        failed,
        note: rule.note.clone(),
        at,
        action,
        tool,
        ..PastEntry::default()
    };
    if entry.text.is_none() && entry.thinking.is_none() && entry.action.is_none() && entry.note.is_none() {
        return;
    }
    out.push(Piece::Entry(entry, place(&rule.call)));
}

/// An action's output, as a page carries it: the start and the end of a
/// long one.
fn cut(text: String) -> String {
    if text.len() <= OUTPUT_LIMIT {
        return text;
    }
    let mut head = OUTPUT_LIMIT * 3 / 4;
    while !text.is_char_boundary(head) {
        head -= 1;
    }
    let mut tail = text.len() - OUTPUT_LIMIT / 4;
    while !text.is_char_boundary(tail) {
        tail += 1;
    }
    format!("{}\n[... {} bytes cut ...]\n{}", &text[..head], tail - head, &text[tail..])
}

/// The texts a line's string values in `when` must all appear in for any
/// rule to fit it. A line that holds none of them is not parsed at all.
struct Needles(Option<Vec<Vec<String>>>);

impl Needles {
    fn of(shape: &SessionShape) -> Self {
        let mut groups = Vec::new();
        let mut any = false;
        let mut add = |when: &std::collections::BTreeMap<String, Value>| {
            let group: Vec<String> = when.values().filter_map(|value| value.as_str().map(|text| Value::String(text.to_owned()).to_string())).collect();
            if group.is_empty() {
                any = true;
            } else {
                groups.push(group);
            }
        };
        for pick in shape.folder_at.iter().chain(&shape.title_at).chain(&shape.parent_at) {
            add(&pick.when);
        }
        for rule in &shape.lines {
            add(&rule.when);
        }
        Needles(if any { None } else { Some(groups) })
    }

    fn may_fit(&self, line: &str) -> bool {
        match &self.0 {
            None => true,
            Some(groups) => groups.iter().any(|group| group.iter().all(|needle| line.contains(needle.as_str()))),
        }
    }
}

// --- reading a file --------------------------------------------------------

fn lines_of(bytes: &[u8]) -> impl Iterator<Item = &str> {
    bytes.split(|b| *b == b'\n').filter_map(|line| std::str::from_utf8(line).ok()).filter(|line| !line.trim().is_empty())
}

fn first_line_of(text: &str) -> String {
    text.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default().chars().take(200).collect()
}

fn keep_first(text: &str) -> String {
    text.chars().take(FIRST_LIMIT).collect()
}

/// The start of a file: up to `limit` bytes, ending at the end of a line.
fn read_head(file: &mut std::fs::File, limit: u64) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.by_ref().take(limit).read_to_end(&mut bytes)?;
    if bytes.len() as u64 == limit
        && let Some(end) = bytes.iter().rposition(|b| *b == b'\n')
    {
        bytes.truncate(end + 1);
    }
    Ok(bytes)
}

/// What the index keeps of one file. `id` is the id its name holds, for a
/// kind whose names hold one. `before` is what the index had for the file,
/// when the file only grew: its title stands unless a later one is found.
pub fn head(kind: Kind, path: &Path, id: Option<String>, before: Option<&Head>) -> Result<Head, String> {
    if let Kind::Shape(shape) = kind
        && let Some(rows) = &shape.rows
    {
        return rows_head(shape, rows, path, id.unwrap_or_default());
    }
    let mut file = std::fs::File::open(path).map_err(|err| err.to_string())?;
    let size = file.metadata().map_err(|err| err.to_string())?.len();
    match kind {
        Kind::Open => open_head(&mut file),
        Kind::Shape(shape) => shape_head(shape, &mut file, size, id.unwrap_or_default(), before),
    }
}

/// The open format: the first line is the session.
fn open_head(file: &mut std::fs::File) -> Result<Head, String> {
    let bytes = read_head(file, HEAD_LIMIT).map_err(|err| err.to_string())?;
    let mut lines = lines_of(&bytes);
    let first = lines.next().ok_or("the file is empty")?;
    let session: Map<String, Value> = serde_json::from_str(first).map_err(|_| "its first line is not a JSON object".to_owned())?;
    match session.get("pill_session") {
        Some(Value::Number(n)) if n.as_u64() == Some(1) => {}
        Some(other) => return Err(format!("its first line is version {other} of the format; this node reads version 1")),
        None => return Err("its first line has no \"pill_session\": it is not a session".into()),
    }
    let text = |key: &str| session.get(key).and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned);
    let id = text("id").ok_or("its first line has no \"id\"")?;
    let mut head = Head {
        id,
        title: text("title").unwrap_or_default(),
        began: session.get("started_at").and_then(time_of),
        ended: session.get("ended_at").and_then(time_of),
        folder: text("folder"),
        parent: text("parent"),
        group: text("group"),
        tool: text("tool"),
        model: text("model"),
        ..Head::default()
    };
    for line in lines {
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if entry.get("from").and_then(Value::as_str) == Some("person")
            && let Some(said) = entry.get("text").and_then(Value::as_str).filter(|text| !text.trim().is_empty())
        {
            head.first = keep_first(said);
            break;
        }
    }
    if head.title.is_empty() {
        head.title = first_line_of(&head.first);
    }
    Ok(head)
}

fn shape_head(shape: &SessionShape, file: &mut std::fs::File, size: u64, id: String, before: Option<&Head>) -> Result<Head, String> {
    if id.is_empty() {
        return Err("its name holds no id".into());
    }
    let needles = Needles::of(shape);
    let mut head = Head { id, ..Head::default() };
    let mut title: Option<String> = None;
    let look = |line: &str, head: &mut Head, title: &mut Option<String>| -> bool {
        if !needles.may_fit(line) && head.began.is_some() {
            return false;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            return false;
        };
        look_at(shape, &value, head, title)
    };
    let bytes = read_head(file, HEAD_LIMIT).map_err(|err| err.to_string())?;
    let whole = bytes.len() as u64 >= size;
    for line in lines_of(&bytes) {
        if look(line, &mut head, &mut title) && !whole {
            break;
        }
    }
    if !whole {
        // The title is near the end: the last one counts.
        let from = size.saturating_sub(TAIL);
        file.seek(SeekFrom::Start(from)).map_err(|err| err.to_string())?;
        let mut tail = Vec::new();
        file.read_to_end(&mut tail).map_err(|err| err.to_string())?;
        // The first line read from the middle is a piece of one.
        let start = if from == 0 { 0 } else { tail.iter().position(|b| *b == b'\n').map(|n| n + 1).unwrap_or(tail.len()) };
        let mut found = None;
        for line in lines_of(&tail[start..]) {
            if !needles.may_fit(line) {
                continue;
            }
            if let Ok(value) = serde_json::from_str::<Value>(line)
                && let Some(text) = pick(&shape.title_at, &value)
            {
                found = Some(text);
            }
        }
        title = found.or(title).or_else(|| before.map(|before| before.title.clone()).filter(|title| !title.is_empty()));
    }
    // A file read whole with no title, nothing the person said and no
    // entry at all holds only what the harness counted (a Codex rollout of
    // `token_count` events alone): it is no session to list. Its usage is
    // still read (`crate::usage`).
    if whole && title.is_none() && head.first.is_empty() && !says_anything(shape, &bytes) {
        return Err(NOTHING_SAID.into());
    }
    head.title = title.unwrap_or_else(|| first_line_of(&head.first));
    Ok(head)
}

/// Why a file is not indexed when it holds no message, only usage: such a
/// file is no session, and is not counted as one skipped either.
pub const NOTHING_SAID: &str = "it holds no messages, only usage";

/// Whether any line of `bytes` reads as an entry of the session.
fn says_anything(shape: &SessionShape, bytes: &[u8]) -> bool {
    let needles = Needles::of(shape);
    let mut read = Vec::new();
    lines_of(bytes).filter(|line| needles.may_fit(line)).filter_map(|line| serde_json::from_str::<Value>(line).ok()).any(|value| {
        read.clear();
        read_line(&shape.lines, &value, None, &mut read);
        read.iter().any(|piece| matches!(piece, Piece::Entry(..)))
    })
}

/// What a line gives the head of a session: whether all it needs is found.
fn look_at(shape: &SessionShape, value: &Value, head: &mut Head, title: &mut Option<String>) -> bool {
    if head.began.is_none() {
        head.began = line_time(shape, value);
    }
    if head.folder.is_none() {
        head.folder = pick(&shape.folder_at, value).map(|folder| folder_of(&folder));
    }
    if head.parent.is_none() {
        head.parent = pick(&shape.parent_at, value);
    }
    if let Some(found) = pick(&shape.title_at, value) {
        *title = Some(found);
    }
    if head.first.is_empty() {
        let mut read = Vec::new();
        read_line(&shape.lines, value, None, &mut read);
        for read in read {
            if let Piece::Entry(entry, _) = read
                && entry.from == Some(PastFrom::Person)
                && let Some(text) = entry.text.filter(|text| !text.trim().is_empty())
            {
                head.first = keep_first(&text);
                break;
            }
        }
    }
    head.folder.is_some() && !head.first.is_empty()
}

// --- a session kept as a SQLite file ----------------------------------------

/// What the index keeps of a session kept as a SQLite file: from the rows of
/// its shape's `head` query, all of them, or from its lines until all it
/// needs is found.
fn rows_head(shape: &SessionShape, rows: &SessionRows, path: &Path, id: String) -> Result<Head, String> {
    if id.is_empty() {
        return Err("its name holds no id".into());
    }
    let mut head = Head { id, ..Head::default() };
    let mut title = None;
    match &rows.head {
        Some(query) => rows_of(path, rows, query, |line| {
            look_at(shape, &line, &mut head, &mut title);
            true
        })?,
        None => rows_of(path, rows, &rows.query, |line| !look_at(shape, &line, &mut head, &mut title))?,
    }
    head.title = title.unwrap_or_else(|| first_line_of(&head.first));
    Ok(head)
}

/// How long one read of a session kept as a SQLite file may take.
const ROWS_DEADLINE: std::time::Duration = std::time::Duration::from_secs(20);
/// The most rows, and bytes of their values, one read of such a session
/// takes: past either, the session is not read.
const ROWS_MOST: usize = 500_000;
const ROW_BYTES_MOST: usize = 512 << 20;

/// The SQLite files this process has open through [`open_rows_db`], each
/// by its device and inode and by its path, with how many connections hold
/// it. SQLite locks a file with `fcntl` locks, and closing any other
/// descriptor of the same file in the process lets every one of them go
/// (sqlite.org/howtocorrupt.html, 2.2): a file held here is never opened
/// raw ([`with_unopened_rows_db`]).
#[derive(Default)]
struct OpenRowsDbs {
    ids: HashMap<(u64, u64), usize>,
    paths: HashMap<PathBuf, usize>,
}

static OPEN_ROWS_DBS: OnceLock<Mutex<OpenRowsDbs>> = OnceLock::new();

fn open_rows_dbs() -> std::sync::MutexGuard<'static, OpenRowsDbs> {
    OPEN_ROWS_DBS.get_or_init(Mutex::default).lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A file's keys in [`OPEN_ROWS_DBS`], from its `stat` alone: it is not
/// opened to find them. Its path is resolved first (the path as given when
/// it cannot be) and its inode is that resolved path's, so both keys are of
/// the one file a single lookup found, even if a link on the way is
/// pointed elsewhere meanwhile.
fn rows_db_keys(path: &Path) -> (Option<(u64, u64)>, PathBuf) {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(unix)]
    let id = {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(&resolved).ok().map(|meta| (meta.dev(), meta.ino()))
    };
    #[cfg(not(unix))]
    let id = None;
    (id, resolved)
}

/// A file counted in [`OPEN_ROWS_DBS`] while it lives.
struct RowsDbGuard {
    id: Option<(u64, u64)>,
    path: PathBuf,
}

impl Drop for RowsDbGuard {
    fn drop(&mut self) {
        let mut open = open_rows_dbs();
        let OpenRowsDbs { ids, paths } = &mut *open;
        if let Some(id) = self.id
            && let Some(n) = ids.get_mut(&id)
        {
            *n -= 1;
            if *n == 0 {
                ids.remove(&id);
            }
        }
        if let Some(n) = paths.get_mut(&self.path) {
            *n -= 1;
            if *n == 0 {
                paths.remove(&self.path);
            }
        }
    }
}

/// A connection [`open_rows_db`] made, its file counted as open until it is
/// closed. The connection is declared first, so it is closed (its
/// descriptors and their locks let go) before the count goes down.
pub(crate) struct RowsDb {
    db: rusqlite::Connection,
    _guard: RowsDbGuard,
}

impl std::ops::Deref for RowsDb {
    type Target = rusqlite::Connection;

    fn deref(&self) -> &rusqlite::Connection {
        &self.db
    }
}

/// Where the SQLite file at `path` keeps its `-wal`, `-shm` and `-journal`:
/// `sidecars(path)("-wal")`. SQLite's unix VFS resolves a database path's
/// symlinks before it names the files beside it, so a store reached through
/// a link keeps them beside its target, never beside the link: the store's
/// path is resolved here the same way (beside the path as given when it
/// cannot be, as when it is gone). Only the store's own path is resolved:
/// the sidecar's name is never followed here, and whoever opens one says
/// whether it may be a link (`usage::open_regular` refuses one).
pub(crate) fn sidecars(path: &Path) -> impl Fn(&str) -> PathBuf {
    #[cfg(unix)]
    let base = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(not(unix))]
    let base = path.to_path_buf();
    move |suffix: &str| sidecar_at(&base, suffix)
}

/// The file `suffix` names beside a SQLite store whose path is already
/// `base` (resolved, as [`sidecars`] does, where SQLite resolves it).
pub(crate) fn sidecar_at(base: &Path, suffix: &str) -> PathBuf {
    let mut side = base.as_os_str().to_owned();
    side.push(suffix);
    PathBuf::from(side)
}

/// Runs `f`, which may open the SQLite file at `path` (or its `-wal`,
/// `-shm`, `-journal`) raw, only when no connection of [`open_rows_db`]
/// holds it, and with the table of them held, so nothing opens it while
/// `f`'s descriptors are open: none when one holds it.
///
/// `f` is handed the path the table was looked at for: on unix the store's
/// resolved path (as [`sidecars`] resolves it), elsewhere `path` as given.
/// It opens the store and names its sidecars ([`sidecar_at`]) from that
/// path alone, so the store looked at and the files opened are found by one
/// lookup: a link on the way pointed elsewhere meanwhile cannot have the
/// look made for one store and the opens for another.
///
/// `f` must not open a [`RowsDb`] ([`open_rows_db`]) nor drop one: both
/// take the table's lock, which `f` runs under, and would wait on it for
/// ever. Nor may it open a file beside the store that is a symlink or has
/// more than one name (see `usage::open_regular`): the table is looked at
/// for the store alone.
pub(crate) fn with_unopened_rows_db<R>(path: &Path, f: impl FnOnce(&Path) -> R) -> Option<R> {
    let (id, resolved) = rows_db_keys(path);
    let open = open_rows_dbs();
    if id.is_some_and(|id| open.ids.contains_key(&id)) || open.paths.contains_key(&resolved) {
        return None;
    }
    #[cfg(unix)]
    let at = resolved.as_path();
    #[cfg(not(unix))]
    let at = path;
    let out = f(at);
    drop(open);
    Some(out)
}

/// A session's SQLite file, opened only to read: by its own `file:` URI,
/// `immutable` where no write-ahead log is beside its target (no lock is taken,
/// and nothing is written, not even a `-shm`); with its schema's functions
/// and views not trusted (`trusted_schema=OFF`); and stopped (interrupted)
/// past `deadline`. Counted as open ([`OPEN_ROWS_DBS`]) before SQLite opens
/// it, until it is closed.
pub(crate) fn open_rows_db(path: &Path, deadline: std::time::Instant) -> Result<RowsDb, String> {
    let guard = {
        let (id, key) = rows_db_keys(path);
        let mut open = open_rows_dbs();
        if let Some(id) = id {
            *open.ids.entry(id).or_default() += 1;
        }
        *open.paths.entry(key.clone()).or_default() += 1;
        RowsDbGuard { id, path: key }
    };
    // Opened, and its log looked for, by the path the guard was counted
    // for (on unix its resolved path, so beside its target, where SQLite
    // looks for it): one lookup for the count and the open. Elsewhere by
    // the path as given, so no `\\?\` path ends up in the URI.
    #[cfg(unix)]
    let at = guard.path.as_path();
    #[cfg(not(unix))]
    let at = path;
    let immutable = !sidecar_at(at, "-wal").exists();
    let uri = format!("file:{}?mode=ro{}", uri_path(at), if immutable { "&immutable=1" } else { "" });
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX | rusqlite::OpenFlags::SQLITE_OPEN_URI;
    let db = rusqlite::Connection::open_with_flags(&uri, flags).map_err(|err| err.to_string())?;
    db.pragma_update(None, "trusted_schema", false).map_err(|err| err.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(2)).map_err(|err| err.to_string())?;
    // Asked every few thousand steps of the virtual machine: past the
    // deadline, the query stops with SQLITE_INTERRUPT.
    db.progress_handler(10_000, Some(move || std::time::Instant::now() > deadline));
    Ok(RowsDb { db, _guard: guard })
}

/// A path as a `file:` URI's path: every byte but the unreserved ones and
/// `/` escaped, so `?`, `#` and `%` in a name are its own.
fn uri_path(path: &Path) -> String {
    let mut out = String::new();
    for byte in path.as_os_str().as_encoded_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => out.push(*byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Each row of `query` on the SQLite file at `path` as a line, to `take`
/// until it says to stop. The file is only opened to read
/// ([`open_rows_db`]), the query must be one `SELECT` (or `WITH`) that
/// changes nothing, and a read past [`ROWS_DEADLINE`], [`ROWS_MOST`] rows or
/// [`ROW_BYTES_MOST`] bytes stops with an error.
pub(crate) fn rows_of(path: &Path, rows: &SessionRows, query: &str, take: impl FnMut(Value) -> bool) -> Result<(), String> {
    rows_of_within(path, rows, query, ROWS_DEADLINE, ROWS_MOST, ROW_BYTES_MOST, take)
}

fn rows_of_within(path: &Path, rows: &SessionRows, query: &str, wait: std::time::Duration, rows_most: usize, bytes_most: usize, mut take: impl FnMut(Value) -> bool) -> Result<(), String> {
    use rusqlite::types::ValueRef;
    let word = query.trim_start().split(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or_default();
    if !word.eq_ignore_ascii_case("select") && !word.eq_ignore_ascii_case("with") {
        return Err("a session's query is to be a SELECT".into());
    }
    let db = open_rows_db(path, std::time::Instant::now() + wait)?;
    let (mut read_rows, mut read_bytes) = (0usize, 0usize);
    let interrupted = |err: rusqlite::Error| match err.sqlite_error_code() {
        Some(rusqlite::ErrorCode::OperationInterrupted) => format!("reading it took longer than {} s", wait.as_secs_f32()),
        _ => err.to_string(),
    };
    let mut statement = db.prepare(query).map_err(interrupted)?;
    if !statement.readonly() {
        return Err("a session's query is to change nothing".into());
    }
    let names: Vec<String> = statement.column_names().into_iter().map(str::to_owned).collect();
    let decoded: Vec<bool> = names.iter().map(|name| rows.protobuf.contains(name)).collect();
    let mut found = statement.query([]).map_err(interrupted)?;
    while let Some(row) = found.next().map_err(interrupted)? {
        read_rows += 1;
        if read_rows > rows_most {
            return Err(format!("it holds more than {rows_most} rows"));
        }
        let mut line = Map::new();
        for (n, name) in names.iter().enumerate() {
            let cell = row.get_ref(n).map_err(|err| err.to_string())?;
            read_bytes += match cell {
                ValueRef::Text(bytes) | ValueRef::Blob(bytes) => bytes.len(),
                _ => 8,
            };
            if read_bytes > bytes_most {
                return Err(format!("it holds more than {bytes_most} bytes"));
            }
            let value = match cell {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => Value::from(n),
                ValueRef::Real(n) => serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number),
                ValueRef::Text(text) => Value::String(String::from_utf8_lossy(text).into_owned()),
                ValueRef::Blob(bytes) if decoded[n] => crate::protobuf::message(bytes).unwrap_or(Value::Null),
                ValueRef::Blob(bytes) => std::str::from_utf8(bytes).map_or(Value::Null, |text| Value::String(text.to_owned())),
            };
            line.insert(name.clone(), value);
        }
        if !take(Value::Object(line)) {
            break;
        }
    }
    Ok(())
}

/// A session a program's own command printed as one JSON document, as
/// lines: the document without the list at `lines_at` first, then each item
/// of that list.
pub fn document_lines(lines_at: &str, mut document: Value) -> Vec<Value> {
    let items = match lines_at.rsplit_once('/') {
        Some((parent, key)) => {
            let key = key.replace("~1", "/").replace("~0", "~");
            match document.pointer_mut(parent) {
                Some(Value::Object(map)) => map.remove(&key),
                Some(Value::Array(list)) => key.parse::<usize>().ok().filter(|n| *n < list.len()).map(|n| list.remove(n)),
                _ => None,
            }
        }
        None => None,
    };
    let mut lines = vec![document];
    if let Some(Value::Array(items)) = items {
        lines.extend(items);
    }
    lines
}

/// The head of a session read as lines already parsed.
pub fn head_of_lines(shape: &SessionShape, lines: &[Value], id: String) -> Result<Head, String> {
    if id.is_empty() {
        return Err("it has no id".into());
    }
    let mut head = Head { id, ..Head::default() };
    let mut title = None;
    for value in lines {
        look_at(shape, value, &mut head, &mut title);
    }
    head.title = title.unwrap_or_else(|| first_line_of(&head.first));
    Ok(head)
}

/// Every entry of one session, in order.
pub fn entries(kind: Kind, path: &Path) -> Result<Vec<PastEntry>, String> {
    if let Kind::Shape(shape) = kind
        && let Some(rows) = &shape.rows
    {
        let mut lines = Vec::new();
        rows_of(path, rows, &rows.query, |line| {
            lines.push(line);
            true
        })?;
        return Ok(entries_of_lines(shape, lines));
    }
    let bytes = std::fs::read(path).map_err(|err| err.to_string())?;
    match kind {
        Kind::Open => Ok(open_entries(&bytes)),
        Kind::Shape(shape) => Ok(shape_entries(shape, &bytes)),
    }
}

/// The open format's entries: every line after the first. A line that is not
/// an entry is left out; what a line holds that the format does not name is
/// kept as it was.
fn open_entries(bytes: &[u8]) -> Vec<PastEntry> {
    let mut entries = Vec::new();
    for line in lines_of(bytes).skip(1) {
        let Ok(Value::Object(mut line)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let mut take = |key: &str| -> Option<String> {
            match line.remove(key)? {
                Value::String(text) => Some(text),
                Value::Null => None,
                other => Some(other.to_string()),
            }
        };
        let from = take("from").and_then(|from| serde_json::from_value::<PastFrom>(Value::String(from)).ok());
        let mut entry = PastEntry {
            from,
            name: take("name"),
            text: take("text"),
            thinking: take("thinking"),
            action: take("action"),
            tool: take("tool"),
            input: take("input"),
            output: take("output").map(cut),
            note: take("note"),
            ..PastEntry::default()
        };
        entry.failed = line.remove("failed").is_some_and(|failed| failed == Value::Bool(true));
        if let Some(at) = line.remove("at") {
            entry.at = time_of(&at);
            if entry.at.is_none() {
                line.insert("at".into(), at);
            }
        }
        if let Some(Value::Array(files)) = line.remove("files") {
            entry.files = files.into_iter().filter_map(|file| file.as_str().map(str::to_owned)).collect();
        }
        entry.rest = line.into_iter().collect();
        let said = entry.from.is_some() && (entry.text.is_some() || entry.thinking.is_some() || entry.action.is_some());
        if said || entry.note.is_some() {
            entries.push(entry);
        }
    }
    entries
}

fn shape_entries(shape: &SessionShape, bytes: &[u8]) -> Vec<PastEntry> {
    entries_of_lines(shape, lines_of(bytes).filter_map(|line| serde_json::from_str::<Value>(line).ok()))
}

/// An id at a place in a line, as text: a text or a number.
fn id_at(value: &Value, place: &str) -> Option<String> {
    match value.pointer(place)? {
        Value::String(id) if !id.is_empty() => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    }
}

/// The lines of a session kept as a tree that are on the branch it is on
/// ([`SessionTree`]), in the order of the file: its last line with an id,
/// the line that follows, and so back; and every line with no id.
fn on_branch(tree: &SessionTree, lines: Vec<Value>) -> Vec<Value> {
    let ids: Vec<Option<String>> = lines.iter().map(|line| id_at(line, &tree.id)).collect();
    let mut at: HashMap<&str, usize> = HashMap::new();
    for (n, id) in ids.iter().enumerate() {
        if let Some(id) = id {
            at.insert(id.as_str(), n);
        }
    }
    let mut keep = vec![false; lines.len()];
    let mut next = ids.iter().rposition(Option::is_some);
    // Each line once: a parent named in a loop ends the branch.
    while let Some(n) = next.filter(|n| !keep[*n]) {
        keep[n] = true;
        next = id_at(&lines[n], &tree.parent).and_then(|parent| at.get(parent.as_str()).copied());
    }
    lines.into_iter().zip(ids).zip(keep).filter(|((_, id), kept)| id.is_none() || *kept).map(|((line, _), _)| line).collect()
}

/// Every entry of a session read as lines already parsed.
pub fn entries_of_lines(shape: &SessionShape, lines: impl IntoIterator<Item = Value>) -> Vec<PastEntry> {
    let lines: Vec<Value> = lines.into_iter().collect();
    let lines = match &shape.tree {
        Some(tree) => on_branch(tree, lines),
        None => lines,
    };
    let mut entries: Vec<PastEntry> = Vec::new();
    let mut calls: HashMap<String, usize> = HashMap::new();
    for value in lines {
        let at = line_time(shape, &value);
        let mut read = Vec::new();
        read_line(&shape.lines, &value, at, &mut read);
        for read in read {
            match read {
                Piece::Entry(entry, call) => {
                    if let Some(call) = call {
                        calls.insert(call, entries.len());
                    }
                    entries.push(entry);
                }
                Piece::Output { call, output, failed } => {
                    if let Some(entry) = calls.get(&call).and_then(|n| entries.get_mut(*n)) {
                        entry.output = output;
                        entry.failed |= failed;
                    }
                }
            }
        }
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// A made-up harness's shape: one file a session, in a folder for each
    /// place it worked in; a line `kind` says what the line is.
    fn shape() -> SessionShape {
        serde_json::from_value(serde_json::json!({
            "folder": "~/.a-harness/log",
            "files": "*/{id}.jsonl",
            "at": "/when",
            "folder_at": [{ "at": "/where" }],
            "title_at": [{ "when": { "/kind": "named" }, "at": "/name" }],
            "parent_at": [{ "when": { "/kind": "begun" }, "at": "/by" }],
            "lines": [
                { "when": { "/kind": "said", "/hidden": true } },
                { "when": { "/kind": "said" }, "each": "/said/parts", "parts": [
                    { "when": { "/type": "text" }, "entry": { "from": "person", "text": "/text" } },
                    { "when": { "/type": "result" }, "entry": { "output_of": "/of", "output": "/out", "failed": "/bad" } }
                ]},
                { "when": { "/kind": "reply" }, "each": "/parts", "parts": [
                    { "when": { "/type": "text" }, "entry": { "from": "agent", "text": "/text" } },
                    { "when": { "/type": "thought" }, "entry": { "from": "agent", "thinking": "/text" } },
                    { "when": { "/type": "call" }, "entry": { "from": "agent", "tool": "/tool", "input": "/args", "call": "/id" } }
                ]},
                { "when": { "/kind": "squeezed" }, "entry": { "note": "Compacted", "text": "/summary" } }
            ]
        }))
        .unwrap()
    }

    fn write(dir: &Path, name: &str, lines: &[Value]) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let body: String = lines.iter().map(|line| format!("{line}\n")).collect();
        std::fs::write(&path, body).unwrap();
        path
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-node-past-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_name_is_a_session_by_its_pattern_and_holds_its_id() {
        assert_eq!(pattern_id("*/{id}.jsonl", "-home-me-work/1a2b.jsonl").as_deref(), Some("1a2b"));
        assert_eq!(pattern_id("*/{id}.jsonl", "-home-me-work/1a2b/sub/agent.jsonl"), None);
        let name = "2026/11/18/log-2026-11-18T10-00-00-0199-ab.jsonl";
        assert_eq!(pattern_id("*/*/*/log-????-??-??T??-??-??-{id}.jsonl", name).as_deref(), Some("0199-ab"));
        // With nothing to say where one run ends, `*` takes the least.
        assert_eq!(pattern_id("*/*/*/log-*-{id}.jsonl", name).as_deref(), Some("11-18T10-00-00-0199-ab"));
        assert_eq!(pattern_id("*/{id}.jsonl", "a/b.json"), None);
        assert_eq!(file_id(Kind::Open, "deep/er/x.session.jsonl"), Some(None));
        assert_eq!(file_id(Kind::Open, "x.jsonl"), None);
    }

    #[test]
    fn times_are_read_as_written() {
        assert_eq!(rfc3339("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(rfc3339("2026-03-04T09:12:00Z"), Some(1_772_615_520_000));
        assert_eq!(rfc3339("2026-03-04T13:12:00.5+04:00"), Some(1_772_615_520_500));
        assert_eq!(rfc3339("2026-03-04"), None);
        assert_eq!(time_of(&serde_json::json!(1_772_615_520)), Some(1_772_615_520_000));
    }

    #[test]
    fn an_open_session_is_read_by_its_rules() {
        let dir = scratch("open");
        let path = write(&dir, "a/one.session.jsonl", &[
            serde_json::json!({ "pill_session": 1, "id": "2026-03-04-gateway-fix", "started_at": "2026-03-04T09:12:00Z", "folder": "/w", "group": "g", "later_key": 1 }),
            serde_json::json!({ "from": "agent", "thinking": "first a thought" }),
            serde_json::json!({ "from": "person", "text": "Why does the gateway log the proxy's address?\nSecond line.", "at": "2026-03-04T09:12:00Z" }),
            serde_json::json!({ "from": "agent", "action": "Ran the tests", "tool": "shell", "input": "go test", "output": "FAIL", "failed": true, "mood": "calm" }),
            serde_json::json!({ "from": "agent", "text": "The key is [removed]." }),
            serde_json::json!({ "from": "agent" }),
            serde_json::json!({ "note": "Compacted", "text": "what it went on from" }),
        ]);
        let head = head(Kind::Open, &path, None, None).unwrap();
        assert_eq!(head.id, "2026-03-04-gateway-fix");
        // No title: the first line of the first message.
        assert_eq!(head.title, "Why does the gateway log the proxy's address?");
        assert!(head.first.ends_with("Second line."));
        assert_eq!((head.began, head.folder.as_deref(), head.group.as_deref()), (Some(1_772_615_520_000), Some("/w"), Some("g")));

        let entries = entries(Kind::Open, &path).unwrap();
        assert_eq!(entries.len(), 5, "an entry with nothing in it is left out: {entries:?}");
        assert_eq!(entries[2].rest["mood"], "calm", "what the format does not name is kept");
        assert!(entries[2].failed);
        assert_eq!(entries[3].text.as_deref(), Some("The key is [removed]."), "kept as written");
        assert_eq!(entries[4].note.as_deref(), Some("Compacted"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_that_is_not_an_open_session_says_why() {
        let dir = scratch("not-open");
        let path = write(&dir, "x.session.jsonl", &[serde_json::json!({ "id": "x" })]);
        assert!(head(Kind::Open, &path, None, None).unwrap_err().contains("pill_session"));
        let path = write(&dir, "y.session.jsonl", &[serde_json::json!({ "pill_session": 2, "id": "y" })]);
        assert!(head(Kind::Open, &path, None, None).unwrap_err().contains("version 2"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_harnesses_session_is_read_by_its_shape() {
        let dir = scratch("shape");
        let shape = shape();
        let path = write(&dir, "-w/abc.jsonl", &[
            serde_json::json!({ "kind": "begun", "by": "parent-1", "when": "2026-03-04T09:12:00Z" }),
            serde_json::json!({ "kind": "said", "hidden": true, "where": "/w", "said": { "parts": "not the first message" } }),
            serde_json::json!({ "kind": "said", "where": "/w", "said": { "parts": "Read the file, please." } }),
            serde_json::json!({ "kind": "reply", "parts": [
                { "type": "thought", "text": "It wants the file." },
                { "type": "call", "tool": "read", "args": { "path": "f" }, "id": "c1" },
            ]}),
            serde_json::json!({ "kind": "said", "said": { "parts": [{ "type": "result", "of": "c1", "out": [{ "type": "text", "text": "no such file" }], "bad": true }] } }),
            serde_json::json!({ "kind": "reply", "parts": [{ "type": "text", "text": "It is not there." }] }),
            serde_json::json!({ "kind": "named", "name": "An early name" }),
            serde_json::json!({ "kind": "squeezed", "summary": "what it went on from" }),
            serde_json::json!({ "kind": "named", "name": "Reading a file" }),
        ]);
        let head = head(Kind::Shape(&shape), &path, Some("abc".into()), None).unwrap();
        assert_eq!(head.id, "abc");
        assert_eq!(head.title, "Reading a file", "the last title counts");
        assert_eq!(head.first, "Read the file, please.", "a hidden line is no message");
        assert_eq!((head.folder.as_deref(), head.parent.as_deref(), head.began), (Some("/w"), Some("parent-1"), Some(1_772_615_520_000)));

        let entries = entries(Kind::Shape(&shape), &path).unwrap();
        let kinds: Vec<String> = entries
            .iter()
            .map(|entry| match entry {
                PastEntry { note: Some(note), .. } => format!("note {note}"),
                PastEntry { action: Some(action), output, failed, .. } => format!("action {action} -> {} {failed}", output.as_deref().unwrap_or("-")),
                PastEntry { thinking: Some(_), .. } => "thinking".into(),
                PastEntry { from, text: Some(text), .. } => format!("{from:?} {text}"),
                other => format!("{other:?}"),
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "Some(Person) Read the file, please.",
                "thinking",
                "action read -> no such file true",
                "Some(Agent) It is not there.",
                "note Compacted",
            ]
        );
        assert_eq!(entries[2].input.as_deref(), Some(r#"{"path":"f"}"#));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A Codex rollout that holds only what the harness counted is no
    /// session; one where only the agent spoke is one, untitled.
    #[test]
    fn a_file_of_usage_alone_is_no_session() {
        let manifest: Value = serde_json::from_str(include_str!("../../../harnesses/codex.json")).unwrap();
        let shape: SessionShape = serde_json::from_value(manifest["sessions"].clone()).unwrap();
        let dir = scratch("usage-alone");
        let meta = "{\"timestamp\":\"2026-11-17T10:00:00Z\",\"type\":\"session_meta\",\"payload\":{\"id\":\"u1\",\"cwd\":\"/w/demo\"}}\n";
        let usage = "{\"timestamp\":\"2026-11-17T10:00:01Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":5}}}}\n";
        let reply = "{\"timestamp\":\"2026-11-17T10:00:02Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"Done.\"}]}}\n";
        let alone = dir.join("alone.jsonl");
        std::fs::write(&alone, format!("{meta}{usage}{usage}")).unwrap();
        assert_eq!(head(Kind::Shape(&shape), &alone, Some("u1".into()), None).unwrap_err(), NOTHING_SAID);
        let empty = dir.join("empty.jsonl");
        std::fs::write(&empty, "").unwrap();
        assert_eq!(head(Kind::Shape(&shape), &empty, Some("u0".into()), None).unwrap_err(), NOTHING_SAID);
        let replied = dir.join("replied.jsonl");
        std::fs::write(&replied, format!("{meta}{usage}{reply}")).unwrap();
        let read = head(Kind::Shape(&shape), &replied, Some("u2".into()), None).unwrap();
        assert_eq!((read.title.as_str(), read.first.as_str(), read.folder.as_deref()), ("", "", Some("/w/demo")));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A session Pi 1.5.2 wrote (a run on pill's gateway that called
    /// `thread_create`), read by the shape `pi.json` ships.
    #[test]
    fn a_pi_session_is_read_by_the_shape_pi_ships() {
        let manifest: Value = serde_json::from_str(include_str!("../../../harnesses/pi.json")).unwrap();
        let shape: SessionShape = serde_json::from_value(manifest["sessions"].clone()).unwrap();
        let name = "--home-someone-work--/2026-12-05T05-41-59-720Z_01a244b9-3b28-7760-8c57-763511c9925d.jsonl";
        let id = pattern_id(&shape.files, name).expect("a Pi session's file name");
        assert_eq!(id, "01a244b9-3b28-7760-8c57-763511c9925d", "the id its first line says too");
        let dir = scratch("pi");
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, include_str!("../../../harnesses/samples/pi/--home-someone-work--/2026-12-05T05-41-59-720Z_01a244b9-3b28-7760-8c57-763511c9925d.jsonl")).unwrap();

        let head = head(Kind::Shape(&shape), &path, Some(id), None).unwrap();
        assert_eq!(head.folder.as_deref(), Some("/home/someone/work"));
        assert_eq!(head.title, "Start a thread titled Look at the logs.");
        assert_eq!(head.began, rfc3339("2026-12-05T05:41:59.720Z"));

        let entries = entries(Kind::Shape(&shape), &path).unwrap();
        assert_eq!(entries.len(), 3, "{entries:?}");
        assert_eq!((entries[0].from, entries[0].text.as_deref()), (Some(PastFrom::Person), Some("Start a thread titled Look at the logs.")));
        assert_eq!(entries[1].tool.as_deref(), Some("thread_create"));
        let input: Value = serde_json::from_str(entries[1].input.as_deref().unwrap()).unwrap();
        assert_eq!(input, serde_json::json!({ "title": "Look at the logs", "text": "Read the hub's logs from today." }));
        assert_eq!(entries[1].output.as_deref(), Some("Started thr_proof01: Look at the logs"), "the result is the call's output");
        assert!(!entries[1].failed);
        assert_eq!((entries[2].from, entries[2].text.as_deref()), (Some(PastFrom::Agent), Some("PI_ROUND_TRIP_OK")));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A session kept as a tree: only the branch of its last line is read,
    /// in the file's order, with the lines that hold no id; a parent that
    /// is missing, or named in a loop, ends the branch.
    #[test]
    fn a_tree_session_is_read_along_the_branch_it_is_on() {
        let shape: SessionShape = serde_json::from_value(serde_json::json!({
            "folder": "~/.a-harness/log",
            "files": "*/{id}.jsonl",
            "tree": { "id": "/n", "parent": "/up" },
            "lines": [{ "when": { "/kind": "said" }, "entry": { "from": "agent", "text": "/text" } }]
        }))
        .unwrap();
        let said = |n: Value, up: Value, text: &str| serde_json::json!({ "kind": "said", "n": n, "up": up, "text": text });
        let texts = |lines: Vec<Value>| -> Vec<String> { entries_of_lines(&shape, lines).into_iter().filter_map(|entry| entry.text).collect() };
        let lines = vec![
            serde_json::json!({ "kind": "said", "text": "no id: in no branch, kept" }),
            said("a".into(), Value::Null, "root"),
            said("b".into(), "a".into(), "left behind"),
            said("c".into(), "b".into(), "left behind too"),
            said(1.into(), "a".into(), "taken"),
            said("e".into(), 1.into(), "the last"),
        ];
        assert_eq!(texts(lines), ["no id: in no branch, kept", "root", "taken", "the last"]);
        // A parent no line has: the branch begins there.
        assert_eq!(texts(vec![said("a".into(), Value::Null, "root"), said("b".into(), "gone".into(), "orphan")]), ["orphan"]);
        // A loop ends where it comes round.
        assert_eq!(texts(vec![said("a".into(), "b".into(), "one"), said("b".into(), "a".into(), "two")]), ["one", "two"]);
        // No tree: every line, as before.
        let flat = SessionShape { tree: None, ..shape.clone() };
        assert_eq!(entries_of_lines(&flat, vec![said("a".into(), Value::Null, "x"), said("b".into(), Value::Null, "y")]).len(), 2);
    }

    /// Pi's session went back to its start and on again: the abandoned
    /// branch is left out, and its summary, a shell command the person ran
    /// and an extension's message the person saw are read.
    #[test]
    fn a_pi_session_with_an_abandoned_branch_reads_the_branch_it_is_on() {
        let manifest: Value = serde_json::from_str(include_str!("../../../harnesses/pi.json")).unwrap();
        let shape: SessionShape = serde_json::from_value(manifest["sessions"].clone()).unwrap();
        let at = "2026-12-05T05:00:00.000Z";
        let message = |id: &str, parent: Value, message: Value| serde_json::json!({ "type": "message", "id": id, "parentId": parent, "timestamp": at, "message": message });
        let user = |text: &str| serde_json::json!({ "role": "user", "content": text });
        let reply = |content: Value| serde_json::json!({ "role": "assistant", "content": content });
        let lines = vec![
            serde_json::json!({ "type": "session", "version": 3, "id": "sess-1", "timestamp": at, "cwd": "/w" }),
            serde_json::json!({ "type": "model_change", "id": "m1", "parentId": null, "timestamp": at, "provider": "pill", "modelId": "lyber-large" }),
            message("u1", "m1".into(), user("First try")),
            message("x1", "u1".into(), reply(serde_json::json!([{ "type": "text", "text": "On the first branch" }]))),
            message("u2", "x1".into(), user("Abandoned follow-up")),
            serde_json::json!({ "type": "branch_summary", "id": "b1", "parentId": "m1", "timestamp": at, "fromId": "u2", "summary": "Tried the first way; it failed." }),
            message("u3", "b1".into(), user("Second try")),
            message("x3", "u3".into(), reply(serde_json::json!([{ "type": "toolCall", "id": "t1", "name": "bash", "arguments": { "command": "echo ok" } }]))),
            message("r3", "x3".into(), serde_json::json!({ "role": "toolResult", "toolCallId": "t1", "toolName": "bash", "content": [{ "type": "text", "text": "ok" }], "isError": false })),
            message("k1", "r3".into(), serde_json::json!({ "role": "bashExecution", "command": "ls", "output": "a b", "exitCode": 0, "cancelled": false, "truncated": false, "timestamp": 1 })),
            serde_json::json!({ "type": "custom_message", "id": "c1", "parentId": "k1", "timestamp": at, "customType": "reminder", "content": "Remember the tests", "display": true }),
            serde_json::json!({ "type": "custom_message", "id": "c2", "parentId": "c1", "timestamp": at, "customType": "state", "content": [{ "type": "text", "text": "hidden" }], "display": false }),
            message("x4", "c2".into(), reply(serde_json::json!([{ "type": "text", "text": "Done on the second branch" }]))),
            serde_json::json!({ "type": "session_info", "id": "s1", "parentId": "x4", "timestamp": at, "name": "Two tries" }),
        ];
        let entries = entries_of_lines(&shape, lines);
        let read: Vec<String> = entries
            .iter()
            .map(|entry| match entry {
                PastEntry { note: Some(note), text, .. } => format!("note {note}: {}", text.as_deref().unwrap_or("-")),
                PastEntry { from, action: Some(action), output, .. } => format!("{from:?} action {action} -> {}", output.as_deref().unwrap_or("-")),
                PastEntry { from, name, text: Some(text), .. } => format!("{from:?} {} {text}", name.as_deref().unwrap_or("-")),
                other => format!("{other:?}"),
            })
            .collect();
        assert_eq!(
            read,
            [
                "note Branch summary: Tried the first way; it failed.",
                "Some(Person) - Second try",
                "Some(Agent) action bash -> ok",
                "Some(Person) action ls -> a b",
                "Some(Other) reminder Remember the tests",
                "Some(Agent) - Done on the second branch",
            ]
        );
        assert_eq!(entries[3].tool, None, "a command the person ran is no tool's call");
        assert_eq!(entries[1].at, rfc3339(at));
    }

    /// An Antigravity session (agy_acp_server 1.3.0 keeps each in a SQLite
    /// file, its steps as protocol buffers), read by the shape
    /// `antigravity.json` ships: each call's output found by its id, a
    /// failed call's error, and the folder its workspace's `file://` URI
    /// names.
    #[test]
    fn an_antigravity_session_is_read_by_the_shape_antigravity_ships() {
        let manifest: Value = serde_json::from_str(include_str!("../../../harnesses/antigravity.json")).unwrap();
        let shape: SessionShape = serde_json::from_value(manifest["sessions"].clone()).unwrap();
        let name = "3f2b9c1e-5d7a-4e8b-9c0d-1a2b3c4d5e6f.db";
        let id = pattern_id(&shape.files, name).expect("an Antigravity session's file name");
        assert_eq!(pattern_id(&shape.files, &format!("{name}-wal")), None, "its write-ahead log is no session");
        let dir = scratch("antigravity");
        let path = dir.join(name);
        std::fs::write(&path, include_bytes!("../../../harnesses/samples/antigravity/3f2b9c1e-5d7a-4e8b-9c0d-1a2b3c4d5e6f.db")).unwrap();

        let head = head(Kind::Shape(&shape), &path, Some(id), None).unwrap();
        assert_eq!(head.folder.as_deref(), Some("/home/someone/work"));
        assert_eq!(head.title, "Run the tests and tell me whether they pass.");
        assert_eq!(head.began, rfc3339("2026-12-05T05:41:59Z"), "its first step's time");
        assert_eq!(head.parent, None);

        let entries = entries(Kind::Shape(&shape), &path).unwrap();
        let read: Vec<String> = entries
            .iter()
            .map(|entry| match entry {
                PastEntry { tool: Some(tool), output, failed, .. } => format!("{tool} -> {}{}", output.as_deref().unwrap_or("-"), if *failed { " (failed)" } else { "" }),
                PastEntry { from, name, text, thinking, .. } => format!("{from:?} {} {}", name.as_deref().unwrap_or("-"), text.as_deref().or(thinking.as_deref()).unwrap_or("-")),
            })
            .collect();
        assert_eq!(
            read,
            [
                "Some(Person) - Run the tests and tell me whether they pass.",
                "Some(Agent) - The tests live under ./...; run them all once.",
                "run_command -> ok  \tsomeone/work/store\t0.41s\nok  \tsomeone/work/web\t0.12s\n",
                "call_mcp_tool -> {\"saved\":true}",
                "run_command -> golangci-lint: command not found (failed)",
                "Some(Other) work_reminder Reminder: keep going until the task is done.",
                "Some(Agent) - Both packages pass (`store` and `web`). The linter is not installed here.",
            ]
        );
        assert_eq!(entries[1].thinking.as_deref(), Some("The tests live under ./...; run them all once."));
        let input: Value = serde_json::from_str(entries[2].input.as_deref().unwrap()).unwrap();
        assert_eq!(input["CommandLine"], "go test ./...");
        assert_eq!(entries[6].at, rfc3339("2026-12-05T05:42:10Z"));
        let _ = std::fs::remove_dir_all(dir);
    }

    fn db_with(path: &Path, sql: &str) {
        rusqlite::Connection::open(path).unwrap().execute_batch(sql).unwrap();
    }

    /// A query that would change the file is refused before it runs, and
    /// a folder written as a `file://` URI reads as its path.
    #[test]
    fn a_session_file_is_only_read_and_a_folder_uri_is_its_path() {
        let dir = scratch("rows");
        let path = dir.join("one.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE lines (n INTEGER, said TEXT); INSERT INTO lines VALUES (1, 'kept');").unwrap();
        drop(db);
        let rows = SessionRows { query: "DELETE FROM lines".into(), ..SessionRows::default() };
        assert!(rows_of(&path, &rows, &rows.query, |_| true).unwrap_err().contains("SELECT"));
        let sneaky = "WITH gone AS (SELECT 1) DELETE FROM lines";
        assert!(rows_of(&path, &rows, sneaky, |_| true).is_err());
        let mut lines = Vec::new();
        rows_of(&path, &rows, "SELECT n, said FROM lines", |line| {
            lines.push(line);
            true
        })
        .unwrap();
        assert_eq!(lines, [serde_json::json!({ "n": 1, "said": "kept" })]);

        // Past its deadline, its rows, or its bytes, a read stops with why.
        db_with(&path, "CREATE TABLE many (n INTEGER, said TEXT); WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 50) INSERT INTO many SELECT n, 'some words' FROM c;");
        let slow = "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c) SELECT count(*) FROM c";
        let started = std::time::Instant::now();
        let why = rows_of_within(&path, &rows, slow, Duration::from_millis(200), 10, 1 << 20, |_| true).unwrap_err();
        assert!(why.contains("took longer"), "{why}");
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
        let why = rows_of_within(&path, &rows, "SELECT n FROM many", Duration::from_secs(5), 10, 1 << 20, |_| true).unwrap_err();
        assert!(why.contains("more than 10 rows"), "{why}");
        let why = rows_of_within(&path, &rows, "SELECT said FROM many", Duration::from_secs(5), 1_000, 100, |_| true).unwrap_err();
        assert!(why.contains("more than 100 bytes"), "{why}");
        // No write-ahead log beside it: opened immutable, and nothing is
        // written beside it; its schema's functions are not trusted.
        let opened = open_rows_db(&path, std::time::Instant::now() + Duration::from_secs(5)).unwrap();
        let trusted: i64 = opened.query_row("PRAGMA trusted_schema", [], |row| row.get(0)).unwrap();
        assert_eq!(trusted, 0);
        drop(opened);
        let beside: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(!beside.iter().any(|name| name.ends_with("-shm") || name.ends_with("-wal")), "{beside:?}");
        // A name that would end a URI's path is its own.
        let odd = dir.join("a ?#% b.db");
        std::fs::copy(&path, &odd).unwrap();
        let mut odd_lines = 0;
        rows_of(&odd, &rows, "SELECT n FROM lines", |_| {
            odd_lines += 1;
            true
        })
        .unwrap();
        assert_eq!(odd_lines, 1);

        assert_eq!(folder_of("file:///home/some%20one/work"), "/home/some one/work");
        assert_eq!(folder_of("file://localhost/srv/work"), "/srv/work");
        assert_eq!(folder_of("file:///C:/Users/someone"), "C:/Users/someone");
        assert_eq!(folder_of("/already/a/path"), "/already/a/path");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_long_session_keeps_its_last_title_from_the_end_and_its_first_message_from_the_start() {
        let dir = scratch("long");
        let shape = shape();
        let mut lines = vec![serde_json::json!({ "kind": "said", "where": "/w", "when": 1_772_615_520, "said": { "parts": "The very first." } })];
        let filler = "x".repeat(2_000);
        for n in 0..3_000 {
            lines.push(serde_json::json!({ "kind": "reply", "parts": [{ "type": "text", "text": format!("{n} {filler}") }] }));
            if n == 10 {
                lines.push(serde_json::json!({ "kind": "named", "name": "Early" }));
            }
        }
        let path = write(&dir, "-w/long.jsonl", &lines);
        let read = head(Kind::Shape(&shape), &path, Some("long".into()), None).unwrap();
        // The only title is far from the end: what the index had stands,
        // and with nothing before, the first message names it.
        assert_eq!(read.title, "The very first.");
        let before = Head { title: "Early".into(), ..Head::default() };
        assert_eq!(head(Kind::Shape(&shape), &path, Some("long".into()), Some(&before)).unwrap().title, "Early");
        let mut more = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        std::io::Write::write_all(&mut more, b"{\"kind\":\"named\",\"name\":\"Late\"}\n").unwrap();
        assert_eq!(head(Kind::Shape(&shape), &path, Some("long".into()), Some(&before)).unwrap().title, "Late");
        let _ = std::fs::remove_dir_all(dir);
    }
}
