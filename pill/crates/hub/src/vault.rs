//! The vault (VC-1): typed secrets (a card, a password, a TOTP key, an API
//! key, the member's own fields) kept sealed in `keys.db`, and what may be
//! done with them without their value ever leaving the hub: a TOTP code
//! computed here (`secret.totp_code`), a card's field typed into a page by
//! a node (`secret.card_fill`), a one-use E2EE form to type one in
//! (`secret.intake_link`, answered in [`crate::secret_intake`]).
//!
//! A value is parsed and checked here in buffers wiped when dropped
//! ([`zeroize`]); what is told of it is its safe metadata alone
//! ([`crate::keys::Typed`]): a card's brand, last four and expiry, never
//! its number or its code. Saving, deleting and granting are the owner's
//! alone; a thread uses a card only on a blanket grant or an approved
//! `spend` naming it.

use std::io::Read;

use pill_proto::ask::{secret_name_ok, secret_name_reserved, SecretAskScope, ASSISTANT_THROUGH, SECRET_VALUE_MOST};
use pill_proto::vault::{self as v, CardField, SecretFieldSpec, SecretIntakeMode, SecretKind};
use pill_proto::{Actor, Applied, AskId, Command, Envelope, Member, MemberRole, Output, ProjectId, Rejected, Thread, ThreadId, Workspace, WORKSPACE_KEY};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use zeroize::{Zeroize, Zeroizing};

use crate::keys::vault_lock::{is_vault_locked_err, vault_locked_err, VaultSecretKey};
use crate::keys::{ApprovedUse, Keys, SecretOwner, Typed};
use crate::vault_unlock::{LeaseId, Material, Place, Use};
use crate::way_in::WayIn;

/// Why a thread in an Isolated VM fills nothing.
pub(crate) const VM_FILLS_NOTHING: &str = "a thread in an isolated VM fills no card or login: a fill types into a browser on a machine outside the VM. Ask your project's Hive (or the member)";

/// Why a thread in an Isolated VM has no item fetched live from a machine.
pub(crate) const VM_FETCHES_NOTHING: &str = "a thread in an isolated VM uses no item fetched live from a machine: that runs its password manager outside the VM. Ask your project's Hive (or the member)";

/// Why a card's fill naming anything but a machine of the owner's (a cloud
/// sandbox, an Agent-Managed server) is refused: a card's value goes only to
/// a machine of the owner's.
pub const NOT_A_MACHINE: &str = "a card is filled only on a machine of the owner's, never in a cloud sandbox or on an Agent-Managed server: name the owner's machine (`node`)";

/// Why a login's fill naming anything but a machine of the owner's is
/// refused (VS-1), as a card's is.
pub const NOT_A_MACHINE_LOGIN: &str = "a login is filled only on a machine of the owner's, never in a cloud sandbox or on an Agent-Managed server: name the owner's machine (`node`)";

/// What a refused owner's command is told.
pub(crate) const OWNER_ONLY: &str = "the vault is the owner's: only the workspace's owner keeps, deletes or grants a vaulted secret";

/// How long an approval holds unused, from its yes: a `spend` naming a card
/// that names no lapse of its own, and an ask naming a login. Four hours, as
/// what the Vault password unlocks; one checkout or sign-in all the same
/// ([`SPEND_CHECKOUT_MS`], [`SPEND_FILLS_MOST`]).
pub(crate) const SPEND_FILL_WINDOW_MS: i64 = v::VAULT_UNLOCK_TTL_MS;

/// Whether the hub answers `command` here, before the record sees it.
pub(crate) fn is_vault_command(command: &Command) -> bool {
    matches!(
        command,
        Command::SecretSave(_) | Command::SecretDelete(_) | Command::SecretSetPolicy(_) | Command::SecretIntakeLink(_) | Command::SecretTotpCode(_) | Command::SecretCardFill(_) | Command::SecretLoginFill(_)
    ) || crate::vault_sync::is_vault_sync_command(command)
        || crate::vault_unlock::is_vault_password_command(command)
}

// ---------------------------------------------------------------- parsing

/// A typed value checked for its kind: what is sealed (the plain value, or
/// the typed payload's canonical JSON), wiped when dropped, and what is
/// noted beside it.
pub(crate) struct Parsed {
    pub value: Zeroizing<String>,
    pub typed: Typed,
}

/// A number or its digits as text (`12` or `"12"`), for an expiry.
#[derive(Deserialize)]
#[serde(untagged)]
enum Num {
    N(u32),
    T(String),
}

impl Num {
    fn value(&self) -> Option<u32> {
        match self {
            Num::N(n) => Some(*n),
            Num::T(text) => text.trim().parse().ok(),
        }
    }
}

#[derive(Deserialize, Default)]
struct CardIn {
    #[serde(default)]
    cardholder: String,
    #[serde(default)]
    number: String,
    #[serde(default)]
    exp_month: Option<Num>,
    #[serde(default)]
    exp_year: Option<Num>,
    #[serde(default)]
    cvv: String,
    #[serde(default)]
    billing_name: String,
    #[serde(default)]
    billing_address: String,
    #[serde(default)]
    billing_email: String,
    #[serde(default)]
    notes: String,
}

impl Drop for CardIn {
    fn drop(&mut self) {
        self.cardholder.zeroize();
        self.number.zeroize();
        self.cvv.zeroize();
        self.billing_name.zeroize();
        self.billing_address.zeroize();
        self.billing_email.zeroize();
        self.notes.zeroize();
    }
}

/// A card as it is sealed: checked, its number digits alone.
#[derive(Serialize)]
struct CardOut<'a> {
    v: u8,
    kind: &'a str,
    cardholder: &'a str,
    number: &'a str,
    exp_month: u32,
    exp_year: u32,
    cvv: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    billing_name: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    billing_address: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    billing_email: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    notes: &'a str,
}

/// A card read from its payload, checked: its canonical form and its
/// safe metadata.
fn card(raw: &str) -> Result<(Zeroizing<String>, Value), String> {
    let card: CardIn = serde_json::from_str(raw).map_err(|_| "a card is a JSON object: {cardholder, number, exp_month, exp_year, cvv}".to_owned())?;
    let digits = Zeroizing::new(card.number.chars().filter(|c| !matches!(c, ' ' | '-')).collect::<String>());
    if !v::card_number_ok(&digits) {
        return Err("the card number is not one: 12 to 19 digits that pass the Luhn check".into());
    }
    let month = card.exp_month.as_ref().and_then(Num::value).unwrap_or(0);
    let year = card.exp_year.as_ref().and_then(Num::value).map(|y| if y < 100 { 2000 + y } else { y }).unwrap_or(0);
    if !v::expiry_ok(month, year) {
        return Err("the expiry is not one: `exp_month` 1 to 12 and `exp_year` 2000 to 2099".into());
    }
    let cvv = Zeroizing::new(card.cvv.trim().to_owned());
    if !v::cvv_ok(&cvv) {
        return Err("the security code is 3 or 4 digits".into());
    }
    let cardholder = card.cardholder.trim();
    if cardholder.chars().count() > 120 || cardholder.chars().any(char::is_control) {
        return Err("the cardholder's name is at most 120 characters on one line".into());
    }
    let out = CardOut {
        v: 1,
        kind: "card",
        cardholder,
        number: &digits,
        exp_month: month,
        exp_year: year,
        cvv: &cvv,
        billing_name: card.billing_name.trim(),
        billing_address: card.billing_address.trim(),
        billing_email: card.billing_email.trim(),
        notes: card.notes.trim(),
    };
    let sealed = Zeroizing::new(serde_json::to_string(&out).map_err(|err| err.to_string())?);
    let meta = v::CardMeta { brand: v::card_brand(&digits).to_owned(), last4: digits[digits.len() - 4..].to_owned(), exp_month: month, exp_year: year, cardholder: cardholder.to_owned() };
    Ok((sealed, serde_json::to_value(meta).map_err(|err| err.to_string())?))
}

/// A login as it is given or sealed: v1 (`url`) or v2 (`urls`, `totp_uri`,
/// `notes`, VS-1). Wiped when dropped.
#[derive(Deserialize, Default)]
pub(crate) struct PasswordIn {
    #[serde(default)]
    pub(crate) username: String,
    #[serde(default)]
    pub(crate) password: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    pub(crate) urls: Vec<String>,
    #[serde(default)]
    pub(crate) totp_uri: String,
    #[serde(default)]
    pub(crate) notes: String,
}

impl Drop for PasswordIn {
    fn drop(&mut self) {
        self.password.zeroize();
        self.username.zeroize();
        self.totp_uri.zeroize();
        self.notes.zeroize();
    }
}

impl PasswordIn {
    /// Its urls, a v1 login's one `url` among them.
    pub(crate) fn all_urls(&self) -> Vec<String> {
        let mut urls: Vec<String> = Vec::new();
        for url in std::iter::once(&self.url).chain(&self.urls).map(|url| url.trim()).filter(|url| !url.is_empty()) {
            if !urls.iter().any(|kept| kept == url) {
                urls.push(url.to_owned());
            }
        }
        urls
    }
}

/// A login as it is sealed (v2), borrowed: no copy of it is left behind.
#[derive(Serialize)]
struct PasswordOut<'a> {
    v: u8,
    kind: &'a str,
    username: &'a str,
    password: &'a str,
    #[serde(skip_serializing_if = "<[String]>::is_empty")]
    urls: &'a [String],
    #[serde(skip_serializing_if = "str::is_empty")]
    totp_uri: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    notes: &'a str,
}

/// The most urls one login keeps.
pub(crate) const LOGIN_URLS_MOST: usize = 32;
/// A login's notes at most, in bytes.
pub(crate) const LOGIN_NOTES_MOST: usize = 16 * 1024;

/// A TOTP key as it is sealed, borrowed.
#[derive(Serialize)]
struct TotpOut<'a> {
    v: u8,
    kind: &'a str,
    secret: &'a str,
    issuer: &'a str,
    account: &'a str,
    digits: u32,
    period: u64,
    algorithm: &'a str,
}

/// A custom secret as it is sealed, borrowed.
#[derive(Serialize)]
struct CustomOut<'a> {
    v: u8,
    kind: &'a str,
    fields: &'a std::collections::BTreeMap<String, String>,
}

/// A login read from its payload (v1 `{username, password, url}` or v2
/// `{username, password, urls, totp_uri, notes}`), checked: sealed as v2,
/// with its safe metadata (`username`, `urls`, `domains`, `has_totp`).
fn password(raw: &str) -> Result<(Zeroizing<String>, Value), String> {
    let given: PasswordIn = serde_json::from_str(raw).map_err(|_| "a password is a JSON object: {username, password, urls, totp_uri, notes}".to_owned())?;
    login_checked(&given, false)
}

/// A login checked and sealed as v2. `lenient` (a synced item) leaves out
/// a url that is no `http(s)` one rather than refuse it.
pub(crate) fn login_checked(given: &PasswordIn, lenient: bool) -> Result<(Zeroizing<String>, Value), String> {
    if given.password.is_empty() {
        return Err("the password is empty".into());
    }
    let username = given.username.trim();
    if username.chars().count() > 200 || username.chars().any(char::is_control) {
        return Err("a username is at most 200 characters on one line".into());
    }
    let mut urls: Vec<String> = Vec::new();
    for url in given.all_urls() {
        if url.chars().count() > 2048 || url.chars().any(char::is_control) {
            if lenient {
                continue;
            }
            return Err("a url is at most 2048 characters on one line".into());
        }
        match pill_vault_sync::normalize_url(&url) {
            Some(normal) if !urls.contains(&normal) => urls.push(normal),
            Some(_) => {}
            None if lenient => {}
            None => return Err(format!("`{}` is no http(s) address", url.chars().take(80).collect::<String>())),
        }
    }
    if urls.len() > LOGIN_URLS_MOST {
        if !lenient {
            return Err(format!("a login keeps at most {LOGIN_URLS_MOST} urls"));
        }
        urls.truncate(LOGIN_URLS_MOST);
    }
    let totp_uri = given.totp_uri.trim();
    if !totp_uri.is_empty() {
        // Read as a TOTP key is, so a login's code is one; never kept apart.
        totp(totp_uri).map_err(|why| format!("the login's TOTP key: {why}"))?;
    }
    // A synced login's long notes are cut (never the whole login skipped);
    // one typed in is refused.
    let mut notes = Zeroizing::new(given.notes.clone());
    if notes.len() > LOGIN_NOTES_MOST {
        if !lenient {
            return Err("a login's notes are at most 16 KiB".into());
        }
        let mut at = LOGIN_NOTES_MOST;
        while !notes.is_char_boundary(at) {
            at -= 1;
        }
        let mut cut = Zeroizing::new(notes[..at].to_owned());
        std::mem::swap(&mut notes, &mut cut);
    }
    let out = PasswordOut { v: 2, kind: "password", username, password: &given.password, urls: &urls, totp_uri, notes: &notes };
    let sealed = Zeroizing::new(serde_json::to_string(&out).map_err(|err| err.to_string())?);
    let meta = v::LoginMeta { username: username.to_owned(), url: urls.first().cloned().unwrap_or_default(), domains: pill_vault_sync::domain::domains_of(&urls), urls, has_totp: !totp_uri.is_empty() };
    Ok((sealed, serde_json::to_value(meta).map_err(|err| err.to_string())?))
}

/// One field of a sealed login (v1 or v2), wiped when dropped: its
/// username or password, or its TOTP key's code now.
pub(crate) fn login_field(sealed: &str, field: v::LoginField, now_ms: i64) -> Result<Zeroizing<String>, String> {
    let login: PasswordIn = serde_json::from_str(sealed).map_err(|_| "the kept secret is no login".to_owned())?;
    match field {
        v::LoginField::Username if !login.username.is_empty() => Ok(Zeroizing::new(login.username.clone())),
        v::LoginField::Username => Err("the login keeps no username".into()),
        v::LoginField::Password => Ok(Zeroizing::new(login.password.clone())),
        v::LoginField::Totp => login_totp_code(&login, now_ms).map(|(code, _)| Zeroizing::new(code)),
        v::LoginField::Unknown => Err("no such field of a login".into()),
    }
}

/// The code a login's TOTP key gives at `now_ms`, and for how many seconds
/// more: computed here, never the seed.
fn login_totp_code(login: &PasswordIn, now_ms: i64) -> Result<(String, u64), String> {
    if login.totp_uri.trim().is_empty() {
        return Err("the login keeps no TOTP key".into());
    }
    let (sealed, _) = totp(login.totp_uri.trim()).map_err(|_| "the login's TOTP key is no TOTP key".to_owned())?;
    totp_code(&sealed, now_ms)
}

/// The code a sealed login's TOTP key gives at `now_ms`.
pub(crate) fn password_totp_code(sealed: &str, now_ms: i64) -> Result<(String, u64), String> {
    let login: PasswordIn = serde_json::from_str(sealed).map_err(|_| "the kept secret is no login".to_owned())?;
    login_totp_code(&login, now_ms)
}

/// The hash a TOTP code is made with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Algo {
    Sha1,
    Sha256,
    Sha512,
}

impl Algo {
    fn parse(text: &str) -> Option<Algo> {
        match text.trim().to_ascii_uppercase().replace('-', "").as_str() {
            "" | "SHA1" => Some(Algo::Sha1),
            "SHA256" => Some(Algo::Sha256),
            "SHA512" => Some(Algo::Sha512),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Algo::Sha1 => "SHA1",
            Algo::Sha256 => "SHA256",
            Algo::Sha512 => "SHA512",
        }
    }
}

/// A TOTP key as it is sealed.
#[derive(Deserialize, Default)]
struct TotpIn {
    #[serde(default)]
    secret: String,
    #[serde(default)]
    issuer: String,
    #[serde(default)]
    account: String,
    #[serde(default)]
    digits: Option<u32>,
    #[serde(default)]
    period: Option<u64>,
    #[serde(default)]
    algorithm: String,
}

