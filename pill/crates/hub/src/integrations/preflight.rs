//! NI-W6: the hub's pre-flight gate for live signatures and financial
//! mutations (`docusign`, `xero`, `stripe`, `bigcapital`, `pandadoc`,
//! `paypal`, `mercury`, `ramp`, `brex`).
//!
//! A call that sends an envelope, posts to the books or moves money is held
//! here, before it leaves the hub, until the calling thread holds a member's
//! yes to a `preflight_approval` part that says what this very call does:
//! the same integration (and profile, when the approval names one), the
//! right category, an `action` that names the operation, the amount and
//! currency the call carries, the records it acts on, the recipients an
//! envelope goes to, and a journal's debits and credits balanced, checked here
//! again whatever the card showed. That yes is used once, told to the record as used before
//! the provider hears anything, so no second call (nor a concurrent one)
//! rides on it. Safe reads, `--dry-run` and verified unpublished drafts
//! pass unheld; anything else a classifier does not know is held (fail
//! closed).
//!
//! Hosted servers' tools are told by [`classify_remote`]: DocuSign and Xero
//! here, and Stripe, PandaDoc, PayPal, Mercury, Ramp and Brex in [`hosted`],
//! where an approval says every value the call carries, and a PandaDoc send
//! the very text of the document that goes out
//! ([`resolve_pinned_deliverables`]). DocuSign, Xero and Bigcapital are told by
//! the verbs each operation is said with ([`says`]). Stripe goes one way: its
//! own hosted server (the built-in). A profile that still ran its CLI could
//! read with it, and no approval lets it write ([`classify_stripe`]).
//!
//! However the call ends (answered, refused, timed out, its future dropped),
//! the outward action the yes recorded (NI-P3-C stamps it on the part) says
//! so ([`Guard`]): done with the provider's ids and the amount, not sent
//! where the provider provably never acted, or still open as "outcome
//! unknown" where it may have.

use std::collections::BTreeSet;

use pill_proto::command::AnswerUse;
use pill_proto::{Actor, AnswerValue, Ask, AskId, AskState, Command, Deliverable, DeliverableId, DeliverableRevision, DeliverableRevisionId, DeliverableSource, IntegrationProfileId, OutwardActionId, OutwardActionStatus, OutwardRecord, Output, PartSpec, PreflightKind, PreflightLineItem, PreflightTotals, ProjectId, RevisionContentRef, RevisionState, Thread, ThreadId};
use serde_json::Value;

use crate::record::Record;

pub mod hosted;
mod says;

use says::Says;

pub const DOCUSIGN: &str = "docusign";
pub const XERO: &str = "xero";
pub const STRIPE: &str = "stripe";
pub const BIGCAPITAL: &str = "bigcapital";
pub const PANDADOC: &str = "pandadoc";
pub const PAYPAL: &str = "paypal";
pub const MERCURY: &str = "mercury";
pub const RAMP: &str = "ramp";
pub const BREX: &str = "brex";

/// The integrations this gate holds.
pub const GATED: [&str; 9] = [DOCUSIGN, XERO, STRIPE, BIGCAPITAL, PANDADOC, PAYPAL, MERCURY, RAMP, BREX];

/// The most levels of a call's JSON walked.
const DEPTH_MOST: usize = 12;

/// How the outward action stands once a held call went through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    /// Out, and something still comes back (an envelope waiting on signers).
    Open,
    /// Done.
    Resolved,
    /// Called off (a void, a cancel, a delete).
    Cancelled,
}

impl Effect {
    pub fn status(self) -> OutwardActionStatus {
        match self {
            Effect::Open => OutwardActionStatus::Open,
            Effect::Resolved => OutwardActionStatus::Resolved,
            Effect::Cancelled => OutwardActionStatus::Cancelled,
        }
    }
}

/// What a held call needs its approval to say.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Need {
    pub integration: &'static str,
    pub category: PreflightKind,
    /// The tool or command, as said back (`createEnvelope`, `refunds create`).
    pub op: String,
    /// An envelope sent for signing: pinned Deliverables and signers needed.
    pub dispatch: bool,
    /// Signers needed (a dispatch, or a change of recipients).
    pub signers: bool,
    /// A journal: balanced debits and credits needed.
    pub journal: bool,
    pub effect: Effect,
    /// An envelope whose status the hub then follows ([`super::docusign_envelopes`]).
    pub track_envelope: bool,
    /// A money movement that always names its amount (a payout, a transfer,
    /// a charge): refused when the call names none.
    pub amount_required: bool,
    /// How the approval's `action` says it, for one [`says`] has the words of.
    pub says: Option<Says>,
    /// For a call to one of the servers in [`hosted`]: all that its approval
    /// says, in place of `says`.
    pub hosted: Option<Box<hosted::Hosted>>,
    /// Why no approval lets this call through, for one Pill cannot check
    /// where it runs.
    pub refused: Option<String>,
}

impl Need {
    fn signature(op: &str, dispatch: bool, signers: bool, effect: Effect, track: bool, says: Option<Says>) -> Need {
        Need { integration: DOCUSIGN, category: PreflightKind::Signature, op: op.to_owned(), dispatch, signers: signers || dispatch, journal: false, effect, track_envelope: track, amount_required: false, says, hosted: None, refused: None }
    }

    fn finance(integration: &'static str, op: String, journal: bool, effect: Effect, says: Option<Says>) -> Need {
        Need { integration, category: PreflightKind::Finance, op, dispatch: false, signers: false, journal, effect, track_envelope: false, amount_required: false, says, hosted: None, refused: None }
    }

    fn with_amount(mut self, required: bool) -> Need {
        self.amount_required = required;
        self
    }

    /// One that no approval lets through.
    fn never(mut self, why: String) -> Need {
        self.refused = Some(why);
        self
    }
}

/// The words of a tool's or a key's name, lowercase (`completeClmTask`,
/// `update_contact`).
fn name_words(tool: &str) -> Vec<String> {
    // Split at `_`/`-`, before an uppercase after a lowercase (`clmTask`),
    // and before the last uppercase of a run followed by a lowercase
    // (`DVApps` is `DV` `Apps`).
    let chars: Vec<char> = tool.chars().collect();
    let mut words: Vec<String> = Vec::new();
    let mut current = String::new();
    for (at, &c) in chars.iter().enumerate() {
        if !c.is_ascii_alphanumeric() {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
            continue;
        }
        let prev = at.checked_sub(1).map(|p| chars[p]);
        let next = chars.get(at + 1).copied();
        let boundary = c.is_ascii_uppercase()
            && !current.is_empty()
            && (prev.is_some_and(|p| p.is_ascii_lowercase() || p.is_ascii_digit()) || (prev.is_some_and(|p| p.is_ascii_uppercase()) && next.is_some_and(|n| n.is_ascii_lowercase())));
        if boundary {
            words.push(std::mem::take(&mut current));
        }
        current.push(c.to_ascii_lowercase());
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

/// A word without a plain plural's `s`.
fn singular(word: &str) -> String {
    match word.strip_suffix('s') {
        Some(stem) if stem.len() >= 3 && !stem.ends_with('s') => stem.to_owned(),
        _ => word.to_owned(),
    }
}

/// A text's words, lowercase, whole.
fn tokens(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// What the gate makes of a call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Gate {
    /// A read, a dry run, a verified draft, or an integration not held here.
    Pass,
    /// Held until an approval fits.
    Held(Need),
}

/// A call, as the gate checks an approval against it.
#[derive(Clone, Copy, Debug)]
pub enum Call<'a> {
    /// A hosted server's `tools/call` arguments.
    Remote(&'a Value),
    /// A program's words.
    Cli(&'a [String]),
}

impl Call<'_> {
    fn to_value(self) -> Value {
        match self {
            Call::Remote(args) => args.clone(),
            Call::Cli(argv) => Value::Array(argv.iter().map(|a| Value::String(a.clone())).collect()),
        }
    }
}

// ------------------------------------------------------------- JSON walks

/// A tool's name or a key folded for matching: lowercase, `_`, `-` and
/// spaces gone (`create_envelope` and `createEnvelope` alike).
fn folded(name: &str) -> String {
    name.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

/// Every value under a key whose folded name is one of `keys`, anywhere in
/// `value` (to [`DEPTH_MOST`] levels).
fn values_under<'a>(value: &'a Value, keys: &[&str], out: &mut Vec<&'a Value>, depth: usize) {
    if depth > DEPTH_MOST {
        return;
    }
    match value {
        Value::Object(map) => {
            for (key, v) in map {
                if keys.contains(&folded(key).as_str()) {
                    out.push(v);
                }
                values_under(v, keys, out, depth + 1);
            }
        }
        Value::Array(items) => items.iter().for_each(|item| values_under(item, keys, out, depth + 1)),
        _ => {}
    }
}

/// Whether any `status` anywhere in the call is one of `words` (any case).
fn any_status_in(args: &Value, words: &[&str]) -> bool {
    let mut found = Vec::new();
    values_under(args, &["status", "envelopestatus"], &mut found, 0);
    found.iter().filter_map(|v| v.as_str()).any(|s| words.iter().any(|w| s.trim().eq_ignore_ascii_case(w)))
}

/// A record's own status: its `status`, else the status of the record it
/// wraps (`envelopeDefinition`, `Invoice`...), never a party's (`Contact`).
fn record_status<'a>(record: &'a Value, wrappers: &[&str], depth: usize) -> Option<&'a str> {
    let map = record.as_object()?;
    if let Some(s) = map.iter().find(|(k, _)| folded(k) == "status").and_then(|(_, v)| v.as_str()) {
        return Some(s);
    }
    if depth >= 3 {
        return None;
    }
    map.iter().filter(|(k, _)| wrappers.contains(&folded(k).as_str())).find_map(|(_, v)| record_status(v, wrappers, depth + 1))
}

/// Whether every record a call writes says `want` as its own status, and
/// nothing in it anywhere says a live one. `collections`: the keys a batch
/// lists its records under (`Invoices`): there, every record says it.
fn all_drafts(args: &Value, want: &str, collections: &[&str], wrappers: &[&str], live: &[&str]) -> bool {
    if any_status_in(args, live) {
        return false;
    }
    let Some(map) = args.as_object() else { return false };
    let batches: Vec<&Value> = map.iter().filter(|(k, _)| collections.contains(&folded(k).as_str())).map(|(_, v)| v).collect();
    let records: Vec<&Value> = if batches.is_empty() {
        vec![args]
    } else {
        let mut all = Vec::new();
        for batch in batches {
            match batch {
                Value::Array(items) if !items.is_empty() => all.extend(items.iter()),
                Value::Object(_) => all.push(batch),
                _ => return false,
            }
        }
        all
    };
    records.iter().all(|r| record_status(r, wrappers, 0).is_some_and(|s| s.trim().eq_ignore_ascii_case(want)))
}

// ------------------------------------------------------------- classifiers

/// Whether a value nests deeper than the walks above read
/// ([`DEPTH_MOST`]): such a call is held, and no approval fits it.
pub fn too_deep(value: &Value) -> bool {
    fn depth(value: &Value, at: usize) -> bool {
        if at > DEPTH_MOST {
            return true;
        }
        match value {
            Value::Object(map) => map.values().any(|v| depth(v, at + 1)),
            Value::Array(items) => items.iter().any(|v| depth(v, at + 1)),
            _ => false,
        }
    }
    depth(value, 0)
}

/// A hosted server's `tools/call`. One nesting deeper than Pill reads is
/// held whatever it says.
pub fn classify_remote(integration: &str, tool: &str, args: &Value) -> Gate {
    if let Some(server) = hosted::server(integration) {
        return hosted::classify(server, tool, &hosted::opened(args));
    }
    if too_deep(args) {
        return match integration {
            DOCUSIGN => Gate::Held(Need::signature(tool, false, false, Effect::Open, false, Some(Says::tool(tool)))),
            XERO => Gate::Held(Need::finance(XERO, tool.to_owned(), false, Effect::Resolved, Some(Says::tool(tool)))),
            _ => Gate::Pass,
        };
    }
    match integration {
        DOCUSIGN => classify_docusign(tool, args),
        XERO => classify_xero(tool, args),
        _ => Gate::Pass,
    }
}

const DOCUSIGN_LIVE: [&str; 6] = ["sent", "voided", "completed", "delivered", "signed", "correct"];
/// Those of an envelope that is not taken back.
const DOCUSIGN_GOES_ON: [&str; 5] = ["sent", "completed", "delivered", "signed", "correct"];
const DOCUSIGN_WRAPPERS: [&str; 4] = ["envelopedefinition", "envelope", "body", "request"];

/// Whether a held DocuSign send names no recipient by email: a draft sent
/// (`updateEnvelope`, `sendEnvelope`) is checked against the envelope's own
/// recipients, read before the yes is spent; a new envelope (a template's)
/// must name them (`templateRoles[].email`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Recipients {
    /// It names them (or is no send): checked as it is.
    Named,
    /// A draft sent: its recipients are read first, from this envelope.
    ReadFrom(String),
    /// A new envelope naming none: refused, nothing spent.
    Missing,
    /// A recipient with no email (an SMS or phone delivery): refused,
    /// nothing spent, as it cannot be checked against the approval.
    Incomplete,
}

/// The keys a recipient's email is under.
const EMAIL_KEYS: [&str; 5] = ["email", "signeremail", "recipientemail", "emailaddress", "hostemail"];

/// Every recipient object a DocuSign envelope (or call) names: each one of
/// every list under any `recipients` (signers, carbon copies, certified
/// deliveries, editors, agents, in-person signers, witnesses, notaries...)
/// and of `templateRoles`.
fn recipient_objects(value: &Value) -> Vec<&Value> {
    let mut out = Vec::new();
    let mut groups = Vec::new();
    values_under(value, &["recipients"], &mut groups, 0);
    for group in groups {
        match group {
            Value::Object(map) => out.extend(map.values().filter_map(Value::as_array).flatten().filter(|r| r.is_object())),
            Value::Array(items) => out.extend(items.iter().filter(|r| r.is_object())),
            _ => {}
        }
    }
    let mut roles = Vec::new();
    values_under(value, &["templateroles"], &mut roles, 0);
    out.extend(roles.into_iter().filter_map(Value::as_array).flatten().filter(|r| r.is_object()));
    out
}

/// Every address an envelope as DocuSign read it would reach: **every**
/// email of every recipient, at any depth (an in-person signer's `hostEmail`
/// and `signerEmail`, a notary's `notaryHost.email`), and every one its
/// `emailSettings` copies (`bccEmailAddresses`). None, or a recipient with
/// no email at all, is an error (it could not be checked).
pub fn read_recipients(envelope: &Value) -> Result<Vec<String>, String> {
    let objects = recipient_objects(envelope);
    if objects.is_empty() {
        return Err("the envelope lists no recipients".into());
    }
    let mut emails = Vec::new();
    for recipient in objects {
        let its = call_emails(recipient);
        if its.is_empty() {
            return Err("a recipient of the envelope has no email (an SMS or phone delivery) and cannot be checked against the approval".into());
        }
        emails.extend(its);
    }
    let mut settings = Vec::new();
    values_under(envelope, &["emailsettings"], &mut settings, 0);
    for copied in settings {
        emails.extend(call_emails(copied));
    }
    emails.sort();
    emails.dedup();
    Ok(emails)
}

/// What a held call's recipients need before it can be checked: a send of
/// an existing envelope is always checked against the recipients DocuSign
/// holds for it (whatever emails the call itself carries); a new one names
/// every recipient by email.
pub fn recipients_of(need: &Need, tool: &str, args: &Value) -> Recipients {
    if need.integration != DOCUSIGN || !need.dispatch {
        return Recipients::Named;
    }
    if folded(tool).starts_with("createenvelope") {
        if recipient_objects(args).iter().any(|r| call_emails(r).is_empty()) {
            return Recipients::Incomplete;
        }
        return if call_emails(args).is_empty() { Recipients::Missing } else { Recipients::Named };
    }
    let mut ids = Vec::new();
    values_under(args, &["envelopeid"], &mut ids, 0);
    match ids.iter().filter_map(|v| v.as_str()).map(str::trim).find(|s| !s.is_empty()) {
        Some(id) => Recipients::ReadFrom(id.to_owned()),
        None if call_emails(args).is_empty() => Recipients::Missing,
        None => Recipients::Named,
    }
}

/// The emails of every signer the thread's unused approvals for this
/// integration name: where a call gives a contact by its id alone, whose it is
/// is looked for among them.
pub async fn candidate_signers(record: &Record, thread: &ThreadId, need: &Need) -> Vec<String> {
    let id = thread.clone();
    let Ok(asks) = record.read(move |store| store.all_asks_of_thread(&id)).await else { return Vec::new() };
    let mut out: Vec<String> = Vec::new();
    for (_, part) in candidates(&asks, thread) {
        let PartSpec::PreflightApproval { integration_id: Some(id), signers, .. } = &part.spec else { continue };
        if id.trim().to_ascii_lowercase().trim_start_matches("dev.pill.") != need.integration {
            continue;
        }
        for email in signers.iter().filter_map(|s| s.email.as_deref()).map(|e| e.trim().to_lowercase()) {
            if !email.is_empty() && !out.contains(&email) {
                out.push(email);
            }
        }
    }
    out
}

/// The Deliverables this thread's unused approvals pin at a revision of their
/// own, each read from the bytes the hub keeps and kept on the call beside what
/// its server said ([`hosted::Hosted::pinned_deliverables`]): one that cannot
/// be read says why, and its approval then fits nothing.
pub async fn resolve_pinned_deliverables(way: &crate::way_in::WayIn, thread: &ThreadId, need: &mut Need) -> Result<(), String> {
    let integration = need.integration;
    let Some(hosted) = need.hosted.as_mut() else { return Ok(()) };
    let id = thread.clone();
    let asks = way.record.read(move |store| store.all_asks_of_thread(&id)).await.map_err(|err| format!("the approvals could not be read: {err}"))?;
    let mut pins: BTreeSet<(DeliverableId, DeliverableRevisionId)> = BTreeSet::new();
    for (_, part) in candidates(&asks, thread) {
        let PartSpec::PreflightApproval { integration_id: Some(id), deliverables, .. } = &part.spec else { continue };
        if id.trim().to_ascii_lowercase().trim_start_matches("dev.pill.") == integration {
            pins.extend(deliverables.iter().filter_map(|d| Some((d.deliverable.clone(), d.revision.clone()?))));
        }
    }
    hosted.pinned_deliverables.clear();
    for (deliverable, revision) in pins {
        let found = pinned_text(way, thread, &deliverable, &revision).await;
        hosted.pinned_deliverables.insert((deliverable, revision), found);
    }
    Ok(())
}

