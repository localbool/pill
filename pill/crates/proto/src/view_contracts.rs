//! Typed Data Contracts (Foundations F2): the frozen starter catalog a
//! View's slots are filled against, and the wire of the host-only
//! `view_contract.*` reads and the agents' Kept-in-Pill tools.
//!
//! - **Data, not tools.** A contract (`<domain>.<resource>@<major>`) is a
//!   closed row shape and a closed set of operations (`list` and at most
//!   one write), each with its effect, the least tier it needs and which
//!   binding mode needs it. Nothing else crosses: no free-form query, no
//!   SQL, no provider's own fields.
//! - **Frozen.** Each contract's description hashes to its digest
//!   ([`ContractSpec::digest`]); the catalog's to [`catalog_digest`]. A
//!   binding keeps the digest it was approved under, so a changed contract
//!   is a new major, never a silent widening.
//! - **Closed errors.** Every refusal a View reads is one of
//!   [`ViewContractErrorCode`]: a missing row and another member's read
//!   the same.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::ids::{ProjectId, SidebarPageId};
use crate::sidebar_page::ViewContractMode;

/// The most bytes of JSON a View sends one contract call.
pub const VIEW_CONTRACT_INPUT_MOST: usize = 64 * 1024;
/// The most bytes of JSON one contract call answers.
pub const VIEW_CONTRACT_OUTPUT_MOST: usize = 1024 * 1024;
/// The most contract feeds (subscribed slots) one mount holds.
pub const VIEW_CONTRACT_FEEDS_MOST: usize = 8;
/// The most contract reads one mount has in flight at once.
pub const VIEW_CONTRACT_READS_IN_FLIGHT_MOST: usize = 4;
/// The most rows one `list` gives.
pub const VIEW_CONTRACT_LIST_MOST: u32 = 100;
/// The rows one `list` gives when it names no `limit`.
pub const VIEW_CONTRACT_LIST_DEFAULT: u32 = 50;
/// The most bytes of JSON one row's fields hold.
pub const VIEW_CONTRACT_ROW_MOST: usize = 64 * 1024;
/// The most rows one Kept-in-Pill store (scope, contract, namespace) keeps.
pub const VIEW_CONTRACT_KEPT_ROWS_MOST: usize = 10_000;
/// The longest a row's opaque `id` is.
pub const VIEW_CONTRACT_ID_MOST: usize = 64;
/// The longest an idempotency key is.
pub const VIEW_CONTRACT_KEY_MOST: usize = 128;
/// A Kept-in-Pill store's namespace when none is said.
pub const VIEW_CONTRACT_NAMESPACE_DEFAULT: &str = "default";

/// Why a contract call is refused: the only words a View reads of one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ViewContractErrorCode {
    /// Nothing serves it now: unbound, revoked, stale or gone (a row
    /// missing and one across a wall alike).
    Unavailable,
    /// Not an operation this binding offers.
    Unsupported,
    /// Its input is not the contract's.
    Invalid,
    /// A revision, a cursor or a key that no longer holds.
    Conflict,
    /// The host must confirm it first.
    ConfirmationRequired,
    /// Not this member's to do here.
    Denied,
    /// Too many at once: try again after `retry_after_ms`.
    RateLimited,
    /// Sent, and whether it took is not known: never replayed blindly.
    UnknownOutcome,
}

impl ViewContractErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ViewContractErrorCode::Unavailable => "unavailable",
            ViewContractErrorCode::Unsupported => "unsupported",
            ViewContractErrorCode::Invalid => "invalid",
            ViewContractErrorCode::Conflict => "conflict",
            ViewContractErrorCode::ConfirmationRequired => "confirmation_required",
            ViewContractErrorCode::Denied => "denied",
            ViewContractErrorCode::RateLimited => "rate_limited",
            ViewContractErrorCode::UnknownOutcome => "unknown_outcome",
        }
    }

    /// Every code, in the order the wire names them.
    pub const ALL: [ViewContractErrorCode; 8] = [
        ViewContractErrorCode::Unavailable,
        ViewContractErrorCode::Unsupported,
        ViewContractErrorCode::Invalid,
        ViewContractErrorCode::Conflict,
        ViewContractErrorCode::ConfirmationRequired,
        ViewContractErrorCode::Denied,
        ViewContractErrorCode::RateLimited,
        ViewContractErrorCode::UnknownOutcome,
    ];
}

/// What an operation does to the provider's data.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ContractEffect {
    Read,
    Write,
    Destructive,
    External,
}

/// The least access tier of a provider's profile an operation needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ContractTier {
    ReadOnly,
    Standard,
    Admin,
}

/// Which binding mode an operation is part of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ContractRequiredFor {
    /// Every binding offers it, read-only too.
    ReadOnly,
    /// A read-and-write binding offers it.
    ReadWrite,
    /// A provider may leave it out.
    Optional,
}

