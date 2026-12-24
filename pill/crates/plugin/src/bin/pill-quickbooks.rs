//! `pill-quickbooks`: QuickBooks Online's Accounting API (v3) for the
//! built-in QuickBooks integration (`dev.pill.quickbooks`), signed in by
//! the hub, with no webhook anywhere.
//!
//! - **Signed in by the hub.** It reads a short-lived access token from
//!   `QBO_ACCESS_TOKEN` and the company it is for from `QBO_REALM_ID` (the
//!   hub hands the two over together and renews the token), and which of
//!   Intuit's environments from `QBO_ENV`. It keeps nothing: no token, no
//!   cache. The token goes to Intuit's own hosts alone ([`Base::of`]).
//! - **Levels by subcommand.** The manifest's `tier_subcommands` name each
//!   command by its first words, so they always come first: a flag before
//!   them is refused.
//! - **Writes that say what they do.** `--dry-run` prints the request and
//!   sends none. A create that names an `Id` is refused (to QuickBooks it is
//!   an update). An update sends only what changes, or, for a record
//!   QuickBooks replaces whole, the record as it is with the change laid
//!   over it, so nothing left out is blanked. Each write carries a
//!   `requestid`, said in its answer and in its error: sent again with it,
//!   QuickBooks makes the write once.
//! - **Intuit's own id of a request** (`intuit_tid`) is in every answer and
//!   error, and on stderr when a call fails: what Intuit's support asks for.
//!
//! Output is one JSON object on stdout: `{"data": ..., "intuit_tid": ...}`,
//! or `{"error": ..., "status": ..., "intuit_tid": ..., "faults": [...]}`
//! with a non-zero exit (`2` a usage error, `3` signed out, `4` rate
//! limited, `1` else). Stderr says the error with nothing of a record's in
//! it. No token is ever printed.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper_util::rt::TokioIo;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

const TOKEN_ENV: &str = "QBO_ACCESS_TOKEN";
const REALM_ENV: &str = "QBO_REALM_ID";
const ENV_ENV: &str = "QBO_ENV";
/// Another address of the API, for tests: Intuit's own hosts, or
/// `http://127.0.0.1:<port>`.
const BASE_ENV: &str = "QBO_API_BASE";
/// The API's minor version every call asks for.
const MINOR_VERSION: &str = "75";
const AGENT: &str = concat!("pill-quickbooks/", env!("CARGO_PKG_VERSION"));
/// The longest answer read.
const ANSWER_MOST: usize = 16 << 20;
/// How long one step of a request may take (a report may take a while).
const WAIT: Duration = Duration::from_secs(45);
/// The most records one list gives, QuickBooks' own.
const LIST_MOST: usize = 1000;
/// The longest `requestid` QuickBooks takes.
const REQUEST_ID_MOST: usize = 50;

const USAGE: &str = "usage: pill-quickbooks <command> [options]
reading:
  check                                   whether the sign-in works
  company info | company preferences
  query \"<SELECT ...>\"                    QuickBooks' own query language
  <records> list [--where \"<...>\"] [--order-by \"<...>\"] [--limit N] [--start N]
  <records> get <ID>
      records: accounts customers vendors invoices estimates bills payments
               salesreceipts purchases items
  reports <NAME> [--start-date D] [--end-date D] [--report-date D]
                 [--accounting-method Cash|Accrual] [--summarize-by Month|...]
      ProfitAndLoss BalanceSheet CashFlow TrialBalance GeneralLedger
      AgedReceivables AgedPayables ...
writing (Standard):
  customers|vendors create|update <ID>    --display-name --given-name --family-name
                                          --company --email --phone (--notes)
  invoices|estimates create|update <ID>   --customer-id --email --memo --doc-number
                                          --txn-date --due-date|--expiry-date
                                          one line: --amount --item-id --description
  invoices send <ID> [--to EMAIL]
  bills create|update <ID>                --vendor-id --memo --doc-number --txn-date --due-date
                                          one line: --amount --account-id --description
  payments create                         --customer-id --amount [--invoice-id]
                                          --ref-number --txn-date --memo
  purchases create                        --payment-type Cash|Check|CreditCard --account-id
                                          --expense-account-id --amount [--vendor-id]
                                          --description --doc-number --txn-date --memo
  items create                            --name --type Service|NonInventory|Inventory
                                          --income-account-id --expense-account-id
                                          --unit-price --description --sku
  each also takes --json '<object>' (QuickBooks' own fields; flags are laid over
  it), --dry-run and --request-id ID; an update, --sync-token N
removing (Admin):
  invoices void|delete <ID>    payments void|delete <ID>
  bills delete <ID>    purchases delete <ID>    estimates delete <ID>
      [--dry-run] [--sync-token N] [--request-id ID]
dates are YYYY-MM-DD; every command prints JSON";

// ----------------------------------------------------------------- records

/// One kind of record: its command, its place in the API and its name there.
#[derive(Debug, PartialEq, Eq)]
pub struct Kind {
    pub word: &'static str,
    pub path: &'static str,
    pub name: &'static str,
    pub verbs: &'static [&'static str],
    /// An update replaces the record whole: what it leaves out is blanked.
    pub whole: bool,
}

const fn kind(word: &'static str, path: &'static str, name: &'static str, verbs: &'static [&'static str], whole: bool) -> Kind {
    Kind { word, path, name, verbs, whole }
}

/// Every kind, and what may be done with it beside `list` and `get`.
pub const KINDS: [Kind; 10] = [
    kind("accounts", "account", "Account", &[], false),
    kind("customers", "customer", "Customer", &["create", "update"], false),
    kind("vendors", "vendor", "Vendor", &["create", "update"], true),
    kind("invoices", "invoice", "Invoice", &["create", "update", "send", "void", "delete"], false),
    kind("estimates", "estimate", "Estimate", &["create", "update", "delete"], false),
    kind("bills", "bill", "Bill", &["create", "update", "delete"], true),
    kind("payments", "payment", "Payment", &["create", "void", "delete"], false),
    kind("salesreceipts", "salesreceipt", "SalesReceipt", &[], false),
    kind("purchases", "purchase", "Purchase", &["create", "delete"], false),
    kind("items", "item", "Item", &["create"], false),
];

/// The one kind that is sent.
const INVOICES: &Kind = &KINDS[3];

/// The flags a create or an update of a kind takes, beside `--json`,
/// `--dry-run`, `--request-id` and an update's `--sync-token`.
fn record_flags(kind: &Kind, update: bool) -> Vec<&'static str> {
    let (own, line): (&[&str], &[&str]) = match kind.word {
        "customers" => (&["--display-name", "--given-name", "--family-name", "--company", "--email", "--phone", "--notes"], &[]),
        "vendors" => (&["--display-name", "--given-name", "--family-name", "--company", "--email", "--phone"], &[]),
        "invoices" => (&["--customer-id", "--email", "--memo", "--doc-number", "--txn-date", "--due-date"], &["--amount", "--item-id", "--description"]),
        "estimates" => (&["--customer-id", "--email", "--memo", "--doc-number", "--txn-date", "--expiry-date"], &["--amount", "--item-id", "--description"]),
        "bills" => (&["--vendor-id", "--memo", "--doc-number", "--txn-date", "--due-date"], &["--amount", "--account-id", "--description"]),
        "payments" => (&["--customer-id", "--amount", "--invoice-id", "--ref-number", "--txn-date", "--memo"], &[]),
        "purchases" => (&["--payment-type", "--account-id", "--vendor-id", "--memo", "--doc-number", "--txn-date"], &["--amount", "--expense-account-id", "--description"]),
        "items" => (&["--name", "--type", "--income-account-id", "--expense-account-id", "--unit-price", "--description", "--sku"], &[]),
        _ => (&[], &[]),
    };
    // One line's flags would put that line in the place of every line there
    // is: an update gives its lines whole, in `--json`.
    own.iter().chain(if update { &[] } else { line }).copied().collect()
}

