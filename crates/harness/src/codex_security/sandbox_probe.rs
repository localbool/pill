//! Whether Codex's own Linux sandbox (bubblewrap in a user namespace) can
//! start here. In a restricted cloud VM or container (Pill's Cloud
//! Sandboxes, boat.dev) nested user namespaces are often refused (`EPERM`):
//! every sandboxed command would fail. Probed once; where it cannot start,
//! a run degrades instead of crashing ([`plan`]): full access runs against
//! Pill's outer VM boundary as it always does (`danger-full-access` needs no
//! sandbox), and every other run keeps to strict read-only tools (no shell,
//! no patch, no code execution), the plugin's MCP tools and Pill's own.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use zeron_proto::{AccessMode, RunRequest, SandboxLevel};

/// What the probe found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Nesting {
    /// Codex's sandbox can start (or nothing here says it cannot).
    Available,
    /// It cannot: why, for the diagnostic log.
    Unavailable(String),
}

/// How a run's commands are kept to what it may do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// Codex's own sandbox, as for Codex.
    Native,
    /// Full access, no sandbox to start: Pill's VM is the boundary.
    OuterBoundary,
    /// No sandbox can start and the run may not have full access: every
    /// tool that runs commands or writes is switched off.
    StrictReadOnlyTools,
}

/// `thread/start` feature flags [`Plan::StrictReadOnlyTools`] switches off:
/// every Codex tool that runs a command, executes code or writes a file.
pub const WRITING_TOOLS: [&str; 8] = [
    "features.shell_tool",
    "features.unified_exec",
    "features.apply_patch_freeform",
    "features.js_repl",
    "features.code_mode_host",
    "features.computer_use",
    "features.browser_use",
    "features.browser_use_external",
];

/// The plan for `request` where the probe found `nesting`.
pub fn plan(nesting: &Nesting, request: &RunRequest) -> Plan {
    if *nesting == Nesting::Available {
        return Plan::Native;
    }
    let full = request.auto_approve || request.access == AccessMode::FullAccess;
    if full && request.sandbox != SandboxLevel::ReadOnly { Plan::OuterBoundary } else { Plan::StrictReadOnlyTools }
}

/// [`Plan::StrictReadOnlyTools`]' overrides.
pub fn strict_overrides() -> Vec<(String, serde_json::Value)> {
    WRITING_TOOLS.iter().map(|key| ((*key).to_owned(), false.into())).collect()
}

/// This machine's answer, probed once: `extra` (asked only then) names
/// folders searched for `bwrap` ahead of PATH (the install's `codex-path`,
/// where a bundled Codex keeps its own).
pub fn nesting(extra: impl FnOnce() -> Vec<PathBuf>) -> &'static Nesting {
    static PROBED: OnceLock<Nesting> = OnceLock::new();
    PROBED.get_or_init(|| {
        let found = probe(extra());
        if let Nesting::Unavailable(why) = &found {
            tracing::warn!(
                target: "zeron_harness::codex_security",
                %why,
                "Codex's Linux sandbox cannot start here (nested user namespaces refused): full-access runs keep to the outer VM boundary, every other run to read-only tools"
            );
        }
        found
    })
}

