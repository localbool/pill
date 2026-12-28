//! Stripe Link, first class (First-Class Stripe Link UX, Pillars 2 and 4):
//! the owner's wallet in Settings, and a spend request an agent makes
//! turned into an Inbox ask that settles itself.
//!
//! - **The owner's wallet** ([`wallet_list`], [`wallet_update`]): each
//!   connected Link account's cards, bank accounts and Link balance, read
//!   on the profile's own machine (`payment-methods list`), and a card
//!   renamed or made the default (`payment-methods update`). Both are the
//!   owner's alone (`owner_only`): an agent's `payment-methods update` stays
//!   at the `admin` level, and Settings never calls `integration_exec`.
//!   What comes back is rebuilt field by field from what the CLI printed
//!   (brand, last four, expiry, bank, nickname, default, balance): never
//!   the CLI's own words, never a card's number or security code.
//! - **A spend request, followed** ([`after_exec`]): a successful
//!   `spend-request create | update | request-approval | retrieve | cancel`
//!   (read as the blocked-subcommand check reads a call, flags and their
//!   values skipped; the stricter tier check lets only an exact listed lead
//!   run, with no flag before it) is kept as one outward action (`kind:
//!   payment`, one per request id, no card number) and, while it waits on
//!   the member (`pending_approval` with an `https` approval page, or
//!   `requires_action`), as one Inbox ask with a spend part on the calling
//!   thread, raised by the hub itself (the provider's fields on a spend
//!   part are the hub's alone, so no agent makes an ask the provider
//!   settles).
//! - **Settled by itself, outbound only** ([`SpendWatchRegistry`]): the hub
//!   polls `spend-request retrieve <id>` (at the read-only level, so never
//!   `--include card`) every [`SPEND_POLL_EVERY`], backing off on errors,
//!   until it settles, lapses or [`SPEND_WATCH_MOST_MS`] pass; no webhook.
//!   A settled request answers the ask (`hub.ask_spend_status`), which
//!   wakes the asking thread. The member's own answer in Inbox, or the ask
//!   withdrawn, stops the watch, and that request is never asked about nor
//!   followed on that thread again.
//! - **A no in Inbox cancels at Link** ([`listen`]): driven by the answer
//!   itself (the record's `AskPartAnswered`), never by a watch, so a Deny
//!   after the watch ended or the hub restarted still cancels the request
//!   at Link (`spend-request cancel`, as the owner) and marks its outward
//!   action cancelled. `integration.spend_check` checks one now, and
//!   finishes a denial a stopped hub left (an action still open).
//! - **A card's number, never in a transcript** ([`include_card_check`]):
//!   `--include card` runs only with `--output-file` naming a file (never
//!   stdout, a device or a flag), which the node then writes private to its
//!   owner (`0600`, under umask `077`).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use pill_proto::integrations_exec::{includes_card, output_file, private_output_path_ok, runs_subcommand, IntegrationOp, IntegrationResult, IntegrationRunOutput, EXEC_OUTPUT_DEFAULT, INVALID_ARG, SPEND_CHECK_COMMAND, WALLET_UPDATE_COMMAND};
use pill_proto::{
    payment_method_id_ok, spend_settles, Actor, Applied, Ask, AskId, AskSpendStatus, AskState, CapabilityTier, Command, IntegrationConnectionRow, IntegrationProfileRow, Millis, NodeId, OutwardAction, OutwardActionId, OutwardActionStatus, Output, PartSpec,
    ProfileAuthState, Rejected, SpendLink, SpendNextAction, ThreadId, SPEND_MESSAGE_MOST, SPEND_PROVIDER_THROUGH,
};
use serde_json::{json, Map, Value};

use super::{kind, opt_text, owner_only, pair_node, plan_profile, plan_run_for_tier, target_of, Entry, Planned, ANSWER_GRACE};
use crate::way_in::WayIn;

/// The catalog id of Stripe Link.
pub const INTEGRATION: &str = "stripe-link";
/// The owner's read of each Link account's wallet.
pub const WALLET_LIST_READ: &str = pill_proto::reads::WALLET_LIST_READ;
/// Where the member manages a Link wallet.
pub const WALLET_URL: &str = "https://app.link.com";
/// The most spend requests the hub follows at once.
pub const SPEND_WATCH_MOST: usize = 64;
/// How often a followed spend request is asked after.
pub const SPEND_POLL_EVERY: Duration = Duration::from_secs(4);
/// The longest a spend request is followed, past which the member's
/// `Check status` asks again.
pub const SPEND_WATCH_MOST_MS: u64 = 15 * 60 * 1000;
/// The longest wait between two asks after errors.
const SPEND_BACKOFF_MOST: Duration = Duration::from_secs(60);
/// How long a wallet's or a request's run may take on its machine.
const RUN_MS: u64 = 30_000;
/// The longest nickname a wallet keeps.
pub const NICKNAME_MOST: usize = 80;
/// The longest error said of a wallet.
const ERROR_MOST: usize = 200;

// -------------------------------------------------------- the words a call says

/// Refused: a Stripe Link call asking for a card's number with nowhere
/// private to put it. The number would land in the run's output, and so
/// in the transcript; only `--output-file` keeps it out (the node then
/// writes that file `0600`).
pub fn include_card_check(integration: &str, argv: &[String]) -> Result<(), String> {
    if integration != INTEGRATION || !includes_card(argv) {
        return Ok(());
    }
    // Its file, in any spelling (`--outputFile` too), before a lone `--`:
    // never stdout (`-`), a device (`/dev/...`) or a word read as a flag.
    if let Some(path) = output_file(argv).filter(|p| !p.trim().is_empty()) {
        if private_output_path_ok(path) {
            return Ok(());
        }
        return Err("`--output-file` names a file a card's number is written to: never `-` (stdout), a device (`/dev/...`) or a word starting with `-`. Make a private folder first (d=$(mktemp -d)) and name `\"$d/card.json\"`".into());
    }
    Err("`--include card` puts a card's number in the output, and so in the transcript: make a private folder first (d=$(mktemp -d)), add `--output-file \"$d/card.json\"`, use the fields only by command substitution in the command that fills the checkout, and rm -rf \"$d\" right after".into())
}

/// The spend-request calls the hub follows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpendCall {
    Create,
    Update,
    RequestApproval,
    Retrieve,
    Cancel,
}

/// The spend-request call `argv` is, if it is one the hub follows: read as
/// the blocked-subcommand check reads it ([`runs_subcommand`], as
/// `blocked_prefix`: any case, flags and their values skipped), so a call
/// let run is never one the hub fails to follow. The stricter tier check
/// lets only an exact listed lead run, with no flag before it.
pub fn spend_call(argv: &[String]) -> Option<SpendCall> {
    const CALLS: [(&str, SpendCall); 5] = [
        ("create", SpendCall::Create),
        ("update", SpendCall::Update),
        ("request-approval", SpendCall::RequestApproval),
        ("retrieve", SpendCall::Retrieve),
        ("cancel", SpendCall::Cancel),
    ];
    CALLS.iter().find(|(word, _)| runs_subcommand(argv, &["spend-request", word])).map(|(_, call)| *call)
}

// ------------------------------------------------------------ reading output

/// The first object of what a CLI printed as JSON: itself, the first of an
/// array (`link-cli --format json` prints `[{...}]`), or the first of a
/// `data` list.
fn first_object(value: &Value) -> Option<&Map<String, Value>> {
    match value {
        Value::Object(map) => match map.get("data") {
            Some(Value::Array(items)) => items.iter().find_map(Value::as_object),
            _ => Some(map),
        },
        Value::Array(items) => items.iter().find_map(first_object),
        _ => None,
    }
}

/// Every object of a list a CLI printed: an array (of objects, or of one
/// object holding the list), or an object's `data`, `payment_methods` or
/// `items`.
fn objects(value: &Value) -> Vec<&Map<String, Value>> {
    fn listed(map: &Map<String, Value>) -> Option<Vec<&Map<String, Value>>> {
        const LISTS: [&str; 4] = ["data", "payment_methods", "items", "results"];
        LISTS.iter().find_map(|key| map.get(*key).and_then(Value::as_array)).map(|items| items.iter().filter_map(Value::as_object).collect())
    }
    match value {
        Value::Array(items) => match items.as_slice() {
            [Value::Object(one)] => listed(one).unwrap_or_else(|| vec![one]),
            _ => items.iter().filter_map(Value::as_object).collect(),
        },
        Value::Object(map) => listed(map).unwrap_or_else(|| vec![map]),
        _ => Vec::new(),
    }
}

/// What a run printed, read as JSON: the whole of stdout, else its first
/// line that is.
fn json_of(stdout: &str) -> Option<Value> {
    serde_json::from_str(stdout.trim()).ok().or_else(|| stdout.lines().find_map(|line| serde_json::from_str::<Value>(line.trim()).ok().filter(|v| v.is_object() || v.is_array())))
}

fn text<'a>(map: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| map.get(*key).and_then(Value::as_str)).map(str::trim).filter(|s| !s.is_empty())
}

fn number(map: &Map<String, Value>, keys: &[&str]) -> Option<i64> {
    keys.iter().find_map(|key| match map.get(*key) {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(s)) => s.trim().parse().ok(),
        _ => None,
    })
}

fn object<'a>(map: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Map<String, Value>> {
    keys.iter().find_map(|key| map.get(*key).and_then(Value::as_object))
}

/// Plain words of at most `most` characters with no control character and
/// no card's number: else none.
fn plain(text: Option<&str>, most: usize) -> Option<String> {
    let text = text?.trim();
    (!text.is_empty() && text.chars().count() <= most && !text.chars().any(char::is_control) && !SpendLink::holds_card_number(text)).then(|| text.to_owned())
}

/// A short lowercase word (`visa`, `checking`): letters, digits, `_`, `-`
/// and spaces, at most `most`.
fn word(text: Option<&str>, most: usize) -> Option<String> {
    let text = text?.trim();
    (!text.is_empty() && text.len() <= most && text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b' '))).then(|| text.to_owned())
}

/// Exactly four digits.
fn last4(text: Option<&str>) -> Option<String> {
    let text = text?.trim();
    (text.len() == 4 && text.bytes().all(|b| b.is_ascii_digit())).then(|| text.to_owned())
}