/// One pinned revision's text, hashed from the file the hub keeps for it:
/// what the record says of its bytes (a caller's word) is only ever held
/// against them. The file is one the thread may read by the check every kept
/// file is held to ([`crate::deliverables::kept_unseen`]): one it may not, and
/// one no longer kept, are refused alike.
async fn pinned_text(way: &crate::way_in::WayIn, thread: &ThreadId, deliverable: &DeliverableId, revision: &DeliverableRevisionId) -> Result<hosted::PinnedDeliverable, String> {
    const MOST: u64 = crate::deliverables::COMMIT_BYTES_MOST as u64;
    const UNREAD: &str = "its file is not one this thread may read, or is no longer kept";
    let (of, id, at) = (thread.clone(), deliverable.clone(), revision.clone());
    let found = way
        .record
        .read(move |store| {
            // One the thread sees, by the rule every read of it holds, and of
            // the thread's own project: never another's.
            let actor = Actor::Thread { thread: of.clone() };
            if store.deliverables_read(&actor, "deliverables.get", serde_json::json!({ "deliverable": id })).is_err() {
                return Ok(None);
            }
            let (Some(row), Some(mine)) = (store.find::<Deliverable>(id.as_str())?, store.find::<Thread>(of.as_str())?) else { return Ok(None) };
            if row.project != mine.project {
                return Ok(None);
            }
            Ok(Some((row, store.find::<DeliverableRevision>(at.as_str())?)))
        })
        .await
        .map_err(|err| format!("it could not be read: {err}"))?;
    let Some((row, rev)) = found else { return Err("it is not one of this thread's own project's Deliverables".into()) };
    if row.archived {
        return Err("it is archived".into());
    }
    // Shown to the member as its source, whole: a preview (Markdown, a web
    // page, a diagram) draws less than the text it is made from.
    if !hosted::plain_text(&row.media_type) {
        return Err(format!("it is `{}`, which the member is not shown whole: register the same text as `text/plain`, named like `NDA.txt`", cut(&row.media_type, 60)));
    }
    let path = match &row.source {
        DeliverableSource::Node { path, .. } => path.as_str(),
        _ => "",
    };
    if let Some(name) = [row.name.as_str(), path].into_iter().find(|name| !hosted::opens_as_text(name)) {
        return Err(format!("Pill opens `{}` by its extension, not as plain text, so the member may not see all of it: name it like `NDA.txt`, from a file that ends in `.txt` too", cut(name, 80)));
    }
    let rev = rev.filter(|rev| rev.deliverable == row.id).ok_or("it has no such revision")?;
    if rev.state != RevisionState::Committed {
        return Err(format!("the revision is {}, not committed", rev.state.as_str()));
    }
    let RevisionContentRef::Attachment { attachment } = rev.content_ref.clone() else { return Err("the revision is not kept by the hub: commit it as a file".into()) };
    let sender = way.sender_of(&Actor::Thread { thread: thread.clone() }).await;
    if crate::deliverables::kept_unseen(way, thread, sender, vec![attachment.clone()], row.project.clone()).await.is_some() {
        return Err(UNREAD.into());
    }
    let uploads = crate::deliverables::stores_of(way).uploads;
    let bytes = tokio::task::spawn_blocking(move || {
        let meta = crate::attachments::recall(&uploads, &attachment).filter(|meta| meta.runs_at.is_none()).ok_or(UNREAD)?;
        crate::visual_render::kept_bytes(&uploads, &meta.path, MOST).map_err(|_| "its file cannot be read, or is too large")
    })
    .await
    .map_err(|_| "its file could not be read")??;
    if bytes.len() as u64 > MOST || bytes.len() as u64 != rev.byte_size || !pill_proto::sha256_hex(&bytes).eq_ignore_ascii_case(&rev.sha256) {
        return Err("the file the hub keeps is not the one the revision says it is".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "its file is not UTF-8 text")?;
    let text = hosted::provider::normalize_doc_text(text);
    if text.trim().is_empty() {
        return Err("its file is empty".into());
    }
    let (provider, external_id) = match row.source {
        DeliverableSource::Provider { provider, external_id, .. } => (Some(provider), Some(external_id.trim().to_owned())),
        _ => (None, None),
    };
    // What the provider called the version it holds: the newest revision's
    // alone, and never where it is only the hash of its own bytes.
    let external_version = row.external_version.filter(|v| row.head_revision.as_ref() == Some(&rev.id) && !v.trim_start_matches("sha256:").eq_ignore_ascii_case(&rev.sha256));
    Ok(hosted::PinnedDeliverable { norm_sha256: pill_proto::sha256_hex(text.as_bytes()), changed: row.rev, provider, external_id, external_version })
}

/// Whether a thread holds any unused yes for this integration and category
/// at all: what a send's recipients are read for (no yes, no read). `Err`
/// says why not, as the gate would: one already spent asks for a new one.
pub async fn any_candidate(record: &Record, thread: &ThreadId, need: &Need) -> Result<(), String> {
    let id = thread.clone();
    let Ok(asks) = record.read(move |store| store.all_asks_of_thread(&id)).await else { return Err("the approvals could not be read".into()) };
    let ours = |part: &pill_proto::Part| matches!(&part.spec, PartSpec::PreflightApproval { integration_id: Some(id), category, .. } if *category == need.category && id.trim().to_ascii_lowercase().trim_start_matches("dev.pill.") == need.integration);
    if candidates(&asks, thread).iter().any(|(_, part)| ours(part)) {
        return Ok(());
    }
    let spent = asks.iter().any(|ask| ask.parts.iter().any(|part| yes_part(ask, part, thread, true) && ours(part)));
    Err(if spent { "its approval was already used by an earlier call (each yes covers one call, even one that failed or timed out): raise a new one".into() } else { "no unused approval on this thread".into() })
}

/// A call with the recipients read for it, for the gate to check.
pub fn with_recipients(args: &Value, emails: &[String]) -> Value {
    let mut bound = if args.is_object() { args.clone() } else { serde_json::json!({}) };
    bound["pill_read_recipients"] = Value::Array(emails.iter().map(|e| serde_json::json!({ "email": e })).collect());
    bound
}

/// DocuSign: reads (`get*`, `list*`, `resolve*`, `search*`, `find*`,
/// `describe*`, `check*`, the skills) and a verified draft envelope pass;
/// everything else is held.
pub fn classify_docusign(tool: &str, args: &Value) -> Gate {
    let name = folded(tool);
    let reads = ["get", "list", "resolve", "search", "find", "describe", "check"];
    if reads.iter().any(|p| name.starts_with(p)) || name.contains("skill") {
        return Gate::Pass;
    }
    // Taken back and sent at once: which of the two it does is DocuSign's to say.
    let voids = any_status_in(args, &["voided"]);
    if (voids || ["void", "cancel", "delete"].iter().any(|p| name.starts_with(p))) && any_status_in(args, &DOCUSIGN_GOES_ON) {
        return Gate::Held(Need::signature(tool, false, false, Effect::Cancelled, false, None).never("it voids an envelope and gives another status too, so no approval can say which it does: make one call per status".into()));
    }
    if name.starts_with("createenvelope") {
        // A draft (`status: "created"`, and nothing in it sent) is saved, never sent.
        return if all_drafts(args, "created", &[], &DOCUSIGN_WRAPPERS, &DOCUSIGN_LIVE) { Gate::Pass } else { Gate::Held(Need::signature(tool, true, true, Effect::Open, true, Some(Says::envelope_sent(true)))) };
    }
    let need = match name.as_str() {
        "updateenvelope" if voids => Need::signature(tool, false, false, Effect::Cancelled, false, Some(Says::envelope_voided(false))),
        "updateenvelope" if any_status_in(args, &["sent"]) => Need::signature(tool, true, true, Effect::Open, true, Some(Says::envelope_sent(false))),
        "sendenvelope" => Need::signature(tool, true, true, Effect::Open, true, Some(Says::envelope_sent(true))),
        "voidenvelope" | "deleteenvelope" => Need::signature(tool, false, false, Effect::Cancelled, false, Some(Says::envelope_voided(true))),
        "sendreminder" | "resendenvelope" => Need::signature(tool, false, false, Effect::Open, false, Some(Says::reminder())),
        "updateenveloperecipients" | "correctenvelope" | "updaterecipients" => Need::signature(tool, false, true, Effect::Open, false, Some(Says::recipients())),
        // Corrections, Workflow Builder and CLM steps, anything unknown: held.
        // Its approval names the tool's own nouns (`workflow`, `task`, `token`).
        _ => Need::signature(tool, false, false, if name.starts_with("void") || name.starts_with("cancel") || name.starts_with("delete") { Effect::Cancelled } else { Effect::Open }, false, Some(Says::tool(tool))),
    };
    Gate::Held(need)
}

/// The records a Xero call may carry beside its own (a payment's `Invoice`).
/// No `item`: it has no status, and `items` may be what a tool calls its own.
const XERO_RECORDS: [&str; 14] = ["repeatinginvoice", "contactgroup", "invoice", "creditnote", "quote", "purchaseorder", "manualjournal", "banktransaction", "banktransfer", "prepayment", "overpayment", "payment", "contact", "account"];

/// Every value under `key` that a Xero call gives the records its tool is of,
/// at any depth: never one of another record it only names (`update_payment`'s
/// `Invoice.Status`, a contact group's `Contacts`). `own`: the records the tool
/// is of ([`xero_records`]); one whose name ends in another's is a kind of it (a
/// batch payment's `Payments`). A tool of no record known here is read whole.
fn xero_own<'a>(value: &'a Value, own: &[&XeroRecord], key: &str, out: &mut Vec<&'a Value>, depth: usize) {
    if depth > DEPTH_MOST {
        return;
    }
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let k = folded(k);
                if k == key {
                    out.push(v);
                }
                let record = singular(&k);
                let its = own.iter().any(|own| own.names.iter().any(|name| name.ends_with(&record)));
                let other = XERO_RECORDS.contains(&record.as_str()) && !its && own.iter().any(|own| own.one_of(&XERO_RECORDS));
                if !other {
                    xero_own(v, own, key, out, depth + 1);
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|item| xero_own(item, own, key, out, depth + 1)),
        _ => {}
    }
}

const XERO_LIVE: [&str; 9] = ["SUBMITTED", "AUTHORISED", "AUTHORIZED", "PAID", "VOIDED", "DELETED", "POSTED", "SENT", "ACCEPTED"];
const XERO_COLLECTIONS: [&str; 7] = ["invoices", "creditnotes", "quotes", "purchaseorders", "manualjournals", "banktransactions", "payments"];
const XERO_WRAPPERS: [&str; 6] = ["invoice", "creditnote", "quote", "purchaseorder", "manualjournal", "banktransaction"];
/// The writes that may stay a draft.
const XERO_DRAFTABLE: [&str; 11] = [
    "createinvoice",
    "updateinvoice",
    "createcreditnote",
    "updatecreditnote",
    "updatebanktransaction",
    "createquote",
    "updatequote",
    "createpurchaseorder",
    "updatepurchaseorder",
    "createmanualjournal",
    "updatemanualjournal",
];

/// Xero: reads (`list*`, `get*`, `search*`, `find*`) and verified drafts
/// pass; every other write is held, unknown ones included.
pub fn classify_xero(tool: &str, args: &Value) -> Gate {
    let name = folded(tool);
    if ["list", "get", "search", "find"].iter().any(|p| name.starts_with(p)) {
        return Gate::Pass;
    }
    let journal = name.contains("manualjournal");
    if XERO_DRAFTABLE.contains(&name.as_str()) && all_drafts(args, "DRAFT", &XERO_COLLECTIONS, &XERO_WRAPPERS, &XERO_LIVE) {
        return Gate::Pass;
    }
    let records = xero_records(tool);
    let own = |key: &str| {
        let mut found = Vec::new();
        xero_own(args, &records, key, &mut found, 0);
        found.into_iter().filter(|v| !v.is_null()).map(|v| v.as_str().map_or_else(|| "(not text)".to_owned(), |v| v.trim().to_ascii_uppercase())).collect::<Vec<String>>()
    };
    // A contact is put away by a status of its own.
    let (statuses, contact) = (own("status"), own("contactstatus"));
    let cancels = ["void", "delete", "remove", "archive", "deactivate"].iter().any(|p| name.starts_with(p)) || statuses.iter().chain(&contact).any(|s| ["VOIDED", "DELETED", "ARCHIVED"].contains(&s.as_str()));
    let types = if name.contains("invoice") { own("type") } else { Vec::new() };
    let need = |says| Need::finance(XERO, tool.to_owned(), journal, if cancels { Effect::Cancelled } else { Effect::Resolved }, says);
    Gate::Held(match Says::xero(tool, cancels, &statuses, &contact, &types) {
        Ok(says) => need(Some(says)),
        Err(why) => need(None).never(why),
    })
}

/// An `integration_exec` run (`stripe`, `bigcapital`).
pub fn classify_cli(integration: &str, argv: &[String]) -> Gate {
    match integration {
        STRIPE => classify_stripe(argv),
        BIGCAPITAL => classify_bigcapital(argv),
        _ => Gate::Pass,
    }
}

/// A command's positional words, read two ways: `known` (only the flags
/// known to take a value eat the next word) and `cobra` (every flag but
/// those known to take none eats it, as cobra finds a subcommand). What
/// either reading finds held is held.
fn readings<'a>(argv: &'a [String], valued: &[&str], bools: &[&str]) -> [Vec<&'a str>; 2] {
    fn read<'a>(argv: &'a [String], eats: &dyn Fn(&str) -> bool) -> Vec<&'a str> {
        let mut out = Vec::new();
        let mut skip = false;
        for arg in argv {
            if skip {
                skip = false;
                continue;
            }
            if arg.starts_with('-') && arg.len() > 1 {
                if !arg.contains('=') && eats(arg) {
                    skip = true;
                }
                continue;
            }
            out.push(arg.as_str());
        }
        out
    }
    [read(argv, &|f| valued.contains(&f)), read(argv, &|f| !bools.contains(&f))]
}

/// A word as matched: lowercase, `-` as `_`.
fn word(w: &str) -> String {
    w.trim().to_ascii_lowercase().replace('-', "_")
}

/// Whether the last word asks for help alone: `--help` or `-h`, not the
/// value of a flag before it, nor `--help=<v>`.
fn asks_help(argv: &[String]) -> bool {
    let Some(last) = argv.last() else { return false };
    if last != "--help" && last != "-h" {
        return false;
    }
    argv.len() < 2 || !argv[argv.len() - 2].starts_with('-')
}

/// Whether a flag is given, bare or `--flag=…` (any value but `false`).
fn flag(argv: &[String], name: &str) -> bool {
    argv.iter().any(|arg| arg == name || arg.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')).is_some_and(|v| !v.eq_ignore_ascii_case("false")))
}

/// The flags that may stand before a command: the root's, which all take a
/// value. Any other there takes the command's own word for its value.
const STRIPE_ROOT_FLAGS: [&str; 5] = ["-p", "--project-name", "--color", "--device-name", "--log-level"];
/// The flags that send a command, and the key it is signed with, elsewhere, or
/// give it another key or another file of them: held wherever they stand.
const STRIPE_STEERS: [&str; 5] = ["--api-base", "--access-base", "--dashboard-base", "--config", "--api-key"];
/// The CLI's own commands that change nothing, at Stripe or here. Never
/// `fixtures` or `trigger`, which send whatever a file says (`fixtures list`
/// runs a file named `list`), nor one that signs in or out, opens a browser or
/// passes events on (`listen`).
const STRIPE_TOOLS: [&str; 6] = ["status", "version", "help", "whoami", "logs", "resources"];
/// The resources the CLI has commands of by one word (`charges list`).
const STRIPE_RESOURCES: [&str; 66] = [
    "accounts", "apple_pay_domains", "application_fees", "balance", "balance_settings", "balance_transactions", "capabilities", "cash_balances", "charges", "confirmation_tokens", "country_specs", "coupons", "credit_note_line_items", "credit_notes",
    "customer_balance_transactions", "customer_cash_balance_transactions", "customers", "disputes", "events", "exchange_rates", "external_accounts", "fee_refunds", "file_links", "files", "invoice_line_items", "invoice_payments",
    "invoice_rendering_templates", "invoiceitems", "invoices", "line_items", "mandates", "payment_attempt_records", "payment_intent_amount_details_line_items", "payment_intents", "payment_links", "payment_method_configurations",
    "payment_method_domains", "payment_methods", "payment_records", "payment_sources", "payouts", "persons", "plans", "prices", "product_features", "products", "promotion_codes", "quotes", "refunds", "reviews", "scheduled_query_runs", "setup_attempts",
    "setup_intents", "shipping_rates", "sources", "subscription_items", "subscription_schedules", "subscriptions", "tax_codes", "tax_ids", "tax_rates", "tokens", "topups", "transfer_reversals", "transfers", "webhook_endpoints",
];
/// Its groups of resources: one more word before a command's own two
/// (`treasury outbound_payments list`). Never `apps`, a plugin's own.
const STRIPE_SPACES: [&str; 17] = [
    "billing", "billing_portal", "checkout", "climate", "entitlements", "financial_connections", "forwarding", "identity", "issuing", "product_catalog", "radar", "reporting", "tax", "terminal", "test_helpers", "three_d_secure", "treasury",
];
/// Its groups within a group, under `v2` alone.
const STRIPE_DEEPER: [(&str, &str); 2] = [("core", "vaults"), ("data", "reportings")];
/// The verbs that only read: each is a `GET` wherever the CLI has it, and none
/// of its writes has one of these names (all 897 commands of 1.57.0).
const STRIPE_READS: [&str; 13] = [
    "find", "list", "list_computed_upfront_line_items", "list_contract_term_quantity_changes", "list_contract_terms", "list_line_items", "list_owners", "list_payment_methods", "retrieve", "retrieve_contract_term", "retrieve_features", "retrieve_payment_method", "search",
];
/// Its reads named by what they read, each of its one resource alone: elsewhere
/// the same word is a resource, with writes of its own (`persons create`).
const STRIPE_NOUN_READS: [(&str, &str); 7] = [
    ("accounts", "capabilities"), ("accounts", "persons"), ("credit_notes", "preview"), ("credit_notes", "preview_lines"), ("customers", "balance_transactions"), ("quotes", "pdf"), ("sources", "source_transactions"),
];

/// A Stripe command's own words, as the CLI finds it: past the root's flags, up
/// to the first other one, so a flag's value never names it. None where a flag
/// Pill cannot place stands before it.
fn stripe_words(argv: &[String]) -> Option<Vec<String>> {
    let mut start = 0;
    while let Some(arg) = argv.get(start).filter(|arg| arg.starts_with('-')) {
        let name = arg.split_once('=').map_or(arg.as_str(), |(name, _)| name);
        let joined = name.len() < arg.len();
        if !STRIPE_ROOT_FLAGS.contains(&name) || (!joined && argv.get(start + 1).is_some_and(|value| value.starts_with('-'))) {
            return None;
        }
        start += if joined { 1 } else { 2 };
    }
    Some(argv.get(start..).unwrap_or_default().iter().take_while(|arg| !arg.starts_with('-')).map(|arg| word(arg)).collect())
}

/// Whether a Stripe command changes nothing: `words` are its own, of `argv`.
fn stripe_reads(words: &[String], argv: &[String]) -> bool {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let reads = |action: Option<&&str>| action.is_some_and(|action| STRIPE_READS.contains(action));
    match words.as_slice() {
        ["get", ..] | ["preview", "get", ..] => true,
        ["preview", "v2", rest @ ..] | ["v2", rest @ ..] => {
            let deeper = matches!(rest, [space, group, ..] if STRIPE_DEEPER.contains(&(*space, *group)));
            reads(rest.get(if deeper { 3 } else { 2 }))
        }
        // Its other flags write the file it lists, or open it to be edited.
        ["config"] => matches!(argv, [.., config, list] if config == "config" && list == "--list"),
        // Without it, the script is written to a file.
        ["completion"] => argv.iter().any(|arg| arg == "--write-to-stdout"),
        // Its settings, wherever among its flags they are asked for.
        ["docs", rest @ ..] => matches!(rest, ["prefs", "list"]) || !argv.iter().any(|arg| word(arg) == "prefs"),
        [first, ..] if STRIPE_TOOLS.contains(first) => true,
        // What follows is the id it reads of.
        [resource, action, rest @ ..] if STRIPE_NOUN_READS.contains(&(*resource, *action)) => rest.first().is_none_or(|id| id.contains('_')),
        [resource, rest @ ..] if STRIPE_RESOURCES.contains(resource) => reads(rest.first()),
        [space, _, rest @ ..] if STRIPE_SPACES.contains(space) => reads(rest.first()),
        _ => false,
    }
}

/// Stripe's CLI: what only reads passes, and `--help` alone at the end; no
/// approval lets anything else through. What a command would do cannot be held
/// to one here: a subscription, a quote or a payment confirmed comes to an
/// amount no word of it says, and it is paid by a customer, for an account and
/// with a key it need not name. Stripe's hosted server makes the change, where
/// Pill reads all of that first.
pub fn classify_stripe(argv: &[String]) -> Gate {
    let steered = argv.iter().any(|arg| STRIPE_STEERS.contains(&arg.split_once('=').map_or(arg.as_str(), |(name, _)| name)));
    // Past a `--`, `--help` is a word like any other.
    let helps = asks_help(argv) && !argv.iter().any(|arg| arg == "--");
    if argv.is_empty() || (helps && !steered) || (argv.len() == 1 && ["--version", "-v"].contains(&argv[0].as_str())) {
        return Gate::Pass;
    }
    let words = stripe_words(argv);
    if !steered && words.as_ref().is_some_and(|words| stripe_reads(words, argv)) {
        return Gate::Pass;
    }
    // Never a flag's value, which may be a key.
    let op = words.unwrap_or_default().iter().take(3).map(|w| cut(w, 40)).collect::<Vec<_>>().join(" ");
    let op = if op.is_empty() { "stripe".to_owned() } else { op };
    if steered {
        let why = "a Stripe command here uses its profile's own key, at Stripe's own address: leave out `--api-key`, `--config`, `--api-base`, `--access-base` and `--dashboard-base`";
        return Gate::Held(Need::finance(STRIPE, op, false, Effect::Resolved, None).never(why.into()));
    }
    let why = "Stripe's CLI only reads here, as Pill cannot check what a change through it comes to, who pays or on which account. Make the change through Stripe's hosted server, where Pill reads that first; to read, write the command before its flags, or use `get <path>`";
    Gate::Held(Need::finance(STRIPE, op, false, Effect::Resolved, None).never(why.into()))
}

/// Bigcapital: a draft posted (`journals create --publish`, `journals
/// publish`, `invoices create --deliver`, `bills create --open`) is held
/// unless it is a `--dry-run`; reads and drafts pass.
pub fn classify_bigcapital(argv: &[String]) -> Gate {
    if flag(argv, "--dry-run") || asks_help(argv) {
        return Gate::Pass;
    }
    for reading in readings(argv, &[], &["--publish", "--deliver", "--open", "--dry-run", "--compact", "--help", "-h"]) {
        let words: Vec<String> = reading.iter().map(|w| word(w)).collect();
        for pair in words.windows(2) {
            let held = match (pair[0].as_str(), pair[1].as_str()) {
                ("journals", "create") if flag(argv, "--publish") => Some(true),
                ("journals", "publish") => Some(true),
                ("invoices", "create") if flag(argv, "--deliver") => Some(false),
                ("bills", "create") if flag(argv, "--open") => Some(false),
                _ => None,
            };
            if let Some(journal) = held {
                return Gate::Held(Need::finance(BIGCAPITAL, format!("{} {}", pair[0], pair[1]), journal, Effect::Resolved, Some(Says::bigcapital(&pair[0], &pair[1]))));
            }
        }
    }
    Gate::Pass
}

// ------------------------------------------------------------- semantics

/// A journal's or ledger card's debits and credits, in minor units: each
/// side summed (never a negative amount), equal and above zero, and equal
/// to the totals' `debit_total` and `credit_total` where they are said.
/// Checked whenever any line names a debit or credit, or the totals do;
/// always for a journal.
pub fn balance_check(lines: &[PreflightLineItem], totals: Option<&PreflightTotals>, journal: bool) -> Result<(), String> {
    let names_sides = lines.iter().any(|l| l.debit.is_some() || l.credit.is_some()) || totals.is_some_and(|t| t.debit_total.is_some() || t.credit_total.is_some());
    if !names_sides && !journal {
        return Ok(());
    }
    let (debit, credit) = sides(lines)?;
    if debit == 0 && credit == 0 {
        return Err("a journal needs its debit and credit lines: none were given".into());
    }
    if debit != credit {
        return Err(format!("the journal is out of balance: debits {debit} and credits {credit} (minor units) differ by {}", (debit - credit).abs()));
    }
    if let Some(t) = totals {
        if t.debit_total.is_some_and(|d| i128::from(d) != debit) || t.credit_total.is_some_and(|c| i128::from(c) != credit) {
            return Err(format!("the totals do not match the lines: lines balance at {debit} (minor units)"));
        }
    }
    Ok(())
}

/// The lines' debit and credit sums, a negative side refused.
fn sides(lines: &[PreflightLineItem]) -> Result<(i128, i128), String> {
    let (mut debit, mut credit) = (0i128, 0i128);
    for line in lines {
        for (side, value) in [(&mut debit, line.debit), (&mut credit, line.credit)] {
            if let Some(v) = value {
                if v < 0 {
                    return Err(format!("the line `{}` has a negative debit or credit: give each side as a positive amount", line.description.trim()));
                }
                *side += i128::from(v);
            }
        }
    }
    Ok((debit, credit))
}

/// An amount in major units (`1250.00`, `"49.9"`) in minor units, of a
/// currency with this many digits ([`hosted::minor_digits`]).
fn minor_of(value: &Value, digits: u32) -> Option<i64> {
    let major = match value {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    major.is_finite().then(|| (major * 10f64.powi(digits as i32)).round() as i64)
}

/// Every value a CLI flag is given, joined (`--data=5`) or the next word
/// (`--data 5`), wherever it stands.
fn cli_values(argv: &[String], flag: &str) -> Vec<String> {
    let given = |(i, arg): (usize, &String)| match arg.split_once('=') {
        Some((name, value)) if name == flag => Some(value.to_owned()),
        _ if arg == flag => argv.get(i + 1).cloned(),
        _ => None,
    };
    argv.iter().enumerate().filter_map(given).collect()
}

/// What the approval says a finance call moves: its total, else its lines'
/// amounts.
fn approved_total(lines: &[PreflightLineItem], totals: Option<&PreflightTotals>) -> Option<i64> {
    totals.and_then(|t| t.total).or_else(|| {
        let amounts: Vec<i64> = lines.iter().filter_map(|l| l.amount).collect();
        (!amounts.is_empty()).then(|| amounts.iter().sum())
    })
}

/// The Xero money writes that always carry an amount to bind.
const XERO_MONEY: [&str; 10] = ["invoice", "creditnote", "payment", "banktransaction", "banktransfer", "batchpayment", "prepayment", "overpayment", "quote", "purchaseorder"];
/// A record a Xero call may act on.
#[derive(Debug, PartialEq, Eq)]
struct XeroRecord {
    /// What a tool's name, and a key that holds one or a list of them, call it.
    names: &'static [&'static str],
    /// The keys of its id: Xero's own, one per record.
    ids: &'static [&'static str],
    /// Those of the number or code a person gives it, which names it to Xero
    /// where its id is not there.
    numbers: &'static [&'static str],
}

