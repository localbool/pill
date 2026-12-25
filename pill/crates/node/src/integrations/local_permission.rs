//! A macOS `local_permission` integration's check, in Pill's own words:
//! what macOS keeps from Pill Node (Calendars, Reminders, Full Disk
//! Access, Automation) said by the app that asks (Pill Node, or Pill for a
//! node inside `Pill.app`: [`crate::os_alerts::host_app`]), and the exact
//! pane of System Settings › Privacy & Security, never a CLI's own advice
//! (`allow Terminal`, `run remindctl authorize`). And, before the test
//! runs, what macOS has already said: Calendars granted write-only (a
//! check that would pass with no event readable), or the Messages
//! database closed to Pill Node (a check that would pass with nothing
//! printed).
//!
//! For Apple Calendar, Reminders and Notes a check ([`preflight`]) raises
//! no question of macOS's, whoever runs it: where macOS has not asked yet,
//! the integration's test, whose CLI would ask, is not run and the check
//! says so. The question is raised by [`ask`] alone
//! ([`IntegrationOp::LocalPermissionAsk`], the owner's own press), by the
//! system's `osascript`, a child Pill Node is responsible for, so it names
//! Pill Node. A hub from before never sends that order ([`note_hub`]): for
//! it the test runs as it always did, and asks.
//!
//! Not everything is held to this. Dia is a `local_permission` integration
//! too, and its check (an MCP server's) is not looked at here; nor is an
//! agent's own run of any of them ([`IntegrationOp::Exec`]). Either may
//! still have macOS ask, as before.
//!
//! [`IntegrationOp::Exec`]: pill_proto::integrations_exec::IntegrationOp::Exec
//! [`IntegrationOp::LocalPermissionAsk`]: pill_proto::integrations_exec::IntegrationOp::LocalPermissionAsk

use std::path::Path;

use pill_proto::cua::permission;
use pill_proto::integrations_exec::{IntegrationResult, LocalPermissionPane, INTEGRATION_LOCAL_PERMISSION_NATIVE_FEATURE, LOCAL_PERMISSION_NOT_ASKED};

use crate::cua::os_permissions::mac_rules::{settings_url, MacVersion};
#[cfg(target_os = "macos")]
use crate::cua::os_permissions::mac_version;

/// A pane of System Settings › Privacy & Security.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pane {
    Calendars,
    Reminders,
    FullDiskAccess,
    /// Pill Node's control of one app (`Messages`, `Notes`).
    Automation(&'static str),
}

impl Pane {
    fn name(self) -> &'static str {
        match self {
            Self::Calendars => "Calendars",
            Self::Reminders => "Reminders",
            Self::FullDiskAccess => "Full Disk Access",
            Self::Automation(_) => "Automation",
        }
    }
}

/// What to do, in Pill's words: the app that asks
/// ([`crate::os_alerts::host_app`]) and the exact pane.
pub(super) fn guidance(pane: Pane) -> String {
    guidance_for(crate::os_alerts::host_app(), pane)
}

/// [`guidance`], macOS listing the node as `host`.
fn guidance_for(host: &str, pane: Pane) -> String {
    let at = format!("System Settings › Privacy & Security › {}", pane.name());
    match pane {
        Pane::Calendars => format!("{host} needs full access to your calendars: open {at}, set {host} to Full Access (not Add Events Only), then check again"),
        Pane::Reminders => format!("{host} needs access to your reminders: open {at}, turn on {host} (Full Access), then check again"),
        Pane::FullDiskAccess => format!("{host} needs Full Disk Access to read your messages: open {at}, turn on {host}, then check again"),
        Pane::Automation(app) => format!("{host} needs permission to control {app}: open {at}, turn on {app} under {host}, then check again"),
    }
}

/// Whether each node's hub sends [`IntegrationOp::LocalPermissionAsk`], as
/// it said at its last welcome, by the node's data folder.
///
/// [`IntegrationOp::LocalPermissionAsk`]: pill_proto::integrations_exec::IntegrationOp::LocalPermissionAsk
static HUBS: std::sync::Mutex<std::collections::BTreeMap<std::path::PathBuf, bool>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

/// Notes what the hub of the node at `data` said at its welcome
/// (`features`): one that does not send the ask leaves a first question to
/// the integration's own test.
pub(super) fn note_hub(data: &Path, features: &[String]) {
    let asks = features.iter().any(|feature| feature == INTEGRATION_LOCAL_PERMISSION_NATIVE_FEATURE);
    HUBS.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(data.to_path_buf(), asks);
}

/// Whether the hub of the node at `data` sends the ask ([`note_hub`]). One
/// that has not said is taken to: no question is raised on a guess.
pub(super) fn hub_asks(data: &Path) -> bool {
    HUBS.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(data).copied().unwrap_or(true)
}

/// Where macOS has not asked yet: who has to, and how, in Pill's words.
/// Known by [`LOCAL_PERMISSION_NOT_ASKED`]. It names no pane: macOS lists
/// Pill Node in none until it has asked, and one named reads as refused.
pub(super) fn not_asked(pane: Pane) -> String {
    not_asked_for(crate::os_alerts::host_app(), pane)
}

