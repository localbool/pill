//! A vaulted login's field typed by computer use
//! ([`super::super::secret_fill`]), against the stand-in driver.

use pill_proto::vault::{CuaDeliveryMode, LoginField, VaultLoginCuaTarget};
use zeroize::Zeroizing;

use super::*;
use crate::vault_fill::FillError;

const PASSWORD: &str = " correct \"horse\"\\ staple\u{1f511} ";
const SOON: Duration = Duration::from_secs(10);

async fn typed(runtime: &Arc<CuaRuntime>, by: Option<u8>, field: LoginField, target: VaultLoginCuaTarget, value: &str, wait: Duration) -> Result<(), FillError> {
    runtime.type_secret(by.map(thread).as_ref(), field, &target, &Zeroizing::new(value.to_owned()), wait).await
}

/// What `type_text` was called with, each time.
fn typings(mock: &Mock) -> Vec<Value> {
    mock.calls_with().into_iter().filter(|call| call["name"] == "type_text").map(|call| call["arguments"].clone()).collect()
}

/// Has the stand-in answer its next `type_text` with `answer` (a `result` or
/// an `error`).
fn answers(mock: &Mock, answer: Value) {
    std::fs::write(mock.dir.join("log/says-type_text"), answer.to_string()).unwrap();
}

async fn until(what: &str, mut met: impl FnMut() -> bool) {
    for _ in 0..500 {
        if met() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("never {what}");
}

/// Has the stand-in tell these controls at its next look at a window.
fn shows(mock: &Mock, elements: Value) {
    let read = json!({ "content": [{ "type": "text", "text": "window read" }], "structuredContent": { "elements": elements } });
    std::fs::write(mock.dir.join("log/result-get_window_state"), read.to_string()).unwrap();
}

fn sign_in() -> Value {
    json!([
        { "element_index": 0, "role": "text", "label": "User", "value": "someone", "element_token": "s0000002a:0" },
        { "element_index": 1, "role": "password text", "label": "Password", "element_token": "s0000002a:1" },
        { "element_index": 2, "role": "push button", "label": "Sign in", "element_token": "s0000002a:2" },
    ])
}

/// What has the focus, whatever is in front.
fn in_front() -> VaultLoginCuaTarget {
    VaultLoginCuaTarget { focused: true, ..Default::default() }
}

fn in_window(control: Option<&str>) -> VaultLoginCuaTarget {
    VaultLoginCuaTarget { pid: Some(7), window_id: Some(9), control: control.map(str::to_owned), ..Default::default() }
}

/// Typed as it is kept into what is named, on the node's own line, and said
/// in the thread's list by a fixed line with nothing of the value.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_logins_field_is_typed_as_kept_and_said_by_a_fixed_line() {
    let Some(mock) = Mock::new("fill") else { return };
    let (runtime, recorded) = runtime(&mock).await;
    // What has the focus in front, the driver started for it.
    assert_eq!(typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, SOON).await, Ok(()));
    assert_eq!(typings(&mock), [json!({ "text": PASSWORD, "literal": true, "scope": "desktop" })]);
    assert_eq!(runtime.lease.holder(), Some(thread(1)), "the desktop is its own, as after any step");

    // A field by its name, looked for in the window; a username trimmed.
    shows(&mock, sign_in());
    assert_eq!(typed(&runtime, Some(1), LoginField::Username, in_window(Some("user")), "  alice ", SOON).await, Ok(()));
    let own: Vec<_> = mock.calls_with().into_iter().filter(|call| ["type_text", "get_window_state"].contains(&call["name"].as_str().unwrap())).collect();
    assert!(own.iter().all(|call| call["agent"] == false), "never on the agents' line: {own:?}");
    assert_eq!(own[1]["arguments"], json!({ "pid": 7, "window_id": 9, "full_output": true, "include_screenshot": false }));
    assert_eq!(typings(&mock)[1], json!({ "text": "alice", "literal": true, "element_token": "s0000002a:0", "pid": 7 }));
    // What has the focus, for a code with no field named.
    let window = VaultLoginCuaTarget { delivery_mode: Some(CuaDeliveryMode::Foreground), ..in_window(None) };
    assert_eq!(typed(&runtime, Some(1), LoginField::Totp, window, "123456", SOON).await, Ok(()));
    assert_eq!(typings(&mock)[2], json!({ "text": "123456", "literal": true, "delivery_mode": "foreground", "pid": 7, "window_id": 9 }));

    let steps: Vec<_> = recorded.entries.lock().unwrap().iter().filter_map(|(of, _, _, entry)| match entry {
        EntryBody::CuaAction { action } if action.tool == "secret_login_fill" => Some((of.clone(), action.clone())),
        _ => None,
    }).collect();
    let said: Vec<_> = steps.iter().map(|(_, action)| (action.summary.as_str(), action.status)).collect();
    let (running, done) = (CuaActionStatus::Running, CuaActionStatus::Completed);
    assert_eq!(said, [("Filled vaulted password", running), ("Filled vaulted password", done), ("Filled vaulted username", running), ("Filled vaulted username", done), ("Filled vaulted code", running), ("Filled vaulted code", done)]);
    for (of, action) in &steps {
        assert_eq!((of, action.kind, action.coords, &action.app_name, &action.error), (&thread(1), pill_proto::cua::CuaActionKind::TypeText, None, &None, &None));
    }
    let all = format!("{:?}{:?}", recorded.entries.lock().unwrap(), recorded.statuses.lock().unwrap());
    assert!(!all.contains("horse") && !all.contains("alice") && !all.contains("123456"), "nothing typed is said");
}