/// One card, bank account or Link balance as a wallet shows it, rebuilt
/// from what the CLI printed, field by field: never its number, security
/// code or anything else it printed. None for one with no usable id.
pub fn wallet_method(raw: &Map<String, Value>) -> Option<Value> {
    let id = text(raw, &["id", "payment_method_id"]).filter(|id| payment_method_id_ok(id))?.to_owned();
    let said = text(raw, &["type", "kind", "object"]).unwrap_or_default().to_ascii_lowercase();
    let card = object(raw, &["card"]);
    let bank = object(raw, &["bank_account", "us_bank_account", "bank"]);
    let balance = object(raw, &["link_balance", "balance", "available_balance"]);
    let kind = if said.contains("balance") || (balance.is_some() && card.is_none() && bank.is_none()) {
        "link_balance"
    } else if said.contains("bank") || bank.is_some() {
        "bank_account"
    } else {
        "card"
    };
    fn from<'a>(raw: &'a Map<String, Value>, inner: Option<&'a Map<String, Value>>, keys: &[&str]) -> Option<&'a str> {
        inner.and_then(|m| text(m, keys)).or_else(|| text(raw, keys))
    }
    let num = |inner: Option<&Map<String, Value>>, keys: &[&str]| inner.and_then(|m| number(m, keys)).or_else(|| number(raw, keys));
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    out.insert("kind".into(), json!(kind));
    match kind {
        "card" => {
            if let Some(brand) = word(from(raw, card, &["display_brand", "brand"]), 32) {
                out.insert("brand".into(), json!(brand));
            }
            if let Some(l4) = last4(from(raw, card, &["last4", "last_four"])) {
                out.insert("last4".into(), json!(l4));
            }
            if let Some(m) = num(card, &["exp_month"]).filter(|m| (1..=12).contains(m)) {
                out.insert("exp_month".into(), json!(m));
            }
            if let Some(y) = num(card, &["exp_year"]).filter(|y| (2000..=2100).contains(y)) {
                out.insert("exp_year".into(), json!(y));
            }
        }
        "bank_account" => {
            if let Some(name) = plain(from(raw, bank, &["bank_name", "institution_name", "name"]), 80) {
                out.insert("bank_name".into(), json!(name));
            }
            if let Some(l4) = last4(from(raw, bank, &["last4", "last_four"])) {
                out.insert("last4".into(), json!(l4));
            }
            if let Some(t) = word(from(raw, bank, &["account_type", "account_holder_type", "subtype"]), 32) {
                out.insert("account_type".into(), json!(t.to_ascii_lowercase()));
            }
        }
        _ => {
            if let Some(amount) = num(balance, &["available", "amount", "balance_amount", "value"]) {
                out.insert("balance_amount".into(), json!(amount));
            }
            if let Some(currency) = word(from(raw, balance, &["currency", "balance_currency"]), 8) {
                out.insert("balance_currency".into(), json!(currency.to_ascii_lowercase()));
            }
        }
    }
    if let Some(nick) = plain(text(raw, &["nickname"]), NICKNAME_MOST) {
        out.insert("nickname".into(), json!(nick));
    }
    let default = raw.get("is_default").or_else(|| raw.get("default")).and_then(Value::as_bool).unwrap_or(false);
    out.insert("is_default".into(), json!(default));
    if let Some(status) = word(text(raw, &["status"]), 32) {
        out.insert("status".into(), json!(status.to_ascii_lowercase()));
    }
    Some(Value::Object(out))
}

/// Every card, bank account and Link balance a `payment-methods list`
/// printed, as a wallet shows them ([`wallet_method`]).
pub fn wallet_methods(stdout: &str) -> Option<Vec<Value>> {
    let value = json_of(stdout)?;
    Some(objects(&value).into_iter().filter_map(wallet_method).collect())
}

/// A spend request, as the hub follows it: what Stripe Link printed of it,
/// held to ids that are ids, `https` pages and no card number.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SpendRequest {
    pub id: String,
    pub status: String,
    pub merchant_name: Option<String>,
    pub merchant_url: Option<String>,
    pub amount: Option<i64>,
    pub currency: Option<String>,
    pub approval_url: Option<String>,
    pub next_action: Option<SpendNextAction>,
    pub expires_at: Option<Millis>,
    pub payment_method_id: Option<String>,
    pub context: Option<String>,
    pub recurring: Option<String>,
}

/// An ISO time (`2027-02-01T12:00:00Z`) or ms (or seconds) since 1970, in ms.
fn millis_of(value: Option<&Value>) -> Option<Millis> {
    match value? {
        Value::String(s) => chrono::DateTime::parse_from_rfc3339(s.trim()).ok().map(|t| t.timestamp_millis()).filter(|ms| *ms > 0),
        Value::Number(n) => n.as_i64().filter(|n| *n > 0).map(|n| if n < 100_000_000_000 { n * 1000 } else { n }),
        _ => None,
    }
}

/// A step-up as the part keeps it: `type` its kind, its message plain
/// words, its page `https`, its resolution an id.
fn next_action_of(raw: &Map<String, Value>) -> Option<SpendNextAction> {
    let kind = word(text(raw, &["type", "kind"]), 64)?;
    Some(SpendNextAction {
        kind,
        display_message: plain(text(raw, &["display_message", "message"]).map(|m| m.split_whitespace().collect::<Vec<_>>().join(" ")).as_deref(), SPEND_MESSAGE_MOST),
        action_url: text(raw, &["action_url", "url"]).and_then(SpendLink::url),
        resolution: text(raw, &["resolution"]).filter(|r| SpendLink::id_ok(r)).map(str::to_owned),
    })
}

/// The spend request a run printed ([`SpendRequest`]); none when it holds
/// no request id that is one.
pub fn spend_request(stdout: &str) -> Option<SpendRequest> {
    let value = json_of(stdout)?;
    let raw = first_object(&value)?;
    let id = text(raw, &["id", "spend_request_id"]).filter(|id| SpendLink::id_ok(id))?.to_owned();
    let status = text(raw, &["status"]).map(str::to_ascii_lowercase).filter(|s| SpendLink::id_ok(s)).unwrap_or_else(|| "created".to_owned());
    let merchant = object(raw, &["merchant"]);
    let next_action = object(raw, &["status_details"])
        .and_then(|d| object(d, &["requires_action"]))
        .and_then(|r| object(r, &["next_action"]))
        .or_else(|| object(raw, &["next_action"]))
        .and_then(next_action_of);
    let recurring = object(raw, &["recurring"]).and_then(|r| {
        let interval = word(text(r, &["interval"]), 16)?;
        Some(match number(r, &["interval_count"]).filter(|n| *n > 1) {
            Some(n) => format!("every {n} {interval}s"),
            None => format!("every {interval}"),
        })
    });
    Some(SpendRequest {
        id,
        status,
        // Cut to what a spend part keeps (`SPEND_VENDOR_MOST`), never
        // dropped for its length: a status naming it never fails for it.
        merchant_name: text(raw, &["merchant_name"]).or_else(|| merchant.and_then(|m| text(m, &["name"]))).and_then(SpendLink::vendor_clamped),
        merchant_url: text(raw, &["merchant_url"]).or_else(|| merchant.and_then(|m| text(m, &["url"]))).and_then(SpendLink::url),
        amount: number(raw, &["amount"]).filter(|a| *a > 0),
        currency: word(text(raw, &["currency"]), 8).map(|c| c.to_ascii_lowercase()),
        approval_url: text(raw, &["approval_url"]).and_then(SpendLink::url),
        next_action,
        expires_at: millis_of(raw.get("expires_at")),
        payment_method_id: text(raw, &["payment_method_id", "payment_method"]).filter(|id| payment_method_id_ok(id)).map(str::to_owned),
        context: plain(text(raw, &["context"]), 300),
        recurring,
    })
}

/// The currencies Stripe counts in whole units (no minor unit): an amount
/// in them is said as it is (`5000 JPY`, never `50.00 JPY`).
const ZERO_DECIMAL: [&str; 16] = ["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"];

/// An amount as a person reads it: `25.00 USD`, `5000 JPY`.
pub fn amount_said(amount: Option<i64>, currency: Option<&str>) -> String {
    let code = currency.unwrap_or("").trim().to_ascii_uppercase();
    match amount {
        Some(whole) if ZERO_DECIMAL.contains(&code.to_ascii_lowercase().as_str()) => format!("{whole} {code}").trim().to_owned(),
        Some(minor) => format!("{}{}.{:02} {code}", if minor < 0 { "-" } else { "" }, (minor / 100).abs(), (minor % 100).abs()).trim().to_owned(),
        None => String::new(),
    }
}

/// Where a spend request stands, as its outward action is kept.
pub fn outward_status(status: &str) -> OutwardActionStatus {
    match status {
        "approved" | "completed" | "succeeded" | "settled" | "submitted" => OutwardActionStatus::Resolved,
        s if spend_settles(s) == Some(false) => OutwardActionStatus::Cancelled,
        _ => OutwardActionStatus::Open,
    }
}

/// Whether a request waits on the member: an approval on an `https` page,
/// or a step-up.
fn waits_on_member(request: &SpendRequest) -> bool {
    (request.status == "pending_approval" && request.approval_url.is_some()) || (request.status == "requires_action" && request.next_action.is_some())
}

// ---------------------------------------------------------------- following

/// One spend request the hub follows: the thread that made it, its ask
/// and outward action, and where it is asked after.
#[derive(Clone, Debug)]
struct Watch {
    thread: ThreadId,
    ask: Option<AskId>,
    outward: Option<OutwardActionId>,
    profile: Option<IntegrationProfileRow>,
    /// What it is asked after under, `profile` and `node` with it: as the
    /// latest call that reached it was ([`SpendWatchRegistry::watch`]), or,
    /// found again from its ask ([`from_ask`]), as the ask's profile, else the
    /// connection there is now. Once that is gone, asking after it is refused
    /// until a later call reaches it.
    planned: Planned,
    node: NodeId,
    deadline: Instant,
    /// Counts each follow started, so an older task stops.
    epoch: u64,
    /// The card's label and merchant known of it (from the thread's call):
    /// never overwritten by a later check that says less.
    card_label: Option<String>,
    merchant: Option<String>,
    /// What its outward action last said, so an unchanged check writes
    /// nothing.
    said: Option<String>,
    /// The status last kept on its ask (`hub.ask_spend_status`), so an
    /// unchanged check sends none.
    sent: Option<AskSpendStatus>,
}

