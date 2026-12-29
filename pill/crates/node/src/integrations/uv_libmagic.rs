//! `libmagic` for a uv tool that types files with `typecode` (ScanCode
//! Toolkit) where the wheel meant to bring it is empty.
//!
//! `typecode` loads `libmagic` as it is imported, so without one its
//! program ends before it reads its first argument (`NoMagicLibError`, for
//! `--version` too). It takes the library from its own plugin,
//! `typecode-libmagic`, whose Apple silicon and Linux arm64 wheels on PyPI
//! hold no library at all (an empty `typecode-libmagic/__init__.py`): there
//! it falls back to one of the system's, which a clean Mac does not have.
//!
//! The manifest installs `pylibmagic` beside it (`install.with`), a wheel
//! that holds `libmagic` and its database for each of those platforms.
//! Nothing imports it, so once uv is done the node leaves one line in the
//! tool's own environment ([`NAME`], a `.pth` Python runs as it starts)
//! that names both in the variables `typecode` reads first.
//!
//! The same line has the program sort text as `C` does. On macOS, in a
//! UTF-8 language, `libmagic`'s own database holds a pattern the system
//! refuses (`[!-?A-~]`: "invalid character range"), and `typecode` then
//! says nothing of a text file's type, with no error shown. Only the order
//! of characters is changed: what `LC_ALL` said of the rest is kept.
//!
//! - **By what is installed, never by a name.** Only an environment that
//!   holds `typecode` and `pylibmagic`'s files, and no `typecode_libmagic`
//!   (the plugin with a library in it: macOS and Linux on x86-64), is given
//!   the line. Any other uv tool is left as uv made it.
//! - **A person's own choice wins.** A variable already set is kept.

use std::path::Path;

/// The line's file. After the package's own name, so what it is for reads
/// off a listing of the environment.
const NAME: &str = "pill-pylibmagic.pth";

/// What a system names a shared library.
const LIBRARY: &str = if cfg!(target_os = "macos") { "libmagic.dylib" } else { "libmagic.so" };

/// `libmagic`'s compiled database, beside it in `pylibmagic`.
const DATABASE: &str = "magic.mgc";

/// The line: Python runs a `.pth` line that starts with `import`, with
/// `sys.prefix` the environment's own by then, so no path is written in it.
/// `LC_ALL` outranks `LC_COLLATE`, so what it says is given to each other
/// category by name instead; the program reads them as it starts
/// (`setlocale(LC_ALL, "")`).
fn line() -> String {
    format!(
        "import os, sys; d = os.path.join(sys.prefix, 'lib', 'python%d.%d' % sys.version_info[:2], 'site-packages', 'pylibmagic'); os.environ.setdefault('TYPECODE_LIBMAGIC_PATH', os.path.join(d, '{LIBRARY}')); os.environ.setdefault('TYPECODE_LIBMAGIC_DB_PATH', os.path.join(d, '{DATABASE}')); a = os.environ.pop('LC_ALL', ''); a and os.environ.update(dict.fromkeys(('LC_CTYPE', 'LC_MESSAGES', 'LC_MONETARY', 'LC_NUMERIC', 'LC_TIME'), a)); os.environ['LC_COLLATE'] = 'C'\n"
    )
}

