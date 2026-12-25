//! An isolated thread's harness sessions, which outlive its VM.
//!
//! A harness in a VM keeps its sessions in a folder of the VM's scratch folder,
//! which is the machine's ([`KEPT`]). A VM that stops takes its own folder with
//! it (`super::image::remove_instance`): the sessions are moved out first
//! ([`take`]), into a folder of the thread's (`<data>/vm/sessions/<thread>`), and
//! into the scratch folder of the thread's next VM as that is made ([`give`]). So
//! its harness goes on with the session it had, and not with a new one.
//!
//! - **Sessions alone.** What is moved is named here. A run's home, with its
//!   settings and its stand-in for a credential, is never kept, nor anything else
//!   the guest left beside it.
//! - **One thread's.** The folder is found by the thread's id, and in one place at
//!   a time: a VM has it, or the machine does. No VM is shared a folder of
//!   another thread's, nor this one: only its scratch folder.
//! - **Never read here.** They are the guest's own files, links among them. Each
//!   folder is renamed whole, by its name in a folder held open, and one that is
//!   a link is left where it is.
//!
//! They go with the thread, or as it runs on its machine again
//! (`VmManager::let_out`), and by age as any session does (`crate::retention`).

use std::io;
use std::path::Path;

use pill_platform::sealed_root::at::{self, Kind};
use pill_platform::storage::{OsStorage, PrivateStorage};

/// Claude Code's transcripts, by project.
pub const CLAUDE: &str = "pill-claude-projects";
/// Codex's, by day. It finds one by its thread's id with none of its databases,
/// which are the VM's own.
pub const CODEX: &str = "pill-codex-sessions";
/// Pi's. Pi tells the machine the path of each, and is asked for it by that path
/// again, so it is one on both sides (as long as the VM is the same).
pub const PI: &str = "pill-pi-sessions";

/// The folders of a VM's scratch folder that are kept.
pub const KEPT: [&str; 3] = [CLAUDE, CODEX, PI];

/// What a kept folder is called while a later VM's takes its place.
const BEFORE: &str = ".before-";

/// Moves the sessions in the scratch folder `tmp` of a VM that has stopped into
/// the thread's folder `store`, made if need be. How many folders were moved.
/// What was there already is of a VM before this one: it goes once the later
/// one's is there, and stays where that cannot be moved. One folder that cannot
/// be moved keeps none of the others back.
pub fn take(tmp: &Path, store: &Path) -> io::Result<usize> {
    let Some(from) = open(tmp)? else { return Ok(0) };
    let (mut moved, mut failed) = (0, None);
    for name in KEPT {
        match holds_any(&from, name.as_ref()).and_then(|any| if any { take_one(&from, store, name) } else { Ok(false) }) {
            Ok(taken) => moved += usize::from(taken),
            Err(err) => failed = failed.or(Some(err)),
        }
    }
    // On Windows a file keeps what its old folder let in, the VM that ended
    // among them where its helper had yet to take that back: passed down anew.
    if moved > 0
        && let Err(err) = OsStorage.make_dir_private(store)
    {
        tracing::warn!(folder = %store.display(), error = %err, "who may open the harness sessions kept could not be set again");
    }
    failed.map_or(Ok(moved), Err)
}

fn take_one(from: &at::Dir, store: &Path, name: &str) -> io::Result<bool> {
    OsStorage.ensure_dir_private(store)?;
    let to = open(store)?.ok_or(io::ErrorKind::NotFound)?;
    put_back(&to, store, name)?;
    let before = format!("{BEFORE}{name}");
    let had = holds_any(&to, name.as_ref())?;
    if had {
        rename(&to, name, &to, &before)?;
    } else {
        remove(&store.join(name))?;
    }
    if let Err(err) = rename(from, name, &to, name) {
        // (What does not go back now does the next time: `put_back`.)
        if had {
            let _ = rename(&to, &before, &to, name);
        }
        return Err(err);
    }
    if had && let Err(err) = remove(&store.join(&before)) {
        tracing::info!(folder = %store.display(), error = %err, "the harness sessions a later VM's replaced could not be removed yet");
    }
    Ok(true)
}

/// Puts right what a [`take`] cut short left: what it had set aside is `name`
/// again, or goes where the later one's came.
fn put_back(dir: &at::Dir, store: &Path, name: &str) -> io::Result<()> {
    let before = format!("{BEFORE}{name}");
    if !there(dir, &before)? {
        Ok(())
    } else if there(dir, name)? {
        remove(&store.join(before))
    } else {
        rename(dir, &before, dir, name)
    }
}

