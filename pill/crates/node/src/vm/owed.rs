//! What is to go from `<data>/vm` once the disk it is on is back ([`super::is_away`]).
//!
//! A person may keep `<data>/vm` on another disk. A VM stopped while that is away leaves
//! its folder there, and a thread removed then leaves what says that it is isolated, its
//! shell and its VMs. The hub asks for either once, so it is kept here, beside `vm` and not
//! in it, until it is done: as the node next starts with the disk there, or as it runs
//! ([`super::VmManager::remove_leftovers`]). There is no such file while nothing is owed.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use pill_platform::storage::{OsStorage, PrivateStorage};
use serde::{Deserialize, Serialize};

const FILE: &str = "vm-owed.json";

/// A VM that was stopped, whose folder is to go.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct OwedVm {
    /// The thread it was of.
    pub key: String,
    /// The thread's harness sessions are taken out of the folder first, for its next VM.
    pub keep: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    /// By id.
    vms: BTreeMap<String, OwedVm>,
    /// The threads removed, each to be let out.
    threads: BTreeSet<String>,
}

pub(super) struct Owed {
    at: PathBuf,
    now: Mutex<Now>,
}

struct Now {
    kept: Kept,
    /// The file says what `kept` does. Not where it did not read, or could not be written:
    /// the next change writes it, though it changes nothing here.
    on_disk: bool,
}

impl Owed {
    pub fn load(data: &Path) -> Self {
        let at = data.join(FILE);
        let read = match std::fs::read(&at) {
            Ok(text) => serde_json::from_slice::<Kept>(&text).map_err(|err| err.to_string()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Kept::default()),
            Err(err) => Err(err.to_string()),
        };
        let on_disk = read.is_ok();
        let mut kept = read.unwrap_or_else(|why| {
            tracing::warn!(why, "what is to go of Isolated VMs whose disk was away does not read: it may stay there");
            Kept::default()
        });
        // (Each names a folder, or a file, of the node's.)
        kept.vms.retain(|id, vm| super::sockets::only_a_name(id).is_ok() && super::is_a_threads(&vm.key));
        kept.threads.retain(|key| super::is_a_threads(key));
        Self { at, now: Mutex::new(Now { kept, on_disk }) }
    }

    fn now(&self) -> std::sync::MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// More is owed, or less is to be kept of it. It is so for this run of the node though
    /// that could not be written.
    fn owe(&self, change: impl FnOnce(&mut Kept)) {
        let mut now = self.now();
        let before = now.kept.clone();
        change(&mut now.kept);
        if now.on_disk && now.kept == before {
            return;
        }
        let written = self.write(&now.kept);
        now.on_disk = written.is_ok();
        if let Err(err) = written {
            tracing::warn!(error = %err, "what is to go of an Isolated VM whose disk is away could not be kept: should the node start again before the disk is back, it stays there");
        }
    }

    /// Something is owed no more. It is still where that could not be written: a later start
    /// would find it owed again.
    fn settle(&self, change: impl FnOnce(&mut Kept)) -> std::io::Result<()> {
        let mut now = self.now();
        let mut kept = now.kept.clone();
        change(&mut kept);
        if now.on_disk && now.kept == kept {
            return Ok(());
        }
        self.write(&kept)?;
        *now = Now { kept, on_disk: true };
        Ok(())
    }

    /// `kept`, on disk before this returns.
    fn write(&self, kept: &Kept) -> std::io::Result<()> {
        let part = self.at.with_extension("json.part");
        // (One a write cut short left.)
        let _ = std::fs::remove_file(&part);
        let written = OsStorage.create_file_private(&part).and_then(|mut file| file.write_all(&serde_json::to_vec(kept)?)).and_then(|()| OsStorage.replace_atomic(&part, &self.at));
        if written.is_err() {
            let _ = std::fs::remove_file(&part);
        } else if *kept == Kept::default() {
            // (It says that nothing is owed, should it stay.)
            let _ = std::fs::remove_file(&self.at);
        }
        written
    }

    /// VM `id` of thread `key` was stopped, and its folder is to go. `keep`: with its
    /// thread's harness sessions taken out first, unless it was said before that none are.
    pub fn owe_vm(&self, id: &str, key: &str, keep: bool) {
        self.owe(|kept| {
            let vm = kept.vms.entry(id.to_owned()).or_insert_with(|| OwedVm { key: key.to_owned(), keep });
            vm.keep &= keep;
        });
    }

    /// Nothing thread `key` ran in the VMs that are to go is kept.
    pub fn keep_none_of(&self, key: &str) {
        self.owe(|kept| kept.vms.values_mut().filter(|vm| vm.key == key).for_each(|vm| vm.keep = false));
    }