/// What `bwrap` is run with: a user and a network namespace, `/` read-only
/// and a fresh `/proc`, as Codex's sandbox asks for them.
const BWRAP_ARGS: [&str; 13] = ["--unshare-user", "--unshare-pid", "--unshare-net", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--die-with-parent", "--", "true"];
/// What `unshare` is run with where there is no `bwrap`.
const UNSHARE_ARGS: [&str; 5] = ["--user", "--map-root-user", "--mount", "--net", "true"];

#[cfg(target_os = "linux")]
fn probe(extra: Vec<PathBuf>) -> Nesting {
    let read = |path: &str| std::fs::read_to_string(path).ok().map(|s| s.trim().to_owned());
    let find = |name: &str| {
        extra.iter().map(|dir| dir.join(name)).find(|path| path.is_file()).or_else(|| crate::executable::find_on_paths(name, Vec::new()))
    };
    probe_with(&read, &find, &run_probe)
}

#[cfg(not(target_os = "linux"))]
fn probe(_extra: Vec<PathBuf>) -> Nesting {
    // Seatbelt (macOS) and Windows' own sandbox need no user namespace.
    Nesting::Available
}

/// The probe, its machine given: kernel settings (`read`), where a
/// program is (`find`) and how one runs (`run`). Fails closed: with
/// neither `bwrap` nor `unshare` to try, nothing says the sandbox starts.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn probe_with(read: &impl Fn(&str) -> Option<String>, find: &impl Fn(&str) -> Option<PathBuf>, run: &impl Fn(&Path, &[&str]) -> Nesting) -> Nesting {
    if let Some(why) = sysctl_refusal(read) {
        return Nesting::Unavailable(why);
    }
    if let Some(bwrap) = find("bwrap") {
        return run(&bwrap, &BWRAP_ARGS);
    }
    if let Some(unshare) = find("unshare") {
        return run(&unshare, &UNSHARE_ARGS);
    }
    Nesting::Unavailable("neither bubblewrap nor unshare is here to try a user namespace with".into())
}

