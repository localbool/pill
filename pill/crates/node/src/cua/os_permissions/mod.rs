//! The node's own look at the OS permissions computer use needs, whether
//! or not computer use is on and whether or not its driver runs.
//!
//! A probe ([`OsPermissionProbe`]) gathers what the system says
//! ([`Facts`]): macOS's privacy grants (Accessibility, Screen Recording,
//! Automation, Full Disk Access), whether Windows runs it in a signed-in
//! desktop and as administrator, which desktop Linux has and whether its
//! Wayland portal can grant the screen. [`shape`] turns that into the rows
//! a screen draws ([`CuaPermission`]), in the words and order of
//! `pill/docs/computer-use-ux-spec.md` §6, and [`PermissionCenter`] keeps
//! what was seen and says when a grant waits for the driver to start again
//! ([`CuaPermissionState::RestartRequired`]).
//!
//! Everything but the probes themselves is plain logic, tested on any
//! system with a stand-in probe.

#[cfg(target_os = "linux")]
pub mod linux;
pub mod mac_rules;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

use mac_rules::MacVersion;
use pill_proto::cua::{permission, CuaPermission, CuaPermissionState, CuaPermissions};
use pill_proto::Millis;
use serde::{Deserialize, Serialize};

/// This Mac's version; None off macOS, and where it does not say.
pub fn mac_version() -> Option<MacVersion> {
    #[cfg(target_os = "macos")]
    {
        macos::version()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// How Automation of System Events stands (macOS).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutomationFact {
    Granted,
    /// The person said no: macOS does not ask again.
    Denied,
    /// macOS has not asked yet.
    NotAsked,
    /// Not known: System Events is not running, or macOS said something
    /// else.
    #[default]
    Unknown,
}

/// What macOS says.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MacFacts {
    /// Granted for every app. One given for some apps alone is not.
    #[serde(default)]
    pub accessibility: Option<bool>,
    /// Not granted for every app, but for some (macOS 27.3 and later).
    #[serde(default)]
    pub accessibility_some_apps: bool,
    #[serde(default)]
    pub screen_recording: Option<bool>,
    #[serde(default)]
    pub automation: AutomationFact,
    #[serde(default)]
    pub full_disk_access: Option<bool>,
    /// Which macOS this is, when it says.
    #[serde(default)]
    pub macos: Option<MacVersion>,
    /// Of Accessibility and Screen Recording, those this node has had macOS
    /// ask for, on any run ([`mac_rules::AskedLog`]).
    #[serde(default)]
    pub asked: BTreeSet<String>,
}

/// What Windows says.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowsFacts {
    /// It runs in a signed-in, interactive desktop (not session 0, not a
    /// service's hidden one).
    #[serde(default)]
    pub interactive: Option<bool>,
    /// It runs elevated, so it may send input to apps that run as
    /// administrator.
    #[serde(default)]
    pub elevated: Option<bool>,
}

/// The desktop a Linux machine runs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Desktop {
    X11,
    Wayland,
    /// No desktop session: a server, or a service with no display.
    #[default]
    None,
}

impl Desktop {
    pub fn word(self) -> &'static str {
        match self {
            Desktop::X11 => "x11",
            Desktop::Wayland => "wayland",
            Desktop::None => "none",
        }
    }
}

/// Whether a Wayland desktop has the portal that grants the screen and
/// input (`org.freedesktop.portal.ScreenCast` and `RemoteDesktop`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortalFact {
    Available,
    /// The desktop has no such portal: nothing can grant it.
    Missing,
    #[default]
    Unknown,
}

/// What Linux says.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinuxFacts {
    #[serde(default)]
    pub desktop: Desktop,
    #[serde(default)]
    pub portal: PortalFact,
    /// The portal's grant was given (the driver said so, or a request this
    /// node made was answered yes). None: not known.
    #[serde(default)]
    pub granted: Option<bool>,
}

/// What a probe found.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "os", rename_all = "snake_case")]
pub enum Facts {
    Macos(MacFacts),
    Windows(WindowsFacts),
    Linux(LinuxFacts),
    /// A system computer use has no permissions for, or a stand-in that
    /// says nothing: the driver's own report is all there is.
    #[default]
    Other,
}

/// What a request did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    /// The system's question was raised (or the grant was there already).
    Done,
    /// Only the driver can ask, from its own process: the Wayland portal.
    ByDriver,
}

/// The node's look at the OS. Each call may block (a process to start, a
/// D-Bus reply, the person's answer): the runtime makes them off its
/// async threads.
pub trait OsPermissionProbe: Send + Sync + 'static {
    /// What the system says now. Never asks the person anything. `asked`:
    /// the member asked for this look (a Refresh), so the probe may start
    /// another app once to read a grant (System Events, for Automation);
    /// the node's own periodic looks never start anything.
    fn probe(&self, asked: bool) -> Facts;
    /// Opens one permission's own pane of the system's settings.
    fn open_settings(&self, permission: &str) -> Result<(), String>;
    /// Raises the system's own question for one permission. May wait for
    /// the person's answer (macOS Automation).
    fn request(&self, permission: &str) -> Result<Asked, String>;
    /// What the system lists the node's permissions under, by the name it
    /// shows: the app (`Pill`, `Pill Node`), the terminal, or `pill-node`
    /// itself. None where the system names nothing.
    fn host_app_name(&self) -> Option<String> {
        None
    }
}

/// A probe that says nothing: the driver's own report stands alone.
pub struct NoProbe;