/// Moves what [`take`] kept in `store` into the scratch folder `tmp` of a VM that
/// has not booted. One that is there already stays, and what was kept with it.
pub fn give(store: &Path, tmp: &Path) -> io::Result<usize> {
    let Some(from) = open(store)? else { return Ok(0) };
    let to = open(tmp)?.ok_or(io::ErrorKind::NotFound)?;
    let mut moved = 0;
    for name in KEPT {
        put_back(&from, store, name)?;
        if holds_any(&from, name.as_ref())? && !there(&to, name)? {
            rename(&from, name, &to, name)?;
            moved += 1;
        }
    }
    drop(from);
    // Empty now, as a rule; else what is in it is kept.
    let _ = std::fs::remove_dir(store);
    Ok(moved)
}

/// Renames a folder, by its name in folders held open. Windows moves none while
/// anything in it is open, as a virus scanner has it for a moment: tried again
/// for as long as a turn may wait for it.
fn rename(from: &at::Dir, name: &str, to: &at::Dir, new: &str) -> io::Result<()> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
    loop {
        match at::rename_between(from, name.as_ref(), to, new.as_ref()) {
            Err(err) if cfg!(windows) && err.kind() != io::ErrorKind::NotFound && std::time::Instant::now() < until => std::thread::sleep(std::time::Duration::from_millis(20)),
            renamed => return renamed,
        }
    }
}

