//! Pictures a thread's reply names by a path where it runs
//! (`![Shot](shots/s1.png)`, `![](file:///work/out.png)`), kept by the hub
//! once the turn that wrote them ends, while the machine or cloud sandbox
//! it ran on is still there: a cloud sandbox is let go after a while idle,
//! and a reply's pictures went with it.
//!
//! After a turn ends ([`snapshot_after_turn`]) the runs of text it wrote
//! are read whole (a block streams in many pieces, so a picture may be cut
//! across two), off the async threads and in time bounded by their length,
//! and each Markdown picture outside code naming a local picture file is
//! read from the thread's machine as the thread reads it
//! ([`crate::files::Files::thread_file`]), checked by its bytes to be the
//! picture its name says, and kept as the thread's sender's own
//! ([`crate::attachments::keep_ask_bytes`]), as an ask's pictures are.
//! Where its destination lies whole in one streamed piece, that piece is
//! said again in place naming the kept file (`pill-att://<id>`)
//! ([`crate::transcripts::Transcripts::rewrite_text_block`]); no text ever
//! moves from one piece to another, so a reader holding some old pieces
//! and some new joins the reply whole. The thread keeps which file each
//! path was kept as ([`crate::transcripts::Transcripts::kept_image_for_thread`]),
//! so a picture cut across pieces, one `attachment.picture` does not draw
//! (an SVG, a BMP, an icon), and an app that drew the reply before it was
//! said again all still read the path once its machine is away or the file
//! is gone ([`crate::files::Files::read`]). Every file kept is the
//! thread's, let go when it is dropped.
//!
//! Each picture is best effort: one not read, not a picture, or too large
//! is left as it was, and the rest go on; nothing fails the turn. A turn
//! keeps at most [`IMAGES_MOST`] pictures and [`TURN_BYTES_MOST`] in all,
//! a thread [`THREAD_IMAGES_MOST`].

use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

use pill_proto::ThreadId;

use crate::transcripts::{TextBlockRewrite, TurnTextBlock};
use crate::way_in::WayIn;

/// The most pictures one turn keeps; any past it are left as they are.
pub(crate) const IMAGES_MOST: usize = 64;
/// The most a thread keeps in all (`thread_kept_att`), so a thread that
/// takes screenshots in a loop never fills the hub; any past it are left
/// as they are.
pub(crate) const THREAD_IMAGES_MOST: usize = 512;
/// The most one picture kept may be: a raster picture, and an SVG.
pub(crate) const RASTER_MOST: u64 = 16 * 1024 * 1024;
pub(crate) const SVG_MOST: u64 = 4 * 1024 * 1024;
/// The most one turn keeps in all.
pub(crate) const TURN_BYTES_MOST: u64 = 128 * 1024 * 1024;
/// The longest path a picture's source may be.
const PATH_MOST: usize = 2048;

/// The names of pictures, as the app tells them (`md/imageRef.ts`
/// `PICTURE`, with the phone's and the old formats beside).
const PICTURE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico", "heic", "heif"];

/// A Markdown picture naming a local picture file: where its destination
/// is in the text (inside `<…>` when written so), and the path it names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LocalImage {
    pub dest: Range<usize>,
    pub path: String,
}

/// After a turn of `thread` ended at piece `to` (its end's mark): its
/// pictures kept, off the turn's end (`tokio::spawn`), never holding it
/// up. Where the turn began is read from the store
/// ([`crate::transcripts::Transcripts::turn_text_blocks`]).
pub(crate) fn snapshot_after_turn(way: Arc<WayIn>, thread: ThreadId, to: u64) {
    tokio::spawn(async move {
        if let Err(why) = snapshot(&way, &thread, to).await {
            eprintln!("pill-hub: thread {thread}: the pictures its reply names could not be kept: {why}");
        }
    });
}

/// A run of a turn's text and the local pictures it names.
type Found = (TurnTextBlock, Vec<LocalImage>);

/// What a picture read for a turn came to.
#[derive(Clone)]
struct Kept {
    att: String,
    /// Named by its kept file in the reply (`attachment.picture` draws it);
    /// else left by its path, read from what was kept.
    rewrite: bool,
}