impl Drop for TotpIn {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

/// RFC 4648 base32, any case, spaces, dashes and padding left out.
pub(crate) fn base32(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(Vec::with_capacity(text.len() * 5 / 8));
    let (mut buffer, mut bits) = (0u64, 0u32);
    for c in text.chars().filter(|c| !matches!(c, ' ' | '-' | '=')) {
        let value = match c.to_ascii_uppercase() {
            c @ 'A'..='Z' => c as u64 - 'A' as u64,
            c @ '2'..='7' => c as u64 - '2' as u64 + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    buffer.zeroize();
    Some(out)
}

/// `%XX` read back, `+` as itself.
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(byte) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A TOTP key read from a payload: an `otpauth://totp/...` URI, a bare
/// base32 key, or the typed JSON object.
fn totp(raw: &str) -> Result<(Zeroizing<String>, Value), String> {
    let trimmed = raw.trim();
    let mut given: TotpIn = if trimmed.starts_with('{') {
        serde_json::from_str(trimmed).map_err(|_| "a TOTP key is a JSON object: {secret, issuer, account, digits, period, algorithm}".to_owned())?
    } else {
        let mut bare = TotpIn::default();
        bare.secret = trimmed.to_owned();
        bare
    };
    if given.secret.trim().to_ascii_lowercase().starts_with("otpauth://") {
        let uri = Zeroizing::new(std::mem::take(&mut given.secret));
        let rest = uri.trim().get("otpauth://".len()..).unwrap_or_default();
        let (kind_label, query) = rest.split_once('?').unwrap_or((rest, ""));
        let (kind, label) = kind_label.split_once('/').unwrap_or((kind_label, ""));
        if !kind.eq_ignore_ascii_case("totp") {
            return Err("only a time-based (`totp`) key is kept".into());
        }
        let label = percent_decoded(label);
        match label.split_once(':') {
            Some((issuer, account)) => {
                given.issuer = issuer.trim().to_owned();
                given.account = account.trim().to_owned();
            }
            None => given.account = label.trim().to_owned(),
        }
        for pair in query.split('&') {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            match key {
                "secret" => given.secret = percent_decoded(value),
                "issuer" => given.issuer = percent_decoded(value).trim().to_owned(),
                "digits" => given.digits = value.parse().ok(),
                "period" => given.period = value.parse().ok(),
                "algorithm" => given.algorithm = value.to_owned(),
                _ => {}
            }
        }
    }
    let seed = base32(&given.secret).ok_or("a TOTP key is base32 (`A`-`Z`, `2`-`7`)")?;
    if seed.len() < 10 {
        return Err("a TOTP key is at least 16 base32 characters (80 bits)".into());
    }
    let digits = given.digits.unwrap_or(6);
    let period = given.period.unwrap_or(30);
    if !(6..=8).contains(&digits) || !(15..=120).contains(&period) {
        return Err("a TOTP code is 6 to 8 digits, every 15 to 120 seconds".into());
    }
    let algo = Algo::parse(&given.algorithm).ok_or("a TOTP algorithm is SHA1, SHA256 or SHA512")?;
    let (issuer, account) = (given.issuer.trim(), given.account.trim());
    if issuer.chars().count() > 120 || account.chars().count() > 200 || issuer.chars().chain(account.chars()).any(char::is_control) {
        return Err("an issuer is at most 120 characters and an account 200".into());
    }
    let secret: String = given.secret.chars().filter(|c| !matches!(c, ' ' | '-' | '=')).collect::<String>().to_ascii_uppercase();
    let secret = Zeroizing::new(secret);
    let out = TotpOut { v: 1, kind: "totp", secret: &secret, issuer, account, digits, period, algorithm: algo.as_str() };
    let sealed = Zeroizing::new(serde_json::to_string(&out).map_err(|err| err.to_string())?);
    Ok((sealed, json!({ "issuer": issuer, "account": account, "digits": digits, "period": period })))
}

#[derive(Deserialize, Default)]
struct CustomIn {
    #[serde(default)]
    fields: std::collections::BTreeMap<String, String>,
}

impl Drop for CustomIn {
    fn drop(&mut self) {
        for value in self.fields.values_mut() {
            value.zeroize();
        }
    }
}

fn custom(raw: &str, spec: &[SecretFieldSpec]) -> Result<(Zeroizing<String>, Value), String> {
    let given: CustomIn = serde_json::from_str(raw).map_err(|_| "a custom secret is a JSON object: {fields: {<key>: <value>}}".to_owned())?;
    if given.fields.is_empty() || given.fields.len() > v::SECRET_FIELDS_MOST {
        return Err(format!("a custom secret has 1 to {} fields", v::SECRET_FIELDS_MOST));
    }
    for key in given.fields.keys() {
        if !v::field_key_ok(key) {
            return Err("a field's key is `[a-z0-9_.-]`, at most 64 bytes".into());
        }
        if !spec.is_empty() && !spec.iter().any(|field| &field.key == key) {
            return Err(format!("`{key}` is no field this secret asks for"));
        }
    }
    for field in spec.iter().filter(|field| field.required) {
        if given.fields.get(&field.key).is_none_or(|value| value.trim().is_empty()) {
            return Err(format!("`{}` is required", field.label));
        }
    }
    let keys: Vec<&String> = given.fields.keys().collect();
    let out = CustomOut { v: 1, kind: "custom", fields: &given.fields };
    let sealed = Zeroizing::new(serde_json::to_string(&out).map_err(|err| err.to_string())?);
    Ok((sealed, json!({ "field_keys": keys })))
}

/// A value given for a secret of `kind`, checked: the plain value for
/// `generic` and `api_key` (one line trimmed, several kept as given), the
/// typed payload's canonical JSON for the others. `label` and `spec` (a
/// custom secret's fields) go with it. Never says the value back in a
/// refusal.
pub(crate) fn parse(kind: SecretKind, raw: &str, label: Option<&str>, spec: &[SecretFieldSpec]) -> Result<Parsed, String> {
    if raw.len() > SECRET_VALUE_MOST {
        return Err(format!("a secret is at most {} KiB", SECRET_VALUE_MOST / 1024));
    }
    if raw.trim().is_empty() {
        return Err("the secret is empty".into());
    }
    let label = match label.map(str::trim).filter(|l| !l.is_empty()) {
        Some(label) if !v::label_ok(label) => return Err(format!("a label is at most {} characters on one line", v::SECRET_LABEL_MOST)),
        label => label.map(str::to_owned),
    };
    let (value, meta) = match kind {
        SecretKind::Generic | SecretKind::ApiKey => {
            let value = if raw.trim().contains('\n') { raw.to_owned() } else { raw.trim().to_owned() };
            (Zeroizing::new(value), None)
        }
        SecretKind::Card => card(raw).map(|(value, meta)| (value, Some(meta)))?,
        SecretKind::Password => password(raw).map(|(value, meta)| (value, Some(meta)))?,
        SecretKind::Totp => totp(raw).map(|(value, meta)| (value, Some(meta)))?,
        SecretKind::Custom => custom(raw, spec).map(|(value, meta)| (value, Some(meta)))?,
    };
    Ok(Parsed { value, typed: Typed { kind, label, meta } })
}

// ------------------------------------------------------------------ TOTP

fn hmac<D: Digest>(key: &[u8], message: &[u8], block: usize) -> Zeroizing<Vec<u8>> {
    let mut padded = Zeroizing::new(if key.len() > block { D::digest(key).to_vec() } else { key.to_vec() });
    padded.resize(block, 0);
    let mut inner = D::new();
    inner.update(padded.iter().map(|b| b ^ 0x36).collect::<Vec<u8>>());
    inner.update(message);
    let inner = inner.finalize();
    let mut outer = D::new();
    outer.update(padded.iter().map(|b| b ^ 0x5c).collect::<Vec<u8>>());
    outer.update(inner);
    Zeroizing::new(outer.finalize().to_vec())
}

/// The RFC 6238 code of `seed` at `unix` seconds: `digits` long, the
/// counter stepping every `period` seconds.
pub(crate) fn totp_at(seed: &[u8], unix: u64, period: u64, digits: u32, algo: Algo) -> String {
    let counter = (unix / period.max(1)).to_be_bytes();
    let mac = match algo {
        Algo::Sha1 => hmac::<sha1::Sha1>(seed, &counter, 64),
        Algo::Sha256 => hmac::<sha2::Sha256>(seed, &counter, 64),
        Algo::Sha512 => hmac::<sha2::Sha512>(seed, &counter, 128),
    };
    let offset = (mac[mac.len() - 1] & 0x0f) as usize;
    let binary = (u32::from(mac[offset] & 0x7f) << 24) | (u32::from(mac[offset + 1]) << 16) | (u32::from(mac[offset + 2]) << 8) | u32::from(mac[offset + 3]);
    let code = binary % 10u32.pow(digits);
    format!("{code:0width$}", width = digits as usize)
}

/// The code a sealed TOTP key gives at `now_ms`, and for how many seconds
/// more it is good.
pub(crate) fn totp_code(sealed: &str, now_ms: i64) -> Result<(String, u64), String> {
    let given: TotpIn = serde_json::from_str(sealed).map_err(|_| "the kept key is no TOTP key".to_owned())?;
    let seed = base32(&given.secret).ok_or("the kept key is no TOTP key")?;
    let period = given.period.unwrap_or(30).clamp(1, 120);
    let unix = (now_ms.max(0) / 1000) as u64;
    let code = totp_at(&seed, unix, period, given.digits.unwrap_or(6).clamp(6, 8), Algo::parse(&given.algorithm).unwrap_or(Algo::Sha1));
    Ok((code, period - unix % period))
}

/// One field of a sealed card, wiped when dropped.
pub(crate) fn card_field(sealed: &str, field: CardField) -> Result<Zeroizing<String>, String> {
    let card: CardIn = serde_json::from_str(sealed).map_err(|_| "the kept secret is no card".to_owned())?;
    let month = card.exp_month.as_ref().and_then(Num::value).unwrap_or(0);
    let year = card.exp_year.as_ref().and_then(Num::value).unwrap_or(0);
    Ok(Zeroizing::new(match field {
        CardField::Cardholder => card.cardholder.clone(),
        CardField::CardNumber => card.number.clone(),
        CardField::CardExpiry => format!("{month:02}/{:02}", year % 100),
        CardField::CardExpMonth => format!("{month:02}"),
        CardField::CardExpYear => format!("{year}"),
        CardField::CardCvv => card.cvv.clone(),
        CardField::Unknown => return Err("no such field of a card".into()),
    }))
}

/// `workspace` or `project:<id>`, as a secret's owner is said.
fn owner_of(said: Option<&str>) -> Result<SecretOwner, String> {
    match said.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("workspace") => Ok(SecretOwner::Workspace),
        Some(text) => text
            .strip_prefix("project:")
            .and_then(|id| ProjectId::parse(id).ok())
            .map(SecretOwner::Project)
            .ok_or_else(|| "`owner` is `workspace` or `project:<id>`".to_owned()),
    }
}

/// A name a vault secret may be kept under, by the member or a form: a
/// name, none of the hub's own.
pub(crate) fn name_checked(keys: &Keys, name: &str) -> Result<String, Rejected> {
    let name = name.trim();
    if !secret_name_ok(name) {
        return Err(Rejected::invalid(format!("a secret is kept under a name with no spaces or line breaks, at most {} characters", pill_proto::ask::SECRET_NAME_MOST)));
    }
    if secret_name_reserved(name) || crate::way_in::hub_keeps_name(keys, name) {
        return Err(Rejected::invalid(format!("`{name}` is a name the hub keeps for itself")));
    }
    // A synced manager's namespace (`apw/`, `1p/`...) is its sources' alone
    // (VS-1): a name kept by hand never collides with a synced item. One
    // kept already with no source any more (its source let go with
    // `keep_items`) is the owner's own, written over as any (VS-1R).
    let detached = keys.secret_kept(name) && keys.provenance(name).is_none_or(|prov| prov.source_id.is_empty());
    if v::synced_name(name) && !detached {
        return Err(Rejected::invalid(format!("`{name}` is in a password manager's namespace: its items are kept by their source's sync")));
    }
    Ok(name.to_owned())
}

/// What `secret.save` and a form answer with, never a value.
pub(crate) fn kept_output(name: &str, version: u64, typed: &Typed) -> Output {
    Output::SecretKept { name: name.to_owned(), version, secret_kind: typed.kind, label: typed.label.clone(), meta: typed.meta.clone() }
}

/// The owner's local import (`pill-hub vault-import`): one typed secret
/// read from `input` (standard input: never an argument, never echoed),
/// sent to the hub as `secret.save` over its local socket as the owner.
/// What it prints is the hub's answer: the name and safe metadata alone.
/// The whole socket request line, wiped when dropped.
pub fn import_request(caller: &Value, name: &str, kind: &str, label: Option<&str>, owner: Option<&str>, replace: bool, mut input: impl Read) -> Result<Zeroizing<String>, String> {
    let kind = SecretKind::parse(kind).ok_or("--kind is one of generic, api_key, password, totp, card, custom")?;
    let mut raw = Zeroizing::new(String::new());
    input.read_to_string(&mut raw).map_err(|err| format!("standard input: {err}"))?;
    if raw.trim().is_empty() {
        return Err("nothing came on standard input: the secret is read from there".into());
    }
    // Checked here first, so a payload that would be refused never leaves
    // this process; the hub checks it again.
    let parsed = parse(kind, raw.trim_end_matches(['\n', '\r']), label, &[]).map_err(|why| format!("refused: {why}"))?;
    #[derive(Serialize)]
    struct Args<'a> {
        name: &'a str,
        kind: &'a str,
        replace: bool,
        value: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        owner: Option<&'a str>,
    }
    #[derive(Serialize)]
    struct Request<'a> {
        r#do: &'a str,
        r#as: &'a Value,
        name: &'a str,
        args: Args<'a>,
    }
    let request = Request { r#do: "command", r#as: caller, name: "secret.save", args: Args { name, kind: kind.as_str(), replace, value: &parsed.value, label, owner } };
    // Written once, from what is borrowed: no copy of the value is left.
    Ok(Zeroizing::new(serde_json::to_string(&request).map_err(|err| err.to_string())?))
}

// --------------------------------------------------------------- the hub

/// A thread's row and whether it is the owner's assistant.
struct VaultCaller {
    thread: Option<Thread>,
    assistant: bool,
}

/// How long after an approved spend's first fill its other fields may be
/// filled (a checkout form's number, expiry, code and holder).
pub(crate) const SPEND_CHECKOUT_MS: i64 = 5 * 60 * 1000;
/// The most fills one approved spend allows, retries of a form included.
pub(crate) const SPEND_FILLS_MOST: u32 = 10;
/// The most intake links a thread (or the member) may have open at once.
pub(crate) const INTAKE_OPEN_MOST: usize = 20;

/// How long an approval given before the ledger was kept holds, when it
/// names no lapse of its own ([`ApprovedUses::vouches_for`]).
const UNRECORDED_WINDOW_MS: i64 = 30 * 60 * 1000;

/// The approvals [`ApprovedUses`] counts, as `keys.db` names them: a card's
/// spend, by its ask and part, and an ask naming a login, whole.
const SPEND_USE: &str = "spend";
const LOGIN_USE: &str = "login";

/// What approved asks have been used for on this hub
/// ([`WayIn::approved_uses`]): kept in its `keys.db`, so an approval used
/// before a restart is as used after it, and let go only once it has lapsed.
/// What cannot be read or written there is refused.
pub(crate) struct ApprovedUses {
    keys: std::sync::Arc<Keys>,
    /// Since when they are kept there.
    since: i64,
}

impl ApprovedUses {
    pub(crate) fn open(keys: std::sync::Arc<Keys>, now: i64) -> Result<ApprovedUses, String> {
        let since = keys.approved_uses_since(now)?;
        Ok(ApprovedUses { keys, since })
    }

    /// Whether the yes to `part` may still be used, as far as what was kept
    /// of its uses goes. A hub from before they were kept forgot them as it
    /// stopped, so a yes given to it holds the thirty minutes it was given
    /// for, never four hours: one used and lapsed there is not good again
    /// here. A spend's own lapse is as it was.
    fn vouches_for(&self, part: &pill_proto::Part, now: i64) -> bool {
        let own_lapse = matches!(&part.spec, pill_proto::PartSpec::Spend { expires_at: Some(_), .. });
        part.answer.as_ref().is_some_and(|answer| answer.at >= self.since || own_lapse || now < answer.at.saturating_add(UNRECORDED_WINDOW_MS))
    }

    /// Counts one fill against an approved spend part: refused past its own
    /// checkout window or fill count, whatever the ask's other parts have
    /// left, and in another tab than the one it is pinned to. It pins none
    /// itself: the machine may yet turn out to fill nothing. One that names
    /// no `place` is refused further on: it is not counted, and begins
    /// nothing. `expires_at`: the spend's own lapse, when it names one.
    fn spend_fill_counted(&self, ask: &AskId, part: &str, place: Option<&Place>, expires_at: Option<i64>, now: i64) -> Result<(), String> {
        self.keys.approved_use(SPEND_USE, ask.as_str(), part, Some(now), |kept| {
            if kept.as_ref().is_some_and(|kept| used_up(kept, now)) {
                return Err(spend_filled_already());
            }
            let Some(place) = place else { return Ok(None) };
            if kept.as_ref().and_then(|kept| kept.place.as_ref()).is_some_and(|pinned| pinned != place) {
                return Err(SPEND_ELSEWHERE.into());
            }
            Ok(Some(used_once_more(kept, expires_at, now)))
        })
    }

    /// Pins an approved spend part, counted already
    /// ([`ApprovedUses::spend_fill_counted`]), to the tab it is about to
    /// fill, so one yes pays for one checkout whichever threads fill it:
    /// refused where another tab was first, in one step, so of two at once
    /// one has it. Called last, when all else a fill needs is there.
    fn spend_pinned(&self, ask: &AskId, part: &str, place: &Place) -> Result<(), String> {
        self.keys.approved_use(SPEND_USE, ask.as_str(), part, None, |kept| {
            // Let go since it was counted: past its lapse.
            let mut kept = kept.ok_or_else(spend_filled_already)?;
            if kept.place.get_or_insert_with(|| place.clone()) != place {
                return Err(SPEND_ELSEWHERE.into());
            }
            Ok(Some(kept))
        })
    }

