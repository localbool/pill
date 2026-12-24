//! Markdown read as plain words, for what a notification says: a lock
//! screen, a system banner and a toast show text as it is, so `**`, a
//! link's target or a heading's `#` would stand there as written.
//!
//! - [`plain_title`]: one line, its whitespace one space.
//! - [`plain_body`]: its lines that say something, one `\n` between each.
//!
//! What goes: fences (their code stays, as written), rules, a table's
//! divider and its pipes (its cells joined by a space), a line's quote marks,
//! bullets, numbers, task boxes and heading marks, code ticks (the code
//! stays as written: `foo_bar`, `a * b`), a picture's or a link's target
//! (its alt text or label stays, its own marks read too), an autolink's
//! angle brackets, emphasis and strikethrough, the HTML tags a message may
//! carry (a block's, `<li>` or `<br>`, a space) and a backslash before
//! punctuation. What stays: `snake_case`, a bare run of marks (`2 * 3 * 4`,
//! `*** #1`), `a < b > c`, `Vec<String>`, `||` outside a table, quotes, URLs
//! and every letter.
//!
//! A line's own marks are read line by line, its inline ones over the
//! paragraph it is in, so `**Release` / `train**` over two lines is bold as
//! markdown draws it. A blank line, a rule, a fence, a heading, a list item,
//! a deeper quote or a table's row ends the paragraph before it.
//!
//! Linear in its input, whatever it is: no pattern is tried at each place
//! in turn. Code spans find their closers through per-length queues, links
//! their targets through parentheses matched once, and emphasis follows
//! CommonMark's delimiter run algorithm over a linked list with its bottoms
//! per kind. The app reads it the same way (`client/app/src/kit/plainMarkdown.ts`).

use std::collections::{HashMap, VecDeque};

/// The HTML tags taken out of a line (their words stay): those a message
/// carries. Anything else in angle brackets (`Vec<String>`, `<T>`) is words.
const TAGS: &[&str] = &[
    "a", "abbr", "b", "big", "blockquote", "br", "caption", "center", "cite", "code", "del", "details", "div", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "samp",
    "small", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul", "var",
];

/// Those of [`TAGS`] that stand for a block or a line's break: each leaves a
/// space, so the words on its two sides never join (`<li>one</li><li>two</li>`).
const BLOCK_TAGS: &[&str] = &[
    "blockquote", "br", "caption", "center", "details", "div", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
];

/// One line of plain words: its whitespace, newlines too, one space.
pub fn plain_title(input: &str) -> String {
    plain_body(input).split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The lines of `input` that say something, as plain words, one `\n`
/// between each: a fence's code lines as written (trimmed), every other
/// line's whitespace one space.
pub fn plain_body(input: &str) -> String {
    let lines: Vec<&str> = input.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let mut out: Vec<String> = Vec::new();
    let mut fence: Option<Fence> = None;
    let mut table = false;
    // The paragraph being read: its lines, their own marks off, and how deep in quotes it stands.
    let mut para: Vec<String> = Vec::new();
    let mut depth = 0;
    for (i, raw) in lines.iter().enumerate() {
        if let Some(f) = &fence {
            let seen = if f.quoted { unquoted(raw).1 } else { raw };
            if f.closed_by(seen.trim()) {
                fence = None;
            } else if !seen.trim().is_empty() {
                out.push(seen.trim().to_owned());
            }
            continue;
        }
        let (quotes, seen) = unquoted(raw);
        let t = seen.trim();
        if t.is_empty() {
            say(&mut para, &mut out);
            table = false;
            continue;
        }
        if let Some(f) = Fence::opened_by(t, quotes > 0) {
            say(&mut para, &mut out);
            fence = Some(f);
            table = false;
            continue;
        }
        if thematic(t) || divider(t) {
            say(&mut para, &mut out);
            continue;
        }
        let row = t.contains('|') && (table || lines.get(i + 1).is_some_and(|next| divider(unquoted(next).1.trim())));
        table = row;
        let line = if row { Line { words: cells(t), opens: true, alone: true } } else { blocks(t) };
        if line.opens || quotes > depth {
            say(&mut para, &mut out);
        }
        if para.is_empty() {
            depth = quotes;
        }
        para.push(line.words);
        if line.alone {
            say(&mut para, &mut out);
        }
    }
    say(&mut para, &mut out);
    out.join("\n")
}

/// A paragraph's end: its inline marks read over all its lines, and each
/// line that still says something said.
fn say(para: &mut Vec<String>, out: &mut Vec<String>) {
    if para.is_empty() {
        return;
    }
    let read = inline(&para.join("\n"));
    para.clear();
    out.extend(read.split('\n').map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()));
}

