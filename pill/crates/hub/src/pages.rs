//! The content of pages. The record keeps a page's versions and where each
//! one's content is (`blob`: `sha256:` and the content's hash); the hub
//! keeps the content here, one file per blob, and reads it back for the
//! clients and threads that read the page. A blob is named by its content,
//! so the same content is kept once and never changes.

use std::path::PathBuf;

use sha2::{Digest, Sha256};

/// The most one version of a page may hold.
pub const PAGE_MOST: usize = 2 * 1024 * 1024;

/// The most of a note's anchor a thread reads whole, in bytes.
pub const ANCHOR_READ_MOST: usize = 2048;
/// The most characters of an element's quote or HTML a thread reads in a
/// long anchor.
const ANCHOR_WORDS_MOST: usize = 300;

/// Text cut to at most `most` characters, on a character's edge.
fn cut(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

/// A note's anchor as a thread reads it when it is long (two hundred long
/// ones would fill its context): an element's place with its quote and HTML
/// cut short and no styles; a drawing's outline (its shape, how many points,
/// the box around them); anything else only how long it was. Each marked
/// `truncated`, with its length in `bytes`. None when it is short.
pub fn compact_anchor(anchor: &str) -> Option<String> {
    if anchor.len() <= ANCHOR_READ_MOST {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(anchor).unwrap_or(serde_json::Value::Null);
    let mut out = serde_json::Map::new();
    let keep = |out: &mut serde_json::Map<String, serde_json::Value>, keys: &[&str]| {
        for key in keys {
            if let Some(v) = value.get(*key).filter(|v| !v.is_null()) {
                out.insert((*key).into(), v.clone());
            }
        }
    };
    let on = value.get("on").and_then(|v| v.as_str());
    let shape = value.get("shape").filter(|s| s.is_object());
    if on == Some("element") {
        keep(&mut out, &["on", "name", "page", "version", "selector"]);
        for key in ["quote", "html"] {
            if let Some(text) = value.get(key).and_then(|v| v.as_str()) {
                out.insert(key.into(), cut(text, ANCHOR_WORDS_MOST).into());
            }
        }
        let done = |out: &mut serde_json::Map<String, serde_json::Value>| {
            out.insert("bytes".into(), anchor.len().into());
            out.insert("truncated".into(), true.into());
        };
        done(&mut out);
        // Still long (a selector or a name past reason): its HTML goes, then
        // its selector is cut, then only where it is.
        if serde_json::Value::Object(out.clone()).to_string().len() > ANCHOR_READ_MOST {
            out.remove("html");
            if let Some(selector) = out.get("selector").and_then(|v| v.as_str()).map(|s| cut(s, ANCHOR_WORDS_MOST)) {
                out.insert("selector".into(), selector.into());
            }
        }
        if serde_json::Value::Object(out.clone()).to_string().len() > ANCHOR_READ_MOST {
            out.clear();
            keep(&mut out, &["on", "page", "version"]);
            done(&mut out);
        }
    } else if let Some(shape) = shape {
        keep(&mut out, &["on", "name", "page", "at_ms"]);
        if let Some(name) = out.get("name").and_then(|v| v.as_str()).map(|n| cut(n, ANCHOR_WORDS_MOST)) {
            out.insert("name".into(), name.into());
        }
        if let Some(kind) = shape.get("shape").and_then(|v| v.as_str()) {
            out.insert("shape".into(), kind.into());
        }
        let round = |v: f64| (v * 1000.0).round() / 1000.0;
        let points: Vec<(f64, f64)> = shape
            .get("points")
            .and_then(|v| v.as_array())
            .map(|list| list.iter().filter_map(|p| Some((p.get(0)?.as_f64()?, p.get(1)?.as_f64()?))).collect())
            .unwrap_or_default();
        if !points.is_empty() {
            let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
            for (x, y) in &points {
                x0 = x0.min(*x);
                y0 = y0.min(*y);
                x1 = x1.max(*x);
                y1 = y1.max(*y);
            }
            out.insert("points".into(), points.len().into());
            out.insert("bbox".into(), serde_json::json!({ "x": round(x0), "y": round(y0), "w": round(x1 - x0), "h": round(y1 - y0) }));
        }
        out.insert("bytes".into(), anchor.len().into());
        out.insert("truncated".into(), true.into());
    } else {
        out.insert("bytes".into(), anchor.len().into());
        out.insert("truncated".into(), true.into());
    }
    // Whatever an anchor was written with (a name, a page or a shape's own
    // name past reason), what a thread reads is never longer than this.
    let short = serde_json::Value::Object(out).to_string();
    if short.len() > ANCHOR_READ_MOST {
        return Some(serde_json::json!({ "bytes": anchor.len(), "truncated": true }).to_string());
    }
    Some(short)
}

/// How long a page's content no page names is kept before
/// [`Pages::collect`] takes it: one kept for a `page.create` or
/// `page.add_version` the record has not taken yet is never taken.
pub const COLLECT_GRACE: std::time::Duration = std::time::Duration::from_secs(60 * 60);

#[derive(Clone, Debug)]
pub struct Pages {
    dir: PathBuf,
    /// Held by a keep (or a touch) and by [`Pages::collect`] over each
    /// content it takes: a content kept again (made new) is never taken
    /// from under its keep.
    gc: std::sync::Arc<std::sync::Mutex<()>>,
}

impl Pages {
    /// Pages kept under `dir`, made when the first one is kept.
    pub fn new(dir: PathBuf) -> Pages {
        Pages { dir, gc: std::sync::Arc::default() }
    }

    fn gc_lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.gc.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Takes every content kept here that no page names (`keep`, as the
    /// record says) and that was not kept, or made new, within `grace`: a
    /// purge's content the hub was stopped before letting go of, one a
    /// version written as a purge ran left behind, one a refused write
    /// kept. A half-written one (`.….partial`) left as long goes too. How
    /// many went.
    pub fn collect(&self, keep: &std::collections::HashSet<String>, grace: std::time::Duration) -> usize {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return 0 };
        let mut gone = 0;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let partial = name.starts_with('.') && name.ends_with(".partial");
            let blob = format!("sha256:{name}");
            if !partial && (self.path(&blob).is_none() || keep.contains(&blob)) {
                continue;
            }
            // Its age read and the file taken under the lock a keep holds:
            // one made new by a keep just now is never taken.
            let _held = self.gc_lock();
            let old = entry.metadata().and_then(|m| m.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age >= grace);
            if old && std::fs::remove_file(entry.path()).is_ok() {
                gone += 1;
            }
        }
        gone
    }

    /// The name a content is kept under.
    pub fn blob_of(content: &str) -> String {
        let digest = Sha256::digest(content.as_bytes());
        let mut hex = String::with_capacity(64);
        for byte in digest {
            hex.push_str(&format!("{byte:02x}"));
        }
        format!("sha256:{hex}")
    }

    fn path(&self, blob: &str) -> Option<PathBuf> {
        let hex = blob.strip_prefix("sha256:")?;
        (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())).then(|| self.dir.join(hex))
    }

    /// Keeps a content and says where it is.
    pub fn put(&self, content: &str) -> Result<String, String> {
        if content.len() > PAGE_MOST {
            return Err(format!("a page holds at most {} MiB", PAGE_MOST / (1024 * 1024)));
        }
        let blob = Pages::blob_of(content);
        let path = self.path(&blob).expect("a blob of our own is well formed");
        let _held = self.gc_lock();
        // Kept already: made new again, so a sweep for what nothing names
        // (its grace counted from a blob's time) leaves it that long again.
        if path.exists() && Pages::touch_path(&path) {
            return Ok(blob);
        }
        std::fs::create_dir_all(&self.dir).map_err(|err| format!("{}: {err}", self.dir.display()))?;
        // Written whole and then put in place, so a reader never sees half.
        let partial = self.dir.join(format!(".{}.partial", &blob[7..]));
        std::fs::write(&partial, content.as_bytes()).map_err(|err| format!("the page could not be kept: {err}"))?;
        std::fs::rename(&partial, &path).map_err(|err| format!("the page could not be kept: {err}"))?;
        Ok(blob)
    }

    /// Makes a kept blob new again ([`Pages::put`]): whether it is kept.
    pub fn touch(&self, blob: &str) -> bool {
        let _held = self.gc_lock();
        self.path(blob).is_some_and(|path| Pages::touch_path(&path))
    }

    fn touch_path(path: &std::path::Path) -> bool {
        std::fs::File::options().append(true).open(path).and_then(|file| file.set_modified(std::time::SystemTime::now())).is_ok()
    }

    /// Deletes a kept content (a retention purge's, once no page names
    /// it). One this hub never kept is no error.
    pub fn remove(&self, blob: &str) -> Result<(), String> {
        let Some(path) = self.path(blob) else { return Err(format!("{blob} is not where a page's content is kept")) };
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(format!("{}: {err}", path.display())),
        }
    }

    /// A kept content, or none when this hub has no such blob.
    pub fn get(&self, blob: &str) -> Option<String> {
        let bytes = std::fs::read(self.path(blob)?).ok()?;
        String::from_utf8(bytes).ok()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_long_anchor_is_read_by_a_thread_short() {
        let points: Vec<[f64; 2]> = (0..500).map(|i| [0.1 + f64::from(i) / 1000.0, 0.25 + f64::from(i % 10) / 100.0]).collect();
        let long = serde_json::json!({ "on": "image", "name": "Plan", "shape": { "shape": "path", "points": points } }).to_string();
        assert!(long.len() > super::ANCHOR_READ_MOST);
        let short = super::compact_anchor(&long).unwrap();
        let v: serde_json::Value = serde_json::from_str(&short).unwrap();
        assert_eq!(v["on"], "image");
        assert_eq!(v["shape"], "path");
        assert_eq!(v["points"], 500);
        assert_eq!(v["bbox"], serde_json::json!({ "x": 0.1, "y": 0.25, "w": 0.499, "h": 0.09 }));
        assert_eq!(v["truncated"], true);
        assert!(short.len() < 200, "{short}");
        // Short: as it is.
        let pin = r#"{"on":"image","name":"Plan","shape":{"shape":"pin","x":0.5,"y":0.5}}"#;
        assert_eq!(super::compact_anchor(pin), None);
        // An element: its place, its quote and HTML cut on a character's edge, no styles.
        let styles: serde_json::Map<String, serde_json::Value> = (0..60).map(|i| (format!("prop-{i}"), serde_json::Value::from("x".repeat(30)))).collect();
        let element = serde_json::json!({ "on": "element", "name": "Plan", "version": 2, "selector": "div > p:nth-of-type(2)", "html": format!("<p>{}</p>", "é".repeat(2000)), "styles": styles, "quote": "ü".repeat(400) }).to_string();
        let v: serde_json::Value = serde_json::from_str(&super::compact_anchor(&element).unwrap()).unwrap();
        assert_eq!((v["on"].as_str(), v["selector"].as_str(), v["version"].as_u64()), (Some("element"), Some("div > p:nth-of-type(2)"), Some(2)));
        assert!(v.get("styles").is_none());
        assert_eq!(v["quote"].as_str().unwrap().chars().count(), 301, "300 characters and an ellipsis");
        assert_eq!(v["html"].as_str().unwrap().chars().count(), 301);
        assert_eq!(v["truncated"], true);
        assert_eq!(v["bytes"], element.len());
        // A selector past reason: no HTML, the selector cut.
        let deep = serde_json::json!({ "on": "element", "name": "Plan", "selector": "div > ".repeat(1000), "html": "<p>x</p>" }).to_string();
        let short = super::compact_anchor(&deep).unwrap();
        assert!(short.len() <= super::ANCHOR_READ_MOST, "{}", short.len());
        assert!(serde_json::from_str::<serde_json::Value>(&short).unwrap().get("html").is_none());
        // Not JSON at all, or JSON of no known shape: only how long it was.
        let v: serde_json::Value = serde_json::from_str(&super::compact_anchor(&"x".repeat(3000)).unwrap()).unwrap();
        assert_eq!(v, serde_json::json!({ "bytes": 3000, "truncated": true }));
        // Fields past reason anywhere: still within the most, as only its length.
        for giant in [
            serde_json::json!({ "on": "image", "name": "Plan", "page": "p".repeat(3000), "shape": { "shape": "s".repeat(3000), "points": [[0.1, 0.1], [0.2, 0.2]] } }),
            serde_json::json!({ "on": "o".repeat(3000), "page": "p".repeat(3000), "version": "v".repeat(3000), "selector": "p", "html": "<p>x</p>" }),
            serde_json::json!({ "on": "media", "at_ms": "9".repeat(3000), "shape": { "shape": "pin", "x": 0.5, "y": 0.5 } }),
        ] {
            let long = giant.to_string();
            let short = super::compact_anchor(&long).unwrap();
            assert!(short.len() <= super::ANCHOR_READ_MOST, "{} bytes", short.len());
            let v: serde_json::Value = serde_json::from_str(&short).unwrap();
            assert_eq!((v["bytes"].as_u64(), v["truncated"].as_bool()), (Some(long.len() as u64), Some(true)));
        }
        let other = serde_json::json!({ "strokes": "y".repeat(3000) }).to_string();
        let v: serde_json::Value = serde_json::from_str(&super::compact_anchor(&other).unwrap()).unwrap();
        assert_eq!(v, serde_json::json!({ "bytes": other.len(), "truncated": true }));
    }

    use super::*;

    #[test]
    fn a_content_is_kept_once_under_its_hash_and_read_back() {
        let dir = std::env::temp_dir().join(format!("pill-pages-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let pages = Pages::new(dir.clone());
        let blob = pages.put("# The capacity report\n\n11 runs.").unwrap();
        assert!(blob.starts_with("sha256:") && blob.len() == 7 + 64, "{blob}");
        assert_eq!(pages.put("# The capacity report\n\n11 runs.").unwrap(), blob);
        assert_eq!(pages.get(&blob).as_deref(), Some("# The capacity report\n\n11 runs."));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "kept once, nothing partial left");
        // Nothing outside the folder is read, whatever the name.
        assert_eq!(pages.get("sha256:../../etc/passwd"), None);
        assert_eq!(pages.get(&Pages::blob_of("never kept")), None);
        assert!(pages.put(&"x".repeat(PAGE_MOST + 1)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The sweep takes a content no page names once it is older than its
    /// grace, and a half-written one left as long; never one a page names,
    /// one kept (or kept again, or touched) within its grace, nor a file
    /// that is no content's.
    #[test]
    fn a_sweep_takes_what_no_page_names_past_its_grace() {
        let dir = std::env::temp_dir().join(format!("pill-pages-collect-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let pages = Pages::new(dir.clone());
        let (named, loose, again) = (pages.put("named").unwrap(), pages.put("loose").unwrap(), pages.put("kept again").unwrap());
        let old = |blob: &str| {
            let file = std::fs::File::options().append(true).open(dir.join(&blob[7..])).unwrap();
            file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60)).unwrap();
        };
        for blob in [&named, &loose, &again] {
            old(blob);
        }
        let partial = dir.join(format!(".{}.partial", &Pages::blob_of("half")[7..]));
        std::fs::write(&partial, "half").unwrap();
        std::fs::File::options().append(true).open(&partial).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60)).unwrap();
        std::fs::write(dir.join("README"), "not a page's").unwrap();
        // Kept again (a page made of the same words) and touched: new again.
        assert_eq!(pages.put("kept again").unwrap(), again);
        let keep: std::collections::HashSet<String> = [named.clone()].into();
        assert_eq!(pages.collect(&keep, COLLECT_GRACE), 2, "the loose one and the half-written one");
        assert!(pages.get(&named).is_some() && pages.get(&again).is_some());
        assert!(pages.get(&loose).is_none() && !partial.exists());
        assert!(dir.join("README").exists(), "a file that is no content's stays");
        // A content within its grace stays; past it (none), it goes.
        assert_eq!(pages.collect(&keep, COLLECT_GRACE), 0);
        assert!(pages.touch(&again));
        assert_eq!(pages.collect(&keep, std::time::Duration::ZERO), 1);
        assert!(pages.get(&again).is_none() && pages.get(&named).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
