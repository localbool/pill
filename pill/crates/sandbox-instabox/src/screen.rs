//! A sandbox's screen (Plugin API v1.6): started, watched, taken over and
//! driven.
//!
//! - The desktop itself is instabox.sh's (`POST /v1/machines/{id}/desktop`):
//!   Xvnc and Xfce on Linux, installed first where the template has none; a
//!   Windows or Mac sandbox's own screen, always there; Omarchy's Wayland
//!   session, watched but never driven here.
//! - An action on a desktop is one call of the sandbox's computer-use MCP
//!   server (`instabox-computer-use mcp`, cua-driver), run as a command whose
//!   output is streamed (`POST /exec`, `Accept: text/event-stream`): an
//!   answer not streamed is cut at 1 MiB, less than a screenshot may be. The
//!   server is started anew for each call, so nothing carries from one to the
//!   next and every point is the whole screen's (`scope: "desktop"`).
//! - That server lists only its packed tools to an agent and still takes the
//!   others by name, and their names differ between its versions: an action
//!   is asked by the name it has now, then by those it had, and the list is
//!   read only to say what there is once none is known.
//! - On Linux with no such server, `xdotool` and `scrot` on the desktop's
//!   display do what they can.
//! - On Android an action is `adb`'s ([`crate::adb`]), its points the
//!   phone's own.
//!
//! While a person drives a Linux desktop (or the one an Android phone is
//! shown on), only looking goes on. The desktop's owner is this key: each of
//! its calls renews a takeover it made, so one ends by `--mode agent`, or 30
//! seconds after the key's last call.
//!
//! An action whose end is not known once it was sent (its output lost, out
//! of time, a server that ended without a word) is `action_uncertain`, and
//! never asked again another way: a click or a text is never given twice.

use crate::*;
use pill_sandbox_sdk::http::Answered;
use pill_sandbox_sdk::redact_url_tokens;
use pill_sandbox_sdk::protocol::{ScreenActionAnswer, ScreenActionRequest, ScreenStartAnswer, ScreenStopAnswer, ScreenStreamAnswer, ScreenStreamRevokeAnswer, ScreenTakeoverAnswer, ScreenVncAnswer};

/// The X display instabox.sh's desktop runs on.
pub const DISPLAY: &str = ":1";
/// The size a desktop is started at, and what instabox.sh takes.
pub const DESKTOP_SIZE: (u32, u32) = (1280, 800);
/// The size the desktop a phone is shown on is started at: 9:16, upright.
pub const PHONE_SIZE: (u32, u32) = (800, 1422);
const WIDTHS: (u32, u32) = (800, 2560);
const HEIGHTS: (u32, u32) = (600, 1600);
/// `screen-stream --ttl`'s seconds.
const STREAM_LEAST_S: u64 = 60;
const STREAM_MOST_S: u64 = 86_400;
const STREAM_S: u64 = 3_600;
/// How long `screen-start` asks a screen that runs how large it is.
const SIZE_WITHIN: Duration = Duration::from_secs(15);
/// The most one `wake` may take: instabox.sh holds it up to 45 s.
const WAKE_WITHIN: Duration = Duration::from_secs(60);
/// What starts the sandbox's computer-use server.
pub const MCP: &str = "instabox-computer-use mcp";
/// The most `type` types in one action.
const TEXT_MOST: usize = 100_000;
/// The furthest a point is from the screen's corner.
const POINT_MOST: i32 = 16_384;
/// The most notches one `scroll` turns, and the longest a `drag` takes.
const SCROLL_MOST: i32 = 100;
const DRAG_MOST_MS: u32 = 10_000;
/// The computer-use server's tools that only look: taken while a person
/// drives the screen, as the server itself takes them.
const LOOKING: [&str; 12] =
    ["list_windows", "list_apps", "get_window_state", "get_accessibility_tree", "get_screen_size", "get_desktop_state", "get_cursor_position", "get_browser_state", "health_report", "check_permissions", "get_config", "zoom"];
/// The pictures passed on from the sandbox: what a browser draws and never
/// runs, as an SVG may be.
const PICTURES: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];
const HUMAN: &str = "A person is currently controlling the desktop: only looking (screenshot, list_windows, accessibility_tree) goes on until they hand it back.";

/// Runs one `screen-...` command.
pub fn run(command: &str, rest: &[String], env: &Env, stdin: &mut dyn FnMut() -> Result<Option<Vec<u8>>, Fail>) -> Result<Done, Fail> {
    let known: &[&str] = match command {
        "screen-start" => &["--os", "--width", "--height"],
        "screen-stream" => &["--ttl"],
        "screen-stream-revoke" | "screen-vnc" | "screen-stop" => &[],
        "screen-takeover" => &["--mode"],
        "screen-action" => &["--os"],
        other => return Err(Fail::unknown_command(other)),
    };
    // Its options may come before `--` or after the id.
    let (before, id, more) = after_dashes(rest, command)?;
    let opts: Vec<String> = before.iter().chain(more).cloned().collect();
    let (opts, view_only) = if command == "screen-stream" { flag(&opts, "--view-only")? } else { (opts, false) };
    let given = options(&opts, known)?;
    let os = option(&given, "--os").map(Os::asked).transpose()?;
    match command {
        "screen-start" => {
            let size = |name: &str, (least, most): (u32, u32)| option(&given, name).map(|raw| count_up_to(name, raw, u32::MAX).map(|n| n.clamp(least, most))).transpose();
            let (width, height) = (size("--width", WIDTHS)?, size("--height", HEIGHTS)?);
            said(serde_json::to_value(start(&env.api()?, env, id, os, width, height)?))
        }
        "screen-stream" => {
            let ttl = option(&given, "--ttl").map(|t| ttl_s(t, STREAM_LEAST_S, STREAM_MOST_S)).transpose()?.unwrap_or(STREAM_S);
            said(serde_json::to_value(stream(&env.api()?, env, id, view_only, ttl)?))
        }
        "screen-stream-revoke" => said(serde_json::to_value(revoke(&env.api()?, env, id)?)),
        "screen-vnc" => {
            // The key is only named, but a hub with none has no way in.
            env.api()?;
            said(serde_json::to_value(vnc(&env.base, id)))
        }
        "screen-takeover" => {
            let mode = one_of("--mode", option(&given, "--mode").ok_or_else(|| Fail::usage("`screen-takeover` needs `--mode <human|agent>`"))?, &["human", "agent"])?;
            said(serde_json::to_value(takeover(&env.api()?, env, id, mode == "human")?))
        }
        "screen-action" => {
            let api = env.api()?;
            let asked = stdin()?.filter(|s| !s.is_empty()).ok_or_else(|| Fail::usage("`screen-action` reads what to do as JSON on stdin"))?;
            let asked: ScreenActionRequest = serde_json::from_slice(&asked).map_err(|err| Fail::invalid_input(format!("stdin is not a screen action: {}", what_failed(&err))))?;
            said(serde_json::to_value(action(&api, env, id, os, &Act::read(&asked)?)?))
        }
        _ => said(serde_json::to_value(stop(&env.api()?, env, id)?)),
    }
}

/// Where a request stopped reading as one, never what it held: it may be
/// what someone types.
fn what_failed(err: &serde_json::Error) -> String {
    match err.classify() {
        serde_json::error::Category::Data => format!("a field is missing or of another kind (column {})", err.column()),
        _ => format!("not JSON (column {})", err.column()),
    }
}

/// An answer as the JSON it is printed as.
fn said(answer: serde_json::Result<Value>) -> Result<Done, Fail> {
    answer.map(Done::Json).map_err(|err| Fail::new(1, codes::INTERNAL, format!("the answer could not be written: {err}")))
}

// ------------------------------------------------------------ the desktop

/// A sandbox's desktop as instabox.sh says it stands.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Desktop {
    installed: bool,
    installing: bool,
    running: bool,
    failed: bool,
    /// `x11`, `wayland` or `vm`.
    kind: String,
    /// A `vm`'s: `windows` or `macos`.
    os: Option<Os>,
    /// `agent` or `human`; empty where it does not say.
    controller: String,
    agent_pausable: bool,
    /// Why it stands as it does, where it says: its last install's log, a
    /// hint, or why control could not change hands.
    why: String,
    control_error: Option<String>,
}

impl Desktop {
    /// `hide` takes the key out of what is cut here, before it is cut.
    fn read(v: &Value, hide: impl Fn(&str) -> String) -> Desktop {
        let yes = |key: &str| v.get(key).and_then(Value::as_bool) == Some(true);
        let word = |key: &str| v.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
        let tail = |s: &str| {
            let s = redact_url_tokens(&hide(s.trim()));
            s.chars().skip(s.chars().count().saturating_sub(400)).collect::<String>()
        };
        Desktop {
            installed: yes("installed"),
            installing: yes("installing"),
            running: yes("running"),
            failed: yes("failed"),
            // Absent from servers before the field: the one kind there was.
            kind: word("kind").unwrap_or("x11").to_owned(),
            os: word("os").and_then(Os::of),
            controller: word("controller").unwrap_or_default().to_owned(),
            agent_pausable: yes("agentPausable"),
            why: word("log").or_else(|| word("hint")).map(tail).unwrap_or_default(),
            control_error: word("controlError").map(tail),
        }
    }

    /// A Windows or Mac sandbox's own screen: every viewer controls it, so
    /// instabox.sh always says a person does. None ever holds the agent back.
    fn shared(&self) -> bool {
        self.kind == "vm"
    }

    /// A person took it over.
    fn human(&self) -> bool {
        !self.shared() && self.controller == "human"
    }

    /// Whether it is the agent's to act on: one that does not say whose it
    /// is, or says a word not known, is not.
    fn agents(&self) -> bool {
        self.shared() || self.controller == "agent"
    }

