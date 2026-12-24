//! What pill.dev and a plugin say to each other: JSON-RPC 2.0, one message
//! per line on the plugin's standard input and output. Its standard error
//! is its log.
//!
//! Calls from pill.dev: `configure`, `health` (required), `send`,
//! `list_voices`, `resolve`, `pair_start`, `pair_finish`, `pair_cancel`,
//! `webhook`, `stop`, from spec 2 `fetch_media` and `backfill`, and where
//! the plugin declares the feature, `edit`, `delete`, `location` and
//! `request_location`. Notifications
//! from the plugin: `received`, `delivered`, `read`, `health_changed`, and
//! from spec 2 `status`, `membership` and `typing`.
//!
//! Spec 2 keeps every spec-1 shape and adds fields: a `received` names its
//! conversation (1:1 or a group), what it is (`message`, `reaction`,
//! `edit`, `unsend`), how it travelled (`rich` or `basic`) and its files
//! by an opaque `media_ref` the host gives back to `fetch_media`, never by
//! an address the host would fetch itself.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::manifest::{Address, PartKind};

pub mod method {
    pub const CONFIGURE: &str = "configure";
    pub const HEALTH: &str = "health";
    pub const SEND: &str = "send";
    pub const LIST_VOICES: &str = "list_voices";
    pub const RESOLVE: &str = "resolve";
    pub const PAIR_START: &str = "pair_start";
    pub const PAIR_FINISH: &str = "pair_finish";
    /// Optional: a plugin that does not know it has its link run out by
    /// itself.
    pub const PAIR_CANCEL: &str = "pair_cancel";
    pub const WEBHOOK: &str = "webhook";
    pub const STOP: &str = "stop";
    pub const RECEIVED: &str = "received";
    pub const DELIVERED: &str = "delivered";
    pub const READ: &str = "read";
    pub const HEALTH_CHANGED: &str = "health_changed";
    /// Spec 2.
    pub const FETCH_MEDIA: &str = "fetch_media";
    pub const BACKFILL: &str = "backfill";
    pub const STATUS: &str = "status";
    pub const MEMBERSHIP: &str = "membership";
    pub const TYPING: &str = "typing";
    /// Spec 2, where the conversation has the `edit` feature.
    pub const EDIT: &str = "edit";
    /// Spec 2, where the conversation has the `delete` feature.
    pub const DELETE: &str = "delete";
    /// Spec 2, where 1:1 conversations have the `location_read` feature:
    /// the latest location a contact shares with the line.
    pub const LOCATION: &str = "location";
    /// Spec 2, where 1:1 conversations have the `location_request`
    /// feature: ask a contact to share their location with the line.
    pub const REQUEST_LOCATION: &str = "request_location";
    /// Spec 2, where the manifest says `profile_photo`: set (or, with no
    /// `path`, clear) the picture the line or bot shows its contacts.
    pub const SET_PROFILE_PHOTO: &str = "set_profile_photo";
}

pub use pill_proto::assistant::{InboundEvent, Transport};

use crate::manifest::ConversationKind;

/// Error codes a plugin answers with, beside JSON-RPC's own.
pub mod code {
    /// The method is one it does not do.
    pub const NOT_SUPPORTED: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    /// The address cannot be reached on this channel.
    pub const UNREACHABLE: i64 = 1001;
    /// The provider refused its sign-in.
    pub const AUTH_FAILED: i64 = 1002;
    /// The provider's limit, or the host's own for the channel
    /// (`limits.per_minute`); `data.retry_after_ms` says when to try again.
    pub const RATE_LIMITED: i64 = 1003;
    /// The provider failed; the words say how.
    pub const PROVIDER: i64 = 1004;
    /// The host refused it before the plugin saw it: not declared, not
    /// allowed, or over a limit.
    pub const REFUSED: i64 = 1005;
    /// The host's, never a plugin's: the provider may or may not have
    /// taken a message (spec 2 `uncertain`). Nothing after it was sent;
    /// send the reply again with the same idempotency key, which never
    /// lands a message twice.
    pub const UNCERTAIN: i64 = 1006;
    /// The host's, never a plugin's: the channel's plugin is not running
    /// now (stopped, or being started again). Nothing was sent; the same
    /// call may go once it is back.
    pub const NOT_RUNNING: i64 = 1007;
}

