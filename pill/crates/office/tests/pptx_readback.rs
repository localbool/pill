//! A shape's style reads back through `inspect_pptx` exactly as the
//! presentation operations write it: fill, outline, alignment, font and run
//! attributes, and the slide's background.

mod common;

use common::*;
use pill_office::pptx::{ShapeKind, ShapeSummary};
use pill_office::{apply_patches, inspect_pptx, DeckSummary, OfficePatch};
use serde_json::json;

fn apply(before: &[u8], v: serde_json::Value) -> Vec<u8> {
    let ops: Vec<OfficePatch> = serde_json::from_value(v).unwrap();
    apply_patches(before, &ops).unwrap().bytes
}

fn deck(bytes: &[u8]) -> DeckSummary {
    inspect_pptx(bytes).unwrap()
}

fn by_id(d: &DeckSummary, slide: usize, id: u32) -> ShapeSummary {
    d.slides[slide]
        .shapes
        .iter()
        .find(|s| s.shape_id == Some(id))
        .unwrap_or_else(|| panic!("no shape {id} on slide {slide}"))
        .clone()
}

#[test]
fn the_files_own_style_reads_back() {
    // Each fixture paragraph: `<a:pPr algn="l"/>`, runs `sz="2400" b="1"`.
    let body = by_id(&deck(&pptx()), 0, 3);
    assert_eq!(body.alignment.as_deref(), Some("l"));
    assert_eq!(body.font_size_pt, Some(24.0));
    assert_eq!(body.bold, Some(true));
    assert_eq!(body.italic, None);
    assert_eq!(body.underline, None);
    assert_eq!(body.font_family, None);
    assert_eq!(body.font_color, None);
    assert_eq!(body.fill, None);
    assert_eq!(body.line_color, None);
    assert_eq!(body.line_width_emu, None);
    // A picture has no text: none of the text's style.
    let pic = by_id(&deck(&pptx()), 0, 4);
    assert_eq!(pic.kind, ShapeKind::Picture);
    assert_eq!(
        (pic.alignment, pic.font_size_pt, pic.bold),
        (None, None, None)
    );
}

#[test]
fn set_shape_style_round_trips() {
    let out = apply(
        &pptx(),
        json!([{ "op": "pptx_set_shape_style", "slide_index": 0, "shape": { "id": 3 }, "style": {
            "fill": "ff0000",
            "line_color": "00ff00",
            "line_width": 12700,
            "font_family": "Georgia",
            "alignment": "center",
            "text": { "bold": false, "italic": true, "underline": true, "color": "0000ff", "size_pt": 20.5 },
        } }]),
    );
    let s = by_id(&deck(&out), 0, 3);
    assert_eq!(s.fill.as_deref(), Some("FF0000"));
    assert_eq!(s.line_color.as_deref(), Some("00FF00"));
    assert_eq!(s.line_width_emu, Some(12700));
    assert_eq!(s.alignment.as_deref(), Some("ctr"));
    assert_eq!(s.font_family.as_deref(), Some("Georgia"));
    assert_eq!(s.font_size_pt, Some(20.5));
    assert_eq!(s.font_color.as_deref(), Some("0000FF"));
    assert_eq!(s.bold, Some(false));
    assert_eq!(s.italic, Some(true));
    assert_eq!(s.underline, Some(true));
    assert_eq!(s.text, "Point one\nPoint two");

    // Each alignment as written, an outline and fill taken away, underline off.
    for (al, algn) in [
        ("left", "l"),
        ("right", "r"),
        ("justify", "just"),
        ("center", "ctr"),
    ] {
        let again = apply(
            &out,
            json!([{ "op": "pptx_set_shape_style", "slide_index": 0, "shape": { "id": 3 }, "style": {
                "fill": "none", "line_color": "none", "alignment": al, "text": { "underline": false },
            } }]),
        );
        let s = by_id(&deck(&again), 0, 3);
        assert_eq!(s.alignment.as_deref(), Some(algn));
        assert_eq!(s.fill.as_deref(), Some("none"));
        assert_eq!(s.line_color.as_deref(), Some("none"));
        // The width stays when only the color changes.
        assert_eq!(s.line_width_emu, Some(12700));
        assert_eq!(s.underline, Some(false));
        // What wasn't touched stays as it was.
        assert_eq!(s.font_family.as_deref(), Some("Georgia"));
        assert_eq!(s.font_size_pt, Some(20.5));
        assert_eq!(s.italic, Some(true));
    }
}

