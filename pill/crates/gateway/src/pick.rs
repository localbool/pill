//! Picking an account, as one pure function.
//!
//! [`pick`] takes a copy of the accounts and one question, and answers with
//! no clock, no lock and no memory of its own. The gateway asks it before
//! every request.
//!
//! The gateway is the hub's API provider passthrough. Each harness runs on
//! one auth: its own account, which never comes through here, or one API
//! provider. So a request has one account to go to, the API provider its
//! harness runs on; there is no pool, no ranking and nothing to rotate
//! between. The rules:
//!
//! - A request goes only to an account whose address speaks the format the
//!   request came in, that serves its model, and that its harness runs on,
//!   and never with a model that harness may not run (another maker's model
//!   in a maker's harness).
//! - A sign-in is never picked: its harness reaches it directly.
//! - A thread stays on its account. If it is locked for a short while, the
//!   request waits for it. If the member gives the harness another API
//!   provider, the thread moves to it between requests, never in one.
//! - An address that is not answering is still asked: it is found to answer
//!   again only by being asked, and nothing is locked meanwhile.
//! - Only an account whose reach covers the thread is ever picked.

use std::time::Duration;

use pill_proto::{AccountKind, AccountState, Millis, WindowKind};
use serde::{Deserialize, Serialize};

use crate::hub::{AccountView, ModelState, Why};

/// The set times the picker and the gateway go by.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Rules {
    /// A lock that ends within this long is waited for; a longer one moves
    /// the thread. A request waits no longer than this in all.
    pub short_lock_ms: i64,
    /// How long an account is locked for a model when its provider says
    /// "try again" and gives no time.
    pub untimed_lock_ms: i64,
    /// The longest that lock grows to when the provider keeps saying it.
    pub untimed_lock_max_ms: i64,
    /// How long an account is locked for a model when its provider says it
    /// is out of what it pays with (402). Only that model: an API key or a
    /// router fronts many models, and one model's refusal says nothing of
    /// the others. Never for good: nothing reads an API key's limits to
    /// say when it is back, so the lock ends by itself and is tried again.
    pub spent_lock_ms: i64,
    /// The longest that lock grows to when the provider keeps saying it.
    pub spent_lock_max_ms: i64,
    /// How many times one request may be sent to an account in all.
    pub attempts: u32,
    /// How many times one request may move its thread.
    pub moves: u32,
    /// An account's address counts as not answering when it has failed this
    /// many times running with no answer between. A model is down when
    /// that is so for every account that could serve it.
    pub down_after: u32,
    /// While an address is not answering and another account can serve,
    /// one request in this long is still sent to it, to find out when it
    /// answers again.
    pub retry_down_ms: i64,
    /// While an address is not answering, the gateway asks it on its own
    /// this long after (`crate::reprobe`): one `GET` of its list of models,
    /// no tokens spent, so a model that is down with no request left to
    /// try it (every turn held by the hub until it is up) comes back up by
    /// itself. 0: never. Nothing is sent while every address answers.
    pub probe_down_ms: i64,
    /// The longest the wait between such probes grows to: it doubles after
    /// each probe that finds the address still not answering, and after
    /// each that finds it answering while no real request has been
    /// answered since (a list that answers while sends still fail), and
    /// starts again from [`Rules::probe_down_ms`] only once a real request
    /// is answered.
    pub probe_down_max_ms: i64,
    /// How long one probe waits for an answer.
    pub probe_timeout_ms: i64,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            short_lock_ms: 120_000,
            untimed_lock_ms: 30_000,
            untimed_lock_max_ms: 300_000,
            spent_lock_ms: 600_000,
            spent_lock_max_ms: 3_600_000,
            attempts: 3,
            moves: 1,
            down_after: 3,
            retry_down_ms: 5_000,
            probe_down_ms: 10_000,
            probe_down_max_ms: 60_000,
            probe_timeout_ms: 5_000,
        }
    }
}

/// One question to the picker.
#[derive(Clone, Copy, Debug)]
pub struct Ask<'a> {
    /// The format the request came in, by the format's name. Only an
    /// account whose address speaks it can take the request.
    pub format: &'a str,
    /// The model, by the name the caller gave.
    pub model: &'a str,
    /// The account the thread is bound to, if any.
    pub bound: Option<&'a str>,
    /// How long this request has already waited for a lock.
    pub waited_ms: i64,
    /// Whether this request may still move its thread.
    pub may_move: bool,
    /// The accounts whose address is not answering now. They are passed
    /// over while another can serve, and tried when none can: an address
    /// is found to answer again only by being asked.
    pub down: &'a [String],
    pub now: Millis,
    /// The harness the request comes from, where it is known.
    pub harness: Option<&'a str>,
    /// The accounts whose reach covers the thread, by name. None: any.
    /// Some: it is picked, kept, moved and failed over among these alone.
    pub eligible: Option<&'a [String]>,
    /// The accounts a new thread (or one that moves) is put on first, in
    /// order, where several serve its model: a multi-source harness's
    /// sources in the order its turns try them. Empty: shared out as ever.
    pub prefer: &'a [String],
}

/// The picker's answer.
#[derive(Clone, Debug, PartialEq)]
pub enum Pick {
    /// Send it to this account.
    Go {
        account: String,
        /// The account the thread is moved from, if this is a move.
        from: Option<String>,
        why: Why,
    },
    /// The account is locked for a short while: wait until then, ask again.
    Wait { account: String, until: Millis },
    /// Accounts serve the model and none has room. The state says why.
    NoRoom { state: ModelState },
    /// No account lists the model at all.
    NoSuchModel,
    /// Accounts serve the model, and none of them reaches the thread.
    OutOfReach,
}

/// When an account can serve a model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Free {
    Now,
    /// Not before then.
    At(Millis),
    /// Limited, with no end known.
    Limited,
    /// It needs signing in again.
    SignIn,
    Off,
}

/// When an account can serve a model, from its state, its locks and its
/// windows.
pub fn free(account: &AccountView, model: &str, now: Millis) -> Free {
    match account.state {
        AccountState::Off => return Free::Off,
        AccountState::SignIn => return Free::SignIn,
        AccountState::Limited => match account.until {
            Some(until) if until > now => return Free::At(until),
            // The limit has ended; the row has not caught up.
            Some(_) => {}
            None => return Free::Limited,
        },
        AccountState::Ok => {}
    }
    let mut at: Option<Millis> = None;
    let mut later = |until: Millis| at = Some(at.map_or(until, |t: Millis| t.max(until)));
    for lock in &account.locks {
        if lock.model == model && lock.until > now {
            later(lock.until);
        }
    }
    // A window that is used up holds the account until it resets.
    for window in &account.windows {
        if !applies(&window.kind, model) || window.read_at.is_none() || window.used < 1.0 {
            continue;
        }
        match window.resets_at {
            Some(resets) if resets > now => later(resets),
            // Past its reset: the reading is old, and the window is new.
            Some(_) => {}
            None => return Free::Limited,
        }
    }
    at.map_or(Free::Now, Free::At)
}

fn applies(kind: &WindowKind, model: &str) -> bool {
    match kind {
        WindowKind::Short | WindowKind::Week => true,
        WindowKind::Scoped { models } => models.iter().any(|m| m == model),
    }
}

/// The account of those that can serve the model now: there is one where
/// each harness runs on one API provider. Where a gateway run alone (or an
/// older record) gives more, new threads are shared out: one billed by use
/// last, then the fewest threads, then by name.
///
/// Accounts the thread prefers (`prefer`, in order) come before the rest.
fn best<'a>(usable: impl Iterator<Item = &'a AccountView>, prefer: &[String], _model: &str, _now: Millis) -> Option<(&'a AccountView, Why)> {
    let rank = |a: &AccountView| prefer.iter().position(|name| *name == a.name).unwrap_or(usize::MAX);
    usable.min_by(|a, b| (rank(a), a.billed_by_use, a.threads, &a.name).cmp(&(rank(b), b.billed_by_use, b.threads, &b.name))).map(|account| (account, Why::Share))
}

/// A format's name as the record now writes it: rows kept before the
/// names changed still say `anthropic` for `messages` and `openai` for
/// `responses` (see [`pill_proto::request_format`]).
fn format_name(name: &str) -> &str {
    let name = name.trim();
    if name.eq_ignore_ascii_case("anthropic") || name.eq_ignore_ascii_case("messages") {
        "messages"
    } else if name.eq_ignore_ascii_case("openai") || name.eq_ignore_ascii_case("responses") {
        "responses"
    } else {
        name
    }
}

/// Whether an account written in format `account` speaks `asked`.
pub fn same_format(account: &str, asked: &str) -> bool {
    format_name(account) == format_name(asked)
}

/// Whether an account serves a request in the format `asked`: one of its
/// own format, or a chat completion at an API provider of the Responses
/// format (an OpenAI-compatible provider serves both; a sign-in serves no
/// request at all).
pub fn serves_format(account: &AccountView, asked: &str) -> bool {
    same_format(&account.format, asked)
        || (format_name(asked) == "chat" && format_name(&account.format) == "responses" && account.kind == AccountKind::Key)
}

/// Whether an account serves a request from `harness`: an API provider
/// serves the harnesses whose auth it is (`harnesses`, when the hub worked
/// them out: `only_harnesses`), and a sign-in serves none. A request whose
/// harness is not known is not held back. A harness's name is read as the
/// app reads it (`Claude Code`, `claude_code`, `claude-code@1.2`).
pub fn serves_harness(account: &AccountView, harness: Option<&str>) -> bool {
    if !crate::subscription::Via::of(account).sendable() {
        return false;
    }
    let Some(harness) = harness.map(str::trim).filter(|h| !h.is_empty()) else { return true };
    // Codex Security is never sent to an Antigravity or Gemini account
    // ([`is_antigravity_account`]), whatever the account lists. Where the
    // hub worked an account's harnesses out, only one it lists Codex
    // Security on by its exact id serves it: never one that lists Codex
    // alone (pill-router's Codex view among them), whose `withheld` the hub
    // worked out for Codex and not for Codex Security's anti-ban rule, and
    // never by a leading-word match (`codex` is `codex-security`'s first
    // word). An account given by hand, with none worked out, serves it.
    if is_codex_security_harness(Some(harness)) {
        if is_antigravity_account(account) {
            return false;
        }
        if account.harnesses.is_empty() && !account.only_harnesses {
            return true;
        }
        return account.harnesses.iter().any(|own| pill_proto::api::is_codex_security(own));
    }
    lists_harness(account, harness)
}