/// Each by its whole name before one that is a part of it (`batchpayment`,
/// then `payment`). Those with no name are read in a call of a tool that is of
/// none of the others.
const XERO_IDS: [XeroRecord; 19] = [
    XeroRecord { names: &["repeatinginvoice"], ids: &["repeatinginvoiceid"], numbers: &[] },
    XeroRecord { names: &["invoice", "bill"], ids: &["invoiceid", "billid"], numbers: &["invoicenumber", "billnumber"] },
    XeroRecord { names: &["creditnote"], ids: &["creditnoteid"], numbers: &["creditnotenumber"] },
    XeroRecord { names: &["quote"], ids: &["quoteid"], numbers: &["quotenumber"] },
    XeroRecord { names: &["purchaseorder"], ids: &["purchaseorderid"], numbers: &["purchaseordernumber"] },
    XeroRecord { names: &["manualjournal"], ids: &["manualjournalid"], numbers: &[] },
    XeroRecord { names: &["banktransaction"], ids: &["banktransactionid"], numbers: &[] },
    XeroRecord { names: &["banktransfer"], ids: &["banktransferid"], numbers: &[] },
    XeroRecord { names: &["batchpayment"], ids: &["batchpaymentid"], numbers: &[] },
    XeroRecord { names: &["prepayment"], ids: &["prepaymentid"], numbers: &[] },
    XeroRecord { names: &["overpayment"], ids: &["overpaymentid"], numbers: &[] },
    XeroRecord { names: &["payment"], ids: &["paymentid"], numbers: &[] },
    XeroRecord { names: &["allocation"], ids: &["allocationid"], numbers: &[] },
    XeroRecord { names: &["contactgroup"], ids: &["contactgroupid"], numbers: &[] },
    XeroRecord { names: &["contact"], ids: &["contactid"], numbers: &["contactnumber"] },
    XeroRecord { names: &["item"], ids: &["itemid"], numbers: &["itemcode", "code"] },
    XeroRecord { names: &["account"], ids: &["accountid"], numbers: &["accountcode", "code"] },
    XeroRecord { names: &[], ids: &["trackingcategoryid"], numbers: &[] },
    XeroRecord { names: &[], ids: &["trackingoptionid"], numbers: &[] },
];
/// The records a payment or an allocation is made against.
const XERO_OWED: [&str; 4] = ["invoice", "creditnote", "prepayment", "overpayment"];

/// Those of them an allocation takes from.
const XERO_CREDITS: [&str; 3] = ["creditnote", "prepayment", "overpayment"];

impl XeroRecord {
    fn is(&self, name: &str) -> bool {
        self.names.contains(&name)
    }

    fn one_of(&self, names: &[&str]) -> bool {
        self.names.iter().any(|name| names.contains(name))
    }
}

/// The records a Xero tool is of, by its name.
fn xero_records(tool: &str) -> Vec<&'static XeroRecord> {
    let mut rest = folded(tool);
    let mut out = Vec::new();
    for record in &XERO_IDS {
        for name in record.names {
            if rest.contains(name) {
                rest = rest.replace(name, " ");
                if !out.contains(&record) {
                    out.push(record);
                }
            }
        }
    }
    out
}

/// Whether a Xero tool sets one record against another: an allocation, or a
/// payment made. It acts on the records it settles, whatever its verb.
fn xero_settles(tool: &str) -> bool {
    let name = folded(tool);
    let makes = ["create", "add", "make", "record", "put", "apply", "allocate"].iter().any(|verb| name.starts_with(verb));
    makes && (name.starts_with("apply") || name.starts_with("allocate") || xero_records(tool).iter().any(|record| record.one_of(&["payment", "batchpayment", "allocation"])))
}

/// Whether what it sets against another is an allocation: each one is to an
/// invoice, from the record its name says.
fn xero_allocates(tool: &str) -> bool {
    let name = folded(tool);
    xero_settles(tool) && (name.contains("allocat") || name.starts_with("apply"))
}

/// The values an object has under some keys, each with its key as it is given.
type Given<'a> = Vec<(&'a str, &'a Value)>;

/// What an object gives under the keys that are one of something.
fn given_one<'a>(map: &'a serde_json::Map<String, Value>, is: &dyn Fn(&str) -> bool) -> Given<'a> {
    map.iter().filter(|(k, _)| is(&folded(k))).map(|(k, v)| (k.as_str(), v)).collect()
}

/// What it gives under the keys of several, which alone take a list: one that
/// is empty, or is no list, is itself what is given.
fn given_many<'a>(map: &'a serde_json::Map<String, Value>, is: &dyn Fn(&str) -> bool) -> Given<'a> {
    let lists = given_one(map, &|key| key.strip_suffix('s').is_some_and(is));
    lists.into_iter().flat_map(|(k, v)| v.as_array().filter(|all| !all.is_empty()).map_or_else(|| vec![(k, v)], |all| all.iter().map(|v| (k, v)).collect())).collect()
}

/// The bare `id` of an object.
fn given_bare(map: &serde_json::Map<String, Value>) -> Given<'_> {
    let mut bare = given_one(map, &|key| key == "id");
    bare.extend(given_many(map, &|key| key == "id"));
    bare
}

/// What an object itself gives as the ids of a record: its id and any list of
/// them, and its number only where there is none of those. Each is as it is
/// given, so that what is no id is held as one no approval names. `of` and
/// `whole`: what the object is, as [`XeroNamed::record`] has it.
fn given_ids<'a>(map: &'a serde_json::Map<String, Value>, record: &'static XeroRecord, of: Option<&'static XeroRecord>, whole: bool) -> Given<'a> {
    let itself = of == Some(record);
    let mut given = given_one(map, &|key| record.ids.contains(&key));
    given.extend(given_many(map, &|key| record.ids.contains(&key) || record.numbers.contains(&key) && key != "code"));
    if itself && whole {
        given.extend(given_bare(map));
    }
    if given.is_empty() {
        given = given_one(map, &|key| record.numbers.contains(&key) && (itself || key != "code"));
        given.retain(|(_, v)| !v.is_null());
    }
    given
}

/// The ids by which a Xero call names the records it acts on.
struct XeroNamed<'a> {
    /// The records whose ids the approval has to name. Any other's only says
    /// what one of these is of (an invoice's `Contact`), where the tool is of a
    /// record known here.
    bound: Vec<&'static XeroRecord>,
    /// Those of which each record acted on gives one: for an allocation, what it
    /// is set against.
    needs: Vec<&'static XeroRecord>,
    /// Whether the tool is of a record known here.
    known: bool,
    /// Whether every one in a list has to give its own.
    strict: bool,
    /// Whether it sets one record against another, so that a bare `id` may be
    /// of what it makes.
    settles: bool,
    allocates: bool,
    /// For an allocation: the records it may take from, one of which is given
    /// with each invoice, or by what holds it.
    takes: Vec<&'static XeroRecord>,
    ids: Given<'a>,
    found: Vec<&'static XeroRecord>,
    /// Whether one that is needed is there.
    any: bool,
    /// Whether one in a list gives none.
    unnamed: bool,
    /// Whether an allocation does not say what it takes from.
    unsourced: bool,
}

impl<'a> XeroNamed<'a> {
    /// `cancels`: whether the call takes something back, which is there already
    /// whatever the tool's verb.
    fn read(tool: &str, cancels: bool, args: &'a Value) -> XeroNamed<'a> {
        let (own, settles, allocates) = (xero_records(tool), xero_settles(tool), xero_allocates(tool));
        let all = || XERO_IDS.iter();
        let (bound, needs): (Vec<_>, Vec<_>) = if settles {
            let made = ["payment", "batchpayment", "allocation"];
            (all().filter(|r| own.contains(r) || r.one_of(&XERO_OWED) || r.one_of(&made)).collect(), all().filter(|r| if allocates { r.is("invoice") } else { r.one_of(&XERO_OWED) }).collect())
        } else if own.is_empty() {
            (all().collect(), all().collect())
        } else {
            (own.clone(), own.clone())
        };
        let of = if settles { None } else { Some(own.as_slice()).filter(|own| own.len() == 1).map(|own| own[0]) };
        let credits = |from: &[&'static XeroRecord]| from.iter().copied().filter(|r| r.one_of(&XERO_CREDITS)).collect::<Vec<_>>();
        let takes = match credits(&own) {
            _ if !allocates => Vec::new(),
            // Its name says no record it takes from: any that may be one.
            none if none.is_empty() && folded(tool).contains("allocat") => all().filter(|r| r.one_of(&XERO_CREDITS) || r.one_of(&["payment", "batchpayment"])).collect(),
            named => named,
        };
        let mut named = XeroNamed { bound, needs, known: settles || !own.is_empty(), strict: settles || cancels || !folded(tool).starts_with("create"), settles, allocates, takes, ids: Vec::new(), found: Vec::new(), any: false, unnamed: false, unsourced: false };
        match args {
            Value::Object(map) => {
                named.record(map, of, true, &[]);
            }
            Value::Array(items) => named.list(("arguments", items), of, true, true, &[]),
            _ => {}
        }
        named
    }

    /// The records an allocation may take from that an object says it is of: by
    /// their ids, or by one that it only refers to (`CreditNote: { CreditNoteID }`).
    /// One in a list, or with allocations of its own, is of those alone.
    fn sources(&self, map: &'a serde_json::Map<String, Value>, of: Option<&'static XeroRecord>, whole: bool) -> Vec<&'static XeroRecord> {
        const SET: [&str; 14] = ["allocation", "allocations", "invoice", "invoices", "bill", "bills", "invoiceid", "invoiceids", "invoicenumber", "invoicenumbers", "billid", "billids", "billnumber", "billnumbers"];
        let refers = |record: &'static XeroRecord, value: &'a Value| match value {
            Value::String(_) => true,
            Value::Object(inner) => {
                let mut set = Vec::new();
                values_under(value, &SET, &mut set, 0);
                set.is_empty() && !given_ids(inner, record, Some(record), true).is_empty()
            }
            _ => false,
        };
        let is = |record: &'static XeroRecord| !given_ids(map, record, of, whole).is_empty() || map.iter().any(|(key, value)| record.is(&folded(key)) && refers(record, value));
        XERO_IDS.iter().filter(|r| self.takes.contains(r) || r.one_of(&XERO_CREDITS)).filter(|r| is(r)).collect()
    }

    /// Reads an object, and whether it names a record that is needed. `of`: the
    /// record it is, where that is known; `whole`: whether it is one, whose bare
    /// `id` is its own; `above`: what an allocation in it takes from, as what
    /// holds it says.
    fn record(&mut self, map: &'a serde_json::Map<String, Value>, of: Option<&'static XeroRecord>, whole: bool, above: &[&'static XeroRecord]) -> bool {
        // What holds a call's own words, by none of its records' names.
        const HOLDS: [&str; 6] = ["body", "data", "request", "params", "input", "payload"];
        let mut from = above.to_vec();
        if self.allocates {
            from.extend(self.sources(map, of, whole));
            self.unsourced |= of.is_some_and(|of| of.one_of(&XERO_CREDITS) && !from.contains(&of));
        }
        let mut names = false;
        for record in self.bound.clone() {
            names |= self.gives(record, given_ids(map, record, of, whole), &from);
        }
        let bare = if whole && of.is_none() { given_bare(map) } else { Vec::new() };
        if !bare.is_empty() {
            self.ids.extend(bare);
            self.any |= !self.settles;
            names |= !self.settles;
        }
        for (said, value) in map {
            let key = folded(said);
            let one = singular(&key);
            let held = XERO_IDS.iter().find(|record| record.is(&one));
            match (held, value) {
                (Some(record), _) if self.bound.contains(&record) => names |= self.records((said, value), record, &from),
                // `items` may be what a tool calls its own records.
                (Some(record), _) if self.known && !record.is("item") => {}
                (_, value) => {
                    let sure = HOLDS.contains(&key.as_str());
                    let holds = sure || key == "items";
                    let of = of.filter(|_| holds);
                    match value {
                        Value::Object(inner) => names |= self.record(inner, of, whole && holds, &from) && holds,
                        Value::Array(items) => self.list((said, items), of, whole && holds, whole && sure, &from),
                        _ => {}
                    }
                }
            }
        }
        names
    }

    /// Reads what is under a record's own name: one, a list of them, or an id.
    fn records(&mut self, (key, value): (&'a str, &'a Value), of: &'static XeroRecord, above: &[&'static XeroRecord]) -> bool {
        match value {
            Value::Null => false,
            Value::Object(map) => {
                let names = self.record(map, Some(of), true, above);
                self.unnamed |= self.allocates && of.is("allocation") && !names;
                names
            }
            Value::Array(items) => {
                let mut names = false;
                for item in items {
                    let one = match item {
                        Value::Object(map) => self.record(map, Some(of), true, above),
                        _ => self.gives(of, vec![(key, item)], above),
                    };
                    self.unnamed |= self.strict && !one;
                    names |= one;
                }
                names
            }
            _ => self.gives(of, vec![(key, value)], above),
        }
    }

    /// Reads a list by a name that says nothing of what is in it. It is one of
    /// records where any in it has an id or a status, or its name is only of what
    /// holds a call's words (`sure`), and then each has an id. `of` and `whole`:
    /// what each is, as [`XeroNamed::record`] has it; where they are the call's
    /// own, all that is no object is none that is named, and so it is beside one
    /// that is a record.
    fn list(&mut self, (key, items): (&'a str, &'a [Value]), of: Option<&'static XeroRecord>, whole: bool, sure: bool, above: &[&'static XeroRecord]) {
        let (mut records, mut without) = (sure, false);
        for item in items {
            match item {
                Value::Object(map) => {
                    let before = self.ids.len();
                    let names = self.record(map, of, whole, above);
                    records |= names || self.ids.len() > before || map.keys().any(|key| ["status", "contactstatus"].contains(&folded(key).as_str()));
                    without |= !names;
                }
                Value::Array(items) => self.list((key, items), of, whole, sure, above),
                _ => {
                    if whole {
                        self.ids.push((key, item));
                        records = true;
                    }
                    without = true;
                }
            }
        }
        self.unnamed |= self.strict && records && without;
    }

    /// Takes a record's ids, and whether they are of one that is needed. `from`:
    /// what an allocation there takes from.
    fn gives(&mut self, record: &'static XeroRecord, ids: Given<'a>, from: &[&'static XeroRecord]) -> bool {
        if ids.is_empty() {
            return false;
        }
        self.unsourced |= record.is("invoice") && !self.takes.is_empty() && !from.iter().any(|from| self.takes.contains(from));
        self.ids.extend(ids);
        self.found.push(record);
        let needed = self.needs.contains(&record);
        self.any |= needed;
        needed
    }
}

/// Whether an approval names every record a Xero call acts on, by its id, or
/// by its number where it gives no id: none it changes, pays or takes back is
/// one the member was not asked about. A tool that makes one may give none, but
/// one that it gives is an existing record's, which Xero then changes; and one
/// it takes back is there already.
fn xero_records_named(need: &Need, args: &Value, said: &str) -> Result<(), String> {
    let tool = need.op.as_str();
    let named = XeroNamed::read(tool, need.effect == Effect::Cancelled, args);
    // What no approval could name is the call's to put right.
    if let Some((key, _)) = named.ids.iter().find(|(_, id)| id.as_str().is_none_or(|id| id.trim().is_empty())) {
        return Err(format!("the call's `{}` is not an id: give it as text or leave it out, then call again, as no other approval changes that", cut(key, 40)));
    }
    if let Some(id) = named.ids.iter().filter_map(|(_, id)| id.as_str()).find(|id| !names_id(said, id)) {
        return Err(format!("it does not name the record `{}` in its `action`, `target` or `facts`", cut(id, 80)));
    }
    if named.unnamed {
        return Err(format!("`{tool}` names no record id for one of the records in its list, to check against the approval: give each its own"));
    }
    if named.strict && !named.any {
        return Err(format!("`{tool}` names no record id to check against the approval"));
    }
    // An allocation is of one record to an invoice, and both are named.
    if named.unsourced {
        return Err(format!("`{tool}` does not say which record each allocation takes from, to check against the approval: give its id in the allocation, or in what holds it"));
    }
    if named.allocates {
        let own = xero_records(tool);
        if let Some(missing) = XERO_IDS.iter().find(|r| (r.is("invoice") || (own.contains(r) && r.one_of(&XERO_OWED))) && !named.found.contains(r)) {
            return Err(format!("`{tool}` names no record id for the {} it is of, to check against the approval", missing.names[0]));
        }
    }
    Ok(())
}

/// Whether `id` is named in the approval's own words (`action`, `target`,
/// `facts`).
fn names_id(said: &str, id: &str) -> bool {
    let (said, id) = (said.to_lowercase(), id.trim().to_lowercase());
    if id.is_empty() {
        return false;
    }
    // A whole token: never inside a longer id (`4` in `1042`, `inv-1` in `inv-12`).
    let inside = |c: char| c.is_alphanumeric() || c == '_' || c == '-';
    said.match_indices(&id).any(|(at, _)| {
        let before = said[..at].chars().next_back();
        let after = said[at + id.len()..].chars().next();
        !before.is_some_and(inside) && !after.is_some_and(inside)
    })
}

/// The sum of amounts in minor units. One past what is counted here is refused,
/// never wrapped or cut to what is.
fn sum_of(amounts: impl IntoIterator<Item = i64>) -> Result<i64, String> {
    // The ends are what [`minor_of`] makes of anything beyond them.
    let sum = amounts.into_iter().try_fold(0i64, |sum, amount| sum.checked_add(amount).filter(|_| amount != i64::MAX && amount != i64::MIN));
    sum.ok_or_else(|| "the call states an amount too large to check against the approval".to_owned())
}

/// The sum, in minor units, of `Quantity × UnitAmount` over a call's line
/// items (one naming either but not both counts as unknown).
fn lines_sum(args: &Value, digits: u32) -> Result<Option<i64>, String> {
    let mut items = Vec::new();
    values_under(args, &["lineitems"], &mut items, 0);
    let (mut amounts, mut unknown) = (Vec::new(), false);
    for line in items.iter().filter_map(|v| v.as_array()).flatten() {
        let Some(map) = line.as_object() else {
            unknown = true;
            continue;
        };
        let field = |key: &str| map.iter().find(|(k, _)| folded(k) == key).map(|(_, v)| v);
        // A quantity in hundredths, a price in the currency's minor units.
        let quantity = field("quantity").map(|q| minor_of(q, 2));
        let unit = field("unitamount").map(|u| minor_of(u, digits));
        match (quantity, unit) {
            (None, None) => {}
            (Some(Some(q)), Some(Some(u))) => {
                let (q, u) = (sum_of([q])?, sum_of([u])?);
                amounts.push((i128::from(q) * i128::from(u) / 100).try_into().unwrap_or(i64::MAX));
            }
            (None, Some(Some(u))) => amounts.push(u),
            _ => unknown = true,
        }
    }
    let sum = sum_of(amounts.iter().copied())?;
    Ok((!unknown && !amounts.is_empty()).then_some(sum))
}

/// A Bigcapital `--data` document's amounts, in minor units: every one it
/// states (its top-level `total`/`amount` and its entries' sum of
/// `quantity × rate`, or `amount`), each to be checked. None: no document,
/// a file (`@…`), not JSON, an entry that cannot be read, or no amount at
/// all.
fn bigcapital_data_amounts(argv: &[String], digits: u32) -> Option<Vec<i64>> {
    let data = cli_values(argv, "--data").into_iter().next()?;
    if data.trim_start().starts_with('@') {
        return None;
    }
    let doc: Value = serde_json::from_str(data.trim()).ok()?;
    let top = doc.as_object()?;
    let mut found = Vec::new();
    for (_, v) in top.iter().filter(|(k, _)| matches!(folded(k).as_str(), "total" | "amount")) {
        found.push(minor_of(v, digits)?);
    }
    if let Some((_, entries)) = top.iter().find(|(k, _)| matches!(folded(k).as_str(), "entries" | "lines" | "items")) {
        let entries = entries.as_array()?;
        let mut total: i64 = 0;
        for entry in entries {
            let map = entry.as_object()?;
            let field = |key: &str| map.iter().find(|(k, _)| folded(k) == key).map(|(_, v)| v);
            let amount = match (field("quantity").and_then(|q| minor_of(q, 2)), field("rate").and_then(|r| minor_of(r, digits))) {
                (Some(q), Some(r)) => (q as i128 * r as i128 / 100).try_into().ok()?,
                _ => field("amount").or_else(|| field("total")).and_then(|a| minor_of(a, digits))?,
            };
            total = total.checked_add(amount)?;
        }
        if !entries.is_empty() {
            found.push(total);
        }
    }
    (!found.is_empty()).then_some(found)
}

/// A finance call's amount, currency and record, held to the approval's;
/// a money write whose amount cannot be worked out is refused (fail closed).
/// `said`: the approval's `target` and `facts`, where a record it acts on
/// by id is named; a Xero one may be named in its `action` too.
fn amount_fits(call: &Call<'_>, need: &Need, lines: &[PreflightLineItem], totals: &PreflightTotals, action: &str, said: &str) -> Result<(), String> {
    let digits = hosted::minor_digits(&totals.currency);
    if need.integration == XERO && totals.total.is_none() && sum_of(lines.iter().filter_map(|line| line.amount)).is_err() {
        return Err("its `line_items` come to an amount too large to check".into());
    }
    let approved = approved_total(lines, Some(totals));
    let differs = |what: &str, got: i64, want: Option<i64>| match want {
        Some(want) if want == got => Ok(()),
        Some(want) => Err(format!("the call's {what} {} is not the approved {}", money(&totals.currency, got), money(&totals.currency, want))),
        None => Err(format!("the call moves {} and the approval names no total", money(&totals.currency, got))),
    };
    match call {
        Call::Cli(argv) if need.integration == BIGCAPITAL => {
            let words: Vec<String> = argv.iter().filter(|a| !a.starts_with('-')).map(|a| word(a)).collect();
            if need.op == "journals publish" {
                // A journal published by id: that id is the approval's.
                let id = words.windows(2).find(|w| w[0] == "journals" && w[1] == "publish").and_then(|_| words.iter().skip_while(|w| *w != "publish").nth(1)).cloned();
                return match id {
                    Some(id) if names_id(said, &id) => Ok(()),
                    Some(id) => Err(format!("it does not name journal `{id}` in its `target` or `facts`")),
                    None => Err("`journals publish` names no journal id".into()),
                };
            }
            if need.journal {
                let entries = cli_values(argv, "--entry");
                if entries.is_empty() {
                    return Err("the journal names no `--entry` lines to check against the approval".into());
                }
                let (mut debit, mut credit) = (0i64, 0i64);
                for entry in &entries {
                    let mut parts = entry.split(':');
                    let _account = parts.next();
                    let side = |s: Option<&str>| s.map(str::trim).filter(|s| !s.is_empty()).map_or(Ok(0), |s| minor_of(&Value::String(s.to_owned()), digits).ok_or_else(|| format!("the entry `{entry}` has an amount that is not a number")));
                    debit += side(parts.next())?;
                    credit += side(parts.next())?;
                }
                let (want_debit, want_credit) = sides(lines)?;
                if i128::from(debit) != want_debit || i128::from(credit) != want_credit {
                    return Err(format!("the call's entries ({} debit, {} credit) are not the approved lines ({} debit, {} credit)", money(&totals.currency, debit), money(&totals.currency, credit), money(&totals.currency, want_debit as i64), money(&totals.currency, want_credit as i64)));
                }
            } else {
                let Some(found) = bigcapital_data_amounts(argv, digits) else {
                    return Err(format!("`{}` names its lines inline in `--data` (JSON, not a file) with an amount, to be checked against the approval", need.op));
                };
                // Every amount it states, so no decoy total hides other lines.
                for got in found {
                    if Some(got) != totals.subtotal && Some(got) != approved {
                        return differs("amount", got, approved);
                    }
                }
            }
        }
        Call::Remote(args) if need.integration == XERO => {
            let mut currencies = Vec::new();
            values_under(args, &["currencycode"], &mut currencies, 0);
            if let Some(code) = currencies.iter().filter_map(|v| v.as_str()).find(|c| !c.trim().eq_ignore_ascii_case(totals.currency.trim())) {
                return Err(format!("the call's currency `{}` is not the approved `{}`", code.trim(), totals.currency.trim()));
            }
            let sum = |keys: &[&str]| -> Result<Option<i64>, String> {
                let mut found = Vec::new();
                values_under(args, keys, &mut found, 0);
                let minors: Vec<i64> = found.iter().filter_map(|v| minor_of(v, digits)).collect();
                if minors.is_empty() { Ok(None) } else { sum_of(minors).map(Some) }
            };
            let mut measured = false;
            if need.journal {
                // Wherever its lines are: what the server calls them is its own.
                let mut found = Vec::new();
                values_under(args, &["lineamount"], &mut found, 0);
                let amounts: Vec<i64> = found.iter().map(|v| minor_of(v, digits)).collect::<Option<_>>().ok_or("a journal line's `LineAmount` is not a number, so it cannot be checked against the approval")?;
                if !amounts.is_empty() {
                    let debit = sum_of(amounts.iter().copied().filter(|a| *a > 0))?;
                    let credit = sum_of(amounts.iter().filter(|a| **a < 0).map(|a| a.saturating_neg()))?;
                    let (want_debit, want_credit) = sides(lines)?;
                    if i128::from(debit) != want_debit || i128::from(credit) != want_credit {
                        return Err(format!("the call's journal lines ({} debit, {} credit) are not the approved lines", money(&totals.currency, debit), money(&totals.currency, credit)));
                    }
                    measured = true;
                }
            } else {
                // Every measure the call states is checked, so no decoy total
                // hides line items that move more.
                let (total, amount, line_amounts, unit_lines) = (sum(&["total"])?, sum(&["amount"])?, sum(&["lineamount"])?, lines_sum(args, digits)?);
                if total.is_some() || amount.is_some() || line_amounts.is_some() || unit_lines.is_some() {
                    if let Some(total) = total {
                        differs("total", total, approved)?;
                    }
                    if let Some(amount) = amount {
                        differs("amount", amount, approved)?;
                    }
                    // Inclusive line amounts carry the tax: the total; else the subtotal.
                    let mut kinds = Vec::new();
                    values_under(args, &["lineamounttypes"], &mut kinds, 0);
                    let inclusive = kinds.iter().filter_map(|v| v.as_str()).any(|k| k.eq_ignore_ascii_case("inclusive"));
                    let want = if inclusive { approved } else { totals.subtotal.or(approved) };
                    if let Some(lined) = line_amounts {
                        differs("line amounts", lined, want)?;
                    }
                    if let Some(lined) = unit_lines {
                        differs("line items (quantity × unit amount)", lined, want)?;
                    }
                    measured = true;
                }
            }
            // No amount: a new money record is refused, and so is a payment or an
            // allocation. Whatever it comes to, each record it acts on is one the
            // approval names.
            let name = folded(&need.op);
            if !measured && need.journal && name.starts_with("create") {
                return Err(format!("`{}` names no `LineAmount` to check against the approval's lines", need.op));
            }
            if !measured && ((name.starts_with("create") && XERO_MONEY.iter().any(|m| name.contains(m))) || xero_settles(&need.op)) {
                return Err(format!("`{}` names no amount (`Total`, `Amount`, `LineAmount` or `Quantity` × `UnitAmount`) to check against the approval", need.op));
            }
            xero_records_named(need, args, &format!("{action} {said}"))?;
        }
        _ => {}
    }
    Ok(())
}

/// Every recipient email a DocuSign call names, lowercase.
fn call_emails(args: &Value) -> Vec<String> {
    let mut found = Vec::new();
    values_under(args, &EMAIL_KEYS, &mut found, 0);
    let mut out: Vec<String> = found.iter().filter_map(|v| v.as_str()).map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty()).collect();
    out.sort();
    out.dedup();
    out
}

