//! Presentation inspector: slides in order with stable ids, titles, text
//! frames, speaker notes, shape geometry, and a layout lint (shapes off the
//! slide, overlapping text).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::package::{OfficeKind, OfficePackage};
use crate::xml::{Document, Element};
use crate::OfficeError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i64,
    pub y: i64,
    pub cx: i64,
    pub cy: i64,
}

impl Bounds {
    fn intersects(&self, o: &Bounds) -> bool {
        self.cx > 0
            && self.cy > 0
            && o.cx > 0
            && o.cy > 0
            && self.x < o.x.saturating_add(o.cx)
            && o.x < self.x.saturating_add(self.cx)
            && self.y < o.y.saturating_add(o.cy)
            && o.y < self.y.saturating_add(self.cy)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShapeKind {
    #[default]
    Shape,
    Group,
    Picture,
    GraphicFrame,
    Connector,
    Other,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ShapeSummary {
    /// Zero-based position among the slide's top-level shapes.
    pub shape_index: usize,
    /// The shape's `cNvPr` id (stable within the slide).
    pub shape_id: Option<u32>,
    pub name: Option<String>,
    pub kind: ShapeKind,
    pub placeholder: Option<String>,
    pub bounds: Option<Bounds>,
    pub has_text_frame: bool,
    /// Paragraphs joined by newlines.
    pub text: String,
    /// The shape's preset geometry (`rect`, `ellipse`, `line`, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    /// Its own fill: `RRGGBB`, or `none`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    /// Its own outline's color (`<a:ln>`): `RRGGBB`, or `none`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_color: Option<String>,
    /// Its own outline's width, in EMUs (`<a:ln w>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_width_emu: Option<i64>,
    // The text's style, read from the shape's own text body: a value when
    // every paragraph (alignment) or every run (the rest) says the same one,
    // else the body's list style's first level (`<a:lstStyle><a:lvl1pPr>`)
    // when no paragraph or run says any. Left out when mixed or unset (the
    // layout's, master's or theme's then shows).
    /// `l`, `ctr`, `r`, `just` (or another `<a:pPr algn>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alignment: Option<String>,
    /// The Latin font's name (`<a:latin typeface>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    /// Points (`sz` / 100).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size_pt: Option<f64>,
    /// `RRGGBB` (a solid RGB fill).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    /// Any underline (`u` other than `none`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    /// The fields (`<a:fld>`: slide number, date, …) in the shape's own
    /// text body, in document order. Left out when there are none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub field_spans: Vec<FieldSpan>,
}

/// Where a field (`<a:fld>`) sits in a shape's text: paragraph
/// `paragraph_index`, characters `start..end` (Unicode scalar values,
/// counted as `pptx_replace_text_range` counts them, a line break one).
/// A range edit that reaches into a field is refused; one beside it is not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldSpan {
    pub paragraph_index: usize,
    pub start: usize,
    pub end: usize,
    /// The field's `type` (`slidenum`, `datetime1`, …), when it says one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlideSummary {
    pub slide_id: u32,
    pub rel_id: String,
    pub slide_index: usize,
    pub part_path: String,
    pub hidden: bool,
    pub title: Option<String>,
    pub shapes: Vec<ShapeSummary>,
    pub shape_count: usize,
    pub notes: Option<String>,
    /// The slide's own solid background (`RRGGBB`), when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LintKind {
    OutOfBounds,
    Overlap,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LintWarning {
    pub slide_index: usize,
    pub slide_id: u32,
    pub kind: LintKind,
    pub shape_indexes: Vec<usize>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeckSummary {
    pub slide_width: Option<i64>,
    pub slide_height: Option<i64>,
    pub slides: Vec<SlideSummary>,
    pub warnings: Vec<LintWarning>,
}

const MAX_WARNINGS: usize = 500;

#[derive(Debug, Clone)]
pub(crate) struct SlideEntry {
    pub slide_id: u32,
    pub rel_id: String,
    pub part: String,
}

pub(crate) struct LoadedDeck {
    pub main: String,
    pub doc: Document,
    pub slides: Vec<SlideEntry>,
}

pub(crate) fn load_deck(pkg: &OfficePackage) -> Result<LoadedDeck, OfficeError> {
    let main = pkg.require(OfficeKind::Pptx)?;
    let doc = pkg.xml(&main)?;
    let rels = pkg.rels_for(&main)?;
    let mut slides = Vec::new();
    if let Some(list) = doc.root.child("sldIdLst") {
        for s in list.children_named("sldId") {
            let rel_id = s.attr_prefixed("id").unwrap_or_default().to_string();
            let Some(rel) = rels.iter().find(|r| r.id == rel_id && !r.external) else {
                continue;
            };
            slides.push(SlideEntry {
                slide_id: s.attr("id").and_then(|v| v.parse().ok()).unwrap_or(0),
                rel_id,
                part: pkg
                    .canonical_name(&rel.target)
                    .unwrap_or_else(|| rel.target.clone()),
            });
        }
    }
    Ok(LoadedDeck { main, doc, slides })
}

/// The slide's shape tree.
pub(crate) fn sp_tree(doc: &Document) -> Option<&Element> {
    doc.root.path(&["cSld", "spTree"])
}

/// The top-level shapes of a shape tree, in order.
pub(crate) fn top_shapes(tree: &Element) -> Vec<&Element> {
    tree.elements()
        .filter(|e| {
            matches!(
                e.local_name(),
                "sp" | "grpSp"
                    | "pic"
                    | "graphicFrame"
                    | "cxnSp"
                    | "contentPart"
                    | "AlternateContent"
            )
        })
        .collect()
}

/// A text body's fields, at the positions `text_body_text` and
/// `pptx_replace_text_range` give their characters (a run its text, a line
/// break one, anything else none).
pub(crate) fn field_spans(tx: &Element) -> Vec<FieldSpan> {
    let mut spans = Vec::new();
    for (paragraph_index, p) in tx.children_named("p").enumerate() {
        let mut pos = 0usize;
        for c in p.elements() {
            let len = |c: &Element| c.child("t").map_or(0, |t| t.text().chars().count());
            match c.local_name() {
                "r" => pos += len(c),
                "br" => pos += 1,
                "fld" => {
                    let n = len(c);
                    spans.push(FieldSpan {
                        paragraph_index,
                        start: pos,
                        end: pos + n,
                        field_type: c.attr("type").map(str::to_string),
                    });
                    pos += n;
                }
                _ => {}
            }
        }
    }
    spans
}

/// A text body's text: paragraphs joined by newlines, line breaks as
/// vertical tabs (as PowerPoint copies them).
pub(crate) fn text_body_text(tx: &Element) -> String {
    tx.children_named("p")
        .map(|p| {
            let mut s = String::new();
            for c in p.elements() {
                match c.local_name() {
                    "r" | "fld" => {
                        if let Some(t) = c.child("t") {
                            s.push_str(&t.text());
                        }
                    }
                    "br" => s.push('\u{b}'),
                    _ => {}
                }
            }
            s
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn nv_props(shape: &Element) -> Option<&Element> {
    shape.elements().find(|e| e.local_name().starts_with("nv"))
}

/// A shape's non-visual drawing properties (`cNvPr`).
pub(crate) fn c_nv_pr(shape: &Element) -> Option<&Element> {
    nv_props(shape).and_then(|nv| nv.elements().find(|e| e.local_name() == "cNvPr"))
}

/// A shape's `cNvPr` id.
pub(crate) fn shape_id(shape: &Element) -> Option<u32> {
    c_nv_pr(shape)
        .and_then(|c| c.attr("id"))
        .and_then(|v| v.parse().ok())
}

pub(crate) fn placeholder_type(shape: &Element) -> Option<String> {
    let nv = nv_props(shape)?;
    let ph = nv.child("nvPr")?.child("ph")?;
    Some(ph.attr("type").unwrap_or("body").to_string())
}

/// A transform's pieces as written: its offset and its extent, each only
/// when whole. A tool that sets only a placeholder's position (python-pptx
/// setting `left`/`top`) writes an offset alone; the extent is then still
/// the layout's.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct XfrmParts {
    pub(crate) off: Option<(i64, i64)>,
    pub(crate) ext: Option<(i64, i64)>,
}

impl XfrmParts {
    fn of(x: &Element) -> Self {
        let pair = |name: &str, a: &str, b: &str| {
            let e = x.child(name)?;
            Some((e.attr(a)?.parse().ok()?, e.attr(b)?.parse().ok()?))
        };
        Self {
            off: pair("off", "x", "y"),
            ext: pair("ext", "cx", "cy"),
        }
    }

    /// The box, when both pieces are there.
    fn bounds(&self) -> Option<Bounds> {
        let ((x, y), (cx, cy)) = (self.off?, self.ext?);
        Some(Bounds { x, y, cx, cy })
    }

    /// These pieces, with any missing taken from `under`.
    fn over(self, under: XfrmParts) -> Self {
        Self {
            off: self.off.or(under.off),
            ext: self.ext.or(under.ext),
        }
    }
}

/// A shape's own transform element, if it has one.
fn shape_xfrm(shape: &Element) -> Option<&Element> {
    match shape.local_name() {
        "graphicFrame" => shape.child("xfrm"),
        "grpSp" => shape.child("grpSpPr").and_then(|p| p.child("xfrm")),
        _ => shape.child("spPr").and_then(|p| p.child("xfrm")),
    }
}

/// A shape's own transform pieces (none when it has no transform).
fn shape_xfrm_parts(shape: &Element) -> XfrmParts {
    shape_xfrm(shape).map(XfrmParts::of).unwrap_or_default()
}

fn shape_bounds(shape: &Element) -> Option<Bounds> {
    shape_xfrm_parts(shape).bounds()
}

pub(crate) fn summarize_shape(i: usize, shape: &Element) -> ShapeSummary {
    let kind = match shape.local_name() {
        "sp" => ShapeKind::Shape,
        "grpSp" => ShapeKind::Group,
        "pic" => ShapeKind::Picture,
        "graphicFrame" => ShapeKind::GraphicFrame,
        "cxnSp" => ShapeKind::Connector,
        _ => ShapeKind::Other,
    };
    let c_nv = nv_props(shape).and_then(|nv| nv.elements().find(|e| e.local_name() == "cNvPr"));
    let tx = shape.child("txBody");
    let text = match (kind, tx) {
        (_, Some(tx)) => text_body_text(tx),
        (ShapeKind::Group, None) => shape
            .descendants_named("txBody")
            .map(text_body_text)
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    let sp_pr = shape.child("spPr");
    let preset = sp_pr
        .and_then(|p| p.child("prstGeom"))
        .and_then(|g| g.attr("prst"))
        .map(str::to_string);
    let fill = sp_pr.and_then(|p| {
        if p.child("noFill").is_some() {
            return Some("none".to_string());
        }
        solid_rgb(p.child("solidFill")?)
    });
    let ln = sp_pr.and_then(|p| p.child("ln"));
    let line_color = ln.and_then(|l| {
        if l.child("noFill").is_some() {
            return Some("none".to_string());
        }
        solid_rgb(l.child("solidFill")?)
    });
    let line_width_emu = ln
        .and_then(|l| l.attr("w"))
        .and_then(|w| w.parse::<i64>().ok());
    let text_style = tx.map(TextStyle::of).unwrap_or_default();
    ShapeSummary {
        preset,
        fill,
        line_color,
        line_width_emu,
        alignment: text_style.alignment,
        font_family: text_style.font_family,
        font_size_pt: text_style.font_size_pt,
        font_color: text_style.font_color,
        bold: text_style.bold,
        italic: text_style.italic,
        underline: text_style.underline,
        shape_index: i,
        shape_id: c_nv.and_then(|c| c.attr("id")).and_then(|v| v.parse().ok()),
        name: c_nv.and_then(|c| c.attr("name")).map(str::to_string),
        kind,
        placeholder: placeholder_type(shape),
        bounds: shape_bounds(shape),
        has_text_frame: tx.is_some(),
        text,
        field_spans: tx.map(field_spans).unwrap_or_default(),
    }
}

/// A text body's style, as `ShapeSummary` reads it back.
#[derive(Default)]
struct TextStyle {
    alignment: Option<String>,
    font_family: Option<String>,
    font_size_pt: Option<f64>,
    font_color: Option<String>,
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
}

/// The one value every item gives: none when any gives none or they differ.
fn uniform<T: PartialEq>(mut values: impl Iterator<Item = Option<T>>) -> Option<T> {
    let first = values.next()??;
    values.all(|v| v.as_ref() == Some(&first)).then_some(first)
}

/// An `ST_OnOff`-style flag (`1`, `true`, `0`, `false`).
fn on_off(v: &str) -> Option<bool> {
    match v {
        "1" | "true" | "on" => Some(true),
        "0" | "false" | "off" => Some(false),
        _ => None,
    }
}

impl TextStyle {
    fn of(tx: &Element) -> TextStyle {
        let paras: Vec<&Element> = tx.children_named("p").collect();
        // The run properties: every run's (and field's); a body without runs,
        // its paragraphs' end properties (what new text takes).
        let runs: Vec<Option<&Element>> = paras
            .iter()
            .flat_map(|p| p.elements())
            .filter(|c| matches!(c.local_name(), "r" | "fld"))
            .map(|c| c.child("rPr"))
            .collect();
        let rprs: Vec<Option<&Element>> = if runs.is_empty() {
            paras.iter().map(|p| p.child("endParaRPr")).collect()
        } else {
            runs
        };
        let level = tx.path(&["lstStyle", "lvl1pPr"]);
        let def = level.and_then(|l| l.child("defRPr"));
        // Every run's value; when none says any, the list style's.
        let read = |f: &dyn Fn(&Element) -> Option<String>| -> Option<String> {
            if !rprs.is_empty() && rprs.iter().any(|r| r.and_then(f).is_some()) {
                uniform(rprs.iter().map(|r| r.and_then(f)))
            } else {
                def.and_then(f)
            }
        };
        let attr = |name: &'static str| move |r: &Element| r.attr(name).map(str::to_string);
        let alignment = {
            let algn = |p: &&Element| {
                p.child("pPr")
                    .and_then(|q| q.attr("algn"))
                    .map(str::to_string)
            };
            if paras.iter().any(|p| algn(p).is_some()) {
                uniform(paras.iter().map(algn))
            } else {
                level.and_then(|l| l.attr("algn")).map(str::to_string)
            }
        };
        TextStyle {
            alignment,
            // A theme font (`+mn-lt`, `+mj-ea`: PowerPoint's "(Body)" and
            // "(Headings)") is set but has no name of its own here: unset.
            font_family: read(&|r: &Element| {
                r.child("latin")?.attr("typeface").map(str::to_string)
            })
            .filter(|f| !f.is_empty() && !is_theme_font(f)),
            font_size_pt: read(&attr("sz"))
                .and_then(|v| v.parse::<f64>().ok())
                .map(|sz| sz / 100.0),
            // Any fill of a run's own counts as set: an RGB one reads as
            // `RRGGBB`, a theme or preset one (or a gradient, pattern or
            // none) as unset rather than letting the list style's show.
            font_color: read(&|r: &Element| {
                if let Some(fill) = r.child("solidFill") {
                    return Some(solid_rgb(fill).unwrap_or_default());
                }
                ["gradFill", "pattFill", "noFill"]
                    .iter()
                    .any(|f| r.child(f).is_some())
                    .then(String::new)
            })
            .filter(|c| !c.is_empty()),
            bold: read(&attr("b")).as_deref().and_then(on_off),
            italic: read(&attr("i")).as_deref().and_then(on_off),
            underline: read(&attr("u")).map(|u| u != "none"),
        }
    }
}

/// A theme font reference (`+mn-lt`, `+mj-ea`, `+mn-cs`, …), not a name.
fn is_theme_font(typeface: &str) -> bool {
    typeface.starts_with("+mn-") || typeface.starts_with("+mj-")
}

/// `RRGGBB` of a solid fill in an RGB color.
fn solid_rgb(fill: &Element) -> Option<String> {
    let v = fill.child("srgbClr")?.attr("val")?;
    (v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit())).then(|| v.to_ascii_uppercase())
}

/// A slide's own solid background color.
pub(crate) fn slide_background(doc: &Document) -> Option<String> {
    solid_rgb(doc.root.path(&["cSld", "bg", "bgPr", "solidFill"])?)
}

/// The notes slide part for a slide, if it has one.
pub(crate) fn notes_part(
    pkg: &OfficePackage,
    slide_part: &str,
) -> Result<Option<String>, OfficeError> {
    Ok(pkg
        .rels_for(slide_part)?
        .into_iter()
        .find(|r| r.rel_type.ends_with("/notesSlide") && !r.external)
        .map(|r| pkg.canonical_name(&r.target).unwrap_or(r.target)))
}

/// The speaker-notes text body of a notes slide: its body placeholder.
pub(crate) fn notes_body(doc: &Document) -> Option<&Element> {
    let tree = sp_tree(doc)?;
    top_shapes(tree)
        .into_iter()
        .find(|s| placeholder_type(s).as_deref() == Some("body"))
}

pub(crate) fn notes_text(
    pkg: &OfficePackage,
    slide_part: &str,
) -> Result<Option<String>, OfficeError> {
    let Some(part) = notes_part(pkg, slide_part)? else {
        return Ok(None);
    };
    let Some(doc) = pkg.xml_opt(&part)? else {
        return Ok(None);
    };
    Ok(Some(
        notes_body(&doc)
            .and_then(|s| s.child("txBody"))
            .map(text_body_text)
            .unwrap_or_default(),
    ))
}

/// Inspect a presentation.
pub fn inspect_pptx(bytes: &[u8]) -> Result<DeckSummary, OfficeError> {
    inspect_deck(&OfficePackage::from_bytes(bytes)?)
}

pub fn inspect_deck(pkg: &OfficePackage) -> Result<DeckSummary, OfficeError> {
    let deck = load_deck(pkg)?;
    let size = deck.doc.root.child("sldSz");
    let slide_width = size.and_then(|s| s.attr("cx")).and_then(|v| v.parse().ok());
    let slide_height = size.and_then(|s| s.attr("cy")).and_then(|v| v.parse().ok());
    let mut slides = Vec::new();
    let mut warnings = Vec::new();
    let mut inherit = Inheritance::new(pkg);
    for (slide_index, entry) in deck.slides.iter().enumerate() {
        let doc = pkg.xml(&entry.part)?;
        // The slide's layout, resolved at most once and only when one of
        // its placeholders takes its place from there.
        let mut layout: Option<Option<String>> = None;
        let shapes: Vec<ShapeSummary> = sp_tree(&doc)
            .map(|t| {
                top_shapes(t)
                    .into_iter()
                    .enumerate()
                    .map(|(i, s)| {
                        let mut summary = summarize_shape(i, s);
                        if summary.bounds.is_none() {
                            if let Some(key) = ph_key(s) {
                                let layout =
                                    layout.get_or_insert_with(|| inherit.slide_layout(&entry.part));
                                summary.bounds =
                                    inherit.bounds(layout.as_deref(), &key, shape_xfrm_parts(s));
                            }
                        }
                        summary
                    })
                    .collect()
            })
            .unwrap_or_default();
        let title = shapes
            .iter()
            .find(|s| matches!(s.placeholder.as_deref(), Some("title" | "ctrTitle")))
            .map(|s| s.text.clone())
            .filter(|t| !t.trim().is_empty());
        lint(
            slide_index,
            entry.slide_id,
            &shapes,
            slide_width,
            slide_height,
            &mut warnings,
        );
        slides.push(SlideSummary {
            slide_id: entry.slide_id,
            rel_id: entry.rel_id.clone(),
            slide_index,
            part_path: entry.part.clone(),
            hidden: matches!(doc.root.attr("show"), Some("0" | "false")),
            title,
            shape_count: shapes.len(),
            shapes,
            notes: notes_text(pkg, &entry.part)?,
            background: slide_background(&doc),
        });
    }
    warnings.truncate(MAX_WARNINGS);
    Ok(DeckSummary {
        slide_width,
        slide_height,
        slides,
        warnings,
    })
}

// -- placeholder geometry inheritance ---------------------------------------
//
// A placeholder without a whole transform of its own takes its place from
// the matching placeholder on its slide layout, and that one from the slide
// master (ECMA-376 Part 1, 19.3.1.36), piece by piece: an offset or extent
// written lower down wins over the one above it. Layouts and masters are
// read at most once per deck; anything missing, external or unreadable along
// the way leaves the shape without bounds rather than failing the
// inspection.

/// A placeholder's `p:ph` key: its raw `type` (absent means `body`) and its
/// `idx`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct PhKey {
    ty: Option<String>,
    idx: Option<u32>,
}

impl PhKey {
    /// The type as written, `body` when left out.
    fn effective(&self) -> &str {
        self.ty.as_deref().unwrap_or("body")
    }

    /// The type as a layout is matched by when no placeholder there has
    /// it exactly: a centred title is a title, and a type left out is the
    /// content placeholder `obj` (its schema default).
    fn layout_type(&self) -> &str {
        match self.ty.as_deref() {
            None | Some("obj") => "obj",
            Some("ctrTitle" | "title") => "title",
            Some(other) => other,
        }
    }

    /// The type a slide master declares for it: masters carry only
    /// `title`, `body`, `dt`, `ftr` and `sldNum` (and the notes/handout
    /// kinds), so centred titles fall back to `title` and content kinds to
    /// `body`.
    fn master_type(&self) -> &str {
        match self.effective() {
            "ctrTitle" => "title",
            "subTitle" | "obj" | "tbl" | "chart" | "dgm" | "clipArt" | "media" | "pic" => "body",
            other => other,
        }
    }
}

/// A shape's placeholder key, when it is a placeholder.
fn ph_key(shape: &Element) -> Option<PhKey> {
    let ph = nv_props(shape)?.child("nvPr")?.child("ph")?;
    Some(PhKey {
        ty: ph.attr("type").map(|t| t.trim().to_string()),
        idx: ph.attr("idx").and_then(|v| v.trim().parse().ok()),
    })
}

/// A placeholder on a layout or master, with its own transform pieces.
#[derive(Debug, Clone)]
struct PhEntry {
    key: PhKey,
    xfrm: XfrmParts,
}

/// The placeholders of a layout or master part's shape tree.
fn placeholders(doc: &Document) -> Vec<PhEntry> {
    sp_tree(doc)
        .map(|t| {
            top_shapes(t)
                .into_iter()
                .filter_map(|s| {
                    ph_key(s).map(|key| PhEntry {
                        key,
                        xfrm: shape_xfrm_parts(s),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Of several candidates, the one whose type matches exactly, else the
/// first with bounds, else the first.
fn pick<'a>(cands: &[&'a PhEntry], ty: &str, norm: fn(&PhKey) -> &str) -> Option<&'a PhEntry> {
    cands
        .iter()
        .find(|e| norm(&e.key) == ty)
        .or_else(|| cands.iter().find(|e| e.xfrm.bounds().is_some()))
        .or_else(|| cands.first())
        .copied()
}

/// The layout placeholder a slide placeholder inherits from: by `idx`
/// first, else by exact type, else by an equivalent one (`ctrTitle` and
/// `title`; `obj` and a type left out).
fn match_layout<'a>(table: &'a [PhEntry], key: &PhKey) -> Option<&'a PhEntry> {
    if let Some(i) = key.idx {
        let by_idx: Vec<&PhEntry> = table.iter().filter(|e| e.key.idx == Some(i)).collect();
        if !by_idx.is_empty() {
            return pick(&by_idx, key.effective(), PhKey::effective);
        }
    }
    let by_type: Vec<&PhEntry> = table
        .iter()
        .filter(|e| e.key.effective() == key.effective())
        .collect();
    if !by_type.is_empty() {
        return pick(&by_type, key.effective(), PhKey::effective);
    }
    let equivalent: Vec<&PhEntry> = table
        .iter()
        .filter(|e| e.key.layout_type() == key.layout_type())
        .collect();
    pick(&equivalent, key.effective(), PhKey::effective)
}

/// The master placeholder a layout (or slide) placeholder inherits from:
/// by `idx` among placeholders of a compatible type, then by exact type,
/// then by the master type (`ctrTitle` as `title`, content kinds as
/// `body`).
fn match_master<'a>(table: &'a [PhEntry], key: &PhKey) -> Option<&'a PhEntry> {
    if let Some(i) = key.idx {
        // A master's indexes number its own few placeholders (body 1, date
        // 2, ...): an index shared with one of another kind is a different
        // placeholder, not this one.
        let by_idx: Vec<&PhEntry> = table
            .iter()
            .filter(|e| e.key.idx == Some(i) && e.key.master_type() == key.master_type())
            .collect();
        if !by_idx.is_empty() {
            return pick(&by_idx, key.effective(), PhKey::effective);
        }
    }
    let exact: Vec<&PhEntry> = table
        .iter()
        .filter(|e| e.key.effective() == key.effective())
        .collect();
    if !exact.is_empty() {
        return pick(&exact, key.effective(), PhKey::effective);
    }
    let fallback: Vec<&PhEntry> = table
        .iter()
        .filter(|e| e.key.master_type() == key.master_type())
        .collect();
    pick(&fallback, key.master_type(), PhKey::master_type)
}

/// A slide layout's placeholders and its master's part.
#[derive(Debug, Default)]
struct LayoutInfo {
    placeholders: Vec<PhEntry>,
    master: Option<String>,
}

/// The first internal relationship of a part whose type ends with `kind`,
/// as a canonical part name. None when there is none or the part's
/// relationships cannot be read.
fn related_part(pkg: &OfficePackage, part: &str, kind: &str) -> Option<String> {
    pkg.rels_for(part)
        .ok()?
        .into_iter()
        .find(|r| r.rel_type.ends_with(kind) && !r.external)
        .map(|r| pkg.canonical_name(&r.target).unwrap_or(r.target))
}

/// A part's placeholders, or none when it is missing or unreadable.
fn part_placeholders(pkg: &OfficePackage, part: &str) -> Option<Vec<PhEntry>> {
    pkg.xml_opt(part).ok().flatten().map(|d| placeholders(&d))
}

/// The transform pieces a placeholder takes from its layout, else its
/// master, leaving its own transform out: what a transform written onto it
/// is completed from, piece by piece (a layout may give an extent alone
/// with no master placeholder to give the offset). None for a shape that
/// is not a placeholder; pieces it has nothing to inherit for are left out.
pub(crate) fn inherited_parts(
    pkg: &OfficePackage,
    slide_part: &str,
    shape: &Element,
) -> Option<XfrmParts> {
    let key = ph_key(shape)?;
    let mut inherit = Inheritance::new(pkg);
    let layout = inherit.slide_layout(slide_part);
    Some(inherit.parts(layout.as_deref(), &key, XfrmParts::default()))
}

/// Per-deck cache of layout and master placeholder tables, by part name.
struct Inheritance<'a> {
    pkg: &'a OfficePackage,
    layouts: HashMap<String, LayoutInfo>,
    masters: HashMap<String, Vec<PhEntry>>,
}

impl<'a> Inheritance<'a> {
    fn new(pkg: &'a OfficePackage) -> Self {
        Self {
            pkg,
            layouts: HashMap::new(),
            masters: HashMap::new(),
        }
    }

    /// A slide's layout part.
    fn slide_layout(&self, slide_part: &str) -> Option<String> {
        related_part(self.pkg, slide_part, "/slideLayout")
    }

    fn layout(&mut self, part: &str) -> &LayoutInfo {
        let pkg = self.pkg;
        self.layouts
            .entry(part.to_string())
            .or_insert_with(|| match part_placeholders(pkg, part) {
                Some(placeholders) => LayoutInfo {
                    placeholders,
                    master: related_part(pkg, part, "/slideMaster"),
                },
                None => LayoutInfo::default(),
            })
    }

    fn master(&mut self, part: &str) -> &[PhEntry] {
        let pkg = self.pkg;
        self.masters
            .entry(part.to_string())
            .or_insert_with(|| part_placeholders(pkg, part).unwrap_or_default())
    }

    /// The bounds of a placeholder whose own transform (`own`) is not whole:
    /// its missing pieces from its layout, else from the master.
    fn bounds(&mut self, layout_part: Option<&str>, key: &PhKey, own: XfrmParts) -> Option<Bounds> {
        self.parts(layout_part, key, own).bounds()
    }

    /// A placeholder's own transform pieces (`own`) with each missing one
    /// taken from its layout, else from the master; still missing when
    /// neither has it.
    fn parts(&mut self, layout_part: Option<&str>, key: &PhKey, own: XfrmParts) -> XfrmParts {
        let Some(layout_part) = layout_part else {
            return own;
        };
        let layout = self.layout(layout_part);
        let master_part = layout.master.clone();
        let (acc, master_key) = match match_layout(&layout.placeholders, key) {
            Some(e) => {
                let acc = own.over(e.xfrm);
                if acc.bounds().is_some() {
                    return acc;
                }
                // The master placeholder is the layout's: by the layout
                // placeholder's own type (a type left out is `body`), not
                // the slide's.
                let master_key = PhKey {
                    ty: e.key.ty.clone(),
                    idx: e.key.idx.or(key.idx),
                };
                (acc, master_key)
            }
            None => (own, key.clone()),
        };
        let Some(master_part) = master_part else {
            return acc;
        };
        match match_master(self.master(&master_part), &master_key) {
            Some(master) => acc.over(master.xfrm),
            None => acc,
        }
    }

    /// Whether the layout gives this placeholder its whole box from one of
    /// its own of the very same type: the one case a renderer that matches
    /// placeholders by exact type and takes a transform whole (never piece
    /// by piece) resolves as this crate does.
    fn whole_from_same_type(&mut self, layout_part: Option<&str>, key: &PhKey) -> bool {
        let Some(layout_part) = layout_part else {
            return false;
        };
        match_layout(&self.layout(layout_part).placeholders, key)
            .is_some_and(|e| e.key.effective() == key.effective() && e.xfrm.bounds().is_some())
    }
}

/// A slide placeholder given its whole box in a copy made only to be drawn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RenderBox {
    pub(crate) slide_index: usize,
    pub(crate) shape_index: usize,
    pub(crate) bounds: Bounds,
}

/// The slide placeholders a simpler renderer would place elsewhere than
/// [`inspect_deck`] bounds them, each with the box it is bounded by: those
/// with a partial transform of their own (an offset or an extent alone,
/// merged piece by piece with what they inherit), and those whose box comes
/// from a layout or master placeholder of another type (a centred title on
/// a title-only layout takes the layout's `title`) or through a layout
/// placeholder with no whole box of its own. A placeholder with a whole
/// transform of its own, or none and a whole box on a layout placeholder of
/// its own type, is left out: every renderer draws it alike. So is one
/// with no box to give (nothing inherited completes it).
///
/// `@p10node/office-engine` (0.22) neither merges a partial `a:xfrm` (an
/// offset alone is drawn 0 by 0, an extent alone at 0,0) nor matches a
/// `ctrTitle` to a layout's `title`; written whole, the box is drawn where
/// the canvas lays its hit box.
pub(crate) fn render_boxes(pkg: &OfficePackage) -> Result<Vec<RenderBox>, OfficeError> {
    let deck = load_deck(pkg)?;
    let mut inherit = Inheritance::new(pkg);
    let mut out = Vec::new();
    for (slide_index, entry) in deck.slides.iter().enumerate() {
        let doc = pkg.xml(&entry.part)?;
        let Some(tree) = sp_tree(&doc) else { continue };
        let mut layout: Option<Option<String>> = None;
        for (shape_index, shape) in top_shapes(tree).into_iter().enumerate() {
            let Some(key) = ph_key(shape) else { continue };
            let own = shape_xfrm_parts(shape);
            if own.bounds().is_some() {
                continue;
            }
            let layout = layout
                .get_or_insert_with(|| inherit.slide_layout(&entry.part))
                .as_deref();
            let Some(bounds) = inherit.bounds(layout, &key, own) else {
                continue;
            };
            let partial = own.off.is_some() || own.ext.is_some();
            if partial || !inherit.whole_from_same_type(layout, &key) {
                out.push(RenderBox {
                    slide_index,
                    shape_index,
                    bounds,
                });
            }
        }
    }
    Ok(out)
}

fn lint(
    slide_index: usize,
    slide_id: u32,
    shapes: &[ShapeSummary],
    w: Option<i64>,
    h: Option<i64>,
    out: &mut Vec<LintWarning>,
) {
    if out.len() >= MAX_WARNINGS {
        return;
    }
    if let (Some(w), Some(h)) = (w, h) {
        for s in shapes {
            let Some(b) = s.bounds else { continue };
            if b.x < 0 || b.y < 0 || b.x.saturating_add(b.cx) > w || b.y.saturating_add(b.cy) > h {
                out.push(LintWarning {
                    slide_index,
                    slide_id,
                    kind: LintKind::OutOfBounds,
                    shape_indexes: vec![s.shape_index],
                    message: format!(
                        "{} extends past the slide edge",
                        s.name.as_deref().unwrap_or("A shape")
                    ),
                });
            }
        }
    }
    let texty: Vec<&ShapeSummary> = shapes
        .iter()
        .filter(|s| s.bounds.is_some() && !s.text.trim().is_empty())
        .collect();
    for (i, a) in texty.iter().enumerate() {
        for b in &texty[i + 1..] {
            if out.len() >= MAX_WARNINGS {
                return;
            }
            if let (Some(ba), Some(bb)) = (a.bounds, b.bounds) {
                if ba.intersects(&bb) {
                    out.push(LintWarning {
                        slide_index,
                        slide_id,
                        kind: LintKind::Overlap,
                        shape_indexes: vec![a.shape_index, b.shape_index],
                        message: format!(
                            "{} overlaps {}",
                            a.name.as_deref().unwrap_or("A text shape"),
                            b.name.as_deref().unwrap_or("another text shape")
                        ),
                    });
                }
            }
        }
    }
}
