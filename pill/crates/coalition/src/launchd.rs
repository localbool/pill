//! How a worker is started: as a launchd job of its own on macOS (so a
//! coalition of its own), or directly as a child (tests, and anywhere
//! without launchd).
//!
//! A worker's job is a LaunchAgent in the user's `gui/<uid>` domain,
//! loaded from a plist written for the moment of `launchctl bootstrap` and
//! removed after: `ProcessType=Interactive` (the scheduler's most generous
//! class for a background job), `AbandonProcessGroup` (launchd does not
//! kill what the worker started when the worker exits; the worker ends its
//! children itself), `RunAtLoad`, and no `KeepAlive` (the pool restarts a
//! worker, not launchd).

use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::collections::HashMap;
#[cfg(unix)]
use std::io;
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
#[cfg(unix)]
use std::sync::Mutex;
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use std::ffi::OsStr;

use sha2::{Digest, Sha256};

/// The labels' prefix: `dev.pill.node.coalition.<8 hex>.<slot>`.
pub const LABEL_PREFIX: &str = "dev.pill.node.coalition";

/// One worker to start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkerLaunch {
    pub label: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    /// The worker's environment (launchd gives a job almost none).
    pub env: Vec<(String, String)>,
    /// Where the worker's stdout and stderr go; nowhere when `None`.
    pub log: Option<PathBuf>,
    /// The worker's soft open-file limit, as the job's
    /// `SoftResourceLimits/NumberOfFiles` (the worker also sets it itself
    /// from `--nofile`). launchd's own default is 256.
    pub nofile: Option<u64>,
    /// Where a launchd backend writes the job's plist for the moment it
    /// loads it: a private folder.
    pub plist_path: PathBuf,
}

/// The plist of a worker's job, every string XML-escaped.
pub type WorkerPlist = String;

/// A worker's label: the same for the same data folder and slot, apart for
/// different data folders (two nodes on one Mac).
pub fn label_for(data_dir: &Path, slot: usize) -> String {
    format!("{}{slot}", label_prefix_for(data_dir))
}

/// What every worker label of this data folder starts with,
/// `dev.pill.node.coalition.<8 hex>.`, whatever its slot. Ask it while the
/// folder still exists: the hash is of its canonical path.
pub fn label_prefix_for(data_dir: &Path) -> String {
    let canonical = std::fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let digest = Sha256::digest(canonical.as_os_str().as_encoded_bytes());
    format!("{LABEL_PREFIX}.{}.", hex(&digest[..4]))
}

/// The labels of the jobs in a `launchctl print <domain>` printout (its
/// `services = { .. }` block, one `<pid> <status> <TAB><label>` line per
/// job) that start with `prefix`. Every other block (endpoints, disabled
/// services, unmanaged processes, ..) names things that are not loaded
/// jobs, and is passed over.
pub fn labels_in_domain(print: &str, prefix: &str) -> Vec<String> {
    let mut labels = Vec::new();
    let mut lines = print.lines();
    if !lines.any(|line| line.trim() == "services = {") {
        return labels;
    }
    for line in lines {
        if line.trim() == "}" {
            break;
        }
        // `<pid> <status>` (`-`, a code, or `(pe)` and the like), a tab,
        // then the label.
        let Some((columns, label)) = line.trim_start().rsplit_once('\t') else {
            continue;
        };
        if columns.split_whitespace().count() != 2 {
            continue;
        }
        let label = label.trim();
        if label.starts_with(prefix) && label.len() > prefix.len() {
            labels.push(label.to_owned());
        }
    }
    labels
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether XML 1.0 allows this character in a document at all.
fn xml_allows(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r')
        || ('\u{20}'..='\u{D7FF}').contains(&c)
        || ('\u{E000}'..='\u{FFFD}').contains(&c)
        || c >= '\u{10000}'
}

/// Escape the five characters XML gives meaning to, and drop the ones it
/// does not allow at all (control characters but tab and newlines), which
/// would make the whole plist unreadable.
pub fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if xml_allows(c) => out.push(c),
            _ => {}
        }
    }
    out
}