/// Whether an approval names every envelope a call takes back, by its id: none
/// it takes back is one the member was not asked about.
fn envelope_named(args: &Value, need: &Need, said: &str) -> Result<(), String> {
    let mut found = Vec::new();
    values_under(args, &["envelopeid", "envelopeids"], &mut found, 0);
    let ids: Vec<&Value> = found.into_iter().flat_map(|v| v.as_array().map_or_else(|| vec![v], |all| all.iter().collect())).collect();
    if ids.is_empty() && folded(&need.op).contains("envelope") {
        return Err(format!("`{}` names no envelope (`envelopeId`) to check against the approval", need.op));
    }
    match ids.iter().find(|id| !id.as_str().is_some_and(|id| names_id(said, id))) {
        Some(id) => Err(format!("it does not name the envelope `{}` in its `target` or `facts`", cut(id.as_str().unwrap_or("(not text)"), 80))),
        None => Ok(()),
    }
}

/// Whether an approval's part says what this held call does: the same
/// integration, the profile it runs as (when the approval names one), the
/// category, the operation, and the facts its category needs, held to the
/// call's own amount, currency and recipients. `Err` says what does not fit.
pub fn approval_fits(spec: &PartSpec, need: &Need, profile: Option<&IntegrationProfileId>, call: &Call<'_>) -> Result<(), String> {
    let PartSpec::PreflightApproval { action, target, category, integration_id, profile_id, facts, deliverables, signers, line_items, totals, .. } = spec else {
        return Err("not a pre-flight approval".into());
    };
    let named = integration_id.as_deref().map(|id| id.trim().to_ascii_lowercase());
    let named = named.as_deref().map(|id| id.strip_prefix("dev.pill.").unwrap_or(id));
    if named != Some(need.integration) {
        return Err(format!("its `integration_id` is not `{}`", need.integration));
    }
    if let Some(approved) = profile_id {
        if profile != Some(approved) {
            return Err("it approves another profile".into());
        }
    }
    if *category != need.category {
        let want = match need.category {
            PreflightKind::Signature => "signature",
            _ => "finance",
        };
        return Err(format!("its `category` is not `{want}`"));
    }
    if let Some(hosted) = &need.hosted {
        return hosted::fits(spec, need, hosted, call);
    }
    if let Call::Remote(args) = call {
        if too_deep(args) {
            return Err(format!("the call nests deeper than {DEPTH_MOST} levels, more than Pill checks"));
        }
    }
    if let Some(why) = &need.refused {
        return Err(why.clone());
    }
    let said = std::iter::once(target.clone()).chain(facts.iter().flat_map(|f| [f.label.clone(), f.value.clone()])).collect::<Vec<_>>().join(" ");
    if let Some(says) = &need.says {
        let facts: Vec<&str> = facts.iter().flat_map(|f| [f.label.as_str(), f.value.as_str()]).collect();
        says.fits(&need.op, action, target, &facts)?;
    }
    match need.category {
        PreflightKind::Signature => {
            if need.dispatch && deliverables.is_empty() {
                return Err("it pins no Deliverable to sign (`deliverables`)".into());
            }
            if need.signers && signers.iter().all(|s| s.name.trim().is_empty()) {
                return Err("it names no signer (`signers`)".into());
            }
            if let Call::Remote(args) = call {
                if need.effect == Effect::Cancelled {
                    envelope_named(args, need, &format!("{action} {said}"))?;
                }
                let approved: Vec<String> = signers.iter().filter_map(|s| s.email.as_deref()).map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty()).collect();
                let emails = call_emails(args);
                if let Some(stranger) = emails.iter().find(|e| !approved.contains(e)) {
                    return Err(format!("it does not approve sending to {stranger}"));
                }
                if need.dispatch && !emails.is_empty() {
                    let mut want = approved.clone();
                    want.sort();
                    want.dedup();
                    if want != emails {
                        return Err(format!("the call sends to {} recipients and the approval names {} signers by email", emails.len(), want.len()));
                    }
                }
            }
        }
        _ => {
            let Some(totals) = totals.as_ref().filter(|t| !t.currency.trim().is_empty()) else {
                return Err("its `totals` name no `currency`".into());
            };
            let journal_lines = line_items.iter().any(|l| l.debit.is_some() || l.credit.is_some());
            if journal_lines && !need.journal {
                return Err(format!("it approves a journal entry, not `{}`", need.op));
            }
            balance_check(line_items, Some(totals), need.journal)?;
            amount_fits(call, need, line_items, totals, action, &said)?;
        }
    }
    Ok(())
}

/// The profile a hosted server's sign-in is kept under
/// (`crate::remote_mcp::token_key`: `…:<integration>:<profile or default>`).
pub fn profile_of_token_key(token_key: &str) -> Option<IntegrationProfileId> {
    token_key.rsplit(':').next().and_then(|last| last.parse().ok())
}

/// What a held call is refused with when no approval fits: how to raise one.
pub fn refusal(need: &Need, why: &str) -> String {
    if let Some(never) = &need.refused {
        return format!("{} `{}` was not run, and no approval lets it through: {never}.", need.integration, need.op);
    }
    let ways = need.says.as_ref().map(|says| says.ways(&need.op)).unwrap_or_default();
    let fields = match (&need.hosted, need.category) {
        (Some(hosted), _) => match hosted::asked_for(need, hosted) {
            Some(fields) => fields,
            None => return hosted::never(need).unwrap_or_else(|| why.to_owned()),
        },
        (None, PreflightKind::Signature) if need.effect == Effect::Cancelled => format!("`category: \"signature\"`, `integration_id: \"docusign\"`, an `action` that begins with {ways}, and the id of what it takes back in `target` or `facts`"),
        (None, PreflightKind::Signature) => format!("`category: \"signature\"`, `integration_id: \"docusign\"`, an `action` that begins with {ways}, the PDF Deliverable in `deliverables` and each signer in order with their email in `signers`"),
        _ => {
            let records = if need.integration == XERO { ", the id of every existing record the call acts on, and any id, number or code it gives one it makes, in `target` or `facts`" } else { "" };
            format!("`category: \"finance\"`, the `integration_id`, an `action` that begins with {ways}{records}, `line_items` and `totals` with a `currency` and the exact amount the call moves (a journal's `debit`/`credit` lines balanced)")
        }
    };
    format!(
        "{} `{}` changes something outside Pill and needs the member's yes first ({why}): raise an Inbox Ask with a `preflight_approval` part ({fields}, plus `target` and `undo`), wait for the yes, then call again. Each yes is good for one call, even one that failed or timed out; reads, `--dry-run` and drafts need none.",
        need.integration, need.op
    )
}

/// A yes the gate found and the record took as used: what its outward
/// action is brought up to date with once the call is answered.
#[derive(Clone, Debug)]
pub struct Claimed {
    pub ask: AskId,
    pub part: String,
    pub need: Need,
    pub thread: ThreadId,
    pub project: Option<ProjectId>,
    pub profile: Option<IntegrationProfileId>,
    pub spec: PartSpec,
    pub outward_action_id: Option<OutwardActionId>,
    /// The call it was spent on: a hosted server's arguments, or a
    /// program's words as a list.
    pub call: Value,
}

impl Claimed {
    /// The Deliverables an envelope pins.
    pub fn deliverables(&self) -> Vec<pill_proto::DeliverableId> {
        match &self.spec {
            PartSpec::PreflightApproval { deliverables, .. } => deliverables.iter().map(|d| d.deliverable.clone()).collect(),
            _ => Vec::new(),
        }
    }

    pub fn signers(&self) -> Vec<pill_proto::PreflightSigner> {
        match &self.spec {
            PartSpec::PreflightApproval { signers, .. } => signers.clone(),
            _ => Vec::new(),
        }
    }

    /// The envelope the call itself named (`envelopeId`), for a send of a
    /// draft whose answer leaves it out.
    pub fn called_envelope(&self) -> Option<String> {
        let mut found = Vec::new();
        values_under(&self.call, &["envelopeid"], &mut found, 0);
        found.iter().filter_map(|v| v.as_str()).map(str::trim).find(|s| !s.is_empty() && s.len() <= 120).map(str::to_owned)
    }
}

/// Whether a part is a member's yes to a pre-flight on an answered ask of
/// the thread, active and not lapsed; `used` as asked.
fn yes_part(ask: &Ask, part: &pill_proto::Part, thread: &ThreadId, used: bool) -> bool {
    ask.thread.as_ref() == Some(thread)
        && ask.state == AskState::Answered
        && ask.withdrawn.is_none()
        && matches!(part.spec, PartSpec::PreflightApproval { .. })
        && ask.part_is_active(&part.id)
        && part.answer.as_ref().is_some_and(|given| matches!(given.value, AnswerValue::Yes) && given.by.is_some() && given.used.is_some() == used && given.lapsed.is_none())
}

/// The approvals on a thread's asks a held call could use, newest first:
/// answered yes by a member, unused, not lapsed, on an active part.
pub fn candidates<'a>(asks: &'a [Ask], thread: &ThreadId) -> Vec<(&'a Ask, &'a pill_proto::Part)> {
    let mut found: Vec<(&Ask, &pill_proto::Part)> = asks.iter().flat_map(|ask| ask.parts.iter().map(move |part| (ask, part))).filter(|(ask, part)| yes_part(ask, part, thread, false)).collect();
    found.sort_by(|a, b| b.0.raised.at.cmp(&a.0.raised.at).then_with(|| b.0.id.as_str().cmp(a.0.id.as_str())));
    found
}

/// Whether each Deliverable an approval pins is as it was when the member was
/// last asked (the ask raised, or this part of it rewritten): one renamed since
/// may have opened as something else than the plain text it is now. A
/// pre-flight is always there from the ask's raise: the record lets no update
/// append one, or write one again (`ask.update`), so `created_rev` is when it
/// was asked and an ask's later parts never move it.
fn pins_unmoved(ask: &Ask, part: &pill_proto::Part, need: &Need) -> Result<(), String> {
    let (Some(hosted), PartSpec::PreflightApproval { deliverables, .. }) = (&need.hosted, &part.spec) else { return Ok(()) };
    let asked = part.updated_rev.max(ask.created_rev);
    let moved = |d: &pill_proto::PreflightDeliverable| d.revision.clone().and_then(|revision| hosted.pinned_deliverables.get(&(d.deliverable.clone(), revision))).is_some_and(|pinned| pinned.as_ref().is_ok_and(|pinned| pinned.changed > asked));
    if deliverables.iter().any(moved) {
        return Err("its Deliverable was renamed or changed after the member was asked: ask again, with the revision there is now".into());
    }
    Ok(())
}

/// The newest approval that fits this very call, or why none does.
pub fn pick<'a>(asks: &'a [Ask], thread: &ThreadId, need: &Need, profile: Option<&IntegrationProfileId>, call: &Call<'_>) -> Result<(&'a Ask, &'a pill_proto::Part), String> {
    let same = |part: &pill_proto::Part| matches!(&part.spec, PartSpec::PreflightApproval { integration_id: Some(id), .. } if id.trim().to_ascii_lowercase().trim_start_matches("dev.pill.") == need.integration);
    // The nearest miss: the newest approval of this very integration, else
    // the newest of any.
    let mut nearest: Option<(bool, String)> = None;
    for (ask, part) in candidates(asks, thread) {
        match approval_fits(&part.spec, need, profile, call).and_then(|()| pins_unmoved(ask, part, need)) {
            Ok(()) => return Ok((ask, part)),
            Err(why) => {
                let ours = same(part);
                if nearest.as_ref().is_none_or(|(theirs, _)| ours && !theirs) {
                    nearest = Some((ours, format!("the newest approval does not fit this call: {why}")));
                }
            }
        }
    }
    let nearest = nearest.map(|(_, why)| why);
    if let Some(why) = nearest {
        return Err(why);
    }
    // One of this integration's yeses already spent (a call before, even
    // one that failed or timed out): a new one is needed.
    let spent = asks.iter().any(|ask| ask.parts.iter().any(|part| yes_part(ask, part, thread, true) && same(part)));
    Err(if spent { "its approval was already used by an earlier call (each yes covers one call, even one that failed or timed out): raise a new one".into() } else { "no unused approval on this thread".into() })
}

/// A fresh, never-repeated part of a command id: the record answers the
/// same id again with its first result, so a claim's id is never reused.
fn nonce() -> String {
    let mut bytes = [0u8; 12];
    if getrandom::fill(&mut bytes).is_err() {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
        return format!("{now:x}");
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The gate itself: the newest approval that fits this very call is
/// claimed (told to the record as used, before anything is sent) and
/// handed back; none, or one the record will not let be used, refuses the
/// call (fail closed) with how to ask.
pub async fn claim(record: &Record, thread: &ThreadId, need: Need, profile: Option<&IntegrationProfileId>, call: Call<'_>) -> Result<Claimed, String> {
    if need.refused.is_some() {
        return Err(refusal(&need, ""));
    }
    let id = thread.clone();
    let asks = record.read(move |store| store.all_asks_of_thread(&id)).await.map_err(|err| refusal(&need, &format!("the approvals could not be read: {err}")))?;
    let (ask, part) = pick(&asks, thread, &need, profile, &call).map_err(|why| refusal(&need, &why))?;
    let (ask_id, part_id) = (ask.id.clone(), part.id.clone());
    let used = Command::HubAnswerUsed(AnswerUse { ask: ask_id.clone(), part: part_id.clone(), draft: None, spend: None, last_message: None, unapplied: None });
    match record.hub(format!("preflight-used:{ask_id}:{part_id}:{}", nonce()), used).await.map(|applied| applied.output) {
        Ok(Output::AnswerUsed) => {}
        Ok(Output::AnswerNotUsed { reason, .. }) => return Err(refusal(&need, &format!("the approval could not be used: {reason}"))),
        Ok(_) => return Err(refusal(&need, "the approval could not be used")),
        Err(rejected) => return Err(refusal(&need, &format!("the approval could not be used: {rejected:?}"))),
    }
    let outward_action_id = match &part.spec {
        PartSpec::PreflightApproval { outward_action_id, .. } => outward_action_id.clone(),
        _ => None,
    };
    Ok(Claimed { ask: ask_id, part: part_id, need, thread: thread.clone(), project: ask.project.clone(), profile: profile.cloned(), spec: part.spec.clone(), outward_action_id, call: call.to_value() })
}

/// How a held call ended, as its outward action says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// The provider did it.
    Done,
    /// The provider answered that it did not (an error answer, a failed run).
    Failed,
    /// The provider holds it until a person approves it there: nothing has
    /// moved, and calling again after that needs a new yes.
    Waiting,
    /// The provider took it and has not finished it (a refund still
    /// `pending`): nothing to retry, and not done yet.
    Pending,
    /// It never reached the provider (refused before it was sent, signed
    /// out, the machine refused it).
    NotSent,
    /// Its session with the server ended before it was sent: not sent, and
    /// a retry needs a new yes.
    SessionGone,
    /// It may have reached the provider (a timeout, a transport failure
    /// after it left, no answer): checked at the provider before any retry.
    Unknown,
}

/// How a call the provider answered with an error ended: a timeout or an
/// upstream outage may follow a request that went through (unknown, kept
/// open); any other error is not completed.
pub fn failure_ended(said: &str) -> Ended {
    let said = said.to_lowercase();
    const MAYBE: [&str; 9] = ["timeout", "timed out", "time out", "deadline", "etimedout", "econnreset", "gateway", "temporarily unavailable", "try again"];
    // A status code as a word of its own, never digits inside an id or amount.
    let status = tokens(&said).iter().any(|w| matches!(w.as_str(), "502" | "503" | "504"));
    if status || MAYBE.iter().any(|m| said.contains(m)) {
        Ended::Unknown
    } else {
        Ended::Failed
    }
}

/// A claimed call's outward action, always brought up to date however the
/// call ends: [`Guard::finish`] with its answer, or (dropped on any other
/// way out, a timeout's included) with what [`Guard::ends`] last said,
/// `Unknown` by default.
pub struct Guard {
    record: Record,
    claimed: Option<Claimed>,
    ended: Ended,
}

impl Guard {
    pub fn new(record: &Record, claimed: Claimed) -> Guard {
        Guard { record: record.clone(), claimed: Some(claimed), ended: Ended::Unknown }
    }

    pub fn claimed(&self) -> Option<&Claimed> {
        self.claimed.as_ref()
    }

    /// How the call ends if the guard is dropped from here on.
    pub fn ends(&mut self, ended: Ended) {
        self.ended = ended;
    }

    /// The call answered: its outward action brought up to date now.
    pub async fn finish(mut self, extracted: &Extracted, ended: Ended) -> Option<OutwardActionId> {
        let claimed = self.claimed.take()?;
        enrich(&self.record, &claimed, extracted, ended).await
    }
}

/// What a guarded call is refused with before it left the hub (`said`),
/// handed on with its outward action to say it was not sent.
pub fn refused_unsent<T>(guard: &mut Option<Guard>, said: T) -> T {
    mark(guard, Ended::NotSent);
    said
}

/// How a guarded call ends if dropped from here on (none: nothing guarded).
pub fn mark(guard: &mut Option<Guard>, ended: Ended) {
    if let Some(guard) = guard.as_mut() {
        guard.ends(ended);
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        let Some(claimed) = self.claimed.take() else { return };
        let (record, ended) = (self.record.clone(), self.ended);
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => {
                runtime.spawn(async move {
                    enrich(&record, &claimed, &Extracted::default(), ended).await;
                });
            }
            Err(_) => eprintln!("pill-hub: a pre-flight's outward action was left as recorded: ask={} (no runtime)", claimed.ask),
        }
    }
}

// ------------------------------------------------------------- after the call

/// What a provider's answer said, as the outward action keeps it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Extracted {
    /// Provider ids, first seen first, at most [`pill_proto::OUTWARD_REFERENCES_MOST`].
    pub ids: Vec<String>,
    /// A DocuSign envelope's id.
    pub envelope_id: Option<String>,
    /// The status the provider said (`sent`, `AUTHORISED`, `succeeded`).
    pub status: Option<String>,
}

/// The keys whose values are provider ids.
const ID_KEYS: [&str; 16] = [
    "envelopeid",
    "invoiceid",
    "manualjournalid",
    "paymentid",
    "creditnoteid",
    "banktransactionid",
    "quoteid",
    "purchaseorderid",
    "invoicenumber",
    "creditnotenumber",
    "journalnumber",
    "invoiceno",
    "billnumber",
    "billno",
    "referenceno",
    "id",
];

/// The id prefixes Stripe's objects carry.
const STRIPE_PREFIXES: [&str; 10] = ["re_", "in_", "ch_", "pi_", "cn_", "po_", "tr_", "ii_", "sub_", "pyr_"];

/// Ids, an envelope's id and a status out of a provider's answer: its JSON
/// walked (an MCP result's text parsed again where it is JSON), and Stripe
/// ids picked out of plain text too.
pub fn extract(text: &str) -> Extracted {
    let mut out = Extracted::default();
    let mut seen = std::collections::HashSet::new();
    fn walk(value: &Value, out: &mut Extracted, seen: &mut std::collections::HashSet<String>, depth: usize) {
        if depth > 12 {
            return;
        }
        match value {
            Value::Object(map) => {
                for (key, v) in map {
                    let k = folded(key);
                    if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 120) {
                        if k == "envelopeid" && out.envelope_id.is_none() {
                            out.envelope_id = Some(s.to_owned());
                        }
                        if (k == "status" || k == "envelopestatus") && out.status.is_none() {
                            out.status = Some(s.to_owned());
                        }
                        // A bare `id` only where it is a provider's own (a
                        // Stripe object's, a number-like ledger id).
                        let keep = if k == "id" { STRIPE_PREFIXES.iter().any(|p| s.starts_with(p)) || s.chars().all(|c| c.is_ascii_digit()) } else { ID_KEYS.contains(&k.as_str()) };
                        if keep && seen.insert(s.to_owned()) {
                            out.ids.push(s.to_owned());
                        }
                    } else if let Some(n) = v.as_u64().filter(|_| k == "id" || ID_KEYS.contains(&k.as_str())) {
                        let s = n.to_string();
                        if seen.insert(s.clone()) {
                            out.ids.push(s);
                        }
                    }
                    if let Some(inner) = v.as_str().filter(|s| s.trim_start().starts_with(['{', '['])).and_then(|s| serde_json::from_str::<Value>(s).ok()) {
                        walk(&inner, out, seen, depth + 1);
                    } else {
                        walk(v, out, seen, depth + 1);
                    }
                }
            }
            Value::Array(items) => items.iter().for_each(|item| walk(item, out, seen, depth + 1)),
            _ => {}
        }
    }
    match serde_json::from_str::<Value>(text.trim()) {
        Ok(value) => walk(&value, &mut out, &mut seen, 0),
        Err(_) => {
            // JSON somewhere in the text (a CLI's output after a line of its own).
            if let Some(start) = text.find(['{', '[']) {
                if let Ok(value) = serde_json::from_str::<Value>(&text[start..]) {
                    walk(&value, &mut out, &mut seen, 0);
                }
            }
        }
    }
    for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
        if STRIPE_PREFIXES.iter().any(|p| word.starts_with(p) && word.len() >= p.len() + 8) && seen.insert(word.to_owned()) {
            out.ids.push(word.to_owned());
        }
    }
    out.ids.truncate(pill_proto::OUTWARD_REFERENCES_MOST);
    out
}