/// What a create cannot go without, by QuickBooks' own names.
fn needed(kind: &Kind) -> &'static [&'static str] {
    match kind.word {
        "invoices" | "estimates" => &["CustomerRef", "Line"],
        "bills" => &["VendorRef", "Line"],
        "payments" => &["CustomerRef", "TotalAmt"],
        "purchases" => &["PaymentType", "AccountRef", "Line"],
        "items" => &["Name", "Type"],
        _ => &[],
    }
}

// --------------------------------------------------------------- arguments

/// How a write is sent: only shown, against which version of the record, and
/// under which `requestid`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct How {
    pub dry_run: bool,
    pub sync_token: Option<String>,
    pub request_id: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum Cmd {
    Check,
    CompanyInfo,
    Preferences,
    Query { sql: String },
    List { kind: &'static Kind, sql: String, start: usize, limit: usize },
    Get { kind: &'static Kind, id: String },
    Report { name: String, params: Vec<(&'static str, String)> },
    Create { kind: &'static Kind, body: Map<String, Value>, how: How },
    Update { kind: &'static Kind, id: String, change: Map<String, Value>, how: How },
    Send { id: String, to: Option<String>, how: How },
    /// `void` or `delete`.
    Remove { kind: &'static Kind, id: String, void: bool, how: How },
}

/// What a usage error says.
#[derive(Debug, PartialEq, Eq)]
pub struct Usage(pub String);

fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b':'))
}

/// A calendar date, `YYYY-MM-DD`.
fn date_ok(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' || !bytes.iter().enumerate().all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit()) {
        return false;
    }
    let (year, month, day): (u32, u32, u32) = (text[..4].parse().unwrap_or(0), text[5..7].parse().unwrap_or(0), text[8..].parse().unwrap_or(0));
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    (1..=days).contains(&day)
}

/// An amount as QuickBooks keeps one: digits, and up to `places` more after a
/// point.
fn amount(text: &str, places: usize) -> Option<Value> {
    let (whole, part) = text.split_once('.').unwrap_or((text, "0"));
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || !digits(part) || whole.len() > 11 || part.len() > places {
        return None;
    }
    let number: f64 = text.parse().ok()?;
    if part.bytes().all(|b| b == b'0') {
        return Some(json!(whole.parse::<u64>().ok()?));
    }
    Some(json!(number))
}

/// The options after a command's words, read.
struct Flags<'a> {
    values: BTreeMap<&'a str, &'a str>,
    dry_run: bool,
}

impl<'a> Flags<'a> {
    fn get(&self, name: &str) -> Option<&'a str> {
        self.values.get(name).copied()
    }
}

/// The words after the program's name, read. A command's words come first,
/// before any flag: the level that allows a call is told by them.
pub fn parse_args(args: &[String]) -> Result<Cmd, Usage> {
    let usage = |why: String| Usage(format!("{why}\n{USAGE}"));
    let words: Vec<&str> = args.iter().map(String::as_str).take_while(|arg| !arg.starts_with("--")).collect();
    let mut flags = Flags { values: BTreeMap::new(), dry_run: false };
    let mut rest = args[words.len()..].iter().map(String::as_str);
    while let Some(arg) = rest.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((name, value)) if name.starts_with("--") => (name, Some(value)),
            _ => (arg, None),
        };
        if !name.starts_with("--") || name.len() < 3 {
            return Err(usage(format!("{name:?} comes after an option: the command and its ID come first")));
        }
        if name == "--dry-run" {
            if inline.is_some() || flags.dry_run {
                return Err(usage("--dry-run is given once, with no value".into()));
            }
            flags.dry_run = true;
            continue;
        }
        let value = match inline {
            Some(value) => value,
            None => rest.next().ok_or_else(|| usage(format!("{name} needs a value")))?,
        };
        if flags.values.insert(name, value).is_some() {
            return Err(usage(format!("{name} is given twice")));
        }
    }
    let count = |n: usize| if words.len() > n { Err(usage(format!("{:?} is one word too many", words[n]))) } else { Ok(()) };
    let allowed = |names: &[&str], dry_run: bool| -> Result<(), Usage> {
        if flags.dry_run && !dry_run {
            return Err(usage(format!("--dry-run is for a write, and {} is none", words.join(" "))));
        }
        match flags.values.keys().find(|flag| !names.contains(flag)) {
            Some(flag) => Err(usage(format!("{flag} is not an option of {}", words.iter().take(2).copied().collect::<Vec<_>>().join(" ")))),
            None => Ok(()),
        }
    };
    let number = |name: &str, most: usize, default: usize| match flags.get(name) {
        None => Ok(default),
        Some(value) => value.parse::<usize>().ok().filter(|n| (1..=most).contains(n)).ok_or_else(|| usage(format!("{name} is a number from 1 to {most}"))),
    };
    let id = |what: &str| match words.get(2) {
        Some(id) if id_ok(id) => Ok((*id).to_owned()),
        Some(id) => Err(usage(format!("{id:?} is not the ID of one of the {what}"))),
        None => Err(usage(format!("name the ID of one of the {what}"))),
    };
    let how = || -> Result<How, Usage> {
        let sync_token = flags.get("--sync-token");
        if sync_token.is_some_and(|token| token.is_empty() || token.len() > 20 || !token.bytes().all(|b| b.is_ascii_digit())) {
            return Err(usage("--sync-token is the record's SyncToken, a number".into()));
        }
        let request_id = flags.get("--request-id");
        if request_id.is_some_and(|id| id.is_empty() || id.len() > REQUEST_ID_MOST || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))) {
            return Err(usage(format!("--request-id is up to {REQUEST_ID_MOST} letters, digits, - and _")));
        }
        Ok(How { dry_run: flags.dry_run, sync_token: sync_token.map(str::to_owned), request_id: request_id.map(str::to_owned) })
    };
    match words.as_slice() {
        [] => Err(usage("name a command first, before any option".into())),
        ["check", ..] => {
            allowed(&[], false)?;
            count(1)?;
            Ok(Cmd::Check)
        }
        ["company", what @ ("info" | "preferences"), ..] => {
            allowed(&[], false)?;
            count(2)?;
            Ok(if *what == "info" { Cmd::CompanyInfo } else { Cmd::Preferences })
        }
        ["query", rest @ ..] => {
            allowed(&[], false)?;
            count(2)?;
            let sql = rest.first().map(|sql| sql.trim()).unwrap_or_default();
            // Never cut inside a character: `get` gives none there.
            if !(sql.get(..6).is_some_and(|head| head.eq_ignore_ascii_case("select")) && sql[6..].starts_with(char::is_whitespace)) {
                return Err(usage("query takes one SELECT, in quotes".into()));
            }
            Ok(Cmd::Query { sql: sql.to_owned() })
        }
        ["reports", rest @ ..] => {
            allowed(&["--start-date", "--end-date", "--report-date", "--accounting-method", "--summarize-by"], false)?;
            count(2)?;
            let name = rest.first().filter(|name| (1..=60).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphabetic())).ok_or_else(|| usage("name the report, such as ProfitAndLoss".into()))?;
            let mut params = Vec::new();
            for (flag, param) in [("--start-date", "start_date"), ("--end-date", "end_date"), ("--report-date", "report_date")] {
                if let Some(date) = flags.get(flag) {
                    if !date_ok(date) {
                        return Err(usage(format!("{flag} is a date, YYYY-MM-DD")));
                    }
                    params.push((param, date.to_owned()));
                }
            }
            if let Some(method) = flags.get("--accounting-method") {
                let method = ["Cash", "Accrual"].into_iter().find(|known| known.eq_ignore_ascii_case(method)).ok_or_else(|| usage("--accounting-method is Cash or Accrual".into()))?;
                params.push(("accounting_method", method.to_owned()));
            }
            if let Some(by) = flags.get("--summarize-by") {
                if by.is_empty() || by.len() > 40 || !by.bytes().all(|b| b.is_ascii_alphabetic()) {
                    return Err(usage("--summarize-by is one word, such as Month".into()));
                }
                params.push(("summarize_column_by", by.to_owned()));
            }
            Ok(Cmd::Report { name: (*name).to_owned(), params })
        }
        [word, rest @ ..] => {
            let kind = KINDS.iter().find(|kind| kind.word == *word).ok_or_else(|| usage(format!("{word:?} is not a command")))?;
            let verb = rest.first().copied().ok_or_else(|| usage(format!("say what to do with {word}")))?;
            if !["list", "get"].contains(&verb) && !kind.verbs.contains(&verb) {
                return Err(usage(format!("{word} has no {verb:?}")));
            }
            match verb {
                "list" => {
                    allowed(&["--where", "--order-by", "--limit", "--start"], false)?;
                    count(2)?;
                    let (start, limit) = (number("--start", 10_000_000, 1)?, number("--limit", LIST_MOST, 100)?);
                    let clause = |flag: &str, word: &str| flags.get(flag).map(str::trim).filter(|text| !text.is_empty()).map(|text| format!(" {word} {text}")).unwrap_or_default();
                    let sql = format!("SELECT * FROM {}{}{} STARTPOSITION {start} MAXRESULTS {limit}", kind.name, clause("--where", "WHERE"), clause("--order-by", "ORDERBY"));
                    Ok(Cmd::List { kind, sql, start, limit })
                }
                "get" => {
                    allowed(&[], false)?;
                    count(3)?;
                    Ok(Cmd::Get { kind, id: id(word)? })
                }
                "create" | "update" => {
                    let update = verb == "update";
                    let own = record_flags(kind, update);
                    let shared: &[&str] = if update { &["--json", "--request-id", "--sync-token"] } else { &["--json", "--request-id"] };
                    allowed(&own.iter().chain(shared).copied().collect::<Vec<_>>(), true)?;
                    count(if update { 3 } else { 2 })?;
                    let mut body = match flags.get("--json") {
                        None => Map::new(),
                        Some(text) => match serde_json::from_str::<Value>(text) {
                            Ok(Value::Object(map)) => map,
                            _ => return Err(usage("--json is one JSON object".into())),
                        },
                    };
                    for (key, value) in body_of(kind, &flags).map_err(usage)? {
                        body.insert(key, value);
                    }
                    if body.is_empty() {
                        return Err(usage(format!("say what the {} holds: its options, or --json", kind.path)));
                    }
                    let how = how()?;
                    // How a record is named and versioned is the command's to
                    // say: a create that names an Id is an update to
                    // QuickBooks, of whichever record that is.
                    let own_key = |key: &&String| ["id", "synctoken", "sparse"].iter().any(|own| key.eq_ignore_ascii_case(own));
                    if let Some(key) = body.keys().find(own_key) {
                        return Err(usage(if update { format!("--json holds {key}: name the ID after update, and its version with --sync-token") } else { format!("--json holds {key}, and a new record has none: use update") }));
                    }
                    if update {
                        return Ok(Cmd::Update { kind, id: id(word)?, change: body, how });
                    }
                    if let Some(missing) = needed(kind).iter().find(|key| !body.contains_key(**key)) {
                        return Err(usage(format!("{word} create needs {missing}: give its options, or it in --json")));
                    }
                    Ok(Cmd::Create { kind, body, how })
                }
                "send" => {
                    allowed(&["--to"], true)?;
                    count(3)?;
                    let to = flags.get("--to").map(|to| if email_ok(to) { Ok(to.to_owned()) } else { Err(usage("--to is one email address".into())) }).transpose()?;
                    Ok(Cmd::Send { id: id(word)?, to, how: how()? })
                }
                _ => {
                    allowed(&["--sync-token", "--request-id"], true)?;
                    count(3)?;
                    Ok(Cmd::Remove { kind, id: id(word)?, void: verb == "void", how: how()? })
                }
            }
        }
    }
}