/// The spend requests the hub follows, in memory alone (never the
/// record): at most [`SPEND_WATCH_MOST`], one for each request id.
#[derive(Default)]
pub struct SpendWatchRegistry {
    watches: Mutex<HashMap<String, Watch>>,
    epoch: std::sync::atomic::AtomicU64,
}

impl SpendWatchRegistry {
    /// Follows `id`, or follows it on with what is newer; none when the
    /// registry is full of others. The epoch a task follows it under.
    fn watch(&self, id: &str, mut watch: Watch) -> Option<(u64, bool)> {
        let mut watches = self.watches.lock().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        watches.retain(|_, w| w.deadline > now);
        if let Some(kept) = watches.get_mut(id) {
            kept.ask = watch.ask.or(kept.ask.take());
            kept.outward = watch.outward.or(kept.outward.take());
            kept.card_label = watch.card_label.or(kept.card_label.take());
            kept.merchant = watch.merchant.or(kept.merchant.take());
            kept.said = watch.said.or(kept.said.take());
            kept.sent = watch.sent.or(kept.sent.take());
            kept.deadline = kept.deadline.max(watch.deadline);
            // Asked after as the call that just reached it was: the connection
            // or profile it was first made under may be gone since.
            (kept.profile, kept.planned, kept.node) = (watch.profile, watch.planned, watch.node);
            return Some((kept.epoch, false));
        }
        if watches.len() >= SPEND_WATCH_MOST {
            return None;
        }
        watch.epoch = self.epoch.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let epoch = watch.epoch;
        watches.insert(id.to_owned(), watch);
        Some((epoch, true))
    }

    fn get(&self, id: &str) -> Option<Watch> {
        self.watches.lock().unwrap_or_else(PoisonError::into_inner).get(id).cloned()
    }

    fn by_ask(&self, ask: &AskId) -> Option<(String, Watch)> {
        self.watches.lock().unwrap_or_else(PoisonError::into_inner).iter().find(|(_, w)| w.ask.as_ref() == Some(ask)).map(|(id, w)| (id.clone(), w.clone()))
    }

    /// Keeps what a request's outward action now says.
    fn said(&self, id: &str, outward: Option<&OutwardActionId>, said: &str) {
        if let Some(w) = self.watches.lock().unwrap_or_else(PoisonError::into_inner).get_mut(id) {
            w.said = Some(said.to_owned());
            if w.outward.is_none() {
                w.outward = outward.cloned();
            }
        }
    }

    /// Keeps the status last sent to a request's ask.
    fn sent(&self, id: &str, sent: &AskSpendStatus) {
        if let Some(w) = self.watches.lock().unwrap_or_else(PoisonError::into_inner).get_mut(id) {
            w.sent = Some(sent.clone());
        }
    }

    fn forget(&self, id: &str, epoch: Option<u64>) {
        let mut watches = self.watches.lock().unwrap_or_else(PoisonError::into_inner);
        if epoch.is_none_or(|e| watches.get(id).is_some_and(|w| w.epoch == e)) {
            watches.remove(id);
        }
    }