/// A password goes to a window's own password field, wherever the focus is,
/// and into nothing where there is none, which one is meant is not known, or
/// the window was not read whole: to what has the focus only when told to.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_password_finds_its_field_and_is_never_typed_into_another() {
    let Some(mock) = Mock::new("fill-field") else { return };
    let (runtime, _recorded) = runtime(&mock).await;
    let fill = |target| typed(&runtime, Some(1), LoginField::Password, target, PASSWORD, SOON);
    for named in [None, Some("Password")] {
        shows(&mock, sign_in());
        assert_eq!(fill(in_window(named)).await, Ok(()));
        assert_eq!(typings(&mock).last().unwrap(), &json!({ "text": PASSWORD, "literal": true, "element_token": "s0000002a:1", "pid": 7 }));
    }
    let looks = || mock.ran("get_window_state");
    let looked = looks();
    assert_eq!(fill(VaultLoginCuaTarget { focused: true, ..in_window(None) }).await, Ok(()));
    assert_eq!(typings(&mock).last().unwrap(), &json!({ "text": PASSWORD, "literal": true, "delivery_mode": "foreground", "pid": 7, "window_id": 9 }));
    let before = typings(&mock).len();
    let background = VaultLoginCuaTarget { focused: true, delivery_mode: Some(CuaDeliveryMode::Background), ..in_window(None) };
    for nowhere in [VaultLoginCuaTarget::default(), VaultLoginCuaTarget { window_id: None, ..in_window(None) }, VaultLoginCuaTarget { focused: true, ..in_window(Some("Password")) }, background] {
        assert_eq!(fill(nowhere.clone()).await, Err(FillError::CuaBadTarget), "{nowhere:?}");
    }
    assert_eq!(looks(), looked, "none of them is looked for");
    let visible = json!([{ "role": "text", "label": "Email", "element_token": "s0000002a:0" }]);
    for elements in [json!([]), visible.clone()] {
        shows(&mock, elements);
        assert_eq!(fill(in_window(None)).await, Err(FillError::CuaBadTarget));
    }
    for cut in ["truncated", "degraded"] {
        let read = json!({ "content": [], "structuredContent": { "elements": sign_in(), cut: true } });
        std::fs::write(mock.dir.join("log/result-get_window_state"), read.to_string()).unwrap();
        assert_eq!(fill(in_window(None)).await, Err(FillError::CuaBadTarget), "{cut}");
    }
    let twice: Vec<_> = sign_in().as_array().unwrap().iter().chain(sign_in().as_array().unwrap()).cloned().collect();
    for (elements, named) in [(json!(twice), None), (json!(twice), Some("Password")), (sign_in(), Some("Sign in")), (sign_in(), Some("Elsewhere")), (sign_in(), Some("User")), (sign_in(), Some("  "))] {
        shows(&mock, elements);
        assert_eq!(fill(in_window(named)).await, Err(FillError::CuaBadTarget), "{named:?}");
    }
    assert_eq!(fill(VaultLoginCuaTarget { window_id: None, ..in_window(Some("Password")) }).await, Err(FillError::CuaBadTarget), "a name of no window");
    std::fs::write(mock.dir.join("log/fail-get_window_state"), "").unwrap();
    assert_eq!(fill(in_window(None)).await, Err(FillError::CuaBadTarget));
    // Stopped as it looks: nothing was typed, so none of it counts.
    hang(&mock, "get_window_state");
    let looking = {
        let runtime = runtime.clone();
        tokio::spawn(async move { typed(&runtime, Some(1), LoginField::Password, in_window(None), PASSWORD, SOON).await })
    };
    until("looked at", || !mock.dir.join("log/hang-get_window_state").exists()).await;
    runtime.control(CuaControl::StopThread { thread: thread(1) }).await.unwrap();
    assert_eq!(looking.await.unwrap(), Err(FillError::CuaStopped));
    assert_eq!(typings(&mock).len(), before);
}

