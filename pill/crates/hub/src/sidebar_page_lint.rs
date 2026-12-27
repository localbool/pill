//! The publish-time linter of a Sidebar Page (`sidebar_page.upsert`): a
//! deterministic look at one pre-bundled `index.html` before the hub keeps
//! it. A page that breaks a rule is not published; the agent is told every
//! problem with its line, what was found, and how to fix it.
//!
//! The rules hold a page to Pill's own craft, and to what its sandbox
//! allows anyway (the iframe's CSP refuses inline handlers, `eval` and
//! every connection; the linter says so before the page ever runs):
//!
//! The rule ids are the canonical twenty-five ([`RULES`]), the same as the
//! app's own linter's: the core twelve, six on the page's structure, one on
//! the SDK, then Kit 2's six (the SDK's surface, its typed ports, and what
//! a person needs to use the page).
//!
//! - `raw-color`: a hex color, `rgb()`/`hsl()` and kin, or a named CSS
//!   color (a `var(--x, …)` fallback and an SVG paint attribute, quoted or
//!   not, too), where the kit's tokens (`var(--u-…)`) or `currentColor`
//!   belong.
//! - `shadow`: `box-shadow`, `text-shadow`, `drop-shadow()`, a canvas
//!   shadow.
//! - `gradient`: any CSS, SVG (`<linearGradient>`, `<radialGradient>`) or
//!   canvas gradient.
//! - `radius`: a `border-radius` other than `var(--u-r)`, `var(--u-r-s)`,
//!   `var(--u-r-pill)`, `0`, `6px`, `8px`, `12px`, `16px`, `999px`,
//!   `9999px` or `50%`.
//! - `font`: `@font-face`, or a `font-family` that is not the kit's.
//! - `emoji`: an emoji anywhere in the page's markup, styles or script.
//! - `h1`: an `<h1>` (the host bar is the page's title).
//! - `position-fixed`: `position: fixed`.
//! - `viewport-height`: `100vh` (and `dvh`, `svh`, `lvh`).
//! - `inline-handler`: an `on…=` attribute, or a `javascript:` URL.
//! - `eval`: `eval(` or `new Function(`.
//! - `external-url`: an `http(s)://`, `ws(s)://` or `//` URL a page would
//!   load or call: in `src`, `href`, `srcset`, `action`, CSS `url()` and
//!   `@import`, and `fetch`, XHR, `WebSocket`, `EventSource`, `import()`;
//!   a `<meta http-equiv="refresh">`; `location.reload`, `.assign`,
//!   `.replace` and `location.href =`.
//! - `empty`: no page at all. `size`: over 2 MiB.
//! - `script-src`: a `<script src>`, or SVG's `<script href>`.
//! - `stylesheet-link`: a `<link rel="stylesheet">`.
//! - `embed`: an `<iframe>`, `<frame>`, `<object>`, `<embed>` or kin.
//! - `icon`: a `<pill-icon>` whose name is not one of the page icons.
//! - `clipboard-api`: `navigator.clipboard.writeText`, `.readText`,
//!   `.write` or `.read` in a script: the frame's origin is opaque, so the
//!   browser refuses them; `pill.clipboard.write(text)` copies.
//! - `kit-api`: a `pill.<member>` (or `pill.<namespace>.<method>`) the SDK
//!   does not have ([`KIT_API`], the frame's own `window.pill`).
//! - `undeclared-port`: `pill.contract.call` / `.subscribe` with a slot
//!   name, as a string literal, that is no slot's name at all, or (when the
//!   View declares its contracts) none of the slots it declares.
//! - `port-escape`: a script that reaches round the typed Data Contract
//!   port: `pill.call` of `view_contract.*`, `view_offer.*`,
//!   `integration(s).*`, `secrets.*` or `sidebar_page.contract_store_*`, or
//!   a frame escape (`parent.postMessage`, `top.postMessage`, `window.top`).
//! - `unlabelled-control`: an icon-only `<button>` or `<a href>` with no
//!   `aria-label`, `aria-labelledby` or `title`; an `<input>`, `<select>` or
//!   `<textarea>` with no name a person hears (no `aria-label`,
//!   `aria-labelledby`, `placeholder` or `title`, no `<label>` round it and
//!   none `for` its `id`).
//! - `status-dot`: a decorative status dot: a `status-dot`, `dot-indicator`
//!   or `state-dot` class, a `data-dot` attribute, or an empty (or
//!   `aria-hidden`) `<span>`, `<i>` or `<div>` drawn as a circle 12px or
//!   less across, inline or by a class of the page's own.
//! - `drag-only`: `draggable="true"` with no keyboard way to move (no
//!   `aria-keyshortcuts` on it, and no move or reorder control or
//!   `pill.menu` in the page), or a `dragstart` listener with no `keydown`
//!   one.
//!
//! Comments are not looked at. The scanner reads HTML, CSS and script as
//! text, never runs anything, and is linear in the page's size.

use pill_proto::is_emoji;

/// One problem a page has.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issue {
    /// The rule it breaks (`raw-color`, `shadow`, ...).
    pub rule: &'static str,
    /// Its line in the page, from 1.
    pub line: usize,
    /// What was found, cut short.
    pub found: String,
}

/// How to fix what breaks each rule.
pub fn fix_of(rule: &str) -> &'static str {
    match rule {
        "raw-color" => "use the kit's color tokens (`var(--u-…)`) or `currentColor`: a page is warm monochrome and follows Dark and Light by itself",
        "shadow" => "no shadows: step surfaces with the kit's tone tokens (at most two steps)",
        "gradient" => "no gradients: surfaces are flat and tone-stepped",
        "radius" => "a radius is `var(--u-r)`, `var(--u-r-s)`, `var(--u-r-pill)`, or 0, 6px, 8px, 12px, 16px, 999px, 9999px or 50%",
        "font" => "fonts are the kit's (`var(--u-sans)`, `var(--u-mono)`): no @font-face and no other family",
        "emoji" => "no emoji: use `<pill-icon name=\"…\">` or words",
        "h1" => "no <h1>: the host bar shows the page's title; start at <h2>",
        "position-fixed" => "no `position: fixed`: put actions in `.u-actionbar`, which the host keeps above the keyboard and safe areas",
        "viewport-height" => "no `100vh`: the page is one scroll container the host sizes",
        "inline-handler" => "no inline `on…=` handlers or `javascript:` URLs: add listeners in your page's <script>",
        "eval" => "no `eval` or `new Function`: the page's CSP refuses them",
        "external-url" => "no external URLs, refreshes or `location` moves: inline assets as `data:` URIs, read data through `pill.call`, `pill.data` or `pill.actions`, and open Pill with `pill.open`",
        "empty" => "send the whole page: one pre-bundled `index.html`",
        "size" => "a page's bundle holds at most 2 MiB: inline less, or read data through a dataset",
        "script-src" => "no `<script src>` or SVG `<script href>`: inline every script in the page",
        "stylesheet-link" => "no `<link rel=\"stylesheet\">`: the kit is loaded for you; put the page's own styles in a `<style>`",
        "embed" => "no `<iframe>`, `<frame>`, `<object>` or `<embed>`: a page is one document",
        "icon" => "a `<pill-icon>` names one of the page icons (`sidebar_page_guide`)",
        "clipboard-api" => "no `navigator.clipboard`: the View's frame has an opaque origin, so the browser refuses `writeText` and `readText`; copy with `pill.clipboard.write(text)`",
        "kit-api" => "call only what `window.pill` has (`sidebar_page_guide` declares it): there is no `pill.fetch`, `pill.http`, `pill.shell` or `pill.window`, and a Data Contract is `pill.contract.call(slot, op, input?)` or `pill.contract.subscribe(slot, cb)`; a variable of the page's own named `pill` reads as the SDK too: name it something else",
        "undeclared-port" => "name a slot the View declares in `contracts`, as written there: lowercase letters, digits and `_`, starting with a letter, at most 32 characters",
        "port-escape" => "read and write through the View's own ports (`pill.contract`, `pill.data`, `pill.store`, `pill.actions`): never `pill.call` of `view_contract.*`, `view_offer.*`, `integration(s).*`, `secrets.*` or `sidebar_page.contract_store_*` (nor their tool names, `view_contract_*` and the rest), and never `parent`/`top` or `postMessage` out of the frame",
        "unlabelled-control" => "name every control: an icon-only button or link takes `aria-label` (or `title`), and an input, select or textarea takes `aria-label`, a `placeholder`, or a `<label>` round it or `for` its `id`",
        "status-dot" => "no status dots: say the state in words with `.u-chip` (and `data-tone`), so it reads without colour",
        "drag-only" => "dragging needs a keyboard way too: give the draggable `aria-keyshortcuts` and handle `keydown`, or add a Move control (`data-move`, an `aria-label` that says move or reorder, or `pill.menu`); `pill.ui.kanban` does both",
        _ => "see `sidebar_page_guide`",
    }
}

/// The canonical rule ids, shared with the app's own linter (S3,
/// `client/app/src/sidebar-pages/lint.ts` `RULE_IDS`, in the same order):
/// the core twelve, the six on the page's structure, `clipboard-api`, then
/// Kit 2's six.
pub const RULES: &[&str] = &[
    "raw-color",
    "shadow",
    "gradient",
    "radius",
    "font",
    "emoji",
    "h1",
    "position-fixed",
    "viewport-height",
    "inline-handler",
    "eval",
    "external-url",
    "empty",
    "size",
    "script-src",
    "stylesheet-link",
    "embed",
    "icon",
    "clipboard-api",
    "kit-api",
    "undeclared-port",
    "port-escape",
    "unlabelled-control",
    "status-dot",
    "drag-only",
];

/// `window.pill` as the frame makes it (`client/app/src/sidebar-pages/frame.ts`,
/// the guide's `declare const pill`): each member, and a namespace's own
/// members (none: a method or a value). The app's `KIT_API` is the same,
/// in the same order (`test/sidebar-views-sdk-parity.test.mjs`).
pub const KIT_API: &[(&str, &[&str])] = &[
    ("kit", &[]),
    ("ready", &[]),
    ("dirty", &[]),
    ("saved", &[]),
    ("call", &[]),
    ("data", &["list", "subscribe"]),
    ("files", &["list", "read", "pick"]),
    ("actions", &["cached", "run", "subscribe"]),
    ("store", &["get", "set", "delete", "subscribe"]),
    ("auth", &["status", "connect", "disconnect", "subscribe"]),
    ("contract", &["call", "subscribe"]),
    ("export", &["csv"]),
    ("clipboard", &["write"]),
    ("route", &["get", "set", "subscribe"]),
    ("open", &[]),
    ("menu", &[]),
    ("confirm", &[]),
    ("select", &[]),
    ("toast", &[]),
    ("badge", &["set", "clear"]),
    ("discuss", &[]),
    ("charts", &["bar", "stackedBar", "line", "sparkline", "render", "readout", "format", "MAX_SERIES"]),
    ("ui", &["num", "windowOf", "shownColumns", "virtualTable", "kanban", "filterBar", "dataGrid", "splitPane", "diffViewer", "timeline"]),
    ("icons", &[]),
];

/// What `pill.call` must never be handed from a View: the host's own
/// contract, offer, integration and secret calls, round the typed port.
/// Each by its own name (`view_contract.read`) and by the name a tool gives
/// it (`view_contract_read`), as the bridge resolves either.
const PORT_ESCAPES: &[&str] = &[
    "view_contract.",
    "view_offer.",
    "integration.",
    "integrations.",
    "secrets.",
    "sidebar_page.contract_store_",
    "view_contract_",
    "view_offer_",
    "integration_",
    "integrations_",
    "secrets_",
    "sidebar_page_contract_store_",
];

/// The most problems told for one rule, and in all.
const PER_RULE_MOST: usize = 5;
const TOLD_MOST: usize = 30;