    pub fn len(&self) -> usize {
        self.watches.lock().unwrap_or_else(PoisonError::into_inner).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// The hub's one registry.
pub fn registry() -> &'static SpendWatchRegistry {
    static REGISTRY: OnceLock<SpendWatchRegistry> = OnceLock::new();
    REGISTRY.get_or_init(SpendWatchRegistry::default)
}

// ------------------------------------------------------- after a thread's run

/// What a spend call's success adds to `integration_exec`'s answer, once
/// its request is kept as an outward action and, waiting on the member, an
/// Inbox ask: `pill_outward_id`, `pill_ask_id`, `pill_auto_resume` (only
/// with an ask to settle). Nothing for any other call, and nothing when it
/// failed: what follows never fails the run.
pub async fn after_exec(way: &WayIn, thread: &ThreadId, profile: Option<&IntegrationProfileRow>, planned: &Planned, node: &NodeId, argv: &[String], out: &IntegrationRunOutput) -> Map<String, Value> {
    let mut extra = Map::new();
    let Some(call) = spend_call(argv) else { return extra };
    if out.exit_code != Some(0) {
        return extra;
    }
    let Some(mut request) = spend_request(&out.stdout) else { return extra };
    if call == SpendCall::Cancel && request.status == "created" {
        request.status = "cancelled".into();
    }
    // The member already said no in Inbox on this thread: no ask, no watch,
    // nothing to wait on. A request Link still holds open is cancelled
    // there again (the cancel the no started may not have landed), in the
    // background; its action stays cancelled.
    let asked = asks_for(way, thread, &request.id).await;
    if asked.open.is_none() && asked.member == Some(false) && call != SpendCall::Cancel {
        registry().forget(&request.id, None);
        let outward = outward_of(way, &request.id).await;
        if let Some((id, _)) = &outward {
            extra.insert("pill_outward_id".into(), json!(id));
        }
        if outward_status(&request.status) == OutwardActionStatus::Open {
            let denied = Denied { thread: thread.clone(), outward: outward.map(|(id, _)| id), profile: profile.cloned(), planned: planned.clone(), node: Some(node.clone()) };
            spawn_denied(way, request.id.clone(), denied);
        } else {
            let merchant = request.merchant_name.clone();
            upsert_outward(way, thread, &request, profile, None, merchant.as_deref(), None).await;
        }
        return extra;
    }
    let kept = registry().get(&request.id);
    let payment_method = kept.as_ref().and_then(|w| w.card_label.clone());
    let merchant = request.merchant_name.clone().or_else(|| kept.as_ref().and_then(|w| w.merchant.clone()));
    let said_before = kept.as_ref().and_then(|w| w.said.clone());
    let outward = upsert_outward(way, thread, &request, profile, payment_method.as_deref(), merchant.as_deref(), said_before.as_deref()).await;
    if let Some((id, _)) = &outward {
        extra.insert("pill_outward_id".into(), json!(id));
    }
    let ask = if waits_on_member(&request) {
        raise_or_update_ask(way, thread, &request, &asked, profile, payment_method.as_deref()).await
    } else {
        settle(way, thread, &request).await
    };
    if let Some(ask) = &ask {
        extra.insert("pill_ask_id".into(), json!(ask));
    }
    // Followed only with an ask that settles by itself: a request whose ask
    // the member already answered (or none could be raised for) waits on
    // nothing the hub would tell the thread.
    if waits_on_member(&request) && ask.is_some() {
        let watch = Watch {
            thread: thread.clone(),
            ask: ask.clone(),
            outward: outward.as_ref().map(|(id, _)| id.clone()),
            profile: profile.cloned(),
            planned: planned.clone(),
            node: node.clone(),
            deadline: deadline(request.expires_at, way.clock.now()),
            epoch: 0,
            card_label: payment_method.clone(),
            merchant: merchant.clone(),
            said: outward.as_ref().map(|(_, said)| said.clone()),
            sent: None,
        };
        let followed = match registry().watch(&request.id, watch) {
            Some((epoch, true)) => {
                spawn_follow(way, request.id.clone(), epoch);
                true
            }
            Some((_, false)) => true,
            None => false,
        };
        extra.insert("pill_auto_resume".into(), json!(followed));
    } else {
        registry().forget(&request.id, None);
    }
    extra
}

/// A command applied as `thread`'s own (its outward action), from its
/// words, straight to the record: the hub's own follow-up of the thread's
/// call, never a way back into the way in.
async fn as_thread(way: &WayIn, thread: &ThreadId, name: &str, args: Value) -> Result<Applied, Rejected> {
    let command: Command = crate::tool_args::command(name, args).map_err(|err| Rejected::invalid(format!("`{name}`: {err}")))?;
    way.record.apply(pill_proto::Envelope::new(format!("stripe-link:{}", way.fresh_ulid()), Actor::Thread { thread: thread.clone() }, command)).await
}

/// A command the hub applies itself (`hub.ask_spend_status`, the spend
/// ask it raises), each under a fresh id: the record keeps each once, and
/// never refuses a later one for an earlier one's id.
async fn as_hub(way: &WayIn, what: &str, command: Command) -> Result<Applied, Rejected> {
    way.record.hub(format!("stripe-link-{what}:{}", way.fresh_ulid()), command).await
}

/// When following a request stops: at its lapse, at most
/// [`SPEND_WATCH_MOST_MS`] from now.
fn deadline(expires_at: Option<Millis>, now: Millis) -> Instant {
    let most = SPEND_WATCH_MOST_MS;
    let left = expires_at.map_or(most, |at| u64::try_from(at.saturating_sub(now).saturating_add(30_000)).unwrap_or(0).min(most));
    Instant::now() + Duration::from_millis(left.max(SPEND_POLL_EVERY.as_millis() as u64))
}

/// What an outward action references of a request: its id, its amount, the
/// account and card, and its approval page when short enough.
fn references_of(request: &SpendRequest, profile: Option<&IntegrationProfileRow>, payment_method: Option<&str>) -> Vec<String> {
    let mut refs = vec![request.id.clone()];
    let amount = amount_said(request.amount, request.currency.as_deref());
    if !amount.is_empty() {
        refs.push(amount);
    }
    if let Some(p) = profile {
        refs.push(format!("Link account {}", p.name));
    }
    if let Some(label) = payment_method {
        refs.push(label.to_owned());
    } else if let Some(id) = &request.payment_method_id {
        refs.push(id.clone());
    }
    if let Some(url) = request.approval_url.as_ref().filter(|u| u.chars().count() <= pill_proto::outward::OUTWARD_REFERENCE_MOST) {
        refs.push(url.clone());
    }
    refs.retain(|r| !SpendLink::holds_card_number(r));
    refs
}

/// Keeps the request as one outward action (`kind: payment`), found again
/// by its request id: recorded as the thread's own, never a card's number.
/// A merchant nobody said is never written over a known one, and what
/// says nothing new (`said_before`) is not written again. Its id, and what
/// it says now.
async fn upsert_outward(
    way: &WayIn,
    thread: &ThreadId,
    request: &SpendRequest,
    profile: Option<&IntegrationProfileRow>,
    payment_method: Option<&str>,
    merchant: Option<&str>,
    said_before: Option<&str>,
) -> Option<(OutwardActionId, String)> {
    let kept = match registry().get(&request.id).and_then(|w| w.outward) {
        Some(id) => Some(id),
        None => outward_of(way, &request.id).await.map(|(id, _)| id),
    };
    let amount = amount_said(request.amount, request.currency.as_deref());
    let named = merchant.map(str::to_owned).or_else(|| kept.is_none().then(|| "Stripe Link merchant".to_owned()));
    let summary = [Some(format!("Stripe Link spend request {}", request.status.replace('_', " "))), (!amount.is_empty()).then(|| amount.clone()), merchant.map(str::to_owned)].into_iter().flatten().collect::<Vec<_>>().join(", ");
    let mut args = json!({
        "kind": "payment",
        "references": references_of(request, profile, payment_method),
        "summary": summary.chars().take(pill_proto::outward::OUTWARD_SUMMARY_MOST).collect::<String>(),
        "status": outward_status(&request.status),
    });
    if let Some(name) = &named {
        args["counterparty"] = json!(name);
    }
    let said = args.to_string();
    if let (Some(id), Some(before)) = (&kept, said_before) {
        if before == said {
            return Some((id.clone(), said));
        }
    }
    if let Some(id) = &kept {
        args["id"] = json!(id);
    }
    let applied = as_thread(way, thread, "outward.record", args).await;
    let id = match applied {
        Ok(Applied { output: Output::OutwardAction { id, .. }, .. }) => Some(id),
        Ok(_) => kept,
        Err(err) => {
            eprintln!("pill-hub: a Stripe Link spend request's outward action was not kept: {err}");
            kept
        }
    }?;
    registry().said(&request.id, Some(&id), &said);
    Some((id, said))
}

/// The outward action kept for a request (found by its id, the first of
/// its references), and where it stands.
async fn outward_of(way: &WayIn, request: &str) -> Option<(OutwardActionId, OutwardActionStatus)> {
    let id = request.to_owned();
    way.record
        .read(move |store| Ok(store.all::<OutwardAction>()?.into_iter().find(|a| a.kind == "payment" && a.references.first() == Some(&id)).map(|a| (a.id, a.status))))
        .await
        .ok()
        .flatten()
}

/// What the member said on an ask's spend part in Inbox (never through
/// the provider): `Some(false)` a no.
fn member_said(ask: &Ask) -> Option<bool> {
    ask.parts.iter().find(|p| matches!(p.spec, PartSpec::Spend { .. })).and_then(|p| p.answer.as_ref()).filter(|a| a.through != SPEND_PROVIDER_THROUGH).map(|a| matches!(a.value, pill_proto::AnswerValue::Yes))
}

/// The hub's asks on a thread for one request.
#[derive(Default)]
struct Asked {
    /// The open one, if any.
    open: Option<Ask>,
    /// What the member said on one in Inbox, a no before a yes.
    member: Option<bool>,
}

/// The hub's asks on `thread` for `request` ([`Ask::provider_spend`]).
async fn asks_for(way: &WayIn, thread: &ThreadId, request: &str) -> Asked {
    let (thread, id) = (thread.clone(), request.to_owned());
    way.record
        .read(move |store| {
            let names = |ask: &Ask| ask.provider_spend() && ask.parts.iter().any(|p| matches!(&p.spec, PartSpec::Spend { spend_request_id: Some(named), .. } if named == &id));
            let open = store.open_asks_of_thread(&thread)?.into_iter().find(|ask| names(ask));
            let said: Vec<bool> = store.all_asks_of_thread(&thread)?.into_iter().filter(|ask| names(ask)).filter_map(|ask| member_said(&ask)).collect();
            let member = if said.contains(&false) { Some(false) } else { said.first().copied() };
            Ok(Asked { open, member })
        })
        .await
        .unwrap_or_default()
}

/// Raises the request's Inbox ask on the thread, as the hub's own, or, one
/// open already, keeps its status and step-up on it
/// (`hub.ask_spend_status`). A request the member already answered on this
/// thread is never asked about again.
async fn raise_or_update_ask(way: &WayIn, thread: &ThreadId, request: &SpendRequest, asked: &Asked, profile: Option<&IntegrationProfileRow>, payment_method: Option<&str>) -> Option<AskId> {
    if let Some(open) = &asked.open {
        status_to_ask(way, &open.id, request).await;
        return Some(open.id.clone());
    }
    if asked.member.is_some() {
        return None;
    }
    // A spend part needs its amount: one the request did not say is raised
    // by the thread itself, never guessed.
    request.amount?;
    let merchant = request.merchant_name.clone().unwrap_or_else(|| "a Stripe Link merchant".to_owned());
    let amount = amount_said(request.amount, request.currency.as_deref());
    let title = if amount.is_empty() { format!("Approve a payment to {merchant}") } else { format!("Approve {amount} to {merchant}") };
    let mut part = json!({
        "id": "spend",
        "kind": "spend",
        "vendor": merchant,
        "item": request.context.clone().unwrap_or_else(|| format!("Stripe Link spend request {}", request.id)),
        "amount": request.amount,
        "currency": request.currency.clone().unwrap_or_default().to_ascii_uppercase(),
        "how_often": request.recurring.clone().unwrap_or_else(|| "once".to_owned()),
        "spend_request_id": request.id,
        "integration_id": INTEGRATION,
        "approval_status": request.status,
    });
    let set = |part: &mut Value, key: &str, value: Option<Value>| {
        if let Some(value) = value {
            part[key] = value;
        }
    };
    set(&mut part, "approval_url", request.approval_url.clone().map(Value::from));
    set(&mut part, "profile", profile.map(|p| json!(p.name)));
    set(&mut part, "profile_id", profile.map(|p| json!(p.id)));
    set(&mut part, "payment_method", payment_method.map(Value::from));
    set(&mut part, "expires_at", request.expires_at.map(Value::from));
    set(&mut part, "next_action", request.next_action.as_ref().and_then(|n| serde_json::to_value(n).ok()));
    let raise = json!({
        "thread": thread,
        "title": title.chars().take(120).collect::<String>(),
        "context": "A payment this thread asked Stripe Link for waits on your approval in the Link app. Approve it there; this ask settles by itself and the thread carries on.",
        "parts": [part],
        "blocking": false,
    });
    let raise: pill_proto::command::AskRaise = match serde_json::from_value(raise) {
        Ok(raise) => raise,
        Err(err) => {
            eprintln!("pill-hub: a Stripe Link spend request's ask could not be made: {err}");
            return None;
        }
    };
    match as_hub(way, "ask", Command::AskRaise(raise)).await {
        Ok(Applied { output: Output::Raised { ask }, .. }) => Some(ask.id),
        Ok(Applied { output: Output::Created { row }, .. }) => row.id.parse().ok(),
        Ok(_) => asks_for(way, thread, &request.id).await.open.map(|a| a.id),
        Err(err) => {
            eprintln!("pill-hub: a Stripe Link spend request's ask was not raised: {err}");
            None
        }
    }
}

/// What `hub.ask_spend_status` says of a request: its status, step-up and
/// lapse, and what it is for now (amount, currency, merchant), so a yes is
/// kept only for what the part says.
fn spend_status_of(ask: &AskId, request: &SpendRequest) -> AskSpendStatus {
    AskSpendStatus {
        ask: ask.clone(),
        spend_request_id: request.id.clone(),
        approval_status: request.status.clone(),
        next_action: request.next_action.clone(),
        expires_at: request.expires_at,
        amount: request.amount,
        currency: request.currency.clone(),
        vendor: request.merchant_name.as_deref().and_then(SpendLink::vendor_clamped),
    }
}

/// Keeps a request's status on the ask that names it; settled, answers it.
/// Each under a fresh id: the record changes nothing for what stands so
/// already, and a status an earlier ask got is never refused to a later
/// one. Whether that settled the part.
async fn status_to_ask(way: &WayIn, ask: &AskId, request: &SpendRequest) -> bool {
    send_status(way, spend_status_of(ask, request)).await.unwrap_or(false)
}

/// Sends one status to its ask: whether it settled the part, or none when
/// the record did not take it (so it is sent again).
async fn send_status(way: &WayIn, status: AskSpendStatus) -> Option<bool> {
    match as_hub(way, "status", Command::HubAskSpendStatus(status)).await {
        Ok(applied) => Some(applied.events.iter().any(|e| e.kind == pill_proto::EventKind::AskAnswered || e.kind == pill_proto::EventKind::AskPartAnswered)),
        Err(err) => {
            eprintln!("pill-hub: a Stripe Link spend request's status was not kept on its ask: {err}");
            None
        }
    }
}

/// A request that no longer waits on the member: its open ask settled (or
/// told its status), if one is open. The ask's id.
async fn settle(way: &WayIn, thread: &ThreadId, request: &SpendRequest) -> Option<AskId> {
    let ask = match registry().get(&request.id).and_then(|w| w.ask) {
        Some(ask) => Some(ask),
        None => asks_for(way, thread, &request.id).await.open.map(|a| a.id),
    }?;
    status_to_ask(way, &ask, request).await;
    Some(ask)
}

/// Where the ask a watch follows stands: open, answered by the member
/// (`Some(false)` a no), or gone.
async fn ask_state(way: &WayIn, ask: &AskId) -> Option<(AskState, Option<bool>, bool)> {
    let id = ask.clone();
    way.record
        .read(move |store| {
            Ok(store.find::<Ask>(id.as_str())?.map(|ask| {
                let part = ask.parts.iter().find(|p| matches!(p.spec, PartSpec::Spend { .. }));
                let said = part.and_then(|p| p.answer.as_ref()).map(|a| (matches!(a.value, pill_proto::AnswerValue::Yes), a.through == pill_proto::SPEND_PROVIDER_THROUGH));
                (ask.state, said.map(|(yes, _)| yes), said.is_some_and(|(_, provider)| provider))
            }))
        })
        .await
        .ok()
        .flatten()
}

fn spawn_follow(way: &WayIn, id: String, epoch: u64) {
    let Some(me) = way.me.get().and_then(std::sync::Weak::upgrade) else { return };
    tokio::spawn(async move { follow(me, id, epoch).await });
}

/// Asks after one request until it settles, lapses, its ask is answered or
/// withdrawn, or its time is up; backs off on errors.
async fn follow(way: std::sync::Arc<WayIn>, id: String, epoch: u64) {
    let mut wait = SPEND_POLL_EVERY;
    loop {
        tokio::time::sleep(wait).await;
        let Some(watch) = registry().get(&id).filter(|w| w.epoch == epoch) else { return };
        if Instant::now() >= watch.deadline {
            registry().forget(&id, Some(epoch));
            return;
        }
        if let Some(ask) = &watch.ask {
            match ask_state(&way, ask).await {
                Some((AskState::Open, None, _)) => {}
                // The member answered in Inbox (a no is cancelled at Link
                // from the answer itself: [`listen`]), the provider settled
                // it, or it was withdrawn: nothing more to follow.
                Some(_) | None => {
                    registry().forget(&id, Some(epoch));
                    return;
                }
            }
        }
        match check_once(&way, &id, &watch).await {
            Ok(Checked { settled: true, .. }) => {
                registry().forget(&id, Some(epoch));
                return;
            }
            Ok(_) => wait = SPEND_POLL_EVERY,
            Err(_) => wait = (wait * 2).min(SPEND_BACKOFF_MOST),
        }
    }
}

/// What one check found.
struct Checked {
    status: String,
    settled: bool,
}

/// Asks once where a request stands (`spend-request retrieve <id>`, at the
/// read-only level: never `--include card`), and keeps it on its outward
/// action (only what changed, its card and merchant kept) and its ask.
async fn check_once(way: &WayIn, id: &str, watch: &Watch) -> Result<Checked, String> {
    let entry = way.custom_plugins.for_agents().get(INTEGRATION).cloned().ok_or("Stripe Link is not in the catalog")?;
    let argv: Vec<String> = ["spend-request", "retrieve", id, "--format", "json"].iter().map(|w| (*w).to_owned()).collect();
    let out = run(way, &entry, watch.profile.as_ref(), &watch.planned, &watch.node, CapabilityTier::ReadOnly, &argv).await?;
    if out.exit_code != Some(0) {
        return Err("the check did not run".into());
    }
    let request = spend_request(&out.stdout).filter(|r| r.id == id).ok_or("the check printed no request")?;
    let merchant = request.merchant_name.clone().or_else(|| watch.merchant.clone());
    upsert_outward(way, &watch.thread, &request, watch.profile.as_ref(), watch.card_label.as_deref(), merchant.as_deref(), watch.said.as_deref()).await;
    let settled_status = spend_settles(&request.status).is_some();
    let mut settled = false;
    if let Some(ask) = &watch.ask {
        // What the ask was last told, unchanged: nothing sent (a poll every
        // few seconds otherwise records a skipped command each time).
        let status = spend_status_of(ask, &request);
        if watch.sent.as_ref() != Some(&status) {
            if let Some(answered) = send_status(way, status.clone()).await {
                settled = answered;
                registry().sent(id, &status);
            }
        }
    }
    Ok(Checked { status: request.status, settled: settled || settled_status })
}

/// A request the member denied in Inbox, and where it is cancelled: the
/// thread that made it, its outward action (found by the request's id when
/// none is known), and the Link account and machine it was made with (none
/// when that machine is not known: the action is still marked).
struct Denied {
    thread: ThreadId,
    outward: Option<OutwardActionId>,
    profile: Option<IntegrationProfileRow>,
    planned: Planned,
    node: Option<NodeId>,
}

fn spawn_denied(way: &WayIn, id: String, denied: Denied) {
    let Some(me) = way.me.get().and_then(std::sync::Weak::upgrade) else { return };
    tokio::spawn(async move { denied_in_inbox(&me, &denied, &id).await });
}

/// Tells the hub of each answer given in Inbox, so a member's no on a Link
/// spend ask cancels its request at Link and marks its action cancelled
/// from the answer itself ([`answered_in_inbox`]): whether a watch follows
/// it or not (its time ran out, the hub restarted). Told by the record's
/// writer, it only hands the ask's id on.
pub fn listen(way: &std::sync::Arc<WayIn>) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<AskId>();
    way.record.subscribe(move |events| {
        for event in events {
            let in_inbox = event.kind == pill_proto::EventKind::AskPartAnswered && event.detail.get("through").and_then(Value::as_str) != Some(SPEND_PROVIDER_THROUGH);
            if in_inbox && event.row.kind == pill_proto::RowKind::Ask {
                if let Ok(ask) = event.row.id.parse::<AskId>() {
                    let _ = tx.send(ask);
                }
            }
        }
    });
    let weak = std::sync::Arc::downgrade(way);
    tokio::spawn(async move {
        while let Some(ask) = rx.recv().await {
            let Some(way) = weak.upgrade() else { return };
            tokio::spawn(async move { answered_in_inbox(&way, &ask).await });
        }
    });
}

