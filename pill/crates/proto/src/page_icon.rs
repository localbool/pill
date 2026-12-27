//! A View's own icon, beside the curated stroke icon every page names
//! ([`crate::SIDEBAR_PAGE_ICONS`]): a brand's mark, a picture the hub
//! keeps, or a small SVG read against a strict allowlist.
//!
//! The curated icon is always there too (`SidebarPage::icon`), so an app or
//! a hub from before this, or one that knows no such brand, still draws the
//! page with an icon.
//!
//! An SVG is never kept as sent. [`page_icon_svg`] reads it as data and
//! writes it again from what it read: the root, and the geometric shapes
//! alone, each attribute named and its value checked. So what the record
//! holds has no script, style, link, image, `foreignObject`, event handler,
//! entity, comment or `url(...)` in it, whatever was sent. The rules are the
//! app's own (`client/app/src/settings/integrations/iconParse.ts`), which
//! reads the kept text again before it draws it, as shapes and never as
//! HTML; what passes here passes there.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// An SVG icon's text is smaller than this, in bytes, as sent and as kept:
/// the app refuses one of this size or over (`PLUGIN_ICON_MOST`).
pub const PAGE_ICON_SVG_MOST: usize = 8 * 1024;
/// The longest brand slug, in characters.
pub const PAGE_ICON_BRAND_MOST: usize = 48;

/// The brands with a mark that no built-in integration carries.
///
/// The other brands are the built-in integrations' own, by their folder
/// (`plugins/integrations/<slug>/icon.svg`): the hub adds those from the
/// manifests it is built with, so a new integration's mark needs no change
/// here. Each of these is a file of `client/app/brand-icons/`, and none is
/// an integration's; tests hold the three alike.
pub const PAGE_ICON_BRAND_EXTRAS: &[&str] = &[
    "anthropic", "apple", "discord", "gmail", "google", "instagram", "kubernetes", "linkedin", "npm", "openai", "postgres", "python", "reddit", "redis", "rust", "tiktok", "twilio", "whatsapp", "x",
    "youtube",
];

/// A page's own icon, as the record keeps it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SidebarPageCustomIcon {
    /// A brand's mark, by its slug (`github`, `x`).
    Brand { brand: String },
    /// A picture the hub keeps (`sha256:<hex>`).
    Picture { at: String },
    /// An SVG, as [`page_icon_svg`] wrote it.
    Svg { svg: String },
}

/// A page's own icon, as it is sent: beats `icon` where it is drawn.
///
/// Its schema is one flat object, not one for each kind: every agent's tools
/// carry it, and a kind sent without its field is refused by name anyway.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SidebarPageCustomIconInput {
    /// A brand's mark: `github`, `x`, `slack`.
    Brand { brand: String },
    /// A picture the hub keeps (`picture_upload`'s `at`).
    Picture { at: String },
    /// An SVG under 8 KiB: shapes and paints alone.
    Svg { svg: String },
    /// An SVG, PNG, JPEG, GIF or WebP file in your folder.
    File { path: String },
    /// Back to `icon`.
    None,
}

impl JsonSchema for SidebarPageCustomIconInput {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        std::borrow::Cow::Borrowed("SidebarPageCustomIconInput")
    }
    fn inline_schema() -> bool {
        true
    }
    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({
            "type": "object",
            "properties": {
                "kind": { "type": "string", "enum": ["brand", "file", "svg", "picture", "none"] },
                "brand": { "type": "string" },
                "path": { "type": "string" },
                "svg": { "type": "string" },
                "at": { "type": "string" }
            },
            "required": ["kind"]
        })
    }
}

impl SidebarPageCustomIconInput {
    /// The icon to keep (none: back to the page's `icon`), checked as far as
    /// the record can: a brand's slug and a picture's address by their
    /// shape, an SVG whole. Which brands there are, and which pictures are
    /// kept, the hub checks before the record is told; a `file` is the
    /// hub's to read, so one still here was never read.
    pub fn resolved(&self) -> Result<Option<SidebarPageCustomIcon>, String> {
        Ok(match self {
            SidebarPageCustomIconInput::Brand { brand } => Some(SidebarPageCustomIcon::Brand { brand: page_icon_brand(brand)? }),
            SidebarPageCustomIconInput::Picture { at } => {
                let at = at.trim();
                if !crate::sidebar_page_blob(at) {
                    return Err("a `picture` icon names a picture the hub keeps: `at` is `sha256:` and 64 hex digits (`picture_upload` answers it), or send the file itself (`kind: \"file\"`)".into());
                }
                Some(SidebarPageCustomIcon::Picture { at: at.to_owned() })
            }
            SidebarPageCustomIconInput::Svg { svg } => Some(SidebarPageCustomIcon::Svg { svg: page_icon_svg(svg)? }),
            SidebarPageCustomIconInput::File { .. } => return Err("an icon's `file` is read by the hub from a thread's own folder, never the record: send it through the hub".into()),
            SidebarPageCustomIconInput::None => None,
        })
    }
}

