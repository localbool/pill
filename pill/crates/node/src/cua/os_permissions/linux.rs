//! Linux: which desktop the node runs in, and on Wayland whether the
//! desktop's portal can grant the screen and input
//! (`org.freedesktop.portal.ScreenCast`, `RemoteDesktop`). Read from the
//! environment and over the session bus with the system's own tools
//! (`dbus-send`, else `gdbus`): no crate. Only the driver can ask for the
//! portal's grant, from the session it uses ([`Asked::ByDriver`]).

use std::ffi::OsStr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::{Asked, Desktop, Facts, LinuxFacts, OsPermissionProbe, PortalFact};

/// How long a bus tool has to answer.
const BUS_WAIT: Duration = Duration::from_secs(3);
/// The portal is looked for again at most this often.
const PORTAL_EVERY: Duration = Duration::from_secs(60);

/// The desktop the environment says this process runs in.
pub fn desktop_of(env: &dyn Fn(&str) -> Option<String>) -> Desktop {
    let set = |name: &str| env(name).is_some_and(|value| !value.trim().is_empty());
    let session = env("XDG_SESSION_TYPE").unwrap_or_default().trim().to_ascii_lowercase();
    if session == "wayland" || set("WAYLAND_DISPLAY") {
        Desktop::Wayland
    } else if session == "x11" || set("DISPLAY") {
        Desktop::X11
    } else {
        Desktop::None
    }
}

/// What a bus tool's answer to `Properties.Get(<portal interface>,
/// version)` says of the portal: `Ok(stdout)` when it answered, `Err(stderr)`
/// when it refused, `None` when no tool could be run.
pub fn portal_of(answers: &[Option<Result<String, String>>]) -> PortalFact {
    if answers.iter().any(Option::is_none) {
        return PortalFact::Unknown;
    }
    let missing = |why: &str| {
        let why = why.to_ascii_lowercase();
        ["unknowninterface", "unknown interface", "no such interface", "invalidargs", "serviceunknown", "not provided", "unknownproperty", "no such property"].iter().any(|said| why.contains(said))
    };
    let mut all = true;
    for answer in answers.iter().flatten() {
        match answer {
            Ok(_) => {}
            Err(why) if missing(why) => all = false,
            Err(_) => return PortalFact::Unknown,
        }
    }
    if all { PortalFact::Available } else { PortalFact::Missing }
}

/// Runs `program`, found in the absolute entries of `search` (a `PATH`) alone.
fn run(program: &str, args: &[&str], search: &OsStr) -> Option<Result<String, String>> {
    let mut child = pill_git_confine::system_program(program, search)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + BUS_WAIT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Some(Err("timed out".into()));
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    Some(if out.status.success() { Ok(text(&out.stdout)) } else { Err(text(&out.stderr)) })
}

/// Asks the session bus for one portal interface's version, with the tools
/// `search` (a `PATH`) has.
fn portal_interface(interface: &str, search: &OsStr) -> Option<Result<String, String>> {
    let dest = "org.freedesktop.portal.Desktop";
    let path = "/org/freedesktop/portal/desktop";
    let string_interface = format!("string:{interface}");
    run("dbus-send", &["--session", "--print-reply=literal", "--reply-timeout=2000", &format!("--dest={dest}"), path, "org.freedesktop.DBus.Properties.Get", &string_interface, "string:version"], search)
        .or_else(|| run("gdbus", &["call", "--session", "--timeout", "2", "--dest", dest, "--object-path", path, "--method", "org.freedesktop.DBus.Properties.Get", interface, "version"], search))
}

#[derive(Default)]
struct Kept {
    portal: Option<(PortalFact, Instant)>,
}

pub struct LinuxProbe {
    kept: Mutex<Kept>,
}

impl LinuxProbe {
    pub fn new() -> Self {
        Self { kept: Mutex::default() }
    }

    /// Whether the portal is there: looked for again at most every
    /// [`PORTAL_EVERY`], or at once when the member asked (`fresh`).
    fn portal(&self, fresh: bool) -> PortalFact {
        if let Some((fact, at)) = self.kept.lock().unwrap_or_else(std::sync::PoisonError::into_inner).portal
            && !fresh
            && at.elapsed() < PORTAL_EVERY
            && fact != PortalFact::Unknown
        {
            return fact;
        }
        let search = std::env::var_os("PATH").unwrap_or_default();
        let fact = portal_of(&["org.freedesktop.portal.ScreenCast", "org.freedesktop.portal.RemoteDesktop"].map(|interface| portal_interface(interface, &search)));
        self.kept.lock().unwrap_or_else(std::sync::PoisonError::into_inner).portal = Some((fact, Instant::now()));
        fact
    }
}

impl Default for LinuxProbe {
    fn default() -> Self {
        Self::new()
    }
}

