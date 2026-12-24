//! What an install or a check needs besides the program itself, said in
//! plain words: the Homebrew keg the program that runs is in (its version
//! held to the pin as a floor for a homebrew-core formula, exactly for a
//! third-party tap's), a Rust toolchain for a
//! `cargo` install where rustup has no default, and the interpreter a
//! script's `#!` line names (WP-CLI's `#!/usr/bin/env php`).

use std::cmp::Ordering;
use std::path::{Path, PathBuf};

/// The numbers of a version, for [`version_at_least`]: `v`, `.`, `-`, `_`
/// and `+` split it, each part read for its leading digits (`12`, `4`,
/// `4`), a part with none read as 0. Homebrew's revision (`0.5.3_1`) is one
/// more part, so it is never older than the release it revises.
///
/// Letters are not read: `1.0.0-rc1` is `1.0.0.1`, and `1.1.1v` is
/// `1.1.1`, the same as `1.1.1w`. A homebrew-core keg is named for a
/// release (`12.4.4`, `0.5.3_1`), so none of the formulae Pill ships is
/// read wrong for it; a tap's keg is held to its pin exactly instead.
fn version_numbers(version: &str) -> Option<Vec<u64>> {
    let version = version.trim();
    let version = version.strip_prefix('v').or_else(|| version.strip_prefix('V')).unwrap_or(version);
    if !version.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let numbers = version
        .split(['.', '-', '_', '+'])
        .map(|part| {
            let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
            digits.parse::<u64>().unwrap_or(0)
        })
        .collect();
    Some(numbers)
}

/// Whether `found` is `minimum` or a later release of it: part by part as
/// numbers (`12.4.10` is after `12.4.9`), a part left out read as 0
/// (`5.5` is `5.5.0`). Either not a version (no leading digit): false,
/// never passed for want of one.
pub(super) fn version_at_least(found: &str, minimum: &str) -> bool {
    let (Some(found), Some(minimum)) = (version_numbers(found), version_numbers(minimum)) else { return false };
    let most = found.len().max(minimum.len());
    for at in 0..most {
        match found.get(at).copied().unwrap_or(0).cmp(&minimum.get(at).copied().unwrap_or(0)) {
            Ordering::Greater => return true,
            Ordering::Less => return false,
            Ordering::Equal => {}
        }
    }
    true
}

/// The formula a `brew install --formula <formula>` names: its last word,
/// never a flag.
pub(super) fn brew_formula(argv: &[String]) -> Option<&str> {
    argv.last().map(String::as_str).filter(|word| !word.starts_with('-') && argv.first().is_some_and(|first| first == "brew"))
}

/// Whether `formula` is a third-party tap's (`owner/tap/name`), outside
/// homebrew-core's review: held to its audited pin exactly, never a floor.
pub(super) fn is_tap(formula: &str) -> bool {
    formula.contains('/')
}

/// A keg's version without Homebrew's own revision: `0.5.3_1` is `0.5.3`.
fn without_revision(version: &str) -> &str {
    match version.rsplit_once('_') {
        Some((release, revision)) if !release.is_empty() && !revision.is_empty() && revision.bytes().all(|b| b.is_ascii_digit()) => release,
        _ => version,
    }
}

