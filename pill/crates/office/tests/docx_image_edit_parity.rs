//! Docs pictures edited in place: `docx_update_image` (resize, alt text)
//! and `docx_delete_image`, with pictures counted as the editor counts
//! them (`docModel.ts` `parseDocxDrawings`).

mod common;

use std::io::{Cursor, Read};

use common::*;
use pill_office::{
    apply_patches, inspect_capabilities, inspect_docx, target_hash, OfficePatch, PatchError, Target,
};
use serde_json::{json, Value};

const WP: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WP_STRICT: &str = "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing";
const A_STRICT: &str = "http://purl.oclc.org/ooxml/drawingml/main";
const PIC_STRICT: &str = "http://purl.oclc.org/ooxml/drawingml/picture";
const R_STRICT: &str = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const MAX_COORD: i64 = 27_273_042_316_900;

fn ops(v: Value) -> Vec<OfficePatch> {
    serde_json::from_value(v).unwrap()
}

fn parts_of(bytes: &[u8]) -> Parts {
    let mut a = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..a.len())
        .map(|i| {
            let mut f = a.by_index(i).unwrap();
            let mut v = Vec::new();
            f.read_to_end(&mut v).unwrap();
            (f.name().unwrap().to_string(), v)
        })
        .collect()
}

fn refusal(err: PatchError) -> (&'static str, String) {
    match err {
        PatchError::Unsupported { reason, .. } => ("unsupported", reason),
        PatchError::PreconditionFailed { reason, .. } => ("precondition", reason),
        PatchError::InvalidPatch { reason, .. } => ("invalid", reason),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[derive(Clone, Copy)]
struct Ns {
    wp: &'static str,
    a: &'static str,
    pic: &'static str,
    r: &'static str,
}

const TRANSITIONAL: Ns = Ns {
    wp: WP,
    a: A,
    pic: PIC,
    r: R,
};

const STRICT: Ns = Ns {
    wp: WP_STRICT,
    a: A_STRICT,
    pic: PIC_STRICT,
    r: R_STRICT,
};

/// One picture's `w:drawing`, inline or anchored, with its own namespace
/// declarations.
struct Pic<'a> {
    rid: &'a str,
    cx: i64,
    cy: i64,
    id: u32,
    name: &'a str,
    descr: Option<&'a str>,
    anchor: bool,
    ns: Ns,
}

impl Default for Pic<'_> {
    fn default() -> Self {
        Pic {
            rid: "rId4",
            cx: 2_000_000,
            cy: 1_000_000,
            id: 1,
            name: "Picture 1",
            descr: None,
            anchor: false,
            ns: TRANSITIONAL,
        }
    }
}

fn drawing(p: &Pic) -> String {
    let Ns { wp, a, pic, r } = p.ns;
    let (cx, cy, id, name) = (p.cx, p.cy, p.id, p.name);
    let descr = p
        .descr
        .map(|d| format!(" descr=\"{d}\""))
        .unwrap_or_default();
    let graphic = format!(
        "<a:graphic><a:graphicData uri=\"{pic}\"><pic:pic><pic:nvPicPr><pic:cNvPr id=\"{}\" name=\"{name}\"{descr}/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"{}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>",
        id + 100,
        p.rid
    );
    let decl = format!("xmlns:wp=\"{wp}\" xmlns:a=\"{a}\" xmlns:pic=\"{pic}\" xmlns:r=\"{r}\"");
    let doc_pr = format!("<wp:docPr id=\"{id}\" name=\"{name}\"{descr}/>");
    if p.anchor {
        format!("<w:drawing><wp:anchor distT=\"0\" distB=\"0\" distL=\"114300\" distR=\"114300\" simplePos=\"0\" relativeHeight=\"251659264\" behindDoc=\"0\" locked=\"0\" layoutInCell=\"1\" allowOverlap=\"1\" {decl}><wp:simplePos x=\"0\" y=\"0\"/><wp:positionH relativeFrom=\"column\"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom=\"paragraph\"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:effectExtent l=\"0\" t=\"0\" r=\"0\" b=\"0\"/><wp:wrapSquare wrapText=\"bothSides\"/>{doc_pr}<wp:cNvGraphicFramePr/>{graphic}</wp:anchor></w:drawing>")
    } else {
        format!("<w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\" {decl}><wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:effectExtent l=\"0\" t=\"0\" r=\"0\" b=\"0\"/>{doc_pr}<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect=\"1\"/></wp:cNvGraphicFramePr>{graphic}</wp:inline></w:drawing>")
    }
}

fn pic_run(p: &Pic) -> String {
    format!("<w:r>{}</w:r>", drawing(p))
}