/// An address on a channel: its kind and the address itself.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Target {
    pub kind: Address,
    pub address: String,
}

/// One part of a message.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Part {
    pub kind: PartKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Where a file is, for a voice note, an image or a file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// A file's bytes, in base64, when there is no address for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    /// Spec 2, in: the plugin's opaque reference to a file, given back to
    /// `fetch_media`. The host never fetches a plugin's address itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_ref: Option<String>,
    /// Spec 2, out: a file the host put where the plugin may read it, to
    /// upload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// Spec 2, in: when the provider lets go of the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lat: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lon: Option<f64>,
    /// A location's accuracy, in meters (finite, never negative).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accuracy: Option<f64>,
    /// When a location was fixed, in epoch milliseconds, where the
    /// provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
    /// The message a reaction or a read receipt is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
    /// A `card` part's card: an iMessage app card (Photon's mini app,
    /// Sendblue's `app_card`) opening its `pill.link` page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<CardPart>,
}

/// A card sent as a native app card where the line carries one
/// (`send: ["card"]`): its page, the bubble's words (already cleaned by
/// [`crate::card_text::card_layout`], and cleaned again by the plugin),
/// and, to change one sent before in place, the provider's id `send`
/// answered for it. Which app opens it is the line's own setting.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardPart {
    /// The card's `https://` page, handed to the app when it is tapped.
    pub url: String,
    /// Pill's id of the card (`crd_...`), for the plugin's log alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub layout: CardLayout,
    /// Render the app's live view inline where it is installed.
    #[serde(default)]
    pub live: bool,
    /// The provider's id of the card message this one changes in place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update_of: Option<String>,
}

/// An app card's bubble, Apple's `MSMessageTemplateLayout` slots.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardLayout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subcaption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trailing_caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trailing_subcaption: Option<String>,
    /// What a notification or a surface that draws no card says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// A public `https://` preview picture (the card's `og.png`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
}

impl CardLayout {
    /// The layout as a bubble may show it: each field cleaned
    /// ([`crate::card_text::card_layout`]), none when no caption is left.
    pub fn cleaned(&self) -> Option<CardLayout> {
        let text = crate::card_text::CardText {
            caption: self.caption.clone(),
            subcaption: self.subcaption.clone(),
            trailing_caption: self.trailing_caption.clone(),
            trailing_subcaption: self.trailing_subcaption.clone(),
            summary: self.summary.clone(),
        };
        let clean = crate::card_text::card_layout(&text)?;
        let image_url = self.image_url.clone().filter(|url| url.starts_with("https://") && url.len() <= 2048);
        Some(CardLayout { caption: clean.caption, subcaption: clean.subcaption, trailing_caption: clean.trailing_caption, trailing_subcaption: clean.trailing_subcaption, summary: clean.summary, image_url })
    }
}

impl CardPart {
    /// Whether it may go: an `https://` page of a sane length, and a
    /// bubble with a caption left once cleaned.
    pub fn sound(&self) -> Result<CardLayout, String> {
        let url = self.url.trim();
        if !url.starts_with("https://") || url.len() > 2048 || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("a card's page is an https:// address of at most 2048 characters".into());
        }
        self.layout.cleaned().ok_or_else(|| "a card needs a caption its bubble can show".into())
    }
}

impl Part {
    pub fn text(text: impl Into<String>) -> Part {
        Part { text: Some(text.into()), ..Part::of(PartKind::Text) }
    }

    /// A card part.
    pub fn card(card: CardPart) -> Part {
        Part { card: Some(card), ..Part::of(PartKind::Card) }
    }