/// A row field's closed shape.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FieldKind {
    /// Text of 1 to `most` characters, no control character.
    Text { most: usize },
    /// One of these words.
    Enum(&'static [&'static str]),
    /// A whole number as text (`-?[0-9]{1,18}`), minor units.
    IntString,
    /// `YYYY-MM-DD`.
    Date,
    /// `YYYY-MM-DDTHH:MM:SSZ` (UTC).
    UtcTime,
    /// An ISO 4217 code (`[A-Z]{3}`).
    Currency,
    /// `type/subtype`, lowercase.
    Mime,
    /// An opaque reference, 1 to 256 of `A-Za-z0-9._:/-`.
    OpaqueRef,
    /// At most 64 named scalars (`[a-z][a-z0-9_]{0,31}` to text up to 4 KiB,
    /// a number, a boolean or null).
    Cells,
    /// Any JSON up to [`VIEW_CONTRACT_ROW_MOST`] bytes.
    Json,
    /// `true` or `false`.
    Bool,
}

impl FieldKind {
    fn said(self) -> Value {
        match self {
            FieldKind::Text { most } => json!({ "type": "text", "most": most }),
            FieldKind::Enum(words) => json!({ "type": "enum", "of": words }),
            FieldKind::IntString => json!({ "type": "int_string" }),
            FieldKind::Date => json!({ "type": "date" }),
            FieldKind::UtcTime => json!({ "type": "utc_time" }),
            FieldKind::Currency => json!({ "type": "currency" }),
            FieldKind::Mime => json!({ "type": "mime" }),
            FieldKind::OpaqueRef => json!({ "type": "opaque_ref" }),
            FieldKind::Cells => json!({ "type": "cells" }),
            FieldKind::Json => json!({ "type": "json" }),
            FieldKind::Bool => json!({ "type": "bool" }),
        }
    }

    /// Whether `value` is of this shape: why not, if not.
    pub fn check(self, value: &Value) -> Result<(), String> {
        let text = || value.as_str().ok_or_else(|| "is not text".to_owned());
        match self {
            FieldKind::Text { most } => {
                let t = text()?;
                if t.is_empty() || t.chars().count() > most || t.chars().any(char::is_control) {
                    return Err(format!("is 1 to {most} characters, no control character"));
                }
            }
            FieldKind::Enum(words) => {
                if !words.contains(&text()?) {
                    return Err(format!("is one of {}", words.join(", ")));
                }
            }
            FieldKind::IntString => {
                let t = text()?;
                let digits = t.strip_prefix('-').unwrap_or(t);
                if digits.is_empty() || digits.len() > 18 || !digits.bytes().all(|b| b.is_ascii_digit()) || (digits.len() > 1 && digits.starts_with('0')) || t == "-0" {
                    return Err("is a whole number as text, e.g. \"-1250\"".into());
                }
            }
            FieldKind::Date => {
                if !date(text()?) {
                    return Err("is a date, `YYYY-MM-DD`".into());
                }
            }
            FieldKind::UtcTime => {
                let t = text()?;
                let fine = t.len() == 20 && date(&t[..10]) && t.as_bytes()[10] == b'T' && t.ends_with('Z') && clock(&t[11..19]);
                if !fine {
                    return Err("is a UTC time, `YYYY-MM-DDTHH:MM:SSZ`".into());
                }
            }
            FieldKind::Currency => {
                let t = text()?;
                if t.len() != 3 || !t.bytes().all(|b| b.is_ascii_uppercase()) {
                    return Err("is an ISO 4217 currency code, e.g. `EUR`".into());
                }
            }
            FieldKind::Mime => {
                let t = text()?;
                let part = |p: &str| !p.is_empty() && p.len() <= 64 && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"+.-".contains(&b));
                if !t.split_once('/').is_some_and(|(a, b)| part(a) && part(b)) {
                    return Err("is a media type, `type/subtype`".into());
                }
            }
            FieldKind::OpaqueRef => {
                let t = text()?;
                if t.is_empty() || t.len() > 256 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:/-".contains(&b)) {
                    return Err("is an opaque reference, 1 to 256 of `A-Za-z0-9._:/-`".into());
                }
            }
            FieldKind::Cells => {
                let map = value.as_object().ok_or("is an object of named cells")?;
                if map.len() > 64 {
                    return Err("holds at most 64 cells".into());
                }
                for (name, cell) in map {
                    if crate::sidebar_page::sidebar_page_slot(name).is_err() {
                        return Err(format!("names a cell `{name}`: lowercase letters, digits and `_`, at most 32"));
                    }
                    match cell {
                        Value::Null | Value::Bool(_) | Value::Number(_) => {}
                        Value::String(s) if s.len() <= 4096 => {}
                        _ => return Err(format!("cell `{name}` is text up to 4 KiB, a number, a boolean or null")),
                    }
                }
            }
            FieldKind::Json => {
                if serde_json::to_string(value).map(|s| s.len()).unwrap_or(usize::MAX) > VIEW_CONTRACT_ROW_MOST {
                    return Err(format!("is at most {} KiB of JSON", VIEW_CONTRACT_ROW_MOST / 1024));
                }
            }
            FieldKind::Bool => {
                if !value.is_boolean() {
                    return Err("is true or false".into());
                }
            }
        }
        Ok(())
    }
}