/// The plist of a worker's LaunchAgent.
pub fn render_worker_plist(launch: &WorkerLaunch) -> WorkerPlist {
    let mut args = format!(
        "      <string>{}</string>\n",
        xml_escape(&launch.program.to_string_lossy())
    );
    for arg in &launch.args {
        args.push_str(&format!("      <string>{}</string>\n", xml_escape(arg)));
    }
    let mut env = String::new();
    for (key, value) in &launch.env {
        env.push_str(&format!(
            "      <key>{}</key><string>{}</string>\n",
            xml_escape(key),
            xml_escape(value)
        ));
    }
    let log = match &launch.log {
        Some(path) => {
            let path = xml_escape(&path.to_string_lossy());
            format!(
                "    <key>StandardOutPath</key><string>{path}</string>\n    <key>StandardErrorPath</key><string>{path}</string>\n"
            )
        }
        None => String::new(),
    };
    let limits = match launch.nofile {
        Some(n) if n > 0 => format!(
            "    <key>SoftResourceLimits</key>\n    <dict>\n      <key>NumberOfFiles</key><integer>{n}</integer>\n    </dict>\n"
        ),
        _ => String::new(),
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>{label}</string>
    <key>ProgramArguments</key>
    <array>
{args}    </array>
    <key>EnvironmentVariables</key>
    <dict>
{env}    </dict>
    <key>ProcessType</key><string>Interactive</string>
    <key>AbandonProcessGroup</key><true/>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><false/>
{limits}{log}  </dict>
</plist>
"#,
        label = xml_escape(&launch.label),
    )
}

/// Starts and stops workers.
pub trait LaunchdBackend: Send + Sync {
    /// Start a worker, replacing any job of the same label first.
    #[cfg(unix)]
    fn start(&self, launch: &WorkerLaunch) -> io::Result<()>;
    /// Stop the worker of this label, if there is one. Best effort.
    fn stop(&self, label: &str);
}

/// Run a command, giving it `timeout` before it is killed; its stderr in
/// the error when it fails.
#[cfg(any(target_os = "macos", all(unix, test)))]
fn run_bounded(command: Command, timeout: Duration) -> io::Result<()> {
    run_bounded_with(command, timeout, false).map(|_| ())
}

/// [`run_bounded`], and what the command wrote to stdout.
#[cfg(any(target_os = "macos", all(unix, test)))]
fn run_bounded_output(command: Command, timeout: Duration) -> io::Result<String> {
    run_bounded_with(command, timeout, true)
}

#[cfg(any(target_os = "macos", all(unix, test)))]
fn run_bounded_with(mut command: Command, timeout: Duration, capture: bool) -> io::Result<String> {
    use std::io::Read;
    command
        .stdin(Stdio::null())
        .stdout(if capture {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::piped());
    let mut child = command.spawn()?;
    // Read as it comes, so a listing longer than a pipe holds never stalls
    // the command until its time runs out.
    let reader = child.stdout.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut out = Vec::new();
            let _ = pipe.read_to_end(&mut out);
            out
        })
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("{command:?} took over {timeout:?}"),
            ));
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    if status.success() {
        let out = reader
            .map(|reader| reader.join().unwrap_or_default())
            .unwrap_or_default();
        return Ok(String::from_utf8_lossy(&out).into_owned());
    }
    let mut stderr = String::new();
    if let Some(mut pipe) = child.stderr.take() {
        let _ = pipe.read_to_string(&mut stderr);
    }
    Err(io::Error::other(format!(
        "{command:?}: {status}: {}",
        stderr.trim()
    )))
}

/// Workers as LaunchAgents in `gui/<uid>`, through `/bin/launchctl`.
#[cfg(target_os = "macos")]
#[derive(Clone, Debug)]
pub struct RealLaunchd {
    timeout: Duration,
    /// [`RealLaunchd::available`], asked once.
    available: std::sync::Arc<std::sync::OnceLock<bool>>,
}

#[cfg(target_os = "macos")]
impl Default for RealLaunchd {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_os = "macos")]
impl RealLaunchd {
    pub const LAUNCHCTL: &'static str = "/bin/launchctl";

    /// Each `launchctl` call gets 5 seconds.
    pub fn new() -> Self {
        RealLaunchd {
            timeout: Duration::from_secs(5),
            available: Default::default(),
        }
    }

