//! Linux: what Pill's windows save and where a `blob:` goes, held on WebKitGTK itself.
//!
//! Every window shares one `WebKitWebContext`, and a download is heard there, not on a window: so the context is given
//! one handler, once, for its life, and each download is judged by the window it came from (`Page`). One from a window
//! never made known here (the page saying Pill could not start) or since closed is refused.
//!
//! WebKitGTK asks whether a page may navigate before an `<a download>` saves, and wry's handler can only say yes (and
//! a `blob:` page of the hub's origin is drawn in the window) or no (and the download is gone). A window's question is
//! taken over here, by the same rules (`crate::follow`), with the third answer WebKitGTK has: a `blob:` the hub's page
//! made becomes a download, under the name the link gave it, and is never a page.
//!
//! It asks the same of a frame inside the page, and says which it is only from 2.56 on. So what a frame may load
//! (`crate::loads_in_frame`) and no click asked for is let go on, and a load of the window's own is ended before
//! anything of it is shown: its answer is refused, which is told of as failed for the window alone, and it opens outside
//! then. A link clicked in a frame, which may as well be the window's, opens outside at once.

use std::cell::RefCell;
use std::path::PathBuf;

use gtk::glib;
use gtk::prelude::*;
use tauri::Url;
use webkit2gtk::{
    DownloadExt, NavigationPolicyDecision, NavigationPolicyDecisionExt, NavigationType, PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt, SettingsExt, URIRequestExt, WebContext,
    WebContextExt, WebView, WebViewExt,
};

use super::{begin, end, ACTIVE};
use crate::NavAction;

/// A window on the hub's page: its web view, its label, the hub's port and the person's Downloads folder.
struct Page {
    view: glib::WeakRef<WebView>,
    window: String,
    port: u16,
    dir: PathBuf,
}

thread_local! {
    /// The main thread's alone, as GTK is.
    static PAGES: RefCell<Vec<Page>> = const { RefCell::new(Vec::new()) };
    /// The contexts that have the handler.
    static HELD: RefCell<Vec<glib::WeakRef<WebContext>>> = const { RefCell::new(Vec::new()) };
}

/// Holds a new window to the rules: `page` is the hub's port and the Downloads folder of one on the hub's page, None of
/// one that saves nothing. On the main thread.
pub fn hold(view: &WebView, window: &str, page: Option<(u16, PathBuf)>) {
    hold_opening(view, window, page, crate::open_outside);
}

/// [`hold`], with what goes outside handed to `open`.
fn hold_opening(view: &WebView, window: &str, page: Option<(u16, PathBuf)>, open: impl Fn(&str) + Copy + 'static) {
    if let Some(context) = view.context() {
        hold_context(&context);
    }
    if let Some((port, dir)) = page {
        PAGES.with_borrow_mut(|pages| {
            pages.retain(|p| p.view.upgrade().is_some());
            pages.push(Page { view: view.downgrade(), window: window.to_owned(), port, dir });
        });
        take_navigation(view, port, open);
        // A sign-in's page is asked for once the hub has answered. WebKitGTK drops one asked for more than about a
        // second after the press, and says nothing; WKWebView and WebView2 (with wry's handler) hold none back. Each
        // still goes through `answer_new_window`, and `Opens` keeps them few.
        if let Some(settings) = WebViewExt::settings(view) {
            settings.set_javascript_can_open_windows_automatically(true);
        }
    }
}

/// The window a download came from, when it is one on the hub's page and still open.
fn page_of(download: &webkit2gtk::Download) -> Option<(String, u16, PathBuf)> {
    let from = download.web_view()?;
    PAGES.with_borrow(|pages| pages.iter().find(|p| p.view.upgrade().as_ref() == Some(&from)).map(|p| (p.window.clone(), p.port, p.dir.clone())))
}

fn hold_context(context: &WebContext) {
    let new = HELD.with_borrow_mut(|held| {
        held.retain(|c| c.upgrade().is_some());
        let new = !held.iter().any(|c| c.upgrade().as_ref() == Some(context));
        if new {
            held.push(context.downgrade());
        }
        new
    });
    if !new {
        return;
    }
    context.connect_download_started(|_, download| {
        // Asked once the answer's head is in, before a byte is on disk. `true`: decided here, whatever was decided.
        download.connect_decide_destination(|download, suggested| {
            let to = || {
                let url = Url::parse(&download.request()?.uri()?).ok()?;
                let (window, port, dir) = page_of(download)?;
                let to = begin(&ACTIVE, &window, &url, port, &dir, std::path::Path::new(suggested))?;
                Some((url, to))
            };
            let Some((url, to)) = to() else {
                eprintln!("pill-desktop: a download was refused");
                download.cancel();
                return true;
            };
            download.connect_failed(|_, _| eprintln!("pill-desktop: a download did not finish"));
            // Told of a failure too, after it.
            let whole = to.clone();
            download.connect_finished(move |_| {
                end(&ACTIVE, &url, Some(&whole));
            });
            // An address, percent-encoded, as this WebKitGTK API takes one: a `#` or `%` in a name stays in it.
            download.set_destination(&crate::files_native::file_uri(&to));
            true
        });
    });
}

