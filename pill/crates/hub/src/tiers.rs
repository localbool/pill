//! Memory's assembly (Wave M4): how the evidence `recall.ask` hands a model
//! uses its budget, in pure functions the registry calls.
//!
//! - A wiki page is given whole where it is small ([`WIKI_WHOLE_MOST`]);
//!   else the sections that bear on the question, each whole with its
//!   heading, beside the page's whole outline ([`wiki_text`]), so a model
//!   knows what else the page holds and never reads a sibling section's
//!   absence as an answer.
//! - A past session's hit is a passage, not a snippet: up to three windows
//!   of whole lines ([`passage`]), each kept to the turn, Markdown table or
//!   fenced code block it is in, about 600 to 1,000 tokens in all
//!   ([`PASSAGE_MOST`]); the caller puts its date and title before it.
//! - A page's words are cut at its headings into chunks ([`page_chunks`]),
//!   each secret-redacted, kept per blob (a blob never changes) in a
//!   bounded cache ([`PageCache`]).
//! - Near-identical archive hits are told apart from different ones
//!   ([`near_same`]): the registry keeps one, and says how often and over
//!   what time it was said.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

/// A wiki page this long or shorter is given whole.
pub const WIKI_WHOLE_MOST: usize = 6 * 1024;
/// The most of a page's outline given beside its sections.
const OUTLINE_MOST: usize = 1536;
/// The most a past session's passage holds, all its windows together
/// (about 1,000 tokens).
pub const PASSAGE_MOST: usize = 4 * 1024;
/// The most windows one passage is cut from.
pub const PASSAGE_WINDOWS: usize = 3;
/// The fewest blocks between a window found for words already covered and
/// any other window ([`passage`]): a later mention of the same thing (a
/// reversal, a final state) is its own place, never the first one's
/// neighbour.
const MIN_WINDOW_GAP: usize = 4;
/// The least room left in a long page's answer for a section that bears on
/// the question to be given cut ([`cut_block`]) rather than left out.
const SECTION_SLICE_LEAST: usize = 600;
/// The most of a page's words one chunk holds.
const CHUNK_MOST: usize = 2 * 1024;
/// The most chunks of one page given for one hit.
pub const PAGE_CHUNKS_GIVEN: usize = 2;
/// The most bytes of pages' chunks the page cache holds: past it, the
/// blobs read longest ago go first.
const PAGE_CACHE_BYTES: usize = 32 << 20;
/// The most bytes of one page the cache reads (a page holds at most 2 MiB).
const PAGE_READ_MOST: usize = 512 * 1024;

/// Which of a question's words a text holds, as Memory matches them
/// (`registry::matched_each`).
pub type Matcher<'a> = &'a dyn Fn(&str) -> Vec<bool>;

/// `text` cut to at most `most` bytes, on a character's edge.
pub fn head(text: &str, most: usize) -> &str {
    if text.len() <= most {
        return text;
    }
    let mut cut = most;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    &text[..cut]
}

/// Whether a line opens or closes a fenced code block.
fn fence(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("```") || t.starts_with("~~~")
}

/// Whether a line is a Markdown table's row.
fn table_row(line: &str) -> bool {
    line.trim_start().starts_with('|')
}

/// A text's lines with where each starts and ends (its `\n` left out).
fn lines_of(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = 0usize;
    for (at, c) in text.char_indices() {
        if c == '\n' {
            out.push((start, at));
            start = at + 1;
        }
    }
    if start < text.len() {
        out.push((start, text.len()));
    }
    out
}

/// A text cut into blocks that are never split: a fenced code block from
/// its opening to its closing fence, a Markdown table's rows together, and
/// any other line (a turn, in a session) on its own. Blank lines are no
/// block. Each `(start, end)` in bytes.
pub fn blocks(text: &str) -> Vec<(usize, usize)> {
    let lines = lines_of(text);
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < lines.len() {
        let (start, end) = lines[i];
        let line = &text[start..end];
        if line.trim().is_empty() {
            i += 1;
            continue;
        }
        if fence(line) {
            let mut j = i + 1;
            while j < lines.len() && !fence(&text[lines[j].0..lines[j].1]) {
                j += 1;
            }
            // A fence never closed is a line like any other: it never
            // takes the rest of the text with it.
            if j < lines.len() {
                out.push((start, lines[j].1));
                i = j + 1;
                continue;
            }
        }
        if table_row(line) {
            let mut j = i;
            while j + 1 < lines.len() && table_row(&text[lines[j + 1].0..lines[j + 1].1]) {
                j += 1;
            }
            out.push((start, lines[j].1));
            i = j + 1;
            continue;
        }
        out.push((start, end));
        i += 1;
    }
    out
}

/// A block too long for a window, cut to `most` bytes at whole lines: a
/// table or a code block keeps its first two lines (a table's header and
/// rule, a fence and its first line) and the lines around the first that
/// holds a word; a long line (a turn) is cut around the first word it
/// holds, on spaces.
fn cut_block(block: &str, matcher: Matcher<'_>, most: usize) -> String {
    held_to(cut_block_lines(block, matcher, most).0, most)
}

/// [`cut_block`], only where what it gives says a word: none where the
/// block's lines that say them are each too long to be given (its heading
/// and first lines alone say nothing of the question).
fn cut_block_saying(block: &str, matcher: Matcher<'_>, most: usize) -> Option<String> {
    let (out, says) = cut_block_lines(block, matcher, most);
    says.then(|| held_to(out, most))
}

/// `out` held to `most` bytes: a first line longer than `most` alone is
/// never given past it.
fn held_to(out: String, most: usize) -> String {
    if out.len() <= most {
        return out;
    }
    format!("{}…", head(&out, most.saturating_sub('…'.len_utf8())))
}