/// A brand's slug, checked by its shape: lowercase letters and digits, words
/// joined by single `-`, at most 48 characters.
pub fn page_icon_brand(text: &str) -> Result<String, String> {
    let brand = text.trim();
    let fine = !brand.is_empty() && brand.len() <= PAGE_ICON_BRAND_MOST && brand.split('-').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()));
    if fine {
        Ok(brand.to_owned())
    } else {
        Err("a brand icon is named by its slug (`github`, `x`, `google-workspace`): lowercase letters and digits, words joined by `-`".into())
    }
}

/// What an attribute's value is held to.
#[derive(Clone, Copy)]
enum Rule {
    Number,
    Paint,
    Cap,
    Join,
    FillRule,
    Points,
    Path,
    Transform,
    /// A root's `width` or `height`: a number, in pixels or none.
    Size,
    /// The SVG namespace, and no other.
    Namespace,
    /// Four numbers, the last two above 0.
    ViewBox,
}

/// A mark's own look, on the root, a group or a shape.
fn present(name: &str) -> Option<Rule> {
    Some(match name {
        "fill" | "stroke" => Rule::Paint,
        "stroke-width" | "stroke-miterlimit" | "opacity" | "fill-opacity" | "stroke-opacity" => Rule::Number,
        "stroke-linecap" => Rule::Cap,
        "stroke-linejoin" => Rule::Join,
        "fill-rule" | "clip-rule" => Rule::FillRule,
        _ => return None,
    })
}

/// A shape's geometry, by its name; none for anything that is not a shape.
fn geometry(tag: &str, name: &str) -> Option<Rule> {
    let numbers: &[&str] = match tag {
        "path" => return (name == "d").then_some(Rule::Path),
        "polyline" | "polygon" => return (name == "points").then_some(Rule::Points),
        "rect" => &["x", "y", "width", "height", "rx", "ry"],
        "circle" => &["cx", "cy", "r"],
        "ellipse" => &["cx", "cy", "rx", "ry"],
        "line" => &["x1", "y1", "x2", "y2"],
        _ => return None,
    };
    numbers.contains(&name).then_some(Rule::Number)
}

const SHAPES: [&str; 7] = ["path", "rect", "circle", "line", "polyline", "polygon", "ellipse"];

/// What a tag may carry, and what each value is held to.
fn rule_of(tag: &str, name: &str) -> Option<Rule> {
    match tag {
        "svg" => match name {
            "xmlns" => Some(Rule::Namespace),
            "viewBox" => Some(Rule::ViewBox),
            "width" | "height" => Some(Rule::Size),
            _ => present(name),
        },
        // A group's opacity fades it as one picture; folded into its shapes
        // each would fade alone, so a group carries none.
        "g" => match name {
            "transform" => Some(Rule::Transform),
            "opacity" | "fill-opacity" | "stroke-opacity" => None,
            _ => present(name),
        },
        _ if name == "transform" => Some(Rule::Transform),
        _ => geometry(tag, name).or_else(|| present(name)),
    }
}

/// Whether an attribute draws nothing, so is dropped where it stands.
fn inert(tag: &str, name: &str) -> bool {
    matches!(name, "id" | "class" | "version" | "xmlns:xlink" | "xml:space" | "baseProfile")
        || (tag == "svg" && matches!(name, "x" | "y"))
        || name.strip_prefix("data-").is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
}

/// `-?` digits with a point, or none, and an exponent, or none.
fn is_number(text: &str) -> bool {
    let rest = text.strip_prefix('-').unwrap_or(text);
    let (mantissa, exponent) = match rest.find(['e', 'E']) {
        Some(at) => (&rest[..at], Some(&rest[at + 1..])),
        None => (rest, None),
    };
    let digits = |text: &str| text.bytes().all(|b| b.is_ascii_digit());
    let mantissa_ok = match mantissa.split_once('.') {
        Some((whole, part)) => digits(whole) && digits(part) && !(whole.is_empty() && part.is_empty()),
        None => !mantissa.is_empty() && digits(mantissa),
    };
    let exponent_ok = exponent.is_none_or(|text| {
        let text = text.strip_prefix(['+', '-']).unwrap_or(text);
        !text.is_empty() && digits(text)
    });
    mantissa_ok && exponent_ok
}