impl OsPermissionProbe for NoProbe {
    fn probe(&self, _: bool) -> Facts {
        Facts::Other
    }
    fn open_settings(&self, permission: &str) -> Result<(), String> {
        Err(format!("this machine has no settings pane for `{permission}`"))
    }
    fn request(&self, permission: &str) -> Result<Asked, String> {
        Err(format!("this machine has no question to ask for `{permission}`"))
    }
}

/// Turns the node's own look at the OS permissions off (`0`, `off`,
/// `false`, `no`) or on (`1`, `on`, `true`, `yes`). Unset (or anything
/// else), it is on, except on a Mac for a throwaway node
/// ([`probe_wanted`]).
pub const PROBE_ENV: &str = "PILL_OS_PERMISSIONS_PROBE";

/// What [`PROBE_ENV`] says: off, on, or nothing (unset, or a word it does
/// not know).
pub fn probe_setting(raw: Option<&str>) -> Option<bool> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "0" | "off" | "false" | "no" => Some(false),
        "1" | "on" | "true" | "yes" => Some(true),
        _ => None,
    }
}

/// Whether the node looks at the OS permissions: as [`PROBE_ENV`] says,
/// else always, but for a throwaway node (`ephemeral`: its folder or its
/// binary in a temp folder, an E2E or bench run on a Mac), whose looks
/// (`tccd`, `sandboxd`), many at once, wedge the Mac's file reads.
pub fn probe_wanted(setting: Option<bool>, ephemeral: bool) -> bool {
    setting.unwrap_or(!ephemeral)
}

/// The probe for the node whose folder is `data`: this machine's own
/// ([`platform_probe`]), or none when [`probe_wanted`] says so. A temp
/// folder counts only on macOS, where the looks reach `tccd` and
/// `sandboxd`.
pub fn platform_probe_for(data: &std::path::Path) -> std::sync::Arc<dyn OsPermissionProbe> {
    probe_for(std::env::var(PROBE_ENV).ok().as_deref(), data, std::env::current_exe().ok().as_deref())
}

/// [`platform_probe_for`], given [`PROBE_ENV`]'s value (`raw`) and this
/// program's path (`exe`).
pub fn probe_for(raw: Option<&str>, data: &std::path::Path, exe: Option<&std::path::Path>) -> std::sync::Arc<dyn OsPermissionProbe> {
    let setting = probe_setting(raw);
    let ephemeral = cfg!(target_os = "macos") && setting.is_none() && (crate::coalition::in_temp_dir(data) || exe.is_some_and(crate::coalition::in_temp_dir));
    if probe_wanted(setting, ephemeral) {
        return platform_probe(data);
    }
    if ephemeral {
        tracing::info!(data = %data.display(), env = PROBE_ENV, "computer use: no look at the OS permissions for a throwaway node in a temp folder");
    } else {
        tracing::info!(env = PROBE_ENV, "computer use: the look at the OS permissions is turned off");
    }
    std::sync::Arc::new(NoProbe)
}

/// This machine's own probe, for the node whose folder is `data`: where a
/// Mac's keeps what macOS was asked for.
pub fn platform_probe(data: &std::path::Path) -> std::sync::Arc<dyn OsPermissionProbe> {
    #[cfg(not(target_os = "macos"))]
    let _ = data;
    #[cfg(target_os = "macos")]
    {
        std::sync::Arc::new(macos_probe::MacProbe::new(data))
    }
    #[cfg(target_os = "windows")]
    {
        std::sync::Arc::new(windows::WindowsProbe)
    }
    #[cfg(target_os = "linux")]
    {
        std::sync::Arc::new(linux::LinuxProbe::new())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        std::sync::Arc::new(NoProbe)
    }
}

// --- the rows ----------------------------------------------------------------

/// Windows' and Linux's lines while a check is not met (spec §6.4, §8.6).
pub const WINDOWS_NO_DESKTOP: &str = "Run pill.dev in a signed-in Windows desktop";
pub const WINDOWS_NOT_ADMIN: &str = "Run pill.dev as administrator to allow it";
pub const LINUX_NO_DESKTOP: &str = "Run pill.dev in a signed-in desktop, on X11 or Wayland";
pub const LINUX_NO_PORTAL: &str = "This desktop has no way to grant it";
/// The repair hints (macOS): plain words, no app id and no path.
/// Turning a stale entry off and on keeps macOS's old record of the
/// program (an older signature): only removing it and adding it again
/// replaces it.
pub const HINT_STALE: &str = "If it's already on in System Settings, remove it (−) and add it again (+)";
/// Accessibility given for some apps alone (macOS 27.3 and later).
pub const HINT_SOME_APPS: &str = "Allowed for some apps only";
pub const HINT_ATTRIBUTION: &str = "macOS is checking another app for this. Restart computer use to fix it.";

/// What macOS lists the node's permissions under, so the member is told
/// what to turn on: the app it runs in (`app`, by the name System Settings
/// shows), else the terminal that started it (`term`: `TERM_PROGRAM`),
/// else the program itself (`pill-node`). None only for a path with no
/// name.
pub fn host_name(app: Option<String>, exe: &std::path::Path, term: Option<&str>) -> Option<String> {
    app.filter(|app| !app.trim().is_empty())
        .or_else(|| terminal_name(term).map(str::to_owned))
        .or_else(|| exe.file_name().map(|name| name.to_string_lossy().into_owned()).filter(|name| !name.is_empty()))
}

