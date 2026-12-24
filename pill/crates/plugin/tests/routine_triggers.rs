//! An integration's trigger as a routine may run it (Integrations Wave C):
//! one of its own `triggers[]`, a `stream` or a `poll` and never on a remote
//! MCP server, a stream never slowed by an interval, and a filter script
//! only where the manifest takes one. `{cursor}` is filled the one way the
//! node fills it too.
//!
//! Run with `cargo test -p pill-plugin --test routine_triggers`.

use std::path::{Path, PathBuf};

use pill_plugin::integration::{IntegrationManifest, TriggerKind, TriggerOrder};
use pill_plugin::runner::{substitute_cursor, RunnerError};
use serde_json::{json, Value};

fn bundled(id: &str) -> Value {
    let path: PathBuf = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations").join(id).join("pill-plugin.json");
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|err| panic!("{}: {err}", path.display()))).unwrap()
}

fn manifest(value: Value) -> IntegrationManifest {
    IntegrationManifest::from_value(value).expect("the manifest reads")
}

fn words(w: &[&str]) -> Vec<String> {
    w.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn a_routine_runs_only_a_manifests_own_stream_or_poll() {
    let github = manifest(bundled("github"));
    let poll = github.routine_trigger("prs.opened", None, false).expect("a poll of its own");
    assert_eq!(poll.kind, TriggerKind::Poll);
    assert!(poll.command_args.iter().any(|a| a.contains("{cursor}")), "{:?}", poll.command_args);
    assert!(github.routine_trigger("prs.opened", Some(300), true).is_ok(), "a poll may be slowed and filtered");
    assert!(github.routine_trigger("prs.opened", Some(60), false).is_ok(), "as often as its manifest says");
    let faster = github.routine_trigger("prs.opened", Some(30), false).unwrap_err();
    assert!(faster.contains("polls every 60 s at least (its manifest's)"), "never faster than its manifest: {faster}");
    let missing = github.routine_trigger("prs.deleted", None, false).unwrap_err();
    assert!(missing.contains("has no trigger `prs.deleted`"), "{missing}");

    let imessage = manifest(bundled("imessage"));
    let stream = imessage.routine_trigger("messages.new", None, false).expect("a stream of its own");
    assert_eq!(stream.kind, TriggerKind::Stream);
    let slowed = imessage.routine_trigger("messages.new", Some(60), false).unwrap_err();
    assert!(slowed.contains("is a stream: it has no poll interval"), "{slowed}");
}

#[test]
fn a_remote_mcp_server_has_no_triggers_and_a_webhook_is_never_one() {
    let notion = manifest(bundled("notion"));
    let refused = notion.routine_trigger("pages.updated", None, false).unwrap_err();
    assert!(refused.contains("remote MCP server: it has no triggers"), "{refused}");
    // A manifest that says `webhook` is never read at all.
    let mut hooked = bundled("github");
    hooked["triggers"][0]["kind"] = json!("webhook");
    let refused = IntegrationManifest::from_value(hooked).unwrap_err();
    assert!(refused.contains("never opens inbound webhooks"), "{refused}");
}

#[test]
fn a_trigger_that_hands_its_events_on_whole_takes_no_filter_script() {
    let mut whole = bundled("github");
    whole["triggers"][0]["filter_script_supported"] = json!(false);
    let github = manifest(whole);
    assert!(github.routine_trigger("prs.opened", None, false).is_ok(), "without a filter it runs");
    let refused = github.routine_trigger("prs.opened", None, true).unwrap_err();
    assert!(refused.contains("takes no filter script"), "{refused}");
}

#[test]
fn a_cursor_is_filled_as_the_node_fills_it_and_never_as_a_flag() {
    let args = words(&["search", "prs", "--created", ">{cursor}", "--limit", "100"]);
    assert_eq!(substitute_cursor(&args, "2026-12-15T09:00:00Z").unwrap(), words(&["search", "prs", "--created", ">2026-12-15T09:00:00Z", "--limit", "100"]));
    assert_eq!(substitute_cursor(&args, "").unwrap(), words(&["search", "prs", "--limit", "100"]), "no cursor yet: the flag that takes it goes too");
    assert_eq!(substitute_cursor(&args, "").unwrap(), pill_proto::integrations_exec::substitute_cursor(&args, "").unwrap(), "one rule");
    for bad in ["--exec=rm", "-x", "a\nb", "a\0b"] {
        assert!(matches!(substitute_cursor(&args, bad), Err(RunnerError::Invalid(_))), "{bad:?}");
    }
}

fn checked(value: Value) -> Result<IntegrationManifest, String> {
    let parsed = IntegrationManifest::from_value(value)?;
    parsed.check(None, true).map_err(|wrong| wrong.join("; "))?;
    Ok(parsed)
}

#[test]
fn a_poll_reads_its_page_as_an_array_oldest_first_unless_its_manifest_says_otherwise() {
    let github = manifest(bundled("github"));
    let poll = github.routine_trigger("prs.opened", None, false).unwrap();
    assert_eq!((poll.items_path.as_deref(), poll.order), (None, TriggerOrder::OldestFirst), "left out: a plain array or JSON lines, oldest first");
    let written = serde_json::to_value(poll).unwrap();
    assert!(written.get("items_path").is_none() && written.get("order").is_none(), "defaults are never written: {written}");

    // An envelope, newest first: both kept and written back.
    let mut enveloped = bundled("github");
    enveloped["triggers"][0]["items_path"] = json!("result.items");
    enveloped["triggers"][0]["order"] = json!("newest_first");
    let read = checked(enveloped).expect("a poll may read an envelope newest first");
    let poll = read.routine_trigger("prs.opened", None, false).unwrap();
    assert_eq!((poll.items_path.as_deref(), poll.order), (Some("result.items"), TriggerOrder::NewestFirst));
    assert_eq!(serde_json::to_value(poll).unwrap()["order"], "newest_first");

    // A path that is not dotted parts of letters, digits, `_` and `-`.
    for bad in ["", " ", "data.", ".data", "a..b", "$.data", "data[0]", "da ta"] {
        let mut wrong = bundled("github");
        wrong["triggers"][0]["items_path"] = json!(bad);
        let refused = checked(wrong).unwrap_err();
        assert!(refused.contains("items_path") && refused.contains("dotted path"), "{bad:?}: {refused}");
    }
    let mut deep = bundled("github");
    deep["triggers"][0]["items_path"] = json!(vec!["a"; 17].join("."));
    assert!(checked(deep).unwrap_err().contains("at most 16 parts"));
    let mut other = bundled("github");
    other["triggers"][0]["order"] = json!("newest");
    assert!(IntegrationManifest::from_value(other).is_err(), "an order of another word is never read");
}

#[test]
fn a_stream_takes_no_items_path_and_no_order_but_its_own() {
    let stream_at = |b: &Value| b["triggers"].as_array().unwrap().iter().position(|t| t["kind"] == "stream").expect("iMessage's stream");
    let base = bundled("imessage");
    let at = stream_at(&base);
    let mut said = base.clone();
    said["triggers"][at]["order"] = json!("oldest_first");
    assert!(checked(said).is_ok(), "the default may be said");
    let mut path = base.clone();
    path["triggers"][at]["items_path"] = json!("data");
    assert!(checked(path).unwrap_err().contains("a stream trigger takes no items_path"));
    let mut newest = base;
    newest["triggers"][at]["order"] = json!("newest_first");
    assert!(checked(newest).unwrap_err().contains("a stream trigger takes no order"));
}

/// A poll of a newest-first list envelope that pages from its cursor
/// (`{"object": "list", "data": [...]}`, `--ending-before <last id>`), the
/// shape the Stripe CLI's `events list` answers in. No built-in ships one
/// today (Stripe is a hosted server now, with no triggers), so it is written
/// over GitHub's first poll here.
#[test]
fn a_poll_reads_a_list_envelope_newest_first_from_its_cursor() {
    let mut raw = bundled("github");
    // GitHub's view adapters poll by its own triggers.
    raw.as_object_mut().unwrap().remove("provides");
    raw.as_object_mut().unwrap().remove("adapters");
    raw["triggers"] = json!([{
        "kind": "poll",
        "id": "payments.succeeded",
        "name": "Payment succeeded",
        "description": "Events newer than the last one seen.",
        "command_args": ["events", "list", "--type", "payment_intent.succeeded", "--ending-before", "{cursor}", "--limit", "100"],
        "poll_interval_secs": 60,
        "cursor_field": "id",
        "dedupe_key": "id",
        "items_path": "data",
        "order": "newest_first",
        "event_schema": { "type": "object", "properties": { "id": { "type": "string" }, "created": { "type": "integer" } } }
    }]);
    let manifest = checked(raw).expect("a list-envelope poll checks clean");
    let poll = manifest.routine_trigger("payments.succeeded", None, true).expect("its poll, filtered");
    assert_eq!(poll.kind, TriggerKind::Poll);
    assert_eq!((poll.items_path.as_deref(), poll.order), (Some("data"), TriggerOrder::NewestFirst), "`{{\"object\": \"list\", \"data\": [...]}}`, newest first");
    assert_eq!(poll.cursor_field.as_deref(), Some("id"));
    let at = poll.command_args.iter().position(|a| a == "--ending-before").expect("pages newer than its cursor");
    assert_eq!(poll.command_args[at + 1], "{cursor}");
    assert_eq!(substitute_cursor(&poll.command_args, "").unwrap(), words(&["events", "list", "--type", "payment_intent.succeeded", "--limit", "100"]), "no cursor yet: the newest page");
}

/// GitHub's polls (0.3.0, `itm_01MA5HV4QB0NPHNV49QK9ZZG4N`): the two it had
/// and the three it adds, each an outbound poll every 60 s through `gh
/// search`, scoped to the signed-in account, reading where it stopped from a
/// field its own `--json` asks for and its schema requires, deduped by
/// `url`; never a webhook.
#[test]
fn githubs_polls_each_read_their_own_cursor_scoped_to_the_account() {
    let value = bundled("github");
    let github = checked(value.clone()).expect("the bundled GitHub manifest checks clean");
    let ids: Vec<&str> = value["triggers"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["prs.opened", "issues.created", "prs.review_requested", "prs.merged", "issues.assigned"]);
    for (id, scope, cursor, filter) in [
        ("prs.opened", ["--involves", "@me"], "createdAt", "--created"),
        ("issues.created", ["--involves", "@me"], "createdAt", "--created"),
        ("prs.review_requested", ["--review-requested", "@me"], "updatedAt", "--updated"),
        ("prs.merged", ["--involves", "@me"], "closedAt", "--merged-at"),
        ("issues.assigned", ["--assignee", "@me"], "updatedAt", "--updated"),
    ] {
        let poll = github.routine_trigger(id, None, true).unwrap_or_else(|err| panic!("{id}: {err}"));
        assert_eq!(poll.kind, TriggerKind::Poll, "{id}: never a stream or a webhook");
        assert_eq!(poll.poll_interval_secs, Some(60), "{id}");
        assert_eq!(poll.cursor_field.as_deref(), Some(cursor), "{id}");
        assert_eq!(poll.dedupe_key.as_deref(), Some("url"), "{id}");
        let args = &poll.command_args;
        assert_eq!(args[0], "search", "{id}");
        assert!(args.windows(2).any(|w| w == scope), "{id}: scoped to the account, never all of GitHub: {args:?}");
        let at = args.iter().position(|a| a == filter).unwrap_or_else(|| panic!("{id}: {filter}"));
        assert_eq!(args[at + 1], ">{cursor}", "{id}");
        let fields = &args[args.iter().position(|a| a == "--json").expect("--json") + 1];
        assert!(fields.split(',').any(|f| f == cursor) && fields.split(',').any(|f| f == "url"), "{id}: {fields}");
        let schema = &value["triggers"].as_array().unwrap().iter().find(|t| t["id"] == id).unwrap()["event_schema"];
        let required: Vec<&str> = schema["required"].as_array().unwrap().iter().map(|r| r.as_str().unwrap()).collect();
        assert!(required.contains(&cursor) && required.contains(&"url"), "{id}: {required:?}");
        // No cursor yet: the filter that takes it goes, the scope stays.
        let first = substitute_cursor(args, "").unwrap();
        assert!(!first.iter().any(|a| a == filter) && first.windows(2).any(|w| w == scope), "{id}: {first:?}");
    }
    let merged = github.routine_trigger("prs.merged", None, false).unwrap();
    assert!(merged.command_args.iter().any(|a| a == "--merged"), "merged ones only, before its first cursor too");
}
