//! What a computer-use call did, in a person's words, and the live frame
//! read out of a screenshot the driver gave.

use base64::Engine as _;
use pill_proto::cua::{CuaActionKind, PIP_MAX_BASE64};
use serde_json::Value;

/// The only kinds of live frame sent.
pub const PIP_MIME_TYPES: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];

/// The longest text of the agent's quoted in a summary.
const QUOTED_MOST: usize = 40;

fn text(args: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| args.get(*key).and_then(Value::as_str)).map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned)
}

fn number(args: &Value, key: &str) -> Option<f32> {
    args.get(key).and_then(Value::as_f64).map(|n| n as f32)
}

fn quoted(said: &str) -> String {
    let one_line: String = said.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cut: String = one_line.chars().take(QUOTED_MOST).collect();
    if one_line.chars().count() > QUOTED_MOST {
        cut.push('…');
    }
    format!("\"{cut}\"")
}

/// An app by the name people know it by: a bundle id (`com.apple.Safari`)
/// becomes its last part (`Safari`), a path its file's name without
/// `.app` or `.exe`. Never a bundle id, nor a path, in words a screen shows.
pub fn plain_app(said: &str) -> Option<String> {
    let said = said.trim().trim_end_matches(['/', '\\']);
    let file = said.rsplit(['/', '\\']).next().unwrap_or(said);
    let file = file.strip_suffix(".app").or_else(|| file.strip_suffix(".exe")).or_else(|| file.strip_suffix(".EXE")).unwrap_or(file);
    let parts: Vec<&str> = file.split('.').collect();
    let dotted = parts.len() >= 2 && !file.contains(char::is_whitespace) && parts.iter().all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    // A version (`1.2.3`) is no app's name; nor a vendor's prefix alone
    // (`com.apple`).
    if dotted && parts.iter().all(|part| part.chars().all(|c| c.is_ascii_digit())) {
        return None;
    }
    const TOP: [&str; 16] = ["com", "org", "net", "io", "dev", "app", "co", "me", "edu", "gov", "de", "uk", "us", "fr", "jp", "ch"];
    let vendor_first = dotted && TOP.contains(&parts[0].to_ascii_lowercase().as_str());
    if vendor_first && parts.len() == 2 {
        return None;
    }
    // `com.apple.Safari`: the app is its last part. `Node.js` stays.
    let reverse_dns = dotted && (parts.len() >= 3 || vendor_first);
    let name = if reverse_dns { parts[parts.len() - 1] } else { file };
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    // `finder` reads as `Finder`; `VSCode`, `iTerm2` stay as they are.
    let mut chars = name.chars();
    let first = chars.next()?;
    Some(if reverse_dns && first.is_ascii_lowercase() { first.to_ascii_uppercase().to_string() + chars.as_str() } else { name.to_owned() })
}

/// The app a call names, when it names one, by the name people know.
pub fn app_of(args: &Value) -> Option<String> {
    text(args, &["app_name", "app", "application", "bundle_id"]).and_then(|said| plain_app(&said))
}

