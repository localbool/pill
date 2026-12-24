//! What a VM's helper that was ended early left on the machine, taken back.
//!
//! On Windows `pill-vm-krun` gives the VM's own SID an ACE on every folder
//! the VM is given, and takes it away as it ends. Windows writes each file's
//! access list again for that, so on a large repository it takes a while. A
//! helper killed before it is done leaves a ledger of what it had granted;
//! `pill-vm-krun sweep` finishes from there. The node runs it once it starts
//! and whenever a helper may have left something, Isolated VMs on or off.
//!
//! All of it gives way to a VM that boots: access lists are changed one at a
//! time on the machine, and a boot waits only so long for its turn. What was
//! cut short is in the ledger, and swept later.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::Instant;

/// A helper just killed is given this long to be gone: a sweep leaves what a
/// process that still runs has granted alone.
pub const SETTLE: Duration = Duration::from_secs(5);
/// When a sweep or a clean-up that gave way to a boot is taken up again.
pub const AFTER_BOOT: Duration = Duration::from_secs(60);
/// When a sweep that could not do it all tries again: twice as long after
/// each that got no further, up to `RETRY_MOST`.
const RETRY: Duration = Duration::from_secs(600);
const RETRY_MOST: Duration = Duration::from_secs(6 * 3600);
/// The longest one clean-up or sweep runs: past it, it hangs.
pub const CLEAN_WITHIN: Duration = Duration::from_secs(600);

#[derive(Default)]
struct State {
    due: Option<Instant>,
    sweeping: bool,
    /// Sweeps in a row that got no further.
    stuck: u32,
}

/// How a sweep went.
#[derive(Debug, PartialEq)]
enum Went {
    /// Nothing is left.
    Done,
    /// It gave way to a VM that boots.
    GaveWay,
    /// Something is left, or may be; `further`: less than before.
    Left { further: bool },
}

/// Whether a sweep is owed, and the boots it gives way to.
pub struct Leftovers {
    state: Mutex<State>,
    /// How many VMs are being given their folders now.
    boots: watch::Sender<usize>,
}

