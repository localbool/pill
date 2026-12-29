//! The Seatbelt profile of a held browser on macOS: nothing, but what is named
//! here. Every other call from elsewhere starts from what macOS lets any
//! program do and has parts taken away
//! ([`crate::integrations::seatbelt_profile`]); a browser runs what a page
//! says, with its own sandbox off, so it starts from nothing.
//!
//! Found by trying each on macOS 27 with Agent Browser 0.45.0, Chrome for
//! Testing 158 and Chrome 159. What is left out is as much the point:
//!
//! - **No window server** (`com.apple.windowserver.active`). macOS asks of the
//!   program that started a process whether it may record the screen or move
//!   the pointer, and that is Pill, which may have been let. With it, a program
//!   in here read every window's title, took a picture of the whole screen and
//!   moved the pointer. Chrome runs without it.
//! - **No preferences** (`com.apple.cfprefsd.*`), which gave every other
//!   program's, to read and to write.
//! - **No word on whom TLS trusts** (`com.apple.trustd.agent`). That service
//!   fetches what a certificate names, from any address and any port of this
//!   machine's too, for whoever asks it about one: a program in here had it ask
//!   this Mac's loopback. Chrome has its own list, and does without.
//! - **No device** (`iokit-open`), so no keyboard, camera or graphics chip:
//!   what a page draws is drawn in software.

use std::path::{Path, PathBuf};

/// macOS's services a browser looks up: LaunchServices' own list of who runs,
/// which it ends without; the one that puts layers together, which it ends
/// without too (it draws into a surface, and a program with no device is given
/// none); and fonts.
const SERVICES: &[&str] = &["com.apple.coreservices.launchservicesd", "com.apple.CARenderServer", "com.apple.fonts"];

/// What the browser `program`'s own processes find one another by, its first
/// one's number after it: one name for each kind there is ([`super::SYSTEM`]
/// and [`super::INSTALLED`]), and none for any other. That kind's alone: with
/// another's, a page that took this one over could take the name the person's
/// own browser is about to start with.
pub(super) fn rendezvous(program: &Path) -> Option<&'static str> {
    match program.file_name()?.to_str()? {
        "Google Chrome for Testing" => Some("com.google.chrome.for.testing.MachPortRendezvousServer."),
        "Google Chrome" => Some("com.google.Chrome.MachPortRendezvousServer."),
        "Chromium" => Some("org.chromium.Chromium.MachPortRendezvousServer."),
        _ => None,
    }
}

/// The system's folders it reads: its libraries and frameworks, its fonts and
/// the time zones. Not `/private/etc`, `/Library`, `/usr/local`,
/// `/opt/homebrew` or `/Users`; and not `/System/Volumes`, where the whole disk
/// is again under another name.
const SYSTEM: &[&str] = &["/System/Library", "/System/Cryptexes", "/System/Volumes/Preboot/Cryptexes", "/usr/lib", "/usr/share", "/Library/Fonts", "/private/var/db/timezone"];