    /// Who drives it, as pill says it: `agent` where no person is known to.
    fn driver(&self) -> &'static str {
        if self.human() {
            "human"
        } else {
            "agent"
        }
    }
}

/// `path` under a sandbox.
fn machine_path(id: &str, path: &str) -> String {
    format!("/v1/machines/{}/{path}", segment(id))
}

/// A sandbox found not running while a screen's command is asked of it:
/// woken once, never waited on as if it were starting.
#[derive(Default)]
struct Waking {
    woken: bool,
}

impl Waking {
    /// After `err`: whether to ask again. One that idled is woken
    /// (`POST /wake`, held until it runs); one still not running then, or
    /// that a person stopped (`wake` never undoes that), is `err`'s failure
    /// at once. While another change holds it, it is asked again.
    fn mends(&mut self, api: &Api, env: &Env, id: &str, err: &ApiError, deadline: &Deadline) -> Result<bool, Fail> {
        if err.code() != "machine_not_running" {
            return Ok(false);
        }
        let asleep = |why: String| Fail::new(1, err.code(), format!("the sandbox is not running, and {why}: resume it first"));
        if self.woken {
            return Err(asleep("still was not once it was woken".into()));
        }
        deadline.request()?;
        match api.call(Method::POST, &machine_path(id, "wake"), Some(&json!({})), &[], deadline.left().min(WAKE_WITHIN)) {
            Ok(_) => self.woken = true,
            Err(busy) if busy.code() != "machine_not_running" && (not_yet(&busy) || passing(&busy)) => std::thread::sleep(env.poll.min(deadline.left())),
            Err(refused) if refused.code() == "machine_not_running" => return Err(asleep(format!("could not be woken ({refused})"))),
            Err(refused) => return Err(fail(refused)),
        }
        Ok(true)
    }
}

/// One `desktop` call: its state now. Asked again once a sandbox that idled
/// is woken, while one is not taking commands yet, or after a moment's
/// trouble: each is safe to repeat.
fn desktop(api: &Api, env: &Env, id: &str, body: Value, deadline: &Deadline) -> Result<Desktop, Fail> {
    let mut waking = Waking::default();
    loop {
        match api.call(Method::POST, &machine_path(id, "desktop"), Some(&body), &[], deadline.request()?) {
            Ok(v) => return Ok(Desktop::read(&v, |s| api.redact(s))),
            Err(err) if waking.mends(api, env, id, &err, deadline)? => {}
            Err(err) if (not_yet(&err) || passing(&err)) && deadline.left() > env.poll + Duration::from_secs(1) => std::thread::sleep(env.poll),
            Err(err) => return Err(fail(err)),
        }
    }
}

fn status(api: &Api, env: &Env, id: &str, deadline: &Deadline) -> Result<Desktop, Fail> {
    desktop(api, env, id, json!({ "action": "status" }), deadline)
}

/// What a sandbox runs, for a call that does not say: as pill wrote it when
/// it was made, else the template it was made from.
fn os_of(api: &Api, id: &str, deadline: &Deadline) -> Result<Os, Fail> {
    let machine = get(api, id, deadline.request()?).map_err(fail)?;
    let kept = machine.get("metadata").and_then(|m| m.get("pill.os")).and_then(Value::as_str);
    Ok(kept.or_else(|| template_of(&machine).map(|(id, _)| id)).and_then(Os::of).unwrap_or_default())
}

/// Waits until `there` holds of the desktop, looking every poll.
fn wait_for(api: &Api, env: &Env, id: &str, mut now: Desktop, deadline: &Deadline, there: fn(&Desktop) -> bool) -> Result<Desktop, Fail> {
    while !there(&now) {
        if now.failed && !now.installing {
            return Err(screen_failed("instabox.sh could not install the sandbox's desktop", &now));
        }
        std::thread::sleep(env.poll.min(deadline.left()));
        now = status(api, env, id, deadline)?;
    }
    Ok(now)
}

fn screen_failed(what: &str, desktop: &Desktop) -> Fail {
    let why = if desktop.why.is_empty() { String::new() } else { format!(": {}", desktop.why) };
    Fail::new(1, codes::SCREEN_FAILED, format!("{what}{why}"))
}

/// `screen-start`: the desktop installed if it is not, started if it does
/// not run (one that runs is left at the size it has), and, on Android, its
/// phone booted and filling it.
fn start(api: &Api, env: &Env, id: &str, os: Option<Os>, width: Option<u32>, height: Option<u32>) -> Result<ScreenStartAnswer, Fail> {
    let deadline = env.deadline(env.screen_wait, "screen-start");
    let os = os.map_or_else(|| os_of(api, id, &deadline), Ok)?;
    if os == Os::Android {
        // Wakes one that idled, or says it does not run, before a boot that
        // would never come is waited for.
        status(api, env, id, &deadline)?;
        if !adb::booted_within(api, env, id, &deadline)? {
            return Err(Fail::timeout(format!("the sandbox's Android did not boot within {} s", env.screen_wait.as_secs())));
        }
    }
    let mut now = status(api, env, id, &deadline)?;
    let usual = if os == Os::Android { PHONE_SIZE } else { DESKTOP_SIZE };
    let asked = (width.unwrap_or(usual.0), height.unwrap_or(usual.1));
    let mut sized = None;
    if !now.shared() && !now.running {
        if !now.installed {
            // `start` never installs: that is asked, then waited for. One
            // that failed before is tried once more.
            if !now.installing {
                now = desktop(api, env, id, json!({ "action": "install" }), &deadline)?;
            }
            wait_for(api, env, id, now, &deadline, |d| d.installed)?;
        }
        now = desktop(api, env, id, json!({ "action": "start", "width": asked.0, "height": asked.1 }), &deadline)?;
        if !now.installed {
            return Err(screen_failed("instabox.sh did not start the sandbox's desktop", &now));
        }
        sized = Some(asked);
    }
    let now = wait_for(api, env, id, now, &deadline, |d| d.running)?;
    // A phone's desktop is its Linux host's: what is shown is Android.
    let (kind, shows) = if os == Os::Android { ("android", os) } else { (now.kind.as_str(), now.os.unwrap_or(os)) };
    let shown = shown_size(api, env, id, os, &now, &deadline).or(sized);
    Ok(ScreenStartAnswer {
        running: true,
        kind: kind.to_owned(),
        os: shows.as_str().to_owned(),
        controller: now.driver().to_owned(),
        agent_pausable: now.agent_pausable,
        width: shown.map(|s| s.0),
        height: shown.map(|s| s.1),
    })
}

/// The desktop's size as it is, asked in the sandbox: none where it does
/// not say, which never fails a screen that runs. On Android its phone's
/// window is first made to fill it, as well as it can be.
fn shown_size(api: &Api, env: &Env, id: &str, os: Os, now: &Desktop, deadline: &Deadline) -> Option<(u32, u32)> {
    // Never what keeps a screen that runs from being answered.
    let deadline = &Deadline::within(deadline.left().min(SIZE_WITHIN), "screen-start");
    if now.shared() {
        let Ok(Mcp::Answer(result)) = mcp(api, env, id, "tools/call", tool_call("get_desktop_state", json!({ "metadata_only": "display" })), Does::Looks, deadline) else { return None };
        let said = result.get("structuredContent")?;
        let scale = said.get("scale_factor").and_then(Value::as_f64).filter(|s| *s > 0.0).unwrap_or(1.0);
        let pixels = |key: &str| said.get(key).and_then(Value::as_f64).map(|n| (n * scale).round() as u32).filter(|n| *n > 0);
        return pixels("width").zip(pixels("height"));
    }
    if now.kind != "x11" {
        return None;
    }
    let line = if os == Os::Android { format!("{FILL_WITH_PHONE}; {GEOMETRY}") } else { GEOMETRY.to_owned() };
    let ran = shell(api, env, id, &on_display(&line), None, Does::Looks, deadline).ok()?;
    geometry(&ran.stdout)
}

/// Prints the display's size: `1280 800`.
const GEOMETRY: &str = "xdotool getdisplaygeometry";

/// Makes the phone's window (`Android`) fill the display, with no frame of
/// its window manager's: whatever of it fails leaves it as it was.
const FILL_WITH_PHONE: &str = "w=$(xdotool search --onlyvisible --name '^Android' 2>/dev/null | tail -n 1); if [ -n \"$w\" ]; then \
xprop -id \"$w\" -f _MOTIF_WM_HINTS 32c -set _MOTIF_WM_HINTS '2, 0, 0, 0, 0' >/dev/null 2>&1; \
xdotool windowmove \"$w\" 0 0 windowsize \"$w\" 100% 100% >/dev/null 2>&1; fi";

/// The last line that is two numbers: a login profile may print before it.
fn geometry(out: &str) -> Option<(u32, u32)> {
    out.lines().rev().find_map(|line| {
        let mut words = line.split_whitespace().map(|w| w.parse::<u32>().ok().filter(|n| *n > 0));
        match (words.next(), words.next(), words.next()) {
            (Some(Some(w)), Some(Some(h)), None) => Some((w, h)),
            _ => None,
        }
    })
}

/// instabox.sh's refusal of a viewer's address: a workspace's key may make
/// none, which the hub reads as `unsupported` and shows the screen over VNC.
fn stream_refused(err: ApiError) -> Fail {
    if err.status() == Some(403) && err.code() == "permission_denied" {
        return Fail::unsupported(format!("this key cannot make addresses of its sandboxes' screens: use `screen-vnc` ({err})"));
    }
    fail(err)
}