/// What a page was found to have: the problems kept to tell (at most
/// [`PER_RULE_MOST`] of each rule, in order of where they are) and how many
/// there were in all.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Linted {
    pub issues: Vec<Issue>,
    pub total: usize,
}

/// Every problem a page has that is kept to tell, in order of where it is.
pub fn lint(html: &str) -> Vec<Issue> {
    check(html).issues
}

/// The linter with no slots declared: a slot name is held to a slot's
/// syntax alone.
pub fn check(html: &str) -> Linted {
    check_with_slots(html, None)
}

/// The linter, in one pass over the page: every region read once, each
/// problem counted, at most [`PER_RULE_MOST`] of a rule kept, and lines
/// worked out only for those, by a binary search of the page's line starts.
/// `declared_slots`: the View's contract slots, when it declares any; a
/// `pill.contract` call names one of them.
pub fn check_with_slots(html: &str, declared_slots: Option<&[&str]>) -> Linted {
    let mut found = Found::default();
    let mut kit2 = Kit2::default();
    if html.trim().is_empty() {
        found.at("empty", 0, "");
    } else if html.len() > pill_proto::SIDEBAR_PAGE_BUNDLE_MOST {
        found.at("size", 0, &format!("{} bytes", html.len()));
    } else {
        for region in regions(html) {
            let text = &html[region.start..region.end];
            match region.kind {
                Kind::Comment => {}
                Kind::Markup => {
                    markup(&mut found, text, region.start);
                    kit2.markup(&mut found, text, region.start);
                }
                Kind::Style => {
                    emoji(&mut found, text, region.start);
                    css(&mut found, text, region.start, false);
                    kit2.style(text);
                }
                Kind::Script => {
                    emoji(&mut found, text, region.start);
                    script(&mut found, text, region.start);
                    kit2.script(&mut found, text, region.start, declared_slots);
                }
            }
        }
        kit2.finish(&mut found);
    }
    let starts: Vec<usize> = std::iter::once(0).chain(html.bytes().enumerate().filter(|(_, b)| *b == b'\n').map(|(at, _)| at + 1)).collect();
    let mut issues: Vec<Issue> = found
        .kept
        .into_iter()
        .map(|(rule, offset, found)| Issue { rule, line: starts.partition_point(|start| *start <= offset.min(html.len())), found })
        .collect();
    issues.sort_by_key(|issue| issue.line);
    Linted { issues, total: found.total }
}

/// The problems as the agent is told them, or none.
pub fn report(linted: &Linted) -> Option<String> {
    if linted.total == 0 {
        return None;
    }
    let told: Vec<String> = linted
        .issues
        .iter()
        .take(TOLD_MOST)
        .map(|issue| {
            // A page empty or too large is wrong as a whole, not at a line.
            let whole = matches!(issue.rule, "empty" | "size");
            let at = if issue.line > 0 && !whole { format!("line {}", issue.line) } else { "the page".to_owned() };
            let found = if issue.found.is_empty() { String::new() } else { format!(" `{}`", issue.found) };
            format!("- {at} [{}]{found}: {}", issue.rule, fix_of(issue.rule))
        })
        .collect();
    let more = linted.total.saturating_sub(told.len());
    let mut text = format!(
        "the page was not published: {} lint problem{} (fix each and publish again; `sidebar_page_guide` has every rule)\n{}",
        linted.total,
        if linted.total == 1 { "" } else { "s" },
        told.join("\n")
    );
    if more > 0 {
        text.push_str(&format!("\n- and {more} more like these"));
    }
    Some(text)
}

/// What the scan found so far: every problem counted, the first few of
/// each rule kept with where they are.
#[derive(Default)]
struct Found {
    kept: Vec<(&'static str, usize, String)>,
    per_rule: std::collections::HashMap<&'static str, usize>,
    total: usize,
}

impl Found {
    /// A problem at a byte offset of the page: counted, and kept only while
    /// its rule has room.
    fn at(&mut self, rule: &'static str, offset: usize, found: &str) {
        self.total += 1;
        let n = self.per_rule.entry(rule).or_default();
        *n += 1;
        if *n > PER_RULE_MOST {
            return;
        }
        let found = found.split_whitespace().collect::<Vec<_>>().join(" ");
        let found = match found.char_indices().nth(60) {
            Some((cut, _)) => format!("{}…", &found[..cut]),
            None => found,
        };
        self.kept.push((rule, offset, found));
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Markup,
    Comment,
    Style,
    Script,
}

struct Region {
    kind: Kind,
    start: usize,
    end: usize,
}

/// Where `needle` (ASCII, lowercase) is in `hay` from `from`, any case.
fn find_ci(hay: &str, needle: &str, from: usize) -> Option<usize> {
    let hay = hay.as_bytes();
    let needle = needle.as_bytes();
    if needle.is_empty() || from >= hay.len() || hay.len() < needle.len() {
        return None;
    }
    (from..=hay.len().saturating_sub(needle.len())).find(|&i| hay[i..i + needle.len()].iter().zip(needle).all(|(h, n)| h.to_ascii_lowercase() == *n))
}

/// Where a comment whose body starts at `from` (just past `<!--`) ends, as
/// HTML ends it: an abrupt `<!-->` or `<!--->`, else the first `-->` or
/// `--!>`, else the end of the page.
fn comment_end(html: &str, from: usize) -> usize {
    let rest = &html[from..];
    if rest.starts_with('>') {
        return from + 1;
    }
    if rest.starts_with("->") {
        return from + 2;
    }
    let closed = rest.find("-->").map(|e| from + e + 3);
    let banged = rest.find("--!>").map(|e| from + e + 4);
    match (closed, banged) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => html.len(),
    }
}

/// Where a raw-text element's end tag (`</script`, `</style`) is from
/// `from`, as HTML finds it: the name whole, then whitespace, `/` or `>`
/// (`</scriptx>` ends nothing).
fn end_tag(html: &str, close: &str, from: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut at = from;
    while let Some(found) = find_ci(html, close, at) {
        match bytes.get(found + close.len()) {
            None => return Some(found),
            Some(b) if b.is_ascii_whitespace() || *b == b'/' || *b == b'>' => return Some(found),
            Some(_) => at = found + 1,
        }
    }
    None
}

/// The end of a tag that starts at `at` (`<`): just past its `>`, quotes
/// kept whole.
fn tag_end(html: &str, at: usize) -> usize {
    let bytes = html.as_bytes();
    let mut quote: Option<u8> = None;
    let mut i = at + 1;
    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return i + 1,
            None => {}
        }
        i += 1;
    }
    bytes.len()
}

/// The page split into markup, comments, and the inside of its `<style>`
/// and `<script>` elements.
fn regions(html: &str) -> Vec<Region> {
    let mut out = Vec::new();
    let bytes = html.as_bytes();
    let mut markup_from = 0;
    let mut i = 0;
    let push = |out: &mut Vec<Region>, kind, start, end| {
        if end > start {
            out.push(Region { kind, start, end });
        }
    };
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        if html[i..].starts_with("<!--") {
            push(&mut out, Kind::Markup, markup_from, i);
            let end = comment_end(html, i + 4);
            push(&mut out, Kind::Comment, i, end);
            markup_from = end;
            i = end;
            continue;
        }
        let rest = &bytes[i + 1..];
        let opens = |name: &str| {
            rest.len() > name.len() && rest[..name.len()].eq_ignore_ascii_case(name.as_bytes()) && !rest[name.len()].is_ascii_alphanumeric()
        };
        let element = if opens("script") {
            Some(("</script", Kind::Script))
        } else if opens("style") {
            Some(("</style", Kind::Style))
        } else {
            None
        };
        if let Some((close, kind)) = element {
            let open_end = tag_end(html, i);
            push(&mut out, Kind::Markup, markup_from, open_end);
            let body_end = end_tag(html, close, open_end).unwrap_or(bytes.len());
            push(&mut out, kind, open_end, body_end);
            markup_from = body_end;
            i = body_end.max(i + 1);
            continue;
        }
        i += 1;
    }
    push(&mut out, Kind::Markup, markup_from, bytes.len());
    out
}

/// Every emoji in `text`.
fn emoji(found: &mut Found, text: &str, base: usize) {
    for (at, c) in text.char_indices() {
        if is_emoji(c) && c != '\u{200D}' && c != '\u{FE0F}' {
            found.at("emoji", base + at, &c.to_string());
        }
    }
}

/// The attributes that load or go to a URL.
const URL_ATTRS: &[&str] = &["src", "href", "srcset", "action", "formaction", "poster", "data", "xlink:href", "background", "manifest", "ping"];
/// The attributes that paint a color (SVG's presentation attributes, old HTML's).
const COLOR_ATTRS: &[&str] = &["fill", "stroke", "stop-color", "flood-color", "lighting-color", "color", "bgcolor"];

/// The head of a URL as a browser reads it: what it starts with, without
/// leading spaces and control characters, with every tab and line break
/// inside taken out, `\` read as `/`, lowercase. Only its first few
/// characters: enough to tell its scheme, however long the URL.
fn url_head(url: &str) -> String {
    url.trim_start_matches(|c: char| c.is_whitespace() || c.is_control())
        .chars()
        .filter(|c| !matches!(*c, '\t' | '\n' | '\r'))
        .take(24)
        .map(|c| if c == '\\' { '/' } else { c.to_ascii_lowercase() })
        .collect()
}

/// Whether a URL is one a page would reach outside itself with.
fn external(url: &str) -> bool {
    let head = url_head(url);
    ["http:", "https:", "ws:", "wss:", "//", "ftp:"].iter().any(|p| head.starts_with(p))
}

/// Whether a URL runs script when followed.
fn script_url(url: &str) -> bool {
    let head = url_head(url);
    head.starts_with("javascript:") || head.starts_with("vbscript:")
}

/// HTML's character references in an attribute's value, decoded: numeric
/// (`&#35;`, `&#x23;`, with or without `;`) and the named ones that can
/// spell a scheme, a colour or a path.
fn html_unescape(value: &str) -> std::borrow::Cow<'_, str> {
    if !value.contains('&') {
        return std::borrow::Cow::Borrowed(value);
    }
    const NAMED: &[(&str, char)] = &[
        ("amp", '&'), ("lt", '<'), ("gt", '>'), ("quot", '"'), ("apos", '\''), ("colon", ':'), ("tab", '\t'), ("newline", '\n'), ("num", '#'),
        ("sol", '/'), ("bsol", '\\'), ("lpar", '('), ("rpar", ')'), ("period", '.'), ("comma", ','), ("semi", ';'), ("excl", '!'), ("quest", '?'),
        ("equals", '='), ("percnt", '%'), ("nbsp", '\u{a0}'),
    ];
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let mut taken = None;
        if let Some(num) = after.strip_prefix('#') {
            let (digits, radix) = match num.strip_prefix(['x', 'X']) {
                Some(hex) => (hex, 16),
                None => (num, 10),
            };
            let len = digits.bytes().take_while(|b| if radix == 16 { b.is_ascii_hexdigit() } else { b.is_ascii_digit() }).count();
            if len > 0 {
                let code = u32::from_str_radix(&digits[..len.min(8)], radix).ok().and_then(char::from_u32).unwrap_or('\u{fffd}');
                let used = 1 + (num.len() - digits.len()) + len;
                let used = if after[used..].starts_with(';') { used + 1 } else { used };
                taken = Some((code, used));
            }
        } else {
            let len = after.bytes().take_while(u8::is_ascii_alphanumeric).count();
            let name = after[..len].to_ascii_lowercase();
            if let Some((_, c)) = NAMED.iter().find(|(n, _)| *n == name) {
                let used = if after[len..].starts_with(';') { len + 1 } else { len };
                taken = Some((*c, used));
            }
        }
        match taken {
            Some((c, used)) => {
                out.push(c);
                rest = &after[used..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    std::borrow::Cow::Owned(out)
}

/// The markup between the page's styles and scripts: its tags and text.
fn markup(found: &mut Found, text: &str, base: usize) {
    emoji(found, text, base);
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' || i + 1 >= bytes.len() || !bytes[i + 1].is_ascii_alphabetic() {
            i += 1;
            continue;
        }
        let end = tag_end(text, i).min(bytes.len());
        tag(found, &text[i..end], base + i);
        i = end.max(i + 1);
    }
}

