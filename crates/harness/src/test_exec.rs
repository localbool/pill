//! Per-test fake executables that are safe to exec at once.
//!
//! A sibling test thread that forks while a file's write fd is still open
//! keeps a copy of it until its child execs, and until then exec'ing that
//! file fails with ETXTBSY (wiki `engineering/test-fixture-exec-safety`).
//! So a fake is exec'd here until it runs: once one exec has run, no process
//! can still hold the file open for writing.

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Set only on [`exec_ready`]'s own pre-flight exec, which each fake answers
/// at once: its body (logging its run, touching a marker) never runs.
const EXEC_PROBE: &str = "CODEX_TEST_EXEC_PROBE";

/// Writes `body` to `path` as an executable `/bin/sh` script, returning once
/// it can be exec'd.
pub(crate) fn exec_ready_script(path: &Path, body: &str) {
    exec_ready_source(path, format!("#!/bin/sh\n{body}\n"));
}

/// [`exec_ready_script`] for a whole `source`, its `#!` line included: a
/// `/bin/sh`, a Node or a Python script. A Python one can't open with a
/// `from __future__` import, which must come before the guard: its pre-flight
/// fails.
pub(crate) fn exec_ready_source(path: &Path, source: impl AsRef<str>) {
    let (shebang, body) = source
        .as_ref()
        .split_once('\n')
        .expect("a #! line, then a body");
    let guard = match shebang {
        // Leaves `$?` 0 when unset, so an empty body still exits 0.
        "#!/bin/sh" => format!("[ -z \"${EXEC_PROBE}\" ] || exit 0"),
        "#!/usr/bin/env node" => format!("if (process.env.{EXEC_PROBE}) process.exit(0);"),
        "#!/usr/bin/env python3" | "#!/usr/bin/env python" | "#!/usr/bin/python3" => {
            format!("import os, sys; os.environ.get('{EXEC_PROBE}') and sys.exit(0)")
        }
        other => panic!("no pre-flight guard for {other:?}"),
    };
    std::fs::write(path, format!("{shebang}\n{guard}\n{body}")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    exec_ready(path);
}

/// Whether the process whose pid is in `file` is there still, as this is asked.
pub(crate) fn runs(file: &Path) -> bool {
    let pid = std::fs::read_to_string(file).expect("it wrote its pid");
    Command::new("kill")
        .args(["-0", pid.trim()])
        .stderr(Stdio::null())
        .status()
        .unwrap()
        .success()
}

/// Execs the guarded script at `path` until it is no longer busy.
fn exec_ready(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match Command::new(path)
            .env(EXEC_PROBE, "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
        {
            Err(err) if err.kind() == std::io::ErrorKind::ExecutableFileBusy => {
                assert!(
                    Instant::now() < deadline,
                    "{} stayed busy: {err}",
                    path.display()
                );
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(err) => panic!("{}: {err}", path.display()),
            Ok(status) => {
                assert!(status.success(), "{}: pre-flight {status}", path.display());
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The guard must not leave its own failed test as the script's status.
    #[test]
    fn a_fake_with_no_commands_exits_zero() {
        let dir = tempfile::tempdir().unwrap();
        for (name, source) in [
            ("sh-empty", "#!/bin/sh\n"),
            ("sh-comment", "#!/bin/sh\n# nothing to do\n"),
            ("python-empty", "#!/usr/bin/env python3\n"),
            (
                "python-comment",
                "#!/usr/bin/env python3\n# nothing to do\n",
            ),
        ] {
            let path = dir.path().join(name);
            exec_ready_source(&path, source);
            let output = Command::new(&path).env_remove(EXEC_PROBE).output().unwrap();
            assert!(output.status.success(), "{name}: {output:?}");
            assert!(
                output.stdout.is_empty() && output.stderr.is_empty(),
                "{name}: {output:?}"
            );
        }
    }

    /// The pre-flight never runs a fake's body; a normal run does.
    #[test]
    fn the_pre_flight_never_runs_the_body() {
        let dir = tempfile::tempdir().unwrap();
        for (name, source) in [
            ("sh", "#!/bin/sh\necho ran > \"$0.ran\"\nexit 3\n"),
            (
                "node",
                "#!/usr/bin/env node\nrequire('node:fs').writeFileSync(__filename + '.ran', '');\nprocess.exit(3);\n",
            ),
            (
                "python",
                "#!/usr/bin/env python3\nimport sys\nopen(__file__ + '.ran', 'w').close()\nsys.exit(3)\n",
            ),
        ] {
            let path = dir.path().join(name);
            let ran = dir.path().join(format!("{name}.ran"));
            exec_ready_source(&path, source);
            assert!(!ran.exists(), "{name}: the pre-flight ran the body");
            let status = Command::new(&path).env_remove(EXEC_PROBE).status().unwrap();
            assert_eq!(status.code(), Some(3), "{name}");
            assert!(ran.exists(), "{name}");
        }
    }

    /// A write fd still open, as a sibling's fork holds it, is waited out.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_busy_script_is_waited_out() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("busy");
        exec_ready_script(&path, "");
        let writer = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        let err = Command::new(&path).status().unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::ExecutableFileBusy);
        let released = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(100));
                released.store(true, Ordering::SeqCst);
                drop(writer);
            });
            exec_ready(&path);
            assert!(
                released.load(Ordering::SeqCst),
                "returned while the script was busy"
            );
        });
    }
}
