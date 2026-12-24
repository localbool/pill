//! The programs a release is checked and published with: `gh`, `curl` and
//! `pill-release`, each run with its arguments as they are (no shell), for
//! no longer than it is given.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

/// How much of what a program said is shown when it fails.
const TAIL: usize = 1500;

pub struct Ran {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

/// Runs a program to its end. Dropped before then (its release is started
/// again, or the console stops), the program is killed.
pub async fn run_any(program: &Path, args: &[&str], dir: &Path, limit: Duration) -> Result<Ran, String> {
    let name = program.file_name().unwrap_or(program.as_os_str()).to_string_lossy().into_owned();
    let child = tokio::process::Command::new(program)
        .args(args)
        .current_dir(dir)
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|err| format!("{name}: {err}"))?;
    let out = tokio::time::timeout(limit, child.wait_with_output()).await.map_err(|_| format!("{name} took longer than {} s and was stopped", limit.as_secs()))?.map_err(|err| format!("{name}: {err}"))?;
    Ok(Ran { code: out.status.code(), stdout: out.stdout, stderr: String::from_utf8_lossy(&out.stderr).into_owned() })
}

/// [`run_any`] for a program that must exit 0: its stdout.
pub async fn run(program: &Path, args: &[&str], dir: &Path, limit: Duration) -> Result<Vec<u8>, String> {
    let ran = run_any(program, args, dir, limit).await?;
    if ran.code == Some(0) {
        return Ok(ran.stdout);
    }
    let name = program.file_name().unwrap_or(program.as_os_str()).to_string_lossy();
    let what: Vec<&str> = args.iter().take(2).copied().collect();
    Err(format!("{name} {} failed: {}", what.join(" "), tail(&ran.stderr)))
}

fn tail(text: &str) -> &str {
    let text = text.trim();
    let mut from = text.len().saturating_sub(TAIL);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    &text[from..]
}

/// A folder of a release's own, for this user alone (0700), removed with it.
pub struct WorkDir {
    path: PathBuf,
    kept: bool,
}

impl WorkDir {
    /// Makes a new folder under `base`: never one that is there already.
    pub fn new(base: &Path, name: &str) -> Result<WorkDir, String> {
        let path = base.join(name);
        let mut make = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
        make.create(&path).map_err(|err| format!("{}: {err}", path.display()))?;
        Ok(WorkDir { path, kept: false })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Leaves the folder where it is, and says where.
    pub fn keep(&mut self) -> PathBuf {
        self.kept = true;
        self.path.clone()
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        if !self.kept {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}