/// Whether a request in format `asked` may come from `harness`: Codex
/// Security speaks OpenAI's Responses API alone (`/v1/responses`, its
/// compaction and its standalone web search), so any other format from it (chat completions, Anthropic's
/// Messages) is refused before an account is looked for. Every other
/// harness, and a request whose harness is not known, may send any.
pub fn harness_sends_format(asked: &str, harness: Option<&str>) -> bool {
    !is_codex_security_harness(harness) || format_name(asked) == "responses"
}

/// Whether an account's harnesses take `harness`: every harness where the
/// hub worked none out, else those it lists, by any name.
fn lists_harness(account: &AccountView, harness: &str) -> bool {
    if account.harnesses.is_empty() && !account.only_harnesses {
        return true;
    }
    let id = pill_proto::api::harness_id(harness);
    account.harnesses.iter().any(|own| pill_proto::api::harness_id(own) == id || harness_is(harness.split('@').next().unwrap_or_default(), &squash(own)))
}

/// Whether an account serves `model` to a request from `harness`: not one
/// the hub withholds from that harness there (`withheld`: another maker's
/// model in a maker's harness, or one whose names leave the harness out),
/// as the harness's turns are told. A system job's seat carries the
/// harness it runs in, so it is held back the same. Only a request whose
/// seat names no harness (a gateway run alone, or a thread whose row has
/// none) is not held back.
pub fn serves_model_to(account: &AccountView, model: &str, harness: Option<&str>) -> bool {
    let Some(harness) = harness.map(str::trim).filter(|h| !h.is_empty()) else { return true };
    if is_codex_security_harness(Some(harness)) {
        // Codex Security: never an Antigravity or Gemini account, never a
        // model that is Antigravity's, Gemini's or another maker's than
        // Codex's, by the name asked or the account's own name for it,
        // whatever the hub withheld or did not.
        let upstream = account.models.get(model).map(|id| id.trim()).filter(|id| !id.is_empty());
        return !is_antigravity_account(account)
            && !blocked_for_codex_security(model)
            && !upstream.is_some_and(blocked_for_codex_security)
            && !withheld_from(account, model, CODEX_SECURITY_HARNESS)
            && !withheld_from(account, model, "codex");
    }
    !withheld_from(account, model, harness)
}

/// Whether the hub withholds `model` at `account` from `harness`.
fn withheld_from(account: &AccountView, model: &str, harness: &str) -> bool {
    if account.withheld.is_empty() {
        return false;
    }
    let id = pill_proto::api::harness_id(harness);
    account.withheld.iter().any(|(own, models)| pill_proto::api::harness_id(own) == id && models.iter().any(|m| m == model))
}

/// The harness a Codex Security run's seat names
/// ([`pill_proto::api::CODEX_SECURITY`]), held off Antigravity altogether.
/// The owner's rule: an Antigravity account Codex Security runs on is
/// banned, so no Antigravity or Gemini account or model is ever sent one of
/// its requests, whatever an account's settings or a request's model say.
pub const CODEX_SECURITY_HARNESS: &str = pill_proto::api::CODEX_SECURITY;

/// Whether a seat's harness is Codex Security's: `codex-security`,
/// `codex_security` or `codexsecurity`, in any case, with or without an
/// `@version` ([`pill_proto::api::is_codex_security`]).
pub fn is_codex_security_harness(harness: Option<&str>) -> bool {
    harness.is_some_and(pill_proto::api::is_codex_security)
}

/// Whether an account is Antigravity's (its provider, pill-router's
/// Antigravity view, or a name that says so) or speaks Gemini's format:
/// never one Codex Security is sent to.
pub fn is_antigravity_account(account: &AccountView) -> bool {
    pill_proto::api::provider_is(&account.provider, "google-antigravity")
        || pill_proto::api::provider_is(&account.provider, "google")
        || pill_proto::api::provider_is(&account.provider, "gemini")
        || account.name.eq_ignore_ascii_case(pill_proto::api::PILL_ROUTER_GATEWAY_ANTIGRAVITY)
        || account.name.to_ascii_lowercase().contains("antigravity")
        || account.provider.to_ascii_lowercase().contains("antigravity")
        || format_name(&account.format).eq_ignore_ascii_case("gemini")
        || account.address.to_ascii_lowercase().contains("googleapis.com")
}

/// Whether a model, by a name or an id, is one Codex Security may never
/// run: Antigravity's, Google's or Gemini's, or another maker's than
/// OpenAI's ([`pill_proto::api::blocked_for_codex_security`], the one rule
/// the hub, the gateway and the app share).
pub fn blocked_for_codex_security(id: &str) -> bool {
    pill_proto::api::blocked_for_codex_security(id)
}

/// What is known of each listed model (`names`) that a thread's accounts
/// serve, for the model list: read only from the accounts the thread may
/// use (`seat.eligible`), its bound account's word first, then those
/// serving its harness, then the rest, each filling in only what those
/// before it left unknown.
pub fn listed_caps(
    accounts: &[AccountView],
    names: &[String],
    seat: &crate::hub::Seat,
    bound: Option<&str>,
) -> std::collections::BTreeMap<String, pill_proto::GatewayModelCaps> {
    let mut ranked: Vec<(u8, &AccountView)> = accounts
        .iter()
        .filter(|a| seat.eligible.as_ref().is_none_or(|eligible| eligible.contains(&a.name)))
        .map(|a| {
            let rank = if bound == Some(a.name.as_str()) {
                0
            } else if serves_harness(a, seat.harness.as_deref()) {
                1
            } else {
                2
            };
            (rank, a)
        })
        .collect();
    // Stable: accounts of one rank stay in the order given (by name).
    ranked.sort_by_key(|(rank, _)| *rank);
    let mut caps = std::collections::BTreeMap::new();
    for name in names {
        let mut known = pill_proto::GatewayModelCaps::default();
        for (_, account) in &ranked {
            if let Some(theirs) = account.model_caps.get(name) {
                known.fill_missing(theirs);
            }
        }
        if !known.is_empty() {
            caps.insert(name.clone(), known);
        }
    }
    caps
}

/// Whether a harness's name, as the app reads it, is the harness `own`
/// (squashed): its words joined from the start make `own`.
fn harness_is(name: &str, own: &str) -> bool {
    // Claude Code's harness row may be named `claude` alone.
    if own == "claudecode" && squash(name) == "claude" {
        return true;
    }
    let mut joined = String::new();
    for word in name.split(|c: char| c.is_whitespace() || c == '-' || c == '_') {
        joined.push_str(&squash(word));
        if joined == own {
            return true;
        }
        if joined.len() >= own.len() {
            break;
        }
    }
    false
}

/// A name in lowercase letters and digits only, as the app compares
/// harness names.
fn squash(name: &str) -> String {
    name.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
}

/// Picks the account for one request.
pub fn pick(accounts: &[AccountView], ask: &Ask<'_>, rules: &Rules) -> Pick {
    if !harness_sends_format(ask.format, ask.harness) {
        return Pick::NoSuchModel;
    }
    let serving: Vec<&AccountView> = accounts
        .iter()
        .filter(|a| {
            serves_format(a, ask.format)
                && a.models.contains_key(ask.model)
                && serves_harness(a, ask.harness)
                && serves_model_to(a, ask.model, ask.harness)
        })
        .collect();
    if serving.is_empty() {
        return Pick::NoSuchModel;
    }
    // Only an account whose reach covers the thread serves it, ever: a
    // bound one out of reach is as if it were gone.
    let serving: Vec<&AccountView> = match ask.eligible {
        Some(eligible) => serving
            .into_iter()
            .filter(|a| eligible.iter().any(|name| name == &a.name))
            .collect(),
        None => serving,
    };
    if serving.is_empty() {
        return Pick::OutOfReach;
    }
    let no_room = || Pick::NoRoom {
        state: state_of(serving.iter().copied(), ask.model, ask.now, |_| None),
    };
    let short = |until: Millis| ask.waited_ms + (until - ask.now) <= rules.short_lock_ms;
    let down = |account: &AccountView| ask.down.contains(&account.name);
    let stay = |account: &AccountView| Pick::Go {
        account: account.name.clone(),
        from: None,
        why: Why::Bound,
    };

    // A bound thread stays, and waits out a short lock.
    let mut leaving: Option<Why> = None;
    // Its own account, free to serve it but not answering.
    let mut silent: Option<&AccountView> = None;
    if let Some(bound) = ask.bound {
        match serving.iter().find(|a| a.name == bound) {
            Some(account) => match free(account, ask.model, ask.now) {
                Free::Now if !down(account) => return stay(account),
                // Not answering. It moves if it may and another can serve;
                // if not, its own account is asked again.
                Free::Now if !ask.may_move => return stay(account),
                Free::Now => {
                    leaving = Some(Why::Unreachable);
                    silent = Some(*account);
                }
                Free::At(until) if short(until) => {
                    return Pick::Wait {
                        account: account.name.clone(),
                        until,
                    }
                }
                Free::At(until) => leaving = Some(Why::Locked { until }),
                Free::Limited => leaving = Some(Why::Limited),
                Free::SignIn => leaving = Some(Why::SignIn),
                Free::Off => leaving = Some(Why::Off),
            },
            // The thread's requests come in another format now, and this
            // account does not speak it. It is bound again.
            None if accounts.iter().any(|a| {
                a.name == bound
                    && !serves_format(a, ask.format)
                    && ask.eligible.is_none_or(|e| e.iter().any(|n| n == bound))
            }) =>
            {
                leaving = Some(Why::Format)
            }
            None => leaving = Some(Why::Gone),
        }
        if !ask.may_move && leaving != Some(Why::Format) {
            // Its moves are spent: it has no account to go to.
            return no_room();
        }
    }

    // A new thread, or one that must move: the best account free now whose
    // address answers.
    let usable = serving
        .iter()
        .copied()
        .filter(|a| free(a, ask.model, ask.now) == Free::Now && !down(a));
    if let Some((account, why)) = best(usable, ask.prefer, ask.model, ask.now) {
        return Pick::Go {
            account: account.name.clone(),
            from: leaving.as_ref().and(ask.bound.map(str::to_owned)),
            why: leaving.unwrap_or(why),
        };
    }
    // None answers. A thread whose own account is among them stays on it,
    // and a new one takes the best of them: one that is asked is how it is
    // found to answer again.
    if let Some(account) = silent {
        return stay(account);
    }
    let unanswering = serving
        .iter()
        .copied()
        .filter(|a| free(a, ask.model, ask.now) == Free::Now);
    if let Some((account, why)) = best(unanswering, ask.prefer, ask.model, ask.now) {
        return Pick::Go {
            account: account.name.clone(),
            from: leaving.as_ref().and(ask.bound.map(str::to_owned)),
            why: leaving.unwrap_or(why),
        };
    }

    // Nothing is free now. If one is free soon, wait for it.
    let soonest = serving
        .iter()
        .filter_map(|a| match free(a, ask.model, ask.now) {
            Free::At(until) => Some((until, &a.name)),
            _ => None,
        })
        .min();
    if let Some((until, name)) = soonest {
        if short(until) {
            return Pick::Wait {
                account: name.clone(),
                until,
            };
        }
    }
    no_room()
}