/// One start tag: its name and attributes, each value read as the browser
/// reads it (its character references decoded).
fn tag(found: &mut Found, tag: &str, base: usize) {
    let inner = tag.trim_start_matches('<').trim_end_matches('>').trim_end_matches('/');
    // A name ends at whitespace or `/`: `<script/src=…>` is a script.
    let name_end = inner.find(|c: char| c.is_whitespace() || c == '/').unwrap_or(inner.len());
    let name = inner[..name_end].to_ascii_lowercase();
    match name.as_str() {
        "h1" => found.at("h1", base, "<h1>"),
        "iframe" | "frame" | "frameset" | "object" | "embed" | "applet" | "portal" => found.at("embed", base, &format!("<{name}>")),
        "lineargradient" | "radialgradient" => found.at("gradient", base, &format!("<{}>", &inner[..name_end])),
        _ => {}
    }
    let attrs: Vec<(String, Option<std::borrow::Cow<'_, str>>, usize)> = attributes(&inner[name_end..], base + 1 + name_end)
        .into_iter()
        .map(|(attr, value, at)| (attr.to_ascii_lowercase(), value.map(html_unescape), at))
        .collect();
    let value_of = |wanted: &str| attrs.iter().find(|(attr, _, _)| attr == wanted).and_then(|(_, value, _)| value.as_deref());
    // A script from elsewhere, HTML's or SVG's: every script is inline.
    let script_from = name == "script" && ["src", "href", "xlink:href"].iter().any(|attr| value_of(attr).is_some());
    if script_from {
        found.at("script-src", base, snippet(tag, 0, 60));
    }
    // A stylesheet linked: the kit is the page's only one.
    let stylesheet = name == "link" && value_of("rel").is_some_and(|rel| rel.split_whitespace().any(|word| word.eq_ignore_ascii_case("stylesheet")));
    if stylesheet {
        found.at("stylesheet-link", base, snippet(tag, 0, 60));
    }
    // A page that sends itself elsewhere.
    if name == "meta" && value_of("http-equiv").is_some_and(|equiv| equiv.trim().to_ascii_lowercase().starts_with("refresh")) {
        found.at("external-url", base, "<meta http-equiv=\"refresh\">");
    }
    if name == "pill-icon" {
        let icon = value_of("name").unwrap_or_default().trim();
        if !pill_proto::SIDEBAR_PAGE_ICONS.contains(&icon) {
            found.at("icon", base, &format!("<pill-icon name=\"{icon}\">"));
        }
    }
    for (attr, value, at) in &attrs {
        let at = *at;
        if attr.len() > 2 && attr.starts_with("on") && attr[2..].bytes().all(|b| b.is_ascii_alphabetic()) {
            found.at("inline-handler", at, &format!("{attr}="));
        }
        let Some(value) = value.as_deref() else { continue };
        if script_url(value) {
            found.at("inline-handler", at, value);
        }
        if URL_ATTRS.contains(&attr.as_str()) && !script_from && !stylesheet {
            let urls: Vec<&str> = if attr == "srcset" { value.split(',').collect() } else { vec![value] };
            if urls.iter().any(|url| external(url)) {
                found.at("external-url", at, &format!("{attr}=\"{value}\""));
            }
        }
        if attr == "style" {
            css(found, value, at, true);
        }
        if COLOR_ATTRS.contains(&attr.as_str()) && color_in(value).is_some() {
            found.at("raw-color", at, &format!("{attr}=\"{value}\""));
        }
    }
}

/// A tag's attributes after its name: each name, its value when it has one
/// (quotes off), and the offset of its name.
fn attributes(text: &str, base: usize) -> Vec<(&str, Option<&str>, usize)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' && bytes[i] != b'/' {
            i += 1;
        }
        if i == start {
            i += 1;
            continue;
        }
        let name = &text[start..i];
        let mut j = i;
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b'=' {
            j += 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            let (value, next) = if j < bytes.len() && (bytes[j] == b'"' || bytes[j] == b'\'') {
                let q = bytes[j];
                let close = text[j + 1..].find(q as char).map_or(bytes.len(), |e| j + 1 + e);
                (&text[(j + 1).min(close)..close], (close + 1).min(bytes.len()))
            } else {
                let end = text[j..].find(|c: char| c.is_whitespace()).map_or(bytes.len(), |e| j + e);
                (&text[j..end], end)
            };
            out.push((name, Some(value), base + start));
            i = next;
        } else {
            out.push((name, None, base + start));
        }
    }
    out
}

/// Text with every CSS comment blanked, offsets kept.
fn without_css_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("/*") {
        out.push_str(&rest[..open]);
        let close = rest[open + 2..].find("*/").map_or(rest.len(), |c| open + 2 + c + 2);
        // Each character blanked to as many bytes as it took.
        for c in rest[open..close].chars() {
            if c == '\n' {
                out.push('\n');
            } else {
                out.extend(std::iter::repeat_n(' ', c.len_utf8()));
            }
        }
        rest = &rest[close..];
    }
    out.push_str(rest);
    out
}

/// At most `most` bytes of `text` from `at`, cut on characters' edges.
fn snippet(text: &str, at: usize, most: usize) -> &str {
    let mut start = at.min(text.len());
    while !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (start + most).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[start..end]
}

/// Text with what is inside quotes blanked, offsets kept.
fn without_strings(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut quote: Option<char> = None;
    for c in text.chars() {
        match quote {
            Some(q) if c == q => {
                quote = None;
                out.push(c);
            }
            Some(_) => out.extend(std::iter::repeat_n(' ', c.len_utf8())),
            None => {
                if c == '"' || c == '\'' {
                    quote = Some(c);
                }
                out.push(c);
            }
        }
    }
    out
}

/// The CSS named colors (and `currentcolor`'s kin are not among them).
const NAMED_COLORS: &[&str] = &[
    "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black", "blanchedalmond", "blue", "blueviolet", "brown", "burlywood",
    "cadetblue", "chartreuse", "chocolate", "coral", "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue", "darkcyan", "darkgoldenrod", "darkgray",
    "darkgreen", "darkgrey", "darkkhaki", "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred", "darksalmon", "darkseagreen",
    "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise", "darkviolet", "deeppink", "deepskyblue", "dimgray", "dimgrey", "dodgerblue",
    "firebrick", "floralwhite", "forestgreen", "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod", "gray", "green", "greenyellow", "grey",
    "honeydew", "hotpink", "indianred", "indigo", "ivory", "khaki", "lavender", "lavenderblush", "lawngreen", "lemonchiffon", "lightblue", "lightcoral",
    "lightcyan", "lightgoldenrodyellow", "lightgray", "lightgreen", "lightgrey", "lightpink", "lightsalmon", "lightseagreen", "lightskyblue",
    "lightslategray", "lightslategrey", "lightsteelblue", "lightyellow", "lime", "limegreen", "linen", "magenta", "maroon", "mediumaquamarine",
    "mediumblue", "mediumorchid", "mediumpurple", "mediumseagreen", "mediumslateblue", "mediumspringgreen", "mediumturquoise", "mediumvioletred",
    "midnightblue", "mintcream", "mistyrose", "moccasin", "navajowhite", "navy", "oldlace", "olive", "olivedrab", "orange", "orangered", "orchid",
    "palegoldenrod", "palegreen", "paleturquoise", "palevioletred", "papayawhip", "peachpuff", "peru", "pink", "plum", "powderblue", "purple",
    "rebeccapurple", "red", "rosybrown", "royalblue", "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell", "sienna", "silver", "skyblue",
    "slateblue", "slategray", "slategrey", "snow", "springgreen", "steelblue", "tan", "teal", "thistle", "tomato", "turquoise", "violet", "wheat",
    "white", "whitesmoke", "yellow", "yellowgreen",
];

/// The color functions that make a raw color.
const COLOR_FUNCTIONS: &[&str] = &["rgb(", "rgba(", "hsl(", "hsla(", "hwb(", "lab(", "lch(", "oklab(", "oklch(", "color("];

fn ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

/// The first raw color in a CSS value (strings already blanked): a hex
/// color, a color function, or a named color. Its offset in `value`.
fn color_in(value: &str) -> Option<(usize, String)> {
    let bytes = value.as_bytes();
    // A hex color: `#` and 3, 4, 6 or 8 hex digits, then no more of a name.
    for (at, _) in value.match_indices('#') {
        // `url(#id)` names an element of the page, not a color: told from
        // the few bytes before it, read in place.
        let mut back = at;
        while back > 0 && at - back < 4 && matches!(bytes[back - 1], b'"' | b'\'' | b' ') {
            back -= 1;
        }
        if back >= 4 && bytes[back - 4..back].eq_ignore_ascii_case(b"url(") {
            continue;
        }
        let digits = bytes[at + 1..].iter().take_while(|b| b.is_ascii_hexdigit()).count();
        let after = bytes.get(at + 1 + digits).copied();
        if [3, 4, 6, 8].contains(&digits) && !after.is_some_and(ident_byte) {
            return Some((at, value[at..at + 1 + digits].to_owned()));
        }
    }
    let lower = value.to_ascii_lowercase();
    for function in COLOR_FUNCTIONS {
        for (at, _) in lower.match_indices(function) {
            if at == 0 || !ident_byte(bytes[at - 1]) {
                return Some((at, function.trim_end_matches('(').to_owned() + "()"));
            }
        }
    }
    let mut start = None;
    for (i, b) in lower.bytes().chain(std::iter::once(b' ')).enumerate() {
        match (start, ident_byte(b)) {
            (None, true) => start = Some(i),
            (Some(s), false) => {
                let word = &lower[s..i];
                // Inside `var(--…)` a name is a token's, never a color.
                if !word.starts_with("--") && (NAMED_COLORS.contains(&word) || SYSTEM_COLORS.contains(&word) || word.starts_with("-apple-system-")) && !(s > 0 && bytes[s - 1] == b'.') {
                    return Some((s, word.to_owned()));
                }
                start = None;
            }
            _ => {}
        }
    }
    None
}

/// CSS's system colors, which paint with the operating system's own
/// accent and highlight (the orange leak the kit resets): never a page's.
const SYSTEM_COLORS: &[&str] = &[
    "accentcolor", "accentcolortext", "activetext", "buttonborder", "buttonface", "buttontext", "canvas", "canvastext", "field", "fieldtext", "graytext",
    "highlight", "highlighttext", "linktext", "mark", "marktext", "selecteditem", "selecteditemtext", "visitedtext",
    // WebKit's own, Apple's accent orange among them (and every
    // `-apple-system-…` color, matched by its prefix).
    "-webkit-focus-ring-color", "-webkit-link", "-webkit-activelink", "-webkit-text",
];

/// CSS's backslash escapes decoded (`\6f ` is `o`, `\i` is `i`), as a
/// browser reads them before it reads a property or a value.
fn css_unescape(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains('\\') {
        return std::borrow::Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let mut hex = String::new();
        while hex.len() < 6 && chars.peek().is_some_and(char::is_ascii_hexdigit) {
            hex.push(chars.next().unwrap_or_default());
        }
        if hex.is_empty() {
            match chars.next() {
                Some('\n') | None => {}
                Some(other) => out.push(other),
            }
            continue;
        }
        if chars.peek().is_some_and(|c| c.is_ascii_whitespace()) {
            chars.next();
        }
        out.push(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32).unwrap_or('\u{fffd}'));
    }
    std::borrow::Cow::Owned(out)
}

/// A property without its vendor's prefix: `-webkit-box-shadow` is
/// `box-shadow`.
fn unprefixed(prop: &str) -> &str {
    ["-webkit-", "-moz-", "-ms-", "-o-"].iter().find_map(|vendor| prop.strip_prefix(vendor)).unwrap_or(prop)
}

