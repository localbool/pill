//! Which `ssh-keygen` signs with a YubiKey.
//!
//! A release, a root and a release tag are signed by `ssh-keygen -Y sign`
//! with an `sk-ssh-ed25519` key handle, which needs an `ssh-keygen` built
//! with FIDO2 (a `SecurityKeyProvider`). Apple's `/usr/bin/ssh-keygen` is
//! not: it fails on every `ed25519-sk` key ("No FIDO SecurityKeyProvider
//! specified"). Homebrew's OpenSSH (`brew install openssh`) is, at
//! `/opt/homebrew/bin` on Apple silicon and `/usr/local/bin` on Intel.
//!
//! The program is, in order:
//!
//! 1. `PILL_SSH_KEYGEN`, when set and not empty;
//! 2. on macOS, Homebrew's, the first of [`HOMEBREW`] that exists;
//! 3. `ssh-keygen` on `PATH`.
//!
//! Checking a signature needs none of this: [`crate::sshsig`] checks
//! YubiKey signatures itself, and any `ssh-keygen -Y verify` checks them
//! without a provider.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// The variable naming the `ssh-keygen` to sign with.
pub const ENV: &str = "PILL_SSH_KEYGEN";
/// Apple's, without FIDO2.
pub const APPLE: &str = "/usr/bin/ssh-keygen";
/// Homebrew's OpenSSH, Apple silicon first, then Intel.
pub const HOMEBREW: [&str; 2] = ["/opt/homebrew/bin/ssh-keygen", "/usr/local/bin/ssh-keygen"];

/// The `ssh-keygen` to sign with, from the given `PILL_SSH_KEYGEN`, the OS
/// and what exists: the rule above, with no look at the machine itself.
pub fn resolve(env: Option<&OsStr>, macos: bool, is_file: impl Fn(&Path) -> bool) -> PathBuf {
    if let Some(program) = env.filter(|p| !p.is_empty()) {
        return PathBuf::from(program);
    }
    if macos {
        if let Some(brew) = HOMEBREW.iter().map(Path::new).find(|p| is_file(p)) {
            return brew.to_path_buf();
        }
    }
    PathBuf::from("ssh-keygen")
}

/// The `ssh-keygen` to sign with on this machine.
pub fn ssh_keygen() -> PathBuf {
    resolve(std::env::var_os(ENV).as_deref(), cfg!(target_os = "macos"), Path::is_file)
}

/// Where `program` runs from: itself when it names a path, else the first
/// match in the absolute folders on `path` (a `PATH` value); an empty or
/// relative one would be looked up from the folder this happens to run in.
pub fn located(program: &Path, path: Option<&OsStr>, is_file: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    if program.components().count() > 1 {
        return Some(program.to_path_buf());
    }
    std::env::split_paths(path?).filter(|dir| dir.is_absolute()).map(|dir| dir.join(program)).find(|p| is_file(p))
}

/// What to say when signing with `program` failed: on macOS, when it is
/// Apple's, how to get one that can use a YubiKey.
pub fn failure_hint(program: &Path, macos: bool, path: Option<&OsStr>, is_file: impl Fn(&Path) -> bool) -> Option<String> {
    if !macos || located(program, path, is_file).as_deref() != Some(Path::new(APPLE)) {
        return None;
    }
    Some(format!(
        "{APPLE} is Apple's ssh-keygen, which has no FIDO2 support and cannot sign with a YubiKey (ed25519-sk); \
         install Homebrew's OpenSSH (`brew install openssh ykman`) or set {ENV} to a FIDO2-capable ssh-keygen"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    fn only(files: &'static [&'static str]) -> impl Fn(&Path) -> bool {
        move |p: &Path| files.iter().any(|f| Path::new(f) == p)
    }

    #[test]
    fn pill_ssh_keygen_wins_everywhere() {
        let env = OsString::from("/opt/custom/ssh-keygen");
        for macos in [true, false] {
            assert_eq!(resolve(Some(&env), macos, only(&HOMEBREW)), PathBuf::from("/opt/custom/ssh-keygen"));
        }
    }

    #[test]
    fn an_empty_pill_ssh_keygen_is_unset() {
        let empty = OsString::new();
        assert_eq!(resolve(Some(&empty), false, only(&[])), PathBuf::from("ssh-keygen"));
        assert_eq!(resolve(Some(&empty), true, only(&["/usr/local/bin/ssh-keygen"])), PathBuf::from("/usr/local/bin/ssh-keygen"));
    }

    #[test]
    fn macos_prefers_homebrew_apple_silicon_then_intel_then_path() {
        assert_eq!(resolve(None, true, only(&HOMEBREW)), PathBuf::from("/opt/homebrew/bin/ssh-keygen"));
        assert_eq!(resolve(None, true, only(&["/usr/local/bin/ssh-keygen", APPLE])), PathBuf::from("/usr/local/bin/ssh-keygen"));
        assert_eq!(resolve(None, true, only(&[APPLE])), PathBuf::from("ssh-keygen"));
    }

    #[test]
    fn elsewhere_it_is_ssh_keygen_on_path() {
        assert_eq!(resolve(None, false, only(&HOMEBREW)), PathBuf::from("ssh-keygen"));
    }

    #[test]
    fn a_program_is_located_in_absolute_folders_alone() {
        let good = std::env::temp_dir();
        let relative = [PathBuf::new(), ".".into(), "bin".into(), "./bin".into()];
        let located = |path: OsString| located(Path::new("ssh-keygen"), Some(&path), |_| true);
        assert_eq!(located(std::env::join_paths(&relative).unwrap()), None);
        assert_eq!(located(std::env::join_paths(relative.iter().chain([&good])).unwrap()), Some(good.join("ssh-keygen")));
    }

    #[test]
    fn apples_ssh_keygen_failing_says_what_to_install() {
        let path = OsString::from("/usr/bin:/bin");
        let hint = failure_hint(Path::new("ssh-keygen"), true, Some(&path), only(&[APPLE])).expect("a hint");
        assert!(hint.contains("brew install openssh") && hint.contains(ENV), "{hint}");
        assert!(failure_hint(Path::new(APPLE), true, None, only(&[])).is_some());
        // Not Apple's, or not macOS: the failure says enough itself.
        assert!(failure_hint(Path::new("/opt/homebrew/bin/ssh-keygen"), true, Some(&path), only(&HOMEBREW)).is_none());
        assert!(failure_hint(Path::new("ssh-keygen"), false, Some(&path), only(&[APPLE])).is_none());
        let brew_first = OsString::from("/opt/homebrew/bin:/usr/bin");
        assert!(failure_hint(Path::new("ssh-keygen"), true, Some(&brew_first), only(&["/opt/homebrew/bin/ssh-keygen", APPLE])).is_none());
    }
}