/// [`not_asked`], macOS naming the node `host`.
fn not_asked_for(host: &str, pane: Pane) -> String {
    let what = match pane {
        Pane::Calendars => "access to your calendars".to_owned(),
        Pane::Reminders => "access to your reminders".to_owned(),
        Pane::FullDiskAccess => "Full Disk Access".to_owned(),
        Pane::Automation(app) => format!("permission to control {app}"),
    };
    format!("{host} {LOCAL_PERMISSION_NOT_ASKED} {what} yet: check again from its setup, then choose Allow on this Mac's screen")
}

/// Where macOS did not say in time, or could not: nothing is known of the
/// permission, and the test, which might raise macOS's question, is not
/// run. Read as a passing failure (`timed out`), never as a refusal.
fn unsaid(pane: Pane) -> String {
    unsaid_for(crate::os_alerts::host_app(), pane)
}

/// [`unsaid`], macOS naming the node `host`.
fn unsaid_for(host: &str, pane: Pane) -> String {
    match pane {
        Pane::Automation(app) => format!("macOS timed out before saying whether {host} may control {app}: open {app} on this Mac, then check again"),
        _ => format!("macOS timed out before saying whether {host} may use your {}: check again", pane.name().to_lowercase()),
    }
}

/// The pane a built-in's local permission is kept under, by its catalog
/// id; and the app it controls through Automation, where it does.
fn panes_of(integration_id: &str) -> Option<(Pane, Option<&'static str>)> {
    Some(match integration_id {
        "apple-calendar" => (Pane::Calendars, None),
        "apple-reminders" => (Pane::Reminders, Some("Reminders")),
        "imessage" => (Pane::FullDiskAccess, Some("Messages")),
        "apple-notes" => (Pane::Automation("Notes"), Some("Notes")),
        _ => return None,
    })
}

/// Words a CLI says when macOS's privacy controls keep something from it,
/// its own advice (`allow Terminal`, `remindctl authorize`) included: the
/// privacy refusals alone, never a bare `permission` or `authorize` a
/// profile's or cache file's own error says too.
const REFUSED: &[&str] = &[
    "access denied",
    "accessdenied",
    "not authorized",
    "authorization denied",
    "not determined",
    "privacy & security",
    "privacy and security",
    "full disk access",
    "operation not permitted",
    "allow terminal",
    "remindctl authorize",
    "-1743",
    "apple events",
    "tcc",
    "write-only",
    "write only",
];

/// Words of Automation's own refusal (`-1743`, `Not authorized to send
/// Apple events`).
const AUTOMATION: &[&str] = &["-1743", "apple events", "erraeeventnotpermitted", "automation"];

/// A failed check's reason in Pill's own words, for a built-in macOS
/// `local_permission` integration whose test said macOS refused it: the
/// pane by what it said (Automation's `-1743`) or else the integration's
/// own. Anything else (another integration, a failure of another kind):
/// none, and what the CLI said stands.
pub(super) fn reason_for(integration_id: &str, said: &str) -> Option<String> {
    let (pane, controls) = panes_of(integration_id)?;
    let said = said.to_lowercase();
    if !REFUSED.iter().any(|word| said.contains(word)) {
        return None;
    }
    if let Some(app) = controls
        && AUTOMATION.iter().any(|word| said.contains(word))
    {
        return Some(guidance(Pane::Automation(app)));
    }
    Some(guidance(pane))
}

/// EventKit's authorization (`EKAuthorizationStatus`), as a number:
/// 0 not asked yet, 1 restricted, 2 denied, 3 full access, 4 write-only
/// (Calendars alone, macOS 14 and later). What it says before a check:
/// none where the test is to run (full access), else why not. Not asked
/// yet, the test is not run, since its CLI would raise macOS's question;
/// it is where the hub never sends the ask (`hub_asks`), whose only way to
/// a first question it is.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn eventkit_reason(pane: Pane, status: i64, hub_asks: bool) -> Option<String> {
    match status {
        3 => None,
        0 => hub_asks.then(|| not_asked(pane)),
        1 => Some(format!("macOS restricts access to {} on this Mac (Screen Time or a device profile): lift the restriction, then check again", pane.name().to_lowercase())),
        // Write-only: the test would pass reading nothing.
        2 | 4 => Some(guidance(pane)),
        _ => None,
    }
}

/// What opening the Messages database said, before the check: refused is
/// Full Disk Access missing (the test would otherwise pass, printing
/// nothing); not there, Messages never set up on this Mac.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn messages_db_reason(opened: &std::io::Result<()>) -> Option<String> {
    match opened {
        Ok(()) => None,
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied || err.raw_os_error() == Some(1) => Some(guidance(Pane::FullDiskAccess)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Some("Messages has no history on this Mac: open Messages, sign in with your Apple Account, then check again".to_owned()),
        Err(_) => None,
    }
}

/// The Messages database under `home`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn messages_db(home: &Path) -> std::path::PathBuf {
    home.join("Library/Messages/chat.db")
}

