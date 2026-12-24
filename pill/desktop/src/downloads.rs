//! Files the hub's page saves (`<a download>`).
//!
//! A window that names no download handler has wry's own, which saves whatever
//! any address answers with, under the name it gives. On macOS and Windows
//! every window on the hub's page (`main`, the pop-outs, the Menu Bar popover)
//! takes this one instead (`attach`), and the failure page saves nothing
//! (`refuse_all`). It saves two kinds of address and refuses every other:
//!
//! - the hub's own stream address (`files_native::is_hub_stream_url`);
//! - a `blob:` the hub's own page made (never `blob:null`, a sandboxed
//!   frame's, nor another origin's).
//!
//! A file goes into the person's Downloads folder under one safe name
//! (`files_native::sanitize_filename`), never over a file already there or one
//! still being saved (`report (1).html`), and is marked as one that came from
//! elsewhere once it is whole (macOS; WebView2 marks its own).
//!
//! Linux keeps wry's own. Its windows share one `WebKitWebContext`, where wry
//! connects each window's handler and never takes it off again, and the first
//! one connected answers for every window: that of a window since closed (which
//! Tauri answers with a refusal), or the failure page's, would refuse every
//! download until Pill is started again.
//!
//! Nothing here logs a path, an address or a name.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::webview::DownloadEvent;
use tauri::{Manager, Runtime, Url, WebviewWindowBuilder};

use crate::files_native::{is_hub_stream_url, quarantine, sanitize_filename};

/// The most names tried (`name (1)` … ) before a download is refused.
const MAX_TRIES: u32 = 10_000;

/// The downloads on their way, in any window: the address and where it goes.
/// A web view makes a file only a while after it is told where, and macOS says
/// no path when it is done.
static ACTIVE: Mutex<Vec<(String, PathBuf)>> = Mutex::new(Vec::new());

/// Holds what a window on the hub's page may save to this module's rules (not on Linux: the module's words).
pub fn attach<'a, R: Runtime, M: Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>, port: u16) -> WebviewWindowBuilder<'a, R, M> {
    if cfg!(target_os = "linux") {
        return builder;
    }
    builder.on_download(move |webview, event| match event {
        DownloadEvent::Requested { url, destination } => {
            match webview.path().download_dir().ok().and_then(|dir| begin(&ACTIVE, &url, port, &dir, destination)) {
                Some(path) => {
                    *destination = path;
                    true
                }
                None => {
                    eprintln!("pill-desktop: a download was refused");
                    false
                }
            }
        }
        DownloadEvent::Finished { url, path, success } => {
            let path = end(&ACTIVE, &url, path.as_deref());
            if !success {
                eprintln!("pill-desktop: a download did not finish");
            } else if let Some(path) = path {
                quarantine(&path);
            }
            true
        }
        _ => true,
    })
}

/// Lets a window that shows no page of the hub's save nothing (not on Linux: the module's words).
pub fn refuse_all<'a, R: Runtime, M: Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    if cfg!(target_os = "linux") {
        return builder;
    }
    builder.on_download(|_, _| false)
}

/// Whether the page may save what is at `url`: the hub's own stream, or a `blob:` its page made.
pub fn may_download(url: &Url, port: u16) -> bool {
    match url.scheme() {
        // `blob:<origin>/<uuid>`: the origin that made it is its path.
        "blob" => Url::parse(url.path()).is_ok_and(|inner| crate::is_hub_page(&inner, port)),
        _ => is_hub_stream_url(url.as_str(), port),
    }
}

/// Where a download goes, kept as on its way; None when it is refused. Of
/// `suggested` (the web view's own choice) only the file's name is taken. An
/// address already on its way is refused a second time: macOS tells the two
/// apart by nothing once one of them ends (`end`).
fn begin(active: &Mutex<Vec<(String, PathBuf)>>, url: &Url, port: u16, dir: &Path, suggested: &Path) -> Option<PathBuf> {
    if !dir.is_absolute() || !may_download(url, port) {
        return None;
    }
    let name = sanitize_filename(&suggested.file_name().unwrap_or_default().to_string_lossy());
    let mut active = active.lock().unwrap_or_else(|e| e.into_inner());
    if active.iter().any(|(from, _)| from == url.as_str()) {
        return None;
    }
    // `symlink_metadata`: a link to nothing is a name taken too.
    let path = free_path(dir, &name, |p| active.iter().any(|(_, to)| to == p) || std::fs::symlink_metadata(p).is_ok())?;
    active.push((url.to_string(), path.clone()));
    Some(path)
}