/// The site a web address is on (`github.com`), never the rest of it: a
/// path or a query may carry what is not for a screen.
fn site_of(url: &str) -> Option<String> {
    let url = url.trim().to_ascii_lowercase();
    let rest = url.split_once("://").map_or(url.as_str(), |(_, rest)| rest);
    // A browser reads `\` as `/` in a web address: `evil.com\@github.com`
    // goes to evil.com, so it ends the host here too.
    let host = rest.split(['/', '\\', '?', '#']).next()?.rsplit('@').next()?;
    let host = host.split(':').next()?.trim();
    let host = host.strip_prefix("www.").unwrap_or(host);
    (!host.is_empty() && host.contains('.') && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')).then(|| host.to_owned())
}

/// A tool's name in plain words: the driver itself is never named by its
/// program (`cua-driver`), and the product is pill.dev.
fn plain_tool(tool: &str) -> String {
    let words = tool.trim().replace(['_', '-'], " ").to_ascii_lowercase();
    let words = words.trim_start_matches("cua driver ").trim_start_matches("cua ").replace("cua driver", "pill.dev");
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.is_empty() { "a tool".to_owned() } else { words }
}

/// Where a call acts, as the agent gave it.
pub fn coords_of(args: &Value) -> Option<(f32, f32)> {
    match (number(args, "x"), number(args, "y")) {
        (Some(x), Some(y)) => Some((x, y)),
        _ => match (number(args, "to_x"), number(args, "to_y")) {
            (Some(x), Some(y)) => Some((x, y)),
            _ => None,
        },
    }
}

/// A plain summary of a call of the driver's `tool` with `args`, as
/// `pill/docs/computer-use-ux-spec.md` §8 says: an app by the name people
/// know, never a bundle id, a path, raw coordinates, what was typed, or the
/// driver's program.
pub fn summary(tool: &str, kind: CuaActionKind, args: &Value) -> String {
    let app = app_of(args);
    let in_app = app.as_deref().map(|app| format!(" in {app}")).unwrap_or_default();
    // What was pressed, by its label: a click with none says where it was
    // by nothing at all, never by its pixels.
    let place = text(args, &["label", "element_label", "title", "element"]).map(|label| format!(" {}", quoted(&label))).unwrap_or_default();
    match kind {
        // A button pressed or let go alone is half a gesture, never a click.
        CuaActionKind::Click => match tool.trim().to_ascii_lowercase().as_str() {
            "mouse_button_down" => format!("Pressed the mouse button{in_app}"),
            "mouse_button_up" => format!("Released the mouse button{in_app}"),
            _ => format!("Clicked{place}{in_app}"),
        },
        CuaActionKind::DoubleClick => format!("Double-clicked{place}{in_app}"),
        CuaActionKind::RightClick => format!("Right-clicked{place}{in_app}"),
        CuaActionKind::Move => "Moved the cursor".to_owned(),
        CuaActionKind::Drag => format!("Dragged{in_app}"),
        // What was typed is never said: it may be a password or a key, and
        // the summary is kept in the thread and shown on screens.
        CuaActionKind::TypeText => match text(args, &["text", "value"]).map(|said| said.chars().count()) {
            Some(1) => format!("Typed 1 character{in_app}"),
            Some(count) => format!("Typed {count} characters{in_app}"),
            None => format!("Typed text{in_app}"),
        },
        CuaActionKind::Hotkey => match args.get("keys").and_then(Value::as_array) {
            Some(keys) => format!("Pressed {}{in_app}", keys.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("+")),
            None => match text(args, &["key", "keys", "combo"]) {
                Some(key) => format!("Pressed {key}{in_app}"),
                None => format!("Pressed a key{in_app}"),
            },
        },
        CuaActionKind::Scroll => match text(args, &["direction"]) {
            Some(direction) => format!("Scrolled {direction}{in_app}"),
            None => format!("Scrolled{in_app}"),
        },
        CuaActionKind::Screenshot => format!("Looked at the screen{in_app}"),
        CuaActionKind::Wait => format!("Checked the screen{in_app}"),
        CuaActionKind::FocusApp => match tool {
            "launch_app" => format!("Opened {}", app.as_deref().unwrap_or("an app")),
            "invoke_menu" => match args.get("path").and_then(Value::as_array) {
                Some(path) => format!("Chose {}{in_app}", path.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" › ")),
                None => format!("Chose a menu item{in_app}"),
            },
            "browser_navigate" | "navigate" => match text(args, &["url"]).and_then(|url| site_of(&url)) {
                Some(site) => format!("Opened {site}"),
                None => "Opened a link".to_owned(),
            },
            _ => format!("Brought {} forward", app.as_deref().unwrap_or("a window")),
        },
        CuaActionKind::Snapshot => format!("Read the window{in_app}"),
        // A batch says how much it ran, never what: its steps may type a
        // password, and a script's text is the agent's.
        CuaActionKind::Other => match tool.trim().to_ascii_lowercase().as_str() {
            "run_steps" => match args.get("steps").and_then(Value::as_array).map(Vec::len) {
                Some(1) => format!("Ran 1 step{in_app}"),
                Some(count) if count > 1 => format!("Ran {count} steps{in_app}"),
                _ => format!("Ran steps{in_app}"),
            },
            "run_script" => format!("Ran a script{in_app}"),
            _ => format!("Used {}", plain_tool(tool)),
        },
    }
}