/// Whether Pill Node may control an app through Automation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) enum Consent {
    Granted,
    Denied,
    NotAsked,
    /// The app does not run, so macOS cannot say; or it did not answer.
    Unsaid,
}

/// What Automation's consent says before a check, as [`eventkit_reason`]:
/// the test runs only where it is granted, since sending the app an event
/// is what raises macOS's question (or not asked yet, for a hub that never
/// sends the ask).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn automation_reason(app: &'static str, consent: Consent, hub_asks: bool) -> Option<String> {
    match consent {
        Consent::Granted => None,
        Consent::Denied => Some(guidance(Pane::Automation(app))),
        Consent::NotAsked => hub_asks.then(|| not_asked(Pane::Automation(app))),
        Consent::Unsaid => Some(unsaid(Pane::Automation(app))),
    }
}

/// How long macOS's question is waited on: the owner reads it on the Mac's
/// own screen, which may be in another room.
#[cfg(any(target_os = "macos", test))]
const ASK_WAIT: std::time::Duration = std::time::Duration::from_millis(pill_proto::integrations_exec::LOCAL_PERMISSION_ASK_MOST_MS);

/// The whole of an ask, its looks before and after included: past it the
/// question is let go, before the hub stops waiting on the order.
#[cfg(any(target_os = "macos", test))]
const ASK_DEADLINE: std::time::Duration = std::time::Duration::from_millis(pill_proto::integrations_exec::LOCAL_PERMISSION_ASK_DEADLINE_MS);

/// Whose question is on this Mac's screen. A press takes one turn at a
/// time, its answer waited on. Messages' own question, asked behind its
/// check with nobody waiting ([`ask`]), has a turn of its own: it may stay
/// up for all of [`ASK_DEADLINE`], and a press for another app meanwhile is
/// asked all the same.
#[cfg(any(target_os = "macos", test))]
struct Turns {
    press: tokio::sync::Semaphore,
    behind: tokio::sync::Semaphore,
}

#[cfg(any(target_os = "macos", test))]
impl Turns {
    const fn new() -> Self {
        Self { press: tokio::sync::Semaphore::const_new(1), behind: tokio::sync::Semaphore::const_new(1) }
    }

    /// The owner's press: none while another press's question is up.
    fn press(&self) -> Option<tokio::sync::SemaphorePermit<'_>> {
        self.press.try_acquire().ok()
    }

    /// A question nobody waits on: none while any other is up. The press's
    /// turn is only looked at, never taken, so no press is refused for it.
    fn behind(&self) -> Option<tokio::sync::SemaphorePermit<'_>> {
        let turn = self.behind.try_acquire().ok()?;
        (self.press.available_permits() > 0).then_some(turn)
    }
}

/// The script that reads EventKit's authorization for `entity` (0 events,
/// 1 reminders) and asks nothing: a status read never prompts.
#[cfg(any(target_os = "macos", test))]
fn eventkit_status_script(entity: u8) -> String {
    format!("ObjC.import('EventKit'); $.EKEventStore.authorizationStatusForEntityType({entity})")
}

/// The script that has EventKit ask for full access to `entity` (macOS 14
/// and later; before it, for access), and keeps its process, which the
/// question belongs to, until macOS has an answer or `wait` runs out. It
/// waits on the status, never on the request's completion: that comes on
/// a queue of EventKit's own, where a script does not hear it.
#[cfg(any(target_os = "macos", test))]
fn eventkit_ask_script(entity: u8, wait: std::time::Duration) -> String {
    let full = if entity == 0 { "requestFullAccessToEventsWithCompletion" } else { "requestFullAccessToRemindersWithCompletion" };
    format!(
        "ObjC.import('EventKit'); \
         var store = $.EKEventStore.alloc.init; \
         var status = function () {{ return $.EKEventStore.authorizationStatusForEntityType({entity}); }}; \
         var answered = function (granted, error) {{}}; \
         if (status() == 0) {{ \
         if (store.respondsToSelector('{full}:')) {{ store.{full}(answered); }} \
         else {{ store.requestAccessToEntityTypeCompletion({entity}, answered); }} \
         var until = $.NSDate.dateWithTimeIntervalSinceNow({secs}); \
         while (status() == 0 && until.timeIntervalSinceNow > 0) {{ $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2)); }} \
         }} \
         status()",
        secs = wait.as_secs()
    )
}

/// An app Automation is asked for, by its bundle, and the AppleScript that
/// has macOS ask: it counts the app's accounts, reading no note and no
/// message and changing nothing.
#[cfg(any(target_os = "macos", test))]
fn automation_of(app: &str) -> Option<(&'static str, &'static str)> {
    Some(match app {
        "Notes" => ("com.apple.Notes", "tell application id \"com.apple.Notes\" to count accounts"),
        "Messages" => ("com.apple.MobileSMS", "tell application id \"com.apple.MobileSMS\" to count accounts"),
        _ => return None,
    })
}