/// An answer given in Inbox on `ask`: a member's no on the hub's Link
/// spend ask cancels its request at Link and marks its action cancelled;
/// any answer ends its watch. Anything else is left as it is.
pub async fn answered_in_inbox(way: &WayIn, ask: &AskId) {
    let id = ask.clone();
    let found = way.record.read(move |store| from_ask(store, &id, None)).await;
    let Ok(Some(found)) = found else { return };
    let Some(said) = found.member else { return };
    registry().forget(&found.id, None);
    let Some(thread) = found.thread else { return };
    if said {
        return;
    }
    let outward = outward_of(way, &found.id).await;
    if outward.as_ref().is_some_and(|(_, status)| *status == OutwardActionStatus::Cancelled) {
        return;
    }
    let denied = Denied { thread, outward: outward.map(|(id, _)| id), profile: found.profile, planned: found.planned, node: found.node };
    denied_in_inbox(way, &denied, &found.id).await;
}

/// The member said no in Inbox: the request is cancelled at Link (as the
/// owner's own `spend-request cancel`, so nobody approves it there later)
/// and its action marked cancelled, whether or not Link took the cancel.
/// Whether Link took it.
async fn denied_in_inbox(way: &WayIn, denied: &Denied, id: &str) -> bool {
    let entry = way.custom_plugins.for_owner().get(INTEGRATION).cloned();
    let cancelled = match (entry, &denied.node) {
        (Some(entry), Some(node)) => {
            let argv: Vec<String> = ["spend-request", "cancel", id, "--format", "json"].iter().map(|w| (*w).to_owned()).collect();
            match run(way, &entry, denied.profile.as_ref(), &denied.planned, node, CapabilityTier::Standard, &argv).await {
                Ok(out) if out.exit_code == Some(0) => true,
                Ok(out) => {
                    eprintln!("pill-hub: a Stripe Link spend request denied in Inbox was not cancelled at Link: {}", error_of(&out));
                    false
                }
                Err(err) => {
                    eprintln!("pill-hub: a Stripe Link spend request denied in Inbox was not cancelled at Link: {err}");
                    false
                }
            }
        }
        _ => false,
    };
    let outward = match &denied.outward {
        Some(id) => Some(id.clone()),
        None => outward_of(way, id).await.map(|(id, _)| id),
    };
    let Some(outward) = outward else { return cancelled };
    let summary = if cancelled { format!("Stripe Link spend request {id} denied in Inbox and cancelled at Link") } else { format!("Stripe Link spend request {id} denied in Inbox") };
    let args = json!({ "id": outward, "status": OutwardActionStatus::Cancelled, "summary": summary });
    if let Err(err) = as_thread(way, &denied.thread, "outward.record", args).await {
        eprintln!("pill-hub: a denied Stripe Link spend request's outward action was not updated: {err}");
    }
    cancelled
}

/// One run of Stripe Link on a profile's machine at `tier`, as planned for
/// a thread's call: its output, scrubbed there.
async fn run(way: &WayIn, entry: &Entry, profile: Option<&IntegrationProfileRow>, planned: &Planned, node: &NodeId, tier: CapabilityTier, argv: &[String]) -> Result<IntegrationRunOutput, String> {
    let slug = profile.map_or_else(|| pill_proto::integrations_exec::DEFAULT_PROFILE.to_owned(), |p| p.slug.clone());
    let spec = plan_profile(entry, profile, plan_run_for_tier(entry, &slug, tier, argv)?)?;
    let files = way.files().ok_or("the hub is still starting: retry")?;
    let op = IntegrationOp::Exec { run: spec, timeout_ms: RUN_MS, max_output_bytes: EXEC_OUTPUT_DEFAULT, stdin: None, raw_stdout: false, ephemeral_secrets: Default::default(), input_files: Vec::new(), input_spool: None };
    match files.integration_planned(node, planned, op, Duration::from_millis(RUN_MS) + ANSWER_GRACE).await? {
        IntegrationResult::Ran(out) => Ok(out),
        IntegrationResult::Refused { reason } => Err(reason),
        other => Err(format!("the machine answered something else: {}", kind(&other))),
    }
}

// ------------------------------------------------------- the owner's wallet

/// What a failed run says, short: its first line of stderr, else its
/// output's, at most [`ERROR_MOST`], never a card's number.
fn error_of(out: &IntegrationRunOutput) -> String {
    let line = out.stderr.lines().chain(out.stdout.lines()).map(str::trim).find(|l| !l.is_empty()).unwrap_or("the run failed");
    plain(Some(&line.chars().take(ERROR_MOST).collect::<String>()), ERROR_MOST).unwrap_or_else(|| "the run failed".to_owned())
}

/// Whether a run failed for want of a sign-in.
fn signed_out(out: &IntegrationRunOutput) -> bool {
    let said = format!("{} {}", out.stderr, out.stdout).to_ascii_lowercase();
    ["not authenticated", "unauthenticated", "not logged in", "auth login", "session expired", "sign in again", "401"].iter().any(|w| said.contains(w))
}