/// The terminal app a `TERM_PROGRAM` names, as System Settings lists it
/// (the same names as `pill-files`' `permission_subject`).
pub fn terminal_name(term: Option<&str>) -> Option<&'static str> {
    Some(match term?.trim() {
        "Apple_Terminal" => "Terminal",
        "iTerm.app" => "iTerm",
        "WarpTerminal" => "Warp",
        "ghostty" => "Ghostty",
        "WezTerm" => "WezTerm",
        "vscode" => "Visual Studio Code",
        "Hyper" => "Hyper",
        _ => return None,
    })
}

/// What else bears on the rows: the driver's own report, and who macOS
/// charges the driver's permissions to.
#[derive(Clone, Debug, Default)]
pub struct ShapeContext<'a> {
    /// The running driver's own `check_permissions`, if it said.
    pub driver: Option<&'a CuaPermissions>,
    /// The driver's `check_permissions` source (`host` when embedded as it
    /// should be).
    pub attribution: Option<&'a str>,
    /// The bundle the driver saw as its host, and the one the node named.
    pub bundle_identity: Option<&'a str>,
    pub host_bundle_id: Option<&'a str>,
    /// The driver may not start now (computer use is off, or the hub does
    /// not speak it): a question only the driver can ask is not offered.
    pub driver_off: bool,
}

impl ShapeContext<'_> {
    /// The driver is charged to another app than the node's: a repair is
    /// needed, whatever each permission says.
    fn misattributed(&self) -> bool {
        let other_source = self.attribution.is_some_and(|source| !source.trim().is_empty() && source != "host");
        let other_bundle = match (self.bundle_identity, self.host_bundle_id) {
            (Some(seen), Some(named)) => !seen.starts_with("unresolved") && seen != named,
            _ => false,
        };
        other_source || other_bundle
    }

    fn driver_state(&self, name: &str) -> Option<CuaPermissionState> {
        self.driver.and_then(|driver| driver.get(name)).map(|item| item.state)
    }
}

fn state_of(fact: Option<bool>, missing: CuaPermissionState) -> CuaPermissionState {
    match fact {
        Some(true) => CuaPermissionState::Granted,
        Some(false) => missing,
        None => CuaPermissionState::Unknown,
    }
}

/// The rows the facts make, in the order a screen draws them.
pub fn shape(facts: &Facts, context: &ShapeContext) -> Vec<CuaPermission> {
    match facts {
        Facts::Macos(mac) => shape_macos(mac, context),
        Facts::Windows(win) => {
            let desktop = state_of(win.interactive, CuaPermissionState::NotFound);
            let admin = state_of(win.elevated, CuaPermissionState::Denied);
            vec![
                CuaPermission { required: true, detail: (desktop == CuaPermissionState::NotFound).then(|| WINDOWS_NO_DESKTOP.to_owned()), ..CuaPermission::new(permission::DESKTOP_SESSION, desktop) },
                CuaPermission { detail: (admin == CuaPermissionState::Denied).then(|| WINDOWS_NOT_ADMIN.to_owned()), ..CuaPermission::new(permission::ADMIN_APPS, admin) },
            ]
        }
        Facts::Linux(linux) => {
            let mut rows = vec![match linux.desktop {
                Desktop::None => CuaPermission { required: true, detail: Some(LINUX_NO_DESKTOP.to_owned()), ..CuaPermission::new(permission::DESKTOP_SESSION, CuaPermissionState::NotFound) },
                kind => CuaPermission { required: true, found: Some(kind.word().to_owned()), ..CuaPermission::new(permission::DESKTOP_SESSION, CuaPermissionState::Granted) },
            }];
            // On X11 there is nothing to grant: one row.
            if linux.desktop == Desktop::Wayland {
                let driver_says = context.driver_state(permission::SCREEN_AND_INPUT).or_else(|| context.driver_state(permission::SCREEN_RECORDING));
                let granted = linux.granted.or(driver_says.map(|state| state == CuaPermissionState::Granted));
                rows.push(match linux.portal {
                    PortalFact::Missing => CuaPermission { required: true, detail: Some(LINUX_NO_PORTAL.to_owned()), ..CuaPermission::new(permission::SCREEN_AND_INPUT, CuaPermissionState::Unavailable) },
                    PortalFact::Available => {
                        let state = state_of(Some(granted == Some(true)), CuaPermissionState::Denied);
                        CuaPermission { required: true, can_request: state != CuaPermissionState::Granted && !context.driver_off, ..CuaPermission::new(permission::SCREEN_AND_INPUT, state) }
                    }
                    PortalFact::Unknown => CuaPermission { required: true, ..CuaPermission::new(permission::SCREEN_AND_INPUT, state_of(granted.filter(|g| *g), CuaPermissionState::Unknown)) },
                });
            }
            rows
        }
        Facts::Other => Vec::new(),
    }
}