/// `screen-stream`: an address of instabox.sh's viewer, signed in its
/// fragment.
fn stream(api: &Api, env: &Env, id: &str, view_only: bool, ttl: u64) -> Result<ScreenStreamAnswer, Fail> {
    let deadline = env.deadline(env.overall, "screen-stream");
    let body = json!({ "viewOnly": view_only, "ttlSeconds": ttl });
    let made = api.call(Method::POST, &machine_path(id, "desktop/stream"), Some(&body), &[], deadline.request()?).map_err(stream_refused)?;
    let url = made.get("url").and_then(Value::as_str).filter(|u| u.starts_with("https://") && !u.contains(|c: char| c.is_whitespace() || c.is_control()));
    let url = url.ok_or_else(|| Fail::bad_answer("instabox.sh made an address of the screen and gave none that is https://"))?;
    Ok(ScreenStreamAnswer { url: url.to_owned(), expires_at: made.get("expiresAt").and_then(Value::as_str).map(str::to_owned), view_only })
}

/// `screen-stream-revoke`: every address made before ends, the open ones
/// within a few seconds.
fn revoke(api: &Api, env: &Env, id: &str) -> Result<ScreenStreamRevokeAnswer, Fail> {
    let deadline = env.deadline(env.overall, "screen-stream-revoke");
    api.call(Method::DELETE, &machine_path(id, "desktop/stream"), None, &[], deadline.request()?).map_err(stream_refused)?;
    Ok(ScreenStreamRevokeAnswer { revoked: true })
}

/// `screen-vnc`: where the desktop's VNC is, which the hub opens with the
/// key it keeps. The key is named by its header alone, never printed.
fn vnc(base: &str, id: &str) -> ScreenVncAnswer {
    let base = base.trim_end_matches('/');
    let ws = match base.split_once("://") {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("http") => format!("ws://{rest}"),
        Some((_, rest)) => format!("wss://{rest}"),
        None => format!("wss://{base}"),
    };
    ScreenVncAnswer { ws_url: format!("{ws}{}", machine_path(id, "vnc")), credential_header: Some("X-API-Key".into()), ..ScreenVncAnswer::default() }
}

/// `screen-takeover`: control to a person, or back to the agent. A screen
/// that holds no agent back says so (`agent_pausable` false), and changes
/// nothing.
fn takeover(api: &Api, env: &Env, id: &str, human: bool) -> Result<ScreenTakeoverAnswer, Fail> {
    let deadline = env.deadline(env.overall, "screen-takeover");
    let now = desktop(api, env, id, json!({ "action": if human { "takeover" } else { "handback" } }), &deadline)?;
    if let Some(why) = &now.control_error {
        return Err(Fail::new(1, codes::SCREEN_FAILED, format!("control of the screen could not change hands: {why}")));
    }
    if human && now.agent_pausable && !now.human() {
        return Err(Fail::bad_answer("instabox.sh took the takeover, and says the agent still drives the screen"));
    }
    Ok(ScreenTakeoverAnswer { controller: now.driver().to_owned(), agent_pausable: now.agent_pausable })
}

/// `screen-stop`: every address of the screen ended. A key that may make
/// none, or a sandbox already gone, has none to end.
fn stop(api: &Api, env: &Env, id: &str) -> Result<ScreenStopAnswer, Fail> {
    let deadline = env.deadline(env.overall, "screen-stop");
    match api.call(Method::DELETE, &machine_path(id, "desktop/stream"), None, &[], deadline.request()?) {
        Err(err) if !gone(&err) && !(err.status() == Some(403) && err.code() == "permission_denied") => Err(fail(err)),
        _ => Ok(ScreenStopAnswer { stopped: true }),
    }
}

// ------------------------------------------------------------ commands

/// What a command run for the screen does, and so what it is when its end is
/// lost: one that only looks failed and may be asked again; one that acts may
/// have been done.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Does {
    Looks,
    Acts,
}

impl Does {
    pub fn of(act: &Act) -> Does {
        if act.looks() {
            Does::Looks
        } else {
            Does::Acts
        }
    }

    /// `fail`, of a command that was sent and whose end is not known.
    fn lost(self, fail: Fail) -> Fail {
        match self {
            Does::Looks => fail,
            Does::Acts => Fail::uncertain(&fail.message),
        }
    }
}

/// How a command run for the screen ended, the key taken out of what it
/// printed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Ran {
    pub stdout: String,
    pub stderr: String,
    pub exit: i64,
}

impl Ran {
    /// What it said of why it failed: its stderr's end, else its stdout's.
    pub fn why(&self) -> String {
        let said = [&self.stderr, &self.stdout].into_iter().map(|s| s.trim()).find(|s| !s.is_empty()).unwrap_or("it said nothing");
        let said = redact_url_tokens(said);
        said.chars().skip(said.chars().count().saturating_sub(500)).collect()
    }
}

/// Whether a request that failed so may have reached the sandbox: no
/// answer, or a server's trouble. Any other refusal comes before the
/// command runs.
fn may_have_run(err: &ApiError) -> bool {
    passing(err) && !not_yet(err)
}

/// Runs a command with its output streamed, so none of it is cut. Nothing is
/// sent once the time is up.
fn streamed(api: &Api, env: &Env, id: &str, mut body: Value, stdin: Option<&str>, does: Does, deadline: &Deadline) -> Result<Ran, Fail> {
    // Stopped in the sandbox a little before the call gives up on it.
    let run_s = deadline.left().as_secs().saturating_sub(2).clamp(1, 600);
    body["timeoutSeconds"] = json!(run_s);
    body["noHistory"] = json!(true);
    if let Some(stdin) = stdin {
        body["stdin"] = json!(stdin);
    }
    let mut waking = Waking::default();
    let answered = loop {
        deadline.request()?;
        match api.call_events(Method::POST, &machine_path(id, "exec"), Some(&body), &[], deadline.left()) {
            Ok(answered) => break answered,
            Err(err) if waking.mends(api, env, id, &err, deadline)? => {}
            // Refused before the command ran.
            Err(err) if not_yet(&err) && deadline.left() > env.poll + Duration::from_secs(2) => std::thread::sleep(env.poll),
            Err(err) if may_have_run(&err) => return Err(does.lost(fail(err))),
            Err(err) => return Err(fail(err)),
        }
    };
    let mut ran = Ran::default();
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
    let end = match answered {
        // A server that does not stream: all of it at once.
        Answered::Whole(end) => {
            (ran.stdout, ran.stderr) = (text(&end, "stdout"), text(&end, "stderr"));
            end
        }
        Answered::Events(events) => {
            let mut end = None;
            for event in events {
                let data: Value = serde_json::from_str(&event.data).unwrap_or(Value::Null);
                match event.name.as_str() {
                    "stdout" => ran.stdout.push_str(&text(&data, "data")),
                    "stderr" => ran.stderr.push_str(&text(&data, "data")),
                    "exit" => end = Some(data),
                    "error" => {
                        let why = data.get("error").unwrap_or(&Value::Null);
                        let said = |key: &str| api.redact(&text(why, key)).chars().take(300).collect::<String>();
                        return Err(does.lost(Fail::new(1, codes::NETWORK, format!("the command's output stopped ({}): {}", said("code"), said("message")))));
                    }
                    _ => {}
                }
            }
            end.ok_or_else(|| does.lost(Fail::new(1, codes::NETWORK, "the command's output ended before the command did")))?
        }
    };
    if end.get("timedOut").and_then(Value::as_bool) == Some(true) {
        return Err(does.lost(Fail::timeout(format!("the screen's action ran past {run_s} s and was stopped"))));
    }
    ran.exit = end.get("exitCode").and_then(Value::as_i64).ok_or_else(|| does.lost(Fail::bad_answer("instabox.sh ended a command without its exit code")))?;
    // Before any of it is cut.
    (ran.stdout, ran.stderr) = (api.redact(&ran.stdout), api.redact(&ran.stderr));
    Ok(ran)
}

/// Runs a line of pill's own, through `sh`.
pub(crate) fn shell(api: &Api, env: &Env, id: &str, line: &str, stdin: Option<&str>, does: Does, deadline: &Deadline) -> Result<Ran, Fail> {
    streamed(api, env, id, json!({ "argv": ["sh", "-c", line] }), stdin, does, deadline)
}

fn on_display(line: &str) -> String {
    format!("export DISPLAY={DISPLAY}; {line}")
}

// ------------------------------------------------------------ the MCP server

/// What the computer-use server made of one request.
#[derive(Debug, Clone, PartialEq)]
enum Mcp {
    Answer(Value),
    /// It has no such tool, so nothing was done.
    NoTool,
    /// It refused the request itself.
    Refused(String),
    /// The sandbox has no such server.
    Missing,
    /// It ended with no answer: what it was asked may have been done.
    Silent(String),
}

fn tool_call(name: &str, arguments: Value) -> Value {
    json!({ "name": name, "arguments": arguments })
}

/// The handshake and one request, a message a line, as the server reads
/// them from stdin.
pub fn mcp_lines(method: &str, params: &Value) -> String {
    let hello = json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "pill", "version": env!("CARGO_PKG_VERSION") } });
    let mut asked = json!({ "jsonrpc": "2.0", "id": 2, "method": method });
    if !params.is_null() {
        asked["params"] = params.clone();
    }
    let lines = [json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": hello }), json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), asked];
    lines.iter().map(|m| format!("{m}\n")).collect()
}

/// One request to a server started for it.
fn mcp(api: &Api, env: &Env, id: &str, method: &str, params: Value, does: Does, deadline: &Deadline) -> Result<Mcp, Fail> {
    // Through the login shell, whose PATH holds it on every OS.
    let ran = streamed(api, env, id, json!({ "cmd": MCP }), Some(&mcp_lines(method, &params)), does, deadline)?;
    Ok(mcp_answer(&ran))
}

