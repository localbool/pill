//! Structured cards (`price`, `stat`, `compare`, `list`, `timeline`,
//! `breakdown`): the page a card's link opens, the text its bubble and link
//! preview show, and its 1200x630 link-preview picture.
//!
//! Ported from Robob's `qcard` templates: one framed sheet on a quiet
//! ground, a full-colour field header, a big tabular number, wells for
//! rows, light and dark, safe-area padding, 300-430px wide.
//!
//! Every string a caller gives is escaped; no caller's markup is ever put in
//! a page or a picture. Every input is held to caps ([`ITEMS_MOST`] and the
//! rest). Times are UTC. Nothing is fetched and no clock is read: the same
//! card renders to the same bytes. The picture is SVG of the hub's own,
//! drawn in the hub's embedded fonts ([`crate::visual_render`]).

use std::fmt::Write as _;

use chrono::{DateTime, Utc};
use pill_proto::cards::CardTemplate;
use serde_json::{Map, Value};

use crate::visual_render::{escape, rasterize_svg, Measure, Type, FAMILY, FAMILY_BOLD};

/// The link-preview picture's size.
pub const OG_WIDTH: u32 = 1200;
pub const OG_HEIGHT: u32 = 630;

/// The fewest and most options a `compare` card holds.
pub const OPTIONS_LEAST: usize = 2;
pub const OPTIONS_MOST: usize = 6;
pub const ITEMS_MOST: usize = 50;
pub const EVENTS_MOST: usize = 50;
pub const ROWS_MOST: usize = 30;
pub const STATS_MOST: usize = 8;
/// The most ranges a `price` card's `series` holds.
pub const RANGES_MOST: usize = 8;
/// The most points in one series.
pub const POINTS_MOST: usize = 2_000;
/// The longest single text, in characters.
pub const TEXT_MOST: usize = 2_000;
/// The most fields a `compare` card shows per option.
pub const FIELDS_MOST: usize = 12;
/// The longest range name (`1D`, `YTD`...), in characters.
pub(super) const RANGE_NAME_MOST: usize = 12;
pub(super) const DECIMALS_MOST: u64 = 8;

/// The header colour when the caller names none: warm sand, read in dark ink.
const HOUSE: &str = "#E8E0D0";
const INK_DARK: &str = "#16160f";
const INK_LIGHT: &str = "#f6f6f1";
/// Badge colours in the picture for a rise and a fall.
const UP: &str = "#0f7b3f";
const DOWN: &str = "#B3261E";
/// Breakdown colours, in order: warm and calm, no orange anywhere.
const PALETTE: [&str; 7] = ["#3E6A8A", "#22894B", "#7A62A8", "#3F8C87", "#A14D6A", "#6B665E", "#9A948A"];

/// What a structured card is drawn from.
#[derive(Clone, Copy, Debug)]
pub struct Structured<'a> {
    pub template: CardTemplate,
    pub title: &'a str,
    pub subtitle: Option<&'a str>,
    pub summary: Option<&'a str>,
    /// The template's fields, by `qcard` spec keys (`value`, `currency`,
    /// `series`, `options`, `items`, `events`...).
    pub data: &'a Value,
    /// `#rrggbb` header colour; `None` is the house colour.
    pub accent: Option<&'a str>,
    /// When the card was made, for the "Made HH:MM" footer.
    pub built_at_ms: i64,
}

/// Text a card's bubble and link preview use.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardMeta {
    pub title: String,
    pub description: String,
    pub caption: String,
    pub subcaption: String,
}

/// A rendered structured card.
#[derive(Clone, Debug)]
pub struct Rendered {
    /// The inner HTML of `<main>` (header field section, rows, charts,
    /// footer), every caller string escaped.
    pub body: String,
    pub meta: CardMeta,
    /// The 1200x630 link-preview picture, as an SVG document the hub draws
    /// itself.
    pub og_svg: String,
    /// The resolved header colour and its ink, for the page shell.
    pub field: String,
    pub field_ink: String,
}

// ------------------------------------------------------------------ render

/// Validates `data` for the template (required keys present, types right,
/// caps held) and renders. An error is one line naming the missing or wrong
/// field, for the agent.
pub fn render(card: &Structured<'_>) -> Result<Rendered, String> {
    let kind = card.template.as_str();
    let fail = |err: String| format!("{kind} card: {err}");
    let title = capped(card.title, "title").map_err(fail)?.trim();
    if title.is_empty() {
        return Err(fail("`title` is missing".into()));
    }
    let sub = optional(card.subtitle, "subtitle").map_err(fail)?;
    let summary = optional(card.summary, "summary").map_err(fail)?;
    // No orange outside the logo: an orange accent is the house colour.
    let field = match card.accent.map(str::trim).filter(|a| !a.is_empty()) {
        Some(accent) if hex_colour(accent) && orange(accent) => HOUSE.to_owned(),
        Some(accent) if hex_colour(accent) => accent.to_owned(),
        Some(_) => return Err(fail("`accent` must be a colour like #2f6fdb or #26b".into())),
        None => HOUSE.to_owned(),
    };
    let field_ink = ink_for(&field).to_owned();
    let empty = Value::Object(Map::new());
    let data = if card.data.is_null() { &empty } else { card.data };
    let d = match data {
        Value::Object(map) => Obj { map, at: String::new() },
        _ => return Err(fail("`data` must be an object".into())),
    };
    let cx = Ctx { title, sub, d };
    let out = match card.template {
        CardTemplate::Price => t_price(&cx),
        CardTemplate::Stat => t_stat(&cx),
        CardTemplate::Compare => t_compare(&cx),
        CardTemplate::List => t_list(&cx),
        CardTemplate::Timeline => t_timeline(&cx),
        CardTemplate::Breakdown => t_breakdown(&cx),
        // Kept in Pill, where the app draws it (`super::blocks`).
        CardTemplate::Blocks => Err("it has no pill.link page yet".into()),
    }
    .map_err(fail)?;
    let mut body = out.body;
    body.push_str(&footer(&cx.d, card.built_at_ms).map_err(fail)?);
    let mut meta = out.meta;
    if let Some(summary) = summary {
        meta.description = summary.to_owned();
    }
    let og_svg = og_svg(&out.og, &field, &field_ink);
    Ok(Rendered { body, meta, og_svg, field, field_ink })
}

/// What a template gives back.
struct Out {
    body: String,
    meta: CardMeta,
    og: Og,
}

/// What every template reads from.
struct Ctx<'a> {
    title: &'a str,
    sub: Option<&'a str>,
    d: Obj<'a>,
}

fn meta(title: String, description: String, caption: &str, subcaption: String) -> CardMeta {
    CardMeta { title, description, caption: caption.to_owned(), subcaption }
}

// ------------------------------------------------------------------- read

/// A JSON object read by key, naming where it is in errors (`options[2].`).
struct Obj<'a> {
    map: &'a Map<String, Value>,
    at: String,
}

impl<'a> Obj<'a> {
    fn new(value: &'a Value, at: String) -> Result<Obj<'a>, String> {
        match value {
            Value::Object(map) => Ok(Obj { map, at }),
            _ => Err(format!("`{}` must be an object", at.trim_end_matches('.'))),
        }
    }

    fn name(&self, key: &str) -> String {
        format!("{}{key}", self.at)
    }

    /// A key's value; `null` is no value.
    fn get(&self, key: &str) -> Option<&'a Value> {
        self.map.get(key).filter(|v| !v.is_null())
    }

    /// Text, trimmed; empty text is none.
    fn text(&self, key: &str) -> Result<Option<&'a str>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::String(s)) => optional(Some(s.as_str()), &self.name(key)),
            Some(_) => Err(format!("`{}` must be text", self.name(key))),
        }
    }

    fn need_text(&self, key: &str) -> Result<&'a str, String> {
        self.text(key)?.ok_or_else(|| format!("`{}` is missing", self.name(key)))
    }

    /// A number, or text that reads as one.
    fn number(&self, key: &str) -> Result<Option<f64>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(v) => number(v).map(Some).ok_or_else(|| format!("`{}` must be a number", self.name(key))),
        }
    }

    fn need_number(&self, key: &str) -> Result<f64, String> {
        self.number(key)?.ok_or_else(|| format!("`{}` is missing", self.name(key)))
    }

    /// A figure: a number to format, or text shown as written.
    fn figure(&self, key: &str) -> Result<Option<Fig>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::Number(n)) => n.as_f64().filter(|v| v.is_finite()).map(|v| Some(Fig::Num(v))).ok_or_else(|| format!("`{}` must be a finite number", self.name(key))),
            Some(Value::String(_)) => Ok(self.text(key)?.map(|s| Fig::Text(s.to_owned()))),
            Some(_) => Err(format!("`{}` must be a number or text", self.name(key))),
        }
    }

    /// Text or a number, as written; nothing when missing.
    fn shown(&self, key: &str) -> Result<String, String> {
        match self.get(key) {
            None => Ok(String::new()),
            Some(v) => shown_value(v, &self.name(key)),
        }
    }

    fn flag(&self, key: &str, default: bool) -> Result<bool, String> {
        match self.get(key) {
            None => Ok(default),
            Some(Value::Bool(b)) => Ok(*b),
            Some(_) => Err(format!("`{}` must be true or false", self.name(key))),
        }
    }

    fn list(&self, key: &str) -> Result<Option<&'a [Value]>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::Array(a)) => Ok(Some(a.as_slice())),
            Some(_) => Err(format!("`{}` must be a list", self.name(key))),
        }
    }

    /// A list that must be there, with `least..=most` entries.
    fn need_list(&self, key: &str, least: usize, most: usize) -> Result<&'a [Value], String> {
        let list = self.list(key)?.unwrap_or(&[]);
        if list.len() < least {
            return Err(format!("`{}` needs at least {least} {}, got {}", self.name(key), if least == 1 { "entry" } else { "entries" }, list.len()));
        }
        over(&self.name(key), list.len(), most)?;
        Ok(list)
    }

    fn decimals(&self) -> Result<Option<usize>, String> {
        match self.get("decimals") {
            None => Ok(None),
            Some(v) => v.as_u64().filter(|d| *d <= DECIMALS_MOST).map(|d| Some(d as usize)).ok_or_else(|| format!("`decimals` must be a whole number from 0 to {DECIMALS_MOST}")),
        }
    }
}

pub(super) fn over(what: &str, n: usize, most: usize) -> Result<(), String> {
    if n > most {
        return Err(format!("`{what}` has {n} entries; at most {most} are allowed"));
    }
    Ok(())
}

pub(super) fn capped<'s>(text: &'s str, what: &str) -> Result<&'s str, String> {
    if text.chars().count() > TEXT_MOST {
        return Err(format!("`{what}` is over {TEXT_MOST} characters"));
    }
    Ok(text)
}

/// Text held to [`TEXT_MOST`], trimmed; empty text is none.
fn optional<'s>(text: Option<&'s str>, what: &str) -> Result<Option<&'s str>, String> {
    match text {
        None => Ok(None),
        Some(t) => Ok(Some(capped(t, what)?.trim()).filter(|t| !t.is_empty())),
    }
}

/// Text or a number, as written.
fn shown_value(v: &Value, what: &str) -> Result<String, String> {
    match v {
        Value::Null => Ok(String::new()),
        Value::String(s) => Ok(capped(s, what)?.trim().to_owned()),
        Value::Number(n) => Ok(n.to_string()),
        _ => Err(format!("`{what}` must be text or a number")),
    }
}

/// A JSON number, or text that reads as one (`"1,250.5"`).
fn number(v: &Value) -> Option<f64> {
    let n = match v {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().replace(',', "").parse::<f64>().ok()?,
        _ => return None,
    };
    n.is_finite().then_some(n)
}