fn email_ok(text: &str) -> bool {
    text.len() <= 100 && text.split_once('@').is_some_and(|(user, host)| !user.is_empty() && host.contains('.') && !host.contains('@')) && !text.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, ',' | ';' | '<' | '>'))
}

/// A record's fields in QuickBooks' own names, from the flags given.
fn body_of(kind: &Kind, flags: &Flags<'_>) -> Result<Map<String, Value>, String> {
    let mut body = Map::new();
    let text = |flag: &str| -> Result<Option<String>, String> {
        match flags.get(flag) {
            Some(value) if value.trim().is_empty() => Err(format!("{flag} is empty")),
            value => Ok(value.map(str::to_owned)),
        }
    };
    let reference = |flag: &str| -> Result<Option<Value>, String> {
        match flags.get(flag) {
            None => Ok(None),
            Some(id) if id_ok(id) => Ok(Some(json!({ "value": id }))),
            Some(_) => Err(format!("{flag} is an ID")),
        }
    };
    let money = |flag: &str, places: usize| -> Result<Option<Value>, String> { flags.get(flag).map(|value| amount(value, places).ok_or_else(|| format!("{flag} is an amount, such as 120.50"))).transpose() };
    let one_of = |flag: &str, known: &[&'static str]| -> Result<Option<Value>, String> { flags.get(flag).map(|value| known.iter().find(|known| known.eq_ignore_ascii_case(value)).map(|known| json!(known)).ok_or_else(|| format!("{flag} is {}", known.join(", ")))).transpose() };
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            body.insert(key.to_owned(), value);
        }
    };
    for (flag, key) in [("--display-name", "DisplayName"), ("--given-name", "GivenName"), ("--family-name", "FamilyName"), ("--company", "CompanyName"), ("--notes", "Notes"), ("--doc-number", "DocNumber"), ("--ref-number", "PaymentRefNum"), ("--name", "Name"), ("--sku", "Sku")] {
        put(key, text(flag)?.map(Value::from));
    }
    for (flag, key) in [("--txn-date", "TxnDate"), ("--due-date", "DueDate"), ("--expiry-date", "ExpirationDate")] {
        if let Some(date) = flags.get(flag) {
            if !date_ok(date) {
                return Err(format!("{flag} is a date, YYYY-MM-DD"));
            }
            put(key, Some(json!(date)));
        }
    }
    if let Some(email) = flags.get("--email") {
        if !email_ok(email) {
            return Err("--email is one email address".into());
        }
        // An invoice or estimate names who it is sent to; a person, their own.
        put(if matches!(kind.word, "customers" | "vendors") { "PrimaryEmailAddr" } else { "BillEmail" }, Some(json!({ "Address": email })));
    }
    put("PrimaryPhone", text("--phone")?.map(|phone| json!({ "FreeFormNumber": phone })));
    // An invoice's or estimate's memo is the customer's to read; elsewhere it
    // is the books' own.
    if let Some(memo) = text("--memo")? {
        match kind.word {
            "invoices" | "estimates" => put("CustomerMemo", Some(json!({ "value": memo }))),
            _ => put("PrivateNote", Some(json!(memo))),
        }
    }
    put("CustomerRef", reference("--customer-id")?);
    match kind.word {
        "bills" => put("VendorRef", reference("--vendor-id")?),
        "purchases" => {
            put("EntityRef", reference("--vendor-id")?.map(|vendor| json!({ "value": vendor["value"], "type": "Vendor" })));
            put("AccountRef", reference("--account-id")?);
            put("PaymentType", one_of("--payment-type", &["Cash", "Check", "CreditCard"])?);
        }
        "items" => {
            put("Type", one_of("--type", &["Service", "NonInventory", "Inventory"])?);
            put("IncomeAccountRef", reference("--income-account-id")?);
            put("ExpenseAccountRef", reference("--expense-account-id")?);
            put("UnitPrice", money("--unit-price", 7)?);
            put("Description", text("--description")?.map(Value::from));
        }
        _ => {}
    }
    let total = money("--amount", 2)?;
    if kind.word == "payments" {
        if let Some(invoice) = flags.get("--invoice-id") {
            let paid = total.clone().ok_or("--invoice-id needs --amount")?;
            if !id_ok(invoice) {
                return Err("--invoice-id is an ID".into());
            }
            put("Line", Some(json!([{ "Amount": paid, "LinkedTxn": [{ "TxnId": invoice, "TxnType": "Invoice" }] }])));
        }
        put("TotalAmt", total);
        return Ok(body);
    }
    // One line, by what it is for: an item sold, or an account spent on.
    let (flag, detail, of) = match kind.word {
        "invoices" | "estimates" => ("--item-id", "SalesItemLineDetail", "ItemRef"),
        "bills" => ("--account-id", "AccountBasedExpenseLineDetail", "AccountRef"),
        "purchases" => ("--expense-account-id", "AccountBasedExpenseLineDetail", "AccountRef"),
        _ => return Ok(body),
    };
    match (total, reference(flag)?) {
        (Some(total), Some(what)) => {
            let mut line = json!({ "Amount": total, "DetailType": detail, detail: { of: what } });
            if let Some(said) = text("--description")? {
                line["Description"] = json!(said);
            }
            put("Line", Some(json!([line])));
        }
        (None, None) if flags.get("--description").is_none() => {}
        // Never a line on an item or account nobody named.
        _ => return Err(format!("one line needs --amount and {flag} together (several lines: --json)")),
    }
    Ok(body)
}