    pub fn of(kind: PartKind) -> Part {
        Part { kind, text: None, url: None, data: None, media_ref: None, path: None, size: None, expires_at: None, mime: None, name: None, lat: None, lon: None, accuracy: None, at: None, to: None, emoji: None, card: None }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Send {
    /// Whom: an address, or for a group its `group_id` address (the
    /// conversation's key).
    pub to: Target,
    pub parts: Vec<Part>,
    /// A voice's id from `list_voices`, for speech.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
    /// Spec 2: the conversation it goes to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationRef>,
    /// Spec 2: the provider's id of the message it answers, where threading
    /// works in that conversation and transport.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    /// Spec 2: the same key is the same message. A plugin whose provider
    /// has no keys reconciles against what it sent before sending again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    /// Spec 2: inline choice buttons attached to this message, where the
    /// conversation supports `buttons`. A tap comes back as a `received`
    /// whose text is the tapped button's label.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub buttons: Vec<Button>,
}

impl Send {
    /// A spec-1 send: to one address, these parts.
    pub fn to(to: Target, parts: Vec<Part>) -> Send {
        Send { to, parts, voice: None, conversation: None, reply_to: None, idempotency_key: None, buttons: Vec::new() }
    }
}

/// One inline choice button (spec 2, `buttons`): `label` is what the
/// member sees, and what a tap sends back as a `received` message's text
/// (replying to the message it was on); `id` is the plugin's own key for
/// it with the provider (Telegram's `callback_data`), never shown.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Button {
    pub id: String,
    pub label: String,
}

/// `edit`'s parameters (spec 2): a message sent out, by the provider's id,
/// given new words (and new buttons, or none).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Edit {
    /// Whom it was sent to, as its `send` said.
    pub to: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationRef>,
    /// The provider's id of the message, as `send` answered it.
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub buttons: Vec<Button>,
}

/// `delete`'s parameters (spec 2): a message sent out, by the provider's
/// id, taken back.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Delete {
    /// Whom it was sent to, as its `send` said.
    pub to: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationRef>,
    /// The provider's id of the message, as `send` answered it.
    pub id: String,
}

/// `location`'s parameters (spec 2, `location_read`, 1:1 only): whose
/// latest shared location to read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocationQuery {
    pub to: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationRef>,
}

/// `request_location`'s parameters (spec 2, `location_request`, 1:1
/// only): whom to ask to share their location with the line.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocationRequest {
    pub to: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationRef>,
}

/// Where a contact's location sharing stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocationState {
    /// They share no location with the line.
    NotShared,
    /// They share it, and no real fix has come yet.
    SharedNoFixYet,
    /// They share it, and `location` is the latest fix.
    SharedWithFix,
}

impl LocationState {
    pub fn as_str(self) -> &'static str {
        match self {
            LocationState::NotShared => "not_shared",
            LocationState::SharedNoFixYet => "shared_no_fix_yet",
            LocationState::SharedWithFix => "shared_with_fix",
        }
    }
}

/// One location fix.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LocationFix {
    pub latitude: f64,
    pub longitude: f64,
    /// Meters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accuracy: Option<f64>,
    /// When it was fixed, in epoch milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
}

impl LocationFix {
    /// Whether it names a real place: finite, in range, and not the
    /// `0,0` a provider shows before any fix comes.
    pub fn is_real(latitude: f64, longitude: f64) -> bool {
        latitude.is_finite()
            && longitude.is_finite()
            && (-90.0..=90.0).contains(&latitude)
            && (-180.0..=180.0).contains(&longitude)
            && !(latitude.abs() < 1e-9 && longitude.abs() < 1e-9)
    }
}

/// What `location` answers. `location` is there only with
/// `shared_with_fix`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LocationResult {
    pub state: LocationState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<LocationFix>,
}

/// What `request_location` answers: whether the provider took the
/// request (left out: it did; `false` is a refusal), and its id for it
/// where it gives one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocationRequested {
    #[serde(default = "yes")]
    pub requested: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

fn yes() -> bool {
    true
}