/// The node's line takes one call at a time: a fill waits for another use of
/// it, and is not typed when that takes too long.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fill_waits_for_the_nodes_own_line() {
    let Some(mock) = Mock::new("fill-line") else { return };
    let (runtime, _recorded) = runtime(&mock).await;
    let fill = |wait| typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, wait);
    assert_eq!(fill(SOON).await, Ok(()));
    let line = runtime.supervisor.observe().await;
    assert_eq!(fill(Duration::from_millis(600)).await, Err(FillError::CuaBusy));
    let (done, ()) = tokio::join!(fill(SOON), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(line);
    });
    assert_eq!((done, typings(&mock).len()), (Ok(()), 2));
}

/// The thread that drives the desktop fills in the middle of driving it: its
/// hold is its own at once, and stays as it was. Two of its own asked
/// together are typed one after the other.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_thread_that_has_the_desktop_never_waits_for_itself() {
    let Some(mock) = Mock::new("fill-own") else { return };
    let (runtime, _recorded) = runtime(&mock).await;
    let slow = {
        let runtime = runtime.clone();
        tokio::spawn(async move { runtime.call(&thread(1), json!({ "name": "slow" })).await })
    };
    until("driven", || mock.ran("slow") == 1).await;
    let both = async {
        tokio::join!(
            typed(&runtime, Some(1), LoginField::Username, in_front(), "alice", SOON),
            typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, SOON),
        )
    };
    assert_eq!(tokio::time::timeout(Duration::from_secs(4), both).await.expect("at once"), (Ok(()), Ok(())));
    assert!(!slow.is_finished(), "beside its own call");
    assert_eq!(text(&slow.await.unwrap()), "slow done");
    assert_eq!((runtime.lease.holder(), mock.ran("type_text")), (Some(thread(1)), 2));
}