// ---------------------------------------------------------------- failures

/// What went wrong: the exit it is, the status it came with, Intuit's id of
/// the request, and what QuickBooks said of it.
#[derive(Debug, Default)]
pub struct Fail {
    pub exit: i32,
    /// Said on stderr too: nothing of a record's.
    pub why: String,
    pub status: Option<u16>,
    pub tid: Option<String>,
    pub faults: Vec<Value>,
    /// The write's own `requestid`, to send it again with.
    pub request_id: Option<String>,
}

impl Fail {
    fn new(exit: i32, why: impl Into<String>) -> Fail {
        Fail { exit, why: why.into(), ..Fail::default() }
    }

    fn envelope(&self) -> Value {
        let mut out = json!({ "error": self.why, "status": self.status, "intuit_tid": self.tid });
        if !self.faults.is_empty() {
            out["faults"] = json!(self.faults);
        }
        if let Some(id) = &self.request_id {
            out["request_id"] = json!(id);
        }
        out
    }
}

/// What QuickBooks says is wrong, from either shape it answers in: the
/// API's `Fault.Error[].Message`, or its gateway's `fault.error[].message`.
pub fn faults_of(answer: &Value) -> Vec<Value> {
    let either = |value: &Value, keys: [&str; 2]| keys.iter().find_map(|key| value.get(*key)).filter(|found| !found.is_null()).cloned();
    let Some(fault) = either(answer, ["Fault", "fault"]) else { return Vec::new() };
    let Some(Value::Array(errors)) = either(&fault, ["Error", "error"]) else { return Vec::new() };
    errors.iter().take(20).map(|error| json!({ "code": either(error, ["code", "Code"]), "message": either(error, ["Message", "message"]), "detail": either(error, ["Detail", "detail"]), "element": either(error, ["element", "Element"]) })).collect()
}

/// An answer: its status, Intuit's id of it, how long it asks to be left
/// alone, and its body.
#[derive(Debug, Default)]
pub struct Answer {
    pub status: u16,
    pub tid: Option<String>,
    pub retry_after: Option<u64>,
    pub body: Vec<u8>,
}

/// An answer read: its JSON, or the failure it is.
pub fn checked(answer: &Answer) -> Result<Value, Fail> {
    let value: Value = serde_json::from_slice(&answer.body).unwrap_or(Value::Null);
    let faults = faults_of(&value);
    if (200..300).contains(&answer.status) && faults.is_empty() && !value.is_null() {
        return Ok(value);
    }
    let codes: Vec<String> = faults.iter().filter_map(|fault| fault["code"].as_str()).map(|code| code.chars().filter(char::is_ascii_alphanumeric).take(12).collect()).collect();
    let code = if codes.is_empty() { String::new() } else { format!(", code {}", codes.join(", ")) };
    let status = answer.status;
    let (exit, why) = match status {
        401 => (3, format!("QuickBooks refused the sign-in (401{code}): sign in again in Settings, Integrations")),
        403 => (1, format!("QuickBooks refused this (403{code}): the person signed in may not have access to it in this company, or its plan lacks it")),
        429 => (4, format!("QuickBooks is rate limiting: wait, then retry. 429 Retry-After: {}", answer.retry_after.unwrap_or(60))),
        200..=299 if faults.is_empty() => (1, format!("QuickBooks answered {status} with no JSON")),
        _ => (1, format!("QuickBooks answered {status}{code}")),
    };
    Err(Fail { exit, why, status: Some(status), tid: answer.tid.clone(), faults, request_id: None })
}

// ------------------------------------------------------------------- HTTP