/// [`cut_block`] before it is held to `most`, and whether it says any of
/// the words: a line that holds one is in it (or, none holding any, its
/// head does).
fn cut_block_lines(block: &str, matcher: Matcher<'_>, most: usize) -> (String, bool) {
    let lines: Vec<&str> = block.lines().collect();
    if lines.len() <= 1 {
        let words: Vec<&str> = block.split(' ').collect();
        let hit = words.iter().position(|w| matcher(w).contains(&true)).unwrap_or(0);
        let (mut from, mut to) = (hit, hit + 1);
        let mut size = words[hit].len();
        while size < most && (from > 0 || to < words.len()) {
            if to < words.len() && size + words[to].len() < most {
                size += words[to].len() + 1;
                to += 1;
            }
            if from > 0 && size + words[from - 1].len() < most {
                from -= 1;
                size += words[from].len() + 1;
            } else if to >= words.len() || size + words[to].len() >= most {
                break;
            }
        }
        let lead = if from > 0 { "…" } else { "" };
        let tail = if to < words.len() { "…" } else { "" };
        let says = words[from..to].iter().any(|w| matcher(w).contains(&true));
        return (format!("{lead}{}{tail}", words[from..to].join(" ")), says);
    }
    // Its head kept whole: a section's heading (and a table's header and
    // rule right under it), a table's header and rule, a fence and its
    // first line.
    let mut keep_head = head_lines(&lines);
    let head_size = |n: usize| lines[..n].iter().map(|l| l.len() + 1).sum::<usize>();
    while keep_head > 1 && head_size(keep_head) >= most {
        keep_head -= 1;
    }
    let mut size = head_size(keep_head);
    // Every line that holds a word, whole, while they fit (a table's row
    // with its table's header and rule); then the lines around them,
    // nearest first, for context. A line is never split.
    let hits: Vec<usize> = (keep_head..lines.len()).filter(|&n| matcher(lines[n]).contains(&true)).collect();
    let mut picked: Vec<usize> = Vec::new();
    let mut taken = vec![false; lines.len()];
    for &n in &hits {
        if taken[n] {
            continue;
        }
        let with: Vec<usize> = table_head_of(&lines, n).into_iter().flatten().filter(|&h| h >= keep_head && !taken[h]).chain([n]).collect();
        let need: usize = with.iter().map(|&h| lines[h].len() + 1).sum();
        // Its table's head and the row; the row alone where both do not fit.
        let with = if size + need <= most { with } else { vec![n] };
        if size + lines[n].len() < most || with.len() > 1 {
            for h in with {
                if !taken[h] {
                    size += lines[h].len() + 1;
                    picked.push(h);
                    taken[h] = true;
                }
            }
        }
    }
    let said_lines = picked.len();
    let anchors: Vec<usize> = if picked.is_empty() { (keep_head < lines.len()).then_some(keep_head).into_iter().collect() } else { picked.clone() };
    if picked.is_empty() {
        if let Some(&first) = anchors.first() {
            if size + lines[first].len() < most {
                size += lines[first].len() + 1;
                picked.push(first);
                taken[first] = true;
            }
        }
    }
    // Done as soon as no line not yet taken could fit.
    let fits = |size: usize, taken: &[bool]| (keep_head..lines.len()).any(|n| !taken[n] && size + lines[n].len() < most);
    let mut reach = 1usize;
    while fits(size, &taken) {
        let mut any = false;
        for &anchor in &anchors {
            for n in [anchor.checked_add(reach), anchor.checked_sub(reach)].into_iter().flatten() {
                if n < keep_head || n >= lines.len() {
                    continue;
                }
                any = true;
                if !taken[n] && size + lines[n].len() < most {
                    size += lines[n].len() + 1;
                    picked.push(n);
                    taken[n] = true;
                }
            }
        }
        if !any {
            break;
        }
        reach += 1;
    }
    // What it gives, the gaps between said by `…`: where those marks take
    // it past `most`, the lines added last (context before words) go first,
    // so no line is ever cut in two.
    let build = |added: &[usize]| -> String {
        let mut picked = added.to_vec();
        picked.sort_unstable();
        let mut out: Vec<&str> = lines[..keep_head].to_vec();
        let mut next = keep_head;
        for &n in &picked {
            if n > next {
                out.push("…");
            }
            out.push(lines[n]);
            next = n + 1;
        }
        if next < lines.len() {
            out.push("…");
        }
        out.join("\n")
    };
    let mut built = build(&picked);
    while built.len() > most && picked.pop().is_some() {
        built = build(&picked);
    }
    let says = if hits.is_empty() { lines[..keep_head].iter().any(|l| matcher(l).contains(&true)) } else { picked.iter().take(said_lines).any(|n| hits.contains(n)) };
    (built, says)
}

/// Whether a line is a Markdown table's rule (`|---|:--:|`).
fn table_rule(line: &str) -> bool {
    table_row(line) && line.contains('-') && line.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
}

/// The header and rule of the Markdown table the row at `at` is in, where
/// it has them and the row is neither: `[header, rule]`.
fn table_head_of(lines: &[&str], at: usize) -> Option<[usize; 2]> {
    if !table_row(lines[at]) {
        return None;
    }
    let mut first = at;
    while first > 0 && table_row(lines[first - 1]) {
        first -= 1;
    }
    (first + 1 < at && table_rule(lines[first + 1])).then_some([first, first + 1])
}