    pub fn vm(&self, id: &str) -> Option<OwedVm> {
        self.now().kept.vms.get(id).cloned()
    }

    pub fn vm_ids(&self) -> Vec<String> {
        self.now().kept.vms.keys().cloned().collect()
    }

    pub fn vms_of(&self, key: &str) -> Vec<String> {
        self.now().kept.vms.iter().filter(|(_, vm)| vm.key == key).map(|(id, _)| id.clone()).collect()
    }

    /// The folder of VM `id` is gone.
    pub fn settle_vm(&self, id: &str) -> std::io::Result<()> {
        self.settle(|kept| {
            kept.vms.remove(id);
        })
    }

    /// Thread `key` was removed, and is to be let out.
    pub fn owe_thread(&self, key: &str) {
        self.owe(|kept| {
            kept.threads.insert(key.to_owned());
        });
    }

    pub fn threads(&self) -> Vec<String> {
        self.now().kept.threads.iter().cloned().collect()
    }

    pub fn has_thread(&self, key: &str) -> bool {
        self.now().kept.threads.contains(key)
    }

    /// Thread `key` was let out, or is here again.
    pub fn settle_thread(&self, key: &str) -> std::io::Result<()> {
        self.settle(|kept| {
            kept.threads.remove(key);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Data(PathBuf);

    impl Data {
        fn new() -> Self {
            let at = std::env::temp_dir().join(format!("pill-vm-owed-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir(&at).unwrap();
            Self(at)
        }
    }

    impl Drop for Data {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn what_is_owed_outlives_the_node_until_it_is_settled() {
        let data = Data::new();
        let owed = Owed::load(&data.0);
        owed.keep_none_of("thr_a");
        owed.settle_thread("thr_a").unwrap();
        assert!(!data.0.join(FILE).exists(), "nothing is owed");
        owed.owe_vm("vm-a", "thr_a", true);
        owed.owe_vm("vm-b", "thr_b", true);
        owed.owe_thread("thr_gone");
        owed.keep_none_of("thr_b");
        // (Not again, once none are to be.)
        owed.owe_vm("vm-b", "thr_b", true);
        let owed = Owed::load(&data.0);
        assert_eq!(owed.vm("vm-a"), Some(OwedVm { key: "thr_a".into(), keep: true }));
        assert_eq!(owed.vm("vm-b"), Some(OwedVm { key: "thr_b".into(), keep: false }));
        assert_eq!((owed.vms_of("thr_a"), owed.threads()), (vec!["vm-a".to_owned()], vec!["thr_gone".to_owned()]));
        for id in owed.vm_ids() {
            owed.settle_vm(&id).unwrap();
        }
        assert!(Owed::load(&data.0).has_thread("thr_gone"));
        owed.settle_thread("thr_gone").unwrap();
        assert_eq!(std::fs::read_dir(&data.0).unwrap().count(), 0);
    }

    /// A thread here again is settled on disk though nothing was read of it: what did not
    /// read may name it, and may read at a later start.
    #[test]
    fn what_does_not_read_is_written_over_by_the_next_change() {
        let data = Data::new();
        std::fs::write(data.0.join(FILE), "{").unwrap();
        let owed = Owed::load(&data.0);
        assert!(owed.vm_ids().is_empty() && owed.threads().is_empty());
        owed.settle_thread("thr_a").unwrap();
        assert!(!data.0.join(FILE).exists());
    }

    /// What cannot be written is owed still, whether that is more or less.
    #[test]
    fn what_cannot_be_written_is_owed_while_the_node_runs() {
        let data = Data::new();
        let owed = Owed::load(&data.0);
        owed.owe_thread("thr_a");
        // A folder with something in it is where the file is written first.
        let part = data.0.join(FILE).with_extension("json.part");
        std::fs::create_dir_all(part.join("in the way")).unwrap();
        owed.owe_thread("thr_b");
        owed.settle_thread("thr_a").unwrap_err();
        assert_eq!(owed.threads(), ["thr_a", "thr_b"]);
        assert_eq!(Owed::load(&data.0).threads(), ["thr_a"]);
        std::fs::remove_dir_all(&part).unwrap();
        owed.owe_thread("thr_b");
        assert_eq!(Owed::load(&data.0).threads(), ["thr_a", "thr_b"]);
    }

    /// Nothing outside the node's own folders is named by it.
    #[test]
    fn what_names_no_vm_or_thread_is_not_owed() {
        let data = Data::new();
        std::fs::write(data.0.join(FILE), r#"{"vms":{"../x":{"key":"thr_a","keep":true},"vm-a":{"key":"../y","keep":true}},"threads":["../z"]}"#).unwrap();
        let owed = Owed::load(&data.0);
        assert!(owed.vm_ids().is_empty() && owed.threads().is_empty());
    }
}