    pub fn domain() -> String {
        // SAFETY: takes nothing and cannot fail.
        format!("gui/{}", unsafe { libc::geteuid() })
    }

    /// Whether this user has a `gui/<uid>` domain to load jobs into (none
    /// over SSH without a login session, for one).
    pub fn available() -> bool {
        let domain = Self::domain();
        let mut command = Command::new(Self::LAUNCHCTL);
        command.args(["print", domain.as_str()]);
        run_bounded(command, Duration::from_secs(5)).is_ok()
    }

    /// [`Self::available`], asked once for this backend (and its clones'
    /// starts): the answer every [`LaunchdBackend::start`] goes by.
    pub fn is_available(&self) -> bool {
        *self.available.get_or_init(Self::available)
    }

    fn launchctl(&self, args: &[&OsStr]) -> io::Result<()> {
        let mut command = Command::new(Self::LAUNCHCTL);
        command.args(args);
        run_bounded(command, self.timeout)
    }

    /// Boot out every job loaded in this user's `gui/<uid>` domain (the
    /// one [`Self::stop`] boots out of, whatever session this runs in: a
    /// plain `launchctl list` over SSH lists another domain) whose label
    /// starts with `prefix` (see [`label_prefix_for`]): the workers a node
    /// that crashed or was killed left loaded. The labels it found.
    pub fn stop_all(&self, prefix: &str) -> io::Result<Vec<String>> {
        let domain = Self::domain();
        let mut command = Command::new(Self::LAUNCHCTL);
        command.args(["print", domain.as_str()]);
        let labels = labels_in_domain(&run_bounded_output(command, self.timeout)?, prefix);
        for label in &labels {
            self.stop(label);
        }
        Ok(labels)
    }
}

#[cfg(target_os = "macos")]
impl LaunchdBackend for RealLaunchd {
    fn start(&self, launch: &WorkerLaunch) -> io::Result<()> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        if !self.is_available() {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("no {} launchd domain to load a worker into", Self::domain()),
            ));
        }
        self.stop(&launch.label);
        let path = &launch.plist_path;
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
        {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(path)?;
            file.write_all(render_worker_plist(launch).as_bytes())?;
            file.sync_all()?;
        }
        let domain = Self::domain();
        let loaded = self.launchctl(&[
            OsStr::new("bootstrap"),
            OsStr::new(&domain),
            path.as_os_str(),
        ]);
        let _ = std::fs::remove_file(path);
        loaded
    }

    fn stop(&self, label: &str) {
        let target = format!("{}/{label}", Self::domain());
        let _ = self.launchctl(&[OsStr::new("bootout"), OsStr::new(&target)]);
    }
}

/// Workers as this process's own children: no coalition of their own, for
/// tests and for platforms without launchd.
#[cfg(unix)]
#[derive(Debug, Default)]
pub struct DirectBackend {
    workers: Mutex<HashMap<String, Child>>,
}

#[cfg(unix)]
impl DirectBackend {
    pub fn new() -> Self {
        Self::default()
    }