/// Plain words as markdown that reads back as exactly them: a backslash
/// before each ASCII punctuation mark. For words already read plain that go
/// into a line read once more (a view's title in an ask's body).
pub fn escaped(plain: &str) -> String {
    let mut out = String::with_capacity(plain.len());
    for c in plain.chars() {
        if c.is_ascii_punctuation() {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

// ------------------------------------------------------------- blocks

/// A line with its quote marks off (`> > x`), and how many it had.
fn unquoted(line: &str) -> (usize, &str) {
    let mut s = line;
    let mut quotes = 0;
    loop {
        let t = s.trim_start();
        match t.strip_prefix('>') {
            Some(rest) => {
                s = rest;
                quotes += 1;
            }
            None => return (quotes, t),
        }
    }
}

/// An open code fence: its mark, how many, and whether it is in a quote.
struct Fence {
    mark: char,
    n: usize,
    quoted: bool,
}

impl Fence {
    fn opened_by(t: &str, quoted: bool) -> Option<Fence> {
        let mark = t.chars().next().filter(|c| *c == '`' || *c == '~')?;
        let n = t.chars().take_while(|c| *c == mark).count();
        // A backtick fence's info string holds no backtick (```` ```x``` ```` is code in a line).
        if n < 3 || (mark == '`' && t[n..].contains('`')) {
            return None;
        }
        Some(Fence { mark, n, quoted })
    }

    fn closed_by(&self, t: &str) -> bool {
        t.chars().count() >= self.n && t.chars().all(|c| c == self.mark)
    }
}

/// A rule: three or more of one of `-`, `*`, `_`, with spaces between if any.
fn thematic(t: &str) -> bool {
    let Some(mark) = t.chars().next().filter(|c| matches!(c, '-' | '*' | '_')) else { return false };
    t.chars().all(|c| c == mark || c == ' ' || c == '\t') && t.chars().filter(|c| *c == mark).count() >= 3
}

/// A table's divider row (`| --- | :-: |`, `-|-`): dashes, colons and bars only, a bar and a dash among them.
fn divider(t: &str) -> bool {
    t.contains('|') && t.contains('-') && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
}

/// A table row's cells, trimmed, joined by a space (an escaped `\|` is a cell's own, read later as `|`).
fn cells(t: &str) -> String {
    let mut s = t.trim();
    s = s.strip_prefix('|').unwrap_or(s);
    if s.ends_with('|') && !s.ends_with("\\|") {
        s = &s[..s.len() - 1];
    }
    let mut out: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut escaped = false;
    for c in s.chars() {
        if c == '|' && !escaped {
            out.push(std::mem::take(&mut cell));
        } else {
            cell.push(c);
        }
        escaped = c == '\\' && !escaped;
    }
    out.push(cell);
    out.iter().map(|c| c.trim()).filter(|c| !c.is_empty()).collect::<Vec<_>>().join(" ")
}

/// A line of a paragraph, its own marks off.
struct Line {
    words: String,
    /// Whether it opens a paragraph of its own rather than going on with the one above.
    opens: bool,
    /// Whether that paragraph is this line alone (a heading, a table's row).
    alone: bool,
}

/// A line's own marks off, however they nest: quote, bullet or number (and a
/// task box after it), then a heading's (and its closing hashes). A heading's
/// words are inline text: `## 2026. Year in review` keeps its number.
fn blocks(t: &str) -> Line {
    let mut s = t;
    let mut opens = false;
    let mut heading = false;
    loop {
        s = s.trim_start();
        if let Some(rest) = s.strip_prefix('>') {
            s = rest;
        } else if let Some(rest) = bullet(s).or_else(|| ordered(s)) {
            s = task_box(rest.trim_start()).unwrap_or(rest);
        } else {
            if let Some(rest) = atx(s) {
                s = closing_hashes(rest.trim_start());
                heading = true;
            }
            break;
        }
        opens = true;
    }
    Line { words: s.to_owned(), opens: opens || heading, alone: heading }
}

/// Whether `rest` is where a mark ends: the line's end, a space or a tab.
fn mark_ends(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with([' ', '\t'])
}

fn bullet(s: &str) -> Option<&str> {
    let rest = s.strip_prefix(['-', '*', '+'])?;
    mark_ends(rest).then_some(rest)
}

fn ordered(s: &str) -> Option<&str> {
    let digits = s.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=9).contains(&digits) {
        return None;
    }
    let rest = s[digits..].strip_prefix(['.', ')'])?;
    mark_ends(rest).then_some(rest)
}

fn task_box(s: &str) -> Option<&str> {
    let rest = s.strip_prefix("[ ]").or_else(|| s.strip_prefix("[x]")).or_else(|| s.strip_prefix("[X]"))?;
    mark_ends(rest).then_some(rest)
}

fn atx(s: &str) -> Option<&str> {
    let hashes = s.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &s[hashes..];
    mark_ends(rest).then_some(rest)
}

/// A heading's closing hashes (`## Title ##`) off: only after a space, never `C#`.
fn closing_hashes(s: &str) -> &str {
    let s = s.trim_end();
    let kept = s.trim_end_matches('#');
    if kept.len() < s.len() && (kept.is_empty() || kept.ends_with([' ', '\t'])) { kept.trim_end() } else { s }
}

// ------------------------------------------------------------- inline

/// A character of a line as it is read: `live` while it may still be a
/// mark (never in code, never escaped), `shown` while it stays in the words.
#[derive(Clone, Copy)]
struct Tok {
    c: char,
    live: bool,
    shown: bool,
}

const fn live(c: char) -> Tok {
    Tok { c, live: true, shown: true }
}
const fn kept(c: char) -> Tok {
    Tok { c, live: false, shown: true }
}
const fn gone(c: char) -> Tok {
    Tok { c, live: false, shown: false }
}

/// A paragraph's inline marks off: code, escapes, autolinks and tags first (as
/// CommonMark reads them, whichever opens first), then pictures and links,
/// then emphasis.
fn inline(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut toks = lex(&chars);
    links(&mut toks);
    emphasis(&mut toks);
    toks.iter().filter(|t| t.shown).map(|t| t.c).collect()
}

/// Code spans, backslash escapes, autolinks and HTML tags.
fn lex(chars: &[char]) -> Vec<Tok> {
    let n = chars.len();
    // Every run of backticks by its length, in order: a span's closer is the
    // next run of the opener's length, each run passed over once.
    let mut runs: HashMap<usize, VecDeque<usize>> = HashMap::new();
    let mut i = 0;
    while i < n {
        if chars[i] == '`' {
            let len = run(chars, i, '`');
            runs.entry(len).or_default().push_back(i);
            i += len;
        } else {
            i += 1;
        }
    }
    let mut toks = Vec::with_capacity(n);
    let mut i = 0;
    while i < n {
        let c = chars[i];
        if c == '\\' && i + 1 < n && chars[i + 1].is_ascii_punctuation() {
            toks.push(gone('\\'));
            toks.push(kept(chars[i + 1]));
            i += 2;
        } else if c == '`' {
            let len = run(chars, i, '`');
            let queue = runs.entry(len).or_default();
            while queue.front().is_some_and(|at| *at <= i) {
                queue.pop_front();
            }
            match queue.pop_front() {
                Some(close) => {
                    toks.extend(std::iter::repeat_n(gone('`'), len));
                    let mut inner = &chars[i + len..close];
                    // One space each side off, as CommonMark does, when the code is not all spaces.
                    if inner.len() >= 2 && inner[0] == ' ' && inner[inner.len() - 1] == ' ' && inner.iter().any(|c| *c != ' ') {
                        toks.push(gone(' '));
                        inner = &inner[1..inner.len() - 1];
                        toks.extend(inner.iter().map(|c| kept(*c)));
                        toks.push(gone(' '));
                    } else {
                        toks.extend(inner.iter().map(|c| kept(*c)));
                    }
                    toks.extend(std::iter::repeat_n(gone('`'), len));
                    i = close + len;
                }
                None => {
                    toks.extend(std::iter::repeat_n(kept('`'), len));
                    i += len;
                }
            }
        } else if c == '<' {
            match angle(chars, i) {
                Some(Angle::Link(end)) => {
                    toks.push(gone('<'));
                    toks.extend(chars[i + 1..end].iter().map(|c| kept(*c)));
                    toks.push(gone('>'));
                    i = end + 1;
                }
                Some(Angle::Tag { end, block }) => {
                    let at = toks.len();
                    toks.extend(chars[i..=end].iter().map(|c| gone(*c)));
                    // Its space stands inside the brackets (`<p>` is three characters at least), so an emphasis mark
                    // beside the tag still sees `<` or `>` there, as CommonMark does (`**done<br>**`).
                    if block {
                        toks[at + 1] = kept(' ');
                    }
                    i = end + 1;
                }
                None => {
                    toks.push(live('<'));
                    i += 1;
                }
            }
        } else {
            toks.push(live(c));
            i += 1;
        }
    }
    toks
}

fn run(chars: &[char], at: usize, c: char) -> usize {
    chars[at..].iter().take_while(|x| **x == c).count()
}

enum Angle {
    /// `<https://…>` or `<who@where>`, closed at `end`.
    Link(usize),
    /// One of [`TAGS`], opening or closing, closed at `end`.
    Tag { end: usize, block: bool },
}

/// What opens at `chars[at] == '<'`, if anything. Each read stops at the
/// next `<`, so no character is read for two of them.
fn angle(chars: &[char], at: usize) -> Option<Angle> {
    let n = chars.len();
    // An autolink: no space, no `<`, a scheme's colon or an `@`.
    let mut j = at + 1;
    while j < n && chars[j] != '>' && chars[j] != '<' && !chars[j].is_whitespace() {
        j += 1;
    }
    if j < n && chars[j] == '>' && j > at + 1 {
        let inner = &chars[at + 1..j];
        if scheme(inner) || inner.contains(&'@') {
            return Some(Angle::Link(j));
        }
    }
    // A tag: `<name`, `</name`, then `>`, `/` or a space, up to the next `>` before any `<`.
    let mut j = at + 1;
    if j < n && chars[j] == '/' {
        j += 1;
    }
    let from = j;
    while j < n && chars[j].is_ascii_alphanumeric() {
        j += 1;
    }
    if j == from || !chars[from].is_ascii_alphabetic() {
        return None;
    }
    let name: String = chars[from..j].iter().map(|c| c.to_ascii_lowercase()).collect();
    if !TAGS.contains(&name.as_str()) || j >= n || !(chars[j] == '>' || chars[j] == '/' || chars[j].is_whitespace()) {
        return None;
    }
    while j < n && chars[j] != '>' && chars[j] != '<' {
        j += 1;
    }
    (j < n && chars[j] == '>').then_some(Angle::Tag { end: j, block: BLOCK_TAGS.contains(&name.as_str()) })
}

/// A URI scheme and its colon (`https:`), then something.
fn scheme(inner: &[char]) -> bool {
    let Some(colon) = inner.iter().position(|c| *c == ':') else { return false };
    (2..=32).contains(&colon) && inner[0].is_ascii_alphabetic() && inner[1..colon].iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')) && colon + 1 < inner.len()
}

/// Whether the space at `k` is a block tag's own ([`lex`]): the words'
/// beside it, never a gap in a target (`https://x.dev/<p>/y`).
fn tag_space(toks: &[Tok], k: usize) -> bool {
    k > 0 && toks[k - 1].c == '<' && !toks[k - 1].live && !toks[k - 1].shown
}

/// Pictures (`![alt](src)`), links (`[label](url)`) and reference links
/// (`[label][ref]`): their alt text or label stays. A link's target is read
/// through parentheses matched once beforehand (balanced, as in
/// `https://en.wikipedia.org/wiki/Foo_(bar)`); a label nests, the nearest
/// `[` taking each `]`.
fn links(toks: &mut [Tok]) {
    let n = toks.len();
    let mark = |t: &Tok, c: char| t.live && t.shown && t.c == c;
    let mut close_of = vec![usize::MAX; n];
    let mut open: Vec<usize> = Vec::new();
    for (k, t) in toks.iter().enumerate() {
        if mark(t, '(') {
            open.push(k);
        } else if mark(t, ')') {
            if let Some(o) = open.pop() {
                close_of[o] = k;
            }
        }
    }
    // Where the next space is, and the next and last of anything else, from each place: a target is checked in steps.
    let space = |k: usize| toks[k].c.is_whitespace() && !tag_space(toks, k);
    let mut next_space = vec![n; n + 1];
    let mut next_word = vec![n; n + 1];
    for k in (0..n).rev() {
        next_space[k] = if space(k) { k } else { next_space[k + 1] };
        next_word[k] = if space(k) { next_word[k + 1] } else { k };
    }
    let mut last_word = vec![usize::MAX; n];
    for k in 0..n {
        last_word[k] = if space(k) { if k == 0 { usize::MAX } else { last_word[k - 1] } } else { k };
    }
    // `( target )` from `from` to `to` (both inside): nothing, `<…>`, one word, or one word and a title in quotes or parentheses.
    let target = |toks: &[Tok], from: usize, to: usize| -> bool {
        let first = next_word[from];
        if first >= to || toks[first].c == '<' {
            return true;
        }
        let gap = next_space[first];
        if gap >= to {
            return true;
        }
        let after = next_word[gap];
        if after >= to {
            return true;
        }
        let closer = match toks[after].c {
            '"' => '"',
            '\'' => '\'',
            '(' => ')',
            _ => return false,
        };
        let last = last_word[to - 1];
        last != usize::MAX && last > after && toks[last].c == closer
    };
    let mut openers: Vec<(usize, bool)> = Vec::new();
    let mut k = 0;
    while k < n {
        if mark(&toks[k], '[') {
            let picture = k > 0 && mark(&toks[k - 1], '!');
            openers.push((k, picture));
        } else if mark(&toks[k], ']') {
            if let Some((o, picture)) = openers.pop() {
                let hide = |toks: &mut [Tok], from: usize, to: usize| toks[from..=to].iter_mut().for_each(|t| t.shown = false);
                let start = if picture { o - 1 } else { o };
                if k + 1 < n && mark(&toks[k + 1], '(') && close_of[k + 1] != usize::MAX && target(toks, k + 2, close_of[k + 1]) {
                    let end = close_of[k + 1];
                    hide(toks, start, o);
                    hide(toks, k, end);
                    k = end + 1;
                    continue;
                }
                if k + 1 < n && mark(&toks[k + 1], '[') {
                    // A reference's label holds no bracket: read to the next one, never past it.
                    let mut m = k + 2;
                    while m < n && !mark(&toks[m], ']') && !mark(&toks[m], '[') {
                        m += 1;
                    }
                    if m < n && mark(&toks[m], ']') {
                        hide(toks, start, o);
                        hide(toks, k, m);
                        k = m + 1;
                        continue;
                    }
                }
            }
        }
        k += 1;
    }
}

/// A run of one of `*`, `_` or `~` (`~~` only) that may open or close emphasis.
struct Delim {
    c: char,
    /// Its length as written, for the rule of 3.
    n: usize,
    /// What is left of it: `toks[lo..hi]`. A closer is used from its start, an opener from its end.
    lo: usize,
    hi: usize,
    open: bool,
    close: bool,
}

/// Punctuation as CommonMark reads it for flanking: ASCII punctuation, and
/// any other character that is neither a letter, a digit, a space nor a
/// control (Unicode punctuation and symbols: `—`, `“`, emoji).
fn punct(c: char) -> bool {
    c.is_ascii_punctuation() || (!c.is_ascii() && !c.is_alphanumeric() && !c.is_whitespace() && !c.is_control())
}

/// Emphasis and strikethrough: CommonMark's delimiter runs, the nearest
/// opener that fits taking each closer, a run with space on both sides
/// (`2 * 3`) or inside a word for `_` (`foo_bar`) never either.
fn emphasis(toks: &mut [Tok]) {
    let n = toks.len();
    let mut delims: Vec<Delim> = Vec::new();
    let mut k = 0;
    while k < n {
        let t = toks[k];
        if !(t.live && t.shown && matches!(t.c, '*' | '_' | '~')) {
            k += 1;
            continue;
        }
        let mut end = k;
        while end < n && toks[end].live && toks[end].shown && toks[end].c == t.c {
            end += 1;
        }
        let len = end - k;
        let before = if k == 0 { ' ' } else { toks[k - 1].c };
        let after = if end == n { ' ' } else { toks[end].c };
        let left = !after.is_whitespace() && (!punct(after) || before.is_whitespace() || punct(before));
        let right = !before.is_whitespace() && (!punct(before) || after.is_whitespace() || punct(after));
        let (open, close) = match t.c {
            '_' => (left && (!right || punct(before)), right && (!left || punct(after))),
            _ => (left, right),
        };
        if (open || close) && (t.c != '~' || len == 2) {
            delims.push(Delim { c: t.c, n: len, lo: k, hi: end, open, close });
        }
        k = end;
    }
    let m = delims.len();
    // The list of openers still in play, as links back: one used up or passed over leaves it in one step.
    let mut prev: Vec<isize> = (0..m as isize).map(|i| i - 1).collect();
    let kind = |c: char| match c {
        '*' => 0,
        '_' => 1,
        _ => 2,
    };
    let mut bottom = [[[-1isize; 3]; 2]; 3];
    let mut cur = 0;
    while cur < m {
        let d = &delims[cur];
        if !d.close || d.lo == d.hi {
            leave(&delims, &mut prev, cur);
            cur += 1;
            continue;
        }
        let floor = bottom[kind(d.c)][d.open as usize][d.n % 3];
        let mut j = prev[cur];
        let mut found = None;
        while j >= 0 && j > floor {
            let o = &delims[j as usize];
            if o.c == d.c && o.open && o.lo < o.hi && fits(o, d) {
                found = Some(j as usize);
                break;
            }
            j = prev[j as usize];
        }
        match found {
            Some(j) => {
                let (o_left, d_left) = (delims[j].hi - delims[j].lo, delims[cur].hi - delims[cur].lo);
                let used = if delims[cur].c == '~' || (o_left >= 2 && d_left >= 2) { 2 } else { 1 };
                let o = &mut delims[j];
                o.hi -= used;
                toks[o.hi..o.hi + used].iter_mut().for_each(|t| t.shown = false);
                let gone_too = o.lo == o.hi;
                let d = &mut delims[cur];
                toks[d.lo..d.lo + used].iter_mut().for_each(|t| t.shown = false);
                d.lo += used;
                // Every run between them is passed over, and the opener too once used up.
                prev[cur] = if gone_too { prev[j] } else { j as isize };
                if delims[cur].lo == delims[cur].hi {
                    leave(&delims, &mut prev, cur);
                    cur += 1;
                }
            }
            None => {
                bottom[kind(d.c)][d.open as usize][d.n % 3] = prev[cur];
                leave(&delims, &mut prev, cur);
                cur += 1;
            }
        }
    }
}

/// Moving on from `cur`: it stays in the list for later closers only while it may still open.
fn leave(delims: &[Delim], prev: &mut [isize], cur: usize) {
    let d = &delims[cur];
    if cur + 1 < delims.len() && (!d.open || d.lo == d.hi) {
        prev[cur + 1] = prev[cur];
    }
}

/// Whether opener `o` may take closer `d`: `~~` only with `~~`; and
/// CommonMark's rule of 3 (a run that both opens and closes is no match for
/// one whose lengths sum to a multiple of 3, unless both are).
fn fits(o: &Delim, d: &Delim) -> bool {
    if d.c == '~' {
        return o.hi - o.lo == 2 && d.hi - d.lo == 2;
    }
    !((o.open && o.close) || (d.open && d.close)) || !(o.n + d.n).is_multiple_of(3) || (o.n.is_multiple_of(3) && d.n.is_multiple_of(3))
}
