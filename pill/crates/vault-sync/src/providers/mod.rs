//! The seven managers' adapters, one file each, so each wave (`VS-2A` to
//! `VS-2G`) writes and tests its own apart from the others'.

use crate::*;

pub mod apple_passwords;
pub mod bitwarden;
pub mod dashlane;
pub mod keepassxc;
pub mod keeper;
pub mod onepassword;
mod private_home;
pub mod proton_pass;

pub use private_home::sweep_left_behind;

/// Every provider's own adapter, in [`VaultProvider::ALL`]'s order, each
/// built by its own `Default` (VS-1R): a provider that holds state (a
/// [`crate::cli::CommandRunner`], a database handle) makes it in its own
/// file, never here.
// KeePassXC's adapter is a unit struct today; fields added to it later (a
// handle) leave this list as it is, so `default()` stays.
#[allow(clippy::default_constructed_unit_structs)]
pub fn all() -> Vec<Box<dyn VaultSyncAdapter>> {
    vec![
        Box::new(apple_passwords::ApplePasswordsAdapter::default()),
        Box::new(onepassword::OnePasswordAdapter::default()),
        Box::new(bitwarden::BitwardenAdapter::default()),
        Box::new(proton_pass::ProtonPassAdapter::default()),
        Box::new(keeper::KeeperAdapter::default()),
        Box::new(dashlane::DashlaneAdapter::default()),
        Box::new(keepassxc::KeePassXcAdapter::default()),
    ]
}

/// The private folders an adapter's call makes under the temp folder (a
/// CLI's state, which may hold a session's tokens), each named
/// `<prefix>-<pid>-...` and wiped when its call ends: Bitwarden's
/// (`bw` and `bws`), Dashlane's and Proton Pass's.
pub const TEMP_PREFIXES: [&str; 4] = ["pill-bw", "pill-bws", "pill-dcli", "pill-proton-pass"];

/// How old a call's folder is before a sweep takes it for one a crash left
/// (every call ends well within minutes).
pub const ORPHAN_AGE: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// The process a call's folder under `root` was made by, when its name is
/// one of [`TEMP_PREFIXES`]': `pill-bw-123-...` is 123's; `pill-bws-...`
/// is never taken for `pill-bw`'s.
fn temp_owner(name: &str) -> Option<u32> {
    TEMP_PREFIXES.iter().find_map(|prefix| {
        let rest = name.strip_prefix(prefix)?.strip_prefix('-')?;
        let (pid, tail) = rest.split_once('-')?;
        (!tail.is_empty() && !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit())).then(|| pid.parse().ok()).flatten()
    })
}

/// Removes the folders a call left under `root` when its process died
/// before it ended (VS-1R3): one of [`TEMP_PREFIXES`]', made by another
/// process, and older than `older_than`. Never one this process made, nor
/// one young enough to be a call still running. How many it removed.
pub fn sweep_orphan_dirs(root: &std::path::Path, older_than: std::time::Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(root) else { return 0 };
    let mine = std::process::id();
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(owner) = name.to_str().and_then(temp_owner) else { continue };
        if owner == mine {
            continue;
        }
        // Never followed: a link named so is no folder of ours.
        let Ok(meta) = entry.path().symlink_metadata() else { continue };
        if !meta.is_dir() {
            continue;
        }
        let old = meta.modified().ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age >= older_than);
        if old && std::fs::remove_dir_all(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sweep_takes_what_a_crash_left_and_nothing_else() {
        let root = std::env::temp_dir().join(format!("pill-sweep-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let other = std::process::id().wrapping_add(1);
        for name in [format!("pill-bw-{other}-a1-0"), format!("pill-bws-{other}-a1-0"), format!("pill-dcli-{other}-0-a1"), format!("pill-proton-pass-{other}-0-1")] {
            std::fs::create_dir(root.join(&name)).unwrap();
            std::fs::write(root.join(&name).join("data.json"), b"{}").unwrap();
        }
        let mine = format!("pill-bw-{}-a1-0", std::process::id());
        std::fs::create_dir(root.join(&mine)).unwrap();
        for name in ["pill-bwx-1-a", "pill-bw-x-a", "other-1-a", "pill-bw-12"] {
            std::fs::create_dir(root.join(name)).unwrap();
        }
        std::fs::write(root.join(format!("pill-bw-{other}-file-0")), b"").unwrap();
        // Young: a call may still be running.
        assert_eq!(sweep_orphan_dirs(&root, ORPHAN_AGE), 0);
        assert_eq!(sweep_orphan_dirs(&root, std::time::Duration::ZERO), 4, "bw, bws, dcli and proton-pass, another process's");
        let mut left: Vec<String> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        let mut expected = vec![mine, "pill-bwx-1-a".to_owned(), "pill-bw-x-a".to_owned(), "other-1-a".to_owned(), "pill-bw-12".to_owned(), format!("pill-bw-{other}-file-0")];
        expected.sort();
        assert_eq!(left, expected, "never this process's, a file, or a name not one of ours");
        assert_eq!(temp_owner("pill-bws-77-x"), Some(77));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