/// A model's state, from the accounts that serve it.
///
/// `unreachable` says since when an account's address has not answered, if
/// it has not. A model is `down` when accounts are free to serve it and
/// none of them answers.
///
/// A sign-in counts here while a harness runs on it: that harness talks to
/// its provider directly, so a healthy sign-in keeps its models up even
/// though the gateway never sends anything to it (`pick` and
/// `serves_harness` still refuse it). A sign-in the hub worked out runs no
/// harness (`only_harnesses` with none: its harness was switched to an API
/// provider) counts for nothing, so a model whose only working route is
/// gone shows it. An API key still counts when no harness runs on it:
/// system jobs (Naming, Memory) ask it directly through the gateway, which
/// sends a request with no harness to it (`serves_harness(None)`).
pub fn model_state(
    accounts: &[AccountView],
    model: &str,
    now: Millis,
    unreachable: impl Fn(&str) -> Option<Millis>,
) -> ModelState {
    let serving = accounts
        .iter()
        .filter(|a| a.models.contains_key(model) && !(a.kind == AccountKind::SignIn && a.only_harnesses && a.harnesses.is_empty()));
    state_of(serving, model, now, unreachable)
}

/// The same, from the accounts already known to serve the model.
fn state_of<'a>(
    serving: impl Iterator<Item = &'a AccountView>,
    model: &str,
    now: Millis,
    unreachable: impl Fn(&str) -> Option<Millis>,
) -> ModelState {
    let (mut any_free, mut reachable) = (false, false);
    let mut down_since: Option<Millis> = None;
    let mut limited_until: Option<Millis> = None;
    let (mut limited, mut sign_in) = (false, false);
    for account in serving {
        match free(account, model, now) {
            Free::Now => {
                any_free = true;
                match unreachable(&account.name) {
                    // It went down when the last of them did.
                    Some(since) => down_since = Some(down_since.map_or(since, |s| s.max(since))),
                    None => reachable = true,
                }
            }
            Free::At(until) => limited_until = Some(limited_until.map_or(until, |u| u.min(until))),
            Free::Limited => limited = true,
            Free::SignIn => sign_in = true,
            Free::Off => {}
        }
    }
    if any_free {
        return match down_since {
            Some(since) if !reachable => ModelState::Down { since },
            _ => ModelState::Up,
        };
    }
    if limited_until.is_some() || limited {
        // The soonest end known; empty where none is.
        return ModelState::Limited {
            until: limited_until,
        };
    }
    if sign_in {
        return ModelState::SignIn;
    }
    ModelState::Off
}

/// Every model some account lists, each with its state.
pub fn model_states(
    accounts: &[AccountView],
    now: Millis,
    unreachable: impl Fn(&str) -> Option<Millis>,
) -> Vec<(String, ModelState)> {
    let mut names: Vec<&String> = accounts.iter().flat_map(|a| a.models.keys()).collect();
    names.sort();
    names.dedup();
    names
        .into_iter()
        .map(|name| (name.clone(), model_state(accounts, name, now, &unreachable)))
        .collect()
}

// ----------------------------------------------------------- what an answer means

/// What a provider's answer says about the account it came through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Nothing against the account: a good answer, or a fault in the
    /// request itself, which is the caller's and is passed on as it came.
    Fine,
    /// The account cannot serve this model for now. `after` is the time the
    /// provider gave, if it gave one.
    TryLater { after: Option<Duration> },
    /// The account is out of what it pays with for this model, with no end
    /// known. Held against that model only, and for a bounded time
    /// ([`spent_lock`]).
    Spent,
    /// The credential was refused.
    Refused,
    /// The provider failed. Not the account's fault and not the request's.
    Failed,
}

/// Reads a status as a verdict. A provider plugin may one day read more
/// (its own limit headers); this is what any provider's status means.
pub fn verdict(status: u16, retry_after: Option<Duration>) -> Verdict {
    match status {
        401 => Verdict::Refused,
        402 => Verdict::Spent,
        429 => Verdict::TryLater { after: retry_after },
        500..=599 => Verdict::Failed,
        // Every other 4xx is about the request: too long, malformed, not
        // allowed. It is never held against the account.
        _ => Verdict::Fine,
    }
}

/// How long to lock an account for a model after a "try again" with no
/// time: the set time, doubled for each one in a row, up to the set most.
pub fn untimed_lock(rules: &Rules, in_a_row: u32) -> i64 {
    let doubled = rules
        .untimed_lock_ms
        .saturating_mul(1i64 << in_a_row.saturating_sub(1).min(20));
    doubled.min(rules.untimed_lock_max_ms).max(1)
}

/// How long to lock an account for a model after a 402 (out of what it
/// pays with): the set time, doubled for each one in a row, up to the set
/// most. Always an end: a 402 never holds an account for good.
pub fn spent_lock(rules: &Rules, in_a_row: u32) -> i64 {
    let doubled = rules
        .spent_lock_ms
        .saturating_mul(1i64 << in_a_row.saturating_sub(1).min(20));
    doubled.min(rules.spent_lock_max_ms).max(1)
}

/// Reads a `retry-after` value: seconds, or a date.
pub fn retry_after(value: &str, now: Millis) -> Option<Duration> {
    let value = value.trim();
    if let Ok(seconds) = value.parse::<f64>() {
        return (seconds.is_finite() && seconds >= 0.0)
            .then(|| Duration::from_secs_f64(seconds.min(86_400.0 * 365.0)));
    }
    let at = http_date(value)?;
    Some(Duration::from_millis((at - now).max(0) as u64))
}

/// How long a provider's "try later" (429, or a router's 409) says to wait,
/// from wherever it says it, first found first:
///
/// 1. a `quotaResetTimeStamp` in the error's details (when the quota resets);
/// 2. a `retryDelay` in the error's details (`"12.5s"`, Google's `RetryInfo`);
/// 3. the `retry-after`, `x-ratelimit-reset-after` (seconds) or
///    `x-ratelimit-reset` (epoch seconds) header;
/// 4. "reset after 1h2m3s" in the error's message.
///
/// The wait in ms from `now`. None where it says nothing that can be read.
pub fn limit_hint(status: u16, headers: &hyper::http::HeaderMap, body: &[u8], now: Millis) -> Option<Millis> {
    if !matches!(status, 409 | 429) {
        return None;
    }
    let error = serde_json::from_slice::<serde_json::Value>(body).ok().and_then(|v| v.get("error").cloned());
    let details: Vec<serde_json::Value> = error
        .as_ref()
        .and_then(|e| e.get("details"))
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    // 1. When the quota resets.
    for detail in &details {
        let at = detail.get("metadata").and_then(|m| m.get("quotaResetTimeStamp")).and_then(serde_json::Value::as_str).and_then(rfc3339);
        if let Some(at) = at {
            return Some((at - now).max(0));
        }
    }
    // 2. How long to wait.
    for detail in &details {
        if let Some(delay) = detail.get("retryDelay").and_then(serde_json::Value::as_str).and_then(google_duration) {
            return Some(delay);
        }
    }
    // 3. The headers.
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).map(str::trim);
    if let Some(after) = header("retry-after").and_then(|v| retry_after(v, now)) {
        return Some(after.as_millis() as Millis);
    }
    if let Some(seconds) = header("x-ratelimit-reset-after").and_then(|v| v.parse::<f64>().ok()).filter(|s| s.is_finite() && *s >= 0.0) {
        return Some((seconds * 1000.0) as Millis);
    }
    if let Some(epoch) = header("x-ratelimit-reset").and_then(|v| v.parse::<f64>().ok()).filter(|s| s.is_finite() && *s > 0.0) {
        let at = if epoch > 100_000_000_000.0 { epoch as Millis } else { (epoch * 1000.0) as Millis };
        return Some((at - now).max(0));
    }
    // 4. The message.
    let message = error.as_ref().and_then(|e| e.get("message")).and_then(serde_json::Value::as_str)?;
    reset_after(message)
}

/// Whether the account's limits, as last read, leave room for `model`: at
/// least one window that covers it was read, and none that covers it is
/// used up. False where nothing covering it was read.
pub fn quota_reads_free(account: &AccountView, model: &str) -> bool {
    let covering: Vec<&pill_proto::Window> = account
        .windows
        .iter()
        .filter(|w| match &w.kind {
            WindowKind::Scoped { models } => models.iter().any(|m| m == model),
            _ => true,
        })
        .filter(|w| w.read_at.is_some())
        .collect();
    !covering.is_empty() && covering.iter().all(|w| w.used < 1.0)
}

/// Google's duration: `"12.5s"`, in ms.
fn google_duration(text: &str) -> Option<Millis> {
    let seconds: f64 = text.trim().strip_suffix('s')?.parse().ok()?;
    (seconds.is_finite() && seconds >= 0.0).then(|| (seconds * 1000.0).round() as Millis)
}

/// "reset after 1h2m3s" (any of the three), in ms.
fn reset_after(message: &str) -> Option<Millis> {
    let lower = message.to_ascii_lowercase();
    let at = lower.find("reset after")?;
    let rest = lower[at + "reset after".len()..].trim_start();
    let (mut total, mut number, mut any) = (0i64, String::new(), false);
    for c in rest.chars() {
        match c {
            '0'..='9' => number.push(c),
            'h' | 'm' | 's' if !number.is_empty() => {
                let n: i64 = number.parse().ok()?;
                total += n * match c {
                    'h' => 3_600_000,
                    'm' => 60_000,
                    _ => 1_000,
                };
                number.clear();
                any = true;
            }
            _ => break,
        }
    }
    any.then_some(total)
}