/// The answer to the request among what the server printed: its own notes
/// and a login profile's chatter are passed over.
fn mcp_answer(ran: &Ran) -> Mcp {
    let ours = |line: &str| serde_json::from_str::<Value>(line.trim()).ok().filter(|m| m.get("id").and_then(Value::as_i64) == Some(2) && m.get("method").is_none());
    match ran.stdout.lines().find_map(ours) {
        Some(mut m) if m.get("error").is_some_and(|e| !e.is_null()) => {
            let err = m["error"].take();
            let message = err.get("message").and_then(Value::as_str).unwrap_or("no reason given");
            if unknown_tool(err.get("code").and_then(Value::as_i64).unwrap_or(0), message) {
                return Mcp::NoTool;
            }
            Mcp::Refused(message.chars().take(500).collect())
        }
        Some(mut m) => match m["result"].take() {
            result if answers_no_tool(&result) => Mcp::NoTool,
            result => Mcp::Answer(result),
        },
        None if ran.exit == 127 => Mcp::Missing,
        None => Mcp::Silent(ran.why()),
    }
}

/// A tool's result as an action's answer: its text, its first picture of a
/// kind that is passed on ([`PICTURES`]) and what it says in structure.
fn tool_answer(result: &Value) -> ScreenActionAnswer {
    let content = result.get("content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let of = |kind: &'static str| content.iter().filter(move |c| c.get("type").and_then(Value::as_str) == Some(kind));
    let text = of("text").filter_map(|c| c.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n");
    // One that does not say its kind is a PNG, if it reads as one.
    let kind = |i: &Value| match i.get("mimeType").and_then(Value::as_str) {
        Some(said) => PICTURES.into_iter().find(|p| p.eq_ignore_ascii_case(said.trim())),
        None => i.get("data").and_then(Value::as_str).and_then(png_size).map(|_| PICTURES[0]),
    };
    let image = of("image").find_map(|i| Some((i.get("data").and_then(Value::as_str)?, kind(i)?)));
    let base64 = image.map(|(data, _)| data);
    let structured = result.get("structuredContent").filter(|s| !s.is_null());
    let told = |key: &str| structured.and_then(|s| s.get(key)).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());
    let size = base64.and_then(png_size).or_else(|| image.and(told("screenshot_width").zip(told("screenshot_height"))));
    ScreenActionAnswer {
        ok: result.get("isError").and_then(Value::as_bool) != Some(true),
        text: Some(text).filter(|t| !t.is_empty()),
        image_base64: base64.map(str::to_owned),
        image_mime: image.map(|(_, mime)| mime.to_owned()),
        width: size.map(|s| s.0),
        height: size.map(|s| s.1),
        structured: structured.cloned(),
        ..ScreenActionAnswer::default()
    }
}

/// A PNG's size, from its first bytes.
fn png_size(base64: &str) -> Option<(u32, u32)> {
    let head = base64::engine::general_purpose::STANDARD.decode(base64.get(..32)?).ok()?;
    if !head.starts_with(b"\x89PNG\r\n\x1a\n") || head.get(12..16)? != b"IHDR" {
        return None;
    }
    let at = |n: usize| head.get(n..n + 4).and_then(|b| b.try_into().ok()).map(u32::from_be_bytes).filter(|n| *n > 0);
    at(16).zip(at(20))
}

/// Whether a PNG in base64 goes on to its last chunk: one cut short begins
/// as well as a whole one.
fn png_ends(base64: &str) -> bool {
    // Five groups of four: more than the chunk's twelve bytes.
    let tail = base64.len().checked_sub(20).and_then(|from| base64.get(from..));
    tail.and_then(|t| base64::engine::general_purpose::STANDARD.decode(t).ok()).is_some_and(|t| t.ends_with(b"\0\0\0\0IEND\xae\x42\x60\x82"))
}

/// A picture a command printed in base64, as an action's answer; one that
/// is no whole PNG is why it was not taken.
pub(crate) fn picture(ran: &Ran) -> ScreenActionAnswer {
    let base64: String = ran.stdout.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    match png_size(&base64) {
        Some(_) if ran.exit == 0 && !png_ends(&base64) => not_done("the screenshot could not be taken: its picture was cut short"),
        Some((width, height)) if ran.exit == 0 => ScreenActionAnswer { ok: true, image_base64: Some(base64), image_mime: Some("image/png".into()), width: Some(width), height: Some(height), ..ScreenActionAnswer::default() },
        _ => {
            let why = if ran.stderr.trim().is_empty() { "it printed no picture".to_owned() } else { Ran { stdout: String::new(), ..ran.clone() }.why() };
            not_done(format!("the screenshot could not be taken: {why}"))
        }
    }
}

/// An action that reached the sandbox and was not done.
pub(crate) fn not_done(why: impl Into<String>) -> ScreenActionAnswer {
    ScreenActionAnswer { ok: false, text: Some(why.into()), ..ScreenActionAnswer::default() }
}

/// A command's end as an action's answer: what it printed, or why it failed.
pub(crate) fn ran_answer(ran: &Ran) -> ScreenActionAnswer {
    if ran.exit != 0 {
        return not_done(ran.why());
    }
    ScreenActionAnswer { ok: true, text: Some(ran.stdout.trim().to_owned()).filter(|t| !t.is_empty()), ..ScreenActionAnswer::default() }
}

// ------------------------------------------------------------ actions

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Way {
    Up,
    Down,
    Left,
    Right,
}

const WAYS: [&str; 4] = ["up", "down", "left", "right"];

impl Way {
    pub fn as_str(self) -> &'static str {
        WAYS[self as usize]
    }
}

pub(crate) type Point = (i32, i32);

/// A key and what is held while it is pressed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Chord {
    /// Of `ctrl`, `shift`, `alt` and `super`.
    pub held: Vec<&'static str>,
    pub key: String,
}

/// An action, checked: what is missing or out of range is refused before
/// the sandbox is asked anything.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Act {
    Screenshot,
    Click { at: Point, button: &'static str, twice: bool },
    Move(Point),
    Drag { from: Point, to: Point, button: &'static str, ms: Option<u32> },
    Scroll { at: Option<Point>, way: Way, amount: u32 },
    Type(String),
    Key(Chord),
    OpenUrl(String),
    LaunchApp(String),
    ListWindows,
    Tree { app: Option<String>, window: Map<String, Value> },
    Tool { name: String, arguments: Value },
}

impl Act {
    fn read(asked: &ScreenActionRequest) -> Result<Act, Fail> {
        let action = asked.action.as_str();
        let needs = |what: &str| Fail::invalid_input(format!("`{}` needs {what}", action.chars().take(40).collect::<String>()));
        let point = |x: Option<i32>, y: Option<i32>, names: &str| match (x, y) {
            (Some(x), Some(y)) if (0..=POINT_MOST).contains(&x) && (0..=POINT_MOST).contains(&y) => Ok(Some((x, y))),
            (None, None) => Ok(None),
            _ => Err(Fail::invalid_input(format!("{names} are both given, each 0 to {POINT_MOST}"))),
        };
        let at = point(asked.x, asked.y, "`x` and `y`")?;
        let to = point(asked.x2, asked.y2, "`x2` and `y2`")?;
        let button = match asked.button.as_deref() {
            None => "left",
            Some(b) => one_of("button", b, &["left", "right", "middle"])?,
        };
        let word = |v: &Option<String>, what: &str| v.as_deref().map(str::trim).filter(|v| !v.is_empty() && v.len() <= 1024 && !v.chars().any(char::is_control)).map(str::to_owned).ok_or_else(|| needs(what));
        Ok(match action {
            "screenshot" => Act::Screenshot,
            "click" | "double_click" => Act::Click { at: at.ok_or_else(|| needs("`x` and `y`"))?, button, twice: action == "double_click" },
            "right_click" => Act::Click { at: at.ok_or_else(|| needs("`x` and `y`"))?, button: "right", twice: false },
            "move" => Act::Move(at.ok_or_else(|| needs("`x` and `y`"))?),
            "drag" | "swipe" => {
                if asked.duration_ms.is_some_and(|ms| ms > DRAG_MOST_MS) {
                    return Err(Fail::invalid_input(format!("`duration_ms` is at most {DRAG_MOST_MS}")));
                }
                let (from, to) = at.zip(to).ok_or_else(|| needs("`x`, `y`, `x2` and `y2`"))?;
                Act::Drag { from, to, button, ms: asked.duration_ms }
            }
            "scroll" => {
                let way = asked.direction.as_deref().ok_or_else(|| needs("a `direction`"))?;
                one_of("direction", way, &WAYS)?;
                let way = [Way::Up, Way::Down, Way::Left, Way::Right].into_iter().find(|w| w.as_str() == way).unwrap_or(Way::Down);
                let amount = asked.amount.unwrap_or(3);
                if !(1..=SCROLL_MOST).contains(&amount) {
                    return Err(Fail::invalid_input(format!("`amount` is 1 to {SCROLL_MOST}")));
                }
                Act::Scroll { at, way, amount: amount.unsigned_abs() }
            }
            "type" => {
                let text = asked.text.clone().filter(|t| !t.is_empty()).ok_or_else(|| needs("`text`"))?;
                if text.chars().count() > TEXT_MOST || text.contains('\0') {
                    return Err(Fail::invalid_input(format!("`text` is at most {TEXT_MOST} characters, none of them NUL")));
                }
                Act::Type(text)
            }
            "key" => Act::Key(chord(asked.key.as_deref().unwrap_or_default())?),
            "open_url" => Act::OpenUrl(web_url(asked.url.as_deref().unwrap_or_default())?),
            "launch_app" => Act::LaunchApp(word(&asked.app, "an `app`")?),
            "list_windows" => Act::ListWindows,
            "accessibility_tree" => Act::Tree { app: asked.app.as_deref().map(str::trim).filter(|a| !a.is_empty()).map(str::to_owned), window: arguments(asked)? },
            "mcp_tool" => Act::Tool { name: word(&asked.tool, "a `tool`")?, arguments: Value::Object(arguments(asked)?) },
            other => return Err(Fail::invalid_input(format!("`{}` is no action of a screen", other.chars().take(40).collect::<String>()))),
        })
    }

    /// Whether it only looks, so a person at the screen is not in its way.
    fn looks(&self) -> bool {
        match self {
            Act::Screenshot | Act::ListWindows | Act::Tree { .. } => true,
            Act::Tool { name, .. } => LOOKING.contains(&name.as_str()),
            _ => false,
        }
    }
}

fn arguments(asked: &ScreenActionRequest) -> Result<Map<String, Value>, Fail> {
    match &asked.arguments {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(map)) => Ok(map.clone()),
        Some(_) => Err(Fail::invalid_input("`arguments` is an object")),
    }
}

