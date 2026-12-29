//! The models an account serves, as a catalog: where each came from
//! (found at its subscription, or added by hand), whether it is on, and
//! what it can do.
//!
//! A subscription (Claude Code, Codex, Antigravity, the Gemini CLI) lists
//! its own models: the hub asks it when the account is signed in, every
//! few hours after, when a member asks (`account.discover_models`) and
//! when a harness is added or upgraded. What it lists is indexed and on;
//! a member may turn any of them off, or add one of their own. An API
//! provider, and a harness that is no provider's (OpenCode, Pi), has its
//! models named by hand: what its provider lists is offered, off.
//!
//! The catalog is beside the account's `models`, which stays what the
//! gateway serves: its entries that are on, each by its name there.
//!
//! Every model carries what it can do ([`ModelCaps`]), defaulted from its
//! id and format ([`default_caps`]) and set by a member where that is
//! wrong; and a [`ModelTier`], a tag for people.
//!
//! The model Naming and Memory run on is not guessed from those tags: it
//! is an explicit map ([`SMALL_MODEL_MAP`]) resolved against what a
//! subscription serves, else the workspace's default model
//! ([`auto_model`]), at `low` for naming and `medium` for memory.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::Millis;

/// The most models named by hand one account's catalog holds, the most a
/// harness's own list gives, and the most hidden slugs kept
/// ([`Discovery::hidden`]). What a provider lists is kept beside them, under
/// a bound of its own ([`DISCOVERED_MOST`]).
pub const CATALOG_MOST: usize = 400;
/// The most models found in a provider's own list one account's catalog
/// holds ([`ModelSource::Discovered`]). They never take the place of one
/// named by hand ([`CATALOG_MOST`]).
pub const DISCOVERED_MOST: usize = 1000;
/// The longest display name kept.
pub const DISPLAY_NAME_MOST: usize = 120;
/// The largest context window taken, in tokens.
pub const CONTEXT_WINDOW_MOST: u64 = 100_000_000;
/// How often a subscription's models are looked for again.
pub const DISCOVER_EVERY_MS: Millis = 6 * 60 * 60_000;

/// Where a model, or the models of a harness or provider, come from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ModelSource {
    /// Listed by the subscription or provider itself.
    Discovered,
    /// Named by a member.
    #[default]
    Custom,
}

/// How big a model is, for picking one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ModelTier {
    /// Small and fast: Haiku, mini, spark, nano, Flash, Flash-Lite.
    Small,
    #[default]
    Standard,
    /// The largest: Opus, Pro, Ultra.
    Large,
}

/// What a model can do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ModelCaps {
    /// Whether it calls tools reliably: one that does not is never given a
    /// turn that needs them.
    pub supports_tools: bool,
    /// Whether it thinks before answering (efforts, budgets).
    pub supports_reasoning: bool,
    /// Whether it takes pictures.
    pub supports_vision: bool,
    /// Whether it reads PDFs natively, as its provider or a member said:
    /// never guessed from its id (deny by default).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub supports_pdf: bool,
    /// Whether it hears audio natively, as said: never guessed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub supports_audio: bool,
    /// Whether it watches video natively, as said: never guessed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub supports_video: bool,
    /// Its context window in tokens, where known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    /// The most tokens it writes in one answer, where known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u64>,
    /// Small and fast, as a tag. Naming and memory take the explicit map
    /// ([`SMALL_MODEL_MAP`]), not this.
    #[serde(default)]
    pub is_small_fast: bool,
}

impl Default for ModelCaps {
    fn default() -> Self {
        ModelCaps {
            supports_tools: true,
            supports_reasoning: false,
            supports_vision: false,
            supports_pdf: false,
            supports_audio: false,
            supports_video: false,
            context_window: None,
            max_output_tokens: None,
            is_small_fast: false,
        }
    }
}

/// A change to what a model can do: what is given is set.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ModelCapsPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_tools: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_reasoning: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_vision: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_pdf: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_audio: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_video: Option<bool>,
    /// Its context window; 0 forgets it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    /// The most tokens it writes in one answer; 0 forgets it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_small_fast: Option<bool>,
}

impl ModelCapsPatch {
    pub fn is_empty(&self) -> bool {
        *self == ModelCapsPatch::default()
    }

    /// `caps` with this change made.
    pub fn apply(&self, mut caps: ModelCaps) -> ModelCaps {
        if let Some(on) = self.supports_tools {
            caps.supports_tools = on;
        }
        if let Some(on) = self.supports_reasoning {
            caps.supports_reasoning = on;
        }
        if let Some(on) = self.supports_vision {
            caps.supports_vision = on;
        }
        if let Some(on) = self.supports_pdf {
            caps.supports_pdf = on;
        }
        if let Some(on) = self.supports_audio {
            caps.supports_audio = on;
        }
        if let Some(on) = self.supports_video {
            caps.supports_video = on;
        }
        if let Some(window) = self.context_window {
            caps.context_window = (window > 0).then_some(window);
        }
        if let Some(most) = self.max_output_tokens {
            caps.max_output_tokens = (most > 0).then_some(most);
        }
        if let Some(on) = self.is_small_fast {
            caps.is_small_fast = on;
        }
        caps
    }
}

/// One model in an account's catalog, keyed by its name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CatalogModel {
    /// Its name at the account's provider.
    pub id: String,
    pub source: ModelSource,
    /// On: the account serves it.
    pub enabled: bool,
    /// What its provider calls it for people.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub caps: ModelCaps,
    #[serde(default)]
    pub tier: ModelTier,
    /// A member set its caps: what is found again keeps them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub caps_set: bool,
    /// Its harness or provider said it is its small, fast model: picked
    /// before any its name only suggests.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub small_by_provider: bool,
    /// Its provider or a member said whether it reasons:
    /// `caps.supports_reasoning` is their word, not a guess from the id.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reasoning_known: bool,
    /// Its provider or a member said whether it takes pictures:
    /// `caps.supports_vision` is their word, not a guess from the id.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub vision_known: bool,
    /// Its provider or a member said whether it reads PDFs
    /// (`caps.supports_pdf`). Unsaid, it does not (deny by default).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pdf_known: bool,
    /// The same of audio (`caps.supports_audio`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub audio_known: bool,
    /// The same of video (`caps.supports_video`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub video_known: bool,
    /// Its provider or a member said whether it calls tools:
    /// `caps.supports_tools` is their word, not a guess from the id.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tools_known: bool,
    /// Why it is off where the account's own provider refused it to this
    /// account (a Codex model a ChatGPT plan does not serve: [`refused_by_account`]),
    /// in the provider's words. Turned off by that, never by a member; a
    /// member turning it on, or the account signed in again, clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refused: Option<String>,
    /// Kept only because its provider refused a model the account's plan
    /// hides from its pickers ([`Catalog::refuse_hidden`]): no member named
    /// it and no listing listed it. Signed in again, it is dropped, not
    /// turned on ([`Catalog::forget_refusals`]). A member naming it or
    /// turning it on, or a listing listing it, makes it a model like any
    /// other.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub learned_hidden: bool,
    /// The efforts its provider said it offers (Codex's
    /// `supported_reasoning_levels`), known ones only, least first. Empty:
    /// it said none, and the model's family says
    /// ([`family_efforts`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    /// Its provider said it takes no effort at all
    /// ([`FoundModel::no_efforts`]): `efforts` is empty, and its family's
    /// are not offered in their place ([`Self::offered_efforts`]).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_efforts: bool,
    /// The speeds (service tiers) its provider said it offers, canonical
    /// and slowest first ([`crate::api::known_speeds`]): Codex's
    /// `service_tiers`, `standard` always among them. Empty: it said none,
    /// and the model's family says ([`family_speeds`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub speeds: Vec<String>,
    /// Refused while it was off, served for a harness alone
    /// ([`Catalog::refuse_served_off`]): signed in again, its refusal is
    /// forgotten but it stays off, as the member left it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub refused_off: bool,
}

impl CatalogModel {
    /// The efforts it offers: what its provider said, none where it said it
    /// takes none, else its family's by its id there ([`family_efforts`]).
    pub fn offered_efforts(&self) -> Vec<String> {
        if self.no_efforts {
            Vec::new()
        } else if self.efforts.is_empty() {
            family_efforts(&self.id)
        } else {
            self.efforts.clone()
        }
    }

    /// Gives it another id at its provider. What the provider said of the
    /// model it was (its efforts, that it takes none, its speeds) is not
    /// said of this one, and goes; the same id changes nothing.
    pub fn rename_id(&mut self, id: String) {
        if id == self.id {
            return;
        }
        self.id = id;
        self.efforts.clear();
        self.no_efforts = false;
        self.speeds.clear();
    }

    /// A member's change to what it can do: made, kept through what is
    /// found again, and each of reasoning, pictures and tools it names
    /// known from then. What it leaves out stays as it was, as unknown as
    /// it was: setting only a context window never says it does not reason.
    pub fn apply_patch(&mut self, patch: &ModelCapsPatch) {
        self.caps = patch.apply(self.caps);
        self.caps_set = true;
        self.reasoning_known |= patch.supports_reasoning.is_some();
        self.vision_known |= patch.supports_vision.is_some();
        self.pdf_known |= patch.supports_pdf.is_some();
        self.audio_known |= patch.supports_audio.is_some();
        self.video_known |= patch.supports_video.is_some();
        self.tools_known |= patch.supports_tools.is_some();
    }
}

/// How the last look for an account's models went.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Discovery {
    pub at: Millis,
    pub ok: bool,
    /// Why it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cause: Option<String>,
    /// How many of the models listed the catalog took.
    #[serde(default)]
    pub found: u32,
    /// How many models were listed, where that is more than the catalog
    /// took (`found`, bounded by [`DISCOVERED_MOST`]). None: it took each.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u32>,
    /// The models the subscription listed but hides from its pickers
    /// (Codex's `visibility: hide`), by name: never offered here, but its
    /// plan serves them, so a harness on the sign-in is not kept from one
    /// ([`crate::api::sign_in_scopes_models`]). At most [`CATALOG_MOST`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<String>,
}

/// An account's models.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Catalog {
    #[serde(default)]
    pub models: BTreeMap<String, CatalogModel>,
    /// The last look for its models. None: never looked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discovery: Option<Discovery>,
}

/// What [`Catalog::merge_counted`] made of a list, each model counted once.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MergeStats {
    /// Those the catalog took: found, or named by hand and listed too.
    pub kept: usize,
    /// Those listed.
    pub listed: usize,
}

/// The longest refusal kept with a model ([`CatalogModel::refused`]).
pub const REFUSED_MOST: usize = 300;

/// What a model turned off by its provider's refusal is said to be off for
/// ([`CatalogModel::refused`]) on a sign-in, whose plan decides what it is
/// served: always these words ([`refusal_words`]), never the failure's own
/// text, which may hold what an agent wrote.
pub const REFUSED_BY_PLAN: &str = "Refused on this account's plan. Turn it on to try again, or sign in again.";

/// The same on an API provider (a key, or a router in front of sign-ins),
/// which has no plan here and is not signed in to.
pub const REFUSED_BY_PROVIDER: &str = "Refused by this provider. Turn it on to try again.";

/// The words a model its provider refused to an account is kept off with
/// ([`CatalogModel::refused`]): [`REFUSED_BY_PLAN`] on a sign-in,
/// [`REFUSED_BY_PROVIDER`] on an API provider.
pub fn refusal_words(sign_in: bool) -> &'static str {
    if sign_in {
        REFUSED_BY_PLAN
    } else {
        REFUSED_BY_PROVIDER
    }
}

/// The sentence Codex's backend refuses a model to a ChatGPT sign-in with,
/// after the model quoted: `The 'gpt-x' model is not supported when using
/// Codex with a ChatGPT account.` Matched in any case.
const CHATGPT_REFUSAL: &str = "model is not supported when using codex with a chatgpt account";
/// Codex's structured error code for a model the account's catalog does not
/// hold, as a JSON field (`"code":"model_not_in_accessible_catalog"`).
const CATALOG_REFUSAL_CODE: &str = "\"code\":\"model_not_in_accessible_catalog\"";

/// Whether `error` (a failed turn's reason) is the provider refusing the
/// turn's model (one of `models`: its name and the id its account serves it
/// as) to the account it ran on, for good. Only its first line is read, the
/// harness's headline: what an agent wrote comes after. And only as the
/// provider says it:
///
/// - Codex's sentence ([`CHATGPT_REFUSAL`]) quoting one of `models` exactly,
///   opening the line or the `detail` or `message` of a JSON error
///   (`unexpected status 400 Bad Request: {"detail":"The 'gpt-x' model is
///   …"}`): never the same words further into a line, as a headline with an
///   agent's text after it would have them;
/// - Codex's error code as a JSON field ([`CATALOG_REFUSAL_CODE`]), never the
///   bare word.
///
/// Another fault, a passing one, or the model simply not found is never one:
/// the account may serve it next time.
pub fn refused_by_account(error: &str, models: &[&str]) -> bool {
    let line = error.lines().next().unwrap_or_default();
    let squash = |text: &str| -> String { text.chars().filter(|c| !c.is_whitespace() && *c != '\\').collect::<String>().to_ascii_lowercase() };
    if squash(line).contains(CATALOG_REFUSAL_CODE) {
        return true;
    }
    // ASCII lowercasing keeps every byte where it was.
    let Some(at) = line.to_ascii_lowercase().find(CHATGPT_REFUSAL) else { return false };
    let before = line[..at].trim_end();
    let Some(quote) = before.chars().last().filter(|c| matches!(c, '\'' | '`' | '"')) else { return false };
    let inner = &before[..before.len() - quote.len_utf8()];
    let Some(open) = inner.rfind(quote) else { return false };
    let quoted = inner[open + quote.len_utf8()..].trim();
    if quoted.is_empty() || !models.iter().any(|m| !m.trim().is_empty() && m.trim().eq_ignore_ascii_case(quoted)) {
        return false;
    }
    let lead = inner[..open].trim_end();
    let Some(lead) = lead.strip_suffix("The").or_else(|| lead.strip_suffix("the")) else { return false };
    let lead = squash(lead);
    lead.is_empty() || lead.ends_with("\"detail\":\"") || lead.ends_with("\"message\":\"")
}

/// A model a subscription or provider listed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct FoundModel {
    /// The name Pill gives it.
    pub name: String,
    /// Its name at the provider. Empty: its name.
    #[serde(default)]
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    /// The most tokens it writes in one answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_tools: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_reasoning: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_vision: Option<bool>,
    /// Whether it reads PDFs natively, as its provider lists its input
    /// modalities ([`media_said`]). None: not said (deny by default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_pdf: Option<bool>,
    /// The same of audio.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_audio: Option<bool>,
    /// The same of video.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_video: Option<bool>,
    /// Whether the harness or provider itself says it is its small, fast
    /// model (a model role or tier it reports): over what its name says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub small_fast: Option<bool>,
    /// The efforts the provider says it offers, as it names them (Codex's
    /// `supported_reasoning_levels`). Empty: it said none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    /// The provider says it takes no effort at all (Claude's
    /// `capabilities.effort.supported: false`), over any `efforts`. False:
    /// not said, and where `efforts` is empty its family's stand.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_efforts: bool,
    /// The speeds (service tiers) the provider says it offers, as it names
    /// them (Codex's `service_tiers`). Empty: it said none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub speeds: Vec<String>,
}

/// An input modality by its canonical name (`text`, `image`, `pdf`,
/// `audio`, `video`, as [`crate::AttachmentClass`] names them), from any
/// spelling a provider or pill-router uses: `document` is a PDF. Any other
/// (`file`, a later one) is None, and passed over.
pub fn canonical_modality(token: &str) -> Option<&'static str> {
    match token.trim().to_ascii_lowercase().as_str() {
        "text" => Some("text"),
        "image" | "images" => Some("image"),
        "pdf" | "document" => Some("pdf"),
        "audio" => Some("audio"),
        "video" => Some("video"),
        _ => None,
    }
}

/// What a provider's list of a model's input modalities says of PDFs,
/// audio and video ([`media_said`]): each `Some(listed)`, or all None
/// where the list is empty (it says nothing).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MediaSaid {
    pub pdf: Option<bool>,
    pub audio: Option<bool>,
    pub video: Option<bool>,
}

/// [`MediaSaid`] of a list of input modalities. `file_is_pdf`: the list's
/// `file` is a PDF (OpenRouter's `architecture.input_modalities`, whose
/// files are PDFs); elsewhere `file` says nothing.
pub fn media_said<'a>(modalities: impl IntoIterator<Item = &'a str>, file_is_pdf: bool) -> MediaSaid {
    let mut any = false;
    let (mut pdf, mut audio, mut video) = (false, false, false);
    for token in modalities {
        any = true;
        let file = file_is_pdf && token.trim().eq_ignore_ascii_case("file");
        match canonical_modality(token) {
            Some("pdf") => pdf = true,
            Some("audio") => audio = true,
            Some("video") => video = true,
            _ if file => pdf = true,
            _ => {}
        }
    }
    if !any {
        return MediaSaid::default();
    }
    MediaSaid { pdf: Some(pdf), audio: Some(audio), video: Some(video) }
}

impl Catalog {
    pub fn is_empty(&self) -> bool {
        self.models.is_empty() && self.discovery.is_none()
    }

    /// Turns the model `name` off where the account's provider refused it
    /// to this account, keeping `why` (at most [`REFUSED_MOST`] characters).
    /// Whether anything changed: a model it does not have, or one already
    /// off for a member's choice, is left as it is.
    pub fn refuse(&mut self, name: &str, why: &str) -> bool {
        let Some(m) = self.models.get_mut(name) else { return false };
        if !m.enabled {
            return false;
        }
        m.enabled = false;
        m.refused = Some(why.trim().chars().take(REFUSED_MOST).collect());
        true
    }

    /// Keeps the model `name` off where the account's provider refused it,
    /// as [`Self::refuse`] does, for one the catalog has off that the
    /// account serves all the same: a harness turned it on for itself alone
    /// (`harness.set_model`). Its switch stays off; `refused` keeps `why`
    /// (at most [`REFUSED_MOST`] characters), so no harness is given it again
    /// until a member turns it on. Whether anything changed: a model it does
    /// not have, one that is on ([`Self::refuse`] is for that) and one
    /// already refused change nothing.
    pub fn refuse_served_off(&mut self, name: &str, why: &str) -> bool {
        let Some(m) = self.models.get_mut(name) else { return false };
        if m.enabled || m.refused.is_some() {
            return false;
        }
        m.refused = Some(why.trim().chars().take(REFUSED_MOST).collect());
        m.refused_off = true;
        true
    }

    /// Turns back on each model its provider refused ([`Self::refuse`]):
    /// the account is signed in again, maybe as another account or on
    /// another plan, and what it serves is asked again by using it. One kept
    /// only for its refusal ([`Self::refuse_hidden`]:
    /// [`CatalogModel::learned_hidden`]) goes back to being nothing here,
    /// whatever the plan hides now: its entry is dropped, never turned on in
    /// the pickers. One a member named, or a listing listed, is turned on as
    /// it was, whatever the plan hides. Whether anything changed.
    pub fn forget_refusals(&mut self) -> bool {
        let before = self.models.len();
        self.models.retain(|_, m| !m.learned_hidden);
        let mut changed = self.models.len() != before;
        for m in self.models.values_mut() {
            if m.refused.take().is_some() {
                m.enabled = !std::mem::take(&mut m.refused_off);
                changed = true;
            }
        }
        changed
    }

    /// Keeps the model `name`, which the account's plan hides from its
    /// pickers as `id` ([`Discovery::hidden`]) and so the catalog does not
    /// hold, off where its provider refused it, keeping `why` (at most
    /// [`REFUSED_MOST`] characters): named by hand, so a later listing,
    /// which leaves hidden models out, keeps it. Whether anything changed:
    /// a model the catalog has ([`Self::refuse`] is for that), an `id` the
    /// plan does not hide, and a catalog with [`CATALOG_MOST`] models named
    /// by hand, those kept so among them, change nothing.
    pub fn refuse_hidden(&mut self, name: &str, id: &str, why: &str, format: &str) -> bool {
        let hidden = self.discovery.as_ref().is_some_and(|d| d.hidden.iter().any(|h| h == id));
        if !hidden || self.models.contains_key(name) || self.models.values().filter(|m| m.source == ModelSource::Custom).count() >= CATALOG_MOST {
            return false;
        }
        let mut m = entry(id, ModelSource::Custom, false, None, format);
        m.refused = Some(why.trim().chars().take(REFUSED_MOST).collect());
        m.learned_hidden = true;
        self.models.insert(name.to_owned(), m);
        true
    }

    /// How many of its models were found in its provider's own list: at most
    /// [`DISCOVERED_MOST`].
    pub fn discovered_count(&self) -> usize {
        self.models.values().filter(|m| m.source == ModelSource::Discovered).count()
    }