/// The version of the Homebrew keg `found` (the program that runs,
/// canonical) is in, `<cellar>/<keg>/<version>/...`, held to `pin`: a
/// homebrew-core formula's at `pin` or a later release (Homebrew installs
/// its formula's current one: `qpdf` 12.4.4 where 12.4.3 is pinned), a
/// tap's (`owner/tap/name`) at `pin` exactly, as audited. Its revision
/// (`_1`) is left off either way. The keg is read from the path that runs,
/// so several versions kept, or a formula listed under another name (an
/// alias, a rename), never stand in for it; a `program` outside the
/// Cellar (an apt or MacPorts one first on the `PATH`) is refused.
pub(super) fn check_brew_keg(program: &str, found: &Path, cellar: &Path, formula: &str, pin: &str) -> Result<String, String> {
    let Ok(inside) = found.strip_prefix(cellar) else {
        return Err(format!("another {program} ({}) comes first on this machine's PATH, not Homebrew's: remove it, or put Homebrew's folder first on the PATH, then try again", found.display()));
    };
    let mut parts = inside.components().filter_map(|part| match part {
        std::path::Component::Normal(name) => name.to_str(),
        _ => None,
    });
    let (Some(keg), Some(version), Some(_)) = (parts.next(), parts.next(), parts.next()) else {
        return Err(format!("{program} ({}) is not inside a Homebrew keg", found.display()));
    };
    let version = without_revision(version);
    let pin = pin.strip_prefix('v').unwrap_or(pin);
    if is_tap(formula) {
        if version == pin {
            return Ok(version.to_owned());
        }
        return Err(format!("Homebrew installed {keg} {version} from {formula}'s tap, not the audited {pin}: it is not used until Pill's pin is updated"));
    }
    if version_at_least(version, pin) {
        Ok(version.to_owned())
    } else {
        Err(format!("Homebrew has {keg} {version}, older than the {pin} it needs: run `brew upgrade {keg}`, then try again"))
    }
}

/// Whether a `cargo` that failed did so as rustup's proxy with no
/// toolchain chosen: rustup installed, but no default set
/// (`rustup could not choose a version of cargo to run, because one wasn't
/// specified explicitly, and no default is configured`).
pub(super) fn cargo_lacks_default_toolchain(stderr: &str, stdout: &str) -> bool {
    let said = format!("{stderr}\n{stdout}").to_lowercase();
    said.contains("no default is configured") || said.contains("no default toolchain") || said.contains("could not choose a version of cargo")
}

/// Whether a `cargo +stable` failed because rustup has no `stable`
/// toolchain (`toolchain 'stable-aarch64-apple-darwin' is not installed`).
pub(super) fn cargo_lacks_stable(stderr: &str, stdout: &str) -> bool {
    let said = format!("{stderr}\n{stdout}").to_lowercase();
    said.contains("toolchain 'stable") && said.contains("is not installed")
}

/// The toolchain a `cargo` install falls back to where rustup has no
/// default: `cargo +stable <the rest>`, rustup's own way to name one for a
/// single run. Anything but a bare `cargo` (or one naming its toolchain
/// already): none.
pub(super) fn cargo_on_stable(argv: &[String]) -> Option<Vec<String>> {
    let (first, rest) = argv.split_first()?;
    if first != "cargo" || rest.first().is_some_and(|word| word.starts_with('+')) {
        return None;
    }
    Some(std::iter::once(first.clone()).chain(std::iter::once("+stable".to_owned())).chain(rest.iter().cloned()).collect())
}

/// What a `cargo` install says where rustup has no toolchain to build with.
pub(super) const NO_RUST_TOOLCHAIN: &str = "cargo has no Rust toolchain to build with on this machine: run `rustup default stable` in a terminal, then try again";

/// The interpreter a script's first line names, by name or path:
/// `#!/usr/bin/env php` is `php` (flags such as `-S` skipped), `#!/bin/sh`
/// is `/bin/sh`. A binary, a file whose first line is no `#!`, or one
/// whose first line does not end within `head`: none.
pub(super) fn shebang_interpreter(head: &[u8]) -> Option<String> {
    let rest = head.strip_prefix(b"#!")?;
    // A first line cut short is never read: a long path's start is not it.
    let end = rest.iter().position(|b| *b == b'\n')?;
    let line = &rest[..end];
    let line = std::str::from_utf8(line).ok()?.trim();
    let mut words = line.split_whitespace();
    let first = words.next()?;
    if Path::new(first).file_name().is_some_and(|name| name == "env") {
        // `env -S php -d x`, `env FOO=1 php`: the first word that is not
        // `-S`, `-i` nor a variable set for it. Any other option of `env`
        // (`-u NAME`, `-C dir`, `-P folders`) may take a word or change
        // where it looks, and `-S` reads quotes, escapes and `${VAR}`: none
        // of that is read, so never said missing.
        let rest: Vec<&str> = words.collect();
        if rest.iter().any(|word| word.contains(['"', '\'', '\\', '$'])) {
            return None;
        }
        for word in rest {
            match word {
                "-S" | "--split-string" | "-i" | "--ignore-environment" | "-" => continue,
                _ if word.starts_with('-') => return None,
                _ if word.contains('=') => continue,
                _ => return Some(word.to_owned()),
            }
        }
        return None;
    }
    Some(first.to_owned())
}