/// One Link account's wallet, read on its machine.
async fn profile_wallet(way: &WayIn, entry: &Entry, connection: Option<&IntegrationConnectionRow>, row: &IntegrationProfileRow) -> Value {
    let mut out = json!({
        "profile_id": row.id,
        "slug": row.slug,
        "name": row.name,
        "account_label": row.account_label,
        "auth_state": row.auth_state.as_str(),
        "provider": row.provider,
        "wallet_url": WALLET_URL,
        "payment_methods": [],
    });
    // A sign-in that is not good is said as it stands: signed out, a vault
    // locked, or a machine's permission taken back (each its own way back).
    let held = match row.auth_state {
        ProfileAuthState::Expired => Some("expired"),
        ProfileAuthState::Locked => Some("locked"),
        ProfileAuthState::PermissionRevoked => Some("permission_revoked"),
        ProfileAuthState::Ok | ProfileAuthState::Unchecked | ProfileAuthState::MissingBinary | ProfileAuthState::Unreachable => None,
    };
    let (status, error, methods) = if let Some(held) = held {
        (held, None, Vec::new())
    } else {
        match pair_node(connection, Some(row)) {
            None => ("offline", Some("no machine keeps this Link account".to_owned()), Vec::new()),
            Some(node) => {
                let argv: Vec<String> = ["payment-methods", "list", "--format", "json"].iter().map(|w| (*w).to_owned()).collect();
                match run(way, entry, Some(row), &Planned::Profile(row.id.clone()), &node, CapabilityTier::Admin, &argv).await {
                    Err(why) if why.contains(" is away") => ("offline", None, Vec::new()),
                    Err(why) => ("error", plain(Some(&why.chars().take(ERROR_MOST).collect::<String>()), ERROR_MOST), Vec::new()),
                    Ok(ran) if ran.exit_code != Some(0) && signed_out(&ran) => ("expired", None, Vec::new()),
                    Ok(ran) if ran.exit_code != Some(0) => ("error", Some(error_of(&ran)), Vec::new()),
                    Ok(ran) => match wallet_methods(&ran.stdout) {
                        Some(methods) => ("ok", None, methods),
                        None => ("error", Some("the wallet's answer could not be read".to_owned()), Vec::new()),
                    },
                }
            }
        }
    };
    out["status"] = json!(status);
    if let Some(error) = error {
        out["error"] = json!(error);
    }
    out["payment_methods"] = Value::Array(methods);
    out
}

/// The owner's read `integration.wallet_list` ([`WALLET_LIST_READ`]): each
/// connected Link account's cards, bank accounts and Link balance (or one,
/// `profile_id`), read on its own machine and rebuilt field by field.
pub async fn wallet_list(way: &WayIn, actor: &Actor, args: &Value) -> Result<Value, String> {
    owner_only(way, actor, WALLET_LIST_READ).await.map_err(|why| why.to_string())?;
    let integration = opt_text(args, "integration_id").map_err(|why| why.to_string())?.unwrap_or_else(|| INTEGRATION.to_owned()).to_lowercase();
    if integration != INTEGRATION {
        return Err(format!("{INVALID_ARG}: a wallet is Stripe Link's (`integration_id: {INTEGRATION}`)"));
    }
    let entry = way.custom_plugins.for_owner().get(INTEGRATION).cloned().ok_or("Stripe Link is not in the catalog")?;
    let named = opt_text(args, "profile_id").map_err(|why| why.to_string())?;
    let (connection, profiles) = way
        .record
        .read(|store| {
            let connection = store.all::<IntegrationConnectionRow>()?.into_iter().find(|c| c.integration_id == INTEGRATION);
            let mut profiles: Vec<IntegrationProfileRow> = store.all::<IntegrationProfileRow>()?.into_iter().filter(|p| p.integration_id == INTEGRATION).collect();
            profiles.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.as_str().cmp(b.id.as_str())));
            Ok((connection, profiles))
        })
        .await
        .map_err(|err| err.to_string())?;
    let chosen: Vec<IntegrationProfileRow> = match &named {
        Some(named) => {
            let one: Vec<IntegrationProfileRow> = profiles.into_iter().filter(|p| p.id.as_str() == named || p.slug == *named).collect();
            if one.is_empty() {
                return Err(format!("Stripe Link has no profile {named:?}"));
            }
            one
        }
        None => profiles,
    };
    // Each account on its own machine at once: one slow machine never
    // holds up the rest past its own run's time.
    let listed: Vec<Value> = futures_util::future::join_all(chosen.iter().map(|row| profile_wallet(way, &entry, connection.as_ref(), row))).await;
    Ok(json!({ "integration_id": INTEGRATION, "profiles": listed }))
}

/// A nickname as given: trimmed, at most [`NICKNAME_MOST`], no control
/// character, never starting with `-` (never read as a flag) and never a
/// card's number. Empty clears it.
fn nickname_ok(nickname: &str) -> Result<String, Rejected> {
    let nick = nickname.trim();
    if nick.chars().count() > NICKNAME_MOST || nick.chars().any(char::is_control) {
        return Err(Rejected::invalid(format!("a nickname is at most {NICKNAME_MOST} plain characters")));
    }
    if nick.starts_with('-') {
        return Err(Rejected::invalid("a nickname never starts with `-`"));
    }
    if SpendLink::holds_card_number(nick) {
        return Err(Rejected::invalid("a nickname never holds a card's number"));
    }
    Ok(nick.to_owned())
}

/// The words of `payment-methods update` for a wallet's change.
pub fn update_argv(payment_method_id: &str, nickname: Option<&str>, is_default: Option<bool>) -> Result<Vec<String>, Rejected> {
    if !payment_method_id_ok(payment_method_id) {
        return Err(Rejected::invalid(format!("{INVALID_ARG}: `payment_method_id` is 1 to 128 letters, digits, `_` and `-`, never starting with `-`")));
    }
    if nickname.is_none() && is_default.is_none() {
        return Err(Rejected::invalid("say a `nickname`, `is_default`, or both"));
    }
    let mut argv = vec!["payment-methods".to_owned(), "update".to_owned(), payment_method_id.to_owned()];
    if let Some(nick) = nickname {
        argv.push(format!("--nickname={}", nickname_ok(nick)?));
    }
    if let Some(yes) = is_default {
        argv.extend(["--is-default".to_owned(), yes.to_string()]);
    }
    argv.extend(["--format".to_owned(), "json".to_owned()]);
    Ok(argv)
}

/// The owner's `integration.wallet_update`: a card or account renamed, or
/// made (or no longer) the default, on its profile's machine; the card as
/// the machine has it after, rebuilt field by field.
async fn wallet_update(way: &WayIn, actor: &Actor, args: &Value) -> Result<Applied, Rejected> {
    owner_only(way, actor, WALLET_UPDATE_COMMAND).await?;
    if opt_text(args, "integration_id")?.is_some_and(|id| !id.eq_ignore_ascii_case(INTEGRATION)) {
        return Err(Rejected::invalid(format!("a wallet is Stripe Link's (`integration_id: {INTEGRATION}`)")));
    }
    let mut asked = args.clone();
    asked["integration_id"] = json!(INTEGRATION);
    let target = target_of(way, &asked, true).await?;
    let row = target.row.clone().ok_or_else(|| Rejected::invalid("name the `profile_id`"))?;
    let id = opt_text(args, "payment_method_id")?.ok_or_else(|| Rejected::invalid("name the `payment_method_id`"))?;
    let nickname = match args.get("nickname") {
        None | Some(Value::Null) => None,
        Some(Value::String(nick)) => Some(nick.clone()),
        Some(_) => return Err(Rejected::invalid("`nickname` is text")),
    };
    let is_default = match args.get("is_default") {
        None | Some(Value::Null) => None,
        Some(Value::Bool(yes)) => Some(*yes),
        Some(_) => return Err(Rejected::invalid("`is_default` is true or false")),
    };
    let argv = update_argv(&id, nickname.as_deref(), is_default)?;
    let ran = run(way, &target.entry, Some(&row), &Planned::Profile(row.id.clone()), &target.node, CapabilityTier::Admin, &argv).await.map_err(|error| Rejected::Failed { error })?;
    if ran.exit_code != Some(0) {
        return Err(Rejected::Failed { error: error_of(&ran) });
    }
    let method = json_of(&ran.stdout)
        .and_then(|value| objects(&value).into_iter().filter_map(wallet_method).find(|m| m["id"] == json!(id)))
        .unwrap_or_else(|| {
            let mut m = json!({ "id": id, "kind": "card" });
            if let Some(nick) = &nickname {
                m["nickname"] = json!(nick.trim());
            }
            if let Some(yes) = is_default {
                m["is_default"] = json!(yes);
            }
            m
        });
    Ok(Applied { revision: way.record.revision(), events: Vec::new(), output: Output::IntegrationWalletUpdated { profile_id: row.id.to_string(), payment_method: method }, replayed: false })
}

/// The owner's `integration.spend_check`: the request an ask names (or one
/// by its id) checked now, on its machine, and kept on its ask and action.
async fn spend_check(way: &WayIn, actor: &Actor, args: &Value) -> Result<Applied, Rejected> {
    owner_only(way, actor, SPEND_CHECK_COMMAND).await?;
    let ask_id: Option<AskId> = match opt_text(args, "ask_id")? {
        Some(id) => Some(id.parse().map_err(|_| Rejected::invalid(format!("{INVALID_ARG}: `ask_id` is not an ask's id")))?),
        None => None,
    };
    let said = opt_text(args, "spend_request_id")?;
    if let Some(id) = &said {
        if !SpendLink::id_ok(id) {
            return Err(Rejected::invalid(format!("{INVALID_ARG}: `spend_request_id` is not a request's id")));
        }
    }
    // The request, its ask and where it is asked after: from the watch,
    // else from the ask the record keeps.
    let watched = match (&said, &ask_id) {
        (Some(id), _) => registry().get(id).map(|w| (id.clone(), w)),
        (None, Some(ask)) => registry().by_ask(ask),
        (None, None) => return Err(Rejected::invalid("name the `ask_id` or the `spend_request_id`")),
    };
    let (id, watch, member) = match watched {
        Some((id, watch)) => {
            let member = match &watch.ask {
                Some(ask) => ask_state(way, ask).await.and_then(|(_, said, by_provider)| said.filter(|_| !by_provider)),
                None => None,
            };
            (id, watch, member)
        }
        None => recovered(way, ask_id.as_ref(), said.as_deref()).await?,
    };
    // Denied in Inbox, its action still open (a hub stopped before the no
    // was carried out): cancelled at Link now, and marked, never checked as
    // though it still waited.
    if member == Some(false) {
        registry().forget(&id, None);
        let outward = outward_of(way, &id).await;
        let open = outward.as_ref().is_none_or(|(_, status)| *status == OutwardActionStatus::Open);
        let mut status = "denied";
        if open {
            let denied = Denied { thread: watch.thread.clone(), outward: outward.map(|(id, _)| id), profile: watch.profile.clone(), planned: watch.planned.clone(), node: Some(watch.node.clone()) };
            if denied_in_inbox(way, &denied, &id).await {
                status = "cancelled";
            }
        }
        return Ok(Applied {
            revision: way.record.revision(),
            events: Vec::new(),
            output: Output::IntegrationSpendChecked { spend_request_id: id, approval_status: status.into(), settled: true, ask_id: watch.ask.map(|a| a.to_string()) },
            replayed: false,
        });
    }
    let checked = check_once(way, &id, &watch).await.map_err(|error| Rejected::Failed { error })?;
    if checked.settled {
        registry().forget(&id, None);
    }
    Ok(Applied {
        revision: way.record.revision(),
        events: Vec::new(),
        output: Output::IntegrationSpendChecked { spend_request_id: id, approval_status: checked.status, settled: checked.settled, ask_id: watch.ask.map(|a| a.to_string()) },
        replayed: false,
    })
}