/// Answers the window's navigations in place of wry's handler, which is there already and would answer first.
fn take_navigation(view: &WebView, port: u16, open: impl Fn(&str) + Copy + 'static) {
    // SAFETY: a signal's id read by its name on the web view's own class, and the handlers of that one signal on that
    // one live object blocked, on the main thread.
    unsafe {
        let signal = glib::gobject_ffi::g_signal_lookup(c"decide-policy".as_ptr(), glib::translate::IntoGlib::into_glib(view.type_()));
        glib::gobject_ffi::g_signal_handlers_block_matched(
            view.as_ptr().cast(),
            glib::gobject_ffi::G_SIGNAL_MATCH_ID,
            signal,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        );
    }
    view.connect_decide_policy(move |_, decision, kind| {
        if let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>() {
            let off = response.is_main_frame_main_resource() && !response.request().and_then(|request| request.uri()).is_some_and(|uri| on_hub(&uri, port));
            if off {
                decision.ignore();
            }
            return off;
        }
        if kind != PolicyDecisionType::NavigationAction {
            return false;
        }
        let Some(action) = decision.downcast_ref::<NavigationPolicyDecision>().and_then(|d| d.navigation_action()) else { return false };
        let Some(uri) = action.request().and_then(|request| request.uri()) else { return false };
        let url = Url::parse(&uri).ok();
        if action.navigation_type() != NavigationType::LinkClicked && url.as_ref().is_some_and(crate::loads_in_frame) {
            decision.use_();
            return true;
        }
        match url.map_or(NavAction::Block, |url| crate::follow(&url, port, open)) {
            NavAction::Allow => decision.use_(),
            NavAction::Download => decision.download(),
            NavAction::OpenOutside | NavAction::Block => decision.ignore(),
        }
        true
    });
    // The window's own loads alone: one off the hub, refused above or never answered. No error page is put in its place.
    view.connect_load_failed(move |_, _, uri, _| {
        let off = !on_hub(uri, port);
        if let (true, Ok(url)) = (off, Url::parse(uri)) {
            crate::follow(&url, port, open);
        }
        off
    });
}

