//! Files the integration tests write and then run.

use std::path::Path;

/// Writes an executable (mode 755) through a child of its own, never
/// through a descriptor of this process. Tests run in parallel threads:
/// another test's child forked in the moment a file is open here for
/// writing holds that descriptor until it execs, and running the file
/// meanwhile fails with `ETXTBSY` ("Text file busy"). The child that
/// writes it forks nothing while it does.
///
/// The crate's own tests have the same in `src/test_files.rs`. A test
/// binary without `mod common` takes this file alone:
/// `#[path = "common/files.rs"] mod files;`.
#[cfg(unix)]
pub fn write_executable(path: &Path, body: impl AsRef<[u8]>) {
    use std::io::Write as _;
    use std::process::{Command, Stdio};
    let mut writer = Command::new("/bin/sh").args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "sh"]).arg(path).stdin(Stdio::piped()).spawn().unwrap();
    writer.stdin.take().unwrap().write_all(body.as_ref()).unwrap();
    assert!(writer.wait().unwrap().success(), "{} was not written", path.display());
}

/// Elsewhere a file has no mode to set, and no `ETXTBSY`: only written.
#[cfg(not(unix))]
pub fn write_executable(path: &Path, body: impl AsRef<[u8]>) {
    std::fs::write(path, body).unwrap();
}
