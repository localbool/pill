//! Every text a document or deck shows, paragraph by paragraph, from every
//! text-bearing part of its package: what a find-and-replace run by another
//! application over the same document (Google Docs' or Slides'
//! `replaceAllText`) may match.
//!
//! - **docx:** the body (`word/document.xml`: tables, nested tables, text
//!   boxes), every header and footer, footnotes, endnotes and comments.
//! - **pptx:** every slide (shapes, groups, tables), every notes page,
//!   comments, and every slide layout and master.
//!
//! A paragraph's text is its runs' text joined (`w:t`, `a:t`), a tab as
//! `\t` and a line break as `\u{b}` (as Google says them). Deleted text of
//! a tracked change and field codes are not text a reader sees, and a
//! drawing's fallback copy (`mc:Fallback`, the same text box written twice)
//! is read once. A paragraph inside another's text box is a paragraph of
//! its own. Any other package (a workbook) has no corpus.

use crate::package::{OfficeKind, OfficePackage};
use crate::xml::Element;
use crate::OfficeError;

/// One paragraph of a text-bearing part.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CorpusParagraph {
    /// The part it is in, as stored (`word/header1.xml`).
    pub part: String,
    pub text: String,
}

/// Whether a part's name (lowercased) is one whose text a reader sees.
fn text_bearing(kind: OfficeKind, name: &str) -> bool {
    let xml = name.ends_with(".xml") && !name.contains("/_rels/");
    match kind {
        OfficeKind::Docx => {
            xml && (name == "word/document.xml"
                || name == "word/footnotes.xml"
                || name == "word/endnotes.xml"
                || name == "word/comments.xml"
                || (name.starts_with("word/header") && !name[5..].contains('/'))
                || (name.starts_with("word/footer") && !name[5..].contains('/')))
        }
        OfficeKind::Pptx => {
            xml && [
                "ppt/slides/",
                "ppt/notesslides/",
                "ppt/comments/",
                "ppt/slidelayouts/",
                "ppt/slidemasters/",
            ]
            .iter()
            .any(|dir| {
                name.strip_prefix(dir)
                    .is_some_and(|rest| !rest.is_empty() && !rest.contains('/'))
            })
        }
        _ => false,
    }
}

/// Every paragraph of every text-bearing part of a `.docx` or `.pptx`, in
/// archive order; empty for any other package.
pub fn text_corpus(bytes: &[u8]) -> Result<Vec<CorpusParagraph>, OfficeError> {
    let package = OfficePackage::from_bytes(bytes)?;
    let kind = package.audit.kind;
    let mut out = Vec::new();
    let names: Vec<String> = package
        .part_names()
        .filter(|name| text_bearing(kind, &name.to_ascii_lowercase()))
        .map(str::to_owned)
        .collect();
    for name in names {
        let doc = package.xml(&name)?;
        // A legacy deck's comments hold their words in `p:text`, outside
        // any paragraph: each is read as one.
        let mut paragraphs = Vec::new();
        walk(&doc.root, None, &mut paragraphs);
        out.extend(paragraphs.into_iter().map(|text| CorpusParagraph {
            part: name.clone(),
            text,
        }));
    }
    Ok(out)
}

/// `element`'s paragraphs, depth first: `open` is the paragraph being read,
/// if any. A paragraph's text is pushed once it closes, after any
/// paragraph nested in it.
fn walk(element: &Element, mut open: Option<&mut String>, out: &mut Vec<String>) {
    match element.local_name() {
        // Not text a reader sees: a tracked deletion, a field's code, a
        // drawing's second copy.
        "delText" | "instrText" | "delInstrText" | "Fallback" => {}
        "p" | "text" => {
            let mut text = String::new();
            for child in element.elements() {
                walk(child, Some(&mut text), out);
            }
            if element.local_name() == "text" && element.elements().next().is_none() {
                text = element.text();
            }
            out.push(text);
        }
        "t" => {
            if let Some(text) = open.as_deref_mut() {
                text.push_str(&element.text());
            }
        }
        "tab" => {
            // A run's tab (tab stops are under `pPr`, never walked).
            if let Some(text) = open.as_deref_mut() {
                text.push('\t');
            }
        }
        "br" | "cr" => {
            if let Some(text) = open.as_deref_mut() {
                text.push('\u{b}');
            }
        }
        // A paragraph's properties hold tab stops (`w:tabs/w:tab`) and no
        // text.
        "pPr" | "rPr" | "tabs" => {}
        _ => {
            for child in element.elements() {
                walk(child, open.as_deref_mut(), out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn zip_of(parts: &[(&str, &str)]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in parts {
            w.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            w.write_all(data.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    const TYPES_DOCX: &str = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
    const RELS_DOCX: &str = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006""#;

    #[test]
    fn every_text_bearing_part_of_a_document_is_read_paragraph_by_paragraph() {
        let body = format!(
            r#"<w:document {W}><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Draft</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> plan</w:t></w:r><w:r><w:delText>gone</w:delText></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><w:txbxContent><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>After</w:t><w:br/><w:t>line</w:t></w:r></w:p></w:body></w:document>"#
        );
        let header = format!(r#"<w:hdr {W}><w:p><w:r><w:t>Draft</w:t></w:r></w:p></w:hdr>"#);
        let notes = format!(
            r#"<w:footnotes {W}><w:footnote><w:p><w:r><w:t>Note</w:t></w:r></w:p></w:footnote></w:footnotes>"#
        );
        let bytes = zip_of(&[
            ("[Content_Types].xml", TYPES_DOCX),
            ("_rels/.rels", RELS_DOCX),
            ("word/document.xml", &body),
            ("word/header1.xml", &header),
            ("word/footnotes.xml", &notes),
            ("word/styles.xml", "<w:styles/>"),
        ]);
        let corpus = text_corpus(&bytes).unwrap();
        let texts: Vec<(&str, &str)> = corpus
            .iter()
            .map(|p| (p.part.as_str(), p.text.as_str()))
            .collect();
        assert_eq!(
            texts,
            vec![
                ("word/document.xml", "Draft\t plan"),
                ("word/document.xml", "Cell"),
                ("word/document.xml", "Boxed"),
                ("word/document.xml", "After\u{b}line"),
                ("word/header1.xml", "Draft"),
                ("word/footnotes.xml", "Note"),
            ]
        );
    }

    #[test]
    fn a_workbook_has_no_corpus_and_a_deck_reads_slides_notes_and_masters() {
        assert!(text_bearing(OfficeKind::Pptx, "ppt/slides/slide1.xml"));
        assert!(text_bearing(
            OfficeKind::Pptx,
            "ppt/notesslides/notesslide3.xml"
        ));
        assert!(text_bearing(
            OfficeKind::Pptx,
            "ppt/slidemasters/slidemaster1.xml"
        ));
        assert!(text_bearing(OfficeKind::Pptx, "ppt/comments/comment1.xml"));
        assert!(!text_bearing(
            OfficeKind::Pptx,
            "ppt/slides/_rels/slide1.xml.rels"
        ));
        assert!(!text_bearing(OfficeKind::Pptx, "ppt/theme/theme1.xml"));
        assert!(text_bearing(OfficeKind::Docx, "word/footer2.xml"));
        assert!(!text_bearing(OfficeKind::Docx, "word/styles.xml"));
        assert!(!text_bearing(OfficeKind::Xlsx, "xl/worksheets/sheet1.xml"));
    }
}