fn there(dir: &at::Dir, name: &str) -> io::Result<bool> {
    match at::stat(dir, name.as_ref()) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

/// Removes a folder of kept sessions, or whatever is at its name; that there is
/// none is no error. A link goes as a link.
pub fn remove(at: &Path) -> io::Result<()> {
    let gone = match std::fs::symlink_metadata(at) {
        Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(at),
        Ok(_) => std::fs::remove_file(at),
        Err(err) => Err(err),
    };
    match gone {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

/// A folder of the node's own, held open: `None` where there is none. Never
/// through a link in its own place, but the way there is the node's and may lead
/// through one: the node's folder may be a link to where it is kept.
fn open(dir: &Path) -> io::Result<Option<at::Dir>> {
    let (Some(parent), Some(name)) = (dir.parent(), dir.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a folder of the node's"));
    };
    match at::open_path(parent).and_then(|parent| at::open_dir(&parent, name)) {
        Ok(dir) => Ok(Some(dir)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

/// Whether `name` in `dir` is a folder, itself and not where a link leads, with
/// anything in it.
fn holds_any(dir: &at::Dir, name: &std::ffi::OsStr) -> io::Result<bool> {
    match at::stat(dir, name) {
        // One that cannot be looked in, or listed (a guest may put more in it than
        // `names` lists), is not empty.
        Ok(stat) if stat.kind == Kind::Dir => Ok(at::open_dir(dir, name).and_then(|dir| at::names(&dir)).map_or(true, |names| !names.is_empty())),
        Ok(_) => Ok(false),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    struct Scratch(PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A VM's scratch folder, and where its thread's sessions are kept.
    fn scratch() -> (Scratch, PathBuf, PathBuf) {
        let at = std::env::temp_dir().join(format!("pill-vm-sessions-{}", uuid::Uuid::new_v4().simple()));
        let (tmp, store) = (at.join("tmp"), at.join("sessions").join("thr_1"));
        std::fs::create_dir_all(&tmp).unwrap();
        (Scratch(at), tmp, store)
    }

    fn write(at: PathBuf, text: &str) {
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, text).unwrap();
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn sessions_go_from_one_vm_to_the_next_and_nothing_else_does() {
        let (_scratch, tmp, store) = scratch();
        assert_eq!((take(&tmp, &store).unwrap(), store.exists()), (0, false), "nothing to keep");
        assert_eq!(take(&tmp.join("gone"), &store).unwrap(), 0);
        write(tmp.join(CLAUDE).join("-w/s.jsonl"), "one");
        write(tmp.join(CODEX).join("2026/12/24/r.jsonl"), "two");
        // None in it: not worth a place.
        std::fs::create_dir(tmp.join(PI)).unwrap();
        write(tmp.join("pill-codex-home-1/config.toml"), "a stand-in's");
        write(tmp.join("notes.txt"), "the agent's");
        assert_eq!(take(&tmp, &store).unwrap(), 2);
        assert_eq!(names(&store), [CLAUDE, CODEX]);
        assert_eq!(names(&tmp), ["notes.txt", "pill-codex-home-1", PI]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&store).unwrap().permissions().mode() & 0o777, 0o700);
        }
        let next = tmp.with_file_name("next");
        std::fs::create_dir(&next).unwrap();
        assert_eq!(give(&store, &next).unwrap(), 2);
        assert!(!store.exists(), "in one place at a time");
        assert_eq!(std::fs::read_to_string(next.join(CLAUDE).join("-w/s.jsonl")).unwrap(), "one");
        assert_eq!(std::fs::read_to_string(next.join(CODEX).join("2026/12/24/r.jsonl")).unwrap(), "two");
        assert_eq!(give(&store, &next).unwrap(), 0);
    }

    /// Kept twice with no VM given them between: the later VM's are the thread's,
    /// and one that had none takes nothing away.
    #[test]
    fn the_later_vms_sessions_stay() {
        let (_scratch, tmp, store) = scratch();
        write(store.join(CLAUDE).join("before.jsonl"), "x");
        write(store.join(CODEX).join("before.jsonl"), "x");
        write(tmp.join(CLAUDE).join("after.jsonl"), "x");
        std::fs::create_dir(tmp.join(CODEX)).unwrap();
        assert_eq!(take(&tmp, &store).unwrap(), 1);
        assert_eq!(names(&store.join(CLAUDE)), ["after.jsonl"]);
        assert_eq!(names(&store.join(CODEX)), ["before.jsonl"]);
        // A VM that has some already keeps its own.
        write(tmp.join(CLAUDE).join("its-own.jsonl"), "x");
        assert_eq!(give(&store, &tmp).unwrap(), 0);
        assert_eq!((names(&tmp.join(CLAUDE)), names(&store.join(CLAUDE))), (vec!["its-own.jsonl".to_owned()], vec!["after.jsonl".to_owned()]));
    }

    /// A take that fails or is cut short loses neither VM's: what was kept is
    /// there again, and the later one's still where it was.
    #[test]
    fn a_take_that_does_not_end_loses_nothing() {
        let (_scratch, tmp, store) = scratch();
        write(store.join(CODEX).join("before.jsonl"), "x");
        let to = open(&store).unwrap().unwrap();
        // The later one's is gone as it is to be moved.
        let from = open(&tmp).unwrap().unwrap();
        assert!(take_one(&from, &store, CODEX).is_err());
        assert_eq!((names(&store), names(&store.join(CODEX))), (vec![CODEX.to_owned()], vec!["before.jsonl".to_owned()]));
        // Ended between the two moves: put back for the next VM.
        let aside = format!("{BEFORE}{CODEX}");
        rename(&to, CODEX, &to, &aside).unwrap();
        assert_eq!(give(&store, &tmp).unwrap(), 1);
        assert_eq!(names(&tmp.join(CODEX)), ["before.jsonl"]);
        assert!(!store.exists());
        // Ended after them: the later one's stays.
        write(store.join(&aside).join("before.jsonl"), "x");
        write(store.join(CODEX).join("after.jsonl"), "x");
        std::fs::remove_dir_all(tmp.join(CODEX)).unwrap();
        assert_eq!(give(&store, &tmp).unwrap(), 1);
        assert_eq!(names(&tmp.join(CODEX)), ["after.jsonl"]);
        assert!(!store.exists());
    }

    /// The node's folder may be a link to where it is kept, or named from where the
    /// node runs: its VMs' sessions are kept all the same.
    #[cfg(unix)]
    #[test]
    fn sessions_are_kept_in_a_data_folder_behind_a_link() {
        let (scratch, tmp, _) = scratch();
        let data = scratch.0.with_extension("link");
        std::os::unix::fs::symlink(&scratch.0, &data).unwrap();
        write(tmp.join(CLAUDE).join("s.jsonl"), "x");
        let (tmp, store) = (data.join("tmp"), data.join("sessions").join("thr_1"));
        let kept = take(&tmp, &store);
        let given = give(&store, &tmp);
        std::fs::remove_file(&data).unwrap();
        assert_eq!((kept.unwrap(), given.unwrap()), (1, 1));
        assert_eq!(names(&scratch.0.join("tmp").join(CLAUDE)), ["s.jsonl"]);
        assert!(open(Path::new("no-such-folder/tmp")).unwrap().is_none());
        assert!(open(Path::new("/")).is_err());
    }

    /// One the guest let nobody into may not be moved: the others are all the same.
    #[cfg(unix)]
    #[test]
    fn one_folder_that_cannot_be_moved_keeps_no_other_back() {
        use std::os::unix::fs::PermissionsExt;
        let (_scratch, tmp, store) = scratch();
        write(tmp.join(CLAUDE).join("s.jsonl"), "x");
        write(tmp.join(CODEX).join("r.jsonl"), "x");
        std::fs::set_permissions(tmp.join(CLAUDE), std::fs::Permissions::from_mode(0o000)).unwrap();
        let taken = take(&tmp, &store);
        // (Root looks in all the same.)
        assert!(taken.is_err() || taken.is_ok_and(|moved| moved == 2));
        assert!(store.join(CODEX).join("r.jsonl").exists());
        for at in [tmp.join(CLAUDE), store.join(CLAUDE)] {
            let _ = std::fs::set_permissions(at, std::fs::Permissions::from_mode(0o755));
        }
    }

    /// What the VM's folder let in is let in no more to what was moved out of it.
    #[cfg(windows)]
    #[test]
    fn what_is_kept_lets_in_nobody_its_vms_folder_did() {
        let (_scratch, tmp, store) = scratch();
        let icacls = |args: &[&std::ffi::OsStr]| {
            let out = std::process::Command::new("icacls").args(args).output().unwrap();
            assert!(out.status.success(), "{out:?}");
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        // A package's SID that is nobody's here, as a VM's is once it has ended.
        // (`icacls` grants none it cannot look up.)
        let gone = "S-1-15-2-11-12-13-14-15-16-17";
        let grant = "$ErrorActionPreference = 'Stop'; $acl = [IO.Directory]::GetAccessControl($env:AT); $sid = New-Object System.Security.Principal.SecurityIdentifier($env:SID); $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'Modify', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))); [IO.Directory]::SetAccessControl($env:AT, $acl)";
        let out = std::process::Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", grant]).env("AT", &tmp).env("SID", gone).output().unwrap();
        assert!(out.status.success(), "{out:?}");
        write(tmp.join(CLAUDE).join("-w").join("s.jsonl"), "x");
        let file = |root: &Path| root.join(CLAUDE).join("-w").join("s.jsonl");
        assert!(icacls(&[file(&tmp).as_os_str()]).contains(gone));
        assert_eq!(take(&tmp, &store).unwrap(), 1);
        for at in [store.clone(), store.join(CLAUDE), file(&store)] {
            let said = icacls(&[at.as_os_str()]);
            assert!(!said.contains(gone), "{said}");
        }
        assert_eq!(std::fs::read_to_string(file(&store)).unwrap(), "x");
    }

    /// A guest's links lead nowhere from here: one in a folder's place is not
    /// taken for it, one inside goes along as a link, and what either names on the
    /// machine is neither moved nor removed.
    #[cfg(unix)]
    #[test]
    fn a_link_the_guest_planted_leads_nowhere() {
        use std::os::unix::fs::symlink;
        let (scratch, tmp, store) = scratch();
        let host = scratch.0.join("host");
        write(host.join("secret.jsonl"), "the host's own");
        symlink(&host, tmp.join(CLAUDE)).unwrap();
        write(tmp.join(CODEX).join("r.jsonl"), "x");
        symlink(&host, tmp.join(CODEX).join("out")).unwrap();
        assert_eq!(take(&tmp, &store).unwrap(), 1);
        assert_eq!(names(&store), [CODEX]);
        assert!(std::fs::symlink_metadata(store.join(CODEX).join("out")).unwrap().is_symlink());
        remove(&store).unwrap();
        remove(&store).unwrap();
        assert!(!store.exists());
        remove(&tmp.join(CLAUDE)).unwrap();
        assert_eq!(names(&host), ["secret.jsonl"]);
        // Nor is either folder reached through one.
        symlink(&host, &store).unwrap();
        write(tmp.join(CLAUDE).join("s.jsonl"), "x");
        assert!(take(&tmp, &store).is_err() && give(&store, &tmp).is_err());
        assert_eq!(names(&host), ["secret.jsonl"]);
    }
}