/// The devices it reads, and those it writes too.
const DEVICES_READ: &[&str] = &["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];
const DEVICES_WRITTEN: &[&str] = &["/dev/null", "/dev/zero", "/dev/dtracehelper"];

/// The links at the top of the disk other paths go through, looked up and never
/// read.
const LINKS: &[&str] = &["/etc", "/tmp", "/var", "/private/var", "/private/etc", "/private/etc/localtime"];

/// What one call that drives a browser has. Each path by every name it has
/// (`/var/tmp/x`, `/private/var/tmp/x`).
#[derive(Debug, Default)]
pub(super) struct Walls {
    /// Its two folders: read, written, and Unix sockets made and reached there.
    pub(super) own: Vec<PathBuf>,
    /// Read, never run from.
    pub(super) read: Vec<PathBuf>,
    /// The programs it runs, and the folders it runs from.
    pub(super) exec_files: Vec<PathBuf>,
    pub(super) exec_dirs: Vec<PathBuf>,
    /// The ports on this machine it connects to: each one the node listens on.
    pub(super) reach: Vec<u16>,
    /// The one port it listens on, and does not connect to.
    pub(super) serve: Option<u16>,
    /// What its browser's processes find one another by ([`rendezvous`]).
    pub(super) rendezvous: Option<&'static str>,
    /// Its marks: names of no service, which say whose its processes are
    /// (`macos.rs`).
    pub(super) marks: Vec<String>,
}

fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `(kind "a") (kind "b")`: none for no names, which in a rule would be every
/// one, so [`rule`] leaves such a rule out.
fn each<T: AsRef<Path>>(kind: &str, paths: &[T]) -> Vec<String> {
    paths.iter().map(|path| format!("({kind} {})", quoted(&path.as_ref().to_string_lossy()))).collect()
}

fn rule(rules: &mut String, verb: &str, what: Vec<String>) {
    if !what.is_empty() {
        rules.push_str(&format!("({verb} {})\n", what.join(" ")));
    }
}

/// The profile. The last rule that matches wins.
///
/// One that lets nothing through where a path has a control character in it (a
/// line's end, above all): nothing of Pill's has, and none is ever written into
/// a rule.
pub(super) fn profile(walls: &Walls) -> String {
    let paths = walls.own.iter().chain(&walls.read).chain(&walls.exec_files).chain(&walls.exec_dirs);
    if paths.map(|path| path.to_string_lossy()).any(|path| path.chars().any(char::is_control)) {
        return "(version 1)\n(deny default)\n".into();
    }
    let read: Vec<PathBuf> = walls.own.iter().chain(&walls.read).chain(&walls.exec_files).chain(&walls.exec_dirs).cloned().collect();
    // The folders above what it has: looked up on the way, never listed.
    let mut above: Vec<PathBuf> = LINKS.iter().map(PathBuf::from).collect();
    for dir in read.iter().map(PathBuf::as_path).chain(SYSTEM.iter().map(Path::new)).flat_map(|path| path.ancestors().skip(1)) {
        if !above.iter().any(|known| known == dir) {
            above.push(dir.to_path_buf());
        }
    }
    let mut rules = String::from("(version 1)\n(deny default)\n");
    rules.push_str("(allow process-fork)\n");
    rule(&mut rules, "allow process-exec*", [each("literal", &walls.exec_files), each("subpath", &walls.exec_dirs)].concat());
    // `(deny default)` leaves both of these open, so each is said. Every call
    // is a sandbox of its own: none signals, or looks into, another's.
    rules.push_str("(deny process-info*)\n(allow process-info* (target same-sandbox))\n(deny signal)\n(allow signal (target same-sandbox))\n");
    // The arguments and environment of the user's other processes, and their
    // names, are read this way too.
    rules.push_str("(allow sysctl-read)\n(deny sysctl-read (sysctl-name-prefix \"kern.procargs\") (sysctl-name-prefix \"kern.proc.\"))\n");
    rule(&mut rules, "allow file-read-metadata", [each("literal", &above), each("literal", DEVICES_WRITTEN)].concat());
    rule(&mut rules, "allow file-read* file-test-existence", [each("subpath", SYSTEM), each("subpath", &read), each("literal", &["/"]), each("literal", DEVICES_READ)].concat());
    rule(&mut rules, "allow file-map-executable", [each("subpath", &SYSTEM[..4]), each("literal", &walls.exec_files), each("subpath", &walls.exec_dirs)].concat());
    rule(&mut rules, "allow file-write*", each("subpath", &walls.own));
    rule(&mut rules, "allow file-write-data file-ioctl", each("literal", DEVICES_WRITTEN));
    // No other file is ever given a name in its folders, where it would be read
    // as its own.
    rules.push_str("(deny file-link)\n");
    let names = |kind: &str, names: &[&str]| names.iter().map(|name| format!("({kind} {})", quoted(name))).collect::<Vec<_>>();
    let own_names: Vec<&str> = walls.rendezvous.into_iter().collect();
    let marks: Vec<&str> = walls.marks.iter().map(String::as_str).collect();
    rule(&mut rules, "allow mach-lookup", [names("global-name", SERVICES), names("global-name-prefix", &own_names), names("global-name", &marks)].concat());
    rule(&mut rules, "allow mach-register", names("global-name-prefix", &own_names));
    rule(&mut rules, "allow network-outbound", walls.reach.iter().map(|port| format!("(remote tcp \"localhost:{port}\")")).collect());
    rule(&mut rules, "allow network-bind network-inbound", walls.serve.iter().map(|port| format!("(local tcp \"localhost:{port}\")")).collect());
    let sockets = |end: &str| each("subpath", &walls.own).into_iter().map(|folder| format!("({end} unix-socket {folder})")).collect::<Vec<_>>();
    rule(&mut rules, "allow network-bind network-inbound", sockets("local"));
    rule(&mut rules, "allow network-outbound", sockets("remote"));
    rules
}