    /// How many of its models a member named by hand: at most
    /// [`CATALOG_MOST`]. One kept only for its refusal
    /// ([`CatalogModel::learned_hidden`]) is not a member's.
    pub fn custom_count(&self) -> usize {
        self.models.values().filter(|m| m.source == ModelSource::Custom && !m.learned_hidden).count()
    }

    /// What the account serves: each model that is on, by its name there.
    pub fn enabled(&self) -> BTreeMap<String, String> {
        self.models.iter().filter(|(_, m)| m.enabled).map(|(name, m)| (name.clone(), m.id.clone())).collect()
    }

    /// A catalog of models named before there was one: each on, from
    /// `source`, with what it can do by its id.
    pub fn seeded(models: &BTreeMap<String, String>, source: ModelSource, format: &str) -> Catalog {
        let mut catalog = Catalog::default();
        for (name, id) in models {
            let id = if id.trim().is_empty() { name.clone() } else { id.clone() };
            catalog.models.insert(name.clone(), entry(&id, source, true, None, format));
        }
        catalog
    }

    /// Follows a change to the account's `models`: a model no longer
    /// served is off (one found, or one already turned off, which keeps
    /// its caps and, refused by its provider, why) or gone (one named by
    /// hand that was on); a new one is named by hand, on. One served is on,
    /// and one its provider refused ([`Self::refuse`]) is tried again: a
    /// member's word over the provider's, as `account.set_model` turning it
    /// on. Named so, one kept only for its refusal
    /// ([`CatalogModel::learned_hidden`]) is the member's from then.
    ///
    /// Never past [`CATALOG_MOST`] models named by hand: one that would be
    /// one more is not added, and one kept only for its refusal stays so
    /// ([`Self::follow_keeping`] says whether any was left so).
    pub fn follow(&mut self, models: &BTreeMap<String, String>, format: &str) {
        self.follow_keeping(models, format, &BTreeSet::new());
    }

    /// [`Self::follow`], with one named by hand in `keep` (a harness turned
    /// it on for itself) that `models` leaves out kept, off, never gone: it
    /// counts among those named by hand before any is added. Whether each of
    /// `models` had room: false where one was left out, or left refused, for
    /// want of it ([`CATALOG_MOST`]). A catalog already past the bound that
    /// takes on no more has room for what it has.
    pub fn follow_keeping(&mut self, models: &BTreeMap<String, String>, format: &str, keep: &BTreeSet<String>) -> bool {
        self.models.retain(|name, m| models.contains_key(name) || keep.contains(name) || m.source == ModelSource::Discovered || !m.enabled);
        let mut custom = self.custom_count();
        let mut fit = true;
        for (name, m) in self.models.iter_mut() {
            match models.get(name) {
                Some(id) => {
                    if m.source == ModelSource::Custom && m.learned_hidden {
                        if custom >= CATALOG_MOST {
                            fit = false;
                            continue;
                        }
                        custom += 1;
                    }
                    m.enabled = true;
                    m.refused = None;
                    m.refused_off = false;
                    m.learned_hidden = false;
                    if !id.trim().is_empty() {
                        m.rename_id(id.clone());
                    }
                }
                None => m.enabled = false,
            }
        }
        for (name, id) in models {
            if !self.models.contains_key(name) {
                if custom >= CATALOG_MOST {
                    fit = false;
                    continue;
                }
                custom += 1;
                let id = if id.trim().is_empty() { name.clone() } else { id.clone() };
                self.models.insert(name.clone(), entry(&id, ModelSource::Custom, true, None, format));
            }
        }
        fit
    }

    /// What was found, merged. A subscription's (`subscription`): a model
    /// found again keeps whether it is on and the caps a member set, one
    /// new is on, one found before and not now is gone, and one named by
    /// hand that it lists is its own from then. A provider's: what it lists
    /// is offered, off, beside the models named by hand, which stay named by
    /// hand, on or off as they were, and take what the provider says they
    /// can do unless a member set it. A model is the one already there of
    /// the same name, or of the same id. One kept only for its refusal
    /// ([`CatalogModel::learned_hidden`]) that it lists is listed from then.
    /// A provider's name kept that would show two models alike is dropped
    /// ([`Catalog::named_apart`]). An empty list changes nothing.
    ///
    /// At most [`DISCOVERED_MOST`] found models are kept: those in use
    /// ([`Self::merge_counted_keeping`]), then the first listed
    /// ([`Self::merge_counted`] says how many were left out).
    pub fn merge(&mut self, found: &[FoundModel], subscription: bool, format: &str) {
        self.merge_counted(found, subscription, format);
    }

    /// [`Self::merge`], and how many models were listed and taken. A
    /// provider's model named by hand takes none of the
    /// [`DISCOVERED_MOST`] places and is never left out, wherever it is
    /// listed; a subscription's listed past them stays named by hand, as it
    /// was.
    pub fn merge_counted(&mut self, found: &[FoundModel], subscription: bool, format: &str) -> MergeStats {
        self.merge_counted_keeping(found, subscription, format, &BTreeSet::new())
    }

    /// [`Self::merge_counted`], with the models found before that are in use
    /// taking the [`DISCOVERED_MOST`] places first, wherever they are listed
    /// now: one in `keep` (a harness turned it on for itself), one whose caps
    /// a member set and, of a provider's, one that is on. A subscription's
    /// are on unless turned off, so being on alone says nothing of its use
    /// there, and would leave no place for one newly listed. One of its that
    /// is off (by a member, or refused) would be on again if it went and
    /// came back: listed past the places, it takes that of the last one
    /// newly listed, never that of one already here. One no longer listed is
    /// gone, in use or not.
    pub fn merge_counted_keeping(&mut self, found: &[FoundModel], subscription: bool, format: &str, keep: &BTreeSet<String>) -> MergeStats {
        if found.is_empty() {
            return MergeStats::default();
        }
        // The first model here of each id, by name.
        let mut by_id: HashMap<&str, &str> = HashMap::with_capacity(self.models.len());
        for (name, m) in &self.models {
            by_id.entry(m.id.as_str()).or_insert(name.as_str());
        }
        // Each found model under the name it has here: named by hand (which
        // take no place), in use, and the rest, no more than there are
        // places; past those, a subscription's that are off here.
        let mut listed: HashSet<&str> = HashSet::with_capacity(found.len().min(DISCOVERED_MOST * 2));
        let mut by_hand: Vec<(&str, &FoundModel, &str)> = Vec::new();
        let mut preferred: Vec<(&str, &FoundModel, &str)> = Vec::new();
        let mut regular: Vec<(&str, &FoundModel, &str)> = Vec::new();
        let mut off_past: Vec<(&str, &FoundModel, &str)> = Vec::new();
        let off_here = |name: &str| subscription && self.models.get(name).is_some_and(|m| m.source == ModelSource::Discovered && !m.enabled);
        for f in found {
            let id = if f.id.trim().is_empty() { f.name.as_str() } else { f.id.as_str() };
            let name = if self.models.contains_key(&f.name) { f.name.as_str() } else { by_id.get(id).copied().unwrap_or(f.name.as_str()) };
            if !listed.insert(name) {
                continue;
            }
            let here = self.models.get(name);
            if !subscription && here.is_some_and(|m| m.source == ModelSource::Custom && !m.learned_hidden) {
                by_hand.push((name, f, id));
            } else if here.is_some_and(|m| m.source == ModelSource::Discovered && ((!subscription && m.enabled) || m.caps_set || keep.contains(name))) {
                preferred.push((name, f, id));
            } else if regular.len() < DISCOVERED_MOST {
                regular.push((name, f, id));
            } else if off_past.len() < DISCOVERED_MOST && off_here(name) {
                off_past.push((name, f, id));
            }
        }
        preferred.truncate(DISCOVERED_MOST);
        let places = regular.len().min(DISCOVERED_MOST - preferred.len());
        let off: Vec<(&str, &FoundModel, &str)> = regular.drain(places..).filter(|(name, ..)| off_here(name)).chain(off_past).collect();
        let newly_listed = regular.iter_mut().rev().filter(|(name, ..)| !self.models.contains_key(*name));
        for (place, kept) in newly_listed.zip(off) {
            *place = kept;
        }
        let listed = listed.len();
        let named: Vec<(String, &FoundModel, String)> = by_hand.into_iter().chain(preferred).chain(regular).map(|(name, f, id)| (name.to_owned(), f, id.to_owned())).collect();
        let stats = MergeStats { kept: named.len(), listed };
        let kept: HashSet<&str> = named.iter().map(|(name, ..)| name.as_str()).collect();
        self.models.retain(|name, m| m.source == ModelSource::Custom || kept.contains(name.as_str()));
        for (name, f, id) in named {
            let display = f.display_name.as_deref().map(|d| d.chars().take(DISPLAY_NAME_MOST).collect::<String>()).filter(|d| !d.trim().is_empty());
            let fresh = found_entry(f, &id, display.clone(), format);
            match self.models.get_mut(&name) {
                Some(m) if m.source == ModelSource::Custom && !m.learned_hidden && !subscription => {
                    // A provider's model named by hand stays the member's:
                    // named by hand, on or off as it was, under its id. It
                    // takes its name for people where it has none, and what
                    // the provider says it can do where no member set that.
                    if m.display_name.is_none() {
                        m.display_name = display;
                    }
                    if !fresh.efforts.is_empty() || fresh.no_efforts {
                        m.efforts = fresh.efforts.clone();
                        m.no_efforts = fresh.no_efforts;
                    }
                    if !fresh.speeds.is_empty() {
                        m.speeds = fresh.speeds.clone();
                    }
                    if !m.caps_set {
                        m.caps = fresh.caps;
                        m.tier = fresh.tier;
                        m.small_by_provider = fresh.small_by_provider;
                        m.reasoning_known = fresh.reasoning_known;
                        m.vision_known = fresh.vision_known;
                        m.pdf_known = fresh.pdf_known;
                        m.audio_known = fresh.audio_known;
                        m.video_known = fresh.video_known;
                        m.tools_known = fresh.tools_known;
                    }
                }
                Some(m) => {
                    // One kept only for its refusal is listed from now,
                    // never named by hand: no member named it.
                    m.learned_hidden = false;
                    m.source = ModelSource::Discovered;
                    m.id = id;
                    m.display_name = display.or(m.display_name.take());
                    // The provider's word on its efforts, as it says it now.
                    m.efforts = fresh.efforts.clone();
                    m.no_efforts = fresh.no_efforts;
                    m.speeds = fresh.speeds.clone();
                    if !m.caps_set {
                        m.caps = fresh.caps;
                        m.tier = fresh.tier;
                        m.small_by_provider = fresh.small_by_provider;
                        m.reasoning_known = fresh.reasoning_known;
                        m.vision_known = fresh.vision_known;
                        m.pdf_known = fresh.pdf_known;
                        m.audio_known = fresh.audio_known;
                        m.video_known = fresh.video_known;
                        m.tools_known = fresh.tools_known;
                    }
                }
                None => {
                    let mut fresh = fresh;
                    fresh.enabled = subscription;
                    self.models.insert(name, fresh);
                }
            }
        }
        self.named_apart();
        stats
    }

    /// A discovered model's display name that would show it like another
    /// model is dropped, so it shows its own name: one that is another
    /// model's name or id, or that another model shows too (trimmed, case
    /// aside). So a name kept from an earlier look (Meta naming
    /// `muse-wonder-full-1.0-contributor` `muse-wonder-1.0-contributor`)
    /// goes once the provider no longer says it. A member's name (a model
    /// named by hand) is never dropped.
    fn named_apart(&mut self) {
        let fold = |s: &str| s.trim().to_lowercase();
        let shown = |m: &CatalogModel| m.display_name.as_deref().map(fold).filter(|d| !d.is_empty());
        // How many models each name, id and display name is of: one that is
        // two of these for the same model counts once.
        let mut of: HashMap<String, usize> = HashMap::with_capacity(self.models.len() * 2);
        for (name, m) in &self.models {
            let name = fold(name);
            let id = Some(fold(&m.id)).filter(|id| *id != name);
            let display = shown(m).filter(|d| *d != name && Some(d) != id.as_ref());
            for said in [Some(name), id, display].into_iter().flatten() {
                *of.entry(said).or_default() += 1;
            }
        }
        for model in self.models.values_mut().filter(|m| m.source == ModelSource::Discovered) {
            // One of them is this model's own.
            if shown(model).is_some_and(|d| of.get(&d).is_some_and(|n| *n > 1)) {
                model.display_name = None;
            }
        }
    }
}

fn entry(id: &str, source: ModelSource, enabled: bool, display_name: Option<String>, format: &str) -> CatalogModel {
    let (caps, tier) = default_caps(format, id);
    CatalogModel { id: id.to_owned(), source, enabled, display_name, caps, tier, caps_set: false, small_by_provider: false, reasoning_known: false, vision_known: false, pdf_known: false, audio_known: false, video_known: false, tools_known: false, refused: None, learned_hidden: false, efforts: Vec::new(), no_efforts: false, speeds: Vec::new(), refused_off: false }
}

fn found_entry(f: &FoundModel, id: &str, display_name: Option<String>, format: &str) -> CatalogModel {
    let mut m = entry(id, ModelSource::Discovered, true, display_name, format);
    m.no_efforts = f.no_efforts;
    if !f.no_efforts {
        m.efforts = crate::api::known_efforts(f.efforts.iter().map(String::as_str));
    }
    m.speeds = crate::api::known_speeds(f.speeds.iter().map(String::as_str));
    if let Some(on) = f.supports_tools {
        m.caps.supports_tools = on;
        m.tools_known = true;
    }
    if let Some(on) = f.supports_reasoning {
        m.caps.supports_reasoning = on;
        m.reasoning_known = true;
    }
    if let Some(on) = f.supports_vision {
        m.caps.supports_vision = on;
        m.vision_known = true;
    }
    if let Some(on) = f.supports_pdf {
        m.caps.supports_pdf = on;
        m.pdf_known = true;
    }
    if let Some(on) = f.supports_audio {
        m.caps.supports_audio = on;
        m.audio_known = true;
    }
    if let Some(on) = f.supports_video {
        m.caps.supports_video = on;
        m.video_known = true;
    }
    if let Some(window) = f.context_window.filter(|w| *w > 0 && *w <= CONTEXT_WINDOW_MOST) {
        m.caps.context_window = Some(window);
    }
    if let Some(most) = f.max_output_tokens.filter(|w| *w > 0 && *w <= CONTEXT_WINDOW_MOST) {
        m.caps.max_output_tokens = Some(most);
    }
    // The provider's word over the name's; never an image-only model.
    if let Some(small) = f.small_fast {
        let small = small && !image_only(id);
        m.caps.is_small_fast = small;
        m.small_by_provider = small;
        if small {
            m.tier = ModelTier::Small;
        } else if m.tier == ModelTier::Small {
            m.tier = ModelTier::Standard;
        }
    }
    m
}

fn image_only(id: &str) -> bool {
    words(id).iter().any(|w| w == "image" || w == "imagen")
}

/// How much a model's name says it is its family's small, fast model,
/// most first; None: it does not.
/// - Gemini / Antigravity: Hydrogen, then Argon, then Flash-Lite, then Flash.
/// - Claude: Haiku.
/// - Codex / OpenAI: Luna, mini, spark, nano.
/// - Others: small, lite, instant, tiny.
pub fn small_rank(id: &str) -> Option<u8> {
    if image_only(id) {
        return None;
    }
    let words = words(id);
    let has = |w: &str| words.iter().any(|x| x == w);
    if has("hydrogen") || has("haiku") || has("luna") || has("mini") || has("spark") || has("nano") {
        Some(0)
    } else if has("argon") {
        Some(1)
    } else if has("flash") && has("lite") {
        Some(2)
    } else if has("flash") {
        Some(3)
    } else if has("small") || has("lite") || has("instant") || has("tiny") {
        Some(4)
    } else {
        None
    }
}

/// The words of an id: `gpt-5.1-codex-mini` is `gpt`, `5`, `1`, `codex`,
/// `mini`. Matched whole, so `gemini` is not `mini`.
pub(crate) fn words(id: &str) -> Vec<String> {
    id.to_ascii_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_owned).collect()
}

/// How big a model is, by its id.
pub fn tier_of(id: &str) -> ModelTier {
    let words = words(id);
    let has = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()));
    if small_rank(id).is_some() {
        ModelTier::Small
    } else if has(&["opus", "pro", "ultra", "mythos", "fable", "max", "large"]) {
        ModelTier::Large
    } else {
        ModelTier::Standard
    }
}

/// Muse's own families (Spark, Wonder and Ember), by a piece of their id:
/// they think before answering, and their efforts are Muse Code's ladder,
/// `low` to `max` ([`family_efforts`]), not the other labs' `low` to `high`.
const MUSE_FAMILIES: &[&str] = &["muse-spark", "muse-wonder", "muse-ember"];

/// Open-weight and other labs' families that think before answering, by a
/// piece of their id: `ergo`, DeepSeek V3.1/V3.2 and V4, Ling 3, Kimi K3,
/// Qwen 3 and 4, GLM-4.5 to 4.7 and GLM-5, Grok 4, and Muse's
/// ([`MUSE_FAMILIES`], whose efforts are read before these), and a
/// router's prefix before any of them.
const MODERN_REASONING: &[&str] = &["ergo", "deepseek-v4", "ling-3", "kimi-k3", "qwen4", "qwen-4", "glm-5", "deepseek-v3.1", "deepseek-v3.2", "glm-4.5", "glm-4.6", "glm-4.7", "qwen3", "muse-spark", "muse-wonder", "muse-ember", "grok-4"];

/// Other labs' families that see pictures, by a piece of their id: Kimi
/// K2.5 and K3, Muse Spark, Wonder and Ember, GLM's `v` models, Grok 4 (and a router's
/// prefix before any of them). DeepSeek, GLM-5 and Kimi K2 read text alone.
const MODERN_VISION: &[&str] = &["kimi-k2.5", "kimi-k2-5", "kimi-k3", "muse-spark", "muse-wonder", "muse-ember", "glm-4.5v", "glm-4.6v", "glm-5v", "grok-4"];

/// Whether a model is known not to think before answering: one that is no
/// chat model, or an older family that never offered it (GPT-3.5, GPT-4,
/// GPT-4o, GPT-4.1, a GPT-5 `-chat` model, Claude 2 and Instant, Claude 3
/// but 3.7, Gemini 1 and 2.0). A model of no known family is not: what it
/// does is not known.
pub fn known_non_reasoning(id: &str) -> bool {
    let lower = id.trim().to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or_default();
    let has = |words: &[&str]| words.iter().any(|w| bare.contains(w));
    if not_chat(bare) {
        return true;
    }
    // Said in its name: `grok-4-fast-non-reasoning`.
    if bare.contains("non-reasoning") || bare.contains("non_reasoning") || bare.contains("nonreasoning") {
        return true;
    }
    if bare.contains("thinking") || bare.contains("reason") {
        return false;
    }
    // Qwen 3's coder and instruct models are its non-thinking ones.
    if bare.contains("qwen3") && (bare.contains("coder") || bare.contains("instruct")) {
        return true;
    }
    let gpt5_chat = (bare.contains("gpt-5") || bare.contains("gpt-6")) && words(bare).iter().any(|w| w == "chat");
    let claude3 = (bare.contains("claude-3-") || bare.contains("claude-3.")) && !bare.contains("claude-3-7") && !bare.contains("claude-3.7");
    has(&["gpt-3.5", "gpt-4-", "gpt-4o", "gpt-4.1", "claude-2", "claude-instant", "gemini-1.", "gemini-2.0", "gemini-pro-vision"]) || bare == "gpt-4" || gpt5_chat || claude3
}

/// Whether an id names a model that is no chat model: embeddings, speech,
/// pictures, moderation, reranking.
pub fn not_chat(id: &str) -> bool {
    let lower = id.to_ascii_lowercase();
    ["embed", "tts", "whisper", "transcribe", "dall-e", "moderation", "image", "imagen", "rerank", "audio"].iter().any(|w| lower.contains(w))
}

