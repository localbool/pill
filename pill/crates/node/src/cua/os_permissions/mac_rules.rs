//! What the node knows of macOS's own permission rules, with no call to
//! macOS in it: which version changed them, where each pane of System
//! Settings is, what a press on Allow does, and what has been asked for
//! already. The calls themselves are in `macos.rs`; all of this is tested
//! on any system.
//!
//! macOS 27.3 split Accessibility in two and took its switch away. An app
//! is added with + under "System & App Protection Override", for every app
//! or for a few; asking shows nothing (it only puts the app in the list
//! behind the +); `AXIsProcessTrusted` says yes once a single app is
//! allowed; and the old address of Full Disk Access no longer opens it.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use pill_proto::cua::permission;
use serde::{Deserialize, Serialize};

/// A macOS version, as far as these rules tell them apart: `27.3`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct MacVersion {
    pub major: u32,
    pub minor: u32,
}

/// The version that changed how Accessibility and Full Disk Access are given.
pub const OVERRIDE_SINCE: MacVersion = MacVersion { major: 27, minor: 3 };

impl MacVersion {
    /// `kern.osproductversion` (`27.3.1`, `27.10`, `28`) read by number, so
    /// 27.10 is after 27.3. None for anything else: a caller then goes by
    /// the older rules.
    pub fn parse(text: &str) -> Option<Self> {
        let mut parts = text.trim().split('.');
        let number = |part: &str| (!part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())).then(|| part.parse::<u32>().ok()).flatten();
        let major = number(parts.next()?)?;
        let minor = match parts.next() {
            Some(minor) => number(minor)?,
            None => 0,
        };
        Some(Self { major, minor })
    }

    /// Whether Accessibility and Full Disk Access are given the 27.3 way.
    pub fn overrides(self) -> bool {
        self >= OVERRIDE_SINCE
    }
}

impl std::fmt::Display for MacVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}", self.major, self.minor)
    }
}

impl From<MacVersion> for String {
    fn from(version: MacVersion) -> String {
        version.to_string()
    }
}

impl TryFrom<String> for MacVersion {
    type Error = String;
    fn try_from(text: String) -> Result<Self, String> {
        Self::parse(&text).ok_or_else(|| format!("`{text}` is no macOS version"))
    }
}

/// Whether `macos` gives them the 27.3 way; a version not known does not.
fn overrides(macos: Option<MacVersion>) -> bool {
    macos.is_some_and(MacVersion::overrides)
}

/// Where Privacy & Security keeps one permission: the one table of these
/// addresses for computer use and the integrations
/// (`integrations::local_permission`). The desktop app, which shares no
/// crate with the node, has Accessibility's alone (`desktop/src/tray.rs`).
///
/// From 27.3, Full Disk Access's only brings Privacy & Security to its row,
/// one level above its page.
pub fn settings_url(permission: &str, macos: Option<MacVersion>) -> Option<&'static str> {
    Some(match (permission, overrides(macos)) {
        (permission::ACCESSIBILITY, false) => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        (permission::ACCESSIBILITY, true) => "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility",
        (permission::FULL_DISK_ACCESS, false) => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        (permission::FULL_DISK_ACCESS, true) => "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles",
        (permission::SCREEN_RECORDING, _) => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        (permission::AUTOMATION, _) => "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
        _ => return None,
    })
}

/// How Accessibility stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Accessibility {
    /// For every app: the only grant computer use counts on.
    pub granted: bool,
    /// For some apps alone (27.3 and later).
    pub some_apps: bool,
}

/// How Accessibility stands, by macOS's two answers: `trusted`
/// (`AXIsProcessTrusted`), and `all_apps` (27.3's question whether it holds
/// for every app; None where macOS has no such question).
pub fn accessibility_of(trusted: bool, all_apps: Option<bool>) -> Accessibility {
    match all_apps {
        Some(all) => Accessibility { granted: all, some_apps: trusted && !all },
        None => Accessibility { granted: trusted, some_apps: false },
    }
}