    /// Counts one use of a login on an approved ask: refused past its window
    /// ([`SPEND_CHECKOUT_MS`] from the first) or its count
    /// ([`SPEND_FILLS_MOST`]).
    fn login_use_counted(&self, ask: &AskId, now: i64) -> Result<(), String> {
        self.keys.approved_use(LOGIN_USE, ask.as_str(), "", Some(now), |kept| {
            if kept.as_ref().is_some_and(|kept| used_up(kept, now)) {
                return Err(format!("this ask's login was used already: within {} minutes of the first use, at most {} times; raise a new ask", SPEND_CHECKOUT_MS / 60_000, SPEND_FILLS_MOST));
            }
            Ok(Some(used_once_more(kept, None, now)))
        })
    }
}

/// Whether an approval has no use left: past its window from the first, or
/// its count.
fn used_up(kept: &ApprovedUse, now: i64) -> bool {
    now.saturating_sub(kept.first_at) > SPEND_CHECKOUT_MS || kept.count >= SPEND_FILLS_MOST
}

/// An approval used now, for the first time or again: kept past its lapse,
/// four hours from its yes or its own `expires_at`.
fn used_once_more(kept: Option<ApprovedUse>, expires_at: Option<i64>, now: i64) -> ApprovedUse {
    let retain_until = now.saturating_add(SPEND_FILL_WINDOW_MS).max(expires_at.unwrap_or(0));
    match kept {
        Some(kept) => ApprovedUse { count: kept.count + 1, retain_until: retain_until.max(kept.retain_until), ..kept },
        None => ApprovedUse { first_at: now, count: 1, place: None, retain_until },
    }
}

/// Why a spend's fill in another tab than its first is refused.
const SPEND_ELSEWHERE: &str = "this spend's card is pinned to the one tab it was first filled in; another checkout needs a spend of its own";

fn spend_filled_already() -> String {
    format!("this spend's card was filled already: its fields are filled within {} minutes of the first, at most {} times; raise a new spend", SPEND_CHECKOUT_MS / 60_000, SPEND_FILLS_MOST)
}

/// Whether two currency codes are the same, case aside.
fn same_currency(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// The secret form's own origin the owner set (`PILL_LINK_SECRETS_URL`),
/// when it is one a fragment may go to: `https://`, or this machine's own
/// for tests.
fn secrets_url() -> Option<String> {
    let url = std::env::var("PILL_LINK_SECRETS_URL").ok()?.trim().to_owned();
    let local = ["http://127.0.0.1", "http://localhost", "http://[::1]"].iter().any(|base| url.strip_prefix(base).is_some_and(|rest| rest.is_empty() || rest.starts_with(':') || rest.starts_with('/')));
    if url.starts_with("https://") || local {
        Some(url)
    } else {
        if !url.is_empty() {
            eprintln!("pill-hub: PILL_LINK_SECRETS_URL is not an https:// address: left out of secret links");
        }
        None
    }
}

/// An approved spend's terms, for a fill.
#[derive(Debug, PartialEq)]
pub(crate) struct SpendApproval {
    pub amount: Option<i64>,
    pub currency: String,
    pub by: pill_proto::MemberId,
    /// The spend's own lapse, when it names one.
    pub expires_at: Option<i64>,
}

impl SpendApproval {
    /// Whether what `fill` says it pays is within these terms: an amount
    /// above zero, at most the approved one and in its currency; a currency
    /// given alone, the approved one. Neither given: nothing to hold it to.
    fn allows(&self, fill: &v::SecretCardFill) -> bool {
        let same = fill.currency.as_deref().map(|given| same_currency(given, &self.currency));
        match fill.amount_minor {
            Some(asked) => asked > 0 && self.amount.is_some_and(|approved| asked <= approved) && same == Some(true),
            None => same != Some(false),
        }
    }
}

/// The part of an ask a fill is held to and counted against, from its
/// `approved` spends of the card (at least one). One alone is it, when the
/// fill is within its terms. Of several, only the one the fill's amount and
/// currency single out: never guessed between, and never chosen by how many
/// fills each has left, so a spent part never spills into another's.
fn spend_part_for<'a>(approved: &'a [(&'a str, SpendApproval)], fill: &v::SecretCardFill) -> Result<&'a str, Rejected> {
    if let [(part, approval)] = approved {
        if !approval.allows(fill) {
            return Err(Rejected::not_allowed(format!("the spend approved {} {}: a fill names that currency and at most that amount", approval.amount.unwrap_or_default(), approval.currency)));
        }
        return Ok(part);
    }
    let named = |parts: &[&(&str, SpendApproval)]| {
        let each = parts.iter().map(|(part, its)| match its.amount {
            Some(amount) => format!("`{part}` ({amount} {})", its.currency),
            None => format!("`{part}` (no amount, {})", its.currency),
        });
        each.collect::<Vec<_>>().join(", ")
    };
    let fits: Vec<_> = approved.iter().filter(|(_, approval)| approval.allows(fill)).collect();
    match fits.as_slice() {
        [(part, _)] => Ok(part),
        [] => Err(Rejected::not_allowed(format!(
            "no approved spend part of this ask allows that amount and currency: a fill names a part's currency and at most its amount, of {}",
            named(&approved.iter().collect::<Vec<_>>())
        ))),
        several => Err(Rejected::not_allowed(format!("more than one approved spend part of this ask fits: pass `part`, one of {}", named(several)))),
    }
}

/// Whether every thread of the project `row` is in may pay with its spends,
/// by naming it: it was raised by a thread of that very project, archived
/// since or not, or outside any thread. An ask about an item is in the
/// item's project, and moves with it while it is open: in another project
/// than its asker's, its spends are its asker's alone.
pub(crate) fn spends_shared(store: &pill_record::SqliteStore, row: &pill_proto::Ask) -> Result<bool, pill_record::StoreError> {
    if row.project.is_none() {
        return Ok(false);
    }
    Ok(match &row.thread {
        Some(asker) => store.find::<Thread>(asker.as_str())?.is_some_and(|asker| asker.project == row.project),
        None => true,
    })
}

/// Whether the owner's yes to `part` was given for `project`'s threads, and
/// its ask `row` is in that project still: where the ask and its asker were
/// as he said it, wherever either went since. A yes that does not say (one
/// from before that was kept) is its asker's alone: where they are now tells
/// nothing of where they were.
fn spend_approved_for(row: &pill_proto::Ask, part: &pill_proto::Part, project: Option<&ProjectId>) -> bool {
    let approved = part.answer.as_ref().and_then(|answer| answer.approved_for.as_ref()).and_then(pill_proto::KeptFor::project);
    approved.is_some_and(|approved| Some(approved) == project && Some(approved) == row.project.as_ref())
}

/// What the ask a fill names is to the thread that names it.
enum NamedAsk {
    /// One whose spends it may pay with: its own, or its project's.
    Ours(Box<pill_proto::Ask>),
    /// One it sees, of another thread, both outside projects.
    AnotherHomes,
    /// None it is told of: not there, withdrawn, another project's, or not
    /// seen by it.
    Unknown,
}

/// Whether `thread` may use what a `vault_unlock` part of `row` opened: its
/// asker alone, or, raised outside a thread, any thread of its project.
fn unlock_is_for(row: &pill_proto::Ask, thread: &Thread) -> bool {
    match &row.thread {
        Some(asker) => *asker == thread.id,
        None => row.project.is_some() && row.project == thread.project,
    }
}

/// The parts of `row` asked now that a fill's `part` names: every one where
/// it names none. An ask keeps its part ids as raised, spaces around them
/// too: the very id named is that part alone, asked now or not, never one
/// that differs by its spaces; only when none is, spaces are set aside. A
/// part no longer asked (what it hung on was answered another way) is never
/// one, whatever answer it holds.
fn parts_named<'a>(row: &'a pill_proto::Ask, named: Option<&str>) -> Result<Vec<&'a pill_proto::Part>, Rejected> {
    if named.is_some_and(|named| named.trim().is_empty()) {
        return Err(Rejected::invalid("`part` must name a part id of `ask`"));
    }
    let exact = named.is_some_and(|named| row.parts.iter().any(|part| part.id == named));
    let is_named = |id: &str| named.is_none_or(|named| if exact { id == named } else { id.trim() == named.trim() });
    Ok(row.active_parts().into_iter().filter(|part| is_named(&part.id)).collect())
}

/// Whether `part` is a spend naming `card` the owner said yes to with the
/// Vault password (VP-1), not lapsed since: its terms when it is. Whether
/// what that unlocked is still there is its unlock's to say.
fn spend_unlocked(part: &pill_proto::Part, card: &str, now: i64) -> Option<SpendApproval> {
    let (pill_proto::PartSpec::Spend { card: Some(named), expires_at, amount, currency, .. }, Some(answer)) = (&part.spec, &part.answer) else { return None };
    let yes = matches!(answer.value, pill_proto::AnswerValue::Yes) && answer.lapsed.is_none() && answer.through == v::VAULT_UNLOCK_THROUGH;
    if named.trim() != card || !yes || expires_at.is_some_and(|at| at <= now) {
        return None;
    }
    Some(SpendApproval { amount: *amount, currency: currency.clone(), by: answer.by.clone()?, expires_at: *expires_at })
}

/// Whether `part` is a spend naming `card` approved now: a member's `yes`,
/// not lapsed, given by the owner in the app or (only while the card lets
/// his channels approve it) through his assistant, within its own lapse or
/// 4 hours of the yes. Its amount, currency and who said yes when it is. A
/// yes given with the Vault password is its unlock's alone
/// ([`spend_unlocked`]), whose uses are not counted here: the password
/// turned off since, it approves nothing more.
pub(crate) fn spend_approval(part: &pill_proto::Part, card: &str, now: i64, channels_may: bool) -> Option<SpendApproval> {
    let (pill_proto::PartSpec::Spend { card: Some(named), expires_at, amount, currency, .. }, Some(answer)) = (&part.spec, &part.answer) else { return None };
    if named != card || !matches!(answer.value, pill_proto::AnswerValue::Yes) || answer.lapsed.is_some() {
        return None;
    }
    // His assistant's yes counts only while the card lets his channels
    // approve it (the record refuses it otherwise).
    if answer.through == ASSISTANT_THROUGH && !channels_may {
        return None;
    }
    if answer.through == v::VAULT_UNLOCK_THROUGH {
        return None;
    }
    if expires_at.unwrap_or(answer.at + SPEND_FILL_WINDOW_MS) <= now {
        return None;
    }
    Some(SpendApproval { amount: *amount, currency: currency.clone(), by: answer.by.clone()?, expires_at: *expires_at })
}

/// Whether `part` is an `approve` naming `login` (in its `action` or
/// `where`), answered yes in the app (never through a channel), not
/// lapsed, within 4 hours of the yes: who said yes when it is.
pub(crate) fn login_approval(part: &pill_proto::Part, login: &str, now: i64) -> Option<pill_proto::MemberId> {
    let (pill_proto::PartSpec::Approve { action, place, .. }, Some(answer)) = (&part.spec, &part.answer) else { return None };
    let names = |text: &str| text.split(|c: char| c.is_whitespace() || matches!(c, '`' | '"' | '\'' | ',' | '(' | ')' | ':' | ';')).any(|word| word.trim_end_matches(['.', '!', '?']) == login);
    if !(names(action) || names(place)) {
        return None;
    }
    if !matches!(answer.value, pill_proto::AnswerValue::Yes) || answer.lapsed.is_some() || answer.through == ASSISTANT_THROUGH {
        return None;
    }
    if answer.at + SPEND_FILL_WINDOW_MS <= now {
        return None;
    }
    answer.by.clone()
}

/// Whether a synced item is gone upstream, so used no more (fail closed):
/// tombstoned, or kept as a conflict because it was deleted upstream while
/// edited here (VS-1R P2-4; its value and its owed write-back are kept for
/// the owner to settle, never filled or read meanwhile).
pub(crate) fn gone_upstream(prov: &crate::keys::synced::Provenance) -> bool {
    prov.tombstoned() || (prov.sync_state == v::SyncState::Conflict && prov.external_hash.is_none())
}

/// Whether what is kept of a synced item is its metadata alone: its value
/// is its manager's, fetched at each use.
pub(crate) fn is_jit(sealed: &str) -> bool {
    serde_json::from_str::<Value>(sealed).is_ok_and(|mut value| {
        let jit = value["kind"] == json!("jit");
        crate::secret_intake::wipe(&mut value);
        jit
    })
}

/// The https origins a login may be filled on: its urls (a v1 login's one
/// `url` when it keeps no `urls`), each `https://` one's origin, those
/// outside `allow` (when any are named) left out.
pub(crate) fn login_origins(meta: Option<&Value>, allow: &[String]) -> Vec<String> {
    let meta: v::LoginMeta = meta.cloned().and_then(|meta| serde_json::from_value(meta).ok()).unwrap_or_default();
    let urls: Vec<String> = if meta.urls.is_empty() { Some(meta.url.clone()).filter(|url| !url.is_empty()).into_iter().collect() } else { meta.urls };
    let mut origins: Vec<String> = Vec::new();
    for url in &urls {
        let Some(origin) = pill_vault_sync::origin_of(url).filter(|origin| origin.starts_with("https://")) else { continue };
        if !pill_vault_sync::domain::host_within(url, allow) {
            continue;
        }
        if !origins.contains(&origin) {
            origins.push(origin);
        }
    }
    origins
}

impl WayIn {
    /// The vault's commands, answered by the hub before (or instead of)
    /// the record ([`is_vault_command`]).
    pub(crate) async fn vault(&self, mut envelope: Envelope) -> Result<Applied, Rejected> {
        // Password manager sources (VS-1), the owner's alone.
        if crate::vault_sync::is_vault_sync_command(&envelope.command) {
            return self.vault_sync_on_heap(envelope).await;
        }
        // The Vault password's own (VP-1), the owner's alone.
        if crate::vault_unlock::is_vault_password_command(&envelope.command) {
            return self.vault_password_on_heap(envelope).await;
        }
        // What Settings changes, the owner's alone, and, while a Vault
        // password is on, only from a screen it is unlocked on: its token
        // is taken out here, before anything is copied.
        let token = match &mut envelope.command {
            Command::SecretSave(save) => Some(save.settings_token.take()),
            Command::SecretDelete(delete) => Some(delete.settings_token.take()),
            Command::SecretSetPolicy(policy) => Some(policy.settings_token.take()),
            _ => None,
        };
        let mut key = None;
        if let Some(token) = token {
            self.vault_owner_only(&envelope.actor).await?;
            key = self.vault_settings_key(&envelope.actor, token.as_ref())?;
        }
        // A saved value is taken out before anything is copied.
        if let Command::SecretSave(save) = &mut envelope.command {
            let value = save.value.take().map(|key| Zeroizing::new(key.into_inner()));
            let save = v::SecretSave { name: std::mem::take(&mut save.name), kind: save.kind, label: save.label.take(), value: None, owner: save.owner.take(), replace: save.replace, settings_token: None };
            // A synced login changed here (VS-1): owed to its source.
            // Only one a source still syncs: an item kept when its source
            // went (`keep_items`) is the owner's own, saved as any (VS-1R).
            if v::synced_name(&save.name) && self.keys.provenance(save.name.trim()).is_some_and(|prov| !prov.source_id.is_empty()) {
                let value = value.ok_or_else(|| Rejected::invalid("give the secret's `value`"))?;
                return self.vault_synced_save_on_heap(save, value, key).await;
            }
            return self.secret_save(save, value, key.as_deref()).await;
        }
        if let Command::SecretSetPolicy(policy) = &envelope.command {
            self.policy_names_a_card(policy)?;
            return self.apply_now(envelope).await;
        }
        let command = envelope.command.clone();
        match command {
            Command::SecretDelete(delete) => self.secret_delete(envelope, delete).await,
            Command::SecretIntakeLink(link) => self.secret_intake_link(&envelope.actor, link).await,
            Command::SecretTotpCode(code) => self.secret_totp_code(&envelope.actor, code).await,
            Command::SecretCardFill(fill) => self.secret_card_fill(&envelope.actor, fill).await,
            Command::SecretLoginFill(fill) => self.secret_login_fill_on_heap(envelope.actor.clone(), fill).await,
            _ => Err(Rejected::invalid("not a vault command")),
        }
    }

    /// [`WayIn::vault`], built on the heap here rather than in the frame
    /// of `WayIn::apply`, which awaits it.
    pub(crate) fn vault_on_heap(&self, envelope: Envelope) -> crate::deliverables::OnHeap<'_, Result<Applied, Rejected>> {
        Box::pin(self.vault(envelope))
    }

    /// The cards an ask's raise or change names in its `spend` parts,
    /// checked ([`WayIn::check_spend_cards`]) on the heap, built here
    /// rather than in the frame of `WayIn::apply`, which awaits it.
    pub(crate) fn spend_cards_checked<'a>(&'a self, envelope: &'a Envelope) -> crate::deliverables::OnHeap<'a, Result<(), Rejected>> {
        Box::pin(async move {
            match &envelope.command {
                Command::AskRaise(raise) => {
                    self.check_spend_cards(&envelope.actor, &raise.parts).await?;
                    self.check_vault_unlock_parts(&envelope.actor, &raise.parts).await
                }
                Command::AskUpdate(update) => {
                    for parts in [&update.add_parts, &update.replace_parts] {
                        self.check_spend_cards(&envelope.actor, parts).await?;
                        self.check_vault_unlock_parts(&envelope.actor, parts).await?;
                    }
                    Ok(())
                }
                _ => Ok(()),
            }
        })
    }

    /// VS-1's own steps, each built on the heap by a plain function, never
    /// in `vault`'s frame (`engineering/hub-debug-stack-headroom`).
    fn vault_synced_save_on_heap(&self, save: v::SecretSave, value: Zeroizing<String>, key: Option<std::sync::Arc<VaultSecretKey>>) -> crate::deliverables::OnHeap<'_, Result<Applied, Rejected>> {
        Box::pin(async move { self.vault_synced_save(save, value, key.as_deref()).await })
    }