/// [`snapshot_after_turn`]: how many pictures it kept for the thread.
pub(crate) async fn snapshot(way: &WayIn, thread: &ThreadId, to: u64) -> Result<usize, String> {
    way.transcripts.flush().await;
    let (transcripts, id) = (way.transcripts.clone(), thread.clone());
    // Read and scanned off the async threads: a reply is the model's,
    // and may be long.
    let read = tokio::task::spawn_blocking(move || -> Result<(Vec<Found>, usize), String> {
        let found: Vec<Found> = transcripts
            .turn_text_blocks(&id, to)?
            .into_iter()
            .filter_map(|run| {
                let images = local_images(&run.text());
                (!images.is_empty()).then_some((run, images))
            })
            .collect();
        let held = if found.is_empty() { 0 } else { transcripts.kept_atts(&id)? };
        Ok((found, held))
    })
    .await
    .map_err(|err| err.to_string())??;
    let (found, held) = read;
    if found.is_empty() {
        return Ok(0);
    }
    let (Some(files), Some(stores)) = (way.files.get(), way.stores.get()) else { return Ok(0) };
    let id = thread.clone();
    // A thread the record no longer holds keeps nothing.
    let Some(sender) = way.record.read(move |store| crate::way_in::thread_sender(store, &id)).await.map_err(|err| err.to_string())? else { return Ok(0) };
    let own_only = matches!(sender, crate::attachments::Sender::Contact(_));
    // Kept as it sends, in no project for a straddler.
    let sender = way.keep_sender_of(&pill_proto::Actor::Thread { thread: thread.clone() }, &sender).await;
    let now = way.clock.now();
    let mut room = THREAD_IMAGES_MOST.saturating_sub(held);
    let mut kept: HashMap<String, Option<Kept>> = HashMap::new();
    let (mut tried, mut spent, mut away, mut past_most, mut full) = (0usize, 0u64, false, 0usize, false);
    for image in found.iter().flat_map(|(_, images)| images) {
        if kept.contains_key(&image.path) {
            continue;
        }
        // Its machine away: neither is any other picture it names there.
        if away {
            kept.insert(image.path.clone(), None);
            continue;
        }
        if room == 0 {
            full = true;
            kept.insert(image.path.clone(), None);
            continue;
        }
        if tried >= IMAGES_MOST {
            past_most += 1;
            kept.insert(image.path.clone(), None);
            continue;
        }
        tried += 1;
        let svg = is_svg_name(&image.path);
        let most = if svg { SVG_MOST } else { RASTER_MOST }.min(TURN_BYTES_MOST.saturating_sub(spent));
        if most == 0 {
            kept.insert(image.path.clone(), None);
            continue;
        }
        let (name, bytes) = match files.thread_file(&way.record, thread, &image.path, own_only, most).await {
            Ok(read) => read,
            Err(why) => {
                away = why.machine_away() || why.sandbox_away();
                kept.insert(image.path.clone(), None);
                continue;
            }
        };
        // Every byte read counts, a picture or not.
        spent += bytes.len() as u64;
        let Some(mime) = picture_mime(&bytes, svg) else {
            kept.insert(image.path.clone(), None);
            continue;
        };
        let drawn = crate::pictures::Pictures::kind_of(&bytes).is_some();
        let (keep_in, sender, made_in) = (stores.clone(), sender.clone(), thread.clone());
        let stored = tokio::task::spawn_blocking(move || crate::attachments::keep_ask_bytes(&keep_in, &bytes, Some(&name), Some(mime), &sender, Some(&made_in), now, most)).await;
        match stored {
            Ok(Ok(meta)) => {
                room -= 1;
                let rewrite = drawn || meta.derivatives.iter().any(|made| made.purpose == pill_proto::wire::PREVIEW_VARIANT);
                kept.insert(image.path.clone(), Some(Kept { att: meta.id.to_string(), rewrite }));
            }
            Ok(Err(why)) => {
                eprintln!("pill-hub: thread {thread}: a picture its reply names could not be kept: {why}");
                kept.insert(image.path.clone(), None);
            }
            Err(why) => {
                eprintln!("pill-hub: thread {thread}: a picture its reply names could not be kept: {why}");
                kept.insert(image.path.clone(), None);
            }
        }
    }
    if past_most > 0 {
        eprintln!("pill-hub: thread {thread}: {past_most} pictures past the {IMAGES_MOST} a turn keeps were left as they are");
    }
    if full {
        eprintln!("pill-hub: thread {thread}: it keeps the {THREAD_IMAGES_MOST} pictures a thread may; the rest its replies name were left as they are");
    }
    let mut count = 0;
    for (run, images) in found {
        let named: Vec<(String, String)> = images.iter().filter_map(|image| kept.get(&image.path).cloned().flatten().map(|k| (image.path.clone(), k.att))).collect();
        if named.is_empty() {
            continue;
        }
        let pieces = piece_rewrites(&run, &images, |path| kept.get(path).cloned().flatten().filter(|k| k.rewrite).map(|k| format!("pill-att://{}", k.att)));
        let mut unique = named;
        unique.sort();
        unique.dedup();
        let mut kept_atts: Vec<String> = unique.iter().map(|(_, att)| att.clone()).collect();
        kept_atts.sort();
        kept_atts.dedup();
        let rewrite = TextBlockRewrite { thread: thread.clone(), block: run.block, pieces, kept: unique.clone(), kept_atts, at: now };
        match way.transcripts.rewrite_text_block(rewrite).await {
            Ok(true) => count += unique.len(),
            // Said otherwise meanwhile (taken back, grown): left as it is.
            Ok(false) => {}
            Err(why) => eprintln!("pill-hub: thread {thread}: a reply naming kept pictures could not be said again: {why}"),
        }
    }
    Ok(count)
}