#[test]
fn add_shape_then_style_round_trips() {
    let out = apply(
        &pptx(),
        json!([{ "op": "pptx_add_shape", "slide_index": 1, "preset": "rect", "x": 100, "y": 200, "cx": 3000000, "cy": 1000000,
                 "fill": "336699", "outline_color": "112233", "outline_width_pt": 2, "text": "Hello\nWorld", "name": "Card" }]),
    );
    let d = deck(&out);
    let added = d.slides[1]
        .shapes
        .iter()
        .find(|s| s.name.as_deref() == Some("Card"))
        .unwrap()
        .clone();
    assert_eq!(added.preset.as_deref(), Some("rect"));
    assert_eq!(added.fill.as_deref(), Some("336699"));
    assert_eq!(added.line_color.as_deref(), Some("112233"));
    assert_eq!(added.line_width_emu, Some(25400));
    // Its paragraphs are centred; its runs carry no font of their own.
    assert_eq!(added.alignment.as_deref(), Some("ctr"));
    assert_eq!(added.text, "Hello\nWorld");
    assert_eq!(
        (
            added.font_family,
            added.font_size_pt,
            added.font_color,
            added.bold
        ),
        (None, None, None, None)
    );

    let id = added.shape_id.unwrap();
    let styled = apply(
        &out,
        json!([{ "op": "pptx_set_shape_style", "slide_index": 1, "shape": { "id": id }, "style": {
            "alignment": "justify", "line_width": 9525,
            "text": { "size_pt": 18, "bold": true, "color": "FFFFFF", "font_family": "Inter" },
        } }]),
    );
    let s = by_id(&deck(&styled), 1, id);
    assert_eq!(s.alignment.as_deref(), Some("just"));
    assert_eq!(s.line_width_emu, Some(9525));
    assert_eq!(s.line_color.as_deref(), Some("112233"));
    assert_eq!(s.fill.as_deref(), Some("336699"));
    assert_eq!(s.font_size_pt, Some(18.0));
    assert_eq!(s.bold, Some(true));
    assert_eq!(s.font_color.as_deref(), Some("FFFFFF"));
    assert_eq!(s.font_family.as_deref(), Some("Inter"));
    assert_eq!(s.italic, None);
    assert_eq!(s.underline, None);

    // A line: its outline only.
    let line = apply(
        &out,
        json!([{ "op": "pptx_add_shape", "slide_index": 0, "preset": "line", "x": 0, "y": 0, "cx": 1000, "cy": 0, "outline_color": "FF0000", "name": "Rule" }]),
    );
    let l = deck(&line).slides[0]
        .shapes
        .iter()
        .find(|s| s.name.as_deref() == Some("Rule"))
        .unwrap()
        .clone();
    assert_eq!(l.kind, ShapeKind::Connector);
    assert_eq!(l.line_color.as_deref(), Some("FF0000"));
    assert_eq!(l.line_width_emu, None);
    assert_eq!(l.fill, None);
}

#[test]
fn slide_background_round_trips() {
    let out = apply(
        &pptx(),
        json!([{ "op": "pptx_set_slide_background", "slide_index": 1, "color": "#abcdef" }]),
    );
    let d = deck(&out);
    assert_eq!(d.slides[1].background.as_deref(), Some("ABCDEF"));
    assert_eq!(d.slides[0].background, None);
    let cleared = apply(
        &out,
        json!([{ "op": "pptx_set_slide_background", "slide_index": 1, "color": "none" }]),
    );
    assert_eq!(deck(&cleared).slides[1].background, None);
}

#[test]
fn mixed_runs_read_as_unset_and_the_list_style_fills_in() {
    let parts = edit(pptx_parts(), "ppt/slides/slide1.xml", |s| {
        s
            // The body's first run another size and italic: sizes mixed.
            .replacen(
                r#"sz="2400" b="1"/><a:t>Point one"#,
                r#"sz="1800" b="1" i="1"/><a:t>Point one"#,
                1,
            )
            // The second paragraph right-aligned: alignment mixed.
            .replacen(
                r#"<a:pPr algn="l"/><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>Point two"#,
                r#"<a:pPr algn="r"/><a:r><a:rPr lang="en-US" sz="2400" b="1" u="dbl"/><a:t>Point two"#,
                1,
            )
            // The title says nothing itself: its list style does.
            .replacen(
                r#"<a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>Welcome"#,
                r#"<a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="4000" i="1"><a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:latin typeface="Inter"/></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:r><a:rPr lang="en-US"/><a:t>Welcome"#,
                1,
            )
    });
    let d = deck(&zip_of(&parts));
    let body = by_id(&d, 0, 3);
    assert_eq!(body.font_size_pt, None, "24 and 18 pt");
    assert_eq!(body.alignment, None, "left and right");
    assert_eq!(body.bold, Some(true));
    // One run italic, the other unset: not all italic.
    assert_eq!(body.italic, None);
    assert_eq!(body.underline, None);
    let title = by_id(&d, 0, 2);
    assert_eq!(title.text, "Welcome");
    assert_eq!(title.alignment.as_deref(), Some("r"));
    assert_eq!(title.font_size_pt, Some(40.0));
    assert_eq!(title.italic, Some(true));
    assert_eq!(title.font_family.as_deref(), Some("Inter"));
    assert_eq!(title.font_color.as_deref(), Some("123456"));
    assert_eq!(title.bold, None);
}