/// The properties whose values hold names, never colors.
const NAMES_NOT_COLORS: &[&str] = &[
    "content", "font-family", "font", "grid-template-areas", "grid-area", "grid-row", "grid-column", "animation", "animation-name", "transition",
    "transition-property", "will-change", "counter-reset", "counter-increment", "counter-set", "quotes", "list-style-type", "list-style", "view-transition-name",
    "container-name", "container", "anchor-name", "position-anchor", "font-feature-settings", "font-variation-settings",
];

/// Whether a radius value is the kit's: tokens, 0, 8px, 12px, 16px,
/// 9999px, 50%, or the words that inherit.
fn radius_ok(value: &str) -> bool {
    let value = value.trim().trim_end_matches("!important").trim().to_ascii_lowercase();
    value.split(|c: char| c.is_whitespace() || c == '/').filter(|w| !w.is_empty()).all(radius_word)
}

/// One word of a radius: a kit token, a literal of its scale, or a word
/// that inherits.
fn radius_word(word: &str) -> bool {
    matches!(
        word,
        "var(--u-r)" | "var(--u-r-s)" | "var(--u-r-pill)" | "0" | "0px" | "6px" | "8px" | "12px" | "16px" | "999px" | "9999px" | "50%" | "inherit" | "initial" | "unset" | "revert"
    )
}

/// Whether a font family is the kit's: a token, or one that inherits.
fn family_ok(value: &str) -> bool {
    let value = value.trim().trim_end_matches("!important").trim();
    value.starts_with("var(") || matches!(value, "inherit" | "initial" | "unset" | "revert")
}

/// A stylesheet, or a `style` attribute (`inline`: its declarations alone).
fn css(found: &mut Found, text: &str, base: usize, inline: bool) {
    // Escapes decoded first, as the browser reads them: a property or a
    // value spelled with them is the same property or value.
    let text = css_unescape(&without_css_comments(text)).into_owned();
    let lower = text.to_ascii_lowercase();
    for (at, _) in lower.match_indices("@font-face") {
        found.at("font", base + at, "@font-face");
    }
    for (at, _) in lower.match_indices("@import") {
        found.at("external-url", base + at, snippet(&text, at, 60));
    }
    for (at, _) in lower.match_indices("url(") {
        let inside = text[at + 4..].trim_start().trim_start_matches(['"', '\'']);
        if external(inside) {
            found.at("external-url", base + at, snippet(&text, at, 60));
        }
    }
    // `image-set()` names its images in strings, no `url()` needed.
    for (at, _) in lower.match_indices("image-set(") {
        let open = at + "image-set(".len();
        let close = lower[open..].find(')').map_or(lower.len(), |c| open + c).min(open + 2048);
        let mut inside = snippet(&text, open, close - open);
        while let Some(q) = inside.find(['"', '\'']) {
            let quote = inside.as_bytes()[q] as char;
            let rest = &inside[q + 1..];
            let end = rest.find(quote).unwrap_or(rest.len());
            if external(&rest[..end]) {
                found.at("external-url", base + at, snippet(&text, at, 60));
                break;
            }
            inside = &rest[(end + 1).min(rest.len())..];
        }
    }
    for gradient in ["linear-gradient(", "radial-gradient(", "conic-gradient("] {
        for (at, _) in lower.match_indices(gradient) {
            found.at("gradient", base + at, gradient.trim_end_matches('('));
        }
    }
    for (at, _) in lower.match_indices("drop-shadow(") {
        found.at("shadow", base + at, "drop-shadow()");
    }
    for (at, written) in viewport_heights(&lower) {
        found.at("viewport-height", base + at, written);
    }
    // Each declaration: a run between `{`, `}` and `;` that a `;`, a `}`
    // or the end closes (a run a `{` closes is a selector or an at-rule).
    let bare = without_strings(&text);
    let bytes = bare.as_bytes();
    let mut start = 0;
    for (i, b) in bytes.iter().copied().chain(std::iter::once(b';')).enumerate() {
        if !matches!(b, b'{' | b'}' | b';') {
            continue;
        }
        let run = &bare[start..i.min(bare.len())];
        let declares = b != b'{' || inline;
        if declares {
            if let Some(colon) = run.find(':') {
                let prop = run[..colon].trim().to_ascii_lowercase();
                let value_at = start + colon + 1;
                let value = &run[colon + 1..];
                if !prop.is_empty() && !prop.starts_with('@') && prop.bytes().all(ident_byte) {
                    // The kit's own tokens are the host's to set.
                    if let Some(token) = prop.strip_prefix("--u-") {
                        let rule = match token {
                            "r" | "r-s" | "r-pill" => "radius",
                            "sans" | "mono" | "fs" | "fs-input" => "font",
                            _ => "raw-color",
                        };
                        found.at(rule, base + value_at, &format!("{prop}: {}", snippet(&text, value_at, 40).trim()));
                    }
                    declaration(found, &prop, value, &text[value_at..(value_at + value.len()).min(text.len())], base + value_at);
                }
            }
        }
        start = i + 1;
    }
}

/// Every full viewport height in lowercase text: a number of 100 or more
/// (`100`, `100.0`, `100.00`, `120`) right before `vh`, `dvh`, `svh` or
/// `lvh`, a word of its own. Each with its offset and as written. One pass.
fn viewport_heights(lower: &str) -> Vec<(usize, &str)> {
    let bytes = lower.as_bytes();
    let mut out = Vec::new();
    for (at, _) in lower.match_indices("vh") {
        if bytes.get(at + 2).is_some_and(|b| ident_byte(*b)) {
            continue;
        }
        let unit_at = if at > 0 && matches!(bytes[at - 1], b'd' | b's' | b'l') { at - 1 } else { at };
        let mut start = unit_at;
        while start > 0 && unit_at - start < 24 && (bytes[start - 1].is_ascii_digit() || bytes[start - 1] == b'.') {
            start -= 1;
        }
        if start == unit_at || (start > 0 && (ident_byte(bytes[start - 1]) || bytes[start - 1].is_ascii_digit() || bytes[start - 1] == b'.')) {
            continue;
        }
        if lower[start..unit_at].parse::<f64>().is_ok_and(|n| n >= 100.0) {
            out.push((start, &lower[start..at + 2]));
        }
    }
    out
}

/// One CSS declaration: its property, its value with strings blanked, and
/// as written.
fn declaration(found: &mut Found, prop: &str, value: &str, written: &str, at: usize) {
    let prop = unprefixed(prop);
    let trimmed = value.trim().trim_end_matches("!important").trim().to_ascii_lowercase();
    match prop {
        "box-shadow" | "text-shadow" if trimmed != "none" => found.at("shadow", at, &format!("{prop}: {}", written.trim())),
        "position" if trimmed == "fixed" => found.at("position-fixed", at, "position: fixed"),
        "font-family" if !family_ok(&trimmed) => found.at("font", at, &format!("font-family: {}", written.trim())),
        "font" if !trimmed.contains("var(") && !family_ok(&trimmed) => found.at("font", at, &format!("font: {}", written.trim())),
        _ => {}
    }
    let radius = prop == "border-radius" || (prop.starts_with("border-") && prop.ends_with("-radius"));
    if radius && !radius_ok(&trimmed) {
        found.at("radius", at, &format!("{prop}: {}", written.trim()));
    }
    // A custom property's value is checked as any other: a page defines no
    // colors of its own.
    if !NAMES_NOT_COLORS.contains(&prop) {
        if let Some((offset, color)) = color_in(value) {
            found.at("raw-color", at + offset, &color);
        }
    }
}

/// Whether the name at `at` (`len` bytes) in a script is the global one: a
/// word of its own (no part of a longer name), reached bare or through the
/// global object (`window.`, `globalThis.`, `self.`, `top.`, `parent.`,
/// `frames.`, `document.`), never as another object's property.
fn global_name(bytes: &[u8], at: usize, len: usize) -> bool {
    let ident = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'$';
    if bytes.get(at + len).is_some_and(|b| ident(*b)) {
        return false;
    }
    if at == 0 {
        return true;
    }
    let mut i = at;
    while i > 0 && bytes[i - 1].is_ascii_whitespace() {
        i -= 1;
    }
    if i == at && ident(bytes[at - 1]) {
        return false;
    }
    if i == 0 || bytes[i - 1] != b'.' {
        return true;
    }
    // Through an object: only the global one.
    let mut j = i - 1;
    while j > 0 && bytes[j - 1].is_ascii_whitespace() {
        j -= 1;
    }
    let end = j;
    while j > 0 && ident(bytes[j - 1]) {
        j -= 1;
    }
    let object = &bytes[j..end];
    let held = j > 0 && bytes[j - 1] == b'.';
    !held && [&b"window"[..], b"globalThis", b"self", b"top", b"parent", b"frames", b"document"].contains(&object)
}

/// The words before a URL in a script that load or call it.
const LOADS: &[&str] = &["fetch", "websocket", "eventsource", "sendbeacon", "xmlhttprequest", ".open(", "import(", "importscripts", "src", "href", "url(", "action", "location", "srcset"];

/// The properties a color literal in a script paints with.
const PAINTS: &[&str] = &["color", "fill", "stroke", "background", "fillstyle", "strokestyle", "bordercolor", "outlinecolor"];

/// The string literals of a script: each one's text and offset (inside its quotes).
fn literals(text: &str) -> Vec<(usize, &str)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' || b == b'\'' || b == b'`' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j] != b {
                if bytes[j] == b'\\' {
                    j += 1;
                }
                if b != b'`' && bytes[j.min(bytes.len() - 1)] == b'\n' {
                    break;
                }
                j += 1;
            }
            let end = j.min(bytes.len());
            if text.is_char_boundary(i + 1) && text.is_char_boundary(end) {
                out.push((i + 1, &text[i + 1..end]));
            }
            i = end + 1;
            continue;
        }
        i += 1;
    }
    out
}

/// The text just before an offset on its line, lowercase, at most `most`
/// bytes back.
fn before(text: &str, at: usize, most: usize) -> String {
    let mut from = at.saturating_sub(most);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    let line = text[from..at].rsplit('\n').next().unwrap_or_default();
    line.to_ascii_lowercase()
}