/// Another thread's desktop is waited for, a while; nothing is typed over it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn another_threads_desktop_is_waited_for_and_never_typed_over() {
    let Some(mock) = Mock::new("fill-wait") else { return };
    let (runtime, recorded) = runtime(&mock).await;
    runtime.call(&thread(1), json!({ "name": "click" })).await;
    assert_eq!(typed(&runtime, Some(2), LoginField::Password, in_front(), PASSWORD, Duration::from_millis(300)).await, Err(FillError::CuaBusy));
    // The owner's own, of no thread, waits for none.
    assert_eq!(typed(&runtime, None, LoginField::Password, in_front(), PASSWORD, SOON).await, Err(FillError::CuaBusy));
    assert!(typings(&mock).is_empty() && runtime.lease.summary().queued.is_empty(), "its place in the queue is given up");
    let waits = {
        let runtime = runtime.clone();
        tokio::spawn(async move { typed(&runtime, Some(2), LoginField::Password, in_front(), PASSWORD, SOON).await })
    };
    until("queued", || runtime.lease.summary().queued == [thread(2)]).await;
    recorded.running.lock().unwrap().remove(&thread(1));
    runtime.sweep();
    assert_eq!(waits.await.unwrap(), Ok(()));
    recorded.running.lock().unwrap().remove(&thread(2));
    runtime.sweep();
    assert_eq!(typed(&runtime, None, LoginField::Password, in_front(), PASSWORD, SOON).await, Ok(()));
    assert!(typings(&mock).len() == 2 && runtime.lease.holder().is_none());
}

/// Whatever would refuse the thread's own call refuses this one, before the
/// driver is given anything.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_refuses_a_threads_call_refuses_its_fill_before_anything_is_typed() {
    let Some(mock) = Mock::new("fill-refused") else { return };
    let (runtime, recorded) = runtime(&mock).await;
    let fill = |by: u8| typed(&runtime, Some(by), LoginField::Password, in_front(), PASSWORD, SOON);
    recorded.refused.lock().unwrap().insert(thread(1), "This thread only reads".into());
    assert_eq!(fill(1).await, Err(FillError::CuaDisabled));
    recorded.refused.lock().unwrap().clear();
    // Stopped by the member, for the rest of its turn.
    runtime.call(&thread(1), json!({ "name": "click" })).await;
    runtime.control(CuaControl::StopThread { thread: thread(1) }).await.unwrap();
    assert_eq!(fill(1).await, Err(FillError::CuaStopped));
    // Stopped as it waits.
    runtime.call(&thread(2), json!({ "name": "click" })).await;
    recorded.turns.lock().unwrap().insert(thread(1), 2);
    let waits = {
        let runtime = runtime.clone();
        tokio::spawn(async move { typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, SOON).await })
    };
    until("queued", || runtime.lease.summary().queued == [thread(1)]).await;
    runtime.control(CuaControl::StopThread { thread: thread(1) }).await.unwrap();
    assert_eq!(waits.await.unwrap(), Err(FillError::CuaStopped));
    // From elsewhere, where the owner takes none.
    runtime.apply_settings(ComputerUseSettings { remote_enabled: false, ..Default::default() }).await;
    assert_eq!(fill(3).await, Err(FillError::CuaDisabled));
    runtime.apply_settings(ComputerUseSettings { enabled: false, ..Default::default() }).await;
    for by in [Some(1), Some(3), None] {
        assert_eq!(typed(&runtime, by, LoginField::Password, in_front(), PASSWORD, SOON).await, Err(FillError::CuaDisabled));
    }
    assert!(typings(&mock).is_empty());
    assert!(!actions_of(&recorded, &thread(1)).iter().any(|(tool, _)| tool == "secret_login_fill"), "no step is said of what was never sent");

    let none = CuaRuntime::new(DriverConfig { binary: None, ..mock.config() });
    none.set_host(Arc::new(Host(recorded.clone())));
    none.set_hub_speaks(true).await;
    assert_eq!(typed(&none, Some(2), LoginField::Password, in_front(), PASSWORD, SOON).await, Err(FillError::NoCua));
    // One that does not start.
    let broken = mock.dir.join("broken");
    crate::test_files::write_executable(&broken, "#!/bin/sh\nexit 1\n");
    let broken = CuaRuntime::new(DriverConfig { binary: Some(broken), socket: mock.dir.join("run/b.sock"), ..mock.config() });
    broken.set_host(Arc::new(Host(recorded.clone())));
    broken.set_hub_speaks(true).await;
    assert_eq!(typed(&broken, Some(2), LoginField::Password, in_front(), PASSWORD, Duration::from_secs(60)).await, Err(FillError::NoCua));
}