/// [`extract`] for the call that was held: a server in [`hosted`] also gives
/// its records under a bare `id`, and the records the call named stand in
/// where its answer names none.
pub fn extract_for(need: &Need, text: &str) -> Extracted {
    hosted::with_ids(extract(text), need, text)
}

/// How a held call the provider answered ended.
pub fn answered(need: &Need, text: &str, failed: bool) -> Ended {
    if need.integration == STRIPE && need.hosted.is_some() {
        hosted::stripe_ended(need, text, failed)
    } else if failed {
        failure_ended(text)
    } else {
        Ended::Done
    }
}

/// The text of a hosted server's answer: its result whole (its content's
/// texts are parsed again by [`extract`]), and whether it failed.
pub fn mcp_answer_text(answer: &Value) -> (String, bool) {
    let failed = answer.get("error").is_some() || answer.pointer("/result/isError").and_then(Value::as_bool).unwrap_or(false);
    let result = answer.get("result").cloned().unwrap_or(Value::Null);
    (result.to_string(), failed)
}

fn cut(text: &str, most: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    line.chars().take(most).collect::<String>().trim_end().to_owned()
}

/// An amount in minor units said as a decimal (`USD 1250.00`, `JPY 4900`).
pub fn money(currency: &str, minor: i64) -> String {
    let code = currency.trim().to_ascii_uppercase();
    format!("{code} {}", pill_proto::currency::minor_decimal(minor, &code))
}

/// The provider as a person names it.
fn provider_word(integration: &str) -> &'static str {
    match integration {
        DOCUSIGN => "DocuSign",
        XERO => "Xero",
        STRIPE => "Stripe",
        BIGCAPITAL => "Bigcapital",
        PANDADOC => "PandaDoc",
        PAYPAL => "PayPal",
        MERCURY => "Mercury",
        RAMP => "Ramp",
        BREX => "Brex",
        _ => "the provider",
    }
}

/// The outward action's fields after the call: references (provider ids,
/// the amount), counterparty, and how it ended.
pub fn outward_update(claimed: &Claimed, extracted: &Extracted, ended: Ended) -> OutwardRecord {
    let (action, target, signers, totals) = match &claimed.spec {
        PartSpec::PreflightApproval { action, target, signers, totals, .. } => (action.clone(), target.clone(), signers.clone(), totals.clone()),
        _ => (String::new(), String::new(), Vec::new(), None),
    };
    let mut references: Vec<String> = Vec::new();
    references.push(cut(&format!("{} {}", claimed.need.integration, claimed.need.op), pill_proto::OUTWARD_REFERENCE_MOST));
    for id in &extracted.ids {
        references.push(cut(id, pill_proto::OUTWARD_REFERENCE_MOST));
    }
    if let Some(t) = &totals {
        if let Some(amount) = t.total.or(t.debit_total).or(t.subtotal) {
            references.push(money(&t.currency, amount));
        }
    }
    if let Some(status) = &extracted.status {
        references.push(cut(&format!("status {status}"), pill_proto::OUTWARD_REFERENCE_MOST));
    }
    references.retain(|r| !r.is_empty());
    references.dedup();
    references.truncate(pill_proto::OUTWARD_REFERENCES_MOST);
    let named: Vec<String> = signers.iter().map(|s| s.name.trim().to_owned()).filter(|n| !n.is_empty()).collect();
    let counterparty = if claimed.need.category == PreflightKind::Signature && !named.is_empty() { named.join(", ") } else if !target.trim().is_empty() { target.clone() } else { claimed.need.integration.to_owned() };
    let what = if action.trim().is_empty() { format!("{} {}", claimed.need.integration, claimed.need.op) } else { action };
    let provider = provider_word(claimed.need.integration);
    let (summary, status) = match ended {
        Ended::Done => (what, claimed.need.effect.status()),
        Ended::Failed => (format!("Not completed: {what}"), OutwardActionStatus::Cancelled),
        Ended::Waiting => (format!("Waiting for approval in {provider}: {what}"), OutwardActionStatus::Open),
        Ended::Pending => (format!("Accepted by {provider}, not finished there yet: {what}"), OutwardActionStatus::Open),
        Ended::NotSent => (format!("Not sent: {what}"), OutwardActionStatus::Cancelled),
        Ended::SessionGone => (format!("Not sent, its session ended (a retry needs a new yes): {what}"), OutwardActionStatus::Cancelled),
        Ended::Unknown => (format!("Outcome unknown, check {provider} before retrying: {what}"), OutwardActionStatus::Open),
    };
    OutwardRecord {
        id: claimed.outward_action_id.clone(),
        project: if claimed.outward_action_id.is_some() { None } else { claimed.project.clone() },
        kind: if claimed.outward_action_id.is_some() { None } else { Some(if claimed.need.category == PreflightKind::Signature { "signature" } else { "payment" }.to_owned()) },
        counterparty: Some(cut(&counterparty, pill_proto::OUTWARD_COUNTERPARTY_MOST)),
        references: Some(references),
        summary: Some(cut(&summary, pill_proto::OUTWARD_SUMMARY_MOST)),
        status: Some(status),
        item: None,
        thread_settles_draft: false,
    }
}