/// An address a browser opens: `http://` or `https://` with a host, and
/// nothing that ends a word.
pub(crate) fn web_url(raw: &str) -> Result<String, Fail> {
    let url = raw.trim();
    let bad = || Fail::invalid_input("`url` is an http:// or https:// address");
    let (scheme, rest) = url.split_once("://").ok_or_else(bad)?;
    let known = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let plain = url.len() <= 8192 && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\');
    if known && plain && host.starts_with(|c: char| c.is_alphanumeric() || c == '[') {
        Ok(format!("{}://{rest}", scheme.to_ascii_lowercase()))
    } else {
        Err(bad())
    }
}

/// A key as it is asked (`Enter`, `ctrl+l`, `cmd+shift+4`, `+`), in the
/// names the computer-use server has for them.
fn chord(raw: &str) -> Result<Chord, Fail> {
    let raw = raw.trim();
    let bad = || Fail::invalid_input("`key` is a key (`enter`, `a`, `f5`) or a chord (`ctrl+l`)");
    // `+` is itself a key, alone or last: `ctrl++`.
    let (held, key) = match raw.strip_suffix("++") {
        Some(held) => (Some(held), "+"),
        None if raw == "+" => (None, "+"),
        None => raw.rsplit_once('+').map_or((None, raw), |(held, key)| (Some(held), key)),
    };
    if key.is_empty() || key.len() > 40 || key.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(bad());
    }
    let holds = |word: &str| match word.trim().to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some("ctrl"),
        "shift" => Some("shift"),
        "alt" | "option" | "opt" => Some("alt"),
        "super" | "cmd" | "command" | "meta" | "win" | "windows" => Some("super"),
        _ => None,
    };
    // An empty word before a `+` holds nothing: `+a` is no chord.
    let held = held.map_or_else(|| Ok(Vec::new()), |held| held.split('+').map(|w| holds(w).ok_or_else(bad)).collect())?;
    let lower = key.to_ascii_lowercase();
    let named = match lower.as_str() {
        "return" => "enter",
        "esc" => "escape",
        "del" => "delete",
        "ins" => "insert",
        "page_up" | "prior" => "pageup",
        "page_down" | "next" => "pagedown",
        "arrowup" | "arrow_up" => "up",
        "arrowdown" | "arrow_down" => "down",
        "arrowleft" | "arrow_left" => "left",
        "arrowright" | "arrow_right" => "right",
        "" => return Err(bad()),
        _ => holds(key).unwrap_or(&lower),
    };
    // A letter keeps its case, and Android's own names theirs.
    let key = if key.chars().count() == 1 || key.starts_with("KEYCODE_") { key.to_owned() } else { named.to_owned() };
    Ok(Chord { held, key })
}

/// `screen-action`: what was asked, done, or why it was not.
fn action(api: &Api, env: &Env, id: &str, os: Option<Os>, act: &Act) -> Result<ScreenActionAnswer, Fail> {
    let deadline = env.deadline(env.action_within, "screen-action");
    let os = os.map_or_else(|| os_of(api, id, &deadline), Ok)?;
    // Who drives it, read before anything is done to it: a look that fails
    // is told, never taken for the agent's turn. A Mac's and a Windows
    // sandbox's screen has no such turn.
    let now = match os {
        Os::Linux => Some(status(api, env, id, &deadline)?),
        Os::Android if !act.looks() => Some(status(api, env, id, &deadline)?),
        _ => None,
    };
    // Not said where it is not known, for one that only looks.
    let driver = now.as_ref().filter(|d| d.human() || d.agents()).map(|d| d.driver().to_owned());
    if now.as_ref().is_some_and(Desktop::human) && !act.looks() {
        return Ok(ScreenActionAnswer { controller: driver, human_in_control: Some(true), ..not_done(HUMAN) });
    }
    if let Some(now) = &now {
        if os != Os::Android && now.kind == "wayland" {
            return Err(Fail::unsupported("this template's Wayland desktop is watched and used through its viewer alone: it takes no actions"));
        }
        if !now.running {
            return Err(Fail::new(1, codes::SCREEN_NOT_RUNNING, "the sandbox's desktop does not run: start it with `screen-start`"));
        }
        if !now.agents() && !act.looks() {
            return Err(Fail::new(1, codes::SCREEN_FAILED, "instabox.sh does not say who controls the sandbox's desktop, a person or the agent, so nothing was done to it"));
        }
    }
    let answer = match os {
        Os::Android => adb::action(api, env, id, act, &deadline)?,
        _ => on_desktop(api, env, id, os, act, &deadline)?,
    };
    Ok(ScreenActionAnswer { controller: driver, ..answer })
}

fn on_desktop(api: &Api, env: &Env, id: &str, os: Os, act: &Act, deadline: &Deadline) -> Result<ScreenActionAnswer, Fail> {
    // The desktop's browser as instabox.sh's own SDK opens it: the server
    // hands a page to `xdg-open`, which a template may not have.
    if let (Os::Linux, Act::OpenUrl(_)) = (os, act) {
        return x11(api, env, id, act, deadline);
    }
    if let Act::Tree { app, window } = act {
        return tree(api, env, id, app.as_deref(), window, deadline);
    }
    // Why the last form it has was refused, for once no other is left.
    let mut refused = None;
    for (tool, arguments) in calls(act, os) {
        match mcp(api, env, id, "tools/call", tool_call(tool, arguments), Does::of(act), deadline)? {
            Mcp::Answer(result) if refused_arguments(&result) => refused = Some(ScreenActionAnswer { ok: false, ..tool_answer(&result) }),
            Mcp::Answer(result) => {
                let answer = tool_answer(&result);
                return match act {
                    // A Mac's own way, where its server opens no address without an app.
                    Act::OpenUrl(url) if os == Os::Macos && !answer.ok => Ok(ran_answer(&shell(api, env, id, &shell_line(&["open".to_owned(), url.clone()]), None, Does::Acts, deadline)?)),
                    Act::Screenshot if answer.ok && answer.image_base64.is_none() => Err(Fail::bad_answer("the sandbox's computer-use server took a screenshot and gave no picture pill shows (PNG, JPEG or WebP)")),
                    _ => Ok(answer),
                };
            }
            Mcp::NoTool => {}
            Mcp::Refused(message) => return Ok(not_done(message)),
            Mcp::Missing if os == Os::Linux => return x11(api, env, id, act, deadline),
            Mcp::Missing => return Err(no_server()),
            // Asked again another way only where doing it twice does nothing.
            Mcp::Silent(_) if os == Os::Linux && act.looks() => return x11(api, env, id, act, deadline),
            Mcp::Silent(why) => return Err(Does::of(act).lost(Fail::bad_answer(format!("the sandbox's computer-use server ended without answering: {why}")))),
        }
    }
    if let Some(refused) = refused {
        return Ok(refused);
    }
    Err(Fail::unsupported(format!("the sandbox's computer-use server has no tool for that{}", tools_there(api, env, id, deadline))))
}

fn no_server() -> Fail {
    Fail::unsupported("the sandbox has no computer-use server (`instabox-computer-use`): its template takes no actions")
}

/// The tools the server lists, for a refusal: nothing where it does not say.
fn tools_there(api: &Api, env: &Env, id: &str, deadline: &Deadline) -> String {
    let Ok(Mcp::Answer(listed)) = mcp(api, env, id, "tools/list", Value::Null, Does::Looks, deadline) else { return String::new() };
    let names: Vec<&str> = listed.get("tools").and_then(Value::as_array).into_iter().flatten().filter_map(|t| t.get("name").and_then(Value::as_str)).take(60).collect();
    if names.is_empty() {
        String::new()
    } else {
        format!(": it lists {}", names.join(", "))
    }
}

/// Whether the server refused a request for a tool it does not have.
fn unknown_tool(code: i64, message: &str) -> bool {
    let said = message.to_ascii_lowercase();
    code == -32601 || ((code == -32602 || code == 0) && said.contains("tool") && (said.contains("unknown") || said.contains("not found")))
}

/// Whether a tool's result says `code`: as its refusal's, or its own.
fn says_code(result: &Value, code: &str) -> bool {
    let said = result.get("structuredContent");
    let codes = [said.and_then(|s| s.get("refusal")).and_then(|r| r.get("code")), said.and_then(|s| s.get("code"))];
    codes.into_iter().flatten().any(|c| c.as_str() == Some(code))
}

/// Whether a tool did nothing because this version of it does not take an
/// argument it was given.
fn refused_arguments(result: &Value) -> bool {
    says_code(result, "invalid_arguments")
}

/// Whether a result is how the server says it has no such tool: some
/// versions of it answer the call with an error of its own words, not the
/// protocol's.
fn answers_no_tool(result: &Value) -> bool {
    if says_code(result, "unknown_tool") {
        return true;
    }
    let text = result.get("content").and_then(Value::as_array).and_then(|c| c.iter().find_map(|c| c.get("text")?.as_str())).unwrap_or_default();
    result.get("isError").and_then(Value::as_bool) == Some(true) && text.trim_start().get(..13).is_some_and(|t| t.eq_ignore_ascii_case("unknown tool:"))
}