/// What the system lets no one type is refused on the node's own last look.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_machine_that_lets_nothing_be_typed_is_said_so_first() {
    use pill_proto::cua::{permission, CuaPermissionState};
    let Some(mock) = Mock::new("fill-access") else { return };
    let switch = Arc::new(Switch::default());
    *switch.facts.lock().unwrap() = mac_facts(true);
    let (runtime, _recorded) = runtime_with(&mock, &switch).await;
    runtime.refresh_permissions(false).await;
    assert_eq!(state_of(&runtime.status(), permission::ACCESSIBILITY), CuaPermissionState::Granted);
    assert_eq!(typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, SOON).await, Ok(()));
    let super::super::os_permissions::Facts::Macos(granted) = mac_facts(true) else { unreachable!() };
    *switch.facts.lock().unwrap() = super::super::os_permissions::Facts::Macos(super::super::os_permissions::MacFacts { accessibility: Some(false), ..granted });
    runtime.refresh_permissions(false).await;
    assert_eq!(state_of(&runtime.status(), permission::ACCESSIBILITY), CuaPermissionState::Denied);
    assert_eq!(typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, SOON).await, Err(FillError::CuaPermissionDenied));
    assert_eq!(typings(&mock).len(), 1);
}

/// Only what the driver says it typed none of is given back; and none of its
/// words, which may hold what it was given, is ever passed on.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_drivers_refusals_are_told_apart_and_never_repeated() {
    let Some(mock) = Mock::new("fill-codes") else { return };
    let (runtime, recorded) = runtime(&mock).await;
    let failed = |said: &str| json!({ "result": { "content": [{ "type": "text", "text": said }], "isError": true } });
    let refused = |code: i64, said: &str| json!({ "error": { "code": code, "message": said } });
    let cases = [
        (failed("target_focus_unconfirmed: the field took no focus"), FillError::CuaBadTarget),
        (failed("stale_revision"), FillError::CuaBadTarget),
        (failed("invalid_element_token: read the window again"), FillError::CuaBadTarget),
        (json!({ "result": { "content": [{ "type": "text", "text": "element_token is stale" }], "isError": true, "structuredContent": { "status": "refused", "refusal": { "code": "stale_element_token" } } } }), FillError::CuaBadTarget),
        (failed("window_not_found: no window 9"), FillError::CuaBadTarget),
        (refused(-32000, "screen_locked: unlock it"), FillError::CuaBadTarget),
        (failed("background_unavailable for this app"), FillError::CuaBadTarget),
        (refused(-32602, "unknown argument"), FillError::CuaBadTarget),
        (json!({ "result": { "content": [], "structuredContent": { "effect": "refused" } } }), FillError::CuaBadTarget),
        // It says it sent it, and that the field does not have it.
        (json!({ "result": { "content": [{ "type": "text", "text": "AT-SPI accepted 14 character(s)" }], "structuredContent": { "effect": "suspected_noop" } } }), FillError::CuaRefused),
        (failed("Accessibility permission is not granted"), FillError::CuaPermissionDenied),
        // Any other may have typed some of it.
        (failed("typed hunter2-window but stopped"), FillError::CuaRefused),
        (refused(-32000, "the event tap went away"), FillError::CuaRefused),
        // The value itself is never read as one of the driver's codes.
        (failed("typed 3 of window_not_found"), FillError::CuaRefused),
    ];
    for (answer, why) in cases {
        answers(&mock, answer.clone());
        let value = if answer.to_string().contains("typed 3 of") { "window_not_found" } else { "hunter2-window" };
        assert_eq!(typed(&runtime, Some(1), LoginField::Password, in_front(), value, SOON).await, Err(why), "{answer}");
    }
    // A driver at another call ran none of it: asked again.
    std::fs::write(mock.dir.join("log/refuse-type_text"), "").unwrap();
    assert_eq!(typed(&runtime, Some(1), LoginField::Password, in_front(), "hunter2-window", SOON).await, Ok(()));
    std::fs::write(mock.dir.join("log/busy"), "").unwrap();
    assert_eq!(typed(&runtime, Some(1), LoginField::Password, in_front(), "hunter2-window", Duration::from_secs(3)).await, Err(FillError::CuaBusy));
    std::fs::remove_file(mock.dir.join("log/busy")).unwrap();
    let all = format!("{:?}", recorded.entries.lock().unwrap());
    assert!(!all.contains("hunter2") && !all.contains("event tap") && !all.contains("no window 9"), "{all}");
}

