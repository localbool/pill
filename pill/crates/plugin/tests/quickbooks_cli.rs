//! `pill-quickbooks` run as an agent runs it, against a scripted
//! QuickBooks on this machine: what each command asks for, `intuit_tid` in
//! every answer and error, a dry run that sends no write, and no token
//! anywhere in what it prints.
//!
//! Every name, id and token here is synthetic.

use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::process::{Command, Output};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

const TOKEN: &str = "eyJ-synthetic-access-token-0123456789";
const REALM: &str = "9341450000000001";
const TID: &str = "1-6b2bb9a6-5bb261fe2b4dad4c0d92cafd";

/// One request as QuickBooks saw it.
#[derive(Clone, Debug)]
struct Seen {
    method: String,
    path: String,
    query: String,
    headers: String,
    body: String,
}

impl Seen {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.lines().find_map(|line| line.split_once(':').filter(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim()))
    }

    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }

    fn param(&self, name: &str) -> Option<String> {
        self.query.split('&').find_map(|pair| pair.split_once('=').filter(|(key, _)| *key == name).map(|(_, value)| value.to_owned()))
    }
}

type Script = dyn Fn(&Seen) -> (u16, String) + Send + Sync;

/// QuickBooks, as far as a test needs it.
struct Books {
    port: u16,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Books {
    fn open(answer: impl Fn(&Seen) -> (u16, String) + Send + Sync + 'static) -> Books {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (kept, answer): (_, Arc<Script>) = (seen.clone(), Arc::new(answer));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let head = loop {
                    if let Some(at) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        break at + 4;
                    }
                    match stream.read(&mut chunk) {
                        Ok(n) if n > 0 => raw.extend_from_slice(&chunk[..n]),
                        _ => break 0,
                    }
                };
                if head == 0 {
                    continue;
                }
                let text = String::from_utf8_lossy(&raw[..head]).into_owned();
                let (first, headers) = text.split_once("\r\n").unwrap();
                let mut words = first.split(' ');
                let (method, target) = (words.next().unwrap().to_owned(), words.next().unwrap().to_owned());
                let (path, query) = target.split_once('?').map_or((target.clone(), String::new()), |(p, q)| (p.to_owned(), q.to_owned()));
                let mut one = Seen { method, path, query, headers: headers.to_owned(), body: String::new() };
                let length: usize = one.header("content-length").and_then(|n| n.parse().ok()).unwrap_or(0);
                while raw.len() < head + length {
                    let n = stream.read(&mut chunk).unwrap();
                    raw.extend_from_slice(&chunk[..n]);
                }
                one.body = String::from_utf8_lossy(&raw[head..]).into_owned();
                kept.lock().unwrap().push(one.clone());
                let (status, body) = answer(&one);
                // Status 0: the line breaks with nothing said.
                if status != 0 {
                    let _ = write!(stream, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\nintuit_tid: {TID}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                }
            }
        });
        Books { port, seen }
    }

    fn seen(&self) -> Vec<Seen> {
        self.seen.lock().unwrap().clone()
    }

    fn run(&self, args: &[&str]) -> Output {
        run(args, &[("QBO_ACCESS_TOKEN", TOKEN), ("QBO_REALM_ID", REALM), ("QBO_ENV", "sandbox"), ("QBO_API_BASE", &format!("http://127.0.0.1:{}", self.port))])
    }

    /// A call that works: its JSON.
    fn ok(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        serde_json::from_slice(&out.stdout).unwrap()
    }
}

/// The program with this environment alone; its token is never printed.
fn run(args: &[&str], env: &[(&str, &str)]) -> Output {
    let out = Command::new(env!("CARGO_BIN_EXE_pill-quickbooks")).args(args).env_clear().envs(env.iter().copied()).output().unwrap();
    for said in [&out.stdout, &out.stderr] {
        assert!(!String::from_utf8_lossy(said).contains(TOKEN), "{args:?} printed its token");
    }
    out
}

fn record(name: &str, value: Value) -> (u16, String) {
    (200, json!({ name: value, "time": "2026-12-23T04:00:00.000-08:00" }).to_string())
}