fn date(t: &str) -> bool {
    let b = t.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let num = |s: &str| s.bytes().all(|c| c.is_ascii_digit()).then(|| s.parse::<u32>().ok()).flatten();
    match (num(&t[..4]), num(&t[5..7]), num(&t[8..])) {
        (Some(_), Some(m), Some(d)) => (1..=12).contains(&m) && (1..=31).contains(&d),
        _ => false,
    }
}

fn clock(t: &str) -> bool {
    let b = t.as_bytes();
    if b.len() != 8 || b[2] != b':' || b[5] != b':' {
        return false;
    }
    let num = |s: &str| s.bytes().all(|c| c.is_ascii_digit()).then(|| s.parse::<u32>().ok()).flatten();
    matches!((num(&t[..2]), num(&t[3..5]), num(&t[6..])), (Some(h), Some(m), Some(s)) if h < 24 && m < 60 && s < 60)
}

/// One field of a contract's rows (besides `id` and `rev`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContractField {
    pub name: &'static str,
    pub kind: FieldKind,
    /// Whether it may be `null` or left out.
    pub nullable: bool,
}

/// One operation of a contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContractOp {
    pub name: &'static str,
    pub effect: ContractEffect,
    pub min_tier: ContractTier,
    pub required_for: ContractRequiredFor,
    /// What a write takes besides the row's `id` (and `expected_rev`, from
    /// the call's options); `list` takes `limit` and `cursor` alone.
    pub params: &'static [ContractField],
    /// Whether a write may make a row not there yet (`expected_rev: "0"`).
    pub creates: bool,
}

impl ContractOp {
    pub fn reads(&self) -> bool {
        self.effect == ContractEffect::Read
    }
}

/// One frozen contract major.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContractSpec {
    /// `<domain>.<resource>@<major>`.
    pub contract: &'static str,
    pub fields: &'static [ContractField],
    pub ops: &'static [ContractOp],
}

/// The read every contract offers: a page of rows, stable by `id`.
pub const LIST: ContractOp = ContractOp { name: "list", effect: ContractEffect::Read, min_tier: ContractTier::ReadOnly, required_for: ContractRequiredFor::ReadOnly, params: &[], creates: false };

const fn write(name: &'static str, params: &'static [ContractField], creates: bool) -> ContractOp {
    ContractOp { name, effect: ContractEffect::Write, min_tier: ContractTier::Standard, required_for: ContractRequiredFor::ReadWrite, params, creates }
}

const fn field(name: &'static str, kind: FieldKind) -> ContractField {
    ContractField { name, kind, nullable: false }
}

const fn maybe(name: &'static str, kind: FieldKind) -> ContractField {
    ContractField { name, kind, nullable: true }
}

const TITLE: FieldKind = FieldKind::Text { most: 512 };
const WORK_STATES: &[&str] = &["open", "in_progress", "blocked", "done"];
const SEVERITIES: &[&str] = &["critical", "high", "medium", "low", "info"];
const FINDING_STATES: &[&str] = &["new", "triaged", "accepted", "resolved", "false_positive"];
const INBOX_STATES: &[&str] = &["unread", "read", "archived"];

/// The starter catalog, frozen: eight majors, in this order.
pub static STARTER_CONTRACTS: &[ContractSpec] = &[
    ContractSpec {
        contract: "work.items@1",
        fields: &[field("title", TITLE), field("state", FieldKind::Enum(WORK_STATES))],
        ops: &[LIST, write("set_state", &[field("state", FieldKind::Enum(WORK_STATES))], false)],
    },
    ContractSpec {
        contract: "crm.pipeline@1",
        fields: &[field("title", TITLE), field("stage_id", FieldKind::OpaqueRef), maybe("amount_minor", FieldKind::IntString), maybe("currency", FieldKind::Currency)],
        ops: &[LIST, write("move", &[field("stage_id", FieldKind::OpaqueRef)], false)],
    },
    ContractSpec {
        contract: "security.findings@1",
        fields: &[field("title", TITLE), field("severity", FieldKind::Enum(SEVERITIES)), field("state", FieldKind::Enum(FINDING_STATES)), maybe("evidence_ref", FieldKind::OpaqueRef)],
        ops: &[LIST, write("triage", &[field("state", FieldKind::Enum(FINDING_STATES))], false)],
    },
    ContractSpec {
        contract: "accounting.ledger@1",
        fields: &[field("posted_on", FieldKind::Date), field("account_ref", FieldKind::OpaqueRef), field("amount_minor", FieldKind::IntString), field("currency", FieldKind::Currency)],
        ops: &[LIST],
    },
    ContractSpec { contract: "storage.table@1", fields: &[field("cells", FieldKind::Cells)], ops: &[LIST, write("patch", &[field("cells", FieldKind::Cells)], true)] },
    ContractSpec {
        contract: "storage.kv@1",
        fields: &[field("key", FieldKind::Text { most: 128 }), field("value", FieldKind::Json)],
        ops: &[LIST, write("put", &[field("key", FieldKind::Text { most: 128 }), field("value", FieldKind::Json)], true)],
    },
    ContractSpec {
        contract: "media.assets@1",
        fields: &[field("title", TITLE), field("mime", FieldKind::Mime), maybe("preview_ref", FieldKind::OpaqueRef)],
        ops: &[LIST, write("rename", &[field("title", TITLE)], false)],
    },
    ContractSpec {
        contract: "comms.inbox@1",
        fields: &[field("subject", TITLE), field("received_at", FieldKind::UtcTime), field("state", FieldKind::Enum(INBOX_STATES))],
        ops: &[LIST, write("mark_read", &[field("read", FieldKind::Bool)], false)],
    },
];

