//! The VM's settings as the member set them, kept in the node's folder, and
//! the clock the manager reads (tests move their own).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use pill_proto::vm::VmSettings;

pub fn config_path(data: &Path) -> PathBuf {
    data.join("vm").join("config.json")
}

/// The settings last taken, or the defaults.
pub fn load(data: &Path) -> VmSettings {
    std::fs::read_to_string(config_path(data))
        .ok()
        .and_then(|text| serde_json::from_str::<VmSettings>(&text).ok())
        .filter(|s| s.check().is_ok())
        .unwrap_or_default()
}

pub fn save(data: &Path, settings: &VmSettings) -> std::io::Result<()> {
    let path = config_path(data);
    std::fs::create_dir_all(path.parent().expect("a parent"))?;
    let part = path.with_extension("json.part");
    std::fs::write(&part, serde_json::to_vec_pretty(settings)?)?;
    std::fs::rename(part, path)
}

pub trait Clock: Send + Sync {
    /// Milliseconds since the epoch.
    fn now(&self) -> u64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> u64 {
        crate::node::now_ms() as u64
    }
}

/// A clock tests move by hand.
#[derive(Default)]
pub struct ManualClock(AtomicU64);

impl ManualClock {
    pub fn at(ms: u64) -> Self {
        Self(AtomicU64::new(ms))
    }
    pub fn advance(&self, ms: u64) {
        self.0.fetch_add(ms, Ordering::SeqCst);
    }
}

impl Clock for ManualClock {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}