/// The request the hub's own Link spend ask names, read from the record:
/// its thread, the Link account it was made with (by its id: a name is no
/// one profile's alone, and an account gone is never stood in for by
/// another), that account's machine, and what the member said in Inbox.
struct FromAsk {
    id: String,
    ask: AskId,
    thread: Option<ThreadId>,
    profile: Option<IntegrationProfileRow>,
    profile_gone: bool,
    planned: Planned,
    node: Option<NodeId>,
    card_label: Option<String>,
    merchant: String,
    member: Option<bool>,
}

/// [`FromAsk`] of `ask`, when it is the hub's own ask for a Stripe Link
/// request (and names `said`, when said): one a thread raised never names
/// a request the hub checks or cancels.
fn from_ask(store: &pill_record::SqliteStore, ask: &AskId, said: Option<&str>) -> Result<Option<FromAsk>, pill_record::StoreError> {
    let Some(row) = store.find::<Ask>(ask.as_str())?.filter(Ask::provider_spend) else { return Ok(None) };
    let spend = row.parts.iter().find_map(|p| match &p.spec {
        PartSpec::Spend { spend_request_id: Some(id), integration_id, profile_id, payment_method, vendor, .. } if said.is_none_or(|s| s == id) && integration_id.as_deref() == Some(INTEGRATION) => {
            Some((id.clone(), profile_id.clone(), payment_method.clone(), vendor.clone()))
        }
        _ => None,
    });
    let Some((id, profile_id, card_label, merchant)) = spend else { return Ok(None) };
    let connection = store.all::<IntegrationConnectionRow>()?.into_iter().find(|c| c.integration_id == INTEGRATION);
    let profiles: Vec<IntegrationProfileRow> = store.all::<IntegrationProfileRow>()?.into_iter().filter(|p| p.integration_id == INTEGRATION).collect();
    let (profile, profile_gone) = match &profile_id {
        Some(named) => match profiles.iter().find(|p| p.id.as_str() == named) {
            Some(p) => (Some(p.clone()), false),
            None => (None, true),
        },
        None if profiles.len() == 1 => (profiles.first().cloned(), false),
        None => (None, false),
    };
    let node = if profile_gone { None } else { pair_node(connection.as_ref(), profile.as_ref()) };
    let planned = Planned::of(profile.as_ref(), connection.as_ref());
    Ok(Some(FromAsk { id, member: member_said(&row), ask: row.id, thread: row.thread, profile, profile_gone, planned, node, card_label, merchant }))
}

