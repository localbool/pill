//! Secrets a command learns as it runs, hidden as the key itself is: the
//! JWT the `bxd_` key is exchanged for, from every answer, success or
//! failure. A panic shows none of them. ([`hold_on_failure`] is for a value
//! a successful answer may show, as a private endpoint's header; boxd's
//! endpoints have none today.)

use pill_sandbox_sdk::redact::{redact_secrets, SECRET_LEAST};
use pill_sandbox_sdk::{codes, Done, Fail};
use std::io::Write;
use std::sync::{Mutex, MutexGuard};

static ALWAYS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static ON_FAILURE: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn lock(held: &'static Mutex<Vec<String>>) -> MutexGuard<'static, Vec<String>> {
    held.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn add(held: &'static Mutex<Vec<String>>, secret: &str) {
    if secret.len() < SECRET_LEAST {
        return;
    }
    let mut held = lock(held);
    if !held.iter().any(|s| s == secret) {
        held.push(secret.to_owned());
    }
}

/// Never printed: a key, or a token that acts on the sandbox.
pub fn hold(secret: &str) {
    add(&ALWAYS, secret);
}

/// Printed in a successful answer alone (a private endpoint's header).
pub fn hold_on_failure(secret: &str) {
    add(&ON_FAILURE, secret);
}

pub fn always() -> Vec<String> {
    lock(&ALWAYS).clone()
}

pub fn on_failure() -> Vec<String> {
    lock(&ON_FAILURE).clone()
}

/// `text` with every secret held so far hidden: for a message that is cut
/// after, so the cut never leaves part of one behind.
pub fn hidden(text: &str) -> String {
    let mut held = always();
    held.extend(on_failure());
    redact_secrets(text, &held.iter().map(String::as_str).collect::<Vec<_>>())
}

/// [`pill_sandbox_sdk::finish`], hiding every secret held so far.
pub fn finish(result: Result<Done, Fail>, out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    let result = result.map_err(|mut fail| {
        let shown = on_failure();
        fail.scrub(&shown.iter().map(String::as_str).collect::<Vec<_>>());
        fail
    });
    let hidden = always();
    pill_sandbox_sdk::finish(result, &hidden.iter().map(String::as_str).collect::<Vec<_>>(), out, err)
}

/// A panic as an answer in JSON, hiding every secret held when it happens
/// (not only those known before the command ran, as the SDK's does).
pub fn json_panics(plugin: &'static str) {
    std::panic::set_hook(Box::new(move |info| {
        let mut held = always();
        held.extend(on_failure());
        let said = redact_secrets(&info.to_string(), &held.iter().map(String::as_str).collect::<Vec<_>>());
        println!("{}", Fail::new(1, codes::INTERNAL, format!("{plugin} failed: {said}")).json());
    }));
}