/// An action as the server's tools take it: the name and arguments it has
/// now (cua-driver 0.87), then those of its other versions. Each is asked
/// only where the one before was refused unheard, so none is done twice.
fn calls(act: &Act, os: Os) -> Vec<(&str, Value)> {
    let whole = |mut arguments: Value| {
        arguments["scope"] = json!("desktop");
        arguments
    };
    match act {
        // A Mac's is made smaller unless asked not to be, and a later call
        // would not know by how much: its points are the screen's own.
        Act::Screenshot if os == Os::Macos => vec![("get_desktop_state", json!({ "max_image_dimension": 0 })), ("get_desktop_state", json!({}))],
        Act::Screenshot => vec![("get_desktop_state", json!({}))],
        Act::Click { at: (x, y), button, twice } => {
            let mut now = whole(json!({ "x": x, "y": y }));
            if *button != "left" {
                now["button"] = json!(button);
            }
            if *twice {
                now["count"] = json!(2);
            }
            let mut ways = vec![("click", now)];
            match (*twice, *button) {
                (true, "left") => ways.push(("double_click", whole(json!({ "x": x, "y": y })))),
                (false, "right") => ways.push(("right_click", whole(json!({ "x": x, "y": y })))),
                _ => {}
            }
            ways
        }
        Act::Move((x, y)) => vec![("hover", whole(json!({ "x": x, "y": y }))), ("move_cursor", whole(json!({ "x": x, "y": y })))],
        Act::Drag { from, to, button, ms } => {
            let mut arguments = whole(json!({ "from_x": from.0, "from_y": from.1, "to_x": to.0, "to_y": to.1 }));
            if *button != "left" {
                arguments["button"] = json!(button);
            }
            if let Some(ms) = ms {
                arguments["duration_ms"] = json!(ms);
            }
            vec![("drag", arguments)]
        }
        Act::Scroll { at, way, amount } => {
            // It turns the wheel at a point: the screen's middle where none
            // is asked, as its usual size has it.
            let (x, y) = at.unwrap_or((DESKTOP_SIZE.0 as i32 / 2, DESKTOP_SIZE.1 as i32 / 2));
            vec![("scroll", whole(json!({ "x": x, "y": y, "direction": way.as_str(), "amount": amount })))]
        }
        // `literal`: every character as it is given.
        Act::Type(text) => vec![("type_text", whole(json!({ "text": text, "literal": true }))), ("type_text", whole(json!({ "text": text })))],
        Act::Key(Chord { held, key }) => {
            let held: Vec<&str> = held.iter().map(|h| if os == Os::Macos && *h == "super" { "cmd" } else { h }).collect();
            if held.is_empty() {
                return vec![("press_key", whole(json!({ "key": key })))];
            }
            let all: Vec<&str> = held.iter().copied().chain([key.as_str()]).collect();
            vec![("press_key", whole(json!({ "key": key, "modifiers": held }))), ("hotkey", whole(json!({ "keys": all })))]
        }
        Act::OpenUrl(url) => vec![("launch_app", json!({ "urls": [url] }))],
        // `com.apple.Safari` is an app's id, never its name.
        Act::LaunchApp(app) if os == Os::Macos && app.matches('.').count() >= 2 && !app.contains([' ', '/']) => vec![("launch_app", json!({ "bundle_id": app }))],
        Act::LaunchApp(app) => vec![("launch_app", json!({ "name": app }))],
        Act::ListWindows => vec![("list_windows", json!({}))],
        Act::Tool { name, arguments } => vec![(name.as_str(), arguments.clone())],
        Act::Tree { .. } => Vec::new(),
    }
}

/// `accessibility_tree`: the window named (`pid`, `window_id`), else the
/// front one, of `app` where that is named.
fn tree(api: &Api, env: &Env, id: &str, app: Option<&str>, window: &Map<String, Value>, deadline: &Deadline) -> Result<ScreenActionAnswer, Fail> {
    let ask = |tool: &str, arguments: Value| match mcp(api, env, id, "tools/call", tool_call(tool, arguments), Does::Looks, deadline)? {
        Mcp::Answer(result) if refused_arguments(&result) => Ok(ScreenActionAnswer { ok: false, ..tool_answer(&result) }),
        Mcp::Answer(result) => Ok(tool_answer(&result)),
        Mcp::NoTool => Err(Fail::unsupported("the sandbox's computer-use server reads no accessibility trees")),
        Mcp::Refused(message) => Ok(not_done(message)),
        Mcp::Missing => Err(no_server()),
        Mcp::Silent(why) => Err(Fail::bad_answer(format!("the sandbox's computer-use server ended without answering: {why}"))),
    };
    let mut asked = window.clone();
    if !asked.contains_key("pid") {
        let listed = ask("list_windows", json!({}))?;
        if !listed.ok {
            return Ok(listed);
        }
        let Some(front) = listed.structured.as_ref().and_then(|s| front_window(s, app)) else {
            return Ok(ScreenActionAnswer { ok: true, text: Some(app.map_or_else(|| "No window is open.".to_owned(), |app| format!("No window of {app} is open."))), ..ScreenActionAnswer::default() });
        };
        for key in ["pid", "window_id"] {
            if let Some(n) = front.get(key) {
                asked.insert(key.into(), n.clone());
            }
        }
    }
    asked.entry("include_screenshot").or_insert(json!(false));
    ask("get_window_state", Value::Object(asked))
}

/// The front window among those listed: the one drawn last (`z_index`), of
/// the app whose name holds `app`, case aside.
fn front_window<'a>(listed: &'a Value, app: Option<&str>) -> Option<&'a Value> {
    let app = app.map(str::to_lowercase);
    let named = |w: &&Value| app.as_ref().is_none_or(|app| w.get("app_name").and_then(Value::as_str).is_some_and(|n| n.to_lowercase().contains(app.as_str())));
    let shown = |w: &&Value| w.get("is_on_screen").and_then(Value::as_bool) != Some(false) && w.get("pid").is_some();
    listed.get("windows")?.as_array()?.iter().filter(shown).filter(named).max_by_key(|w| w.get("z_index").and_then(Value::as_i64).unwrap_or(0))
}

// ------------------------------------------------------------ X11 alone

/// An action on a Linux desktop by `xdotool` and its neighbours.
fn x11(api: &Api, env: &Env, id: &str, act: &Act, deadline: &Deadline) -> Result<ScreenActionAnswer, Fail> {
    let Some((line, stdin)) = x11_line(act) else {
        return Err(no_server());
    };
    let ran = shell(api, env, id, &on_display(&line), stdin, Does::of(act), deadline)?;
    if ran.exit == 127 {
        return Err(Fail::unsupported(format!("the sandbox has no computer-use server, nor what does it without one: {}", ran.why())));
    }
    Ok(if *act == Act::Screenshot { picture(&ran) } else { ran_answer(&ran) })
}

/// The line that does an action on the display, and its stdin; none for
/// what only the computer-use server can do.
fn x11_line(act: &Act) -> Option<(String, Option<&str>)> {
    let button = |b: &str| match b {
        "middle" => 2,
        "right" => 3,
        _ => 1,
    };
    let line = match act {
        Act::Screenshot => {
            let file = format!("{}.png", scratch_file("screen"));
            format!(
                "umask 077; if command -v scrot >/dev/null; then scrot -o {file}; elif command -v import >/dev/null; then import -window root png:{file}; \
else echo 'no screenshot tool in the sandbox (scrot, or import of ImageMagick)' >&2; exit 127; fi && base64 < {file}; x=$?; rm -f {file}; exit $x"
            )
        }
        Act::Click { at: (x, y), button: b, twice } => format!("xdotool mousemove {x} {y} click{} {}", if *twice { " --repeat 2 --delay 80" } else { "" }, button(b)),
        Act::Move((x, y)) => format!("xdotool mousemove {x} {y}"),
        Act::Drag { from, to, button: b, ms } => {
            let b = button(b);
            // Held a moment at both ends, so what is dragged sees each.
            let pause = f64::from(ms.unwrap_or(200)) / 2000.0;
            format!("xdotool mousemove {} {} mousedown {b} sleep {pause} mousemove {} {} sleep {pause} mouseup {b}", from.0, from.1, to.0, to.1)
        }
        Act::Scroll { at, way, amount } => {
            let to = at.map(|(x, y)| format!("mousemove {x} {y} ")).unwrap_or_default();
            format!("xdotool {to}click --repeat {amount} --delay 30 {}", 4 + *way as u8)
        }
        Act::Type(text) => return Some(("xdotool type --delay 12 --file -".into(), Some(text))),
        Act::Key(chord) => format!("xdotool key -- {}", shell_line(&[x11_keys(chord)])),
        Act::OpenUrl(url) => {
            let url = shell_line(std::slice::from_ref(url));
            // The browser as instabox.sh opens it, else whatever opens an address.
            format!(
                "if b=$(command -v chromium || command -v chromium-browser || command -v google-chrome); then set -- \"$b\" --no-first-run --no-default-browser-check --password-store=basic; \
elif b=$(command -v xdg-open); then set -- \"$b\"; else echo 'no browser in the sandbox' >&2; exit 127; fi; setsid nohup \"$@\" {url} >/dev/null 2>&1 </dev/null &"
            )
        }
        Act::LaunchApp(app) => {
            let app = shell_line(std::slice::from_ref(app));
            format!("a={app}; b=$(command -v -- \"$a\") || {{ echo \"no such app: $a\" >&2; exit 1; }}; setsid nohup \"$b\" >/dev/null 2>&1 </dev/null &")
        }
        Act::ListWindows => "for w in $(xdotool search --onlyvisible --name . 2>/dev/null); do printf '%s\\t%s\\t%s\\n' \"$w\" \"$(xdotool getwindowgeometry --shell \"$w\" | tr '\\n' ' ')\" \"$(xdotool getwindowname \"$w\")\"; done; command -v xdotool >/dev/null || exit 127".to_owned(),
        Act::Tree { .. } | Act::Tool { .. } => return None,
    };
    Some((line, None))
}