/// A request no watch follows (the hub restarted, or its time ran out):
/// found from the ask that names it, run as the profile the ask names on
/// that profile's machine.
async fn recovered(way: &WayIn, ask: Option<&AskId>, said: Option<&str>) -> Result<(String, Watch, Option<bool>), Rejected> {
    let ask = ask.ok_or_else(|| Rejected::invalid("that request is not followed now: check it from its ask (`ask_id`)"))?.clone();
    let said = said.map(str::to_owned);
    let found = way.record.read(move |store| from_ask(store, &ask, said.as_deref())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
    let found = found.ok_or_else(|| Rejected::invalid("no Stripe Link spend request is named by that ask"))?;
    if found.profile_gone {
        return Err(Rejected::invalid("the Link account that request was made with is gone"));
    }
    let thread = found.thread.ok_or_else(|| Rejected::invalid("that ask is no thread's"))?;
    let node = found.node.ok_or_else(|| Rejected::invalid("no machine keeps the Link account that request was made with"))?;
    let merchant = Some(found.merchant).filter(|m| !m.trim().is_empty());
    let watch = Watch { thread, ask: Some(found.ask), outward: None, profile: found.profile, planned: found.planned, node, deadline: Instant::now() + SPEND_POLL_EVERY, epoch: 0, card_label: found.card_label, merchant, said: None, sent: None };
    Ok((found.id, watch, found.member))
}

/// One of Stripe Link's owner commands, or none for any other name.
pub async fn command(way: &WayIn, actor: &Actor, name: &str, args: &Value) -> Option<Result<Applied, Rejected>> {
    Some(match name {
        WALLET_UPDATE_COMMAND => wallet_update(way, actor, args).await,
        SPEND_CHECK_COMMAND => spend_check(way, actor, args).await,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| (*w).to_owned()).collect()
    }

    /// `--include card` runs only with somewhere private for the number.
    #[test]
    fn a_card_is_included_only_with_an_output_file() {
        for bad in [&["spend-request", "retrieve", "lsrq_1", "--include", "card"][..], &["spend-request", "retrieve", "lsrq_1", "--include=card"], &["spend-request", "retrieve", "lsrq_1", "--include", "shipping,card"], &["spend-request", "retrieve", "lsrq_1", "--include=card", "--output-file="]] {
            assert!(include_card_check(INTEGRATION, &argv(bad)).unwrap_err().contains("--output-file"), "{bad:?}");
        }
        assert!(include_card_check(INTEGRATION, &argv(&["spend-request", "retrieve", "lsrq_1", "--include", "card", "--output-file", "/tmp/x/card.json"])).is_ok());
        assert!(include_card_check(INTEGRATION, &argv(&["spend-request", "retrieve", "lsrq_1", "--include=card", "--output-file=/tmp/x/card.json"])).is_ok());
        assert!(include_card_check(INTEGRATION, &argv(&["spend-request", "retrieve", "lsrq_1"])).is_ok());
        assert!(include_card_check("github", &argv(&["--include", "card"])).is_ok(), "Stripe Link's alone");
        // Its camelCase twin is the same flag; stdout, a device, a flag-like
        // word or a file named after a lone `--` are no private file.
        assert!(include_card_check(INTEGRATION, &argv(&["spend-request", "retrieve", "lsrq_1", "--include", "card", "--outputFile", "/tmp/x/card.json"])).is_ok());
        for bad in [
            &["spend-request", "retrieve", "lsrq_1", "--include", "card", "--output-file", "-"][..],
            &["spend-request", "retrieve", "lsrq_1", "--include", "card", "--output-file=/dev/stdout"],
            &["spend-request", "retrieve", "lsrq_1", "--include", "card", "--outputFile", "-v"],
            &["spend-request", "retrieve", "lsrq_1", "--include", "card", "--", "--output-file", "/tmp/x/card.json"],
        ] {
            assert!(include_card_check(INTEGRATION, &argv(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_spend_calls_followed_are_named() {
        assert_eq!(spend_call(&argv(&["spend-request", "create", "--amount", "100"])), Some(SpendCall::Create));
        assert_eq!(spend_call(&argv(&["spend-request", "request-approval", "lsrq_1"])), Some(SpendCall::RequestApproval));
        assert_eq!(spend_call(&argv(&["spend-request", "retrieve", "lsrq_1", "--format", "json"])), Some(SpendCall::Retrieve));
        assert_eq!(spend_call(&argv(&["spend-request", "cancel", "lsrq_1"])), Some(SpendCall::Cancel));
        assert_eq!(spend_call(&argv(&["spend-request", "update", "lsrq_1", "--amount", "3000"])), Some(SpendCall::Update));
        // Read as the blocked-subcommand check reads it (flags and their
        // values skipped, any case); the stricter tier check lets only an
        // exact listed lead run, with no flag before it.
        assert_eq!(spend_call(&argv(&["--format", "json", "spend-request", "create", "--amount", "100"])), Some(SpendCall::Create));
        assert_eq!(spend_call(&argv(&["--format=json", "Spend-Request", "Retrieve", "lsrq_1"])), Some(SpendCall::Retrieve));
        assert_eq!(spend_call(&argv(&["spend-request", "list"])), None);
        assert_eq!(spend_call(&argv(&["payment-methods", "list"])), None);
    }

    /// A wallet is rebuilt field by field: a card's number or security
    /// code, even printed, is never in it.
    #[test]
    fn a_wallet_keeps_brand_last_four_expiry_bank_and_balance_never_a_number() {
        let printed = json!([
            { "id": "csmrpd_card1", "type": "card", "card": { "brand": "visa", "last4": "4242", "exp_month": 4, "exp_year": 2028, "number": "4242424242424242", "cvc": "123" }, "nickname": "Travel", "is_default": true },
            { "id": "csmrpd_bank1", "type": "bank_account", "bank_account": { "bank_name": "Chase", "last4": "6789", "account_type": "checking" }, "is_default": false },
            { "id": "csmrpd_bal1", "type": "link_balance", "balance": { "available": 1234, "currency": "usd" } },
            { "id": "--include=card", "type": "card" },
            { "type": "card" }
        ])
        .to_string();
        let methods = wallet_methods(&printed).unwrap();
        assert_eq!(methods.len(), 3, "an id that is no id is dropped: {methods:?}");
        assert_eq!(methods[0], json!({ "id": "csmrpd_card1", "kind": "card", "brand": "visa", "last4": "4242", "exp_month": 4, "exp_year": 2028, "nickname": "Travel", "is_default": true }));
        assert_eq!(methods[1], json!({ "id": "csmrpd_bank1", "kind": "bank_account", "bank_name": "Chase", "last4": "6789", "account_type": "checking", "is_default": false }));
        assert_eq!(methods[2], json!({ "id": "csmrpd_bal1", "kind": "link_balance", "balance_amount": 1234, "balance_currency": "usd", "is_default": false }));
        let all = serde_json::to_string(&methods).unwrap();
        assert!(!all.contains("4242424242424242") && !all.contains("123\""), "{all}");
        // A list under `data`, and a nickname that is a card's number dropped.
        let wrapped = json!({ "data": [{ "id": "csmrpd_x", "card": { "brand": "mastercard", "last4": "4444" }, "nickname": "4242 4242 4242 4242" }] }).to_string();
        let methods = wallet_methods(&wrapped).unwrap();
        assert_eq!(methods[0]["brand"], "mastercard");
        assert!(methods[0].get("nickname").is_none());
        assert_eq!(wallet_methods("not json"), None);
    }

    /// A spend request as Stripe Link prints it: its step-up under
    /// `status_details.requires_action.next_action`, its lapse an ISO time,
    /// its pages `https` alone.
    #[test]
    fn a_spend_request_is_read_with_its_step_up_and_https_pages_alone() {
        let printed = json!([{
            "id": "lsrq_001", "status": "requires_action", "merchant_name": "Example Shop", "merchant_url": "https://shop.example.com",
            "amount": 2500, "currency": "usd", "approval_url": "https://app.link.com/approve/lsrq_001", "payment_method_id": "csmrpd_card1",
            "expires_at": "2027-02-01T12:00:00Z", "context": "Order 42",
            "status_details": { "requires_action": { "next_action": { "type": "ssn_verification", "resolution": "create_new_spend_request_after_completion", "display_message": "Additional identity verification is required.", "action_url": "https://example.com/verify?step=ssn", "expires_at": null } } },
            "card": { "number": "4242424242424242", "cvc": "123" }
        }])
        .to_string();
        let request = spend_request(&printed).unwrap();
        assert_eq!((request.id.as_str(), request.status.as_str(), request.amount, request.currency.as_deref()), ("lsrq_001", "requires_action", Some(2500), Some("usd")));
        assert_eq!(request.expires_at, Some(1_801_483_200_000));
        let next = request.next_action.clone().unwrap();
        assert_eq!((next.kind.as_str(), next.resolution.as_deref(), next.action_url.as_deref()), ("ssn_verification", Some("create_new_spend_request_after_completion"), Some("https://example.com/verify?step=ssn")));
        assert!(waits_on_member(&request));
        assert!(!format!("{request:?}").contains("4242424242424242"));
        let unsafe_page = json!({ "id": "lsrq_2", "status": "pending_approval", "approval_url": "javascript:alert(1)", "amount": 100 }).to_string();
        let request = spend_request(&unsafe_page).unwrap();
        assert_eq!(request.approval_url, None, "never a page that is not https");
        assert!(!waits_on_member(&request), "no page to approve on: no ask");
        assert_eq!(spend_request(&json!({ "id": "-x", "status": "created" }).to_string()), None);
    }

    #[test]
    fn a_requests_status_is_kept_as_its_outward_action_is() {
        assert_eq!(outward_status("created"), OutwardActionStatus::Open);
        assert_eq!(outward_status("pending_approval"), OutwardActionStatus::Open);
        assert_eq!(outward_status("requires_action"), OutwardActionStatus::Open);
        assert_eq!(outward_status("approved"), OutwardActionStatus::Resolved);
        assert_eq!(outward_status("succeeded"), OutwardActionStatus::Resolved);
        for s in ["denied", "cancelled", "expired", "failed"] {
            assert_eq!(outward_status(s), OutwardActionStatus::Cancelled, "{s}");
        }
        assert_eq!(amount_said(Some(2500), Some("usd")), "25.00 USD");
        assert_eq!(amount_said(Some(5000), Some("jpy")), "5000 JPY", "a zero-decimal currency is whole units");
        assert_eq!(amount_said(Some(12000), Some("KRW")), "12000 KRW");
        assert_eq!(amount_said(Some(-50), Some("usd")), "-0.50 USD");
        let request = SpendRequest { id: "lsrq_1".into(), amount: Some(2500), currency: Some("usd".into()), approval_url: Some("https://app.link.com/a".into()), ..SpendRequest::default() };
        let refs = references_of(&request, None, Some("Visa 4242"));
        assert_eq!(refs, vec!["lsrq_1", "25.00 USD", "Visa 4242", "https://app.link.com/a"]);
        assert!(references_of(&request, None, Some("4242424242424242")).iter().all(|r| r != "4242424242424242"), "never a card's number");
    }

    /// What the hub tells the record of a request carries what it is for
    /// now, so a yes is kept only for the part's own amount.
    #[test]
    fn a_requests_status_carries_its_amount_currency_and_merchant() {
        let ask: AskId = "ask_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap();
        let request = SpendRequest { id: "lsrq_1".into(), status: "approved".into(), amount: Some(2500), currency: Some("usd".into()), merchant_name: Some("Shop".into()), ..SpendRequest::default() };
        let status = spend_status_of(&ask, &request);
        assert_eq!((status.amount, status.currency.as_deref(), status.vendor.as_deref()), (Some(2500), Some("usd"), Some("Shop")));
    }

    /// A merchant's name longer than a spend part keeps (150 characters,
    /// several bytes each) is read cut at `SPEND_VENDOR_MOST`, on a
    /// character, and said so to the ask: never dropped, and never a status
    /// the record would refuse for its length.
    #[test]
    fn a_long_merchant_name_is_cut_to_what_the_record_keeps() {
        use pill_proto::SPEND_VENDOR_MOST;
        let long = format!("Ünïcödé {}", "é".repeat(150));
        let printed = json!([{ "id": "lsrq_1", "status": "pending_approval", "merchant_name": long, "amount": 2500, "currency": "usd", "approval_url": "https://app.link.com/approve/lsrq_1" }]).to_string();
        let request = spend_request(&printed).unwrap();
        let name = request.merchant_name.clone().expect("kept, cut");
        assert_eq!(name.chars().count(), SPEND_VENDOR_MOST);
        assert!(long.starts_with(&name));
        let ask: AskId = "ask_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap();
        let status = spend_status_of(&ask, &SpendRequest { merchant_name: Some(long.clone()), ..request });
        let vendor = status.vendor.expect("said to the ask");
        assert!(vendor.chars().count() <= SPEND_VENDOR_MOST && SpendLink::label_ok(&vendor), "what the record keeps: {vendor}");
        let nested = json!({ "id": "lsrq_2", "status": "created", "merchant": { "name": "x".repeat(200) } }).to_string();
        assert_eq!(spend_request(&nested).unwrap().merchant_name.map(|m| m.chars().count()), Some(SPEND_VENDOR_MOST));
    }

    /// A wallet's change is never a flag: its id and nickname are held.
    #[test]
    fn a_wallet_update_never_carries_a_flag() {
        assert_eq!(update_argv("csmrpd_1", Some(" Travel "), Some(true)).unwrap(), argv(&["payment-methods", "update", "csmrpd_1", "--nickname=Travel", "--is-default", "true", "--format", "json"]));
        assert_eq!(update_argv("csmrpd_1", Some(""), None).unwrap(), argv(&["payment-methods", "update", "csmrpd_1", "--nickname=", "--format", "json"]), "an empty nickname clears it");
        assert!(update_argv("--include=card", None, Some(true)).is_err());
        assert!(update_argv("csmrpd 1", None, Some(true)).is_err());
        assert!(update_argv("csmrpd_1", None, None).is_err());
        assert!(update_argv("csmrpd_1", Some("--verbose"), None).is_err());
        assert!(update_argv("csmrpd_1", Some("4242 4242 4242 4242"), None).is_err());
        assert!(update_argv("csmrpd_1", Some(&"x".repeat(81)), None).is_err());
    }

    /// The registry follows each request once, at most
    /// [`SPEND_WATCH_MOST`] at a time.
    #[test]
    fn the_registry_follows_each_request_once_and_holds_its_bound() {
        let reg = SpendWatchRegistry::default();
        let watch = || Watch {
            thread: "thr_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap(),
            ask: None,
            outward: None,
            profile: None,
            planned: Planned::Unconnected,
            node: "nod_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap(),
            deadline: Instant::now() + Duration::from_secs(60),
            epoch: 0,
            card_label: None,
            merchant: None,
            said: None,
            sent: None,
        };
        let (epoch, fresh) = reg.watch("lsrq_1", watch()).unwrap();
        assert!(fresh);
        let (again, fresh) = reg.watch("lsrq_1", Watch { ask: Some("ask_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap()), ..watch() }).unwrap();
        assert_eq!((again, fresh), (epoch, false), "followed once");
        assert!(reg.get("lsrq_1").unwrap().ask.is_some(), "with what is newer");
        reg.watch("lsrq_1", Watch { card_label: Some("Visa 4242".into()), merchant: Some("Shop".into()), ..watch() }).unwrap();
        reg.watch("lsrq_1", watch()).unwrap();
        let kept = reg.get("lsrq_1").unwrap();
        assert_eq!((kept.card_label.as_deref(), kept.merchant.as_deref()), (Some("Visa 4242"), Some("Shop")), "a later watch that says less never forgets them");
        // Asked after as the latest call that reached it was, whole: its
        // profile, what it was planned for and its machine, and back to none.
        let link: IntegrationProfileRow = serde_json::from_value(json!({
            "id": "ipf_01ARZ3NDEKTSV4RRFFQ69G5FA1", "integration_id": INTEGRATION, "name": "Work", "slug": "work", "capability_tier": "standard", "created_at": 1, "updated_at": 1, "created_rev": 1, "rev": 1,
        }))
        .unwrap();
        let attic: NodeId = "nod_01ARZ3NDEKTSV4RRFFQ69G5FA2".parse().unwrap();
        let connection = Planned::Connection("icn_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap());
        for (profile, planned, node) in [(Some(link.clone()), Planned::Profile(link.id.clone()), attic), (None, connection, watch().node)] {
            let moved = Watch { profile: profile.clone(), planned: planned.clone(), node: node.clone(), ..watch() };
            assert_eq!(reg.watch("lsrq_1", moved), Some((epoch, false)), "followed on, not anew");
            let kept = reg.get("lsrq_1").unwrap();
            assert_eq!((kept.profile.map(|p| p.id), kept.planned, kept.node), (profile.map(|p| p.id), planned, node));
            assert_eq!((kept.epoch, kept.ask.is_some(), kept.card_label.as_deref(), kept.merchant.as_deref()), (epoch, true, Some("Visa 4242"), Some("Shop")), "what it knew stays");
        }
        for i in 1..SPEND_WATCH_MOST {
            assert!(reg.watch(&format!("lsrq_x{i}"), watch()).is_some());
        }
        assert_eq!(reg.len(), SPEND_WATCH_MOST);
        assert!(reg.watch("lsrq_over", watch()).is_none(), "bounded");
        reg.forget("lsrq_1", Some(epoch + 999));
        assert!(reg.get("lsrq_1").is_some(), "an older task never forgets a newer follow");
        reg.forget("lsrq_1", Some(epoch));
        assert!(reg.get("lsrq_1").is_none());
    }
}