/// The outward action brought up to date (or recorded) after the call:
/// its id, where the record kept one.
pub async fn enrich(record: &Record, claimed: &Claimed, extracted: &Extracted, ended: Ended) -> Option<OutwardActionId> {
    let update = outward_update(claimed, extracted, ended);
    let id = format!("preflight-outward:{}:{}:{}", claimed.ask, claimed.part, nonce());
    match record.hub(id, Command::OutwardRecord(update)).await.map(|applied| applied.output) {
        Ok(Output::OutwardAction { id, .. }) => Some(id),
        Ok(_) => claimed.outward_action_id.clone(),
        Err(rejected) => {
            eprintln!("pill-hub: a pre-flight's outward action could not be brought up to date: ask={} {rejected:?}", claimed.ask);
            claimed.outward_action_id.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::says::nouns_of;
    use super::*;
    use serde_json::json;

    fn argv(words: &str) -> Vec<String> {
        words.split_whitespace().map(str::to_owned).collect()
    }

    fn held(gate: &Gate) -> &Need {
        match gate {
            Gate::Held(need) => need,
            Gate::Pass => panic!("passed"),
        }
    }

    fn stripe(words: &str) -> Gate {
        classify_stripe(&argv(words))
    }

    #[test]
    fn docusign_holds_all_but_reads_and_verified_drafts() {
        for tool in ["createEnvelope", "create_envelope", "createEnvelopeWithDocuments", "create_envelope_with_documents", "createEnvelopeFromTemplate"] {
            let need = held(&classify_docusign(tool, &json!({ "status": "sent" }))).clone();
            assert!(need.dispatch && need.signers && need.track_envelope && need.effect == Effect::Open, "{tool}");
            assert!(matches!(classify_docusign(tool, &json!({})), Gate::Held(_)), "{tool}: no status, held");
            assert_eq!(classify_docusign(tool, &json!({ "status": "Created" })), Gate::Pass, "{tool}");
            assert_eq!(classify_docusign(tool, &json!({ "envelopeDefinition": { "status": "created" } })), Gate::Pass, "{tool}");
            // A draft on top and a send anywhere inside: held.
            assert!(matches!(classify_docusign(tool, &json!({ "status": "created", "body": { "envelopeDefinition": { "status": "sent" } } })), Gate::Held(_)), "{tool}");
        }
        assert_eq!(held(&classify_docusign("updateEnvelope", &json!({ "envelopeId": "e", "status": "voided" }))).effect, Effect::Cancelled);
        assert!(held(&classify_docusign("update_envelope", &json!({ "status": "sent" }))).track_envelope);
        // Sent or taken back, never both: no yes covers it, and none is asked for.
        for (tool, args) in [("updateEnvelope", json!({ "envelopeId": "e", "status": "sent", "x": { "status": "voided" } })), ("voidEnvelope", json!({ "envelopeId": "e", "status": "sent" }))] {
            let need = held(&classify_docusign(tool, &args)).clone();
            assert!(need.refused.is_some() && !need.dispatch, "{tool}");
            let mut yes = approval("docusign", PreflightKind::Signature, "Void envelope e");
            if let PartSpec::PreflightApproval { target, .. } = &mut yes {
                *target = "e".into();
            }
            assert!(approval_fits(&yes, &need, None, &Call::Remote(&args)).unwrap_err().contains("one call per status"), "{tool}");
            assert!(refusal(&need, "").contains("no approval lets it through"), "{tool}");
        }
        // A correction with no status, workflows and CLM steps: held now.
        for tool in ["updateEnvelope", "triggerWorkflow", "startClmWorkflow", "completeClmTask", "installDVApps", "generateAccessToken"] {
            assert!(matches!(classify_docusign(tool, &json!({ "emailSubject": "x" })), Gate::Held(_)), "{tool}");
        }
        for tool in ["sendReminder", "resendEnvelope"] {
            assert_eq!(held(&classify_docusign(tool, &json!({}))).says, Some(Says::reminder()), "{tool}");
        }
        assert!(held(&classify_docusign("updateEnvelopeRecipients", &json!({}))).signers);
        for tool in ["getEnvelope", "getEnvelopes", "listRecipients", "getTemplates", "resolveEnvelopeSendMethod", "getAgreementFilterSkill", "searchAgreements", "findTemplates"] {
            assert_eq!(classify_docusign(tool, &json!({})), Gate::Pass, "{tool}");
        }
        assert_eq!(classify_remote("better-stack", "createEnvelope", &json!({})), Gate::Pass);
    }

    #[test]
    fn xero_holds_every_write_but_verified_drafts() {
        for tool in ["create_invoice", "update_invoice", "create_credit_note", "create_quote", "create_purchase_order", "update_bank_transaction", "createInvoice", "create-invoice"] {
            assert!(matches!(classify_xero(tool, &json!({ "status": "AUTHORISED" })), Gate::Held(_)), "{tool}");
            assert!(matches!(classify_xero(tool, &json!({})), Gate::Held(_)), "{tool}");
            assert_eq!(classify_xero(tool, &json!({ "status": "DRAFT" })), Gate::Pass, "{tool}");
            assert_eq!(classify_xero(tool, &json!({ "Invoices": [{ "Status": "DRAFT" }, { "Status": "draft" }] })), Gate::Pass, "{tool}");
            // One record of a batch says no status: held.
            assert!(matches!(classify_xero(tool, &json!({ "Invoices": [{ "Status": "DRAFT" }, { "Contact": { "Name": "Acme" } }] })), Gate::Held(_)), "{tool}");
            // A party's status is not the record's.
            assert!(matches!(classify_xero(tool, &json!({ "Contact": { "Status": "DRAFT" } })), Gate::Held(_)), "{tool}");
            // A live status anywhere: held.
            assert!(matches!(classify_xero(tool, &json!({ "Status": "DRAFT", "Payments": [{ "Status": "AUTHORISED" }] })), Gate::Held(_)), "{tool}");
        }
        for tool in ["authorise_invoice", "void_invoice", "create_payment", "create_bank_transaction", "email_invoice", "delete_payment", "create_bank_transfer", "create_batch_payment", "create_contact"] {
            assert!(matches!(classify_xero(tool, &json!({ "status": "DRAFT" })), Gate::Held(_)), "{tool}: held");
        }
        assert_eq!(held(&classify_xero("void_invoice", &json!({}))).effect, Effect::Cancelled);
        let journal = held(&classify_xero("create_manual_journal", &json!({ "status": "POSTED" }))).clone();
        assert!(journal.journal && journal.says.is_some());
        for tool in ["list_invoices", "get_connected_tenants", "list_profit_and_loss", "search_contacts", "find_items", "getInvoice"] {
            assert_eq!(classify_xero(tool, &json!({})), Gate::Pass, "{tool}");
        }
    }

    /// Every write of the CLI's, and what may be one: held, and no approval's.
    #[test]
    fn stripes_cli_only_reads() {
        for words in [
            "refunds create --charge ch_123",
            "refunds cancel re_1",
            "invoices void in_1",
            "invoiceitems delete ii_1",
            "payment-intents confirm pi_1",
            "payment_intents increment_authorization pi_1",
            "subscriptions create --customer cus_1",
            "subscriptions update sub_1",
            "subscriptions resume sub_1",
            "topups create --amount 100",
            "disputes close dp_1",
            "quotes finalize_quote qt_1",
            "quotes accept qt_1",
            "treasury outbound_payments create --amount 100",
            "treasury outbound_transfers create --amount 100",
            "--live refunds create --charge ch_1",
            "--project-name acme refunds create",
            "post /v1/refunds -d charge=ch_1",
            "post /v1/invoices/in_1/void",
            "delete /v1/subscriptions/sub_1",
            "post /v1/topups",
            "post /v1/treasury/outbound_payments",
            "post /v1/disputes/dp_1/close",
            "post /v1/customers/cus_1/balance_transactions",
            "post /v1/application_fees/fee_1/refunds",
            "post /v1/quotes/qt_1/accept",
            "post -d charge=ch_1 /v1/refunds",
            "post -e data /v1/refunds",
            "post -i key1 /v1/refunds",
            "post --stripe-version 2024-06-20 /v1/refunds",
            "post --stripe-context ctx /v1/refunds",
            "refunds create --charge ch_1 -i --help",
            "refunds create --charge ch_1 --help=0",
            "refunds create --charge ch_1 --help=f",
            "-i k refunds create --charge ch_1",
            "--unknown-flag v refunds create",
            "refunds --charge ch_1 create",
            "post /v1/refunds#x",
            "post //v1/refunds",
            "post /v1/../v1/refunds",
            "post /v1/./refunds?expand=x",
            "post /v1/%72efunds",
            "post /V1/Refunds",
            "post https://api.stripe.com/v1/refunds",
            "post /payouts -d amount=5",
            "post payouts -d amount=5",
            "post /charges/ch_1/refunds",
            "post pi_123 -d amount=5",
            "delete sub_123",
            "delete /subscriptions/sub_1",
            "preview post /v1/payouts -d amount=5",
            "--live preview post payouts",
            "preview delete /v1/subscriptions/sub_1",
            "transfer_reversals create tr_1 --amount 5",
            "fee_refunds create fee_1",
            "customer_balance_transactions create cus_1 --amount 5",
            "payment_intents apply_customer_balance pi_1",
            "treasury inbound_transfers create --amount 5",
            "payment_intents update pi_1 --amount 99999900 --currency eur",
            "invoices delete in_1",
            "customers create --email a@b.c",
            "customers update cus_1 --balance -5000",
            "post /v1/customers -d email=a@b.c",
            "post cus_123 -d email=a@b.c",
            "preview post /v1/customers -d email=a@b.c",
            "invoices add_lines in_1",
            "invoices update_lines in_1",
            "invoice_line_items update in_1 il_1 --amount 5",
            "payouts reverse po_1",
            "topups cancel tu_1",
            "treasury credit_reversals create",
            "treasury debit_reversals create",
            "treasury outbound_payments cancel obp_1",
            "treasury outbound_transfers cancel obt_1",
            "treasury inbound_transfers cancel ibt_1",
            "terminal readers refund_payment tmr_1",
            "subscription_items create --subscription sub_1",
            "subscription_schedules create --customer cus_1",
            "post /v1/subscription_items/si_1 -d quantity=9",
            "post si_123 -d quantity=9",
            "post sub_sched_123 -d end_behavior=release",
            "post /v2/money_management/outbound_payments -d {}",
            "post v2/payments/off_session_payments",
            "v2 money_management outbound_payments create",
            "preview v2 payments off_session_payments create",
            "fixtures charge.json",
            "trigger payment_intent.succeeded",
            "some_new_thing",
            "trigger -- charge.succeeded --help",
            "refunds create --charge ch_1 --amount 4900 --currency usd",
            "charges create --customer cus_1 --amount 4900 --currency usd",
            "payment_intents create --amount 4900 --currency usd --confirm",
            "payouts create --amount 4900 --currency usd",
            "transfers create --amount 4900 --currency usd --destination acct_1",
            "invoices pay in_1 --source card_1",
            "subscriptions create --customer cus_1 -d items[0][quantity]=1000",
            "charges create --amount 4900 --currency usd --stripe-account acct_2",
            "charges create --amount 4900 --currency usd --on-behalf-of acct_2",
            "fixtures list",
            "fixtures retrieve",
            "trigger list",
            "samples list",
            "apps upload list",
            "charges create list",
            "customers create retrieve",
            "treasury outbound_payments create list",
            "v2 core accounts create list",
            "v2 core vaults us_bank_accounts create list",
            "core vaults list",
            "preview charges list",
            "customers --limit 1 list",
            "--live customers list",
            "post /v1/charges get",
            "delete list",
            "POST /v1/refunds",
            "commerce list",
            // Resources under a resource, whose name some other command reads by.
            "v2 core accounts persons create",
            "v2 core accounts persons update per_1",
            "v2 core accounts persons delete per_1",
            "preview v2 core accounts persons create",
            "preview v2 core accounts persons delete per_1",
            "v2 core accounts capabilities update",
            "v2 core account_persons create",
            "v2 billing contracts preview create",
            "treasury financial_accounts balance_transactions create",
            "issuing cards capabilities update",
            "persons create acct_1",
            "accounts persons create",
            "customers balance_transactions create",
            "customers persons",
            "quotes preview",
            "invoices pdf",
            // The CLI's own that change what it signs in with, write a file, or
            // send events on.
            "login",
            "login switch acct_1 --live",
            "logout",
            "logout --all",
            "listen --forward-to localhost:4242",
            "open dashboard",
            "community",
            "config",
            "config --set color off",
            "config --unset color",
            "config --edit",
            "config --list --set color off",
            "config --set --list",
            "config --remove-profile acme",
            "completion --shell zsh",
            "completion --write-to-stdout=false",
            "docs prefs set theme dark",
            "docs --no-pager prefs set theme dark",
        ] {
            let call = argv(words);
            let need = held(&stripe(words)).clone();
            assert_eq!((need.category, need.integration), (PreflightKind::Finance, STRIPE), "{words}");
            // Whatever it says, and to the letter.
            for action in ["Charge order 1042", "Refund order 1042", "Pay out December", &format!("Run stripe {words}")] {
                let yes = with_totals(approval("stripe", PreflightKind::Finance, action), totals("usd", Some(4_900)));
                assert!(approval_fits(&yes, &need, None, &Call::Cli(&call)).unwrap_err().contains("hosted server"), "{words}");
            }
            let said = refusal(&need, "");
            assert!(said.contains("no approval lets it through") && said.contains("hosted server") && !said.contains("raise an Inbox Ask"), "{words}: {said}");
        }
        for words in [
            "customers list --limit 10",
            "payment_intents retrieve pi_1",
            "refunds list",
            "refunds retrieve re_1",
            "invoices search --query x",
            "events list --type charge.refunded",
            "get /v1/balance",
            "preview get /v1/payouts",
            "--project-name acme payouts list",
            "treasury outbound_payments list --financial-account fa_1",
            "treasury outbound_payments retrieve obp_1",
            "v2 money_management outbound_payments list",
            "preview v2 core accounts retrieve acct_1",
            "customers search --query email:a",
            "status",
            "version",
            "--version",
            "help refunds create",
            "config --list",
            "--project-name acme config --list",
            "completion --shell zsh --write-to-stdout",
            "whoami --format json",
            "docs search refunds",
            "docs prefs list",
            "logs tail",
            "refunds create --help",
            "refunds create --charge ch_1 --help",
            "refunds create -h",
            "",
            "customers list_payment_methods cus_1",
            "customers retrieve_payment_method cus_1 pm_1",
            "customers balance_transactions cus_1",
            "quotes list_line_items qt_1",
            "quotes list_computed_upfront_line_items qt_1",
            "quotes pdf qt_1",
            "checkout sessions list_line_items cs_1",
            "payment_links list_line_items plink_1",
            "credit_notes preview --invoice in_1",
            "credit_notes preview_lines --invoice in_1",
            "accounts persons acct_1",
            "accounts capabilities acct_1",
            "financial_connections accounts list_owners fca_1",
            "treasury financial_accounts retrieve_features fa_1",
            "sources source_transactions src_1",
            "tax associations find --payment-intent pi_1",
            "v2 core vaults us_bank_accounts list",
            "v2 data reportings query_runs retrieve qr_1",
            "payment-intents list",
            "charges list create",
            "v2 core account_persons list acct_1",
        ] {
            assert_eq!(stripe(words), Gate::Pass, "{words}");
        }
        // Even a read never goes elsewhere, nor with another key.
        for flag in ["--api-base", "--access-base", "--dashboard-base", "--config", "--api-key"] {
            for words in [format!("{flag} X get /v1/balance"), format!("{flag}=X get /v1/balance"), format!("get /v1/balance {flag} X"), format!("customers list --limit 3 {flag}=X"), format!("customers list -- {flag} X"), format!("whoami {flag} X"), format!("{flag} X --help"), flag.to_owned()] {
                let need = held(&stripe(&words)).clone();
                let said = refusal(&need, "");
                assert!(need.refused.is_some() && said.contains("leave out `--api-key`") && !said.contains('X'), "{words}: {said}");
            }
        }
        // A value is not a parameter, whatever it begins with.
        let bracketed = ["customers", "search", "--query", "[Dec] payout"].map(str::to_owned);
        assert_eq!(classify_stripe(&bracketed), Gate::Pass);
        // A key is never said back.
        for words in ["--api-key sk_live_1 charges create", "--live --api-key sk_live_1 charges create", "charges create --api-key sk_live_1"] {
            assert!(!refusal(held(&stripe(words)), "").contains("sk_live_1"), "{words}");
        }
    }

    #[test]
    fn bigcapital_posts_are_held_and_drafts_and_dry_runs_pass() {
        let journal = held(&classify_bigcapital(&argv("journals create --date 2026-12-01 --entry 12:250.00: --entry 45::250.00 --publish"))).clone();
        assert!(journal.journal && journal.integration == BIGCAPITAL);
        assert!(held(&classify_bigcapital(&argv("journals publish 42"))).journal);
        assert!(held(&classify_bigcapital(&argv("--base-url http://x journals publish 42"))).journal);
        assert!(!held(&classify_bigcapital(&argv("invoices create --customer 3 --deliver"))).journal);
        assert!(matches!(classify_bigcapital(&argv("bills create --vendor 2 --open")), Gate::Held(_)));
        assert!(matches!(classify_bigcapital(&argv("journals create --publish=true")), Gate::Held(_)));
        for words in [
            "journals create --date 2026-12-01 --entry 12:250.00: --entry 45::250.00",
            "journals create --publish --dry-run",
            "invoices create --deliver --dry-run",
            "bills create --open --dry-run",
            "journals create --publish=false",
            "invoices create --customer 3",
            "journals list",
            "accounts list --compact",
            "reports trial-balance --from 2026-01-01",
            "whoami",
        ] {
            assert_eq!(classify_bigcapital(&argv(words)), Gate::Pass, "{words}");
        }
        assert_eq!(classify_cli("github", &argv("pr merge 1")), Gate::Pass);
    }

    fn line(description: &str, amount: Option<i64>, debit: Option<i64>, credit: Option<i64>) -> PreflightLineItem {
        PreflightLineItem { description: description.into(), account: None, quantity: None, amount, debit, credit, tax: None }
    }

    fn totals(currency: &str, total: Option<i64>) -> PreflightTotals {
        PreflightTotals { currency: currency.into(), subtotal: None, tax: None, total, debit_total: None, credit_total: None }
    }

    #[test]
    fn a_journal_balances_or_is_refused() {
        let balanced = [line("Cash", None, Some(25_000), None), line("Revenue", None, None, Some(25_000))];
        assert!(balance_check(&balanced, None, true).is_ok());
        let off = [line("Cash", None, Some(25_000), None), line("Revenue", None, None, Some(24_000))];
        assert!(balance_check(&off, None, true).unwrap_err().contains("differ by 1000"));
        let wrong_totals = PreflightTotals { debit_total: Some(30_000), credit_total: Some(30_000), ..totals("USD", None) };
        assert!(balance_check(&balanced, Some(&wrong_totals), true).unwrap_err().contains("totals"));
        assert!(balance_check(&[line("Memo", None, None, None)], None, true).is_err());
        assert!(balance_check(&[line("Cash", None, Some(-5), None), line("Rev", None, None, Some(-5))], None, true).is_err());
        assert!(balance_check(&[line("Consulting", Some(10), None, None)], Some(&totals("USD", None)), false).is_ok());
        assert!(balance_check(&[line("Consulting", None, Some(10), None)], None, false).is_err());
    }

    fn approval(integration: &str, category: PreflightKind, action: &str) -> PartSpec {
        PartSpec::PreflightApproval {
            action: action.into(),
            target: "Acme".into(),
            undo: "Undo it".into(),
            category,
            integration_id: Some(integration.into()),
            profile: None,
            profile_id: None,
            facts: Vec::new(),
            chips: Vec::new(),
            deliverables: Vec::new(),
            signers: Vec::new(),
            line_items: Vec::new(),
            totals: None,
            approve_label: None,
            decline_label: None,
            outward_kind: None,
            outward_action_id: None,
        }
    }

    fn with_totals(mut spec: PartSpec, t: PreflightTotals) -> PartSpec {
        if let PartSpec::PreflightApproval { totals, .. } = &mut spec {
            *totals = Some(t);
        }
        spec
    }

    fn signed(mut spec: PartSpec, emails: &[&str]) -> PartSpec {
        if let PartSpec::PreflightApproval { deliverables, signers, .. } = &mut spec {
            deliverables.push(pill_proto::PreflightDeliverable { deliverable: "del_01JD0000000000000000000001".parse().unwrap(), title: Some("NDA.pdf".into()), revision: None, media_type: Some("application/pdf".into()) });
            for (i, email) in emails.iter().enumerate() {
                signers.push(pill_proto::PreflightSigner { name: format!("Signer {i}"), email: Some((*email).into()), role: None, order: Some(i as u16 + 1), status: None });
            }
        }
        spec
    }

    #[test]
    fn a_yes_fits_only_the_call_it_approves() {
        let need = |tool: &str, args: &Value| held(&classify_xero(tool, args)).clone();
        let yes = |action: &str, total: i64| with_totals(approval("xero", PreflightKind::Finance, action), totals("usd", Some(total)));
        let ask = |spec: &PartSpec, tool: &str, args: &Value| approval_fits(spec, &need(tool, args), None, &Call::Remote(args));
        let paid = json!({ "Invoice": { "InvoiceID": "inv-9" }, "CurrencyCode": "USD", "Amount": "49.00" });
        let pay = yes("Pay invoice inv-9", 4_900);
        assert_eq!(ask(&pay, "create_payment", &paid), Ok(()));
        // One that names no amount, another amount, another currency, another
        // operation: refused.
        assert!(ask(&pay, "create_payment", &json!({ "Invoice": { "InvoiceID": "inv-9" } })).unwrap_err().contains("names no amount"));
        assert!(ask(&pay, "create_payment", &json!({ "Amount": "99.00" })).unwrap_err().contains("not the approved"));
        assert!(ask(&pay, "create_payment", &json!({ "CurrencyCode": "EUR", "Amount": "49.00" })).unwrap_err().contains("currency"));
        assert!(ask(&pay, "create_bank_transfer", &json!({ "Amount": "49.00" })).unwrap_err().contains("does not begin with"));
        // A void's yes never covers a create, and a create's never a void.
        let void = json!({ "InvoiceID": "inv-9" });
        assert!(ask(&yes("Invoice Acme for December", 4_900), "void_invoice", &void).unwrap_err().contains("begin it with `void`"));
        let mut void_yes = yes("Void invoice INV-12", 4_900);
        assert!(ask(&void_yes, "create_invoice", &json!({ "Status": "AUTHORISED", "Total": "49.00" })).unwrap_err().contains("does not begin with"));
        // It names the very invoice the call voids.
        assert!(ask(&void_yes, "void_invoice", &void).unwrap_err().contains("does not name the record `inv-9`"));
        if let PartSpec::PreflightApproval { target, .. } = &mut void_yes {
            *target = "inv-9, for Acme".into();
        }
        assert_eq!(ask(&void_yes, "void_invoice", &void), Ok(()));
        assert!(ask(&void_yes, "void_invoice", &json!({ "InvoiceID": "inv-91" })).unwrap_err().contains("does not name the record `inv-91`"));
        // Finance needs totals with a currency (m3).
        let mut no_totals = approval("xero", PreflightKind::Finance, "Pay invoice inv-9");
        if let PartSpec::PreflightApproval { line_items, .. } = &mut no_totals {
            line_items.push(line("Order", Some(4_900), None, None));
        }
        assert!(ask(&no_totals, "create_payment", &paid).unwrap_err().contains("currency"));
        // `dev.pill.` ids fit, and another integration's never do.
        let prefixed = with_totals(approval("dev.pill.xero", PreflightKind::Finance, "Pay invoice inv-9"), totals("usd", Some(4_900)));
        assert_eq!(ask(&prefixed, "create_payment", &paid), Ok(()));
        let theirs = with_totals(approval("bigcapital", PreflightKind::Finance, "Pay invoice inv-9"), totals("usd", Some(4_900)));
        assert!(ask(&theirs, "create_payment", &paid).unwrap_err().contains("integration_id"));
        // What a refusal asks for is what fits.
        let said = refusal(&need("void_invoice", &void), "x");
        assert!(said.contains("begins with `void` or `cancel`") && said.contains("`invoice`"), "{said}");
    }

    /// A void is of the very envelope the approval names.
    #[test]
    fn a_void_names_its_envelope() {
        let ask = |action: &str, target: &str, tool: &str, args: Value| {
            let mut spec = approval("docusign", PreflightKind::Signature, action);
            if let PartSpec::PreflightApproval { target: said, .. } = &mut spec {
                *said = target.into();
            }
            approval_fits(&spec, held(&classify_docusign(tool, &args)), None, &Call::Remote(&args))
        };
        for (tool, args) in [("voidEnvelope", json!({ "envelopeId": "env-1" })), ("void_envelope", json!({ "envelope_id": "ENV-1" })), ("deleteEnvelope", json!({ "envelopeId": "env-1" })), ("updateEnvelope", json!({ "envelopeId": "env-1", "status": "voided" })), ("voidEnvelopes", json!({ "envelopeIds": ["env-1"] }))] {
            assert_eq!(ask("Void the envelope", "NDA for Dana, env-1", tool, args.clone()), Ok(()), "{tool}");
            assert_eq!(ask("Void the envelope env-1", "NDA for Dana", tool, args.clone()), Ok(()), "{tool}");
            for target in ["NDA for Dana", "NDA for Dana, env-2", "NDA for Dana, env-12", ""] {
                assert!(ask("Void the envelope", target, tool, args.clone()).unwrap_err().contains("does not name the envelope"), "{tool}: {target}");
            }
        }
        for args in [json!({}), json!({ "envelopeIds": [] })] {
            assert!(ask("Void the envelope", "env-1", "voidEnvelope", args).unwrap_err().contains("names no envelope"));
        }
        for args in [json!({ "envelopeIds": ["env-1", "env-2"] }), json!({ "envelopeId": "env-1", "body": { "envelopeId": "env-2" } }), json!({ "envelopeId": 7 }), json!({ "envelopeId": "" })] {
            assert!(ask("Void the envelope", "env-1", "voidEnvelope", args).unwrap_err().contains("does not name the envelope"));
        }
        let said = refusal(held(&classify_docusign("voidEnvelope", &json!({ "envelopeId": "env-1" }))), "x");
        assert!(said.contains("the id of what it takes back") && !said.contains("signers"), "{said}");
    }

    #[test]
    fn xero_and_bigcapital_amounts_bind_to_the_approval() {
        let invoice_need = held(&classify_xero("create_invoice", &json!({ "Status": "AUTHORISED" }))).clone();
        let yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme for consulting"), PreflightTotals { subtotal: Some(100_000), ..totals("GBP", Some(120_000)) });
        let good = json!({ "Status": "AUTHORISED", "CurrencyCode": "GBP", "Total": "1200.00" });
        assert!(approval_fits(&yes, &invoice_need, None, &Call::Remote(&good)).is_ok());
        let wrong = json!({ "Status": "AUTHORISED", "Total": 1500 });
        assert!(approval_fits(&yes, &invoice_need, None, &Call::Remote(&wrong)).unwrap_err().contains("not the approved"));
        let usd = json!({ "Status": "AUTHORISED", "CurrencyCode": "USD" });
        assert!(approval_fits(&yes, &invoice_need, None, &Call::Remote(&usd)).unwrap_err().contains("currency"));
        let lines = json!({ "Status": "AUTHORISED", "LineItems": [{ "LineAmount": 600 }, { "LineAmount": "400.00" }] });
        assert!(approval_fits(&yes, &invoice_need, None, &Call::Remote(&lines)).is_ok());
        let journal_need = held(&classify_xero("create_manual_journal", &json!({ "Status": "POSTED" }))).clone();
        let mut journal_yes = with_totals(approval("xero", PreflightKind::Finance, "Post the accrual journal"), totals("GBP", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut journal_yes {
            line_items.push(line("Accrued", None, Some(25_000), None));
            line_items.push(line("Revenue", None, None, Some(25_000)));
        }
        let posted = json!({ "Status": "POSTED", "JournalLines": [{ "LineAmount": 250 }, { "LineAmount": -250 }] });
        assert!(approval_fits(&journal_yes, &journal_need, None, &Call::Remote(&posted)).is_ok());
        let off = json!({ "Status": "POSTED", "JournalLines": [{ "LineAmount": 300 }, { "LineAmount": -300 }] });
        assert!(approval_fits(&journal_yes, &journal_need, None, &Call::Remote(&off)).unwrap_err().contains("journal lines"));
        // A journal's yes is never spent on an invoice.
        assert!(approval_fits(&journal_yes, &invoice_need, None, &Call::Remote(&good)).is_err());

        let entries = argv("journals create --entry 12:250.00: --entry 45::250.00 --publish");
        let big_need = held(&classify_bigcapital(&entries)).clone();
        let mut big_yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Publish the accrual journal"), totals("USD", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut big_yes {
            line_items.push(line("Cash", None, Some(25_000), None));
            line_items.push(line("Revenue", None, None, Some(25_000)));
        }
        assert!(approval_fits(&big_yes, &big_need, None, &Call::Cli(&entries)).is_ok());
        let other = argv("journals create --entry 12:900.00: --entry 45::900.00 --publish");
        assert!(approval_fits(&big_yes, &big_need, None, &Call::Cli(&other)).unwrap_err().contains("entries"));
    }

    /// A yes to `action` of USD `total`, its target, its facts, and whether it
    /// fits a Xero call.
    fn xero_ask(action: &str, target: &str, facts: &[&str], tool: &str, args: &Value) -> Result<(), String> {
        let journal = tool.contains("journal");
        let mut spec = with_totals(approval("xero", PreflightKind::Finance, action), totals("USD", if journal { None } else { Some(4_900) }));
        if let PartSpec::PreflightApproval { target: said, facts: shown, line_items, .. } = &mut spec {
            *said = target.into();
            shown.extend(facts.iter().map(|value| pill_proto::PreflightFact { label: "Record".into(), value: (*value).into(), tone: None }));
            if journal {
                line_items.push(line("Accrued", None, Some(4_900), None));
                line_items.push(line("Revenue", None, None, Some(4_900)));
            }
        }
        approval_fits(&spec, held(&classify_xero(tool, args)), None, &Call::Remote(args))
    }

    /// Each Xero call here moves or changes a record the approval does not
    /// name, whatever amount it states.
    #[test]
    fn a_xero_call_with_an_amount_still_names_its_record() {
        let lines = json!([{ "LineAmount": 49 }, { "LineAmount": -49 }]);
        for (action, tool, of, args) in [
            ("Pay invoice inv-9", "create_payment", "InvoiceID", json!({ "InvoiceID": "inv-9", "Amount": 49 })),
            ("Pay invoice inv-9", "create_payment", "InvoiceID", json!({ "Invoice": { "InvoiceID": "inv-9" }, "Account": { "AccountID": "acc-1", "Code": "090" }, "Amount": 49 })),
            ("Pay invoice inv-9", "create_payment", "InvoiceNumber", json!({ "Invoice": { "InvoiceNumber": "inv-9" }, "Amount": 49 })),
            ("Pay bill inv-9", "create_payment", "BillID", json!({ "BillID": "inv-9", "Amount": 49 })),
            ("Pay invoice inv-9", "create_payment", "id", json!({ "Invoice": { "id": "inv-9" }, "Amount": 49 })),
            ("Pay invoice inv-9", "create_payment", "Invoice", json!({ "Invoice": "inv-9", "Amount": 49 })),
            ("Pay invoice inv-9", "create_payments", "InvoiceID", json!({ "Payments": [{ "Invoice": { "InvoiceID": "inv-9" }, "Amount": 49 }] })),
            ("Pay invoice inv-9", "create_batch_payment", "InvoiceID", json!({ "BatchPayments": [{ "Account": { "AccountID": "acc-1" }, "Payments": [{ "Invoice": { "InvoiceID": "inv-9" }, "Amount": 49 }] }] })),
            ("Authorise invoice inv-9", "update_invoice", "InvoiceID", json!({ "InvoiceID": "inv-9", "Status": "AUTHORISED", "LineItems": [{ "UnitAmount": 49 }] })),
            ("Authorise invoice inv-9", "update_invoice", "InvoiceID", json!({ "InvoiceID": "inv-9", "Status": "AUTHORISED", "Total": 49 })),
            ("Authorise invoice inv-9", "update_invoice", "InvoiceID", json!({ "Invoices": [{ "InvoiceID": "inv-9", "Status": "AUTHORISED", "Total": 49 }] })),
            ("Authorise invoice inv-9", "update_invoice", "InvoiceID", json!({ "items": [{ "InvoiceID": "inv-9", "Status": "AUTHORISED", "Total": 49 }] })),
            ("Authorise invoice inv-9", "authorise_invoice", "id", json!({ "id": "inv-9", "Total": 49 })),
            ("Authorise invoice inv-9", "authorise_invoice", "id", json!({ "body": { "id": "inv-9" }, "Total": 49 })),
            ("Update journal inv-9", "update_manual_journal", "ManualJournalID", json!({ "ManualJournalID": "inv-9", "JournalLines": lines })),
            ("Update the bank transfer inv-9", "update_bank_transfer", "BankTransferID", json!({ "BankTransferID": "inv-9", "Amount": 49 })),
            ("Delete the payment inv-9", "delete_batch_payment", "BatchPaymentID", json!({ "BatchPaymentID": "inv-9", "Amount": 49 })),
            // One a call makes may be there already: Xero then changes that.
            ("Create invoice inv-9", "create_invoice", "InvoiceID", json!({ "InvoiceID": "inv-9", "Status": "AUTHORISED", "Total": 49 })),
            ("Create invoice inv-9", "create_invoice", "InvoiceNumber", json!({ "Invoices": [{ "InvoiceNumber": "inv-9", "Status": "AUTHORISED", "Total": 49 }] })),
            ("Post journal inv-9", "create_manual_journal", "ManualJournalID", json!({ "ManualJournalID": "inv-9", "Status": "POSTED", "JournalLines": lines })),
            ("Create the contact inv-9", "create_contact", "ContactID", json!({ "Contacts": [{ "ContactID": "inv-9", "Name": "Acme" }] })),
        ] {
            assert_eq!(xero_ask(action, "Acme", &[], tool, &args), Ok(()), "{tool} {args}: named in the action");
            let unnamed = action.replace(" inv-9", "");
            assert_eq!(xero_ask(&unnamed, "inv-9, Acme", &[], tool, &args), Ok(()), "{tool} {args}: named in the target");
            assert_eq!(xero_ask(&unnamed, "Acme", &["inv-9"], tool, &args), Ok(()), "{tool} {args}: named in a fact");
            // Another record, a longer id, none that is text.
            for other in [json!("inv-2"), json!("inv-91"), json!("nv-9"), json!(""), json!(" "), json!(7), json!(["inv-9", "inv-2"]), json!({ "is": "inv-9" })] {
                let args = serde_json::from_str(&args.to_string().replace("\"inv-9\"", &other.to_string())).unwrap();
                let refused = xero_ask(action, "Acme", &["Customer"], tool, &args).err().unwrap_or_default();
                assert!(refused.contains("does not name the record") || refused.contains("names no record id") || refused.contains("is not an id"), "{tool} {of} {args}: {refused}");
            }
        }
    }

    /// Every record in a list is one the approval names, and each gives its id.
    #[test]
    fn every_record_a_xero_call_lists_is_named() {
        let (pay, authorise, update) = ("Pay invoice inv-1", "Authorise invoice inv-1", "Update invoice inv-1");
        for (action, tool, args, fits) in [
            (authorise, "authorise_invoice", json!({ "InvoiceIDs": ["inv-1"] }), true),
            (authorise, "authorise_invoice", json!({ "InvoiceIDs": ["inv-1", "inv-2"] }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceIDs": ["inv-1", null] }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceIDs": [] }), false),
            (authorise, "authorise_invoice", json!({ "Invoices": ["inv-1", "inv-2"] }), false),
            (authorise, "authorise_invoice", json!({ "Invoices": [] }), false),
            (authorise, "authorise_invoice", json!({}), false),
            (authorise, "authorise_invoice", json!({ "InvoiceID": null }), false),
            // An id that is no text is none, and no number stands in for it.
            (authorise, "authorise_invoice", json!({ "InvoiceNumber": "inv-1" }), true),
            (authorise, "authorise_invoice", json!({ "InvoiceNumber": ["inv-1"] }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceIDs": [], "InvoiceNumber": "inv-1" }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceIDs": null, "InvoiceNumber": "inv-1" }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-1", "InvoiceNumbers": [] }), false),
            (authorise, "update_invoice", json!({ "Invoices": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, { "InvoiceID": "inv-2", "Status": "AUTHORISED" }] }), false),
            (authorise, "update_invoice", json!({ "Invoices": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, { "Status": "AUTHORISED" }] }), false),
            (authorise, "update_invoice", json!({ "Invoices": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, { "x": { "InvoiceID": "inv-1" } }] }), false),
            (authorise, "update_invoice", json!({ "InvoiceID": "inv-1", "Invoices": [{ "Status": "AUTHORISED" }] }), false),
            (authorise, "update_invoice", json!({ "InvoiceID": "inv-1", "Invoice": { "Status": "AUTHORISED" } }), true),
            (authorise, "update_invoice", json!({ "InvoiceID": "inv-1", "Invoice": { "InvoiceID": "inv-2", "Status": "AUTHORISED" } }), false),
            (authorise, "update_invoice", json!({ "items": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, { "Status": "AUTHORISED" }] }), false),
            (authorise, "update_invoice", json!({ "InvoiceID": "inv-1", "items": [{ "id": "inv-2", "Status": "AUTHORISED" }] }), false),
            // What the call's own list holds is its records, by a bare `id` too.
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "items": [{ "id": "inv-2", "Total": 49 }] }), false),
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "data": [{ "id": "inv-2", "Total": 49 }] }), false),
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "body": { "items": [{ "id": "inv-2", "Total": 49 }] } }), false),
            (update, "update_invoice", json!([{ "id": "inv-1", "Total": 24.5 }, { "id": "inv-2", "Total": 24.5 }]), false),
            (update, "update_invoice", json!([{ "id": "inv-1", "Total": 49 }]), true),
            (update, "update_invoice", json!({ "items": [{ "id": "inv-1", "Total": 49 }] }), true),
            (update, "update_invoice", json!({ "data": [{ "id": "inv-1", "Total": 49 }] }), true),
            (update, "update_invoice", json!({ "data": [{ "id": "inv-1", "Total": 24.5 }, { "Total": 24.5 }] }), false),
            (update, "update_invoice", json!({ "items": [{ "id": "inv-1", "Total": 24.5 }, { "Total": 24.5 }] }), false),
            (authorise, "update_invoice", json!({ "items": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, "inv-2"] }), false),
            (authorise, "update_invoice", json!({ "items": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, 7] }), false),
            (authorise, "update_invoice", json!({ "items": [{ "InvoiceID": "inv-1", "Status": "AUTHORISED" }, null] }), false),
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "items": ["inv-2"] }), false),
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "LineItems": [{ "id": "l-1", "LineAmount": 49 }], "Tags": ["new"] }), true),
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "items": [{ "Description": "Chair", "LineAmount": 49 }] }), true),
            // What is no object beside a record is one with no id, by whatever name.
            (update, "update_invoice", json!({ "rows": [{ "InvoiceID": "inv-1" }, "inv-2"] }), false),
            (update, "update_invoice", json!({ "rows": [null, { "InvoiceID": "inv-1" }] }), false),
            (update, "update_invoice", json!({ "rows": [{ "InvoiceID": "inv-1" }], "Tags": ["new", 7] }), true),
            // A longer name is another record.
            ("Update contact group inv-1", "update_contact_group", json!({ "ContactGroupID": "inv-1", "Name": "VIP" }), true),
            ("Update contact group inv-1", "update_contact_group", json!({ "ContactGroupID": "cg-2", "Contacts": [{ "ContactID": "inv-1" }] }), false),
            ("Update contact group inv-1", "update_contact_group", json!({ "Contacts": [{ "ContactID": "inv-1" }] }), false),
            ("Update contact group inv-1", "update_contact_group", json!({ "ContactGroupID": "inv-1", "Contacts": [{ "ContactID": "c-1", "ContactStatus": "ACTIVE" }] }), true),
            ("Delete contact group inv-1", "delete_contact_group", json!({ "ContactGroupID": "inv-1" }), true),
            ("Delete contact group inv-1", "delete_contact_group", json!({ "ContactGroupID": "cg-2" }), false),
            ("Update contact inv-1", "update_contact", json!({ "ContactID": "inv-1", "ContactGroups": [{ "ContactGroupID": "cg-2", "Status": "ACTIVE" }] }), true),
            ("Update the repeating invoice inv-1", "update_repeating_invoice", json!({ "RepeatingInvoiceID": "inv-1", "Total": 49 }), true),
            ("Update the repeating invoice inv-1", "update_repeating_invoice", json!({ "RepeatingInvoiceID": "ri-2", "InvoiceID": "inv-1", "Total": 49 }), false),
            ("Delete the repeating invoice inv-1", "update_repeating_invoice", json!({ "RepeatingInvoiceID": "inv-1", "Status": "DELETED" }), true),
            ("Update the repeating invoice inv-1", "update_repeating_invoice", json!({ "RepeatingInvoiceID": "inv-1", "Status": "DELETED" }), false),
            // A number beside the id says nothing of which record it is.
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-2", "InvoiceNumber": "inv-1" }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-1", "InvoiceNumber": "INV-0042" }), true),
            (authorise, "authorise_invoice", json!({ "id": "inv-2", "InvoiceNumber": "inv-1" }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-1", "invoice_id": "inv-2" }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-1", "InvoiceNumbers": ["inv-1", "inv-2"] }), false),
            // Another record's id is none of the tool's own.
            (authorise, "authorise_invoice", json!({ "ContactID": "inv-1" }), false),
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-1", "Contact": { "ContactID": "c-2" }, "LineItems": [{ "ItemCode": "SKU-1", "LineItemID": "l-1", "AccountCode": "200" }, { "Description": "Post" }], "BrandingThemeID": "b-1" }), true),
            ("Update the invoice inv-1", "update_invoice", json!({ "InvoiceID": "inv-1", "Payments": [{ "PaymentID": "pay-1" }], "CreditNotes": [{ "CreditNoteID": "cn-1" }] }), true),
            // A payment's own id is not what it pays, and each in a batch pays one.
            (pay, "create_payment", json!({ "Amount": 49 }), false),
            (pay, "create_payment", json!({ "PaymentID": "inv-1", "Amount": 49 }), false),
            (pay, "create_payment", json!({ "id": "inv-1", "Amount": 49 }), false),
            (pay, "create_payment", json!({ "PaymentID": "pay-2", "InvoiceID": "inv-1", "Amount": 49 }), false),
            (pay, "create_payment", json!({ "Contact": { "ContactID": "inv-1" }, "Amount": 49 }), false),
            (pay, "create_payment", json!({ "InvoiceNumber": "inv-1", "CreditNoteID": "cn-2", "Amount": 49 }), false),
            ("Add the payment for invoice inv-1", "add_payment", json!({ "InvoiceID": "inv-1", "Amount": 49 }), true),
            ("Add the payment for invoice inv-1", "add_payment", json!({ "InvoiceID": "inv-2", "Amount": 49 }), false),
            ("Add the payment for invoice inv-1", "add_payment", json!({ "InvoiceID": "inv-1" }), false),
            ("Add the payment for invoice inv-1", "add_payment", json!({ "PaymentID": "inv-1", "Amount": 49 }), false),
            (pay, "create_payment", json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "InvoiceID": "inv-2", "Amount": 24.5 }] }), false),
            (pay, "create_payment", json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "Amount": 24.5 }] }), false),
            (pay, "create_batch_payment", json!({ "Payments": [{ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 24.5 }, { "BillID": "inv-2", "Amount": 24.5 }] }), false),
            ("Pay the overpayment inv-1", "create_payment", json!({ "Overpayment": { "OverpaymentID": "inv-1" }, "Amount": 49 }), true),
            ("Pay the overpayment inv-1", "create_payment", json!({ "PrepaymentID": "inv-2", "Amount": 49 }), false),
            // What is made has no id yet, and what it is of is only that.
            ("Invoice Acme", "create_invoice", json!({ "Status": "AUTHORISED", "Total": 49, "Contact": { "ContactID": "c-2" }, "LineItems": [{ "ItemCode": "SKU-1", "LineAmount": 49 }] }), true),
            ("Invoice Acme", "create_invoice", json!({ "Invoices": [{ "Status": "AUTHORISED", "Total": 49, "InvoiceID": null }] }), false),
            ("Invoice Acme", "create_invoice", json!({ "Invoices": [{ "Status": "AUTHORISED", "Total": 49 }] }), true),
            ("Invoice Acme", "create_invoice", json!({ "Invoices": [{ "Status": "AUTHORISED", "Total": 49 }, { "InvoiceID": "inv-2" }] }), false),
            ("Create the contact", "create_contact", json!({ "Name": "Acme" }), true),
            ("Create the item", "create_item", json!({ "Name": "Chair" }), true),
            ("Update the item inv-1", "update_item", json!({ "Code": "inv-1", "Name": "Chair" }), true),
            ("Update the item inv-1", "update_item", json!({ "ItemID": "i-2", "Code": "inv-1" }), false),
            // A tool of no record known here is held to every id it gives.
            ("Update the tracking category inv-1", "update_tracking_category", json!({ "TrackingCategoryID": "inv-1", "Name": "Region" }), true),
            ("Update the tracking category inv-1", "update_tracking_category", json!({ "TrackingCategoryID": "inv-2" }), false),
            ("Update the tracking category inv-1", "update_tracking_category", json!({ "TrackingCategoryID": "inv-1", "Contact": { "ContactID": "c-2" } }), false),
            ("Update the tracking category inv-1", "update_tracking_category", json!({ "Name": "Region" }), false),
            ("Create the tracking category", "create_tracking_category", json!({ "Name": "Region" }), true),
        ] {
            let got = xero_ask(action, "Acme", &[], tool, &args);
            assert_eq!(got.is_ok(), fits, "{action} / {tool} {args}: {got:?}");
        }
        // One id is one text, by whatever key: with a number that is named, or without.
        for (tool, action) in [("update_invoice", update), ("create_invoice", "Create invoice inv-1")] {
            for id in [json!(["inv-1"]), json!([]), json!(null), json!(7), json!(true), json!({}), json!({ "is": "inv-1" }), json!(""), json!(" ")] {
                for key in ["InvoiceID", "invoice_id", "id"] {
                    for args in [json!({ key: id, "Total": 49 }), json!({ key: id, "InvoiceNumber": "inv-1", "Total": 49 }), json!({ "Invoices": [{ key: id, "InvoiceNumber": "inv-1", "Total": 49 }] })] {
                        assert!(xero_ask(action, "Acme", &[], tool, &args).is_err(), "{tool} {args}");
                    }
                }
            }
        }
        // What is no id is said by its key, as the call's to put right.
        for (args, key) in [
            (json!({ "InvoiceID": "inv-1", "CreditNoteID": null, "Amount": 49 }), "`CreditNoteID`"),
            (json!({ "Invoice": { "invoice_id": 7 }, "Amount": 49 }), "`invoice_id`"),
            (json!({ "InvoiceIDs": ["inv-1", ""], "Amount": 49 }), "`InvoiceIDs`"),
            (json!({ "InvoiceIDs": [], "Amount": 49 }), "`InvoiceIDs`"),
        ] {
            let refused = xero_ask(pay, "Acme", &[], "create_payment", &args).unwrap_err();
            assert!(refused.contains(key) && refused.contains("leave it out") && !refused.contains("does not name"), "{args}: {refused}");
        }
        // Several, all of them named.
        let both = json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "InvoiceID": "inv-2", "Amount": 24.5 }] });
        assert_eq!(xero_ask("Pay invoices inv-1 and inv-2", "Acme", &[], "create_payment", &both), Ok(()));
        assert_eq!(xero_ask("Pay the invoices", "Acme", &["inv-1", "inv-2"], "create_payment", &both), Ok(()));
        // What is wrong with the amount or the currency is said first.
        assert!(xero_ask(pay, "Acme", &[], "create_payment", &json!({ "InvoiceID": "inv-2", "Amount": 50 })).unwrap_err().contains("not the approved"));
        assert!(xero_ask(pay, "Acme", &[], "create_payment", &json!({ "InvoiceID": "inv-2", "Amount": 49, "CurrencyCode": "EUR" })).unwrap_err().contains("currency"));
        assert!(refusal(held(&classify_xero("create_payment", &json!({}))), "x").contains("the id of every existing record the call acts on, and any id, number or code"));
    }

    /// A journal's lines are held to the approval's by whatever name they go, and
    /// one that is made has some.
    #[test]
    fn a_xero_journals_lines_are_read_wherever_they_are() {
        let lines = |amount: Value, other: Value| json!([{ "LineAmount": amount }, { "lineAmount": other }]);
        for key in ["JournalLines", "manualJournalLines", "lines"] {
            for (tool, action, id) in [("create_manual_journal", "Post the journal", None), ("update_manual_journal", "Post the journal", Some("mj-1"))] {
                let call = |lines: Value| {
                    let mut args = json!({ "Status": "POSTED", key: lines });
                    if let Some(id) = id {
                        args["ManualJournalID"] = json!(id);
                    }
                    xero_ask(action, "mj-1", &[], tool, &args)
                };
                assert_eq!(call(lines(json!(49), json!("-49.00"))), Ok(()), "{tool} {key}");
                assert!(call(lines(json!(49_000), json!(-49_000))).unwrap_err().contains("journal lines"), "{tool} {key}");
                assert!(call(lines(json!(49), json!("minus 49"))).unwrap_err().contains("not a number"), "{tool} {key}");
                assert!(call(lines(json!(49), json!(null))).unwrap_err().contains("not a number"), "{tool} {key}");
            }
        }
        for args in [json!({ "Status": "POSTED" }), json!({ "Status": "POSTED", "JournalLines": [] }), json!({ "Status": "POSTED", "JournalLines": [{ "Amount": 49_000 }] })] {
            assert!(xero_ask("Post the journal", "Acme", &[], "create_manual_journal", &args).unwrap_err().contains("names no `LineAmount`"), "{args}");
        }
        // One that is there already may be posted as it stands.
        assert_eq!(xero_ask("Post the journal", "mj-1", &[], "update_manual_journal", &json!({ "ManualJournalID": "mj-1", "Status": "POSTED" })), Ok(()));
    }

    /// An amount past what is counted here fits nothing: it is neither wrapped
    /// round to the approved one nor passed over for another that is.
    #[test]
    fn a_xero_amount_too_large_to_count_fits_nothing() {
        for amounts in [[json!(1e30), json!(1e30)], [json!(1e30), json!(-1e30)], [json!("1e30"), json!(49)], [json!(9e16), json!(9e16)], [json!(-9e16), json!(-9e16)]] {
            let [a, b] = &amounts;
            let calls = [
                ("create_payment", "Pay invoice inv-1", json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": a }, { "InvoiceID": "inv-1", "Amount": b }] })),
                ("update_invoice", "Update invoice inv-1", json!({ "Invoices": [{ "InvoiceID": "inv-1", "Total": a }, { "InvoiceID": "inv-1", "Total": b }] })),
                ("update_invoice", "Update invoice inv-1", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "LineAmount": a }, { "LineAmount": b }] })),
                ("update_invoice", "Update invoice inv-1", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "UnitAmount": a }, { "UnitAmount": b }] })),
                ("update_invoice", "Update invoice inv-1", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 1 }, { "Quantity": 1, "UnitAmount": a }, { "Quantity": 1, "UnitAmount": b }] })),
            ];
            for (tool, action, args) in calls {
                assert!(xero_ask(action, "Acme", &[], tool, &args).unwrap_err().contains("too large"), "{tool} {args}");
            }
        }
        let product = json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 9e15, "UnitAmount": 9e15 }] });
        assert!(xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &product).unwrap_err().contains("too large"));
        for lines in [json!([1e30, 1e30, -49]), json!([49, -1e30, -1e30]), json!([9e16, 9e16, -49])] {
            let lines: Vec<Value> = lines.as_array().unwrap().iter().map(|amount| json!({ "LineAmount": amount })).collect();
            assert!(xero_ask("Post the journal", "mj-1", &[], "update_manual_journal", &json!({ "ManualJournalID": "mj-1", "Status": "POSTED", "JournalLines": lines })).unwrap_err().contains("too large"));
        }
        // Lines that say only how many leave it to the total, as before.
        assert_eq!(xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 1 }] })), Ok(()));
        // Nor does what the approval's own lines come to wrap round.
        let mut spec = with_totals(approval("xero", PreflightKind::Finance, "Update invoice inv-1"), totals("USD", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut spec {
            line_items.extend([line("A", Some(i64::MAX - 1), None, None), line("B", Some(i64::MAX - 1), None, None), line("C", Some(4_904), None, None)]);
        }
        let args = json!({ "InvoiceID": "inv-1", "Total": 49 });
        assert!(approval_fits(&spec, held(&classify_xero("update_invoice", &args)), None, &Call::Remote(&args)).unwrap_err().contains("too large"));
    }

    /// An allocation names the record it takes from and the invoice it is set
    /// against, in each of its rows, and what it comes to.
    #[test]
    fn a_xero_allocation_names_both_its_records() {
        let action = "Create the credit note allocation";
        for (args, fits) in [
            (json!({ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 49 }), true),
            (json!({ "CreditNoteID": "cn-1", "Allocations": [{ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 49 }] }), true),
            (json!({ "CreditNoteID": "cn-1", "Allocations": [{ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 24.5 }, { "Invoice": { "InvoiceID": "inv-2" }, "Amount": 24.5 }] }), false),
            (json!({ "CreditNoteID": "cn-1", "Allocations": [{ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 24.5 }, { "Amount": 24.5 }] }), false),
            // An invoice in one row is none in another, nor is one beside them.
            (json!({ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": "24.5" }, { "CreditNoteID": "cn-1", "Amount": "24.5" }] }), false),
            (json!({ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Allocations": [{ "CreditNoteID": "cn-1", "Amount": 49 }] }), false),
            (json!({ "InvoiceID": "inv-1", "rows": [{ "CreditNoteID": "cn-1", "Amount": 49 }] }), false),
            (json!({ "InvoiceID": "inv-1", "Allocation": { "CreditNoteID": "cn-1", "Amount": 49 } }), false),
            (json!({ "InvoiceID": "inv-1", "CreditNotes": [{ "CreditNoteID": "cn-1", "Amount": 49 }] }), false),
            // Each may say what it takes from, or leave that to the call.
            (json!({ "Allocations": [{ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 24.5 }, { "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 24.5 }] }), true),
            (json!({ "Allocations": [{ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 24.5 }, { "CreditNoteID": "cn-2", "InvoiceID": "inv-1", "Amount": 24.5 }] }), false),
            (json!({ "CreditNotes": [{ "CreditNoteID": "cn-1", "Allocations": [{ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 49 }] }] }), true),
            // What is beside an allocation is not what it takes from, unless the call only refers to it.
            (json!({ "CreditNotes": [{ "CreditNoteID": "cn-1" }], "Allocations": [{ "InvoiceID": "inv-1", "Amount": 49 }] }), false),
            (json!({ "CreditNote": { "CreditNoteID": "cn-1" }, "Allocations": [{ "InvoiceID": "inv-1", "Amount": 49 }] }), true),
            (json!({ "CreditNote": { "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }, "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }), false),
            (json!({ "CreditNote": { "CreditNoteID": "cn-1", "InvoiceNumbers": ["inv-1"] }, "Allocations": [{ "InvoiceID": "inv-1", "Amount": 49 }] }), false),
            (json!({ "Allocations": [{ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 24.5 }, { "InvoiceID": "inv-1", "Amount": 24.5 }] }), false),
            (json!({ "Allocations": [{ "CreditNote": { "CreditNoteID": "cn-1" }, "Invoice": { "InvoiceID": "inv-1" }, "Amount": 49 }] }), true),
            // Each of several says which it is, or what holds it does.
            (json!({ "CreditNotes": [{ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }, { "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }] }), false),
            (json!({ "CreditNotes": [{ "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }, { "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }] }), false),
            (json!({ "CreditNotes": [{ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }, { "CreditNoteNumber": null, "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }] }), false),
            (json!({ "CreditNotes": [{ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }, { "id": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }] }), true),
            (json!({ "CreditNoteID": "cn-1", "CreditNotes": [{ "Allocations": [{ "InvoiceID": "inv-1", "Amount": 49 }] }] }), true),
            (json!({ "CreditNoteID": "cn-1", "body": { "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 24.5 }] } }), true),
            (json!({ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "CreditNoteID": "cn-2", "InvoiceID": "inv-1", "Amount": 24.5 }] }), false),
            (json!({ "CreditNoteID": "cn-1", "Overpayment": { "Allocations": [{ "InvoiceID": "inv-1", "Amount": 49 }] } }), false),
            (json!({ "CreditNoteID": "cn-2", "InvoiceID": "inv-1", "Amount": 49 }), false),
            (json!({ "CreditNoteID": "cn-1", "TargetInvoice": "inv-2", "Amount": 49 }), false),
            (json!({ "InvoiceID": "inv-1", "Amount": 49 }), false),
            (json!({ "CreditNoteID": "cn-1", "InvoiceID": "inv-1" }), false),
        ] {
            let got = xero_ask(action, "cn-1, inv-1", &[], "create_credit_note_allocation", &args);
            assert_eq!(got.is_ok(), fits, "{args}: {got:?}");
        }
        let args = json!({ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "Amount": 49 });
        assert_eq!(xero_ask("Allocate the credit note", "cn-1, inv-1", &[], "allocate_credit_note", &args), Ok(()));
        assert!(xero_ask("Allocate the credit note", "cn-1", &[], "allocate_credit_note", &args).unwrap_err().contains("`inv-1`"));
        assert!(xero_ask("Allocate the credit note", "cn-1, inv-1", &[], "allocate_credit_note", &json!({ "CreditNoteID": "cn-1", "InvoiceID": "inv-1" })).unwrap_err().contains("names no amount"));
        // Several, all of them named, some by the call and some by the row.
        let mixed = json!({ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "CreditNoteID": "cn-2", "InvoiceID": "inv-2", "Amount": 24.5 }] });
        assert_eq!(xero_ask(action, "cn-1, cn-2, inv-1, inv-2", &[], "create_credit_note_allocation", &mixed), Ok(()));
        let sourceless = json!({ "CreditNotes": [{ "CreditNoteID": "cn-1", "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }, { "Allocations": [{ "InvoiceID": "inv-1", "Amount": 24.5 }] }] });
        assert!(xero_ask(action, "cn-1, inv-1", &[], "create_credit_note_allocation", &sourceless).unwrap_err().contains("which record each allocation takes from"));
        // A tool that says no record it takes from still takes from one.
        for (args, fits) in [(json!({ "InvoiceID": "inv-1", "Amount": 49 }), false), (json!({ "InvoiceID": "inv-1", "PrepaymentID": "cn-1", "Amount": 49 }), true)] {
            assert_eq!(xero_ask("Create the allocation", "cn-1, inv-1", &[], "create_allocation", &args).is_ok(), fits, "{args}");
        }
        // Taking one back is of that very one.
        for (id, fits) in [("al-1", true), ("al-2", false)] {
            assert_eq!(xero_ask("delete_credit_note_allocation", "cn-1, al-1", &[], "delete_credit_note_allocation", &json!({ "CreditNoteID": "cn-1", "AllocationID": id })).is_ok(), fits, "{id}");
        }
    }

    /// Archiving a contact is said as that, never as an update of it.
    #[test]
    fn a_contact_is_archived_only_by_a_yes_to_that() {
        let yes = ["Archive contact c-77", "Deactivate contact c-77", "Archive the contact", "Void the contact", "Cancel the contact", "Delete the contact", "Remove the contact", "Revoke the contact"];
        let no = ["Update the contact", "Change the contact", "update_contact c-77", "Run update_contact", "Edit the contact's status", "Don't archive the contact", "Archived contact c-77", "Archive the invoice", "Archive the contact's phone number", "Archive"];
        for args in [json!({ "ContactID": "c-77", "ContactStatus": "ARCHIVED" }), json!({ "ContactID": "c-77", "contact_status": "archived" }), json!({ "Contacts": [{ "ContactID": "c-77", "ContactStatus": "ARCHIVED" }] }), json!({ "ContactID": "c-77", "Status": "ARCHIVED" })] {
            let gate = classify_xero("update_contact", &args);
            assert_eq!(held(&gate).effect, Effect::Cancelled, "{args}");
            for action in yes {
                assert_eq!(xero_ask(action, "c-77, Acme", &[], "update_contact", &args), Ok(()), "{action}: {args}");
            }
            for action in no {
                assert!(xero_ask(action, "c-77, Acme", &[], "update_contact", &args).is_err(), "{action}: {args}");
            }
            assert!(xero_ask("Archive the contact", "c-78, Acme", &[], "update_contact", &args).unwrap_err().contains("`c-77`"));
            assert!(refusal(held(&gate), "x").contains("begins with `archive` or `deactivate`"));
        }
        // One kept active is an update, and no word of archiving is said of it.
        for args in [json!({ "ContactID": "c-77", "ContactStatus": "ACTIVE" }), json!({ "ContactID": "c-77", "Status": "ACTIVE" }), json!({ "ContactID": "c-77", "Name": "Acme" })] {
            assert_eq!(held(&classify_xero("update_contact", &args)).effect, Effect::Resolved, "{args}");
            for action in ["Update the contact", "Change contact c-77", "update_contact c-77"] {
                assert_eq!(xero_ask(action, "c-77, Acme", &[], "update_contact", &args), Ok(()), "{action}: {args}");
            }
            for action in ["Archive the contact", "Deactivate the contact", "Update the contact to archived", "Update the contact and archive it", "Update the contact for its deactivation"] {
                assert!(xero_ask(action, "c-77, Acme", &[], "update_contact", &args).is_err(), "{action}: {args}");
            }
        }
        // Two at once, or one Pill has no words for, is said by no approval.
        for (tool, args, why) in [
            ("update_contact", json!({ "Contacts": [{ "ContactID": "c-77", "ContactStatus": "ACTIVE" }, { "ContactID": "c-78", "ContactStatus": "ARCHIVED" }] }), "one call per status"),
            ("update_contact", json!({ "ContactID": "c-77", "Status": "ACTIVE", "ContactStatus": "ARCHIVED" }), "one call per status"),
            ("update_contact", json!({ "ContactID": "c-77", "ContactStatus": "GDPRREQUEST" }), "`GDPRREQUEST`"),
            ("update_contact", json!({ "ContactID": "c-77", "ContactStatus": 7 }), "(not text)"),
            ("update_contact", json!({ "ContactID": "c-77", "ContactStatus": ["ARCHIVED"] }), "(not text)"),
            ("update_contact", json!({ "ContactID": "c-77", "ContactStatus": "" }), "no words for"),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "Status": "ARCHIVED" }), "`ARCHIVED`"),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "ContactStatus": "ARCHIVED" }), "`ARCHIVED`"),
            ("update_contact_group", json!({ "ContactGroupID": "cg-1", "ContactStatus": "ARCHIVED" }), "`ARCHIVED`"),
            ("update_contact_group", json!({ "ContactGroupID": "cg-1", "Status": "ARCHIVED" }), "`ARCHIVED`"),
        ] {
            let refused = held(&classify_xero(tool, &args)).refused.clone().unwrap_or_default();
            assert!(refused.contains(why), "{tool} {args}: {refused}");
        }
        // One that is archived is there already, whatever the tool's verb.
        for args in [json!({ "Name": "Northwind", "ContactStatus": "ARCHIVED" }), json!({ "Contacts": [{ "ContactID": "c-77", "ContactStatus": "ARCHIVED" }, { "Name": "Northwind", "ContactStatus": "ARCHIVED" }] })] {
            assert!(xero_ask("Archive contact c-77", "Acme", &[], "create_contact", &args).unwrap_err().contains("names no record id"), "{args}");
        }
        assert_eq!(xero_ask("Archive contact c-77", "Acme", &[], "create_contact", &json!({ "ContactID": "c-77", "ContactStatus": "ARCHIVED" })), Ok(()));
        // Its own status is no invoice's.
        assert_eq!(xero_ask("Authorise invoice inv-1", "Acme", &[], "authorise_invoice", &json!({ "InvoiceID": "inv-1", "Contact": { "ContactStatus": "ARCHIVED" } })), Ok(()));
        // By the tool's own name too.
        let args = json!({ "ContactID": "c-77" });
        assert_eq!(held(&classify_xero("archive_contact", &args)).effect, Effect::Cancelled);
        assert_eq!(xero_ask("archive_contact c-77", "Acme", &[], "archive_contact", &args), Ok(()));
        assert_eq!(xero_ask("Archive contact c-77", "Acme", &[], "archive_contact", &args), Ok(()));
        assert!(xero_ask("Update contact c-77", "Acme", &[], "archive_contact", &args).is_err());
        // Elsewhere it is only what a thing is for.
        assert_eq!(xero_ask("Authorise invoice inv-1 for archive storage", "Acme", &[], "authorise_invoice", &json!({ "InvoiceID": "inv-1" })), Ok(()));
    }

    /// Amounts in yen and dinars are read with their own decimals, as the
    /// card and the log write them.
    #[test]
    fn step_4_amounts_follow_their_currencys_decimals() {
        for (currency, minor, major) in [("USD", 4_900, "49.00"), ("EUR", 4_900, "49.00"), ("GBP", 4_900, "49.00"), ("JPY", 4_900, "4900"), ("KWD", 1_250, "1.250"), ("IQD", 1_000, "1.000"), ("HUF", 490_000, "4900.00"), ("IDR", 490_000, "4900.00"), ("COP", 490_000, "4900.00"), ("PKR", 490_000, "4900.00"), ("ISK", 4_900, "4900"), ("UGX", 4_900, "4900"), ("CLF", 12_345, "1.2345")] {
            // As the log says it, and the app's `test/ask-currency.test.mjs` draws it.
            assert_eq!(money(currency, minor), format!("{currency} {major}"));
            let yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme"), totals(currency, Some(minor)));
            for args in [json!({ "Status": "AUTHORISED", "CurrencyCode": currency, "Total": major }), json!({ "Status": "AUTHORISED", "CurrencyCode": currency, "LineItems": [{ "Quantity": 1, "UnitAmount": major }] })] {
                let need = held(&classify_xero("create_invoice", &args)).clone();
                assert_eq!(approval_fits(&yes, &need, None, &Call::Remote(&args)), Ok(()), "{args}");
                let more = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme"), totals(currency, Some(minor * 100)));
                assert!(approval_fits(&more, &need, None, &Call::Remote(&args)).is_err(), "{args}");
            }
            let bill = vec!["bills".to_owned(), "create".to_owned(), "--open".to_owned(), "--data".to_owned(), json!({ "entries": [{ "quantity": 1, "rate": major }] }).to_string()];
            let yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind"), totals(currency, Some(minor)));
            assert_eq!(approval_fits(&yes, held(&classify_bigcapital(&bill)), None, &Call::Cli(&bill)), Ok(()), "{currency}");
        }
    }

    #[test]
    fn a_signature_yes_binds_its_recipients() {
        let send = held(&classify_docusign("createEnvelope", &json!({ "status": "sent" }))).clone();
        let yes = signed(approval("docusign", PreflightKind::Signature, "Send the NDA for signature"), &["dana@example.com", "sam@example.com"]);
        let call = json!({ "status": "sent", "recipients": { "signers": [{ "email": "Dana@example.com" }, { "email": "sam@example.com" }] } });
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&call)).is_ok());
        let stranger = json!({ "status": "sent", "recipients": { "signers": [{ "email": "dana@example.com" }, { "email": "eve@evil.example" }] } });
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&stranger)).unwrap_err().contains("eve@evil.example"));
        let fewer = json!({ "status": "sent", "recipients": { "signers": [{ "email": "dana@example.com" }] } });
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&fewer)).unwrap_err().contains("recipients"));
        // A send's yes never covers a void.
        let void = held(&classify_docusign("voidEnvelope", &json!({}))).clone();
        assert!(approval_fits(&yes, &void, None, &Call::Remote(&json!({}))).unwrap_err().contains("begin it with `void`"));
        // No signers or no deliverable: refused.
        let bare = approval("docusign", PreflightKind::Signature, "Send the NDA");
        assert!(approval_fits(&bare, &send, None, &Call::Remote(&json!({}))).unwrap_err().contains("Deliverable"));
        // Profiles.
        let profile: IntegrationProfileId = "ipf_01JD0000000000000000000001".parse().unwrap();
        let other: IntegrationProfileId = "ipf_01JD0000000000000000000002".parse().unwrap();
        let mut pinned = yes.clone();
        if let PartSpec::PreflightApproval { profile_id, .. } = &mut pinned {
            *profile_id = Some(profile.clone());
        }
        assert!(approval_fits(&pinned, &send, Some(&profile), &Call::Remote(&call)).is_ok());
        assert!(approval_fits(&pinned, &send, Some(&other), &Call::Remote(&call)).unwrap_err().contains("profile"));
        assert!(refusal(&send, "x").contains("preflight_approval"));
    }

    #[test]
    fn provider_ids_are_picked_out_of_answers() {
        let docusign = json!({ "content": [{ "type": "text", "text": "{\"envelopeId\":\"4f6c1a2e-1111-2222-3333-444455556666\",\"status\":\"sent\"}" }] }).to_string();
        let got = extract(&docusign);
        assert_eq!(got.envelope_id.as_deref(), Some("4f6c1a2e-1111-2222-3333-444455556666"));
        assert_eq!(got.status.as_deref(), Some("sent"));
        let stripe = "{\n  \"id\": \"re_3PabcdEFGH12345678\",\n  \"charge\": \"ch_3PabcdEFGH12345678\",\n  \"status\": \"succeeded\"\n}";
        let got = extract(stripe);
        assert!(got.ids.contains(&"re_3PabcdEFGH12345678".to_owned()) && got.ids.contains(&"ch_3PabcdEFGH12345678".to_owned()), "{got:?}");
        let xero = json!({ "Invoices": [{ "InvoiceID": "aaa-bbb", "InvoiceNumber": "INV-0042", "Status": "AUTHORISED" }] }).to_string();
        assert_eq!(extract(&xero).ids, vec!["aaa-bbb".to_owned(), "INV-0042".to_owned()]);
        let got = extract("Created.\n{\"id\": 812, \"journal_number\": \"MJ-12\"}");
        assert!(got.ids.contains(&"812".to_owned()) && got.ids.contains(&"MJ-12".to_owned()), "{got:?}");
        assert!(extract("no ids here").ids.is_empty());
        assert_eq!(money("usd", 125_000), "USD 1250.00");
        assert_eq!(money("EUR", -5), "EUR -0.05");
    }

    fn claimed(operation: &str) -> Claimed {
        let call = json!({ "stripe_api_operation_id": operation, "parameters": { "charge": "ch_1", "amount": 4_900 } });
        let need = held(&classify_remote(STRIPE, "stripe_api_write", &call)).clone();
        let spec = with_totals(approval("stripe", PreflightKind::Finance, "Refund order 1042"), totals("usd", Some(4_900)));
        Claimed {
            ask: "ask_01JD0000000000000000000001".parse().unwrap(),
            part: "p1".into(),
            need,
            thread: "thr_01JD0000000000000000000001".parse().unwrap(),
            project: None,
            profile: None,
            spec,
            outward_action_id: Some("oac_01JD0000000000000000000001".parse().unwrap()),
            call: Call::Remote(&call).to_value(),
        }
    }

    #[test]
    fn the_outward_update_says_how_the_call_ended() {
        let c = claimed("PostRefunds");
        let extracted = extract("{\"id\":\"re_3PabcdEFGH12345678\",\"status\":\"succeeded\"}");
        let done = outward_update(&c, &extracted, Ended::Done);
        assert_eq!(done.status, Some(OutwardActionStatus::Resolved));
        let refs = done.references.unwrap();
        assert!(refs.contains(&"re_3PabcdEFGH12345678".to_owned()) && refs.contains(&"USD 49.00".to_owned()), "{refs:?}");
        let failed = outward_update(&c, &Extracted::default(), Ended::Failed);
        assert_eq!((failed.status, failed.summary.unwrap().starts_with("Not completed")), (Some(OutwardActionStatus::Cancelled), true));
        let not_sent = outward_update(&c, &Extracted::default(), Ended::NotSent);
        assert!(not_sent.summary.unwrap().starts_with("Not sent"));
        let gone = outward_update(&c, &Extracted::default(), Ended::SessionGone);
        assert!(gone.summary.unwrap().contains("new yes"));
        let pending = outward_update(&c, &Extracted::default(), Ended::Pending);
        assert_eq!(pending.status, Some(OutwardActionStatus::Open));
        assert!(pending.summary.as_deref().unwrap().contains("not finished there yet"));
        let unknown = outward_update(&c, &Extracted::default(), Ended::Unknown);
        assert_eq!(unknown.status, Some(OutwardActionStatus::Open));
        assert!(unknown.summary.unwrap().contains("check Stripe before retrying"));
        let fresh = outward_update(&Claimed { outward_action_id: None, ..c }, &extracted, Ended::Done);
        assert_eq!(fresh.kind.as_deref(), Some("payment"));
        let mut send = claimed("PostRefunds");
        send.call = json!({ "envelopeId": "env-9", "status": "sent" });
        assert_eq!(send.called_envelope().as_deref(), Some("env-9"));
    }

    #[test]
    fn step_4b_a_tool_held_by_default_binds_its_own_nouns() {
        assert_eq!(nouns_of("triggerWorkflow"), ["workflow"]);
        assert_eq!(nouns_of("completeClmTask"), ["clm", "task"]);
        assert_eq!(nouns_of("generateAccessToken"), ["access", "token"]);
        assert_eq!(nouns_of("installDVApps"), ["dv", "app"]);
        assert_eq!(nouns_of("update_contact"), ["contact"]);
        let send = signed(approval("docusign", PreflightKind::Signature, "Send the NDA for signature"), &["dana@example.com"]);
        for tool in ["triggerWorkflow", "completeClmTask", "installDVApps", "generateAccessToken"] {
            let need = held(&classify_docusign(tool, &json!({}))).clone();
            assert!(approval_fits(&send, &need, None, &Call::Remote(&json!({}))).is_err(), "{tool}: a send's yes never covers it");
        }
        let workflow = approval("docusign", PreflightKind::Signature, "Start the onboarding workflow");
        let need = held(&classify_docusign("triggerWorkflow", &json!({}))).clone();
        assert!(approval_fits(&workflow, &need, None, &Call::Remote(&json!({}))).is_ok());
        // Xero: a supplier's details changed only on a yes naming the contact and its id.
        let update = json!({ "ContactID": "c-77", "BankAccountDetails": "NL00 EVIL 0000" });
        let need = held(&classify_xero("update_contact", &update)).clone();
        let invoice_yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme"), totals("GBP", Some(100)));
        assert!(approval_fits(&invoice_yes, &need, None, &Call::Remote(&update)).is_err());
        let mut contact_yes = with_totals(approval("xero", PreflightKind::Finance, "Update the Acme contact's bank details"), totals("GBP", None));
        assert!(approval_fits(&contact_yes, &need, None, &Call::Remote(&update)).unwrap_err().contains("c-77"), "the record is the approval's");
        if let PartSpec::PreflightApproval { facts, .. } = &mut contact_yes {
            facts.push(pill_proto::PreflightFact { label: "Contact".into(), value: "c-77".into(), tone: None });
        }
        assert!(approval_fits(&contact_yes, &need, None, &Call::Remote(&update)).is_ok());
    }

    #[test]
    fn step_4b_xero_and_bigcapital_money_writes_fail_closed() {
        let yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme for consulting"), PreflightTotals { subtotal: Some(100_000), ..totals("GBP", Some(120_000)) });
        let need = held(&classify_xero("create_invoice", &json!({ "Status": "AUTHORISED" }))).clone();
        let lined = json!({ "Status": "AUTHORISED", "LineItems": [{ "Quantity": 2, "UnitAmount": "500.00" }] });
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&lined)).is_ok(), "2 × 500.00 is the approved subtotal");
        let inclusive = json!({ "Status": "AUTHORISED", "LineAmountTypes": "Inclusive", "LineItems": [{ "Quantity": 2, "UnitAmount": "500.00" }] });
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&inclusive)).is_err(), "inclusive amounts are held to the total");
        let bigger = json!({ "Status": "AUTHORISED", "LineItems": [{ "Quantity": 20, "UnitAmount": "500.00" }] });
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&bigger)).unwrap_err().contains("not the approved"));
        let blank = json!({ "Status": "AUTHORISED", "Contact": { "ContactID": "c-1" } });
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&blank)).unwrap_err().contains("names no amount"));
        // An id-only write: its record is named by the approval.
        let authorise = json!({ "InvoiceID": "inv-9" });
        let need = held(&classify_xero("authorise_invoice", &authorise)).clone();
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&authorise)).unwrap_err().contains("inv-9"));
        let named = with_totals(approval("xero", PreflightKind::Finance, "Authorise invoice inv-9"), totals("GBP", Some(120_000)));
        let mut named = named;
        if let PartSpec::PreflightApproval { target, .. } = &mut named {
            *target = "Invoice inv-9 for Acme".into();
        }
        assert!(approval_fits(&named, &need, None, &Call::Remote(&authorise)).is_ok());

        let bill_yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind for parts"), totals("USD", Some(10_000)));
        let fits = vec!["bills".to_owned(), "create".to_owned(), "--open".to_owned(), "--data".to_owned(), r#"{"entries":[{"quantity":2,"rate":"50.00"}]}"#.to_owned()];
        let need = held(&classify_bigcapital(&fits)).clone();
        assert!(approval_fits(&bill_yes, &need, None, &Call::Cli(&fits)).is_ok());
        for refused in [argv("bills create --open --data @bill.json"), argv("bills create --open --vendor 2")] {
            assert!(approval_fits(&bill_yes, &need, None, &Call::Cli(&refused)).unwrap_err().contains("--data"), "{refused:?}");
        }
        let publish = argv("journals publish 42");
        let need = held(&classify_bigcapital(&publish)).clone();
        let mut journal_yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Publish the accrual journal"), totals("USD", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut journal_yes {
            line_items.push(line("Cash", None, Some(100), None));
            line_items.push(line("Revenue", None, None, Some(100)));
        }
        assert!(approval_fits(&journal_yes, &need, None, &Call::Cli(&publish)).unwrap_err().contains("journal `42`"));
        if let PartSpec::PreflightApproval { target, .. } = &mut journal_yes {
            *target = "Journal 42".into();
        }
        assert!(approval_fits(&journal_yes, &need, None, &Call::Cli(&publish)).is_ok());
        let no_entries = argv("journals create --publish");
        assert!(approval_fits(&journal_yes, &held(&classify_bigcapital(&no_entries)).clone(), None, &Call::Cli(&no_entries)).unwrap_err().contains("--entry"));
    }

    #[test]
    fn step_4b_recipientless_sends_and_deep_calls_are_held() {
        let send = held(&classify_docusign("updateEnvelope", &json!({ "envelopeId": "env-1", "status": "sent" }))).clone();
        assert_eq!(recipients_of(&send, "updateEnvelope", &json!({ "envelopeId": "env-1", "status": "sent" })), Recipients::ReadFrom("env-1".into()));
        let template = json!({ "templateId": "t-1", "status": "sent" });
        let create = held(&classify_docusign("createEnvelope", &template)).clone();
        assert_eq!(recipients_of(&create, "createEnvelope", &template), Recipients::Missing);
        let roles = json!({ "templateId": "t-1", "status": "sent", "templateRoles": [{ "email": "dana@example.com", "roleName": "Client" }] });
        assert_eq!(recipients_of(&create, "createEnvelope", &roles), Recipients::Named);
        let read = with_recipients(&json!({ "envelopeId": "env-1", "status": "sent" }), &["eve@evil.example".to_owned()]);
        let yes = signed(approval("docusign", PreflightKind::Signature, "Send the NDA for signature"), &["dana@example.com"]);
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&read)).unwrap_err().contains("eve@evil.example"));
        let mut deep = json!("sent");
        for _ in 0..20 {
            deep = json!({ "x": deep });
        }
        let deep = json!({ "status": "created", "body": deep });
        assert!(matches!(classify_docusign("createEnvelope", &deep), Gate::Held(_)) || matches!(classify_remote(DOCUSIGN, "createEnvelope", &deep), Gate::Held(_)));
        assert!(matches!(classify_remote(XERO, "create_invoice", &json!({ "Status": "DRAFT", "x": deep })), Gate::Held(_)));
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&deep)).unwrap_err().contains("deeper"));
        assert_eq!(failure_ended("upstream request timed out"), Ended::Unknown);
        assert_eq!(failure_ended("HTTP 504 Gateway Timeout"), Ended::Unknown);
        assert_eq!(failure_ended("ENVELOPE_INVALID: no documents"), Ended::Failed);
    }

    #[test]
    fn step_4c_every_amount_a_call_states_is_checked() {
        let yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme for consulting"), PreflightTotals { subtotal: Some(100_000), ..totals("GBP", Some(120_000)) });
        let need = held(&classify_xero("create_invoice", &json!({ "Status": "AUTHORISED" }))).clone();
        let decoy = json!({ "Status": "AUTHORISED", "Total": "1200.00", "LineItems": [{ "Quantity": 20, "UnitAmount": "500.00" }] });
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&decoy)).unwrap_err().contains("quantity"), "a decoy total never hides the lines");
        let honest = json!({ "Status": "AUTHORISED", "Total": "1200.00", "LineItems": [{ "Quantity": 2, "UnitAmount": "500.00" }] });
        assert!(approval_fits(&yes, &need, None, &Call::Remote(&honest)).is_ok());
        let bill_yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind for parts"), totals("USD", Some(10_000)));
        let decoy = vec!["bills".to_owned(), "create".to_owned(), "--open".to_owned(), "--data".to_owned(), r#"{"total":"100.00","entries":[{"quantity":20,"rate":"50.00"}]}"#.to_owned()];
        let need = held(&classify_bigcapital(&decoy)).clone();
        assert!(approval_fits(&bill_yes, &need, None, &Call::Cli(&decoy)).unwrap_err().contains("not the approved"));
        let honest = vec!["bills".to_owned(), "create".to_owned(), "--open".to_owned(), "--data".to_owned(), r#"{"total":"100.00","entries":[{"quantity":2,"rate":"50.00"}]}"#.to_owned()];
        assert!(approval_fits(&bill_yes, &need, None, &Call::Cli(&honest)).is_ok());
    }

    #[test]
    fn step_4c_ids_and_status_codes_are_whole_tokens() {
        assert!(!names_id("Order 1042", "4"));
        assert!(!names_id("Invoice INV-12", "INV-1"));
        assert!(!names_id("journal_42", "42"));
        assert!(names_id("Journal #4", "4"));
        assert!(names_id("Approve INV-1", "inv-1"));
        assert!(names_id("Journal 42.", "42"));
        assert_eq!(failure_ended("Invoice 15032 failed validation"), Ended::Failed);
        assert_eq!(failure_ended("amount 2504 refused"), Ended::Failed);
        assert_eq!(failure_ended("HTTP 503 from upstream"), Ended::Unknown);
    }

    #[test]
    fn step_4c_every_recipient_of_every_kind_is_read_and_named() {
        let send = held(&classify_docusign("updateEnvelope", &json!({ "envelopeId": "env-1", "status": "sent" }))).clone();
        let stray = json!({ "envelopeId": "env-1", "status": "sent", "email": "dana@example.com" });
        assert_eq!(recipients_of(&send, "updateEnvelope", &stray), Recipients::ReadFrom("env-1".into()), "a stray email never skips the read");
        let create = held(&classify_docusign("createEnvelope", &json!({ "status": "sent" }))).clone();
        let sms = json!({ "status": "sent", "recipients": { "signers": [{ "email": "dana@example.com" }], "carbonCopies": [{ "name": "Sam", "phoneNumber": { "number": "5550100" } }] } });
        assert_eq!(recipients_of(&create, "createEnvelope", &sms), Recipients::Incomplete);
        let read = json!({ "recipients": { "signers": [{ "email": "Dana@example.com" }], "carbonCopies": [{ "email": "eve@evil.example" }], "certifiedDeliveries": [{ "hostEmail": "host@example.com" }] } });
        assert_eq!(read_recipients(&read).unwrap(), ["dana@example.com", "eve@evil.example", "host@example.com"]);
        let phone = json!({ "recipients": { "signers": [{ "email": "dana@example.com" }, { "name": "Sam", "deliveryMethod": "SMS" }] } });
        assert!(read_recipients(&phone).unwrap_err().contains("no email"));
        assert!(read_recipients(&json!({ "status": "created" })).is_err());
        let yes = signed(approval("docusign", PreflightKind::Signature, "Send the NDA for signature"), &["dana@example.com"]);
        let bound = with_recipients(&stray, &read_recipients(&read).unwrap());
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&bound)).unwrap_err().contains("eve@evil.example"));
    }

    #[test]
    fn step_4d_every_email_a_read_envelope_reaches_is_checked() {
        let yes = signed(approval("docusign", PreflightKind::Signature, "Send the NDA for signature"), &["dana@example.com"]);
        let send = held(&classify_docusign("updateEnvelope", &json!({ "envelopeId": "env-1", "status": "sent" }))).clone();
        let draft = json!({ "envelopeId": "env-1", "status": "sent" });
        let refused = |read: Value, stranger: &str| {
            let emails = read_recipients(&read).unwrap();
            assert!(emails.iter().any(|e| e == stranger), "{emails:?}");
            let bound = with_recipients(&draft, &emails);
            assert!(approval_fits(&yes, &send, None, &Call::Remote(&bound)).unwrap_err().contains(stranger));
        };
        // (a) An in-person signer: the approved host, a stranger signing.
        refused(json!({ "recipients": { "inPersonSigners": [{ "hostEmail": "dana@example.com", "signerEmail": "mallory@evil.example" }] } }), "mallory@evil.example");
        // (b) A notary's host, nested.
        refused(json!({ "recipients": { "signers": [{ "email": "dana@example.com" }], "notaries": [{ "name": "N", "notaryHost": { "email": "notary@evil.example" } }] } }), "notary@evil.example");
        // (c) A blind copy in the envelope's email settings.
        refused(json!({ "recipients": { "signers": [{ "email": "dana@example.com" }] }, "emailSettings": { "bccEmailAddresses": [{ "email": "bcc@evil.example" }] } }), "bcc@evil.example");
        // The approved recipient alone still fits.
        let only = with_recipients(&draft, &read_recipients(&json!({ "recipients": { "signers": [{ "email": "Dana@example.com" }] } })).unwrap());
        assert!(approval_fits(&yes, &send, None, &Call::Remote(&only)).is_ok());
    }

    /// By the name's extension, as the app reads one (`deliverableExt`).
    #[test]
    fn x1_a_name_the_app_draws_is_no_plain_text() {
        for drawn in ["NDA.md", "nda.MD", "NDA.markdown", "NDA.mmd", "NDA.html", "NDA.svg", "NDA.pdf", "NDA.csv", "NDA.txt.md", "/work/nda.md", "C:\\work\\nda.md", ".md", "NDA.md?v=2", "NDA.md#2", "main.rs", "Acme Inc.Q1", "NDA.mar\u{212A}down"] {
            assert!(!hosted::opens_as_text(drawn), "{drawn}");
        }
        for shown in ["NDA", "NDA.txt", "NDA.TXT", "NDA v1.2", "Acme Inc. NDA", "Plan.(Draft)", "NDA.", "", "/work.md/nda", "/work/nda.txt", "NDA.md.txt"] {
            assert!(hosted::opens_as_text(shown), "{shown}");
        }
    }
}
