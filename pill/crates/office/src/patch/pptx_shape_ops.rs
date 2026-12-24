//! Presentation shape operations: preset shapes, stacking order and slide
//! backgrounds.

use crate::package::sha256_hex;
use crate::pptx;
use crate::xml::{escape_attr, Splice};

use super::pptx_ops::{
    color_or_none, fill_xml, require_editable, runs_xml, Media, A_NS, MAX_COORD,
};
use super::util::{self, check_hash, prefix_for};
use super::{check_text, invalid, unsupported, PatchError, Patcher, ShapePreset, ZOrder};

/// How far `pptx_duplicate_shape` moves a copy each way by default, in
/// EMUs (0.53 cm, about 0.21").
pub(crate) const DUPLICATE_OFFSET: i64 = 190_500;

/// EMUs in a point.
const EMU_PER_PT: f64 = 12_700.0;

/// What `pptx_add_shape` draws.
pub(crate) struct NewShape<'a> {
    pub preset: ShapePreset,
    pub xywh: [i64; 4],
    pub fill: Option<&'a str>,
    pub outline_color: Option<&'a str>,
    pub outline_width_pt: Option<f64>,
    pub text: Option<&'a str>,
    pub name: Option<&'a str>,
}

impl ShapePreset {
    /// The DrawingML preset (`ST_ShapeType`) and PowerPoint's name for it.
    fn geometry(self) -> (&'static str, &'static str) {
        match self {
            ShapePreset::Rect => ("rect", "Rectangle"),
            ShapePreset::RoundRect => ("roundRect", "Rounded Rectangle"),
            ShapePreset::Ellipse => ("ellipse", "Oval"),
            ShapePreset::Line => ("line", "Straight Connector"),
            ShapePreset::RightArrow => ("rightArrow", "Right Arrow"),
        }
    }
}

impl Patcher {
    pub(super) fn pptx_add_shape(
        &mut self,
        i: usize,
        slide_index: usize,
        slide_id: Option<u32>,
        s: NewShape,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let [x, y, cx, cy] = s.xywh;
        if !(-MAX_COORD..=MAX_COORD).contains(&x)
            || !(-MAX_COORD..=MAX_COORD).contains(&y)
            || !(0..=MAX_COORD).contains(&cx)
            || !(0..=MAX_COORD).contains(&cy)
        {
            return Err(invalid(i, "the shape is off the coordinate range"));
        }
        let line = s.preset == ShapePreset::Line;
        let text = s.text.unwrap_or_default();
        if line && !text.is_empty() {
            return Err(invalid(i, "a line takes no text"));
        }
        if line && s.fill.is_some() {
            return Err(invalid(i, "a line has no fill"));
        }
        check_text(i, "text", &text.replace('\u{b}', "\n"), 1_000_000)?;
        if let Some(n) = s.name {
            check_text(i, "name", n, 255)?;
        }
        let fill = s.fill.map(|c| color_or_none(i, "fill", c)).transpose()?;
        let outline = s
            .outline_color
            .map(|c| color_or_none(i, "outline_color", c))
            .transpose()?;
        let width = match s.outline_width_pt {
            Some(pt) if !pt.is_finite() || !(0.0..=1584.0).contains(&pt) => {
                return Err(invalid(i, "outline_width_pt must be 0 to 1584"))
            }
            Some(pt) => Some((pt * EMU_PER_PT).round() as i64),
            None => None,
        };
        let rtl = util::is_rtl_text(text);
        let (prst, kind) = s.preset.geometry();
        self.insert_new_shape(i, slide_index, slide_id, expected_hash, |p, a, decl, id| {
            let name = s.name.map_or_else(
                || format!("{kind} {}", id.saturating_sub(1)),
                str::to_string,
            );
            let xfrm = format!(
                "<{a}:xfrm><{a}:off x=\"{x}\" y=\"{y}\"/><{a}:ext cx=\"{cx}\" cy=\"{cy}\"/></{a}:xfrm><{a}:prstGeom prst=\"{prst}\"><{a}:avLst/></{a}:prstGeom>"
            );
            let fill = fill.map(|f| fill_xml(a, f.as_deref()).1).unwrap_or_default();
            let ln = match (&outline, width) {
                (None, None) => String::new(),
                (o, w) => {
                    let w = w.map(|w| format!(" w=\"{w}\"")).unwrap_or_default();
                    match o {
                        Some(c) => format!("<{a}:ln{w}>{}</{a}:ln>", fill_xml(a, c.as_deref()).1),
                        None => format!("<{a}:ln{w}/>"),
                    }
                }
            };
            let scheme = |v: &str| format!("<{a}:schemeClr val=\"{v}\"/>");
            if line {
                // PowerPoint's own line: a connector styled by the theme.
                let style = format!(
                    "<{p}:style><{a}:lnRef idx=\"1\">{}</{a}:lnRef><{a}:fillRef idx=\"0\">{}</{a}:fillRef><{a}:effectRef idx=\"0\">{}</{a}:effectRef><{a}:fontRef idx=\"minor\">{}</{a}:fontRef></{p}:style>",
                    scheme("accent1"),
                    scheme("accent1"),
                    scheme("accent1"),
                    scheme("tx1")
                );
                return format!(
                    "<{p}:cxnSp{decl}><{p}:nvCxnSpPr><{p}:cNvPr id=\"{id}\" name=\"{}\"/><{p}:cNvCxnSpPr/><{p}:nvPr/></{p}:nvCxnSpPr><{p}:spPr>{xfrm}{ln}</{p}:spPr>{style}</{p}:cxnSp>",
                    escape_attr(&name)
                );
            }
            let style = format!(
                "<{p}:style><{a}:lnRef idx=\"2\"><{a}:schemeClr val=\"accent1\"><{a}:shade val=\"50000\"/></{a}:schemeClr></{a}:lnRef><{a}:fillRef idx=\"1\">{}</{a}:fillRef><{a}:effectRef idx=\"0\">{}</{a}:effectRef><{a}:fontRef idx=\"minor\">{}</{a}:fontRef></{p}:style>",
                scheme("accent1"),
                scheme("accent1"),
                scheme("lt1")
            );
            let ppr = if rtl {
                format!("<{a}:pPr algn=\"ctr\" rtl=\"1\"/>")
            } else {
                format!("<{a}:pPr algn=\"ctr\"/>")
            };
            let paras: String = text
                .split('\n')
                .map(|l| format!("<{a}:p>{ppr}{}</{a}:p>", runs_xml(a, "", l)))
                .collect();
            format!(
                "<{p}:sp{decl}><{p}:nvSpPr><{p}:cNvPr id=\"{id}\" name=\"{}\"/><{p}:cNvSpPr/><{p}:nvPr/></{p}:nvSpPr><{p}:spPr>{xfrm}{fill}{ln}</{p}:spPr>{style}<{p}:txBody><{a}:bodyPr rtlCol=\"{}\" anchor=\"ctr\"/><{a}:lstStyle/>{paras}</{p}:txBody></{p}:sp>",
                escape_attr(&name),
                if rtl { "1" } else { "0" }
            )
        })
    }