/// One of the paints an icon may hold, as the app says it: none, the text's
/// colour, or a colour as hex or numeric `rgb()`/`rgba()`.
fn paint(text: &str) -> Option<String> {
    if text.eq_ignore_ascii_case("currentcolor") {
        return Some("currentColor".into());
    }
    if text.eq_ignore_ascii_case("none") || text.eq_ignore_ascii_case("transparent") {
        return Some("none".into());
    }
    if let Some(hex) = text.strip_prefix('#') {
        return (matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| text.to_owned());
    }
    let inner = text.strip_prefix("rgba(").or_else(|| text.strip_prefix("rgb("))?.strip_suffix(')')?;
    let parts: Vec<&str> = inner.split(',').map(|part| part.trim_matches(is_space)).collect();
    let channel = |part: &str| (1..=3).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit());
    let alpha = |part: &str| {
        part == "0" || part == "1" || part.strip_prefix('0').unwrap_or(part).strip_prefix('.').is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
    };
    let fine = matches!(parts.len(), 3 | 4) && parts[..3].iter().all(|part| channel(part)) && parts.get(3).is_none_or(|part| alpha(part));
    fine.then(|| text.to_owned())
}

/// `rotate(...)`, `translate(...)`, `scale(...)` and `matrix(...)`, one or
/// more, each of one to six plain numbers (digits with one point at most, no
/// exponent).
fn is_transform(text: &str) -> bool {
    let mut rest = text.trim_matches(is_space);
    if rest.is_empty() {
        return false;
    }
    while !rest.is_empty() {
        let Some(open) = ["rotate(", "translate(", "scale(", "matrix("].iter().find_map(|name| rest.strip_prefix(name)) else { return false };
        let Some((inner, after)) = open.split_once(')') else { return false };
        let numbers: Vec<&str> = inner.split(|c: char| is_space(c) || c == ',').filter(|n| !n.is_empty()).collect();
        let plain = |n: &&str| {
            let n = n.strip_prefix('-').unwrap_or(n);
            n.bytes().any(|b| b.is_ascii_digit()) && n.bytes().all(|b| b.is_ascii_digit() || b == b'.') && n.bytes().filter(|b| *b == b'.').count() <= 1
        };
        let edges = inner.trim_matches(is_space);
        if !(1..=6).contains(&numbers.len()) || !numbers.iter().all(plain) || edges.starts_with(',') || edges.ends_with(',') {
            return false;
        }
        rest = after.trim_start_matches(is_space);
    }
    true
}

fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

/// A `viewBox`'s four numbers on one line, its width and height above 0. A
/// comma stands between two of them, never at an end (as the app reads it).
fn view_box(text: &str) -> Option<String> {
    let text = text.trim_matches(is_space);
    if text.starts_with(',') || text.ends_with(',') {
        return None;
    }
    let parts: Vec<&str> = text.split(|c: char| is_space(c) || c == ',').filter(|part| !part.is_empty()).collect();
    if parts.len() != 4 || !parts.iter().all(|part| is_number(part)) {
        return None;
    }
    let read: Vec<f64> = parts.iter().filter_map(|part| part.parse().ok()).filter(|n: &f64| n.is_finite()).collect();
    (read.len() == 4 && read[2] > 0.0 && read[3] > 0.0).then(|| parts.join(" "))
}

/// A value as it is kept, or none where the rule refuses it.
fn held(rule: Rule, value: &str) -> Option<String> {
    let only = |fine: bool| fine.then(|| value.to_owned());
    let drawn = |extra: &str| !value.is_empty() && value.chars().all(|c| c.is_ascii_digit() || is_space(c) || ".,+-".contains(c) || extra.contains(c));
    match rule {
        Rule::Number => only(is_number(value)),
        Rule::Paint => paint(value),
        Rule::Cap => only(matches!(value, "butt" | "round" | "square")),
        Rule::Join => only(matches!(value, "miter" | "round" | "bevel")),
        Rule::FillRule => only(matches!(value, "nonzero" | "evenodd")),
        Rule::Points => only(drawn("eE")),
        Rule::Path => only(drawn("eEMmLlHhVvCcSsQqTtAaZz")),
        Rule::Transform => only(is_transform(value)),
        Rule::Size => {
            let number = value.strip_suffix("px").unwrap_or(value);
            only(!number.starts_with('-') && !number.contains(['e', 'E']) && is_number(number))
        }
        Rule::Namespace => only(value == "http://www.w3.org/2000/svg"),
        Rule::ViewBox => view_box(value),
    }
}

/// A tag's attributes, in the order said.
type Attrs = Vec<(String, String)>;

fn get<'a>(attrs: &'a Attrs, name: &str) -> Option<&'a str> {
    attrs.iter().find(|(held, _)| held == name).map(|(_, value)| value.as_str())
}