/// `set_profile_photo`'s parameters (spec 2, `profile_photo`): the
/// assistant's picture, staged by the host in a file the plugin reads
/// (`path`, owner-only), what it is (`media_type`) and its hash
/// (`sha256`, `sha256:<hex>`). No `path` clears the picture the line or
/// bot shows, where the provider can. `assistant_name` is the assistant's
/// one name, for a provider that needs one beside a picture.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetProfilePhoto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant_name: Option<String>,
}

impl SetProfilePhoto {
    /// Whether it clears the picture rather than sets one.
    pub fn is_clear(&self) -> bool {
        self.path.as_deref().is_none_or(|path| path.trim().is_empty())
    }
}

/// What `set_profile_photo` answers: whether the provider now shows it
/// (`applied`), or why it was left as it was (`skipped_reason`: a shared
/// line, a plan without it, a picture of a kind it does not take, its
/// rate limit). A skip is no failure: the channel's health stays as it is.
/// `{}` reads as not applied, with no reason.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProfilePhotoResult {
    #[serde(default)]
    pub applied: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped_reason: Option<String>,
}

impl ProfilePhotoResult {
    pub fn applied() -> Self {
        ProfilePhotoResult { applied: true, skipped_reason: None }
    }

    pub fn skipped(reason: impl Into<String>) -> Self {
        ProfilePhotoResult { applied: false, skipped_reason: Some(reason.into()) }
    }
}

/// Which conversation a send goes to (spec 2).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConversationRef {
    pub kind: ConversationKind,
    /// The provider's stable key: for a group, its id; for a 1:1, the
    /// address.
    pub key: String,
}

/// What `send` answers (spec 2): the provider's id, and whether the
/// provider surely took it. `uncertain`: it may land later; never sent
/// again without the same idempotency key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sent {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub state: SendState,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SendState {
    #[default]
    Accepted,
    Uncertain,
}

/// A conversation as a `received` names it (spec 2).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConversationIn {
    pub kind: ConversationKind,
    /// The provider's stable key (a group's id). A 1:1 may leave it out:
    /// its key is the sender's address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub participants: Vec<Target>,
}

/// A message's fate, as the provider tells it (spec 2).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub id: String,
    pub state: DeliveryState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// How it went: it may have gone `basic` (SMS) instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<Transport>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryState {
    Queued,
    Sent,
    Delivered,
    Read,
    Failed,
}

/// A group's members or name changed (spec 2), or were seen anew.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Membership {
    pub conversation: ConversationIn,
    pub participants: Vec<Target>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// Someone is typing, or stopped (spec 2). `at` is the provider's time,
/// in the same clock as `received.at`, so a late one is known.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Typing {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationIn>,
    pub from: Target,
    pub on: bool,
    pub at: i64,
}

/// `fetch_media`'s parameters (spec 2): the plugin downloads the file it
/// named, through its own proxy, into `dest`, a file the host made, and
/// stops past `max_bytes`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FetchMedia {
    pub media_ref: String,
    pub dest: String,
    pub max_bytes: u64,
}

/// What `fetch_media` answers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fetched {
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
}

/// `backfill`'s parameters (spec 2): what came in since, in
/// milliseconds since 1970.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Backfill {
    pub since: i64,
}

/// What the plugin says came in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Received {
    pub from: Target,
    pub parts: Vec<Part>,
    /// When it was sent, in milliseconds since 1970.
    pub at: i64,
    /// The provider's own id for it, so a repeat is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// A conversation the provider keeps (a group, a reply chain). Spec 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_hint: Option<String>,
    /// Spec 2: the conversation, 1:1 or a group. Left out: 1:1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ConversationIn>,
    /// Spec 2: only a `message` starts a turn.
    #[serde(default, skip_serializing_if = "is_message")]
    pub event: InboundEvent,
    /// Spec 2: the provider's id of the message this answers (the one
    /// swiped, never the one just before it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    /// Spec 2: `rich` or `basic` (SMS).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<Transport>,
    /// Spec 2: the sender's name as the provider gives it, if it does.
    /// Never proof of who they are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_name: Option<String>,
    /// Spec 2: the sender's public handle as the provider vouches for it
    /// beside `from` (Telegram's `@username`), never taken from the name
    /// they show: a pre-approval by handle matches it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_handle: Option<String>,
    /// Spec 2, optional, only beside `reply_to`: what the message it names
    /// said, where the provider quotes it (the part quoted, else that
    /// message's words, as Telegram's `quote` and `reply_to_message` give
    /// them). The hub keeps a short preview of it (120 characters), told to
    /// the thread before its own memory of that message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to_text: Option<String>,
}