/// A pane's address on this version of macOS, by the closed list alone:
/// none for one this node does not know. Those computer use opens too are
/// its own ([`settings_url`]).
fn pane_url(pane: LocalPermissionPane, macos: Option<MacVersion>) -> Option<&'static str> {
    Some(match pane {
        LocalPermissionPane::Calendars => "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
        LocalPermissionPane::Reminders => "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders",
        LocalPermissionPane::FullDiskAccess => return settings_url(permission::FULL_DISK_ACCESS, macos),
        LocalPermissionPane::Automation => return settings_url(permission::AUTOMATION, macos),
        LocalPermissionPane::Unknown => return None,
    })
}

/// Why a pane is not opened here, before anything is: one this node does
/// not know, a machine that is no Mac, or a Mac nobody is signed in to at
/// its screen (`console`: the user `/dev/console` belongs to, root's with
/// nobody there).
fn pane_refused(pane: LocalPermissionPane, mac: bool, console: Option<u32>) -> Option<String> {
    if pane_url(pane, None).is_none() {
        return Some("this machine does not know that pane of Privacy & Security: update Pill on it, then try again".to_owned());
    }
    if !mac {
        return Some("only a Mac has System Settings to open: this machine is not one".to_owned());
    }
    if console.is_none_or(|uid| uid == 0) {
        return Some("nobody is signed in at this Mac's screen: sign in there, then try again".to_owned());
    }
    None
}

/// One pane of System Settings › Privacy & Security, opened on this Mac's
/// own screen ([`pane_url`]): never an address anyone sent.
pub(super) async fn open_pane(pane: LocalPermissionPane) -> IntegrationResult {
    if let Some(why) = pane_refused(pane, cfg!(target_os = "macos"), console_user()) {
        return IntegrationResult::PrivacyPaneOpened { ok: false, reason: Some(why) };
    }
    #[cfg(target_os = "macos")]
    let opened = match pane_url(pane, mac_version()) {
        Some(url) => macos::ran("/usr/bin/open", &[url], macos::PREFLIGHT_WAIT).await.is_some(),
        None => false,
    };
    #[cfg(not(target_os = "macos"))]
    let opened = false;
    IntegrationResult::PrivacyPaneOpened { ok: opened, reason: (!opened).then(|| "System Settings did not open on this Mac: open it there, then Privacy & Security".to_owned()) }
}