/// How long [`missing_interpreter`] waits on a program's first line.
const HEAD_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// The first bytes of `program`, at most 4 KiB: more than any `#!` line
/// a system runs.
fn head_of(program: &Path) -> Option<Vec<u8>> {
    use std::io::Read as _;
    let mut file = std::fs::File::open(program).ok()?;
    let mut head = vec![0u8; 4096];
    let read = file.read(&mut head).ok()?;
    head.truncate(read);
    Some(head)
}

/// What a person calls an interpreter: `PHP` for `php`, `Node.js` for
/// `node`; else its own name.
fn interpreter_word(name: &str) -> String {
    let bare = name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    match bare {
        "php" => "PHP".to_owned(),
        "node" | "nodejs" => "Node.js".to_owned(),
        "python" => "Python".to_owned(),
        "ruby" => "Ruby".to_owned(),
        "perl" => "Perl".to_owned(),
        "java" => "Java".to_owned(),
        "deno" => "Deno".to_owned(),
        "bun" => "Bun".to_owned(),
        _ => name.to_owned(),
    }
}

/// How to install an interpreter, where there is one word for it.
fn install_hint(name: &str) -> String {
    let bare = name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    let formula = match bare {
        "php" => "php",
        "node" | "nodejs" => "node",
        "python" => "python",
        "ruby" => "ruby",
        _ => return format!("install {}", interpreter_word(name)),
    };
    if cfg!(target_os = "macos") {
        format!("install it (with Homebrew: `brew install {formula}`)")
    } else {
        format!("install it with your system package manager (such as apt or dnf) or Homebrew (`brew install {formula}`)")
    }
}