fn is_message(event: &InboundEvent) -> bool {
    *event == InboundEvent::Message
}

impl Received {
    /// A spec-1 message: from someone, these parts, at a time.
    pub fn of(from: Target, parts: Vec<Part>, at: i64) -> Received {
        Received { from, parts, at, id: None, thread_hint: None, conversation: None, event: InboundEvent::Message, reply_to: None, transport: None, from_name: None, from_handle: None, reply_to_text: None }
    }

    /// Its conversation's kind: a group when it names one.
    pub fn kind(&self) -> ConversationKind {
        self.conversation.as_ref().map_or(ConversationKind::Direct, |conversation| conversation.kind)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthState {
    #[default]
    Ok,
    /// Working, with something wrong a member should know.
    Degraded,
    Failing,
    /// Not signed in or not paired yet.
    NeedsSetup,
}

impl HealthState {
    pub fn as_str(self) -> &'static str {
        match self {
            HealthState::Ok => "ok",
            HealthState::Degraded => "degraded",
            HealthState::Failing => "failing",
            HealthState::NeedsSetup => "needs_setup",
        }
    }
}

pub use pill_proto::tier::{PluginTier, TierRestriction};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    pub state: HealthState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The plan the plugin is on with its provider and what that plan
    /// allows, where it can tell: from the provider's API, a webhook or its
    /// settings. Every plugin that has plans should say it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<PluginTier>,
    /// The account the credentials sign in to, as the member knows it (a
    /// bot's `@username`, a provider's plan or account name), shown as
    /// data. Optional: a plugin that cannot tell leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
    /// The channel's own address, where the provider tells it (a bot's
    /// user id, the one line an account sends from).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_address: Option<Target>,
    /// The lines the account can send from, where the provider lists them
    /// (iMessage numbers): a setup screen offers them as a choice.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<AccountLine>,
    /// Raw diagnostic words beside `reason` (a status, the provider's own
    /// words), for a member who wants them. Never a secret.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Where the member opens a chat with the channel (`https://t.me/<bot>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_url: Option<String>,
    /// What kind of trouble it is, one of [`ERROR_KINDS`], where the plugin
    /// can tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<String>,
    /// For `rate_limited`: when to try again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
    /// The auth or setting names the trouble is with (`api_key`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invalid: Vec<String>,
}

/// The kinds of trouble a check or a health names (`error_kind`).
pub const ERROR_KINDS: [&str; 8] = ["missing_fields", "auth_failed", "invalid_settings", "conflict_in_use", "rate_limited", "unreachable", "provider_error", "plugin_failed"];

/// The states a line may be in (`AccountLine::status`).
pub const LINE_STATUSES: [&str; 4] = ["active", "pending", "suspended", "unknown"];

/// A provider's word for a line's state, as one of [`LINE_STATUSES`].
pub fn line_status(said: Option<&str>) -> String {
    let said = said.map(|said| said.trim().to_ascii_lowercase()).unwrap_or_default();
    let status = match said.as_str() {
        "active" | "activated" | "enabled" | "live" | "ok" | "ready" | "healthy" | "good" | "connected" | "online" | "verified" | "assigned" => "active",
        "pending" | "provisioning" | "requested" | "in_progress" | "processing" | "setup" | "onboarding" | "warming" | "warming_up" | "queued" => "pending",
        "suspended" | "disabled" | "inactive" | "blocked" | "banned" | "paused" | "deactivated" | "flagged" | "restricted" | "offline" | "disconnected" => "suspended",
        _ => "unknown",
    };
    status.to_owned()
}