/// The user signed in at this Mac's screen; none on any other machine.
fn console_user() -> Option<u32> {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::MetadataExt as _;
        std::fs::metadata("/dev/console").ok().map(|console| console.uid())
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// What macOS has already said of a built-in local permission, before its
/// test runs: on macOS alone, for Calendars and Reminders (EventKit's
/// status), Messages (its database opened) and Notes (Automation's
/// consent). None: run the test. Never raises macOS's question; lets a
/// test run that would only for a hub that never sends the ask (`data`:
/// the node's folder, [`note_hub`]).
pub(super) async fn preflight(integration_id: &str, data: &Path) -> Option<String> {
    let hub_asks = hub_asks(data);
    #[cfg(target_os = "macos")]
    {
        macos::preflight(integration_id, hub_asks).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (integration_id, hub_asks);
        None
    }
}

/// macOS asked for what a built-in needs, on this Mac's screen, where it
/// has not been asked yet: what still keeps the integration from working
/// once it is answered, or has waited [`ASK_WAIT`], all of it within
/// [`ASK_DEADLINE`]. One press's question at a time on a machine
/// ([`Turns`]). Only for the owner's own press.
///
/// Messages' Automation, for sending, is asked for beside its Full Disk
/// Access, for which macOS has no question: nobody waits on its answer,
/// and it never fails a check, since reading messages needs none.
pub(super) async fn ask(integration_id: &str) -> IntegrationResult {
    #[cfg(target_os = "macos")]
    let (asked, reason) = macos::ask(integration_id).await;
    #[cfg(not(target_os = "macos"))]
    let (asked, reason) = {
        let _ = integration_id;
        (false, None)
    };
    IntegrationResult::LocalPermissionAsked { asked, reason }
}

/// What only a Mac runs.
#[cfg(target_os = "macos")]
mod macos {
    use std::path::PathBuf;
    use std::time::Duration;

    use super::{automation_of, automation_reason, eventkit_ask_script, eventkit_reason, eventkit_status_script, messages_db, messages_db_reason, unsaid, Consent, Pane, Turns, ASK_DEADLINE, ASK_WAIT};
    use crate::cua::os_permissions::macos::{automation, launch_hidden, Automation};

    /// How long a read of the Messages database, EventKit's status or
    /// Automation's consent is waited on, and System Settings to open.
    pub(super) const PREFLIGHT_WAIT: Duration = Duration::from_secs(5);
    /// How often an app just started is asked after, and an open question's
    /// answer is read by a fresh process.
    const LOOK_EVERY: Duration = Duration::from_millis(500);
    const ANSWER_EVERY: Duration = Duration::from_secs(2);

    /// This Mac's one screen.
    static ASKING: Turns = Turns::new();

    /// A program of the system's own, with none of the node's variables (a
    /// home and the system's folders), ended with its wait: what it
    /// printed, where it ran to a clean end in time.
    pub(super) async fn ran(program: &str, args: &[&str], wait: Duration) -> Option<String> {
        let mut command = tokio::process::Command::new(program);
        command.env_clear().env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
        if let Some(home) = std::env::var_os("HOME").filter(|home| !home.is_empty()) {
            command.env("HOME", home);
        }
        let mut child = command.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).kill_on_drop(true).spawn().ok()?;
        let mut stdout = child.stdout.take()?;
        let read = async {
            use tokio::io::AsyncReadExt as _;
            let mut out = String::new();
            stdout.read_to_string(&mut out).await.ok()?;
            child.wait().await.ok()?.success().then_some(out)
        };
        tokio::time::timeout(wait, read).await.ok()?
    }

    const OSASCRIPT: &str = "/usr/bin/osascript";

    /// EventKit's authorization for Pill Node, read in a child it is
    /// responsible for, so macOS answers for Pill Node: none where it could
    /// not be read in time.
    async fn eventkit_status(entity: u8) -> Option<i64> {
        ran(OSASCRIPT, &["-l", "JavaScript", "-e", &eventkit_status_script(entity)], PREFLIGHT_WAIT).await?.trim().parse().ok()
    }

    async fn eventkit_preflight(pane: Pane, entity: u8, hub_asks: bool) -> Option<String> {
        match eventkit_status(entity).await {
            Some(status) => eventkit_reason(pane, status, hub_asks),
            None => Some(unsaid(pane)),
        }
    }

    /// EventKit has macOS ask, and is waited on until a fresh process reads
    /// an answer. Whether it was asked, and what still stands.
    async fn eventkit_ask(pane: Pane, entity: u8) -> (bool, Option<String>) {
        let ask = eventkit_status(entity).await == Some(0);
        if ask {
            let script = eventkit_ask_script(entity, ASK_WAIT);
            let args = ["-l", "JavaScript", "-e", script.as_str()];
            let asked = ran(OSASCRIPT, &args, ASK_WAIT);
            tokio::pin!(asked);
            loop {
                tokio::select! {
                    _ = &mut asked => break,
                    () = tokio::time::sleep(ANSWER_EVERY) => {
                        if eventkit_status(entity).await.is_some_and(|status| status != 0) {
                            break;
                        }
                    }
                }
            }
        }
        (ask, eventkit_preflight(pane, entity, true).await)
    }

    /// An app has macOS ask whether Pill Node may control it, and is waited
    /// on until it is answered. Whether it was asked, and what still stands.
    async fn automation_ask(app: &'static str) -> (bool, Option<String>) {
        let Some((bundle, script)) = automation_of(app) else { return (false, None) };
        let ask = consent(bundle).await == Consent::NotAsked;
        if ask {
            let _ = ran(OSASCRIPT, &["-e", script], ASK_WAIT).await;
        }
        (ask, automation_reason(app, consent(bundle).await, true))
    }

    /// Whether Pill Node may control `bundle`, as macOS holds it now: never
    /// asks. Off Tokio, since macOS may be slow to say.
    async fn consent_now(bundle: &'static str) -> Option<Automation> {
        tokio::time::timeout(PREFLIGHT_WAIT, tokio::task::spawn_blocking(move || automation(bundle, false))).await.ok()?.ok()
    }

    /// [`consent_now`], the app started hidden where it does not run:
    /// macOS says nothing of one that does not. Starting it asks nothing.
    async fn consent(bundle: &'static str) -> Consent {
        let until = tokio::time::Instant::now() + PREFLIGHT_WAIT;
        let mut started = false;
        loop {
            match consent_now(bundle).await {
                Some(Automation::Granted) => return Consent::Granted,
                Some(Automation::Denied) => return Consent::Denied,
                Some(Automation::NotAsked) => return Consent::NotAsked,
                Some(Automation::NotRunning) if tokio::time::Instant::now() < until => {
                    if !started {
                        started = true;
                        let _ = tokio::time::timeout(PREFLIGHT_WAIT, tokio::task::spawn_blocking(move || launch_hidden(bundle))).await;
                    }
                    tokio::time::sleep(LOOK_EVERY).await;
                }
                _ => return Consent::Unsaid,
            }
        }
    }

    pub(super) async fn preflight(integration_id: &str, hub_asks: bool) -> Option<String> {
        match integration_id {
            "apple-calendar" => eventkit_preflight(Pane::Calendars, 0, hub_asks).await,
            "apple-reminders" => eventkit_preflight(Pane::Reminders, 1, hub_asks).await,
            "apple-notes" => automation_reason("Notes", consent(automation_of("Notes")?.0).await, hub_asks),
            "imessage" => {
                let home = std::env::var_os("HOME").filter(|home| !home.is_empty()).map(PathBuf::from)?;
                let db = messages_db(&home);
                let opened = crate::fs_probe::probe_bounded_async(db.clone(), PREFLIGHT_WAIT, move || std::fs::File::open(&db).map(|_| ())).await.ok()?;
                messages_db_reason(&opened)
            }
            _ => None,
        }
    }

    pub(super) async fn ask(integration_id: &str) -> (bool, Option<String>) {
        let pane = match integration_id {
            "apple-calendar" => Pane::Calendars,
            "apple-reminders" => Pane::Reminders,
            "apple-notes" => Pane::Automation("Notes"),
            // Asked for behind the check, which waits on none of it.
            "imessage" => {
                tokio::spawn(async {
                    if let Some(_turn) = ASKING.behind() {
                        let _ = tokio::time::timeout(ASK_DEADLINE, automation_ask("Messages")).await;
                    }
                });
                return (false, None);
            }
            _ => return (false, None),
        };
        // Another press's question is up: this one only says how its own
        // permission stands, which may well be given.
        let Some(_turn) = ASKING.press() else { return (false, preflight(integration_id, true).await) };
        let asking = async {
            match pane {
                Pane::Calendars => eventkit_ask(pane, 0).await,
                Pane::Reminders => eventkit_ask(pane, 1).await,
                Pane::Automation(app) => automation_ask(app).await,
                Pane::FullDiskAccess => (false, None),
            }
        };
        tokio::time::timeout(ASK_DEADLINE, asking).await.unwrap_or_else(|_| (true, Some(unsaid(pane))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clis_own_advice_becomes_pill_nodes_and_its_pane() {
        let calendar = reason_for("apple-calendar", "Calendar access denied. Grant access in System Settings > Privacy & Security > Calendars").unwrap();
        assert_eq!(calendar, "Pill Node needs full access to your calendars: open System Settings › Privacy & Security › Calendars, set Pill Node to Full Access (not Add Events Only), then check again");
        let raw = reason_for("apple-calendar", "failed to initialize calendar client: calendar access denied: The operation couldn’t be completed. Allow Terminal in Settings").unwrap();
        assert_eq!(raw, calendar);
        let reminders = reason_for("apple-reminders", "Reminders access denied. Run `remindctl authorize` to allow Terminal").unwrap();
        assert!(reminders.starts_with("Pill Node needs access to your reminders") && reminders.contains("Privacy & Security › Reminders"), "{reminders}");
        assert!(!reminders.contains("Terminal") && !reminders.contains("remindctl"), "{reminders}");
        let messages = reason_for("imessage", "authorization denied (code: 23)\n⚠️  Permission Error: Cannot access Messages database").unwrap();
        assert!(messages.contains("Full Disk Access") && messages.contains("Pill Node"), "{messages}");
        let automation = reason_for("imessage", "execution error: Not authorized to send Apple events to Messages. (-1743)").unwrap();
        assert!(automation.contains("› Automation") && automation.contains("control Messages"), "{automation}");
        // Every one names the pane the hub reads as a machine's permission.
        for said in [calendar, reminders, messages, automation] {
            assert!(said.contains("Privacy & Security"), "{said}");
        }
    }

    #[test]
    fn another_failure_or_integration_keeps_its_own_words() {
        assert_eq!(reason_for("apple-calendar", "failed to list calendars: database is locked"), None);
        assert_eq!(reason_for("github", "permission denied"), None, "not a macOS local permission");
        assert_eq!(reason_for("imessage", "unknown flag --json"), None);
        assert_eq!(reason_for("apple-reminders", "open ~/.cache/remindctl/state.json: permission denied"), None, "a file's own permission error keeps its words");
        assert_eq!(reason_for("apple-calendar", "please re-authorize the account in Internet Accounts"), None);
    }

    #[test]
    fn eventkits_status_says_write_only_and_denied_and_lets_the_rest_run() {
        assert_eq!(eventkit_reason(Pane::Calendars, 0, true), Some(not_asked(Pane::Calendars)), "not asked yet: the test, which would ask, is not run");
        assert_eq!(eventkit_reason(Pane::Calendars, 3, true), None);
        assert_eq!(eventkit_reason(Pane::Calendars, 4, true), Some(guidance(Pane::Calendars)), "write-only would pass reading nothing");
        assert_eq!(eventkit_reason(Pane::Reminders, 2, true), Some(guidance(Pane::Reminders)));
        assert!(eventkit_reason(Pane::Calendars, 1, true).unwrap().contains("restricts access to calendars"));
        assert_eq!(eventkit_reason(Pane::Calendars, 9, true), None);
        assert_eq!(eventkit_status_script(0), "ObjC.import('EventKit'); $.EKEventStore.authorizationStatusForEntityType(0)");
    }

    #[test]
    fn a_closed_messages_database_is_full_disk_access_never_an_empty_pass() {
        assert_eq!(messages_db_reason(&Ok(())), None);
        let refused = std::io::Error::from_raw_os_error(1);
        assert_eq!(messages_db_reason(&Err(refused)), Some(guidance(Pane::FullDiskAccess)));
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert_eq!(messages_db_reason(&Err(denied)), Some(guidance(Pane::FullDiskAccess)));
        let missing = std::io::Error::from(std::io::ErrorKind::NotFound);
        assert!(messages_db_reason(&Err(missing)).unwrap().contains("Messages has no history"));
        assert_eq!(messages_db(Path::new("/Users/me")), Path::new("/Users/me/Library/Messages/chat.db"));
    }

    #[tokio::test]
    async fn off_a_mac_nothing_is_checked_first() {
        if !cfg!(target_os = "macos") {
            assert_eq!(preflight("imessage", Path::new("/n")).await, None);
            assert_eq!(preflight("apple-calendar", Path::new("/n")).await, None);
        }
        assert_eq!(preflight("github", Path::new("/n")).await, None);
    }

    /// A check never lets a test run that would raise macOS's question: only
    /// a permission macOS says is given lets it.
    #[test]
    fn a_check_runs_its_test_only_where_macos_has_said_yes() {
        for pane in [Pane::Calendars, Pane::Reminders] {
            for status in [0, 1, 2, 4] {
                assert!(eventkit_reason(pane, status, true).is_some(), "{pane:?} {status}");
            }
            assert_eq!(eventkit_reason(pane, 3, true), None);
        }
        for consent in [Consent::Denied, Consent::NotAsked, Consent::Unsaid] {
            assert!(automation_reason("Notes", consent, true).is_some(), "{consent:?}");
        }
        assert_eq!(automation_reason("Notes", Consent::Granted, true), None);
        assert_eq!(automation_reason("Notes", Consent::Denied, true), Some(guidance(Pane::Automation("Notes"))));
    }

    /// Not asked yet is told apart from refused, names Pill Node and no
    /// pane, and never reads as one macOS timed out on.
    #[test]
    fn not_asked_yet_and_not_said_in_time_have_words_of_their_own() {
        for pane in [Pane::Calendars, Pane::Reminders, Pane::Automation("Notes")] {
            let said = not_asked(pane);
            assert!(said.starts_with("Pill Node has not asked for ") && !said.contains("Privacy & Security"), "no pane lists Pill Node yet: {said}");
            assert_ne!(said, guidance(pane));
            let late = unsaid(pane);
            assert!(late.contains("timed out") && !late.contains("Privacy & Security") && !late.contains("has not asked"), "{late}");
        }
    }

    /// Every word names the app macOS lists: Pill for a node inside
    /// `Pill.app`, Pill Node for one in its own; the rest is the same.
    #[test]
    fn the_words_name_the_app_the_node_runs_in() {
        assert_eq!(guidance_for("Pill", Pane::Calendars), "Pill needs full access to your calendars: open System Settings › Privacy & Security › Calendars, set Pill to Full Access (not Add Events Only), then check again");
        assert_eq!(guidance_for("Pill", Pane::Automation("Notes")), "Pill needs permission to control Notes: open System Settings › Privacy & Security › Automation, turn on Notes under Pill, then check again");
        assert_eq!(not_asked_for("Pill", Pane::Reminders), format!("Pill {LOCAL_PERMISSION_NOT_ASKED} access to your reminders yet: check again from its setup, then choose Allow on this Mac's screen"));
        assert_eq!(unsaid_for("Pill", Pane::Automation("Notes")), "macOS timed out before saying whether Pill may control Notes: open Notes on this Mac, then check again");
        for pane in [Pane::Calendars, Pane::Reminders, Pane::FullDiskAccess, Pane::Automation("Notes")] {
            for (words, own) in [(guidance_for as fn(&str, Pane) -> String, guidance as fn(Pane) -> String), (not_asked_for, not_asked), (unsaid_for, unsaid)] {
                let (pill, node) = (words("Pill", pane), words("Pill Node", pane));
                assert!(!pill.contains("Pill Node") && node.contains("Pill Node"), "{pill} / {node}");
                assert_eq!(node.replace("Pill Node", "Pill"), pill);
                assert_eq!(own(pane), node, "a test runs in no app: the fallback");
            }
        }
    }

    #[test]
    fn the_question_is_eventkits_own_for_full_access_and_ends_on_its_own() {
        let events = eventkit_ask_script(0, std::time::Duration::from_secs(60));
        assert!(events.contains("respondsToSelector('requestFullAccessToEventsWithCompletion:')") && events.contains("store.requestFullAccessToEventsWithCompletion(answered)"), "{events}");
        assert!(events.contains("store.requestAccessToEntityTypeCompletion(0, answered)"), "macOS 13 and before: {events}");
        assert!(events.contains("dateWithTimeIntervalSinceNow(60)") && events.contains("if (status() == 0)"), "asked once, and bounded: {events}");
        assert!(!events.contains('\n') && !events.contains("Reminders"), "{events}");
        let reminders = eventkit_ask_script(1, std::time::Duration::from_secs(60));
        assert!(reminders.contains("store.requestFullAccessToRemindersWithCompletion(answered)") && reminders.contains("authorizationStatusForEntityType(1)") && !reminders.contains("ToEvents"), "{reminders}");
        assert!(ASK_WAIT > std::time::Duration::from_secs(10) && ASK_WAIT < ASK_DEADLINE, "the question ends inside the whole ask");
    }

    /// What is sent to Notes and Messages to have macOS ask reads a count
    /// and changes nothing.
    #[test]
    fn automation_is_asked_for_with_a_read_alone() {
        for app in ["Notes", "Messages"] {
            let (bundle, script) = automation_of(app).unwrap();
            assert_eq!(script, format!("tell application id \"{bundle}\" to count accounts"));
            for verb in ["make", "delete", "send", "set ", "move", "save", "do shell script", "activate"] {
                assert!(!script.contains(verb), "{script}");
            }
        }
        assert_eq!(automation_of("Finder"), None);
    }

    #[test]
    fn a_pane_is_opened_by_the_closed_list_on_a_mac_with_someone_at_its_screen() {
        use LocalPermissionPane::{Automation, Calendars, FullDiskAccess, Reminders, Unknown};
        for (pane, anchor) in [(Calendars, "Privacy_Calendars"), (Reminders, "Privacy_Reminders"), (FullDiskAccess, "Privacy_AllFiles"), (Automation, "Privacy_Automation")] {
            for macos in [None, MacVersion::parse("27.2")] {
                assert_eq!(pane_url(pane, macos).unwrap(), format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"), "{macos:?}");
            }
            // 27.3 moved Full Disk Access alone.
            let page = if pane == FullDiskAccess { "com.apple.settings.PrivacySecurity.extension" } else { "com.apple.preference.security" };
            assert_eq!(pane_url(pane, MacVersion::parse("27.3")).unwrap(), format!("x-apple.systempreferences:{page}?{anchor}"));
            assert_eq!(pane_refused(pane, true, Some(501)), None);
            assert!(pane_refused(pane, false, None).unwrap().contains("only a Mac"));
            for nobody in [None, Some(0)] {
                assert!(pane_refused(pane, true, nobody).unwrap().contains("nobody is signed in"), "{nobody:?}");
            }
        }
        assert_eq!(pane_url(Unknown, MacVersion::parse("27.3")), None);
        assert!(pane_refused(Unknown, true, Some(501)).unwrap().contains("update Pill"));
    }

    /// Messages' question, which nobody waits on, never keeps a press for
    /// another app from asking; it waits its own turn behind any other.
    #[test]
    fn a_question_nobody_waits_on_never_holds_back_a_press() {
        let turns = Turns::new();
        let messages = turns.behind().expect("nothing is up");
        assert!(turns.behind().is_none(), "Messages is asked for once at a time");
        let calendar = turns.press().expect("a press is asked while Messages' question is up");
        assert!(turns.press().is_none(), "one press at a time");
        drop(messages);
        assert!(turns.behind().is_none(), "never put up over a press's question");
        drop(calendar);
        assert!(turns.behind().is_some() && turns.press().is_some(), "every turn is given back");
    }

    #[tokio::test]
    async fn off_a_mac_nothing_is_asked_and_no_pane_opens() {
        if cfg!(target_os = "macos") {
            return;
        }
        for id in ["apple-calendar", "apple-reminders", "apple-notes", "imessage", "github"] {
            assert_eq!(ask(id).await, IntegrationResult::LocalPermissionAsked { asked: false, reason: None }, "{id}");
        }
        for pane in [LocalPermissionPane::Calendars, LocalPermissionPane::Automation, LocalPermissionPane::Unknown] {
            assert!(matches!(open_pane(pane).await, IntegrationResult::PrivacyPaneOpened { ok: false, reason: Some(_) }), "{pane:?}");
        }
    }

    /// A hub from before never sends the ask: a first question is left to
    /// the integration's own test, as it was, or a first setup could never
    /// finish. What macOS has refused is said to any hub.
    #[test]
    fn a_hub_from_before_leaves_the_first_question_to_the_test() {
        for pane in [Pane::Calendars, Pane::Reminders] {
            assert_eq!(eventkit_reason(pane, 0, false), None, "{pane:?}: the test asks");
            assert_eq!(eventkit_reason(pane, 0, true), Some(not_asked(pane)));
            for status in [1, 2, 4] {
                assert_eq!(eventkit_reason(pane, status, false), eventkit_reason(pane, status, true), "{pane:?} {status}");
                assert!(eventkit_reason(pane, status, false).is_some(), "{pane:?} {status}");
            }
        }
        assert_eq!(automation_reason("Notes", Consent::NotAsked, false), None);
        for consent in [Consent::Denied, Consent::Unsaid] {
            assert_eq!(automation_reason("Notes", consent, false), automation_reason("Notes", consent, true), "{consent:?}");
        }
    }

    /// What a node's hub said is kept for that node alone, and follows its
    /// next welcome (a hub updated, or put back); one not heard yet is taken
    /// to ask, so no question is raised on a guess.
    #[test]
    fn whether_the_hub_asks_is_each_nodes_own_and_follows_its_welcome() {
        let (one, other) = (Path::new("/hub-asks/one"), Path::new("/hub-asks/other"));
        assert!(hub_asks(one), "not heard yet");
        note_hub(one, &["integration_exec".to_owned()]);
        assert!(!hub_asks(one) && hub_asks(other));
        note_hub(one, &["integration_exec".to_owned(), INTEGRATION_LOCAL_PERMISSION_NATIVE_FEATURE.to_owned()]);
        assert!(hub_asks(one));
    }
}