/// A contract of the starter catalog, by its exact name.
pub fn contract_spec(contract: &str) -> Option<&'static ContractSpec> {
    STARTER_CONTRACTS.iter().find(|spec| spec.contract == contract)
}

fn digest_of(value: &Value) -> String {
    // Canonical: keys sorted at every level (a `BTreeMap` walk), so the
    // digest never depends on how a map keeps its order.
    fn canon(value: &Value) -> Value {
        match value {
            Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), canon(v))).collect::<BTreeMap<_, _>>().into_iter().collect()),
            Value::Array(items) => Value::Array(items.iter().map(canon).collect()),
            other => other.clone(),
        }
    }
    let text = serde_json::to_string(&canon(value)).unwrap_or_default();
    let hash = Sha256::digest(text.as_bytes());
    format!("sha256:{}", hash.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

impl ContractSpec {
    /// The operation of this name.
    pub fn op(&self, name: &str) -> Option<&'static ContractOp> {
        self.ops.iter().find(|op| op.name == name)
    }

    /// Its write, if it has one.
    pub fn write_op(&self) -> Option<&ContractOp> {
        self.ops.iter().find(|op| !op.reads())
    }

    /// Whether a binding in `mode` offers `op`.
    pub fn offers(&self, op: &ContractOp, mode: ViewContractMode) -> bool {
        match op.required_for {
            ContractRequiredFor::ReadOnly => true,
            ContractRequiredFor::ReadWrite | ContractRequiredFor::Optional => mode == ViewContractMode::ReadWrite && !op.reads(),
        }
    }

    /// Its description, as hashed and as `bindings_list` may say it: its
    /// rows and operations alone, never the hub's caps (tuning one never
    /// unbinds a slot).
    pub fn described(&self) -> Value {
        let fields: Vec<Value> = self.fields.iter().map(|f| json!({ "name": f.name, "kind": f.kind.said(), "nullable": f.nullable })).collect();
        let ops: Vec<Value> = self
            .ops
            .iter()
            .map(|op| {
                json!({
                    "name": op.name,
                    "effect": op.effect,
                    "min_tier": op.min_tier,
                    "required_for": op.required_for,
                    "params": op.params.iter().map(|f| json!({ "name": f.name, "kind": f.kind.said(), "nullable": f.nullable })).collect::<Vec<_>>(),
                    "creates": op.creates,
                })
            })
            .collect();
        json!({
            "contract": self.contract,
            "row": { "id": "opaque", "rev": "opaque", "fields": fields },
            "ops": ops,
        })
    }

    /// Its digest (`sha256:<hex>`): its description, canonical.
    pub fn digest(&self) -> String {
        digest_of(&self.described())
    }

    /// A row's fields checked against the contract: every field it names
    /// is the contract's and of its shape, every one not nullable there,
    /// and no more than [`VIEW_CONTRACT_ROW_MOST`] bytes. `id` and `rev`
    /// are the store's, never a field.
    pub fn check_row(&self, data: &Value) -> Result<Map<String, Value>, String> {
        let map = data.as_object().ok_or("a row's fields are an object")?;
        for name in map.keys() {
            if !self.fields.iter().any(|f| f.name == name) {
                return Err(format!("`{name}` is no field of {}", self.contract));
            }
        }
        let mut out = Map::new();
        for f in self.fields {
            match map.get(f.name) {
                None | Some(Value::Null) if f.nullable => {
                    out.insert(f.name.to_owned(), Value::Null);
                }
                None | Some(Value::Null) => return Err(format!("`{}` is required by {}", f.name, self.contract)),
                Some(value) => {
                    f.kind.check(value).map_err(|why| format!("`{}` {why}", f.name))?;
                    out.insert(f.name.to_owned(), value.clone());
                }
            }
        }
        if serde_json::to_string(&out).map(|s| s.len()).unwrap_or(usize::MAX) > VIEW_CONTRACT_ROW_MOST {
            return Err(format!("a row's fields are at most {} KiB of JSON", VIEW_CONTRACT_ROW_MOST / 1024));
        }
        Ok(out)
    }

    /// A write's input checked: exactly `id` and the op's params.
    pub fn check_write(&self, op: &ContractOp, input: &Value) -> Result<(String, Map<String, Value>), String> {
        let map = input.as_object().ok_or("a write's input is an object")?;
        for name in map.keys() {
            if name != "id" && !op.params.iter().any(|p| p.name == name) {
                return Err(format!("`{}` takes no `{name}`", op.name));
            }
        }
        let id = map.get("id").and_then(Value::as_str).ok_or_else(|| format!("`{}` names its row's `id`", op.name))?;
        row_id(id)?;
        let mut params = Map::new();
        for p in op.params {
            match map.get(p.name) {
                None | Some(Value::Null) if p.nullable => {}
                None | Some(Value::Null) => return Err(format!("`{}` takes `{}`", op.name, p.name)),
                Some(value) => {
                    p.kind.check(value).map_err(|why| format!("`{}` {why}", p.name))?;
                    params.insert(p.name.to_owned(), value.clone());
                }
            }
        }
        Ok((id.to_owned(), params))
    }

    /// A write's effect on a row's fields (`before`, none for one it makes):
    /// the fields after, checked as a row. The same for every provider.
    pub fn apply_write(&self, op: &ContractOp, before: Option<&Map<String, Value>>, params: &Map<String, Value>) -> Result<Map<String, Value>, String> {
        let mut after = before.cloned().unwrap_or_default();
        match (self.contract, op.name) {
            // A patch names the cells it changes: the rest stay, and a cell
            // given `null` is taken out.
            ("storage.table@1", "patch") => {
                let mut cells = after.get("cells").and_then(Value::as_object).cloned().unwrap_or_default();
                for (name, cell) in params.get("cells").and_then(Value::as_object).into_iter().flatten() {
                    if cell.is_null() {
                        cells.remove(name);
                    } else {
                        cells.insert(name.clone(), cell.clone());
                    }
                }
                after.insert("cells".into(), Value::Object(cells));
            }
            ("comms.inbox@1", "mark_read") => {
                let read = params.get("read").and_then(Value::as_bool).unwrap_or(false);
                after.insert("state".into(), json!(if read { "read" } else { "unread" }));
            }
            _ => {
                for (k, v) in params {
                    after.insert(k.clone(), v.clone());
                }
            }
        }
        self.check_row(&Value::Object(after))
    }
}