fn text_run(t: &str) -> String {
    format!("<w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r>")
}

fn para(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

/// The common document with its body (before `w:sectPr`) replaced by
/// `body`, a second internal image (`rId5`) and an external one (`rId9`).
fn doc_parts(body: &str) -> Parts {
    let parts = edit(docx_parts(false), "word/document.xml", |s| {
        let start = s.find("<w:body>").unwrap() + "<w:body>".len();
        let end = s.find("<w:sectPr>").unwrap();
        format!("{}{body}{}", &s[..start], &s[end..])
    });
    let mut parts = edit(parts, "word/_rels/document.xml.rels", |s| {
        s.replace(
            "</Relationships>",
            &format!("<Relationship Id=\"rId5\" Type=\"{R}/image\" Target=\"media/image2.png\"/><Relationship Id=\"rId9\" Type=\"{R}/image\" Target=\"https://example.com/x.png\" TargetMode=\"External\"/></Relationships>"),
        )
    });
    parts.push(("word/media/image2.png".to_string(), PNG.to_vec()));
    parts
}

fn doc_with(body: &str) -> Vec<u8> {
    zip_of(&doc_parts(body))
}

fn document(bytes: &[u8]) -> String {
    entry_text(bytes, "word/document.xml")
}

/// The start tags of elements named `tag` (`wp:extent`), in order.
fn tags(xml: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}");
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(k) = xml[at..].find(&open) {
        let s = at + k;
        let after = xml.as_bytes()[s + open.len()];
        if matches!(after, b' ' | b'/' | b'>') {
            let e = s + xml[s..].find('>').unwrap() + 1;
            out.push(xml[s..e].to_string());
        }
        at = s + open.len();
    }
    out
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let key = format!(" {name}=\"");
    let s = tag.find(&key)? + key.len();
    let e = s + tag[s..].find('"')?;
    Some(tag[s..e].to_string())
}

fn sizes(xml: &str, tag: &str) -> Vec<(i64, i64)> {
    tags(xml, tag)
        .iter()
        .map(|t| {
            (
                attr(t, "cx").unwrap().parse().unwrap(),
                attr(t, "cy").unwrap().parse().unwrap(),
            )
        })
        .collect()
}

fn update(extra: Value) -> Value {
    let mut o = json!({ "op": "docx_update_image", "block_index": 0 });
    for (k, v) in extra.as_object().unwrap() {
        o[k] = v.clone();
    }
    o
}

fn delete(extra: Value) -> Value {
    let mut o = json!({ "op": "docx_delete_image", "block_index": 0 });
    for (k, v) in extra.as_object().unwrap() {
        o[k] = v.clone();
    }
    o
}

fn apply(bytes: &[u8], v: Value) -> Result<Vec<u8>, PatchError> {
    apply_patches(bytes, &ops(json!([v]))).map(|r| r.bytes)
}

fn texts(bytes: &[u8]) -> Vec<String> {
    inspect_docx(bytes)
        .unwrap()
        .blocks
        .into_iter()
        .map(|b| b.text)
        .collect()
}

// -- capabilities ------------------------------------------------------------

#[test]
fn capabilities_list_both_ops() {
    let caps = inspect_capabilities(&docx(false)).unwrap();
    for op in ["docx_update_image", "docx_delete_image"] {
        assert!(caps.operations.iter().any(|o| o == op), "{op}");
    }
}

// -- resize ------------------------------------------------------------------

#[test]
fn resize_sets_both_extents_and_keeps_everything_else() {
    let before = doc_with(&para(&pic_run(&Pic::default())));
    let src = document(&before);
    let after = apply(
        &before,
        update(json!({ "width_emu": 3_000_000, "height_emu": 500_000 })),
    )
    .unwrap();
    let doc = document(&after);
    assert_eq!(sizes(&doc, "wp:extent"), vec![(3_000_000, 500_000)]);
    assert_eq!(sizes(&doc, "a:ext"), vec![(3_000_000, 500_000)]);
    // Only the two size tags changed.
    let back = doc
        .replace(
            r#"<wp:extent cx="3000000" cy="500000"/>"#,
            r#"<wp:extent cx="2000000" cy="1000000"/>"#,
        )
        .replace(
            r#"<a:ext cx="3000000" cy="500000"/>"#,
            r#"<a:ext cx="2000000" cy="1000000"/>"#,
        );
    assert_eq!(back, src);
}

