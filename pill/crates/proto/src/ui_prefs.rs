//! A member's own UI preferences, kept on his member row (`ui_prefs`) so
//! every device of his reads the same: the order and folding of Search's
//! categories and of the sidebar's sections, the models he starred in
//! the model picker, which Settled sections the sidebar hides, and which
//! of the sidebar's thread sections (Working, Waiting, Snoozed) it shows.
//!
//! Changed with `member.set_ui_prefs` ([`MemberSetUiPrefs`]), a patch: a
//! field left out is kept as it was.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// A category of Search's results.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SearchCategory {
    Discussions,
    Threads,
    Tasks,
    Outcomes,
}

/// Search's categories as they come when the member set no order.
pub const DEFAULT_SEARCH_ORDER: [SearchCategory; 4] = [SearchCategory::Discussions, SearchCategory::Threads, SearchCategory::Tasks, SearchCategory::Outcomes];

/// A section of a project's sidebar.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SidebarSection {
    Outcomes,
    Discussions,
}

/// The sidebar's sections as they come when the member set no order:
/// Outcomes on top.
pub const DEFAULT_SIDEBAR_ORDER: [SidebarSection; 2] = [SidebarSection::Outcomes, SidebarSection::Discussions];

/// A model the member starred in the model picker: its harness and its
/// model, as the picker names a row.
///
/// `harness` and `model` apart, so a model holding `:` or `/` is never
/// misread.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
pub struct FavoriteModel {
    pub harness: String,
    pub model: String,
}

/// The most models a member may star.
pub const FAVORITE_MODELS_MAX: usize = 100;
/// The longest harness name a starred model holds, in characters.
pub const FAVORITE_HARNESS_MAX: usize = 64;
/// The longest model name a starred model holds, in characters.
pub const FAVORITE_MODEL_MAX: usize = 200;

/// A member's UI preferences. Each left out is the default: Search's and
/// the sidebar's default order, nothing folded, nothing starred, every
/// Settled section shown, Working and Snoozed shown, Waiting not.
///
/// As kept on the member row it reads whatever a later release wrote: a
/// category or section this build does not know is dropped from an order
/// and a fold, never failing the whole member row. What a member sends
/// (`member.set_ui_prefs`, [`MemberSetUiPrefs`]) stays strict.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MemberUiPrefs {
    /// Search's categories in the member's order: each once.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "tolerant_order")]
    pub search_order: Option<Vec<SearchCategory>>,
    /// Search's categories the member folded (only `true` is kept).
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "tolerant_folded")]
    pub search_collapsed: Option<BTreeMap<SearchCategory, bool>>,
    /// The sidebar's sections in the member's order: each once.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "tolerant_order")]
    pub sidebar_order: Option<Vec<SidebarSection>>,
    /// The sidebar's sections the member folded (only `true` is kept).
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "tolerant_folded")]
    pub sidebar_collapsed: Option<BTreeMap<SidebarSection, bool>>,
    /// The models the member starred, in his order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite_models: Option<Vec<FavoriteModel>>,
    /// The sidebar hides a project's Settled outcomes (only `true` is
    /// kept). Search still finds them.
    #[serde(default, skip_serializing_if = "is_false", deserialize_with = "tolerant_bool")]
    pub hide_settled_outcomes: bool,
    /// The sidebar hides Home's Settled threads (only `true` is kept).
    /// Search still finds them.
    #[serde(default, skip_serializing_if = "is_false", deserialize_with = "tolerant_bool")]
    pub hide_settled_threads: bool,
    /// The sidebar hides a project's Settled discussions (only `true` is
    /// kept). Search still finds them.
    #[serde(default, skip_serializing_if = "is_false", deserialize_with = "tolerant_bool")]
    pub hide_settled_discussions: bool,
    /// The sidebar folds threads waiting in the background (on another
    /// thread, a tool or a task) into a Waiting section (only `true` is
    /// kept). Off by default.
    #[serde(default, skip_serializing_if = "is_false", deserialize_with = "tolerant_bool")]
    pub show_waiting_section: bool,
    /// The sidebar leaves running threads in its main list instead of a
    /// Working section (only `true` is kept). Off by default: Working shows.
    #[serde(default, skip_serializing_if = "is_false", deserialize_with = "tolerant_bool")]
    pub hide_working_section: bool,
    /// The sidebar hides its Snoozed section (only `true` is kept). Search
    /// still finds snoozed threads.
    #[serde(default, skip_serializing_if = "is_false", deserialize_with = "tolerant_bool")]
    pub hide_snoozed_threads: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// A value of a kept preference: one this build knows, or one a later