/// Once the driver has it, a stop or a silence is never taken for nothing
/// typed; and the driver left at it is known to be.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_typing_cut_short_counts() {
    let Some(mock) = Mock::new("fill-cut") else { return };
    let (runtime, recorded) = runtime(&mock).await;
    // Started, so the short wait is the typing's.
    runtime.call(&thread(1), json!({ "name": "click" })).await;
    hang(&mock, "type_text");
    let typing = {
        let runtime = runtime.clone();
        tokio::spawn(async move { typed(&runtime, Some(1), LoginField::Password, in_front(), PASSWORD, SOON).await })
    };
    until("typed at", || mock.ran("type_text") == 1).await;
    runtime.control(CuaControl::StopThread { thread: thread(1) }).await.unwrap();
    assert_eq!(typing.await.unwrap(), Err(FillError::CuaRefused));
    assert_ne!(abandoned(&runtime), 0);
    assert_eq!(actions_of(&recorded, &thread(1)).last().unwrap(), &("secret_login_fill".to_owned(), CuaActionStatus::Failed));

    runtime.control(CuaControl::Restart).await.unwrap();
    runtime.call(&thread(2), json!({ "name": "click" })).await;
    hang(&mock, "type_text");
    assert_eq!(typed(&runtime, Some(2), LoginField::Password, in_front(), PASSWORD, Duration::from_secs(3)).await, Err(FillError::TimedOut));
}