/// A group's attributes with its child's over them; a transform each has is
/// both, the group's first.
fn folded(up: Option<&Attrs>, own: Attrs) -> Attrs {
    let Some(up) = up else { return own };
    let mut out = up.clone();
    for (name, value) in own {
        match out.iter_mut().find(|(held, _)| *held == name) {
            Some((_, held)) if name == "transform" => *held = format!("{held} {value}"),
            Some((_, held)) => *held = value,
            None => out.push((name, value)),
        }
    }
    out
}

/// One tag as it stands in the text.
struct Tag<'a> {
    name: &'a str,
    closes: bool,
    alone: bool,
    attrs: Vec<(&'a str, &'a str)>,
}

struct Reader<'a> {
    rest: &'a str,
}

const UNREADABLE: &str = "a tag it cannot read";

impl<'a> Reader<'a> {
    fn space(&mut self) -> bool {
        let before = self.rest.len();
        self.rest = self.rest.trim_start_matches(is_space);
        self.rest.len() < before
    }

    fn eat(&mut self, text: &str) -> bool {
        match self.rest.strip_prefix(text) {
            Some(rest) => {
                self.rest = rest;
                true
            }
            None => false,
        }
    }

    /// The text up to where `stop` first holds.
    fn until(&mut self, stop: impl Fn(char) -> bool) -> &'a str {
        let at = self.rest.find(stop).unwrap_or(self.rest.len());
        let (head, rest) = self.rest.split_at(at);
        self.rest = rest;
        head
    }

    fn tag(&mut self) -> Result<Tag<'a>, String> {
        if !self.eat("<") {
            return Err("text in an icon".into());
        }
        let closes = self.eat("/");
        let name = self.until(|c| !(c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '.' | '-')));
        if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
            return Err(UNREADABLE.into());
        }
        let mut attrs = Vec::new();
        loop {
            let spaced = self.space();
            if self.eat("/>") {
                return Ok(Tag { name, closes, alone: true, attrs });
            }
            if self.eat(">") {
                return Ok(Tag { name, closes, alone: false, attrs });
            }
            let key = self.until(|c| is_space(c) || matches!(c, '=' | '/' | '>' | '<' | '"' | '\''));
            if !spaced || key.is_empty() {
                return Err(UNREADABLE.into());
            }
            self.space();
            if !self.eat("=") {
                return Err(UNREADABLE.into());
            }
            self.space();
            let quote = if self.eat("\"") {
                '"'
            } else if self.eat("'") {
                '\''
            } else {
                return Err(UNREADABLE.into());
            };
            let value = self.until(|c| c == quote || matches!(c, '<' | '>'));
            if !self.eat(if quote == '"' { "\"" } else { "'" }) {
                return Err(UNREADABLE.into());
            }
            attrs.push((key, value.trim_matches(is_space)));
        }
    }
}

/// A tag's attributes held to what it may carry; what draws nothing dropped.
fn attrs_of(tag: &Tag<'_>) -> Result<Attrs, String> {
    let mut out: Attrs = Vec::new();
    for (name, value) in &tag.attrs {
        let Some(rule) = rule_of(tag.name, name) else {
            if inert(tag.name, name) {
                continue;
            }
            return Err(format!("`<{}>` may not carry `{}`", tag.name, crate::sidebar_page_cut(name, 40)));
        };
        if get(&out, name).is_some() {
            return Err(format!("`<{}>` carries `{name}` twice", tag.name));
        }
        let Some(value) = held(rule, value) else {
            return Err(format!("`<{} {name}>` is not a value it may hold", tag.name));
        };
        out.push(((*name).to_owned(), value));
    }
    Ok(out)
}

/// Without its byte order mark, XML declaration and comments, which draw
/// nothing. What is left of one cut short is refused after.
fn bare(text: &str) -> String {
    let mut src = text.trim_start_matches('\u{FEFF}').trim_matches(is_space);
    // The declaration alone: `<?xml-stylesheet` is an instruction, refused.
    if let Some(rest) = src.strip_prefix("<?xml").filter(|rest| rest.starts_with(is_space)) {
        if let Some((said, after)) = rest.split_once("?>") {
            if !said.contains('?') {
                src = after;
            }
        }
    }
    let mut out = String::with_capacity(src.len());
    while let Some((before, rest)) = src.split_once("<!--") {
        let Some((_, after)) = rest.split_once("-->") else { break };
        out.push_str(before);
        src = after;
    }
    out.push_str(src);
    out
}