#[test]
fn summaries_without_style_stay_as_they_were() {
    // Older summaries (no style keys) still read; unset style keys aren't written.
    let old = json!({
        "shape_index": 0, "shape_id": 4, "name": "Picture 3", "kind": "picture", "placeholder": null,
        "bounds": { "x": 0, "y": 0, "cx": 1, "cy": 1 }, "has_text_frame": false, "text": "",
    });
    let s: ShapeSummary = serde_json::from_value(old.clone()).unwrap();
    assert_eq!(s.line_color, None);
    assert_eq!(serde_json::to_value(&s).unwrap(), old);
    let styled = ShapeSummary {
        line_width_emu: Some(12700),
        bold: Some(false),
        ..s
    };
    let v = serde_json::to_value(&styled).unwrap();
    assert_eq!(v["line_width_emu"], 12700);
    assert_eq!(v["bold"], false);
    assert!(v.get("font_family").is_none());
}

#[test]
fn theme_fonts_and_theme_colors_read_as_unset() {
    // The body's runs: PowerPoint's "(Body)" font and a theme color; its
    // list style an RGB color and a named font, which must not show through.
    let list_style = r#"<a:lstStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill><a:latin typeface="Inter"/></a:defRPr></a:lvl1pPr></a:lstStyle>"#;
    let theme_run = r#"<a:rPr lang="en-US" sz="2400" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr>"#;
    let parts = edit(pptx_parts(), "ppt/slides/slide1.xml", |s| {
        s.replacen(
            r#"<a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>Point one"#,
            &format!(r#"{list_style}<a:p><a:pPr algn="l"/><a:r>{theme_run}<a:t>Point one"#),
            1,
        )
        .replacen(
            r#"<a:rPr lang="en-US" sz="2400" b="1"/><a:t>Point two"#,
            &format!("{theme_run}<a:t>Point two"),
            1,
        )
        // The title's run: a headings theme font, and no fill of its own
        // under a list style that names both.
        .replacen(
            r#"<a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>Welcome"#,
            &format!(r#"{list_style}<a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-US"><a:latin typeface="+mj-ea"/></a:rPr><a:t>Welcome"#),
            1,
        )
    });
    let d = deck(&zip_of(&parts));
    let body = by_id(&d, 0, 3);
    assert_eq!(body.font_family, None, "+mn-lt is the theme's body font");
    assert_eq!(
        body.font_color, None,
        "a theme color, not the list style's ABCDEF"
    );
    assert_eq!(body.font_size_pt, Some(24.0));
    let title = by_id(&d, 0, 2);
    assert_eq!(
        title.font_family, None,
        "+mj-ea is the theme's headings font"
    );
    // No fill of the run's own: the list style's color shows.
    assert_eq!(title.font_color.as_deref(), Some("ABCDEF"));

    // One run RGB, the other a theme color: mixed, so unset.
    let mixed = edit(pptx_parts(), "ppt/slides/slide1.xml", |s| {
        s.replacen(
            r#"<a:rPr lang="en-US" sz="2400" b="1"/><a:t>Point one"#,
            r#"<a:rPr lang="en-US" sz="2400" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:latin typeface="Georgia"/></a:rPr><a:t>Point one"#,
            1,
        )
        .replacen(
            r#"<a:rPr lang="en-US" sz="2400" b="1"/><a:t>Point two"#,
            r#"<a:rPr lang="en-US" sz="2400" b="1"><a:solidFill><a:prstClr val="black"/></a:solidFill><a:latin typeface="Georgia"/></a:rPr><a:t>Point two"#,
            1,
        )
    });
    let body = by_id(&deck(&zip_of(&mixed)), 0, 3);
    assert_eq!(body.font_color, None);
    assert_eq!(body.font_family.as_deref(), Some("Georgia"));
}