/// A kernel setting that refuses unprivileged user namespaces outright, or
/// (AppArmor's restriction, Ubuntu 24.04 and newer) to every program no
/// profile allows.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn sysctl_refusal(read: &impl Fn(&str) -> Option<String>) -> Option<String> {
    if read("/proc/sys/kernel/unprivileged_userns_clone").as_deref() == Some("0") {
        return Some("kernel.unprivileged_userns_clone = 0".into());
    }
    if read("/proc/sys/user/max_user_namespaces").as_deref() == Some("0") {
        return Some("user.max_user_namespaces = 0".into());
    }
    if read("/proc/sys/kernel/apparmor_restrict_unprivileged_userns").as_deref() == Some("1") {
        return Some("kernel.apparmor_restrict_unprivileged_userns = 1".into());
    }
    None
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn run_probe(program: &Path, args: &[&str]) -> Nesting {
    let child = std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(e) => return Nesting::Unavailable(format!("{} did not start: {e}", program.display())),
    };
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Nesting::Available,
            Ok(Some(status)) => {
                let mut err = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    use std::io::Read;
                    let _ = stderr.by_ref().take(512).read_to_string(&mut err);
                }
                return Nesting::Unavailable(format!("{} exited {status}: {}", program.display(), err.trim()));
            }
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            Ok(None) | Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Nesting::Unavailable(format!("{} did not answer within 5 s", program.display()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(access: AccessMode, sandbox: SandboxLevel, auto_approve: bool) -> RunRequest {
        let mut r = crate::codex_security::test_request();
        r.access = access;
        r.sandbox = sandbox;
        r.auto_approve = auto_approve;
        r
    }

    #[test]
    fn where_codexs_sandbox_cannot_start_a_run_degrades_never_escalates() {
        let refused = Nesting::Unavailable("EPERM".into());
        let full = request(AccessMode::FullAccess, SandboxLevel::DangerFullAccess, false);
        let auto_approved = request(AccessMode::Supervised, SandboxLevel::WorkspaceWrite, true);
        let reader = request(AccessMode::FullAccess, SandboxLevel::ReadOnly, false);
        let supervised = request(AccessMode::Supervised, SandboxLevel::WorkspaceWrite, false);
        let auto = request(AccessMode::Auto, SandboxLevel::WorkspaceWrite, false);
        for r in [&full, &auto_approved, &reader, &supervised, &auto] {
            assert_eq!(plan(&Nesting::Available, r), Plan::Native);
        }
        assert_eq!(plan(&refused, &full), Plan::OuterBoundary);
        assert_eq!(plan(&refused, &auto_approved), Plan::OuterBoundary);
        // A read-only run, even with full access, and every asking mode:
        // never more than it was, its writing tools off.
        for r in [&reader, &supervised, &auto] {
            assert_eq!(plan(&refused, r), Plan::StrictReadOnlyTools);
        }
        let off = strict_overrides();
        for key in ["features.shell_tool", "features.unified_exec", "features.apply_patch_freeform"] {
            assert!(off.contains(&(key.to_owned(), false.into())), "{key}");
        }
    }

    fn kernel(settings: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |path: &str| settings.iter().find(|(p, _)| *p == path).map(|(_, v)| (*v).to_owned())
    }

    #[test]
    fn a_kernel_that_refuses_user_namespaces_is_read_as_such() {
        assert!(sysctl_refusal(&kernel(&[("/proc/sys/kernel/unprivileged_userns_clone", "0"), ("/proc/sys/user/max_user_namespaces", "1000")])).is_some());
        assert!(sysctl_refusal(&kernel(&[("/proc/sys/user/max_user_namespaces", "0")])).is_some());
        // Review 1 P2-5: AppArmor's restriction refuses them too.
        let apparmor = sysctl_refusal(&kernel(&[("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "1")])).unwrap();
        assert!(apparmor.contains("apparmor"), "{apparmor}");
        assert_eq!(sysctl_refusal(&kernel(&[("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "0"), ("/proc/sys/user/max_user_namespaces", "63000")])), None);
        assert_eq!(sysctl_refusal(&kernel(&[])), None);
    }

    /// Review 1 P2-5: the bundled `bwrap` is tried first, with the flags
    /// Codex's sandbox needs; `unshare` where there is none; and with
    /// neither, the probe fails closed. A kernel refusal needs no program.
    #[test]
    fn the_probe_tries_the_bundled_bwrap_first_and_fails_closed_with_no_prober() {
        let ran = std::sync::Mutex::new(Vec::<(PathBuf, Vec<String>)>::new());
        let run = |program: &Path, args: &[&str]| {
            ran.lock().unwrap().push((program.to_owned(), args.iter().map(|a| (*a).to_owned()).collect()));
            Nesting::Available
        };
        let open = kernel(&[]);
        let bundled = |name: &str| (name == "bwrap").then(|| PathBuf::from("/pkg/codex-path/bwrap"));
        assert_eq!(probe_with(&open, &bundled, &run), Nesting::Available);
        let (program, args) = ran.lock().unwrap().pop().unwrap();
        assert_eq!(program, Path::new("/pkg/codex-path/bwrap"));
        for flag in ["--unshare-user", "--unshare-net", "--proc", "--ro-bind"] {
            assert!(args.iter().any(|a| a == flag), "{flag}: {args:?}");
        }
        assert_eq!(args.last().map(String::as_str), Some("true"));
        let only_unshare = |name: &str| (name == "unshare").then(|| PathBuf::from("/usr/bin/unshare"));
        assert_eq!(probe_with(&open, &only_unshare, &run), Nesting::Available);
        assert_eq!(ran.lock().unwrap().pop().unwrap().1, ["--user", "--map-root-user", "--mount", "--net", "true"]);
        let none = |_: &str| None;
        assert!(matches!(probe_with(&open, &none, &run), Nesting::Unavailable(why) if why.contains("neither")));
        let refused = kernel(&[("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "1")]);
        assert!(matches!(probe_with(&refused, &bundled, &run), Nesting::Unavailable(_)));
        assert!(ran.lock().unwrap().is_empty(), "nothing run once the kernel says no");
    }

    #[test]
    #[cfg(unix)]
    fn a_probe_that_fails_is_unavailable_never_a_crash() {
        assert_eq!(run_probe(Path::new("/bin/sh"), &["-c", "exit 0"]), Nesting::Available);
        assert!(matches!(run_probe(Path::new("/bin/sh"), &["-c", "echo 'bwrap: setting up uid map: Permission denied' >&2; exit 1"]), Nesting::Unavailable(why) if why.contains("Permission denied")));
        assert!(matches!(run_probe(Path::new("/nonexistent/bwrap"), &[]), Nesting::Unavailable(_)));
    }
}