#[test]
fn reads_ask_for_one_company_at_the_minor_version_and_give_intuits_id() {
    let books = Books::open(|seen| match seen.path.rsplit('/').next().unwrap() {
        "preferences" => record("Preferences", json!({ "Id": "1" })),
        "query" if seen.query.contains("FROM%20Invoice") => (200, json!({ "QueryResponse": { "Invoice": [{ "Id": "1" }, { "Id": "2" }], "startPosition": 1, "maxResults": 2 } }).to_string()),
        "query" => (200, json!({ "QueryResponse": {} }).to_string()),
        "ProfitAndLoss" => (200, json!({ "Header": { "ReportName": "ProfitAndLoss" } }).to_string()),
        "42" => record("Customer", json!({ "Id": "42", "DisplayName": "Acme" })),
        _ => record("CompanyInfo", json!({ "CompanyName": "Example Co" })),
    });
    assert_eq!(books.ok(&["check"]), json!({ "ok": true, "company": "Example Co", "intuit_tid": TID }));
    assert_eq!(books.ok(&["company", "info"]), json!({ "data": { "CompanyName": "Example Co" }, "intuit_tid": TID }));
    assert_eq!(books.ok(&["company", "preferences"])["data"]["Id"], "1");
    assert_eq!(books.ok(&["customers", "get", "42"])["data"]["DisplayName"], "Acme");
    let list = books.ok(&["invoices", "list", "--where", "Balance > '0'", "--limit", "2"]);
    assert_eq!((&list["count"], &list["next_start"], &list["data"][1]["Id"], &list["intuit_tid"]), (&json!(2), &json!(3), &json!("2"), &json!(TID)));
    let none = books.ok(&["bills", "list"]);
    assert_eq!((&none["count"], &none["data"], &none["next_start"]), (&json!(0), &json!([]), &Value::Null), "none is an empty list");
    assert_eq!(books.ok(&["query", "SELECT COUNT(*) FROM Customer"])["intuit_tid"], TID);
    assert_eq!(books.ok(&["reports", "ProfitAndLoss", "--start-date", "2026-01-01", "--accounting-method", "Cash"])["data"]["Header"]["ReportName"], "ProfitAndLoss");
    let seen = books.seen();
    assert_eq!(seen[0].path, format!("/v3/company/{REALM}/companyinfo/{REALM}"));
    for one in &seen {
        assert_eq!((one.method.as_str(), one.param("minorversion").as_deref(), one.header("accept")), ("GET", Some("75"), Some("application/json")), "{one:?}");
        assert_eq!(one.header("authorization"), Some(format!("Bearer {TOKEN}").as_str()));
        assert_eq!(one.header("user-agent"), Some(concat!("pill-quickbooks/", env!("CARGO_PKG_VERSION"))));
        assert!(one.path.starts_with(&format!("/v3/company/{REALM}/")) && one.param("requestid").is_none());
    }
    assert_eq!(seen[4].param("query").unwrap(), "SELECT%20%2A%20FROM%20Invoice%20WHERE%20Balance%20%3E%20%270%27%20STARTPOSITION%201%20MAXRESULTS%202");
    assert_eq!((seen[7].param("start_date").as_deref(), seen[7].param("accounting_method").as_deref()), (Some("2026-01-01"), Some("Cash")));
}

#[test]
fn a_dry_run_shows_the_write_and_sends_none() {
    let books = Books::open(|seen| if seen.path.contains("/bill/") { record("Bill", json!({ "Id": "9", "SyncToken": "3", "VendorRef": { "value": "56" } })) } else { record("Invoice", json!({ "Id": "7", "SyncToken": "2", "TotalAmt": 120 })) });
    let create = books.ok(&["invoices", "create", "--customer-id", "1", "--amount", "120", "--item-id", "2", "--dry-run"]);
    assert_eq!((&create["dry_run"], &create["method"], &create["path"], &create["query"]["minorversion"]), (&json!(true), &json!("POST"), &json!("/v3/company/{realmId}/invoice"), &json!("75")));
    assert_eq!(create["body"]["Line"][0]["Amount"], 120);
    assert!(!create.to_string().contains(REALM));
    assert!(books.seen().is_empty(), "nothing asked for a create");
    let update = books.ok(&["bills", "update", "9", "--memo", "late", "--dry-run"]);
    assert_eq!(update["body"], json!({ "Id": "9", "SyncToken": "3", "VendorRef": { "value": "56" }, "PrivateNote": "late" }));
    for args in [&["invoices", "void", "7", "--dry-run"][..], &["invoices", "delete", "7", "--dry-run", "--sync-token", "2"], &["invoices", "send", "7", "--dry-run"]] {
        assert_eq!(books.ok(args)["record"]["TotalAmt"], 120, "{args:?} shows what it would be done to");
    }
    assert!(books.seen().iter().all(|one| one.method == "GET"), "{:?}", books.seen());
}

