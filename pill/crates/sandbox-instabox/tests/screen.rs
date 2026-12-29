//! `pill-sandbox-instabox`'s screens, run as pill runs them, against a
//! stand-in instabox.sh: its desktop, viewer links and streamed commands,
//! on each OS.

use base64::Engine;
use pill_sandbox_sdk::protocol::{ScreenActionAnswer, ScreenStartAnswer, ScreenVncAnswer};
use pill_sandbox_sdk::testing::{conformance, Fault, MockApi, Out, Plugin, Reply, Seen};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const BIN: &str = env!("CARGO_BIN_EXE_pill-sandbox-instabox");
const KEY: &str = "ibk_test_0123456789abcdef";
const LINK_TOKEN: &str = "ibd_linktoken_abcdef123456";

/// The computer-use server a sandbox has.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum Server {
    /// cua-driver 0.87's tools.
    #[default]
    Current,
    /// An older one's: a double click is a tool of its own.
    Older,
    /// None (`command not found`).
    None,
    /// One that ends without answering.
    Silent,
    /// An older one that says it has no such tool as a tool's own failure.
    Wordy,
}

#[derive(Default)]
struct World {
    os: String,
    desktop: Value,
    /// Looks at an install under way before it is done.
    install_looks: u32,
    server: Server,
    /// A workspace's key: no viewer links.
    workspace_key: bool,
    /// The streamed `exec`'s answer, where a test says one.
    exec: Option<Reply>,
    boot_looks: u32,
    /// Asleep: nothing is answered until it is woken.
    asleep: Asleep,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum Asleep {
    #[default]
    Awake,
    /// Idled: `wake` runs it, once whatever still puts it to sleep is done.
    Idle { busy: u32 },
    /// Stopped by a person, which `wake` does not undo.
    Stopped,
    /// `wake` says it runs, and it does not.
    Stuck,
}

type Shared = Arc<Mutex<World>>;

fn x11(running: bool, controller: &str) -> Value {
    json!({ "installed": true, "installing": false, "running": running, "failed": false, "kind": "x11", "controller": controller, "agentPausable": true })
}

/// A whole PNG of `width` by 800 whose bytes do not compress, `len` long.
fn png(width: u32, len: usize) -> String {
    let mut bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
    bytes.extend(width.to_be_bytes());
    bytes.extend(800u32.to_be_bytes());
    bytes.extend((0..len).map(|n| (n.wrapping_mul(2_654_435_761) >> 13) as u8));
    bytes.extend(b"\0\0\0\0IEND\xae\x42\x60\x82");
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// A command's output as instabox.sh streams it, stdout in two chunks.
fn streamed(stdout: &str, stderr: &str, exit: i64) -> Reply {
    let half = (0..=stdout.len() / 2).rev().find(|n| stdout.is_char_boundary(*n)).unwrap();
    let mut body = String::from(": ping\n\n");
    for (name, data) in [("stdout", &stdout[..half]), ("stderr", stderr), ("stdout", &stdout[half..])] {
        body.push_str(&format!("event: {name}\ndata: {}\n\n", json!({ "data": data })));
    }
    body.push_str(&format!("event: exit\ndata: {}\n\n", json!({ "stdout": "", "stderr": "", "exitCode": exit, "timedOut": false })));
    Reply::events(&body)
}

/// What the computer-use server answers one tool call.
fn tool(server: Server, os: &str, name: &str, args: &Value) -> Value {
    let text = |t: &str| json!({ "result": { "content": [{ "type": "text", "text": t }] } });
    let current = ["get_desktop_state", "get_window_state", "list_windows", "click", "hover", "drag", "scroll", "type_text", "press_key", "launch_app", "health_report"];
    let older = ["get_desktop_state", "list_windows", "click", "double_click", "move_cursor", "type_text", "hotkey"];
    let has: &[&str] = if matches!(server, Server::Older | Server::Wordy) { &older } else { &current };
    if !has.contains(&name) && server == Server::Wordy {
        return json!({ "result": { "isError": true, "content": [{ "type": "text", "text": format!("Unknown tool: {name}") }] } });
    }
    if !has.contains(&name) {
        return json!({ "error": { "code": -32602, "message": "unknown tool" } });
    }
    match name {
        "get_desktop_state" if args["metadata_only"] == "display" => json!({ "result": { "content": [], "structuredContent": { "width": 1024, "height": 768, "scale_factor": 1.0 } } }),
        // Past the 1 MiB an answer that is not streamed is cut at.
        "get_desktop_state" => json!({ "result": { "content": [{ "type": "image", "mimeType": "image/png", "data": png(1280, 1_500_000) }, { "type": "text", "text": "Desktop screenshot" }], "structuredContent": { "platform": os } } }),
        "list_windows" => json!({ "result": { "content": [{ "type": "text", "text": "2 windows" }], "structuredContent": { "windows": [{ "pid": 7, "window_id": 70, "app_name": "Files", "z_index": 0 }, { "pid": 8, "window_id": 80, "app_name": "Chromium", "z_index": 1 }] } } }),
        "get_window_state" => text(&format!("tree of {args}")),
        // Older ones take no count.
        "click" if matches!(server, Server::Older | Server::Wordy) && args.get("count").is_some() => json!({ "result": { "isError": true, "content": [{ "type": "text", "text": "click: unknown argument count" }], "structuredContent": { "status": "refused", "refusal": { "code": "invalid_arguments" } } } }),
        // Refused in the result's own `code`, as others are.
        "scroll" if args["amount"] == 77 => json!({ "result": { "isError": true, "content": [{ "type": "text", "text": "scroll: amount is at most 50" }], "structuredContent": { "code": "invalid_arguments" } } }),
        "launch_app" if os == "macos" && args.get("urls").is_some() => json!({ "result": { "isError": true, "content": [{ "type": "text", "text": "needs an app" }] } }),
        "click" if args["x"] == 999 => json!({ "result": { "isError": true, "content": [{ "type": "text", "text": "off the screen" }] } }),
        _ => text(&format!("did {name} {args}")),
    }
}

fn exec(w: &mut World, req: &Seen) -> Reply {
    assert_eq!(req.body["noHistory"], true, "{}", req.body);
    let stdin = req.body["stdin"].as_str().unwrap_or("");
    let line = req.body["argv"][2].as_str().unwrap_or("");
    if line == "docker exec instabox-android getprop sys.boot_completed" {
        let booted = w.boot_looks == 0;
        w.boot_looks = w.boot_looks.saturating_sub(1);
        return Reply::json(200, json!({ "exitCode": 0, "stdout": if booted { "1\n" } else { "0\n" }, "stderr": "" }));
    }
    // All else is streamed: a picture is past the cut of an answer that is not.
    assert_eq!(req.header("accept"), Some("text/event-stream, application/json"), "{}", req.body);
    if let Some(reply) = &w.exec {
        return reply.clone();
    }
    if req.body["cmd"] == "instabox-computer-use mcp" {
        match w.server {
            Server::None => return streamed("", "bash: instabox-computer-use: command not found\n", 127),
            Server::Silent => return streamed("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n", "the display went away\n", 1),
            _ => {}
        }
        let sent: Vec<Value> = stdin.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!((sent.len(), &sent[0]["method"], &sent[1]["method"]), (3, &json!("initialize"), &json!("notifications/initialized")), "{stdin}");
        let mut answer = if sent[2]["method"] == "tools/list" {
            json!({ "result": { "tools": [{ "name": "apps" }, { "name": "computer" }] } })
        } else {
            tool(w.server, &w.os, sent[2]["params"]["name"].as_str().unwrap(), &sent[2]["params"]["arguments"])
        };
        answer["jsonrpc"] = json!("2.0");
        answer["id"] = sent[2]["id"].clone();
        return streamed(&format!("Welcome to instabox\n{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{{}}}}\n{answer}\n"), "WARN no accessibility bus\n", 0);
    }
    assert_eq!((&req.body["argv"][0], &req.body["argv"][1]), (&json!("sh"), &json!("-c")), "{}", req.body);
    if line.ends_with("xdotool getdisplaygeometry") {
        let size = if line.contains("^Android") { "800 1422\n" } else { "1440 900\n" };
        return streamed(size, "", 0);
    }
    if line.contains("scrot -o") {
        return streamed(&png(1440, 100), "", 0);
    }
    if line.contains("adb exec-out screencap") {
        return streamed(&png(720, 1_200_000), "", 0);
    }
    if line.contains("uiautomator dump") {
        return streamed("<?xml version='1.0'?><hierarchy><node text=\"Settings\"/></hierarchy>UI hierchary dumped to: /dev/tty\n", "", 0);
    }
    streamed(&format!("ran {line}{stdin}\n"), "", 0)
}

fn handle(world: &Shared, req: &Seen) -> Reply {
    let mut w = world.lock().unwrap();
    let path = req.path().to_owned();
    let denied = || Reply::error(403, "permission_denied", "workspace-key links are in preview for admin workspaces only");
    let off = || Reply::error(409, "machine_not_running", "the machine is suspended");
    match (req.method.as_str(), path.trim_start_matches("/v1/machines/m_1"), w.asleep) {
        ("POST", "/wake", Asleep::Idle { busy: 0 }) => {
            w.asleep = Asleep::Awake;
            return Reply::json(200, json!({ "id": "m_1", "state": "running" }));
        }
        ("POST", "/wake", Asleep::Idle { busy }) => {
            w.asleep = Asleep::Idle { busy: busy - 1 };
            return Reply::error(409, "operation_conflict", "an operation is in progress");
        }
        ("POST", "/wake", Asleep::Awake | Asleep::Stuck) => return Reply::json(200, json!({ "id": "m_1", "state": "running" })),
        ("POST", _, Asleep::Idle { .. } | Asleep::Stopped | Asleep::Stuck) => return off(),
        _ => {}
    }
    match (req.method.as_str(), path.trim_start_matches("/v1/machines/m_1")) {
        ("GET", "") => Reply::json(200, json!({ "id": "m_1", "state": "running", "template": { "id": "agent-browser" }, "metadata": { "pill": "1", "pill.os": w.os } })),
        ("POST", "/desktop") => {
            let shared = w.desktop["kind"] == "vm";
            match req.body["action"].as_str().unwrap_or("status") {
                "install" => {
                    w.desktop["installing"] = json!(true);
                    w.desktop["failed"] = json!(false);
                }
                "start" if w.desktop["installed"] == true => w.desktop["running"] = json!(true),
                "takeover" if !shared => w.desktop["controller"] = json!("human"),
                "handback" if !shared => w.desktop["controller"] = json!("agent"),
                "status" if w.desktop["installing"] == true => {
                    if w.install_looks == 0 {
                        w.desktop["installing"] = json!(false);
                        w.desktop["installed"] = json!(true);
                    }
                    w.install_looks = w.install_looks.saturating_sub(1);
                }
                _ => {}
            }
            Reply::json(200, w.desktop.clone())
        }
        ("POST", "/desktop/stream") if w.workspace_key => denied(),
        ("DELETE", "/desktop/stream") if w.workspace_key => denied(),
        ("POST", "/desktop/stream") => Reply::json(200, json!({ "url": format!("https://dashboard.instabox.sh/desktop/m_1#token={LINK_TOKEN}"), "expiresAt": "2026-12-29T19:00:00Z" })),
        ("DELETE", "/desktop/stream") => Reply::json(204, Value::Null),
        ("POST", "/exec") => exec(&mut w, req),
        _ => Reply::error(404, "not_found", "route not found"),
    }
}

fn sandbox(os: &str, desktop: Value) -> (MockApi, Plugin, Shared) {
    let world: Shared = Arc::new(Mutex::new(World { os: os.into(), desktop, ..World::default() }));
    let shared = world.clone();
    let mock = MockApi::start(move |req| handle(&shared, req));
    let plugin = Plugin::new(BIN).env("INSTABOX_API_URL", &mock.url).env("PILL_SANDBOX_INSTABOX_POLL_MS", "10").secret("INSTABOX_API_KEY", KEY).never_print_on_failure(LINK_TOKEN);
    (mock, plugin, world)
}

fn vm(os: &str) -> Value {
    json!({ "installed": true, "installing": false, "running": true, "failed": false, "kind": "vm", "os": os, "controller": "human", "yours": true, "agentPausable": false })
}

fn act(plugin: &Plugin, os: &str, asked: Value) -> Out {
    plugin.run_with(&["screen-action", "--", "m_1", "--os", os], Some(asked.to_string().as_bytes()), &[])
}

/// The tool calls the computer-use server got, in order.
fn called(mock: &MockApi) -> Vec<(String, Value)> {
    let calls = mock.seen().into_iter().filter(|r| r.body["cmd"] == "instabox-computer-use mcp");
    calls.filter_map(|r| serde_json::from_str::<Value>(r.body["stdin"].as_str()?.lines().last()?).ok()).map(|m| (m["params"]["name"].as_str().unwrap_or("tools/list").to_owned(), m["params"]["arguments"].clone())).collect()
}

/// The lines run through `sh`, in order.
fn lines(mock: &MockApi) -> Vec<String> {
    mock.seen().into_iter().filter_map(|r| r.body["argv"][2].as_str().map(str::to_owned)).collect()
}

fn asked_of_desktop(mock: &MockApi) -> Vec<Value> {
    mock.seen().into_iter().filter(|r| r.path().ends_with("/desktop")).map(|r| r.body).collect()
}

#[test]
fn a_linux_screen_is_installed_then_started() {
    let bare = json!({ "installed": false, "installing": false, "running": false, "failed": false, "agentPausable": true });
    let (mock, plugin, world) = sandbox("linux", bare);
    world.lock().unwrap().install_looks = 2;
    let out = plugin.run(&["screen-start", "--", "m_1", "--os", "linux", "--width", "9999", "--height", "10"]);
    assert_eq!(out.code, 0, "{}", out.stdout);
    let started: ScreenStartAnswer = serde_json::from_value(out.json).unwrap();
    assert_eq!((started.kind.as_str(), started.os.as_str(), started.controller.as_str(), started.agent_pausable), ("x11", "linux", "agent", true));
    assert_eq!((started.width, started.height), (Some(1440), Some(900)), "as it is, not as it was asked");
    let asked = asked_of_desktop(&mock);
    let actions: Vec<&str> = asked.iter().map(|b| b["action"].as_str().unwrap()).collect();
    assert_eq!(actions, ["status", "install", "status", "status", "status", "start"]);
    assert_eq!(asked.last().unwrap(), &json!({ "action": "start", "width": 2560, "height": 600 }), "held to what instabox.sh takes");
    // One that runs is left as it is.
    mock.forget();
    assert_eq!(plugin.run(&["screen-start", "--", "m_1"]).code, 0);
    assert_eq!(asked_of_desktop(&mock), [json!({ "action": "status" })]);
    // An install that fails says why, and never waits its time out.
    world.lock().unwrap().desktop = json!({ "installed": false, "installing": false, "running": false, "failed": true, "agentPausable": true, "log": "E: no space left on device" });
    mock.forget();
    world.lock().unwrap().install_looks = 0;
    assert_eq!(plugin.run(&["screen-start", "--", "m_1", "--os", "linux"]).code, 0, "one that failed before is tried again");
}

#[test]
fn a_failed_install_and_a_phone_that_never_boots_are_told() {
    let mock = MockApi::start(|_| Reply::json(200, json!({ "installed": false, "installing": false, "running": false, "failed": true, "agentPausable": true, "log": "E: no space left on device" })));
    let plugin = Plugin::new(BIN).env("INSTABOX_API_URL", &mock.url).env("PILL_SANDBOX_INSTABOX_POLL_MS", "10").secret("INSTABOX_API_KEY", KEY);
    let out = plugin.run(&["screen-start", "--", "m_1", "--os", "linux"]);
    assert_eq!((out.code, out.error_code()), (1, Some("screen_failed")), "{}", out.stdout);
    assert!(out.stdout.contains("no space left on device"));
    let (_mock, plugin, world) = sandbox("android", x11(true, "agent"));
    world.lock().unwrap().boot_looks = u32::MAX;
    let out = plugin.env("PILL_SANDBOX_INSTABOX_SCREEN_WAIT_MS", "1300").run(&["screen-start", "--", "m_1", "--os", "android"]);
    assert_eq!(out.error_code(), Some("timeout"), "{}", out.stdout);
}

/// A phone's screen: booted first, its desktop upright and filled by it,
/// unless a size is asked.
#[test]
fn an_android_screen_is_upright_once_its_phone_boots() {
    let mut host = x11(false, "agent");
    host["os"] = json!("linux");
    let (mock, plugin, world) = sandbox("android", host);
    world.lock().unwrap().boot_looks = 2;
    // `--os` left out: as the sandbox's own metadata has it.
    let out = plugin.run(&["screen-start", "--", "m_1"]);
    assert_eq!(out.json, json!({ "running": true, "kind": "android", "os": "android", "controller": "agent", "agent_pausable": true, "width": 800, "height": 1422 }), "{}", out.stdout);
    assert_eq!(asked_of_desktop(&mock).last().unwrap(), &json!({ "action": "start", "width": 800, "height": 1422 }));
    let filled = lines(&mock).pop().unwrap();
    assert!(filled.starts_with("export DISPLAY=:1; ") && filled.contains("_MOTIF_WM_HINTS") && filled.contains("windowsize \"$w\" 100% 100%"), "{filled}");
    world.lock().unwrap().desktop = x11(false, "agent");
    assert_eq!(plugin.run(&["screen-start", "--os", "android", "--width", "1280", "--height", "800", "--", "m_1"]).code, 0);
    assert_eq!(asked_of_desktop(&mock).last().unwrap(), &json!({ "action": "start", "width": 1280, "height": 800 }));
}

/// A Windows or Mac sandbox's own screen always runs, and instabox.sh says
/// a person drives it whoever does: never pill's `human`, never in the way
/// of an action.
#[test]
fn a_windows_or_mac_screen_is_there_and_never_held_from_the_agent() {
    for os in ["windows", "macos"] {
        let (mock, plugin, _world) = sandbox(os, vm(os));
        let out = plugin.run(&["screen-start", "--", "m_1", "--os", os]);
        assert_eq!(out.json, json!({ "running": true, "kind": "vm", "os": os, "controller": "agent", "agent_pausable": false, "width": 1024, "height": 768 }), "{}", out.stdout);
        assert_eq!(asked_of_desktop(&mock), [json!({ "action": "status" })], "nothing to install or start");
        let taken = plugin.run(&["screen-takeover", "--mode", "human", "--", "m_1"]);
        assert_eq!(taken.json, json!({ "controller": "agent", "agent_pausable": false }), "said as it is: no agent is held back there");
        mock.forget();
        let out = act(&plugin, os, json!({ "action": "click", "x": 5, "y": 6 }));
        assert_eq!((out.json["ok"].as_bool(), out.json.get("controller")), (Some(true), None), "{}", out.stdout);
        assert_eq!(called(&mock), [("click".to_owned(), json!({ "x": 5, "y": 6, "scope": "desktop" }))]);
        assert!(asked_of_desktop(&mock).is_empty(), "no turn to ask about");
    }
}

#[test]
fn a_screenshot_past_1_mib_comes_back_whole() {
    let (mock, plugin, _world) = sandbox("linux", x11(true, "agent"));
    let out = act(&plugin, "linux", json!({ "action": "screenshot" }));
    assert_eq!(out.code, 0, "{}", out.stdout);
    let shot: ScreenActionAnswer = serde_json::from_value(out.json).unwrap();
    assert_eq!(shot.image_base64, Some(png(1280, 1_500_000)));
    assert_eq!((shot.ok, shot.image_mime.as_deref(), shot.width, shot.height, shot.controller.as_deref()), (true, Some("image/png"), Some(1280), Some(800), Some("agent")));
    assert_eq!(shot.structured, Some(json!({ "platform": "linux" })));
    let exec = mock.seen().into_iter().find(|r| r.path().ends_with("/exec")).unwrap();
    assert!((1..=600).contains(&exec.body["timeoutSeconds"].as_u64().unwrap()), "{}", exec.body);
    // One whose output stopped, or that ran out of time, is an error, never half a picture.
    let (_mock, plugin, world) = sandbox("linux", x11(true, "agent"));
    for (body, code) in [
        ("event: stdout\ndata: {\"data\":\"iVBOR\"}\n\n", "network"),
        ("event: stdout\ndata: {\"data\":\"x\"}\n\nevent: error\ndata: {\"error\":{\"code\":\"host_unavailable\",\"message\":\"lost\"}}\n\n", "network"),
        ("event: exit\ndata: {\"exitCode\":124,\"timedOut\":true}\n\n", "timeout"),
        ("event: exit\ndata: {}\n\n", "bad_answer"),
    ] {
        world.lock().unwrap().exec = Some(Reply::events(body));
        assert_eq!(act(&plugin, "linux", json!({ "action": "screenshot" })).error_code(), Some(code), "{body}");
        // What acts may have been done by then: a code of its own, so it is never asked again as it is.
        for asked in [json!({ "action": "click", "x": 1, "y": 2 }), json!({ "action": "type", "text": "x" }), json!({ "action": "open_url", "url": "https://a.example" })] {
            let out = act(&plugin, "linux", asked.clone());
            assert_eq!(out.error_code(), Some("action_uncertain"), "{asked}: {body}: {}", out.stdout);
            assert!(out.stdout.contains("may or may not have been done"), "{}", out.stdout);
        }
    }
    // So is one whose answer never came, or was a gateway's; one refused before it ran is not.
    for (reply, looked, acted) in [
        (Reply::fault(Fault::Close), "network", "action_uncertain"),
        (Reply::raw(502, "bad gateway"), "http_502", "action_uncertain"),
        (Reply::error(403, "missing_scope", "no"), "unauthorized", "unauthorized"),
        (Reply::error(400, "unknown_field", "no"), "unknown_field", "unknown_field"),
    ] {
        world.lock().unwrap().exec = Some(reply);
        assert_eq!(act(&plugin, "linux", json!({ "action": "screenshot" })).error_code(), Some(looked));
        let out = act(&plugin, "linux", json!({ "action": "click", "x": 1, "y": 2 }));
        assert_eq!(out.error_code(), Some(acted), "{}", out.stdout);
    }
    // A server that does not stream answers all of it at once.
    let answer = json!({ "jsonrpc": "2.0", "id": 2, "result": { "content": [{ "type": "text", "text": "2 windows" }] } });
    world.lock().unwrap().exec = Some(Reply::json(200, json!({ "exitCode": 0, "stdout": format!("{answer}\n"), "stderr": "" })));
    assert_eq!(act(&plugin, "linux", json!({ "action": "list_windows" })).json["text"], "2 windows");
}

#[test]
fn each_action_is_the_server_s_own_tool() {
    let (mock, plugin, _world) = sandbox("linux", x11(true, "agent"));
    for (asked, tool) in [
        (json!({ "action": "double_click", "x": 1, "y": 2 }), "click"),
        (json!({ "action": "move", "x": 1, "y": 2 }), "hover"),
        (json!({ "action": "drag", "x": 1, "y": 2, "x2": 3, "y2": 4 }), "drag"),
        (json!({ "action": "scroll", "direction": "down", "x": 1, "y": 2 }), "scroll"),
        (json!({ "action": "type", "text": "hi 'there' \u{e9}" }), "type_text"),
        (json!({ "action": "key", "key": "ctrl+l" }), "press_key"),
        (json!({ "action": "launch_app", "app": "xterm" }), "launch_app"),
        (json!({ "action": "mcp_tool", "tool": "health_report", "arguments": { "full": true } }), "health_report"),
    ] {
        mock.forget();
        let out = act(&plugin, "linux", asked.clone());
        assert_eq!((out.code, out.json["ok"].as_bool()), (0, Some(true)), "{asked}: {}", out.stdout);
        let calls = called(&mock);
        assert_eq!(calls.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(), [tool], "{asked}: asked once");
        assert!(out.json["text"].as_str().unwrap().contains(&calls[0].1.to_string()), "{asked}: {}", out.stdout);
    }
    // The front window's tree, or the one named, with no picture of it.
    mock.forget();
    let tree = act(&plugin, "linux", json!({ "action": "accessibility_tree" }));
    assert_eq!(called(&mock)[1], ("get_window_state".to_owned(), json!({ "pid": 8, "window_id": 80, "include_screenshot": false })), "{}", tree.stdout);
    mock.forget();
    act(&plugin, "linux", json!({ "action": "accessibility_tree", "app": "files" }));
    assert_eq!(called(&mock)[1].1["pid"], 7);
    mock.forget();
    act(&plugin, "linux", json!({ "action": "accessibility_tree", "arguments": { "pid": 5, "query": "Save" } }));
    assert_eq!(called(&mock), [("get_window_state".to_owned(), json!({ "pid": 5, "query": "Save", "include_screenshot": false }))]);
    // A tool that failed is told, not an error of the plugin's.
    let missed = act(&plugin, "linux", json!({ "action": "click", "x": 999, "y": 2 }));
    assert_eq!((missed.code, missed.json["ok"].as_bool(), missed.json["text"].as_str()), (0, Some(false), Some("off the screen")));
    // Arguments it does not take, with no other form left: what it said of them.
    let refused = act(&plugin, "linux", json!({ "action": "scroll", "direction": "up", "amount": 77 }));
    assert_eq!((refused.code, refused.json["ok"].as_bool(), refused.json["text"].as_str()), (0, Some(false), Some("scroll: amount is at most 50")), "{}", refused.stdout);
    // One no version has: what there is, is said.
    let none = act(&plugin, "linux", json!({ "action": "mcp_tool", "tool": "fly" }));
    assert_eq!((none.code, none.error_code()), (3, Some("unsupported")), "{}", none.stdout);
    assert!(none.stdout.contains("it lists apps, computer"), "{}", none.stdout);
}

/// An older server's own names are asked only once the new ones were
/// refused unheard, so nothing is done twice.
#[test]
fn an_older_server_is_asked_by_its_own_names() {
    let (mock, plugin, world) = sandbox("linux", x11(true, "agent"));
    for server in [Server::Older, Server::Wordy] {
        world.lock().unwrap().server = server;
        asked_by_older_names(&mock, &plugin);
    }
}

fn asked_by_older_names(mock: &MockApi, plugin: &Plugin) {
    for (asked, tools) in [(json!({ "action": "double_click", "x": 1, "y": 2 }), ["click", "double_click"]), (json!({ "action": "move", "x": 1, "y": 2 }), ["hover", "move_cursor"]), (json!({ "action": "key", "key": "ctrl+l" }), ["press_key", "hotkey"])] {
        mock.forget();
        let out = act(plugin, "linux", asked.clone());
        assert_eq!(out.json["ok"], true, "{asked}: {}", out.stdout);
        assert_eq!(called(mock).iter().map(|c| c.0.clone()).collect::<Vec<_>>(), tools, "{asked}");
    }
}

#[test]
fn linux_with_no_server_is_driven_by_x11_and_others_are_not() {
    let (mock, plugin, world) = sandbox("linux", x11(true, "agent"));
    world.lock().unwrap().server = Server::None;
    let shot = act(&plugin, "linux", json!({ "action": "screenshot" }));
    assert_eq!((shot.json["ok"].as_bool(), shot.json["width"].as_u64()), (Some(true), Some(1440)), "{}", shot.stdout);
    let click = act(&plugin, "linux", json!({ "action": "right_click", "x": 3, "y": 4 }));
    assert_eq!(click.json["ok"], true, "{}", click.stdout);
    assert_eq!(lines(&mock).pop().unwrap(), "export DISPLAY=:1; xdotool mousemove 3 4 click 3");
    let typed = act(&plugin, "linux", json!({ "action": "type", "text": "$(id)" }));
    assert!(typed.json["text"].as_str().unwrap().ends_with("--file -$(id)"), "typed from stdin, never in the line: {}", typed.stdout);
    let open = act(&plugin, "linux", json!({ "action": "open_url", "url": "https://example.com/?a=1&b='x'" }));
    assert_eq!(open.code, 0, "{}", open.stdout);
    assert!(lines(&mock).pop().unwrap().contains(r"'https://example.com/?a=1&b='\''x'\'''"));
    assert_eq!(act(&plugin, "linux", json!({ "action": "accessibility_tree" })).error_code(), Some("unsupported"));
    // A server that ended without answering may have done it: looked at again another way, never done again.
    world.lock().unwrap().server = Server::Silent;
    mock.forget();
    let out = act(&plugin, "linux", json!({ "action": "click", "x": 3, "y": 4 }));
    assert_eq!(out.error_code(), Some("action_uncertain"), "{}", out.stdout);
    assert!(out.stdout.contains("may or may not") && lines(&mock).is_empty(), "{:?}", lines(&mock));
    assert_eq!(act(&plugin, "linux", json!({ "action": "screenshot" })).json["ok"], true);
    // No X11 on Windows or a Mac to fall back on.
    let (_mock, plugin, world) = sandbox("windows", vm("windows"));
    world.lock().unwrap().server = Server::None;
    assert_eq!(act(&plugin, "windows", json!({ "action": "screenshot" })).error_code(), Some("unsupported"));
}

#[test]
fn a_mac_opens_an_address_its_server_does_not() {
    let (mock, plugin, _world) = sandbox("macos", vm("macos"));
    let out = act(&plugin, "macos", json!({ "action": "open_url", "url": "https://example.com/a b".replace(' ', "") }));
    assert_eq!(out.json["ok"], true, "{}", out.stdout);
    assert_eq!(lines(&mock), ["open https://example.com/ab"]);
}

/// While a person drives a Linux desktop, or the one a phone is shown on,
/// only looking goes on, and nothing reaches the sandbox.
#[test]
fn a_person_at_the_screen_is_never_typed_over() {
    let (mock, plugin, _world) = sandbox("linux", x11(true, "agent"));
    let taken = plugin.run(&["screen-takeover", "--", "m_1", "--mode", "human"]);
    assert_eq!(taken.json, json!({ "controller": "human", "agent_pausable": true }), "{}", taken.stdout);
    for asked in [json!({ "action": "click", "x": 1, "y": 2 }), json!({ "action": "type", "text": "x" }), json!({ "action": "open_url", "url": "https://a.example" }), json!({ "action": "mcp_tool", "tool": "kill_app", "arguments": { "pid": 1 } })] {
        mock.forget();
        let out = act(&plugin, "linux", asked.clone());
        assert_eq!((out.code, &out.json["ok"], &out.json["human_in_control"], &out.json["controller"]), (0, &json!(false), &json!(true), &json!("human")), "{asked}: {}", out.stdout);
        assert!(out.json["text"].as_str().unwrap().starts_with("A person is currently controlling the desktop"));
        assert!(!mock.seen().iter().any(|r| r.path().ends_with("/exec")), "{asked}");
    }
    for asked in [json!({ "action": "screenshot" }), json!({ "action": "list_windows" }), json!({ "action": "accessibility_tree" }), json!({ "action": "mcp_tool", "tool": "health_report" })] {
        let out = act(&plugin, "linux", asked.clone());
        assert_eq!((&out.json["ok"], &out.json["controller"], out.json.get("human_in_control")), (&json!(true), &json!("human"), None), "{asked}: {}", out.stdout);
    }
    assert_eq!(plugin.run(&["screen-takeover", "--mode", "agent", "--", "m_1"]).json["controller"], "agent");
    assert_eq!(act(&plugin, "linux", json!({ "action": "click", "x": 1, "y": 2 })).json["ok"], true);
    let (_mock, plugin, _world) = sandbox("android", x11(true, "human"));
    assert_eq!(act(&plugin, "android", json!({ "action": "click", "x": 1, "y": 2 })).json["human_in_control"], true);
    // Who drives it is not said, or in no word known: nobody's turn, though it is still looked at.
    for (os, unsaid) in [("linux", Value::Null), ("linux", json!("")), ("linux", json!("robot")), ("android", Value::Null)] {
        let mut desktop = x11(true, "agent");
        desktop["controller"] = unsaid.clone();
        let (mock, plugin, _world) = sandbox(os, desktop);
        let out = act(&plugin, os, json!({ "action": "click", "x": 1, "y": 2 }));
        assert_eq!(out.error_code(), Some("screen_failed"), "{os} {unsaid}: {}", out.stdout);
        assert!(!mock.seen().iter().any(|r| r.path().ends_with("/exec")), "{os} {unsaid}");
        let shot = act(&plugin, os, json!({ "action": "screenshot" }));
        assert_eq!((&shot.json["ok"], shot.json.get("controller")), (&json!(true), None), "{os} {unsaid}: {}", shot.error_code().unwrap_or_default());
    }
    // Who drives it cannot be read: not the agent's turn.
    let (mock, plugin, _world) = sandbox("linux", x11(true, "agent"));
    mock.always(Reply::error(403, "missing_scope", "no"));
    assert!(act(&plugin, "linux", json!({ "action": "click", "x": 1, "y": 2 })).code != 0);
}

#[test]
fn control_that_cannot_change_hands_is_told() {
    let mut stuck = x11(true, "agent");
    stuck["controlError"] = json!("/run/user/1000 is read-only");
    let (_mock, plugin, _world) = sandbox("linux", stuck);
    let out = plugin.run(&["screen-takeover", "--mode", "human", "--", "m_1"]);
    assert_eq!(out.error_code(), Some("screen_failed"), "{}", out.stdout);
    let out = plugin.run(&["screen-takeover", "--", "m_1"]);
    assert_eq!((out.code, out.error_code()), (2, Some("bad_args")));
    assert_eq!(plugin.run(&["screen-takeover", "--mode", "robot", "--", "m_1"]).error_code(), Some("invalid_input"));
}

#[test]
fn a_screen_that_does_not_run_or_takes_no_actions_says_so() {
    let (mock, plugin, world) = sandbox("linux", x11(false, "agent"));
    assert_eq!(act(&plugin, "linux", json!({ "action": "screenshot" })).error_code(), Some("screen_not_running"));
    let (phone, driven, _world) = sandbox("android", x11(false, "agent"));
    assert_eq!(act(&driven, "android", json!({ "action": "click", "x": 1, "y": 2 })).error_code(), Some("screen_not_running"));
    assert!(lines(&phone).is_empty(), "a phone nobody can see is not touched");
    world.lock().unwrap().desktop = json!({ "installed": true, "running": true, "kind": "wayland", "agentPausable": false });
    assert_eq!(act(&plugin, "linux", json!({ "action": "screenshot" })).error_code(), Some("unsupported"));
    assert_eq!(plugin.run(&["screen-start", "--", "m_1", "--os", "linux"]).json, json!({ "running": true, "kind": "wayland", "os": "linux", "controller": "agent", "agent_pausable": false }), "its size is not known, so not said");
    mock.forget();
    for bad in [&b"{"[..], b"[]", b"{\"action\":\"click\"}", b"{\"action\":\"type\",\"text\":7}"] {
        let out = plugin.run_with(&["screen-action", "--", "m_1"], Some(bad), &[]);
        assert_eq!((out.code, out.error_code()), (2, Some("invalid_input")), "{}", out.stdout);
    }
    assert_eq!(plugin.run(&["screen-action", "--", "m_1"]).error_code(), Some("bad_args"), "nothing on stdin");
    assert_eq!(plugin.run(&["screen-dance", "--", "m_1"]).error_code(), Some("unknown_command"));
    assert!(mock.seen().is_empty(), "refused before anything is sent");
}

#[test]
fn a_phone_is_driven_by_adb() {
    let (mock, plugin, _world) = sandbox("android", x11(true, "agent"));
    let shot = act(&plugin, "android", json!({ "action": "screenshot" }));
    assert_eq!((&shot.json["ok"], &shot.json["width"], &shot.json["image_base64"]), (&json!(true), &json!(720), &json!(png(720, 1_200_000))));
    for (asked, line) in [
        (json!({ "action": "click", "x": 360, "y": 640 }), "adb shell 'input tap 360 640'"),
        (json!({ "action": "swipe", "x": 1, "y": 2, "x2": 3, "y2": 4, "duration_ms": 250 }), "adb shell 'input swipe 1 2 3 4 250'"),
        (json!({ "action": "key", "key": "back" }), "adb shell 'input keyevent KEYCODE_BACK'"),
        (json!({ "action": "type", "text": "hi you" }), "adb shell 'input text hi%syou'"),
        (json!({ "action": "launch_app", "app": "com.android.settings" }), "adb shell 'monkey -p com.android.settings -c android.intent.category.LAUNCHER 1'"),
        (json!({ "action": "open_url", "url": "https://example.com" }), "adb shell 'am start -a android.intent.action.VIEW -d https://example.com'"),
    ] {
        let out = act(&plugin, "android", asked.clone());
        assert_eq!(out.json, json!({ "ok": true, "controller": "agent" }), "{asked}: {}", out.stdout);
        assert_eq!(lines(&mock).pop().as_deref(), Some(line));
    }
    let tree = act(&plugin, "android", json!({ "action": "accessibility_tree" }));
    assert_eq!(tree.json["text"], "<?xml version='1.0'?><hierarchy><node text=\"Settings\"/></hierarchy>");
    mock.forget();
    for (asked, code) in [(json!({ "action": "launch_app", "app": "x; reboot" }), "invalid_input"), (json!({ "action": "open_url", "url": "intent://x" }), "invalid_input"), (json!({ "action": "mcp_tool", "tool": "click" }), "unsupported")] {
        assert_eq!(act(&plugin, "android", asked.clone()).error_code(), Some(code), "{asked}");
    }
    assert_eq!(act(&plugin, "android", json!({ "action": "move", "x": 1, "y": 1 })).json["ok"], false);
    assert!(lines(&mock).is_empty(), "none of them reached the phone");
}

/// One that idled is woken once and asked again; one that is not, or does
/// not stay awake, is told at once, never waited on until the time is up.
#[test]
fn a_sandbox_that_idled_is_woken_once() {
    let woken = |mock: &MockApi| mock.seen().iter().filter(|r| r.path().ends_with("/wake")).count();
    let click = json!({ "action": "click", "x": 1, "y": 2 });
    let nap = |world: &Shared, asleep: Asleep| world.lock().unwrap().asleep = asleep;
    // On a desktop's own call, and on a command's where none is asked first.
    for (os, desktop) in [("linux", x11(true, "agent")), ("android", x11(true, "agent")), ("windows", vm("windows"))] {
        for busy in [0, 2] {
            let (mock, plugin, world) = sandbox(os, desktop.clone());
            nap(&world, Asleep::Idle { busy });
            let out = act(&plugin, os, click.clone());
            assert_eq!(out.json["ok"], true, "{os}: {}", out.stdout);
            assert_eq!(woken(&mock), 1 + busy as usize, "{os}: once, after what held it");
            nap(&world, Asleep::Idle { busy });
            let started = plugin.run(&["screen-start", "--", "m_1", "--os", os]);
            assert_eq!(started.json["running"], true, "{os}: {}", started.stdout);
        }
        for (asleep, wakes) in [(Asleep::Stopped, 1), (Asleep::Stuck, 1)] {
            let (mock, plugin, world) = sandbox(os, desktop.clone());
            nap(&world, asleep);
            let started = std::time::Instant::now();
            for args in [&["screen-start", "--", "m_1", "--os", os][..], &["screen-takeover", "--", "m_1", "--mode", "human"]] {
                mock.forget();
                let out = plugin.run(args);
                assert_eq!(out.error_code(), Some("machine_not_running"), "{os} {asleep:?} {args:?}: {}", out.stdout);
                assert_eq!(woken(&mock), wakes, "{os} {asleep:?} {args:?}");
            }
            mock.forget();
            let out = act(&plugin, os, click.clone());
            assert_eq!(out.error_code(), Some("machine_not_running"), "{os} {asleep:?}: {}", out.stdout);
            assert_eq!(woken(&mock), wakes, "{os} {asleep:?}");
            assert!(started.elapsed() < std::time::Duration::from_secs(15), "{os} {asleep:?}: told at once");
        }
    }
}

/// The key, cut across where a message is: no part of it is ever said.
#[test]
fn no_part_of_a_key_is_left_where_a_message_is_cut() {
    let (_mock, plugin, world) = sandbox("linux", x11(true, "agent"));
    let part = &KEY[KEY.len() - 9..];
    // Its last nine characters are the first of what is kept.
    let tail = |kept: usize| format!("{KEY}{}", "x".repeat(kept - 9));
    let head = |kept: usize| format!("{}{KEY}", "x".repeat(kept - 9));
    let message = |code: &str, message: String| Reply::events(&format!("event: error\ndata: {}\n\n", json!({ "error": { "code": code, "message": message } })));
    for exec in [streamed("", &tail(500), 1), message("lost", head(300)), streamed(&json!({ "id": 2, "error": { "code": -32000, "message": head(500) } }).to_string(), "", 0)] {
        world.lock().unwrap().exec = Some(exec);
        for asked in [json!({ "action": "click", "x": 1, "y": 2 }), json!({ "action": "open_url", "url": "https://a.example" })] {
            let out = act(&plugin, "linux", asked.clone());
            assert!(out.stdout.contains("xxxx") && !out.stdout.contains(part) && !out.stdout.contains(&KEY[..9]), "{asked}: {}", out.stdout);
        }
    }
    let mut stuck = x11(true, "agent");
    stuck["controlError"] = json!(tail(400));
    world.lock().unwrap().desktop = stuck;
    let out = plugin.run(&["screen-takeover", "--mode", "human", "--", "m_1"]);
    assert!(out.error_code() == Some("screen_failed") && !out.stdout.contains(part), "{}", out.stdout);
}

#[test]
fn a_viewer_s_link_is_made_and_revoked_or_left_to_vnc() {
    let (mock, plugin, world) = sandbox("linux", x11(true, "agent"));
    let out = plugin.run(&["screen-stream", "--", "m_1", "--view-only", "--ttl", "5"]);
    assert_eq!(out.json, json!({ "url": format!("https://dashboard.instabox.sh/desktop/m_1#token={LINK_TOKEN}"), "expires_at": "2026-12-29T19:00:00Z", "view_only": true }), "{}", out.stdout);
    assert_eq!(mock.seen().pop().unwrap().body, json!({ "viewOnly": true, "ttlSeconds": 60 }));
    assert_eq!(plugin.run(&["screen-stream", "--", "m_1"]).json["view_only"], false);
    assert_eq!(mock.seen().pop().unwrap().body, json!({ "viewOnly": false, "ttlSeconds": 3600 }));
    assert_eq!(plugin.run(&["screen-stream-revoke", "--", "m_1"]).json, json!({ "revoked": true }));
    assert_eq!(plugin.run(&["screen-stop", "--", "m_1"]).json, json!({ "stopped": true }));
    assert_eq!(mock.seen().iter().filter(|r| r.method == "DELETE" && r.path().ends_with("/desktop/stream")).count(), 2);
    // A workspace's key makes none: `unsupported`, so the hub goes to VNC, which that key opens.
    world.lock().unwrap().workspace_key = true;
    for args in [["screen-stream", "--", "m_1"], ["screen-stream-revoke", "--", "m_1"]] {
        let out = plugin.run(&args);
        assert_eq!((out.code, out.error_code()), (3, Some("unsupported")), "{args:?}: {}", out.stdout);
    }
    assert_eq!(plugin.run(&["screen-stop", "--", "m_1"]).json, json!({ "stopped": true }), "none to end");
    // Any other refusal of the key is the key's: VNC would be refused too.
    mock.always(Reply::error(403, "missing_scope", "this API key lacks machines:write"));
    assert_eq!(plugin.run(&["screen-stream", "--", "m_1"]).error_code(), Some("unauthorized"));
    assert_eq!(plugin.run(&["screen-stop", "--", "m_1"]).error_code(), Some("unauthorized"));
    mock.always(Reply::json(200, json!({ "url": format!("http://x/#{LINK_TOKEN}") })));
    assert_eq!(plugin.run(&["screen-stream", "--", "m_1"]).error_code(), Some("bad_answer"));
}

/// The hub drops any answer that holds the key it gave (the runner here
/// does too): the socket's key is named by its header alone.
#[test]
fn a_screen_s_vnc_names_its_key_and_never_says_it() {
    let (mock, plugin, _world) = sandbox("linux", x11(true, "agent"));
    let out = plugin.run(&["screen-vnc", "--", "m_1"]);
    assert_eq!(out.code, 0, "{}", out.stdout);
    let vnc: ScreenVncAnswer = serde_json::from_value(out.json).unwrap();
    assert_eq!(vnc.ws_url, format!("{}/v1/machines/m_1/vnc", mock.url.replace("http://", "ws://")));
    assert_eq!((vnc.credential_header.as_deref(), vnc.credential_prefix, vnc.headers.len(), vnc.subprotocols.len()), (Some("X-API-Key"), None, 0, 0));
    assert!(mock.seen().is_empty(), "nothing to ask");
    let keyless = Plugin::new(BIN).run(&["screen-vnc", "--", "m_1"]);
    assert_eq!(keyless.error_code(), Some("no_credential"));
}

#[test]
fn screens_pass_the_sdk_conformance_checks() {
    let (mock, plugin, _world) = sandbox("linux", x11(true, "agent"));
    conformance::ids_are_checked_first(&plugin, &mock, &["screen-start", "screen-stream", "screen-stream-revoke", "screen-vnc", "screen-takeover", "screen-action", "screen-stop"]);
    // It looks again through a moment's trouble: a short time keeps it quick.
    let quick = plugin.clone().env("PILL_SANDBOX_INSTABOX_SCREEN_WAIT_MS", "1500").env("PILL_SANDBOX_INSTABOX_DEADLINE_MS", "1500");
    for args in [&["screen-start", "--os", "linux", "--", "m_1"][..], &["screen-stream", "--", "m_1"], &["screen-takeover", "--mode", "human", "--", "m_1"]] {
        conformance::no_secret_is_echoed(&quick, &mock, args);
        conformance::refusals_are_json(&quick, &mock, args, true);
    }
    conformance::broken_answers_are_json(&quick, &mock, &["screen-stream", "--", "m_1"]);
    conformance::answers_within_its_time(&plugin, &mock, &["screen-start", "--os", "linux", "--", "m_1"], 5);
}
