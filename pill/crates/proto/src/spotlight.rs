//! A Mac's Spotlight: the code and AI folders Pill keeps out of its index.
//!
//! Off on every machine until its member turns it on. The member sets
//! [`NodeSpotlightSettings`] on a Mac's row (`node.spotlight_configure`);
//! the hub sends them with the node's [`crate::wire::Settings`]
//! (`spotlight`, and the folders its projects have there), and the node
//! brings macOS's own Search Privacy list to them: it adds folders, and
//! takes away only what it added itself. It says how that stands
//! ([`NodeSpotlightReport`]) as it connects, as its settings change, when
//! the member asks it to look again (`node.spotlight_refresh`) and every so
//! often.
//!
//! Paths: absolute, or under the machine user's home as `~/...`, which is
//! how a node says every path under its home. Both are taken back.
//!
//! Wire compatibility: a hub sends neither, and a node says nothing, unless
//! the other says [`NODE_SPOTLIGHT_EXCLUSIONS_FEATURE`]; of a connected Mac
//! that does not say it, the hub itself keeps [`NodeSpotlightReport::needs_update`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The wire feature both ends say to speak a Mac's Spotlight exclusions.
pub const NODE_SPOTLIGHT_EXCLUSIONS_FEATURE: &str = "node_spotlight_exclusions";

/// The part of the app a Mac's Spotlight section is (`crate::features`,
/// without its `feat:`). A hub that does not offer it offers no thread the
/// commands either: a member would say yes to what no page shows him.
pub const SPOTLIGHT_UI_FEATURE: &str = "spotlight_exclusions_ui";

/// The most folders a member adds, and the most he keeps indexed.
pub const MAX_EXTRA_PATHS: usize = 64;
pub const MAX_KEEP_INDEXED_PATHS: usize = 64;
/// The longest path taken, in bytes.
pub const MAX_PATH_BYTES: usize = 1024;
/// The most folders a report names, and the longest error it keeps, in
/// bytes.
pub const REPORT_ENTRIES_MOST: usize = 128;
pub const REPORT_ERROR_MOST: usize = 500;

/// [`NodeSpotlightReport::unavailable_reason`]: the machine's Pill is from
/// before this (said by the hub), or its macOS has not the calls.
pub const NEEDS_UPDATE: &str = "needs_update";
pub const NOT_SUPPORTED: &str = "not_supported";

/// [`NodeSpotlightEntry::reason`] of a [`SpotlightEntryState::Skipped`]
/// folder: not there, a symbolic link, or too broad to be excluded ever.
pub const SKIPPED_MISSING: &str = "missing";
pub const SKIPPED_LINK: &str = "link";
pub const SKIPPED_PROTECTED: &str = "protected";

/// The folders of a home that are never excluded, whoever asks: they hold a
/// person's own files, or everything.
pub const HOME_PROTECTED: [&str; 9] = ["desktop", "documents", "downloads", "library", "library/application support", "pictures", "movies", "music", "applications"];
/// The machine's own.
pub const ROOTS_PROTECTED: [&str; 11] = ["/applications", "/library", "/network", "/private", "/private/etc", "/private/tmp", "/private/var", "/tmp", "/users", "/var", "/volumes"];

/// How a member set a Mac's Spotlight exclusions.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct NodeSpotlightSettings {
    /// Keep code and AI folders out of Spotlight. Off, everything Pill
    /// excluded is given back.
    pub enabled: bool,
    /// Folders the member added to those the machine finds.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extra_paths: Vec<String>,
    /// Folders the machine finds that the member keeps in Spotlight.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub keep_indexed_paths: Vec<String>,
    /// Raised by every change of the above. The machine says the one it
    /// last went by ([`NodeSpotlightReport::settings_rev`]).
    pub rev: u64,
}

impl NodeSpotlightSettings {
    /// Never set: nothing is kept, sent or done.
    pub fn is_default(&self) -> bool {
        *self == NodeSpotlightSettings::default()
    }
}

/// Where a folder comes from. One a folder: the first of these it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SpotlightCategory {
    /// Pill's own on the machine.
    Pill,
    /// A project's folder there.
    Project,
    /// A coding agent's.
    Ai,
    /// Where code is commonly kept.
    Code,
    /// One the member added.
    Custom,
}

