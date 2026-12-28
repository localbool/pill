//! macOS: a frame inside the hub's page loads in place, and opens nothing outside unless the person pressed for it.
//!
//! WKWebView asks its navigation delegate about every frame, and wry's hands Pill's `on_navigation` the address alone:
//! taken for the window's, a live view opened in the browser and left its frame empty, and a framed site could open the
//! person's mail by sending its frame to a `mailto:`. wry's delegate is asked about the window as before, and `judge`
//! about a frame first.
//!
//! A press is one of the mouse's: WebKit calls a click a page's script makes a link's activation too, and names a button
//! (`buttonNumber`) for the person's alone. Known to be lost to that, in a frame, for a link to a `mailto:` or a new
//! window: one opened with the keyboard or VoiceOver, and one the site's own script clicks (`a.click()`) in answer to a
//! press. WebKit names no button for those, so none can be told from a click no one made.
//!
//! wry has no way to say so yet (tauri-apps/wry#1593; its pull request #1992 hands on `main_frame`). With that, this
//! goes: `attach_navigation` can ask.
//!
//! `judge` and its tests are any system's, so they are built and run where Pill's checks are; `webkit` is macOS' alone.

use tauri::Url;

#[cfg(target_os = "macos")]
pub use webkit::hold;

/// What asks to go somewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asks {
    /// The window itself, or a download: wry's to answer.
    Window,
    /// A frame inside the page.
    Frame,
    /// A frame inside the page, for a window of its own.
    FrameForAWindow,
}

/// A `WKNavigationAction`, as far as it matters here. `url` is None where it does not read.
#[derive(Debug)]
struct Asked {
    by: Asks,
    url: Option<Url>,
    /// The person pressed a link.
    pressed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Answer {
    Load,
    Refuse,
    /// wry's, and with it `on_navigation`'s: what opens outside does so there.
    Wrys,
}

/// `port`: the hub's, None of a window not on its page.
fn judge(asked: &Asked, port: Option<u16>) -> Answer {
    let loads = || asked.url.as_ref().zip(port).is_some_and(|(url, port)| crate::loads_in_frame(url, port));
    match asked.by {
        Asks::Window => Answer::Wrys,
        Asks::Frame if loads() => Answer::Load,
        Asks::Frame | Asks::FrameForAWindow if asked.pressed && asked.url.is_some() => Answer::Wrys,
        Asks::Frame | Asks::FrameForAWindow => Answer::Refuse,
    }
}

/// The question as WebKit asks it, and its answer.
#[cfg(target_os = "macos")]
mod webkit {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    use block2::DynBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Imp, Sel};
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_foundation::NSURL;

    use super::*;