#[test]
fn one_side_keeps_the_proportions() {
    let before = doc_with(&para(&pic_run(&Pic::default())));
    let doc = document(&apply(&before, update(json!({ "width_emu": 1_000_001 }))).unwrap());
    // 1_000_001 × 1_000_000 / 2_000_000, rounded.
    assert_eq!(sizes(&doc, "wp:extent"), vec![(1_000_001, 500_001)]);
    assert_eq!(sizes(&doc, "a:ext"), vec![(1_000_001, 500_001)]);
    let doc = document(&apply(&before, update(json!({ "height_emu": 250_000 }))).unwrap());
    assert_eq!(sizes(&doc, "wp:extent"), vec![(500_000, 250_000)]);
    assert_eq!(sizes(&doc, "a:ext"), vec![(500_000, 250_000)]);
    // The scaled side is held to 1..=MAX_COORD.
    let doc = document(&apply(&before, update(json!({ "width_emu": 1 }))).unwrap());
    assert_eq!(sizes(&doc, "wp:extent"), vec![(1, 1)]);
    let tall = doc_with(&para(&pic_run(&Pic {
        cx: 1,
        cy: 1_000,
        ..Pic::default()
    })));
    let doc = document(&apply(&tall, update(json!({ "width_emu": MAX_COORD }))).unwrap());
    assert_eq!(sizes(&doc, "wp:extent"), vec![(MAX_COORD, MAX_COORD)]);
}

#[test]
fn sizes_out_of_range_and_empty_updates_are_refused() {
    let before = doc_with(&para(&pic_run(&Pic::default())));
    for bad in [
        json!({ "width_emu": 0 }),
        json!({ "height_emu": -1 }),
        json!({ "width_emu": MAX_COORD + 1 }),
        json!({ "width_emu": 10, "height_emu": 0 }),
        json!({}),
    ] {
        let (kind, why) = refusal(apply(&before, update(bad.clone())).unwrap_err());
        assert_eq!(kind, "invalid", "{bad}: {why}");
    }
    let (_, why) = refusal(apply(&before, update(json!({}))).unwrap_err());
    assert!(why.contains("width_emu, height_emu or alt_text"), "{why}");
}