/// What a model can do and how big it is, as its id and format suggest:
/// a member's or provider's word over this always wins.
///
/// Older families whose output is capped below what a harness asks by
/// default carry their ceilings here, so a provider that lists no limits
/// is never asked for more than it writes: GPT-4o and GPT-5/6 `-chat`
/// 128K/16K, GPT-4.1 1M/32K, GPT-3.5 and GPT-4 4K out, Claude 3.5 200K/8K,
/// other Claude 3 200K/4K, Claude 2 and Instant 4K out, Gemini 1 and 2.0
/// 1M/8K. Modern families carry their window only; a family not known
/// here carries neither, so the provider's, a member's or the harness's
/// own limits apply.
pub fn default_caps(_format: &str, id: &str) -> (ModelCaps, ModelTier) {
    let lower = id.to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or_default();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let ws = words(id);
    let word = |list: &[&str]| ws.iter().any(|w| list.contains(&w.as_str()));
    let tier = tier_of(id);
    let not_chat = not_chat(&lower);
    // The account's format (`_format`) never makes a model Claude:
    // OpenRouter and other routers serve DeepSeek, Kimi or GLM over the
    // `messages` wire.
    let claude = lower.contains("claude");
    let gemini = lower.contains("gemini");
    let old = has(&["gpt-3.5", "gpt-4-", "claude-2", "claude-instant", "gemini-1.0", "gemini-pro-vision"]);
    let gpt_chat = has(&["gpt-5", "gpt-6"]) && word(&["chat"]);
    let claude35 = has(&["claude-3-5", "claude-3.5"]);
    let claude3_capped = has(&["claude-3-", "claude-3."]) && !has(&["claude-3-7", "claude-3.7"]) && !claude35;
    let (context_window, max_output_tokens) = if not_chat {
        (None, None)
    } else if gpt_chat || has(&["gpt-4o"]) {
        (Some(128_000), Some(16_384))
    } else if has(&["gpt-4.1"]) {
        (Some(1_000_000), Some(32_768))
    } else if has(&["gpt-3.5", "gpt-4-"]) || bare == "gpt-4" {
        (None, Some(4_096))
    } else if claude35 {
        (Some(200_000), Some(8_192))
    } else if claude3_capped {
        (Some(200_000), Some(4_096))
    } else if has(&["claude-2", "claude-instant"]) {
        (None, Some(4_096))
    } else if has(&["gemini-1.", "gemini-2.0"]) {
        (Some(1_000_000), Some(8_192))
    } else if gemini {
        (Some(1_000_000), None)
    } else if claude {
        (Some(claude_context_window(id)), None)
    } else if has(&["gpt-5", "gpt-6", "codex"]) {
        (Some(400_000), None)
    } else {
        (None, None)
    };
    let caps = ModelCaps {
        supports_tools: !not_chat && !lower.contains("gpt-oss-20b"),
        // An older family known not to think never does, though its name
        // has `sonnet`, `opus`, `pro` or `gpt-5` in it.
        supports_reasoning: !not_chat
            && !old
            && !known_non_reasoning(id)
            && (has(&["opus", "sonnet", "thinking", "reason", "fable", "mythos", "codex", "-r1", "qwq", "gpt-5", "gpt-6", "gpt-oss", "gemini-2.5", "gemini-3", "gemini-4", "deepseek-r"])
                || has(MODERN_REASONING)
                // A Gemini model by its codename alone (`gemini-helium-high`).
                || (gemini && gemini_efforts(split_effort(bare.split('(').next().unwrap_or(bare)).0).is_some())
                || word(&["pro", "o1", "o3", "o4", "r1"])
                || (claude && has(&["haiku-4", "haiku-5", "haiku-6"]))),
        supports_vision: !not_chat
            && !old
            && (claude
                || gemini
                || has(&["gpt-4o", "gpt-4.1", "gpt-5", "gpt-6", "codex", "vision", "-vl", "pixtral", "llama-4"])
                || has(MODERN_VISION)
                // o3 and o4-mini see; o3-mini reads text alone.
                || (word(&["o3", "o4"]) && !(word(&["o3"]) && word(&["mini"])))),
        // PDFs, audio and video are never guessed from an id: only a
        // provider's or a member's word turns them on.
        supports_pdf: false,
        supports_audio: false,
        supports_video: false,
        context_window,
        max_output_tokens,
        is_small_fast: tier == ModelTier::Small && !not_chat,
    };
    (caps, tier)
}

/// A Claude model's context window by its version: 1M from Claude 4.6 on
/// (and every 5.x), 200k before (3.x, 4, 4.1, 4.5) or where the id names
/// no version. A date (`claude-sonnet-4-20250514`) is not a minor version.
/// An id that asks for the 1M window (`[1m]`) has it.
fn claude_context_window(id: &str) -> u64 {
    // Claude Code's name for a model's 1M window: `claude-sonnet-4-5[1m]`.
    if id.to_ascii_lowercase().ends_with("[1m]") {
        return 1_000_000;
    }
    let numbers: Vec<u64> = version_key(id).into_iter().filter(|n| *n < 1000).collect();
    match numbers.as_slice() {
        [major, ..] if *major >= 5 => 1_000_000,
        [4, minor, ..] if *minor >= 6 => 1_000_000,
        _ => 200_000,
    }
}

/// What a gateway tells a harness about one model it lists on
/// `GET /v1/models`: only what is known, each field left out where it is
/// not (a model of no known family is never said not to reason).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GatewayModelCaps {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_reasoning: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_vision: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_tools: Option<bool>,
    /// Whether it reads PDFs, hears audio, watches video natively: only
    /// where a provider, pill-router or a member said so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_pdf: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_audio: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_video: Option<bool>,
}

impl GatewayModelCaps {
    /// Nothing known.
    pub fn is_empty(&self) -> bool {
        *self == GatewayModelCaps::default()
    }

    /// Each field not known here taken from `other`; what is known here stays.
    pub fn fill_missing(&mut self, other: &GatewayModelCaps) {
        self.context_window = self.context_window.or(other.context_window);
        self.max_output_tokens = self.max_output_tokens.or(other.max_output_tokens);
        self.supports_reasoning = self.supports_reasoning.or(other.supports_reasoning);
        self.supports_vision = self.supports_vision.or(other.supports_vision);
        self.supports_tools = self.supports_tools.or(other.supports_tools);
        self.supports_pdf = self.supports_pdf.or(other.supports_pdf);
        self.supports_audio = self.supports_audio.or(other.supports_audio);
        self.supports_video = self.supports_video.or(other.supports_video);
    }

    /// The input modalities it takes, in canonical order (`text` first),
    /// where whether it sees is known; None where it is not, whatever is
    /// known of its media: a list is read as all it takes, so one without
    /// `image` would say it does not see (Pi takes it so), which no one said.
    pub fn input_modalities(&self) -> Option<Vec<&'static str>> {
        let sees = self.supports_vision?;
        let mut out = vec!["text"];
        for (on, name) in [(sees, "image"), (self.supports_pdf == Some(true), "pdf"), (self.supports_audio == Some(true), "audio"), (self.supports_video == Some(true), "video")] {
            if on {
                out.push(name);
            }
        }
        Some(out)
    }
}

/// Whether a harness's models come from its subscription, or are named by
/// hand: Claude Code, Codex, Antigravity and Muse Code list their own;
/// OpenCode, Pi and any other run whatever they are given.
pub fn harness_model_source(harness: &str) -> ModelSource {
    match harness.trim().to_ascii_lowercase().as_str() {
        "claude-code" | "claude" | "codex" | "antigravity" | "gemini" => ModelSource::Discovered,
        // Muse Code's Meta sign-in: its models are Meta's list
        // (`/muse-code/models`), asked for by the hub with the minted key.
        "muse" | "muse-code" => ModelSource::Discovered,
        // Codex Security by any name: its models are its ChatGPT sign-in's.
        _ if crate::api::is_codex_security(harness) => ModelSource::Discovered,
        _ => ModelSource::Custom,
    }
}

/// Whether a provider's accounts list their own models (a subscription the
/// hub signs in to) or have them named by hand (an API provider).
pub fn provider_model_source(provider: &str) -> ModelSource {
    match provider.trim().to_ascii_lowercase().as_str() {
        "claude" | "anthropic" | "codex" | "openai" | "chatgpt" | "google-antigravity" | "antigravity" => ModelSource::Discovered,
        // OpenCode's console sign-in: its models are its console's config
        // over models.dev's catalog, asked for by the hub.
        "opencode" | "opencode-go" | "opencode-zen" => ModelSource::Discovered,
        // Muse Code's Meta sign-in: Meta's list, asked for by the hub.
        "muse" | "muse-code" | "meta" => ModelSource::Discovered,
        _ => ModelSource::Custom,
    }
}

/// The numbers in an id, for telling a newer model from an older one:
/// `claude-haiku-4-5` is `[4, 5]`, newer than `claude-3-5-haiku`'s `[3, 5]`.
pub fn version_key(id: &str) -> Vec<u64> {
    id.split(|c: char| !c.is_ascii_digit()).filter(|p| !p.is_empty()).filter_map(|p| p.parse().ok()).take(6).collect()
}

// ------------------------------------------- the small model, by a map

/// Claude's small model (Claude Code, an Anthropic account).
pub const CLAUDE_SMALL_MODEL: &str = "claude-haiku-5-5";
/// Codex's small model (Codex, an OpenAI account).
pub const CODEX_SMALL_MODEL: &str = "gpt-6-luna";
/// Gemini's and Antigravity's small model, as their harnesses list it.
pub const GEMINI_SMALL_MODEL: &str = "gemini-4-hydrogen";

/// The small model Naming and Memory run on, for each family of
/// subscription: an explicit, maintained map, never guessed from names.
/// A family with none of these on, and every other harness or provider,
/// falls back to the workspace's default model.
///
/// This is the one map: `settings::SMALL_MODELS` (by harness) and
/// `settings::small_model_of` read it through [`harness_family`], and
/// every runtime that names threads or writes Memory's answers picks its
/// model through `settings::system_job_model`, which reads it too.
pub const SMALL_MODEL_MAP: &[(&str, &str)] = &[("claude", CLAUDE_SMALL_MODEL), ("codex", CODEX_SMALL_MODEL), ("gemini", GEMINI_SMALL_MODEL)];

/// The effort a thread's name is made at.
pub const NAMING_EFFORT: &str = "low";
/// The effort memory (Recall) runs at: a summary of evidence already
/// found wants no long thinking, and at the highest effort the answer
/// routinely took longer than Memory waits for it. On a model that does
/// not offer it, the least it offers above it, else the most below.
pub const MEMORY_EFFORT: &str = "medium";
/// Efforts, least first: the one order every pick of a system job's effort
/// reads.
/// `ultra` and `persistent` (gpt-6.3-astra and newer Codex models) are the
/// top of it.
pub const EFFORT_ORDER: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

/// The effort Naming or Memory runs at on a model offering `offered`
/// (empty: not known). Naming: `low`, or the least the model offers above
/// it, else the most it offers below. Memory: the same around
/// [`MEMORY_EFFORT`] (`medium`). A model that lists
/// efforts but none of known names gets none: an effort it does not
/// advertise is never sent. The one rule `settings::job_effort` and
/// [`auto_model`] both follow.
pub fn use_effort(for_use: AutoUse, offered: &[String]) -> Option<String> {
    let mut known: Vec<(usize, &String)> = offered.iter().filter_map(|e| effort_rank(e).map(|r| (r, e))).collect();
    known.sort_by_key(|(r, _)| *r);
    if known.is_empty() && !offered.is_empty() {
        return None;
    }
    let want = match for_use {
        AutoUse::Naming => NAMING_EFFORT,
        AutoUse::Memory => MEMORY_EFFORT,
    };
    if known.is_empty() || known.iter().any(|(_, e)| e.eq_ignore_ascii_case(want)) {
        return Some(want.to_owned());
    }
    let floor = effort_rank(want).unwrap_or(0);
    known.iter().find(|(r, _)| *r >= floor).or(known.last()).map(|(_, e)| (*e).clone())
}

/// Of ranked efforts (`(rank, ..)`), the one a use runs at: its own, else
/// the least above it, else the most below.
fn nearest_rank<T>(for_use: AutoUse, ranked: impl Iterator<Item = (usize, T)>) -> Option<(usize, T)> {
    let want = effort_rank(match for_use {
        AutoUse::Naming => NAMING_EFFORT,
        AutoUse::Memory => MEMORY_EFFORT,
    })
    .unwrap_or(0);
    ranked.min_by_key(|(r, _)| if *r >= want { (0, *r) } else { (1, usize::MAX - *r) })
}

/// What the small model is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutoUse {
    /// Naming threads: at [`NAMING_EFFORT`].
    Naming,
    /// Memory (Recall): at [`MEMORY_EFFORT`].
    Memory,
}

/// Where an auto-selected model came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutoSource {
    /// [`SMALL_MODEL_MAP`], served by a subscription now.
    Map,
    /// The workspace's default model.
    Default,
}

/// The model Naming or Memory runs on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AutoModel {
    #[serde(rename = "use")]
    pub for_use: AutoUse,
    pub source: AutoSource,
    /// The family it is for (`claude`, `codex`, `gemini`); None: the
    /// fallback for every other.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    /// The account that serves it (the map's); None for the default model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// The workspace's name for it: what a thread or memory run names.
    pub model: String,
    /// Its name at the provider, where known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The effort it runs at: `low` for naming, `medium` for memory, or
    /// the nearest the model offers (the least above, else the most below).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The harness, for the default model where it names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
}

/// A subscription provider's family, for the map: None for any other.
pub fn provider_family(provider: &str) -> Option<&'static str> {
    match provider.trim().to_ascii_lowercase().as_str() {
        "claude" | "anthropic" => Some("claude"),
        "codex" | "openai" | "chatgpt" => Some("codex"),
        "google-antigravity" | "antigravity" | "gemini" => Some("gemini"),
        _ => None,
    }
}

/// A harness's family, for the map: None for one that is no provider's
/// (OpenCode, Pi), which falls back to the default model.
pub fn harness_family(harness: &str) -> Option<&'static str> {
    match harness.trim().to_ascii_lowercase().as_str() {
        "claude-code" | "claude" => Some("claude"),
        "codex" => Some("codex"),
        "antigravity" | "gemini" => Some("gemini"),
        _ => None,
    }
}

// ------------------------------------------- which harness runs a family

/// A model family whose maker ships a harness of its own, and that
/// harness, by every id it goes by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VendorFamily {
    /// The family, as [`model_family`] names it.
    pub family: &'static str,
    /// Its maker's harness, by its ids ([`crate::api::harness_id`]).
    pub harnesses: &'static [&'static str],
}

/// The families made by a maker that ships its own harness: Claude (Claude
/// Code), OpenAI's GPT and Codex models (Codex), Gemini (Antigravity) and
/// Muse (Muse Code). A model of one runs in its maker's harness and in a
/// harness of no maker's (OpenCode, Pi, one a member added), never in
/// another maker's: [`crate::api::runs_family`]. A model of any other
/// family (GLM, Kimi, DeepSeek, open weights, one a router names) runs in
/// any harness its provider serves.
pub const VENDOR_FAMILIES: &[VendorFamily] = &[
    VendorFamily { family: "claude", harnesses: &["claude-code"] },
    VendorFamily { family: "codex", harnesses: &["codex"] },
    VendorFamily { family: "gemini", harnesses: &["antigravity"] },
    VendorFamily { family: "muse", harnesses: &["muse"] },
];

/// The maker's family of a model, from its id or name: `claude`, `codex`
/// (GPT, the `o` series, Codex), `gemini` or `muse`, as [`VENDOR_FAMILIES`]
/// names them; None for any other (GLM, Kimi, DeepSeek, Gemma, `gpt-oss`, a
/// name of a router's own). Its words are read whole, wherever they are
/// (`google/gemini-3.1-pro` is Gemini by the word `gemini`); a router's
/// `anthropic/` or `openai/` prefix names the family on its own, so
/// `anthropic/house-large` is Claude. The cases both this and the client's
/// `modelFamily` are held to are in `model_families.json`.
pub fn model_family(id: &str) -> Option<&'static str> {
    let lower = id.trim().to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or_default();
    let prefix = lower.rsplit_once('/').map(|(p, _)| p).unwrap_or_default();
    let ws = words(&lower);
    let has = |w: &str| ws.iter().any(|x| x == w);
    let open_weights = has("oss");
    if has("claude") || ["opus", "sonnet", "haiku", "fable"].iter().any(|f| bare.starts_with(f)) || prefix.ends_with("anthropic") {
        return Some("claude");
    }
    if has("gemini") {
        return Some("gemini");
    }
    if has("muse") {
        return Some("muse");
    }
    // `o1`, `o3-mini`, `o4-mini-high`: OpenAI's reasoning models.
    let o_series = bare.strip_prefix('o').is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()) && rest.split(|c: char| !c.is_ascii_alphanumeric()).next().is_some_and(|n| n.chars().all(|c| c.is_ascii_digit())));
    if !open_weights && (has("gpt") || has("chatgpt") || has("codex") || o_series || prefix.ends_with("openai")) {
        return Some("codex");
    }
    None
}

/// The family whose maker's harness `harness` is (an id as
/// [`crate::api::harness_id`] gives it); None for a harness of no maker's.
pub fn vendor_of_harness(harness_id: &str) -> Option<&'static str> {
    VENDOR_FAMILIES.iter().find(|v| v.harnesses.contains(&harness_id)).map(|v| v.family)
}

/// The small model mapped for a harness: its family's, none for a harness
/// of no provider's (OpenCode, Pi), which uses the workspace's default.
pub fn harness_small_model(harness: &str) -> Option<&'static str> {
    harness_family(harness).and_then(mapped_small_model)
}

/// The small model mapped for a family.
pub fn mapped_small_model(family: &str) -> Option<&'static str> {
    SMALL_MODEL_MAP.iter().find(|(f, _)| *f == family).map(|(_, m)| *m)
}

/// The efforts a model of an API provider offers by its family and
/// version, from its id there: Claude 5 and later `low` to `max`, Claude 4
/// `low` to `high`, Claude 3 none; GPT-6, GPT-5.2 and later and
/// `gpt-5.1-codex-max` `low` to `xhigh` (GPT-6.3, `gpt-6.3-codex-max` too,
/// `low` to `persistent`), the rest of GPT-5 and Codex models
/// (`gpt-5`, `gpt-5-mini`, `gpt-5-codex`, `codex-mini-latest`) `low` to
/// `high`; Muse Spark, Wonder and Ember ([`MUSE_FAMILIES`]) Muse Code's
/// ladder, `low` to `max`; other labs' thinking families
/// ([`MODERN_REASONING`]: Kimi K3, GLM-5, DeepSeek V4, Qwen 4, Grok 4, ...)
/// `low` to `high`; none for either where the name says it does not think;
/// none for any other, and none for an id that already names its
/// effort (`gemini-4-neon-high`, `gpt-6-sol(high)`). A router's prefix
/// (`anthropic/claude-opus-5.5`, `router/...`) is read past.
pub fn family_efforts(id: &str) -> Vec<String> {
    const CLAUDE: &[&str] = &["low", "medium", "high", "xhigh", "max"];
    const CLAUDE_4: &[&str] = &["low", "medium", "high"];
    const GPT: &[&str] = &["low", "medium", "high", "xhigh"];
    const GPT_5: &[&str] = &["low", "medium", "high"];
    const GPT_ASTRA: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
    const MODERN: &[&str] = &["low", "medium", "high"];
    // Muse Spark, Wonder and Ember: Muse Code's own ladder, the one its
    // older hosts imply where a model reports none (the node's
    // `harness_models::FALLBACK_TIERS`).
    const MUSE: &[&str] = &["low", "medium", "high", "xhigh", "max"];
    let lower = id.trim().to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or_default();
    let numbers = version_key(bare);
    let family: &[&str] = if bare.contains("claude") || ["opus", "sonnet", "haiku", "fable"].iter().any(|f| bare.starts_with(f)) {
        match numbers.first() {
            Some(major) if *major >= 5 => CLAUDE,
            Some(4) => CLAUDE_4,
            Some(_) => &[],
            None => CLAUDE,
        }
    } else if bare.starts_with("gpt-6.3") {
        GPT_ASTRA
    } else if bare.starts_with("gpt-6") || bare.starts_with("gpt-7") {
        GPT
    } else if bare.starts_with("gpt-5") {
        // `gpt-5.N`: the minor after the dot, where there is one.
        let minor = bare.strip_prefix("gpt-5.").and_then(|rest| rest.split(|c: char| !c.is_ascii_digit()).next()).and_then(|n| n.parse::<u64>().ok());
        if minor.is_some_and(|minor| minor >= 2) || bare.contains("codex-max") {
            GPT
        } else {
            GPT_5
        }
    } else if bare.contains("codex") {
        if bare.contains("codex-max") { GPT } else { GPT_5 }
    } else if MUSE_FAMILIES.iter().any(|w| bare.contains(w)) {
        // Before the other labs' thinking families (which name Muse's too):
        // Muse Code runs its models up to `max`.
        if known_non_reasoning(bare) { &[] } else { MUSE }
    } else if MODERN_REASONING.iter().any(|w| bare.contains(w)) {
        // Another lab's family that thinks: `low` to `high`, where its
        // name does not say it never does (`grok-4-fast-non-reasoning`).
        if known_non_reasoning(bare) { &[] } else { MODERN }
    } else if let Some(ladder) = gemini_efforts(bare) {
        // Gemini by its base name alone: a slug that names its effort
        // (`gemini-4-neon-high`) is no base name, and offers none.
        return ladder.iter().map(|e| (*e).to_owned()).collect();
    } else {
        &[]
    };
    // An effort of its family's (or `none`, `minimal`) at its end, or one
    // in brackets: the id is one effort of the model already. `-max` on a
    // GPT id (`gpt-5.1-codex-max`) is its name, not an effort.
    // `-codex-max` is a model's name wherever it ends one
    // (`gpt-6.3-codex-max`), though `max` is an effort of the family.
    let names_effort = bare.ends_with(')') && bare.contains('(')
        || !bare.ends_with("-codex-max")
            && family.iter().chain(&["none", "minimal"]).any(|effort| bare.strip_suffix(effort).is_some_and(|rest| rest.ends_with('-') || rest.ends_with('_') || rest.ends_with(':')));
    if names_effort {
        return Vec::new();
    }
    family.iter().map(|e| (*e).to_owned()).collect()
}