/// A script: what it runs, loads and paints.
fn script(found: &mut Found, text: &str, base: usize) {
    let bytes = text.as_bytes();
    let lower = text.to_ascii_lowercase();
    // `eval` itself, however reached (`eval(`, `(0, eval)(`, `window.eval`),
    // and the `Function` constructor, with `new` or without.
    for (at, _) in text.match_indices("eval") {
        if global_name(bytes, at, 4) {
            found.at("eval", base + at, "eval");
        }
    }
    for (at, _) in text.match_indices("Function") {
        if global_name(bytes, at, "Function".len()) && text[at + "Function".len()..].trim_start().starts_with('(') {
            found.at("eval", base + at, "Function(");
        }
    }
    for gradient in ["createlineargradient(", "createradialgradient(", "createconicgradient(", "linear-gradient(", "radial-gradient(", "conic-gradient("] {
        for (at, _) in lower.match_indices(gradient) {
            found.at("gradient", base + at, gradient.trim_end_matches('('));
        }
    }
    for shadow in ["boxshadow", "textshadow", "box-shadow", "text-shadow"] {
        for (at, _) in lower.match_indices(shadow) {
            let rest = lower[at + shadow.len()..].trim_start().trim_start_matches(['=', ':']).trim_start().trim_start_matches(['"', '\'', '`']);
            if !rest.starts_with("none") {
                found.at("shadow", base + at, shadow);
            }
        }
    }
    for shadow in ["shadowblur", "shadowcolor", "drop-shadow("] {
        for (at, _) in lower.match_indices(shadow) {
            found.at("shadow", base + at, shadow);
        }
    }
    for (at, written) in viewport_heights(&lower) {
        found.at("viewport-height", base + at, written);
    }
    // A page that sends itself elsewhere, or loads itself again: the
    // global `location` (or `window.`, `document.`, `self.` one) set, a
    // part of it that navigates set, or told to reload, assign or replace.
    for (at, _) in text.match_indices("location") {
        if !global_name(bytes, at, "location".len()) {
            continue;
        }
        let rest = text[at + "location".len()..].trim_start();
        let assigned = |rest: &str| rest.starts_with('=') && !rest.starts_with("==") && !rest.starts_with("=>");
        if assigned(rest) {
            found.at("external-url", base + at, "location =");
            continue;
        }
        let Some(member) = rest.strip_prefix('.') else { continue };
        let member = member.trim_start();
        let len = member.bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'$').count();
        let (name, after) = (&member[..len], member[len..].trim_start());
        let moves = match name {
            "href" | "search" | "pathname" | "host" | "hostname" | "port" | "protocol" => assigned(after),
            "reload" | "assign" | "replace" => after.starts_with('('),
            _ => false,
        };
        if moves {
            found.at("external-url", base + at, &format!("location.{name}"));
        }
    }
    for (at, written) in clipboard_api(text) {
        found.at("clipboard-api", base + at, written);
    }
    for (at, _) in lower.match_indices("createelement(") {
        let rest = lower[at + "createelement(".len()..].trim_start().trim_start_matches(['"', '\'', '`']);
        if rest.starts_with("h1") && !rest[2..].starts_with(|c: char| c.is_ascii_alphanumeric()) {
            found.at("h1", base + at, "createElement('h1')");
        }
    }
    for (at, literal) in literals(text) {
        let value = literal.trim();
        let lower_value = value.to_ascii_lowercase();
        // A URL the script loads or calls.
        if external(value) && LOADS.iter().any(|word| before(text, at, 80).contains(word)) {
            found.at("external-url", base + at, value);
        }
        // CSS the script writes, as a page's own.
        if lower_value.contains("position") && lower_value.contains("fixed") && (lower_value.contains("position:fixed") || lower_value.contains("position: fixed")) {
            found.at("position-fixed", base + at, value);
        }
        if lower_value == "fixed" && before(text, at, 30).contains("position") {
            found.at("position-fixed", base + at, "position = 'fixed'");
        }
        if lower_value.starts_with("<h1") {
            found.at("h1", base + at, "<h1>");
        }
        if lower_value.contains("@font-face") {
            found.at("font", base + at, "@font-face");
        }
        // A color literal: one that is a color whole, or one a paint
        // property is set to.
        let whole = value.starts_with('#') && color_in(value).is_some_and(|(o, c)| o == 0 && c.len() == value.len());
        let function = COLOR_FUNCTIONS.iter().any(|f| lower_value.starts_with(f));
        let named = NAMED_COLORS.contains(&lower_value.as_str()) && PAINTS.iter().any(|p| before(text, at, 40).replace(['-', '_'], "").contains(p));
        if whole || function || named {
            found.at("raw-color", base + at, value);
        }
        // A radius the script sets.
        if before(text, at, 30).replace('-', "").contains("borderradius") && !radius_ok(&lower_value) {
            found.at("radius", base + at, value);
        }
        if before(text, at, 30).replace('-', "").contains("fontfamily") && !family_ok(&lower_value) {
            found.at("font", base + at, value);
        }
    }
}

/// `navigator.clipboard`'s own methods reached through `navigator`
/// (`window.navigator` too, with `?.` or not): where each starts, and as
/// written. The app's `CLIPBOARD_API` reads the same.
fn clipboard_api(text: &str) -> Vec<(usize, &str)> {
    let ident = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'$';
    // `?.` or `.`, with any space around it: what follows it.
    let dot = |rest: &str| -> Option<usize> {
        let trimmed = rest.trim_start();
        let after = trimmed.strip_prefix('?').unwrap_or(trimmed);
        let after = after.strip_prefix('.')?;
        Some(rest.len() - after.trim_start().len())
    };
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    for (at, _) in text.match_indices("navigator") {
        if at > 0 && ident(bytes[at - 1]) {
            continue;
        }
        let mut i = at + "navigator".len();
        let Some(step) = dot(&text[i..]) else { continue };
        i += step;
        if !text[i..].starts_with("clipboard") {
            continue;
        }
        i += "clipboard".len();
        let Some(step) = dot(&text[i..]) else { continue };
        i += step;
        let len = text[i..].bytes().take_while(|b| ident(*b)).count();
        if matches!(&text[i..i + len], "writeText" | "readText" | "write" | "read") {
            out.push((at, &text[at..i + len]));
        }
    }
    out
}

/// A script with its comments blanked and, unless `keep_strings`, what is
/// inside its string literals (`'…'`, `"…"`, `` `…` ``, escapes read)
/// blanked too: the same length, every line break kept, so an offset in
/// it is the same offset in the script. The app's `blankJs` reads alike.
fn blank_js(text: &str, keep_strings: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let blank = |out: &mut String, c: char| {
        if c == '\n' {
            out.push('\n');
        } else {
            out.extend(std::iter::repeat_n(' ', c.len_utf8()));
        }
    };
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '/' if chars.peek() == Some(&'/') => {
                blank(&mut out, c);
                while let Some(&next) = chars.peek() {
                    if next == '\n' {
                        break;
                    }
                    blank(&mut out, next);
                    chars.next();
                }
            }
            '/' if chars.peek() == Some(&'*') => {
                blank(&mut out, c);
                // The `*` that opens it never closes it: `/*/` is still open.
                if let Some(open) = chars.next() {
                    blank(&mut out, open);
                }
                let mut star = false;
                for next in chars.by_ref() {
                    blank(&mut out, next);
                    if star && next == '/' {
                        break;
                    }
                    star = next == '*';
                }
            }
            '"' | '\'' | '`' => {
                out.push(c);
                while let Some(next) = chars.next() {
                    if next == c {
                        out.push(next);
                        break;
                    }
                    if next == '\n' && c != '`' {
                        out.push('\n');
                        break;
                    }
                    if keep_strings {
                        out.push(next);
                    } else {
                        blank(&mut out, next);
                    }
                    if next == '\\' {
                        if let Some(escaped) = chars.next() {
                            if keep_strings && escaped != '\n' {
                                out.push(escaped);
                            } else {
                                blank(&mut out, escaped);
                            }
                        }
                    }
                }
            }
            _ => out.push(c),
        }
    }
    out
}

fn js_ident(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

/// The member a script reaches after `at` (`.name` or `?.name`, spaces
/// round the dot): its name and where it ends.
fn member_after(code: &str, at: usize) -> Option<(&str, usize)> {
    let bytes = code.as_bytes();
    let mut i = at;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if bytes.get(i) == Some(&b'?') && bytes.get(i + 1) == Some(&b'.') {
        i += 1;
    }
    if bytes.get(i) != Some(&b'.') {
        return None;
    }
    i += 1;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let start = i;
    if !bytes.get(i).is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_' || *b == b'$') {
        return None;
    }
    while i < bytes.len() && js_ident(bytes[i]) {
        i += 1;
    }
    Some((&code[start..i], i))
}

/// The object a name at `at` is reached through (`object.name` or
/// `object?.name`, spaces round the dot): the object's name and where it
/// starts. None: the name stands bare.
fn object_before(code: &str, at: usize) -> Option<(&str, usize)> {
    let bytes = code.as_bytes();
    let mut i = at;
    while i > 0 && bytes[i - 1].is_ascii_whitespace() {
        i -= 1;
    }
    if i == 0 || bytes[i - 1] != b'.' {
        return None;
    }
    i -= 1;
    if i > 0 && bytes[i - 1] == b'?' {
        i -= 1;
    }
    while i > 0 && bytes[i - 1].is_ascii_whitespace() {
        i -= 1;
    }
    let end = i;
    while i > 0 && js_ident(bytes[i - 1]) {
        i -= 1;
    }
    Some((&code[i..end], i))
}

/// Whether a name at `at` is the global window's own: bare, or reached
/// through `window`, `self` or `globalThis` standing bare.
fn through_global(code: &str, at: usize) -> bool {
    match object_before(code, at) {
        None => true,
        Some((through, start)) => matches!(through, "window" | "self" | "globalThis") && object_before(code, start).is_none(),
    }
}

/// The string literal a call at `open` (its `(`) is handed first, as
/// written in the script: none when its first argument is no plain literal.
fn first_literal(raw: &str, code: &str, from: usize) -> Option<String> {
    let bytes = code.as_bytes();
    let mut i = from;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if bytes.get(i) != Some(&b'(') {
        return None;
    }
    i += 1;
    let raw_bytes = raw.as_bytes();
    while i < raw_bytes.len() && raw_bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let quote = *raw_bytes.get(i).filter(|b| matches!(b, b'"' | b'\'' | b'`'))?;
    let close = raw[i + 1..].find(quote as char)? + i + 1;
    let literal = &raw[i + 1..close];
    if literal.contains('\\') || literal.contains('\n') || literal.contains("${") {
        return None;
    }
    Some(literal.to_owned())
}

/// A slot's name as the record holds one: `^[a-z][a-z0-9_]{0,31}$`.
fn slot_name(name: &str) -> bool {
    pill_proto::sidebar_page_slot(name).is_ok()
}

/// A run of CSS declarations that draws a dot: a `width` and a `height` of
/// 12px or less, and a round `border-radius`.
fn dot_style(declarations: &str) -> bool {
    let small = |value: &str| {
        let Some(number) = value.strip_suffix("px") else { return false };
        let fine = number.bytes().next().is_some_and(|b| b.is_ascii_digit()) && number.bytes().all(|b| b.is_ascii_digit() || b == b'.') && number.matches('.').count() <= 1;
        fine && number.parse::<f64>().is_ok_and(|n| n > 0.0 && n <= 12.0)
    };
    let (mut width, mut height, mut round) = (false, false, false);
    for declaration in declarations.split(';') {
        let Some((prop, value)) = declaration.split_once(':') else { continue };
        let prop = prop.trim().to_ascii_lowercase();
        let value = value.trim().to_ascii_lowercase();
        let value = value.trim_end_matches("!important").trim();
        match prop.as_str() {
            "width" => width = small(value),
            "height" => height = small(value),
            "border-radius" => round = matches!(value, "50%" | "999px" | "9999px"),
            _ => {}
        }
    }
    width && height && round
}

/// An open `<button>` or `<a href>`: whether it is named by its attributes,
/// by what is in it, and whether an icon is in it.
struct Control {
    name: &'static str,
    at: usize,
    labelled: bool,
    named: bool,
    icon: bool,
}

/// A `<span>`, `<i>` or `<div>` that may be a dot: decided once what
/// follows it is read and the page's own classes are known.
struct DotTag {
    name: String,
    at: usize,
    classes: Vec<String>,
    inline: bool,
    hidden: bool,
    empty: bool,
}

/// What Kit 2's rules gather as the page is read, told once it is all read
/// ([`Kit2::finish`]): a label `for` an input may come after it, a page's
/// own dot class after the dot, a Move control after what drags.
#[derive(Default)]
struct Kit2 {
    controls: Vec<Control>,
    label_depth: usize,
    label_for: std::collections::HashSet<String>,
    inputs: Vec<(usize, String, String)>,
    pending_dot: Option<DotTag>,
    dots: Vec<DotTag>,
    dot_classes: std::collections::HashSet<String>,
    draggables: Vec<usize>,
    move_control: bool,
    dragstarts: Vec<usize>,
    keydown: bool,
}

