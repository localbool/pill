//! A VM with nothing running gives its memory back after
//! [`BALLOON_AFTER_MS`](super::BALLOON_AFTER_MS), and sleeps after the
//! member's idle time: its state is saved and its process ends, so it holds
//! no CPU and no memory. Where its state cannot be saved, it simply ends,
//! and the next command boots it cold. A pre-warmed VM no command has used
//! yet counts its idle time from when it came up, so it balloons and sleeps
//! the same way.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use pill_proto::vm::{VM_MEMORY_FLOOR_MB, VmState};

use super::{BALLOON_AFTER_MS, Vm, VmManager, driver};

impl VmManager {
    /// One look at every VM: run once a second, or by a test after moving
    /// its clock.
    pub async fn tick(&self) {
        let now = self.clock.now();
        let idle_sleep = self.settings().idle_sleep_ms;
        let vms: Vec<Arc<Vm>> = self.vms.lock().unwrap_or_else(std::sync::PoisonError::into_inner).values().cloned().collect();
        for vm in vms {
            if vm.running.load(Ordering::SeqCst) > 0 || !matches!(vm.state(), VmState::Running) {
                continue;
            }
            // One that stopped by itself is asleep: the next command boots it.
            let gone = vm.slot.try_lock().ok().and_then(|slot| slot.as_ref().and_then(|r| r.gone()));
            if let Some(why) = gone {
                tracing::warn!(vm = %vm.dir.display(), why, "a VM stopped by itself");
                if let Ok(mut slot) = vm.slot.try_lock() {
                    *slot = None;
                }
                // Asleep: what it held is free again (`Vm::set`), its
                // balloon and its pre-warm forgotten.
                vm.set(VmState::Sleeping);
                self.told();
                continue;
            }
            let since = vm.idle_since.load(Ordering::SeqCst);
            if since == 0 {
                continue;
            }
            let idle = now.saturating_sub(since);
            if idle >= idle_sleep {
                self.sleep_if_idle(&vm, idle_sleep).await;
            } else if idle >= BALLOON_AFTER_MS && !vm.ballooned.load(Ordering::SeqCst) {
                let slot = vm.slot.lock().await;
                // Looked at again once its slot is held: a command, a wake or
                // a pre-warm may have come meanwhile.
                if !self.idle_for(&vm, BALLOON_AFTER_MS) {
                    continue;
                }
                if let Some(running) = slot.as_ref() {
                    match running.balloon(VM_MEMORY_FLOOR_MB).await {
                        Ok(()) => vm.ballooned.store(true, Ordering::SeqCst),
                        Err(err) => {
                            tracing::debug!(error = %err, "the VM's balloon did not take memory back");
                            // Not asked again until it next runs something.
                            vm.ballooned.store(true, Ordering::SeqCst);
                        }
                    }
                }
            }
        }
    }

    /// Whether VM `vm` is running, has nothing running in it, and has had
    /// nothing to do for at least `ms` by the clock now.
    fn idle_for(&self, vm: &Vm, ms: u64) -> bool {
        let since = vm.idle_since.load(Ordering::SeqCst);
        vm.state() == VmState::Running && vm.running.load(Ordering::SeqCst) == 0 && since > 0 && self.clock.now().saturating_sub(since) >= ms
    }

    /// Puts one VM to sleep if it is still idle for `idle_sleep` once its
    /// slot is held: a pre-warm, a command or a wake that came between the
    /// reaper's look and the slot keeps it awake.
    async fn sleep_if_idle(&self, vm: &Vm, idle_sleep: u64) {
        let mut slot = vm.slot.lock().await;
        // (Nor in the middle of a copy of its sessions: it is looked at again in a
        // second.)
        if self.idle_for(vm, idle_sleep) && vm.keeping.try_lock().is_ok() {
            self.sleep_held(vm, &mut slot).await;
        }
    }

    /// Puts one VM to sleep, unless a command started in it meanwhile.
    pub(super) async fn sleep(&self, vm: &Vm) {
        let mut slot = vm.slot.lock().await;
        self.sleep_held(vm, &mut slot).await;
    }

    /// Puts one VM to sleep whose slot the caller holds, unless a command
    /// started in it meanwhile.
    pub(super) async fn sleep_held(&self, vm: &Vm, slot: &mut Option<Box<dyn driver::Running>>) {
        if vm.running.load(Ordering::SeqCst) > 0 {
            return;
        }
        let Some(running) = slot.take() else { return };
        vm.set(VmState::Stopping);
        self.told();
        let id = vm.meta.read().unwrap_or_else(std::sync::PoisonError::into_inner).id.clone();
        let state = vm.dir.join("state");
        // The guest writes its disks out first, whatever comes next: a VM
        // whose state cannot be saved ends, and a save can fail. Before that,
        // its harness's sessions are where the machine finds them: it may be
        // stopped with no command waking it again.
        if running.gone().is_none() {
            self.keep_disk_sessions(vm, running.as_ref(), driver::KEEP_ASLEEP_GRACE).await;
            running.sync().await;
        }
        // The VM's own driver says, not the one chosen now (a driver is
        // never switched under a VM that is awake, and one asleep may wake
        // on another).
        if running.can_save() {
            // The old state and its mark go first: a save that fails, or a
            // node killed during one, leaves no mark, so nothing half
            // written is ever restored. The mark is written whole once the
            // save worked.
            driver::discard_state(&state);
            match running.save().await {
                Ok(()) => match driver::mark_saved(&state) {
                    Ok(()) => tracing::info!(vm = id, "a VM went to sleep: its state is saved"),
                    Err(err) => {
                        driver::discard_state(&state);
                        tracing::warn!(vm = id, error = %err, "a VM's saved state could not be marked: it boots cold next time");
                    }
                },
                Err(err) => {
                    driver::discard_state(&state);
                    tracing::warn!(vm = id, error = %err, "a VM's state could not be saved: it boots cold next time");
                }
            }
        } else {
            if let Err(err) = running.stop().await {
                tracing::warn!(vm = id, error = %err, "a VM did not stop cleanly");
            }
            tracing::info!(vm = id, "a VM went to sleep: it boots cold next time");
        }
        vm.ballooned.store(false, Ordering::SeqCst);
        vm.set(VmState::Sleeping);
        self.told();
    }
}