fn shape_macos(mac: &MacFacts, context: &ShapeContext) -> Vec<CuaPermission> {
    let misattributed = context.misattributed();
    let required = |name: &str, fact: Option<bool>, some_apps: bool| {
        let state = state_of(fact, CuaPermissionState::Denied);
        // A grant the running driver cannot use is said in `report`, where
        // a restart that would apply it is known.
        let detail = if misattributed {
            Some(HINT_ATTRIBUTION.to_owned())
        } else if some_apps && state == CuaPermissionState::Denied {
            // Before the driver's word: it asks macOS the old question, which
            // says yes for one app, so a stale entry would be said instead.
            Some(HINT_SOME_APPS.to_owned())
        } else if state == CuaPermissionState::Denied && context.driver_state(name) == Some(CuaPermissionState::Granted) {
            Some(HINT_STALE.to_owned())
        } else {
            None
        };
        // Whether macOS was asked: the first press asks, a later one opens
        // its settings (`cua/access.ts` `permissionPress`).
        let asked = Some(state == CuaPermissionState::Granted || mac.asked.contains(name));
        CuaPermission { required: true, detail, asked, can_request: state != CuaPermissionState::Granted, can_open_settings: true, ..CuaPermission::new(name, state) }
    };
    let automation = match mac.automation {
        AutomationFact::Granted => CuaPermission { asked: Some(true), can_open_settings: true, ..CuaPermission::new(permission::AUTOMATION, CuaPermissionState::Granted) },
        // After a no, macOS does not ask again: only its settings remain.
        AutomationFact::Denied => CuaPermission { asked: Some(true), can_open_settings: true, ..CuaPermission::new(permission::AUTOMATION, CuaPermissionState::Denied) },
        // Before it has asked, macOS has no switch for it: the question first.
        AutomationFact::NotAsked => CuaPermission { asked: Some(false), can_request: true, ..CuaPermission::new(permission::AUTOMATION, CuaPermissionState::Denied) },
        AutomationFact::Unknown => CuaPermission { can_request: true, can_open_settings: true, ..CuaPermission::new(permission::AUTOMATION, CuaPermissionState::Unknown) },
    };
    vec![
        required(permission::ACCESSIBILITY, mac.accessibility, mac.accessibility_some_apps),
        required(permission::SCREEN_RECORDING, mac.screen_recording, false),
        automation,
        // Optional: it never counts against the machine.
        CuaPermission { can_open_settings: true, ..CuaPermission::new(permission::FULL_DISK_ACCESS, state_of(mac.full_disk_access, CuaPermissionState::Denied)) },
    ]
}

/// What a Mac says beside its rows (`CuaPermissions::extra`): its version
/// (`macos`: `27.3`), which the steps in System Settings go by, and
/// `accessibility: "some_apps"` for one given for some apps alone. Null
/// when there is neither.
fn mac_extra(mac: &MacFacts) -> serde_json::Value {
    let mut extra = serde_json::Map::new();
    if let Some(version) = mac.macos {
        extra.insert("macos".into(), version.to_string().into());
    }
    if mac.accessibility_some_apps && mac.accessibility == Some(false) {
        extra.insert(permission::ACCESSIBILITY.into(), "some_apps".into());
    }
    if extra.is_empty() { serde_json::Value::Null } else { extra.into() }
}

/// The permissions a running driver reads once, as it starts: a grant
/// given after reaches only the next generation. macOS reads a process's
/// Screen Recording grant at its start. (A Wayland portal grant is the
/// driver's own to ask for and to say: its report is the row.)
pub const READ_AT_START: [&str; 1] = [permission::SCREEN_RECORDING];

/// How the driver stands, for [`PermissionCenter::report`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DriverNow {
    /// When the running generation started; None when none runs.
    pub started_at: Option<Millis>,
}

#[derive(Default)]
struct Seen {
    facts: Option<Facts>,
    checked_at: Option<Millis>,
    /// When each permission was first seen granted after it was seen not
    /// granted. One granted when first looked at is not in it: it was
    /// granted before anything here started.
    granted_since: HashMap<String, Millis>,
    /// Each permission's last state that said something (not `unknown`): a
    /// look that could not tell is no change.
    known: HashMap<String, CuaPermissionState>,
    /// The last rows, before a driver's view: what a change is told by.
    rows: Vec<CuaPermission>,
}

/// What the node has seen of its OS permissions.
pub struct PermissionCenter {
    probe: std::sync::Arc<dyn OsPermissionProbe>,
    seen: Mutex<Seen>,
}

fn locked<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Whether a row's state counts as granted for [`Seen::granted_since`].
fn granted(state: CuaPermissionState) -> bool {
    matches!(state, CuaPermissionState::Granted)
}

impl PermissionCenter {
    pub fn new(probe: std::sync::Arc<dyn OsPermissionProbe>) -> Self {
        Self { probe, seen: Mutex::default() }
    }

    pub fn probe(&self) -> std::sync::Arc<dyn OsPermissionProbe> {
        self.probe.clone()
    }

    /// The facts last seen, if any.
    pub fn facts(&self) -> Option<Facts> {
        locked(&self.seen).facts.clone()
    }

    /// Takes what a probe found at `now`. Whether any row changed. When
    /// nothing did, the report stays as it was, `checked_at` included: a
    /// look that found nothing new is no news.
    pub fn observe(&self, facts: Facts, now: Millis) -> bool {
        let rows = shape(&facts, &ShapeContext::default());
        let mut seen = locked(&self.seen);
        let first = seen.facts.is_none();
        for row in &rows {
            // A look that could not tell (`unknown`) changes nothing here:
            // a grant seen, then not known, then seen again was never
            // taken back.
            if row.state == CuaPermissionState::Unknown {
                continue;
            }
            let before = seen.known.insert(row.name.clone(), row.state);
            match (before, granted(row.state)) {
                (Some(before), true) if !granted(before) => {
                    seen.granted_since.insert(row.name.clone(), now);
                }
                (None, true) if !first => {
                    seen.granted_since.insert(row.name.clone(), now);
                }
                (_, false) => {
                    seen.granted_since.remove(&row.name);
                }
                _ => {}
            }
        }
        let changed = first || seen.rows != rows || seen.facts.as_ref() != Some(&facts);
        if changed {
            seen.facts = Some(facts);
            seen.checked_at = Some(now);
            seen.rows = rows;
        }
        changed
    }