/// Where a download that ended went: the one at `path` when the web view says
/// it (never on macOS), else the one from `url`.
fn end(active: &Mutex<Vec<(String, PathBuf)>>, url: &Url, path: Option<&Path>) -> Option<PathBuf> {
    let mut active = active.lock().unwrap_or_else(|e| e.into_inner());
    let at = active.iter().position(|(_, to)| Some(to.as_path()) == path).or_else(|| active.iter().position(|(from, _)| from == url.as_str()))?;
    Some(active.remove(at).1)
}

/// `name` in `dir`, or the first of `name (1).ext`, `name (2).ext`… not taken.
fn free_path(dir: &Path, name: &str, taken: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    };
    std::iter::once(name.to_owned()).chain((1..MAX_TRIES).map(|n| format!("{stem} ({n}){ext}"))).map(|name| dir.join(name)).find(|path| !taken(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORT: u16 = 7420;

    fn url(text: &str) -> Url {
        Url::parse(text).expect(text)
    }

    fn stream() -> Url {
        url(&format!("http://127.0.0.1:{PORT}/files/stream/{}", "ab".repeat(32)))
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-downloads-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_the_hubs_stream_and_its_pages_own_blobs_are_saved() {
        assert!(may_download(&stream(), PORT));
        assert!(may_download(&url("blob:http://127.0.0.1:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc"), PORT));
        let ticket = "ab".repeat(32);
        for bad in [
            // Another page's blob, a sandboxed frame's, or one that only looks like the hub's.
            "blob:null/0f6a1c2e-1111-4a3b-9c2d-123456789abc".to_owned(),
            "blob:https://evil.example/0f6a1c2e-1111-4a3b-9c2d-123456789abc".to_owned(),
            "blob:http://127.0.0.1:7421/0f6a1c2e-1111-4a3b-9c2d-123456789abc".to_owned(),
            "blob:https://127.0.0.1:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc".to_owned(),
            "blob:http://localhost:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc".to_owned(),
            "blob:http://user@127.0.0.1:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc".to_owned(),
            "blob:http://127.0.0.1:7420.evil.example/x".to_owned(),
            "blob:file:///etc/passwd".to_owned(),
            // The hub, but not a file's stream; and streams that are not the hub's.
            "http://127.0.0.1:7420/".to_owned(),
            "http://127.0.0.1:7420/pill.json".to_owned(),
            format!("http://127.0.0.1:7420/files/stream/{ticket}?x=1"),
            format!("http://127.0.0.1:7421/files/stream/{ticket}"),
            format!("http://localhost:7420/files/stream/{ticket}"),
            format!("https://evil.example/files/stream/{ticket}"),
            "https://evil.example/setup.pkg".to_owned(),
            "data:text/html,<p>x</p>".to_owned(),
            "file:///etc/passwd".to_owned(),
            "about:blank".to_owned(),
        ] {
            assert!(!may_download(&url(&bad), PORT), "{bad}");
        }
    }

    #[test]
    fn a_download_stays_in_downloads_whatever_it_is_called() {
        let dir = scratch("names");
        for (suggested, want) in [
            ("/elsewhere/report.html", "report.html"),
            ("/elsewhere/my page é.html", "my page é.html"),
            ("../../../etc/passwd", "passwd"),
            ("..\\..\\boot.ini", "boot.ini"),
            ("/elsewhere/..", "file"),
            ("/elsewhere/.zshrc", "zshrc"),
            ("a\u{0}b\n.html", "ab.html"),
            ("evil\u{202e}lmth.command", "evillmth.command"),
            ("", "file"),
            ("/", "file"),
        ] {
            let active = Mutex::new(Vec::new());
            let to = begin(&active, &stream(), PORT, &dir, Path::new(suggested)).expect(suggested);
            assert_eq!(to, dir.join(want), "{suggested:?}");
            assert_eq!(to.parent(), Some(dir.as_path()), "{suggested:?}");
        }
        // Refused: another address, or no real folder to save into. Nothing is kept as on its way.
        let active = Mutex::new(Vec::new());
        assert_eq!(begin(&active, &url("https://evil.example/x.html"), PORT, &dir, Path::new("x.html")), None);
        assert_eq!(begin(&active, &stream(), PORT, Path::new(""), Path::new("x.html")), None);
        assert!(active.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_already_there_or_on_its_way_is_never_saved_over() {
        let dir = scratch("taken");
        let active = Mutex::new(Vec::new());
        let (one, two) = (stream(), url("blob:http://127.0.0.1:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc"));
        std::fs::write(dir.join("page.html"), b"mine").unwrap();
        assert_eq!(begin(&active, &one, PORT, &dir, Path::new("page.html")).unwrap(), dir.join("page (1).html"));
        // The first is not on disk yet: the second still goes beside it.
        assert_eq!(begin(&active, &two, PORT, &dir, Path::new("page.html")).unwrap(), dir.join("page (2).html"));
        assert_eq!(end(&active, &one, None), Some(dir.join("page (1).html")));
        assert_eq!(end(&active, &one, None), None, "ended once");
        assert_eq!(end(&active, &two, None), Some(dir.join("page (2).html")));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("nowhere"), dir.join("link.txt")).unwrap();
            assert_eq!(begin(&active, &one, PORT, &dir, Path::new("link.txt")).unwrap(), dir.join("link (1).txt"), "a link to nothing is taken");
        }
        // The number goes before the last ending; a name with none has it last.
        let first = |name: &str| free_path(Path::new("/d"), name, |p| p == Path::new("/d").join(name)).unwrap();
        assert_eq!(first("a.tar.gz"), Path::new("/d/a.tar (1).gz"));
        assert_eq!(first("README"), Path::new("/d/README (1)"));
        assert_eq!(free_path(Path::new("/d"), "x", |_| true), None, "an end to the tries");
        assert_eq!(std::fs::read(dir.join("page.html")).unwrap(), b"mine");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_address_on_its_way_is_not_saved_twice_at_once() {
        let dir = scratch("twice");
        let active = Mutex::new(Vec::new());
        let (one, two) = (stream(), url("blob:http://127.0.0.1:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc"));
        let first = begin(&active, &one, PORT, &dir, Path::new("page.html")).unwrap();
        assert_eq!(begin(&active, &one, PORT, &dir, Path::new("page.html")), None, "the second would be told apart by nothing on macOS");
        assert_eq!(active.lock().unwrap().len(), 1);
        // So the end of one always names the file that ended, with a path (Windows) or none (macOS).
        assert_eq!(end(&active, &one, None), Some(first.clone()));
        assert_eq!(begin(&active, &one, PORT, &dir, Path::new("page.html")), Some(first.clone()), "again once it has ended");
        let second = begin(&active, &two, PORT, &dir, Path::new("page.html")).unwrap();
        assert_eq!(end(&active, &one, Some(&second)), Some(second), "the path is believed over the address");
        assert_eq!(end(&active, &one, Some(Path::new("/written/another/way"))), Some(first), "a path not known: by its address");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn every_window_has_a_handler_and_linux_none() {
        let count = |src: &str, what: &str| src.matches(what).count();
        for (name, src, attached, refused) in [("main.rs", include_str!("main.rs"), 1, 1), ("windows.rs", include_str!("windows.rs"), 1, 0), ("tray.rs", include_str!("tray.rs"), 1, 0)] {
            assert_eq!(count(src, "downloads::attach("), attached, "{name}");
            assert_eq!(count(src, "downloads::refuse_all("), refused, "{name}");
            assert_eq!(count(src, "WebviewWindowBuilder::new("), attached + refused, "{name}: a window with no handler");
        }
        // The failure page is the one that saves nothing.
        assert!(include_str!("main.rs").contains("downloads::refuse_all(failure)"));
        let this = include_str!("downloads.rs");
        let code = &this[..this.find("#[cfg(test)]").unwrap()];
        // Every function that puts a handler on a window leaves Linux's as they are, first of all.
        assert_eq!(count(code, "builder.on_download("), 2);
        assert_eq!(count(code, "WebviewWindowBuilder<'a, R, M> {\n    if cfg!(target_os = \"linux\") {\n        return builder;\n    }\n"), 2);
        // What is said holds no address, path or name.
        assert!(code.matches("eprintln!(").count() == 2 && !code.contains("{url") && !code.contains("{path") && !code.contains("{name"));
    }
}