#[test]
fn writes_are_made_as_quickbooks_takes_them() {
    let books = Books::open(|seen| {
        let name = match seen.path.split('/').nth(4).unwrap() {
            "customer" => "Customer",
            "payment" => "Payment",
            "vendor" => "Vendor",
            _ => "Invoice",
        };
        record(name, json!({ "Id": "7", "SyncToken": "4", "DisplayName": "Acme", "CompanyName": "Acme Ltd" }))
    });
    let made = books.ok(&["customers", "create", "--display-name", "Acme", "--request-id", "run-1"]);
    assert_eq!((&made["data"]["Id"], &made["request_id"], &made["intuit_tid"]), (&json!("7"), &json!("run-1"), &json!(TID)));
    books.ok(&["customers", "update", "7", "--notes", "x"]);
    books.ok(&["vendors", "update", "7", "--display-name", "Acme 2"]);
    books.ok(&["invoices", "update", "7", "--due-date", "2026-12-31", "--sync-token", "4"]);
    books.ok(&["invoices", "void", "7"]);
    books.ok(&["payments", "void", "7", "--sync-token", "4"]);
    books.ok(&["invoices", "delete", "7", "--sync-token", "4"]);
    books.ok(&["invoices", "send", "7", "--to", "ap@example.com"]);
    let posts: Vec<Seen> = books.seen().into_iter().filter(|one| one.method == "POST").collect();
    assert_eq!(posts.len(), 8);
    assert_eq!((posts[0].json(), posts[0].param("requestid").as_deref(), posts[0].header("content-type")), (json!({ "DisplayName": "Acme" }), Some("run-1"), Some("application/json")));
    assert_eq!(posts[1].json(), json!({ "Id": "7", "SyncToken": "4", "sparse": true, "Notes": "x" }));
    assert_eq!(posts[2].json(), json!({ "Id": "7", "SyncToken": "4", "DisplayName": "Acme 2", "CompanyName": "Acme Ltd" }), "a vendor is replaced whole: the rest of it is sent too");
    assert_eq!(posts[3].json(), json!({ "Id": "7", "SyncToken": "4", "sparse": true, "DueDate": "2026-12-31" }));
    assert_eq!((posts[4].param("operation").as_deref(), posts[4].json()), (Some("void"), json!({ "Id": "7", "SyncToken": "4" })));
    assert_eq!((posts[5].param("operation").as_deref(), posts[5].param("include").as_deref()), (Some("update"), Some("void")));
    assert_eq!(posts[6].param("operation").as_deref(), Some("delete"));
    assert_eq!((posts[7].path.as_str(), posts[7].param("sendTo").as_deref(), posts[7].header("content-type"), posts[7].body.as_str()), (format!("/v3/company/{REALM}/invoice/7/send").as_str(), Some("ap%40example.com"), Some("application/octet-stream"), ""));
    let ids: std::collections::BTreeSet<_> = posts[..7].iter().map(|one| one.param("requestid").expect("each write its own")).collect();
    assert_eq!(ids.len(), 7);
}

#[test]
fn a_failure_exits_non_zero_with_intuits_id_and_never_the_token() {
    let books = Books::open(|seen| match seen.path.rsplit('/').next().unwrap() {
        "1" => (400, json!({ "Fault": { "Error": [{ "Message": "Object Not Found", "Detail": format!("Jane Doe {TOKEN}"), "code": "610" }], "type": "ValidationFault" } }).to_string()),
        "2" => (401, json!({ "fault": { "error": [{ "message": "AuthenticationFailed", "detail": "Token expired", "code": "3200" }], "type": "AUTHENTICATION" } }).to_string()),
        "3" => (429, "{}".into()),
        "4" => (503, "<html>busy</html>".into()),
        "customer" => (0, String::new()),
        _ => (500, "{}".into()),
    });
    for (id, exit, said) in [("1", 1, "answered 400, code 610"), ("2", 3, "sign in again"), ("3", 4, "429 Retry-After"), ("4", 1, "answered 503")] {
        let out = books.run(&["invoices", "get", id]);
        let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned());
        assert_eq!(out.status.code(), Some(exit), "{id}: {stderr}");
        assert!(stderr.contains(said) && stderr.contains(&format!("\nintuit_tid={TID}\n")), "{id}: {stderr}");
        assert!(!stderr.contains("Jane"), "nothing of a record on stderr: {stderr}");
        let envelope: Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(envelope["intuit_tid"], TID, "{id}");
        assert!(envelope["error"].as_str().unwrap().contains(said) && envelope["status"].is_u64(), "{envelope}");
    }
    // A write whose line broke, or that QuickBooks failed on: the id to send
    // it again with, once.
    for args in [&["customers", "create", "--display-name", "Acme", "--request-id", "run-2"][..], &["items", "create", "--name", "Hour", "--type", "Service", "--request-id", "run-2"]] {
        let out = books.run(args);
        let envelope: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!((out.status.code(), &envelope["request_id"]), (Some(1), &json!("run-2")), "{envelope}");
        assert!(envelope["error"].as_str().unwrap().contains("--request-id run-2"), "{envelope}");
    }
}