    /// The rows as a screen draws them now: the facts with the driver's
    /// view, a grant the running driver started too early for said as
    /// `restart_required`, and any permission the driver reported that the
    /// node's own probe does not cover after them. `None` before the first
    /// look when the driver said nothing either.
    pub fn report(&self, driver: &CuaPermissions, context: &ShapeContext, now: DriverNow) -> CuaPermissions {
        let seen = locked(&self.seen);
        let Some(facts) = seen.facts.as_ref().filter(|facts| **facts != Facts::Other) else {
            // No look of the node's own: the driver's report stands alone.
            return driver.clone();
        };
        // The driver's own view counts only while it runs: an old report
        // says nothing of the next generation.
        let context = ShapeContext { driver: Some(driver).filter(|driver| !driver.items.is_empty() && now.started_at.is_some()), ..context.clone() };
        let mut items = shape(facts, &context);
        for item in items.iter_mut().filter(|item| item.required && item.state == CuaPermissionState::Granted) {
            if waits_for_restart(item, &seen.granted_since, &context, now) {
                item.state = CuaPermissionState::RestartRequired;
                item.detail = None;
            } else if context.driver_state(&item.name) == Some(CuaPermissionState::Denied) {
                // The OS says granted, the running driver (started after the
                // grant) still cannot use it: no restart applies it. It is
                // not granted where it counts (spec §6.2): a grant macOS
                // holds for an older signature of the app, or for another
                // app.
                item.state = CuaPermissionState::Denied;
                item.can_request = true;
                item.detail = Some(if context.misattributed() { HINT_ATTRIBUTION } else { HINT_STALE }.to_owned());
            }
        }
        // The driver's own rows the probe does not cover.
        for theirs in &driver.items {
            if !items.iter().any(|ours| ours.name == theirs.name) && !matches!(facts, Facts::Linux(_)) {
                items.push(theirs.clone());
            }
        }
        let extra = match facts {
            Facts::Linux(linux) => serde_json::json!({ "desktop": linux.desktop.word() }),
            Facts::Macos(mac) => mac_extra(mac),
            _ => serde_json::Value::Null,
        };
        CuaPermissions { items, source: Some("native".into()), checked_at: seen.checked_at, extra }
    }

    /// The probe's app name, for `host_app_name`.
    pub fn host_app_name(&self) -> Option<String> {
        self.probe.host_app_name()
    }
}

/// Whether a required permission granted now cannot reach the running
/// driver until it starts again: granted since the driver started, and the
/// driver does not say it has it: one read at start (unless the driver says
/// it was granted, as one started between the grant and the look does), or
/// one the driver says it lacks.
fn waits_for_restart(item: &CuaPermission, granted_since: &HashMap<String, Millis>, context: &ShapeContext, now: DriverNow) -> bool {
    let Some(started) = now.started_at else { return false };
    let Some(since) = granted_since.get(&item.name) else { return false };
    // Seen in the same millisecond as the start: by the look just before
    // it (`look_before_start`), so from before it.
    if *since <= started {
        return false;
    }
    let driver = context.driver_state(&item.name);
    driver != Some(CuaPermissionState::Granted) && (READ_AT_START.contains(&item.name.as_str()) || driver == Some(CuaPermissionState::Denied))
}

/// What a Mac look gives when the fresh process could not answer: what
/// this process reads, but never its Screen Recording, which macOS fixed
/// for this process as it started. The last fresh answer stands in, or
/// nothing is said of it. `kept` is that last fresh answer, updated by a
/// fresh one.
pub fn fresh_screen_recording(fresh: Option<MacFacts>, here: impl FnOnce() -> MacFacts, kept: &mut Option<bool>) -> MacFacts {
    match fresh {
        Some(fresh) => {
            if fresh.screen_recording.is_some() {
                *kept = fresh.screen_recording;
            }
            fresh
        }
        None => MacFacts { screen_recording: *kept, ..here() },
    }
}

/// How a fresh process's look (`pill-node cua-permissions`) went.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FreshOutcome {
    /// It said.
    Answered(MacFacts),
    /// It did not say in time and was stopped: macOS (`tccd`, `sandboxd`)
    /// is slow to answer, so this process does not ask it again now.
    TimedOut,
    /// It could not be asked (not `pill-node`, did not start) or said
    /// nothing readable.
    Unavailable,
}

/// What a Mac look gives, by how the fresh process's look went: its answer;
/// on [`FreshOutcome::Unavailable`], this process's own look
/// ([`fresh_screen_recording`]); on [`FreshOutcome::TimedOut`], never a
/// look of this process's (`here` is not called: it would ask the same
/// stalled `tccd` and `sandboxd` again, on the caller's thread), but the
/// last look (`last`) with its Automation left not known, for the probe's
/// own record to fill in ([`keep_automation`]), else only the last fresh
/// Screen Recording (`kept`).
pub fn settle_fresh(fresh: FreshOutcome, here: impl FnOnce() -> MacFacts, kept: &mut Option<bool>, last: Option<&MacFacts>) -> MacFacts {
    match fresh {
        FreshOutcome::Answered(facts) => fresh_screen_recording(Some(facts), here, kept),
        FreshOutcome::Unavailable => fresh_screen_recording(None, here, kept),
        // Automation is left not known, so the probe's own record of it
        // (`keep_automation`) stands: a grant `request` saw since the last
        // look is newer than that look.
        FreshOutcome::TimedOut => match last {
            Some(last) => MacFacts { automation: AutomationFact::Unknown, ..last.clone() },
            None => MacFacts { screen_recording: *kept, ..MacFacts::default() },
        },
    }
}

