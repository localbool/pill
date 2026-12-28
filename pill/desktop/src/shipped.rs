//! What a Pill installer put in the app's folder on Windows, by name and
//! size: the list each installer carries ([`LIST`], made as it is built by
//! `pill/scripts/windows-files-list.py`).
//!
//! The folder is the person's as much as Pill's: the installer lets them
//! choose one that holds other programs already. So an update moves and
//! removes what is on the list and nothing else (`swap_dir`), and a new
//! version is only taken for one when all of its own list is there: NSIS, run
//! silently, can leave out a file it could not write and still say it did well.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Deserialize;

/// The list, beside the app's program: written by the installer among the
/// last of its files.
pub const LIST: &str = "pill-files.json";
/// The same list, the first thing the installer writes and removed when it is
/// done (`pill/desktop/windows/installer-hooks.nsh`): what one that was cut
/// short may have left.
pub const PART: &str = "pill-files.part.json";
/// The largest list read.
const MAX: u64 = 8 << 20;
/// What every version has.
const NEEDED: [&str; 5] = [crate::swap_dir::MAIN_PROGRAM, "pill-hub.exe", "pill-node.exe", "pill-watchdog.exe", LIST];

#[derive(Deserialize)]
struct Said {
    version: String,
    /// A path under the app's folder, with `/`; its size, where it could be
    /// known as the list was made.
    files: BTreeMap<String, Option<u64>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shipped {
    pub version: String,
    /// Each file, and its size where the list knows it.
    pub files: Vec<(PathBuf, Option<u64>)>,
}

/// Whether `name` is a plain path under a folder, on Windows as elsewhere:
/// nothing that leaves it, names a drive or a stream, or that Windows would
/// read as another name.
fn plain(name: &str) -> bool {
    !name.is_empty() && name.split('/').all(|part| !part.is_empty() && !part.ends_with(['.', ' ']) && !part.contains(['\\', ':', '*', '?', '"', '<', '>', '|']) && !part.chars().any(char::is_control))
}

fn parse(bytes: &[u8]) -> Result<Shipped, String> {
    let said: Said = serde_json::from_slice(bytes).map_err(|err| err.to_string())?;
    if let Some(name) = said.files.keys().find(|name| !plain(name)) {
        return Err(format!("it names {name:?}, which is no file of the app's"));
    }
    if let Some(name) = NEEDED.iter().find(|name| !said.files.contains_key(**name)) {
        return Err(format!("it names no {name}"));
    }
    // Windows tells names apart by neither case.
    let mut seen = std::collections::HashSet::new();
    if let Some(name) = said.files.keys().find(|name| !seen.insert(name.to_lowercase())) {
        return Err(format!("it names {name:?} twice"));
    }
    Ok(Shipped { version: said.version, files: said.files.into_iter().map(|(name, size)| (name.split('/').collect(), size)).collect() })
}

/// The list of the version in `dir`: its own, [`LIST`].
pub fn read(dir: &Path) -> Result<Shipped, String> {
    read_as(dir, LIST)
}

/// The list `name` in `dir`: a plain file there, never through a link.
pub fn read_as(dir: &Path, name: &str) -> Result<Shipped, String> {
    let at = dir.join(name);
    let said = |why: String| format!("{}: {why}", at.display());
    let meta = std::fs::symlink_metadata(&at).map_err(|err| said(err.to_string()))?;
    if !meta.is_file() || meta.len() > MAX {
        return Err(said("not a list of the app's files".into()));
    }
    parse(&std::fs::read(&at).map_err(|err| said(err.to_string()))?).map_err(said)
}

impl Shipped {
    /// Every folder the files are in, those within others first.
    pub fn folders(&self) -> Vec<PathBuf> {
        let mut all: Vec<PathBuf> = self.files.iter().flat_map(|(file, _)| file.ancestors().skip(1)).filter(|dir| !dir.as_os_str().is_empty()).map(Path::to_path_buf).collect();
        all.sort_by(|a, b| b.components().count().cmp(&a.components().count()).then_with(|| a.cmp(b)));
        all.dedup();
        all
    }

    /// Whether all of it is in `dir`: each a file itself, of its size.
    pub fn whole(&self, dir: &Path) -> Result<(), String> {
        for folder in self.folders() {
            if !crate::swap_dir::real_dir(&dir.join(&folder)) {
                return Err(format!("no folder {}", folder.display()));
            }
        }
        for (file, size) in &self.files {
            let meta = std::fs::symlink_metadata(dir.join(file)).ok().filter(std::fs::Metadata::is_file).ok_or_else(|| format!("no {}", file.display()))?;
            if size.is_some_and(|size| size != meta.len()) {
                return Err(format!("{} of {} bytes, not {}", file.display(), meta.len(), size.unwrap_or_default()));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(more: &str) -> String {
        format!(r#"{{"version":"1.0.0","files":{{"Pill.exe":3,"pill-hub.exe":1,"pill-node.exe":1,"pill-watchdog.exe":1,"pill-files.json":null{more}}}}}"#)
    }

    #[test]
    fn a_list_names_plain_files_under_the_folder_and_every_program_needed() {
        let good = parse(list(r#","app/assets/a b-1.js":7,"uninstall.exe":null"#).as_bytes()).unwrap();
        assert_eq!(good.version, "1.0.0");
        assert!(good.files.contains(&(PathBuf::from("app").join("assets").join("a b-1.js"), Some(7))));
        assert_eq!(good.folders(), [Path::new("app/assets"), Path::new("app")], "the one within first");
        for bad in ["../x", "/x", "app//x", "app/../../x", "C:/x", "C:x", "app\\\\x", "x.", "x ", "app/.", "", "a:b", "x*", "a\\u0000b", "PILL.exe"] {
            assert!(parse(list(&format!(",\"{bad}\":1")).as_bytes()).is_err(), "{bad:?}");
        }
        assert!(parse(list("").replace("\"pill-hub.exe\":1,", "").as_bytes()).unwrap_err().contains("names no pill-hub.exe"));
        assert!(parse(b"{}").is_err() && parse(b"").is_err());
    }
}