/// Whether macOS should have the question whether Accessibility holds for
/// every app and does not (`found`: both its constants were): its one
/// answer for any app stands in then, and says granted for a single one.
pub fn question_missing(macos: Option<MacVersion>, found: bool) -> bool {
    overrides(macos) && !found
}

/// Whether a press opens the permission's pane once it has asked: when this
/// Mac was asked before (macOS shows its Screen Recording question once,
/// then nothing), and always for Accessibility from 27.3, where asking
/// shows nothing. Never over a first question, which it would hide.
pub fn opens_after_asking(permission: &str, asked_before: bool, macos: Option<MacVersion>) -> bool {
    match permission {
        permission::ACCESSIBILITY => asked_before || overrides(macos),
        permission::SCREEN_RECORDING => asked_before,
        _ => false,
    }
}

/// One press on Allow for Accessibility or Screen Recording: macOS is asked
/// (`ask`: whether it is granted now), that it was is kept, and its pane is
/// opened (`open`) where asking alone would show nothing.
pub fn press(permission: &str, macos: Option<MacVersion>, asked: &AskedLog, ask: impl FnOnce() -> bool, open: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let before = asked.has(permission);
    let granted = ask();
    asked.note(permission);
    if granted || !opens_after_asking(permission, before, macos) {
        return Ok(());
    }
    open()
}

/// What macOS has been asked for as this app, kept in the node's own folder
/// across its restarts: macOS does not say, and its Screen Recording
/// question is shown once ever. Kept for the app macOS charges (`host`), so
/// another one (Pill where Pill Node was) starts with nothing asked.
pub struct AskedLog {
    file: Option<PathBuf>,
    kept: Mutex<Asked>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Asked {
    #[serde(default)]
    host: String,
    #[serde(default)]
    asked: BTreeSet<String>,
}

/// The file in the node's folder.
pub const ASKED_FILE: &str = "os-permissions-asked.json";

impl AskedLog {
    /// What was kept in `data` for `host`; nothing asked where there is no
    /// such file, it cannot be read, or it is another app's.
    pub fn open(data: &Path, host: &str) -> Self {
        let file = data.join(ASKED_FILE);
        let kept = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Asked>(&bytes).ok()).filter(|kept| kept.host == host);
        Self { file: Some(file), kept: Mutex::new(kept.unwrap_or_else(|| Asked { host: host.to_owned(), asked: BTreeSet::new() })) }
    }

    pub fn has(&self, permission: &str) -> bool {
        super::locked(&self.kept).asked.contains(permission)
    }

    /// Everything asked for, by name.
    pub fn all(&self) -> BTreeSet<String> {
        super::locked(&self.kept).asked.clone()
    }

    /// Keeps each of the two that is granted now as asked for: turned off
    /// later, macOS has no question left for it, and its page is what a
    /// press opens. So one granted before this was kept is known too.
    pub fn note_granted(&self, accessibility: Option<bool>, screen_recording: Option<bool>) {
        for (permission, granted) in [(permission::ACCESSIBILITY, accessibility), (permission::SCREEN_RECORDING, screen_recording)] {
            if granted == Some(true) {
                self.note(permission);
            }
        }
    }

    /// Keeps that `permission` was asked for. A file that cannot be written
    /// is said in the log: it holds for this run all the same.
    pub fn note(&self, permission: &str) {
        let mut kept = super::locked(&self.kept);
        if !kept.asked.insert(permission.to_owned()) {
            return;
        }
        let Some(file) = &self.file else { return };
        // Whole or not at all: written beside it, then put in its place.
        let beside = file.with_extension("json.new");
        let written = serde_json::to_vec(&*kept).map_err(std::io::Error::other).and_then(|bytes| std::fs::write(&beside, bytes)).and_then(|()| std::fs::rename(&beside, file));
        if let Err(err) = written {
            tracing::warn!(error = %err, "computer use: which permissions macOS was asked for could not be kept");
        }
    }
}