/// How a stopped child went: reaped within the grace, or handed on to be
/// reaped whenever it ends.
#[derive(Debug)]
pub enum Reaped {
    /// Reaped (or already gone) within the grace.
    InGrace,
    /// Not reaped in time: what waits on it, so the caller never does.
    Detached(PendingReap),
}

impl Reaped {
    /// What still waits on the child, if it was not reaped in the grace.
    pub fn pending(self) -> Option<PendingReap> {
        match self {
            Reaped::InGrace => None,
            Reaped::Detached(pending) => Some(pending),
        }
    }
}

/// A stopped child not yet reaped, and what will reap it.
#[derive(Debug)]
pub enum PendingReap {
    /// A detached `cua-probe-reaper` thread waits on the child.
    Thread(std::thread::JoinHandle<()>),
    /// No thread could start: the child itself, looked at without blocking.
    Child(std::process::Child),
}

/// The one stopped fresh look still not reaped, if any. While it is, no new
/// fresh process is started: macOS is stalled, and each new one would stick
/// the same way (at most one stuck child and one reaper, never a pile).
#[derive(Debug, Default)]
pub struct ReapSlot(Option<PendingReap>);

impl ReapSlot {
    /// Keeps `pending` until its child is reaped.
    pub fn hold(&mut self, pending: PendingReap) {
        self.0 = Some(pending);
    }

    /// Whether the held child is still not reaped, never blocking: a
    /// finished reaper is joined and a reaped child let go, emptying the slot.
    pub fn is_pending(&mut self) -> bool {
        let pending = match self.0.as_mut() {
            None => return false,
            Some(PendingReap::Thread(reaper)) => !reaper.is_finished(),
            // An error is `ECHILD`: nothing left to reap.
            Some(PendingReap::Child(child)) => matches!(child.try_wait(), Ok(None)),
        };
        if !pending && let Some(PendingReap::Thread(reaper)) = self.0.take() {
            // Finished, so this returns at once; a panic in it is no matter.
            // (A reaped `Child` is let go by the same `take`.)
            let _ = reaper.join();
        }
        pending
    }
}

/// Runs `ask` (a fresh look that may leave a stopped child unreaped) unless
/// an earlier one's child is still not reaped: then `None` at once, nothing
/// started. What `ask` leaves unreaped is held in `reap`. `reap` is locked
/// only to look and to keep, never across `ask`.
pub fn unless_reap_pending<T>(reap: &Mutex<ReapSlot>, ask: impl FnOnce() -> (T, Option<PendingReap>)) -> Option<T> {
    if locked(reap).is_pending() {
        return None;
    }
    let (answer, pending) = ask();
    if let Some(pending) = pending {
        locked(reap).hold(pending);
    }
    Some(answer)
}

/// How long a killed fresh process has to be reaped on the caller's thread.
pub const REAP_GRACE: std::time::Duration = std::time::Duration::from_millis(500);

/// Hands `child` to a detached `cua-probe-reaper` thread that waits on it.
/// A thread that cannot start gives the child back, still to be reaped.
/// `None` only if the child were lost with a thread that never ran, which
/// `std` does not do (it drops the closure unrun, so the child stays here).
pub fn reap_in_background(child: std::process::Child) -> Option<PendingReap> {
    // The child reaches the thread through a slot it can be taken back from:
    // `spawn` drops the closure unrun if the thread cannot start.
    let slot = std::sync::Arc::new(Mutex::new(Some(child)));
    let theirs = std::sync::Arc::clone(&slot);
    let spawned = std::thread::Builder::new().name("cua-probe-reaper".into()).spawn(move || {
        let child = locked(&theirs).take();
        if let Some(mut child) = child {
            let _ = child.wait();
        }
    });
    match spawned {
        Ok(reaper) => Some(PendingReap::Thread(reaper)),
        Err(_) => locked(&slot).take().map(PendingReap::Child),
    }
}

/// Stops `child` and reaps it without ever blocking past `grace`: `SIGKILL`
/// ends a process sleeping interruptibly at once, but one in an
/// uninterruptible wait (`U`/`D`, e.g. stuck in the kernel on `sandboxd`)
/// ends only when that wait does. Past `grace`, the child is handed on
/// ([`reap_in_background`]) and reaped then, so no zombie is left and the
/// caller moves on.
pub fn kill_and_reap(mut child: std::process::Child, grace: std::time::Duration) -> Reaped {
    use std::time::{Duration, Instant};
    let _ = child.kill();
    let deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            // An error is `ECHILD`: nothing left to reap.
            Ok(Some(_)) | Err(_) => return Reaped::InGrace,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => break,
        }
    }
    // `None` (never, see there) has nothing left to hold.
    reap_in_background(child).map_or(Reaped::InGrace, Reaped::Detached)
}