/// How a folder stands in Spotlight.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SpotlightEntryState {
    /// Pill excluded it, and gives it back.
    ExcludedByPill,
    /// It was excluded in macOS before Pill: never Pill's to give back.
    AlreadyExcluded,
    /// The member keeps it indexed.
    KeptIndexed,
    /// Inside another excluded folder, which `reason` names. Said of a
    /// folder the member added alone: any other is left out.
    Covered,
    /// Never excluded: `reason` is [`SKIPPED_MISSING`], [`SKIPPED_LINK`]
    /// or [`SKIPPED_PROTECTED`].
    Skipped,
    /// macOS would not exclude it, or it could not be read: `reason` says
    /// why, in plain words.
    Error,
    /// macOS would not give it back: kept indexed, taken off the list or
    /// no longer a project's, and still out of Spotlight. `reason` says
    /// why, in plain words.
    StillExcluded,
}

/// One folder of a report.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct NodeSpotlightEntry {
    pub path: String,
    pub category: SpotlightCategory,
    pub state: SpotlightEntryState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// How a Mac's Spotlight exclusions stand, as it last looked.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct NodeSpotlightReport {
    /// Whether the machine can exclude folders at all.
    pub available: bool,
    /// Why not: [`NEEDS_UPDATE`] or [`NOT_SUPPORTED`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
    /// Whether it was on as it last looked.
    pub enabled: bool,
    /// The settings it went by ([`NodeSpotlightSettings::rev`]).
    pub settings_rev: u64,
    /// The folders Pill has excluded there now: with it off, those it
    /// could not give back yet.
    pub managed_count: u32,
    pub already_excluded_count: u32,
    pub kept_indexed_count: u32,
    /// Those macOS refused either way: [`SpotlightEntryState::Error`] and
    /// [`SpotlightEntryState::StillExcluded`].
    pub error_count: u32,
    /// The folders past [`REPORT_ENTRIES_MOST`], left out of `entries`.
    pub more_count: u32,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub entries: Vec<NodeSpotlightEntry>,
    /// The machine user's home, so a path given in full is known for the
    /// `~/...` one it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home: Option<String>,
    /// When it looked, in ms. Later with every look, changed or not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    /// Why the whole look did not finish, if it did not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