/// Whether the interpreter `program`'s `#!` line names is on this machine:
/// by its absolute path, or by name on `path` (the node's `PATH`,
/// absolute folders alone). None when it is there, or `program` is no
/// script; else, in plain words, what `who` needs (`wp-cli needs PHP
/// installed on this machine: ...`) rather than the `env: php: No such
/// file or directory` running it would say.
pub(super) async fn missing_interpreter(who: &str, program: &Path, path: &std::ffi::OsStr) -> Option<String> {
    // Windows runs no `#!` line: nothing to say there.
    if !cfg!(unix) {
        return None;
    }
    // Read off the async workers and waited on at most `HEAD_WAIT`
    // ([`crate::fs_probe`]): a file macOS holds behind its privacy prompt,
    // or on a mount that does not answer, is never waited out, and never
    // said missing.
    let reading = program.to_path_buf();
    let head = crate::fs_probe::probe_bounded_async(program, HEAD_WAIT, move || head_of(&reading)).await.ok()??;
    let interpreter = shebang_interpreter(&head)?;
    let there = if Path::new(&interpreter).is_absolute() {
        crate::setup::runnable(Path::new(&interpreter))
    } else {
        std::env::split_paths(path).filter(|folder| folder.is_absolute()).map(|folder: PathBuf| folder.join(&interpreter)).any(|candidate| crate::setup::runnable(&candidate))
    };
    if there {
        return None;
    }
    let name = Path::new(&interpreter).file_name().map_or_else(|| interpreter.clone(), |name| name.to_string_lossy().into_owned());
    let word = interpreter_word(&name);
    Some(format!("{who} needs {word} installed on this machine: {}, then try again", install_hint(&name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn a_later_release_meets_the_pin_and_an_earlier_one_never() {
        assert!(version_at_least("12.4.4", "12.4.3"));
        assert!(version_at_least("12.4.3", "12.4.3"));
        assert!(version_at_least("5.5.6", "5.5.5"));
        assert!(version_at_least("12.4.10", "12.4.9"), "as numbers, never as text");
        assert!(version_at_least("13.0", "12.4.3"));
        assert!(version_at_least("0.5.3_1", "0.5.3"), "a Homebrew revision is never older than its release");
        assert!(version_at_least("v1.2.3", "1.2.3"));
        assert!(version_at_least("5.5", "5.5.0"));
        assert!(!version_at_least("12.4.2", "12.4.3"));
        assert!(!version_at_least("11.9.9", "12.0"));
        assert!(!version_at_least("HEAD-abc123", "1.0"), "not a version: never passed");
        assert!(!version_at_least("1.0", "latest"));
    }

    #[test]
    fn a_core_kegs_version_is_held_to_the_pin_as_a_floor_and_a_taps_exactly() {
        let cellar = Path::new("/opt/homebrew/Cellar");
        let keg = |formula: &str, version: &str, program: &str| cellar.join(formula).join(version).join("bin").join(program);
        assert_eq!(check_brew_keg("qpdf", &keg("qpdf", "12.4.4", "qpdf"), cellar, "qpdf", "12.4.3"), Ok("12.4.4".into()), "a newer core release");
        assert_eq!(check_brew_keg("tesseract", &keg("tesseract", "5.5.6", "tesseract"), cellar, "tesseract", "5.5.5"), Ok("5.5.6".into()));
        assert_eq!(check_brew_keg("diff-pdf", &keg("diff-pdf", "0.5.3_1", "diff-pdf"), cellar, "diff-pdf", "0.5.3"), Ok("0.5.3".into()), "its revision left off");
        assert_eq!(check_brew_keg("qpdf", &keg("qpdf", "12.4.3", "qpdf"), cellar, "qpdf", "v12.4.3"), Ok("12.4.3".into()));
        assert_eq!(check_brew_keg("x", &keg("renamed", "2.0", "x"), cellar, "old-name", "1.0"), Ok("2.0".into()), "an alias's keg, by the path that runs");
        let older = check_brew_keg("qpdf", &keg("qpdf", "12.4.2", "qpdf"), cellar, "qpdf", "12.4.3").unwrap_err();
        assert!(older.contains("older than the 12.4.3") && older.contains("brew upgrade qpdf"), "{older}");
        assert!(check_brew_keg("qpdf", &keg("qpdf", "HEAD-1a2b3c", "qpdf"), cellar, "qpdf", "12.4.3").is_err(), "not a release");
        // A tap's formula is held to its audited pin exactly.
        assert_eq!(check_brew_keg("replicate", &keg("replicate", "0.8.0", "replicate"), cellar, "replicate/tap/replicate", "0.8.0"), Ok("0.8.0".into()));
        assert_eq!(check_brew_keg("replicate", &keg("replicate", "0.8.0_1", "replicate"), cellar, "replicate/tap/replicate", "0.8.0"), Ok("0.8.0".into()), "a rebuild of the pin");
        let moved = check_brew_keg("replicate", &keg("replicate", "0.9.0", "replicate"), cellar, "replicate/tap/replicate", "0.8.0").unwrap_err();
        assert!(moved.contains("not the audited 0.8.0"), "{moved}");
        assert!(check_brew_keg("replicate", &keg("replicate", "0.7.9", "replicate"), cellar, "replicate/tap/replicate", "0.8.0").is_err());
        // What runs is not Homebrew's: refused, by its path.
        let decoy = check_brew_keg("qpdf", Path::new("/usr/bin/qpdf"), cellar, "qpdf", "12.4.3").unwrap_err();
        assert_eq!(decoy, "another qpdf (/usr/bin/qpdf) comes first on this machine's PATH, not Homebrew's: remove it, or put Homebrew's folder first on the PATH, then try again");
        assert!(check_brew_keg("qpdf", &cellar.join("qpdf"), cellar, "qpdf", "12.4.3").unwrap_err().contains("not inside a Homebrew keg"));
        assert!(is_tap("replicate/tap/replicate") && !is_tap("qpdf"));
        assert_eq!(without_revision("0.5.3_12"), "0.5.3");
        assert_eq!(without_revision("1.2_beta"), "1.2_beta");
    }

    #[test]
    fn the_formula_is_brews_last_word() {
        assert_eq!(brew_formula(&words(&["brew", "install", "--formula", "qpdf"])), Some("qpdf"));
        assert_eq!(brew_formula(&words(&["brew", "install", "--formula"])), None);
        assert_eq!(brew_formula(&words(&["cargo", "install", "x"])), None);
    }

    #[test]
    fn a_cargo_with_no_default_toolchain_is_run_on_stable() {
        let said = "error: rustup could not choose a version of cargo to run, because one wasn't specified explicitly, and no default is configured.\nhelp: run 'rustup default stable' to download the latest stable release of Rust and set it as your default toolchain.\n";
        assert!(cargo_lacks_default_toolchain(said, ""));
        assert!(!cargo_lacks_default_toolchain("error: failed to compile `example-cli v0.20.2`", ""));
        assert!(cargo_lacks_stable("error: toolchain 'stable-aarch64-apple-darwin' is not installed\n", ""));
        assert!(!cargo_lacks_stable(said, ""));
        let argv = words(&["cargo", "install", "--locked", "--root", "/x", "--version", "0.20.2", "example-cli"]);
        assert_eq!(cargo_on_stable(&argv).unwrap(), words(&["cargo", "+stable", "install", "--locked", "--root", "/x", "--version", "0.20.2", "example-cli"]));
        assert_eq!(cargo_on_stable(&words(&["cargo", "+nightly", "install", "x"])), None, "a toolchain named already is kept");
        assert_eq!(cargo_on_stable(&words(&["npm", "install"])), None);
    }

    #[test]
    fn a_scripts_interpreter_is_its_first_lines() {
        assert_eq!(shebang_interpreter(b"#!/usr/bin/env php\n<?php"), Some("php".into()));
        assert_eq!(shebang_interpreter(b"#!/usr/bin/env -S php -d memory_limit=1G\n"), Some("php".into()));
        assert_eq!(shebang_interpreter(b"#!/usr/bin/env FOO=1 node\n"), Some("node".into()));
        assert_eq!(shebang_interpreter(b"#! /bin/sh -e\n"), Some("/bin/sh".into()));
        assert_eq!(shebang_interpreter(b"#!/usr/bin/env -u HOME php\n"), None, "an option that takes a word: not read");
        assert_eq!(shebang_interpreter(b"#!/usr/bin/env -P /opt/bin php\n"), None, "nor one that looks elsewhere");
        for quoted in [&b"#!/usr/bin/env -S \"php\" -d x\n"[..], &b"#!/usr/bin/env -S VAR=\"a b\" php\n"[..], &b"#!/usr/bin/env -S php\\ -d\n"[..], &b"#!/usr/bin/env -S ${PHP} x\n"[..], &b"#!/usr/bin/env -S 'php'\n"[..]] {
            assert_eq!(shebang_interpreter(quoted), None, "quoting `-S` reads is never read: {}", String::from_utf8_lossy(quoted));
        }
        assert_eq!(shebang_interpreter(b"\x7fELF\x02\x01"), None);
        assert_eq!(shebang_interpreter(b"<?php\n"), None);
        assert_eq!(shebang_interpreter(b"#!/a/very/long/path/cut/short"), None, "a line cut short is never read");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_script_whose_interpreter_is_missing_says_what_to_install() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = std::env::temp_dir().join(format!("pill-prereqs-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let wp = dir.join("wp");
        std::fs::write(&wp, "#!/usr/bin/env php\n<?php echo 1;\n").unwrap();
        // No php on this PATH: said in words, never `env: php: No such file`.
        let empty = dir.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let said = missing_interpreter("wp-cli", &wp, empty.as_os_str()).await.unwrap();
        assert!(said.starts_with("wp-cli needs PHP installed on this machine: install it"), "{said}");
        assert!(said.contains("brew install php") && said.ends_with("then try again"), "{said}");
        // With php on the PATH: nothing to say.
        let php = empty.join("php");
        std::fs::write(&php, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&php, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(missing_interpreter("wp-cli", &wp, empty.as_os_str()).await, None);
        // An absolute interpreter that is there, and a binary: nothing.
        let sh = dir.join("tool.sh");
        std::fs::write(&sh, "#!/bin/sh\n").unwrap();
        assert_eq!(missing_interpreter("tool", &sh, empty.as_os_str()).await, None);
        let binary = dir.join("tool");
        std::fs::write(&binary, b"\x7fELF\x02\x01\x01").unwrap();
        assert_eq!(missing_interpreter("tool", &binary, empty.as_os_str()).await, None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