/// How many of a block's first lines are its head, kept whole by
/// [`cut_block`]: a Markdown heading, with a table's header and rule right
/// under it (blank lines between or not); a table's header and rule; else
/// the first two lines (a fence and its first line).
fn head_lines(lines: &[&str]) -> usize {
    let heading = |l: &str| {
        let t = l.trim_start();
        let hashes = t.bytes().take_while(|b| *b == b'#').count();
        (1..=6).contains(&hashes) && t[hashes..].starts_with(' ')
    };
    let table_head = |at: usize| lines.get(at).is_some_and(|l| table_row(l)) && lines.get(at + 1).is_some_and(|l| table_rule(l));
    if lines.first().is_some_and(|l| heading(l)) {
        // A table right under it, a blank line between or not.
        let body = (1..lines.len()).find(|&n| !lines[n].trim().is_empty()).unwrap_or(lines.len());
        return if table_head(body) { body + 2 } else { 1 };
    }
    if table_head(0) {
        return 2;
    }
    2.min(lines.len())
}

/// Where a text says a question's words, as a passage of at most `most`
/// bytes: up to `windows` windows of whole blocks ([`blocks`]), the first
/// around the block that holds the most of the words, each next around the
/// block that holds the most of those the windows before it do not; each
/// grown block by block around its centre (the side that holds words
/// first) within its share of `most`, never into another; in the text's
/// order, `…` between them and where the text goes on. None where no block
/// holds any of the words.
pub fn passage(text: &str, matcher: Matcher<'_>, most: usize, windows: usize) -> Option<String> {
    let found = blocks(text);
    if found.is_empty() || windows == 0 {
        return None;
    }
    let held: Vec<Vec<bool>> = found.iter().map(|&(s, e)| matcher(&text[s..e])).collect();
    let terms = held.first().map_or(0, Vec::len);
    let count = |b: usize, wanted: &[bool]| held[b].iter().zip(wanted).filter(|(h, w)| **h && **w).count();
    let every = vec![true; terms];
    let mut covered = vec![false; terms];
    let mut seeds: Vec<usize> = Vec::new();
    while seeds.len() < windows {
        let wanted: Vec<bool> = covered.iter().map(|c| !c).collect();
        let best = (0..found.len())
            .filter(|b| !seeds.iter().any(|s| s.abs_diff(*b) <= 1))
            .map(|b| (count(b, &wanted[..]), count(b, &every[..]), b))
            .filter(|(new, _, _)| *new > 0)
            .max_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(b.2.cmp(&a.2)));
        let Some((_, _, b)) = best else { break };
        for (t, h) in held[b].iter().enumerate() {
            covered[t] |= *h;
        }
        seeds.push(b);
    }
    // Every word covered and windows left: the blocks that say the words
    // again, far from every window so far (a later update, a reversal, the
    // final state), those that say the most and lie farthest first.
    while !seeds.is_empty() && seeds.len() < windows {
        let gap = |b: usize| seeds.iter().map(|s| s.abs_diff(b)).min().unwrap_or(usize::MAX);
        let best = (0..found.len())
            .filter(|&b| gap(b) >= MIN_WINDOW_GAP)
            .map(|b| (count(b, &every[..]), gap(b), b))
            .filter(|(held, _, _)| *held > 0)
            .max_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(b.2.cmp(&a.2)));
        let Some((_, _, b)) = best else { break };
        seeds.push(b);
    }
    if seeds.is_empty() {
        return None;
    }
    seeds.sort_unstable();
    let share = most / seeds.len();
    let size = |b: usize| found[b].1 - found[b].0 + 1;
    // Each window's blocks, from `lo` to `hi`, grown within `share` and
    // never into the next window's seed or the one before's last block.
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for (n, &seed) in seeds.iter().enumerate() {
        let floor = ranges.last().map_or(0, |&(_, hi)| hi + 1);
        let ceil = seeds.get(n + 1).map_or(found.len() - 1, |next| next - 1);
        let (mut lo, mut hi) = (seed, seed);
        let mut used = size(seed);
        loop {
            let can_down = lo > floor && used + size(lo - 1) <= share;
            let can_up = hi < ceil && used + size(hi + 1) <= share;
            if !can_down && !can_up {
                break;
            }
            // The side whose next block says a word first; else the
            // earlier context (a date or a table's head comes before).
            let down_says = can_down && held[lo - 1].contains(&true);
            let up_says = can_up && held[hi + 1].contains(&true);
            if can_down && (down_says || !up_says) {
                lo -= 1;
                used += size(lo);
            }
            if can_up && (up_says || !down_says || !can_down) && used + size(hi + 1) <= share {
                hi += 1;
                used += size(hi);
            }
        }
        ranges.push((lo, hi));
    }
    let mut out = String::new();
    for (n, &(lo, hi)) in ranges.iter().enumerate() {
        let (start, end) = (found[lo].0, found[hi].1);
        if n == 0 && start > 0 {
            out.push_str("…\n");
        }
        if n > 0 {
            out.push_str("\n…\n");
        }
        let window = &text[start..end];
        if window.len() > share {
            out.push_str(&cut_block(window, matcher, share));
        } else {
            out.push_str(window);
        }
    }
    if ranges.last().is_some_and(|&(_, hi)| found[hi].1 < text.trim_end().len()) {
        out.push_str("\n…");
    }
    Some(out)
}

/// One section of a Markdown page: its heading (empty before the first),
/// its level, and where it runs in the page, heading included.
#[derive(Clone, Debug, PartialEq)]
pub struct Section {
    pub heading: String,
    pub level: usize,
    pub start: usize,
    pub end: usize,
}