#[test]
fn anchored_and_strict_pictures_resize() {
    let before = doc_with(&para(&pic_run(&Pic {
        anchor: true,
        ..Pic::default()
    })));
    let doc = document(&apply(&before, update(json!({ "width_emu": 4_000_000 }))).unwrap());
    assert_eq!(sizes(&doc, "wp:extent"), vec![(4_000_000, 2_000_000)]);
    assert_eq!(sizes(&doc, "a:ext"), vec![(4_000_000, 2_000_000)]);
    assert!(doc.contains(r#"<wp:wrapSquare wrapText="bothSides"/>"#));
    assert!(doc.contains(r#"relativeHeight="251659264""#));

    let parts = edit(
        doc_parts(&para(&pic_run(&Pic {
            ns: STRICT,
            ..Pic::default()
        }))),
        "word/document.xml",
        |s| s.replace(W, "http://purl.oclc.org/ooxml/wordprocessingml/main"),
    );
    let before = zip_of(&parts);
    let doc = document(
        &apply(
            &before,
            update(json!({ "height_emu": 2_000_000, "alt_text": "Strict" })),
        )
        .unwrap(),
    );
    assert_eq!(sizes(&doc, "wp:extent"), vec![(4_000_000, 2_000_000)]);
    assert_eq!(sizes(&doc, "a:ext"), vec![(4_000_000, 2_000_000)]);
    assert_eq!(
        attr(&tags(&doc, "wp:docPr")[0], "descr").as_deref(),
        Some("Strict")
    );
    assert!(doc.contains(WP_STRICT));
}

// -- alt text ----------------------------------------------------------------

#[test]
fn alt_text_is_set_updated_and_cleared_on_both_properties() {
    let before = doc_with(&para(&pic_run(&Pic {
        name: "Chart &amp; logo",
        ..Pic::default()
    })));
    let set = apply(&before, update(json!({ "alt_text": "A bar chart" }))).unwrap();
    let doc = document(&set);
    for tag in ["wp:docPr", "pic:cNvPr"] {
        let t = &tags(&doc, tag)[0];
        assert_eq!(attr(t, "descr").as_deref(), Some("A bar chart"), "{t}");
        assert_eq!(attr(t, "name").as_deref(), Some("Chart &amp; logo"), "{t}");
    }
    assert_eq!(attr(&tags(&doc, "wp:docPr")[0], "id").as_deref(), Some("1"));
    assert_eq!(
        attr(&tags(&doc, "pic:cNvPr")[0], "id").as_deref(),
        Some("101")
    );
    // The size is untouched by an alt-text-only update.
    assert_eq!(sizes(&doc, "wp:extent"), vec![(2_000_000, 1_000_000)]);

    let upd = apply(&set, update(json!({ "alt_text": "Sales by quarter" }))).unwrap();
    let doc = document(&upd);
    for tag in ["wp:docPr", "pic:cNvPr"] {
        let t = &tags(&doc, tag)[0];
        assert_eq!(attr(t, "descr").as_deref(), Some("Sales by quarter"), "{t}");
        assert_eq!(t.matches("descr=").count(), 1, "{t}");
    }

    let cleared = apply(&upd, update(json!({ "alt_text": "" }))).unwrap();
    let doc = document(&cleared);
    for tag in ["wp:docPr", "pic:cNvPr"] {
        let t = &tags(&doc, tag)[0];
        assert!(!t.contains("descr"), "{t}");
        assert_eq!(attr(t, "name").as_deref(), Some("Chart &amp; logo"), "{t}");
    }
    // Clearing what is not there changes nothing.
    assert_eq!(
        document(&apply(&before, update(json!({ "alt_text": "" }))).unwrap()),
        document(&before)
    );
}

#[test]
fn alt_text_is_escaped_and_checked() {
    let before = doc_with(&para(&pic_run(&Pic {
        descr: Some("old"),
        ..Pic::default()
    })));
    let doc = document(
        &apply(
            &before,
            update(json!({ "alt_text": "Tom & \"Jerry\" <3 'n'" })),
        )
        .unwrap(),
    );
    let t = &tags(&doc, "wp:docPr")[0];
    assert!(
        t.contains(r#"descr="Tom &amp; &quot;Jerry&quot; &lt;3 'n'""#)
            || t.contains(r#"descr="Tom &amp; &quot;Jerry&quot; &lt;3 &apos;n&apos;""#),
        "{t}"
    );
    // The result opens and reads.
    inspect_docx(&apply(&before, update(json!({ "alt_text": "a<b" }))).unwrap()).unwrap();
    let ok = "x".repeat(1024);
    apply(&before, update(json!({ "alt_text": ok }))).unwrap();
    for bad in ["x".repeat(1025), "bell\u{7}".to_string()] {
        let (kind, why) = refusal(apply(&before, update(json!({ "alt_text": bad }))).unwrap_err());
        assert_eq!(kind, "invalid", "{why}");
        assert!(why.contains("alt_text"), "{why}");
    }
}

// -- which picture -----------------------------------------------------------

#[test]
fn pictures_are_counted_as_the_editor_counts_them() {
    // An external picture, a fallback's copy and a zero-size drawing are
    // not counted; the second shown picture is index 1.
    let fallback = format!(
        "<w:r><mc:AlternateContent xmlns:mc=\"{MC}\"><mc:Choice Requires=\"wps\">{}</mc:Choice><mc:Fallback>{}</mc:Fallback></mc:AlternateContent></w:r>",
        drawing(&Pic {
            id: 3,
            rid: "rId5",
            cx: 600,
            cy: 300,
            ..Pic::default()
        }),
        drawing(&Pic {
            id: 4,
            rid: "rId5",
            cx: 9,
            cy: 9,
            ..Pic::default()
        }),
    );
    let body = para(
        &[
            pic_run(&Pic {
                id: 1,
                rid: "rId9",
                cx: 7,
                cy: 7,
                ..Pic::default()
            }),
            pic_run(&Pic {
                id: 2,
                cx: 0,
                cy: 0,
                ..Pic::default()
            }),
            pic_run(&Pic {
                id: 5,
                cx: 400,
                cy: 200,
                ..Pic::default()
            }),
            text_run("between"),
            fallback,
        ]
        .concat(),
    );
    let before = doc_with(&body);
    let doc = document(&apply(&before, update(json!({ "width_emu": 800 }))).unwrap());
    assert_eq!(
        sizes(&doc, "wp:extent"),
        vec![(7, 7), (0, 0), (800, 400), (600, 300), (9, 9)]
    );
    let doc = document(
        &apply(
            &before,
            update(json!({ "image_index": 1, "width_emu": 1200, "alt_text": "Second" })),
        )
        .unwrap(),
    );
    assert_eq!(
        sizes(&doc, "wp:extent"),
        vec![(7, 7), (0, 0), (400, 200), (1200, 600), (9, 9)]
    );
    let descr: Vec<Option<String>> = tags(&doc, "wp:docPr")
        .iter()
        .map(|t| attr(t, "descr"))
        .collect();
    assert_eq!(descr, vec![None, None, None, Some("Second".into()), None]);
    let (kind, why) = refusal(
        apply(
            &before,
            update(json!({ "image_index": 2, "alt_text": "x" })),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "precondition");
    assert!(why.contains("has 2 pictures"), "{why}");
    // A paragraph with no pictures, and a table block.
    let (kind, _) = refusal(apply(&docx(false), update(json!({ "alt_text": "x" }))).unwrap_err());
    assert_eq!(kind, "precondition");
    let (kind, why) = refusal(
        apply(
            &docx(false),
            update(json!({ "block_index": 4, "alt_text": "x" })),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "precondition");
    assert!(why.contains("table"), "{why}");
}

#[test]
fn guarded_pictures_are_refused() {
    let p = || pic_run(&Pic::default());
    let tracked = para(&format!(
        "<w:ins w:id=\"7\" w:author=\"Alex\">{}</w:ins>",
        p()
    ));
    let field = para(&format!(
        "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText>INCLUDEPICTURE x</w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>{}<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
        p()
    ));
    let simple = para(&format!("<w:fldSimple w:instr=\"X\">{}</w:fldSimple>", p()));
    let locked = para(&format!(
        "<w:sdt><w:sdtPr><w:lock w:val=\"contentLocked\"/></w:sdtPr><w:sdtContent>{}</w:sdtContent></w:sdt>",
        p()
    ));
    for (what, body) in [
        ("tracked", tracked),
        ("field", field),
        ("simple field", simple),
        ("locked", locked),
    ] {
        let before = doc_with(&body);
        for op in [update(json!({ "alt_text": "x" })), delete(json!({}))] {
            let (kind, why) = refusal(apply(&before, op).unwrap_err());
            assert_eq!(kind, "unsupported", "{what}: {why}");
        }
    }
    // A field spanning paragraphs.
    let before = doc_with(
        &[
            para("<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>"),
            para(&p()),
            para("<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>"),
        ]
        .concat(),
    );
    let (kind, _) = refusal(
        apply(
            &before,
            update(json!({ "block_index": 1, "alt_text": "x" })),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "unsupported");
}

#[test]
fn stale_hashes_and_paragraph_ids_are_refused() {
    let before = doc_with(&[para(&pic_run(&Pic::default())), para(&text_run("Next"))].concat());
    let hash = target_hash(&before, &Target::Block { block_index: 0 }).unwrap();
    let other = target_hash(&before, &Target::Block { block_index: 1 }).unwrap();
    apply(
        &before,
        update(json!({ "alt_text": "ok", "expected_hash": hash })),
    )
    .unwrap();
    apply(&before, delete(json!({ "expected_hash": hash }))).unwrap();
    for op in [
        update(json!({ "alt_text": "x", "expected_hash": other })),
        delete(json!({ "expected_hash": other })),
    ] {
        let (kind, why) = refusal(apply(&before, op).unwrap_err());
        assert_eq!(kind, "precondition");
        assert!(why.starts_with("stale target:"), "{why}");
    }
    let (kind, _) = refusal(
        apply(
            &before,
            update(json!({ "alt_text": "x", "para_id": "DEADBEEF" })),
        )
        .unwrap_err(),
    );
    assert_eq!(kind, "precondition");
}

// -- delete ------------------------------------------------------------------

#[test]
fn a_picture_alone_in_its_paragraph_takes_the_paragraph() {
    let before = doc_with(
        &[
            para(&text_run("First")),
            "<w:p><w:pPr><w:jc w:val=\"center\"/></w:pPr>".to_string()
                + &pic_run(&Pic::default())
                + "</w:p>",
            para(&text_run("Third")),
        ]
        .concat(),
    );
    assert_eq!(texts(&before), vec!["First", "", "Third"]);
    let out = apply_patches(
        &before,
        &ops(json!([
            delete(json!({ "block_index": 1 })),
            // Later ops in the batch see the shifted blocks.
            { "op": "docx_replace_paragraph_text", "block_index": 1, "expect_text": "Third", "new_text": "Now second" },
        ])),
    )
    .unwrap();
    assert_eq!(texts(&out.bytes), vec!["First", "Now second"]);
    let doc = document(&out.bytes);
    assert!(!doc.contains("w:drawing"), "{doc}");
    assert!(!doc.contains("<w:jc"), "{doc}");
}

#[test]
fn the_paragraph_stays_when_it_holds_more_or_may_not_go() {
    let pic = |id: u32| {
        pic_run(&Pic {
            id,
            ..Pic::default()
        })
    };
    // Text beside it: only its run goes.
    let before = doc_with(&para(
        &[text_run("Before "), pic(1), text_run("after")].concat(),
    ));
    let doc = document(&apply(&before, delete(json!({}))).unwrap());
    assert!(!doc.contains("w:drawing"));
    assert!(doc.contains("<w:body><w:p><w:r><w:t xml:space=\"preserve\">Before </w:t></w:r><w:r><w:t xml:space=\"preserve\">after</w:t></w:r></w:p>"), "{doc}");

    // A second picture: the other stays, by index.
    let before = doc_with(&[para(&[pic(1), pic(2)].concat()), para(&text_run("x"))].concat());
    let doc = document(&apply(&before, delete(json!({ "image_index": 1 }))).unwrap());
    let ids: Vec<_> = tags(&doc, "wp:docPr")
        .iter()
        .map(|t| attr(t, "id"))
        .collect();
    assert_eq!(ids, vec![Some("1".into())]);
    assert_eq!(
        texts(&apply(&before, delete(json!({}))).unwrap()),
        vec!["", "x"]
    );

    // A run holding the picture and text: only the drawing goes.
    let before = doc_with(&para(&format!(
        "<w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t>{}</w:r>",
        drawing(&Pic::default())
    )));
    let doc = document(&apply(&before, delete(json!({}))).unwrap());
    assert!(
        doc.contains("<w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r></w:p>"),
        "{doc}"
    );

    // The only block: the paragraph stays, empty.
    let parts = edit(doc_parts(""), "word/document.xml", |s| {
        s.replace("<w:body>", &format!("<w:body>{}", para(&pic(1))))
    });
    let only = zip_of(&parts);
    assert_eq!(texts(&only), vec![""]);
    let after = apply(&only, delete(json!({}))).unwrap();
    assert_eq!(texts(&after), vec![""]);
    assert!(document(&after).contains("<w:body><w:p></w:p><w:sectPr>"));

    // The paragraph that must follow the last table.
    let before = doc_with(
        &[
            para(&text_run("Intro")),
            "<w:tbl><w:tblPr/><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>".to_string(),
            para(&pic(1)),
        ]
        .concat(),
    );
    let after = apply(&before, delete(json!({ "block_index": 2 }))).unwrap();
    assert_eq!(texts(&after).len(), 3);
    assert!(!document(&after).contains("w:drawing"));

    // A paragraph ending a section.
    let before = doc_with(
        &[
            "<w:p><w:pPr><w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/></w:sectPr></w:pPr>"
                .to_string()
                + &pic(1)
                + "</w:p>",
            para(&text_run("Next section")),
        ]
        .concat(),
    );
    let after = apply(&before, delete(json!({}))).unwrap();
    assert_eq!(texts(&after).len(), 2);
    let doc = document(&after);
    assert!(doc.contains("<w:p><w:pPr><w:sectPr>"), "{doc}");
    assert!(!doc.contains("w:drawing"));

    // A bookmark beside it: the paragraph and its marker stay.
    let before = doc_with(
        &[
            para(&format!(
                "<w:bookmarkStart w:id=\"3\" w:name=\"fig\"/>{}<w:bookmarkEnd w:id=\"3\"/>",
                pic(1)
            )),
            para(&text_run("x")),
        ]
        .concat(),
    );
    let doc = document(&apply(&before, delete(json!({}))).unwrap());
    assert!(doc.contains("<w:body><w:p><w:bookmarkStart w:id=\"3\" w:name=\"fig\"/><w:bookmarkEnd w:id=\"3\"/></w:p>"), "{doc}");

    // A comment anchor in the picture's run: only the drawing goes.
    let before = doc_with(
        &[
            para(&format!(
                "<w:r><w:commentReference w:id=\"1\"/>{}</w:r>",
                drawing(&Pic::default())
            )),
            para(&text_run("x")),
        ]
        .concat(),
    );
    let doc = document(&apply(&before, delete(json!({}))).unwrap());
    assert!(
        doc.contains("<w:commentReference w:id=\"1\"/></w:r>"),
        "{doc}"
    );
}

#[test]
fn alternate_content_goes_with_its_choice() {
    let alt = format!(
        "<mc:AlternateContent xmlns:mc=\"{MC}\"><mc:Choice Requires=\"wps\">{}</mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent>",
        drawing(&Pic::default())
    );
    let before = doc_with(
        &[
            para(&format!("{}<w:r>{alt}</w:r>", text_run("Keep"))),
            para(&format!("<w:r>{alt}</w:r>")),
            para(&text_run("End")),
        ]
        .concat(),
    );
    let after = apply(&before, delete(json!({}))).unwrap();
    let doc = document(&after);
    assert!(
        doc.contains("<w:body><w:p><w:r><w:t xml:space=\"preserve\">Keep</w:t></w:r></w:p>"),
        "{doc}"
    );
    assert_eq!(doc.matches("AlternateContent").count(), 2, "{doc}");
    let after = apply(&before, delete(json!({ "block_index": 1 }))).unwrap();
    assert_eq!(texts(&after), vec!["Keep", "End"]);
    assert_eq!(document(&after).matches("<mc:AlternateContent").count(), 1);
}

#[test]
fn an_edited_document_reopens_in_the_engine() {
    let before = doc_with(&[para(&pic_run(&Pic::default())), para(&text_run("Tail"))].concat());
    let out = apply_patches(
        &before,
        &ops(json!([
            update(json!({ "width_emu": 1_000_000, "alt_text": "Logo" })),
            update(json!({ "alt_text": "Logo, revised" })),
        ])),
    )
    .unwrap();
    assert_eq!(out.modified_parts, vec!["word/document.xml"]);
    let doc = document(&out.bytes);
    assert_eq!(sizes(&doc, "wp:extent"), vec![(1_000_000, 500_000)]);
    assert_eq!(
        attr(&tags(&doc, "wp:docPr")[0], "descr").as_deref(),
        Some("Logo, revised")
    );
    let deleted = apply(&out.bytes, delete(json!({}))).unwrap();
    assert_eq!(texts(&deleted), vec!["Tail"]);
    // The media parts stay (as other ops keep what they orphan).
    assert!(parts_of(&deleted)
        .iter()
        .any(|(n, _)| n == "word/media/image1.png"));
}

// -- Step 4: expect_part, more refusals, strict delete -----------------------

/// The common document plus an EMF part (`rId6`), as a picture Word draws
/// and the editor does not.
fn doc_with_emf(body: &str) -> Vec<u8> {
    let parts = edit(doc_parts(body), "word/_rels/document.xml.rels", |s| {
        s.replace(
            "</Relationships>",
            &format!("<Relationship Id=\"rId6\" Type=\"{R}/image\" Target=\"media/image3.emf\"/></Relationships>"),
        )
    });
    let mut parts = edit(parts, "[Content_Types].xml", |s| {
        s.replace(
            "<Default Extension=\"xml\"",
            "<Default Extension=\"emf\" ContentType=\"image/x-emf\"/><Default Extension=\"xml\"",
        )
    });
    parts.push((
        "word/media/image3.emf".to_string(),
        b"\x01\x00\x00\x00fake-emf".to_vec(),
    ));
    zip_of(&parts)
}

#[test]
fn expect_part_names_the_picture_both_ops_edit() {
    let before = doc_with(&[para(&pic_run(&Pic::default())), para(&text_run("x"))].concat());
    for want in [
        "word/media/image1.png",
        "/word/media/image1.png",
        "/WORD/Media/Image1.PNG",
    ] {
        let doc = document(
            &apply(
                &before,
                update(json!({ "alt_text": "ok", "expect_part": want })),
            )
            .unwrap(),
        );
        assert_eq!(
            attr(&tags(&doc, "wp:docPr")[0], "descr").as_deref(),
            Some("ok"),
            "{want}"
        );
        let after = apply(&before, delete(json!({ "expect_part": want }))).unwrap();
        assert_eq!(texts(&after), vec!["x"], "{want}");
    }
    for op in [
        update(json!({ "alt_text": "x", "expect_part": "word/media/image2.png" })),
        delete(json!({ "expect_part": "word/media/image2.png" })),
        delete(json!({ "expect_part": "media/image1.png" })),
    ] {
        let (kind, why) = refusal(apply(&before, op).unwrap_err());
        assert_eq!(kind, "precondition", "{why}");
        assert!(why.contains("shows \"word/media/image1.png\""), "{why}");
    }
}

#[test]
fn expect_part_catches_an_index_that_counts_a_picture_the_editor_skips() {
    // An EMF picture counts (its format is not looked at), so the PNG is
    // picture 1; a caller that counted it as 0 is refused, not misdirected.
    let before = doc_with_emf(
        &[
            para(
                &[
                    pic_run(&Pic {
                        id: 1,
                        rid: "rId6",
                        ..Pic::default()
                    }),
                    pic_run(&Pic {
                        id: 2,
                        ..Pic::default()
                    }),
                ]
                .concat(),
            ),
            para(&text_run("x")),
        ]
        .concat(),
    );
    let png = "word/media/image1.png";
    for op in [
        update(json!({ "image_index": 0, "width_emu": 10, "expect_part": png })),
        delete(json!({ "image_index": 0, "expect_part": png })),
    ] {
        let (kind, why) = refusal(apply(&before, op).unwrap_err());
        assert_eq!(kind, "precondition", "{why}");
        assert!(why.contains("image3.emf"), "{why}");
    }
    let doc = document(
        &apply(
            &before,
            update(json!({ "image_index": 1, "width_emu": 10, "expect_part": png })),
        )
        .unwrap(),
    );
    assert_eq!(
        sizes(&doc, "wp:extent"),
        vec![(2_000_000, 1_000_000), (10, 5)]
    );
    let doc = document(
        &apply(
            &before,
            delete(json!({ "image_index": 1, "expect_part": png })),
        )
        .unwrap(),
    );
    let ids: Vec<_> = tags(&doc, "wp:docPr")
        .iter()
        .map(|t| attr(t, "id"))
        .collect();
    assert_eq!(ids, vec![Some("1".into())]);
    // Without expect_part, index 0 is the EMF picture.
    apply(
        &before,
        update(json!({ "image_index": 0, "alt_text": "EMF" })),
    )
    .unwrap();
}

#[test]
fn more_wrappers_and_non_pictures_are_refused() {
    let d = || drawing(&Pic::default());
    let wrapped = |w: &str| {
        para(&format!(
            "<w:{w} w:id=\"8\" w:author=\"Alex\"><w:r>{}</w:r></w:{w}>",
            d()
        ))
    };
    let bound = para(&format!(
        "<w:sdt><w:sdtPr><w:dataBinding w:xpath=\"/a\" w:storeItemID=\"{{00000000-0000-0000-0000-000000000000}}\"/></w:sdtPr><w:sdtContent><w:r>{}</w:r></w:sdtContent></w:sdt>",
        d()
    ));
    let outer = d();
    let at = outer.rfind("</a:graphicData>").unwrap();
    let nested = format!(
        "{}<w:txbxContent><w:p><w:r>{}</w:r></w:p></w:txbxContent>{}",
        &outer[..at],
        drawing(&Pic {
            id: 9,
            rid: "rId5",
            ..Pic::default()
        }),
        &outer[at..]
    );
    let plain = d();
    let (s, e) = (
        plain.find("<pic:pic>").unwrap(),
        plain.find("</pic:pic>").unwrap() + "</pic:pic>".len(),
    );
    let shape = format!(
        "{}<wps:wsp xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\"><wps:spPr><a:blipFill><a:blip r:embed=\"rId4\"/></a:blipFill></wps:spPr><wps:bodyPr/></wps:wsp>{}",
        &plain[..s],
        &plain[e..]
    );
    for (what, body, why) in [
        ("del", wrapped("del"), "tracked change"),
        ("moveFrom", wrapped("moveFrom"), "tracked change"),
        ("moveTo", wrapped("moveTo"), "tracked change"),
        ("data-bound", bound, "data-bound"),
        (
            "nested drawing",
            para(&format!("<w:r>{nested}</w:r>")),
            "another drawing",
        ),
        (
            "not pic:pic",
            para(&format!("<w:r>{shape}</w:r>")),
            "plain picture",
        ),
    ] {
        let before = doc_with(&[body, para(&text_run("x"))].concat());
        for op in [update(json!({ "alt_text": "x" })), delete(json!({}))] {
            let (kind, reason) = refusal(apply(&before, op).unwrap_err());
            assert_eq!(kind, "unsupported", "{what}: {reason}");
            assert!(reason.contains(why), "{what}: {reason}");
        }
    }
}

#[test]
fn strict_documents_delete_pictures() {
    let strict = |body: &str| {
        zip_of(&edit(doc_parts(body), "word/document.xml", |s| {
            s.replace(W, "http://purl.oclc.org/ooxml/wordprocessingml/main")
        }))
    };
    let pic = || {
        pic_run(&Pic {
            ns: STRICT,
            ..Pic::default()
        })
    };
    let before = strict(&[para(&pic()), para(&text_run("Tail"))].concat());
    let after = apply(
        &before,
        delete(json!({ "expect_part": "word/media/image1.png" })),
    )
    .unwrap();
    assert_eq!(texts(&after), vec!["Tail"]);
    assert!(!document(&after).contains("drawing"));
    let before = strict(&para(&[text_run("Keep "), pic()].concat()));
    let doc = document(&apply(&before, delete(json!({}))).unwrap());
    assert!(!doc.contains("drawing"), "{doc}");
    assert!(
        doc.contains("<w:body><w:p><w:r><w:t xml:space=\"preserve\">Keep </w:t></w:r></w:p>"),
        "{doc}"
    );
}