/// What a lost write says to do works: a delete whose record is gone by now
/// and a bill changed by the write itself are sent again as they were, with
/// nothing read that refuses them.
#[test]
fn a_write_sent_again_as_told_is_the_same_write() {
    let lost = Arc::new(Mutex::new(true));
    let first = lost.clone();
    let books = Books::open(move |seen| {
        let mut lost = first.lock().unwrap();
        match (seen.method.as_str(), *lost) {
            ("POST", true) => {
                *lost = false;
                (0, String::new())
            }
            ("GET", true) => record("Bill", json!({ "Id": "9", "SyncToken": "3", "VendorRef": { "value": "56" } })),
            // The first write was made: the bill is at the next version.
            ("GET", false) => record("Bill", json!({ "Id": "9", "SyncToken": "4", "VendorRef": { "value": "56" } })),
            _ => record("Bill", json!({ "Id": "9", "SyncToken": "4" })),
        }
    });
    for args in [&["bills", "update", "9", "--memo", "late"][..], &["bills", "delete", "9"]] {
        *lost.lock().unwrap() = true;
        let out = books.run(args);
        let said: Value = serde_json::from_slice(&out.stdout).unwrap();
        let told = said["error"].as_str().unwrap();
        let again = told.split("again with ").nth(1).unwrap().split(',').next().unwrap();
        assert!(again.starts_with("--request-id pill-") && again.ends_with(" --sync-token 3"), "{told}");
        let reads = books.seen().iter().filter(|one| one.method == "GET").count();
        let whole: Vec<&str> = args.iter().copied().chain(again.split(' ')).collect();
        books.ok(&whole);
        let posts: Vec<Seen> = books.seen().into_iter().filter(|one| one.method == "POST").rev().take(2).collect();
        assert_eq!((posts[0].json()["SyncToken"].as_str(), posts[0].param("requestid")), (Some("3"), posts[1].param("requestid")), "{args:?}");
        if args[1] == "delete" {
            assert_eq!(books.seen().iter().filter(|one| one.method == "GET").count(), reads, "a record that may be gone is not read");
        }
    }
}

#[test]
fn it_runs_only_signed_in_and_only_to_intuit() {
    let env = |over: &[(&'static str, &'static str)]| {
        let mut env = vec![("QBO_ACCESS_TOKEN", TOKEN), ("QBO_REALM_ID", REALM)];
        env.retain(|(name, _)| !over.iter().any(|(key, _)| key == name));
        env.extend(over.iter().copied());
        env
    };
    for (over, exit, said) in [
        (&[("QBO_ACCESS_TOKEN", "")][..], 3, "QBO_ACCESS_TOKEN is not set"),
        (&[("QBO_REALM_ID", "")], 3, "QBO_REALM_ID is not set"),
        (&[("QBO_REALM_ID", "../1")], 3, "not a company's ID"),
        (&[("QBO_ENV", "live")], 2, "production or sandbox"),
        (&[("QBO_API_BASE", "https://evil.example")], 2, "intuit.com"),
        (&[("QBO_API_BASE", "http://quickbooks.api.intuit.com")], 2, "intuit.com"),
    ] {
        let out = run(&["check"], &env(over));
        assert_eq!(out.status.code(), Some(exit), "{over:?}");
        assert!(String::from_utf8_lossy(&out.stderr).contains(said), "{over:?}: {}", String::from_utf8_lossy(&out.stderr));
    }
    let help = run(&["--help"], &[]);
    assert!(help.status.success() && String::from_utf8_lossy(&help.stdout).contains("reports"));
}