/// Each piece of `run` that names a picture `to` names otherwise, said
/// again in place: `(seq, old_text, new_text)`. A destination is changed
/// only where it lies whole in one piece, so no text ever moves from one
/// piece to another and any mix of old and new pieces joins whole; one cut
/// across pieces keeps its path (what was kept still answers a read of it).
/// `images` are found in the run's text joined ([`local_images`]).
pub(crate) fn piece_rewrites(run: &TurnTextBlock, images: &[LocalImage], to: impl Fn(&str) -> Option<String>) -> Vec<(u64, String, String)> {
    let mut out = Vec::new();
    let mut start = 0usize;
    for piece in &run.pieces {
        let end = start + piece.text.len();
        let inside: Vec<LocalImage> =
            images.iter().filter(|image| image.dest.start >= start && image.dest.end <= end).map(|image| LocalImage { dest: image.dest.start - start..image.dest.end - start, path: image.path.clone() }).collect();
        if !inside.is_empty() {
            let new_text = rewritten(&piece.text, &inside, &to);
            if new_text != piece.text {
                out.push((piece.seq, piece.text.clone(), new_text));
            }
        }
        start = end;
    }
    out
}

/// `text` with each picture's destination `to` names in place of its path
/// (none: left as written).
pub(crate) fn rewritten(text: &str, images: &[LocalImage], to: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    let mut sorted: Vec<&LocalImage> = images.iter().collect();
    sorted.sort_by_key(|image| image.dest.start);
    for image in sorted {
        if image.dest.start < at {
            continue;
        }
        let Some(dest) = to(&image.path) else { continue };
        out.push_str(&text[at..image.dest.start]);
        out.push_str(&dest);
        at = image.dest.end;
    }
    out.push_str(&text[at..]);
    out
}

/// Every Markdown picture in `text` outside code (fenced blocks and inline
/// spans) that names a local picture file ([`local_path`]), in order. In
/// time bounded by the text's length, whatever it holds: brackets are
/// matched in one pass, and the reading of destinations and titles shares
/// a budget of steps a few times the text's length.
pub(crate) fn local_images(text: &str) -> Vec<LocalImage> {
    if !text.contains("![") {
        return Vec::new();
    }
    let mut code = code_ranges(text);
    code.sort_by_key(|range| range.start);
    let in_code = |at: usize| {
        let i = code.partition_point(|range| range.end <= at);
        code.get(i).is_some_and(|range| range.start <= at)
    };
    let bytes = text.as_bytes();
    let closes = closing_brackets(bytes);
    let mut budget = text.len().saturating_mul(SCAN_STEPS).saturating_add(SCAN_FLOOR);
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(found) = text[at..].find("![") {
        let start = at + found;
        at = start + 2;
        if in_code(start) || escaped(bytes, start) {
            continue;
        }
        let Some(close) = closes.get(&(start + 1)).copied() else { continue };
        let Some((dest, end)) = picture_after(text, close, &mut budget) else {
            if budget == 0 {
                eprintln!("pill-hub: a reply's pictures were read only so far: it is shaped to be slow to read");
                break;
            }
            continue;
        };
        let raw = &text[dest.clone()];
        let angle = bytes.get(dest.start.wrapping_sub(1)) == Some(&b'<');
        let written = if angle { raw.to_owned() } else { unescape(raw) };
        if let Some(path) = local_path(&written) {
            out.push(LocalImage { dest, path });
        }
        at = end;
    }
    out
}

/// How many steps reading pictures' destinations and titles may take, for
/// each byte of the text, and at least.
const SCAN_STEPS: usize = 8;
const SCAN_FLOOR: usize = 1 << 20;
/// The longest title read.
const TITLE_MOST: usize = 4096;

/// Where each `[` of `bytes` closes, nested brackets matched and escapes
/// passed over, as a picture's words are read: one pass.
fn closing_brackets(bytes: &[u8]) -> HashMap<usize, usize> {
    let mut closes = HashMap::new();
    let mut open: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'[' => open.push(i),
            b']' => {
                if let Some(from) = open.pop() {
                    closes.insert(from, i);
                }
            }
            _ => {}
        }
        i += 1;
    }
    closes
}

/// Whether the byte at `at` is escaped by an odd run of backslashes.
fn escaped(bytes: &[u8], at: usize) -> bool {
    bytes[..at].iter().rev().take_while(|b| **b == b'\\').count() % 2 == 1
}

