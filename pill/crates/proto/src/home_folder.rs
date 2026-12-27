//! A machine's home folder, as its node says it, and whether two paths on
//! that machine name one folder: `~/.claude/projects` is
//! `/Users/ana/.claude/projects` on the node whose home is `/Users/ana`, and
//! on no other.
//!
//! `~` is only ever written out, with the home that node said. A home is
//! never guessed from what a path looks like, and nothing is cut from a whole
//! path: another account's folder is another folder.
//! `client/app/src/memory/found.ts` compares them the same way.

use crate::node_files::{normal_path, TASK_PATH_CHARS_MOST};

/// Whether a path starts at a Windows drive (`C:\`, `c:/`).
fn on_a_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/')
}

/// The home folder a node says is its own
/// ([`crate::wire::Hello::home`]), in one form, when it is one a path may be
/// told by: a whole path (from `/`, or a Windows drive) to a folder below the
/// root, no `..` nor another name of dots and spaces alone (Windows reads one
/// as none, so the path would be the folder above it), no control characters,
/// not too long. `None` for any other.
pub fn home_ok(said: &str) -> Option<String> {
    let said = said.trim();
    let no_name = |part: &str| !part.is_empty() && part != "." && part.chars().all(|c| c == '.' || c.is_whitespace());
    if said.chars().any(char::is_control) || said.chars().count() > TASK_PATH_CHARS_MOST || said.split(['/', '\\']).any(no_name) {
        return None;
    }
    if on_a_drive(said) {
        // As `normal_path` does one from `/`, with the drive's own slash.
        let (drive, rest) = said.split_at(3);
        let names: Vec<&str> = rest.split(['/', '\\']).filter(|part| !part.is_empty() && *part != ".").collect();
        return (!names.is_empty()).then(|| format!("{drive}{}", names.join(&drive[2..])));
    }
    normal_path(said).filter(|home| home.starts_with('/') && home != "/")
}

/// A path as it is compared: one slash between names, none at the end, and
/// on a Windows drive (`windows`: the machine's home is on one) `/` for `\`
/// and any case.
fn plain(path: &str, windows: bool) -> String {
    let path = path.trim();
    if windows || on_a_drive(path) || path.starts_with("~\\") {
        let path = path.replace('\\', "/").to_lowercase();
        return normal_path(&path).unwrap_or_default();
    }
    normal_path(path).unwrap_or_default()
}

/// Whether `a` and `b` name one folder on the machine whose home is `home`
/// (as [`home_ok`] took it).
pub fn same_folder(a: &str, b: &str, home: &str) -> bool {
    let windows = on_a_drive(home);
    let whole = |path: &str| {
        let path = plain(path, windows);
        match path.strip_prefix('~') {
            // (`~ana` is a name of its own, never this home)
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{}{rest}", plain(home, windows)),
            _ => path,
        }
    };
    whole(a) == whole(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_home_is_a_whole_path_below_the_root() {
        for (said, home) in [
            ("/Users/ana", "/Users/ana"),
            (" /Users//ana/ ", "/Users/ana"),
            ("/root", "/root"),
            ("/var/home/ana", "/var/home/ana"),
            ("C:\\Users\\Ana", "C:\\Users\\Ana"),
            ("C:\\Users\\Ana\\", "C:\\Users\\Ana"),
            ("C:\\Users\\\\Ana", "C:\\Users\\Ana"),
            ("C:\\Users\\Ana\\.", "C:\\Users\\Ana"),
            ("C:\\.\\Users/./Ana\\/", "C:\\Users\\Ana"),
            ("d:/Ana", "d:/Ana"),
            ("d:/Users\\Ana Lee//", "d:/Users/Ana Lee"),
        ] {
            assert_eq!(home_ok(said).as_deref(), Some(home), "{said}");
            assert_eq!(home_ok(home).as_deref(), Some(home), "taken again as it is kept");
        }
        for said in ["", " ", "/", "//", "~", "~/x", "Users/ana", "C:", "C:\\", "C:/", "\\\\server\\ana", "/Users/../ana", "C:\\Users\\..\\Ana", "/Users/a\nna", &format!("/{}", "a".repeat(TASK_PATH_CHARS_MOST))] {
            assert_eq!(home_ok(said), None, "{said:?}");
        }
        // A root under another spelling is a root: `~/.codex` is never
        // `C:\.codex`, nor `/.codex`.
        for said in ["C:\\.", "C:\\/./.", "C:\\ /", "C:\\ \\.", "C:/./", "C:\\...", "C:\\. .\\", "C:\\Users\\ \\Ana", "/.", "/./.", "/ /", "/ /.", "/.../"] {
            assert_eq!(home_ok(said), None, "{said:?}");
        }
    }

    #[test]
    fn a_folder_from_the_home_is_that_folder_written_whole() {
        let same = |a: &str, b: &str, home: &str| {
            assert_eq!(same_folder(a, b, home), same_folder(b, a, home), "either way round: {a} {b}");
            same_folder(a, b, home)
        };
        let home = "/Users/ana";
        for (a, b) in [
            ("~/.claude/projects", "/Users/ana/.claude/projects"),
            ("~/.claude/projects/", "/Users/ana//.claude/./projects"),
            ("~/.claude/projects", "/Users/ana/.claude/projects/"),
            ("~", "/Users/ana"),
            ("~/", "/Users/ana/"),
            ("/opt/x/", "/opt/x"),
        ] {
            assert!(same(a, b, home), "{a} {b}");
        }
        for (a, b) in [
            // Another account, one whose name starts the same, and the same
            // folder outside any home.
            ("~/.codex", "/Users/sam/.codex"),
            ("~/.codex", "/Users/ana2/.codex"),
            ("~2/.codex", "/Users/ana2/.codex"),
            ("~", "/Users/ana2"),
            ("~/.codex", "/home/ana/.codex"),
            ("~/.codex", "/Volumes/x/Users/ana/.codex"),
            ("~/.codex", "/.codex"),
            ("~/.codex", ".codex"),
            ("~sam/.codex", "/Users/anasam/.codex"),
            // Two folders of one home, and any case but on Windows.
            ("~/.codex", "/Users/ana/.codex2"),
            ("~/.codex", "/Users/ana"),
            ("~/.Codex", "/Users/ana/.codex"),
            ("/Users/sam/.codex", "/Users/kim/.codex"),
        ] {
            assert!(!same(a, b, home), "{a} {b}");
        }
        // That same path is another machine's `~` only where that is its home.
        assert!(!same("~/.codex", "/Users/ana/.codex", "/home/ana"));
    }

    #[test]
    fn on_windows_either_slash_and_any_case() {
        let home = "C:\\Users\\Ana";
        for whole in ["C:\\Users\\Ana\\.codex\\sessions", "c:/users/ana/.codex/sessions/", "C:\\Users\\Ana/.Codex\\Sessions"] {
            for short in ["~/.codex/sessions", "~\\.codex\\sessions", "~/.Codex\\sessions\\"] {
                assert!(same_folder(short, whole, home), "{short} {whole}");
            }
        }
        assert!(same_folder("~", "c:\\users\\ana\\", home));
        for other in ["C:\\Users\\Ana2\\.codex\\sessions", "D:\\Users\\Ana\\.codex\\sessions", "C:\\Users\\Sam\\.codex\\sessions", "/Users/Ana/.codex/sessions"] {
            assert!(!same_folder("~/.codex/sessions", other, home), "{other}");
        }
    }
}