impl OsPermissionProbe for LinuxProbe {
    fn probe(&self, asked: bool) -> Facts {
        let desktop = desktop_of(&|name| std::env::var(name).ok());
        let portal = if desktop == Desktop::Wayland { self.portal(asked) } else { PortalFact::Unknown };
        // Whether it was granted is the driver's to say: the runtime reads
        // it from the driver's own report.
        Facts::Linux(LinuxFacts { desktop, portal, granted: None })
    }

    fn open_settings(&self, permission: &str) -> Result<(), String> {
        Err(format!("this desktop has no settings pane for `{permission}`"))
    }

    fn request(&self, permission: &str) -> Result<Asked, String> {
        match permission {
            pill_proto::cua::permission::SCREEN_AND_INPUT => Ok(Asked::ByDriver),
            other => Err(format!("this desktop has no question to ask for `{other}`")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env_of(vars: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let vars: HashMap<String, String> = vars.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        move |name| vars.get(name).cloned()
    }

    #[test]
    fn the_desktop_is_read_from_the_session() {
        assert_eq!(desktop_of(&env_of(&[("DISPLAY", ":0")])), Desktop::X11);
        assert_eq!(desktop_of(&env_of(&[("XDG_SESSION_TYPE", "x11")])), Desktop::X11);
        assert_eq!(desktop_of(&env_of(&[("WAYLAND_DISPLAY", "wayland-0"), ("DISPLAY", ":0")])), Desktop::Wayland, "Xwayland's DISPLAY too: still Wayland");
        assert_eq!(desktop_of(&env_of(&[("XDG_SESSION_TYPE", "Wayland")])), Desktop::Wayland);
        assert_eq!(desktop_of(&env_of(&[("XDG_SESSION_TYPE", "tty")])), Desktop::None);
        assert_eq!(desktop_of(&env_of(&[("DISPLAY", " ")])), Desktop::None);
        assert_eq!(desktop_of(&env_of(&[])), Desktop::None, "a server");
    }

    #[test]
    fn the_portal_is_read_from_the_bus_answers() {
        let ok = || Some(Ok("uint32 2".to_owned()));
        assert_eq!(portal_of(&[ok(), ok()]), PortalFact::Available);
        let missing = || Some(Err("Error org.freedesktop.DBus.Error.UnknownInterface: No such interface".to_owned()));
        assert_eq!(portal_of(&[ok(), missing()]), PortalFact::Missing);
        assert_eq!(portal_of(&[Some(Err("Error org.freedesktop.DBus.Error.ServiceUnknown: The name is not activatable".into())), missing()]), PortalFact::Missing);
        assert_eq!(portal_of(&[ok(), Some(Err("timed out".into()))]), PortalFact::Unknown, "a bus that did not answer says nothing");
        assert_eq!(portal_of(&[ok(), None]), PortalFact::Unknown, "no tool to ask with");
    }

    /// Neither tool is one planted in the folder the node stands in, by a
    /// `PATH` that has it.
    #[test]
    fn the_bus_is_asked_by_no_tool_planted_in_the_current_folder() {
        use pill_git_confine::testing::write_program;
        // A folder of this process's own current one, so a relative entry names it.
        let name = format!("target/pill-portal-planted-{}", std::process::id());
        let planted = std::env::current_dir().unwrap().join(&name);
        let host = planted.join("host");
        for tool in ["dbus-send", "gdbus"] {
            write_program(&planted.join(tool), "echo planted");
            write_program(&host.join(tool), &format!("echo {tool} \"$(pwd -P)\" \"$PATH\""));
        }
        let h = host.display();
        let asked = |search: &str| portal_interface("org.freedesktop.portal.ScreenCast", OsStr::new(search)).and_then(Result::ok);
        for search in [format!("{name}:{h}"), format!("./{name}::{h}:.")] {
            assert_eq!(asked(&search), Some(format!("dbus-send / {h}\n")), "{search}");
        }
        // With no `dbus-send` of the system's, `gdbus`, and still none planted.
        if !std::path::Path::new("/usr/bin/dbus-send").exists() {
            std::fs::remove_file(host.join("dbus-send")).unwrap();
            assert_eq!(asked(&format!("{name}:{h}")), Some(format!("gdbus / {h}\n")));
        }
        assert_ne!(asked(&name).as_deref(), Some("planted\n"));
        std::fs::remove_dir_all(&planted).unwrap();
    }

    #[test]
    fn only_the_portal_grant_is_asked_and_by_the_driver() {
        let probe = LinuxProbe::new();
        assert_eq!(probe.request("screen_and_input"), Ok(Asked::ByDriver));
        assert!(probe.request("accessibility").is_err());
        assert!(probe.open_settings("screen_and_input").is_err());
    }
}