    pub(super) fn pptx_reorder_shape(
        &mut self,
        i: usize,
        slide_index: usize,
        at: usize,
        order: ZOrder,
    ) -> Result<(), PatchError> {
        let part = self.slide_part(i, slide_index)?;
        let doc = self.work.xml(&part)?;
        let tree = pptx::sp_tree(&doc).ok_or_else(|| unsupported(i, "slide has no shape tree"))?;
        let shapes = pptx::top_shapes(tree);
        let count = shapes.len();
        let last = count - 1;
        let to = match order {
            ZOrder::Front => last,
            ZOrder::Back => 0,
            ZOrder::Forward => (at + 1).min(last),
            ZOrder::Backward => at.saturating_sub(1),
        };
        if to == at {
            return Ok(());
        }
        let shape = shapes[at];
        let moved = shape.outer(&doc.src).to_string();
        let dest = if to > at {
            shapes[to].end
        } else {
            shapes[to].start
        };
        let bytes = doc.splice(vec![
            Splice::replace(shape.start, shape.end, ""),
            Splice::insert(dest, moved),
        ])?;
        self.set_part(&part, bytes)?;
        if let Some(m) = self.shape_map_mut(slide_index, count) {
            if at < m.len() && to < m.len() {
                let origin = m.remove(at);
                m.insert(to, origin);
            }
        }
        Ok(())
    }

