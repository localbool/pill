//! What a page may ask the system for: the microphone, camera, location…
//!
//! A window that names no permission handler has wry's own answers: macOS
//! grants the camera and the microphone to any page the window shows, and
//! WebKitGTK refuses both. Every window on the hub's page (`main`, the
//! pop-outs, the Menu Bar popover) takes this one instead (`attach`): the app
//! itself may use the microphone, for dictation, and none of the devices and
//! sensors it has no use for; another page may use nothing. Nor may the
//! failure page (`refuse_all`).
//!
//! The answer is the web view's alone. macOS still asks the person, once, for
//! Pill as a whole (`NSMicrophoneUsageDescription` in `Info.plist`, and the
//! audio-input entitlement in `Pill.entitlements`).
//!
//! The handler hears what is asked for, not which frame asks: the address is
//! the window's own page. A frame inside it is held by the web view's rules
//! (another origin's needs `allow="microphone"`, which the app gives none:
//! `client/app/test/iframe-permissions.test.mjs`).
//!
//! It hears new requests alone: wry says an answer the web view has saved is
//! used without asking it. So on Windows, a grant WebView2 has saved for the
//! hub's origin may stand without passing through here.

use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, Runtime, Url, WebviewWindowBuilder};

/// Holds what a window on the hub's page may ask for to this module's rules.
pub fn attach<'a, R: Runtime, M: Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>, port: u16) -> WebviewWindowBuilder<'a, R, M> {
    // Read afresh on each ask: a window can have gone elsewhere since it opened.
    builder.on_permission_request(move |webview, kind| decide(webview.label(), webview.url().ok().as_ref(), port, kind))
}

/// Lets a window that shows no page of the hub's have nothing.
pub fn refuse_all<'a, R: Runtime, M: Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    builder.on_permission_request(|_, _| PermissionResponse::Deny)
}

/// The answer to one ask, by the window `label` showing `url` (None: not known).
fn decide(label: &str, url: Option<&Url>, port: u16, kind: PermissionKind) -> PermissionResponse {
    if !url.is_some_and(|url| is_allowed_caller(label, url, port)) {
        return PermissionResponse::Deny;
    }
    match kind {
        PermissionKind::Microphone => PermissionResponse::Allow,
        PermissionKind::Camera
        | PermissionKind::DisplayCapture
        | PermissionKind::Geolocation
        | PermissionKind::Midi
        | PermissionKind::Sensors
        | PermissionKind::LocalFonts
        | PermissionKind::WindowManagement
        | PermissionKind::PointerLock
        | PermissionKind::FileSystemAccess
        | PermissionKind::MediaKeySystemAccess => PermissionResponse::Deny,
        // Reading the clipboard, autoplay, several downloads at once,
        // notifications, and any kind added later: the web view's own way. On
        // macOS wry makes that `WKPermissionDecision::Prompt`, which asks the
        // person: safer than the `Grant` it gives there with no handler.
        _ => PermissionResponse::Default,
    }
}