impl Health {
    pub fn failing(reason: impl Into<String>) -> Health {
        Health { state: HealthState::Failing, reason: Some(reason.into()), ..Health::default() }
    }

    /// A health in this state, for this reason, and nothing more.
    pub fn of(state: HealthState, reason: Option<String>) -> Health {
        Health { state, reason, ..Health::default() }
    }
}

/// One line an account can send from, as `health` lists them: its
/// address, whether others share it (a provider's shared number), and
/// what the provider calls it and says of it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountLine {
    pub address: String,
    pub kind: Address,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub shared: bool,
    /// One of [`LINE_STATUSES`] ([`line_status`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Voice {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resolved {
    pub reachable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// What `pair_start` gives the member to show.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pairing {
    /// `qr` (the value is what the QR encodes), `code` or `link`.
    pub kind: String,
    pub value: String,
    /// A copyable command or code shown beside a link or a QR, for when the
    /// link cannot be opened (`/start <token>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// Where the member sends the code or opens the link: the bot's
    /// `@username`, the line's number. Shown as data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

/// What `pair_finish` answers. `{"paired": true}` alone is still one; the
/// rest is what pairing found out, where it did.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Paired {
    #[serde(default)]
    pub paired: bool,
    /// The member's own address on this channel, found while pairing (a
    /// Telegram user id): where a `self_only` channel may write.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_address: Option<Target>,
    /// The channel's (the bot's) own address, found while pairing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_address: Option<Target>,
    /// A name for the paired member or account, shown as data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Not paired: the link or code was used where it may not be (a group
    /// chat) and is void. `reason` says so, for the member.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub voided: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Where the member opens a chat with the channel (`https://t.me/<bot>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_url: Option<String>,
}

/// Why a code or link used in a group is void, for the member.
pub const VOIDED_IN_GROUP: &str = "The pairing code was posted in a group chat and was voided. Generate a new code and send it in a private message.";

/// A webhook, verified by the host, passed on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Webhook {
    pub headers: Vec<(String, String)>,
    /// The body's bytes in base64.
    pub body: String,
}

/// What the provider is answered for a webhook.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WebhookAnswer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

/// `configure`'s parameters: everything a channel's plugin is given.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Configure {
    /// The channel's id.
    pub channel: String,
    /// The member's settings, by the manifest's names.
    pub settings: Value,
    /// The secrets' values, by the manifest's auth names. Only here, and
    /// only in memory: a plugin never writes them anywhere.
    pub secrets: serde_json::Map<String, Value>,
    /// The channel's own address, when it has one (the member's line).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_address: Option<Target>,
    /// The public address webhooks reach it at, when it takes them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webhook_url: Option<String>,
    /// A folder of its own it may write in.
    pub data_dir: String,
    /// The protocol version and features the host and the plugin agreed on
    /// from its manifest. Absent from a host from before ranges.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<Protocol>,
    /// Only a check of what was pasted, before it is saved (`channel.check`):
    /// the plugin validates its settings and secrets and answers `health`
    /// with a real probe of the provider, and starts no poller or stream,
    /// writes no cursor or state, and sends nothing. `data_dir` is a
    /// throwaway folder the host removes after.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub check_only: bool,
}

/// What the host and a plugin agreed on: the highest protocol version both
/// speak, and the features both name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Protocol {
    pub version: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub features: Vec<String>,
}

/// A JSON-RPC error a plugin answered with, or the host's own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> RpcError {
        RpcError { code, message: message.into(), data: None }
    }

    pub fn refused(message: impl Into<String>) -> RpcError {
        RpcError::new(code::REFUSED, message)
    }

    /// Whether what was asked will never be done as asked, so asking again
    /// is no use: not supported, not well formed, or refused by the plugin
    /// or by the host's own rules. Never for what passes: a plugin not
    /// running or gone, a limit, a provider or a sign-in failing.
    pub fn is_final(&self) -> bool {
        matches!(self.code, code::REFUSED | code::NOT_SUPPORTED | code::INVALID_PARAMS)
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}