/// One thing in the markup, in order: a start tag, an end tag, or text.
enum Event<'a> {
    Start { name: String, attrs: Vec<(String, Option<std::borrow::Cow<'a, str>>)>, at: usize },
    End { name: String },
    Text { blank: bool },
}

impl Kit2 {
    /// A markup region: its tags and text, in order.
    fn markup(&mut self, found: &mut Found, text: &str, base: usize) {
        let bytes = text.as_bytes();
        let mut i = 0;
        let mut text_from = 0;
        while i < bytes.len() {
            if bytes[i] != b'<' {
                i += 1;
                continue;
            }
            let next = bytes.get(i + 1).copied();
            let end = match next {
                Some(b) if b.is_ascii_alphabetic() => {
                    self.text(found, &text[text_from..i]);
                    let end = tag_end(text, i).min(bytes.len());
                    let inner = text[i..end].trim_start_matches('<').trim_end_matches('>').trim_end_matches('/');
                    let name_end = inner.find(|c: char| c.is_whitespace() || c == '/').unwrap_or(inner.len());
                    let name = inner[..name_end].to_ascii_lowercase();
                    let attrs = attributes(&inner[name_end..], 0).into_iter().map(|(attr, value, _)| (attr.to_ascii_lowercase(), value.map(html_unescape))).collect();
                    self.event(found, Event::Start { name, attrs, at: base + i });
                    end
                }
                Some(b'/') if bytes.get(i + 2).is_some_and(u8::is_ascii_alphabetic) => {
                    self.text(found, &text[text_from..i]);
                    let end = text[i..].find('>').map_or(bytes.len(), |e| i + e + 1);
                    let name_end = text[i + 2..end].find(|c: char| c.is_whitespace() || c == '/' || c == '>').map_or(end, |e| i + 2 + e);
                    self.event(found, Event::End { name: text[i + 2..name_end].to_ascii_lowercase() });
                    end
                }
                Some(b'!' | b'?') => {
                    self.text(found, &text[text_from..i]);
                    text[i..].find('>').map_or(bytes.len(), |e| i + e + 1)
                }
                _ => {
                    i += 1;
                    continue;
                }
            };
            i = end.max(i + 1);
            text_from = i.min(bytes.len());
        }
        self.text(found, &text[text_from..]);
    }

    fn text(&mut self, found: &mut Found, text: &str) {
        if !text.is_empty() {
            let blank = html_unescape(text).trim().is_empty();
            self.event(found, Event::Text { blank });
        }
    }

    fn settle_dot(&mut self, empty: bool) {
        if let Some(mut dot) = self.pending_dot.take() {
            dot.empty = empty;
            if dot.empty || dot.hidden {
                self.dots.push(dot);
            }
        }
    }

    /// A control closed (or the page ended): told if it is an icon alone
    /// with no name; what names it names the one round it too.
    fn close_control(&mut self, found: &mut Found) {
        let Some(control) = self.controls.pop() else { return };
        if control.icon && !control.named && !control.labelled {
            found.at("unlabelled-control", control.at, &format!("<{}>", control.name));
        }
        if let Some(outer) = self.controls.last_mut() {
            outer.named |= control.named;
            outer.icon |= control.icon;
        }
    }

    fn event(&mut self, found: &mut Found, event: Event<'_>) {
        match &event {
            Event::Text { blank: true } => return,
            Event::End { name } if self.pending_dot.as_ref().is_some_and(|dot| &dot.name == name) => self.settle_dot(true),
            _ => self.settle_dot(false),
        }
        match event {
            Event::Text { .. } => {
                if let Some(control) = self.controls.last_mut() {
                    control.named = true;
                }
            }
            Event::End { name } => {
                if name == "label" {
                    self.label_depth = self.label_depth.saturating_sub(1);
                } else if self.controls.last().is_some_and(|control| control.name == name) {
                    self.close_control(found);
                }
            }
            Event::Start { name, attrs, at } => {
                let value = |wanted: &str| attrs.iter().find(|(attr, _)| attr == wanted).map(|(_, value)| value.as_deref().unwrap_or_default());
                let said = |wanted: &str| value(wanted).is_some_and(|v| !v.trim().is_empty());
                if let Some(control) = self.controls.last_mut() {
                    if name == "svg" || name == "pill-icon" {
                        control.icon = true;
                    }
                    // A name inside it names it: `aria-label`, `alt` or
                    // `aria-labelledby` on anything, a kit icon's `label`
                    // (its `aria-label`), an SVG's `title`.
                    let inner_name = said("aria-label") || said("alt") || said("aria-labelledby") || (name == "pill-icon" && said("label")) || (name == "svg" && said("title"));
                    if inner_name {
                        control.named = true;
                    }
                }
                if name == "label" {
                    self.label_depth += 1;
                    if let Some(target) = value("for").map(str::trim).filter(|t| !t.is_empty()) {
                        self.label_for.insert(target.to_owned());
                    }
                }
                let labelled = said("aria-label") || said("aria-labelledby") || said("title");
                if name == "button" || (name == "a" && value("href").is_some()) {
                    let name = if name == "button" { "button" } else { "a" };
                    self.controls.push(Control { name, at, labelled, named: false, icon: false });
                }
                let field = match name.as_str() {
                    "input" => !matches!(value("type").unwrap_or_default().trim().to_ascii_lowercase().as_str(), "hidden" | "submit" | "button" | "reset"),
                    "select" | "textarea" => true,
                    _ => false,
                };
                if field && !labelled && !said("placeholder") && self.label_depth == 0 {
                    self.inputs.push((at, name.clone(), value("id").unwrap_or_default().trim().to_owned()));
                }
                // A dot, said by its class or attribute; else perhaps one by
                // how it is drawn.
                let classes: Vec<String> = value("class").unwrap_or_default().split_whitespace().map(str::to_owned).collect();
                let dot_named = classes.iter().any(|class| {
                    let class = class.to_ascii_lowercase();
                    ["status-dot", "dot-indicator", "state-dot"].iter().any(|dot| class.contains(dot))
                });
                if dot_named || value("data-dot").is_some() {
                    found.at("status-dot", at, &format!("<{name}>"));
                } else if matches!(name.as_str(), "span" | "i" | "div") {
                    let inline = value("style").is_some_and(dot_style);
                    let hidden = value("aria-hidden").is_some_and(|v| v.trim().eq_ignore_ascii_case("true"));
                    if inline || !classes.is_empty() {
                        self.pending_dot = Some(DotTag { name: name.clone(), at, classes, inline, hidden, empty: false });
                    }
                }
                if value("draggable").is_some_and(|v| v.trim().eq_ignore_ascii_case("true")) && !said("aria-keyshortcuts") {
                    self.draggables.push(at);
                }
                let moves = value("aria-label").is_some_and(|label| {
                    label.split(|c: char| !c.is_ascii_alphabetic()).any(|word| {
                        let word = word.to_ascii_lowercase();
                        word.starts_with("move") || word.starts_with("reorder")
                    })
                });
                if moves || value("data-move").is_some() {
                    self.move_control = true;
                }
            }
        }
    }

    /// A style block: the page's own classes that draw a dot (a rule whose
    /// selectors are each one class alone).
    fn style(&mut self, text: &str) {
        let css = without_css_comments(text);
        let bytes = css.as_bytes();
        let mut selector_from = 0;
        for (i, b) in bytes.iter().enumerate() {
            match b {
                b'{' => {
                    let body_end = css[i + 1..].find(['{', '}']).map(|e| i + 1 + e);
                    if let Some(end) = body_end.filter(|end| bytes[*end] == b'}') {
                        if dot_style(&css[i + 1..end]) {
                            for selector in css[selector_from..i].split(',') {
                                let selector = selector.trim();
                                let Some(class) = selector.strip_prefix('.') else { continue };
                                let simple = class.bytes().next().is_some_and(|b| b.is_ascii_alphabetic() || b == b'_' || b == b'-')
                                    && class.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
                                if simple {
                                    self.dot_classes.insert(class.to_owned());
                                }
                            }
                        }
                    }
                    selector_from = i + 1;
                }
                b'}' | b';' => selector_from = i + 1,
                _ => {}
            }
        }
    }

    /// A script: what of `window.pill` it reaches, its ports, its ways out
    /// of the frame, and how it drags.
    fn script(&mut self, found: &mut Found, raw: &str, base: usize, declared_slots: Option<&[&str]>) {
        let code = blank_js(raw, false);
        let bytes = code.as_bytes();
        for (at, _) in code.match_indices("pill") {
            // The global `pill`: bare, or `window.pill`, `self.pill`,
            // `globalThis.pill`; never another object's.
            if (at > 0 && js_ident(bytes[at - 1])) || !through_global(&code, at) {
                continue;
            }
            if bytes.get(at + 4).is_some_and(|b| js_ident(*b)) {
                continue;
            }
            let Some((member, end)) = member_after(&code, at + 4) else { continue };
            let Some((_, inner)) = KIT_API.iter().find(|(name, _)| *name == member) else {
                found.at("kit-api", base + at, &format!("pill.{member}"));
                continue;
            };
            if member == "menu" {
                self.move_control = true;
            }
            if member == "call" {
                if let Some(tool) = first_literal(raw, &code, end) {
                    if PORT_ESCAPES.iter().any(|escape| tool.starts_with(escape)) {
                        found.at("port-escape", base + at, &format!("pill.call(\"{tool}\")"));
                    }
                }
                continue;
            }
            if inner.is_empty() {
                continue;
            }
            let Some((method, end)) = member_after(&code, end) else { continue };
            if !inner.contains(&method) {
                found.at("kit-api", base + at, &format!("pill.{member}.{method}"));
                continue;
            }
            if member == "contract" {
                if let Some(slot) = first_literal(raw, &code, end) {
                    let declared = declared_slots.is_none_or(|slots| slots.contains(&slot.as_str()));
                    if !slot_name(&slot) || !declared {
                        found.at("undeclared-port", base + at, &format!("pill.contract.{method}(\"{slot}\")"));
                    }
                }
            }
        }
        // Out of the frame: `parent` or `top` told to post, or the top
        // window reached.
        for (at, _) in code.match_indices("postMessage") {
            if bytes.get(at + "postMessage".len()).is_some_and(|b| js_ident(*b)) {
                continue;
            }
            let Some((object, start)) = object_before(&code, at) else { continue };
            let escapes = match object {
                "parent" => through_global(&code, start),
                "top" => object_before(&code, start).is_none(),
                _ => false,
            };
            if escapes {
                found.at("port-escape", base + start, &format!("{object}.postMessage"));
            }
        }
        for (at, _) in code.match_indices("top") {
            if (at > 0 && js_ident(bytes[at - 1])) || bytes.get(at + 3).is_some_and(|b| js_ident(*b)) {
                continue;
            }
            if let Some((through, start)) = object_before(&code, at) {
                if matches!(through, "window" | "self" | "globalThis") && object_before(&code, start).is_none() {
                    found.at("port-escape", base + at, &format!("{through}.top"));
                }
            }
        }
        let lower = blank_js(raw, true).to_ascii_lowercase();
        if lower.contains("keydown") {
            self.keydown = true;
        }
        for (at, _) in lower.match_indices("dragstart") {
            self.dragstarts.push(base + at);
        }
    }

    /// The page read whole: what waited on the rest of it is told.
    fn finish(&mut self, found: &mut Found) {
        self.settle_dot(false);
        while !self.controls.is_empty() {
            self.close_control(found);
        }
        for (at, name, id) in std::mem::take(&mut self.inputs) {
            if id.is_empty() || !self.label_for.contains(&id) {
                found.at("unlabelled-control", at, &format!("<{name}>"));
            }
        }
        for dot in std::mem::take(&mut self.dots) {
            if dot.inline || dot.classes.iter().any(|class| self.dot_classes.contains(class)) {
                found.at("status-dot", dot.at, &format!("<{}>", dot.name));
            }
        }
        if !self.move_control {
            for at in std::mem::take(&mut self.draggables) {
                found.at("drag-only", at, "draggable=\"true\"");
            }
        }
        if !self.keydown {
            for at in std::mem::take(&mut self.dragstarts) {
                found.at("drag-only", at, "dragstart");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(html: &str) -> Vec<&'static str> {
        lint(html).into_iter().map(|issue| issue.rule).collect()
    }

    /// A page as the guide says to write one passes whole.
    const GOOD: &str = r##"<!doctype html>
<html><head><meta charset="utf-8">
<style>
  .u-page { padding: var(--u-gutter); color: var(--u-text); background: transparent; }
  .board { display: grid; gap: 12px; border-radius: var(--u-r); }
  .card { border: 1px solid var(--u-rule); border-radius: 8px; }
  .tag { border-radius: 6px; } .pill { border-radius: 999px; }
  .pill { border-radius: 9999px; font-family: var(--u-mono); }
  .avatar { border-radius: 50%; color: currentColor; box-shadow: none; }
  #add { min-height: 0; }
  h2 { font: inherit; }
</style></head>
<body><main class="u-page">
  <h2>Release board</h2>
  <!-- A comment may say 100vh, #fff, <h1> and an emoji 🚀. -->
  <a href="#open">Open</a>
  <img src="data:image/png;base64,iVBORw0KGgo=" alt="">
  <svg viewBox="0 0 10 10"><path d="M0 0L10 10" stroke="currentColor" fill="none"/></svg>
  <pill-icon name="kanban"></pill-icon>
  <link rel="icon" href="data:image/png;base64,iVBORw0KGgo=">
  <button class="u-btn" data-action="refresh">Refresh</button>
</main>
<script>
  const rows = await pill.call('item.list', {});
  document.querySelector('button').addEventListener('click', () => pill.route.set({ tab: 'prs' }));
  const link = 'https://github.com/pill-tech/pill/pull/1';
  el.style.borderRadius = '12px';
  el.style.position = 'sticky';
  status === 'red' ? 1 : 0;
</script>
</body></html>"##;

    #[test]
    fn a_page_built_with_the_kit_passes() {
        assert_eq!(lint(GOOD), vec![], "{:?}", report(&check(GOOD)));
        assert_eq!(report(&Linted::default()), None);
    }

    #[test]
    fn every_rule_refuses_what_it_names() {
        let cases: &[(&str, &str)] = &[
            ("<style>.a { color: #ff0000; }</style>", "raw-color"),
            ("<style>.a { background: rgb(0, 0, 0); }</style>", "raw-color"),
            ("<style>.a { border-color: hsla(0, 0%, 0%, .5); }</style>", "raw-color"),
            ("<style>.a { color: red; }</style>", "raw-color"),
            ("<style>:root { --brand: #e8590c; }</style>", "raw-color"),
            ("<div style=\"color: white\">x</div>", "raw-color"),
            ("<svg><rect fill=\"#fff\"/></svg>", "raw-color"),
            ("<script>ctx.fillStyle = '#333';</script>", "raw-color"),
            ("<script>el.style.color = 'orange';</script>", "raw-color"),
            ("<style>.a { box-shadow: 0 1px 2px var(--u-line); }</style>", "shadow"),
            ("<script>el.style.boxShadow = '0 0 4px';</script>", "shadow"),
            ("<script>ctx.shadowBlur = 4;</script>", "shadow"),
            ("<style>.a { background: linear-gradient(var(--a), var(--b)); }</style>", "gradient"),
            ("<style>.a { background-image: radial-gradient(circle, var(--a), var(--b)); }</style>", "gradient"),
            ("<script>const g = ctx.createLinearGradient(0, 0, 1, 1);</script>", "gradient"),
            ("<style>.a { border-radius: 4px; }</style>", "radius"),
            ("<style>.a { border-radius: 10px 24px; }</style>", "radius"),
            ("<style>.a { border-radius: var(--my-radius); }</style>", "radius"),
            ("<style>.a { border-top-left-radius: 4px; }</style>", "radius"),
            ("<script>el.style.borderRadius = '3px';</script>", "radius"),
            ("<style>@font-face { font-family: X; src: url(data:font/woff2;base64,AA); }</style>", "font"),
            ("<style>body { font-family: Inter, sans-serif; }</style>", "font"),
            ("<p>Shipped \u{1F680}</p>", "emoji"),
            ("<button title=\"Done \u{2705}\">x</button>", "emoji"),
            ("<script>toast('Saved \u{1F389}');</script>", "emoji"),
            ("<h1>Release board</h1>", "h1"),
            ("<H1 class=\"x\">Release board</H1>", "h1"),
            ("<script>document.createElement('h1');</script>", "h1"),
            ("<style>.bar { position: fixed; bottom: 0; }</style>", "position-fixed"),
            ("<script>el.style.position = 'fixed';</script>", "position-fixed"),
            ("<style>.a { min-height: 100vh; }</style>", "viewport-height"),
            ("<div style=\"height:100dvh\"></div>", "viewport-height"),
            ("<button onclick=\"go()\">Go</button>", "inline-handler"),
            ("<img src=\"data:,\" onerror=\"x()\">", "inline-handler"),
            ("<a href=\"javascript:void(0)\">x</a>", "inline-handler"),
            ("<script>eval('1+1');</script>", "eval"),
            ("<script>const f = new Function('a', 'return a');</script>", "eval"),
            ("<script src=\"https://cdn.example.com/lib.js\"></script>", "script-src"),
            ("<script src=\"app.js\"></script>", "script-src"),
            ("<svg><script href=\"data:text/javascript,1\"/></svg>", "script-src"),
            ("<link rel=\"stylesheet\" href=\"https://fonts.example.com/css\">", "stylesheet-link"),
            ("<link rel=\"preload stylesheet\" href=\"kit.css\">", "stylesheet-link"),
            ("<link rel=\"icon\" href=\"https://example.com/favicon.ico\">", "external-url"),
            ("<iframe src=\"data:text/html,x\"></iframe>", "embed"),
            ("<object data=\"data:,x\"></object>", "embed"),
            ("<pill-icon name=\"rocket\"></pill-icon>", "icon"),
            ("<meta http-equiv=\"refresh\" content=\"0;url=https://example.com\">", "external-url"),
            ("<script>location.reload();</script>", "external-url"),
            ("<script>window.location.href = '/x';</script>", "external-url"),
            ("<script>location.assign(next);</script>", "external-url"),
            ("<svg><defs><linearGradient id=\"g\"></linearGradient></defs></svg>", "gradient"),
            ("<style>.a { color: var(--u-text, #333); }</style>", "raw-color"),
            ("<svg><rect fill=#fff /></svg>", "raw-color"),
            ("<img src=\"//cdn.example.com/a.png\">", "external-url"),
            ("<img srcset=\"a.png 1x, https://x.example/b.png 2x\">", "external-url"),
            ("<style>.a { background: url(https://example.com/a.png); }</style>", "external-url"),
            ("<style>@import url(data:text/css,a);</style>", "external-url"),
            ("<script>fetch('https://api.example.com/x');</script>", "external-url"),
            ("<script>const ws = new WebSocket(\"wss://example.com/live\");</script>", "external-url"),
            ("<script>xhr.open('GET', 'http://example.com/a');</script>", "external-url"),
            ("<script>img.src = `https://example.com/a.png`;</script>", "external-url"),
            ("<script>navigator.clipboard.writeText(url);</script>", "clipboard-api"),
            ("<script>await window.navigator.clipboard.readText();</script>", "clipboard-api"),
            ("<script>navigator.clipboard?.writeText(url).catch(() => {});</script>", "clipboard-api"),
            ("<script>navigator . clipboard\n  .write([item]);</script>", "clipboard-api"),
            ("", "empty"),
        ];
        let huge = format!("<main>{}</main>", "x".repeat(pill_proto::SIDEBAR_PAGE_BUNDLE_MOST));
        assert_eq!(rules(&huge), vec!["size"]);
        // Every rule a page can break is one of the canonical twenty-five.
        for (_, rule) in cases {
            assert!(RULES.contains(rule), "{rule}");
        }
        assert_eq!(RULES.len(), 25);
        for rule in RULES {
            assert_ne!(fix_of(rule), fix_of("no-such-rule"), "{rule} says its own fix");
        }
        for (html, rule) in cases {
            let found = rules(html);
            assert!(found.contains(rule), "{html}: wanted {rule}, found {found:?}");
        }
    }

    #[test]
    fn what_only_looks_like_a_problem_passes() {
        for html in [
            // An id selector that reads as hex, and a fragment link.
            "<style>#add { min-height: 0; } #face .x { gap: 8px; }</style><a href=\"#cafe\">x</a>",
            // Names that are colors, where they are names.
            "<style>.a { grid-template-areas: \"red blue\"; animation-name: orange; content: 'white'; }</style>",
            // A token named for a color.
            "<style>.a { color: var(--u-red-ink); }</style>",
            // A displayed URL, a method call named eval, a word with eval in it.
            "<script>const url = 'https://example.com'; obj.eval(1); retrieval(2); medieval(3);</script>",
            // Relative and data URLs.
            "<img src=\"./a.png\"><img src=\"data:image/svg+xml,%3Csvg%3E\"><style>.a{background:url('data:image/png;base64,AA')}</style>",
            // Radii the kit allows, and a shadow that is none.
            "<style>.a{border-radius:0}.b{border-radius:16px 16px 0 0}.c{border-radius:var(--u-r-s) 8px}.d{text-shadow:none}.e{border-radius:var(--u-r-pill)}</style>",
            // Text that names things.
            "<p>Set position to fixed in the config; height 100 vh; #123 issues.</p>",
            // An `on` word that is no handler attribute.
            "<input name=\"one\" aria-label=\"One\" data-on=\"x\" content=\"onboarding\">",
            // The SDK's own copy, a clipboard of the page's own, and the API named in text.
            "<script>pill.clipboard.write(url); myNavigator.clipboard.writeText(1); navigator.clipboardy.writeText(2); navigator.clipboard.writeTextual(3);</script><p>navigator.clipboard.writeText is refused</p>",
        ] {
            assert_eq!(rules(html), Vec::<&str>::new(), "{html}");
        }
    }

    #[test]
    fn problems_say_their_line_and_how_to_fix_them() {
        let html = "<!doctype html>\n<style>\n.a { color: #fff; }\n</style>\n<h1>Title</h1>\n";
        let issues = lint(html);
        assert_eq!(issues.iter().map(|i| (i.rule, i.line)).collect::<Vec<_>>(), vec![("raw-color", 3), ("h1", 5)]);
        let told = report(&check(html)).unwrap();
        assert!(told.starts_with("the page was not published: 2 lint problems"), "{told}");
        assert!(told.contains("line 3 [raw-color] `#fff`: use the kit's color tokens"), "{told}");
        assert!(told.contains("line 5 [h1]"), "{told}");
        // Many of one kind are told five at a time, and counted.
        let many: String = (0..12).map(|n| format!("<p style=\"color:#00000{}\">x</p>\n", n % 10)).collect();
        let linted = check(&many);
        assert_eq!((linted.issues.len(), linted.total), (5, 12), "five kept, every one counted");
        let told = report(&linted).unwrap();
        assert_eq!(told.matches("[raw-color]").count(), 5, "{told}");
        assert!(told.contains("and 7 more"), "{told}");
        // A page empty or too large is told as a whole.
        for whole in [String::new(), format!("<main>{}</main>", "x".repeat(pill_proto::SIDEBAR_PAGE_BUNDLE_MOST))] {
            let told = report(&check(&whole)).unwrap();
            assert!(told.contains("- the page [") && !told.contains("line 1"), "{}", &told[..told.len().min(300)]);
        }
    }

    /// Review 1's tokenizer differentials (#9044 P2-1): each one is caught.
    #[test]
    fn what_the_browser_reads_another_way_is_still_caught() {
        let cases: &[(&str, &str)] = &[
            // Tag names end at `/` too.
            ("<script/src=\"https://cdn.example.com/x.js\"></script>", "script-src"),
            ("<iframe/srcdoc=\"x\"></iframe>", "embed"),
            ("<h1/class=x>Title</h1>", "h1"),
            ("<img/src=https://cdn.example.com/a.png>", "external-url"),
            ("<button/onclick=\"go()\">Go</button>", "inline-handler"),
            ("<meta/http-equiv=refresh content=\"0;url=https://example.com\">", "external-url"),
            // Comments end as HTML ends them; raw text ends only at its own end tag.
            ("<!--><h1>Title</h1>", "h1"),
            ("<!---><h1>Title</h1>", "h1"),
            ("<!-- x --!><h1>Title</h1>", "h1"),
            ("<script>let s = '</scriptx>'; eval('1');</script>", "eval"),
            // CSS escapes are read through.
            ("<style>.a { pos\\ition: fixed; }</style>", "position-fixed"),
            ("<style>.a { box-shad\\ow: 0 0 2px var(--u-rule); }</style>", "shadow"),
            ("<style>.a { col\\or: orange; }</style>", "raw-color"),
            ("<style>.a { border-rad\\ius: 3px; }</style>", "radius"),
            ("<style>.a { color: \\6f range; }</style>", "raw-color"),
            // Character references and URL whitespace are read through.
            ("<svg><rect fill=\"&#35;f80\"/></svg>", "raw-color"),
            ("<meta http-equiv=\"&#114;efresh\" content=\"0\">", "external-url"),
            ("<a href=\"java&#115;cript:go()\">x</a>", "inline-handler"),
            ("<a href=\"java\tscript:go()\">x</a>", "inline-handler"),
            ("<img src=\"ht\ntps://example.com/a.png\">", "external-url"),
            ("<img src=\"\\\\cdn.example.com\\a.png\">", "external-url"),
            ("<style>.a { background-image: image-set(\"https://example.com/a.png\" 1x); }</style>", "external-url"),
            // System colors, vendor prefixes, the kit's own tokens.
            ("<style>.a { color: AccentColor; }</style>", "raw-color"),
            ("<style>.a { background: Highlight; }</style>", "raw-color"),
            ("<style>.a { color: LinkText; outline-color: Mark; }</style>", "raw-color"),
            ("<style>.a { -webkit-border-radius: 3px; }</style>", "radius"),
            ("<style>.a { -webkit-box-shadow: 0 1px 2px var(--u-rule); }</style>", "shadow"),
            ("<style>:root { --u-r: 3px; }</style>", "radius"),
            ("<style>:root { --u-sans: Papyrus; }</style>", "font"),
            // Script reaching eval, Function or location another way.
            ("<script>window.eval('1');</script>", "eval"),
            ("<script>(0, eval)('1');</script>", "eval"),
            ("<script>Function('return 1')();</script>", "eval"),
            ("<script>location = 'https://example.com';</script>", "external-url"),
            ("<script>location.search = '?x';</script>", "external-url"),
            // Review 2: Apple WebKit's own colors, and a viewport height
            // written with decimals.
            ("<style>.a { color: -apple-system-orange; }</style>", "raw-color"),
            ("<style>.a { outline-color: -webkit-focus-ring-color; }</style>", "raw-color"),
            ("<style>a { color: -webkit-link; }</style>", "raw-color"),
            ("<style>.a { min-height: 100.0vh; }</style>", "viewport-height"),
            ("<div style=\"height:100.00dvh\"></div>", "viewport-height"),
            ("<style>.a { height: 120svh; }</style>", "viewport-height"),
            ("<script>el.style.height = '100.0lvh';</script>", "viewport-height"),
        ];
        for (html, rule) in cases {
            let found = rules(html);
            assert!(found.contains(rule), "{html}: wanted {rule}, found {found:?}");
        }
        // And what reads alike but is not those passes.
        for html in [
            "<script>obj.location = 2; x.eval(3); const f = Function.prototype; if (a == b) {} const go = (a) => a;</script>",
            "<script>location.hash = 'top';</script>",
            "<style>.a { color: var(--u-text); } .b { container-type: inline-size; }</style>",
            "<style>.a { max-height: 50vh; min-height: 99.5dvh; }</style>",
        ] {
            assert_eq!(rules(html), Vec::<&str>::new(), "{html}");
        }
    }

    /// The fixtures the app's linter reads too
    /// (`client/app/test/fixtures/sidebar-pages-lint.json`): the same rule
    /// ids in the same order, each Kit 2 case found under its rule at
    /// exactly the app's line and nowhere else, and each Kit 2 negative
    /// clean of Kit 2's rules.
    #[test]
    fn kit2_fixtures_are_found_at_the_same_lines() {
        let fixtures: serde_json::Value = serde_json::from_str(include_str!("../../../client/app/test/fixtures/sidebar-pages-lint.json")).unwrap();
        let ids: Vec<&str> = fixtures["rules"].as_array().unwrap().iter().map(|rule| rule.as_str().unwrap()).collect();
        assert_eq!(ids, RULES, "the shared fixtures name the same ids, in order");
        let kit2 = &RULES[19..];
        assert_eq!(kit2, ["kit-api", "undeclared-port", "port-escape", "unlabelled-control", "status-dot", "drag-only"]);
        let slots_of = |case: &serde_json::Value| -> Option<Vec<String>> { case["declaredSlots"].as_array().map(|slots| slots.iter().map(|slot| slot.as_str().unwrap().to_owned()).collect()) };
        let lint_case = |case: &serde_json::Value| {
            let slots = slots_of(case);
            let slots: Option<Vec<&str>> = slots.as_ref().map(|slots| slots.iter().map(String::as_str).collect());
            check_with_slots(case["html"].as_str().unwrap(), slots.as_deref())
        };
        let cases = fixtures["kit2"].as_array().unwrap();
        for rule in kit2 {
            assert!(cases.iter().filter(|case| case["rule"] == *rule).count() >= 2, "two fixtures for {rule}");
        }
        for case in cases {
            let rule = case["rule"].as_str().unwrap();
            let linted = lint_case(case);
            let lines: Vec<usize> = linted.issues.iter().filter(|issue| issue.rule == rule).map(|issue| issue.line).collect();
            assert_eq!(lines, vec![case["line"].as_u64().unwrap() as usize], "{}: {:?}", case["name"], linted.issues);
            assert!(report(&linted).unwrap().contains(fix_of(rule)), "{}", case["name"]);
        }
        for case in fixtures["kit2_ok"].as_array().unwrap() {
            let linted = lint_case(case);
            let kit2_found: Vec<&Issue> = linted.issues.iter().filter(|issue| kit2.contains(&issue.rule)).collect();
            assert!(kit2_found.is_empty(), "{}: {kit2_found:?}", case["name"]);
        }
        // The page the guide's kit is built on passes Kit 2's rules too, and
        // so does every good fixture.
        for case in fixtures["ok"].as_array().unwrap() {
            let linted = check(case["html"].as_str().unwrap());
            assert!(linted.issues.iter().all(|issue| !kit2.contains(&issue.rule)), "{}: {:?}", case["name"], linted.issues);
        }
    }

    #[test]
    fn kit2_rules_keep_five_of_a_rule_and_tell_thirty_in_all() {
        let calls: String = (0..12).map(|n| format!("pill.nothing{n}();\n")).collect();
        let linted = check(&format!("<main class=\"u-page\"><h2>A</h2></main><script>\n{calls}pill.ready();\n</script>"));
        assert_eq!((linted.issues.len(), linted.total), (5, 12), "five kept, every one counted");
        assert!(linted.issues.iter().all(|issue| issue.rule == "kit-api"));
        assert!(report(&linted).unwrap().contains("and 7 more"));
        // Every Kit 2 rule at once, many times over: at most 5 of each kept,
        // at most 30 told.
        let row = "<button><svg></svg></button><input><span class=\"status-dot\"></span><li draggable=\"true\">x</li>\n";
        let script = "pill.fetch(); pill.contract.call('Bad', 'list'); parent.postMessage(1, '*');\n";
        let html = format!("<main class=\"u-page\">{}</main><script>{}</script>", row.repeat(20), script.repeat(20));
        let linted = check(&html);
        for rule in &RULES[19..] {
            let kept = linted.issues.iter().filter(|issue| issue.rule == *rule).count();
            assert!(kept <= PER_RULE_MOST, "{rule}: {kept}");
        }
        let told = report(&linted).unwrap();
        assert!(told.lines().filter(|line| line.starts_with("- line")).count() <= TOLD_MOST, "{told}");
        assert_eq!(linted.total, 20 * 7, "{told}");
        // Slots: a literal's syntax alone, or the declared slots too.
        let page = |call: &str| format!("<main class=\"u-page\"><h2>A</h2></main><script>pill.ready(); {call}</script>");
        let ports = |html: &str, slots: Option<&[&str]>| check_with_slots(html, slots).issues.iter().filter(|issue| issue.rule == "undeclared-port").count();
        assert_eq!(ports(&page("pill.contract.call('', 'list');"), None), 1);
        assert_eq!(ports(&page(&format!("pill.contract.call('{}', 'list');", "a".repeat(33))), None), 1);
        assert_eq!(ports(&page("pill.contract.call('ledger', 'list');"), Some(&["limits"][..])), 1);
        assert_eq!(ports(&page("pill.contract.call('ledger', 'list');"), Some(&["ledger"][..])), 0);
        assert_eq!(ports(&page("pill.contract.call(`led${x}`, 'list');"), Some(&["ledger"][..])), 0, "a template with a hole is no literal");
        assert_eq!(check(&page("pill.contract.call('ledger', 'list');")), check_with_slots(&page("pill.contract.call('ledger', 'list');"), None));
    }

    /// Review 1's worst cases (#9044 P1-3), each 2 MiB or near it: linear
    /// now, so each is done in a moment even in a test build.
    #[test]
    fn a_two_mebibyte_page_is_linted_in_linear_time() {
        let most = pill_proto::SIDEBAR_PAGE_BUNDLE_MOST - 64;
        let cases: Vec<(&str, String)> = vec![
            ("h1 x 500k", "<h1>".repeat(most / 4)),
            ("hash runs", format!("<style>a{{--x:{}}}</style>", "#g".repeat((most - 32) / 2))),
            ("url( x 500k", format!("<style>a{{b:{}}}</style>", "url(".repeat((most - 32) / 4))),
            ("50k inline colors", (0..50_000).map(|_| "<p style=\"color:#ccc\">x</p>\n").collect::<String>()),
            // Kit 2's (Review 1 m4): controls left open, icon buttons, the
            // SDK reached through itself, contract calls and drags.
            ("unclosed icon buttons", "<button><svg>".repeat(most / 13)),
            ("icon buttons", "<button><svg></svg></button>\n".repeat(most / 30)),
            ("pill.pill.pill", format!("<script>{}</script>", "pill.".repeat((most - 32) / 5))),
            ("contract calls", format!("<script>{}</script>", "pill.contract.call('x',".repeat((most - 32) / 23))),
            ("drags and dots", "<div draggable=\"true\" class=\"d\"></div><span data-dot></span>\n".repeat(most / 61)),
        ];
        for (what, html) in &cases {
            assert!(html.len() <= pill_proto::SIDEBAR_PAGE_BUNDLE_MOST, "{what}: {}", html.len());
            let started = std::time::Instant::now();
            let linted = check(html);
            let took = started.elapsed();
            eprintln!("{what}: {} bytes, {} problems, {took:?}", html.len(), linted.total);
            assert!(linted.issues.len() <= PER_RULE_MOST * RULES.len());
            assert!(took < std::time::Duration::from_secs(10), "{what} took {took:?}");
        }
    }

    #[test]
    fn a_large_page_is_linted_in_one_pass() {
        let body: String = (0..20_000).map(|n| format!("<div class=\"u-row\" data-n=\"{n}\">Row {n}</div>\n")).collect();
        let html = format!("<style>.u-row{{padding:8px}}</style>{body}<script>pill.ready();</script>");
        assert!(html.len() > 500_000);
        let started = std::time::Instant::now();
        assert_eq!(lint(&html), vec![]);
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
    }
}