impl Leftovers {
    /// One sweep is owed from the start: what an earlier run left.
    pub fn new() -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(State { due: Some(Instant::now()), sweeping: false, stuck: 0 }), boots: watch::channel(0).0 })
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A sweep is owed in `after`, or sooner if one already was: a helper may
    /// have left something new.
    pub fn owe(&self, after: Duration) {
        self.state().stuck = 0;
        self.due_in(after);
    }

    fn due_in(&self, after: Duration) {
        let at = Instant::now() + after;
        let mut state = self.state();
        state.due = Some(state.due.map_or(at, |due| due.min(at)));
    }

    /// What a sweep that `went` so leaves owed.
    fn then(&self, went: &Went) {
        match went {
            Went::Done => self.state().stuck = 0,
            Went::GaveWay => self.due_in(AFTER_BOOT),
            Went::Left { further } => {
                let after = {
                    let mut state = self.state();
                    state.stuck = if *further { 1 } else { state.stuck.saturating_add(1) };
                    RETRY.saturating_mul(1 << (state.stuck - 1).min(16)).min(RETRY_MOST)
                };
                self.due_in(after);
            }
        }
    }

    /// A VM boots: clean-ups and sweeps give way until it has its folders.
    pub fn booting(self: &Arc<Self>) -> Booting {
        self.boots.send_modify(|n| *n += 1);
        Booting { leftovers: self.clone(), granting: true, up: false }
    }

    /// When a sweep is owed, for tests: forgotten with `take`.
    #[cfg(all(test, unix))]
    pub(super) fn owed(&self, take: bool) -> Option<Duration> {
        let mut state = self.state();
        let due = state.due.map(|due| due.saturating_duration_since(Instant::now()));
        if take {
            state.due = None;
        }
        due
    }

    /// Returns once a VM boots (at once where one does already).
    pub async fn a_boot(&self) {
        // The sender is `self`'s: it is never gone while this waits.
        let _ = self.boots.subscribe().wait_for(|n| *n > 0).await;
    }

    /// Takes the sweep that is due now, if one is and nothing is in its way.
    fn take_due(&self) -> bool {
        let mut state = self.state();
        if state.sweeping || *self.boots.borrow() > 0 || state.due.is_none_or(|due| due > Instant::now()) {
            return false;
        }
        state.due = None;
        state.sweeping = true;
        true
    }

    /// Starts the sweep that is due, if any, with the helper `find` finds.
    pub fn sweep_if_due(self: &Arc<Self>, find: impl FnOnce() -> Option<PathBuf>) {
        if !self.take_due() {
            return;
        }
        let sweeping = Sweeping(self.clone());
        let Some(program) = find() else {
            self.then(&Went::Left { further: false });
            return;
        };
        tokio::spawn(async move {
            let went = sweeping.0.sweep(&program).await;
            sweeping.0.then(&went);
        });
    }

    /// Runs `<program> sweep`. What it could not do is a warning the first
    /// time alone.
    async fn sweep(&self, program: &Path) -> Went {
        const STUCK: Went = Went::Left { further: false };
        let known = self.state().stuck > 0;
        let warn = |why: std::fmt::Arguments<'_>| if known { tracing::debug!("{why}") } else { tracing::warn!("{why}") };
        let mut command = Command::new(program);
        command.arg("sweep").env_clear().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(super::driver::CREATE_NO_WINDOW);
        let started = Instant::now();
        let ran = async { crate::process::with_spawn_lock(|| command.spawn())?.wait_with_output().await };
        // Dropped where it is not waited for to its end, and killed with that.
        let out = tokio::select! {
            ran = tokio::time::timeout(CLEAN_WITHIN, ran) => match ran {
                Ok(Ok(out)) => out,
                Ok(Err(err)) => {
                    warn(format_args!("what ended Isolated VMs left was not swept: {err}"));
                    return STUCK;
                }
                Err(_) => {
                    warn(format_args!("sweeping what ended Isolated VMs left took over {} s: it is tried again later", CLEAN_WITHIN.as_secs()));
                    return STUCK;
                }
            },
            () = self.a_boot() => {
                tracing::info!("sweeping what ended Isolated VMs left gives way to a VM that boots");
                return Went::GaveWay;
            }
        };
        let said: Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
        let Some(left) = said["left"].as_u64() else {
            warn(format_args!("what ended Isolated VMs left was not swept: the helper said nothing readable ({})", out.status));
            return STUCK;
        };
        let (swept, took_ms) = (said["swept"].as_u64().unwrap_or(0), started.elapsed().as_millis() as u64);
        if swept > 0 {
            tracing::info!(swept, took_ms, "what ended Isolated VMs left was swept");
        }
        if left > 0 {
            warn(format_args!("some of what ended Isolated VMs left could not be swept ({left}): it is tried again later: {}", said["notes"]));
            return Went::Left { further: swept > 0 };
        }
        // Those of helpers that run, or may: most often of VMs that are up,
        // which is nothing to say. One may yet end with something left and
        // no one to hear it (its node is gone, or its pid is another's now).
        if said["skipped"].as_u64().unwrap_or(0) > 0 {
            return Went::Left { further: swept > 0 };
        }
        Went::Done
    }
}

/// A sweep that runs, until dropped, however it ends.
struct Sweeping(Arc<Leftovers>);

impl Drop for Sweeping {
    fn drop(&mut self) {
        self.0.state().sweeping = false;
    }
}

/// A VM that boots ([`Leftovers::booting`]). Let go of before it is
/// [`up`](Booting::up), its helper was killed part way: a sweep is owed.
pub struct Booting {
    leftovers: Arc<Leftovers>,
    granting: bool,
    up: bool,
}

impl Booting {
    /// It has its folders, or never will: others may go on.
    pub fn granted(&mut self) {
        if std::mem::take(&mut self.granting) {
            self.leftovers.boots.send_modify(|n| *n -= 1);
        }
    }

    /// Its helper is someone else's to end now.
    pub fn up(mut self) {
        self.up = true;
    }
}