/// The whole catalog's digest: every contract's, in order.
pub fn catalog_digest() -> String {
    digest_of(&json!(STARTER_CONTRACTS.iter().map(|spec| json!([spec.contract, spec.digest()])).collect::<Vec<_>>()))
}

/// A row's opaque id, checked: 1 to 64 of `A-Za-z0-9_-`.
pub fn row_id(text: &str) -> Result<(), String> {
    if text.is_empty() || text.len() > VIEW_CONTRACT_ID_MOST || !text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return Err(format!("a row's `id` is 1 to {VIEW_CONTRACT_ID_MOST} of `A-Za-z0-9_-`"));
    }
    Ok(())
}

/// A Kept-in-Pill store's namespace, checked as a slot's name is.
pub fn namespace(text: &str) -> Result<(), String> {
    crate::sidebar_page::sidebar_page_slot(text).map(|_| ()).map_err(|_| format!("a namespace is lowercase letters, digits and `_`, starting with a letter, at most 32 (`{text}`)"))
}

/// `list`'s input, checked: `limit` 1 to 100 (50 left out), an opaque
/// `cursor`, nothing else.
pub fn check_list(input: &Value) -> Result<(u32, Option<String>), String> {
    let empty = Map::new();
    let map = match input {
        Value::Null => &empty,
        Value::Object(map) => map,
        _ => return Err("`list` takes an object".into()),
    };
    for name in map.keys() {
        if name != "limit" && name != "cursor" {
            return Err(format!("`list` takes no `{name}`"));
        }
    }
    let limit = match map.get("limit") {
        None | Some(Value::Null) => VIEW_CONTRACT_LIST_DEFAULT,
        Some(v) => match v.as_u64() {
            Some(n) if (1..=VIEW_CONTRACT_LIST_MOST as u64).contains(&n) => n as u32,
            _ => return Err(format!("`limit` is 1 to {VIEW_CONTRACT_LIST_MOST}")),
        },
    };
    let cursor = match map.get("cursor") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if !s.is_empty() && s.len() <= 512 => Some(s.clone()),
        Some(_) => return Err("`cursor` is the opaque text a `list` gave".into()),
    };
    Ok((limit, cursor))
}

// ------------------------------------------------------------------ wire

/// Where a slot is filled from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ViewContractSource {
    /// Pill's own store: the project's, or the member's own on Home.
    KeptInPill,
    /// A connected integration's profile (adapters land in F3).
    Integration,
    /// A synthetic provider the hub holds for tests alone.
    Synthetic,
}