/// Where a call says the agent works: one window (`pid`, `window_id`), or
/// the whole desktop. The live frames follow it (`CuaRuntime::take_frame`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Window { pid: u32, window_id: u32 },
    Desktop,
}

fn id_of(value: &Value, keys: &[&str]) -> Option<u32> {
    keys.iter().find_map(|key| value.get(*key).and_then(Value::as_u64)).and_then(|n| u32::try_from(n).ok())
}

/// The window or desktop one set of arguments (or one result's metadata)
/// names: `target: { kind }`, `scope: "desktop"`, or `pid` (`owner_pid`)
/// with `window_id`.
fn named(fields: &Value) -> Option<Target> {
    if !fields.is_object() {
        return None;
    }
    if let Some(target) = fields.get("target").filter(|target| target.is_object()) {
        match target.get("kind").and_then(Value::as_str) {
            Some("desktop") => return Some(Target::Desktop),
            Some("window") => {
                if let (Some(pid), Some(window_id)) = (id_of(target, &["pid", "owner_pid"]), id_of(target, &["window_id"])) {
                    return Some(Target::Window { pid, window_id });
                }
            }
            _ => {}
        }
    }
    if fields.get("scope").and_then(Value::as_str) == Some("desktop") {
        return Some(Target::Desktop);
    }
    match (id_of(fields, &["pid", "owner_pid"]), id_of(fields, &["window_id"])) {
        (Some(pid), Some(window_id)) => Some(Target::Window { pid, window_id }),
        _ => None,
    }
}

/// One step of `run_steps`, as its arguments: `{tool, args}`, `{tool,
/// ...fields}` or `{<tool>: args}`.
fn step_args(step: &Value) -> Option<&Value> {
    if let Some(args) = step.get("args").filter(|args| args.is_object()) {
        return Some(args);
    }
    if step.get("tool").is_some() {
        return Some(step);
    }
    step.as_object()?.iter().find(|(key, value)| !matches!(key.as_str(), "wait_for" | "expect" | "timeout_ms") && value.is_object()).map(|(_, args)| args)
}

/// Where a call of `tool` with `args` points the agent, read from its
/// arguments: none when it says nothing of a window or the desktop.
pub fn target_of_args(tool: &str, args: &Value) -> Option<Target> {
    if tool == "get_desktop_state" {
        return Some(Target::Desktop);
    }
    if tool == "run_steps" {
        // The last step that names a window or the desktop; else the
        // batch's own default window.
        let steps = args.get("steps").and_then(Value::as_array);
        if let Some(found) = steps.into_iter().flatten().rev().find_map(|step| step_args(step).and_then(named)) {
            return Some(found);
        }
    }
    named(args)
}

/// Where a successful result says the call worked: its top-level `pid`
/// (`owner_pid`) and `window_id`, or those of its `window` or `observe`.
pub fn target_of_result(result: &Value) -> Option<Target> {
    let structured = result.get("structuredContent").filter(|structured| structured.is_object())?;
    named(structured).or_else(|| ["window", "observe"].iter().find_map(|key| structured.get(*key).and_then(named)))
}

/// Where a call left the agent: what its result says, else what its
/// arguments say. A failed call says nothing.
pub fn target_of(tool: &str, args: &Value, result: &Value) -> Option<Target> {
    if result.get("isError").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    match target_of_args(tool, args) {
        Some(Target::Desktop) => Some(Target::Desktop),
        from_args => target_of_result(result).or(from_args),
    }
}

/// The app a successful result names (itself, its `window` or its
/// `observe`), by the name people know.
pub fn app_of_result(result: &Value) -> Option<String> {
    let structured = result.get("structuredContent")?;
    app_of(structured).or_else(|| ["window", "observe"].iter().find_map(|key| structured.get(*key).and_then(app_of)))
}

