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

/// Whether what a call writes says `want` as its own status, and nothing in it
/// anywhere says a live one.
fn all_drafts(args: &Value, want: &str, wrappers: &[&str], live: &[&str]) -> bool {
    !any_status_in(args, live) && record_status(args, wrappers, 0).is_some_and(|s| s.trim().eq_ignore_ascii_case(want))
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
    match integration {
        DOCUSIGN if too_deep(args) => Gate::Held(Need::signature(tool, false, false, Effect::Open, false, Some(Says::tool(tool)))),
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
        return if all_drafts(args, "created", &DOCUSIGN_WRAPPERS, &DOCUSIGN_LIVE) { Gate::Pass } else { Gate::Held(Need::signature(tool, true, true, Effect::Open, true, Some(Says::envelope_sent(true)))) };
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

const XERO_LIVE: [&str; 13] = ["SUBMITTED", "AUTHORISED", "AUTHORIZED", "PAID", "VOIDED", "DELETED", "POSTED", "SENT", "ACCEPTED", "BILLED", "INVOICED", "DECLINED", "ARCHIVED"];
const XERO_COLLECTIONS: [&str; 7] = ["invoices", "creditnotes", "quotes", "purchaseorders", "manualjournals", "banktransactions", "payments"];
const XERO_WRAPPERS: [&str; 6] = ["invoice", "creditnote", "quote", "purchaseorder", "manualjournal", "banktransaction"];
/// The writes that may stay a draft. A bank transaction has no such status in Xero.
const XERO_DRAFTABLE: [&str; 10] = [
    "createinvoice",
    "updateinvoice",
    "createcreditnote",
    "updatecreditnote",
    "createquote",
    "updatequote",
    "createpurchaseorder",
    "updatepurchaseorder",
    "createmanualjournal",
    "updatemanualjournal",
];

/// What a call may say beside the records it holds that is of none of them: whose
/// books they are in, and how the call is run. Anything else there may be a record's
/// own, which Xero may go by in place of those.
const XERO_BESIDE: [&str; 14] = [
    "tenant", "tenantid", "tenantname", "xerotenantid", "organisation", "organisationid", "organisationname", "organization", "organizationid", "organizationname", "summarizeerrors", "summariseerrors", "unitdp", "idempotencykey",
];

/// What a record comes to, which a draft says of itself alone.
const XERO_SUMS: [&str; 4] = ["total", "amount", "subtotal", "bankamount"];

/// Whether all that a Xero call writes is a draft, by each record's own `Status`,
/// spelled as Xero spells it: one it does not know is one it does not read. Where a
/// batch lists the records (`Invoices`), each says it, they are the tool's own, and
/// the call says nothing of a record beside them. No status in it anywhere is
/// another, known here or not.
fn xero_drafts(tool: &str, args: &Value) -> bool {
    let records = xero_records(tool);
    let (Some(map), [own]) = (args.as_object(), records.as_slice()) else { return false };
    let mut statuses = Vec::new();
    values_under(args, &["status", "envelopestatus"], &mut statuses, 0);
    if any_status_in(args, &XERO_LIVE) || statuses.iter().any(|status| !status.is_null() && !is_draft(status)) || misspelt(args, &["Status", "status"]).is_some() {
        return false;
    }
    let batch = |key: &str| XERO_COLLECTIONS.contains(&folded(key).as_str());
    if !map.keys().any(|key| batch(key)) {
        return xero_drafted(map, own);
    }
    map.iter().all(|(key, value)| match value {
        _ if !batch(key) => xero_beside(key, value),
        _ if !own.is(&singular(&folded(key))) => false,
        Value::Array(records) => !records.is_empty() && records.iter().all(|record| record.as_object().is_some_and(|record| xero_drafted(record, own))),
        Value::Object(record) => xero_drafted(record, own),
        _ => false,
    })
}

/// Whether one record is a draft. One held by its name (`Invoice: {…}`) says so
/// itself, with at most its id beside it; any other holds all that it writes beside
/// its status, never in the call's `body` or by a name that says nothing of it.
/// `own`: the record the tool is of.
fn xero_drafted(map: &serde_json::Map<String, Value>, own: &XeroRecord) -> bool {
    let nests = |value: &Value| value.is_object() || value.is_array();
    let held = |key: &str, value: &Value| nests(value) && XERO_WRAPPERS.contains(&folded(key).as_str());
    if map.iter().any(|(key, value)| held(key, value)) {
        return map.iter().all(|(key, value)| match value.as_object() {
            Some(record) if held(key, value) => own.is(&folded(key)) && xero_drafted(record, own),
            _ => xero_beside(key, value) || value.is_string() && own.ids.contains(&folded(key).as_str()),
        });
    }
    let statuses = given_one(map, &|key| key == "status");
    let mut statuses = statuses.into_iter().filter(|(_, status)| !status.is_null()).peekable();
    let draft = statuses.peek().is_some() && statuses.all(|(_, status)| is_draft(status));
    draft && !map.iter().any(|(key, value)| xero_hides(&folded(key), value, own, false, false))
}

/// Whether what a draft has under `key` may be a record too, which Xero may write
/// in place of the one that says it is a draft: what holds records or a call's
/// words, or anything with an id, lines or a sum of one. `line`: whether it is in
/// the draft's lines, which have amounts of their own; `other`: whether it is in a
/// part of the draft, or in a record of another kind that it names, whose bare `id`
/// is that one's.
fn xero_hides(key: &str, value: &Value, own: &XeroRecord, line: bool, other: bool) -> bool {
    let empty = value.as_object().is_none_or(serde_json::Map::is_empty) && value.as_array().is_none_or(Vec::is_empty);
    let holds = key == "items" || [&XERO_HOLDS[..], &XERO_COLLECTIONS, &XERO_WRAPPERS].iter().any(|names| names.contains(&key));
    if holds && !empty {
        return true;
    }
    let (line, one) = (line || XERO_LINED.contains(&key), singular(key));
    let other = other || XERO_PARTS.contains(&key) || !own.is(&one) && XERO_IDS.iter().any(|record| record.is(&one));
    let tells = |key: &str| {
        let its = [own.ids, own.numbers, &XERO_LINED, &XERO_SUMS].iter().any(|names| names.contains(&key));
        its || !line && ["lineamount", "unitamount"].contains(&key) || !other && ["id", "ids"].contains(&key)
    };
    match value {
        Value::Object(map) => map.iter().map(|(key, value)| (folded(key), value)).any(|(key, value)| !value.is_null() && tells(&key) || xero_hides(&key, value, own, line, other)),
        // Under the same key still, and what that is was read above.
        Value::Array(items) => items.iter().any(|item| xero_hides("", item, own, line, other)),
        _ => false,
    }
}

/// Whether what a call says beside its records is of none of them
/// ([`XERO_BESIDE`]), or is that they are drafts.
fn xero_beside(key: &str, value: &Value) -> bool {
    let key = folded(key);
    value.is_null() || key == "status" && is_draft(value) || XERO_BESIDE.contains(&key.as_str()) && !value.is_object() && !value.is_array()
}

fn is_draft(status: &Value) -> bool {
    status.as_str().is_some_and(|status| status.trim().eq_ignore_ascii_case("DRAFT"))
}

/// A Xero call's arguments with every text that is JSON opened
/// ([`hosted::opened`]), as the server may open it too. Refused where they nest
/// deeper than is read here, or a text in them is JSON that was not opened: one
/// inside too many others, one that is JSON text of JSON text, or one read by its
/// syntax alone (nested past what the parser takes, a number past what it counts),
/// which another may still open. So is one that says what opening it loses
/// ([`as_written`]).
fn xero_opened(args: &Value) -> Result<Value, String> {
    fn unopened(value: &Value) -> bool {
        match value {
            Value::Object(map) => map.values().any(unopened),
            Value::Array(items) => items.iter().any(unopened),
            Value::String(text) if text.trim_start().starts_with(['{', '[', '"']) => {
                let mut text = text.trim().to_owned();
                while let Some(inner) = Some(&text).filter(|text| text.starts_with('"')).and_then(|text| serde_json::from_str::<String>(text).ok()) {
                    text = inner.trim().to_owned();
                }
                text.starts_with(['{', '[', '"']) && serde_json::from_str::<serde::de::IgnoredAny>(&text).is_ok()
            }
            _ => false,
        }
    }
    /// Every text that is opened, and each in what it opens to.
    fn written(value: &Value) -> Result<(), String> {
        match value {
            Value::Object(map) => map.values().try_for_each(written),
            Value::Array(items) => items.iter().try_for_each(written),
            Value::String(text) if text.trim_start().starts_with(['{', '[']) => {
                let Ok(inner) = serde_json::from_str::<Value>(text.trim()) else { return Ok(()) };
                as_written(text.trim()).map_err(|why| format!("the call's JSON text {why}"))?;
                written(&inner)
            }
            _ => Ok(()),
        }
    }
    let opened = hosted::opened(args);
    if too_deep(&opened) {
        return Err(format!("the call nests deeper than {DEPTH_MOST} levels, more than Pill checks"));
    }
    if unopened(&opened) {
        return Err("the call gives JSON as text that Pill cannot read, so it cannot be checked against the approval: give it as an object or a list".into());
    }
    written(args)?;
    Ok(opened)
}

/// Xero: reads (`list*`, `get*`, `search*`, `find*`) and verified drafts
/// pass; every other write is held, unknown ones included. One whose arguments
/// cannot be read whole ([`xero_opened`]) is held for good, and a draft that brings
/// a bank account ([`XeroBanks`]) is held like any other write, as Xero changes the
/// contact there and then.
pub fn classify_xero(tool: &str, args: &Value) -> Gate {
    let args = &match xero_opened(args) {
        Ok(opened) => opened,
        Err(why) => return Gate::Held(Need::finance(XERO, tool.to_owned(), false, Effect::Resolved, None).never(why)),
    };
    let name = folded(tool);
    if ["list", "get", "search", "find"].iter().any(|p| name.starts_with(p)) {
        return Gate::Pass;
    }
    let journal = name.contains("manualjournal");
    if XERO_DRAFTABLE.contains(&name.as_str()) && XeroBanks::of(tool, args).is_empty() && xero_drafts(tool, args) {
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
/// amounts, which are refused where they come to more than is counted here.
fn approved_total(lines: &[PreflightLineItem], totals: Option<&PreflightTotals>) -> Result<Option<i64>, String> {
    if let Some(total) = totals.and_then(|t| t.total) {
        return Ok(Some(total));
    }
    let amounts: Vec<i64> = lines.iter().filter_map(|l| l.amount).collect();
    if amounts.is_empty() {
        return Ok(None);
    }
    sum_of(amounts).map(Some).map_err(|_| "its `line_items` come to an amount too large to check".to_owned())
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

/// What holds a call's own words, by none of its records' names.
const XERO_HOLDS: [&str; 6] = ["body", "data", "request", "params", "input", "payload"];

/// What holds the lines of a document.
const XERO_LINES: [&str; 2] = ["lineitems", "lines"];

/// Those, and what holds a manual journal's.
const XERO_LINED: [&str; 4] = ["lineitems", "lines", "journallines", "manualjournallines"];

/// What names a catalogue item, which Xero prices itself where its line does not.
const XERO_ITEM: [&str; 2] = ["itemcode", "item"];

/// What a line comes to and how it is taxed, as Xero's servers spell each: its own
/// name first.
const XERO_LINE_KEYS: [&[&str]; 5] = [
    &["TaxAmount", "taxAmount", "tax_amount"],
    &["TaxType", "taxType", "tax_type"],
    &["LineAmount", "lineAmount", "line_amount"],
    &["UnitAmount", "unitAmount", "unit_amount"],
    &["Quantity", "quantity"],
];

/// What a record is made of, whose own `id` is of no record a call acts on, and
/// whose `Name` is no contact's.
const XERO_PARTS: [&str; 17] = [
    "lineitems", "lines", "journallines", "manualjournallines", "tracking", "trackingcategories", "trackingoptions", "addresses", "phones", "contactpersons", "attachments", "taxcomponents", "paymentterms", "historyrecords", "brandingtheme", "brandingthemes", "taxrates",
];

/// What gives a contact away where nothing says that it is one.
const XERO_CONTACT_OWN: [&str; 12] = ["bankaccountdetails", "bankaccountnumber", "emailaddress", "firstname", "lastname", "contactstatus", "accountnumber", "taxnumber", "companynumber", "addresses", "phones", "contactpersons"];

/// Where in a Xero call an object is, which says what its bare `id` is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum XeroPlace {
    /// The call itself, or a record by its name: its own.
    Whole,
    /// Under a key that says nothing of what it holds (`records`,
    /// `invoice_data`): a record's, which the approval has to name, but which
    /// says nothing for one beside it.
    Wrapped,
    /// In a part of a record ([`XERO_PARTS`]): that part's.
    Part,
}

impl XeroPlace {
    /// Where what is under a key that is of no record is, and whether the key is
    /// only of what holds a call's words. `known`: whether the tool is of a record
    /// known here, as one that is of none is held to every id it gives; `settles`:
    /// whether it sets one record against another, whose lines are no parts of it
    /// but what it settles.
    fn inside(self, key: &str, known: bool, settles: bool) -> (XeroPlace, bool) {
        let holds = key == "items" || XERO_HOLDS.contains(&key);
        let part = known && XERO_PARTS.contains(&key) && !(settles && XERO_LINES.contains(&key));
        let place = match self {
            _ if part || self == XeroPlace::Part => XeroPlace::Part,
            XeroPlace::Whole if holds => XeroPlace::Whole,
            _ => XeroPlace::Wrapped,
        };
        (place, holds)
    }
}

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
/// given, so that what is no id is held as one no approval names. `of`:
/// the record the object is, where that is known; `whole`: whether it is one,
/// whose bare `id` is its own.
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
    /// The bare ids under a key that says nothing of what it holds
    /// ([`XeroPlace::Wrapped`]).
    wrapped: Given<'a>,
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
        let mut named = XeroNamed { bound, needs, known: settles || !own.is_empty(), strict: settles || cancels || !folded(tool).starts_with("create"), settles, allocates, takes, ids: Vec::new(), wrapped: Vec::new(), found: Vec::new(), any: false, unnamed: false, unsourced: false };
        match args {
            Value::Object(map) => {
                named.record(map, of, XeroPlace::Whole, &[]);
            }
            Value::Array(items) => named.list(("arguments", items), of, XeroPlace::Whole, true, &[]),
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
    /// record it is, where that is known; `place`: where it is; `above`: what an
    /// allocation in it takes from, as what holds it says.
    fn record(&mut self, map: &'a serde_json::Map<String, Value>, of: Option<&'static XeroRecord>, place: XeroPlace, above: &[&'static XeroRecord]) -> bool {
        let whole = place == XeroPlace::Whole;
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
        if place == XeroPlace::Wrapped {
            self.wrapped.extend(given_bare(map));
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
                    let sure = XERO_HOLDS.contains(&key.as_str());
                    let (inside, holds) = place.inside(&key, self.known, self.settles);
                    let of = of.filter(|_| holds);
                    match value {
                        Value::Object(inner) => names |= self.record(inner, of, inside, &from) && holds,
                        Value::Array(items) => self.list((said, items), of, inside, whole && sure, &from),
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
                let names = self.record(map, Some(of), XeroPlace::Whole, above);
                self.unnamed |= self.allocates && of.is("allocation") && !names;
                names
            }
            Value::Array(items) => {
                let mut names = false;
                for item in items {
                    let one = match item {
                        Value::Object(map) => self.record(map, Some(of), XeroPlace::Whole, above),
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
    /// holds a call's words (`sure`), and then each has an id. `of` and `place`:
    /// what each is, as [`XeroNamed::record`] has it; where they are the call's
    /// own, all that is no object is none that is named, and so it is beside one
    /// that is a record.
    fn list(&mut self, (key, items): (&'a str, &'a [Value]), of: Option<&'static XeroRecord>, place: XeroPlace, sure: bool, above: &[&'static XeroRecord]) {
        let (mut records, mut without) = (sure, false);
        for item in items {
            match item {
                Value::Object(map) => {
                    let before = self.ids.len();
                    let names = self.record(map, of, place, above);
                    records |= names || self.ids.len() > before || map.keys().any(|key| ["status", "contactstatus"].contains(&folded(key).as_str()));
                    without |= !names;
                }
                Value::Array(items) => self.list((key, items), of, place, sure, above),
                _ => {
                    if place == XeroPlace::Whole {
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
/// it takes back is there already. A contact's name is one too
/// ([`xero_contacts_named`], [`xero_contacts_told`]), and so is a bank account it is
/// given ([`xero_banks_named`]).
fn xero_records_named(need: &Need, args: &Value, said: &str) -> Result<(), String> {
    let tool = need.op.as_str();
    let named = XeroNamed::read(tool, need.effect == Effect::Cancelled, args);
    // What no approval could name is the call's to put right.
    let ids = || named.ids.iter().chain(&named.wrapped);
    if let Some((key, _)) = ids().find(|(_, id)| id.as_str().is_none_or(|id| id.trim().is_empty())) {
        return Err(format!("the call's `{}` is not an id: give it as text or leave it out, then call again, as no other approval changes that", cut(key, 40)));
    }
    if let Some(id) = ids().filter_map(|(_, id)| id.as_str()).find(|id| !names_id(said, id)) {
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
    if xero_makes_contacts(tool) {
        xero_contacts_named(tool, args, said)?;
    } else if !xero_records(tool).iter().any(|record| record.is("contact")) {
        xero_contacts_told(tool, args, said)?;
    }
    xero_banks_named(tool, args, said)
}

/// The bank accounts a Xero call says money goes to, each with Xero's name for its
/// key: a contact's `BankAccountDetails`, and the `BankAccountNumber` that a payment
/// is made to or a contact's payments are. An organisation's own account has a
/// `BankAccountNumber` too, which is where its money is: that is none of these.
#[derive(Default)]
struct XeroBanks<'a>(Vec<(&'static str, &'a Value)>);

impl<'a> XeroBanks<'a> {
    /// All that a call gives. Null is none.
    fn of(tool: &str, args: &'a Value) -> Given<'a> {
        let records = xero_records(tool);
        let mut banks = XeroBanks::default();
        banks.read(args, records.iter().any(|record| record.is("contact")), matches!(records.as_slice(), [record] if record.is("account")));
        banks.0
    }

    /// All that a contact gives.
    fn of_contact(contact: &'a Value) -> Given<'a> {
        let mut banks = XeroBanks::default();
        banks.read(contact, true, false);
        banks.0
    }

    /// `contact`: whether this is a contact, or in one; `ours`: whether it is an
    /// account of the organisation's own.
    fn read(&mut self, value: &'a Value, contact: bool, ours: bool) {
        match value {
            Value::Object(map) => {
                for (key, value) in map.iter().filter(|(_, value)| !value.is_null()) {
                    let key = folded(key);
                    match key.as_str() {
                        "bankaccountdetails" => self.0.push(("BankAccountDetails", value)),
                        "bankaccountnumber" if !ours => self.0.push(("BankAccountNumber", value)),
                        _ => {}
                    }
                    let one = singular(&key);
                    let payee = ["contact", "payment", "batchpayment"].contains(&one.as_str());
                    self.read(value, contact || one == "contact", !payee && (ours || !contact && one.ends_with("account")));
                }
            }
            Value::Array(items) => items.iter().for_each(|item| self.read(item, contact, ours)),
            _ => {}
        }
    }
}

/// Whether an approval says every bank account a call gives ([`XeroBanks`]), as the
/// call gives it: whose it is does not say that it changes, or to what, and the next
/// payment goes there. One left blank is none.
fn xero_banks_named(tool: &str, args: &Value, said: &str) -> Result<(), String> {
    for (key, bank) in XeroBanks::of(tool, args) {
        let Some(account) = bank.as_str() else {
            return Err(format!("the call's `{key}` (`{}`) is not text: give it as text or leave it out, then call again, as no other approval changes that", cut(&bank.to_string(), 40)));
        };
        if !account.trim().is_empty() && !names_id(said, account) {
            return Err(format!("it does not say the `{key}` `{}` in its `action`, `target` or `facts`: that is the bank account the money goes to, now or from then on, so say it in the approval as the call gives it, or leave it out", cut(account.trim(), 80)));
        }
    }
    Ok(())
}

/// Whether a Xero tool makes contacts, and nothing else.
fn xero_makes_contacts(tool: &str) -> bool {
    folded(tool).starts_with("create") && matches!(xero_records(tool).as_slice(), [record] if record.is("contact"))
}

/// Whether an approval names every contact a call makes, by its `Name`: Xero
/// changes the one that has that name already, its bank account too, and makes
/// one only where none does. One that gives its id or its number may leave its
/// name out.
fn xero_contacts_named(tool: &str, args: &Value, said: &str) -> Result<(), String> {
    let mut made = ContactsMade::default();
    made.read(args, XeroPlace::Whole);
    if let Some((key, _)) = made.names.iter().chain(&made.wrapped).find(|(_, name)| name.as_str().is_none_or(|name| name.trim().is_empty())) {
        return Err(format!("the call's `{}` is not a contact's name: give it as text, then call again, as no other approval changes that", cut(key, 40)));
    }
    if made.nameless || made.loose || !made.any {
        return Err(format!("`{tool}` gives no `Name` for a contact it makes, to check against the approval: give each its own"));
    }
    let unsaid = |given: &Given<'_>| given.iter().filter_map(|(key, name)| Some((cut(key, 40), name.as_str()?))).find(|(_, name)| !names_id(said, name)).map(|(key, name)| (key, cut(name, 80)));
    if let Some((_, name)) = unsaid(&made.names) {
        return Err(format!("it does not name the contact `{name}` in its `action`, `target` or `facts`: Xero changes the contact that has that name already"));
    }
    match unsaid(&made.wrapped) {
        Some((key, name)) => Err(format!("it does not name `{name}` in its `action`, `target` or `facts`: Pill checks every `{key}` in a contact-creation call, so name it in the approval or leave it out")),
        None => Ok(()),
    }
}

/// Whether an approval names every contact that a call of a tool of other
/// records gives by a name: Xero goes by it, and may change that contact or make
/// one. One given by its id alone says only whose the record is, unless it brings
/// a bank account: then the approval names every id it gives too, whatever name is
/// beside it, as Xero goes by the id first.
fn xero_contacts_told(tool: &str, args: &Value, said: &str) -> Result<(), String> {
    let mut told = ContactsTold { call: Some(args), settles: xero_settles(tool), ..ContactsTold::default() };
    told.read(args, false, false, false);
    if let Some((key, _)) = told.names.iter().find(|(_, name)| name.as_str().is_none_or(|name| name.trim().is_empty())) {
        return Err(format!("the call's `{}` is not a contact's name: give it as text or leave it out, then call again, as no other approval changes that", cut(key, 40)));
    }
    if let Some(name) = told.names.iter().filter_map(|(_, name)| name.as_str()).find(|name| !names_id(said, name)) {
        return Err(format!("it does not name the contact `{}` in its `action`, `target` or `facts`: Xero goes by that name, so name it in the approval or leave it out", cut(name, 80)));
    }
    for banked in &told.banked {
        if let Some((key, id)) = banked.ids.iter().find(|(_, id)| !id.as_str().is_some_and(|id| names_id(said, id))) {
            let id = id.as_str().map_or_else(|| id.to_string(), str::to_owned);
            return Err(format!("the call gives a contact's `{}` with its `{}` `{}`, which the approval does not name in its `action`, `target` or `facts`: Xero changes the contact with that id, whatever name is beside it, so name the id too, or leave the bank account out", banked.key, cut(key, 40), cut(&id, 80)));
        }
        if !banked.told {
            return Err(format!("the call gives a contact's `{}`, and neither its `Name` nor an id of it that the approval names in its `action`, `target` or `facts`: name the contact, or leave its bank account out", banked.key));
        }
    }
    Ok(())
}

/// The contacts that a call of a tool of other records gives.
#[derive(Default)]
struct ContactsTold<'a> {
    /// The whole call.
    call: Option<&'a Value>,
    /// What holds the object that is read, outermost first.
    above: Vec<&'a serde_json::Map<String, Value>>,
    /// Whether the tool sets one record against another, whose lines are no parts
    /// of it ([`XeroPlace::inside`]).
    settles: bool,
    /// Their names, each with its key, and any `ContactName` beside them.
    names: Given<'a>,
    /// Whose each bank account is.
    banked: Vec<ContactBanked<'a>>,
}

/// What says whose a bank account is: all that the contact it is in gives, or,
/// where it is in none, all that is beside it.
#[derive(Default)]
struct ContactBanked<'a> {
    /// The key it is under ([`XeroBanks`]).
    key: &'a str,
    /// Whether that says it, by an id or by a name, itself one of
    /// [`ContactsTold::names`].
    told: bool,
    /// Every id and number it may go by, each with its key as it is given: those
    /// there and those of what holds the contact, or, where it is in none, any in
    /// the call. Null is none.
    ids: Given<'a>,
}

/// The ids and numbers of a contact that an object gives, and one it gives as plain
/// text (`Contact: "c-7"`). `its`: whether its bare `id` may be the contact's.
fn contact_ids(map: &serde_json::Map<String, Value>, its: bool) -> Given<'_> {
    let is_id = |key: &str| key == "contactid" || key == "contactnumber" || its && key == "id";
    let is_contact = |key: &str| key == "contact" || key == "contacts";
    let plain = given_one(map, &is_contact).into_iter().flat_map(|(key, value)| value.as_array().map_or_else(|| vec![(key, value)], |all| all.iter().map(|one| (key, one)).collect()));
    let plain = plain.filter(|(_, one)| !one.is_object() && !one.is_array());
    given_one(map, &is_id).into_iter().chain(given_many(map, &is_id)).chain(plain).filter(|(_, id)| !id.is_null()).collect()
}

impl<'a> ContactsTold<'a> {
    /// `contact`: whether it is one, or a list of them; `within`: whether it is in
    /// a contact whose bank account is looked for already; `part`: whether it is in
    /// a part of a record ([`XERO_PARTS`]).
    fn read(&mut self, value: &'a Value, contact: bool, within: bool, part: bool) {
        match value {
            Value::Object(map) => {
                let mut names = given_one(map, &|key| key == "contactname" && (contact || !part) || key == "name" && contact);
                names.retain(|(_, name)| !name.is_null());
                self.names.extend(names);
                // Outside a contact, a `BankAccountNumber` is a payment's.
                let bank = if within {
                    None
                } else if contact {
                    XeroBanks::of_contact(value).first().map(|(key, _)| *key)
                } else {
                    field_of(map, "bankaccountdetails").map(|_| "BankAccountDetails")
                };
                if let Some(key) = bank {
                    let mut banked = ContactBanked { key, ..ContactBanked::default() };
                    banked.read(value, contact, contact, part);
                    if contact {
                        banked.ids.extend(self.above.iter().flat_map(|map| contact_ids(map, false)));
                    } else if let Some(call) = self.call {
                        // Nothing says which contact it goes to but what the call gives.
                        let mut all = ContactBanked::default();
                        all.read(call, false, false, false);
                        banked.ids = all.ids;
                    }
                    self.banked.push(banked);
                }
                self.above.push(map);
                for (key, value) in map {
                    let key = folded(key);
                    // What only holds a contact's words is that contact still.
                    let holds = contact && (key == "items" || XERO_HOLDS.contains(&key.as_str()));
                    let parts = XERO_PARTS.contains(&key.as_str()) && !(self.settles && XERO_LINES.contains(&key.as_str()));
                    let another = singular(&key) == "contact";
                    self.read(value, holds || another, !another && (within || contact), part || parts);
                }
                self.above.pop();
            }
            Value::Array(items) => items.iter().for_each(|item| self.read(item, contact, within, part)),
            _ => {}
        }
    }
}

impl<'a> ContactBanked<'a> {
    /// `contact`: whether it is one, or only holds its words; `its`: whether a bare
    /// `id` in it may be the contact's; `part`: whether it is in a part of a record,
    /// whose names are no contact's.
    fn read(&mut self, value: &'a Value, contact: bool, its: bool, part: bool) {
        match value {
            Value::Object(map) => {
                let ids = contact_ids(map, its);
                self.told |= !ids.is_empty();
                self.ids.extend(ids);
                self.told |= !part && (field_of(map, "contactname").is_some() || contact && field_of(map, "name").is_some());
                for (key, value) in map {
                    let key = folded(key);
                    let one = singular(&key);
                    let another = one == "contact";
                    let holds = key == "items" || XERO_HOLDS.contains(&key.as_str());
                    let parts = XERO_PARTS.contains(&key.as_str());
                    let other = parts || XERO_IDS.iter().any(|record| record.is(&one));
                    self.read(value, another || contact && holds, another || its && (holds || !other), part || parts);
                }
            }
            Value::Array(items) => items.iter().for_each(|item| self.read(item, contact, its, part)),
            _ => {}
        }
    }
}

/// The contacts in what a call that makes them gives, read from the same places
/// as its ids are ([`XeroNamed::record`]).
#[derive(Default)]
struct ContactsMade<'a> {
    /// Their names, each with its key. Never one of a contact's groups' or its
    /// persons'.
    names: Given<'a>,
    /// Those under a key that says nothing of what it holds
    /// ([`XeroPlace::Wrapped`]), which may be no contact's.
    wrapped: Given<'a>,
    /// Whether one of them is told by a name, an id or a number.
    any: bool,
    /// Whether one in a list, or by a contact's own key, is not.
    nameless: bool,
    /// Whether what only a contact has is given where none is told, there or by
    /// what holds it.
    loose: bool,
}

impl<'a> ContactsMade<'a> {
    /// Reads an object or a list, and whether what it is of is told.
    fn read(&mut self, value: &'a Value, place: XeroPlace) -> bool {
        match value {
            Value::Object(map) => self.one(map, place),
            Value::Array(items) => {
                let (mut told, mut without) = (false, false);
                for item in items {
                    let one = match item {
                        Value::Object(_) | Value::Array(_) => self.read(item, place),
                        // An id, held to the approval as one.
                        _ => place == XeroPlace::Whole && !item.is_null(),
                    };
                    told |= one;
                    without |= !one;
                }
                self.any |= told;
                self.nameless |= without && (told || place == XeroPlace::Whole);
                told
            }
            _ => false,
        }
    }

    fn one(&mut self, map: &'a serde_json::Map<String, Value>, place: XeroPlace) -> bool {
        let whole = place == XeroPlace::Whole;
        let own = given_one(map, &|key| ["name", "contactname"].contains(&key));
        let numbered = |contact: &'static XeroRecord| !given_ids(map, contact, Some(contact), true).is_empty();
        let loose = self.loose;
        let mut told = whole && (!own.is_empty() || XERO_IDS.iter().filter(|record| record.is("contact")).any(numbered));
        match place {
            XeroPlace::Whole => self.names.extend(own),
            XeroPlace::Wrapped => self.wrapped.extend(own),
            XeroPlace::Part => {}
        }
        for (key, value) in map {
            let key = folded(key);
            let one = singular(&key);
            match XERO_IDS.iter().find(|record| record.is(&one)) {
                Some(record) if record.is("contact") => {
                    // By itself it is an id, held to the approval as one.
                    let named = if value.is_object() || value.is_array() { self.read(value, XeroPlace::Whole) } else { !value.is_null() };
                    self.nameless |= !named && !value.is_null();
                    told |= named;
                }
                Some(record) if !record.is("item") => {}
                _ => {
                    let (inside, holds) = place.inside(&key, true, false);
                    told |= self.read(value, inside) && holds;
                }
            }
        }
        self.any |= told;
        if told {
            self.loose = loose;
        } else if whole {
            self.loose |= map.iter().any(|(key, value)| !value.is_null() && XERO_CONTACT_OWN.contains(&folded(key).as_str()));
        }
        told
    }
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

/// What an object gives under `key`, however it is spelled. Null is nothing.
fn field_of<'a>(map: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a Value> {
    map.iter().find(|(k, v)| folded(k) == key && !v.is_null()).map(|(_, v)| v)
}

/// The first key anywhere in `value` that is one of `ways`, spelled as none of
/// them, with a value: a server that knows the others drops it, so what it says of
/// the amounts would be read here and nowhere else.
fn misspelt<'a>(value: &'a Value, ways: &[&str]) -> Option<&'a str> {
    match value {
        Value::Object(map) => map.iter().find_map(|(key, value)| {
            let wrong = !value.is_null() && !ways.contains(&key.as_str()) && ways.iter().any(|way| folded(way) == folded(key));
            if wrong { Some(key.as_str()) } else { misspelt(value, ways) }
        }),
        Value::Array(items) => items.iter().find_map(|item| misspelt(item, ways)),
        _ => None,
    }
}

/// The first key of an object that is one of `keys` it gives already, spelled
/// another way (`Amount`, `amount`).
fn given_twice<'a>(map: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    let mut seen = Vec::new();
    for (key, _) in map.iter().filter(|(_, v)| !v.is_null()) {
        let name = folded(key);
        if keys.contains(&name.as_str()) {
            if seen.contains(&name) {
                return Some(key);
            }
            seen.push(name);
        }
    }
    None
}

/// The first key an object anywhere in a Xero call gives an amount, or how it is
/// taxed, under again
/// ([`given_twice`]): which of them Xero is sent is not known here, and one may
/// take from the other what it adds.
fn stated_twice(value: &Value) -> Option<&str> {
    const SAID: [&str; 11] = ["total", "amount", "lineamount", "subtotal", "bankamount", "taxamount", "totaltax", "discountrate", "discountamount", "lineamounttypes", "taxtype"];
    match value {
        Value::Object(map) => given_twice(map, &SAID).or_else(|| map.values().find_map(stated_twice)),
        Value::Array(items) => items.iter().find_map(stated_twice),
        _ => None,
    }
}

/// The names whose value says what a document comes to, folded: an object that
/// gives one of them twice in two spellings says two things ([`as_written`]).
const WRITTEN_ONCE: [&str; 32] = [
    "total", "amount", "subtotal", "lineamount", "unitamount", "bankamount", "quantity", "rate", "tax", "taxamount", "totaltax", "taxtype", "taxrateid", "taxcode", "isinclusivetax", "lineamounttypes", "discount", "discountrate", "discountamount", "discounttype", "adjustment", "currency",
    "currencycode", "currencyrate", "exchangerate", "entries", "lines", "items", "lineitems", "journallines", "itemcode", "item",
];

/// Holds a JSON text, whose syntax is checked already, to what [`Value`] keeps of
/// it: a name given again loses what it said before, and a number with too many
/// figures, or too near nought, is rounded. Refused: an object that repeats a name
/// it gave a value, or gives one of [`WRITTEN_ONCE`] a value in two spellings (null
/// is none); a number that is not kept as it is written; and one that nests deeper
/// than is read here. `Err` is what the text does, to follow what it is called.
fn as_written(text: &str) -> Result<(), String> {
    Written { text, at: 0 }.value(0).map(drop)
}

/// A JSON text, and how far it is read.
struct Written<'a> {
    text: &'a str,
    at: usize,
}

impl Written<'_> {
    /// The first byte of what comes next.
    fn peek(&mut self) -> Option<u8> {
        let rest = self.text.as_bytes().get(self.at..)?;
        self.at += rest.iter().take_while(|byte| b" \t\r\n,:".contains(byte)).count();
        self.text.as_bytes().get(self.at).copied()
    }

    /// Takes the string that comes next, in its quotes.
    fn quoted(&mut self) -> &str {
        let (from, bytes) = (self.at, self.text.as_bytes());
        self.at += 1;
        while let Some(byte) = bytes.get(self.at).filter(|byte| **byte != b'"') {
            self.at += if *byte == b'\\' { 2 } else { 1 };
        }
        self.at += 1;
        self.text.get(from..self.at).unwrap_or_default()
    }

    /// Takes the value that comes next, and whether it is null.
    fn value(&mut self, depth: usize) -> Result<bool, String> {
        if depth > DEPTH_MOST {
            return Err(format!("nests deeper than {DEPTH_MOST} levels, more than Pill checks"));
        }
        match self.peek() {
            Some(b'{') => {
                self.at += 1;
                let (mut spelled, mut names) = (BTreeSet::new(), BTreeSet::new());
                while self.peek() == Some(b'"') {
                    let key: String = serde_json::from_str(self.quoted()).map_err(|_| "gives a name that cannot be read, so it cannot be checked against the approval".to_owned())?;
                    let null = self.value(depth + 1)?;
                    let name = folded(&key);
                    if spelled.contains(&key) || !null && WRITTEN_ONCE.contains(&name.as_str()) && !names.insert(name) {
                        return Err(format!("gives `{}` twice in one place, so it cannot be checked against the approval: give it once", cut(&key, 40)));
                    }
                    if !null {
                        spelled.insert(key);
                    }
                }
                self.at += 1;
                Ok(false)
            }
            Some(b'[') => {
                self.at += 1;
                while self.peek().is_some_and(|byte| byte != b']') {
                    self.value(depth + 1)?;
                }
                self.at += 1;
                Ok(false)
            }
            Some(b'"') => {
                self.quoted();
                Ok(false)
            }
            Some(first) => {
                let rest = self.text.get(self.at..).unwrap_or_default();
                let word = &rest[..rest.find([' ', '\t', '\r', '\n', ',', ':', ']', '}']).unwrap_or(rest.len()).max(1)];
                self.at += word.len();
                let kept = || word.parse::<serde_json::Number>().ok().and_then(|kept| decimal(&kept.to_string()));
                if (first == b'-' || first.is_ascii_digit()) && (decimal(word).is_none() || decimal(word) != kept()) {
                    return Err(format!("gives the number `{}`, which is too long, too large or too small to be read as it is written, so it cannot be checked against the approval: give it with fewer figures", cut(word, 40)));
                }
                Ok(word == "null")
            }
            None => Ok(false),
        }
    }
}

/// A number as it is written: whether it is below nought, its figures with no
/// noughts at either end, and how many follow them (below nought, how many of them
/// are decimals). Nought is always the same. None: its exponent is past counting.
fn decimal(text: &str) -> Option<(bool, String, i64)> {
    let (number, exponent) = text.split_once(['e', 'E']).unwrap_or((text, "0"));
    let size = number.trim_start_matches(['+', '-']);
    let (whole, part) = size.split_once('.').unwrap_or((size, ""));
    let figures = format!("{whole}{part}");
    let said = figures.trim_end_matches('0');
    if said.is_empty() {
        return Some((false, String::new(), 0));
    }
    let after = exponent.parse::<i64>().ok()?.checked_add((figures.len() - said.len()) as i64 - part.len() as i64)?;
    Some((number.starts_with('-'), said.trim_start_matches('0').to_owned(), after))
}

/// The decimals of a quantity that Xero keeps.
const QUANTITY_DIGITS: u32 = 4;
/// The decimals of a unit price that Xero keeps, in any currency, unless it is
/// asked for more (`unitdp`). Whether a tool passes that on is not known here, so
/// no call is taken at its word: to these, a price is the same either way.
const UNIT_DIGITS: u32 = 2;

/// An amount, a quantity or a price a call gives under `key`, as it is written,
/// in units of the last of `digits` decimals: never rounded, so one that says more
/// than those is refused (`more`: what to do about that). So is one that is there
/// and cannot be read, never passed over for another that can.
fn exact_of(key: &str, value: &Value, digits: u32, more: &str) -> Result<i64, String> {
    if minor_of(value, digits).is_none() {
        return Err(format!("the call's `{key}` is not a plain number (`{}`), so it cannot be checked against the approval: give it as one (`1250.00`), or leave it out", cut(&value.to_string(), 40)));
    }
    let text = value.as_str().map_or_else(|| value.to_string(), |s| s.trim().to_owned());
    // What is said stands for itself with this many noughts after it, in those units.
    let large = || format!("the call's `{key}` is too large to check against the approval (`{}`)", cut(&value.to_string(), 40));
    let (below, said, after) = decimal(&text).ok_or_else(large)?;
    if said.is_empty() {
        return Ok(0);
    }
    let noughts = after.saturating_add(i64::from(digits));
    if noughts < 0 {
        return Err(format!("the call's `{key}` has more decimals than the {digits} it is read to (`{}`), so it cannot be checked against the approval{more}", cut(&value.to_string(), 40)));
    }
    let size = u32::try_from(noughts).ok().and_then(|n| 10i64.checked_pow(n)).and_then(|by| said.parse::<i64>().ok()?.checked_mul(by)).ok_or_else(large)?;
    Ok(if below { -size } else { size })
}

/// `Quantity × UnitAmount` in minor units of a currency with `digits`: only what
/// the line comes to is rounded, a half away from zero. None: it is past what is
/// counted here.
fn priced_at(quantity: i64, unit: i64, digits: u32) -> Option<i64> {
    rounded(quantity, unit, (QUANTITY_DIGITS + UNIT_DIGITS).checked_sub(digits)?)
}

/// A product with its last `spare` decimals rounded off, a half away from zero.
/// None: it is past what is counted here.
fn rounded(quantity: i64, unit: i64, spare: u32) -> Option<i64> {
    let product = i128::from(quantity) * i128::from(unit);
    let one = 10u128.checked_pow(spare)?;
    let size = i64::try_from((product.unsigned_abs() + one / 2) / one).ok()?;
    Some(if product < 0 { -size } else { size })
}

/// The sum, in minor units, of what a call's line items come to: each one's
/// `Quantity × UnitAmount`, or its `LineAmount` where it gives no price; one
/// that gives both has to say the same by either, as Xero may go by either.
/// None: no line says what it comes to. One that says only how many is refused
/// beside any that does, as nothing here knows what it adds, but for none at all
/// (`Quantity: 0`, a note). So is a price anywhere else, a `LineAmount` below zero
/// anywhere else, and a list that comes to less than nothing, by all its lines or
/// by the `LineAmount`s in it: no document does, and it would hide another. Its
/// `TaxAmount`s are held to the same. One that names a catalogue item and no
/// price is refused whatever is beside it, as Xero then prices it itself, and so is
/// an item named anywhere but in a line, unless the tool is of items (`items`).
fn lines_sum(args: &Value, digits: u32, items: bool) -> Result<Option<i64>, String> {
    // An empty text names none.
    let named = |item: &Value| !item.is_null() && item.as_str().is_none_or(|item| !item.trim().is_empty());
    let unread = || "the call's `LineItems` is not a list of line items, so it cannot be checked against the approval".to_owned();
    let mut lists = Vec::new();
    values_under(args, &XERO_LINES[..1], &mut lists, 0);
    let mut lined = Vec::new();
    for list in lists.into_iter().filter(|list| !list.is_null()) {
        let lines = list.as_array().ok_or_else(unread)?;
        lined.push(lines.iter().map(Value::as_object).collect::<Option<Vec<_>>>().ok_or_else(unread)?);
    }
    // `lines` may be an address's too, which say no amount: a list that does is
    // of line items alone.
    let mut others = Vec::new();
    values_under(args, &XERO_LINES[1..], &mut others, 0);
    for list in others {
        let Some(lines) = list.as_array() else { continue };
        if let Some(lines) = lines.iter().map(Value::as_object).collect::<Option<Vec<_>>>() {
            lined.push(lines);
            continue;
        }
        let mut amounts = Vec::new();
        values_under(list, &["lineamount", "unitamount", "taxamount", "discountrate", "discountamount", XERO_ITEM[0], XERO_ITEM[1]], &mut amounts, 0);
        if amounts.iter().any(|amount| !amount.is_null()) {
            return Err("the call's `lines` gives items or amounts and is not a list of line items alone, so it cannot be checked against the approval".into());
        }
    }

    let finer = ": Xero may round it, so send the line as `Quantity: 1` with its total as the `UnitAmount`, or with its total as the `LineAmount` and no `UnitAmount`";
    let (mut sums, mut prices, mut unpriced, mut below) = (Vec::new(), 0, false, false);
    let (mut minuses, mut tax_minuses, mut tax_below, mut coded) = (0, 0, false, 0);
    for lines in lined {
        let (mut amounts, mut given, mut taxes) = (Vec::new(), Vec::new(), Vec::new());
        for map in lines {
            let field = |key: &str, read: &dyn Fn(&str, &Value) -> Result<i64, String>| {
                let mut given = map.iter().filter(|(k, v)| folded(k) == key && !v.is_null());
                match (given.next(), given.next()) {
                    (_, Some((k, _))) => Err(format!("a line item gives its `{}` twice, so it cannot be checked against the approval", cut(k, 40))),
                    (Some((k, v)), None) => read(k, v).and_then(|amount| sum_of([amount])).map(Some),
                    (None, None) => Ok(None),
                }
            };
            let quantity = field("quantity", &|key, value| exact_of(key, value, QUANTITY_DIGITS, ""))?;
            let unit = field("unitamount", &|key, value| exact_of(key, value, UNIT_DIGITS, finer))?;
            let amount = field("lineamount", &|key, value| exact_of(key, value, digits, ""))?;
            let tax = field("taxamount", &|key, value| exact_of(key, value, digits, ""))?;
            let codes = map.iter().filter(|(k, v)| XERO_ITEM.contains(&folded(k).as_str()) && named(v)).count();
            coded += codes;
            if unit.is_none() && amount.is_none() && codes > 0 {
                return Err("a line item names its `ItemCode` or `Item` and no price: Xero prices it from its catalogue, so it cannot be checked against the approval: give the line its `UnitAmount` or `LineAmount`".into());
            }
            minuses += usize::from(amount.is_some_and(|amount| amount < 0));
            tax_minuses += usize::from(tax.is_some_and(|tax| tax < 0));
            given.extend(amount);
            taxes.extend(tax);
            match (quantity, unit, amount) {
                (quantity, Some(unit), amount) => {
                    prices += 1;
                    let quantity = quantity.unwrap_or(10i64.pow(QUANTITY_DIGITS));
                    let comes_to = priced_at(quantity, unit, digits).ok_or("the call has a line item too large to check against the approval")?;
                    if amount.is_some_and(|amount| amount != comes_to) {
                        return Err("a line item's `LineAmount` is not its `Quantity` × `UnitAmount`, so it cannot be checked against the approval: make them agree, or leave one out".into());
                    }
                    amounts.push(comes_to);
                }
                (_, None, Some(amount)) => amounts.push(amount),
                (Some(quantity), None, None) => unpriced |= quantity != 0,
                (None, None, None) => {}
            }
        }
        if !amounts.is_empty() {
            let sum = sum_of(amounts)?;
            below |= sum < 0 || sum_of(given)? < 0;
            sums.push(sum);
        }
        tax_below |= sum_of(taxes)? < 0;
    }
    let mut everywhere = Vec::new();
    values_under(args, &["unitamount"], &mut everywhere, 0);
    if everywhere.iter().filter(|price| !price.is_null()).count() != prices {
        return Err("the call gives a `UnitAmount` outside its `LineItems`, so it cannot be checked against the approval".into());
    }
    let mut everywhere = Vec::new();
    values_under(args, &XERO_ITEM, &mut everywhere, 0);
    if !items && everywhere.into_iter().filter(|item| named(item)).count() != coded {
        return Err("the call gives an `ItemCode` or `Item` outside its `LineItems`, where Xero may price it from its catalogue, so it cannot be checked against the approval: give each in a line of `LineItems`, with its `UnitAmount` or `LineAmount`".into());
    }
    for (key, minuses) in [("LineAmount", minuses), ("TaxAmount", tax_minuses)] {
        let mut everywhere = Vec::new();
        values_under(args, &[folded(key).as_str()], &mut everywhere, 0);
        let everywhere = everywhere.into_iter().filter(|v| !v.is_null()).map(|v| exact_of(key, v, digits, "")).collect::<Result<Vec<_>, _>>()?;
        if everywhere.iter().filter(|amount| **amount < 0).count() != minuses {
            return Err(format!("the call gives a negative `{key}` outside its `LineItems`, so it cannot be checked against the approval"));
        }
    }
    let sum = sum_of(sums.iter().copied())?;
    if unpriced && !sums.is_empty() {
        return Err("a line item gives a `Quantity` and no `UnitAmount` beside others that say what they come to, so it cannot be checked against the approval: give each its price".into());
    }
    if below {
        return Err("the call has line items, or `LineAmount`s in them, that come to less than nothing, so they cannot be checked against the approval".into());
    }
    if tax_below {
        return Err("the call has line items whose `TaxAmount`s come to less than nothing, so they cannot be checked against the approval".into());
    }
    Ok((!sums.is_empty()).then_some(sum))
}

/// Refuses what a call gives, wherever it is, that changes what its lines come to
/// and that an approval has nowhere to show: a discount, an adjustment. Each of
/// `keys` is null or nought exactly, however it is written; `exact`: how many
/// decimals one that is an amount is read to; `instead`: what to do about it.
fn undiscounted(args: &Value, keys: &[(&str, Option<u32>)], instead: &str) -> Result<(), String> {
    for (key, exact) in keys {
        let digits = exact.unwrap_or(0);
        let mut found = Vec::new();
        values_under(args, &[folded(key).as_str()], &mut found, 0);
        for value in found.into_iter().filter(|v| !v.is_null()) {
            match exact_of(key, value, digits, "") {
                Ok(0) => {}
                // A rate that is a number and not nought is refused as one, however fine.
                Err(why) if exact.is_some() || minor_of(value, digits).is_none() => return Err(why),
                _ => return Err(format!("the call gives a `{key}` (`{}`), which the approval cannot show: {instead}, and leave `{key}` out or give it as `0`", cut(&value.to_string(), 40))),
            }
        }
    }
    Ok(())
}

/// How a Xero document's line amounts stand to its tax: its `LineAmountTypes`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LineTax {
    /// Xero adds the tax to them.
    Exclusive,
    /// They hold it.
    Inclusive,
    NoTax,
}

impl LineTax {
    fn of(value: &Value) -> Result<LineTax, String> {
        let kinds = [("exclusive", LineTax::Exclusive), ("inclusive", LineTax::Inclusive), ("notax", LineTax::NoTax)];
        let kind = value.as_str().and_then(|said| kinds.into_iter().find(|(name, _)| said.eq_ignore_ascii_case(name)));
        kind.map(|(_, kind)| kind).ok_or_else(|| format!("the call's `LineAmountTypes` (`{}`) is none of `Exclusive`, `Inclusive` and `NoTax`, so it cannot be checked against the approval", cut(&value.to_string(), 40)))
    }
}

/// How the line amounts of every document in a Xero call stand to their tax. Only
/// a document's own word for it counts, or what Xero takes where it has none: one
/// anywhere else (a text that opens to it, a line) is refused, and so are documents
/// that differ, as one would then hide what Xero adds to another; and one whose key
/// Xero would not know ([`misspelt`]).
fn xero_line_tax(tool: &str, args: &Value) -> Result<LineTax, String> {
    const KEY: &str = "lineamounttypes";
    let records = xero_records(tool);
    let of = |names: &[&str]| records.iter().any(|record| record.one_of(names));
    let unsaid = if of(&["manualjournal"]) {
        LineTax::NoTax
    } else if of(&["banktransaction", "prepayment", "overpayment"]) && !of(&["repeatinginvoice", "invoice", "creditnote", "quote", "purchaseorder"]) {
        LineTax::Inclusive
    } else {
        LineTax::Exclusive
    };
    if let Some(key) = misspelt(args, &["LineAmountTypes", "lineAmountTypes", "line_amount_types"]) {
        return Err(format!("the call gives `{}`, which Xero does not read: spell it `LineAmountTypes`, or leave it out", cut(key, 40)));
    }
    let mut everywhere = Vec::new();
    values_under(args, &[KEY], &mut everywhere, 0);
    everywhere.retain(|kind| !kind.is_null());
    everywhere.iter().try_for_each(|kind| LineTax::of(kind).map(drop))?;
    let mut documents = Vec::new();
    xero_documents(args, &records, &mut documents);
    if documents.iter().filter(|document| field_of(document, KEY).is_some()).count() != everywhere.len() {
        return Err("the call gives `LineAmountTypes` outside the document it is of, so it cannot be checked against the approval: give it beside that document's `LineItems`, or leave it out".into());
    }
    let mut kinds = documents.into_iter().map(|document| field_of(document, KEY).map_or(Ok(unsaid), LineTax::of)).collect::<Result<Vec<_>, _>>()?;
    kinds.dedup();
    match kinds.as_slice() {
        [] => Ok(unsaid),
        [kind] => Ok(*kind),
        _ => Err("the call's documents do not all have the same `LineAmountTypes`, so what Xero adds to each cannot be checked against the approval: give each the same one, or make one call per document".into()),
    }
}

/// The documents in a Xero call that have lines, or say how those are taxed: the
/// call itself, or what is under a name of what holds its words or a record
/// ([`XERO_HOLDS`], [`XERO_WRAPPERS`], [`XERO_COLLECTIONS`], the tool's own).
/// What is under any other is of the document it is in.
fn xero_documents<'a>(value: &'a Value, own: &[&XeroRecord], out: &mut Vec<&'a serde_json::Map<String, Value>>) {
    const LINED: [&str; 8] = ["lineamounttypes", "lineitems", "journallines", "manualjournallines", "lineamount", "unitamount", "taxamount", "taxtype"];
    match value {
        Value::Object(map) => {
            let mut lined = false;
            for (key, value) in map.iter().filter(|(_, v)| !v.is_null()) {
                let key = folded(key);
                let named = [&XERO_HOLDS[..], &XERO_WRAPPERS, &XERO_COLLECTIONS].iter().any(|names| names.contains(&key.as_str())) || own.iter().any(|record| record.is(&singular(&key)));
                if named && (value.is_object() || value.is_array()) {
                    xero_documents(value, own, out);
                    continue;
                }
                let mut said = Vec::new();
                values_under(value, &LINED, &mut said, 0);
                lined |= LINED.contains(&key.as_str()) || said.iter().any(|v| !v.is_null());
            }
            if lined {
                out.push(map);
            }
        }
        Value::Array(items) => items.iter().for_each(|item| xero_documents(item, own, out)),
        _ => {}
    }
}

/// Refuses a line that Xero would add a tax to that the call does not say: one with
/// no `TaxAmount` that gives a `TaxType` other than `NONE`, or that has a price and
/// no `TaxType`, as Xero then takes its account's or its item's. `line`: whether
/// this is one, or a list of them; anything else with a price or an amount of a line
/// is one too. `journal`: whether they are a manual journal's, whose `TaxAmount` is
/// Xero's own to work out: whatever it says, only the `TaxType` `NONE` adds none.
fn taxes_said(value: &Value, line: bool, journal: bool) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            let priced = ["lineamount", "unitamount", "quantity"].iter().any(|key| field_of(map, key).is_some());
            // Blank is none given.
            let kind = field_of(map, "taxtype").filter(|kind| kind.as_str().is_none_or(|kind| !kind.trim().is_empty()));
            let none = kind.and_then(Value::as_str).is_some_and(|kind| kind.trim().eq_ignore_ascii_case("none"));
            if journal && !none && (line || priced || kind.is_some()) {
                return Err("a manual journal's line does not say `TaxType: \"NONE\"` where its `LineAmountTypes` is `Exclusive`: Xero works out the tax of its type, or of its account, and adds it on top, whatever `TaxAmount` the line gives, so it cannot be checked against the approval: give each line `TaxType: \"NONE\"`, or set the journal's `LineAmountTypes` to `NoTax` or `Inclusive`".into());
            }
            if !journal && field_of(map, "taxamount").is_none() && !none {
                match kind {
                    Some(kind) if line || priced => {
                        return Err(format!("a line item gives its `TaxType` (`{}`) and not what the tax comes to: Xero works it out and adds it on top, so it cannot be checked against the approval: give each such line its `TaxAmount`, or set the document's `LineAmountTypes` to `Inclusive` or `NoTax`", cut(kind.as_str().unwrap_or("(not text)"), 40)));
                    }
                    None if priced => {
                        return Err("a line item gives a price and does not say its tax: where `LineAmountTypes` is `Exclusive`, as it is on most documents that leave it out, Xero can add its account's default tax on top, so it cannot be checked against the approval: give each such line its `TaxAmount` (`0` if it has none) or `TaxType: \"NONE\"`, or set the document's `LineAmountTypes` to `Inclusive` or `NoTax`".into());
                    }
                    _ => {}
                }
            }
            map.iter().try_for_each(|(key, value)| taxes_said(value, XERO_LINED.contains(&folded(key).as_str()), journal))
        }
        Value::Array(items) => items.iter().try_for_each(|item| taxes_said(item, line, journal)),
        _ => Ok(()),
    }
}

/// The tax an approval says: its own, or what its total adds to its subtotal.
fn approved_tax(totals: &PreflightTotals, approved: Option<i64>) -> i64 {
    totals.tax.or_else(|| approved?.checked_sub(totals.subtotal?).filter(|tax| *tax >= 0)).unwrap_or(0)
}

/// The one `--data` document of a Bigcapital run. Refused: none, or more than one;
/// a file (`@…`), or what is no JSON object; one that says what reading it loses
/// ([`as_written`]); and `-d`, which the client does not have.
fn bigcapital_data(argv: &[String]) -> Result<Value, String> {
    let inline = || "it names its lines inline in one `--data` (a JSON object, not a file), with an amount, to be checked against the approval".to_owned();
    if argv.iter().any(|arg| arg.starts_with("-d")) {
        return Err("Bigcapital's client has no `-d`: give the document as `--data`, then call again".into());
    }
    let mut given = argv.iter().enumerate().filter_map(|(i, arg)| match arg.split_once('=') {
        Some(("--data", data)) => Some(Some(data)),
        _ if arg == "--data" => Some(argv.get(i + 1).map(String::as_str)),
        _ => None,
    });
    let (Some(Some(data)), None) = (given.next(), given.next()) else { return Err(inline()) };
    let data = data.trim();
    serde_json::from_str::<serde::de::IgnoredAny>(data).map_err(|_| inline())?;
    as_written(data).map_err(|why| format!("its `--data` {why}"))?;
    serde_json::from_str::<Value>(data).ok().filter(Value::is_object).ok_or_else(inline)
}

/// Holds the currency a Bigcapital run gives, by its flag or in its document, to
/// the approval's, and its exchange rate to 1: any other changes what it comes to
/// in the books, which an approval has nowhere to show.
fn bigcapital_currency(argv: &[String], doc: Option<&Value>, totals: &PreflightTotals) -> Result<(), String> {
    let given = |flag: &str, key: &str| -> Result<Vec<Value>, String> {
        let flags = argv.iter().filter(|arg| arg.split_once('=').map_or(arg.as_str(), |(name, _)| name) == flag).count();
        let mut values: Vec<Value> = cli_values(argv, flag).into_iter().map(Value::String).collect();
        if values.len() != flags {
            return Err(format!("its `{flag}` has no value"));
        }
        let mut found = Vec::new();
        doc.into_iter().for_each(|doc| values_under(doc, &[key], &mut found, 0));
        values.extend(found.into_iter().filter(|v| !v.is_null()).cloned());
        Ok(values)
    };
    let approved = totals.currency.trim();
    if let Some(other) = given("--currency", "currencycode")?.iter().find(|code| !code.as_str().is_some_and(|code| code.trim().eq_ignore_ascii_case(approved))) {
        return Err(format!("the call's currency `{}` is not the approved `{approved}`", cut(other.as_str().unwrap_or("(not text)").trim(), 40)));
    }
    if let Some(other) = given("--exchange-rate", "exchangerate")?.iter().find(|rate| exact_of("exchangeRate", rate, 0, "") != Ok(1)) {
        return Err(format!("the call gives an exchange rate (`{}`), which the approval cannot show: leave it out or give it as `1`, or enter this in Bigcapital itself", cut(&other.to_string(), 40)));
    }
    Ok(())
}

/// What a Bigcapital `--data` document says it comes to, in minor units, each to
/// be checked.
struct BigcapitalData {
    /// Its own `total` and `amount`.
    totals: Vec<i64>,
    subtotal: Option<i64>,
    /// What each of its lists of entries comes to, alone: none takes from another.
    lists: Vec<i64>,
    /// The tax it says itself, and what each list's entries say theirs comes to.
    taxes: Vec<i64>,
    /// Whether it names a tax rate, whose tax Bigcapital works out.
    coded: bool,
    /// Whether its prices hold their tax, which is otherwise added to them.
    inclusive: bool,
}

/// Reads what a Bigcapital document comes to. Refused: an amount unread, or finer
/// than its currency; an entry with no price; one with an `amount` that is not its
/// `quantity × rate`; a discount or an adjustment; and a tax given anywhere but by
/// the document or an entry of it.
fn bigcapital_data_amounts(doc: &Value, digits: u32) -> Result<BigcapitalData, String> {
    let inline = || "its `--data` names no amount to be checked against the approval: give its `entries`, each with a `rate`".to_owned();
    let top = doc.as_object().ok_or_else(inline)?;
    undiscounted(doc, &[("discount", None), ("discountAmount", None), ("adjustment", None)], "put it in the entries' `rate`")?;
    let read = |map, key: &str, digits: u32| field_of(map, key).map(|v| exact_of(key, v, digits, "").and_then(|amount| sum_of([amount]))).transpose();
    let whole = |map, key: &str| match read(map, key, digits)? {
        Some(amount) if amount < 0 => Err(format!("its `--data` gives a negative `{key}`, so it cannot be checked against the approval")),
        amount => Ok(amount),
    };
    let totals = [whole(top, "total")?, whole(top, "amount")?].into_iter().flatten().collect();
    let subtotal = whole(top, "subtotal")?;

    // Each of an object's two is the same tax, said again.
    let mut said = 0;
    let mut tax_of = |map| {
        let both = [whole(map, "tax")?, whole(map, "taxamount")?];
        said += both.iter().flatten().count();
        match both {
            [Some(tax), Some(amount)] if tax != amount => Err("its `--data` gives a `tax` that is not the `taxAmount` beside it, so it cannot be checked against the approval: leave one out".to_owned()),
            [tax, amount] => Ok(tax.or(amount)),
        }
    };
    let mut taxes: Vec<i64> = tax_of(top)?.into_iter().collect();
    let mut lists = Vec::new();
    for key in ["entries", "lines", "items"] {
        let Some(entries) = field_of(top, key) else { continue };
        let entries = entries.as_array().and_then(|entries| entries.iter().map(Value::as_object).collect::<Option<Vec<_>>>()).ok_or_else(|| format!("its `--data` gives `{key}` that is not a list of entries, so it cannot be checked against the approval"))?;
        let (mut amounts, mut taxed) = (Vec::new(), Vec::new());
        for entry in &entries {
            taxed.extend(tax_of(entry)?);
            let (quantity, rate) = (read(entry, "quantity", QUANTITY_DIGITS)?, read(entry, "rate", digits)?);
            let (amount, total) = (read(entry, "amount", digits)?, read(entry, "total", digits)?);
            if amount.is_some() && total.is_some() && amount != total {
                return Err("an entry's `amount` is not its `total`, so it cannot be checked against the approval: make them agree, or leave one out".into());
            }
            amounts.push(match (rate, amount.or(total)) {
                (Some(rate), said) => {
                    let comes_to = rounded(quantity.unwrap_or(10i64.pow(QUANTITY_DIGITS)), rate, QUANTITY_DIGITS).ok_or("its `--data` has an entry too large to check against the approval")?;
                    if said.is_some_and(|said| said != comes_to) {
                        return Err("an entry's `amount` is not its `quantity` × `rate`, so it cannot be checked against the approval: make them agree, or leave one out".into());
                    }
                    comes_to
                }
                (None, Some(said)) => said,
                (None, None) => return Err("its `--data` has an entry with no `rate` or `amount`, so it cannot be checked against the approval: give each its price".into()),
            });
        }
        let sum = sum_of(amounts)?;
        if sum < 0 {
            return Err(format!("its `--data` has `{key}` that come to less than nothing, so they cannot be checked against the approval"));
        }
        if !entries.is_empty() {
            lists.push(sum);
        }
        if !taxed.is_empty() {
            taxes.push(sum_of(taxed)?);
        }
    }
    let under = |keys: &[&str]| {
        let mut found = Vec::new();
        values_under(doc, keys, &mut found, 0);
        found.into_iter().filter(|v| !v.is_null() && v.as_str() != Some("")).count()
    };
    if under(&["tax", "taxamount"]) != said {
        return Err("its `--data` gives a tax that is neither its own nor an entry's, so it cannot be checked against the approval: give it in the entry it is of, or leave it out".into());
    }
    if let Some(key) = misspelt(doc, &["isInclusiveTax", "is_inclusive_tax"]) {
        return Err(format!("its `--data` gives `{}`: spell it `isInclusiveTax` (or `is_inclusive_tax`), or leave it out", cut(key, 40)));
    }
    let inclusive = match field_of(top, "isinclusivetax") {
        None => false,
        Some(said) => said.as_bool().ok_or("its `--data` gives an `isInclusiveTax` that is not `true` or `false`, so it cannot be checked against the approval")?,
    };
    let read = BigcapitalData { totals, subtotal, lists, taxes, coded: under(&["taxrateid", "taxcode"]) > 0, inclusive };
    if read.totals.is_empty() && read.lists.is_empty() { Err(inline()) } else { Ok(read) }
}

/// A finance call's amount, currency and record, held to the approval's;
/// a money write whose amount cannot be worked out is refused (fail closed).
/// `said`: the approval's `target` and `facts`, where a record it acts on
/// by id is named; a Xero one may be named in its `action` too.
fn amount_fits(call: &Call<'_>, need: &Need, lines: &[PreflightLineItem], totals: &PreflightTotals, action: &str, said: &str) -> Result<(), String> {
    let digits = hosted::minor_digits(&totals.currency);
    let approved = approved_total(lines, Some(totals))?;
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
            let doc = if need.journal { None } else { Some(bigcapital_data(argv)?) };
            bigcapital_currency(argv, doc.as_ref(), totals)?;
            let Some(doc) = doc else {
                let entries = cli_values(argv, "--entry");
                if entries.is_empty() {
                    return Err("the journal names no `--entry` lines to check against the approval".into());
                }
                let (mut debits, mut credits) = (Vec::new(), Vec::new());
                for entry in &entries {
                    let mut parts = entry.split(':');
                    let _account = parts.next();
                    let side = |s: Option<&str>| {
                        let Some(side) = s.map(str::trim).filter(|s| !s.is_empty()).map(|s| Value::String(s.to_owned())) else { return Ok(0) };
                        // Below zero it is refused as that, whatever its size.
                        if minor_of(&side, digits).ok_or_else(|| format!("the entry `{entry}` has an amount that is not a number"))? < 0 {
                            return Err(format!("the entry `{entry}` has a negative debit or credit: give each side as a positive amount"));
                        }
                        exact_of(&format!("--entry {entry}"), &side, digits, "")
                    };
                    debits.push(side(parts.next())?);
                    credits.push(side(parts.next())?);
                }
                let (debit, credit) = (sum_of(debits)?, sum_of(credits)?);
                let (want_debit, want_credit) = sides(lines)?;
                if i128::from(debit) != want_debit || i128::from(credit) != want_credit {
                    return Err(format!("the call's entries ({} debit, {} credit) are not the approved lines ({} debit, {} credit)", money(&totals.currency, debit), money(&totals.currency, credit), money(&totals.currency, want_debit as i64), money(&totals.currency, want_credit as i64)));
                }
                return Ok(());
            };
            let found = bigcapital_data_amounts(&doc, digits)?;
            // Every amount it states, so no decoy total hides other lines.
            for total in found.totals {
                differs("amount", total, approved)?;
            }
            if let Some(subtotal) = found.subtotal {
                differs("subtotal", subtotal, totals.subtotal.or(approved))?;
            }
            let want_tax = approved_tax(totals, approved);
            if let Some(tax) = found.taxes.iter().find(|tax| **tax != want_tax) {
                return Err(format!("the call's tax comes to {} and the approval's to {}: say it in the approval's `totals` (`tax`, or a `subtotal` that the `total` adds it to), or leave it out of the call", money(&totals.currency, *tax), money(&totals.currency, want_tax)));
            }
            // What a tax rate comes to is Bigcapital's to work out, whatever tax the
            // call or the approval says beside it.
            if found.coded && !found.inclusive {
                return Err("the call gives a tax rate (`taxRateId` or `taxCode`), whose tax Bigcapital works out itself and adds on top, so it cannot be checked against the approval: set `isInclusiveTax` to `true` with prices that hold the tax, leave the tax rate out, or make a draft (no `--open` or `--deliver`)".into());
            }
            // The tax that is added to what the entries come to.
            let added = if found.inclusive { 0 } else { found.taxes.first().copied().unwrap_or(0) };
            if let (Some(subtotal), true) = (found.subtotal, added != 0) {
                differs("subtotal with its tax", sum_of([subtotal, added])?, approved)?;
            }
            for list in found.lists {
                if found.inclusive {
                    differs("entries, which hold their tax,", list, approved)?;
                } else if added != 0 {
                    differs("entries with their tax", sum_of([list, added])?, approved)?;
                } else if Some(list) != totals.subtotal {
                    differs("entries", list, approved)?;
                }
            }
        }
        Call::Remote(args) if need.integration == XERO => {
            let mut currencies = Vec::new();
            values_under(args, &["currencycode"], &mut currencies, 0);
            if let Some(code) = currencies.iter().filter_map(|v| v.as_str()).find(|c| !c.trim().eq_ignore_ascii_case(totals.currency.trim())) {
                return Err(format!("the call's currency `{}` is not the approved `{}`", code.trim(), totals.currency.trim()));
            }
            if let Some(key) = stated_twice(args) {
                return Err(format!("the call gives its `{}` twice in one place, so it cannot be checked against the approval: give it once", cut(key, 40)));
            }
            // Null is one left out; any other that is no number is refused. Only a
            // line may take from what the others come to ([`lines_sum`]): anywhere
            // else, one below zero would hide another.
            let sum = |key: &str, below: bool| -> Result<Option<i64>, String> {
                let mut found = Vec::new();
                values_under(args, &[folded(key).as_str()], &mut found, 0);
                let minors = found.into_iter().filter(|v| !v.is_null()).map(|v| exact_of(key, v, digits, "")).collect::<Result<Vec<_>, _>>()?;
                if minors.is_empty() {
                    return Ok(None);
                }
                let sum = sum_of(minors.iter().copied())?;
                if !below && minors.iter().any(|minor| *minor < 0) {
                    // A journal's credits are below zero, so its tax may well be.
                    let instead = if need.journal { "make it the tax the approval's `totals` say, or leave it out of the call" } else { "give it as a positive amount" };
                    return Err(format!("the call gives a negative `{key}`, so it cannot be checked against the approval: {instead}"));
                }
                Ok(Some(sum))
            };
            undiscounted(args, &[("DiscountRate", None), ("DiscountAmount", Some(digits))], "take the discount off the line's `UnitAmount` or `LineAmount`")?;
            for ways in XERO_LINE_KEYS {
                if let Some(key) = misspelt(args, ways) {
                    return Err(format!("the call gives `{}`, which Xero may not read: spell it `{}`, or leave it out", cut(key, 40), ways[0]));
                }
            }
            let line_tax = xero_line_tax(&need.op, args)?;
            let mut measured = false;
            if need.journal {
                // Wherever its lines are: what the server calls them is its own.
                let mut found = Vec::new();
                values_under(args, &["lineamount"], &mut found, 0);
                if found.iter().any(|v| minor_of(v, digits).is_none()) {
                    return Err("a journal line's `LineAmount` is not a number, so it cannot be checked against the approval".into());
                }
                let amounts = found.iter().map(|v| exact_of("LineAmount", v, digits, "")).collect::<Result<Vec<i64>, _>>()?;
                if !amounts.is_empty() {
                    let debit = sum_of(amounts.iter().copied().filter(|a| *a > 0))?;
                    let credit = sum_of(amounts.iter().filter(|a| **a < 0).map(|a| a.saturating_neg()))?;
                    let (want_debit, want_credit) = sides(lines)?;
                    if i128::from(debit) != want_debit || i128::from(credit) != want_credit {
                        return Err(format!("the call's journal lines ({} debit, {} credit) are not the approved lines", money(&totals.currency, debit), money(&totals.currency, credit)));
                    }
                    measured = true;
                }
                for key in ["TaxAmount", "TotalTax"] {
                    if let Some(tax) = sum(key, false)?.filter(|tax| *tax != 0 && Some(*tax) != totals.tax) {
                        return Err(format!("the call's `{key}` comes to {}, which is not the approval's tax: say it in the approval's `totals` (`tax`), or leave it out of the call", money(&totals.currency, tax)));
                    }
                }
            } else {
                // Every measure the call states is checked, so no decoy total
                // hides line items that move more.
                let (total, amount, bank) = (sum("Total", false)?, sum("Amount", false)?, sum("BankAmount", false)?);
                let (line_amounts, unit_lines) = (sum("LineAmount", true)?, lines_sum(args, digits, xero_records(&need.op).iter().any(|record| record.is("item")))?);
                for (what, stated) in [("total", total), ("amount", amount), ("bank amount", bank)] {
                    if let Some(stated) = stated {
                        differs(what, stated, approved)?;
                    }
                }
                let subtotal = sum("SubTotal", false)?;
                if let Some(subtotal) = subtotal {
                    differs("subtotal", subtotal, totals.subtotal.or(approved))?;
                }
                // Line amounts that tax is added to come to the subtotal; any others,
                // to the total.
                let want = if line_tax == LineTax::Exclusive { totals.subtotal.or(approved) } else { approved };
                if let Some(lined) = line_amounts {
                    differs("line amounts", lined, want)?;
                }
                if let Some(lined) = unit_lines {
                    differs("line items (quantity × unit amount)", lined, want)?;
                }
                // A tax is the one the approval says. It says nothing of what the call
                // moves by itself.
                let want_tax = approved_tax(totals, approved);
                for (key, tax) in [("TotalTax", sum("TotalTax", false)?), ("TaxAmount", sum("TaxAmount", true)?)] {
                    let Some(tax) = tax else { continue };
                    if tax != want_tax {
                        return Err(format!("the call's `{key}` comes to {} and the approval's tax to {}: say it in the approval's `totals` (`tax`, or a `subtotal` that the `total` adds it to), or leave it out of the call", money(&totals.currency, tax), money(&totals.currency, want_tax)));
                    }
                    // It is added to lines that leave it out, and to a subtotal always.
                    let lined = line_amounts.or(unit_lines).filter(|_| line_tax != LineTax::Inclusive);
                    for (what, before) in [("line items with their tax", lined), ("subtotal with its tax", subtotal)] {
                        if let (Some(before), Some(total), true) = (before, totals.total, tax != 0) {
                            differs(what, sum_of([before, tax])?, Some(total))?;
                        }
                    }
                }
                measured = total.is_some() || amount.is_some() || bank.is_some() || line_amounts.is_some() || unit_lines.is_some();
            }
            // Xero works out a line's tax from its type or its account, a journal's too, and
            // reads no total of it: neither that nor the approval's tax says what it will
            // come to.
            if line_tax == LineTax::Exclusive {
                taxes_said(args, false, need.journal)?;
            }
            // No amount: a new money record is refused, and so is a payment or an
            // allocation. Whatever it comes to, each record it acts on is one the
            // approval names.
            let name = folded(&need.op);
            if !measured && need.journal && name.starts_with("create") {
                return Err(format!("`{}` names no `LineAmount` to check against the approval's lines", need.op));
            }
            if !measured && ((name.starts_with("create") && XERO_MONEY.iter().any(|m| name.contains(m))) || xero_settles(&need.op)) {
                return Err(format!("`{}` names no amount (`Total`, `Amount`, `BankAmount`, `LineAmount` or `Quantity` × `UnitAmount`) to check against the approval", need.op));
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
    // What a Xero call's texts open to is what is checked.
    let opened = match call {
        Call::Remote(args) if need.integration == XERO => Some(xero_opened(args)?),
        _ => None,
    };
    let opened = opened.as_ref().map(Call::Remote);
    let call = opened.as_ref().unwrap_or(call);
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
            let records = match need.integration {
                XERO if xero_makes_contacts(&need.op) => ", the id of every existing record the call acts on, and any id, number or code it gives one it makes, and the `Name` of each contact, with any `BankAccountDetails` or `BankAccountNumber` as the call gives it, in `target` or `facts`",
                XERO => ", the id of every existing record the call acts on, and any id, number or code it gives one it makes, and the name of any contact it gives, and any `BankAccountDetails` or `BankAccountNumber` that money goes to, as the call gives it (with a contact's, that contact's id too), in `target` or `facts`",
                _ => "",
            };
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

/// Whether a part is a member's own yes to a pre-flight on an answered ask
/// of the thread, active and not lapsed; `used` as asked. Never a yes a Hive
/// or the owner's assistant gave for them, which the record refuses now but
/// may have kept from before.
fn yes_part(ask: &Ask, part: &pill_proto::Part, thread: &ThreadId, used: bool) -> bool {
    ask.thread.as_ref() == Some(thread)
        && ask.state == AskState::Answered
        && ask.withdrawn.is_none()
        && matches!(part.spec, PartSpec::PreflightApproval { .. })
        && ask.part_is_active(&part.id)
        && part.answer.as_ref().is_some_and(|given| matches!(given.value, AnswerValue::Yes) && pill_record::ask_answer_members_own(given).is_some() && given.used.is_some() == used && given.lapsed.is_none())
}

/// The approvals on a thread's asks a held call could use, newest first:
/// answered yes by a member themselves, unused, not lapsed, on an active part.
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
        for tool in ["create_invoice", "update_invoice", "create_credit_note", "create_quote", "create_purchase_order", "createInvoice", "create-invoice"] {
            let batch = match folded(tool).trim_start_matches("create").trim_start_matches("update") {
                "creditnote" => "CreditNotes",
                "quote" => "Quotes",
                "purchaseorder" => "PurchaseOrders",
                _ => "Invoices",
            };
            assert!(matches!(classify_xero(tool, &json!({ "status": "AUTHORISED" })), Gate::Held(_)), "{tool}");
            assert!(matches!(classify_xero(tool, &json!({})), Gate::Held(_)), "{tool}");
            assert_eq!(classify_xero(tool, &json!({ "status": "DRAFT" })), Gate::Pass, "{tool}");
            assert_eq!(classify_xero(tool, &json!({ batch: [{ "Status": "DRAFT" }, { "Status": "draft" }] })), Gate::Pass, "{tool}");
            // One record of a batch says no status: held.
            assert!(matches!(classify_xero(tool, &json!({ batch: [{ "Status": "DRAFT" }, { "Contact": { "Name": "Acme" } }] })), Gate::Held(_)), "{tool}");
            // A party's status is not the record's.
            assert!(matches!(classify_xero(tool, &json!({ "Contact": { "Status": "DRAFT" } })), Gate::Held(_)), "{tool}");
            // A live status anywhere: held.
            assert!(matches!(classify_xero(tool, &json!({ "Status": "DRAFT", "Payments": [{ "Status": "AUTHORISED" }] })), Gate::Held(_)), "{tool}");
        }
        for tool in ["authorise_invoice", "void_invoice", "create_payment", "create_bank_transaction", "update_bank_transaction", "email_invoice", "delete_payment", "create_bank_transfer", "create_batch_payment", "create_contact"] {
            assert!(matches!(classify_xero(tool, &json!({ "status": "DRAFT" })), Gate::Held(_)), "{tool}: held");
        }
        // A bank transaction is live however it is said to be a draft.
        for args in [json!({ "BankTransactionID": "bt-1", "Status": "DRAFT", "LineItems": [{ "LineAmount": 4900 }] }), json!({ "BankTransactions": [{ "BankTransactionID": "bt-1", "Status": "DRAFT" }] })] {
            assert!(matches!(classify_remote(XERO, "update_bank_transaction", &args), Gate::Held(_)), "{args}");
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
        let lines = json!({ "Status": "AUTHORISED", "LineItems": [{ "LineAmount": 600, "TaxAmount": 120 }, { "LineAmount": "400.00", "TaxAmount": 80 }] });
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
            ("Authorise invoice inv-9", "update_invoice", "InvoiceID", json!({ "InvoiceID": "inv-9", "Status": "AUTHORISED", "LineItems": [{ "UnitAmount": 49, "TaxAmount": 0 }] })),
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
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "LineItems": [{ "id": "l-1", "LineAmount": 49, "TaxAmount": 0 }], "Tags": ["new"] }), true),
            (update, "update_invoice", json!({ "InvoiceID": "inv-1", "items": [{ "Description": "Chair", "LineAmount": 49, "TaxAmount": 0 }] }), true),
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
            (authorise, "authorise_invoice", json!({ "InvoiceID": "inv-1", "Contact": { "ContactID": "c-2" }, "LineItems": [{ "ItemCode": "SKU-1", "LineAmount": 49, "TaxAmount": 0, "LineItemID": "l-1", "AccountCode": "200" }, { "Description": "Post" }], "BrandingThemeID": "b-1" }), true),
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
            ("Invoice Acme", "create_invoice", json!({ "Status": "AUTHORISED", "Total": 49, "Contact": { "ContactID": "c-2" }, "LineItems": [{ "ItemCode": "SKU-1", "LineAmount": 49, "TaxAmount": 0 }] }), true),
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
        assert_eq!(xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 1, "TaxType": "NONE" }] })), Ok(()));
        // Nor does what the approval's own lines come to wrap round.
        let mut spec = with_totals(approval("xero", PreflightKind::Finance, "Update invoice inv-1"), totals("USD", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut spec {
            line_items.extend([line("A", Some(i64::MAX - 1), None, None), line("B", Some(i64::MAX - 1), None, None), line("C", Some(4_904), None, None)]);
        }
        let args = json!({ "InvoiceID": "inv-1", "Total": 49 });
        assert!(approval_fits(&spec, held(&classify_xero("update_invoice", &args)), None, &Call::Remote(&args)).unwrap_err().contains("too large"));
    }

    /// An amount that is there and cannot be read is refused wherever it is, and
    /// never passed over for one beside it that says the approved total.
    #[test]
    fn a_xero_amount_that_cannot_be_read_fits_nothing() {
        let (pay, update) = ("Pay invoice inv-1", "Update invoice inv-1");
        for bad in [json!("49,000.00"), json!("abc"), json!("NaN"), json!("inf"), json!(""), json!(true), json!({}), json!({ "is": 49 }), json!([]), json!([49])] {
            for (tool, action, key, args) in [
                ("create_payment", pay, "Amount", json!({ "InvoiceID": "inv-1", "Amount": bad })),
                ("create_payment", pay, "Amount", json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 49 }, { "InvoiceID": "inv-1", "Amount": bad }] })),
                ("update_invoice", update, "Total", json!({ "InvoiceID": "inv-1", "Total": bad })),
                ("update_invoice", update, "Total", json!({ "Invoices": [{ "InvoiceID": "inv-1", "Total": 49 }, { "InvoiceID": "inv-1", "total": bad }] })),
                ("update_invoice", update, "Amount", json!({ "InvoiceID": "inv-1", "Total": 49, "Amount": bad })),
                ("update_invoice", update, "LineAmount", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "LineAmount": bad }] })),
                ("update_invoice", update, "LineAmount", json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": 49 }, { "line_amount": bad }] })),
                ("update_invoice", update, "UnitAmount", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "UnitAmount": bad }] })),
                ("update_invoice", update, "UnitAmount", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 1, "UnitAmount": bad }] })),
                ("update_invoice", update, "Quantity", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": bad, "UnitAmount": 49 }] })),
                ("update_invoice", update, "Quantity", json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": bad }] })),
            ] {
                let refused = xero_ask(action, "Acme", &[], tool, &args).unwrap_err();
                assert!(refused.contains(&format!("`{key}` is not a plain number")), "{tool} {args}: {refused}");
            }
        }
        // Lines that are no lines.
        for lines in [json!({}), json!("49"), json!(49), json!({ "LineItem": { "UnitAmount": 49_000 } }), json!([49]), json!([null]), json!([[{ "UnitAmount": 49_000 }]]), json!([{ "UnitAmount": 49 }, "Chair"])] {
            let refused = xero_ask(update, "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": lines })).unwrap_err();
            assert!(refused.contains("is not a list of line items"), "{lines}: {refused}");
        }
        // No line hides what another comes to.
        for (lines, why) in [
            (json!([{ "Quantity": 1 }, { "UnitAmount": 49_000 }]), "no `UnitAmount` beside"),
            (json!([{ "Quantity": 1 }, { "UnitAmount": 49 }]), "no `UnitAmount` beside"),
            (json!([{ "Quantity": 1 }, { "LineAmount": 49 }]), "no `UnitAmount` beside"),
            (json!([{ "LineAmount": 49 }, { "UnitAmount": 49 }]), "not the approved"),
            (json!([{ "LineAmount": 49 }, { "Quantity": 1, "UnitAmount": 49 }]), "not the approved"),
            (json!([{ "UnitAmount": 49, "unit_amount": 49_000 }]), "twice"),
            (json!([{ "Quantity": 1, "quantity": 1_000, "UnitAmount": 49 }]), "twice"),
            // What a line says it comes to is what it is priced at.
            (json!([{ "Quantity": 1, "UnitAmount": 0, "LineAmount": 49 }, { "Quantity": 1, "UnitAmount": 49 }]), "is not its `Quantity` × `UnitAmount`"),
            (json!([{ "Quantity": 1, "UnitAmount": -48_951, "LineAmount": 49 }, { "Quantity": 1, "UnitAmount": 49_000 }]), "is not its `Quantity` × `UnitAmount`"),
            (json!([{ "UnitAmount": 49_000, "LineAmount": 49 }]), "is not its `Quantity` × `UnitAmount`"),
            (json!([{ "Quantity": 1_000, "UnitAmount": 49, "LineAmount": 49 }]), "is not its `Quantity` × `UnitAmount`"),
            (json!([{ "Quantity": 0, "UnitAmount": 49, "LineAmount": 49 }]), "is not its `Quantity` × `UnitAmount`"),
            // A quantity is read as finely as Xero keeps it, and no finer.
            (json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 0.0049, "UnitAmount": 1_000_000 }]), "4949.00 is not the approved"),
            (json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 0.00004, "UnitAmount": 1_000_000 }]), "more decimals than the 4"),
            (json!([{ "Quantity": "1.00001", "UnitAmount": 49 }]), "more decimals than the 4"),
            (json!([{ "Quantity": 1e-9 }]), "more decimals than the 4"),
            // One of none is a note, but not where it has a price of its own.
            (json!([{ "Quantity": 0 }, { "Quantity": 1 }, { "UnitAmount": 49 }]), "no `UnitAmount` beside"),
            (json!([{ "Quantity": 0, "LineAmount": 49 }, { "UnitAmount": 49 }]), "not the approved"),
        ] {
            let refused = xero_ask(update, "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": lines })).unwrap_err();
            assert!(refused.contains(why), "{lines}: {refused}");
        }
        // Null is one left out, and a line may only describe.
        for args in [
            json!({ "InvoiceID": "inv-1", "Total": 49, "Amount": null, "LineItems": null }),
            json!({ "InvoiceID": "inv-1", "Total": null, "LineItems": [{ "LineAmount": 49 }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": null, "UnitAmount": 49, "LineAmount": null }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 1, "UnitAmount": null }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [] }),
            json!({ "InvoiceID": "inv-1", "Total": "49.00", "LineItems": [{ "Description": "Chairs" }, { "Quantity": "2", "UnitAmount": "24.50", "LineAmount": 49 }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 2, "UnitAmount": 24.5, "LineAmount": 49 }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "UnitAmount": 60 }, { "Quantity": 1, "UnitAmount": -11 }] }),
            json!({ "InvoiceID": "inv-1", "LineItems": [{ "Quantity": 0.125, "UnitAmount": 392 }] }),
            json!({ "InvoiceID": "inv-1", "LineItems": [{ "Quantity": "0.1250", "UnitAmount": "392.00", "LineAmount": "49.00" }] }),
            // A half goes away from zero, on either side of it.
            json!({ "InvoiceID": "inv-1", "LineItems": [{ "Quantity": 0.5, "UnitAmount": 97.99 }] }),
            json!({ "InvoiceID": "inv-1", "LineItems": [{ "UnitAmount": 98 }, { "Quantity": 0.5, "UnitAmount": -97.99 }] }),
            json!({ "InvoiceID": "inv-1", "LineItems": [{ "Quantity": 0, "Description": "Delivered on Monday" }, { "Quantity": 1, "UnitAmount": 49 }] }),
            json!({ "InvoiceID": "inv-1", "LineItems": [{ "Quantity": "0.00" }, { "LineAmount": 49 }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "Quantity": 0 }] }),
            json!({ "InvoiceID": "inv-1", "lines": [{ "Quantity": 2, "UnitAmount": 24.5 }] }),
            // An address has lines too.
            json!({ "InvoiceID": "inv-1", "Total": 49, "Address": { "lines": ["1 High Street", "Leeds"] } }),
        ] {
            let mut args = args;
            args["LineAmountTypes"] = json!("NoTax");
            assert_eq!(xero_ask(update, "Acme", &[], "update_invoice", &args), Ok(()), "{args}");
        }
        assert!(xero_ask(pay, "Acme", &[], "create_payment", &json!({ "InvoiceID": "inv-1", "Amount": null })).unwrap_err().contains("names no amount"));
    }

    /// No amount takes from another what it adds: not one spelled another way
    /// beside it, nor one below zero, nor lines the call has elsewhere.
    #[test]
    fn no_xero_amount_hides_another() {
        let (pay, update) = ("Pay invoice inv-1", "Update invoice inv-1");
        for (tool, action, args, why) in [
            ("create_payment", pay, json!({ "InvoiceID": "inv-1", "Amount": 49_000, "amount": -48_951 }), "twice"),
            ("create_payment", pay, json!({ "InvoiceID": "inv-1", "Amount": 49, "amount": 0 }), "twice"),
            ("create_payment", pay, json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 49_000, "a_mount": -48_951 }] }), "twice"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49_000, "total": -48_951 }), "twice"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": 49_000, "line_amount": -48_951 }] }), "twice"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "items": [{ "LineAmount": 49_000, "line_amount": -48_951 }] }), "twice"),
            ("create_payment", pay, json!({ "InvoiceID": "inv-1", "Amount": 49_000, "note": { "Amount": -48_951 } }), "negative `Amount`"),
            ("create_payment", pay, json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 98 }, { "InvoiceID": "inv-1", "Amount": "-49" }] }), "negative `Amount`"),
            ("update_bank_transfer", "Update the bank transfer inv-1", json!({ "BankTransferID": "inv-1", "Amount": 49_000, "note": { "Amount": -48_951 } }), "negative `Amount`"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49_000, "note": { "Total": -48_951 } }), "negative `Total`"),
            // Lines by either name, and a price that is in none.
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": [{ "Quantity": 1, "UnitAmount": 49_000 }] }), "not the approved"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": [{ "Quantity": 1, "UnitAmount": "49,000.00" }] }), "`UnitAmount` is not a plain number"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "rows": [{ "Quantity": 1, "UnitAmount": 49 }] }), "outside its `LineItems`"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "unit_amount": "49,000.00" }), "outside its `LineItems`"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "UnitAmount": 49, "x": { "UnitAmount": 49_000 } }] }), "outside its `LineItems`"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": ["Chair", { "UnitAmount": 49_000 }] }), "not a list of line items alone"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "UnitAmount": 49_000 }], "lines": [{ "UnitAmount": -48_951 }] }), "less than nothing"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": 49_000 }], "note": { "LineItems": [{ "LineAmount": -48_951 }] } }), "less than nothing"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": 49_000 }], "note": { "LineAmount": -48_951 } }), "negative `LineAmount` outside"),
            // A line takes only from those beside it.
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "items": [{ "LineAmount": 49_000 }], "note": { "LineAmount": -48_951 } }), "negative `LineAmount` outside"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "items": [{ "LineAmount": 49_000 }, { "line_amount": "-48951" }] }), "negative `LineAmount` outside"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": 49_000, "note": { "LineAmount": -48_951 } }] }), "negative `LineAmount` outside"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineAmount": -49 }), "negative `LineAmount` outside"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": 100 }, { "LineAmount": -51 }], "note": { "LineAmount": -1 } }), "negative `LineAmount` outside"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "LineItems": [{ "UnitAmount": 49_000 }, { "LineAmount": -48_951 }], "items": [{ "LineAmount": 49_000 }] }), "less than nothing"),
            // A list that gives amounts is of lines alone.
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": ["x", { "LineAmount": 49_000 }], "note": { "LineAmount": -48_951 } }), "not a list of line items alone"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": ["x", { "LineAmount": 49 }] }), "not a list of line items alone"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": ["x", { "Quantity": 1, "UnitAmount": 49 }] }), "not a list of line items alone"),
            ("update_invoice", update, json!({ "InvoiceID": "inv-1", "Total": 49, "lines": [null, { "x": { "line_amount": 49 } }] }), "not a list of line items alone"),
        ] {
            let refused = xero_ask(action, "Acme", &[], tool, &args).unwrap_err();
            assert!(refused.contains(why), "{tool} {args}: {refused}");
        }
        let journal = json!({ "ManualJournalID": "mj-1", "Status": "POSTED", "JournalLines": [{ "LineAmount": 49, "line_amount": -49 }] });
        assert!(xero_ask("Post the journal", "mj-1", &[], "update_manual_journal", &journal).unwrap_err().contains("twice"));
        // Null is one left out, and each in a list has its own.
        for args in [json!({ "InvoiceID": "inv-1", "Amount": 49, "amount": null }), json!({ "Payments": [{ "InvoiceID": "inv-1", "Amount": 24.5 }, { "InvoiceID": "inv-1", "amount": 24.5 }] })] {
            assert_eq!(xero_ask(pay, "Acme", &[], "create_payment", &args), Ok(()), "{args}");
        }
        for args in [
            json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": [{ "LineAmount": 100 }, { "LineAmount": -51 }] }),
            json!({ "InvoiceID": "inv-1", "lines": [{ "LineAmount": "100.00" }, { "Quantity": 1, "UnitAmount": -51, "LineAmount": "-51.00" }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "items": [{ "LineAmount": 49 }] }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "Address": { "lines": ["123 Main St", "Suite 4"] } }),
            json!({ "InvoiceID": "inv-1", "Total": 49, "Address": { "lines": ["123 Main St", { "Suite": 4, "LineAmount": null }] } }),
        ] {
            let mut args = args;
            args["LineAmountTypes"] = json!("NoTax");
            assert_eq!(xero_ask(update, "Acme", &[], "update_invoice", &args), Ok(()), "{args}");
        }
    }

    /// A unit price is read as it is written, to the 2 decimals Xero keeps unless
    /// asked, whatever the currency and whatever the call says of `unitdp`: only
    /// what a line comes to is rounded.
    #[test]
    fn a_xero_unit_price_is_never_rounded_before_its_line_is() {
        let ask = |currency: &str, minor: i64, more: &Value, lines: &Value| {
            let mut args = json!({ "InvoiceID": "inv-1", "LineAmountTypes": "NoTax", "LineItems": lines });
            args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let yes = with_totals(approval("xero", PreflightKind::Finance, "Update invoice inv-1"), totals(currency, Some(minor)));
            approval_fits(&yes, held(&classify_xero("update_invoice", &args)), None, &Call::Remote(&args))
        };
        let (none, four, noted) = (json!({}), json!({ "unitdp": 4 }), json!({ "note": { "unitdp": 4 } }));
        let yen = json!([{ "Quantity": 100, "UnitAmount": 10.4 }]);
        for (currency, minor, lines) in [
            ("USD", 5_000, json!([{ "Quantity": 200, "UnitAmount": 0.25 }])),
            ("USD", 4_900, json!([{ "Quantity": 0.125, "UnitAmount": 392 }])),
            ("USD", 4_900, json!([{ "Quantity": 2, "UnitAmount": 24.5, "LineAmount": 49 }])),
            ("USD", 4_900, json!([{ "UnitAmount": "49.0000" }])),
            ("USD", 4_900, json!([{ "UnitAmount": "4.9e1" }])),
            // What a finer price is refused for: the line by what it comes to.
            ("USD", 4_902, json!([{ "Quantity": 1, "UnitAmount": 49.02 }])),
            ("USD", 4_902, json!([{ "Quantity": 200, "LineAmount": 49.02 }])),
            // A half of what the line comes to goes away from zero, on either side.
            ("USD", 1, json!([{ "Quantity": 0.5, "UnitAmount": 0.01 }])),
            ("USD", 0, json!([{ "Quantity": 0.4999, "UnitAmount": 0.01 }])),
            ("USD", 9_999, json!([{ "UnitAmount": 100 }, { "Quantity": 0.5, "UnitAmount": -0.01 }])),
            ("JPY", 1_000, json!([{ "Quantity": 100, "UnitAmount": "10.00" }])),
            ("JPY", 1_040, yen.clone()),
            ("JPY", 1, json!([{ "UnitAmount": 0.5 }])),
            ("JPY", 490_049, json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 1_000_000, "UnitAmount": 0.49 }])),
            ("KWD", 50_000, json!([{ "Quantity": 200, "UnitAmount": 0.25 }])),
            ("KWD", 1_250, json!([{ "UnitAmount": "1.250" }])),
            ("KWD", 1_245, json!([{ "LineAmount": 1.245 }])),
            ("CLF", 123_000, json!([{ "Quantity": 10, "UnitAmount": 1.23 }])),
        ] {
            for more in [&none, &four, &noted, &json!({ "unitdp": "bogus", "params": { "unit_dp": 2 } })] {
                assert_eq!(ask(currency, minor, more, &lines), Ok(()), "{currency} {minor} {more} {lines}");
            }
        }
        for (currency, minor, lines, why) in [
            ("USD", 4_902, json!([{ "Quantity": 200, "UnitAmount": 0.2451 }]), "more decimals than the 2"),
            ("USD", 5_000, json!([{ "Quantity": 200, "UnitAmount": 0.2451 }]), "more decimals than the 2"),
            ("USD", 4_902, json!([{ "Quantity": 200, "UnitAmount": 0.2451, "LineAmount": 49.02 }]), "more decimals than the 2"),
            ("USD", 4_900, json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 1_000_000, "UnitAmount": 0.0049 }]), "more decimals than the 2"),
            ("USD", 494_900, json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 1_000_000, "UnitAmount": 0.0049 }]), "more decimals than the 2"),
            ("USD", 504_900, json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 1_000_000, "UnitAmount": 0.005 }]), "more decimals than the 2"),
            ("USD", 4_902, json!([{ "Quantity": 200, "UnitAmount": 0.25 }]), "50.00 is not the approved"),
            ("USD", 5_000, json!([{ "Quantity": 200, "UnitAmount": 0.25, "LineAmount": 49 }]), "is not its `Quantity` × `UnitAmount`"),
            ("JPY", 1_000, yen, "1040 is not the approved"),
            ("JPY", 49, json!([{ "Quantity": 1, "UnitAmount": 49 }, { "Quantity": 1_000_000, "UnitAmount": 0.49 }]), "490049 is not the approved"),
            ("JPY", 1_046, json!([{ "Quantity": 100, "UnitAmount": 10.455 }]), "more decimals than the 2"),
            ("JPY", 49, json!([{ "UnitAmount": 49 }, { "UnitAmount": "4.9e-5" }]), "more decimals than the 2"),
            ("KWD", 49_000, json!([{ "Quantity": 200, "UnitAmount": 0.245 }]), "more decimals than the 2"),
            ("CLF", 12_345, json!([{ "Quantity": 1, "UnitAmount": 1.2345 }]), "more decimals than the 2"),
            // Nor is what a float cannot tell apart taken for what it can.
            ("USD", 4_900, json!([{ "UnitAmount": "49.00000000000000000001" }]), "more decimals than the 2"),
            ("USD", 4_900, json!([{ "Quantity": "1.00000000000000000001", "UnitAmount": 49 }]), "more decimals than the 4"),
            ("USD", 4_900, json!([{ "UnitAmount": 49 }, { "Quantity": 1e12, "UnitAmount": -9e14 }]), "too large"),
            ("USD", 4_900, json!([{ "UnitAmount": "1e99999999999999999999" }]), "is not a plain number"),
        ] {
            for more in [&none, &four, &noted] {
                let refused = ask(currency, minor, more, &lines).unwrap_err();
                assert!(refused.contains(why), "{currency} {minor} {more} {lines}: {refused}");
                // What it says to send instead is one that is taken, never `unitdp`.
                assert!(!refused.contains("unitdp"), "{refused}");
                assert_eq!(why == "more decimals than the 2", refused.contains("send the line as `Quantity: 1`"), "{refused}");
            }
        }
        // Past the depth that is read, nothing fits.
        let mut deep = json!({ "LineAmount": -49 });
        for _ in 0..DEPTH_MOST {
            deep = json!({ "x": deep });
        }
        assert!(ask("USD", 4_900, &json!({ "note": deep }), &json!([{ "UnitAmount": 49 }])).unwrap_err().contains("nests deeper"));
    }

    /// A sum past what is counted here is refused for every integration, and a
    /// journal's sides are each a positive amount.
    #[test]
    fn a_sum_too_large_to_count_fits_nothing_anywhere() {
        let (most, whole) = (i64::MAX - 1, |amounts: &[i64]| amounts.iter().map(|amount| line("A", Some(*amount), None, None)).collect::<Vec<_>>());
        assert_eq!(approved_total(&whole(&[4_000, 900]), None), Ok(Some(4_900)));
        assert_eq!(approved_total(&[], None), Ok(None));
        for lines in [whole(&[most, most, 4_904]), whole(&[i64::MAX]), whole(&[i64::MIN, 4_900]), whole(&[-most, -most])] {
            assert!(approved_total(&lines, None).unwrap_err().contains("too large"));
            assert_eq!(approved_total(&lines, Some(&totals("USD", Some(4_900)))), Ok(Some(4_900)));
        }

        // The approval's lines, for a bill.
        let bill = |data: Value| vec!["bills".to_owned(), "create".to_owned(), "--open".to_owned(), "--data".to_owned(), data.to_string()];
        let mut spec = with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind"), totals("USD", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut spec {
            line_items.extend(whole(&[most, most, 4_904]));
        }
        let call = bill(json!({ "total": 49 }));
        assert!(approval_fits(&spec, held(&classify_bigcapital(&call)), None, &Call::Cli(&call)).unwrap_err().contains("too large"));
        // The call's own.
        let yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind"), totals("USD", Some(4_900)));
        for data in [json!({ "entries": [{ "amount": 1e30 }, { "amount": -1e30 }] }), json!({ "total": 49, "entries": [{ "amount": 9e16 }, { "amount": 9e16 }] })] {
            let call = bill(data);
            assert!(approval_fits(&yes, held(&classify_bigcapital(&call)), None, &Call::Cli(&call)).is_err(), "{call:?}");
        }

        let mut yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Publish the accrual journal"), totals("USD", None));
        if let PartSpec::PreflightApproval { line_items, .. } = &mut yes {
            line_items.push(line("Cash", None, Some(25_000), None));
            line_items.push(line("Revenue", None, None, Some(25_000)));
        }
        let journal = |entries: &str| {
            let call = argv(&format!("journals create {entries} --publish"));
            approval_fits(&yes, held(&classify_bigcapital(&call)), None, &Call::Cli(&call))
        };
        assert_eq!(journal("--entry 1:200: --entry 2:50: --entry 3::250"), Ok(()));
        for (entries, why) in [
            ("--entry 1:9e16: --entry 2:9e16: --entry 3::250", "too large"),
            ("--entry 1:250: --entry 2::9e16 --entry 3::9e16", "too large"),
            ("--entry 1:1e30: --entry 2::250", "too large"),
            ("--entry 1:350: --entry 2:-100: --entry 3::250", "negative"),
            ("--entry 1:250: --entry 2::350 --entry 3::-100", "negative"),
            ("--entry 1:-1e30: --entry 2::250", "negative"),
            ("--entry 1:250,000: --entry 2::250", "not a number"),
        ] {
            let refused = journal(entries).unwrap_err();
            assert!(refused.contains(why), "{entries}: {refused}");
        }
    }

    /// Xero changes the contact that has a name already, so one that is made is
    /// named in the approval, each in a list.
    #[test]
    fn a_contact_that_is_made_is_named_in_the_approval() {
        let bank = "12-3456-7890123-00";
        for (target, args) in [
            ("Acme", json!({ "Name": "Acme", "BankAccountDetails": bank })),
            ("Acme", json!({ "name": " acme " })),
            ("Acme", json!({ "contact_name": "Acme" })),
            ("Acme Corp", json!({ "Name": "Acme Corp" })),
            ("O'Brien & Sons", json!({ "Name": "O'Brien & Sons" })),
            ("Acme", json!({ "Contact": { "Name": "Acme" } })),
            ("Acme", json!({ "contact": { "Name": "Acme" }, "params": { "summarizeErrors": true } })),
            ("Acme", json!({ "body": { "Contacts": [{ "Name": "Acme" }] } })),
            ("Acme", json!({ "items": [{ "Name": "Acme" }] })),
            ("Acme", json!([{ "Name": "Acme" }])),
            ("Acme and Globex", json!({ "Contacts": [{ "Name": "Acme" }, { "Name": "Globex" }] })),
            // A group's, a person's or a tracking category's name is not its own.
            ("Acme", json!({ "Name": "Acme", "ContactGroups": [{ "Name": "VIP" }], "ContactPersons": [{ "Name": "Dana", "FirstName": "Dana" }], "Tracking": [{ "Name": "Region" }] })),
            // One told by its id or its number may leave its name out.
            ("c-1", json!({ "ContactID": "c-1", "BankAccountDetails": bank })),
            ("c-1", json!({ "ContactNumber": "c-1" })),
            ("c-1, Acme", json!({ "Contacts": [{ "ContactID": "c-1" }, { "Name": "Acme" }] })),
            // By its own key it is one wherever it is, and by any other its name is told too.
            ("Acme", json!({ "records": { "Contacts": [{ "Name": "Acme" }] } })),
            ("Acme", json!({ "records": [{ "Contact": { "Name": "Acme", "BankAccountDetails": bank } }] })),
            ("Acme", json!({ "x": { "data": { "contact": { "contact_name": "Acme" } } } })),
            ("Acme", json!({ "Name": "Acme", "contact_data": { "Name": "Acme", "BankAccountDetails": bank } })),
            ("Acme", json!({ "Name": "Acme", "contact_data": { "BankAccountDetails": bank } })),
            // What holds a call's words may hold what is the named one's.
            ("Acme", json!({ "Name": "Acme", "data": { "BankAccountDetails": bank } })),
            ("Acme", json!({ "data": { "BankAccountDetails": bank }, "body": { "Name": "Acme" } })),
            ("Acme", json!({ "Name": "Acme", "BrandingTheme": { "Name": "Standard" }, "PaymentTerms": { "Bills": { "Name": "Net 30" } }, "Attachments": [{ "Name": "Form" }] })),
        ] {
            for tool in ["create_contact", "createContacts"] {
                assert_eq!(xero_ask("Create the contact", target, &[bank], tool, &args), Ok(()), "{tool} {args}");
            }
            assert_eq!(xero_ask("Create the contact", "New", &[target, bank], "create_contact", &args), Ok(()), "{args}: in a fact");
        }
        for (args, why) in [
            (json!({ "Name": "Northwind", "BankAccountDetails": bank }), "the contact `Northwind`"),
            (json!({ "contactName": "Northwind" }), "the contact `Northwind`"),
            (json!({ "Name": "Acme", "name": "Northwind" }), "the contact `Northwind`"),
            (json!({ "Name": "Acme-North" }), "the contact `Acme-North`"),
            (json!({ "Contact": { "Name": "Northwind" } }), "the contact `Northwind`"),
            (json!({ "Name": "Acme", "Contact": { "Name": "Northwind" } }), "the contact `Northwind`"),
            (json!({ "Name": "Acme", "data": { "Name": "Northwind" } }), "the contact `Northwind`"),
            (json!({ "Contacts": [{ "Name": "Acme" }, { "Name": "Northwind" }] }), "the contact `Northwind`"),
            (json!({ "body": { "items": [{ "Name": "Acme" }, { "Name": "Northwind" }] } }), "the contact `Northwind`"),
            (json!([{ "Name": "Acme" }, { "Name": "Northwind" }]), "the contact `Northwind`"),
            // One with an id says its own name truly, or none.
            (json!({ "ContactID": "Acme", "Name": "Northwind" }), "the contact `Northwind`"),
            (json!({ "BankAccountDetails": bank }), "gives no `Name`"),
            (json!({}), "gives no `Name`"),
            (json!({ "Contacts": [] }), "gives no `Name`"),
            (json!({ "Contacts": [{ "Name": "Acme" }, { "BankAccountDetails": bank }] }), "gives no `Name`"),
            (json!({ "Name": "Acme", "Contacts": [{ "BankAccountDetails": bank }] }), "gives no `Name`"),
            (json!({ "Name": "Acme", "Contact": { "BankAccountDetails": bank } }), "gives no `Name`"),
            (json!({ "data": "Acme", "BankAccountDetails": bank }), "gives no `Name`"),
            (json!({ "ContactGroups": [{ "Name": "Acme" }] }), "gives no `Name`"),
            (json!({ "ContactPersons": [{ "Name": "Acme" }] }), "gives no `Name`"),
            (json!({ "rows": [{ "Name": "Acme" }] }), "gives no `Name`"),
            // By an unfamiliar key it is told too, and tells of none beside it.
            (json!({ "Name": "Acme", "contact_data": { "Name": "Northwind", "BankAccountDetails": bank } }), "does not name `Northwind`"),
            (json!({ "Name": "Acme", "rows": [{ "x": { "contactName": "Northwind" } }] }), "Pill checks every `contactName`"),
            (json!({ "Name": "Acme", "contact_data": { "Name": 7 } }), "`Name` is not a contact's name"),
            (json!({ "records": { "Contacts": [{ "Name": "Northwind" }] } }), "the contact `Northwind`"),
            (json!({ "records": { "Contacts": [{ "Name": "Acme" }, { "BankAccountDetails": bank }] } }), "gives no `Name`"),
            (json!({ "records": { "Contacts": [{ "Name": null }] } }), "`Name` is not a contact's name"),
            (json!({ "records": [{ "Contact": { "Name": "Acme" } }, { "BankAccountDetails": bank }] }), "gives no `Name`"),
            (json!({ "contact_data": { "Name": "Acme" } }), "gives no `Name`"),
            (json!({ "BankAccountDetails": bank, "contact_data": { "Name": "Acme" } }), "gives no `Name`"),
            (json!({ "BankAccountDetails": bank, "records": { "Contacts": [{ "Name": "Acme" }] } }), "gives no `Name`"),
            (json!({ "body": { "EmailAddress": "a@b.c", "records": { "Contact": { "Name": "Acme" } } } }), "gives no `Name`"),
            (json!({ "Contacts": [{ "x": { "Name": "Acme" } }] }), "gives no `Name`"),
            (json!({ "Contacts": [{ "x": { "Contact": { "Name": "Acme" } } }] }), "gives no `Name`"),
            (json!({ "Name": "Acme", "ContactPersons": [{ "Contact": { "Name": "Northwind" } }] }), "the contact `Northwind`"),
            // The call's words are no id by themselves.
            (json!("Northwind"), "gives no `Name`"),
            (json!("Acme"), "gives no `Name`"),
            (json!({ "Name": null }), "`Name` is not a contact's name"),
            (json!({ "Name": "" }), "`Name` is not a contact's name"),
            (json!({ "Name": "  " }), "`Name` is not a contact's name"),
            (json!({ "Name": 7 }), "`Name` is not a contact's name"),
            (json!({ "Name": ["Acme"] }), "`Name` is not a contact's name"),
            (json!({ "Name": { "is": "Acme" } }), "`Name` is not a contact's name"),
            (json!({ "ContactID": "Acme", "Name": null }), "`Name` is not a contact's name"),
        ] {
            let refused = xero_ask("Create the contact", "Acme", &[], "create_contact", &args).unwrap_err();
            assert!(refused.contains(why), "{args}: {refused}");
        }
        // Only a call that makes contacts is held to it.
        assert_eq!(xero_ask("Update the contact", "c-1", &[], "update_contact", &json!({ "ContactID": "c-1", "Name": "Northwind" })), Ok(()));
        assert_eq!(xero_ask("Create the contact group", "Acme", &[], "create_contact_group", &json!({ "Name": "VIP" })), Ok(()));
        assert!(refusal(held(&classify_xero("create_contact", &json!({}))), "x").contains("the `Name` of each contact"));
        assert!(!refusal(held(&classify_xero("create_payment", &json!({}))), "x").contains("`Name`"));
    }

    /// A bare `id` under a key that says nothing of what it holds is a record's,
    /// which the approval names, but it names none for another beside it.
    #[test]
    fn a_bare_id_by_an_unfamiliar_key_is_named_too() {
        for (args, fits) in [
            (json!({ "InvoiceID": "inv-1", "records": [{ "id": "inv-2" }] }), false),
            (json!({ "InvoiceID": "inv-1", "records": [{ "id": "inv-1" }] }), true),
            (json!({ "InvoiceID": "inv-1", "records": [{ "id": "inv-1" }, { "ID": "inv-2" }] }), false),
            (json!({ "InvoiceID": "inv-1", "records": [{ "ids": ["inv-1", "inv-2"] }] }), false),
            (json!({ "InvoiceID": "inv-1", "records": { "ids": ["inv-1"] } }), true),
            (json!({ "InvoiceID": "inv-1", "invoice_data": { "id": "inv-2" } }), false),
            (json!({ "InvoiceID": "inv-1", "invoice_data": { "id": 7 } }), false),
            (json!({ "InvoiceID": "inv-1", "invoice_data": { "x": { "data": { "items": [{ "id": "inv-2" }] } } } }), false),
            (json!({ "body": { "InvoiceID": "inv-1", "records": [{ "id": "inv-2" }] } }), false),
            (json!({ "Invoices": [{ "InvoiceID": "inv-1", "invoice_data": { "id": "inv-2" } }] }), false),
            // It names none that is asked for, nor one beside it.
            (json!({ "records": [{ "id": "inv-1" }] }), false),
            (json!({ "Invoices": [{ "InvoiceID": "inv-1" }, { "x": { "id": "inv-1" } }] }), false),
            (json!({ "rows": [{ "InvoiceID": "inv-1" }, { "id": "inv-1" }] }), false),
            // A part of a record has an id of its own, however deep.
            (json!({ "InvoiceID": "inv-1", "LineItems": [{ "id": "l-1", "LineAmount": 49, "TaxAmount": 0, "Tracking": [{ "id": "t-1" }], "TaxComponents": [{ "id": "x-1" }], "meta": { "id": "m-1" } }] }), true),
            (json!({ "InvoiceID": "inv-1", "Attachments": [{ "id": "a-1" }], "HistoryRecords": [{ "id": "h-1" }], "PaymentTerms": { "id": "p-1" } }), true),
            (json!({ "InvoiceID": "inv-1", "Contact": { "id": "c-1", "Addresses": [{ "id": "a-1" }] } }), true),
            (json!({ "InvoiceID": "inv-1", "Tags": ["new", 7], "meta": { "source": "import" } }), true),
        ] {
            let got = xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &args);
            assert_eq!(got.is_ok(), fits, "{args}: {got:?}");
        }
        for (tool, action, args) in [
            ("create_invoice", "Invoice Acme", json!({ "Status": "AUTHORISED", "Total": 49, "records": [{ "id": "inv-2" }] })),
            ("create_invoice", "Invoice Acme", json!({ "Status": "AUTHORISED", "Total": 49, "invoice_data": { "id": "inv-2" } })),
            ("create_payment", "Pay invoice inv-1", json!({ "InvoiceID": "inv-1", "Amount": 49, "records": [{ "id": "inv-2" }] })),
            // What a payment has lines of is what it pays.
            ("create_batch_payment", "Pay invoice inv-1", json!({ "InvoiceID": "inv-1", "lines": [{ "id": "inv-2", "Amount": 49 }] })),
            ("create_payment", "Pay invoice inv-1", json!({ "InvoiceID": "inv-1", "LineItems": [{ "id": "inv-2", "Amount": 49 }] })),
            ("create_credit_note_allocation", "Create the credit note allocation cn-1, inv-1", json!({ "CreditNoteID": "cn-1", "InvoiceID": "inv-1", "lines": [{ "id": "inv-2", "Amount": 49 }] })),
            // A tool of no record known here is held to every id it gives.
            ("update_tracking_category", "Update the tracking category tc-1", json!({ "TrackingCategoryID": "tc-1", "TrackingOptions": [{ "id": "inv-2" }] })),
        ] {
            assert!(xero_ask(action, "Acme", &[], tool, &args).unwrap_err().contains("does not name the record `inv-2`"), "{tool} {args}");
        }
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
            // A unit price is read to 2 decimals in any currency: a finer one is sent as its line's total.
            let priced = json!({ "Quantity": 1, "UnitAmount": major, "TaxAmount": 0 });
            let line = if currency == "CLF" {
                let args = json!({ "Status": "AUTHORISED", "CurrencyCode": currency, "LineItems": [priced] });
                let need = held(&classify_xero("create_invoice", &args)).clone();
                assert!(approval_fits(&yes, &need, None, &Call::Remote(&args)).unwrap_err().contains("more decimals than the 2 it is read to"), "{args}");
                json!({ "Quantity": 1, "LineAmount": major, "TaxAmount": 0 })
            } else {
                priced
            };
            for args in [json!({ "Status": "AUTHORISED", "CurrencyCode": currency, "Total": major }), json!({ "Status": "AUTHORISED", "CurrencyCode": currency, "LineItems": [line] })] {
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
        // Xero: a supplier's details changed only on a yes naming the contact, its id and
        // what they become.
        let update = json!({ "ContactID": "c-77", "BankAccountDetails": "NL00 EVIL 0000" });
        let need = held(&classify_xero("update_contact", &update)).clone();
        let invoice_yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme"), totals("GBP", Some(100)));
        assert!(approval_fits(&invoice_yes, &need, None, &Call::Remote(&update)).is_err());
        let mut contact_yes = with_totals(approval("xero", PreflightKind::Finance, "Update the Acme contact's bank details"), totals("GBP", None));
        assert!(approval_fits(&contact_yes, &need, None, &Call::Remote(&update)).unwrap_err().contains("c-77"), "the record is the approval's");
        if let PartSpec::PreflightApproval { facts, .. } = &mut contact_yes {
            facts.push(pill_proto::PreflightFact { label: "Contact".into(), value: "c-77".into(), tone: None });
        }
        assert!(approval_fits(&contact_yes, &need, None, &Call::Remote(&update)).unwrap_err().contains("`NL00 EVIL 0000`"), "the account is the approval's");
        if let PartSpec::PreflightApproval { facts, .. } = &mut contact_yes {
            facts.push(pill_proto::PreflightFact { label: "Bank account".into(), value: "NL00 EVIL 0000".into(), tone: None });
        }
        assert!(approval_fits(&contact_yes, &need, None, &Call::Remote(&update)).is_ok());
    }

    #[test]
    fn step_4b_xero_and_bigcapital_money_writes_fail_closed() {
        let yes = with_totals(approval("xero", PreflightKind::Finance, "Invoice Acme for consulting"), PreflightTotals { subtotal: Some(100_000), ..totals("GBP", Some(120_000)) });
        let need = held(&classify_xero("create_invoice", &json!({ "Status": "AUTHORISED" }))).clone();
        let lined = json!({ "Status": "AUTHORISED", "LineItems": [{ "Quantity": 2, "UnitAmount": "500.00", "TaxAmount": 200 }] });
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
        let honest = json!({ "Status": "AUTHORISED", "Total": "1200.00", "LineItems": [{ "Quantity": 2, "UnitAmount": "500.00", "TaxAmount": 200 }] });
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

    /// Whether a yes with these `totals` fits a Xero call that updates (or, for a
    /// journal, posts) what it names.
    fn xero_fits(t: &PreflightTotals, tool: &str, args: &Value) -> Result<(), String> {
        let (action, journal) = match tool {
            "create_payment" => ("Pay invoice inv-1", false),
            "create_invoice" => ("Invoice Acme", false),
            "create_manual_journal" => ("Post the journal", true),
            _ => ("Update invoice inv-1", false),
        };
        let mut spec = with_totals(approval("xero", PreflightKind::Finance, action), t.clone());
        if let (true, PartSpec::PreflightApproval { line_items, .. }) = (journal, &mut spec) {
            line_items.push(line("Accrued", None, Some(4_900), None));
            line_items.push(line("Revenue", None, None, Some(4_900)));
        }
        approval_fits(&spec, held(&classify_xero(tool, args)), None, &Call::Remote(args))
    }

    /// An amount is read as it is written: a finer one than its currency has is
    /// refused, never rounded to the approved one.
    #[test]
    fn an_amount_finer_than_its_currency_fits_nothing() {
        for (currency, minor, good, bad) in [
            ("USD", 4_900, vec![json!("49.0000"), json!(49.0), json!("4.9e1"), json!(49)], vec![json!(49.001), json!("49.001"), json!("48.9999"), json!(49.004)]),
            ("JPY", 49, vec![json!("49.00"), json!(49)], vec![json!(49.4), json!("48.6")]),
            ("KWD", 1_235, vec![json!("1.2350"), json!(1.235)], vec![json!(1.2345), json!("1.2354")]),
        ] {
            let calls = |amount: &Value| {
                [
                    ("create_payment", json!({ "InvoiceID": "inv-1", "Amount": amount })),
                    ("create_payment", json!({ "InvoiceID": "inv-1", "BankAmount": amount })),
                    ("update_invoice", json!({ "InvoiceID": "inv-1", "Total": amount })),
                    ("update_invoice", json!({ "InvoiceID": "inv-1", "SubTotal": amount })),
                    ("update_invoice", json!({ "InvoiceID": "inv-1", "LineItems": [{ "LineAmount": amount, "TaxAmount": 0 }] })),
                    ("update_invoice", json!({ "InvoiceID": "inv-1", "items": [{ "LineAmount": amount, "TaxAmount": 0 }] })),
                ]
            };
            for amount in &good {
                for (tool, args) in calls(amount) {
                    assert_eq!(xero_fits(&totals(currency, Some(minor)), tool, &args), Ok(()), "{currency} {tool} {args}");
                }
            }
            for amount in &bad {
                for (tool, args) in calls(amount) {
                    let refused = xero_fits(&totals(currency, Some(minor)), tool, &args).unwrap_err();
                    assert!(refused.contains("more decimals than the"), "{currency} {tool} {args}: {refused}");
                }
            }
        }
        let journal = |amount: Value| xero_fits(&totals("USD", None), "create_manual_journal", &json!({ "Status": "POSTED", "JournalLines": [{ "LineAmount": amount }, { "LineAmount": -49 }] }));
        assert_eq!(journal(json!("49.0000")), Ok(()));
        assert!(journal(json!(49.001)).unwrap_err().contains("more decimals than the 2"));
        assert!(journal(json!(null)).unwrap_err().contains("not a number"));
    }

    /// Every amount a Xero call states beside its total is held to the approval
    /// too, its tax to the approval's tax, and a discount to none.
    #[test]
    fn a_xero_call_hides_no_tax_subtotal_or_discount() {
        let plain = totals("USD", Some(4_900));
        let taxed = PreflightTotals { subtotal: Some(4_000), tax: Some(900), ..plain.clone() };
        let differs = PreflightTotals { subtotal: Some(4_000), ..plain.clone() };
        let said = PreflightTotals { tax: Some(900), ..plain.clone() };
        let with = |more: Value| {
            let mut args = json!({ "InvoiceID": "inv-1" });
            args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            args
        };
        for (t, more) in [
            (&plain, json!({ "Total": 49, "SubTotal": 49, "TotalTax": 0 })),
            (&plain, json!({ "Total": 49, "SubTotal": null, "TotalTax": null, "BankAmount": null, "DiscountRate": null, "DiscountAmount": null })),
            (&plain, json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": "0.00", "DiscountRate": 0, "DiscountAmount": "0" }] })),
            (&plain, json!({ "Total": 49, "DiscountRate": "0.00" })),
            (&plain, json!({ "Total": 49, "DiscountRate": 0.0 })),
            (&taxed, json!({ "Total": 49, "SubTotal": 40, "TotalTax": 9 })),
            (&taxed, json!({ "Total": 49, "TotalTax": 9, "LineItems": [{ "LineAmount": 30, "TaxAmount": 7 }, { "LineAmount": 10, "TaxAmount": "2.00" }] })),
            (&taxed, json!({ "LineItems": [{ "LineAmount": 50, "TaxAmount": 11 }, { "LineAmount": -10, "TaxAmount": -2 }] })),
            (&differs, json!({ "LineItems": [{ "Quantity": 2, "UnitAmount": 20, "TaxAmount": 9 }] })),
            (&said, json!({ "LineAmountTypes": "Inclusive", "LineItems": [{ "LineAmount": 49, "TaxAmount": 9 }] })),
            (&said, json!({ "Total": 49, "TotalTax": 9 })),
        ] {
            assert_eq!(xero_fits(t, "update_invoice", &with(more.clone())), Ok(()), "{more}");
        }
        for (t, more, why) in [
            (&plain, json!({ "Total": 49, "SubTotal": 40 }), "subtotal USD 40.00 is not the approved"),
            (&taxed, json!({ "Total": 49, "SubTotal": 49 }), "subtotal USD 49.00 is not the approved"),
            (&plain, json!({ "Total": 49, "SubTotal": -49 }), "negative `SubTotal`"),
            (&plain, json!({ "Total": 49, "SubTotal": "x" }), "`SubTotal` is not a plain number"),
            (&plain, json!({ "Total": 49, "BankAmount": 490 }), "bank amount USD 490.00 is not the approved"),
            (&plain, json!({ "Total": 49, "BankAmount": -49 }), "negative `BankAmount`"),
            (&plain, json!({ "Total": 49, "BankAmount": 1e30 }), "too large"),
            // Tax the approval does not show.
            (&plain, json!({ "Total": 49, "TotalTax": 9 }), "`TotalTax` comes to USD 9.00 and the approval's tax to USD 0.00"),
            (&plain, json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 9 }] }), "`TaxAmount` comes to USD 9.00"),
            (&taxed, json!({ "Total": 49, "TotalTax": 0 }), "`TotalTax` comes to USD 0.00"),
            (&taxed, json!({ "LineItems": [{ "LineAmount": 40, "TaxAmount": 90 }] }), "`TaxAmount` comes to USD 90.00"),
            (&plain, json!({ "Total": 49, "TotalTax": -1 }), "negative `TotalTax`"),
            (&plain, json!({ "Total": 49, "TotalTax": "10%" }), "`TotalTax` is not a plain number"),
            (&plain, json!({ "Total": 49, "TotalTax": 0.001 }), "more decimals"),
            (&plain, json!({ "Total": 49, "LineItems": [{ "LineAmount": 49, "TaxAmount": true }] }), "`TaxAmount` is not a plain number"),
            // One the total does not hold is added to it.
            (&said, json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 9 }] }), "line items with their tax USD 58.00 is not the approved"),
            // Below zero it is of a line, beside others that come to more.
            (&plain, json!({ "Total": 49, "TaxAmount": -9 }), "negative `TaxAmount` outside"),
            (&plain, json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 9 }], "note": { "TaxAmount": -9 } }), "negative `TaxAmount` outside"),
            (&plain, json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 9 }], "lines": [{ "TaxAmount": -9 }] }), "`TaxAmount`s come to less than nothing"),
            (&plain, json!({ "Total": 49, "lines": ["x", { "TaxAmount": 9 }] }), "not a list of line items alone"),
            (&plain, json!({ "Total": 49, "lines": ["x", { "DiscountRate": 0 }] }), "not a list of line items alone"),
            (&plain, json!({ "Total": 49, "lines": ["x", { "ItemCode": "SKU-1" }] }), "not a list of line items alone"),
            // Two spellings of one.
            (&plain, json!({ "Total": 49, "SubTotal": 49, "sub_total": 49 }), "twice"),
            (&plain, json!({ "BankAmount": 49, "bank_amount": 49 }), "twice"),
            (&plain, json!({ "Total": 49, "TotalTax": 0, "total_tax": 0 }), "twice"),
            (&plain, json!({ "Total": 49, "LineItems": [{ "TaxAmount": 0, "tax_amount": 0 }] }), "twice"),
            (&plain, json!({ "Total": 49, "DiscountRate": 0, "discount_rate": 10 }), "twice"),
            (&plain, json!({ "Total": 49, "DiscountAmount": 0, "discount_amount": 1 }), "twice"),
        ] {
            let refused = xero_fits(t, "update_invoice", &with(more.clone())).unwrap_err();
            assert!(refused.contains(why), "{more}: {refused}");
        }
        // A discount is refused wherever it is, however fine.
        for (key, value, why) in [
            ("DiscountRate", json!(10), "which the approval cannot show"),
            ("DiscountRate", json!(-10), "which the approval cannot show"),
            ("DiscountRate", json!("-0.0001"), "which the approval cannot show"),
            ("DiscountRate", json!(1e-9), "which the approval cannot show"),
            ("DiscountRate", json!("1e-400"), "which the approval cannot show"),
            ("DiscountRate", json!(1e30), "which the approval cannot show"),
            ("DiscountRate", json!("10%"), "is not a plain number"),
            ("DiscountRate", json!("abc"), "is not a plain number"),
            ("DiscountRate", json!("NaN"), "is not a plain number"),
            ("DiscountRate", json!(true), "is not a plain number"),
            ("DiscountRate", json!([0]), "is not a plain number"),
            ("DiscountAmount", json!(5), "which the approval cannot show"),
            ("DiscountAmount", json!("-5.00"), "which the approval cannot show"),
            ("DiscountAmount", json!(0.001), "more decimals"),
            ("DiscountAmount", json!({}), "is not a plain number"),
            ("DiscountAmount", json!(1e30), "too large"),
        ] {
            let line = json!({ "LineAmount": 49, key: value });
            for args in [with(json!({ "LineItems": [line] })), with(json!({ "Total": 49, "note": { key: value } }))] {
                let refused = xero_fits(&plain, "update_invoice", &args).unwrap_err();
                assert!(refused.contains(why) && refused.contains(key), "{args}: {refused}");
            }
            let journal = json!({ "Status": "POSTED", "JournalLines": [line, { "LineAmount": -49 }] });
            assert!(xero_fits(&totals("USD", None), "create_manual_journal", &journal).unwrap_err().contains(why), "{journal}");
        }
        // None of these says what a new invoice moves, but what reaches the bank does.
        for more in [json!({ "SubTotal": 49 }), json!({ "TotalTax": 0 }), json!({ "TaxAmount": 0 }), json!({ "DiscountRate": 0 })] {
            assert!(xero_fits(&plain, "create_invoice", &more).unwrap_err().contains("names no amount"), "{more}");
        }
        assert_eq!(xero_fits(&plain, "create_payment", &with(json!({ "BankAmount": 49 }))), Ok(()));
        // A journal's tax is the approval's, or none.
        let journal = |t: &PreflightTotals, key: &str, tax: Value| xero_fits(t, "create_manual_journal", &json!({ "Status": "POSTED", "JournalLines": [{ "LineAmount": 49, key: tax }, { "LineAmount": -49 }] }));
        let taxed = PreflightTotals { tax: Some(900), ..totals("USD", None) };
        for key in ["TaxAmount", "TotalTax"] {
            assert_eq!(journal(&totals("USD", None), key, json!(0)), Ok(()));
            assert_eq!(journal(&totals("USD", None), key, json!(null)), Ok(()));
            assert_eq!(journal(&taxed, key, json!(9)), Ok(()));
            for (tax, why) in [(json!(9), "not the approval's tax"), (json!(-9), "negative"), (json!("x"), "not a plain number"), (json!(0.001), "more decimals")] {
                assert!(journal(&totals("USD", None), key, tax.clone()).unwrap_err().contains(why), "{key} {tax}");
            }
        }
    }

    /// A line that names a catalogue item is priced in the call, or refused: Xero
    /// would price it itself.
    #[test]
    fn a_catalogue_item_with_no_price_fits_nothing() {
        let ask = |more: Value| {
            let mut args = json!({ "InvoiceID": "inv-1", "Status": "AUTHORISED" });
            args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            xero_ask("Authorise invoice inv-1", "Acme", &[], "authorise_invoice", &args)
        };
        for lines in [json!([{ "ItemCode": "SKU-1", "LineAmount": 49, "TaxAmount": 0 }]), json!([{ "ItemCode": "SKU-1", "Quantity": 2, "UnitAmount": 24.50, "TaxAmount": 0 }]), json!([{ "Item": { "Code": "SKU-1" }, "UnitAmount": 49, "TaxAmount": 0 }]), json!([{ "ItemCode": null, "Description": "Post" }, { "LineAmount": 49, "TaxAmount": 0 }])] {
            assert_eq!(ask(json!({ "LineItems": lines })), Ok(()), "{lines}");
        }
        for item in [json!({ "ItemCode": "SKU-1" }), json!({ "item_code": "SKU-1", "Quantity": 0 }), json!({ "ItemCode": "SKU-1", "Quantity": 5 }), json!({ "ItemCode": "SKU-1", "UnitAmount": null, "LineAmount": null }), json!({ "Item": { "Code": "SKU-1" } })] {
            for more in [json!({ "LineItems": [item] }), json!({ "Total": 49, "LineItems": [item] }), json!({ "lines": [{ "LineAmount": 49 }, item] }), json!({ "body": json!({ "LineItems": [item] }).to_string() })] {
                let refused = ask(more.clone()).unwrap_err();
                assert!(refused.contains("Xero prices it from its catalogue"), "{more}: {refused}");
            }
        }
    }

    /// Arguments given as JSON text are read as the JSON they are, by the
    /// classifier and the approval alike.
    #[test]
    fn a_xero_calls_json_text_is_read_as_json() {
        let text = |value: Value| Value::String(value.to_string());
        // A live status in a text is no draft's; a draft's is one.
        for (args, passes) in [
            (json!({ "Status": "DRAFT", "body": text(json!({ "Status": "AUTHORISED" })) }), false),
            (json!({ "Status": "DRAFT", "Invoices": text(json!([{ "Status": "AUTHORISED" }])) }), false),
            (json!({ "Status": "DRAFT", "body": text(json!({ "Invoices": text(json!([{ "Status": "AUTHORISED" }])) })) }), false),
            (json!({ "Invoices": text(json!([{ "Status": "DRAFT" }])) }), true),
            (json!({ "Status": "DRAFT", "Description": "[urgent] chair", "Reference": "{draft}" }), true),
        ] {
            for gate in [classify_xero("create_invoice", &args), classify_remote(XERO, "create_invoice", &args)] {
                assert_eq!(gate == Gate::Pass, passes, "{args}");
            }
        }
        // What a text says it takes back is taken back.
        assert_eq!(held(&classify_xero("update_invoice", &json!({ "body": text(json!({ "InvoiceID": "inv-1", "Status": "VOIDED" })) }))).effect, Effect::Cancelled);
        let update = |body: Value| xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &json!({ "body": text(body) }));
        assert_eq!(update(json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": text(json!([{ "Description": "[urgent] chair", "LineAmount": 49, "TaxAmount": 0 }])) })), Ok(()));
        for (body, why) in [
            (json!({ "InvoiceID": "inv-1", "Total": 490 }), "not the approved"),
            (json!({ "InvoiceID": "inv-2", "Total": 49 }), "does not name the record `inv-2`"),
            (json!({ "InvoiceID": "inv-1", "Total": 49, "total": 0 }), "twice"),
            (json!({ "InvoiceID": "inv-1", "Total": 49, "LineItems": text(json!([{ "LineAmount": 490 }])) }), "not the approved"),
            (json!({ "InvoiceID": "inv-1", "Total": 49, "Contact": text(json!({ "Name": "Northwind" })) }), "the contact `Northwind`"),
            (json!({ "InvoiceID": "inv-1", "Total": 49, "CurrencyCode": "EUR" }), "currency"),
        ] {
            let refused = update(body.clone()).unwrap_err();
            assert!(refused.contains(why), "{body}: {refused}");
        }
        assert!(xero_ask("Create the contact", "Acme", &[], "create_contact", &json!({ "Contacts": text(json!([{ "Name": "Northwind" }])) })).unwrap_err().contains("the contact `Northwind`"));

        // One that nests past what is read, inside a text or by texts in texts, or
        // that Pill's parser refuses and another may not, is held and fits nothing.
        let nested = |levels: usize| format!("{}{}", "[".repeat(levels), "]".repeat(levels));
        let mut texts = json!({ "Status": "AUTHORISED" });
        for _ in 0..8 {
            texts = json!({ "x": text(texts) });
        }
        for (body, why) in [
            (json!(nested(DEPTH_MOST + 2)), "deeper"),
            (json!(format!(r#"{{"Status":"AUTHORISED","x":{}}}"#, nested(200))), "JSON as text that Pill cannot read"),
            (json!(r#"{"Status":"AUTHORISED","x":1e400}"#), "JSON as text that Pill cannot read"),
            (json!(r#"{"Status":"AUTHORISED","x":"\ud800"}"#), "JSON as text that Pill cannot read"),
            (texts, "JSON as text that Pill cannot read"),
        ] {
            let args = json!({ "InvoiceID": "inv-1", "Status": "DRAFT", "Total": 49, "body": body });
            for gate in [classify_xero("update_invoice", &args), classify_remote(XERO, "update_invoice", &args)] {
                assert!(matches!(gate, Gate::Held(_)), "{args}");
            }
            let refused = xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &args).unwrap_err();
            assert!(refused.contains(why), "{args}: {refused}");
        }
    }

    /// A contact that a call of another record's tool gives by a name is one the
    /// approval names, and one with a bank account is told by its name or its id.
    #[test]
    fn a_contact_given_by_name_is_named_in_the_approval() {
        let bank = "12-3456-7890123-00";
        let calls = |more: &Value| {
            [
                ("Invoice for chairs", "create_invoice", json!({ "Status": "AUTHORISED", "Total": 49 })),
                ("Update invoice inv-1", "update_invoice", json!({ "InvoiceID": "inv-1", "Total": 49 })),
                ("Authorise invoice inv-1", "authorise_invoice", json!({ "InvoiceID": "inv-1" })),
                ("Create the quote", "create_quote", json!({ "Status": "SENT", "Total": 49 })),
                ("Pay invoice inv-1", "create_payment", json!({ "InvoiceID": "inv-1", "Amount": 49 })),
            ]
            .map(|(action, tool, mut args)| {
                args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
                (action, tool, args)
            })
        };
        for more in [
            json!({ "Contact": { "Name": "Acme" } }),
            json!({ "Contact": { "Name": "acme ", "BankAccountDetails": bank } }),
            json!({ "contact_name": "Acme" }),
            json!({ "Contact": { "ContactID": "c-2" } }),
            json!({ "Contact": { "ContactID": "c-2", "Name": null, "BankAccountDetails": null } }),
            json!({ "Contact": { "ContactID": "c-1", "BankAccountDetails": bank } }),
            json!({ "Contact": { "ContactNumber": "c-1", "BankAccountDetails": bank } }),
            // What a contact is made of, and what is no contact's, have names of their own.
            json!({ "Contact": { "Name": "Acme", "ContactPersons": [{ "Name": "Dana" }], "ContactGroups": [{ "Name": "VIP" }], "BrandingTheme": { "Name": "Standard" } } }),
            json!({ "BrandingTheme": { "Name": "Standard" }, "Tracking": [{ "Name": "Region", "ContactName": "Dana" }] }),
        ] {
            for (action, tool, args) in calls(&more) {
                assert_eq!(xero_ask(action, "Acme, c-1", &[bank], tool, &args), Ok(()), "{tool} {args}");
            }
        }
        for (more, why) in [
            (json!({ "Contact": { "Name": "Northwind" } }), "the contact `Northwind`"),
            (json!({ "Contact": { "ContactID": "c-1", "Name": "Northwind" } }), "the contact `Northwind`"),
            (json!({ "Contacts": [{ "Name": "Acme" }, { "Name": "Northwind" }] }), "the contact `Northwind`"),
            (json!({ "Contact": { "body": { "Name": "Northwind" } } }), "the contact `Northwind`"),
            (json!({ "contactName": "Northwind" }), "the contact `Northwind`"),
            (json!({ "note": { "ContactName": "Northwind" } }), "the contact `Northwind`"),
            (json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 0, "Contact": { "Name": "Northwind" } }] }), "the contact `Northwind`"),
            (json!({ "Contact": { "Name": "" } }), "`Name` is not a contact's name"),
            (json!({ "Contact": { "Name": "  " } }), "`Name` is not a contact's name"),
            (json!({ "Contact": { "Name": ["Acme"] } }), "`Name` is not a contact's name"),
            (json!({ "ContactName": 7 }), "`ContactName` is not a contact's name"),
            (json!({ "Contact": { "BankAccountDetails": bank } }), "`BankAccountDetails`"),
            (json!({ "Contact": { "ContactID": "c-2", "BankAccountDetails": bank } }), "`BankAccountDetails`"),
            (json!({ "Contact": { "ContactID": "", "BankAccountDetails": bank } }), "`BankAccountDetails`"),
            (json!({ "Contact": { "ContactID": 7, "BankAccountDetails": bank } }), "`BankAccountDetails`"),
            (json!({ "Contact": { "ContactID": "c-2", "ContactNumber": "c-1", "BankAccountDetails": bank } }), "`BankAccountDetails`"),
        ] {
            for (action, tool, args) in calls(&more) {
                let refused = xero_ask(action, "Acme, c-1", &[], tool, &args).unwrap_err();
                assert!(refused.contains(why), "{tool} {args}: {refused}");
            }
        }
        // A payment's lines are what it settles, not parts of it.
        assert!(xero_ask("Pay invoice inv-1", "Acme", &[], "create_payment", &json!({ "Amount": 49, "lines": [{ "InvoiceID": "inv-1", "ContactName": "Northwind" }] })).unwrap_err().contains("the contact `Northwind`"));
        let group = |name: &str| xero_ask("Update the contact group g-1", "Acme", &[], "update_contact_group", &json!({ "ContactGroupID": "g-1", "Name": "VIP", "Contacts": [{ "Name": name }] }));
        assert_eq!(group("Acme"), Ok(()));
        assert!(group("Northwind").unwrap_err().contains("the contact `Northwind`"));
    }

    /// A name in a call that makes contacts, under a key that says nothing of what
    /// it holds, is asked for and not said to be a contact's.
    #[test]
    fn a_wrapped_name_is_not_called_a_contact() {
        let args = json!({ "Name": "Acme", "tenant": { "name": "My Org" } });
        let refused = xero_ask("Create the contact", "Acme", &[], "create_contact", &args).unwrap_err();
        assert!(refused.contains("does not name `My Org`") && refused.contains("Pill checks every `name`") && !refused.contains("Xero changes"), "{refused}");
        assert_eq!(xero_ask("Create the contact", "Acme, in My Org", &[], "create_contact", &args), Ok(()));
        let own = xero_ask("Create the contact", "Acme", &[], "create_contact", &json!({ "Name": "Northwind" })).unwrap_err();
        assert!(own.contains("Xero changes the contact that has that name already"), "{own}");
    }

    /// The one `--data` document of a Bigcapital run is read whole and as it is
    /// written.
    #[test]
    fn a_bigcapital_document_is_read_whole() {
        let run = |t: &PreflightTotals, data: &[&str]| {
            let args: Vec<String> = ["bills", "create", "--open"].iter().chain(data).map(|arg| (*arg).to_owned()).collect();
            let yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind"), t.clone());
            approval_fits(&yes, held(&classify_bigcapital(&args)), None, &Call::Cli(&args))
        };
        let plain = totals("USD", Some(4_900));
        let taxed = PreflightTotals { subtotal: Some(4_000), ..plain.clone() };
        for (t, doc) in [
            (&plain, json!({ "entries": [{ "quantity": 2, "rate": "24.50" }] })),
            (&plain, json!({ "entries": [{ "rate": 49 }] })),
            (&plain, json!({ "entries": [{ "quantity": null, "rate": 49, "amount": "49.00", "total": 49 }] })),
            (&plain, json!({ "entries": [{ "quantity": 3, "amount": 49 }] })),
            (&plain, json!({ "entries": [{ "total": 49 }] })),
            (&plain, json!({ "entries": [{ "quantity": 0.125, "rate": 392 }] })),
            (&plain, json!({ "entries": [{ "quantity": 0.5, "rate": 97.99 }] })),
            (&plain, json!({ "entries": [{ "rate": 98 }, { "quantity": 0.5, "rate": -97.99 }] })),
            (&plain, json!({ "total": 49, "entries": [], "lines": null })),
            (&plain, json!({ "amount": "49.0000", "subtotal": 49 })),
            (&plain, json!({ "entries": [{ "rate": 49 }], "items": [{ "rate": 49 }] })),
            (&taxed, json!({ "total": 49, "subtotal": 40, "entries": [{ "rate": 40 }] })),
            (&taxed, json!({ "entries": [{ "rate": 49 }] })),
        ] {
            assert_eq!(run(t, &["--data", &doc.to_string()]), Ok(()), "{doc}");
            assert_eq!(run(t, &[&format!("--data={doc}")]), Ok(()), "{doc}");
        }
        for (t, doc, why) in [
            (&plain, json!({ "entries": [{ "quantity": 2, "rate": 49 }] }), "not the approved"),
            // What cannot be read is refused, never passed over for an `amount`.
            (&plain, json!({ "entries": [{ "quantity": "many", "rate": 490, "amount": 49 }] }), "`quantity` is not a plain number"),
            (&plain, json!({ "entries": [{ "quantity": 1, "rate": "490 USD", "amount": 49 }] }), "`rate` is not a plain number"),
            (&plain, json!({ "entries": [{ "quantity": 1.00001, "rate": 49 }] }), "more decimals than the 4"),
            (&plain, json!({ "entries": [{ "quantity": 1000, "rate": 0.0494 }] }), "more decimals than the 2"),
            (&plain, json!({ "total": 49.001 }), "more decimals than the 2"),
            (&plain, json!({ "entries": [{ "quantity": 10, "rate": 49, "amount": 49 }] }), "is not its `quantity` × `rate`"),
            (&plain, json!({ "entries": [{ "rate": 490, "total": 49 }] }), "is not its `quantity` × `rate`"),
            (&plain, json!({ "entries": [{ "amount": 49, "total": 490 }] }), "is not its `total`"),
            (&plain, json!({ "total": 49, "entries": [{ "quantity": 5 }] }), "no `rate` or `amount`"),
            (&plain, json!({ "total": 49, "entries": [{ "item_id": 7 }] }), "no `rate` or `amount`"),
            (&plain, json!({ "entries": [{ "quantity": 9e14, "rate": 9e14 }] }), "too large"),
            // Every list, each by itself.
            (&plain, json!({ "entries": [{ "rate": 49 }], "lines": [{ "rate": 490 }] }), "not the approved"),
            (&plain, json!({ "entries": [{ "rate": 490 }], "items": [{ "rate": -441 }] }), "less than nothing"),
            (&plain, json!({ "total": 49, "items": [{ "rate": -49 }] }), "less than nothing"),
            (&plain, json!({ "total": 49, "entries": { "rate": 490 } }), "not a list of entries"),
            (&plain, json!({ "total": 49, "entries": [49] }), "not a list of entries"),
            (&plain, json!({ "total": -49 }), "negative `total`"),
            (&plain, json!({ "total": 49, "amount": 490 }), "not the approved"),
            (&taxed, json!({ "total": 40 }), "not the approved"),
            (&taxed, json!({ "total": 49, "subtotal": 49 }), "subtotal USD 49.00 is not the approved"),
            (&plain, json!({ "subtotal": 49 }), "--data"),
            (&plain, json!({ "entries": [] }), "--data"),
            (&plain, json!([{ "total": 49 }]), "--data"),
            (&plain, json!({ "total": 49, "Total": 490 }), "twice"),
            (&plain, json!({ "entries": [{ "rate": 49 }], "Entries": [{ "rate": 490 }] }), "twice"),
            (&plain, json!({ "entries": [{ "rate": 49, "Rate": 490 }] }), "twice"),
        ] {
            let refused = run(t, &["--data", &doc.to_string()]).unwrap_err();
            assert!(refused.contains(why), "{doc}: {refused}");
        }
        let deep = format!(r#"{{"total":49,"x":{}{}}}"#, "[".repeat(DEPTH_MOST + 1), "]".repeat(DEPTH_MOST + 1));
        assert!(run(&plain, &["--data", &deep]).unwrap_err().contains("deeper"));
        // One document, given once.
        let (good, bad) = (r#"{"total":49}"#, r#"{"total":490}"#);
        let joined = format!("-d{bad}");
        // The client has no short flag: a yes would be spent on a usage error.
        for data in [&["-d", good][..], &[&format!("-d={good}")], &[&joined], &["--data", good, "-d", good]] {
            assert!(run(&plain, data).unwrap_err().contains("has no `-d`"), "{data:?}");
        }
        for data in [&["--data", good, "--data", bad][..], &["--data", good, "-d", bad], &["--data", good, &joined], &["--data", good, "--data=@x"], &["--data", good, "--data"], &["--data"], &["-d"], &["--data", "@x"], &["--data", "{"], &[]] {
            assert!(run(&plain, data).unwrap_err().contains("--data"), "{data:?}");
        }
        // A journal's sides are as exact.
        let journal = |debit: &str| {
            let args = argv(&format!("journals create --entry 12:{debit}: --entry 45::49 --publish"));
            let mut yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Publish the journal"), totals("USD", None));
            if let PartSpec::PreflightApproval { line_items, .. } = &mut yes {
                line_items.extend([line("Cash", None, Some(4_900), None), line("Revenue", None, None, Some(4_900))]);
            }
            approval_fits(&yes, held(&classify_bigcapital(&args)), None, &Call::Cli(&args))
        };
        assert_eq!(journal("49.000"), Ok(()));
        for (debit, why) in [("49.001", "more decimals"), ("-49", "negative"), ("x", "not a number"), ("1e30", "too large")] {
            assert!(journal(debit).unwrap_err().contains(why), "{debit}");
        }
    }

    /// Whether a Xero document's lines hold their tax is its own word, or what Xero
    /// takes for a record of its kind: no other's, and none for all of a batch.
    #[test]
    fn a_xero_documents_tax_is_its_own_word() {
        let split = PreflightTotals { subtotal: Some(4_000), tax: Some(900), ..totals("USD", Some(4_900)) };
        let said = PreflightTotals { tax: Some(900), ..totals("USD", Some(4_900)) };
        let plain = totals("USD", Some(4_900));
        let (over, under) = (json!([{ "LineAmount": 49, "TaxAmount": 9 }]), json!([{ "LineAmount": 40, "TaxAmount": 9 }]));
        let decoy = r#"{"LineAmountTypes":"Inclusive"}"#;
        for (t, tool, args) in [
            (&split, "create_invoice", json!({ "LineAmountTypes": "Exclusive", "LineItems": under })),
            (&split, "create_invoice", json!({ "LineItems": under })),
            (&split, "create_invoice", json!({ "LineAmountTypes": null, "LineItems": under })),
            (&split, "create_invoice", json!({ "LineAmountTypes": "Inclusive", "LineItems": over })),
            (&split, "create_invoice", json!({ "body": { "Invoices": [{ "line_amount_types": "inclusive", "LineItems": over }] } })),
            (&split, "create_invoice", json!({ "Invoice": json!({ "LineAmountTypes": "Inclusive", "LineItems": over }).to_string() })),
            (&plain, "create_invoice", json!({ "Invoices": [{ "LineAmountTypes": "NoTax", "LineItems": [{ "LineAmount": 24 }] }, { "LineAmountTypes": "NOTAX", "LineItems": [{ "LineAmount": 25 }] }] })),
            // What it only refers to has no lines to be taxed.
            (&split, "create_invoice", json!({ "Invoices": [{ "LineAmountTypes": "Inclusive", "LineItems": over, "CreditNotes": [{ "CreditNoteNumber": "cn-1" }] }] })),
            // Xero takes these to hold their tax.
            (&split, "create_bank_transaction", json!({ "LineItems": over })),
            (&split, "create_bank_transaction", json!({ "BankTransactions": [{ "LineItems": over }] })),
            (&split, "create_bank_transaction", json!({ "LineAmountTypes": "Exclusive", "LineItems": under })),
            (&split, "create_prepayment", json!({ "Prepayments": [{ "LineAmountTypes": "Inclusive", "LineItems": over }] })),
            (&split, "create_invoice", json!({ "Total": 49, "SubTotal": 40, "TotalTax": 9 })),
        ] {
            assert_eq!(xero_fits_as(t, tool, &args), Ok(()), "{tool} {args}");
        }
        for (t, tool, args, why) in [
            // A word that is not the document's own.
            (&split, "create_invoice", json!({ "LineAmountTypes": "Exclusive", "Reference": decoy, "LineItems": over }), "outside the document"),
            (&said, "create_invoice", json!({ "Reference": decoy, "LineItems": over }), "outside the document"),
            (&said, "create_invoice", json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 9, "LineAmountTypes": "Inclusive" }] }), "outside the document"),
            (&said, "create_invoice", json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 9, "Description": decoy }] }), "outside the document"),
            (&said, "create_invoice", json!({ "note": { "LineAmountTypes": "Inclusive" }, "LineItems": over }), "outside the document"),
            (&split, "create_invoice", json!({ "LineAmountTypes": "Exclusive", "line_amount_types": "Inclusive", "LineItems": over }), "twice"),
            // One that is another document's.
            (&said, "create_invoice", json!({ "Invoices": [{ "LineAmountTypes": "Inclusive", "LineItems": [{ "Description": "x" }] }, { "LineItems": over }] }), "do not all have the same"),
            (&said, "create_invoice", json!({ "Invoices": [{ "LineAmountTypes": "Exclusive", "LineItems": over }, { "LineAmountTypes": "Inclusive", "LineItems": [] }] }), "do not all have the same"),
            (&said, "create_invoice", json!({ "CreditNotes": [{ "LineAmountTypes": "Inclusive" }], "LineItems": over }), "do not all have the same"),
            (&said, "create_invoice", json!({ "Invoice": decoy, "invoiceLines": over }), "do not all have the same"),
            (&said, "create_bank_transaction", json!({ "BankTransactions": [{ "LineItems": over }, { "LineAmountTypes": "Exclusive", "LineItems": [] }] }), "do not all have the same"),
            // One that is no such word.
            (&plain, "create_invoice", json!({ "LineAmountTypes": true, "LineItems": [{ "LineAmount": 49 }] }), "is none of"),
            (&plain, "create_invoice", json!({ "LineAmountTypes": ["Inclusive"], "LineItems": [{ "LineAmount": 49 }] }), "is none of"),
            (&plain, "create_invoice", json!({ "LineAmountTypes": "Gross", "LineItems": [{ "LineAmount": 49 }] }), "is none of"),
            // What Xero would come to.
            (&said, "create_invoice", json!({ "LineItems": over }), "with their tax USD 58.00"),
            (&said, "create_invoice", json!({ "LineAmountTypes": "NoTax", "LineItems": over }), "with their tax USD 58.00"),
            (&split, "create_bank_transaction", json!({ "LineItems": under }), "USD 40.00 is not the approved USD 49.00"),
            (&split, "create_bank_transaction", json!({ "LineAmountTypes": "Exclusive", "LineItems": over }), "USD 49.00 is not the approved USD 40.00"),
            (&said, "create_invoice", json!({ "Total": 49, "SubTotal": 49, "TotalTax": 9 }), "subtotal with its tax USD 58.00"),
            (&said, "create_invoice", json!({ "LineAmountTypes": "Inclusive", "SubTotal": 49, "LineItems": over }), "subtotal with its tax USD 58.00"),
        ] {
            let refused = xero_fits_as(t, tool, &args).unwrap_err();
            assert!(refused.contains(why), "{tool} {args}: {refused}");
        }
        // A tax Xero works out itself is said, or is none.
        let priced = |more: Value| {
            let mut line = json!({ "UnitAmount": 49, "Quantity": 1 });
            line.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            line
        };
        let taxed = priced(json!({ "TaxType": "OUTPUT2" }));
        for (t, args) in [
            (&plain, json!({ "LineItems": [priced(json!({ "TaxType": "NONE" }))] })),
            (&plain, json!({ "LineItems": [priced(json!({ "TaxType": " none " }))] })),
            (&plain, json!({ "LineItems": [priced(json!({ "TaxAmount": 0 }))] })),
            (&plain, json!({ "LineItems": [priced(json!({ "TaxType": null, "TaxAmount": "0.00" }))] })),
            (&plain, json!({ "LineItems": [priced(json!({ "TaxType": "", "AccountCode": "200" }))], "LineAmountTypes": "NoTax" })),
            (&plain, json!({ "LineItems": [priced(json!({ "AccountCode": "200" }))], "LineAmountTypes": "Inclusive" })),
            // A line with no price has nothing to tax.
            (&plain, json!({ "LineItems": [{ "Description": "Post" }, priced(json!({ "TaxAmount": 0 })), { "Description": "Post", "TaxType": "" }] })),
            (&plain, json!({ "Total": 49, "LineItems": [{ "Description": "Post", "LineAmount": null }] })),
            (&split, json!({ "LineItems": [{ "LineAmount": 40, "TaxAmount": 9 }] })),
            (&split, json!({ "LineItems": [{ "LineAmount": 30, "TaxAmount": 9 }, { "LineAmount": 10, "TaxType": "NONE" }] })),
            (&plain, json!({ "LineItems": [priced(json!({ "TaxType": "ZERORATEDOUTPUT", "TaxAmount": 0 }))] })),
            (&plain, json!({ "LineItems": [taxed], "LineAmountTypes": "NoTax" })),
            (&plain, json!({ "LineItems": [taxed], "LineAmountTypes": "Inclusive" })),
            (&split, json!({ "LineItems": [{ "UnitAmount": 40, "TaxType": "OUTPUT2", "TaxAmount": 9 }] })),
            (&split, json!({ "LineItems": [{ "LineAmount": 40, "TaxType": "INPUT2", "TaxAmount": 9 }], "SubTotal": 40, "TotalTax": 9, "Total": 49 })),
        ] {
            assert_eq!(xero_fits_as(t, "create_invoice", &args), Ok(()), "{args}");
        }
        for line in [&taxed, &priced(json!({})), &priced(json!({ "TaxType": "", "TaxAmount": null }))] {
            assert_eq!(xero_fits_as(&plain, "create_bank_transaction", &json!({ "LineItems": [line] })), Ok(()), "{line}");
            assert_eq!(xero_fits_as(&plain, "create_prepayment", &json!({ "LineItems": [line] })), Ok(()), "{line}");
        }
        for args in [
            json!({ "LineItems": [taxed] }),
            json!({ "LineItems": [taxed], "LineAmountTypes": "Exclusive" }),
            // Nor does a total of it, this document's or another's.
            json!({ "LineItems": [taxed], "TotalTax": 0 }),
            json!({ "Invoices": [{ "LineItems": [{ "LineAmount": 9, "TaxAmount": 0 }], "TotalTax": 0 }, { "LineItems": [{ "LineAmount": 40, "TaxType": "OUTPUT2" }] }] }),
            json!({ "lines": [taxed] }),
            json!({ "Total": 49, "invoiceLines": [{ "Quantity": 1, "TaxType": "OUTPUT2" }] }),
            json!({ "LineItems": [{ "LineAmount": 49, "TaxType": 7 }] }),
            // Another line's tax says nothing of this one's.
            json!({ "LineItems": [{ "LineAmount": 9, "TaxType": "OUTPUT2", "TaxAmount": 0 }, { "LineAmount": 40, "TaxType": "OUTPUT2" }] }),
        ] {
            assert!(xero_fits_as(&plain, "create_invoice", &args).unwrap_err().contains("gives its `TaxType`"), "{args}");
        }
        // One that says nothing of its tax has its account's, whatever tax the approval
        // says and whatever another line, document or total does.
        for (t, amount) in [(&plain, 49), (&split, 40)] {
            for more in [json!({}), json!({ "AccountCode": "200" }), json!({ "TaxType": null }), json!({ "TaxType": "" }), json!({ "TaxType": "   " }), json!({ "TaxAmount": null }), json!({ "TaxType": "", "TaxAmount": null, "AccountCode": "200" })] {
                for price in [json!({ "LineAmount": amount }), json!({ "UnitAmount": amount }), json!({ "UnitAmount": amount, "Quantity": 1 })] {
                    let mut line = price;
                    line.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
                    for (tool, args) in [
                        ("create_invoice", json!({ "LineItems": [line] })),
                        ("create_invoice", json!({ "LineItems": [line], "LineAmountTypes": "Exclusive", "Total": 49 })),
                        ("create_invoice", json!({ "Invoices": [{ "lines": [line] }] })),
                        ("create_invoice", json!({ "LineItems": json!([line]).to_string() })),
                        ("create_bank_transaction", json!({ "LineItems": [line], "LineAmountTypes": "Exclusive" })),
                        ("create_prepayment", json!({ "LineItems": [line], "LineAmountTypes": "Exclusive" })),
                    ] {
                        assert!(xero_fits_as(t, tool, &args).unwrap_err().contains("does not say its tax"), "{tool} {args}");
                    }
                }
            }
        }
        for (t, args) in [
            (&plain, json!({ "LineItems": [{ "LineAmount": 49 }], "TotalTax": 0 })),
            (&plain, json!({ "Total": 49, "LineItems": [{ "Quantity": 1 }] })),
            (&plain, json!({ "LineItems": [{ "LineAmount": 9, "TaxAmount": 0 }, { "LineAmount": 40 }] })),
            (&plain, json!({ "LineItems": [{ "LineAmount": 9, "TaxType": "NONE" }, { "LineAmount": 40, "x": { "TaxAmount": 0, "TaxType": "NONE" } }] })),
            (&plain, json!({ "Invoices": [{ "LineItems": [{ "LineAmount": 9, "TaxAmount": 0 }], "TotalTax": 0 }, { "LineItems": [{ "LineAmount": 40 }] }] })),
            (&split, json!({ "LineItems": [{ "LineAmount": 30, "TaxAmount": 9 }, { "LineAmount": 10 }], "SubTotal": 40, "TotalTax": 9, "Total": 49 })),
            (&split, json!({ "Invoices": [{ "LineItems": [{ "LineAmount": 30, "TaxAmount": 9 }] }, { "LineItems": [{ "LineAmount": 10 }] }] })),
        ] {
            assert!(xero_fits_as(t, "create_invoice", &args).unwrap_err().contains("does not say its tax"), "{args}");
        }
        // The approval's tax is not what Xero makes it: only the line's own is held to it.
        for kind in ["OUTPUT2", "INPUT2", "GSTONIMPORTS"] {
            let line = |tax: Value| json!({ "LineAmount": 40, "TaxType": kind, "TaxAmount": tax });
            for args in [
                json!({ "LineItems": [{ "LineAmount": 40, "TaxType": kind }] }),
                json!({ "LineItems": [line(Value::Null)] }),
                json!({ "LineItems": [{ "UnitAmount": 40, "TaxType": kind }], "Total": 49, "SubTotal": 40, "TotalTax": 9 }),
                json!({ "LineItems": [{ "LineAmount": 30, "TaxType": kind, "TaxAmount": 9 }, { "LineAmount": 10, "TaxType": kind }] }),
            ] {
                assert!(xero_fits_as(&split, "create_invoice", &args).unwrap_err().contains("gives its `TaxType`"), "{args}");
            }
            assert_eq!(xero_fits_as(&split, "create_invoice", &json!({ "LineItems": [line(json!(9))] })), Ok(()), "{kind}");
            assert!(xero_fits_as(&split, "create_invoice", &json!({ "LineItems": [line(json!(10))] })).unwrap_err().contains("`TaxAmount` comes to USD 10.00"), "{kind}");
        }
        // Xero reads the word under its own name alone.
        for key in ["LineAmountTypes", "lineAmountTypes", "line_amount_types"] {
            assert_eq!(xero_fits_as(&split, "create_invoice", &json!({ key: "Inclusive", "LineItems": over })), Ok(()), "{key}");
        }
        for key in ["Line Amount Types", "lineamounttypes", "LINEAMOUNTTYPES", "Line-Amount-Types"] {
            for args in [json!({ key: "Inclusive", "LineItems": over }), json!({ "Invoices": [{ key: "Inclusive", "LineItems": over }] }), json!({ "Invoice": json!({ key: "NoTax", "LineItems": [taxed] }).to_string() })] {
                let refused = xero_fits_as(&split, "create_invoice", &args).unwrap_err();
                assert!(refused.contains(key) && refused.contains("spell it `LineAmountTypes`"), "{args}: {refused}");
            }
            assert_eq!(xero_fits_as(&split, "create_invoice", &json!({ key: null, "LineItems": under })), Ok(()), "{key}");
        }
        assert_eq!(xero_ask("Create the account", "Acme", &[], "create_account", &json!({ "Name": "Sales", "TaxType": "OUTPUT2" })), Ok(()));
    }

    /// What a Xero line comes to and how it is taxed count only under names Xero
    /// reads: it may drop any other, and work them out itself.
    #[test]
    fn a_xero_lines_amounts_and_tax_are_spelt_as_xero_reads_them() {
        let plain = totals("USD", Some(4_900));
        for line in [
            json!({ "Quantity": 1, "UnitAmount": 49, "LineAmount": 49, "TaxType": "OUTPUT2", "TaxAmount": 0 }),
            json!({ "quantity": 1, "unitAmount": 49, "lineAmount": 49, "taxType": "OUTPUT2", "taxAmount": 0 }),
            json!({ "quantity": 1, "unit_amount": 49, "line_amount": 49, "tax_type": "OUTPUT2", "tax_amount": 0 }),
            json!({ "LineAmount": 49, "taxType": "NONE" }),
            json!({ "LineAmount": 49, "tax_type": "NONE" }),
            // Null is one left out.
            json!({ "LineAmount": 49, "TaxAmount": 0, "Tax Amount": null, "Tax Type": null, "Line Amount": null, "Unit Amount": null, "Q uantity": null }),
        ] {
            assert_eq!(xero_fits_as(&plain, "create_invoice", &json!({ "LineItems": [line] })), Ok(()), "{line}");
        }
        for (line, key, name) in [
            (json!({ "UnitAmount": 49, "Quantity": 1, "TaxType": "OUTPUT2", "Tax Amount": 0 }), "Tax Amount", "TaxAmount"),
            (json!({ "UnitAmount": 49, "Quantity": 1, "TAXAMOUNT": 0 }), "TAXAMOUNT", "TaxAmount"),
            (json!({ "LineAmount": 49, "Tax Type": "NONE" }), "Tax Type", "TaxType"),
            (json!({ "LineAmount": 49, "taxtype": "NONE" }), "taxtype", "TaxType"),
            (json!({ "ItemCode": "SKU-1", "Quantity": 500, "Line Amount": 49 }), "Line Amount", "LineAmount"),
            (json!({ "Line-Amount": 49, "TaxAmount": 0 }), "Line-Amount", "LineAmount"),
            (json!({ "Unit Amount": 49, "TaxAmount": 0 }), "Unit Amount", "UnitAmount"),
            (json!({ "Q uantity": 1, "UnitAmount": 49, "TaxAmount": 0 }), "Q uantity", "Quantity"),
            (json!({ "QUANTITY": 1, "UnitAmount": 49, "TaxAmount": 0 }), "QUANTITY", "Quantity"),
        ] {
            for args in [json!({ "LineItems": [line] }), json!({ "LineAmountTypes": "Inclusive", "Invoices": [{ "Total": 49, "x": line }] }), json!({ "body": json!({ "LineItems": [line] }).to_string() })] {
                let refused = xero_fits_as(&plain, "create_invoice", &args).unwrap_err();
                assert!(refused.contains(&format!("gives `{key}`")) && refused.contains(&format!("spell it `{name}`")), "{args}: {refused}");
            }
        }
        let journal = json!({ "Status": "POSTED", "JournalLines": [{ "Line Amount": 49 }, { "LineAmount": -49 }] });
        assert!(xero_fits(&totals("USD", None), "create_manual_journal", &journal).unwrap_err().contains("spell it `LineAmount`"));
    }

    /// Whether a yes with these `totals` fits a Xero call that makes what it names.
    fn xero_fits_as(t: &PreflightTotals, tool: &str, args: &Value) -> Result<(), String> {
        let action = match tool {
            "create_bank_transaction" => "Create the bank transaction",
            "create_prepayment" => "Make the payment",
            _ => "Invoice Acme",
        };
        approval_fits(&with_totals(approval("xero", PreflightKind::Finance, action), t.clone()), held(&classify_xero(tool, args)), None, &Call::Remote(args))
    }

    /// A contact's bank account is changed by no draft unasked, and only where the
    /// approval names every id the call gives that contact.
    #[test]
    fn a_contacts_bank_account_is_changed_only_by_its_approved_id() {
        let bank = "12-3456-7890123-00";
        for args in [
            json!({ "Status": "DRAFT", "Total": 49, "Contact": { "ContactID": "c-7", "BankAccountDetails": bank } }),
            json!({ "Invoices": [{ "Status": "DRAFT", "Total": 49, "Contact": { "ContactID": "c-7", "details": { "bank_account_details": bank } } }] }),
            json!({ "Status": "DRAFT", "Total": 49, "Contact": format!(r#"{{"ContactID":"c-7","BankAccountDetails":"{bank}"}}"#) }),
            json!({ "Status": "DRAFT", "Total": 49, "ContactID": "c-7", "BankAccountDetails": "" }),
        ] {
            for tool in ["create_invoice", "update_invoice", "create_quote", "create_purchase_order"] {
                for gate in [classify_xero(tool, &args), classify_remote(XERO, tool, &args)] {
                    assert!(matches!(gate, Gate::Held(_)), "{tool} {args}");
                }
            }
            assert!(xero_ask("Create the invoice", "Acme", &[], "create_invoice", &args).unwrap_err().contains("`BankAccountDetails`"), "{args}");
            assert_eq!(xero_ask("Create the invoice", "Acme, c-7", &[bank], "create_invoice", &args), Ok(()), "{args}");
        }
        for args in [json!({ "Status": "DRAFT", "Contact": { "ContactID": "c-7" } }), json!({ "Status": "DRAFT", "Contact": { "ContactID": "c-7", "BankAccountDetails": null } })] {
            assert_eq!(classify_xero("create_invoice", &args), Gate::Pass, "{args}");
        }

        let ask = |more: &Value| {
            let mut args = json!({ "Status": "AUTHORISED", "Total": 49 });
            args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            xero_ask("Create the invoice", "Acme, c-1", &[bank], "create_invoice", &args)
        };
        for more in [
            json!({ "Contact": "c-1", "BankAccountDetails": bank }),
            json!({ "Contact": "c-1", "ContactName": "Acme", "BankAccountDetails": bank }),
            json!({ "ContactID": "c-1", "x": { "ContactName": "Acme", "BankAccountDetails": bank } }),
            json!({ "Contacts": [{ "ContactID": "c-2" }, { "Name": "Acme", "BankAccountDetails": bank }] }),
            json!({ "Contact": { "Name": "Acme", "BankAccountDetails": bank } }),
            json!({ "Contact": { "Name": "Acme", "ContactID": null, "BankAccountDetails": bank } }),
            json!({ "Contact": { "Name": "Acme", "ContactID": "c-1", "BankAccountDetails": bank } }),
            json!({ "Contact": { "ContactID": null, "ContactNumber": "c-1", "BankAccountDetails": bank } }),
            json!({ "Contact": { "id": "c-1", "details": { "BankAccountDetails": bank } } }),
            json!({ "Contact": { "body": { "Name": "Acme", "BankAccountDetails": bank } } }),
            json!({ "Contact": { "Name": "Acme", "ContactGroups": [{ "id": "g-2" }], "ContactPersons": [{ "id": "p-2" }], "BankAccountDetails": bank } }),
            json!({ "ContactID": "c-1", "BankAccountDetails": bank }),
            json!({ "ContactName": "Acme", "BankAccountDetails": bank }),
            json!({ "Contact": { "Name": "Acme" }, "BankAccountDetails": bank }),
            // With no bank account, an id only says whose the invoice is.
            json!({ "Contact": { "Name": "Acme", "ContactID": "c-2" } }),
            json!({ "Contact": { "Name": "Acme", "ContactID": "c-2", "BankAccountDetails": null }, "BankAccountDetails": null }),
        ] {
            assert_eq!(ask(&more), Ok(()), "{more}");
        }
        for (more, why) in [
            (json!({ "Contact": { "ContactID": "c-victim", "Name": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "Contact": { "ContactNumber": "c-victim", "Name": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "Contact": { "id": "c-victim", "Name": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "Contact": { "ContactID": "c-1", "ContactNumber": "c-victim", "Name": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "Contact": { "Name": "Acme", "ContactIDs": ["c-1", "c-victim"], "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "Contact": { "ContactID": "c-victim", "Name": "Acme", "details": { "BankAccountDetails": bank } } }), "`c-victim`"),
            (json!({ "Contact": { "Name": "Acme", "details": { "id": "c-victim", "BankAccountDetails": bank } } }), "`c-victim`"),
            (json!({ "Contacts": [{ "Name": "Acme" }, { "Name": "Acme", "ContactID": "c-victim", "BankAccountDetails": bank }] }), "`c-victim`"),
            (json!({ "ContactID": "c-victim", "ContactName": "Acme", "BankAccountDetails": bank }), "`c-victim`"),
            (json!({ "Contact": { "ContactID": "c-victim", "Name": "Acme" }, "BankAccountDetails": bank }), "`c-victim`"),
            (json!({ "data": { "ContactNumber": "c-victim", "BankAccountDetails": bank } }), "`c-victim`"),
            // As plain text, and by what holds it or stands beside that.
            (json!({ "Contact": "c-victim", "BankAccountDetails": bank }), "`c-victim`"),
            (json!({ "Contact": "c-victim", "ContactName": "Acme", "BankAccountDetails": bank }), "`c-victim`"),
            (json!({ "Contacts": ["c-1", "c-victim"], "BankAccountDetails": bank }), "`c-victim`"),
            (json!({ "Contact": 7, "ContactName": "Acme", "BankAccountDetails": bank }), "with its `Contact`"),
            (json!({ "ContactID": "c-victim", "x": { "ContactName": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "ContactID": "c-victim", "x": { "y": [{ "ContactName": "Acme", "BankAccountDetails": bank }] } }), "`c-victim`"),
            (json!({ "Contact": "c-victim", "x": { "ContactName": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "Contact": { "ContactID": "c-victim" }, "x": { "ContactName": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "ContactID": "c-victim", "Contact": { "Name": "Acme", "BankAccountDetails": bank } }), "`c-victim`"),
            (json!({ "data": { "ContactNumber": "c-victim", "Contact": { "Name": "Acme", "BankAccountDetails": bank } } }), "`c-victim`"),
            // An id elsewhere does not say whose it is.
            (json!({ "ContactID": "c-1", "details": { "BankAccountDetails": bank } }), "neither its `Name`"),
            (json!({ "Contact": { "ContactID": "", "Name": "Acme", "BankAccountDetails": bank } }), "with its `ContactID`"),
            (json!({ "Contact": { "ContactID": 7, "Name": "Acme", "BankAccountDetails": bank } }), "`7`"),
            (json!({ "Contact": { "ContactID": null, "BankAccountDetails": bank } }), "neither its `Name`"),
            (json!({ "Contact": { "ContactPersons": [{ "Name": "Acme" }], "BankAccountDetails": bank } }), "neither its `Name`"),
            (json!({ "BankAccountDetails": bank }), "neither its `Name`"),
            (json!({ "Contact": { "Name": "Acme" }, "details": { "BankAccountDetails": bank } }), "neither its `Name`"),
        ] {
            let refused = ask(&more).unwrap_err();
            assert!(refused.contains(why) && refused.contains("`BankAccountDetails`"), "{more}: {refused}");
        }
        // Said before anyone is asked.
        let hint = refusal(held(&classify_xero("create_invoice", &json!({}))), "x");
        assert!(hint.contains("the name of any contact") && hint.contains("`BankAccountDetails` or `BankAccountNumber`") && hint.contains("as the call gives it"), "{hint}");
        for tool in ["create_contact", "update_contact"] {
            let hint = refusal(held(&classify_xero(tool, &json!({}))), "x");
            assert!(hint.contains("`BankAccountDetails` or `BankAccountNumber`") && hint.contains("as the call gives it"), "{tool}: {hint}");
        }
    }

    /// An approval says what a contact's bank account becomes, on every tool that may
    /// change one: whose it is does not say that it changes.
    #[test]
    fn a_bank_account_a_call_gives_is_said_in_the_approval() {
        let bank = "12-3456-7890123-00";
        let calls = |bank: &Value| {
            [
                ("Create the contact Acme", "create_contact", json!({ "Name": "Acme", "BankAccountDetails": bank })),
                ("Create the contact Acme", "create_contact", json!({ "Contacts": [{ "Name": "Acme", "bank_account_details": bank }] })),
                ("Update the contact c-1", "update_contact", json!({ "ContactID": "c-1", "BankAccountDetails": bank })),
                ("Update the contact c-1", "update_contact", json!({ "ContactID": "c-1", "body": json!({ "BankAccountDetails": bank }).to_string() })),
                ("Update the contact group g-1", "update_contact_group", json!({ "ContactGroupID": "g-1", "Contacts": [{ "ContactID": "c-1", "BankAccountDetails": bank }] })),
                ("Create the invoice", "create_invoice", json!({ "Status": "AUTHORISED", "Total": 49, "Contact": { "ContactID": "c-1", "BankAccountDetails": bank } })),
                ("Create the invoice", "create_invoice", json!({ "Status": "DRAFT", "Total": 49, "Contact": { "Name": "Acme", "BankAccountDetails": bank } })),
                ("Authorise invoice inv-1", "authorise_invoice", json!({ "InvoiceID": "inv-1", "Contact": { "Name": "Acme", "BankAccountDetails": bank } })),
                ("Pay invoice inv-1", "create_payment", json!({ "InvoiceID": "inv-1", "Amount": 49, "Contact": { "Name": "Acme", "BankAccountDetails": bank } })),
            ]
        };
        for (action, tool, args) in calls(&json!(bank)) {
            for (target, facts) in [("Acme, c-1", vec![bank]), ("Acme, c-1, now paid to 12-3456-7890123-00.", vec![])] {
                assert_eq!(xero_ask(action, target, &facts, tool, &args), Ok(()), "{tool} {args}");
            }
            assert_eq!(xero_ask(&format!("{action}, bank {bank}"), "Acme, c-1", &[], tool, &args), Ok(()), "{tool} {args}");
            // Not said, another, or one that only begins or ends as it does.
            for facts in [vec![], vec!["New bank details"], vec!["12-3456-7890123-01"], vec!["12-3456-7890123-001"], vec!["12-3456-7890123"], vec!["9912-3456-7890123-00"]] {
                let refused = xero_ask(action, "Acme, c-1", &facts, tool, &args).unwrap_err();
                assert!(refused.contains("does not say the `BankAccountDetails` `12-3456-7890123-00`"), "{tool} {args} {facts:?}: {refused}");
            }
        }
        // Letters in any case, and as it is spaced.
        for (action, tool, args) in calls(&json!(" nl00 bank 0123 ")) {
            assert_eq!(xero_ask(action, "Acme, c-1", &["NL00 BANK 0123"], tool, &args), Ok(()), "{tool} {args}");
            assert!(xero_ask(action, "Acme, c-1", &["NL00BANK0123"], tool, &args).is_err(), "{tool} {args}");
        }
        // What is not text is none that an approval can say.
        for bank in [json!(1234), json!(true), json!(["1234"]), json!({ "Number": "1234" })] {
            for (action, tool, args) in calls(&bank) {
                let refused = xero_ask(action, "Acme, c-1", &["1234", "true"], tool, &args).unwrap_err();
                assert!(refused.contains("`BankAccountDetails`") && refused.contains("is not text"), "{tool} {args}: {refused}");
            }
        }
        // Null and blank give none.
        for bank in [json!(null), json!(""), json!("  ")] {
            for (action, tool, args) in calls(&bank).into_iter().filter(|(_, _, args)| args["Status"] != "DRAFT") {
                assert_eq!(xero_ask(action, "Acme, c-1", &[], tool, &args), Ok(()), "{tool} {args}");
            }
        }
        // Each of several is said.
        let both = json!({ "Contacts": [{ "Name": "Acme", "BankAccountDetails": bank }, { "Name": "Globex", "BankAccountDetails": "99-0000" }] });
        assert_eq!(xero_ask("Create the contacts", "Acme, Globex", &[bank, "99-0000"], "create_contacts", &both), Ok(()));
        assert!(xero_ask("Create the contacts", "Acme, Globex", &[bank], "create_contacts", &both).unwrap_err().contains("`99-0000`"));
    }

    /// The account a payment is made to, or a contact's payments are, is said too;
    /// one of the organisation's own is not where money goes.
    #[test]
    fn a_bank_account_number_that_money_goes_to_is_said_in_the_approval() {
        let bank = "99-0000-1234567-00";
        let calls = |bank: &Value| {
            [
                ("Pay invoice inv-1", "create_batch_payment", json!({ "Payments": [{ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 49, "BankAccountNumber": bank }] })),
                ("Pay invoice inv-1", "create_batch_payment", json!({ "BatchPayments": [{ "Account": { "AccountID": "acc-1" }, "Payments": [{ "InvoiceID": "inv-1", "Amount": 49, "bank_account_number": bank }] }] })),
                ("Pay invoice inv-1", "create_payment", json!({ "Invoice": { "InvoiceID": "inv-1" }, "Amount": 49, "BankAccountNumber": bank })),
                ("Pay invoice inv-1", "create_payment", json!({ "InvoiceID": "inv-1", "Amount": 49, "details": { "BankAccountNumber": bank } })),
                ("Create the contact Acme", "create_contact", json!({ "Name": "Acme", "BatchPayments": { "BankAccountNumber": bank, "BankAccountName": "Acme" } })),
                ("Create the contact Acme", "create_contact", json!({ "Contacts": [{ "Name": "Acme", "BankAccountNumber": bank }] })),
                ("Update the contact c-1", "update_contact", json!({ "ContactID": "c-1", "BatchPayments": { "BankAccountNumber": bank } })),
                ("Create the invoice", "create_invoice", json!({ "Status": "AUTHORISED", "Total": 49, "Contact": { "ContactID": "c-1", "BatchPayments": { "BankAccountNumber": bank } } })),
                ("Create the invoice", "create_invoice", json!({ "Status": "DRAFT", "Total": 49, "Contact": { "Name": "Acme", "BatchPayments": { "BankAccountNumber": bank } } })),
            ]
        };
        let said = "Acme, c-1, acc-1";
        for (action, tool, args) in calls(&json!(bank)) {
            assert_eq!(xero_ask(action, said, &[bank], tool, &args), Ok(()), "{tool} {args}");
            for facts in [vec![], vec!["99-0000-1234567-01"], vec!["99-0000-1234567"], vec!["99-0000-1234567-001"]] {
                let refused = xero_ask(action, said, &facts, tool, &args).unwrap_err();
                assert!(refused.contains("does not say the `BankAccountNumber` `99-0000-1234567-00`"), "{tool} {args} {facts:?}: {refused}");
            }
        }
        for bank in [json!(1234), json!(true), json!(["1234"]), json!({ "Number": "1234" })] {
            for (action, tool, args) in calls(&bank) {
                let refused = xero_ask(action, said, &["1234", "true"], tool, &args).unwrap_err();
                assert!(refused.contains("`BankAccountNumber`") && refused.contains("is not text"), "{tool} {args}: {refused}");
            }
        }
        // Null and blank give none.
        for bank in [json!(null), json!("")] {
            for (action, tool, args) in calls(&bank).into_iter().filter(|(_, _, args)| args["Status"] != "DRAFT") {
                assert_eq!(xero_ask(action, said, &[], tool, &args), Ok(()), "{tool} {args}");
            }
        }
        // In a contact, whose it is is said as well.
        let ask = |contact: Value| xero_ask("Create the invoice", "Acme, c-1", &[bank], "create_invoice", &json!({ "Status": "AUTHORISED", "Total": 49, "Contact": contact }));
        assert!(ask(json!({ "ContactID": "c-victim", "Name": "Acme", "BatchPayments": { "BankAccountNumber": bank } })).unwrap_err().contains("contact's `BankAccountNumber` with its `ContactID` `c-victim`"));
        assert!(ask(json!({ "BatchPayments": { "BankAccountNumber": bank } })).unwrap_err().contains("contact's `BankAccountNumber`, and neither its `Name`"));
        // No draft brings one unasked.
        for contact in [json!({ "BatchPayments": { "BankAccountNumber": bank } }), json!({ "ContactID": "c-1", "BankAccountNumber": bank }), json!({ "x": { "Account": { "BankAccountNumber": bank } } }), json!({ "BatchPayments": { "BankAccountNumber": "" } })] {
            for (tool, args) in [("create_invoice", json!({ "Status": "DRAFT", "Contact": contact })), ("update_quote", json!({ "Quotes": [{ "Status": "DRAFT", "Contact": contact }] }))] {
                assert!(matches!(classify_remote(XERO, tool, &args), Gate::Held(_)), "{tool} {args}");
            }
        }
        assert_eq!(classify_xero("create_invoice", &json!({ "Status": "DRAFT", "Contact": { "ContactID": "c-1", "BatchPayments": { "BankAccountNumber": null } } })), Gate::Pass);
        // The organisation's own account says where money is, not where it goes.
        for (action, tool, args) in [
            ("Pay invoice inv-1", "create_payment", json!({ "InvoiceID": "inv-1", "Amount": 49, "Account": { "AccountID": "acc-1", "BankAccountNumber": bank } })),
            ("Pay invoice inv-1", "create_batch_payment", json!({ "Account": { "AccountID": "acc-1", "details": { "BankAccountNumber": bank } }, "Payments": [{ "InvoiceID": "inv-1", "Amount": 49 }] })),
            ("Update account acc-1", "update_account", json!({ "AccountID": "acc-1", "BankAccountNumber": bank })),
            ("Update account acc-1", "update_account", json!({ "Accounts": [{ "AccountID": "acc-1", "BankAccountNumber": bank }] })),
        ] {
            assert_eq!(xero_ask(action, said, &[], tool, &args), Ok(()), "{tool} {args}");
        }
        // A contact or a payment in one is no part of it.
        let within = json!({ "AccountID": "acc-1", "Contact": { "BankAccountNumber": bank } });
        assert!(xero_ask("Update account acc-1", said, &[], "update_account", &within).unwrap_err().contains("`BankAccountNumber`"));
    }

    /// A draft passes unasked, so it says it is one by the record's own status, as
    /// Xero spells it, with no other record's fields beside it.
    #[test]
    fn a_xero_draft_is_one_by_its_records_own_status() {
        let lines = json!([{ "LineAmount": 4900 }]);
        for (tool, args) in [
            ("update_invoice", json!({ "InvoiceID": "inv-1", "Status": "DRAFT", "LineItems": lines, "Contact": { "ContactID": "c-1" } })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "status": " draft ", "LineItems": lines })),
            ("update_invoice", json!({ "Status": null, "status": "DRAFT" })),
            ("update_invoice", json!({ "Invoices": [{ "InvoiceID": "inv-1", "Status": "DRAFT", "LineItems": lines, "Payments": [] }] })),
            ("create_invoice", json!({ "tenantId": "t-1", "xero-tenant-id": "t-1", "summarizeErrors": true, "unitdp": 4, "Status": "DRAFT", "LineItems": null, "Invoices": [{ "Status": "DRAFT" }] })),
            ("create_invoice", json!({ "Invoices": { "Status": "DRAFT", "LineItems": lines } })),
            ("update_invoice", json!({ "invoiceId": "inv-1", "tenantId": "t-1", "invoice": { "Status": "DRAFT", "LineItems": lines } })),
            ("create_manual_journal", json!({ "Status": "DRAFT", "Narration": "Accrual", "JournalLines": lines })),
            ("update_credit_note", json!({ "CreditNoteID": "cn-1", "Status": "DRAFT", "LineItems": [{ "ItemCode": "SKU-1", "Tracking": [{ "Name": "Region" }] }] })),
            // What a draft names beside itself, and its parts, have ids of their own.
            ("create_invoice", json!({ "Status": "DRAFT", "Total": 49, "Contact": { "id": "c-1", "Addresses": [{ "id": "a-1" }] }, "Lines": [{ "id": "l-1", "Quantity": 1, "UnitAmount": 49, "Item": { "id": "i-1" } }] })),
            ("create_quote", json!({ "Quotes": [{ "Status": "DRAFT", "BrandingTheme": { "id": "b-1" }, "LineItems": lines, "items": [], "Payments": [] }] })),
        ] {
            for gate in [classify_xero(tool, &args), classify_remote(XERO, tool, &args)] {
                assert_eq!(gate, Gate::Pass, "{tool} {args}");
            }
        }
        for (tool, args) in [
            // A status Xero may not read, there or anywhere.
            ("update_invoice", json!({ "InvoiceID": "inv-1", "stat us": "DRAFT", "LineItems": lines })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "STATUS": "DRAFT" })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "Sta_tus": "DRAFT" })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "Status ": "DRAFT" })),
            ("update_invoice", json!({ "Status": "DRAFT", "stat-us": "DRAFT" })),
            ("update_invoice", json!({ "Invoices": [{ "InvoiceID": "inv-1", "stat us": "DRAFT" }] })),
            // Two that differ.
            ("update_purchase_order", json!({ "Status": "DRAFT", "status": "BILLED" })),
            ("update_invoice", json!({ "Status": "DRAFT", "status": 7 })),
            // A record beside the batch, or beside one by its name.
            ("update_invoice", json!({ "InvoiceID": "inv-1", "LineItems": lines, "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "InvoiceNumber": "INV-1", "Status": "DRAFT", "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "id": "inv-1", "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "LineItems": lines, "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "Total": 4900, "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "Contact": { "ContactID": "c-1" }, "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "data": { "InvoiceID": "inv-1", "LineItems": lines }, "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "tenant": { "InvoiceID": "inv-1" }, "Invoices": [{ "Status": "DRAFT" }] })),
            ("update_purchase_order", json!({ "Status": "BILLED", "PurchaseOrders": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "LineItems": lines, "Invoice": { "Status": "DRAFT" } })),
            ("update_invoice", json!({ "InvoiceID": "inv-1", "Total": 4900, "Invoice": { "Status": "DRAFT" } })),
            // A status that is not the record's own.
            ("update_invoice", json!({ "Status": "DRAFT", "Invoice": { "InvoiceID": "inv-1", "LineItems": lines } })),
            ("update_invoice", json!({ "Status": "DRAFT", "Invoice": [{ "InvoiceID": "inv-1" }] })),
            ("update_invoice", json!({ "Status": "DRAFT", "body": { "id": "inv-1", "Total": 4900 } })),
            ("update_invoice", json!({ "Status": "DRAFT", "invoice_data": { "InvoiceID": "inv-1", "LineItems": lines } })),
            ("update_invoice", json!({ "Invoices": [{ "Status": "DRAFT", "x": [{ "InvoiceID": "inv-1" }] }] })),
            ("update_manual_journal", json!({ "Status": "DRAFT", "x": { "JournalLines": lines } })),
            // A number beside one by its name, which is no id.
            ("update_invoice", json!({ "InvoiceNumber": "INV-1", "Invoice": { "Status": "DRAFT" } })),
            ("update_quote", json!({ "QuoteNumber": "QU-1", "Quote": { "Status": "DRAFT" } })),
            // Another status anywhere, one that Pill does not know included.
            ("update_purchase_order", json!({ "Status": "DRAFT", "x": { "Status": "BILLED", "Reference": "r" } })),
            ("update_quote", json!({ "Status": "DRAFT", "x": { "Status": "INVOICED" } })),
            ("update_quote", json!({ "Status": "DRAFT", "x": [{ "status": "DECLINED" }] })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "Status": "ARCHIVED" } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "Status": "SOMETHING_NEW" } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "Status": 7 } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "EnvelopeStatus": "sent" } })),
            // Records held in the draft, by a name of theirs or by none.
            ("update_invoice", json!({ "Status": "DRAFT", "items": [{ "id": "inv-1", "Total": 4900, "Lines": lines }] })),
            ("update_invoice", json!({ "Status": "DRAFT", "items": [{ "Reference": "r" }] })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "items": [{ "Reference": "r" }] } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "body": { "Reference": "r" } } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "Invoice": { "Reference": "r" } } })),
            ("create_invoice", json!({ "Invoice": { "Status": "DRAFT", "Invoices": [{ "Type": "ACCREC", "Total": 4900, "Lines": lines }] } })),
            ("create_invoice", json!({ "Invoice": { "Status": "DRAFT", "Invoices": [{ "Type": "ACCREC" }] } })),
            ("update_invoice", json!({ "Invoices": [{ "Status": "DRAFT", "Payments": [{ "Reference": "r" }] }] })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "id": "inv-1" } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "ids": ["inv-1"] } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "InvoiceNumber": "INV-1" } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "Lines": [{ "Description": "Post" }] } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "ManualJournalLines": [{ "AccountCode": "200" }] } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "Total": 4900 } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": [{ "y": { "amount": 4900 } }] })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "sub_total": 4900 } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "BankAmount": 4900 } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": { "LineAmount": 4900 } })),
            ("update_invoice", json!({ "Status": "DRAFT", "Contact": { "x": { "UnitAmount": 4900 } } })),
            ("update_invoice", json!({ "Status": "DRAFT", "x": r#"{"Total":4900}"# })),
            // Records of another kind than the tool's, some with no drafts in Xero.
            ("update_invoice", json!({ "Payments": [{ "Status": "DRAFT", "Amount": 4900 }] })),
            ("update_invoice", json!({ "Invoices": [{ "Status": "DRAFT" }], "Payments": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "BankTransactions": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "CreditNotes": [{ "Status": "DRAFT" }] })),
            ("update_invoice", json!({ "BankTransaction": { "Status": "DRAFT" } })),
            ("update_invoice", json!({ "Invoice": { "Status": "DRAFT" }, "CreditNote": { "Status": "DRAFT" } })),
            // A batch of none, or of what is no record.
            ("update_invoice", json!({ "Status": "DRAFT", "Invoices": [] })),
            ("update_invoice", json!({ "Status": "DRAFT", "Invoices": null })),
            ("update_invoice", json!({ "Status": "DRAFT", "Invoices": ["inv-1"] })),
        ] {
            for gate in [classify_xero(tool, &args), classify_remote(XERO, tool, &args)] {
                assert!(matches!(gate, Gate::Held(_)), "{tool} {args}");
            }
        }
        // One held for its spelling is still approved as any other write is.
        assert_eq!(xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "Total": 49, "Invoices": [{ "InvoiceID": "inv-1", "Status": "DRAFT" }] })), Ok(()));
    }

    /// Xero works out the tax of a journal's lines too, where they leave it out.
    #[test]
    fn a_journals_lines_say_the_tax_that_is_added() {
        let ask = |kinds: Value, more: Value| {
            let line = |amount: i64| {
                let mut line = json!({ "LineAmount": amount, "AccountCode": "200" });
                line.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
                line
            };
            let mut args = json!({ "Status": "POSTED", "JournalLines": [line(49), line(-49)] });
            args.as_object_mut().unwrap().extend(kinds.as_object().unwrap().clone());
            xero_fits(&totals("USD", None), "create_manual_journal", &args)
        };
        let exclusive = json!({ "LineAmountTypes": "Exclusive" });
        for more in [json!({ "TaxType": "NONE" }), json!({ "TaxType": " none ", "TaxAmount": 0 })] {
            assert_eq!(ask(exclusive.clone(), more.clone()), Ok(()), "{more}");
        }
        // Whatever tax it says, Xero works out its own; with no type, by its account.
        let told = |refused: &str| refused.contains("`TaxType: \"NONE\"`") && refused.contains("`NoTax` or `Inclusive`") && !refused.contains("`0`");
        for more in [
            json!({ "TaxType": "OUTPUT2" }),
            json!({ "TaxType": "OUTPUT2", "TaxAmount": null }),
            json!({ "tax_type": "INPUT2" }),
            json!({ "TaxType": "OUTPUT2", "TaxAmount": 0 }),
            json!({ "TaxAmount": 0 }),
            json!({ "TaxType": 7 }),
            json!({}),
            json!({ "TaxType": "" }),
        ] {
            let refused = ask(exclusive.clone(), more.clone()).unwrap_err();
            assert!(told(&refused), "{more}: {refused}");
            // A journal that does not say adds none to its lines.
            for kinds in [json!({}), json!({ "LineAmountTypes": null }), json!({ "LineAmountTypes": "NoTax" }), json!({ "LineAmountTypes": "Inclusive" })] {
                assert_eq!(ask(kinds.clone(), more.clone()), Ok(()), "{kinds} {more}");
            }
        }
        // A change to a line that leaves its amount out is one too, whatever holds it.
        let update = |kind: &str, lines: Value| {
            let mut args = json!({ "ManualJournalID": "mj-1", "LineAmountTypes": kind });
            args.as_object_mut().unwrap().extend(lines.as_object().unwrap().clone());
            xero_ask("Update manual journal mj-1", "Accrual", &[], "update_manual_journal", &args)
        };
        for key in ["JournalLines", "ManualJournalLines", "journal_lines", "LineItems", "Lines", "x"] {
            for line in [json!({ "AccountCode": "200", "TaxType": "OUTPUT2" }), json!({ "AccountCode": "200", "TaxType": "OUTPUT2", "TaxAmount": 0 })] {
                let refused = update("Exclusive", json!({ key: [line] })).unwrap_err();
                assert!(told(&refused), "{key} {line}: {refused}");
                assert_eq!(update("NoTax", json!({ key: [line] })), Ok(()), "{key} {line}");
            }
            assert_eq!(update("Exclusive", json!({ key: [{ "AccountCode": "200", "TaxType": "NONE" }] })), Ok(()), "{key}");
        }
        assert!(told(&update("Exclusive", json!({ "JournalLines": [{ "AccountCode": "200" }] })).unwrap_err()));
        // On any other document, the tax that a line says is the one Xero adds.
        let invoice = |line: Value| xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "LineAmountTypes": "Exclusive", "LineItems": [line] }));
        assert_eq!(invoice(json!({ "LineAmount": 49, "TaxType": "OUTPUT2", "TaxAmount": 0 })), Ok(()));
        assert!(invoice(json!({ "LineAmount": 49, "TaxType": "OUTPUT2" })).unwrap_err().contains("`TaxAmount`"));
    }

    /// A catalogue item is named in a line, where its price is checked, or nowhere;
    /// an empty code names none.
    #[test]
    fn a_catalogue_item_is_named_only_in_a_line() {
        let ask = |more: Value| {
            let mut args = json!({ "InvoiceID": "inv-1" });
            args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &args)
        };
        for more in [
            json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 0 }, { "ItemCode": "", "Description": "Post" }] }),
            json!({ "LineItems": [{ "LineAmount": 49, "TaxAmount": 0 }, { "ItemCode": "  ", "Item": null }] }),
            json!({ "Total": 49, "items": [{ "ItemCode": "", "Description": "Post" }] }),
            json!({ "Total": 49, "LineItems": [{ "ItemCode": "SKU-1", "LineAmount": 49, "TaxAmount": 0 }] }),
        ] {
            assert_eq!(ask(more.clone()), Ok(()), "{more}");
        }
        for (more, why) in [
            (json!({ "Total": 49, "items": [{ "ItemCode": "SKU-1", "Quantity": 500 }] }), "outside its `LineItems`"),
            (json!({ "Total": 49, "invoiceLines": [{ "item_code": "SKU-1", "Quantity": 500 }] }), "outside its `LineItems`"),
            (json!({ "Total": 49, "items": [{ "Item": { "Code": "SKU-1" }, "Quantity": 500 }] }), "outside its `LineItems`"),
            (json!({ "Total": 49, "ItemCode": 7 }), "outside its `LineItems`"),
            (json!({ "LineItems": [{ "ItemCode": "SKU-1", "LineAmount": 49 }], "items": [{ "ItemCode": "SKU-1" }] }), "outside its `LineItems`"),
            (json!({ "LineItems": [{ "ItemCode": 7 }] }), "Xero prices it from its catalogue"),
            (json!({ "LineItems": [{ "ItemCode": "", "item_code": "SKU-1" }] }), "Xero prices it from its catalogue"),
        ] {
            let refused = ask(more.clone()).unwrap_err();
            assert!(refused.contains(why), "{more}: {refused}");
        }
        assert_eq!(xero_ask("Update the item SKU-1", "Acme", &[], "update_item", &json!({ "ItemCode": "SKU-1", "Name": "Chair" })), Ok(()));
    }

    /// Whether a yes with these `totals` fits a Bigcapital bill opened with `data`,
    /// and any other words.
    fn bill_fits(t: &PreflightTotals, data: &str, more: &[&str]) -> Result<(), String> {
        let args: Vec<String> = ["bills", "create", "--open", "--data", data].iter().chain(more).map(|arg| (*arg).to_owned()).collect();
        approval_fits(&with_totals(approval("bigcapital", PreflightKind::Finance, "Bill from Northwind"), t.clone()), held(&classify_bigcapital(&args)), None, &Call::Cli(&args))
    }

    /// What Bigcapital adds to or takes from a document's entries is in the
    /// approval, or refused.
    #[test]
    fn a_bigcapital_document_hides_no_discount_adjustment_or_tax() {
        let plain = totals("USD", Some(4_900));
        let split = PreflightTotals { subtotal: Some(4_000), ..plain.clone() };
        let said = PreflightTotals { tax: Some(900), ..plain.clone() };
        for (t, data) in [
            (&plain, r#"{"entries":[{"rate":49,"discount":0,"taxRateId":null}],"discount":"0.00","adjustment":null,"discount_amount":0.0}"#),
            (&plain, r#"{"entries":[{"rate":49,"taxRateId":""}],"adjustment":0.00000}"#),
            (&plain, r#"{"entries":[{"rate":49,"tax":0}],"taxAmount":"0.00"}"#),
            (&plain, r#"{"isInclusiveTax":true,"entries":[{"rate":49,"taxRateId":1}]}"#),
            (&split, r#"{"isInclusiveTax":true,"entries":[{"rate":49,"tax_code":"VAT"}],"tax_amount":9}"#),
            (&said, r#"{"isInclusiveTax":true,"total":49,"subtotal":49,"tax":9}"#),
            (&split, r#"{"total":49,"subtotal":40,"tax":9}"#),
            (&split, r#"{"entries":[{"rate":30,"taxAmount":7},{"rate":10,"tax":"2.00"}],"tax":9}"#),
            (&said, r#"{"is_inclusive_tax":true,"entries":[{"rate":49,"taxCode":"VAT"}]}"#),
            (&said, r#"{"is_inclusive_tax":false,"entries":[{"rate":40}],"tax":9}"#),
        ] {
            assert_eq!(bill_fits(t, data, &[]), Ok(()), "{data}");
        }
        for (t, data, why) in [
            (&plain, r#"{"entries":[{"rate":49,"quantity":1}],"adjustment":441}"#, "`adjustment`"),
            (&plain, r#"{"entries":[{"rate":49}],"adjustment":-0.001}"#, "`adjustment`"),
            (&plain, r#"{"entries":[{"rate":49,"quantity":1,"discount":-900}]}"#, "`discount`"),
            (&plain, r#"{"entries":[{"rate":49}],"discount":10,"discountType":"percentage"}"#, "`discount`"),
            (&plain, r#"{"entries":[{"rate":49}],"discount_amount":"1e-400"}"#, "`discountAmount`"),
            (&plain, r#"{"entries":[{"rate":49}],"x":{"y":[{"discount":5}]}}"#, "`discount`"),
            (&plain, r#"{"entries":[{"rate":49}],"discount":"10%"}"#, "not a plain number"),
            (&plain, r#"{"entries":[{"rate":49}],"discount":""}"#, "not a plain number"),
            (&plain, r#"{"entries":[{"rate":49}],"discount":0,"Discount":10}"#, "twice"),
            // Tax the approval does not show, or that is added to what it does.
            (&plain, r#"{"entries":[{"rate":49,"quantity":1,"taxRateId":1}]}"#, "adds on top"),
            (&plain, r#"{"isInclusiveTax":false,"entries":[{"rate":49,"tax_code":"VAT"}]}"#, "adds on top"),
            (&plain, r#"{"entries":[{"rate":49,"taxRateId":1,"isInclusiveTax":true}]}"#, "adds on top"),
            (&plain, r#"{"isInclusiveTax":"true","entries":[{"rate":49,"taxRateId":1}]}"#, "`isInclusiveTax`"),
            (&plain, r#"{"entries":[{"rate":49}],"tax":9}"#, "tax comes to USD 9.00"),
            (&split, r#"{"entries":[{"rate":40,"taxAmount":8}]}"#, "tax comes to USD 8.00"),
            (&split, r#"{"entries":[{"rate":49}],"tax":9}"#, "with their tax USD 58.00"),
            (&said, r#"{"total":49,"subtotal":49,"tax":9}"#, "subtotal with its tax USD 58.00"),
            // The approval's tax is not what Bigcapital makes it, nor is the call's.
            (&said, r#"{"is_inclusive_tax":false,"entries":[{"rate":40,"taxCode":"VAT"}]}"#, "adds on top"),
            (&split, r#"{"entries":[{"rate":40,"taxRateId":1,"tax":9}]}"#, "adds on top"),
            (&split, r#"{"entries":[{"rate":40,"tax_rate_id":1}],"total":49,"subtotal":40,"tax":9}"#, "adds on top"),
            (&said, r#"{"entries":[{"rate":49}],"tax":9}"#, "with their tax USD 58.00"),
            (&split, r#"{"isInclusiveTax":true,"entries":[{"rate":40,"taxRateId":1}]}"#, "USD 40.00 is not the approved USD 49.00"),
            (&split, r#"{"entries":[{"rate":40}],"tax":9.001}"#, "more decimals"),
            (&split, r#"{"entries":[{"rate":40}],"tax":"x"}"#, "not a plain number"),
            (&split, r#"{"entries":[{"rate":40}],"tax":-9}"#, "negative `tax`"),
            (&split, r#"{"entries":[{"rate":40,"tax":9,"taxAmount":8}]}"#, "is not the `taxAmount`"),
            (&split, r#"{"entries":[{"rate":40}],"x":{"tax":9}}"#, "neither its own nor an entry's"),
        ] {
            let refused = bill_fits(t, data, &[]).unwrap_err();
            assert!(refused.contains(why), "{data}: {refused}");
        }
        for rate in [1, 2, 99] {
            let refused = bill_fits(&split, &format!(r#"{{"entries":[{{"rate":40,"taxRateId":{rate}}}]}}"#), &[]).unwrap_err();
            assert!(refused.contains("`taxRateId`") && refused.contains("adds on top"), "{rate}: {refused}");
            assert_eq!(bill_fits(&split, &format!(r#"{{"isInclusiveTax":true,"entries":[{{"rate":49,"taxRateId":{rate}}}]}}"#), &[]), Ok(()), "{rate}");
        }
        // Bigcapital drops a key it does not know, and then adds the tax: only its own
        // spellings are taken, though it knows a few more.
        for key in ["isinclusivetax", "ISINCLUSIVETAX", "is inclusive tax", "IsInclusiveTax"] {
            let refused = bill_fits(&plain, &format!(r#"{{"{key}":true,"entries":[{{"rate":49,"taxRateId":1}}]}}"#), &[]).unwrap_err();
            assert!(refused.contains(key) && refused.contains("spell it `isInclusiveTax` (or `is_inclusive_tax`)"), "{key}: {refused}");
        }
        assert!(bill_fits(&plain, r#"{"isInclusiveTax":true,"is_inclusive_tax":true,"entries":[{"rate":49,"taxRateId":1}]}"#, &[]).unwrap_err().contains("twice"));
    }

    /// A Bigcapital run is in the approved currency, at a rate of 1, however it is
    /// given.
    #[test]
    fn a_bigcapital_run_is_in_the_approved_currency() {
        let journal = |currency: &str, more: &[&str]| {
            let args: Vec<String> = ["journals", "create", "--entry", "1:49:", "--entry", "2::49", "--publish"].iter().chain(more).map(|arg| (*arg).to_owned()).collect();
            let minor = 49 * 10i64.pow(hosted::minor_digits(currency));
            let mut yes = with_totals(approval("bigcapital", PreflightKind::Finance, "Publish the journal"), totals(currency, None));
            if let PartSpec::PreflightApproval { line_items, .. } = &mut yes {
                line_items.extend([line("Cash", None, Some(minor), None), line("Revenue", None, None, Some(minor))]);
            }
            approval_fits(&yes, held(&classify_bigcapital(&args)), None, &Call::Cli(&args))
        };
        let plain = totals("USD", Some(4_900));
        let bill = |more: &[&str]| bill_fits(&plain, r#"{"total":49}"#, more);
        for more in [&[][..], &["--currency", "USD"], &["--currency=usd"], &["--exchange-rate", "1"], &["--exchange-rate=1.00", "--currency", " USD "]] {
            assert_eq!(journal("USD", more), Ok(()), "{more:?}");
            assert_eq!(bill(more), Ok(()), "{more:?}");
        }
        assert_eq!(journal("JPY", &["--currency", "JPY"]), Ok(()));
        assert!(journal("JPY", &["--currency", "USD"]).unwrap_err().contains("`USD` is not the approved `JPY`"));
        for (more, why) in [
            (&["--currency", "KWD"][..], "`KWD` is not the approved `USD`"),
            (&["--currency=KWD"], "`KWD` is not the approved"),
            (&["--currency", "USD", "--currency=KWD"], "`KWD` is not the approved"),
            (&["--currency", ""], "is not the approved"),
            (&["--currency="], "is not the approved"),
            (&["--currency"], "`--currency` has no value"),
            (&["--exchange-rate", "1000"], "exchange rate"),
            (&["--exchange-rate=1.0000000000000000001"], "exchange rate"),
            (&["--exchange-rate", "1", "--exchange-rate", "2"], "exchange rate"),
            (&["--exchange-rate", "0"], "exchange rate"),
            (&["--exchange-rate", "x"], "exchange rate"),
            (&["--exchange-rate"], "`--exchange-rate` has no value"),
        ] {
            for refused in [journal("USD", more).unwrap_err(), bill(more).unwrap_err()] {
                assert!(refused.contains(why), "{more:?}: {refused}");
            }
        }
        for data in [r#"{"total":49,"currencyCode":"usd","exchangeRate":1.0}"#, r#"{"total":49,"currency_code":null,"exchange_rate":"1.00"}"#] {
            assert_eq!(bill_fits(&plain, data, &[]), Ok(()), "{data}");
        }
        for (data, why) in [
            (r#"{"total":49,"currencyCode":"KWD"}"#, "`KWD` is not the approved"),
            (r#"{"total":49,"currency_code":""}"#, "is not the approved"),
            (r#"{"total":49,"currencyCode":7}"#, "is not the approved"),
            (r#"{"total":49,"currencyCode":"USD","currency_code":"KWD"}"#, "twice"),
            (r#"{"total":49,"exchangeRate":1000}"#, "exchange rate"),
            (r#"{"total":49,"exchange_rate":true}"#, "exchange rate"),
            (r#"{"total":49,"exchangeRate":1.0000000000000000001}"#, "cannot be checked"),
        ] {
            let refused = bill_fits(&plain, data, &[]).unwrap_err();
            assert!(refused.contains(why), "{data}: {refused}");
        }
    }

    /// A JSON text is checked as it is written: what reading it rounds off, or
    /// drops for a name given again, is refused. These are texts, as `json!` would
    /// lose the same.
    #[test]
    fn a_json_text_is_checked_as_it_is_written() {
        for text in [
            r#"{"a":[49,49.00,0.125,1.2345,4.9e1,0.00000,-0.0,-1,1E+2,0e99999,18446744073709551615,0.3333333333333333],"b":{"a":null},"c":[]}"#,
            r#"{"total":null,"total":49,"Total":null,"x":[{"total":1},{"total":1}]}"#,
            r#"{ "note" : "a \"total\": 1e-400, {\\" , "t" : true }"#,
            "[]",
        ] {
            assert_eq!(as_written(text), Ok(()), "{text}");
        }
        for number in ["49.00000000000000000001", "1.0000000000000000001", "9007199254740993.0", "1e-400", "1e-325", "-1e-400", "1e400", "1e99999999999999999999", "123456789012345678901"] {
            for text in [number.to_owned(), format!("[1,{number}]"), format!(r#"{{"x": {number} }}"#)] {
                assert!(as_written(&text).unwrap_err().contains(number), "{text}");
            }
        }
        for text in [
            r#"{"total":49000,"total":49}"#,
            r#"{"total":49000,"total":null}"#,
            r#"{"Total":490,"total":49}"#,
            r#"{"tot\u0061l":490,"total":49}"#,
            r#"{"anything":1,"anything":2}"#,
            r#"[{"x":{"lineItems":[],"line_items":[1]}}]"#,
        ] {
            assert!(as_written(text).unwrap_err().contains("twice"), "{text}");
        }
        assert!(as_written(&format!("{}{}", "[".repeat(100_000), "]".repeat(100_000))).unwrap_err().contains("deeper"));

        let plain = totals("USD", Some(4_900));
        let update = |body: &str| xero_ask("Update invoice inv-1", "Acme", &[], "update_invoice", &json!({ "InvoiceID": "inv-1", "body": body }));
        // Bigcapital's document.
        for (data, why) in [
            (r#"{"total":49.00000000000000000001}"#, "49.00000000000000000001"),
            (r#"{"entries":[{"rate":49.00000000000000000001}]}"#, "49.00000000000000000001"),
            (r#"{"total":49,"discount":1e-400}"#, "1e-400"),
            (r#"{"entries":[{"rate":49,"discount":1e-325}]}"#, "1e-325"),
            (r#"{"total":49000,"total":49}"#, "`total` twice"),
            (r#"{"entries":[{"rate":490}],"entries":[{"rate":49}]}"#, "`entries` twice"),
            (r#"{"entries":[{"quantity":10,"quantity":1,"rate":49}]}"#, "`quantity` twice"),
            (r#"{"entries":[{"rate":490,"rate":49}]}"#, "`rate` twice"),
            (r#"{"entries":[{"amount":490,"amount":49}]}"#, "`amount` twice"),
            (r#"{"entries":[{"total":"many","total":49}]}"#, "`total` twice"),
        ] {
            let refused = bill_fits(&plain, data, &[]).unwrap_err();
            assert!(refused.contains(why), "{data}: {refused}");
        }
        assert_eq!(bill_fits(&plain, r#"{"total":null,"total":49,"entries":[{"quantity":0.125,"rate":3.92e2}]}"#, &[]), Ok(()));
        // A Xero argument, and a text in one.
        for (body, why) in [
            (r#"{"Total":49.00000000000000000001}"#, "49.00000000000000000001"),
            (r#"{"Total":49,"DiscountRate":1e-400}"#, "1e-400"),
            (r#"{"LineItems":[{"LineAmount":49,"DiscountAmount":1e-325}]}"#, "1e-325"),
            (r#"{"Total":49000,"Total":49}"#, "`Total` twice"),
            (r#"{"Amount":49000,"Amount":49}"#, "`Amount` twice"),
            (r#"{"LineItems":[{"LineAmount":49000,"LineAmount":49}]}"#, "`LineAmount` twice"),
            (r#"{"InvoiceID":"inv-2","InvoiceID":"inv-1","Total":49}"#, "`InvoiceID` twice"),
            (r#"{"Total":49,"LineItems":"[{\"LineAmount\":49000,\"LineAmount\":49}]"}"#, "`LineAmount` twice"),
        ] {
            let refused = update(body).unwrap_err();
            assert!(refused.contains(why), "{body}: {refused}");
        }
        assert_eq!(update(r#"{"Total":null,"Total":49.00,"LineItems":"[{\"LineAmount\":4.9e1,\"TaxAmount\":0}]"}"#), Ok(()));

        // JSON text of JSON text is not opened, so it passes as no draft and fits
        // nothing: no yes is asked for, as none could.
        for inner in [r#"{"Status":"AUTHORISED"}"#, r#"{"Total":49000}"#, r#"[{"Status":"AUTHORISED","x":"\ud800"}]"#] {
            let twice = Value::String(inner.to_owned()).to_string();
            for body in [twice.clone(), Value::String(twice).to_string()] {
                let args = json!({ "InvoiceID": "inv-1", "Status": "DRAFT", "Total": 49, "body": body });
                for gate in [classify_xero("update_invoice", &args), classify_remote(XERO, "update_invoice", &args)] {
                    let need = held(&gate);
                    assert!(need.refused.as_ref().is_some_and(|why| why.contains("JSON as text that Pill cannot read")), "{args}");
                    assert!(refusal(need, "x").contains("no approval lets it through"), "{args}");
                    assert!(approval_fits(&with_totals(approval("xero", PreflightKind::Finance, "Update invoice inv-1"), plain.clone()), need, None, &Call::Remote(&args)).is_err(), "{args}");
                }
            }
        }
        // What only looks like it is text.
        for text in ["\"Fancy\" chair", "\"quoted\"", "[urgent] chair", "\"", "{\"open"] {
            assert_eq!(classify_xero("create_invoice", &json!({ "Status": "DRAFT", "Reference": text })), Gate::Pass, "{text}");
        }
    }

    /// A journal's credits are below zero, so nobody is told to make their tax
    /// positive.
    #[test]
    fn a_journals_negative_tax_is_not_asked_to_be_positive() {
        for key in ["TaxAmount", "TotalTax"] {
            let args = json!({ "Status": "POSTED", "JournalLines": [{ "LineAmount": 49 }, { "LineAmount": -49, key: -9 }] });
            let refused = xero_fits(&totals("USD", None), "create_manual_journal", &args).unwrap_err();
            assert!(refused.contains(&format!("negative `{key}`")) && refused.contains("leave it out") && !refused.contains("`0`") && !refused.contains("positive"), "{refused}");
        }
        assert!(xero_fits(&totals("USD", Some(4_900)), "update_invoice", &json!({ "InvoiceID": "inv-1", "Total": 49, "TotalTax": -9 })).unwrap_err().contains("positive"));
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