/// `view_contract.open`: a mount's lease, for the version it mounted.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractOpenArgs {
    pub page: SidebarPageId,
    /// The version the host mounted: never the live row's if it differs.
    pub version: u32,
}

/// `view_contract.read`: one read of a slot under a lease.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractReadArgs {
    pub lease: String,
    pub slot: String,
    pub op: String,
    #[serde(default)]
    pub input: Value,
}

/// `view_contract.write`: one write of a slot under a lease, by key and
/// expected revision.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractWriteArgs {
    pub lease: String,
    pub slot: String,
    pub op: String,
    #[serde(default)]
    pub input: Value,
    /// Its idempotency key: the same key and input answer as before.
    pub key: String,
    /// The row's revision the View read (`"0"`: a row not there yet).
    pub expected_rev: String,
}

/// `view_contract.prepare` (F3): a write worked out before it runs, for the
/// host to confirm: the row before, the row after as the contract applies
/// it, and the gate it waits on. Nothing runs until `view_contract.commit`.
pub type ViewContractPrepareArgs = ViewContractWriteArgs;

/// What the host's confirmation says of a prepared write.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ViewContractDecision {
    Approve,
    Cancel,
}

/// `view_contract.commit` (F3): a prepared write run once, or let go.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractCommitArgs {
    pub lease: String,
    /// The `vci_...` its prepare gave.
    pub intent: String,
    pub decision: ViewContractDecision,
}

/// How a prepared write waits to run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ViewContractGate {
    /// The host's own confirmation sheet: a reversible write.
    HostConfirm,
    /// The member's one-use Inbox Ask, raised by the hub, answered yes: a
    /// destructive, external, sensitive or costly one.
    InboxAsk,
}

/// `view_contract.close`: a lease let go.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractCloseArgs {
    pub lease: String,
}

/// `view_contract.bindings_list`: a View's slots, how each is filled and
/// what may fill it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractPageArgs {
    pub page: SidebarPageId,
}

/// `view_contract.bind`: a slot filled from one of its `choices`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractBindArgs {
    pub page: SidebarPageId,
    pub slot: String,
    /// The opaque choice `bindings_list` gave.
    pub choice: String,
    pub mode: ViewContractMode,
}

/// `view_contract.unbind`: a slot left unfilled.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewContractUnbindArgs {
    pub page: SidebarPageId,
    pub slot: String,
}

/// `sidebar_page.contract_store_list`: a project's Kept-in-Pill rows of
/// one contract.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ContractStoreListArgs {
    /// Left out: the thread's own project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
    /// One of the starter contracts, e.g. `work.items@1`.
    pub contract: String,
    /// Left out: `default`, the one a View's slot reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub namespace: Option<String>,
    /// 1 to 100; 50 left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

/// `sidebar_page.contract_store_upsert`: one Kept-in-Pill row written, or
/// removed, by compare-and-set.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ContractStoreUpsertArgs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
    pub contract: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub namespace: Option<String>,
    /// Left out: a new row, its id made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The revision read; left out for a new row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_rev: Option<String>,
    /// Its fields, whole, as the contract says.
    #[serde(default)]
    pub data: Value,
    /// Removes the row (`id` and `expected_rev` named).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub remove: bool,
}