/// The efforts a Gemini model offers by its base name, the one with no
/// effort after it (`gemini-4-neon`, not `gemini-4-neon-high`): Antigravity
/// runs each effort as the base name with `-<effort>` after it. Helium
/// goes by `gemini-helium` there (Antigravity's own picker says
/// `gemini-4-helium`). A Gemini model released after this table, named
/// as Gemini 4 and later name theirs (`gemini-5-xenon`, `gemini-lithium`),
/// offers `low` to `high`, which every Gemini 4 model runs at, and never
/// `xhigh`, which some do not ([`gemini_codename`]). None for any other
/// name.
pub fn gemini_efforts(bare: &str) -> Option<&'static [&'static str]> {
    const FOUR: &[&str] = &["low", "medium", "high", "xhigh"];
    const THREE: &[&str] = &["low", "medium", "high"];
    const PRO: &[&str] = &["low", "high"];
    let bare = bare.trim().to_ascii_lowercase();
    match bare.as_str() {
        "gemini-4-neon" | "gemini-4-hydrogen" | "gemini-helium" | "gemini-4-helium" => Some(FOUR),
        "gemini-4-carbon" | "gemini-4-argon" | "gemini-3.8-flash" | "gemini-3.7-flash" | "gemini-3.6-flash" => Some(THREE),
        "gemini-3.1-pro" => Some(PRO),
        other if gemini_codename(other) => Some(THREE),
        _ => None,
    }
}

/// Whether a lowercase name is a Gemini model's base name as Gemini 4 and
/// later name theirs: one codename word after `gemini-`, with a major
/// version of 4 or more before it or none (`gemini-5-xenon`,
/// `gemini-lithium`). A word that names a line, a modality or an effort
/// is no codename (`gemini-pro`, `gemini-4-image`, `gemini-high`), nor is
/// a name with more after the word (`gemini-4-neon-high`,
/// `gemini-pro-agent`) or a dotted version (`gemini-3.9-flash`).
fn gemini_codename(name: &str) -> bool {
    // Never a codename, versioned or not: a line's, a modality's or a
    // tool's name, or an older non-codename id (`gemini-experimental`,
    // `gemini-thinking`, `gemini-diffusion`, `gemini-cli`).
    const NEVER: &[&str] = &["pro", "lite", "ultra", "nano", "exp", "experimental", "thinking", "diffusion", "cli", "agent", "latest", "preview", "image", "imagen", "embedding", "tts", "live", "audio", "vision", "veo", "robotics"];
    let Some(rest) = name.strip_prefix("gemini-") else { return false };
    let word = match rest.split_once('-') {
        Some((major, word)) if !major.is_empty() && major.bytes().all(|b| b.is_ascii_digit()) => match major.parse::<u32>() {
            Ok(major) if major >= 4 => word,
            _ => return false,
        },
        Some(_) => return false,
        // With no version, `flash` is an older alias (`gemini-flash`).
        None if rest == "flash" => return false,
        None => rest,
    };
    word.len() >= 3 && word.bytes().all(|b| b.is_ascii_lowercase()) && !NEVER.contains(&word) && effort_rank(word).is_none() && !not_chat(word)
}

/// A slug's base name and the effort after it (`gemini-4-neon-high` is
/// `gemini-4-neon` at `high`); a name with no known effort after its last
/// dash is its own base.
pub fn split_effort(name: &str) -> (&str, Option<&str>) {
    if let Some((base, effort)) = name.rsplit_once('-') {
        if !base.is_empty() && effort_rank(effort).is_some() {
            return (base, Some(effort));
        }
    }
    (name, None)
}

/// Where an effort is in [`EFFORT_ORDER`]; none for one of no known name.
pub fn effort_rank(effort: &str) -> Option<usize> {
    EFFORT_ORDER.iter().position(|e| e.eq_ignore_ascii_case(effort.trim()))
}

/// Inference speeds (service tiers), slowest first: pill-router's
/// `/v1/capabilities` order. `standard` is every model's own speed and the
/// one every pick runs at unless a member chose another: no default, role,
/// fallback, routine or system job ever asks a faster one of itself.
pub const SPEED_ORDER: &[&str] = &["flex", "standard", "fast", "ultrafast"];

/// The speed every model runs at when none is chosen.
pub const STANDARD_SPEED: &str = "standard";

/// A speed by its canonical name ([`SPEED_ORDER`]), from what a provider,
/// a harness or a member calls it: `default` is `standard` (Codex's and
/// OpenAI's `service_tier`), `priority` is `fast` (OpenAI's). None for a
/// word of no known speed.
pub fn normalize_speed(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "default" | "standard" => Some("standard"),
        "priority" | "fast" => Some("fast"),
        "ultrafast" => Some("ultrafast"),
        "flex" => Some("flex"),
        _ => None,
    }
}

/// Where a speed is in [`SPEED_ORDER`], by any name [`normalize_speed`]
/// reads; none for a word of no known speed.
pub fn speed_rank(speed: &str) -> Option<usize> {
    let speed = normalize_speed(speed)?;
    SPEED_ORDER.iter().position(|s| *s == speed)
}