    fn vault_synced_delete_on_heap(&self, name: String) -> crate::deliverables::OnHeap<'_, Option<Result<Output, Rejected>>> {
        Box::pin(async move { self.vault_synced_delete(&name).await })
    }

    fn secret_login_fill_on_heap(&self, actor: Actor, fill: v::SecretLoginFill) -> crate::deliverables::OnHeap<'_, Result<Applied, Rejected>> {
        Box::pin(async move { self.secret_login_fill(&actor, fill).await })
    }

    fn vault_done(&self, output: Output) -> Applied {
        Applied { revision: self.record.revision(), events: Vec::new(), output, replayed: false }
    }

    /// Refused unless `actor` is the workspace's owner.
    pub(crate) async fn vault_owner_only(&self, actor: &Actor) -> Result<(), Rejected> {
        let Actor::Member { member } = actor else { return Err(Rejected::not_allowed(OWNER_ONLY)) };
        let id = member.clone();
        let row = self.record.read_fast(move |store| store.find::<Member>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        match row {
            Some(row) if !row.revoked && row.role == MemberRole::Owner => Ok(()),
            _ => Err(Rejected::not_allowed(OWNER_ONLY)),
        }
    }

    /// A policy that grants anything names a kept card (M6); one that
    /// grants nothing (a secret's policy let go) names whatever it likes.
    fn policy_names_a_card(&self, policy: &v::VaultPolicy) -> Result<(), Rejected> {
        // A synced login's `ask_each_time` is kept (VS-1R2): it names one.
        if policy.clear || (policy.is_plain() && !v::synced_name(&policy.secret)) {
            return Ok(());
        }
        match self.keys.secret_typed(policy.secret.trim()) {
            Some(typed) if typed.kind == SecretKind::Card && policy.allow_domains.is_empty() => Ok(()),
            Some(typed) if typed.kind == SecretKind::Card => Err(Rejected::invalid("`allow_domains` narrows a login's fills: a card has none")),
            // A login's (VS-1): who may fill it without asking, and where.
            Some(typed) if typed.kind == SecretKind::Password => Ok(()),
            // A synced TOTP key's (VS-1R2): who is given its code without
            // asking, narrowed from its source's default as a login is.
            Some(typed) if typed.kind == SecretKind::Totp && self.keys.provenance(policy.secret.trim()).is_some_and(|prov| !prov.source_id.is_empty()) => {
                if policy.allow_domains.is_empty() {
                    Ok(())
                } else {
                    Err(Rejected::invalid("`allow_domains` narrows a login's fills: a TOTP key has none"))
                }
            }
            Some(_) => Err(Rejected::invalid(format!("`{}` is no card or login: a policy grants a vaulted card's or login's use", policy.secret.trim()))),
            None => Err(Rejected::invalid(format!("no card or login is kept under `{}`", policy.secret.trim()))),
        }
    }

    /// Each `spend` part naming a card names a kept card the raising
    /// thread reaches (M6), checked before the record raises it.
    pub(crate) async fn check_spend_cards(&self, actor: &Actor, parts: &[pill_proto::NewPart]) -> Result<(), Rejected> {
        let cards: Vec<&str> = parts
            .iter()
            .filter_map(|part| match &part.spec {
                pill_proto::PartSpec::Spend { card: Some(card), .. } => Some(card.trim()),
                _ => None,
            })
            .collect();
        if cards.is_empty() {
            return Ok(());
        }
        for card in cards {
            let refused = || Rejected::invalid(format!("no card is kept under `{card}` that this ask's work reaches: name one `secrets_list` lists"));
            if self.keys.secret_typed(card).is_none_or(|typed| typed.kind != SecretKind::Card) || self.hub_keeps(card) {
                return Err(refused());
            }
            if let Actor::Thread { thread } = actor {
                if !self.vault_reaches(thread, card).await? {
                    return Err(refused());
                }
            }
        }
        Ok(())
    }

    /// `key`: the vault's, of the owner's own unlocked screen that saves it.
    async fn secret_save(&self, save: v::SecretSave, value: Option<Zeroizing<String>>, key: Option<&VaultSecretKey>) -> Result<Applied, Rejected> {
        let value = value.ok_or_else(|| Rejected::invalid("give the secret's `value`"))?;
        let name = name_checked(&self.keys, &save.name)?;
        let owner = owner_of(save.owner.as_deref()).map_err(Rejected::invalid)?;
        if let SecretOwner::Project(project) = &owner {
            let id = project.clone();
            let found = self.record.read_fast(move |store| store.find::<pill_proto::Project>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
            if found.is_none() {
                return Err(Rejected::invalid(format!("no project {project}")));
            }
        }
        let mut parsed = parse(save.kind, &value, save.label.as_deref(), &[]).map_err(Rejected::invalid)?;
        drop(value);
        let infra = crate::reads::secret_infra_while_locked(&self.record, &self.keys).await.map_err(|error| Rejected::Failed { error })?;
        // A login written over is opened, locked or not: what is never shown
        // of it is carried over below.
        let changes_login = save.replace && save.kind == SecretKind::Password;
        // One that does not open, or holds a sign-in, is never written over.
        let prior = match self.keys.secret_for_upkeep(&name, key.filter(|_| changes_login)) {
            Ok(found) => found,
            Err(why) if changes_login && is_vault_locked_err(&why) => return Err(Rejected::not_allowed(crate::vault_unlock::SETTINGS_LOCKED)),
            // Locked by the Vault password, it is no sign-in (none is ever
            // locked), and is written over with nothing opened.
            Err(why) if is_vault_locked_err(&why) => None,
            Err(_) => return Err(Rejected::invalid(format!("the secret kept under `{name}` could not be read, so it is never written over: keep this one under a new name"))),
        };
        if prior.as_deref().is_some_and(|prior| crate::signed_in::Held::is_held(prior)) {
            return Err(Rejected::invalid(format!("`{name}` holds a sign-in: it is never written over here")));
        }
        // A login's notes and TOTP key are never shown to the owner's client:
        // left out (or blank), the kept ones stay, as a synced login's do
        // (VS-1R4). Only a login's: another kind's fields are none of them.
        if let Some(prior) = prior.as_deref().filter(|_| changes_login && self.keys.secret_typed(&name).is_some_and(|typed| typed.kind == SecretKind::Password)) {
            if let Some((value, meta)) = crate::vault_sync::login_with_unshown_kept(&parsed.value, prior).map_err(Rejected::invalid)? {
                parsed.value = value;
                parsed.typed.meta = Some(meta);
            }
        }
        drop(prior);
        let version = self
            .keys
            .put_typed_secret_as(&name, &parsed.value, self.clock.now(), Some(&owner), &parsed.typed, !save.replace, infra.as_ref())
            .map_err(|error| Rejected::Failed { error: format!("the secret could not be kept: {error}") })?;
        let Some(version) = version else {
            let owner = self.keys.secret_owner(&name).map(|owner| owner.said());
            return Err(Rejected::SecretExists { reason: format!("a secret is kept under `{name}` already: say `replace` to write over it"), name, owner });
        };
        eprintln!("pill-hub: the owner kept a {} secret in the vault as `{name}`", parsed.typed.kind.as_str());
        Ok(self.vault_done(kept_output(&name, version, &parsed.typed)))
    }

    async fn secret_delete(&self, envelope: Envelope, delete: v::SecretDelete) -> Result<Applied, Rejected> {
        let name = delete.name.trim().to_owned();
        if !secret_name_ok(&name) {
            return Err(Rejected::invalid("name a kept secret"));
        }
        if crate::way_in::hub_keeps_name(&self.keys, &name) || self.hub_keeps(&name) {
            return Err(Rejected::invalid(format!("`{name}` is a secret the hub keeps for itself: it goes with what it was kept for")));
        }
        // A synced item (VS-1): owed to its two-way source as a delete,
        // refused on a pull-only one.
        if let Some(done) = self.vault_synced_delete_on_heap(name.clone()).await {
            return done.map(|output| self.vault_done(output));
        }
        let gone = self.keys.drop_secret(&name).map_err(|error| Rejected::Failed { error })?;
        // Its policy goes with it.
        let clear = Envelope::new(format!("{}:policy", envelope.id), envelope.actor.clone(), Command::SecretSetPolicy(v::VaultPolicy { secret: name.clone(), clear: true, ..Default::default() }));
        if let Err(err) = self.apply_now(clear).await {
            eprintln!("pill-hub: `{name}` was let go, but its vault policy was not: {err:?}");
        }
        Ok(self.vault_done(Output::SecretDeleted { name, gone }))
    }

    /// Who uses the vault: the owner (never another member, such as a
    /// reviewer link's screen), or a thread that is no contact's
    /// conversation, with whether it is the owner's assistant.
    async fn vault_caller(&self, actor: &Actor) -> Result<VaultCaller, Rejected> {
        match actor {
            Actor::Member { .. } => {
                self.vault_owner_only(actor).await?;
                Ok(VaultCaller { thread: None, assistant: false })
            }
            Actor::Thread { thread } => {
                let id = thread.clone();
                let (row, ws) = self
                    .record
                    .read_fast(move |store| Ok((store.find::<Thread>(id.as_str())?, store.find::<Workspace>(WORKSPACE_KEY)?)))
                    .await
                    .map_err(|err| Rejected::Failed { error: err.to_string() })?;
                let row = row.ok_or_else(|| Rejected::not_allowed("no such thread"))?;
                if row.contact_conversation() {
                    return Err(Rejected::not_allowed("a contact's conversation never reaches the vault"));
                }
                let assistant = ws.and_then(|ws| ws.assistant_thread).is_some_and(|own| own == row.id);
                Ok(VaultCaller { thread: Some(row), assistant })
            }
            _ => Err(Rejected::not_allowed("the vault is reached by the owner or a thread")),
        }
    }

    /// Refuses a fill to a thread in an Isolated VM: it types into a browser
    /// on a machine outside the VM, whatever grant or yes it holds.
    pub(crate) async fn fills_from_outside_a_vm(&self, actor: &Actor) -> Result<(), Rejected> {
        match crate::file_write::actor_in_vm(&self.record, actor).await {
            Ok(false) => Ok(()),
            Ok(true) => Err(Rejected::not_allowed(VM_FILLS_NOTHING)),
            Err(error) => Err(Rejected::Failed { error }),
        }
    }

    /// The thread that asks for an unlock, and whether it is the owner's
    /// assistant: never a contact's conversation.
    pub(crate) async fn vault_asker(&self, actor: &Actor) -> Result<(Option<ThreadId>, bool), Rejected> {
        let caller = self.vault_caller(actor).await?;
        Ok((caller.thread.map(|thread| thread.id), caller.assistant))
    }

    /// The unlock a use of `name` is on while a Vault password is on: none
    /// while it is off (the item's grants decide, as ever). With it on, no
    /// grant does: only the owner's own unlock for this very thread, item
    /// and use, and nobody's word of his own.
    /// `ask` and `part`: the one it names, when it does; `place`: the tab a
    /// fill names.
    async fn vault_unlocked(&self, caller: &VaultCaller, name: &str, action: v::VaultUnlockAction, (ask, part): (Option<&AskId>, Option<&str>), place: Option<&Place>) -> Result<Option<LeaseId>, Rejected> {
        if !self.keys.vault_lock_on() {
            return Ok(None);
        }
        let Some(thread) = &caller.thread else { return Err(Rejected::not_allowed(vault_locked_err(name))) };
        let wanted = Use { thread: &thread.id, project: thread.project.as_ref(), secret: name, action, ask, part, place };
        crate::vault_unlock::unlocked(&self.record, &self.keys, wanted, self.clock.now()).await.map(Some).map_err(Rejected::not_allowed)
    }

    /// What an unlock hands over, used once ([`crate::vault_unlock`]):
    /// taken last, when all else a use needs is there.
    fn vault_taken(&self, name: &str, unlock: &LeaseId, place: Option<&Place>) -> Result<Material, Rejected> {
        self.keys.unlock_used(unlock, name, place, self.clock.now()).map_err(|why| Rejected::not_allowed(why.said(name)))
    }

    /// Refuses `thread` (none: the owner) an item of `source` fetched live
    /// when it is in an Isolated VM and the source syncs on the owner's
    /// machines: the fetch runs the manager's program there, outside the VM,
    /// whatever grant or yes it holds. Whether it is in one unread: refused.
    /// What the hub fetches itself reaches no machine, and is refused no one
    /// here.
    pub(crate) async fn fetches_from_outside_a_vm(&self, thread: Option<&ThreadId>, source: &v::VaultSource) -> Result<(), Rejected> {
        let Some(thread) = thread else { return Ok(()) };
        if source.locality == v::SyncLocality::Hub {
            return Ok(());
        }
        match crate::file_write::actor_in_vm(&self.record, &Actor::Thread { thread: thread.clone() }).await {
            Ok(false) => Ok(()),
            Ok(true) => Err(Rejected::not_allowed(VM_FETCHES_NOTHING)),
            Err(error) => Err(Rejected::Failed { error }),
        }
    }

    /// Whether a thread reaches the secret under `name`, as its jobs do
    /// (`reads::secret_uses_of_thread`): never across a compartment's wall.
    pub(crate) async fn vault_reaches(&self, thread: &ThreadId, name: &str) -> Result<bool, Rejected> {
        let (uses, unowned) = crate::reads::secret_uses_of_thread(&self.record, &self.keys, thread).await.map_err(|error| Rejected::Failed { error })?;
        Ok(match uses.get(name) {
            Some(reached) => *reached,
            None => unowned && !matches!(self.keys.secret_owner(name), Some(SecretOwner::Project(_))),
        })
    }

    async fn secret_totp_code(&self, actor: &Actor, asked: v::SecretTotpCode) -> Result<Applied, Rejected> {
        let caller = self.vault_caller(actor).await?;
        let name = asked.name.trim().to_owned();
        let not_kept = || Rejected::invalid(format!("no TOTP key is kept under `{name}` that this thread reaches"));
        if let Some(thread) = &caller.thread {
            if !self.vault_reaches(&thread.id, &name).await? {
                return Err(not_kept());
            }
        }
        if self.hub_keeps(&name) {
            return Err(not_kept());
        }
        let typed = self.keys.secret_typed(&name).ok_or_else(not_kept)?;
        // A login's own TOTP key (VS-1) gives its code too, one login never
        // split into two entries.
        // A live-fetch login's list read no value (VS-1R3 X1): whether it has
        // a TOTP key is the fetched item's to say, one the Vault password
        // locks too (VS-1R4).
        let says_totp = typed.meta.as_ref().is_some_and(|meta| meta["has_totp"] == json!(true));
        let ws = match typed.kind {
            SecretKind::Totp => None,
            SecretKind::Password if says_totp => None,
            _ => self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?,
        };
        let login_totp = typed.kind == SecretKind::Password && (says_totp || self.is_synced_jit(&name, ws.as_ref()));
        if typed.kind != SecretKind::Totp && !login_totp {
            // A secret kept from projects' lists is to a project's thread as
            // one not kept, whatever its kind (VS-1R): the kind is told only
            // to whoever may know it is there.
            let hidden = ws.is_some_and(|ws| ws.vault_policies.iter().any(|p| p.secret == name && !p.allow_projects_list));
            if hidden && caller.thread.is_some() && !caller.assistant {
                return Err(not_kept());
            }
            return Err(Rejected::invalid(format!("`{name}` is no TOTP key, nor a login with one")));
        }
        // A synced item's code, or a login's own, is a second factor: it is
        // granted as the login's fill is (VS-1 P1-3). A TOTP key the owner
        // kept by hand is as VC-1 has it.
        // With a Vault password on, every code is, by hand or synced: only
        // the owner's own unlock gives one, once.
        let synced = self.keys.provenance(&name).is_some_and(|prov| !prov.source_id.is_empty());
        let (code, valid_for_secs) = if synced || login_totp || self.keys.vault_lock_on() {
            self.login_totp_code(&caller, &name, &typed, asked.ask.as_ref()).await?
        } else {
            let sealed = Zeroizing::new(self.keys.try_secret_raw(&name).ok().flatten().ok_or_else(not_kept)?.0);
            totp_code(&sealed, self.clock.now()).map_err(Rejected::invalid)?
        };
        Ok(self.vault_done(Output::TotpCode { name, code, valid_for_secs }))
    }

    /// Whether `caller` may fill `card` now (fail closed):
    /// - the owner himself;
    /// - a blanket grant to it (the assistant's, or its project's), within
    ///   its cap: a capped grant fills only for `amount_minor` and
    ///   `currency` given, in its currency, at or under the cap;
    /// - an approved `spend` naming the card, in an ask it names that its own
    ///   thread raised, or that it sees and its project shares
    ///   ([`spends_shared`]) and shared as he said yes
    ///   ([`spend_approved_for`]), every thread's fills counted together and
    ///   in one tab (`place`): open or answered, never
    ///   withdrawn, its answer not lapsed, approved by the owner in the app
    ///   or, through his assistant, only while the card lets his channels
    ///   approve; within its lapse (4 hours of its yes by default), its
    ///   checkout window and fill count, and its amount and currency when
    ///   given. Of an ask with several such spends, the `part` named, else
    ///   the only one that amount and currency fit (`spend_part_for`). Of
    ///   an ask whose parts go together, none until every required one is
    ///   answered.
    ///
    /// The id of the spend part it was counted against, when it was one.
    async fn vault_may_fill(&self, caller: &VaultCaller, card: &str, fill: &v::SecretCardFill, place: Option<&Place>) -> Result<Option<String>, Rejected> {
        let Some(thread) = &caller.thread else { return Ok(None) };
        let ws = self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let policy = ws.as_ref().and_then(|ws| ws.vault_policies.iter().find(|p| p.secret == card)).cloned();
        // A blanket grant fills at once, within its cap; a capped one that
        // misses (or names no amount) falls through to an approved spend
        // when one is named, so the owner's yes to a larger purchase still
        // counts.
        let mut capped: Option<Rejected> = None;
        if let Some(grant) = policy.as_ref().and_then(|p| p.grant_for(thread.project.as_ref(), caller.assistant)).filter(|grant| grant.is_blanket()) {
            match grant.max_amount_minor {
                None => return Ok(None),
                Some(most) => {
                    let within = match (fill.amount_minor, fill.currency.as_deref(), grant.currency.as_deref()) {
                        (Some(amount), Some(currency), Some(its)) => amount > 0 && amount <= most && same_currency(currency, its),
                        _ => false,
                    };
                    if within {
                        return Ok(None);
                    }
                    capped = Some(Rejected::not_allowed(format!(
                        "`{card}`'s grant is capped at {most} {}: give `amount_minor` and `currency` within it, or raise a spend and pass its id as `ask`",
                        grant.currency.as_deref().unwrap_or_default()
                    )));
                }
            }
        }
        let refused = || {
            capped.clone().unwrap_or_else(|| {
                Rejected::not_allowed(format!(
                    "`{card}` is filled only on a blanket grant or an approved `spend` naming it: raise one (`ask_raise`, kind `spend`, `card: \"{card}\"`) and pass its id as `ask`"
                ))
            })
        };
        let Some(ask) = fill.ask.as_ref() else { return Err(refused()) };
        let row = match self.vault_ask_named(thread, ask).await? {
            NamedAsk::Ours(row) => row,
            NamedAsk::AnotherHomes => {
                return Err(Rejected::not_allowed(format!(
                    "ask `{ask}` belongs to another conversation outside a project: raise a `spend` (`ask_raise`, kind `spend`, `card: \"{card}\"`) from this thread and pass its id as `ask`"
                )));
            }
            NamedAsk::Unknown => return Err(refused()),
        };
        // Parts that go together: a yes to one pays nothing while another
        // may still be refused (as the record has it, `answer_used`).
        if row.together && !row.all_required_answered() {
            return Err(refused());
        }
        let now = self.clock.now();
        let channels_may = policy.as_ref().is_some_and(|p| p.channels_may_approve);
        let mut approved = Vec::new();
        for part in parts_named(&row, fill.part.as_deref())? {
            if row.thread.as_ref() != Some(&thread.id) && !spend_approved_for(&row, part, thread.project.as_ref()) {
                continue;
            }
            let Some(approval) = spend_approval(part, card, now, channels_may).filter(|_| self.approved_uses.vouches_for(part, now)) else { continue };
            // Who said yes is the owner, unrevoked (defense in depth: the
            // record lets only a member answer a spend).
            let by = approval.by.clone();
            let owner = self.record.read_fast(move |store| store.find::<Member>(by.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
            if owner.is_some_and(|row| !row.revoked && row.role == MemberRole::Owner) {
                approved.push((part.id.as_str(), approval));
            }
        }
        if approved.is_empty() {
            return Err(refused());
        }
        let part = spend_part_for(&approved, fill)?;
        let expires_at = approved.iter().find(|(id, _)| *id == part).and_then(|(_, approval)| approval.expires_at);
        self.approved_uses.spend_fill_counted(ask, part, place, expires_at, now).map_err(Rejected::not_allowed)?;
        Ok(Some(part.to_owned()))
    }

    /// The ask `thread` names for a fill, as far as it may know of it. One it
    /// did not raise it must see as it sees any ask (`reads::ask_seen`:
    /// never across a sealed wall, its own project's included when it
    /// straddles one, nor one of a conversation held from it), all read at
    /// once.
    async fn vault_ask_named(&self, thread: &Thread, ask: &AskId) -> Result<NamedAsk, Rejected> {
        let (thread, id) = (thread.clone(), ask.clone());
        self.record
            .read(move |store| {
                let Some(row) = store.find::<pill_proto::Ask>(id.as_str())?.filter(|row| row.state != pill_proto::AskState::Withdrawn) else { return Ok(NamedAsk::Unknown) };
                if row.thread.as_ref() == Some(&thread.id) {
                    return Ok(NamedAsk::Ours(Box::new(row)));
                }
                let ours = row.project == thread.project && spends_shared(store, &row)?;
                let homes = row.thread.is_some() && row.project.is_none() && thread.project.is_none();
                if !(ours || homes) || !crate::reads::ask_seen(store, &crate::reads::sight_of(store, thread)?, &row)? {
                    return Ok(NamedAsk::Unknown);
                }
                Ok(if ours { NamedAsk::Ours(Box::new(row)) } else { NamedAsk::AnotherHomes })
            })
            .await
            .map_err(|err| Rejected::Failed { error: err.to_string() })
    }

    /// The unlock a card's fill is on while a Vault password is on; none
    /// while it is off. Which part of its ask is settled as on a spend
    /// approved with no password (`spend_part_for`), from what the owner
    /// said yes to and never from which unlocks are left: a spent part, or
    /// one begun in another tab, never spills into another's. With no ask
    /// named, that of the thread's own oldest unlock of the card.
    async fn vault_card_unlocked(&self, caller: &VaultCaller, card: &str, fill: &v::SecretCardFill, place: Option<&Place>) -> Result<Option<LeaseId>, Rejected> {
        let action = v::VaultUnlockAction::CardFill;
        let ask = match &fill.ask {
            Some(ask) => ask.clone(),
            None => match self.vault_unlocked(caller, card, action, (None, None), place).await? {
                Some(unlock) => unlock.ask,
                None => return Ok(None),
            },
        };
        if !self.keys.vault_lock_on() {
            return Ok(None);
        }
        let locked = || Rejected::not_allowed(vault_locked_err(card));
        let thread = caller.thread.as_ref().ok_or_else(locked)?;
        // Another's ask is told of as none: never what it approved, nor
        // which parts it has.
        let NamedAsk::Ours(row) = self.vault_ask_named(thread, &ask).await? else { return Err(locked()) };
        let now = self.clock.now();
        let parts = parts_named(&row, fill.part.as_deref())?;
        // The card's own unlock, in an ask of its own, names no amount.
        let part = match parts.iter().find(|part| matches!(&part.spec, pill_proto::PartSpec::VaultUnlock { secret, .. } if secret.trim() == card)) {
            // Its asker's alone, unlike a spend, which its project shares.
            Some(_) if !unlock_is_for(&row, thread) => return Err(locked()),
            Some(part) => part.id.clone(),
            None => {
                let approved: Vec<_> = parts.iter().filter_map(|part| Some((part.id.as_str(), spend_unlocked(part, card, now)?))).collect();
                if approved.is_empty() {
                    return Err(locked());
                }
                spend_part_for(&approved, fill)?.to_owned()
            }
        };
        self.vault_unlocked(caller, card, action, (Some(&ask), Some(&part)), place).await
    }

    async fn secret_card_fill(&self, actor: &Actor, fill: v::SecretCardFill) -> Result<Applied, Rejected> {
        // A field of a newer client's is none this hub fills: refused before
        // anything is read.
        if fill.field == CardField::Unknown {
            return Err(Rejected::invalid("`field` is one of cardholder, card_number, card_expiry, card_exp_month, card_exp_year, card_cvv"));
        }
        self.fills_from_outside_a_vm(actor).await?;
        let caller = self.vault_caller(actor).await?;
        let card = fill.card.trim().to_owned();
        let not_kept = || Rejected::invalid(format!("no card is kept under `{card}` that this thread reaches"));
        // A card the owner keeps from projects' lists is still theirs to use
        // on a grant or an approved spend; with neither, it is to them as
        // one not kept (the same words, so none learns it is there).
        let mut hidden = false;
        if let Some(thread) = &caller.thread {
            if !self.vault_reaches(&thread.id, &card).await? {
                return Err(not_kept());
            }
            if !caller.assistant {
                let ws = self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
                hidden = ws.is_some_and(|ws| ws.vault_policies.iter().any(|p| p.secret == card && !p.allow_projects_list));
            }
        }
        if self.hub_keeps(&card) {
            return Err(not_kept());
        }
        let typed = self.keys.secret_typed(&card).ok_or_else(not_kept)?;
        if typed.kind != SecretKind::Card {
            return Err(not_kept());
        }
        let place = fill_place(&caller, fill.node.as_ref(), fill.target.as_deref());
        let may = match self.vault_card_unlocked(&caller, &card, &fill, place.as_ref()).await {
            Ok(Some(unlock)) => Ok((Some(unlock), None)),
            Ok(None) => self.vault_may_fill(&caller, &card, &fill, place.as_ref()).await.map(|spent| (None, spent)),
            Err(refused) => Err(refused),
        };
        let (unlock, spent) = match may {
            Ok(may) => may,
            Err(_) if hidden => return Err(not_kept()),
            Err(refused) => return Err(refused),
        };
        // The tab it fills is named (VC-4: a `targetId` from
        // `dia_tab_create`): never a focused window of the owner's.
        if fill.target.as_deref().is_none_or(|target| target.trim().is_empty()) {
            return Err(Rejected::invalid("name the tab it fills (`target`, a `targetId` from `dia_tab_create`)"));
        }
        let node = fill.node.clone().or_else(|| caller.thread.as_ref().and_then(|t| t.node.clone())).ok_or_else(|| Rejected::invalid("name the machine whose browser it fills (`node`)"))?;
        let nodes = self.places.nodes.get().ok_or_else(|| Rejected::Failed { error: "the hub has no machines yet".into() })?;
        // Only on a machine of the owner's (VC-4, Reviews #41679 and #42065):
        // never a cloud sandbox's link, a node whose hello named its
        // provider, or one the record does not keep, or keeps as no machine of the owner's (a
        // provider's sandbox, an Agent-Managed server an agent runs, a
        // revoked node: `Node::is_machine`). Asked before what it says and
        // before the card is unsealed: its own word that it fills counts
        // for nothing.
        let row_not_machine = {
            let id = node.clone();
            self.record.read_fast(move |store| store.find::<pill_proto::Node>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?.is_none_or(|row| !row.is_machine())
        };
        if nodes.is_sandbox_link(&node) || nodes.in_sandbox(&node) || row_not_machine {
            return Err(Rejected::invalid(NOT_A_MACHINE));
        }
        if !nodes.says(&node, v::VAULT_CARD_FILL_FEATURE) {
            return Err(Rejected::invalid("that machine is away, or its node cannot fill a card yet: update it"));
        }
        let files = self.files.get().ok_or_else(|| Rejected::Failed { error: "the hub cannot reach machines yet".into() })?;
        let last4 = typed.meta.as_ref().and_then(|m| m["last4"].as_str()).unwrap_or_default().to_owned();
        let mut value = {
            let sealed = match &unlock {
                Some(unlock) => match self.vault_taken(&card, unlock, place.as_ref())? {
                    Material::Value(value) => value,
                    Material::Jit => return Err(not_kept()),
                },
                None => {
                    if let (Some(ask), Some(part)) = (&fill.ask, &spent) {
                        let pinned = place.as_ref().ok_or_else(|| SPEND_ELSEWHERE.to_owned()).and_then(|place| self.approved_uses.spend_pinned(ask, part, place));
                        if let Err(why) = pinned {
                            return Err(if hidden { not_kept() } else { Rejected::not_allowed(why) });
                        }
                    }
                    Zeroizing::new(self.keys.try_secret_raw(&card).ok().flatten().ok_or_else(not_kept)?.0)
                }
            };
            card_field(&sealed, fill.field).map_err(Rejected::invalid)?
        };
        // The order owns the one copy, wiped when it goes (`VaultCardFill`'s
        // `Drop`).
        let order = pill_proto::wire::VaultCardFill {
            id: String::new(),
            card: card.clone(),
            field: fill.field,
            value: std::mem::take(&mut *value),
            thread: caller.thread.as_ref().map(|t| t.id.clone()),
            target: fill.target,
            selector: fill.selector,
            frame: fill.frame,
        };
        let filled = files.vault_card_fill(&node, order).await.map_err(|error| Rejected::Failed { error })?;
        if !filled.ok {
            return Err(Rejected::invalid(format!("the field was not filled: {}", filled.error.unwrap_or_else(|| "the machine said no".into()))));
        }
        // The spend it was counted against, when no grant covered it; the
        // part's id is the asker's own words, so escaped.
        let on = match (&unlock, &fill.ask, &spent) {
            (Some(unlock), ..) => format!(" for ask {} part {:?}", unlock.ask, unlock.part),
            (None, Some(ask), Some(part)) => format!(" for ask {ask} part {part:?}"),
            _ => String::new(),
        };
        // Who filled it: no longer always the ask's own thread.
        let by = caller.thread.as_ref().map(|thread| format!(" by thread {}", thread.id)).unwrap_or_default();
        eprintln!("pill-hub: filled `{}` of card `{card}` on {node}{by}{on}", fill.field.as_str());
        Ok(self.vault_done(Output::CardFilled { ok: true, card, field: fill.field, last4 }))
    }

    /// Whether `caller` may use the login or synced item `name` now (fail
    /// closed): the owner himself; else, where the item has a policy of its
    /// own, that policy alone decides (a blanket grant to the assistant or
    /// its project); with none, the assistant on its source's default of
    /// `blanket`; or an approved `approve` ask naming the item (in its
    /// `action` or `where`) that its own thread raised, answered yes by the
    /// owner in the app within 4 hours, at most [`SPEND_FILLS_MOST`]
    /// uses within [`SPEND_CHECKOUT_MS`] of the first. Of an ask whose parts
    /// go together, none until every required one is answered.
    async fn vault_may_use_login(&self, caller: &VaultCaller, name: &str, ask: Option<&AskId>, policy: Option<&v::VaultPolicy>) -> Result<(), Rejected> {
        let Some(thread) = &caller.thread else { return Ok(()) };
        match policy {
            Some(policy) => {
                if policy.grant_for(thread.project.as_ref(), caller.assistant).is_some_and(v::GrantRule::is_blanket) {
                    return Ok(());
                }
            }
            None if caller.assistant && self.source_blanket(name).await? => return Ok(()),
            None => {}
        }
        let refused = || {
            Rejected::not_allowed(format!(
                "`{name}` is used only on a blanket grant or an approved ask naming it: raise one (`ask_raise`, kind `approve`, naming `{name}` in its `action`) and pass its id as `ask`"
            ))
        };
        let Some(ask) = ask else { return Err(refused()) };
        let id = ask.clone();
        let row = self.record.read_fast(move |store| store.find::<pill_proto::Ask>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let Some(row) = row.filter(|row| row.state != pill_proto::AskState::Withdrawn) else { return Err(refused()) };
        if row.thread.as_ref() != Some(&thread.id) {
            return Err(refused());
        }
        // Parts that go together: a yes to one unlocks nothing while another
        // required part may still be refused (as `vault_may_fill` and the
        // record's `answer_used` have it).
        if row.together && !row.all_required_answered() {
            return Err(refused());
        }
        let now = self.clock.now();
        // Each part asked now is weighed on its own: another member's yes to
        // one never stands in the way of the owner's to another.
        for part in row.active_parts() {
            let Some(by) = login_approval(part, name, now).filter(|_| self.approved_uses.vouches_for(part, now)) else { continue };
            let owner = self.record.read_fast(move |store| store.find::<Member>(by.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
            if owner.is_some_and(|row| !row.revoked && row.role == MemberRole::Owner) {
                return self.approved_uses.login_use_counted(ask, now).map_err(Rejected::not_allowed);
            }
        }
        Err(refused())
    }

    /// Whether `caller` may use a login or a code now: with a Vault
    /// password on, on the owner's own unlock alone (which); off, as
    /// [`WayIn::vault_may_use_login`] says.
    async fn vault_may_use(&self, caller: &VaultCaller, name: &str, action: v::VaultUnlockAction, ask: Option<&AskId>, place: Option<&Place>, policy: Option<&v::VaultPolicy>) -> Result<Option<LeaseId>, Rejected> {
        match self.vault_unlocked(caller, name, action, (ask, None), place).await? {
            Some(unlock) => Ok(Some(unlock)),
            None => self.vault_may_use_login(caller, name, ask, policy).await.map(|()| None),
        }
    }

    /// Whether a synced item's source grants the owner's assistant its use
    /// without asking (its default `blanket`).
    async fn source_blanket(&self, name: &str) -> Result<bool, Rejected> {
        let Some(prov) = self.keys.provenance(name).filter(|prov| !prov.source_id.is_empty()) else { return Ok(false) };
        let ws = self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        Ok(ws.is_some_and(|ws| ws.vault_sources.iter().any(|source| source.id == prov.source_id && source.default_policy == v::GrantMode::Blanket)))
    }

    /// The code of a synced TOTP key, or of a login's own (VS-1): reach,
    /// a live item, and the same grant a login's fill needs.
    async fn login_totp_code(&self, caller: &VaultCaller, name: &str, typed: &Typed, ask: Option<&AskId>) -> Result<(String, u64), Rejected> {
        let not_kept = || Rejected::invalid(format!("no TOTP key is kept under `{name}` that this thread reaches"));
        let ws = self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let policy = ws.as_ref().and_then(|ws| ws.vault_policies.iter().find(|p| p.secret == name)).cloned();
        let hidden = caller.thread.is_some() && !caller.assistant && policy.as_ref().is_some_and(|p| !p.allow_projects_list);
        let prov = self.keys.provenance(name).filter(|prov| !prov.source_id.is_empty());
        if prov.as_ref().is_some_and(gone_upstream) {
            return Err(not_kept());
        }
        // Before its grant or its unlock is asked, so a refusal uses up
        // neither; asked again where it is fetched (`item_sealed`). An item
        // the Vault password locks cannot say whether it is fetched live:
        // its source's mode does.
        let source = prov.as_ref().and_then(|prov| ws.as_ref()?.vault_sources.iter().find(|source| source.id == prov.source_id));
        if let Some(source) = source {
            let live = match self.keys.try_secret_raw(name) {
                Ok(kept) => kept.is_some_and(|(text, _)| is_jit(&Zeroizing::new(text))),
                Err(_) => source.mode == v::SyncMode::JitMetadata,
            };
            if live {
                match self.fetches_from_outside_a_vm(caller.thread.as_ref().map(|thread| &thread.id), source).await {
                    Ok(()) => {}
                    Err(_) if hidden => return Err(not_kept()),
                    Err(refused) => return Err(refused),
                }
            }
        }
        let unlock = match self.vault_may_use(caller, name, v::VaultUnlockAction::Totp, ask, None, policy.as_ref()).await {
            Ok(unlock) => unlock,
            Err(_) if hidden => return Err(not_kept()),
            Err(refused) => return Err(refused),
        };
        let sealed = self.item_sealed(caller, name, prov.as_ref(), unlock.as_ref(), None).await?;
        let now = self.clock.now();
        match typed.kind {
            SecretKind::Password => password_totp_code(&sealed, now),
            _ => totp_code(&sealed, now),
        }
        .map_err(Rejected::invalid)
    }

    async fn secret_login_fill(&self, actor: &Actor, fill: v::SecretLoginFill) -> Result<Applied, Rejected> {
        if fill.field == v::LoginField::Unknown {
            return Err(Rejected::invalid("`field` is one of username, password, totp"));
        }
        self.fills_from_outside_a_vm(actor).await?;
        let caller = self.vault_caller(actor).await?;
        let login = fill.login.trim().to_owned();
        let not_kept = || Rejected::invalid(format!("no login is kept under `{login}` that this thread reaches"));
        let ws = self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let policy = ws.as_ref().and_then(|ws| ws.vault_policies.iter().find(|p| p.secret == login)).cloned();
        let mut hidden = false;
        if let Some(thread) = &caller.thread {
            if !self.vault_reaches(&thread.id, &login).await? {
                return Err(not_kept());
            }
            hidden = !caller.assistant && policy.as_ref().is_some_and(|p| !p.allow_projects_list);
        }
        if self.hub_keeps(&login) {
            return Err(not_kept());
        }
        let typed = self.keys.secret_typed(&login).ok_or_else(not_kept)?;
        if typed.kind != SecretKind::Password {
            return Err(not_kept());
        }
        // Gone upstream: used no more (fail closed, VS-1).
        let prov = self.keys.provenance(&login).filter(|prov| !prov.source_id.is_empty());
        if prov.as_ref().is_some_and(gone_upstream) {
            return Err(not_kept());
        }
        let place = fill_place(&caller, fill.node.as_ref(), fill.target.as_deref());
        let unlock = match self.vault_may_use(&caller, &login, v::VaultUnlockAction::LoginFill, fill.ask.as_ref(), place.as_ref(), policy.as_ref()).await {
            Ok(unlock) => unlock,
            Err(_) if hidden => return Err(not_kept()),
            Err(refused) => return Err(refused),
        };
        if fill.target.as_deref().is_none_or(|target| target.trim().is_empty()) {
            return Err(Rejected::invalid("name the tab it fills (`target`, a `targetId` from `dia_tab_create`)"));
        }
        // Where it may be filled: the login's own https sites (a v1 login's
        // one `url` among them), narrowed by its policy's domains when it
        // names any; the node holds the live page to both.
        let allow = policy.as_ref().map(|p| p.allow_domains.clone()).unwrap_or_default();
        let origins = login_origins(typed.meta.as_ref(), &allow);
        if origins.is_empty() {
            return Err(Rejected::invalid(format!("`{login}` names no https site it may be filled on")));
        }
        let node = fill.node.clone().or_else(|| caller.thread.as_ref().and_then(|t| t.node.clone())).ok_or_else(|| Rejected::invalid("name the machine whose browser it fills (`node`)"))?;
        let nodes = self.places.nodes.get().ok_or_else(|| Rejected::Failed { error: "the hub has no machines yet".into() })?;
        // Only on a machine of the owner's, as a card (VC-4), and failing
        // closed on a node the record does not keep: asked before what it
        // says and before the login is unsealed.
        let row_machine = {
            let id = node.clone();
            self.record.read_fast(move |store| store.find::<pill_proto::Node>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?.is_some_and(|row| row.is_machine())
        };
        if nodes.is_sandbox_link(&node) || nodes.in_sandbox(&node) || !row_machine {
            return Err(Rejected::invalid(NOT_A_MACHINE_LOGIN));
        }
        if !self.owner_machine_says(&node, v::VAULT_LOGIN_FILL_FEATURE).await? {
            return Err(Rejected::invalid("that machine is away, or its node cannot fill a login yet: update it"));
        }
        let files = self.files.get().ok_or_else(|| Rejected::Failed { error: "the hub cannot reach machines yet".into() })?;
        let now = self.clock.now();
        let mut value = {
            let sealed = self.item_sealed(&caller, &login, prov.as_ref(), unlock.as_ref(), place.as_ref()).await?;
            login_field(&sealed, fill.field, now).map_err(Rejected::invalid)?
        };
        let order = pill_proto::wire::VaultLoginFill {
            id: String::new(),
            login: login.clone(),
            field: fill.field,
            value: std::mem::take(&mut *value),
            origins,
            allow_domains: allow,
            thread: caller.thread.as_ref().map(|t| t.id.clone()),
            target: fill.target,
            selector: fill.selector,
            frame: fill.frame,
        };
        let filled = files.vault_login_fill(&node, order).await.map_err(|error| Rejected::Failed { error })?;
        if !filled.ok {
            return Err(Rejected::invalid(format!("the field was not filled: {}", filled.error.unwrap_or_else(|| "the machine said no".into()))));
        }
        eprintln!("pill-hub: filled the {} of login `{login}` on {node}", fill.field.as_str());
        Ok(self.vault_done(Output::LoginFilled { ok: true, login, field: fill.field }))
    }

    /// Whether `name` is a synced item kept as metadata alone (a
    /// `jit_metadata` source's): its values fetched when used. One the Vault
    /// password locks cannot say so itself: its source's mode does, as `ws`
    /// has it. One that cannot be read otherwise is taken for none.
    pub(crate) fn is_synced_jit(&self, name: &str, ws: Option<&Workspace>) -> bool {
        let Some(prov) = self.keys.provenance(name).filter(|prov| !prov.source_id.is_empty()) else { return false };
        match self.keys.try_secret_raw(name) {
            Ok(kept) => kept.is_some_and(|(text, _)| is_jit(&Zeroizing::new(text))),
            Err(why) if is_vault_locked_err(&why) => ws.is_some_and(|ws| ws.vault_sources.iter().any(|source| source.id == prov.source_id && source.mode == v::SyncMode::JitMetadata)),
            Err(_) => false,
        }
    }

    /// An item's sealed value: kept here, or for a source that keeps
    /// metadata alone (`jit_metadata`) fetched from its manager now (within
    /// [`crate::vault_sync::HUB_ADAPTER_WAIT`]) and dropped after:
    /// never on a machine for a `caller` in an Isolated VM. On
    /// `unlock` (a Vault password on), what it hands over, used once: one
    /// that is fetched is used only once its manager gave it, so a manager
    /// that did not answer leaves the unlock whole.
    async fn item_sealed(&self, caller: &VaultCaller, name: &str, prov: Option<&crate::keys::synced::Provenance>, unlock: Option<&LeaseId>, place: Option<&Place>) -> Result<Zeroizing<String>, Rejected> {
        let not_kept = || Rejected::invalid(format!("nothing is kept under `{name}` that this thread reaches"));
        let sealed = match unlock {
            Some(unlock) if self.keys.unlocks.is_jit(unlock) => None,
            Some(unlock) => match self.vault_taken(name, unlock, place)? {
                Material::Value(value) => return Ok(value),
                Material::Jit => return Err(not_kept()),
            },
            None => Some(Zeroizing::new(self.keys.try_secret_raw(name).ok().flatten().ok_or_else(not_kept)?.0)),
        };
        let prov = match (prov, sealed) {
            (None, Some(sealed)) => return Ok(sealed),
            (Some(_), Some(sealed)) if !is_jit(&sealed) => return Ok(sealed),
            (Some(prov), _) => prov,
            (None, None) => return Err(not_kept()),
        };
        let source = self.vault_source(&prov.source_id).await?;
        self.fetches_from_outside_a_vm(caller.thread.as_ref().map(|thread| &thread.id), &source).await?;
        // Where the source syncs: on the hub, or on a machine of its pool
        // (VS-1R3 X2), fail closed when none is online.
        let item = match self.jit_fetch_item(&source, prov).await {
            Ok(item) => item,
            Err(refused) => return Err(Rejected::invalid(format!("it could not be fetched from {}: {}", source.provider.label(), refused.status_code()))),
        };
        let normal = crate::vault_sync::normalize(&item).map_err(|_| Rejected::invalid("the fetched item could not be read"))?;
        // Ended, or used by another, while it was fetched: what was fetched
        // goes to nobody.
        if let Some(unlock) = unlock {
            self.vault_taken(name, unlock, place)?;
        }
        Ok(normal.sealed)
    }

    async fn secret_intake_link(&self, actor: &Actor, link: v::SecretIntakeLink) -> Result<Applied, Rejected> {
        let caller = self.vault_caller(actor).await?;
        let now = self.clock.now();
        let mode = link.mode.unwrap_or_default();
        let minter = match (&caller.thread, actor) {
            (Some(thread), _) => thread.id.to_string(),
            (None, Actor::Member { member }) => member.to_string(),
            (None, _) => String::new(),
        };
        if self.keys.open_intake_tokens(&minter, now) >= INTAKE_OPEN_MOST {
            return Err(Rejected::invalid(format!("at most {INTAKE_OPEN_MOST} secret links are open at once: let one be used or lapse first")));
        }
        let ttl = link.ttl_secs.unwrap_or(v::INTAKE_TTL_DEFAULT_SECS).clamp(60, v::INTAKE_TTL_MOST_SECS);
        let expires_at = now + (ttl as i64) * 1000;
        let requester = match &caller.thread {
            Some(_) if caller.assistant => "Your assistant".to_owned(),
            Some(thread) => thread.title.chars().take(80).collect(),
            None => "You".to_owned(),
        };
        let ticket = match (&link.ask, &link.part) {
            (Some(ask), Some(part)) if mode == SecretIntakeMode::VaultUnlock => self.ticket_for_unlock(&caller, actor, ask, part, requester).await?,
            _ if mode == SecretIntakeMode::VaultUnlock => return Err(Rejected::invalid("`mode: vault_unlock` names the `ask` and `part` it unlocks for")),
            (None, None) if mode == SecretIntakeMode::VaultPasswordSetup => self.ticket_for_setup(&caller, actor, requester)?,
            _ if mode == SecretIntakeMode::VaultPasswordSetup => return Err(Rejected::invalid("`mode: vault_password_setup` names no ask: give the mode alone")),
            (Some(ask), Some(part)) => self.ticket_for_part(&caller, actor, ask, part, requester).await?,
            (None, None) => self.ticket_for_new(&caller, actor, &link, requester).await?,
            _ => return Err(Rejected::invalid("`ask` and `part` go together: name both, or neither and a `name`")),
        };
        let token = format!("{}{}", v::INTAKE_TOKEN_PREFIX, crate::keys::random_hex(32).map_err(|error| Rejected::Failed { error })?);
        let spec = serde_json::to_string(&ticket).map_err(|err| Rejected::Failed { error: err.to_string() })?;
        self.keys.put_intake_token(&crate::keys::digest(&token), &spec, &minter, now, expires_at).map_err(|error| Rejected::Failed { error })?;
        let ws = self.record.read_fast(|store| store.find::<Workspace>(WORKSPACE_KEY)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let url = match ws {
            Some(ws) => {
                let relay = &ws.connection.relay;
                let ready = relay.ready();
                let direct = ws.connection.base(ws.connection.default_via()).unwrap_or_default();
                let secrets_url = secrets_url();
                v::intake_url(
                    ready.then(|| relay.origin()),
                    relay.hub_id.as_deref().filter(|_| ready),
                    relay.hub_key.as_deref().filter(|_| ready),
                    secrets_url.as_deref(),
                    &direct,
                    &self.places.hub_key(),
                    &token,
                )
            }
            None => v::intake_url(None, None, None, None, "", &self.places.hub_key(), &token),
        };
        Ok(self.vault_done(Output::SecretIntakeLink { url, name: ticket.name, expires_at }))
    }

    async fn ticket_for_part(&self, caller: &VaultCaller, actor: &Actor, ask: &AskId, part: &str, requester: String) -> Result<Ticket, Rejected> {
        let id = ask.clone();
        let row = self.record.read_fast(move |store| store.find::<pill_proto::Ask>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let Some(row) = row.filter(|row| matches!(row.state, pill_proto::AskState::Open | pill_proto::AskState::Answered)) else {
            return Err(Rejected::invalid("no open ask by that id"));
        };
        // A thread makes one for its own ask; the owner's assistant, for
        // any open ask it brings to him on a channel.
        let others = caller.thread.as_ref().is_some_and(|thread| row.thread.as_ref() != Some(&thread.id));
        if others && !caller.assistant {
            return Err(Rejected::not_allowed("a thread makes a form link for its own ask alone"));
        }
        let Some(found) = row.part(part).filter(|found| found.answer.is_none() && row.part_is_active(part)) else {
            return Err(Rejected::invalid("no open part by that id"));
        };
        let pill_proto::PartSpec::Secret { name, what, scope, secret_kind, label, fields, .. } = &found.spec else {
            return Err(Rejected::invalid("only a `secret` part takes a form"));
        };
        // The owner's assistant makes one for another thread's ask only
        // outside every sealed compartment, as `secrets.list { ask, part }`
        // reads its reach: a sealed project's asks stay its own.
        if others {
            let reach = crate::way_in::secret_ask_reach(&self.record, &row, *scope).await.map_err(|error| Rejected::Failed { error })?;
            if reach.sealed {
                return Err(Rejected::not_allowed("a sealed compartment's ask is answered in the app: no form link is made for it"));
            }
        }
        Ok(Ticket {
            title: row.title.clone(),
            what: what.clone(),
            requester,
            name: name.clone(),
            kind: secret_kind.unwrap_or_default(),
            label: label.clone(),
            fields: fields.clone(),
            scope: *scope,
            owner: None,
            ask: Some(row.id.clone()),
            part: Some(part.to_owned()),
            part_rev: Some(found.updated_rev),
            minted_by: actor.member().cloned(),
            ..Ticket::default()
        })
    }

    /// A link that takes the Vault password for one ask's part (VP-1): a
    /// `vault_unlock`, or a spend naming a card. The asking thread's own, or
    /// the owner's assistant's for any ask outside every sealed
    /// compartment, only while the owner lets his channels unlock.
    async fn ticket_for_unlock(&self, caller: &VaultCaller, actor: &Actor, ask: &AskId, part: &str, requester: String) -> Result<Ticket, Rejected> {
        let id = ask.clone();
        let row = self.record.read_fast(move |store| store.find::<pill_proto::Ask>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
        let row = row.ok_or_else(|| Rejected::invalid("no open ask by that id"))?;
        let others = caller.thread.as_ref().is_some_and(|thread| row.thread.as_ref() != Some(&thread.id));
        if others && !caller.assistant {
            return Err(Rejected::not_allowed("a thread makes an unlock link for its own ask alone"));
        }
        if others && crate::way_in::secret_ask_reach(&self.record, &row, None).await.map_err(|error| Rejected::Failed { error })?.sealed {
            return Err(Rejected::not_allowed("a sealed compartment's ask is answered in the app: no unlock link is made for it"));
        }
        let target = self.vault_unlock_target(ask, part, None, false).await?;
        self.channels_may_unlock().await?;
        let typed = self.keys.secret_typed(&target.secret).unwrap_or_default();
        Ok(Ticket {
            title: row.title.clone(),
            what: target.reason.clone(),
            requester,
            name: target.secret.clone(),
            kind: typed.kind,
            label: typed.label.clone(),
            ask: Some(row.id.clone()),
            part: Some(part.to_owned()),
            part_rev: Some(target.part_rev),
            minted_by: actor.member().cloned(),
            mode: SecretIntakeMode::VaultUnlock,
            action: Some(target.action),
            target: target.target,
            amount: target.amount,
            currency: target.currency,
            card_label: card_label(&typed),
            ..Ticket::default()
        })
    }

    /// Refused while the owner keeps unlocking to the app's Inbox.
    pub(crate) async fn channels_may_unlock(&self) -> Result<(), Rejected> {
        if self.vault_lock_settings().await?.channels_may_unlock {
            return Ok(());
        }
        Err(Rejected::not_allowed(crate::secret_intake::IN_THE_APP_ALONE))
    }

    /// A link that sets the Vault password for the first time (VP-1): the
    /// owner's, or his assistant's for him to open on a channel.
    fn ticket_for_setup(&self, caller: &VaultCaller, actor: &Actor, requester: String) -> Result<Ticket, Rejected> {
        if caller.thread.is_some() && !caller.assistant {
            return Err(Rejected::not_allowed("a Vault password is set up by the owner, or on a link his own assistant sends him"));
        }
        self.vault_password_offered()?;
        Ok(Ticket {
            title: "Set a Vault password".into(),
            requester,
            name: "vault-password".into(),
            minted_by: actor.member().cloned(),
            mode: SecretIntakeMode::VaultPasswordSetup,
            ..Ticket::default()
        })
    }

    async fn ticket_for_new(&self, caller: &VaultCaller, actor: &Actor, link: &v::SecretIntakeLink, requester: String) -> Result<Ticket, Rejected> {
        let name = name_checked(&self.keys, link.name.as_deref().unwrap_or_default())?;
        if self.keys.secret_names().iter().any(|(kept, _)| *kept == name) {
            return Err(Rejected::invalid(format!("a secret is kept under `{name}` already: ask for it under a new name")));
        }
        let kind = link.secret_kind.unwrap_or_default();
        if let Some(label) = &link.label {
            if !v::label_ok(label) {
                return Err(Rejected::invalid("a label is at most 80 characters on one line"));
            }
        }
        if !link.fields.is_empty() && kind != SecretKind::Custom {
            return Err(Rejected::invalid("`fields` only with `secret_kind: custom`"));
        }
        if kind == SecretKind::Custom && link.fields.is_empty() {
            return Err(Rejected::invalid("a `custom` secret's form names its `fields`"));
        }
        v::check_fields(&link.fields).map_err(Rejected::invalid)?;
        if link.what.chars().count() > pill_proto::ask::SECRET_WHAT_MOST {
            return Err(Rejected::invalid(format!("a `what` of at most {} characters", pill_proto::ask::SECRET_WHAT_MOST)));
        }
        // Whose a new one is: the asking thread's project unless it asks for
        // the workspace's from outside every sealed compartment.
        let owner = match &caller.thread {
            None => match link.scope {
                Some(SecretAskScope::Project) => return Err(Rejected::invalid("the member keeps a new one for the workspace: give no `scope`")),
                _ => SecretOwner::Workspace,
            },
            Some(thread) => {
                let row = thread.clone();
                let sealed = self.record.read(move |store| crate::reach::reaching(store, &row).map(|r| r.sealed())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
                match (&thread.project, link.scope) {
                    (Some(_), Some(SecretAskScope::Workspace)) if sealed => return Err(Rejected::not_allowed("a sealed compartment's thread keeps a new secret for its own project")),
                    (Some(_), Some(SecretAskScope::Workspace)) | (None, _) => SecretOwner::Workspace,
                    (Some(project), _) => SecretOwner::Project(project.clone()),
                }
            }
        };
        Ok(Ticket {
            title: link.label.clone().unwrap_or_else(|| format!("A secret for {name}")),
            what: link.what.clone(),
            requester,
            name,
            kind,
            label: link.label.clone(),
            fields: link.fields.clone(),
            scope: link.scope,
            owner: Some(owner.said()),
            ask: None,
            part: None,
            part_rev: None,
            minted_by: actor.member().cloned(),
            ..Ticket::default()
        })
    }
}

/// The one tab on one machine a fill names: its own `node`, or its
/// thread's. None where it names no tab, or no machine is known: such a
/// fill is refused further on.
fn fill_place(caller: &VaultCaller, node: Option<&pill_proto::NodeId>, target: Option<&str>) -> Option<Place> {
    let node = node.or_else(|| caller.thread.as_ref().and_then(|thread| thread.node.as_ref()))?;
    let target = target.map(str::trim).filter(|target| !target.is_empty())?;
    Some(Place { node: node.to_string(), target: target.to_owned() })
}

/// What an intake token is kept with in `keys.db`: the form's spec and
/// where its answer goes. Never a value.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Ticket {
    pub title: String,
    pub what: String,
    pub requester: String,
    pub name: String,
    pub kind: SecretKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<SecretFieldSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<SecretAskScope>,
    /// A new one's owner (`workspace`, `project:<id>`); none for an ask's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<AskId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    /// The part's revision at mint: one rewritten since is refused, so a
    /// value is never kept under a name or kind the form did not show.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part_rev: Option<pill_proto::Revision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minted_by: Option<pill_proto::MemberId>,
    /// What the form is for; one kept before modes were is an intake.
    #[serde(default, skip_serializing_if = "SecretIntakeMode::is_intake")]
    pub mode: SecretIntakeMode,
    /// An unlock's: the use, where, and a spend's amount and card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<v::VaultUnlockAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_label: Option<String>,
}

/// A card as a form shows it (`Visa 4242`), from its safe metadata.
fn card_label(typed: &Typed) -> Option<String> {
    let meta: v::CardMeta = serde_json::from_value(typed.meta.clone().filter(|_| typed.kind == SecretKind::Card)?).ok()?;
    let mut brand = meta.brand;
    if let Some(first) = brand.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    Some(format!("{brand} {}", meta.last4).trim().to_owned())
}

impl Ticket {
    pub(crate) fn owner(&self) -> SecretOwner {
        owner_of(self.owner.as_deref()).unwrap_or(SecretOwner::Workspace)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A cloud sandbox's link that says it fills a card, served as the hub
    /// serves one, on a card granted to the thread's project: the fill
    /// naming it is refused as a sandbox's before anything is unsealed, the
    /// hub never takes its word that it fills, and nothing of the card goes
    /// down its line (VC-4, Review #41679 P2).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_card_is_never_filled_through_a_cloud_sandboxs_link() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::{protocol::Role, Message};
        const PAN: &str = "4242424242424242";
        let dir = std::env::temp_dir().join(format!("pill-hub-vault-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = std::sync::Arc::new(crate::ManualClock::at(1_900_000_000_000));
        let mut config = crate::Config::at(&dir);
        config.master_key = Some(crate::keys::Kek::from_hex(&"01".repeat(32)).unwrap());
        let owner = crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = crate::Hub::start(config, clock).await.unwrap();
        let member = Actor::Member { member: owner };
        let send = |actor: Actor, name: &'static str, args: Value| {
            let way = hub.way.clone();
            async move { way.send(actor, None, name, args, vec![]).await }
        };
        let created = |applied: Applied| match applied.output {
            Output::Created { row } => row.id,
            other => panic!("{other:?}"),
        };
        let project = created(send(member.clone(), "project.create", json!({ "name": "Trips" })).await.unwrap());
        let thread = created(send(member.clone(), "thread.create", json!({ "project": project, "title": "Book a flight" })).await.unwrap());
        let card = json!({ "cardholder": "A Member", "number": PAN, "exp_month": 12, "exp_year": 2030, "cvv": "987" }).to_string();
        send(member.clone(), "secret.save", json!({ "name": "TRAVEL_CARD", "kind": "card", "value": card })).await.unwrap();
        send(member.clone(), "secret.set_policy", json!({ "secret": "TRAVEL_CARD", "projects": { project.as_str(): { "mode": "blanket" } } })).await.unwrap();

        // The link, saying it fills.
        let link: pill_proto::NodeId = pill_proto::IdGen::new().id(1);
        let (hub_end, sandbox_end) = tokio::io::duplex(1 << 20);
        let (hub_end, progress) = crate::nodes::Tracked::new(hub_end);
        let socket: crate::nodes::Socket = tokio_tungstenite::WebSocketStream::from_raw_socket(Box::new(hub_end) as Box<dyn crate::nodes::Line>, Role::Client, None).await;
        let mut sandbox = tokio_tungstenite::WebSocketStream::from_raw_socket(sandbox_end, Role::Server, None).await;
        let (welcomed_tx, welcomed_rx) = tokio::sync::oneshot::channel();
        let serving = {
            let (nodes, link, thread) = (hub.nodes.clone(), link.clone(), ThreadId::parse(&thread).unwrap());
            tokio::spawn(async move { nodes.serve_sandbox(link, thread, socket, progress, None, welcomed_tx, false, false, crate::config::VERSION).await })
        };
        let hello = json!({
            "frame": "hello", "wire": pill_proto::wire::WIRE_VERSION, "min_version": pill_proto::wire::WIRE_MIN_VERSION, "max_version": pill_proto::wire::WIRE_VERSION,
            "node": link, "key": "a-sandbox-link", "engine": "stand-in", "version": crate::config::VERSION,
            "features": ["durable_steer", v::VAULT_CARD_FILL_FEATURE, v::VAULT_SYNC_FEATURE, v::VAULT_LOGIN_FILL_FEATURE, v::VAULT_SYNC_JIT_FEATURE],
        });
        sandbox.send(Message::Text(hello.to_string())).await.unwrap();
        assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(10), welcomed_rx).await.expect("welcomed in time").unwrap(), Ok(crate::config::VERSION.to_owned()));
        assert!(hub.nodes.is_sandbox_link(&link), "a sandbox's link, connected");
        assert!(hub.nodes.says(&link, "durable_steer"), "its other features are taken");
        assert!(!hub.nodes.says(&link, v::VAULT_CARD_FILL_FEATURE), "its word that it fills is not");
        // Nor that it syncs, fills a login or fetches live (VS-1, VS-1R3).
        for feature in [v::VAULT_SYNC_FEATURE, v::VAULT_LOGIN_FILL_FEATURE, v::VAULT_SYNC_JIT_FEATURE] {
            assert!(!hub.nodes.says(&link, feature), "{feature}: not taken from a sandbox");
        }

        // The fill naming it: refused as a sandbox's.
        let fill = json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": link, "target": "T1", "selector": "#cc" });
        let refused = send(Actor::Thread { thread: ThreadId::parse(&thread).unwrap() }, "secret.card_fill", fill).await.expect_err("never into a sandbox");
        let said = refused.to_string();
        assert!(said.contains(NOT_A_MACHINE) && !said.contains(PAN), "{said}");
        // Nor into one the record does not keep: refused before its word is.
        let unknown: pill_proto::NodeId = pill_proto::IdGen::new().id(2);
        let fill = json!({ "card": "TRAVEL_CARD", "field": "card_number", "node": unknown, "target": "T1", "selector": "#cc" });
        let refused = send(Actor::Thread { thread: ThreadId::parse(&thread).unwrap() }, "secret.card_fill", fill).await.expect_err("never into an unknown node");
        assert!(refused.to_string().contains(NOT_A_MACHINE), "{refused}");
        // Nothing of the card goes down its line.
        let heard = tokio::time::timeout(std::time::Duration::from_millis(500), async {
            while let Some(Ok(message)) = sandbox.next().await {
                if let Message::Text(text) = message {
                    assert!(!text.contains("\"vault_card_fill\"") && !text.contains(PAN), "sent to the sandbox: {text}");
                }
            }
        })
        .await;
        assert!(heard.is_err(), "the line stays up, with nothing of the card on it");
        drop(sandbox);
        let _ = tokio::time::timeout(std::time::Duration::from_secs(10), serving).await;
        hub.stop().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rfc_6238_codes() {
        // RFC 6238 appendix B: the ASCII seeds, 8 digits, T0 = 0, 30 s.
        let sha1 = b"12345678901234567890";
        let sha256 = b"12345678901234567890123456789012";
        let sha512 = b"1234567890123456789012345678901234567890123456789012345678901234";
        for (time, one, two, five) in [
            (59u64, "94287082", "46119246", "90693936"),
            (1111111109, "07081804", "68084774", "25091201"),
            (1234567890, "89005924", "91819424", "93441116"),
            (20000000000, "65353130", "77737706", "47863826"),
        ] {
            assert_eq!(totp_at(sha1, time, 30, 8, Algo::Sha1), one, "{time}");
            assert_eq!(totp_at(sha256, time, 30, 8, Algo::Sha256), two, "{time}");
            assert_eq!(totp_at(sha512, time, 30, 8, Algo::Sha512), five, "{time}");
        }
        assert_eq!(totp_at(sha1, 59, 30, 6, Algo::Sha1), "287082");
    }

    #[test]
    fn base32_reads_any_case_and_padding() {
        // "12345678901234567890" in base32.
        let key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        assert_eq!(&**base32(key).unwrap(), b"12345678901234567890");
        assert_eq!(&**base32(&key.to_lowercase()).unwrap(), b"12345678901234567890");
        assert!(base32("not base32!").is_none());
    }

    #[test]
    fn a_card_is_checked_and_told_by_its_metadata_alone() {
        let parsed = parse(
            SecretKind::Card,
            r#"{"cardholder":"A Member","number":"4242 4242 4242 4242","exp_month":"12","exp_year":28,"cvv":"123"}"#,
            Some("Travel card"),
            &[],
        )
        .unwrap();
        let meta = parsed.typed.meta.clone().unwrap();
        assert_eq!(meta, json!({ "brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2028, "cardholder": "A Member" }));
        assert!(meta.get("number").is_none() && meta.get("cvv").is_none() && !meta.to_string().contains("4242424242424242"), "no number or code in it");
        assert_eq!(parsed.typed.label.as_deref(), Some("Travel card"));
        assert_eq!(&*card_field(&parsed.value, CardField::CardNumber).unwrap(), "4242424242424242");
        assert_eq!(&*card_field(&parsed.value, CardField::CardExpiry).unwrap(), "12/28");
        assert_eq!(&*card_field(&parsed.value, CardField::CardExpYear).unwrap(), "2028");
        assert_eq!(&*card_field(&parsed.value, CardField::CardCvv).unwrap(), "123");
        for (bad, why) in [
            (r#"{"number":"4242424242424241","exp_month":12,"exp_year":2028,"cvv":"123"}"#, "Luhn"),
            (r#"{"number":"4242424242424242","exp_month":13,"exp_year":2028,"cvv":"123"}"#, "expiry"),
            (r#"{"number":"4242424242424242","exp_month":12,"exp_year":2028,"cvv":"12"}"#, "3 or 4"),
            ("4242424242424242", "JSON object"),
        ] {
            let err = parse(SecretKind::Card, bad, None, &[]).err().expect(why);
            assert!(err.contains(why), "{err}");
            assert!(!err.contains("4242"), "a refusal never says the value: {err}");
        }
    }

    #[test]
    fn totp_keys_from_a_uri_a_bare_key_or_json() {
        let uri = "otpauth://totp/Example%20Co:member%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example%20Co&digits=6&period=30";
        let parsed = parse(SecretKind::Totp, uri, None, &[]).unwrap();
        assert_eq!(parsed.typed.meta.unwrap(), json!({ "issuer": "Example Co", "account": "member@example.com", "digits": 6, "period": 30 }));
        let (code, left) = totp_code(&parsed.value, 59_000).unwrap();
        assert_eq!((code.as_str(), left), ("287082", 1));
        assert!(parse(SecretKind::Totp, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", None, &[]).is_ok());
        assert!(parse(SecretKind::Totp, "otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", None, &[]).is_err());
        assert!(parse(SecretKind::Totp, "GEZDG", None, &[]).is_err(), "too short");
    }

    #[test]
    fn passwords_custom_fields_and_plain_values() {
        let parsed = parse(SecretKind::Password, r#"{"username":"me","password":"hunter2","url":"https://example.com"}"#, None, &[]).unwrap();
        assert_eq!(parsed.typed.meta.unwrap(), json!({ "username": "me", "url": "https://example.com/", "urls": ["https://example.com/"], "domains": ["example.com"] }));
        assert!(parse(SecretKind::Password, r#"{"username":"me"}"#, None, &[]).is_err());
        let spec = [SecretFieldSpec { key: "pin".into(), label: "PIN".into(), input: v::SecretFieldInput::Secret, required: true }];
        let parsed = parse(SecretKind::Custom, r#"{"fields":{"pin":"0000"}}"#, None, &spec).unwrap();
        assert_eq!(parsed.typed.meta.unwrap(), json!({ "field_keys": ["pin"] }));
        assert!(parse(SecretKind::Custom, r#"{"fields":{"other":"x"}}"#, None, &spec).is_err());
        assert!(parse(SecretKind::Custom, r#"{"fields":{"pin":" "}}"#, None, &spec).is_err());
        let plain = parse(SecretKind::ApiKey, "  sk-abc  \n", None, &[]).unwrap();
        assert_eq!(&*plain.value, "sk-abc");
        assert!(plain.typed.meta.is_none());
        assert!(parse(SecretKind::Generic, "x", Some("two\nlines"), &[]).is_err());
    }

    #[test]
    fn a_spend_is_approved_only_by_a_live_unlapsed_yes() {
        let owner = "mem_01JD0000000000000000000003";
        let part = |answer: Value| -> pill_proto::Part {
            serde_json::from_value(json!({
                "id": "pay",
                "spec": { "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": 25000, "currency": "EUR", "how_often": "once", "card": "CARD" },
                "answer": answer,
            }))
            .unwrap()
        };
        let yes = |extra: Value| {
            let mut answer = json!({ "value": { "kind": "yes" }, "by": owner, "at": 1_000, "through": "the app" });
            answer.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            answer
        };
        let approved = spend_approval(&part(yes(json!({}))), "CARD", 2_000, false).expect("approved");
        assert_eq!((approved.amount, approved.currency.as_str(), approved.by.as_str()), (Some(25000), "EUR", owner));
        assert!(spend_approval(&part(yes(json!({}))), "OTHER", 2_000, false).is_none(), "another card");
        assert!(spend_approval(&part(yes(json!({ "lapsed": "the item moved on" }))), "CARD", 2_000, false).is_none(), "lapsed");
        assert!(spend_approval(&part(yes(json!({}))), "CARD", 1_000 + SPEND_FILL_WINDOW_MS, false).is_none(), "past its lapse");
        // Four hours from the yes, to the millisecond.
        assert_eq!((SPEND_FILL_WINDOW_MS, pill_proto::vault::VAULT_UNLOCK_TTL_MS), (14_400_000, 14_400_000));
        for held in [30 * 60_000, 31 * 60_000, SPEND_FILL_WINDOW_MS - 1] {
            assert!(spend_approval(&part(yes(json!({}))), "CARD", 1_000 + held, false).is_some(), "{held} ms on");
        }
        // Its own lapse is kept to, sooner or later than that.
        for lapse in [60_000, 10 * SPEND_FILL_WINDOW_MS] {
            let mut own = part(yes(json!({})));
            let pill_proto::PartSpec::Spend { expires_at, .. } = &mut own.spec else { panic!("a spend") };
            *expires_at = Some(lapse);
            assert_eq!(spend_approval(&own, "CARD", lapse - 1, false).expect("held").expires_at, Some(lapse));
            assert!(spend_approval(&own, "CARD", lapse, false).is_none());
        }
        // The Vault password's yes is its unlock's, never counted here: with
        // the password turned off since, it pays for nothing more.
        assert!(spend_approval(&part(yes(json!({ "through": v::VAULT_UNLOCK_THROUGH }))), "CARD", 2_000, true).is_none(), "its unlock's");
        assert!(spend_approval(&part(yes(json!({ "through": "assistant" }))), "CARD", 2_000, false).is_none(), "the assistant's yes, channels not allowed");
        assert!(spend_approval(&part(yes(json!({ "through": "assistant" }))), "CARD", 2_000, true).is_some(), "the assistant's yes, channels allowed");
        assert!(spend_approval(&part(json!({ "value": { "kind": "no" }, "by": owner, "at": 1_000, "through": "the app" })), "CARD", 2_000, false).is_none(), "a no");
    }

    #[test]
    fn a_logins_yes_holds_four_hours() {
        const AT: i64 = 1_000;
        let part = |through: &str| -> pill_proto::Part {
            serde_json::from_value(json!({
                "id": "go",
                "spec": { "kind": "approve", "action": "Fill `SITE_LOGIN`.", "does": "Signs in once.", "where": "example.com", "undo": "Sign out." },
                "answer": { "value": { "kind": "yes" }, "by": "mem_01JD0000000000000000000003", "at": AT, "through": through },
            }))
            .unwrap()
        };
        for held in [0, 30 * 60_000, 31 * 60_000, SPEND_FILL_WINDOW_MS - 1] {
            assert!(login_approval(&part("the app"), "SITE_LOGIN", AT + held).is_some(), "{held} ms on");
        }
        assert!(login_approval(&part("the app"), "SITE_LOGIN", AT + SPEND_FILL_WINDOW_MS).is_none(), "past its lapse");
        assert!(login_approval(&part("the app"), "OTHER_LOGIN", AT).is_none(), "another login");
        assert!(login_approval(&part(ASSISTANT_THROUGH), "SITE_LOGIN", AT).is_none(), "never through a channel");
    }

    /// A hub's folder, its `keys.db` opened as often as a hub starts on it.
    struct Folder(std::path::PathBuf);

    impl Folder {
        fn new(name: &str) -> Folder {
            let dir = std::env::temp_dir().join(format!("pill-hub-approved-uses-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Folder(dir)
        }

        /// What a hub started now counts approvals with.
        fn uses(&self, now: i64) -> ApprovedUses {
            let kek = crate::keys::Kek::from_hex(&"07".repeat(32)).unwrap();
            let keys = Keys::open_with_key(&self.0.join("keys.db"), &self.0.join("local.key"), kek).unwrap();
            ApprovedUses::open(std::sync::Arc::new(keys), now).unwrap()
        }

        fn raw(&self) -> rusqlite::Connection {
            rusqlite::Connection::open(self.0.join("keys.db")).unwrap()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A restart gives nothing back: neither the uses, nor the window, nor
    /// the tab, as long as the approval could still be good.
    #[test]
    fn a_restart_never_forgets_what_an_approval_was_used_for() {
        const NOW: i64 = 1_900_000_000_000;
        let folder = Folder::new("restart");
        let ask = |n: u8| AskId::parse(&format!("ask_01JD00000000000000000000{n:02}")).unwrap();
        let tab = |target: &str| Place { node: "nod_a".into(), target: target.into() };
        let uses = folder.uses(NOW);
        for _ in 0..SPEND_FILLS_MOST {
            uses.spend_fill_counted(&ask(1), "pay", Some(&tab("T1")), None, NOW).unwrap();
            uses.login_use_counted(&ask(1), NOW).unwrap();
        }
        // One use each, in one tab.
        uses.spend_fill_counted(&ask(2), "pay", Some(&tab("T1")), None, NOW).unwrap();
        uses.spend_pinned(&ask(2), "pay", &tab("T1")).unwrap();
        uses.login_use_counted(&ask(2), NOW).unwrap();
        drop(uses);

        let uses = folder.uses(NOW + 60_000);
        assert!(uses.spend_fill_counted(&ask(1), "pay", Some(&tab("T1")), None, NOW + 60_000).unwrap_err().contains("filled already"));
        assert!(uses.login_use_counted(&ask(1), NOW + 60_000).unwrap_err().contains("used already"));
        // Its checkout goes on where it was, in its own tab alone.
        assert!(uses.spend_fill_counted(&ask(2), "pay", Some(&tab("T2")), None, NOW + 60_000).unwrap_err().contains("the one tab"));
        assert!(uses.spend_pinned(&ask(2), "pay", &tab("T2")).unwrap_err().contains("the one tab"));
        uses.spend_fill_counted(&ask(2), "pay", Some(&tab("T1")), None, NOW + 60_000).expect("its next field");
        uses.spend_pinned(&ask(2), "pay", &tab("T1")).expect("the same tab");
        uses.login_use_counted(&ask(2), NOW + 60_000).expect("its next use");
        drop(uses);

        // The window is the first use's, restarted or not.
        for later in [SPEND_CHECKOUT_MS + 1, 60 * 60_000, SPEND_FILL_WINDOW_MS] {
            let uses = folder.uses(NOW + later);
            for n in [1, 2] {
                assert!(uses.spend_fill_counted(&ask(n), "pay", Some(&tab("T1")), None, NOW + later).unwrap_err().contains("filled already"), "{later} ms on");
                assert!(uses.login_use_counted(&ask(n), NOW + later).unwrap_err().contains("used already"), "{later} ms on");
            }
        }
    }

    /// A spend with a lapse of its own, days off, is remembered until then.
    #[test]
    fn a_spend_is_remembered_as_long_as_it_could_be_paid_with() {
        const NOW: i64 = 1_900_000_000_000;
        const LAPSE: i64 = NOW + 3 * 24 * 60 * 60_000;
        let folder = Folder::new("own-lapse");
        let ask = AskId::parse("ask_01JD0000000000000000000071").unwrap();
        let tab = Place { node: "nod_a".into(), target: "T1".into() };
        folder.uses(NOW).spend_fill_counted(&ask, "pay", Some(&tab), Some(LAPSE), NOW).unwrap();
        for later in [NOW + SPEND_FILL_WINDOW_MS + 1, LAPSE - 1, LAPSE] {
            assert!(folder.uses(later).spend_fill_counted(&ask, "pay", Some(&tab), Some(LAPSE), later).unwrap_err().contains("filled already"), "{later}");
        }
    }

    /// What it was used for unread or unwritten, an approval is not used.
    #[test]
    fn an_approval_whose_uses_cannot_be_kept_is_refused() {
        const NOW: i64 = 1_900_000_000_000;
        let ask = AskId::parse("ask_01JD0000000000000000000071").unwrap();
        let tab = Place { node: "nod_a".into(), target: "T1".into() };
        let folder = Folder::new("unkept");
        let uses = folder.uses(NOW);
        uses.spend_fill_counted(&ask, "pay", Some(&tab), None, NOW).unwrap();
        folder.raw().execute("UPDATE vault_approved_use SET count = -1", []).unwrap();
        assert!(uses.spend_fill_counted(&ask, "pay", Some(&tab), None, NOW).unwrap_err().contains("could not be read or kept"));
        // Half a tab is no tab: it lets none in.
        folder.raw().execute("UPDATE vault_approved_use SET count = 1, node = 'nod_a', target = NULL", []).unwrap();
        assert!(uses.spend_pinned(&ask, "pay", &tab).unwrap_err().contains("the one tab"));
        folder.raw().execute_batch("DROP TABLE vault_approved_use").unwrap();
        for refused in [uses.spend_fill_counted(&ask, "pay", Some(&tab), None, NOW), uses.spend_pinned(&ask, "pay", &tab), uses.login_use_counted(&ask, NOW)] {
            assert!(refused.unwrap_err().contains("could not be read or kept"));
        }
    }

    /// A yes given to a hub that kept no uses holds the thirty minutes it
    /// had there: it may have been used, and nothing says so. One given
    /// since holds its four hours, however often the hub starts again.
    #[test]
    fn a_yes_from_before_uses_were_kept_holds_no_longer_than_it_did() {
        const NOW: i64 = 1_900_000_000_000;
        const MINUTE: i64 = 60_000;
        let folder = Folder::new("unrecorded");
        drop(folder.uses(NOW));
        let uses = folder.uses(NOW + 60 * MINUTE);
        let given = |at: i64, expires_at: Option<i64>| -> pill_proto::Part {
            serde_json::from_value(json!({
                "id": "pay",
                "spec": { "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": 25000, "currency": "EUR", "how_often": "once", "card": "CARD", "expires_at": expires_at },
                "answer": { "value": { "kind": "yes" }, "by": "mem_01JD0000000000000000000003", "at": at, "through": "the app" },
            }))
            .unwrap()
        };
        let before = given(NOW - 10 * MINUTE, None);
        assert!(uses.vouches_for(&before, NOW + 20 * MINUTE - 1));
        assert!(!uses.vouches_for(&before, NOW + 20 * MINUTE));
        assert!(uses.vouches_for(&given(NOW - 10 * MINUTE, Some(NOW + 600 * MINUTE)), NOW + 60 * MINUTE), "its own lapse");
        assert!(uses.vouches_for(&given(NOW, None), NOW + 239 * MINUTE), "given since");
    }

    /// Another thread's yes is a project's threads' only as it was given:
    /// for that project, with the ask in it still. One that does not say is
    /// nobody's but its asker's.
    #[test]
    fn a_yes_is_for_the_project_it_was_given_in() {
        let id = |n: u8| format!("prj_01JD00000000000000000000{n:02}");
        let ours = |approved: Value, ask_in: u8, by: Option<u8>| {
            let row: pill_proto::Ask = serde_json::from_value(json!({
                "id": "ask_01JD0000000000000000000001",
                "title": "Pay for the flight",
                "state": "open",
                "project": id(ask_in),
                "parts": [{
                    "id": "pay",
                    "spec": { "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": 25000, "currency": "EUR", "how_often": "once", "card": "CARD" },
                    "answer": { "value": { "kind": "yes" }, "at": 1_000, "through": "the app", "approved_for": approved },
                }],
                "raised": { "by": { "kind": "hub" }, "at": 1 },
                "rev": 1,
                "created_rev": 1,
            }))
            .unwrap();
            let by = by.map(|n| ProjectId::parse(&id(n)).unwrap());
            spend_approved_for(&row, &row.parts[0], by.as_ref())
        };
        let of = |n: u8| json!({ "kind": "project", "project": id(n) });
        assert!(ours(of(1), 1, Some(1)));
        assert!(!ours(of(1), 2, Some(2)) && !ours(of(1), 2, Some(1)) && !ours(of(1), 1, Some(2)) && !ours(of(1), 1, None));
        assert!(!ours(json!({ "kind": "workspace" }), 1, Some(1)) && !ours(json!({ "kind": "workspace" }), 1, None));
        assert!(!ours(Value::Null, 1, Some(1)) && !ours(Value::Null, 1, Some(2)) && !ours(Value::Null, 1, None));
    }

    /// Fills counted before either was let through to a machine: the first
    /// that is has the spend, and one counted for another tab is refused.
    /// One that never gets there pins nothing.
    #[test]
    fn a_spend_is_pinned_by_the_first_fill_let_through() {
        const NOW: i64 = 1_900_000_000_000;
        let folder = Folder::new("pinned");
        let uses = folder.uses(NOW);
        let ask = AskId::parse("ask_01JD0000000000000000000071").unwrap();
        let tab = |target: &str| Place { node: "nod_a".into(), target: target.into() };
        assert!(uses.spend_pinned(&ask, "pay", &tab("T1")).unwrap_err().contains("filled already"), "never counted");
        for target in ["T1", "T2", "T3"] {
            uses.spend_fill_counted(&ask, "pay", Some(&tab(target)), None, NOW).expect("none pinned yet");
        }
        uses.spend_pinned(&ask, "pay", &tab("T2")).expect("the first let through");
        assert!(uses.spend_pinned(&ask, "pay", &tab("T1")).unwrap_err().contains("the one tab"));
        uses.spend_pinned(&ask, "pay", &tab("T2")).expect("its next field");
        assert!(uses.spend_fill_counted(&ask, "pay", Some(&tab("T1")), None, NOW).unwrap_err().contains("the one tab"));
        // Three counted before, and none for the refused.
        assert_eq!((0..10).filter(|_| uses.spend_fill_counted(&ask, "pay", Some(&tab("T2")), None, NOW).is_ok()).count(), 7);
    }

    /// One hub's approvals: ten uses, within five minutes of the first,
    /// each window's last millisecond in it; forgotten once four hours have
    /// passed.
    #[test]
    fn an_approvals_uses_end_with_their_count_and_their_window() {
        const NOW: i64 = 1_900_000_000_000;
        let asks = ["ask_01JD0000000000000000000071", "ask_01JD0000000000000000000072"].map(|id| AskId::parse(id).unwrap());
        let tab = Place { node: "nod_a".into(), target: "T1".into() };
        type Count<'a> = &'a dyn Fn(&ApprovedUses, &AskId, i64) -> Result<(), String>;
        let spend: Count = &|uses, ask, now| uses.spend_fill_counted(ask, "pay", Some(&tab), None, now);
        let login: Count = &|uses, ask, now| uses.login_use_counted(ask, now);
        for (count, name) in [(spend, "ends-spend"), (login, "ends-login")] {
            let folder = Folder::new(name);
            let uses = folder.uses(NOW);
            assert_eq!((0..12).filter(|_| count(&uses, &asks[0], NOW).is_ok()).count(), 10);
            // Another ask has its own.
            count(&uses, &asks[1], NOW).expect("its first");
            count(&uses, &asks[1], NOW + SPEND_CHECKOUT_MS).expect("in its window");
            assert!(count(&uses, &asks[1], NOW + SPEND_CHECKOUT_MS + 1).unwrap_err().contains("already"));
            for ask in &asks {
                assert!(count(&uses, ask, NOW + SPEND_FILL_WINDOW_MS).unwrap_err().contains("already"), "still kept");
            }
            count(&uses, &asks[0], NOW + SPEND_FILL_WINDOW_MS + 1).expect("forgotten, and begun again");
        }
        // What is past its lapse is let go, not only passed over.
        let folder = Folder::new("let-go");
        let uses = folder.uses(NOW);
        for ask in &asks {
            spend(&uses, ask, NOW).unwrap();
            login(&uses, ask, NOW).unwrap();
        }
        let third = AskId::parse("ask_01JD0000000000000000000073").unwrap();
        spend(&uses, &third, NOW + SPEND_FILL_WINDOW_MS + 1).unwrap();
        login(&uses, &third, NOW + SPEND_FILL_WINDOW_MS + 1).unwrap();
        let left = |kind: &str| -> i64 { folder.raw().query_row("SELECT count(*) FROM vault_approved_use WHERE kind = ?1", [kind], |row| row.get(0)).unwrap() };
        assert_eq!((left("spend"), left("login")), (1, 1));
    }

    /// Two hubs in one process, their clocks apart: neither lets go of, nor
    /// counts, what the other's approvals were used for, though the asks
    /// have one id.
    #[test]
    fn one_hubs_clock_never_forgets_anothers_uses() {
        const NOW: i64 = 1_900_000_000_000;
        const LATER: i64 = NOW + 2 * SPEND_FILL_WINDOW_MS;
        let ask = AskId::parse("ask_01JD0000000000000000000071").unwrap();
        let tab = |target: &str| Place { node: "nod_a".into(), target: target.into() };
        let (one, other) = (Folder::new("early"), Folder::new("late"));
        let (early, late) = (one.uses(NOW), other.uses(LATER));
        for _ in 0..SPEND_FILLS_MOST {
            early.spend_fill_counted(&ask, "pay", Some(&tab("T1")), None, NOW).unwrap();
            early.login_use_counted(&ask, NOW).unwrap();
        }
        early.spend_pinned(&ask, "pay", &tab("T1")).unwrap();
        // The other's are all there still, and its tab is its own.
        for _ in 0..SPEND_FILLS_MOST {
            late.spend_fill_counted(&ask, "pay", Some(&tab("T2")), None, LATER).unwrap();
            late.login_use_counted(&ask, LATER).unwrap();
        }
        late.spend_pinned(&ask, "pay", &tab("T2")).unwrap();
        // Each is as used up as it was, and pinned where it was.
        for (uses, now, mine, other) in [(&early, NOW, "T1", "T2"), (&late, LATER, "T2", "T1")] {
            assert!(uses.spend_fill_counted(&ask, "pay", Some(&tab(mine)), None, now).unwrap_err().contains("filled already"));
            assert!(uses.login_use_counted(&ask, now).unwrap_err().contains("used already"));
            uses.spend_pinned(&ask, "pay", &tab(mine)).unwrap();
            assert!(uses.spend_pinned(&ask, "pay", &tab(other)).unwrap_err().contains("the one tab"));
        }
    }

    /// A part no longer asked is never a fill's, though it holds a yes: not
    /// by its id, not with none named, and never stood in for by one whose
    /// id differs by its spaces.
    #[test]
    fn a_part_no_longer_asked_is_never_named() {
        let spend = |id: &str, option: &str| {
            json!({
                "id": id,
                "spec": { "kind": "spend", "vendor": "An airline", "item": "A flight", "amount": 25000, "currency": "EUR", "how_often": "once", "card": "CARD" },
                "answer": { "value": { "kind": "yes" }, "by": "mem_01JD0000000000000000000003", "at": 1_000, "through": "the app" },
                "when": { "selected": { "part": "plan", "option": option } },
            })
        };
        let row = |chosen: &str| -> pill_proto::Ask {
            serde_json::from_value(json!({
                "id": "ask_01JD0000000000000000000001",
                "title": "Pay for the flight",
                "state": "answered",
                "parts": [
                    {
                        "id": "plan",
                        "spec": { "kind": "choice", "question": "Which fare?", "options": [{ "id": "saver", "label": "Saver", "consequence": "No changes." }, { "id": "flex", "label": "Flex", "consequence": "Free changes." }] },
                        "answer": { "value": { "kind": "chosen", "options": [chosen] }, "by": "mem_01JD0000000000000000000003", "at": 1_000, "through": "the app" },
                    },
                    spend("pay", "saver"),
                    spend(" pay", "flex"),
                ],
                "raised": { "by": { "kind": "hub" }, "at": 1 },
                "rev": 1,
                "created_rev": 1,
            }))
            .unwrap()
        };
        let named = |chosen: &str, part: Option<&str>| -> Vec<String> { parts_named(&row(chosen), part).unwrap().iter().map(|part| part.id.clone()).collect() };
        assert_eq!(named("saver", None), ["plan", "pay"]);
        assert_eq!(named("flex", None), ["plan", " pay"]);
        assert_eq!(named("saver", Some("pay")), ["pay"]);
        assert!(named("flex", Some("pay")).is_empty() && named("saver", Some(" pay")).is_empty(), "the very id named is not asked now");
        assert_eq!(named("flex", Some("pay ")), [" pay"], "neither's very id: the one asked now");
    }

    /// A spend approved with no amount holds a fill to its currency, and
    /// none that says what it pays.
    #[test]
    fn a_spend_with_no_amount_fits_no_fill_that_names_one() {
        let its = |amount: Option<i64>, currency: &str| SpendApproval { amount, currency: currency.into(), by: pill_proto::MemberId::parse("mem_01JD0000000000000000000003").unwrap(), expires_at: None };
        let fill = |extra: Value| -> v::SecretCardFill {
            let mut args = json!({ "card": "CARD", "field": "card_cvv" });
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(args).unwrap()
        };
        let one = [("open", its(None, "EUR"))];
        assert_eq!(spend_part_for(&one, &fill(json!({}))).unwrap(), "open");
        assert_eq!(spend_part_for(&one, &fill(json!({ "currency": "eur" }))).unwrap(), "open");
        assert!(spend_part_for(&one, &fill(json!({ "amount_minor": 1, "currency": "EUR" }))).is_err());
        let two = [("open", its(None, "EUR")), ("set", its(Some(500), "EUR"))];
        assert_eq!(spend_part_for(&two, &fill(json!({ "amount_minor": 500, "currency": "EUR" }))).unwrap(), "set");
        let said = format!("{:?}", spend_part_for(&two, &fill(json!({ "currency": "EUR" }))).unwrap_err());
        assert!(said.contains("`open` (no amount, EUR), `set` (500 EUR)"), "{said}");
    }

    /// Where a live fetch is done (`item_sealed`), past every check before
    /// it: whether its caller is in an Isolated VM unread, a machine pool's
    /// is refused as unread, never taken for a caller outside one, and the
    /// hub's own goes on. One read as outside goes on to the pool.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_live_fetch_for_a_caller_unread_never_goes_to_a_machine() {
        let dir = std::env::temp_dir().join(format!("pill-hub-vault-vm-unread-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = std::sync::Arc::new(crate::ManualClock::at(1_900_000_000_000));
        let mut config = crate::Config::at(&dir);
        config.master_key = Some(crate::keys::Kek::from_hex(&"04".repeat(32)).unwrap());
        let owner = crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = crate::Hub::start(config, clock).await.unwrap();
        let way = hub.way.clone();
        let send = |name: &'static str, args: Value| {
            let (way, actor) = (way.clone(), Actor::Member { member: owner.clone() });
            async move { way.send(actor, None, name, args, vec![]).await.unwrap_or_else(|refused| panic!("{name}: {refused:?}")).output }
        };
        let Output::Created { row: node } = send("node.pair", json!({ "name": "the laptop", "public_key": format!("sha256:{}", "cd".repeat(32)) })).await else { panic!() };
        let Output::Created { row: project } = send("project.create", json!({ "name": "Site" })).await else { panic!() };
        let Output::Created { row: thread } = send("thread.create", json!({ "project": project.id, "title": "Read a code" })).await else { panic!() };
        let Output::VaultSourceKept { id } = send("vault.source_add", json!({ "provider": "dashlane", "label": "Dashlane", "locality": "machine_pool", "machine_pool": [node.id], "mode": "jit_metadata", "schedule": { "every": "manual" }, "credential": "dcli-0123456789" })).await else { panic!() };
        let prov = crate::keys::synced::Provenance { source_id: id.clone(), external_id: "d1".into(), ..Default::default() };
        way.keys.put_synced_secret("dl/codes", &json!({ "kind": "jit" }).to_string(), 1, &Typed { kind: SecretKind::Totp, ..Default::default() }, &prov).unwrap();

        let row = hub.record.read(move |store| store.find::<Thread>(&thread.id)).await.unwrap().unwrap();
        let outside = VaultCaller { thread: Some(row.clone()), assistant: false };
        let unread = VaultCaller { thread: Some(Thread { id: pill_proto::IdGen::new().id(3), ..row }), assistant: false };
        let refused = way.item_sealed(&unread, "dl/codes", Some(&prov), None, None).await.expect_err("unread: refused");
        assert!(matches!(&refused, Rejected::Failed { error } if error.contains("does not exist")), "{refused:?}");
        let away = way.item_sealed(&outside, "dl/codes", Some(&prov), None, None).await.expect_err("no machine is on");
        assert!(away.to_string().contains("machine_away"), "it went looking for the machine: {away}");
        let mut source = way.vault_source(&id).await.unwrap();
        let unread = unread.thread.as_ref().map(|thread| &thread.id);
        assert!(way.fetches_from_outside_a_vm(unread, &source).await.is_err());
        source.locality = v::SyncLocality::Hub;
        way.fetches_from_outside_a_vm(unread, &source).await.expect("the hub's own reaches no machine");
        hub.stop().await;
    }

    #[test]
    fn the_local_import_sends_a_checked_value_and_refuses_a_bad_one_before_sending() {
        let card = r#"{"cardholder":"A Member","number":"4242424242424242","exp_month":12,"exp_year":2028,"cvv":"123"}"#;
        let caller = json!({ "kind": "member" });
        let request = import_request(&caller, "TRAVEL_CARD", "card", Some("Travel"), None, false, card.as_bytes()).unwrap();
        let request: Value = serde_json::from_str(&request).unwrap();
        assert_eq!((request["do"].as_str(), request["name"].as_str()), (Some("command"), Some("secret.save")));
        assert_eq!(request["args"]["kind"], "card");
        assert_eq!(request["args"]["name"], "TRAVEL_CARD");
        let save: v::SecretSave = serde_json::from_value(request["args"].clone()).unwrap();
        assert!(save.value.is_some(), "the hub reads the value from `value`");
        let err = import_request(&caller, "TRAVEL_CARD", "card", None, None, false, r#"{"number":"4242424242424241"}"#.as_bytes()).unwrap_err();
        assert!(err.starts_with("refused:") && !err.contains("4242"), "{err}");
        assert!(import_request(&caller, "X", "nope", None, None, false, "v".as_bytes()).is_err());
    }
}
