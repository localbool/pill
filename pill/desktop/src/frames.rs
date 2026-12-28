//! macOS: a frame inside the hub's page loads in place.
//!
//! WKWebView asks its navigation delegate about every frame, and wry's hands Pill's `on_navigation` the address alone:
//! taken for the window's, a live view opened in the browser and left its frame empty. wry's delegate is asked about
//! the window as before, and `crate::loads_in_frame` about a frame first.
//!
//! wry has no way to say so yet (tauri-apps/wry#1593; its pull request #1992 hands on `main_frame`). With that, this
//! goes: `attach_navigation` can ask.

use std::ffi::c_void;
use std::sync::OnceLock;

use block2::DynBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_foundation::NSURL;
use tauri::Url;

/// `webView:decidePolicyForNavigationAction:decisionHandler:`, as a method's code is called.
type Decide = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &AnyObject, &DynBlock<dyn Fn(isize)>);

/// `WKNavigationActionPolicyAllow`.
const ALLOW: isize = 1;

/// wry's own answer, once `decide` stands before it: one delegate class serves every window.
static WRYS: OnceLock<Decide> = OnceLock::new();

/// Puts `decide` before wry's answer, once, for every window. `webview`: a live `WKWebView` just made by wry
/// (`PlatformWebview::inner`), on the main thread.
pub fn hold(webview: *mut c_void) {
    if webview.is_null() || MainThreadMarker::new().is_none() || WRYS.get().is_some() {
        return;
    }
    let question = sel!(webView:decidePolicyForNavigationAction:decisionHandler:);
    // SAFETY: the live web view, read on the main thread; `navigationDelegate` is an object or nil.
    let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![&*webview.cast::<AnyObject>(), navigationDelegate] };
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

unsafe extern "C-unwind" fn decide(this: &AnyObject, question: Sel, view: &AnyObject, action: &AnyObject, answer: &DynBlock<dyn Fn(isize)>) {
    if in_frame(action).is_some_and(|url| crate::loads_in_frame(&url)) {
        answer.call((ALLOW,));
    } else if let Some(wrys) = WRYS.get() {
        // SAFETY: wry's method, given what WebKit gave.
        unsafe { wrys(this, question, view, action, answer) }
    }
}

/// Where a frame inside the page is going; None for the window itself, a new window and a download.
fn in_frame(action: &AnyObject) -> Option<Url> {
    // SAFETY: a `WKNavigationAction`'s own properties, of these types; `shouldPerformDownload` only where there is one
    // (macOS 11.3).
    let url: Retained<NSURL> = unsafe {
        let frame: Option<Retained<AnyObject>> = msg_send![action, targetFrame];
        let main: bool = msg_send![&*frame?, isMainFrame];
        let download = sel!(shouldPerformDownload);
        let downloads: bool = msg_send![action, respondsToSelector: download];
        if main || (downloads && msg_send![action, shouldPerformDownload]) {
            return None;
        }
        let request: Option<Retained<AnyObject>> = msg_send![action, request];
        let url: Option<Retained<NSURL>> = msg_send![&*request?, URL];
        url?
    };
    Url::parse(&url.absoluteString()?.to_string()).ok()
}