/// A thread of another place's that has made no call of its own here yet: it
/// keeps the desktop as long as its fills last, whatever is swept meanwhile,
/// and lets go with the last of them. One that drives already keeps it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_thread_from_elsewhere_lets_go_once_its_fills_are_done() {
    let Some(mock) = Mock::new("fill-away") else { return };
    let (runtime, _recorded) = runtime(&mock).await;
    let sweeping = {
        let runtime = runtime.clone();
        tokio::spawn(async move {
            loop {
                runtime.sweep();
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
    };
    let fill = |field, value| typed(&runtime, Some(3), field, in_front(), value, SOON);
    assert_eq!(tokio::join!(fill(LoginField::Username, "alice"), fill(LoginField::Password, PASSWORD)), (Ok(()), Ok(())));
    assert!(runtime.lease.holder().is_none() && runtime.remote.turn_mark(&thread(3)).is_none() && !runtime.remote.hosts(&thread(3)));
    runtime.remote.begin(&thread(3), 7);
    assert_eq!(fill(LoginField::Password, PASSWORD).await, Ok(()));
    assert_eq!((runtime.lease.holder(), runtime.remote.turn_mark(&thread(3))), (Some(thread(3)), Some(7)));
    sweeping.abort();
}

/// The pinned driver itself, on a desktop of its own (X11, AT-SPI on, a
/// window manager, GTK 3 for Python and xterm): what is typed is read back
/// from the windows typed into. `PILL_CUA_LIVE_DRIVER` is its program. Run
/// alone: it types into what has the focus.
#[cfg(target_os = "linux")]
mod live {
    use super::*;

    /// A window of entries, each writing what it holds to a file of its name:
    /// `name` one that shows it, `*name` a password's. `>` before it, the one
    /// with the focus.
    const FORM: &str = r#"
import sys, gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk
out, title, fields = sys.argv[1], sys.argv[2], sys.argv[3:]
window = Gtk.Window(title=title)
window.set_default_size(500, 220)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
window.add(box)
for field in fields:
    focused, name = field.startswith(">"), field.lstrip(">")
    entry = Gtk.Entry()
    entry.set_visibility(not name.startswith("*"))
    name = name.lstrip("*")
    entry.get_accessible().set_name(name)
    entry.connect("changed", lambda entry, name=name: open(out + "/" + name, "w").write(entry.get_text()))
    box.pack_start(entry, True, True, 0)
    if focused:
        entry.grab_focus()
window.connect("destroy", Gtk.main_quit)
window.show_all()
window.present()
Gtk.main()
"#;

    /// Of keys every keyboard has: the driver has none for some others.
    const KEYS: &str = " c0rrect \"horse\"\\ st@ple ";

    struct Window {
        shown: std::process::Child,
        out: PathBuf,
    }

    impl Drop for Window {
        fn drop(&mut self) {
            let _ = self.shown.kill();
            let _ = self.shown.wait();
        }
    }

    impl Window {
        fn form(dir: &Path, title: &str, fields: &[&str]) -> Window {
            let out = dir.join(title);
            std::fs::create_dir_all(&out).unwrap();
            let shown = std::process::Command::new("/usr/bin/python3").args(["-c", FORM]).arg(&out).arg(title).args(fields).spawn().unwrap();
            Window { shown, out }
        }

        /// A terminal at a prompt that shows nothing of what it reads.
        fn prompt(dir: &Path) -> Window {
            let out = dir.join("prompt");
            std::fs::create_dir_all(&out).unwrap();
            let read = format!("printf 'Password: '; IFS= read -rs answer; printf %s \"$answer\" > '{}/answer'; sleep 60", out.display());
            let shown = std::process::Command::new("xterm").args(["-T", "prompt", "-e", "bash", "-c"]).arg(read).spawn().unwrap();
            Window { shown, out }
        }

        fn holds(&self, name: &str) -> String {
            std::fs::read_to_string(self.out.join(name)).unwrap_or_default()
        }

        /// Its first window, once the driver lists it, and as an order names
        /// it.
        async fn target(&self, driver: &super::super::super::mcp::McpClient) -> VaultLoginCuaTarget {
            for _ in 0..100 {
                let listed = driver.request("tools/call", json!({ "name": "list_windows", "arguments": {} }), SOON).await.unwrap();
                let windows = listed["structuredContent"]["windows"].as_array().cloned().unwrap_or_default();
                if let Some(window) = windows.iter().find(|window| window["pid"] == self.shown.id()) {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    return VaultLoginCuaTarget { pid: Some(self.shown.id()), window_id: window["window_id"].as_u64(), ..Default::default() };
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            panic!("the window never showed");
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    #[ignore = "live: the pinned cua-driver on an X11 desktop (PILL_CUA_LIVE_DRIVER)"]
    async fn live_a_password_goes_into_its_field_or_where_the_order_says_the_focus_is() {
        let binary = PathBuf::from(std::env::var_os("PILL_CUA_LIVE_DRIVER").expect("PILL_CUA_LIVE_DRIVER"));
        let dir = std::env::temp_dir().join(format!("pill-cua-live-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("run")).unwrap();
        let config = DriverConfig { binary: Some(binary), socket: dir.join("run/d.sock"), run_dir: dir.join("run"), host_bundle_id: None, home: dir.join("home") };
        let recorded = Arc::new(Recorded::default());
        let runtime = CuaRuntime::with_waits(config, Arc::new(super::super::super::os_permissions::NoProbe), CallWaits::default());
        runtime.set_host(Arc::new(Host(recorded.clone())));
        runtime.set_hub_speaks(true).await;
        recorded.running.lock().unwrap().insert(thread(1));
        recorded.turns.lock().unwrap().insert(thread(1), 1);
        let (_, driver) = runtime.supervisor.observer_started().await.expect("the driver starts");
        let fill = |field, target: VaultLoginCuaTarget| {
            let value = if field != LoginField::Password { "alice" } else if target.focused { KEYS } else { PASSWORD };
            let runtime = runtime.clone();
            async move {
                let done = typed(&runtime, Some(1), field, target.clone(), value, Duration::from_secs(30)).await;
                println!("live: {field:?} {target:?} -> {done:?}");
                tokio::time::sleep(Duration::from_millis(800)).await;
                done
            }
        };
        let (password, bad) = (LoginField::Password, Err(FillError::CuaBadTarget));

        {
            // The focus is on the field that shows what it holds.
            let form = Window::form(&dir, "sign-in", &[">User", "*Password"]);
            let at = form.target(&driver).await;
            let refused = [
                VaultLoginCuaTarget { control: Some("User".into()), ..at.clone() },
                VaultLoginCuaTarget { control: Some("Elsewhere".into()), ..at.clone() },
                VaultLoginCuaTarget { window_id: None, ..at.clone() },
                VaultLoginCuaTarget { window_id: Some(999_999), ..at.clone() },
                VaultLoginCuaTarget::default(),
            ];
            for target in refused {
                assert_eq!(fill(password, target).await, bad);
            }
            assert_eq!((form.holds("User"), form.holds("Password")), Default::default(), "none of it typed anywhere");
            assert_eq!(fill(password, at.clone()).await, Ok(()));
            assert_eq!((form.holds("User").as_str(), form.holds("Password").as_str()), ("", PASSWORD));
            assert_eq!(fill(LoginField::Username, VaultLoginCuaTarget { control: Some("user".into()), ..at }).await, Ok(()));
            assert_eq!((form.holds("User").as_str(), form.holds("Password").as_str()), ("alice", PASSWORD));
        }
        for (title, fields) in [("first-step", &[">Email"][..]), ("twice", &[">*New", "*Again"][..])] {
            let form = Window::form(&dir, title, fields);
            let at = form.target(&driver).await;
            assert_eq!(fill(password, at).await, bad, "{title}");
            assert!(["Email", "New", "Again"].iter().all(|name| form.holds(name).is_empty()), "{title}");
        }
        {
            // Told to go where the focus is, it does: not to the first field.
            let form = Window::form(&dir, "focused", &["User", ">*Password"]);
            let at = form.target(&driver).await;
            assert_eq!(fill(password, VaultLoginCuaTarget { focused: true, ..at }).await, Ok(()));
            assert_eq!((form.holds("User").as_str(), form.holds("Password").as_str()), ("", KEYS));
        }
        for in_front_alone in [false, true] {
            // A terminal's prompt has no field to find.
            let prompt = Window::prompt(&dir);
            let at = prompt.target(&driver).await;
            assert_eq!(fill(password, at.clone()).await, bad);
            let target = if in_front_alone { in_front() } else { VaultLoginCuaTarget { focused: true, ..at.clone() } };
            assert_eq!(fill(password, target).await, Ok(()));
            assert!(prompt.holds("answer").is_empty(), "never sent on by itself");
            let enter = json!({ "name": "press_key", "arguments": { "pid": at.pid, "window_id": at.window_id, "key": "return", "delivery_mode": "foreground" } });
            println!("live: return -> {:?}", driver.request("tools/call", enter, SOON).await);
            until("answered", || prompt.holds("answer") == KEYS).await;
            std::fs::remove_file(prompt.out.join("answer")).unwrap();
        }
        let all = format!("{:?}", recorded.entries.lock().unwrap());
        assert!(!all.contains("horse") && !all.contains("alice"), "nothing typed is said");
        runtime.supervisor.stop().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