/// An SVG icon read against the allowlist and written again from what was
/// read, or why it is refused. Written again it reads as itself.
pub fn page_icon_svg(text: &str) -> Result<String, String> {
    let refused = |why: String| format!("that SVG is no icon Pill draws: {why}. An icon is one `<svg>` of `<g>`, `<path>`, `<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>` and `<polygon>`, with plain paints (`currentColor`, `none`, hex or `rgb()`)");
    if text.len() >= PAGE_ICON_SVG_MOST {
        return Err(format!("an SVG icon is under {} KiB: simplify it, or send a picture instead", PAGE_ICON_SVG_MOST / 1024));
    }
    let written = rewritten(&bare(text)).map_err(refused)?;
    if written.len() >= PAGE_ICON_SVG_MOST {
        return Err(format!("an SVG icon is under {} KiB with its groups' attributes written on each shape: simplify it, or send a picture instead", PAGE_ICON_SVG_MOST / 1024));
    }
    Ok(written)
}

fn rewritten(src: &str) -> Result<String, String> {
    if src.contains("<!") || src.contains("<?") || src.contains('&') {
        return Err("it holds a doctype, a processing instruction or an entity".into());
    }
    let mut reader = Reader { rest: src };
    let mut root: Option<Attrs> = None;
    let mut closed = false;
    let mut groups: Vec<Attrs> = Vec::new();
    let mut shapes = String::new();
    loop {
        reader.space();
        if reader.rest.is_empty() {
            break;
        }
        if closed {
            return Err("something comes after `</svg>`".into());
        }
        let tag = reader.tag()?;
        if tag.closes {
            if !tag.attrs.is_empty() || tag.alone {
                return Err(UNREADABLE.into());
            }
            match tag.name {
                "g" if !groups.is_empty() => drop(groups.pop()),
                "svg" if root.is_some() && groups.is_empty() => closed = true,
                name => return Err(format!("`</{name}>` closes nothing it opened")),
            }
            continue;
        }
        if tag.name == "svg" {
            if root.is_some() {
                return Err("an `<svg>` stands inside it".into());
            }
            root = Some(attrs_of(&tag)?);
            closed = tag.alone;
            continue;
        }
        if root.is_none() {
            return Err("it does not begin with `<svg>`".into());
        }
        match tag.name {
            // Words alone, never drawn.
            "title" | "desc" => {
                if !tag.attrs.is_empty() {
                    return Err(format!("`<{}>` carries attributes", tag.name));
                }
                if !tag.alone {
                    reader.until(|c| c == '<');
                    end_of(&mut reader, tag.name)?;
                }
            }
            "g" => {
                let own = folded(groups.last(), attrs_of(&tag)?);
                if !tag.alone {
                    groups.push(own);
                }
            }
            name if SHAPES.contains(&name) => {
                let own = folded(groups.last(), attrs_of(&tag)?);
                write_tag(&mut shapes, name, &own, true);
                if !tag.alone {
                    reader.space();
                    end_of(&mut reader, name)?;
                }
                // Groups in groups write what they hold on every shape.
                if shapes.len() >= PAGE_ICON_SVG_MOST {
                    return Err("its groups write too much on each shape".into());
                }
            }
            name => return Err(format!("`<{}>` is not a shape an icon draws", crate::sidebar_page_cut(name, 40))),
        }
    }
    let Some(root) = root else { return Err("it holds no `<svg>`".into()) };
    if !closed {
        return Err("an element is left open".into());
    }
    if shapes.is_empty() {
        return Err("it draws no shape".into());
    }
    let size = |name: &str| get(&root, name).and_then(|value| view_size(value));
    let grid = match (get(&root, "viewBox"), size("width"), size("height")) {
        (Some(said), _, _) => said.to_owned(),
        (None, Some(width), Some(height)) => format!("0 0 {width} {height}"),
        _ => "0 0 24 24".to_owned(),
    };
    let mut attrs: Attrs = vec![("xmlns".into(), "http://www.w3.org/2000/svg".into()), ("viewBox".into(), grid)];
    attrs.extend(root.into_iter().filter(|(name, _)| !matches!(name.as_str(), "xmlns" | "viewBox" | "width" | "height")));
    let mut out = String::new();
    write_tag(&mut out, "svg", &attrs, false);
    out.push_str(&shapes);
    out.push_str("</svg>");
    Ok(out)
}

/// A root's `width` or `height` as a grid's side, where it is above 0.
fn view_size(value: &str) -> Option<&str> {
    let number = value.strip_suffix("px").unwrap_or(value);
    number.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.0).then_some(number)
}

/// The closing tag of an element that holds nothing.
fn end_of(reader: &mut Reader<'_>, name: &str) -> Result<(), String> {
    match reader.rest.starts_with('<').then(|| reader.tag()) {
        Some(Ok(tag)) if tag.closes && !tag.alone && tag.attrs.is_empty() && tag.name == name => Ok(()),
        _ => Err(format!("`<{name}>` holds something")),
    }
}