/// A `compare` value read as a number the way `qcard` does: commas
/// dropped, the last word, a leading currency sign dropped.
pub(super) fn loose_number(shown: &str) -> Option<f64> {
    let s = shown.replace(',', "");
    let word = s.split_whitespace().last()?.trim_start_matches(['$', '€', '£']);
    word.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn hex_colour(s: &str) -> bool {
    s.strip_prefix('#').is_some_and(|h| (h.len() == 3 || h.len() == 6) && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// A `#rgb` or `#rrggbb` colour's red, green and blue, 0 to 1 (0 for a
/// channel that does not read).
fn rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim().trim_start_matches('#');
    let full: String = if h.len() == 3 { h.chars().flat_map(|c| [c, c]).collect() } else { h.to_owned() };
    let channel = |i: usize| full.get(i..i + 2).and_then(|c| u8::from_str_radix(c, 16).ok()).unwrap_or(0) as f64 / 255.0;
    (channel(0), channel(2), channel(4))
}

/// Whether a colour reads as orange: a hue of about 15° to 45°, saturation
/// 0.35 up, lightness 0.25 to 0.85. Orange is the logo's alone.
fn orange(hex: &str) -> bool {
    let (r, g, b) = rgb(hex);
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let d = max - min;
    let l = (max + min) / 2.0;
    if d <= 0.0 {
        return false;
    }
    let s = d / (1.0 - (2.0 * l - 1.0).abs());
    let turn = if max == r {
        (g - b) / d
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    let hue = (60.0 * turn).rem_euclid(360.0);
    (15.0..=45.0).contains(&hue) && s >= 0.35 && (0.25..=0.85).contains(&l)
}

/// The ink that reads on a header colour: dark on light, light on dark.
fn ink_for(hex: &str) -> &'static str {
    let (r, g, b) = rgb(hex);
    let lum = |c: f64| if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) };
    let l = 0.2126 * lum(r) + 0.7152 * lum(g) + 0.0722 * lum(b);
    if l > 0.32 {
        INK_DARK
    } else {
        INK_LIGHT
    }
}

// ---------------------------------------------------------------- figures

/// A figure: a number formatted here, or the caller's text as written.
#[derive(Clone, Debug)]
enum Fig {
    Num(f64),
    Text(String),
}

fn symbol(currency: &str) -> Option<&'static str> {
    match currency {
        "USD" => Some("$"),
        "EUR" => Some("€"),
        "GBP" => Some("£"),
        "JPY" => Some("¥"),
        "INR" => Some("₹"),
        _ => None,
    }
}

/// A number with thousands separators: `decimals`, or 0 from 1,000 up, 2
/// from 1 up, 4 below. From 1e15 up it is short (`1.23e15`), not a long
/// run of inexact digits; a number that is not finite is `–`.
fn grouped(v: f64, decimals: Option<usize>) -> String {
    if !v.is_finite() {
        return "–".to_owned();
    }
    let a = v.abs();
    if a >= 1e15 {
        let sci = format!("{v:.2e}");
        let (mantissa, exp) = sci.split_once('e').unwrap_or((sci.as_str(), "0"));
        let mantissa = if mantissa.contains('.') { mantissa.trim_end_matches('0').trim_end_matches('.') } else { mantissa };
        return format!("{mantissa}e{exp}");
    }
    let dec = decimals.unwrap_or(if a >= 1000.0 { 0 } else if a >= 1.0 { 2 } else { 4 });
    let digits = format!("{a:.dec$}");
    let (int, frac) = match digits.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (digits.as_str(), None),
    };
    let mut out = String::with_capacity(digits.len() + 8);
    if v < 0.0 && digits.bytes().any(|b| (b'1'..=b'9').contains(&b)) {
        out.push('-');
    }
    let len = int.len();
    for (n, ch) in int.chars().enumerate() {
        if n > 0 && (len - n) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    if let Some(frac) = frac {
        out.push('.');
        out.push_str(frac);
    }
    out
}

fn fig_text(f: &Fig, dec: Option<usize>) -> String {
    match f {
        Fig::Num(v) => grouped(*v, dec),
        Fig::Text(t) => t.clone(),
    }
}

/// A number with its currency: the sign for a known one (`$1,250`), else
/// the code (`AED 1,250`).
pub(super) fn money(v: f64, cur: Option<&str>, dec: Option<usize>) -> String {
    let s = grouped(v, dec);
    match cur {
        None => s,
        Some(c) => match symbol(c) {
            Some(sym) => format!("{sym}{s}"),
            None => format!("{c} {s}"),
        },
    }
}

/// The big number's HTML and its plain text.
fn big_value(f: &Fig, cur: Option<&str>, unit: Option<&str>, dec: Option<usize>) -> (String, String) {
    let s = fig_text(f, dec);
    let sym = cur.and_then(symbol);
    let (pre, s) = match (cur, sym) {
        (Some(_), Some(sym)) => (String::new(), format!("{sym}{s}")),
        (Some(c), None) => (format!("<small>{}</small>", e(c)), s),
        (None, _) => (String::new(), s),
    };
    let plain = match f {
        Fig::Text(t) => t.clone(),
        Fig::Num(_) => format!("{}{}", sym.unwrap_or(""), fig_text(f, dec)),
    };
    let unit = unit.map(|u| format!("<small> {}</small>", e(u))).unwrap_or_default();
    (format!("{pre}{}{unit}", e(&s)), plain)
}

/// The change from `b` to `a`, in percent; 0 when it is not a finite number.
fn pct(a: f64, b: f64) -> f64 {
    let p = if b != 0.0 { (a - b) / b * 100.0 } else { 0.0 };
    if p.is_finite() {
        p
    } else {
        0.0
    }
}