/// release added, read and let go.
#[derive(Deserialize)]
#[serde(untagged)]
enum Tolerant<T> {
    Known(T),
    Other(serde::de::IgnoredAny),
}

/// A kept order: entries this build does not know dropped, repeats kept
/// once; none left, no order.
fn tolerant_order<'de, D, T>(deserializer: D) -> Result<Option<Vec<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de> + PartialEq,
{
    let Some(given) = Option::<Vec<Tolerant<T>>>::deserialize(deserializer)? else { return Ok(None) };
    let mut out: Vec<T> = Vec::new();
    for entry in given {
        if let Tolerant::Known(item) = entry {
            if !out.contains(&item) {
                out.push(item);
            }
        }
    }
    Ok((!out.is_empty()).then_some(out))
}

/// A kept fold: keys this build does not know (and anything but `true`)
/// dropped; none left, no fold.
fn tolerant_folded<'de, D, K>(deserializer: D) -> Result<Option<BTreeMap<K, bool>>, D::Error>
where
    D: serde::Deserializer<'de>,
    K: serde::de::DeserializeOwned + Ord,
{
    let Some(given) = Option::<BTreeMap<String, Tolerant<bool>>>::deserialize(deserializer)? else { return Ok(None) };
    let mut out: BTreeMap<K, bool> = BTreeMap::new();
    for (key, folded) in given {
        let Ok(key) = serde_json::from_value::<K>(serde_json::Value::String(key)) else { continue };
        if matches!(folded, Tolerant::Known(true)) {
            out.insert(key, true);
        }
    }
    Ok((!out.is_empty()).then_some(out))
}

/// A kept switch: `true` only when it reads `true`; left out, `null` or
/// anything a later release wrote reads as off, never failing the row.
fn tolerant_bool<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let given = Option::<Tolerant<bool>>::deserialize(deserializer)?;
    Ok(matches!(given, Some(Tolerant::Known(true))))
}

impl MemberUiPrefs {
    /// Whether nothing is set: every field left out, every switch off.
    pub fn is_empty(&self) -> bool {
        self.search_order.is_none()
            && self.search_collapsed.is_none()
            && self.sidebar_order.is_none()
            && self.sidebar_collapsed.is_none()
            && self.favorite_models.is_none()
            && !self.hide_settled_outcomes
            && !self.hide_settled_threads
            && !self.hide_settled_discussions
            && !self.show_waiting_section
            && !self.hide_working_section
            && !self.hide_snoozed_threads
    }
}

/// `member.set_ui_prefs`: a patch of the acting member's own UI
/// preferences. A field left out stays as it was.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct MemberSetUiPrefs {
    /// Search's categories in order, each once; any left out follow in the
    /// default order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_order: Option<Vec<SearchCategory>>,
    /// Categories folded (`true`) or unfolded (`false`): merged into what
    /// is kept, the others as they were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_collapsed: Option<BTreeMap<SearchCategory, bool>>,
    /// The sidebar's sections in order, each once; any left out follow in
    /// the default order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_order: Option<Vec<SidebarSection>>,
    /// Sections folded (`true`) or unfolded (`false`): merged into what is
    /// kept, the others as they were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_collapsed: Option<BTreeMap<SidebarSection, bool>>,
    /// The starred models, the whole list in order (at most 100; `[]`
    /// clears them). A repeat is kept once.
    ///
    /// Each a `harness` (at most 64 characters) and a `model` (at most 200).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite_models: Option<Vec<FavoriteModel>>,
    /// Hide (`true`) or show (`false`) a project's Settled outcomes in the
    /// sidebar. Search always finds them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_settled_outcomes: Option<bool>,
    /// Hide (`true`) or show (`false`) Home's Settled threads in the
    /// sidebar. Search always finds them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_settled_threads: Option<bool>,
    /// Hide (`true`) or show (`false`) a project's Settled discussions in
    /// the sidebar. Search always finds them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_settled_discussions: Option<bool>,
    /// Show (`true`) or leave out (`false`) the sidebar's Waiting section:
    /// threads waiting in the background on another thread, a tool or a task.
    ///
    /// They fold away from what is ready.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_waiting_section: Option<bool>,
    /// Hide (`true`) or show (`false`) the sidebar's Working section; hidden,
    /// running threads stay in the main list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_working_section: Option<bool>,
    /// Hide (`true`) or show (`false`) the sidebar's Snoozed section. Search
    /// always finds snoozed threads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_snoozed_threads: Option<bool>,
}

