//! What the hub's page opens outside Pill: an address handed to the person's own browser or mail.
//!
//! The page's own links go by a command (`pill_open_outside`), not by the web view: the script Pill runs before each
//! page (`script`) sends `window.open` and a press on a link there. A sign-in's page is asked for once the hub has
//! answered, long after the press, and a web view that lets the page do that lets every site framed in it (a live
//! view, a document) open windows with no press at all. So the web views are left to open nothing without one
//! (`downloads::hold`), and Pill's own links need none.
//!
//! A framed site cannot ask here. On macOS and Linux the script and Tauri's own run in the page's top frame alone, and
//! Tauri takes no call without the key it gave that one. On Windows WebView2 runs both in every frame, the key with
//! them: there Pill's script stops at once in a frame, and `capability` keeps the frame out, as Tauri holds the asking
//! frame's origin to the hub's. `checked_caller` holds the call to Pill's own windows on the hub's page besides.
//!
//! What goes outside is `allow_new_window`'s to say, as for the web view's own asks, and how many at once `Opens`'
//! (`main.rs`), counted apart from what the web views ask for: no framed site can use up the page's.

use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow};

use crate::notify::MAIN;
use crate::tray::TRAY;
use crate::windows::POPOUT_GLOB;
use crate::NewWindowAction;

/// The command the hub's page may call, as `build.rs` names it.
pub const COMMAND: &str = "pill_open_outside";

/// Opens an address off the hub outside. Refused, the page asks the web view instead, which holds it to the same rules.
#[tauri::command]
pub fn pill_open_outside(window: WebviewWindow, app: AppHandle, url: String) -> Result<(), String> {
    let port = checked_caller(&window, &app)?;
    crate::open_for_page(&checked_address(&url, port)?);
    Ok(())
}

/// The hub's port, when the caller is one of Pill's own windows on its page.
fn checked_caller(window: &WebviewWindow, app: &AppHandle) -> Result<u16, String> {
    let page = app.state::<crate::Shell>().workspace.page().ok_or_else(|| "Pill is not running".to_owned())?;
    let url = window.url().map_err(|_| "no page".to_owned())?;
    is_allowed_caller(window.label(), &url, page.port).then_some(page.port).ok_or_else(|| "not allowed".to_owned())
}

/// `main`, a pop-out or the Menu Bar popover, on the app's own page.
fn is_allowed_caller(label: &str, url: &Url, port: u16) -> bool {
    crate::windows::is_allowed_caller(if label == TRAY { MAIN } else { label }, url, port)
}

/// The address to open, as it was read: one a new window of the page's would open outside, and no other.
fn checked_address(url: &str, port: u16) -> Result<String, String> {
    let url = Url::parse(url).map_err(|_| "not an address".to_owned())?;
    match crate::allow_new_window(&url, port) {
        NewWindowAction::OpenOutside => Ok(url.into()),
        NewWindowAction::Block => Err("not an address opened outside".to_owned()),
    }
}

/// The IPC the hub's page in Pill's windows gets for this, and nothing else, for exactly `http://127.0.0.1:<port>`.
pub fn capability(port: u16) -> String {
    serde_json::json!({
        "identifier": format!("pill-outside-{port}"),
        "description": "The hub's own page may open a web or mail address in the person's own browser.",
        "local": false,
        "remote": { "urls": [crate::script::origin(port)] },
        "windows": [MAIN, POPOUT_GLOB, TRAY],
        "permissions": [format!("allow-{}", COMMAND.replace('_', "-"))],
    })
    .to_string()
}

/// Gives the hub's page this command, once per port.
pub fn allow_ipc<R: Runtime>(app: &AppHandle<R>, port: u16) -> Result<(), String> {
    static ALLOWED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
    let mut allowed = ALLOWED.lock().unwrap_or_else(|e| e.into_inner());
    if allowed.contains(&port) {
        return Ok(());
    }
    app.add_capability(capability(port)).map_err(|e| format!("the outside capability: {e}"))?;
    allowed.push(port);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORT: u16 = 7420;

    #[test]
    fn pills_own_windows_on_the_hubs_page_may_ask_and_nobody_else() {
        let may = |label: &str, url: &str| is_allowed_caller(label, &Url::parse(url).unwrap(), PORT);
        for label in [MAIN, "pop-1", TRAY] {
            assert!(may(label, "http://127.0.0.1:7420/#/inbox"), "{label}");
            for url in ["https://live.browser-use.com/", "http://127.0.0.1:7421/", "http://user@127.0.0.1:7420/", "http://127.0.0.1:7420/sandbox/frame.html", "http://127.0.0.1:7420/files/x.html", "about:blank", "tauri://localhost/index.html"] {
                assert!(!may(label, url), "{label} {url}");
            }
        }
        for label in ["failure", "pop-", "other"] {
            assert!(!may(label, "http://127.0.0.1:7420/"), "{label}");
        }
    }

    #[test]
    fn an_address_that_opens_outside_does_and_no_other() {
        for url in ["https://accounts.example.com/auth?state=x#y", "http://example.com/", "mailto:someone@example.com"] {
            assert_eq!(checked_address(url, PORT).as_deref(), Ok(url));
        }
        for url in ["", "example.com", "--help", "http://127.0.0.1:7420/files/x.html", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "about:blank", "ssh://example.com", "ms-msdt:/id", "blob:http://127.0.0.1:7420/0f6a1c2e"] {
            assert!(checked_address(url, PORT).is_err(), "{url}");
        }
    }

    #[test]
    fn the_command_is_built_handled_and_granted_to_the_hubs_page_alone() {
        let main = include_str!("main.rs");
        let handler = &main[main.find("generate_handler![").unwrap()..];
        assert!(include_str!("../build.rs").contains(&format!("\"{COMMAND}\"")));
        assert!(handler[..handler.find(']').unwrap()].contains(&format!("outside::{COMMAND}")));
        assert!(main.contains("outside::allow_ipc(app, port)"));
        let cap: serde_json::Value = serde_json::from_str(&capability(PORT)).unwrap();
        assert_eq!((&cap["local"], &cap["remote"]["urls"]), (&serde_json::json!(false), &serde_json::json!(["http://127.0.0.1:7420"])));
        assert_eq!(cap["windows"], serde_json::json!([MAIN, POPOUT_GLOB, TRAY]));
        assert_eq!(cap["permissions"], serde_json::json!(["allow-pill-open-outside"]));
        let manifests: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json"))).unwrap();
        assert_eq!(manifests["__app-acl__"]["permissions"]["allow-pill-open-outside"]["commands"]["allow"], serde_json::json!([COMMAND]));
    }
}