/// Points `typecode` at `pylibmagic`'s library in each uv tool of `dir` (a
/// version's folder) that needs it (this module's own words). There
/// already: written again the same. No link is followed.
pub(super) fn point_at_it(dir: &Path) -> Result<(), String> {
    let folder = |at: &Path| std::fs::symlink_metadata(at).is_ok_and(|meta| meta.is_dir());
    let file = |at: &Path| std::fs::symlink_metadata(at).is_ok_and(|meta| meta.is_file());
    // A folder's own folders, by name; none where it is none.
    let folders = |at: &Path| -> Vec<String> {
        if !folder(at) {
            return Vec::new();
        }
        let entries = std::fs::read_dir(at).into_iter().flatten().flatten();
        entries.filter(|entry| folder(&entry.path())).filter_map(|entry| entry.file_name().into_string().ok()).collect()
    };
    let tools = dir.join(super::UV_TOOLS);
    for tool in folders(&tools) {
        let lib = tools.join(&tool).join("lib");
        for python in folders(&lib).into_iter().filter(|name| name.starts_with("python")) {
            let packages = lib.join(&python).join("site-packages");
            let theirs = packages.join("pylibmagic");
            let needed = folder(&packages) && folder(&packages.join("typecode")) && !folder(&packages.join("typecode_libmagic"));
            if needed && folder(&theirs) && file(&theirs.join(LIBRARY)) && file(&theirs.join(DATABASE)) {
                super::seed_one(&packages, NAME, line().as_bytes(), true).map_err(|why| format!("{tool} could not be pointed at its libmagic: {why}"))?;
            }
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A new folder for one test, removed when dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Scratch {
            let dir = std::env::temp_dir().join(format!("pill-uv-libmagic-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A uv tool's environment in a version's folder, holding `packages`:
    /// its `site-packages`.
    fn environment(dir: &Path, tool: &str, packages: &[&str]) -> PathBuf {
        let site = dir.join(super::super::UV_TOOLS).join(tool).join("lib").join("python3.12").join("site-packages");
        std::fs::create_dir_all(&site).unwrap();
        for package in packages {
            std::fs::create_dir_all(site.join(package)).unwrap();
            if *package == "pylibmagic" {
                std::fs::write(site.join(package).join(LIBRARY), "library").unwrap();
                std::fs::write(site.join(package).join(DATABASE), "database").unwrap();
            }
        }
        site
    }

    /// Only an environment with `typecode`, `pylibmagic`'s files and no
    /// plugin of its own with a library is given the line; a second time
    /// changes nothing.
    #[test]
    fn only_a_typecode_with_no_library_of_its_own_is_pointed_at_pylibmagics() {
        let dir = Scratch::new();
        // The empty wheel's folder is `typecode-libmagic`, as it ships.
        let arm = environment(dir.path(), "scancode-toolkit", &["typecode", "typecode-libmagic", "pylibmagic"]);
        let intel = environment(dir.path(), "with-its-own", &["typecode", "typecode_libmagic", "pylibmagic"]);
        let without = environment(dir.path(), "no-pylibmagic", &["typecode", "typecode-libmagic"]);
        let other = environment(dir.path(), "no-typecode", &["pylibmagic"]);
        let hollow = environment(dir.path(), "hollow", &["typecode", "pylibmagic"]);
        std::fs::remove_file(hollow.join("pylibmagic").join(LIBRARY)).unwrap();
        for _ in 0..2 {
            point_at_it(dir.path()).unwrap();
            assert_eq!(std::fs::read_to_string(arm.join(NAME)).unwrap(), line());
            for left in [&intel, &without, &other, &hollow] {
                assert!(!left.join(NAME).exists(), "{}", left.display());
            }
        }
        // No uv tools at all: nothing to do.
        assert_eq!(point_at_it(&dir.path().join("none")), Ok(()));
    }

    /// A link at any step (the environment, its packages, the library) is
    /// never followed.
    #[test]
    fn no_link_is_followed() {
        let (dir, elsewhere) = (Scratch::new(), Scratch::new());
        let outside = environment(elsewhere.path(), "scancode-toolkit", &["typecode", "pylibmagic"]);
        let tools = dir.path().join(super::super::UV_TOOLS);
        std::fs::create_dir_all(&tools).unwrap();
        std::os::unix::fs::symlink(elsewhere.path().join(super::super::UV_TOOLS).join("scancode-toolkit"), tools.join("scancode-toolkit")).unwrap();
        let lib = tools.join("linked-packages").join("lib").join("python3.12");
        std::fs::create_dir_all(&lib).unwrap();
        std::os::unix::fs::symlink(&outside, lib.join("site-packages")).unwrap();
        point_at_it(dir.path()).unwrap();
        assert!(!outside.join(NAME).exists());
    }

    /// Python itself, starting in an environment with the line, names both
    /// files; a variable already set is kept. Skipped, and said, where the
    /// machine has no `python3` that makes environments.
    #[test]
    fn python_reads_the_line_as_it_starts() {
        let dir = Scratch::new();
        let venv = dir.path().join(super::super::UV_TOOLS).join("scancode-toolkit");
        let made = std::process::Command::new("python3").args(["-m", "venv", "--without-pip"]).arg(&venv).output();
        if !made.is_ok_and(|made| made.status.success()) {
            eprintln!("no python3 with venv here: nothing to try");
            return;
        }
        let lib = std::fs::read_dir(venv.join("lib")).unwrap().flatten().find(|entry| entry.file_name().to_string_lossy().starts_with("python")).unwrap().path();
        let site = lib.join("site-packages");
        for package in ["typecode", "pylibmagic"] {
            std::fs::create_dir_all(site.join(package)).unwrap();
        }
        std::fs::write(site.join("pylibmagic").join(LIBRARY), "library").unwrap();
        std::fs::write(site.join("pylibmagic").join(DATABASE), "database").unwrap();
        point_at_it(dir.path()).unwrap();
        let says = |chosen: Option<&str>| {
            let mut python = std::process::Command::new(venv.join("bin").join("python"));
            python.args(["-c", "import os; print(os.environ['TYPECODE_LIBMAGIC_PATH']); print(os.environ['TYPECODE_LIBMAGIC_DB_PATH'])"]);
            python.env_remove("TYPECODE_LIBMAGIC_PATH").env_remove("TYPECODE_LIBMAGIC_DB_PATH");
            if let Some(chosen) = chosen {
                python.env("TYPECODE_LIBMAGIC_PATH", chosen);
            }
            let ran = python.output().unwrap();
            assert!(ran.status.success() && ran.stderr.is_empty(), "{}", String::from_utf8_lossy(&ran.stderr));
            String::from_utf8(ran.stdout).unwrap().lines().map(str::to_owned).collect::<Vec<_>>()
        };
        let said = says(None);
        for (path, content) in [(&said[0], "library"), (&said[1], "database")] {
            assert_eq!(std::fs::read_to_string(path).unwrap(), content, "{path}");
        }
        assert_eq!(says(Some("/own/libmagic"))[0], "/own/libmagic");
        // Text sorts as `C` does; what `LC_ALL` said of the rest is kept.
        let locale = |all: Option<&str>| {
            let mut python = std::process::Command::new(venv.join("bin").join("python"));
            python.args(["-c", "import os; print([os.environ.get(name) for name in ('LC_ALL', 'LC_COLLATE', 'LC_MESSAGES', 'LC_TIME', 'LANG')])"]);
            python.env("LANG", "C.UTF-8").env_remove("LC_ALL").env_remove("LC_COLLATE").env_remove("LC_MESSAGES").env_remove("LC_TIME");
            if let Some(all) = all {
                python.env("LC_ALL", all);
            }
            String::from_utf8(python.output().unwrap().stdout).unwrap().trim().to_owned()
        };
        assert_eq!(locale(None), "[None, 'C', None, None, 'C.UTF-8']");
        assert_eq!(locale(Some("C.UTF-8")), "[None, 'C', 'C.UTF-8', 'C.UTF-8', 'C.UTF-8']");
    }
}