/// Query text, percent-encoded.
fn encoded(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Where the API is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Base {
    pub host: String,
    pub port: u16,
    pub tls: bool,
}

impl Base {
    /// The environment's own host, or the one `QBO_API_BASE` names: an
    /// `https://` host of Intuit's, or `http://` on this machine for a test.
    /// The token goes nowhere else.
    pub fn of(env: &str, given: Option<&str>) -> Result<Base, String> {
        let Some(given) = given.map(|url| url.trim().trim_end_matches('/')).filter(|url| !url.is_empty()) else {
            let host = match env.trim() {
                "" | "production" => "quickbooks.api.intuit.com",
                "sandbox" => "sandbox-quickbooks.api.intuit.com",
                _ => return Err(format!("{ENV_ENV} is production or sandbox")),
            };
            return Ok(Base { host: host.into(), port: 443, tls: true });
        };
        let refused = || format!("{BASE_ENV} is an https:// host of intuit.com, or http://127.0.0.1:<port>");
        if let Some(port) = given.strip_prefix("http://127.0.0.1:") {
            return Ok(Base { host: "127.0.0.1".into(), port: port.parse().ok().filter(|port| *port > 0).ok_or_else(refused)?, tls: false });
        }
        let host = given.strip_prefix("https://").ok_or_else(refused)?.to_ascii_lowercase();
        if !host.ends_with(".intuit.com") || !host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.')) {
            return Err(refused());
        }
        Ok(Base { host, port: 443, tls: true })
    }
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

fn proxy() -> Option<(String, u16)> {
    let value = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"].iter().find_map(|key| std::env::var(key).ok().filter(|value| !value.is_empty()))?;
    let rest = value.strip_prefix("http://").unwrap_or(&value);
    let authority = rest.split('/').next().unwrap_or_default();
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = authority.rsplit_once(':').map_or((authority, Some(80)), |(host, port)| (host, port.parse().ok()));
    Some((host.trim_matches(['[', ']']).to_owned(), port?))
}

async fn connect(base: &Base) -> Result<Box<dyn Io>, String> {
    let host = &base.host;
    let via = if base.tls { proxy() } else { None };
    let (dial, port) = via.clone().unwrap_or_else(|| (host.clone(), base.port));
    let mut stream = tokio::time::timeout(WAIT, TcpStream::connect((dial.as_str(), port))).await.map_err(|_| format!("{dial}:{port} did not answer"))?.map_err(|err| format!("{dial}:{port}: {err}"))?;
    if !base.tls {
        return Ok(Box::new(stream));
    }
    if via.is_some() {
        let authority = format!("{host}:{}", base.port);
        stream.write_all(format!("CONNECT {authority} HTTP/1.1\r\nhost: {authority}\r\n\r\n").as_bytes()).await.map_err(|err| err.to_string())?;
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        let reading = async {
            while !head.ends_with(b"\r\n\r\n") {
                if stream.read(&mut byte).await.map_err(|err| err.to_string())? == 0 || head.len() > 16 << 10 {
                    return Err("the proxy closed the line".to_owned());
                }
                head.push(byte[0]);
            }
            Ok(())
        };
        tokio::time::timeout(WAIT, reading).await.map_err(|_| "the proxy did not answer".to_owned())??;
        let first = String::from_utf8_lossy(&head).lines().next().unwrap_or_default().to_owned();
        if first.split_whitespace().nth(1) != Some("200") {
            return Err(format!("the proxy refused {authority}: {first}"));
        }
    }
    use tokio_rustls::rustls;
    let mut roots = rustls::RootCertStore::empty();
    if roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs).0 == 0 {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    }
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|err| err.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(host.clone()).map_err(|err| format!("TLS to {host}: {err}"))?;
    let tls = tokio::time::timeout(WAIT, tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, stream)).await.map_err(|_| format!("TLS to {host} did not finish"))?.map_err(|err| format!("TLS to {host}: {err}"))?;
    Ok(Box::new(tls))
}

/// One request: its method, its place under the company, its own query and
/// its body.
#[derive(Clone, Debug, PartialEq)]
struct Request {
    method: &'static str,
    path: String,
    query: Vec<(&'static str, String)>,
    body: Option<Value>,
}

impl Request {
    fn get(path: impl Into<String>) -> Request {
        Request { method: "GET", path: path.into(), query: Vec::new(), body: None }
    }

    fn post(path: impl Into<String>, body: Value) -> Request {
        Request { method: "POST", path: path.into(), query: Vec::new(), body: Some(body) }
    }

    fn with(mut self, name: &'static str, value: impl Into<String>) -> Request {
        self.query.push((name, value.into()));
        self
    }

    /// The request as `--dry-run` shows it: the company's id left out.
    fn shown(&self) -> Value {
        let query: Map<String, Value> = self.query.iter().map(|(name, value)| ((*name).to_owned(), json!(value))).chain([("minorversion".to_owned(), json!(MINOR_VERSION))]).collect();
        json!({ "dry_run": true, "method": self.method, "path": format!("/v3/company/{{realmId}}/{}", self.path), "query": query, "body": self.body })
    }
}

/// A company's books: where the API is, which company, and its token.
struct Books {
    base: Base,
    realm: String,
    token: String,
}

impl Books {
    /// Sends a request; its JSON and Intuit's id of it. Once a write is on
    /// its way, a line that breaks leaves it unsaid whether it was made.
    async fn send(&self, request: &Request) -> Result<(Value, Option<String>), Fail> {
        let query: String = request.query.iter().map(|(name, value)| format!("{name}={}&", encoded(value))).collect();
        let path = format!("/v3/company/{}/{}?{query}minorversion={MINOR_VERSION}", self.realm, request.path);
        let write = request.method == "POST";
        let request_id = request.query.iter().find(|(name, _)| *name == "requestid").map(|(_, value)| value.clone());
        // The version it was sent against: said again, the record is not read
        // first, which by now may be gone or changed by this very write.
        let version = request.body.as_ref().and_then(|body| body.get("SyncToken")).and_then(Value::as_str).map(|version| format!(" --sync-token {version}")).unwrap_or_default();
        let lost = |why: String| match (write, &request_id) {
            (false, _) => Fail::new(1, why),
            (true, Some(id)) => Fail { request_id: Some(id.clone()), ..Fail::new(1, format!("{why}: it may have been made. Send the same command again with --request-id {id}{version}, and QuickBooks makes it once")) },
            (true, None) => Fail::new(1, format!("{why}: it may have been made. Look before you send it again")),
        };
        // Nothing has been sent until there is a line to send it on.
        let io = connect(&self.base).await.map_err(|why| Fail::new(1, why))?;
        let (mut sender, connection) = hyper::client::conn::http1::handshake::<_, Full<Bytes>>(TokioIo::new(io)).await.map_err(|err| Fail::new(1, err.to_string()))?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let host = if self.base.tls { self.base.host.clone() } else { format!("{}:{}", self.base.host, self.base.port) };
        let mut builder = hyper::Request::builder().method(request.method).uri(path).header("host", host).header("authorization", format!("Bearer {}", self.token)).header("accept", "application/json").header("user-agent", AGENT);
        let bytes = match &request.body {
            Some(body) => {
                builder = builder.header("content-type", "application/json");
                body.to_string().into_bytes()
            }
            None => Vec::new(),
        };
        if write {
            builder = builder.header("content-length", bytes.len());
            // Sending an invoice posts no body, and says so in its type.
            if request.body.is_none() {
                builder = builder.header("content-type", "application/octet-stream");
            }
        }
        let built = builder.body(Full::new(Bytes::from(bytes))).map_err(|_| Fail::new(1, "that request cannot be sent"))?;
        let response = tokio::time::timeout(WAIT, sender.send_request(built)).await.map_err(|_| lost(format!("QuickBooks did not answer within {} s", WAIT.as_secs())))?.map_err(|_| lost("the line to QuickBooks broke".into()))?;
        let header = |name: &str| response.headers().get(name).and_then(|value| value.to_str().ok()).map(str::to_owned);
        let mut answer = Answer {
            status: response.status().as_u16(),
            tid: header("intuit_tid").map(|tid| tid.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).take(80).collect::<String>()).filter(|tid| !tid.is_empty()),
            retry_after: header("retry-after").and_then(|secs| secs.parse().ok()),
            body: Vec::new(),
        };
        let tid = answer.tid.clone();
        answer.body = tokio::time::timeout(WAIT, Limited::new(response.into_body(), ANSWER_MOST).collect())
            .await
            .map_err(|_| Fail { tid: tid.clone(), ..lost("QuickBooks' answer did not finish".into()) })?
            .map_err(|_| Fail { tid: tid.clone(), ..lost("QuickBooks' answer broke off, or is too long: ask for less".into()) })?
            .to_bytes()
            .to_vec();
        // A server's own trouble leaves it unsaid too.
        checked(&answer).map(|value| (value, tid)).map_err(|fail| {
            if !write || answer.status < 500 {
                return fail;
            }
            let Fail { why, request_id, .. } = lost(fail.why.clone());
            Fail { why, request_id, ..fail }
        })
    }