/// Whether the caller is a window of the hub's page (`main`, a pop-out, the
/// popover) showing the app itself: the hub's own origin, and not `sandbox/`
/// or `files/`, as `host_proof` reads them.
fn is_allowed_caller(label: &str, url: &Url, port: u16) -> bool {
    (crate::windows::is_allowed_window(label) || label == crate::tray::TRAY) && crate::is_hub_page(url, port) && !crate::host_proof::under_not_the_app(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORT: u16 = 7420;

    const DENIED: [PermissionKind; 10] = [
        PermissionKind::Camera,
        PermissionKind::DisplayCapture,
        PermissionKind::Geolocation,
        PermissionKind::Midi,
        PermissionKind::Sensors,
        PermissionKind::LocalFonts,
        PermissionKind::WindowManagement,
        PermissionKind::PointerLock,
        PermissionKind::FileSystemAccess,
        PermissionKind::MediaKeySystemAccess,
    ];

    const LEFT_TO_THE_WEB_VIEW: [PermissionKind; 5] =
        [PermissionKind::ClipboardRead, PermissionKind::Autoplay, PermissionKind::AutomaticDownloads, PermissionKind::Notifications, PermissionKind::Other];

    fn every_kind() -> impl Iterator<Item = PermissionKind> {
        std::iter::once(PermissionKind::Microphone).chain(DENIED).chain(LEFT_TO_THE_WEB_VIEW)
    }

    fn url(text: &str) -> Url {
        Url::parse(text).expect(text)
    }

    #[test]
    fn the_app_gets_the_microphone_and_nothing_it_has_no_use_for() {
        for label in ["main", "pop-1", "pop-42", "tray"] {
            for page in ["http://127.0.0.1:7420/", "http://127.0.0.1:7420/#/tray", "http://127.0.0.1:7420/?x=1#/thread/a", "http://127.0.0.1:7420/index.html"] {
                let page = url(page);
                let answer = |kind| decide(label, Some(&page), PORT, kind);
                assert_eq!(answer(PermissionKind::Microphone), PermissionResponse::Allow, "{label} {page}");
                for kind in DENIED {
                    assert_eq!(answer(kind), PermissionResponse::Deny, "{label} {page} {kind:?}");
                }
                for kind in LEFT_TO_THE_WEB_VIEW {
                    assert_eq!(answer(kind), PermissionResponse::Default, "{label} {page} {kind:?}");
                }
            }
        }
    }

    #[test]
    fn a_window_that_is_not_the_apps_gets_nothing() {
        let hub = url("http://127.0.0.1:7420/");
        for label in ["", "failure", "Main", "main2", "pop-", "pop-0", "pop-01", "pop-x", "pop-1 ", "tray2", "Tray"] {
            for kind in every_kind() {
                assert_eq!(decide(label, Some(&hub), PORT, kind), PermissionResponse::Deny, "{label:?} {kind:?}");
            }
        }
    }

    #[test]
    fn a_page_that_is_not_the_app_gets_nothing() {
        for label in ["main", "pop-1", "tray"] {
            for page in [
                // Another scheme, host or port; a user or a password.
                "https://127.0.0.1:7420/",
                "http://localhost:7420/",
                "http://[::1]:7420/",
                "http://127.0.0.2:7420/",
                "http://127.0.0.1.evil.example:7420/",
                "http://127.0.0.1:7421/",
                "http://127.0.0.1/",
                "http://user@127.0.0.1:7420/",
                "http://:secret@127.0.0.1:7420/",
                "https://evil.example/",
                "tauri://localhost/index.html",
                "blob:http://127.0.0.1:7420/0f6a1c2e-1111-4a3b-9c2d-123456789abc",
                "data:text/html,<p>x</p>",
                "file:///etc/passwd",
                "about:blank",
                // The hub's origin, but not the app: however the folder is written.
                "http://127.0.0.1:7420/sandbox/",
                "http://127.0.0.1:7420/sandbox/frame.html",
                "http://127.0.0.1:7420/%73andbox/frame.html",
                "http://127.0.0.1:7420//SANDBOX/frame.html",
                "http://127.0.0.1:7420/files/",
                "http://127.0.0.1:7420/files/stream/abababababababab",
                "http://127.0.0.1:7420/Files%2Fx.html",
            ] {
                let page = url(page);
                for kind in every_kind() {
                    assert_eq!(decide(label, Some(&page), PORT, kind), PermissionResponse::Deny, "{label} {page} {kind:?}");
                }
            }
            for kind in every_kind() {
                assert_eq!(decide(label, None, PORT, kind), PermissionResponse::Deny, "{label}, no address, {kind:?}");
            }
        }
    }

    #[test]
    fn every_window_has_a_handler() {
        let count = |src: &str, what: &str| src.matches(what).count();
        for (name, src, attached, refused) in [("main.rs", include_str!("main.rs"), 1, 1), ("windows.rs", include_str!("windows.rs"), 1, 0), ("tray.rs", include_str!("tray.rs"), 1, 0)] {
            assert_eq!(count(src, "permissions::attach(builder, port)"), attached, "{name}");
            assert_eq!(count(src, "permissions::refuse_all("), refused, "{name}");
            assert_eq!(count(src, "WebviewWindowBuilder::new("), attached + refused, "{name}: a window with no handler");
        }
        // The failure page is the one that has nothing.
        assert!(include_str!("main.rs").contains("permissions::refuse_all(failure)"));
        // Both put a handler on the window, on every system; refusing is refusing whatever is asked.
        let this = include_str!("permissions.rs");
        let code = &this[..this.find("#[cfg(test)]").unwrap()];
        assert_eq!(count(code, "builder.on_permission_request("), 2);
        assert!(code.contains("builder.on_permission_request(|_, _| PermissionResponse::Deny)"));
        assert!(!code.contains("target_os"));
    }

    /// macOS gives the page no microphone unless the app says why it asks and
    /// is signed as one that may; its node's agents, no other app, calendar,
    /// reminder or contact. Nothing more is signed for.
    #[test]
    fn the_macos_app_may_ask_for_the_microphone() {
        assert!(include_str!("../Info.plist").contains("<key>NSMicrophoneUsageDescription</key>\n\t<string>Pill uses the microphone on this Mac for dictation.</string>"));
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        assert_eq!(conf["bundle"]["macOS"]["entitlements"], "Pill.entitlements");
        let entitlements = include_str!("../Pill.entitlements");
        for key in ["automation.apple-events", "personal-information.calendars", "personal-information.addressbook", "device.audio-input"] {
            assert!(entitlements.contains(&format!("<key>com.apple.security.{key}</key>\n\t<true/>")), "{key}");
        }
        assert_eq!(entitlements.matches("<key>").count(), 4, "these alone: no camera, location, JIT or library validation");
    }
}