    /// `webView:decidePolicyForNavigationAction:decisionHandler:`, as a method's code is called.
    type Decide = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &AnyObject, &DynBlock<dyn Fn(isize)>);

    /// `WKNavigationActionPolicyCancel` and `WKNavigationActionPolicyAllow`.
    const CANCEL: isize = 0;
    const ALLOW: isize = 1;

    /// `WKNavigationTypeLinkActivated`.
    const LINK_ACTIVATED: isize = 0;

    /// wry's own answer, once `decide` stands before it: one delegate class serves every window.
    static WRYS: OnceLock<Decide> = OnceLock::new();

    /// Puts `decide` before wry's answer, once, for every window, and lets this one's page (a site framed in it, with it)
    /// ask for windows only as the person presses: Pill's own links do not come this way (`outside`). `webview`: a live
    /// `WKWebView` just made by wry (`PlatformWebview::inner`), on the main thread.
    pub fn hold(webview: *mut c_void) {
        if webview.is_null() || MainThreadMarker::new().is_none() {
            return;
        }
        // SAFETY: the live web view, read on the main thread; its configuration's preferences are the web view's own object.
        let webview = unsafe { &*webview.cast::<AnyObject>() };
        unsafe {
            let configuration: Retained<AnyObject> = msg_send![webview, configuration];
            let preferences: Retained<AnyObject> = msg_send![&*configuration, preferences];
            let _: () = msg_send![&*preferences, setJavaScriptCanOpenWindowsAutomatically: false];
        }
        if WRYS.get().is_some() {
            return;
        }
        let question = sel!(webView:decidePolicyForNavigationAction:decisionHandler:);
        // SAFETY: as above; `navigationDelegate` is an object or nil.
        let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![webview, navigationDelegate] };
        let Some(method) = delegate.as_ref().and_then(|delegate| delegate.class().instance_method(question)) else {
            eprintln!("pill-desktop: a window's frames could not be held");
            return;
        };
        // SAFETY: the code of the method of that name, whose arguments and return WebKit's protocol sets, is called as what
        // it is; the code put in its place takes the same. Both on the main thread, where alone WebKit asks.
        unsafe {
            let _ = WRYS.set(std::mem::transmute::<Imp, Decide>(method.implementation()));
            method.set_implementation(std::mem::transmute::<Decide, Imp>(decide));
        }
    }

    /// WebKit's question, answered once on every path: it raises an exception for one that never is.
    unsafe extern "C-unwind" fn decide(this: &AnyObject, question: Sel, view: &AnyObject, action: &AnyObject, answer: &DynBlock<dyn Fn(isize)>) {
        match (judge(&asked(action), page_port(view)), WRYS.get()) {
            (Answer::Load, _) => answer.call((ALLOW,)),
            // SAFETY: wry's method, given what WebKit gave.
            (Answer::Wrys, Some(wrys)) => unsafe { wrys(this, question, view, action, answer) },
            (Answer::Refuse, _) | (Answer::Wrys, None) => answer.call((CANCEL,)),
        }
    }

    fn asked(action: &AnyObject) -> Asked {
        // SAFETY: a `WKNavigationAction`'s own properties, of these types, on the main thread; `shouldPerformDownload` only
        // where there is one (macOS 11.3).
        unsafe {
            let in_window = |frame: &Option<Retained<AnyObject>>| frame.as_ref().is_some_and(|frame| msg_send![&**frame, isMainFrame]);
            let target: Option<Retained<AnyObject>> = msg_send![action, targetFrame];
            let source: Option<Retained<AnyObject>> = msg_send![action, sourceFrame];
            let download = sel!(shouldPerformDownload);
            let downloads: bool = msg_send![action, respondsToSelector: download];
            let by = if (downloads && msg_send![action, shouldPerformDownload]) || in_window(&target) || (target.is_none() && in_window(&source)) {
                Asks::Window
            } else if target.is_some() {
                Asks::Frame
            } else {
                Asks::FrameForAWindow
            };
            let request: Option<Retained<AnyObject>> = msg_send![action, request];
            let url: Option<Retained<NSURL>> = request.and_then(|request| msg_send![&*request, URL]);
            let (kind, button): (isize, isize) = (msg_send![action, navigationType], msg_send![action, buttonNumber]);
            Asked { by, url: url.and_then(|url| read(&url)), pressed: kind == LINK_ACTIVATED && button != 0 }
        }
    }

    /// The hub's port, from the page the window is on.
    fn page_port(view: &AnyObject) -> Option<u16> {
        // SAFETY: a `WKWebView`'s own property, on the main thread.
        let url: Option<Retained<NSURL>> = unsafe { msg_send![view, URL] };
        let url = read(&*url?)?;
        url.port().filter(|port| crate::is_hub_page(&url, *port))
    }

    fn read(url: &NSURL) -> Option<Url> {
        Url::parse(&url.absoluteString()?.to_string()).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORT: u16 = 7420;

    fn said(by: Asks, url: &str, pressed: bool) -> Answer {
        judge(&Asked { by, url: Url::parse(url).ok(), pressed }, Some(PORT))
    }

    #[test]
    fn the_window_is_wrys_whatever_it_asks() {
        for url in ["http://127.0.0.1:7420/", "https://example.com/", "mailto:someone@example.com", "about:blank", ""] {
            for pressed in [false, true] {
                assert_eq!(said(Asks::Window, url, pressed), Answer::Wrys, "{url}");
            }
        }
    }

    #[test]
    fn a_frame_loads_a_page_in_place_pressed_or_not() {
        for url in ["https://live.browser-use.com/?wss=x", "https://docs.google.com/document/d/a/edit#heading", "http://127.0.0.1:7420/sandbox/frame.html", "about:blank", "about:srcdoc"] {
            for pressed in [false, true] {
                assert_eq!(said(Asks::Frame, url, pressed), Answer::Load, "{url}");
            }
        }
    }

    #[test]
    fn a_frame_opens_nothing_outside_without_a_press() {
        for url in ["mailto:someone@example.com", "http://example.com/", "http://127.0.0.1:7421/", "ssh://example.com", "file:///etc/passwd"] {
            assert_eq!(said(Asks::Frame, url, false), Answer::Refuse, "{url}");
            assert_eq!(said(Asks::Frame, url, true), Answer::Wrys, "{url}");
        }
        for url in ["https://example.com/", "mailto:someone@example.com"] {
            assert_eq!(said(Asks::FrameForAWindow, url, false), Answer::Refuse, "{url}");
            assert_eq!(said(Asks::FrameForAWindow, url, true), Answer::Wrys, "{url}");
        }
    }

    #[test]
    fn an_address_that_does_not_read_or_a_page_off_the_hub_loads_no_frame() {
        assert_eq!(said(Asks::Frame, "", true), Answer::Refuse);
        assert_eq!(said(Asks::FrameForAWindow, "", true), Answer::Refuse);
        let asked = Asked { by: Asks::Frame, url: Url::parse("https://example.com/").ok(), pressed: false };
        assert_eq!(judge(&asked, None), Answer::Refuse);
    }
}