/// One live frame read out of a screenshot result.
#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
    pub data_base64: String,
}

/// The size a PNG says it is, from its header.
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

/// The size a JPEG says it is, from its first start-of-frame marker.
fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut at = 2;
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xFF {
            return None;
        }
        let marker = bytes[at + 1];
        // Fill bytes, and markers that stand alone.
        if marker == 0xFF {
            at += 1;
            continue;
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            at += 2;
            continue;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        let start_of_frame = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if start_of_frame {
            if at + 9 > bytes.len() {
                return None;
            }
            let height = u16::from_be_bytes([bytes[at + 5], bytes[at + 6]]) as u32;
            let width = u16::from_be_bytes([bytes[at + 7], bytes[at + 8]]) as u32;
            return (width > 0 && height > 0).then_some((width, height));
        }
        if marker == 0xDA || length < 2 {
            return None;
        }
        at += 2 + length;
    }
    None
}

/// The most of a JPEG decoded to find its size: its header segments (EXIF
/// and tables) come before the frame's.
const JPEG_HEAD_BASE64: usize = 96 * 1024;

/// The first picture in a tool's result, as a live frame: none when it is
/// missing, or bigger than [`PIP_MAX_BASE64`].
pub fn frame_of(result: &Value) -> Option<Frame> {
    let image = result.get("content")?.as_array()?.iter().find(|part| part.get("type").and_then(Value::as_str) == Some("image"))?;
    let data = image.get("data")?.as_str()?;
    if data.is_empty() || data.len() > PIP_MAX_BASE64 {
        return None;
    }
    let mime_type = image.get("mimeType").or_else(|| image.get("mime_type")).and_then(Value::as_str).unwrap_or("image/png").trim().to_ascii_lowercase();
    // A picture, never anything a screen would run or show as a page.
    if !PIP_MIME_TYPES.contains(&mime_type.as_str()) {
        return None;
    }
    // Only the header is decoded.
    let head = &data[..data.len().min(64)];
    let head = &head[..head.len() / 4 * 4];
    let bytes = base64::engine::general_purpose::STANDARD.decode(head).unwrap_or_default();
    let structured = result.get("structuredContent").cloned().unwrap_or(Value::Null);
    let said = |keys: &[&str]| keys.iter().find_map(|key| structured.get(*key).and_then(Value::as_u64)).map(|n| n as u32);
    // A JPEG's own header before what the result says: a window's result
    // may give the window's size in points, not the picture's.
    let jpeg = || {
        if mime_type != "image/jpeg" {
            return None;
        }
        let head = &data.as_bytes()[..data.len().min(JPEG_HEAD_BASE64)];
        let head = &head[..head.len() / 4 * 4];
        jpeg_size(&base64::engine::general_purpose::STANDARD.decode(head).ok()?)
    };
    let (width, height) = png_size(&bytes).or_else(jpeg).or_else(|| Some((said(&["screenshot_width", "width"])?, said(&["screenshot_height", "height"])?))).unwrap_or((0, 0));
    Some(Frame { mime_type, width, height, data_base64: data.to_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn calls_read_as_plain_words() {
        let click = json!({ "pid": 4, "x": 120.4, "y": 33, "app_name": "Safari" });
        assert_eq!(summary("click", CuaActionKind::Click, &click), "Clicked in Safari", "never its pixels");
        assert_eq!(summary("click", CuaActionKind::Click, &json!({ "label": "Save", "app": "Safari" })), "Clicked \"Save\" in Safari");
        let typed = summary("type_text", CuaActionKind::TypeText, &json!({ "text": "hunter2-secret", "app_name": "Safari" }));
        assert_eq!(typed, "Typed 14 characters in Safari");
        assert!(!typed.contains("hunter2"), "what was typed is never said");
        assert_eq!(summary("set_value", CuaActionKind::TypeText, &json!({ "value": "x" })), "Typed 1 character");
        assert_eq!(summary("type_text", CuaActionKind::TypeText, &json!({})), "Typed text");
        assert_eq!(summary("hotkey", CuaActionKind::Hotkey, &json!({ "keys": ["cmd", "s"] })), "Pressed cmd+s");
        assert_eq!(summary("launch_app", CuaActionKind::FocusApp, &json!({ "bundle_id": "com.apple.finder" })), "Opened Finder", "never a bundle id");
        assert_eq!(summary("invoke_menu", CuaActionKind::FocusApp, &json!({ "path": ["File", "Save"] })), "Chose File › Save");
        assert_eq!(summary("health_report", CuaActionKind::Other, &json!({})), "Used health report");
        assert_eq!(summary("cua_driver_status", CuaActionKind::Other, &json!({})), "Used status", "the driver is never named by its program");
        assert_eq!(summary("move_cursor", CuaActionKind::Move, &json!({ "x": 420, "y": 180 })), "Moved the cursor");
        assert_eq!(summary("drag", CuaActionKind::Drag, &json!({ "from_x": 1, "from_y": 2, "to_x": 3, "to_y": 4, "app": "/Applications/Photos.app" })), "Dragged in Photos");
        let down = json!({ "x": 5, "y": 6, "app_name": "Preview", "label": "Canvas" });
        assert_eq!(summary("mouse_button_down", CuaActionKind::of_tool("mouse_button_down"), &down), "Pressed the mouse button in Preview");
        assert_eq!(summary(" Mouse_Button_Up ", CuaActionKind::of_tool(" Mouse_Button_Up "), &json!({ "x": 7, "y": 8 })), "Released the mouse button");
        assert_eq!(summary("mouse_drag", CuaActionKind::of_tool("mouse_drag"), &json!({ "app_name": "Preview" })), "Dragged in Preview");
        assert_eq!(summary("parallel_mouse_drag", CuaActionKind::of_tool("parallel_mouse_drag"), &json!({ "drags": [] })), "Dragged");
        assert_eq!(summary("browser_navigate", CuaActionKind::FocusApp, &json!({ "url": "https://user:pw@www.GitHub.com/org/repo?token=s3cret" })), "Opened github.com");
        assert_eq!(summary("browser_navigate", CuaActionKind::FocusApp, &json!({ "url": "file:///etc/passwd" })), "Opened a link");
        assert_eq!(summary("click", CuaActionKind::Click, &json!({ "bundle_id": "com.microsoft.VSCode", "label": "Run" })), "Clicked \"Run\" in VSCode");
        assert_eq!(summary("type_text", CuaActionKind::TypeText, &json!({ "text": "ab", "app": "C:\\Windows\\notepad.exe" })), "Typed 2 characters in notepad");
        // No summary of any kind carries pixels, a bundle id or the driver.
        for (tool, args) in [("click", json!({ "x": 420, "y": 180, "bundle_id": "com.apple.Safari" })), ("scroll", json!({ "x": 1, "y": 2, "direction": "down" })), ("right_click", json!({ "x": 9, "y": 9 }))] {
            let said = summary(tool, CuaActionKind::of_tool(tool), &args);
            assert!(!said.contains('(') && !said.contains("com.") && !said.contains("cua-driver") && !said.contains("420"), "{said}");
        }
        assert_eq!(plain_app("com.apple.Safari").as_deref(), Some("Safari"));
        assert_eq!(plain_app("com.apple"), None, "a vendor's prefix is no app");
        assert_eq!(plain_app("1.2.3"), None, "a version is no app");
        assert_eq!(plain_app("Node.js").as_deref(), Some("Node.js"));
        assert_eq!(plain_app("com.figma").as_deref(), None);
        assert_eq!(summary("browser_navigate", CuaActionKind::FocusApp, &json!({ "url": "https://evil.com\\@github.com/x" })), "Opened evil.com", "where a browser really goes");
        assert_eq!(summary("browser_navigate", CuaActionKind::FocusApp, &json!({ "url": "HTTPS://WWW.Example.COM/a" })), "Opened example.com");
        assert_eq!(plain_app("Visual Studio Code").as_deref(), Some("Visual Studio Code"));
        assert_eq!(plain_app(" ").as_deref(), None);
        assert_eq!(coords_of(&json!({ "from_x": 1, "from_y": 2, "to_x": 3, "to_y": 4 })), Some((3.0, 4.0)));
    }

    #[test]
    fn batches_say_how_much_they_ran_never_what() {
        let kind = |tool: &str| CuaActionKind::of_tool(tool);
        let steps = json!({ "app_name": "Safari", "steps": [{ "tool": "click", "args": { "x": 1, "y": 2 } }, { "type_text": { "text": "hunter2-secret" } }, { "tool": "press_key", "key": "return" }] });
        let said = summary("run_steps", kind("run_steps"), &steps);
        assert_eq!(said, "Ran 3 steps in Safari");
        assert!(!said.contains("hunter2"), "what a step typed is never said");
        assert_eq!(summary("run_steps", kind("run_steps"), &json!({ "steps": [{ "tool": "click" }] })), "Ran 1 step");
        assert_eq!(summary("run_steps", kind("run_steps"), &json!({ "steps": [] })), "Ran steps");
        assert_eq!(summary(" Run_Steps ", kind(" Run_Steps "), &json!({})), "Ran steps");
        let script = summary("run_script", kind("run_script"), &json!({ "script": "type('s3cret'); click(420, 180)", "bundle_id": "com.apple.Notes" }));
        assert_eq!(script, "Ran a script in Notes");
        assert!(!script.contains("s3cret") && !script.contains("420"), "a script's text is never said");
        assert_eq!(summary("health_report", kind("health_report"), &json!({})), "Used health report", "other tools read as before");
    }

    #[test]
    fn a_frame_is_read_from_a_png_result() {
        // An 800×450 PNG's signature and header.
        let mut png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
        png.extend(800u32.to_be_bytes());
        png.extend(450u32.to_be_bytes());
        png.extend([8, 6, 0, 0, 0]);
        let data = base64::engine::general_purpose::STANDARD.encode(&png);
        let result = json!({ "content": [{ "type": "text", "text": "ok" }, { "type": "image", "data": data, "mimeType": "image/png" }] });
        let frame = frame_of(&result).unwrap();
        assert_eq!((frame.width, frame.height, frame.mime_type.as_str()), (800, 450, "image/png"));
        assert!(frame_of(&json!({ "content": [{ "type": "text", "text": "no picture" }] })).is_none());
        let huge = "A".repeat(PIP_MAX_BASE64 + 4);
        assert!(frame_of(&json!({ "content": [{ "type": "image", "data": huge }] })).is_none(), "a frame too big is never sent");
        for bad in ["text/html", "image/svg+xml", "application/octet-stream"] {
            assert!(frame_of(&json!({ "content": [{ "type": "image", "data": "iVBORw0KGgo=", "mimeType": bad }] })).is_none(), "{bad} is no live frame");
        }
        assert_eq!(frame_of(&json!({ "content": [{ "type": "image", "data": "/9j/4AAQ", "mimeType": "image/JPEG" }] })).unwrap().mime_type, "image/jpeg");
    }
    #[test]
    fn a_jpeg_frame_says_its_own_size() {
        // An 800×480 JPEG: SOI, a JFIF segment, an EXIF-sized segment, then
        // the frame's (SOF0), far past the PNG header's 48 bytes.
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        jpeg.extend(b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00");
        jpeg.extend([0xFF, 0xE1, 0x04, 0x02]);
        jpeg.extend(vec![0u8; 0x0400]);
        jpeg.extend([0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0xE0, 0x03, 0x20, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9]);
        let data = base64::engine::general_purpose::STANDARD.encode(&jpeg);
        // The window's points in the result are not the picture's size.
        let result = json!({ "content": [{ "type": "image", "data": data, "mimeType": "image/jpeg" }], "structuredContent": { "width": 1600, "height": 960 } });
        let frame = frame_of(&result).unwrap();
        assert_eq!((frame.width, frame.height, frame.mime_type.as_str()), (800, 480, "image/jpeg"));
        // No frame header to read: what the result says.
        let result = json!({ "content": [{ "type": "image", "data": "/9j/4AAQ", "mimeType": "image/jpeg" }], "structuredContent": { "screenshot_width": 960, "screenshot_height": 600 } });
        assert_eq!(frame_of(&result).map(|frame| (frame.width, frame.height)), Some((960, 600)));
        assert_eq!(jpeg_size(&[0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02]), None, "the scan before any frame says no size");
        assert_eq!(jpeg_size(b"not a jpeg"), None);
    }

    #[test]
    fn a_call_says_which_window_the_agent_works_in() {
        let ok = json!({ "content": [{ "type": "text", "text": "done" }] });
        let window = |pid, window_id| Some(Target::Window { pid, window_id });
        assert_eq!(target_of("click", &json!({ "pid": 42, "window_id": 7, "x": 1, "y": 2 }), &ok), window(42, 7));
        assert_eq!(target_of("click", &json!({ "target": { "kind": "window", "pid": 42, "window_id": 8 } }), &ok), window(42, 8));
        assert_eq!(target_of("get_browser_state", &json!({ "pid": 9, "window_id": 3 }), &ok), window(9, 3), "a browser bound by its window");
        assert_eq!(target_of("click", &json!({ "element_token": "s0000002a:11" }), &ok), None, "a token says no window: the last one stands");
        // The desktop, however it is named.
        assert_eq!(target_of("get_desktop_state", &json!({}), &ok), Some(Target::Desktop));
        assert_eq!(target_of("click", &json!({ "scope": "desktop", "x": 1, "y": 1 }), &ok), Some(Target::Desktop));
        assert_eq!(target_of("click", &json!({ "target": { "kind": "desktop", "display_id": "primary" } }), &ok), Some(Target::Desktop));
        // A step batch: its last step that names one, in every step form, else its own default.
        let steps = json!({ "pid": 1, "window_id": 2, "steps": [{ "tool": "click", "args": { "pid": 3, "window_id": 4 } }, { "type_text": { "pid": 5, "window_id": 6, "text": "x" } }, { "tool": "press_key", "key": "a" }] });
        assert_eq!(target_of("run_steps", &steps, &ok), window(5, 6));
        let fields = json!({ "steps": [{ "tool": "click", "pid": 11, "window_id": 12, "expect": [{ "text": "x" }] }] });
        assert_eq!(target_of("run_steps", &fields, &ok), window(11, 12));
        assert_eq!(target_of("run_steps", &json!({ "pid": 1, "window_id": 2, "steps": [{ "press_key": { "key": "a" } }] }), &ok), window(1, 2));
        // What the result says wins over the arguments: the window it really worked in.
        let said = |structured: Value| json!({ "content": [], "structuredContent": structured });
        assert_eq!(target_of("run_steps", &json!({ "steps": [{ "click": { "app": "Notes" } }] }), &said(json!({ "observe": { "pid": 50, "window_id": 9 } }))), window(50, 9));
        assert_eq!(target_of("launch_app", &json!({ "app": "Notes" }), &said(json!({ "owner_pid": 50, "window_id": 10 }))), window(50, 10));
        assert_eq!(target_of("click", &json!({ "element_token": "s1:1" }), &said(json!({ "window": { "pid": 51, "window_id": 11 } }))), window(51, 11));
        assert_eq!(target_of("get_desktop_state", &json!({}), &said(json!({ "pid": 1, "window_id": 1 }))), Some(Target::Desktop), "the desktop when the agent asks for it");
        // A failed call says nothing.
        assert_eq!(target_of("click", &json!({ "pid": 1, "window_id": 2 }), &json!({ "content": [{ "type": "text", "text": "window_id_not_found" }], "isError": true })), None);
        assert_eq!(target_of("click", &json!({ "pid": -1, "window_id": 2 }), &ok), None, "no window from a number that is none");
        assert_eq!(app_of_result(&said(json!({ "window": { "app_name": "com.apple.Notes" } }))).as_deref(), Some("Notes"));
        assert_eq!(app_of_result(&said(json!({ "observe": { "pid": 50, "window_id": 9, "app_name": "Notes" } }))).as_deref(), Some("Notes"));
    }
}