    async fn record(&self, kind: &Kind, id: &str) -> Result<(Value, Option<String>), Fail> {
        let (answer, tid) = self.send(&Request::get(format!("{}/{}", kind.path, encoded(id)))).await?;
        Ok((unwrapped(kind, answer), tid))
    }
}

/// The record itself, out of the answer it comes wrapped in.
fn unwrapped(kind: &Kind, mut answer: Value) -> Value {
    match answer.get_mut(kind.name) {
        Some(record) => record.take(),
        None => answer,
    }
}

/// The version a record is at.
fn version_of(record: &Value) -> Result<String, Fail> {
    record.get("SyncToken").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| Fail::new(1, "QuickBooks gave the record with no SyncToken"))
}

/// A record read as it is now, held to the version the caller saw, where it
/// names one. A write sent again (it names its `requestid` too) goes at the
/// version it named: QuickBooks answers as it did the first time, or refuses
/// the version itself.
fn held(record: &Value, how: &How) -> Result<String, Fail> {
    let now = version_of(record)?;
    match &how.sync_token {
        Some(seen) if how.request_id.is_some() => Ok(seen.clone()),
        Some(seen) if *seen != now => Err(Fail::new(1, format!("the record changed since (it is at SyncToken {now}, not {seen}): read it again first"))),
        _ => Ok(now),
    }
}

/// An update's body: the change alone, or, for a kind QuickBooks replaces
/// whole, the record as it is with the change laid over it.
fn update_body(kind: &Kind, id: &str, version: &str, record: Option<&Value>, change: &Map<String, Value>) -> Value {
    let mut body = match record {
        Some(Value::Object(record)) if kind.whole => record.clone(),
        _ => Map::new(),
    };
    body.remove("sparse");
    body.extend(change.clone());
    body.insert("Id".into(), json!(id));
    body.insert("SyncToken".into(), json!(version));
    if !kind.whole {
        body.insert("sparse".into(), json!(true));
    }
    Value::Object(body)
}

/// A `requestid` no other write has.
fn new_request_id() -> String {
    use std::hash::{BuildHasher as _, Hasher as _};
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    // Keyed at random by the standard library, once per call.
    let random = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    format!("pill-{now:x}-{:x}{:x}", random() as u32, std::process::id())
}

fn said(data: Value, tid: Option<String>) -> Value {
    json!({ "data": data, "intuit_tid": tid })
}

async fn write(books: &Books, kind: &Kind, request: Request, how: &How) -> Result<Value, Fail> {
    let id = how.request_id.clone().unwrap_or_else(new_request_id);
    let request = request.with("requestid", id.clone());
    if how.dry_run {
        return Ok(request.shown());
    }
    let (answer, tid) = books.send(&request).await?;
    let mut out = said(unwrapped(kind, answer), tid);
    out["request_id"] = json!(id);
    Ok(out)
}

async fn run(cmd: Cmd, books: &Books) -> Result<Value, Fail> {
    let info = || Request::get(format!("companyinfo/{}", books.realm));
    match cmd {
        Cmd::Check => {
            let (answer, tid) = books.send(&info()).await?;
            let name = answer.pointer("/CompanyInfo/CompanyName").cloned().ok_or_else(|| Fail::new(1, "QuickBooks named no company"))?;
            Ok(json!({ "ok": true, "company": name, "intuit_tid": tid }))
        }
        Cmd::CompanyInfo => books.send(&info()).await.map(|(mut answer, tid)| said(answer["CompanyInfo"].take(), tid)),
        Cmd::Preferences => books.send(&Request::get("preferences")).await.map(|(mut answer, tid)| said(answer["Preferences"].take(), tid)),
        Cmd::Query { sql } => books.send(&Request::get("query").with("query", sql)).await.map(|(mut answer, tid)| said(answer["QueryResponse"].take(), tid)),
        Cmd::List { kind, sql, start, limit } => {
            let (mut answer, tid) = books.send(&Request::get("query").with("query", sql)).await?;
            let rows = match answer["QueryResponse"][kind.name].take() {
                Value::Array(rows) => rows,
                _ => Vec::new(),
            };
            let more = rows.len() == limit;
            Ok(json!({ "count": rows.len(), "start": start, "next_start": more.then_some(start + limit), "data": rows, "intuit_tid": tid }))
        }
        Cmd::Get { kind, id } => books.record(kind, &id).await.map(|(record, tid)| said(record, tid)),
        Cmd::Report { name, params } => {
            let request = params.into_iter().fold(Request::get(format!("reports/{name}")), |request, (key, value)| request.with(key, value));
            books.send(&request).await.map(|(answer, tid)| said(answer, tid))
        }
        Cmd::Create { kind, body, how } => write(books, kind, Request::post(kind.path, Value::Object(body)), &how).await,
        Cmd::Update { kind, id, change, how } => {
            // Read first, unless its version is told and only the change is
            // sent.
            let (version, record) = match &how.sync_token {
                Some(version) if !kind.whole => (version.clone(), None),
                _ => {
                    let (record, _) = books.record(kind, &id).await?;
                    (held(&record, &how)?, Some(record))
                }
            };
            write(books, kind, Request::post(kind.path, update_body(kind, &id, &version, record.as_ref(), &change)), &how).await
        }
        Cmd::Send { id, to, how } => {
            let mut request = Request { method: "POST", path: format!("invoice/{}/send", encoded(&id)), query: Vec::new(), body: None };
            if let Some(to) = to {
                request = request.with("sendTo", to);
            }
            if how.dry_run {
                let (record, _) = books.record(INVOICES, &id).await?;
                let mut out = request.shown();
                out["record"] = record;
                return Ok(out);
            }
            books.send(&request).await.map(|(answer, tid)| said(unwrapped(INVOICES, answer), tid))
        }
        Cmd::Remove { kind, id, void, how } => {
            let (version, record) = match &how.sync_token {
                Some(version) if !how.dry_run => (version.clone(), None),
                _ => {
                    let (record, _) = books.record(kind, &id).await?;
                    (held(&record, &how)?, Some(record))
                }
            };
            let mut body = json!({ "Id": id, "SyncToken": version });
            // A payment is voided as an update of it is made.
            let request = match (void, kind.word) {
                (true, "payments") => {
                    body["sparse"] = json!(true);
                    Request::post(kind.path, body).with("operation", "update").with("include", "void")
                }
                (true, _) => Request::post(kind.path, body).with("operation", "void"),
                (false, _) => Request::post(kind.path, body).with("operation", "delete"),
            };
            let mut out = write(books, kind, request, &how).await?;
            if let (true, Some(record)) = (how.dry_run, record) {
                out["record"] = record;
            }
            Ok(out)
        }
    }
}

// -------------------------------------------------------------------- main

/// `text` with the token put out of it, whatever a server said back.
fn clean(text: &str, token: &str) -> String {
    if token.is_empty() {
        return text.to_owned();
    }
    text.replace(token, "<token>")
}

fn books() -> Result<Books, Fail> {
    let var = |name: &str| std::env::var(name).unwrap_or_default().trim().to_owned();
    let (token, realm) = (var(TOKEN_ENV), var(REALM_ENV));
    if token.is_empty() || realm.is_empty() {
        let name = if token.is_empty() { TOKEN_ENV } else { REALM_ENV };
        return Err(Fail::new(3, format!("{name} is not set: sign in to QuickBooks in Settings, Integrations")));
    }
    if !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Fail::new(3, format!("{TOKEN_ENV} is not a token")));
    }
    if realm.len() > 32 || !realm.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Fail::new(3, format!("{REALM_ENV} is not a company's ID")));
    }
    let base = Base::of(&var(ENV_ENV), Some(&var(BASE_ENV))).map_err(|why| Fail::new(2, why))?;
    Ok(Books { base, realm, token })
}