/// `text` cut to at most `most` bytes, at a character's end.
fn at_most(text: &str, most: usize) -> &str {
    let mut end = most.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn cut(text: &str, most: usize) -> Option<String> {
    Some(at_most(text.trim(), most).trim_end()).filter(|text| !text.is_empty()).map(str::to_owned)
}

impl NodeSpotlightReport {
    /// What the hub keeps of a connected Mac whose Pill is from before this.
    pub fn needs_update() -> NodeSpotlightReport {
        NodeSpotlightReport { unavailable_reason: Some(NEEDS_UPDATE.into()), ..Default::default() }
    }

    /// This, held to what a row keeps: at most [`REPORT_ENTRIES_MOST`]
    /// folders (the rest counted in `more_count`), each text cut to its
    /// most, blank ones dropped.
    pub fn kept(&self) -> NodeSpotlightReport {
        let mut kept = self.clone();
        let over = kept.entries.len().saturating_sub(REPORT_ENTRIES_MOST);
        kept.entries.truncate(REPORT_ENTRIES_MOST);
        kept.more_count = kept.more_count.saturating_add(u32::try_from(over).unwrap_or(u32::MAX));
        for entry in &mut kept.entries {
            entry.path = at_most(&entry.path, MAX_PATH_BYTES).to_owned();
            // A covering folder's path is as long as any path.
            entry.reason = entry.reason.as_deref().and_then(|reason| cut(reason, MAX_PATH_BYTES));
        }
        kept.unavailable_reason = kept.unavailable_reason.as_deref().and_then(|reason| cut(reason, 64));
        kept.home = kept.home.as_deref().and_then(|home| cut(home, MAX_PATH_BYTES));
        kept.last_error = kept.last_error.as_deref().and_then(|error| cut(error, REPORT_ERROR_MOST));
        kept
    }

    /// Whether the folder at `path` (as this says paths), kept indexed by
    /// the settings of `rev`, is gone: the Mac went by those, finished, left
    /// nothing out, and named neither it nor an excluded folder around it.
    /// Never of one on another volume, which may only be away.
    pub fn gone(&self, path: &str, rev: u64) -> bool {
        use SpotlightEntryState::{AlreadyExcluded, ExcludedByPill, StillExcluded};
        let whole = self.available && self.enabled && self.settings_rev == rev && self.more_count == 0 && self.last_error.is_none();
        let around = |entry: &NodeSpotlightEntry| matches!(entry.state, ExcludedByPill | AlreadyExcluded | StillExcluded) && path.strip_prefix(entry.path.as_str()).is_some_and(|rest| rest.starts_with('/'));
        whole && !path.to_lowercase().starts_with("/volumes/") && !self.entries.iter().any(|entry| entry.path == path || around(entry))
    }
}

/// A folder's path put in the one form it is kept in: `/a/b` or `~/a/b`, no
/// empty or `.` part, no slash at its end. Refused, in words a person reads:
/// one that is neither, has `..`, a control character, or is too long.
/// `/` and `~` come out as they are ([`too_broad`] refuses them).
pub fn path_ok(given: &str) -> Result<String, String> {
    let given = given.trim();
    if given.is_empty() {
        return Err("Enter a folder.".into());
    }
    if given.len() > MAX_PATH_BYTES {
        return Err(format!("That path is too long: at most {MAX_PATH_BYTES} bytes."));
    }
    if given.chars().any(char::is_control) {
        return Err("That path has a character no folder's name can be given with.".into());
    }
    let (root, rest) = match given.strip_prefix('~') {
        Some("") => return Ok("~".into()),
        Some(rest) if rest.starts_with('/') => ("~", rest),
        None if given.starts_with('/') => ("", given),
        _ => return Err("Start with / or ~/.".into()),
    };
    let parts: Vec<&str> = rest.split('/').filter(|part| !part.is_empty() && *part != ".").collect();
    if parts.contains(&"..") {
        return Err("No .. in the path.".into());
    }
    Ok(match (root, parts.is_empty()) {
        ("", true) => "/".into(),
        (_, true) => "~".into(),
        _ => format!("{root}/{}", parts.join("/")),
    })
}

/// `path` as `~/...` where it is under `home` (as [`NodeSpotlightReport::home`]
/// says it), else as it is. Both in [`path_ok`]'s form.
pub fn under_home(path: &str, home: Option<&str>) -> String {
    let Some(home) = home.map(|home| home.trim_end_matches('/')).filter(|home| home.starts_with('/')) else { return path.to_owned() };
    match path.strip_prefix(home) {
        Some("") => "~".into(),
        Some(rest) if rest.starts_with('/') => format!("~{rest}"),
        _ => path.to_owned(),
    }
}

/// Whether excluding `path` (in [`path_ok`]'s form) would take a person's
/// own files or a whole disk out of Spotlight: the machine's roots, a home
/// and its own folders, a volume. By its letters alone, any case: a machine
/// asks of the folder itself too.
pub fn too_broad(path: &str) -> bool {
    let path = path.to_lowercase();
    let in_home = |rest: &str| HOME_PROTECTED.contains(&rest);
    if let Some(rest) = path.strip_prefix('~') {
        return rest.is_empty() || in_home(rest.trim_start_matches('/'));
    }
    // The startup disk's own data volume, by its other name.
    let path = match path.strip_prefix("/system/volumes/data") {
        Some("") => "/",
        Some(rest) if rest.starts_with('/') => rest,
        _ => path.as_str(),
    };
    if path == "/" || path == "/system" || path.starts_with("/system/") || ROOTS_PROTECTED.contains(&path) {
        return true;
    }
    let mut parts = path.trim_start_matches('/').splitn(3, '/');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("volumes" | "users"), Some(_), None) => true,
        (Some("users"), Some(_), Some(rest)) => in_home(rest),
        _ => false,
    }
}