/// The speeds a model a provider serves directly offers by its id, where
/// the provider's listing says nothing of them: Claude's fast mode on
/// Fable 5.2, Opus 5.5, Opus 4.8 and Opus 4.7 (`standard` and `fast`, as
/// zeron-harness's Claude Code catalog toggles `fastMode` on), for a direct
/// Anthropic account whose `/v1/models` omits `supportsFastMode`. Empty
/// for every other: not known, so nothing faster than `standard` is ever
/// asked of it. Never over pill-router's own word (`/v1/capabilities`).
/// A router's prefix, dots for dashes, a dated snapshot and a bracketed
/// suffix (`[1m]`) are read past.
pub fn family_speeds(id: &str) -> Vec<String> {
    const CLAUDE_FAST: &[&str] = &["claude-fable-5-2", "claude-opus-5-5", "claude-opus-4-8", "claude-opus-4-7"];
    let lower = id.trim().to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or_default();
    let bare = bare.split('[').next().unwrap_or_default().replace('.', "-");
    let bare = match bare.rsplit_once('-') {
        Some((base, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => base.to_owned(),
        _ => bare,
    };
    if CLAUDE_FAST.contains(&bare.as_str()) {
        vec!["standard".to_owned(), "fast".to_owned()]
    } else {
        Vec::new()
    }
}

/// The effort a slug or id names of `target`: `gemini-4-hydrogen-high`,
/// `gemini-4-hydrogen(high)`, `gemini-4-hydrogen-high(high)`. Some(None):
/// `target` itself, no effort named. None: another model.
fn variant_of(target: &str, text: &str) -> Option<Option<String>> {
    let text = text.trim().to_ascii_lowercase();
    let (base, paren) = match text.split_once('(') {
        Some((base, rest)) => (base.trim().to_owned(), Some(rest.trim_end_matches(')').trim().to_owned())),
        None => (text.clone(), None),
    };
    let paren = paren.filter(|e| effort_rank(e).is_some());
    if base == target {
        return Some(paren);
    }
    let suffix = base.strip_prefix(target)?.strip_prefix('-')?;
    effort_rank(suffix)?;
    Some(Some(paren.unwrap_or_else(|| suffix.to_owned())))
}

/// One subscription account as the map sees it.
pub struct AutoAccount<'a> {
    pub name: &'a str,
    pub provider: &'a str,
    /// Usable now (`ok` or `limited`), and not an API provider.
    pub usable: bool,
    pub catalog: &'a Catalog,
}

/// The model Naming or Memory runs on for `family` (None: a harness of no
/// provider's): the map's model where a usable subscription of that family
/// has it on, at its variant for the use where its efforts are split into
/// slugs; else the workspace's default model. `efforts` gives a model's
/// efforts by its workspace name (its `Model` row), where known.
pub fn auto_model(for_use: AutoUse, family: Option<&str>, accounts: &[AutoAccount<'_>], efforts: &dyn Fn(&str) -> Vec<String>, default: Option<&crate::rows::DefaultModel>) -> Option<AutoModel> {
    let pick_effort = |known: &[String]| -> Option<String> { use_effort(for_use, known) };
    if let Some(family) = family {
        if let Some(target) = mapped_small_model(family) {
            for account in accounts.iter().filter(|a| a.usable && provider_family(a.provider) == Some(family)) {
                // Each model on that is the target or one of its effort slugs.
                let mut variants: Vec<(&String, &CatalogModel, Option<String>)> = Vec::new();
                for (name, m) in account.catalog.models.iter().filter(|(_, m)| m.enabled) {
                    if let Some(effort) = variant_of(target, name).or_else(|| variant_of(target, &m.id)) {
                        variants.push((name, m, effort));
                    }
                }
                if variants.is_empty() {
                    continue;
                }
                let plain = variants.iter().find(|(_, _, e)| e.is_none());
                let split: Vec<_> = variants.iter().filter(|(_, _, e)| e.is_some()).collect();
                let chosen = match (for_use, plain) {
                    // The model itself, its efforts on its Model row: the effort for the use.
                    (_, Some((name, m, _))) if split.is_empty() => Some(((*name).clone(), m.id.clone(), pick_effort(&efforts(name)))),
                    _ => {
                        // Split into slugs: naming the `low` one, memory the
                        // `medium` one, else the nearest above, else below.
                        let ranked = split.iter().filter_map(|(n, m, e)| e.as_deref().and_then(effort_rank).map(|r| (r, (n, m, e.clone().unwrap_or_default()))));
                        let best = nearest_rank(for_use, ranked);
                        best.map(|(_, (n, m, e))| ((*n).clone(), m.id.clone(), Some(e))).or_else(|| plain.map(|(n, m, _)| ((*n).clone(), m.id.clone(), pick_effort(&efforts(n)))))
                    }
                };
                if let Some((model, id, effort)) = chosen {
                    return Some(AutoModel { for_use, source: AutoSource::Map, family: Some(family.to_owned()), account: Some(account.name.to_owned()), model, id: Some(id), effort, harness: None });
                }
            }
        }
    }
    let default = default?;
    let effort = pick_effort(&efforts(&default.model));
    Some(AutoModel { for_use, source: AutoSource::Default, family: family.map(str::to_owned), account: None, model: default.model.clone(), id: None, effort, harness: default.harness.clone() })
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_provider_refusing_the_turns_model_to_the_account_is_read_from_the_headline_alone() {
        let terra = ["gpt-6.1-terra", "gpt-6.1-terra-2026"];
        // As Codex says it: in a JSON error's detail, its message, or the line's own words.
        for said in [
            "unexpected status 400 Bad Request: {\"detail\":\"The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.\"}",
            "unexpected status 400 Bad Request: {\\\"detail\\\":\\\"The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.\\\"}",
            "{\"error\": {\"message\": \"The 'GPT-6.1-TERRA' model is NOT SUPPORTED when using Codex with a ChatGPT account.\"}}",
            "The `gpt-6.1-terra-2026` model is not supported when using Codex with a ChatGPT account.",
            "The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.\nI was halfway through the review.",
            "unexpected status 404: {\"error\":{\"code\": \"model_not_in_accessible_catalog\",\"message\":\"…\"}}",
        ] {
            assert!(refused_by_account(said, &terra), "{said}");
        }
        for not in [
            // Another model quoted, or none.
            "The 'gpt-x' model is not supported when using Codex with a ChatGPT account.",
            "The model is not supported when using Codex with a ChatGPT account.",
            "The '' model is not supported when using Codex with a ChatGPT account.",
            // A headline with an agent's text after it, quoting the model, on one line or the next.
            "Claude stopped: the model returned an error. The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.",
            "Codex stopped: the model returned an error. I saw: The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account",
            "Claude stopped: the model returned an error.\nThe 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account.",
            // The code as a word in prose, not a JSON field.
            "Claude stopped: the model returned an error. Codex said model_not_in_accessible_catalog for that one",
            "model_not_in_accessible_catalog",
            "the run failed\n{\"code\":\"model_not_in_accessible_catalog\"}",
            // Other faults.
            "invalid model: gpt-6.1-terra",
            "The model `gpt-6.1-terra` does not exist or you do not have access to it.",
            "429 Too Many Requests",
            "",
        ] {
            assert!(!refused_by_account(not, &terra), "{not}");
        }
        assert!(!refused_by_account("The '' model is not supported when using Codex with a ChatGPT account.", &["", " "]), "an empty name names nothing");
    }

    #[test]
    fn a_refused_model_is_off_with_why_until_the_account_signs_in_again() {
        let mut catalog = Catalog::seeded(&BTreeMap::from([("gpt-6.1-terra".to_owned(), String::new()), ("gpt-6-sol".to_owned(), String::new())]), ModelSource::Discovered, "responses");
        assert!(catalog.refuse("gpt-6.1-terra", "  not supported with a ChatGPT account  "));
        assert!(!catalog.refuse("gpt-6.1-terra", "again"), "off already");
        assert!(!catalog.refuse("never-listed", "x"));
        let m = &catalog.models["gpt-6.1-terra"];
        assert_eq!((m.enabled, m.refused.as_deref()), (false, Some("not supported with a ChatGPT account")));
        assert_eq!(catalog.enabled().keys().collect::<Vec<_>>(), ["gpt-6-sol"]);
        assert!(catalog.refuse("gpt-6-sol", &"x".repeat(1_000)));
        assert_eq!(catalog.models["gpt-6-sol"].refused.as_ref().unwrap().chars().count(), REFUSED_MOST);
        // Found again, it stays off with why: the plan still does not serve it.
        catalog.merge(&[FoundModel { name: "gpt-6.1-terra".into(), ..FoundModel::default() }, FoundModel { name: "gpt-6-sol".into(), ..FoundModel::default() }], true, "responses");
        assert_eq!(catalog.models["gpt-6.1-terra"].refused.as_deref(), Some("not supported with a ChatGPT account"));
        assert!(!catalog.models["gpt-6.1-terra"].enabled);
        // One a member turned off is not one refused: never turned on again for it.
        catalog.models.get_mut("gpt-6-sol").unwrap().refused = None;
        assert!(catalog.forget_refusals());
        assert!(catalog.models["gpt-6.1-terra"].enabled && catalog.models["gpt-6.1-terra"].refused.is_none());
        assert!(!catalog.models["gpt-6-sol"].enabled);
        assert!(!catalog.forget_refusals(), "nothing left to forget");
        // Kept as written, and read from a row written before it was.
        let json = serde_json::to_value(&catalog.models["gpt-6-sol"]).unwrap();
        assert!(json.get("refused").is_none(), "{json}");
        let old: CatalogModel = serde_json::from_value(json).unwrap();
        assert_eq!(old.refused, None);
    }

    /// A catalog that kept Meta's clashing name from an earlier look
    /// (`muse-wonder-full-1.0-contributor` named
    /// `muse-wonder-1.0-contributor`) drops it at the next look, which
    /// gives it none; a name two discovered models share goes too. Distinct
    /// names stand, and a member's own name is never dropped.
    #[test]
    fn a_kept_display_name_that_shows_two_models_alike_is_dropped_at_the_next_look() {
        let model = |id: &str, source: ModelSource, display: Option<&str>| entry(id, source, true, display.map(str::to_owned), "responses");
        let mut catalog = Catalog::default();
        catalog.models.insert("muse-wonder-1.0-contributor".into(), model("muse-wonder-1.0-contributor", ModelSource::Discovered, None));
        catalog.models.insert("muse-wonder-full-1.0-contributor".into(), model("muse-wonder-full-1.0-contributor", ModelSource::Discovered, Some("muse-wonder-1.0-contributor")));
        catalog.models.insert("muse-spark-1.5".into(), model("muse-spark-1.5", ModelSource::Discovered, Some("Muse Spark")));
        catalog.models.insert("muse-spark-1.5-preview".into(), model("muse-spark-1.5-preview", ModelSource::Discovered, Some(" MUSE SPARK ")));
        catalog.models.insert("muse-wonder-1.1".into(), model("muse-wonder-1.1", ModelSource::Discovered, Some("Muse Wonder 1.1")));
        catalog.models.insert("mine".into(), model("vendor/mine", ModelSource::Custom, Some("muse-wonder-1.1")));
        catalog.models.insert("also-mine".into(), model("also-mine", ModelSource::Custom, Some("My Wonder")));
        let found = |id: &str, display: Option<&str>| FoundModel { name: id.into(), id: id.into(), display_name: display.map(str::to_owned), ..FoundModel::default() };
        catalog.merge(
            &[found("muse-wonder-1.0-contributor", None), found("muse-wonder-full-1.0-contributor", None), found("muse-spark-1.5", None), found("muse-spark-1.5-preview", None), found("muse-wonder-1.1", None)],
            true,
            "responses",
        );
        let named = |c: &Catalog, name: &str| c.models[name].display_name.clone();
        let is = |s: &str| Some(s.to_owned());
        assert_eq!(named(&catalog, "muse-wonder-full-1.0-contributor"), None, "another model's id is no name for this one");
        assert_eq!((named(&catalog, "muse-spark-1.5"), named(&catalog, "muse-spark-1.5-preview")), (None, None), "a name two models share, case aside, names neither");
        assert_eq!(named(&catalog, "muse-wonder-1.1"), is("Muse Wonder 1.1"), "a distinct name kept stands");
        assert_eq!((named(&catalog, "mine"), named(&catalog, "also-mine")), (is("muse-wonder-1.1"), is("My Wonder")), "a member's names are never dropped");
        // A name the provider gives anew that clashes is dropped the same way.
        catalog.merge(&[found("muse-wonder-1.0-contributor", None), found("muse-wonder-full-1.0-contributor", Some("Muse-Wonder-1.0-Contributor")), found("muse-wonder-1.1", Some("Muse Wonder 1.1"))], true, "responses");
        assert_eq!((named(&catalog, "muse-wonder-full-1.0-contributor"), named(&catalog, "muse-wonder-1.1")), (None, is("Muse Wonder 1.1")));
    }

    #[test]
    fn a_member_turning_a_refused_model_on_through_its_models_clears_why() {
        let mut catalog = Catalog::seeded(&BTreeMap::from([("gpt-6.1-terra".to_owned(), String::new()), ("gpt-6-sol".to_owned(), String::new())]), ModelSource::Discovered, "responses");
        assert!(catalog.refuse("gpt-6.1-terra", REFUSED_BY_PLAN));
        // Its models set without it (as `enabled()` has them): still off, still why.
        let without = catalog.enabled();
        catalog.follow(&without, "responses");
        let m = &catalog.models["gpt-6.1-terra"];
        assert_eq!((m.enabled, m.refused.as_deref()), (false, Some(REFUSED_BY_PLAN)));
        // Turned off with the rest named by hand gone: still kept, still why.
        catalog.follow(&BTreeMap::new(), "responses");
        assert_eq!(catalog.models["gpt-6.1-terra"].refused.as_deref(), Some(REFUSED_BY_PLAN));
        // Named again: on, and tried again.
        catalog.follow(&BTreeMap::from([("gpt-6.1-terra".to_owned(), String::new())]), "responses");
        let m = &catalog.models["gpt-6.1-terra"];
        assert!(m.enabled && m.refused.is_none(), "{m:?}");
        assert!(!catalog.models["gpt-6-sol"].enabled);
    }

    #[test]
    fn a_hidden_model_its_provider_refused_is_kept_off_until_signed_in_again() {
        let mut catalog = Catalog::seeded(&BTreeMap::from([("gpt-6-sol".to_owned(), String::new())]), ModelSource::Discovered, "responses");
        // Nothing hidden yet: nothing to keep.
        assert!(!catalog.refuse_hidden("gpt-6.1-terra", "gpt-6.1-terra", REFUSED_BY_PLAN, "responses"));
        catalog.discovery = Some(Discovery { at: 1, ok: true, cause: None, found: 1, total: None, hidden: vec!["codex-terra".into()] });
        // A slug the plan does not hide, and a model the catalog has, are not kept this way.
        assert!(!catalog.refuse_hidden("spoofed", "spoofed", REFUSED_BY_PLAN, "responses"));
        assert!(!catalog.refuse_hidden("gpt-6-sol", "codex-terra", REFUSED_BY_PLAN, "responses"));
        assert!(catalog.refuse_hidden("gpt-6.1-terra", "codex-terra", "  why  ", "responses"));
        let m = &catalog.models["gpt-6.1-terra"];
        assert_eq!((m.enabled, m.source, m.id.as_str(), m.refused.as_deref(), m.learned_hidden), (false, ModelSource::Custom, "codex-terra", Some("why"), true));
        assert!(!catalog.enabled().contains_key("gpt-6.1-terra"), "never offered");
        // Kept as written, and read from a row written before the mark was.
        let json = serde_json::to_value(m).unwrap();
        assert_eq!(json.get("learned_hidden"), Some(&serde_json::Value::Bool(true)), "{json}");
        assert!(serde_json::to_value(&catalog.models["gpt-6-sol"]).unwrap().get("learned_hidden").is_none());
        // A later listing (which leaves hidden ones out) keeps it.
        catalog.merge(&[found("gpt-6-sol")], true, "responses");
        assert!(catalog.models["gpt-6.1-terra"].refused.is_some());
        // Signed in again: back to hidden, not turned on in the pickers.
        assert!(catalog.forget_refusals());
        assert!(!catalog.models.contains_key("gpt-6.1-terra"));
        assert!(catalog.models["gpt-6-sol"].enabled);
        // A full catalog takes no more.
        let mut full = Catalog { discovery: catalog.discovery.clone(), ..Default::default() };
        for i in 0..CATALOG_MOST {
            full.models.insert(format!("m{i}"), entry("m", ModelSource::Custom, true, None, ""));
        }
        assert!(!full.refuse_hidden("gpt-6.1-terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
    }

    #[test]
    fn a_refused_hidden_model_is_dropped_on_sign_in_by_who_kept_it_not_by_what_is_hidden_now() {
        let hiding = |slugs: &[&str]| Some(Discovery { at: 1, ok: true, cause: None, found: 1, total: None, hidden: slugs.iter().map(|s| (*s).to_owned()).collect() });
        // Learned, and the plan no longer hides it by sign-in: still dropped, never opened in the pickers.
        let mut learned = Catalog::seeded(&BTreeMap::from([("gpt-6-sol".to_owned(), String::new())]), ModelSource::Discovered, "responses");
        learned.discovery = hiding(&["codex-terra"]);
        assert!(learned.refuse_hidden("gpt-6.1-terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
        learned.discovery = hiding(&[]);
        assert!(learned.forget_refusals());
        assert!(!learned.models.contains_key("gpt-6.1-terra"), "{:?}", learned.models.keys());
        assert_eq!(learned.enabled().keys().collect::<Vec<_>>(), ["gpt-6-sol"]);

        // Named by a member (hidden by the plan all the same), then refused: the member's, so turned on again as
        // it was, with its name for people, whatever the plan hides.
        let mut named = Catalog { discovery: hiding(&["codex-terra"]), ..Default::default() };
        let mut by_hand = entry("codex-terra", ModelSource::Custom, true, Some("Terra by hand".into()), "responses");
        by_hand.caps.context_window = Some(64_000);
        named.models.insert("gpt-6.1-terra".into(), by_hand);
        assert!(named.refuse("gpt-6.1-terra", REFUSED_BY_PLAN));
        assert!(!named.models["gpt-6.1-terra"].learned_hidden);
        assert!(named.forget_refusals());
        let m = &named.models["gpt-6.1-terra"];
        assert_eq!((m.enabled, m.refused.as_deref(), m.id.as_str(), m.display_name.as_deref(), m.caps.context_window), (true, None, "codex-terra", Some("Terra by hand"), Some(64_000)));

        // Learned, then named by a member through its models: the member's from then.
        let mut followed = Catalog { discovery: hiding(&["codex-terra"]), ..Default::default() };
        assert!(followed.refuse_hidden("gpt-6.1-terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
        followed.follow(&BTreeMap::from([("gpt-6.1-terra".to_owned(), "codex-terra".to_owned())]), "responses");
        let m = &followed.models["gpt-6.1-terra"];
        assert!(m.enabled && m.refused.is_none() && !m.learned_hidden, "{m:?}");
        assert!(followed.refuse("gpt-6.1-terra", REFUSED_BY_PLAN));
        assert!(followed.forget_refusals());
        assert!(followed.models["gpt-6.1-terra"].enabled);

        // Learned, then listed by a listing: a listed model from then, turned on again when signed in again.
        let mut listed = Catalog { discovery: hiding(&["codex-terra"]), ..Default::default() };
        assert!(listed.refuse_hidden("gpt-6.1-terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
        listed.merge(&[FoundModel { name: "gpt-6.1-terra".into(), id: "codex-terra".into(), ..FoundModel::default() }], true, "responses");
        let m = &listed.models["gpt-6.1-terra"];
        assert_eq!((m.source, m.enabled, m.refused.is_some(), m.learned_hidden), (ModelSource::Discovered, false, true, false));
        assert!(listed.forget_refusals());
        assert!(listed.models["gpt-6.1-terra"].enabled);
        // A provider's listing (not a subscription's) lists it too.
        let mut provider = Catalog { discovery: hiding(&["codex-terra"]), ..Default::default() };
        assert!(provider.refuse_hidden("gpt-6.1-terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
        provider.merge(&[FoundModel { name: "codex-terra".into(), ..FoundModel::default() }], false, "responses");
        assert!(!provider.models["gpt-6.1-terra"].learned_hidden);
    }

    fn listing(n: usize) -> Vec<FoundModel> {
        (0..n).map(|i| found(&format!("model-{i:04}"))).collect()
    }

    #[test]
    fn a_long_list_is_kept_whole() {
        let mut c = Catalog::default();
        assert_eq!(c.merge_counted(&listing(491), false, "responses"), MergeStats { kept: 491, listed: 491 });
        assert_eq!((c.discovered_count(), c.custom_count(), c.models.len()), (491, 0, 491));
        // Listed again, one of them twice: each counted once.
        let mut again = listing(491);
        again.push(found("model-0007"));
        assert_eq!(c.merge_counted(&again, false, "responses"), MergeStats { kept: 491, listed: 491 });
        assert_eq!(c.merge_counted(&[], false, "responses"), MergeStats::default());
        assert_eq!(c.discovered_count(), 491, "an empty list changes nothing");
    }

    #[test]
    fn a_list_past_the_bound_never_takes_the_place_of_a_model_named_by_hand() {
        let mut c = Catalog::default();
        let past = format!("model-{:04}", DISCOVERED_MOST + 50);
        // One it lists past the bound (under a name of the member's), one
        // it lists within it, one it does not list, and one of its caps set.
        c.models.insert("mine".into(), entry(&past, ModelSource::Custom, true, None, "responses"));
        c.models.insert("model-0003".into(), entry("model-0003", ModelSource::Custom, false, Some("Three".into()), "responses"));
        c.models.insert("elsewhere".into(), entry("custom/elsewhere", ModelSource::Custom, true, None, "responses"));
        let set = format!("model-{:04}", DISCOVERED_MOST + 60);
        let mut by_member = entry(&set, ModelSource::Custom, true, None, "responses");
        by_member.apply_patch(&ModelCapsPatch { context_window: Some(64_000), ..Default::default() });
        c.models.insert(set.clone(), by_member);
        let elsewhere = c.models["elsewhere"].clone();

        let mut list = listing(DISCOVERED_MOST + 150);
        for f in &mut list {
            f.display_name = Some(format!("Shown {}", f.name));
            f.context_window = Some(123_456);
            f.efforts = vec!["low".into(), "high".into()];
        }
        // The three listed that are named by hand take no place.
        for _ in 0..2 {
            assert_eq!(c.merge_counted(&list, false, "responses"), MergeStats { kept: DISCOVERED_MOST + 3, listed: DISCOVERED_MOST + 150 });
            assert_eq!((c.discovered_count(), c.custom_count()), (DISCOVERED_MOST, 4));
        }
        let mine = &c.models["mine"];
        assert_eq!((mine.source, mine.enabled, mine.id.as_str(), mine.caps.context_window), (ModelSource::Custom, true, past.as_str(), Some(123_456)));
        assert_eq!((mine.display_name.clone(), mine.efforts.clone()), (Some(format!("Shown {past}")), vec!["low".to_owned(), "high".to_owned()]));
        assert!(!c.models.contains_key(&past), "it is the one named by hand");
        let three = &c.models["model-0003"];
        assert_eq!((three.source, three.enabled, three.display_name.as_deref(), three.caps.context_window), (ModelSource::Custom, false, Some("Three"), Some(123_456)));
        assert_eq!((c.models[&set].caps.context_window, c.models[&set].efforts.len()), (Some(64_000), 2), "caps a member set stay");
        assert_eq!(c.models["elsewhere"], elsewhere);
        // The first listed are the ones kept: one place on for the one named by hand among them.
        assert!(c.models.contains_key(&format!("model-{DISCOVERED_MOST:04}")) && !c.models.contains_key(&format!("model-{:04}", DISCOVERED_MOST + 1)));

        // None named by hand is listed: kept is the bound.
        let mut bare = Catalog::default();
        bare.models.insert("elsewhere".into(), elsewhere);
        assert_eq!(bare.merge_counted(&list, false, "responses"), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 150 });
        assert_eq!((bare.discovered_count(), bare.custom_count()), (DISCOVERED_MOST, 1));
    }

    #[test]
    fn a_subscriptions_list_past_the_bound_leaves_a_model_named_by_hand_as_it_was() {
        let mut c = Catalog::default();
        let past = format!("model-{:04}", DISCOVERED_MOST + 50);
        for name in ["model-0003", past.as_str()] {
            c.models.insert(name.into(), entry(name, ModelSource::Custom, true, None, "responses"));
        }
        let was = c.models[&past].clone();
        assert_eq!(c.merge_counted(&listing(DISCOVERED_MOST + 150), true, "responses"), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 150 });
        assert_eq!(c.models["model-0003"].source, ModelSource::Discovered, "listed within it: its own from then");
        assert_eq!(c.models[&past], was);
        assert_eq!((c.discovered_count(), c.custom_count()), (DISCOVERED_MOST, 1));
    }

    /// A provider's list put in another order: what is in use keeps its
    /// place wherever it is listed now, and goes only once it is not.
    #[test]
    fn a_providers_models_in_use_are_kept_wherever_it_lists_them() {
        let mut c = Catalog::default();
        // One under a name of its own here, known again by its id.
        c.models.insert("one".into(), entry("vendor/one", ModelSource::Discovered, true, None, "responses"));
        let mut first = listing(DISCOVERED_MOST + 149);
        first.insert(0, found("vendor/one"));
        assert_eq!(c.merge_counted(&first, false, "responses"), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 150 });
        assert!(c.models["one"].enabled);
        c.models.get_mut("model-0002").unwrap().apply_patch(&ModelCapsPatch { context_window: Some(64_000), ..Default::default() });
        c.models.get_mut("model-0005").unwrap().enabled = true;
        let keep = BTreeSet::from(["model-0003".to_owned(), "never-listed".to_owned()]);

        let used = ["vendor/one", "model-0002", "model-0003"];
        let mut list: Vec<FoundModel> = listing(DISCOVERED_MOST + 151).into_iter().filter(|f| !used.contains(&f.name.as_str()) && f.name != "model-0005").take(DISCOVERED_MOST + 147).collect();
        for (at, name) in [1_060, 1_080, 1_100].into_iter().zip(used) {
            list.insert(at, found(name));
        }
        for f in &mut list {
            f.display_name = Some(format!("Shown {}", f.name));
            f.context_window = Some(123_456);
        }
        for _ in 0..2 {
            assert_eq!(c.merge_counted_keeping(&list, false, "responses", &keep), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 150 });
            assert_eq!((c.discovered_count(), c.custom_count()), (DISCOVERED_MOST, 0));
        }
        let of = |name: &str| (c.models[name].source, c.models[name].enabled, c.models[name].display_name.clone(), c.models[name].caps.context_window);
        assert_eq!(of("one"), (ModelSource::Discovered, true, Some("Shown vendor/one".into()), Some(123_456)));
        assert_eq!(of("model-0002"), (ModelSource::Discovered, false, Some("Shown model-0002".into()), Some(64_000)), "caps a member set stay");
        assert_eq!(of("model-0003"), (ModelSource::Discovered, false, Some("Shown model-0003".into()), Some(123_456)));
        assert!(!c.models.contains_key("vendor/one"), "it is the one already here");
        assert!(!c.models.contains_key("model-0005"), "on, but no longer listed");
        assert!(!c.models.contains_key("never-listed"));
        // The rest are the first listed, in the places left.
        assert!(c.models.contains_key(&list[DISCOVERED_MOST - 4].name) && !c.models.contains_key(&list[DISCOVERED_MOST - 3].name));

        // Said to be in use by no one, the one a harness chose goes as any other does.
        assert_eq!(c.merge_counted(&list, false, "responses").kept, DISCOVERED_MOST);
        assert!(!c.models.contains_key("model-0003") && c.models.contains_key("one") && c.models.contains_key("model-0002"));
    }

    /// A subscription's are on as they are found: that alone keeps none of
    /// them in the place of one newly listed.
    #[test]
    fn a_subscriptions_models_in_use_are_kept_and_new_ones_still_come() {
        let mut c = Catalog::default();
        c.merge(&listing(DISCOVERED_MOST), true, "responses");
        assert!(c.models.values().all(|m| m.enabled));
        c.models.get_mut("model-0500").unwrap().apply_patch(&ModelCapsPatch { context_window: Some(64_000), ..Default::default() });
        let keep = BTreeSet::from(["model-0600".to_owned()]);
        let new: Vec<FoundModel> = (0..100).map(|i| found(&format!("new-{i:04}"))).collect();
        let used = ["model-0500", "model-0600"];
        let old = listing(DISCOVERED_MOST).into_iter().filter(|f| !used.contains(&f.name.as_str()));
        let list: Vec<FoundModel> = new.iter().cloned().chain(old).chain(used.map(found)).collect();
        assert_eq!(c.merge_counted_keeping(&list, true, "responses", &keep), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 100 });
        assert_eq!(c.discovered_count(), DISCOVERED_MOST);
        assert!(new.iter().all(|f| c.models[&f.name].enabled), "each new one is taken, on");
        assert!(used.iter().all(|name| c.models.contains_key(*name)));
        assert_eq!(c.models["model-0500"].caps.context_window, Some(64_000));
        assert!(!c.models.contains_key("model-0999"), "on, and listed past the places left");
    }

    /// A subscription's model turned off, or refused, stays off wherever it
    /// is listed: gone past the bound, it would be on again once it was back.
    /// It takes the place of the last one newly listed.
    #[test]
    fn a_subscriptions_models_turned_off_stay_off_when_listed_past_the_bound() {
        let mut c = Catalog::default();
        let all = listing(DISCOVERED_MOST);
        c.merge(&all, true, "responses");
        c.models.get_mut("model-0998").unwrap().enabled = false;
        assert!(c.refuse("model-0999", REFUSED_BY_PLAN));
        let new: Vec<FoundModel> = (0..100).map(|i| found(&format!("new-{i:04}"))).collect();
        let longer: Vec<FoundModel> = new.iter().chain(&all).cloned().collect();
        let off = |c: &Catalog| ["model-0998", "model-0999"].map(|name| (c.models[name].source, c.models[name].enabled, c.models[name].refused.clone()));
        let was = off(&c);
        assert_eq!(was, [(ModelSource::Discovered, false, None), (ModelSource::Discovered, false, Some(REFUSED_BY_PLAN.to_owned()))]);
        for _ in 0..2 {
            assert_eq!(c.merge_counted(&longer, true, "responses"), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 100 });
            assert_eq!(off(&c), was);
            assert!(new[..98].iter().all(|f| c.models[&f.name].enabled), "each new one there is a place for is taken, on");
            assert!(new[98..].iter().all(|f| !c.models.contains_key(&f.name)), "the last two gave theirs to those off");
            assert!(c.models["model-0899"].enabled, "one already here and on gives its place to none");
            assert!(!c.models.contains_key("model-0997"), "on, and listed past the places left");
            assert_eq!(c.discovered_count(), DISCOVERED_MOST);
        }
        // Listed within the bound again: off all the same.
        assert_eq!(c.merge_counted(&all, true, "responses"), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST });
        assert_eq!(off(&c), was);
        assert!(c.models["model-0997"].enabled);
    }

    /// Most of a long subscription turned off: the few left on are never
    /// pushed out by those off, however many new ones are listed first.
    #[test]
    fn a_subscriptions_few_models_left_on_stay_when_most_are_off_and_new_ones_come() {
        let all = listing(DISCOVERED_MOST);
        let on = ["model-0000", "model-0200", "model-0400", "model-0600", "model-0800"];
        let mut most_off = Catalog::default();
        most_off.merge(&all, true, "responses");
        for (name, m) in most_off.models.iter_mut() {
            m.enabled = on.contains(&name.as_str());
        }
        let as_left = |c: &Catalog| {
            assert_eq!(c.discovered_count(), DISCOVERED_MOST);
            assert!(on.iter().all(|name| c.models.get(*name).is_some_and(|m| m.enabled)), "each left on is here, on");
            assert_eq!(c.enabled().len(), on.len(), "and nothing else is on");
        };
        for n in [1, 3, 5, 10] {
            let new: Vec<FoundModel> = (0..n).map(|i| found(&format!("new-{i:04}"))).collect();
            let longer: Vec<FoundModel> = new.iter().chain(&all).cloned().collect();
            // Every one here is still listed, so each keeps its place.
            let mut c = most_off.clone();
            for _ in 0..2 {
                c.merge(&longer, true, "responses");
                as_left(&c);
                assert!(all.iter().all(|f| c.models.contains_key(&f.name)), "{n} new");
            }
            // As many no longer listed: the new ones come, on, and are turned off too.
            let mut c = most_off.clone();
            c.merge(&longer[..DISCOVERED_MOST], true, "responses");
            for f in &new {
                assert!(std::mem::replace(&mut c.models.get_mut(&f.name).unwrap().enabled, false), "{} is taken, on", f.name);
            }
            as_left(&c);
            for _ in 0..2 {
                c.merge(&longer, true, "responses");
                as_left(&c);
                assert!(new.iter().all(|f| c.models.contains_key(&f.name)), "{n} new, off");
            }
        }
    }

    /// A catalog that kept `terra` only for its refusal, with `by_hand`
    /// models named by hand, off.
    fn learned_beside(by_hand: usize) -> Catalog {
        let mut c = Catalog { discovery: Some(Discovery { at: 1, ok: true, cause: None, found: 1, total: None, hidden: vec!["codex-terra".into()] }), ..Default::default() };
        assert!(c.refuse_hidden("terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
        for i in 0..by_hand {
            let name = format!("by-hand-{i:03}");
            c.models.insert(name.clone(), entry(&name, ModelSource::Custom, false, None, "responses"));
        }
        assert_eq!(c.custom_count(), by_hand);
        c
    }

    #[test]
    fn a_provider_listing_a_refused_hidden_model_never_makes_it_one_named_by_hand() {
        for by_hand in [0, CATALOG_MOST] {
            let mut c = learned_beside(by_hand);
            assert_eq!(c.merge_counted(&[found("codex-terra"), found("other")], false, "responses"), MergeStats { kept: 2, listed: 2 });
            let m = &c.models["terra"];
            assert_eq!((m.source, m.learned_hidden, m.enabled, m.refused.as_deref()), (ModelSource::Discovered, false, false, Some(REFUSED_BY_PLAN)));
            assert_eq!((c.custom_count(), c.discovered_count()), (by_hand, 2));

            // Listed past the bound, it is as it was.
            let mut c = learned_beside(by_hand);
            let was = c.models["terra"].clone();
            let mut list = listing(DISCOVERED_MOST);
            list.push(found("codex-terra"));
            assert_eq!(c.merge_counted(&list, false, "responses"), MergeStats { kept: DISCOVERED_MOST, listed: DISCOVERED_MOST + 1 });
            assert_eq!(c.models["terra"], was);
            assert_eq!((c.custom_count(), c.discovered_count()), (by_hand, DISCOVERED_MOST));
        }
    }

    #[test]
    fn following_models_never_names_more_by_hand_than_there_may_be() {
        let named: BTreeMap<String, String> = [("terra".to_owned(), String::new()), ("extra".to_owned(), String::new())].into();
        let mut c = learned_beside(CATALOG_MOST);
        let was = c.clone();
        c.follow(&named, "responses");
        assert_eq!(c, was, "no room for either: neither the refused one made the member's nor the new one added");
        // One named by hand that was on is let go of: room for one, and no more.
        c.models.get_mut("by-hand-000").unwrap().enabled = true;
        c.follow(&named, "responses");
        let m = &c.models["terra"];
        assert!(m.enabled && m.refused.is_none() && !m.learned_hidden, "{m:?}");
        assert!(!c.models.contains_key("by-hand-000") && !c.models.contains_key("extra"));
        assert_eq!(c.custom_count(), CATALOG_MOST);
    }

    #[test]
    fn following_models_says_whether_each_had_room() {
        let named = |names: &[&str]| -> BTreeMap<String, String> { names.iter().map(|n| ((*n).to_owned(), String::new())).collect() };
        let none = BTreeSet::new();
        let full = learned_beside(CATALOG_MOST);
        for one in ["terra", "extra"] {
            let mut c = full.clone();
            assert!(!c.follow_keeping(&named(&[one]), "responses", &none), "no room for {one}");
            assert_eq!(c, full);
            // One named by hand that was on is let go of: room for it.
            c.models.get_mut("by-hand-000").unwrap().enabled = true;
            assert!(c.follow_keeping(&named(&[one]), "responses", &none));
            assert!(c.models[one].enabled && !c.models[one].learned_hidden && !c.models.contains_key("by-hand-000"));
            assert_eq!(c.custom_count(), CATALOG_MOST);
        }
        // Past the bound from before there was one: what it has is kept or
        // let go of, and only one more is refused.
        let mut c = learned_beside(CATALOG_MOST + 2);
        assert!(c.follow_keeping(&named(&["by-hand-000", "by-hand-001"]), "responses", &none));
        assert_eq!(c.custom_count(), CATALOG_MOST + 2);
        assert!(c.follow_keeping(&named(&["by-hand-000"]), "responses", &none));
        assert_eq!((c.custom_count(), c.models.contains_key("by-hand-001")), (CATALOG_MOST + 1, false));
        assert!(!c.follow_keeping(&named(&["by-hand-000", "extra"]), "responses", &none));
        assert_eq!(c.custom_count(), CATALOG_MOST + 1);
    }

    /// One a harness turned on for itself stays, off, when the member's list
    /// leaves it out, and its place is not given to another.
    #[test]
    fn following_models_counts_the_ones_kept_before_adding_any() {
        let mut c = learned_beside(CATALOG_MOST);
        c.models.get_mut("by-hand-000").unwrap().enabled = true;
        let keep = BTreeSet::from(["by-hand-000".to_owned(), "never-there".to_owned()]);
        let extra: BTreeMap<String, String> = [("extra".to_owned(), String::new())].into();
        assert!(!c.follow_keeping(&extra, "responses", &keep));
        assert!(!c.models["by-hand-000"].enabled);
        assert!(!c.models.contains_key("extra") && !c.models.contains_key("never-there"));
        assert_eq!(c.custom_count(), CATALOG_MOST);
        // One fewer: both.
        c.models.remove("by-hand-001");
        c.models.get_mut("by-hand-000").unwrap().enabled = true;
        assert!(c.follow_keeping(&extra, "responses", &keep));
        assert!(!c.models["by-hand-000"].enabled && c.models["extra"].enabled);
        assert_eq!(c.custom_count(), CATALOG_MOST);
    }

    #[test]
    fn a_look_says_how_many_were_listed_only_where_some_were_left_out() {
        let whole = Discovery { at: 1, ok: true, cause: None, found: 491, total: None, hidden: Vec::new() };
        let json = serde_json::to_value(&whole).unwrap();
        assert_eq!(json, serde_json::json!({ "at": 1, "ok": true, "found": 491 }));
        assert_eq!(serde_json::from_value::<Discovery>(json).unwrap(), whole, "one written before there was a total reads as whole");
        let cut = Discovery { found: 1000, total: Some(1200), ..whole };
        let json = serde_json::to_value(&cut).unwrap();
        assert_eq!(json["total"], 1200);
        assert_eq!(serde_json::from_value::<Discovery>(json).unwrap(), cut);
    }

    #[test]
    fn found_models_never_keep_a_hidden_ones_refusal_out() {
        let mut c = Catalog::default();
        c.merge(&listing(DISCOVERED_MOST), true, "responses");
        assert_eq!(c.discovered_count(), DISCOVERED_MOST);
        c.discovery = Some(Discovery { at: 1, ok: true, cause: None, found: 1, total: None, hidden: vec!["codex-terra".into(), "codex-luna".into()] });
        assert!(c.refuse_hidden("terra", "codex-terra", REFUSED_BY_PLAN, "responses"));
        assert_eq!(c.custom_count(), 0, "not a member's");
        // As many named by hand as there may be, that one among them: no more.
        for i in 1..CATALOG_MOST {
            c.models.insert(format!("by-hand-{i}"), entry("m", ModelSource::Custom, true, None, ""));
        }
        assert!(!c.refuse_hidden("luna", "codex-luna", REFUSED_BY_PLAN, "responses"));
    }

    #[test]
    fn a_name_is_dropped_only_where_another_model_has_it() {
        // Each model held against every other, as it is said to be.
        let by_pairs = |c: &Catalog| -> BTreeMap<String, Option<String>> {
            let fold = |s: &str| s.trim().to_lowercase();
            let clashes = |name: &str, shown: &str| c.models.iter().filter(|(n, _)| n.as_str() != name).any(|(n, m)| fold(n) == shown || fold(&m.id) == shown || m.display_name.as_deref().map(fold).as_deref() == Some(shown));
            c.models
                .iter()
                .map(|(n, m)| {
                    let drop = m.source == ModelSource::Discovered && m.display_name.as_deref().map(fold).filter(|d| !d.is_empty()).is_some_and(|d| clashes(n, &d));
                    (n.clone(), m.display_name.clone().filter(|_| !drop))
                })
                .collect()
        };
        let mut c = Catalog::default();
        for (name, id, shown, source) in [
            ("a", "id-a", Some(" B "), ModelSource::Discovered),        // another's name
            ("b", "id-b", Some("ID-C"), ModelSource::Discovered),       // another's id
            ("c", "id-c", Some("Twin"), ModelSource::Discovered),       // another's display name
            ("d", "id-d", Some("twin"), ModelSource::Discovered),       // and that one
            ("e", "id-e", Some("E"), ModelSource::Discovered),          // its own name
            ("f", "id-f", Some("ID-F"), ModelSource::Discovered),       // its own id
            ("g", "g", Some("g"), ModelSource::Discovered),             // all three its own
            ("h", "id-h", Some("Alone"), ModelSource::Discovered),      // no one's
            ("i", "id-i", Some("  "), ModelSource::Discovered),         // blank
            ("j", "id-j", Some("  "), ModelSource::Discovered),         // blank too
            ("k", "id-k", None, ModelSource::Discovered),               // none
            ("l", "id-l", Some("a"), ModelSource::Custom),              // a member's: another's name
            ("m", "id-m", Some("My M"), ModelSource::Custom),           // a member's
            ("n", "id-n", Some("my m"), ModelSource::Discovered),       // a member's display name
            ("o", "O", Some("Only O"), ModelSource::Discovered),        // its name its id too, shown as no other
            ("p", "P", Some("only o"), ModelSource::Custom),            // the same, a member's: shown as that one
            ("q", "id-q", Some(" Q "), ModelSource::Discovered),        // shown by its own name
            ("r", "R", Some(" r "), ModelSource::Discovered),           // all three its own, written apart
        ] {
            c.models.insert(name.into(), entry(id, source, true, shown.map(str::to_owned), "responses"));
        }
        let wanted = by_pairs(&c);
        c.named_apart();
        assert_eq!(c.models.iter().map(|(n, m)| (n.clone(), m.display_name.clone())).collect::<BTreeMap<_, _>>(), wanted);
        let dropped: Vec<&str> = c.models.iter().filter(|(_, m)| m.display_name.is_none()).map(|(n, _)| n.as_str()).collect();
        assert_eq!(dropped, ["a", "b", "c", "d", "k", "n", "o"]);
    }

    #[test]
    fn a_refusal_says_what_fits_the_account() {
        assert_eq!(refusal_words(true), REFUSED_BY_PLAN);
        assert_eq!(refusal_words(false), REFUSED_BY_PROVIDER);
        assert!(!REFUSED_BY_PROVIDER.contains("plan") && !REFUSED_BY_PROVIDER.contains("sign in"));
        for words in [REFUSED_BY_PLAN, REFUSED_BY_PROVIDER] {
            assert!(words.chars().count() <= REFUSED_MOST);
        }
    }

    /// The table the client's `modelFamily` is held to as well
    /// (`client/app/test/model-family.test.mjs`).
    #[test]
    fn a_models_maker_is_read_from_its_id_and_a_routers_prefix() {
        let table: serde_json::Value = serde_json::from_str(include_str!("model_families.json")).expect("the table is JSON");
        let cases = table["cases"].as_array().expect("its cases");
        assert!(cases.len() >= 40, "{}", cases.len());
        for case in cases {
            let (id, family) = (case[0].as_str().expect("an id"), case[1].as_str());
            assert_eq!(super::model_family(id), family, "{id}");
        }
    }

    #[test]
    fn every_makers_harness_is_one_family_alone() {
        for v in super::VENDOR_FAMILIES {
            for h in v.harnesses {
                assert_eq!(super::vendor_of_harness(h), Some(v.family), "{h}");
                assert_eq!(crate::api::harness_id(h), *h, "{h} is written as its id");
            }
        }
        for h in ["opencode", "pi", "a harness", "mock", ""] {
            assert_eq!(super::vendor_of_harness(h), None, "{h}");
        }
    }

    #[test]
    fn a_providers_model_offers_its_familys_efforts_and_one_naming_its_effort_none() {
        let claude = ["low", "medium", "high", "xhigh", "max"];
        let gpt = ["low", "medium", "high", "xhigh"];
        for id in ["claude-opus-5-5", "claude-sonnet-5-5", "anthropic/claude-opus-5.5", "Claude-Haiku-5-5", "opus-5"] {
            assert_eq!(super::family_efforts(id), claude, "{id}");
        }
        // Fable is Claude's, by its bare name too (`model_family`).
        for id in ["fable", "fable-5-2", "router/fable-latest", "claude-fable-5-2"] {
            assert_eq!(super::family_efforts(id), claude, "{id}");
        }
        for id in ["gpt-6-sol", "gpt-6-luna", "gpt-5.4", "gpt-5.2-codex", "openai/gpt-6-sol", "gpt-5.1-codex-max"] {
            assert_eq!(super::family_efforts(id), gpt, "{id}");
        }
        // m4: older models take no effort they would refuse.
        for id in ["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-codex", "gpt-5.1", "codex-mini-latest"] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high"], "{id}");
        }
        for id in ["claude-sonnet-4-5", "claude-opus-4-1", "anthropic/claude-haiku-4-5-20251001"] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high"], "{id}");
        }
        for id in ["claude-3-5-sonnet", "claude-3-7-sonnet-latest", "claude-3-opus"] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
        // Gemini by its base name: its ladder, as Antigravity runs it.
        for id in ["gemini-4-neon", "gemini-4-hydrogen", "router/gemini-4-neon"] {
            assert_eq!(super::family_efforts(id), gpt, "{id}");
        }
        for id in ["gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high"], "{id}");
        }
        assert_eq!(super::family_efforts("gemini-3.1-pro"), ["low", "high"]);
        // Helium by its Cloud Code id and Antigravity's picker name: Neon's
        // ladder, as live accounts list it.
        for id in ["gemini-helium", "gemini-4-helium", "google/gemini-helium", "Gemini-Helium"] {
            assert_eq!(super::family_efforts(id), gpt, "{id}");
        }
        // A later Gemini by its codename: `low` to `high`, never `xhigh`.
        for id in ["gemini-5-xenon", "gemini-4-boron", "gemini-12-krypton", "gemini-lithium", "router/gemini-4-flash"] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high"], "{id}");
        }
        // No codename: a line, a modality, an effort, a dotted or older
        // version, or more after the word.
        for id in [
            "gemini-helium-xhigh",
            "gemini-5-xenon-high",
            "gemini-lithium-low",
            "gemini-pro",
            "gemini-flash",
            "gemini-ultra",
            "gemini-4-pro",
            "gemini-4-image",
            "gemini-4-embedding",
            "gemini-embedding",
            "gemini-high",
            "gemini-5-max",
            "gemini-3-boron",
            "gemini-3.9-boron",
            "gemini-5-xenon-preview",
            // Older ids, not codenames (#40855 M1).
            "gemini-experimental",
            "gemini-thinking",
            "gemini-diffusion",
            "gemini-cli",
            "gemini-4-experimental",
            "gemini-5-thinking",
            "gemini-4-diffusion",
            "gemini-4-cli",
            "gemini-4-neon2",
            "gemini-x1",
            "gemini-",
            "gemini",
        ] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
        for id in ["gemini-4-neon-xhigh", "gemini-4-carbon-medium", "gemini-4-hydrogen-low", "gemini-3.1-pro-high", "gemini-pro-agent", "gemini-3.1-flash-image", "gemini-4-neon-high(high)"] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
        for id in ["gemini-4-neon-high", "router/gemini-pro-high", "gpt-6-sol-high", "claude-opus-5-5-max", "gpt-6-sol(high)", "gpt-5-minimal", "kimi-k2", "qwen3-coder", "gpt-4.1", "gpt-oss-120b", "", "  "] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
    }

    /// GPT-6.3 goes up to `persistent` (`gpt-6.3-codex-max` too: `-max` is
    /// its name there); other GPT-6 Astra models stay at `xhigh`; other labs' thinking
    /// families offer `low` to `high`, but never one whose name says it
    /// does not think, and never an id naming its effort.
    #[test]
    fn astra_and_modern_reasoning_families_offer_their_efforts() {
        let astra = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
        for id in ["gpt-6.3-astra", "openai/gpt-6.3-astra", "gpt-6.3", "GPT-6.3-Astra", "gpt-6.3-codex-max", "router/gpt-6.3-codex-max"] {
            assert_eq!(super::family_efforts(id), astra, "{id}");
        }
        for id in ["gpt-6.3-astra-high", "gpt-6.3-astra-persistent", "gpt-6.3-astra(ultra)", "gpt-6.3-astra-max", "gpt-6.3-codex-max-high"] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
        // GPT-6 and 6.1 stay at `xhigh`.
        for id in ["gpt-6-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6-astra"] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high", "xhigh"], "{id}");
        }
        for id in [
            "kimi-k3", "moonshot/kimi-k3", "glm-5.3", "glm-5", "deepseek-v4.1-flash", "deepseek-v4", "ling-3", "ergo-1", "qwen4-max", "qwen-4", "grok-4",
            "deepseek-v3.1", "deepseek-v3.2", "glm-4.6", "qwen3-235b-a22b",
        ] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high"], "{id}");
        }
        for id in ["grok-4-fast-non-reasoning", "qwen3-coder", "qwen3-235b-instruct", "kimi-k3-high", "glm-5-low", "kimi-k2"] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
    }

    /// Muse Spark, Wonder and Ember offer Muse Code's own ladder, `low` to
    /// `max` (as the node's `FALLBACK_TIERS`), never the other labs' `low` to
    /// `high`; an id naming its effort offers none.
    #[test]
    fn muses_families_offer_muse_codes_ladder() {
        for id in ["muse-spark", "muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.1", "meta/muse-wonder-1.0", "Muse-Ember-1.1"] {
            assert_eq!(super::family_efforts(id), ["low", "medium", "high", "xhigh", "max"], "{id}");
        }
        for id in ["muse-spark-1.3-max", "muse-wonder-1.0-xhigh", "muse-ember-1.1(high)", "muse-spark-minimal"] {
            assert!(super::family_efforts(id).is_empty(), "{id}");
        }
    }

    /// `ultra` and `persistent` are known efforts, at the top of the order;
    /// a system job's pick around `low` and `medium` is unchanged.
    #[test]
    fn ultra_and_persistent_are_the_top_of_the_effort_order() {
        use super::*;
        assert_eq!(EFFORT_ORDER.last(), Some(&"persistent"));
        assert!(super::effort_rank("ultra") < super::effort_rank("persistent"));
        assert!(super::effort_rank("max") < super::effort_rank("ultra"));
        assert_eq!(crate::api::known_efforts(["persistent", "low", "Ultra", "max", "turbo"]), ["low", "max", "ultra", "persistent"]);
        let e = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        let astra = e(&["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
        assert_eq!(use_effort(AutoUse::Naming, &astra).as_deref(), Some("low"));
        assert_eq!(use_effort(AutoUse::Memory, &astra).as_deref(), Some("medium"));
        assert_eq!(use_effort(AutoUse::Memory, &e(&["ultra", "persistent"])).as_deref(), Some("ultra"));
        assert_eq!(super::split_effort("gpt-6.3-astra-persistent"), ("gpt-6.3-astra", Some("persistent")));
    }

    /// A provider's efforts for a model (Codex's
    /// `supported_reasoning_levels`) are kept on its catalog entry, known
    /// ones only and in order, and follow what it says on the next look.
    #[test]
    fn a_providers_efforts_are_kept_on_its_catalog_entry() {
        use super::*;
        let mut c = Catalog::default();
        let with = |name: &str, efforts: &[&str]| FoundModel { name: name.into(), efforts: efforts.iter().map(|e| (*e).to_owned()).collect(), ..FoundModel::default() };
        c.merge(&[with("gpt-6.3-astra", &["persistent", "low", "medium", "turbo", "ultra"]), with("gpt-6-sol", &[])], true, "responses");
        assert_eq!(c.models["gpt-6.3-astra"].efforts, ["low", "medium", "ultra", "persistent"]);
        assert!(c.models["gpt-6-sol"].efforts.is_empty());
        c.merge(&[with("gpt-6.3-astra", &["low", "high"]), with("gpt-6-sol", &["low", "xhigh"])], true, "responses");
        assert_eq!(c.models["gpt-6.3-astra"].efforts, ["low", "high"]);
        assert_eq!(c.models["gpt-6-sol"].efforts, ["low", "xhigh"]);
        // An older entry, without the field, still reads.
        let older: CatalogModel = serde_json::from_value(serde_json::json!({ "id": "x", "source": "discovered", "enabled": true, "caps": c.models["gpt-6-sol"].caps })).unwrap();
        assert!(older.efforts.is_empty());
        let json = serde_json::to_value(&c.models["gpt-6-sol"]).unwrap();
        assert_eq!(json["efforts"], serde_json::json!(["low", "xhigh"]));
    }

    /// A provider saying a model takes no effort is kept apart from one
    /// saying nothing: only the second offers its family's. On a listed
    /// model it follows each look; on one named by hand its last word
    /// stands. Entries from before the field, or without it, still read.
    #[test]
    fn a_model_said_to_take_no_effort_is_not_given_its_familys() {
        use super::*;
        let with = |efforts: &[&str], no_efforts: bool| FoundModel { name: "claude-opus-5-6".into(), efforts: efforts.iter().map(|e| (*e).to_owned()).collect(), no_efforts, ..FoundModel::default() };
        let family = family_efforts("claude-opus-5-6");
        assert!(!family.is_empty());
        let state = |c: &Catalog| {
            let m = &c.models["claude-opus-5-6"];
            (m.efforts.clone(), m.no_efforts, m.offered_efforts())
        };
        let e = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();

        let mut listed = Catalog::default();
        listed.merge(&[with(&[], false)], true, "messages");
        assert_eq!(state(&listed), (e(&[]), false, family.clone()), "not said: its family's");
        // Over any levels named beside it.
        listed.merge(&[with(&["low"], true)], true, "messages");
        assert_eq!(state(&listed), (e(&[]), true, e(&[])));
        listed.merge(&[with(&["low", "high"], false)], true, "messages");
        assert_eq!(state(&listed), (e(&["low", "high"]), false, e(&["low", "high"])));
        listed.merge(&[with(&[], true)], true, "messages");
        listed.merge(&[with(&[], false)], true, "messages");
        assert_eq!(state(&listed), (e(&[]), false, family.clone()), "not said any more: its family's again");

        let mut by_hand = Catalog::seeded(&BTreeMap::from([("claude-opus-5-6".to_owned(), String::new())]), ModelSource::Custom, "messages");
        by_hand.merge(&[with(&["low"], false)], false, "messages");
        by_hand.merge(&[with(&[], true)], false, "messages");
        assert_eq!(state(&by_hand), (e(&[]), true, e(&[])));
        by_hand.merge(&[with(&[], false)], false, "messages");
        assert_eq!(state(&by_hand), (e(&[]), true, e(&[])), "a look saying nothing changes nothing");
        by_hand.merge(&[with(&["max"], false)], false, "messages");
        assert_eq!(state(&by_hand), (e(&["max"]), false, e(&["max"])));

        // Another id is another model: nothing said of the one it was stays,
        // through a member's list of models too. The same id keeps it all.
        let to = |id: &str| BTreeMap::from([("claude-opus-5-6".to_owned(), id.to_owned())]);
        let said = |c: &Catalog| {
            let m = &c.models["claude-opus-5-6"];
            (m.id.clone(), m.efforts.clone(), m.no_efforts, m.speeds.clone())
        };
        let mut renamed = Catalog::default();
        renamed.merge(&[FoundModel { speeds: e(&["standard", "fast"]), ..with(&["low"], false) }], true, "messages");
        let listed_as = said(&renamed);
        assert_eq!(listed_as, ("claude-opus-5-6".to_owned(), e(&["low"]), false, e(&["standard", "fast"])));
        for same in ["", "claude-opus-5-6"] {
            renamed.follow(&to(same), "messages");
            assert_eq!(said(&renamed), listed_as, "the same id: {same:?}");
        }
        renamed.follow(&to("claude-opus-5-6-latest"), "messages");
        assert_eq!(said(&renamed), ("claude-opus-5-6-latest".to_owned(), e(&[]), false, e(&[])));
        renamed.models.get_mut("claude-opus-5-6").unwrap().no_efforts = true;
        renamed.follow(&to("claude-opus-5-6"), "messages");
        assert_eq!(said(&renamed), ("claude-opus-5-6".to_owned(), e(&[]), false, e(&[])));

        // Additive: written only where said, and read where missing.
        let old: FoundModel = serde_json::from_value(serde_json::json!({ "name": "x" })).unwrap();
        assert!(!old.no_efforts);
        assert!(serde_json::to_value(&old).unwrap().get("no_efforts").is_none());
        let said = serde_json::to_value(with(&[], true)).unwrap();
        assert_eq!(said["no_efforts"], serde_json::json!(true));
        assert_eq!(serde_json::from_value::<FoundModel>(said).unwrap(), with(&[], true));
        let mut entry = serde_json::to_value(&by_hand.models["claude-opus-5-6"]).unwrap();
        assert!(entry.get("no_efforts").is_none());
        assert!(!serde_json::from_value::<CatalogModel>(entry.clone()).unwrap().no_efforts);
        entry["no_efforts"] = serde_json::json!(true);
        assert!(serde_json::from_value::<CatalogModel>(entry).unwrap().no_efforts);
    }

    /// A thread's effort, and the broker's efforts, are new fields: a
    /// command from an older client or hub, without them, still reads.
    #[test]
    fn effort_fields_read_from_older_commands() {
        use crate::command::{AntigravityBroker, ThreadCreate, ThreadHandoff};
        use crate::TypedId;
        let thread = crate::ThreadId::from_ulid(ulid::Ulid::from_parts(5, 6));
        let handoff: ThreadHandoff = serde_json::from_value(serde_json::json!({ "thread": thread, "model": "m" })).unwrap();
        assert_eq!(handoff.effort, None);
        let handoff: ThreadHandoff = serde_json::from_value(serde_json::json!({ "thread": thread, "effort": "" })).unwrap();
        assert_eq!(handoff.effort.as_deref(), Some(""), "empty is said: back to the model's own");
        let create: ThreadCreate = serde_json::from_value(serde_json::json!({ "title": "t", "model": "m", "effort": "high" })).unwrap();
        assert_eq!(create.effort.as_deref(), Some("high"));
        let create: ThreadCreate = serde_json::from_value(serde_json::json!({ "title": "t" })).unwrap();
        assert_eq!(create.effort, None);
        let broker: AntigravityBroker = serde_json::from_value(serde_json::json!({ "on": true, "models": { "gemini-4-neon": "gemini-4-neon" } })).unwrap();
        assert!(broker.efforts.is_empty());
        let said = serde_json::to_value(&broker).unwrap();
        assert!(said.get("efforts").is_none());
    }

    #[test]
    fn handoff_harness_is_read_from_older_commands() {
        use crate::command::ThreadHandoff;
        use crate::TypedId;
        let thread = crate::ThreadId::from_ulid(ulid::Ulid::from_parts(5, 7));
        let older: ThreadHandoff = serde_json::from_value(serde_json::json!({ "thread": thread, "model": "m" })).unwrap();
        assert_eq!(older.harness, None);
        let said = serde_json::to_value(&older).unwrap();
        assert!(said.get("harness").is_none(), "no harness is not said: {said}");
        let named: ThreadHandoff = serde_json::from_value(serde_json::json!({ "thread": thread, "model": "m", "harness": "antigravity" })).unwrap();
        assert_eq!(named.harness.as_deref(), Some("antigravity"));
        let said = serde_json::to_value(&named).unwrap();
        assert_eq!(said["harness"], "antigravity");
        let again: ThreadHandoff = serde_json::from_value(said).unwrap();
        assert_eq!(again, named);
        let alone: ThreadHandoff = serde_json::from_value(serde_json::json!({ "thread": thread, "harness": "opencode" })).unwrap();
        assert_eq!((alone.model, alone.harness.as_deref()), (None, Some("opencode")));
    }

    use super::*;

    fn found(name: &str) -> FoundModel {
        FoundModel { name: name.into(), ..FoundModel::default() }
    }

    #[test]
    fn small_fast_models_are_told_by_their_ids() {
        for id in ["claude-haiku-4-5", "claude-haiku-5-5", "gpt-5.1-codex-mini", "gpt-6-spark", "gpt-6-luna", "gemini-3.8-flash", "gemini-3.8-flash-lite", "gpt-5-nano", "gemini-4-hydrogen", "gemini-4-hydrogen-low", "gemini-4-argon-high"] {
            let (caps, tier) = default_caps("", id);
            assert_eq!((tier, caps.is_small_fast), (ModelTier::Small, true), "{id}");
        }
        for (id, tier) in [("gemini-4-neon-high", ModelTier::Standard), ("claude-opus-5-5", ModelTier::Large), ("claude-sonnet-5-5", ModelTier::Standard), ("gemini-3.1-pro-high", ModelTier::Large), ("gpt-6", ModelTier::Standard)] {
            let (caps, got) = default_caps("", id);
            assert_eq!((got, caps.is_small_fast), (tier, false), "{id}");
        }
        // An image model is not one for naming threads.
        let (caps, _) = default_caps("", "gemini-3.1-flash-image");
        assert!(!caps.is_small_fast && !caps.supports_tools);
    }

    #[test]
    fn default_caps_follow_the_id_and_the_format() {
        let (claude, _) = default_caps("messages", "claude-sonnet-5-5");
        assert!(claude.supports_tools && claude.supports_reasoning && claude.supports_vision);
        assert_eq!(claude.context_window, Some(1_000_000));
        let (gemini, _) = default_caps("gemini", "gemini-4-neon-high");
        assert_eq!(gemini.context_window, Some(1_000_000));
        // A Gemini named by its codename alone thinks and sees, as Neon does.
        for id in ["gemini-helium", "gemini-helium-xhigh", "gemini-helium-high(high)", "ag/gemini-4-helium", "gemini-lithium-low"] {
            let (caps, _) = default_caps("gemini", id);
            assert!(caps.supports_reasoning && caps.supports_vision && caps.supports_tools, "{id}");
            assert_eq!(caps.context_window, Some(1_000_000), "{id}");
        }
        let (embed, _) = default_caps("responses", "text-embedding-3-large");
        assert!(!embed.supports_tools && !embed.supports_reasoning && !embed.is_small_fast);
        let (unknown, tier) = default_caps("responses", "some-lab/model-x");
        assert_eq!((unknown, tier), (ModelCaps::default(), ModelTier::Standard));
    }

    /// An Anthropic-wire account (`messages`) at a router serves models of
    /// other makers: none of them is taken for Claude.
    #[test]
    fn the_messages_format_never_makes_a_model_claude() {
        for id in ["deepseek/deepseek-v4", "moonshotai/kimi-k2-instruct", "z-ai/glm-5", "qwen/qwen3-coder", "some-lab/model-x"] {
            let (caps, _) = default_caps("messages", id);
            assert!(!caps.supports_vision, "{id}: no vision from the wire");
            assert_ne!(caps.context_window, Some(200_000), "{id}: no Claude window from the wire");
            assert_ne!(caps.context_window, Some(1_000_000), "{id}: no Claude window from the wire");
        }
        let (unknown, _) = default_caps("messages", "some-lab/model-x");
        assert_eq!(unknown, ModelCaps::default());
    }

    #[test]
    fn claude_from_4_6_on_has_a_million_tokens_and_older_ones_200k() {
        for id in ["claude-opus-4-6", "claude-sonnet-4-6", "claude-opus-4-7", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1", "anthropic/claude-sonnet-4.6", "claude-opus-6", "claude-sonnet-4-5[1m]", "claude-sonnet-4[1M]"] {
            assert_eq!(default_caps("messages", id).0.context_window, Some(1_000_000), "{id}");
        }
        for id in ["claude-3-5-sonnet-20241022", "claude-3-7-sonnet", "claude-3-haiku-20240307", "claude-sonnet-4-20250514", "claude-opus-4-1", "claude-opus-4-0", "claude-sonnet-4-5", "claude-haiku-4-5-20251001", "claude-latest"] {
            assert_eq!(default_caps("messages", id).0.context_window, Some(200_000), "{id}");
        }
    }

    #[test]
    fn modern_families_say_what_they_see_and_whether_they_think() {
        // (id, vision, reasoning)
        for (id, vision, reasoning) in [
            ("claude-opus-5-5", true, true),
            ("claude-haiku-5-5", true, true),
            ("claude-3-5-haiku", true, false),
            ("gemini-4-neon-high", true, true),
            ("gemini-3.1-pro", true, true),
            ("gemini-2.5-flash", true, true),
            ("gpt-5.1-codex", true, true),
            ("gpt-6", true, true),
            ("gpt-6-luna", true, true),
            ("o3", true, true),
            ("o3-mini", false, true),
            ("o4-mini", true, true),
            ("x-ai/grok-4-fast-non-reasoning", true, false),
            ("grok-4-fast-reasoning", true, true),
            ("qwen/qwen3-coder", false, false),
            ("qwen/qwen3-235b-a22b-instruct-2507", false, false),
            ("qwen/qwen3-235b-a22b-thinking-2507", false, true),
            ("o4-mini", true, true),
            ("moonshotai/kimi-k3", true, true),
            ("moonshotai/kimi-k2.5", true, false),
            ("moonshotai/kimi-k2-thinking", false, true),
            ("z-ai/glm-5", false, true),
            ("z-ai/glm-4.5v", true, true),
            ("deepseek/deepseek-v4", false, true),
            ("deepseek-r1", false, true),
            ("muse-spark", true, true),
            ("qwen/qwen3-vl-235b", true, true),
            ("gpt-oss-120b", false, true),
            ("gpt-3.5-turbo", false, false),
            ("claude-2.1", false, false),
        ] {
            let (caps, _) = default_caps("", id);
            assert_eq!((caps.supports_vision, caps.supports_reasoning), (vision, reasoning), "{id}");
        }
        // Not chat models: neither.
        for id in ["text-embedding-3-large", "gemini-3.1-flash-image", "gpt-image-2", "whisper-1"] {
            let (caps, _) = default_caps("", id);
            assert!(!caps.supports_vision && !caps.supports_reasoning && !caps.supports_tools, "{id}");
        }
    }

    #[test]
    fn every_muse_code_model_thinks_and_sees_and_is_muses() {
        // As Muse Code 1.4.28's `model/list` names them.
        for id in ["muse-wonder-1.0", "muse-wonder-full-1.0", "muse-ember-1.1", "muse-ember-1.0", "muse-spark-1.3", "muse-spark-1.2"] {
            let (caps, _) = default_caps("", id);
            assert!(caps.supports_reasoning, "{id} thinks");
            assert!(caps.supports_vision, "{id} sees");
            assert!(caps.supports_tools, "{id} calls tools");
            assert_eq!(model_family(id), Some("muse"), "{id}");
            assert_eq!(vendor_of_harness("muse"), model_family(id), "{id} runs in Muse Code");
        }
    }

    #[test]
    fn found_models_are_indexed_on_kept_off_where_turned_off_and_dropped_when_gone() {
        let mut c = Catalog::seeded(&BTreeMap::from([("claude-old".into(), "".into())]), ModelSource::Discovered, "messages");
        c.models.insert("mine".into(), entry("mine-1", ModelSource::Custom, true, None, "messages"));
        c.merge(&[found("claude-opus-5-5"), found("claude-haiku-5-5")], true, "messages");
        // The seed, not listed, is gone; the member's own stays.
        assert_eq!(c.models.keys().collect::<Vec<_>>(), ["claude-haiku-5-5", "claude-opus-5-5", "mine"]);
        assert!(c.models.values().all(|m| m.enabled));
        // Turned off, and caps set by hand: found again, both kept.
        c.models.get_mut("claude-opus-5-5").unwrap().enabled = false;
        let haiku = c.models.get_mut("claude-haiku-5-5").unwrap();
        haiku.caps.supports_vision = false;
        haiku.caps_set = true;
        c.merge(&[found("claude-opus-5-5"), FoundModel { supports_vision: Some(true), ..found("claude-haiku-5-5") }, found("claude-fable-5-2")], true, "messages");
        assert!(!c.models["claude-opus-5-5"].enabled);
        assert!(!c.models["claude-haiku-5-5"].caps.supports_vision);
        assert!(c.models["claude-fable-5-2"].enabled);
        assert_eq!(c.enabled().keys().collect::<Vec<_>>(), ["claude-fable-5-2", "claude-haiku-5-5", "mine"]);
        // Nothing listed changes nothing.
        let before = c.clone();
        c.merge(&[], true, "messages");
        assert_eq!(c, before);
        // Offered, off: an API provider's list.
        let mut api = Catalog::seeded(&BTreeMap::from([("gpt-6".into(), "".into())]), ModelSource::Custom, "responses");
        api.merge(&[found("gpt-6"), found("gpt-6-mini")], false, "responses");
        assert!(api.models["gpt-6"].enabled && !api.models["gpt-6-mini"].enabled);
        assert_eq!((api.models["gpt-6"].source, api.models["gpt-6-mini"].source), (ModelSource::Custom, ModelSource::Discovered));
        // Listed under its id: the model named by hand, not another.
        let mut routed = Catalog::seeded(&BTreeMap::from([("claude-x".into(), "router/claude-x".into())]), ModelSource::Custom, "messages");
        routed.merge(&[found("router/claude-x"), found("router/other")], false, "messages");
        assert_eq!(routed.models.keys().collect::<Vec<_>>(), ["claude-x", "router/other"]);
    }

    #[test]
    fn following_models_turns_found_ones_off_and_drops_hand_named_ones() {
        let mut c = Catalog::default();
        c.merge(&[found("a"), found("b")], true, "");
        c.models.insert("mine".into(), entry("mine", ModelSource::Custom, true, None, ""));
        c.models.insert("mine-off".into(), entry("mine-off", ModelSource::Custom, false, None, ""));
        c.follow(&BTreeMap::from([("a".into(), "a".into()), ("new".into(), "new-1".into())]), "");
        assert!(c.models["a"].enabled && !c.models["b"].enabled);
        assert!(!c.models.contains_key("mine"));
        // One named by hand and already off stays, off.
        assert!(!c.models["mine-off"].enabled);
        assert_eq!((c.models["new"].source, c.models["new"].id.as_str()), (ModelSource::Custom, "new-1"));
    }

    #[test]
    fn the_small_model_is_the_maps_at_the_effort_for_its_use_else_the_default() {
        let mut claude = Catalog::default();
        claude.merge(&[found("claude-haiku-4-5"), found("claude-haiku-5-5"), found("claude-opus-5-5")], true, "messages");
        let mut codex = Catalog::default();
        codex.merge(&[found("gpt-6-sol"), found("gpt-6-luna"), found("gpt-5.1-codex-mini")], true, "responses");
        // Antigravity splits efforts into slugs (and ids with an effort).
        let mut ag = Catalog::default();
        ag.merge(
            &[
                FoundModel { id: "gemini-4-hydrogen-low(low)".into(), ..found("gemini-4-hydrogen-low") },
                FoundModel { id: "gemini-4-hydrogen-high(high)".into(), ..found("gemini-4-hydrogen-high") },
                FoundModel { id: "gemini-4-hydrogen-xhigh(xhigh)".into(), ..found("gemini-4-hydrogen-xhigh") },
                found("gemini-4-hydrogen-image"),
                found("gemini-3.8-flash"),
            ],
            true,
            "gemini",
        );
        let accounts = [
            AutoAccount { name: "Claude Max", provider: "claude", usable: true, catalog: &claude },
            AutoAccount { name: "Codex Pro", provider: "codex", usable: true, catalog: &codex },
            AutoAccount { name: "Antigravity", provider: "google-antigravity", usable: true, catalog: &ag },
        ];
        let efforts = |model: &str| -> Vec<String> {
            match model {
                "claude-haiku-5-5" => vec!["low".into(), "medium".into(), "high".into()],
                "gpt-6-luna" => vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
                "helper" => vec!["low".into(), "max".into()],
                _ => Vec::new(),
            }
        };
        let default = crate::rows::DefaultModel { model: "helper".into(), harness: Some("opencode".into()), effort: None, speed: None };
        let at = |u, f| {
            let m = auto_model(u, f, &accounts, &efforts, Some(&default)).unwrap();
            (m.source, m.account, m.model, m.effort)
        };
        let some = |s: &str| Some(s.to_owned());
        assert_eq!(at(AutoUse::Naming, Some("claude")), (AutoSource::Map, some("Claude Max"), "claude-haiku-5-5".into(), some("low")));
        assert_eq!(at(AutoUse::Memory, Some("claude")), (AutoSource::Map, some("Claude Max"), "claude-haiku-5-5".into(), some("medium")));
        assert_eq!(at(AutoUse::Naming, Some("codex")), (AutoSource::Map, some("Codex Pro"), "gpt-6-luna".into(), some("low")));
        assert_eq!(at(AutoUse::Memory, Some("codex")), (AutoSource::Map, some("Codex Pro"), "gpt-6-luna".into(), some("medium")));
        assert_eq!(at(AutoUse::Naming, Some("gemini")), (AutoSource::Map, some("Antigravity"), "gemini-4-hydrogen-low".into(), some("low")));
        // No `medium` slug: the least above it.
        assert_eq!(at(AutoUse::Memory, Some("gemini")), (AutoSource::Map, some("Antigravity"), "gemini-4-hydrogen-high".into(), some("high")));
        // A harness of no provider's: the default model, low for naming;
        // for memory the least above medium it offers.
        assert_eq!(at(AutoUse::Naming, None), (AutoSource::Default, None, "helper".into(), some("low")));
        assert_eq!(at(AutoUse::Memory, None), (AutoSource::Default, None, "helper".into(), some("max")));
        // Not guessed: a family whose mapped model is off, or not served,
        // falls back to the default; no other small model is taken.
        claude.models.get_mut("claude-haiku-5-5").unwrap().enabled = false;
        let accounts = [AutoAccount { name: "Claude Max", provider: "claude", usable: true, catalog: &claude }];
        let m = auto_model(AutoUse::Naming, Some("claude"), &accounts, &efforts, Some(&default)).unwrap();
        assert_eq!((m.source, m.model.as_str()), (AutoSource::Default, "helper"));
        // Memory with efforts unknown: `medium`.
        let bare = crate::rows::DefaultModel { model: "unknown".into(), harness: None, effort: None, speed: None };
        assert_eq!(auto_model(AutoUse::Memory, None, &[], &efforts, Some(&bare)).unwrap().effort.as_deref(), Some("medium"));
        // A plain hydrogen with its efforts on its Model row.
        let mut plain = Catalog::default();
        plain.merge(&[found("gemini-4-hydrogen")], true, "gemini");
        let accounts = [AutoAccount { name: "G", provider: "google-antigravity", usable: true, catalog: &plain }];
        let m = auto_model(AutoUse::Memory, Some("gemini"), &accounts, &|_| vec!["low".into(), "high".into()], None).unwrap();
        assert_eq!((m.model.as_str(), m.effort.as_deref()), ("gemini-4-hydrogen", Some("high")));
        // No default model and nothing mapped: nothing.
        assert!(auto_model(AutoUse::Naming, None, &[], &efforts, None).is_none());
        assert_eq!(harness_family("opencode"), None);
        assert_eq!(harness_family("antigravity"), Some("gemini"));
    }

    /// The owner's map (2026-11-30), kept in one place: every harness's
    /// small model and every provider family's read from it, and the
    /// efforts Naming and Memory run at follow one rule.
    #[test]
    fn the_one_small_model_map_is_the_owners() {
        assert_eq!(SMALL_MODEL_MAP, &[("claude", "claude-haiku-5-5"), ("codex", "gpt-6-luna"), ("gemini", "gemini-4-hydrogen")]);
        for (harness, model) in crate::settings::SMALL_MODELS {
            assert_eq!(crate::settings::small_model_of(harness), Some(model), "{harness}");
            assert_eq!(harness_small_model(harness), Some(model), "{harness}");
        }
        for harness in ["opencode", "pi", "muse", "aider"] {
            assert_eq!(harness_small_model(harness), None, "{harness}: the workspace's default model");
        }
        for (provider, model) in [("anthropic", "claude-haiku-5-5"), ("openai", "gpt-6-luna"), ("google-antigravity", "gemini-4-hydrogen"), ("openrouter", "")] {
            assert_eq!(provider_family(provider).and_then(mapped_small_model).unwrap_or_default(), model, "{provider}");
        }
        let efforts = |e: &[&str]| e.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        use crate::rows::SystemJob::{Recall, Titles};
        for (offered, naming, memory, said) in [
            (efforts(&[]), Some("low"), Some("medium"), Some("medium")),
            (efforts(&["low", "medium", "high", "xhigh", "max"]), Some("low"), Some("medium"), Some("medium")),
            (efforts(&["medium", "high"]), Some("medium"), Some("medium"), Some("medium")),
            (efforts(&["high", "xhigh"]), Some("high"), Some("high"), Some("high")),
            (efforts(&["minimal", "low"]), Some("low"), Some("low"), Some("low")),
            (efforts(&["fast", "deep"]), None, None, None),
        ] {
            assert_eq!(crate::settings::job_effort(Titles, &offered).as_deref(), naming, "{offered:?}");
            assert_eq!(use_effort(AutoUse::Naming, &offered).as_deref(), naming, "{offered:?}");
            // Settings and the hub agree: one effort, `medium` or the nearest.
            assert_eq!(crate::settings::job_effort(Recall, &offered).as_deref(), memory, "{offered:?}");
            assert_eq!(use_effort(AutoUse::Memory, &offered).as_deref(), said, "{offered:?}");
        }
    }

    #[test]
    fn model_sources_of_harnesses_and_providers() {
        for h in ["claude-code", "codex", "antigravity", "muse", "Muse-Code"] {
            assert_eq!(harness_model_source(h), ModelSource::Discovered, "{h}");
        }
        for h in ["opencode", "pi", "aider", "acp.gemini", "gemini-cli"] {
            assert_eq!(harness_model_source(h), ModelSource::Custom, "{h}");
        }
        assert_eq!(provider_model_source("claude"), ModelSource::Discovered);
        // An OpenCode sign-in's models are discovered at the hub; the OpenCode
        // harness itself still runs models named by hand on API providers too.
        for p in ["opencode", "OpenCode", "opencode-go", "opencode-zen"] {
            assert_eq!(provider_model_source(p), ModelSource::Discovered, "{p}");
        }
        assert_eq!(provider_model_source("api-opencode"), ModelSource::Custom, "OpenCode Zen's API preset is named by hand");
        // A Muse Code sign-in's models are Meta's list, asked for at the hub;
        // Meta's API preset is named by hand.
        for p in ["muse", "Muse-Code", "meta"] {
            assert_eq!(provider_model_source(p), ModelSource::Discovered, "{p}");
        }
        assert_eq!(provider_model_source("api-meta"), ModelSource::Custom, "Meta's API preset is named by hand");
        assert_eq!(provider_model_source("api-openrouter"), ModelSource::Custom);
        assert_eq!(provider_model_source("google-gemini-cli"), ModelSource::Custom, "Gemini CLI's sign-in is retired");
    }

    #[test]
    fn modern_families_reason_by_their_ids_and_old_ones_are_known_not_to() {
        for id in ["ergo-2", "deepseek-v4", "deepseek/deepseek-v4-pro", "ling-3-plus", "kimi-k3", "moonshot/kimi-k3-thinking", "qwen4-coder", "qwen-4-max", "glm-5", "z-ai/glm-5.1", "claude-opus-5-5", "gpt-6-codex"] {
            let (caps, _) = default_caps("responses", id);
            assert!(caps.supports_reasoning, "{id}");
            assert!(!known_non_reasoning(id), "{id}");
        }
        for id in ["gpt-3.5-turbo", "gpt-4", "gpt-4-turbo", "gpt-4o", "openai/gpt-4o-mini", "gpt-4.1", "gpt-5-chat-latest", "gpt-5.1-chat", "surplus-gpt-5-chat-latest", "ag-gpt-5.1-chat-latest", "claude-2.1", "claude-instant-1", "claude-3-5-sonnet", "claude-3-opus", "gemini-1.5-pro", "gemini-2.0-flash", "gemini-pro-vision", "text-embedding-3-large", "whisper-1"] {
            assert!(known_non_reasoning(id), "{id}");
        }
        // Of no known family, or one that thinks: not known not to.
        for id in ["some-lab/model-x", "claude-3-7-sonnet", "claude-3.7-sonnet", "gemini-2.0-flash-thinking-exp", "o3", "gpt-5", "gemini-2.5-pro", "kimi-k2"] {
            assert!(!known_non_reasoning(id), "{id}");
        }
    }

    #[test]
    fn found_caps_are_kept_with_whether_the_provider_said_them() {
        let mut c = Catalog::default();
        c.merge(
            &[
                FoundModel { context_window: Some(1_000_000), max_output_tokens: Some(64_000), supports_reasoning: Some(true), supports_vision: Some(false), ..found("claude-opus-5-5") },
                FoundModel { max_output_tokens: Some(CONTEXT_WINDOW_MOST + 1), ..found("plain") },
            ],
            true,
            "messages",
        );
        let opus = &c.models["claude-opus-5-5"];
        assert_eq!((opus.caps.context_window, opus.caps.max_output_tokens), (Some(1_000_000), Some(64_000)));
        assert!(opus.reasoning_known && opus.vision_known && opus.caps.supports_reasoning && !opus.caps.supports_vision);
        let plain = &c.models["plain"];
        assert_eq!(plain.caps.max_output_tokens, None, "past the most taken");
        assert!(!plain.reasoning_known && !plain.vision_known);
        // Found again without word on them: no longer known.
        c.merge(&[found("claude-opus-5-5"), found("plain")], true, "messages");
        assert!(!c.models["claude-opus-5-5"].reasoning_known);
        // Old rows, without the fields, read.
        let old: CatalogModel = serde_json::from_value(serde_json::json!({ "id": "x", "source": "custom", "enabled": true, "caps": { "supports_tools": true, "supports_reasoning": false, "supports_vision": false } })).unwrap();
        assert!(!old.reasoning_known && !old.vision_known && old.caps.max_output_tokens.is_none());
        let said = serde_json::to_value(&old).unwrap();
        assert!(said.get("reasoning_known").is_none() && said["caps"].get("max_output_tokens").is_none());
    }

    #[test]
    fn gateway_caps_fill_only_what_is_missing() {
        let mut a = GatewayModelCaps { context_window: Some(200_000), supports_reasoning: Some(false), ..Default::default() };
        assert!(!a.is_empty() && GatewayModelCaps::default().is_empty());
        a.fill_missing(&GatewayModelCaps { context_window: Some(1), max_output_tokens: Some(32_000), supports_reasoning: Some(true), supports_vision: Some(true), supports_tools: None, ..Default::default() });
        assert_eq!(a, GatewayModelCaps { context_window: Some(200_000), max_output_tokens: Some(32_000), supports_reasoning: Some(false), supports_vision: Some(true), supports_tools: None, ..Default::default() });
        let said = serde_json::to_value(GatewayModelCaps { max_output_tokens: Some(9), ..Default::default() }).unwrap();
        assert_eq!(said, serde_json::json!({ "max_output_tokens": 9 }));
    }

    /// An API provider's model named by hand takes what the provider lists
    /// it can do, staying named by hand and on, unless a member set its
    /// caps: those stay as the member left them.
    #[test]
    fn a_hand_named_api_model_takes_the_providers_caps_unless_a_member_set_them() {
        let mut api = Catalog::seeded(&BTreeMap::from([("lab".into(), "lab/v4".into()), ("mine".into(), "lab/mine".into())]), ModelSource::Custom, "responses");
        api.models.get_mut("mine").unwrap().apply_patch(&ModelCapsPatch { context_window: Some(64_000), supports_vision: Some(true), ..Default::default() });
        let mine_before = api.models["mine"].clone();
        let said = |id: &str| FoundModel {
            id: id.into(),
            context_window: Some(163_840),
            max_output_tokens: Some(65_536),
            supports_reasoning: Some(true),
            supports_vision: Some(false),
            supports_tools: Some(false),
            display_name: Some("Lab V4".into()),
            ..found(id)
        };
        api.merge(&[said("lab/v4"), said("lab/mine")], false, "responses");
        let lab = &api.models["lab"];
        assert_eq!((lab.source, lab.enabled, lab.id.as_str(), lab.display_name.as_deref()), (ModelSource::Custom, true, "lab/v4", Some("Lab V4")));
        assert_eq!((lab.caps.context_window, lab.caps.max_output_tokens), (Some(163_840), Some(65_536)));
        assert_eq!((lab.caps.supports_reasoning, lab.caps.supports_vision, lab.caps.supports_tools), (true, false, false));
        assert!(lab.reasoning_known && lab.vision_known && lab.tools_known && !lab.caps_set);
        // The member's own: only a name for people where it had none.
        let mine = &api.models["mine"];
        assert_eq!(mine.display_name.as_deref(), Some("Lab V4"));
        assert_eq!((mine.source, mine.enabled, &mine.caps, mine.caps_set), (ModelSource::Custom, true, &mine_before.caps, true));
        assert!(mine.vision_known && !mine.reasoning_known && !mine.tools_known);
        // Nothing listed for the other ids under their names: offered, off.
        assert_eq!(api.models.len(), 2);
    }

    /// A member's patch sets what it names and makes only that known.
    #[test]
    fn a_patch_makes_known_only_what_it_names() {
        let mut m = entry("ergo-next", ModelSource::Custom, true, None, "responses");
        m.apply_patch(&ModelCapsPatch { context_window: Some(200_000), ..Default::default() });
        assert!(m.caps_set && !m.reasoning_known && !m.vision_known && !m.tools_known);
        assert_eq!(m.caps.context_window, Some(200_000));
        m.apply_patch(&ModelCapsPatch { supports_tools: Some(false), ..Default::default() });
        assert!(m.tools_known && !m.caps.supports_tools && !m.reasoning_known);
        m.apply_patch(&ModelCapsPatch { supports_reasoning: Some(false), supports_vision: Some(false), ..Default::default() });
        assert!(m.reasoning_known && m.vision_known && m.tools_known);
        // Found with tools said: known.
        let mut c = Catalog::default();
        c.merge(&[FoundModel { supports_tools: Some(true), ..found("x") }], true, "");
        assert!(c.models["x"].tools_known);
        // Old rows, without the field, read.
        let old: CatalogModel = serde_json::from_value(serde_json::json!({ "id": "x", "source": "custom", "enabled": true, "caps": { "supports_tools": true, "supports_reasoning": false, "supports_vision": false } })).unwrap();
        assert!(!old.tools_known);
        assert!(serde_json::to_value(&old).unwrap().get("tools_known").is_none());
    }

    /// Older families never said to reason by their names, and the
    /// ceilings of capped families kept so a harness never asks past them.
    #[test]
    fn older_families_carry_their_ceilings_and_never_reason_by_their_names() {
        for id in ["claude-3-5-sonnet", "claude-3-opus", "gpt-5-chat-latest", "gemini-1.5-pro", "anthropic/claude-3.5-sonnet", "gpt-5.1-chat", "surplus-gpt-5-chat-latest", "ag-gpt-5.1-chat-latest"] {
            let (caps, _) = default_caps("responses", id);
            assert!(!caps.supports_reasoning, "{id}");
        }
        let limits = |format: &str, id: &str| {
            let (caps, _) = default_caps(format, id);
            (caps.context_window, caps.max_output_tokens)
        };
        for (format, id, want) in [
            ("responses", "gpt-4o", (Some(128_000), Some(16_384))),
            ("responses", "openai/gpt-4o-mini", (Some(128_000), Some(16_384))),
            ("responses", "gpt-5-chat-latest", (Some(128_000), Some(16_384))),
            ("responses", "gpt-6-chat", (Some(128_000), Some(16_384))),
            ("responses", "surplus-gpt-5-chat-latest", (Some(128_000), Some(16_384))),
            ("responses", "ag-gpt-5.1-chat-latest", (Some(128_000), Some(16_384))),
            ("responses", "gpt-5", (Some(400_000), None)),
            ("responses", "gpt-6-codex", (Some(400_000), None)),
            ("responses", "gpt-4.1", (Some(1_000_000), Some(32_768))),
            ("responses", "gpt-4.1-mini", (Some(1_000_000), Some(32_768))),
            ("responses", "gpt-4-turbo", (None, Some(4_096))),
            ("responses", "gpt-4", (None, Some(4_096))),
            ("responses", "gpt-3.5-turbo", (None, Some(4_096))),
            ("messages", "claude-3-opus", (Some(200_000), Some(4_096))),
            ("messages", "claude-3-haiku-20240307", (Some(200_000), Some(4_096))),
            ("messages", "claude-3-5-sonnet", (Some(200_000), Some(8_192))),
            ("messages", "claude-3.5-haiku", (Some(200_000), Some(8_192))),
            ("messages", "claude-3-7-sonnet", (Some(200_000), None)),
            ("messages", "claude-opus-5-5", (Some(1_000_000), None)),
            ("messages", "claude-sonnet-4-6", (Some(1_000_000), None)),
            ("messages", "claude-sonnet-4-5", (Some(200_000), None)),
            ("messages", "claude-2.1", (None, Some(4_096))),
            ("gemini", "gemini-1.5-pro", (Some(1_000_000), Some(8_192))),
            ("gemini", "gemini-2.0-flash", (Some(1_000_000), Some(8_192))),
            ("gemini", "gemini-2.5-pro", (Some(1_000_000), None)),
            ("gemini", "gemini-4-neon-high", (Some(1_000_000), None)),
            ("responses", "deepseek-v4", (None, None)),
            ("responses", "ling-3", (None, None)),
            ("responses", "kimi-k3", (None, None)),
            ("responses", "ergo", (None, None)),
            ("responses", "custom-model-x", (None, None)),
            ("responses", "text-embedding-3-large", (None, None)),
        ] {
            assert_eq!(limits(format, id), want, "{id}");
        }
        // What a provider says, or a member sets, wins over the ceiling.
        let mut c = Catalog::default();
        c.merge(&[FoundModel { context_window: Some(64_000), max_output_tokens: Some(2_048), ..found("gpt-4o") }], true, "responses");
        assert_eq!((c.models["gpt-4o"].caps.context_window, c.models["gpt-4o"].caps.max_output_tokens), (Some(64_000), Some(2_048)));
        let m = c.models.get_mut("gpt-4o").unwrap();
        m.apply_patch(&ModelCapsPatch { max_output_tokens: Some(0), ..Default::default() });
        assert_eq!(m.caps.max_output_tokens, None);
    }

    #[test]
    fn caps_patches_set_what_they_name() {
        let caps = ModelCapsPatch { max_output_tokens: Some(8_000), ..Default::default() }.apply(ModelCaps::default());
        assert_eq!(caps.max_output_tokens, Some(8_000));
        let caps = ModelCapsPatch { max_output_tokens: Some(0), ..Default::default() }.apply(caps);
        assert_eq!(caps.max_output_tokens, None);
        let caps = ModelCapsPatch { supports_tools: Some(false), context_window: Some(0), ..Default::default() }.apply(ModelCaps { context_window: Some(9), ..ModelCaps::default() });
        assert_eq!(caps, ModelCaps { supports_tools: false, context_window: None, ..ModelCaps::default() });
    }

    #[test]
    fn a_list_of_input_modalities_says_which_media_a_model_takes() {
        let all = media_said(["text", "image", "pdf", "audio", "video"], false);
        assert_eq!(all, MediaSaid { pdf: Some(true), audio: Some(true), video: Some(true) });
        assert_eq!(media_said(["TEXT", "Document"], false), MediaSaid { pdf: Some(true), audio: Some(false), video: Some(false) });
        // `file` is a PDF in OpenRouter's list alone.
        assert_eq!(media_said(["text", "file"], true).pdf, Some(true));
        assert_eq!(media_said(["text", "file"], false).pdf, Some(false));
        // A list that names none of them says each is not taken; an empty
        // one says nothing.
        assert_eq!(media_said(["text", "image"], false), MediaSaid { pdf: Some(false), audio: Some(false), video: Some(false) });
        assert_eq!(media_said([], false), MediaSaid::default());
        assert_eq!([canonical_modality(" Images "), canonical_modality("document"), canonical_modality("file"), canonical_modality("smell")], [Some("image"), Some("pdf"), None, None]);
    }

    /// PDFs, audio and video are never guessed from an id; a provider's
    /// word is kept through what is found again, and a member's over it.
    #[test]
    fn media_are_never_guessed_and_what_was_said_of_them_is_kept() {
        for id in ["claude-opus-5-5", "gemini-4-neon", "gpt-6.1-terra", "muse-spark-1.3"] {
            let (caps, _) = default_caps("", id);
            assert!(!caps.supports_pdf && !caps.supports_audio && !caps.supports_video, "{id}");
        }
        let neon = FoundModel { supports_pdf: Some(true), supports_audio: Some(true), supports_video: Some(false), ..found("gemini-4-neon") };
        let mut c = Catalog::default();
        c.merge(std::slice::from_ref(&neon), true, "gemini");
        let m = &c.models["gemini-4-neon"];
        assert!(m.caps.supports_pdf && m.caps.supports_audio && !m.caps.supports_video);
        assert!(m.pdf_known && m.audio_known && m.video_known);
        // Found again saying nothing of them: nothing known now.
        c.merge(&[found("gemini-4-neon")], true, "gemini");
        let m = &c.models["gemini-4-neon"];
        assert!(!m.caps.supports_pdf && !m.pdf_known);
        // A member's word is kept through what is found again.
        c.merge(std::slice::from_ref(&neon), true, "gemini");
        c.models.get_mut("gemini-4-neon").unwrap().apply_patch(&ModelCapsPatch { supports_audio: Some(false), supports_video: Some(true), ..Default::default() });
        c.merge(&[found("gemini-4-neon")], true, "gemini");
        let m = &c.models["gemini-4-neon"];
        assert!(m.caps.supports_pdf && !m.caps.supports_audio && m.caps.supports_video, "{:?}", m.caps);
        assert!(m.pdf_known && m.audio_known && m.video_known && m.caps_set);
        // A patch naming only a limit says nothing of them.
        let mut plain = c.models["gemini-4-neon"].clone();
        plain.pdf_known = false;
        plain.apply_patch(&ModelCapsPatch { context_window: Some(64_000), ..Default::default() });
        assert!(!plain.pdf_known);
    }

    /// A catalog written before media were known reads back as before, and
    /// says nothing of them when written again (nothing new on the wire).
    #[test]
    fn an_older_catalog_entry_reads_back_taking_no_media() {
        let old: CatalogModel = serde_json::from_value(serde_json::json!({ "id": "x", "source": "custom", "enabled": true, "caps": { "supports_tools": true, "supports_reasoning": false, "supports_vision": true } })).unwrap();
        assert!(!old.caps.supports_pdf && !old.caps.supports_audio && !old.caps.supports_video);
        assert!(!old.pdf_known && !old.audio_known && !old.video_known);
        let written = serde_json::to_value(&old).unwrap();
        for key in ["supports_pdf", "supports_audio", "supports_video"] {
            assert!(written["caps"].get(key).is_none(), "{key}");
        }
        for key in ["pdf_known", "audio_known", "video_known"] {
            assert!(written.get(key).is_none(), "{key}");
        }
        let found: FoundModel = serde_json::from_value(serde_json::json!({ "name": "x" })).unwrap();
        assert_eq!((found.supports_pdf, found.supports_audio, found.supports_video), (None, None, None));
    }

    #[test]
    fn a_gateway_says_the_input_modalities_it_knows() {
        assert_eq!(GatewayModelCaps::default().input_modalities(), None, "nothing known: nothing said");
        assert_eq!(GatewayModelCaps { supports_vision: Some(false), ..Default::default() }.input_modalities(), Some(vec!["text"]));
        assert_eq!(GatewayModelCaps { supports_vision: Some(true), supports_pdf: Some(false), ..Default::default() }.input_modalities(), Some(vec!["text", "image"]));
        let all = GatewayModelCaps { supports_vision: Some(true), supports_pdf: Some(true), supports_audio: Some(true), supports_video: Some(true), ..Default::default() };
        assert_eq!(all.input_modalities(), Some(vec!["text", "image", "pdf", "audio", "video"]));
        assert_eq!(GatewayModelCaps { supports_pdf: Some(true), ..Default::default() }.input_modalities(), None, "whether it sees is not known: no list that would say it does not");
        let mut some = GatewayModelCaps { supports_pdf: Some(false), ..Default::default() };
        some.fill_missing(&all);
        assert_eq!((some.supports_pdf, some.supports_audio), (Some(false), Some(true)), "what is known here stays");
    }
}