fn go(args: &[String]) -> Result<Value, Fail> {
    let cmd = parse_args(args).map_err(|Usage(why)| Fail::new(2, why))?;
    let books = books()?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|err| Fail::new(1, err.to_string()))?;
    runtime.block_on(run(cmd, &books))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|arg| matches!(arg.as_str(), "help" | "--help" | "-h")) {
        println!("{USAGE}");
        return;
    }
    let token = std::env::var(TOKEN_ENV).unwrap_or_default().trim().to_owned();
    let (value, code) = match go(&args) {
        Ok(value) => (value, 0),
        Err(fail) => {
            eprintln!("pill-quickbooks: {}", clean(&fail.why, &token));
            if let Some(tid) = &fail.tid {
                eprintln!("intuit_tid={}", clean(tid, &token));
            }
            (fail.envelope(), fail.exit)
        }
    };
    let text = clean(&serde_json::to_string_pretty(&value).unwrap_or_default(), &token);
    let _ = writeln!(std::io::stdout().lock(), "{text}");
    std::process::exit(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(words: &[&str]) -> Result<Cmd, Usage> {
        parse_args(&words.iter().map(|word| (*word).to_owned()).collect::<Vec<_>>())
    }

    fn refused(words: &[&str]) -> String {
        parse(words).expect_err(&format!("{words:?}")).0.lines().next().unwrap().to_owned()
    }

    fn body(words: &[&str]) -> Value {
        match parse(words).unwrap_or_else(|why| panic!("{words:?}: {}", why.0)) {
            Cmd::Create { body, .. } => Value::Object(body),
            Cmd::Update { change, .. } => Value::Object(change),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn every_command_begins_with_its_own_words() {
        assert_eq!(INVOICES.word, "invoices");
        assert_eq!(parse(&["check"]), Ok(Cmd::Check));
        assert_eq!(parse(&["company", "info"]), Ok(Cmd::CompanyInfo));
        assert_eq!(parse(&["query", " select * from Customer"]), Ok(Cmd::Query { sql: "select * from Customer".into() }));
        // The level that allows a call is told by its first words: a flag
        // never comes before them, nor between them.
        for words in [&["--dry-run", "invoices", "delete", "1"][..], &["invoices", "--dry-run", "delete", "1"], &["--limit", "invoices", "delete", "1"], &["--limit=1", "accounts", "list"], &["invoices", "--sync-token", "1", "delete", "9"], &[]] {
            assert!(parse(words).is_err(), "{words:?}");
        }
        for (words, why) in [
            (&["invoices", "void"][..], "name the ID"),
            (&["invoices", "get", "../1"], "is not the ID"),
            (&["invoices", "get", "1", "2"], "one word too many"),
            (&["accounts", "create", "--json", "{}"], "accounts has no \"create\""),
            (&["bills", "void", "1"], "bills has no \"void\""),
            (&["customers", "delete", "1"], "customers has no \"delete\""),
            (&["accounts", "list", "--dry-run"], "--dry-run is for a write"),
            (&["accounts", "list", "--limit", "1001"], "from 1 to 1000"),
            (&["accounts", "list", "--limit", "1", "--limit", "2"], "given twice"),
            (&["query", "DELETE FROM Customer"], "one SELECT"),
            (&["query", "selected"], "one SELECT"),
            // Characters of more than one byte, across where the word ends.
            (&["query", "selec\u{e9}"], "one SELECT"),
            (&["query", "selec\u{e9} * from Customer"], "one SELECT"),
            (&["query", "select\u{e9}"], "one SELECT"),
            (&["query", "\u{1f4d2}\u{1f4d2}"], "one SELECT"),
            (&["query", "select"], "one SELECT"),
            (&["query", ""], "one SELECT"),
            (&["reports", ""], "name the report"),
            (&["reports", "../companyinfo"], "name the report"),
            (&["reports", "BalanceSheet", "--start-date", "2026-02-29"], "is a date"),
            (&["webhooks", "list"], "is not a command"),
        ] {
            assert!(refused(words).contains(why), "{words:?}: {}", refused(words));
        }
    }

    #[test]
    fn a_list_and_a_report_say_what_was_asked() {
        match parse(&["invoices", "list", "--where", "Balance > '0'", "--order-by", "DueDate ASC", "--limit=20", "--start", "21"]).unwrap() {
            Cmd::List { sql, start, limit, .. } => assert_eq!((sql.as_str(), start, limit), ("SELECT * FROM Invoice WHERE Balance > '0' ORDERBY DueDate ASC STARTPOSITION 21 MAXRESULTS 20", 21, 20)),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            parse(&["reports", "ProfitAndLoss", "--start-date", "2026-01-01", "--end-date", "2026-12-31", "--accounting-method", "accrual"]),
            Ok(Cmd::Report { name: "ProfitAndLoss".into(), params: vec![("start_date", "2026-01-01".into()), ("end_date", "2026-12-31".into()), ("accounting_method", "Accrual".into())] })
        );
        assert!(refused(&["reports", "ProfitAndLoss", "--accounting-method", "Other"]).contains("Cash or Accrual"));
    }

    #[test]
    fn a_records_flags_are_written_in_quickbooks_names() {
        assert_eq!(body(&["customers", "create", "--display-name", "Acme", "--email", "ap@example.com", "--phone", "555-0100"]), json!({ "DisplayName": "Acme", "PrimaryEmailAddr": { "Address": "ap@example.com" }, "PrimaryPhone": { "FreeFormNumber": "555-0100" } }));
        assert_eq!(
            body(&["invoices", "create", "--customer-id", "7", "--amount", "120.50", "--item-id", "3", "--description", "Work", "--due-date", "2026-12-31", "--email", "ap@example.com", "--memo", "Thanks"]),
            json!({ "CustomerRef": { "value": "7" }, "Line": [{ "Amount": 120.5, "DetailType": "SalesItemLineDetail", "SalesItemLineDetail": { "ItemRef": { "value": "3" } }, "Description": "Work" }], "DueDate": "2026-12-31", "BillEmail": { "Address": "ap@example.com" }, "CustomerMemo": { "value": "Thanks" } })
        );
        assert_eq!(body(&["payments", "create", "--customer-id", "7", "--amount", "20", "--invoice-id", "9"]), json!({ "CustomerRef": { "value": "7" }, "TotalAmt": 20, "Line": [{ "Amount": 20, "LinkedTxn": [{ "TxnId": "9", "TxnType": "Invoice" }] }] }));
        assert_eq!(
            body(&["purchases", "create", "--payment-type", "creditcard", "--account-id", "41", "--expense-account-id", "13", "--amount", "5.25", "--vendor-id", "56"]),
            json!({ "PaymentType": "CreditCard", "AccountRef": { "value": "41" }, "EntityRef": { "value": "56", "type": "Vendor" }, "Line": [{ "Amount": 5.25, "DetailType": "AccountBasedExpenseLineDetail", "AccountBasedExpenseLineDetail": { "AccountRef": { "value": "13" } } }] })
        );
        // Flags are laid over `--json`.
        assert_eq!(body(&["vendors", "update", "56", "--json", r#"{"DisplayName":"Old","Active":false}"#, "--display-name", "New"]), json!({ "DisplayName": "New", "Active": false }));
    }

    #[test]
    fn a_write_that_would_not_do_what_it_says_is_refused() {
        for (words, why) in [
            // To QuickBooks, a create with an Id is an update of that record.
            (&["customers", "create", "--json", r#"{"Id":"1","SyncToken":"0","DisplayName":"x"}"#][..], "holds Id"),
            (&["customers", "create", "--json", r#"{"id":"1","DisplayName":"x"}"#], "holds id"),
            (&["bills", "update", "1", "--json", r#"{"sparse":true,"PrivateNote":"x"}"#], "holds sparse"),
            (&["customers", "create", "--json", "[]"], "one JSON object"),
            (&["customers", "create"], "say what the customer holds"),
            (&["invoices", "create", "--customer-id", "7"], "needs Line"),
            (&["invoices", "create", "--customer-id", "7", "--amount", "5"], "--amount and --item-id together"),
            (&["bills", "create", "--vendor-id", "7", "--description", "x"], "--amount and --account-id together"),
            (&["invoices", "create", "--customer-id", "7", "--amount", "5.123", "--item-id", "1"], "is an amount"),
            (&["invoices", "create", "--customer-id", "7", "--amount", "-5", "--item-id", "1"], "is an amount"),
            (&["invoices", "update", "7", "--amount", "5"], "is not an option of invoices update"),
            (&["invoices", "create", "--customer-id", "7", "--email", "a@b"], "one email address"),
            (&["payments", "create", "--customer-id", "7", "--invoice-id", "7"], "needs --amount"),
            (&["items", "create", "--name", "x", "--type", "Bundle"], "--type is"),
            (&["invoices", "send", "1", "--to", "a@example.com,b@example.com"], "one email address"),
            (&["invoices", "delete", "1", "--sync-token", "x"], "SyncToken, a number"),
            (&["invoices", "delete", "1", "--request-id", "a b"], "--request-id is"),
        ] {
            assert!(refused(words).contains(why), "{words:?}: {}", refused(words));
        }
    }

    #[test]
    fn amounts_and_dates_are_read_as_written() {
        assert_eq!((amount("120.50", 2), amount("7", 2), amount("7.00", 2), amount("0.1", 2)), (Some(json!(120.5)), Some(json!(7)), Some(json!(7)), Some(json!(0.1))));
        for bad in ["", ".", "1.", ".5", "1e3", "+1", "1,000", "NaN", "1.234", "123456789012"] {
            assert_eq!(amount(bad, 2), None, "{bad:?}");
        }
        assert!(date_ok("2028-02-29") && date_ok("2026-12-31"));
        for bad in ["2026-02-29", "2026-13-01", "2026-00-10", "2026-1-1", "20261231xx", "2026-12-32", "2026-12-0\u{e9}"] {
            assert!(!date_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn an_update_never_blanks_what_it_leaves_out() {
        let bill = KINDS.iter().find(|kind| kind.word == "bills").unwrap();
        let now = json!({ "Id": "9", "SyncToken": "3", "VendorRef": { "value": "56" }, "Line": [{ "Amount": 5 }], "sparse": false });
        let change: Map<String, Value> = [("PrivateNote".to_owned(), json!("late"))].into_iter().collect();
        assert_eq!(update_body(bill, "9", "3", Some(&now), &change), json!({ "Id": "9", "SyncToken": "3", "VendorRef": { "value": "56" }, "Line": [{ "Amount": 5 }], "PrivateNote": "late" }), "replaced whole: the bill as it is, the note over it");
        assert_eq!(update_body(INVOICES, "9", "3", Some(&now), &change), json!({ "Id": "9", "SyncToken": "3", "sparse": true, "PrivateNote": "late" }), "the change alone");
        let how = |token: &str| How { sync_token: Some(token.into()), ..How::default() };
        assert_eq!(held(&now, &how("3")).unwrap(), "3");
        assert!(held(&now, &how("2")).unwrap_err().why.contains("changed since"));
        assert_eq!(held(&now, &How { request_id: Some("run-1".into()), ..how("2") }).unwrap(), "2", "sent again: QuickBooks holds it to its version");
    }

    #[test]
    fn the_token_goes_to_intuit_or_this_machine_alone() {
        let host = |env: &str, given: Option<&str>| Base::of(env, given).map(|base| (base.host, base.port, base.tls));
        assert_eq!(host("", None), Ok(("quickbooks.api.intuit.com".into(), 443, true)), "live books, left out");
        assert_eq!(host("production", Some("")), Ok(("quickbooks.api.intuit.com".into(), 443, true)));
        assert_eq!(host("sandbox", None), Ok(("sandbox-quickbooks.api.intuit.com".into(), 443, true)));
        assert!(host("staging", None).is_err(), "never live books by a word misread");
        assert_eq!(host("sandbox", Some("http://127.0.0.1:8080/")), Ok(("127.0.0.1".into(), 8080, false)));
        for bad in ["http://quickbooks.api.intuit.com", "https://evil.example", "https://intuit.com.evil.example", "https://evilintuit.com", "https://x@quickbooks.api.intuit.com", "https://evil.example/.intuit.com", "https://quickbooks.api.intuit.com:8443", "http://127.0.0.1", "http://127.0.0.1:0", "http://127.0.0.1:80@evil.example", "http://127.0.0.2:80"] {
            assert!(host("sandbox", Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_failure_says_its_code_and_intuits_id_and_keeps_details_out_of_the_line() {
        let answer = |status: u16, body: &str| Answer { status, tid: Some("1-ab".into()), retry_after: None, body: body.as_bytes().to_vec() };
        let api = checked(&answer(400, r#"{"Fault":{"Error":[{"Message":"Duplicate Name Exists Error","Detail":"The name Jane Doe is taken","code":"6240","element":""}],"type":"ValidationFault"},"time":"x"}"#)).unwrap_err();
        assert_eq!((api.exit, api.why.as_str(), api.tid.as_deref()), (1, "QuickBooks answered 400, code 6240", Some("1-ab")));
        assert_eq!(api.envelope()["faults"][0]["detail"], "The name Jane Doe is taken");
        // Its gateway's own shape, as it answers a token it does not know.
        let gateway = checked(&answer(401, r#"{"warnings":null,"fault":{"error":[{"message":"message=AuthenticationFailed; errorCode=003200; statusCode=401","detail":"Malformed bearer token","code":"3200","element":null}],"type":"AUTHENTICATION"}}"#)).unwrap_err();
        assert!(gateway.exit == 3 && gateway.why.contains("401, code 3200") && gateway.why.contains("sign in again"), "{}", gateway.why);
        assert_eq!(checked(&answer(200, r#"{"Fault":{"Error":[{"Message":"m","code":"10"}]}}"#)).unwrap_err().exit, 1, "a fault said with 200");
        assert!(checked(&answer(200, r#"{"warnings":null,"fault":null,"QueryResponse":{}}"#)).is_ok());
        let limited = checked(&Answer { status: 429, retry_after: Some(7), ..Answer::default() }).unwrap_err();
        assert!(limited.exit == 4 && limited.why.contains("Retry-After: 7"));
        assert!(checked(&answer(200, "<html>")).unwrap_err().why.contains("no JSON"));
        assert_eq!(clean("a tok-1 b", "tok-1"), "a <token> b");
        assert_eq!(clean("a", ""), "a");
    }

    #[test]
    fn a_request_id_is_its_own_and_short_enough() {
        let (one, two) = (new_request_id(), new_request_id());
        assert!(one != two && one.len() <= REQUEST_ID_MOST && one.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'), "{one}");
    }
}