/// `path` as a member may name it for a folder to exclude: in
/// [`path_ok`]'s form, and not [`too_broad`].
pub fn excludable(path: &str, home: Option<&str>) -> Result<String, String> {
    let path = under_home(&path_ok(path)?, home);
    if too_broad(&path) {
        return Err(format!("{path} is too broad to keep out of Spotlight. Pick a folder inside it."));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_is_put_in_one_form_or_refused_in_plain_words() {
        for (given, kept) in [("~/Code", "~/Code"), (" ~/Code/ ", "~/Code"), ("/Volumes/Studio//app/./x/", "/Volumes/Studio/app/x"), ("~/a b/ü", "~/a b/ü"), ("/", "/"), ("~", "~"), ("~/", "~")] {
            assert_eq!(path_ok(given).as_deref(), Ok(kept), "{given:?}");
        }
        for (given, why) in [("", "Enter"), ("  ", "Enter"), ("Code", "Start with"), ("./Code", "Start with"), ("~other/Code", "Start with"), ("~/a/../b", "No .."), ("/..", "No .."), ("/a\nb", "character")] {
            let refused = path_ok(given).unwrap_err();
            assert!(refused.starts_with(why) || refused.contains(why), "{given:?}: {refused}");
        }
        assert!(path_ok(&format!("/{}", "a".repeat(MAX_PATH_BYTES))).is_err());
        assert_eq!(path_ok("/a/..b/c").as_deref(), Ok("/a/..b/c"), "two dots in a name are a name");
    }

    #[test]
    fn a_path_under_home_is_said_from_it() {
        for (path, said) in [("/Users/sam/Code", "~/Code"), ("/Users/sam", "~"), ("/Users/samuel/Code", "/Users/samuel/Code"), ("~/Code", "~/Code"), ("/Volumes/a", "/Volumes/a")] {
            assert_eq!(under_home(path, Some("/Users/sam")), said);
            assert_eq!(under_home(path, Some("/Users/sam/")), said);
            assert_eq!(under_home(path, None), path);
        }
        assert_eq!(under_home("/a", Some("/")), "/a", "a home that is the root folds nothing");
    }

    #[test]
    fn a_persons_own_folders_and_whole_disks_are_too_broad() {
        for path in [
            "/", "~", "/System", "/System/Library", "/Library", "/Applications", "/Users", "/Volumes", "/private", "/private/var", "/private/tmp", "/tmp", "/var", "/Users/sam", "~/Desktop", "~/Documents", "~/Downloads",
            "~/Library", "~/Library/Application Support", "~/Pictures", "~/Movies", "~/Music", "/Users/sam/Documents", "/Users/sam/Library/Application Support", "/Volumes/Studio", "~/documents", "/USERS/sam/DOCUMENTS",
            "/System/Volumes/Data", "/System/Volumes/Data/Users", "/System/Volumes/Data/Users/sam/Desktop",
        ] {
            assert!(too_broad(path), "{path}");
        }
        for path in ["~/Code", "~/Documents/work", "~/Library/Application Support/Claude", "/Volumes/Studio/app", "/Users/sam/Code", "/opt/src", "/private/tmp/x", "/System/Volumes/Data/Users/sam/Code", "~/Musical"] {
            assert!(!too_broad(path), "{path}");
        }
        assert_eq!(excludable("/Users/sam/Code/", Some("/Users/sam")).as_deref(), Ok("~/Code"));
        assert!(excludable("/Volumes/Big/home/sam/Documents", Some("/Volumes/Big/home/sam")).is_err(), "a home elsewhere is a home");
    }

    #[test]
    fn its_page_is_a_part_of_the_app_the_hub_knows() {
        assert!(crate::features::PRODUCT_FEATURES.iter().any(|feature| feature.id == SPOTLIGHT_UI_FEATURE));
    }

    #[test]
    fn never_set_is_not_said_and_a_set_one_reads_whole() {
        assert!(NodeSpotlightSettings::default().is_default());
        let off = NodeSpotlightSettings { rev: 2, ..Default::default() };
        assert!(!off.is_default(), "turned off again is not never set: the machine is told");
        assert_eq!(serde_json::to_value(&off).unwrap(), serde_json::json!({ "enabled": false, "rev": 2 }));
        let read: NodeSpotlightSettings = serde_json::from_value(serde_json::json!({ "enabled": true, "later": 1 })).unwrap();
        assert!(read.enabled && read.rev == 0);
        let report: NodeSpotlightReport = serde_json::from_value(serde_json::json!({ "available": true })).unwrap();
        assert!(report.available && report.entries.is_empty() && report.checked_at.is_none());
        let old = NodeSpotlightReport::needs_update();
        assert!(!old.available && old.unavailable_reason.as_deref() == Some("needs_update"));
    }

    #[test]
    fn a_report_is_held_to_what_a_row_keeps() {
        let entry = |n: usize| NodeSpotlightEntry { path: format!("~/work/{n}"), category: SpotlightCategory::Project, state: SpotlightEntryState::Error, reason: Some(" why ".into()) };
        let report = NodeSpotlightReport { entries: (0..140).map(entry).collect(), more_count: 3, last_error: Some("x".repeat(900)), home: Some(" ".into()), ..Default::default() };
        let kept = report.kept();
        assert_eq!((kept.entries.len(), kept.more_count), (REPORT_ENTRIES_MOST, 15));
        assert_eq!(kept.entries[0].reason.as_deref(), Some("why"));
        assert_eq!(kept.last_error.as_deref().map(str::len), Some(REPORT_ERROR_MOST));
        assert_eq!(kept.home, None);
        assert_eq!(kept.kept(), kept, "held once is held");
        // By bytes, as the bounds are, and never through a letter.
        let long = NodeSpotlightEntry { path: format!("~/{}", "\u{fc}".repeat(MAX_PATH_BYTES)), reason: Some("\u{1f4c1}".repeat(MAX_PATH_BYTES)), ..entry(0) };
        let kept = NodeSpotlightReport { entries: vec![long], last_error: Some("\u{e9}".repeat(900)), ..Default::default() }.kept();
        assert_eq!((kept.entries[0].path.len(), kept.entries[0].reason.as_deref().map(str::len), kept.last_error.as_deref().map(str::len)), (MAX_PATH_BYTES, Some(MAX_PATH_BYTES), Some(REPORT_ERROR_MOST)));
        let odd = NodeSpotlightReport { home: Some(format!("/{}", "\u{fc}".repeat(MAX_PATH_BYTES))), ..Default::default() }.kept();
        assert_eq!(odd.home.map(|home| home.len()), Some(MAX_PATH_BYTES - 1), "a letter that would not fit whole is left out");
    }

    #[test]
    fn a_kept_folder_is_gone_only_where_the_mac_said_all_it_has() {
        let entry = |path: &str, state| NodeSpotlightEntry { path: path.into(), category: SpotlightCategory::Code, state, reason: None };
        let said = NodeSpotlightReport { available: true, enabled: true, settings_rev: 3, entries: vec![entry("~/Code", SpotlightEntryState::KeptIndexed), entry("~/work", SpotlightEntryState::ExcludedByPill)], ..Default::default() };
        assert!(said.gone("~/old", 3) && said.gone("~/workshop", 3));
        for path in ["~/Code", "~/work/atlas", "/Volumes/Studio/app"] {
            assert!(!said.gone(path, 3), "{path}");
        }
        assert!(!said.gone("~/old", 4), "said of settings from before");
        for part in [NodeSpotlightReport { more_count: 1, ..said.clone() }, NodeSpotlightReport { last_error: Some("x".into()), ..said.clone() }, NodeSpotlightReport { enabled: false, ..said.clone() }] {
            assert!(!part.gone("~/old", 3), "{part:?}");
        }
    }

    #[test]
    fn categories_come_in_their_order_and_are_said_in_snake_case() {
        use SpotlightCategory::*;
        assert!(Pill < Project && Project < Ai && Ai < Code && Code < Custom);
        assert_eq!(serde_json::to_value(SpotlightEntryState::ExcludedByPill).unwrap(), "excluded_by_pill");
        assert_eq!(serde_json::to_value(SpotlightEntryState::StillExcluded).unwrap(), "still_excluded");
        assert_eq!(serde_json::to_value(SpotlightCategory::Ai).unwrap(), "ai");
    }
}