/// The kind of a contract feed's frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ViewContractChange {
    /// Its rows changed: list again.
    Invalidate,
    /// Its binding or the mount changed: open again, then list.
    Reset,
    /// Nothing serves it now.
    Unavailable,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_starter_catalog_is_eight_frozen_majors_with_closed_ops() {
        let names: Vec<&str> = STARTER_CONTRACTS.iter().map(|spec| spec.contract).collect();
        assert_eq!(names, ["work.items@1", "crm.pipeline@1", "security.findings@1", "accounting.ledger@1", "storage.table@1", "storage.kv@1", "media.assets@1", "comms.inbox@1"]);
        let writes: Vec<Option<&str>> = STARTER_CONTRACTS.iter().map(|spec| spec.write_op().map(|op| op.name)).collect();
        assert_eq!(writes, [Some("set_state"), Some("move"), Some("triage"), None, Some("patch"), Some("put"), Some("rename"), Some("mark_read")]);
        for spec in STARTER_CONTRACTS {
            assert!(crate::sidebar_page::sidebar_page_contract(spec.contract).is_ok(), "{}", spec.contract);
            assert_eq!(spec.ops[0], LIST, "{}", spec.contract);
            assert!(spec.ops.len() <= 2);
            for op in spec.ops {
                assert!(!matches!(op.effect, ContractEffect::Destructive | ContractEffect::External), "F2 offers no destructive or external effect: {}", op.name);
                assert_eq!(spec.op(op.name), Some(op));
            }
            // Read-only offers list alone; read-write its write too.
            let ro: Vec<&str> = spec.ops.iter().filter(|op| spec.offers(op, ViewContractMode::ReadOnly)).map(|op| op.name).collect();
            assert_eq!(ro, ["list"], "{}", spec.contract);
            assert_eq!(spec.ops.iter().filter(|op| spec.offers(op, ViewContractMode::ReadWrite)).count(), spec.ops.len());
            assert!(spec.digest().starts_with("sha256:") && spec.digest().len() == 71);
        }
        assert_eq!(contract_spec("work.items@2"), None);
        assert_eq!(contract_spec("work.items@1").unwrap().contract, "work.items@1");
    }

    #[test]
    fn digests_are_deterministic_and_change_with_any_part() {
        let spec = contract_spec("work.items@1").unwrap();
        assert_eq!(spec.digest(), spec.digest());
        assert_eq!(catalog_digest(), catalog_digest());
        let mut seen = std::collections::HashSet::new();
        for spec in STARTER_CONTRACTS {
            assert!(seen.insert(spec.digest()), "{}", spec.contract);
        }
        let wider = ContractSpec { ops: &[LIST], ..*spec };
        assert_ne!(wider.digest(), spec.digest(), "dropping a write is another digest");
        // Goldens: no contract changes under its major silently, and the
        // hub's caps are no part of a digest (tuning one unbinds no slot).
        let golden = [
            ("work.items@1", "sha256:caeeb64e1704b3eba2b878ebab6caed71c6521f27d2f3e6a8a0ef433576dde12"),
            ("crm.pipeline@1", "sha256:cb346f8b62b1dd224dd320e211341eaf7dea7eb664cfe676cd0285a48502c66e"),
            ("security.findings@1", "sha256:fe1ab1eabe146d92320d613a4b8d180d0232bc11b95286667c035207589dbf23"),
            ("accounting.ledger@1", "sha256:60dcc86278952a84eda6b375c89064ae1c05d1bb8ab70407718cce08317c4e3f"),
            ("storage.table@1", "sha256:ee073b390e4f65a45f7e74d56c580c2f7afaf3f9f677df571b43ddacfbc4694b"),
            ("storage.kv@1", "sha256:5d24d31f7380b02e3a21c054d2fd9d73eb81104f59a8183fc420b38d29e7ba4c"),
            ("media.assets@1", "sha256:e5137f177ec0c54c89b29a784c1bdb12db4597856a08c5a124a98eb8551ef960"),
            ("comms.inbox@1", "sha256:714d883f4ce1088db2addf15a646e665214826fb46f9f2e9b427494ec59e616f"),
        ];
        for (contract, digest) in golden {
            assert_eq!(contract_spec(contract).unwrap().digest(), digest, "{contract}");
        }
        assert_eq!(catalog_digest(), "sha256:d955724f7e2b2a733918b309d3bb3985d770fc3480173c298e974c9a401c90f9");
        assert!(!spec.described().to_string().contains("input_bytes"), "no cap in a digest");
    }

    #[test]
    fn a_table_patch_changes_the_cells_it_names_and_takes_out_a_null() {
        let table = contract_spec("storage.table@1").unwrap();
        let patch = table.op("patch").unwrap();
        let before = table.check_row(&json!({ "cells": { "a": 1, "b": "x", "c": true } })).unwrap();
        let (_, params) = table.check_write(patch, &json!({ "id": "r1", "cells": { "b": "y", "c": null, "d": 4 } })).unwrap();
        let after = table.apply_write(patch, Some(&before), &params).unwrap();
        assert_eq!(after["cells"], json!({ "a": 1, "b": "y", "d": 4 }), "a kept, b changed, c taken out, d added");
        // A new row is the patch's cells, nulls left out.
        let made = table.apply_write(patch, None, &params).unwrap();
        assert_eq!(made["cells"], json!({ "b": "y", "d": 4 }));
    }

    #[test]
    fn rows_are_checked_field_by_field_and_nothing_else_crosses() {
        let work = contract_spec("work.items@1").unwrap();
        assert!(work.check_row(&json!({ "title": "Ship", "state": "open" })).is_ok());
        for bad in [json!({ "title": "Ship" }), json!({ "title": "Ship", "state": "later" }), json!({ "title": "", "state": "open" }), json!({ "title": "Ship", "state": "open", "secret": "x" }), json!([1])] {
            assert!(work.check_row(&bad).is_err(), "{bad}");
        }
        let ledger = contract_spec("accounting.ledger@1").unwrap();
        assert!(ledger.check_row(&json!({ "posted_on": "2026-12-01", "account_ref": "acct:1", "amount_minor": "-1250", "currency": "EUR" })).is_ok());
        for (k, v) in [("posted_on", "2026-13-01"), ("amount_minor", "12.50"), ("amount_minor", "007"), ("currency", "eur"), ("account_ref", "a b")] {
            let mut row = json!({ "posted_on": "2026-12-01", "account_ref": "acct:1", "amount_minor": "-1250", "currency": "EUR" });
            row[k] = json!(v);
            assert!(ledger.check_row(&row).is_err(), "{k}={v}");
        }
        let inbox = contract_spec("comms.inbox@1").unwrap();
        assert!(inbox.check_row(&json!({ "subject": "Hi", "received_at": "2026-12-19T10:00:00Z", "state": "unread" })).is_ok());
        assert!(inbox.check_row(&json!({ "subject": "Hi", "received_at": "2026-12-19T10:00:00+01:00", "state": "unread" })).is_err());
        let table = contract_spec("storage.table@1").unwrap();
        assert!(table.check_row(&json!({ "cells": { "a": 1, "b": "x", "c": null, "d": true } })).is_ok());
        assert!(table.check_row(&json!({ "cells": { "A": 1 } })).is_err());
        assert!(table.check_row(&json!({ "cells": { "a": [1] } })).is_err());
        // Nullable fields read null when left out.
        let crm = contract_spec("crm.pipeline@1").unwrap();
        assert_eq!(crm.check_row(&json!({ "title": "Deal", "stage_id": "s1" })).unwrap()["amount_minor"], Value::Null);
        // Too large, atomically refused.
        let kv = contract_spec("storage.kv@1").unwrap();
        assert!(kv.check_row(&json!({ "key": "k", "value": "x".repeat(VIEW_CONTRACT_ROW_MOST) })).is_err());
    }

    #[test]
    fn writes_take_their_id_and_params_alone_and_apply_the_same_everywhere() {
        let inbox = contract_spec("comms.inbox@1").unwrap();
        let op = inbox.op("mark_read").unwrap();
        let (id, params) = inbox.check_write(op, &json!({ "id": "m1", "read": true })).unwrap();
        assert_eq!(id, "m1");
        let before = inbox.check_row(&json!({ "subject": "Hi", "received_at": "2026-12-19T10:00:00Z", "state": "unread" })).unwrap();
        assert_eq!(inbox.apply_write(op, Some(&before), &params).unwrap()["state"], "read");
        for bad in [json!({ "read": true }), json!({ "id": "m1" }), json!({ "id": "m1", "read": "yes" }), json!({ "id": "m1", "read": true, "state": "read" }), json!({ "id": "../x", "read": true })] {
            assert!(inbox.check_write(op, &bad).is_err(), "{bad}");
        }
        // A write that makes a row checks it whole.
        let kv = contract_spec("storage.kv@1").unwrap();
        let put = kv.op("put").unwrap();
        assert!(put.creates);
        let (_, params) = kv.check_write(put, &json!({ "id": "k1", "key": "theme", "value": { "dark": true } })).unwrap();
        assert_eq!(kv.apply_write(put, None, &params).unwrap()["key"], "theme");
        let work = contract_spec("work.items@1").unwrap();
        let set = work.op("set_state").unwrap();
        let (_, params) = work.check_write(set, &json!({ "id": "w1", "state": "done" })).unwrap();
        assert!(work.apply_write(set, None, &params).is_err(), "no title: not a row of its own");
    }

    #[test]
    fn list_input_is_bounded() {
        assert_eq!(check_list(&Value::Null).unwrap(), (50, None));
        assert_eq!(check_list(&json!({ "limit": 100, "cursor": "c" })).unwrap(), (100, Some("c".into())));
        for bad in [json!({ "limit": 0 }), json!({ "limit": 101 }), json!({ "limit": "5" }), json!({ "cursor": 5 }), json!({ "filter": "x" }), json!([1])] {
            assert!(check_list(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_commit_names_its_intent_and_a_closed_decision() {
        let commit: ViewContractCommitArgs = serde_json::from_value(json!({ "lease": "vcl_1", "intent": "vci_1", "decision": "approve" })).unwrap();
        assert_eq!(commit.decision, ViewContractDecision::Approve);
        assert!(serde_json::from_value::<ViewContractCommitArgs>(json!({ "lease": "vcl_1", "intent": "vci_1", "decision": "force" })).is_err());
        assert_eq!(serde_json::to_value(ViewContractGate::InboxAsk).unwrap(), json!("inbox_ask"));
        assert_eq!(serde_json::to_value(ViewContractGate::HostConfirm).unwrap(), json!("host_confirm"));
    }

    #[test]
    fn error_codes_are_closed_and_snake_case() {
        let said: Vec<String> = ViewContractErrorCode::ALL.iter().map(|c| serde_json::to_value(c).unwrap().as_str().unwrap().to_owned()).collect();
        assert_eq!(said, ["unavailable", "unsupported", "invalid", "conflict", "confirmation_required", "denied", "rate_limited", "unknown_outcome"]);
        for code in ViewContractErrorCode::ALL {
            assert_eq!(serde_json::to_value(code).unwrap(), json!(code.as_str()));
        }
        assert!(serde_json::from_value::<ViewContractErrorCode>(json!("forbidden")).is_err());
    }
}