/// Automation across looks: a look that says something is kept (`kept`);
/// a look that cannot say (System Events not running, a look that timed
/// out) gives the kept one.
pub fn keep_automation(mac: &mut MacFacts, kept: &mut AutomationFact) {
    if mac.automation == AutomationFact::Unknown {
        mac.automation = *kept;
    } else {
        *kept = mac.automation;
    }
}

// --- the macOS probe ---------------------------------------------------------

/// The argument `pill-node` takes to print what macOS says to a fresh
/// process (`pill-node cua-permissions`), then end.
pub const PROBE_ARG: &str = "cua-permissions";
/// With it: start System Events first, so Automation can be read.
pub const LAUNCH_ARG: &str = "--launch-target";

/// What macOS says to this process, as JSON: the body of
/// `pill-node cua-permissions`. Never asks.
#[cfg(target_os = "macos")]
pub fn print_facts(args: &[String]) -> i32 {
    let launch = args.iter().any(|arg| arg == LAUNCH_ARG);
    let facts = Facts::Macos(macos_probe::read_here(launch));
    match serde_json::to_string(&facts) {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err(_) => 1,
    }
}

#[cfg(not(target_os = "macos"))]
pub fn print_facts(_: &[String]) -> i32 {
    println!("{}", serde_json::to_string(&Facts::Other).unwrap_or_default());
    0
}

#[cfg(target_os = "macos")]
mod macos_probe {
    use super::mac_rules::AskedLog;
    use super::*;
    use std::time::{Duration, Instant};

    /// How long a fresh process has to say.
    const CHILD_WAIT: Duration = Duration::from_secs(8);
    /// System Events is started for Automation's sake at most this often.
    const LAUNCH_EVERY: Duration = Duration::from_secs(300);