/// A Markdown page cut at its headings (outside fenced code).
pub fn sections(body: &str) -> Vec<Section> {
    let mut out: Vec<Section> = Vec::new();
    let mut fenced = false;
    let mut current = Section { heading: String::new(), level: 0, start: 0, end: 0 };
    for (start, end) in lines_of(body) {
        let line = &body[start..end];
        if fence(line) {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let t = line.trim_start();
        let hashes = t.bytes().take_while(|b| *b == b'#').count();
        if (1..=6).contains(&hashes) && t[hashes..].starts_with(' ') {
            current.end = start;
            if current.end > current.start || !current.heading.is_empty() {
                out.push(current);
            }
            current = Section { heading: t[hashes..].trim().trim_end_matches('#').trim().to_owned(), level: hashes, start, end: 0 };
        }
    }
    current.end = body.len();
    if current.end > current.start {
        out.push(current);
    }
    out
}

/// A page's headings as an indented outline, at most [`OUTLINE_MOST`].
pub fn outline(body: &str) -> String {
    let mut out = String::new();
    for section in sections(body).iter().filter(|s| !s.heading.is_empty()) {
        let line = format!("{}- {}\n", "  ".repeat(section.level.saturating_sub(1)), section.heading);
        if out.len() + line.len() > OUTLINE_MOST {
            out.push_str("- …\n");
            break;
        }
        out.push_str(&line);
    }
    out.trim_end().to_owned()
}

/// A wiki page as Memory gives it: whole where it is at most `most`
/// bytes; else its outline, then the sections that bear on the question
/// (the most of its words first, a heading's words counted twice), each
/// whole with its heading while they fit in `most`, in the page's order. A
/// section that bears on it but is too long alone is cut at whole lines;
/// one too long for the room left, once those that fit whole are in and
/// [`SECTION_SLICE_LEAST`] or more is left, is cut so too (its heading and
/// the lines that say the words), never where no such line fits.
pub fn wiki_text(body: &str, matcher: Matcher<'_>, most: usize) -> String {
    let body = body.trim();
    if body.len() <= most {
        return body.to_owned();
    }
    let outline = outline(body);
    let found = sections(body);
    let mut scored: Vec<(usize, usize, usize)> = found
        .iter()
        .enumerate()
        .map(|(n, s)| {
            let words = matcher(&body[s.start..s.end]);
            let heading = matcher(&s.heading);
            let distinct = words.iter().filter(|w| **w).count();
            let named = heading.iter().filter(|w| **w).count();
            (distinct + named, distinct, n)
        })
        .filter(|(score, _, _)| *score > 0)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
    let lead = format!("Outline of the page:\n{outline}\n\nThe sections that bear on the question:\n");
    let room = most.saturating_sub(lead.len());
    let mut chosen: Vec<(usize, String)> = Vec::new();
    let mut used = 0usize;
    // Those that fit whole first (the best cut where even it does not);
    // then, in the room left, the others cut to their heading and the
    // lines that say the words, never one that would say none of them.
    let mut later: Vec<usize> = Vec::new();
    for (_, _, n) in scored {
        let s = &found[n];
        let text = body[s.start..s.end].trim();
        if used + text.len() + 2 <= room {
            used += text.len() + 2;
            chosen.push((n, text.to_owned()));
        } else if chosen.is_empty() {
            let cut = cut_block(text, matcher, room);
            used += cut.len() + 2;
            chosen.push((n, cut));
        } else {
            later.push(n);
        }
    }
    for n in later {
        if room.saturating_sub(used + 2) < SECTION_SLICE_LEAST {
            break;
        }
        let s = &found[n];
        let left = room - used - 2;
        if let Some(cut) = cut_block_saying(body[s.start..s.end].trim(), matcher, left) {
            used += cut.len() + 2;
            chosen.push((n, cut));
        }
    }
    if chosen.is_empty() {
        // None says a word: the page's start, with its outline.
        let start = head(body, room).to_owned();
        return format!("{lead}{start}…");
    }
    chosen.sort_by_key(|(n, _)| *n);
    let parts: Vec<String> = chosen.into_iter().map(|(_, text)| text).collect();
    format!("{lead}{}", parts.join("\n\n"))
}

/// One chunk of a page's words: the heading it is under, and its words,
/// secret-redacted.
#[derive(Clone, Debug, PartialEq)]
pub struct Chunk {
    pub heading: String,
    pub text: String,
}

/// A page's content as words: an HTML page without its tags, scripts and
/// styles (a few entities read), anything else as it is.
fn page_words(content: &str) -> String {
    let content = head(content, PAGE_READ_MOST);
    let html = content.trim_start().starts_with('<') && (content.contains("</") || content.contains("/>"));
    if !html {
        return content.to_owned();
    }
    let lower = content.to_ascii_lowercase();
    let mut out = String::with_capacity(content.len() / 2);
    let mut at = 0usize;
    while at < content.len() {
        let rest = &lower[at..];
        if rest.starts_with("<script") || rest.starts_with("<style") {
            let close = if rest.starts_with("<script") { "</script>" } else { "</style>" };
            at = rest.find(close).map_or(content.len(), |n| at + n + close.len());
            continue;
        }
        if rest.starts_with('<') {
            let end = rest.find('>').map_or(content.len(), |n| at + n + 1);
            let tag = &lower[at..end];
            // A block's end breaks the line; a heading keeps its mark.
            if ["<h1", "<h2", "<h3", "<h4"].iter().any(|h| tag.starts_with(*h)) {
                out.push_str("\n## ");
            } else if ["</p", "<br", "</li", "</h", "</tr", "</div", "<li"].iter().any(|b| tag.starts_with(*b)) {
                out.push('\n');
            } else if tag.starts_with("</td") || tag.starts_with("</th") {
                out.push_str(" | ");
            }
            at = end;
            continue;
        }
        let next = rest.find('<').map_or(content.len(), |n| at + n);
        out.push_str(&content[at..next]);
        at = next;
    }
    out.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'")
}

/// A page's words cut into chunks at its headings, each at most
/// [`CHUNK_MOST`] (a longer section cut again at whole blocks). Its secrets
/// are redacted from the whole text first, so a key split across two
/// chunks never keeps its tail.
pub fn page_chunks(content: &str) -> Vec<Chunk> {
    let words = page_words(content);
    let words = pill_record::redact::secrets(&words);
    let mut out = Vec::new();
    for section in sections(&words) {
        let text = words[section.start..section.end].trim();
        if text.is_empty() {
            continue;
        }
        let mut piece = String::new();
        for (s, e) in blocks(text) {
            let block = head(&text[s..e], CHUNK_MOST);
            if !piece.is_empty() && piece.len() + block.len() + 1 > CHUNK_MOST {
                out.push(Chunk { heading: section.heading.clone(), text: std::mem::take(&mut piece) });
            }
            if !piece.is_empty() {
                piece.push('\n');
            }
            piece.push_str(block);
        }
        if !piece.trim().is_empty() {
            out.push(Chunk { heading: section.heading.clone(), text: piece });
        }
    }
    out
}

/// Pages' chunks by blob: a blob is named by its content, so what is read
/// once is good for good. A blob that could not be read (gone, cut short,
/// or not text) is not read again on every search either, but only for
/// [`PAGE_UNREAD_FOR`]: a read that failed once (a file not there yet, a
/// disk busy) is tried again after. Bounded by bytes
/// ([`PAGE_CACHE_BYTES`]): the blobs read longest ago go first.
#[derive(Default)]
pub struct PageCache {
    held: Mutex<Held>,
}

/// How long a blob that could not be read is left unread before it is
/// tried again.
const PAGE_UNREAD_FOR: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// One blob as the cache holds it: its chunks, or when it could not be
/// read.
#[derive(Clone)]
enum Cached {
    Read(Arc<Vec<Chunk>>),
    Unread(std::time::Instant),
}

#[derive(Default)]
struct Held {
    chunks: HashMap<String, Cached>,
    order: std::collections::VecDeque<(String, usize)>,
    bytes: usize,
}

impl PageCache {
    /// A blob no longer held (a retention purge took its content): read
    /// again only if something names it again.
    pub fn forget(&self, blob: &str) {
        let mut held = self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if held.chunks.remove(blob).is_none() {
            return;
        }
        if let Some((_, size)) = held.order.iter().position(|(b, _)| b == blob).and_then(|at| held.order.remove(at)) {
            held.bytes -= size;
        }
    }

    /// One blob's chunks, read with `read` where they are not held yet.
    pub fn chunks(&self, blob: &str, read: impl FnOnce() -> Option<String>) -> Option<Arc<Vec<Chunk>>> {
        self.chunks_at(blob, std::time::Instant::now(), read)
    }

    /// [`Self::chunks`] as of `now`.
    fn chunks_at(&self, blob: &str, now: std::time::Instant, read: impl FnOnce() -> Option<String>) -> Option<Arc<Vec<Chunk>>> {
        match self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner).chunks.get(blob) {
            Some(Cached::Read(chunks)) => return Some(chunks.clone()),
            Some(Cached::Unread(since)) if now.saturating_duration_since(*since) < PAGE_UNREAD_FOR => return None,
            _ => {}
        }
        let made = read().map(|content| Arc::new(page_chunks(&content)));
        let size = blob.len() + made.as_ref().map_or(0, |chunks| chunks.iter().map(|c| c.text.len() + c.heading.len()).sum());
        let mut held = self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = made.clone().map_or(Cached::Unread(now), Cached::Read);
        let tried_before = match held.chunks.get(blob) {
            // Read by another search meanwhile.
            Some(Cached::Read(chunks)) => return Some(chunks.clone()),
            Some(Cached::Unread(_)) => true,
            None => false,
        };
        held.chunks.insert(blob.to_owned(), entry);
        if tried_before {
            // Tried again: read just now, so the last to go, at its size
            // now. Its old place goes, so it has one place in the order.
            if let Some((_, was)) = held.order.iter().position(|(b, _)| b == blob).and_then(|at| held.order.remove(at)) {
                held.bytes -= was;
            }
        }
        held.order.push_back((blob.to_owned(), size));
        held.bytes += size;
        while held.bytes > PAGE_CACHE_BYTES && held.order.len() > 1 {
            let Some((gone, freed)) = held.order.pop_front() else { break };
            held.chunks.remove(&gone);
            held.bytes -= freed;
        }
        made
    }
}