/// A chord in X's names for keys.
fn x11_keys(chord: &Chord) -> String {
    let key = match chord.key.as_str() {
        "enter" => "Return".to_owned(),
        "escape" => "Escape".to_owned(),
        "tab" => "Tab".to_owned(),
        "backspace" => "BackSpace".to_owned(),
        "delete" => "Delete".to_owned(),
        "insert" => "Insert".to_owned(),
        "home" => "Home".to_owned(),
        "end" => "End".to_owned(),
        "pageup" => "Prior".to_owned(),
        "pagedown" => "Next".to_owned(),
        "up" => "Up".to_owned(),
        "down" => "Down".to_owned(),
        "left" => "Left".to_owned(),
        "right" => "Right".to_owned(),
        key if key.starts_with('f') && key[1..].parse::<u8>().is_ok_and(|n| (1..=24).contains(&n)) => key.to_ascii_uppercase(),
        key => match (key.chars().next(), key.chars().count()) {
            // Neither letter nor digit: by its code, whatever X calls it.
            (Some(c), 1) if !c.is_ascii_alphanumeric() => format!("U{:04X}", u32::from(c)),
            _ => key.to_owned(),
        },
    };
    chord.held.iter().copied().chain([key.as_str()]).collect::<Vec<_>>().join("+")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(v: Value) -> Result<Act, Fail> {
        Act::read(&serde_json::from_value(v).unwrap())
    }

    #[test]
    fn an_action_is_checked_before_the_sandbox_is_asked() {
        assert_eq!(read(json!({ "action": "click", "x": 3, "y": 4 })).unwrap(), Act::Click { at: (3, 4), button: "left", twice: false });
        assert_eq!(read(json!({ "action": "double_click", "x": 3, "y": 4 })).unwrap(), Act::Click { at: (3, 4), button: "left", twice: true });
        assert_eq!(read(json!({ "action": "right_click", "x": 0, "y": 0 })).unwrap(), Act::Click { at: (0, 0), button: "right", twice: false });
        assert_eq!(read(json!({ "action": "scroll", "direction": "down" })).unwrap(), Act::Scroll { at: None, way: Way::Down, amount: 3 });
        for bad in [
            json!({ "action": "click" }),
            json!({ "action": "click", "x": 3 }),
            json!({ "action": "click", "x": -1, "y": 4 }),
            json!({ "action": "click", "x": 3, "y": 4, "button": "back" }),
            json!({ "action": "drag", "x": 1, "y": 2 }),
            json!({ "action": "drag", "x": 1, "y": 2, "x2": 3, "y2": 4, "duration_ms": 60_000 }),
            json!({ "action": "scroll" }),
            json!({ "action": "scroll", "direction": "sideways" }),
            json!({ "action": "scroll", "direction": "up", "amount": 0 }),
            json!({ "action": "type", "text": "" }),
            json!({ "action": "type", "text": "a\0b" }),
            json!({ "action": "key" }),
            json!({ "action": "open_url", "url": "file:///etc/passwd" }),
            json!({ "action": "launch_app", "app": " " }),
            json!({ "action": "mcp_tool" }),
            json!({ "action": "mcp_tool", "tool": "x", "arguments": [1] }),
            json!({ "action": "format_disk" }),
        ] {
            assert_eq!(read(bad.clone()).unwrap_err().code, "invalid_input", "{bad}");
        }
    }

    #[test]
    fn a_key_is_read_by_the_names_it_goes_by() {
        let of = |raw: &str| chord(raw).map(|c| (c.held.join("+"), c.key));
        let is = |held: &str, key: &str| Ok::<_, Fail>((held.to_owned(), key.to_owned()));
        for (raw, held, key) in [("Enter", "", "enter"), ("Return", "", "enter"), ("a", "", "a"), ("A", "", "A"), ("ctrl+l", "ctrl", "l"), ("Cmd+Shift+4", "super+shift", "4"), ("PageDown", "", "pagedown"), ("+", "", "+"), ("ctrl++", "ctrl", "+"), ("super", "", "super"), ("F5", "", "f5"), ("KEYCODE_BACK", "", "KEYCODE_BACK"), (" a\n", "", "a")] {
            assert_eq!(of(raw), is(held, key), "{raw}");
        }
        for bad in ["", " ", "ctrl+", "hyper+a", "a b", "+a", "++", "ctrl+++", "a\nb"] {
            assert!(of(bad).is_err(), "{bad:?}");
        }
        for (raw, keys) in [("ctrl+l", "ctrl+l"), ("Enter", "Return"), ("cmd+pageup", "super+Prior"), ("f12", "F12"), ("ctrl+/", "ctrl+U002F"), ("ctrl++", "ctrl+U002B"), ("A", "A"), ("f", "f")] {
            assert_eq!(x11_keys(&chord(raw).unwrap()), keys, "{raw}");
        }
    }

    #[test]
    fn only_a_web_address_is_opened() {
        for ok in ["https://example.com", "HTTP://example.com:8080/a?b='c'&d=$(e)#f", "https://[::1]/"] {
            assert!(web_url(ok).is_ok(), "{ok}");
        }
        assert_eq!(web_url("HTTPS://Example.com/A").unwrap(), "https://Example.com/A");
        for bad in ["", "example.com", "file:///etc/passwd", "javascript:alert(1)", "https://", "https:// a", "https://a b", "https://a\\b", "https://-rf", "intent://x"] {
            assert_eq!(web_url(bad).unwrap_err().code, "invalid_input", "{bad}");
        }
    }

    /// The names and arguments cua-driver 0.87 takes, each the whole
    /// screen's, then those other versions of it had.
    #[test]
    fn an_action_is_asked_as_the_server_takes_it() {
        let of = |v: Value, os: Os| calls(&read(v).unwrap(), os).into_iter().map(|(name, arguments)| (name.to_owned(), arguments)).collect::<Vec<_>>();
        let one = |name: &str, arguments: Value| (name.to_owned(), arguments);
        assert_eq!(of(json!({ "action": "screenshot" }), Os::Linux), [one("get_desktop_state", json!({}))]);
        assert_eq!(of(json!({ "action": "screenshot" }), Os::Macos)[0], one("get_desktop_state", json!({ "max_image_dimension": 0 })), "a Mac's own size, so its points are the screen's");
        assert_eq!(of(json!({ "action": "click", "x": 3, "y": 4 }), Os::Windows), [one("click", json!({ "x": 3, "y": 4, "scope": "desktop" }))]);
        assert_eq!(of(json!({ "action": "double_click", "x": 3, "y": 4 }), Os::Linux), [one("click", json!({ "x": 3, "y": 4, "scope": "desktop", "count": 2 })), one("double_click", json!({ "x": 3, "y": 4, "scope": "desktop" }))]);
        assert_eq!(of(json!({ "action": "right_click", "x": 3, "y": 4 }), Os::Linux), [one("click", json!({ "x": 3, "y": 4, "scope": "desktop", "button": "right" })), one("right_click", json!({ "x": 3, "y": 4, "scope": "desktop" }))]);
        assert_eq!(of(json!({ "action": "move", "x": 3, "y": 4 }), Os::Linux)[0].0, "hover");
        assert_eq!(of(json!({ "action": "drag", "x": 1, "y": 2, "x2": 3, "y2": 4, "duration_ms": 9 }), Os::Linux), [one("drag", json!({ "from_x": 1, "from_y": 2, "to_x": 3, "to_y": 4, "duration_ms": 9, "scope": "desktop" }))]);
        assert_eq!(of(json!({ "action": "scroll", "direction": "up" }), Os::Linux), [one("scroll", json!({ "x": 640, "y": 400, "direction": "up", "amount": 3, "scope": "desktop" }))], "it takes a point always");
        assert_eq!(of(json!({ "action": "type", "text": "a 'b'" }), Os::Linux)[0], one("type_text", json!({ "text": "a 'b'", "literal": true, "scope": "desktop" })));
        assert_eq!(of(json!({ "action": "key", "key": "cmd+l" }), Os::Macos), [one("press_key", json!({ "key": "l", "modifiers": ["cmd"], "scope": "desktop" })), one("hotkey", json!({ "keys": ["cmd", "l"], "scope": "desktop" }))]);
        assert_eq!(of(json!({ "action": "key", "key": "cmd+l" }), Os::Windows)[0].1["modifiers"], json!(["super"]));
        assert_eq!(of(json!({ "action": "launch_app", "app": "com.apple.Safari" }), Os::Macos), [one("launch_app", json!({ "bundle_id": "com.apple.Safari" }))]);
        assert_eq!(of(json!({ "action": "launch_app", "app": "notepad" }), Os::Windows), [one("launch_app", json!({ "name": "notepad" }))]);
    }

    #[test]
    fn the_server_s_answer_is_found_among_its_chatter() {
        let ran = |stdout: &str, exit: i64| Ran { stdout: stdout.into(), stderr: "warn".into(), exit };
        let lines = mcp_lines("tools/call", &tool_call("click", json!({ "x": 1 })));
        let sent: Vec<Value> = lines.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(sent.iter().map(|m| m["method"].as_str().unwrap()).collect::<Vec<_>>(), ["initialize", "notifications/initialized", "tools/call"]);
        assert_eq!((sent[1].get("id"), &sent[2]["id"], &sent[2]["params"]["name"]), (None, &json!(2), &json!("click")));
        assert!(lines.ends_with('\n') && !mcp_lines("tools/list", &Value::Null).contains("params\":null"));
        let good = "Welcome\n{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n{\"id\":2,\"method\":\"ping\"}\r\n{\"id\":2,\"result\":{\"a\":1}}\r\n";
        assert_eq!(mcp_answer(&ran(good, 0)), Mcp::Answer(json!({ "a": 1 })));
        assert_eq!(mcp_answer(&ran(good, 1)), Mcp::Answer(json!({ "a": 1 })), "answered, however it left");
        assert_eq!(mcp_answer(&ran("{\"id\":2,\"error\":{\"code\":-32602,\"message\":\"unknown tool\"}}", 0)), Mcp::NoTool);
        assert_eq!(mcp_answer(&ran("{\"id\":2,\"error\":{\"code\":-32602,\"message\":\"missing field x\"}}", 0)), Mcp::Refused("missing field x".into()));
        assert_eq!((mcp_answer(&ran("", 127)), mcp_answer(&ran("{\"id\":1,\"result\":{}}", 0))), (Mcp::Missing, Mcp::Silent("warn".into())));
        assert!(unknown_tool(-32602, "unknown tool") && unknown_tool(-32601, "x") && unknown_tool(0, "Tool not found: x"));
        assert!(!unknown_tool(-32602, "missing field x") && !unknown_tool(-32000, "busy: unknown tool"));
    }

    /// The ways cua-driver says it has no such tool or takes no such
    /// argument, each apart from a tool that failed.
    #[test]
    fn a_tool_or_an_argument_it_does_not_have_is_told_from_a_failure() {
        let said = |text: &str, error: bool| json!({ "isError": error, "content": [{ "type": "text", "text": text }] });
        let answer = |result: &Value| mcp_answer(&Ran { stdout: json!({ "id": 2, "result": result }).to_string(), ..Ran::default() });
        for none in [said("Unknown tool: hover", true), json!({ "isError": true, "structuredContent": { "code": "unknown_tool" } }), json!({ "structuredContent": { "refusal": { "code": "unknown_tool" } } })] {
            assert_eq!(answer(&none), Mcp::NoTool, "{none}");
        }
        for some in [said("Unknown tool: hover", false), said("no window", true), said("the page says Unknown tool: x", true), said("Unknown \u{e9}\u{e9}\u{e9}", true)] {
            assert_eq!(answer(&some), Mcp::Answer(some.clone()), "{some}");
        }
        assert!(refused_arguments(&json!({ "structuredContent": { "code": "invalid_arguments" } })) && refused_arguments(&json!({ "structuredContent": { "refusal": { "code": "invalid_arguments" } } })));
        assert!(!refused_arguments(&json!({ "structuredContent": { "code": "stale" } })) && !refused_arguments(&said("invalid_arguments", true)));
    }

    #[test]
    fn only_a_picture_is_passed_on_as_one() {
        let of = |images: Value| tool_answer(&json!({ "content": images }));
        let image = |mime: &str| json!({ "type": "image", "mimeType": mime, "data": "AAAA" });
        for (mime, kept) in [("image/png", "image/png"), ("IMAGE/JPEG", "image/jpeg"), ("image/webp", "image/webp")] {
            assert_eq!(of(json!([image(mime)])).image_mime.as_deref(), Some(kept), "{mime}");
        }
        for not in ["image/svg+xml", "text/html", "image/png; x=<script>", ""] {
            let answer = of(json!([image(not)]));
            assert_eq!((answer.image_base64, answer.image_mime), (None, None), "{not}");
        }
        assert_eq!(of(json!([image("image/svg+xml"), image("image/png")])).image_mime.as_deref(), Some("image/png"), "the first that is one");
        assert_eq!(of(json!([{ "type": "image", "data": "AAAA" }])).image_base64, None, "a kind not said, and no PNG");
    }

    #[test]
    fn what_a_command_said_is_cut_with_no_part_of_a_key_left() {
        let ran = Ran { stderr: format!("https://a?_token=abcdef{}", "x".repeat(495)), exit: 1, ..Ran::default() };
        assert!(!ran.why().contains("abcdef"), "{}", ran.why());
    }

    /// Nothing is sent once the time is up: an action that never left is a
    /// plain `timeout`, not one that may have been done.
    #[test]
    fn an_action_out_of_time_is_never_sent() {
        let mock = pill_sandbox_sdk::testing::MockApi::start(|_| pill_sandbox_sdk::testing::Reply::json(200, json!({ "exitCode": 0 })));
        let api = client(&mock.url, "ibk_test_0123456789abcdef").unwrap();
        let env = Env::from_process();
        for left in [Duration::ZERO, Duration::from_millis(150)] {
            let fail = shell(&api, &env, "m_1", "xdotool click 1", None, Does::Acts, &Deadline::within(left, "screen-action")).unwrap_err();
            assert_eq!(fail.code, "timeout", "{}", fail.message);
        }
        assert!(mock.seen().is_empty(), "{:?}", mock.seen());
    }

    #[test]
    fn the_front_window_is_the_one_drawn_last() {
        let listed = json!({ "windows": [{ "app_name": "XTerm", "pid": 1, "z_index": 0 }, { "app_name": "Chromium", "pid": 2, "z_index": 2 }, { "app_name": "xterm", "pid": 3, "z_index": 1 }, { "app_name": "Hidden", "pid": 4, "z_index": 9, "is_on_screen": false }] });
        let pid = |app: Option<&str>| front_window(&listed, app).map(|w| w["pid"].clone());
        assert_eq!((pid(None), pid(Some("XTERM")), pid(Some("gimp"))), (Some(json!(2)), Some(json!(3)), None));
        assert_eq!(front_window(&json!({}), None), None);
    }

    #[test]
    fn a_desktop_reads_as_it_stands() {
        let read = |v: Value| Desktop::read(&v, str::to_owned);
        let vm = read(json!({ "installed": true, "running": true, "kind": "vm", "os": "windows", "controller": "human", "yours": true, "agentPausable": false }));
        assert!(!vm.human() && vm.shared() && vm.driver() == "agent" && vm.os == Some(Os::Windows), "every viewer's is no takeover");
        let taken = read(json!({ "installed": true, "running": true, "controller": "human", "agentPausable": true }));
        assert!(taken.human() && !taken.agents() && taken.kind == "x11" && taken.agent_pausable);
        for unsaid in [json!({ "running": true }), json!({ "running": true, "controller": "" }), json!({ "running": true, "controller": "robot" })] {
            let now = read(unsaid.clone());
            assert!(!now.agents() && !now.human(), "{unsaid}: neither's, so no agent's");
        }
        // The key is taken out before its end is cut off, never after.
        let key = "ibk_0123456789abcdef";
        let log = format!("{key}{}", "x".repeat(395));
        let cut = Desktop::read(&json!({ "log": log, "controlError": log }), |s| s.replace(key, "[redacted]"));
        for said in [Some(cut.why), cut.control_error] {
            assert!(said.as_ref().is_some_and(|s| s.ends_with(&"x".repeat(395)) && !s.contains("cdef")), "{said:?}");
        }
        assert_eq!(geometry("motd 1 2 3\n1280 800\n"), Some((1280, 800)));
        assert_eq!((geometry("0 800"), geometry("hello"), geometry("")), (None, None, None));
    }

    #[test]
    fn a_viewer_s_socket_is_named_and_its_key_is_not() {
        let answer = vnc("https://api.instabox.sh/", "m_1/../x");
        assert_eq!(answer.ws_url, "wss://api.instabox.sh/v1/machines/m_1%2F..%2Fx/vnc");
        assert_eq!((answer.credential_header.as_deref(), answer.credential_prefix, answer.headers.len()), (Some("X-API-Key"), None, 0));
        assert_eq!(vnc("http://127.0.0.1:9", "m").ws_url, "ws://127.0.0.1:9/v1/machines/m/vnc");
    }

    /// The lines run without a computer-use server, run by a shell whose
    /// `xdotool` says what it was given.
    #[cfg(unix)]
    #[test]
    fn x11_lines_say_what_was_asked() {
        let run = |v: Value| {
            let act = read(v).unwrap();
            let (line, stdin) = x11_line(&act).unwrap();
            let script = format!("xdotool() {{ printf '[%s]' \"$@\"; [ \"$1\" != type ] || cat; }}; {line}");
            let mut child = std::process::Command::new("sh").arg("-c").arg(script).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
            std::io::Write::write_all(child.stdin.as_mut().unwrap(), stdin.unwrap_or_default().as_bytes()).unwrap();
            drop(child.stdin.take());
            String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
        };
        assert_eq!(run(json!({ "action": "double_click", "x": 3, "y": 4 })), "[mousemove][3][4][click][--repeat][2][--delay][80][1]");
        assert_eq!(run(json!({ "action": "click", "x": 3, "y": 4, "button": "middle" })), "[mousemove][3][4][click][2]");
        assert_eq!(run(json!({ "action": "drag", "x": 1, "y": 2, "x2": 3, "y2": 4 })), "[mousemove][1][2][mousedown][1][sleep][0.1][mousemove][3][4][sleep][0.1][mouseup][1]");
        assert_eq!(run(json!({ "action": "scroll", "direction": "left", "amount": 5 })), "[click][--repeat][5][--delay][30][6]");
        assert_eq!(run(json!({ "action": "key", "key": "ctrl+'" })), "[key][--][ctrl+U0027]");
        assert_eq!(run(json!({ "action": "type", "text": "$(id) 'q' \u{e9}\n" })), "[type][--delay][12][--file][-]$(id) 'q' \u{e9}\n");
        assert!(x11_line(&read(json!({ "action": "mcp_tool", "tool": "x" })).unwrap()).is_none());
    }
}