fn on_hub(uri: &str, port: u16) -> bool {
    Url::parse(uri).is_ok_and(|url| crate::is_hub_page(&url, port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::io::{Read, Write};
    use std::rc::Rc;
    use std::time::{Duration, Instant};

    /// A stand-in hub: its page at `/`, a file's stream, and anything else as an attachment (which must not be saved).
    fn serve() -> u16 {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                std::thread::spawn(move || {
                    let mut stream = stream;
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).is_ok_and(|n| n == 1) {
                        head.push(byte[0]);
                    }
                    let head = String::from_utf8_lossy(&head).into_owned();
                    let path = head.split(' ').nth(1).unwrap_or("/").to_owned();
                    let (headers, body) = match path.as_str() {
                        "/" => ("Content-Type: text/html\r\n".to_owned(), "<!doctype html><title>app</title><body>app"),
                        p if p.starts_with("/files/stream/") => ("Content-Type: text/plain\r\nContent-Disposition: attachment; filename=\"from hub.txt\"\r\n".to_owned(), "streamed"),
                        _ => ("Content-Type: text/plain\r\nContent-Disposition: attachment; filename=\"secret.txt\"\r\n".to_owned(), "secret"),
                    };
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                });
            }
        });
        port
    }

    /// Runs GTK until `done`, ten seconds at most; whether it came.
    fn until(done: impl Fn() -> bool) -> bool {
        let start = Instant::now();
        while !done() {
            if start.elapsed() > Duration::from_secs(10) {
                return false;
            }
            while gtk::events_pending() {
                gtk::main_iteration_do(false);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        true
    }

    fn settle() {
        let start = Instant::now();
        until(|| start.elapsed() > Duration::from_millis(700));
    }

    fn run(view: &WebView, js: &str) {
        view.evaluate_javascript(js, None, None, None::<&gtk::gio::Cancellable>, |_| {});
    }

    fn files(dir: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    /// A window as wry leaves it: its own navigation handler first, which says no.
    fn window(context: &WebContext) -> (gtk::Window, WebView, Rc<Cell<u32>>) {
        let view = WebView::builder().web_context(context).build();
        let asked = Rc::new(Cell::new(0));
        let count = asked.clone();
        view.connect_decide_policy(move |_, decision, kind| {
            if kind != PolicyDecisionType::NavigationAction {
                return false;
            }
            count.set(count.get() + 1);
            decision.ignore();
            true
        });
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.add(&view);
        window.show_all();
        (window, view, asked)
    }

    fn load(view: &WebView, port: u16) {
        view.load_uri(&format!("http://127.0.0.1:{port}/"));
        assert!(until(|| view.title().is_some_and(|t| t == "app") && !view.is_loading()), "the page loads");
    }

    const CLICK: &str = "var click = (href, name) => { const a = document.createElement('a'); a.href = href; if (name !== null) a.download = name; document.body.append(a); a.click(); a.remove(); };";

    /// The real WebKitGTK. Needs a display (`xvfb-run`): with none there is nothing to test and it says so. One test:
    /// GTK is one thread's alone.
    #[test]
    fn the_real_web_view_is_held() {
        if gtk::init().is_err() {
            eprintln!("skipped: no display");
            return;
        }
        a_blob_is_saved_and_never_a_page_and_nothing_else_is_saved();
        a_frame_loads_in_place_and_a_link_opens_outside_once();
    }

    thread_local! {
        /// What went outside.
        static OPENED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    /// A site answering every address with `body`, and the addresses it was asked for.
    fn site(headers: String, body: String) -> (u16, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked = std::sync::Arc::<std::sync::Mutex<Vec<String>>>::default();
        let hits = asked.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let (headers, body, hits) = (headers.clone(), body.clone(), hits.clone());
                std::thread::spawn(move || {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).is_ok_and(|n| n == 1) {
                        head.push(byte[0]);
                    }
                    hits.lock().unwrap().push(String::from_utf8_lossy(&head).split(' ').nth(1).unwrap_or("").to_owned());
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                });
            }
        });
        (port, asked)
    }

    fn a_frame_loads_in_place_and_a_link_opens_outside_once() {
        let framed = "<iframe id=a src='about:blank'></iframe><iframe id=b srcdoc='<p>made</p>'></iframe><script>onload = () => parent.postMessage(location.pathname + ' ' + b.contentDocument.body.textContent, '*'); onmessage = () => { location.href = '/next'; };</script>";
        let (other, other_asked) = site(String::new(), framed.to_owned());
        let (kept_out, kept_out_asked) = site(String::new(), String::new());
        let policy = format!("Content-Security-Policy: frame-src http://127.0.0.1:{other}\r\n");
        let (port, _) = site(policy, "<!doctype html><title>app</title><body><script>onmessage = (e) => { document.title = e.data; };</script>".to_owned());

        let context = WebContext::new_ephemeral();
        let (shown, view, asked) = window(&context);
        // wry's answer to an ask for a window.
        let record = |url: &str| OPENED.with_borrow_mut(|opened| opened.push(url.to_owned()));
        view.connect_create(move |_, action| {
            let url = Url::parse(&action.request()?.uri()?).ok()?;
            let _: tauri::webview::NewWindowResponse<tauri::Wry> = crate::answer_new_window(&url, port, record);
            None
        });
        hold_opening(&view, "webkit-frames", Some((port, std::env::temp_dir())), record);
        load(&view, port);
        let page = view.uri();
        let title = |want: &str| until(|| view.title().is_some_and(|t| t == want));
        let opened = || OPENED.with_borrow_mut(std::mem::take);

        // A frame, the ones in it, and where it goes next: all in place.
        run(&view, &format!("var f = document.createElement('iframe'); f.src = 'http://127.0.0.1:{other}/live'; document.body.append(f)"));
        assert!(title("/live made"), "{:?}", view.title());
        run(&view, "f.contentWindow.postMessage('', '*')");
        assert!(title("/next made"), "{:?}", view.title());
        // A site the page's policy does not name is never asked for.
        run(&view, &format!("var g = document.createElement('iframe'); g.src = 'http://127.0.0.1:{kept_out}/'; document.body.append(g)"));
        settle();
        assert!(kept_out_asked.lock().unwrap().is_empty());
        assert_eq!((opened(), view.uri()), (vec![], page.clone()));

        // The window itself goes nowhere: what a script sends it to, or a click, opens outside, once.
        run(&view, "document.title = 'app'");
        assert!(title("app"));
        for (js, to) in [
            (format!("location.href = 'http://127.0.0.1:{other}/scripted'"), format!("http://127.0.0.1:{other}/scripted")),
            ("location.href = 'http://unreachable.invalid/'".to_owned(), "http://unreachable.invalid/".to_owned()),
            (format!("{CLICK} click('http://127.0.0.1:{other}/clicked', null)"), format!("http://127.0.0.1:{other}/clicked")),
            (format!("var a = document.createElement('a'); a.href = 'http://127.0.0.1:{other}/blank'; a.target = '_blank'; a.rel = 'noopener noreferrer'; document.body.append(a); a.click()"), format!("http://127.0.0.1:{other}/blank")),
            (format!("window.open('http://127.0.0.1:{other}/opened', '_blank', 'noopener,noreferrer')"), format!("http://127.0.0.1:{other}/opened")),
            // Long after any press, as a sign-in's page once the hub has answered.
            (format!("setTimeout(() => window.open('http://127.0.0.1:{other}/late', '_blank', 'noopener,noreferrer'), 2500)"), format!("http://127.0.0.1:{other}/late")),
        ] {
            run(&view, &js);
            assert!(until(|| OPENED.with_borrow(|opened| !opened.is_empty())), "{js}");
            settle();
            assert_eq!(opened(), [to], "{js}");
            assert_eq!((view.uri(), view.title().as_deref()), (page.clone(), Some("app")), "{js}");
        }
        let hits = other_asked.lock().unwrap().clone();
        eprintln!("asked of the other site: {hits:?}");
        assert!(!hits.iter().any(|path| matches!(path.as_str(), "/clicked" | "/blank" | "/opened" | "/late")), "{hits:?}");
        run(&view, "location.href = 'ssh://example.com/'");
        settle();
        assert_eq!((opened(), view.uri(), view.title().as_deref()), (vec![], page, Some("app")), "and the rest nowhere");
        assert_eq!(asked.get(), 0, "the handler before is not asked");
        // SAFETY: a window of this test's, on its thread, used no more.
        unsafe { shown.destroy() };
    }

    fn a_blob_is_saved_and_never_a_page_and_nothing_else_is_saved() {
        let dir = std::env::temp_dir().join(format!("pill-downloads-webkit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let port = serve();
        let context = WebContext::new_ephemeral();
        let (shown, view, asked) = window(&context);
        hold(&view, "webkit-main", Some((port, dir.clone())));
        load(&view, port);
        assert_eq!(asked.get(), 0, "the handler before is not asked");
        let page = view.uri();

        // Bytes the page holds, saved by a link: under the link's name, one with what an address escapes.
        run(&view, &format!("{CLICK} click(URL.createObjectURL(new Blob(['<b>one</b>'], {{type: 'text/html'}})), 'my réport #1 100%.html')"));
        let saved = dir.join("my réport #1 100%.html");
        assert!(until(|| std::fs::read(&saved).is_ok_and(|b| b == b"<b>one</b>")), "{:?}", files(&dir));
        assert!(until(|| super::super::held(&ACTIVE).iter().all(|d| d.window != "webkit-main")), "told of its end");

        // The hub's own stream.
        run(&view, &format!("{CLICK} click('/files/stream/{}', '')", "ab".repeat(16)));
        assert!(until(|| files(&dir).iter().any(|n| n.starts_with("from hub") && std::fs::read(dir.join(n)).is_ok_and(|b| b == b"streamed"))), "{:?}", files(&dir));

        // The window sent to a `blob:` page of the hub's origin: it never leaves its page, nor does its script run.
        let before = files(&dir).len();
        run(&view, "window.name = 'before'; location.href = URL.createObjectURL(new Blob(['<title>blob</title><script>window.name = \"ran\"</script>'], {type: 'text/html'}))");
        settle();
        assert_eq!((view.uri(), view.title().as_deref()), (page.clone(), Some("app")), "still the app");
        assert!(files(&dir).len() <= before + 1, "at most saved: {:?}", files(&dir));

        // An address of the hub's that is no file's, and one refused for its window: nothing is on disk.
        let before = files(&dir);
        run(&view, &format!("{CLICK} click('/pill.json', 'pill.json')"));
        settle();
        assert_eq!(files(&dir), before, "not the hub's stream");
        let (other, stranger, _) = window(&context);
        hold(&stranger, "webkit-failure", None);
        stranger.download_uri(&format!("http://127.0.0.1:{port}/files/stream/{}", "cd".repeat(16)));
        settle();
        assert_eq!(files(&dir), before, "a window that saves nothing");
        assert_eq!(view.uri(), page);
        assert!(super::super::held(&ACTIVE).iter().all(|d| !d.window.starts_with("webkit-")));

        // SAFETY: two windows of this test's, on its thread, used no more.
        unsafe {
            shown.destroy();
            other.destroy();
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