/// Backslash escapes of ASCII punctuation read, as Markdown reads them in a
/// destination.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.peek().copied().filter(char::is_ascii_punctuation) {
                out.push(next);
                chars.next();
                continue;
            }
        }
        out.push(c);
    }
    out
}

/// The picture whose words close at `close` (its `]`): its destination's
/// range (inside `<…>` when so written) and where the picture ends. None
/// when what follows is no picture, or `budget` (steps, shared by every
/// picture of a text) runs out.
fn picture_after(text: &str, close: usize, budget: &mut usize) -> Option<(Range<usize>, usize)> {
    let bytes = text.as_bytes();
    let mut i = close;
    if bytes.get(i + 1) != Some(&b'(') {
        return None;
    }
    i += 2;
    i = skip_space(bytes, i);
    let mut step = |n: usize| -> Option<()> {
        *budget = budget.checked_sub(n)?;
        Some(())
    };
    let dest;
    if bytes.get(i) == Some(&b'<') {
        let from = i + 1;
        let mut j = from;
        while j < bytes.len() && bytes[j] != b'>' {
            step(1)?;
            if matches!(bytes[j], b'\n' | b'<') || j - from > PATH_MOST {
                return None;
            }
            if bytes[j] == b'\\' {
                j += 1;
            }
            j += 1;
        }
        if j >= bytes.len() {
            return None;
        }
        dest = from..j;
        i = j + 1;
    } else {
        let from = i;
        let mut parens = 0usize;
        while i < bytes.len() {
            step(1)?;
            if i - from > PATH_MOST {
                return None;
            }
            let b = bytes[i];
            if b == b'\\' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
            if b.is_ascii_whitespace() || b.is_ascii_control() {
                break;
            }
            if b == b'(' {
                parens += 1;
            } else if b == b')' {
                if parens == 0 {
                    break;
                }
                parens -= 1;
            }
            i += 1;
        }
        if parens != 0 || i == from {
            return None;
        }
        dest = from..i;
    }
    let after_dest = i;
    i = skip_space(bytes, i);
    // A title, after some space.
    if i > after_dest {
        if let Some(close) = match bytes.get(i) {
            Some(b'"') => Some(b'"'),
            Some(b'\'') => Some(b'\''),
            Some(b'(') => Some(b')'),
            _ => None,
        } {
            let from = i + 1;
            let mut j = from;
            while j < bytes.len() && bytes[j] != close {
                step(1)?;
                if j - from > TITLE_MOST {
                    return None;
                }
                if bytes[j] == b'\\' {
                    j += 1;
                }
                j += 1;
            }
            if j >= bytes.len() {
                return None;
            }
            i = skip_space(bytes, j + 1);
        }
    }
    (bytes.get(i) == Some(&b')')).then_some((dest, i + 1))
}

/// Past spaces and tabs, and one line's end.
fn skip_space(bytes: &[u8], mut i: usize) -> usize {
    let mut lines = 0;
    while i < bytes.len() {
        match bytes[i] {
            b' ' | b'\t' => {}
            b'\n' if lines == 0 => lines += 1,
            b'\r' => {}
            _ => break,
        }
        i += 1;
    }
    i
}

