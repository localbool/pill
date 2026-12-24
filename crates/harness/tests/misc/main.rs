//! Small suites in one test binary: each tests/*.rs file is its own binary,
//! linked against the whole crate, so a handful of tests each cost more to
//! link than to run.

mod claude_models;
mod model_catalog;
mod model_refresh;
mod run_env;
mod pi_mcp;
mod pi_history;
mod claude_availability;
mod acp_hardening;

/// Writes `contents` to `path` as an executable script and returns `path`
/// once it can be exec'd. A sibling test thread that forks while the write fd
/// is still open keeps a copy of it until its child execs, and until then
/// exec'ing the file fails with ETXTBSY (wiki
/// `engineering/test-fixture-exec-safety`). A harness that hit that would
/// read the fake CLI as having no version and keep catalog rows the fake's
/// version should drop. So exec it here until it runs: once one exec has run,
/// no process can still hold the file open for writing. The fakes stay
/// per-test files because they keep their state beside themselves.
#[cfg(unix)]
pub(crate) fn executable_script(path: &std::path::Path, contents: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, contents).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    // Its own cwd: a fake that writes there (run_env's) must not leave
    // anything beside the test's state.
    let scratch = tempfile::tempdir().unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match std::process::Command::new(path)
            .arg("--version")
            .current_dir(scratch.path())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
        {
            Err(err) if err.kind() == std::io::ErrorKind::ExecutableFileBusy => {
                assert!(
                    std::time::Instant::now() < deadline,
                    "{} stayed busy: {err}",
                    path.display()
                );
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(err) => panic!("{}: {err}", path.display()),
            Ok(_) => return path.to_path_buf(),
        }
    }
}