/// `v` as a share of `total`, 0 to 1: 0 when the total is not positive or
/// either is not finite.
fn part(v: f64, total: f64) -> f64 {
    if !v.is_finite() || !total.is_finite() || total <= 0.0 {
        return 0.0;
    }
    let s = v / total;
    if s.is_finite() {
        s.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

/// Each value's share of their sum, 0 to 1. Scaled by the largest first,
/// so the sum cannot overflow; all 0 when there is nothing to share.
fn shares(values: &[f64]) -> Vec<f64> {
    let top = values.iter().copied().filter(|v| v.is_finite()).fold(0.0, f64::max);
    if top <= 0.0 {
        return vec![0.0; values.len()];
    }
    let scaled: Vec<f64> = values.iter().map(|v| if v.is_finite() { (v / top).max(0.0) } else { 0.0 }).collect();
    let sum: f64 = scaled.iter().sum();
    scaled.iter().map(|s| part(*s, sum)).collect()
}

fn sign(v: f64) -> &'static str {
    if v >= 0.0 {
        "+"
    } else {
        "−"
    }
}

// ------------------------------------------------------------------ times

/// Seconds, from seconds or milliseconds since the epoch.
fn seconds(ts: f64) -> f64 {
    if ts.abs() >= 1e11 {
        ts / 1000.0
    } else {
        ts
    }
}

fn utc(ts: f64) -> Option<DateTime<Utc>> {
    DateTime::<Utc>::from_timestamp(seconds(ts).floor() as i64, 0)
}

fn stamp(ts: f64, fmt: &str) -> String {
    utc(ts).map(|t| t.format(fmt).to_string()).unwrap_or_default()
}

/// "As of" text: the time alone on the day the card was made, else the
/// day and time.
fn asof_text(ts: f64, built_at_ms: i64) -> String {
    let Some(t) = utc(ts) else { return String::new() };
    let same = DateTime::<Utc>::from_timestamp_millis(built_at_ms).is_some_and(|b| b.date_naive() == t.date_naive());
    t.format(if same { "%H:%M UTC" } else { "%-d %b %H:%M UTC" }).to_string()
}

// ------------------------------------------------------------------- html

fn e(s: &str) -> String {
    escape(s)
}

fn head(cx: &Ctx, big_html: &str, plain: &str, chg: &str) -> String {
    let long = if plain.chars().count() > 9 { "long" } else { "" };
    let sub = cx.sub.map(|s| format!("<span>{}</span>", e(s))).unwrap_or_default();
    format!(r#"<section class="field"><div class="head">{}{sub}</div><h1 class="{long}">{big_html}</h1>{chg}</section>"#, e(cx.title))
}

fn note(d: &Obj) -> Result<String, String> {
    Ok(d.text("note")?.map(|n| format!(r#"<p class="note">{}</p>"#, e(n))).unwrap_or_default())
}

struct Row {
    label: String,
    value: String,
    note: Option<String>,
    tone: &'static str,
}

fn read_rows(d: &Obj) -> Result<Vec<Row>, String> {
    let Some(list) = d.list("rows")? else { return Ok(Vec::new()) };
    over("rows", list.len(), ROWS_MOST)?;
    list.iter()
        .enumerate()
        .map(|(i, v)| {
            let o = Obj::new(v, format!("rows[{i}]."))?;
            let tone = match o.text("tone")? {
                Some("up") => " up",
                Some("down") => " down",
                _ => "",
            };
            Ok(Row { label: o.shown("label")?, value: o.shown("value")?, note: o.text("note")?.map(str::to_owned), tone })
        })
        .collect()
}

fn rows_html(d: &Obj, rows: &[Row]) -> Result<String, String> {
    if rows.is_empty() {
        return Ok(String::new());
    }
    let mut out = format!("<h2>{}</h2><ul class=\"rows\">", e(d.text("rows_title")?.unwrap_or("Details")));
    for r in rows {
        let _ = write!(out, r#"<li><span class="l">{}</span><span class="v{}">{}</span>"#, e(&r.label), r.tone, e(&r.value));
        if let Some(n) = &r.note {
            let _ = write!(out, r#"<span class="n">{}</span>"#, e(n));
        }
        out.push_str("</li>");
    }
    out.push_str("</ul>");
    Ok(out)
}

/// The footer: the source, then when the data was as of (`asof`, seconds
/// or milliseconds) or when the card was made; the page script fills in
/// how long ago.
fn footer(d: &Obj, built_at_ms: i64) -> Result<String, String> {
    let source = d.text("source")?;
    let asof = d.number("asof")?;
    let mut left = source.map(|s| format!("{} · ", e(s))).unwrap_or_default();
    match asof {
        Some(ts) => {
            let _ = write!(left, "As of {}", e(&asof_text(ts, built_at_ms)));
        }
        None => {
            let made = DateTime::<Utc>::from_timestamp_millis(built_at_ms).map(|t| t.format("%H:%M UTC").to_string()).unwrap_or_default();
            let _ = write!(left, "Made {made}");
        }
    }
    let t = asof.map(|ts| seconds(ts).floor() as i64).unwrap_or(built_at_ms.div_euclid(1000));
    Ok(format!(r#"<footer><span>{left}</span><span id="ago" data-t="{t}"></span></footer>"#))
}

// ----------------------------------------------------------------- charts

/// A line through `pts`, evenly spaced, in the box at (`x0`, `y0`) sized
/// `w` by `h` less `pad`: the line's path, the area under it, and the last
/// point.
fn trace(pts: &[(f64, f64)], x0: f64, y0: f64, w: f64, h: f64, pad: f64) -> (String, String, (f64, f64)) {
    let one;
    let pts = if pts.len() == 1 {
        one = [pts[0], pts[0]];
        &one[..]
    } else {
        pts
    };
    // Values that are not finite are left out of the scale and drawn at the
    // middle.
    let lo = pts.iter().map(|p| p.1).filter(|v| v.is_finite()).fold(f64::INFINITY, f64::min);
    let hi = pts.iter().map(|p| p.1).filter(|v| v.is_finite()).fold(f64::NEG_INFINITY, f64::max);
    let (lo, hi) = if lo <= hi { (lo, hi) } else { (0.0, 0.0) };
    // Halves, so the span cannot overflow even from -1e308 to 1e308.
    let (lo2, hi2) = (lo / 2.0, hi / 2.0);
    let mut span = hi2 - lo2;
    if span == 0.0 {
        span = hi2.abs() * 0.01;
    }
    if span == 0.0 {
        span = 1.0;
    }
    let n = pts.len();
    let at = |i: usize, v: f64| {
        let x = x0 + pad + (w - 2.0 * pad) * i as f64 / (n.max(2) - 1) as f64;
        let t = (v / 2.0 - lo2) / span;
        let t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.5 };
        let y = y0 + pad + (h - 2.0 * pad) * (1.0 - t);
        (x, y)
    };
    let mut d = String::with_capacity(n * 14);
    for (i, p) in pts.iter().enumerate() {
        let (x, y) = at(i, p.1);
        let _ = write!(d, "{}{x:.1},{y:.1}", if i == 0 { "M" } else { " L" });
    }
    let first = at(0, pts.first().map_or(0.0, |p| p.1)).0;
    let last = at(n.saturating_sub(1), pts.last().map_or(0.0, |p| p.1));
    let area = format!("{d} L{:.1},{:.1} L{first:.1},{:.1} Z", last.0, y0 + h, y0 + h);
    (d, area, last)
}

/// A chart for the page, 360x150, with the first and last times under it
/// when `labels`.
fn line_svg(pts: &[(f64, f64)], colour: &str, labels: bool) -> String {
    let (w, h, pad) = (360.0, 150.0, 4.0);
    if pts.is_empty() {
        return String::new();
    }
    let (d, area, (lx, ly)) = trace(pts, 0.0, 0.0, w, h, pad);
    let mut out = format!(
        r#"<svg viewBox="0 0 {w} {}" role="img" aria-label="Chart"><path class="ar" d="{area}" fill="{colour}"/><path class="ln" d="{d}" stroke="{colour}"/><circle cx="{lx:.1}" cy="{ly:.1}" r="4.5" fill="{colour}"/>"#,
        h + if labels { 18.0 } else { 0.0 }
    );
    if labels {
        let (t0, t1) = (pts[0].0, pts[pts.len() - 1].0);
        let span = seconds(t1) - seconds(t0);
        let fmt = if span < 2.0 * 86400.0 {
            "%H:%M"
        } else if span < 400.0 * 86400.0 {
            "%-d %b"
        } else {
            "%b %Y"
        };
        let _ = write!(out, r#"<text x="{pad}" y="{}">{}</text><text x="{}" y="{}" text-anchor="end">{}</text>"#, h + 15.0, e(&stamp(t0, fmt)), w - pad, h + 15.0, e(&stamp(t1, fmt)));
    }
    out.push_str("</svg>");
    out
}

/// A donut of `(value, colour)` slices, 150 across.
fn donut_svg(items: &[(f64, &str)]) -> String {
    let (size, hole) = (150.0_f64, 0.58);
    let fracs = shares(&items.iter().map(|i| i.0).collect::<Vec<_>>());
    let (r, c) = (size / 2.0, size / 2.0);
    let rr = r * (1.0 + hole) / 2.0;
    let sw = r * (1.0 - hole);
    let circ = 2.0 * std::f64::consts::PI * rr;
    let gap = if items.len() > 1 { 2.0 } else { 0.0 };
    let mut acc = 0.0;
    let mut segs = String::new();
    for ((_, colour), frac) in items.iter().zip(fracs) {
        let _ = write!(
            segs,
            r#"<circle cx="{c}" cy="{c}" r="{rr:.2}" fill="none" stroke="{colour}" stroke-width="{sw:.2}" stroke-dasharray="{:.2} {circ:.2}" stroke-dashoffset="{:.2}" transform="rotate(-90 {c} {c})"/>"#,
            (frac * circ - gap).max(0.1),
            0.0 - acc * circ
        );
        acc += frac;
    }
    format!(r#"<svg viewBox="0 0 {size} {size}" role="img" aria-label="Breakdown">{segs}</svg>"#)
}

// -------------------------------------------------------------- templates

/// Ranges in the order a person reads them; others after, by name.
fn range_rank(name: &str) -> usize {
    const ORDER: [&str; 14] = ["1H", "1D", "5D", "1W", "2W", "1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y", "10Y", "MAX"];
    ORDER.iter().position(|r| r.eq_ignore_ascii_case(name)).unwrap_or(ORDER.len())
}

/// Points: `[x, v]` pairs, or (unless `pairs`) bare values at their index.
fn points(list: &[Value], at: &str, pairs: bool) -> Result<Vec<(f64, f64)>, String> {
    if list.len() > POINTS_MOST {
        return Err(format!("`{at}` has {} points; at most {POINTS_MOST} are allowed", list.len()));
    }
    list.iter()
        .enumerate()
        .map(|(i, p)| match p {
            Value::Array(xy) if xy.len() == 2 => match (number(&xy[0]), number(&xy[1])) {
                (Some(x), Some(v)) => Ok((x, v)),
                _ => Err(format!("`{at}[{i}]` must be two numbers, [time, value]")),
            },
            other if !pairs => number(other).map(|v| (i as f64, v)).ok_or_else(|| format!("`{at}[{i}]` must be a number")),
            _ => Err(format!("`{at}[{i}]` must be [time, value]")),
        })
        .collect()
}

struct Range<'a> {
    name: &'a str,
    pts: Vec<(f64, f64)>,
    ch: f64,
    p: f64,
    lo: f64,
    hi: f64,
}

fn t_price(cx: &Ctx) -> Result<Out, String> {
    let d = &cx.d;
    let value = d.need_number("value")?;
    let cur = d.text("currency")?;
    let dec = d.decimals()?;
    let series = match d.get("series") {
        Some(Value::Object(m)) if !m.is_empty() => m,
        Some(Value::Object(_)) | None => return Err("`series` is missing: give at least one range, e.g. {\"1M\": {\"points\": [[time, value], ...]}}".into()),
        Some(_) => return Err("`series` must be an object of ranges, e.g. {\"1M\": {\"points\": [[time, value], ...]}}".into()),
    };
    over("series", series.len(), RANGES_MOST)?;
    let mut ranges = Vec::with_capacity(series.len());
    for (name, s) in series {
        // A range is known by its name trimmed, here and on the page.
        let name = name.trim();
        let n = name.chars().count();
        if n == 0 || n > RANGE_NAME_MOST {
            return Err(format!("each `series` range needs a name of 1 to {RANGE_NAME_MOST} characters (1D, 1M, 1Y...)"));
        }
        if ranges.iter().any(|r: &Range<'_>| r.name == name) {
            return Err(format!("two `series` ranges are named {name}"));
        }
        let at = format!("series.{name}");
        let (list, prev) = match s {
            Value::Array(a) => (a.as_slice(), None),
            Value::Object(_) => {
                let o = Obj::new(s, format!("{at}."))?;
                (o.list("points")?.unwrap_or(&[]), o.number("prev")?)
            }
            _ => return Err(format!("`{at}` must be an object with `points`")),
        };
        let pts = points(list, &format!("{at}.points"), true)?;
        if pts.is_empty() {
            return Err(format!("`{at}.points` needs at least one [time, value] point"));
        }
        let base = prev.filter(|p| *p != 0.0).unwrap_or(pts[0].1);
        let lo = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
        let hi = pts.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
        ranges.push(Range { name, pts, ch: value - base, p: pct(value, base), lo, hi });
    }
    ranges.sort_by(|a, b| (range_rank(a.name), a.name).cmp(&(range_rank(b.name), b.name)));
    let wanted = d.text("range")?.unwrap_or("1M");
    let on = ranges.iter().position(|r| r.name == wanted).unwrap_or(0);
    let (mut tabs, mut charts, mut chgs, mut hls) = (String::new(), String::new(), String::new(), String::new());
    for (k, r) in ranges.iter().enumerate() {
        let name = e(r.name);
        let cls = if k == on { " on" } else { "" };
        let colour = if r.ch >= 0.0 { "var(--up)" } else { "var(--down)" };
        let _ = write!(tabs, r#"<button type="button" data-r="{name}" aria-pressed="{}">{name}</button>"#, k == on);
        let mut pts = r.pts.clone();
        if let Some(last) = pts.last().copied() {
            if (last.1 - value).abs() > 1e-9 {
                pts.push((last.0 + 1.0, value));
            }
        }
        let _ = write!(charts, r#"<div class="rng{cls}" data-r="{name}">{}</div>"#, line_svg(&pts, colour, true));
        let s = sign(r.ch);
        let _ = write!(chgs, r#"<div class="rng chg{cls}" data-r="{name}"><b>{s}{:.2}%</b><span>{s}{} over {name}</span></div>"#, r.p.abs(), e(&money(r.ch.abs(), cur, dec)));
        let _ = write!(hls, r#"<div class="rng hl{cls}" data-r="{name}"><span>Low <b>{}</b></span><span>High <b>{}</b></span></div>"#, e(&money(r.lo, cur, dec)), e(&money(r.hi, cur, dec)));
    }
    let (bv, plain) = big_value(&Fig::Num(value), cur, None, dec);
    let mut body = head(cx, &bv, &plain, &chgs);
    let _ = write!(body, r#"<div class="tabs" role="group" aria-label="Range">{tabs}</div><div class="chart">{charts}</div>{hls}"#);
    let rows = read_rows(d)?;
    body.push_str(&rows_html(d, &rows)?);
    body.push_str(&note(d)?);
    let r = &ranges[on];
    let s = sign(r.ch);
    let meta = meta(format!("{} {plain}", cx.title), format!("{s}{:.2}% over {}", r.p.abs(), r.name), cx.title, format!("{plain}  {s}{:.2}%", r.p.abs()));
    let og = Og {
        kicker: format!("{} · {}", cx.title, r.name),
        big: plain,
        line: format!("{s}{:.2}%  {s}{}", r.p.abs(), money(r.ch.abs(), cur, dec)),
        tone: Some(r.ch >= 0.0),
        chart: r.pts.clone(),
        foot: rows.first().map(|row| format!("{}  {}", row.label, row.value)).or_else(|| cx.sub.map(str::to_owned)).unwrap_or_default(),
        ..Og::default()
    };
    Ok(Out { body, meta, og })
}

fn t_stat(cx: &Ctx) -> Result<Out, String> {
    let d = &cx.d;
    let value = d.figure("value")?.ok_or("`value` is missing")?;
    let (cur, unit, dec) = (d.text("currency")?, d.text("unit")?, d.decimals()?);
    let (bv, plain) = big_value(&value, cur, unit, dec);
    let change_note = d.text("change_note")?;
    let (ctext, tone) = match d.figure("change")? {
        Some(Fig::Num(c)) => (format!("{}{:.1}%", sign(c), c.abs()), Some(c >= 0.0)),
        Some(Fig::Text(t)) => (t, None),
        None => (String::new(), None),
    };
    let chg = if ctext.is_empty() {
        String::new()
    } else {
        let n = change_note.map(|n| format!("<span>{}</span>", e(n))).unwrap_or_default();
        format!(r#"<div class="chg"><b>{}</b>{n}</div>"#, e(&ctext))
    };
    let mut body = head(cx, &bv, &plain, &chg);
    if let Some(list) = d.list("points")? {
        let pts = points(list, "points", false)?;
        if pts.len() >= 2 {
            let _ = write!(body, r#"<div class="chart" style="padding-top:22px">{}</div>"#, line_svg(&pts, "var(--ink)", false));
        }
    }
    let mut chips = Vec::new();
    if let Some(list) = d.list("stats")? {
        over("stats", list.len(), STATS_MOST)?;
        if !list.is_empty() {
            let _ = write!(body, r#"<h2>{}</h2><div class="stats">"#, e(d.text("stats_title")?.unwrap_or("Details")));
            for (i, v) in list.iter().enumerate() {
                let o = Obj::new(v, format!("stats[{i}]."))?;
                let (label, value) = (o.shown("label")?, o.shown("value")?);
                let _ = write!(body, "<div><b>{}</b><span>{}</span></div>", e(&value), e(&label));
                if chips.len() < 3 {
                    chips.push((label, value));
                }
            }
            body.push_str("</div>");
        }
    }
    let rows = read_rows(d)?;
    body.push_str(&rows_html(d, &rows)?);
    body.push_str(&note(d)?);
    let unit_s = unit.map(|u| format!(" {u}")).unwrap_or_default();
    let sub = cx.sub.unwrap_or("");
    let said = if ctext.is_empty() { String::new() } else { format!("{ctext} {}", change_note.unwrap_or("")).trim().to_owned() };
    let description = if said.is_empty() { sub.to_owned() } else { said };
    let subcaption = format!("{plain}{unit_s}{}", if ctext.is_empty() { String::new() } else { format!("  {ctext}") });
    let line = format!("{ctext}  {}", change_note.unwrap_or("")).trim().to_owned();
    let meta = meta(format!("{}: {plain}{unit_s}", cx.title), description, cx.title, subcaption);
    let og = Og { kicker: cx.title.to_owned(), big: format!("{plain}{unit_s}"), line: if line.is_empty() { sub.to_owned() } else { line }, tone, chips, ..Og::default() };
    Ok(Out { body, meta, og })
}

struct Opt<'a> {
    name: &'a str,
    values: Vec<(&'a str, String)>,
    note: Option<&'a str>,
}

impl Opt<'_> {
    fn value(&self, field: &str) -> Option<&str> {
        self.values.iter().find(|(k, _)| *k == field).map(|(_, v)| v.as_str())
    }
}

fn t_compare(cx: &Ctx) -> Result<Out, String> {
    let d = &cx.d;
    let list = d.list("options")?.unwrap_or(&[]);
    if !(OPTIONS_LEAST..=OPTIONS_MOST).contains(&list.len()) {
        return Err(format!("`options` needs {OPTIONS_LEAST} to {OPTIONS_MOST} options, got {}", list.len()));
    }
    let mut opts = Vec::with_capacity(list.len());
    for (i, v) in list.iter().enumerate() {
        let o = Obj::new(v, format!("options[{i}]."))?;
        let mut values = Vec::new();
        match o.get("values") {
            None => {}
            Some(Value::Object(m)) => {
                over(&o.name("values"), m.len(), FIELDS_MOST)?;
                for (k, v) in m {
                    values.push((capped(k.as_str(), "a field name")?, shown_value(v, &format!("options[{i}].values.{k}"))?));
                }
            }
            Some(_) => return Err(format!("`options[{i}].values` must be an object of field: value")),
        }
        opts.push(Opt { name: o.need_text("name")?, values, note: o.text("note")? });
    }
    let fields: Vec<&str> = match d.list("fields")? {
        Some(list) => {
            over("fields", list.len(), FIELDS_MOST)?;
            list.iter().enumerate().map(|(i, f)| f.as_str().map(str::trim).filter(|f| !f.is_empty()).ok_or_else(|| format!("`fields[{i}]` must be text"))).collect::<Result<_, _>>()?
        }
        None => {
            let mut seen: Vec<&str> = Vec::new();
            for (k, _) in opts.iter().flat_map(|o| o.values.iter()) {
                if !seen.contains(k) {
                    seen.push(*k);
                }
            }
            seen.truncate(FIELDS_MOST);
            seen
        }
    };
    for f in &fields {
        capped(f, "fields")?;
    }
    let best_by = d.text("best_by")?;
    let mut best = match d.get("best") {
        None => None,
        Some(Value::Number(n)) => Some(n.as_u64().map(|i| i as usize).filter(|i| *i < opts.len()).ok_or_else(|| format!("`best` must be an option's index (0 to {}) or its name", opts.len() - 1))?),
        Some(Value::String(s)) => Some(opts.iter().position(|o| o.name == s.trim()).ok_or("`best` names no option: give an option's exact name or index")?),
        Some(_) => return Err("`best` must be an option's index or its name".into()),
    };
    if let (None, Some(key)) = (best, best_by) {
        let max = match d.text("best_dir")? {
            None | Some("min") => false,
            Some("max") => true,
            Some(_) => return Err("`best_dir` must be \"min\" or \"max\"".into()),
        };
        let mut pick: Option<(f64, usize)> = None;
        for (i, o) in opts.iter().enumerate() {
            let Some(v) = o.value(key).and_then(loose_number) else { continue };
            let better = match pick {
                None => true,
                Some((p, _)) => (max && v >= p) || (!max && v < p),
            };
            if better {
                pick = Some((v, i));
            }
        }
        best = pick.map(|(_, i)| i);
    }
    let best_label = d.text("best_label")?.unwrap_or("Best pick");
    let mut lis = String::new();
    for (i, o) in opts.iter().enumerate() {
        let b = best == Some(i);
        let tag = if b { format!(r#"<span class="tag">{}</span>"#, e(best_label)) } else { String::new() };
        let _ = write!(lis, r#"<li class="{}"><div class="top"><span class="nm">{}</span>{tag}</div><dl>"#, if b { "best" } else { "" }, e(o.name));
        for f in &fields {
            let _ = write!(lis, "<div><dt>{}</dt><dd>{}</dd></div>", e(f), e(o.value(f).unwrap_or("–")));
        }
        lis.push_str("</dl>");
        if let Some(n) = o.note {
            let _ = write!(lis, r#"<p class="on">{}</p>"#, e(n));
        }
        lis.push_str("</li>");
    }
    let n = opts.len();
    let win = best.map(|i| &opts[i]);
    let big = win.map(|w| w.name.to_owned()).unwrap_or_else(|| format!("{n} options"));
    let sub = d.text("verdict")?.map(str::to_owned).unwrap_or_else(|| if win.is_some() { format!("Best of {n}") } else { String::new() });
    let chg = if sub.is_empty() { String::new() } else { format!(r#"<div class="chg"><span>{}</span></div>"#, e(&sub)) };
    let mut body = head(cx, &e(&big), &big, &chg);
    let _ = write!(body, r#"<h2>{}</h2><ul class="opts">{lis}</ul>"#, e(d.text("list_title")?.unwrap_or("Side by side")));
    body.push_str(&note(d)?);
    let key = best_by.or(fields.first().copied());
    let chips: Vec<(String, String)> = opts.iter().take(3).map(|o| (o.name.to_owned(), key.and_then(|k| o.value(k)).unwrap_or("").to_owned())).collect();
    let meta = meta(
        win.map(|w| format!("{}: {}", cx.title, w.name)).unwrap_or_else(|| cx.title.to_owned()),
        if sub.is_empty() { format!("{n} options") } else { sub.clone() },
        cx.title,
        win.map(|w| format!("{} wins", w.name)).unwrap_or_else(|| format!("{n} options")),
    );
    let og = Og { kicker: cx.title.to_owned(), big, line: sub, chips, best_chip: best.filter(|b| *b < 3), ..Og::default() };
    Ok(Out { body, meta, og })
}

fn t_list(cx: &Ctx) -> Result<Out, String> {
    let d = &cx.d;
    let list = d.need_list("items", 1, ITEMS_MOST)?;
    struct Item {
        text: String,
        done: bool,
        value: String,
        note: Option<String>,
    }
    let mut items = Vec::with_capacity(list.len());
    let mut check = d.flag("checklist", false)?;
    for (i, v) in list.iter().enumerate() {
        items.push(match v {
            Value::String(_) | Value::Number(_) => Item { text: shown_value(v, &format!("items[{i}]"))?, done: false, value: String::new(), note: None },
            Value::Object(_) => {
                let o = Obj::new(v, format!("items[{i}]."))?;
                check |= o.get("done").is_some();
                Item { text: o.need_text("text")?.to_owned(), done: o.flag("done", false)?, value: o.shown("value")?, note: o.text("note")?.map(str::to_owned) }
            }
            _ => return Err(format!("`items[{i}]` must be text or {{text, done, value, note}}")),
        });
    }
    let n = items.len();
    let n_done = items.iter().filter(|i| i.done).count();
    let mut lis = String::new();
    for i in &items {
        let _ = write!(lis, r#"<li class="{}">{}<span class="l">{}</span><span class="v">{}</span>"#, if i.done { "done" } else { "" }, if check { r#"<span class="box"></span>"# } else { "" }, e(&i.text), e(&i.value));
        if let Some(note) = &i.note {
            let _ = write!(lis, r#"<span class="n">{}</span>"#, e(note));
        }
        lis.push_str("</li>");
    }
    let big = if check { format!("{n_done} of {n}") } else { n.to_string() };
    let sub = cx.sub.unwrap_or(if check { "done" } else { "items" });
    let mut body = format!(r#"<section class="field"><div class="head">{}</div><h1>{}</h1><div class="chg"><span>{}</span></div></section>"#, e(cx.title), e(&big), e(sub));
    if check {
        let _ = write!(
            body,
            r#"<div class="tabs" style="padding-bottom:4px"><div style="flex:1;height:8px;border-radius:4px;background:var(--well);overflow:hidden"><div style="height:100%;width:{:.0}%;background:var(--ink);border-radius:4px"></div></div></div>"#,
            100.0 * n_done as f64 / n as f64
        );
    }
    let _ = write!(body, r#"<h2>{}</h2><ul class="rows{}">{lis}</ul>"#, e(d.text("list_title")?.unwrap_or("Items")), if check { " check" } else { "" });
    body.push_str(&note(d)?);
    let next = items.iter().find(|i| check && !i.done).map(|i| i.text.as_str());
    let first: Vec<&str> = items.iter().take(3).map(|i| i.text.as_str()).collect();
    let meta = meta(
        format!("{}: {big} {sub}", cx.title).trim().to_owned(),
        next.map(|t| format!("Next: {t}")).unwrap_or_else(|| first.join(", ")),
        cx.title,
        format!("{big} {sub}"),
    );
    let og = Og {
        kicker: cx.title.to_owned(),
        big: format!("{big} {sub}"),
        line: next.map(|t| format!("Next: {t}")).unwrap_or_else(|| first.join(" · ")),
        progress: check.then_some(n_done as f64 / n as f64),
        ..Og::default()
    };
    Ok(Out { body, meta, og })
}

fn t_timeline(cx: &Ctx) -> Result<Out, String> {
    let d = &cx.d;
    let list = d.need_list("events", 1, EVENTS_MOST)?;
    struct Event<'a> {
        when: String,
        text: &'a str,
        note: Option<&'a str>,
        state: Option<&'a str>,
    }
    let mut ev = Vec::with_capacity(list.len());
    for (i, v) in list.iter().enumerate() {
        let o = Obj::new(v, format!("events[{i}]."))?;
        ev.push(Event { when: o.shown("when")?, text: o.need_text("text")?, note: o.text("note")?, state: o.text("state")? });
    }
    let n = ev.len();
    let now = ev.iter().position(|x| x.state == Some("now")).or_else(|| ev.iter().position(|x| x.state != Some("done"))).unwrap_or(n - 1);
    let mut lis = String::new();
    for (i, x) in ev.iter().enumerate() {
        let st = match x.state {
            Some("done") => "done",
            Some("now") => "now",
            Some(_) => "",
            None if i < now => "done",
            None if i == now => "now",
            None => "",
        };
        let _ = write!(lis, r#"<li class="{st}"><span class="w">{}</span><span class="t">{}</span>"#, e(&x.when), e(x.text));
        if let Some(note) = x.note {
            let _ = write!(lis, r#"<span class="n">{}</span>"#, e(note));
        }
        lis.push_str("</li>");
    }
    let cur = &ev[now];
    let given = d.text("big")?;
    let big = given.unwrap_or(cur.text);
    let chg = if !cur.when.is_empty() && given.is_none() { format!(r#"<div class="chg"><span>{}</span></div>"#, e(&cur.when)) } else { String::new() };
    let mut body = head(cx, &e(big), big, &chg);
    let _ = write!(body, r#"<h2>{}</h2><ol class="tl">{lis}</ol>"#, e(d.text("list_title")?.unwrap_or("Timeline")));
    body.push_str(&note(d)?);
    let next = ev.get(now + 1).map(|x| x.text);
    let meta = meta(format!("{}: {big}", cx.title), next.map(|t| format!("Then: {t}")).unwrap_or_else(|| format!("Step {} of {n}", now + 1)), cx.title, big.to_owned());
    let og = Og {
        kicker: cx.title.to_owned(),
        big: big.to_owned(),
        line: next.map(|t| format!("Then: {t}")).unwrap_or_default(),
        progress: Some((now + 1) as f64 / n as f64),
        steps: Some((n, now)),
        ..Og::default()
    };
    Ok(Out { body, meta, og })
}

fn t_breakdown(cx: &Ctx) -> Result<Out, String> {
    let d = &cx.d;
    let list = d.need_list("items", 1, ITEMS_MOST)?;
    struct Part<'a> {
        label: &'a str,
        value: f64,
        colour: Option<&'a str>,
    }
    let mut items = Vec::with_capacity(list.len());
    for (i, v) in list.iter().enumerate() {
        let o = Obj::new(v, format!("items[{i}]."))?;
        let value = o.need_number("value")?;
        if value < 0.0 {
            return Err(format!("`items[{i}].value` must not be negative"));
        }
        let colour = match o.get("colour").or_else(|| o.get("color")) {
            // No orange outside the logo: an orange colour is the palette's.
            Some(Value::String(c)) if hex_colour(c.trim()) && !orange(c.trim()) => Some(c.trim()),
            _ => None,
        };
        items.push(Part { label: o.need_text("label")?, value, colour });
    }
    if d.flag("sort", true)? {
        items.sort_by(|a, b| b.value.total_cmp(&a.value));
    }
    let colours: Vec<&str> = items.iter().enumerate().map(|(k, i)| i.colour.unwrap_or(PALETTE[k % PALETTE.len()])).collect();
    let (cur, unit, dec) = (d.text("currency")?, d.text("unit")?, d.decimals()?);
    let unit_s = unit.map(|u| format!(" {u}")).unwrap_or_default();
    let fmt = |v: f64| format!("{}{unit_s}", money(v, cur, dec));
    // Each item's share, 0 to 1, finite whatever the values; and the
    // largest, the full bar.
    let fracs = shares(&items.iter().map(|i| i.value).collect::<Vec<_>>());
    let tot = match d.number("total")? {
        Some(t) => t,
        None => items.iter().map(|i| i.value).sum(),
    };
    let top = items.iter().map(|i| i.value).fold(0.0, f64::max);
    let (bv, plain) = big_value(&Fig::Num(tot), cur, unit, dec);
    let chg = format!(r#"<div class="chg"><span>{}</span></div>"#, e(d.text("total_label")?.unwrap_or("Total")));
    let mut body = head(cx, &bv, &plain, &chg);
    let _ = write!(body, "<h2>{}</h2>", e(d.text("list_title")?.unwrap_or("Breakdown")));
    let share = |k: usize| 100.0 * fracs.get(k).copied().unwrap_or(0.0);
    if d.text("kind")? == Some("donut") {
        let slices: Vec<(f64, &str)> = items.iter().zip(&colours).map(|(i, c)| (i.value, *c)).collect();
        let mut legend = String::new();
        for (k, (i, c)) in items.iter().zip(&colours).enumerate() {
            let _ = write!(legend, r#"<li><i style="background:{c}"></i>{}<span>{:.0}%</span></li>"#, e(i.label), share(k));
        }
        let _ = write!(body, r#"<div class="donut">{}<ul>{legend}</ul></div>"#, donut_svg(&slices));
    } else {
        body.push_str(r#"<ul class="bars">"#);
        for (k, (i, c)) in items.iter().zip(&colours).enumerate() {
            let _ = write!(
                body,
                r#"<li><div class="bl">{}<span>{}<em>{:.0}%</em></span></div><div class="tr"><div class="fl" style="width:{:.1}%;background:{c}"></div></div></li>"#,
                e(i.label),
                e(&fmt(i.value)),
                share(k),
                100.0 * part(i.value, top)
            );
        }
        body.push_str("</ul>");
    }
    body.push_str(&note(d)?);
    let t0 = &items[0];
    let mut description = format!("{} {:.0}%", t0.label, share(0));
    if let Some(t1) = items.get(1) {
        let _ = write!(description, ", {} {:.0}%", t1.label, share(1));
    }
    let meta = meta(format!("{}: {}", cx.title, fmt(tot)), description.clone(), cx.title, format!("{} · {} {:.0}%", fmt(tot), t0.label, share(0)));
    let segments: Vec<(f64, String)> = fracs.iter().zip(&colours).map(|(f, c)| (*f, (*c).to_owned())).collect();
    let og = Og { kicker: cx.title.to_owned(), big: format!("{plain}{unit_s}"), line: description, segments, ..Og::default() };
    Ok(Out { body, meta, og })
}

// ------------------------------------------------------------------ pages

const CSS: &str = r##"
:root{--ground:#F3F0EA;--card:#ffffff;--ink:#1B1917;--soft:#6B665E;--well:#EFEBE3;--up:#0f7b3f;--down:#B3261E;
color-scheme:light dark;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",sans-serif}
@media (prefers-color-scheme:dark){:root{--ground:#141413;--card:#1D1C1A;--ink:#F2EFE9;--soft:#A39E95;--well:#2A2926;--up:#3ccf7a;--down:#E06C75}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--ground);color:var(--ink);min-height:100svh;display:flex;justify-content:center;
padding:max(16px,env(safe-area-inset-top)) 16px calc(env(safe-area-inset-bottom) + 72px);-webkit-font-smoothing:antialiased}
main{width:100%;max-width:420px;align-self:flex-start;background:var(--card);border-radius:28px;overflow:hidden}
.field{background:var(--field);color:var(--field-ink);padding:20px 24px 22px}
.head{display:flex;flex-direction:column;gap:3px;font-size:16px;font-weight:650;line-height:1.25;overflow-wrap:anywhere}
.head span{font-size:13px;font-weight:500;opacity:.68}
h1{font-size:64px;line-height:.98;letter-spacing:-.045em;font-weight:700;margin-top:16px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
h1.long{font-size:46px;letter-spacing:-.035em}
h1 small{font-size:.42em;font-weight:600;letter-spacing:-.01em;margin-right:4px}
.chg{font-size:18px;font-weight:600;margin-top:10px;font-variant-numeric:tabular-nums;display:flex;gap:10px;flex-wrap:wrap;align-items:baseline}
.chg b{background:var(--field-ink);color:var(--field);border-radius:999px;padding:3px 10px;font-weight:650}
.chg span{opacity:.75;font-weight:500;font-size:16px}
.tabs{display:flex;gap:6px;padding:18px 20px 0}
.tabs button{flex:1;font:inherit;font-size:15px;font-weight:600;color:var(--ink);background:var(--well);border:0;border-radius:999px;padding:9px 0;
font-variant-numeric:tabular-nums;cursor:pointer;transition:transform .12s}
.tabs button:active{transform:scale(.95)}
.tabs button[aria-pressed=true]{background:var(--ink);color:var(--card)}
.chart{padding:14px 20px 4px}
.chart svg{display:block;width:100%;height:auto;overflow:visible}
.chart .ln{fill:none;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.chart .ar{opacity:.12}
.chart text{font-size:11px;fill:var(--soft);font-variant-numeric:tabular-nums}
.rng{display:none}.rng.on{display:block}.chg.rng.on,.hl.rng.on{display:flex}.hl.rng:not(.on),.chg.rng:not(.on){display:none}
.hl{display:flex;justify-content:space-between;padding:6px 24px 0;font-size:14px;color:var(--soft);font-variant-numeric:tabular-nums}
.hl b{color:var(--ink);font-weight:600}
h2{font-size:17px;font-weight:650;padding:24px 24px 10px;letter-spacing:-.01em}
ul.rows{list-style:none;padding:0 16px}
ul.rows li{display:grid;grid-template-columns:1fr auto;gap:2px 12px;align-items:baseline;padding:11px 12px;border-radius:16px}
ul.rows li:nth-child(odd){background:var(--well)}
.rows .l{font-size:16px;font-weight:600;min-width:0;overflow-wrap:anywhere}
.rows .v{font-size:17px;font-weight:650;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.rows .n{grid-column:1/-1;font-size:13px;color:var(--soft);line-height:1.35}
.rows .v.up{color:var(--up)}.rows .v.down{color:var(--down)}
ul.check li{grid-template-columns:28px 1fr auto}
ul.check .box{width:24px;height:24px;border-radius:8px;background:var(--card);display:grid;place-items:center;align-self:center}
ul.check li:nth-child(even) .box{background:var(--well)}
ul.check li.done .box{background:var(--ink)}
ul.check li.done .box::after{content:"";width:10px;height:5px;border:solid var(--card);border-width:0 0 2.5px 2.5px;transform:translateY(-1px) rotate(-45deg)}
ul.check li.done .l{color:var(--soft);text-decoration:line-through;text-decoration-thickness:1.5px}
ul.check .n{grid-column:2/-1}
.opts{list-style:none;padding:0 16px;display:grid;gap:8px}
.opts li{border-radius:20px;background:var(--well);padding:14px 16px 16px}
.opts li.best{background:var(--field);color:var(--field-ink)}
.opts .top{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.opts .nm{font-size:18px;font-weight:700;letter-spacing:-.01em;min-width:0;overflow-wrap:anywhere}
.opts .tag{font-size:13px;font-weight:650;background:var(--field-ink);color:var(--field);border-radius:999px;padding:3px 9px;white-space:nowrap}
.opts dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:10px 12px;margin-top:12px}
.opts dt{font-size:12px;opacity:.7;font-weight:500}
.opts dd{font-size:17px;font-weight:650;font-variant-numeric:tabular-nums;margin-top:2px}
.opts .on{font-size:14px;margin-top:10px;line-height:1.4;opacity:.85}
ol.tl{list-style:none;padding:4px 24px 0}
ol.tl li{display:grid;grid-template-columns:14px 1fr;gap:0 14px;position:relative;padding-bottom:18px}
ol.tl li::before{content:"";width:14px;height:14px;border-radius:50%;background:var(--well);margin-top:4px;grid-row:1/4}
ol.tl li::after{content:"";position:absolute;left:5px;top:22px;bottom:2px;width:4px;border-radius:2px;background:var(--well)}
ol.tl li:last-child::after{display:none}
ol.tl li.done::before{background:var(--ink)}
ol.tl li.now::before{background:var(--field);box-shadow:0 0 0 4px var(--ink)}
ol.tl .w{font-size:13px;color:var(--soft);font-weight:600;font-variant-numeric:tabular-nums}
ol.tl .t{font-size:17px;font-weight:600;line-height:1.3;margin-top:1px}
ol.tl li.now .t{font-weight:750}
ol.tl .n{font-size:14px;color:var(--soft);line-height:1.4;margin-top:2px}
.bars{list-style:none;padding:0 24px;display:grid;gap:14px}
.bars .bl{display:flex;justify-content:space-between;gap:12px;font-size:15px;font-weight:600}
.bars .bl span{font-variant-numeric:tabular-nums;white-space:nowrap}
.bars .bl em{font-style:normal;color:var(--soft);font-weight:500;margin-left:6px}
.bars .tr{height:12px;border-radius:6px;background:var(--well);margin-top:6px;overflow:hidden}
.bars .fl{height:100%;border-radius:6px}
.donut{display:grid;grid-template-columns:150px 1fr;gap:18px;align-items:center;padding:4px 24px 0}
.donut svg{width:150px;height:150px;display:block}
.donut ul{list-style:none;display:grid;gap:9px}
.donut li{display:grid;grid-template-columns:12px 1fr auto;gap:8px;align-items:center;font-size:14px;font-weight:600}
.donut li i{width:12px;height:12px;border-radius:4px}
.donut li span{font-variant-numeric:tabular-nums;color:var(--soft)}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:0 16px}
.stats div{background:var(--well);border-radius:18px;padding:12px 14px}
.stats b{display:block;font-size:22px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.stats span{font-size:13px;color:var(--soft);font-weight:500}
.note{padding:18px 24px 4px;font-size:15px;line-height:1.5;color:var(--soft)}
footer{margin:0 24px;padding:18px 0 22px;font-size:13px;color:var(--soft);display:flex;justify-content:space-between;gap:12px;font-variant-numeric:tabular-nums}
footer span:first-child{min-width:0}footer span+span{white-space:nowrap}
@media (max-width:360px){body{padding-left:8px;padding-right:8px}.field,h2,.note,.hl,.donut{padding-left:18px;padding-right:18px}
.tabs,.chart{padding-left:14px;padding-right:14px}h1{font-size:54px}h1.long{font-size:40px}footer{margin:0 18px}
.donut{grid-template-columns:120px 1fr}.donut svg{width:120px;height:120px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
"##;

/// Range tabs, and how long ago the data was as of.
const SCRIPT: &str = r##"<script>
document.querySelectorAll('.tabs button').forEach(b=>b.addEventListener('click',()=>{
document.querySelectorAll('.tabs button').forEach(x=>x.setAttribute('aria-pressed',x===b));
document.querySelectorAll('[data-r]').forEach(x=>x.classList.toggle('on',x.dataset.r===b.dataset.r));}));
const a=document.getElementById('ago');if(a){const m=Math.round((Date.now()/1000-a.dataset.t)/60);
a.textContent=m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':'';}
</script>
"##;

fn document(title: &str, head_extra: &str, field: &str, ink: &str, main: &str, script: bool) -> String {
    let mut out = String::with_capacity(CSS.len() + SCRIPT.len() + head_extra.len() + main.len() + 512);
    out.push_str("<!doctype html>\n<html lang=\"en\"><head>\n<meta charset=\"utf-8\">\n");
    out.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n");
    let _ = writeln!(out, "<title>{}</title>", e(title));
    if !head_extra.is_empty() {
        out.push_str(head_extra);
        out.push('\n');
    }
    let _ = write!(out, "<style>:root{{--field:{field};--field-ink:{ink}}}");
    out.push_str(CSS);
    out.push_str("</style>\n</head><body><main>\n");
    out.push_str(main);
    out.push_str("\n</main>\n");
    if script {
        out.push_str(SCRIPT);
    }
    out.push_str("</body></html>\n");
    out
}

/// The whole page: the head (`head_extra` put in as given: the caller's
/// already-escaped Open Graph tags), the house CSS with the card's header
/// colour, `<main>` holding the body, and the range-tab and "min ago"
/// script.
pub fn page_html(rendered: &Rendered, title: &str, head_extra: &str) -> String {
    let field = if hex_colour(&rendered.field) { rendered.field.as_str() } else { HOUSE };
    let ink = if hex_colour(&rendered.field_ink) { rendered.field_ink.as_str() } else { ink_for(field) };
    document(title, head_extra, field, ink, &rendered.body, true)
}

/// A page in the house style for anything not a template (previews,
/// locked, expired): `inner_html` put inside `<main>` as given (the caller
/// escapes it).
pub fn plain_page(title: &str, head_extra: &str, inner_html: &str) -> String {
    document(title, head_extra, HOUSE, ink_for(HOUSE), inner_html, false)
}

// --------------------------------------------------------------- pictures

/// What the link-preview picture shows, after `qcard`'s `og_doc`: a
/// kicker, the big figure, a line, then at the foot one of a chart, chips,
/// a segment bar, steps or a progress bar, then a footer line.
#[derive(Default)]
struct Og {
    kicker: String,
    big: String,
    line: String,
    /// A rise (`true`) or fall: the line's first part in a badge.
    tone: Option<bool>,
    chart: Vec<(f64, f64)>,
    /// `(label, value)`, at most three shown.
    chips: Vec<(String, String)>,
    best_chip: Option<usize>,
    /// `(share, colour)`.
    segments: Vec<(f64, String)>,
    /// `(how many, the one now)`.
    steps: Option<(usize, usize)>,
    progress: Option<f64>,
    foot: String,
}

const OG_SIDE: f32 = 72.0;
const OG_TOP: f32 = 54.0;
const OG_BOTTOM: f32 = 52.0;

/// How a line of the picture's text is set.
#[derive(Clone, Copy)]
struct Pen<'a> {
    size: f32,
    bold: bool,
    lead: f32,
    fill: &'a str,
    opacity: f32,
    /// Letter spacing, in pixels.
    track: f32,
}

impl Pen<'_> {
    fn ty(&self) -> Type {
        Type { size: self.size, bold: self.bold, lead: self.lead }
    }

    fn height(&self) -> f32 {
        self.size * self.lead
    }
}

/// `text` on one line, its spaces collapsed, cut with an ellipsis to fit
/// `room`; and how wide it is.
fn fit(m: &Measure, text: &str, ty: Type, track: f32, room: f32) -> (String, f32) {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let wide = |s: &str| m.width(s, ty) + track * s.chars().count() as f32;
    let w = wide(&text);
    if w <= room {
        return (text, w);
    }
    // No glyph is narrower than a fifth of an em: nothing past that many
    // characters can show.
    let most = (room / (ty.size * 0.2)).max(1.0) as usize;
    let mut chars: Vec<char> = text.chars().take(most).collect();
    while chars.pop().is_some() {
        let s = format!("{}…", chars.iter().collect::<String>().trim_end());
        let w = wide(&s);
        if w <= room {
            return (s, w);
        }
    }
    ("…".to_owned(), wide("…"))
}

/// One line of `text` with its line box's top at `top`, fitted to `room`;
/// how wide it is drawn.
fn put(svg: &mut String, m: &Measure, text: &str, x: f32, top: f32, pen: Pen, room: f32) -> f32 {
    let (shown, width) = fit(m, text, pen.ty(), pen.track, room);
    if shown.is_empty() {
        return 0.0;
    }
    let baseline = top + (pen.height() + pen.size * 0.72) / 2.0;
    let (family, weight) = if pen.bold { (FAMILY_BOLD, 600) } else { (FAMILY, 400) };
    let _ = write!(svg, r#"<text x="{x:.1}" y="{baseline:.1}" font-family="{family}" font-size="{:.1}" font-weight="{weight}" fill="{}""#, pen.size, pen.fill);
    if pen.opacity < 1.0 {
        let _ = write!(svg, r#" fill-opacity="{:.3}""#, pen.opacity);
    }
    if pen.track != 0.0 {
        let _ = write!(svg, r#" letter-spacing="{:.2}""#, pen.track);
    }
    let _ = write!(svg, ">{}</text>", escape(&shown));
    width
}

#[allow(clippy::too_many_arguments)]
fn rect(svg: &mut String, x: f32, y: f32, w: f32, h: f32, r: f32, fill: &str, opacity: f32) {
    let _ = write!(svg, r#"<rect x="{x:.1}" y="{y:.1}" width="{:.1}" height="{:.1}" rx="{r:.1}" fill="{fill}""#, w.max(0.0), h.max(0.0));
    if opacity < 1.0 {
        let _ = write!(svg, r#" fill-opacity="{opacity:.3}""#);
    }
    svg.push_str("/>");
}

fn svg_doc(field: &str, inner: &str) -> String {
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{OG_WIDTH}" height="{OG_HEIGHT}" viewBox="0 0 {OG_WIDTH} {OG_HEIGHT}"><rect width="{OG_WIDTH}" height="{OG_HEIGHT}" fill="{field}"/>{inner}</svg>"#)
}

fn og_svg(og: &Og, field: &str, ink: &str) -> String {
    let m = Measure::new();
    let room = OG_WIDTH as f32 - 2.0 * OG_SIDE;
    let mut s = String::new();
    let kicker = Pen { size: 46.0, bold: true, lead: 1.2, fill: ink, opacity: 0.78, track: 0.0 };
    put(&mut s, &m, &og.kicker, OG_SIDE, OG_TOP, kicker, room);
    let n = og.big.chars().count();
    let size = match n {
        0..=7 if og.chart.is_empty() => 200.0,
        0..=9 => 168.0,
        10..=12 => 136.0,
        13..=16 => 108.0,
        _ => 86.0,
    };
    let big = Pen { size, bold: true, lead: 1.02, fill: ink, opacity: 1.0, track: -0.04 * size };
    let big_top = OG_TOP + kicker.height() + 6.0;
    put(&mut s, &m, &og.big, OG_SIDE, big_top, big, room);
    if !og.line.trim().is_empty() {
        let top = big_top + big.height() + 14.0;
        let pen = Pen { size: 50.0, bold: true, lead: 1.2, fill: ink, opacity: 1.0, track: 0.0 };
        match og.tone {
            Some(up) => {
                let (a, b) = og.line.split_once("  ").unwrap_or((og.line.as_str(), ""));
                let (a, aw) = fit(&m, a, pen.ty(), 0.0, room - 48.0);
                let (bw, bh) = (aw + 48.0, pen.height() + 10.0);
                rect(&mut s, OG_SIDE, top, bw, bh, bh / 2.0, if up { UP } else { DOWN }, 1.0);
                put(&mut s, &m, &a, OG_SIDE + 24.0, top + 4.0, Pen { fill: "#ffffff", ..pen }, room);
                let rest = room - bw - 22.0;
                if rest > pen.size {
                    put(&mut s, &m, b, OG_SIDE + bw + 22.0, top + 4.0, pen, rest);
                }
            }
            None => {
                put(&mut s, &m, &og.line, OG_SIDE, top, pen, room);
            }
        }
    }
    let mut bottom = OG_HEIGHT as f32 - OG_BOTTOM;
    if !og.foot.trim().is_empty() {
        let pen = Pen { size: 36.0, bold: true, lead: 1.2, fill: ink, opacity: 0.85, track: 0.0 };
        bottom -= pen.height();
        put(&mut s, &m, &og.foot, OG_SIDE, bottom, pen, room);
        bottom -= 22.0;
    }
    if !og.chart.is_empty() {
        let h = 130.0;
        let (d, area, (lx, ly)) = trace(&og.chart, OG_SIDE as f64, (bottom - h) as f64, room as f64, h as f64, 4.0);
        let _ = write!(
            s,
            r#"<path d="{area}" fill="{ink}" fill-opacity="0.14"/><path d="{d}" fill="none" stroke="{ink}" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/><circle cx="{lx:.1}" cy="{ly:.1}" r="10" fill="{ink}"/>"#
        );
    } else if !og.chips.is_empty() {
        let shown = og.chips.len().min(3);
        let longest = og.chips.iter().take(3).map(|(_, v)| v.chars().count()).max().unwrap_or(0);
        let value = Pen { size: if longest <= 7 { 60.0 } else { 44.0 }, bold: true, lead: 1.05, fill: ink, opacity: 1.0, track: 0.0 };
        let label = Pen { size: 32.0, bold: true, lead: 1.2, fill: ink, opacity: 0.8, track: 0.0 };
        let h = 20.0 + value.height() + 4.0 + label.height() + 20.0;
        let top = bottom - h;
        let w = (room - 18.0 * (shown - 1) as f32) / shown as f32;
        for (k, (l, v)) in og.chips.iter().take(3).enumerate() {
            let x = OG_SIDE + k as f32 * (w + 18.0);
            let best = og.best_chip == Some(k);
            let fill = if best {
                let _ = write!(s, r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" rx="22" fill="none" stroke="{ink}" stroke-width="8"/>"#, x + 4.0, top + 4.0, w - 8.0, h - 8.0);
                ink
            } else {
                rect(&mut s, x, top, w, h, 26.0, ink, 1.0);
                field
            };
            put(&mut s, &m, v, x + 26.0, top + 20.0, Pen { fill, ..value }, w - 52.0);
            put(&mut s, &m, l, x + 26.0, top + 24.0 + value.height(), Pen { fill, ..label }, w - 52.0);
        }
    } else if !og.segments.is_empty() {
        let n = og.segments.len();
        let gap = if n > 12 { 4.0 } else { 10.0 };
        let avail = room - gap * (n - 1) as f32;
        let least = (avail / n as f32).min(16.0);
        let spare = avail - least * n as f32;
        let total: f64 = og.segments.iter().map(|(f, _)| f.max(0.01)).sum();
        let mut x = OG_SIDE;
        for (f, colour) in &og.segments {
            let w = least + spare * (f.max(0.01) / total) as f32;
            rect(&mut s, x, bottom - 64.0, w, 64.0, (w / 2.0).min(16.0), colour, 1.0);
            x += w + gap;
        }
    } else if let Some((steps, step)) = og.steps {
        let gap = if steps > 24 { 4.0 } else { 10.0 };
        let w = (room - gap * (steps.max(1) - 1) as f32) / steps.max(1) as f32;
        for k in 0..steps {
            rect(&mut s, OG_SIDE + k as f32 * (w + gap), bottom - 64.0, w, 64.0, (w / 2.0).min(16.0), ink, if k <= step { 1.0 } else { 0.165 });
        }
    } else if let Some(p) = og.progress {
        rect(&mut s, OG_SIDE, bottom - 64.0, room, 64.0, 32.0, ink, 0.133);
        let w = room * p.clamp(0.0, 1.0) as f32;
        if w > 0.0 {
            rect(&mut s, OG_SIDE, bottom - 64.0, w.max(64.0), 64.0, 32.0, ink, 1.0);
        }
    }
    svg_doc(field, &s)
}

/// A notice picture in the house colours: "Shared via Pill" over a
/// headline, with a padlock when `lock`.
fn notice_svg(kicker: Option<&str>, headline: &str, lock: bool) -> String {
    let m = Measure::new();
    let ink = ink_for(HOUSE);
    let room = OG_WIDTH as f32 - 2.0 * OG_SIDE;
    let mut s = String::new();
    if let Some(k) = kicker {
        put(&mut s, &m, k, OG_SIDE, OG_TOP, Pen { size: 46.0, bold: true, lead: 1.2, fill: ink, opacity: 0.78, track: 0.0 }, room);
    }
    if lock {
        let (x, y) = (OG_SIDE, 236.0);
        let _ = write!(
            s,
            r#"<path d="M{:.1} {y:.1} V{:.1} A34 34 0 0 1 {:.1} {:.1} V{y:.1}" fill="none" stroke="{ink}" stroke-width="18" stroke-linecap="round"/>"#,
            x + 30.0,
            y - 34.0,
            x + 98.0,
            y - 34.0
        );
        rect(&mut s, x, y, 128.0, 104.0, 22.0, ink, 1.0);
        let _ = write!(s, r#"<circle cx="{:.1}" cy="{:.1}" r="13" fill="{HOUSE}"/>"#, x + 64.0, y + 46.0);
    }
    let unit = m.width(headline, Type { size: 1.0, bold: true, lead: 1.0 }).max(0.01);
    let size = (room * 0.98 / unit).min(if lock { 84.0 } else { 120.0 }).floor();
    let pen = Pen { size, bold: true, lead: 1.1, fill: ink, opacity: 1.0, track: 0.0 };
    put(&mut s, &m, headline, OG_SIDE, OG_HEIGHT as f32 - OG_BOTTOM - pen.height(), pen, room);
    svg_doc(HOUSE, &s)
}

/// The words of `text` that fit on a first line of `room`, and the rest. A
/// first word wider than the line is taken whole, to be cut when drawn.
fn first_line(m: &Measure, text: &str, pen: Pen, room: f32) -> (String, String) {
    let words: Vec<&str> = text.split_whitespace().collect();
    let wide = |s: &str| m.width(s, pen.ty()) + pen.track * s.chars().count() as f32;
    let mut taken = 0;
    for n in 1..=words.len() {
        if n > 1 && wide(&words[..n].join(" ")) > room {
            break;
        }
        taken = n;
    }
    (words[..taken].join(" "), words[taken..].join(" "))
}

/// A plain link-preview picture for a card that is not a template (an
/// interactive card or a preview): the house colour, `kicker` small,
/// `title` big on up to two lines, cut with an ellipsis past them, and
/// `line` under it when given.
pub fn titled_og_svg(kicker: &str, title: &str, line: &str) -> String {
    let m = Measure::new();
    let ink = ink_for(HOUSE);
    let room = OG_WIDTH as f32 - 2.0 * OG_SIDE;
    let mut s = String::new();
    let kick = Pen { size: 46.0, bold: true, lead: 1.2, fill: ink, opacity: 0.78, track: 0.0 };
    put(&mut s, &m, kicker, OG_SIDE, OG_TOP, kick, room);
    let mut top = OG_TOP + kick.height() + 12.0;
    let one = Pen { size: 120.0, bold: true, lead: 1.05, fill: ink, opacity: 1.0, track: -4.0 };
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if fit(&m, &title, one.ty(), one.track, room).0 == title {
        put(&mut s, &m, &title, OG_SIDE, top, one, room);
        top += one.height();
    } else {
        let two = Pen { size: 88.0, lead: 1.08, track: -2.6, ..one };
        let (first, rest) = first_line(&m, &title, two, room);
        put(&mut s, &m, &first, OG_SIDE, top, two, room);
        top += two.height();
        put(&mut s, &m, &rest, OG_SIDE, top, two, room);
        top += two.height();
    }
    let under = Pen { size: 50.0, bold: true, lead: 1.2, fill: ink, opacity: 0.85, track: 0.0 };
    put(&mut s, &m, line, OG_SIDE, top + 14.0, under, room);
    svg_doc(HOUSE, &s)
}

/// The link-preview picture of a locked card: a padlock, "Shared via Pill"
/// and "Password required to view", and nothing of the card at all.
pub fn locked_og_svg() -> String {
    notice_svg(Some("Shared via Pill"), "Password required to view", true)
}

/// The link-preview picture that says only "Shared via Pill" (minimal
/// previews, expired and revoked cards).
pub fn minimal_og_svg() -> String {
    notice_svg(None, "Shared via Pill", false)
}

/// One of the pictures above as a 1200x630 PNG. Blocking.
pub fn og_png(svg: &str) -> Result<Vec<u8>, String> {
    rasterize_svg(svg, OG_WIDTH, OG_HEIGHT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 2026-03-02 09:30 UTC.
    const BUILT: i64 = 1_772_443_800_000;
    const NASTY: &str = "<script>alert(1)</script> Example";

    fn card<'a>(template: CardTemplate, title: &'a str, data: &'a Value) -> Structured<'a> {
        Structured { template, title, subtitle: None, summary: None, data, accent: None, built_at_ms: BUILT }
    }

    /// Every template with a pill.link page: all but `blocks`, which stays in
    /// Pill.
    fn with_a_page() -> impl Iterator<Item = CardTemplate> {
        CardTemplate::ALL.into_iter().filter(|template| *template != CardTemplate::Blocks)
    }

    #[test]
    fn a_blocks_card_has_no_page_to_draw() {
        let data = json!({ "blocks": [{ "type": "text", "text": "Example" }] });
        assert!(render(&card(CardTemplate::Blocks, "Example", &data)).is_err());
    }

    fn sample(template: CardTemplate) -> Value {
        match template {
            CardTemplate::Price => json!({
                "value": 1260.0, "currency": "USD", "range": "1M",
                "series": {
                    "1M": {"points": [[1_769_800_000, 1000.0], [1_771_000_000, 1100.0], [1_772_400_000, 1250.0]]},
                    "1D": {"points": [[1_772_380_000, 1240.0], [1_772_440_000, 1255.0]], "prev": 1200.0}
                },
                "rows": [{"label": "Example fund", "value": "$12.40", "note": "per unit"}]
            }),
            CardTemplate::Stat => json!({
                "value": 42, "unit": "ms", "change": -3.5, "change_note": "vs last week",
                "points": [50, 48, 45, 44, 42],
                "stats": [{"label": "p50", "value": "38 ms"}, {"label": "p99", "value": 120}]
            }),
            CardTemplate::Compare => json!({
                "options": [
                    {"name": "Plan A", "values": {"price": "$12", "seats": 5}},
                    {"name": "Plan B", "values": {"price": "$9", "seats": 3}, "note": "Annual billing"}
                ],
                "fields": ["price", "seats"], "best_by": "price", "best_dir": "min"
            }),
            CardTemplate::List => json!({
                "items": [{"text": "Draft", "done": true}, {"text": "Review", "done": false}, {"text": "Ship"}]
            }),
            CardTemplate::Timeline => json!({
                "events": [
                    {"when": "Mon", "text": "Ordered", "state": "done"},
                    {"when": "Tue", "text": "Shipped", "state": "now"},
                    {"when": "Thu", "text": "Delivered"}
                ]
            }),
            CardTemplate::Breakdown => json!({
                "currency": "USD",
                "items": [{"label": "Food", "value": 500}, {"label": "Rent", "value": "1500", "colour": "#3E6A8A"}]
            }),
            CardTemplate::Blocks => unreachable!("a blocks card has no page to draw"),
        }
    }

    fn render_sample(template: CardTemplate, title: &str) -> Rendered {
        let data = sample(template);
        render(&card(template, title, &data)).unwrap_or_else(|err| panic!("{err}"))
    }

    #[test]
    fn every_template_renders_and_escapes_what_the_caller_gives() {
        for template in with_a_page() {
            let r = render_sample(template, NASTY);
            assert!(!r.body.contains("<script"), "{template:?} body: {}", r.body);
            assert!(r.body.contains("&lt;script&gt;"), "{template:?}");
            assert!(r.body.contains("<footer>") && r.body.contains("Made 09:30 UTC"), "{template:?}");
            assert!(r.og_svg.starts_with("<svg") && !r.og_svg.contains("<script"), "{template:?}");
            assert!(r.og_svg.contains("&lt;script&gt;"), "{template:?}");
            assert!(!r.og_svg.contains("<image") && !r.og_svg.contains("href"), "{template:?}");
            assert_eq!(r.meta.caption, NASTY, "meta is plain text, escaped by whoever shows it");
            assert_eq!(r.field, HOUSE);
            assert_eq!(r.field_ink, INK_DARK);
        }
    }

    #[test]
    fn the_same_card_renders_to_the_same_bytes() {
        for template in with_a_page() {
            let (a, b) = (render_sample(template, "Example"), render_sample(template, "Example"));
            assert_eq!((a.body, a.og_svg, a.meta), (b.body, b.og_svg, b.meta));
        }
    }

    fn meta_of(template: CardTemplate, title: &str) -> CardMeta {
        render_sample(template, title).meta
    }

    #[test]
    fn meta_follows_qcard_per_template() {
        let m = meta_of(CardTemplate::Price, "Example Index");
        assert_eq!(m.title, "Example Index $1,260");
        assert_eq!(m.description, "+26.00% over 1M");
        assert_eq!(m.caption, "Example Index");
        assert_eq!(m.subcaption, "$1,260  +26.00%");

        let m = meta_of(CardTemplate::Stat, "Example latency");
        assert_eq!(m.title, "Example latency: 42.00 ms");
        assert_eq!(m.description, "−3.5% vs last week");
        assert_eq!(m.subcaption, "42.00 ms  −3.5%");

        let m = meta_of(CardTemplate::Compare, "Example plans");
        assert_eq!(m.title, "Example plans: Plan B");
        assert_eq!(m.description, "Best of 2");
        assert_eq!(m.subcaption, "Plan B wins");

        let m = meta_of(CardTemplate::List, "Example launch");
        assert_eq!(m.title, "Example launch: 1 of 3 done");
        assert_eq!(m.description, "Next: Review");
        assert_eq!(m.subcaption, "1 of 3 done");

        let m = meta_of(CardTemplate::Timeline, "Example order");
        assert_eq!(m.title, "Example order: Shipped");
        assert_eq!(m.description, "Then: Delivered");
        assert_eq!(m.subcaption, "Shipped");

        let m = meta_of(CardTemplate::Breakdown, "Example budget");
        assert_eq!(m.title, "Example budget: $2,000");
        assert_eq!(m.description, "Rent 75%, Food 25%");
        assert_eq!(m.subcaption, "$2,000 · Rent 75%");
        assert_eq!(m.caption, "Example budget");
    }

    #[test]
    fn a_summary_is_the_description() {
        let data = sample(CardTemplate::List);
        let r = render(&Structured { summary: Some("Two steps left"), ..card(CardTemplate::List, "Example", &data) }).unwrap();
        assert_eq!(r.meta.description, "Two steps left");
    }

    #[test]
    fn price_ranges_read_in_order_and_the_asked_one_is_on() {
        let r = render_sample(CardTemplate::Price, "Example");
        let (d1, m1) = (r.body.find(r#"data-r="1D" aria-pressed="false""#).unwrap(), r.body.find(r#"data-r="1M" aria-pressed="true""#).unwrap());
        assert!(d1 < m1);
        assert!(r.body.contains("Low <b>$1,000</b>") && r.body.contains("High <b>$1,250</b>"));
        assert!(r.og_svg.contains("<path"), "the picture has the chart");
    }

    #[test]
    fn breakdown_sorts_and_holds_colours_to_hex() {
        let data = json!({"items": [{"label": "A", "value": 1, "colour": "red;}"}, {"label": "B", "value": 3, "colour": "#abc"}]});
        let r = render(&card(CardTemplate::Breakdown, "Example", &data)).unwrap();
        assert!(r.body.find(">B<").unwrap() < r.body.find(">A<").unwrap(), "largest first");
        assert!(r.body.contains("background:#abc") && !r.body.contains("red;}"));
        assert!(r.body.contains(&format!("background:{}", PALETTE[1])), "a bad colour falls back to the palette");
    }

    fn err(template: CardTemplate, data: Value) -> String {
        render(&card(template, "Example", &data)).unwrap_err()
    }

    #[test]
    fn what_is_wrong_is_named() {
        let one = json!({"options": [{"name": "Only"}]});
        let e1 = err(CardTemplate::Compare, one);
        assert!(e1.starts_with("compare card:") && e1.contains("`options`") && e1.contains("got 1"), "{e1}");
        let e2 = err(CardTemplate::Breakdown, json!({}));
        assert!(e2.contains("`items`"), "{e2}");
        let e3 = err(CardTemplate::Breakdown, json!({"items": [{"label": "A"}]}));
        assert!(e3.contains("`items[0].value` is missing"), "{e3}");
        let e4 = err(CardTemplate::Price, json!({"value": 1, "series": {"1D": {"points": [[1, "x"]]}}}));
        assert!(e4.contains("`series.1D.points[0]`"), "{e4}");
        let e5 = err(CardTemplate::Stat, json!({}));
        assert!(e5.contains("`value` is missing"), "{e5}");
        let e6 = err(CardTemplate::Timeline, json!({"events": [{"when": "Mon"}]}));
        assert!(e6.contains("`events[0].text` is missing"), "{e6}");
        let data = sample(CardTemplate::Stat);
        for bad in ["red", "#12345", "#ggg", "#fff;x:y"] {
            let e7 = render(&Structured { accent: Some(bad), ..card(CardTemplate::Stat, "Example", &data) }).unwrap_err();
            assert!(e7.contains("`accent`"), "{e7}");
        }
        let ok = render(&Structured { accent: Some("#1f3a5c"), ..card(CardTemplate::Stat, "Example", &data) }).unwrap();
        assert_eq!((ok.field.as_str(), ok.field_ink.as_str()), ("#1f3a5c", INK_LIGHT));
        assert!(render(&card(CardTemplate::Stat, "  ", &data)).unwrap_err().contains("`title`"));
    }

    #[test]
    fn caps_are_held() {
        let items: Vec<Value> = (0..51).map(|i| json!(format!("Item {i}"))).collect();
        assert!(err(CardTemplate::List, json!({ "items": items })).contains("at most 50"));
        let options: Vec<Value> = (0..7).map(|i| json!({"name": format!("Option {i}")})).collect();
        assert!(err(CardTemplate::Compare, json!({ "options": options })).contains("got 7"));
        let rows: Vec<Value> = (0..31).map(|i| json!({"label": format!("Row {i}"), "value": i})).collect();
        assert!(err(CardTemplate::Stat, json!({"value": 1, "rows": rows})).contains("`rows`"));
        let stats: Vec<Value> = (0..9).map(|i| json!({"label": "s", "value": i})).collect();
        assert!(err(CardTemplate::Stat, json!({"value": 1, "stats": stats})).contains("`stats`"));
        let pts: Vec<Value> = (0..2001).map(|i| json!([i, i])).collect();
        assert!(err(CardTemplate::Price, json!({"value": 1, "series": {"1D": {"points": pts}}})).contains("at most 2000"));
        let long = "x".repeat(TEXT_MOST + 1);
        assert!(err(CardTemplate::Stat, json!({"value": 1, "note": long})).contains("`note` is over"));
    }

    #[test]
    fn figures_read_as_qcard_writes_them() {
        assert_eq!(grouped(1_234_567.891, None), "1,234,568");
        assert_eq!(grouped(12.3456, None), "12.35");
        assert_eq!(grouped(0.123456, None), "0.1235");
        assert_eq!(grouped(-1500.0, Some(2)), "-1,500.00");
        assert_eq!(grouped(-0.00001, Some(2)), "0.00");
        assert_eq!(money(1500.0, Some("EUR"), None), "€1,500");
        assert_eq!(money(5.0, Some("AED"), None), "AED 5.00");
        assert_eq!(money(9.5, Some("INR"), Some(0)), "₹10");
        assert_eq!(big_value(&Fig::Num(1500.0), Some("AED"), Some("pa"), None), ("<small>AED</small>1,500<small> pa</small>".to_owned(), "1,500".to_owned()));
        assert_eq!(big_value(&Fig::Text("12k".into()), Some("USD"), None, None).1, "12k");
        assert_eq!(loose_number("USD $1,200"), Some(1200.0));
        assert_eq!(ink_for("#feee00"), INK_DARK);
        assert_eq!(ink_for("#123"), INK_LIGHT);
        assert_eq!(asof_text(1_772_442_000.0, BUILT), "09:00 UTC");
        assert_eq!(asof_text(1_772_000_000_000.0, BUILT), "25 Feb 06:13 UTC");
    }

    #[test]
    fn the_page_wraps_the_body_with_the_head_given() {
        let r = render_sample(CardTemplate::Price, "Example");
        let extra = r#"<meta property="og:title" content="Example &amp; co">"#;
        let page = page_html(&r, "A <b> title", extra);
        assert!(page.starts_with("<!doctype html>"));
        assert!(page.contains("viewport-fit=cover"));
        assert!(page.contains("<title>A &lt;b&gt; title</title>"));
        assert!(page.contains(extra));
        assert_eq!(page.matches("og:").count(), 1, "no Open Graph tags of its own");
        assert!(page.contains(&format!(":root{{--field:{HOUSE};--field-ink:{INK_DARK}}}")));
        assert!(page.contains(&r.body) && page.contains("getElementById('ago')"));
        assert!(!page.contains("http://") && !page.contains("https://") && !page.contains("@import"), "nothing fetched");
        let plain = plain_page("Locked", "", "<p>Ask for the password</p>");
        assert!(plain.contains("<main>\n<p>Ask for the password</p>\n</main>") && !plain.contains("<script"));
    }

    #[test]
    fn the_locked_picture_shows_nothing_of_the_card() {
        let locked = locked_og_svg();
        assert!(locked.contains("Password required to view") && locked.contains("Shared via Pill"));
        let r = render_sample(CardTemplate::Breakdown, "Example household budget");
        assert!(r.body.contains("Rent") && r.og_svg.contains("Example household budget"));
        assert!(!locked.contains("Example household budget") && !locked.contains("Rent"));
        assert!(minimal_og_svg().contains("Shared via Pill"));
    }

    #[test]
    fn a_titled_picture_escapes_and_cuts_its_title() {
        let svg = titled_og_svg("Preview · Video", "Tom & Jerry <cut>", "example.com & co");
        assert!(svg.contains("Tom &amp; Jerry &lt;cut&gt;") && svg.contains("example.com &amp; co"));
        assert!(!svg.contains("<cut>") && !svg.contains("Tom & "));
        let long = "An unusually long example title that goes on and on ".repeat(8);
        let svg = titled_og_svg("Preview", &long, "");
        assert!(svg.contains('…'), "{svg}");
        assert_eq!(svg.matches("<text").count(), 3, "the kicker and two title lines");
        assert_eq!(png_size(&og_png(&svg).unwrap()), (OG_WIDTH, OG_HEIGHT));
    }

    /// No `NaN` or `inf` in the page or the picture.
    fn all_finite(r: &Rendered) {
        for s in [&r.body, &r.og_svg] {
            assert!(!s.contains("NaN") && !s.contains("inf"), "{s}");
        }
    }

    #[test]
    fn breakdown_shares_are_finite_whatever_the_total() {
        let cases = [
            json!({"items": [{"label": "A", "value": 0}, {"label": "B", "value": 0}]}),
            json!({"items": [{"label": "A", "value": 0}], "total": 0}),
            json!({"items": [{"label": "A", "value": 2}, {"label": "B", "value": 1}], "total": -5}),
            json!({"items": [{"label": "A", "value": 1e308}, {"label": "B", "value": 1e308}, {"label": "C", "value": 5}]}),
            json!({"kind": "donut", "items": [{"label": "A", "value": 0}, {"label": "B", "value": 0}]}),
            json!({"kind": "donut", "items": [{"label": "A", "value": 1e308}, {"label": "B", "value": 1e308}], "total": 0}),
        ];
        for data in cases {
            let r = render(&card(CardTemplate::Breakdown, "Example", &data)).unwrap();
            all_finite(&r);
            for m in [&r.meta.title, &r.meta.description, &r.meta.subcaption] {
                assert!(!m.contains("NaN") && !m.contains("inf"), "{m}");
            }
        }
        let data = json!({"items": [{"label": "A", "value": 1e308}, {"label": "B", "value": 1e308}]});
        let r = render(&card(CardTemplate::Breakdown, "Example", &data)).unwrap();
        assert!(r.body.contains("<em>50%</em>"), "a sum past f64 still shares: {}", r.body);
        assert_eq!((part(1.0, 0.0), part(1.0, -1.0), part(f64::NAN, 1.0), part(1.0, f64::INFINITY), part(3.0, 1.0)), (0.0, 0.0, 0.0, 0.0, 1.0));
        assert_eq!(shares(&[0.0, 0.0]), vec![0.0, 0.0]);
    }

    #[test]
    fn huge_points_draw_finite_coordinates() {
        let stat = json!({"value": 5, "points": [1e308, -1e308, 5]});
        let r = render(&card(CardTemplate::Stat, "Example", &stat)).unwrap();
        all_finite(&r);
        assert!(r.body.contains("M4.0,4.0 L180.0,146.0 L356.0,75.0"), "{}", r.body);
        let price = json!({"value": 5, "series": {"1D": {"points": [[1_772_380_000, 1e308], [1_772_400_000, -1e308], [1_772_440_000, 5]]}}});
        let r = render(&card(CardTemplate::Price, "Example", &price)).unwrap();
        all_finite(&r);
        assert!(r.body.contains("<path") && r.og_svg.contains("<path"));
    }

    #[test]
    fn huge_and_broken_numbers_are_short() {
        assert_eq!(grouped(1e16, None), "1e16");
        assert_eq!(grouped(-1.234e15, Some(0)), "-1.23e15");
        assert_eq!(grouped(999_999_999_999.0, None), "999,999,999,999");
        assert_eq!(grouped(f64::NAN, None), "–");
        assert_eq!(grouped(f64::INFINITY, Some(2)), "–");
        assert_eq!(pct(150.0, 100.0), 50.0);
        assert_eq!(pct(f64::MAX, -f64::MAX), 0.0, "a change past f64 is shown as none");
    }

    #[test]
    fn price_range_names_are_trimmed() {
        let data = json!({"value": 10, "range": "1D", "series": {" 1D ": {"points": [[1, 9.0], [2, 10.0]]}}});
        let r = render(&card(CardTemplate::Price, "Example", &data)).unwrap();
        assert!(r.body.contains(r#"data-r="1D" aria-pressed="true">1D</button>"#), "{}", r.body);
        assert!(!r.body.contains(" 1D \"") && !r.body.contains("\" 1D"));
        assert_eq!(r.meta.description, "+11.11% over 1D");
        assert!(r.og_svg.contains("Example · 1D"));
        let twice = err(CardTemplate::Price, json!({"value": 1, "series": {"1D": [[1, 1]], " 1D": [[1, 1]]}}));
        assert!(twice.contains("named 1D"), "{twice}");
    }

    #[test]
    fn orange_is_the_logos_alone() {
        assert!(orange("#ff8800") && orange("#e0a526") && orange("#f80"));
        assert!(!orange("#2f6fdb") && !orange("#1B1917"));
        assert!(!orange(HOUSE) && !orange(UP) && !orange(DOWN) && PALETTE.iter().all(|c| !orange(c)));
        let data = sample(CardTemplate::Stat);
        let r = render(&Structured { accent: Some("#ff8800"), ..card(CardTemplate::Stat, "Example", &data) }).unwrap();
        assert_eq!((r.field.as_str(), r.field_ink.as_str()), (HOUSE, INK_DARK), "an orange accent is the house colour");
        let data = json!({"items": [{"label": "A", "value": 3, "colour": "#e0a526"}, {"label": "B", "value": 1, "color": "#ff8800"}]});
        let r = render(&card(CardTemplate::Breakdown, "Example", &data)).unwrap();
        assert!(!r.body.contains("#e0a526") && !r.body.contains("#ff8800") && !r.og_svg.contains("#e0a526"));
        assert!(r.body.contains(&format!("background:{}", PALETTE[0])) && r.body.contains(&format!("background:{}", PALETTE[1])));
    }

    fn png_size(png: &[u8]) -> (u32, u32) {
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        (u32::from_be_bytes(png[16..20].try_into().unwrap()), u32::from_be_bytes(png[20..24].try_into().unwrap()))
    }

    #[test]
    fn every_picture_draws_at_1200_by_630() {
        for template in with_a_page() {
            let r = render_sample(template, NASTY);
            assert_eq!(png_size(&og_png(&r.og_svg).unwrap()), (OG_WIDTH, OG_HEIGHT), "{template:?}");
        }
        assert_eq!(png_size(&og_png(&locked_og_svg()).unwrap()), (OG_WIDTH, OG_HEIGHT));
        assert_eq!(png_size(&og_png(&minimal_og_svg()).unwrap()), (OG_WIDTH, OG_HEIGHT));
    }

    #[test]
    fn long_text_is_cut_to_the_picture() {
        let m = Measure::new();
        let ty = Type { size: 46.0, bold: true, lead: 1.2 };
        let (cut, w) = fit(&m, &"Example ".repeat(100), ty, 0.0, 1056.0);
        assert!(cut.ends_with('…') && w <= 1056.0, "{cut} {w}");
        let (whole, _) = fit(&m, "  Short\n title ", ty, 0.0, 1056.0);
        assert_eq!(whole, "Short title");
    }
}