impl MemberSetUiPrefs {
    /// Whether the patch changes nothing: every field left out.
    pub fn is_empty(&self) -> bool {
        self.search_order.is_none()
            && self.search_collapsed.is_none()
            && self.sidebar_order.is_none()
            && self.sidebar_collapsed.is_none()
            && self.favorite_models.is_none()
            && self.hide_settled_outcomes.is_none()
            && self.hide_settled_threads.is_none()
            && self.hide_settled_discussions.is_none()
            && self.show_waiting_section.is_none()
            && self.hide_working_section.is_none()
            && self.hide_snoozed_threads.is_none()
    }
}

/// An order as it is kept: refused when empty or when it names one twice;
/// whatever it leaves out of `canonical` follows, in `canonical`'s order.
pub fn normalize_order<T: Copy + PartialEq + std::fmt::Debug>(given: &[T], canonical: &[T], what: &str) -> Result<Vec<T>, String> {
    if given.is_empty() {
        return Err(format!("{what} names no entry: give each once, or leave it out"));
    }
    let mut out: Vec<T> = Vec::with_capacity(canonical.len().max(given.len()));
    for item in given {
        if out.contains(item) {
            return Err(format!("{what} names {item:?} twice"));
        }
        out.push(*item);
    }
    for item in canonical {
        if !out.contains(item) {
            out.push(*item);
        }
    }
    Ok(out)
}

/// Folded entries as they are kept: `patch` merged into `held`, every
/// `false` dropped (left out is unfolded); none left, nothing kept.
pub fn merge_collapsed<K: Ord + Copy>(held: Option<&BTreeMap<K, bool>>, patch: &BTreeMap<K, bool>) -> Option<BTreeMap<K, bool>> {
    let mut out: BTreeMap<K, bool> = held.cloned().unwrap_or_default();
    for (key, folded) in patch {
        out.insert(*key, *folded);
    }
    out.retain(|_, folded| *folded);
    (!out.is_empty()).then_some(out)
}

/// The starred models as they are kept: each trimmed, checked, and a
/// repeat dropped, the first kept in place.
pub fn normalize_favorites(given: &[FavoriteModel]) -> Result<Vec<FavoriteModel>, String> {
    if given.len() > FAVORITE_MODELS_MAX {
        return Err(format!("at most {FAVORITE_MODELS_MAX} favorite models"));
    }
    let mut out: Vec<FavoriteModel> = Vec::with_capacity(given.len());
    for fav in given {
        let harness = checked(&fav.harness, "a favorite's `harness`", FAVORITE_HARNESS_MAX)?;
        let model = checked(&fav.model, "a favorite's `model`", FAVORITE_MODEL_MAX)?;
        let fav = FavoriteModel { harness, model };
        if !out.contains(&fav) {
            out.push(fav);
        }
    }
    Ok(out)
}

fn checked(text: &str, what: &str, most: usize) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(format!("{what} is empty"));
    }
    if text.chars().count() > most {
        return Err(format!("{what} is at most {most} characters"));
    }
    if text.chars().any(char::is_control) {
        return Err(format!("{what} holds a control character"));
    }
    Ok(text.to_owned())
}

