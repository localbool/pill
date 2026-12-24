//! Link-only providers: Notion pages and Figma files. Each parses its own
//! links into a `DeliverableSource::Provider` and syncs nothing (every
//! sync says so, [`DeliverableProvider::no_sync`]), proving that a
//! provider plugs into [`super::ProviderRegistry`] with no schema or
//! reducer change. A person opens them at their provider.

use super::{host_of, path_segments, plain_id, DeliverableProvider, ParsedProviderDoc, ProviderDocKind};

pub const NOTION: &str = "notion";
pub const FIGMA: &str = "figma";

/// Notion pages: `https://www.notion.so/<workspace>/<Title>-<32 hex>`,
/// `https://notion.so/<32 hex>`, `https://<site>.notion.site/<slug>-<32 hex>`.
pub struct NotionProvider;

impl DeliverableProvider for NotionProvider {
    fn id(&self) -> &'static str {
        NOTION
    }

    fn display_name(&self) -> &'static str {
        "Notion"
    }

    fn parse_url(&self, url: &str) -> Option<ParsedProviderDoc> {
        let host = host_of(url)?;
        let site = host.strip_suffix(".notion.site").filter(|s| plain_id(s, 1, 63));
        if !(host == "www.notion.so" || host == "notion.so" || site.is_some()) {
            return None;
        }
        let last = *path_segments(url).last()?;
        let id = notion_id(last)?;
        let canonical = match site {
            Some(site) => format!("https://{site}.notion.site/{id}"),
            None => format!("https://www.notion.so/{id}"),
        };
        Some(ParsedProviderDoc {
            provider: NOTION,
            provider_name: "Notion",
            external_id: id,
            doc_kind: ProviderDocKind::Page,
            // Never framed: opened at its provider.
            embed_url: None,
            preview_url: None,
            canonical_url: canonical,
            media_type: "application/vnd.notion.page",
            extension: None,
            syncs: false,
        })
    }
}

/// A Notion page's id from the last segment of its link: its 32 hex digits
/// at the end (dashed as a UUID or not), lowercased.
fn notion_id(segment: &str) -> Option<String> {
    let hex: String = segment.chars().filter(|c| *c != '-').collect();
    let tail = hex.get(hex.len().checked_sub(32)?..)?;
    if !tail.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    // What comes before the id is the title, joined by a dash.
    let undashed_tail_start = segment.len() - segment.chars().rev().scan(0, |n, c| {
        if *n == 32 {
            return None;
        }
        if c != '-' {
            *n += 1;
        }
        Some(c.len_utf8())
    }).sum::<usize>();
    let before = &segment[..undashed_tail_start];
    if !(before.is_empty() || before.ends_with('-')) {
        return None;
    }
    Some(tail.to_ascii_lowercase())
}

/// Figma files: `https://www.figma.com/{file,design,board,slides,proto}/<key>/<name>`.
pub struct FigmaProvider;

impl DeliverableProvider for FigmaProvider {
    fn id(&self) -> &'static str {
        FIGMA
    }

    fn display_name(&self) -> &'static str {
        "Figma"
    }

    fn parse_url(&self, url: &str) -> Option<ParsedProviderDoc> {
        let host = host_of(url)?;
        if host != "www.figma.com" && host != "figma.com" {
            return None;
        }
        let segments = path_segments(url);
        let (kind, key) = (*segments.first()?, *segments.get(1)?);
        if !["file", "design", "board", "slides", "proto"].contains(&kind) || !plain_id(key, 10, 64) {
            return None;
        }
        let canonical = format!("https://www.figma.com/{kind}/{key}");
        Some(ParsedProviderDoc {
            provider: FIGMA,
            provider_name: "Figma",
            external_id: key.to_owned(),
            doc_kind: ProviderDocKind::Design,
            // Never framed: opened at its provider.
            embed_url: None,
            preview_url: None,
            canonical_url: canonical,
            media_type: "application/vnd.figma.design",
            extension: None,
            syncs: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notion_links_are_read_to_their_page_id() {
        let p = NotionProvider;
        let id = "0123456789abcdef0123456789abcdef";
        for url in [
            format!("https://www.notion.so/acme/Q4-plan-{id}"),
            format!("https://notion.so/{id}"),
            format!("https://www.notion.so/acme/Q4-plan-{id}?pvs=4#heading"),
            "https://www.notion.so/acme/Q4-plan-01234567-89ab-cdef-0123-456789abcdef".to_owned(),
        ] {
            let parsed = p.parse_url(&url).unwrap_or_else(|| panic!("{url}"));
            assert_eq!((parsed.external_id.as_str(), parsed.syncs), (id, false), "{url}");
            assert_eq!(parsed.canonical_url, format!("https://www.notion.so/{id}"));
        }
        assert_eq!(p.parse_url(&format!("https://acme.notion.site/Plan-{id}")).unwrap().canonical_url, format!("https://acme.notion.site/{id}"));
        for bad in [format!("https://notion.so.evil.example/{id}"), "https://www.notion.so/acme/Q4-plan".to_owned(), format!("https://www.notion.so/x{id}"), format!("https://www.notion.so:444/{id}")] {
            assert!(p.parse_url(&bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn figma_links_are_read_to_their_file_key() {
        let p = FigmaProvider;
        let parsed = p.parse_url("https://www.figma.com/design/AbCdEfGhIjKlMnOp/Landing?node-id=1-2").unwrap();
        assert_eq!((parsed.external_id.as_str(), parsed.canonical_url.as_str()), ("AbCdEfGhIjKlMnOp", "https://www.figma.com/design/AbCdEfGhIjKlMnOp"));
        for bad in ["https://www.figma.com/community/file/123", "https://figma.com.evil.example/design/AbCdEfGhIjKlMnOp", "https://www.figma.com/design/short"] {
            assert!(p.parse_url(bad).is_none(), "{bad}");
        }
    }
}