    /// What macOS says to this very process. `launch`: start System Events
    /// when it is not running, so Automation can be read.
    pub fn read_here(launch: bool) -> MacFacts {
        // No home: only the system-wide protected file is tried, never one
        // read against the working folder.
        let home = std::env::var_os("HOME").filter(|home| !home.is_empty()).map(std::path::PathBuf::from);
        let mut automation = macos::automation(macos::AUTOMATION_TARGET, false);
        if automation == macos::Automation::NotRunning && launch && macos::launch_hidden(macos::AUTOMATION_TARGET) {
            let deadline = Instant::now() + Duration::from_secs(3);
            while automation == macos::Automation::NotRunning && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(150));
                automation = macos::automation(macos::AUTOMATION_TARGET, false);
            }
        }
        let accessibility = macos::accessibility();
        MacFacts {
            accessibility: Some(accessibility.granted),
            accessibility_some_apps: accessibility.some_apps,
            screen_recording: Some(macos::screen_recording()),
            automation: automation_fact(automation),
            full_disk_access: macos::full_disk_access(home.as_deref()),
            macos: macos::version(),
            // The node's own to say (`MacProbe::probe`).
            asked: BTreeSet::new(),
        }
    }

    fn automation_fact(automation: macos::Automation) -> AutomationFact {
        match automation {
            macos::Automation::Granted => AutomationFact::Granted,
            macos::Automation::Denied => AutomationFact::Denied,
            macos::Automation::NotAsked => AutomationFact::NotAsked,
            macos::Automation::NotRunning | macos::Automation::Unknown(_) => AutomationFact::Unknown,
        }
    }

    #[derive(Default)]
    struct State {
        /// The last answer macOS gave for Automation that said something:
        /// kept while System Events is not running to ask.
        automation: AutomationFact,
        launched: Option<Instant>,
        /// The last Screen Recording a fresh process read.
        screen_recording: Option<bool>,
        /// The last whole look: what stands while a fresh process does not
        /// answer in time.
        last: Option<MacFacts>,
    }

    pub struct MacProbe {
        exe: Option<std::path::PathBuf>,
        state: Mutex<State>,
        /// A stopped fresh look still not reaped: no new one starts meanwhile.
        reap: Mutex<ReapSlot>,
        /// What macOS was asked for, kept in the node's folder.
        asked: AskedLog,
    }

    /// The name macOS lists `exe`'s permissions under.
    fn listed_as(exe: &std::path::Path) -> Option<String> {
        host_name(macos::host_app_name(exe), exe, std::env::var("TERM_PROGRAM").ok().as_deref())
    }

    impl MacProbe {
        pub fn new(data: &std::path::Path) -> Self {
            let exe = std::env::current_exe().ok().map(|exe| std::fs::canonicalize(&exe).unwrap_or(exe));
            let asked = AskedLog::open(data, &exe.as_deref().and_then(listed_as).unwrap_or_default());
            Self { exe, state: Mutex::default(), reap: Mutex::default(), asked }
        }

        /// Asks a fresh `pill-node` (this program, spawned directly, so in
        /// the same app's chain of responsibility) what macOS says now: a
        /// grant of Screen Recording since this process started reaches
        /// only a process started after it. A stopped one that did not end
        /// in its grace comes back too, to be held until it is reaped.
        fn ask_fresh(&self, launch: bool) -> (FreshOutcome, Option<PendingReap>) {
            let Some(exe) = self.exe.as_ref().filter(|exe| exe.file_name().is_some_and(|name| name == "pill-node")) else {
                return (FreshOutcome::Unavailable, None);
            };
            let mut command = std::process::Command::new(exe);
            command.arg(PROBE_ARG);
            if launch {
                command.arg(LAUNCH_ARG);
            }
            command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
            let Ok(mut child) = crate::process::with_spawn_lock(|| command.spawn()) else {
                return (FreshOutcome::Unavailable, None);
            };
            let deadline = Instant::now() + CHILD_WAIT;
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
                    Ok(None) => {
                        let pending = kill_and_reap(child, REAP_GRACE).pending();
                        if pending.is_some() {
                            tracing::warn!(grace_ms = REAP_GRACE.as_millis() as u64, "computer use: a stopped fresh look at the permissions did not end in time; it is reaped in the background, and no new one starts until it is");
                        }
                        return (FreshOutcome::TimedOut, pending);
                    }
                    Err(_) => return (FreshOutcome::Unavailable, kill_and_reap(child, REAP_GRACE).pending()),
                }
            }
            let mut out = String::new();
            use std::io::Read as _;
            let Some(mut stdout) = child.stdout.take() else {
                return (FreshOutcome::Unavailable, None);
            };
            if stdout.read_to_string(&mut out).is_err() {
                return (FreshOutcome::Unavailable, None);
            }
            match serde_json::from_str(out.trim()) {
                Ok(Facts::Macos(mac)) => (FreshOutcome::Answered(mac), None),
                _ => (FreshOutcome::Unavailable, None),
            }
        }
    }

    impl OsPermissionProbe for MacProbe {
        fn probe(&self, asked: bool) -> Facts {
            // While a stopped fresh look is still not reaped, macOS is
            // stalled: nothing new starts (and System Events' wait is not
            // spent), and the last look stands as for one that timed out.
            let asked_fresh = unless_reap_pending(&self.reap, || {
                // Only a look the member asked for starts System Events, and
                // only while Automation is not known.
                let launch = asked && {
                    let state = locked(&self.state);
                    state.automation == AutomationFact::Unknown && state.launched.is_none_or(|at| at.elapsed() >= LAUNCH_EVERY)
                };
                if launch {
                    locked(&self.state).launched = Some(Instant::now());
                }
                let (fresh, pending) = self.ask_fresh(launch);
                ((fresh, launch), pending)
            });
            let reap_pending = asked_fresh.is_none();
            let (fresh, launch) = asked_fresh.unwrap_or((FreshOutcome::TimedOut, false));
            let timed_out = fresh == FreshOutcome::TimedOut;
            match &fresh {
                FreshOutcome::TimedOut if reap_pending => tracing::debug!("computer use: the last fresh look at the permissions has not ended yet; the last look stands, and no new one starts until it has"),
                FreshOutcome::TimedOut => tracing::warn!(
                    wait_s = CHILD_WAIT.as_secs(),
                    "computer use: a fresh look at the permissions did not answer in time; the last look stands, and macOS is not asked again now"
                ),
                FreshOutcome::Unavailable => tracing::debug!("computer use: a fresh look at the permissions did not answer; this process's own look stands in, Screen Recording aside"),
                FreshOutcome::Answered(_) => {}
            }
            let (mut kept, last) = {
                let state = locked(&self.state);
                (state.screen_recording, state.last.clone())
            };
            let mut mac = settle_fresh(fresh, || read_here(launch), &mut kept, last.as_ref());
            let mut state = locked(&self.state);
            state.screen_recording = kept;
            keep_automation(&mut mac, &mut state.automation);
            if !timed_out {
                state.last = Some(mac.clone());
            }
            // Known here whatever macOS answered: a look that timed out too.
            mac.macos = macos::version();
            macos::warn_without_all_apps_question();
            self.asked.note_granted(mac.accessibility, mac.screen_recording);
            mac.asked = self.asked.all();
            Facts::Macos(mac)
        }

        fn open_settings(&self, permission: &str) -> Result<(), String> {
            macos::open_settings(permission)
        }

        fn request(&self, permission: &str) -> Result<Asked, String> {
            match permission {
                permission::ACCESSIBILITY => {
                    let ask = || macos::request_accessibility().granted;
                    mac_rules::press(permission, macos::version(), &self.asked, ask, || macos::open_settings(permission))?;
                }
                permission::SCREEN_RECORDING => {
                    mac_rules::press(permission, macos::version(), &self.asked, macos::request_screen_recording, || macos::open_settings(permission))?;
                }
                permission::AUTOMATION => {
                    if macos::automation(macos::AUTOMATION_TARGET, false) == macos::Automation::NotRunning {
                        macos::launch_hidden(macos::AUTOMATION_TARGET);
                        let deadline = Instant::now() + Duration::from_secs(5);
                        while macos::automation(macos::AUTOMATION_TARGET, false) == macos::Automation::NotRunning && Instant::now() < deadline {
                            std::thread::sleep(Duration::from_millis(150));
                        }
                    }
                    // Waits for the person's answer.
                    let answer = macos::automation(macos::AUTOMATION_TARGET, true);
                    let fact = automation_fact(answer);
                    if fact != AutomationFact::Unknown {
                        locked(&self.state).automation = fact;
                    }
                    if answer == macos::Automation::NotRunning {
                        return Err("System Events did not start, so macOS could not ask".into());
                    }
                }
                permission::FULL_DISK_ACCESS => return Err("macOS has no question for Full Disk Access: it is turned on in System Settings".into()),
                other => return Err(format!("macOS has no question to ask for `{other}`")),
            }
            Ok(Asked::Done)
        }

        fn host_app_name(&self) -> Option<String> {
            listed_as(self.exe.as_deref()?)
        }
    }
}

#[cfg(test)]
mod tests;
