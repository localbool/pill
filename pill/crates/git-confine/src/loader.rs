//! Where a program's libraries are looked for before it runs its first line.
//!
//! The loader reads `LD_LIBRARY_PATH` and the like (`DYLD_…` on a Mac) as the
//! program starts, and takes an empty or relative entry from the folder it is
//! started *in*, as a shell does with `PATH`. There, a `libc.so.6` is one that
//! folder's writer put there. Nothing the program does is early enough to stop
//! it: whoever starts it gives it these with absolute entries alone. glibc
//! does the same with `GCONV_PATH` once the program converts text.

use std::ffi::OsString;

/// How the entries of a loader's variable are told apart, and which are kept.
#[cfg(unix)]
struct Var {
    name: &'static str,
    /// What the loaders split it at, any of them; nothing where it is one path.
    ends: &'static [u8],
    /// A name with no `/` is a library looked for where libraries are, not a
    /// file in the folder: kept.
    bare: bool,
}

/// The variables that say where code to load is. (Not all a loader reads: those
/// that say where it writes what it found, as `LD_DEBUG_OUTPUT` does, are left.)
/// glibc splits `LD_LIBRARY_PATH` at `;` as well as `:`, musl at a line break.
/// One system's say nothing to another's loader.
#[cfg(unix)]
const VARS: &[Var] = &[
    Var { name: "LD_LIBRARY_PATH", ends: b":;\n", bare: false },
    Var { name: "LD_PRELOAD", ends: b": \t\n\x0b\x0c\r", bare: true },
    Var { name: "LD_AUDIT", ends: b":", bare: true },
    Var { name: "GCONV_PATH", ends: b":", bare: false },
    Var { name: "DYLD_LIBRARY_PATH", ends: b":", bare: false },
    Var { name: "DYLD_FALLBACK_LIBRARY_PATH", ends: b":", bare: false },
    Var { name: "DYLD_VERSIONED_LIBRARY_PATH", ends: b":", bare: false },
    Var { name: "DYLD_FRAMEWORK_PATH", ends: b":", bare: false },
    Var { name: "DYLD_FALLBACK_FRAMEWORK_PATH", ends: b":", bare: false },
    Var { name: "DYLD_VERSIONED_FRAMEWORK_PATH", ends: b":", bare: false },
    Var { name: "DYLD_INSERT_LIBRARIES", ends: b":", bare: false },
    Var { name: "DYLD_ROOT_PATH", ends: b"", bare: false },
    Var { name: "DYLD_SHARED_CACHE_DIR", ends: b"", bare: false },
];

#[cfg(unix)]
impl Var {
    /// The entries of `value` that are kept, in their order; none where none
    /// is: an empty value is an empty entry to some loaders.
    fn kept(&self, value: &std::ffi::OsStr) -> Option<OsString> {
        use std::os::unix::ffi::{OsStrExt, OsStringExt};
        let bare = |entry: &[u8]| self.bare && !entry.contains(&b'/') && !matches!(entry, b"" | b"." | b"..");
        let kept: Vec<&[u8]> = value.as_bytes().split(|byte| self.ends.contains(byte)).filter(|entry| entry.starts_with(b"/") || bare(entry)).collect();
        (!kept.is_empty()).then(|| OsString::from_vec(kept.join(&b':')))
    }
}

/// What to change of this process's own variables for a program started where
/// someone else may write: each loader's variable with an empty or relative
/// entry, given its absolute ones alone, or taken away (none) where it has no
/// other. An entry said by `$ORIGIN` or `@executable_path` is not absolute.
/// Nothing on Windows, whose loader reads `PATH`.
pub fn loader_vars() -> Vec<(&'static str, Option<OsString>)> {
    #[cfg(unix)]
    return VARS
        .iter()
        .filter_map(|var| {
            let value = std::env::var_os(var.name)?;
            let kept = var.kept(&value);
            (kept.as_ref() != Some(&value)).then_some((var.name, kept))
        })
        .collect();
    #[cfg(not(unix))]
    Vec::new()
}

/// Makes [`loader_vars`]'s changes to this process itself, so that all it
/// starts from then on has them.
///
/// # Safety
///
/// No other thread may be running: the environment cannot be changed while one
/// may read it.
pub unsafe fn clean_loader_vars() {
    for (name, kept) in loader_vars() {
        match kept {
            Some(kept) => std::env::set_var(name, kept),
            None => std::env::remove_var(name),
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    fn kept(name: &str, value: &str) -> Option<String> {
        let var = VARS.iter().find(|var| var.name == name).unwrap();
        var.kept(OsStr::new(value)).map(|kept| kept.into_string().unwrap())
    }

    #[test]
    fn a_loaders_folders_are_its_absolute_ones_alone() {
        for (value, left) in [
            ("/opt/lib", Some("/opt/lib")),
            ("/b:/a:/b", Some("/b:/a:/b")),
            ("/opt/a b/$LIB:/x", Some("/opt/a b/$LIB:/x")),
            ("/opt/lib:", Some("/opt/lib")),
            (":/opt/lib", Some("/opt/lib")),
            ("/a::/b", Some("/a:/b")),
            (".:/a:./lib:../lib:lib:/b:~/lib", Some("/a:/b")),
            ("$ORIGIN/lib:/a", Some("/a")),
            ("", None),
            (":", None),
            (".", None),
            ("lib:./lib", None),
        ] {
            assert_eq!(kept("LD_LIBRARY_PATH", value).as_deref(), left, "{value:?}");
            assert_eq!(kept("DYLD_LIBRARY_PATH", value).as_deref(), left, "{value:?}");
            assert_eq!(kept("GCONV_PATH", value).as_deref(), left, "{value:?}");
        }
        // Each at what its own loader splits it at.
        for (value, left) in [("/a;", "/a"), (";/a", "/a"), ("/a;.;/b", "/a:/b"), ("/a\n.\n/b", "/a:/b")] {
            assert_eq!(kept("LD_LIBRARY_PATH", value).as_deref(), Some(left), "{value:?}");
        }
        assert_eq!(kept("DYLD_LIBRARY_PATH", "/a;b:.").as_deref(), Some("/a;b"));
    }

    #[test]
    fn one_path_is_kept_whole_or_not_at_all() {
        for name in ["DYLD_ROOT_PATH", "DYLD_SHARED_CACHE_DIR"] {
            for (value, left) in [("/a", Some("/a")), ("/a:b", Some("/a:b")), ("/a b;c:", Some("/a b;c:")), ("", None), (".", None), ("a", None), ("./a", None), ("a:/b", None), (":/b", None)] {
                assert_eq!(kept(name, value).as_deref(), left, "{name}={value:?}");
            }
        }
    }

    #[test]
    fn a_library_named_by_a_relative_path_is_not_loaded_first() {
        for (value, left) in [
            ("/x/a.so", Some("/x/a.so")),
            ("libjemalloc.so.2", Some("libjemalloc.so.2")),
            ("./a.so", None),
            ("lib/a.so /x/b.so libc.so.6:../c.so", Some("/x/b.so:libc.so.6")),
            (" ", None),
            (".", None),
            ("..:. a.so", Some("a.so")),
        ] {
            assert_eq!(kept("LD_PRELOAD", value).as_deref(), left, "{value:?}");
        }
        assert_eq!(kept("LD_AUDIT", "/x/a b.so:./a.so:.:..").as_deref(), Some("/x/a b.so"));
        // A Mac's looks for a bare name in the folder, too.
        assert_eq!(kept("DYLD_INSERT_LIBRARIES", "a.dylib:/x/b.dylib:./c.dylib").as_deref(), Some("/x/b.dylib"));
    }
}