/// A tag written: every value passed [`held`], so none holds a quote, an
/// angle bracket or an ampersand.
fn write_tag(out: &mut String, name: &str, attrs: &Attrs, alone: bool) {
    out.push('<');
    out.push_str(name);
    for (key, value) in attrs {
        out.push(' ');
        out.push_str(key);
        out.push_str("=\"");
        out.push_str(value);
        out.push('"');
    }
    out.push_str(if alone { "/>" } else { ">" });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svg(inner: &str) -> String {
        format!("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\">{inner}</svg>")
    }

    #[test]
    fn an_icon_is_written_again_from_its_shapes_alone_and_reads_as_itself() {
        let sent = "\u{FEFF}<?xml version=\"1.0\"?>\n<!-- drawn by hand -->\n<svg xmlns='http://www.w3.org/2000/svg' width=\"16px\" height=\"16\" id=\"a\" data-name=\"Layer 1\" fill=\"None\">\n<title>A mark</title>\n<g stroke=\"currentcolor\" transform=\"translate(1 2)\"><g transform=\"scale(.5)\" class=\"x\"><path d=\"M0 0h4\"></path></g><circle cx=\"4\" cy=\"4\" r=\"1.5\" fill=\"transparent\"/></g></svg>\n";
        let kept = page_icon_svg(sent).unwrap();
        assert_eq!(
            kept,
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\" fill=\"none\"><path stroke=\"currentColor\" transform=\"translate(1 2) scale(.5)\" d=\"M0 0h4\"/><circle stroke=\"currentColor\" transform=\"translate(1 2)\" cx=\"4\" cy=\"4\" r=\"1.5\" fill=\"none\"/></svg>"
        );
        assert_eq!(page_icon_svg(&kept).unwrap(), kept, "kept, it reads as itself");
        // A grid of its own is kept; none at all is the icons' 24.
        assert!(page_icon_svg("<svg viewBox=\"-1, -1 34 34\"><path d=\"M0 0\"/></svg>").unwrap().contains("viewBox=\"-1 -1 34 34\""));
        assert!(page_icon_svg("<svg><path d=\"M0 0\"/></svg>").unwrap().contains("viewBox=\"0 0 24 24\""));
        // A comma stands between two numbers, never at an end: the app reads none that does.
        for edge in [",0 0 24 24", "0 0 24 24,", " , 0 0 24 24"] {
            assert!(page_icon_svg(&format!("<svg viewBox=\"{edge}\"><path d=\"M0 0\"/></svg>")).is_err(), "{edge}");
        }
    }

    /// Every shape and paint the built-in integrations' marks and Pill's own
    /// brand marks use passes, and nothing they draw is lost.
    #[test]
    fn every_mark_pill_ships_reads() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut read = 0;
        for entry in std::fs::read_dir(root.join("../../plugins/integrations")).unwrap().flatten() {
            let file = entry.path().join("icon.svg");
            let Ok(text) = std::fs::read_to_string(&file) else { continue };
            // One larger than an icon a page is sent is no page's to send.
            if text.len() < PAGE_ICON_SVG_MOST {
                let kept = page_icon_svg(&text).unwrap_or_else(|why| panic!("{}: {why}", file.display()));
                assert_eq!(page_icon_svg(&kept).as_ref(), Ok(&kept), "{}", file.display());
                read += 1;
            }
        }
        assert!(read > 200, "{read} marks read");
    }

    /// The brands with no integration are the files of `brand-icons/`, one
    /// each, and none is an integration's too.
    #[test]
    fn the_extra_brands_are_the_apps_own_marks_and_no_integrations() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut files: Vec<String> = Vec::new();
        for entry in std::fs::read_dir(root.join("../../client/app/brand-icons")).unwrap().flatten() {
            let name = entry.file_name().into_string().unwrap();
            let Some(slug) = name.strip_suffix(".svg") else { continue };
            page_icon_svg(&std::fs::read_to_string(entry.path()).unwrap()).unwrap_or_else(|why| panic!("{name}: {why}"));
            files.push(slug.to_owned());
        }
        files.sort();
        assert_eq!(files, PAGE_ICON_BRAND_EXTRAS, "client/app/brand-icons/*.svg and PAGE_ICON_BRAND_EXTRAS, sorted");
        for brand in PAGE_ICON_BRAND_EXTRAS {
            assert_eq!(page_icon_brand(brand).as_deref(), Ok(*brand));
            assert!(!root.join("../../plugins/integrations").join(brand).exists(), "{brand} is an integration's mark already");
        }
    }

    #[test]
    fn nothing_that_runs_links_or_reaches_out_is_an_icon() {
        for (what, sent) in [
            ("a script", svg("<script>alert(1)</script>")),
            ("a script's other case", svg("<SCRIPT>alert(1)</SCRIPT>")),
            ("a style", svg("<style>*{fill:red}</style><path d=\"M0 0\"/>")),
            ("a foreignObject", svg("<foreignObject><body onload=\"x()\"/></foreignObject>")),
            ("an image", svg("<image href=\"https://example.com/a.png\"/>")),
            ("a link", svg("<a href=\"javascript:alert(1)\"><path d=\"M0 0\"/></a>")),
            ("a use", svg("<use href=\"#a\"/>")),
            ("an animation", svg("<path d=\"M0 0\"><animate attributeName=\"d\"/></path>")),
            ("a handler on the root", "<svg onload=\"alert(1)\"><path d=\"M0 0\"/></svg>".into()),
            ("a handler on a shape", svg("<path d=\"M0 0\" onclick=\"alert(1)\"/>")),
            ("a handler's other case", svg("<path d=\"M0 0\" onClick='alert(1)'/>")),
            ("an inline style", svg("<path d=\"M0 0\" style=\"fill:url(https://example.com)\"/>")),
            ("a url paint", svg("<path d=\"M0 0\" fill=\"url(#a)\"/>")),
            ("a url paint that reaches out", svg("<path d=\"M0 0\" fill=\"url(https://example.com/x)\"/>")),
            ("a variable paint", svg("<path d=\"M0 0\" fill=\"var(--x)\"/>")),
            ("a colour by name", svg("<path d=\"M0 0\" fill=\"red\"/>")),
            ("a filter", svg("<path d=\"M0 0\" filter=\"url(#f)\"/>")),
            ("an xlink", svg("<path d=\"M0 0\" xlink:href=\"https://example.com\"/>")),
            ("a doctype", format!("<!DOCTYPE svg [<!ENTITY x \"y\">]>{}", svg("<path d=\"M0 0\"/>"))),
            ("an entity", svg("<path d=\"M0 0\" id=\"&#x3c;\"/>")),
            ("a CDATA", svg("<![CDATA[<script/>]]><path d=\"M0 0\"/>")),
            ("a processing instruction", format!("<?xml-stylesheet href=\"https://example.com/a.css\"?>{}", svg("<path d=\"M0 0\"/>"))),
            ("a tag a comment parts", svg("<scr<!-- -->ipt>alert(1)</script>")),
            ("a comment left open", svg("<path d=\"M0 0\"/><!-- ")),
            ("markup in a title", svg("<title><script>alert(1)</script></title><path d=\"M0 0\"/>")),
            ("another namespace", "<svg xmlns=\"http://www.w3.org/1999/xhtml\"><path d=\"M0 0\"/></svg>".into()),
            ("an svg in it", svg("<svg><path d=\"M0 0\"/></svg>")),
            ("text", svg("hello<path d=\"M0 0\"/>")),
            ("something after it", format!("{}<script>alert(1)</script>", svg("<path d=\"M0 0\"/>"))),
            ("a group's opacity", svg("<g opacity=\".5\"><path d=\"M0 0\"/></g>")),
            ("an attribute twice", svg("<path d=\"M0 0\" d=\"M1 1\"/>")),
            ("a value with no quotes", svg("<path d=M0/>")),
            ("a left open group", svg("<g><path d=\"M0 0\"/>")),
            ("no shape", svg("")),
            ("a grid of nothing", "<svg viewBox=\"0 0 0 24\"><path d=\"M0 0\"/></svg>".into()),
            ("HTML", "<html><body>x</body></html>".into()),
            ("nothing", String::new()),
        ] {
            assert!(page_icon_svg(&sent).is_err(), "{what}: {sent}");
        }
    }

    #[test]
    fn an_icon_is_small_as_sent_and_as_kept() {
        let path = |n: usize| svg(&format!("<path d=\"M{}\"/>", "0 ".repeat(n)));
        assert!(page_icon_svg(&path(1000)).is_ok());
        assert!(page_icon_svg(&path(5000)).unwrap_err().contains("under 8 KiB"));
        // Groups in groups, each with its own transform, written on every
        // shape: small as sent, large as kept.
        let nested = svg(&format!("{}{}{}", "<g transform=\"scale(1)\">".repeat(120), "<path d=\"M0 0\"/>".repeat(60), "</g>".repeat(120)));
        assert!(nested.len() < PAGE_ICON_SVG_MOST);
        assert!(page_icon_svg(&nested).is_err());
    }

    #[test]
    fn values_are_what_the_app_reads() {
        for fine in ["0", "-1", "1.", ".5", "-.5", "1e3", "1.5E-3"] {
            assert!(is_number(fine), "{fine}");
        }
        for not in ["", "-", ".", "+1", "1e", "1.2.3", "0x10", "NaN", "inf", "1 2", "--1", "e3"] {
            assert!(!is_number(not), "{not}");
        }
        for fine in ["#abc", "#AABBCCDD", "rgb(1, 2,3)", "rgba(1,2,3,.5)", "rgba( 1 , 2 , 3 , 0.25 )", "none", "currentColor"] {
            assert!(paint(fine).is_some(), "{fine}");
        }
        for not in ["#ab", "#abcde", "#ggg", "rgb(1,2)", "rgb(1,2,3,4,5)", "rgba(1,2,3,2)", "rgb(1%,2,3)", "rgb(1000,2,3)", "hsl(1,2,3)", "red", "url(#a)", ""] {
            assert!(paint(not).is_none(), "{not}");
        }
        for fine in ["rotate(45)", "translate(1,2) scale(-1 1)", "matrix(1 0 0 1 0 0)", " rotate( 4 5 6 ) ", "scale(.5)", "scale(1.)rotate(-.5)"] {
            assert!(is_transform(fine), "{fine}");
        }
        for not in ["", "skewX(1)", "rotate()", "rotate(1", "rotate(a)", "matrix(1 2 3 4 5 6 7)", "rotate(1),scale(2)", "rotate(,1)", "rotate(1,)", "rotate(1)x", "rotate(.)", "rotate(-)", "rotate(1.2.3)", "scale(1e3)", "rotate(1)rotate"] {
            assert!(!is_transform(not), "{not}");
        }
    }

    #[test]
    fn a_page_icon_is_a_brand_a_kept_picture_an_svg_or_none() {
        let read = |value: serde_json::Value| serde_json::from_value::<SidebarPageCustomIconInput>(value).unwrap().resolved();
        let at = format!("sha256:{}", "a".repeat(64));
        assert_eq!(read(serde_json::json!({ "kind": "brand", "brand": " github " })), Ok(Some(SidebarPageCustomIcon::Brand { brand: "github".into() })));
        assert_eq!(read(serde_json::json!({ "kind": "picture", "at": at })), Ok(Some(SidebarPageCustomIcon::Picture { at: at.clone() })));
        assert_eq!(read(serde_json::json!({ "kind": "none" })), Ok(None));
        assert!(matches!(read(serde_json::json!({ "kind": "svg", "svg": svg("<path d=\"M0 0\"/>") })), Ok(Some(SidebarPageCustomIcon::Svg { .. }))));
        for refused in [
            serde_json::json!({ "kind": "brand", "brand": "GitHub Inc" }),
            serde_json::json!({ "kind": "brand", "brand": "../x" }),
            serde_json::json!({ "kind": "brand", "brand": "" }),
            serde_json::json!({ "kind": "picture", "at": "https://example.com/a.png" }),
            serde_json::json!({ "kind": "picture", "at": "sha256:../../etc/passwd" }),
            serde_json::json!({ "kind": "svg", "svg": svg("<script/>") }),
            serde_json::json!({ "kind": "file", "path": "icon.svg" }),
        ] {
            assert!(read(refused.clone()).is_err(), "{refused}");
        }
        // Every kind the schema names reads with the fields it names, and it
        // names no other.
        let schema = serde_json::to_value(schemars::schema_for!(SidebarPageCustomIconInput)).unwrap();
        for kind in schema["properties"]["kind"]["enum"].as_array().unwrap() {
            let all = serde_json::json!({ "kind": kind, "brand": "x", "path": "a.svg", "svg": "<svg/>", "at": "a" });
            let sent: SidebarPageCustomIconInput = serde_json::from_value(all.clone()).unwrap_or_else(|why| panic!("{kind}: {why}"));
            for field in serde_json::to_value(&sent).unwrap().as_object().unwrap().keys() {
                assert!(schema["properties"].get(field).is_some(), "{kind}'s `{field}` is in the schema");
            }
            if kind != "none" {
                assert!(serde_json::from_value::<SidebarPageCustomIconInput>(serde_json::json!({ "kind": kind })).is_err(), "{kind} needs its field");
            }
        }
        assert_eq!(schema["properties"]["kind"]["enum"].as_array().unwrap().len(), 5);
        // As the record keeps it, for the app to read.
        assert_eq!(serde_json::to_value(SidebarPageCustomIcon::Brand { brand: "x".into() }).unwrap(), serde_json::json!({ "kind": "brand", "brand": "x" }));
    }
}