/// The ranges of `text` that are code: fenced blocks (```` ``` ```` or
/// `~~~`, closed by a fence of the same character at least as long, or
/// running to the end) and inline spans (a run of backticks closed by a
/// run of the same length; an unclosed run is plain text).
pub(crate) fn code_ranges(text: &str) -> Vec<Range<usize>> {
    let mut ranges: Vec<Range<usize>> = Vec::new();
    // Fenced blocks, line by line.
    let mut open: Option<(u8, usize, usize)> = None;
    let mut line_start = 0;
    for line in text.split_inclusive('\n') {
        let line_end = line_start + line.len();
        let indent = line.bytes().take_while(|b| *b == b' ').count();
        let rest = &line.as_bytes()[indent.min(line.len())..];
        let fence = (indent <= 3)
            .then(|| rest.first().copied().filter(|c| *c == b'`' || *c == b'~'))
            .flatten()
            .map(|c| (c, rest.iter().take_while(|b| **b == c).count()))
            .filter(|(_, n)| *n >= 3);
        match (open, fence) {
            (None, Some((c, n))) => {
                // A backtick fence's info string holds no backtick.
                let info = &rest[n..];
                if c != b'`' || !info.contains(&b'`') {
                    open = Some((c, n, line_start));
                }
            }
            (Some((c, n, from)), Some((close, m))) if close == c && m >= n && rest[m..].iter().all(|b| b.is_ascii_whitespace()) => {
                ranges.push(from..line_end);
                open = None;
            }
            _ => {}
        }
        line_start = line_end;
    }
    if let Some((_, _, from)) = open {
        ranges.push(from..text.len());
    }
    // Inline spans, outside the blocks: every run of backticks found in
    // one pass, each closed by the next run of the same length before the
    // next block, in time bounded by the text's length.
    let bytes = text.as_bytes();
    // The text between the blocks, each a span may not leave.
    let mut gaps: Vec<Range<usize>> = Vec::with_capacity(ranges.len() + 1);
    let mut from = 0;
    for range in &ranges {
        gaps.push(from..range.start);
        from = range.end;
    }
    gaps.push(from..bytes.len());
    // Each run: where it starts, how long it is, and the gap it is in.
    let mut runs: Vec<(usize, usize, usize)> = Vec::new();
    for (segment, gap) in gaps.into_iter().enumerate() {
        let mut i = gap.start;
        while i < gap.end {
            if bytes[i] != b'`' {
                i += 1;
                continue;
            }
            let n = bytes[i..gap.end].iter().take_while(|b| **b == b'`').count();
            // An escaped backtick is text: the rest of its run, a run.
            if escaped(bytes, i) {
                if n > 1 {
                    runs.push((i + 1, n - 1, segment));
                }
            } else {
                runs.push((i, n, segment));
            }
            i += n;
        }
    }
    let mut by_length: HashMap<usize, std::collections::VecDeque<usize>> = HashMap::new();
    for (k, (_, n, _)) in runs.iter().enumerate() {
        by_length.entry(*n).or_default().push_back(k);
    }
    let mut k = 0;
    while k < runs.len() {
        let (start, n, segment) = runs[k];
        let Some(same) = by_length.get_mut(&n) else {
            k += 1;
            continue;
        };
        while same.front().is_some_and(|j| *j <= k) {
            same.pop_front();
        }
        match same.front().copied() {
            Some(j) if runs[j].2 == segment => {
                same.pop_front();
                ranges.push(start..runs[j].0 + n);
                k = j + 1;
            }
            // Unclosed: plain text.
            _ => k += 1,
        }
    }
    ranges
}

/// The local picture file a picture's destination names, as the app reads
/// it (`md/imageRef.ts`): `file:///…` and `file://localhost/…` taken as the
/// path they hold, escapes read where they read, a leading `./` dropped.
/// None for anything remote or already kept (`http:`, `https:`, `//host`,
/// `data:`, `blob:`, `javascript:`, `pill-att://`, `pill-wiki-asset://`, a
/// bare `att_…` or `was_…`, any other scheme), a path climbing out with
/// `..`, one holding control characters, or one not named as a picture.
pub(crate) fn local_path(dest: &str) -> Option<String> {
    let dest = dest.trim();
    if dest.is_empty() || dest.len() > PATH_MOST || dest.chars().any(char::is_control) {
        return None;
    }
    let lower = dest.to_ascii_lowercase();
    if network_path(&lower) {
        return None;
    }
    if is_kept_id(dest) {
        return None;
    }
    let path = if lower.starts_with("file:") {
        if lower.starts_with("file://localhost/") {
            &dest["file://localhost".len()..]
        } else if lower.starts_with("file:///") && !lower.starts_with("file:////") {
            &dest["file://".len()..]
        } else {
            return None;
        }
    } else if has_scheme(&lower) {
        return None;
    } else {
        dest
    };
    let path = percent_decoded(path).unwrap_or_else(|| path.to_owned());
    if path.chars().any(char::is_control) || path.split(['/', '\\']).any(|part| part == "..") {
        return None;
    }
    if network_path(&path) {
        return None;
    }
    let path = strip_dot(&path);
    if path.is_empty() || network_path(path) || !is_picture_name(path) {
        return None;
    }
    Some(path.to_owned())
}

/// The keys a read of `requested` (as the app asks a thread's file:
/// `file://` dropped, escapes read) may have been kept under
/// ([`crate::transcripts::Transcripts::kept_image_for_thread`]): the path itself, a leading
/// `./` dropped, and, with the folders the thread works in, the same path
/// relative to one or inside one.
pub(crate) fn lookup_keys(requested: &str, folders: &[String]) -> Vec<String> {
    let p = requested.trim();
    if p.is_empty() || p.len() > PATH_MOST || p.chars().any(char::is_control) {
        return Vec::new();
    }
    let lower = p.to_ascii_lowercase();
    let p = if lower.starts_with("file://localhost/") {
        &p["file://localhost".len()..]
    } else if lower.starts_with("file://") {
        &p["file://".len()..]
    } else {
        p
    };
    let p = strip_dot(p);
    if p.is_empty() || !is_picture_name(p) || p.split(['/', '\\']).any(|part| part == "..") {
        return Vec::new();
    }
    let mut keys = vec![p.to_owned()];
    for folder in folders {
        let folder = folder.trim().trim_end_matches('/');
        if folder.is_empty() {
            continue;
        }
        let other = match p.strip_prefix(folder).and_then(|rest| rest.strip_prefix('/')) {
            Some(rest) => strip_dot(rest).to_owned(),
            None if !p.starts_with('/') => format!("{folder}/{p}"),
            None => continue,
        };
        if !other.is_empty() && !keys.contains(&other) {
            keys.push(other);
        }
    }
    keys
}