/// `patch` applied to `held`: what is kept after it, or why it is refused.
/// `None` when nothing is left set.
pub fn apply_patch(held: Option<&MemberUiPrefs>, patch: &MemberSetUiPrefs) -> Result<Option<MemberUiPrefs>, String> {
    let mut out = held.cloned().unwrap_or_default();
    if let Some(order) = &patch.search_order {
        out.search_order = Some(normalize_order(order, &DEFAULT_SEARCH_ORDER, "`search_order`")?);
    }
    if let Some(folded) = &patch.search_collapsed {
        out.search_collapsed = merge_collapsed(out.search_collapsed.as_ref(), folded);
    }
    if let Some(order) = &patch.sidebar_order {
        out.sidebar_order = Some(normalize_order(order, &DEFAULT_SIDEBAR_ORDER, "`sidebar_order`")?);
    }
    if let Some(folded) = &patch.sidebar_collapsed {
        out.sidebar_collapsed = merge_collapsed(out.sidebar_collapsed.as_ref(), folded);
    }
    if let Some(favorites) = &patch.favorite_models {
        out.favorite_models = Some(normalize_favorites(favorites)?);
    }
    if let Some(hide) = patch.hide_settled_outcomes {
        out.hide_settled_outcomes = hide;
    }
    if let Some(hide) = patch.hide_settled_threads {
        out.hide_settled_threads = hide;
    }
    if let Some(hide) = patch.hide_settled_discussions {
        out.hide_settled_discussions = hide;
    }
    if let Some(show) = patch.show_waiting_section {
        out.show_waiting_section = show;
    }
    if let Some(hide) = patch.hide_working_section {
        out.hide_working_section = hide;
    }
    if let Some(hide) = patch.hide_snoozed_threads {
        out.hide_snoozed_threads = hide;
    }
    Ok((!out.is_empty()).then_some(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_defaults_put_outcomes_on_top_and_discussions_first_in_search() {
        assert_eq!(DEFAULT_SIDEBAR_ORDER, [SidebarSection::Outcomes, SidebarSection::Discussions]);
        assert_eq!(serde_json::to_value(DEFAULT_SEARCH_ORDER).unwrap(), json!(["discussions", "threads", "tasks", "outcomes"]));
        assert_eq!(serde_json::to_value(MemberUiPrefs::default()).unwrap(), json!({}));
    }

    #[test]
    fn an_order_is_completed_and_never_empty_nor_repeated() {
        let order = normalize_order(&[SearchCategory::Outcomes], &DEFAULT_SEARCH_ORDER, "o").unwrap();
        assert_eq!(order, [SearchCategory::Outcomes, SearchCategory::Discussions, SearchCategory::Threads, SearchCategory::Tasks]);
        assert!(normalize_order::<SearchCategory>(&[], &DEFAULT_SEARCH_ORDER, "o").is_err());
        assert!(normalize_order(&[SidebarSection::Outcomes, SidebarSection::Outcomes], &DEFAULT_SIDEBAR_ORDER, "o").is_err());
    }

    #[test]
    fn folded_entries_merge_and_unfolded_ones_go() {
        let held = BTreeMap::from([(SearchCategory::Tasks, true)]);
        let merged = merge_collapsed(Some(&held), &BTreeMap::from([(SearchCategory::Threads, true)])).unwrap();
        assert_eq!(merged.len(), 2);
        assert_eq!(merge_collapsed(Some(&merged), &BTreeMap::from([(SearchCategory::Threads, false), (SearchCategory::Tasks, false)])), None);
    }

    /// A row a later release wrote, with a category and a section this
    /// build does not know, reads with them dropped; what a member sends
    /// still refuses them.
    #[test]
    fn kept_prefs_read_values_a_later_release_added_and_drop_them() {
        let kept: MemberUiPrefs = serde_json::from_value(json!({
            "search_order": ["files", "tasks", "files", "tasks"],
            "search_collapsed": { "files": true, "tasks": true, "threads": false },
            "sidebar_order": ["pinned", "discussions"],
            "sidebar_collapsed": { "pinned": true },
            "favorite_models": [{ "harness": "codex", "model": "gpt" }],
            "later_field": { "any": "thing" }
        }))
        .unwrap();
        assert_eq!(kept.search_order, Some(vec![SearchCategory::Tasks]));
        assert_eq!(kept.search_collapsed, Some(BTreeMap::from([(SearchCategory::Tasks, true)])));
        assert_eq!(kept.sidebar_order, Some(vec![SidebarSection::Discussions]));
        assert_eq!(kept.sidebar_collapsed, None, "only an unknown key: no fold");
        assert_eq!(kept.favorite_models.as_ref().map(Vec::len), Some(1));
        // All unknown: no order at all; null and absent read as none.
        let unknown: MemberUiPrefs = serde_json::from_value(json!({ "search_order": ["files"], "sidebar_order": null })).unwrap();
        assert_eq!(unknown, MemberUiPrefs::default());
        // What it writes back is as before.
        assert_eq!(serde_json::to_value(&kept).unwrap()["search_order"], json!(["tasks"]));
        // A member's patch stays strict.
        assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ "search_order": ["files"] })).is_err());
        assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ "search_collapsed": { "files": true } })).is_err());
        assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ "sidebar_order": ["pinned"] })).is_err());
        assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ "sidebar_collapsed": { "pinned": true } })).is_err());
    }

    #[test]
    fn hide_settled_switches_are_off_by_default_and_only_on_is_written() {
        let none = MemberUiPrefs::default();
        assert!(!none.hide_settled_outcomes && !none.hide_settled_threads && !none.hide_settled_discussions);
        assert!(none.is_empty());
        assert_eq!(serde_json::to_value(&none).unwrap(), json!({}));
        let off: MemberUiPrefs = serde_json::from_value(json!({ "hide_settled_outcomes": false, "hide_settled_threads": false, "hide_settled_discussions": false })).unwrap();
        assert_eq!(off, MemberUiPrefs::default());
        assert_eq!(serde_json::to_value(&off).unwrap(), json!({}), "off is never written");
        let on = MemberUiPrefs { hide_settled_threads: true, ..Default::default() };
        assert!(!on.is_empty());
        assert_eq!(serde_json::to_value(&on).unwrap(), json!({ "hide_settled_threads": true }));
        let back: MemberUiPrefs = serde_json::from_value(serde_json::to_value(&on).unwrap()).unwrap();
        assert_eq!(back, on);
    }

    /// A kept switch reads `true` only when it is `true`: `null`, a string,
    /// a number or a shape a later release wrote all read as off, and the
    /// rest of the prefs still read.
    #[test]
    fn kept_hide_settled_switches_read_anything_and_never_fail() {
        for odd in [json!(null), json!("yes"), json!(1), json!({ "mode": "later" }), json!([true])] {
            let kept: MemberUiPrefs = serde_json::from_value(json!({
                "hide_settled_outcomes": odd.clone(),
                "hide_settled_threads": odd.clone(),
                "hide_settled_discussions": odd.clone(),
                "sidebar_order": ["discussions"]
            }))
            .unwrap_or_else(|e| panic!("{odd}: {e}"));
            assert!(!kept.hide_settled_outcomes && !kept.hide_settled_threads && !kept.hide_settled_discussions, "{odd}");
            assert_eq!(kept.sidebar_order, Some(vec![SidebarSection::Discussions]), "{odd}");
        }
        let all: MemberUiPrefs = serde_json::from_value(json!({ "hide_settled_outcomes": true, "hide_settled_threads": true, "hide_settled_discussions": true })).unwrap();
        assert!(all.hide_settled_outcomes && all.hide_settled_threads && all.hide_settled_discussions);
    }

    #[test]
    fn a_hide_settled_patch_is_strict_sets_one_switch_and_clears_to_none() {
        for bad in [json!("true"), json!(1), json!({})] {
            for field in ["hide_settled_outcomes", "hide_settled_threads", "hide_settled_discussions"] {
                assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ field: bad.clone() })).is_err(), "{field}: {bad}");
            }
        }
        // `null` is left out, as for every other field of the patch.
        assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ "hide_settled_threads": null })).unwrap().is_empty());
        let patch: MemberSetUiPrefs = serde_json::from_value(json!({ "hide_settled_outcomes": true })).unwrap();
        assert!(!patch.is_empty());
        let held = MemberUiPrefs { sidebar_order: Some(vec![SidebarSection::Discussions, SidebarSection::Outcomes]), hide_settled_threads: true, ..Default::default() };
        let kept = apply_patch(Some(&held), &patch).unwrap().unwrap();
        assert!(kept.hide_settled_outcomes);
        assert!(kept.hide_settled_threads, "left out, kept");
        assert!(!kept.hide_settled_discussions);
        assert_eq!(kept.sidebar_order, held.sidebar_order, "left out, kept");
        // Again: the same.
        assert_eq!(apply_patch(Some(&kept), &patch).unwrap().as_ref(), Some(&kept));
        // The last switch off, nothing else set: no prefs at all.
        let only = MemberUiPrefs { hide_settled_discussions: true, ..Default::default() };
        let off = MemberSetUiPrefs { hide_settled_discussions: Some(false), ..Default::default() };
        assert_eq!(apply_patch(Some(&only), &off).unwrap(), None);
        assert_eq!(apply_patch(None, &off).unwrap(), None);
    }

    const SECTION_SWITCHES: [&str; 3] = ["show_waiting_section", "hide_working_section", "hide_snoozed_threads"];

    /// The sidebar's section switches are off by default (Working and
    /// Snoozed shown, Waiting not), only `true` is written, and a kept one
    /// reads anything a later release wrote without failing the row.
    #[test]
    fn sidebar_section_switches_are_off_by_default_tolerant_on_read_and_only_on_is_written() {
        let none = MemberUiPrefs::default();
        assert!(!none.show_waiting_section && !none.hide_working_section && !none.hide_snoozed_threads);
        let off: MemberUiPrefs = serde_json::from_value(json!({ "show_waiting_section": false, "hide_working_section": false, "hide_snoozed_threads": false })).unwrap();
        assert_eq!(off, MemberUiPrefs::default());
        assert_eq!(serde_json::to_value(&off).unwrap(), json!({}), "off is never written");
        for field in SECTION_SWITCHES {
            let on: MemberUiPrefs = serde_json::from_value(json!({ field: true })).unwrap();
            assert!(!on.is_empty(), "{field}");
            assert_eq!(serde_json::to_value(&on).unwrap(), json!({ field: true }), "{field}");
        }
        for odd in [json!(null), json!("yes"), json!(1), json!({ "mode": "later" }), json!([true])] {
            let kept: MemberUiPrefs = serde_json::from_value(json!({
                "show_waiting_section": odd.clone(),
                "hide_working_section": odd.clone(),
                "hide_snoozed_threads": odd.clone(),
                "hide_settled_threads": true
            }))
            .unwrap_or_else(|e| panic!("{odd}: {e}"));
            assert!(!kept.show_waiting_section && !kept.hide_working_section && !kept.hide_snoozed_threads, "{odd}");
            assert!(kept.hide_settled_threads, "{odd}");
        }
    }

    #[test]
    fn a_sidebar_section_patch_is_strict_sets_one_switch_and_clears_to_none() {
        for bad in [json!("true"), json!(1), json!({})] {
            for field in SECTION_SWITCHES {
                assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ field: bad.clone() })).is_err(), "{field}: {bad}");
            }
        }
        for field in SECTION_SWITCHES {
            assert!(serde_json::from_value::<MemberSetUiPrefs>(json!({ field: null })).unwrap().is_empty(), "{field}");
            assert!(!serde_json::from_value::<MemberSetUiPrefs>(json!({ field: false })).unwrap().is_empty(), "{field}");
        }
        let held = MemberUiPrefs { hide_settled_threads: true, hide_snoozed_threads: true, ..Default::default() };
        let patch = MemberSetUiPrefs { show_waiting_section: Some(true), hide_working_section: Some(true), ..Default::default() };
        let kept = apply_patch(Some(&held), &patch).unwrap().unwrap();
        assert!(kept.show_waiting_section && kept.hide_working_section);
        assert!(kept.hide_snoozed_threads && kept.hide_settled_threads, "left out, kept");
        assert_eq!(apply_patch(Some(&kept), &patch).unwrap().as_ref(), Some(&kept), "again: the same");
        let off = MemberSetUiPrefs { show_waiting_section: Some(false), hide_working_section: Some(false), hide_snoozed_threads: Some(false), hide_settled_threads: Some(false), ..Default::default() };
        assert_eq!(apply_patch(Some(&kept), &off).unwrap(), None, "the last switch off: no prefs");
    }

    #[test]
    fn favorites_are_trimmed_checked_and_kept_once() {
        let fav = |h: &str, m: &str| FavoriteModel { harness: h.into(), model: m.into() };
        let kept = normalize_favorites(&[fav(" codex ", "gpt:6/x"), fav("codex", "gpt:6/x"), fav("claude-code", "opus")]).unwrap();
        assert_eq!(kept, [fav("codex", "gpt:6/x"), fav("claude-code", "opus")]);
        assert!(normalize_favorites(&[fav("", "m")]).is_err());
        assert!(normalize_favorites(&[fav("h", "a\u{7}b")]).is_err());
        assert!(normalize_favorites(&[fav(&"h".repeat(65), "m")]).is_err());
        assert!(normalize_favorites(&[fav("h", &"m".repeat(201))]).is_err());
        assert!(normalize_favorites(&vec![fav("h", "m"); 101]).is_err());
    }
}