impl Drop for Booting {
    fn drop(&mut self) {
        self.granted();
        if !self.up {
            self.leftovers.owe(SETTLE);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_sweep_is_owed_at_the_start_and_waits_for_a_boot() {
        let left = Leftovers::new();
        let mut boot = left.booting();
        assert!(!left.take_due(), "a VM boots");
        boot.granted();
        assert!(left.take_due(), "what an earlier run left");
        assert!(!left.take_due(), "one at a time");
        left.state().sweeping = false;
        assert!(!left.take_due(), "nothing more is owed");
        boot.up();
        assert!(left.state().due.is_none(), "a VM that is up left nothing");
        // One let go of part way did, once its helper is gone.
        drop(left.booting());
        assert!(!left.take_due());
        tokio::time::advance(SETTLE).await;
        assert!(left.take_due());
    }

    #[tokio::test(start_paused = true)]
    async fn the_sooner_of_two_sweeps_owed_is_kept() {
        let left = Leftovers::new();
        assert!(left.take_due());
        left.state().sweeping = false;
        left.owe(SETTLE);
        left.owe(RETRY);
        tokio::time::advance(SETTLE).await;
        assert!(left.take_due());
    }

    #[tokio::test(start_paused = true)]
    async fn a_sweep_that_gets_no_further_waits_longer_each_time_until_something_changes() {
        let left = Leftovers::new();
        let next = |went: Went| {
            left.state().due = None;
            left.then(&went);
            left.state().due.map(|due| (due - Instant::now()).as_secs() / 60)
        };
        let stuck = || Went::Left { further: false };
        assert_eq!([next(stuck()), next(stuck()), next(stuck())], [Some(10), Some(20), Some(40)]);
        // It got further: soon again.
        assert_eq!([next(Went::Left { further: true }), next(stuck())], [Some(10), Some(20)]);
        // A boot in its way says nothing of it.
        assert_eq!([next(Went::GaveWay), next(stuck())], [Some(1), Some(40)]);
        for _ in 0..40 {
            next(stuck());
        }
        assert_eq!(next(stuck()), Some(360), "but never longer than this");
        // Something new may be left.
        left.owe(SETTLE);
        assert_eq!(next(stuck()), Some(10));
        assert_eq!(next(Went::Done), None);
        assert_eq!(next(stuck()), Some(10));
    }

    #[tokio::test]
    async fn a_sweep_that_panics_is_not_taken_for_one_that_runs() {
        let left = Leftovers::new();
        let me = left.clone();
        assert!(tokio::spawn(async move { me.sweep_if_due(|| panic!("a test's")) }).await.is_err());
        assert!(!left.state().sweeping);
    }

    #[cfg(unix)]
    mod helper {
        use super::*;

        /// A stand-in helper that runs `body`.
        async fn script(dir: &Path, body: &str) -> PathBuf {
            use std::os::unix::fs::PermissionsExt;
            std::fs::create_dir_all(dir).unwrap();
            let path = dir.join(format!("helper-{}", uuid::Uuid::new_v4().simple()));
            std::fs::write(&path, format!("#!/bin/sh\n[ \"$1\" = sweep ] || exit 2\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            // Another test's fork may hold it open for writing a moment.
            for _ in 0..200 {
                match std::process::Command::new(&path).arg("ready").output() {
                    Err(err) if err.raw_os_error() == Some(libc::ETXTBSY) => tokio::time::sleep(Duration::from_millis(10)).await,
                    _ => break,
                }
            }
            path
        }

        #[tokio::test]
        async fn what_is_left_is_swept_again_later_and_nothing_left_is_not() {
            let dir = std::env::temp_dir().join(format!("pill-leftovers-{}", uuid::Uuid::new_v4().simple()));
            let left = Leftovers::new();
            let said = async |said: &str| left.sweep(&script(&dir, &format!("echo '{said}'")).await).await;
            assert_eq!(said(r#"{"swept":1,"left":0,"skipped":0,"notes":[]}"#).await, Went::Done);
            assert_eq!(said(r#"{"swept":0,"left":2,"skipped":0,"notes":["denied"]}"#).await, Went::Left { further: false });
            assert_eq!(said(r#"{"swept":1,"left":2,"skipped":0,"notes":["denied"]}"#).await, Went::Left { further: true });
            // One whose helper may still run: looked at again too.
            assert_eq!(said(r#"{"swept":0,"left":0,"skipped":1,"notes":[]}"#).await, Went::Left { further: false });
            assert_eq!(left.sweep(&script(&dir, "exit 2").await).await, Went::Left { further: false });
            assert_eq!(left.sweep(&dir.join("none")).await, Went::Left { further: false });
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[tokio::test]
        async fn a_sweep_gives_way_to_a_boot() {
            let dir = std::env::temp_dir().join(format!("pill-leftovers-{}", uuid::Uuid::new_v4().simple()));
            let slow = script(&dir, "exec /bin/sleep 60").await;
            let left = Leftovers::new();
            let boots = left.clone();
            let boot = tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(100)).await;
                boots.booting()
            });
            let started = std::time::Instant::now();
            assert_eq!(left.sweep(&slow).await, Went::GaveWay);
            assert!(started.elapsed() < Duration::from_secs(30), "{:?}", started.elapsed());
            drop(boot.await.unwrap());
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[cfg(all(test, windows))]
mod live {
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use pill_proto::vm::exec::Request;
    use pill_proto::vm::{Isolation, VmNetwork, VmSettings};

    use crate::vm::{VmManager, config, exec, image, paths, this_machines_driver};

    /// The ledgers of VMs whose clean-up is not done, by name.
    fn ledgers() -> Vec<String> {
        let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("pill-vm-krun").join("confine");
        std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok()).filter(|name| name.ends_with(".paths")).collect()
    }

    async fn none_left(within: Duration) -> bool {
        let until = Instant::now() + within;
        while !ledgers().is_empty() {
            if Instant::now() >= until {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        true
    }

    fn files() -> usize {
        std::env::var("PILL_TEST_FILES").ok().and_then(|n| n.parse().ok()).unwrap_or(50_000)
    }

    /// A real VM given a large repository, turned off: it is off at once, its
    /// helper is let finish; and one that dies as it cleans up is swept after
    /// by the node with Isolated VMs off, no other VM started.
    ///
    ///   PILL_TEST_VM_IMAGE=<guest image> PILL_VM_KRUN=<pill-vm-krun.exe, beside its krun.dll> \
    ///     test-pill_node.exe --ignored --exact vm::leftovers::live::a_large_repositorys_vm_leaves_nothing_once_vms_are_off --nocapture
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "boots a real VM: needs the hypervisor, an image and pill-vm-krun"]
    async fn a_large_repositorys_vm_leaves_nothing_once_vms_are_off() {
        let built = PathBuf::from(std::env::var_os("PILL_TEST_VM_IMAGE").expect("PILL_TEST_VM_IMAGE names the guest image"));
        assert_eq!(ledgers(), Vec::<String>::new(), "another VM's are there already");
        let data = paths::resolved(&std::env::temp_dir()).join(format!("pvl-{}", &uuid::Uuid::new_v4().simple().to_string()[..6]));
        let folder = data.join("threads").join("large");
        for n in 0..files() {
            let dir = folder.join(format!("a{}", n / 400)).join(format!("b{}", n / 20 % 20));
            if n % 20 == 0 {
                std::fs::create_dir_all(&dir).unwrap();
            }
            std::fs::write(dir.join(format!("f{n}")), b"x").unwrap();
        }
        image::install(&data, &built).unwrap();
        let manager = VmManager::new(&data, this_machines_driver(), Arc::new(config::SystemClock), std::env::current_exe().unwrap());
        manager.set_for_check();
        let on = VmSettings { enabled: true, network: VmNetwork::OFF, ..VmSettings::default() };
        manager.configure(on).await.unwrap();
        let probe = manager.probe().await;
        assert!(probe.available, "{:?}", probe.reason);
        manager.run().unwrap();
        for dies in [false, true] {
            manager.configure(on).await.unwrap();
            let vm = manager.assign(&Isolation { key: "large".into(), compartment: None, label: "large".into(), network: None }, &folder).unwrap();
            let request = Request { vm, argv: vec!["/bin/true".into()], cwd: paths::guest_cwd(&folder).unwrap(), env: Default::default() };
            let (socket, began) = (manager.exec_socket(), Instant::now());
            let exit = tokio::task::spawn_blocking(move || exec::run(&socket, &request, std::io::empty(), &mut std::io::sink(), &mut std::io::sink())).await.unwrap().unwrap();
            assert_eq!(exit.shell_code(), 0);
            println!("{} files: up, a command run, in {} ms", files(), began.elapsed().as_millis());
            let began = Instant::now();
            manager.configure(VmSettings { enabled: false, ..on }).await.unwrap();
            let left = ledgers();
            println!("off in {} ms; still cleaning up: {left:?}", began.elapsed().as_millis());
            if dies {
                let name = left.first().expect("it was done within its 5 s: PILL_TEST_FILES must be more");
                let pid: u32 = name.strip_prefix("pill.vm.").unwrap().split('.').next().unwrap().parse().unwrap();
                // Not `taskkill`: refused in an SSH sign-in on the test machine.
                pill_platform::process::os::signal(pid, pill_platform::process::os::Signal::Kill).unwrap();
                println!("its helper was killed {} ms after the stop", began.elapsed().as_millis());
                assert_eq!(&ledgers(), &left, "its ledger is there to sweep");
            }
            assert!(none_left(Duration::from_secs(300)).await, "left after 5 minutes: {:?}", ledgers());
            println!("nothing left {} ms after the stop{}", began.elapsed().as_millis(), if dies { ", swept with VMs off" } else { "" });
        }
        drop(manager);
        let _ = std::fs::remove_dir_all(&data);
    }
}