/// The hub's one page cache.
pub fn page_cache() -> &'static PageCache {
    static CACHE: std::sync::OnceLock<PageCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(PageCache::default)
}

/// A page's best chunks for a question: those that hold the most of its
/// words (then the most often), at most `most`, in the page's order, with
/// how many of the words the page holds in all (title included).
pub fn page_hit(title: &str, chunks: &[Chunk], matcher: Matcher<'_>, most: usize) -> Option<(usize, String)> {
    let title_held = matcher(title);
    let mut held = title_held.clone();
    let mut scored: Vec<(usize, usize)> = Vec::new();
    for (n, chunk) in chunks.iter().enumerate() {
        let words = matcher(&format!("{} {}", chunk.heading, chunk.text));
        let distinct = words.iter().filter(|w| **w).count();
        for (t, w) in words.iter().enumerate() {
            if *w && t < held.len() {
                held[t] = true;
            }
        }
        if distinct > 0 {
            scored.push((distinct, n));
        }
    }
    let total = held.iter().filter(|w| **w).count();
    if total == 0 {
        return None;
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    let mut picked: Vec<usize> = Vec::new();
    let mut used = 0usize;
    for (_, n) in scored.into_iter().take(PAGE_CHUNKS_GIVEN) {
        let size = chunks[n].text.len() + chunks[n].heading.len() + 4;
        if used + size > most && !picked.is_empty() {
            break;
        }
        used += size;
        picked.push(n);
    }
    picked.sort_unstable();
    let text = picked
        .iter()
        .map(|&n| {
            let chunk = &chunks[n];
            let body = head(&chunk.text, most);
            // A section's first chunk starts with its heading already.
            if chunk.heading.is_empty() || body.trim_start().starts_with('#') { body.to_owned() } else { format!("## {}\n{body}", chunk.heading) }
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    Some((total, text))
}

/// A text's words, lower case, in threes, for telling near-identical
/// texts apart. Numbers are words: a price, a port or a version that
/// differs makes two notes different.
pub fn shingles(text: &str) -> HashSet<String> {
    let words: Vec<String> = text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
    if words.len() < 3 {
        return words.into_iter().collect();
    }
    words.windows(3).map(|w| w.join(" ")).collect()
}

/// Whether two texts' [`shingles`] say nearly the same: the triples they
/// share, over all they hold, at least 0.8.
pub fn near_same_sets(x: &HashSet<String>, y: &HashSet<String>) -> bool {
    if x.is_empty() || y.is_empty() {
        return false;
    }
    let shared = x.intersection(y).count();
    shared * 10 >= x.union(y).count() * 8
}

/// Whether two archive texts say nearly the same ([`near_same_sets`]).
pub fn near_same(a: &str, b: &str) -> bool {
    near_same_sets(&shingles(a), &shingles(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blob_that_could_not_be_read_is_tried_again_once_its_time_is_up() {
        let cache = PageCache::default();
        let start = std::time::Instant::now();
        let reads = std::cell::Cell::new(0);
        let fail = || {
            reads.set(reads.get() + 1);
            None
        };
        assert!(cache.chunks_at("blob-a", start, fail).is_none());
        // Within its time: not read again.
        assert!(cache.chunks_at("blob-a", start + PAGE_UNREAD_FOR / 2, fail).is_none());
        assert_eq!(reads.get(), 1);
        // Past it: read again, and once read, held for good.
        let later = start + PAGE_UNREAD_FOR + std::time::Duration::from_secs(1);
        let read = cache.chunks_at("blob-a", later, || Some("# Heron\nThe heron gate opens at nine.".to_owned())).expect("read the second time");
        assert!(read.iter().any(|c| c.text.contains("heron gate")));
        let held = cache.chunks_at("blob-a", later + PAGE_UNREAD_FOR * 4, || panic!("never read again")).expect("held");
        assert!(Arc::ptr_eq(&read, &held));
        let state = cache.held.lock().unwrap();
        assert_eq!(state.order.len(), 1, "one place in the order, however often it was tried");
        assert_eq!(state.bytes, state.order[0].1);
    }

    #[test]
    fn a_blob_read_on_its_retry_is_the_last_to_go() {
        let cache = PageCache::default();
        let start = std::time::Instant::now();
        assert!(cache.chunks_at("blob-a", start, || None).is_none());
        {
            // Another blob read since, holding all but a little of the room.
            let mut held = cache.held.lock().unwrap();
            let size = PAGE_CACHE_BYTES - 64;
            held.chunks.insert("blob-b".to_owned(), Cached::Read(Arc::new(Vec::new())));
            held.order.push_back(("blob-b".to_owned(), size));
            held.bytes += size;
        }
        let later = start + PAGE_UNREAD_FOR + std::time::Duration::from_secs(1);
        let read = cache.chunks_at("blob-a", later, || Some(format!("# Heron\n{}", "The heron gate opens at nine. ".repeat(8)))).expect("read on its retry");
        let held = cache.held.lock().unwrap();
        assert!(matches!(held.chunks.get("blob-a"), Some(Cached::Read(chunks)) if Arc::ptr_eq(chunks, &read)), "the blob just read is kept");
        assert!(!held.chunks.contains_key("blob-b"), "the blob read longest ago goes");
        assert_eq!(held.order.iter().map(|(b, _)| b.as_str()).collect::<Vec<_>>(), ["blob-a"]);
        assert_eq!(held.bytes, held.order[0].1);
    }

    fn words(list: &'static [&'static str]) -> impl Fn(&str) -> Vec<bool> {
        move |text: &str| {
            let lower = text.to_lowercase();
            list.iter().map(|w| lower.contains(w)).collect()
        }
    }

    #[test]
    fn a_table_and_a_code_block_are_one_block_each_and_other_lines_one_a_turn() {
        let text = "turn one\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nfn x() {}\n\n```\nturn two";
        let found: Vec<&str> = blocks(text).into_iter().map(|(s, e)| &text[s..e]).collect();
        assert_eq!(found, ["turn one", "| a | b |\n|---|---|\n| 1 | 2 |", "```\nfn x() {}\n\n```", "turn two"]);
    }

    #[test]
    fn a_passage_keeps_a_table_whole_with_its_date_and_finds_a_second_place() {
        let mut text = String::from("2026-02-03 we met about the heron gate.\n| gate | code |\n|---|---|\n| heron | 4417 |\n| egret | 5521 |\n");
        for n in 0..200 {
            text.push_str(&format!("filler line {n} about nothing much at all\n"));
        }
        text.push_str("later: the kestrel feeder moved to the barn\n");
        let matcher = words(&["heron", "kestrel"]);
        let out = passage(&text, &matcher, 1200, 3).unwrap();
        assert!(out.contains("| heron | 4417 |\n| egret | 5521 |"), "the table whole: {out}");
        assert!(out.contains("2026-02-03"), "the date before it: {out}");
        assert!(out.contains("kestrel feeder"), "a second window for the word the first lacks: {out}");
        assert!(out.contains("\n…\n"), "{out}");
        assert!(out.len() <= 1200 + 16, "{}", out.len());
        assert!(passage("nothing here", &words(&["heron"]), 1200, 3).is_none());
    }

    #[test]
    fn a_passage_keeps_the_first_mention_and_a_later_change_of_the_same_words() {
        let mut text = String::from("2026-01-05 we chose the heron runner for deploys.\n");
        for n in 0..30 {
            text.push_str(&format!("filler line {n} about lunch and the weather today\n"));
        }
        text.push_str("2026-03-02 the heron runner was replaced by the egret runner.\n");
        for n in 30..40 {
            text.push_str(&format!("filler line {n} about lunch and the weather today\n"));
        }
        let matcher = words(&["heron", "runner"]);
        let out = passage(&text, &matcher, 600, 3).unwrap();
        assert!(out.contains("we chose the heron runner"), "the first mention: {out}");
        assert!(out.contains("replaced by the egret runner"), "the later change, though it says no word the first lacks: {out}");
        assert!(out.find("we chose").unwrap() < out.find("replaced by").unwrap(), "in the text's order: {out}");
        assert!(out.len() <= 600 + 16, "{}", out.len());
        // Two mentions side by side are one window, never two.
        let near = "the heron runner is fast\nthe heron runner is cheap\nnothing else";
        let out = passage(near, &matcher, 600, 3).unwrap();
        assert!(!out.contains("\n…\n"), "{out}");
    }

    #[test]
    fn a_second_section_that_says_the_words_is_cut_into_the_room_left_never_dropped() {
        let mut body = String::from("# Heron\nIntro.\n## Heron alpha\nThe heron gate opens at nine.\n## Beta\n");
        for n in 0..60 {
            body.push_str(&format!("- filler bullet {n} about nothing much at all\n"));
        }
        body.push_str("- the heron gate moved to the barn in March\n");
        for n in 60..120 {
            body.push_str(&format!("- filler bullet {n} about nothing much at all\n"));
        }
        body.push_str("## Gamma\nNothing here.\n");
        let out = wiki_text(&body, &words(&["heron"]), 2048);
        assert!(out.contains("## Heron alpha\nThe heron gate opens at nine."), "{out}");
        assert!(out.contains("## Beta") && out.contains("- the heron gate moved to the barn in March"), "the second section, cut: {out}");
        assert!(out.len() <= 2048, "{}", out.len());
        let (_, given) = out.split_once("The sections that bear on the question:\n").unwrap();
        for line in given.lines().filter(|l| !l.is_empty()) {
            assert!(line == "…" || body.lines().any(|l| l == line), "never a line cut in two: {line}");
        }
    }

    #[test]
    fn a_cut_keeps_its_heading_and_table_head_and_every_line_whole() {
        let mut block = String::from("## Codes\n| gate | code |\n|---|---|\n");
        for n in 0..40 {
            block.push_str(&format!("| gate{n} | {n}{n}{n} |\n"));
        }
        block.push_str("| heron | 4417 |\n");
        for n in 40..80 {
            block.push_str(&format!("| gate{n} | {n}{n}{n} |\n"));
        }
        let out = cut_block(&block, &words(&["heron"]), 300);
        assert!(out.starts_with("## Codes\n| gate | code |\n|---|---|\n"), "{out}");
        assert!(out.contains("| heron | 4417 |"), "{out}");
        assert!(out.len() <= 300, "{}", out.len());
        for line in out.lines() {
            assert!(line == "…" || block.lines().any(|l| l == line), "never a line cut in two: {line}");
        }
    }

    fn codes_table(rows: std::ops::Range<usize>) -> String {
        rows.map(|n| format!("| gate{n} | {n}{n}{n} |\n")).collect()
    }

    #[test]
    fn a_table_keeps_its_header_and_rule_after_a_blank_line_or_mid_section() {
        let matcher = words(&["heron"]);
        let whole_lines = |out: &str, block: &str| out.lines().all(|line| line == "…" || block.lines().any(|l| l == line));
        // A blank line between the heading and the table, as Markdown is
        // mostly written.
        let block = format!("## Codes\n\n| gate | code |\n|---|---|\n{}| heron | 4417 |\n{}", codes_table(0..40), codes_table(40..80));
        let out = cut_block(&block, &matcher, 300);
        assert!(out.starts_with("## Codes\n\n| gate | code |\n|---|---|\n"), "{out}");
        assert!(out.contains("| heron | 4417 |") && out.len() <= 300 && whole_lines(&out, &block), "{out}");
        // A table that starts after prose: its row with its header and rule.
        let block = format!("## Codes\nThe codes below are rotated monthly.\nAsk the warden for a new one.\n| gate | code |\n|---|---|\n{}| heron | 4417 |\n{}", codes_table(0..40), codes_table(40..80));
        let out = cut_block(&block, &matcher, 300);
        assert!(out.starts_with("## Codes\n"), "{out}");
        assert!(out.contains("| gate | code |\n|---|---|\n") && out.contains("| heron | 4417 |"), "{out}");
        assert!(out.len() <= 300 && whole_lines(&out, &block), "{out}");
        // No table: the heading alone is its head.
        assert_eq!(head_lines(&["## Notes", "", "heron here"]), 1);
    }

    #[test]
    fn a_section_whose_only_line_that_says_the_words_cannot_fit_is_not_cut_in_at_all() {
        let mut body = String::from("# Heron\nIntro.\n## Heron alpha\nThe heron gate opens at nine.\n## Beta\n");
        for n in 0..40 {
            body.push_str(&format!("- unrelated bullet {n} about nothing much at all\n"));
        }
        body.push_str(&format!("- the heron gate {}\n", "moved again and again ".repeat(150)));
        let out = wiki_text(&body, &words(&["heron"]), 2048);
        assert!(out.contains("The heron gate opens at nine."), "{out}");
        assert!(!out.contains("## Beta") && !out.contains("unrelated bullet"), "no heading and lines that say nothing: {out}");
        assert!(cut_block_saying("## Beta\nnothing\nthe heron gate", &words(&["heron"]), 10).is_none());
        assert!(cut_block_saying("## Beta\nnothing\nthe heron gate", &words(&["heron"]), 200).is_some_and(|cut| cut.contains("the heron gate")));
    }

    #[test]
    fn a_section_that_fits_whole_is_never_crowded_out_by_one_cut_before_it() {
        let mut body = String::from("# Heron egret alpha\nThe heron and the egret share a gate.\n## Beta\n");
        for n in 0..120 {
            body.push_str(&format!("- unrelated bullet {n} about nothing much at all\n"));
        }
        body.push_str("- the heron gate moved after the egret survey\n");
        for n in 120..200 {
            body.push_str(&format!("- unrelated bullet {n} about nothing much at all\n"));
        }
        body.push_str("## Gamma\nThe egret count is on Fridays.\n");
        let out = wiki_text(&body, &words(&["heron", "egret"]), 2048);
        assert!(out.contains("## Gamma\nThe egret count is on Fridays."), "the section that fits whole: {out}");
        assert!(out.contains("## Beta") && out.contains("- the heron gate moved after the egret survey"), "the one cut, in the room left: {out}");
        assert!(out.len() <= 2048, "{}", out.len());
        let (sections, _) = out.split_once("## Beta").unwrap();
        assert!(sections.contains("The heron and the egret share a gate."), "{out}");
    }

    #[test]
    fn a_long_page_is_given_as_its_outline_and_the_sections_that_say_the_words() {
        let mut body = String::from("# Design\nIntro.\n## Colours\nWarm palette, no orange.\n## Type\nOne family.\n");
        body.push_str("## Motion\n");
        body.push_str(&"Slow easing everywhere. ".repeat(400));
        body.push_str("\n## Spacing\nAn 8px grid.\n");
        let out = wiki_text(&body, &words(&["orange", "grid"]), 2048);
        assert!(out.starts_with("Outline of the page:\n- Design\n  - Colours\n  - Type\n  - Motion\n  - Spacing"), "{out}");
        assert!(out.contains("## Colours\nWarm palette, no orange.") && out.contains("## Spacing\nAn 8px grid."), "{out}");
        assert!(!out.contains("Slow easing"), "{out}");
        assert!(out.len() <= 2048, "{}", out.len());
        let small = "# Small\nWhole.";
        assert_eq!(wiki_text(small, &words(&["x"]), 2048), small);
    }

    #[test]
    fn an_html_page_is_read_as_words_in_chunks_with_its_secrets_redacted() {
        let html = "<html><style>p{}</style><h1>Report</h1><p>Paid with 4111 1111 1111 1111.</p><h2>Next</h2><p>Ship &amp; tell.</p><script>x()</script></html>";
        let chunks = page_chunks(html);
        assert_eq!(chunks.iter().map(|c| c.heading.as_str()).collect::<Vec<_>>(), ["Report", "Next"]);
        assert!(chunks[0].text.contains("****1111") && !chunks[0].text.contains("4111 1111"), "{chunks:?}");
        assert!(chunks[1].text.contains("Ship & tell.") && !chunks.iter().any(|c| c.text.contains("x()")), "{chunks:?}");
        let (held, text) = page_hit("Report", &chunks, &words(&["ship"]), 4096).unwrap();
        assert_eq!(held, 1);
        assert_eq!(text, "## Next\nShip & tell.");
    }

    #[test]
    fn near_same_texts_are_told_from_different_ones() {
        assert!(near_same("the kiwi supplier we pick is Zespri for the north orchard", "the kiwi supplier we pick is Zespri for the north orchard"));
        assert!(!near_same("the kiwi supplier we pick is Zespri", "the heron gate code moved to the barn"));
        // A number that differs is a different note: a port, a price.
        assert!(!near_same("the gateway listens on port 7311 now", "the gateway listens on port 7412 now"));
        assert!(!near_same("the plan costs 40 dollars a month", "the plan costs 55 dollars a month"));
    }

    #[test]
    fn an_unclosed_fence_never_swallows_the_rest_and_a_cut_holds_its_size() {
        let text = "```\nfirst\nsecond turn\nthird turn";
        let found: Vec<&str> = blocks(text).into_iter().map(|(s, e)| &text[s..e]).collect();
        assert_eq!(found, ["```", "first", "second turn", "third turn"]);
        let long = "word ".repeat(2000);
        let matcher = words(&["word"]);
        assert!(cut_block(&long, &matcher, 300).len() <= 300);
        let page = "# Keys\n-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAabcdefghij\n".to_owned() + &"QUJDREVGR0hJSktMTU5PUA==\n".repeat(200) + "-----END RSA PRIVATE KEY-----\nAfter the key.";
        let chunks = page_chunks(&page);
        assert!(chunks.iter().all(|c| !c.text.contains("QUJDREVG") && !c.text.contains("END RSA")), "{chunks:?}");
        assert!(chunks.iter().any(|c| c.text.contains("After the key.")), "{chunks:?}");
    }
}