/// Days since 1970-01-01 of a civil date.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// A time as RFC 3339 writes it (`2026-11-26T15:00:00.5Z`, or with an
/// offset), in ms since the epoch.
pub fn rfc3339(text: &str) -> Option<Millis> {
    let text = text.trim();
    let (date, time) = text.split_once(['T', 't', ' '])?;
    let mut d = date.split('-');
    let (year, month, day): (i64, i64, i64) = (d.next()?.parse().ok()?, d.next()?.parse().ok()?, d.next()?.parse().ok()?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (clock, offset) = if let Some(clock) = time.strip_suffix(['Z', 'z']) {
        (clock, 0)
    } else {
        let at = time.rfind(['+', '-'])?;
        let (clock, zone) = time.split_at(at);
        let sign = if zone.starts_with('-') { -1 } else { 1 };
        let (h, m) = zone[1..].split_once(':')?;
        (clock, sign * (h.parse::<i64>().ok()? * 60 + m.parse::<i64>().ok()?) * 60_000)
    };
    let mut c = clock.split(':');
    let hour: i64 = c.next()?.parse().ok()?;
    let minute: i64 = c.next()?.parse().ok()?;
    let seconds: f64 = c.next()?.parse().ok()?;
    if hour > 23 || minute > 59 || !(0.0..61.0).contains(&seconds) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some((days * 86_400 + hour * 3_600 + minute * 60) * 1000 + (seconds * 1000.0).round() as Millis - offset)
}

/// Reads a date as HTTP writes it: `Sun, 06 Nov 1994 08:49:37 GMT`.
fn http_date(value: &str) -> Option<Millis> {
    let rest = value.split_once(", ")?.1;
    let mut parts = rest.split(' ');
    let day: i64 = parts.next()?.parse().ok()?;
    let month = match parts.next()? {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let year: i64 = parts.next()?.parse().ok()?;
    let mut clock = parts.next()?.split(':');
    let hour: i64 = clock.next()?.parse().ok()?;
    let minute: i64 = clock.next()?.parse().ok()?;
    let second: i64 = clock.next()?.parse().ok()?;
    if parts.next()? != "GMT" || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60
    {
        return None;
    }
    // Days since 1970-01-01, by the usual civil-calendar count.
    let days = days_from_civil(year, month, day);
    Some((days * 86_400 + hour * 3_600 + minute * 60 + second) * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::{AccountKind, ModelLock, Window};
    use std::collections::BTreeMap;

    const HOUR: Millis = 3_600_000;
    const NOW: Millis = 1_800_000_000_000;

    fn account(name: &str) -> AccountView {
        AccountView {
            name: name.into(),
            provider: "north".into(),
            kind: AccountKind::Key,
            format: "messages".into(),
            address: "http://north.example".into(),
            credential: name.into(),
            key_in: None,
            models: BTreeMap::from([("small-one".to_string(), "small-one-there".to_string())]),
            state: AccountState::Ok,
            cause: None,
            until: None,
            locks: vec![],
            windows: vec![],
            billed_by_use: true,
            threads: 0,
            created_rev: Default::default(),
            renew_lead_ms: None,
            harnesses: Vec::new(),
            only_harnesses: false,
            withheld: Default::default(),
            leased: false,
            model_caps: Default::default(),
        }
    }

    fn week(used: f64, resets_in: Millis) -> Window {
        Window {
            name: "week".into(),
            kind: WindowKind::Week,
            used,
            resets_at: Some(NOW + resets_in),
            read_at: Some(NOW - 60_000),
            error: None,
            allowance: None,
        }
    }

    fn short(used: f64, resets_in: Millis) -> Window {
        Window {
            name: "short".into(),
            kind: WindowKind::Short,
            used,
            resets_at: Some(NOW + resets_in),
            read_at: Some(NOW - 60_000),
            error: None,
            allowance: None,
        }
    }

    #[test]
    fn listed_caps_read_the_bound_account_then_the_harnesss_then_the_rest() {
        use pill_proto::GatewayModelCaps;
        let caps = |window: u64, reasoning: Option<bool>| BTreeMap::from([("m".to_string(), GatewayModelCaps { context_window: Some(window), supports_reasoning: reasoning, ..Default::default() })]);
        // `a` serves another harness only; `b` serves Pi; `c` is bound.
        let a = AccountView { harnesses: vec!["opencode".into()], only_harnesses: true, model_caps: caps(1, Some(false)), ..account("a") };
        let b = AccountView { harnesses: vec!["pi".into()], only_harnesses: true, model_caps: caps(2, None), ..account("b") };
        let c = AccountView { harnesses: vec!["opencode".into()], only_harnesses: true, model_caps: BTreeMap::from([("m".to_string(), GatewayModelCaps { max_output_tokens: Some(9), ..Default::default() })]), ..account("c") };
        let seat = |eligible: Option<Vec<String>>| crate::hub::Seat { thread: pill_proto::IdGen::new().id(1), role: None, project: None, harness: Some("pi".into()), root: None, compartment: None, eligible, turn: None, prefer: Vec::new() };
        let names = ["m".to_string(), "none".to_string()];
        let all = [a.clone(), b.clone(), c.clone()];
        let got = listed_caps(&all, &names, &seat(None), Some("c"));
        assert_eq!(got["m"], GatewayModelCaps { context_window: Some(2), max_output_tokens: Some(9), supports_reasoning: Some(false), ..Default::default() });
        assert!(!got.contains_key("none"));
        // Not bound: the harness's account first.
        assert_eq!(listed_caps(&all, &names, &seat(None), None)["m"].context_window, Some(2));
        // Only `a` may be used: only its word.
        let got = listed_caps(&all, &names, &seat(Some(vec!["a".into()])), Some("c"));
        assert_eq!(got["m"], GatewayModelCaps { context_window: Some(1), supports_reasoning: Some(false), ..Default::default() });
        assert!(listed_caps(&all, &names, &seat(Some(Vec::new())), None).is_empty());
    }

    fn known(name: &str, used: f64, resets_in: Millis) -> AccountView {
        AccountView {
            windows: vec![week(used, resets_in)],
            ..account(name)
        }
    }

    fn ask(bound: Option<&'static str>) -> Ask<'static> {
        Ask {
            format: "messages",
            model: "small-one",
            bound,
            waited_ms: 0,
            may_move: true,
            down: &[],
            now: NOW,
            harness: None,
            eligible: None,
            prefer: &[],
        }
    }

    /// A thread of a multi-source harness that chose no source is put
    /// first on the accounts its turns try first, in order, whatever the
    /// others' threads or billing; with none preferred, shared out as ever.
    #[test]
    fn a_thread_is_put_on_the_account_it_prefers_first() {
        let accounts = vec![AccountView { threads: 5, ..account("router") }, account("moon"), AccountView { billed_by_use: false, ..account("lab") }];
        let prefer = vec!["router".to_string(), "moon".to_string()];
        let picked = pick(&accounts, &Ask { prefer: &prefer, ..ask(None) }, &Rules::default());
        assert_eq!(go(&picked).0, "router", "its first source, though it holds the most threads");
        let prefer_moon = vec!["moon".to_string()];
        assert_eq!(go(&pick(&accounts, &Ask { prefer: &prefer_moon, ..ask(None) }, &Rules::default())).0, "moon");
        assert_eq!(go(&pick(&accounts, &ask(None), &Rules::default())).0, "lab", "none preferred: one not billed by use first, as ever");
        // A bound thread stays where it is.
        assert_eq!(go(&pick(&accounts, &Ask { prefer: &prefer, ..ask(Some("moon")) }, &Rules::default())).0, "moon");
    }

    fn go(pick: &Pick) -> (&str, Option<&str>, &Why) {
        match pick {
            Pick::Go { account, from, why } => (account.as_str(), from.as_deref(), why),
            other => panic!("expected an account, got {other:?}"),
        }
    }

    #[test]
    fn a_thread_leaves_an_account_whose_address_is_not_answering_when_another_can_serve() {
        let accounts = [known("a", 0.5, 10 * HOUR), known("b", 0.5, 10 * HOUR)];
        let down = ["a".to_string()];
        let asked = Ask {
            down: &down,
            ..ask(Some("a"))
        };
        let pick = pick(&accounts, &asked, &Rules::default());
        assert_eq!(go(&pick), ("b", Some("a"), &Why::Unreachable));
    }

    #[test]
    fn a_thread_stays_on_an_account_that_is_not_answering_when_nothing_else_can_serve() {
        // The only other account is at a limit, so its own is asked again:
        // that is how it is found to answer.
        let mut b = known("b", 1.0, 10 * HOUR);
        b.state = AccountState::Limited;
        let accounts = [known("a", 0.5, 10 * HOUR), b];
        let down = ["a".to_string()];
        let asked = Ask {
            down: &down,
            ..ask(Some("a"))
        };
        assert_eq!(
            go(&pick(&accounts, &asked, &Rules::default())),
            ("a", None, &Why::Bound)
        );

        // The same when its moves are spent.
        let accounts = [known("a", 0.5, 10 * HOUR), known("b", 0.5, 10 * HOUR)];
        let asked = Ask {
            down: &down,
            may_move: false,
            ..ask(Some("a"))
        };
        assert_eq!(
            go(&pick(&accounts, &asked, &Rules::default())),
            ("a", None, &Why::Bound)
        );
    }

    #[test]
    fn a_new_thread_passes_over_an_address_that_is_not_answering_unless_none_answers() {
        // "a" has the most to lose and would be taken, were it answering.
        let accounts = [known("a", 0.1, HOUR), known("b", 0.9, 100 * HOUR)];
        let down = ["a".to_string()];
        let asked = Ask {
            down: &down,
            ..ask(None)
        };
        assert_eq!(
            go(&pick(&accounts, &asked, &Rules::default())),
            ("b", None, &Why::Share)
        );

        let down = ["a".to_string(), "b".to_string()];
        let asked = Ask {
            down: &down,
            ..ask(None)
        };
        assert_eq!(
            go(&pick(&accounts, &asked, &Rules::default())),
            ("a", None, &Why::Share)
        );
    }

    #[test]
    fn a_bound_thread_stays_where_it_is() {
        // "b" has far more to lose, and the thread still stays on "a".
        let accounts = [known("a", 0.9, 100 * HOUR), known("b", 0.1, HOUR)];
        let pick = pick(&accounts, &ask(Some("a")), &Rules::default());
        assert_eq!(go(&pick), ("a", None, &Why::Bound));
    }

    #[test]
    fn a_short_lock_is_waited_for() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 30_000,
        }];
        let accounts = [a, known("b", 0.1, HOUR)];
        let picked = pick(&accounts, &ask(Some("a")), &Rules::default());
        assert_eq!(
            picked,
            Pick::Wait {
                account: "a".into(),
                until: NOW + 30_000
            }
        );
    }

    #[test]
    fn a_lock_on_another_model_does_not_count() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.locks = vec![ModelLock {
            model: "large-one".into(),
            until: NOW + 30_000,
        }];
        let picked = pick(&[a], &ask(Some("a")), &Rules::default());
        assert_eq!(go(&picked).0, "a");
    }

    #[test]
    fn a_wait_already_spent_makes_a_short_lock_long() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 30_000,
        }];
        let accounts = [a, known("b", 0.1, HOUR)];
        let mut asked = ask(Some("a"));
        asked.waited_ms = 100_000;
        let picked = pick(&accounts, &asked, &Rules::default());
        assert_eq!(
            go(&picked),
            (
                "b",
                Some("a"),
                &Why::Locked {
                    until: NOW + 30_000
                }
            )
        );
    }

    #[test]
    fn a_long_lock_moves_the_thread_and_says_why() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 2 * HOUR,
        }];
        let accounts = [a, known("b", 0.1, HOUR)];
        let picked = pick(&accounts, &ask(Some("a")), &Rules::default());
        assert_eq!(
            go(&picked),
            (
                "b",
                Some("a"),
                &Why::Locked {
                    until: NOW + 2 * HOUR
                }
            )
        );
    }

    #[test]
    fn signed_out_switched_off_and_gone_all_move_the_thread() {
        for (state, why) in [
            (AccountState::SignIn, Why::SignIn),
            (AccountState::Off, Why::Off),
        ] {
            let mut a = known("a", 0.5, 10 * HOUR);
            a.state = state;
            let accounts = [a, known("b", 0.1, HOUR)];
            let picked = pick(&accounts, &ask(Some("a")), &Rules::default());
            assert_eq!(go(&picked), ("b", Some("a"), &why));
        }
        let accounts = [known("b", 0.1, HOUR)];
        let picked = pick(&accounts, &ask(Some("a")), &Rules::default());
        assert_eq!(go(&picked), ("b", Some("a"), &Why::Gone));
    }

    #[test]
    fn a_thread_moves_only_to_an_account_that_serves_the_same_model() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.state = AccountState::Off;
        let mut other = known("b", 0.1, HOUR);
        other.models = BTreeMap::from([("large-one".to_string(), "large".to_string())]);
        let picked = pick(&[a, other], &ask(Some("a")), &Rules::default());
        assert_eq!(
            picked,
            Pick::NoRoom {
                state: ModelState::Off
            }
        );
    }

    #[test]
    fn a_request_goes_only_to_an_account_that_speaks_its_format() {
        let mut other = known("b", 0.1, HOUR);
        other.format = "responses".into();
        let accounts = [known("a", 0.9, 100 * HOUR), other];
        // "b" has far more to lose, and speaks another format.
        assert_eq!(
            go(&pick(&accounts, &ask(None), &Rules::default())),
            ("a", None, &Why::Share)
        );
        let asked = Ask {
            format: "responses",
            ..ask(None)
        };
        assert_eq!(
            go(&pick(&accounts, &asked, &Rules::default())),
            ("b", None, &Why::Share)
        );
        let asked = Ask {
            format: "another",
            ..ask(None)
        };
        assert_eq!(
            pick(&accounts, &asked, &Rules::default()),
            Pick::NoSuchModel
        );
    }

    #[test]
    fn a_thread_whose_harness_changed_is_bound_again_once_and_stays() {
        let mut other = known("b", 0.5, 10 * HOUR);
        other.format = "responses".into();
        let accounts = [known("a", 0.1, HOUR), other];
        // Bound to "a", and its request now comes in the format "b" speaks.
        let asked = Ask {
            format: "responses",
            ..ask(Some("a"))
        };
        let picked = pick(&accounts, &asked, &Rules::default());
        assert_eq!(go(&picked), ("b", Some("a"), &Why::Format));
        // A request that may not move its thread is still bound again: no
        // account of the old format can ever serve it.
        let spent = Ask {
            may_move: false,
            ..asked
        };
        let picked = pick(&accounts, &spent, &Rules::default());
        assert_eq!(go(&picked), ("b", Some("a"), &Why::Format));
        // From then on it is where it is bound, though "a" has more to lose.
        let asked = Ask {
            format: "responses",
            ..ask(Some("b"))
        };
        let picked = pick(&accounts, &asked, &Rules::default());
        assert_eq!(go(&picked), ("b", None, &Why::Bound));
        // An account that is gone is still said to be gone.
        let asked = Ask {
            format: "responses",
            ..ask(Some("c"))
        };
        let picked = pick(&accounts, &asked, &Rules::default());
        assert_eq!(go(&picked), ("b", Some("c"), &Why::Gone));
    }

    #[test]
    fn a_request_out_of_moves_does_not_move() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 2 * HOUR,
        }];
        let accounts = [a, known("b", 0.1, HOUR)];
        let mut asked = ask(Some("a"));
        asked.may_move = false;
        assert!(matches!(
            pick(&accounts, &asked, &Rules::default()),
            Pick::NoRoom { .. }
        ));
    }



    #[test]
    fn an_account_at_a_short_limit_is_skipped() {
        let mut b = known("b", 0.7, 2 * HOUR);
        b.windows.push(short(1.0, HOUR));
        let accounts = [known("a", 0.4, 100 * HOUR), b];
        assert_eq!(go(&pick(&accounts, &ask(None), &Rules::default())).0, "a");
    }






    #[test]
    fn with_nothing_free_a_new_thread_waits_for_a_short_lock_or_is_told_when() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 20_000,
        }];
        let mut b = known("b", 0.5, 10 * HOUR);
        b.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 50_000,
        }];
        let picked = pick(&[a.clone(), b.clone()], &ask(None), &Rules::default());
        assert_eq!(
            picked,
            Pick::Wait {
                account: "a".into(),
                until: NOW + 20_000
            }
        );

        a.locks[0].until = NOW + 3 * HOUR;
        b.locks[0].until = NOW + 2 * HOUR;
        let picked = pick(&[a, b], &ask(None), &Rules::default());
        assert_eq!(
            picked,
            Pick::NoRoom {
                state: ModelState::Limited {
                    until: Some(NOW + 2 * HOUR)
                }
            }
        );
    }

    #[test]
    fn no_account_listing_the_model_is_not_the_same_as_no_room() {
        let accounts = [known("a", 0.5, 10 * HOUR)];
        let mut asked = ask(None);
        asked.model = "never-heard-of";
        assert_eq!(
            pick(&accounts, &asked, &Rules::default()),
            Pick::NoSuchModel
        );
    }

    #[test]
    fn a_model_state_says_why_it_is_not_up() {
        let up = known("a", 0.5, 10 * HOUR);
        let state = |accounts: &[AccountView]| model_state(accounts, "small-one", NOW, |_| None);
        assert_eq!(state(std::slice::from_ref(&up)), ModelState::Up);

        let mut limited = up.clone();
        limited.state = AccountState::Limited;
        limited.until = Some(NOW + HOUR);
        let mut later = limited.clone();
        later.until = Some(NOW + 5 * HOUR);
        assert_eq!(
            state(&[limited.clone(), later]),
            ModelState::Limited {
                until: Some(NOW + HOUR)
            }
        );

        let mut signed_out = up.clone();
        signed_out.state = AccountState::SignIn;
        assert_eq!(state(&[signed_out.clone()]), ModelState::SignIn);
        // One limited and one signed out: it comes back by itself, so it is limited.
        assert_eq!(
            state(&[signed_out, limited]),
            ModelState::Limited {
                until: Some(NOW + HOUR)
            }
        );

        let mut off = up.clone();
        off.state = AccountState::Off;
        assert_eq!(state(&[off]), ModelState::Off);

        let mut no_end = up.clone();
        no_end.state = AccountState::Limited;
        assert_eq!(state(&[no_end]), ModelState::Limited { until: None });

        // Down: free to serve, and none of them answers.
        let down = model_state(
            &[up.clone(), known("b", 0.1, HOUR)],
            "small-one",
            NOW,
            |name| {
                Some(if name == "a" {
                    NOW - 9_000
                } else {
                    NOW - 4_000
                })
            },
        );
        assert_eq!(down, ModelState::Down { since: NOW - 4_000 });
        let one_answers = model_state(&[up, known("b", 0.1, HOUR)], "small-one", NOW, |name| {
            (name == "a").then_some(NOW)
        });
        assert_eq!(one_answers, ModelState::Up);
    }

    #[test]
    fn a_limit_that_has_ended_no_longer_holds() {
        let mut a = known("a", 0.5, 10 * HOUR);
        a.state = AccountState::Limited;
        a.until = Some(NOW - 1);
        assert_eq!(free(&a, "small-one", NOW), Free::Now);
        let mut b = known("b", 0.5, 10 * HOUR);
        b.windows.push(short(1.0, -1));
        assert_eq!(free(&b, "small-one", NOW), Free::Now);
    }

    #[test]
    fn a_status_is_read_as_a_verdict() {
        assert_eq!(verdict(200, None), Verdict::Fine);
        // Faults in the request are never held against the account.
        for status in [400, 403, 404, 413, 422] {
            assert_eq!(verdict(status, None), Verdict::Fine, "{status}");
        }
        assert_eq!(verdict(401, None), Verdict::Refused);
        assert_eq!(verdict(402, None), Verdict::Spent);
        assert_eq!(verdict(429, None), Verdict::TryLater { after: None });
        let after = Some(Duration::from_secs(7));
        assert_eq!(verdict(429, after), Verdict::TryLater { after });
        for status in [500, 502, 503, 529] {
            assert_eq!(verdict(status, after), Verdict::Failed, "{status}");
        }
    }

    #[test]
    fn a_402_lock_always_ends_grows_and_stops_growing() {
        let rules = Rules::default();
        assert_eq!(spent_lock(&rules, 1), 600_000);
        assert_eq!(spent_lock(&rules, 2), 1_200_000);
        assert_eq!(spent_lock(&rules, 3), 2_400_000);
        assert_eq!(spent_lock(&rules, 4), 3_600_000);
        assert_eq!(spent_lock(&rules, u32::MAX), 3_600_000);
        // Even set to nothing, it has an end.
        let none = Rules { spent_lock_ms: 0, spent_lock_max_ms: 0, ..Rules::default() };
        assert_eq!(spent_lock(&none, 1), 1);
    }

    /// B73: a 402 for one model behind an API key or a router locks that
    /// model only, until a time; its other models are free now, and the
    /// locked one is free again once the lock ends.
    #[test]
    fn a_402_on_one_model_leaves_the_accounts_other_models_free() {
        let mut a = account("router");
        a.models.insert("big-one".into(), "big-one-there".into());
        let until = NOW + spent_lock(&Rules::default(), 1);
        a.locks = vec![ModelLock { model: "small-one".into(), until }];
        assert_eq!(free(&a, "small-one", NOW), Free::At(until));
        assert_eq!(free(&a, "big-one", NOW), Free::Now);
        assert_eq!(free(&a, "small-one", until), Free::Now);
    }

    #[test]
    fn a_lock_with_no_time_grows_and_stops_growing() {
        let rules = Rules::default();
        assert_eq!(untimed_lock(&rules, 1), 30_000);
        assert_eq!(untimed_lock(&rules, 2), 60_000);
        assert_eq!(untimed_lock(&rules, 3), 120_000);
        assert_eq!(untimed_lock(&rules, 9), 300_000);
        assert_eq!(untimed_lock(&rules, u32::MAX), 300_000);
    }

    #[test]
    fn retry_after_is_read_as_seconds_or_a_date() {
        assert_eq!(retry_after("30", NOW), Some(Duration::from_secs(30)));
        assert_eq!(retry_after(" 1.5 ", NOW), Some(Duration::from_millis(1500)));
        assert_eq!(retry_after("-3", NOW), None);
        assert_eq!(retry_after("soon", NOW), None);
        // 1,800,000,000 seconds after 1970 is 15 Jan 2027, 08:00:00.
        assert_eq!(http_date("Fri, 15 Jan 2027 08:00:00 GMT"), Some(NOW));
        assert_eq!(
            retry_after("Fri, 15 Jan 2027 08:00:45 GMT", NOW),
            Some(Duration::from_secs(45))
        );
        assert_eq!(
            retry_after("Fri, 15 Jan 2027 07:00:00 GMT", NOW),
            Some(Duration::ZERO)
        );
        assert_eq!(http_date("Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
        assert_eq!(
            http_date("Tue, 29 Feb 2000 12:00:00 GMT"),
            Some(951_825_600_000)
        );
    }






    #[test]
    fn an_account_kept_under_a_formats_old_name_still_serves_it() {
        assert!(same_format("anthropic", "messages"));
        assert!(same_format("OpenAI", "responses"));
        assert!(same_format(" messages ", "messages"));
        assert!(!same_format("anthropic", "responses"));
        assert!(!same_format("gemini", "messages"));
        let mut old = account("old");
        old.format = "anthropic".into();
        let picked = pick(&[old], &ask(None), &Rules::default());
        assert!(matches!(picked, Pick::Go { ref account, .. } if account == "old"), "{picked:?}");
    }



    #[test]
    fn a_chat_completion_goes_to_an_api_provider_of_the_responses_format() {
        let mut openai = account("compat");
        openai.format = "responses".into();
        let mut messages = account("anthropic-key");
        messages.format = "messages".into();
        let mut signed = account("chatgpt");
        signed.format = "responses".into();
        signed.kind = AccountKind::SignIn;
        let chat = Ask { format: "chat", ..ask(None) };
        let picked = pick(&[messages.clone(), openai.clone(), signed.clone()], &chat, &Rules::default());
        assert_eq!(go(&picked).0, "compat");
        assert!(matches!(pick(&[messages, signed], &chat, &Rules::default()), Pick::NoSuchModel));
        assert!(serves_format(&openai, "chat") && serves_format(&openai, "responses"));
        assert!(!serves_format(&openai, "messages") && !serves_format(&openai, "gemini"));
    }

    #[test]
    fn a_limit_hint_is_read_from_each_of_its_four_places() {
        use hyper::http::{HeaderMap, HeaderValue};
        let none = HeaderMap::new();
        let at = |offset_ms: Millis| {
            // NOW as RFC 3339, moved.
            let total = NOW + offset_ms;
            let secs = total / 1000;
            let days = secs / 86_400;
            let rem = secs % 86_400;
            // Civil date from days (inverse of days_from_civil).
            let z = days + 719_468;
            let era = z.div_euclid(146_097);
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let d = doy - (153 * mp + 2) / 5 + 1;
            let m = if mp < 10 { mp + 3 } else { mp - 9 };
            let y = yoe + era * 400 + i64::from(m <= 2);
            format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
        };
        // 1. When the quota resets: 3 h from now.
        let body = format!(r#"{{"error":{{"code":429,"details":[{{"@type":"type.googleapis.com/google.rpc.ErrorInfo","metadata":{{"quotaResetTimeStamp":"{}"}}}},{{"retryDelay":"5s"}}]}}}}"#, at(3 * HOUR));
        assert_eq!(limit_hint(429, &none, body.as_bytes(), NOW), Some(3 * HOUR));
        assert_eq!(rfc3339(&at(0)), Some(NOW));
        assert_eq!(rfc3339("2026-11-26T12:00:00.500+02:00"), rfc3339("2026-11-26T10:00:00.5Z"));
        // 2. How long to wait: 10 s, and 2 min, in Google's `RetryInfo`.
        let body = br#"{"error":{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"10s"}]}}"#;
        assert_eq!(limit_hint(429, &none, body, NOW), Some(10_000));
        let body = br#"{"error":{"details":[{"retryDelay":"120.5s"}]}}"#;
        assert_eq!(limit_hint(409, &none, body, NOW), Some(120_500));
        // 3. Headers, each.
        let mut headers = HeaderMap::new();
        headers.insert("retry-after", HeaderValue::from_static("120"));
        assert_eq!(limit_hint(429, &headers, b"{}", NOW), Some(120_000));
        let mut headers = HeaderMap::new();
        headers.insert("x-ratelimit-reset-after", HeaderValue::from_static("10"));
        assert_eq!(limit_hint(429, &headers, b"not json", NOW), Some(10_000));
        let mut headers = HeaderMap::new();
        headers.insert("x-ratelimit-reset", HeaderValue::from_str(&((NOW + 5 * HOUR) / 1000).to_string()).unwrap());
        assert_eq!(limit_hint(429, &headers, b"", NOW), Some(5 * HOUR));
        // 4. The message: 5 h, 2 min, 10 s.
        let body = br#"{"error":{"code":429,"message":"You have exhausted your capacity on this model. Your quota will reset after 5h0m0s."}}"#;
        assert_eq!(limit_hint(429, &none, body, NOW), Some(5 * HOUR));
        assert_eq!(limit_hint(429, &none, br#"{"error":{"message":"reset after 2m10s"}}"#, NOW), Some(130_000));
        assert_eq!(limit_hint(429, &none, br#"{"error":{"message":"reset after 10s"}}"#, NOW), Some(10_000));
        // Nothing readable: none.
        assert_eq!(limit_hint(429, &none, b"{broken", NOW), None);
        assert_eq!(limit_hint(429, &none, br#"{"error":{"message":"busy"}}"#, NOW), None);
        assert_eq!(limit_hint(429, &none, br#"{"error":{"details":[{"retryDelay":"soon"}]}}"#, NOW), None);
        // Not a "try later" at all.
        assert_eq!(limit_hint(500, &none, br#"{"error":{"details":[{"retryDelay":"1s"}]}}"#, NOW), None);
    }


    // --------------------------------------------------------- reach (R4)

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|n| (*n).to_owned()).collect()
    }

    #[test]
    fn only_an_account_in_reach_is_picked_even_when_another_is_better() {
        // `a` has far more left, but only `b` reaches the thread.
        let accounts = [known("a", 0.01, HOUR), known("b", 0.9, HOUR)];
        let eligible = names(&["b"]);
        let asked = Ask { eligible: Some(&eligible), ..ask(None) };
        assert_eq!(go(&pick(&accounts, &asked, &Rules::default())).0, "b");
    }

    #[test]
    fn a_thread_bound_out_of_reach_is_moved_within_reach() {
        let accounts = [known("a", 0.1, HOUR), known("b", 0.5, HOUR)];
        let eligible = names(&["b"]);
        let asked = Ask { eligible: Some(&eligible), ..ask(Some("a")) };
        let picked = pick(&accounts, &asked, &Rules::default());
        let (account, from, why) = go(&picked);
        assert_eq!((account, from, why), ("b", Some("a"), &Why::Gone));
    }

    #[test]
    fn with_no_account_in_reach_nothing_is_picked() {
        let accounts = [known("a", 0.1, HOUR), known("b", 0.5, HOUR)];
        let none: Vec<String> = Vec::new();
        let asked = Ask { eligible: Some(&none), ..ask(None) };
        assert_eq!(pick(&accounts, &asked, &Rules::default()), Pick::OutOfReach);
        let other = names(&["personal"]);
        let asked = Ask { eligible: Some(&other), ..ask(Some("a")) };
        assert_eq!(pick(&accounts, &asked, &Rules::default()), Pick::OutOfReach);
    }

    #[test]
    fn a_failover_never_leaves_the_accounts_in_reach() {
        // `b`, the only one in reach, is locked for long; `a` is free but out
        // of reach: there is no room, never a move to `a`.
        let mut b = known("b", 0.2, HOUR);
        b.locks = vec![ModelLock {
            model: "small-one".into(),
            until: NOW + 10 * HOUR,
        }];
        let accounts = [known("a", 0.0, HOUR), b];
        let eligible = names(&["b"]);
        let asked = Ask { eligible: Some(&eligible), ..ask(Some("b")) };
        assert!(matches!(pick(&accounts, &asked, &Rules::default()), Pick::NoRoom { .. }));
        // Its address down, it is asked again rather than moved out of reach.
        let down = names(&["b"]);
        let mut free = known("b", 0.2, HOUR);
        free.locks.clear();
        let accounts = [known("a", 0.0, HOUR), free];
        let asked = Ask { eligible: Some(&eligible), down: &down, ..ask(Some("b")) };
        assert_eq!(go(&pick(&accounts, &asked, &Rules::default())).0, "b");
    }
    // ------------------------------------------- saved resets to unlock (C5a)







    #[test]
    fn a_request_goes_to_the_one_provider_its_harness_runs_on_and_never_to_a_sign_in() {
        let router = AccountView { harnesses: vec!["claude-code".into(), "opencode".into()], only_harnesses: true, ..account("router") };
        let unused = AccountView { harnesses: Vec::new(), only_harnesses: true, ..account("unused") };
        let signed = AccountView { kind: AccountKind::SignIn, ..account("claude") };
        let accounts = vec![router.clone(), unused.clone(), signed.clone()];
        let from = |harness: &'static str| Ask { harness: Some(harness), ..ask(None) };
        assert_eq!(go(&pick(&accounts, &from("Claude Code"), &Rules::default())).0, "router");
        assert_eq!(go(&pick(&accounts, &from("opencode"), &Rules::default())).0, "router");
        // Codex runs on no provider here: nothing serves it, a sign-in least of all.
        assert_eq!(pick(&accounts, &from("codex"), &Rules::default()), Pick::NoSuchModel);
        assert!(!serves_harness(&signed, None), "a sign-in serves no request, whoever sends it");
        assert!(!serves_harness(&unused, Some("pi")), "a provider no harness runs on serves none");
        // A gateway run alone, given its accounts by hand: a provider linked to no harness serves any.
        assert!(serves_harness(&account("alone"), Some("pi")));
        // Only the sign-in serves the model: its harness runs on it directly,
        // so the model is up, though nothing is ever sent to it here.
        assert_eq!(model_state(std::slice::from_ref(&signed), "small-one", NOW, |_| None), ModelState::Up);
        assert_eq!(pick(&[signed], &from("Claude Code"), &Rules::default()), Pick::NoSuchModel);
    }

    #[test]
    fn a_provider_never_serves_a_harness_a_model_the_hub_withholds_from_it() {
        // A shared router serving Gemini and Claude to Antigravity and
        // OpenCode, as the record works it out: Claude is withheld from
        // Antigravity, a maker's harness of another family.
        let router = AccountView {
            models: BTreeMap::from([
                ("gemini-4-carbon".to_string(), "google/gemini-4-carbon".to_string()),
                ("claude-haiku-5-5".to_string(), "anthropic/claude-haiku-5-5".to_string()),
            ]),
            harnesses: vec!["antigravity".into(), "opencode".into()],
            only_harnesses: true,
            withheld: BTreeMap::from([("antigravity".to_string(), vec!["claude-haiku-5-5".to_string()])]),
            ..account("router")
        };
        let accounts = vec![router.clone()];
        let asked = |harness: Option<&'static str>, model: &'static str, bound: Option<&'static str>| Ask { harness, model, ..ask(bound) };
        assert_eq!(pick(&accounts, &asked(Some("Antigravity"), "claude-haiku-5-5", None), &Rules::default()), Pick::NoSuchModel);
        assert_eq!(pick(&accounts, &asked(Some("agy@1.2"), "claude-haiku-5-5", None), &Rules::default()), Pick::NoSuchModel, "read as the app reads the harness");
        // A thread already bound there gets nothing either.
        assert_eq!(pick(&accounts, &asked(Some("antigravity"), "claude-haiku-5-5", Some("router")), &Rules::default()), Pick::NoSuchModel);
        // Its own family, another harness, or a system job (no harness) still goes.
        assert_eq!(go(&pick(&accounts, &asked(Some("antigravity"), "gemini-4-carbon", None), &Rules::default())).0, "router");
        assert_eq!(go(&pick(&accounts, &asked(Some("opencode"), "claude-haiku-5-5", None), &Rules::default())).0, "router");
        assert!(serves_model_to(&router, "claude-haiku-5-5", None));
        assert!(serves_model_to(&router, "claude-haiku-5-5", Some(" ")));
        assert!(!serves_model_to(&router, "claude-haiku-5-5", Some("Google Antigravity")));
        // Nothing withheld (a gateway run alone): nothing held back.
        let alone = AccountView { withheld: BTreeMap::new(), ..router };
        assert!(serves_model_to(&alone, "claude-haiku-5-5", Some("antigravity")));
    }

    #[test]
    fn a_sign_in_keeps_its_models_up_but_is_never_picked() {
        let signed = AccountView { kind: AccountKind::SignIn, ..account("claude") };
        let accounts = vec![signed.clone()];
        assert_eq!(model_state(&accounts, "small-one", NOW, |_| None), ModelState::Up);
        for harness in [None, Some("claude-code"), Some("codex")] {
            let asked = Ask { harness, ..ask(None) };
            assert_eq!(pick(&accounts, &asked, &Rules::default()), Pick::NoSuchModel, "{harness:?}");
        }
        assert!(!serves_harness(&signed, Some("claude-code")));
        // A sign-in that needs signing in again reports so, not up.
        let lapsed = AccountView { state: AccountState::SignIn, ..signed.clone() };
        assert_ne!(model_state(&[lapsed], "small-one", NOW, |_| None), ModelState::Up);
        // A model no account serves is off.
        assert_eq!(model_state(&accounts, "no-such", NOW, |_| None), ModelState::Off);
    }

    #[test]
    fn a_sign_in_no_harness_runs_on_keeps_no_model_up() {
        // As the hub works it out: Claude Code runs on the sign-in.
        let running = AccountView { kind: AccountKind::SignIn, harnesses: vec!["claude-code".into()], only_harnesses: true, ..account("claude") };
        assert_eq!(model_state(std::slice::from_ref(&running), "small-one", NOW, |_| None), ModelState::Up);
        // Claude Code switched to an API provider: no harness runs on the
        // sign-in, so it holds nothing up.
        let idle = AccountView { harnesses: Vec::new(), ..running.clone() };
        assert_eq!(model_state(std::slice::from_ref(&idle), "small-one", NOW, |_| None), ModelState::Off);
        // The provider the harness runs on now stops answering: the model is
        // down, not kept up by the idle sign-in.
        let router = AccountView { harnesses: vec!["claude-code".into()], only_harnesses: true, ..account("router") };
        let down = |name: &str| (name == "router").then_some(NOW - 1_000);
        assert_eq!(model_state(&[idle.clone(), router.clone()], "small-one", NOW, down), ModelState::Down { since: NOW - 1_000 });
        assert_eq!(model_state(&[running, router.clone()], "small-one", NOW, down), ModelState::Up);
        // An API key no harness runs on still keeps its models up: Naming
        // and Memory ask it directly through the gateway.
        let unused = AccountView { harnesses: Vec::new(), ..router };
        assert_eq!(model_state(&[unused], "small-one", NOW, |_| None), ModelState::Up);
        // Never picked, whatever runs on it.
        assert!(!serves_harness(&idle, Some("claude-code")));
    }

    #[test]
    fn an_unrouted_key_keeps_its_models_up_but_an_unrouted_sign_in_does_not() {
        // An API key no harness runs on: system jobs (Naming, Memory) still
        // reach it through the gateway, so its models stay up.
        let key = AccountView { kind: AccountKind::Key, harnesses: Vec::new(), only_harnesses: true, ..account("router") };
        assert_eq!(model_state(std::slice::from_ref(&key), "small-one", NOW, |_| None), ModelState::Up);
        assert!(serves_harness(&key, None), "a system job reaches the key");
        // A sign-in whose harness was switched to an API provider: nothing
        // reaches it, so its models are not up.
        let sign_in = AccountView { kind: AccountKind::SignIn, harnesses: Vec::new(), only_harnesses: true, ..account("claude") };
        assert_eq!(model_state(std::slice::from_ref(&sign_in), "small-one", NOW, |_| None), ModelState::Off);
        // Together, the key holds the model up.
        assert_eq!(model_state(&[sign_in, key], "small-one", NOW, |_| None), ModelState::Up);
    }

    /// B130: Antigravity put on pill-router. The account leased from the
    /// grant broker runs no harness then (Antigravity's auth is
    /// pill-router's, no account's), so on its own it would leave the
    /// leased models off; the hub's view of the broker
    /// (`pill-router:antigravity`: a leased sign-in running Antigravity)
    /// keeps them up. It is a sign-in all the same: no request, from
    /// Antigravity, any other harness or a system job, is ever sent to it.
    #[test]
    fn pill_routers_antigravity_broker_view_keeps_leased_models_up_and_takes_no_request() {
        let gemini = |name: &str| AccountView {
            kind: AccountKind::SignIn,
            format: "gemini".into(),
            credential: String::new(),
            models: BTreeMap::from([("gemini-4-neon".to_string(), "gemini-4-neon".to_string())]),
            billed_by_use: false,
            leased: true,
            only_harnesses: true,
            ..account(name)
        };
        let leased = AccountView { harnesses: Vec::new(), ..gemini("pill-router-antigravity") };
        let broker = AccountView { provider: pill_proto::api::PILL_ROUTER_PROVIDER.into(), harnesses: vec!["antigravity".into()], ..gemini(pill_proto::api::PILL_ROUTER_GATEWAY_ANTIGRAVITY) };
        // Before: the leased sign-in alone runs no harness, so the gateway
        // would say the model is off.
        assert_eq!(model_state(std::slice::from_ref(&leased), "gemini-4-neon", NOW, |_| None), ModelState::Off);
        // With the broker's view: up, and told so by `model_states`.
        let accounts = vec![leased, broker.clone()];
        assert_eq!(model_states(&accounts, NOW, |_| None), vec![("gemini-4-neon".to_string(), ModelState::Up)]);
        // Never a request's: not Antigravity's, not another harness's, not a system job's.
        for harness in [Some("antigravity"), Some("opencode"), None] {
            assert!(!serves_harness(&broker, harness), "{harness:?}");
            let asked = Ask { format: "gemini", model: "gemini-4-neon", harness, ..ask(None) };
            assert!(matches!(pick(&accounts, &asked, &Rules::default()), Pick::NoSuchModel), "{harness:?}");
        }
        // Gone (pill-router off, or the model turned off there): off again.
        assert_eq!(model_states(&accounts[..1], NOW, |_| None), vec![("gemini-4-neon".to_string(), ModelState::Off)]);
    }

    #[test]
    fn a_thread_moves_to_the_provider_the_member_gave_its_harness() {
        // The harness ran on `old`; the member gave it `new`, and `old` now serves no harness.
        let old = AccountView { harnesses: Vec::new(), only_harnesses: true, ..account("old") };
        let new = AccountView { harnesses: vec!["codex".into()], only_harnesses: true, ..account("new") };
        let accounts = vec![old, new];
        let asked = Ask { harness: Some("codex"), ..ask(Some("old")) };
        let picked = pick(&accounts, &asked, &Rules::default());
        assert_eq!(go(&picked), ("new", Some("old"), &Why::Gone));
    }

    /// The owner's anti-ban rule: Codex Security never reaches an
    /// Antigravity or Gemini account or model, whatever an account lists or
    /// withholds; it is Codex for every other account.
    #[test]
    fn codex_security_never_reaches_antigravity_or_gemini() {
        for name in ["codex-security", "Codex_Security", "codexsecurity", "codex-security@1.2", " CODEX-SECURITY "] {
            assert!(is_codex_security_harness(Some(name)), "{name}");
        }
        for name in ["codex", "codex-cli", "security", "antigravity", "", "codex-security-extra"] {
            assert!(!is_codex_security_harness(Some(name)), "{name}");
        }
        assert!(!is_codex_security_harness(None));

        let responses = |name: &str, models: &[(&str, &str)]| AccountView {
            format: "responses".into(),
            models: models.iter().map(|(m, id)| ((*m).to_owned(), (*id).to_owned())).collect(),
            ..account(name)
        };
        let openai = responses("openai", &[("gpt-x", "gpt-x"), ("glm-5", "z/glm-5")]);
        let h = Some(CODEX_SECURITY_HARNESS);
        assert!(serves_harness(&openai, h));
        assert!(serves_model_to(&openai, "gpt-x", h));
        assert!(serves_model_to(&openai, "glm-5", h), "a model of no maker's runs anywhere");

        // Antigravity's and Gemini's accounts, by provider, name or format.
        let by_provider = AccountView { provider: "google-antigravity".into(), ..responses("g", &[("gpt-x", "gpt-x")]) };
        let by_view = responses(pill_proto::api::PILL_ROUTER_GATEWAY_ANTIGRAVITY, &[("gpt-x", "gpt-x")]);
        let by_name = responses("My-Antigravity-Pool", &[("gpt-x", "gpt-x")]);
        let by_format = AccountView { format: "gemini".into(), ..responses("gem", &[("gpt-x", "gpt-x")]) };
        for blocked in [&by_provider, &by_view, &by_name, &by_format] {
            assert!(is_antigravity_account(blocked), "{}", blocked.name);
            assert!(!serves_harness(blocked, h), "{}", blocked.name);
            assert!(!serves_model_to(blocked, "gpt-x", h), "{}", blocked.name);
            // Codex itself is not held off them here: only Codex Security.
            assert!(serves_harness(blocked, Some("codex")), "{}", blocked.name);
        }

        // Antigravity's, Gemini's or another maker's models, by the name
        // asked or the account's own id for it, with nothing withheld.
        let custom = responses(
            "custom",
            &[
                ("gemini-4-neon", "gemini-4-neon"),
                ("antigravity/test", "antigravity/test"),
                ("agy-fast", "agy-fast"),
                ("router/agy/pro", "router/agy/pro"),
                ("house-large", "google/gemini-3.1-pro"),
                ("house-fast", "agy-house-fast"),
                ("claude-x", "claude-x"),
                ("gpt-x", "gpt-x"),
            ],
        );
        assert!(custom.withheld.is_empty());
        for model in ["gemini-4-neon", "antigravity/test", "agy-fast", "router/agy/pro", "house-large", "house-fast", "claude-x"] {
            assert!(!serves_model_to(&custom, model, h), "{model}");
            let asked = Ask { format: "responses", model, harness: h, ..ask(None) };
            assert_eq!(pick(std::slice::from_ref(&custom), &asked, &Rules::default()), Pick::NoSuchModel, "{model}");
        }
        assert!(serves_model_to(&custom, "gpt-x", h));
        let asked = Ask { format: "responses", model: "gpt-x", harness: h, ..ask(None) };
        assert_eq!(go(&pick(std::slice::from_ref(&custom), &asked, &Rules::default())).0, "custom");

        // Withheld from Codex, or from Codex Security by name: withheld.
        for own in ["codex", "codex-security"] {
            let withheld = AccountView { withheld: BTreeMap::from([(own.to_owned(), vec!["gpt-x".to_owned()])]), ..openai.clone() };
            assert!(!serves_model_to(&withheld, "gpt-x", h), "{own}");
        }

        // Where the hub worked an account's harnesses out, only one it puts
        // Codex Security on by its exact id serves it: an account for Codex
        // alone (pill-router's Codex view among them) never does, though
        // `codex` is `codex-security`'s first word; nor one for another
        // harness. An account given by hand serves it.
        let codex_only = AccountView { harnesses: vec!["codex".into()], only_harnesses: true, ..openai.clone() };
        assert!(!serves_harness(&codex_only, h));
        assert!(serves_harness(&codex_only, Some("codex")), "Codex keeps its account");
        let other = AccountView { harnesses: vec!["opencode".into()], only_harnesses: true, ..openai.clone() };
        assert!(!serves_harness(&other, h));
        for own in ["codex-security", "Codex Security", "codex_security"] {
            let ours = AccountView { harnesses: vec![own.into()], only_harnesses: true, ..openai.clone() };
            assert!(serves_harness(&ours, h), "{own}");
            assert!(!serves_harness(&ours, Some("codex")), "{own}: Codex is not served Codex Security's account");
        }
        assert!(openai.harnesses.is_empty() && !openai.only_harnesses && serves_harness(&openai, h), "an account given by hand");

        // More of Antigravity's and Google's accounts: by a Google or
        // Gemini provider, or an address at googleapis.com.
        for blocked in [
            AccountView { provider: "google".into(), ..openai.clone() },
            AccountView { provider: "Gemini".into(), ..openai.clone() },
            AccountView { address: "https://cloudcode-pa.GoogleAPIs.com/v1".into(), ..openai.clone() },
        ] {
            assert!(is_antigravity_account(&blocked), "{} {}", blocked.provider, blocked.address);
            assert!(!serves_harness(&blocked, h));
        }

        // More of Antigravity's, Google's and Gemini's names, by any
        // separator, and Gemini anywhere in a word.
        for model in ["agy:gpt-6-sol", "agy_gpt-6-sol", "gpt-6-sol@agy", "google:gemma-4", "google.gemma-4", "gemma-4", "gemini4", "mygemini-pro"] {
            assert!(blocked_for_codex_security(model), "{model}");
            let listed = responses("custom", &[(model, model), ("gpt-x", "gpt-x")]);
            assert!(!serves_model_to(&listed, model, h), "{model}");
        }
        for model in ["agyle-model", "googly", "gpt-6-sol"] {
            assert!(!blocked_for_codex_security(model), "{model}");
        }
    }

    /// Review 1's P1-1: a Codex Security seat is never served by an account
    /// the hub put Codex on alone, even with a GPT model and nothing
    /// withheld; the hub's own `withheld` for Codex Security holds; and
    /// with Codex Security on one provider and Codex on another, it goes to
    /// its own alone.
    #[test]
    fn codex_security_goes_to_the_accounts_put_on_it_alone() {
        let responses = |name: &str, harness: &str| AccountView {
            format: "responses".into(),
            models: BTreeMap::from([("gpt-6-sol".to_owned(), format!("gpt-6-sol-at-{name}")), ("gpt-6-luna".to_owned(), "gpt-6-luna".to_owned())]),
            harnesses: vec![harness.into()],
            only_harnesses: true,
            ..account(name)
        };
        let asked = |model: &'static str| Ask { format: "responses", model, harness: Some(CODEX_SECURITY_HARNESS), ..ask(None) };

        // Codex's view alone, a GPT model, nothing withheld: no such model.
        let codex_view = AccountView { billed_by_use: false, ..responses(pill_proto::api::PILL_ROUTER_GATEWAY_OPENAI_RESPONSES, "codex") };
        assert!(codex_view.withheld.is_empty());
        assert_eq!(pick(std::slice::from_ref(&codex_view), &asked("gpt-6-sol"), &Rules::default()), Pick::NoSuchModel);

        // Its own account, which the hub withholds `gpt-6-luna` from it at.
        let ours = AccountView { withheld: BTreeMap::from([(CODEX_SECURITY_HARNESS.to_owned(), vec!["gpt-6-luna".to_owned()])]), ..responses("x", "codex-security") };
        assert!(!serves_model_to(&ours, "gpt-6-luna", Some(CODEX_SECURITY_HARNESS)));
        assert_eq!(pick(std::slice::from_ref(&ours), &asked("gpt-6-luna"), &Rules::default()), Pick::NoSuchModel);
        assert_eq!(go(&pick(std::slice::from_ref(&ours), &asked("gpt-6-sol"), &Rules::default())).0, "x");

        // Codex Security on X, Codex on Y (unbilled, so ahead of X for
        // Codex): Codex Security goes to X alone, Codex to Y.
        let y = AccountView { billed_by_use: false, ..responses("y", "codex") };
        let both = [y.clone(), ours.clone()];
        for _ in 0..4 {
            assert_eq!(go(&pick(&both, &asked("gpt-6-sol"), &Rules::default())).0, "x");
        }
        let codex = Ask { format: "responses", model: "gpt-6-sol", harness: Some("codex"), ..ask(None) };
        assert_eq!(go(&pick(&both, &codex, &Rules::default())).0, "y");
    }

    /// Review 1's P2-3: Codex Security speaks the Responses API alone; a
    /// request in any other format from it is refused before an account is
    /// looked for, while other harnesses keep every format.
    #[test]
    fn codex_security_sends_the_responses_api_alone() {
        let responses = AccountView {
            format: "responses".into(),
            models: BTreeMap::from([("gpt-6-sol".to_owned(), "gpt-6-sol".to_owned())]),
            ..account("x")
        };
        let accounts = [responses];
        for format in ["chat", "messages", "gemini"] {
            assert!(!harness_sends_format(format, Some("codex-security")), "{format}");
            let asked = Ask { format, model: "gpt-6-sol", harness: Some("Codex Security"), ..ask(None) };
            assert_eq!(pick(&accounts, &asked, &Rules::default()), Pick::NoSuchModel, "{format}");
        }
        assert!(harness_sends_format("responses", Some("codex-security")));
        let asked = Ask { format: "responses", model: "gpt-6-sol", harness: Some("codex-security"), ..ask(None) };
        assert_eq!(go(&pick(&accounts, &asked, &Rules::default())).0, "x");
        // Codex itself, OpenCode, and a request of no known harness keep
        // chat completions at a Responses key.
        for harness in [Some("codex"), Some("opencode"), None] {
            assert!(harness_sends_format("chat", harness), "{harness:?}");
            let asked = Ask { format: "chat", model: "gpt-6-sol", harness, ..ask(None) };
            assert_eq!(go(&pick(&accounts, &asked, &Rules::default())).0, "x", "{harness:?}");
        }
    }
}