/// A path naming another machine (`//host`, `\\\\host`, or the two
/// slashes mixed), as the app never reads one (`elsewhere`).
fn network_path(path: &str) -> bool {
    let head = path.as_bytes();
    head.len() >= 2 && matches!(head[0], b'/' | b'\\') && matches!(head[1], b'/' | b'\\')
}

fn strip_dot(mut path: &str) -> &str {
    while let Some(rest) = path.strip_prefix("./") {
        path = rest.trim_start_matches('/');
    }
    path
}

/// A scheme (`name:`), never a Windows drive (`C:\`, `C:/`).
fn has_scheme(lower: &str) -> bool {
    let Some(colon) = lower.find(':') else { return false };
    let name = &lower[..colon];
    let drive = name.len() == 1 && lower[colon + 1..].starts_with(['/', '\\']);
    !drive && !name.is_empty() && name.as_bytes()[0].is_ascii_alphabetic() && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
}

/// A bare kept id: an attachment's (`att_…`) or a wiki picture's (`was_…`).
fn is_kept_id(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("att_").or_else(|| s.strip_prefix("was_")) else { return false };
    rest.len() == 26 && rest.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Its escapes read (`%20`), when they all read as UTF-8; else none.
fn percent_decoded(s: &str) -> Option<String> {
    if !s.contains('%') {
        return Some(s.to_owned());
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn extension(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next()?;
    let (stem, ext) = name.rsplit_once('.')?;
    (!stem.is_empty()).then(|| ext.to_ascii_lowercase())
}

/// Whether a path is named as a picture.
pub(crate) fn is_picture_name(path: &str) -> bool {
    extension(path).is_some_and(|ext| PICTURE_EXTS.contains(&ext.as_str()))
}

fn is_svg_name(path: &str) -> bool {
    extension(path).as_deref() == Some("svg")
}

/// The type a picture's bytes say it is, when they are the picture its name
/// says (`svg`: an SVG document; else a raster picture): never text, a page
/// or an empty file named as one.
pub(crate) fn picture_mime(bytes: &[u8], svg: bool) -> Option<&'static str> {
    if svg {
        return is_svg(bytes).then_some("image/svg+xml");
    }
    if let Some(kind) = crate::pictures::Pictures::kind_of(bytes) {
        return Some(kind);
    }
    if bytes.len() >= 26 && bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.len() >= 22 && bytes.starts_with(&[0, 0, 1, 0]) && bytes[4..6] != [0, 0] {
        return Some("image/x-icon");
    }
    iso_picture(bytes)
}

/// An AVIF, HEIC or HEIF picture: an ISO file whose `ftyp` box names an
/// image brand, as its major brand or among its compatible ones.
fn iso_picture(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return None;
    }
    let size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let end = size.clamp(16, 256).min(bytes.len());
    let mut brands = vec![&bytes[8..12]];
    let mut at = 16;
    while at + 4 <= end {
        brands.push(&bytes[at..at + 4]);
        at += 4;
    }
    brands.iter().find_map(|brand| match *brand {
        b"avif" | b"avis" => Some("image/avif"),
        b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" => Some("image/heic"),
        b"mif1" | b"msf1" => Some("image/heif"),
        _ => None,
    })
}

/// An SVG document: UTF-8 whose first element, past an XML declaration,
/// comments, a doctype and space, is `<svg`.
fn is_svg(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(64 * 1024)];
    let text = String::from_utf8_lossy(head);
    let mut rest = text.trim_start_matches('\u{feff}');
    loop {
        rest = rest.trim_start();
        if let Some(after) = rest.strip_prefix("<?") {
            let Some(end) = after.find("?>") else { return false };
            rest = &after[end + 2..];
        } else if let Some(after) = rest.strip_prefix("<!--") {
            let Some(end) = after.find("-->") else { return false };
            rest = &after[end + 3..];
        } else if rest.get(..9).is_some_and(|head| head.eq_ignore_ascii_case("<!doctype")) {
            let Some(end) = rest.find('>') else { return false };
            rest = &rest[end + 1..];
        } else {
            break;
        }
    }
    let Some(after) = rest.strip_prefix("<svg") else { return false };
    after.starts_with(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(text: &str) -> Vec<String> {
        local_images(text).into_iter().map(|image| image.path).collect()
    }

    #[test]
    fn reply_media_finds_local_pictures_outside_code() {
        let text = "Here: ![Shot](omp-real-designs/shot.png)\n\n```\n![In a fence](fenced.png)\n```\n~~~~md\n![Tilde](tilde.png)\n~~~~\nand `![inline](inline.png)` and ``a ` ![two](two.png) `` then ![After](after.png)";
        assert_eq!(paths(text), ["omp-real-designs/shot.png", "after.png"]);
        // An unclosed fence runs to the end.
        assert_eq!(paths("![a](a.png)\n```\n![b](b.png)"), ["a.png"]);
        // An unclosed backtick is plain text.
        assert_eq!(paths("a ` b ![c](c.png)"), ["c.png"]);
        // An escaped `!` or `[` is no picture.
        assert_eq!(paths(r"\![a](a.png) !\[b](b.png)"), Vec::<String>::new());
    }

    #[test]
    fn reply_media_reads_destinations_as_markdown_does() {
        let text = "![a](<dir/my shot.png>) ![b](shots/img(1).png) ![b2](a(b(c)).png) ![c](c.PNG \"caption\") ![d](d.jpeg 'x') ![e](e.webp (t)) ![f](file:///work/out.gif) ![g](file://localhost/tmp/g.svg) ![h](./rel/h.avif) ![i](shots/a%20b.png) ![j](C:/pics/j.bmp)";
        assert_eq!(paths(text), ["dir/my shot.png", "shots/img(1).png", "a(b(c)).png", "c.PNG", "d.jpeg", "e.webp", "/work/out.gif", "/tmp/g.svg", "rel/h.avif", "shots/a b.png", "C:/pics/j.bmp"]);
        // Its range is the destination alone, inside `<…>`.
        let text = "x ![a](<dir/my shot.png> \"t\") y";
        let found = local_images(text);
        assert_eq!(&text[found[0].dest.clone()], "dir/my shot.png");
        assert_eq!(rewritten(text, &found, |_| Some("pill-att://att_X".into())), "x ![a](<pill-att://att_X> \"t\") y");
        let text = "![Shot](s.png \"Cap\") and ![Two](t.png)";
        let found = local_images(text);
        assert_eq!(rewritten(text, &found, |p| (p == "s.png").then(|| "pill-att://att_1".into())), "![Shot](pill-att://att_1 \"Cap\") and ![Two](t.png)");
    }

    #[test]
    fn reply_media_never_takes_remote_kept_or_unsafe_sources() {
        for dest in [
            "http://x.test/a.png",
            "https://x.test/a.png",
            "//x.test/a.png",
            "data:image/png;base64,AAAA.png",
            "blob:abc.png",
            "javascript:alert(1).png",
            "pill-att://att_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "pill-wiki-asset://was_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "att_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "was_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "../escape.png",
            "a/../../b.png",
            "a%2F..%2Fb.png/../c.png",
            "report.pdf",
            "notes.txt",
            "file://host/share/a.png",
            "a\u{0}b.png",
            "a%00b.png",
            "noext",
            ".png",
        ] {
            assert_eq!(local_path(dest), None, "{dest:?}");
        }
        // A space ends a bare destination: no picture, as Markdown reads it.
        assert_eq!(paths("![b](shots/img (1).png)"), Vec::<String>::new());
        assert_eq!(paths("![a](https://x.test/a.png) ![b](data:x) ![c](pill-att://att_01ARZ3NDEKTSV4RRFFQ69G5FAV)"), Vec::<String>::new());
    }

    #[test]
    fn reply_media_checks_pictures_by_their_bytes() {
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        assert_eq!(picture_mime(png, false), Some("image/png"));
        assert_eq!(picture_mime(b"\xff\xd8\xff\xe0 jfif", false), Some("image/jpeg"));
        assert_eq!(picture_mime(b"GIF89a....", false), Some("image/gif"));
        assert_eq!(picture_mime(b"RIFF\0\0\0\0WEBPVP8 ", false), Some("image/webp"));
        assert_eq!(picture_mime(b"\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf", false), Some("image/avif"));
        assert_eq!(picture_mime(b"\0\0\0\x18ftypheic\0\0\0\0mif1heic", false), Some("image/heic"));
        assert_eq!(picture_mime(b"\0\0\0\x18ftypmp42\0\0\0\0mp42isom", false), None, "a clip is no picture");
        let svg = b"<?xml version=\"1.0\"?>\n<!-- made -->\n<!DOCTYPE svg>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        assert_eq!(picture_mime(svg, true), Some("image/svg+xml"));
        assert_eq!(picture_mime(b"\xef\xbb\xbf<svg>", true), Some("image/svg+xml"));
        // Named as a picture, and not one.
        assert_eq!(picture_mime(b"just some words", false), None);
        assert_eq!(picture_mime(b"<!doctype html><h1>Not found</h1>", false), None);
        assert_eq!(picture_mime(b"", false), None);
        assert_eq!(picture_mime(b"<html><svg></svg></html>", true), None);
        assert_eq!(picture_mime(b"<svgx>", true), None);
        assert_eq!(picture_mime(png, true), None, "an SVG's name, a PNG's bytes");
    }

    /// A path naming another machine is never read, however it is
    /// escaped or its slashes mixed (as the app's `elsewhere`).
    #[test]
    fn reply_media_never_reads_another_machines_path() {
        for dest in ["%5C%5Chost%5Ca.png", "%2F%2Fhost/a.png", "/%5Chost/a.png", "%5C/host/a.png", "\\\\host\\a.png", "/\\host/a.png", "file:///%2Fhost/a.png"] {
            assert_eq!(local_path(dest), None, "{dest:?}");
        }
        assert_eq!(local_path("/abs/a.png").as_deref(), Some("/abs/a.png"));
        assert_eq!(local_path("a%5Cb.png").as_deref(), Some("a\\b.png"), "a backslash inside a path is no host");
    }

    /// A reply shaped to be slow to read (pictures never closed, runs of
    /// backticks never closed, titles never closed) is read in time
    /// bounded by its length, and the pictures in it still found.
    #[test]
    fn reply_media_reads_hostile_text_in_bounded_time() {
        let started = std::time::Instant::now();
        let brackets = "![".repeat(200_000) + "![a](a.png)";
        assert_eq!(paths(&brackets), ["a.png"]);
        let mut ticks = String::new();
        for n in 1..2_000 {
            ticks.push_str(&"`".repeat(n % 97 + 1));
            ticks.push(' ');
        }
        ticks.push_str("![t](t.png)");
        let _ = local_images(&ticks);
        let titles = "![a](a.png \"".repeat(50_000);
        assert!(local_images(&titles).is_empty());
        let parens = "![a](".repeat(100_000);
        assert!(local_images(&parens).is_empty());
        let nested = "[".repeat(100_000) + "![x](x.png)" + &"]".repeat(100_000);
        assert_eq!(paths(&nested), ["x.png"]);
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
    }

    /// Code spans as Markdown reads them: a run closed by the next run of
    /// its length, never across a fenced block, an escaped backtick no
    /// opener.
    #[test]
    fn reply_media_tells_code_spans_as_markdown_does() {
        assert_eq!(paths("``a`![x](x.png)`` ![y](y.png)"), ["y.png"]);
        assert_eq!(paths("`a\n```\n![x](x.png)\n```\n` ![y](y.png)"), ["y.png"], "a span never crosses a block");
        assert_eq!(paths("\\`![x](x.png)`"), ["x.png"], "an escaped backtick opens nothing");
        assert_eq!(paths("`` ![x](x.png) ` ![y](y.png) ``"), Vec::<String>::new());
    }

    /// Only pieces a whole destination lies in are said again, each in
    /// place; one cut across two keeps its path; the joined text of any
    /// mix of old and new pieces names every picture once.
    #[test]
    fn reply_media_says_pieces_again_in_place() {
        use crate::transcripts::{TextPiece, TurnTextBlock};
        let said = ["![a](a.png) ![b](b.", "png) ![c](c.png)", " and ![d](d.svg)"];
        let run = TurnTextBlock { block: 4, pieces: said.iter().enumerate().map(|(n, text)| TextPiece { seq: 10 + n as u64, text: (*text).to_owned() }).collect() };
        let images = local_images(&run.text());
        let to = |path: &str| (!path.ends_with(".svg")).then(|| format!("pill-att://{}", path.replace('.', "_")));
        let changes = piece_rewrites(&run, &images, to);
        assert_eq!(
            changes,
            [(10, said[0].to_owned(), "![a](pill-att://a_png) ![b](b.".to_owned()), (11, said[1].to_owned(), "png) ![c](pill-att://c_png)".to_owned())]
        );
        assert!(piece_rewrites(&run, &images, |_| None).is_empty(), "nothing named otherwise: nothing said again");
    }

    #[test]
    fn reply_media_looks_a_read_up_as_it_was_kept() {
        let folders = vec!["/work/brand".to_owned()];
        assert_eq!(lookup_keys("./shots/a.png", &folders), ["shots/a.png", "/work/brand/shots/a.png"]);
        assert_eq!(lookup_keys("/work/brand/shots/a.png", &folders), ["/work/brand/shots/a.png", "shots/a.png"]);
        assert_eq!(lookup_keys("file:///tmp/a.png", &folders), ["/tmp/a.png"]);
        assert!(lookup_keys("notes.txt", &folders).is_empty());
        assert!(lookup_keys("../a.png", &folders).is_empty());
    }
}