    pub(super) fn pptx_duplicate_shape(
        &mut self,
        i: usize,
        slide_index: usize,
        at: usize,
        (dx, dy): (i64, i64),
    ) -> Result<(), PatchError> {
        let part = self.slide_part(i, slide_index)?;
        let doc = self.work.xml(&part)?;
        let src = &doc.src;
        let tree = pptx::sp_tree(&doc).ok_or_else(|| unsupported(i, "slide has no shape tree"))?;
        let shapes = pptx::top_shapes(tree);
        let count = shapes.len();
        let shape = shapes[at];
        if !matches!(shape.local_name(), "sp" | "pic" | "cxnSp") {
            return Err(unsupported(
                i,
                format!(
                    "a {} cannot be duplicated here; duplicate it in the full editor",
                    shape.name
                ),
            ));
        }
        require_editable(i, shape, Media::Locked)?;
        if pptx::placeholder_type(shape).is_some() {
            return Err(unsupported(
                i,
                "a placeholder cannot be duplicated; duplicate it in the full editor",
            ));
        }
        let c_nv = pptx::c_nv_pr(shape).ok_or_else(|| unsupported(i, "the shape has no id"))?;
        let off = shape
            .path(&["spPr", "xfrm", "off"])
            .ok_or_else(|| unsupported(i, "the shape has no position of its own"))?;
        let coord = |a: &str, d: i64| -> Result<i64, PatchError> {
            let v: i64 = off
                .attr(a)
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| unsupported(i, "the shape's position is unreadable"))?;
            v.checked_add(d)
                .filter(|v| (-MAX_COORD..=MAX_COORD).contains(v))
                .ok_or_else(|| invalid(i, "the copy would be off the coordinate range"))
        };
        let (x, y) = (coord("x", dx)?, coord("y", dy)?);
        let id = doc
            .root
            .descendants()
            .into_iter()
            .filter(|e| e.local_name() == "cNvPr")
            .filter_map(|e| e.attr("id").and_then(|v| v.parse::<u32>().ok()))
            .max()
            .unwrap_or(1)
            .checked_add(1)
            .ok_or_else(|| unsupported(i, "the slide has no free shape id"))?;
        // The copy: a fresh id, no creation ids (which must be unique), and
        // the new position; every other byte as the original's.
        let id_text = id.to_string();
        // Only the extensions holding a creation id go; others (a
        // decorative mark) stay with the copy.
        let ext_list = c_nv.child("extLst");
        let kept_exts: Vec<&str> = ext_list
            .map(|l| {
                l.elements()
                    .filter(|e| e.descendants_named("creationId").next().is_none())
                    .map(|e| e.outer(src))
                    .collect()
            })
            .unwrap_or_default();
        let new_list = match ext_list {
            Some(l) if !kept_exts.is_empty() => vec![(
                "extLst",
                format!(
                    "{}{}</{}>",
                    l.rebuild_start_tag(&[], &[], false),
                    kept_exts.concat(),
                    l.name
                ),
            )],
            _ => Vec::new(),
        };
        let mut pieces = vec![
            (
                c_nv.start,
                c_nv.end,
                util::rebuild_element(
                    c_nv,
                    src,
                    &[("id", &id_text)],
                    &[],
                    &["hlinkClick", "hlinkHover", "extLst"],
                    &["extLst"],
                    new_list,
                ),
            ),
            (
                off.start,
                off.end,
                off.rebuild_start_tag(&[("x", &x.to_string()), ("y", &y.to_string())], &[], true),
            ),
        ];
        pieces.sort_by_key(|p| p.0);
        let mut copy = String::new();
        let mut cur = shape.start;
        for (a, b, text) in pieces {
            copy.push_str(&src[cur..a]);
            copy.push_str(&text);
            cur = b;
        }
        copy.push_str(&src[cur..shape.end]);
        // Namespaces declared on the original itself go with the copy.
        let dest = tree.child("extLst").map_or(tree.close_start, |e| e.start);
        let bytes = doc.splice(vec![Splice::insert(dest, copy)])?;
        self.set_part(&part, bytes)?;
        if let Some(m) = self.shape_map_mut(slide_index, count) {
            m.push(None);
        }
        Ok(())
    }

    pub(super) fn pptx_set_background(
        &mut self,
        i: usize,
        slide_index: usize,
        slide_id: Option<u32>,
        color: &str,
        expected_hash: Option<&str>,
    ) -> Result<(), PatchError> {
        let color = color_or_none(i, "color", color)?;
        let entry = self.slide_entry(i, slide_index, slide_id)?;
        check_hash(
            i,
            expected_hash,
            &self
                .work
                .part(&entry.part)
                .map(sha256_hex)
                .unwrap_or_default(),
        )?;
        let doc = self.work.xml(&entry.part)?;
        let c_sld = doc
            .root
            .child("cSld")
            .filter(|c| !c.self_closing)
            .ok_or_else(|| unsupported(i, "the slide has no content"))?;
        let bg = c_sld.child("bg");
        let edit = match (color, bg) {
            (None, None) => return Ok(()),
            (None, Some(b)) => Splice::replace(b.start, b.end, ""),
            (Some(c), bg) => {
                let (a, decl) = match prefix_for(&doc.root, A_NS) {
                    Some(a) => (a, String::new()),
                    None => ("a".to_string(), format!(" xmlns:a=\"{A_NS}\"")),
                };
                let (tag, pr) = (c_sld.qualify("bg"), c_sld.qualify("bgPr"));
                let xml = format!(
                    "<{tag}{decl}><{pr}><{a}:solidFill><{a}:srgbClr val=\"{c}\"/></{a}:solidFill><{a}:effectLst/></{pr}></{tag}>"
                );
                match bg {
                    Some(b) => Splice::replace(b.start, b.end, xml),
                    // The background is the slide content's first child.
                    None => Splice::insert(c_sld.open_end, xml),
                }
            }
        };
        let bytes = doc.splice(vec![edit])?;
        self.set_part(&entry.part, bytes)
    }
}