    /// The pid of the worker of this label, while it is held.
    pub fn worker_pid(&self, label: &str) -> Option<u32> {
        self.lock().get(label).map(Child::id)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Child>> {
        self.workers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn end(mut child: Child) {
        // SAFETY: a signal to a child not yet waited for, so its pid is still
        // its own.
        unsafe { libc::kill(child.id() as i32, libc::SIGTERM) };
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(unix)]
impl LaunchdBackend for DirectBackend {
    fn start(&self, launch: &WorkerLaunch) -> io::Result<()> {
        self.stop(&launch.label);
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.args)
            .envs(launch.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        match &launch.log {
            Some(path) => {
                let file = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(path)?;
                command.stderr(Stdio::from(file));
            }
            None => {
                command.stderr(Stdio::inherit());
            }
        }
        let child = command.spawn()?;
        self.lock().insert(launch.label.clone(), child);
        Ok(())
    }

    fn stop(&self, label: &str) {
        let child = self.lock().remove(label);
        if let Some(child) = child {
            Self::end(child);
        }
    }
}

#[cfg(unix)]
impl Drop for DirectBackend {
    fn drop(&mut self) {
        let workers: Vec<Child> = self.lock().drain().map(|(_, child)| child).collect();
        for child in workers {
            Self::end(child);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch() -> WorkerLaunch {
        WorkerLaunch {
            label: "dev.pill.node.coalition.0a1b2c3d.0".into(),
            program: "/Applications/Pill & Co/pill-node".into(),
            args: vec![
                "coalition-worker".into(),
                "--socket".into(),
                "/tmp/<x>/w0.sock".into(),
            ],
            env: vec![("PILL_NODE_RUN".into(), "a\"b'c".into())],
            log: Some("/Users/x/.pill/coalition.log".into()),
            nofile: Some(10240),
            plist_path: "/tmp/x.plist".into(),
        }
    }

    #[test]
    fn plist_has_the_keys_and_escapes_everything() {
        let plist = render_worker_plist(&launch());
        assert!(
            plist.contains("<key>Label</key><string>dev.pill.node.coalition.0a1b2c3d.0</string>")
        );
        assert!(plist.contains("<key>ProcessType</key><string>Interactive</string>"));
        assert!(plist.contains("<key>AbandonProcessGroup</key><true/>"));
        assert!(plist.contains("<key>RunAtLoad</key><true/>"));
        assert!(plist.contains("<key>KeepAlive</key><false/>"));
        assert!(plist.contains("<string>/Applications/Pill &amp; Co/pill-node</string>"));
        assert!(plist.contains("<string>coalition-worker</string>"));
        assert!(plist.contains("<string>/tmp/&lt;x&gt;/w0.sock</string>"));
        assert!(plist.contains("<key>PILL_NODE_RUN</key><string>a&quot;b&apos;c</string>"));
        assert!(plist
            .contains("<key>StandardErrorPath</key><string>/Users/x/.pill/coalition.log</string>"));
        // Arguments in order, program first.
        let program = plist.find("pill-node</string>").unwrap();
        let first = plist.find("coalition-worker").unwrap();
        assert!(program < first);
        assert!(plist.contains(
            "<key>SoftResourceLimits</key>\n    <dict>\n      <key>NumberOfFiles</key><integer>10240</integer>\n    </dict>"
        ));
        let bare = render_worker_plist(&WorkerLaunch {
            log: None,
            nofile: None,
            ..launch()
        });
        assert!(!bare.contains("StandardOutPath"));
        assert!(!bare.contains("SoftResourceLimits"));
        let zero = render_worker_plist(&WorkerLaunch {
            nofile: Some(0),
            ..launch()
        });
        assert!(!zero.contains("SoftResourceLimits"));
    }

    #[test]
    fn xml_escape_covers_all_five() {
        assert_eq!(xml_escape(r#"&<>"'x"#), "&amp;&lt;&gt;&quot;&apos;x");
    }

    #[test]
    fn xml_escape_drops_what_xml_forbids() {
        assert_eq!(xml_escape("a\u{0}b\u{1b}c\u{7}d"), "abcd");
        assert_eq!(xml_escape("tab\tnl\ncr\r"), "tab\tnl\ncr\r");
        assert_eq!(xml_escape("\u{FFFE}\u{FFFF}é😀"), "é😀");
    }

    #[test]
    fn labels_are_per_data_folder_and_slot() {
        let a = Path::new("/nonexistent/pill-a");
        let b = Path::new("/nonexistent/pill-b");
        assert_eq!(label_for(a, 3), label_for(a, 3));
        assert_ne!(label_for(a, 3), label_for(a, 4));
        assert_ne!(label_for(a, 3), label_for(b, 3));
        let label = label_for(a, 12);
        let rest = label.strip_prefix("dev.pill.node.coalition.").unwrap();
        let (hash, slot) = rest.split_once('.').unwrap();
        assert_eq!(hash.len(), 8);
        assert!(hash.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(slot, "12");
    }

    #[test]
    fn a_folders_labels_share_its_prefix_and_are_found_in_a_listing() {
        let a = Path::new("/nonexistent/pill-a");
        let prefix = label_prefix_for(a);
        assert!(prefix.starts_with("dev.pill.node.coalition.") && prefix.ends_with('.'));
        assert!(label_for(a, 0).starts_with(&prefix));
        assert!(label_for(a, 11).starts_with(&prefix));
        assert!(!label_for(Path::new("/nonexistent/pill-b"), 0).starts_with(&prefix));
        // As macOS 27's `launchctl print gui/<uid>` prints it (abridged):
        // jobs only in `services`, whatever their status; the same labels
        // in other blocks are not loaded jobs.
        let (a0, a7, a12) = (label_for(a, 0), label_for(a, 7), label_for(a, 12));
        let b0 = label_for(Path::new("/nonexistent/pill-b"), 0);
        let print = format!(
            "gui/501 = {{\n\
             \ttype = login\n\
             \thandle = 501\n\
             \tsecurity context = {{\n\
             \t\tuid = 501\n\
             \t}}\n\
             \n\
             \tservices = {{\n\
             \t\t   26048      - \t{a0}\n\
             \t\t   26005      0 \tdev.pill.node\n\
             \t\t       0    -15 \t{a7}\n\
             \t\t   76791   (pe) \t{a12}\n\
             \t\t       0      0 \t{b0}\n\
             \t\t       0      0 \t{prefix}\n\
             \t}}\n\
             \n\
             \tunmanaged processes = {{\n\
             \t\tcom.apple.xpc.launchd.unmanaged.osascript.48942 = {{\n\
             \t\t\tactive count = 1\n\
             \t\t}}\n\
             \t}}\n\
             \n\
             \tendpoints = {{\n\
             \t\t\"{prefix}99\" = {{\n\
             \t\t\tport = 0x1\n\
             \t\t}}\n\
             \t}}\n\
             \n\
             \tdisabled services = {{\n\
             \t\t\"{prefix}98\" => enabled\n\
             \t}}\n\
             }}\n"
        );
        assert_eq!(labels_in_domain(&print, &prefix), vec![a0, a7, a12]);
        // No services block (an error printed instead): none.
        assert!(labels_in_domain("Bad request.\n", &prefix).is_empty());
    }

    /// The parser against this Mac's own `gui/<uid>` printout: every label
    /// it finds is loaded (`launchctl print gui/<uid>/<label>` knows it).
    #[cfg(target_os = "macos")]
    #[test]
    fn this_macs_domain_printout_parses() {
        let domain = RealLaunchd::domain();
        let mut command = Command::new(RealLaunchd::LAUNCHCTL);
        command.args(["print", domain.as_str()]);
        let Ok(print) = run_bounded_output(command, Duration::from_secs(10)) else {
            // No gui domain (a session over SSH without a login): nothing to
            // parse.
            return;
        };
        let all = labels_in_domain(&print, "");
        assert!(!all.is_empty(), "no services in:\n{print}");
        for label in all.iter().take(5) {
            assert!(!label.contains(char::is_whitespace), "{label:?}");
            let mut command = Command::new(RealLaunchd::LAUNCHCTL);
            command.args(["print", &format!("{domain}/{label}")]);
            assert!(
                run_bounded(command, Duration::from_secs(10)).is_ok(),
                "{label} is not loaded in {domain}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn bounded_commands_capture_what_they_print() {
        let mut long = Command::new("sh");
        // More than a pipe holds.
        long.args([
            "-c",
            "i=0; while [ $i -lt 20000 ]; do echo line$i; i=$((i+1)); done",
        ]);
        let out = run_bounded_output(long, Duration::from_secs(20)).unwrap();
        assert_eq!(out.lines().count(), 20000);
        assert_eq!(out.lines().last(), Some("line19999"));
    }

    #[cfg(unix)]
    #[test]
    fn bounded_commands_time_out_and_report_failure() {
        let mut slow = Command::new("sleep");
        slow.arg("5");
        let started = Instant::now();
        let err = run_bounded(slow, Duration::from_millis(100)).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(3));
        let mut failing = Command::new("sh");
        failing.args(["-c", "echo nope >&2; exit 3"]);
        let err = run_bounded(failing, Duration::from_secs(5)).unwrap_err();
        assert!(err.to_string().contains("nope"), "{err}");
        run_bounded(Command::new("true"), Duration::from_secs(5)).unwrap();
    }
}
